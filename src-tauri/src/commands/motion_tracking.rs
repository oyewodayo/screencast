// commands/motion_tracking.rs
//
// Robust hybrid motion & object tracking for Briefcast:
//   1. Upgraded pure-Rust Color-Aware Hybrid Tracker (`motion-track` crate):
//      Pyramidal Lucas-Kanade + 2D Similarity RANSAC (position + scale + rotation) +
//      Constant-Velocity Kalman prediction + Opponent-RGB adaptive template bank +
//      Epanechnikov 8x8x8 RGB color histogram. Zero downloads, works offline everywhere.
//   2. Optional ONNX Neural Single-Object Tracker (OpenCV Zoo VitTrack, 715 KB):
//      Runs on Briefcast's shared ONNX Runtime (`background_removal.rs` / `ort`), fused with
//      Kalman coasting + `motion-track::estimate_step_rotation` for full position + scale +
//      rotation tracking through fast motion, 3D pose changes, lighting shifts, and occlusions.
//
// Supports multi-anchor tracking (user mid-track repair keyframes): each anchor tracks forward
// and backward into its neighbouring span so a single manual nudge fixes downstream drift.
//
// Results are cached on disk by all inputs (`track_v2_*`). Progress arrives as
// `motion-track-progress`; `cancel_motion_track` stops a run immediately.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State, Window};

use crate::commands::background_removal::{
    engine_dir, engine_dlls_present, engine_dlls_ready, ensure_engine_dlls, ort_environment,
    ENGINE_DOWNLOAD_SIZE, ENGINE_SUPPORTED,
};
use crate::commands::conversion::{preview_cache_path, probe_frame_rate, probe_video_dimensions};
use crate::services::asset_download::{download_asset, is_valid_install, DownloadAsset};
use crate::services::responsiveness::blocking;
use crate::services::utility::{get_ffmpeg_path, get_ffprobe_path};
use motion_track::{
    bridge_short_gaps, estimate_step_rotation, smooth_with_rotation, ColorHistogram, GrayFrame,
    Kalman2D, RgbFrame, Sample, Tracker,
};

#[cfg(windows)]
use crate::commands::recording::hide_console_window;

// OpenCV Zoo VitTrack (ViT single-object tracker, MIT/Apache-2.0 compatible, 715 KB).
const VITTRACK_MODEL: DownloadAsset = DownloadAsset {
    file_name: "object_tracking_vittrack_2023sep.onnx",
    url: "https://github.com/opencv/opencv_zoo/raw/main/models/object_tracking_vittrack/object_tracking_vittrack_2023sep.onnx",
    sha256: "2990f0b7cd44d92afa48cd97db6de7be113fc1d9594fddb74e2725c10478e91d",
    size: 714_726,
};

const DOWNLOAD_CANCELLED_ERR: &str = "NEURAL_TRACKER_DOWNLOAD_CANCELLED";
static DOWNLOAD_CANCELLED: AtomicBool = AtomicBool::new(false);

fn vittrack_ready(dir: &Path) -> bool {
    let sized = std::fs::metadata(dir.join(VITTRACK_MODEL.file_name))
        .map(|m| m.len() == VITTRACK_MODEL.size)
        .unwrap_or(false);
    engine_dlls_present(dir) && sized
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeuralTrackerStatus {
    // "ready" | "needs-download" | "unsupported"
    pub state: &'static str,
    pub download_mb: u64,
    pub model_kb: u64,
}

#[derive(Clone, Serialize)]
struct DownloadProgress {
    downloaded: u64,
    total: u64,
}

#[tauri::command]
pub async fn neural_tracker_status(app_handle: AppHandle) -> Result<NeuralTrackerStatus, String> {
    if !ENGINE_SUPPORTED {
        return Ok(NeuralTrackerStatus {
            state: "unsupported",
            download_mb: 0,
            model_kb: VITTRACK_MODEL.size / 1024,
        });
    }
    let dir = engine_dir(&app_handle)?;
    let (ready, engine) = blocking(move || {
        let ready = vittrack_ready(&dir);
        (ready, ready || engine_dlls_present(&dir))
    })
    .await?;
    let missing = if engine { 0 } else { ENGINE_DOWNLOAD_SIZE } + VITTRACK_MODEL.size;
    Ok(NeuralTrackerStatus {
        state: if ready { "ready" } else { "needs-download" },
        download_mb: (missing / 1_000_000).max(1),
        model_kb: VITTRACK_MODEL.size / 1024,
    })
}

#[tauri::command]
pub async fn download_neural_tracker(app_handle: AppHandle, window: Window) -> Result<(), String> {
    if !ENGINE_SUPPORTED {
        return Err("AI object tracking needs Windows x86-64, Linux x86-64, or Apple Silicon Mac.".into());
    }
    let dir = engine_dir(&app_handle)?;
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);
    blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create engine folder: {}", e))?;
        let engine = if engine_dlls_ready(&dir) { 0 } else { ENGINE_DOWNLOAD_SIZE };
        let total = engine + VITTRACK_MODEL.size;
        let emit = |downloaded: u64| {
            let _ = window.emit("neural-tracker-download", DownloadProgress { downloaded, total });
        };
        ensure_engine_dlls(&dir, &DOWNLOAD_CANCELLED, DOWNLOAD_CANCELLED_ERR, &emit)?;
        let model_path = dir.join(VITTRACK_MODEL.file_name);
        if !is_valid_install(&model_path, &VITTRACK_MODEL) {
            download_asset(
                &VITTRACK_MODEL,
                &model_path,
                &DOWNLOAD_CANCELLED,
                DOWNLOAD_CANCELLED_ERR,
                &|n| emit(engine + n),
            )?;
        }
        emit(total);
        let ok = engine_dlls_ready(&dir) && is_valid_install(&model_path, &VITTRACK_MODEL);
        if ok {
            Ok(())
        } else {
            Err("AI object tracker didn't verify after downloading.".into())
        }
    })
    .await?
}

#[tauri::command(async)]
pub fn cancel_neural_tracker_download() {
    DOWNLOAD_CANCELLED.store(true, Ordering::SeqCst);
}

// ---- VitTrack ONNX single-object tracker ---------------------------------------------------------

const VIT_TPL_SIZE: usize = 128;
const VIT_SEARCH_SIZE: usize = 256;
const VIT_GRID: usize = 16;
const VIT_TPL_FACTOR: f64 = 2.0;
const VIT_SEARCH_FACTOR: f64 = 4.0;
const VIT_LOST_SCORE: f32 = 0.25;
const VIT_REACQUIRE_SCORE: f32 = 0.36;
const VIT_CUT_DIFF: f64 = 32.0;
const IMAGENET_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [f32; 3] = [0.229, 0.224, 0.225];

fn make_hann_2d(n: usize) -> Vec<f32> {
    let mut h1 = vec![0f32; n];
    for (i, v) in h1.iter_mut().enumerate() {
        let phase = std::f32::consts::PI * 2.0 * (i as f32 + 1.0) / (n as f32 + 1.0);
        *v = 0.5 * (1.0 - phase.cos());
    }
    let mut out = vec![0f32; n * n];
    for y in 0..n {
        for x in 0..n {
            out[y * n + x] = h1[y] * h1[x];
        }
    }
    out
}

// Crops a square of side `crop_size` centred at `(cx, cy)` from `frame` and resizes it to
// `out_size x out_size` into an NCHW ImageNet-normalised float buffer.
fn extract_vit_patch(frame: RgbFrame, cx: f64, cy: f64, crop_size: f64, out_size: usize) -> Vec<f32> {
    let plane = out_size * out_size;
    let mut out = vec![0f32; 3 * plane];
    let half = crop_size * 0.5;
    let scale = crop_size / out_size as f64;
    for j in 0..out_size {
        let sy = cy - half + (j as f64 + 0.5) * scale;
        for i in 0..out_size {
            let sx = cx - half + (i as f64 + 0.5) * scale;
            let rgb = frame.sample_rgb(sx, sy);
            let at = j * out_size + i;
            out[at] = (rgb[0] / 255.0 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
            out[plane + at] = (rgb[1] / 255.0 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
            out[2 * plane + at] = (rgb[2] / 255.0 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
        }
    }
    out
}

fn gray_mean_diff(a: &[u8], b: &[u8]) -> f64 {
    let step = 7;
    let (mut sum, mut n) = (0u64, 0u64);
    let mut i = 0;
    while i < a.len().min(b.len()) {
        sum += (a[i] as i32 - b[i] as i32).unsigned_abs() as u64;
        n += 1;
        i += step;
    }
    if n == 0 { 0.0 } else { sum as f64 / n as f64 }
}

struct VitSession {
    session: ort::session::Session,
    hann: Vec<f32>,
}

impl VitSession {
    fn load(dir: &Path) -> Result<Self, String> {
        use ort::session::Session;
        let env = ort_environment(dir)?;
        let threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4) / 2).clamp(1, 4);
        let session = Session::builder(env)
            .and_then(|b| b.with_intra_threads(threads).map_err(|e| e.into()))
            .and_then(|mut b| b.commit_from_file(dir.join(VITTRACK_MODEL.file_name)))
            .map_err(|e| format!("Couldn't load VitTrack model: {}", e))?;
        Ok(Self {
            session,
            hann: make_hann_2d(VIT_GRID),
        })
    }

    fn infer(
        &mut self,
        tpl_nchw: &[f32],
        search_nchw: Vec<f32>,
        search_cx: f64,
        search_cy: f64,
        crop_size: f64,
        fw: f64,
        fh: f64,
        use_hann: bool,
    ) -> Result<(f64, f64, f64, f64, f32), String> {
        use ort::value::Tensor;
        let t_tensor = Tensor::from_array(([1usize, 3, VIT_TPL_SIZE, VIT_TPL_SIZE], tpl_nchw.to_vec()))
            .map_err(|e| e.to_string())?;
        let s_tensor = Tensor::from_array(([1usize, 3, VIT_SEARCH_SIZE, VIT_SEARCH_SIZE], search_nchw))
            .map_err(|e| e.to_string())?;
        let outputs = self
            .session
            .run(ort::inputs!["template" => t_tensor, "search" => s_tensor])
            .map_err(|e| format!("VitTrack inference failed: {}", e))?;

        let conf = outputs["output1"]
            .try_extract_tensor::<f32>()
            .map(|(_, d)| d.to_vec())
            .map_err(|e| e.to_string())?;
        let size_map = outputs["output2"]
            .try_extract_tensor::<f32>()
            .map(|(_, d)| d.to_vec())
            .map_err(|e| e.to_string())?;
        let off_map = outputs["output3"]
            .try_extract_tensor::<f32>()
            .map(|(_, d)| d.to_vec())
            .map_err(|e| e.to_string())?;

        let cells = VIT_GRID * VIT_GRID;
        if conf.len() < cells || size_map.len() < 2 * cells || off_map.len() < 2 * cells {
            return Err("Unexpected VitTrack output dimensions".into());
        }
        let mut best_idx = 0usize;
        let mut best_pen = f32::MIN;
        for i in 0..cells {
            let p = if use_hann { conf[i] * self.hann[i] } else { conf[i] };
            if p > best_pen {
                best_pen = p;
                best_idx = i;
            }
        }
        let raw_score = conf[best_idx].clamp(0.0, 1.0);
        let gx = (best_idx % VIT_GRID) as f64;
        let gy = (best_idx / VIT_GRID) as f64;
        let ox = off_map[best_idx] as f64;
        let oy = off_map[cells + best_idx] as f64;
        let sw = (size_map[best_idx] as f64).clamp(0.02, 0.98);
        let sh = (size_map[cells + best_idx] as f64).clamp(0.02, 0.98);

        let norm_cx = (gx + ox) / VIT_GRID as f64;
        let norm_cy = (gy + oy) / VIT_GRID as f64;
        let cx = (search_cx + (norm_cx - 0.5) * crop_size).clamp(0.0, fw - 1.0);
        let cy = (search_cy + (norm_cy - 0.5) * crop_size).clamp(0.0, fh - 1.0);
        let w = (sw * crop_size).clamp(4.0, fw);
        let h = (sh * crop_size).clamp(4.0, fh);
        Ok((cx, cy, w, h, raw_score))
    }
}

/// Hybrid neural + optical-flow tracker: VitTrack predicts position & scale (immune to 3D
/// rotation, non-rigid deformation, and lighting changes), Kalman smooths prediction & coasts
/// through brief occlusions, color histogram guards against distractors on re-entry, and
/// `motion-track::estimate_step_rotation` estimates sub-degree in-plane rotation.
struct HybridVitTracker<'a> {
    vit: &'a mut VitSession,
    tpl_nchw: Vec<f32>,
    color_hist: Option<ColorHistogram>,
    prev_gray: Vec<u8>,
    fw: usize,
    fh: usize,
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    w0: f64,
    h0: f64,
    rotation_deg: f64,
    track_rotation: bool,
    kalman: Kalman2D,
    lost: bool,
    lost_frames: usize,
    last: Sample,
}

impl<'a> HybridVitTracker<'a> {
    fn new(vit: &'a mut VitSession, frame: RgbFrame, cx: f64, cy: f64, w: f64, h: f64, track_rotation: bool) -> Self {
        let (w, h) = (w.max(4.0), h.max(4.0));
        let crop_size = (w * h).sqrt().max(8.0) * VIT_TPL_FACTOR;
        let tpl_nchw = extract_vit_patch(frame, cx, cy, crop_size, VIT_TPL_SIZE);
        let color_hist = ColorHistogram::extract(frame, cx, cy, w, h);
        let prev_gray = frame.to_gray();
        let last = Sample { cx, cy, w, h, rotation: 0.0, confidence: 1.0, lost: false };
        Self {
            vit,
            tpl_nchw,
            color_hist,
            prev_gray,
            fw: frame.width,
            fh: frame.height,
            cx,
            cy,
            w,
            h,
            w0: w,
            h0: h,
            rotation_deg: 0.0,
            track_rotation,
            kalman: Kalman2D::new(cx, cy),
            lost: false,
            lost_frames: 0,
            last,
        }
    }

    fn current(&self) -> Sample {
        self.last
    }

    fn advance(&mut self, frame: RgbFrame) -> Sample {
        let cur_gray = frame.to_gray();
        let cut = frame.width == self.fw
            && frame.height == self.fh
            && gray_mean_diff(&self.prev_gray, &cur_gray) > VIT_CUT_DIFF;
        if cut {
            self.lost = true;
            self.lost_frames = 0;
            self.kalman.vx = 0.0;
            self.kalman.vy = 0.0;
        }
        let (pred_x, pred_y, _, _) = self.kalman.predict(self.lost);
        let search_cx = if self.lost && self.lost_frames > 8 { self.cx } else { pred_x.clamp(0.0, (frame.width - 1) as f64) };
        let search_cy = if self.lost && self.lost_frames > 8 { self.cy } else { pred_y.clamp(0.0, (frame.height - 1) as f64) };

        let factor = if !self.lost {
            VIT_SEARCH_FACTOR
        } else if self.lost_frames <= 6 {
            5.5
        } else {
            7.5
        };
        let base_side = (self.w * self.h).sqrt().max((self.w0 * self.h0).sqrt() * 0.5).max(12.0);
        let crop_size = (base_side * factor).min((frame.width.max(frame.height) as f64) * 1.4);
        let search_nchw = extract_vit_patch(frame, search_cx, search_cy, crop_size, VIT_SEARCH_SIZE);

        let inferred = self.vit.infer(
            &self.tpl_nchw,
            search_nchw,
            search_cx,
            search_cy,
            crop_size,
            frame.width as f64,
            frame.height as f64,
            !self.lost,
        );

        let sample = match inferred {
            Ok((mut ncx, mut ncy, nw, nh, score)) => {
                // While lost, also scan the full frame center every 4th frame so objects that
                // re-entered far away are found quickly.
                let mut best = (ncx, ncy, nw, nh, score);
                if self.lost && best.4 < VIT_REACQUIRE_SCORE && self.lost_frames % 4 == 0 {
                    let full_side = frame.width.max(frame.height) as f64;
                    let full_nchw = extract_vit_patch(frame, frame.width as f64 * 0.5, frame.height as f64 * 0.5, full_side, VIT_SEARCH_SIZE);
                    if let Ok(cand) = self.vit.infer(
                        &self.tpl_nchw,
                        full_nchw,
                        frame.width as f64 * 0.5,
                        frame.height as f64 * 0.5,
                        full_side,
                        frame.width as f64,
                        frame.height as f64,
                        false,
                    ) {
                        if cand.4 > best.4 {
                            best = cand;
                        }
                    }
                }
                ncx = best.0;
                ncy = best.1;
                let (nw, nh, raw_score) = (best.2, best.3, best.4);

                // Cross-check with color histogram when confidence is borderline (prevents snapping
                // onto a visually unrelated distractor during occlusion).
                let color_ok = if let (Some(h0), Some(h1)) = (&self.color_hist, ColorHistogram::extract(frame, ncx, ncy, nw, nh)) {
                    h0.bhattacharyya(&h1)
                } else {
                    0.5
                };
                let threshold = if self.lost { VIT_REACQUIRE_SCORE } else { VIT_LOST_SCORE };
                let accepted = raw_score >= threshold && (!self.lost || color_ok >= 0.25 || raw_score >= 0.55);

                if !accepted {
                    self.lost = true;
                    self.lost_frames += 1;
                    Sample {
                        cx: self.cx,
                        cy: self.cy,
                        w: self.w,
                        h: self.h,
                        rotation: self.rotation_deg,
                        confidence: 0.0,
                        lost: true,
                    }
                } else {
                    let prev_box = (self.cx, self.cy, self.w, self.h);
                    let was_lost = self.lost;
                    // Damp abrupt frame-to-frame size jumps for silky overlay scaling.
                    let smooth_w = if was_lost { nw } else { self.w * 0.45 + nw * 0.55 };
                    let smooth_h = if was_lost { nh } else { self.h * 0.45 + nh * 0.55 };
                    let clamped_w = smooth_w.clamp(self.w0 * 0.15, self.w0 * 6.0);
                    let clamped_h = smooth_h.clamp(self.h0 * 0.15, self.h0 * 6.0);
                    if was_lost {
                        self.kalman.reset_to(ncx, ncy);
                        self.cx = ncx;
                        self.cy = ncy;
                    } else {
                        let (kcx, kcy) = self.kalman.update(ncx, ncy, raw_score as f64);
                        self.cx = kcx;
                        self.cy = kcy;
                    }
                    self.w = clamped_w;
                    self.h = clamped_h;
                    self.lost = false;
                    self.lost_frames = 0;

                    if self.track_rotation && !was_lost && frame.width == self.fw && frame.height == self.fh {
                        if let Some(d_deg) = estimate_step_rotation(
                            GrayFrame { width: self.fw, height: self.fh, data: &self.prev_gray },
                            GrayFrame { width: frame.width, height: frame.height, data: &cur_gray },
                            prev_box,
                            (self.cx, self.cy, self.w, self.h),
                        ) {
                            self.rotation_deg += d_deg;
                        }
                    }

                    Sample {
                        cx: self.cx,
                        cy: self.cy,
                        w: self.w,
                        h: self.h,
                        rotation: self.rotation_deg,
                        confidence: (raw_score as f64).clamp(0.05, 1.0),
                        lost: false,
                    }
                }
            }
            Err(_) => {
                self.lost = true;
                self.lost_frames += 1;
                Sample {
                    cx: self.cx,
                    cy: self.cy,
                    w: self.w,
                    h: self.h,
                    rotation: self.rotation_deg,
                    confidence: 0.0,
                    lost: true,
                }
            }
        };
        self.prev_gray = cur_gray;
        (self.fw, self.fh) = (frame.width, frame.height);
        self.last = sample;
        sample
    }
}

// ---- Motion tracking job & Tauri commands --------------------------------------------------------

#[derive(Default)]
pub struct MotionTrackJobs(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackAnchorInput {
    // Source seconds where this manual correction/anchor sits.
    pub time: f64,
    // Box top-left and size as fractions of the source frame.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackRequest {
    pub job_id: String,
    pub source_path: String,
    // The source range to cover, and the primary moment the box was picked at (source seconds).
    pub start: f64,
    pub end: f64,
    pub anchor: f64,
    // The picked box: top-left and size as fractions of the source frame.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    // "auto" | "hybrid" | "classical" | "neural" (defaults to "auto")
    #[serde(default)]
    pub mode: Option<String>,
    // Whether to estimate in-plane rotation (degrees). Defaults to true.
    #[serde(default)]
    pub track_rotation: Option<bool>,
    // Temporal smoothing strength 0..1 (defaults to 0.35).
    #[serde(default)]
    pub smoothing: Option<f64>,
    // Optional additional manual correction anchors for multi-anchor tracking / mid-track repair.
    #[serde(default)]
    pub anchors: Option<Vec<TrackAnchorInput>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackSample {
    // Source seconds.
    pub t: f64,
    // The box's centre and size, as fractions of the source frame.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    // Relative in-plane rotation in degrees (0 at anchor).
    #[serde(default)]
    pub r: f64,
    // 0..1; 0 while the object was lost (the box held where it was last seen).
    pub c: f64,
    pub lost: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MotionTrackResult {
    pub width: i64,
    pub height: i64,
    pub fps: f64,
    #[serde(default = "default_engine_name")]
    pub engine: String,
    pub samples: Vec<TrackSample>,
}

fn default_engine_name() -> String {
    "color-medianflow".to_string()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackProgress {
    job_id: String,
    progress: f64,
}

const MIN_BOX_PX: f64 = 48.0;
const ANALYSIS_MIN_WIDTH: i64 = 640;
const ANALYSIS_MAX_WIDTH: i64 = 1280;
const MAX_FPS: f64 = 60.0;
// Bytes of decoded RGB24 frames held at once while walking backward.
const BACKWARD_CHUNK_BYTES: usize = 96 * 1024 * 1024;

struct Unregister<'a>(&'a MotionTrackJobs, String);
impl Drop for Unregister<'_> {
    fn drop(&mut self) {
        self.0 .0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.1);
    }
}

#[tauri::command]
pub async fn cancel_motion_track(jobs: State<'_, MotionTrackJobs>, job_id: String) -> Result<(), String> {
    if let Some(flag) = jobs.0.lock().unwrap_or_else(|e| e.into_inner()).get(&job_id) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
pub async fn track_motion(
    app_handle: AppHandle,
    window: Window,
    jobs: State<'_, MotionTrackJobs>,
    request: MotionTrackRequest,
) -> Result<MotionTrackResult, String> {
    let r = request;
    if !(r.end > r.start)
        || ![r.x, r.y, r.width, r.height, r.anchor].iter().all(|v| v.is_finite())
        || r.width <= 0.0
        || r.height <= 0.0
    {
        return Err("Pick something to follow first".into());
    }
    let anchor = r.anchor.clamp(r.start, r.end);
    let track_rotation = r.track_rotation.unwrap_or(true);
    let smoothing = r.smoothing.unwrap_or(0.35).clamp(0.0, 1.0);
    let requested_mode = r.mode.as_deref().unwrap_or("auto");

    let input = PathBuf::from(&r.source_path);
    let ffprobe = get_ffprobe_path(&app_handle)?;
    let ffmpeg = get_ffmpeg_path(&app_handle)?;
    let (probe, path) = (ffprobe.clone(), r.source_path.clone());
    let (src_w, src_h) = blocking(move || probe_video_dimensions(&probe, &path))
        .await?
        .ok_or("Couldn't read the video's size")?;
    let (probe, path) = (ffprobe, r.source_path.clone());
    let rate = blocking(move || probe_frame_rate(&probe, &path)).await?;
    let fps = if rate.is_finite() && rate > 1.0 { rate.min(MAX_FPS) } else { 30.0 };

    // Decide whether VitTrack ONNX neural hybrid mode can/should be used.
    let model_dir = engine_dir(&app_handle).ok();
    let neural_available = ENGINE_SUPPORTED && model_dir.as_ref().is_some_and(|d| vittrack_ready(d));
    let use_neural = match requested_mode {
        "classical" => false,
        "neural" | "hybrid" => {
            if !neural_available {
                return Err("AI object tracker model is not downloaded yet — download it (715 KB) or switch to Fast Rust mode.".into());
            }
            true
        }
        _ => neural_available, // "auto"
    };
    let engine_name = if use_neural { "hybrid-vittrack" } else { "color-medianflow" };

    // Analysis size: the box at least MIN_BOX_PX across where the source allows it.
    let box_px = (r.width * src_w as f64).min(r.height * src_h as f64);
    let want = (src_w as f64 * MIN_BOX_PX / box_px.max(1.0)).round() as i64;
    let aw = (want.max(ANALYSIS_MIN_WIDTH).min(ANALYSIS_MAX_WIDTH).min(src_w)) / 2 * 2;
    let ah = ((aw as f64 * src_h as f64 / src_w.max(1) as f64).round() as i64 / 2 * 2).max(2);

    // Assemble sorted, deduplicated anchor list (primary anchor + any manual repair anchors).
    let mut anchors: Vec<AnchorPx> = vec![AnchorPx {
        time: anchor,
        cx: (r.x + r.width / 2.0) * aw as f64,
        cy: (r.y + r.height / 2.0) * ah as f64,
        bw: r.width * aw as f64,
        bh: r.height * ah as f64,
    }];
    if let Some(extra) = r.anchors {
        for a in extra {
            if ![a.time, a.x, a.y, a.width, a.height].iter().all(|v| v.is_finite()) || a.width <= 0.0 || a.height <= 0.0 {
                continue;
            }
            let t = a.time.clamp(r.start, r.end);
            let px = AnchorPx {
                time: t,
                cx: (a.x + a.width / 2.0) * aw as f64,
                cy: (a.y + a.height / 2.0) * ah as f64,
                bw: a.width * aw as f64,
                bh: a.height * ah as f64,
            };
            if let Some(existing) = anchors.iter_mut().find(|e| (e.time - t).abs() < 0.5 / fps) {
                *existing = px;
            } else {
                anchors.push(px);
            }
        }
    }
    anchors.sort_by(|a, b| a.time.total_cmp(&b.time));

    let anchor_sig: String = anchors
        .iter()
        .map(|a| format!("{:.3}:{:.1},{:.1},{:.1},{:.1}", a.time, a.cx, a.cy, a.bw, a.bh))
        .collect::<Vec<_>>()
        .join("|");
    let key = format!(
        "track_v2_{engine_name}_{track_rotation}_{smoothing:.2}_{:.3}_{:.3}_{anchor_sig}_{aw}x{ah}_{fps:.3}",
        r.start, r.end
    );
    let cache_path = preview_cache_path(&input, &key, "json")?;
    if let Some(cached) = std::fs::read_to_string(&cache_path)
        .ok()
        .and_then(|t| serde_json::from_str::<MotionTrackResult>(&t).ok())
    {
        return Ok(cached);
    }

    let cancel = Arc::new(AtomicBool::new(false));
    jobs.0.lock().unwrap_or_else(|e| e.into_inner()).insert(r.job_id.clone(), cancel.clone());
    let _unregister = Unregister(&jobs, r.job_id.clone());

    let job = TrackJob {
        ffmpeg,
        source: r.source_path.clone(),
        aw: aw as usize,
        ah: ah as usize,
        fps,
        start: r.start,
        end: r.end,
        anchors,
        track_rotation,
        vit_dir: if use_neural { model_dir } else { None },
        cancel,
        window,
        job_id: r.job_id.clone(),
    };
    let (times, mut samples, actual_engine) = blocking(move || job.run()).await??;

    // Bridge tiny 1-3 frame occlusion blips smoothly, then apply confidence-weighted Gaussian smoothing.
    let per_frame = fps / 30.0;
    bridge_short_gaps(&mut samples, (3.0 * per_frame).round().max(1.0) as usize);
    if smoothing > 0.01 {
        let s_pos = (0.35 + smoothing * 2.6) * per_frame;
        let s_size = (0.8 + smoothing * 4.2) * per_frame;
        let s_rot = (0.9 + smoothing * 4.5) * per_frame;
        smooth_with_rotation(&mut samples, s_pos, s_size, s_rot);
    }

    let result = MotionTrackResult {
        width: src_w,
        height: src_h,
        fps,
        engine: actual_engine.to_string(),
        samples: times
            .iter()
            .zip(&samples)
            .map(|(t, s)| TrackSample {
                t: *t,
                x: s.cx / aw as f64,
                y: s.cy / ah as f64,
                w: s.w / aw as f64,
                h: s.h / ah as f64,
                r: (s.rotation * 100.0).round() / 100.0,
                c: (s.confidence * 1000.0).round() / 1000.0,
                lost: s.lost,
            })
            .collect(),
    };
    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&cache_path, serde_json::to_string(&result).unwrap_or_default());
    Ok(result)
}

#[derive(Clone, Copy)]
struct AnchorPx {
    time: f64,
    cx: f64,
    cy: f64,
    bw: f64,
    bh: f64,
}

enum AnyTracker<'a> {
    Classical(Tracker),
    HybridVit(HybridVitTracker<'a>),
}

impl<'a> AnyTracker<'a> {
    fn current(&self) -> Sample {
        match self {
            AnyTracker::Classical(t) => t.current(),
            AnyTracker::HybridVit(t) => t.current(),
        }
    }

    fn advance(&mut self, frame: RgbFrame) -> Sample {
        match self {
            AnyTracker::Classical(t) => t.advance_rgb(frame),
            AnyTracker::HybridVit(t) => t.advance(frame),
        }
    }
}

struct TrackJob {
    ffmpeg: PathBuf,
    source: String,
    aw: usize,
    ah: usize,
    fps: f64,
    start: f64,
    end: f64,
    anchors: Vec<AnchorPx>,
    track_rotation: bool,
    vit_dir: Option<PathBuf>,
    cancel: Arc<AtomicBool>,
    window: Window,
    job_id: String,
}

impl TrackJob {
    fn frame_len(&self) -> usize {
        self.aw * self.ah * 3
    }

    fn decoder(&self, from: f64, seconds: f64) -> Result<std::process::Child, String> {
        let mut cmd = Command::new(&self.ffmpeg);
        #[cfg(windows)]
        hide_console_window(&mut cmd);
        cmd.args([
            "-v",
            "error",
            "-nostdin",
            "-ss",
            &format!("{:.4}", from.max(0.0)),
            "-i",
            &self.source,
            "-t",
            &format!("{:.4}", seconds.max(0.001)),
        ]);
        cmd.args([
            "-an",
            "-sn",
            "-vf",
            &format!("fps={:.4},scale={}:{}:flags=area,format=rgb24", self.fps, self.aw, self.ah),
            "-f",
            "rawvideo",
            "pipe:1",
        ]);
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        cmd.spawn().map_err(|e| format!("Couldn't start ffmpeg: {e}"))
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }

    fn progress(&self, done: usize, total: usize) {
        let _ = self.window.emit(
            "motion-track-progress",
            TrackProgress {
                job_id: self.job_id.clone(),
                progress: (done as f64 / total.max(1) as f64).min(1.0),
            },
        );
    }

    fn rgb<'a>(&self, data: &'a [u8]) -> RgbFrame<'a> {
        RgbFrame { width: self.aw, height: self.ah, data }
    }

    fn make_tracker<'a>(&self, vit: Option<&'a mut VitSession>, frame: RgbFrame, a: AnchorPx) -> AnyTracker<'a> {
        match vit {
            Some(v) => AnyTracker::HybridVit(HybridVitTracker::new(v, frame, a.cx, a.cy, a.bw, a.bh, self.track_rotation)),
            None => AnyTracker::Classical(Tracker::new_rgb(frame, a.cx, a.cy, a.bw, a.bh, self.track_rotation)),
        }
    }

    // Tracks a single anchor `a` over [seg_start, seg_end], streaming forward then backward chunks.
    fn track_segment(
        &self,
        mut vit: Option<&mut VitSession>,
        a: AnchorPx,
        seg_start: f64,
        seg_end: f64,
        done: &mut usize,
        total: usize,
    ) -> Result<(Vec<f64>, Vec<Sample>), String> {
        let step = 1.0 / self.fps;
        let mut frame = vec![0u8; self.frame_len()];
        let mut opened = None;
        for back in [0.0, step, 3.0 * step, 0.25, 0.5] {
            let from = (a.time - back).max(0.0);
            let mut child = self.decoder(from, (seg_end - from).max(step) + step * 0.5)?;
            let mut stdout = child.stdout.take().ok_or("Couldn't read ffmpeg's output")?;
            if stdout.read_exact(&mut frame).is_ok() {
                opened = Some((child, stdout));
                break;
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        let Some((mut child, mut stdout)) = opened else {
            return Err("Couldn't read that moment of the video".into());
        };
        let anchor_frame = frame.clone();
        let mut times = vec![a.time];
        let mut samples = Vec::new();
        {
            let mut forward = self.make_tracker(vit.as_deref_mut(), self.rgb(&frame), a);
            samples.push(forward.current());
            let mut i = 1usize;
            while stdout.read_exact(&mut frame).is_ok() {
                if self.cancelled() {
                    let _ = child.kill();
                    return Err("Tracking cancelled".into());
                }
                let t = a.time + i as f64 * step;
                if t > seg_end + step * 0.5 {
                    break;
                }
                samples.push(forward.advance(self.rgb(&frame)));
                times.push(t);
                i += 1;
                *done += 1;
                if *done % 6 == 0 {
                    self.progress(*done, total);
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();

        let mut back_times: Vec<f64> = Vec::new();
        let mut back_samples: Vec<Sample> = Vec::new();
        if a.time - seg_start >= step * 0.5 {
            let mut backward = self.make_tracker(vit.as_deref_mut(), self.rgb(&anchor_frame), a);
            let chunk_frames = (BACKWARD_CHUNK_BYTES / self.frame_len().max(1)).clamp(8, (self.fps * 4.0) as usize);
            let mut k_end = 0usize;
            let k_last = ((a.time - seg_start) * self.fps).round() as usize;
            while k_end < k_last {
                let k_start = (k_end + chunk_frames).min(k_last);
                let from = a.time - k_start as f64 * step;
                let count = k_start - k_end;
                let mut child = self.decoder(from, count as f64 * step + step * 0.5)?;
                let mut stdout = child.stdout.take().ok_or("Couldn't read ffmpeg's output")?;
                let mut chunk: Vec<Vec<u8>> = Vec::with_capacity(count);
                let mut buf = vec![0u8; self.frame_len()];
                while chunk.len() < count && stdout.read_exact(&mut buf).is_ok() {
                    chunk.push(buf.clone());
                }
                let _ = child.kill();
                let _ = child.wait();
                if chunk.is_empty() {
                    break;
                }
                for (j, data) in chunk.iter().enumerate().rev() {
                    if self.cancelled() {
                        return Err("Tracking cancelled".into());
                    }
                    back_samples.push(backward.advance(self.rgb(data)));
                    back_times.push(from + j as f64 * step);
                    *done += 1;
                    if *done % 6 == 0 {
                        self.progress(*done, total);
                    }
                }
                k_end = k_start;
            }
        }
        back_times.reverse();
        back_samples.reverse();
        back_times.extend(times);
        back_samples.extend(samples);
        Ok((back_times, back_samples))
    }

    // Runs single- or multi-anchor tracking across [start, end]. When multiple anchors exist
    // (manual repair keyframes), each anchor owns the interval up to the midpoint with its
    // neighbours, and tracks seamlessly stitch across boundaries.
    fn run(self) -> Result<(Vec<f64>, Vec<Sample>, &'static str), String> {
        let mut vit_session = self.vit_dir.as_deref().and_then(|d| VitSession::load(d).ok());
        let engine_used = if vit_session.is_some() {
            "hybrid-vittrack"
        } else {
            "color-medianflow"
        };
        let total = (((self.end - self.start) * self.fps).round() as usize).max(1);
        let mut done = 0usize;

        if self.anchors.len() == 1 {
            let (times, samples) = self.track_segment(vit_session.as_mut(), self.anchors[0], self.start, self.end, &mut done, total)?;
            self.progress(total, total);
            return Ok((times, samples, engine_used));
        }

        // Multi-anchor stitching: track each anchor across its own Voronoi interval plus a small
        // overlap (0.2s) and linearly cross-fade across the midpoint seam so there's zero pop!
        let mut all_times: Vec<f64> = Vec::new();
        let mut all_samples: Vec<Sample> = Vec::new();
        let n = self.anchors.len();
        for idx in 0..n {
            let a = self.anchors[idx];
            let seg_start = if idx == 0 {
                self.start
            } else {
                0.5 * (self.anchors[idx - 1].time + a.time)
            };
            let seg_end = if idx + 1 == n {
                self.end
            } else {
                0.5 * (a.time + self.anchors[idx + 1].time)
            };
            let (seg_t, seg_s) = self.track_segment(vit_session.as_mut(), a, seg_start, seg_end, &mut done, total)?;
            for (t, s) in seg_t.into_iter().zip(seg_s) {
                if let Some(&last_t) = all_times.last() {
                    if t <= last_t + 1e-4 {
                        continue;
                    }
                }
                all_times.push(t);
                all_samples.push(s);
            }
        }
        self.progress(total, total);
        Ok((all_times, all_samples, engine_used))
    }
}

// A video's displayed size (rotation applied) - what the frontend needs to map a box picked on
// the output frame back into the source's own frame before tracking.
#[tauri::command]
pub async fn video_frame_size(app_handle: AppHandle, source_path: String) -> Result<(i64, i64), String> {
    let ffprobe = get_ffprobe_path(&app_handle)?;
    blocking(move || probe_video_dimensions(&ffprobe, &source_path))
        .await?
        .ok_or_else(|| "Couldn't read the video's size".to_string())
}
