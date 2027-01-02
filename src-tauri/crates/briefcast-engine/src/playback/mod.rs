//! Stage 1 Playback Engine: DaVinci Resolve–style J/K/L variable-speed shuttle,
//! audio-sample-driven master clock, A/V sync math, and multitrack frame scheduling
//! with directional lookahead prefetch planning.

use crate::schema::{ItemPayload, Timeline, TrackKind};
use crate::time::{FrameRate, RationalTime};
use serde::{Deserialize, Serialize};

/// Supported J/K/L shuttle speeds (0.0 = paused).
pub const SHUTTLE_SPEEDS: &[f64] = &[-8.0, -4.0, -2.0, -1.0, -0.5, 0.0, 0.5, 1.0, 2.0, 4.0, 8.0];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShuttleAction {
    /// J: reverse (or double reverse speed up to -8x; if playing forward, drops to -1x).
    Reverse,
    /// K: stop immediately.
    Stop,
    /// L: forward (or double forward speed up to +8x; if playing reverse, flips to +1x).
    Forward,
    /// Space: toggle between 0x and 1x.
    TogglePlay,
    /// Step by N frames (e.g. Left/Right arrow or K+J / K+L slow step).
    StepFrames { frames: i64 },
    /// Seek directly to a rational timestamp (scrubbing).
    Seek { ticks: i64 },
    /// Set In/Out loop points (`I`, `O`, `Alt+X` to clear).
    SetIn { ticks: Option<i64> },
    SetOut { ticks: Option<i64> },
    ToggleLoop,
}

/// Authoritative transport + master audio clock state for one editing session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackState {
    pub playhead_ticks: i64,
    pub speed: f64,
    pub is_playing: bool,
    pub audio_scrubbing: bool,
    pub loop_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_point_ticks: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub out_point_ticks: Option<i64>,
    pub drop_frame_timecode: bool,
}

impl Default for PlaybackState {
    fn default() -> Self {
        Self {
            playhead_ticks: 0,
            speed: 0.0,
            is_playing: false,
            audio_scrubbing: true,
            loop_enabled: false,
            in_point_ticks: None,
            out_point_ticks: None,
            drop_frame_timecode: false,
        }
    }
}

impl PlaybackState {
    pub fn apply_action(&mut self, action: ShuttleAction, fps: FrameRate, duration: RationalTime) {
        let max_ticks = duration.ticks().max(0);
        match action {
            ShuttleAction::Stop => {
                self.speed = 0.0;
                self.is_playing = false;
            }
            ShuttleAction::TogglePlay => {
                if self.is_playing {
                    self.speed = 0.0;
                    self.is_playing = false;
                } else {
                    self.speed = 1.0;
                    self.is_playing = true;
                }
            }
            ShuttleAction::Forward => {
                self.speed = match self.speed {
                    s if s <= 0.0 => 1.0,
                    s if s < 1.5 => 2.0,
                    s if s < 3.0 => 4.0,
                    _ => 8.0,
                };
                self.is_playing = true;
            }
            ShuttleAction::Reverse => {
                self.speed = match self.speed {
                    s if s >= 0.0 => -1.0,
                    s if s > -1.5 => -2.0,
                    s if s > -3.0 => -4.0,
                    _ => -8.0,
                };
                self.is_playing = true;
            }
            ShuttleAction::StepFrames { frames } => {
                self.speed = 0.0;
                self.is_playing = false;
                let cur = RationalTime::from_ticks(self.playhead_ticks).quantize_to_frame(fps);
                let next = (cur + RationalTime::from_frames(frames, fps))
                    .ticks()
                    .clamp(0, max_ticks);
                self.playhead_ticks = next;
            }
            ShuttleAction::Seek { ticks } => {
                self.playhead_ticks = ticks.clamp(0, max_ticks);
            }
            ShuttleAction::SetIn { ticks } => {
                self.in_point_ticks = ticks.map(|t| t.clamp(0, max_ticks));
            }
            ShuttleAction::SetOut { ticks } => {
                self.out_point_ticks = ticks.map(|t| t.clamp(0, max_ticks));
            }
            ShuttleAction::ToggleLoop => {
                self.loop_enabled = !self.loop_enabled;
            }
        }
    }

    /// Advances the master clock by `sample_count` output audio samples at `sample_rate` Hz.
    /// Returns the new playhead timestamp (wrapping cleanly when In/Out loop is enabled).
    pub fn advance_by_audio_samples(
        &mut self,
        sample_count: i64,
        sample_rate: u32,
        duration: RationalTime,
    ) -> RationalTime {
        if !self.is_playing || self.speed.abs() < 1e-6 {
            return RationalTime::from_ticks(self.playhead_ticks);
        }
        let base_ticks = RationalTime::from_samples(sample_count, sample_rate).ticks();
        let delta = (base_ticks as f64 * self.speed).round() as i64;
        let lo = self.in_point_ticks.unwrap_or(0).max(0);
        let hi = self
            .out_point_ticks
            .unwrap_or(duration.ticks())
            .clamp(lo, duration.ticks().max(0));

        let next = self.playhead_ticks.saturating_add(delta);
        if next >= hi && self.speed > 0.0 {
            if self.loop_enabled && hi > lo {
                self.playhead_ticks = lo;
            } else {
                self.playhead_ticks = hi;
                self.speed = 0.0;
                self.is_playing = false;
            }
        } else if next <= lo && self.speed < 0.0 {
            if self.loop_enabled && hi > lo {
                self.playhead_ticks = hi;
            } else {
                self.playhead_ticks = lo;
                self.speed = 0.0;
                self.is_playing = false;
            }
        } else {
            self.playhead_ticks = next.clamp(0, duration.ticks().max(0));
        }
        RationalTime::from_ticks(self.playhead_ticks)
    }

    pub fn smpte(&self, fps: FrameRate) -> String {
        RationalTime::from_ticks(self.playhead_ticks).to_smpte(fps, self.drop_frame_timecode)
    }
}

/// One active layer that must be decoded/composited at a scheduled timeline frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledLayer {
    pub track_id: String,
    pub track_kind: TrackKind,
    pub item_id: String,
    pub source_path: Option<String>,
    pub source_time_ticks: i64,
    pub local_time_ticks: i64,
    pub opacity: f64,
    pub muted: bool,
}

/// Complete multitrack evaluation plan for one display frame + directional lookahead prefetch list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FramePlaybackPlan {
    pub timeline_ticks: i64,
    pub frame_index: i64,
    pub smpte: String,
    pub active_video_layers: Vec<ScheduledLayer>,
    pub active_audio_layers: Vec<ScheduledLayer>,
    /// Next N frame timestamps to prefetch into `FrameCache` along the current shuttle direction.
    pub prefetch_ticks: Vec<i64>,
}

/// Evaluates `timeline` at `state.playhead_ticks` to produce the ordered bottom-to-top video
/// compositing stack, active audio layers, and directional lookahead frames.
pub fn schedule_frame_plan(
    timeline: &Timeline,
    state: &PlaybackState,
    lookahead_frames: usize,
) -> FramePlaybackPlan {
    let fps = timeline.frame_rate;
    let at = RationalTime::from_ticks(state.playhead_ticks).quantize_to_frame(fps);
    let mut active_video_layers = Vec::new();
    let mut active_audio_layers = Vec::new();

    for track in &timeline.video_tracks {
        if track.hidden {
            continue;
        }
        for item in &track.items {
            if item.timeline_range.contains(at) {
                let local = at - item.timeline_range.start;
                let rate = item.speed.constant.clamp(0.05, 64.0);
                let src_offset = RationalTime::from_ticks((local.ticks() as f64 * rate).round() as i64);
                let src_time = item.source_in + src_offset;
                let (source_path, muted) = match &item.payload {
                    ItemPayload::MediaVideo { source_path, muted, .. } => (Some(source_path.clone()), *muted),
                    ItemPayload::GraphicImage { src, .. } => (Some(src.clone()), true),
                    _ => (None, true),
                };
                active_video_layers.push(ScheduledLayer {
                    track_id: track.id.clone(),
                    track_kind: TrackKind::Video,
                    item_id: item.id.clone(),
                    source_path,
                    source_time_ticks: src_time.ticks(),
                    local_time_ticks: local.ticks(),
                    opacity: item.transform.opacity,
                    muted,
                });
            }
        }
    }

    let any_solo = timeline.audio_tracks.iter().any(|t| t.solo);
    for track in &timeline.audio_tracks {
        let track_silenced = track.muted || (any_solo && !track.solo);
        for item in &track.items {
            if item.timeline_range.contains(at) {
                let local = at - item.timeline_range.start;
                let rate = item.speed.constant.clamp(0.05, 64.0);
                let src_offset = RationalTime::from_ticks((local.ticks() as f64 * rate).round() as i64);
                let src_time = item.source_in + src_offset;
                let (source_path, item_muted) = match &item.payload {
                    ItemPayload::MediaAudio { source_path, muted, .. } => (Some(source_path.clone()), *muted),
                    _ => (None, true),
                };
                active_audio_layers.push(ScheduledLayer {
                    track_id: track.id.clone(),
                    track_kind: TrackKind::Audio,
                    item_id: item.id.clone(),
                    source_path,
                    source_time_ticks: src_time.ticks(),
                    local_time_ticks: local.ticks(),
                    opacity: 1.0,
                    muted: track_silenced || item_muted,
                });
            }
        }
    }

    let dir: i64 = if state.speed < 0.0 { -1 } else { 1 };
    let stride = state.speed.abs().round().max(1.0) as i64;
    let max_ticks = timeline.duration().ticks().max(0);
    let mut prefetch_ticks = Vec::with_capacity(lookahead_frames);
    for step in 1..=(lookahead_frames as i64) {
        let candidate = at + RationalTime::from_frames(dir * step * stride, fps);
        if candidate.ticks() >= 0 && candidate.ticks() <= max_ticks {
            prefetch_ticks.push(candidate.ticks());
        }
    }

    FramePlaybackPlan {
        timeline_ticks: at.ticks(),
        frame_index: at.to_frames_floor(fps),
        smpte: at.to_smpte(fps, state.drop_frame_timecode),
        active_video_layers,
        active_audio_layers,
        prefetch_ticks,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{SpeedCurve, TrackItem, Transform2D};
    use crate::time::TimeRange;

    #[test]
    fn jkl_shuttle_accelerates_and_reverses_like_resolve() {
        let fps = FrameRate::FPS_30;
        let dur = RationalTime::from_seconds(60.0);
        let mut pb = PlaybackState::default();

        pb.apply_action(ShuttleAction::Forward, fps, dur);
        assert_eq!(pb.speed, 1.0);
        pb.apply_action(ShuttleAction::Forward, fps, dur);
        assert_eq!(pb.speed, 2.0);
        pb.apply_action(ShuttleAction::Forward, fps, dur);
        assert_eq!(pb.speed, 4.0);
        pb.apply_action(ShuttleAction::Forward, fps, dur);
        assert_eq!(pb.speed, 8.0);

        // Pressing J flips cleanly to -1x then doubles to -2x.
        pb.apply_action(ShuttleAction::Reverse, fps, dur);
        assert_eq!(pb.speed, -1.0);
        pb.apply_action(ShuttleAction::Reverse, fps, dur);
        assert_eq!(pb.speed, -2.0);

        // K halts playback immediately.
        pb.apply_action(ShuttleAction::Stop, fps, dur);
        assert!(!pb.is_playing);
        assert_eq!(pb.speed, 0.0);
    }

    #[test]
    fn master_clock_advances_sample_accurately_and_loops() {
        let dur = RationalTime::from_seconds(10.0);
        let mut pb = PlaybackState {
            playhead_ticks: RationalTime::from_seconds(2.0).ticks(),
            speed: 1.0,
            is_playing: true,
            loop_enabled: true,
            in_point_ticks: Some(RationalTime::from_seconds(2.0).ticks()),
            out_point_ticks: Some(RationalTime::from_seconds(3.0).ticks()),
            ..PlaybackState::default()
        };

        // 24,000 samples at 48 kHz = exactly 0.5 seconds.
        let t1 = pb.advance_by_audio_samples(24_000, 48_000, dur);
        assert!((t1.to_seconds() - 2.5).abs() < 1e-9);

        // Another 24,000 samples hits Out (3.0s) and loops cleanly back to In (2.0s).
        let t2 = pb.advance_by_audio_samples(24_000, 48_000, dur);
        assert!((t2.to_seconds() - 2.0).abs() < 1e-9);
    }

    #[test]
    fn scheduler_evaluates_multitrack_layers_and_lookahead() {
        let mut tl = Timeline::new("Main", FrameRate::FPS_30, (1920, 1080));
        tl.video_tracks[0].items.push(TrackItem {
            id: "v1_clip".into(),
            timeline_range: TimeRange::new(RationalTime::ZERO, RationalTime::from_seconds(5.0)),
            source_in: RationalTime::from_seconds(1.0),
            speed: SpeedCurve {
                constant: 2.0,
                ..SpeedCurve::default()
            },
            transform: Transform2D::default(),
            link_group_id: None,
            group_id: None,
            group_name: None,
            transition_in: None,
            transition_out: None,
            keyframes_json: None,
            payload: ItemPayload::MediaVideo {
                source_path: "/media/a.mp4".into(),
                asset_id: None,
                source_duration: None,
                muted: false,
                volume: 1.0,
                flip_horizontal: false,
                properties: None,
            },
        });

        let pb = PlaybackState {
            playhead_ticks: RationalTime::from_seconds(1.0).ticks(),
            speed: 2.0,
            is_playing: true,
            ..PlaybackState::default()
        };
        let plan = schedule_frame_plan(&tl, &pb, 4);
        assert_eq!(plan.active_video_layers.len(), 1);
        // 1.0s local * 2x speed + 1.0s source_in = 3.0s source time.
        assert!((RationalTime::from_ticks(plan.active_video_layers[0].source_time_ticks).to_seconds() - 3.0).abs() < 1e-6);
        assert_eq!(plan.prefetch_ticks.len(), 4);
    }
}
