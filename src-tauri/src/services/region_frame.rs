// services/region_frame.rs
//
// Live click-through boundary frame shown around a custom Area/Region recording (`region:x,y,w,h`)
// while recording is in progress so the user always sees the exact captured area on screen.
//
// Design on Windows:
// - Four lightweight native Win32 border strips (`Top`, `Bottom`, `Left`, `Right`) positioned
//   strictly OUTSIDE the captured rectangle `(x, y, width, height)` in physical virtual-desktop
//   coordinates (clamped into the virtual desktop if a region touches a monitor edge).
// - Every strip uses `WS_EX_TOPMOST | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW |
//   WS_EX_NOACTIVATE` and returns `HTTRANSPARENT` on `WM_NCHITTEST`, so clicks, drags, scrolls,
//   and keyboard focus pass straight through without interference.
// - Every strip also calls `SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)` so even an
//   edge-clamped strip is excluded from DXGI Desktop Duplication / WGC / GDI screen capture.
// - Paints vibrant recording red while live and warm amber while paused, with a 1px dark contrast
//   edge so it remains crisp against both bright white and dark backgrounds.

/// Parses `"region:x,y,width,height"` into physical desktop coordinates.
pub fn parse_region_spec(screen_size: &str) -> Option<(i32, i32, i32, i32)> {
    let rest = screen_size.strip_prefix("region:")?;
    let mut parts = rest.split(',').map(|s| s.trim().parse::<i32>().ok());
    let x = parts.next()??;
    let y = parts.next()??;
    let w = parts.next()??;
    let h = parts.next()??;
    if parts.next().is_some() || w < 32 || h < 32 {
        return None;
    }
    Some((x, y, w, h))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StripRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Computes the 4 outer border strips (top, bottom, left, right) wrapping `(x, y, w, h)` with
/// thickness `t`, clamped to the virtual desktop `(vx, vy, vx + vw, vy + vh)` so strips touching
/// a display edge remain visible on screen.
pub(crate) fn compute_strip_rects(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    t: i32,
    vx: i32,
    vy: i32,
    vw: i32,
    vh: i32,
) -> [StripRect; 4] {
    let vr = vx + vw;
    let vb = vy + vh;

    let top_y = (y - t).max(vy);
    let bottom_y = (y + h).min(vb - t);
    let left_x = (x - t).max(vx);
    let right_x = (x + w).min(vr - t);

    let span_left = left_x;
    let span_right = (right_x + t).min(vr);
    let horiz_w = (span_right - span_left).max(t);

    let top = StripRect {
        x: span_left,
        y: top_y,
        width: horiz_w,
        height: t,
    };
    let bottom = StripRect {
        x: span_left,
        y: bottom_y,
        width: horiz_w,
        height: t,
    };
    let left = StripRect {
        x: left_x,
        y: y.max(vy),
        width: t,
        height: h.min(vb - y.max(vy)).max(1),
    };
    let right = StripRect {
        x: right_x,
        y: y.max(vy),
        width: t,
        height: h.min(vb - y.max(vy)).max(1),
    };
    [top, bottom, left, right]
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{compute_strip_rects, StripRect};
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::{mpsc, Mutex, OnceLock};
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, InvalidateRect, PAINTSTRUCT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetClientRect,
        GetMessageW, GetSystemMetrics, PeekMessageW, PostThreadMessageW, RegisterClassW,
        SetLayeredWindowAttributes, SetWindowDisplayAffinity, SetWindowPos, ShowWindow,
        TranslateMessage, HMENU, HWND_TOPMOST, LWA_ALPHA, MSG, PM_NOREMOVE, SM_CXVIRTUALSCREEN,
        SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE, SWP_SHOWWINDOW,
        SW_HIDE, SW_SHOWNOACTIVATE, WDA_EXCLUDEFROMCAPTURE, WM_APP, WM_ERASEBKGND, WM_NCHITTEST,
        WM_PAINT, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
        WS_EX_TRANSPARENT, WS_POPUP,
    };

    const CLASS_NAME: PCWSTR = w!("BriefcastRegionFrame");
    const WM_WAKE: u32 = WM_APP + 11;
    const BORDER_THICKNESS: i32 = 4;
    const HTTRANSPARENT: isize = -1;

    // COLORREF is 0x00BBGGRR.
    const COLOR_RECORDING_RED: u32 = 0x0044_44EF; // #ef4444
    const COLOR_PAUSED_AMBER: u32 = 0x000B_9EF5;  // #f59e0b
    const COLOR_DARK_OUTLINE: u32 = 0x0018_181B;  // #18181b

    static PAUSED_STATE: AtomicBool = AtomicBool::new(false);

    enum Cmd {
        Show { x: i32, y: i32, width: i32, height: i32 },
        SetPaused(bool),
        Hide,
    }

    struct Handle {
        tx: Mutex<mpsc::Sender<Cmd>>,
        tid: AtomicU32,
    }

    static WORKER: OnceLock<Handle> = OnceLock::new();

    fn worker() -> &'static Handle {
        WORKER.get_or_init(|| {
            let (tx, rx) = mpsc::channel::<Cmd>();
            let (ready_tx, ready_rx) = mpsc::channel::<u32>();
            let _ = std::thread::Builder::new()
                .name("region-frame".to_string())
                .spawn(move || run_worker(rx, ready_tx));
            let tid = ready_rx.recv().unwrap_or(0);
            Handle {
                tx: Mutex::new(tx),
                tid: AtomicU32::new(tid),
            }
        })
    }

    fn send(cmd: Cmd) {
        let h = worker();
        if let Ok(tx) = h.tx.lock() {
            let _ = tx.send(cmd);
        }
        let tid = h.tid.load(Ordering::SeqCst);
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_WAKE, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn show(x: i32, y: i32, width: i32, height: i32) {
        PAUSED_STATE.store(false, Ordering::SeqCst);
        send(Cmd::Show { x, y, width, height });
    }

    pub fn set_paused(paused: bool) {
        PAUSED_STATE.store(paused, Ordering::SeqCst);
        send(Cmd::SetPaused(paused));
    }

    pub fn hide() {
        PAUSED_STATE.store(false, Ordering::SeqCst);
        if WORKER.get().is_some() {
            send(Cmd::Hide);
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_NCHITTEST => LRESULT(HTTRANSPARENT),
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                let mut rc = RECT::default();
                let _ = GetClientRect(hwnd, &mut rc);

                let outline = CreateSolidBrush(COLORREF(COLOR_DARK_OUTLINE));
                let _ = FillRect(hdc, &rc, outline);
                let _ = DeleteObject(outline);

                let color = if PAUSED_STATE.load(Ordering::Relaxed) {
                    COLOR_PAUSED_AMBER
                } else {
                    COLOR_RECORDING_RED
                };
                let inner = RECT {
                    left: rc.left + if rc.right - rc.left > 2 { 1 } else { 0 },
                    top: rc.top + if rc.bottom - rc.top > 2 { 1 } else { 0 },
                    right: rc.right - if rc.right - rc.left > 2 { 1 } else { 0 },
                    bottom: rc.bottom - if rc.bottom - rc.top > 2 { 1 } else { 0 },
                };
                let fill = CreateSolidBrush(COLORREF(color));
                let _ = FillRect(hdc, &inner, fill);
                let _ = DeleteObject(fill);

                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe fn create_strip(hinstance: HINSTANCE, rect: StripRect) -> Option<HWND> {
        let ex_style = WS_EX_TOPMOST
            | WS_EX_LAYERED
            | WS_EX_TRANSPARENT
            | WS_EX_TOOLWINDOW
            | WS_EX_NOACTIVATE;
        let hwnd = CreateWindowExW(
            ex_style,
            CLASS_NAME,
            w!(""),
            WS_POPUP,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            HWND(0),
            HMENU(0),
            hinstance,
            None,
        );
        if hwnd.0 == 0 {
            return None;
        }
        let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 235, LWA_ALPHA);
        // Hide the native guide strips from DXGI/WGC/GDI capture so even edge-clamped strips
        // never leak into the recording.
        let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            rect.x,
            rect.y,
            rect.width,
            rect.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        Some(hwnd)
    }

    fn destroy_strips(strips: &mut Vec<HWND>) {
        for hwnd in strips.drain(..) {
            unsafe {
                let _ = ShowWindow(hwnd, SW_HIDE);
                let _ = DestroyWindow(hwnd);
            }
        }
    }

    fn run_worker(rx: mpsc::Receiver<Cmd>, ready_tx: mpsc::Sender<u32>) {
        unsafe {
            // Ensure this thread has a Win32 message queue before sharing its thread ID.
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, HWND(0), 0, 0, PM_NOREMOVE);

            let hinstance: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance,
                lpszClassName: CLASS_NAME,
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            let _ = ready_tx.send(GetCurrentThreadId());

            let mut strips: Vec<HWND> = Vec::with_capacity(4);
            while GetMessageW(&mut msg, HWND(0), 0, 0).as_bool() {
                if msg.message == WM_WAKE {
                    while let Ok(cmd) = rx.try_recv() {
                        match cmd {
                            Cmd::Show { x, y, width, height } => {
                                destroy_strips(&mut strips);
                                let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
                                let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
                                let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
                                let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
                                let rects = compute_strip_rects(
                                    x,
                                    y,
                                    width,
                                    height,
                                    BORDER_THICKNESS,
                                    vx,
                                    vy,
                                    vw,
                                    vh,
                                );
                                for r in rects {
                                    if let Some(hwnd) = create_strip(hinstance, r) {
                                        strips.push(hwnd);
                                    }
                                }
                            }
                            Cmd::SetPaused(paused) => {
                                PAUSED_STATE.store(paused, Ordering::SeqCst);
                                for &hwnd in &strips {
                                    let _ = InvalidateRect(hwnd, None, false);
                                }
                            }
                            Cmd::Hide => {
                                destroy_strips(&mut strips);
                            }
                        }
                    }
                    continue;
                }
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            destroy_strips(&mut strips);
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    pub fn show(_x: i32, _y: i32, _width: i32, _height: i32) {}
    pub fn set_paused(_paused: bool) {}
    pub fn hide() {}
}

pub use imp::{hide, set_paused, show};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_rejects_invalid_region_specs() {
        assert_eq!(parse_region_spec("region:100,200,1280,720"), Some((100, 200, 1280, 720)));
        assert_eq!(parse_region_spec("region:-1920, 0, 1920, 1080"), Some((-1920, 0, 1920, 1080)));
        assert_eq!(parse_region_spec("fullscreen"), None);
        assert_eq!(parse_region_spec("monitor:monitor_0"), None);
        assert_eq!(parse_region_spec("region:0,0,10,10"), None);
        assert_eq!(parse_region_spec("region:0,0,100"), None);
    }

    #[test]
    fn interior_region_strips_sit_strictly_outside_capture_rect() {
        let [top, bottom, left, right] = compute_strip_rects(200, 150, 800, 600, 4, 0, 0, 1920, 1080);
        // Top strip ends exactly at y=150 (never overlaps [150..750))
        assert_eq!(top, StripRect { x: 196, y: 146, width: 808, height: 4 });
        // Bottom strip starts exactly at y=750
        assert_eq!(bottom, StripRect { x: 196, y: 750, width: 808, height: 4 });
        // Left strip ends at x=200
        assert_eq!(left, StripRect { x: 196, y: 150, width: 4, height: 600 });
        // Right strip starts at x=1000
        assert_eq!(right, StripRect { x: 1000, y: 150, width: 4, height: 600 });
    }

    #[test]
    fn edge_flush_region_strips_clamp_inside_virtual_desktop() {
        let [top, bottom, left, right] = compute_strip_rects(0, 0, 1920, 1080, 4, 0, 0, 1920, 1080);
        assert_eq!(top.y, 0);
        assert_eq!(bottom.y, 1076);
        assert_eq!(left.x, 0);
        assert_eq!(right.x, 1916);
    }
}
