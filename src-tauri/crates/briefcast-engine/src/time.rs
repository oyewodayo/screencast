//! Rational frame-exact timebase for Briefcast's editing engine.
//!
//! Uses `254_016_000_000` ticks per second — the industry-standard LCM that divides evenly
//! across every common video frame rate (23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120)
//! and audio sample rate (44.1 kHz, 48 kHz, 96 kHz, 192 kHz) with zero rounding drift.

use serde::{Deserialize, Serialize};
use std::ops::{Add, AddAssign, Neg, Sub, SubAssign};

/// 254,016,000,000 ticks per second (`2^8 * 3^2 * 5^3 * 7^2 * 11 * 13 * 1000` -> divisible by
/// 24, 25, 30, 48, 50, 60, 120, 24000/1001, 30000/1001, 60000/1001, 44100, 48000, 96000, 192000).
pub const TICKS_PER_SECOND: i64 = 254_016_000_000;

/// Rational frame rate (`num / den` frames per second).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRate {
    pub num: u32,
    pub den: u32,
}

impl FrameRate {
    pub const FPS_23_976: Self = Self { num: 24_000, den: 1001 };
    pub const FPS_24: Self = Self { num: 24, den: 1 };
    pub const FPS_25: Self = Self { num: 25, den: 1 };
    pub const FPS_29_97: Self = Self { num: 30_000, den: 1001 };
    pub const FPS_30: Self = Self { num: 30, den: 1 };
    pub const FPS_48: Self = Self { num: 48, den: 1 };
    pub const FPS_50: Self = Self { num: 50, den: 1 };
    pub const FPS_59_94: Self = Self { num: 60_000, den: 1001 };
    pub const FPS_60: Self = Self { num: 60, den: 1 };
    pub const FPS_120: Self = Self { num: 120, den: 1 };

    pub fn new(num: u32, den: u32) -> Self {
        Self {
            num: num.max(1),
            den: den.max(1),
        }
    }

    pub fn as_f64(self) -> f64 {
        self.num as f64 / self.den.max(1) as f64
    }

    /// Exact tick duration of one video frame.
    pub fn ticks_per_frame(self) -> i64 {
        let num = self.num.max(1) as i128;
        let den = self.den.max(1) as i128;
        ((TICKS_PER_SECOND as i128 * den + num / 2) / num) as i64
    }

    /// True for NTSC 29.97 or 59.94 where SMPTE drop-frame timecode is defined.
    pub fn supports_drop_frame(self) -> bool {
        (self.num == 30_000 && self.den == 1001) || (self.num == 60_000 && self.den == 1001)
    }

    /// Nominal integer frames per second (e.g., 30 for 29.97, 60 for 59.94).
    pub fn nominal_fps(self) -> i64 {
        self.as_f64().round().max(1.0) as i64
    }
}

impl Default for FrameRate {
    fn default() -> Self {
        Self::FPS_30
    }
}

/// Exact timeline or media timestamp measured in `TICKS_PER_SECOND`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RationalTime {
    pub ticks: i64,
}

impl RationalTime {
    pub const ZERO: Self = Self { ticks: 0 };

    #[inline]
    pub const fn from_ticks(ticks: i64) -> Self {
        Self { ticks }
    }

    #[inline]
    pub const fn ticks(self) -> i64 {
        self.ticks
    }

    /// Convert floating-point seconds (from IPC or legacy v1 sidecars) into ticks.
    pub fn from_seconds(seconds: f64) -> Self {
        if !seconds.is_finite() {
            return Self::ZERO;
        }
        Self {
            ticks: (seconds * TICKS_PER_SECOND as f64).round() as i64,
        }
    }

    /// Convert ticks into floating-point seconds for UI display / legacy export boundaries.
    #[inline]
    pub fn to_seconds(self) -> f64 {
        self.ticks as f64 / TICKS_PER_SECOND as f64
    }

    /// Exact duration of `frames` frames at `fps`.
    pub fn from_frames(frames: i64, fps: FrameRate) -> Self {
        Self {
            ticks: frames.saturating_mul(fps.ticks_per_frame()),
        }
    }

    /// Frame index containing this timestamp (floor division).
    pub fn to_frames_floor(self, fps: FrameRate) -> i64 {
        let tpf = fps.ticks_per_frame().max(1);
        self.ticks.div_euclid(tpf)
    }

    /// Nearest frame index to this timestamp.
    pub fn to_frames_round(self, fps: FrameRate) -> i64 {
        let tpf = fps.ticks_per_frame().max(1);
        if self.ticks >= 0 {
            (self.ticks + tpf / 2) / tpf
        } else {
            (self.ticks - tpf / 2) / tpf
        }
    }

    /// Snap this timestamp to the nearest exact frame boundary of `fps`.
    pub fn quantize_to_frame(self, fps: FrameRate) -> Self {
        Self::from_frames(self.to_frames_round(fps), fps)
    }

    /// Exact timestamp from an audio sample offset at `sample_rate` Hz.
    pub fn from_samples(samples: i64, sample_rate: u32) -> Self {
        let sr = sample_rate.max(1) as i128;
        let ticks = (samples as i128 * TICKS_PER_SECOND as i128) / sr;
        Self { ticks: ticks as i64 }
    }

    /// Audio sample offset at `sample_rate` Hz (rounded to nearest sample).
    pub fn to_samples(self, sample_rate: u32) -> i64 {
        let sr = sample_rate.max(1) as i128;
        let num = self.ticks as i128 * sr;
        let denom = TICKS_PER_SECOND as i128;
        if num >= 0 {
            ((num + denom / 2) / denom) as i64
        } else {
            ((num - denom / 2) / denom) as i64
        }
    }

    #[inline]
    pub fn clamp_non_negative(self) -> Self {
        Self {
            ticks: self.ticks.max(0),
        }
    }

    #[inline]
    pub fn saturating_add(self, rhs: Self) -> Self {
        Self {
            ticks: self.ticks.saturating_add(rhs.ticks),
        }
    }

    #[inline]
    pub fn saturating_sub(self, rhs: Self) -> Self {
        Self {
            ticks: self.ticks.saturating_sub(rhs.ticks),
        }
    }

    /// Format as SMPTE timecode (`HH:MM:SS:FF` for non-drop-frame, `HH:MM:SS;FF` for drop-frame).
    pub fn to_smpte(self, fps: FrameRate, drop_frame: bool) -> String {
        let neg = self.ticks < 0;
        let abs_time = Self::from_ticks(self.ticks.saturating_abs());
        let total_frames = abs_time.to_frames_floor(fps);
        let nominal = fps.nominal_fps();
        let use_df = drop_frame && fps.supports_drop_frame();

        let display_frames = if use_df {
            // Standard SMPTE drop-frame adjustment: drop 2 frame numbers (at 29.97) or 4 (at 59.94)
            // at the start of every minute except every 10th minute.
            let drop_per_min = if nominal >= 60 { 4 } else { 2 };
            let frames_per_min = nominal * 60 - drop_per_min;
            let frames_per_10min = frames_per_min * 10 + drop_per_min;
            let d = total_frames / frames_per_10min;
            let m = total_frames % frames_per_10min;
            let extra = if m < drop_per_min {
                0
            } else {
                drop_per_min * ((m - drop_per_min) / frames_per_min)
            };
            total_frames + drop_per_min * 9 * d + extra
        } else {
            total_frames
        };

        let ff = display_frames % nominal;
        let total_secs = display_frames / nominal;
        let ss = total_secs % 60;
        let mm = (total_secs / 60) % 60;
        let hh = total_secs / 3600;
        let sep = if use_df { ';' } else { ':' };
        if neg {
            format!("-{:02}:{:02}:{:02}{}{:02}", hh, mm, ss, sep, ff)
        } else {
            format!("{:02}:{:02}:{:02}{}{:02}", hh, mm, ss, sep, ff)
        }
    }
}

impl Add for RationalTime {
    type Output = Self;
    fn add(self, rhs: Self) -> Self::Output {
        Self {
            ticks: self.ticks + rhs.ticks,
        }
    }
}

impl AddAssign for RationalTime {
    fn add_assign(&mut self, rhs: Self) {
        self.ticks += rhs.ticks;
    }
}

impl Sub for RationalTime {
    type Output = Self;
    fn sub(self, rhs: Self) -> Self::Output {
        Self {
            ticks: self.ticks - rhs.ticks,
        }
    }
}

impl SubAssign for RationalTime {
    fn sub_assign(&mut self, rhs: Self) {
        self.ticks -= rhs.ticks;
    }
}

impl Neg for RationalTime {
    type Output = Self;
    fn neg(self) -> Self::Output {
        Self { ticks: -self.ticks }
    }
}

/// Half-open `[start, start + duration)` interval in rational ticks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeRange {
    pub start: RationalTime,
    pub duration: RationalTime,
}

impl TimeRange {
    pub fn new(start: RationalTime, duration: RationalTime) -> Self {
        Self {
            start,
            duration: duration.clamp_non_negative(),
        }
    }

    pub fn from_start_end(start: RationalTime, end: RationalTime) -> Self {
        Self {
            start,
            duration: (end - start).clamp_non_negative(),
        }
    }

    #[inline]
    pub fn end(self) -> RationalTime {
        self.start.saturating_add(self.duration)
    }

    #[inline]
    pub fn is_empty(self) -> bool {
        self.duration.ticks <= 0
    }

    #[inline]
    pub fn contains(self, t: RationalTime) -> bool {
        t >= self.start && t < self.end()
    }

    #[inline]
    pub fn overlaps(self, other: Self) -> bool {
        self.start < other.end() && other.start < self.end()
    }

    pub fn intersect(self, other: Self) -> Option<Self> {
        let start = self.start.max(other.start);
        let end = self.end().min(other.end());
        if end > start {
            Some(Self::from_start_end(start, end))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ticks_per_second_divides_standard_video_and_audio_rates_exactly() {
        let video_rates = [
            FrameRate::FPS_23_976,
            FrameRate::FPS_24,
            FrameRate::FPS_25,
            FrameRate::FPS_29_97,
            FrameRate::FPS_30,
            FrameRate::FPS_48,
            FrameRate::FPS_50,
            FrameRate::FPS_59_94,
            FrameRate::FPS_60,
            FrameRate::FPS_120,
        ];
        for fps in video_rates {
            let num = fps.num as i128;
            let den = fps.den as i128;
            assert_eq!(
                (TICKS_PER_SECOND as i128 * den) % num,
                0,
                "exact tick division failed for {}/{}",
                fps.num,
                fps.den
            );
            let tpf = fps.ticks_per_frame();
            assert_eq!(
                RationalTime::from_frames(fps.num as i64, fps).ticks(),
                TICKS_PER_SECOND * fps.den as i64
            );
            assert!(tpf > 0);
        }

        for sample_rate in [44_100i64, 48_000, 96_000, 192_000] {
            assert_eq!(
                TICKS_PER_SECOND % sample_rate,
                0,
                "exact tick division failed for audio rate {}",
                sample_rate
            );
        }
    }

    #[test]
    fn no_drift_over_ten_thousand_ntsc_frames() {
        let fps = FrameRate::FPS_29_97;
        let mut cursor = RationalTime::ZERO;
        let step = RationalTime::from_frames(1, fps);
        for _ in 0..30_000 {
            cursor += step;
        }
        assert_eq!(cursor.to_frames_floor(fps), 30_000);
        assert_eq!(cursor.ticks(), TICKS_PER_SECOND * 1001);
    }

    #[test]
    fn smpte_non_drop_and_drop_frame_formatting() {
        let t_ndf = RationalTime::from_frames(30 * 60 + 15, FrameRate::FPS_30);
        assert_eq!(t_ndf.to_smpte(FrameRate::FPS_30, false), "00:01:00:15");

        // At 29.97 DF, frame 1799 is 00:00:59;29 and frame 1800 skips ;00 and ;01 -> 00:01:00;02.
        let f1799 = RationalTime::from_frames(1799, FrameRate::FPS_29_97);
        let f1800 = RationalTime::from_frames(1800, FrameRate::FPS_29_97);
        assert_eq!(f1799.to_smpte(FrameRate::FPS_29_97, true), "00:00:59;29");
        assert_eq!(f1800.to_smpte(FrameRate::FPS_29_97, true), "00:01:00;02");

        // Every 10th minute does NOT drop frames: frame 17982 -> 00:10:00;00.
        let f_ten_min = RationalTime::from_frames(17_982, FrameRate::FPS_29_97);
        assert_eq!(f_ten_min.to_smpte(FrameRate::FPS_29_97, true), "00:10:00;00");
    }

    #[test]
    fn sample_round_trip_is_exact() {
        let t = RationalTime::from_samples(48_001, 48_000);
        assert_eq!(t.to_samples(48_000), 48_001);
        let t441 = RationalTime::from_samples(44_100 * 17 + 13, 44_100);
        assert_eq!(t441.to_samples(44_100), 44_100 * 17 + 13);
    }
}
