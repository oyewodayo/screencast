// services/editor_mcp.rs
//
// Phase B — Loopback-only Local MCP (JSON-RPC 2.0 Streamable HTTP) + REST Agent Bridge
// for Briefcast's Video Editor.
//
// Security model:
//   - Opt-in (off by default until started by the user in the Editor's AI & Bus tab).
//   - Binds strictly to 127.0.0.1 (never exposed to LAN/WAN).
//   - Every MCP / API call requires a per-session random Bearer token (`Authorization: Bearer <token>`).
//   - Commands are bridged via Tauri events to the live frontend `EditorProvider`, where
//     `aiCommandValidator` validates every command before `EditorCommandBus` executes it
//     with full Ctrl+Z Undo support.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

const DEFAULT_MCP_PORT: u16 = 47821;
const FRONTEND_BRIDGE_TIMEOUT_SECS: u64 = 15;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorMcpStatus {
    pub running: bool,
    pub url: Option<String>,
    pub mcp_endpoint: Option<String>,
    pub port: Option<u16>,
    pub token: Option<String>,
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
    shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Clone)]
struct ServerState {
    app: AppHandle,
    token: String,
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

fn generate_session_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = REQ_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let mut hasher = Sha256::new();
    hasher.update(format!("briefcast-mcp:{nanos}:{pid}:{seq}"));
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(32);
    for b in &digest[..16] {
        hex.push_str(&format!("{:02x}", b));
    }
    hex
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
        },
        None => EditorMcpStatus {
            running: false,
            url: None,
            mcp_endpoint: None,
            port: None,
            token: None,
        },
    }
}

fn is_authorized(headers: &HeaderMap, expected_token: &str) -> bool {
    let Some(raw) = headers.get("authorization").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let provided = raw.strip_prefix("Bearer ").unwrap_or(raw).trim();
    // Constant-time-ish length + byte XOR comparison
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
            "description": "Read the live JSON snapshot (clips, timings, overlays, captions/transcript snippet, chapters, selection, playhead) of the video currently open in Briefcast Editor.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "briefcast_execute_command",
            "description": "Execute a single typed EditorCommand live on the open Briefcast timeline (full Ctrl+Z undo support).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "object",
                        "description": "Typed EditorCommand object (e.g. { \"type\": \"overlay.addText\", \"text\": \"Hello\", \"startTime\": 1, \"endTime\": 5 })"
                    }
                },
                "required": ["command"]
            }
        },
        {
            "name": "briefcast_execute_batch",
            "description": "Execute an ordered array of EditorCommand objects live on the open Briefcast timeline.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "commands": {
                        "type": "array",
                        "items": { "type": "object" },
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
            "description": "List all EditorCommand types currently registered in the open Briefcast editor session.",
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

    match tokio::time::timeout(Duration::from_secs(FRONTEND_BRIDGE_TIMEOUT_SECS), rx).await {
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

fn handle_jsonrpc_static(body: &Value) -> Option<(StatusCode, Value)> {
    let method = body.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = body.get("id").cloned();

    match method {
        "initialize" => Some((
            StatusCode::OK,
            json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": "briefcast-editor",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
        )),
        "notifications/initialized" | "ping" => {
            if method == "ping" {
                Some((
                    StatusCode::OK,
                    json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "result": {} }),
                ))
            } else {
                Some((StatusCode::ACCEPTED, json!({})))
            }
        }
        "tools/list" => Some((
            StatusCode::OK,
            json!({
                "jsonrpc": "2.0",
                "id": id.unwrap_or(Value::Null),
                "result": {
                    "tools": mcp_tools_schema()
                }
            }),
        )),
        _ => None,
    }
}

async fn health_handler() -> Json<Value> {
    Json(json!({
        "ok": true,
        "app": "Briefcast",
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": "mcp-streamable-http"
    }))
}

async fn mcp_handler(
    State(state): State<ServerState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !is_authorized(&headers, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Missing or invalid Bearer token" })),
        )
            .into_response();
    }

    if let Some((status, resp)) = handle_jsonrpc_static(&body) {
        return (status, Json(resp)).into_response();
    }

    let method = body.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let id = body.get("id").cloned().unwrap_or(Value::Null);

    if method == "tools/call" {
        let params = body.get("params").cloned().unwrap_or(Value::Null);
        let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let args = params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({}));

        let reply = call_frontend_bridge(&state.app, name, args).await;
        let text = if reply.ok {
            serde_json::to_string_pretty(&reply.payload).unwrap_or_else(|_| "{}".into())
        } else {
            reply
                .error
                .unwrap_or_else(|| "Unknown Briefcast editor error".into())
        };

        return (
            StatusCode::OK,
            Json(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "content": [{ "type": "text", "text": text }],
                    "isError": !reply.ok
                }
            })),
        )
            .into_response();
    }

    (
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
        .into_response()
}

async fn rest_snapshot_handler(State(state): State<ServerState>, headers: HeaderMap) -> Response {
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
            // Fall back to an OS-assigned loopback port if the preferred port is occupied.
            tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
                .await
                .map_err(|e| format!("Failed to bind local MCP port: {e}"))?
        }
    };

    let actual_port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read bound address: {e}"))?
        .port();
    let token = generate_session_token();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    let state = ServerState {
        app,
        token: token.clone(),
    };

    let router = Router::new()
        .route("/health", get(health_handler))
        .route("/mcp", post(mcp_handler))
        .route("/api/snapshot", get(rest_snapshot_handler))
        .route("/api/commands", post(rest_commands_handler))
        .with_state(state);

    {
        let mut guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(RunningServer {
            port: actual_port,
            token,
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

/// Stops the local MCP server and cancels any pending bridge requests.
#[tauri::command]
pub async fn editor_mcp_stop() -> Result<EditorMcpStatus, String> {
    let old = {
        let mut guard = server_slot().lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    if let Some(mut srv) = old {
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
        .timeout(Duration::from_secs(30))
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
    fn mcp_initialize_and_tools_list_return_valid_jsonrpc() {
        let (st, init) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {}
        }))
        .expect("initialize handled");
        assert_eq!(st, StatusCode::OK);
        assert_eq!(init["id"], 1);
        assert_eq!(init["result"]["serverInfo"]["name"], "briefcast-editor");

        let (st2, list) = handle_jsonrpc_static(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list"
        }))
        .expect("tools/list handled");
        assert_eq!(st2, StatusCode::OK);
        let tools = list["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 5);
        assert!(tools.iter().any(|t| t["name"] == "briefcast_execute_batch"));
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
