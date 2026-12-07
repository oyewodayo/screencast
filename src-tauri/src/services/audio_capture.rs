// services/audio_capture.rs
//
// Timestamped WASAPI audio capture - the microphone, or system/"what you hear" audio via loopback -
// written to a WAV whose timeline is pinned to the system's QPC clock, so recording.rs can line it
// up with the screen capture to the millisecond when it assembles the final file.
//
// Why the app captures audio itself instead of letting ffmpeg's dshow input do it: ffmpeg starts
// the mic and the screen at different moments and rebases each to zero independently, so the
// final file's sync depended on device start-up times - measured anywhere from 0.3s to 3.3s off
// depending on the recording mode. Here every WASAPI packet carries the QPC time its first sample
// was captured (IAudioCaptureClient::GetBuffer's u64QPCPosition), and the screen capture's frames
// are timed against the same clock (see recording/win.rs), so the two can be aligned exactly.
//
// The WAV timeline follows QPC, not just the count of samples received:
//   - loopback delivers no packets at all while nothing is playing; those stretches are written
//     as silence (the previous loopback capture simply skipped them, so system audio slid earlier
//     every time the speakers went quiet);
//   - a packet arriving more than DRIFT_TOLERANCE away from where QPC says it belongs (a glitch, a
//     discontinuity) re-anchors the writer by padding silence or dropping the overlap.
// Within that tolerance the device's own sample clock is trusted, and its slow drift against QPC
// is measured instead (AudioTimeline::effective_rate) and corrected with a resample at mux time,
// which is inaudible where a pad or drop would click.
//
// Capture is never paused: recording.rs cuts paused stretches out of the audio at mux time using
// the exact intervals the screen capture lost, so the two can't come out of a pause misaligned.
//
// Runs on its own OS thread because WASAPI/COM state is per-thread.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::thread::JoinHandle;

use hound::{SampleFormat, WavSpec, WavWriter};
use wasapi::{
    deinitialize, initialize_mta, AudioClient, AudioClientProperties, DeviceEnumerator, Direction,
    SampleType, StreamMode, StreamOption, WaveFormat,
};

pub const SAMPLE_RATE: u32 = 48000;
const BITS_PER_SAMPLE: u16 = 16;
// 20ms buffer for WASAPI process loopback (get_device_period returns E_NOTIMPL on virtual
// process-loopback audio clients, so we pass a fixed shared-mode buffer duration).
const PROCESS_LOOPBACK_BUFFER_HNS: i64 = 200_000;
// How far a packet may land from its QPC position before the writer re-anchors instead of
// trusting the device clock. Comfortably above packet jitter (~10ms), and small enough that sync
// never wanders further than this before being pulled back.
const DRIFT_TOLERANCE_SECS: f64 = 0.1;
// Stay safely below the 32-bit RIFF WAV data-chunk limit (4 GiB) so marathon recordings
// finalize cleanly instead of corrupting the header or erroring out and losing the track.
const MAX_WAV_DATA_BYTES: u64 = 4_000_000_000;
// Write silence padding in 1-second stereo chunks so huge gaps never allocate/overflow u32
// in hound's get_i16_writer and Stop remains responsive during long silent stretches.
const MAX_PAD_CHUNK_SAMPLES: usize = (SAMPLE_RATE as usize) * 2;
// Guard against corrupt/future QPC jumps exceeding 1 hour in a single packet gap.
const MAX_SINGLE_GAP_FRAMES: u64 = (SAMPLE_RATE as u64) * 3600;

#[derive(Clone, Debug)]
pub enum AudioSource {
    // Whatever is playing through the default output device (WASAPI loopback).
    SystemOutput,
    // Per-app WASAPI process loopback (Windows 10 2004+/21H2+ and Windows 11): captures only
    // audio rendered by `pid` (and its child process tree when `include_tree` is true, e.g.
    // browser audio utility processes, Electron helpers, or game engines) — excluding OS chimes,
    // Slack/Discord pings, Spotify, and other background apps.
    ProcessLoopback { pid: u32, include_tree: bool },
    // An input device, by the name the recording UI lists it under (dshow's name - see find_input).
    Microphone(String),
}

impl AudioSource {
    pub fn is_loopback(&self) -> bool {
        matches!(self, AudioSource::SystemOutput | AudioSource::ProcessLoopback { .. })
    }
}

// Probes once whether this Windows version supports AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS
// (Windows 10 build 20348+ / Windows 11). Runs on a fresh MTA thread so it never collides
// with an STA caller thread.
pub fn process_loopback_supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        std::thread::Builder::new()
            .name("wasapi-loopback-probe".to_string())
            .spawn(|| {
                let _ = initialize_mta();
                let ok = AudioClient::new_application_loopback_client(std::process::id(), true).is_ok();
                deinitialize();
                ok
            })
            .ok()
            .and_then(|h| h.join().ok())
            .unwrap_or(false)
    })
}

// Where a finished capture's samples sit in time.
#[derive(Clone, Debug)]
pub struct AudioTimeline {
    pub wav_path: PathBuf,
    // QPC time, in 100ns units, of the WAV's first sample.
    pub first_sample_hns: i64,
    // Samples the device actually delivered per second of QPC time - SAMPLE_RATE give or take the
    // device clock's drift. Equal to SAMPLE_RATE when there wasn't enough audio to measure.
    pub effective_rate: f64,
    // Frames in the WAV. Zero for loopback when nothing played the whole recording.
    pub frames: u64,
}

pub type LevelCallback = Box<dyn Fn(f32, f32, bool, f32) + Send>;

pub struct AudioCapture {
    stop_flag: Arc<AtomicBool>,
    handle: JoinHandle<Result<AudioTimeline, String>>,
}

impl AudioCapture {
    // Stops capturing, waits for the WAV to be finalized and returns its timeline.
    pub fn stop(self) -> Result<AudioTimeline, String> {
        self.stop_flag.store(true, Ordering::SeqCst);
        match self.handle.join() {
            Ok(result) => result,
            Err(_) => Err("Audio capture thread panicked".to_string()),
        }
    }
}

// Starts capturing `source` into a new WAV at `wav_path`. Returns once the device is open and
// capturing, so a device that can't be opened fails here rather than silently producing nothing.
pub fn start(source: AudioSource, wav_path: PathBuf) -> Result<AudioCapture, String> {
    start_with_controls(source, wav_path, Arc::new(AtomicBool::new(false)), None)
}

// Same as `start`, with a shared live-mute flag (writes exact-length silence into the WAV so QPC
// sync is preserved) and an optional throttled (~12 Hz) RMS/peak/silence-duration meter callback.
pub fn start_with_controls(
    source: AudioSource,
    wav_path: PathBuf,
    muted: Arc<AtomicBool>,
    level_cb: Option<LevelCallback>,
) -> Result<AudioCapture, String> {
    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = stop_flag.clone();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();

    let handle = std::thread::Builder::new()
        .name("audio-capture".to_string())
        .spawn(move || {
            let _ = initialize_mta();
            let result = run_capture(&source, &wav_path, &thread_stop, &muted, level_cb, &ready_tx);
            if let Err(e) = &result {
                let _ = ready_tx.send(Err(e.clone()));
            }
            deinitialize();
            result
        })
        .map_err(|e| format!("Failed to start the audio capture thread: {}", e))?;

    match ready_rx.recv() {
        Ok(Ok(())) => Ok(AudioCapture { stop_flag, handle }),
        Ok(Err(e)) => {
            let _ = handle.join();
            Err(e)
        }
        Err(_) => match handle.join() {
            Ok(Err(e)) => Err(e),
            _ => Err("Audio capture thread exited before starting".to_string()),
        },
    }
}

// The recording UI lists devices by their DirectShow names. For WASAPI endpoints those are the
// same friendly names, except that legacy APIs may truncate them to 31 characters - so an exact
// match is preferred and a truncated prefix accepted.
fn find_input(enumerator: &DeviceEnumerator, name: &str) -> Result<wasapi::Device, String> {
    let collection = enumerator
        .get_device_collection(&Direction::Capture)
        .map_err(|e| format!("Failed to list audio input devices: {}", e))?;
    let count = collection.get_nbr_devices().map_err(|e| e.to_string())?;
    let mut prefix_match = None;
    for i in 0..count {
        let Ok(device) = collection.get_device_at_index(i) else { continue };
        let Ok(friendly) = device.get_friendlyname() else { continue };
        if friendly == name {
            return Ok(device);
        }
        if prefix_match.is_none() && name.len() >= 31 && friendly.starts_with(name) {
            prefix_match = Some(device);
        }
    }
    prefix_match.ok_or_else(|| format!("No audio input device named \"{}\"", name))
}

fn open_wasapi_stream(
    source: &AudioSource,
    channels: u16,
) -> Result<(AudioClient, wasapi::Handle, wasapi::AudioCaptureClient), String> {
    let mut audio_client = match source {
        AudioSource::ProcessLoopback { pid, include_tree } => {
            if *pid == 0 {
                return Err("Invalid target process ID (0) for per-app audio capture".to_string());
            }
            AudioClient::new_application_loopback_client(*pid, *include_tree).map_err(|e| {
                format!(
                    "Failed to open per-app WASAPI process loopback for PID {}: {}",
                    pid, e
                )
            })?
        }
        AudioSource::SystemOutput | AudioSource::Microphone(_) => {
            let enumerator = DeviceEnumerator::new()
                .map_err(|e| format!("Failed to enumerate audio devices: {}", e))?;
            // Loopback is a render (output) device opened for capture - that mismatch is what puts
            // WASAPI into loopback mode; there's no separate loopback device to select.
            let device = match source {
                AudioSource::SystemOutput => enumerator
                    .get_default_device(&Direction::Render)
                    .map_err(|e| format!("Failed to get the default playback device: {}", e))?,
                AudioSource::Microphone(name) => find_input(&enumerator, name)?,
                AudioSource::ProcessLoopback { .. } => unreachable!(),
            };
            device
                .get_iaudioclient()
                .map_err(|e| format!("Failed to open the audio device: {}", e))?
        }
    };

    let format = WaveFormat::new(
        BITS_PER_SAMPLE as usize,
        BITS_PER_SAMPLE as usize,
        &SampleType::Int,
        SAMPLE_RATE as usize,
        channels as usize,
        None,
    );
    // The mic is captured RAW - past Windows' and the driver's own voice effects (Realtek and
    // friends). Those effects delay audio before WASAPI timestamps it, so the stamps run late:
    // measured ~135ms against the same sound captured via loopback. Our own processing replaces
    // what they did (services/audio_enhance.rs). Devices without RAW support just get the default.
    let raw = matches!(source, AudioSource::Microphone(_))
        && audio_client
            .set_properties(AudioClientProperties::new().set_option(StreamOption::Raw))
            .is_ok();
    log::info!(
        "Audio capture {:?} opened{} ({}ch)",
        source,
        if raw { " (raw)" } else { "" },
        channels
    );
    let buffer_duration_hns = match source {
        AudioSource::ProcessLoopback { .. } => PROCESS_LOOPBACK_BUFFER_HNS,
        _ => {
            let (default_period, _min_period) = audio_client
                .get_device_period()
                .map_err(|e| format!("Failed to query the audio device's timing: {}", e))?;
            // Use default_period (~10ms) instead of min_period (~3ms) to cut thread wakeups ~3x
            // with no sync impact (packets carry QPC timestamps either way).
            default_period.max(100_000)
        }
    };
    // autoconvert: the audio engine converts from the device's native format to this fixed one,
    // so nothing here depends on what the device natively runs at.
    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns,
    };
    audio_client
        .initialize_client(&format, &Direction::Capture, &mode)
        .map_err(|e| format!("Failed to initialize audio capture: {}", e))?;
    let event = audio_client
        .set_get_eventhandle()
        .map_err(|e| format!("Failed to create the audio capture event: {}", e))?;
    let capture = audio_client
        .get_audiocaptureclient()
        .map_err(|e| format!("Failed to get the audio capture client: {}", e))?;
    audio_client
        .start_stream()
        .map_err(|e| format!("Failed to start audio capture: {}", e))?;
    Ok((audio_client, event, capture))
}

fn sleep_interruptible(stop_flag: &AtomicBool, total_ms: u64) -> bool {
    let mut waited = 0u64;
    while waited < total_ms {
        if stop_flag.load(Ordering::SeqCst) {
            return false;
        }
        let step = (total_ms - waited).min(50);
        std::thread::sleep(std::time::Duration::from_millis(step));
        waited += step;
    }
    !stop_flag.load(Ordering::SeqCst)
}

fn run_capture(
    source: &AudioSource,
    wav_path: &Path,
    stop_flag: &Arc<AtomicBool>,
    muted: &Arc<AtomicBool>,
    level_cb: Option<LevelCallback>,
    ready: &std::sync::mpsc::Sender<Result<(), String>>,
) -> Result<AudioTimeline, String> {
    // Microphones are voice-only and immediately downmixed to mono during enhancement, so capturing
    // mono halves temp WAV disk I/O and storage; system and per-app audio stay stereo.
    let channels: u16 = if source.is_loopback() { 2 } else { 1 };
    let bytes_per_frame: usize = (channels as usize) * (BITS_PER_SAMPLE as usize / 8);

    let (mut audio_client, mut event, mut capture) = open_wasapi_stream(source, channels)?;

    let spec = WavSpec {
        channels,
        sample_rate: SAMPLE_RATE,
        bits_per_sample: BITS_PER_SAMPLE,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(wav_path, spec)
        .map_err(|e| format!("Failed to create the audio WAV file: {}", e))?;
    let _ = ready.send(Ok(()));

    // The capture start time, used as the timeline origin until the first packet supplies the real
    // one - loopback delivers nothing at all until something plays.
    let started_hns = now_hns();
    let mut timeline = Timeline::new(started_hns);
    let mut buf = vec![0u8; bytes_per_frame * SAMPLE_RATE as usize];
    let mut bytes_written: u64 = 0;
    let mut last_meter_emit = std::time::Instant::now();
    let mut silent_since: Option<std::time::Instant> = Some(std::time::Instant::now());
    let mut meter_peak: f32 = 0.0;
    let mut meter_sum_sq: f64 = 0.0;
    let mut meter_samples: u64 = 0;

    'capture: while !stop_flag.load(Ordering::SeqCst) {
        let mut stream_err: Option<String> = None;
        loop {
            let frames = match capture.get_next_packet_size() {
                Ok(Some(n)) if n > 0 => n as usize,
                Ok(_) => break,
                Err(e) => {
                    stream_err = Some(e.to_string());
                    break;
                }
            };
            if buf.len() < frames * bytes_per_frame {
                buf.resize(frames * bytes_per_frame, 0);
            }
            let (read, info) = match capture.read_from_device(&mut buf) {
                Ok(pair) => pair,
                Err(e) => {
                    stream_err = Some(e.to_string());
                    break;
                }
            };
            let read = read as usize;
            if read == 0 {
                break;
            }
            let packet_hns = if info.flags.timestamp_error || info.timestamp == 0 {
                None
            } else {
                Some(info.timestamp as i64)
            };
            let (raw_pad, skip) = timeline.place(packet_hns, read as u64);
            let pad = raw_pad.min(MAX_SINGLE_GAP_FRAMES);
            let mut pad_samples_rem = pad.saturating_mul(channels as u64);
            let data = &buf[(skip as usize).min(read) * bytes_per_frame..read * bytes_per_frame];
            let data_samples = data.len() / 2;

            // Write silence padding in bounded chunks so huge gaps cannot overflow u32 or freeze
            // the thread, and check the RIFF 4 GiB safety cap before every write.
            while pad_samples_rem > 0 {
                if stop_flag.load(Ordering::SeqCst) {
                    break 'capture;
                }
                let chunk_samples = (pad_samples_rem as usize).min(MAX_PAD_CHUNK_SAMPLES);
                let chunk_bytes = (chunk_samples as u64) * 2;
                if bytes_written.saturating_add(chunk_bytes) > MAX_WAV_DATA_BYTES {
                    log::warn!("Audio WAV {:?} reached 4 GiB RIFF safety cap; finalizing captured audio cleanly", wav_path);
                    break 'capture;
                }
                let mut sw = writer.get_i16_writer(chunk_samples as u32);
                for _ in 0..chunk_samples {
                    sw.write_sample(0i16);
                }
                if let Err(e) = sw.flush() {
                    log::warn!("Audio WAV write failed ({}); salvaging already-captured audio", e);
                    break 'capture;
                }
                bytes_written += chunk_bytes;
                pad_samples_rem -= chunk_samples as u64;
            }

            let is_muted = muted.load(Ordering::Relaxed);
            if data_samples > 0 {
                let data_bytes = (data_samples as u64) * 2;
                if bytes_written.saturating_add(data_bytes) > MAX_WAV_DATA_BYTES {
                    log::warn!("Audio WAV {:?} reached 4 GiB RIFF safety cap; finalizing captured audio cleanly", wav_path);
                    break 'capture;
                }
                let mut sw = writer.get_i16_writer(data_samples as u32);
                if info.flags.silent || is_muted {
                    for _ in 0..data_samples {
                        sw.write_sample(0i16);
                    }
                    if level_cb.is_some() {
                        meter_samples += data_samples as u64;
                    }
                } else {
                    for pair in data.chunks_exact(2) {
                        let sample = i16::from_le_bytes([pair[0], pair[1]]);
                        sw.write_sample(sample);
                        if level_cb.is_some() {
                            let norm = (sample as f32 / 32768.0).abs();
                            if norm > meter_peak {
                                meter_peak = norm;
                            }
                            meter_sum_sq += (norm as f64) * (norm as f64);
                            meter_samples += 1;
                        }
                    }
                }
                if let Err(e) = sw.flush() {
                    log::warn!("Audio WAV write failed ({}); salvaging already-captured audio", e);
                    break 'capture;
                }
                bytes_written += data_bytes;
            }
        }

        if let Some(cb) = &level_cb {
            if last_meter_emit.elapsed() >= std::time::Duration::from_millis(80) {
                let is_muted = muted.load(Ordering::Relaxed);
                let rms = if !is_muted && meter_samples > 0 {
                    (meter_sum_sq / meter_samples as f64).sqrt() as f32
                } else {
                    0.0
                };
                let peak = if is_muted { 0.0 } else { meter_peak };
                if is_muted || peak >= 0.004 {
                    silent_since = None;
                } else if silent_since.is_none() {
                    silent_since = Some(std::time::Instant::now());
                }
                let silent_secs = silent_since
                    .map(|t| t.elapsed().as_secs_f32())
                    .unwrap_or(0.0);
                cb(rms.clamp(0.0, 1.0), peak.clamp(0.0, 1.0), is_muted, silent_secs);
                meter_peak = 0.0;
                meter_sum_sq = 0.0;
                meter_samples = 0;
                last_meter_emit = std::time::Instant::now();
            }
        }

        if let Some(err) = stream_err {
            // Device unplugged, Bluetooth profile switch, default output changed, or target app
            // closed. Attempt seamless reopen into the SAME WAV/QPC timeline; if recovery fails,
            // salvage everything recorded so far instead of discarding the entire audio track.
            log::warn!("Audio capture {:?} interrupted ({}); attempting recovery", source, err);
            let _ = audio_client.stop_stream();
            let mut recovered = false;
            for delay_ms in [150u64, 300, 500, 800, 1200] {
                if !sleep_interruptible(stop_flag, delay_ms) {
                    break 'capture;
                }
                match open_wasapi_stream(source, channels) {
                    Ok((new_client, new_event, new_capture)) => {
                        audio_client = new_client;
                        event = new_event;
                        capture = new_capture;
                        recovered = true;
                        log::info!("Audio capture {:?} recovered seamlessly", source);
                        break;
                    }
                    Err(reopen_err) => {
                        log::debug!("Audio capture {:?} reopen retry failed: {}", source, reopen_err);
                    }
                }
            }
            if !recovered {
                log::warn!(
                    "Audio capture {:?} could not reopen; preserving {} captured frames",
                    source,
                    timeline.written
                );
                break 'capture;
            }
            continue;
        }

        // A periodic wake-up to check the stop flag, not an error: silence (or loopback with
        // nothing playing) legitimately produces no events.
        let _ = event.wait_for_event(100);
    }

    let _ = audio_client.stop_stream();
    writer
        .finalize()
        .map_err(|e| format!("Failed to finalize the audio WAV file: {}", e))?;
    let mut result = timeline.finish(wav_path.to_path_buf());
    if source.is_loopback() {
        // Loopback stamps sound when the audio engine mixes it; it reaches the ears the output
        // device's latency later, and players time their picture to the ears (Bluetooth
        // headphones: often 150-250ms). Placing system/app audio at the moment it's HEARD records
        // what the person saw and heard together - see playback_latency_hns.
        let latency = playback_latency_hns().unwrap_or(0);
        log::info!(
            "Loopback audio ({:?}) placed {:.1}ms after its mix time (playback device latency)",
            source,
            latency as f64 / 10_000.0
        );
        result.first_sample_hns += latency;
    }
    Ok(result)
}

// How long after the audio engine mixes a sound the default playback device plays it, in 100ns
// units: the render stream's latency as the driver reports it (engine buffering plus the device's
// own hardware latency - a Bluetooth headset's codec delay included where its driver reports it)
// plus one engine period. Measured on a fresh shared-mode render client, the same kind every
// player opens. None if the device can't be queried (then no shift - the previous behaviour).
fn playback_latency_hns() -> Option<i64> {
    use windows::Win32::Media::Audio::{eConsole, eRender, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED};
    use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};
    // Upper bound on what's believed: past this the driver is reporting nonsense.
    const MAX_HNS: i64 = 5_000_000;
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).ok()?;
        let format = client.GetMixFormat().ok()?;
        let initialized = client.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 0, 0, format, None);
        CoTaskMemFree(Some(format as *const _));
        initialized.ok()?;
        let stream = client.GetStreamLatency().ok()?;
        let mut default_period = 0i64;
        client.GetDevicePeriod(Some(&mut default_period), None).ok()?;
        let total = stream + default_period;
        (0..=MAX_HNS).contains(&total).then_some(total)
    }
}

// Where each packet goes in the WAV - see the module header. Separate from the capture loop so the
// placement rules can be tested without an audio device.
struct Timeline {
    // QPC time (100ns) of the WAV's first sample. Provisional (the capture start) until the first
    // timestamped packet arrives.
    origin_hns: i64,
    anchored: bool,
    // Frames written so far.
    written: u64,
    // True once any gap-pad or overlap-drop re-anchored the WAV back to QPC time. When re-anchored,
    // the WAV's macro timeline is already QPC-locked, so assembly must NOT apply whole-file
    // asetrate drift resampling on top (which would double-correct long recordings).
    reanchored: bool,
    // Drift measurement: frames written vs QPC time elapsed, over the stretches where the writer
    // trusted the device clock (re-anchoring resets it).
    drift_start: Option<(i64, u64)>,
    drift_last: Option<(i64, u64)>,
    drift_frames: f64,
    drift_secs: f64,
}

impl Timeline {
    fn new(started_hns: i64) -> Self {
        Timeline {
            origin_hns: started_hns,
            anchored: false,
            written: 0,
            reanchored: false,
            drift_start: None,
            drift_last: None,
            drift_frames: 0.0,
            drift_secs: 0.0,
        }
    }

    // Returns (silent frames to write first, frames to drop from the start of this packet).
    fn place(&mut self, packet_hns: Option<i64>, frames: u64) -> (u64, u64) {
        let Some(t) = packet_hns else {
            if !self.anchored {
                // Nothing to place it against yet - devices flag the first packets after a stream
                // starts as timestamp errors. Writing them would put audio in the WAV ahead of the
                // origin the first timed packet sets, delaying everything after it by their length
                // (measured: the mic landing ~140ms late against the same sound in loopback).
                return (0, frames);
            }
            // Untimed packet mid-stream: append, trusting the device clock.
            self.written += frames;
            return (0, 0);
        };
        if !self.anchored {
            self.anchored = true;
            self.origin_hns = t;
            self.drift_start = Some((t, 0));
            self.drift_last = Some((t, 0));
            self.written = frames;
            return (0, 0);
        }
        let target = ((t - self.origin_hns) as f64 * SAMPLE_RATE as f64 / 1e7).round().max(0.0) as u64;
        let tolerance = (DRIFT_TOLERANCE_SECS * SAMPLE_RATE as f64) as u64;

        if target + tolerance >= self.written && self.written + tolerance >= target {
            // Within tolerance: trust the device clock and append.
            self.drift_last = Some((t, self.written));
            self.written += frames;
            return (0, 0);
        }

        // Re-anchor so this packet's first frame lands exactly at `target`: pad the hole before it
        // with silence, or drop the part of it that overlaps audio already written.
        let (pad, skip) = if target > self.written {
            ((target - self.written).min(MAX_SINGLE_GAP_FRAMES), 0)
        } else {
            (0, (self.written - target).min(frames))
        };
        self.reanchored = true;
        self.close_drift_span();
        let kept_frames = frames - skip;
        let anchor_frame = self.written + pad;
        self.drift_start = Some((t, anchor_frame));
        self.drift_last = Some((t, anchor_frame));
        self.written = anchor_frame + kept_frames;
        (pad, skip)
    }

    fn close_drift_span(&mut self) {
        if let (Some((t0, f0)), Some((t1, f1))) = (self.drift_start, self.drift_last) {
            if t1 > t0 && f1 >= f0 {
                self.drift_frames += (f1 - f0) as f64;
                self.drift_secs += (t1 - t0) as f64 / 1e7;
            }
        }
        self.drift_start = None;
        self.drift_last = None;
    }

    fn finish(mut self, wav_path: PathBuf) -> AudioTimeline {
        self.close_drift_span();
        // Under a minute of trusted audio can't resolve drift of a few ppm from packet jitter,
        // and if the writer already re-anchored to QPC at any point, the WAV's overall length is
        // already QPC-locked — applying asetrate across the whole file would double-correct drift.
        let effective_rate = if !self.reanchored && self.drift_secs >= 60.0 {
            self.drift_frames / self.drift_secs
        } else {
            SAMPLE_RATE as f64
        };
        AudioTimeline {
            wav_path,
            first_sample_hns: self.origin_hns,
            effective_rate,
            frames: self.written,
        }
    }
}

// QPC "now" in the same 100ns units WASAPI reports packet times in.
// QueryPerformanceFrequency is fixed at OS boot, so caching it avoids a redundant Win32 syscall on
// every frame, audio packet, and mouse event.
pub fn now_hns() -> i64 {
    use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
    static QPC_FREQ: OnceLock<i64> = OnceLock::new();
    let freq = *QPC_FREQ.get_or_init(|| {
        let mut f = 0i64;
        unsafe {
            let _ = QueryPerformanceFrequency(&mut f);
        }
        f
    });
    if freq == 0 {
        return 0;
    }
    let mut counter = 0i64;
    unsafe {
        let _ = QueryPerformanceCounter(&mut counter);
    }
    ((counter as i128 * 10_000_000) / freq as i128) as i64
}

#[cfg(test)]
mod tests {
    use super::*;

    // Not a unit test: records $MIC_TEST_OUT from the named microphone for 8 seconds through the
    // same WASAPI path a screen recording uses.
    #[test]
    #[ignore]
    fn records_the_microphone() {
        let (Ok(out), Ok(name)) = (std::env::var("MIC_TEST_OUT"), std::env::var("MIC_TEST_NAME")) else { return };
        let capture = start(AudioSource::Microphone(name), PathBuf::from(out)).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(8));
        let timeline = capture.stop().unwrap();
        println!("{} frames, effective rate {}", timeline.frames, timeline.effective_rate);
    }

    // Not a unit test: what this machine's default playback device reports.
    #[test]
    #[ignore]
    fn report_playback_latency() {
        let _ = wasapi::initialize_mta();
        println!("playback latency: {:?} hns", playback_latency_hns());
    }

    const PACKET: u64 = 480; // 10ms
    fn hns(secs: f64) -> Option<i64> {
        Some((1_000_000_000.0 + secs * 1e7) as i64)
    }

    #[test]
    fn steady_packets_are_appended_as_they_come() {
        let mut t = Timeline::new(0);
        for i in 0..100 {
            assert_eq!(t.place(hns(i as f64 * 0.01), PACKET), (0, 0));
        }
        assert_eq!(t.written, 100 * PACKET);
        assert_eq!(t.origin_hns, hns(0.0).unwrap());
    }

    #[test]
    fn a_silent_stretch_with_no_packets_is_filled() {
        // Loopback while nothing plays: packets stop for 2s, then resume.
        let mut t = Timeline::new(0);
        t.place(hns(0.0), PACKET);
        let (pad, skip) = t.place(hns(2.01), PACKET);
        assert_eq!(skip, 0);
        assert_eq!(PACKET + pad, (2.01 * SAMPLE_RATE as f64).round() as u64);
    }

    #[test]
    fn untimed_packets_before_the_first_timestamp_are_dropped() {
        // Writing them would delay the whole timeline by their length.
        let mut t = Timeline::new(0);
        assert_eq!(t.place(None, PACKET), (0, PACKET));
        assert_eq!(t.place(None, PACKET), (0, PACKET));
        assert_eq!(t.place(hns(0.02), PACKET), (0, 0));
        assert_eq!(t.written, PACKET);
        assert_eq!(t.origin_hns, hns(0.02).unwrap());
    }

    #[test]
    fn jitter_within_tolerance_is_left_alone() {
        let mut t = Timeline::new(0);
        t.place(hns(0.0), PACKET);
        assert_eq!(t.place(hns(0.03), PACKET), (0, 0));
    }

    #[test]
    fn overlap_beyond_tolerance_is_dropped() {
        let mut t = Timeline::new(0);
        for i in 0..50 {
            t.place(hns(i as f64 * 0.01), PACKET);
        }
        // A burst claiming to start 0.2s earlier than where the writer already is.
        let (pad, skip) = t.place(hns(0.3), PACKET);
        assert_eq!(pad, 0);
        assert!(skip > 0);
    }

    #[test]
    fn drift_is_measured_from_the_device_clock() {
        let mut t = Timeline::new(0);
        // A device 100ppm fast: each 10ms of QPC time carries 480.048 frames on average.
        for i in 0..7000 {
            let frames = if i % 21 == 0 { PACKET + 1 } else { PACKET };
            t.place(hns(i as f64 * 0.01), frames);
        }
        let tl = t.finish(PathBuf::new());
        assert!(tl.effective_rate > SAMPLE_RATE as f64);
        assert!((tl.effective_rate - SAMPLE_RATE as f64).abs() < 5.0);
    }

    #[test]
    fn reanchored_long_capture_does_not_double_correct_drift() {
        let mut t = Timeline::new(0);
        // Simulate a 150ppm fast mic running ~20 minutes so it crosses the 100ms re-anchor once.
        for i in 0..120_000 {
            let frames = if i % 14 == 0 { PACKET + 1 } else { PACKET };
            t.place(hns(i as f64 * 0.01), frames);
        }
        assert!(t.reanchored);
        let tl = t.finish(PathBuf::new());
        assert_eq!(tl.effective_rate, SAMPLE_RATE as f64);
    }

    #[test]
    fn process_loopback_starts_and_stops_cleanly() {
        if !process_loopback_supported() {
            return;
        }
        let wav = std::env::temp_dir().join(format!(
            "briefcast_test_proc_loopback_{}.wav",
            std::process::id()
        ));
        let capture = start(
            AudioSource::ProcessLoopback {
                pid: std::process::id(),
                include_tree: true,
            },
            wav.clone(),
        )
        .expect("process loopback should start for current process on Windows 10 21H2+/11");
        std::thread::sleep(std::time::Duration::from_millis(60));
        let tl = capture.stop().expect("process loopback should stop cleanly");
        assert_eq!(tl.wav_path, wav);
        let _ = std::fs::remove_file(&wav);
    }

    #[test]
    fn process_loopback_rejects_zero_pid() {
        let wav = std::env::temp_dir().join("briefcast_test_proc_loopback_zero.wav");
        let err = start(
            AudioSource::ProcessLoopback {
                pid: 0,
                include_tree: true,
            },
            wav,
        )
        .err()
        .expect("PID 0 must fail");
        assert!(err.contains("Invalid target process ID"));
    }
}
