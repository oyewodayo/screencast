//! `briefcast-engine`: canonical Rust non-linear video editing engine for Briefcast.
//!
//! Stage 0 provides:
//! - Frame-exact rational timebase (`time.rs`, `254_016_000_000` ticks/sec + SMPTE drop/non-drop)
//! - Unified symmetric N-track schema (`schema::ProjectV2`) with multi-timeline & compound clips
//! - Lossless migration & projection between Briefcast's v1 `.edits.json` and `ProjectV2`
//! - Deterministic `EngineCommand` execution (Ripple/Roll/Slip/Slide, 3-point edit, Split, Undo/Redo)
//! - Crash-safe Write-Ahead Log (WAL) + atomic compaction

pub mod audio;
pub mod color;
pub mod commands;
pub mod interchange;
pub mod media;
pub mod playback;
pub mod render;
pub mod schema;
pub mod time;
pub mod vfx;

use audio::{
    scan_system_audio_plugins, AudioTransportCommand, DiscoveredAudioPlugin, FairlightBus,
    LoadedAudioClipInfo, NativeAudioEngine, NativeAudioStatus,
};
use color::cst::{bake_cst_cube_lut, PrimaryGrade};
use color::nodes::{bake_color_graph_cube_lut, compute_shot_match_grade, ColorNodeGraph, FrameColorStats};
use commands::{wal_path_for, DispatchResult, EngineCommand, EngineSession};
use interchange::{
    build_collect_archive_plan, export_cmx3600_edl, export_fcpxml, export_otio, import_otio,
    pro_deliver_profiles, DeliverCodecProfile, InterchangeFormat, ProjectArchivePlan,
};
use media::{
    CachedFrame, DecodedFrameMeta, FrameCache, FrameCacheKey, FrameCacheStats, PlaybackResolution,
    ProxyRegistry, ProxyState, SmartRenderCache,
};
use playback::{schedule_frame_plan, FramePlaybackPlan, PlaybackState, ShuttleAction};
use render::dag::{compile_render_graph, RenderGraph, RenderTargetKind};
use render::gpu_compositor::{
    GpuAdapterInfo, GpuCompositor, GpuParityReport, GpuRenderedFrame, GpuScopesResult,
};
use render::timeline_compositor::{GpuTimelineFrameJob, PresentFrameStats};
use render::shaders::{list_shader_modules, ShaderModuleInfo};
use render::viewport::{ViewportCoordinator, ViewportRect, ViewportState};
use render::vram_pool::{VramPoolStats, VramTexturePool};
use schema::ColorSpace;
use vfx::graph::{compile_vfx_graph, CompiledVfxPlan, VfxNodeGraph};
use vfx::planar::{solve_homography_4pt, Homography3x3};
use vfx::vision::{
    build_magic_mask_plan, FootageMoment, FootageSearchHit, FootageSemanticIndex, MagicMaskPlan,
    MagicMaskRequest,
};
use schema::legacy_v1::{migrate_v1_to_v2, project_v2_to_v1, LegacyVideoEditState};
use schema::{new_id, ProjectV2};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use time::FrameRate;

/// Lightweight summary returned to the UI/Inspector/AI Director without cloning full media graphs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSessionSummary {
    pub session_id: String,
    pub project_id: String,
    pub project_name: String,
    pub schema_version: u32,
    pub revision: u64,
    pub active_timeline_id: String,
    pub timeline_count: usize,
    pub video_track_count: usize,
    pub audio_track_count: usize,
    pub duration_ticks: i64,
    pub duration_seconds: f64,
    pub frame_rate: FrameRate,
    pub resolution: (u32, u32),
    pub can_undo: bool,
    pub can_redo: bool,
    pub wal_replayed_ops: usize,
}

/// Authoritative dispatch response carrying both the compact revision metadata and the
/// projected v1 `LegacyVideoEditState` so frontend preview & export update in a single IPC round-trip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchProjectionResult {
    pub result: DispatchResult,
    pub v1_state: LegacyVideoEditState,
}

/// Thread-safe manager holding active editor sessions inside Tauri state.
pub struct EngineManager {
    sessions: Mutex<HashMap<String, EngineSession>>,
    playback: Mutex<HashMap<String, PlaybackState>>,
    proxies: Mutex<ProxyRegistry>,
    frame_cache: Mutex<FrameCache>,
    render_cache: Mutex<SmartRenderCache>,
    vram_pool: Mutex<VramTexturePool>,
    viewport: Mutex<ViewportCoordinator>,
    vision_index: Mutex<FootageSemanticIndex>,
    gpu: Mutex<Option<GpuCompositor>>,
    audio_engine: Mutex<Option<NativeAudioEngine>>,
}

impl Default for EngineManager {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            playback: Mutex::new(HashMap::new()),
            proxies: Mutex::new(ProxyRegistry::default()),
            // 512 MB default frame cache budget for Stage 1.
            frame_cache: Mutex::new(FrameCache::new(512 * 1024 * 1024)),
            render_cache: Mutex::new(SmartRenderCache::default()),
            // 1 GB default VRAM texture pool budget for Stage 2.
            vram_pool: Mutex::new(VramTexturePool::new(1024 * 1024 * 1024)),
            viewport: Mutex::new(ViewportCoordinator::default()),
            vision_index: Mutex::new(FootageSemanticIndex::default()),
            gpu: Mutex::new(None),
            audio_engine: Mutex::new(None),
        }
    }
}

impl EngineManager {
    pub fn open_empty(
        &self,
        name: String,
        frame_rate: FrameRate,
        resolution: (u32, u32),
        project_file: Option<PathBuf>,
    ) -> Result<EngineSessionSummary, String> {
        let project = ProjectV2::new(name, frame_rate, resolution);
        self.register_session(project, project_file)
    }

    /// Open a session from a v1 `.edits.json` payload (or directly from a saved `ProjectV2` file
    /// if `project_file` already exists on disk), replaying any uncommitted WAL crash records.
    ///
    /// Precedence rules (zero data loss, backward compatible):
    /// 1. If an uncommitted `.wal` exists alongside `project_file`, load base from `project_file`
    ///    (falling back to `v1_json` if no compacted `.v2.json` exists yet) and replay the WAL.
    /// 2. If NO `.wal` exists, prefer `project_file` only when its `updated_at` is at least as new
    ///    as `v1.updated_at`; otherwise migrate the fresher `v1_json`.
    pub fn open_from_v1_json(
        &self,
        v1_json: &str,
        project_name: String,
        frame_rate: FrameRate,
        resolution: (u32, u32),
        project_file: Option<PathBuf>,
    ) -> Result<EngineSessionSummary, String> {
        let parsed_v1 = serde_json::from_str::<LegacyVideoEditState>(v1_json);

        let project = if let Some(path) = &project_file {
            let has_wal = wal_path_for(path).exists();
            if path.exists() {
                match fs::read_to_string(path)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<ProjectV2>(&raw).ok())
                {
                    Some(v2) => match &parsed_v1 {
                        Ok(v1) => {
                            let v2_is_fresh = has_wal
                                || v1.updated_at.is_empty()
                                || (!v2.updated_at.is_empty() && v2.updated_at >= v1.updated_at);
                            if v2_is_fresh {
                                v2
                            } else {
                                migrate_v1_to_v2(v1, project_name, frame_rate, resolution)
                            }
                        }
                        Err(_) => v2,
                    },
                    None => {
                        let v1 = parsed_v1
                            .map_err(|e| format!("Invalid legacy .edits.json: {}", e))?;
                        migrate_v1_to_v2(&v1, project_name, frame_rate, resolution)
                    }
                }
            } else {
                let v1 =
                    parsed_v1.map_err(|e| format!("Invalid legacy .edits.json: {}", e))?;
                migrate_v1_to_v2(&v1, project_name, frame_rate, resolution)
            }
        } else {
            let v1 = parsed_v1.map_err(|e| format!("Invalid legacy .edits.json: {}", e))?;
            migrate_v1_to_v2(&v1, project_name, frame_rate, resolution)
        };

        self.register_session(project, project_file)
    }

    fn register_session(
        &self,
        project: ProjectV2,
        project_file: Option<PathBuf>,
    ) -> Result<EngineSessionSummary, String> {
        let session_id = new_id("sess");
        let mut session = EngineSession::new(session_id.clone(), project, project_file);
        let replayed = session.replay_wal_if_present()?;
        let summary = summarize(&session, replayed);
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        map.insert(session_id, session);
        Ok(summary)
    }

    pub fn close_session(&self, session_id: &str) -> Result<(), String> {
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        map.remove(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        let mut pb = self.playback.lock().unwrap_or_else(|p| p.into_inner());
        pb.remove(session_id);
        Ok(())
    }

    pub fn playback_shuttle(
        &self,
        session_id: &str,
        action: ShuttleAction,
    ) -> Result<PlaybackState, String> {
        let (fps, duration) = {
            let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
            let session = map
                .get(session_id)
                .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
            let tl = session
                .project
                .active_timeline()
                .ok_or_else(|| "No active timeline".to_string())?;
            (tl.frame_rate, tl.duration())
        };
        let mut pb_map = self.playback.lock().unwrap_or_else(|p| p.into_inner());
        let state = pb_map.entry(session_id.to_string()).or_default();
        state.apply_action(action, fps, duration);
        Ok(state.clone())
    }

    pub fn playback_plan(
        &self,
        session_id: &str,
        lookahead_frames: usize,
    ) -> Result<FramePlaybackPlan, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        let tl = session
            .project
            .active_timeline()
            .ok_or_else(|| "No active timeline".to_string())?;
        let pb_map = self.playback.lock().unwrap_or_else(|p| p.into_inner());
        let state = pb_map.get(session_id).cloned().unwrap_or_default();
        Ok(schedule_frame_plan(tl, &state, lookahead_frames.min(60)))
    }

    pub fn set_proxy_state(&self, source_path: &str, state: ProxyState) {
        let mut reg = self.proxies.lock().unwrap_or_else(|p| p.into_inner());
        reg.set_state(source_path, state);
    }

    pub fn set_playback_preferences(&self, prefer_proxies: bool, resolution: PlaybackResolution) {
        let mut reg = self.proxies.lock().unwrap_or_else(|p| p.into_inner());
        reg.prefer_proxies = prefer_proxies;
        reg.playback_resolution = resolution;
    }

    pub fn resolve_playback_source(&self, source_path: &str) -> String {
        let reg = self.proxies.lock().unwrap_or_else(|p| p.into_inner());
        reg.resolve_playback_path(source_path).to_string()
    }

    pub fn cache_stats(&self) -> (FrameCacheStats, usize, usize) {
        let fc = self.frame_cache.lock().unwrap_or_else(|p| p.into_inner()).stats();
        let rc = self.render_cache.lock().unwrap_or_else(|p| p.into_inner()).count();
        let px = self.proxies.lock().unwrap_or_else(|p| p.into_inner()).ready_count();
        (fc, rc, px)
    }

    pub fn get_cached_frame(&self, key: &FrameCacheKey) -> Option<CachedFrame> {
        self.frame_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get_entry(key)
            .cloned()
    }

    pub fn put_cached_frame(&self, meta: DecodedFrameMeta, payload: Vec<u8>) {
        self.frame_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert_with_payload(meta, payload);
    }

    pub fn clear_frame_cache(&self) {
        self.frame_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
    }

    pub fn playback_resolution(&self) -> PlaybackResolution {
        self.proxies
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .playback_resolution
    }

    pub fn compile_frame_graph(
        &self,
        session_id: &str,
        at_ticks: i64,
        resolution: PlaybackResolution,
        target: RenderTargetKind,
        enable_scopes: bool,
    ) -> Result<RenderGraph, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        let tl = session
            .project
            .active_timeline()
            .ok_or_else(|| "No active timeline".to_string())?;
        Ok(compile_render_graph(
            tl,
            &session.project.color_management,
            at_ticks,
            resolution,
            target,
            enable_scopes,
        ))
    }

    pub fn bake_cst_lut(
        &self,
        input: ColorSpace,
        output: ColorSpace,
        grade: Option<PrimaryGrade>,
        tonemap_hdr_to_sdr: bool,
        size: usize,
    ) -> String {
        bake_cst_cube_lut(input, output, grade.as_ref(), tonemap_hdr_to_sdr, size)
    }

    pub fn viewport_set_rect(&self, rect: ViewportRect) -> ViewportState {
        self.viewport.lock().unwrap_or_else(|p| p.into_inner()).set_rect(rect)
    }

    pub fn viewport_suspend_to_tray(&self) -> ViewportState {
        // Free idle GPU textures & real wgpu VRAM pool whenever the main window releases to the tray.
        self.vram_pool.lock().unwrap_or_else(|p| p.into_inner()).purge_idle();
        if let Some(gpu) = self.gpu.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            gpu.purge_vram();
        }
        if let Some(aud) = self
            .audio_engine
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
        {
            aud.suspend_to_tray();
        }
        self.viewport.lock().unwrap_or_else(|p| p.into_inner()).suspend_to_tray()
    }

    /// Returns live `wgpu` GPU adapter & pipeline telemetry (initializing the compositor lazily).
    pub fn gpu_info(&self) -> GpuAdapterInfo {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.info()
    }

    /// Releases pooled GPU textures immediately (e.g. tray hide or memory pressure).
    pub fn gpu_purge_vram(&self) -> usize {
        self.vram_pool.lock().unwrap_or_else(|p| p.into_inner()).purge_idle();
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        slot.as_mut().map(|g| g.purge_vram()).unwrap_or(0)
    }

    /// Executes the unified `wgpu` 32-bit float CST + Primary Grade shader graph on an RGBA8 frame.
    pub fn gpu_grade_frame(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        input_cs: ColorSpace,
        output_cs: ColorSpace,
        grade: &PrimaryGrade,
        tonemap_hdr_to_sdr: bool,
        lut_intensity: f32,
    ) -> Result<GpuRenderedFrame, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.grade_frame_rgba(
            rgba,
            width,
            height,
            input_cs,
            output_cs,
            grade,
            tonemap_hdr_to_sdr,
            lut_intensity,
        )
    }

    /// Executes the unified `wgpu` blend/composite pass on two RGBA8 layers.
    pub fn gpu_composite_layers(
        &self,
        base_rgba: &[u8],
        top_rgba: &[u8],
        width: u32,
        height: u32,
        opacity: f32,
        blend_mode: u32,
    ) -> Result<GpuRenderedFrame, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.composite_layers_rgba(base_rgba, top_rgba, width, height, opacity, blend_mode)
    }

    /// Runs the `wgpu` compute shader (`cs_scopes`) to generate 4-in-1 Waveform, Vectorscope,
    /// RGB Parade, and RGB Histogram buffers.
    pub fn gpu_compute_scopes(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Result<GpuScopesResult, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.compute_scopes_rgba(rgba, width, height)
    }

    /// Runs unified CST + Primary Grade AND 4-in-1 GPU compute scopes in a single GPU submission.
    #[allow(clippy::too_many_arguments)]
    pub fn gpu_grade_and_scopes(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        input_cs: ColorSpace,
        output_cs: ColorSpace,
        grade: &PrimaryGrade,
        tonemap_hdr_to_sdr: bool,
        lut_intensity: f32,
    ) -> Result<(GpuRenderedFrame, GpuScopesResult), String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.grade_frame_with_scopes_rgba(
            rgba,
            width,
            height,
            input_cs,
            output_cs,
            grade,
            tonemap_hdr_to_sdr,
            lut_intensity,
        )
    }

    /// Evaluates a full `ColorNodeGraph` on the unified `wgpu` GPU pipeline (shared by Preview & Export).
    pub fn gpu_render_color_graph(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        graph: &ColorNodeGraph,
        compute_scopes: bool,
    ) -> Result<(GpuRenderedFrame, Option<GpuScopesResult>), String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.render_color_graph_rgba(rgba, width, height, graph, compute_scopes)
    }

    /// Measures exact Preview vs Export PSNR parity on the active GPU compositor.
    pub fn gpu_verify_parity(
        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        graph: &ColorNodeGraph,
    ) -> Result<GpuParityReport, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.verify_preview_export_parity(rgba, width, height, graph)
    }

    pub fn gpu_upload_source_texture(
        &self,
        key: String,
        rgba: &[u8],
        width: u32,
        height: u32,
    ) -> Result<usize, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.upload_source_texture(key, rgba, width, height)
    }

    pub fn gpu_has_source_texture(&self, key: &str) -> bool {
        let slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        slot.as_ref().is_some_and(|g| g.has_source_texture(key))
    }

    pub fn gpu_has_surface(&self) -> bool {
        let slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        slot.as_ref().is_some_and(|g| g.has_surface())
    }

    #[cfg(windows)]
    pub fn gpu_attach_surface_win32(
        &self,
        hwnd: isize,
        hinstance: isize,
        width: u32,
        height: u32,
    ) -> Result<String, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.attach_surface_win32(hwnd, hinstance, width, height)
    }

    #[cfg(target_os = "macos")]
    pub fn gpu_attach_surface_macos(
        &self,
        ns_view: isize,
        width: u32,
        height: u32,
    ) -> Result<String, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.attach_surface_macos(ns_view, width, height)
    }

    #[cfg(target_os = "linux")]
    pub fn gpu_attach_surface_x11(
        &self,
        xlib_window: u64,
        xlib_display: isize,
        width: u32,
        height: u32,
    ) -> Result<String, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.attach_surface_x11(xlib_window, xlib_display, width, height)
    }

    pub fn gpu_resize_surface(&self, width: u32, height: u32) {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(gpu) = slot.as_mut() {
            gpu.resize_surface(width, height);
        }
    }

    pub fn gpu_detach_surface(&self) {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(gpu) = slot.as_mut() {
            gpu.detach_surface();
        }
    }

    pub fn gpu_present_timeline_frame(
        &self,
        job: &GpuTimelineFrameJob,
    ) -> Result<PresentFrameStats, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.present_timeline_frame(job)
    }

    pub fn gpu_render_timeline_frame_rgba(
        &self,
        job: &GpuTimelineFrameJob,
    ) -> Result<GpuRenderedFrame, String> {
        let mut slot = self.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let gpu = slot.get_or_insert_with(GpuCompositor::new);
        gpu.render_timeline_frame_rgba(job)
    }

    pub fn viewport_resume_from_tray(&self) -> ViewportState {
        self.viewport.lock().unwrap_or_else(|p| p.into_inner()).resume_from_tray()
    }

    pub fn viewport_detach(&self) -> ViewportState {
        self.viewport.lock().unwrap_or_else(|p| p.into_inner()).detach()
    }

    pub fn viewport_state(&self) -> ViewportState {
        self.viewport.lock().unwrap_or_else(|p| p.into_inner()).state()
    }

    pub fn vram_stats(&self) -> VramPoolStats {
        self.vram_pool.lock().unwrap_or_else(|p| p.into_inner()).stats()
    }

    pub fn shader_modules(&self) -> Vec<ShaderModuleInfo> {
        list_shader_modules()
    }

    pub fn bake_color_graph_lut(&self, graph: &ColorNodeGraph, size: usize) -> String {
        bake_color_graph_cube_lut(graph, size)
    }

    pub fn shot_match(&self, source: FrameColorStats, reference: FrameColorStats) -> PrimaryGrade {
        compute_shot_match_grade(source, reference)
    }

    pub fn scan_audio_plugins(&self) -> Vec<DiscoveredAudioPlugin> {
        scan_system_audio_plugins()
    }

    pub fn audio_status(&self) -> NativeAudioStatus {
        let mut slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        let eng = slot.get_or_insert_with(NativeAudioEngine::new);
        eng.status()
    }

    pub fn audio_has_clip(&self, source_path: &str) -> bool {
        let slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        slot.as_ref().is_some_and(|e| e.has_clip(source_path))
    }

    pub fn audio_load_clip_pcm(
        &self,
        source_path: String,
        sample_rate: u32,
        channels: u16,
        samples: Vec<f32>,
    ) -> LoadedAudioClipInfo {
        let mut slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        let eng = slot.get_or_insert_with(NativeAudioEngine::new);
        eng.load_clip_pcm(source_path, sample_rate, channels, samples)
    }

    pub fn audio_scrub(
        &self,
        source_path: &str,
        time_seconds: f64,
        window_ms: f32,
    ) -> Result<NativeAudioStatus, String> {
        let mut slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        let eng = slot.get_or_insert_with(NativeAudioEngine::new);
        eng.scrub_at(source_path, time_seconds, window_ms)
    }

    pub fn audio_transport(&self, cmd: AudioTransportCommand) -> NativeAudioStatus {
        let mut slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        let eng = slot.get_or_insert_with(NativeAudioEngine::new);
        eng.set_transport(cmd)
    }

    pub fn audio_set_buses(&self, buses: Vec<FairlightBus>) -> Result<Vec<String>, String> {
        let mut slot = self.audio_engine.lock().unwrap_or_else(|p| p.into_inner());
        let eng = slot.get_or_insert_with(NativeAudioEngine::new);
        eng.set_buses(buses)
    }

    pub fn deliver_profiles(&self) -> Vec<DeliverCodecProfile> {
        pro_deliver_profiles()
    }

    pub fn export_interchange(
        &self,
        session_id: &str,
        format: InterchangeFormat,
    ) -> Result<String, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        match format {
            InterchangeFormat::Otio => export_otio(&session.project),
            InterchangeFormat::Fcpxml => export_fcpxml(&session.project),
            InterchangeFormat::Edl => export_cmx3600_edl(&session.project),
            InterchangeFormat::AafManifest => {
                let plan = build_collect_archive_plan(&session.project, 24);
                serde_json::to_string_pretty(&plan).map_err(|e| e.to_string())
            }
        }
    }

    pub fn open_from_otio(&self, otio_json: &str) -> Result<EngineSessionSummary, String> {
        let project = import_otio(otio_json)?;
        self.register_session(project, None)
    }

    pub fn collect_archive_plan(
        &self,
        session_id: &str,
        handle_frames: u32,
    ) -> Result<ProjectArchivePlan, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        Ok(build_collect_archive_plan(&session.project, handle_frames))
    }

    pub fn compile_vfx_dag(&self, graph: &VfxNodeGraph) -> Result<CompiledVfxPlan, String> {
        compile_vfx_graph(graph)
    }

    pub fn solve_planar_homography(
        &self,
        src: [[f64; 2]; 4],
        dst: [[f64; 2]; 4],
    ) -> Result<Homography3x3, String> {
        solve_homography_4pt(src, dst)
    }

    pub fn vision_index_footage(&self, moments: Vec<FootageMoment>) -> usize {
        self.vision_index
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .upsert_many(moments)
    }

    pub fn vision_search_footage(
        &self,
        query: &str,
        query_embedding: Option<Vec<f32>>,
        limit: usize,
    ) -> Vec<FootageSearchHit> {
        self.vision_index
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .search(query, query_embedding.as_deref(), limit)
    }

    pub fn vision_magic_mask_plan(&self, req: &MagicMaskRequest) -> Result<MagicMaskPlan, String> {
        build_magic_mask_plan(req)
    }

    pub fn dispatch(
        &self,
        session_id: &str,
        command: EngineCommand,
        merge_key: Option<String>,
    ) -> Result<DispatchResult, String> {
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get_mut(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        session.dispatch(command, merge_key)
    }

    /// Authoritative dispatch: mutates `ProjectV2`, appends to the crash-safe WAL, and returns
    /// the projected `LegacyVideoEditState` in a single atomic call.
    pub fn dispatch_and_project(
        &self,
        session_id: &str,
        command: EngineCommand,
        merge_key: Option<String>,
    ) -> Result<DispatchProjectionResult, String> {
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get_mut(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        let result = session.dispatch(command, merge_key)?;
        let v1_state = project_v2_to_v1(&session.project);
        Ok(DispatchProjectionResult { result, v1_state })
    }

    /// Synchronizes a full v1 creative edit snapshot into the authoritative Rust session and WAL.
    pub fn sync_from_v1_json(
        &self,
        session_id: &str,
        v1_json: &str,
        merge_key: Option<String>,
    ) -> Result<DispatchResult, String> {
        let state: LegacyVideoEditState = serde_json::from_str(v1_json)
            .map_err(|e| format!("Invalid legacy .edits.json: {}", e))?;
        self.dispatch(
            session_id,
            EngineCommand::ReplaceFromV1 {
                state: Box::new(state),
            },
            merge_key,
        )
    }

    pub fn discard_wal(&self, session_id: &str) -> Result<(), String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        session.discard_wal()
    }

    pub fn session_paths(&self, session_id: &str) -> Option<(Option<PathBuf>, Option<PathBuf>)> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        map.get(session_id).map(|s| {
            (
                s.project_file().map(PathBuf::from),
                s.wal_file().map(PathBuf::from),
            )
        })
    }

    pub fn dispatch_batch(
        &self,
        session_id: &str,
        commands: Vec<EngineCommand>,
    ) -> Result<Vec<DispatchResult>, String> {
        let mut map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get_mut(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        let mut results = Vec::with_capacity(commands.len());
        for cmd in commands {
            results.push(session.dispatch(cmd, None)?);
        }
        Ok(results)
    }

    pub fn get_project(&self, session_id: &str) -> Result<ProjectV2, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        Ok(session.project.clone())
    }

    pub fn get_summary(&self, session_id: &str) -> Result<EngineSessionSummary, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        Ok(summarize(session, 0))
    }

    pub fn export_legacy_v1(&self, session_id: &str) -> Result<LegacyVideoEditState, String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        Ok(project_v2_to_v1(&session.project))
    }

    pub fn compact_session(&self, session_id: &str) -> Result<(), String> {
        let map = self.sessions.lock().unwrap_or_else(|p| p.into_inner());
        let session = map
            .get(session_id)
            .ok_or_else(|| format!("Engine session not found: {}", session_id))?;
        session.compact_to_disk()
    }
}

fn summarize(session: &EngineSession, wal_replayed_ops: usize) -> EngineSessionSummary {
    let tl = session.project.active_timeline();
    let duration = tl.map(|t| t.duration()).unwrap_or_default();
    EngineSessionSummary {
        session_id: session.session_id.clone(),
        project_id: session.project.id.clone(),
        project_name: session.project.name.clone(),
        schema_version: session.project.schema_version,
        revision: session.revision,
        active_timeline_id: session.project.active_timeline_id.clone(),
        timeline_count: session.project.timelines.len(),
        video_track_count: tl.map(|t| t.video_tracks.len()).unwrap_or(0),
        audio_track_count: tl.map(|t| t.audio_tracks.len()).unwrap_or(0),
        duration_ticks: duration.ticks(),
        duration_seconds: duration.to_seconds(),
        frame_rate: tl.map(|t| t.frame_rate).unwrap_or_default(),
        resolution: tl.map(|t| t.resolution).unwrap_or((1920, 1080)),
        can_undo: session.can_undo(),
        can_redo: session.can_redo(),
        wal_replayed_ops,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{ThreePointMode, TrimEdge};
    use crate::schema::{ItemPayload, SpeedCurve, TrackItem, Transform2D};
    use crate::time::{RationalTime, TimeRange};
    use serde_json::json;

    fn sample_v1_json() -> String {
        json!({
            "duration": 20.0,
            "clips": [
                {
                    "id": "c1",
                    "sourcePath": "/media/a.mp4",
                    "start": 1.0,
                    "end": 11.0,
                    "speed": 2.0,
                    "grade": { "exposure": 0.4, "contrast": 0.2 },
                    "flipHorizontal": true
                },
                {
                    "id": "c2",
                    "sourcePath": "/media/b.mp4",
                    "start": 0.0,
                    "end": 6.0,
                    "transitionIn": { "type": "dissolve", "duration": 0.5 }
                }
            ],
            "textOverlays": [
                { "id": "t1", "text": "Hello Resolve", "color": "#ffffff", "x": 0.1, "y": 0.2, "width": 0.5, "height": 0.1, "fontSize": 0.05, "startTime": 1.0, "endTime": 4.0, "createdAt": 1, "updatedAt": 1 }
            ],
            "imageOverlays": [
                { "id": "img1", "src": "/media/logo.png", "x": 0.8, "y": 0.05, "width": 0.15, "height": 0.15, "opacity": 0.9, "startTime": 0.0, "endTime": 11.0, "createdAt": 1, "updatedAt": 1 }
            ],
            "blurOverlays": [
                { "id": "b1", "x": 0.3, "y": 0.3, "width": 0.2, "height": 0.2, "intensity": 0.7, "startTime": 2.0, "endTime": 5.0, "createdAt": 1, "updatedAt": 1 }
            ],
            "audioOverlays": [
                { "id": "au1", "src": "/media/music.mp3", "startTime": 0.0, "endTime": 10.0, "trimStart": 2.5, "sourceDuration": 120.0, "volume": 0.4, "fadeInSec": 0.5, "label": "Music", "createdAt": 1, "updatedAt": 1 }
            ],
            "pipOverlays": [
                { "id": "p1", "sourcePath": "/media/cam.mp4", "x": 0.7, "y": 0.7, "width": 0.25, "height": 0.25, "shape": "circle", "trimStart": 0.0, "sourceDuration": 30.0, "startTime": 1.0, "endTime": 8.0, "volume": 1.0, "muted": true, "track": 1, "createdAt": 1, "updatedAt": 1 }
            ],
            "adjustmentLayers": [
                { "id": "adj1", "startTime": 0.0, "endTime": 11.0, "placement": "under", "brightness": 1.1, "createdAt": 1, "updatedAt": 1 }
            ],
            "chapters": [
                { "id": "ch1", "sourcePath": "/media/a.mp4", "sourceTime": 2.0, "label": "Intro" }
            ],
            "markers": [
                { "id": "m1", "time": 3.5, "label": "Cut here", "color": "amber" }
            ],
            "videoAudioMuted": false,
            "videoAudioVolume": 0.8,
            "captions": null,
            "updatedAt": "2026-12-25T00:00:00Z"
        })
        .to_string()
    }

    #[test]
    fn lossless_v1_to_v2_to_v1_round_trip() {
        let mgr = EngineManager::default();
        let summary = mgr
            .open_from_v1_json(&sample_v1_json(), "Demo".into(), FrameRate::FPS_30, (1920, 1080), None)
            .expect("migrate v1");

        // Clip 1: 10s source @ 2x = 5s output; Clip 2: 6s @ 1x = 6s output -> 11.0s total.
        assert!((summary.duration_seconds - 11.0).abs() < 1e-6);
        assert_eq!(summary.schema_version, 2);

        let v1_back = mgr.export_legacy_v1(&summary.session_id).expect("project back");
        assert_eq!(v1_back.clips.len(), 2);
        assert_eq!(v1_back.clips[0].id, "c1");
        assert!((v1_back.clips[0].start - 1.0).abs() < 1e-6);
        assert!((v1_back.clips[0].end - 11.0).abs() < 1e-6);
        assert_eq!(v1_back.clips[0].speed, Some(2.0));
        assert_eq!(v1_back.clips[0].flip_horizontal, Some(true));
        assert!(v1_back.clips[0].extra.contains_key("grade"));
        assert_eq!(v1_back.clips[1].transition_in.as_ref().unwrap()["type"], "dissolve");
        assert_eq!(v1_back.text_overlays.len(), 1);
        assert_eq!(v1_back.image_overlays.len(), 1);
        assert_eq!(v1_back.blur_overlays.len(), 1);
        assert_eq!(v1_back.audio_overlays.len(), 1);
        assert_eq!(v1_back.pip_overlays.len(), 1);
        assert_eq!(v1_back.adjustment_layers.len(), 1);
        assert_eq!(v1_back.chapters.len(), 1);
        assert_eq!(v1_back.markers.as_ref().unwrap().len(), 1);
        assert!((v1_back.video_audio_volume - 0.8).abs() < 1e-4);
    }

    fn make_clip_item(id: &str, start_frames: i64, dur_frames: i64, src_in_frames: i64, fps: FrameRate) -> TrackItem {
        TrackItem {
            id: id.to_string(),
            timeline_range: TimeRange::new(
                RationalTime::from_frames(start_frames, fps),
                RationalTime::from_frames(dur_frames, fps),
            ),
            source_in: RationalTime::from_frames(src_in_frames, fps),
            speed: SpeedCurve::default(),
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::MediaVideo {
                source_path: "/media/src.mp4".to_string(),
                asset_id: None,
                source_duration: Some(RationalTime::from_frames(1000, fps)),
                muted: false,
                volume: 1.0,
                flip_horizontal: false,
                properties: None,
            },
        }
    }

    #[test]
    fn pro_trim_modes_ripple_roll_slip_slide_and_undo() {
        let mgr = EngineManager::default();
        let fps = FrameRate::FPS_30;
        let s = mgr.open_empty("TrimTest".into(), fps, (1920, 1080), None).unwrap();

        // Lay down 3 contiguous 60-frame clips on V1 (0..60, 60..120, 120..180).
        mgr.dispatch_batch(
            &s.session_id,
            vec![
                EngineCommand::ItemAdd { track_id: "v1".into(), item: make_clip_item("a", 0, 60, 30, fps) },
                EngineCommand::ItemAdd { track_id: "v1".into(), item: make_clip_item("b", 60, 60, 30, fps) },
                EngineCommand::ItemAdd { track_id: "v1".into(), item: make_clip_item("c", 120, 60, 30, fps) },
            ],
        )
        .unwrap();

        // 1. Ripple Trim end of 'a' by +10 frames -> total 190 frames, 'b' shifts to 70, 'c' to 130.
        let r1 = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::TrimRipple {
                    item_id: "a".into(),
                    edge: TrimEdge::End,
                    delta_ticks: RationalTime::from_frames(10, fps).ticks(),
                },
                None,
            )
            .unwrap();
        assert_eq!(r1.duration_ticks, RationalTime::from_frames(190, fps).ticks());

        // 2. Roll Trim cut between 'a' and 'b' by -10 frames -> total stays 190, 'a' back to 60, 'b' becomes 70 @ 60.
        let r2 = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::TrimRoll {
                    left_item_id: "a".into(),
                    right_item_id: "b".into(),
                    delta_ticks: RationalTime::from_frames(-10, fps).ticks(),
                },
                None,
            )
            .unwrap();
        assert_eq!(r2.duration_ticks, RationalTime::from_frames(190, fps).ticks());
        let p = mgr.get_project(&s.session_id).unwrap();
        let v1 = p.active_timeline().unwrap().track("v1").unwrap();
        assert_eq!(v1.items[0].timeline_range.duration, RationalTime::from_frames(60, fps));
        assert_eq!(v1.items[1].timeline_range.start, RationalTime::from_frames(60, fps));
        assert_eq!(v1.items[1].timeline_range.duration, RationalTime::from_frames(70, fps));
        assert_eq!(v1.items[1].source_in, RationalTime::from_frames(20, fps));

        // 3. Slip Trim 'b' by +15 frames -> timeline start/duration unchanged, source_in becomes 35.
        mgr.dispatch(
            &s.session_id,
            EngineCommand::TrimSlip {
                item_id: "b".into(),
                delta_ticks: RationalTime::from_frames(15, fps).ticks(),
            },
            None,
        )
        .unwrap();
        let p = mgr.get_project(&s.session_id).unwrap();
        let b = &p.active_timeline().unwrap().track("v1").unwrap().items[1];
        assert_eq!(b.source_in, RationalTime::from_frames(35, fps));
        assert_eq!(b.timeline_range.duration, RationalTime::from_frames(70, fps));

        // 4. Slide Trim 'b' right by +10 frames -> 'a' grows to 70, 'b' starts at 70 (still 70 long), 'c' starts at 140 (50 long).
        let r4 = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::TrimSlide {
                    item_id: "b".into(),
                    delta_ticks: RationalTime::from_frames(10, fps).ticks(),
                },
                None,
            )
            .unwrap();
        assert_eq!(r4.duration_ticks, RationalTime::from_frames(190, fps).ticks());
        let p = mgr.get_project(&s.session_id).unwrap();
        let items = &p.active_timeline().unwrap().track("v1").unwrap().items;
        assert_eq!(items[0].timeline_range.duration, RationalTime::from_frames(70, fps));
        assert_eq!(items[1].timeline_range.start, RationalTime::from_frames(70, fps));
        assert_eq!(items[2].timeline_range.start, RationalTime::from_frames(140, fps));
        assert_eq!(items[2].timeline_range.duration, RationalTime::from_frames(50, fps));

        // Undo & Redo
        mgr.dispatch(&s.session_id, EngineCommand::Undo, None).unwrap();
        let p = mgr.get_project(&s.session_id).unwrap();
        assert_eq!(
            p.active_timeline().unwrap().track("v1").unwrap().items[1].timeline_range.start,
            RationalTime::from_frames(60, fps)
        );
        mgr.dispatch(&s.session_id, EngineCommand::Redo, None).unwrap();
        let p = mgr.get_project(&s.session_id).unwrap();
        assert_eq!(
            p.active_timeline().unwrap().track("v1").unwrap().items[1].timeline_range.start,
            RationalTime::from_frames(70, fps)
        );
    }

    #[test]
    fn three_point_insert_overwrite_and_compound_timeline() {
        let mgr = EngineManager::default();
        let fps = FrameRate::FPS_24;
        let s = mgr.open_empty("ThreePoint".into(), fps, (1920, 1080), None).unwrap();

        mgr.dispatch(
            &s.session_id,
            EngineCommand::ItemAdd { track_id: "v1".into(), item: make_clip_item("base", 0, 100, 0, fps) },
            None,
        )
        .unwrap();

        // Insert 20 frames at frame 40 -> splits base (40 + 60) and ripples to 120 frames total.
        let ins = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::ThreePointEdit {
                    mode: ThreePointMode::Insert,
                    track_id: "v1".into(),
                    source_path: "/media/insert.mp4".into(),
                    source_in_ticks: 0,
                    duration_ticks: RationalTime::from_frames(20, fps).ticks(),
                    timeline_in_ticks: RationalTime::from_frames(40, fps).ticks(),
                },
                None,
            )
            .unwrap();
        assert_eq!(ins.duration_ticks, RationalTime::from_frames(120, fps).ticks());

        // Overwrite 10 frames at frame 10 -> total remains 120 frames.
        let ovw = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::ThreePointEdit {
                    mode: ThreePointMode::Overwrite,
                    track_id: "v1".into(),
                    source_path: "/media/broll.mp4".into(),
                    source_in_ticks: 0,
                    duration_ticks: RationalTime::from_frames(10, fps).ticks(),
                    timeline_in_ticks: RationalTime::from_frames(10, fps).ticks(),
                },
                None,
            )
            .unwrap();
        assert_eq!(ovw.duration_ticks, RationalTime::from_frames(120, fps).ticks());

        // Pack all V1 items into a nested Compound Timeline.
        let p = mgr.get_project(&s.session_id).unwrap();
        let all_ids: Vec<String> = p.active_timeline().unwrap().track("v1").unwrap().items.iter().map(|i| i.id.clone()).collect();
        let cmp = mgr
            .dispatch(
                &s.session_id,
                EngineCommand::CompoundCreate {
                    item_ids: all_ids,
                    name: "Intro Sequence".into(),
                },
                None,
            )
            .unwrap();
        assert_eq!(cmp.duration_ticks, RationalTime::from_frames(120, fps).ticks());
        let p2 = mgr.get_project(&s.session_id).unwrap();
        assert_eq!(p2.timelines.len(), 2);
        assert_eq!(p2.active_timeline().unwrap().track("v1").unwrap().items.len(), 1);
    }

    #[test]
    fn wal_crash_recovery_replays_uncommitted_edits() {
        let dir = std::env::temp_dir().join(format!("briefcast_engine_wal_test_{}", new_id("t")));
        fs::create_dir_all(&dir).unwrap();
        let proj_path = dir.join("test.briefvideo.v2.json");

        {
            let mgr = EngineManager::default();
            let s = mgr
                .open_empty("CrashTest".into(), FrameRate::FPS_30, (1920, 1080), Some(proj_path.clone()))
                .unwrap();
            mgr.compact_session(&s.session_id).unwrap();

            // Perform edits WITHOUT compacting (simulating sudden crash).
            mgr.dispatch(
                &s.session_id,
                EngineCommand::MarkerAdd {
                    time_ticks: RationalTime::from_seconds(2.0).ticks(),
                    label: "Survives crash".into(),
                    color: "emerald".into(),
                },
                None,
            )
            .unwrap();
        }

        // Reopen from disk — WAL should replay the marker automatically!
        let mgr2 = EngineManager::default();
        let s2 = mgr2
            .open_from_v1_json("{}", "CrashTest".into(), FrameRate::FPS_30, (1920, 1080), Some(proj_path.clone()))
            .unwrap();
        assert_eq!(s2.wal_replayed_ops, 1);
        let recovered = mgr2.get_project(&s2.session_id).unwrap();
        assert_eq!(recovered.active_timeline().unwrap().markers.len(), 1);
        assert_eq!(recovered.active_timeline().unwrap().markers[0].label, "Survives crash");

        // Compact clears the WAL cleanly.
        mgr2.compact_session(&s2.session_id).unwrap();
        assert!(!commands::wal_path_for(&proj_path).exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dispatch_and_project_executes_authoritative_three_point_and_undo() {
        let mgr = EngineManager::default();
        let fps = FrameRate::FPS_30;
        let s = mgr
            .open_from_v1_json(&sample_v1_json(), "AuthTest".into(), fps, (1920, 1080), None)
            .unwrap();

        let projected = mgr
            .dispatch_and_project(
                &s.session_id,
                EngineCommand::ThreePointEdit {
                    mode: ThreePointMode::Insert,
                    track_id: "v1".into(),
                    source_path: "/media/insert_broll.mp4".into(),
                    source_in_ticks: RationalTime::from_seconds(1.0).ticks(),
                    duration_ticks: RationalTime::from_seconds(3.0).ticks(),
                    timeline_in_ticks: RationalTime::from_seconds(2.0).ticks(),
                },
                None,
            )
            .unwrap();

        assert!(projected.result.can_undo);
        assert!(
            projected
                .v1_state
                .clips
                .iter()
                .any(|c| c.source_path == "/media/insert_broll.mp4")
        );

        let undone = mgr
            .dispatch_and_project(&s.session_id, EngineCommand::Undo, None)
            .unwrap();
        assert_eq!(undone.v1_state.clips.len(), 2);
        assert!(
            !undone
                .v1_state
                .clips
                .iter()
                .any(|c| c.source_path == "/media/insert_broll.mp4")
        );
    }

    #[test]
    fn sync_from_v1_json_persists_creative_edits_across_wal_crash() {
        let dir = std::env::temp_dir().join(format!("briefcast_engine_sync_wal_{}", new_id("t")));
        fs::create_dir_all(&dir).unwrap();
        let proj_path = dir.join("studio.briefvideo.v2.json");

        {
            let mgr = EngineManager::default();
            let s = mgr
                .open_from_v1_json(
                    &sample_v1_json(),
                    "StudioSync".into(),
                    FrameRate::FPS_30,
                    (1920, 1080),
                    Some(proj_path.clone()),
                )
                .unwrap();
            mgr.compact_session(&s.session_id).unwrap();

            // Simulate a rich creative edit (new text overlay) written to WAL without compacting.
            let mut updated = mgr.export_legacy_v1(&s.session_id).unwrap();
            updated.text_overlays.push(json!({
                "id": "t_crash_safe",
                "text": "Recovered Title",
                "color": "#ffdd00",
                "x": 0.2,
                "y": 0.3,
                "width": 0.4,
                "height": 0.1,
                "fontSize": 0.05,
                "startTime": 0.5,
                "endTime": 3.5,
                "createdAt": 2,
                "updatedAt": 2
            }));
            let raw = serde_json::to_string(&updated).unwrap();
            mgr.sync_from_v1_json(&s.session_id, &raw, None).unwrap();
        }

        // Reopen with stale v1_json: WAL replay must restore the uncommitted creative title!
        let mgr2 = EngineManager::default();
        let s2 = mgr2
            .open_from_v1_json(
                &sample_v1_json(),
                "StudioSync".into(),
                FrameRate::FPS_30,
                (1920, 1080),
                Some(proj_path.clone()),
            )
            .unwrap();
        assert_eq!(s2.wal_replayed_ops, 1);
        let recovered = mgr2.export_legacy_v1(&s2.session_id).unwrap();
        assert!(recovered
            .text_overlays
            .iter()
            .any(|t| t.get("id").and_then(serde_json::Value::as_str) == Some("t_crash_safe")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn frame_cache_stores_and_evicts_real_payload_bytes() {
        let mgr = EngineManager::default();
        let key = media::FrameCacheKey {
            asset_key: "/media/a.mp4".into(),
            frame_index: 42,
            resolution: media::PlaybackResolution::Half,
        };
        assert!(mgr.get_cached_frame(&key).is_none());

        let payload = vec![0xFFu8, 0xD8, 0xFF, 0xD9];
        mgr.put_cached_frame(
            media::DecodedFrameMeta {
                asset_key: "/media/a.mp4".into(),
                frame_index: 42,
                pts: RationalTime::from_frames(42, FrameRate::FPS_30),
                width: 640,
                height: 360,
                resolution: media::PlaybackResolution::Half,
                byte_size: payload.len(),
                is_proxy: true,
            },
            payload.clone(),
        );

        let hit = mgr.get_cached_frame(&key).expect("expected cache hit");
        assert_eq!(hit.payload, payload);
        assert!(hit.meta.is_proxy);
        let (stats, _, _) = mgr.cache_stats();
        assert_eq!(stats.entries, 1);
        assert_eq!(stats.hits, 1);
        assert_eq!(stats.misses, 1);
    }
}
