//! Tauri async IPC bridge for `briefcast-engine`.
//!
//! All commands obey `services/responsiveness.rs`: declared `async fn`, offloading engine lock
//! acquisition and WAL/project disk I/O to `responsiveness::blocking(...)` so the UI thread and
//! async runtime stay completely responsive.

use briefcast_engine::commands::{DispatchResult, EngineCommand};
use briefcast_engine::media::{FrameCacheStats, PlaybackResolution, ProxyQuality, ProxyState};
use briefcast_engine::playback::{FramePlaybackPlan, PlaybackState, ShuttleAction};
use briefcast_engine::schema::legacy_v1::LegacyVideoEditState;
use briefcast_engine::schema::ProjectV2;
use briefcast_engine::time::{FrameRate, RationalTime};
use briefcast_engine::{EngineManager, EngineSessionSummary};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

#[derive(Default)]
pub struct EngineState {
    pub manager: Arc<EngineManager>,
}

fn default_v2_path_for(video_or_project_path: &str) -> PathBuf {
    let mut name = std::ffi::OsString::from(video_or_project_path);
    name.push(".v2.json");
    PathBuf::from(name)
}

#[tauri::command]
pub async fn engine_open_project(
    state: State<'_, EngineState>,
    name: String,
    fps_num: Option<u32>,
    fps_den: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    project_file: Option<String>,
) -> Result<EngineSessionSummary, String> {
    let mgr = Arc::clone(&state.manager);
    let fps = FrameRate::new(fps_num.unwrap_or(30), fps_den.unwrap_or(1));
    let res = (width.unwrap_or(1920), height.unwrap_or(1080));
    let path = project_file.map(PathBuf::from);
    crate::services::responsiveness::blocking(move || mgr.open_empty(name, fps, res, path)).await?
}

#[tauri::command]
pub async fn engine_open_from_v1(
    state: State<'_, EngineState>,
    v1_json: String,
    project_name: String,
    fps_num: Option<u32>,
    fps_den: Option<u32>,
    width: Option<u32>,
    height: Option<u32>,
    source_path: Option<String>,
    persist_v2: Option<bool>,
) -> Result<EngineSessionSummary, String> {
    let mgr = Arc::clone(&state.manager);
    let fps = FrameRate::new(fps_num.unwrap_or(30), fps_den.unwrap_or(1));
    let res = (width.unwrap_or(1920), height.unwrap_or(1080));
    let v2_path = if persist_v2.unwrap_or(false) {
        source_path.as_deref().map(default_v2_path_for)
    } else {
        None
    };
    crate::services::responsiveness::blocking(move || {
        mgr.open_from_v1_json(&v1_json, project_name, fps, res, v2_path)
    })
    .await?
}

#[tauri::command]
pub async fn engine_close_session(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<(), String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.close_session(&session_id)).await?
}

#[tauri::command]
pub async fn engine_dispatch(
    state: State<'_, EngineState>,
    session_id: String,
    command: EngineCommand,
    merge_key: Option<String>,
) -> Result<DispatchResult, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        mgr.dispatch(&session_id, command, merge_key)
    })
    .await?
}

#[tauri::command]
pub async fn engine_dispatch_batch(
    state: State<'_, EngineState>,
    session_id: String,
    commands: Vec<EngineCommand>,
) -> Result<Vec<DispatchResult>, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.dispatch_batch(&session_id, commands))
        .await?
}

#[tauri::command]
pub async fn engine_get_project(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<ProjectV2, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.get_project(&session_id)).await?
}

#[tauri::command]
pub async fn engine_get_summary(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<EngineSessionSummary, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.get_summary(&session_id)).await?
}

#[tauri::command]
pub async fn engine_export_v1(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<LegacyVideoEditState, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.export_legacy_v1(&session_id)).await?
}

#[tauri::command]
pub async fn engine_compact_session(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<(), String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.compact_session(&session_id)).await?
}

#[tauri::command]
pub async fn engine_format_smpte(
    ticks: i64,
    fps_num: u32,
    fps_den: u32,
    drop_frame: Option<bool>,
) -> Result<String, String> {
    let fps = FrameRate::new(fps_num, fps_den);
    let t = RationalTime::from_ticks(ticks);
    Ok(t.to_smpte(fps, drop_frame.unwrap_or(false)))
}

#[tauri::command]
pub async fn engine_playback_shuttle(
    state: State<'_, EngineState>,
    session_id: String,
    action: ShuttleAction,
) -> Result<PlaybackState, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.playback_shuttle(&session_id, action))
        .await?
}

#[tauri::command]
pub async fn engine_playback_plan(
    state: State<'_, EngineState>,
    session_id: String,
    lookahead_frames: Option<usize>,
) -> Result<FramePlaybackPlan, String> {
    let mgr = Arc::clone(&state.manager);
    let n = lookahead_frames.unwrap_or(12);
    crate::services::responsiveness::blocking(move || mgr.playback_plan(&session_id, n)).await?
}

#[tauri::command]
pub async fn engine_set_playback_preferences(
    state: State<'_, EngineState>,
    prefer_proxies: bool,
    resolution: PlaybackResolution,
) -> Result<(), String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        mgr.set_playback_preferences(prefer_proxies, resolution);
    })
    .await
}

#[tauri::command]
pub async fn engine_register_proxy(
    state: State<'_, EngineState>,
    source_path: String,
    proxy_path: String,
    quality: Option<ProxyQuality>,
) -> Result<(), String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        mgr.set_proxy_state(
            &source_path,
            ProxyState::Ready {
                quality: quality.unwrap_or_default(),
                proxy_path,
            },
        );
    })
    .await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCacheStatus {
    pub frame_cache: FrameCacheStats,
    pub render_cache_segments: usize,
    pub ready_proxies: usize,
}

#[tauri::command]
pub async fn engine_cache_status(
    state: State<'_, EngineState>,
) -> Result<EngineCacheStatus, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        let (frame_cache, render_cache_segments, ready_proxies) = mgr.cache_stats();
        EngineCacheStatus {
            frame_cache,
            render_cache_segments,
            ready_proxies,
        }
    })
    .await
}
