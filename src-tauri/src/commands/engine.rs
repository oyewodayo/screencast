//! Tauri async IPC bridge for `briefcast-engine`.
//!
//! All commands obey `services/responsiveness.rs`: declared `async fn`, offloading engine lock
//! acquisition and WAL/project disk I/O to `responsiveness::blocking(...)` so the UI thread and
//! async runtime stay completely responsive.

use base64::Engine as _;
use briefcast_engine::audio::{
    AudioTransportCommand, DiscoveredAudioPlugin, FairlightBus, LoadedAudioClipInfo,
    NativeAudioStatus,
};
use briefcast_engine::color::cst::PrimaryGrade;
use briefcast_engine::color::nodes::{ColorNodeGraph, FrameColorStats};
use briefcast_engine::commands::{wal_path_for, DispatchResult, EngineCommand};
use briefcast_engine::interchange::{DeliverCodecProfile, InterchangeFormat, ProjectArchivePlan};
use briefcast_engine::media::{
    DecodedFrameMeta, FrameCacheKey, FrameCacheStats, PlaybackResolution, ProxyQuality, ProxyState,
};
use briefcast_engine::playback::{FramePlaybackPlan, PlaybackState, ShuttleAction};
use briefcast_engine::render::dag::{RenderGraph, RenderTargetKind};
use briefcast_engine::render::gpu_compositor::{
    GpuAdapterInfo, GpuParityReport, GpuScopesResult,
};
use crate::commands::conversion::gpu_export::{
    export_clip_via_gpu_pipeline, export_timeline_via_gpu_pipeline, GpuExportClipRequest,
    GpuExportClipResult, GpuExportTimelineRequest,
};
use briefcast_engine::render::shaders::ShaderModuleInfo;
use briefcast_engine::render::viewport::{ViewportRect, ViewportState};
use briefcast_engine::render::vram_pool::VramPoolStats;
use briefcast_engine::schema::legacy_v1::LegacyVideoEditState;
use briefcast_engine::schema::{ColorSpace, ProjectV2};
use briefcast_engine::time::{FrameRate, RationalTime};
use briefcast_engine::vfx::graph::{CompiledVfxPlan, VfxNodeGraph};
use briefcast_engine::vfx::planar::Homography3x3;
use briefcast_engine::vfx::vision::{FootageMoment, FootageSearchHit, MagicMaskPlan, MagicMaskRequest};
use briefcast_engine::{DispatchProjectionResult, EngineManager, EngineSessionSummary};
use crate::services::native_playback::{
    export_native_timeline_via_gpu, upload_inline_png_to_vram, NativePlaybackControl,
    NativePlaybackLoadRequest, NativePlaybackState, NativePlaybackStatus,
    NativeTimelineExportRequest,
};
use crate::services::native_viewport::{
    self, NativeViewportState, NativeViewportStatus,
};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[derive(Default)]
pub struct EngineState {
    pub manager: Arc<EngineManager>,
}

fn default_v2_path_for(video_or_project_path: &str) -> PathBuf {
    let mut name = std::ffi::OsString::from(video_or_project_path);
    name.push(".v2.json");
    PathBuf::from(name)
}

/// Lifts Windows/OS hidden flags before mutating a session's `.v2.json` or `.v2.json.wal`
/// sidecars, and re-applies the hidden attribute once the closure returns so companion files
/// stay invisible in Explorer/Finder while remaining writable on Windows.
fn with_session_sidecars_writable<T>(
    mgr: &EngineManager,
    session_id: &str,
    f: impl FnOnce() -> T,
) -> T {
    let paths = mgr.session_paths(session_id);
    if let Some((ref proj, ref wal)) = paths {
        if let Some(p) = proj {
            crate::services::sidecars::set_hidden(p, false);
        }
        if let Some(w) = wal {
            crate::services::sidecars::set_hidden(w, false);
        }
    }
    let out = f();
    if let Some((ref proj, ref wal)) = paths {
        if let Some(p) = proj {
            if p.exists() {
                crate::services::sidecars::set_hidden(p, true);
            }
        }
        if let Some(w) = wal {
            if w.exists() {
                crate::services::sidecars::set_hidden(w, true);
            }
        }
    }
    out
}

fn decode_single_frame_jpeg(
    ffmpeg_path: &std::path::Path,
    media_path: &str,
    time_seconds: f64,
    resolution: PlaybackResolution,
) -> Result<(Vec<u8>, u32, u32), String> {
    let target_w: u32 = match resolution {
        PlaybackResolution::Full => 1280,
        PlaybackResolution::Half => 640,
        PlaybackResolution::Quarter => 320,
    };
    let target_h: u32 = match resolution {
        PlaybackResolution::Full => 720,
        PlaybackResolution::Half => 360,
        PlaybackResolution::Quarter => 180,
    };
    let seek = time_seconds.max(0.0);
    let scale_filter = format!("scale='min({},iw)':-2", target_w);
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        &format!("{:.4}", seek),
        "-i",
        media_path,
        "-frames:v",
        "1",
        "-vf",
        &scale_filter,
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-q:v",
        "5",
        "pipe:1",
    ]);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to spawn ffmpeg frame decoder: {}", e))?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let msg = stderr
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .last()
            .unwrap_or("ffmpeg returned no frame bytes");
        return Err(format!("Frame decode failed: {}", msg));
    }
    Ok((output.stdout, target_w, target_h))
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
        if let Some(ref p) = v2_path {
            crate::services::sidecars::set_hidden(p, false);
            let wal = wal_path_for(p);
            crate::services::sidecars::set_hidden(&wal, false);
        }
        let res = mgr.open_from_v1_json(&v1_json, project_name, fps, res, v2_path.clone());
        if let Some(ref p) = v2_path {
            if p.exists() {
                crate::services::sidecars::set_hidden(p, true);
            }
            let wal = wal_path_for(p);
            if wal.exists() {
                crate::services::sidecars::set_hidden(&wal, true);
            }
        }
        res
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
        with_session_sidecars_writable(&mgr, &session_id, || {
            mgr.dispatch(&session_id, command, merge_key)
        })
    })
    .await?
}

#[tauri::command]
pub async fn engine_dispatch_and_project(
    state: State<'_, EngineState>,
    session_id: String,
    command: EngineCommand,
    merge_key: Option<String>,
) -> Result<DispatchProjectionResult, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        with_session_sidecars_writable(&mgr, &session_id, || {
            mgr.dispatch_and_project(&session_id, command, merge_key)
        })
    })
    .await?
}

#[tauri::command]
pub async fn engine_sync_v1(
    state: State<'_, EngineState>,
    session_id: String,
    v1_json: String,
    merge_key: Option<String>,
) -> Result<DispatchResult, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        with_session_sidecars_writable(&mgr, &session_id, || {
            mgr.sync_from_v1_json(&session_id, &v1_json, merge_key)
        })
    })
    .await?
}

#[tauri::command]
pub async fn engine_discard_wal(
    state: State<'_, EngineState>,
    session_id: String,
) -> Result<(), String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        with_session_sidecars_writable(&mgr, &session_id, || mgr.discard_wal(&session_id))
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
    crate::services::responsiveness::blocking(move || {
        with_session_sidecars_writable(&mgr, &session_id, || {
            mgr.dispatch_batch(&session_id, commands)
        })
    })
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
    crate::services::responsiveness::blocking(move || {
        with_session_sidecars_writable(&mgr, &session_id, || mgr.compact_session(&session_id))
    })
    .await?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedFrameResponse {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub frame_index: i64,
    pub from_cache: bool,
    pub is_proxy: bool,
    pub byte_size: usize,
    pub cache_stats: FrameCacheStats,
}

#[tauri::command]
pub async fn engine_decode_frame(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    fps_num: Option<u32>,
    fps_den: Option<u32>,
    resolution: Option<PlaybackResolution>,
) -> Result<DecodedFrameResponse, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    let fps = FrameRate::new(fps_num.unwrap_or(30), fps_den.unwrap_or(1));
    crate::services::responsiveness::blocking(move || {
        let res = resolution.unwrap_or_else(|| mgr.playback_resolution());
        let resolved_path = mgr.resolve_playback_source(&source_path);
        let is_proxy = resolved_path != source_path;
        let pts = RationalTime::from_seconds(time_seconds.max(0.0)).quantize_to_frame(fps);
        let frame_index = pts.to_frames_round(fps);
        let cache_key = FrameCacheKey {
            asset_key: resolved_path.clone(),
            frame_index,
            resolution: res,
        };

        if let Some(hit) = mgr.get_cached_frame(&cache_key) {
            if !hit.payload.is_empty() {
                let b64 = base64::engine::general_purpose::STANDARD.encode(&hit.payload);
                let (cache_stats, _, _) = mgr.cache_stats();
                return Ok(DecodedFrameResponse {
                    data_url: format!("data:image/jpeg;base64,{}", b64),
                    width: hit.meta.width,
                    height: hit.meta.height,
                    frame_index,
                    from_cache: true,
                    is_proxy: hit.meta.is_proxy,
                    byte_size: hit.payload.len(),
                    cache_stats,
                });
            }
        }

        let (bytes, width, height) =
            decode_single_frame_jpeg(&ffmpeg_path, &resolved_path, pts.to_seconds(), res)?;
        let byte_size = bytes.len();
        let meta = DecodedFrameMeta {
            asset_key: resolved_path,
            frame_index,
            pts,
            width,
            height,
            resolution: res,
            byte_size,
            is_proxy,
        };
        mgr.put_cached_frame(meta, bytes.clone());
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let (cache_stats, _, _) = mgr.cache_stats();
        Ok(DecodedFrameResponse {
            data_url: format!("data:image/jpeg;base64,{}", b64),
            width,
            height,
            frame_index,
            from_cache: false,
            is_proxy,
            byte_size,
            cache_stats,
        })
    })
    .await?
}

#[tauri::command]
pub async fn engine_prefetch_frames(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    session_id: String,
    lookahead_frames: Option<usize>,
) -> Result<FrameCacheStats, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    let max_lookahead = lookahead_frames.unwrap_or(6).clamp(1, 16);
    crate::services::responsiveness::blocking(move || {
        let plan = mgr.playback_plan(&session_id, max_lookahead)?;
        let summary = mgr.get_summary(&session_id)?;
        let res = mgr.playback_resolution();
        let fps = summary.frame_rate;

        // Warm the top active video layer's frames along the scheduled lookahead timestamps.
        if let Some(layer) = plan.active_video_layers.first() {
            if let Some(ref src) = layer.source_path {
                let resolved = mgr.resolve_playback_source(src);
                let is_proxy = resolved != *src;
                let base_src_sec = RationalTime::from_ticks(layer.source_time_ticks).to_seconds();
                let base_tl_sec = RationalTime::from_ticks(plan.timeline_ticks).to_seconds();

                for &tick in plan.prefetch_ticks.iter().take(max_lookahead) {
                    let delta_sec = RationalTime::from_ticks(tick).to_seconds() - base_tl_sec;
                    let sample_sec = (base_src_sec + delta_sec).max(0.0);
                    let pts = RationalTime::from_seconds(sample_sec).quantize_to_frame(fps);
                    let frame_index = pts.to_frames_round(fps);
                    let key = FrameCacheKey {
                        asset_key: resolved.clone(),
                        frame_index,
                        resolution: res,
                    };
                    if mgr.get_cached_frame(&key).is_some() {
                        continue;
                    }
                    if let Ok((bytes, width, height)) =
                        decode_single_frame_jpeg(&ffmpeg_path, &resolved, pts.to_seconds(), res)
                    {
                        let byte_size = bytes.len();
                        mgr.put_cached_frame(
                            DecodedFrameMeta {
                                asset_key: resolved.clone(),
                                frame_index,
                                pts,
                                width,
                                height,
                                resolution: res,
                                byte_size,
                                is_proxy,
                            },
                            bytes,
                        );
                    }
                }
            }
        }
        let (stats, _, _) = mgr.cache_stats();
        Ok(stats)
    })
    .await?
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

#[tauri::command]
pub async fn engine_compile_render_graph(
    state: State<'_, EngineState>,
    session_id: String,
    at_ticks: i64,
    resolution: Option<PlaybackResolution>,
    target: Option<RenderTargetKind>,
    enable_scopes: Option<bool>,
) -> Result<RenderGraph, String> {
    let mgr = Arc::clone(&state.manager);
    let res = resolution.unwrap_or_default();
    let tgt = target.unwrap_or(RenderTargetKind::ViewportSurface);
    let scopes = enable_scopes.unwrap_or(false);
    crate::services::responsiveness::blocking(move || {
        mgr.compile_frame_graph(&session_id, at_ticks, res, tgt, scopes)
    })
    .await?
}

#[tauri::command]
pub async fn engine_bake_cst_lut(
    state: State<'_, EngineState>,
    input: ColorSpace,
    output: ColorSpace,
    grade: Option<PrimaryGrade>,
    tonemap_hdr_to_sdr: Option<bool>,
    size: Option<usize>,
) -> Result<String, String> {
    let mgr = Arc::clone(&state.manager);
    let tonemap = tonemap_hdr_to_sdr.unwrap_or(true);
    let lut_size = size.unwrap_or(33);
    crate::services::responsiveness::blocking(move || {
        mgr.bake_cst_lut(input, output, grade, tonemap, lut_size)
    })
    .await
}

#[tauri::command]
pub async fn engine_viewport_set_rect(
    state: State<'_, EngineState>,
    rect: ViewportRect,
) -> Result<ViewportState, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.viewport_set_rect(rect)).await
}

#[tauri::command]
pub async fn engine_viewport_detach(
    state: State<'_, EngineState>,
) -> Result<ViewportState, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.viewport_detach()).await
}

#[tauri::command]
pub async fn engine_viewport_state(
    state: State<'_, EngineState>,
) -> Result<ViewportState, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.viewport_state()).await
}

#[tauri::command]
pub async fn engine_vram_stats(state: State<'_, EngineState>) -> Result<VramPoolStats, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.vram_stats()).await
}

#[tauri::command]
pub async fn engine_shader_modules(
    state: State<'_, EngineState>,
) -> Result<Vec<ShaderModuleInfo>, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.shader_modules()).await
}

#[tauri::command]
pub async fn engine_gpu_info(
    state: State<'_, EngineState>,
) -> Result<GpuAdapterInfo, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.gpu_info()).await
}

#[tauri::command]
pub async fn engine_gpu_purge_vram(
    state: State<'_, EngineState>,
) -> Result<usize, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.gpu_purge_vram()).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuRenderedFrameResponse {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub backend: String,
    pub gpu_time_ms: f64,
    pub used_hardware_gpu: bool,
    pub from_cache: bool,
    pub is_proxy: bool,
}

#[tauri::command]
pub async fn engine_gpu_render_frame(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    input_space: Option<ColorSpace>,
    output_space: Option<ColorSpace>,
    grade: Option<PrimaryGrade>,
    tonemap_hdr_to_sdr: Option<bool>,
    resolution: Option<PlaybackResolution>,
) -> Result<GpuRenderedFrameResponse, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        let res = resolution.unwrap_or_else(|| mgr.playback_resolution());
        let resolved = mgr.resolve_playback_source(&source_path);
        let is_proxy = resolved != source_path;
        let fps = FrameRate::FPS_30;
        let pts = RationalTime::from_seconds(time_seconds.max(0.0)).quantize_to_frame(fps);
        let frame_index = pts.to_frames_round(fps);
        let key = FrameCacheKey {
            asset_key: resolved.clone(),
            frame_index,
            resolution: res,
        };

        let (jpeg_bytes, from_cache) = if let Some(hit) = mgr.get_cached_frame(&key) {
            if !hit.payload.is_empty() {
                (hit.payload, true)
            } else {
                let (bytes, w, h) =
                    decode_single_frame_jpeg(&ffmpeg_path, &resolved, pts.to_seconds(), res)?;
                mgr.put_cached_frame(
                    DecodedFrameMeta {
                        asset_key: resolved.clone(),
                        frame_index,
                        pts,
                        width: w,
                        height: h,
                        resolution: res,
                        byte_size: bytes.len(),
                        is_proxy,
                    },
                    bytes.clone(),
                );
                (bytes, false)
            }
        } else {
            let (bytes, w, h) =
                decode_single_frame_jpeg(&ffmpeg_path, &resolved, pts.to_seconds(), res)?;
            mgr.put_cached_frame(
                DecodedFrameMeta {
                    asset_key: resolved.clone(),
                    frame_index,
                    pts,
                    width: w,
                    height: h,
                    resolution: res,
                    byte_size: bytes.len(),
                    is_proxy,
                },
                bytes.clone(),
            );
            (bytes, false)
        };

        let img = image::load_from_memory(&jpeg_bytes)
            .map_err(|e| format!("Failed to decode frame for GPU pass: {}", e))?
            .to_rgba8();
        let (w, h) = img.dimensions();
        let graded = mgr.gpu_grade_frame(
            img.as_raw(),
            w,
            h,
            input_space.unwrap_or(ColorSpace::Rec709),
            output_space.unwrap_or(ColorSpace::Rec709),
            &grade.unwrap_or_default(),
            tonemap_hdr_to_sdr.unwrap_or(false),
            0.0,
        )?;

        let out_img = image::RgbaImage::from_raw(graded.width, graded.height, graded.rgba)
            .ok_or_else(|| "GPU output buffer dimensions invalid".to_string())?;
        let rgb = image::DynamicImage::ImageRgba8(out_img).to_rgb8();
        let mut encoded = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut encoded);
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut cursor, image::ImageFormat::Jpeg)
            .map_err(|e| format!("Failed to encode GPU frame JPEG: {}", e))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&encoded);

        Ok(GpuRenderedFrameResponse {
            data_url: format!("data:image/jpeg;base64,{}", b64),
            width: graded.width,
            height: graded.height,
            backend: graded.backend,
            gpu_time_ms: graded.gpu_time_ms,
            used_hardware_gpu: graded.used_hardware_gpu,
            from_cache,
            is_proxy,
        })
    })
    .await?
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuPreviewWithScopesResponse {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub backend: String,
    pub gpu_time_ms: f64,
    pub used_hardware_gpu: bool,
    pub from_cache: bool,
    pub is_proxy: bool,
    pub scopes: GpuScopesResult,
}

fn load_or_decode_cached_rgba(
    mgr: &EngineManager,
    ffmpeg_path: &std::path::Path,
    source_path: &str,
    time_seconds: f64,
    res: PlaybackResolution,
) -> Result<(Vec<u8>, u32, u32, bool, bool), String> {
    let resolved = mgr.resolve_playback_source(source_path);
    let is_proxy = resolved != source_path;
    let fps = FrameRate::FPS_30;
    let pts = RationalTime::from_seconds(time_seconds.max(0.0)).quantize_to_frame(fps);
    let frame_index = pts.to_frames_round(fps);
    let key = FrameCacheKey {
        asset_key: resolved.clone(),
        frame_index,
        resolution: res,
    };

    let (jpeg_bytes, from_cache) = if let Some(hit) = mgr.get_cached_frame(&key) {
        if !hit.payload.is_empty() {
            (hit.payload, true)
        } else {
            let (bytes, w, h) =
                decode_single_frame_jpeg(ffmpeg_path, &resolved, pts.to_seconds(), res)?;
            mgr.put_cached_frame(
                DecodedFrameMeta {
                    asset_key: resolved.clone(),
                    frame_index,
                    pts,
                    width: w,
                    height: h,
                    resolution: res,
                    byte_size: bytes.len(),
                    is_proxy,
                },
                bytes.clone(),
            );
            (bytes, false)
        }
    } else {
        let (bytes, w, h) =
            decode_single_frame_jpeg(ffmpeg_path, &resolved, pts.to_seconds(), res)?;
        mgr.put_cached_frame(
            DecodedFrameMeta {
                asset_key: resolved.clone(),
                frame_index,
                pts,
                width: w,
                height: h,
                resolution: res,
                byte_size: bytes.len(),
                is_proxy,
            },
            bytes.clone(),
        );
        (bytes, false)
    };

    let img = image::load_from_memory(&jpeg_bytes)
        .map_err(|e| format!("Failed to decode cached frame for GPU pass: {}", e))?
        .to_rgba8();
    let (w, h) = img.dimensions();
    Ok((img.into_raw(), w, h, from_cache, is_proxy))
}

#[tauri::command]
pub async fn engine_gpu_compute_scopes(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    resolution: Option<PlaybackResolution>,
    color_graph: Option<ColorNodeGraph>,
    grade: Option<PrimaryGrade>,
    input_space: Option<ColorSpace>,
    output_space: Option<ColorSpace>,
    tonemap_hdr_to_sdr: Option<bool>,
) -> Result<GpuScopesResult, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        let res = resolution.unwrap_or(PlaybackResolution::Quarter);
        let (rgba, w, h, _, _) =
            load_or_decode_cached_rgba(&mgr, &ffmpeg_path, &source_path, time_seconds, res)?;
        if let Some(ref graph) = color_graph {
            let (_, scopes) = mgr.gpu_render_color_graph(&rgba, w, h, graph, true)?;
            return scopes.ok_or_else(|| "GPU scopes output missing".to_string());
        }
        if let Some(ref primary) = grade {
            let (_, scopes) = mgr.gpu_grade_and_scopes(
                &rgba,
                w,
                h,
                input_space.unwrap_or(ColorSpace::Rec709),
                output_space.unwrap_or(ColorSpace::Rec709),
                primary,
                tonemap_hdr_to_sdr.unwrap_or(false),
                0.0,
            )?;
            return Ok(scopes);
        }
        mgr.gpu_compute_scopes(&rgba, w, h)
    })
    .await?
}

#[tauri::command]
pub async fn engine_gpu_render_preview_with_scopes(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    color_graph: Option<ColorNodeGraph>,
    grade: Option<PrimaryGrade>,
    input_space: Option<ColorSpace>,
    output_space: Option<ColorSpace>,
    tonemap_hdr_to_sdr: Option<bool>,
    resolution: Option<PlaybackResolution>,
) -> Result<GpuPreviewWithScopesResponse, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        let res = resolution.unwrap_or_else(|| mgr.playback_resolution());
        let (rgba, w, h, from_cache, is_proxy) =
            load_or_decode_cached_rgba(&mgr, &ffmpeg_path, &source_path, time_seconds, res)?;

        let (graded, scopes) = if let Some(ref graph) = color_graph {
            let (f, sc) = mgr.gpu_render_color_graph(&rgba, w, h, graph, true)?;
            let sc = sc.ok_or_else(|| "GPU scopes pass returned empty".to_string())?;
            (f, sc)
        } else {
            mgr.gpu_grade_and_scopes(
                &rgba,
                w,
                h,
                input_space.unwrap_or(ColorSpace::Rec709),
                output_space.unwrap_or(ColorSpace::Rec709),
                &grade.unwrap_or_default(),
                tonemap_hdr_to_sdr.unwrap_or(false),
                0.0,
            )?
        };

        let out_img = image::RgbaImage::from_raw(graded.width, graded.height, graded.rgba)
            .ok_or_else(|| "GPU preview buffer dimensions invalid".to_string())?;
        let rgb = image::DynamicImage::ImageRgba8(out_img).to_rgb8();
        let mut encoded = Vec::new();
        let mut cursor = std::io::Cursor::new(&mut encoded);
        image::DynamicImage::ImageRgb8(rgb)
            .write_to(&mut cursor, image::ImageFormat::Jpeg)
            .map_err(|e| format!("Failed to encode GPU preview JPEG: {}", e))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&encoded);

        Ok(GpuPreviewWithScopesResponse {
            data_url: format!("data:image/jpeg;base64,{}", b64),
            width: graded.width,
            height: graded.height,
            backend: graded.backend,
            gpu_time_ms: graded.gpu_time_ms,
            used_hardware_gpu: graded.used_hardware_gpu,
            from_cache,
            is_proxy,
            scopes,
        })
    })
    .await?
}

#[tauri::command]
pub async fn engine_gpu_verify_parity(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    color_graph: Option<ColorNodeGraph>,
    resolution: Option<PlaybackResolution>,
) -> Result<GpuParityReport, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        let res = resolution.unwrap_or(PlaybackResolution::Half);
        let (rgba, w, h, _, _) =
            load_or_decode_cached_rgba(&mgr, &ffmpeg_path, &source_path, time_seconds, res)?;
        let graph = color_graph.unwrap_or_default();
        mgr.gpu_verify_parity(&rgba, w, h, &graph)
    })
    .await?
}

#[tauri::command]
pub async fn engine_gpu_export_clip(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    request: GpuExportClipRequest,
) -> Result<GpuExportClipResult, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    let ffprobe_path = crate::services::utility::get_ffprobe_path(&app_handle)?;
    let handle = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        export_clip_via_gpu_pipeline(&handle, &mgr, &ffmpeg_path, &ffprobe_path, &request)
    })
    .await?
}

#[tauri::command]
pub async fn engine_gpu_export_timeline(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    request: GpuExportTimelineRequest,
) -> Result<GpuExportClipResult, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    let ffprobe_path = crate::services::utility::get_ffprobe_path(&app_handle)?;
    let handle = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        export_timeline_via_gpu_pipeline(&handle, &mgr, &ffmpeg_path, &ffprobe_path, &request)
    })
    .await?
}

#[tauri::command]
pub async fn engine_bake_color_graph_lut(
    state: State<'_, EngineState>,
    graph: ColorNodeGraph,
    size: Option<usize>,
) -> Result<String, String> {
    let mgr = Arc::clone(&state.manager);
    let n = size.unwrap_or(33);
    crate::services::responsiveness::blocking(move || mgr.bake_color_graph_lut(&graph, n)).await
}

#[tauri::command]
pub async fn engine_shot_match(
    state: State<'_, EngineState>,
    source: FrameColorStats,
    reference: FrameColorStats,
) -> Result<PrimaryGrade, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.shot_match(source, reference)).await
}

fn decode_clip_audio_f32_stereo(
    ffmpeg_path: &std::path::Path,
    media_path: &str,
    sample_rate: u32,
) -> Result<Vec<f32>, String> {
    let sr = sample_rate.clamp(8_000, 96_000);
    // Cap decoded length to 10 minutes per cached clip (~230 MB worst case before LRU cap).
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            media_path,
            "-vn",
            "-t",
            "600",
            "-ac",
            "2",
            "-ar",
            &sr.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to decode audio PCM via ffmpeg: {}", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffmpeg audio decode failed: {}", stderr.trim()));
    }
    let sample_count = out.stdout.len() / 4;
    let mut samples = Vec::with_capacity(sample_count);
    for chunk in out.stdout.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(samples)
}

#[tauri::command]
pub async fn engine_scan_audio_plugins(
    state: State<'_, EngineState>,
) -> Result<Vec<DiscoveredAudioPlugin>, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.scan_audio_plugins()).await
}

#[tauri::command]
pub async fn engine_audio_status(
    state: State<'_, EngineState>,
) -> Result<NativeAudioStatus, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.audio_status()).await
}

#[tauri::command]
pub async fn engine_audio_load_clip(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    sample_rate: Option<u32>,
) -> Result<LoadedAudioClipInfo, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        let target_sr = sample_rate.unwrap_or_else(|| mgr.audio_status().sample_rate.max(48_000));
        let samples = decode_clip_audio_f32_stereo(&ffmpeg_path, &source_path, target_sr)?;
        Ok(mgr.audio_load_clip_pcm(source_path, target_sr, 2, samples))
    })
    .await?
}

#[tauri::command]
pub async fn engine_audio_scrub(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    source_path: String,
    time_seconds: f64,
    window_ms: Option<f32>,
) -> Result<NativeAudioStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    crate::services::responsiveness::blocking(move || {
        if !mgr.audio_has_clip(&source_path) {
            let sr = mgr.audio_status().sample_rate.max(48_000);
            let samples = decode_clip_audio_f32_stereo(&ffmpeg_path, &source_path, sr)?;
            mgr.audio_load_clip_pcm(source_path.clone(), sr, 2, samples);
        }
        mgr.audio_scrub(&source_path, time_seconds, window_ms.unwrap_or(32.0))
    })
    .await?
}

#[tauri::command]
pub async fn engine_audio_transport(
    state: State<'_, EngineState>,
    command: AudioTransportCommand,
) -> Result<NativeAudioStatus, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.audio_transport(command)).await
}

#[tauri::command]
pub async fn engine_audio_set_buses(
    state: State<'_, EngineState>,
    buses: Vec<FairlightBus>,
) -> Result<Vec<String>, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.audio_set_buses(buses)).await?
}

#[tauri::command]
pub async fn engine_deliver_profiles(
    state: State<'_, EngineState>,
) -> Result<Vec<DeliverCodecProfile>, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.deliver_profiles()).await
}

#[tauri::command]
pub async fn engine_export_interchange(
    state: State<'_, EngineState>,
    session_id: String,
    format: InterchangeFormat,
) -> Result<String, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.export_interchange(&session_id, format))
        .await?
}

#[tauri::command]
pub async fn engine_import_otio(
    state: State<'_, EngineState>,
    otio_json: String,
) -> Result<EngineSessionSummary, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.open_from_otio(&otio_json)).await?
}

#[tauri::command]
pub async fn engine_collect_archive_plan(
    state: State<'_, EngineState>,
    session_id: String,
    handle_frames: Option<u32>,
) -> Result<ProjectArchivePlan, String> {
    let mgr = Arc::clone(&state.manager);
    let handles = handle_frames.unwrap_or(24);
    crate::services::responsiveness::blocking(move || {
        mgr.collect_archive_plan(&session_id, handles)
    })
    .await?
}

#[tauri::command]
pub async fn engine_vfx_compile_graph(
    state: State<'_, EngineState>,
    graph: VfxNodeGraph,
) -> Result<CompiledVfxPlan, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.compile_vfx_dag(&graph)).await?
}

#[tauri::command]
pub async fn engine_vfx_solve_homography(
    state: State<'_, EngineState>,
    src: [[f64; 2]; 4],
    dst: [[f64; 2]; 4],
) -> Result<Homography3x3, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.solve_planar_homography(src, dst))
        .await?
}

#[tauri::command]
pub async fn engine_vision_index_footage(
    state: State<'_, EngineState>,
    moments: Vec<FootageMoment>,
) -> Result<usize, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.vision_index_footage(moments)).await
}

#[tauri::command]
pub async fn engine_vision_search_footage(
    state: State<'_, EngineState>,
    query: String,
    query_embedding: Option<Vec<f32>>,
    limit: Option<usize>,
) -> Result<Vec<FootageSearchHit>, String> {
    let mgr = Arc::clone(&state.manager);
    let max_hits = limit.unwrap_or(10);
    crate::services::responsiveness::blocking(move || {
        mgr.vision_search_footage(&query, query_embedding, max_hits)
    })
    .await
}

#[tauri::command]
pub async fn engine_vision_magic_mask_plan(
    state: State<'_, EngineState>,
    request: MagicMaskRequest,
) -> Result<MagicMaskPlan, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || mgr.vision_magic_mask_plan(&request)).await?
}

// ---------------------------------------------------------------------------
// Stage 5A: Native OS wgpu::Surface Child Viewport + 60 fps Master-Clock Playback
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn engine_native_viewport_attach(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    rect: ViewportRect,
) -> Result<NativeViewportStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let vp = app.state::<NativeViewportState>();
        native_viewport::attach(&app, &vp, &mgr, rect)
    })
    .await?
}

#[tauri::command]
pub async fn engine_native_viewport_set_rect(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    rect: ViewportRect,
) -> Result<NativeViewportStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let vp = app.state::<NativeViewportState>();
        native_viewport::set_rect(&app, &vp, &mgr, rect)
    })
    .await?
}

#[tauri::command]
pub async fn engine_native_viewport_set_visible(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    visible: bool,
) -> Result<NativeViewportStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let vp = app.state::<NativeViewportState>();
        native_viewport::set_visible(&app, &vp, &mgr, visible)
    })
    .await?
}

#[tauri::command]
pub async fn engine_native_viewport_detach(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
) -> Result<NativeViewportStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let pb = app.state::<NativePlaybackState>();
        pb.stop_for_tray();
        let vp = app.state::<NativeViewportState>();
        native_viewport::detach(&app, &vp, &mgr)
    })
    .await?
}

#[tauri::command]
pub async fn engine_native_playback_load(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    request: NativePlaybackLoadRequest,
) -> Result<NativePlaybackStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let pb = app.state::<NativePlaybackState>();
        pb.load_plan(&app, mgr, request)
    })
    .await
}

#[tauri::command]
pub async fn engine_native_playback_control(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    command: NativePlaybackControl,
) -> Result<NativePlaybackStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let pb = app.state::<NativePlaybackState>();
        pb.control(&app, mgr, command)
    })
    .await
}

#[tauri::command]
pub async fn engine_native_playback_status(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
) -> Result<NativePlaybackStatus, String> {
    let mgr = Arc::clone(&state.manager);
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        let pb = app.state::<NativePlaybackState>();
        pb.status(&mgr)
    })
    .await
}

#[tauri::command]
pub async fn engine_gpu_export_native_timeline(
    app_handle: AppHandle,
    state: State<'_, EngineState>,
    request: NativeTimelineExportRequest,
) -> Result<GpuExportClipResult, String> {
    let mgr = Arc::clone(&state.manager);
    let ffmpeg_path = crate::services::utility::get_ffmpeg_path(&app_handle)?;
    let ffprobe_path = crate::services::utility::get_ffprobe_path(&app_handle)?;
    let app = app_handle.clone();
    crate::services::responsiveness::blocking(move || {
        export_native_timeline_via_gpu(&app, &mgr, &ffmpeg_path, &ffprobe_path, &request)
    })
    .await?
}

#[tauri::command]
pub async fn engine_gpu_upload_overlay_texture(
    state: State<'_, EngineState>,
    key: String,
    png_base64: String,
) -> Result<usize, String> {
    let mgr = Arc::clone(&state.manager);
    crate::services::responsiveness::blocking(move || {
        upload_inline_png_to_vram(&mgr, &key, &png_base64)
    })
    .await?
}
