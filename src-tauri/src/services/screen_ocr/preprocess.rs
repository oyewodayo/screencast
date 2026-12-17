// services/screen_ocr/preprocess.rs
//
// Pure-Rust image preprocessing and geometry-aware text reconstruction for screen/image OCR.
// Compiled and unit-tested on every platform so Windows, macOS and Linux all benefit from the same
// accuracy improvements:
//   - Upscaling small crops (10-16px terminal/UI fonts) into the 28-44px glyph sweet spot;
//   - Padding with the sampled edge background color so characters near the drag border aren't clipped;
//   - Producing a dark-mode inverted + contrast-stretched variant ("black ink on white paper") for
//     dark terminals, IDEs, and video overlays so the engine can pick the higher-scoring pass;
//   - Geometry-aware line merging, smart punctuation/path/URL spacing (fixing `https : / /` splits),
//     relative code indentation, and paragraph-break detection.

use image::{imageops, Rgba, RgbaImage};
use serde::Serialize;

/// A single recognized word, with bounding box in the *original* (unscaled, unpadded) crop's
/// pixel coordinates.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrWord {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// Optional 0..=1 confidence (populated by engines that expose it, e.g. Apple Vision / Tesseract).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

/// A visual line of recognized words, in reading order (left-to-right).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub words: Vec<OcrWord>,
}

/// Prepared image ready for an OCR engine, along with the transform needed to map returned word
/// boxes back into the original crop's pixel coordinates.
#[derive(Debug, Clone)]
pub struct PreparedImage {
    pub rgba: RgbaImage,
    /// Scale factor applied to the original crop before padding.
    pub scale: f32,
    /// Solid border (in scaled pixels) added to all four sides.
    pub pad: u32,
}

impl PreparedImage {
    /// Converts a prepared image to tightly packed premultiplied BGRA (opaque alpha) for WinRT OCR.
    pub fn to_bgra_bytes(&self) -> Vec<u8> {
        let raw = self.rgba.as_raw();
        let mut out = Vec::with_capacity(raw.len());
        for px in raw.chunks_exact(4) {
            out.push(px[2]); // B
            out.push(px[1]); // G
            out.push(px[0]); // R
            out.push(255);   // A (opaque)
        }
        out
    }

    /// Maps a bounding box from prepared-image pixels back to the original crop's pixel space.
    pub fn unmap_rect(&self, x: f32, y: f32, w: f32, h: f32, orig_w: f32, orig_h: f32) -> (f32, f32, f32, f32) {
        let pad = self.pad as f32;
        let inv = 1.0 / self.scale.max(0.001);
        let ox = ((x - pad) * inv).clamp(0.0, orig_w);
        let oy = ((y - pad) * inv).clamp(0.0, orig_h);
        let ox2 = ((x + w - pad) * inv).clamp(ox, orig_w);
        let oy2 = ((y + h - pad) * inv).clamp(oy, orig_h);
        (ox, oy, (ox2 - ox).max(1.0), (oy2 - oy).max(1.0))
    }
}

/// Max output dimension (excluding padding) so huge 4K full-screen grabs never blow up memory/time.
const MAX_PREPARED_DIM: u32 = 3200;
/// Padding around the scaled crop so edge glyphs have margin for text detectors.
const BORDER_PAD_PX: u32 = 24;

/// Picks an *integer* upscaling factor for a crop of `(w, h)` physical pixels.
/// Integer scaling (1x, 2x, 3x) preserves crisp pixel-aligned font stems (`l` vs `1`, `rn` vs `m`)
/// much better than fractional scales (1.5x / 2.5x), which soften ClearType/monospace edges.
pub fn recommended_scale(w: u32, h: u32) -> f32 {
    let min_dim = w.min(h);
    let max_dim = w.max(h);
    if min_dim == 0 || max_dim == 0 {
        return 1.0;
    }
    let desired: u32 = if h <= 80 || min_dim <= 80 {
        3
    } else if max_dim <= 1200 || min_dim <= 180 {
        2
    } else {
        1
    };
    let max_int = (MAX_PREPARED_DIM / max_dim.max(1)).max(1);
    desired.min(max_int).max(1) as f32
}

/// Estimates the background RGB color by taking the per-channel median along the crop's perimeter.
pub fn estimate_border_color(img: &RgbaImage) -> [u8; 3] {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return [255, 255, 255];
    }
    let step_x = (w / 48).max(1);
    let step_y = (h / 48).max(1);
    let mut rs = Vec::with_capacity(200);
    let mut gs = Vec::with_capacity(200);
    let mut bs = Vec::with_capacity(200);

    let mut push = |x: u32, y: u32| {
        let p = img.get_pixel(x, y);
        rs.push(p[0]);
        gs.push(p[1]);
        bs.push(p[2]);
    };

    for x in (0..w).step_by(step_x as usize) {
        push(x, 0);
        if h > 1 {
            push(x, h - 1);
        }
    }
    for y in (0..h).step_by(step_y as usize) {
        push(0, y);
        if w > 1 {
            push(w - 1, y);
        }
    }

    rs.sort_unstable();
    gs.sort_unstable();
    bs.sort_unstable();
    let mid = rs.len() / 2;
    [rs[mid], gs[mid], bs[mid]]
}

#[inline]
fn luma(rgb: [u8; 3]) -> f32 {
    0.299 * rgb[0] as f32 + 0.587 * rgb[1] as f32 + 0.114 * rgb[2] as f32
}

/// Returns true when the crop appears to be light text on a dark background (dark terminal, IDE,
/// dark-mode app, subtitles on video).
pub fn is_dark_background(img: &RgbaImage) -> bool {
    luma(estimate_border_color(img)) < 120.0
}

/// Prepares the primary OCR image: upscaled (when helpful) and padded with the sampled border color.
pub fn prepare_primary(img: &RgbaImage, override_scale: Option<f32>) -> PreparedImage {
    let (w, h) = img.dimensions();
    let scale = override_scale.unwrap_or_else(|| recommended_scale(w, h)).max(1.0);
    let bg = estimate_border_color(img);

    let scaled = if (scale - 1.0).abs() > 0.05 {
        let nw = ((w as f32 * scale).round() as u32).max(1);
        let nh = ((h as f32 * scale).round() as u32).max(1);
        imageops::resize(img, nw, nh, imageops::FilterType::CatmullRom)
    } else {
        img.clone()
    };

    let actual_scale = scaled.width() as f32 / w.max(1) as f32;
    let pad = BORDER_PAD_PX;
    let mut canvas = RgbaImage::from_pixel(
        scaled.width() + pad * 2,
        scaled.height() + pad * 2,
        Rgba([bg[0], bg[1], bg[2], 255]),
    );
    imageops::replace(&mut canvas, &scaled, pad as i64, pad as i64);

    PreparedImage {
        rgba: canvas,
        scale: actual_scale,
        pad,
    }
}

/// Builds a high-contrast black-on-white grayscale variant of a prepared image:
/// - Inverts luminance if `invert` is true (turning dark-mode themes into black text on white);
/// - Applies percentile contrast stretching (2nd..98th percentile) so low-contrast grey-on-grey or
///   compressed Zoom/video text becomes crisp;
/// - Applies a gentle unsharp-style boost to sharpen slightly blurry screen-share text.
pub fn prepare_enhanced_bw(base: &PreparedImage, invert: bool) -> PreparedImage {
    let (w, h) = base.rgba.dimensions();
    let mut lumas = Vec::with_capacity((w * h) as usize);
    let mut hist = [0u32; 256];

    for px in base.rgba.pixels() {
        let mut y = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32).round().clamp(0.0, 255.0) as u8;
        if invert {
            y = 255 - y;
        }
        lumas.push(y);
        hist[y as usize] += 1;
    }

    let total = lumas.len().max(1);
    let low_target = (total as f32 * 0.015) as u32;
    let high_target = (total as f32 * 0.985) as u32;
    let mut acc = 0u32;
    let mut lo = 0u8;
    let mut hi = 255u8;
    for (i, &c) in hist.iter().enumerate() {
        acc += c;
        if acc >= low_target {
            lo = i as u8;
            break;
        }
    }
    acc = 0;
    for (i, &c) in hist.iter().enumerate() {
        acc += c;
        if acc >= high_target {
            hi = i as u8;
            break;
        }
    }

    // Stretch contrast only if there's a meaningful range (avoid amplifying pure-solid noise).
    let span = (hi.saturating_sub(lo)) as f32;
    let stretched: Vec<u8> = if span >= 16.0 {
        lumas
            .into_iter()
            .map(|y| (((y.saturating_sub(lo)) as f32 / span) * 255.0).round().clamp(0.0, 255.0) as u8)
            .collect()
    } else {
        lumas
    };

    // Light 3x3 sharpening kernel (center 1.6, cardinal -0.15) to crispen compressed screen-share glyphs.
    let mut out = RgbaImage::new(w, h);
    let wu = w as usize;
    let hu = h as usize;
    for y in 0..hu {
        for x in 0..wu {
            let v = if x > 0 && x + 1 < wu && y > 0 && y + 1 < hu {
                let c = stretched[y * wu + x] as f32;
                let n = stretched[(y - 1) * wu + x] as f32;
                let s = stretched[(y + 1) * wu + x] as f32;
                let l = stretched[y * wu + x - 1] as f32;
                let r = stretched[y * wu + x + 1] as f32;
                (1.6 * c - 0.15 * (n + s + l + r)).round().clamp(0.0, 255.0) as u8
            } else {
                stretched[y * wu + x]
            };
            out.put_pixel(x as u32, y as u32, Rgba([v, v, v, 255]));
        }
    }

    PreparedImage {
        rgba: out,
        scale: base.scale,
        pad: base.pad,
    }
}

/// Scores a raw OCR pass so multi-pass recognition can reliably choose the cleaner result.
/// Prefers passes that recover more real alphanumeric/printable text with higher confidence and
/// fewer isolated junk symbols.
pub fn score_pass(lines: &[Vec<OcrWord>]) -> f32 {
    let mut score = 0.0_f32;
    let mut total_words = 0usize;
    let mut conf_sum = 0.0_f32;
    let mut conf_count = 0usize;

    for line in lines {
        for w in line {
            let trimmed = w.text.trim();
            if trimmed.is_empty() {
                continue;
            }
            total_words += 1;
            if let Some(c) = w.confidence {
                conf_sum += c.clamp(0.0, 1.0);
                conf_count += 1;
            }
            let alnum = trimmed.chars().filter(|c| c.is_alphanumeric()).count();
            let punct_ok = trimmed
                .chars()
                .filter(|c| matches!(c, '/' | '\\' | '.' | ':' | '-' | '_' | '@' | '=' | '(' | ')' | '[' | ']' | ',' | ';' | '$' | '~' | '?'))
                .count();
            let junk = trimmed.chars().count().saturating_sub(alnum + punct_ok);
            // Alphanumeric characters carry the main signal; real dictionary words earn a strong
            // accuracy bonus so multi-pass OCR picks clean English over garbled characters.
            let dict_bonus = if alnum >= 3 && crate::services::grammar::is_known_word(trimmed) {
                2.5
            } else {
                0.0
            };
            score += alnum as f32 * 1.4 + punct_ok as f32 * 0.45 + dict_bonus - junk as f32 * 0.7;
        }
    }

    if total_words == 0 {
        return 0.0;
    }

    // Weight gently by average engine confidence when available (e.g. Tesseract / Vision).
    if conf_count > 0 {
        let avg_conf = conf_sum / conf_count as f32;
        score *= 0.65 + 0.5 * avg_conf;
    }

    score.max(0.0)
}

/// Characters that typically attach directly to adjacent tokens in code, paths, URLs, emails, and
/// prose when separated by only a tiny pixel gap.
fn is_tight_left(text: &str) -> bool {
    matches!(
        text.chars().next(),
        Some('.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '/' | '\\' | '@' | '_' | '-' | '\'' | '"' | '%' | '>')
    )
}

fn is_tight_right(text: &str) -> bool {
    matches!(
        text.chars().last(),
        Some('/' | '\\' | ':' | '.' | '@' | '_' | '-' | '(' | '[' | '{' | '$' | '~' | '#' | '\'' | '"' | '<')
    )
}

/// Reconstructs one visual line from its left-to-right words using bounding-box gap heuristics.
/// Prevents Windows OCR's classic `https : / / cern . ch / path` blow-up while preserving spaces
/// in normal sentences and tabular gaps between columns.
pub fn join_line_words(words: &[OcrWord]) -> String {
    if words.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for (i, w) in words.iter().enumerate() {
        let t = w.text.trim();
        if t.is_empty() {
            continue;
        }
        if out.is_empty() {
            out.push_str(t);
            continue;
        }
        let prev = &words[i - 1];
        let prev_t = prev.text.trim();
        let prev_chars = prev_t.chars().count().max(1) as f32;
        let curr_chars = t.chars().count().max(1) as f32;
        let prev_cw = (prev.width / prev_chars).max(2.0);
        let curr_cw = (w.width / curr_chars).max(2.0);
        // Use the larger character width estimate when one token is a narrow punctuation mark like `.` or `/`
        let char_w = if prev_chars <= 2.0 || curr_chars <= 2.0 {
            prev_cw.max(curr_cw)
        } else {
            (prev_cw + curr_cw) * 0.5
        };

        let gap = w.x - (prev.x + prev.width);
        let tight_punct = is_tight_right(prev_t) || is_tight_left(t);
        // Narrow punctuation glyphs (`.`, `:`, `/`) sit inside a wider monospace cell, leaving a
        // larger empty pixel gap to the next glyph even when there is no space (e.g. `cern.ch`).
        // Distinguish domain/file extensions (`cern.ch`, `foo.rs`) from sentence ends (`Hello. Next`)
        // by checking that the following token starts lowercase or with a digit.
        let dot_ext_join = (prev_t.ends_with('.')
            && t.chars().next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && gap <= char_w * 0.85)
            || (t.starts_with('.')
                && t.chars().nth(1).is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                && prev_t.chars().last().is_some_and(|c| c.is_ascii_alphanumeric())
                && gap <= char_w * 0.85);

        if (gap <= char_w * 0.35 && tight_punct) || dot_ext_join {
            // Directly adjacent punctuation/path/URL/domain token -> no space.
        } else if gap <= char_w * 0.12 && prev_t.len() == 1 && t.len() == 1 && !prev_t.chars().all(|c| c.is_alphabetic()) {
            // Two tightly touching symbols (e.g. `!=`, `>=`, `->`, `::`).
        } else if gap >= char_w * 3.2 {
            // Wide horizontal gap -> column separator.
            out.push('\t');
        } else {
            out.push(' ');
        }
        out.push_str(t);
    }
    out
}

/// Groups raw lines of words into clean reading-order `OcrLine`s and produces the final copied text:
/// - Merges horizontally split fragments that sit on the same visual row;
/// - Sorts rows top-to-bottom and words left-to-right;
/// - Preserves relative indentation for multi-line code/terminal blocks when clearly indented;
/// - Inserts blank lines at large vertical paragraph breaks.
pub fn reconstruct_layout(raw_lines: Vec<Vec<OcrWord>>) -> (String, Vec<OcrLine>) {
    // Filter out empty words and compute row bounds.
    struct Row {
        words: Vec<OcrWord>,
        y0: f32,
        y1: f32,
        cy: f32,
        h: f32,
    }

    let make_row = |mut words: Vec<OcrWord>| -> Option<Row> {
        words.retain(|w| !w.text.trim().is_empty());
        if words.is_empty() {
            return None;
        }
        words.sort_by(|a, b| a.x.total_cmp(&b.x));
        let y0 = words.iter().map(|w| w.y).fold(f32::INFINITY, f32::min);
        let y1 = words.iter().map(|w| w.y + w.height).fold(f32::NEG_INFINITY, f32::max);
        let cy = words.iter().map(|w| w.y + w.height * 0.5).sum::<f32>() / words.len() as f32;
        let h = (y1 - y0).max(1.0);
        Some(Row { words, y0, y1, cy, h })
    };

    let mut rows: Vec<Row> = raw_lines.into_iter().filter_map(make_row).collect();
    if rows.is_empty() {
        return (String::new(), Vec::new());
    }

    rows.sort_by(|a, b| a.cy.total_cmp(&b.cy).then_with(|| a.words[0].x.total_cmp(&b.words[0].x)));

    // Merge rows that sit on the same visual line (e.g. two columns or split prompt + command).
    let mut merged: Vec<Row> = Vec::with_capacity(rows.len());
    for row in rows {
        if let Some(last) = merged.last_mut() {
            let overlap = last.y1.min(row.y1) - last.y0.max(row.y0);
            let min_h = last.h.min(row.h).max(1.0);
            let same_line = overlap / min_h >= 0.55 && (last.cy - row.cy).abs() <= min_h * 0.55;
            if same_line {
                last.words.extend(row.words);
                last.words.sort_by(|a, b| a.x.total_cmp(&b.x));
                last.y0 = last.y0.min(row.y0);
                last.y1 = last.y1.max(row.y1);
                last.cy = last.words.iter().map(|w| w.y + w.height * 0.5).sum::<f32>() / last.words.len() as f32;
                last.h = (last.y1 - last.y0).max(1.0);
                continue;
            }
        }
        merged.push(row);
    }

    // Build structured OcrLines with dictionary-guided split-word repair (fixes `challe nging` ->
    // `challenging` while leaving file paths, URLs, and valid word pairs untouched).
    let ocr_lines: Vec<OcrLine> = merged
        .into_iter()
        .map(|row| {
            let x0 = row.words.iter().map(|w| w.x).fold(f32::INFINITY, f32::min);
            let x1 = row.words.iter().map(|w| w.x + w.width).fold(f32::NEG_INFINITY, f32::max);
            let joined = join_line_words(&row.words);
            let text = crate::services::grammar::repair_ocr_split_words(&joined);
            OcrLine {
                text,
                x: x0,
                y: row.y0,
                width: (x1 - x0).max(1.0),
                height: row.h,
                words: row.words,
            }
        })
        .collect();

    // Estimate median line height and typical line-to-line gap for paragraph detection.
    let mut heights: Vec<f32> = ocr_lines.iter().map(|l| l.height).collect();
    heights.sort_by(|a, b| a.total_cmp(b));
    let med_h = heights[heights.len() / 2].max(1.0);

    let mut gaps: Vec<f32> = ocr_lines
        .windows(2)
        .map(|w| (w[1].y - (w[0].y + w[0].height)).max(0.0))
        .collect();
    gaps.sort_by(|a, b| a.total_cmp(b));
    // Lower-quartile gap represents typical intra-paragraph line spacing (so a 3-line snippet with
    // one single-line break and one paragraph break doesn't treat the paragraph gap as normal!).
    let base_gap = if gaps.is_empty() {
        0.0
    } else {
        gaps[(gaps.len().saturating_sub(1)) / 3]
    };

    // Estimate average character width for optional relative indentation on multi-line code blocks.
    let mut char_ws: Vec<f32> = ocr_lines
        .iter()
        .flat_map(|l| l.words.iter())
        .filter_map(|w| {
            let n = w.text.trim().chars().count();
            if n >= 2 && w.width > 1.0 {
                Some(w.width / n as f32)
            } else {
                None
            }
        })
        .collect();
    char_ws.sort_by(|a, b| a.total_cmp(b));
    let med_cw = if char_ws.is_empty() { med_h * 0.55 } else { char_ws[char_ws.len() / 2].max(2.0) };

    let min_x = ocr_lines.iter().map(|l| l.x).fold(f32::INFINITY, f32::min);
    // Preserve relative leading indentation only if there are multiple lines with distinct left
    // alignment (like indented code/bullets), not slight 1-char OCR jitter on flush-left text.
    let preserve_indent = ocr_lines.len() >= 2
        && ocr_lines.iter().any(|l| (l.x - min_x) >= med_cw * 2.2)
        && ocr_lines.iter().filter(|l| (l.x - min_x) < med_cw * 1.2).count() >= 1;

    let mut full = String::new();
    for (idx, line) in ocr_lines.iter().enumerate() {
        if idx > 0 {
            let prev = &ocr_lines[idx - 1];
            let gap = line.y - (prev.y + prev.height);
            let para_threshold = (med_h * 0.90).max(base_gap * 2.1 + 4.0);
            if gap > para_threshold {
                full.push_str("\n\n");
            } else {
                full.push('\n');
            }
        }
        if preserve_indent {
            let indent_px = (line.x - min_x).max(0.0);
            let spaces = (indent_px / med_cw).round() as usize;
            if spaces >= 2 {
                for _ in 0..spaces.min(24) {
                    full.push(' ');
                }
            }
        }
        full.push_str(&line.text);
    }

    (full, ocr_lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, x: f32, y: f32, width: f32, height: f32) -> OcrWord {
        OcrWord { text: text.into(), x, y, width, height, confidence: None }
    }

    #[test]
    fn joins_paths_and_urls_without_spurious_spaces() {
        // Simulates Windows OCR splitting `/cvmfs/cms.cern.ch/` into separate punctuation tokens.
        let line = vec![
            word("source", 0.0, 10.0, 48.0, 14.0),
            word("/", 56.0, 10.0, 6.0, 14.0),
            word("cvmfs", 63.0, 10.0, 40.0, 14.0),
            word("/", 103.5, 10.0, 6.0, 14.0),
            word("cms", 110.0, 10.0, 24.0, 14.0),
            word(".", 134.5, 10.0, 4.0, 14.0),
            word("cern", 139.0, 10.0, 32.0, 14.0),
            word(".", 171.5, 10.0, 4.0, 14.0),
            word("ch", 176.0, 10.0, 16.0, 14.0),
            word("/", 192.5, 10.0, 6.0, 14.0),
        ];
        assert_eq!(join_line_words(&line), "source /cvmfs/cms.cern.ch/");
    }

    #[test]
    fn preserves_normal_prose_spacing_and_column_tabs() {
        let line = vec![
            word("Hello", 0.0, 0.0, 40.0, 14.0),
            word("world", 48.0, 0.0, 40.0, 14.0),
            word("2026", 140.0, 0.0, 32.0, 14.0),
        ];
        assert_eq!(join_line_words(&line), "Hello world\t2026");
    }

    #[test]
    fn merges_horizontally_split_same_row_and_detects_paragraph_breaks() {
        let lines = vec![
            vec![word("Right", 120.0, 11.0, 40.0, 14.0)],
            vec![word("Left", 10.0, 10.0, 32.0, 14.0)],
            vec![word("Second", 10.0, 30.0, 48.0, 14.0), word("line", 66.0, 30.0, 32.0, 14.0)],
            vec![word("New", 10.0, 76.0, 24.0, 14.0), word("paragraph", 42.0, 76.0, 72.0, 14.0)],
        ];
        let (text, built) = reconstruct_layout(lines);
        assert_eq!(built.len(), 3);
        assert_eq!(text, "Left\tRight\nSecond line\n\nNew paragraph");
    }

    #[test]
    fn unmap_rect_inverts_scale_and_padding() {
        let img = RgbaImage::from_pixel(100, 40, Rgba([20, 20, 20, 255]));
        let prep = prepare_primary(&img, Some(2.0));
        assert_eq!(prep.scale, 2.0);
        assert_eq!(prep.pad, BORDER_PAD_PX);
        let (x, y, w, h) = prep.unmap_rect(
            BORDER_PAD_PX as f32 + 20.0,
            BORDER_PAD_PX as f32 + 10.0,
            40.0,
            16.0,
            100.0,
            40.0,
        );
        assert!((x - 10.0).abs() < 0.01);
        assert!((y - 5.0).abs() < 0.01);
        assert!((w - 20.0).abs() < 0.01);
        assert!((h - 8.0).abs() < 0.01);
    }

    #[test]
    fn dark_background_detection_and_enhanced_inversion() {
        let dark = RgbaImage::from_pixel(80, 40, Rgba([18, 22, 28, 255]));
        assert!(is_dark_background(&dark));
        let light = RgbaImage::from_pixel(80, 40, Rgba([245, 245, 245, 255]));
        assert!(!is_dark_background(&light));

        let prep = prepare_primary(&dark, Some(1.0));
        let inv = prepare_enhanced_bw(&prep, true);
        // Dark border inverted becomes bright background.
        assert!(inv.rgba.get_pixel(2, 2)[0] > 200);
    }
}
