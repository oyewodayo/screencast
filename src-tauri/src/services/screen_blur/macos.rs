// services/screen_blur/macos.rs
//
// Native macOS Live Desktop Privacy Shield backed by AppKit borderless click-through floating
// `NSWindow` + `NSVisualEffectView` (behind-window desktop blur).
//
// - Each blur region is an `NSFloatingWindowLevel` borderless window with
//   `ignoresMouseEvents = YES` (clicks/typing pass cleanly to apps underneath) and
//   `sharingType = NSWindowSharingReadOnly` (explicitly visible inside screen recordings & shares).
// - `NSVisualEffectView` (`NSVisualEffectBlendingModeBehindWindow`, `NSVisualEffectStateActive`)
//   blurs live desktop pixels behind the window at 60 fps via macOS WindowServer/CoreAnimation.
// - Intel (`x86_64`) and Apple Silicon (`aarch64`) ABI-safe: uses `objc_msgSend_stret` for
//   32-byte `NSRect` returns on `x86_64`.

use std::collections::HashMap;
use std::ffi::{c_char, c_void};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager, Window};

use super::{BlurConfig, BlurRect, BlurRegion, GestureMode, CHANGED_EVENT};

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct NSPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct NSSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct NSRect {
    origin: NSPoint,
    size: NSSize,
}

#[link(name = "AppKit", kind = "framework")]
#[link(name = "QuartzCore", kind = "framework")]
#[link(name = "CoreGraphics", kind = "framework")]
#[link(name = "objc", kind = "dylib")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
    #[cfg(target_arch = "x86_64")]
    fn objc_msgSend_stret();
    fn CGMainDisplayID() -> u32;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
    fn CGDisplayBounds(display: u32) -> NSRect;
}

unsafe fn sel(name: &[u8]) -> *mut c_void {
    sel_registerName(name.as_ptr() as *const c_char)
}

unsafe fn msg_ptr(obj: *mut c_void, s: *mut c_void) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s)
}

unsafe fn msg_void(obj: *mut c_void, s: *mut c_void) {
    let f: extern "C" fn(*mut c_void, *mut c_void) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s)
}

unsafe fn msg_void_bool(obj: *mut c_void, s: *mut c_void, v: i8) {
    let f: extern "C" fn(*mut c_void, *mut c_void, i8) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, v)
}

unsafe fn msg_void_isize(obj: *mut c_void, s: *mut c_void, v: isize) {
    let f: extern "C" fn(*mut c_void, *mut c_void, isize) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, v)
}

unsafe fn msg_void_usize(obj: *mut c_void, s: *mut c_void, v: usize) {
    let f: extern "C" fn(*mut c_void, *mut c_void, usize) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, v)
}

unsafe fn msg_void_ptr(obj: *mut c_void, s: *mut c_void, p: *mut c_void) {
    let f: extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, p)
}

unsafe fn msg_void_f64(obj: *mut c_void, s: *mut c_void, v: f64) {
    let f: extern "C" fn(*mut c_void, *mut c_void, f64) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, v)
}

unsafe fn msg_init_window(
    obj: *mut c_void,
    s: *mut c_void,
    rect: NSRect,
    style: usize,
    backing: usize,
    defer: i8,
) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void, NSRect, usize, usize, i8) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, rect, style, backing, defer)
}

unsafe fn msg_init_frame(obj: *mut c_void, s: *mut c_void, rect: NSRect) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void, NSRect) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, rect)
}

unsafe fn msg_set_frame_display(obj: *mut c_void, s: *mut c_void, rect: NSRect, display: i8) {
    let f: extern "C" fn(*mut c_void, *mut c_void, NSRect, i8) =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s, rect, display)
}

unsafe fn msg_color_rgba(
    cls: *mut c_void,
    s: *mut c_void,
    r: f64,
    g: f64,
    b: f64,
    a: f64,
) -> *mut c_void {
    let f: extern "C" fn(*mut c_void, *mut c_void, f64, f64, f64, f64) -> *mut c_void =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(cls, s, r, g, b, a)
}

#[cfg(target_arch = "x86_64")]
unsafe fn msg_rect(obj: *mut c_void, s: *mut c_void) -> NSRect {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> NSRect =
        std::mem::transmute(objc_msgSend_stret as *const c_void);
    f(obj, s)
}

#[cfg(not(target_arch = "x86_64"))]
unsafe fn msg_rect(obj: *mut c_void, s: *mut c_void) -> NSRect {
    let f: extern "C" fn(*mut c_void, *mut c_void) -> NSRect =
        std::mem::transmute(objc_msgSend as *const c_void);
    f(obj, s)
}

#[derive(Clone)]
struct MacBlurEntry {
    ns_window: isize,
    rect: BlurRect,
    auto: bool,
    label: Option<String>,
}

struct MacBlurState {
    regions: HashMap<String, MacBlurEntry>,
    strength: f64,
}

impl Default for MacBlurState {
    fn default() -> Self {
        Self {
            regions: HashMap::new(),
            strength: 50.0,
        }
    }
}

fn state_lock() -> &'static Mutex<MacBlurState> {
    static STATE: OnceLock<Mutex<MacBlurState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(MacBlurState::default()))
}

fn snapshot_regions(guard: &MacBlurState) -> Vec<BlurRegion> {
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

fn frost_alpha(strength: f64) -> f64 {
    let t = (strength.clamp(0.0, 100.0)) / 100.0;
    0.16 + 0.54 * t
}

/// Converts overlay-local CSS rect (top-left origin) into AppKit global screen coordinates
/// (bottom-left origin on primary display).
fn overlay_rect_to_cocoa(window: &Window, rect: BlurRect) -> NSRect {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let (ox, oy) = window
        .outer_position()
        .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
        .unwrap_or((0.0, 0.0));
    let main_bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
    let primary_h = if main_bounds.size.height > 0.0 {
        main_bounds.size.height
    } else {
        unsafe { CGDisplayPixelsHigh(CGMainDisplayID()) as f64 }
    };
    let screen_x = ox + rect.x;
    let screen_top_y = oy + rect.y;
    let cocoa_y = primary_h - (screen_top_y + rect.height.max(12.0));
    NSRect {
        origin: NSPoint {
            x: screen_x,
            y: cocoa_y,
        },
        size: NSSize {
            width: rect.width.max(12.0),
            height: rect.height.max(12.0),
        },
    }
}

fn create_or_update_panel(
    app: &AppHandle,
    existing_win: Option<isize>,
    cocoa_frame: NSRect,
    strength: f64,
) -> Result<isize, String> {
    let alpha = frost_alpha(strength);
    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<isize, String>>(1);
    app.run_on_main_thread(move || unsafe {
        if let Some(ptr) = existing_win {
            let win = ptr as *mut c_void;
            msg_set_frame_display(win, sel(b"setFrame:display:\0"), cocoa_frame, 1);
            let ns_color_cls = objc_getClass(b"NSColor\0".as_ptr() as *const c_char);
            let tint = msg_color_rgba(
                ns_color_cls,
                sel(b"colorWithRed:green:blue:alpha:\0"),
                0.08,
                0.09,
                0.12,
                alpha,
            );
            msg_void_ptr(win, sel(b"setBackgroundColor:\0"), tint);
            let _ = tx.send(Ok(ptr));
            return;
        }

        let win_cls = objc_getClass(b"NSWindow\0".as_ptr() as *const c_char);
        let win_alloc = msg_ptr(win_cls, sel(b"alloc\0"));
        // NSWindowStyleMaskBorderless (0), NSBackingStoreBuffered (2)
        let win = msg_init_window(
            win_alloc,
            sel(b"initWithContentRect:styleMask:backing:defer:\0"),
            cocoa_frame,
            0,
            2,
            0,
        );
        if win.is_null() {
            let _ = tx.send(Err("Failed to create macOS privacy blur NSWindow".into()));
            return;
        }

        msg_void_bool(win, sel(b"setReleasedWhenClosed:\0"), 0);
        msg_void_bool(win, sel(b"setOpaque:\0"), 0);
        msg_void_bool(win, sel(b"setHasShadow:\0"), 0);
        // Click-through: mouse events pass straight to applications underneath.
        msg_void_bool(win, sel(b"setIgnoresMouseEvents:\0"), 1);
        // NSFloatingWindowLevel (3) floats above normal app windows.
        msg_void_isize(win, sel(b"setLevel:\0"), 3);
        // NSWindowSharingReadOnly (1): explicitly visible in screen recordings & screen shares.
        msg_void_usize(win, sel(b"setSharingType:\0"), 1);
        // CanJoinAllSpaces (1 << 0) | Stationary (1 << 4) | FullScreenAuxiliary (1 << 8)
        msg_void_usize(win, sel(b"setCollectionBehavior:\0"), (1 << 0) | (1 << 4) | (1 << 8));

        let ns_color_cls = objc_getClass(b"NSColor\0".as_ptr() as *const c_char);
        let tint = msg_color_rgba(
            ns_color_cls,
            sel(b"colorWithRed:green:blue:alpha:\0"),
            0.08,
            0.09,
            0.12,
            alpha,
        );
        msg_void_ptr(win, sel(b"setBackgroundColor:\0"), tint);

        let vfx_cls = objc_getClass(b"NSVisualEffectView\0".as_ptr() as *const c_char);
        let vfx_alloc = msg_ptr(vfx_cls, sel(b"alloc\0"));
        let local_frame = NSRect {
            origin: NSPoint { x: 0.0, y: 0.0 },
            size: cocoa_frame.size,
        };
        let vfx = msg_init_frame(vfx_alloc, sel(b"initWithFrame:\0"), local_frame);
        if !vfx.is_null() {
            // NSVisualEffectBlendingModeBehindWindow = 0
            msg_void_isize(vfx, sel(b"setBlendingMode:\0"), 0);
            // NSVisualEffectStateActive = 1 (stays blurred when Briefcast isn't active)
            msg_void_isize(vfx, sel(b"setState:\0"), 1);
            // NSVisualEffectMaterialHUDWindow = 13
            msg_void_isize(vfx, sel(b"setMaterial:\0"), 13);
            // NSViewWidthSizable (2) | NSViewHeightSizable (16)
            msg_void_usize(vfx, sel(b"setAutoresizingMask:\0"), 2 | 16);
            msg_void_bool(vfx, sel(b"setWantsLayer:\0"), 1);
            let layer = msg_ptr(vfx, sel(b"layer\0"));
            if !layer.is_null() {
                msg_void_f64(layer, sel(b"setCornerRadius:\0"), 8.0);
                msg_void_bool(layer, sel(b"setMasksToBounds:\0"), 1);
            }
            msg_void_ptr(win, sel(b"setContentView:\0"), vfx);
            msg_void(vfx, sel(b"release\0"));
        }

        msg_void(win, sel(b"orderFrontRegardless\0"));
        let _ = tx.send(Ok(win as isize));
    })
    .map_err(|e| format!("run_on_main_thread(macos blur) failed: {e}"))?;

    rx.recv()
        .map_err(|_| "Main thread dropped macOS blur panel channel".to_string())?
}

fn destroy_panels(app: &AppHandle, ptrs: Vec<isize>) {
    if ptrs.is_empty() {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        for ptr in ptrs {
            if ptr != 0 {
                let win = ptr as *mut c_void;
                msg_void_ptr(win, sel(b"orderOut:\0"), std::ptr::null_mut());
                msg_void(win, sel(b"close\0"));
                msg_void(win, sel(b"release\0"));
            }
        }
    });
}

pub fn set(app: &AppHandle, window: &Window, id: String, rect: BlurRect) -> Result<(), String> {
    let cocoa_frame = overlay_rect_to_cocoa(window, rect);
    let (existing, strength) = {
        let guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        (guard.regions.get(&id).map(|e| e.ns_window), guard.strength)
    };
    let win_ptr = create_or_update_panel(app, existing, cocoa_frame, strength)?;
    {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        let entry = guard.regions.entry(id).or_insert(MacBlurEntry {
            ns_window: win_ptr,
            rect,
            auto: false,
            label: None,
        });
        entry.ns_window = win_ptr;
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
        guard.regions.remove(&id).map(|e| e.ns_window)
    };
    if let Some(ptr) = removed {
        destroy_panels(app, vec![ptr]);
    }
    emit_changed(app);
    Ok(())
}

pub fn clear(app: &AppHandle) -> Result<(), String> {
    let ptrs: Vec<isize> = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.drain().map(|(_, e)| e.ns_window).collect()
    };
    destroy_panels(app, ptrs);
    emit_changed(app);
    Ok(())
}

pub fn list() -> Result<Vec<BlurRegion>, String> {
    let guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
    Ok(snapshot_regions(&guard))
}

pub fn configure(app: &AppHandle, config: BlurConfig) -> Result<(), String> {
    let updates: Vec<(isize, f64)> = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        if let Some(s) = config.strength {
            guard.strength = s.clamp(0.0, 100.0);
        }
        let s = guard.strength;
        guard.regions.values().map(|e| (e.ns_window, s)).collect()
    };
    if !updates.is_empty() {
        let alpha = frost_alpha(updates[0].1);
        let ptrs: Vec<isize> = updates.into_iter().map(|(p, _)| p).collect();
        let _ = app.run_on_main_thread(move || unsafe {
            let ns_color_cls = objc_getClass(b"NSColor\0".as_ptr() as *const c_char);
            let tint = msg_color_rgba(
                ns_color_cls,
                sel(b"colorWithRed:green:blue:alpha:\0"),
                0.08,
                0.09,
                0.12,
                alpha,
            );
            for ptr in ptrs {
                if ptr != 0 {
                    let win = ptr as *mut c_void;
                    let frame = msg_rect(win, sel(b"frame\0"));
                    msg_void_ptr(win, sel(b"setBackgroundColor:\0"), tint);
                    msg_set_frame_display(win, sel(b"setFrame:display:\0"), frame, 1);
                }
            }
        });
    }
    Ok(())
}

/// Blurs or unblurs the frontmost display window (global shortcut `Ctrl+Alt+B`).
pub fn toggle_window(app: &AppHandle) -> Result<(), String> {
    const WHOLE_ID: &str = "macos-whole-window";
    let existing = {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.remove(WHOLE_ID).map(|e| e.ns_window)
    };
    if let Some(ptr) = existing {
        destroy_panels(app, vec![ptr]);
        emit_changed(app);
        return Ok(());
    }

    // Query the frontmost non-Briefcast window rect using macOS System Events (fast, built-in),
    // falling back to the main display bounds if Automation access isn't granted.
    let script = r#"tell application "System Events"
        set fp to first application process whose frontmost is true
        set w to front window of fp
        set {x, y} to position of w
        set {width, height} to size of w
        return (x as text) & "," & (y as text) & "," & (width as text) & "," & (height as text)
    end tell"#;
    let parsed_rect = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", script])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| {
            let txt = String::from_utf8_lossy(&o.stdout);
            let nums: Vec<f64> = txt
                .trim()
                .split(',')
                .filter_map(|s| s.trim().parse::<f64>().ok())
                .collect();
            if nums.len() == 4 && nums[2] >= 40.0 && nums[3] >= 40.0 {
                Some(BlurRect {
                    x: nums[0],
                    y: nums[1],
                    width: nums[2],
                    height: nums[3],
                })
            } else {
                None
            }
        });

    let main_bounds = unsafe { CGDisplayBounds(CGMainDisplayID()) };
    let primary_h = main_bounds.size.height.max(1.0);
    let rect = parsed_rect.unwrap_or(BlurRect {
        x: 0.0,
        y: 0.0,
        width: main_bounds.size.width.max(320.0),
        height: primary_h,
    });
    let cocoa_frame = NSRect {
        origin: NSPoint {
            x: rect.x,
            y: primary_h - (rect.y + rect.height),
        },
        size: NSSize {
            width: rect.width,
            height: rect.height,
        },
    };
    let strength = state_lock()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .strength;
    let win_ptr = create_or_update_panel(app, None, cocoa_frame, strength)?;
    {
        let mut guard = state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.regions.insert(
            WHOLE_ID.to_string(),
            MacBlurEntry {
                ns_window: win_ptr,
                rect,
                auto: true,
                label: Some("Whole window".to_string()),
            },
        );
    }
    let _ = app.get_webview_window("annotation-overlay");
    emit_changed(app);
    Ok(())
}

pub fn ocr_language() -> Option<String> {
    Some("Apple Vision (macOS)".to_string())
}
