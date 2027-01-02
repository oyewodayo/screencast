// commands/recording/macos.rs
//
// macOS recording backend: everything (screen, camera, microphone) goes through ffmpeg's
// `avfoundation` input device, which — unlike Windows' dshow — addresses devices by numeric
// index rather than name, and expects video+audio combined into a single `-i "VIDEO:AUDIO"`
// argument (either side can be left empty to omit that stream). `get_connected_devices` still
// hands the frontend device *names* (to match the existing contract get_connected_cameras/
// get_connected_audios expose), so every recording function here re-resolves the name it's
// handed back to the index avfoundation actually needs, at record-start time — if a device was
// unplugged/renamed since the list was last fetched, that lookup fails with a clear error rather
// than silently recording the wrong device.
//
// UNVERIFIED: written against documented avfoundation/ffmpeg behavior, not exercised on real
// hardware from this (Windows) environment — treat as a first draft and test on an actual Mac
// before relying on it.
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, State};

use super::{
    audio_codec_args_for_ext, build_camera_overlay_filter_complex, codec_args_for_ext_hw, extract_ffmpeg_error,
    map_overlay_size, resolved_framerate, resolved_max_width, spawn_recording, AppState, FormData,
};
use crate::services::utility::{get_ffmpeg_path, path_to_str};

#[derive(Debug, Clone)]
pub(crate) struct AvDevice {
    pub(crate) index: u32,
    pub(crate) name: String,
}

static AV_DEVICE_CACHE: Mutex<Option<(Instant, Vec<AvDevice>, Vec<AvDevice>)>> = Mutex::new(None);
const AV_CACHE_TTL: Duration = Duration::from_secs(15);

// Parses `ffmpeg -f avfoundation -list_devices true -i ""`'s stderr, cached briefly so starting
// a recording doesn't spawn an extra ffmpeg probe subprocess on every start.
pub(crate) fn list_avfoundation_devices(
    app_handle: &AppHandle,
) -> Result<(Vec<AvDevice>, Vec<AvDevice>), String> {
    {
        let cache = AV_DEVICE_CACHE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((at, ref v, ref a)) = *cache {
            if at.elapsed() < AV_CACHE_TTL {
                return Ok((v.clone(), a.clone()));
            }
        }
    }
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;

    // Bounded timeout so a stalled AVFoundation device driver cannot hang recording startup.
    let mut cmd = Command::new(&ffmpeg_path);
    cmd.args(["-f", "avfoundation", "-list_devices", "true", "-i", ""]);
    let output = crate::services::responsiveness::output_with_timeout(cmd, Duration::from_secs(10))
        .map_err(|e| format!("Failed to execute command: {}", e))?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    log::debug!("FFmpeg avfoundation device list: {}", stderr);

    let mut video = Vec::new();
    let mut audio = Vec::new();
    let mut in_video_section = false;
    let mut in_audio_section = false;

    for line in stderr.lines() {
        if line.contains("AVFoundation video devices") {
            in_video_section = true;
            in_audio_section = false;
            continue;
        }
        if line.contains("AVFoundation audio devices") {
            in_video_section = false;
            in_audio_section = true;
            continue;
        }
        if !in_video_section && !in_audio_section {
            continue;
        }

        // Device lines end in "] [<index>] <name>" — find the *last* "] [" so a name that
        // itself happens to contain "] [" can't confuse the split.
        let Some(bracket_start) = line.rfind("] [") else {
            continue;
        };
        let rest = &line[bracket_start + 2..]; // "[0] FaceTime HD Camera"
        let Some(close) = rest.find(']') else {
            continue;
        };
        let Ok(index) = rest[1..close].parse::<u32>() else {
            continue;
        };
        let name = rest[close + 1..].trim().to_string();

        if in_video_section {
            video.push(AvDevice { index, name });
        } else {
            audio.push(AvDevice { index, name });
        }
    }

    *AV_DEVICE_CACHE.lock().unwrap_or_else(|p| p.into_inner()) =
        Some((Instant::now(), video.clone(), audio.clone()));

    Ok((video, audio))
}

pub fn get_connected_devices(app_handle: &AppHandle) -> (Vec<String>, Vec<String>) {
    match list_avfoundation_devices(app_handle) {
        Ok((video, audio)) => (
            video.into_iter().map(|d| d.name).collect(),
            audio.into_iter().map(|d| d.name).collect(),
        ),
        Err(e) => (vec![e.clone()], vec![e]),
    }
}

fn find_index(devices: &[AvDevice], name: &str) -> Option<u32> {
    devices.iter().find(|d| d.name == name).map(|d| d.index)
}

// One camera's input, by the name the device list gave it - for the live camera effects.
pub(crate) fn camera_input_args(app_handle: &AppHandle, device: &str, size: &str) -> Result<Vec<String>, String> {
    let (video_devices, _) = list_avfoundation_devices(app_handle)?;
    let index = find_index(&video_devices, device).ok_or_else(|| format!("Camera '{}' not found", device))?;
    Ok(vec!["-f".to_string(), "avfoundation".to_string(), "-video_size".to_string(), size.to_string(), "-i".to_string(), av_input_spec(Some(index), None)])
}

fn find_screen_index(devices: &[AvDevice]) -> Option<u32> {
    devices
        .iter()
        .find(|d| d.name.starts_with("Capture screen"))
        .map(|d| d.index)
}

// Builds avfoundation's "VIDEO:AUDIO" input spec — e.g. "1:0" (both), "1:" (video only), ":0"
// (audio only). Leaving a side empty tells avfoundation to omit that stream entirely.
fn av_input_spec(video_index: Option<u32>, audio_index: Option<u32>) -> String {
    format!(
        "{}:{}",
        video_index.map(|i| i.to_string()).unwrap_or_default(),
        audio_index.map(|i| i.to_string()).unwrap_or_default(),
    )
}

// Adds one video-only avfoundation input per selected camera - mirrors win.rs's add_overlay_args
// for dshow, including deliberately NOT bundling mic audio into any of these inputs the way
// av_input_spec normally would (that only ever made sense for exactly one camera): with N cameras
// each occupying its own video-only input, build_camera_overlay_filter_complex's [1:v]..[N:v]
// indexing lines up regardless of camera count, and callers add mic audio as its own separate
// input afterward. `crop` is Some only for a window-capture target - see
// build_camera_overlay_filter_complex's own doc comment for why cropping has to be baked into
// this same filter_complex rather than a separate -vf.
fn add_camera_overlay_args(
    app_handle: &AppHandle,
    args: &mut Vec<String>,
    form_data: &FormData,
    video_devices: &[AvDevice],
    crop: Option<(i32, i32, i32, i32)>,
) -> Result<(), String> {
    let overlay_size = map_overlay_size(&form_data.overlay_size);

    for (position, device) in form_data.video_devices.iter().enumerate() {
        // The first camera with a live background (camera_effects.rs) comes from that feed instead -
        // already cropped to the bubble and composited. If the feed can't start, the camera is
        // recorded as it is rather than the recording failing.
        if position == 0 {
            if let Some(effect) = &form_data.camera_effect {
                match crate::commands::camera_effects::ensure_feed(app_handle, device, &form_data.overlay_shape, &form_data.overlay_size, effect, true) {
                    Ok((port, w, h)) => {
                        args.extend(crate::commands::camera_effects::feed_input_args(port, w, h));
                        continue;
                    }
                    Err(e) => log::warn!("Live camera background unavailable, recording the camera as it is: {}", e),
                }
            }
        }
        let index = find_index(video_devices, device)
            .ok_or_else(|| format!("Camera '{}' not found", device))?;
        args.extend(vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-video_size".to_string(),
            overlay_size.clone(),
            "-i".to_string(),
            av_input_spec(Some(index), None),
        ]);
    }

    let filter_complex = build_camera_overlay_filter_complex(
        &form_data.overlay_shape,
        &form_data.overlay_position,
        &form_data.overlay_size,
        &form_data.overlay_border,
        &form_data.overlay_border_color,
        form_data.video_devices.len(),
        resolved_max_width(form_data),
        crop.map(|(x, y, w, h)| (w, h, x, y)),
    );
    args.extend(vec!["-filter_complex".to_string(), filter_complex]);
    Ok(())
}

// Common, well-known virtual-audio-loopback device names, checked in roughly descending order of
// real-world prevalence so the first one actually installed wins. macOS has no built-in system-
// audio loopback the way Windows (WASAPI) or Linux (a PulseAudio monitor source) do, and
// avfoundation itself cannot record "what you hear" from a real output device at all - genuine
// loopback capture here needs either a virtual audio device rerouting output back as an input
// (this), or ScreenCaptureKit's own audio-capture API (macOS 13+), which would need real Swift/
// Objective-C integration well beyond what a pass with no way to compile or test macOS-specific
// code should attempt (see window_capture::macos's own module comment on why raw FFI is avoided
// here generally). If the user already has one of these installed - a common, well-known
// workaround plenty of existing macOS recording tools also lean on for exactly this reason - it's
// picked up automatically; if not, include_system_audio just doesn't add anything, the same
// "best effort, silently proceed without it" fallback Windows' own loopback capture already has
// for its own failure cases (see services/loopback_audio.rs).
const KNOWN_LOOPBACK_AUDIO_DEVICES: &[&str] = &[
    "BlackHole 2ch",
    "BlackHole 16ch",
    "BlackHole 64ch",
    "Loopback Audio",
    "Soundflower (2ch)",
    "Soundflower (64ch)",
];

fn detect_system_audio_device(audio_devices: &[AvDevice]) -> Option<&AvDevice> {
    KNOWN_LOOPBACK_AUDIO_DEVICES
        .iter()
        .find_map(|&known| audio_devices.iter().find(|d| d.name.eq_ignore_ascii_case(known)))
        .or_else(|| {
            audio_devices.iter().find(|d| {
                let lower = d.name.to_lowercase();
                lower.contains("blackhole")
                    || lower.contains("loopback")
                    || lower.contains("soundflower")
            })
        })
}

#[derive(Debug, Clone)]
enum MacSystemAudio {
    /// Native macOS 13+ ScreenCaptureKit system audio streamed as 48 kHz stereo f32le over FIFO.
    SckFifo(String),
    /// Fallback virtual loopback audio device (BlackHole / Loopback Audio / Soundflower).
    AvDevice(u32),
}

fn push_system_audio_input(args: &mut Vec<String>, src: &MacSystemAudio) {
    match src {
        MacSystemAudio::SckFifo(fifo) => {
            args.extend(vec![
                "-f".to_string(),
                "f32le".to_string(),
                "-ar".to_string(),
                crate::services::macos_system_audio::SAMPLE_RATE.to_string(),
                "-ac".to_string(),
                "2".to_string(),
                "-thread_queue_size".to_string(),
                "64".to_string(),
                "-i".to_string(),
                fifo.clone(),
            ]);
        }
        MacSystemAudio::AvDevice(index) => {
            args.extend(vec![
                "-f".to_string(),
                "avfoundation".to_string(),
                "-i".to_string(),
                av_input_spec(None, Some(*index)),
            ]);
        }
    }
}

/// Resolves macOS system-audio capture when `include_system_audio` is enabled:
/// 1. Tries native ScreenCaptureKit via our bundled `briefcast-sck-audio` helper (macOS 13+,
///    zero virtual drivers needed).
/// 2. Falls back to any installed virtual loopback device (BlackHole / Loopback / Soundflower).
async fn resolve_mac_system_audio(
    app_handle: &AppHandle,
    state: &State<'_, AppState>,
    form_data: &FormData,
    audio_devices: &[AvDevice],
) -> Option<MacSystemAudio> {
    if !form_data.include_system_audio {
        return None;
    }
    match crate::services::macos_system_audio::start_system_audio(app_handle).await {
        Ok(session) => {
            if let Ok(fifo) = path_to_str(session.fifo_path()).map(|s| s.to_string()) {
                *state.macos_audio_session.lock().await = Some(session);
                log::info!("Using native macOS ScreenCaptureKit system-audio helper");
                return Some(MacSystemAudio::SckFifo(fifo));
            }
        }
        Err(reason) => {
            log::info!(
                "Native macOS ScreenCaptureKit audio unavailable ({reason}); checking virtual loopback devices"
            );
        }
    }
    match detect_system_audio_device(audio_devices) {
        Some(d) => Some(MacSystemAudio::AvDevice(d.index)),
        None => {
            log::warn!(
                "include_system_audio was requested but neither ScreenCaptureKit audio nor a virtual loopback device (BlackHole/Loopback/Soundflower) was available - recording without system audio"
            );
            None
        }
    }
}

// Builds the -i/-filter_complex/-map args for a plain screen capture (no camera overlay) with an
// optional window-crop and/or system-audio mix - recording_with_output_sva's own no-camera-overlay
// path, recording_with_output_sa, and recording_with_output_s all reduce to exactly this same
// problem once a camera overlay isn't in the picture, so it's written once here. `mic_index` is
// None for the modes with no microphone input at all (recording_with_output_s).
fn screen_capture_args(
    screen_index: u32,
    crop: Option<(i32, i32, i32, i32)>,
    mic_index: Option<u32>,
    system_audio: Option<&MacSystemAudio>,
    form_data: &FormData,
) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-f".to_string(),
        "avfoundation".to_string(),
        "-thread_queue_size".to_string(),
        "64".to_string(),
        "-capture_cursor".to_string(),
        (form_data.capture_cursor as u8).to_string(),
        "-framerate".to_string(),
        resolved_framerate(form_data, 30).to_string(),
        "-i".to_string(),
        av_input_spec(
            Some(screen_index),
            if system_audio.is_some() {
                None
            } else {
                mic_index
            },
        ),
    ];

    let scale = super::desktop_scale_filter(form_data);
    let Some(sys_src) = system_audio else {
        // No system audio to mix in - mic (if any) already travels with the screen's own input
        // above (av_input_spec, right above); apply crop (if any) and the user's resolution cap.
        let vf = if let Some((x, y, w, h)) = crop {
            format!("crop={}:{}:{}:{},{}", w, h, x, y, scale)
        } else {
            scale
        };
        args.extend(vec!["-vf".to_string(), vf]);
        return args;
    };

    let mic_input_idx: Option<u32> = if let Some(index) = mic_index {
        args.extend(vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-i".to_string(),
            av_input_spec(None, Some(index)),
        ]);
        Some(1)
    } else {
        None
    };
    push_system_audio_input(&mut args, sys_src);
    let system_input_idx = if mic_input_idx.is_some() { 2 } else { 1 };

    let video_filter = if let Some((x, y, w, h)) = crop {
        format!("[0:v]crop={}:{}:{}:{},{}[vout]", w, h, x, y, scale)
    } else {
        format!("[0:v]{}[vout]", scale)
    };

    let audio_filter = match mic_input_idx {
        Some(mic) => format!(
            "[{}:a][{}:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]",
            mic, system_input_idx
        ),
        // A single source still needs to land on the same [aout] label the -map below expects,
        // even with nothing to actually mix - `anull` is a plain passthrough for exactly that.
        None => format!("[{}:a]anull[aout]", system_input_idx),
    };

    args.extend(vec![
        "-filter_complex".to_string(),
        format!("{}; {}", video_filter, audio_filter),
        "-map".to_string(),
        "[vout]".to_string(),
        "-map".to_string(),
        "[aout]".to_string(),
    ]);

    args
}

fn require_screen_index(video_devices: &[AvDevice]) -> Result<u32, String> {
    find_screen_index(video_devices).ok_or_else(|| {
        "No screen capture device found (expected a 'Capture screen N' entry from avfoundation)"
            .to_string()
    })
}

// Re-derives the avfoundation screen index a "monitor:monitor_<i>" screen_size value refers to,
// by position within the same filtered "Capture screen" list window_capture::macos::get_monitors
// builds its ids from (see that function's comment) - avfoundation captures a whole display
// directly, so all a Monitor selection actually needs to become is that device's own index.
fn resolve_screen_index(video_devices: &[AvDevice], monitor_id: &str) -> Option<u32> {
    let i: usize = monitor_id.strip_prefix("monitor_")?.parse().ok()?;
    video_devices
        .iter()
        .filter(|d| d.name.starts_with("Capture screen"))
        .nth(i)
        .map(|d| d.index)
}

// Resolves form_data.screen_size into (the avfoundation screen index to actually pass to -i, an
// optional (x, y, width, height) crop rect to apply afterward). Previously every screen-capturing
// function here ignored screen_size entirely (form_data was unused) and always grabbed
// require_screen_index's first screen - meaning picking a specific Monitor silently recorded/
// screenshotted the *wrong* one instead of the one actually selected.
//
// "window:..." now crops a full-display capture down to the target window instead of erroring -
// avfoundation has no per-window capture mode at all, so this is the only way to record just one
// window (see window_capture::macos::get_window_rect_by_title's own doc comment, including its
// multi-monitor caveat). Always captures require_screen_index's first screen (the primary
// display's own avfoundation device) for a window target specifically - that's the one case the
// caveat doesn't bite, since macOS's global coordinate origin coincides with the primary
// display's own top-left.
fn resolve_screen_target(
    video_devices: &[AvDevice],
    form_data: &FormData,
) -> Result<(u32, Option<(i32, i32, i32, i32)>), String> {
    if let Some((x, y, width, height)) = super::parse_region_spec(&form_data.screen_size) {
        let (display_ordinal, rect) =
            crate::commands::window_capture::macos::resolve_region_target(x, y, width, height);
        let screen_idx = resolve_screen_index(video_devices, &format!("monitor_{display_ordinal}"))
            .or_else(|| find_screen_index(video_devices))
            .ok_or_else(|| {
                "No screen capture device found (expected a 'Capture screen N' entry from avfoundation)"
                    .to_string()
            })?;
        return Ok((screen_idx, Some(rect)));
    }
    if let Some(title) = form_data.screen_size.strip_prefix("window:") {
        let title = if form_data.window_title.is_empty() {
            title
        } else {
            &form_data.window_title
        };
        let (display_ordinal, rect) =
            crate::commands::window_capture::macos::get_window_target_by_title(title)?;
        let screen_idx = resolve_screen_index(video_devices, &format!("monitor_{display_ordinal}"))
            .or_else(|| find_screen_index(video_devices))
            .ok_or_else(|| {
                "No screen capture device found (expected a 'Capture screen N' entry from avfoundation)"
                    .to_string()
            })?;
        return Ok((screen_idx, Some(rect)));
    }
    if let Some(monitor_id) = form_data.screen_size.strip_prefix("monitor:") {
        return resolve_screen_index(video_devices, monitor_id)
            .map(|i| (i, None))
            .ok_or_else(|| format!("Monitor '{}' not found", monitor_id));
    }
    Ok((require_screen_index(video_devices)?, None))
}

//Screen, optional camera overlay, and audio
pub async fn recording_with_output_sva(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, audio_devices) = list_avfoundation_devices(app_handle)?;
    let (screen_index, crop) = resolve_screen_target(&video_devices, form_data)?;
    let audio_index = if form_data.audio_device.trim().is_empty() {
        None
    } else {
        Some(
            find_index(&audio_devices, &form_data.audio_device).ok_or_else(|| {
                format!(
                    "Microphone '{}' was not found. Refresh devices or pick another microphone.",
                    form_data.audio_device
                )
            })?,
        )
    };
    let has_camera_overlay = !form_data.video_devices.is_empty();
    let system_audio = resolve_mac_system_audio(app_handle, &state, form_data, &audio_devices).await;

    let separate_webcam_capture = has_camera_overlay
        && form_data.separate_webcam_capture
        && form_data.video_devices.len() == 1;

    if separate_webcam_capture {
        let webcam_path = super::webcam_sidecar_path(output_path);
        let camera_device = &form_data.video_devices[0];
        let camera_index = find_index(&video_devices, camera_device)
            .ok_or_else(|| format!("Camera '{}' not found", camera_device))?;

        let mut args: Vec<String> = vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-thread_queue_size".to_string(),
            "64".to_string(),
            "-capture_cursor".to_string(),
            (form_data.capture_cursor as u8).to_string(),
            "-framerate".to_string(),
            resolved_framerate(form_data, 30).to_string(),
            "-i".to_string(),
            av_input_spec(Some(screen_index), None),
            "-f".to_string(),
            "avfoundation".to_string(),
            "-thread_queue_size".to_string(),
            "64".to_string(),
            "-framerate".to_string(),
            resolved_framerate(form_data, 30).to_string(),
            "-i".to_string(),
            av_input_spec(Some(camera_index), None),
        ];
        let mut next_idx = 2usize;
        let mic_input_idx = audio_index.map(|index| {
            let idx = next_idx;
            next_idx += 1;
            args.extend(vec![
                "-f".to_string(),
                "avfoundation".to_string(),
                "-i".to_string(),
                av_input_spec(None, Some(index)),
            ]);
            idx
        });
        let sys_input_idx = system_audio.as_ref().map(|src| {
            let idx = next_idx;
            next_idx += 1;
            push_system_audio_input(&mut args, src);
            idx
        });
        let _ = next_idx;

        let audio_map = match (mic_input_idx, sys_input_idx) {
            (Some(m), Some(s)) => {
                args.extend(vec![
                    "-filter_complex".to_string(),
                    format!("[{m}:a][{s}:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]"),
                ]);
                Some("[aout]".to_string())
            }
            (Some(m), None) => Some(format!("{m}:a")),
            (None, Some(s)) => Some(format!("{s}:a")),
            (None, None) => None,
        };

        // Output 1: Screen (+ mic/system audio if present)
        args.extend(vec!["-map".to_string(), "0:v".to_string()]);
        if let Some(a_map) = audio_map {
            args.extend(vec!["-map".to_string(), a_map]);
        }
        if let Some((x, y, w, h)) = crop {
            args.extend(vec![
                "-vf".to_string(),
                format!("crop={w}:{h}:{x}:{y},{}", super::desktop_scale_filter(form_data)),
            ]);
        } else {
            args.extend(vec!["-vf".to_string(), super::desktop_scale_filter(form_data)]);
        }
        args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
        args.push(path_to_str(output_path)?.to_string());

        // Output 2: Webcam alone, for post-recording PiP editing
        args.extend(vec!["-map".to_string(), "1:v".to_string()]);
        args.extend(codec_args_for_ext_hw("mp4", &ffmpeg_path));
        args.push(path_to_str(&webcam_path)?.to_string());

        return spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await;
    }

    let mut args = if has_camera_overlay {
        let mut args: Vec<String> = vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-thread_queue_size".to_string(),
            "64".to_string(),
            "-capture_cursor".to_string(),
            (form_data.capture_cursor as u8).to_string(),
            "-framerate".to_string(),
            resolved_framerate(form_data, 30).to_string(),
            "-i".to_string(),
            av_input_spec(Some(screen_index), None),
        ];
        log::debug!("{} camera(s) overlaid", form_data.video_devices.len());
        add_camera_overlay_args(app_handle, &mut args, form_data, &video_devices, crop)?;
        let filter_complex_idx = args.len() - 1;
        args[filter_complex_idx].push_str("[vout]");

        let mut next_idx = 1 + form_data.video_devices.len();
        let mic_input_idx = audio_index.map(|index| {
            let idx = next_idx;
            next_idx += 1;
            args.extend(vec![
                "-f".to_string(),
                "avfoundation".to_string(),
                "-i".to_string(),
                av_input_spec(None, Some(index)),
            ]);
            idx
        });
        let sys_input_idx = system_audio.as_ref().map(|src| {
            let idx = next_idx;
            next_idx += 1;
            push_system_audio_input(&mut args, src);
            idx
        });
        let _ = next_idx;

        args.extend(vec!["-map".to_string(), "[vout]".to_string()]);
        match (mic_input_idx, sys_input_idx) {
            (Some(m), Some(s)) => {
                args[filter_complex_idx] = format!(
                    "{}; [{m}:a][{s}:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]",
                    args[filter_complex_idx]
                );
                args.extend(vec!["-map".to_string(), "[aout]".to_string()]);
            }
            (Some(m), None) => {
                args.extend(vec!["-map".to_string(), format!("{m}:a")]);
            }
            (None, Some(s)) => {
                args.extend(vec!["-map".to_string(), format!("{s}:a")]);
            }
            (None, None) => {}
        }
        args
    } else {
        screen_capture_args(screen_index, crop, audio_index, system_audio.as_ref(), form_data)
    };

    args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
    args.push(path_to_str(output_path)?.to_string());

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

//Screen and audio
pub async fn recording_with_output_sa(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, audio_devices) = list_avfoundation_devices(app_handle)?;
    let (screen_index, crop) = resolve_screen_target(&video_devices, form_data)?;
    let audio_index = if form_data.audio_device.trim().is_empty() {
        None
    } else {
        Some(
            find_index(&audio_devices, &form_data.audio_device).ok_or_else(|| {
                format!(
                    "Microphone '{}' was not found. Refresh devices or pick another microphone.",
                    form_data.audio_device
                )
            })?,
        )
    };
    let system_audio = resolve_mac_system_audio(app_handle, &state, form_data, &audio_devices).await;

    let mut args = screen_capture_args(screen_index, crop, audio_index, system_audio.as_ref(), form_data);
    // The container's codec table, as the other screen mode (sva) and Windows already apply: a
    // fragmented mp4 so a force-killed recording stays playable, and a pixel format players decode.
    args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
    args.extend(vec![
        "-y".to_string(),
        path_to_str(output_path)?.to_string(),
    ]);

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

//Video (camera) only
pub async fn recording_with_output_v(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, _audio_devices) = list_avfoundation_devices(app_handle)?;
    // Standalone video recording (no screen) only ever uses one camera, same as win.rs's own
    // recording_with_output_v - multi-camera only applies to the overlay-onto-screen modes above.
    let video_device = form_data.video_devices.first().cloned().unwrap_or_default();
    let camera_index = find_index(&video_devices, &video_device)
        .ok_or_else(|| format!("Camera '{}' not found", video_device))?;

    let mut args: Vec<String> = vec![
        "-f".to_string(),
        "avfoundation".to_string(),
        "-i".to_string(),
        av_input_spec(Some(camera_index), None),
    ];
    // Hardware encoding, and the container's own codec table, rather than the bare `-c:v mpeg4`
    // this used to hardcode. That old default ignored the file type the user picked entirely and
    // produced MPEG-4 Part 2 - a pre-H.264 codec with markedly worse quality per byte, and one
    // most players treat as legacy - while the equivalent Windows path had been using the shared
    // H.264 table all along. It also meant camera recordings carried no audio codec choice at all.
    args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
    args.push("-y".to_string());
    args.push(path_to_str(output_path)?.to_string());
    super::append_camera_preview_output(&mut args);

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

//Audio only
pub async fn recording_with_output_a(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (_video_devices, audio_devices) = list_avfoundation_devices(app_handle)?;
    let audio_index = find_index(&audio_devices, &form_data.audio_device)
        .ok_or_else(|| format!("Audio device '{}' not found", form_data.audio_device))?;

    let mut args: Vec<String> = vec![
        "-f".to_string(),
        "avfoundation".to_string(),
        "-i".to_string(),
        av_input_spec(None, Some(audio_index)),
    ];
    // Explicit audio codec and bitrate for the chosen container, as Windows does.
    args.extend(audio_codec_args_for_ext(&form_data.file_ext));
    args.extend(vec!["-y".to_string(), path_to_str(output_path)?.to_string()]);

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

//Video (camera) and audio
pub async fn recording_with_output_va(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, audio_devices) = list_avfoundation_devices(app_handle)?;
    // Same single-camera restriction as recording_with_output_v above.
    let video_device = form_data.video_devices.first().cloned().unwrap_or_default();
    let camera_index = find_index(&video_devices, &video_device)
        .ok_or_else(|| format!("Camera '{}' not found", video_device))?;
    let audio_index = if form_data.audio_device.trim().is_empty() {
        None
    } else {
        Some(
            find_index(&audio_devices, &form_data.audio_device).ok_or_else(|| {
                format!(
                    "Microphone '{}' was not found. Refresh devices or pick another microphone.",
                    form_data.audio_device
                )
            })?,
        )
    };

    let mut args: Vec<String> = vec![
        "-f".to_string(),
        "avfoundation".to_string(),
        "-i".to_string(),
        av_input_spec(Some(camera_index), audio_index),
    ];
    // Hardware encoding, and the container's own codec table, rather than the bare `-c:v mpeg4`
    // this used to hardcode. That old default ignored the file type the user picked entirely and
    // produced MPEG-4 Part 2 - a pre-H.264 codec with markedly worse quality per byte, and one
    // most players treat as legacy - while the equivalent Windows path had been using the shared
    // H.264 table all along. It also meant camera recordings carried no audio codec choice at all.
    args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
    args.push("-y".to_string());
    args.push(path_to_str(output_path)?.to_string());
    super::append_camera_preview_output(&mut args);

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

//Screen only
pub async fn recording_with_output_s(
    app_handle: &AppHandle,
    state: State<'_, AppState>,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, audio_devices) = list_avfoundation_devices(app_handle)?;
    let (screen_index, crop) = resolve_screen_target(&video_devices, form_data)?;
    // No mic in this mode at all (screen only) - system audio, if requested and available, becomes
    // the sole audio track rather than something to mix.
    let system_audio = resolve_mac_system_audio(app_handle, &state, form_data, &audio_devices).await;

    let mut args = screen_capture_args(screen_index, crop, None, system_audio.as_ref(), form_data);
    args.extend(codec_args_for_ext_hw(&form_data.file_ext, &ffmpeg_path));
    args.extend(vec![
        "-y".to_string(),
        path_to_str(output_path)?.to_string(),
    ]);

    spawn_recording(app_handle, &state, output_path, &ffmpeg_path, args).await
}

// A real instant screenshot: `-frames:v 1` tells ffmpeg to grab exactly one frame and exit on
// its own, so this is a single .output() call — no AppState involvement, no ffmpeg_process to
// track, nothing for stop_recording to stop. Replaces what used to be recording_with_output_c, a
// continuous screen recording started/stopped exactly like every other mode despite the
// "Screenshot" label the frontend showed for this record type — the same bug win.rs had.
pub async fn take_screenshot(
    app_handle: &AppHandle,
    output_path: &PathBuf,
    form_data: &FormData,
) -> Result<String, String> {
    let ffmpeg_path = get_ffmpeg_path(app_handle)?;
    let (video_devices, _audio_devices) = list_avfoundation_devices(app_handle)?;
    let (screen_index, crop) = resolve_screen_target(&video_devices, form_data)?;
    let output_path = output_path.clone();
    let capture_cursor = form_data.capture_cursor;

    tauri::async_runtime::spawn_blocking(move || {
        let mut args: Vec<String> = vec![
            "-f".to_string(),
            "avfoundation".to_string(),
            "-capture_cursor".to_string(),
            (capture_cursor as u8).to_string(),
            "-i".to_string(),
            av_input_spec(Some(screen_index), None),
        ];
        if let Some((x, y, w, h)) = crop {
            args.extend(vec![
                "-vf".to_string(),
                format!("crop={}:{}:{}:{}", w, h, x, y),
            ]);
        }
        args.extend(vec![
            "-frames:v".to_string(),
            "1".to_string(),
            "-y".to_string(),
            path_to_str(&output_path)?.to_string(),
        ]);

        let output = Command::new(&ffmpeg_path)
            .args(&args)
            .output()
            .map_err(|e| format!("Failed to capture screenshot: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Screenshot capture failed: {}",
                extract_ffmpeg_error(&stderr)
            ));
        }

        Ok(format!("Screenshot saved to {}", output_path.display()))
    })
    .await
    .map_err(|e| format!("Screenshot task panicked: {}", e))?
}

// Pauses/resumes every thread in the ffmpeg process at once via the standard POSIX job-control
// signals - the direct macOS/Linux equivalent of win.rs's per-thread SuspendThread/ResumeThread
// loop (Windows has no single "pause a process" signal, so it has to approximate this by hand;
// SIGSTOP/SIGCONT already do exactly this natively). Shelling out to `kill` rather than adding a
// libc dependency just for two syscalls this codebase otherwise has no other use for.
pub(crate) fn suspend_process(pid: u32) -> Result<(), String> {
    Command::new("kill")
        .args(["-STOP", &pid.to_string()])
        .status()
        .map_err(|e| format!("Failed to pause recording: {}", e))
        .and_then(|status| {
            status.success().then_some(()).ok_or_else(|| {
                "Failed to pause recording: kill -STOP exited with an error".to_string()
            })
        })
}

pub(crate) fn resume_process(pid: u32) -> Result<(), String> {
    Command::new("kill")
        .args(["-CONT", &pid.to_string()])
        .status()
        .map_err(|e| format!("Failed to resume recording: {}", e))
        .and_then(|status| {
            status.success().then_some(()).ok_or_else(|| {
                "Failed to resume recording: kill -CONT exited with an error".to_string()
            })
        })
}
