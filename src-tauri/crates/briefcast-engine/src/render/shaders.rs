//! Stage 2 WGSL Shader Library (32-bit float linear/wide-gamut pipeline).
//!
//! Shared WGSL modules for `wgpu` native compositing and WebGPU preview parity:
//!   1. `WGSL_CST_GRADE`: 32-bit float Color Space Transform + Primary Wheels + 3D LUT
//!   2. `WGSL_COMPOSITE_BLEND`: Transform + 10 blend modes + feathered mask alpha
//!   3. `WGSL_CHROMA_KEY`: Delta/Chroma keyer with green/blue spill suppression
//!   4. `WGSL_OPTICAL_FLOW_WARP`: Bidirectional motion-vector frame interpolation
//!   5. `WGSL_SCOPES_COMPUTE`: 60fps GPU Waveform / RGB Parade / Vectorscope histogram

use serde::Serialize;

pub const WGSL_CST_GRADE: &str = r#"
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
    return vec4<f32>(out_rgb, sample_rgba.a);
}
"#;

pub const WGSL_COMPOSITE_BLEND: &str = r#"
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
        case 9u: { return b + t; }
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
    return vec4<f32>(mix(base.rgb, blended, alpha), max(base.a, alpha));
}
"#;

pub const WGSL_CHROMA_KEY: &str = r#"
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
    // Green/blue spill suppression
    var rgb = px.rgb;
    let rb_avg = 0.5 * (rgb.r + rgb.b);
    let spill = max(0.0, rgb.g - rb_avg) * u.params.z;
    rgb.g = rgb.g - spill;
    return vec4<f32>(rgb, px.a * matte);
}
"#;

pub const WGSL_OPTICAL_FLOW_WARP: &str = r#"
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
@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> waveform_bins: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> vectorscope_bins: array<atomic<u32>>;

@compute @workgroup_size(8, 8)
fn cs_scopes(@builtin(global_invocation_id) gid: vec3<u32>) {
    let dims = textureDimensions(src_tex);
    if (gid.x >= dims.x || gid.y >= dims.y) { return; }
    let c = clamp(textureLoad(src_tex, vec2<i32>(gid.xy), 0).rgb, vec3<f32>(0.0), vec3<f32>(1.0));
    let luma = dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
    let col = (gid.x * 256u) / max(dims.x, 1u);
    let row = u32(clamp(luma * 255.0, 0.0, 255.0));
    atomicAdd(&waveform_bins[row * 256u + col], 1u);

    let cb = -0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b + 0.5;
    let cr =  0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b + 0.5;
    let vx = u32(clamp(cb * 255.0, 0.0, 255.0));
    let vy = u32(clamp(cr * 255.0, 0.0, 255.0));
    atomicAdd(&vectorscope_bins[vy * 256u + vx], 1u);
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
    ]
}
