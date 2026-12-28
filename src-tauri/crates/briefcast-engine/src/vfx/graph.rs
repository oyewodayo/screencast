//! Stage 4 Fusion-style VFX Node Compositor DAG, Animated Bezier Rotoscoping,
//! Delta Keyer, Planar Pin, Magic Mask, and 3D Scene node definitions + topological compiler.

use crate::time::RationalTime;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BezierVertex {
    pub x: f32,
    pub y: f32,
    pub in_dx: f32,
    pub in_dy: f32,
    pub out_dx: f32,
    pub out_dy: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotoKeyframe {
    pub time: RationalTime,
    pub vertices: Vec<BezierVertex>,
}

/// Animated closed Bezier rotoscope spline with shutter-angle motion blur.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RotoSpline {
    pub closed: bool,
    pub feather_px: f32,
    pub invert: bool,
    pub shutter_angle_deg: f32, // e.g. 180.0 for natural cinematic motion blur
    pub keyframes: Vec<RotoKeyframe>,
}

impl RotoSpline {
    /// Evaluates interpolated Bezier vertices at timestamp `t`.
    pub fn evaluate_at(&self, t: RationalTime) -> Vec<BezierVertex> {
        if self.keyframes.is_empty() {
            return Vec::new();
        }
        if t <= self.keyframes[0].time || self.keyframes.len() == 1 {
            return self.keyframes[0].vertices.clone();
        }
        let last = self.keyframes.len() - 1;
        if t >= self.keyframes[last].time {
            return self.keyframes[last].vertices.clone();
        }
        for i in 0..last {
            let a = &self.keyframes[i];
            let b = &self.keyframes[i + 1];
            if t >= a.time && t <= b.time {
                let span = (b.time.ticks() - a.time.ticks()).max(1) as f64;
                let k = ((t.ticks() - a.time.ticks()) as f64 / span).clamp(0.0, 1.0) as f32;
                let count = a.vertices.len().min(b.vertices.len());
                let mut out = Vec::with_capacity(count);
                for v in 0..count {
                    let va = a.vertices[v];
                    let vb = b.vertices[v];
                    out.push(BezierVertex {
                        x: va.x + (vb.x - va.x) * k,
                        y: va.y + (vb.y - va.y) * k,
                        in_dx: va.in_dx + (vb.in_dx - va.in_dx) * k,
                        in_dy: va.in_dy + (vb.in_dy - va.in_dy) * k,
                        out_dx: va.out_dx + (vb.out_dx - va.out_dx) * k,
                        out_dy: va.out_dy + (vb.out_dy - va.out_dy) * k,
                    });
                }
                return out;
            }
        }
        self.keyframes[0].vertices.clone()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum VfxNodeOp {
    MediaIn {
        source_path: String,
    },
    MediaOut,
    Merge {
        blend_mode: String,
        opacity: f32,
    },
    Transform {
        tx: f32,
        ty: f32,
        scale_x: f32,
        scale_y: f32,
        rotation_deg: f32,
        motion_blur: bool,
    },
    Blur {
        radius_px: f32,
    },
    Glow {
        threshold: f32,
        radius_px: f32,
        intensity: f32,
    },
    Displace {
        strength_x: f32,
        strength_y: f32,
    },
    DeltaKeyer {
        key_rgb: [f32; 3],
        tolerance: f32,
        softness: f32,
        spill_suppress: f32,
        erode_px: f32,
    },
    RotoBezier {
        spline: RotoSpline,
    },
    PlanarPin {
        /// 4 destination corners in normalized 0..1 frame space: TL, TR, BR, BL.
        corners: [[f32; 2]; 4],
    },
    MagicMask {
        prompt_id: String,
        feather_px: f32,
        invert: bool,
    },
    Scene3D {
        camera_fov_deg: f32,
        camera_pos: [f32; 3],
        text_3d: Option<String>,
        particles_enabled: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxNode {
    pub id: String,
    pub label: String,
    pub x: f32,
    pub y: f32,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub op: VfxNodeOp,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxEdge {
    pub from_node: String,
    pub to_node: String,
    /// Input port name: "background" | "foreground" | "mask" | "input".
    pub to_port: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VfxNodeGraph {
    pub id: String,
    pub name: String,
    pub nodes: Vec<VfxNode>,
    pub edges: Vec<VfxEdge>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledVfxPlan {
    pub execution_order: Vec<String>,
    pub output_node_id: String,
    pub active_node_count: usize,
}

/// Validates that `graph` is an acyclic DAG reachable from `MediaOut` and returns
/// deterministic topological execution order (upstream sources -> downstream `MediaOut`).
pub fn compile_vfx_graph(graph: &VfxNodeGraph) -> Result<CompiledVfxPlan, String> {
    let by_id: HashMap<&str, &VfxNode> = graph.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let out_node = graph
        .nodes
        .iter()
        .find(|n| matches!(n.op, VfxNodeOp::MediaOut))
        .ok_or_else(|| "VFX graph requires a MediaOut node".to_string())?;

    let mut incoming: HashMap<&str, Vec<&str>> = HashMap::new();
    for edge in &graph.edges {
        if !by_id.contains_key(edge.from_node.as_str()) || !by_id.contains_key(edge.to_node.as_str()) {
            return Err(format!(
                "Edge references unknown node: {} -> {}",
                edge.from_node, edge.to_node
            ));
        }
        incoming
            .entry(edge.to_node.as_str())
            .or_default()
            .push(edge.from_node.as_str());
    }

    let mut state: HashMap<&str, u8> = HashMap::new(); // 1=visiting, 2=done
    let mut order = Vec::new();

    fn visit<'a>(
        id: &'a str,
        incoming: &HashMap<&'a str, Vec<&'a str>>,
        state: &mut HashMap<&'a str, u8>,
        order: &mut Vec<String>,
    ) -> Result<(), String> {
        match state.get(id).copied() {
            Some(2) => return Ok(()),
            Some(1) => return Err(format!("Cycle detected in VFX node graph at '{}'", id)),
            _ => {}
        }
        state.insert(id, 1);
        if let Some(deps) = incoming.get(id) {
            for &dep in deps {
                visit(dep, incoming, state, order)?;
            }
        }
        state.insert(id, 2);
        order.push(id.to_string());
        Ok(())
    }

    visit(out_node.id.as_str(), &incoming, &mut state, &mut order)?;
    let unique: HashSet<&str> = order.iter().map(String::as_str).collect();
    let active_node_count = unique
        .iter()
        .filter(|id| by_id.get(*id).is_some_and(|n| n.enabled))
        .count();

    Ok(CompiledVfxPlan {
        execution_order: order,
        output_node_id: out_node.id.clone(),
        active_node_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compiles_fusion_dag_and_rejects_cycles() {
        let mut graph = VfxNodeGraph {
            id: "vfx_1".into(),
            name: "Screen Replace".into(),
            nodes: vec![
                VfxNode {
                    id: "in_bg".into(),
                    label: "MediaIn1".into(),
                    x: 40.0,
                    y: 60.0,
                    enabled: true,
                    op: VfxNodeOp::MediaIn { source_path: "/bg.mp4".into() },
                },
                VfxNode {
                    id: "keyer".into(),
                    label: "DeltaKeyer".into(),
                    x: 180.0,
                    y: 60.0,
                    enabled: true,
                    op: VfxNodeOp::DeltaKeyer {
                        key_rgb: [0.0, 0.8, 0.1],
                        tolerance: 0.25,
                        softness: 0.1,
                        spill_suppress: 0.8,
                        erode_px: 1.0,
                    },
                },
                VfxNode {
                    id: "out".into(),
                    label: "MediaOut".into(),
                    x: 340.0,
                    y: 60.0,
                    enabled: true,
                    op: VfxNodeOp::MediaOut,
                },
            ],
            edges: vec![
                VfxEdge { from_node: "in_bg".into(), to_node: "keyer".into(), to_port: "input".into() },
                VfxEdge { from_node: "keyer".into(), to_node: "out".into(), to_port: "input".into() },
            ],
        };

        let plan = compile_vfx_graph(&graph).unwrap();
        assert_eq!(plan.execution_order, vec!["in_bg", "keyer", "out"]);
        assert_eq!(plan.active_node_count, 3);

        // Add cycle: out -> in_bg
        graph.edges.push(VfxEdge {
            from_node: "out".into(),
            to_node: "in_bg".into(),
            to_port: "input".into(),
        });
        assert!(compile_vfx_graph(&graph).is_err());
    }

    #[test]
    fn animated_roto_spline_interpolates_vertices() {
        let spline = RotoSpline {
            closed: true,
            feather_px: 4.0,
            invert: false,
            shutter_angle_deg: 180.0,
            keyframes: vec![
                RotoKeyframe {
                    time: RationalTime::from_seconds(0.0),
                    vertices: vec![BezierVertex { x: 0.1, y: 0.2, in_dx: 0.0, in_dy: 0.0, out_dx: 0.05, out_dy: 0.0 }],
                },
                RotoKeyframe {
                    time: RationalTime::from_seconds(2.0),
                    vertices: vec![BezierVertex { x: 0.5, y: 0.6, in_dx: 0.0, in_dy: 0.0, out_dx: 0.05, out_dy: 0.0 }],
                },
            ],
        };
        let mid = spline.evaluate_at(RationalTime::from_seconds(1.0));
        assert!((mid[0].x - 0.3).abs() < 1e-5);
        assert!((mid[0].y - 0.4).abs() < 1e-5);
    }
}
