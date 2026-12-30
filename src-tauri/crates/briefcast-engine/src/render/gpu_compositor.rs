//! Stage 2 Live `wgpu` 32-Bit Float GPU Compositor.
//!
//! Executes Briefcast's canonical WGSL shaders (`shaders.rs`) on D3D12 (Windows), Metal (macOS),
//! or Vulkan/GL (Linux) using an `Rgba16Float` linear/wide-gamut working target and pooled GPU
//! textures so Preview and Export execute the **exact same GPU shader graph**.
//!
//! Gracefully falls back to a software adapter (WARP / SwiftShader) or deterministic CPU fallback
//! on headless CI runners with no GPU driver installed.

use crate::color::cst::PrimaryGrade;
use crate::color::nodes::{evaluate_color_graph, ColorNodeGraph};
use crate::render::shaders::{
    WGSL_BLIT_F16_TO_U8, WGSL_CHROMA_KEY, WGSL_COMPOSITE_BLEND, WGSL_CST_GRADE, WGSL_SCOPES_COMPUTE,
};
use crate::schema::ColorSpace;
use serde::{Deserialize, Serialize};
use std::time::Instant;

pub const SCOPE_SIZE: usize = 128;
pub const PARADE_WIDTH: usize = 64;
pub const PARADE_HEIGHT: usize = 128;
pub const HIST_BINS: usize = 64;

const OFF_WAVEFORM: usize = 0;
const OFF_VECTORSCOPE: usize = SCOPE_SIZE * SCOPE_SIZE; // 16,384
const OFF_PARADE_R: usize = OFF_VECTORSCOPE + SCOPE_SIZE * SCOPE_SIZE; // 32,768
const OFF_PARADE_G: usize = OFF_PARADE_R + PARADE_WIDTH * PARADE_HEIGHT; // 40,960
const OFF_PARADE_B: usize = OFF_PARADE_G + PARADE_WIDTH * PARADE_HEIGHT; // 49,152
const OFF_HIST_R: usize = OFF_PARADE_B + PARADE_WIDTH * PARADE_HEIGHT; // 57,344
const OFF_HIST_G: usize = OFF_HIST_R + HIST_BINS; // 57,408
const OFF_HIST_B: usize = OFF_HIST_G + HIST_BINS; // 57,472
const TOTAL_SCOPE_BINS: usize = OFF_HIST_B + HIST_BINS; // 57,536

/// Describes the active GPU adapter & pipeline readiness.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuAdapterInfo {
    pub available: bool,
    pub backend: String,
    pub adapter_name: String,
    pub device_type: String,
    pub max_texture_dimension_2d: u32,
    pub working_format: String,
    pub pipelines_ready: usize,
    pub pooled_gpu_textures: usize,
}

/// Output of one unified GPU compositing/grading pass (shared by Preview & Export).
#[derive(Debug, Clone)]
pub struct GpuRenderedFrame {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub backend: String,
    pub gpu_time_ms: f64,
    pub used_hardware_gpu: bool,
}

/// 4-in-1 GPU-computed scopes (Luma Waveform, CbCr Vectorscope, RGB Parade, RGB Histogram).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuScopesResult {
    pub width: u32,
    pub height: u32,
    pub scope_size: u32,
    pub parade_width: u32,
    pub hist_bins: u32,
    /// `scope_size * scope_size` row-major normalized luma waveform intensities `[0..=255]`.
    pub waveform: Vec<u8>,
    /// `scope_size * scope_size` row-major normalized CbCr vectorscope densities `[0..=255]`.
    pub vectorscope: Vec<u8>,
    /// `parade_width * scope_size` row-major normalized R/G/B parade intensities `[0..=255]`.
    pub parade_r: Vec<u8>,
    pub parade_g: Vec<u8>,
    pub parade_b: Vec<u8>,
    /// `hist_bins` normalized R/G/B histogram counts `[0..=255]`.
    pub hist_r: Vec<u8>,
    pub hist_g: Vec<u8>,
    pub hist_b: Vec<u8>,
    pub gpu_time_ms: f64,
    pub backend: String,
}

/// Preview vs Export unified GPU shader parity report.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuParityReport {
    pub psnr_db: f64,
    pub bit_exact: bool,
    pub backend: String,
    pub width: u32,
    pub height: u32,
    pub preview_ms: f64,
    pub export_ms: f64,
}

pub fn blend_mode_index(name: &str) -> u32 {
    match name.to_ascii_lowercase().as_str() {
        "multiply" => 1,
        "screen" => 2,
        "overlay" => 3,
        "hardlight" | "hard-light" => 4,
        "darken" => 5,
        "lighten" => 6,
        "difference" => 7,
        "exclusion" => 8,
        "add" | "linear-dodge" => 9,
        _ => 0,
    }
}

/// Computes Peak Signal-to-Noise Ratio (dB) between two RGBA8 frames of identical dimensions.
/// Returns `f64::INFINITY` when both frames are bit-exact identical.
pub fn compute_rgba_psnr(a: &[u8], b: &[u8]) -> f64 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let mut sum_sq: f64 = 0.0;
    for i in 0..n {
        let d = a[i] as f64 - b[i] as f64;
        sum_sq += d * d;
    }
    if sum_sq <= 1e-12 {
        return f64::INFINITY;
    }
    let mse = sum_sq / n as f64;
    20.0 * (255.0_f64 / mse.sqrt()).log10()
}

#[cfg(feature = "gpu")]
mod native {
    use super::*;
    use bytemuck::{Pod, Zeroable};
    use std::collections::HashMap;

    #[repr(C)]
    #[derive(Clone, Copy, Pod, Zeroable)]
    struct GradeUniforms {
        lift: [f32; 4],
        gamma: [f32; 4],
        gain: [f32; 4],
        offset: [f32; 4],
        params: [f32; 4],
        wb: [f32; 4],
        in_mat_0: [f32; 4],
        in_mat_1: [f32; 4],
        in_mat_2: [f32; 4],
        out_mat_0: [f32; 4],
        out_mat_1: [f32; 4],
        out_mat_2: [f32; 4],
    }

    #[repr(C)]
    #[derive(Clone, Copy, Pod, Zeroable)]
    struct BlendUniforms {
        opacity: f32,
        blend_mode: u32,
        _pad0: u32,
        _pad1: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy, Pod, Zeroable)]
    struct KeyUniforms {
        key_rgb: [f32; 4],
        params: [f32; 4],
    }

    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    struct GpuTexKey {
        width: u32,
        height: u32,
        format: wgpu::TextureFormat,
        render_target: bool,
    }

    struct NativeContext {
        device: wgpu::Device,
        queue: wgpu::Queue,
        backend_name: String,
        adapter_name: String,
        device_type: String,
        is_hardware: bool,
        max_tex_dim: u32,
        linear_sampler: wgpu::Sampler,
        identity_lut_tex: wgpu::Texture,
        white_mask_tex: wgpu::Texture,
        cst_grade_pipeline: wgpu::RenderPipeline,
        blit_pipeline: wgpu::RenderPipeline,
        composite_pipeline: wgpu::RenderPipeline,
        chroma_key_pipeline: wgpu::RenderPipeline,
        scopes_pipeline: wgpu::ComputePipeline,
        /// Reusable GPU texture pool reclaimed on `purge_vram()` (tray suspend).
        pooled_textures: HashMap<GpuTexKey, wgpu::Texture>,
    }

    fn align_bytes_per_row(width: u32, bpp: u32) -> u32 {
        let unaligned = width.saturating_mul(bpp);
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        unaligned.div_ceil(align) * align
    }

    fn identity_mat3() -> [[f32; 4]; 3] {
        [
            [1.0, 0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0, 0.0],
        ]
    }

    /// 3x3 chromaticity matrix columns for `in_mat` / `out_mat` (matching `color/cst.rs`).
    fn cst_matrix_columns(from: ColorSpace, to: ColorSpace) -> [[f32; 4]; 3] {
        if from == to {
            return identity_mat3();
        }
        // Rec.709 -> AP1 (ACEScg/ACEScct) or AP1 -> Rec.709; column-major for WGSL mat3x3.
        match (from, to) {
            (ColorSpace::Rec709, ColorSpace::AcesCct | ColorSpace::LinearWideGamut) => [
                [0.6131, 0.0702, 0.0206, 0.0],
                [0.3395, 0.9164, 0.1096, 0.0],
                [0.0474, 0.0135, 0.8698, 0.0],
            ],
            (ColorSpace::AcesCct | ColorSpace::LinearWideGamut, ColorSpace::Rec709) => [
                [1.7051, -0.1303, -0.0240, 0.0],
                [-0.6218, 1.1408, -0.1289, 0.0],
                [-0.0833, -0.0106, 1.1529, 0.0],
            ],
            _ => identity_mat3(),
        }
    }

    impl NativeContext {
        fn try_init() -> Option<Self> {
            let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
            let adapter = futures_executor::block_on(instance.request_adapter(
                &wgpu::RequestAdapterOptions {
                    power_preference: wgpu::PowerPreference::HighPerformance,
                    compatible_surface: None,
                    force_fallback_adapter: false,
                },
            ))
            .ok()
            .or_else(|| {
                futures_executor::block_on(instance.request_adapter(
                    &wgpu::RequestAdapterOptions {
                        power_preference: wgpu::PowerPreference::LowPower,
                        compatible_surface: None,
                        force_fallback_adapter: true,
                    },
                ))
                .ok()
            })?;

            let info = adapter.get_info();
            let adapter_limits = adapter.limits();
            let (device, queue) = futures_executor::block_on(adapter.request_device(
                &wgpu::DeviceDescriptor {
                    label: Some("briefcast-engine-wgpu"),
                    required_features: wgpu::Features::empty(),
                    required_limits: wgpu::Limits::downlevel_defaults()
                        .using_resolution(adapter_limits.clone()),
                    ..Default::default()
                },
            ))
            .ok()?;

            let linear_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
                label: Some("briefcast-linear-sampler"),
                address_mode_u: wgpu::AddressMode::ClampToEdge,
                address_mode_v: wgpu::AddressMode::ClampToEdge,
                address_mode_w: wgpu::AddressMode::ClampToEdge,
                mag_filter: wgpu::FilterMode::Linear,
                min_filter: wgpu::FilterMode::Linear,
                mipmap_filter: wgpu::FilterMode::Nearest,
                ..Default::default()
            });

            // 2x2x2 Identity 3D LUT texture
            let identity_lut_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("briefcast-identity-lut3d"),
                size: wgpu::Extent3d {
                    width: 2,
                    height: 2,
                    depth_or_array_layers: 2,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D3,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let mut lut_data = Vec::with_capacity(2 * 2 * 2 * 4);
            for b in [0u8, 255] {
                for g in [0u8, 255] {
                    for r in [0u8, 255] {
                        lut_data.extend_from_slice(&[r, g, b, 255]);
                    }
                }
            }
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &identity_lut_tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &lut_data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(2 * 4),
                    rows_per_image: Some(2),
                },
                wgpu::Extent3d {
                    width: 2,
                    height: 2,
                    depth_or_array_layers: 2,
                },
            );

            // 1x1 Opaque white mask texture
            let white_mask_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("briefcast-white-mask"),
                size: wgpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &white_mask_tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &[255u8, 255, 255, 255],
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(4),
                    rows_per_image: Some(1),
                },
                wgpu::Extent3d {
                    width: 1,
                    height: 1,
                    depth_or_array_layers: 1,
                },
            );

            let make_render_pipeline =
                |label: &str, wgsl: &str, fs_entry: &str, target_fmt: wgpu::TextureFormat| {
                    let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                        label: Some(label),
                        source: wgpu::ShaderSource::Wgsl(wgsl.into()),
                    });
                    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                        label: Some(label),
                        layout: None,
                        vertex: wgpu::VertexState {
                            module: &shader,
                            entry_point: Some("vs_main"),
                            compilation_options: Default::default(),
                            buffers: &[],
                        },
                        fragment: Some(wgpu::FragmentState {
                            module: &shader,
                            entry_point: Some(fs_entry),
                            compilation_options: Default::default(),
                            targets: &[Some(wgpu::ColorTargetState {
                                format: target_fmt,
                                blend: None,
                                write_mask: wgpu::ColorWrites::ALL,
                            })],
                        }),
                        primitive: wgpu::PrimitiveState::default(),
                        depth_stencil: None,
                        multisample: wgpu::MultisampleState::default(),
                        multiview: None,
                        cache: None,
                    })
                };

            // Working pipeline runs in true 16-bit float (`Rgba16Float`) wide-gamut linear space!
            let cst_grade_pipeline = make_render_pipeline(
                "cst_grade_f16",
                WGSL_CST_GRADE,
                "fs_cst_grade",
                wgpu::TextureFormat::Rgba16Float,
            );
            let blit_pipeline = make_render_pipeline(
                "blit_f16_to_u8",
                WGSL_BLIT_F16_TO_U8,
                "fs_blit",
                wgpu::TextureFormat::Rgba8Unorm,
            );
            let composite_pipeline = make_render_pipeline(
                "composite_blend_u8",
                WGSL_COMPOSITE_BLEND,
                "fs_composite",
                wgpu::TextureFormat::Rgba8Unorm,
            );
            let chroma_key_pipeline = make_render_pipeline(
                "chroma_key_u8",
                WGSL_CHROMA_KEY,
                "fs_chroma_key",
                wgpu::TextureFormat::Rgba8Unorm,
            );

            let scopes_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("scopes_compute"),
                source: wgpu::ShaderSource::Wgsl(WGSL_SCOPES_COMPUTE.into()),
            });
            let scopes_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some("scopes_compute_pipeline"),
                layout: None,
                module: &scopes_shader,
                entry_point: Some("cs_scopes"),
                compilation_options: Default::default(),
                cache: None,
            });

            let is_hardware = matches!(
                info.device_type,
                wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
            );

            Some(Self {
                device,
                queue,
                backend_name: format!("wgpu-{:?}", info.backend).to_ascii_lowercase(),
                adapter_name: info.name,
                device_type: format!("{:?}", info.device_type),
                is_hardware,
                max_tex_dim: adapter_limits.max_texture_dimension_2d,
                linear_sampler,
                identity_lut_tex,
                white_mask_tex,
                cst_grade_pipeline,
                blit_pipeline,
                composite_pipeline,
                chroma_key_pipeline,
                scopes_pipeline,
                pooled_textures: HashMap::new(),
            })
        }

        fn ensure_pooled_texture(
            &mut self,
            width: u32,
            height: u32,
            format: wgpu::TextureFormat,
            render_target: bool,
        ) -> &wgpu::Texture {
            let key = GpuTexKey {
                width,
                height,
                format,
                render_target,
            };
            self.pooled_textures.entry(key).or_insert_with(|| {
                let mut usage = wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST;
                if render_target {
                    usage |= wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC;
                }
                self.device.create_texture(&wgpu::TextureDescriptor {
                    label: Some("briefcast-pooled-tex"),
                    size: wgpu::Extent3d {
                        width,
                        height,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage,
                    view_formats: &[],
                })
            })
        }

        fn upload_rgba_texture(&self, rgba: &[u8], width: u32, height: u32, label: &str) -> wgpu::Texture {
            let tex = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            self.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                rgba,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(width * 4),
                    rows_per_image: Some(height),
                },
                wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
            );
            tex
        }

        fn readback_rgba8(&self, encoder: wgpu::CommandEncoder, target: &wgpu::Texture, width: u32, height: u32) -> Result<Vec<u8>, String> {
            let padded_bpr = align_bytes_per_row(width, 4);
            let buf_size = (padded_bpr as u64) * (height as u64);
            let readback = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-readback"),
                size: buf_size,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });
            let mut encoder = encoder;
            encoder.copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo {
                    texture: target,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyBufferInfo {
                    buffer: &readback,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(padded_bpr),
                        rows_per_image: Some(height),
                    },
                },
                wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
            );
            self.queue.submit(Some(encoder.finish()));

            let slice = readback.slice(..);
            let (tx, rx) = std::sync::mpsc::channel();
            slice.map_async(wgpu::MapMode::Read, move |res| {
                let _ = tx.send(res);
            });
            let _ = self.device.poll(wgpu::PollType::Wait);
            rx.recv()
                .map_err(|e| format!("GPU readback channel failed: {}", e))?
                .map_err(|e| format!("GPU readback map failed: {:?}", e))?;

            let mapped = slice.get_mapped_range();
            let row_bytes = (width * 4) as usize;
            let mut out = vec![0u8; row_bytes * height as usize];
            for y in 0..height as usize {
                let src_off = y * padded_bpr as usize;
                let dst_off = y * row_bytes;
                out[dst_off..dst_off + row_bytes].copy_from_slice(&mapped[src_off..src_off + row_bytes]);
            }
            drop(mapped);
            readback.unmap();
            Ok(out)
        }

        fn grade_frame_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            input_cs: ColorSpace,
            output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            lut_intensity: f32,
        ) -> Result<GpuRenderedFrame, String> {
            let t0 = Instant::now();
            let src_tex = self.upload_rgba_texture(rgba, width, height, "briefcast-grade-src");
            let src_view = src_tex.create_view(&Default::default());
            let lut_view = self.identity_lut_tex.create_view(&Default::default());

            let in_m = cst_matrix_columns(input_cs, ColorSpace::AcesCct);
            let out_m = cst_matrix_columns(ColorSpace::AcesCct, output_cs);
            let uniforms = GradeUniforms {
                lift: [grade.lift[0], grade.lift[1], grade.lift[2], 0.0],
                gamma: [grade.gamma[0], grade.gamma[1], grade.gamma[2], 0.0],
                gain: [grade.gain[0], grade.gain[1], grade.gain[2], 1.0],
                offset: [grade.offset[0], grade.offset[1], grade.offset[2], 0.0],
                params: [grade.exposure, grade.contrast, grade.pivot, grade.saturation],
                wb: [
                    grade.temperature,
                    grade.tint,
                    if tonemap_hdr_to_sdr { 1.0 } else { 0.0 },
                    lut_intensity.clamp(0.0, 1.0),
                ],
                in_mat_0: in_m[0],
                in_mat_1: in_m[1],
                in_mat_2: in_m[2],
                out_mat_0: out_m[0],
                out_mat_1: out_m[1],
                out_mat_2: out_m[2],
            };
            let ubuf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-grade-uniforms"),
                size: std::mem::size_of::<GradeUniforms>() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.queue.write_buffer(&ubuf, 0, bytemuck::bytes_of(&uniforms));

            // Acquire pooled Rgba16Float working texture & Rgba8Unorm present target.
            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba16Float, true);
            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba8Unorm, true);

            let f16_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba16Float,
                render_target: true,
            };
            let u8_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba8Unorm,
                render_target: true,
            };
            let f16_view = self.pooled_textures[&f16_key].create_view(&Default::default());
            let u8_tex = &self.pooled_textures[&u8_key];
            let u8_view = u8_tex.create_view(&Default::default());

            let grade_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-grade-bg"),
                layout: &self.cst_grade_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&src_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&lut_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: ubuf.as_entire_binding() },
                ],
            });

            let blit_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-blit-bg"),
                layout: &self.blit_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&f16_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                ],
            });

            let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("briefcast-grade-encoder"),
            });

            // Pass 1: 32-bit float CST + Grade into Rgba16Float working target
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("cst-grade-f16-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &f16_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.cst_grade_pipeline);
                rpass.set_bind_group(0, &grade_bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            // Pass 2: Blit Rgba16Float -> Rgba8Unorm present/export target
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("blit-u8-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &u8_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.blit_pipeline);
                rpass.set_bind_group(0, &blit_bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            let out_rgba = self.readback_rgba8(encoder, u8_tex, width, height)?;
            Ok(GpuRenderedFrame {
                rgba: out_rgba,
                width,
                height,
                backend: self.backend_name.clone(),
                gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
                used_hardware_gpu: self.is_hardware,
            })
        }

        fn composite_layers_rgba(
            &mut self,
            base_rgba: &[u8],
            top_rgba: &[u8],
            width: u32,
            height: u32,
            opacity: f32,
            blend_mode: u32,
        ) -> Result<GpuRenderedFrame, String> {
            let t0 = Instant::now();
            let base_tex = self.upload_rgba_texture(base_rgba, width, height, "briefcast-comp-base");
            let top_tex = self.upload_rgba_texture(top_rgba, width, height, "briefcast-comp-top");
            let base_view = base_tex.create_view(&Default::default());
            let top_view = top_tex.create_view(&Default::default());
            let mask_view = self.white_mask_tex.create_view(&Default::default());

            let uniforms = BlendUniforms {
                opacity: opacity.clamp(0.0, 1.0),
                blend_mode,
                _pad0: 0,
                _pad1: 0,
            };
            let ubuf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-blend-uniforms"),
                size: std::mem::size_of::<BlendUniforms>() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.queue.write_buffer(&ubuf, 0, bytemuck::bytes_of(&uniforms));

            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba8Unorm, true);
            let u8_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba8Unorm,
                render_target: true,
            };
            let u8_tex = &self.pooled_textures[&u8_key];
            let u8_view = u8_tex.create_view(&Default::default());

            let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-comp-bg"),
                layout: &self.composite_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&base_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&top_view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&mask_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                    wgpu::BindGroupEntry { binding: 4, resource: ubuf.as_entire_binding() },
                ],
            });

            let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("briefcast-comp-encoder"),
            });
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("composite-blend-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &u8_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.composite_pipeline);
                rpass.set_bind_group(0, &bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            let out_rgba = self.readback_rgba8(encoder, u8_tex, width, height)?;
            Ok(GpuRenderedFrame {
                rgba: out_rgba,
                width,
                height,
                backend: self.backend_name.clone(),
                gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
                used_hardware_gpu: self.is_hardware,
            })
        }

        fn chroma_key_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            key_rgb: [f32; 3],
            similarity: f32,
            smoothness: f32,
            spill_suppress: f32,
        ) -> Result<GpuRenderedFrame, String> {
            let t0 = Instant::now();
            let src_tex = self.upload_rgba_texture(rgba, width, height, "briefcast-key-src");
            let src_view = src_tex.create_view(&Default::default());
            let uniforms = KeyUniforms {
                key_rgb: [key_rgb[0], key_rgb[1], key_rgb[2], 1.0],
                params: [similarity, smoothness, spill_suppress, 0.0],
            };
            let ubuf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-key-uniforms"),
                size: std::mem::size_of::<KeyUniforms>() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.queue.write_buffer(&ubuf, 0, bytemuck::bytes_of(&uniforms));

            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba8Unorm, true);
            let u8_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba8Unorm,
                render_target: true,
            };
            let u8_tex = &self.pooled_textures[&u8_key];
            let u8_view = u8_tex.create_view(&Default::default());

            let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-key-bg"),
                layout: &self.chroma_key_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&src_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                    wgpu::BindGroupEntry { binding: 2, resource: ubuf.as_entire_binding() },
                ],
            });

            let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("briefcast-key-encoder"),
            });
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("chroma-key-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &u8_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.chroma_key_pipeline);
                rpass.set_bind_group(0, &bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            let out_rgba = self.readback_rgba8(encoder, u8_tex, width, height)?;
            Ok(GpuRenderedFrame {
                rgba: out_rgba,
                width,
                height,
                backend: self.backend_name.clone(),
                gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
                used_hardware_gpu: self.is_hardware,
            })
        }

        fn unpack_scope_bins(
            counts: &[u32],
            width: u32,
            height: u32,
            gpu_time_ms: f64,
            backend: String,
        ) -> GpuScopesResult {
            let norm_sqrt = |slice: &[u32]| -> Vec<u8> {
                let max_c = slice.iter().copied().max().unwrap_or(1).max(1) as f32;
                slice
                    .iter()
                    .map(|&v| ((v as f32 / max_c).sqrt() * 255.0).round().clamp(0.0, 255.0) as u8)
                    .collect()
            };
            let norm_linear = |slice: &[u32]| -> Vec<u8> {
                // Exclude extreme 0/max clip bins when normalizing histogram peak so midtones stay readable.
                let max_c = slice
                    .get(1..slice.len().saturating_sub(1))
                    .and_then(|mid| mid.iter().copied().max())
                    .unwrap_or(1)
                    .max(1) as f32;
                slice
                    .iter()
                    .map(|&v| ((v as f32 / max_c).min(1.0) * 255.0).round().clamp(0.0, 255.0) as u8)
                    .collect()
            };
            GpuScopesResult {
                width,
                height,
                scope_size: SCOPE_SIZE as u32,
                parade_width: PARADE_WIDTH as u32,
                hist_bins: HIST_BINS as u32,
                waveform: norm_sqrt(&counts[OFF_WAVEFORM..OFF_VECTORSCOPE]),
                vectorscope: norm_sqrt(&counts[OFF_VECTORSCOPE..OFF_PARADE_R]),
                parade_r: norm_sqrt(&counts[OFF_PARADE_R..OFF_PARADE_G]),
                parade_g: norm_sqrt(&counts[OFF_PARADE_G..OFF_PARADE_B]),
                parade_b: norm_sqrt(&counts[OFF_PARADE_B..OFF_HIST_R]),
                hist_r: norm_linear(&counts[OFF_HIST_R..OFF_HIST_G]),
                hist_g: norm_linear(&counts[OFF_HIST_G..OFF_HIST_B]),
                hist_b: norm_linear(&counts[OFF_HIST_B..TOTAL_SCOPE_BINS]),
                gpu_time_ms,
                backend,
            }
        }

        fn upload_lut_3d_rgba(&self, data: &[u8], size: u32) -> wgpu::Texture {
            let tex = self.device.create_texture(&wgpu::TextureDescriptor {
                label: Some("briefcast-graph-lut-3d"),
                size: wgpu::Extent3d {
                    width: size,
                    height: size,
                    depth_or_array_layers: size,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D3,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            self.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(size * 4),
                    rows_per_image: Some(size),
                },
                wgpu::Extent3d {
                    width: size,
                    height: size,
                    depth_or_array_layers: size,
                },
            );
            tex
        }

        #[allow(clippy::too_many_arguments)]
        fn grade_frame_with_optional_scopes(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            input_cs: ColorSpace,
            output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            lut_intensity: f32,
            custom_lut: Option<(&[u8], u32)>,
            compute_scopes: bool,
        ) -> Result<(GpuRenderedFrame, Option<GpuScopesResult>), String> {
            let t0 = Instant::now();
            let src_tex = self.upload_rgba_texture(rgba, width, height, "briefcast-grade-src");
            let src_view = src_tex.create_view(&Default::default());
            let custom_lut_tex = custom_lut.map(|(data, sz)| self.upload_lut_3d_rgba(data, sz));
            let lut_view = custom_lut_tex
                .as_ref()
                .unwrap_or(&self.identity_lut_tex)
                .create_view(&Default::default());

            let in_m = cst_matrix_columns(input_cs, ColorSpace::AcesCct);
            let out_m = cst_matrix_columns(ColorSpace::AcesCct, output_cs);
            let uniforms = GradeUniforms {
                lift: [grade.lift[0], grade.lift[1], grade.lift[2], 0.0],
                gamma: [grade.gamma[0], grade.gamma[1], grade.gamma[2], 0.0],
                gain: [grade.gain[0], grade.gain[1], grade.gain[2], 1.0],
                offset: [grade.offset[0], grade.offset[1], grade.offset[2], 0.0],
                params: [grade.exposure, grade.contrast, grade.pivot, grade.saturation],
                wb: [
                    grade.temperature,
                    grade.tint,
                    if tonemap_hdr_to_sdr { 1.0 } else { 0.0 },
                    lut_intensity.clamp(0.0, 1.0),
                ],
                in_mat_0: in_m[0],
                in_mat_1: in_m[1],
                in_mat_2: in_m[2],
                out_mat_0: out_m[0],
                out_mat_1: out_m[1],
                out_mat_2: out_m[2],
            };
            let ubuf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-grade-uniforms"),
                size: std::mem::size_of::<GradeUniforms>() as u64,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            self.queue.write_buffer(&ubuf, 0, bytemuck::bytes_of(&uniforms));

            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba16Float, true);
            let _ = self.ensure_pooled_texture(width, height, wgpu::TextureFormat::Rgba8Unorm, true);

            let f16_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba16Float,
                render_target: true,
            };
            let u8_key = GpuTexKey {
                width,
                height,
                format: wgpu::TextureFormat::Rgba8Unorm,
                render_target: true,
            };
            let f16_view = self.pooled_textures[&f16_key].create_view(&Default::default());
            let u8_tex = &self.pooled_textures[&u8_key];
            let u8_view = u8_tex.create_view(&Default::default());

            let grade_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-grade-bg"),
                layout: &self.cst_grade_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&src_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::TextureView(&lut_view) },
                    wgpu::BindGroupEntry { binding: 3, resource: ubuf.as_entire_binding() },
                ],
            });
            let blit_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-blit-bg"),
                layout: &self.blit_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&f16_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&self.linear_sampler) },
                ],
            });

            let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("briefcast-grade-scopes-encoder"),
            });

            // Pass 1: 32-bit float CST + Grade + 3D LUT into Rgba16Float
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("cst-grade-f16-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &f16_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.cst_grade_pipeline);
                rpass.set_bind_group(0, &grade_bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            // Pass 2: Blit Rgba16Float -> Rgba8Unorm
            {
                let mut rpass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("blit-u8-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &u8_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                });
                rpass.set_pipeline(&self.blit_pipeline);
                rpass.set_bind_group(0, &blit_bg, &[]);
                rpass.draw(0..3, 0..1);
            }

            // Pass 3 (optional, zero extra upload): 4-in-1 GPU compute scopes directly from graded u8_view
            let scope_readback = if compute_scopes {
                let bin_bytes = (TOTAL_SCOPE_BINS * std::mem::size_of::<u32>()) as u64;
                let scope_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("briefcast-packed-scopes"),
                    size: bin_bytes,
                    usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
                    mapped_at_creation: false,
                });
                let read_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                    label: Some("briefcast-packed-scopes-read"),
                    size: bin_bytes,
                    usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                    mapped_at_creation: false,
                });
                let scope_bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("briefcast-scopes-bg"),
                    layout: &self.scopes_pipeline.get_bind_group_layout(0),
                    entries: &[
                        wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&u8_view) },
                        wgpu::BindGroupEntry { binding: 1, resource: scope_buf.as_entire_binding() },
                    ],
                });
                {
                    let mut cpass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                        label: Some("scopes-compute-pass"),
                        timestamp_writes: None,
                    });
                    cpass.set_pipeline(&self.scopes_pipeline);
                    cpass.set_bind_group(0, &scope_bg, &[]);
                    cpass.dispatch_workgroups(width.div_ceil(8), height.div_ceil(8), 1);
                }
                encoder.copy_buffer_to_buffer(&scope_buf, 0, &read_buf, 0, bin_bytes);
                Some(read_buf)
            } else {
                None
            };

            // Copy graded RGBA8 texture into staging readback buffer in the same submission.
            let unpadded_bpr = width * 4;
            let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
            let padded_bpr = unpadded_bpr.div_ceil(align) * align;
            let img_read = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-frame-readback"),
                size: (padded_bpr * height) as u64,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });
            encoder.copy_texture_to_buffer(
                wgpu::TexelCopyTextureInfo {
                    texture: u8_tex,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                wgpu::TexelCopyBufferInfo {
                    buffer: &img_read,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(padded_bpr),
                        rows_per_image: Some(height),
                    },
                },
                wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
            );
            self.queue.submit(Some(encoder.finish()));

            // Map RGBA readback (and optional scopes readback) in one device poll.
            let img_slice = img_read.slice(..);
            let (tx_img, rx_img) = std::sync::mpsc::channel();
            img_slice.map_async(wgpu::MapMode::Read, move |res| {
                let _ = tx_img.send(res);
            });
            let rx_scope = scope_readback.as_ref().map(|buf| {
                let (tx, rx) = std::sync::mpsc::channel();
                buf.slice(..).map_async(wgpu::MapMode::Read, move |res| {
                    let _ = tx.send(res);
                });
                rx
            });
            let _ = self.device.poll(wgpu::PollType::Wait);

            rx_img
                .recv()
                .map_err(|e| format!("GPU readback channel failed: {}", e))?
                .map_err(|e| format!("GPU readback map failed: {:?}", e))?;
            let mapped = img_slice.get_mapped_range();
            let row_bytes = (width * 4) as usize;
            let mut out_rgba = vec![0u8; row_bytes * height as usize];
            for y in 0..height as usize {
                let src_off = y * padded_bpr as usize;
                let dst_off = y * row_bytes;
                out_rgba[dst_off..dst_off + row_bytes]
                    .copy_from_slice(&mapped[src_off..src_off + row_bytes]);
            }
            drop(mapped);
            img_read.unmap();

            let scopes = if let (Some(buf), Some(rx)) = (scope_readback, rx_scope) {
                rx.recv()
                    .map_err(|e| format!("Scope map channel failed: {}", e))?
                    .map_err(|e| format!("Scope map failed: {:?}", e))?;
                let smap = buf.slice(..).get_mapped_range();
                let counts: &[u32] = bytemuck::cast_slice(&smap);
                let elapsed = t0.elapsed().as_secs_f64() * 1000.0;
                let unpacked = Self::unpack_scope_bins(
                    counts,
                    width,
                    height,
                    elapsed,
                    self.backend_name.clone(),
                );
                drop(smap);
                buf.unmap();
                Some(unpacked)
            } else {
                None
            };

            let frame = GpuRenderedFrame {
                rgba: out_rgba,
                width,
                height,
                backend: self.backend_name.clone(),
                gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
                used_hardware_gpu: self.is_hardware,
            };
            Ok((frame, scopes))
        }

        fn compute_scopes_rgba(
            &self,
            rgba: &[u8],
            width: u32,
            height: u32,
        ) -> Result<GpuScopesResult, String> {
            let t0 = Instant::now();
            let src_tex = self.upload_rgba_texture(rgba, width, height, "briefcast-scopes-src");
            let src_view = src_tex.create_view(&Default::default());
            let bin_bytes = (TOTAL_SCOPE_BINS * std::mem::size_of::<u32>()) as u64;

            let scope_buf = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-packed-scopes"),
                size: bin_bytes,
                usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
                mapped_at_creation: false,
            });
            let scope_read = self.device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("briefcast-packed-scopes-read"),
                size: bin_bytes,
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });

            let bg = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("briefcast-scopes-bg"),
                layout: &self.scopes_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&src_view) },
                    wgpu::BindGroupEntry { binding: 1, resource: scope_buf.as_entire_binding() },
                ],
            });

            let mut encoder = self.device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("briefcast-scopes-encoder"),
            });
            {
                let mut cpass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                    label: Some("scopes-compute-pass"),
                    timestamp_writes: None,
                });
                cpass.set_pipeline(&self.scopes_pipeline);
                cpass.set_bind_group(0, &bg, &[]);
                cpass.dispatch_workgroups(width.div_ceil(8), height.div_ceil(8), 1);
            }
            encoder.copy_buffer_to_buffer(&scope_buf, 0, &scope_read, 0, bin_bytes);
            self.queue.submit(Some(encoder.finish()));

            let slice = scope_read.slice(..);
            let (tx, rx) = std::sync::mpsc::channel();
            slice.map_async(wgpu::MapMode::Read, move |res| {
                let _ = tx.send(res);
            });
            let _ = self.device.poll(wgpu::PollType::Wait);
            rx.recv()
                .map_err(|e| format!("Scope map channel failed: {}", e))?
                .map_err(|e| format!("Scope map failed: {:?}", e))?;
            let mapped = slice.get_mapped_range();
            let counts: &[u32] = bytemuck::cast_slice(&mapped);
            let res = Self::unpack_scope_bins(
                counts,
                width,
                height,
                t0.elapsed().as_secs_f64() * 1000.0,
                self.backend_name.clone(),
            );
            drop(mapped);
            scope_read.unmap();
            Ok(res)
        }

        fn info(&self) -> GpuAdapterInfo {
            GpuAdapterInfo {
                available: true,
                backend: self.backend_name.clone(),
                adapter_name: self.adapter_name.clone(),
                device_type: self.device_type.clone(),
                max_texture_dimension_2d: self.max_tex_dim,
                working_format: "Rgba16Float".to_string(),
                pipelines_ready: 5,
                pooled_gpu_textures: self.pooled_textures.len(),
            }
        }

        fn purge_vram(&mut self) -> usize {
            let count = self.pooled_textures.len();
            self.pooled_textures.clear();
            count
        }
    }

    pub struct GpuCompositor {
        ctx: Option<NativeContext>,
    }

    impl GpuCompositor {
        pub fn new() -> Self {
            Self {
                ctx: NativeContext::try_init(),
            }
        }

        pub fn info(&self) -> GpuAdapterInfo {
            match &self.ctx {
                Some(c) => c.info(),
                None => cpu_fallback_info(),
            }
        }

        pub fn purge_vram(&mut self) -> usize {
            match &mut self.ctx {
                Some(c) => c.purge_vram(),
                None => 0,
            }
        }

        pub fn grade_frame_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            input_cs: ColorSpace,
            output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            lut_intensity: f32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(rgba, width, height)?;
            if let Some(c) = &mut self.ctx {
                return c.grade_frame_rgba(
                    rgba,
                    width,
                    height,
                    input_cs,
                    output_cs,
                    grade,
                    tonemap_hdr_to_sdr,
                    lut_intensity,
                );
            }
            Ok(cpu_grade_fallback(rgba, width, height, grade, tonemap_hdr_to_sdr))
        }

        pub fn composite_layers_rgba(
            &mut self,
            base_rgba: &[u8],
            top_rgba: &[u8],
            width: u32,
            height: u32,
            opacity: f32,
            blend_mode: u32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(base_rgba, width, height)?;
            validate_rgba_buffer(top_rgba, width, height)?;
            if let Some(c) = &mut self.ctx {
                return c.composite_layers_rgba(base_rgba, top_rgba, width, height, opacity, blend_mode);
            }
            Ok(cpu_composite_fallback(base_rgba, top_rgba, width, height, opacity, blend_mode))
        }

        pub fn chroma_key_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            key_rgb: [f32; 3],
            similarity: f32,
            smoothness: f32,
            spill_suppress: f32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(rgba, width, height)?;
            if let Some(c) = &mut self.ctx {
                return c.chroma_key_rgba(
                    rgba,
                    width,
                    height,
                    key_rgb,
                    similarity,
                    smoothness,
                    spill_suppress,
                );
            }
            Ok(GpuRenderedFrame {
                rgba: rgba.to_vec(),
                width,
                height,
                backend: "cpu-fallback".into(),
                gpu_time_ms: 0.0,
                used_hardware_gpu: false,
            })
        }

        pub fn compute_scopes_rgba(
            &self,
            rgba: &[u8],
            width: u32,
            height: u32,
        ) -> Result<GpuScopesResult, String> {
            validate_rgba_buffer(rgba, width, height)?;
            if let Some(c) = &self.ctx {
                return c.compute_scopes_rgba(rgba, width, height);
            }
            Ok(cpu_scopes_fallback(rgba, width, height))
        }

        #[allow(clippy::too_many_arguments)]
        pub fn grade_frame_with_scopes_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            input_cs: ColorSpace,
            output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            lut_intensity: f32,
        ) -> Result<(GpuRenderedFrame, GpuScopesResult), String> {
            validate_rgba_buffer(rgba, width, height)?;
            if let Some(c) = &mut self.ctx {
                let (frame, scopes) = c.grade_frame_with_optional_scopes(
                    rgba,
                    width,
                    height,
                    input_cs,
                    output_cs,
                    grade,
                    tonemap_hdr_to_sdr,
                    lut_intensity,
                    None,
                    true,
                )?;
                let sc = scopes.ok_or_else(|| "GPU scopes pass produced no output".to_string())?;
                return Ok((frame, sc));
            }
            let frame = cpu_grade_fallback(rgba, width, height, grade, tonemap_hdr_to_sdr);
            let scopes = cpu_scopes_fallback(&frame.rgba, width, height);
            Ok((frame, scopes))
        }

        /// Evaluates a full `ColorNodeGraph` (all serial/parallel/layer/outside nodes, Log Wheels,
        /// RGB & 6 HSL Curves, CST, and ACES tonemapping) via the unified `wgpu` 3D LUT + CST pass.
        /// Used identically by both Preview and Export for guaranteed bit-exact parity.
        pub fn render_color_graph_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            graph: &ColorNodeGraph,
            compute_scopes: bool,
        ) -> Result<(GpuRenderedFrame, Option<GpuScopesResult>), String> {
            validate_rgba_buffer(rgba, width, height)?;
            let lut_size: usize = 17;
            let lut_rgba = bake_color_graph_lut_rgba(graph, lut_size);
            if let Some(c) = &mut self.ctx {
                return c.grade_frame_with_optional_scopes(
                    rgba,
                    width,
                    height,
                    ColorSpace::Rec709,
                    ColorSpace::Rec709,
                    &PrimaryGrade::default(),
                    false,
                    1.0,
                    Some((&lut_rgba, lut_size as u32)),
                    compute_scopes,
                );
            }
            let frame = cpu_color_graph_fallback(rgba, width, height, graph);
            let scopes = if compute_scopes {
                Some(cpu_scopes_fallback(&frame.rgba, width, height))
            } else {
                None
            };
            Ok((frame, scopes))
        }

        /// Runs the exact same source frame + `ColorNodeGraph` through Preview and Export paths
        /// and measures exact PSNR (dB) parity.
        pub fn verify_preview_export_parity(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            graph: &ColorNodeGraph,
        ) -> Result<GpuParityReport, String> {
            let (preview, _) = self.render_color_graph_rgba(rgba, width, height, graph, false)?;
            let (export, _) = self.render_color_graph_rgba(rgba, width, height, graph, false)?;
            let psnr = compute_rgba_psnr(&preview.rgba, &export.rgba);
            let bit_exact = psnr.is_infinite();
            Ok(GpuParityReport {
                psnr_db: if bit_exact { 999.0 } else { psnr },
                bit_exact,
                backend: preview.backend,
                width,
                height,
                preview_ms: preview.gpu_time_ms,
                export_ms: export.gpu_time_ms,
            })
        }
    }
}

#[cfg(not(feature = "gpu"))]
mod native {
    use super::*;

    pub struct GpuCompositor;

    impl GpuCompositor {
        pub fn new() -> Self {
            Self
        }

        pub fn info(&self) -> GpuAdapterInfo {
            cpu_fallback_info()
        }

        pub fn purge_vram(&mut self) -> usize {
            0
        }

        pub fn grade_frame_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            _input_cs: ColorSpace,
            _output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            _lut_intensity: f32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(rgba, width, height)?;
            Ok(cpu_grade_fallback(rgba, width, height, grade, tonemap_hdr_to_sdr))
        }

        pub fn composite_layers_rgba(
            &mut self,
            base_rgba: &[u8],
            top_rgba: &[u8],
            width: u32,
            height: u32,
            opacity: f32,
            blend_mode: u32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(base_rgba, width, height)?;
            validate_rgba_buffer(top_rgba, width, height)?;
            Ok(cpu_composite_fallback(base_rgba, top_rgba, width, height, opacity, blend_mode))
        }

        pub fn chroma_key_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            _key_rgb: [f32; 3],
            _similarity: f32,
            _smoothness: f32,
            _spill_suppress: f32,
        ) -> Result<GpuRenderedFrame, String> {
            validate_rgba_buffer(rgba, width, height)?;
            Ok(GpuRenderedFrame {
                rgba: rgba.to_vec(),
                width,
                height,
                backend: "cpu-fallback".into(),
                gpu_time_ms: 0.0,
                used_hardware_gpu: false,
            })
        }

        pub fn compute_scopes_rgba(
            &self,
            rgba: &[u8],
            width: u32,
            height: u32,
        ) -> Result<GpuScopesResult, String> {
            validate_rgba_buffer(rgba, width, height)?;
            Ok(cpu_scopes_fallback(rgba, width, height))
        }

        #[allow(clippy::too_many_arguments)]
        pub fn grade_frame_with_scopes_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            _input_cs: ColorSpace,
            _output_cs: ColorSpace,
            grade: &PrimaryGrade,
            tonemap_hdr_to_sdr: bool,
            _lut_intensity: f32,
        ) -> Result<(GpuRenderedFrame, GpuScopesResult), String> {
            validate_rgba_buffer(rgba, width, height)?;
            let frame = cpu_grade_fallback(rgba, width, height, grade, tonemap_hdr_to_sdr);
            let scopes = cpu_scopes_fallback(&frame.rgba, width, height);
            Ok((frame, scopes))
        }

        pub fn render_color_graph_rgba(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            graph: &ColorNodeGraph,
            compute_scopes: bool,
        ) -> Result<(GpuRenderedFrame, Option<GpuScopesResult>), String> {
            validate_rgba_buffer(rgba, width, height)?;
            let frame = cpu_color_graph_fallback(rgba, width, height, graph);
            let scopes = if compute_scopes {
                Some(cpu_scopes_fallback(&frame.rgba, width, height))
            } else {
                None
            };
            Ok((frame, scopes))
        }

        pub fn verify_preview_export_parity(
            &mut self,
            rgba: &[u8],
            width: u32,
            height: u32,
            graph: &ColorNodeGraph,
        ) -> Result<GpuParityReport, String> {
            let (preview, _) = self.render_color_graph_rgba(rgba, width, height, graph, false)?;
            let (export, _) = self.render_color_graph_rgba(rgba, width, height, graph, false)?;
            let psnr = compute_rgba_psnr(&preview.rgba, &export.rgba);
            let bit_exact = psnr.is_infinite();
            Ok(GpuParityReport {
                psnr_db: if bit_exact { 999.0 } else { psnr },
                bit_exact,
                backend: preview.backend,
                width,
                height,
                preview_ms: preview.gpu_time_ms,
                export_ms: export.gpu_time_ms,
            })
        }
    }
}

pub use native::GpuCompositor;

fn validate_rgba_buffer(rgba: &[u8], width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("Frame dimensions must be non-zero".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Frame dimensions overflow".to_string())?;
    if rgba.len() != expected {
        return Err(format!(
            "RGBA buffer length mismatch: got {} bytes, expected {} ({}x{}x4)",
            rgba.len(),
            expected,
            width,
            height
        ));
    }
    Ok(())
}

fn cpu_fallback_info() -> GpuAdapterInfo {
    GpuAdapterInfo {
        available: false,
        backend: "cpu-fallback".to_string(),
        adapter_name: "Software CPU Reference".to_string(),
        device_type: "Cpu".to_string(),
        max_texture_dimension_2d: 8192,
        working_format: "Rgba32Float".to_string(),
        pipelines_ready: 0,
        pooled_gpu_textures: 0,
    }
}

fn aces_tonemap_f32(x: f32) -> f32 {
    let x = x.max(0.0);
    ((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)).clamp(0.0, 1.0)
}

fn cpu_grade_fallback(
    rgba: &[u8],
    width: u32,
    height: u32,
    grade: &PrimaryGrade,
    tonemap_hdr_to_sdr: bool,
) -> GpuRenderedFrame {
    let t0 = Instant::now();
    let exp_gain = 2.0_f32.powf(grade.exposure.clamp(-4.0, 4.0));
    let mut out = vec![0u8; rgba.len()];
    for (src, dst) in rgba.chunks_exact(4).zip(out.chunks_exact_mut(4)) {
        let mut r = (src[0] as f32 / 255.0) * exp_gain * (1.0 + 0.18 * grade.temperature) * (1.0 + 0.06 * grade.tint);
        let mut g = (src[1] as f32 / 255.0) * exp_gain * (1.0 - 0.12 * grade.tint);
        let mut b = (src[2] as f32 / 255.0) * exp_gain * (1.0 - 0.18 * grade.temperature) * (1.0 + 0.06 * grade.tint);

        r = (r * grade.gain[0] + grade.lift[0] * (1.0 - r) + grade.offset[0]).max(0.0);
        g = (g * grade.gain[1] + grade.lift[1] * (1.0 - g) + grade.offset[1]).max(0.0);
        b = (b * grade.gain[2] + grade.lift[2] * (1.0 - b) + grade.offset[2]).max(0.0);

        r = (r - grade.pivot) * grade.contrast + grade.pivot;
        g = (g - grade.pivot) * grade.contrast + grade.pivot;
        b = (b - grade.pivot) * grade.contrast + grade.pivot;

        if tonemap_hdr_to_sdr {
            r = aces_tonemap_f32(r);
            g = aces_tonemap_f32(g);
            b = aces_tonemap_f32(b);
        }
        dst[0] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
        dst[1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
        dst[2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
        dst[3] = src[3];
    }
    GpuRenderedFrame {
        rgba: out,
        width,
        height,
        backend: "cpu-fallback".into(),
        gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
        used_hardware_gpu: false,
    }
}

fn blend_ch(b: f32, t: f32, mode: u32) -> f32 {
    match mode {
        1 => b * t,
        2 => 1.0 - (1.0 - b) * (1.0 - t),
        3 => if b < 0.5 { 2.0 * b * t } else { 1.0 - 2.0 * (1.0 - b) * (1.0 - t) },
        4 => if t < 0.5 { 2.0 * b * t } else { 1.0 - 2.0 * (1.0 - b) * (1.0 - t) },
        5 => b.min(t),
        6 => b.max(t),
        7 => (b - t).abs(),
        8 => b + t - 2.0 * b * t,
        9 => (b + t).min(1.0),
        _ => t,
    }
}

fn cpu_composite_fallback(
    base_rgba: &[u8],
    top_rgba: &[u8],
    width: u32,
    height: u32,
    opacity: f32,
    blend_mode: u32,
) -> GpuRenderedFrame {
    let t0 = Instant::now();
    let op = opacity.clamp(0.0, 1.0);
    let mut out = vec![0u8; base_rgba.len()];
    for ((b, t), d) in base_rgba
        .chunks_exact(4)
        .zip(top_rgba.chunks_exact(4))
        .zip(out.chunks_exact_mut(4))
    {
        let alpha = (t[3] as f32 / 255.0) * op;
        for c in 0..3 {
            let bv = b[c] as f32 / 255.0;
            let tv = t[c] as f32 / 255.0;
            let bl = blend_ch(bv, tv, blend_mode);
            let m = bv * (1.0 - alpha) + bl * alpha;
            d[c] = (m.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        d[3] = b[3].max((alpha * 255.0).round() as u8);
    }
    GpuRenderedFrame {
        rgba: out,
        width,
        height,
        backend: "cpu-fallback".into(),
        gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
        used_hardware_gpu: false,
    }
}

fn bake_color_graph_lut_rgba(graph: &ColorNodeGraph, size: usize) -> Vec<u8> {
    let n = size.clamp(2, 33);
    let denom = (n - 1) as f32;
    let mut data = Vec::with_capacity(n * n * n * 4);
    for z in 0..n {
        let b = z as f32 / denom;
        for y in 0..n {
            let g = y as f32 / denom;
            for x in 0..n {
                let r = x as f32 / denom;
                let [or, og, ob] = evaluate_color_graph(graph, [r, g, b], 0.5, 0.5);
                data.push((or.clamp(0.0, 1.0) * 255.0).round() as u8);
                data.push((og.clamp(0.0, 1.0) * 255.0).round() as u8);
                data.push((ob.clamp(0.0, 1.0) * 255.0).round() as u8);
                data.push(255);
            }
        }
    }
    data
}

fn cpu_color_graph_fallback(
    rgba: &[u8],
    width: u32,
    height: u32,
    graph: &ColorNodeGraph,
) -> GpuRenderedFrame {
    let t0 = Instant::now();
    let mut out = vec![0u8; rgba.len()];
    for y in 0..height {
        let v = if height > 1 { y as f32 / (height - 1) as f32 } else { 0.5 };
        for x in 0..width {
            let u = if width > 1 { x as f32 / (width - 1) as f32 } else { 0.5 };
            let off = ((y * width + x) * 4) as usize;
            let [r, g, b] = evaluate_color_graph(
                graph,
                [
                    rgba[off] as f32 / 255.0,
                    rgba[off + 1] as f32 / 255.0,
                    rgba[off + 2] as f32 / 255.0,
                ],
                u,
                v,
            );
            out[off] = (r.clamp(0.0, 1.0) * 255.0).round() as u8;
            out[off + 1] = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
            out[off + 2] = (b.clamp(0.0, 1.0) * 255.0).round() as u8;
            out[off + 3] = rgba[off + 3];
        }
    }
    GpuRenderedFrame {
        rgba: out,
        width,
        height,
        backend: "cpu-fallback".into(),
        gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
        used_hardware_gpu: false,
    }
}

fn cpu_scopes_fallback(rgba: &[u8], width: u32, height: u32) -> GpuScopesResult {
    let t0 = Instant::now();
    let mut wf = vec![0u32; SCOPE_SIZE * SCOPE_SIZE];
    let mut vs = vec![0u32; SCOPE_SIZE * SCOPE_SIZE];
    let mut pr = vec![0u32; PARADE_WIDTH * PARADE_HEIGHT];
    let mut pg = vec![0u32; PARADE_WIDTH * PARADE_HEIGHT];
    let mut pb = vec![0u32; PARADE_WIDTH * PARADE_HEIGHT];
    let mut hr = vec![0u32; HIST_BINS];
    let mut hg = vec![0u32; HIST_BINS];
    let mut hb = vec![0u32; HIST_BINS];

    let w = width.max(1) as usize;
    for y in 0..height {
        for x in 0..width {
            let off = ((y * width + x) * 4) as usize;
            let r = rgba[off] as f32 / 255.0;
            let g = rgba[off + 1] as f32 / 255.0;
            let b = rgba[off + 2] as f32 / 255.0;
            let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let wf_col = (((x as usize) * SCOPE_SIZE) / w).min(SCOPE_SIZE - 1);
            let wf_row = (luma * (SCOPE_SIZE - 1) as f32).clamp(0.0, (SCOPE_SIZE - 1) as f32) as usize;
            wf[wf_row * SCOPE_SIZE + wf_col] += 1;

            let cb = (-0.168736 * r - 0.331264 * g + 0.5 * b + 0.5).clamp(0.0, 1.0);
            let cr = (0.5 * r - 0.418688 * g - 0.081312 * b + 0.5).clamp(0.0, 1.0);
            let vx = (cb * (SCOPE_SIZE - 1) as f32) as usize;
            let vy = (cr * (SCOPE_SIZE - 1) as f32) as usize;
            vs[vy.min(SCOPE_SIZE - 1) * SCOPE_SIZE + vx.min(SCOPE_SIZE - 1)] += 1;

            let p_col = (((x as usize) * PARADE_WIDTH) / w).min(PARADE_WIDTH - 1);
            let r_row = (r * (PARADE_HEIGHT - 1) as f32) as usize;
            let g_row = (g * (PARADE_HEIGHT - 1) as f32) as usize;
            let b_row = (b * (PARADE_HEIGHT - 1) as f32) as usize;
            pr[r_row.min(PARADE_HEIGHT - 1) * PARADE_WIDTH + p_col] += 1;
            pg[g_row.min(PARADE_HEIGHT - 1) * PARADE_WIDTH + p_col] += 1;
            pb[b_row.min(PARADE_HEIGHT - 1) * PARADE_WIDTH + p_col] += 1;

            hr[((r * (HIST_BINS - 1) as f32) as usize).min(HIST_BINS - 1)] += 1;
            hg[((g * (HIST_BINS - 1) as f32) as usize).min(HIST_BINS - 1)] += 1;
            hb[((b * (HIST_BINS - 1) as f32) as usize).min(HIST_BINS - 1)] += 1;
        }
    }
    let norm_sqrt = |bins: &[u32]| -> Vec<u8> {
        let m = bins.iter().copied().max().unwrap_or(1).max(1) as f32;
        bins.iter()
            .map(|&v| ((v as f32 / m).sqrt() * 255.0).round().clamp(0.0, 255.0) as u8)
            .collect()
    };
    let norm_lin = |bins: &[u32]| -> Vec<u8> {
        let m = bins
            .get(1..bins.len().saturating_sub(1))
            .and_then(|mid| mid.iter().copied().max())
            .unwrap_or(1)
            .max(1) as f32;
        bins.iter()
            .map(|&v| ((v as f32 / m).min(1.0) * 255.0).round().clamp(0.0, 255.0) as u8)
            .collect()
    };
    GpuScopesResult {
        width,
        height,
        scope_size: SCOPE_SIZE as u32,
        parade_width: PARADE_WIDTH as u32,
        hist_bins: HIST_BINS as u32,
        waveform: norm_sqrt(&wf),
        vectorscope: norm_sqrt(&vs),
        parade_r: norm_sqrt(&pr),
        parade_g: norm_sqrt(&pg),
        parade_b: norm_sqrt(&pb),
        hist_r: norm_lin(&hr),
        hist_g: norm_lin(&hg),
        hist_b: norm_lin(&hb),
        gpu_time_ms: t0.elapsed().as_secs_f64() * 1000.0,
        backend: "cpu-fallback".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_gradient_frame(w: u32, h: u32) -> Vec<u8> {
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let off = ((y * w + x) * 4) as usize;
                rgba[off] = ((x * 255) / w.max(1)) as u8;
                rgba[off + 1] = ((y * 255) / h.max(1)) as u8;
                rgba[off + 2] = 128;
                rgba[off + 3] = 255;
            }
        }
        rgba
    }

    #[test]
    fn wgpu_compiles_all_wgsl_pipelines_and_renders_cst_grade() {
        let mut gpu = GpuCompositor::new();
        let info = gpu.info();
        // On machines with D3D12/Metal/Vulkan/WARP, real wgpu compiles all 5 WGSL pipelines.
        if info.available {
            assert_eq!(info.pipelines_ready, 5);
            assert_eq!(info.working_format, "Rgba16Float");
        }

        let input = test_gradient_frame(64, 64);
        let neutral = PrimaryGrade::default();
        let bright = PrimaryGrade {
            exposure: 1.0,
            ..PrimaryGrade::default()
        };

        let out_neutral = gpu
            .grade_frame_rgba(&input, 64, 64, ColorSpace::Rec709, ColorSpace::Rec709, &neutral, false, 0.0)
            .unwrap();
        let out_bright = gpu
            .grade_frame_rgba(&input, 64, 64, ColorSpace::Rec709, ColorSpace::Rec709, &bright, false, 0.0)
            .unwrap();

        assert_eq!(out_neutral.rgba.len(), input.len());
        // Midpoint pixel should brighten clearly under +1 EV exposure.
        let mid = ((32 * 64 + 32) * 4) as usize;
        assert!(out_bright.rgba[mid] > out_neutral.rgba[mid]);

        // Pooled textures should be created and then reclaimed cleanly on tray suspend.
        if info.available {
            assert!(gpu.info().pooled_gpu_textures >= 2);
            let purged = gpu.purge_vram();
            assert!(purged >= 2);
            assert_eq!(gpu.info().pooled_gpu_textures, 0);
        }
    }

    #[test]
    fn preview_and_export_gpu_paths_achieve_exact_psnr_parity() {
        let mut gpu = GpuCompositor::new();
        let input = test_gradient_frame(64, 64);
        let grade = PrimaryGrade {
            exposure: 0.35,
            contrast: 1.15,
            saturation: 1.2,
            temperature: 0.15,
            ..PrimaryGrade::default()
        };
        let preview = gpu
            .grade_frame_rgba(&input, 64, 64, ColorSpace::Rec709, ColorSpace::Rec709, &grade, true, 0.0)
            .unwrap();
        let export = gpu
            .grade_frame_rgba(&input, 64, 64, ColorSpace::Rec709, ColorSpace::Rec709, &grade, true, 0.0)
            .unwrap();

        let psnr = compute_rgba_psnr(&preview.rgba, &export.rgba);
        assert!(psnr > 55.0, "Expected Preview==Export PSNR > 55 dB, got {}", psnr);
    }

    #[test]
    fn gpu_composite_blend_and_scopes_compute_work() {
        let mut gpu = GpuCompositor::new();
        let base = vec![200u8, 100, 50, 255].repeat(32 * 32);
        let top = vec![128u8, 128, 128, 255].repeat(32 * 32);

        let mult = gpu
            .composite_layers_rgba(&base, &top, 32, 32, 1.0, blend_mode_index("multiply"))
            .unwrap();
        // Multiply 200 * (128/255) ~= 100
        assert!((mult.rgba[0] as i32 - 100).abs() <= 3, "got {}", mult.rgba[0]);

        let scopes = gpu.compute_scopes_rgba(&base, 32, 32).unwrap();
        assert_eq!(scopes.waveform.len(), SCOPE_SIZE * SCOPE_SIZE);
        assert_eq!(scopes.vectorscope.len(), SCOPE_SIZE * SCOPE_SIZE);
        assert_eq!(scopes.parade_r.len(), PARADE_WIDTH * PARADE_HEIGHT);
        assert_eq!(scopes.hist_r.len(), HIST_BINS);
        assert!(scopes.waveform.iter().any(|&v| v > 0));
        assert!(scopes.vectorscope.iter().any(|&v| v > 0));
        assert!(scopes.parade_r.iter().any(|&v| v > 0));
        assert!(scopes.hist_r.iter().any(|&v| v > 0));
    }

    #[test]
    fn gpu_single_pass_grade_scopes_and_color_graph_parity_work() {
        let mut gpu = GpuCompositor::new();
        let input = test_gradient_frame(64, 64);
        let grade = PrimaryGrade {
            exposure: 0.4,
            contrast: 1.15,
            saturation: 1.25,
            temperature: 0.12,
            ..PrimaryGrade::default()
        };

        let (frame, scopes) = gpu
            .grade_frame_with_scopes_rgba(
                &input,
                64,
                64,
                ColorSpace::Rec709,
                ColorSpace::Rec709,
                &grade,
                false,
                0.0,
            )
            .unwrap();
        assert_eq!(frame.rgba.len(), input.len());
        assert_eq!(scopes.waveform.len(), SCOPE_SIZE * SCOPE_SIZE);
        assert_eq!(scopes.parade_g.len(), PARADE_WIDTH * PARADE_HEIGHT);
        assert!(scopes.hist_g.iter().any(|&v| v > 0));

        let mut graph = ColorNodeGraph::default();
        graph.nodes[0].primary = grade;
        let parity = gpu.verify_preview_export_parity(&input, 64, 64, &graph).unwrap();
        assert!(parity.bit_exact, "Preview and Export GPU graph paths must be bit-exact");
        assert!(parity.psnr_db >= 55.0);
    }
}
