// services/screen_blur/linux.rs
//
// Native Linux Live Desktop Privacy Shield on X11 (pure-Rust `x11rb` — zero libX11/libxcb .so):
//
// - Each privacy region is a borderless `override_redirect` X11 overlay window with an empty
//   `XShape SK::INPUT` rectangle list so clicks, drags, and typing pass straight through to
//   applications underneath (matching Windows `WS_EX_TRANSPARENT` and macOS `ignoresMouseEvents`).
// - Uses `_NET_WM_WINDOW_OPACITY` translucent frost tuned by `strength` (`0..100`) on composited
//   desktops, and fails closed to solid dark slate when no compositor is active.
// - Supports `toggle_window` (`Ctrl+Alt+B`) via `_NET_ACTIVE_WINDOW` geometry lookup.
// - On pure Wayland (without an X11 display), returns a clear non-crashing message.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Window};
use x11rb::connection::Connection;
use x11rb::protocol::shape;
use x11rb::protocol::xproto::{
    AtomEnum, ClipOrdering, ConfigureWindowAux, ConnectionExt, CreateWindowAux, PropMode,
    StackMode, WindowClass,
};
use x11rb::wrapper::ConnectionExt as WrapperConnectionExt;

use super::{BlurConfig, BlurRect, BlurRegion, GestureMode, CHANGED_EVENT};

#[derive(Clone)]
struct LinuxBlurEntry {
    xid: u32,
    rect: BlurRect,
    auto: bool,
    label: Option<String>,
}

struct LinuxBlurState {
    regions: HashMap<String, LinuxBlurEntry>,
    strength: f64,
}

impl Default for LinuxBlurState {
    fn default() -> Self {
        Self {
            regions: HashMap::new(),
            strength: 50.0,
        }
    }
}

fn state_lock() -> &'static Mutex<LinuxBlurState> {
    static STATE: OnceLock<Mutex<LinuxBlurState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(LinuxBlurState::default()))
}

fn snapshot_regions(guard: &LinuxBlurState) -> Vec<BlurRegion> {
    guard
        .regions
        .iter()
        .map(|(id, e)| BlurRegion {
            id: id.clone(),
            rect: e.rect,
            visible: true,
            anchored: false,
            auto: e.auto,
            label: e.label.clone(),
        })
        .collect()
}

fn emit_changed(app: &AppHandle) {
    let list = {
        let guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        snapshot_regions(&guard)
    };
    let _ = app.emit(CHANGED_EVENT, &list);
}

fn opacity_cardinal(strength: f64) -> u32 {
    let t = strength.clamp(0.0, 100.0) / 100.0;
    // Always opaque enough (0.88..0.99) to guarantee secrets stay unreadable even without a
    // blur compositor plugin.
    let alpha = 0.88 + 0.11 * t;
    (alpha * (u32::MAX as f64)).round() as u32
}

fn apply_opacity(conn: &impl Connection, xid: u32, strength: f64) {
    if let Ok(cookie) = conn.intern_atom(false, b"_NET_WM_WINDOW_OPACITY") {
        if let Ok(reply) = cookie.reply() {
            let val = opacity_cardinal(strength);
            let _ = conn.change_property32(
                PropMode::REPLACE,
                xid,
                reply.atom,
                AtomEnum::CARDINAL,
                &[val],
            );
        }
    }
}

fn to_x11_bounds(window: &Window, rect: BlurRect) -> (i16, i16, u16, u16) {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (ox, oy) = window
        .outer_position()
        .map(|p| (p.x as f64, p.y as f64))
        .unwrap_or((0.0, 0.0));
    let x = (ox + rect.x * scale)
        .round()
        .clamp(i16::MIN as f64, i16::MAX as f64) as i16;
    let y = (oy + rect.y * scale)
        .round()
        .clamp(i16::MIN as f64, i16::MAX as f64) as i16;
    let w = ((rect.width.max(12.0) * scale).round() as u32).clamp(12, u16::MAX as u32) as u16;
    let h = ((rect.height.max(12.0) * scale).round() as u32).clamp(12, u16::MAX as u32) as u16;
    (x, y, w, h)
}

fn create_or_update_x11(
    existing_xid: Option<u32>,
    px: i16,
    py: i16,
    pw: u16,
    ph: u16,
    strength: f64,
) -> Result<u32, String> {
    let (conn, screen_num) = x11rb::connect(None).map_err(|e| {
        format!(
            "Live Privacy Shield requires an X11 or XWayland display on Linux ({e}). \
             On pure Wayland, use Blur or Find & Hide in the Video Editor after recording."
        )
    })?;
    let screen = &conn.setup().roots[screen_num];

    if let Some(xid) = existing_xid {
        let _ = conn.configure_window(
            xid,
            &ConfigureWindowAux::new()
                .x(px as i32)
                .y(py as i32)
                .width(pw as u32)
                .height(ph as u32)
                .stack_mode(StackMode::ABOVE),
        );
        apply_opacity(&conn, xid, strength);
        let _ = conn.flush();
        return Ok(xid);
    }

    let xid = conn
        .generate_id()
        .map_err(|e| format!("X11 generate_id failed: {e}"))?;
    // Frosted dark slate pixel (0x1b1f2a) — fails closed when uncomposited.
    let frost_pixel: u32 = 0x001b1f2a;
    conn.create_window(
        screen.root_depth,
        xid,
        screen.root,
        px,
        py,
        pw,
        ph,
        0,
        WindowClass::INPUT_OUTPUT,
        screen.root_visual,
        &CreateWindowAux::new()
            .background_pixel(frost_pixel)
            .override_redirect(1),
    )
    .map_err(|e| format!("X11 create_window failed: {e}"))?;

    // Empty XShape INPUT region makes the window 100% click-through.
    let _ = shape::rectangles(
        &conn,
        shape::SO::SET,
        shape::SK::INPUT,
        ClipOrdering::UNSORTED,
        xid,
        0,
        0,
        &[],
    );
    apply_opacity(&conn, xid, strength);
    let _ = conn.map_window(xid);
    let _ = conn.flush();
    Ok(xid)
}

fn destroy_x11(xids: Vec<u32>) {
    if xids.is_empty() {
        return;
    }
    if let Ok((conn, _)) = x11rb::connect(None) {
        for xid in xids {
            if xid != 0 {
                let _ = conn.destroy_window(xid);
            }
        }
        let _ = conn.flush();
    }
}

pub fn set(app: &AppHandle, window: &Window, id: String, rect: BlurRect) -> Result<(), String> {
    let (px, py, pw, ph) = to_x11_bounds(window, rect);
    let (existing, strength) = {
        let guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        (guard.regions.get(&id).map(|e| e.xid), guard.strength)
    };
    let xid = create_or_update_x11(existing, px, py, pw, ph, strength)?;
    {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        let entry = guard.regions.entry(id).or_insert(LinuxBlurEntry {
            xid,
            rect,
            auto: false,
            label: None,
        });
        entry.xid = xid;
        entry.rect = rect;
    }
    emit_changed(app);
    Ok(())
}

pub fn gesture_begin(
    app: &AppHandle,
    window: &Window,
    id: String,
    _mode: GestureMode,
    rect: BlurRect,
    _pointer: (f64, f64),
) -> Result<(), String> {
    set(app, window, id, rect)
}

pub fn gesture_end(app: &AppHandle, window: &Window, id: String, rect: BlurRect) -> Result<(), String> {
    set(app, window, id, rect)
}

pub fn remove(app: &AppHandle, id: String) -> Result<(), String> {
    let removed = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.remove(&id).map(|e| e.xid)
    };
    if let Some(xid) = removed {
        destroy_x11(vec![xid]);
    }
    emit_changed(app);
    Ok(())
}

pub fn clear(app: &AppHandle) -> Result<(), String> {
    let xids: Vec<u32> = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.drain().map(|(_, e)| e.xid).collect()
    };
    destroy_x11(xids);
    emit_changed(app);
    Ok(())
}

pub fn list() -> Result<Vec<BlurRegion>, String> {
    let guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
    Ok(snapshot_regions(&guard))
}

pub fn configure(config: BlurConfig) -> Result<(), String> {
    let (xids, strength): (Vec<u32>, f64) = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        if let Some(s) = config.strength {
            guard.strength = s.clamp(0.0, 100.0);
        }
        (guard.regions.values().map(|e| e.xid).collect(), guard.strength)
    };
    if !xids.is_empty() {
        if let Ok((conn, _)) = x11rb::connect(None) {
            for xid in xids {
                apply_opacity(&conn, xid, strength);
            }
            let _ = conn.flush();
        }
    }
    Ok(())
}

/// Blurs or unblurs the active X11 window (`Ctrl+Alt+B`).
pub fn toggle_window(app: &AppHandle) -> Result<(), String> {
    const WHOLE_ID: &str = "linux-whole-window";
    let existing = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.remove(WHOLE_ID).map(|e| e.xid)
    };
    if let Some(xid) = existing {
        destroy_x11(vec![xid]);
        emit_changed(app);
        return Ok(());
    }

    let (conn, screen_num) = x11rb::connect(None)
        .map_err(|e| format!("Active-window blur requires an X11 display ({e})"))?;
    let screen = &conn.setup().roots[screen_num];

    let mut target_bounds: Option<(i16, i16, u16, u16)> = None;
    if let Ok(atom_cookie) = conn.intern_atom(false, b"_NET_ACTIVE_WINDOW") {
        if let Ok(atom_reply) = atom_cookie.reply() {
            if let Some(prop) = conn
                .get_property(false, screen.root, atom_reply.atom, AtomEnum::WINDOW, 0, 1)
                .ok()
                .and_then(|c| c.reply().ok())
            {
                if let Some(active_win) = prop.value32().and_then(|mut it| it.next()) {
                    if active_win != 0 {
                        if let (Some(geom), Some(coords)) = (
                            conn.get_geometry(active_win).ok().and_then(|c| c.reply().ok()),
                            conn.translate_coordinates(active_win, screen.root, 0, 0)
                                .ok()
                                .and_then(|c| c.reply().ok()),
                        ) {
                            if geom.width >= 40 && geom.height >= 40 {
                                target_bounds =
                                    Some((coords.dst_x, coords.dst_y, geom.width, geom.height));
                            }
                        }
                    }
                }
            }
        }
    }

    let (px, py, pw, ph) =
        target_bounds.unwrap_or((0, 0, screen.width_in_pixels, screen.height_in_pixels));
    let strength = state_lock()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .strength;
    let xid = create_or_update_x11(None, px, py, pw, ph, strength)?;
    {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.insert(
            WHOLE_ID.to_string(),
            LinuxBlurEntry {
                xid,
                rect: BlurRect {
                    x: px as f64,
                    y: py as f64,
                    width: pw as f64,
                    height: ph as f64,
                },
                auto: true,
                label: Some("Whole window".to_string()),
            },
        );
    }
    emit_changed(app);
    Ok(())
}

pub fn ocr_language() -> Option<String> {
    crate::services::utility::find_on_path("tesseract")
        .map(|_| "Tesseract OCR (Linux)".to_string())
}
