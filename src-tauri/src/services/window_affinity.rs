// services/window_affinity.rs
//
// Prevents overlay UI elements (recording controller bar, countdown timer, screenshot picker,
// snip canvas, annotation drawing layer) from appearing inside screen recordings or screenshots.
//
// - Windows: Uses `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` (0x00000011).
//   Introduced in Windows 10 version 2004 (build 19041), this cleanly hides the window from
//   GDI, DXGI Desktop Duplication, BitBlt, Windows Graphics Capture, ffmpeg, OBS, etc., while
//   keeping it fully visible, crisp and interactive to the user on their screen.
//
// - macOS: Uses Cocoa's `[NSWindow setSharingType:NSWindowSharingNone]` (0).
//   Quartz Window Services (CGWindowListCreateImage) and ScreenCaptureKit / avfoundation screen
//   capture skip windows whose sharing type is NSWindowSharingNone.
//
// - Linux / others: Safe no-op.

use tauri::{AppHandle, Manager, WebviewWindow};

#[allow(dead_code)]
pub const OVERLAY_LABELS: &[&str] = &[
    "recording-overlay",
    "countdown-overlay",
    "screenshot-overlay",
    "snip-overlay",
    // Intentionally NOT excluding "annotation-overlay": live ink strokes, pointer highlights,
    // and privacy blurs live on that window and are meant to appear inside the recording.
];

#[cfg(target_os = "windows")]
pub fn set_window_capture_excluded(window: &WebviewWindow, exclude: bool) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
        GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
        WINDOW_DISPLAY_AFFINITY, WS_CAPTION, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX,
        WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    const WDA_NONE: WINDOW_DISPLAY_AFFINITY = WINDOW_DISPLAY_AFFINITY(0x00000000);
    const WDA_EXCLUDEFROMCAPTURE: WINDOW_DISPLAY_AFFINITY = WINDOW_DISPLAY_AFFINITY(0x00000011);

    // Never apply WDA_EXCLUDEFROMCAPTURE while a frameless WebView2 window is hidden (commit
    // 5d066492): doing so at startup forces DWM to paint a title bar and pop hidden overlays onto
    // the screen. Clearing back to WDA_NONE is always safe (and done before hiding).
    if exclude && !window.is_visible().unwrap_or(false) {
        return Ok(());
    }

    let win = window.clone();
    let label = window.label().to_string();
    window
        .run_on_main_thread(move || {
            let Ok(raw_hwnd) = win.hwnd() else {
                return;
            };
            unsafe {
                let hwnd = HWND(raw_hwnd.0 as isize);
                if exclude {
                    // Strip WS_CAPTION/frame styles before enabling WDA_EXCLUDEFROMCAPTURE so DWM
                    // never synthesizes a standard title bar on the transparent frameless pill.
                    let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
                    let strip = (WS_CAPTION.0
                        | WS_THICKFRAME.0
                        | WS_SYSMENU.0
                        | WS_MINIMIZEBOX.0
                        | WS_MAXIMIZEBOX.0) as isize;
                    let next_style = (style & !strip) | (WS_POPUP.0 as isize);
                    if next_style != style {
                        SetWindowLongPtrW(hwnd, GWL_STYLE, next_style);
                    }
                    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                    let next_ex = (ex | (WS_EX_TOOLWINDOW.0 as isize)) & !(WS_EX_APPWINDOW.0 as isize);
                    if next_ex != ex {
                        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
                    }
                    if next_style != style || next_ex != ex {
                        let _ = SetWindowPos(
                            hwnd,
                            HWND(0),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                        );
                    }
                }
                let affinity = if exclude { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
                if let Err(e) = SetWindowDisplayAffinity(hwnd, affinity) {
                    log::warn!(
                        "SetWindowDisplayAffinity(exclude={}) for '{}' failed: {}",
                        exclude,
                        label,
                        e
                    );
                }
            }
        })
        .map_err(|e| format!("run_on_main_thread failed: {e}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn exclude_window_from_capture(window: &WebviewWindow) -> Result<(), String> {
    set_window_capture_excluded(window, true)
}

#[cfg(target_os = "macos")]
pub fn set_window_capture_excluded(window: &WebviewWindow, exclude: bool) -> Result<(), String> {
    use std::ffi::c_void;

    // AppKit requires [NSWindow setSharingType:] on the main thread, and Apple Silicon (ARM64)
    // requires calling objc_msgSend cast to the exact non-variadic function signature (variadic
    // `...` puts the argument on the stack instead of register x2 and crashes on M-series Macs).
    let win = window.clone();
    let label = window.label().to_string();
    window
        .run_on_main_thread(move || {
            let Ok(ns_win) = win.ns_window() else {
                return;
            };
            if ns_win.is_null() {
                return;
            }

            extern "C" {
                fn sel_registerName(name: *const std::ffi::c_char) -> *mut c_void;
                fn objc_msgSend();
            }

            unsafe {
                let sel = sel_registerName(b"setSharingType:\0".as_ptr() as *const _);
                // NSWindowSharingNone = 0, NSWindowSharingReadOnly = 1
                let sharing_type: usize = if exclude { 0 } else { 1 };
                let msg_send: unsafe extern "C" fn(*mut c_void, *mut c_void, usize) =
                    std::mem::transmute(objc_msgSend as *const ());
                msg_send(ns_win as *mut c_void, sel, sharing_type);
            }
            log::debug!("Set NSWindowSharing(exclude={}) on window '{}'", exclude, label);
        })
        .map_err(|e| format!("run_on_main_thread failed: {e}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn exclude_window_from_capture(window: &WebviewWindow) -> Result<(), String> {
    set_window_capture_excluded(window, true)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn set_window_capture_excluded(_window: &WebviewWindow, _exclude: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn exclude_window_from_capture(_window: &WebviewWindow) -> Result<(), String> {
    Ok(())
}

/// Applies capture exclusion to all pre-configured overlay windows in the application.
#[allow(dead_code)]
pub fn exclude_overlays_from_capture(app: &AppHandle) {
    for label in OVERLAY_LABELS {
        if let Some(win) = app.get_webview_window(label) {
            let _ = exclude_window_from_capture(&win);
        }
    }
}

#[cfg(target_os = "windows")]
fn apply_tool_window_style(win: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    unsafe {
        let hwnd = HWND(raw_hwnd.0 as isize);
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let next = (ex | (WS_EX_TOOLWINDOW.0 as isize)) & !(WS_EX_APPWINDOW.0 as isize);
        if next != ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            // Notify DWM / occlusion trackers (Chrome, Edge) of the style change without touching
            // visibility, position, size, z-order, or focus.
            let _ = SetWindowPos(
                hwnd,
                HWND(0),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

/// On Windows, mark transparent frameless overlays with `WS_EX_TOOLWINDOW` (and clear
/// `WS_EX_APPWINDOW`). Tauri implements `"transparent": true` via DirectComposition rather than
/// `WS_EX_LAYERED` alpha, and `"skipTaskbar": true` via `ITaskbarList::DeleteTab` rather than
/// `WS_EX_TOOLWINDOW`. Worse, `tao`'s `WindowState::set_window_flags` overwrites `GWL_EXSTYLE`
/// from scratch on every `show()`, `hide()`, and `setIgnoreCursorEvents(...)`, stripping
/// `WS_EX_TOOLWINDOW` and restoring `WS_EX_APPWINDOW`. Without `WS_EX_TOOLWINDOW`, Chromium's
/// `NativeWindowOcclusionTrackerWin::IsWindowVisibleAndFullyOpaque()` classifies the full-screen
/// `annotation-overlay` as an opaque app window covering Chrome/Edge — immediately marking browser
/// tabs occluded and blanking hardware-accelerated `<video>` surfaces (e.g. YouTube) white.
/// Chromium explicitly skips `WS_EX_TOOLWINDOW` windows in occlusion checks.
#[cfg(target_os = "windows")]
pub fn mark_overlays_as_tool_windows(app: &AppHandle) {
    const TOOL_OVERLAYS: &[&str] = &[
        "annotation-overlay",
        "recording-overlay",
        "countdown-overlay",
        "screenshot-overlay",
    ];
    for label in TOOL_OVERLAYS {
        if let Some(win) = app.get_webview_window(label) {
            apply_tool_window_style(&win);
        }
    }
}

/// Re-applies `WS_EX_TOOLWINDOW` on the UI thread after `tao`'s `show()` /
/// `setIgnoreCursorEvents(false)` calls finish rewriting `GWL_EXSTYLE`.
#[tauri::command]
pub async fn mark_overlay_tool_window(app: AppHandle, label: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let Some(win) = app.get_webview_window(&label) else {
            return Ok(());
        };
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let win_clone = win.clone();
        win.run_on_main_thread(move || {
            apply_tool_window_style(&win_clone);
            let _ = tx.send(());
        })
        .map_err(|e| format!("Failed to update overlay window style: {e}"))?;
        let _ = rx.await;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, label);
    }
    Ok(())
}

/// Excludes or includes the floating recording pill (`recording-overlay`) in screen recordings.
/// Safe on Windows because it is called only after `show()` (while visible) and cleared to
/// `WDA_NONE` right before `hide()`.
#[tauri::command]
pub async fn set_recording_overlay_capture_excluded(
    app: AppHandle,
    excluded: bool,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("recording-overlay") {
        set_window_capture_excluded(&win, excluded)?;
    }
    Ok(())
}

/// Tauri command to allow dynamic or newly spawned overlay windows to opt into capture exclusion.
#[tauri::command(async)]
pub fn exclude_from_screen_capture(window: WebviewWindow) -> Result<(), String> {
    exclude_window_from_capture(&window)
}
