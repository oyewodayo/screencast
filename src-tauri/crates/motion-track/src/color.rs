//! Color cues, Kalman motion prediction, and 2D similarity (translation + scale + rotation)
//! estimation for Briefcast's hybrid motion tracker.
//!
//! Pure Rust with zero external dependencies so `motion-track` stays fast to compile and builds
//! optimised at opt-level 3 even in `tauri dev`.

/// One RGB24 frame, row-major, `width * height * 3` bytes (interleaved R, G, B).
#[derive(Clone, Copy)]
pub struct RgbFrame<'a> {
    pub width: usize,
    pub height: usize,
    pub data: &'a [u8],
}

impl<'a> RgbFrame<'a> {
    /// Converts RGB24 to ITU-R BT.601 luminance (`width * height` bytes).
    pub fn to_gray(&self) -> Vec<u8> {
        let n = self.width * self.height;
        let mut out = Vec::with_capacity(n);
        let src = &self.data[..(n * 3).min(self.data.len())];
        for px in src.chunks_exact(3) {
            let y = (77u32 * px[0] as u32 + 150u32 * px[1] as u32 + 29u32 * px[2] as u32 + 128) >> 8;
            out.push(y as u8);
        }
        out
    }

    #[inline]
    pub fn sample_rgb(&self, x: f64, y: f64) -> [f32; 3] {
        let x = x.clamp(0.0, (self.width.saturating_sub(1)) as f64);
        let y = y.clamp(0.0, (self.height.saturating_sub(1)) as f64);
        let x0 = x.floor() as usize;
        let y0 = y.floor() as usize;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let fx = (x - x0 as f64) as f32;
        let fy = (y - y0 as f64) as f32;
        let w00 = (1.0 - fx) * (1.0 - fy);
        let w10 = fx * (1.0 - fy);
        let w01 = (1.0 - fx) * fy;
        let w11 = fx * fy;
        let i00 = (y0 * self.width + x0) * 3;
        let i10 = (y0 * self.width + x1) * 3;
        let i01 = (y1 * self.width + x0) * 3;
        let i11 = (y1 * self.width + x1) * 3;
        let d = self.data;
        [
            w00 * d[i00] as f32 + w10 * d[i10] as f32 + w01 * d[i01] as f32 + w11 * d[i11] as f32,
            w00 * d[i00 + 1] as f32 + w10 * d[i10 + 1] as f32 + w01 * d[i01 + 1] as f32 + w11 * d[i11 + 1] as f32,
            w00 * d[i00 + 2] as f32 + w10 * d[i10 + 2] as f32 + w01 * d[i01 + 2] as f32 + w11 * d[i11 + 2] as f32,
        ]
    }
}

/// Zero-mean, unit-length RGB appearance template (3 interleaved channels per cell).
/// Captures both luminance texture and color contrast so objects with the same brightness
/// as their background (e.g. colored logos, jerseys, UI badges) stay discriminable.
#[derive(Clone)]
pub struct ColorTemplate {
    pub gw: usize,
    pub gh: usize,
    pub values: Vec<f32>,
}

impl ColorTemplate {
    pub fn grid(w: f64, h: f64, cells: usize) -> (usize, usize) {
        let long = w.max(h).max(1e-6);
        let gw = ((w / long) * cells as f64).round().max(4.0) as usize;
        let gh = ((h / long) * cells as f64).round().max(4.0) as usize;
        (gw, gh)
    }

    pub fn sample_from_rgb(
        frame: RgbFrame,
        cx: f64,
        cy: f64,
        w: f64,
        h: f64,
        angle_rad: f64,
        gw: usize,
        gh: usize,
    ) -> Option<Vec<f32>> {
        let mut values = Vec::with_capacity(gw * gh * 3);
        let (ca, sa) = (angle_rad.cos(), angle_rad.sin());
        for j in 0..gh {
            let v = ((j as f64 + 0.5) / gh as f64 - 0.5) * h;
            for i in 0..gw {
                let u = ((i as f64 + 0.5) / gw as f64 - 0.5) * w;
                let x = cx + u * ca - v * sa;
                let y = cy + u * sa + v * ca;
                let rgb = frame.sample_rgb(x, y);
                // Opponent-tinted RGB: luminance + amplified chroma differences make colored
                // targets stand out cleanly even when grayscale contrast is low.
                let luma = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
                let rg = (rgb[0] - rgb[1]) * 0.85;
                let by = (rgb[2] - 0.5 * (rgb[0] + rgb[1])) * 0.85;
                values.push(luma);
                values.push(rg);
                values.push(by);
            }
        }
        normalize_vec(&mut values).then_some(values)
    }

    pub fn capture(
        frame: RgbFrame,
        cx: f64,
        cy: f64,
        w: f64,
        h: f64,
        angle_rad: f64,
        cells: usize,
    ) -> Option<ColorTemplate> {
        let (gw, gh) = ColorTemplate::grid(w, h, cells);
        ColorTemplate::sample_from_rgb(frame, cx, cy, w, h, angle_rad, gw, gh)
            .map(|values| ColorTemplate { gw, gh, values })
    }

    #[inline]
    pub fn ncc(&self, other: &[f32]) -> f32 {
        self.values.iter().zip(other).map(|(a, b)| a * b).sum()
    }
}

fn normalize_vec(values: &mut [f32]) -> bool {
    let n = values.len() as f32;
    if n < 1.0 {
        return false;
    }
    let mean = values.iter().sum::<f32>() / n;
    let mut len = 0f32;
    for v in values.iter_mut() {
        *v -= mean;
        len += *v * *v;
    }
    let len = len.sqrt();
    if len < 1e-3 {
        return false;
    }
    for v in values.iter_mut() {
        *v /= len;
    }
    true
}

/// Quantized 8x8x8 RGB color histogram (512 bins) with Epanechnikov center weighting
/// (pixels near the center of the box belong more reliably to the object than corner pixels).
const HIST_BINS: usize = 8;
const HIST_LEN: usize = HIST_BINS * HIST_BINS * HIST_BINS;

#[derive(Clone)]
pub struct ColorHistogram {
    bins: [f32; HIST_LEN],
}

impl ColorHistogram {
    pub fn extract(frame: RgbFrame, cx: f64, cy: f64, w: f64, h: f64) -> Option<ColorHistogram> {
        let mut bins = [0f32; HIST_LEN];
        let x0 = (cx - w * 0.5).floor().clamp(0.0, (frame.width - 1) as f64) as usize;
        let y0 = (cy - h * 0.5).floor().clamp(0.0, (frame.height - 1) as f64) as usize;
        let x1 = (cx + w * 0.5).ceil().clamp((x0 + 1) as f64, frame.width as f64) as usize;
        let y1 = (cy + h * 0.5).ceil().clamp((y0 + 1) as f64, frame.height as f64) as usize;
        let step_x = ((x1 - x0) / 24).max(1);
        let step_y = ((y1 - y0) / 24).max(1);
        let inv_hw = 1.0 / (w * 0.5).max(1.0);
        let inv_hh = 1.0 / (h * 0.5).max(1.0);
        let mut total = 0f32;
        let mut y = y0;
        while y < y1 {
            let dy = (y as f64 + 0.5 - cy) * inv_hh;
            let mut x = x0;
            while x < x1 {
                let dx = (x as f64 + 0.5 - cx) * inv_hw;
                let r2 = (dx * dx + dy * dy) as f32;
                let weight = (1.0 - 0.7 * r2).max(0.15);
                let idx = (y * frame.width + x) * 3;
                let r = (frame.data[idx] as usize) >> 5;
                let g = (frame.data[idx + 1] as usize) >> 5;
                let b = (frame.data[idx + 2] as usize) >> 5;
                bins[(r << 6) | (g << 3) | b] += weight;
                total += weight;
                x += step_x;
            }
            y += step_y;
        }
        if total < 1e-3 {
            return None;
        }
        let inv = 1.0 / total;
        for b in bins.iter_mut() {
            *b *= inv;
        }
        Some(ColorHistogram { bins })
    }

    /// Bhattacharyya coefficient in [0, 1]: 1 = identical color distribution.
    pub fn bhattacharyya(&self, other: &ColorHistogram) -> f32 {
        let mut acc = 0f32;
        for (a, b) in self.bins.iter().zip(other.bins.iter()) {
            let prod = a * b;
            if prod > 0.0 {
                acc += prod.sqrt();
            }
        }
        acc.clamp(0.0, 1.0)
    }

    /// Exponential moving average update on high-confidence frames.
    pub fn blend_into(&mut self, newer: &ColorHistogram, alpha: f32) {
        let keep = 1.0 - alpha;
        let mut sum = 0f32;
        for (dst, src) in self.bins.iter_mut().zip(newer.bins.iter()) {
            *dst = *dst * keep + *src * alpha;
            sum += *dst;
        }
        if sum > 1e-6 {
            let inv = 1.0 / sum;
            for v in self.bins.iter_mut() {
                *v *= inv;
            }
        }
    }
}

/// Constant-velocity Kalman filter for `(cx, cy)` plus smoothed log-scale and rotation velocity.
/// Gives reliable next-frame predictions for optical flow & search windows, and gently coasts
/// through short occlusions instead of dropping velocity to zero immediately.
#[derive(Clone, Debug)]
pub struct Kalman2D {
    // State: x, y, vx, vy
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    // Simplified diagonal-coupled covariance per axis: [p_pos, p_pv, p_vel]
    p_pos: f64,
    p_pv: f64,
    p_vel: f64,
    // Smooth angular velocity (rad/frame)
    pub v_rot: f64,
}

impl Kalman2D {
    pub fn new(x: f64, y: f64) -> Self {
        Self {
            x,
            y,
            vx: 0.0,
            vy: 0.0,
            p_pos: 4.0,
            p_pv: 0.0,
            p_vel: 16.0,
            v_rot: 0.0,
        }
    }

    /// Predicts one frame forward, returning predicted `(cx, cy, vx, vy)`.
    pub fn predict(&mut self, occluded: bool) -> (f64, f64, f64, f64) {
        // Gently damp velocity during occlusion so we don't fly off-screen if the object stopped.
        if occluded {
            self.vx *= 0.85;
            self.vy *= 0.85;
            self.v_rot *= 0.7;
        }
        self.x += self.vx;
        self.y += self.vy;
        let q_pos = if occluded { 1.5 } else { 0.45 };
        let q_vel = if occluded { 2.5 } else { 1.8 };
        let new_p_pos = self.p_pos + 2.0 * self.p_pv + self.p_vel + q_pos;
        let new_p_pv = self.p_pv + self.p_vel;
        let new_p_vel = self.p_vel + q_vel;
        self.p_pos = new_p_pos.min(400.0);
        self.p_pv = new_p_pv.min(200.0);
        self.p_vel = new_p_vel.min(200.0);
        (self.x, self.y, self.vx, self.vy)
    }

    /// Incorporates a measurement `(mx, my)` with confidence in `0..1`.
    pub fn update(&mut self, mx: f64, my: f64, confidence: f64) -> (f64, f64) {
        let c = confidence.clamp(0.05, 1.0);
        // High confidence -> low measurement noise -> trusts measurement closely (low lag!).
        // Low confidence -> higher noise -> relies more on motion continuity.
        let r = 0.25 + (1.0 - c) * (1.0 - c) * 14.0;
        let s = self.p_pos + r;
        let k_pos = self.p_pos / s;
        let k_vel = self.p_pv / s;
        let ix = mx - self.x;
        let iy = my - self.y;
        self.x += k_pos * ix;
        self.y += k_pos * iy;
        self.vx += k_vel * ix;
        self.vy += k_vel * iy;
        let p_pos = (1.0 - k_pos) * self.p_pos;
        let p_pv = (1.0 - k_pos) * self.p_pv;
        let p_vel = (self.p_vel - k_vel * self.p_pv).max(0.05);
        self.p_pos = p_pos;
        self.p_pv = p_pv;
        self.p_vel = p_vel;
        (self.x, self.y)
    }

    /// Hard-resets position after a clean re-acquisition jump (keeps velocity zeroed).
    pub fn reset_to(&mut self, x: f64, y: f64) {
        self.x = x;
        self.y = y;
        self.vx = 0.0;
        self.vy = 0.0;
        self.v_rot = 0.0;
        self.p_pos = 4.0;
        self.p_pv = 0.0;
        self.p_vel = 16.0;
    }
}

/// 2D similarity step estimated from point correspondences `p_i -> q_i` around `(cx, cy)`.
#[derive(Clone, Copy, Debug)]
pub struct SimilarityStep {
    pub dx: f64,
    pub dy: f64,
    pub scale: f64,
    pub d_angle_rad: f64,
    pub inliers: usize,
}

/// Robust 2D similarity estimator (translation + uniform scale + in-plane rotation) using
/// deterministic pair-sampling RANSAC followed by closed-form 2D Kabsch/Procrustes refinement
/// over all inliers.
///
/// Handles up to ~50% outlier points (occluders or background bleed at box corners) without
/// biasing rotation or scale.
pub fn estimate_similarity_ransac(
    pairs: &[((f32, f32), (f32, f32))],
    cx: f64,
    cy: f64,
    box_diag: f64,
    track_rotation: bool,
    step_scale_limit: f64,
    step_angle_limit_rad: f64,
) -> Option<SimilarityStep> {
    let n = pairs.len();
    if n < 4 {
        return None;
    }
    let min_sep = (box_diag * 0.16).max(3.0);
    let inlier_thresh = (box_diag * 0.045).clamp(1.25, 4.5);
    let thresh2 = inlier_thresh * inlier_thresh;

    // Build candidate pair indices deterministically (up to 64 well-separated pairs).
    let mut best_inliers: Vec<usize> = Vec::new();
    let stride = (n / 12).max(1);
    let mut tested = 0usize;
    'outer: for a in (0..n).step_by(stride) {
        for b in ((a + 1)..n).step_by(stride) {
            let (p0, q0) = pairs[a];
            let (p1, q1) = pairs[b];
            let vx0 = (p1.0 - p0.0) as f64;
            let vy0 = (p1.1 - p0.1) as f64;
            let d0_sq = vx0 * vx0 + vy0 * vy0;
            if d0_sq < min_sep * min_sep {
                continue;
            }
            let vx1 = (q1.0 - q0.0) as f64;
            let vy1 = (q1.1 - q0.1) as f64;
            let d1_sq = vx1 * vx1 + vy1 * vy1;
            if d1_sq < 1.0 {
                continue;
            }
            let scale = (d1_sq / d0_sq).sqrt();
            if (scale - 1.0).abs() > step_scale_limit * 1.4 {
                continue;
            }
            let (ca, sa) = if track_rotation {
                let inv = 1.0 / (d0_sq.sqrt() * d1_sq.sqrt());
                let c = ((vx0 * vx1 + vy0 * vy1) * inv).clamp(-1.0, 1.0);
                let s = ((vx0 * vy1 - vy0 * vx1) * inv).clamp(-1.0, 1.0);
                let ang = s.atan2(c);
                if ang.abs() > step_angle_limit_rad * 1.4 {
                    continue;
                }
                (c, s)
            } else {
                (1.0, 0.0)
            };
            // Predicted translation of p0 -> q0 under (scale, ca, sa):
            // q = s * R * (p - c) + c + t  =>  t = (q0 - c) - s * R * (p0 - c)
            let ux0 = p0.0 as f64 - cx;
            let uy0 = p0.1 as f64 - cy;
            let tx = (q0.0 as f64 - cx) - scale * (ca * ux0 - sa * uy0);
            let ty = (q0.1 as f64 - cy) - scale * (sa * ux0 + ca * uy0);

            let mut inliers = Vec::with_capacity(n);
            for (k, &(pk, qk)) in pairs.iter().enumerate() {
                let ux = pk.0 as f64 - cx;
                let uy = pk.1 as f64 - cy;
                let px = cx + scale * (ca * ux - sa * uy) + tx;
                let py = cy + scale * (sa * ux + ca * uy) + ty;
                let ex = px - qk.0 as f64;
                let ey = py - qk.1 as f64;
                if ex * ex + ey * ey <= thresh2 {
                    inliers.push(k);
                }
            }
            if inliers.len() > best_inliers.len() {
                best_inliers = inliers;
            }
            tested += 1;
            if tested >= 72 {
                break 'outer;
            }
        }
    }

    if best_inliers.len() < 4 {
        return None;
    }

    // Closed-form 2D Procrustes / least-squares refinement over all inliers.
    let m = best_inliers.len() as f64;
    let (mut mx0, mut my0, mut mx1, mut my1) = (0.0, 0.0, 0.0, 0.0);
    for &idx in &best_inliers {
        let (p, q) = pairs[idx];
        mx0 += p.0 as f64;
        my0 += p.1 as f64;
        mx1 += q.0 as f64;
        my1 += q.1 as f64;
    }
    mx0 /= m;
    my0 /= m;
    mx1 /= m;
    my1 /= m;

    let (mut denom, mut num_c, mut num_s) = (0.0, 0.0, 0.0);
    for &idx in &best_inliers {
        let (p, q) = pairs[idx];
        let ax = p.0 as f64 - mx0;
        let ay = p.1 as f64 - my0;
        let bx = q.0 as f64 - mx1;
        let by = q.1 as f64 - my1;
        denom += ax * ax + ay * ay;
        num_c += ax * bx + ay * by;
        num_s += ax * by - ay * bx;
    }
    if denom < 1e-4 {
        return None;
    }

    let (scale, d_angle_rad) = if track_rotation {
        let a = num_c / denom;
        let b = num_s / denom;
        let s = (a * a + b * b).sqrt().clamp(1.0 - step_scale_limit, 1.0 + step_scale_limit);
        let ang = b.atan2(a).clamp(-step_angle_limit_rad, step_angle_limit_rad);
        (s, ang)
    } else {
        let s = (num_c / denom).clamp(1.0 - step_scale_limit, 1.0 + step_scale_limit);
        (s, 0.0)
    };

    // Map box center (cx, cy) through the refined similarity transform around centroid (mx0, my0).
    let (ca, sa) = (d_angle_rad.cos(), d_angle_rad.sin());
    let rx = cx - mx0;
    let ry = cy - my0;
    let new_cx = mx1 + scale * (ca * rx - sa * ry);
    let new_cy = my1 + scale * (sa * rx + ca * ry);

    Some(SimilarityStep {
        dx: new_cx - cx,
        dy: new_cy - cy,
        scale,
        d_angle_rad,
        inliers: best_inliers.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn similarity_ransac_recovers_translation_scale_and_rotation_with_outliers() {
        let (cx, cy) = (160.0, 120.0);
        let true_dx = 5.5;
        let true_dy = -3.2;
        let true_scale = 1.06;
        let true_ang = 8.0_f64.to_radians();
        let (ca, sa) = (true_ang.cos(), true_ang.sin());
        let mut pairs = Vec::new();
        for j in -3..=3 {
            for i in -3..=3 {
                let px = cx + i as f64 * 6.0;
                let py = cy + j as f64 * 6.0;
                let rx = px - cx;
                let ry = py - cy;
                let qx = cx + true_scale * (ca * rx - sa * ry) + true_dx;
                let qy = cy + true_scale * (sa * rx + ca * ry) + true_dy;
                pairs.push(((px as f32, py as f32), (qx as f32, qy as f32)));
            }
        }
        // Inject ~30% gross outliers (simulating occlusion / background bleed)
        for k in (0..pairs.len()).step_by(3) {
            pairs[k].1 = (pairs[k].0 .0 + 25.0, pairs[k].0 .1 - 18.0);
        }
        let est = estimate_similarity_ransac(&pairs, cx, cy, 60.0, true, 0.15, 0.35).unwrap();
        assert!((est.dx - true_dx).abs() < 0.15, "dx {} vs {}", est.dx, true_dx);
        assert!((est.dy - true_dy).abs() < 0.15, "dy {} vs {}", est.dy, true_dy);
        assert!((est.scale - true_scale).abs() < 0.01, "scale {} vs {}", est.scale, true_scale);
        assert!(
            (est.d_angle_rad - true_ang).abs() < 0.01,
            "ang {} vs {}",
            est.d_angle_rad.to_degrees(),
            true_ang.to_degrees()
        );
    }

    #[test]
    fn kalman_tracks_constant_velocity_and_coasts_during_occlusion() {
        let mut kf = Kalman2D::new(100.0, 50.0);
        for k in 1..=10 {
            kf.predict(false);
            kf.update(100.0 + 4.0 * k as f64, 50.0 - 2.0 * k as f64, 0.95);
        }
        let (px, py, vx, vy) = kf.predict(true);
        assert!((vx - 4.0 * 0.85).abs() < 1.0, "vx={vx}");
        assert!((vy - (-2.0) * 0.85).abs() < 1.0, "vy={vy}");
        assert!(px > 141.0 && py < 29.5, "px={px}, py={py}");
    }
}
