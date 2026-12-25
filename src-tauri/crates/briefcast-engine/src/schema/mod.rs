//! Canonical `ProjectV2` schema: symmetric multi-track (`V1..Vn`, `A1..An`) timelines,
//! nested/compound timelines, uniform `TrackItem` citizens, color management settings,
//! audio bus routing, and lossless migration from Briefcast's v1 `.edits.json`.

pub mod legacy_v1;

use crate::time::{FrameRate, RationalTime, TimeRange};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const SCHEMA_VERSION: u32 = 2;

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

/// Generates a collision-free unique identifier without pulling extra crate dependencies.
pub fn new_id(prefix: &str) -> String {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{}_{:x}_{:x}", prefix, ts, seq)
}

/// ISO-like monotonic timestamp string (UTC unix millis) for serialization metadata.
pub fn now_timestamp() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("unix_ms:{}", ms)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AssetKind {
    Video,
    Audio,
    Image,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: AssetKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<RationalTime>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_rate: Option<FrameRate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution: Option<(u32, u32)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_space: Option<ColorSpace>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derived_from: Option<String>,
    #[serde(default)]
    pub added_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ColorSpace {
    Rec709,
    DisplayP3,
    Rec2020Pq,
    Rec2020Hlg,
    SLog3,
    CLog,
    VLog,
    AppleLog,
    AcesCct,
    LinearWideGamut,
}

impl Default for ColorSpace {
    fn default() -> Self {
        Self::Rec709
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColorManagementSettings {
    pub working_space: ColorSpace,
    pub output_space: ColorSpace,
}

impl Default for ColorManagementSettings {
    fn default() -> Self {
        Self {
            working_space: ColorSpace::LinearWideGamut,
            output_space: ColorSpace::Rec709,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackKind {
    Video,
    Audio,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackRole {
    /// Primary or secondary media video/audio lane (`V1..Vn`, `A1..An`).
    Media,
    /// Adjustment layer lane sitting under overlays.
    AdjustmentUnder,
    /// Adjustment layer lane sitting over overlays.
    AdjustmentOver,
    /// Scenes Pro motion-graphics lane.
    Scene,
    /// Blur region lane.
    Blur,
    /// Graphic / image / sticker overlay lane.
    Graphic,
    /// Title / text overlay lane.
    Title,
}

impl Default for TrackRole {
    fn default() -> Self {
        Self::Media
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AudioBusKind {
    Master,
    Submix,
    Aux,
    Vca,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBus {
    pub id: String,
    pub name: String,
    pub kind: AudioBusKind,
    #[serde(default)]
    pub gain_db: f32,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loudness_target_lufs: Option<f32>,
    /// Preserves Briefcast's existing `MasterBus` / `AudioFx` DSP config cleanly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fx_json: Option<Value>,
}

impl AudioBus {
    pub fn default_master() -> Self {
        Self {
            id: "bus_master".to_string(),
            name: "Master".to_string(),
            kind: AudioBusKind::Master,
            gain_db: 0.0,
            muted: false,
            solo: false,
            loudness_target_lufs: None,
            fx_json: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform2D {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_one_f64")]
    pub scale_x: f64,
    #[serde(default = "default_one_f64")]
    pub scale_y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
    #[serde(default = "default_one_f64")]
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blend_mode: Option<String>,
}

fn default_one_f64() -> f64 {
    1.0
}

impl Default for Transform2D {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
            scale_x: 1.0,
            scale_y: 1.0,
            rotation_deg: 0.0,
            opacity: 1.0,
            blend_mode: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedRampStep {
    pub source_start: RationalTime,
    pub source_end: RationalTime,
    pub speed: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RetimeMode {
    Nearest,
    FrameBlend,
    OpticalFlow,
}

impl Default for RetimeMode {
    fn default() -> Self {
        Self::Nearest
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedCurve {
    #[serde(default = "default_one_f64")]
    pub constant: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ramp_json: Option<Value>,
    #[serde(default)]
    pub retime_mode: RetimeMode,
}

impl Default for SpeedCurve {
    fn default() -> Self {
        Self {
            constant: 1.0,
            ramp_json: None,
            retime_mode: RetimeMode::Nearest,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionSpec {
    #[serde(rename = "type")]
    pub transition_type: String,
    pub duration: RationalTime,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look_json: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ItemPayload {
    MediaVideo {
        source_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        asset_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_duration: Option<RationalTime>,
        #[serde(default)]
        muted: bool,
        #[serde(default = "default_one_f64")]
        volume: f64,
        #[serde(default)]
        flip_horizontal: bool,
        /// Full v1/v2 effect & grading bag (colorFilter, grade, crop, kenBurns, stabilize,
        /// fx, videoPolish, chromaKey, mask, cutout, shape, cornerRadius, fadeIn, fadeOut, etc.).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    MediaAudio {
        source_path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        asset_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_duration: Option<RationalTime>,
        #[serde(default = "default_one_f64")]
        volume: f64,
        #[serde(default)]
        muted: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fade_in: Option<RationalTime>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fade_out: Option<RationalTime>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        label: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    CompoundTimeline {
        timeline_id: String,
        name: String,
    },
    MulticamAngle {
        multicam_id: String,
        active_angle: usize,
    },
    TitleText {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    GraphicImage {
        src: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    Adjustment {
        placement: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    BlurRegion {
        intensity: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        properties: Option<Value>,
    },
    StageScene {
        scene_id: String,
        scene_json: Value,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackItem {
    pub id: String,
    pub timeline_range: TimeRange,
    #[serde(default)]
    pub source_in: RationalTime,
    #[serde(default)]
    pub speed: SpeedCurve,
    #[serde(default)]
    pub transform: Transform2D,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link_group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_in: Option<TransitionSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition_out: Option<TransitionSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keyframes_json: Option<Value>,
    pub payload: ItemPayload,
}

impl TrackItem {
    /// Duration consumed in the underlying source media for this item's timeline span.
    pub fn source_span(&self) -> RationalTime {
        let rate = self.speed.constant.clamp(0.05, 64.0);
        let ticks = (self.timeline_range.duration.ticks as f64 * rate).round() as i64;
        RationalTime::from_ticks(ticks.max(0))
    }

    pub fn source_out(&self) -> RationalTime {
        self.source_in.saturating_add(self.source_span())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    #[serde(default)]
    pub role: TrackRole,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub solo: bool,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default = "default_true")]
    pub sync_lock: bool,
    #[serde(default = "default_true")]
    pub auto_select: bool,
    #[serde(default = "default_bus_master")]
    pub bus_id: String,
    #[serde(default)]
    pub volume_db: f32,
    #[serde(default)]
    pub pan: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fx_json: Option<Value>,
    #[serde(default)]
    pub items: Vec<TrackItem>,
}

fn default_true() -> bool {
    true
}

fn default_bus_master() -> String {
    "bus_master".to_string()
}

impl Track {
    pub fn new(id: impl Into<String>, name: impl Into<String>, kind: TrackKind, role: TrackRole) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            kind,
            role,
            muted: false,
            solo: false,
            locked: false,
            hidden: false,
            sync_lock: true,
            auto_select: true,
            bus_id: default_bus_master(),
            volume_db: 0.0,
            pan: 0.0,
            fx_json: None,
            items: Vec::new(),
        }
    }

    /// Keep track items sorted by timeline start.
    pub fn sort_items(&mut self) {
        self.items
            .sort_by_key(|item| (item.timeline_range.start.ticks(), item.timeline_range.end().ticks()));
    }

    pub fn duration(&self) -> RationalTime {
        self.items
            .iter()
            .map(|i| i.timeline_range.end())
            .max()
            .unwrap_or(RationalTime::ZERO)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMarker {
    pub id: String,
    pub time: RationalTime,
    pub label: String,
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineChapter {
    pub id: String,
    pub source_path: String,
    pub source_time: RationalTime,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    pub id: String,
    pub name: String,
    pub frame_rate: FrameRate,
    pub resolution: (u32, u32),
    pub sample_rate: u32,
    pub video_tracks: Vec<Track>,
    pub audio_tracks: Vec<Track>,
    pub audio_buses: Vec<AudioBus>,
    #[serde(default)]
    pub markers: Vec<TimelineMarker>,
    #[serde(default)]
    pub chapters: Vec<TimelineChapter>,
    /// Preserved v1 timeline-wide metadata (captions, screenStyle, pointerStyle, keystrokeStyle,
    /// canvas, edgeTransitions, cutSounds, primaryDuration, primarySourcePath).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_json: Option<Value>,
}

impl Timeline {
    pub fn new(name: impl Into<String>, frame_rate: FrameRate, resolution: (u32, u32)) -> Self {
        Self {
            id: new_id("tl"),
            name: name.into(),
            frame_rate,
            resolution,
            sample_rate: 48_000,
            video_tracks: vec![Track::new("v1", "V1", TrackKind::Video, TrackRole::Media)],
            audio_tracks: vec![Track::new("a1", "A1", TrackKind::Audio, TrackRole::Media)],
            audio_buses: vec![AudioBus::default_master()],
            markers: Vec::new(),
            chapters: Vec::new(),
            metadata_json: None,
        }
    }

    pub fn duration(&self) -> RationalTime {
        self.video_tracks
            .iter()
            .chain(self.audio_tracks.iter())
            .map(Track::duration)
            .max()
            .unwrap_or(RationalTime::ZERO)
    }

    pub fn all_tracks(&self) -> impl Iterator<Item = &Track> {
        self.video_tracks.iter().chain(self.audio_tracks.iter())
    }

    pub fn all_tracks_mut(&mut self) -> impl Iterator<Item = &mut Track> {
        self.video_tracks.iter_mut().chain(self.audio_tracks.iter_mut())
    }

    pub fn track(&self, track_id: &str) -> Option<&Track> {
        self.all_tracks().find(|t| t.id == track_id)
    }

    pub fn track_mut(&mut self, track_id: &str) -> Option<&mut Track> {
        self.all_tracks_mut().find(|t| t.id == track_id)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSnapshot {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub timeline: Timeline,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectV2 {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
    pub color_management: ColorManagementSettings,
    pub assets: BTreeMap<String, MediaAsset>,
    pub timelines: BTreeMap<String, Timeline>,
    pub active_timeline_id: String,
    #[serde(default)]
    pub motion_tracks_json: Vec<Value>,
    #[serde(default)]
    pub snapshots: Vec<ProjectSnapshot>,
    /// Legacy v1 snapshots preserved untouched if migrated from `.edits.json`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub legacy_snapshots_json: Vec<Value>,
}

impl ProjectV2 {
    pub fn new(name: impl Into<String>, frame_rate: FrameRate, resolution: (u32, u32)) -> Self {
        let now = now_timestamp();
        let timeline = Timeline::new("Main Timeline", frame_rate, resolution);
        let active_id = timeline.id.clone();
        let mut timelines = BTreeMap::new();
        timelines.insert(active_id.clone(), timeline);
        Self {
            schema_version: SCHEMA_VERSION,
            id: new_id("proj"),
            name: name.into(),
            created_at: now.clone(),
            updated_at: now,
            color_management: ColorManagementSettings::default(),
            assets: BTreeMap::new(),
            timelines,
            active_timeline_id: active_id,
            motion_tracks_json: Vec::new(),
            snapshots: Vec::new(),
            legacy_snapshots_json: Vec::new(),
        }
    }

    pub fn active_timeline(&self) -> Option<&Timeline> {
        self.timelines.get(&self.active_timeline_id)
    }

    pub fn active_timeline_mut(&mut self) -> Option<&mut Timeline> {
        self.timelines.get_mut(&self.active_timeline_id)
    }
}
