// services/screen_ocr/mod.rs
//
// Cross-platform, highest-accuracy offline OCR for copying text from anywhere on screen or from
// any image opened in Briefcast:
//   - Windows: Windows.Media.Ocr + GDI BitBlt region capture (multi-pass upscaling + dark-mode
//     inversion + contrast enhancement).
//   - macOS:   Apple Vision VNRecognizeTextRequest (.accurate, language correction, auto language)
//     + CoreGraphics / screencapture region capture (Tesseract fallback).
//   - Linux:   Tesseract LSTM (--oem 1) + X11 (x11rb) / Wayland (grim/spectacle/gnome-screenshot)
//     region capture.
//
// Every command is `async fn` and runs heavy capture/OCR work via `responsiveness::blocking` so
// the UI thread never stalls.

use image::RgbaImage;
use serde::{Deserialize, Serialize};

use crate::services::responsiveness::blocking;
use crate::services::share::set_clipboard_text;

pub mod preprocess;

#[cfg(any(target_os = "linux", target_os = "macos", test))]
pub mod tesseract;

#[cfg(target_os = "windows")]
mod win;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "linux")]
mod linux;

pub use preprocess::{reconstruct_layout, OcrLine, OcrWord};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenOcrRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrStatus {
    pub available: bool,
    pub engine: String,
    pub language: Option<String>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenOcrResponse {
    pub text: String,
    pub lines: Vec<OcrLine>,
    pub line_count: usize,
    pub word_count: usize,
    pub engine: String,
    pub copied: bool,
}

/// Core OCR entry point operating on an arbitrary RGBA image (reused by screen selection,
/// Snip freeze-frame OCR, and Image Editor "Copy text").
pub fn recognize_rgba_image(img: &RgbaImage) -> Result<(String, Vec<OcrLine>, String), String> {
    if img.width() < 2 || img.height() < 2 {
        return Ok((String::new(), Vec::new(), platform_status().engine));
    }
    let (raw_lines, engine) = platform_recognize(img)?;
    let (text, lines) = reconstruct_layout(raw_lines);
    Ok((text, lines, engine))
}

fn platform_status() -> OcrStatus {
    #[cfg(target_os = "windows")]
    {
        win::status()
    }
    #[cfg(target_os = "macos")]
    {
        macos::status()
    }
    #[cfg(target_os = "linux")]
    {
        linux::status()
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        OcrStatus {
            available: false,
            engine: "Unsupported".into(),
            language: None,
            hint: Some("Screen text recognition isn't available on this platform.".into()),
        }
    }
}

fn platform_recognize(img: &RgbaImage) -> Result<(Vec<Vec<OcrWord>>, String), String> {
    #[cfg(target_os = "windows")]
    {
        win::recognize_rgba(img)
    }
    #[cfg(target_os = "macos")]
    {
        macos::recognize_rgba(img)
    }
    #[cfg(target_os = "linux")]
    {
        linux::recognize_rgba(img)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = img;
        Err("Screen text recognition isn't available on this platform.".into())
    }
}

fn platform_capture_overlay(
    window: &tauri::Window,
    rect: &ScreenOcrRect,
) -> Result<(RgbaImage, f32, f32), String> {
    #[cfg(target_os = "windows")]
    {
        win::capture_overlay_region(window, rect)
    }
    #[cfg(target_os = "macos")]
    {
        macos::capture_overlay_region(window, rect)
    }
    #[cfg(target_os = "linux")]
    {
        linux::capture_overlay_region(window, rect)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, rect);
        Err("Screen capture isn't available on this platform.".into())
    }
}

fn build_response(
    text: String,
    lines: Vec<OcrLine>,
    engine: String,
    should_copy: bool,
) -> ScreenOcrResponse {
    let copied = if should_copy && !text.trim().is_empty() {
        set_clipboard_text(&text)
            .map_err(|e| log::warn!("Screen OCR clipboard copy failed: {e}"))
            .is_ok()
    } else {
        false
    };
    let line_count = lines.len();
    let word_count = lines.iter().map(|l| l.words.len()).sum();
    ScreenOcrResponse {
        text,
        lines,
        line_count,
        word_count,
        engine,
        copied,
    }
}

fn scale_lines_to_css(lines: &mut [OcrLine], sx: f32, sy: f32) {
    let ix = 1.0 / sx.max(0.01);
    let iy = 1.0 / sy.max(0.01);
    for l in lines.iter_mut() {
        l.x *= ix;
        l.y *= iy;
        l.width *= ix;
        l.height *= iy;
        for w in l.words.iter_mut() {
            w.x *= ix;
            w.y *= iy;
            w.width *= ix;
            w.height *= iy;
        }
    }
}

/// Reports whether offline OCR is ready on this machine, which engine it uses, and any setup hint.
#[tauri::command]
pub async fn screen_ocr_status() -> Result<OcrStatus, String> {
    blocking(platform_status).await
}

/// Captures `rect` (in the calling overlay window's CSS pixels), runs high-accuracy OCR, optionally
/// copies the extracted text to the OS clipboard, and returns lines/words mapped back into CSS
/// pixels relative to `rect`'s top-left so the overlay can highlight each detected word.
#[tauri::command]
pub async fn screen_ocr_region(
    window: tauri::Window,
    rect: ScreenOcrRect,
    copy: Option<bool>,
) -> Result<ScreenOcrResponse, String> {
    if rect.width < 4.0 || rect.height < 4.0 {
        return Ok(build_response(String::new(), Vec::new(), platform_status().engine, false));
    }
    let should_copy = copy.unwrap_or(true);
    let (img, sx, sy) = blocking(move || platform_capture_overlay(&window, &rect)).await??;
    blocking(move || {
        let (text, mut lines, engine) = recognize_rgba_image(&img)?;
        scale_lines_to_css(&mut lines, sx, sy);
        Ok(build_response(text, lines, engine, should_copy))
    })
    .await?
}

/// Runs high-accuracy OCR on encoded image bytes (PNG/JPEG/WebP/etc.)—used by the Image Editor's
/// "Copy text" button—and copies the extracted text to the OS clipboard.
#[tauri::command]
pub async fn ocr_image_bytes(
    bytes: Vec<u8>,
    copy: Option<bool>,
) -> Result<ScreenOcrResponse, String> {
    let should_copy = copy.unwrap_or(true);
    blocking(move || {
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("Couldn't decode image for text extraction: {e}"))?
            .to_rgba8();
        let (text, lines, engine) = recognize_rgba_image(&img)?;
        Ok(build_response(text, lines, engine, should_copy))
    })
    .await?
}

/// Copies arbitrary plain text to the native OS clipboard (used when the user edits the OCR preview
/// or clicks "Single line" inside the floating overlay where WebView clipboard permissions can fail).
#[tauri::command]
pub async fn screen_ocr_copy_text(text: String) -> Result<(), String> {
    blocking(move || set_clipboard_text(&text)).await?
}

#[cfg(all(test, target_os = "windows"))]
mod win_tests {
    use super::*;

    /// Runs live Windows OCR against a real image file if present — verifies accuracy on real-world
    /// Zoom terminal screenshots without breaking CI when the local media file isn't present.
    #[test]
    fn recognizes_real_terminal_screenshot_when_available() {
        let sample = std::path::Path::new(
            r"C:\Users\DELL\.gemini\antigravity\brain\cc20fa85-de36-4270-9186-f96a98f8dffc\.user_uploaded\media_1797485613220_e5d72d09.jpg",
        );
        if !sample.exists() {
            return;
        }
        let full = image::open(sample).expect("open sample").to_rgba8();
        // Crop the bottom terminal commands area (`[psilva@lxplus971 ~]$ pwd`, `source /cvmfs/cms.cern.ch/`).
        let (fw, fh) = full.dimensions();
        let crop = image::imageops::crop_imm(
            &full,
            (fw as f32 * 0.20) as u32,
            (fh as f32 * 0.65) as u32,
            (fw as f32 * 0.45) as u32,
            (fh as f32 * 0.12) as u32,
        )
        .to_image();
        let (text, lines, engine) = recognize_rgba_image(&crop).expect("ocr succeeds");
        eprintln!("=== LIVE OCR ({engine}, {} lines) ===\n{text}\n===", lines.len());
        assert!(text.contains("psilva"), "expected psilva in: {text}");
        assert!(text.contains("971"), "expected 971 in: {text}");
        assert!(text.contains("pwd"), "expected pwd in: {text}");
        assert!(text.contains("/afs/cern.ch/user/p/psilva"), "expected clean path /afs/cern.ch/user/p/psilva in: {text}");
        assert!(text.contains("source /cvmfs/cms.cern.ch/"), "expected clean command in: {text}");
    }
}
