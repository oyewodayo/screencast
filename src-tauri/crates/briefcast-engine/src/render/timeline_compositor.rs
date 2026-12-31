//! Stage 5A Unified Timeline Evaluator & Exact Ken Burns Camera Math.
//!
//! Shared by BOTH real-time 60 fps native `wgpu::Surface` preview AND unified GPU export so
//! framing, Ken Burns curves, transition durations, and clip boundary timestamps match 1:1.

use crate::color::nodes::ColorNodeGraph;
use serde::{Deserialize, Serialize};
use std::f64::consts::TAU;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeKenBurnsSpec {
    pub preset: String,
    #[serde(default)]
    pub intensity: Option<f64>,
    #[serde(default)]
    pub target_x: Option<f64>,
    #[serde(default)]
    pub target_y: Option<f64>,
    #[serde(default)]
    pub span: Option<[f64; 2]>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCropSpec {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for NativeCropSpec {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTransitionSpec {
    #[serde(rename = "type")]
    pub transition_type: String,
    pub duration: f64,
    #[serde(default)]
    pub direction: Option<String>,
    #[serde(default)]
    pub softness: Option<f64>,
    #[serde(default)]
    pub intensity: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCinemaOpticsSpec {
    #[serde(default)]
    pub halation_strength: f32,
    #[serde(default = "default_halation_threshold")]
    pub halation_threshold: f32,
    #[serde(default)]
    pub bloom_strength: f32,
    #[serde(default = "default_bloom_threshold")]
    pub bloom_threshold: f32,
    #[serde(default)]
    pub vignette_amount: f32,
    #[serde(default)]
    pub grain_amount: f32,
    #[serde(default)]
    pub black_lift: f32,
    #[serde(default)]
    pub split_tone_strength: f32,
    #[serde(default = "default_tint_neutral")]
    pub shadow_tint: [f32; 3],
    #[serde(default = "default_tint_neutral")]
    pub highlight_tint: [f32; 3],
}

fn default_halation_threshold() -> f32 {
    0.66
}
fn default_bloom_threshold() -> f32 {
    0.45
}
fn default_tint_neutral() -> [f32; 3] {
    [0.5, 0.5, 0.5]
}

impl NativeCinemaOpticsSpec {
    pub fn is_active(&self) -> bool {
        self.halation_strength > 0.001
            || self.bloom_strength > 0.001
            || self.vignette_amount > 0.001
            || self.grain_amount > 0.0005
            || self.black_lift > 0.0001
            || self.split_tone_strength > 0.001
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAdjustmentRegionSpec {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub ellipse: bool,
    #[serde(default)]
    pub feather: f64,
    #[serde(default)]
    pub invert: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAdjustmentLayerSpec {
    pub id: String,
    pub start_time: f64,
    pub end_time: f64,
    #[serde(default = "default_under")]
    pub placement: String,
    #[serde(default = "default_one")]
    pub brightness: f64,
    #[serde(default = "default_one")]
    pub contrast: f64,
    #[serde(default = "default_one")]
    pub saturation: f64,
    #[serde(default)]
    pub hue_deg: f64,
    #[serde(default)]
    pub blur: f64,
    #[serde(default)]
    pub vignette: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default)]
    pub region: Option<NativeAdjustmentRegionSpec>,
}

fn default_under() -> String {
    "under".into()
}
fn default_one() -> f64 {
    1.0
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOverlayDescriptor {
    pub id: String,
    pub source_path: String,
    pub is_image: bool,
    #[serde(default)]
    pub inline_png_base64: Option<String>,
    pub start_time: f64,
    pub end_time: f64,
    #[serde(default)]
    pub trim_start: Option<f64>,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub opacity: Option<f64>,
    #[serde(default)]
    pub rotation_deg: Option<f64>,
    #[serde(default)]
    pub corner_radius: Option<f64>,
    #[serde(default)]
    pub flip_horizontal: Option<bool>,
    #[serde(default)]
    pub blend_mode: Option<String>,
    #[serde(default)]
    pub z_index: Option<i32>,
}

/// Canonical VRAM source-texture key for an overlay layer:
/// - Still image/logo overlays share VRAM by `source_path`.
/// - Video PiP overlays get an isolated `overlay::<id>` VRAM slot updated via zero-alloc DMA.
pub fn overlay_source_texture_key(ov: &NativeOverlayDescriptor) -> String {
    if ov.is_image {
        ov.source_path.clone()
    } else {
        format!("overlay::{}", ov.id)
    }
}

pub fn overlay_blend_mode_index(mode: Option<&str>) -> u32 {
    match mode.unwrap_or("normal").to_ascii_lowercase().as_str() {
        "multiply" => 1,
        "screen" => 2,
        "overlay" => 3,
        "add" | "linear-dodge" => 4,
        "darken" => 5,
        "lighten" => 6,
        "soft-light" | "softlight" => 7,
        _ => 0,
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeClipDescriptor {
    pub id: String,
    pub source_path: String,
    pub is_image: bool,
    pub start: f64,
    pub end: f64,
    #[serde(default)]
    pub speed: Option<f64>,
    #[serde(default)]
    pub flip_horizontal: Option<bool>,
    #[serde(default)]
    pub crop: Option<NativeCropSpec>,
    #[serde(default)]
    pub ken_burns: Option<NativeKenBurnsSpec>,
    #[serde(default)]
    pub transition_in: Option<NativeTransitionSpec>,
    #[serde(default)]
    pub color_graph: Option<ColorNodeGraph>,
    #[serde(default)]
    pub cinema_optics: Option<NativeCinemaOpticsSpec>,
    #[serde(default)]
    pub fill_cover: Option<bool>,
}

impl NativeClipDescriptor {
    pub fn output_duration(&self) -> f64 {
        let speed = self.speed.unwrap_or(1.0).clamp(0.1, 16.0);
        ((self.end - self.start).max(0.04) / speed).max(0.04)
    }

    pub fn effective_transition_duration(&self) -> f64 {
        match &self.transition_in {
            Some(tr) if tr.duration > 0.0 => tr.duration.min(self.output_duration() * 0.9).max(0.05),
            _ => 0.0,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTimelinePlan {
    pub clips: Vec<NativeClipDescriptor>,
    #[serde(default)]
    pub overlays: Vec<NativeOverlayDescriptor>,
    #[serde(default)]
    pub adjustment_layers: Vec<NativeAdjustmentLayerSpec>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KenBurnsWindow {
    pub zoom: f32,
    pub cx: f32,
    pub cy: f32,
}

impl Default for KenBurnsWindow {
    fn default() -> Self {
        Self {
            zoom: 1.0,
            cx: 0.5,
            cy: 0.5,
        }
    }
}

#[inline]
fn smooth01(x: f64) -> f64 {
    let c = x.clamp(0.0, 1.0);
    c * c * (3.0 - 2.0 * c)
}

#[inline]
fn ease_out_back01(x: f64) -> f64 {
    let c = x.clamp(0.0, 1.0) - 1.0;
    1.0 + 2.70158 * c * c * c + 1.70158 * c * c
}

#[inline]
fn elastic01(x: f64) -> f64 {
    let c = x.clamp(0.0, 1.0);
    1.0 - (-6.0 * c).exp() * (3.0 * TAU * c).cos()
}

#[inline]
fn wobble(t: f64, f: f64, phase: f64) -> f64 {
    0.5 * (TAU * 1.1 * f * t + phase).sin()
        + 0.3 * (TAU * 2.3 * f * t + 1.3 + phase).sin()
        + 0.2 * (TAU * 4.7 * f * t + 2.1 + phase).sin()
}

#[inline]
fn on_frame(zoom: f64, cx: f64, cy: f64) -> KenBurnsWindow {
    let z = zoom.max(1.0);
    let half = 1.0 / (2.0 * z);
    KenBurnsWindow {
        zoom: z as f32,
        cx: cx.clamp(half, 1.0 - half) as f32,
        cy: cy.clamp(half, 1.0 - half) as f32,
    }
}

/// Evaluates the exact Ken Burns camera window `(zoom, cx, cy)` matching both
/// `videoColorFilters.ts` (`kenBurnsWindow`) and `filter_graphs.rs` (`ken_burns_chain`).
pub fn eval_ken_burns_window(
    kb: &NativeKenBurnsSpec,
    progress: f64,
    duration_sec: f64,
) -> KenBurnsWindow {
    let amount = kb.intensity.unwrap_or(0.5).clamp(0.0, 1.0);
    let [s0, s1] = kb.span.unwrap_or([0.0, 1.0]);
    let p = (s0 + (s1 - s0) * progress.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let t = p * (duration_sec.max(0.01) / (s1 - s0).abs().max(1e-3));
    let tx = kb.target_x.unwrap_or(0.5).clamp(0.0, 1.0);
    let ty = kb.target_y.unwrap_or(0.5).clamp(0.0, 1.0);

    match kb.preset.as_str() {
        "zoom-in" => on_frame(1.0 + 0.25 * amount * p, tx, ty),
        "zoom-out" => on_frame(1.0 + 0.25 * amount * (1.0 - p), tx, ty),
        "pan-left" | "pan-right" => {
            let zoom = 1.0 + 0.15 * amount;
            let dir = if kb.preset == "pan-right" { p } else { 1.0 - p };
            on_frame(zoom, (1.0 - 1.0 / zoom) * dir + 1.0 / (2.0 * zoom), 0.5)
        }
        "pan-up" | "pan-down" => {
            let zoom = 1.0 + 0.15 * amount;
            let dir = if kb.preset == "pan-down" { p } else { 1.0 - p };
            on_frame(zoom, 0.5, (1.0 - 1.0 / zoom) * dir + 1.0 / (2.0 * zoom))
        }
        "push" => on_frame(1.0 + 0.3 * amount * smooth01(p), tx, ty),
        "punch-in" => on_frame(1.0 + 0.4 * amount * ease_out_back01(t / 0.35), tx, ty),
        "bounce-in" => on_frame(1.0 + 0.3 * amount * elastic01(t / 1.2), tx, ty),
        "drift" => {
            let zoom = 1.0 + 0.2 * amount;
            let travel = 1.0 - 1.0 / zoom;
            on_frame(
                zoom,
                1.0 / (2.0 * zoom) + travel * p,
                1.0 / (2.0 * zoom) + travel * p,
            )
        }
        "shake" | "vibrate" => {
            let rate = if kb.preset == "vibrate" { 5.0 } else { 1.0 };
            let zoom = 1.0 + 0.12 * amount;
            let amp = (1.0 - 1.0 / zoom) * 0.45;
            on_frame(
                zoom,
                0.5 + amp * wobble(t, rate, 0.0),
                0.5 + amp * wobble(t, rate, 2.7),
            )
        }
        _ => KenBurnsWindow::default(),
    }
}

/// Maps Briefcast transition preset names onto `WGSL_TRANSITION`'s shader mode + direction flags.
pub fn transition_shader_flags(tr: &NativeTransitionSpec) -> (u32, u32) {
    let dir = match tr.direction.as_deref().unwrap_or("left") {
        "right" => 1,
        "up" => 2,
        "down" => 3,
        _ => 0,
    };
    let mode = match tr.transition_type.to_ascii_lowercase().as_str() {
        "dip-black" | "dipblack" | "fadeblack" => 1,
        "dip-white" | "dipwhite" | "fadewhite" | "flash" => 2,
        "wipe" | "wipeleft" | "wiperight" | "wipeup" | "wipedown" => 3,
        "slide" | "push" | "slideleft" | "slideright" | "slideup" | "slidedown" => 4,
        "zoom" | "zoomblur" | "whip" => 5,
        "lightleak" | "light-leak" => 6,
        "iris" | "circle" | "circleopen" => 7,
        _ => 0, // crossfade / dissolve
    };
    let inferred_dir = match tr.transition_type.to_ascii_lowercase().as_str() {
        "wiperight" | "slideright" => 1,
        "wipeup" | "slideup" => 2,
        "wipedown" | "slidedown" => 3,
        _ => dir,
    };
    (mode, inferred_dir)
}

#[derive(Debug, Clone)]
pub struct TimelineFrameEval {
    pub output_time_seconds: f64,
    pub clip_index: usize,
    pub clip_progress: f64,
    pub clip_output_duration: f64,
    pub source_time_seconds: f64,
    pub outgoing_clip_index: Option<usize>,
    pub outgoing_source_time_seconds: Option<f64>,
    pub transition_mode: u32,
    pub transition_dir: u32,
    pub transition_progress: f32,
    pub transition_softness: f32,
    pub transition_intensity: f32,
    pub total_duration: f64,
}

/// Canonical VRAM source-texture key for a clip:
/// - Still photos (`is_image == true`) deduplicate by `source_path` so repeated photos share VRAM.
/// - Moving video clips (`is_image == false`) key by `video::<clip.id>` so two cuts from the same
///   video file can crossfade without clobbering each other's VRAM texture slot.
pub fn clip_source_texture_key(clip: &NativeClipDescriptor) -> String {
    if clip.is_image {
        clip.source_path.clone()
    } else {
        format!("video::{}", clip.id)
    }
}

/// Evaluates which clip(s), Ken Burns progress, and transition state are active at `output_time`.
pub fn evaluate_timeline_at(
    clips: &[NativeClipDescriptor],
    output_time: f64,
) -> Option<TimelineFrameEval> {
    if clips.is_empty() {
        return None;
    }
    let total_duration: f64 = clips.iter().map(|c| c.output_duration()).sum();
    let t = output_time.clamp(0.0, total_duration);
    let mut acc = 0.0;
    for (idx, clip) in clips.iter().enumerate() {
        let dur = clip.output_duration();
        let is_last = idx + 1 == clips.len();
        if t < acc + dur - 1e-6 || is_last {
            let local_t = (t - acc).clamp(0.0, dur);
            let progress = (local_t / dur).clamp(0.0, 1.0);
            let tr_dur = if idx > 0 {
                clip.effective_transition_duration()
            } else {
                0.0
            };
            let in_transition = idx > 0 && tr_dur > 0.0 && local_t < tr_dur;
            let (tr_mode, tr_dir, tr_soft, tr_int) = if in_transition {
                let tr = clip.transition_in.as_ref().unwrap();
                let (m, d) = transition_shader_flags(tr);
                (
                    m,
                    d,
                    tr.softness.unwrap_or(0.08).clamp(0.002, 0.4) as f32,
                    tr.intensity.unwrap_or(0.8).clamp(0.0, 1.5) as f32,
                )
            } else {
                (0, 0, 0.08, 0.8)
            };
            let speed = clip.speed.unwrap_or(1.0).clamp(0.1, 16.0);
            let source_time_seconds = (clip.start + local_t * speed).clamp(clip.start, clip.end);
            let outgoing_source_time_seconds = if in_transition {
                let prev = &clips[idx - 1];
                Some(prev.end.max(prev.start))
            } else {
                None
            };
            return Some(TimelineFrameEval {
                output_time_seconds: t,
                clip_index: idx,
                clip_progress: progress,
                clip_output_duration: dur,
                source_time_seconds,
                outgoing_clip_index: if in_transition { Some(idx - 1) } else { None },
                outgoing_source_time_seconds,
                transition_mode: tr_mode,
                transition_dir: tr_dir,
                transition_progress: if in_transition {
                    (local_t / tr_dur).clamp(0.0, 1.0) as f32
                } else {
                    1.0
                },
                transition_softness: tr_soft,
                transition_intensity: tr_int,
                total_duration,
            });
        }
        acc += dur;
    }
    None
}

/// GPU-ready parameters for rendering one clip through `WGSL_TRANSFORM_GRADE`.
#[derive(Debug, Clone)]
pub struct GpuClipDrawParams {
    pub source_key: String,
    pub ken_burns: KenBurnsWindow,
    pub crop: NativeCropSpec,
    pub flip_horizontal: bool,
    pub fill_cover: bool,
    pub color_graph: Option<ColorNodeGraph>,
}

/// GPU-ready parameters for one active `"under"` or `"over"` adjustment layer.
#[derive(Debug, Clone)]
pub struct GpuAdjustmentDrawParams {
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub hue_rad: f32,
    pub blur_radius: f32,
    pub vignette: f32,
    pub opacity: f32,
    pub region_enabled: bool,
    pub region_ellipse: bool,
    pub region_invert: bool,
    pub region_rect: [f32; 4],
    pub region_feather: f32,
}

/// GPU-ready parameters for compositing one PiP/image/text/caption overlay on top of the canvas.
#[derive(Debug, Clone)]
pub struct GpuOverlayDrawParams {
    pub id: String,
    pub source_key: String,
    pub source_path: String,
    pub is_image: bool,
    pub inline_png_base64: Option<String>,
    pub source_time_seconds: f64,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub opacity: f32,
    pub rotation_rad: f32,
    pub corner_radius: f32,
    pub flip_horizontal: bool,
    pub blend_mode: u32,
    pub z_index: i32,
}

/// Full frame composition command consumed identically by BOTH live `wgpu::Surface` preview and export.
#[derive(Debug, Clone)]
pub struct GpuTimelineFrameJob {
    pub incoming: GpuClipDrawParams,
    pub outgoing: Option<GpuClipDrawParams>,
    pub under_adjustments: Vec<GpuAdjustmentDrawParams>,
    pub overlays: Vec<GpuOverlayDrawParams>,
    pub over_adjustments: Vec<GpuAdjustmentDrawParams>,
    pub cinema_optics: Option<NativeCinemaOpticsSpec>,
    pub frame_seed: f32,
    pub transition_mode: u32,
    pub transition_dir: u32,
    pub transition_progress: f32,
    pub transition_softness: f32,
    pub transition_intensity: f32,
    pub out_width: u32,
    pub out_height: u32,
}

pub fn build_frame_job(
    plan: &NativeTimelinePlan,
    eval: &TimelineFrameEval,
) -> GpuTimelineFrameJob {
    let inc = &plan.clips[eval.clip_index];
    let inc_kb = inc
        .ken_burns
        .as_ref()
        .map(|kb| eval_ken_burns_window(kb, eval.clip_progress, eval.clip_output_duration))
        .unwrap_or_default();

    let outgoing = eval.outgoing_clip_index.map(|oidx| {
        let out_c = &plan.clips[oidx];
        let out_dur = out_c.output_duration();
        let out_kb = out_c
            .ken_burns
            .as_ref()
            .map(|kb| eval_ken_burns_window(kb, 1.0, out_dur))
            .unwrap_or_default();
        GpuClipDrawParams {
            source_key: clip_source_texture_key(out_c),
            ken_burns: out_kb,
            crop: out_c.crop.unwrap_or_default(),
            flip_horizontal: out_c.flip_horizontal.unwrap_or(false),
            fill_cover: out_c.fill_cover.unwrap_or(false),
            color_graph: out_c.color_graph.clone(),
        }
    });

    let t = eval.output_time_seconds;
    let mut overlays: Vec<GpuOverlayDrawParams> = plan
        .overlays
        .iter()
        .filter(|ov| {
            !ov.source_path.is_empty() && t >= ov.start_time - 1e-4 && t < ov.end_time + 1e-4
        })
        .map(|ov| {
            let local_t = (t - ov.start_time).max(0.0);
            let src_t = ov.trim_start.unwrap_or(0.0).max(0.0) + local_t;
            GpuOverlayDrawParams {
                id: ov.id.clone(),
                source_key: overlay_source_texture_key(ov),
                source_path: ov.source_path.clone(),
                is_image: ov.is_image,
                inline_png_base64: ov.inline_png_base64.clone(),
                source_time_seconds: src_t,
                x: ov.x as f32,
                y: ov.y as f32,
                width: ov.width.max(0.005) as f32,
                height: ov.height.max(0.005) as f32,
                opacity: ov.opacity.unwrap_or(1.0).clamp(0.0, 1.0) as f32,
                rotation_rad: (ov.rotation_deg.unwrap_or(0.0) as f32).to_radians(),
                corner_radius: ov.corner_radius.unwrap_or(0.0).clamp(0.0, 0.5) as f32,
                flip_horizontal: ov.flip_horizontal.unwrap_or(false),
                blend_mode: overlay_blend_mode_index(ov.blend_mode.as_deref()),
                z_index: ov.z_index.unwrap_or(0),
            }
        })
        .collect();
    overlays.sort_by_key(|o| o.z_index);

    let mut under_adjustments = Vec::new();
    let mut over_adjustments = Vec::new();
    for adj in &plan.adjustment_layers {
        if t < adj.start_time - 1e-4 || t >= adj.end_time + 1e-4 {
            continue;
        }
        let dur = (adj.end_time - adj.start_time).max(1e-4);
        let local_t = (t - adj.start_time).clamp(0.0, dur);
        let mut env = 1.0f64;
        if adj.fade_in > 1e-4 {
            env = env.min((local_t / adj.fade_in).clamp(0.0, 1.0));
        }
        if adj.fade_out > 1e-4 {
            env = env.min(((dur - local_t) / adj.fade_out).clamp(0.0, 1.0));
        }
        let eff_opacity = (adj.opacity * env).clamp(0.0, 1.0) as f32;
        if eff_opacity <= 0.001 {
            continue;
        }
        let (reg_en, reg_el, reg_inv, reg_rect, reg_feath) = match &adj.region {
            Some(r) => (
                true,
                r.ellipse,
                r.invert,
                [
                    r.x as f32,
                    r.y as f32,
                    r.width.max(0.002) as f32,
                    r.height.max(0.002) as f32,
                ],
                r.feather.clamp(0.005, 1.0) as f32,
            ),
            None => (false, false, false, [0.0, 0.0, 1.0, 1.0], 0.05),
        };
        let draw = GpuAdjustmentDrawParams {
            brightness: adj.brightness.clamp(0.0, 3.0) as f32,
            contrast: adj.contrast.clamp(0.0, 3.0) as f32,
            saturation: adj.saturation.clamp(0.0, 3.0) as f32,
            hue_rad: (adj.hue_deg as f32).to_radians(),
            blur_radius: adj.blur.clamp(0.0, 0.12) as f32,
            vignette: adj.vignette.clamp(0.0, 0.95) as f32,
            opacity: eff_opacity,
            region_enabled: reg_en,
            region_ellipse: reg_el,
            region_invert: reg_inv,
            region_rect: reg_rect,
            region_feather: reg_feath,
        };
        if adj.placement.eq_ignore_ascii_case("over") {
            over_adjustments.push(draw);
        } else {
            under_adjustments.push(draw);
        }
    }

    let frame_seed = ((t * plan.fps.max(1.0)).floor() % 10_000.0) as f32;

    GpuTimelineFrameJob {
        incoming: GpuClipDrawParams {
            source_key: clip_source_texture_key(inc),
            ken_burns: inc_kb,
            crop: inc.crop.unwrap_or_default(),
            flip_horizontal: inc.flip_horizontal.unwrap_or(false),
            fill_cover: inc.fill_cover.unwrap_or(false),
            color_graph: inc.color_graph.clone(),
        },
        outgoing,
        under_adjustments,
        overlays,
        over_adjustments,
        cinema_optics: inc.cinema_optics.clone(),
        frame_seed,
        transition_mode: eval.transition_mode,
        transition_dir: eval.transition_dir,
        transition_progress: eval.transition_progress,
        transition_softness: eval.transition_softness,
        transition_intensity: eval.transition_intensity,
        out_width: plan.width.max(2),
        out_height: plan.height.max(2),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentFrameStats {
    pub presented_to_surface: bool,
    pub backend: String,
    pub gpu_time_ms: f64,
    pub width: u32,
    pub height: u32,
    pub cached_source_textures: usize,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ken_burns_never_exceeds_frame_bounds() {
        for preset in [
            "zoom-in",
            "zoom-out",
            "pan-left",
            "pan-right",
            "pan-up",
            "pan-down",
            "push",
            "punch-in",
            "bounce-in",
            "drift",
            "shake",
            "vibrate",
        ] {
            let kb = NativeKenBurnsSpec {
                preset: preset.into(),
                intensity: Some(1.0),
                target_x: Some(0.05),
                target_y: Some(0.95),
                span: None,
            };
            for step in 0..=10 {
                let w = eval_ken_burns_window(&kb, step as f64 / 10.0, 0.5);
                let half = 1.0 / (2.0 * w.zoom);
                assert!(w.zoom >= 1.0);
                assert!(w.cx >= half - 1e-4 && w.cx <= 1.0 - half + 1e-4);
                assert!(w.cy >= half - 1e-4 && w.cy <= 1.0 - half + 1e-4);
            }
        }
    }

    #[test]
    fn timeline_evaluator_tracks_rapid_half_second_photo_transitions() {
        let clips = vec![
            NativeClipDescriptor {
                id: "p1".into(),
                source_path: "a.jpg".into(),
                is_image: true,
                start: 0.0,
                end: 0.5,
                speed: None,
                flip_horizontal: None,
                crop: None,
                ken_burns: Some(NativeKenBurnsSpec {
                    preset: "zoom-in".into(),
                    intensity: Some(0.5),
                    target_x: None,
                    target_y: None,
                    span: None,
                }),
                transition_in: None,
                color_graph: None,
                cinema_optics: None,
                fill_cover: None,
            },
            NativeClipDescriptor {
                id: "p2".into(),
                source_path: "b.jpg".into(),
                is_image: true,
                start: 0.0,
                end: 0.5,
                speed: None,
                flip_horizontal: None,
                crop: None,
                ken_burns: None,
                transition_in: Some(NativeTransitionSpec {
                    transition_type: "crossfade".into(),
                    duration: 0.2,
                    direction: None,
                    softness: None,
                    intensity: None,
                }),
                color_graph: None,
                cinema_optics: None,
                fill_cover: None,
            },
        ];

        let e0 = evaluate_timeline_at(&clips, 0.25).unwrap();
        assert_eq!(e0.clip_index, 0);
        assert!(e0.outgoing_clip_index.is_none());

        let e_mid_tr = evaluate_timeline_at(&clips, 0.6).unwrap();
        assert_eq!(e_mid_tr.clip_index, 1);
        assert_eq!(e_mid_tr.outgoing_clip_index, Some(0));
        assert!((e_mid_tr.transition_progress - 0.5).abs() < 1e-3);

        let e_post_tr = evaluate_timeline_at(&clips, 0.85).unwrap();
        assert_eq!(e_post_tr.clip_index, 1);
        assert!(e_post_tr.outgoing_clip_index.is_none());
    }

    #[test]
    fn mixed_video_and_photo_timeline_tracks_source_time_and_isolated_vram_keys() {
        let plan = NativeTimelinePlan {
            width: 1920,
            height: 1080,
            fps: 60.0,
            clips: vec![
                NativeClipDescriptor {
                    id: "v1".into(),
                    source_path: "talk.mp4".into(),
                    is_image: false,
                    start: 10.0,
                    end: 14.0,
                    speed: Some(2.0), // 2.0s output
                    flip_horizontal: None,
                    crop: None,
                    ken_burns: None,
                    transition_in: None,
                    color_graph: None,
                    cinema_optics: None,
                    fill_cover: None,
                },
                NativeClipDescriptor {
                    id: "v2".into(),
                    source_path: "talk.mp4".into(), // same source file as v1!
                    is_image: false,
                    start: 30.0,
                    end: 32.0,
                    speed: Some(1.0),
                    flip_horizontal: None,
                    crop: None,
                    ken_burns: None,
                    transition_in: Some(NativeTransitionSpec {
                        transition_type: "fade".into(),
                        duration: 0.5,
                        direction: None,
                        softness: None,
                        intensity: None,
                    }),
                    color_graph: None,
                    cinema_optics: None,
                    fill_cover: None,
                },
            ],
            overlays: vec![
                NativeOverlayDescriptor {
                    id: "logo".into(),
                    source_path: "logo.png".into(),
                    is_image: true,
                    inline_png_base64: None,
                    start_time: 0.0,
                    end_time: 5.0,
                    trim_start: None,
                    x: 0.8,
                    y: 0.05,
                    width: 0.15,
                    height: 0.15,
                    opacity: Some(0.9),
                    rotation_deg: None,
                    corner_radius: None,
                    flip_horizontal: None,
                    blend_mode: Some("normal".into()),
                    z_index: Some(10),
                },
                NativeOverlayDescriptor {
                    id: "pip1".into(),
                    source_path: "cam.mp4".into(),
                    is_image: false,
                    inline_png_base64: None,
                    start_time: 1.5,
                    end_time: 4.0,
                    trim_start: Some(5.0),
                    x: 0.65,
                    y: 0.65,
                    width: 0.3,
                    height: 0.3,
                    opacity: Some(1.0),
                    rotation_deg: None,
                    corner_radius: Some(0.15),
                    flip_horizontal: None,
                    blend_mode: Some("screen".into()),
                    z_index: Some(2),
                },
            ],
            adjustment_layers: vec![],
        };

        let e0 = evaluate_timeline_at(&plan.clips, 1.0).unwrap();
        assert_eq!(e0.clip_index, 0);
        assert!((e0.source_time_seconds - 12.0).abs() < 1e-3);

        let e1 = evaluate_timeline_at(&plan.clips, 2.25).unwrap();
        assert_eq!(e1.clip_index, 1);
        assert!((e1.source_time_seconds - 30.25).abs() < 1e-3);
        assert_eq!(e1.outgoing_clip_index, Some(0));
        assert!((e1.outgoing_source_time_seconds.unwrap() - 14.0).abs() < 1e-3);

        let job = build_frame_job(&plan, &e1);
        // Same MP4 source split into two cuts gets isolated VRAM texture slots!
        assert_eq!(job.incoming.source_key, "video::v2");
        assert_eq!(job.outgoing.as_ref().unwrap().source_key, "video::v1");
        // Overlays sorted by z_index (pip1 z=2 before logo z=10) with exact video trim_start offset!
        assert_eq!(job.overlays.len(), 2);
        assert_eq!(job.overlays[0].source_key, "overlay::pip1");
        assert!((job.overlays[0].source_time_seconds - 5.75).abs() < 1e-3);
        assert_eq!(job.overlays[0].blend_mode, 2); // screen
        assert_eq!(job.overlays[1].source_key, "logo.png");
    }
}
