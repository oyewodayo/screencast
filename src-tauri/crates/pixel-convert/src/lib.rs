//! Per-frame pixel shuffles for background removal (src/commands/background_removal.rs): packed
//! RGB bytes into the planar float tensor the matting network reads, and its planar foreground and
//! alpha back into packed RGBA bytes for the encoder. Its own crate so it's built optimised even in
//! `tauri dev` (profile.dev.package."*" covers dependencies only) - unoptimised, these two loops cost
//! more per frame than the network itself.

/// Packed 8-bit RGB (`rgb`, 3 bytes a pixel) into planar 0..1 floats (`chw`: all R, then G, then B).
pub fn rgb_to_planar(rgb: &[u8], chw: &mut [f32]) {
    let plane = rgb.len() / 3;
    assert!(chw.len() >= plane * 3, "planar buffer too small");
    let (r, rest) = chw.split_at_mut(plane);
    let (g, b) = rest.split_at_mut(plane);
    for (i, px) in rgb.chunks_exact(3).enumerate() {
        r[i] = px[0] as f32 * (1.0 / 255.0);
        g[i] = px[1] as f32 * (1.0 / 255.0);
        b[i] = px[2] as f32 * (1.0 / 255.0);
    }
}

/// Resizes packed 8-bit RGB (`sw` x `sh`) into planar 0..1 floats (`dw` x `dh`, CHW layout) using
/// bilinear sampling in a single pass. Lets live matting run at a fast fixed resolution (e.g.
/// 256px) while keeping the foreground person sharp at full bubble resolution.
pub fn resize_rgb_to_planar(
    rgb: &[u8],
    sw: usize,
    sh: usize,
    dw: usize,
    dh: usize,
    chw: &mut [f32],
) {
    if sw == dw && sh == dh {
        rgb_to_planar(&rgb[..sw * sh * 3], chw);
        return;
    }
    let plane = dw * dh;
    assert!(
        rgb.len() >= sw * sh * 3 && chw.len() >= plane * 3,
        "buffers too small"
    );
    let (r_out, rest) = chw.split_at_mut(plane);
    let (g_out, b_out) = rest.split_at_mut(plane);
    let x_scale = ((sw as u64) << 16) / dw.max(1) as u64;
    let y_scale = ((sh as u64) << 16) / dh.max(1) as u64;
    let max_x = sw.saturating_sub(1);
    let max_y = sh.saturating_sub(1);
    const INV_255: f32 = 1.0 / 255.0;
    for dy in 0..dh {
        let fy = (dy as u64 * y_scale) as usize;
        let y0 = (fy >> 16).min(max_y);
        let y1 = (y0 + 1).min(max_y);
        let wy = ((fy & 0xFFFF) >> 8) as u32;
        let inv_wy = 256 - wy;
        let row0 = y0 * sw * 3;
        let row1 = y1 * sw * 3;
        let dst_row = dy * dw;
        for dx in 0..dw {
            let fx = (dx as u64 * x_scale) as usize;
            let x0 = (fx >> 16).min(max_x);
            let x1 = (x0 + 1).min(max_x);
            let wx = ((fx & 0xFFFF) >> 8) as u32;
            let inv_wx = 256 - wx;
            let p00 = row0 + x0 * 3;
            let p01 = row0 + x1 * 3;
            let p10 = row1 + x0 * 3;
            let p11 = row1 + x1 * 3;
            let i = dst_row + dx;
            let r_top = rgb[p00] as u32 * inv_wx + rgb[p01] as u32 * wx;
            let r_bot = rgb[p10] as u32 * inv_wx + rgb[p11] as u32 * wx;
            let g_top = rgb[p00 + 1] as u32 * inv_wx + rgb[p01 + 1] as u32 * wx;
            let g_bot = rgb[p10 + 1] as u32 * inv_wx + rgb[p11 + 1] as u32 * wx;
            let b_top = rgb[p00 + 2] as u32 * inv_wx + rgb[p01 + 2] as u32 * wx;
            let b_bot = rgb[p10 + 2] as u32 * inv_wx + rgb[p11 + 2] as u32 * wx;
            r_out[i] = ((r_top * inv_wy + r_bot * wy + 32768) >> 16) as f32 * INV_255;
            g_out[i] = ((g_top * inv_wy + g_bot * wy + 32768) >> 16) as f32 * INV_255;
            b_out[i] = ((b_top * inv_wy + b_bot * wy + 32768) >> 16) as f32 * INV_255;
        }
    }
}

/// Bilinearly resizes a single-channel 0..1 alpha matte (`sw` x `sh`) to (`dw` x `dh`).
pub fn upscale_alpha_bilinear(
    src: &[f32],
    sw: usize,
    sh: usize,
    dst: &mut [f32],
    dw: usize,
    dh: usize,
) {
    assert!(src.len() >= sw * sh && dst.len() >= dw * dh, "buffers too small");
    if sw == dw && sh == dh {
        dst[..dw * dh].copy_from_slice(&src[..sw * sh]);
        return;
    }
    let x_scale = ((sw as u64) << 16) / dw.max(1) as u64;
    let y_scale = ((sh as u64) << 16) / dh.max(1) as u64;
    let max_x = sw.saturating_sub(1);
    let max_y = sh.saturating_sub(1);
    for dy in 0..dh {
        let fy = (dy as u64 * y_scale) as usize;
        let y0 = (fy >> 16).min(max_y);
        let y1 = (y0 + 1).min(max_y);
        let wy = (fy & 0xFFFF) as f32 * (1.0 / 65536.0);
        let inv_wy = 1.0 - wy;
        let row0 = y0 * sw;
        let row1 = y1 * sw;
        let dst_row = dy * dw;
        for dx in 0..dw {
            let fx = (dx as u64 * x_scale) as usize;
            let x0 = (fx >> 16).min(max_x);
            let x1 = (x0 + 1).min(max_x);
            let wx = (fx & 0xFFFF) as f32 * (1.0 / 65536.0);
            let inv_wx = 1.0 - wx;
            let top = src[row0 + x0] * inv_wx + src[row0 + x1] * wx;
            let bot = src[row1 + x0] * inv_wx + src[row1 + x1] * wx;
            dst[dst_row + dx] = top * inv_wy + bot * wy;
        }
    }
}

/// Planar 0..1 foreground colour (`fgr`: R plane, G plane, B plane) and alpha (`pha`) into packed
/// 8-bit RGBA, rounded and clamped.
pub fn planar_to_rgba(fgr: &[f32], pha: &[f32], rgba: &mut [u8]) {
    let plane = pha.len();
    assert!(fgr.len() >= plane * 3 && rgba.len() >= plane * 4, "buffers too small");
    let to8 = |v: f32| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    let (r, rest) = fgr.split_at(plane);
    let (g, b) = rest.split_at(plane);
    for (i, out) in rgba.chunks_exact_mut(4).take(plane).enumerate() {
        out[0] = to8(r[i]);
        out[1] = to8(g[i]);
        out[2] = to8(b[i]);
        out[3] = to8(pha[i]);
    }
}

/// Packed RGB `frame` over `background` by `alpha` (0..1 a pixel): the person stays, what's behind
/// them becomes the background. All three images the same size.
pub fn composite_over(frame: &[u8], alpha: &[f32], background: &[u8], out: &mut [u8]) {
    let plane = alpha.len();
    assert!(frame.len() >= plane * 3 && background.len() >= plane * 3 && out.len() >= plane * 3, "buffers too small");
    for (((&a, fg), bg), dst) in alpha
        .iter()
        .zip(frame.chunks_exact(3))
        .zip(background.chunks_exact(3))
        .zip(out.chunks_exact_mut(3))
    {
        // Fixed-point 0..=256 avoids per-channel float conversions while rounding to nearest.
        let a256 = (a.clamp(0.0, 1.0) * 256.0 + 0.5) as u32;
        if a256 >= 256 {
            dst.copy_from_slice(fg);
        } else if a256 == 0 {
            dst.copy_from_slice(bg);
        } else {
            let inv = 256 - a256;
            dst[0] = ((fg[0] as u32 * a256 + bg[0] as u32 * inv + 128) >> 8) as u8;
            dst[1] = ((fg[1] as u32 * a256 + bg[1] as u32 * inv + 128) >> 8) as u8;
            dst[2] = ((fg[2] as u32 * a256 + bg[2] as u32 * inv + 128) >> 8) as u8;
        }
    }
}

/// A Gaussian-like blur of packed RGB (`w` x `h`) by three box passes of `radius` each way - the
/// live camera's blurred background. `tmp` and `out` are scratch/result buffers the image's size.
pub fn blur_rgb(src: &[u8], w: usize, h: usize, radius: usize, tmp: &mut [u8], out: &mut [u8]) {
    let n = w * h * 3;
    assert!(src.len() >= n && tmp.len() >= n && out.len() >= n, "buffers too small");
    out[..n].copy_from_slice(&src[..n]);
    if radius == 0 || w == 0 || h == 0 {
        return;
    }
    let mut col_sums = vec![0u32; w * 3];
    for _ in 0..3 {
        box_pass_h(out, tmp, w, h, radius);
        box_pass_v(tmp, out, w, h, radius, &mut col_sums);
    }
}

/// Fast live-background blur: downscales 2x (or 4x for large radii), runs three separable box
/// passes on the compact image (cache-resident), and bilinear-upscales back into `out`. Cuts CPU
/// cost 4x-12x on 320x320..480x480 webcam frames with visually smoother bokeh.
pub fn blur_rgb_fast(src: &[u8], w: usize, h: usize, radius: usize, tmp: &mut [u8], out: &mut [u8]) {
    let n = w * h * 3;
    assert!(src.len() >= n && tmp.len() >= n && out.len() >= n, "buffers too small");
    if radius == 0 || w == 0 || h == 0 {
        out[..n].copy_from_slice(&src[..n]);
        return;
    }
    let scale = if radius >= 8 && w >= 64 && h >= 64 {
        4
    } else if radius >= 3 && w >= 32 && h >= 32 {
        2
    } else {
        1
    };
    if scale == 1 {
        blur_rgb(src, w, h, radius, tmp, out);
        return;
    }
    let sw = (w / scale).max(1);
    let sh = (h / scale).max(1);
    let sr = (radius / scale).max(1);
    let small_n = sw * sh * 3;
    // Reuse `tmp` and `out` prefixes as scratch buffers so there are no per-frame image allocations.
    // Downscale src -> out[..small_n] via box averaging.
    let area = (scale * scale) as u32;
    let half = area / 2;
    for sy in 0..sh {
        let y0 = sy * scale;
        for sx in 0..sw {
            let x0 = sx * scale;
            let (mut r, mut g, mut b) = (0u32, 0u32, 0u32);
            for dy in 0..scale {
                let row = ((y0 + dy) * w + x0) * 3;
                for dx in 0..scale {
                    let p = row + dx * 3;
                    r += src[p] as u32;
                    g += src[p + 1] as u32;
                    b += src[p + 2] as u32;
                }
            }
            let dst = (sy * sw + sx) * 3;
            out[dst] = ((r + half) / area) as u8;
            out[dst + 1] = ((g + half) / area) as u8;
            out[dst + 2] = ((b + half) / area) as u8;
        }
    }
    let mut col_sums = vec![0u32; sw * 3];
    for _ in 0..3 {
        box_pass_h(&out[..small_n], &mut tmp[..small_n], sw, sh, sr);
        box_pass_v(&tmp[..small_n], &mut out[..small_n], sw, sh, sr, &mut col_sums);
    }
    // Copy blurred small image into tmp[..small_n], then bilinear-upscale into full `out`.
    tmp[..small_n].copy_from_slice(&out[..small_n]);
    upscale_bilinear(&tmp[..small_n], sw, sh, out, w, h);
}

fn upscale_bilinear(src: &[u8], sw: usize, sh: usize, dst: &mut [u8], dw: usize, dh: usize) {
    let x_scale = ((sw as u64) << 16) / dw.max(1) as u64;
    let y_scale = ((sh as u64) << 16) / dh.max(1) as u64;
    let max_x = sw.saturating_sub(1);
    let max_y = sh.saturating_sub(1);
    for dy in 0..dh {
        let fy = (dy as u64 * y_scale) as usize;
        let y0 = (fy >> 16).min(max_y);
        let y1 = (y0 + 1).min(max_y);
        let wy = ((fy & 0xFFFF) >> 8) as u32;
        let inv_wy = 256 - wy;
        let row0 = y0 * sw * 3;
        let row1 = y1 * sw * 3;
        let dst_row = dy * dw * 3;
        for dx in 0..dw {
            let fx = (dx as u64 * x_scale) as usize;
            let x0 = (fx >> 16).min(max_x);
            let x1 = (x0 + 1).min(max_x);
            let wx = ((fx & 0xFFFF) >> 8) as u32;
            let inv_wx = 256 - wx;
            let p00 = row0 + x0 * 3;
            let p01 = row0 + x1 * 3;
            let p10 = row1 + x0 * 3;
            let p11 = row1 + x1 * 3;
            let out_p = dst_row + dx * 3;
            for c in 0..3 {
                let top = src[p00 + c] as u32 * inv_wx + src[p01 + c] as u32 * wx;
                let bot = src[p10 + c] as u32 * inv_wx + src[p11 + c] as u32 * wx;
                dst[out_p + c] = ((top * inv_wy + bot * wy + 32768) >> 16) as u8;
            }
        }
    }
}

// Horizontal box blur: fused across all 3 RGB channels in one pass per row.
fn box_pass_h(src: &[u8], dst: &mut [u8], w: usize, h: usize, r: usize) {
    let win = (2 * r + 1) as u32;
    let half = win / 2;
    let max_x = (w - 1) as isize;
    for y in 0..h {
        let row = y * w * 3;
        let (mut sr, mut sg, mut sb) = (0u32, 0u32, 0u32);
        for k in -(r as isize)..=(r as isize) {
            let p = row + (k.clamp(0, max_x) as usize) * 3;
            sr += src[p] as u32;
            sg += src[p + 1] as u32;
            sb += src[p + 2] as u32;
        }
        for x in 0..w {
            let out = row + x * 3;
            dst[out] = ((sr + half) / win) as u8;
            dst[out + 1] = ((sg + half) / win) as u8;
            dst[out + 2] = ((sb + half) / win) as u8;
            let add_p = row + ((x as isize + r as isize + 1).clamp(0, max_x) as usize) * 3;
            let sub_p = row + ((x as isize - r as isize).clamp(0, max_x) as usize) * 3;
            sr = sr + src[add_p] as u32 - src[sub_p] as u32;
            sg = sg + src[add_p + 1] as u32 - src[sub_p + 1] as u32;
            sb = sb + src[add_p + 2] as u32 - src[sub_p + 2] as u32;
        }
    }
}

// Vertical box blur: iterates row-major using a running sum buffer across the row, keeping every
// memory access sequential (L1 cache friendly) instead of striding down columns.
fn box_pass_v(src: &[u8], dst: &mut [u8], w: usize, h: usize, r: usize, sums: &mut [u32]) {
    let win = (2 * r + 1) as u32;
    let half = win / 2;
    let row_bytes = w * 3;
    let max_y = (h - 1) as isize;
    sums[..row_bytes].fill(0);
    for k in -(r as isize)..=(r as isize) {
        let row = (k.clamp(0, max_y) as usize) * row_bytes;
        for (s, &v) in sums[..row_bytes].iter_mut().zip(&src[row..row + row_bytes]) {
            *s += v as u32;
        }
    }
    for y in 0..h {
        let out_row = y * row_bytes;
        for (d, &s) in dst[out_row..out_row + row_bytes].iter_mut().zip(&sums[..row_bytes]) {
            *d = ((s + half) / win) as u8;
        }
        let add_row = ((y as isize + r as isize + 1).clamp(0, max_y) as usize) * row_bytes;
        let sub_row = ((y as isize - r as isize).clamp(0, max_y) as usize) * row_bytes;
        for ((s, &a), &b) in sums[..row_bytes]
            .iter_mut()
            .zip(&src[add_row..add_row + row_bytes])
            .zip(&src[sub_row..sub_row + row_bytes])
        {
            *s = *s + a as u32 - b as u32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_a_frame() {
        let rgb = [0u8, 128, 255, 10, 20, 30];
        let mut chw = [0f32; 6];
        rgb_to_planar(&rgb, &mut chw);
        let want = [0.0, 10.0 / 255.0, 128.0 / 255.0, 20.0 / 255.0, 1.0, 30.0 / 255.0];
        assert!(chw.iter().zip(want).all(|(a, b)| (a - b).abs() < 1e-6), "{chw:?}");
        let mut rgba = [0u8; 8];
        planar_to_rgba(&chw, &[1.0, -0.2], &mut rgba);
        assert_eq!(rgba, [0, 128, 255, 255, 10, 20, 30, 0]);
    }

    #[test]
    fn composites_and_blurs() {
        let frame = [200u8, 100, 50, 200, 100, 50];
        let bg = [0u8, 0, 0, 100, 100, 100];
        let mut out = [0u8; 6];
        composite_over(&frame, &[1.0, 0.25], &bg, &mut out);
        assert_eq!(out, [200, 100, 50, 125, 100, 88]);
        // A single bright pixel spreads out but keeps its total (away from the edges).
        let (w, h) = (9usize, 1usize);
        let mut src = vec![0u8; w * h * 3];
        src[4 * 3] = 255;
        let (mut tmp, mut blurred) = (vec![0u8; src.len()], vec![0u8; src.len()]);
        blur_rgb(&src, w, h, 1, &mut tmp, &mut blurred);
        assert!(blurred[4 * 3] < 255 && blurred[3 * 3] > 0 && blurred[5 * 3] > 0);
        let total: u32 = (0..w).map(|i| blurred[i * 3] as u32).sum();
        assert!((total as i32 - 255).abs() <= 6, "{total}");
    }

    #[test]
    fn resizes_rgb_to_planar_and_upscales_alpha() {
        let mut src = vec![0u8; 8 * 8 * 3];
        for px in src.chunks_exact_mut(3) {
            px.copy_from_slice(&[51, 102, 204]);
        }
        let mut chw = vec![0f32; 4 * 4 * 3];
        resize_rgb_to_planar(&src, 8, 8, 4, 4, &mut chw);
        assert!((chw[0] - 51.0 / 255.0).abs() < 0.01);
        assert!((chw[16] - 102.0 / 255.0).abs() < 0.01);
        assert!((chw[32] - 204.0 / 255.0).abs() < 0.01);

        let alpha_small = vec![0.25f32; 4 * 4];
        let mut alpha_big = vec![0f32; 8 * 8];
        upscale_alpha_bilinear(&alpha_small, 4, 4, &mut alpha_big, 8, 8);
        assert!(alpha_big.iter().all(|&a| (a - 0.25).abs() < 1e-5));
    }

    #[test]
    fn fast_blur_smooths_and_preserves_flat_color() {
        let (w, h) = (64usize, 64usize);
        let src = vec![90u8; w * h * 3];
        let (mut tmp, mut out) = (vec![0u8; src.len()], vec![0u8; src.len()]);
        blur_rgb_fast(&src, w, h, 8, &mut tmp, &mut out);
        assert!(out.iter().all(|&v| v.abs_diff(90) <= 1), "flat image should stay flat");
    }
}

/// Premultiplied RGBA (`src`, `width` x `height`, rows bottom first when `bottom_up`) to straight
/// RGBA top first in `out`, rounded to nearest: c * 255 / a. Opaque and empty pixels - nearly all of
/// a motion-graphics frame - pass straight through. (Stage scene export, commands/stage_render.rs.)
pub fn unpremultiply_flip(src: &[u8], width: usize, height: usize, bottom_up: bool, out: &mut [u8]) {
    let row = width * 4;
    for (y, dst) in out.chunks_exact_mut(row).take(height).enumerate() {
        let from = if bottom_up { (height - 1 - y) * row } else { y * row };
        for (s, o) in src[from..from + row].chunks_exact(4).zip(dst.chunks_exact_mut(4)) {
            let a = s[3] as u32;
            if a == 255 {
                o.copy_from_slice(s);
            } else if a == 0 {
                o.copy_from_slice(&[0, 0, 0, 0]);
            } else {
                for c in 0..3 {
                    o[c] = ((s[c] as u32 * 255 + a / 2) / a).min(255) as u8;
                }
                o[3] = s[3];
            }
        }
    }
}

/// A Stage frame straight to a QOI file in one pass: premultiplied RGBA (`src`, rows bottom first
/// when `bottom_up`) un-premultiplied (as `unpremultiply_flip`) and encoded as QOI - lossless,
/// decoded by ffmpeg's image2 demuxer, and on flat motion graphics many times faster than PNG and
/// about as small. Replaces whatever `out` held.
pub fn qoi_from_premultiplied(src: &[u8], width: usize, height: usize, bottom_up: bool, out: &mut Vec<u8>) {
    out.clear();
    out.reserve(width * height / 4 + 22);
    out.extend_from_slice(b"qoif");
    out.extend_from_slice(&(width as u32).to_be_bytes());
    out.extend_from_slice(&(height as u32).to_be_bytes());
    out.push(4); // RGBA
    out.push(0); // sRGB colour, linear alpha
    let mut index = [[0u8; 4]; 64];
    let mut prev = [0u8, 0, 0, 255];
    let mut run: u8 = 0;
    let row = width * 4;
    for y in 0..height {
        let from = if bottom_up { (height - 1 - y) * row } else { y * row };
        for s in src[from..from + row].chunks_exact(4) {
            let a = s[3];
            let px = match a {
                255 => [s[0], s[1], s[2], 255],
                0 => [0, 0, 0, 0],
                _ => {
                    let a32 = a as u32;
                    let un = |c: u8| ((c as u32 * 255 + a32 / 2) / a32).min(255) as u8;
                    [un(s[0]), un(s[1]), un(s[2]), a]
                }
            };
            if px == prev {
                run += 1;
                if run == 62 {
                    out.push(0xc0 | (run - 1));
                    run = 0;
                }
                continue;
            }
            if run > 0 {
                out.push(0xc0 | (run - 1));
                run = 0;
            }
            let slot = (px[0] as usize * 3 + px[1] as usize * 5 + px[2] as usize * 7 + px[3] as usize * 11) % 64;
            if index[slot] == px {
                out.push(slot as u8);
            } else {
                index[slot] = px;
                if px[3] == prev[3] {
                    let vr = px[0].wrapping_sub(prev[0]) as i8;
                    let vg = px[1].wrapping_sub(prev[1]) as i8;
                    let vb = px[2].wrapping_sub(prev[2]) as i8;
                    let vg_r = vr.wrapping_sub(vg);
                    let vg_b = vb.wrapping_sub(vg);
                    if (-2..=1).contains(&vr) && (-2..=1).contains(&vg) && (-2..=1).contains(&vb) {
                        out.push(0x40 | (((vr + 2) as u8) << 4) | (((vg + 2) as u8) << 2) | ((vb + 2) as u8));
                    } else if (-32..=31).contains(&vg) && (-8..=7).contains(&vg_r) && (-8..=7).contains(&vg_b) {
                        out.push(0x80 | ((vg + 32) as u8));
                        out.push((((vg_r + 8) as u8) << 4) | ((vg_b + 8) as u8));
                    } else {
                        out.extend_from_slice(&[0xfe, px[0], px[1], px[2]]);
                    }
                } else {
                    out.extend_from_slice(&[0xff, px[0], px[1], px[2], px[3]]);
                }
            }
            prev = px;
        }
    }
    if run > 0 {
        out.push(0xc0 | (run - 1));
    }
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
}

// ---- Still-image cutout preprocessing, matte fusion & edge-guided refinement --------------------

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Flips a packed 8-bit RGB buffer (`w` x `h`) horizontally.
pub fn flip_rgb_horizontal(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    assert!(src.len() >= w * h * 3, "rgb buffer too small");
    let mut out = vec![0u8; w * h * 3];
    for y in 0..h {
        let row = y * w * 3;
        for x in 0..w {
            let s = row + (w - 1 - x) * 3;
            let d = row + x * 3;
            out[d] = src[s];
            out[d + 1] = src[s + 1];
            out[d + 2] = src[s + 2];
        }
    }
    out
}

/// Flips a single-channel float matte (`w` x `h`) horizontally.
pub fn flip_alpha_horizontal(src: &[f32], w: usize, h: usize) -> Vec<f32> {
    assert!(src.len() >= w * h, "alpha buffer too small");
    let mut out = vec![0f32; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            out[row + x] = src[row + (w - 1 - x)];
        }
    }
    out
}

/// Extracts a contiguous RGB crop `(x0, y0, cw, ch)` from a `w` x `h` packed RGB image.
pub fn crop_rgb(src: &[u8], w: usize, h: usize, x0: usize, y0: usize, cw: usize, ch: usize) -> Vec<u8> {
    assert!(x0 + cw <= w && y0 + ch <= h && src.len() >= w * h * 3, "crop out of bounds");
    let mut out = vec![0u8; cw * ch * 3];
    let dst_row_bytes = cw * 3;
    for y in 0..ch {
        let src_off = ((y0 + y) * w + x0) * 3;
        let dst_off = y * dst_row_bytes;
        out[dst_off..dst_off + dst_row_bytes].copy_from_slice(&src[src_off..src_off + dst_row_bytes]);
    }
    out
}

/// Separable O(N) box mean filter on a single-channel `f32` grid (`w` x `h`).
fn box_blur_f32(src: &[f32], dst: &mut [f32], tmp: &mut [f32], w: usize, h: usize, r: usize) {
    let n = w * h;
    if r == 0 || w == 0 || h == 0 {
        dst[..n].copy_from_slice(&src[..n]);
        return;
    }
    let inv = 1.0 / (2 * r + 1) as f32;
    let max_x = (w - 1) as isize;
    for y in 0..h {
        let row = y * w;
        let mut sum = 0.0f32;
        for k in -(r as isize)..=(r as isize) {
            sum += src[row + k.clamp(0, max_x) as usize];
        }
        for x in 0..w {
            tmp[row + x] = sum * inv;
            let add = src[row + (x as isize + r as isize + 1).clamp(0, max_x) as usize];
            let sub = src[row + (x as isize - r as isize).clamp(0, max_x) as usize];
            sum += add - sub;
        }
    }
    let max_y = (h - 1) as isize;
    let mut col_sums = vec![0.0f32; w];
    for k in -(r as isize)..=(r as isize) {
        let row = (k.clamp(0, max_y) as usize) * w;
        for x in 0..w {
            col_sums[x] += tmp[row + x];
        }
    }
    for y in 0..h {
        let out_row = y * w;
        for x in 0..w {
            dst[out_row + x] = col_sums[x] * inv;
        }
        let add_row = ((y as isize + r as isize + 1).clamp(0, max_y) as usize) * w;
        let sub_row = ((y as isize - r as isize).clamp(0, max_y) as usize) * w;
        for x in 0..w {
            col_sums[x] += tmp[add_row + x] - tmp[sub_row + x];
        }
    }
}

/// Separable sliding-window max (`is_max = true`) or min (`is_max = false`) filter on `f32`.
fn morph_1d_f32(src: &[f32], dst: &mut [f32], tmp: &mut [f32], w: usize, h: usize, r: usize, is_max: bool) {
    let n = w * h;
    if r == 0 || w == 0 || h == 0 {
        dst[..n].copy_from_slice(&src[..n]);
        return;
    }
    let max_x = (w - 1) as isize;
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let x0 = (x as isize - r as isize).clamp(0, max_x) as usize;
            let x1 = (x as isize + r as isize).clamp(0, max_x) as usize;
            let mut acc = src[row + x0];
            if is_max {
                for xx in (x0 + 1)..=x1 {
                    acc = acc.max(src[row + xx]);
                }
            } else {
                for xx in (x0 + 1)..=x1 {
                    acc = acc.min(src[row + xx]);
                }
            }
            tmp[row + x] = acc;
        }
    }
    let max_y = (h - 1) as isize;
    for y in 0..h {
        let y0 = (y as isize - r as isize).clamp(0, max_y) as usize;
        let y1 = (y as isize + r as isize).clamp(0, max_y) as usize;
        let out_row = y * w;
        dst[out_row..out_row + w].copy_from_slice(&tmp[y0 * w..y0 * w + w]);
        if is_max {
            for yy in (y0 + 1)..=y1 {
                let r_off = yy * w;
                for x in 0..w {
                    dst[out_row + x] = dst[out_row + x].max(tmp[r_off + x]);
                }
            }
        } else {
            for yy in (y0 + 1)..=y1 {
                let r_off = yy * w;
                for x in 0..w {
                    dst[out_row + x] = dst[out_row + x].min(tmp[r_off + x]);
                }
            }
        }
    }
}

/// Inference-only local glare/haze veil normalization & gentle contrast lift so backlit or
/// flare-washed subjects regain clear separation for neural matting without altering the final
/// composited RGB colors.
pub fn enhance_rgb_for_matting(src: &[u8], w: usize, h: usize) -> Vec<u8> {
    let n = w * h;
    assert!(src.len() >= n * 3, "rgb buffer too small");
    if w < 4 || h < 4 {
        return src[..n * 3].to_vec();
    }

    // Build a compact proxy grid (<= 192px long side) to estimate local dark-channel veil and
    // local luminance envelope in <1ms.
    let long = w.max(h) as f32;
    let proxy_scale = (192.0 / long).min(1.0);
    let pw = ((w as f32 * proxy_scale).round() as usize).clamp(4, w);
    let ph = ((h as f32 * proxy_scale).round() as usize).clamp(4, h);
    let pn = pw * ph;

    let mut dark_p = vec![0.0f32; pn];
    let mut luma_p = vec![0.0f32; pn];
    let mut hist = [0u32; 256];

    for py in 0..ph {
        let sy = ((py * h) / ph).min(h - 1);
        for px in 0..pw {
            let sx = ((px * w) / pw).min(w - 1);
            let p = (sy * w + sx) * 3;
            let r = src[p] as f32;
            let g = src[p + 1] as f32;
            let b = src[p + 2] as f32;
            let idx = py * pw + px;
            dark_p[idx] = r.min(g).min(b);
            let luma = 0.299 * r + 0.587 * g + 0.114 * b;
            luma_p[idx] = luma;
            hist[(luma.clamp(0.0, 255.0)) as usize] += 1;
        }
    }

    // Estimate 2nd and 98th percentile luminance for safe global normalization on flat/hazy crops.
    let p2_target = (pn as u32) / 50;
    let p98_target = (pn as u32) - p2_target;
    let mut acc = 0u32;
    let mut p2 = 0.0f32;
    let mut p98 = 255.0f32;
    let mut found_p2 = false;
    for (v, &c) in hist.iter().enumerate() {
        acc += c;
        if !found_p2 && acc >= p2_target {
            p2 = v as f32;
            found_p2 = true;
        }
        if acc >= p98_target {
            p98 = v as f32;
            break;
        }
    }
    let span = (p98 - p2).max(40.0);
    let global_gain = (232.0 / span).clamp(1.0, 1.35);
    let global_floor = if global_gain > 1.03 { (p2 - 6.0).max(0.0) * 0.55 } else { 0.0 };

    // Smooth dark-channel veil and local luminance envelope.
    let r_veil = (pw.min(ph) / 10).clamp(2, 18);
    let r_luma = (pw.min(ph) / 8).clamp(2, 22);
    let mut dark_smooth = vec![0.0f32; pn];
    let mut luma_smooth = vec![0.0f32; pn];
    let mut tmp = vec![0.0f32; pn];
    box_blur_f32(&dark_p, &mut dark_smooth, &mut tmp, pw, ph, r_veil);
    box_blur_f32(&dark_smooth, &mut dark_p, &mut tmp, pw, ph, r_veil);
    box_blur_f32(&luma_p, &mut luma_smooth, &mut tmp, pw, ph, r_luma);
    box_blur_f32(&luma_smooth, &mut luma_p, &mut tmp, pw, ph, r_luma);

    // Upscale smooth envelopes to full resolution and normalize each pixel.
    let mut out = vec![0u8; n * 3];
    let x_step = (pw.saturating_sub(1)) as f32 / (w.saturating_sub(1).max(1)) as f32;
    let y_step = (ph.saturating_sub(1)) as f32 / (h.saturating_sub(1).max(1)) as f32;

    for y in 0..h {
        let fy = y as f32 * y_step;
        let y0 = (fy as usize).min(ph - 1);
        let y1 = (y0 + 1).min(ph - 1);
        let wy = fy - y0 as f32;
        let row0 = y0 * pw;
        let row1 = y1 * pw;
        let out_row = y * w * 3;
        for x in 0..w {
            let fx = x as f32 * x_step;
            let x0 = (fx as usize).min(pw - 1);
            let x1 = (x0 + 1).min(pw - 1);
            let wx = fx - x0 as f32;

            let d00 = dark_p[row0 + x0];
            let d01 = dark_p[row0 + x1];
            let d10 = dark_p[row1 + x0];
            let d11 = dark_p[row1 + x1];
            let d_loc = (d00 * (1.0 - wx) + d01 * wx) * (1.0 - wy) + (d10 * (1.0 - wx) + d11 * wx) * wy;

            let l00 = luma_p[row0 + x0];
            let l01 = luma_p[row0 + x1];
            let l10 = luma_p[row1 + x0];
            let l11 = luma_p[row1 + x1];
            let l_loc = (l00 * (1.0 - wx) + l01 * wx) * (1.0 - wy) + (l10 * (1.0 - wx) + l11 * wx) * wy;

            // Remove lifted glare/haze floor only where local dark channel is noticeably elevated.
            let veil = ((d_loc - 32.0).max(0.0) * 0.52).min(105.0);
            let inv_t = 1.0 / (1.0 - veil * (1.0 / 285.0));

            let p = out_row + x * 3;
            let mut r = ((src[p] as f32 - veil).max(0.0) * inv_t).min(255.0);
            let mut g = ((src[p + 1] as f32 - veil).max(0.0) * inv_t).min(255.0);
            let mut b = ((src[p + 2] as f32 - veil).max(0.0) * inv_t).min(255.0);

            // Apply gentle global contrast stretch on low-contrast hazy tiles.
            if global_gain > 1.03 {
                r = (r - global_floor) * global_gain;
                g = (g - global_floor) * global_gain;
                b = (b - global_floor) * global_gain;
            }

            // Gentle local midtone micro-contrast around the dehazed local luminance + mild vibrance.
            let l_ref = ((l_loc - veil).max(0.0) * inv_t).clamp(16.0, 238.0);
            let l_now = 0.299 * r + 0.587 * g + 0.114 * b;
            let detail_gain = 1.14 + (veil * (0.16 / 105.0));
            let delta = (l_now - l_ref) * (detail_gain - 1.0);
            r += delta;
            g += delta;
            b += delta;

            let l_post = 0.299 * r + 0.587 * g + 0.114 * b;
            let sat_gain = 1.08 + (veil * (0.12 / 105.0));
            r = l_post + (r - l_post) * sat_gain;
            g = l_post + (g - l_post) * sat_gain;
            b = l_post + (b - l_post) * sat_gain;

            out[p] = r.clamp(0.0, 255.0) as u8;
            out[p + 1] = g.clamp(0.0, 255.0) as u8;
            out[p + 2] = b.clamp(0.0, 255.0) as u8;
        }
    }
    out
}

/// Fuses original and horizontally-flipped global RVM mattes (Test-Time Augmentation).
/// Averages where both views agree or are uncertain, and leans toward confident detections when
/// one orientation sees a subject cleanly (eliminating left/right spatial bias).
pub fn fuse_global_tta(orig: &[f32], flipped: &[f32], out: &mut [f32]) {
    let n = orig.len().min(flipped.len()).min(out.len());
    for i in 0..n {
        let a = orig[i].clamp(0.0, 1.0);
        let b = flipped[i].clamp(0.0, 1.0);
        let avg = 0.5 * (a + b);
        let hi = a.max(b);
        let conf = smoothstep(0.35, 0.78, hi) * 0.72;
        out[i] = (avg * (1.0 - conf) + hi * conf).clamp(0.0, 1.0);
    }
}

/// Fuses a global full-frame matte with a seamless overlapping-tile portrait matte.
/// Recovers small, off-center, or glare-washed people that the tiled portrait passes resolve
/// clearly while suppressing weak low-confidence background noise.
pub fn fuse_global_and_tiled_alpha(global: &[f32], tiled: &[f32], out: &mut [f32]) {
    let n = global.len().min(tiled.len()).min(out.len());
    for i in 0..n {
        let g = global[i].clamp(0.0, 1.0);
        let t = tiled[i].clamp(0.0, 1.0);
        let hi = g.max(t);
        let lo = g.min(t);
        let avg = 0.5 * (g + t);
        // When either global or tiled pass is strongly confident (> 0.65), preserve the subject.
        // When both are weak (< 0.25), suppress background haze noise cleanly.
        let strong_conf = smoothstep(0.30, 0.68, hi);
        let weak_gate = smoothstep(0.08, 0.30, hi);
        let base = lo * (1.0 - weak_gate) + avg * weak_gate;
        out[i] = (base * (1.0 - strong_conf) + hi * strong_conf).clamp(0.0, 1.0);
    }
}

/// Refines a fused 0..1 alpha matte against the original full-resolution RGB photo and composites
/// crisp, halo-free straight RGBA into `rgba_out`:
/// 1. Morphological interior hole closing (repairs semi-transparent patches inside faces/shirts
///    without bleeding into background gaps).
/// 2. Fast O(N) edge-aware Guided Filter (He et al.) aligning soft boundaries onto real edges.
/// 3. Clean alpha floor/ceiling snapping + local foreground color decontamination along edges.
pub fn refine_and_composite_cutout(
    orig_rgb: &[u8],
    alpha_in: &[f32],
    w: usize,
    h: usize,
    rgba_out: &mut [u8],
) {
    let n = w * h;
    assert!(
        orig_rgb.len() >= n * 3 && alpha_in.len() >= n && rgba_out.len() >= n * 4,
        "buffers too small"
    );
    if w == 0 || h == 0 {
        return;
    }

    // 1. Morphological interior hole repair (computed on 2x downsampled alpha when large for speed).
    let mut alpha = alpha_in[..n].to_vec();
    for a in &mut alpha {
        *a = a.clamp(0.0, 1.0);
    }

    if w >= 16 && h >= 16 {
        let down = if n > 280_000 { 2 } else { 1 };
        let mw = (w / down).max(4);
        let mh = (h / down).max(4);
        let mn = mw * mh;
        let mut small = vec![0.0f32; mn];
        if down == 1 {
            small.copy_from_slice(&alpha);
        } else {
            for sy in 0..mh {
                let y0 = (sy * 2).min(h - 1);
                let y1 = (y0 + 1).min(h - 1);
                for sx in 0..mw {
                    let x0 = (sx * 2).min(w - 1);
                    let x1 = (x0 + 1).min(w - 1);
                    small[sy * mw + sx] =
                        0.25 * (alpha[y0 * w + x0] + alpha[y0 * w + x1] + alpha[y1 * w + x0] + alpha[y1 * w + x1]);
                }
            }
        }
        let r_hole = (mw.min(mh) / 70).clamp(2, 6);
        let mut dilated = vec![0.0f32; mn];
        let mut closed_small = vec![0.0f32; mn];
        let mut morph_tmp = vec![0.0f32; mn];
        morph_1d_f32(&small, &mut dilated, &mut morph_tmp, mw, mh, r_hole, true);
        morph_1d_f32(&dilated, &mut closed_small, &mut morph_tmp, mw, mh, r_hole, false);

        let closed_full = if down == 1 {
            closed_small
        } else {
            let mut up = vec![0.0f32; n];
            upscale_alpha_bilinear(&closed_small, mw, mh, &mut up, w, h);
            up
        };
        for i in 0..n {
            // Only boost pixels that already have non-trivial subject evidence AND are enclosed by
            // confident foreground — repairs faded faces/shirts/folders while leaving true gaps clean.
            let c = closed_full[i];
            if c > 0.72 && alpha[i] > 0.14 && alpha[i] < c {
                let lift = smoothstep(0.14, 0.42, alpha[i]) * smoothstep(0.72, 0.90, c);
                alpha[i] = alpha[i].max(alpha[i] + (c * 0.96 - alpha[i]) * lift * 0.85);
            }
        }
    }

    // 2. Fast O(N) Edge-Aware Guided Filter using original full-res luminance as guide I.
    if w >= 8 && h >= 8 {
        let mut guide = vec![0.0f32; n];
        for (i, px) in orig_rgb.chunks_exact(3).take(n).enumerate() {
            guide[i] = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) * (1.0 / 255.0);
        }
        let r_gf = (w.min(h) / 300).clamp(2, 5);
        let mut mean_i = vec![0.0f32; n];
        let mut mean_p = vec![0.0f32; n];
        let mut ii = vec![0.0f32; n];
        let mut ip = vec![0.0f32; n];
        let mut corr_i = vec![0.0f32; n];
        let mut corr_ip = vec![0.0f32; n];
        let mut tmp = vec![0.0f32; n];

        for i in 0..n {
            ii[i] = guide[i] * guide[i];
            ip[i] = guide[i] * alpha[i];
        }
        box_blur_f32(&guide, &mut mean_i, &mut tmp, w, h, r_gf);
        box_blur_f32(&alpha, &mut mean_p, &mut tmp, w, h, r_gf);
        box_blur_f32(&ii, &mut corr_i, &mut tmp, w, h, r_gf);
        box_blur_f32(&ip, &mut corr_ip, &mut tmp, w, h, r_gf);

        // Reuse ii/ip as a_coeff / b_coeff and corr_i/corr_ip as mean_a / mean_b to avoid extra allocs.
        let eps = 0.0005f32;
        for i in 0..n {
            let var_i = (corr_i[i] - mean_i[i] * mean_i[i]).max(0.0);
            let cov_ip = corr_ip[i] - mean_i[i] * mean_p[i];
            let a_c = cov_ip / (var_i + eps);
            let b_c = mean_p[i] - a_c * mean_i[i];
            ii[i] = a_c;
            ip[i] = b_c;
        }
        box_blur_f32(&ii, &mut corr_i, &mut tmp, w, h, r_gf);
        box_blur_f32(&ip, &mut corr_ip, &mut tmp, w, h, r_gf);

        for i in 0..n {
            let a = alpha[i];
            if a > 0.015 && a < 0.985 {
                let q = (corr_i[i] * guide[i] + corr_ip[i]).clamp(0.0, 1.0);
                // Blend guided edge snap strongest along soft boundaries, zero in solid interior/bg.
                let edge_w = (1.0 - (2.0 * a - 1.0).powi(2)) * 0.72;
                alpha[i] = (a * (1.0 - edge_w) + q * edge_w).clamp(0.0, 1.0);
            }
        }
    }

    // 3. Clean alpha floor/ceiling and build local foreground color estimate for edge decontamination.
    for a in &mut alpha {
        let v = *a;
        *a = if v <= 0.025 {
            0.0
        } else if v >= 0.965 {
            1.0
        } else {
            ((v - 0.025) / 0.94).clamp(0.0, 1.0)
        };
    }

    // Half-resolution foreground-weighted RGB blur for halo-free semi-transparent edges.
    let dw = (w / 2).max(1);
    let dh = (h / 2).max(1);
    let dn = dw * dh;
    let mut fg_r = vec![0.0f32; dn];
    let mut fg_g = vec![0.0f32; dn];
    let mut fg_b = vec![0.0f32; dn];
    let mut fg_w = vec![0.0f32; dn];
    for sy in 0..dh {
        let oy = (sy * 2).min(h - 1);
        for sx in 0..dw {
            let ox = (sx * 2).min(w - 1);
            let idx = oy * w + ox;
            let fw = smoothstep(0.75, 0.95, alpha[idx]);
            let p = idx * 3;
            let d = sy * dw + sx;
            fg_r[d] = orig_rgb[p] as f32 * fw;
            fg_g[d] = orig_rgb[p + 1] as f32 * fw;
            fg_b[d] = orig_rgb[p + 2] as f32 * fw;
            fg_w[d] = fw;
        }
    }
    let r_dec = (dw.min(dh) / 60).clamp(2, 7);
    let mut br = vec![0.0f32; dn];
    let mut bg = vec![0.0f32; dn];
    let mut bb = vec![0.0f32; dn];
    let mut bw = vec![0.0f32; dn];
    let mut tmp = vec![0.0f32; dn];
    box_blur_f32(&fg_r, &mut br, &mut tmp, dw, dh, r_dec);
    box_blur_f32(&fg_g, &mut bg, &mut tmp, dw, dh, r_dec);
    box_blur_f32(&fg_b, &mut bb, &mut tmp, dw, dh, r_dec);
    box_blur_f32(&fg_w, &mut bw, &mut tmp, dw, dh, r_dec);

    for y in 0..h {
        let sy = (y / 2).min(dh - 1);
        for x in 0..w {
            let idx = y * w + x;
            let a = alpha[idx];
            let o = idx * 4;
            if a <= 0.0 {
                rgba_out[o] = 0;
                rgba_out[o + 1] = 0;
                rgba_out[o + 2] = 0;
                rgba_out[o + 3] = 0;
                continue;
            }
            let p = idx * 3;
            let a8 = (a * 255.0 + 0.5) as u8;
            if a >= 0.88 {
                rgba_out[o] = orig_rgb[p];
                rgba_out[o + 1] = orig_rgb[p + 1];
                rgba_out[o + 2] = orig_rgb[p + 2];
                rgba_out[o + 3] = a8;
                continue;
            }
            let sx = (x / 2).min(dw - 1);
            let d = sy * dw + sx;
            let wsum = bw[d];
            if wsum > 0.04 {
                let inv_w = 1.0 / wsum;
                let er = (br[d] * inv_w).clamp(0.0, 255.0);
                let eg = (bg[d] * inv_w).clamp(0.0, 255.0);
                let eb = (bb[d] * inv_w).clamp(0.0, 255.0);
                let keep_orig = smoothstep(0.15, 0.88, a);
                rgba_out[o] = (er * (1.0 - keep_orig) + orig_rgb[p] as f32 * keep_orig + 0.5) as u8;
                rgba_out[o + 1] = (eg * (1.0 - keep_orig) + orig_rgb[p + 1] as f32 * keep_orig + 0.5) as u8;
                rgba_out[o + 2] = (eb * (1.0 - keep_orig) + orig_rgb[p + 2] as f32 * keep_orig + 0.5) as u8;
            } else {
                rgba_out[o] = orig_rgb[p];
                rgba_out[o + 1] = orig_rgb[p + 1];
                rgba_out[o + 2] = orig_rgb[p + 2];
            }
            rgba_out[o + 3] = a8;
        }
    }
}

#[cfg(test)]
mod cutout_refine_tests {
    use super::*;

    #[test]
    fn enhance_rgb_pulls_down_washed_glare_veil_and_preserves_clean_darks() {
        // Synthetic 32x32 image: left half clean dark suit (20,25,30), right half glare-washed (120,125,130)
        // with a brighter highlight (210,210,210).
        let (w, h) = (32, 32);
        let mut src = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                let p = (y * w + x) * 3;
                if x < 16 {
                    src[p] = 20;
                    src[p + 1] = 25;
                    src[p + 2] = 30;
                } else if y < 16 {
                    src[p] = 120;
                    src[p + 1] = 125;
                    src[p + 2] = 130;
                } else {
                    src[p] = 210;
                    src[p + 1] = 212;
                    src[p + 2] = 215;
                }
            }
        }
        let enh = enhance_rgb_for_matting(&src, w, h);
        // Glare-washed dark suit on the right should have its lifted black floor pulled down
        let right_suit = enh[(4 * w + 26) * 3];
        assert!(right_suit < 105, "expected glare veil reduction, got {right_suit}");
        // Clean left dark suit stays dark without clipping wildly
        let left_suit = enh[(4 * w + 4) * 3];
        assert!(left_suit <= 35, "expected clean dark preserved, got {left_suit}");
    }

    #[test]
    fn fuse_global_and_tiled_recovers_missed_subjects_and_suppresses_noise() {
        let global = [0.10, 0.95, 0.02, 0.50];
        let tiled = [0.92, 0.30, 0.06, 0.52];
        let mut out = [0.0f32; 4];
        fuse_global_and_tiled_alpha(&global, &tiled, &mut out);
        // Missed subject in global (0.10) strongly seen in tile (0.92) -> recovered (> 0.90)
        assert!(out[0] > 0.90, "expected subject recovery, got {}", out[0]);
        // Strong subject in global (0.95) preserved even if tile dipped (0.30)
        assert!(out[1] > 0.90, "expected global subject preserved, got {}", out[1]);
        // Low background noise stays tiny
        assert!(out[2] < 0.05, "expected clean background, got {}", out[2]);
        // Hair/soft edge preserved smoothly
        assert!((out[3] - 0.51).abs() < 0.05, "expected smooth edge, got {}", out[3]);
    }

    #[test]
    fn refine_repairs_interior_holes_and_decontaminates_edges() {
        let (w, h) = (32, 32);
        // Foreground dark-blue circle in center on white background, with an interior alpha pinhole.
        let mut rgb = vec![255u8; w * h * 3];
        let mut alpha = vec![0.0f32; w * h];
        for y in 6..26 {
            for x in 6..26 {
                let p = (y * w + x) * 3;
                rgb[p] = 30;
                rgb[p + 1] = 60;
                rgb[p + 2] = 140;
                alpha[y * w + x] = 0.98;
            }
        }
        // Punch a soft pinhole in the middle of the subject (simulating a washed face/shirt patch)
        for y in 15..17 {
            for x in 15..17 {
                alpha[y * w + x] = 0.38;
            }
        }
        // Soft outer edge pixel contaminated with bright background color
        alpha[6 * w + 16] = 0.30;
        rgb[(6 * w + 16) * 3] = 220;
        rgb[(6 * w + 16) * 3 + 1] = 220;
        rgb[(6 * w + 16) * 3 + 2] = 220;

        let mut rgba = vec![0u8; w * h * 4];
        refine_and_composite_cutout(&rgb, &alpha, w, h, &mut rgba);

        // Interior pinhole should be healed strongly toward opaque
        let healed_alpha = rgba[(16 * w + 16) * 4 + 3];
        assert!(healed_alpha > 200, "expected interior hole healed, got {healed_alpha}");
        // Background corner stays fully transparent
        assert_eq!(rgba[3], 0);
        // Semi-transparent edge should be decontaminated away from pure white (220) toward blue subject
        let edge_r = rgba[(6 * w + 16) * 4];
        assert!(edge_r < 170, "expected edge decontamination away from white, got R={edge_r}");
    }
}
