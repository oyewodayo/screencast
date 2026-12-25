//! Stage 3 Pro Deliver, Industry Interchange (OTIO, FCPXML, CMX 3600 EDL, AAF manifest),
//! Collect/Archive Project planner, and Multicam Audio-Envelope Sync.

use crate::schema::{
    new_id, ColorSpace, ItemPayload, ProjectV2, SpeedCurve, Timeline, TrackItem, Transform2D,
};
use crate::time::{FrameRate, RationalTime, TimeRange};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InterchangeFormat {
    Otio,
    Fcpxml,
    Edl,
    AafManifest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliverCodecProfile {
    pub id: String,
    pub label: String,
    pub container: String,
    pub video_codec: String,
    pub pixel_format: String,
    pub bit_depth: u8,
    pub supports_alpha: bool,
    pub audio_codec: String,
    pub ffmpeg_video_args: Vec<String>,
    pub ffmpeg_audio_args: Vec<String>,
}

/// Industry mastering & mezzanine codec profiles (Resolve Deliver Page parity).
pub fn pro_deliver_profiles() -> Vec<DeliverCodecProfile> {
    vec![
        DeliverCodecProfile {
            id: "prores-422-hq".into(),
            label: "Apple ProRes 422 HQ (10-bit)".into(),
            container: "mov".into(),
            video_codec: "prores_ks".into(),
            pixel_format: "yuv422p10le".into(),
            bit_depth: 10,
            supports_alpha: false,
            audio_codec: "pcm_s24le".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "prores_ks".into(), "-profile:v".into(), "3".into(), "-pix_fmt".into(), "yuv422p10le".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "pcm_s24le".into(), "-ar".into(), "48000".into()],
        },
        DeliverCodecProfile {
            id: "prores-4444-alpha".into(),
            label: "Apple ProRes 4444 (12-bit + Alpha)".into(),
            container: "mov".into(),
            video_codec: "prores_ks".into(),
            pixel_format: "yuva444p10le".into(),
            bit_depth: 12,
            supports_alpha: true,
            audio_codec: "pcm_s24le".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "prores_ks".into(), "-profile:v".into(), "4444".into(), "-pix_fmt".into(), "yuva444p10le".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "pcm_s24le".into(), "-ar".into(), "48000".into()],
        },
        DeliverCodecProfile {
            id: "dnxhr-hqx".into(),
            label: "Avid DNxHR HQX (10-bit)".into(),
            container: "mov".into(),
            video_codec: "dnxhd".into(),
            pixel_format: "yuv422p10le".into(),
            bit_depth: 10,
            supports_alpha: false,
            audio_codec: "pcm_s24le".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "dnxhd".into(), "-profile:v".into(), "dnxhr_hqx".into(), "-pix_fmt".into(), "yuv422p10le".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "pcm_s24le".into(), "-ar".into(), "48000".into()],
        },
        DeliverCodecProfile {
            id: "hevc-10bit".into(),
            label: "H.265 / HEVC Main10 (10-bit)".into(),
            container: "mp4".into(),
            video_codec: "libx265".into(),
            pixel_format: "yuv420p10le".into(),
            bit_depth: 10,
            supports_alpha: false,
            audio_codec: "aac".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "libx265".into(), "-crf".into(), "18".into(), "-pix_fmt".into(), "yuv420p10le".into(), "-tag:v".into(), "hvc1".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "aac".into(), "-b:a".into(), "320k".into()],
        },
        DeliverCodecProfile {
            id: "av1-10bit".into(),
            label: "AV1 Main10 (10-bit)".into(),
            container: "mp4".into(),
            video_codec: "libsvtav1".into(),
            pixel_format: "yuv420p10le".into(),
            bit_depth: 10,
            supports_alpha: false,
            audio_codec: "aac".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "libsvtav1".into(), "-crf".into(), "24".into(), "-pix_fmt".into(), "yuv420p10le".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "aac".into(), "-b:a".into(), "256k".into()],
        },
        DeliverCodecProfile {
            id: "exr-sequence".into(),
            label: "OpenEXR 16-bit Half-Float Sequence".into(),
            container: "exr".into(),
            video_codec: "exr".into(),
            pixel_format: "gbrpf32le".into(),
            bit_depth: 16,
            supports_alpha: true,
            audio_codec: "pcm_s24le".into(),
            ffmpeg_video_args: vec!["-c:v".into(), "exr".into(), "-compression".into(), "piz".into()],
            ffmpeg_audio_args: vec!["-vn".into(), "-c:a".into(), "pcm_s24le".into()],
        },
        DeliverCodecProfile {
            id: "wav-stems-24bit".into(),
            label: "Discrete 24-bit 48 kHz WAV Stems".into(),
            container: "wav".into(),
            video_codec: "none".into(),
            pixel_format: "none".into(),
            bit_depth: 24,
            supports_alpha: false,
            audio_codec: "pcm_s24le".into(),
            ffmpeg_video_args: vec!["-vn".into()],
            ffmpeg_audio_args: vec!["-c:a".into(), "pcm_s24le".into(), "-ar".into(), "48000".into()],
        },
    ]
}

/// FFmpeg color metadata flags matching `ColorSpace`.
pub fn color_tag_args(space: ColorSpace) -> Vec<&'static str> {
    match space {
        ColorSpace::Rec709 => vec!["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"],
        ColorSpace::DisplayP3 => vec!["-color_primaries", "smpte432", "-color_trc", "iec61966-2-1", "-colorspace", "bt709"],
        ColorSpace::Rec2020Pq => vec!["-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc"],
        ColorSpace::Rec2020Hlg => vec!["-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc"],
        _ => vec!["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"],
    }
}

/// Exports the active timeline to an industry-standard **OpenTimelineIO (`.otio`)** JSON document
/// directly importable into DaVinci Resolve, Premiere Pro, and Nuke Studio.
pub fn export_otio(project: &ProjectV2) -> Result<String, String> {
    let tl = project
        .active_timeline()
        .ok_or_else(|| "No active timeline".to_string())?;
    let rate = tl.frame_rate.as_f64();

    let build_track = |track: &crate::schema::Track, kind_str: &str| -> Value {
        let mut children: Vec<Value> = Vec::new();
        let mut cursor = RationalTime::ZERO;

        for item in &track.items {
            if item.timeline_range.start > cursor {
                let gap = item.timeline_range.start - cursor;
                children.push(json!({
                    "OTIO_SCHEMA": "Gap.1",
                    "name": "",
                    "source_range": {
                        "OTIO_SCHEMA": "TimeRange.1",
                        "start_time": { "OTIO_SCHEMA": "RationalTime.1", "rate": rate, "value": 0.0 },
                        "duration": { "OTIO_SCHEMA": "RationalTime.1", "rate": rate, "value": gap.to_frames_round(tl.frame_rate) as f64 }
                    }
                }));
            }
            let (name, target_url) = match &item.payload {
                ItemPayload::MediaVideo { source_path, .. } => (
                    source_path.rsplit(['/', '\\']).next().unwrap_or(&item.id).to_string(),
                    Some(source_path.clone()),
                ),
                ItemPayload::MediaAudio { source_path, label, .. } => (
                    label.clone().unwrap_or_else(|| source_path.rsplit(['/', '\\']).next().unwrap_or(&item.id).to_string()),
                    Some(source_path.clone()),
                ),
                ItemPayload::TitleText { text, .. } => (text.clone(), None),
                _ => (item.id.clone(), None),
            };
            let media_ref = if let Some(url) = target_url {
                json!({
                    "OTIO_SCHEMA": "ExternalReference.1",
                    "target_url": url
                })
            } else {
                json!({ "OTIO_SCHEMA": "MissingReference.1" })
            };
            children.push(json!({
                "OTIO_SCHEMA": "Clip.2",
                "name": name,
                "media_reference": media_ref,
                "source_range": {
                    "OTIO_SCHEMA": "TimeRange.1",
                    "start_time": {
                        "OTIO_SCHEMA": "RationalTime.1",
                        "rate": rate,
                        "value": item.source_in.to_frames_round(tl.frame_rate) as f64
                    },
                    "duration": {
                        "OTIO_SCHEMA": "RationalTime.1",
                        "rate": rate,
                        "value": item.timeline_range.duration.to_frames_round(tl.frame_rate) as f64
                    }
                }
            }));
            cursor = item.timeline_range.end();
        }

        json!({
            "OTIO_SCHEMA": "Track.1",
            "name": track.name,
            "kind": kind_str,
            "children": children
        })
    };

    let mut tracks: Vec<Value> = tl.video_tracks.iter().map(|t| build_track(t, "Video")).collect();
    tracks.extend(tl.audio_tracks.iter().map(|t| build_track(t, "Audio")));

    let markers: Vec<Value> = tl
        .markers
        .iter()
        .map(|m| {
            json!({
                "OTIO_SCHEMA": "Marker.2",
                "name": m.label,
                "color": m.color.to_uppercase(),
                "marked_range": {
                    "OTIO_SCHEMA": "TimeRange.1",
                    "start_time": {
                        "OTIO_SCHEMA": "RationalTime.1",
                        "rate": rate,
                        "value": m.time.to_frames_round(tl.frame_rate) as f64
                    },
                    "duration": { "OTIO_SCHEMA": "RationalTime.1", "rate": rate, "value": 0.0 }
                }
            })
        })
        .collect();

    let doc = json!({
        "OTIO_SCHEMA": "Timeline.1",
        "name": tl.name,
        "global_start_time": {
            "OTIO_SCHEMA": "RationalTime.1",
            "rate": rate,
            "value": 0.0
        },
        "tracks": {
            "OTIO_SCHEMA": "Stack.1",
            "name": "tracks",
            "children": tracks,
            "markers": markers
        }
    });

    serde_json::to_string_pretty(&doc).map_err(|e| format!("Failed to serialize OTIO: {}", e))
}

/// Imports an OpenTimelineIO (`.otio`) JSON document into a fresh `ProjectV2`.
pub fn import_otio(otio_json: &str) -> Result<ProjectV2, String> {
    let doc: Value = serde_json::from_str(otio_json).map_err(|e| format!("Invalid OTIO JSON: {}", e))?;
    let name = doc.get("name").and_then(Value::as_str).unwrap_or("Imported OTIO").to_string();
    let rate = doc
        .pointer("/global_start_time/rate")
        .and_then(Value::as_f64)
        .unwrap_or(30.0);
    let fps = if (rate - 23.976).abs() < 0.05 {
        FrameRate::FPS_23_976
    } else if (rate - 29.97).abs() < 0.05 {
        FrameRate::FPS_29_97
    } else if (rate - 59.94).abs() < 0.05 {
        FrameRate::FPS_59_94
    } else {
        FrameRate::new(rate.round().max(1.0) as u32, 1)
    };

    let mut project = ProjectV2::new(name, fps, (1920, 1080));
    let Some(stack_children) = doc.pointer("/tracks/children").and_then(Value::as_array) else {
        return Ok(project);
    };

    let mut video_tracks = Vec::new();
    let mut audio_tracks = Vec::new();

    for (idx, tr_val) in stack_children.iter().enumerate() {
        let kind_str = tr_val.get("kind").and_then(Value::as_str).unwrap_or("Video");
        let is_audio = kind_str.eq_ignore_ascii_case("Audio");
        let tname = tr_val
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(if is_audio { "A" } else { "V" })
            .to_string();
        let mut track = crate::schema::Track::new(
            format!("{}{}", if is_audio { "a" } else { "v" }, idx + 1),
            tname,
            if is_audio { crate::schema::TrackKind::Audio } else { crate::schema::TrackKind::Video },
            crate::schema::TrackRole::Media,
        );

        let mut cursor = RationalTime::ZERO;
        if let Some(children) = tr_val.get("children").and_then(Value::as_array) {
            for ch in children {
                let schema = ch.get("OTIO_SCHEMA").and_then(Value::as_str).unwrap_or("");
                let dur_frames = ch
                    .pointer("/source_range/duration/value")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .round() as i64;
                let dur = RationalTime::from_frames(dur_frames.max(0), fps);
                if schema.starts_with("Gap") {
                    cursor += dur;
                    continue;
                }
                if schema.starts_with("Clip") {
                    let src_in_frames = ch
                        .pointer("/source_range/start_time/value")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                        .round() as i64;
                    let url = ch
                        .pointer("/media_reference/target_url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let payload = if is_audio {
                        ItemPayload::MediaAudio {
                            source_path: url,
                            asset_id: None,
                            source_duration: None,
                            volume: 1.0,
                            muted: false,
                            fade_in: None,
                            fade_out: None,
                            label: ch.get("name").and_then(Value::as_str).map(str::to_string),
                            properties: None,
                        }
                    } else {
                        ItemPayload::MediaVideo {
                            source_path: url,
                            asset_id: None,
                            source_duration: None,
                            muted: false,
                            volume: 1.0,
                            flip_horizontal: false,
                            properties: None,
                        }
                    };
                    track.items.push(TrackItem {
                        id: new_id("otio"),
                        timeline_range: TimeRange::new(cursor, dur),
                        source_in: RationalTime::from_frames(src_in_frames.max(0), fps),
                        speed: SpeedCurve::default(),
                        transform: Transform2D::default(),
                        link_group_id: None,
                        group_id: None,
                        group_name: None,
                        transition_in: None,
                        transition_out: None,
                        keyframes_json: None,
                        payload,
                    });
                    cursor += dur;
                }
            }
        }
        if is_audio {
            audio_tracks.push(track);
        } else {
            video_tracks.push(track);
        }
    }

    if let Some(tl) = project.active_timeline_mut() {
        if !video_tracks.is_empty() {
            tl.video_tracks = video_tracks;
        }
        if !audio_tracks.is_empty() {
            tl.audio_tracks = audio_tracks;
        }
    }
    Ok(project)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Exports the active timeline to **Final Cut Pro XML (`.fcpxml` v1.10)** for DaVinci Resolve / FCP.
pub fn export_fcpxml(project: &ProjectV2) -> Result<String, String> {
    let tl = project
        .active_timeline()
        .ok_or_else(|| "No active timeline".to_string())?;
    let fps = tl.frame_rate;
    let frame_dur = format!("{}/{}s", fps.den, fps.num);
    let total_frames = tl.duration().to_frames_round(fps);
    let total_dur = format!("{}/{}s", total_frames * fps.den as i64, fps.num);

    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    out.push_str("<!DOCTYPE fcpxml>\n<fcpxml version=\"1.10\">\n  <resources>\n");
    out.push_str(&format!(
        "    <format id=\"r1\" name=\"FFVideoFormat{}p{}\" frameDuration=\"{}\" width=\"{}\" height=\"{}\"/>\n",
        tl.resolution.1,
        fps.nominal_fps(),
        frame_dur,
        tl.resolution.0,
        tl.resolution.1
    ));

    let mut asset_ids: BTreeSet<String> = BTreeSet::new();
    for tr in tl.all_tracks() {
        for item in &tr.items {
            if let ItemPayload::MediaVideo { source_path, .. } | ItemPayload::MediaAudio { source_path, .. } = &item.payload {
                asset_ids.insert(source_path.clone());
            }
        }
    }
    let asset_list: Vec<String> = asset_ids.into_iter().collect();
    for (i, path) in asset_list.iter().enumerate() {
        let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        out.push_str(&format!(
            "    <asset id=\"a{}\" name=\"{}\" src=\"file://{}\" hasVideo=\"1\" hasAudio=\"1\"/>\n",
            i + 1,
            xml_escape(name),
            xml_escape(&path.replace('\\', "/"))
        ));
    }

    out.push_str("  </resources>\n  <library>\n    <event name=\"Briefcast\">\n");
    out.push_str(&format!(
        "      <project name=\"{}\">\n        <sequence format=\"r1\" duration=\"{}\" tcStart=\"0s\" tcFormat=\"NDF\">\n          <spine>\n",
        xml_escape(&tl.name),
        total_dur
    ));

    if let Some(v1) = tl.video_tracks.first() {
        for item in &v1.items {
            if let ItemPayload::MediaVideo { source_path, .. } = &item.payload {
                let ref_idx = asset_list.iter().position(|p| p == source_path).unwrap_or(0) + 1;
                let offset = format!("{}/{}s", item.timeline_range.start.to_frames_round(fps) * fps.den as i64, fps.num);
                let start = format!("{}/{}s", item.source_in.to_frames_round(fps) * fps.den as i64, fps.num);
                let dur = format!("{}/{}s", item.timeline_range.duration.to_frames_round(fps) * fps.den as i64, fps.num);
                let name = source_path.rsplit(['/', '\\']).next().unwrap_or(&item.id);
                out.push_str(&format!(
                    "            <asset-clip ref=\"a{}\" name=\"{}\" offset=\"{}\" start=\"{}\" duration=\"{}\"/>\n",
                    ref_idx,
                    xml_escape(name),
                    offset,
                    start,
                    dur
                ));
            }
        }
    }

    out.push_str("          </spine>\n        </sequence>\n      </project>\n    </event>\n  </library>\n</fcpxml>\n");
    Ok(out)
}

/// Exports V1 as a **CMX 3600 EDL** (Edit Decision List) using SMPTE timecode.
pub fn export_cmx3600_edl(project: &ProjectV2) -> Result<String, String> {
    let tl = project
        .active_timeline()
        .ok_or_else(|| "No active timeline".to_string())?;
    let fps = tl.frame_rate;
    let mut out = format!("TITLE: {}\nFCM: NON-DROP FRAME\n\n", tl.name);
    if let Some(v1) = tl.video_tracks.first() {
        for (i, item) in v1.items.iter().enumerate() {
            let src_in = item.source_in.to_smpte(fps, false);
            let src_out = item.source_out().to_smpte(fps, false);
            let rec_in = item.timeline_range.start.to_smpte(fps, false);
            let rec_out = item.timeline_range.end().to_smpte(fps, false);
            let clip_name = match &item.payload {
                ItemPayload::MediaVideo { source_path, .. } => {
                    source_path.rsplit(['/', '\\']).next().unwrap_or(&item.id)
                }
                _ => &item.id,
            };
            out.push_str(&format!(
                "{:03}  AX       V     C        {} {} {} {}\n* FROM CLIP NAME: {}\n\n",
                i + 1,
                src_in,
                src_out,
                rec_in,
                rec_out,
                clip_name
            ));
        }
    }
    Ok(out)
}

/// Portable project archive plan ("Collect Files / Archive Project").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveMediaEntry {
    pub source_path: String,
    pub used_in_timelines: usize,
    pub min_source_in_ticks: i64,
    pub max_source_out_ticks: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectArchivePlan {
    pub project_name: String,
    pub timeline_count: usize,
    pub handle_frames: u32,
    pub media: Vec<ArchiveMediaEntry>,
}

pub fn build_collect_archive_plan(project: &ProjectV2, handle_frames: u32) -> ProjectArchivePlan {
    let mut by_path: std::collections::BTreeMap<String, (usize, i64, i64)> = std::collections::BTreeMap::new();
    for tl in project.timelines.values() {
        let handle = RationalTime::from_frames(handle_frames as i64, tl.frame_rate).ticks();
        for tr in tl.all_tracks() {
            for item in &tr.items {
                let path = match &item.payload {
                    ItemPayload::MediaVideo { source_path, .. }
                    | ItemPayload::MediaAudio { source_path, .. } => Some(source_path),
                    ItemPayload::GraphicImage { src, .. } if !src.is_empty() => Some(src),
                    _ => None,
                };
                if let Some(p) = path {
                    let lo = (item.source_in.ticks() - handle).max(0);
                    let hi = item.source_out().ticks() + handle;
                    by_path
                        .entry(p.clone())
                        .and_modify(|e| {
                            e.0 += 1;
                            e.1 = e.1.min(lo);
                            e.2 = e.2.max(hi);
                        })
                        .or_insert((1, lo, hi));
                }
            }
        }
    }
    ProjectArchivePlan {
        project_name: project.name.clone(),
        timeline_count: project.timelines.len(),
        handle_frames,
        media: by_path
            .into_iter()
            .map(|(source_path, (used_in_timelines, min_source_in_ticks, max_source_out_ticks))| {
                ArchiveMediaEntry {
                    source_path,
                    used_in_timelines,
                    min_source_in_ticks,
                    max_source_out_ticks,
                }
            })
            .collect(),
    }
}

/// Estimates sample lag between a reference audio envelope and a secondary camera's envelope
/// via normalized cross-correlation (used for Multicam automatic waveform sync).
pub fn estimate_multicam_lag(ref_env: &[f32], angle_env: &[f32], max_lag: isize) -> isize {
    if ref_env.is_empty() || angle_env.is_empty() {
        return 0;
    }
    let mut best_lag: isize = 0;
    let mut best_score = f32::NEG_INFINITY;
    for lag in -max_lag..=max_lag {
        let mut dot = 0.0_f32;
        let mut count = 0usize;
        for (i, &r) in ref_env.iter().enumerate() {
            let j = i as isize + lag;
            if j >= 0 && (j as usize) < angle_env.len() {
                dot += r * angle_env[j as usize];
                count += 1;
            }
        }
        if count > 0 {
            let score = dot / count as f32;
            if score > best_score {
                best_score = score;
                best_lag = lag;
            }
        }
    }
    best_lag
}

/// Switches active camera angle on a `Timeline` (keys `1`..`9` in Multicam mode).
pub fn switch_multicam_angle(timeline: &mut Timeline, item_id: &str, angle: usize) -> Result<(), String> {
    for tr in timeline.all_tracks_mut() {
        for item in &mut tr.items {
            if item.id == item_id {
                if let ItemPayload::MulticamAngle { active_angle, .. } = &mut item.payload {
                    *active_angle = angle;
                    return Ok(());
                }
                return Err(format!("Item {} is not a multicam angle", item_id));
            }
        }
    }
    Err(format!("Item not found: {}", item_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{ItemPayload, SpeedCurve, TrackItem, Transform2D};

    fn sample_project() -> ProjectV2 {
        let mut p = ProjectV2::new("ResolveRoundTrip", FrameRate::FPS_24, (3840, 2160));
        let fps = FrameRate::FPS_24;
        let tl = p.active_timeline_mut().unwrap();
        tl.video_tracks[0].items.push(TrackItem {
            id: "c1".into(),
            timeline_range: TimeRange::new(RationalTime::ZERO, RationalTime::from_frames(48, fps)),
            source_in: RationalTime::from_frames(12, fps),
            speed: SpeedCurve::default(),
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::MediaVideo {
                source_path: "/footage/A001_C001.mov".into(),
                asset_id: None,
                source_duration: None,
                muted: false,
                volume: 1.0,
                flip_horizontal: false,
                properties: None,
            },
        });
        tl.video_tracks[0].items.push(TrackItem {
            id: "c2".into(),
            timeline_range: TimeRange::new(
                RationalTime::from_frames(72, fps), // 24-frame gap!
                RationalTime::from_frames(24, fps),
            ),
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
                source_path: "/footage/A001_C002.mov".into(),
                asset_id: None,
                source_duration: None,
                muted: false,
                volume: 1.0,
                flip_horizontal: false,
                properties: None,
            },
        });
        p
    }

    #[test]
    fn otio_round_trip_preserves_frame_exact_cuts_and_gaps() {
        let proj = sample_project();
        let otio = export_otio(&proj).unwrap();
        assert!(otio.contains("\"OTIO_SCHEMA\": \"Timeline.1\""));
        assert!(otio.contains("\"Gap.1\""));

        let reimported = import_otio(&otio).unwrap();
        let tl = reimported.active_timeline().unwrap();
        assert_eq!(tl.video_tracks[0].items.len(), 2);
        assert_eq!(tl.video_tracks[0].items[0].source_in.to_frames_round(tl.frame_rate), 12);
        assert_eq!(tl.video_tracks[0].items[1].timeline_range.start.to_frames_round(tl.frame_rate), 72);
    }

    #[test]
    fn fcpxml_edl_and_archive_plan_generate_valid_outputs() {
        let proj = sample_project();
        let xml = export_fcpxml(&proj).unwrap();
        assert!(xml.contains("<fcpxml version=\"1.10\">"));
        assert!(xml.contains("A001_C001.mov"));

        let edl = export_cmx3600_edl(&proj).unwrap();
        assert!(edl.contains("001  AX       V     C"));
        assert!(edl.contains("00:00:00:12"));

        let plan = build_collect_archive_plan(&proj, 24);
        assert_eq!(plan.media.len(), 2);
        assert_eq!(pro_deliver_profiles().len(), 7);
    }

    #[test]
    fn multicam_waveform_sync_finds_exact_lag() {
        let mut ref_env = vec![0.0_f32; 64];
        let mut cam_env = vec![0.0_f32; 64];
        ref_env[20] = 1.0;
        ref_env[21] = 0.7;
        // Camera B recorded the clap 7 bins later.
        cam_env[27] = 1.0;
        cam_env[28] = 0.7;
        assert_eq!(estimate_multicam_lag(&ref_env, &cam_env, 15), 7);
    }
}
