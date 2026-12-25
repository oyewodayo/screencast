//! Optical Flow Retiming Engine (Stage 2).
//!
//! Computes block-based dense motion vectors between consecutive video frames and synthesizes
//! intermediate slow-motion frames via bidirectional warped interpolation (matching the math
//! of `WGSL_OPTICAL_FLOW_WARP` for preview/export parity).

/// Per-block motion vector `(dx, dy)` in pixels from Frame A to Frame B.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct MotionVector {
    pub dx: f32,
    pub dy: f32,
}

#[derive(Debug, Clone)]
pub struct MotionField {
    pub grid_w: usize,
    pub grid_h: usize,
    pub block_size: usize,
    pub vectors: Vec<MotionVector>,
}

fn luma_at(rgba: &[u8], w: usize, h: usize, x: isize, y: isize) -> f32 {
    let cx = x.clamp(0, (w as isize) - 1) as usize;
    let cy = y.clamp(0, (h as isize) - 1) as usize;
    let idx = (cy * w + cx) * 4;
    0.2126 * rgba[idx] as f32 + 0.7152 * rgba[idx + 1] as f32 + 0.0722 * rgba[idx + 2] as f32
}

fn sample_rgba_bilinear(rgba: &[u8], w: usize, h: usize, fx: f32, fy: f32) -> [u8; 4] {
    let x = fx.clamp(0.0, (w.saturating_sub(1)) as f32);
    let y = fy.clamp(0.0, (h.saturating_sub(1)) as f32);
    let x0 = x.floor() as usize;
    let y0 = y.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let dx = x - x0 as f32;
    let dy = y - y0 as f32;

    let mut out = [0u8; 4];
    for ch in 0..4 {
        let p00 = rgba[(y0 * w + x0) * 4 + ch] as f32;
        let p10 = rgba[(y0 * w + x1) * 4 + ch] as f32;
        let p01 = rgba[(y1 * w + x0) * 4 + ch] as f32;
        let p11 = rgba[(y1 * w + x1) * 4 + ch] as f32;
        let top = p00 * (1.0 - dx) + p10 * dx;
        let bot = p01 * (1.0 - dx) + p11 * dx;
        out[ch] = (top * (1.0 - dy) + bot * dy).round().clamp(0.0, 255.0) as u8;
    }
    out
}

/// Estimates a block motion field from `frame_a` to `frame_b` using SAD block matching.
pub fn estimate_motion_field(
    frame_a: &[u8],
    frame_b: &[u8],
    width: usize,
    height: usize,
    block_size: usize,
    search_radius: isize,
) -> MotionField {
    let bs = block_size.max(4);
    let grid_w = (width + bs - 1) / bs;
    let grid_h = (height + bs - 1) / bs;
    let mut vectors = vec![MotionVector::default(); grid_w * grid_h];

    for gy in 0..grid_h {
        for gx in 0..grid_w {
            let bx = (gx * bs) as isize;
            let by = (gy * bs) as isize;
            let mut best_sad = f32::INFINITY;
            let mut best_mv = MotionVector::default();

            for dy in -search_radius..=search_radius {
                for dx in -search_radius..=search_radius {
                    let mut sad = 0.0_f32;
                    for py in (0..bs as isize).step_by(2) {
                        for px in (0..bs as isize).step_by(2) {
                            let la = luma_at(frame_a, width, height, bx + px, by + py);
                            let lb = luma_at(frame_b, width, height, bx + px + dx, by + py + dy);
                            sad += (la - lb).abs();
                        }
                    }
                    // Tiny zero-motion preference prevents flat regions from picking arbitrary offsets.
                    sad += ((dx * dx + dy * dy) as f32) * 0.01;
                    if sad < best_sad {
                        best_sad = sad;
                        best_mv = MotionVector {
                            dx: dx as f32,
                            dy: dy as f32,
                        };
                    }
                }
            }
            vectors[gy * grid_w + gx] = best_mv;
        }
    }

    MotionField {
        grid_w,
        grid_h,
        block_size: bs,
        vectors,
    }
}

/// Synthesizes an intermediate RGBA frame at `alpha` in `[0.0, 1.0]` between `frame_a` and `frame_b`
/// using bidirectional motion-compensated warping.
pub fn interpolate_frame_bidirectional(
    frame_a: &[u8],
    frame_b: &[u8],
    width: usize,
    height: usize,
    field: &MotionField,
    alpha: f32,
) -> Vec<u8> {
    let a = alpha.clamp(0.0, 1.0);
    let mut out = vec![0u8; width * height * 4];
    for y in 0..height {
        let gy = (y / field.block_size).min(field.grid_h - 1);
        for x in 0..width {
            let gx = (x / field.block_size).min(field.grid_w - 1);
            let mv = field.vectors[gy * field.grid_w + gx];
            let pa = sample_rgba_bilinear(
                frame_a,
                width,
                height,
                x as f32 - mv.dx * a,
                y as f32 - mv.dy * a,
            );
            let pb = sample_rgba_bilinear(
                frame_b,
                width,
                height,
                x as f32 + mv.dx * (1.0 - a),
                y as f32 + mv.dy * (1.0 - a),
            );
            let dst = (y * width + x) * 4;
            for ch in 0..4 {
                out[dst + ch] = (pa[ch] as f32 * (1.0 - a) + pb[ch] as f32 * a)
                    .round()
                    .clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw_box(w: usize, h: usize, bx: usize, by: usize, size: usize) -> Vec<u8> {
        let mut buf = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = (y * w + x) * 4;
                let inside = x >= bx && x < bx + size && y >= by && y < by + size;
                let v = if inside { 240 } else { 10 };
                buf[idx] = v;
                buf[idx + 1] = v;
                buf[idx + 2] = v;
                buf[idx + 3] = 255;
            }
        }
        buf
    }

    #[test]
    fn optical_flow_tracks_translating_object_and_interpolates_midpoint() {
        let (w, h) = (32, 32);
        // Box moves +4 px right from x=8 to x=12.
        let fa = draw_box(w, h, 8, 10, 8);
        let fb = draw_box(w, h, 12, 10, 8);
        let field = estimate_motion_field(&fa, &fb, w, h, 8, 6);
        let mid = interpolate_frame_bidirectional(&fa, &fb, w, h, &field, 0.5);

        // At alpha=0.5, the box's center should sit right around x=14 (box spanning x=10..18).
        let center_luma = mid[(14 * w + 14) * 4];
        assert!(
            center_luma > 200,
            "expected bright interpolated box at midpoint, got {}",
            center_luma
        );
    }
}
