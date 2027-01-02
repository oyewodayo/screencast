//! Follows a picked region through a run of video frames - what Briefcast's motion
//! tracking pins text, stickers, blur regions, PiP layers and adjustment layers to.
//!
//! Hybrid pure-Rust visual tracker:
//! - Pyramidal Lucas-Kanade optical flow (Bouguet's formulation, sub-pixel) with Forward-Backward
//!   error + patch NCC filtering (Median Flow).
//! - Robust 2D Similarity RANSAC + Procrustes refinement for translation, scale, AND in-plane
//!   rotation (shrugs off background bleed and partial occluders).
//! - Constant-velocity Kalman prediction that improves fast-motion flow convergence and coasts
//!   smoothly into occlusion search windows.
//! - Color-aware opponent-channel multi-template appearance bank (anchor template + adapted
//!   high-confidence views) fused with an Epanechnikov-weighted 8x8x8 RGB color histogram
//!   (Bhattacharyya similarity) for drift anchoring and occlusion/cut re-acquisition.
//! - Also exposes `estimate_step_rotation` so Briefcast's optional ONNX VitTrack neural tracker
//!   can fuse neural bounding boxes with sub-degree optical-flow rotation.
//!
//! Nothing here knows about files, time or the editor: frames in, boxes out, in the frames' own
//! pixels. `smooth` / `smooth_with_rotation` and `bridge_short_gaps` clean up finished tracks.

mod color;
mod finder;
pub use color::{ColorHistogram, ColorTemplate, Kalman2D, RgbFrame, SimilarityStep};
pub use finder::{suppress_overlaps, Detection, Finder};

/// One grayscale frame, row-major, `width * height` bytes.
#[derive(Clone, Copy)]
pub struct GrayFrame<'a> {
    pub width: usize,
    pub height: usize,
    pub data: &'a [u8],
}

/// Where the tracked region is in one frame, in that frame's pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// Centre of the box.
    pub cx: f64,
    pub cy: f64,
    /// Size of the box (it scales as the object grows or shrinks on screen).
    pub w: f64,
    pub h: f64,
    /// Cumulative in-plane rotation in degrees relative to the picked frame (0 at start).
    pub rotation: f64,
    /// 0..1: how sure this frame is - 0 while the object is lost (the box is then held).
    pub confidence: f64,
    pub lost: bool,
}

// Lucas-Kanade window radius (15x15) and iteration limits, per pyramid level.
const LK_RADIUS: i32 = 7;
const LK_MAX_ITERS: usize = 12;
const LK_EPSILON: f32 = 0.01;
// A window whose gradient matrix's smaller eigenvalue (per pixel) is below this has no texture to
// lock onto in some direction.
const LK_MIN_EIGEN: f32 = 1e-3 * 255.0 * 255.0 / 32.0;
// The coarsest level's shorter side is at least this many pixels.
const PYRAMID_MIN_SIDE: usize = 32;
const PYRAMID_MAX_LEVELS: usize = 4;
// Median Flow's grid of points, and its forward-backward error at which a step counts as failed.
const GRID: usize = 10;
const FB_FAIL_PX: f32 = 10.0;
// Tracked points' neighbourhoods normally correlate > 0.8 frame to frame; when even the median
// doesn't, the object has gone (covered, cut away) and the points are only following background.
const MIN_MEDIAN_NCC: f32 = 0.3;
const MIN_POINTS: usize = 4;
// NCC patch radius for each point (9x9).
const NCC_RADIUS: i32 = 4;
// Largest scale and rotation change accepted in one step, and overall scale clamp.
const STEP_SCALE_LIMIT: f64 = 0.12;
const STEP_ANGLE_LIMIT_RAD: f64 = 0.2617993878; // 15 deg per frame
const SCALE_RANGE: (f64, f64) = (0.15, 6.0);
// Appearance template: sampled on a grid with this many cells along its longer side.
const TEMPLATE_CELLS: usize = 24;
// Maximum number of adapted appearance views kept alongside the immutable anchor template.
const MAX_ADAPTED_TEMPLATES: usize = 4;
const ADAPT_MIN_FRAMES: usize = 12;
// Every this many tracked frames the box is checked against the object's own appearance nearby
// and pulled back onto it when that matches clearly better - flow alone slides slowly off a
// plain-coloured object (a dark suit, a wall) without ever "failing".
const ANCHOR_EVERY: usize = 4;
const ANCHOR_GAIN: f32 = 0.07;
// The coarse search's template grid, and how many of its best spots are refined.
const COARSE_TEMPLATE_CELLS: usize = 12;
const SEARCH_CANDIDATES: usize = 6;
// A candidate found by appearance search is accepted at or above this score.
const REACQUIRE_NCC: f32 = 0.60;
const REACQUIRE_COLOR_SCORE: f32 = 0.58;
// Mean absolute grey-level change between consecutive frames above which the picture has cut to
// another shot: whatever the box was on is gone, so it's searched for rather than followed.
const CUT_MEAN_DIFF: f64 = 30.0;

// Mean absolute difference of two frames, sampled on a coarse grid (cheap, and plenty for a cut).
fn mean_frame_diff(a: &[u8], b: &[u8]) -> f64 {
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

// Extra room around the region a step needs, so the next step can usually reuse its pyramid.
const REGION_PAD: f64 = 48.0;
// Consecutive frames of the box looking nothing like the object before flow is distrusted.
const DRIFT_NCC: f32 = 0.15;
const DRIFT_FRAMES: usize = 8;

struct Level {
    w: usize,
    h: usize,
    img: Vec<f32>,
    gx: Vec<f32>,
    gy: Vec<f32>,
}

struct Pyramid {
    levels: Vec<Level>,
}

impl Level {
    fn new(w: usize, h: usize, img: Vec<f32>) -> Level {
        let (gx, gy) = scharr(&img, w, h);
        Level { w, h, img, gx, gy }
    }

    // Bilinear sample of `buf` (one of this level's images) at (x, y), clamped to the edges.
    #[inline]
    fn sample(&self, buf: &[f32], x: f32, y: f32) -> f32 {
        let x = x.clamp(0.0, (self.w - 1) as f32 - 1e-3);
        let y = y.clamp(0.0, (self.h - 1) as f32 - 1e-3);
        let (x0, y0) = (x as usize, y as usize);
        let (fx, fy) = (x - x0 as f32, y - y0 as f32);
        let i = y0 * self.w + x0;
        let top = buf[i] + (buf[i + 1] - buf[i]) * fx;
        let bottom = buf[i + self.w] + (buf[i + self.w + 1] - buf[i + self.w]) * fx;
        top + (bottom - top) * fy
    }
}

// The (2r+1)^2 window of `buf` centred on (x, y), bilinearly sampled, into `out` (row-major).
#[inline]
fn gather(level: &Level, buf: &[f32], x: f32, y: f32, r: i32, out: &mut [f32]) {
    let (xf, yf) = (x.floor(), y.floor());
    let (x0, y0) = (xf as i64, yf as i64);
    let r64 = r as i64;
    if x0 - r64 >= 0 && y0 - r64 >= 0 && x0 + r64 + 1 < level.w as i64 && y0 + r64 + 1 < level.h as i64 {
        let (fx, fy) = (x - xf, y - yf);
        let (w00, w10, w01, w11) = ((1.0 - fx) * (1.0 - fy), fx * (1.0 - fy), (1.0 - fx) * fy, fx * fy);
        let stride = level.w;
        let mut k = 0;
        for dy in -r64..=r64 {
            let row = (y0 + dy) as usize * stride;
            for dx in -r64..=r64 {
                let i = row + (x0 + dx) as usize;
                out[k] = w00 * buf[i] + w10 * buf[i + 1] + w01 * buf[i + stride] + w11 * buf[i + stride + 1];
                k += 1;
            }
        }
    } else {
        let mut k = 0;
        for dy in -r..=r {
            for dx in -r..=r {
                out[k] = level.sample(buf, x + dx as f32, y + dy as f32);
                k += 1;
            }
        }
    }
}

// Scharr derivative (scaled to the image's own units per pixel), edges replicated.
fn scharr(img: &[f32], w: usize, h: usize) -> (Vec<f32>, Vec<f32>) {
    let mut gx = vec![0f32; w * h];
    let mut gy = vec![0f32; w * h];
    if w < 3 || h < 3 {
        return (gx, gy);
    }
    for y in 1..h - 1 {
        let (up, row, down) = (&img[(y - 1) * w..y * w], &img[y * w..(y + 1) * w], &img[(y + 1) * w..(y + 2) * w]);
        let (ox, oy) = (&mut gx[y * w..(y + 1) * w], &mut gy[y * w..(y + 1) * w]);
        for x in 1..w - 1 {
            ox[x] = (3.0 * (up[x + 1] - up[x - 1]) + 10.0 * (row[x + 1] - row[x - 1]) + 3.0 * (down[x + 1] - down[x - 1])) * (1.0 / 32.0);
            oy[x] = (3.0 * (down[x - 1] - up[x - 1]) + 10.0 * (down[x] - up[x]) + 3.0 * (down[x + 1] - up[x + 1])) * (1.0 / 32.0);
        }
    }
    let at = |x: isize, y: isize| -> f32 { img[(y.clamp(0, h as isize - 1) as usize) * w + x.clamp(0, w as isize - 1) as usize] };
    let mut edge = |x: isize, y: isize| {
        let i = y as usize * w + x as usize;
        gx[i] = (3.0 * (at(x + 1, y - 1) - at(x - 1, y - 1)) + 10.0 * (at(x + 1, y) - at(x - 1, y)) + 3.0 * (at(x + 1, y + 1) - at(x - 1, y + 1))) / 32.0;
        gy[i] = (3.0 * (at(x - 1, y + 1) - at(x - 1, y - 1)) + 10.0 * (at(x, y + 1) - at(x, y - 1)) + 3.0 * (at(x + 1, y + 1) - at(x + 1, y - 1))) / 32.0;
    };
    for x in 0..w as isize {
        edge(x, 0);
        edge(x, h as isize - 1);
    }
    for y in 1..h as isize - 1 {
        edge(0, y);
        edge(w as isize - 1, y);
    }
    (gx, gy)
}

// Half-size with a 5-tap binomial low-pass first, so the coarse levels don't alias.
fn downsample(img: &[f32], w: usize, h: usize) -> (Vec<f32>, usize, usize) {
    let (nw, nh) = (w.div_ceil(2), h.div_ceil(2));
    const K: [f32; 5] = [1.0 / 16.0, 4.0 / 16.0, 6.0 / 16.0, 4.0 / 16.0, 1.0 / 16.0];
    let mut tmp = vec![0f32; nw * h];
    for y in 0..h {
        let row = &img[y * w..(y + 1) * w];
        for nx in 0..nw {
            let cx = (2 * nx) as isize;
            let mut acc = 0f32;
            for (k, kv) in K.iter().enumerate() {
                acc += kv * row[(cx + k as isize - 2).clamp(0, w as isize - 1) as usize];
            }
            tmp[y * nw + nx] = acc;
        }
    }
    let mut out = vec![0f32; nw * nh];
    for ny in 0..nh {
        let cy = (2 * ny) as isize;
        for nx in 0..nw {
            let mut acc = 0f32;
            for (k, kv) in K.iter().enumerate() {
                acc += kv * tmp[(cy + k as isize - 2).clamp(0, h as isize - 1) as usize * nw + nx];
            }
            out[ny * nw + nx] = acc;
        }
    }
    (out, nw, nh)
}

impl Pyramid {
    fn build(frame: GrayFrame) -> Pyramid {
        Pyramid::build_roi(frame, (0, 0, frame.width, frame.height))
    }

    fn build_roi(frame: GrayFrame, (x0, y0, w, h): (usize, usize, usize, usize)) -> Pyramid {
        let mut base: Vec<f32> = Vec::with_capacity(w * h);
        for y in y0..y0 + h {
            base.extend(frame.data[y * frame.width + x0..y * frame.width + x0 + w].iter().map(|&v| v as f32));
        }
        let mut levels = vec![Level::new(w, h, base)];
        while levels.len() < PYRAMID_MAX_LEVELS {
            let last = levels.last().unwrap();
            if last.w.min(last.h) / 2 < PYRAMID_MIN_SIDE {
                break;
            }
            let (img, w, h) = downsample(&last.img, last.w, last.h);
            levels.push(Level::new(w, h, img));
        }
        Pyramid { levels }
    }

    fn base(&self) -> &Level {
        &self.levels[0]
    }
}

// Pyramidal Lucas-Kanade: where point `p` of `from` went in `to`, starting from `guess`.
fn lk(from: &Pyramid, to: &Pyramid, p: (f32, f32), guess: (f32, f32)) -> Option<(f32, f32)> {
    let top = from.levels.len().min(to.levels.len()) - 1;
    let n = ((2 * LK_RADIUS + 1) * (2 * LK_RADIUS + 1)) as usize;
    let mut tpl = [0f32; 225];
    let mut tgx = [0f32; 225];
    let mut tgy = [0f32; 225];
    let mut cur = [0f32; 225];
    debug_assert_eq!(n, 225);
    let scale0 = (1u32 << top) as f32;
    let mut g = (guess.0 / scale0, guess.1 / scale0);
    for l in (0..=top).rev() {
        let (fl, tl) = (&from.levels[l], &to.levels[l]);
        let s = 1.0 / (1u32 << l) as f32;
        let (px, py) = (p.0 * s, p.1 * s);
        gather(fl, &fl.img, px, py, LK_RADIUS, &mut tpl);
        gather(fl, &fl.gx, px, py, LK_RADIUS, &mut tgx);
        gather(fl, &fl.gy, px, py, LK_RADIUS, &mut tgy);
        let (mut gxx, mut gxy, mut gyy) = (0f32, 0f32, 0f32);
        for k in 0..n {
            gxx += tgx[k] * tgx[k];
            gxy += tgx[k] * tgy[k];
            gyy += tgy[k] * tgy[k];
        }
        let det = gxx * gyy - gxy * gxy;
        let min_eigen = ((gxx + gyy) - ((gxx - gyy) * (gxx - gyy) + 4.0 * gxy * gxy).sqrt()) / (2.0 * n as f32);
        if det.abs() < 1e-6 || min_eigen < LK_MIN_EIGEN {
            if l == 0 {
                return None;
            }
            g = (g.0 * 2.0, g.1 * 2.0);
            continue;
        }
        let (a, b, c) = (gyy / det, -gxy / det, gxx / det);
        let mut v = (0f32, 0f32);
        for _ in 0..LK_MAX_ITERS {
            gather(tl, &tl.img, px + g.0 + v.0, py + g.1 + v.1, LK_RADIUS, &mut cur);
            let (mut bx, mut by) = (0f32, 0f32);
            for k in 0..n {
                let diff = tpl[k] - cur[k];
                bx += diff * tgx[k];
                by += diff * tgy[k];
            }
            let eta = (a * bx + b * by, b * bx + c * by);
            v = (v.0 + eta.0, v.1 + eta.1);
            if eta.0 * eta.0 + eta.1 * eta.1 < LK_EPSILON * LK_EPSILON {
                break;
            }
        }
        g = if l > 0 { ((g.0 + v.0) * 2.0, (g.1 + v.1) * 2.0) } else { (g.0 + v.0, g.1 + v.1) };
    }
    let q = (p.0 + g.0, p.1 + g.1);
    let base = to.base();
    let inside = q.0 >= 0.0 && q.1 >= 0.0 && q.0 <= (base.w - 1) as f32 && q.1 <= (base.h - 1) as f32;
    (inside && q.0.is_finite() && q.1.is_finite()).then_some(q)
}

// Zero-mean normalised cross-correlation of the NCC_RADIUS patches around `p` in `a` and `q` in `b`.
fn patch_ncc(a: &Level, p: (f32, f32), b: &Level, q: (f32, f32)) -> f32 {
    let n = ((2 * NCC_RADIUS + 1) * (2 * NCC_RADIUS + 1)) as f32;
    let (mut sa, mut sb, mut saa, mut sbb, mut sab) = (0f32, 0f32, 0f32, 0f32, 0f32);
    for dy in -NCC_RADIUS..=NCC_RADIUS {
        for dx in -NCC_RADIUS..=NCC_RADIUS {
            let va = a.sample(&a.img, p.0 + dx as f32, p.1 + dy as f32);
            let vb = b.sample(&b.img, q.0 + dx as f32, q.1 + dy as f32);
            sa += va;
            sb += vb;
            saa += va * va;
            sbb += vb * vb;
            sab += va * vb;
        }
    }
    let cov = sab - sa * sb / n;
    let var = ((saa - sa * sa / n) * (sbb - sb * sb / n)).max(0.0).sqrt();
    if var < 1e-3 { 0.0 } else { cov / var }
}

fn median(values: &mut [f32]) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let m = values.len() / 2;
    if values.len() % 2 == 1 { values[m] } else { 0.5 * (values[m - 1] + values[m]) }
}

// Grayscale appearance template (used for GrayFrame mode and fast coarse pyramid scans).
#[derive(Clone)]
struct Template {
    gw: usize,
    gh: usize,
    values: Vec<f32>,
}

impl Template {
    fn grid(w: f64, h: f64, cells: usize) -> (usize, usize) {
        let long = w.max(h).max(1e-6);
        let gw = ((w / long) * cells as f64).round().max(4.0) as usize;
        let gh = ((h / long) * cells as f64).round().max(4.0) as usize;
        (gw, gh)
    }

    fn sample(level: &Level, l: usize, cx: f64, cy: f64, w: f64, h: f64, angle_rad: f64, gw: usize, gh: usize) -> Option<Vec<f32>> {
        let s = 1.0 / (1u32 << l) as f64;
        let (ca, sa) = (angle_rad.cos(), angle_rad.sin());
        let mut values = Vec::with_capacity(gw * gh);
        for j in 0..gh {
            let v = ((j as f64 + 0.5) / gh as f64 - 0.5) * h;
            for i in 0..gw {
                let u = ((i as f64 + 0.5) / gw as f64 - 0.5) * w;
                let x = (cx + u * ca - v * sa) * s;
                let y = (cy + u * sa + v * ca) * s;
                values.push(level.sample(&level.img, x as f32, y as f32));
            }
        }
        normalize(&mut values).then_some(values)
    }

    fn capture(pyr: &Pyramid, cx: f64, cy: f64, w: f64, h: f64, angle_rad: f64, cells: usize) -> Option<Template> {
        let (gw, gh) = Template::grid(w, h, cells);
        Template::sample(pyr.base(), 0, cx, cy, w, h, angle_rad, gw, gh).map(|values| Template { gw, gh, values })
    }

    fn ncc(&self, other: &[f32]) -> f32 {
        self.values.iter().zip(other).map(|(a, b)| a * b).sum()
    }
}

fn normalize(values: &mut [f32]) -> bool {
    let n = values.len() as f32;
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

/// Estimates the in-plane rotation change (degrees) between `prev` and `next` for an object whose
/// box moved from `(cx0, cy0, w0, h0)` to `(cx1, cy1, w1, h1)`. Used by Briefcast's hybrid
/// VitTrack ONNX mode to pair neural bounding boxes with sub-degree optical-flow rotation.
pub fn estimate_step_rotation(
    prev: GrayFrame,
    next: GrayFrame,
    prev_box: (f64, f64, f64, f64),
    next_box: (f64, f64, f64, f64),
) -> Option<f64> {
    if prev.width != next.width || prev.height != next.height || prev.width < 16 || prev.height < 16 {
        return None;
    }
    let (cx0, cy0, w0, h0) = prev_box;
    let (cx1, cy1, w1, h1) = next_box;
    let guess = ((cx1 - cx0) as f32, (cy1 - cy0) as f32);
    let pad = (w0.max(h0).max(w1.max(h1)) * 0.75 + guess.0.abs().max(guess.1.abs()) as f64 + 64.0).ceil();
    let x0 = (cx0.min(cx1) - pad).floor().clamp(0.0, prev.width as f64 - 1.0) as usize;
    let y0 = (cy0.min(cy1) - pad).floor().clamp(0.0, prev.height as f64 - 1.0) as usize;
    let x1 = (cx0.max(cx1) + pad).ceil().clamp(x0 as f64 + 8.0, prev.width as f64) as usize;
    let y1 = (cy0.max(cy1) + pad).ceil().clamp(y0 as f64 + 8.0, prev.height as f64) as usize;
    let roi = (x0, y0, x1 - x0, y1 - y0);
    if roi.2 < 16 || roi.3 < 16 {
        return None;
    }
    let p_prev = Pyramid::build_roi(prev, roi);
    let p_next = Pyramid::build_roi(next, roi);
    let (ox, oy) = (roi.0 as f64, roi.1 as f64);
    let base = p_prev.base();
    let (iw, ih) = (w0 * 0.8, h0 * 0.8);
    let cells = 8usize.min((iw.min(ih) / 3.0).max(2.0) as usize).max(2);
    let mut tracked: Vec<((f32, f32), (f32, f32), f32, f32)> = Vec::with_capacity(cells * cells);
    for j in 0..cells {
        for i in 0..cells {
            let x = cx0 - ox + ((i as f64 + 0.5) / cells as f64 - 0.5) * iw;
            let y = cy0 - oy + ((j as f64 + 0.5) / cells as f64 - 0.5) * ih;
            if x < 0.0 || y < 0.0 || x >= base.w as f64 || y >= base.h as f64 {
                continue;
            }
            let p = (x as f32, y as f32);
            let Some(q) = lk(&p_prev, &p_next, p, guess) else { continue };
            let Some(back) = lk(&p_next, &p_prev, q, (-guess.0, -guess.1)) else { continue };
            let fb = ((back.0 - p.0).powi(2) + (back.1 - p.1).powi(2)).sqrt();
            let ncc = patch_ncc(base, p, p_next.base(), q);
            tracked.push((p, q, fb, ncc));
        }
    }
    if tracked.len() < 6 {
        return None;
    }
    let med_fb = median(&mut tracked.iter().map(|t| t.2).collect::<Vec<_>>());
    let med_ncc = median(&mut tracked.iter().map(|t| t.3).collect::<Vec<_>>());
    if med_fb > FB_FAIL_PX * 0.6 || med_ncc < 0.45 {
        return None;
    }
    let pairs: Vec<((f32, f32), (f32, f32))> = tracked
        .iter()
        .filter(|t| t.2 <= med_fb && t.3 >= med_ncc)
        .map(|t| (t.0, t.1))
        .collect();
    let est = color::estimate_similarity_ransac(
        &pairs,
        cx0 - ox,
        cy0 - oy,
        w0.hypot(h0),
        true,
        STEP_SCALE_LIMIT * 1.5,
        STEP_ANGLE_LIMIT_RAD,
    )?;
    if est.inliers < 5 {
        return None;
    }
    Some(est.d_angle_rad.to_degrees())
}

pub struct Tracker {
    // The previous frame's luminance (always maintained for optical flow and cut detection).
    prev: Vec<u8>,
    fw: usize,
    fh: usize,
    // The last frame's pyramid over a padded region.
    cache: Option<(Pyramid, (usize, usize, usize, usize))>,
    cx: f64,
    cy: f64,
    w: f64,
    h: f64,
    // The box's size when picked: scale is relative to it.
    w0: f64,
    h0: f64,
    // Cumulative in-plane rotation (radians) and whether rotation tracking is enabled.
    angle_rad: f64,
    track_rotation: bool,
    // Constant-velocity Kalman filter for smooth motion prediction and occlusion coasting.
    kalman: Kalman2D,
    // Anchor grayscale template (immutable) + adapted grayscale views.
    template: Option<Template>,
    coarse: Option<Template>,
    // Anchor opponent-RGB template (immutable) + adapted RGB views (populated in RGB mode).
    color_anchor: Option<ColorTemplate>,
    color_bank: Vec<ColorTemplate>,
    // Epanechnikov-weighted foreground RGB histogram (anchor + slowly adapted).
    color_hist_anchor: Option<ColorHistogram>,
    color_hist_live: Option<ColorHistogram>,
    lost: bool,
    lost_frames: usize,
    drift_frames: usize,
    tracked_frames: usize,
    frames_since_adapt: usize,
    last: Sample,
}

impl Tracker {
    /// Starts tracking the box centred (cx, cy) of size (w, h) in a grayscale `frame`.
    pub fn new(frame: GrayFrame, cx: f64, cy: f64, w: f64, h: f64) -> Tracker {
        let (w, h) = (w.max(4.0), h.max(4.0));
        let pyramid = Pyramid::build(frame);
        let template = Template::capture(&pyramid, cx, cy, w, h, 0.0, TEMPLATE_CELLS);
        let coarse = Template::capture(&pyramid, cx, cy, w, h, 0.0, COARSE_TEMPLATE_CELLS);
        let last = Sample { cx, cy, w, h, rotation: 0.0, confidence: 1.0, lost: false };
        let prev = frame.data[..frame.width * frame.height].to_vec();
        Tracker {
            prev,
            fw: frame.width,
            fh: frame.height,
            cache: None,
            cx,
            cy,
            w,
            h,
            w0: w,
            h0: h,
            angle_rad: 0.0,
            track_rotation: false,
            kalman: Kalman2D::new(cx, cy),
            template,
            coarse,
            color_anchor: None,
            color_bank: Vec::new(),
            color_hist_anchor: None,
            color_hist_live: None,
            lost: false,
            lost_frames: 0,
            drift_frames: 0,
            tracked_frames: 0,
            frames_since_adapt: 0,
            last,
        }
    }

    /// Starts tracking the box centred (cx, cy) of size (w, h) in an RGB24 `frame`, enabling
    /// color opponent templates, color histogram similarity, Kalman prediction, and optional
    /// in-plane rotation tracking.
    pub fn new_rgb(frame: RgbFrame, cx: f64, cy: f64, w: f64, h: f64, track_rotation: bool) -> Tracker {
        let gray_data = frame.to_gray();
        let gray = GrayFrame { width: frame.width, height: frame.height, data: &gray_data };
        let mut t = Tracker::new(gray, cx, cy, w, h);
        t.track_rotation = track_rotation;
        t.color_anchor = ColorTemplate::capture(frame, cx, cy, t.w, t.h, 0.0, TEMPLATE_CELLS);
        t.color_hist_anchor = ColorHistogram::extract(frame, cx, cy, t.w, t.h);
        t.color_hist_live = t.color_hist_anchor.clone();
        t
    }

    /// Enables or disables in-plane rotation tracking.
    pub fn set_track_rotation(&mut self, enabled: bool) {
        self.track_rotation = enabled;
    }

    /// The box as it was last found (or held, while lost).
    pub fn current(&self) -> Sample {
        self.last
    }

    /// Follows the box into the next grayscale frame.
    pub fn advance(&mut self, frame: GrayFrame) -> Sample {
        self.advance_inner(frame, None)
    }

    /// Follows the box into the next RGB24 frame (color + luminance + Kalman + RANSAC).
    pub fn advance_rgb(&mut self, frame: RgbFrame) -> Sample {
        let gray_data = frame.to_gray();
        let gray = GrayFrame { width: frame.width, height: frame.height, data: &gray_data };
        self.advance_inner(gray, Some(frame))
    }

    fn advance_inner(&mut self, frame: GrayFrame, rgb: Option<RgbFrame>) -> Sample {
        let cut = frame.width == self.fw
            && frame.height == self.fh
            && mean_frame_diff(&self.prev, &frame.data[..frame.width * frame.height]) > CUT_MEAN_DIFF;
        if cut && !self.lost {
            self.lose(true);
        }
        let sample = if self.lost || frame.width != self.fw || frame.height != self.fh {
            let full = Pyramid::build(frame);
            let sample = self.reacquire(&full, rgb);
            self.cache = Some((full, (0, 0, frame.width, frame.height)));
            sample
        } else {
            self.flow(frame, rgb)
        };
        self.prev.clear();
        self.prev.extend_from_slice(&frame.data[..frame.width * frame.height]);
        (self.fw, self.fh) = (frame.width, frame.height);
        self.last = sample;
        sample
    }

    // Best appearance match score (in [-1, 1]) at `(cx, cy, w, h, angle)` combining opponent-RGB
    // template bank (when RGB available) or grayscale template, fused with color histogram similarity.
    fn appearance_score(&self, base: &Level, ox: f64, oy: f64, rgb: Option<RgbFrame>, cx: f64, cy: f64, w: f64, h: f64, angle: f64) -> Option<f32> {
        if let (Some(rgb_frame), Some(anchor)) = (rgb, &self.color_anchor) {
            let cur = ColorTemplate::sample_from_rgb(rgb_frame, cx, cy, w, h, angle, anchor.gw, anchor.gh)?;
            let mut best_ncc = anchor.ncc(&cur);
            for tpl in &self.color_bank {
                if tpl.gw == anchor.gw && tpl.gh == anchor.gh {
                    best_ncc = best_ncc.max(tpl.ncc(&cur));
                }
            }
            if let Some(hist) = ColorHistogram::extract(rgb_frame, cx, cy, w, h) {
                let mut h_sim = self.color_hist_anchor.as_ref().map(|h0| h0.bhattacharyya(&hist)).unwrap_or(0.0);
                if let Some(hl) = &self.color_hist_live {
                    h_sim = h_sim.max(hl.bhattacharyya(&hist));
                }
                return Some(0.76 * best_ncc + 0.24 * h_sim);
            }
            return Some(best_ncc);
        }
        let t = self.template.as_ref()?;
        Template::sample(base, 0, cx - ox, cy - oy, w, h, angle, t.gw, t.gh).map(|v| t.ncc(&v))
    }

    // Color-only fallback score when grayscale texture is completely flat (e.g. a solid colored
    // badge moving across an equally bright differently-colored background).
    fn color_hist_score(&self, rgb: RgbFrame, cx: f64, cy: f64, w: f64, h: f64) -> Option<f32> {
        let h0 = self.color_hist_anchor.as_ref()?;
        let cur = ColorHistogram::extract(rgb, cx, cy, w, h)?;
        let mut s = h0.bhattacharyya(&cur);
        if let Some(hl) = &self.color_hist_live {
            s = s.max(hl.bhattacharyya(&cur));
        }
        Some(s)
    }

    fn region(&self, pad: f64) -> (usize, usize, usize, usize) {
        let speed = self.kalman.vx.abs().max(self.kalman.vy.abs());
        let margin = self.w.max(self.h) * 0.85
            + 3.0 * speed
            + ((LK_RADIUS as f64 + 2.0) * (1u32 << (PYRAMID_MAX_LEVELS - 1)) as f64)
            + pad;
        let x0 = (self.cx - self.w / 2.0 - margin).floor().clamp(0.0, self.fw as f64 - 1.0) as usize;
        let y0 = (self.cy - self.h / 2.0 - margin).floor().clamp(0.0, self.fh as f64 - 1.0) as usize;
        let x1 = (self.cx + self.w / 2.0 + margin).ceil().clamp(x0 as f64 + 1.0, self.fw as f64) as usize;
        let y1 = (self.cy + self.h / 2.0 + margin).ceil().clamp(y0 as f64 + 1.0, self.fh as f64) as usize;
        (x0, y0, x1 - x0, y1 - y0)
    }

    fn flow(&mut self, frame: GrayFrame, rgb: Option<RgbFrame>) -> Sample {
        let (sample, next) = self.flow_step(frame, rgb);
        self.cache = Some(next);
        sample
    }

    fn flow_step(&mut self, frame: GrayFrame, rgb: Option<RgbFrame>) -> (Sample, (Pyramid, (usize, usize, usize, usize))) {
        let need = self.region(0.0);
        let contains = |r: (usize, usize, usize, usize)| {
            r.0 <= need.0 && r.1 <= need.1 && r.0 + r.2 >= need.0 + need.2 && r.1 + r.3 >= need.1 + need.3
        };
        let (prev, roi) = match self.cache.take() {
            Some((pyramid, r)) if contains(r) => (pyramid, r),
            _ => {
                let r = self.region(REGION_PAD);
                (Pyramid::build_roi(GrayFrame { width: self.fw, height: self.fh, data: &self.prev }, r), r)
            }
        };
        let next_pyramid = Pyramid::build_roi(frame, roi);
        let next = &next_pyramid;
        let (ox, oy) = (roi.0 as f64, roi.1 as f64);
        let base = prev.base();

        // Predict next-frame motion via Kalman filter.
        let (_, _, kvx, kvy) = self.kalman.predict(false);
        let guess = (kvx as f32, kvy as f32);

        // Sample the grid inside the (possibly rotated) box, inset to stay on the object.
        let mut points: Vec<(f32, f32)> = Vec::with_capacity(GRID * GRID);
        let (iw, ih) = (self.w * 0.8, self.h * 0.8);
        let cells = GRID.min((iw.min(ih) / 2.0).max(2.0) as usize).max(2);
        let (ca, sa) = (self.angle_rad.cos(), self.angle_rad.sin());
        for j in 0..cells {
            let v = ((j as f64 + 0.5) / cells as f64 - 0.5) * ih;
            for i in 0..cells {
                let u = ((i as f64 + 0.5) / cells as f64 - 0.5) * iw;
                let x = self.cx - ox + u * ca - v * sa;
                let y = self.cy - oy + u * sa + v * ca;
                if x >= 0.0 && y >= 0.0 && x < base.w as f64 && y < base.h as f64 {
                    points.push((x as f32, y as f32));
                }
            }
        }

        let mut tracked: Vec<((f32, f32), (f32, f32), f32, f32)> = Vec::with_capacity(points.len());
        for &p in &points {
            let Some(q) = lk(&prev, next, p, guess) else { continue };
            let Some(back) = lk(next, &prev, q, (-guess.0, -guess.1)) else { continue };
            let fb = ((back.0 - p.0).powi(2) + (back.1 - p.1).powi(2)).sqrt();
            let ncc = patch_ncc(base, p, next.base(), q);
            tracked.push((p, q, fb, ncc));
        }

        // If optical flow had too few textured points (e.g. a smooth solid-colored object on an
        // iso-luminant background), try a local color-template + color-histogram search before
        // declaring the target lost!
        let flow_ok = tracked.len() >= MIN_POINTS;
        if !flow_ok {
            if let Some(sample) = self.local_color_rescue(next.base(), ox, oy, rgb) {
                return (sample, (next_pyramid, roi));
            }
            return (self.lose(false), (next_pyramid, roi));
        }

        let med_fb = median(&mut tracked.iter().map(|t| t.2).collect::<Vec<_>>());
        let med_ncc = median(&mut tracked.iter().map(|t| t.3).collect::<Vec<_>>());
        let kept: Vec<_> = tracked.iter().filter(|t| t.2 <= med_fb && t.3 >= med_ncc).collect();
        if kept.len() < MIN_POINTS || med_fb > FB_FAIL_PX || med_ncc < MIN_MEDIAN_NCC {
            if let Some(sample) = self.local_color_rescue(next.base(), ox, oy, rgb) {
                return (sample, (next_pyramid, roi));
            }
            return (self.lose(false), (next_pyramid, roi));
        }

        // Estimate translation + scale + optional rotation via robust 2D Similarity RANSAC over
        // FB/NCC-verified correspondences, falling back to Median Flow pairwise ratios when sparse.
        let pairs: Vec<((f32, f32), (f32, f32))> = kept.iter().map(|t| (t.0, t.1)).collect();
        let (dx, dy, step_scale, d_angle) = if let Some(sim) = color::estimate_similarity_ransac(
            &pairs,
            self.cx - ox,
            self.cy - oy,
            self.w.hypot(self.h),
            self.track_rotation,
            STEP_SCALE_LIMIT,
            STEP_ANGLE_LIMIT_RAD,
        ) {
            (sim.dx, sim.dy, sim.scale, sim.d_angle_rad)
        } else {
            let mdx = median(&mut kept.iter().map(|t| t.1 .0 - t.0 .0).collect::<Vec<_>>()) as f64;
            let mdy = median(&mut kept.iter().map(|t| t.1 .1 - t.0 .1).collect::<Vec<_>>()) as f64;
            let mut ratios: Vec<f32> = Vec::with_capacity(kept.len() * kept.len() / 2);
            for a in 0..kept.len() {
                for b in a + 1..kept.len() {
                    let d0 = ((kept[a].0 .0 - kept[b].0 .0).powi(2) + (kept[a].0 .1 - kept[b].0 .1).powi(2)).sqrt();
                    let d1 = ((kept[a].1 .0 - kept[b].1 .0).powi(2) + (kept[a].1 .1 - kept[b].1 .1).powi(2)).sqrt();
                    if d0 > 2.0 {
                        ratios.push(d1 / d0);
                    }
                }
            }
            let sc = if ratios.len() >= 6 {
                (median(&mut ratios) as f64).clamp(1.0 - STEP_SCALE_LIMIT, 1.0 + STEP_SCALE_LIMIT)
            } else {
                1.0
            };
            (mdx, mdy, sc, 0.0)
        };

        let raw_cx = self.cx + dx;
        let raw_cy = self.cy + dy;
        let scale = (self.w * step_scale / self.w0).clamp(SCALE_RANGE.0, SCALE_RANGE.1);
        self.w = self.w0 * scale;
        self.h = self.h0 * scale;
        if self.track_rotation {
            self.angle_rad += d_angle;
            self.kalman.v_rot = 0.6 * self.kalman.v_rot + 0.4 * d_angle;
        }

        let agreement = kept.len() as f64 / tracked.len().max(1) as f64;
        let confidence = ((1.0 - med_fb as f64 / FB_FAIL_PX as f64).clamp(0.0, 1.0) * (0.5 + agreement)).clamp(0.05, 1.0);

        // Fuse measurement into Kalman filter (high confidence = near-zero lag, noisy step = damped).
        let (kcx, kcy) = self.kalman.update(raw_cx, raw_cy, confidence);
        self.cx = kcx;
        self.cy = kcy;

        // Drift detection against appearance bank (color + luminance).
        if let Some(app_score) = self.appearance_score(next.base(), ox, oy, rgb, self.cx, self.cy, self.w, self.h, self.angle_rad) {
            self.drift_frames = if app_score < DRIFT_NCC { self.drift_frames + 1 } else { 0 };
            if self.drift_frames >= DRIFT_FRAMES {
                self.drift_frames = 0;
                return (self.lose(false), (next_pyramid, roi));
            }

            // Adaptive appearance bank update on very confident frames (handles gradual lighting/pose changes).
            self.frames_since_adapt += 1;
            if let Some(rgb_frame) = rgb {
                if confidence > 0.78 && med_fb < 1.8 && app_score > 0.45 && app_score < 0.88 && self.frames_since_adapt >= ADAPT_MIN_FRAMES {
                    if let Some(tpl) = ColorTemplate::capture(rgb_frame, self.cx, self.cy, self.w, self.h, self.angle_rad, TEMPLATE_CELLS) {
                        if self.color_bank.len() >= MAX_ADAPTED_TEMPLATES {
                            self.color_bank.remove(0);
                        }
                        self.color_bank.push(tpl);
                        self.frames_since_adapt = 0;
                    }
                }
                if confidence > 0.82 && app_score > 0.55 {
                    if let (Some(live), Some(cur_hist)) = (
                        self.color_hist_live.as_mut(),
                        ColorHistogram::extract(rgb_frame, self.cx, self.cy, self.w, self.h),
                    ) {
                        live.blend_into(&cur_hist, 0.04);
                    }
                }
            }
        }

        // Periodic anchor pull-back: corrects slow flow slide onto plain background.
        self.tracked_frames += 1;
        if self.tracked_frames % ANCHOR_EVERY == 0 {
            if let Some(here) = self.appearance_score(next.base(), ox, oy, rgb, self.cx, self.cy, self.w, self.h, self.angle_rad) {
                let (rx, ry) = (self.w * 0.25, self.h * 0.25);
                let stride = (self.w.min(self.h) / 20.0).max(1.5);
                let mut best = (here, self.cx, self.cy);
                let (nx, ny) = ((rx / stride).min(6.0) as i64, (ry / stride).min(6.0) as i64);
                for j in -ny..=ny {
                    for i in -nx..=nx {
                        if i == 0 && j == 0 {
                            continue;
                        }
                        let (x, y) = (self.cx + i as f64 * stride, self.cy + j as f64 * stride);
                        if x < 0.0 || y < 0.0 || x >= self.fw as f64 || y >= self.fh as f64 {
                            continue;
                        }
                        if let Some(score) = self.appearance_score(next.base(), ox, oy, rgb, x, y, self.w, self.h, self.angle_rad) {
                            if score > best.0 {
                                best = (score, x, y);
                            }
                        }
                    }
                }
                if best.0 > here + ANCHOR_GAIN && best.0 > 0.52 {
                    self.cx += (best.1 - self.cx) * 0.5;
                    self.cy += (best.2 - self.cy) * 0.5;
                    self.kalman.x = self.cx;
                    self.kalman.y = self.cy;
                }
            }
        }

        (
            Sample {
                cx: self.cx,
                cy: self.cy,
                w: self.w,
                h: self.h,
                rotation: self.angle_rad.to_degrees(),
                confidence,
                lost: false,
            },
            (next_pyramid, roi),
        )
    }

    // Local color-appearance rescue when optical flow has no luminance gradients (e.g. a red
    // circle on an iso-luminant green background). Searches a small window around the Kalman
    // prediction using opponent-RGB template + color histogram.
    fn local_color_rescue(&mut self, base: &Level, ox: f64, oy: f64, rgb: Option<RgbFrame>) -> Option<Sample> {
        let rgb_frame = rgb?;
        if self.color_anchor.is_none() && self.color_hist_anchor.is_none() {
            return None;
        }
        let pred_x = self.kalman.x.clamp(0.0, (rgb_frame.width - 1) as f64);
        let pred_y = self.kalman.y.clamp(0.0, (rgb_frame.height - 1) as f64);
        let reach = self.w.max(self.h) * 0.65;
        let stride = (self.w.min(self.h) / 10.0).max(2.0);
        let steps = (reach / stride).ceil().min(8.0) as i64;

        let score_at = |x: f64, y: f64| -> f32 {
            let app = self.appearance_score(base, ox, oy, Some(rgb_frame), x, y, self.w, self.h, self.angle_rad);
            let hist = self.color_hist_score(rgb_frame, x, y, self.w, self.h);
            match (app, hist) {
                (Some(a), Some(h)) => a.max(0.55 * a + 0.45 * h),
                (Some(a), None) => a,
                (None, Some(h)) => h,
                (None, None) => f32::MIN,
            }
        };

        let mut best = (f32::MIN, pred_x, pred_y);
        for j in -steps..=steps {
            for i in -steps..=steps {
                let x = pred_x + i as f64 * stride;
                let y = pred_y + j as f64 * stride;
                if x < 0.0 || y < 0.0 || x >= rgb_frame.width as f64 || y >= rgb_frame.height as f64 {
                    continue;
                }
                let s = score_at(x, y);
                if s > best.0 {
                    best = (s, x, y);
                }
            }
        }
        if best.0 < REACQUIRE_COLOR_SCORE {
            return None;
        }
        // Fine sub-pixel-ish refinement around best coarse match.
        let mut fine = best;
        for step in [stride * 0.4, 1.0] {
            let (ox0, oy0) = (fine.1, fine.2);
            for j in -2..=2 {
                for i in -2..=2 {
                    let x = ox0 + i as f64 * step;
                    let y = oy0 + j as f64 * step;
                    if x < 0.0 || y < 0.0 || x >= rgb_frame.width as f64 || y >= rgb_frame.height as f64 {
                        continue;
                    }
                    let s = score_at(x, y);
                    if s > fine.0 {
                        fine = (s, x, y);
                    }
                }
            }
        }
        let conf = (fine.0 as f64).clamp(0.25, 0.85);
        let (kcx, kcy) = self.kalman.update(fine.1, fine.2, conf);
        self.cx = kcx;
        self.cy = kcy;
        self.drift_frames = 0;
        Some(Sample {
            cx: self.cx,
            cy: self.cy,
            w: self.w,
            h: self.h,
            rotation: self.angle_rad.to_degrees(),
            confidence: conf * 0.85,
            lost: false,
        })
    }

    fn lose(&mut self, hard_cut: bool) -> Sample {
        self.lost = true;
        self.lost_frames = 0;
        if hard_cut {
            self.kalman.vx = 0.0;
            self.kalman.vy = 0.0;
            self.kalman.v_rot = 0.0;
        }
        Sample {
            cx: self.cx,
            cy: self.cy,
            w: self.w,
            h: self.h,
            rotation: self.angle_rad.to_degrees(),
            confidence: 0.0,
            lost: true,
        }
    }

    // Looks for the object by its appearance around BOTH the Kalman-predicted position and where
    // it was last seen - wider the longer it's been gone - over a range of sizes.
    fn reacquire(&mut self, next: &Pyramid, rgb: Option<RgbFrame>) -> Sample {
        self.lost_frames += 1;
        let (pred_x, pred_y, _, _) = self.kalman.predict(true);
        let held = Sample {
            cx: self.cx,
            cy: self.cy,
            w: self.w,
            h: self.h,
            rotation: self.angle_rad.to_degrees(),
            confidence: 0.0,
            lost: true,
        };
        let (Some(t), Some(coarse)) = (&self.template, &self.coarse) else {
            return held;
        };
        if self.lost_frames > 6 && self.lost_frames % 3 != 0 {
            return held;
        }
        let base = next.base();
        let search_cx = if self.lost_frames <= 10 {
            pred_x.clamp(0.0, (base.w - 1) as f64)
        } else {
            self.cx
        };
        let search_cy = if self.lost_frames <= 10 {
            pred_y.clamp(0.0, (base.h - 1) as f64)
        } else {
            self.cy
        };
        let radius = (self.w.max(self.h) * (1.6 + 0.3 * self.lost_frames.min(24) as f64)).min(base.w.max(base.h) as f64);

        // Search wider scales anchored to current size, plus the original picked size when far away.
        let mut scales = vec![0.75, 0.88, 1.0, 1.15, 1.32];
        let orig_ratio = self.w0 / self.w.max(1.0);
        if (orig_ratio - 1.0).abs() > 0.25 && (0.4..=2.5).contains(&orig_ratio) {
            scales.push(orig_ratio);
        }

        // (score, cx, cy, scale), best first.
        let mut top: Vec<(f32, f64, f64, f64)> = Vec::with_capacity(SEARCH_CANDIDATES + 1);
        for &s in &scales {
            let (w, h) = (self.w * s, self.h * s);
            if w < 4.0 || h < 4.0 || w > base.w as f64 * 1.2 || h > base.h as f64 * 1.2 {
                continue;
            }
            let mut l = 0;
            while l + 1 < next.levels.len() && w.min(h) / (1u32 << (l + 1)) as f64 >= 8.0 {
                l += 1;
            }
            let step = (1u32 << l) as f64;
            let n = (radius / step).ceil() as i64;
            for j in -n..=n {
                for i in -n..=n {
                    let (cx, cy) = (search_cx + i as f64 * step, search_cy + j as f64 * step);
                    if cx < 0.0 || cy < 0.0 || cx >= base.w as f64 || cy >= base.h as f64 {
                        continue;
                    }
                    let Some(v) = Template::sample(&next.levels[l], l, cx, cy, w, h, 0.0, coarse.gw, coarse.gh) else {
                        continue;
                    };
                    let far = (((i * i + j * j) as f64).sqrt() * step / radius.max(1.0)) as f32;
                    let score = coarse.ncc(&v) - 0.10 * far;
                    if top.len() < SEARCH_CANDIDATES || score > top[top.len() - 1].0 {
                        if let Some(k) = top.iter().position(|c| (c.1 - cx).abs() <= 2.0 * step && (c.2 - cy).abs() <= 2.0 * step) {
                            if score > top[k].0 {
                                top[k] = (score, cx, cy, s);
                            }
                        } else {
                            top.push((score, cx, cy, s));
                        }
                        top.sort_by(|a, b| b.0.total_cmp(&a.0));
                        top.truncate(SEARCH_CANDIDATES);
                    }
                }
            }
        }

        // Refine each candidate at full resolution with fused color+luminance appearance scoring.
        let mut best: (f32, f64, f64, f64) = (f32::MIN, self.cx, self.cy, 1.0);
        for &(_, ccx, ccy, s) in &top {
            let (w, h) = (self.w * s, self.h * s);
            let mut here = (f32::MIN, ccx, ccy);
            for (reach, stride) in [(6.0f64, 2.0f64), (2.0, 0.5)] {
                let (ox, oy) = (here.1, here.2);
                let k = (reach / stride) as i64;
                for j in -k..=k {
                    for i in -k..=k {
                        let (cx, cy) = (ox + i as f64 * stride, oy + j as f64 * stride);
                        let score = if let Some(app) = self.appearance_score(base, 0.0, 0.0, rgb, cx, cy, w, h, self.angle_rad) {
                            app
                        } else if let Some(v) = Template::sample(base, 0, cx, cy, w, h, 0.0, t.gw, t.gh) {
                            t.ncc(&v)
                        } else {
                            continue;
                        };
                        if score > here.0 {
                            here = (score, cx, cy);
                        }
                    }
                }
            }
            let dist_score = |sc: f32, x: f64, y: f64| {
                let far = (((x - search_cx).powi(2) + (y - search_cy).powi(2)).sqrt() / radius.max(1.0)) as f32;
                sc - 0.10 * far
            };
            if best.0 == f32::MIN || dist_score(here.0, here.1, here.2) > dist_score(best.0, best.1, best.2) {
                best = (here.0, here.1, here.2, s);
            }
        }
        if best.0 < REACQUIRE_NCC {
            return held;
        }
        self.cx = best.1;
        self.cy = best.2;
        self.w = (self.w * best.3).clamp(self.w0 * SCALE_RANGE.0, self.w0 * SCALE_RANGE.1);
        self.h = (self.h * best.3).clamp(self.h0 * SCALE_RANGE.0, self.h0 * SCALE_RANGE.1);
        self.kalman.reset_to(self.cx, self.cy);
        self.lost = false;
        self.drift_frames = 0;
        Sample {
            cx: self.cx,
            cy: self.cy,
            w: self.w,
            h: self.h,
            rotation: self.angle_rad.to_degrees(),
            confidence: (best.0 as f64).clamp(0.05, 1.0) * 0.8,
            lost: false,
        }
    }
}

/// Smooths a finished track with a confidence-weighted Gaussian over time (`sigma_pos` frames for
/// position, `sigma_size` for size and rotation), strictly within each run of found frames.
pub fn smooth(samples: &mut [Sample], sigma_pos: f64, sigma_size: f64) {
    smooth_with_rotation(samples, sigma_pos, sigma_size, sigma_size);
}

/// Smooths position, size, and rotation independently within each contiguous found run.
pub fn smooth_with_rotation(samples: &mut [Sample], sigma_pos: f64, sigma_size: f64, sigma_rot: f64) {
    let mut start = 0;
    while start < samples.len() {
        if samples[start].lost {
            start += 1;
            continue;
        }
        let mut end = start;
        while end < samples.len() && !samples[end].lost {
            end += 1;
        }
        let run = &mut samples[start..end];
        let original: Vec<Sample> = run.to_vec();
        let pass = |sigma: f64, value: &dyn Fn(&Sample) -> f64| -> Vec<f64> {
            if sigma <= 0.0 {
                return original.iter().map(value).collect();
            }
            let r = (3.0 * sigma).ceil() as isize;
            (0..original.len() as isize)
                .map(|i| {
                    let (mut acc, mut wsum) = (0.0, 0.0);
                    for k in -r..=r {
                        let j = i + k;
                        if j < 0 || j >= original.len() as isize {
                            continue;
                        }
                        let wk = (-(k * k) as f64 / (2.0 * sigma * sigma)).exp() * original[j as usize].confidence.max(0.05);
                        acc += wk * value(&original[j as usize]);
                        wsum += wk;
                    }
                    acc / wsum
                })
                .collect()
        };
        let (xs, ys) = (pass(sigma_pos, &|s| s.cx), pass(sigma_pos, &|s| s.cy));
        let (ws, hs) = (pass(sigma_size, &|s| s.w), pass(sigma_size, &|s| s.h));
        let rots = pass(sigma_rot, &|s| s.rotation);
        for (i, s) in run.iter_mut().enumerate() {
            s.cx = xs[i];
            s.cy = ys[i];
            s.w = ws[i];
            s.h = hs[i];
            s.rotation = rots[i];
        }
        start = end;
    }
}

/// Smoothly bridges brief lost stretches (<= `max_gap_frames`) between two tracked runs using
/// Hermite smoothstep interpolation so a 2-frame blink or motion-blur blip doesn't cause a jump.
/// Longer occlusions stay untouched (held in place and flagged `lost = true`).
pub fn bridge_short_gaps(samples: &mut [Sample], max_gap_frames: usize) {
    if samples.len() < 3 || max_gap_frames == 0 {
        return;
    }
    let mut i = 0;
    while i < samples.len() {
        if !samples[i].lost {
            i += 1;
            continue;
        }
        let start = i;
        while i < samples.len() && samples[i].lost {
            i += 1;
        }
        let end = i; // exclusive
        let gap_len = end - start;
        if start > 0 && end < samples.len() && gap_len <= max_gap_frames {
            let a = samples[start - 1];
            let b = samples[end];
            let span = (gap_len + 1) as f64;
            for k in 0..gap_len {
                let t = (k + 1) as f64 / span;
                let u = t * t * (3.0 - 2.0 * t); // smoothstep
                samples[start + k] = Sample {
                    cx: a.cx + (b.cx - a.cx) * u,
                    cy: a.cy + (b.cy - a.cy) * u,
                    w: a.w + (b.w - a.w) * u,
                    h: a.h + (b.h - a.h) * u,
                    rotation: a.rotation + (b.rotation - a.rotation) * u,
                    confidence: 0.25,
                    lost: false,
                };
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(w: usize, h: usize, x: f64, y: f64, size: f64) -> Vec<u8> {
        let mut data = vec![0u8; w * h];
        for j in 0..h {
            for i in 0..w {
                let (fi, fj) = (i as f64, j as f64);
                let bg = 90.0 + 25.0 * ((fi * 0.05).sin() + (fj * 0.043).cos());
                let inside = fi >= x - size / 2.0 && fi < x + size / 2.0 && fj >= y - size / 2.0 && fj < y + size / 2.0;
                let v = if inside {
                    let (u, v) = ((fi - x) / size * 12.0, (fj - y) / size * 12.0);
                    170.0 + 60.0 * (u.sin() * v.cos())
                } else {
                    bg
                };
                data[j * w + i] = v.clamp(0.0, 255.0) as u8;
            }
        }
        data
    }

    fn rotated_rgb_scene(w: usize, h: usize, cx: f64, cy: f64, size: f64, angle_deg: f64) -> Vec<u8> {
        let mut data = vec![0u8; w * h * 3];
        let rad = angle_deg.to_radians();
        let (ca, sa) = (rad.cos(), rad.sin());
        let half = size * 0.5;
        for j in 0..h {
            for i in 0..w {
                let (fi, fj) = (i as f64, j as f64);
                let dx = fi - cx;
                let dy = fj - cy;
                // Inverse rotate into object local coords
                let lx = dx * ca + dy * sa;
                let ly = -dx * sa + dy * ca;
                let idx = (j * w + i) * 3;
                if lx.abs() <= half && ly.abs() <= half {
                    let u = lx / size * 14.0;
                    let v = ly / size * 14.0;
                    let pat = 55.0 * (u.sin() * v.cos());
                    data[idx] = (200.0 + pat).clamp(0.0, 255.0) as u8;
                    data[idx + 1] = (70.0 + 0.5 * pat).clamp(0.0, 255.0) as u8;
                    data[idx + 2] = (50.0 - 0.4 * pat).clamp(0.0, 255.0) as u8;
                } else {
                    let bg = 85.0 + 20.0 * ((fi * 0.045).sin() + (fj * 0.039).cos());
                    data[idx] = bg.clamp(0.0, 255.0) as u8;
                    data[idx + 1] = (bg + 15.0).clamp(0.0, 255.0) as u8;
                    data[idx + 2] = (bg + 25.0).clamp(0.0, 255.0) as u8;
                }
            }
        }
        data
    }

    #[test]
    fn follows_a_moving_square() {
        let (w, h) = (320, 240);
        let first = scene(w, h, 80.0, 100.0, 50.0);
        let mut t = Tracker::new(GrayFrame { width: w, height: h, data: &first }, 80.0, 100.0, 50.0, 50.0);
        let mut last = t.current();
        for k in 1..=40 {
            let (x, y) = (80.0 + 3.5 * k as f64, 100.0 + 1.2 * k as f64);
            let f = scene(w, h, x, y, 50.0);
            last = t.advance(GrayFrame { width: w, height: h, data: &f });
            assert!(!last.lost, "lost at frame {k}");
            assert!((last.cx - x).abs() < 2.0 && (last.cy - y).abs() < 2.0, "frame {k}: {:?} vs ({x}, {y})", last);
        }
        assert!((last.w - 50.0).abs() < 6.0);
    }

    #[test]
    fn follows_scale() {
        let (w, h) = (320, 240);
        let first = scene(w, h, 160.0, 120.0, 40.0);
        let mut t = Tracker::new(GrayFrame { width: w, height: h, data: &first }, 160.0, 120.0, 40.0, 40.0);
        let mut last = t.current();
        for k in 1..=20 {
            let size = 40.0 * (1.0 + 0.02 * k as f64);
            let f = scene(w, h, 160.0, 120.0, size);
            last = t.advance(GrayFrame { width: w, height: h, data: &f });
        }
        let want = 40.0 * 1.4;
        assert!((last.w - want).abs() / want < 0.08, "{:?} vs {want}", last);
    }

    #[test]
    fn follows_rgb_translation_and_rotation() {
        let (w, h) = (320, 240);
        let first = rotated_rgb_scene(w, h, 110.0, 110.0, 64.0, 0.0);
        let mut t = Tracker::new_rgb(RgbFrame { width: w, height: h, data: &first }, 110.0, 110.0, 64.0, 64.0, true);
        let mut last = t.current();
        for k in 1..=20 {
            let x = 110.0 + 2.5 * k as f64;
            let y = 110.0 + 1.0 * k as f64;
            let deg = 2.0 * k as f64;
            let f = rotated_rgb_scene(w, h, x, y, 64.0, deg);
            last = t.advance_rgb(RgbFrame { width: w, height: h, data: &f });
            assert!(!last.lost, "lost at frame {k}");
        }
        assert!((last.cx - 160.0).abs() < 3.0, "cx {}", last.cx);
        assert!((last.cy - 130.0).abs() < 3.0, "cy {}", last.cy);
        assert!((last.rotation - 40.0).abs() < 6.0, "rot {} vs 40.0", last.rotation);
    }

    #[test]
    fn finds_it_again_after_a_jump() {
        let (w, h) = (320, 240);
        let first = scene(w, h, 100.0, 100.0, 50.0);
        let mut t = Tracker::new(GrayFrame { width: w, height: h, data: &first }, 100.0, 100.0, 50.0, 50.0);
        let blank: Vec<u8> = scene(w, h, -500.0, -500.0, 50.0);
        let s = t.advance(GrayFrame { width: w, height: h, data: &blank });
        assert!(s.lost || s.confidence < 0.5);
        let mut found = None;
        for _ in 0..8 {
            let f = scene(w, h, 170.0, 130.0, 50.0);
            let s = t.advance(GrayFrame { width: w, height: h, data: &f });
            if !s.lost {
                found = Some(s);
                break;
            }
        }
        let s = found.expect("never found again");
        assert!((s.cx - 170.0).abs() < 3.0 && (s.cy - 130.0).abs() < 3.0, "{:?}", s);
    }

    #[test]
    fn a_cut_loses_it_rather_than_following_the_next_shot() {
        let (w, h) = (320, 240);
        let first = scene(w, h, 100.0, 100.0, 50.0);
        let mut t = Tracker::new(GrayFrame { width: w, height: h, data: &first }, 100.0, 100.0, 50.0, 50.0);
        let other: Vec<u8> = scene(w, h, -500.0, -500.0, 50.0).iter().map(|v| 255 - v).collect();
        assert!(t.advance(GrayFrame { width: w, height: h, data: &other }).lost);
    }

    #[test]
    fn smoothing_and_gap_bridging() {
        let mut samples: Vec<Sample> = (0..10)
            .map(|i| Sample { cx: i as f64 * 10.0, cy: 0.0, w: 10.0, h: 10.0, rotation: i as f64, confidence: 1.0, lost: i == 5 })
            .collect();
        smooth(&mut samples, 1.0, 2.0);
        assert!((samples[2].cx - 20.0).abs() < 1e-6);
        assert!(samples[5].lost);
        bridge_short_gaps(&mut samples, 3);
        assert!(!samples[5].lost);
        assert!((samples[5].cx - 50.0).abs() < 1e-3);
    }
}
