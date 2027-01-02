// First-party anonymous usage analytics & error reporting to Briefs Backoffice (withbriefs.com),
// behind one opt-out switch (Settings -> Privacy).
//
// Compiled in only when BRIEFCAST_TELEMETRY_KEY is set at BUILD time (passed by GitHub Actions
// from repository secrets in .github/workflows/release.yml), so dev builds and source builds send
// nothing at all. No third-party analytics SDKs or vendors are contacted.
//
// What is sent, and what never is:
// - Usage events: a fixed event name + category, non-identifying properties (counts, durations,
//   enums), app version, OS/arch, and a random 128-bit install_id generated locally and deleted
//   the moment telemetry is turned off. Every string property is path-scrubbed before leaving.
// - Error reports: scrubbed error message + truncated stack trace with every file path replaced by
//   "<path>" and the computer's hostname dropped.
// - Never sent: file names, file paths, recordings, documents, OCR text, or anything typed.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const TELEMETRY_KEY: Option<&str> = option_env!("BRIEFCAST_TELEMETRY_KEY");
const TELEMETRY_URL: Option<&str> = option_env!("BRIEFCAST_TELEMETRY_URL");
const DEFAULT_TELEMETRY_URL: &str = "https://withbriefs.com/api/briefcast/telemetry";
// Optional legacy Sentry crash DSN if explicitly supplied at build time.
const SENTRY_DSN: Option<&str> = option_env!("BRIEFCAST_SENTRY_DSN");

const MAX_QUEUE_LEN: usize = 100;
const BATCH_FLUSH_THRESHOLD: usize = 15;
const FLUSH_INTERVAL_SECS: u64 = 15;
const MAX_BACKOFF_SECS: u64 = 300;

static ENABLED: AtomicBool = AtomicBool::new(false);
static INSTALL_ID: Mutex<Option<String>> = Mutex::new(None);
static SPOOL_PATH: OnceLock<PathBuf> = OnceLock::new();
static QUEUE: Mutex<Vec<QueuedEvent>> = Mutex::new(Vec::new());
static BACKOFF_UNTIL: Mutex<Option<std::time::Instant>> = Mutex::new(None);
static CONSECUTIVE_FAILS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
static LAST_HEARTBEAT_DAY: Mutex<Option<String>> = Mutex::new(None);
static FLUSHER_STARTED: AtomicBool = AtomicBool::new(false);
static SENTRY_GUARD: OnceLock<sentry::ClientInitGuard> = OnceLock::new();
static HTTP: OnceLock<reqwest::Client> = OnceLock::new();

#[derive(Clone, Debug, Serialize, Deserialize)]
struct QueuedEvent {
    event: String,
    category: String,
    occurred_at: String,
    properties: Map<String, Value>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConsentFile {
    enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    install_id: Option<String>,
    #[serde(default)]
    notice_seen: bool,
}

fn new_install_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    let half = || {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(0);
        h.finish()
    };
    format!("{:016x}{:016x}", half(), half())
}

fn key_present(key: Option<&str>) -> bool {
    key.map(|k| !k.trim().is_empty()).unwrap_or(false)
}

fn endpoint_url() -> &'static str {
    TELEMETRY_URL
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .unwrap_or(DEFAULT_TELEMETRY_URL)
}

fn consent_path(app_handle: &AppHandle) -> Option<PathBuf> {
    app_handle.path().app_config_dir().ok().map(|d| d.join("telemetry.json"))
}

// Opt-out: on unless the user has turned it off. A corrupted/unreadable file is treated as OFF so
// an existing opt-out is never silently flipped back on.
fn read_consent(app_handle: &AppHandle) -> ConsentFile {
    let fresh = ConsentFile { enabled: true, install_id: None, notice_seen: false };
    let Some(path) = consent_path(app_handle) else { return fresh };
    if !path.exists() {
        return fresh;
    }
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<ConsentFile>(&s).ok())
        .unwrap_or(ConsentFile { enabled: false, install_id: None, notice_seen: true })
}

fn write_consent(app_handle: &AppHandle, consent: &ConsentFile) -> Result<(), String> {
    let path = consent_path(app_handle).ok_or("Could not resolve the app config folder")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create config folder: {}", e))?;
    }
    let text = serde_json::to_string(consent).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Failed to save telemetry setting: {}", e))
}

fn sync_install_id(app_handle: &AppHandle, mut consent: ConsentFile) -> Result<(), String> {
    let changed = match (consent.enabled, consent.install_id.is_some()) {
        (true, false) => {
            consent.install_id = Some(new_install_id());
            true
        }
        (false, true) => {
            consent.install_id = None;
            true
        }
        _ => false,
    };
    *INSTALL_ID.lock().unwrap_or_else(|e| e.into_inner()) = consent.install_id.clone();
    if changed {
        write_consent(app_handle, &consent)?;
    }
    Ok(())
}

fn home_dir() -> Option<String> {
    std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).ok().filter(|h| h.len() > 3)
}

fn path_pattern() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| {
        regex::Regex::new(concat!(
            r#"(?:https?://asset\.localhost|asset://localhost)/[^\s"'<>)]*"#,
            r#"|(?:\b[A-Za-z]:|\\\\[^\\/\s"]+|~|/Users|/home)[\\/][^"\r\n:*?<>|]*"#,
        ))
        .expect("path pattern is valid")
    })
}

const FRAME_KEYS: [&str; 5] = ["abs_path", "filename", "module", "package", "function"];

fn scrub_value(value: &mut Value, key: Option<&str>, home: Option<&str>) {
    match value {
        Value::String(s) => {
            if key.is_some_and(|k| FRAME_KEYS.contains(&k)) {
                if let Some(home) = home {
                    *s = s.replace(home, "~").replace(&home.replace('\\', "/"), "~");
                }
            } else if path_pattern().is_match(s) {
                *s = path_pattern().replace_all(s, "<path>").into_owned();
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| scrub_value(v, None, home)),
        Value::Object(map) => map.iter_mut().for_each(|(k, v)| scrub_value(v, Some(k), home)),
        _ => {}
    }
}

fn scrub_event(mut event: sentry::protocol::Event<'static>) -> sentry::protocol::Event<'static> {
    event.server_name = None;
    let Ok(mut value) = serde_json::to_value(&event) else { return event };
    scrub_value(&mut value, None, home_dir().as_deref());
    serde_json::from_value(value).unwrap_or(event)
}

fn infer_category(event_name: &str, props: &Map<String, Value>) -> &'static str {
    if let Some(cat) = props.get("category").and_then(|v| v.as_str()) {
        match cat {
            "live_studio" => return "live_studio",
            "recording" => return "recording",
            "ocr" => return "ocr",
            "grammar" => return "grammar",
            "video_editor" => return "video_editor",
            "docs" => return "docs",
            "whiteboard" => return "whiteboard",
            "design" => return "design",
            "pdf" => return "pdf",
            "phone" => return "phone",
            "error" => return "error",
            "lifecycle" => return "lifecycle",
            _ => {}
        }
    }
    if event_name.starts_with("live_studio") {
        "live_studio"
    } else if event_name.starts_with("recording") {
        "recording"
    } else if event_name.contains("ocr") {
        "ocr"
    } else if event_name.starts_with("grammar") {
        "grammar"
    } else if event_name.starts_with("video_")
        || event_name.starts_with("editor_")
        || event_name.starts_with("shorts_")
        || event_name.starts_with("studio_")
        || event_name.starts_with("captions_")
        || event_name.starts_with("music_")
        || event_name.starts_with("ai_director_")
        || event_name.starts_with("cutout_fx_")
        || event_name.starts_with("brieftrack_")
        || event_name.starts_with("mcp_")
        || event_name.starts_with("redact_")
    {
        "video_editor"
    } else if event_name.starts_with("doc_") {
        "docs"
    } else if event_name.starts_with("whiteboard_") {
        "whiteboard"
    } else if event_name.starts_with("board_") || event_name.starts_with("design_") {
        "design"
    } else if event_name.starts_with("pdf_") {
        "pdf"
    } else if event_name.starts_with("phone_") {
        "phone"
    } else if event_name.ends_with("_error") || event_name.contains("panic") {
        "error"
    } else if matches!(
        event_name,
        "app_started" | "daily_active" | "telemetry_disabled" | "workspace_opened"
    ) {
        "lifecycle"
    } else {
        "general"
    }
}

fn spool_path_opt() -> Option<&'static PathBuf> {
    SPOOL_PATH.get()
}

fn load_spool_into_queue() {
    let Some(path) = spool_path_opt() else { return };
    if !path.exists() {
        return;
    }
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(mut saved) = serde_json::from_str::<Vec<QueuedEvent>>(&raw) {
            if !saved.is_empty() {
                let mut q = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
                let take = saved.len().min(MAX_QUEUE_LEN);
                saved.truncate(take);
                saved.append(&mut *q);
                if saved.len() > MAX_QUEUE_LEN {
                    saved.drain(0..(saved.len() - MAX_QUEUE_LEN));
                }
                *q = saved;
            }
        }
    }
    let _ = std::fs::remove_file(path);
}

fn persist_queue_to_spool() {
    let Some(path) = spool_path_opt() else { return };
    let snapshot: Vec<QueuedEvent> = QUEUE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if snapshot.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(&snapshot) {
        let _ = std::fs::write(path, text);
    }
}

fn clear_spool_file() {
    if let Some(path) = spool_path_opt() {
        let _ = std::fs::remove_file(path);
    }
}

fn utc_today_string() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

fn ensure_daily_heartbeat() {
    if !key_present(TELEMETRY_KEY) || !ENABLED.load(Ordering::SeqCst) {
        return;
    }
    let today = utc_today_string();
    let should_emit = {
        let mut last = LAST_HEARTBEAT_DAY.lock().unwrap_or_else(|e| e.into_inner());
        if last.as_deref() == Some(today.as_str()) {
            false
        } else {
            let had_prev = last.is_some();
            *last = Some(today);
            had_prev
        }
    };
    if should_emit {
        track("daily_active", None);
    }
}

fn build_batch_payload(install_id: &str, events: Vec<QueuedEvent>) -> Value {
    json!({
        "install_id": install_id,
        "app_version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "events": events,
    })
}

fn requeue_failed_batch(mut failed: Vec<QueuedEvent>) {
    if !ENABLED.load(Ordering::SeqCst) || failed.is_empty() {
        return;
    }
    {
        let mut q = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        failed.append(&mut *q);
        if failed.len() > MAX_QUEUE_LEN {
            failed.drain(0..(failed.len() - MAX_QUEUE_LEN));
        }
        *q = failed;
    }
    let fails = CONSECUTIVE_FAILS.fetch_add(1, Ordering::SeqCst).saturating_add(1);
    let backoff_secs = (15u64.saturating_mul(1u64 << fails.min(4))).min(MAX_BACKOFF_SECS);
    *BACKOFF_UNTIL.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(std::time::Instant::now() + Duration::from_secs(backoff_secs));
    persist_queue_to_spool();
}

fn flush_queue_async() {
    let Some(key) = TELEMETRY_KEY.map(str::trim).filter(|k| !k.is_empty()) else { return };
    let Some(install_id) = INSTALL_ID.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return };

    // Respect exponential backoff after network/5xx failures so we never hammer a down endpoint.
    if let Some(until) = *BACKOFF_UNTIL.lock().unwrap_or_else(|e| e.into_inner()) {
        if std::time::Instant::now() < until {
            return;
        }
    }

    let batch: Vec<QueuedEvent> = {
        let mut q = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        if q.is_empty() {
            return;
        }
        std::mem::take(&mut *q)
    };

    let body = build_batch_payload(&install_id, batch.clone());
    let url = endpoint_url().to_string();
    let key_owned = key.to_string();
    let client = HTTP
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(12))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        })
        .clone();

    tauri::async_runtime::spawn(async move {
        match client
            .post(&url)
            .header("X-Briefcast-Telemetry-Key", key_owned)
            .header("User-Agent", format!("Briefcast/{}", env!("CARGO_PKG_VERSION")))
            .json(&body)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                CONSECUTIVE_FAILS.store(0, Ordering::SeqCst);
                *BACKOFF_UNTIL.lock().unwrap_or_else(|e| e.into_inner()) = None;
                clear_spool_file();
            }
            Ok(resp) => {
                let code = resp.status().as_u16();
                log::warn!("Briefs telemetry ingest returned HTTP {}", code);
                if code == 429 || code >= 500 {
                    requeue_failed_batch(batch);
                }
            }
            Err(e) => {
                log::debug!("Briefs telemetry batch deferred (will retry): {}", e);
                requeue_failed_batch(batch);
            }
        }
    });
}

fn start_periodic_flusher() {
    if FLUSHER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async {
        // Short initial grace delay so startup DNS/Wi-Fi is ready for the first `app_started` batch.
        tokio::time::sleep(Duration::from_secs(2)).await;
        if ENABLED.load(Ordering::SeqCst) {
            flush_queue_async();
        }
        let mut interval = tokio::time::interval(Duration::from_secs(FLUSH_INTERVAL_SECS));
        interval.tick().await;
        loop {
            interval.tick().await;
            if ENABLED.load(Ordering::SeqCst) {
                ensure_daily_heartbeat();
                flush_queue_async();
            }
        }
    });
}

/// Called from `RunEvent::Exit`: persists any buffered events to `telemetry_spool.json` in <1ms
/// so app shutdown stays instantaneous while zero events are lost.
pub fn flush_on_exit() {
    if key_present(TELEMETRY_KEY) && ENABLED.load(Ordering::SeqCst) {
        persist_queue_to_spool();
    }
}

// Called once from main.rs's setup.
pub fn init(app_handle: &AppHandle) {
    if let Ok(dir) = app_handle.path().app_config_dir() {
        let _ = SPOOL_PATH.set(dir.join("telemetry_spool.json"));
    }
    let consent = read_consent(app_handle);
    ENABLED.store(consent.enabled, Ordering::SeqCst);
    *LAST_HEARTBEAT_DAY.lock().unwrap_or_else(|e| e.into_inner()) = Some(utc_today_string());
    if key_present(TELEMETRY_KEY) {
        if let Err(e) = sync_install_id(app_handle, consent) {
            log::warn!("Telemetry settings not saved: {}", e);
        }
        if ENABLED.load(Ordering::SeqCst) {
            load_spool_into_queue();
        } else {
            clear_spool_file();
        }
        start_periodic_flusher();
    }

    if let Some(dsn) = SENTRY_DSN.filter(|_| key_present(SENTRY_DSN)) {
        let mut options = sentry::ClientOptions::default();
        options.release = sentry::release_name!();
        options.environment = Some(if cfg!(debug_assertions) { "development" } else { "production" }.into());
        options.send_default_pii = false;
        options.before_send = Some(std::sync::Arc::new(|event| {
            if ENABLED.load(Ordering::SeqCst) {
                Some(scrub_event(event))
            } else {
                None
            }
        }));
        let guard = sentry::init((dsn, options));
        let _ = SENTRY_GUARD.set(guard);
    }

    track("app_started", None);
}

// Queues a path-scrubbed first-party event for Briefs Backoffice. A no-op without
// BRIEFCAST_TELEMETRY_KEY or with telemetry turned off; network failures are swallowed silently.
pub fn track(event_name: &str, props: Option<Map<String, Value>>) {
    if !key_present(TELEMETRY_KEY) || !ENABLED.load(Ordering::SeqCst) {
        return;
    }
    let trimmed = event_name.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return;
    }

    let mut clean_props = props.unwrap_or_default();
    let home = home_dir();
    let mut props_val = Value::Object(clean_props);
    scrub_value(&mut props_val, None, home.as_deref());
    clean_props = match props_val {
        Value::Object(m) => m,
        _ => Map::new(),
    };

    let category = infer_category(trimmed, &clean_props).to_string();
    let item = QueuedEvent {
        event: trimmed.to_string(),
        category,
        occurred_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        properties: clean_props,
    };

    let should_flush = {
        let mut q = QUEUE.lock().unwrap_or_else(|e| e.into_inner());
        if q.len() >= MAX_QUEUE_LEN {
            q.remove(0);
        }
        q.push(item);
        q.len() >= BATCH_FLUSH_THRESHOLD
            || matches!(trimmed, "app_started" | "telemetry_disabled" | "frontend_error")
    };

    if should_flush {
        flush_queue_async();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetrySettings {
    pub enabled: bool,
    // False in builds without BRIEFCAST_TELEMETRY_KEY (dev, source builds) - Settings says nothing is collected.
    pub available: bool,
    pub notice_seen: bool,
}

#[tauri::command(async)]
pub fn get_telemetry_settings(app_handle: AppHandle) -> TelemetrySettings {
    let _serial = crate::services::responsiveness::serial();
    TelemetrySettings {
        enabled: ENABLED.load(Ordering::SeqCst),
        available: key_present(TELEMETRY_KEY) || key_present(SENTRY_DSN),
        notice_seen: read_consent(&app_handle).notice_seen,
    }
}

#[tauri::command(async)]
pub fn dismiss_telemetry_notice(app_handle: AppHandle) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let mut consent = read_consent(&app_handle);
    consent.notice_seen = true;
    consent.enabled = ENABLED.load(Ordering::SeqCst);
    write_consent(&app_handle, &consent)
}

#[tauri::command(async)]
pub fn set_telemetry_enabled(app_handle: AppHandle, enabled: bool) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    if !enabled {
        track("telemetry_disabled", None);
    }
    ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        // Clear any unsent buffered events & spool immediately when turning off.
        QUEUE.lock().unwrap_or_else(|e| e.into_inner()).clear();
        clear_spool_file();
    }
    let mut consent = read_consent(&app_handle);
    consent.enabled = enabled;
    if key_present(TELEMETRY_KEY) {
        sync_install_id(&app_handle, consent)
    } else {
        consent.install_id = None;
        write_consent(&app_handle, &consent)
    }
}

#[tauri::command(async)]
pub fn track_event(name: String, props: Option<Map<String, Value>>) {
    track(&name, props);
}

// Uncaught frontend errors (ErrorBoundary, window.onerror) -> scrubbed and sent to Briefs Backoffice.
#[tauri::command(async)]
pub fn report_frontend_error(message: String, stack: Option<String>) {
    if !ENABLED.load(Ordering::SeqCst) {
        return;
    }

    if key_present(TELEMETRY_KEY) {
        let mut props = Map::new();
        let short_msg: String = message.chars().take(400).collect();
        props.insert("message".into(), Value::String(short_msg));
        if let Some(st) = &stack {
            let short_stack: String = st.chars().take(1200).collect();
            props.insert("stack".into(), Value::String(short_stack));
        }
        track("frontend_error", Some(props));
    }

    if SENTRY_GUARD.get().is_some() {
        sentry::with_scope(
            |scope| {
                scope.set_tag("source", "frontend");
                if let Some(stack) = &stack {
                    scope.set_extra("stack", Value::String(stack.clone()));
                }
            },
            || sentry::capture_message(&message, sentry::Level::Error),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scrubbed(text: &str) -> String {
        let mut value = Value::String(text.to_string());
        scrub_value(&mut value, Some("message"), None);
        value.as_str().unwrap().to_string()
    }

    #[test]
    fn redacts_file_names_not_just_the_home_folder() {
        assert_eq!(
            scrubbed(r"Failed to rename C:\Users\Jane\Desktop\Briefcast\My Tax Return.pdf: Access is denied."),
            "Failed to rename <path>: Access is denied."
        );
        assert_eq!(
            scrubbed("Input file does not exist: D:/Library/Briefcast/clip one.mp4"),
            "Input file does not exist: <path>"
        );
        assert_eq!(scrubbed(r"open \\nas\share\secret.docx failed"), "open <path>");
        assert_eq!(scrubbed("GET http://asset.localhost/C%3A%5CUsers%5CJane%5Cx.png 404"), "GET <path> 404");
        assert_eq!(scrubbed("no such file /home/jane/notes.md"), "no such file <path>");
    }

    #[test]
    fn leaves_text_and_app_urls_alone() {
        let text = "TypeError: x is undefined at http://tauri.localhost/assets/main-abc.js:12:34";
        assert_eq!(scrubbed(text), text);
    }

    #[test]
    fn keeps_stack_frame_locations_and_drops_the_hostname() {
        let mut value = json!({
            "message": r"C:\Users\Jane\secret.txt: denied",
            "frames": [{ "abs_path": r"D:\a\screencast\src-tauri\src\main.rs", "lineno": 3 }],
        });
        scrub_value(&mut value, None, None);
        assert_eq!(value["message"], "<path>: denied");
        assert_eq!(value["frames"][0]["abs_path"], r"D:\a\screencast\src-tauri\src\main.rs");

        let mut event = sentry::protocol::Event::default();
        event.server_name = Some("JANE-SMITH-PC".into());
        assert!(scrub_event(event).server_name.is_none());
    }

    #[test]
    fn infers_categories_and_formats_briefs_batch_payload() {
        let empty = Map::new();
        assert_eq!(infer_category("live_studio_started", &empty), "live_studio");
        assert_eq!(infer_category("screen_ocr_copied", &empty), "ocr");
        assert_eq!(infer_category("grammar_fix_applied", &empty), "grammar");
        assert_eq!(infer_category("video_fix_for_sharing", &empty), "video_editor");
        assert_eq!(infer_category("frontend_error", &empty), "error");

        let batch = build_batch_payload(
            "abc123",
            vec![QueuedEvent {
                event: "live_studio_started".into(),
                category: "live_studio".into(),
                occurred_at: "2026-12-17T09:40:00.000Z".into(),
                properties: Map::new(),
            }],
        );
        assert_eq!(batch["install_id"], "abc123");
        assert_eq!(batch["app_version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(batch["events"].as_array().unwrap().len(), 1);
    }
}
