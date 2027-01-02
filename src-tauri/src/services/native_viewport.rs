//! Stage 5A Native OS Child GPU Viewport Host (`wgpu::Surface` swapchain container).
//!
//! Creates and manages a real OS child window (`HWND` on Windows via `WS_CHILD | WS_CLIPSIBLINGS`)
//! parented to Tauri's `main` window so `briefcast-engine`'s `wgpu::Surface` presents 60/120 fps
//! hardware-composited frames directly to the DWM/Vulkan/DX12 swapchain with zero WebView2
//! base64/JPEG/DOM round-trips.
//!
//! Pointer events pass cleanly through to WebView2 (`WS_EX_TRANSPARENT` + `WM_NCHITTEST ->
//! HTTRANSPARENT`), and the frontend toggles `set_visible(false)` whenever modals, dropdowns,
//! or non-editor views open over the Program Monitor. Calling `detach()` drops the `wgpu::Surface`
//! BEFORE destroying the `HWND` so DXGI/Vulkan swapchain resources are always released cleanly
//! (including on tray suspension in `services/main_window.rs::release()`).

use briefcast_engine::render::viewport::ViewportRect;
use briefcast_engine::EngineManager;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeViewportStatus {
    pub supported: bool,
    pub attached: bool,
    pub visible: bool,
    pub physical_width: u32,
    pub physical_height: u32,
    pub backend: String,
}

#[derive(Default)]
pub struct NativeViewportState {
    hwnd: AtomicIsize,
    hinstance: AtomicIsize,
    attached: AtomicBool,
    visible: AtomicBool,
    last_rect: Mutex<Option<ViewportRect>>,
}

impl NativeViewportState {
    pub fn status(&self, engine: &EngineManager) -> NativeViewportStatus {
        let info = engine.gpu_info();
        let rect = self.last_rect.lock().ok().and_then(|g| *g);
        let (pw, ph) = rect.map(|r| r.physical_size()).unwrap_or((0, 0));
        NativeViewportStatus {
            supported: cfg!(any(
                target_os = "windows",
                target_os = "macos",
                target_os = "linux"
            )),
            attached: self.attached.load(Ordering::SeqCst) && engine.gpu_has_surface(),
            visible: self.visible.load(Ordering::SeqCst),
            physical_width: pw,
            physical_height: ph,
            backend: info.backend,
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use std::sync::Once;
    use tauri::Manager;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassExW, SetWindowPos,
        ShowWindow, CS_OWNDC, HTTRANSPARENT, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, WM_ERASEBKGND, WM_NCHITTEST, WNDCLASSEXW,
        WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS, WS_EX_NOACTIVATE, WS_EX_NOPARENTNOTIFY,
        WS_EX_TRANSPARENT, WS_VISIBLE,
    };

    static CLASS_INIT: Once = Once::new();

    fn class_name_wide() -> Vec<u16> {
        "BriefcastNativeGpuViewport\0".encode_utf16().collect()
    }

    unsafe extern "system" fn viewport_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            // Let all mouse clicks, drags, and scroll wheels pass straight through to WebView2
            // controls/overlays without stealing focus from the editor.
            WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
            // Prevent GDI from erasing the background white between Vulkan/DX12 swapchain presents.
            WM_ERASEBKGND => LRESULT(1),
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn ensure_class_registered() -> Result<isize, String> {
        let hinst = unsafe {
            GetModuleHandleW(PCWSTR::null())
                .map_err(|e| format!("GetModuleHandleW failed: {}", e))?
        };
        CLASS_INIT.call_once(|| {
            let class_w = class_name_wide();
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_OWNDC,
                lpfnWndProc: Some(viewport_wnd_proc),
                hInstance: hinst.into(),
                lpszClassName: PCWSTR(class_w.as_ptr()),
                ..Default::default()
            };
            unsafe {
                let _ = RegisterClassExW(&wc);
            }
        });
        Ok(hinst.0)
    }

    fn physical_bounds(rect: ViewportRect) -> (i32, i32, i32, i32) {
        let s = if rect.scale_factor.is_finite() && rect.scale_factor > 0.0 {
            rect.scale_factor
        } else {
            1.0
        };
        let x = (rect.x * s).round() as i32;
        let y = (rect.y * s).round() as i32;
        let w = ((rect.width * s).round() as i32).max(2);
        let h = ((rect.height * s).round() as i32).max(2);
        (x, y, w, h)
    }

    pub fn attach(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let (px, py, pw, ph) = physical_bounds(rect);
        let existing = state.hwnd.load(Ordering::SeqCst);

        if existing != 0 {
            if !engine.gpu_has_surface() {
                let hinst = state.hinstance.load(Ordering::SeqCst);
                engine.gpu_attach_surface_win32(existing, hinst, pw as u32, ph as u32)?;
            }
            return set_rect(app, state, engine, rect);
        }

        let main_win = app
            .get_webview_window(crate::services::main_window::LABEL)
            .ok_or_else(|| "Main window is not open".to_string())?;
        let parent_raw = main_win
            .hwnd()
            .map_err(|e| format!("Failed to obtain main window HWND: {}", e))?;
        let parent_hwnd_val = parent_raw.0 as isize;
        let hinst_val = ensure_class_registered()?;

        // Create the child HWND strictly on Tauri's main UI thread (Win32 thread affinity).
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<isize, String>>(1);
        app.run_on_main_thread(move || {
            let class_w = class_name_wide();
            let title_w: Vec<u16> = "BriefcastGPU\0".encode_utf16().collect();
            let parent = HWND(parent_hwnd_val);
            let hinst = windows::Win32::Foundation::HINSTANCE(hinst_val);
            let ex_style = WS_EX_TRANSPARENT | WS_EX_NOPARENTNOTIFY | WS_EX_NOACTIVATE;
            let style = WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | WS_VISIBLE;
            let created = unsafe {
                CreateWindowExW(
                    ex_style,
                    PCWSTR(class_w.as_ptr()),
                    PCWSTR(title_w.as_ptr()),
                    style,
                    px,
                    py,
                    pw,
                    ph,
                    parent,
                    None,
                    hinst,
                    None,
                )
            };
            if created.0 != 0 {
                unsafe {
                    let _ = SetWindowPos(
                        created,
                        HWND_TOP,
                        px,
                        py,
                        pw,
                        ph,
                        SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    );
                }
                let _ = tx.send(Ok(created.0));
            } else {
                let _ = tx.send(Err("CreateWindowExW returned null HWND".to_string()));
            }
        })
        .map_err(|e| format!("run_on_main_thread(attach) failed: {}", e))?;

        let child_hwnd_val = rx
            .recv()
            .map_err(|_| "Main thread dropped native viewport attach channel".to_string())??;

        // Bind wgpu::Surface directly to the child HWND.
        if let Err(err) =
            engine.gpu_attach_surface_win32(child_hwnd_val, hinst_val, pw as u32, ph as u32)
        {
            // Clean up child HWND if wgpu surface attachment fails.
            let _ = app.run_on_main_thread(move || unsafe {
                let _ = DestroyWindow(HWND(child_hwnd_val));
            });
            return Err(err);
        }

        state.hwnd.store(child_hwnd_val, Ordering::SeqCst);
        state.hinstance.store(hinst_val, Ordering::SeqCst);
        state.attached.store(true, Ordering::SeqCst);
        state.visible.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        let _ = engine.viewport_set_rect(rect);

        log::info!(
            "Native GPU viewport attached (HWND=0x{:x}, {}x{} px)",
            child_hwnd_val,
            pw,
            ph
        );
        Ok(state.status(engine))
    }

    pub fn set_rect(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let hwnd_val = state.hwnd.load(Ordering::SeqCst);
        if hwnd_val == 0 {
            let _ = engine.viewport_set_rect(rect);
            return Ok(state.status(engine));
        }

        let (px, py, pw, ph) = physical_bounds(rect);
        let is_vis = state.visible.load(Ordering::SeqCst);
        let _ = app.run_on_main_thread(move || unsafe {
            let flags = if is_vis {
                SWP_NOACTIVATE
            } else {
                SWP_NOACTIVATE
            };
            let _ = SetWindowPos(HWND(hwnd_val), HWND_TOP, px, py, pw, ph, flags);
        });

        let _ = engine.gpu_resize_surface(pw as u32, ph as u32);
        let _ = engine.viewport_set_rect(rect);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        Ok(state.status(engine))
    }

    pub fn set_visible(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        visible: bool,
    ) -> Result<NativeViewportStatus, String> {
        state.visible.store(visible, Ordering::SeqCst);
        let hwnd_val = state.hwnd.load(Ordering::SeqCst);
        if hwnd_val != 0 {
            let _ = app.run_on_main_thread(move || unsafe {
                let cmd = if visible { SW_SHOWNOACTIVATE } else { SW_HIDE };
                let _ = ShowWindow(HWND(hwnd_val), cmd);
                if visible {
                    let _ = SetWindowPos(
                        HWND(hwnd_val),
                        HWND_TOP,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            });
        }
        Ok(state.status(engine))
    }

    pub fn detach(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
    ) -> Result<NativeViewportStatus, String> {
        // CRITICAL: Drop wgpu::Surface BEFORE destroying the Win32 HWND so DXGI/Vulkan swapchain
        // never references a dead window handle.
        engine.gpu_detach_surface();
        let _ = engine.viewport_detach();

        let hwnd_val = state.hwnd.swap(0, Ordering::SeqCst);
        state.attached.store(false, Ordering::SeqCst);
        state.visible.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = None;
        }
        if hwnd_val != 0 {
            let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
            let _ = app.run_on_main_thread(move || unsafe {
                let _ = DestroyWindow(HWND(hwnd_val));
                let _ = tx.send(());
            });
            let _ = rx.recv_timeout(std::time::Duration::from_millis(500));
            log::info!("Native GPU viewport detached (HWND=0x{:x})", hwnd_val);
        }
        Ok(state.status(engine))
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::*;
    use std::ffi::{c_char, c_void};
    use std::sync::Once;
    use tauri::Manager;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSPoint {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSSize {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct NSRect {
        origin: NSPoint,
        size: NSSize,
    }

    #[link(name = "AppKit", kind = "framework")]
    #[link(name = "QuartzCore", kind = "framework")]
    #[link(name = "objc", kind = "dylib")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn objc_allocateClassPair(
            superclass: *mut c_void,
            name: *const c_char,
            extra_bytes: usize,
        ) -> *mut c_void;
        fn objc_registerClassPair(cls: *mut c_void);
        fn class_addMethod(
            cls: *mut c_void,
            name: *mut c_void,
            imp: *const c_void,
            types: *const c_char,
        ) -> i8;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn objc_msgSend();
        #[cfg(target_arch = "x86_64")]
        fn objc_msgSend_stret();
    }

    static VIEW_CLASS_INIT: Once = Once::new();

    unsafe fn sel(name: &[u8]) -> *mut c_void {
        sel_registerName(name.as_ptr() as *const c_char)
    }

    /// Click-through `NSView` override (`- (NSView *)hitTest:(NSPoint)point { return nil; }`)
    /// so pointer clicks, drags, and scroll wheels pass cleanly through to WKWebView overlays
    /// and gizmos underneath (matching Windows `WM_NCHITTEST -> HTTRANSPARENT`).
    extern "C" fn hit_test_passthrough(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _point: NSPoint,
    ) -> *mut c_void {
        std::ptr::null_mut()
    }

    unsafe fn passthrough_view_class() -> *mut c_void {
        let cls_name = b"BriefcastGpuViewportView\0".as_ptr() as *const c_char;
        VIEW_CLASS_INIT.call_once(|| {
            if !objc_getClass(cls_name).is_null() {
                return;
            }
            let superclass = objc_getClass(b"NSView\0".as_ptr() as *const c_char);
            if superclass.is_null() {
                return;
            }
            let cls = objc_allocateClassPair(superclass, cls_name, 0);
            if !cls.is_null() {
                let _ = class_addMethod(
                    cls,
                    sel(b"hitTest:\0"),
                    hit_test_passthrough as *const c_void,
                    b"@:@{CGPoint=dd}\0".as_ptr() as *const c_char,
                );
                objc_registerClassPair(cls);
            }
        });
        let cls = objc_getClass(cls_name);
        if !cls.is_null() {
            cls
        } else {
            objc_getClass(b"NSView\0".as_ptr() as *const c_char)
        }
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

    unsafe fn msg_void_rect(obj: *mut c_void, s: *mut c_void, r: NSRect) {
        let f: extern "C" fn(*mut c_void, *mut c_void, NSRect) =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s, r)
    }

    unsafe fn msg_init_frame(obj: *mut c_void, s: *mut c_void, r: NSRect) -> *mut c_void {
        let f: extern "C" fn(*mut c_void, *mut c_void, NSRect) -> *mut c_void =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s, r)
    }

    // On x86_64 macOS ABI, returning a 32-byte NSRect (>16 bytes) uses a hidden sret pointer
    // and MUST dispatch via objc_msgSend_stret; on aarch64, objc_msgSend handles it directly.
    #[cfg(target_arch = "x86_64")]
    unsafe fn msg_bounds(obj: *mut c_void, s: *mut c_void) -> NSRect {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> NSRect =
            std::mem::transmute(objc_msgSend_stret as *const c_void);
        f(obj, s)
    }

    #[cfg(not(target_arch = "x86_64"))]
    unsafe fn msg_bounds(obj: *mut c_void, s: *mut c_void) -> NSRect {
        let f: extern "C" fn(*mut c_void, *mut c_void) -> NSRect =
            std::mem::transmute(objc_msgSend as *const c_void);
        f(obj, s)
    }

    fn cocoa_frame_for(content_view: *mut c_void, rect: ViewportRect) -> NSRect {
        let bounds = unsafe { msg_bounds(content_view, sel(b"bounds\0")) };
        let flipped_y = (bounds.size.height - rect.y - rect.height).max(0.0);
        NSRect {
            origin: NSPoint {
                x: rect.x.max(0.0),
                y: flipped_y,
            },
            size: NSSize {
                width: rect.width.max(2.0),
                height: rect.height.max(2.0),
            },
        }
    }

    pub fn attach(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let (pw, ph) = rect.physical_size();
        let existing = state.hwnd.load(Ordering::SeqCst);
        if existing != 0 {
            if !engine.gpu_has_surface() {
                engine.gpu_attach_surface_macos(existing, pw.max(2), ph.max(2))?;
            }
            return set_rect(app, state, engine, rect);
        }

        let main_win = app
            .get_webview_window(crate::services::main_window::LABEL)
            .ok_or_else(|| "Main window is not open".to_string())?;
        let ns_win_ptr = main_win
            .ns_window()
            .map_err(|e| format!("Failed to get NSWindow: {}", e))? as isize;
        let scale = if rect.scale_factor > 0.0 {
            rect.scale_factor
        } else {
            1.0
        };

        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<isize, String>>(1);
        app.run_on_main_thread(move || unsafe {
            let ns_win = ns_win_ptr as *mut c_void;
            let content_view = msg_ptr(ns_win, sel(b"contentView\0"));
            if content_view.is_null() {
                let _ = tx.send(Err("NSWindow contentView is null".into()));
                return;
            }
            let frame = cocoa_frame_for(content_view, rect);
            let ns_view_cls = passthrough_view_class();
            let view_alloc = msg_ptr(ns_view_cls, sel(b"alloc\0"));
            let subview = msg_init_frame(view_alloc, sel(b"initWithFrame:\0"), frame);
            if subview.is_null() {
                let _ = tx.send(Err("Failed to create child NSView".into()));
                return;
            }
            let metal_cls = objc_getClass(b"CAMetalLayer\0".as_ptr() as *const c_char);
            let metal_layer = msg_ptr(metal_cls, sel(b"layer\0"));
            if !metal_layer.is_null() {
                msg_void_f64(metal_layer, sel(b"setContentsScale:\0"), scale);
                msg_void_ptr(subview, sel(b"setLayer:\0"), metal_layer);
            }
            msg_void_bool(subview, sel(b"setWantsLayer:\0"), 1);
            msg_void_ptr(content_view, sel(b"addSubview:\0"), subview);
            let _ = tx.send(Ok(subview as isize));
        })
        .map_err(|e| format!("run_on_main_thread(macos attach) failed: {}", e))?;

        let subview_ptr = rx
            .recv()
            .map_err(|_| "Main thread dropped macOS viewport attach channel".to_string())??;

        if let Err(err) = engine.gpu_attach_surface_macos(subview_ptr, pw.max(2), ph.max(2)) {
            let _ = app.run_on_main_thread(move || unsafe {
                let v = subview_ptr as *mut c_void;
                msg_void(v, sel(b"removeFromSuperview\0"));
                msg_void(v, sel(b"release\0"));
            });
            return Err(err);
        }

        state.hwnd.store(subview_ptr, Ordering::SeqCst);
        state.attached.store(true, Ordering::SeqCst);
        state.visible.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        let _ = engine.viewport_set_rect(rect);
        Ok(state.status(engine))
    }

    pub fn set_rect(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let subview_ptr = state.hwnd.load(Ordering::SeqCst);
        if subview_ptr == 0 {
            let _ = engine.viewport_set_rect(rect);
            return Ok(state.status(engine));
        }
        let (pw, ph) = rect.physical_size();
        let _ = app.run_on_main_thread(move || unsafe {
            let v = subview_ptr as *mut c_void;
            let parent = msg_ptr(v, sel(b"superview\0"));
            if !parent.is_null() {
                let frame = cocoa_frame_for(parent, rect);
                msg_void_rect(v, sel(b"setFrame:\0"), frame);
            }
        });
        let _ = engine.gpu_resize_surface(pw.max(2), ph.max(2));
        let _ = engine.viewport_set_rect(rect);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        Ok(state.status(engine))
    }

    pub fn set_visible(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        visible: bool,
    ) -> Result<NativeViewportStatus, String> {
        state.visible.store(visible, Ordering::SeqCst);
        let subview_ptr = state.hwnd.load(Ordering::SeqCst);
        if subview_ptr != 0 {
            let hidden = if visible { 0i8 } else { 1i8 };
            let _ = app.run_on_main_thread(move || unsafe {
                msg_void_bool(subview_ptr as *mut c_void, sel(b"setHidden:\0"), hidden);
            });
        }
        Ok(state.status(engine))
    }

    pub fn detach(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
    ) -> Result<NativeViewportStatus, String> {
        engine.gpu_detach_surface();
        let _ = engine.viewport_detach();
        let subview_ptr = state.hwnd.swap(0, Ordering::SeqCst);
        state.attached.store(false, Ordering::SeqCst);
        state.visible.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = None;
        }
        if subview_ptr != 0 {
            let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
            let _ = app.run_on_main_thread(move || unsafe {
                let v = subview_ptr as *mut c_void;
                msg_void(v, sel(b"removeFromSuperview\0"));
                msg_void(v, sel(b"release\0"));
                let _ = tx.send(());
            });
            let _ = rx.recv_timeout(std::time::Duration::from_millis(500));
        }
        Ok(state.status(engine))
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle};
    use tauri::Manager;
    use x11rb::connection::Connection;
    use x11rb::protocol::shape;
    use x11rb::protocol::xproto::{
        ClipOrdering, ConfigureWindowAux, ConnectionExt, CreateWindowAux, WindowClass,
    };

    fn physical_bounds(rect: ViewportRect) -> (i16, i16, u16, u16) {
        let s = if rect.scale_factor.is_finite() && rect.scale_factor > 0.0 {
            rect.scale_factor
        } else {
            1.0
        };
        let x = (rect.x * s).round().clamp(i16::MIN as f64, i16::MAX as f64) as i16;
        let y = (rect.y * s).round().clamp(i16::MIN as f64, i16::MAX as f64) as i16;
        let w = ((rect.width * s).round() as u32).clamp(2, u16::MAX as u32) as u16;
        let h = ((rect.height * s).round() as u32).clamp(2, u16::MAX as u32) as u16;
        (x, y, w, h)
    }

    pub fn attach(
        app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let (px, py, pw, ph) = physical_bounds(rect);
        let existing = state.hwnd.load(Ordering::SeqCst);
        if existing != 0 {
            if !engine.gpu_has_surface() {
                let disp = state.hinstance.load(Ordering::SeqCst);
                engine.gpu_attach_surface_x11(existing as u64, disp, pw as u32, ph as u32)?;
            }
            return set_rect(app, state, engine, rect);
        }

        // Pure Wayland sessions have no X11 parent XID; return clean unattached status so the
        // frontend falls back to WebView preview seamlessly.
        let main_win = app
            .get_webview_window(crate::services::main_window::LABEL)
            .ok_or_else(|| "Main window is not open".to_string())?;
        let Ok(raw_win) = main_win.window_handle() else {
            let _ = engine.viewport_set_rect(rect);
            return Ok(state.status(engine));
        };
        let (parent_xid, xlib_display) = match raw_win.as_raw() {
            RawWindowHandle::Xlib(h) => {
                let disp = main_win
                    .display_handle()
                    .ok()
                    .and_then(|d| match d.as_raw() {
                        RawDisplayHandle::Xlib(xd) => {
                            xd.display.map(|p| p.as_ptr() as isize)
                        }
                        _ => None,
                    })
                    .unwrap_or(0);
                (h.window as u32, disp)
            }
            RawWindowHandle::Xcb(h) => (h.window.get(), 0),
            _ => {
                let _ = engine.viewport_set_rect(rect);
                return Ok(state.status(engine));
            }
        };

        let (conn, screen_num) = x11rb::connect(None)
            .map_err(|e| format!("X11 connect failed for native viewport: {}", e))?;
        let screen = &conn.setup().roots[screen_num];
        let child_xid = conn
            .generate_id()
            .map_err(|e| format!("X11 generate_id failed: {}", e))?;
        conn.create_window(
            screen.root_depth,
            child_xid,
            parent_xid,
            px,
            py,
            pw,
            ph,
            0,
            WindowClass::INPUT_OUTPUT,
            screen.root_visual,
            &CreateWindowAux::new().background_pixel(screen.black_pixel),
        )
        .map_err(|e| format!("X11 create_window failed: {}", e))?;
        // Empty XShape INPUT region makes all mouse clicks/drags/scrolls pass straight through
        // to the WebKitGTK view underneath (matching Windows HTTRANSPARENT & macOS hitTest: -> nil).
        let _ = shape::rectangles(
            &conn,
            shape::SO::SET,
            shape::SK::INPUT,
            ClipOrdering::UNSORTED,
            child_xid,
            0,
            0,
            &[],
        );
        let _ = conn.map_window(child_xid);
        let _ = conn.flush();

        if let Err(err) =
            engine.gpu_attach_surface_x11(child_xid as u64, xlib_display, pw as u32, ph as u32)
        {
            let _ = conn.destroy_window(child_xid);
            let _ = conn.flush();
            return Err(err);
        }

        state.hwnd.store(child_xid as isize, Ordering::SeqCst);
        state.hinstance.store(xlib_display, Ordering::SeqCst);
        state.attached.store(true, Ordering::SeqCst);
        state.visible.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        let _ = engine.viewport_set_rect(rect);
        Ok(state.status(engine))
    }

    pub fn set_rect(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let xid = state.hwnd.load(Ordering::SeqCst) as u32;
        if xid == 0 {
            let _ = engine.viewport_set_rect(rect);
            return Ok(state.status(engine));
        }
        let (px, py, pw, ph) = physical_bounds(rect);
        if let Ok((conn, _)) = x11rb::connect(None) {
            let _ = conn.configure_window(
                xid,
                &ConfigureWindowAux::new()
                    .x(px as i32)
                    .y(py as i32)
                    .width(pw as u32)
                    .height(ph as u32),
            );
            let _ = conn.flush();
        }
        let _ = engine.gpu_resize_surface(pw as u32, ph as u32);
        let _ = engine.viewport_set_rect(rect);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = Some(rect);
        }
        Ok(state.status(engine))
    }

    pub fn set_visible(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        visible: bool,
    ) -> Result<NativeViewportStatus, String> {
        state.visible.store(visible, Ordering::SeqCst);
        let xid = state.hwnd.load(Ordering::SeqCst) as u32;
        if xid != 0 {
            if let Ok((conn, _)) = x11rb::connect(None) {
                if visible {
                    let _ = conn.map_window(xid);
                } else {
                    let _ = conn.unmap_window(xid);
                }
                let _ = conn.flush();
            }
        }
        Ok(state.status(engine))
    }

    pub fn detach(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
    ) -> Result<NativeViewportStatus, String> {
        engine.gpu_detach_surface();
        let _ = engine.viewport_detach();
        let xid = state.hwnd.swap(0, Ordering::SeqCst) as u32;
        state.attached.store(false, Ordering::SeqCst);
        state.visible.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = state.last_rect.lock() {
            *guard = None;
        }
        if xid != 0 {
            if let Ok((conn, _)) = x11rb::connect(None) {
                let _ = conn.destroy_window(xid);
                let _ = conn.flush();
            }
        }
        Ok(state.status(engine))
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod imp {
    use super::*;

    pub fn attach(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let _ = engine.viewport_set_rect(rect);
        Ok(state.status(engine))
    }

    pub fn set_rect(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        rect: ViewportRect,
    ) -> Result<NativeViewportStatus, String> {
        let _ = engine.viewport_set_rect(rect);
        Ok(state.status(engine))
    }

    pub fn set_visible(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
        visible: bool,
    ) -> Result<NativeViewportStatus, String> {
        state.visible.store(visible, Ordering::SeqCst);
        Ok(state.status(engine))
    }

    pub fn detach(
        _app: &AppHandle,
        state: &NativeViewportState,
        engine: &EngineManager,
    ) -> Result<NativeViewportStatus, String> {
        engine.gpu_detach_surface();
        let _ = engine.viewport_detach();
        state.attached.store(false, Ordering::SeqCst);
        state.visible.store(false, Ordering::SeqCst);
        Ok(state.status(engine))
    }
}

pub use imp::{attach, detach, set_rect, set_visible};
