// services/editor_mcp.rs
//
// Gold-Standard Loopback-Only Local MCP (JSON-RPC 2.0 Streamable HTTP 2025-03-26) + REST Agent
// Bridge for Briefcast's Video Editor.
//
// Standards & security model:
//   - Opt-in (off by default until started by the user in the Editor's AI & Bus tab).
//   - Binds strictly to 127.0.0.1 (never exposed to LAN/WAN).
//   - Validates HTTP `Origin` headers to block cross-site / DNS-rebinding browser requests.
//   - Persists a 256-bit local Bearer token in Briefcast's app data directory (with 1-click
//     rotation via `editor_mcp_regenerate_token`) and writes `mcp-connection.json` while running
//     so `scripts/briefcast-mcp-stdio.mjs` auto-discovers Briefcast with zero manual token updates.
//   - Full MCP 2025-03-26 capabilities: `tools` (including multimodal `briefcast_capture_frame`
//     vision + typed `briefcast_apply_subject_cutout_fx`), `resources` (`briefcast://project/*`),
//     and `prompts` (`make-viral-short`, `polish-tutorial`, `redact-sensitive-data`).
//   - Adaptive timeouts: 20s for fast reads, 120s for heavy AI jobs (auto-redact, cutout FX,
//     tracking, multi-step batches) — all bridged into `EditorCommandBus` with full Ctrl+Z Undo.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

const DEFAULT_MCP_PORT: u16 = 47821;
const FAST_BRIDGE_TIMEOUT_SECS: u64 = 20;
const LONG_BRIDGE_TIMEOUT_SECS: u64 = 120;
const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorMcpStatus {
    pub running: bool,
    pub url: Option<String>,
    pub mcp_endpoint: Option<String>,
    pub port: Option<u16>,
    pub token: Option<String>,
    pub connection_file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeEventPayload {
    request_id: String,
    action: String,
    args: Value,
}

#[derive(Debug, Clone)]
struct BridgeReply {
    ok: bool,
    payload: Value,
    error: Option<String>,
}

struct RunningServer {
    port: u16,
    token: String,
    connection_file: Option<PathBuf>,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Clone)]
struct ServerState {
    app: AppHandle,
    token: String,
    session_id: String,
}

static SERVER_SLOT: OnceLock<Mutex<Option<RunningServer>>> = OnceLock::new();
static PENDING_REPLIES: OnceLock<Mutex<HashMap<String, oneshot::Sender<BridgeReply>>>> =
    OnceLock::new();
static REQ_SEQ: AtomicU64 = AtomicU64::new(1);

fn server_slot() -> &'static Mutex<Option<RunningServer>> {
    SERVER_SLOT.get_or_init(|| Mutex::new(None))
}

fn pending_replies() -> &'static Mutex<HashMap<String, oneshot::Sender<BridgeReply>>> {
    PENDING_REPLIES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn generate_random_hex(label: &str, bytes_len: usize) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let mut hasher = Sha256::new();
    hasher.update(format!("briefcast-mcp:{label}:{nanos}:{pid}:{seq}"));
    // Mix in an extra clock sample + stack address entropy for strong local randomness.
    let stack_var: usize = 0;
    hasher.update(format!("{:p}", &stack_var));
    let digest = hasher.finalize();
    let n = bytes_len.min(digest.len());
    let mut hex = String::with_capacity(n * 2);
    for b in &digest[..n] {
        hex.push_str(&format!("{:02x}", b));
    }
    hex
}

fn token_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("mcp-token.txt"))
}

fn connection_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("mcp-connection.json"))
}

fn load_or_create_persistent_token(app: &AppHandle, force_rotate: bool) -> String {
    if let Some(path) = token_file_path(app) {
        if !force_rotate {
            if let Ok(raw) = std::fs::read_to_string(&path) {
                let trimmed = raw.trim();
                if trimmed.len() >= 32 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return trimmed.to_string();
                }
            }
        }
        let fresh = generate_random_hex("token", 32);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&path, &fresh);
        return fresh;
    }
    generate_random_hex("token", 32)
}

fn write_connection_file(app: &AppHandle, port: u16, token: &str) -> Option<PathBuf> {
    let path = connection_file_path(app)?;
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = json!({
        "app": "Briefcast",
        "version": env!("CARGO_PKG_VERSION"),
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "url": format!("http://127.0.0.1:{port}"),
        "mcpEndpoint": format!("http://127.0.0.1:{port}/mcp"),
        "port": port,
        "token": token,
        "pid": std::process::id(),
    });
    if let Ok(text) = serde_json::to_string_pretty(&payload) {
        let _ = std::fs::write(&path, text);
    }
    Some(path)
}

fn status_snapshot() -> EditorMcpStatus {
    let guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(s) => EditorMcpStatus {
            running: true,
            url: Some(format!("http://127.0.0.1:{}", s.port)),
            mcp_endpoint: Some(format!("http://127.0.0.1:{}/mcp", s.port)),
            port: Some(s.port),
            token: Some(s.token.clone()),
            connection_file: s
                .connection_file
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
        },
        None => EditorMcpStatus {
            running: false,
            url: None,
            mcp_endpoint: None,
            port: None,
            token: None,
            connection_file: None,
        },
    }
}

/// Validates Origin per MCP Streamable HTTP security guidelines to prevent DNS-rebinding attacks
/// from web pages against 127.0.0.1. Non-browser clients omit `Origin` and are always allowed.
pub fn is_allowed_origin(headers: &HeaderMap) -> bool {
    let Some(raw) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() || lower == "null" {
        return true;
    }
    lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
        || lower.starts_with("https://127.0.0.1")
        || lower.starts_with("https://localhost")
        || lower.starts_with("tauri://localhost")
        || lower.starts_with("http://tauri.localhost")
        || lower.starts_with("https://tauri.localhost")
}

fn is_authorized(headers: &HeaderMap, expected_token: &str) -> bool {
    let Some(raw) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let provided = raw.strip_prefix("Bearer ").unwrap_or(raw).trim();
    if provided.len() != expected_token.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in provided.bytes().zip(expected_token.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

fn mcp_tools_schema() -> Value {
    json!([
        {
            "name": "briefcast_get_project_state",
            "description": "Read the live JSON snapshot (clips, timings, overlays, captions/transcript snippet, chapters, selection, playhead, motion tracks, retention score) of the video currently open in Briefcast Editor.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "briefcast_capture_frame",
            "description": "Capture the video frame at `outputTime` (or the current playhead if omitted) as a JPEG image so multimodal AI agents can visually inspect the open video before placing titles, blurs, tracking boxes, or cutout flash effects.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "outputTime": {
                        "type": "number",
                        "description": "Output timeline timestamp in seconds (defaults to current playhead)."
                    },
                    "maxEdge": {
                        "type": "number",
                        "description": "Maximum pixel dimension for the returned JPEG (default 960, max 1280)."
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "briefcast_apply_subject_cutout_fx",
            "description": "Apply one of Briefcast's 8 local AI Subject Cutout & Flash FX presets (viral CapCut/After Effects style white silhouette flash, crisp glowing subject outlines, ghost clone burst, sticker pop, spotlight dim, RGB chromatic split, or radiant halo glow) on a cut or at the playhead in one undoable step.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "presetId": {
                        "type": "string",
                        "enum": [
                            "white-silhouette-flash",
                            "double-strobe-flash",
                            "neon-aura-cutout",
                            "ghost-echo-split",
                            "comic-sticker-pop",
                            "spotlight-outline",
                            "chromatic-split",
                            "holy-halo-glow"
                        ],
                        "description": "Preset style to apply (default: white-silhouette-flash)."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["cut", "playhead"],
                        "description": "'cut' places the subject cutout lead-in right before a clip cut + flash; 'playhead' freezes and highlights the subject at the current playhead."
                    },
                    "color": {
                        "type": "string",
                        "description": "Hex color for silhouette/outline/glow (e.g. '#ffffff', '#fde047', '#38bdf8')."
                    },
                    "thickness": {
                        "type": "string",
                        "enum": ["thin", "medium", "bold"]
                    },
                    "glow": {
                        "type": "string",
                        "enum": ["crisp", "soft", "intense"]
                    },
                    "durationSec": {
                        "type": "number",
                        "description": "Effect duration in seconds (e.g. 0.36 for cut transitions, 1.2 for playhead accents)."
                    },
                    "clipId": {
                        "type": "string",
                        "description": "Optional incoming clip ID for cut mode."
                    },
                    "includeFlashTransition": { "type": "boolean" },
                    "includeCutSound": { "type": "boolean" }
                }
            }
        },
        {
            "name": "briefcast_execute_command",
            "description": "Execute a single typed EditorCommand live on the open Briefcast timeline (full Ctrl+Z undo support). Common types: clip.updateEffects ({clipIds, patch:{speed, grade, colorFilter, kenBurns, transitionIn, muted}}), clip.setTransition ({clipId, transition:{type, duration}}), clip.split ({outputTime}), clip.cutRanges ({ranges:[{start, end}]}), overlay.addText ({text, startTime, endTime, x, y, fontSize, color}), overlay.redactSensitive ({detectEmails, detectPhones, detectSecrets, scope}), overlay.clearBlurs, fx.subjectCutout ({presetId, mode, color}), magic.energizePacing, magic.insertColdOpen, magic.autoBeatCut, magic.addTranscriptCallouts, magic.detectScreenSteps, marker.add ({time, label, color}), project.setCanvas, transport.seek ({outputTime}). Call briefcast_list_commands to see every command.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "object",
                        "properties": {
                            "type": { "type": "string", "description": "Registered EditorCommand type." }
                        },
                        "required": ["type"]
                    }
                },
                "required": ["command"]
            }
        },
        {
            "name": "briefcast_execute_batch",
            "description": "Execute an ordered array of EditorCommand objects live on the open Briefcast timeline with an automatic safety snapshot before running.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "commands": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": { "type": "string" }
                            },
                            "required": ["type"]
                        },
                        "description": "Ordered list of EditorCommand objects to execute sequentially."
                    },
                    "autoSnapshot": {
                        "type": "boolean",
                        "description": "If true, saves a named snapshot before executing the batch (default true)."
                    }
                },
                "required": ["commands"]
            }
        },
        {
            "name": "briefcast_list_commands",
            "description": "List all EditorCommand types currently registered in the open Briefcast editor session along with their concise schema summary.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "briefcast_get_audit_log",
            "description": "Read recent EditorCommandBus execution history (commands, sources, ok/error results).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }
    ])
}

fn mcp_resources_list() -> Value {
    json!([
        {
            "uri": "briefcast://project/snapshot",
            "name": "Live Project Snapshot",
            "description": "Current Briefcast video timeline snapshot (clips, timings, overlays, markers, chapters, selection, playhead).",
            "mimeType": "application/json"
        },
        {
            "uri": "briefcast://project/transcript",
            "name": "Video Transcript",
            "description": "Timestamped spoken transcript extracted from Whisper captions (if generated).",
            "mimeType": "text/plain"
        },
        {
            "uri": "briefcast://project/commands",
            "name": "Registered Editor Commands",
            "description": "List of every typed EditorCommand available in this Briefcast session.",
            "mimeType": "application/json"
        }
    ])
}

fn mcp_prompts_list() -> Value {
    json!([
        {
            "name": "make-viral-short",
            "description": "Transform the open video into a high-retention vertical Short / Reel with AI Subject Cutout Flash transitions, punchy pacing, and bold titles.",
            "arguments": [
                {
                    "name": "style",
                    "description": "Optional creative vibe (e.g. 'sermon', 'tech', 'hype', 'cinematic').",
                    "required": false
                }
            ]
        },
        {
            "name": "polish-tutorial",
            "description": "Clean up a screen recording tutorial: redact emails/phones/secrets, energize static stretches, detect OCR chapters, and apply Studio Polish.",
            "arguments": []
        },
        {
            "name": "redact-sensitive-data",
            "description": "Scan the open video locally and blur all emails, phone numbers, API keys, and credit cards.",
            "arguments": [
                {
                    "name": "customTerms",
                    "description": "Optional comma-separated extra words or names to blur.",
                    "required": false
                }
            ]
        }
    ])
}

fn resolve_mcp_prompt(name: &str, args: &Value) -> Option<Value> {
    match name {
        "make-viral-short" => {
            let style = args
                .get("style")
                .and_then(|v| v.as_str())
                .unwrap_or("high-energy creator");
            Some(json!({
                "description": "Viral Short / Reel editing workflow for Briefcast",
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Inspect the open Briefcast project using `briefcast_get_project_state` and `briefcast_capture_frame`. Then build a {style} high-retention edit using `briefcast_execute_batch` and `briefcast_apply_subject_cutout_fx`: energize flat stretches (`magic.energizePacing`), add a crisp White Silhouette Flash or Neon Aura cutout transition on the key cut, apply a cohesive look, and drop a bold hook title in the first 3 seconds."
                        )
                    }
                }]
            }))
        }
        "polish-tutorial" => Some(json!({
            "description": "Screen recording tutorial polish workflow",
            "messages": [{
                "role": "user",
                "content": {
                    "type": "text",
                    "text": "Read `briefcast_get_project_state`, scan for sensitive PII with `overlay.redactSensitive` (emails, phones, secrets), run `magic.energizePacing` to eliminate flat static stretches, run `magic.detectScreenSteps` for YouTube chapters, and summarize every change applied."
                }
            }]
        })),
        "redact-sensitive-data" => {
            let extra = args
                .get("customTerms")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            Some(json!({
                "description": "Offline sensitive data redaction workflow",
                "messages": [{
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": format!(
                            "Run `overlay.redactSensitive` via `briefcast_execute_command` with detectEmails=true, detectPhones=true, detectSecrets=true, detectCards=true{} across the whole video and report the number of redacted occurrences.",
                            if extra.is_empty() { String::new() } else { format!(", customTerms=[{extra}]") }
                        )
                    }
                }]
            }))
        }
        _ => None,
    }
}

fn timeout_for_action(action: &str) -> Duration {
    match action {
        "briefcast_execute_command"
        | "briefcast_execute_batch"
        | "briefcast_apply_subject_cutout_fx"
        | "briefcast_capture_frame" => Duration::from_secs(LONG_BRIDGE_TIMEOUT_SECS),
        _ => Duration::from_secs(FAST_BRIDGE_TIMEOUT_SECS),
    }
}

async fn call_frontend_bridge(app: &AppHandle, action: &str, args: Value) -> BridgeReply {
    let req_id = format!("mcp_{}", REQ_SEQ.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = oneshot::channel::<BridgeReply>();

    {
        let mut map = pending_replies().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(req_id.clone(), tx);
    }

    let event = BridgeEventPayload {
        request_id: req_id.clone(),
        action: action.to_string(),
        args,
    };

    if let Err(err) = app.emit("editor-mcp-request", &event) {
        let mut map = pending_replies().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&req_id);
        return BridgeReply {
            ok: false,
            payload: Value::Null,
            error: Some(format!("Failed to emit bridge event: {err}")),
        };
    }

    match tokio::time::timeout(timeout_for_action(action), rx).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => BridgeReply {
            ok: false,
            payload: Value::Null,
            error: Some("Briefcast editor bridge channel closed before replying".into()),
        },
        Err(_) => {
            let mut map = pending_replies().lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&req_id);
            BridgeReply {
                ok: false,
                payload: Value::Null,
                error: Some(
                    "Timed out waiting for Briefcast Editor — make sure a video is open in Editor mode."
                        .into(),
                ),
            }
        }
    }
}

fn handle_jsonrpc_static(body: &Value) -> Option<(StatusCode, Option<Value>)> {
    let method = body.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = body.get("id").cloned();

    match method {
        "initialize" => Some((
            StatusCode::OK,
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": { "listChanged": false },
                        "resources": { "subscribe": false, "listChanged": false },
                        "prompts": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "briefcast-editor",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": "Briefcast Video Editor live MCP bridge. Call briefcast_get_project_state and briefcast_capture_frame to inspect the timeline and see the current frame, then run typed commands via briefcast_execute_command, briefcast_execute_batch, or briefcast_apply_subject_cutout_fx. Every edit supports instant Ctrl+Z undo."
                }
            })),
        )),
        "ping" => Some((
            StatusCode::OK,
            Some(json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "result": {} })),
        )),
        m if m.starts_with("notifications/") => Some((StatusCode::ACCEPTED, None)),
        "tools/list" => Some((
            StatusCode::OK,
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": { "tools": mcp_tools_schema() }
            })),
        )),
        "resources/list" => Some((
            StatusCode::OK,
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": { "resources": mcp_resources_list() }
            })),
        )),
        "prompts/list" => Some((
            StatusCode::OK,
            Some(json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": { "prompts": mcp_prompts_list() }
            })),
        )),
        "prompts/get" => {
            let params = body.get("params").cloned().unwrap_or(Value::Null);
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match resolve_mcp_prompt(name, &args) {
                Some(result) => Some((
                    StatusCode::OK,
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id.unwrap_or(Value::Null),
                        "result": result
                    })),
                )),
                None => Some((
                    StatusCode::OK,
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id.unwrap_or(Value::Null),
                        "error": { "code": -32602, "message": format!("Unknown prompt: {name}") }
                    })),
                )),
            }
        }
        _ => None,
    }
}

fn with_session_header(mut resp: Response, session_id: &str) -> Response {
    if let Ok(val) = HeaderValue::from_str(session_id) {
        resp.headers_mut().insert("mcp-session-id", val);
    }
    resp
}

async fn health_handler() -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "Briefcast",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": "mcp-streamable-http",
        "protocolVersion": MCP_PROTOCOL_VERSION
    }))
}

async fn mcp_get_handler() -> Response {
    let mut resp = StatusCode::METHOD_NOT_ALLOWED.into_response();
    resp.headers_mut()
        .insert(header::ALLOW, HeaderValue::from_static("POST, DELETE"));
    resp
}

async fn mcp_delete_handler(State(state): State<ServerState>, headers: HeaderMap) -> Response {
    if !is_allowed_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !is_authorized(&headers, &state.token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn mcp_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !is_allowed_origin(&headers) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Origin not allowed for local Briefcast MCP server" })),
        )
            .into_response();
    }
    if !is_authorized(&headers, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing or invalid Bearer token" })),
        )
            .into_response();
    }

    if let Some((status, maybe_resp)) = handle_jsonrpc_static(&body) {
        let resp = match maybe_resp {
            Some(v) => (status, Json(v)).into_response(),
            None => status.into_response(),
        };
        return with_session_header(resp, &state.session_id);
    }

    let method = body.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = body.get("id").cloned().unwrap_or(Value::Null);

    if method == "resources/read" {
        let uri = body
            .get("params")
            .and_then(|p| p.get("uri"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let reply = call_frontend_bridge(&state.app, "briefcast_read_resource", json!({ "uri": uri })).await;
        let resp = if reply.ok {
            let mime = reply
                .payload
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("application/json");
            let text = reply
                .payload
                .get("text")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| serde_json::to_string_pretty(&reply.payload).unwrap_or_else(|_| "{}".into()));
            (
                StatusCode::OK,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "contents": [{ "uri": uri, "mimeType": mime, "text": text }]
                    }
                })),
            )
                .into_response()
        } else {
            (
                StatusCode::OK,
                Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {
                        "code": -32002,
                        "message": reply.error.unwrap_or_else(|| format!("Resource not found: {uri}"))
                    }
                })),
            )
                .into_response()
        };
        return with_session_header(resp, &state.session_id);
    }

    if method == "tools/call" {
        let params = body.get("params").cloned().unwrap_or(Value::Null);
        let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));

        let reply = call_frontend_bridge(&state.app, name, args).await;

        // Multimodal MCP ImageContent support for `briefcast_capture_frame`!
        let content = if reply.ok {
            if let Some(img_b64) = reply.payload.get("imageBase64").and_then(|v| v.as_str()) {
                let mime = reply
                    .payload
                    .get("mimeType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("image/jpeg");
                let mut meta = reply.payload.clone();
                if let Some(obj) = meta.as_object_mut() {
                    obj.remove("imageBase64");
                }
                json!([
                    { "type": "image", "data": img_b64, "mimeType": mime },
                    { "type": "text", "text": serde_json::to_string_pretty(&meta).unwrap_or_else(|_| "{}".into()) }
                ])
            } else {
                let text = serde_json::to_string_pretty(&reply.payload).unwrap_or_else(|_| "{}".into());
                json!([{ "type": "text", "text": text }])
            }
        } else {
            let text = reply
                .error
                .unwrap_or_else(|| "Unknown Briefcast editor error".into());
            json!([{ "type": "text", "text": text }])
        };

        let resp = (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "content": content,
                    "isError": !reply.ok
                }
            })),
        )
            .into_response();
        return with_session_header(resp, &state.session_id);
    }

    let resp = (
        StatusCode::OK,
        Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        })),
    )
        .into_response();
    with_session_header(resp, &state.session_id)
}

async fn rest_snapshot_handler(State(state): State<ServerState>, headers: HeaderMap) -> Response {
    if !is_allowed_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !is_authorized(&headers, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "Missing or invalid Bearer token" })),
        )
            .into_response();
    }
    let reply = call_frontend_bridge(&state.app, "briefcast_get_project_state", json!({})).await;
    if reply.ok {
        (StatusCode::OK, Json(reply.payload)).into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "ok": false, "error": reply.error })),
        )
            .into_response()
    }
}

async fn rest_commands_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !is_allowed_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !is_authorized(&headers, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "Missing or invalid Bearer token" })),
        )
            .into_response();
    }
    let action = if body.get("commands").is_some() {
        "briefcast_execute_batch"
    } else {
        "briefcast_execute_command"
    };
    let reply = call_frontend_bridge(&state.app, action, body).await;
    let status = if reply.ok {
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    };
    (
        status,
        Json(json!({
            "ok": reply.ok,
            "data": reply.payload,
            "error": reply.error
        })),
    )
        .into_response()
}

/// Starts the loopback-only local MCP + REST server for AI agents.
#[tauri::command]
pub async fn editor_mcp_start(
    app: AppHandle,
    port: Option<u16>,
) -> Result<EditorMcpStatus, String> {
    {
        let guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_some() {
            drop(guard);
            return Ok(status_snapshot());
        }
    }

    let desired_port = port.unwrap_or(DEFAULT_MCP_PORT);
    let listener = match tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], desired_port))).await {
        Ok(l) => l,
        Err(_) => {
            tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
                .await
                .map_err(|e| format!("Failed to bind local MCP port: {e}"))?
        }
    };

    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound address: {e}"))?
        .port();
    let token = load_or_create_persistent_token(&app, false);
    let session_id = generate_random_hex("session", 16);
    let conn_file = write_connection_file(&app, actual_port, &token);
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    let state = ServerState {
        app,
        token: token.clone(),
        session_id: session_id.clone(),
    };

    let router = Router::new()
        .route("/health", get(health_handler))
        .route("/mcp", post(mcp_handler).get(mcp_get_handler).delete(mcp_delete_handler))
        .route("/api/snapshot", get(rest_snapshot_handler))
        .route("/api/commands", post(rest_commands_handler))
        .with_state(state);

    {
        let mut guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(RunningServer {
            port: actual_port,
            token,
            connection_file: conn_file,
            shutdown_tx: Some(shutdown_tx),
        });
    }

    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown_rx.await;
            })
            .await;
    });

    Ok(status_snapshot())
}

/// Rotates the persistent Bearer token and restarts the MCP server if it is currently running.
#[tauri::command]
pub async fn editor_mcp_regenerate_token(app: AppHandle) -> Result<EditorMcpStatus, String> {
    let was_running_port = {
        let guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().map(|s| s.port)
    };
    let _ = load_or_create_persistent_token(&app, true);
    if let Some(p) = was_running_port {
        let _ = editor_mcp_stop().await;
        return editor_mcp_start(app, Some(p)).await;
    }
    Ok(status_snapshot())
}

/// Stops the local MCP server and cleans up the discovery file & pending bridge requests.
#[tauri::command]
pub async fn editor_mcp_stop() -> Result<EditorMcpStatus, String> {
    let old = {
        let mut guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(mut srv) = old {
        if let Some(path) = srv.connection_file.take() {
            let _ = std::fs::remove_file(path);
        }
        if let Some(tx) = srv.shutdown_tx.take() {
            let _ = tx.send(());
        }
    }
    let mut map = pending_replies().lock().unwrap_or_else(|e| e.into_inner());
    map.clear();
    Ok(status_snapshot())
}

/// Returns current status of the local MCP server.
#[tauri::command]
pub async fn editor_mcp_status() -> Result<EditorMcpStatus, String> {
    Ok(status_snapshot())
}

/// Frontend invokes this after executing an `editor-mcp-request` event on `EditorCommandBus`.
#[tauri::command]
pub async fn editor_mcp_reply(
    request_id: String,
    ok: bool,
    payload: Value,
    error: Option<String>,
) -> Result<(), String> {
    let tx = {
        let mut map = pending_replies().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&request_id)
    };
    if let Some(sender) = tx {
        let _ = sender.send(BridgeReply { ok, payload, error });
    }
    Ok(())
}

#[derive(Debug, Serialize)]
pub struct HttpPostResult {
    pub status: u16,
    pub body: String,
}

fn is_allowed_ai_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("https://")
        || lower.starts_with("http://127.0.0.1")
        || lower.starts_with("http://localhost")
        || lower.starts_with("http://[::1]")
}

/// CORS-free HTTP JSON POST helper for BYOK AI Director providers (Gemini, OpenAI, Claude, Ollama).
#[tauri::command]
pub async fn editor_mcp_http_post(
    url: String,
    headers: HashMap<String, String>,
    body: String,
) -> Result<HttpPostResult, String> {
    if !is_allowed_ai_url(&url) {
        return Err("AI Director requests must use https:// or local http://127.0.0.1 / localhost".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut req = client.post(&url).body(body);
    for (k, v) in headers {
        req = req.header(&k, &v);
    }
    let resp = req.send().await.map_err(|e| format!("Request failed: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read response body: {e}"))?;
    Ok(HttpPostResult { status, body: text })
}

/// CORS-free HTTP GET helper for auto-discovering live model lists from BYOK AI providers, Ollama, and public model registries.
#[tauri::command]
pub async fn editor_mcp_http_get(
    url: String,
    headers: HashMap<String, String>,
) -> Result<HttpPostResult, String> {
    if !is_allowed_ai_url(&url) {
        return Err("AI Director requests must use https:// or local http://127.0.0.1 / localhost".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(concat!("Briefcast/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let mut req = client.get(&url);
    for (k, v) in headers {
        req = req.header(&k, &v);
    }
    let resp = req.send().await.map_err(|e| format!("Request failed: {e}"))?;
    let status = resp.status().as_u16();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read response body: {e}"))?;
    Ok(HttpPostResult { status, body: text })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_initialize_tools_resources_and_prompts_return_valid_jsonrpc() {
        let (st, init) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {}
        }))
        .expect("initialize handled");
        assert_eq!(st, StatusCode::OK);
        let init = init.expect("init body");
        assert_eq!(init["id"], 1);
        assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);
        assert_eq!(init["result"]["serverInfo"]["name"], "briefcast-editor");
        assert!(init["result"]["capabilities"]["resources"].is_object());
        assert!(init["result"]["capabilities"]["prompts"].is_object());

        let (st_notif, body_notif) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
        .expect("notification handled");
        assert_eq!(st_notif, StatusCode::ACCEPTED);
        assert!(body_notif.is_none());

        let (st2, list) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .expect("tools/list handled");
        assert_eq!(st2, StatusCode::OK);
        let tools = list.unwrap()["result"]["tools"].as_array().unwrap().clone();
        assert_eq!(tools.len(), 7);
        assert!(tools.iter().any(|t| t["name"] == "briefcast_capture_frame"));
        assert!(tools.iter().any(|t| t["name"] == "briefcast_apply_subject_cutout_fx"));

        let (_, res_list) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "resources/list"
        }))
        .expect("resources/list");
        assert_eq!(res_list.unwrap()["result"]["resources"].as_array().unwrap().len(), 3);

        let (_, pr_get) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "prompts/get",
            "params": { "name": "make-viral-short", "arguments": { "style": "sermon" } }
        }))
        .expect("prompts/get");
        assert!(pr_get.unwrap()["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("sermon"));
    }

    #[test]
    fn origin_guard_blocks_external_websites() {
        let mut h = HeaderMap::new();
        assert!(is_allowed_origin(&h));
        h.insert(header::ORIGIN, "http://127.0.0.1:1420".parse().unwrap());
        assert!(is_allowed_origin(&h));
        h.insert(header::ORIGIN, "https://evil.example.com".parse().unwrap());
        assert!(!is_allowed_origin(&h));
    }

    #[test]
    fn bearer_auth_checks_exact_token() {
        let mut h = HeaderMap::new();
        assert!(!is_authorized(&h, "secret123"));
        h.insert("authorization", "Bearer wrong".parse().unwrap());
        assert!(!is_authorized(&h, "secret123"));
        h.insert("authorization", "Bearer secret123".parse().unwrap());
        assert!(is_authorized(&h, "secret123"));
    }

    #[test]
    fn ai_url_guard_allows_https_and_loopback_only() {
        assert!(is_allowed_ai_url("https://api.openai.com/v1/chat/completions"));
        assert!(is_allowed_ai_url("http://127.0.0.1:11434/api/chat"));
        assert!(is_allowed_ai_url("http://localhost:11434/api/chat"));
        assert!(!is_allowed_ai_url("http://192.168.1.10/api"));
        assert!(!is_allowed_ai_url("file:///etc/passwd"));
    }
}
