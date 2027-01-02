//! Stage 2 WGSL Shader Library (32-bit float linear/wide-gamut pipeline).
//!
//! Shared WGSL modules compiled directly by `wgpu` for unified Preview == Export parity:
//!   1. `WGSL_CST_GRADE`: 32-bit float Color Space Transform + Primary Wheels + ACES + 3D LUT
//!   2. `WGSL_COMPOSITE_BLEND`: Multi-layer compositing + 10 blend modes + mask alpha
//!   3. `WGSL_CHROMA_KEY`: Delta/Chroma keyer with green/blue spill suppression
//!   4. `WGSL_OPTICAL_FLOW_WARP`: Bidirectional motion-vector frame interpolation
//!   5. `WGSL_SCOPES_COMPUTE`: 60fps GPU Waveform / Vectorscope compute histogram

use serde::Serialize;

/// Shared vertex shader emitting a clip-space full-screen triangle with `[0, 1]` UV coordinates.
pub const WGSL_FULLSCREEN_VS: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    // Flip Y so UV (0,0) maps to the top-left of the input image texture.
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}
"#;

pub const WGSL_CST_GRADE: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct GradeUniforms {
    lift: vec4<f32>,
    gamma: vec4<f32>,
    gain: vec4<f32>,
    offset: vec4<f32>,
    params: vec4<f32>, // x=exposure, y=contrast, z=pivot, w=saturation
    wb: vec4<f32>,     // x=temperature, y=tint, z=tonemap_sdr, w=lut_intensity
    in_mat_0: vec4<f32>,
    in_mat_1: vec4<f32>,
    in_mat_2: vec4<f32>,
    out_mat_0: vec4<f32>,
    out_mat_1: vec4<f32>,
    out_mat_2: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var src_sampler: sampler;
@group(0) @binding(2) var lut_tex: texture_3d<f32>;
@group(0) @binding(3) var<uniform> u: GradeUniforms;

fn aces_tonemap(x: vec3<f32>) -> vec3<f32> {
    let a = 2.51;
    let b = 0.03;
    let c = 2.43;
    let d = 0.59;
    let e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fs_cst_grade(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let sample_rgba = textureSample(src_tex, src_sampler, uv);
    let in_mat = mat3x3<f32>(u.in_mat_0.xyz, u.in_mat_1.xyz, u.in_mat_2.xyz);
    let out_mat = mat3x3<f32>(u.out_mat_0.xyz, u.out_mat_1.xyz, u.out_mat_2.xyz);

    var w = in_mat * sample_rgba.rgb;
    let exp_gain = pow(2.0, clamp(u.params.x, -4.0, 4.0));
    w.r *= exp_gain * (1.0 + 0.18 * u.wb.x) * (1.0 + 0.06 * u.wb.y);
    w.g *= exp_gain * (1.0 - 0.12 * u.wb.y);
    w.b *= exp_gain * (1.0 - 0.18 * u.wb.x) * (1.0 + 0.06 * u.wb.y);

    // Lift / Gain / Offset / Gamma / Contrast around pivot
    var c = w * u.gain.rgb + u.lift.rgb * (vec3<f32>(1.0) - w) + u.offset.rgb;
    c = pow(max(c, vec3<f32>(0.0)), pow(vec3<f32>(2.0), -clamp(u.gamma.rgb, vec3<f32>(-1.0), vec3<f32>(1.0))));
    c = (c - vec3<f32>(u.params.z)) * u.params.y + vec3<f32>(u.params.z);

    let luma = dot(c, vec3<f32>(0.2722287, 0.6740818, 0.0536895));
    c = mix(vec3<f32>(luma), c, u.params.w);

    var out_rgb = out_mat * c;
    if (u.wb.z > 0.5) {
        out_rgb = aces_tonemap(max(out_rgb, vec3<f32>(0.0)));
    }
    if (u.wb.w > 0.001) {
        let lut_rgb = textureSample(lut_tex, src_sampler, clamp(out_rgb, vec3<f32>(0.0), vec3<f32>(1.0))).rgb;
        out_rgb = mix(out_rgb, lut_rgb, clamp(u.wb.w, 0.0, 1.0));
    }
    return vec4<f32>(clamp(out_rgb, vec3<f32>(0.0), vec3<f32>(1.0)), sample_rgba.a);
}
"#;

pub const WGSL_COMPOSITE_BLEND: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct BlendUniforms {
    opacity: f32,
    blend_mode: u32, // 0=normal, 1=multiply, 2=screen, 3=overlay, 4=hardlight, 5=darken, 6=lighten, 7=difference, 8=exclusion, 9=add
    _pad0: u32,
    _pad1: u32,
};

@group(0) @binding(0) var base_tex: texture_2d<f32>;
@group(0) @binding(1) var top_tex: texture_2d<f32>;
@group(0) @binding(2) var mask_tex: texture_2d<f32>;
@group(0) @binding(3) var lin_sampler: sampler;
@group(0) @binding(4) var<uniform> u: BlendUniforms;

fn blend_channel(b: f32, t: f32, mode: u32) -> f32 {
    switch mode {
        case 1u: { return b * t; }
        case 2u: { return 1.0 - (1.0 - b) * (1.0 - t); }
        case 3u: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - t), 2.0 * b * t, b < 0.5); }
        case 4u: { return select(1.0 - 2.0 * (1.0 - b) * (1.0 - t), 2.0 * b * t, t < 0.5); }
        case 5u: { return min(b, t); }
        case 6u: { return max(b, t); }
        case 7u: { return abs(b - t); }
        case 8u: { return b + t - 2.0 * b * t; }
        case 9u: { return min(1.0, b + t); }
        default: { return t; }
    }
}

@fragment
fn fs_composite(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let base = textureSample(base_tex, lin_sampler, uv);
    let top = textureSample(top_tex, lin_sampler, uv);
    let mask = textureSample(mask_tex, lin_sampler, uv).r;
    let alpha = clamp(top.a * mask * u.opacity, 0.0, 1.0);
    let blended = vec3<f32>(
        blend_channel(base.r, top.r, u.blend_mode),
        blend_channel(base.g, top.g, u.blend_mode),
        blend_channel(base.b, top.b, u.blend_mode),
    );
    return vec4<f32>(clamp(mix(base.rgb, blended, alpha), vec3<f32>(0.0), vec3<f32>(1.0)), max(base.a, alpha));
}
"#;

pub const WGSL_CHROMA_KEY: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct KeyUniforms {
    key_rgb: vec4<f32>,   // rgb = screen color
    params: vec4<f32>,    // x = similarity, y = smoothness, z = spill_suppress, w = alpha_clip
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;
@group(0) @binding(2) var<uniform> u: KeyUniforms;

fn rgb_to_cbcr(c: vec3<f32>) -> vec2<f32> {
    let cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b;
    let cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b;
    return vec2<f32>(cb, cr);
}

@fragment
fn fs_chroma_key(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let px = textureSample(src_tex, lin_sampler, uv);
    let dist = distance(rgb_to_cbcr(px.rgb), rgb_to_cbcr(u.key_rgb.rgb));
    let matte = smoothstep(u.params.x, u.params.x + max(0.001, u.params.y), dist);
    var rgb = px.rgb;
    let rb_avg = 0.5 * (rgb.r + rgb.b);
    let spill = max(0.0, rgb.g - rb_avg) * u.params.z;
    rgb.g = rgb.g - spill;
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), px.a * matte);
}
"#;

pub const WGSL_OPTICAL_FLOW_WARP: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct FlowUniforms {
    alpha: f32,
    inv_width: f32,
    inv_height: f32,
    _pad: f32,
};

@group(0) @binding(0) var frame_a: texture_2d<f32>;
@group(0) @binding(1) var frame_b: texture_2d<f32>;
@group(0) @binding(2) var flow_ab: texture_2d<f32>;
@group(0) @binding(3) var lin_sampler: sampler;
@group(0) @binding(4) var<uniform> u: FlowUniforms;

@fragment
fn fs_optical_flow_warp(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let mv = textureSample(flow_ab, lin_sampler, uv).xy;
    let uv_a = clamp(uv - mv * u.alpha * vec2<f32>(u.inv_width, u.inv_height), vec2<f32>(0.0), vec2<f32>(1.0));
    let uv_b = clamp(uv + mv * (1.0 - u.alpha) * vec2<f32>(u.inv_width, u.inv_height), vec2<f32>(0.0), vec2<f32>(1.0));
    let ca = textureSample(frame_a, lin_sampler, uv_a);
    let cb = textureSample(frame_b, lin_sampler, uv_b);
    return mix(ca, cb, u.alpha);
}
"#;

pub const WGSL_SCOPES_COMPUTE: &str = r#"
// Packed 4-in-1 GPU Scopes Compute Buffer (57,536 u32 bins total):
//   [0..16384)     : Luma Waveform  (128x128, row * 128 + col)
//   [16384..32768) : CbCr Vector    (128x128, vy * 128 + vx)
//   [32768..40960) : Parade Red     (64x128,  row * 64 + col)
//   [40960..49152) : Parade Green   (64x128,  row * 64 + col)
//   [49152..57344) : Parade Blue    (64x128,  row * 64 + col)
//   [57344..57408) : Histogram Red  (64 bins)
//   [57408..57472) : Histogram Green(64 bins)
//   [57472..57536) : Histogram Blue (64 bins)
@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> scope_bins: array<atomic<u32>>;

@compute @workgroup_size(8, 8)
fn cs_scopes(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(src_tex);
    if (gid.x >= dims.x || gid.y >= dims.y) { return; }
    let c = clamp(textureLoad(src_tex, vec2<i32>(gid.xy), 0).rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    let w = max(dims.x, 1u);

    // 1. Luma Waveform (128x128)
    let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
    let wf_col = min((gid.x * 128u) / w, 127u);
    let wf_row = u32(clamp(luma * 127.0, 0.0, 127.0));
    atomicAdd(&scope_bins[wf_row * 128u + wf_col], 1u);

    // 2. CbCr Vectorscope (128x128)
    let cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b + 0.5;
    let cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b + 0.5;
    let vx = u32(clamp(cb * 127.0, 0.0, 127.0));
    let vy = u32(clamp(cr * 127.0, 0.0, 127.0));
    atomicAdd(&scope_bins[16384u + vy * 128u + vx], 1u);

    // 3. RGB Parade (3 x 64x128)
    let p_col = min((gid.x * 64u) / w, 63u);
    let pr = u32(clamp(c.r * 127.0, 0.0, 127.0));
    let pg = u32(clamp(c.g * 127.0, 0.0, 127.0));
    let pb = u32(clamp(c.b * 127.0, 0.0, 127.0));
    atomicAdd(&scope_bins[32768u + pr * 64u + p_col], 1u);
    atomicAdd(&scope_bins[40960u + pg * 64u + p_col], 1u);
    atomicAdd(&scope_bins[49152u + pb * 64u + p_col], 1u);

    // 4. RGB Histogram (3 x 64)
    let hr = u32(clamp(c.r * 63.0, 0.0, 63.0));
    let hg = u32(clamp(c.g * 63.0, 0.0, 63.0));
    let hb = u32(clamp(c.b * 63.0, 0.0, 63.0));
    atomicAdd(&scope_bins[57344u + hr], 1u);
    atomicAdd(&scope_bins[57408u + hg], 1u);
    atomicAdd(&scope_bins[57472u + hb], 1u);
}
"#;

/// Unified Stage 5A Ken Burns / Aspect-Fit / Crop / Mirror / Grade transform pass (`Rgba16Float`).
/// Executes identical geometric framing & Ken Burns math for both real-time 60fps preview and export.
pub const WGSL_TRANSFORM_GRADE: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct TransformUniforms {
    // x = zoom (>= 1), y = cx (0..1), z = cy (0..1), w = flip_horizontal (0 or 1)
    kb: vec4<f32>,
    // x = crop_x, y = crop_y, z = crop_w, w = crop_h (normalized 0..1)
    crop: vec4<f32>,
    // x = src_aspect, y = out_aspect, z = exposure, w = saturation
    media: vec4<f32>,
    // x = contrast, y = brightness_offset, z = blur_bg (0=black bars, 1=fit-cover), w = lut_intensity
    color: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;
@group(0) @binding(2) var lut_tex: texture_3d<f32>;
@group(0) @binding(3) var<uniform> u: TransformUniforms;

@fragment
fn fs_transform_grade(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    // 1. Ken Burns camera window on the project frame [0..1]:
    let zoom = max(u.kb.x, 0.1);
    var p = (uv - vec2<f32>(0.5)) / zoom + u.kb.yz;

    // 2. Apply crop window on the project frame:
    p = u.crop.xy + p * u.crop.zw;

    // 3. Optional horizontal mirror:
    if (u.kb.w > 0.5) {
        p.x = 1.0 - p.x;
    }

    // 4. Aspect-ratio letterbox/pillarbox mapping from project frame UV -> source image UV:
    let src_ar = max(u.media.x, 0.01);
    let out_ar = max(u.media.y, 0.01);
    var src_uv = p;
    if (u.color.z > 0.5) {
        // Fill / cover mode
        if (src_ar > out_ar) {
            let scale = out_ar / src_ar;
            src_uv.x = (p.x - 0.5) * scale + 0.5;
        } else {
            let scale = src_ar / out_ar;
            src_uv.y = (p.y - 0.5) * scale + 0.5;
        }
    } else {
        // Standard letterbox / pillarbox fit (matches FFmpeg frame_fit_chain)
        if (src_ar > out_ar) {
            let scale = src_ar / out_ar;
            src_uv.y = (p.y - 0.5) * scale + 0.5;
        } else {
            let scale = out_ar / src_ar;
            src_uv.x = (p.x - 0.5) * scale + 0.5;
        }
    }

    let in_bounds = src_uv.x >= 0.0 && src_uv.x <= 1.0 && src_uv.y >= 0.0 && src_uv.y <= 1.0;
    let sampled = textureSample(src_tex, lin_sampler, clamp(src_uv, vec2<f32>(0.0), vec2<f32>(1.0)));
    if (!in_bounds) {
        return vec4<f32>(0.0, 0.0, 0.0, 1.0);
    }

    // 5. Primary exposure / contrast / saturation + optional 3D LUT color graph:
    var rgb = sampled.rgb * pow(2.0, clamp(u.media.z, -4.0, 4.0)) + vec3<f32>(u.color.y);
    rgb = (rgb - vec3<f32>(0.5)) * u.color.x + vec3<f32>(0.5);
    let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3<f32>(luma), rgb, u.media.w);
    rgb = clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    if (u.color.w > 0.001) {
        let lut_rgb = textureSample(lut_tex, lin_sampler, rgb).rgb;
        rgb = mix(rgb, lut_rgb, clamp(u.color.w, 0.0, 1.0));
    }
    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), sampled.a);
}
"#;

/// Unified Stage 5A GPU Transition shader (`Rgba16Float`): blends outgoing & incoming frames
/// across Crossfade, Dip Black/White, Wipe, Slide/Push, Zoom/Whip, Light Leak, and Circle Iris.
pub const WGSL_TRANSITION: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct TransitionUniforms {
    // x = progress (0..1), y = softness (0.001..0.4), z = aspect (w/h), w = intensity
    params: vec4<f32>,
    // x = mode (0=crossfade, 1=dip_black, 2=dip_white, 3=wipe, 4=slide, 5=zoom, 6=light_leak, 7=iris)
    // y = direction (0=left, 1=right, 2=up, 3=down)
    flags: vec4<u32>,
};

@group(0) @binding(0) var outgoing_tex: texture_2d<f32>;
@group(0) @binding(1) var incoming_tex: texture_2d<f32>;
@group(0) @binding(2) var lin_sampler: sampler;
@group(0) @binding(3) var<uniform> u: TransitionUniforms;

@fragment
fn fs_transition(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let p = clamp(u.params.x, 0.0, 1.0);
    let soft = max(0.002, u.params.y);
    let mode = u.flags.x;
    let dir = u.flags.y;

    // Sample default UVs eagerly so textureSample stays in uniform control flow for all backends.
    let out_c = textureSample(outgoing_tex, lin_sampler, uv);
    let in_c = textureSample(incoming_tex, lin_sampler, uv);

    // Slide / Push coordinates
    var slide_out_uv = uv;
    var slide_in_uv = uv;
    var show_in_slide = false;
    if (dir == 0u) {
        slide_out_uv = vec2<f32>(uv.x + p, uv.y);
        slide_in_uv = vec2<f32>(uv.x - (1.0 - p), uv.y);
        show_in_slide = uv.x >= (1.0 - p);
    } else if (dir == 1u) {
        slide_out_uv = vec2<f32>(uv.x - p, uv.y);
        slide_in_uv = vec2<f32>(uv.x + (1.0 - p), uv.y);
        show_in_slide = uv.x <= p;
    } else if (dir == 2u) {
        slide_out_uv = vec2<f32>(uv.x, uv.y + p);
        slide_in_uv = vec2<f32>(uv.x, uv.y - (1.0 - p));
        show_in_slide = uv.y >= (1.0 - p);
    } else {
        slide_out_uv = vec2<f32>(uv.x, uv.y - p);
        slide_in_uv = vec2<f32>(uv.x, uv.y + (1.0 - p));
        show_in_slide = uv.y <= p;
    }
    let s_out = textureSample(outgoing_tex, lin_sampler, clamp(slide_out_uv, vec2<f32>(0.0), vec2<f32>(1.0)));
    let s_in = textureSample(incoming_tex, lin_sampler, clamp(slide_in_uv, vec2<f32>(0.0), vec2<f32>(1.0)));

    // Zoom / Whip coordinates
    let z_out_uv = (uv - vec2<f32>(0.5)) / (1.0 + p * 0.45) + vec2<f32>(0.5);
    let z_in_uv = (uv - vec2<f32>(0.5)) / (1.0 + (1.0 - p) * 0.35) + vec2<f32>(0.5);
    let z_out = textureSample(outgoing_tex, lin_sampler, clamp(z_out_uv, vec2<f32>(0.0), vec2<f32>(1.0)));
    let z_in = textureSample(incoming_tex, lin_sampler, clamp(z_in_uv, vec2<f32>(0.0), vec2<f32>(1.0)));

    switch mode {
        case 1u: {
            // Dip to Black
            if (p < 0.5) {
                return vec4<f32>(out_c.rgb * (1.0 - p * 2.0), 1.0);
            }
            return vec4<f32>(in_c.rgb * ((p - 0.5) * 2.0), 1.0);
        }
        case 2u: {
            // Dip to White
            if (p < 0.5) {
                return vec4<f32>(mix(out_c.rgb, vec3<f32>(1.0), p * 2.0), 1.0);
            }
            return vec4<f32>(mix(vec3<f32>(1.0), in_c.rgb, (p - 0.5) * 2.0), 1.0);
        }
        case 3u: {
            // Soft Wipe
            var coord = uv.x;
            if (dir == 1u) { coord = 1.0 - uv.x; }
            else if (dir == 2u) { coord = uv.y; }
            else if (dir == 3u) { coord = 1.0 - uv.y; }
            let edge = p * (1.0 + soft * 2.0) - soft;
            let mask = 1.0 - smoothstep(edge - soft, edge + soft, coord);
            return mix(out_c, in_c, mask);
        }
        case 4u: {
            // Slide / Push
            return select(s_out, s_in, show_in_slide);
        }
        case 5u: {
            // Zoom / Whip
            let smooth_p = p * p * (3.0 - 2.0 * p);
            return mix(z_out, z_in, smooth_p);
        }
        case 6u: {
            // Light Leak / Warm Flash
            let flare = sin(p * 3.14159265) * max(0.35, u.params.w);
            let base = mix(out_c.rgb, in_c.rgb, p * p * (3.0 - 2.0 * p));
            let warm = vec3<f32>(1.0, 0.78, 0.48) * flare * 0.85;
            return vec4<f32>(clamp(base + warm, vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
        }
        case 7u: {
            // Circle / Iris Open
            let aspect = max(u.params.z, 0.1);
            let d = length(vec2<f32>((uv.x - 0.5) * aspect, uv.y - 0.5));
            let max_r = length(vec2<f32>(0.5 * aspect, 0.5)) + soft;
            let r = p * max_r;
            let mask = 1.0 - smoothstep(r - soft, r + soft, d);
            return mix(out_c, in_c, mask);
        }
        default: {
            // 0: Smooth Crossfade / Dissolve
            return mix(out_c, in_c, p);
        }
    }
}
"#;

/// Stage 5C Multi-Track Overlay Compositor (PiP / Image / Logo / Rendered Text & Captions)
/// operating directly in 32-bit `Rgba16Float` linear space with SDF anti-aliased rounded corners,
/// arbitrary rotation, horizontal flip, opacity, and 8 NLE blend modes.
pub const WGSL_OVERLAY_COMPOSITE: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct OverlayUniforms {
    // rect: (x, y, width, height) in normalized [0..1] canvas coordinates
    rect: vec4<f32>,
    // params: (opacity, rotation_rad, corner_radius_frac, canvas_aspect)
    params: vec4<f32>,
    // flags: (blend_mode, flip_h, unused, unused)
    flags: vec4<u32>,
};

@group(0) @binding(0) var base_tex: texture_2d<f32>;
@group(0) @binding(1) var ov_tex: texture_2d<f32>;
@group(0) @binding(2) var lin_sampler: sampler;
@group(0) @binding(3) var<uniform> u: OverlayUniforms;

fn blend_rgb(base: vec3<f32>, ov: vec3<f32>, mode: u32) -> vec3<f32> {
    switch (mode) {
        case 1u: { return base * ov; } // multiply
        case 2u: { return vec3<f32>(1.0) - (vec3<f32>(1.0) - base) * (vec3<f32>(1.0) - ov); } // screen
        case 3u: {
            let lo = 2.0 * base * ov;
            let hi = vec3<f32>(1.0) - 2.0 * (vec3<f32>(1.0) - base) * (vec3<f32>(1.0) - ov);
            return select(hi, lo, base < vec3<f32>(0.5));
        } // overlay
        case 4u: { return clamp(base + ov, vec3<f32>(0.0), vec3<f32>(1.0)); } // add
        case 5u: { return min(base, ov); } // darken
        case 6u: { return max(base, ov); } // lighten
        case 7u: { return (vec3<f32>(1.0) - 2.0 * ov) * base * base + 2.0 * ov * base; } // soft-light
        default: { return ov; } // normal
    }
}

@fragment
fn fs_overlay_composite(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let base = textureSample(base_tex, lin_sampler, uv);

    let rw = max(u.rect.z, 0.001);
    let rh = max(u.rect.w, 0.001);
    let center = vec2<f32>(u.rect.x + rw * 0.5, u.rect.y + rh * 0.5);
    let aspect = max(u.params.w, 0.1);

    // Transform canvas UV into rotated local overlay space preserving visual aspect ratio.
    let delta_px = vec2<f32>((uv.x - center.x) * aspect, uv.y - center.y);
    let c = cos(-u.params.y);
    let s = sin(-u.params.y);
    let rot_px = vec2<f32>(delta_px.x * c - delta_px.y * s, delta_px.x * s + delta_px.y * c);
    let half_px = vec2<f32>(rw * 0.5 * aspect, rh * 0.5);
    var local_uv = (rot_px / (half_px * 2.0)) + vec2<f32>(0.5, 0.5);
    if (u.flags.y != 0u) {
        local_uv.x = 1.0 - local_uv.x;
    }

    // Sample in uniform control flow for WGSL validation compliance.
    let clamped_uv = clamp(local_uv, vec2<f32>(0.0), vec2<f32>(1.0));
    let ov_px = textureSample(ov_tex, lin_sampler, clamped_uv);

    // Rounded-rectangle signed distance mask in aspect-corrected pixel space.
    let min_side = min(half_px.x, half_px.y) * 2.0;
    let rad = clamp(u.params.z, 0.0, 0.5) * min_side;
    let q = abs(rot_px) - (half_px - vec2<f32>(rad, rad));
    let sdf = length(max(q, vec2<f32>(0.0))) + min(max(q.x, q.y), 0.0) - rad;
    let aa = max(0.0015, min_side * 0.004);
    let shape_mask = 1.0 - smoothstep(-aa, aa, sdf);

    let alpha = clamp(ov_px.a * clamp(u.params.x, 0.0, 1.0) * shape_mask, 0.0, 1.0);
    let blended = blend_rgb(base.rgb, ov_px.rgb, u.flags.x);
    let out_rgb = mix(base.rgb, blended, alpha);
    return vec4<f32>(out_rgb, max(base.a, alpha));
}
"#;

/// Stage 5C GPU Cinema Optics Post-Pass (`Rgba16Float`):
/// Warm Highlight Halation + Soft Pro-Mist Bloom + Optical Vignette + Lifted Cinema Blacks +
/// Split-Tone Shadow/Highlight Balance + Luma-Weighted Silver-Halide Film Grain.
pub const WGSL_CINEMA_OPTICS: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct CinemaOpticsUniforms {
    // optics0: (halation_strength, halation_threshold, bloom_strength, bloom_threshold)
    optics0: vec4<f32>,
    // optics1: (vignette_amount, grain_amount, black_lift, frame_seed)
    optics1: vec4<f32>,
    // shadow_tint: (r, g, b, split_tone_strength)
    shadow_tint: vec4<f32>,
    // highlight_tint: (r, g, b, aspect_ratio)
    highlight_tint: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;
@group(0) @binding(2) var<uniform> u: CinemaOpticsUniforms;

fn luma709(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
}

fn hash12(p: vec2<f32>) -> f32 {
    var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
    p3 = p3 + vec3<f32>(dot(p3, p3.yzx + vec3<f32>(33.33)));
    return fract((p3.x + p3.y) * p3.z);
}

@fragment
fn fs_cinema_optics(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let base = textureSample(src_tex, lin_sampler, uv);
    var rgb = base.rgb;

    // 5-tap wide scatter for Halation (warm red-orange highlight scatter) & Pro-Mist Bloom.
    let hal_str = u.optics0.x;
    let hal_thr = u.optics0.y;
    let blm_str = u.optics0.z;
    let blm_thr = u.optics0.w;

    let r_hal = 0.012;
    let r_blm = 0.022;
    let aspect = max(u.highlight_tint.w, 0.1);
    let dx_h = vec2<f32>(r_hal / aspect, 0.0);
    let dy_h = vec2<f32>(0.0, r_hal);
    let dx_b = vec2<f32>(r_blm / aspect, 0.0);
    let dy_b = vec2<f32>(0.0, r_blm);

    let s1 = textureSample(src_tex, lin_sampler, clamp(uv + dx_h, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let s2 = textureSample(src_tex, lin_sampler, clamp(uv - dx_h, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let s3 = textureSample(src_tex, lin_sampler, clamp(uv + dy_h, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let s4 = textureSample(src_tex, lin_sampler, clamp(uv - dy_h, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let b1 = textureSample(src_tex, lin_sampler, clamp(uv + dx_b + dy_b, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let b2 = textureSample(src_tex, lin_sampler, clamp(uv - dx_b + dy_b, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let b3 = textureSample(src_tex, lin_sampler, clamp(uv + dx_b - dy_b, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let b4 = textureSample(src_tex, lin_sampler, clamp(uv - dx_b - dy_b, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;

    if (hal_str > 0.001) {
        let avg_h = (s1 + s2 + s3 + s4) * 0.25;
        let hi = max(luma709(avg_h) - hal_thr, 0.0) / max(1.0 - hal_thr, 0.05);
        rgb = rgb + vec3<f32>(0.92, 0.36, 0.16) * (hi * hal_str * 0.45);
    }
    if (blm_str > 0.001) {
        let avg_b = (b1 + b2 + b3 + b4) * 0.25;
        let hi_b = max(luma709(avg_b) - blm_thr, 0.0) / max(1.0 - blm_thr, 0.05);
        rgb = rgb + avg_b * (hi_b * blm_str * 0.35);
    }

    // Split-Tone Shadow / Highlight Tint
    let st_str = clamp(u.shadow_tint.w, 0.0, 1.0);
    if (st_str > 0.001) {
        let y = clamp(luma709(rgb), 0.0, 1.0);
        let sh_w = (1.0 - smoothstep(0.15, 0.65, y)) * st_str * 0.35;
        let hi_w = smoothstep(0.35, 0.85, y) * st_str * 0.35;
        rgb = mix(rgb, rgb * (vec3<f32>(0.5) + u.shadow_tint.rgb), sh_w);
        rgb = mix(rgb, rgb * (vec3<f32>(0.5) + u.highlight_tint.rgb), hi_w);
    }

    // Lifted Film Black Floor
    let lift = clamp(u.optics1.z, 0.0, 0.25);
    if (lift > 0.0001) {
        rgb = rgb * (1.0 - lift) + vec3<f32>(lift);
    }

    // Optical Corner Vignette
    let vig = clamp(u.optics1.x, 0.0, 0.95);
    if (vig > 0.001) {
        let d = (uv - vec2<f32>(0.5, 0.5)) * vec2<f32>(1.414, 1.414);
        let r2 = dot(d, d);
        let falloff = 1.0 - vig * smoothstep(0.28, 1.15, r2);
        rgb = rgb * clamp(falloff, 0.05, 1.0);
    }

    // Luma-Weighted Silver-Halide Film Grain
    let grain = clamp(u.optics1.y, 0.0, 0.12);
    if (grain > 0.0005) {
        let y = clamp(luma709(rgb), 0.0, 1.0);
        let mid_w = 1.0 - abs(y - 0.45) * 1.4;
        let n = (hash12(uv * vec2<f32>(1920.0, 1080.0) + vec2<f32>(u.optics1.w * 137.3, u.optics1.w * 71.9)) - 0.5) * 2.0;
        rgb = rgb + vec3<f32>(n * grain * clamp(mid_w, 0.25, 1.0));
    }

    return vec4<f32>(clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), base.a);
}
"#;

/// Stage 6A GPU Adjustment Layer Pass (`Rgba16Float`):
/// Supports `"under"` (below overlays/titles) and `"over"` (above overlays) grades + Gaussian blur
/// + vignette + opacity fade envelope + optional rectangle/ellipse feathered & inverted spotlight mask.
pub const WGSL_ADJUSTMENT_LAYER: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

struct AdjustmentUniforms {
    // grade: (brightness, contrast, saturation, hue_rad)
    grade: vec4<f32>,
    // fx: (blur_radius, vignette, opacity, aspect_ratio)
    fx: vec4<f32>,
    // region: (x, y, width, height) in normalized [0..1] canvas coordinates
    region: vec4<f32>,
    // flags: (region_enabled, region_ellipse, region_invert, region_feather_bits_or_unused)
    // feather stored in extra.x so all floats stay cleanly typed!
    extra: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;
@group(0) @binding(2) var<uniform> u: AdjustmentUniforms;

fn hue_rotate(c: vec3<f32>, angle: f32) -> vec3<f32> {
    let cos_a = cos(angle);
    let sin_a = sin(angle);
    let k = vec3<f32>(0.57735, 0.57735, 0.57735);
    return c * cos_a + cross(k, c) * sin_a + k * dot(k, c) * (1.0 - cos_a);
}

@fragment
fn fs_adjustment_layer(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let base = textureSample(src_tex, lin_sampler, uv);
    let blur = max(u.fx.x, 0.0);
    let aspect = max(u.fx.w, 0.1);

    // 9-tap Gaussian-weighted blur sample in uniform control flow.
    let dx = vec2<f32>(blur / aspect, 0.0);
    let dy = vec2<f32>(0.0, blur);
    let c0 = base.rgb;
    let c1 = textureSample(src_tex, lin_sampler, clamp(uv + dx, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c2 = textureSample(src_tex, lin_sampler, clamp(uv - dx, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c3 = textureSample(src_tex, lin_sampler, clamp(uv + dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c4 = textureSample(src_tex, lin_sampler, clamp(uv - dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c5 = textureSample(src_tex, lin_sampler, clamp(uv + dx + dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c6 = textureSample(src_tex, lin_sampler, clamp(uv - dx + dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c7 = textureSample(src_tex, lin_sampler, clamp(uv + dx - dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;
    let c8 = textureSample(src_tex, lin_sampler, clamp(uv - dx - dy, vec2<f32>(0.0), vec2<f32>(1.0))).rgb;

    var rgb = select(
        c0,
        c0 * 0.22 + (c1 + c2 + c3 + c4) * 0.12 + (c5 + c6 + c7 + c8) * 0.075,
        blur > 0.0005
    );

    // Brightness, contrast, saturation, hue
    rgb = rgb * u.grade.x;
    rgb = (rgb - vec3<f32>(0.5)) * u.grade.y + vec3<f32>(0.5);
    let luma = dot(rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3<f32>(luma), rgb, u.grade.z);
    if (abs(u.grade.w) > 0.001) {
        rgb = hue_rotate(rgb, u.grade.w);
    }

    // Vignette
    let vig = clamp(u.fx.y, 0.0, 0.95);
    if (vig > 0.001) {
        let d = (uv - vec2<f32>(0.5, 0.5)) * vec2<f32>(1.414, 1.414);
        let falloff = 1.0 - vig * smoothstep(0.25, 1.15, dot(d, d));
        rgb = rgb * clamp(falloff, 0.05, 1.0);
    }

    // Optional regional mask (extra: x=region_enabled, y=region_ellipse, z=region_invert, w=feather)
    var mask = 1.0;
    if (u.extra.x > 0.5) {
        let rw = max(u.region.z, 0.002);
        let rh = max(u.region.w, 0.002);
        let center = vec2<f32>(u.region.x + rw * 0.5, u.region.y + rh * 0.5);
        let rel = (uv - center) / vec2<f32>(rw * 0.5, rh * 0.5);
        let dist = select(max(abs(rel.x), abs(rel.y)), length(rel), u.extra.y > 0.5);
        let feath = clamp(u.extra.w, 0.005, 1.0);
        mask = 1.0 - smoothstep(1.0 - feath, 1.0 + feath * 0.25, dist);
        if (u.extra.z > 0.5) {
            mask = 1.0 - mask;
        }
    }

    let mix_amt = clamp(u.fx.z, 0.0, 1.0) * clamp(mask, 0.0, 1.0);
    let out_rgb = mix(base.rgb, clamp(rgb, vec3<f32>(0.0), vec3<f32>(1.0)), mix_amt);
    return vec4<f32>(out_rgb, base.a);
}
"#;

/// Blit shader converting an `Rgba16Float` wide-gamut working texture cleanly to `Rgba8Unorm` output.
pub const WGSL_BLIT_F16_TO_U8: &str = r#"
struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
    var out: VsOut;
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = f32((vid & 2u) << 1u) - 1.0;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>((x + 1.0) * 0.5, 1.0 - (y + 1.0) * 0.5);
    return out;
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var lin_sampler: sampler;

@fragment
fn fs_blit(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
    let px = textureSample(src_tex, lin_sampler, uv);
    return vec4<f32>(clamp(px.rgb, vec3<f32>(0.0), vec3<f32>(1.0)), clamp(px.a, 0.0, 1.0));
}
"#;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderModuleInfo {
    pub name: &'static str,
    pub entry_point: &'static str,
    pub bytes: usize,
}

pub fn list_shader_modules() -> Vec<ShaderModuleInfo> {
    vec![
        ShaderModuleInfo { name: "cst_grade", entry_point: "fs_cst_grade", bytes: WGSL_CST_GRADE.len() },
        ShaderModuleInfo { name: "composite_blend", entry_point: "fs_composite", bytes: WGSL_COMPOSITE_BLEND.len() },
        ShaderModuleInfo { name: "chroma_key", entry_point: "fs_chroma_key", bytes: WGSL_CHROMA_KEY.len() },
        ShaderModuleInfo { name: "optical_flow_warp", entry_point: "fs_optical_flow_warp", bytes: WGSL_OPTICAL_FLOW_WARP.len() },
        ShaderModuleInfo { name: "scopes_compute", entry_point: "cs_scopes", bytes: WGSL_SCOPES_COMPUTE.len() },
        ShaderModuleInfo { name: "blit_f16_to_u8", entry_point: "fs_blit", bytes: WGSL_BLIT_F16_TO_U8.len() },
        ShaderModuleInfo { name: "transform_grade", entry_point: "fs_transform_grade", bytes: WGSL_TRANSFORM_GRADE.len() },
        ShaderModuleInfo { name: "transition", entry_point: "fs_transition", bytes: WGSL_TRANSITION.len() },
        ShaderModuleInfo { name: "overlay_composite", entry_point: "fs_overlay_composite", bytes: WGSL_OVERLAY_COMPOSITE.len() },
        ShaderModuleInfo { name: "cinema_optics", entry_point: "fs_cinema_optics", bytes: WGSL_CINEMA_OPTICS.len() },
        ShaderModuleInfo { name: "adjustment_layer", entry_point: "fs_adjustment_layer", bytes: WGSL_ADJUSTMENT_LAYER.len() },
    ]
}
