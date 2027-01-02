// services/screen_ocr/tesseract.rs
//
// Shared Tesseract LSTM (`--oem 1 --psm 6 tsv`) runner used as the primary engine on Linux and as
// a fallback on macOS. Runs the same multi-pass upscaling + border-padding + dark-mode inversion
// pipeline as Windows/macOS and parses per-word bounding boxes and confidences from TSV output.
#![cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]

use image::RgbaImage;
use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use crate::services::responsiveness::output_with_timeout;
use crate::services::utility::find_on_path;

use super::preprocess::{
    is_dark_background, prepare_enhanced_bw, prepare_primary, score_pass, OcrWord, PreparedImage,
};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempPng(PathBuf);
impl TempPng {
    fn new() -> Self {
        let n = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        Self(std::env::temp_dir().join(format!(
            "briefcast_ocr_tess_{}_{}.png",
            std::process::id(),
            n
        )))
    }
}
impl Drop for TempPng {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn tesseract_path() -> Option<PathBuf> {
    find_on_path("tesseract")
}

pub fn install_hint() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Install Tesseract (`brew install tesseract`) to enable OCR fallback."
    }
    #[cfg(target_os = "linux")]
    {
        "Install Tesseract OCR (`sudo apt install tesseract-ocr` on Debian/Ubuntu, `sudo dnf install tesseract` on Fedora, or `sudo pacman -S tesseract` on Arch)."
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        "Tesseract OCR is not installed on this system."
    }
}

/// Parses Tesseract TSV output into grouped lines of `OcrWord`s mapped back to original crop pixels.
pub fn parse_tsv(tsv: &str, prep: &PreparedImage, orig_w: f32, orig_h: f32) -> Vec<Vec<OcrWord>> {
    // Key: (block_num, par_num, line_num) preserves Tesseract's reading order.
    let mut grouped: BTreeMap<(i32, i32, i32), Vec<OcrWord>> = BTreeMap::new();
    for (idx, line) in tsv.lines().enumerate() {
        if idx == 0 {
            continue; // header row
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        let level: i32 = cols[0].parse().unwrap_or(0);
        if level != 5 {
            continue; // level 5 = word
        }
        let text = cols[11].trim();
        if text.is_empty() {
            continue;
        }
        let conf_raw: f32 = cols[10].parse().unwrap_or(-1.0);
        if conf_raw < 0.0 {
            continue;
        }
        let block: i32 = cols[2].parse().unwrap_or(0);
        let par: i32 = cols[3].parse().unwrap_or(0);
        let line_no: i32 = cols[4].parse().unwrap_or(0);
        let left: f32 = cols[6].parse().unwrap_or(0.0);
        let top: f32 = cols[7].parse().unwrap_or(0.0);
        let width: f32 = cols[8].parse().unwrap_or(1.0);
        let height: f32 = cols[9].parse().unwrap_or(1.0);

        let (ox, oy, ow, oh) = prep.unmap_rect(left, top, width, height, orig_w, orig_h);
        grouped.entry((block, par, line_no)).or_default().push(OcrWord {
            text: text.to_string(),
            x: ox,
            y: oy,
            width: ow,
            height: oh,
            confidence: Some((conf_raw / 100.0).clamp(0.0, 1.0)),
        });
    }
    grouped.into_values().collect()
}

fn run_one(
    bin: &PathBuf,
    prep: &PreparedImage,
    psm: &str,
    orig_w: f32,
    orig_h: f32,
) -> Result<Vec<Vec<OcrWord>>, String> {
    let tmp = TempPng::new();
    prep.rgba
        .save(&tmp.0)
        .map_err(|e| format!("Failed to stage image for Tesseract: {e}"))?;

    let mut cmd = Command::new(bin);
    cmd.arg(&tmp.0)
        .arg("stdout")
        .args(["--oem", "1", "--psm", psm, "-c", "preserve_interword_spaces=1", "tsv"]);

    let out = output_with_timeout(cmd, Duration::from_secs(20)).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            format!("Tesseract is not installed. {}", install_hint())
        } else {
            format!("Failed to start Tesseract: {e}")
        }
    })?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Tesseract OCR failed: {}", stderr.trim()));
    }
    let tsv = String::from_utf8_lossy(&out.stdout);
    Ok(parse_tsv(&tsv, prep, orig_w, orig_h))
}

pub fn recognize_rgba(img: &RgbaImage) -> Result<(Vec<Vec<OcrWord>>, String), String> {
    let bin = tesseract_path()
        .ok_or_else(|| format!("Tesseract OCR is not installed. {}", install_hint()))?;
    let (orig_w, orig_h) = (img.width() as f32, img.height() as f32);
    let dark = is_dark_background(img);

    // Tesseract LSTM performs best on crisp black text on a white background (especially for dark
    // terminals/IDEs). Run enhanced black-on-white + natural and keep the higher-scoring pass.
    let primary = prepare_primary(img, None);
    let enhanced = prepare_enhanced_bw(&primary, dark);
    // Single-line crops benefit from PSM 7 fallback if block mode (PSM 6) misses text.
    let psm_primary = if img.height() <= 48 { "7" } else { "6" };

    let mut best_lines = run_one(&bin, &enhanced, psm_primary, orig_w, orig_h)?;
    let mut best_score = score_pass(&best_lines);

    if let Ok(cand) = run_one(&bin, &primary, psm_primary, orig_w, orig_h) {
        let s = score_pass(&cand);
        if s > best_score * 1.03 {
            best_lines = cand;
            best_score = s;
        }
    }

    if best_score < 8.0 && psm_primary != "3" {
        if let Ok(cand) = run_one(&bin, &enhanced, "3", orig_w, orig_h) {
            if score_pass(&cand) > best_score {
                best_lines = cand;
            }
        }
    }

    Ok((best_lines, "Tesseract LSTM".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn parses_tesseract_tsv_and_unmaps_coordinates() {
        let img = RgbaImage::from_pixel(200, 80, Rgba([255, 255, 255, 255]));
        let prep = prepare_primary(&img, Some(2.0));
        let p = prep.pad as i32;
        let tsv = format!(
            "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
             4\t1\t1\t1\t1\t0\t{x}\t{y}\t100\t20\t-1\t\n\
             5\t1\t1\t1\t1\t1\t{x}\t{y}\t40\t20\t96.5\tHello\n\
             5\t1\t1\t1\t1\t2\t{x2}\t{y}\t44\t20\t92.0\tworld\n",
            x = p + 20,
            x2 = p + 70,
            y = p + 10
        );
        let lines = parse_tsv(&tsv, &prep, 200.0, 80.0);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].len(), 2);
        assert_eq!(lines[0][0].text, "Hello");
        assert!((lines[0][0].x - 10.0).abs() < 0.01);
        assert!((lines[0][0].y - 5.0).abs() < 0.01);
        assert!((lines[0][0].confidence.unwrap() - 0.965).abs() < 0.01);
    }
}
