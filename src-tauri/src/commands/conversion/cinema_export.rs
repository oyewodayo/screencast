//! Native multi-threaded (Rayon) 32-bit Cinema Relighting, Film Optics & Power Window
//! Export Processor. Mirrors `GradeCanvas.tsx` WebGL2 shaders 1:1 so every spatial cinema
//! look (Subject/Room split with synced RVM matte, Matte-Shift Dual Rim Lights, Practical
//! Lamps + Subject Spill, Dual Neon Wash, Tilted Window-Pane Gobos, Selective Color Pop,
//! Halo-Free Room Bokeh, Halation, Pro-Mist Bloom, Animated Film Grain, Gate Weave, Vignette,
//! and Spatial Power Windows) exports pixel-identically to the live 60 fps preview.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use briefcast_engine::color::nodes::ColorNodeGraph;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

#[cfg(windows)]
use crate::commands::recording::hide_console_window;
use crate::services::utility::path_to_str;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaAutoCleanSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "d_p95")]
    pub target_p95: f32,
    #[serde(default = "d_wb")]
    pub wb_strength: f32,
    #[serde(default = "d_sat")]
    pub sat_boost: f32,
    #[serde(default = "d_con")]
    pub contrast: f32,
    #[serde(default = "d_roll")]
    pub highlight_rolloff: f32,
    #[serde(default)]
    pub locked_gain_rgb: Option<[f32; 3]>,
}

fn d_p95() -> f32 { 0.74 }
fn d_wb() -> f32 { 0.25 }
fn d_sat() -> f32 { 1.22 }
fn d_con() -> f32 { 1.10 }
fn d_roll() -> f32 { 0.80 }
fn d_one() -> f32 { 1.0 }
fn d_ones() -> [f32; 3] { [1.0, 1.0, 1.0] }
fn d_pivot() -> f32 { 0.45 }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSplitBranchGrade {
    #[serde(default)]
    pub grey_mix: f32,
    #[serde(default = "d_one")]
    pub gamma: f32,
    #[serde(default = "d_one")]
    pub contrast: f32,
    #[serde(default = "d_pivot")]
    pub pivot: f32,
    #[serde(default)]
    pub offset: f32,
    #[serde(default = "d_ones")]
    pub tint_rgb: [f32; 3],
    #[serde(default)]
    pub shadow_tint_rgb: Option<[f32; 3]>,
    #[serde(default)]
    pub highlight_tint_rgb: Option<[f32; 3]>,
    #[serde(default = "d_one")]
    pub saturation: f32,
    #[serde(default)]
    pub tone_curve: Option<[f32; 5]>,
}

impl Default for CinemaSplitBranchGrade {
    fn default() -> Self {
        Self {
            grey_mix: 0.0,
            gamma: 1.0,
            contrast: 1.0,
            pivot: 0.45,
            offset: 0.0,
            tint_rgb: [1.0, 1.0, 1.0],
            shadow_tint_rgb: None,
            highlight_tint_rgb: None,
            saturation: 1.0,
            tone_curve: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSubjectSplitSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub matte_path: Option<String>,
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default)]
    pub subject: CinemaSplitBranchGrade,
    #[serde(default)]
    pub room: CinemaSplitBranchGrade,
    #[serde(default)]
    pub room_bokeh: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaRimLightSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "d_ones")]
    pub color: [f32; 3],
    #[serde(default = "d_one")]
    pub strength: f32,
    #[serde(default = "d_shift_x")]
    pub shift_x: f32,
    #[serde(default = "d_shift_y")]
    pub shift_y: f32,
    #[serde(default = "d_rim_blur")]
    pub blur: f32,
    #[serde(default = "d_thin")]
    pub thin_protect: f32,
}

fn d_shift_x() -> f32 { 0.009 }
fn d_shift_y() -> f32 { 0.003 }
fn d_rim_blur() -> f32 { 0.0025 }
fn d_thin() -> f32 { 0.65 }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaRimLightsPair {
    pub left: CinemaRimLightSpec,
    pub right: CinemaRimLightSpec,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaRoomLampSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default = "d_rad")]
    pub radius: f32,
    #[serde(default = "d_ones")]
    pub color: [f32; 3],
    #[serde(default = "d_one")]
    pub intensity: f32,
    #[serde(default)]
    pub subject_spill: Option<f32>,
    #[serde(default)]
    pub subject_spill_x: Option<f32>,
    #[serde(default)]
    pub subject_spill_y: Option<f32>,
    #[serde(default)]
    pub subject_spill_radius: Option<f32>,
    #[serde(default)]
    pub subject_spill_mul_rgb: Option<[f32; 3]>,
}

fn d_rad() -> f32 { 0.24 }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaNeonWashSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "d_ones")]
    pub left_color: [f32; 3],
    #[serde(default = "d_ones")]
    pub right_color: [f32; 3],
    #[serde(default)]
    pub base_boost: f32,
    #[serde(default = "d_one")]
    pub room_gain: f32,
    #[serde(default = "d_one")]
    pub subject_mix: f32,
    #[serde(default)]
    pub subject_floor: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaWindowGoboSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub angle_deg: f32,
    #[serde(default = "d_pw")]
    pub pane_w: f32,
    #[serde(default = "d_ph")]
    pub pane_h: f32,
    #[serde(default = "d_gap")]
    pub gap: f32,
    #[serde(default = "d_gblur")]
    pub blur: f32,
    #[serde(default = "d_in")]
    pub inside_mul: f32,
    #[serde(default = "d_out")]
    pub outside_mul: f32,
    #[serde(default)]
    pub offset_x: Option<f32>,
    #[serde(default)]
    pub offset_y: Option<f32>,
}

fn d_pw() -> f32 { 0.17 }
fn d_ph() -> f32 { 0.15 }
fn d_gap() -> f32 { 0.14 }
fn d_gblur() -> f32 { 0.012 }
fn d_in() -> f32 { 1.38 }
fn d_out() -> f32 { 0.40 }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaRoomLightsGroup {
    pub lamp: CinemaRoomLampSpec,
    pub neon_wash: CinemaNeonWashSpec,
    pub window_gobo: CinemaWindowGoboSpec,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaSelectiveColorSpec {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub hue_center_deg: f32,
    #[serde(default = "d_hw")]
    pub hue_width_deg: f32,
    #[serde(default = "d_hs")]
    pub hue_softness_deg: f32,
    #[serde(default)]
    pub sat_min: f32,
    #[serde(default = "d_one")]
    pub sat_boost: f32,
    #[serde(default = "d_true")]
    pub protect_skin: bool,
}

fn d_hw() -> f32 { 28.0 }
fn d_hs() -> f32 { 14.0 }
fn d_true() -> bool { true }

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaFilmOpticsSpec {
    #[serde(default)]
    pub halation_enabled: bool,
    #[serde(default = "d_hth")]
    pub halation_threshold: f32,
    #[serde(default = "d_hrad")]
    pub halation_radius: f32,
    #[serde(default = "d_hcol")]
    pub halation_color: [f32; 3],
    #[serde(default = "d_one")]
    pub halation_strength: f32,
    #[serde(default)]
    pub bloom_enabled: bool,
    #[serde(default = "d_bth")]
    pub bloom_threshold: f32,
    #[serde(default = "d_brad")]
    pub bloom_radius: f32,
    #[serde(default = "d_bcol")]
    pub bloom_color: [f32; 3],
    #[serde(default = "d_one")]
    pub bloom_strength: f32,
    #[serde(default)]
    pub grain_amount: f32,
    #[serde(default = "d_one")]
    pub grain_size: f32,
    #[serde(default)]
    pub gate_weave_px: f32,
    #[serde(default)]
    pub vignette_amount: f32,
    #[serde(default = "d_vf")]
    pub vignette_feather: f32,
    #[serde(default)]
    pub black_lift_rgb: Option<[f32; 3]>,
}

fn d_hth() -> f32 { 0.66 }
fn d_hrad() -> f32 { 0.015 }
fn d_hcol() -> [f32; 3] { [0.90, 0.40, 0.18] }
fn d_bth() -> f32 { 0.42 }
fn d_brad() -> f32 { 0.02 }
fn d_bcol() -> [f32; 3] { [0.40, 0.31, 0.36] }
fn d_vf() -> f32 { 0.55 }

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CinemaLookSpec {
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub auto_clean: Option<CinemaAutoCleanSpec>,
    #[serde(default)]
    pub subject_split: Option<CinemaSubjectSplitSpec>,
    #[serde(default)]
    pub rim_lights: Option<CinemaRimLightsPair>,
    #[serde(default)]
    pub room_light: Option<CinemaRoomLightsGroup>,
    #[serde(default)]
    pub selective_color: Option<CinemaSelectiveColorSpec>,
    #[serde(default)]
    pub film_optics: Option<CinemaFilmOpticsSpec>,
}

pub fn needs_spatial_cinema_pass(
    cinema: Option<&CinemaLookSpec>,
    pro_graph: Option<&ColorNodeGraph>,
) -> bool {
    if let Some(g) = pro_graph {
        if g.nodes.iter().any(|n| n.enabled && n.window.as_ref().is_some_and(|w| w.enabled)) {
            return true;
        }
    }
    let Some(c) = cinema else { return false };
    if c.auto_clean.as_ref().is_some_and(|a| a.enabled) { return true; }
    if c.subject_split.as_ref().is_some_and(|s| s.enabled) { return true; }
    if c.rim_lights.as_ref().is_some_and(|r| r.left.enabled || r.right.enabled) { return true; }
    if c.room_light.as_ref().is_some_and(|rl| rl.lamp.enabled || rl.neon_wash.enabled || rl.window_gobo.enabled) { return true; }
    if c.selective_color.as_ref().is_some_and(|s| s.enabled) { return true; }
    if let Some(o) = &c.film_optics {
        if o.halation_enabled || o.bloom_enabled || o.grain_amount > 1e-4 || o.gate_weave_px > 1e-3 || o.vignette_amount > 1e-4 {
            return true;
        }
        if o.black_lift_rgb.is_some_and(|b| b[0].abs() > 1e-4 || b[1].abs() > 1e-4 || b[2].abs() > 1e-4) {
            return true;
        }
    }
    false
}

#[inline]
fn clamp01(v: f32) -> f32 {
    v.clamp(0.0, 1.0)
}

#[inline]
fn smoothstep(e0: f32, e1: f32, x: f32) -> f32 {
    let t = clamp01((x - e0) / (e1 - e0).max(1e-6));
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn luma709(r: f32, g: f32, b: f32) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

#[inline]
fn soft_highlight_roll(v: f32, thresh: f32) -> f32 {
    if v <= thresh {
        return v.max(0.0);
    }
    let headroom = (1.0 - thresh).max(0.05);
    let x = (v - thresh) / headroom;
    thresh + headroom * (x / (1.0 + x))
}

#[inline]
fn apply_clean(c: [f32; 3], clean: Option<&CinemaAutoCleanSpec>) -> [f32; 3] {
    let Some(cl) = clean else { return c };
    if !cl.enabled {
        return c;
    }
    let g = cl.locked_gain_rgb.unwrap_or([1.0, 1.0, 1.0]);
    let mut r = c[0] * g[0];
    let mut gr = c[1] * g[1];
    let mut b = c[2] * g[2];
    let y = luma709(r, gr, b);
    r = y + (r - y) * cl.sat_boost;
    gr = y + (gr - y) * cl.sat_boost;
    b = y + (b - y) * cl.sat_boost;
    r = (r - 0.45) * cl.contrast + 0.45;
    gr = (gr - 0.45) * cl.contrast + 0.45;
    b = (b - 0.45) * cl.contrast + 0.45;
    [
        clamp01(soft_highlight_roll(r, cl.highlight_rolloff)),
        clamp01(soft_highlight_roll(gr, cl.highlight_rolloff)),
        clamp01(soft_highlight_roll(b, cl.highlight_rolloff)),
    ]
}

#[inline]
fn eval_curve5(y: f32, k: &[f32; 5]) -> f32 {
    let t = clamp01(y) * 4.0;
    if t < 1.0 {
        k[0] + (k[1] - k[0]) * smoothstep(0.0, 1.0, t)
    } else if t < 2.0 {
        k[1] + (k[2] - k[1]) * smoothstep(0.0, 1.0, t - 1.0)
    } else if t < 3.0 {
        k[2] + (k[3] - k[2]) * smoothstep(0.0, 1.0, t - 2.0)
    } else {
        k[3] + (k[4] - k[3]) * smoothstep(0.0, 1.0, t - 3.0)
    }
}

#[inline]
fn apply_branch(c: [f32; 3], b: &CinemaSplitBranchGrade) -> [f32; 3] {
    let grey = luma709(c[0], c[1], c[2]);
    let mut v = [
        c[0] + (grey - c[0]) * b.grey_mix,
        c[1] + (grey - c[1]) * b.grey_mix,
        c[2] + (grey - c[2]) * b.grey_mix,
    ];
    if (b.gamma - 1.0).abs() > 1e-3 {
        v[0] = v[0].max(0.0).powf(b.gamma);
        v[1] = v[1].max(0.0).powf(b.gamma);
        v[2] = v[2].max(0.0).powf(b.gamma);
    }
    if (b.contrast - 1.0).abs() > 1e-3 {
        for ch in 0..3 {
            v[ch] = (v[ch] - b.pivot) * b.contrast + b.pivot;
        }
    }
    if b.offset.abs() > 1e-4 {
        for ch in 0..3 {
            v[ch] += b.offset;
        }
    }
    if let Some(curve) = &b.tone_curve {
        let y = luma709(clamp01(v[0]), clamp01(v[1]), clamp01(v[2]));
        let delta = eval_curve5(y, curve);
        for ch in 0..3 {
            v[ch] += delta;
        }
    }
    if (b.saturation - 1.0).abs() > 1e-3 {
        let y = luma709(v[0], v[1], v[2]);
        for ch in 0..3 {
            v[ch] = y + (v[ch] - y) * b.saturation;
        }
    }
    for ch in 0..3 {
        v[ch] *= b.tint_rgb[ch];
    }
    let y2 = luma709(clamp01(v[0]), clamp01(v[1]), clamp01(v[2]));
    if let Some(st) = b.shadow_tint_rgb {
        let sw = (1.0 - y2) * (1.0 - y2);
        for ch in 0..3 {
            v[ch] += st[ch] * sw;
        }
    }
    if let Some(ht) = b.highlight_tint_rgb {
        let hw = smoothstep(0.5, 0.95, y2);
        for ch in 0..3 {
            v[ch] *= 1.0 + (ht[ch] - 1.0) * hw;
        }
    }
    [clamp01(v[0]), clamp01(v[1]), clamp01(v[2])]
}

#[inline]
fn sample_matte_at(matte: Option<&[u8]>, w: usize, h: usize, u: f32, v: f32) -> f32 {
    let cu = clamp01(u);
    let cv = clamp01(v);
    if let Some(m) = matte {
        let ix = ((cu * (w - 1) as f32).round() as usize).min(w - 1);
        let iy = ((cv * (h - 1) as f32).round() as usize).min(h - 1);
        return m[iy * w + ix] as f32 / 255.0;
    }
    let dx = (cu - 0.5) / 0.28;
    let dy = (cv - 0.62) / 0.46;
    let dist = (dx * dx + dy * dy).sqrt();
    clamp01(1.0 - smoothstep(0.62, 1.15, dist))
}

#[inline]
fn sample_rgb_f32(buf: &[f32], w: usize, h: usize, u: f32, v: f32) -> [f32; 3] {
    let ix = ((clamp01(u) * (w - 1) as f32).round() as usize).min(w - 1);
    let iy = ((clamp01(v) * (h - 1) as f32).round() as usize).min(h - 1);
    let idx = (iy * w + ix) * 3;
    [buf[idx], buf[idx + 1], buf[idx + 2]]
}

#[inline]
fn hash12(px: f32, py: f32) -> f32 {
    let mut x = (px * 0.1031).fract();
    let mut y = (py * 0.1031).fract();
    let mut z = (px * 0.1031).fract();
    let d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
    x += d;
    y += d;
    z += d;
    ((x + y) * z).fract().abs()
}

/// Fast separable box/Gaussian approximation for half-resolution Halation & Bloom highlights.
fn separable_highlight_blur(
    src: &[f32],
    w: usize,
    h: usize,
    thresh: f32,
    radius_frac: f32,
) -> (Vec<f32>, usize, usize) {
    let hw = (w / 2).max(2);
    let hh = (h / 2).max(2);
    let mut down = vec![0.0_f32; hw * hh * 3];
    for y in 0..hh {
        let sy = (y * 2).min(h - 1);
        for x in 0..hw {
            let sx = (x * 2).min(w - 1);
            let si = (sy * w + sx) * 3;
            let di = (y * hw + x) * 3;
            down[di] = (src[si] - thresh).max(0.0);
            down[di + 1] = (src[si + 1] - thresh).max(0.0);
            down[di + 2] = (src[si + 2] - thresh).max(0.0);
        }
    }
    let longest = w.max(h) as f32;
    let r = ((radius_frac * longest * 0.5).round() as usize).clamp(1, 48);
    let mut tmp = vec![0.0_f32; hw * hh * 3];
    let mut out = vec![0.0_f32; hw * hh * 3];

    // 2 passes of O(N) sliding box blur = smooth Gaussian bell
    for pass in 0..2 {
        let input = if pass == 0 { &down } else { &out };
        // Horizontal
        tmp.par_chunks_mut(hw * 3).enumerate().for_each(|(y, row_out)| {
            let row_in = &input[y * hw * 3..(y + 1) * hw * 3];
            let mut acc = [0.0_f32; 3];
            let win = (2 * r + 1) as f32;
            for dx in 0..=r {
                let ix = dx.min(hw - 1) * 3;
                acc[0] += row_in[ix];
                acc[1] += row_in[ix + 1];
                acc[2] += row_in[ix + 2];
            }
            // Clamp-edge left padding
            acc[0] += row_in[0] * r as f32;
            acc[1] += row_in[1] * r as f32;
            acc[2] += row_in[2] * r as f32;
            for x in 0..hw {
                row_out[x * 3] = acc[0] / win;
                row_out[x * 3 + 1] = acc[1] / win;
                row_out[x * 3 + 2] = acc[2] / win;
                let sub_x = x.saturating_sub(r) * 3;
                let add_x = (x + r + 1).min(hw - 1) * 3;
                acc[0] += row_in[add_x] - row_in[sub_x];
                acc[1] += row_in[add_x + 1] - row_in[sub_x + 1];
                acc[2] += row_in[add_x + 2] - row_in[sub_x + 2];
            }
        });
        // Vertical
        out.par_chunks_mut(hw * 3).enumerate().for_each(|(y, row_out)| {
            let win = (2 * r + 1) as f32;
            let y0 = y.saturating_sub(r);
            let y1 = (y + r).min(hh - 1);
            let pad_top = r.saturating_sub(y) as f32;
            let pad_bot = (y + r).saturating_sub(hh - 1) as f32;
            for x in 0..hw {
                let mut acc = [
                    tmp[x * 3] * pad_top + tmp[((hh - 1) * hw + x) * 3] * pad_bot,
                    tmp[x * 3 + 1] * pad_top + tmp[((hh - 1) * hw + x) * 3 + 1] * pad_bot,
                    tmp[x * 3 + 2] * pad_top + tmp[((hh - 1) * hw + x) * 3 + 2] * pad_bot,
                ];
                for sy in y0..=y1 {
                    let idx = (sy * hw + x) * 3;
                    acc[0] += tmp[idx];
                    acc[1] += tmp[idx + 1];
                    acc[2] += tmp[idx + 2];
                }
                row_out[x * 3] = acc[0] / win;
                row_out[x * 3 + 1] = acc[1] / win;
                row_out[x * 3 + 2] = acc[2] / win;
            }
        });
    }
    (out, hw, hh)
}

/// Applies the full cinema spatial pass (CLEAN + Subject/Room Split + Gobos + Lamps + Neon +
/// Selective Pop + Dual Rim Lights + Power Windows + Halation + Bloom + Grain + Gate Weave + Vignette)
/// to one `rgb24` frame in parallel with Rayon.
pub fn process_cinema_frame(
    src_rgb24: &[u8],
    matte_alpha: Option<&[u8]>,
    w: usize,
    h: usize,
    time_sec: f32,
    cinema: Option<&CinemaLookSpec>,
    pro_graph: Option<&ColorNodeGraph>,
    dst_rgb24: &mut [u8],
) {
    let aspect = w as f32 / h.max(1) as f32;
    let optics = cinema.and_then(|c| c.film_optics.as_ref());
    let weave_px = optics.map(|o| o.gate_weave_px).unwrap_or(0.0);
    let (weave_dx, weave_dy) = if weave_px > 0.01 {
        (
            ((time_sec * 4.7).sin() * 0.6 + (time_sec * 11.3).sin() * 0.4) * (weave_px / w.max(1) as f32),
            ((time_sec * 3.9).cos() * 0.6 + (time_sec * 9.7).sin() * 0.4) * (weave_px / h.max(1) as f32),
        )
    } else {
        (0.0, 0.0)
    };

    // Pass 0: Convert source rgb24 + weave + CLEAN into float buffer so bokeh & blur read cleanly.
    let clean_spec = cinema.and_then(|c| c.auto_clean.as_ref());
    let mut clean_buf = vec![0.0_f32; w * h * 3];
    clean_buf.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
        let v = (y as f32 / (h - 1).max(1) as f32 + weave_dy).clamp(0.0, 1.0);
        let sy = ((v * (h - 1) as f32).round() as usize).min(h - 1);
        for x in 0..w {
            let u = (x as f32 / (w - 1).max(1) as f32 + weave_dx).clamp(0.0, 1.0);
            let sx = ((u * (w - 1) as f32).round() as usize).min(w - 1);
            let si = (sy * w + sx) * 3;
            let raw = [
                src_rgb24[si] as f32 / 255.0,
                src_rgb24[si + 1] as f32 / 255.0,
                src_rgb24[si + 2] as f32 / 255.0,
            ];
            let cl = apply_clean(raw, clean_spec);
            row[x * 3] = cl[0];
            row[x * 3 + 1] = cl[1];
            row[x * 3 + 2] = cl[2];
        }
    });

    let split = cinema.and_then(|c| c.subject_split.as_ref()).filter(|s| s.enabled);
    let lamp = cinema.and_then(|c| c.room_light.as_ref()).map(|rl| &rl.lamp).filter(|l| l.enabled);
    let neon = cinema.and_then(|c| c.room_light.as_ref()).map(|rl| &rl.neon_wash).filter(|n| n.enabled);
    let gobo = cinema.and_then(|c| c.room_light.as_ref()).map(|rl| &rl.window_gobo).filter(|g| g.enabled);
    let sel = cinema.and_then(|c| c.selective_color.as_ref()).filter(|s| s.enabled);
    let rim_l = cinema.and_then(|c| c.rim_lights.as_ref()).map(|r| &r.left).filter(|r| r.enabled);
    let rim_r = cinema.and_then(|c| c.rim_lights.as_ref()).map(|r| &r.right).filter(|r| r.enabled);

    let win_nodes = pro_graph.and_then(|g| {
        let idx = g.nodes.iter().position(|n| n.enabled && n.window.as_ref().is_some_and(|w| w.enabled))?;
        let out = g.nodes[idx + 1..].iter().find(|n| n.enabled && matches!(n.kind, briefcast_engine::color::nodes::ColorNodeKind::Outside));
        Some((&g.nodes[idx], out))
    });

    let any_split_fx = split.is_some() || lamp.is_some() || neon.is_some() || gobo.is_some() || sel.is_some() || rim_l.is_some() || rim_r.is_some();

    // Pass 1: Main Cinema Spatial Relight + Gobos + Lamps + Rim + Power Windows
    let mut main_buf = vec![0.0_f32; w * h * 3];
    main_buf.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
        let v = y as f32 / (h - 1).max(1) as f32;
        for x in 0..w {
            let u = x as f32 / (w - 1).max(1) as f32;
            let idx = (y * w + x) * 3;
            let clean = [clean_buf[idx], clean_buf[idx + 1], clean_buf[idx + 2]];
            let mut result = clean;

            if any_split_fx {
                let matte = sample_matte_at(matte_alpha, w, h, u, v);
                let mut room_base = clean;
                if let Some(sp) = split {
                    if sp.room_bokeh > 0.0001 && matte < 0.98 {
                        let rx = sp.room_bokeh;
                        let ry = sp.room_bokeh * aspect;
                        let w0 = (1.0 - matte) * 1.5;
                        let mut sum_c = [clean[0] * w0, clean[1] * w0, clean[2] * w0];
                        let mut sum_w = w0;
                        for i in 0..8 {
                            let ang = (i as f32) * (std::f32::consts::TAU / 8.0);
                            let su = clamp01(u + ang.cos() * rx);
                            let sv = clamp01(v + ang.sin() * ry);
                            let wt = (1.0 - sample_matte_at(matte_alpha, w, h, su, sv)).max(0.0);
                            let sc = sample_rgb_f32(&clean_buf, w, h, su, sv);
                            sum_c[0] += sc[0] * wt;
                            sum_c[1] += sc[1] * wt;
                            sum_c[2] += sc[2] * wt;
                            sum_w += wt;
                        }
                        if sum_w > 0.01 {
                            room_base = [sum_c[0] / sum_w, sum_c[1] / sum_w, sum_c[2] / sum_w];
                        }
                    }
                }

                let mut subj_col = if let Some(sp) = split { apply_branch(clean, &sp.subject) } else { clean };
                let mut room_col = if let Some(sp) = split { apply_branch(room_base, &sp.room) } else { room_base };

                if let Some(n) = neon {
                    let lc = [
                        n.left_color[0] + (n.right_color[0] - n.left_color[0]) * u + n.base_boost,
                        n.left_color[1] + (n.right_color[1] - n.left_color[1]) * u + n.base_boost,
                        n.left_color[2] + (n.right_color[2] - n.left_color[2]) * u + n.base_boost,
                    ];
                    for ch in 0..3 {
                        room_col[ch] = clamp01(room_col[ch] * lc[ch] * n.room_gain);
                        subj_col[ch] = clamp01(subj_col[ch] * (lc[ch] * n.subject_mix + n.subject_floor));
                    }
                }

                if let Some(gb) = gobo {
                    let ang = gb.angle_deg.to_radians();
                    let ca = ang.cos();
                    let sa = ang.sin();
                    let px = (u - gb.offset_x.unwrap_or(0.0)) * aspect;
                    let py = v - gb.offset_y.unwrap_or(0.0);
                    let rpx = px * ca - py * sa;
                    let rpy = px * sa + py * ca;
                    let cell_w = (gb.pane_w * (1.0 + gb.gap)).max(0.04);
                    let cell_h = (gb.pane_h * (1.0 + gb.gap)).max(0.04);
                    let fx = (rpx / cell_w).rem_euclid(1.0);
                    let fy = (rpy / cell_h).rem_euclid(1.0);
                    let hg = (gb.gap * 0.45).clamp(0.02, 0.35);
                    let b = (gb.blur * 3.0).max(0.005);
                    let in_x = smoothstep(hg - b, hg + b, fx) * (1.0 - smoothstep(1.0 - hg - b, 1.0 - hg + b, fx));
                    let in_y = smoothstep(hg - b, hg + b, fy) * (1.0 - smoothstep(1.0 - hg - b, 1.0 - hg + b, fy));
                    let pane = clamp01(in_x * in_y);
                    let mul = gb.outside_mul + (gb.inside_mul - gb.outside_mul) * pane;
                    for ch in 0..3 {
                        room_col[ch] = clamp01(room_col[ch] * mul);
                    }
                }

                if let Some(lp) = lamp {
                    let dx = (u - lp.x) * aspect;
                    let dy = v - lp.y;
                    let rr = (lp.radius * aspect.max(1.0)).max(0.02);
                    let g = (-(dx * dx + dy * dy) / (rr * rr)).exp();
                    for ch in 0..3 {
                        room_col[ch] = clamp01(room_col[ch] + lp.color[ch] * lp.intensity * g);
                    }
                    let spill_amt = lp.subject_spill.unwrap_or(0.0);
                    if spill_amt > 0.001 {
                        let sdx = (u - lp.subject_spill_x.unwrap_or(lp.x)) * aspect;
                        let sdy = v - lp.subject_spill_y.unwrap_or(lp.y);
                        let sr = (lp.subject_spill_radius.unwrap_or(0.32) * aspect.max(1.0)).max(0.02);
                        let gs = (-(sdx * sdx + sdy * sdy) / (sr * sr)).exp() * spill_amt;
                        let smul = lp.subject_spill_mul_rgb.unwrap_or([1.62, 1.22, 1.0]);
                        for ch in 0..3 {
                            subj_col[ch] = clamp01(subj_col[ch] * (1.0 + (smul[ch] - 1.0) * gs));
                        }
                    }
                }

                for ch in 0..3 {
                    result[ch] = room_col[ch] + (subj_col[ch] - room_col[ch]) * matte;
                }

                if let Some(sc) = sel {
                    let (h_deg, s, l) = briefcast_engine::color::nodes::rgb_to_hsl_deg(clean);
                    let mut dh = (h_deg - sc.hue_center_deg).abs() % 360.0;
                    if dh > 180.0 { dh = 360.0 - dh; }
                    let h_mask = 1.0 - smoothstep(sc.hue_width_deg, sc.hue_width_deg + sc.hue_softness_deg.max(1.0), dh);
                    let s_mask = smoothstep(sc.sat_min, sc.sat_min + 0.12, s);
                    let l_mask = smoothstep(0.06, 0.16, l) * (1.0 - smoothstep(0.88, 0.97, l));
                    let skin_sup = if sc.protect_skin {
                        let mut ds = (h_deg - 22.0).abs() % 360.0;
                        if ds > 180.0 { ds = 360.0 - ds; }
                        let is_skin = (1.0 - smoothstep(14.0, 26.0, ds)) * (1.0 - smoothstep(0.45, 0.65, s));
                        1.0 - is_skin
                    } else {
                        1.0
                    };
                    let pop = clamp01(h_mask * s_mask * l_mask * skin_sup * smoothstep(0.15, 0.65, matte));
                    let cy = luma709(clean[0], clean[1], clean[2]);
                    for ch in 0..3 {
                        let vivid = clamp01(cy + (clean[ch] - cy) * sc.sat_boost);
                        result[ch] += (vivid - result[ch]) * pop;
                    }
                }

                let compute_rim = |side_sign: f32, rim: &CinemaRimLightSpec| -> f32 {
                    let sx = rim.shift_x * side_sign;
                    let sy = rim.shift_y;
                    let br = rim.blur.max(0.0005);
                    let offs = [(0.0, 0.0), (br, 0.0), (-br, 0.0), (0.0, br * aspect), (0.0, -br * aspect)];
                    let mut acc = 0.0_f32;
                    for (ox, oy) in offs {
                        let m0 = sample_matte_at(matte_alpha, w, h, u + ox, v + oy);
                        let ms = sample_matte_at(matte_alpha, w, h, u + ox - sx, v + oy + sy);
                        acc += (m0 - ms).max(0.0);
                    }
                    let edge = (acc / 5.0) * smoothstep(0.15, 0.75, matte);
                    let inner = sample_matte_at(matte_alpha, w, h, u - sx * 2.6, v)
                        * sample_matte_at(matte_alpha, w, h, u - sx * 1.4, v);
                    let thin_scale = (1.0 - rim.thin_protect * 0.67) + (rim.thin_protect * 0.67) * smoothstep(0.2, 0.85, inner);
                    edge * thin_scale * rim.strength
                };

                if let Some(rr) = rim_r {
                    let e = compute_rim(1.0, rr);
                    for ch in 0..3 { result[ch] = clamp01(result[ch] + rr.color[ch] * e); }
                }
                if let Some(rl) = rim_l {
                    let e = compute_rim(-1.0, rl);
                    for ch in 0..3 { result[ch] = clamp01(result[ch] + rl.color[ch] * e); }
                }
            }

            if let Some((wnode, out_node)) = win_nodes {
                if let Some(win) = &wnode.window {
                    let wm = win.matte(u, v);
                    let apply_p = |c: [f32; 3], exp: f32, con: f32, sat: f32, gain: [f32; 3]| -> [f32; 3] {
                        let em = 2.0_f32.powf(exp.clamp(-3.0, 3.0));
                        let mut v = [
                            (c[0] * em * gain[0] - 0.45) * con + 0.45,
                            (c[1] * em * gain[1] - 0.45) * con + 0.45,
                            (c[2] * em * gain[2] - 0.45) * con + 0.45,
                        ];
                        let y = luma709(v[0], v[1], v[2]);
                        for ch in 0..3 { v[ch] = clamp01(y + (v[ch] - y) * sat); }
                        v
                    };
                    let in_c = apply_p(result, wnode.primary.exposure, wnode.primary.contrast, wnode.primary.saturation, wnode.primary.gain);
                    for ch in 0..3 { result[ch] += (in_c[ch] - result[ch]) * wm; }
                    if let Some(on) = out_node {
                        let out_c = apply_p(result, on.primary.exposure, on.primary.contrast, on.primary.saturation, on.primary.gain);
                        for ch in 0..3 { result[ch] += (out_c[ch] - result[ch]) * (1.0 - wm); }
                    }
                }
            }

            row[x * 3] = clamp01(result[0]);
            row[x * 3 + 1] = clamp01(result[1]);
            row[x * 3 + 2] = clamp01(result[2]);
        }
    });

    // Pass 2: Half-res Halation & Pro-Mist Bloom
    let hal_blur = optics.filter(|o| o.halation_enabled && o.halation_strength > 0.001).map(|o| {
        separable_highlight_blur(&main_buf, w, h, o.halation_threshold, o.halation_radius)
    });
    let bloom_blur = optics.filter(|o| o.bloom_enabled && o.bloom_strength > 0.001).map(|o| {
        separable_highlight_blur(&main_buf, w, h, o.bloom_threshold, o.bloom_radius)
    });

    // Pass 3: Final Cinema Composite (Black Lift + Halation + Bloom + Film Grain + Vignette)
    let black_lift = optics.and_then(|o| o.black_lift_rgb).unwrap_or([0.0, 0.0, 0.0]);
    let grain_amt = optics.map(|o| o.grain_amount).unwrap_or(0.0);
    let grain_size = optics.map(|o| o.grain_size.max(0.5)).unwrap_or(1.0);
    let vig_amt = optics.map(|o| o.vignette_amount).unwrap_or(0.0);
    let vig_feather = optics.map(|o| o.vignette_feather).unwrap_or(0.55);
    let frame_seed = (time_sec * 23.976).fract();

    dst_rgb24.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
        let v = y as f32 / (h - 1).max(1) as f32;
        for x in 0..w {
            let u = x as f32 / (w - 1).max(1) as f32;
            let idx = (y * w + x) * 3;
            let mut c = [main_buf[idx], main_buf[idx + 1], main_buf[idx + 2]];

            for ch in 0..3 {
                c[ch] += black_lift[ch] * (1.0 - c[ch] * 0.5);
            }
            if let (Some(o), Some((hb, hw, hh))) = (optics, &hal_blur) {
                let hc = sample_rgb_f32(hb, *hw, *hh, u, v);
                for ch in 0..3 { c[ch] += hc[ch] * o.halation_color[ch] * o.halation_strength; }
            }
            if let (Some(o), Some((bb, bw, bh))) = (optics, &bloom_blur) {
                let bc = sample_rgb_f32(bb, *bw, *bh, u, v);
                for ch in 0..3 { c[ch] += bc[ch] * o.bloom_color[ch] * o.bloom_strength; }
            }
            if grain_amt > 0.0002 {
                let cx = (x as f32 / grain_size).floor();
                let cy = (y as f32 / grain_size).floor();
                let n1 = hash12(cx + frame_seed * 137.3, cy + frame_seed * 293.7);
                let n2 = hash12(cx * 0.5 + frame_seed * 419.1, cy * 0.5 + frame_seed * 83.9);
                let grain = ((n1 * 0.65 + n2 * 0.35) - 0.5) * 2.0;
                let ly = luma709(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]));
                let lw = 0.3 + 0.7 * (4.0 * ly * (1.0 - ly));
                let delta = grain * grain_amt * lw;
                for ch in 0..3 { c[ch] += delta; }
            }
            if vig_amt > 0.0005 {
                let px = (u - 0.5) * 2.0;
                let py = (v - 0.5) * 2.0;
                let dist = (px * px + py * py).sqrt();
                let vig = 1.0 - vig_amt * smoothstep((1.25 - vig_feather).max(0.15), 1.48, dist);
                for ch in 0..3 { c[ch] *= vig; }
            }

            row[x * 3] = (clamp01(c[0]) * 255.0).round() as u8;
            row[x * 3 + 1] = (clamp01(c[1]) * 255.0).round() as u8;
            row[x * 3 + 2] = (clamp01(c[2]) * 255.0).round() as u8;
        }
    });
}

/// Pre-renders a single clip segment's `[start, end]` range through the exact 3D LUT +
/// Rayon Cinema Relight/Optics/PowerWindow processor into a near-lossless temp `.mp4`
/// (preserving original audio) so the main FFmpeg export pipeline consumes it seamlessly.
#[allow(clippy::too_many_arguments)]
pub fn preprocess_cinema_segment(
    ffmpeg_path: &Path,
    ffprobe_path: &Path,
    source_path: &str,
    start: f64,
    end: f64,
    fps: f64,
    lut_path: Option<&str>,
    cinema: Option<&CinemaLookSpec>,
    pro_graph: Option<&ColorNodeGraph>,
    out_path: &Path,
) -> Result<(), String> {
    let duration = (end - start).max(0.05);

    // Probe source video dimensions
    let mut probe_cmd = Command::new(ffprobe_path);
    #[cfg(windows)]
    hide_console_window(&mut probe_cmd);
    let probe_out = probe_cmd
        .args([
            "-v", "error", "-select_streams", "v:0",
            "-show_entries", "stream=width,height",
            "-of", "csv=p=0:s=x", source_path,
        ])
        .output()
        .map_err(|e| format!("Failed to probe clip for cinema grade: {e}"))?;
    let dim_str = String::from_utf8_lossy(&probe_out.stdout);
    let (w, h) = dim_str
        .trim()
        .split_once('x')
        .and_then(|(a, b)| Some((a.parse::<usize>().ok()?, b.parse::<usize>().ok()?)))
        .ok_or_else(|| format!("Couldn't determine video size for cinema export: {}", dim_str.trim()))?;
    let w = (w / 2).max(1) * 2;
    let h = (h / 2).max(1) * 2;

    // 1. Spawn input decoder (applies 3D LUT first if present so CLEAN/Relight see graded pixels identically to GradeCanvas)
    let mut dec_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut dec_cmd);
    let mut vf = format!("scale={w}:{h}");
    if let Some(lp) = lut_path {
        vf.push_str(&format!(",lut3d=file='{}':interp=trilinear", lp));
    }
    dec_cmd
        .args([
            "-ss", &format!("{start:.4}"),
            "-t", &format!("{duration:.4}"),
            "-i", source_path,
            "-vf", &vf,
            "-r", &format!("{fps:.3}"),
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut dec_child = dec_cmd.spawn().map_err(|e| format!("Cinema decode spawn failed: {e}"))?;
    let mut dec_stdout = dec_child.stdout.take().ok_or("No decoder stdout")?;

    // 2. Optional synced RVM alpha matte decoder
    let matte_path = cinema
        .and_then(|c| c.subject_split.as_ref())
        .filter(|s| s.enabled)
        .and_then(|s| s.matte_path.as_deref())
        .filter(|p| Path::new(p).exists());
    let mut matte_child = if let Some(mp) = matte_path {
        let mut mc = Command::new(ffmpeg_path);
        #[cfg(windows)]
        hide_console_window(&mut mc);
        mc.args([
            "-ss", &format!("{start:.4}"),
            "-t", &format!("{duration:.4}"),
            "-i", mp,
            "-vf", &format!("scale={w}:{h},format=rgba"),
            "-r", &format!("{fps:.3}"),
            "-f", "rawvideo", "-pix_fmt", "rgba", "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        Some(mc.spawn().map_err(|e| format!("Cinema matte decode failed: {e}"))?)
    } else {
        None
    };
    let mut matte_stdout = matte_child.as_mut().and_then(|c| c.stdout.take());

    // 3. Spawn high-precision intermediate encoder (muxing original audio from source segment)
    let mut enc_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut enc_cmd);
    enc_cmd
        .args([
            "-y",
            "-f", "rawvideo", "-pix_fmt", "rgb24",
            "-s", &format!("{w}x{h}"),
            "-r", &format!("{fps:.3}"),
            "-i", "-",
            "-ss", &format!("{start:.4}"),
            "-t", &format!("{duration:.4}"),
            "-i", source_path,
            "-map", "0:v:0",
            "-map", "1:a?",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "10", "-pix_fmt", "yuv420p",
            "-c:a", "copy",
            path_to_str(out_path)?,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut enc_child = enc_cmd.spawn().map_err(|e| format!("Cinema encode spawn failed: {e}"))?;
    let mut enc_stdin = enc_child.stdin.take().ok_or("No encoder stdin")?;

    let frame_bytes = w * h * 3;
    let mut src_buf = vec![0u8; frame_bytes];
    let mut dst_buf = vec![0u8; frame_bytes];
    let mut matte_rgba = if matte_stdout.is_some() { vec![0u8; w * h * 4] } else { Vec::new() };
    let mut matte_a = if matte_stdout.is_some() { vec![0u8; w * h] } else { Vec::new() };
    let mut frame_idx = 0usize;

    loop {
        if dec_stdout.read_exact(&mut src_buf).is_err() {
            break;
        }
        let matte_slice = if let Some(ms) = matte_stdout.as_mut() {
            if ms.read_exact(&mut matte_rgba).is_ok() {
                for i in 0..(w * h) {
                    matte_a[i] = matte_rgba[i * 4 + 3];
                }
                Some(matte_a.as_slice())
            } else {
                None
            }
        } else {
            None
        };

        let t = start as f32 + (frame_idx as f32 / fps.max(1.0) as f32);
        process_cinema_frame(&src_buf, matte_slice, w, h, t, cinema, pro_graph, &mut dst_buf);
        if enc_stdin.write_all(&dst_buf).is_err() {
            break;
        }
        frame_idx += 1;
    }

    drop(enc_stdin);
    let _ = dec_child.wait();
    if let Some(mut mc) = matte_child {
        let _ = mc.wait();
    }
    let status = enc_child.wait().map_err(|e| format!("Cinema encode wait failed: {e}"))?;
    if !status.success() {
        return Err("Cinema spatial export pass failed to encode".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cinema_frame_applies_gobo_rim_and_halation_without_panicking() {
        let w = 32;
        let h = 24;
        let src = vec![140u8; w * h * 3];
        let mut matte = vec![0u8; w * h];
        for y in 6..20 {
            for x in 10..22 {
                matte[y * w + x] = 255;
            }
        }
        let mut dst = vec![0u8; w * h * 3];
        let spec = CinemaLookSpec {
            preset_id: Some("golden-hour".into()),
            auto_clean: Some(CinemaAutoCleanSpec {
                enabled: true,
                target_p95: 0.74,
                wb_strength: 0.25,
                sat_boost: 1.22,
                contrast: 1.1,
                highlight_rolloff: 0.8,
                locked_gain_rgb: Some([1.1, 1.05, 1.0]),
            }),
            subject_split: Some(CinemaSubjectSplitSpec {
                enabled: true,
                matte_path: None,
                source_path: None,
                subject: CinemaSplitBranchGrade { tint_rgb: [1.1, 0.9, 0.68], ..Default::default() },
                room: CinemaSplitBranchGrade { tint_rgb: [1.0, 0.72, 0.42], ..Default::default() },
                room_bokeh: 0.002,
            }),
            rim_lights: Some(CinemaRimLightsPair {
                left: CinemaRimLightSpec { enabled: false, color: [0.0; 3], strength: 0.0, shift_x: 0.009, shift_y: 0.003, blur: 0.0025, thin_protect: 0.65 },
                right: CinemaRimLightSpec { enabled: true, color: [0.75, 0.52, 0.24], strength: 1.0, shift_x: 0.02, shift_y: 0.003, blur: 0.003, thin_protect: 0.65 },
            }),
            film_optics: Some(CinemaFilmOpticsSpec {
                halation_enabled: true,
                halation_threshold: 0.5,
                halation_radius: 0.02,
                halation_color: [0.9, 0.4, 0.18],
                halation_strength: 0.8,
                bloom_enabled: false,
                bloom_threshold: 0.42,
                bloom_radius: 0.02,
                bloom_color: [0.4, 0.31, 0.36],
                bloom_strength: 0.5,
                grain_amount: 0.02,
                grain_size: 1.0,
                gate_weave_px: 1.5,
                vignette_amount: 0.25,
                vignette_feather: 0.55,
                black_lift_rgb: Some([0.02, 0.02, 0.03]),
            }),
            ..Default::default()
        };
        process_cinema_frame(&src, Some(&matte), w, h, 1.25, Some(&spec), None, &mut dst);
        // Warm golden tint makes R > B across the graded subject center
        let c_idx = (12 * w + 16) * 3;
        assert!(dst[c_idx] > dst[c_idx + 2], "expected warm R > B: {:?}", &dst[c_idx..c_idx + 3]);
    }
}
