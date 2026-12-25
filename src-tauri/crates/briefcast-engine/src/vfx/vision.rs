//! Stage 4 Briefcast Vision Engine:
//! - Temporal AI Magic Mask prompt & matte propagation planner (ONNX Runtime ready)
//! - Human / Body-Part 17-Keypoint Skeleton Tracks & Motion-Aware Effect Anchors
//! - Local Semantic Footage Search Index (transcript + OCR + detected objects + embeddings)

use crate::time::RationalTime;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskStrokeKind {
    Positive,
    Negative,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MagicMaskStroke {
    pub kind: MaskStrokeKind,
    pub keyframe_ticks: i64,
    /// Normalized `(x, y)` stroke points in `0..1` frame coordinates.
    pub points: Vec<[f32; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MagicMaskRequest {
    pub clip_id: String,
    pub source_path: String,
    pub start_ticks: i64,
    pub end_ticks: i64,
    pub strokes: Vec<MagicMaskStroke>,
    pub refine_hair_edges: bool,
    pub temporal_smoothing: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MagicMaskPlan {
    pub clip_id: String,
    pub anchor_ticks: i64,
    pub positive_points: usize,
    pub negative_points: usize,
    pub propagation_directions: Vec<String>,
    pub recommended_model: String,
}

pub fn build_magic_mask_plan(req: &MagicMaskRequest) -> Result<MagicMaskPlan, String> {
    if req.strokes.is_empty() {
        return Err("Draw at least one positive stroke to run Magic Mask".to_string());
    }
    let pos: usize = req
        .strokes
        .iter()
        .filter(|s| s.kind == MaskStrokeKind::Positive)
        .map(|s| s.points.len())
        .sum();
    if pos == 0 {
        return Err("Magic Mask requires at least one positive foreground stroke".to_string());
    }
    let neg: usize = req
        .strokes
        .iter()
        .filter(|s| s.kind == MaskStrokeKind::Negative)
        .map(|s| s.points.len())
        .sum();
    let anchor = req.strokes[0].keyframe_ticks.clamp(req.start_ticks, req.end_ticks);
    let mut dirs = Vec::new();
    if anchor > req.start_ticks {
        dirs.push("backward".to_string());
    }
    if anchor < req.end_ticks {
        dirs.push("forward".to_string());
    }
    Ok(MagicMaskPlan {
        clip_id: req.clip_id.clone(),
        anchor_ticks: anchor,
        positive_points: pos,
        negative_points: neg,
        propagation_directions: dirs,
        recommended_model: if req.refine_hair_edges {
            "sam2-hiera-tiny + rvm-matting-fp16 (ONNX DirectML)".to_string()
        } else {
            "sam2-hiera-tiny (ONNX DirectML)".to_string()
        },
    })
}

/// COCO-17 body part anchor names for human & body-part tracking + motion-aware FX.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BodyPart {
    Nose,
    LeftEye,
    RightEye,
    LeftShoulder,
    RightShoulder,
    LeftElbow,
    RightElbow,
    LeftWrist,
    RightWrist,
    LeftHip,
    RightHip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyPoseSample {
    pub time: RationalTime,
    pub keypoints: HashMap<BodyPart, [f32; 3]>, // [x, y, confidence]
}

/// Computes velocity magnitude at `index` for motion-aware FX (e.g. dynamic glow / speed-lines / blur).
pub fn body_part_velocity(samples: &[BodyPoseSample], part: BodyPart, index: usize) -> f32 {
    if index == 0 || index >= samples.len() {
        return 0.0;
    }
    let (Some(prev), Some(curr)) = (
        samples[index - 1].keypoints.get(&part),
        samples[index].keypoints.get(&part),
    ) else {
        return 0.0;
    };
    let dt = (samples[index].time.to_seconds() - samples[index - 1].time.to_seconds()).max(1e-4) as f32;
    let dx = curr[0] - prev[0];
    let dy = curr[1] - prev[1];
    (dx * dx + dy * dy).sqrt() / dt
}

/// One searchable moment in a project's footage (combining transcript, OCR, objects, tags, and optional embedding).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FootageMoment {
    pub id: String,
    pub source_path: String,
    pub start_ticks: i64,
    pub end_ticks: i64,
    pub transcript: String,
    #[serde(default)]
    pub ocr_text: String,
    #[serde(default)]
    pub objects: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embedding: Option<Vec<f32>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FootageSearchHit {
    pub moment: FootageMoment,
    pub score: f32,
    pub matched_terms: Vec<String>,
}

/// Hybrid lexical + vector semantic search index over local project footage.
#[derive(Debug, Default)]
pub struct FootageSemanticIndex {
    moments: Vec<FootageMoment>,
}

impl FootageSemanticIndex {
    pub fn upsert_many(&mut self, items: Vec<FootageMoment>) -> usize {
        for item in items {
            if let Some(existing) = self.moments.iter_mut().find(|m| m.id == item.id) {
                *existing = item;
            } else {
                self.moments.push(item);
            }
        }
        self.moments.len()
    }

    pub fn search(
        &self,
        query: &str,
        query_embedding: Option<&[f32]>,
        limit: usize,
    ) -> Vec<FootageSearchHit> {
        let terms: Vec<String> = query
            .to_ascii_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| s.len() >= 2)
            .map(str::to_string)
            .collect();

        let mut hits = Vec::new();
        for m in &self.moments {
            let haystack_transcript = m.transcript.to_ascii_lowercase();
            let haystack_ocr = m.ocr_text.to_ascii_lowercase();
            let haystack_objs = m.objects.join(" ").to_ascii_lowercase();
            let haystack_tags = m.tags.join(" ").to_ascii_lowercase();

            let mut lex_score = 0.0_f32;
            let mut matched_terms = Vec::new();
            for t in &terms {
                let mut hit = false;
                if haystack_objs.contains(t) || haystack_tags.contains(t) {
                    lex_score += 2.0;
                    hit = true;
                }
                if haystack_ocr.contains(t) {
                    lex_score += 1.5;
                    hit = true;
                }
                if haystack_transcript.contains(t) {
                    lex_score += 1.0;
                    hit = true;
                }
                if hit {
                    matched_terms.push(t.clone());
                }
            }

            let vec_score = match (query_embedding, m.embedding.as_deref()) {
                (Some(q), Some(v)) if q.len() == v.len() && !q.is_empty() => cosine_similarity(q, v).max(0.0) * 5.0,
                _ => 0.0,
            };

            let total = lex_score + vec_score;
            if total > 0.0 {
                hits.push(FootageSearchHit {
                    moment: m.clone(),
                    score: total,
                    matched_terms,
                });
            }
        }
        hits.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
        hits.truncate(limit.max(1));
        hits
    }

    pub fn len(&self) -> usize {
        self.moments.len()
    }
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0_f32;
    let mut na = 0.0_f32;
    let mut nb = 0.0_f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = (na.sqrt() * nb.sqrt()).max(1e-9);
    dot / denom
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semantic_footage_index_ranks_hybrid_lexical_and_vector_hits() {
        let mut idx = FootageSemanticIndex::default();
        idx.upsert_many(vec![
            FootageMoment {
                id: "m1".into(),
                source_path: "/demo.mp4".into(),
                start_ticks: 0,
                end_ticks: 1000,
                transcript: "Here we open the settings menu".into(),
                ocr_text: "Settings > Audio".into(),
                objects: vec!["laptop".into()],
                tags: vec!["ui".into()],
                embedding: Some(vec![0.1, 0.9, 0.0]),
            },
            FootageMoment {
                id: "m2".into(),
                source_path: "/demo.mp4".into(),
                start_ticks: 2000,
                end_ticks: 3000,
                transcript: "Look at the revenue chart spike".into(),
                ocr_text: "Q4 Revenue +42%".into(),
                objects: vec!["person".into(), "chart".into()],
                tags: vec!["finance".into()],
                embedding: Some(vec![0.95, 0.05, 0.0]),
            },
        ]);

        let hits = idx.search("person chart revenue", Some(&[1.0, 0.0, 0.0]), 5);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].moment.id, "m2");
        assert!(hits[0].score > hits[1].score);
    }

    #[test]
    fn magic_mask_plan_requires_positive_stroke_and_sets_bidirectional_propagation() {
        let plan = build_magic_mask_plan(&MagicMaskRequest {
            clip_id: "c1".into(),
            source_path: "/a.mp4".into(),
            start_ticks: 0,
            end_ticks: 1000,
            strokes: vec![MagicMaskStroke {
                kind: MaskStrokeKind::Positive,
                keyframe_ticks: 500,
                points: vec![[0.5, 0.5], [0.52, 0.52]],
            }],
            refine_hair_edges: true,
            temporal_smoothing: 0.7,
        })
        .unwrap();
        assert_eq!(plan.propagation_directions, vec!["backward", "forward"]);
        assert_eq!(plan.positive_points, 2);
    }
}
