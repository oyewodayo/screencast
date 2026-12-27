//! Stage 3 Pro Color Node Graph (Serial, Parallel, Layer, Outside), Log Wheels,
//! RGB + 6 HSL Curves, HSL/Luma Qualifiers, Power Windows, and Auto Shot Match.

use crate::color::cst::{decode_transfer, encode_transfer, transform_pixel, PrimaryGrade, Rgb32};
use crate::schema::ColorSpace;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColorNodeKind {
    Serial,
    Parallel,
    Layer,
    /// Automatically receives the inverted matte of its parent node (e.g. grade background outside skin/window).
    Outside,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogWheels {
    #[serde(default)]
    pub shadows: [f32; 3],
    #[serde(default)]
    pub midtones: [f32; 3],
    #[serde(default)]
    pub highlights: [f32; 3],
    #[serde(default = "default_low_range")]
    pub low_range: f32,
    #[serde(default = "default_high_range")]
    pub high_range: f32,
}

fn default_low_range() -> f32 {
    0.33
}

fn default_high_range() -> f32 {
    0.66
}

impl Default for LogWheels {
    fn default() -> Self {
        Self {
            shadows: [0.0; 3],
            midtones: [0.0; 3],
            highlights: [0.0; 3],
            low_range: 0.33,
            high_range: 0.66,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurvePoint {
    pub x: f32,
    pub y: f32,
}

/// Evaluates a piecewise-smooth monotone curve sorted by `x` in `[0, 1]`.
pub fn eval_curve(points: &[CurvePoint], x: f32, identity_default: f32) -> f32 {
    if points.is_empty() {
        return identity_default;
    }
    if x <= points[0].x {
        return points[0].y;
    }
    let last = points.len() - 1;
    if x >= points[last].x {
        return points[last].y;
    }
    for i in 0..last {
        let a = &points[i];
        let b = &points[i + 1];
        if x >= a.x && x <= b.x {
            let span = (b.x - a.x).max(1e-6);
            let t = ((x - a.x) / span).clamp(0.0, 1.0);
            // Smoothstep Hermite interpolation for pleasant grading rolloff
            let s = t * t * (3.0 - 2.0 * t);
            return a.y + (b.y - a.y) * s;
        }
    }
    identity_default
}

/// RGB/Luma + 6 DaVinci Resolve HSL Curves.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorCurves {
    #[serde(default)]
    pub luma: Vec<CurvePoint>,
    #[serde(default)]
    pub red: Vec<CurvePoint>,
    #[serde(default)]
    pub green: Vec<CurvePoint>,
    #[serde(default)]
    pub blue: Vec<CurvePoint>,
    /// Delta hue shift (-0.5..0.5) by input hue (0..1).
    #[serde(default)]
    pub hue_vs_hue: Vec<CurvePoint>,
    /// Saturation multiplier (0..2, default 1) by input hue.
    #[serde(default)]
    pub hue_vs_sat: Vec<CurvePoint>,
    /// Luma offset (-0.5..0.5) by input hue.
    #[serde(default)]
    pub hue_vs_lum: Vec<CurvePoint>,
    /// Saturation multiplier (0..2) by input luminance.
    #[serde(default)]
    pub lum_vs_sat: Vec<CurvePoint>,
    /// Saturation multiplier (0..2) by input saturation.
    #[serde(default)]
    pub sat_vs_sat: Vec<CurvePoint>,
    /// Luma offset (-0.5..0.5) by input saturation.
    #[serde(default)]
    pub sat_vs_lum: Vec<CurvePoint>,
}

/// Secondary HSL/Luma Qualifier (e.g. isolate skin tones or blue sky).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HslQualifier {
    pub enabled: bool,
    /// Center hue in degrees (0..360) and half-width in degrees.
    pub hue_center_deg: f32,
    pub hue_width_deg: f32,
    pub hue_softness_deg: f32,
    pub sat_min: f32,
    pub sat_max: f32,
    pub lum_min: f32,
    pub lum_max: f32,
    pub softness: f32,
    pub invert: bool,
}

impl HslQualifier {
    /// Evaluates matte alpha in `[0, 1]` for an RGB pixel.
    pub fn matte(&self, rgb: Rgb32) -> f32 {
        if !self.enabled {
            return 1.0;
        }
        let (h_deg, s, l) = rgb_to_hsl_deg(rgb);
        let mut dh = (h_deg - self.hue_center_deg).abs() % 360.0;
        if dh > 180.0 {
            dh = 360.0 - dh;
        }
        let h_alpha = soft_band_max(dh, self.hue_width_deg, self.hue_softness_deg.max(1.0));
        let s_alpha = soft_range(s, self.sat_min, self.sat_max, self.softness.max(0.01));
        let l_alpha = soft_range(l, self.lum_min, self.lum_max, self.softness.max(0.01));
        let a = (h_alpha * s_alpha * l_alpha).clamp(0.0, 1.0);
        if self.invert { 1.0 - a } else { a }
    }
}

/// Spatial Power Window mask (ellipse, rectangle, or linear gradient in normalized 0..1 frame coords).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerWindow {
    pub enabled: bool,
    pub shape: String, // "ellipse" | "rectangle" | "linear"
    pub cx: f32,
    pub cy: f32,
    pub rx: f32,
    pub ry: f32,
    #[serde(default)]
    pub rotation_deg: Option<f32>,
    pub feather: f32,
    pub invert: bool,
}

impl PowerWindow {
    pub fn matte(&self, u: f32, v: f32) -> f32 {
        if !self.enabled {
            return 1.0;
        }
        let rad = self.rotation_deg.unwrap_or(0.0).to_radians();
        let cos_r = rad.cos();
        let sin_r = rad.sin();
        let ox = u - self.cx;
        let oy = v - self.cy;
        let rot_x = ox * cos_r + oy * sin_r;
        let rot_y = -ox * sin_r + oy * cos_r;
        let f = self.feather.clamp(0.001, 1.0);
        let a = if self.shape == "linear" {
            let span = (self.ry * f * 2.0).max(0.02);
            (0.5 - rot_y / span).clamp(0.0, 1.0)
        } else {
            let dx = rot_x / self.rx.max(1e-4);
            let dy = rot_y / self.ry.max(1e-4);
            let dist = if self.shape == "rectangle" {
                dx.abs().max(dy.abs())
            } else {
                (dx * dx + dy * dy).sqrt()
            };
            (1.0 - ((dist - (1.0 - f)) / f).clamp(0.0, 1.0)).clamp(0.0, 1.0)
        };
        if self.invert { 1.0 - a } else { a }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorNode {
    pub id: String,
    pub label: String,
    pub kind: ColorNodeKind,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_one")]
    pub key_output_gain: f32,
    #[serde(default)]
    pub primary: PrimaryGrade,
    #[serde(default)]
    pub log_wheels: LogWheels,
    #[serde(default)]
    pub curves: ColorCurves,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qualifier: Option<HslQualifier>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<PowerWindow>,
    /// Parent node id for `Outside` or `Parallel` branching.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_one() -> f32 {
    1.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorNodeGraph {
    pub input_space: ColorSpace,
    pub output_space: ColorSpace,
    pub tonemap_hdr_to_sdr: bool,
    pub nodes: Vec<ColorNode>,
}

impl Default for ColorNodeGraph {
    fn default() -> Self {
        Self {
            input_space: ColorSpace::Rec709,
            output_space: ColorSpace::Rec709,
            tonemap_hdr_to_sdr: true,
            nodes: vec![ColorNode {
                id: "node_1".to_string(),
                label: "Primary".to_string(),
                kind: ColorNodeKind::Serial,
                enabled: true,
                key_output_gain: 1.0,
                primary: PrimaryGrade::default(),
                log_wheels: LogWheels::default(),
                curves: ColorCurves::default(),
                qualifier: None,
                window: None,
                parent_id: None,
            }],
        }
    }
}

fn apply_node_color(rgb: Rgb32, node: &ColorNode) -> Rgb32 {
    // 1. Primary grade via CST linear/log math (same space in/out so nodes compose cleanly).
    let mut c = transform_pixel(
        rgb,
        ColorSpace::Rec709,
        ColorSpace::Rec709,
        Some(&node.primary),
        false,
    );

    // 2. Log wheels (Shadows / Midtones / Highlights zoned by luma).
    let luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    let sh_w = (1.0 - (luma / node.log_wheels.low_range.max(0.05)).clamp(0.0, 1.0)).powi(2);
    let hi_w = ((luma - node.log_wheels.high_range) / (1.0 - node.log_wheels.high_range).max(0.05))
        .clamp(0.0, 1.0)
        .powi(2);
    let mid_w = (1.0 - sh_w - hi_w).max(0.0);
    for ch in 0..3 {
        c[ch] = (c[ch]
            + node.log_wheels.shadows[ch] * sh_w * 0.4
            + node.log_wheels.midtones[ch] * mid_w * 0.4
            + node.log_wheels.highlights[ch] * hi_w * 0.4)
            .clamp(0.0, 1.0);
    }

    // 3. RGB / Luma Curves
    if !node.curves.luma.is_empty() {
        let l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        let target_l = eval_curve(&node.curves.luma, l, l);
        let delta = target_l - l;
        for ch in 0..3 {
            c[ch] = (c[ch] + delta).clamp(0.0, 1.0);
        }
    }
    if !node.curves.red.is_empty() {
        c[0] = eval_curve(&node.curves.red, c[0], c[0]).clamp(0.0, 1.0);
    }
    if !node.curves.green.is_empty() {
        c[1] = eval_curve(&node.curves.green, c[1], c[1]).clamp(0.0, 1.0);
    }
    if !node.curves.blue.is_empty() {
        c[2] = eval_curve(&node.curves.blue, c[2], c[2]).clamp(0.0, 1.0);
    }

    // 4. 6 HSL Curves
    let has_hsl = !node.curves.hue_vs_hue.is_empty()
        || !node.curves.hue_vs_sat.is_empty()
        || !node.curves.hue_vs_lum.is_empty()
        || !node.curves.lum_vs_sat.is_empty()
        || !node.curves.sat_vs_sat.is_empty()
        || !node.curves.sat_vs_lum.is_empty();
    if has_hsl {
        let (mut h_deg, mut s, mut l) = rgb_to_hsl_deg(c);
        let h_norm = (h_deg / 360.0).clamp(0.0, 1.0);
        if !node.curves.hue_vs_hue.is_empty() {
            let dh = eval_curve(&node.curves.hue_vs_hue, h_norm, 0.0);
            h_deg = (h_deg + dh * 360.0).rem_euclid(360.0);
        }
        if !node.curves.hue_vs_sat.is_empty() {
            s *= eval_curve(&node.curves.hue_vs_sat, h_norm, 1.0).max(0.0);
        }
        if !node.curves.hue_vs_lum.is_empty() {
            l += eval_curve(&node.curves.hue_vs_lum, h_norm, 0.0);
        }
        if !node.curves.lum_vs_sat.is_empty() {
            s *= eval_curve(&node.curves.lum_vs_sat, l.clamp(0.0, 1.0), 1.0).max(0.0);
        }
        if !node.curves.sat_vs_sat.is_empty() {
            s *= eval_curve(&node.curves.sat_vs_sat, s.clamp(0.0, 1.0), 1.0).max(0.0);
        }
        if !node.curves.sat_vs_lum.is_empty() {
            l += eval_curve(&node.curves.sat_vs_lum, s.clamp(0.0, 1.0), 0.0);
        }
        c = hsl_deg_to_rgb(h_deg, s.clamp(0.0, 1.0), l.clamp(0.0, 1.0));
    }

    c
}

/// Evaluates the full `ColorNodeGraph` (Input CST → Serial/Parallel/Layer/Outside nodes → Output CST)
/// at normalized frame coordinate `(u, v)`.
pub fn evaluate_color_graph(graph: &ColorNodeGraph, rgb: Rgb32, u: f32, v: f32) -> Rgb32 {
    // Convert input space -> normalized working grading space first.
    let mut cur = transform_pixel(rgb, graph.input_space, ColorSpace::Rec709, None, false);
    let mut last_matte: f32 = 1.0;
    let mut parallel_accum: Option<(Rgb32, usize)> = None;

    for node in &graph.nodes {
        if !node.enabled {
            continue;
        }
        let mut matte = node.key_output_gain.clamp(0.0, 1.0);
        if let Some(q) = &node.qualifier {
            matte *= q.matte(cur);
        }
        if let Some(w) = &node.window {
            matte *= w.matte(u, v);
        }

        match node.kind {
            ColorNodeKind::Outside => {
                let out_matte = (1.0 - last_matte) * node.key_output_gain.clamp(0.0, 1.0);
                let graded = apply_node_color(cur, node);
                cur = lerp_rgb(cur, graded, out_matte);
            }
            ColorNodeKind::Parallel => {
                let graded = lerp_rgb(cur, apply_node_color(cur, node), matte);
                parallel_accum = match parallel_accum {
                    Some((acc, n)) => Some(([acc[0] + graded[0], acc[1] + graded[1], acc[2] + graded[2]], n + 1)),
                    None => Some((graded, 1)),
                };
            }
            ColorNodeKind::Layer | ColorNodeKind::Serial => {
                if let Some((acc, n)) = parallel_accum.take() {
                    cur = [acc[0] / n as f32, acc[1] / n as f32, acc[2] / n as f32];
                }
                let graded = apply_node_color(cur, node);
                cur = lerp_rgb(cur, graded, matte);
                last_matte = matte;
            }
        }
    }

    if let Some((acc, n)) = parallel_accum.take() {
        cur = [acc[0] / n as f32, acc[1] / n as f32, acc[2] / n as f32];
    }

    // Final ODT to output color space.
    transform_pixel(
        cur,
        ColorSpace::Rec709,
        graph.output_space,
        None,
        graph.tonemap_hdr_to_sdr,
    )
}

/// Bakes all non-spatial color nodes in `graph` into a `.cube` 3D LUT string.
pub fn bake_color_graph_cube_lut(graph: &ColorNodeGraph, size: usize) -> String {
    let n = size.clamp(2, 65);
    let denom = (n - 1) as f32;
    let mut out = String::with_capacity(n * n * n * 28 + 128);
    out.push_str(&format!(
        "TITLE \"Briefcast Color Graph\"\nLUT_3D_SIZE {}\nDOMAIN_MIN 0.0 0.0 0.0\nDOMAIN_MAX 1.0 1.0 1.0\n",
        n
    ));
    for bi in 0..n {
        let b = bi as f32 / denom;
        for gi in 0..n {
            let g = gi as f32 / denom;
            for ri in 0..n {
                let r = ri as f32 / denom;
                let [or, og, ob] = evaluate_color_graph(graph, [r, g, b], 0.5, 0.5);
                out.push_str(&format!("{:.6} {:.6} {:.6}\n", or, og, ob));
            }
        }
    }
    out
}

/// RGB channel summary stats for Auto Shot Matching (mean & standard deviation in 0..1).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameColorStats {
    pub mean: [f32; 3],
    pub std_dev: [f32; 3],
}

/// Computes a `PrimaryGrade` that matches `source` shot statistics to `reference` still statistics
/// (Reinhard statistical color transfer adapted to Resolve Lift/Gain/Offset).
pub fn compute_shot_match_grade(source: FrameColorStats, reference: FrameColorStats) -> PrimaryGrade {
    let mut gain = [1.0_f32; 3];
    let mut offset = [0.0_f32; 3];
    for ch in 0..3 {
        let src_sd = source.std_dev[ch].max(0.02);
        let ref_sd = reference.std_dev[ch].max(0.02);
        let g = (ref_sd / src_sd).clamp(0.4, 2.5);
        // Convert means to ACEScct log approximation so offset matches PrimaryGrade's grading space.
        let src_log = encode_transfer(ColorSpace::AcesCct, decode_transfer(ColorSpace::Rec709, source.mean[ch]));
        let ref_log = encode_transfer(ColorSpace::AcesCct, decode_transfer(ColorSpace::Rec709, reference.mean[ch]));
        gain[ch] = g;
        offset[ch] = (ref_log - src_log * g).clamp(-0.6, 0.6);
    }
    PrimaryGrade {
        gain,
        offset,
        ..PrimaryGrade::default()
    }
}

fn lerp_rgb(a: Rgb32, b: Rgb32, t: f32) -> Rgb32 {
    let k = t.clamp(0.0, 1.0);
    [
        a[0] + (b[0] - a[0]) * k,
        a[1] + (b[1] - a[1]) * k,
        a[2] + (b[2] - a[2]) * k,
    ]
}

fn soft_band_max(dist: f32, width: f32, softness: f32) -> f32 {
    if dist <= width {
        1.0
    } else if dist >= width + softness {
        0.0
    } else {
        1.0 - (dist - width) / softness
    }
}

fn soft_range(val: f32, lo: f32, hi: f32, softness: f32) -> f32 {
    let a = if val >= lo {
        1.0
    } else {
        (1.0 - (lo - val) / softness).clamp(0.0, 1.0)
    };
    let b = if val <= hi {
        1.0
    } else {
        (1.0 - (val - hi) / softness).clamp(0.0, 1.0)
    };
    a * b
}

pub fn rgb_to_hsl_deg(rgb: Rgb32) -> (f32, f32, f32) {
    let r = rgb[0].clamp(0.0, 1.0);
    let g = rgb[1].clamp(0.0, 1.0);
    let b = rgb[2].clamp(0.0, 1.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = 0.5 * (max + min);
    let d = max - min;
    if d < 1e-6 {
        return (0.0, 0.0, l);
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let h = if (max - r).abs() < 1e-6 {
        ((g - b) / d + if g < b { 6.0 } else { 0.0 }) * 60.0
    } else if (max - g).abs() < 1e-6 {
        ((b - r) / d + 2.0) * 60.0
    } else {
        ((r - g) / d + 4.0) * 60.0
    };
    (h.rem_euclid(360.0), s, l)
}

pub fn hsl_deg_to_rgb(h_deg: f32, s: f32, l: f32) -> Rgb32 {
    if s < 1e-6 {
        return [l, l, l];
    }
    let q = if l < 0.5 { l * (1.0 + s) } else { l + s - l * s };
    let p = 2.0 * l - q;
    let hk = (h_deg.rem_euclid(360.0)) / 360.0;
    let hue2rgb = |mut t: f32| -> f32 {
        if t < 0.0 { t += 1.0; }
        if t > 1.0 { t -= 1.0; }
        if t < 1.0 / 6.0 { return p + (q - p) * 6.0 * t; }
        if t < 0.5 { return q; }
        if t < 2.0 / 3.0 { return p + (q - p) * (2.0 / 3.0 - t) * 6.0; }
        p
    };
    [hue2rgb(hk + 1.0 / 3.0), hue2rgb(hk), hue2rgb(hk - 1.0 / 3.0)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qualifier_and_outside_node_split_foreground_and_background() {
        let mut graph = ColorNodeGraph::default();
        // Node 1 isolates green pixels and boosts brightness; Node 2 (Outside) desaturates everything else.
        graph.nodes[0].qualifier = Some(HslQualifier {
            enabled: true,
            hue_center_deg: 120.0,
            hue_width_deg: 25.0,
            hue_softness_deg: 10.0,
            sat_min: 0.3,
            sat_max: 1.0,
            lum_min: 0.1,
            lum_max: 0.9,
            softness: 0.05,
            invert: false,
        });
        graph.nodes[0].primary.exposure = 0.5;
        graph.nodes.push(ColorNode {
            id: "node_outside".into(),
            label: "Outside".into(),
            kind: ColorNodeKind::Outside,
            enabled: true,
            key_output_gain: 1.0,
            primary: PrimaryGrade {
                saturation: 0.0,
                ..PrimaryGrade::default()
            },
            log_wheels: LogWheels::default(),
            curves: ColorCurves::default(),
            qualifier: None,
            window: None,
            parent_id: Some("node_1".into()),
        });

        let green_out = evaluate_color_graph(&graph, [0.1, 0.7, 0.1], 0.5, 0.5);
        assert!(green_out[1] > 0.72, "qualified green should brighten: {:?}", green_out);

        let red_out = evaluate_color_graph(&graph, [0.8, 0.1, 0.1], 0.5, 0.5);
        assert!(
            (red_out[0] - red_out[1]).abs() < 0.05,
            "outside node should desaturate non-green pixel: {:?}",
            red_out
        );
    }

    #[test]
    fn shot_match_produces_valid_gain_and_offset() {
        let dark = FrameColorStats { mean: [0.25, 0.25, 0.30], std_dev: [0.10, 0.10, 0.10] };
        let bright = FrameColorStats { mean: [0.55, 0.52, 0.48], std_dev: [0.18, 0.18, 0.16] };
        let grade = compute_shot_match_grade(dark, bright);
        assert!(grade.gain[0] > 1.5);
        assert!(grade.gain[2] < grade.gain[0]);
    }

    #[test]
    fn linear_and_rotated_power_window_matches_expected_matte() {
        let win = PowerWindow {
            enabled: true,
            shape: "linear".into(),
            cx: 0.5,
            cy: 0.5,
            rx: 0.3,
            ry: 0.25,
            rotation_deg: Some(0.0),
            feather: 0.4,
            invert: false,
        };
        assert!(win.matte(0.5, 0.1) > 0.95);
        assert!(win.matte(0.5, 0.9) < 0.05);
    }
}
