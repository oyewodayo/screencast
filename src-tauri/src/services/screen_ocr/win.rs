// services/screen_ocr/win.rs
//
// Windows backend for Copy Text:
//   - Screen region capture via GDI BitBlt + GetDIBits using the annotation overlay's own
//     ClientToScreen + GetDpiForWindow coordinate conversion (1:1 parity with Privacy Shield's
//     screen_blur/win.rs across multi-monitor & HiDPI setups).
//   - Offline OCR via Windows.Media.Ocr with multi-pass preprocessing (upscaling + border padding +
//     dark-mode inverted/contrast-stretched pass + small-text rescue pass) for maximum accuracy on
//     terminals, code, slides, and dense UI.

use image::RgbaImage;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
use windows::Media::Ocr::OcrEngine;
use windows::Security::Cryptography::CryptographicBuffer;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, ClientToScreen, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject,
    GetDC, GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
    DIB_RGB_COLORS, ROP_CODE, SRCCOPY,
};
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::HiDpi::GetDpiForWindow;

use super::preprocess::{
    is_dark_background, prepare_enhanced_bw, prepare_primary, score_pass, OcrWord, PreparedImage,
};
use super::{OcrStatus, ScreenOcrRect};

/// Checks if Windows OCR has at least one recognizer language available.
pub fn status() -> OcrStatus {
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    match create_engine() {
        Ok((_engine, lang)) => OcrStatus {
            available: true,
            engine: "Windows OCR".into(),
            language: Some(lang),
            hint: None,
        },
        Err(reason) => OcrStatus {
            available: false,
            engine: "Windows OCR".into(),
            language: None,
            hint: Some(reason),
        },
    }
}

fn create_engine() -> Result<(OcrEngine, String), String> {
    if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
        let lang = engine
            .RecognizerLanguage()
            .and_then(|l| l.LanguageTag())
            .map(|t| t.to_string())
            .unwrap_or_else(|_| "system".into());
        return Ok((engine, lang));
    }
    // Fall back to the first installed OCR language pack if the user's profile list has none.
    if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
        if let Ok(count) = langs.Size() {
            for i in 0..count {
                if let Ok(lang) = langs.GetAt(i) {
                    if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                        let tag = lang
                            .LanguageTag()
                            .map(|t| t.to_string())
                            .unwrap_or_else(|_| "installed".into());
                        return Ok((engine, tag));
                    }
                }
            }
        }
    }
    Err("No Windows OCR language pack is installed. Add a language in Windows Settings → Time & language → Language & region.".into())
}

/// Converts a CSS-pixel rect inside `overlay_hwnd` into physical screen pixels and returns
/// `(physical_rect, scale_factor)`.
pub fn overlay_rect_to_physical(overlay_hwnd: isize, r: &ScreenOcrRect) -> Result<(RECT, f64), String> {
    let hwnd = HWND(overlay_hwnd);
    let mut origin = POINT::default();
    unsafe {
        if !ClientToScreen(hwnd, &mut origin).as_bool() {
            return Err("Couldn't locate the overlay window on screen".into());
        }
        let dpi = GetDpiForWindow(hwnd);
        let scale = if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 };
        let left = origin.x + (r.x * scale).round() as i32;
        let top = origin.y + (r.y * scale).round() as i32;
        let width = (r.width * scale).round().max(1.0) as i32;
        let height = (r.height * scale).round().max(1.0) as i32;
        Ok((
            RECT {
                left,
                top,
                right: left + width,
                bottom: top + height,
            },
            scale,
        ))
    }
}

/// Captures the exact physical screen rectangle `(left, top, right, bottom)` as an opaque RgbaImage.
pub fn capture_physical_rect(rect: RECT) -> Result<RgbaImage, String> {
    let width = (rect.right - rect.left).max(1);
    let height = (rect.bottom - rect.top).max(1);
    if width > 16384 || height > 16384 {
        return Err("Selected region is too large to read".into());
    }

    unsafe {
        let screen = GetDC(HWND(0));
        if screen.is_invalid() {
            return Err("Failed to access the desktop screen".into());
        }
        let mem = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width, height);
        let old = SelectObject(mem, bitmap);
        let blit = BitBlt(
            mem,
            0,
            0,
            width,
            height,
            screen,
            rect.left,
            rect.top,
            ROP_CODE(SRCCOPY.0 | CAPTUREBLT.0),
        );

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down rows
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        let lines = GetDIBits(
            mem,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(mem, old);
        let _ = DeleteObject(bitmap);
        let _ = DeleteDC(mem);
        ReleaseDC(HWND(0), screen);

        blit.map_err(|e| format!("Screen capture failed: {e}"))?;
        if lines == 0 {
            return Err("Screen capture returned no pixels".into());
        }

        // BGRA -> RGBA, fully opaque.
        for px in pixels.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }

        RgbaImage::from_raw(width as u32, height as u32, pixels)
            .ok_or_else(|| "Couldn't assemble captured pixels".into())
    }
}

/// Captures a CSS-pixel rect from the calling overlay window. Returns `(image, scale_x, scale_y)`.
pub fn capture_overlay_region(
    window: &tauri::Window,
    rect: &ScreenOcrRect,
) -> Result<(RgbaImage, f32, f32), String> {
    let hwnd = window
        .hwnd()
        .map_err(|e| format!("Couldn't reach the overlay window: {e}"))?
        .0 as isize;
    let (phys, scale) = overlay_rect_to_physical(hwnd, rect)?;
    let img = capture_physical_rect(phys)?;
    let s = scale as f32;
    Ok((img, s, s))
}

fn run_winrt_ocr(engine: &OcrEngine, prep: &PreparedImage, orig_w: f32, orig_h: f32) -> Result<Vec<Vec<OcrWord>>, String> {
    let (w, h) = prep.rgba.dimensions();
    let bgra = prep.to_bgra_bytes();
    let buffer = CryptographicBuffer::CreateFromByteArray(&bgra)
        .map_err(|e| format!("OCR buffer creation failed: {e}"))?;
    let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
        &buffer,
        BitmapPixelFormat::Bgra8,
        w as i32,
        h as i32,
        BitmapAlphaMode::Premultiplied,
    )
    .map_err(|e| format!("OCR bitmap creation failed: {e}"))?;
    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("OCR recognition failed to start: {e}"))?
        .get()
        .map_err(|e| format!("OCR recognition failed: {e}"))?;

    let mut lines = Vec::new();
    for line in result.Lines().map_err(|e| format!("OCR lines read failed: {e}"))? {
        let mut words = Vec::new();
        for word in line.Words().map_err(|e| format!("OCR words read failed: {e}"))? {
            let text = word.Text().map_err(|e| format!("OCR word read failed: {e}"))?.to_string();
            let r = word.BoundingRect().map_err(|e| format!("OCR bounds read failed: {e}"))?;
            let (ox, oy, ow, oh) = prep.unmap_rect(r.X, r.Y, r.Width, r.Height, orig_w, orig_h);
            words.push(OcrWord {
                text,
                x: ox,
                y: oy,
                width: ow,
                height: oh,
                confidence: None,
            });
        }
        if !words.is_empty() {
            lines.push(words);
        }
    }
    Ok(lines)
}

/// Multi-pass high-accuracy Windows OCR on an RGBA image.
pub fn recognize_rgba(img: &RgbaImage) -> Result<(Vec<Vec<OcrWord>>, String), String> {
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    let (engine, lang) = create_engine()?;
    let (orig_w, orig_h) = (img.width() as f32, img.height() as f32);
    let dark = is_dark_background(img);

    // Pass 1: Upscaled + padded natural colors.
    let primary = prepare_primary(img, None);
    let mut best_lines = run_winrt_ocr(&engine, &primary, orig_w, orig_h)?;
    let mut best_score = score_pass(&best_lines);

    // Pass 2: High-contrast black-on-white enhanced variant (inverted for dark mode, contrast-stretched
    // + sharpened for light/low-contrast screens). Almost always improves dark terminals & compressed shares.
    if dark || best_score < 40.0 {
        let enhanced = prepare_enhanced_bw(&primary, dark);
        if let Ok(cand) = run_winrt_ocr(&engine, &enhanced, orig_w, orig_h) {
            let s = score_pass(&cand);
            // Slightly prefer the enhanced pass on ties when dark-mode, otherwise require a real gain.
            let margin = if dark { 0.98 } else { 1.04 };
            if s > best_score * margin {
                best_lines = cand;
                best_score = s;
            }
        }
    }

    // Pass 3 (rescue): If a small/medium crop still yielded nothing or almost nothing, try a 3x
    // upscaled enhanced pass (rescues tiny 9-11px UI labels or 1080p terminal lines).
    if best_score < 8.0 && img.width().max(img.height()) <= 1000 && primary.scale < 2.9 {
        let big = prepare_primary(img, Some(3.0));
        let big_bw = prepare_enhanced_bw(&big, dark);
        for candidate_prep in [&big, &big_bw] {
            if let Ok(cand) = run_winrt_ocr(&engine, candidate_prep, orig_w, orig_h) {
                let s = score_pass(&cand);
                if s > best_score {
                    best_lines = cand;
                    best_score = s;
                }
            }
        }
    }

    Ok((best_lines, format!("Windows OCR ({lang})")))
}
