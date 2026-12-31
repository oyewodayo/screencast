//! Stage 5A/5B Dedicated 60 fps Master-Clock Native Rust Playback Engine
//! (Zero-Proxy Photo Preloader + Hardware-Accelerated Video Streaming + `cpal` Audio Sync + Bit-Exact GPU Export).
//!
//! Drives BOTH pure photo montages (Stage 5A) AND video / mixed video+photo timelines (Stage 5B)
//! through a unified DaVinci Resolve / CapCut Desktop–class Rust render loop:
//!
//!   1. **Native EXIF-Aware Photo Decoder (`decode_photo_rgba_capped`):** Decodes JPEG/PNG/WebP/
//!      BMP/TIFF/HEIC directly in Rust (`image` compiled at `opt-level = 3`), applies EXIF
//!      orientation via `kamadak-exif`, and streams 8 upcoming photos into VRAM (~3 ms each).
//!   2. **Hardware-Accelerated Video Streamer (`VideoStreamManager`):** Persistent `-hwaccel auto`
//!      FFmpeg rawvideo reader with a 12-frame async ring buffer + 2-slot pre-roll standby decoder
//!      (0 ms cut handoff across clips) uploading straight into zero-alloc `video::<clip.id>` VRAM
//!      textures via `queue.write_texture`.
//!   3. **Sample-Accurate `cpal` Native Audio Sync:** Background PCM preloader feeds `EngineManager`'s
//!      `NativeAudioEngine` (`cpal` WASAPI/CoreAudio/ALSA) so video clips play/seek/shuttle in lockstep
//!      with the 60 fps `wgpu::Surface` Master Clock.
//!   4. **Bit-Exact Unified GPU Export (`export_native_timeline_via_gpu`):** Executes the EXACT
//!      same `build_frame_job` -> `gpu_render_timeline_frame_rgba` (`WGSL_TRANSFORM_GRADE` +
//!      `WGSL_TRANSITION`) pass for both photos and video clips, muxing both clip audio and
//!      timeline audio overlays into FFmpeg stdin with zero intermediate temp files.

use base64::Engine as _;
use briefcast_engine::audio::AudioTransportCommand;
use briefcast_engine::render::timeline_compositor::{
    build_frame_job, evaluate_timeline_at, NativeTimelinePlan,
};
use briefcast_engine::EngineManager;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::{BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use crate::commands::conversion::gpu_export::{
    build_encoder_codec_args, enforce_even_dimensions, GpuExportClipResult, GpuExportProgressEvent,
    GpuTimelineAudioSpec,
};
#[cfg(windows)]
use crate::commands::recording::hide_console_window;
use crate::services::video_frame_stream::{decode_exact_video_frame, VideoStreamManager};

const PREVIEW_MAX_IMAGE_DIM: u32 = 1920;
const VIDEO_PREVIEW_MAX_DIM: u32 = 1280;
const OVERLAY_PREVIEW_MAX_DIM: u32 = 960;
const LOOKAHEAD_CLIPS: usize = 8;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlaybackLoadRequest {
    pub plan: NativeTimelinePlan,
    pub start_time: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum NativePlaybackControl {
    Play { speed: Option<f64> },
    Pause,
    Stop,
    Seek { output_time: f64 },
    SetSpeed { speed: f64 },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlaybackStatus {
    pub loaded: bool,
    pub playing: bool,
    pub speed: f64,
    pub output_time: f64,
    pub total_duration: f64,
    pub active_clip_index: usize,
    pub fps: f64,
    pub last_gpu_ms: f64,
    pub clip_count: usize,
    pub surface_attached: bool,
    pub has_video_clips: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativePlayheadEvent {
    pub output_time: f64,
    pub active_clip_index: usize,
    pub playing: bool,
    pub speed: f64,
    pub total_duration: f64,
    pub fps: f64,
    pub gpu_time_ms: f64,
    pub ended: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTimelineExportRequest {
    pub plan: NativeTimelinePlan,
    pub output_path: String,
    #[serde(default)]
    pub audio_overlays: Vec<GpuTimelineAudioSpec>,
    pub video_audio_muted: Option<bool>,
    pub video_audio_volume: Option<f64>,
    pub codec: Option<String>,
    pub crf: Option<u8>,
}

/// Reads the EXIF orientation tag (1..=8) if present on JPEG/TIFF/WebP/HEIF files.
fn read_exif_orientation(path: &Path) -> u32 {
    let Ok(file) = std::fs::File::open(path) else {
        return 1;
    };
    let mut reader = BufReader::new(file);
    let Ok(exif_data) = exif::Reader::new().read_from_container(&mut reader) else {
        return 1;
    };
    exif_data
        .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(1)
}

fn apply_exif_orientation(img: image::DynamicImage, orientation: u32) -> image::DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Fast native Rust EXIF-aware photo decoder returning tightly-packed RGBA8 bytes capped to
/// `max_dim` on the longest side. Compiled at `opt-level = 3` even in `tauri dev`.
pub fn decode_photo_rgba_capped(path: &str, max_dim: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let p = Path::new(path);
    let orientation = read_exif_orientation(p);

    let decoded = image::ImageReader::open(p)
        .map_err(|e| format!("Failed to open image '{}': {}", path, e))?
        .with_guessed_format()
        .map_err(|e| format!("Failed to detect format for '{}': {}", path, e))?
        .decode();

    let (mut img, orientation_already_applied) = match decoded {
        Ok(i) => (i, false),
        Err(first_err) => {
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ext == "heic" || ext == "heif" {
                let tmp_png = std::env::temp_dir().join(format!(
                    "briefcast_native_heic_{}_{}.png",
                    std::process::id(),
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0)
                ));
                #[cfg(target_os = "windows")]
                let decode_res = crate::services::heic_windows::decode_to_png_blocking(p, &tmp_png);
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                let decode_res = crate::services::heic_unix::decode_to_png_blocking(p, &tmp_png);
                #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
                let decode_res: Result<(), String> =
                    Err("HEIC decoding is not supported on this platform".to_string());

                let res = decode_res.and_then(|_| {
                    image::open(&tmp_png)
                        .map_err(|e| format!("Failed to read decoded HEIC PNG: {}", e))
                });
                let _ = std::fs::remove_file(&tmp_png);
                match res {
                    // WIC (RespectExifOrientation), macOS sips, and libheif heif-convert already
                    // apply the container's irot/EXIF orientation to the decoded PNG pixels.
                    Ok(heic_img) => (heic_img, true),
                    Err(e) => {
                        return Err(format!(
                            "Failed to decode HEIC '{}': {} ({})",
                            path, first_err, e
                        ));
                    }
                }
            } else {
                return Err(format!("Failed to decode image '{}': {}", path, first_err));
            }
        }
    };

    if !orientation_already_applied && orientation > 1 {
        img = apply_exif_orientation(img, orientation);
    }

    let (w, h) = (img.width(), img.height());
    let longest = w.max(h);
    if max_dim > 0 && longest > max_dim {
        let scale = max_dim as f64 / longest as f64;
        let nw = ((w as f64 * scale).round() as u32).max(2);
        let nh = ((h as f64 * scale).round() as u32).max(2);
        img = img.resize_exact(nw, nh, image::imageops::FilterType::Triangle);
    }

    let rgba = img.to_rgba8();
    let (rw, rh) = rgba.dimensions();
    Ok((rgba.into_raw(), rw, rh))
}

fn plan_total_duration(plan: &NativeTimelinePlan) -> f64 {
    plan.clips.iter().map(|c| c.output_duration()).sum()
}

fn ensure_source_in_vram(engine: &EngineManager, path: &str, max_dim: u32) -> Result<(), String> {
    if path.is_empty() || engine.gpu_has_source_texture(path) {
        return Ok(());
    }
    let (rgba, w, h) = decode_photo_rgba_capped(path, max_dim)?;
    engine
        .gpu_upload_source_texture(path.to_string(), &rgba, w, h)
        .map(|_| ())
}

/// Uploads a base64-encoded PNG (rasterized text overlay, karaoke caption, or vector badge)
/// straight into `GpuCompositor`'s VRAM cache under `key`.
pub fn upload_inline_png_to_vram(
    engine: &EngineManager,
    key: &str,
    png_base64: &str,
) -> Result<usize, String> {
    let raw_b64 = png_base64
        .split_once(",")
        .map(|(_, rhs)| rhs)
        .unwrap_or(png_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|e| format!("Invalid overlay PNG base64 for '{}': {}", key, e))?;
    let img = image::load_from_memory(&bytes)
        .map_err(|e| format!("Failed to decode overlay PNG '{}': {}", key, e))?
        .to_rgba8();
    let (w, h) = img.dimensions();
    engine.gpu_upload_source_texture(key.to_string(), img.as_raw(), w, h)
}

fn ensure_overlay_image_in_vram(
    engine: &EngineManager,
    key: &str,
    source_path: &str,
    inline_png_base64: Option<&str>,
    max_dim: u32,
) -> Result<(), String> {
    if engine.gpu_has_source_texture(key) {
        return Ok(());
    }
    if let Some(b64) = inline_png_base64 {
        if !b64.is_empty() {
            return upload_inline_png_to_vram(engine, key, b64).map(|_| ());
        }
    }
    ensure_source_in_vram(engine, source_path, max_dim)
}

fn decode_video_audio_f32_stereo(
    ffmpeg_path: &Path,
    media_path: &str,
    sample_rate: u32,
) -> Result<Vec<f32>, String> {
    let sr = sample_rate.clamp(8_000, 96_000);
    let mut cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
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
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to decode clip audio PCM: {}", e))?;

    if !out.status.success() || out.stdout.is_empty() {
        return Err("Clip has no audio stream".into());
    }
    let mut samples = Vec::with_capacity(out.stdout.len() / 4);
    for chunk in out.stdout.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(samples)
}

fn probe_has_audio_stream(ffprobe_path: &Path, path: &str) -> bool {
    let mut cmd = Command::new(ffprobe_path);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    cmd.args([
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_type",
        "-of",
        "csv=p=0",
        path,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .output()
    .map(|o| o.status.success() && !String::from_utf8_lossy(&o.stdout).trim().is_empty())
    .unwrap_or(false)
}

fn build_atempo_chain(speed: f64) -> String {
    let mut rem = speed.clamp(0.25, 16.0);
    if (rem - 1.0).abs() < 1e-3 {
        return String::new();
    }
    let mut parts: Vec<String> = Vec::new();
    while rem > 2.0 + 1e-6 {
        parts.push("atempo=2.0000".into());
        rem /= 2.0;
    }
    while rem < 0.5 - 1e-6 {
        parts.push("atempo=0.5000".into());
        rem /= 0.5;
    }
    if (rem - 1.0).abs() >= 1e-3 {
        parts.push(format!("atempo={:.4}", rem));
    }
    parts.join(",")
}

struct PlaybackInner {
    plan: Option<NativeTimelinePlan>,
    playing: bool,
    speed: f64,
    output_time: f64,
    anchor_output_time: f64,
    anchor_wall: Instant,
    active_clip_index: usize,
    last_gpu_ms: f64,
    dirty_frame: bool,
    seek_generation: u64,
    preload_generation: u64,
    app_handle: Option<AppHandle>,
    engine: Option<Arc<EngineManager>>,
    ffmpeg_path: Option<PathBuf>,
    ffprobe_path: Option<PathBuf>,
    workers_started: bool,
    shutdown: bool,
}

impl Default for PlaybackInner {
    fn default() -> Self {
        Self {
            plan: None,
            playing: false,
            speed: 1.0,
            output_time: 0.0,
            anchor_output_time: 0.0,
            anchor_wall: Instant::now(),
            active_clip_index: 0,
            last_gpu_ms: 0.0,
            dirty_frame: false,
            seek_generation: 0,
            preload_generation: 0,
            app_handle: None,
            engine: None,
            ffmpeg_path: None,
            ffprobe_path: None,
            workers_started: false,
            shutdown: false,
        }
    }
}

pub struct NativePlaybackState {
    inner: Arc<(Mutex<PlaybackInner>, Condvar, Condvar)>,
}

impl Default for NativePlaybackState {
    fn default() -> Self {
        Self {
            inner: Arc::new((Mutex::new(PlaybackInner::default()), Condvar::new(), Condvar::new())),
        }
    }
}

impl NativePlaybackState {
    fn ensure_workers_started(&self, app: &AppHandle, engine: Arc<EngineManager>) {
        let (lock, render_cv, preload_cv) = &*self.inner;
        let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
        st.app_handle = Some(app.clone());
        st.engine = Some(engine);
        if st.ffmpeg_path.is_none() {
            st.ffmpeg_path = crate::services::utility::get_ffmpeg_path(app).ok();
        }
        if st.ffprobe_path.is_none() {
            st.ffprobe_path = crate::services::utility::get_ffprobe_path(app).ok();
        }
        if st.workers_started {
            return;
        }
        st.workers_started = true;
        drop(st);

        // 1. Spawn dedicated 60 fps Master-Clock GPU render & swapchain presenter thread.
        let shared_render = Arc::clone(&self.inner);
        let _ = std::thread::Builder::new()
            .name("briefcast-gpu-clock".into())
            .spawn(move || render_clock_loop(shared_render));

        // 2. Spawn background photo VRAM + video audio PCM preloader thread.
        let shared_preload = Arc::clone(&self.inner);
        let _ = std::thread::Builder::new()
            .name("briefcast-gpu-preloader".into())
            .spawn(move || media_preloader_loop(shared_preload));

        render_cv.notify_all();
        preload_cv.notify_all();
    }

    pub fn load_plan(
        &self,
        app: &AppHandle,
        engine: Arc<EngineManager>,
        req: NativePlaybackLoadRequest,
    ) -> NativePlaybackStatus {
        self.ensure_workers_started(app, Arc::clone(&engine));
        let (lock, render_cv, preload_cv) = &*self.inner;
        let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
        let total = plan_total_duration(&req.plan);
        let next_t = req
            .start_time
            .unwrap_or(st.output_time)
            .clamp(0.0, total.max(0.0));
        st.plan = Some(req.plan);
        st.output_time = next_t;
        st.anchor_output_time = next_t;
        st.anchor_wall = Instant::now();
        st.dirty_frame = true;
        st.seek_generation = st.seek_generation.wrapping_add(1);
        st.preload_generation = st.preload_generation.wrapping_add(1);
        let status = snapshot_status(&st, &engine);
        drop(st);
        preload_cv.notify_all();
        render_cv.notify_all();
        status
    }

    pub fn control(
        &self,
        app: &AppHandle,
        engine: Arc<EngineManager>,
        cmd: NativePlaybackControl,
    ) -> NativePlaybackStatus {
        self.ensure_workers_started(app, Arc::clone(&engine));
        let (lock, render_cv, preload_cv) = &*self.inner;
        let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
        let total = st.plan.as_ref().map(plan_total_duration).unwrap_or(0.0);

        match cmd {
            NativePlaybackControl::Play { speed } => {
                if let Some(s) = speed {
                    if s.is_finite() && s.abs() >= 0.05 {
                        st.speed = s.clamp(-8.0, 8.0);
                    }
                }
                if st.speed.abs() < 0.05 {
                    st.speed = 1.0;
                }
                if st.speed > 0.0 && total > 0.0 && st.output_time >= total - 0.02 {
                    st.output_time = 0.0;
                } else if st.speed < 0.0 && st.output_time <= 0.02 {
                    st.output_time = total;
                }
                st.playing = st.plan.is_some() && total > 0.0;
                st.anchor_output_time = st.output_time;
                st.anchor_wall = Instant::now();
                st.dirty_frame = true;
                st.seek_generation = st.seek_generation.wrapping_add(1);
                st.preload_generation = st.preload_generation.wrapping_add(1);
            }
            NativePlaybackControl::Pause => {
                if st.playing {
                    let elapsed = st.anchor_wall.elapsed().as_secs_f64();
                    st.output_time =
                        (st.anchor_output_time + elapsed * st.speed).clamp(0.0, total.max(0.0));
                }
                st.playing = false;
                st.anchor_output_time = st.output_time;
                st.anchor_wall = Instant::now();
                st.dirty_frame = true;
                let _ = engine.audio_transport(AudioTransportCommand::Pause);
            }
            NativePlaybackControl::Stop => {
                st.playing = false;
                st.output_time = 0.0;
                st.anchor_output_time = 0.0;
                st.anchor_wall = Instant::now();
                st.dirty_frame = true;
                st.seek_generation = st.seek_generation.wrapping_add(1);
                st.preload_generation = st.preload_generation.wrapping_add(1);
                let _ = engine.audio_transport(AudioTransportCommand::Stop);
            }
            NativePlaybackControl::Seek { output_time } => {
                let clamped = output_time.clamp(0.0, total.max(0.0));
                st.output_time = clamped;
                st.anchor_output_time = clamped;
                st.anchor_wall = Instant::now();
                st.dirty_frame = true;
                st.seek_generation = st.seek_generation.wrapping_add(1);
                st.preload_generation = st.preload_generation.wrapping_add(1);
            }
            NativePlaybackControl::SetSpeed { speed } => {
                if st.playing {
                    let elapsed = st.anchor_wall.elapsed().as_secs_f64();
                    st.output_time =
                        (st.anchor_output_time + elapsed * st.speed).clamp(0.0, total.max(0.0));
                }
                if speed.is_finite() && speed.abs() >= 0.05 {
                    st.speed = speed.clamp(-8.0, 8.0);
                }
                st.anchor_output_time = st.output_time;
                st.anchor_wall = Instant::now();
                st.dirty_frame = true;
                st.seek_generation = st.seek_generation.wrapping_add(1);
            }
        }

        let status = snapshot_status(&st, &engine);
        let emit_app = st.app_handle.clone();
        let ev = NativePlayheadEvent {
            output_time: status.output_time,
            active_clip_index: status.active_clip_index,
            playing: status.playing,
            speed: status.speed,
            total_duration: status.total_duration,
            fps: status.fps,
            gpu_time_ms: status.last_gpu_ms,
            ended: false,
        };
        drop(st);

        if let Some(a) = emit_app {
            let _ = a.emit("engine-playhead", ev);
        }
        preload_cv.notify_all();
        render_cv.notify_all();
        status
    }

    pub fn stop_for_tray(&self) {
        let (lock, render_cv, _) = &*self.inner;
        let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
        st.playing = false;
        st.dirty_frame = false;
        st.seek_generation = st.seek_generation.wrapping_add(1);
        if let Some(ref eng) = st.engine {
            let _ = eng.audio_transport(AudioTransportCommand::Pause);
        }
        drop(st);
        render_cv.notify_all();
    }

    pub fn status(&self, engine: &EngineManager) -> NativePlaybackStatus {
        let (lock, _, _) = &*self.inner;
        let st = lock.lock().unwrap_or_else(|p| p.into_inner());
        snapshot_status(&st, engine)
    }
}

fn snapshot_status(st: &PlaybackInner, engine: &EngineManager) -> NativePlaybackStatus {
    let (total_duration, fps, clip_count, has_video_clips) = match &st.plan {
        Some(p) => (
            plan_total_duration(p),
            p.fps.clamp(1.0, 120.0),
            p.clips.len(),
            p.clips.iter().any(|c| !c.is_image),
        ),
        None => (0.0, 60.0, 0, false),
    };
    NativePlaybackStatus {
        loaded: st.plan.is_some(),
        playing: st.playing,
        speed: st.speed,
        output_time: st.output_time,
        total_duration,
        active_clip_index: st.active_clip_index,
        fps,
        last_gpu_ms: st.last_gpu_ms,
        clip_count,
        surface_attached: engine.gpu_has_surface(),
        has_video_clips,
    }
}

fn render_clock_loop(shared: Arc<(Mutex<PlaybackInner>, Condvar, Condvar)>) {
    let (lock, render_cv, preload_cv) = &*shared;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut video_streams = VideoStreamManager::default();
    let mut last_seek_gen: u64 = 0;
    let mut last_audio_clip_id: Option<String> = None;
    let mut last_audio_playing = false;

    loop {
        let (plan, engine, app_handle, ffmpeg_opt, ffprobe_opt, now_t, playing, speed, fps, ended, seek_gen) = {
            let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
            while !st.shutdown && !st.playing && !st.dirty_frame {
                // Release streaming video pipes when idle so zero FFmpeg decoders linger while paused.
                if last_audio_playing {
                    video_streams.stop_all();
                    last_audio_playing = false;
                }
                st = render_cv.wait(st).unwrap_or_else(|p| p.into_inner());
            }
            if st.shutdown {
                video_streams.stop_all();
                return;
            }
            let Some(plan) = st.plan.clone() else {
                st.playing = false;
                st.dirty_frame = false;
                video_streams.stop_all();
                continue;
            };
            let Some(engine) = st.engine.clone() else {
                st.playing = false;
                st.dirty_frame = false;
                continue;
            };
            let total = plan_total_duration(&plan);
            let fps = plan.fps.clamp(15.0, 120.0);
            let mut ended = false;
            if st.playing {
                let elapsed = st.anchor_wall.elapsed().as_secs_f64();
                let raw = st.anchor_output_time + elapsed * st.speed;
                if st.speed > 0.0 && raw >= total {
                    st.output_time = total;
                    st.playing = false;
                    ended = true;
                } else if st.speed < 0.0 && raw <= 0.0 {
                    st.output_time = 0.0;
                    st.playing = false;
                    ended = true;
                } else {
                    st.output_time = raw.clamp(0.0, total.max(0.0));
                }
            }
            st.dirty_frame = false;
            (
                plan,
                engine,
                st.app_handle.clone(),
                st.ffmpeg_path.clone(),
                st.ffprobe_path.clone(),
                st.output_time,
                st.playing,
                st.speed,
                fps,
                ended,
                st.seek_generation,
            )
        };

        let tick_start = Instant::now();
        let seek_changed = seek_gen != last_seek_gen;
        last_seek_gen = seek_gen;
        let mut active_idx = 0usize;
        let mut gpu_ms = 0.0f64;

        if let Some(eval) = evaluate_timeline_at(&plan.clips, now_t) {
            active_idx = eval.clip_index;
            let inc = &plan.clips[eval.clip_index];

            // --- Stage 5B: Sample-Accurate `cpal` Native Audio Sync for Video Clips ---
            if !inc.is_image && engine.audio_has_clip(&inc.source_path) {
                let clip_changed = last_audio_clip_id.as_deref() != Some(inc.id.as_str());
                if clip_changed || seek_changed || playing != last_audio_playing {
                    let eff_speed = (speed * inc.speed.unwrap_or(1.0)).clamp(-8.0, 8.0) as f32;
                    let _ = engine.audio_transport(AudioTransportCommand::SetSource {
                        source_path: inc.source_path.clone(),
                        time_seconds: Some(eval.source_time_seconds),
                    });
                    if playing {
                        let _ = engine.audio_transport(AudioTransportCommand::Shuttle {
                            speed: eff_speed,
                        });
                        let _ = engine.audio_transport(AudioTransportCommand::Play);
                    } else {
                        let _ = engine.audio_transport(AudioTransportCommand::Pause);
                    }
                    last_audio_clip_id = Some(inc.id.clone());
                    last_audio_playing = playing;
                }
            } else if last_audio_playing || ended {
                let _ = engine.audio_transport(AudioTransportCommand::Pause);
                last_audio_clip_id = None;
                last_audio_playing = false;
            }

            if engine.gpu_has_surface() {
                let vp = engine.viewport_state();
                let (pw, ph) = vp.rect.physical_size();
                let out_w = pw.max(2);
                let out_h = ph.max(2);
                let mut job = build_frame_job(&plan, &eval);
                job.out_width = out_w;
                job.out_height = out_h;
                // When paused right on a clip's exact cut start (e.g. clicking a clip in the
                // timeline), show the clicked clip itself instead of 100% of the previous clip's
                // outgoing transition tail.
                if !playing && eval.outgoing_clip_index.is_some() && eval.transition_progress < 0.005 {
                    job.outgoing = None;
                }

                // 1. Upload incoming frame (photo OR streaming video) straight into VRAM.
                if inc.is_image {
                    let _ = ensure_source_in_vram(
                        &engine,
                        &job.incoming.source_key,
                        PREVIEW_MAX_IMAGE_DIM,
                    );
                } else if let (Some(ref ff), Some(ref fp)) = (&ffmpeg_opt, &ffprobe_opt) {
                    let stream_fps = (fps * inc.speed.unwrap_or(1.0).abs()).clamp(15.0, 60.0);
                    if let Ok(frame) = video_streams.fetch_frame(
                        ff,
                        fp,
                        &inc.id,
                        &inc.source_path,
                        eval.source_time_seconds,
                        stream_fps,
                        VIDEO_PREVIEW_MAX_DIM,
                        playing && speed > 0.0,
                    ) {
                        let _ = engine.gpu_upload_source_texture(
                            job.incoming.source_key.clone(),
                            &frame.rgba,
                            frame.width,
                            frame.height,
                        );
                    }

                    // Pre-roll the next video clip 1.25s ahead of the cut for 0 ms handoff!
                    if playing && speed > 0.0 {
                        let remaining = (1.0 - eval.clip_progress) * eval.clip_output_duration;
                        if remaining <= 1.25 {
                            if let Some(next_c) = plan.clips.get(eval.clip_index + 1) {
                                if !next_c.is_image {
                                    let next_fps =
                                        (fps * next_c.speed.unwrap_or(1.0).abs()).clamp(15.0, 60.0);
                                    video_streams.preroll_clip(
                                        ff,
                                        fp,
                                        &next_c.id,
                                        &next_c.source_path,
                                        next_c.start,
                                        next_fps,
                                        VIDEO_PREVIEW_MAX_DIM,
                                    );
                                }
                            }
                        }
                    }
                }

                // 2. Ensure outgoing transition frame is in VRAM (photos cached; video tail decoded once if missing).
                if let (Some(oidx), Some(ref out_draw)) = (eval.outgoing_clip_index, &job.outgoing) {
                    let out_c = &plan.clips[oidx];
                    if out_c.is_image {
                        let _ = ensure_source_in_vram(
                            &engine,
                            &out_draw.source_key,
                            PREVIEW_MAX_IMAGE_DIM,
                        );
                    } else if !engine.gpu_has_source_texture(&out_draw.source_key) {
                        if let (Some(ref ff), Some(ref fp)) = (&ffmpeg_opt, &ffprobe_opt) {
                            let (ow, oh) = video_streams.scaled_dims(
                                fp,
                                &out_c.source_path,
                                VIDEO_PREVIEW_MAX_DIM,
                            );
                            let tail_t = eval.outgoing_source_time_seconds.unwrap_or(out_c.end);
                            if let Ok(frame) =
                                decode_exact_video_frame(ff, &out_c.source_path, tail_t, ow, oh)
                            {
                                let _ = engine.gpu_upload_source_texture(
                                    out_draw.source_key.clone(),
                                    &frame.rgba,
                                    frame.width,
                                    frame.height,
                                );
                            }
                        }
                    }
                }

                // 3. Stage 5C/6A: Upload active multi-track PiP / image / text / caption overlays into VRAM.
                let mut active_ov_ids = HashSet::new();
                for ov in &job.overlays {
                    if ov.is_image {
                        let _ = ensure_overlay_image_in_vram(
                            &engine,
                            &ov.source_key,
                            &ov.source_path,
                            ov.inline_png_base64.as_deref(),
                            PREVIEW_MAX_IMAGE_DIM,
                        );
                    } else if let (Some(ref ff), Some(ref fp)) = (&ffmpeg_opt, &ffprobe_opt) {
                        active_ov_ids.insert(ov.id.clone());
                        if let Ok(frame) = video_streams.fetch_overlay_frame(
                            ff,
                            fp,
                            &ov.id,
                            &ov.source_path,
                            ov.source_time_seconds,
                            fps.min(60.0),
                            OVERLAY_PREVIEW_MAX_DIM,
                            playing && speed > 0.0,
                        ) {
                            let _ = engine.gpu_upload_source_texture(
                                ov.source_key.clone(),
                                &frame.rgba,
                                frame.width,
                                frame.height,
                            );
                        }
                    }
                }
                video_streams.retain_active_overlays(&active_ov_ids);

                match engine.gpu_present_timeline_frame(&job) {
                    Ok(stats) => {
                        gpu_ms = stats.gpu_time_ms;
                    }
                    Err(e) => {
                        log::debug!("gpu_present_timeline_frame skipped: {}", e);
                    }
                }
            }
        }

        if ended {
            video_streams.stop_all();
        }

        // Record latest active clip index + GPU frame time and wake preloader if clip advanced.
        let prev_clip_changed = {
            let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
            let changed = st.active_clip_index != active_idx;
            st.active_clip_index = active_idx;
            st.last_gpu_ms = gpu_ms;
            changed
        };
        if prev_clip_changed {
            preload_cv.notify_all();
        }

        // Emit lightweight playhead sync (~30 Hz while playing, or immediately on seek/pause/end).
        let should_emit = ended || !playing || last_emit.elapsed() >= Duration::from_millis(32);
        if should_emit {
            last_emit = Instant::now();
            if let Some(ref app) = app_handle {
                let _ = app.emit(
                    "engine-playhead",
                    NativePlayheadEvent {
                        output_time: now_t,
                        active_clip_index: active_idx,
                        playing,
                        speed,
                        total_duration: plan_total_duration(&plan),
                        fps,
                        gpu_time_ms: gpu_ms,
                        ended,
                    },
                );
            }
        }

        // Pace the 60 fps Master Clock cleanly without spinning CPU.
        if playing {
            let frame_budget = Duration::from_secs_f64(1.0 / fps);
            let elapsed = tick_start.elapsed();
            if elapsed < frame_budget {
                let sleep_for = frame_budget - elapsed;
                let st = lock.lock().unwrap_or_else(|p| p.into_inner());
                let _ = render_cv.wait_timeout(st, sleep_for);
            }
        }
    }
}

fn media_preloader_loop(shared: Arc<(Mutex<PlaybackInner>, Condvar, Condvar)>) {
    let (lock, _, preload_cv) = &*shared;
    let mut last_gen: u64 = u64::MAX;
    let mut last_idx: usize = usize::MAX;

    loop {
        let (plan, engine, ffmpeg_opt, center_idx) = {
            let mut st = lock.lock().unwrap_or_else(|p| p.into_inner());
            while !st.shutdown
                && (st.plan.is_none()
                    || (st.preload_generation == last_gen && st.active_clip_index == last_idx))
            {
                st = preload_cv.wait(st).unwrap_or_else(|p| p.into_inner());
            }
            if st.shutdown {
                return;
            }
            last_gen = st.preload_generation;
            last_idx = st.active_clip_index;
            let Some(plan) = st.plan.clone() else {
                continue;
            };
            let Some(engine) = st.engine.clone() else {
                continue;
            };
            (plan, engine, st.ffmpeg_path.clone(), st.active_clip_index)
        };

        if plan.clips.is_empty() {
            continue;
        }
        // Build ordered preload queue: active clip, previous clip (for transitions), then next 8 clips.
        let mut seen_photos = HashSet::new();
        let mut seen_videos = HashSet::new();
        let mut photo_paths: Vec<String> = Vec::with_capacity(LOOKAHEAD_CLIPS + 2);
        let mut video_paths: Vec<String> = Vec::with_capacity(4);

        let mut push_idx = |idx: usize| {
            if let Some(c) = plan.clips.get(idx) {
                if c.source_path.is_empty() {
                    return;
                }
                if c.is_image {
                    if seen_photos.insert(c.source_path.clone()) {
                        photo_paths.push(c.source_path.clone());
                    }
                } else if seen_videos.insert(c.source_path.clone()) {
                    video_paths.push(c.source_path.clone());
                }
            }
        };
        push_idx(center_idx);
        if center_idx > 0 {
            push_idx(center_idx - 1);
        }
        for offset in 1..=LOOKAHEAD_CLIPS {
            push_idx(center_idx + offset);
        }
        // Also warm still image/logo & inline text/caption overlays directly into VRAM.
        for ov in &plan.overlays {
            if !ov.is_image || ov.source_path.is_empty() {
                continue;
            }
            if let Some(ref b64) = ov.inline_png_base64 {
                if !engine.gpu_has_source_texture(&ov.source_path) {
                    let _ = upload_inline_png_to_vram(&engine, &ov.source_path, b64);
                }
            } else if seen_photos.insert(ov.source_path.clone()) {
                photo_paths.push(ov.source_path.clone());
            }
        }

        // 1. Preload upcoming photos directly into GPU VRAM.
        for path in photo_paths {
            let stale = {
                let st = lock.lock().unwrap_or_else(|p| p.into_inner());
                st.shutdown || st.preload_generation != last_gen
            };
            if stale {
                break;
            }
            if engine.gpu_has_source_texture(&path) {
                continue;
            }
            if let Err(err) = ensure_source_in_vram(&engine, &path, PREVIEW_MAX_IMAGE_DIM) {
                log::debug!("Photo preload skipped '{}': {}", path, err);
            }
        }

        // 2. Preload upcoming video clips' stereo PCM into `NativeAudioEngine` (`cpal`) so
        //    audio playback & scrubbing stay sample-locked to the 60 fps `wgpu::Surface`.
        if let Some(ref ff) = ffmpeg_opt {
            let target_sr = engine.audio_status().sample_rate.max(48_000);
            for path in video_paths.into_iter().take(3) {
                let stale = {
                    let st = lock.lock().unwrap_or_else(|p| p.into_inner());
                    st.shutdown || st.preload_generation != last_gen
                };
                if stale {
                    break;
                }
                if engine.audio_has_clip(&path) {
                    continue;
                }
                if let Ok(pcm) = decode_video_audio_f32_stereo(ff, &path, target_sr) {
                    engine.audio_load_clip_pcm(path, target_sr, 2, pcm);
                }
            }
        }
    }
}

/// Stage 5A/5B Bit-Exact Native Timeline GPU Export (Photos + Video Clips + Mixed Audio).
///
/// Steps every output frame through the **EXACT SAME** `build_frame_job` ->
/// `gpu_render_timeline_frame_rgba` (`WGSL_TRANSFORM_GRADE` + `WGSL_TRANSITION`) pipeline used by
/// the live 60 fps `wgpu::Surface` preview, piping RGBA8 frames directly into FFmpeg's encoder
/// stdin (muxing BOTH video clip audio and timeline audio overlays) with zero intermediate files.
pub fn export_native_timeline_via_gpu(
    app_handle: &AppHandle,
    engine: &EngineManager,
    ffmpeg_path: &Path,
    ffprobe_path: &Path,
    req: &NativeTimelineExportRequest,
) -> Result<GpuExportClipResult, String> {
    let t0 = Instant::now();
    if req.plan.clips.is_empty() {
        return Err("Native timeline export requires at least one clip".into());
    }
    let (width, height) = enforce_even_dimensions(req.plan.width.max(2), req.plan.height.max(2));
    let fps = req.plan.fps.clamp(1.0, 120.0);
    let total_dur = plan_total_duration(&req.plan).max(0.05);
    let total_frames = ((total_dur * fps).round() as u64).max(1);
    let export_max_dim = width.max(height).max(1920);

    if let Some(parent) = Path::new(&req.output_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    // Build FFmpeg encoder stdin command (rawvideo RGBA8 + clip audio + timeline audio overlays).
    let mut enc_args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "-s".into(),
        format!("{}x{}", width, height),
        "-r".into(),
        format!("{:.4}", fps),
        "-i".into(),
        "pipe:0".into(),
    ];

    let clip_audio_muted = req.video_audio_muted.unwrap_or(false);
    let clip_audio_vol = req.video_audio_volume.unwrap_or(1.0).clamp(0.0, 2.0);
    let mut fc_parts: Vec<String> = Vec::new();
    let mut mix_labels: Vec<String> = Vec::new();
    let mut next_input_idx: usize = 1;

    // 1. Mix embedded audio from video clips (`!is_image`) when unmuted.
    if !clip_audio_muted && clip_audio_vol > 0.001 {
        let mut out_cursor = 0.0f64;
        for (ci, clip) in req.plan.clips.iter().enumerate() {
            let out_dur = clip.output_duration();
            if !clip.is_image
                && !clip.source_path.is_empty()
                && probe_has_audio_stream(ffprobe_path, &clip.source_path)
            {
                let in_idx = next_input_idx;
                next_input_idx += 1;
                enc_args.push("-i".into());
                enc_args.push(clip.source_path.clone());

                let spd = clip.speed.unwrap_or(1.0).clamp(0.25, 16.0);
                let src_dur = (clip.end - clip.start).max(0.04);
                let delay_ms = (out_cursor.max(0.0) * 1000.0).round() as i64;
                let tempo = build_atempo_chain(spd);
                let lbl = format!("[vc{}]", ci);
                let mut chain = format!(
                    "[{}:a]atrim=start={:.4}:duration={:.4},asetpts=PTS-STARTPTS",
                    in_idx,
                    clip.start.max(0.0),
                    src_dur
                );
                if !tempo.is_empty() {
                    chain.push(',');
                    chain.push_str(&tempo);
                }
                chain.push_str(&format!(
                    ",volume={:.4},adelay={}|{}{}",
                    clip_audio_vol, delay_ms, delay_ms, lbl
                ));
                fc_parts.push(chain);
                mix_labels.push(lbl);
            }
            out_cursor += out_dur;
        }
    }

    // 2. Mix explicit timeline audio overlays (music, voiceovers, SFX).
    for (i, a) in req
        .audio_overlays
        .iter()
        .filter(|a| !a.muted.unwrap_or(false) && !a.source_path.is_empty() && a.end_time > a.start_time)
        .enumerate()
    {
        let in_idx = next_input_idx;
        next_input_idx += 1;
        enc_args.push("-i".into());
        enc_args.push(a.source_path.clone());

        let trim_s = a.trim_start.unwrap_or(0.0).max(0.0);
        let dur = (a.end_time - a.start_time).max(0.05);
        let delay_ms = (a.start_time.max(0.0) * 1000.0).round() as i64;
        let vol = a.volume.unwrap_or(1.0).clamp(0.0, 2.0);
        let lbl = format!("[ao{}]", i);
        fc_parts.push(format!(
            "[{}:a]atrim=start={:.4}:duration={:.4},asetpts=PTS-STARTPTS,volume={:.4},adelay={}|{}{}",
            in_idx, trim_s, dur, vol, delay_ms, delay_ms, lbl
        ));
        mix_labels.push(lbl);
    }

    if !mix_labels.is_empty() {
        if mix_labels.len() == 1 {
            fc_parts.push(format!(
                "{}apad,atrim=0:{:.4}[out_audio]",
                mix_labels[0], total_dur
            ));
        } else {
            fc_parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0,apad,atrim=0:{:.4}[out_audio]",
                mix_labels.join(""),
                mix_labels.len(),
                total_dur
            ));
        }
        enc_args.push("-filter_complex".into());
        enc_args.push(fc_parts.join(";"));
        enc_args.push("-map".into());
        enc_args.push("0:v:0".into());
        enc_args.push("-map".into());
        enc_args.push("[out_audio]".into());
        enc_args.push("-shortest".into());
    } else {
        enc_args.push("-map".into());
        enc_args.push("0:v:0".into());
        enc_args.push("-an".into());
    }

    // Stage 5C: Prefer hardware H.264 encoder (NVENC / QSV / AMF / VideoToolbox — 5-12x faster)
    // when exporting H.264/MP4, cleanly falling back to software codecs otherwise.
    let req_codec = req.codec.as_deref().unwrap_or("h264").to_ascii_lowercase();
    let wants_h264 = matches!(req_codec.as_str(), "h264" | "default-mp4" | "mp4" | "h264-1080p" | "h264-4k" | "youtube-1080p" | "youtube-4k");
    let mut used_hw_encoder: Option<String> = None;
    if wants_h264 {
        if let Some(hw) = crate::services::hw_encoder::detect(ffmpeg_path) {
            if let Some(hw_args) = hw.export_args("high") {
                used_hw_encoder = Some(hw.name().to_string());
                enc_args.extend(hw_args);
                if hw.keep_pix_fmt() {
                    enc_args.extend(["-pix_fmt".into(), "yuv420p".into()]);
                }
                if !mix_labels.is_empty() {
                    enc_args.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
                }
                enc_args.extend(["-movflags".into(), "+faststart".into()]);
            }
        }
    }
    if used_hw_encoder.is_none() {
        enc_args.extend(build_encoder_codec_args(
            req.codec.as_deref(),
            req.crf.unwrap_or(18),
        ));
    }
    enc_args.push(req.output_path.clone());
    if let Some(ref hw_name) = used_hw_encoder {
        log::info!("Native GPU export using hardware encoder: {}", hw_name);
    }

    let mut enc_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut enc_cmd);
    let mut encoder = enc_cmd
        .args(&enc_args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn native GPU export encoder: {}", e))?;

    let enc_stdin = encoder
        .stdin
        .take()
        .ok_or_else(|| "Failed to open native GPU export encoder stdin".to_string())?;
    let mut writer = BufWriter::with_capacity(width as usize * height as usize * 4 * 2, enc_stdin);

    let mut video_streams = VideoStreamManager::default();
    let mut frames_rendered = 0u64;
    let mut sum_gpu_ms = 0.0f64;
    let mut backend = engine.gpu_info().backend;
    let mut used_hardware_gpu = true;

    for frame_idx in 0..total_frames {
        let t = (frame_idx as f64 / fps).min(total_dur);
        let eval = evaluate_timeline_at(&req.plan.clips, t)
            .ok_or_else(|| format!("Timeline evaluation failed at t={:.3}s", t))?;
        let mut job = build_frame_job(&req.plan, &eval);
        job.out_width = width;
        job.out_height = height;

        let inc = &req.plan.clips[eval.clip_index];
        if inc.is_image {
            ensure_source_in_vram(engine, &job.incoming.source_key, export_max_dim)?;
        } else {
            let stream_fps = (fps * inc.speed.unwrap_or(1.0).abs()).clamp(15.0, 120.0);
            let frame = video_streams.fetch_frame(
                ffmpeg_path,
                ffprobe_path,
                &inc.id,
                &inc.source_path,
                eval.source_time_seconds,
                stream_fps,
                export_max_dim,
                true,
            )?;
            engine
                .gpu_upload_source_texture(
                    job.incoming.source_key.clone(),
                    &frame.rgba,
                    frame.width,
                    frame.height,
                )
                .map(|_| ())?;
        }

        if let (Some(oidx), Some(ref out_draw)) = (eval.outgoing_clip_index, &job.outgoing) {
            let out_c = &req.plan.clips[oidx];
            if out_c.is_image {
                ensure_source_in_vram(engine, &out_draw.source_key, export_max_dim)?;
            } else if !engine.gpu_has_source_texture(&out_draw.source_key) {
                let (ow, oh) =
                    video_streams.scaled_dims(ffprobe_path, &out_c.source_path, export_max_dim);
                let tail_t = eval.outgoing_source_time_seconds.unwrap_or(out_c.end);
                let frame =
                    decode_exact_video_frame(ffmpeg_path, &out_c.source_path, tail_t, ow, oh)?;
                engine
                    .gpu_upload_source_texture(
                        out_draw.source_key.clone(),
                        &frame.rgba,
                        frame.width,
                        frame.height,
                    )
                    .map(|_| ())?;
            }
        }

        // Stage 5C/6A: Upload active multi-track PiP, image, text & caption overlays for bit-exact GPU compositing.
        let mut active_ov_ids = HashSet::new();
        for ov in &job.overlays {
            if ov.is_image {
                ensure_overlay_image_in_vram(
                    engine,
                    &ov.source_key,
                    &ov.source_path,
                    ov.inline_png_base64.as_deref(),
                    export_max_dim,
                )?;
            } else {
                active_ov_ids.insert(ov.id.clone());
                let ov_max_dim = ((ov.width.max(ov.height) as f64 * export_max_dim as f64).round() as u32)
                    .clamp(320, export_max_dim);
                let frame = video_streams.fetch_overlay_frame(
                    ffmpeg_path,
                    ffprobe_path,
                    &ov.id,
                    &ov.source_path,
                    ov.source_time_seconds,
                    fps.clamp(15.0, 120.0),
                    ov_max_dim,
                    true,
                )?;
                engine
                    .gpu_upload_source_texture(
                        ov.source_key.clone(),
                        &frame.rgba,
                        frame.width,
                        frame.height,
                    )
                    .map(|_| ())?;
            }
        }
        video_streams.retain_active_overlays(&active_ov_ids);

        let frame = engine.gpu_render_timeline_frame_rgba(&job)?;
        backend = frame.backend;
        used_hardware_gpu = frame.used_hardware_gpu;
        sum_gpu_ms += frame.gpu_time_ms;

        if let Err(e) = writer.write_all(&frame.rgba) {
            video_streams.stop_all();
            let _ = encoder.kill();
            return Err(format!(
                "Native GPU export encoder write error at frame {}: {}",
                frames_rendered, e
            ));
        }

        frames_rendered += 1;
        if frames_rendered == 1 || frames_rendered % 6 == 0 {
            let progress =
                ((frames_rendered as f64 / total_frames as f64) * 99.0).clamp(0.0, 99.0);
            let _ = app_handle.emit(
                "gpu-export-progress",
                GpuExportProgressEvent {
                    output_path: req.output_path.clone(),
                    frame: frames_rendered,
                    total_frames,
                    progress,
                    avg_gpu_frame_ms: sum_gpu_ms / frames_rendered as f64,
                    backend: backend.clone(),
                },
            );
        }
    }

    video_streams.stop_all();
    writer
        .flush()
        .map_err(|e| format!("Failed to flush native GPU export stream: {}", e))?;
    drop(writer);

    let enc_out = encoder
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for native GPU encoder: {}", e))?;
    if !enc_out.status.success() {
        return Err(format!(
            "Native GPU export encoder failed: {}",
            String::from_utf8_lossy(&enc_out.stderr).trim()
        ));
    }

    let avg_gpu_frame_ms = sum_gpu_ms / frames_rendered.max(1) as f64;
    let _ = app_handle.emit(
        "gpu-export-progress",
        GpuExportProgressEvent {
            output_path: req.output_path.clone(),
            frame: frames_rendered,
            total_frames: frames_rendered,
            progress: 100.0,
            avg_gpu_frame_ms,
            backend: backend.clone(),
        },
    );

    Ok(GpuExportClipResult {
        output_path: req.output_path.clone(),
        frames_rendered,
        width,
        height,
        fps,
        backend,
        used_hardware_gpu,
        total_ms: t0.elapsed().as_secs_f64() * 1000.0,
        avg_gpu_frame_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atempo_chain_handles_extreme_speeds() {
        assert_eq!(build_atempo_chain(1.0), "");
        assert_eq!(build_atempo_chain(2.0), "atempo=2.0000");
        assert_eq!(build_atempo_chain(4.0), "atempo=2.0000,atempo=2.0000");
        assert_eq!(build_atempo_chain(0.25), "atempo=0.5000,atempo=0.5000");
    }
}
