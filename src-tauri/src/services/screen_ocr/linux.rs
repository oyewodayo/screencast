// services/screen_ocr/linux.rs
//
// Linux backend for Copy Text:
//   - X11 screen region capture via pure-Rust x11rb `get_image` (same proven path as
//     commands/screen_color.rs);
//   - Wayland screen region capture via `grim` (wlroots compositors like Sway/Hyprland) with
//     `spectacle` / `gnome-screenshot` fallbacks;
//   - Highest-accuracy offline OCR via Tesseract LSTM (`--oem 1`) with multi-pass preprocessing.

use image::{imageops, RgbaImage};
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat, ImageOrder};

use crate::services::responsiveness::output_with_timeout;
use crate::services::utility::find_on_path;
use crate::services::wayland_portal::is_wayland_session;

use super::preprocess::OcrWord;
use super::tesseract;
use super::{OcrStatus, ScreenOcrRect};

static TMP_CAP_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempCap(PathBuf);
impl TempCap {
    fn new() -> Self {
        let n = TMP_CAP_SEQ.fetch_add(1, Ordering::Relaxed);
        Self(std::env::temp_dir().join(format!(
            "briefcast_ocr_linux_{}_{}.png",
            std::process::id(),
            n
        )))
    }
}
impl Drop for TempCap {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn status() -> OcrStatus {
    if tesseract::tesseract_path().is_some() {
        OcrStatus {
            available: true,
            engine: "Tesseract LSTM".into(),
            language: Some("eng".into()),
            hint: None,
        }
    } else {
        OcrStatus {
            available: false,
            engine: "Tesseract LSTM".into(),
            language: None,
            hint: Some(tesseract::install_hint().into()),
        }
    }
}

fn capture_x11(x: i32, y: i32, w: i32, h: i32) -> Result<RgbaImage, String> {
    let (conn, screen_num) = x11rb::connect(None)
        .map_err(|e| format!("Couldn't reach the X11 display: {e}"))?;
    let screen = &conn.setup().roots[screen_num];
    let root = screen.root;
    let sw = screen.width_in_pixels as i32;
    let sh = screen.height_in_pixels as i32;

    let gx = x.clamp(0, (sw - 1).max(0));
    let gy = y.clamp(0, (sh - 1).max(0));
    let gw = (x + w).clamp(gx + 1, sw) - gx;
    let gh = (y + h).clamp(gy + 1, sh) - gy;
    if gw <= 0 || gh <= 0 {
        return Err("Selected region is outside the display".into());
    }

    let image = conn
        .get_image(
            ImageFormat::Z_PIXMAP,
            root,
            gx as i16,
            gy as i16,
            gw as u16,
            gh as u16,
            !0,
        )
        .map_err(|e| format!("X11 screen capture failed: {e}"))?
        .reply()
        .map_err(|e| format!("X11 screen capture failed: {e}"))?;

    let bpp = conn
        .setup()
        .pixmap_formats
        .iter()
        .find(|f| f.depth == image.depth)
        .map(|f| f.bits_per_pixel)
        .unwrap_or(0);
    if bpp != 32 && bpp != 24 {
        return Err(format!("Unsupported X11 display depth ({bpp} bpp)"));
    }
    let bytes = (bpp / 8) as usize;
    let msb_first = conn.setup().image_byte_order == ImageOrder::MSB_FIRST;
    let stride = image.data.len() / (gh as usize).max(1);

    let mut rgba = vec![0u8; (gw as usize) * (gh as usize) * 4];
    for row in 0..gh as usize {
        for col in 0..gw as usize {
            let s = row * stride + col * bytes;
            let px = &image.data[s..s + bytes];
            let (r, g, b) = match (bytes, msb_first) {
                (4, false) | (3, false) => (px[2], px[1], px[0]),
                (4, true) => (px[1], px[2], px[3]),
                _ => (px[0], px[1], px[2]),
            };
            let d = (row * gw as usize + col) * 4;
            rgba[d] = r;
            rgba[d + 1] = g;
            rgba[d + 2] = b;
            rgba[d + 3] = 255;
        }
    }

    RgbaImage::from_raw(gw as u32, gh as u32, rgba)
        .ok_or_else(|| "Failed to assemble X11 screen capture".into())
}

fn capture_wayland(x: i32, y: i32, w: i32, h: i32) -> Result<RgbaImage, String> {
    if let Some(grim) = find_on_path("grim") {
        let geom = format!("{},{} {}x{}", x.max(0), y.max(0), w.max(1), h.max(1));
        let mut cmd = Command::new(grim);
        cmd.args(["-g", &geom, "-"]);
        if let Ok(out) = output_with_timeout(cmd, Duration::from_secs(8)) {
            if out.status.success() && !out.stdout.is_empty() {
                if let Ok(img) = image::load_from_memory(&out.stdout) {
                    return Ok(img.to_rgba8());
                }
            }
        }
    }

    // Fallback for KDE / GNOME Wayland: full-screen shot via desktop tool, then crop.
    let tmp = TempCap::new();
    let captured = if let Some(spectacle) = find_on_path("spectacle") {
        let mut cmd = Command::new(spectacle);
        cmd.args(["-b", "-n", "-f", "-o"]).arg(&tmp.0);
        output_with_timeout(cmd, Duration::from_secs(8))
            .map(|o| o.status.success())
            .unwrap_or(false)
    } else if let Some(gnome) = find_on_path("gnome-screenshot") {
        let mut cmd = Command::new(gnome);
        cmd.args(["-f"]).arg(&tmp.0);
        output_with_timeout(cmd, Duration::from_secs(8))
            .map(|o| o.status.success())
            .unwrap_or(false)
    } else {
        false
    };

    if captured && tmp.0.exists() {
        let full = image::open(&tmp.0)
            .map_err(|e| format!("Failed to read Wayland screenshot: {e}"))?
            .to_rgba8();
        let cx = (x.max(0) as u32).min(full.width().saturating_sub(1));
        let cy = (y.max(0) as u32).min(full.height().saturating_sub(1));
        let cw = (w.max(1) as u32).min(full.width().saturating_sub(cx)).max(1);
        let ch = (h.max(1) as u32).min(full.height().saturating_sub(cy)).max(1);
        return Ok(imageops::crop_imm(&full, cx, cy, cw, ch).to_image());
    }

    Err("Screen capture on Wayland requires `grim` (Sway/Hyprland), `spectacle` (KDE), `gnome-screenshot` (GNOME), or an X11 session.".into())
}

pub fn capture_overlay_region(
    window: &tauri::Window,
    rect: &ScreenOcrRect,
) -> Result<(RgbaImage, f32, f32), String> {
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let pos = window
        .outer_position()
        .map_err(|e| format!("Couldn't locate overlay window: {e}"))?;
    let phys_x = pos.x + (rect.x * scale).round() as i32;
    let phys_y = pos.y + (rect.y * scale).round() as i32;
    let phys_w = (rect.width * scale).round().max(1.0) as i32;
    let phys_h = (rect.height * scale).round().max(1.0) as i32;

    let img = if is_wayland_session() {
        capture_wayland(phys_x, phys_y, phys_w, phys_h)
            .or_else(|e| capture_x11(phys_x, phys_y, phys_w, phys_h).map_err(|_| e))?
    } else {
        capture_x11(phys_x, phys_y, phys_w, phys_h)?
    };
    let sx = (img.width() as f64 / rect.width.max(1.0)) as f32;
    let sy = (img.height() as f64 / rect.height.max(1.0)) as f32;
    Ok((img, sx.max(0.1), sy.max(0.1)))
}

pub fn recognize_rgba(img: &RgbaImage) -> Result<(Vec<Vec<OcrWord>>, String), String> {
    tesseract::recognize_rgba(img)
}
