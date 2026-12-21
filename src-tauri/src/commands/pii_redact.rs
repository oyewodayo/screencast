// commands/pii_redact.rs
//
// Auto-Redact Sensitive Data for Briefcast Video Editor ("Find & hide -> Sensitive data").
//
// Runs 100% locally with zero cloud uploads and zero extra model downloads:
//   1. Decodes video ranges at 5 fps via FFmpeg (RGB24, capped at 1600px width so small 10-12px
//      table emails and phone numbers stay sharp enough for OCR).
//   2. Skips unchanged frames via fast coarse-grid pixel diffing — in a typical screen recording
//      80-90% of frames are static between scrolls/clicks, making full-video scans take seconds.
//   3. Runs Briefcast's cross-platform native word-level OCR (`screen_ocr::recognize_rgba_image`)
//      to get exact pixel bounding boxes for every word on each changed frame.
//   4. Matches high-precision detectors (emails, local/international/tel: phone numbers, API keys
//      & JWT secrets, Luhn-verified credit cards & IPs, and custom user keywords) across single
//      or adjacent words on each OCR line — blurring *only* the sensitive text while leaving
//      adjacent names/labels crisp and readable.
//   5. Links detections across scrolling frames into smooth keyframed tracks (with 1-frame flicker
//      bridging), ready for `editStore.addFoundCovers` (full preview == FFmpeg export parity and
//      single-step Ctrl+Z undo).

use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Window};

#[cfg(windows)]
use crate::commands::recording::hide_console_window;
use crate::services::responsiveness::blocking;
use crate::services::screen_ocr::{recognize_rgba_image, OcrLine, OcrWord};
use crate::services::utility::{get_ffmpeg_path, get_ffprobe_path};

pub const PII_ANALYSIS_FPS: f64 = 5.0;
const PII_MAX_WIDTH: u32 = 1600;
// Pixel-diff threshold on 16px grid to decide if a frame changed visually enough to re-run OCR.
const STATIC_FRAME_MAX_DIFF: u8 = 16;
// Bridge up to ~2 missed OCR frames while scrolling rapidly so blurred text never flashes exposed.
const MAX_TRACK_GAP_SEC: f64 = 0.55;

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveRange {
    pub source_path: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveFindRequest {
    pub job_id: String,
    pub ranges: Vec<SensitiveRange>,
    #[serde(default = "default_true")]
    pub detect_emails: bool,
    #[serde(default = "default_true")]
    pub detect_phones: bool,
    #[serde(default)]
    pub detect_secrets: bool,
    #[serde(default)]
    pub detect_cards: bool,
    #[serde(default)]
    pub custom_terms: Vec<String>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
pub struct SensitiveSample {
    pub t: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveTrack {
    pub range_index: usize,
    pub source_path: String,
    pub kind: String,
    pub matched_text: String,
    pub samples: Vec<SensitiveSample>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveFindResult {
    pub tracks: Vec<SensitiveTrack>,
    pub counts: HashMap<String, usize>,
    pub scanned_frames: usize,
    pub ocr_frames: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SensitiveProgress {
    job_id: String,
    progress: f64,
    found: usize,
}

static CANCELLED_JOBS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn cancelled_jobs() -> &'static Mutex<HashSet<String>> {
    CANCELLED_JOBS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn is_cancelled(job_id: &str) -> bool {
    cancelled_jobs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(job_id)
}

#[tauri::command]
pub async fn cancel_find_sensitive_text(job_id: String) -> Result<(), String> {
    let mut set = cancelled_jobs().lock().unwrap_or_else(|e| e.into_inner());
    set.insert(job_id);
    Ok(())
}

// ---- Pattern detection ------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct FrameDetection {
    kind: &'static str,
    text: String,
    // Normalized center & size in [0, 1] frame coordinates.
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
}

fn strip_edge_punct(s: &str) -> &str {
    s.trim_matches(|c: char| matches!(c, ',' | ';' | '"' | '\'' | '<' | '>' | '[' | ']' | '{' | '}' | '!' | '?'))
        .trim_end_matches('.')
        .trim_end_matches(')')
        .trim_start_matches('(')
}

fn looks_like_email(raw: &str) -> bool {
    let cleaned = raw
        .trim()
        .trim_start_matches("mailto:")
        .trim_start_matches("MAILTO:");
    let cleaned = strip_edge_punct(cleaned);
    let Some((local, domain)) = cleaned.split_once('@') else {
        return false;
    };
    if local.is_empty() || local.len() > 64 || domain.len() < 4 || domain.len() > 253 {
        return false;
    }
    if local.contains(' ') || domain.contains(' ') || domain.contains('@') {
        return false;
    }
    if !local
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '%' | '+' | '-'))
    {
        return false;
    }
    let Some((host, tld)) = domain.rsplit_once('.') else {
        return false;
    };
    if host.is_empty() || tld.len() < 2 || tld.len() > 14 {
        return false;
    }
    if !tld.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    domain
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
}

fn is_date_or_time_like(s: &str) -> bool {
    let trimmed = s.trim();
    // 2026-12-21, 12/19/2026, 2026.12.21, 10:35:43
    let parts_dash: Vec<&str> = trimmed.split('-').collect();
    if parts_dash.len() == 3
        && parts_dash.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        let lens = (parts_dash[0].len(), parts_dash[1].len(), parts_dash[2].len());
        if matches!(lens, (4, 1..=2, 1..=2) | (1..=2, 1..=2, 4)) {
            return true;
        }
    }
    let parts_slash: Vec<&str> = trimmed.split('/').collect();
    if parts_slash.len() == 3
        && parts_slash.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
    {
        return true;
    }
    let parts_colon: Vec<&str> = trimmed.split(':').collect();
    if parts_colon.len() >= 2
        && parts_colon.len() <= 3
        && parts_colon.iter().all(|p| !p.is_empty() && p.len() <= 2 && p.chars().all(|c| c.is_ascii_digit()))
    {
        return true;
    }
    false
}

fn looks_like_ipv4(s: &str) -> bool {
    let cleaned = strip_edge_punct(s);
    let parts: Vec<&str> = cleaned.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let mut octets = [0u8; 4];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || part.len() > 3 || !part.chars().all(|c| c.is_ascii_digit()) {
            return false;
        }
        let Ok(v) = part.parse::<u8>() else {
            return false;
        };
        octets[i] = v;
    }
    // Skip loopback / all-zero non-sensitive defaults.
    if octets == [0, 0, 0, 0] || octets == [127, 0, 0, 1] {
        return false;
    }
    true
}

fn looks_like_phone(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    // Browser status bar hover links like `tel:09055978322` or `tel:+2348036626545`.
    if let Some(rest) = trimmed
        .strip_prefix("tel:")
        .or_else(|| trimmed.strip_prefix("TEL:"))
    {
        let digits = rest.chars().filter(|c| c.is_ascii_digit()).count();
        return (7..=15).contains(&digits);
    }

    let cleaned = trimmed.trim_matches(|c: char| matches!(c, ',' | ';' | '"' | '\'' | '.' | ':'));
    if cleaned.is_empty() || is_date_or_time_like(cleaned) || looks_like_ipv4(cleaned) {
        return false;
    }
    // Must consist solely of phone-valid characters.
    if !cleaned
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '+' | '-' | ' ' | '(' | ')' | '.'))
    {
        return false;
    }
    // Reject strings containing multiple dots unless clearly formatted (avoid version numbers).
    let dot_count = cleaned.chars().filter(|&c| c == '.').count();
    if dot_count >= 3 {
        return false;
    }
    // Reject strings with currency/ratio look or letters (already filtered above).
    let digits: Vec<char> = cleaned.chars().filter(|c| c.is_ascii_digit()).collect();
    let n = digits.len();
    if !(7..=15).contains(&n) {
        return false;
    }
    // For bare digits with no formatting, require 10..=15 digits (covers 11-digit Nigerian numbers
    // like 08036626545, 10-digit US/IN numbers, and international numbers, while ignoring years,
    // counts, IDs, or ports).
    let has_phone_formatting = cleaned.starts_with('+')
        || cleaned.contains('(')
        || cleaned.contains('-')
        || cleaned.contains(' ');
    if !has_phone_formatting && n < 10 {
        return false;
    }
    // Reject all-identical digits like 0000000000.
    if digits.iter().all(|&d| d == digits[0]) {
        return false;
    }
    // If separated by spaces/dashes, ensure segments look phone-like (not e.g. "10 20 30 40 50 60").
    if has_phone_formatting && n < 10 {
        // Allow 7-9 digits only when explicitly formatted with `+`, `(xxx)`, or `xxx-xxxx`.
        let has_strong_sep = cleaned.starts_with('+') || cleaned.contains('(') || cleaned.contains('-');
        if !has_strong_sep {
            return false;
        }
    }
    true
}

fn looks_like_secret(raw: &str) -> bool {
    let cleaned = strip_edge_punct(raw);
    if cleaned.len() < 16 {
        return false;
    }
    const PREFIXES: &[&str] = &[
        "sk-",
        "sk_live_",
        "sk_test_",
        "pk_live_",
        "pk_test_",
        "rk_live_",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "github_pat_",
        "AIza",
        "AKIA",
        "ASIA",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "whsec_",
        "hf_",
        "gsk_",
        "glpat-",
    ];
    if PREFIXES.iter().any(|p| cleaned.starts_with(p)) && cleaned.len() >= 18 {
        return true;
    }
    // JWT token: eyJ... . eyJ... . sig
    if cleaned.starts_with("eyJ") && cleaned.split('.').count() == 3 && cleaned.len() >= 30 {
        return true;
    }
    false
}

fn luhn_valid(digits: &[u8]) -> bool {
    let mut sum = 0u32;
    let mut double = false;
    for &d in digits.iter().rev() {
        let mut v = d as u32;
        if double {
            v *= 2;
            if v > 9 {
                v -= 9;
            }
        }
        sum += v;
        double = !double;
    }
    sum % 10 == 0
}

fn looks_like_card_or_ip(raw: &str) -> bool {
    if looks_like_ipv4(raw) {
        return true;
    }
    let cleaned = strip_edge_punct(raw);
    if !cleaned
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '-'))
    {
        return false;
    }
    let digits: Vec<u8> = cleaned
        .chars()
        .filter(|c| c.is_ascii_digit())
        .map(|c| (c as u8) - b'0')
        .collect();
    if !(13..=19).contains(&digits.len()) {
        return false;
    }
    if digits.iter().all(|&d| d == digits[0]) {
        return false;
    }
    luhn_valid(&digits)
}

fn union_words_box(words: &[OcrWord], frame_w: f64, frame_h: f64) -> (f64, f64, f64, f64) {
    let mut min_x = f32::MAX;
    let mut min_y = f32::MAX;
    let mut max_x = f32::MIN;
    let mut max_y = f32::MIN;
    for w in words {
        min_x = min_x.min(w.x);
        min_y = min_y.min(w.y);
        max_x = max_x.max(w.x + w.width);
        max_y = max_y.max(w.y + w.height);
    }
    // Add a small pixel safety margin so thin UI fonts (10-12px) never leave a stray character edge.
    let pad_x = 5.0_f64;
    let pad_y = 3.0_f64;
    let x0 = ((min_x as f64) - pad_x).max(0.0);
    let y0 = ((min_y as f64) - pad_y).max(0.0);
    let x1 = ((max_x as f64) + pad_x).min(frame_w);
    let y1 = ((max_y as f64) + pad_y).min(frame_h);
    let bw = (x1 - x0).max(2.0) / frame_w;
    let bh = (y1 - y0).max(2.0) / frame_h;
    let cx = (x0 + x1) * 0.5 / frame_w;
    let cy = (y0 + y1) * 0.5 / frame_h;
    (cx, cy, bw, bh)
}

fn words_adjacent(a: &OcrWord, b: &OcrWord, max_gap_mult: f32) -> bool {
    let h = a.height.max(b.height).max(8.0);
    let gap = b.x - (a.x + a.width);
    gap >= -h * 0.5 && gap <= h * max_gap_mult
}

fn detect_sensitive_in_lines(
    lines: &[OcrLine],
    frame_w: f64,
    frame_h: f64,
    req: &SensitiveFindRequest,
) -> Vec<FrameDetection> {
    let custom_lower: Vec<String> = req
        .custom_terms
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.len() >= 2)
        .collect();

    let mut out: Vec<FrameDetection> = Vec::new();

    for line in lines {
        let words = &line.words;
        if words.is_empty() {
            continue;
        }
        let mut consumed = vec![false; words.len()];

        // Pass 1: Multi-word spans (longest first, up to 4 adjacent words) for formatted phone
        // numbers (`+234 803 662 6545`, `(555) 123-4567`), OCR-split emails (`foo @ bar.com`),
        // credit card groups (`4532 1488 0343 6467`), and multi-word custom phrases.
        for start in 0..words.len() {
            if consumed[start] {
                continue;
            }
            let max_end = (start + 4).min(words.len());
            let mut matched_span: Option<(usize, &'static str, String)> = None;

            for end in (start + 2..=max_end).rev() {
                if (start..end).any(|i| consumed[i]) {
                    continue;
                }
                let contiguous = (start..end - 1)
                    .all(|i| words_adjacent(&words[i], &words[i + 1], 1.35));
                if !contiguous {
                    continue;
                }
                let slice = &words[start..end];
                let joined_space = slice
                    .iter()
                    .map(|w| w.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                let joined_tight = slice
                    .iter()
                    .map(|w| w.text.as_str())
                    .collect::<Vec<_>>()
                    .join("");

                if req.detect_emails
                    && slice.iter().any(|w| w.text.contains('@'))
                    && looks_like_email(&joined_tight)
                {
                    matched_span = Some((end, "email", joined_tight));
                    break;
                }
                if req.detect_cards && looks_like_card_or_ip(&joined_space) {
                    matched_span = Some((end, "card", joined_space));
                    break;
                }
                if req.detect_phones && looks_like_phone(&joined_space) {
                    matched_span = Some((end, "phone", joined_space));
                    break;
                }
                if !custom_lower.is_empty() {
                    let lower_space = joined_space.to_lowercase();
                    if custom_lower
                        .iter()
                        .any(|term| term.contains(' ') && lower_space.contains(term.as_str()))
                    {
                        matched_span = Some((end, "custom", joined_space));
                        break;
                    }
                }
            }

            if let Some((end, kind, text)) = matched_span {
                for flag in &mut consumed[start..end] {
                    *flag = true;
                }
                let (cx, cy, w, h) = union_words_box(&words[start..end], frame_w, frame_h);
                out.push(FrameDetection { kind, text, cx, cy, w, h });
            }
        }

        // Pass 2: Single-word matches (emails, bare 10-11 digit phones, `tel:...`, API secrets,
        // IPs, and single-word custom terms).
        for (i, word) in words.iter().enumerate() {
            if consumed[i] {
                continue;
            }
            let text = word.text.trim();
            if text.is_empty() {
                continue;
            }
            let mut found_kind: Option<&'static str> = None;
            if req.detect_emails && looks_like_email(text) {
                found_kind = Some("email");
            } else if req.detect_secrets && looks_like_secret(text) {
                found_kind = Some("secret");
            } else if req.detect_cards && looks_like_card_or_ip(text) {
                found_kind = Some("card");
            } else if req.detect_phones && looks_like_phone(text) {
                found_kind = Some("phone");
            } else if !custom_lower.is_empty() {
                let lower = text.to_lowercase();
                if custom_lower
                    .iter()
                    .any(|term| !term.contains(' ') && lower.contains(term.as_str()))
                {
                    found_kind = Some("custom");
                }
            }

            if let Some(kind) = found_kind {
                consumed[i] = true;
                let (cx, cy, w, h) = union_words_box(std::slice::from_ref(word), frame_w, frame_h);
                out.push(FrameDetection {
                    kind,
                    text: text.to_string(),
                    cx,
                    cy,
                    w,
                    h,
                });
            }
        }
    }

    out
}

// ---- Temporal tracking (handles static screens + scrolling tables cleanly) --------------------

fn box_iou(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> f64 {
    let ax0 = a.0 - a.2 * 0.5;
    let ay0 = a.1 - a.3 * 0.5;
    let ax1 = a.0 + a.2 * 0.5;
    let ay1 = a.1 + a.3 * 0.5;
    let bx0 = b.0 - b.2 * 0.5;
    let by0 = b.1 - b.3 * 0.5;
    let bx1 = b.0 + b.2 * 0.5;
    let by1 = b.1 + b.3 * 0.5;
    let ix = (ax1.min(bx1) - ax0.max(bx0)).max(0.0);
    let iy = (ay1.min(by1) - ay0.max(by0)).max(0.0);
    let inter = ix * iy;
    if inter <= 0.0 {
        return 0.0;
    }
    let union = (a.2 * a.3) + (b.2 * b.3) - inter;
    if union <= 0.0 { 0.0 } else { inter / union }
}

fn text_similarity(a: &str, b: &str) -> f64 {
    let na: Vec<char> = a.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    let nb: Vec<char> = b.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    if na == nb {
        return 1.0;
    }
    let mut freq: HashMap<char, i32> = HashMap::new();
    for &c in &na {
        *freq.entry(c).or_insert(0) += 1;
    }
    let mut overlap = 0usize;
    for &c in &nb {
        if let Some(count) = freq.get_mut(&c) {
            if *count > 0 {
                *count -= 1;
                overlap += 1;
            }
        }
    }
    (2.0 * overlap as f64) / ((na.len() + nb.len()) as f64)
}

struct OpenTrack {
    kind: &'static str,
    text: String,
    samples: Vec<SensitiveSample>,
}

fn link_detections_into_tracks(
    frames: &[(f64, Vec<FrameDetection>)],
    range_index: usize,
    source_path: &str,
) -> Vec<SensitiveTrack> {
    let mut open: Vec<OpenTrack> = Vec::new();
    let mut finished: Vec<OpenTrack> = Vec::new();

    for (t, dets) in frames {
        let mut still_open = Vec::with_capacity(open.len());
        for tr in open.drain(..) {
            let last_t = tr.samples.last().map(|s| s.t).unwrap_or(0.0);
            if *t - last_t > MAX_TRACK_GAP_SEC {
                finished.push(tr);
            } else {
                still_open.push(tr);
            }
        }
        open = still_open;

        let mut used_track = vec![false; open.len()];
        for det in dets {
            let mut best_idx: Option<usize> = None;
            let mut best_score = 0.0_f64;

            for (idx, tr) in open.iter().enumerate() {
                if used_track[idx] || tr.kind != det.kind {
                    continue;
                }
                let Some(last) = tr.samples.last() else {
                    continue;
                };
                let iou = box_iou((last.x, last.y, last.w, last.h), (det.cx, det.cy, det.w, det.h));
                let dx = (det.cx - last.x).abs();
                let dy = (det.cy - last.y).abs();
                let sim = text_similarity(&tr.text, &det.text);

                // Either spatially overlapping (same spot on static/slightly shifted screen),
                // OR same sensitive text scrolling vertically down/up the same table column.
                let scroll_match = sim >= 0.72 && dx <= 0.08 && dy <= 0.28;
                let spatial_match = iou >= 0.42 && sim >= 0.45;
                if scroll_match || spatial_match {
                    let score = sim * 2.0 + iou - dy;
                    if score > best_score {
                        best_score = score;
                        best_idx = Some(idx);
                    }
                }
            }

            let sample = SensitiveSample {
                t: *t,
                x: det.cx,
                y: det.cy,
                w: det.w,
                h: det.h,
                score: 1.0,
            };

            if let Some(idx) = best_idx {
                used_track[idx] = true;
                open[idx].samples.push(sample);
            } else {
                open.push(OpenTrack {
                    kind: det.kind,
                    text: det.text.clone(),
                    samples: vec![sample],
                });
                used_track.push(true);
            }
        }
    }

    finished.extend(open);

    finished
        .into_iter()
        .filter(|tr| !tr.samples.is_empty())
        .map(|tr| SensitiveTrack {
            range_index,
            source_path: source_path.to_string(),
            kind: tr.kind.to_string(),
            matched_text: tr.text,
            samples: tr.samples,
        })
        .collect()
}

// ---- Fast RGB frame comparison & FFmpeg reader ------------------------------------------------

fn frames_visually_same(a: &[u8], b: &[u8], width: usize, height: usize) -> bool {
    if a.len() != b.len() || width == 0 || height == 0 {
        return false;
    }
    let step = 12usize;
    let stride = width * 3;
    let mut y = 4;
    while y < height {
        let row = y * stride;
        let mut x = 4;
        while x < width {
            let i = row + x * 3;
            let dr = a[i].abs_diff(b[i]);
            let dg = a[i + 1].abs_diff(b[i + 1]);
            let db = a[i + 2].abs_diff(b[i + 2]);
            if dr.max(dg).max(db) > STATIC_FRAME_MAX_DIFF {
                return false;
            }
            x += step;
        }
        y += step;
    }
    true
}

fn rgb24_to_rgba(rgb: &[u8], width: u32, height: u32) -> RgbaImage {
    let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);
    for px in rgb.chunks_exact(3) {
        rgba.push(px[0]);
        rgba.push(px[1]);
        rgba.push(px[2]);
        rgba.push(255);
    }
    RgbaImage::from_raw(width, height, rgba)
        .unwrap_or_else(|| RgbaImage::new(width.max(1), height.max(1)))
}

fn probe_video_size(ffprobe: &std::path::Path, path: &str) -> Result<(u32, u32), String> {
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0:s=x",
        path,
    ]);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run ffprobe: {e}"))?;
    let s = String::from_utf8_lossy(&out.stdout);
    let line = s.lines().next().unwrap_or("").trim();
    let (w, h) = line
        .split_once('x')
        .ok_or_else(|| format!("Could not read video dimensions for {path}"))?;
    let w: u32 = w.trim().parse().map_err(|_| "Invalid video width".to_string())?;
    let h: u32 = h.trim().parse().map_err(|_| "Invalid video height".to_string())?;
    if w < 2 || h < 2 {
        return Err("Video frame too small to scan".into());
    }
    Ok((w, h))
}

#[tauri::command]
pub async fn find_sensitive_text(
    app_handle: AppHandle,
    window: Window,
    request: SensitiveFindRequest,
) -> Result<SensitiveFindResult, String> {
    if !request.detect_emails
        && !request.detect_phones
        && !request.detect_secrets
        && !request.detect_cards
        && request.custom_terms.iter().all(|s| s.trim().len() < 2)
    {
        return Err("Select at least one data type or enter custom text to hide.".into());
    }

    {
        let mut set = cancelled_jobs().lock().unwrap_or_else(|e| e.into_inner());
        set.remove(&request.job_id);
    }

    let ffmpeg = get_ffmpeg_path(&app_handle)?;
    let ffprobe = get_ffprobe_path(&app_handle)?;

    blocking(move || {
        let total_dur: f64 = request
            .ranges
            .iter()
            .map(|r| (r.end - r.start).max(0.0))
            .sum::<f64>()
            .max(0.01);
        let mut done_dur = 0.0_f64;
        let mut all_tracks: Vec<SensitiveTrack> = Vec::new();
        let mut counts: HashMap<String, usize> = HashMap::new();
        let mut scanned_frames = 0usize;
        let mut ocr_frames = 0usize;

        for (range_index, range) in request.ranges.iter().enumerate() {
            if is_cancelled(&request.job_id) {
                return Err("CANCELLED".into());
            }
            let span = (range.end - range.start).max(0.0);
            if span <= 0.02 {
                continue;
            }

            let (src_w, src_h) = probe_video_size(&ffprobe, &range.source_path)?;
            let scale = if src_w > PII_MAX_WIDTH {
                PII_MAX_WIDTH as f64 / src_w as f64
            } else {
                1.0
            };
            let out_w = (((src_w as f64 * scale).round() as u32) & !1).max(2);
            let out_h = (((src_h as f64 * scale).round() as u32) & !1).max(2);
            let frame_bytes = (out_w as usize) * (out_h as usize) * 3;

            let mut cmd = Command::new(&ffmpeg);
            cmd.args([
                "-v",
                "error",
                "-ss",
                &format!("{:.3}", range.start),
                "-t",
                &format!("{:.3}", span),
                "-i",
                &range.source_path,
                "-vf",
                &format!("fps={PII_ANALYSIS_FPS},scale={out_w}:{out_h}"),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
            #[cfg(windows)]
            hide_console_window(&mut cmd);

            let mut child = cmd
                .spawn()
                .map_err(|e| format!("Failed to launch FFmpeg for sensitive scan: {e}"))?;
            let mut stdout = child
                .stdout
                .take()
                .ok_or_else(|| "Failed to read FFmpeg output stream".to_string())?;

            let mut buf = vec![0u8; frame_bytes];
            let mut prev_ocr_rgb: Option<Vec<u8>> = None;
            let mut prev_dets: Vec<FrameDetection> = Vec::new();
            let mut range_frames: Vec<(f64, Vec<FrameDetection>)> = Vec::new();
            let mut frame_idx = 0usize;

            loop {
                if is_cancelled(&request.job_id) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("CANCELLED".into());
                }
                if stdout.read_exact(&mut buf).is_err() {
                    break;
                }
                let t = range.start + (frame_idx as f64) / PII_ANALYSIS_FPS;
                frame_idx += 1;
                scanned_frames += 1;

                let is_same = prev_ocr_rgb
                    .as_ref()
                    .map(|p| frames_visually_same(p, &buf, out_w as usize, out_h as usize))
                    .unwrap_or(false);

                let dets = if is_same {
                    prev_dets.clone()
                } else {
                    ocr_frames += 1;
                    let rgba = rgb24_to_rgba(&buf, out_w, out_h);
                    let found = match recognize_rgba_image(&rgba) {
                        Ok((_text, lines, _engine)) => {
                            detect_sensitive_in_lines(&lines, out_w as f64, out_h as f64, &request)
                        }
                        Err(_) => Vec::new(),
                    };
                    prev_ocr_rgb = Some(buf.clone());
                    prev_dets = found.clone();
                    found
                };

                if !dets.is_empty() {
                    range_frames.push((t, dets));
                }

                let progress = ((done_dur + (t - range.start).min(span)) / total_dur).clamp(0.0, 0.99);
                let live_found = all_tracks.len() + prev_dets.len();
                let _ = window.emit(
                    "find-sensitive-progress",
                    SensitiveProgress {
                        job_id: request.job_id.clone(),
                        progress,
                        found: live_found,
                    },
                );
            }

            let _ = child.wait();
            done_dur += span;

            let range_tracks =
                link_detections_into_tracks(&range_frames, range_index, &range.source_path);
            for tr in &range_tracks {
                *counts.entry(tr.kind.clone()).or_insert(0) += 1;
            }
            all_tracks.extend(range_tracks);
        }

        let _ = window.emit(
            "find-sensitive-progress",
            SensitiveProgress {
                job_id: request.job_id.clone(),
                progress: 1.0,
                found: all_tracks.len(),
            },
        );

        {
            let mut set = cancelled_jobs().lock().unwrap_or_else(|e| e.into_inner());
            set.remove(&request.job_id);
        }

        Ok(SensitiveFindResult {
            tracks: all_tracks,
            counts,
            scanned_frames,
            ocr_frames,
        })
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, x: f32, y: f32, width: f32, height: f32) -> OcrWord {
        OcrWord {
            text: text.to_string(),
            x,
            y,
            width,
            height,
            confidence: None,
        }
    }

    fn line(words: Vec<OcrWord>) -> OcrLine {
        let text = words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ");
        OcrLine {
            text,
            x: words.first().map(|w| w.x).unwrap_or(0.0),
            y: words.first().map(|w| w.y).unwrap_or(0.0),
            width: 200.0,
            height: 14.0,
            words,
        }
    }

    #[test]
    fn detects_emails_phones_and_tel_tooltips_without_touching_names_or_counts() {
        assert!(looks_like_email("salihuzakariy@gmail.com"));
        assert!(looks_like_email("daniel.midastouch@gmail.com"));
        assert!(!looks_like_email("salihu zakari"));

        assert!(looks_like_phone("08036626545"));
        assert!(looks_like_phone("tel:09055978322"));
        assert!(looks_like_phone("+234 803 662 6545"));
        assert!(looks_like_phone("(555) 123-4567"));
        assert!(!looks_like_phone("22"));
        assert!(!looks_like_phone("10"));
        assert!(!looks_like_phone("2026-12-21"));
        assert!(!looks_like_phone("00:16:25"));

        assert!(looks_like_secret("sk-proj-1234567890abcdef1234"));
        assert!(looks_like_card_or_ip("4242 4242 4242 4242"));
        assert!(!looks_like_card_or_ip("4242 4242 4242 4243")); // fails Luhn
        assert!(looks_like_card_or_ip("192.168.1.42"));
        assert!(!looks_like_card_or_ip("127.0.0.1"));
    }

    #[test]
    fn detects_only_email_and_phone_boxes_on_crm_table_rows() {
        let lines = vec![
            line(vec![word("All", 10.0, 10.0, 20.0, 12.0), word("contacts", 34.0, 10.0, 50.0, 12.0), word("22", 90.0, 10.0, 14.0, 12.0)]),
            line(vec![word("salihu", 10.0, 40.0, 40.0, 12.0), word("zakari", 54.0, 40.0, 40.0, 12.0)]),
            line(vec![
                word("salihuzakariy@gmail.com", 10.0, 56.0, 140.0, 11.0),
                word("08036626545", 300.0, 56.0, 80.0, 11.0),
            ]),
            line(vec![word("tel:09055978322", 4.0, 580.0, 90.0, 11.0)]),
        ];
        let req = SensitiveFindRequest {
            job_id: "test".into(),
            ranges: vec![],
            detect_emails: true,
            detect_phones: true,
            detect_secrets: false,
            detect_cards: false,
            custom_terms: vec![],
        };
        let dets = detect_sensitive_in_lines(&lines, 1000.0, 600.0, &req);
        assert_eq!(dets.len(), 3);
        assert_eq!(dets[0].kind, "email");
        assert_eq!(dets[1].kind, "phone");
        assert_eq!(dets[2].kind, "phone");
    }

    #[test]
    fn links_scrolling_detections_into_single_moving_track() {
        let frames = vec![
            (
                1.0,
                vec![FrameDetection {
                    kind: "email",
                    text: "salihuzakariy@gmail.com".into(),
                    cx: 0.42,
                    cy: 0.35,
                    w: 0.14,
                    h: 0.02,
                }],
            ),
            (
                1.2,
                vec![FrameDetection {
                    kind: "email",
                    text: "salihuzakariy@gmail.com".into(),
                    cx: 0.42,
                    cy: 0.30,
                    w: 0.14,
                    h: 0.02,
                }],
            ),
            (
                1.4,
                vec![FrameDetection {
                    kind: "email",
                    text: "salihuzakariy@gmail.com".into(),
                    cx: 0.42,
                    cy: 0.25,
                    w: 0.14,
                    h: 0.02,
                }],
            ),
        ];
        let tracks = link_detections_into_tracks(&frames, 0, "demo.mp4");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].samples.len(), 3);
        assert!((tracks[0].samples[0].y - 0.35).abs() < 1e-6);
        assert!((tracks[0].samples[2].y - 0.25).abs() < 1e-6);
    }
}
