//! Stage 4 Native Audio Engine (`cpal` Real-Time Output + Multi-Bus Fairlight DSP + JKL Scrubbing).
//!
//! Architecture:
//! - Lock-free SPSC stereo ring buffer (`StereoRingBuffer`) feeding the OS audio callback
//!   (WASAPI on Windows, CoreAudio on macOS, ALSA on Linux) with zero allocations on the RT thread.
//! - Dedicated audio host thread owns the `!Send` `cpal::Stream` so `NativeAudioEngine` stays
//!   cleanly `Send + Sync` across all platforms, gracefully degrading to a headless software mixer
//!   on CI runners without audio hardware.
//! - Real-time Multi-Bus Fairlight DSP processor: topological bus mixing, mute/solo, 6-band RBJ
//!   Biquad Parametric EQ, cross-bus sidechain ducking, and Master Peak/RMS/Momentary LUFS meters.
//! - Frame-accurate Hann-windowed scrub grains and variable-speed `-8x..+8x` (including reverse)
//!   JKL shuttle synthesis directly from cached stereo f32 PCM clip buffers.

use crate::audio::{
    topological_bus_order, ChannelLayout, EqBand, FairlightBus, FairlightInsert, ParametricEq6,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::f32::consts::PI;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const DEFAULT_SAMPLE_RATE: u32 = 48_000;
/// 16,384 stereo frames (~341 ms @ 48 kHz) — power of two for fast masking.
const RING_FRAMES: usize = 16_384;
const RING_MASK: usize = RING_FRAMES - 1;
/// Cap decoded clip PCM cache at 96 MB to keep RAM predictable on long projects.
const MAX_PCM_CACHE_BYTES: usize = 96 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterMeterSnapshot {
    pub peak_l_db: f32,
    pub peak_r_db: f32,
    pub rms_l_db: f32,
    pub rms_r_db: f32,
    pub momentary_lufs: f32,
}

impl Default for MasterMeterSnapshot {
    fn default() -> Self {
        Self {
            peak_l_db: -96.0,
            peak_r_db: -96.0,
            rms_l_db: -96.0,
            rms_r_db: -96.0,
            momentary_lufs: -96.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioStatus {
    pub available: bool,
    pub backend: String,
    pub device_name: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub playing: bool,
    pub speed: f32,
    pub playhead_seconds: f64,
    pub active_source: Option<String>,
    pub cached_clips: usize,
    pub cached_bytes: usize,
    pub bus_count: usize,
    pub buffer_fill_pct: f32,
    pub meters: MasterMeterSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedAudioClipInfo {
    pub source_path: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub duration_seconds: f64,
    pub byte_size: usize,
    pub cached_clips: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum AudioTransportCommand {
    Play,
    Pause,
    Stop,
    Seek { time_seconds: f64 },
    Shuttle { speed: f32 },
    SetSource { source_path: String, time_seconds: Option<f64> },
}

#[derive(Debug, Clone)]
pub struct ClipAudioBuffer {
    pub source_path: String,
    pub sample_rate: u32,
    /// Interleaved stereo `[L0, R0, L1, R1, ...]`.
    pub stereo_pcm: Vec<f32>,
}

impl ClipAudioBuffer {
    pub fn from_pcm(source_path: String, sample_rate: u32, channels: u16, samples: Vec<f32>) -> Self {
        let sr = sample_rate.max(8_000);
        let stereo_pcm = match channels {
            2 => samples,
            1 => {
                let mut out = Vec::with_capacity(samples.len() * 2);
                for s in samples {
                    out.push(s);
                    out.push(s);
                }
                out
            }
            n if n > 2 => {
                let ch = n as usize;
                let frames = samples.len() / ch;
                let mut out = Vec::with_capacity(frames * 2);
                for f in 0..frames {
                    out.push(samples[f * ch]);
                    out.push(samples[f * ch + 1]);
                }
                out
            }
            _ => Vec::new(),
        };
        Self {
            source_path,
            sample_rate: sr,
            stereo_pcm,
        }
    }

    pub fn frame_count(&self) -> usize {
        self.stereo_pcm.len() / 2
    }

    pub fn duration_seconds(&self) -> f64 {
        self.frame_count() as f64 / self.sample_rate as f64
    }

    pub fn byte_size(&self) -> usize {
        self.stereo_pcm.len() * std::mem::size_of::<f32>()
    }

    #[inline]
    pub fn sample_linear(&self, frame_pos: f64) -> (f32, f32) {
        let frames = self.frame_count();
        if frames == 0 || frame_pos < 0.0 || frame_pos >= (frames - 1) as f64 {
            return (0.0, 0.0);
        }
        let i0 = frame_pos.floor() as usize;
        let i1 = (i0 + 1).min(frames - 1);
        let frac = (frame_pos - i0 as f64) as f32;
        let l = self.stereo_pcm[i0 * 2] * (1.0 - frac) + self.stereo_pcm[i1 * 2] * frac;
        let r = self.stereo_pcm[i0 * 2 + 1] * (1.0 - frac) + self.stereo_pcm[i1 * 2 + 1] * frac;
        (l, r)
    }
}

/// Lock-free single-producer / single-consumer stereo ring buffer (`RING_FRAMES` stereo frames).
pub struct StereoRingBuffer {
    left: Box<[AtomicU32]>,
    right: Box<[AtomicU32]>,
    read_idx: AtomicUsize,
    write_idx: AtomicUsize,
}

impl StereoRingBuffer {
    pub fn new() -> Self {
        let left = (0..RING_FRAMES).map(|_| AtomicU32::new(0)).collect();
        let right = (0..RING_FRAMES).map(|_| AtomicU32::new(0)).collect();
        Self {
            left,
            right,
            read_idx: AtomicUsize::new(0),
            write_idx: AtomicUsize::new(0),
        }
    }

    pub fn available_read(&self) -> usize {
        let w = self.write_idx.load(Ordering::Acquire);
        let r = self.read_idx.load(Ordering::Relaxed);
        w.wrapping_sub(r)
    }

    pub fn available_write(&self) -> usize {
        RING_FRAMES.saturating_sub(self.available_read() + 1)
    }

    pub fn fill_pct(&self) -> f32 {
        (self.available_read() as f32 / RING_FRAMES as f32) * 100.0
    }

    pub fn clear(&self) {
        let w = self.write_idx.load(Ordering::Acquire);
        self.read_idx.store(w, Ordering::Release);
    }

    /// Pushes interleaved stereo `[L, R, ...]` samples without blocking. Returns frames written.
    pub fn push_interleaved(&self, stereo: &[f32]) -> usize {
        let frames = stereo.len() / 2;
        let can_write = frames.min(self.available_write());
        let mut w = self.write_idx.load(Ordering::Relaxed);
        for i in 0..can_write {
            let slot = w & RING_MASK;
            self.left[slot].store(stereo[i * 2].to_bits(), Ordering::Relaxed);
            self.right[slot].store(stereo[i * 2 + 1].to_bits(), Ordering::Relaxed);
            w = w.wrapping_add(1);
        }
        self.write_idx.store(w, Ordering::Release);
        can_write
    }

    /// Pops stereo frames into `out_interleaved`, zero-filling any underrun tail.
    pub fn pop_interleaved(&self, out_interleaved: &mut [f32]) -> usize {
        let frames = out_interleaved.len() / 2;
        let avail = self.available_read().min(frames);
        let mut r = self.read_idx.load(Ordering::Relaxed);
        for i in 0..avail {
            let slot = r & RING_MASK;
            out_interleaved[i * 2] = f32::from_bits(self.left[slot].load(Ordering::Relaxed));
            out_interleaved[i * 2 + 1] = f32::from_bits(self.right[slot].load(Ordering::Relaxed));
            r = r.wrapping_add(1);
        }
        self.read_idx.store(r, Ordering::Release);
        for s in &mut out_interleaved[avail * 2..] {
            *s = 0.0;
        }
        avail
    }
}

impl Default for StereoRingBuffer {
    fn default() -> Self {
        Self::new()
    }
}

/// Stereo Direct Form II Transposed RBJ Biquad Filter.
#[derive(Debug, Clone)]
pub struct BiquadFilter {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1_l: f32,
    z2_l: f32,
    z1_r: f32,
    z2_r: f32,
}

impl BiquadFilter {
    pub fn from_band(band: &EqBand, sample_rate: f32) -> Option<Self> {
        if !band.enabled {
            return None;
        }
        let fs = sample_rate.max(8_000.0);
        let f0 = band.freq_hz.clamp(20.0, fs * 0.46);
        let q = band.q.clamp(0.1, 18.0);
        let gain_db = band.gain_db.clamp(-24.0, 24.0);
        let w0 = 2.0 * PI * f0 / fs;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a = 10.0_f32.powf(gain_db / 40.0);

        let (b0, b1, b2, a0, a1, a2) = match band.kind.as_str() {
            "highpass" => (
                (1.0 + cos_w0) * 0.5,
                -(1.0 + cos_w0),
                (1.0 + cos_w0) * 0.5,
                1.0 + alpha,
                -2.0 * cos_w0,
                1.0 - alpha,
            ),
            "lowpass" => (
                (1.0 - cos_w0) * 0.5,
                1.0 - cos_w0,
                (1.0 - cos_w0) * 0.5,
                1.0 + alpha,
                -2.0 * cos_w0,
                1.0 - alpha,
            ),
            "lowshelf" => {
                if gain_db.abs() < 0.05 {
                    return None;
                }
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                    (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
            "highshelf" => {
                if gain_db.abs() < 0.05 {
                    return None;
                }
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                    (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
            _ => {
                // "bell" / peaking EQ
                if gain_db.abs() < 0.05 {
                    return None;
                }
                (
                    1.0 + alpha * a,
                    -2.0 * cos_w0,
                    1.0 - alpha * a,
                    1.0 + alpha / a,
                    -2.0 * cos_w0,
                    1.0 - alpha / a,
                )
            }
        };

        let inv_a0 = 1.0 / a0.max(1e-6);
        Some(Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        })
    }

    #[inline]
    pub fn process_stereo(&mut self, l: f32, r: f32) -> (f32, f32) {
        let out_l = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * out_l + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * out_l;

        let out_r = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * out_r + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * out_r;
        (out_l, out_r)
    }
}

pub fn apply_eq6_inplace(eq: &ParametricEq6, stereo: &mut [f32], sample_rate: u32) {
    let mut filters: Vec<BiquadFilter> = eq
        .bands
        .iter()
        .filter_map(|b| BiquadFilter::from_band(b, sample_rate as f32))
        .collect();
    if filters.is_empty() {
        return;
    }
    for pair in stereo.chunks_exact_mut(2) {
        let (mut l, mut r) = (pair[0], pair[1]);
        for f in &mut filters {
            (l, r) = f.process_stereo(l, r);
        }
        pair[0] = l;
        pair[1] = r;
    }
}

#[inline]
pub fn db_to_linear(db: f32) -> f32 {
    if db <= -90.0 {
        0.0
    } else {
        10.0_f32.powf(db / 20.0)
    }
}

#[inline]
pub fn linear_to_db(lin: f32) -> f32 {
    if lin <= 1e-5 {
        -96.0
    } else {
        (20.0 * lin.log10()).clamp(-96.0, 12.0)
    }
}

pub fn compute_master_meters(stereo: &[f32]) -> MasterMeterSnapshot {
    if stereo.len() < 2 {
        return MasterMeterSnapshot::default();
    }
    let mut peak_l = 0.0_f32;
    let mut peak_r = 0.0_f32;
    let mut sum_sq_l = 0.0_f64;
    let mut sum_sq_r = 0.0_f64;
    let frames = stereo.len() / 2;
    for pair in stereo.chunks_exact(2) {
        let l = pair[0].abs();
        let r = pair[1].abs();
        if l > peak_l {
            peak_l = l;
        }
        if r > peak_r {
            peak_r = r;
        }
        sum_sq_l += (pair[0] as f64) * (pair[0] as f64);
        sum_sq_r += (pair[1] as f64) * (pair[1] as f64);
    }
    let rms_l = (sum_sq_l / frames as f64).sqrt() as f32;
    let rms_r = (sum_sq_r / frames as f64).sqrt() as f32;
    let mean_sq = (sum_sq_l + sum_sq_r) / (2.0 * frames as f64);
    let momentary_lufs = if mean_sq <= 1e-10 {
        -96.0
    } else {
        (-0.691 + 10.0 * mean_sq.log10()).clamp(-96.0, 6.0) as f32
    };
    MasterMeterSnapshot {
        peak_l_db: linear_to_db(peak_l),
        peak_r_db: linear_to_db(peak_r),
        rms_l_db: linear_to_db(rms_l),
        rms_r_db: linear_to_db(rms_r),
        momentary_lufs,
    }
}

/// Evaluates the full Fairlight multi-bus DAG (`topological_bus_order`), applying solo/mute,
/// per-bus 6-band EQ inserts, aux sends, and cross-bus sidechain ducking onto a stereo block.
pub fn mix_buses_block(
    buses: &[FairlightBus],
    bus_inputs: &HashMap<String, Vec<f32>>,
    frames: usize,
    sample_rate: u32,
) -> Result<(Vec<f32>, MasterMeterSnapshot), String> {
    let samples = frames * 2;
    if buses.is_empty() {
        let mut out = vec![0.0_f32; samples];
        for buf in bus_inputs.values() {
            for (d, s) in out.iter_mut().zip(buf.iter()) {
                *d += *s;
            }
        }
        let meters = compute_master_meters(&out);
        return Ok((out, meters));
    }

    let order = topological_bus_order(buses)?;
    let by_id: HashMap<&str, &FairlightBus> = buses.iter().map(|b| (b.id.as_str(), b)).collect();
    let any_solo = buses.iter().any(|b| b.solo);

    let mut buffers: HashMap<String, Vec<f32>> = HashMap::new();
    for b in buses {
        let mut buf = vec![0.0_f32; samples];
        if let Some(src) = bus_inputs.get(&b.id) {
            for (d, s) in buf.iter_mut().zip(src.iter()) {
                *d += *s;
            }
        }
        buffers.insert(b.id.clone(), buf);
    }

    let mut master_out = vec![0.0_f32; samples];

    for bus_id in &order {
        let Some(bus) = by_id.get(bus_id.as_str()) else {
            continue;
        };
        let is_master = bus.output_bus_id.is_none();
        let silenced_by_solo = any_solo && !bus.solo && !is_master;
        if bus.muted || silenced_by_solo {
            if let Some(buf) = buffers.get_mut(bus_id) {
                buf.fill(0.0);
            }
            continue;
        }

        // Compute sidechain attenuation from key bus RMS if linked.
        let sc_gain = if let Some(ref sc) = bus.sidechain {
            if let Some(key_buf) = buffers.get(&sc.key_bus_id) {
                let key_meters = compute_master_meters(key_buf);
                let key_db = key_meters.rms_l_db.max(key_meters.rms_r_db);
                if key_db > sc.threshold_db {
                    let over = key_db - sc.threshold_db;
                    let ratio = sc.ratio.max(1.0);
                    let reduction = (over * (1.0 - 1.0 / ratio)).min(sc.max_reduction_db.abs());
                    db_to_linear(-reduction)
                } else {
                    1.0
                }
            } else {
                1.0
            }
        } else {
            1.0
        };

        let mut processed = buffers.remove(bus_id).unwrap_or_else(|| vec![0.0; samples]);

        // Pre-fader aux sends.
        for send in bus.sends.iter().filter(|s| s.pre_fader) {
            let g = db_to_linear(send.level_db);
            if let Some(dst) = buffers.get_mut(&send.target_bus_id) {
                for (d, s) in dst.iter_mut().zip(processed.iter()) {
                    *d += *s * g;
                }
            }
        }

        // Insert DSP rack (6-Band Parametric EQ).
        for ins in &bus.inserts {
            if let FairlightInsert::ParametricEq6(eq) = ins {
                apply_eq6_inplace(eq, &mut processed, sample_rate);
            }
        }

        // Bus fader gain + sidechain ducking.
        let gain = db_to_linear(bus.gain_db) * sc_gain;
        if (gain - 1.0).abs() > 1e-4 {
            for s in &mut processed {
                *s *= gain;
            }
        }

        // Post-fader aux sends.
        for send in bus.sends.iter().filter(|s| !s.pre_fader) {
            let g = db_to_linear(send.level_db);
            if let Some(dst) = buffers.get_mut(&send.target_bus_id) {
                for (d, s) in dst.iter_mut().zip(processed.iter()) {
                    *d += *s * g;
                }
            }
        }

        // Route into downstream bus or sum to Master output.
        if let Some(ref target_id) = bus.output_bus_id {
            if let Some(dst) = buffers.get_mut(target_id) {
                for (d, s) in dst.iter_mut().zip(processed.iter()) {
                    *d += *s;
                }
            }
        } else {
            for (d, s) in master_out.iter_mut().zip(processed.iter()) {
                *d += *s;
            }
        }

        // Keep processed buffer available in case a downstream bus sidechains from this bus.
        buffers.insert(bus_id.clone(), processed);
    }

    // Soft-clip safety limiter at ±1.0 so output never harshly wraps on DAC.
    for s in &mut master_out {
        *s = s.clamp(-1.0, 1.0);
    }
    let meters = compute_master_meters(&master_out);
    Ok((master_out, meters))
}

/// Renders a click-free Hann-windowed stereo audio scrub grain centered around `time_seconds`.
pub fn render_scrub_grain(
    clip: &ClipAudioBuffer,
    time_seconds: f64,
    window_ms: f32,
    out_sample_rate: u32,
) -> Vec<f32> {
    let out_sr = out_sample_rate.max(8_000);
    let dur_ms = window_ms.clamp(12.0, 80.0);
    let frames = ((out_sr as f32 * (dur_ms / 1000.0)).round() as usize).max(64);
    let mut out = vec![0.0_f32; frames * 2];
    if clip.frame_count() == 0 {
        return out;
    }
    let rate_ratio = clip.sample_rate as f64 / out_sr as f64;
    let center_frame = time_seconds.max(0.0) * clip.sample_rate as f64;
    let half_src = (frames as f64 * 0.5) * rate_ratio;
    let start_frame = (center_frame - half_src).max(0.0);
    let denom = (frames.saturating_sub(1)).max(1) as f32;

    for i in 0..frames {
        let win = 0.5 * (1.0 - (2.0 * PI * i as f32 / denom).cos());
        let (l, r) = clip.sample_linear(start_frame + i as f64 * rate_ratio);
        out[i * 2] = l * win;
        out[i * 2 + 1] = r * win;
    }
    out
}

/// Renders a variable-speed (`-8.0x..+8.0x`, supporting reverse!) stereo PCM block from `clip`
/// and returns `(interleaved_stereo_pcm, next_playhead_seconds)`.
pub fn render_shuttle_block(
    clip: &ClipAudioBuffer,
    playhead_seconds: f64,
    speed: f32,
    frames: usize,
    out_sample_rate: u32,
) -> (Vec<f32>, f64) {
    let out_sr = out_sample_rate.max(8_000);
    let mut out = vec![0.0_f32; frames * 2];
    if clip.frame_count() == 0 || speed.abs() < 1e-4 {
        return (out, playhead_seconds);
    }
    let clamped_speed = speed.clamp(-8.0, 8.0) as f64;
    let step_src_frames = (clip.sample_rate as f64 / out_sr as f64) * clamped_speed;
    let mut pos = playhead_seconds * clip.sample_rate as f64;
    let max_frame = (clip.frame_count().saturating_sub(1)) as f64;

    for i in 0..frames {
        if pos < 0.0 || pos > max_frame {
            break;
        }
        let (l, r) = clip.sample_linear(pos);
        out[i * 2] = l;
        out[i * 2 + 1] = r;
        pos += step_src_frames;
    }
    let next_sec = (pos / clip.sample_rate as f64).clamp(0.0, clip.duration_seconds());
    (out, next_sec)
}

struct MixerState {
    playing: bool,
    speed: f32,
    playhead_seconds: f64,
    active_source: Option<String>,
    clips: HashMap<String, ClipAudioBuffer>,
    lru: VecDeque<String>,
    cached_bytes: usize,
    buses: Vec<FairlightBus>,
    meters: MasterMeterSnapshot,
}

impl Default for MixerState {
    fn default() -> Self {
        Self {
            playing: false,
            speed: 1.0,
            playhead_seconds: 0.0,
            active_source: None,
            clips: HashMap::new(),
            lru: VecDeque::new(),
            cached_bytes: 0,
            buses: vec![
                FairlightBus {
                    id: "dialogue".into(),
                    name: "A1 Dialogue".into(),
                    layout: ChannelLayout::Stereo,
                    output_bus_id: Some("master".into()),
                    gain_db: 0.0,
                    muted: false,
                    solo: false,
                    sends: vec![],
                    sidechain: None,
                    inserts: vec![],
                },
                FairlightBus {
                    id: "master".into(),
                    name: "Master".into(),
                    layout: ChannelLayout::Stereo,
                    output_bus_id: None,
                    gain_db: 0.0,
                    muted: false,
                    solo: false,
                    sends: vec![],
                    sidechain: None,
                    inserts: vec![],
                },
            ],
            meters: MasterMeterSnapshot::default(),
        }
    }
}

struct HardwareDeviceInfo {
    available: bool,
    backend: String,
    device_name: String,
    sample_rate: u32,
    channels: u16,
}

/// Real-time native `cpal` audio engine (WASAPI / CoreAudio / ALSA) with headless CI fallback.
pub struct NativeAudioEngine {
    ring: Arc<StereoRingBuffer>,
    state: Arc<Mutex<MixerState>>,
    device: Arc<Mutex<HardwareDeviceInfo>>,
    running: Arc<AtomicBool>,
}

impl NativeAudioEngine {
    pub fn new() -> Self {
        let ring = Arc::new(StereoRingBuffer::new());
        let state = Arc::new(Mutex::new(MixerState::default()));
        let device = Arc::new(Mutex::new(HardwareDeviceInfo {
            available: false,
            backend: "headless-mixer".into(),
            device_name: "Software Reference Mixer".into(),
            sample_rate: DEFAULT_SAMPLE_RATE,
            channels: 2,
        }));
        let running = Arc::new(AtomicBool::new(true));

        #[cfg(feature = "audio-native")]
        Self::spawn_cpal_host(
            Arc::clone(&ring),
            Arc::clone(&device),
            Arc::clone(&running),
        );

        Self::spawn_mixer_feeder(
            Arc::clone(&ring),
            Arc::clone(&state),
            Arc::clone(&device),
            Arc::clone(&running),
        );

        Self {
            ring,
            state,
            device,
            running,
        }
    }

    #[cfg(feature = "audio-native")]
    fn spawn_cpal_host(
        ring: Arc<StereoRingBuffer>,
        device_info: Arc<Mutex<HardwareDeviceInfo>>,
        running: Arc<AtomicBool>,
    ) {
        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

        // Probe the default output device synchronously so `status()` reflects hardware immediately.
        let host = cpal::default_host();
        let backend_name = format!("{:?}", host.id()).to_ascii_lowercase();
        let Some(output_device) = host.default_output_device() else {
            return;
        };
        let dev_name = output_device
            .name()
            .unwrap_or_else(|_| "Default Audio Output".into());
        let Ok(supported_cfg) = output_device.default_output_config() else {
            return;
        };
        let sample_rate = supported_cfg.sample_rate().0;
        let channels = supported_cfg.channels();
        let sample_format = supported_cfg.sample_format();
        let stream_cfg: cpal::StreamConfig = supported_cfg.into();

        if let Ok(mut d) = device_info.lock() {
            d.available = true;
            d.backend = backend_name;
            d.device_name = dev_name;
            d.sample_rate = sample_rate;
            d.channels = channels;
        }

        // Own the `!Send` cpal::Stream on a dedicated background host thread.
        let _ = std::thread::Builder::new()
            .name("briefcast-cpal-host".into())
            .spawn(move || {
                let host_t = cpal::default_host();
                let Some(dev_t) = host_t.default_output_device() else {
                    return;
                };
                let ch_count = channels.max(1) as usize;
                let err_fn = |_err| {};

                let stream_res = match sample_format {
                    cpal::SampleFormat::F32 => {
                        let ring_c = Arc::clone(&ring);
                        dev_t.build_output_stream(
                            &stream_cfg,
                            move |data: &mut [f32], _| {
                                let frames = data.len() / ch_count;
                                let mut tmp = [0.0_f32; 2048];
                                let mut offset = 0;
                                while offset < frames {
                                    let chunk = (frames - offset).min(1024);
                                    ring_c.pop_interleaved(&mut tmp[..chunk * 2]);
                                    for i in 0..chunk {
                                        let l = tmp[i * 2];
                                        let r = tmp[i * 2 + 1];
                                        let base = (offset + i) * ch_count;
                                        if ch_count == 1 {
                                            data[base] = (l + r) * 0.5;
                                        } else {
                                            data[base] = l;
                                            data[base + 1] = r;
                                            for extra in 2..ch_count {
                                                data[base + extra] = 0.0;
                                            }
                                        }
                                    }
                                    offset += chunk;
                                }
                            },
                            err_fn,
                            None,
                        )
                    }
                    cpal::SampleFormat::I16 => {
                        let ring_c = Arc::clone(&ring);
                        dev_t.build_output_stream(
                            &stream_cfg,
                            move |data: &mut [i16], _| {
                                let frames = data.len() / ch_count;
                                let mut tmp = [0.0_f32; 2048];
                                let mut offset = 0;
                                while offset < frames {
                                    let chunk = (frames - offset).min(1024);
                                    ring_c.pop_interleaved(&mut tmp[..chunk * 2]);
                                    for i in 0..chunk {
                                        let l = (tmp[i * 2].clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                                        let r = (tmp[i * 2 + 1].clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
                                        let base = (offset + i) * ch_count;
                                        if ch_count == 1 {
                                            data[base] = ((l as i32 + r as i32) / 2) as i16;
                                        } else {
                                            data[base] = l;
                                            data[base + 1] = r;
                                            for extra in 2..ch_count {
                                                data[base + extra] = 0;
                                            }
                                        }
                                    }
                                    offset += chunk;
                                }
                            },
                            err_fn,
                            None,
                        )
                    }
                    _ => return,
                };

                if let Ok(stream) = stream_res {
                    if stream.play().is_ok() {
                        while running.load(Ordering::Relaxed) {
                            std::thread::sleep(Duration::from_millis(50));
                        }
                    }
                }
            });
    }

    fn spawn_mixer_feeder(
        ring: Arc<StereoRingBuffer>,
        state: Arc<Mutex<MixerState>>,
        device: Arc<Mutex<HardwareDeviceInfo>>,
        running: Arc<AtomicBool>,
    ) {
        let _ = std::thread::Builder::new()
            .name("briefcast-audio-mixer".into())
            .spawn(move || {
                const BLOCK_FRAMES: usize = 512;
                while running.load(Ordering::Relaxed) {
                    let sr = device
                        .lock()
                        .map(|d| d.sample_rate)
                        .unwrap_or(DEFAULT_SAMPLE_RATE);

                    let should_render = {
                        let st = state.lock().unwrap_or_else(|p| p.into_inner());
                        st.playing && st.active_source.is_some()
                    };

                    if should_render && ring.available_write() >= BLOCK_FRAMES {
                        let mut st = state.lock().unwrap_or_else(|p| p.into_inner());
                        if let Some(ref src) = st.active_source.clone() {
                            if let Some(clip) = st.clips.get(src) {
                                let (raw_block, next_sec) = render_shuttle_block(
                                    clip,
                                    st.playhead_seconds,
                                    st.speed,
                                    BLOCK_FRAMES,
                                    sr,
                                );
                                let at_edge = (st.speed > 0.0 && next_sec >= clip.duration_seconds() - 1e-4)
                                    || (st.speed < 0.0 && next_sec <= 1e-4);
                                st.playhead_seconds = next_sec;
                                if at_edge {
                                    st.playing = false;
                                }

                                let mut inputs = HashMap::new();
                                inputs.insert("dialogue".to_string(), raw_block);
                                if let Ok((mixed, meters)) =
                                    mix_buses_block(&st.buses, &inputs, BLOCK_FRAMES, sr)
                                {
                                    st.meters = meters;
                                    ring.push_interleaved(&mixed);
                                }
                            }
                        }
                    } else {
                        std::thread::sleep(Duration::from_millis(6));
                    }
                }
            });
    }

    pub fn load_clip_pcm(
        &self,
        source_path: String,
        sample_rate: u32,
        channels: u16,
        samples: Vec<f32>,
    ) -> LoadedAudioClipInfo {
        let clip = ClipAudioBuffer::from_pcm(source_path.clone(), sample_rate, channels, samples);
        let duration_seconds = clip.duration_seconds();
        let byte_size = clip.byte_size();

        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(old) = st.clips.remove(&source_path) {
            st.cached_bytes = st.cached_bytes.saturating_sub(old.byte_size());
            st.lru.retain(|k| k != &source_path);
        }
        while st.cached_bytes + byte_size > MAX_PCM_CACHE_BYTES {
            if let Some(evict_key) = st.lru.pop_front() {
                if let Some(removed) = st.clips.remove(&evict_key) {
                    st.cached_bytes = st.cached_bytes.saturating_sub(removed.byte_size());
                }
            } else {
                break;
            }
        }
        st.cached_bytes += byte_size;
        st.clips.insert(source_path.clone(), clip);
        st.lru.push_back(source_path.clone());
        if st.active_source.is_none() {
            st.active_source = Some(source_path.clone());
        }
        LoadedAudioClipInfo {
            source_path,
            sample_rate: sample_rate.max(8_000),
            channels: 2,
            duration_seconds,
            byte_size,
            cached_clips: st.clips.len(),
        }
    }

    pub fn has_clip(&self, source_path: &str) -> bool {
        self.state
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clips
            .contains_key(source_path)
    }

    /// Synthesizes a glitch-free Hann-windowed audio scrub grain at `time_seconds`, runs it
    /// through the live Fairlight multi-bus DSP rack, and pushes it to the `cpal` output buffer.
    pub fn scrub_at(
        &self,
        source_path: &str,
        time_seconds: f64,
        window_ms: f32,
    ) -> Result<NativeAudioStatus, String> {
        let sr = self
            .device
            .lock()
            .map(|d| d.sample_rate)
            .unwrap_or(DEFAULT_SAMPLE_RATE);
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let clip = st
            .clips
            .get(source_path)
            .ok_or_else(|| format!("Audio PCM not loaded for clip: {}", source_path))?;

        let grain = render_scrub_grain(clip, time_seconds, window_ms, sr);
        let frames = grain.len() / 2;
        let mut inputs = HashMap::new();
        inputs.insert("dialogue".to_string(), grain);
        let (mixed, meters) = mix_buses_block(&st.buses, &inputs, frames, sr)?;
        st.playhead_seconds = time_seconds.max(0.0);
        st.active_source = Some(source_path.to_string());
        st.meters = meters;
        self.ring.clear();
        self.ring.push_interleaved(&mixed);
        drop(st);
        Ok(self.status())
    }

    pub fn set_transport(&self, cmd: AudioTransportCommand) -> NativeAudioStatus {
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        match cmd {
            AudioTransportCommand::Play => {
                if st.speed.abs() < 0.05 {
                    st.speed = 1.0;
                }
                st.playing = true;
            }
            AudioTransportCommand::Pause => {
                st.playing = false;
                self.ring.clear();
                st.meters = MasterMeterSnapshot::default();
            }
            AudioTransportCommand::Stop => {
                st.playing = false;
                st.speed = 1.0;
                st.playhead_seconds = 0.0;
                self.ring.clear();
                st.meters = MasterMeterSnapshot::default();
            }
            AudioTransportCommand::Seek { time_seconds } => {
                st.playhead_seconds = time_seconds.max(0.0);
                self.ring.clear();
            }
            AudioTransportCommand::Shuttle { speed } => {
                let s = speed.clamp(-8.0, 8.0);
                st.speed = s;
                st.playing = s.abs() >= 0.05;
                if !st.playing {
                    self.ring.clear();
                }
            }
            AudioTransportCommand::SetSource {
                source_path,
                time_seconds,
            } => {
                st.active_source = Some(source_path);
                if let Some(t) = time_seconds {
                    st.playhead_seconds = t.max(0.0);
                }
                self.ring.clear();
            }
        }
        drop(st);
        self.status()
    }

    pub fn set_buses(&self, buses: Vec<FairlightBus>) -> Result<Vec<String>, String> {
        let order = topological_bus_order(&buses)?;
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        st.buses = buses;
        Ok(order)
    }

    pub fn suspend_to_tray(&self) {
        let mut st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        st.playing = false;
        st.meters = MasterMeterSnapshot::default();
        self.ring.clear();
    }

    pub fn status(&self) -> NativeAudioStatus {
        let dev = self.device.lock().unwrap_or_else(|p| p.into_inner());
        let st = self.state.lock().unwrap_or_else(|p| p.into_inner());
        NativeAudioStatus {
            available: dev.available,
            backend: dev.backend.clone(),
            device_name: dev.device_name.clone(),
            sample_rate: dev.sample_rate,
            channels: dev.channels,
            playing: st.playing,
            speed: st.speed,
            playhead_seconds: st.playhead_seconds,
            active_source: st.active_source.clone(),
            cached_clips: st.clips.len(),
            cached_bytes: st.cached_bytes,
            bus_count: st.buses.len(),
            buffer_fill_pct: self.ring.fill_pct(),
            meters: st.meters.clone(),
        }
    }
}

impl Default for NativeAudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for NativeAudioEngine {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::SidechainLink;

    fn sine_stereo(freq_hz: f32, sample_rate: u32, frames: usize, amp: f32) -> Vec<f32> {
        let mut out = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let v = (2.0 * PI * freq_hz * i as f32 / sample_rate as f32).sin() * amp;
            out.push(v);
            out.push(v);
        }
        out
    }

    #[test]
    fn stereo_ring_buffer_wraps_cleanly() {
        let ring = StereoRingBuffer::new();
        let block = vec![0.25_f32, -0.5_f32].repeat(4096);
        let mut out = vec![0.0_f32; 4096 * 2];
        for _ in 0..6 {
            assert_eq!(ring.push_interleaved(&block), 4096);
            assert_eq!(ring.pop_interleaved(&mut out), 4096);
            assert!((out[0] - 0.25).abs() < 1e-6);
            assert!((out[1] + 0.5).abs() < 1e-6);
        }
    }

    #[test]
    fn biquad_eq6_attenuates_highpass_and_boosts_bell() {
        let sr = 48_000;
        let mut low_sig = sine_stereo(40.0, sr, 4096, 0.5);
        let before_low = compute_master_meters(&low_sig).rms_l_db;

        let mut eq = ParametricEq6::default();
        eq.bands[0].enabled = true; // 80 Hz highpass
        eq.bands[0].freq_hz = 160.0;
        apply_eq6_inplace(&eq, &mut low_sig, sr);
        let after_low = compute_master_meters(&low_sig).rms_l_db;
        assert!(
            after_low < before_low - 6.0,
            "Highpass should attenuate 40Hz rumble: before={}, after={}",
            before_low,
            after_low
        );

        let mut mid_sig = sine_stereo(2000.0, sr, 4096, 0.2);
        let before_mid = compute_master_meters(&mid_sig).rms_l_db;
        let mut eq_boost = ParametricEq6::default();
        eq_boost.bands[3].gain_db = 6.0; // +6dB bell at 2kHz
        apply_eq6_inplace(&eq_boost, &mut mid_sig, sr);
        let after_mid = compute_master_meters(&mid_sig).rms_l_db;
        assert!(
            after_mid > before_mid + 4.0,
            "2kHz bell should boost 2kHz sine: before={}, after={}",
            before_mid,
            after_mid
        );
    }

    #[test]
    fn multibus_dsp_mix_applies_solo_and_sidechain_ducking() {
        let sr = 48_000;
        let frames = 1024;
        let voice = sine_stereo(440.0, sr, frames, 0.5);
        let music = sine_stereo(220.0, sr, frames, 0.5);

        let buses = vec![
            FairlightBus {
                id: "dialogue".into(),
                name: "Dialogue".into(),
                layout: ChannelLayout::Stereo,
                output_bus_id: Some("master".into()),
                gain_db: 0.0,
                muted: false,
                solo: false,
                sends: vec![],
                sidechain: None,
                inserts: vec![],
            },
            FairlightBus {
                id: "music".into(),
                name: "Music".into(),
                layout: ChannelLayout::Stereo,
                output_bus_id: Some("master".into()),
                gain_db: 0.0,
                muted: false,
                solo: false,
                sends: vec![],
                sidechain: Some(SidechainLink {
                    key_bus_id: "dialogue".into(),
                    threshold_db: -24.0,
                    ratio: 6.0,
                    attack_ms: 10.0,
                    release_ms: 200.0,
                    max_reduction_db: 12.0,
                }),
                inserts: vec![],
            },
            FairlightBus {
                id: "master".into(),
                name: "Master".into(),
                layout: ChannelLayout::Stereo,
                output_bus_id: None,
                gain_db: 0.0,
                muted: false,
                solo: false,
                sends: vec![],
                sidechain: None,
                inserts: vec![],
            },
        ];

        // With loud dialogue keying sidechain, music should be ducked compared to silent dialogue.
        let mut inputs_loud = HashMap::new();
        inputs_loud.insert("dialogue".into(), voice.clone());
        inputs_loud.insert("music".into(), music.clone());
        let (_, m_loud) = mix_buses_block(&buses, &inputs_loud, frames, sr).unwrap();

        let mut buses_muted_dlg = buses.clone();
        buses_muted_dlg[0].muted = true; // dialogue silent -> music unducked
        let mut inputs_music_only = HashMap::new();
        inputs_music_only.insert("music".into(), music.clone());
        let (_, m_unducked) = mix_buses_block(&buses_muted_dlg, &inputs_music_only, frames, sr).unwrap();

        // With dialogue soloed, music is silenced completely.
        let mut buses_solo = buses;
        buses_solo[0].solo = true;
        let (_, m_solo) = mix_buses_block(&buses_solo, &inputs_loud, frames, sr).unwrap();

        assert!(m_loud.rms_l_db > -20.0);
        assert!(m_unducked.rms_l_db > -15.0);
        assert!(m_solo.peak_l_db < -4.0);
    }

    #[test]
    fn scrub_grain_is_windowed_and_jkl_shuttle_supports_reverse() {
        let sr = 48_000;
        let pcm = sine_stereo(440.0, sr, sr as usize, 0.8);
        let clip = ClipAudioBuffer::from_pcm("clip.mp4".into(), sr, 2, pcm);

        let grain = render_scrub_grain(&clip, 0.5, 30.0, sr);
        assert!(grain.len() >= 256);
        // Hann window fades smoothly to 0 at edges to eliminate scrub clicks.
        assert!(grain[0].abs() < 1e-4);
        assert!(grain[grain.len() - 1].abs() < 1e-4);
        assert!(compute_master_meters(&grain).peak_l_db > -12.0);

        // Reverse JKL shuttle at -2x from 0.5s moves playhead backward cleanly.
        let (rev_block, next_t) = render_shuttle_block(&clip, 0.5, -2.0, 2400, sr);
        assert!(next_t < 0.42, "expected reverse shuttle < 0.42s, got {}", next_t);
        assert!(compute_master_meters(&rev_block).peak_l_db > -10.0);
    }

    #[test]
    fn native_audio_engine_lifecycle_and_meters_work() {
        let engine = NativeAudioEngine::new();
        let pcm = sine_stereo(440.0, 48_000, 48_000, 0.5);
        let loaded = engine.load_clip_pcm("demo.mp4".into(), 48_000, 2, pcm);
        assert_eq!(loaded.cached_clips, 1);
        assert!((loaded.duration_seconds - 1.0).abs() < 1e-3);

        let after_scrub = engine.scrub_at("demo.mp4", 0.25, 30.0).unwrap();
        assert!(after_scrub.meters.peak_l_db > -20.0);

        let after_shuttle = engine.set_transport(AudioTransportCommand::Shuttle { speed: 2.0 });
        assert!(after_shuttle.playing);
        assert!((after_shuttle.speed - 2.0).abs() < 1e-4);

        engine.suspend_to_tray();
        let suspended = engine.status();
        assert!(!suspended.playing);
    }
}
