//! Unified RenderGraph DAG compiler.
//!
//! Compiles a `Timeline` at a rational timestamp into an immutable, topologically sorted
//! GPU render pass DAG shared identically by Preview (`Viewport`) and Export (HW Encoder),
//! with deterministic FNV-1a hashing for `SmartRenderCache` and `smart_render.rs` fast-path
//! eligibility detection.

use crate::media::PlaybackResolution;
use crate::schema::{
    ColorManagementSettings, ColorSpace, ItemPayload, RetimeMode, Timeline, TrackRole,
};
use crate::time::RationalTime;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum RenderPassKind {
    DecodeUpload {
        item_id: String,
        source_path: String,
        source_ticks: i64,
        use_proxy: bool,
    },
    OpticalFlowRetime {
        item_id: String,
        source_path: String,
        prev_frame_ticks: i64,
        next_frame_ticks: i64,
        alpha: f32,
    },
    ColorTransformIn {
        from: ColorSpace,
        to: ColorSpace,
    },
    ClipGradeAndFx {
        item_id: String,
        has_grade: bool,
        has_fx: bool,
        has_chroma_key: bool,
        has_mask: bool,
    },
    CompositeLayer {
        track_id: String,
        item_id: String,
        opacity: f64,
        blend_mode: String,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        rotation_deg: f64,
    },
    AdjustmentLayer {
        item_id: String,
        placement: String,
    },
    OverlayRaster {
        item_id: String,
        kind: String,
    },
    OutputColorTransform {
        from: ColorSpace,
        to: ColorSpace,
        tonemap_hdr_to_sdr: bool,
    },
    GpuScopesCompute {
        waveform: bool,
        parade: bool,
        vectorscope: bool,
    },
    Present {
        target: RenderTargetKind,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenderTargetKind {
    ViewportSurface,
    HardwareEncoder,
    RenderCacheFile,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPassNode {
    pub id: u32,
    pub inputs: Vec<u32>,
    pub pass: RenderPassKind,
}

/// Complete, topologically sorted GPU execution graph for one frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderGraph {
    pub timeline_id: String,
    pub timeline_ticks: i64,
    pub output_width: u32,
    pub output_height: u32,
    pub working_format: String,
    pub nodes: Vec<RenderPassNode>,
    /// Deterministic 64-bit hex hash of the graph for `SmartRenderCache` keying.
    pub graph_hash: String,
    /// True when this frame is a single unmodified V1 clip eligible for `smart_render.rs` GOP copy.
    pub smart_copy_eligible: bool,
}

/// Compiles the unified `RenderGraph` DAG for `timeline` at `at_ticks`.
pub fn compile_render_graph(
    timeline: &Timeline,
    color_mgmt: &ColorManagementSettings,
    at_ticks: i64,
    resolution: PlaybackResolution,
    target: RenderTargetKind,
    enable_scopes: bool,
) -> RenderGraph {
    let fps = timeline.frame_rate;
    let at = RationalTime::from_ticks(at_ticks).quantize_to_frame(fps);
    let (out_w, out_h) = resolution.scale_dims(timeline.resolution.0, timeline.resolution.1);
    let use_proxy = target == RenderTargetKind::ViewportSurface && resolution != PlaybackResolution::Full;

    let mut nodes: Vec<RenderPassNode> = Vec::new();
    let mut next_id: u32 = 1;
    let mut push_node = |inputs: Vec<u32>, pass: RenderPassKind| -> u32 {
        let id = next_id;
        next_id += 1;
        nodes.push(RenderPassNode { id, inputs, pass });
        id
    };

    let mut composited_head: Option<u32> = None;
    let mut active_media_count: usize = 0;
    let mut has_any_fx_or_overlay = false;

    for track in &timeline.video_tracks {
        if track.hidden {
            continue;
        }
        for item in &track.items {
            if !item.timeline_range.contains(at) {
                continue;
            }
            let local = at - item.timeline_range.start;
            let rate = item.speed.constant.clamp(0.05, 64.0);
            let exact_src_ticks = item.source_in.ticks() + (local.ticks() as f64 * rate).round() as i64;

            match &item.payload {
                ItemPayload::MediaVideo {
                    source_path,
                    flip_horizontal,
                    properties,
                    ..
                } => {
                    active_media_count += 1;
                    let tpf = fps.ticks_per_frame().max(1);
                    let src_node = if item.speed.retime_mode == RetimeMode::OpticalFlow && (rate - 1.0).abs() > 1e-3 {
                        has_any_fx_or_overlay = true;
                        let prev_f = (exact_src_ticks / tpf) * tpf;
                        let next_f = prev_f + tpf;
                        let alpha = ((exact_src_ticks - prev_f) as f32 / tpf as f32).clamp(0.0, 1.0);
                        push_node(
                            vec![],
                            RenderPassKind::OpticalFlowRetime {
                                item_id: item.id.clone(),
                                source_path: source_path.clone(),
                                prev_frame_ticks: prev_f,
                                next_frame_ticks: next_f,
                                alpha,
                            },
                        )
                    } else {
                        push_node(
                            vec![],
                            RenderPassKind::DecodeUpload {
                                item_id: item.id.clone(),
                                source_path: source_path.clone(),
                                source_ticks: exact_src_ticks,
                                use_proxy,
                            },
                        )
                    };

                    let cst_in = push_node(
                        vec![src_node],
                        RenderPassKind::ColorTransformIn {
                            from: ColorSpace::Rec709,
                            to: color_mgmt.working_space,
                        },
                    );

                    let has_grade = properties.as_ref().is_some_and(|p| p.get("grade").is_some() || p.get("colorFilter").is_some());
                    let has_fx = properties.as_ref().is_some_and(|p| p.get("fx").is_some() || p.get("videoPolish").is_some());
                    let has_chroma_key = properties.as_ref().is_some_and(|p| p.get("chromaKey").is_some());
                    let has_mask = properties.as_ref().is_some_and(|p| p.get("mask").is_some());
                    if has_grade || has_fx || has_chroma_key || has_mask || *flip_horizontal || (rate - 1.0).abs() > 1e-3 || item.transition_in.is_some() || track.role != TrackRole::Media {
                        has_any_fx_or_overlay = true;
                    }

                    let graded = if has_grade || has_fx || has_chroma_key || has_mask {
                        push_node(
                            vec![cst_in],
                            RenderPassKind::ClipGradeAndFx {
                                item_id: item.id.clone(),
                                has_grade,
                                has_fx,
                                has_chroma_key,
                                has_mask,
                            },
                        )
                    } else {
                        cst_in
                    };

                    let mut comp_inputs = Vec::with_capacity(2);
                    if let Some(prev) = composited_head {
                        comp_inputs.push(prev);
                    }
                    comp_inputs.push(graded);
                    composited_head = Some(push_node(
                        comp_inputs,
                        RenderPassKind::CompositeLayer {
                            track_id: track.id.clone(),
                            item_id: item.id.clone(),
                            opacity: item.transform.opacity,
                            blend_mode: item
                                .transform
                                .blend_mode
                                .clone()
                                .unwrap_or_else(|| "normal".to_string()),
                            x: item.transform.x,
                            y: item.transform.y,
                            width: item.transform.width,
                            height: item.transform.height,
                            rotation_deg: item.transform.rotation_deg,
                        },
                    ));
                }
                ItemPayload::Adjustment { placement, .. } => {
                    has_any_fx_or_overlay = true;
                    let inputs = composited_head.into_iter().collect();
                    composited_head = Some(push_node(
                        inputs,
                        RenderPassKind::AdjustmentLayer {
                            item_id: item.id.clone(),
                            placement: placement.clone(),
                        },
                    ));
                }
                ItemPayload::TitleText { .. }
                | ItemPayload::GraphicImage { .. }
                | ItemPayload::BlurRegion { .. }
                | ItemPayload::StageScene { .. } => {
                    has_any_fx_or_overlay = true;
                    let kind = match &item.payload {
                        ItemPayload::TitleText { .. } => "title",
                        ItemPayload::GraphicImage { .. } => "graphic",
                        ItemPayload::BlurRegion { .. } => "blur",
                        ItemPayload::StageScene { .. } => "scene",
                        _ => "overlay",
                    };
                    let raster = push_node(
                        vec![],
                        RenderPassKind::OverlayRaster {
                            item_id: item.id.clone(),
                            kind: kind.to_string(),
                        },
                    );
                    let mut inputs = Vec::with_capacity(2);
                    if let Some(prev) = composited_head {
                        inputs.push(prev);
                    }
                    inputs.push(raster);
                    composited_head = Some(push_node(
                        inputs,
                        RenderPassKind::CompositeLayer {
                            track_id: track.id.clone(),
                            item_id: item.id.clone(),
                            opacity: item.transform.opacity,
                            blend_mode: item
                                .transform
                                .blend_mode
                                .clone()
                                .unwrap_or_else(|| "normal".to_string()),
                            x: item.transform.x,
                            y: item.transform.y,
                            width: item.transform.width,
                            height: item.transform.height,
                            rotation_deg: item.transform.rotation_deg,
                        },
                    ));
                }
                ItemPayload::CompoundTimeline { .. }
                | ItemPayload::MulticamAngle { .. }
                | ItemPayload::MediaAudio { .. } => {}
            }
        }
    }

    let odt_inputs = composited_head.into_iter().collect();
    let odt = push_node(
        odt_inputs,
        RenderPassKind::OutputColorTransform {
            from: color_mgmt.working_space,
            to: color_mgmt.output_space,
            tonemap_hdr_to_sdr: matches!(
                color_mgmt.output_space,
                ColorSpace::Rec709 | ColorSpace::DisplayP3
            ),
        },
    );

    if enable_scopes {
        let _ = push_node(
            vec![odt],
            RenderPassKind::GpuScopesCompute {
                waveform: true,
                parade: true,
                vectorscope: true,
            },
        );
    }

    let _ = push_node(vec![odt], RenderPassKind::Present { target });

    let graph_hash = fnv1a_hash_nodes(&timeline.id, out_w, out_h, &nodes);
    let smart_copy_eligible = active_media_count == 1 && !has_any_fx_or_overlay;

    RenderGraph {
        timeline_id: timeline.id.clone(),
        timeline_ticks: at.ticks(),
        output_width: out_w,
        output_height: out_h,
        working_format: "Rgba16Float".to_string(),
        nodes,
        graph_hash,
        smart_copy_eligible,
    }
}

fn fnv1a_hash_nodes(timeline_id: &str, w: u32, h: u32, nodes: &[RenderPassNode]) -> String {
    let mut h_val: u64 = 0xcbf29ce484222325;
    let mix = |acc: &mut u64, bytes: &[u8]| {
        for &b in bytes {
            *acc ^= b as u64;
            *acc = acc.wrapping_mul(0x100000001b3);
        }
    };
    mix(&mut h_val, timeline_id.as_bytes());
    mix(&mut h_val, &w.to_le_bytes());
    mix(&mut h_val, &h.to_le_bytes());
    if let Ok(json) = serde_json::to_vec(nodes) {
        mix(&mut h_val, &json);
    }
    format!("{:016x}", h_val)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{SpeedCurve, TrackItem, Transform2D};
    use crate::time::{FrameRate, TimeRange};

    #[test]
    fn compiles_unified_dag_and_detects_smart_copy_eligibility() {
        let mut tl = Timeline::new("Main", FrameRate::FPS_30, (3840, 2160));
        tl.video_tracks[0].items.push(TrackItem {
            id: "c1".into(),
            timeline_range: TimeRange::new(RationalTime::ZERO, RationalTime::from_seconds(5.0)),
            source_in: RationalTime::ZERO,
            speed: SpeedCurve::default(),
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::MediaVideo {
                source_path: "/media/4k.mp4".into(),
                asset_id: None,
                source_duration: None,
                muted: false,
                volume: 1.0,
                flip_horizontal: false,
                properties: None,
            },
        });

        let cm = ColorManagementSettings::default();
        let g1 = compile_render_graph(
            &tl,
            &cm,
            RationalTime::from_seconds(1.0).ticks(),
            PlaybackResolution::Half,
            RenderTargetKind::ViewportSurface,
            true,
        );
        assert_eq!(g1.output_width, 1920);
        assert_eq!(g1.output_height, 1080);
        assert!(g1.smart_copy_eligible);
        assert!(g1.nodes.iter().any(|n| matches!(n.pass, RenderPassKind::GpuScopesCompute { .. })));

        // Switching clip to OpticalFlow at 0.5x adds an OpticalFlowRetime pass and disables smart copy.
        tl.video_tracks[0].items[0].speed = SpeedCurve {
            constant: 0.5,
            ramp_json: None,
            retime_mode: RetimeMode::OpticalFlow,
        };
        let g2 = compile_render_graph(
            &tl,
            &cm,
            RationalTime::from_seconds(1.0).ticks(),
            PlaybackResolution::Full,
            RenderTargetKind::HardwareEncoder,
            false,
        );
        assert!(!g2.smart_copy_eligible);
        assert_ne!(g1.graph_hash, g2.graph_hash);
        assert!(g2.nodes.iter().any(|n| matches!(n.pass, RenderPassKind::OpticalFlowRetime { .. })));
    }
}
