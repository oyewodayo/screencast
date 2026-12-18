// services/webview_recovery.rs
//
// Brings the window back when WebView2 stops painting - most visibly as a blank white window
// after closing the laptop lid and opening it again.
//
// What happens there: the page itself survives sleep (app.log keeps showing frontend activity
// straight after a resume - thumbnails requested, stall reports from the page's own main thread),
// but the WebView's GPU compositing surface is lost while the machine is suspended and isn't
// rebuilt, so the window shows nothing but the background. A resize or minimize/restore usually
// brings it back, because both force WebView2 to recreate that surface - which is exactly what
// this module does on the user's behalf:
//
// 1. Resume watch: a background thread notices the wall clock jumping (the machine was asleep)
//    and nudges every visible WebView - IsVisible false -> true plus a position-changed
//    notification, the same thing a minimize/restore does internally. Twice, a few seconds
//    apart, because the GPU process often comes back a moment after the system does.
// 2. ProcessFailed: WebView2 reports when one of its child processes dies. GPU process gone ->
//    same nudge. Page (renderer) process gone -> reload, since a dead renderer stays white for
//    good. Every event is logged, so the next blank window leaves a trail either way.
//
// Windows-only: WebView2 is the Windows backend; WKWebView/WebKitGTK don't have this failure.
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
};
use webview2_com::ProcessFailedEventHandler;

const RESUME_POLL: Duration = Duration::from_secs(2);
// The poll thread oversleeping by this much means the whole machine was suspended - nothing else
// stops a sleeping thread for 15s.
const RESUME_GAP: Duration = Duration::from_secs(15);
// Nudge once the display is likely back, then again in case the GPU process restarted late.
const NUDGE_DELAYS: &[Duration] = &[Duration::from_millis(800), Duration::from_secs(4)];
// A window the user has just restored: the GPU is long since back, so one quick nudge does it. A
// second one only prolongs the flicker of stale frames while the surface is rebuilt.
const RESTORE_DELAYS: &[Duration] = &[Duration::from_millis(250)];

// One GPU process serves every window, so its exit is reported once per window - and a resume
// can coincide with it. Only one refresh sequence runs at a time; the rest are dropped.
static REFRESH_RUNNING: AtomicBool = AtomicBool::new(false);

// A resume happened and no visible window has been refreshed since. The resume nudges only reach a
// window that is on screen at that moment; one that was minimized (or hidden) through the wake is
// skipped, and used to come back blank with nothing left to repair it. Set at resume, cleared once
// a window has actually been nudged, and acted on when a window is restored or focused.
static RESUME_PENDING: AtomicBool = AtomicBool::new(false);

fn schedule_refresh(app: &AppHandle, reason: &'static str, delays: &'static [Duration]) {
    if REFRESH_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("webview-refresh".into()).spawn(move || {
        for &delay in delays {
            std::thread::sleep(delay);
            nudge_all(&app, reason);
        }
        REFRESH_RUNNING.store(false, Ordering::SeqCst);
    });
    if spawned.is_err() {
        REFRESH_RUNNING.store(false, Ordering::SeqCst);
    }
}

pub fn install(app: &AppHandle) {
    log::info!("[webview-recovery] installing for {} window(s)", app.webview_windows().len());
    for window in app.webview_windows().values() {
        attach(app, window);
    }
    start_resume_watch(app);
}

/// Crash and restore recovery for one window. `install` covers the windows that exist at startup;
/// a window built later (the main window, rebuilt after being released to the tray - see
/// services/main_window.rs) is attached as it is created.
pub fn attach(app: &AppHandle, window: &tauri::WebviewWindow) {
    watch_process_failures(app, window);
    watch_restore(app, window);
}

fn start_resume_watch(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("resume-watch".into()).spawn(move || {
        let mut last = SystemTime::now();
        loop {
            std::thread::sleep(RESUME_POLL);
            let now = SystemTime::now();
            // Err = clock moved backwards (manual change / NTP) - not a resume, just re-baseline.
            if let Ok(elapsed) = now.duration_since(last) {
                if elapsed > RESUME_GAP {
                    log::info!(
                        "[webview-recovery] system resume detected (asleep ~{}s) - refreshing webviews",
                        elapsed.as_secs()
                    );
                    RESUME_PENDING.store(true, Ordering::SeqCst);
                    schedule_refresh(&app, "resume", NUDGE_DELAYS);
                }
            }
            last = SystemTime::now();
        }
    });
    if let Err(e) = spawned {
        log::warn!("[webview-recovery] could not start resume watch: {}", e);
    }
}

// Forces WebView2 to rebuild its rendering surface: toggling the controller's visibility is what
// minimize/restore does, and NotifyParentWindowPositionChanged makes it re-sync its bounds and
// re-present. Only for windows actually on screen - the hidden overlay windows stay as they are.
fn nudge_all(app: &AppHandle, reason: &'static str) {
    let mut nudged = false;
    for (label, window) in app.webview_windows() {
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
            continue;
        }
        nudged = true;
        let result = window.with_webview(move |platform| unsafe {
            let controller = platform.controller();
            let mut visible = windows_core::BOOL::default();
            let _ = controller.IsVisible(&mut visible);
            if visible.as_bool() {
                let _ = controller.SetIsVisible(false);
                let _ = controller.SetIsVisible(true);
            }
            let _ = controller.NotifyParentWindowPositionChanged();
        });
        match result {
            Ok(()) => log::info!("[webview-recovery] refreshed \"{}\" ({})", label, reason),
            Err(e) => log::warn!("[webview-recovery] could not refresh \"{}\": {}", label, e),
        }
    }
    if nudged {
        RESUME_PENDING.store(false, Ordering::SeqCst);
    } else if RESUME_PENDING.load(Ordering::SeqCst) {
        log::info!("[webview-recovery] no window on screen ({}) - will refresh when one is restored", reason);
    }
}

// Restoring or maximizing a window:
// 1. If a system sleep/resume happened while the window was hidden/minimized, rebuild its surface.
// 2. On normal minimize -> restore / maximize transitions on Windows, immediately notify WebView2's
//    DirectComposition controller (`NotifyParentWindowPositionChanged`) so its swapchain snaps to
//    the new maximized bounds cleanly on the first frame instead of stretching/scrambling stale
//    gray gutters from the pre-minimized size.
fn watch_restore(app: &AppHandle, window: &tauri::WebviewWindow) {
    let app = app.clone();
    let label = window.label().to_string();
    let was_minimized = std::sync::Arc::new(AtomicBool::new(false));
    let was_minimized_ev = was_minimized.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::Resized(size) = event {
            if size.width == 0 || size.height == 0 {
                was_minimized_ev.store(true, Ordering::SeqCst);
                return;
            }
            if was_minimized_ev.swap(false, Ordering::SeqCst) {
                if let Some(win) = app.get_webview_window(&label) {
                    let _ = win.with_webview(|platform| unsafe {
                        let controller = platform.controller();
                        let _ = controller.NotifyParentWindowPositionChanged();
                    });
                }
            }
        }
        if matches!(event, tauri::WindowEvent::Focused(true) | tauri::WindowEvent::Resized(_))
            && RESUME_PENDING.swap(false, Ordering::SeqCst)
        {
            log::info!("[webview-recovery] window restored after a resume - refreshing");
            schedule_refresh(&app, "restored after resume", RESTORE_DELAYS);
        }
    });
}

fn kind_name(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> &'static str {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser process exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "page process exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => "page process unresponsive",
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => "frame process exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "GPU process exited",
        _ => "helper process exited",
    }
}

fn watch_process_failures(app: &AppHandle, window: &tauri::WebviewWindow) {
    let label = window.label().to_string();
    let app = app.clone();
    let registered = window.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else { return };
        let window_label = label.clone();
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                let _ = args.ProcessFailedKind(&mut kind);
            }
            log::warn!("[webview-recovery] \"{}\": {}", label, kind_name(kind));
            match kind {
                // A dead renderer never comes back on its own - the page has to be reloaded.
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                    if let Some(sender) = sender {
                        log::warn!("[webview-recovery] reloading \"{}\"", label);
                        let _ = sender.Reload();
                    }
                }
                // WebView2 restarts the GPU process itself, but the page can stay unpainted until
                // the surface is rebuilt. Off this callback (it runs inside WebView2's own
                // dispatch), and after the replacement GPU process has had a moment to start.
                COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => schedule_refresh(&app, "GPU process restart", NUDGE_DELAYS),
                _ => {}
            }
            Ok(())
        }));
        let mut token = 0i64;
        match core.add_ProcessFailed(&handler, &mut token) {
            Ok(()) => log::info!("[webview-recovery] watching \"{}\" for process failures", window_label),
            Err(e) => log::warn!("[webview-recovery] could not watch \"{}\" for process failures: {}", window_label, e),
        }
    });
    if let Err(e) = registered {
        log::warn!("[webview-recovery] could not reach \"{}\": {}", window.label(), e);
    }
}
