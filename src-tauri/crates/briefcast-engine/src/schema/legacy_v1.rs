//! Lossless migration between Briefcast v1 `.edits.json` (`VideoEditState`) and `ProjectV2`.
//!
//! Ensures every existing recording sidecar and `.briefvideo` project upgrades cleanly into
//! symmetric `V1..Vn` / `A1..An` tracks with rational timestamps, and can be projected back
//! to `LegacyVideoEditState` while the frontend/export pipelines migrate incrementally.

use super::*;
use crate::time::{FrameRate, RationalTime, TimeRange};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// Exact Rust mirror of `VideoEditState` in `src/utils/videoEditTypes.ts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyVideoEditState {
    pub duration: f64,
    #[serde(default)]
    pub clips: Vec<LegacyClip>,
    #[serde(default)]
    pub text_overlays: Vec<Value>,
    #[serde(default)]
    pub image_overlays: Vec<Value>,
    #[serde(default)]
    pub blur_overlays: Vec<Value>,
    #[serde(default)]
    pub audio_overlays: Vec<Value>,
    #[serde(default)]
    pub pip_overlays: Vec<Value>,
    #[serde(default)]
    pub adjustment_layers: Vec<Value>,
    #[serde(default)]
    pub chapters: Vec<LegacyChapter>,
    #[serde(default)]
    pub video_audio_muted: bool,
    #[serde(default = "default_one_f64")]
    pub video_audio_volume: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_audio_fx: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_video_tracks: Option<Vec<u32>>,
    #[serde(default)]
    pub captions: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen_style: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pointer_style: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keystroke_style: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenes: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge_transitions: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_sounds: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshots: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_assets: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markers: Option<Vec<LegacyMarker>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_tracks: Option<Vec<Value>>,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyClip {
    pub id: String,
    pub source_path: String,
    pub start: f64,
    pub end: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub speed_ramp: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_in: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyframes: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    /// Preserves all remaining clip fields (colorFilter, grade, stabilize, reversedFrom,
    /// kenBurns, cutSound, crop, noiseReduction, audioCleanup, fx, videoPolish, pitchSemitones, sceneId).
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyChapter {
    pub id: String,
    pub source_path: String,
    pub source_time: f64,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyMarker {
    pub id: String,
    pub time: f64,
    pub label: String,
    pub color: String,
}

fn volume_linear_to_db(v: f64) -> f32 {
    if v <= 1e-6 {
        -96.0
    } else {
        (20.0 * v.log10()) as f32
    }
}

fn volume_db_to_linear(db: f32) -> f64 {
    if db <= -90.0 {
        0.0
    } else {
        10.0_f64.powf(db as f64 / 20.0)
    }
}

fn json_f64(v: &Value, key: &str, default: f64) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(default)
}

fn json_str(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn parse_transition(val: &Value) -> Option<TransitionSpec> {
    let t = val.get("type")?.as_str()?.to_string();
    let duration = RationalTime::from_seconds(val.get("duration")?.as_f64()?);
    let look_json = val.get("look").cloned();
    Some(TransitionSpec {
        transition_type: t,
        duration,
        look_json,
    })
}

fn serialize_transition(spec: &TransitionSpec) -> Value {
    let mut map = Map::new();
    map.insert("type".to_string(), Value::String(spec.transition_type.clone()));
    map.insert("duration".to_string(), json!(spec.duration.to_seconds()));
    if let Some(look) = &spec.look_json {
        map.insert("look".to_string(), look.clone());
    }
    Value::Object(map)
}

fn classify_kind(path: &str) -> AssetKind {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "heic" | "heif" | "svg" | "tif" | "tiff"
    ) {
        AssetKind::Image
    } else if matches!(ext.as_str(), "mp3" | "wav" | "m4a" | "aac" | "ogg" | "flac" | "opus") {
        AssetKind::Audio
    } else {
        AssetKind::Video
    }
}

fn register_asset(assets: &mut BTreeMap<String, MediaAsset>, path: &str, name: Option<&str>, derived_from: Option<String>, added_at: Option<String>) -> String {
    let norm = path.replace('\\', "/").to_ascii_lowercase();
    if let Some((id, _)) = assets
        .iter()
        .find(|(_, a)| a.path.replace('\\', "/").to_ascii_lowercase() == norm)
    {
        return id.clone();
    }
    let id = format!("asset_{}", assets.len() + 1);
    let file_name = name
        .map(str::to_string)
        .unwrap_or_else(|| path.rsplit(['/', '\\']).next().unwrap_or(path).to_string());
    assets.insert(
        id.clone(),
        MediaAsset {
            id: id.clone(),
            path: path.to_string(),
            name: file_name,
            kind: classify_kind(path),
            duration: None,
            frame_rate: None,
            resolution: None,
            proxy_path: None,
            color_space: None,
            derived_from,
            added_at: added_at.unwrap_or_else(now_timestamp),
        },
    );
    id
}

/// Losslessly migrate a v1 `LegacyVideoEditState` (`.edits.json`) into canonical `ProjectV2`.
pub fn migrate_v1_to_v2(
    v1: &LegacyVideoEditState,
    project_name: impl Into<String>,
    frame_rate: FrameRate,
    resolution: (u32, u32),
) -> ProjectV2 {
    let mut project = ProjectV2::new(project_name, frame_rate, resolution);
    if !v1.updated_at.is_empty() {
        project.updated_at = v1.updated_at.clone();
    }

    // 1. Register explicitly staged projectAssets first.
    if let Some(pa_list) = &v1.project_assets {
        for pa in pa_list {
            let path = json_str(pa, "path");
            if path.is_empty() {
                continue;
            }
            let id = json_str(pa, "id");
            let name = json_str(pa, "name");
            let kind = match pa.get("kind").and_then(Value::as_str) {
                Some("image") => AssetKind::Image,
                Some("audio") => AssetKind::Audio,
                _ => classify_kind(&path),
            };
            let asset_id = if id.is_empty() {
                format!("asset_{}", project.assets.len() + 1)
            } else {
                id
            };
            project.assets.insert(
                asset_id.clone(),
                MediaAsset {
                    id: asset_id,
                    path,
                    name,
                    kind,
                    duration: None,
                    frame_rate: None,
                    resolution: None,
                    proxy_path: None,
                    color_space: None,
                    derived_from: pa.get("derivedFrom").and_then(Value::as_str).map(str::to_string),
                    added_at: json_str(pa, "addedAt"),
                },
            );
        }
    }

    let mut video_tracks: Vec<Track> = Vec::new();
    let mut audio_tracks: Vec<Track> = Vec::new();

    // 2. V1 primary video track from `clips[]`.
    let mut v1_track = Track::new("v1", "V1", TrackKind::Video, TrackRole::Media);
    let mut cursor = RationalTime::ZERO;
    for clip in &v1.clips {
        let asset_id = register_asset(&mut project.assets, &clip.source_path, None, None, None);
        let speed = clip.speed.unwrap_or(1.0).clamp(0.05, 64.0);
        let source_span_sec = (clip.end - clip.start).max(0.0);
        let out_dur = RationalTime::from_seconds(source_span_sec / speed);
        let props = if clip.extra.is_empty() {
            None
        } else {
            Some(Value::Object(clip.extra.clone()))
        };
        v1_track.items.push(TrackItem {
            id: clip.id.clone(),
            timeline_range: TimeRange::new(cursor, out_dur),
            source_in: RationalTime::from_seconds(clip.start),
            speed: SpeedCurve {
                constant: speed,
                ramp_json: clip.speed_ramp.clone(),
                retime_mode: RetimeMode::Nearest,
            },
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: clip.group_id.clone(),
            group_name: clip.group_name.clone(),
            transition_in: clip.transition_in.as_ref().and_then(parse_transition),
            transition_out: None,
            keyframes_json: clip.keyframes.clone(),
            payload: ItemPayload::MediaVideo {
                source_path: clip.source_path.clone(),
                asset_id: Some(asset_id),
                source_duration: None,
                muted: clip.muted.unwrap_or(false),
                volume: 1.0,
                flip_horizontal: clip.flip_horizontal.unwrap_or(false),
                properties: props,
            },
        });
        cursor += out_dur;
    }
    video_tracks.push(v1_track);

    // 3. V2..Vn tracks from `pipOverlays[]`.
    let hidden_tracks = v1.hidden_video_tracks.clone().unwrap_or_default();
    let mut pip_by_track: BTreeMap<u32, Vec<&Value>> = BTreeMap::new();
    for pip in &v1.pip_overlays {
        let t_idx = pip
            .get("track")
            .and_then(Value::as_u64)
            .unwrap_or(1)
            .max(1) as u32;
        pip_by_track.entry(t_idx).or_default().push(pip);
    }
    for (t_idx, pips) in pip_by_track {
        let mut track = Track::new(
            format!("v{}", t_idx + 1),
            format!("V{}", t_idx + 1),
            TrackKind::Video,
            TrackRole::Media,
        );
        track.hidden = hidden_tracks.contains(&t_idx);
        for pip in pips {
            let source_path = json_str(pip, "sourcePath");
            let asset_id = register_asset(&mut project.assets, &source_path, None, None, None);
            let start = RationalTime::from_seconds(json_f64(pip, "startTime", 0.0));
            let end = RationalTime::from_seconds(json_f64(pip, "endTime", 0.0));
            track.items.push(TrackItem {
                id: json_str(pip, "id"),
                timeline_range: TimeRange::from_start_end(start, end),
                source_in: RationalTime::from_seconds(json_f64(pip, "trimStart", 0.0)),
                speed: SpeedCurve::default(),
                transform: Transform2D {
                    x: json_f64(pip, "x", 0.0),
                    y: json_f64(pip, "y", 0.0),
                    width: json_f64(pip, "width", 1.0),
                    height: json_f64(pip, "height", 1.0),
                    scale_x: 1.0,
                    scale_y: 1.0,
                    rotation_deg: 0.0,
                    opacity: json_f64(pip, "opacity", 1.0),
                    blend_mode: pip.get("blendMode").and_then(Value::as_str).map(str::to_string),
                },
                link_group_id: None,
                group_id: None,
                group_name: None,
                transition_in: None,
                transition_out: None,
                keyframes_json: pip.get("keyframes").cloned(),
                payload: ItemPayload::MediaVideo {
                    source_path,
                    asset_id: Some(asset_id),
                    source_duration: Some(RationalTime::from_seconds(json_f64(pip, "sourceDuration", 0.0))),
                    muted: pip.get("muted").and_then(Value::as_bool).unwrap_or(true),
                    volume: json_f64(pip, "volume", 1.0),
                    flip_horizontal: false,
                    properties: Some(pip.clone()),
                },
            });
        }
        track.sort_items();
        video_tracks.push(track);
    }

    // 4. Dedicated overlay tracks (AdjustmentUnder, Scene, Blur, Graphic, Title, AdjustmentOver).
    let mut adj_under = Track::new("adj_under", "Adjustment (Under)", TrackKind::Video, TrackRole::AdjustmentUnder);
    let mut adj_over = Track::new("adj_over", "Adjustment (Over)", TrackKind::Video, TrackRole::AdjustmentOver);
    for adj in &v1.adjustment_layers {
        let placement = adj
            .get("placement")
            .and_then(Value::as_str)
            .unwrap_or("under")
            .to_string();
        let start = RationalTime::from_seconds(json_f64(adj, "startTime", 0.0));
        let end = RationalTime::from_seconds(json_f64(adj, "endTime", 0.0));
        let item = TrackItem {
            id: json_str(adj, "id"),
            timeline_range: TimeRange::from_start_end(start, end),
            source_in: RationalTime::ZERO,
            speed: SpeedCurve::default(),
            transform: Transform2D {
                opacity: json_f64(adj, "opacity", 1.0),
                ..Transform2D::default()
            },
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::Adjustment {
                placement: placement.clone(),
                properties: Some(adj.clone()),
            },
        };
        if placement == "over" {
            adj_over.items.push(item);
        } else {
            adj_under.items.push(item);
        }
    }
    if !adj_under.items.is_empty() {
        video_tracks.push(adj_under);
    }

    if let Some(scenes) = &v1.scenes {
        if !scenes.is_empty() {
            let mut scene_track = Track::new("scenes", "Scenes", TrackKind::Video, TrackRole::Scene);
            for sc in scenes {
                let start = RationalTime::from_seconds(json_f64(sc, "startTime", 0.0));
                let dur_sec: f64 = sc
                    .get("beats")
                    .and_then(Value::as_array)
                    .map(|beats| {
                        beats
                            .iter()
                            .filter_map(|b| b.get("hold").and_then(Value::as_f64))
                            .filter(|h| h.is_finite() && *h > 0.0)
                            .sum()
                    })
                    .unwrap_or(0.0);
                let sid = json_str(sc, "id");
                scene_track.items.push(TrackItem {
                    id: sid.clone(),
                    timeline_range: TimeRange::new(start, RationalTime::from_seconds(dur_sec)),
                    source_in: RationalTime::ZERO,
                    speed: SpeedCurve::default(),
                    transform: Transform2D::default(),
                    link_group_id: None,
                    group_id: None,
                    group_name: None,
                    transition_in: None,
                    transition_out: None,
                    keyframes_json: None,
                    payload: ItemPayload::StageScene {
                        scene_id: sid,
                        scene_json: sc.clone(),
                    },
                });
            }
            video_tracks.push(scene_track);
        }
    }

    if !v1.blur_overlays.is_empty() {
        let mut blur_track = Track::new("blurs", "Blurs", TrackKind::Video, TrackRole::Blur);
        for blur in &v1.blur_overlays {
            let start = RationalTime::from_seconds(json_f64(blur, "startTime", 0.0));
            let end = RationalTime::from_seconds(json_f64(blur, "endTime", 0.0));
            blur_track.items.push(TrackItem {
                id: json_str(blur, "id"),
                timeline_range: TimeRange::from_start_end(start, end),
                source_in: RationalTime::ZERO,
                speed: SpeedCurve::default(),
                transform: Transform2D {
                    x: json_f64(blur, "x", 0.0),
                    y: json_f64(blur, "y", 0.0),
                    width: json_f64(blur, "width", 0.2),
                    height: json_f64(blur, "height", 0.2),
                    rotation_deg: json_f64(blur, "rotation", 0.0),
                    ..Transform2D::default()
                },
                link_group_id: None,
                group_id: None,
                group_name: None,
                transition_in: None,
                transition_out: None,
                keyframes_json: blur.get("keyframes").cloned(),
                payload: ItemPayload::BlurRegion {
                    intensity: json_f64(blur, "intensity", 0.5),
                    properties: Some(blur.clone()),
                },
            });
        }
        video_tracks.push(blur_track);
    }

    if !v1.image_overlays.is_empty() {
        let mut img_track = Track::new("graphics", "Graphics", TrackKind::Video, TrackRole::Graphic);
        for img in &v1.image_overlays {
            let src = json_str(img, "src");
            if !src.is_empty() {
                register_asset(&mut project.assets, &src, None, None, None);
            }
            let start = RationalTime::from_seconds(json_f64(img, "startTime", 0.0));
            let end = RationalTime::from_seconds(json_f64(img, "endTime", 0.0));
            img_track.items.push(TrackItem {
                id: json_str(img, "id"),
                timeline_range: TimeRange::from_start_end(start, end),
                source_in: RationalTime::ZERO,
                speed: SpeedCurve::default(),
                transform: Transform2D {
                    x: json_f64(img, "x", 0.0),
                    y: json_f64(img, "y", 0.0),
                    width: json_f64(img, "width", 0.2),
                    height: json_f64(img, "height", 0.2),
                    rotation_deg: json_f64(img, "rotation", 0.0),
                    opacity: json_f64(img, "opacity", 1.0),
                    blend_mode: img.get("blendMode").and_then(Value::as_str).map(str::to_string),
                    ..Transform2D::default()
                },
                link_group_id: None,
                group_id: None,
                group_name: None,
                transition_in: None,
                transition_out: None,
                keyframes_json: img.get("keyframes").cloned(),
                payload: ItemPayload::GraphicImage {
                    src,
                    properties: Some(img.clone()),
                },
            });
        }
        video_tracks.push(img_track);
    }

    if !v1.text_overlays.is_empty() {
        let mut text_track = Track::new("titles", "Titles", TrackKind::Video, TrackRole::Title);
        for txt in &v1.text_overlays {
            let start = RationalTime::from_seconds(json_f64(txt, "startTime", 0.0));
            let end = RationalTime::from_seconds(json_f64(txt, "endTime", 0.0));
            text_track.items.push(TrackItem {
                id: json_str(txt, "id"),
                timeline_range: TimeRange::from_start_end(start, end),
                source_in: RationalTime::ZERO,
                speed: SpeedCurve::default(),
                transform: Transform2D {
                    x: json_f64(txt, "x", 0.0),
                    y: json_f64(txt, "y", 0.0),
                    width: json_f64(txt, "width", 0.4),
                    height: json_f64(txt, "height", 0.1),
                    rotation_deg: json_f64(txt, "rotation", 0.0),
                    blend_mode: txt.get("blendMode").and_then(Value::as_str).map(str::to_string),
                    ..Transform2D::default()
                },
                link_group_id: None,
                group_id: None,
                group_name: None,
                transition_in: None,
                transition_out: None,
                keyframes_json: txt.get("keyframes").cloned(),
                payload: ItemPayload::TitleText {
                    text: json_str(txt, "text"),
                    properties: Some(txt.clone()),
                },
            });
        }
        video_tracks.push(text_track);
    }

    if !adj_over.items.is_empty() {
        video_tracks.push(adj_over);
    }

    // 5. Audio tracks: A1 (primary video audio channel config) + A2..An packed from audioOverlays.
    let mut a1 = Track::new("a1", "A1 (Video Audio)", TrackKind::Audio, TrackRole::Media);
    a1.muted = v1.video_audio_muted;
    a1.volume_db = volume_linear_to_db(v1.video_audio_volume);
    a1.fx_json = v1.video_audio_fx.clone();
    audio_tracks.push(a1);

    for audio in &v1.audio_overlays {
        let src = json_str(audio, "src");
        let asset_id = register_asset(&mut project.assets, &src, None, None, None);
        let start = RationalTime::from_seconds(json_f64(audio, "startTime", 0.0));
        let end = RationalTime::from_seconds(json_f64(audio, "endTime", 0.0));
        let range = TimeRange::from_start_end(start, end);
        let item = TrackItem {
            id: json_str(audio, "id"),
            timeline_range: range,
            source_in: RationalTime::from_seconds(json_f64(audio, "trimStart", 0.0)),
            speed: SpeedCurve::default(),
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::MediaAudio {
                source_path: src,
                asset_id: Some(asset_id),
                source_duration: Some(RationalTime::from_seconds(json_f64(audio, "sourceDuration", 0.0))),
                volume: json_f64(audio, "volume", 1.0),
                muted: audio.get("muted").and_then(Value::as_bool).unwrap_or(false),
                fade_in: audio.get("fadeInSec").and_then(Value::as_f64).map(RationalTime::from_seconds),
                fade_out: audio.get("fadeOutSec").and_then(Value::as_f64).map(RationalTime::from_seconds),
                label: audio.get("label").and_then(Value::as_str).map(str::to_string),
                properties: Some(audio.clone()),
            },
        };

        // Pack into first audio track A2..An without overlap.
        let target_idx = audio_tracks
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, t)| !t.items.iter().any(|existing| existing.timeline_range.overlaps(range)))
            .map(|(i, _)| i);
        if let Some(i) = target_idx {
            audio_tracks[i].items.push(item);
            audio_tracks[i].sort_items();
        } else {
            let n = audio_tracks.len() + 1;
            let mut tr = Track::new(format!("a{}", n), format!("A{}", n), TrackKind::Audio, TrackRole::Media);
            tr.items.push(item);
            audio_tracks.push(tr);
        }
    }

    // 6. Master bus, markers, chapters, and preserved timeline metadata.
    let mut master = AudioBus::default_master();
    master.fx_json = v1.master.clone();

    let markers = v1
        .markers
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|m| TimelineMarker {
            id: m.id,
            time: RationalTime::from_seconds(m.time),
            label: m.label,
            color: m.color,
        })
        .collect();

    let chapters = v1
        .chapters
        .iter()
        .map(|c| TimelineChapter {
            id: c.id.clone(),
            source_path: c.source_path.clone(),
            source_time: RationalTime::from_seconds(c.source_time),
            label: c.label.clone(),
        })
        .collect();

    let metadata_json = Some(json!({
        "primaryDuration": v1.duration,
        "hiddenVideoTracks": v1.hidden_video_tracks,
        "captions": v1.captions,
        "screenStyle": v1.screen_style,
        "pointerStyle": v1.pointer_style,
        "keystrokeStyle": v1.keystroke_style,
        "canvas": v1.canvas,
        "edgeTransitions": v1.edge_transitions,
        "cutSounds": v1.cut_sounds,
    }));

    if let Some(tl) = project.active_timeline_mut() {
        tl.video_tracks = video_tracks;
        tl.audio_tracks = audio_tracks;
        tl.audio_buses = vec![master];
        tl.markers = markers;
        tl.chapters = chapters;
        tl.metadata_json = metadata_json;
    }

    project.motion_tracks_json = v1.motion_tracks.clone().unwrap_or_default();
    project.legacy_snapshots_json = v1.snapshots.clone().unwrap_or_default();
    project
}

/// Project `ProjectV2`'s active timeline back into a v1 `LegacyVideoEditState` so existing
/// preview and FFmpeg export remain 100% operational during incremental migration.
pub fn project_v2_to_v1(project: &ProjectV2) -> LegacyVideoEditState {
    let Some(tl) = project.active_timeline() else {
        return LegacyVideoEditState {
            duration: 0.0,
            clips: Vec::new(),
            text_overlays: Vec::new(),
            image_overlays: Vec::new(),
            blur_overlays: Vec::new(),
            audio_overlays: Vec::new(),
            pip_overlays: Vec::new(),
            adjustment_layers: Vec::new(),
            chapters: Vec::new(),
            video_audio_muted: false,
            video_audio_volume: 1.0,
            video_audio_fx: None,
            master: None,
            hidden_video_tracks: None,
            captions: None,
            screen_style: None,
            pointer_style: None,
            keystroke_style: None,
            canvas: None,
            scenes: None,
            edge_transitions: None,
            cut_sounds: None,
            snapshots: None,
            project_assets: None,
            markers: None,
            motion_tracks: None,
            updated_at: project.updated_at.clone(),
        };
    };

    let meta = tl.metadata_json.as_ref();
    let duration = meta
        .and_then(|m| m.get("primaryDuration"))
        .and_then(Value::as_f64)
        .unwrap_or_else(|| tl.duration().to_seconds());

    let mut clips = Vec::new();
    let mut pip_overlays = Vec::new();
    let mut adjustment_layers = Vec::new();
    let mut scenes = Vec::new();
    let mut blur_overlays = Vec::new();
    let mut image_overlays = Vec::new();
    let mut text_overlays = Vec::new();
    let mut hidden_video_tracks: Vec<u32> = Vec::new();

    let mut media_video_track_num: u32 = 0;
    for track in &tl.video_tracks {
        match track.role {
            TrackRole::Media => {
                media_video_track_num += 1;
                if media_video_track_num == 1 {
                    for item in &track.items {
                        if let ItemPayload::MediaVideo {
                            source_path,
                            muted,
                            flip_horizontal,
                            properties,
                            ..
                        } = &item.payload
                        {
                            let extra = properties
                                .as_ref()
                                .and_then(Value::as_object)
                                .cloned()
                                .unwrap_or_default();
                            let start = item.source_in.to_seconds();
                            let end = item.source_out().to_seconds();
                            clips.push(LegacyClip {
                                id: item.id.clone(),
                                source_path: source_path.clone(),
                                start,
                                end,
                                speed: if (item.speed.constant - 1.0).abs() > 1e-6 {
                                    Some(item.speed.constant)
                                } else {
                                    None
                                },
                                speed_ramp: item.speed.ramp_json.clone(),
                                muted: if *muted { Some(true) } else { None },
                                flip_horizontal: if *flip_horizontal { Some(true) } else { None },
                                transition_in: item.transition_in.as_ref().map(serialize_transition),
                                keyframes: item.keyframes_json.clone(),
                                group_id: item.group_id.clone(),
                                group_name: item.group_name.clone(),
                                extra,
                            });
                        }
                    }
                } else {
                    let pip_lane = media_video_track_num - 1;
                    if track.hidden {
                        hidden_video_tracks.push(pip_lane);
                    }
                    for item in &track.items {
                        if let ItemPayload::MediaVideo {
                            source_path,
                            source_duration,
                            muted,
                            volume,
                            properties,
                            ..
                        } = &item.payload
                        {
                            let mut obj = properties
                                .as_ref()
                                .and_then(Value::as_object)
                                .cloned()
                                .unwrap_or_default();
                            obj.insert("id".to_string(), json!(item.id));
                            obj.insert("sourcePath".to_string(), json!(source_path));
                            obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                            obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                            obj.insert("trimStart".to_string(), json!(item.source_in.to_seconds()));
                            if let Some(sd) = source_duration {
                                obj.insert("sourceDuration".to_string(), json!(sd.to_seconds()));
                            }
                            obj.insert("x".to_string(), json!(item.transform.x));
                            obj.insert("y".to_string(), json!(item.transform.y));
                            obj.insert("width".to_string(), json!(item.transform.width));
                            obj.insert("height".to_string(), json!(item.transform.height));
                            obj.insert("volume".to_string(), json!(volume));
                            obj.insert("muted".to_string(), json!(muted));
                            obj.insert("track".to_string(), json!(pip_lane));
                            pip_overlays.push(Value::Object(obj));
                        }
                    }
                }
            }
            TrackRole::AdjustmentUnder | TrackRole::AdjustmentOver => {
                for item in &track.items {
                    if let ItemPayload::Adjustment { placement, properties } = &item.payload {
                        let mut obj = properties
                            .as_ref()
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        obj.insert("id".to_string(), json!(item.id));
                        obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                        obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                        obj.insert("placement".to_string(), json!(placement));
                        adjustment_layers.push(Value::Object(obj));
                    }
                }
            }
            TrackRole::Scene => {
                for item in &track.items {
                    if let ItemPayload::StageScene { scene_json, .. } = &item.payload {
                        let mut sc = scene_json.clone();
                        if let Some(obj) = sc.as_object_mut() {
                            obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                        }
                        scenes.push(sc);
                    }
                }
            }
            TrackRole::Blur => {
                for item in &track.items {
                    if let ItemPayload::BlurRegion { intensity, properties } = &item.payload {
                        let mut obj = properties
                            .as_ref()
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        obj.insert("id".to_string(), json!(item.id));
                        obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                        obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                        obj.insert("intensity".to_string(), json!(intensity));
                        blur_overlays.push(Value::Object(obj));
                    }
                }
            }
            TrackRole::Graphic => {
                for item in &track.items {
                    if let ItemPayload::GraphicImage { src, properties } = &item.payload {
                        let mut obj = properties
                            .as_ref()
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        obj.insert("id".to_string(), json!(item.id));
                        obj.insert("src".to_string(), json!(src));
                        obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                        obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                        image_overlays.push(Value::Object(obj));
                    }
                }
            }
            TrackRole::Title => {
                for item in &track.items {
                    if let ItemPayload::TitleText { text, properties } = &item.payload {
                        let mut obj = properties
                            .as_ref()
                            .and_then(Value::as_object)
                            .cloned()
                            .unwrap_or_default();
                        obj.insert("id".to_string(), json!(item.id));
                        obj.insert("text".to_string(), json!(text));
                        obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                        obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                        text_overlays.push(Value::Object(obj));
                    }
                }
            }
        }
    }

    let (video_audio_muted, video_audio_volume, video_audio_fx) = tl
        .audio_tracks
        .first()
        .map(|a1| (a1.muted, volume_db_to_linear(a1.volume_db), a1.fx_json.clone()))
        .unwrap_or((false, 1.0, None));

    let mut audio_overlays = Vec::new();
    for track in tl.audio_tracks.iter().skip(1) {
        for item in &track.items {
            if let ItemPayload::MediaAudio {
                source_path,
                source_duration,
                volume,
                muted,
                fade_in,
                fade_out,
                label,
                properties,
                ..
            } = &item.payload
            {
                let mut obj = properties
                    .as_ref()
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                obj.insert("id".to_string(), json!(item.id));
                obj.insert("src".to_string(), json!(source_path));
                obj.insert("startTime".to_string(), json!(item.timeline_range.start.to_seconds()));
                obj.insert("endTime".to_string(), json!(item.timeline_range.end().to_seconds()));
                obj.insert("trimStart".to_string(), json!(item.source_in.to_seconds()));
                if let Some(sd) = source_duration {
                    obj.insert("sourceDuration".to_string(), json!(sd.to_seconds()));
                }
                obj.insert("volume".to_string(), json!(volume));
                if *muted {
                    obj.insert("muted".to_string(), json!(true));
                }
                if let Some(fi) = fade_in {
                    obj.insert("fadeInSec".to_string(), json!(fi.to_seconds()));
                }
                if let Some(fo) = fade_out {
                    obj.insert("fadeOutSec".to_string(), json!(fo.to_seconds()));
                }
                if let Some(lbl) = label {
                    obj.insert("label".to_string(), json!(lbl));
                }
                audio_overlays.push(Value::Object(obj));
            }
        }
    }

    let master = tl.audio_buses.first().and_then(|b| b.fx_json.clone());
    let chapters = tl
        .chapters
        .iter()
        .map(|c| LegacyChapter {
            id: c.id.clone(),
            source_path: c.source_path.clone(),
            source_time: c.source_time.to_seconds(),
            label: c.label.clone(),
        })
        .collect();
    let markers: Vec<LegacyMarker> = tl
        .markers
        .iter()
        .map(|m| LegacyMarker {
            id: m.id.clone(),
            time: m.time.to_seconds(),
            label: m.label.clone(),
            color: m.color.clone(),
        })
        .collect();

    let project_assets: Vec<Value> = project
        .assets
        .values()
        .map(|a| {
            let mut obj = Map::new();
            obj.insert("id".to_string(), json!(a.id));
            obj.insert("path".to_string(), json!(a.path));
            obj.insert("name".to_string(), json!(a.name));
            obj.insert("kind".to_string(), json!(a.kind));
            obj.insert("addedAt".to_string(), json!(a.added_at));
            if let Some(df) = &a.derived_from {
                obj.insert("derivedFrom".to_string(), json!(df));
            }
            Value::Object(obj)
        })
        .collect();

    let non_empty_opt = |v: Value| if v.is_null() { None } else { Some(v) };

    LegacyVideoEditState {
        duration,
        clips,
        text_overlays,
        image_overlays,
        blur_overlays,
        audio_overlays,
        pip_overlays,
        adjustment_layers,
        chapters,
        video_audio_muted,
        video_audio_volume,
        video_audio_fx,
        master,
        hidden_video_tracks: if hidden_video_tracks.is_empty() {
            meta.and_then(|m| m.get("hiddenVideoTracks"))
                .and_then(|v| serde_json::from_value(v.clone()).ok())
        } else {
            Some(hidden_video_tracks)
        },
        captions: meta.and_then(|m| m.get("captions")).cloned().and_then(non_empty_opt),
        screen_style: meta.and_then(|m| m.get("screenStyle")).cloned().and_then(non_empty_opt),
        pointer_style: meta.and_then(|m| m.get("pointerStyle")).cloned().and_then(non_empty_opt),
        keystroke_style: meta.and_then(|m| m.get("keystrokeStyle")).cloned().and_then(non_empty_opt),
        canvas: meta.and_then(|m| m.get("canvas")).cloned().and_then(non_empty_opt),
        scenes: if scenes.is_empty() { None } else { Some(scenes) },
        edge_transitions: meta.and_then(|m| m.get("edgeTransitions")).cloned().and_then(non_empty_opt),
        cut_sounds: meta.and_then(|m| m.get("cutSounds")).cloned().and_then(non_empty_opt),
        snapshots: if project.legacy_snapshots_json.is_empty() {
            None
        } else {
            Some(project.legacy_snapshots_json.clone())
        },
        project_assets: if project_assets.is_empty() {
            None
        } else {
            Some(project_assets)
        },
        markers: if markers.is_empty() { None } else { Some(markers) },
        motion_tracks: if project.motion_tracks_json.is_empty() {
            None
        } else {
            Some(project.motion_tracks_json.clone())
        },
        updated_at: project.updated_at.clone(),
    }
}
