//! Stage 3 Unified GPU Export Pipeline (FFmpeg rawvideo <-> `briefcast-engine` `wgpu` Compositor).
//!
//! Streams decoded RGBA8 frames from FFmpeg stdout directly through `EngineManager`'s unified
//! `wgpu` `Rgba16Float` WGSL color-graph/CST compositor and pipes graded frames directly into the
//! FFmpeg encoder stdin (muxing the original clip's audio stream cleanly), achieving bit-exact
//! Preview == Export parity with zero intermediate frame files on disk.

use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Instant;

use briefcast_engine::color::cst::PrimaryGrade;
use briefcast_engine::color::nodes::ColorNodeGraph;
use briefcast_engine::render::gpu_compositor::blend_mode_index;
use briefcast_engine::schema::ColorSpace;
use briefcast_engine::EngineManager;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use crate::commands::recording::hide_console_window;
use crate::services::utility::path_to_str;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuExportClipRequest {
    pub source_path: String,
    pub output_path: String,
    pub start_seconds: Option<f64>,
    pub end_seconds: Option<f64>,
    pub color_graph: Option<ColorNodeGraph>,
    pub primary_grade: Option<PrimaryGrade>,
    pub input_space: Option<ColorSpace>,
    pub output_space: Option<ColorSpace>,
    pub tonemap_hdr_to_sdr: Option<bool>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub crf: Option<u8>,
    pub codec: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuExportProgressEvent {
    pub output_path: String,
    pub frame: u64,
    pub total_frames: u64,
    pub progress: f64,
    pub avg_gpu_frame_ms: f64,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuExportClipResult {
    pub output_path: String,
    pub frames_rendered: u64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub backend: String,
    pub used_hardware_gpu: bool,
    pub total_ms: f64,
    pub avg_gpu_frame_ms: f64,
}

pub(crate) fn enforce_even_dimensions(w: u32, h: u32) -> (u32, u32) {
    let ew = (w.max(2) / 2) * 2;
    let eh = (h.max(2) / 2) * 2;
    (ew, eh)
}

pub(crate) fn probe_stream_geometry(
    ffprobe_path: &Path,
    source_path: &str,
) -> Result<(u32, u32, f64, f64), String> {
    let mut cmd = Command::new(ffprobe_path);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    let out = cmd
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,r_frame_rate,duration",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            source_path,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Failed to run ffprobe: {}", e))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("ffprobe failed: {}", stderr.trim()));
    }
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("Invalid ffprobe JSON: {}", e))?;
    let stream = parsed
        .get("streams")
        .and_then(|s| s.as_array())
        .and_then(|a| a.first())
        .ok_or_else(|| "No video stream found in source file".to_string())?;

    let w = stream.get("width").and_then(|v| v.as_u64()).unwrap_or(1280) as u32;
    let h = stream.get("height").and_then(|v| v.as_u64()).unwrap_or(720) as u32;
    let fps = stream
        .get("r_frame_rate")
        .and_then(|v| v.as_str())
        .and_then(|r| {
            let mut parts = r.split('/');
            let num: f64 = parts.next()?.parse().ok()?;
            let den: f64 = parts.next().unwrap_or("1").parse().ok()?;
            if den > 0.0 && num > 0.0 {
                Some((num / den).clamp(1.0, 240.0))
            } else {
                None
            }
        })
        .unwrap_or(30.0);
    let duration = stream
        .get("duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| {
            parsed
                .get("format")
                .and_then(|f| f.get("duration"))
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
        })
        .unwrap_or(0.0);

    Ok((w, h, fps, duration))
}

pub(crate) fn build_encoder_codec_args(codec: Option<&str>, crf: u8) -> Vec<String> {
    let c = codec.unwrap_or("h264").to_ascii_lowercase();
    match c.as_str() {
        "prores" | "prores_ks" | "prores-422-hq" => vec![
            "-c:v".into(),
            "prores_ks".into(),
            "-profile:v".into(),
            "3".into(),
            "-pix_fmt".into(),
            "yuv422p10le".into(),
            "-c:a".into(),
            "pcm_s16le".into(),
        ],
        "hevc" | "h265" | "libx265" | "h265-10bit" => vec![
            "-c:v".into(),
            "libx265".into(),
            "-preset".into(),
            "fast".into(),
            "-crf".into(),
            crf.clamp(10, 36).to_string(),
            "-pix_fmt".into(),
            "yuv420p10le".into(),
            "-tag:v".into(),
            "hvc1".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-movflags".into(),
            "+faststart".into(),
        ],
        "av1" | "libsvtav1" => vec![
            "-c:v".into(),
            "libsvtav1".into(),
            "-preset".into(),
            "6".into(),
            "-crf".into(),
            crf.clamp(14, 42).to_string(),
            "-pix_fmt".into(),
            "yuv420p10le".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-movflags".into(),
            "+faststart".into(),
        ],
        _ => vec![
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            "fast".into(),
            "-crf".into(),
            crf.clamp(10, 34).to_string(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "192k".into(),
            "-movflags".into(),
            "+faststart".into(),
        ],
    }
}

pub fn export_clip_via_gpu_pipeline(
    app_handle: &AppHandle,
    mgr: &EngineManager,
    ffmpeg_path: &Path,
    ffprobe_path: &Path,
    req: &GpuExportClipRequest,
) -> Result<GpuExportClipResult, String> {
    let t0 = Instant::now();
    let (src_w, src_h, src_fps, src_dur) = probe_stream_geometry(ffprobe_path, &req.source_path)?;
    let (width, height) = enforce_even_dimensions(req.width.unwrap_or(src_w), req.height.unwrap_or(src_h));
    let fps = req.fps.unwrap_or(src_fps).clamp(1.0, 120.0);
    let start_s = req.start_seconds.unwrap_or(0.0).max(0.0);
    let end_s = req.end_seconds.filter(|&e| e > start_s);
    let expected_dur = end_s
        .map(|e| (e - start_s).max(0.05))
        .unwrap_or_else(|| (src_dur - start_s).max(0.05));
    let total_frames = ((expected_dur * fps).round() as u64).max(1);

    // Ensure parent directory exists.
    if let Some(parent) = Path::new(&req.output_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    // 1. Spawn FFmpeg decoder piping raw RGBA8 frames to stdout.
    let mut dec_args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
    if start_s > 0.001 {
        dec_args.push("-ss".into());
        dec_args.push(format!("{:.4}", start_s));
    }
    if let Some(e) = end_s {
        dec_args.push("-to".into());
        dec_args.push(format!("{:.4}", e));
    }
    dec_args.extend([
        "-i".into(),
        req.source_path.clone(),
        "-vf".into(),
        format!("scale={}:{}:flags=bicubic,fps={:.4}", width, height, fps),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "pipe:1".into(),
    ]);

    let mut dec_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut dec_cmd);
    let mut decoder = dec_cmd
        .args(&dec_args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn GPU export decoder: {}", e))?;

    // 2. Spawn FFmpeg encoder reading GPU-graded RGBA8 frames from stdin + muxing source audio.
    let mut enc_args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "-s".into(),
        format!("{}x{}", width, height),
        "-r".into(),
        format!("{:.4}", fps),
        "-i".into(),
        "pipe:0".into(),
    ];
    if start_s > 0.001 {
        enc_args.push("-ss".into());
        enc_args.push(format!("{:.4}", start_s));
    }
    if let Some(e) = end_s {
        enc_args.push("-to".into());
        enc_args.push(format!("{:.4}", e));
    }
    enc_args.extend([
        "-i".into(),
        req.source_path.clone(),
        "-map".into(),
        "0:v:0".into(),
        "-map".into(),
        "1:a?".into(),
        "-shortest".into(),
    ]);
    enc_args.extend(build_encoder_codec_args(req.codec.as_deref(), req.crf.unwrap_or(18)));
    enc_args.push(path_to_str(Path::new(&req.output_path))?.to_string());

    let mut enc_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut enc_cmd);
    let mut encoder = enc_cmd
        .args(&enc_args)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            let _ = decoder.kill();
            format!("Failed to spawn GPU export encoder: {}", e)
        })?;

    let frame_bytes = (width as usize) * (height as usize) * 4;
    let dec_stdout = decoder
        .stdout
        .take()
        .ok_or_else(|| "Decoder stdout unavailable".to_string())?;
    let enc_stdin = encoder
        .stdin
        .take()
        .ok_or_else(|| "Encoder stdin unavailable".to_string())?;

    let mut reader = BufReader::with_capacity(frame_bytes.min(4 * 1024 * 1024), dec_stdout);
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), enc_stdin);
    let mut frame_buf = vec![0u8; frame_bytes];

    let mut frames_rendered: u64 = 0;
    let mut sum_gpu_ms: f64 = 0.0;
    let mut backend = String::from("unknown");
    let mut used_hardware_gpu = false;

    loop {
        let mut read_total = 0usize;
        while read_total < frame_bytes {
            match reader.read(&mut frame_buf[read_total..]) {
                Ok(0) => break,
                Ok(n) => read_total += n,
                Err(e) => {
                    let _ = decoder.kill();
                    let _ = encoder.kill();
                    return Err(format!("Decoder read error at frame {}: {}", frames_rendered, e));
                }
            }
        }
        if read_total < frame_bytes {
            break; // Clean EOF
        }

        let rendered = if let Some(ref graph) = req.color_graph {
            let (f, _) = mgr.gpu_render_color_graph(&frame_buf, width, height, graph, false)?;
            f
        } else {
            mgr.gpu_grade_frame(
                &frame_buf,
                width,
                height,
                req.input_space.unwrap_or(ColorSpace::Rec709),
                req.output_space.unwrap_or(ColorSpace::Rec709),
                &req.primary_grade.clone().unwrap_or_default(),
                req.tonemap_hdr_to_sdr.unwrap_or(false),
                0.0,
            )?
        };

        backend = rendered.backend;
        used_hardware_gpu = rendered.used_hardware_gpu;
        sum_gpu_ms += rendered.gpu_time_ms;

        if let Err(e) = writer.write_all(&rendered.rgba) {
            let _ = decoder.kill();
            let _ = encoder.kill();
            return Err(format!("Encoder write error at frame {}: {}", frames_rendered, e));
        }

        frames_rendered += 1;
        if frames_rendered == 1 || frames_rendered % 6 == 0 {
            let progress = ((frames_rendered as f64 / total_frames as f64) * 99.0).clamp(0.0, 99.0);
            let _ = app_handle.emit(
                "gpu-export-progress",
                GpuExportProgressEvent {
                    output_path: req.output_path.clone(),
                    frame: frames_rendered,
                    total_frames,
                    progress,
                    avg_gpu_frame_ms: sum_gpu_ms / frames_rendered as f64,
                    backend: backend.clone(),
                },
            );
        }
    }

    writer
        .flush()
        .map_err(|e| format!("Failed to flush GPU export encoder stream: {}", e))?;
    drop(writer);

    let dec_out = decoder
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for decoder: {}", e))?;
    let enc_out = encoder
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for encoder: {}", e))?;

    if !dec_out.status.success() {
        return Err(format!(
            "GPU export decoder failed: {}",
            String::from_utf8_lossy(&dec_out.stderr).trim()
        ));
    }
    if !enc_out.status.success() {
        return Err(format!(
            "GPU export encoder failed: {}",
            String::from_utf8_lossy(&enc_out.stderr).trim()
        ));
    }
    if frames_rendered == 0 {
        return Err("GPU export decoded 0 video frames from source clip".into());
    }

    let avg_gpu_frame_ms = sum_gpu_ms / frames_rendered as f64;
    let _ = app_handle.emit(
        "gpu-export-progress",
        GpuExportProgressEvent {
            output_path: req.output_path.clone(),
            frame: frames_rendered,
            total_frames: frames_rendered,
            progress: 100.0,
            avg_gpu_frame_ms,
            backend: backend.clone(),
        },
    );

    Ok(GpuExportClipResult {
        output_path: req.output_path.clone(),
        frames_rendered,
        width,
        height,
        fps,
        backend,
        used_hardware_gpu,
        total_ms: t0.elapsed().as_secs_f64() * 1000.0,
        avg_gpu_frame_ms,
    })
}

// ============================================================================
// Multi-Clip / Multi-Track Timeline GPU Export (WGSL Grade + Crossfade + PiP)
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuTimelineClipSpec {
    pub source_path: String,
    pub start: f64,
    pub end: f64,
    pub speed: Option<f64>,
    pub color_graph: Option<ColorNodeGraph>,
    pub primary_grade: Option<PrimaryGrade>,
    pub transition_in_duration: Option<f64>,
    pub muted: Option<bool>,
    pub volume: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuTimelineOverlaySpec {
    pub source_path: String,
    pub start_time: f64,
    pub end_time: f64,
    pub trim_start: Option<f64>,
    /// Normalized bounding box `[0..1]` on the output canvas.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub opacity: Option<f32>,
    pub blend_mode: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuTimelineAudioSpec {
    pub source_path: String,
    pub start_time: f64,
    pub end_time: f64,
    pub trim_start: Option<f64>,
    pub volume: Option<f64>,
    pub muted: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuExportTimelineRequest {
    pub clips: Vec<GpuTimelineClipSpec>,
    #[serde(default)]
    pub overlays: Vec<GpuTimelineOverlaySpec>,
    #[serde(default)]
    pub audio_overlays: Vec<GpuTimelineAudioSpec>,
    pub output_path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub crf: Option<u8>,
    pub codec: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ScheduledTimelineClip {
    pub clip_index: usize,
    pub out_start: f64,
    pub out_end: f64,
    pub overlap_in: f64,
    pub speed: f64,
}

/// Computes output timeline ranges for a sequence of clips, accounting for speed multipliers
/// and crossfade overlap durations between consecutive clips.
pub(crate) fn schedule_timeline_clips(
    clips: &[GpuTimelineClipSpec],
) -> (Vec<ScheduledTimelineClip>, f64) {
    let mut out = Vec::with_capacity(clips.len());
    let mut cursor = 0.0_f64;
    for (idx, c) in clips.iter().enumerate() {
        let speed = c.speed.unwrap_or(1.0).clamp(0.1, 16.0);
        let src_dur = (c.end - c.start).max(0.04);
        let dur = (src_dur / speed).max(0.04);
        let overlap = if idx == 0 {
            0.0
        } else {
            let prev_dur = out
                .last()
                .map(|p: &ScheduledTimelineClip| p.out_end - p.out_start)
                .unwrap_or(0.0);
            c.transition_in_duration
                .unwrap_or(0.0)
                .max(0.0)
                .min(dur * 0.45)
                .min(prev_dur * 0.45)
        };
        let out_start = (cursor - overlap).max(0.0);
        let out_end = out_start + dur;
        cursor = out_end;
        out.push(ScheduledTimelineClip {
            clip_index: idx,
            out_start,
            out_end,
            overlap_in: overlap,
            speed,
        });
    }
    (out, cursor)
}

/// Places a scaled overlay RGBA frame into a transparent full-size canvas at normalized `(x, y, w, h)`
/// so `WGSL_COMPOSITE_BLEND` can blend it over the base layer with any blend mode & opacity.
pub(crate) fn blit_overlay_into_canvas(
    overlay_rgba: &[u8],
    ov_w: u32,
    ov_h: u32,
    canvas_w: u32,
    canvas_h: u32,
    norm_x: f64,
    norm_y: f64,
    dst: &mut [u8],
) {
    dst.fill(0);
    if ov_w == 0 || ov_h == 0 || canvas_w == 0 || canvas_h == 0 {
        return;
    }
    let px_x = (norm_x * canvas_w as f64).round() as i64;
    let px_y = (norm_y * canvas_h as f64).round() as i64;
    for y in 0..ov_h as i64 {
        let dy = px_y + y;
        if dy < 0 || dy >= canvas_h as i64 {
            continue;
        }
        let src_row = (y as usize) * (ov_w as usize) * 4;
        let dst_row = (dy as usize) * (canvas_w as usize) * 4;
        for x in 0..ov_w as i64 {
            let dx = px_x + x;
            if dx < 0 || dx >= canvas_w as i64 {
                continue;
            }
            let s = src_row + (x as usize) * 4;
            let d = dst_row + (dx as usize) * 4;
            dst[d..d + 4].copy_from_slice(&overlay_rgba[s..s + 4]);
        }
    }
}

fn atempo_chain(speed: f64) -> String {
    let mut s = speed.clamp(0.1, 16.0);
    let mut parts = Vec::new();
    while s > 2.0 {
        parts.push("atempo=2.0".to_string());
        s /= 2.0;
    }
    while s < 0.5 {
        parts.push("atempo=0.5".to_string());
        s /= 0.5;
    }
    parts.push(format!("atempo={:.4}", s));
    parts.join(",")
}

/// Builds an FFmpeg `-filter_complex` string mixing base clip audio tracks (with speed/volume/
/// silence fallback) plus external audio overlays delayed to their exact timeline start times.
pub(crate) fn build_timeline_audio_filter(
    clips: &[GpuTimelineClipSpec],
    schedule: &[ScheduledTimelineClip],
    clip_has_audio: &[bool],
    audio_overlays: &[GpuTimelineAudioSpec],
    overlay_has_audio: &[bool],
    base_input_offset: usize,
) -> Option<(String, String)> {
    if clips.is_empty() {
        return None;
    }
    let mut filters = Vec::new();
    let mut base_labels = Vec::new();

    for (i, sched) in schedule.iter().enumerate() {
        let clip = &clips[sched.clip_index];
        let out_dur = (sched.out_end - sched.out_start).max(0.04);
        let label = format!("ba{}", i);
        let muted = clip.muted.unwrap_or(false);
        let vol = clip.volume.unwrap_or(1.0).clamp(0.0, 4.0);
        if !muted && clip_has_audio.get(i).copied().unwrap_or(false) && vol > 1e-4 {
            let inp_idx = base_input_offset + i;
            let tempo = if (sched.speed - 1.0).abs() > 1e-3 {
                format!(",{}", atempo_chain(sched.speed))
            } else {
                String::new()
            };
            filters.push(format!(
                "[{}:a]atrim=start={:.4}:end={:.4},asetpts=PTS-STARTPTS{},volume={:.4},aresample=48000,aformat=channel_layouts=stereo[{}]",
                inp_idx,
                clip.start.max(0.0),
                clip.end.max(clip.start + 0.04),
                tempo,
                vol,
                label
            ));
        } else {
            filters.push(format!(
                "anullsrc=r=48000:cl=stereo,atrim=duration={:.4},asetpts=PTS-STARTPTS[{}]",
                out_dur, label
            ));
        }
        base_labels.push(format!("[{}]", label));
    }

    let base_mix_label = if base_labels.len() == 1 {
        "ba0".to_string()
    } else {
        filters.push(format!(
            "{}concat=n={}:v=0:a=1[base_audio]",
            base_labels.join(""),
            base_labels.len()
        ));
        "base_audio".to_string()
    };

    let overlay_input_offset = base_input_offset + clips.len();
    let mut mix_inputs = vec![format!("[{}]", base_mix_label)];
    for (j, ov) in audio_overlays.iter().enumerate() {
        if ov.muted.unwrap_or(false) || !overlay_has_audio.get(j).copied().unwrap_or(false) {
            continue;
        }
        let vol = ov.volume.unwrap_or(1.0).clamp(0.0, 4.0);
        if vol <= 1e-4 {
            continue;
        }
        let dur = (ov.end_time - ov.start_time).max(0.04);
        let trim_s = ov.trim_start.unwrap_or(0.0).max(0.0);
        let delay_ms = (ov.start_time.max(0.0) * 1000.0).round() as u64;
        let lbl = format!("oa{}", j);
        filters.push(format!(
            "[{}:a]atrim=start={:.4}:end={:.4},asetpts=PTS-STARTPTS,volume={:.4},aresample=48000,aformat=channel_layouts=stereo,adelay={}|{}[{}]",
            overlay_input_offset + j,
            trim_s,
            trim_s + dur,
            vol,
            delay_ms,
            delay_ms,
            lbl
        ));
        mix_inputs.push(format!("[{}]", lbl));
    }

    if mix_inputs.len() == 1 {
        Some((filters.join(";"), format!("[{}]", base_mix_label)))
    } else {
        filters.push(format!(
            "{}amix=inputs={}:duration=first:dropout_transition=0:normalize=0[out_audio]",
            mix_inputs.join(""),
            mix_inputs.len()
        ));
        Some((filters.join(";"), "[out_audio]".to_string()))
    }
}

fn probe_has_audio(ffprobe_path: &Path, source_path: &str) -> bool {
    let mut cmd = Command::new(ffprobe_path);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    let out = cmd
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "default=nw=1:nk=1",
            source_path,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output();
    match out {
        Ok(o) => String::from_utf8_lossy(&o.stdout).trim() == "audio",
        Err(_) => false,
    }
}

struct RawFrameStream {
    child: std::process::Child,
    reader: BufReader<std::process::ChildStdout>,
    frame_bytes: usize,
    last_frame: Vec<u8>,
    eof: bool,
}

impl RawFrameStream {
    fn spawn(
        ffmpeg_path: &Path,
        source_path: &str,
        start_s: f64,
        end_s: f64,
        width: u32,
        height: u32,
        fps: f64,
        speed: f64,
    ) -> Result<Self, String> {
        let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into()];
        if start_s > 0.001 {
            args.push("-ss".into());
            args.push(format!("{:.4}", start_s));
        }
        if end_s > start_s {
            args.push("-to".into());
            args.push(format!("{:.4}", end_s));
        }
        let speed_filter = if (speed - 1.0).abs() > 1e-3 {
            format!("setpts=PTS/{:.5},", speed.clamp(0.1, 16.0))
        } else {
            String::new()
        };
        args.extend([
            "-i".into(),
            source_path.to_string(),
            "-vf".into(),
            format!(
                "{}scale={}:{}:force_original_aspect_ratio=decrease,pad={}:{}:(ow-iw)/2:(oh-ih)/2:black,fps={:.4}",
                speed_filter, width, height, width, height, fps
            ),
            "-f".into(),
            "rawvideo".into(),
            "-pix_fmt".into(),
            "rgba".into(),
            "pipe:1".into(),
        ]);

        let mut cmd = Command::new(ffmpeg_path);
        #[cfg(windows)]
        hide_console_window(&mut cmd);
        let mut child = cmd
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Failed to spawn clip stream decoder: {}", e))?;

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Clip stream stdout unavailable".to_string())?;
        let frame_bytes = (width as usize) * (height as usize) * 4;
        Ok(Self {
            child,
            reader: BufReader::with_capacity(frame_bytes.min(2 * 1024 * 1024), stdout),
            frame_bytes,
            last_frame: vec![0u8; frame_bytes],
            eof: false,
        })
    }

    fn next_frame(&mut self, dst: &mut [u8]) -> Result<bool, String> {
        if self.eof {
            dst.copy_from_slice(&self.last_frame);
            return Ok(false);
        }
        let mut read_total = 0usize;
        while read_total < self.frame_bytes {
            match self.reader.read(&mut dst[read_total..]) {
                Ok(0) => {
                    self.eof = true;
                    dst.copy_from_slice(&self.last_frame);
                    return Ok(false);
                }
                Ok(n) => read_total += n,
                Err(e) => return Err(format!("Clip stream read error: {}", e)),
            }
        }
        self.last_frame.copy_from_slice(dst);
        Ok(true)
    }

    fn close(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Renders a full multi-clip, multi-track timeline through `briefcast-engine`'s `wgpu` GPU
/// compositor (`WGSL_CST_GRADE` for per-clip color graphs + `WGSL_COMPOSITE_BLEND` for crossfade
/// transitions and PiP/overlay tracks) directly into FFmpeg stdin with muxed multi-clip audio.
pub fn export_timeline_via_gpu_pipeline(
    app_handle: &AppHandle,
    mgr: &EngineManager,
    ffmpeg_path: &Path,
    ffprobe_path: &Path,
    req: &GpuExportTimelineRequest,
) -> Result<GpuExportClipResult, String> {
    if req.clips.is_empty() {
        return Err("Timeline GPU export requires at least one clip".into());
    }
    let t0 = Instant::now();
    let (src_w, src_h, src_fps, _) = probe_stream_geometry(ffprobe_path, &req.clips[0].source_path)?;
    let (width, height) = enforce_even_dimensions(req.width.unwrap_or(src_w), req.height.unwrap_or(src_h));
    let fps = req.fps.unwrap_or(src_fps).clamp(1.0, 120.0);

    let (schedule, total_duration) = schedule_timeline_clips(&req.clips);
    let total_frames = ((total_duration * fps).round() as u64).max(1);

    if let Some(parent) = Path::new(&req.output_path).parent() {
        if !parent.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(parent);
        }
    }

    let clip_has_audio: Vec<bool> = req
        .clips
        .iter()
        .map(|c| probe_has_audio(ffprobe_path, &c.source_path))
        .collect();
    let overlay_has_audio: Vec<bool> = req
        .audio_overlays
        .iter()
        .map(|o| probe_has_audio(ffprobe_path, &o.source_path))
        .collect();

    // Build FFmpeg encoder command: input 0 = rawvideo GPU RGBA frames; inputs 1..N = clip/audio sources.
    let mut enc_args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "-s".into(),
        format!("{}x{}", width, height),
        "-r".into(),
        format!("{:.4}", fps),
        "-i".into(),
        "pipe:0".into(),
    ];
    for c in &req.clips {
        enc_args.push("-i".into());
        enc_args.push(c.source_path.clone());
    }
    for o in &req.audio_overlays {
        enc_args.push("-i".into());
        enc_args.push(o.source_path.clone());
    }
    if let Some((fc, audio_label)) = build_timeline_audio_filter(
        &req.clips,
        &schedule,
        &clip_has_audio,
        &req.audio_overlays,
        &overlay_has_audio,
        1,
    ) {
        enc_args.push("-filter_complex".into());
        enc_args.push(fc);
        enc_args.push("-map".into());
        enc_args.push("0:v:0".into());
        enc_args.push("-map".into());
        enc_args.push(audio_label);
        enc_args.push("-shortest".into());
    } else {
        enc_args.push("-map".into());
        enc_args.push("0:v:0".into());
    }
    enc_args.extend(build_encoder_codec_args(req.codec.as_deref(), req.crf.unwrap_or(18)));
    enc_args.push(path_to_str(Path::new(&req.output_path))?.to_string());

    let mut enc_cmd = Command::new(ffmpeg_path);
    #[cfg(windows)]
    hide_console_window(&mut enc_cmd);
    let mut encoder = enc_cmd
        .args(&enc_args)
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn timeline GPU export encoder: {}", e))?;

    let frame_bytes = (width as usize) * (height as usize) * 4;
    let enc_stdin = encoder
        .stdin
        .take()
        .ok_or_else(|| "Encoder stdin unavailable".to_string())?;
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), enc_stdin);

    // Lazily opened raw RGBA decoders keyed by clip index & overlay index.
    let mut clip_streams: Vec<Option<RawFrameStream>> = (0..req.clips.len()).map(|_| None).collect();
    let mut overlay_streams: Vec<Option<(RawFrameStream, u32, u32)>> =
        (0..req.overlays.len()).map(|_| None).collect();

    let mut scratch_a = vec![0u8; frame_bytes];
    let mut scratch_b = vec![0u8; frame_bytes];
    let mut overlay_canvas = vec![0u8; frame_bytes];
    let mut frames_rendered: u64 = 0;
    let mut sum_gpu_ms: f64 = 0.0;
    let mut backend = String::from("unknown");
    let mut used_hardware_gpu = false;

    let grade_clip_buf = |clip: &GpuTimelineClipSpec, buf: &[u8]| -> Result<briefcast_engine::render::gpu_compositor::GpuRenderedFrame, String> {
        if let Some(ref graph) = clip.color_graph {
            let (f, _) = mgr.gpu_render_color_graph(buf, width, height, graph, false)?;
            Ok(f)
        } else if let Some(ref primary) = clip.primary_grade {
            mgr.gpu_grade_frame(
                buf,
                width,
                height,
                ColorSpace::Rec709,
                ColorSpace::Rec709,
                primary,
                false,
                0.0,
            )
        } else {
            mgr.gpu_grade_frame(
                buf,
                width,
                height,
                ColorSpace::Rec709,
                ColorSpace::Rec709,
                &PrimaryGrade::default(),
                false,
                0.0,
            )
        }
    };

    for frame_idx in 0..total_frames {
        let t = frame_idx as f64 / fps;

        // Find active clips covering timestamp `t` (at most 2 during a crossfade overlap).
        let mut active_indices: Vec<usize> = Vec::with_capacity(2);
        for (i, sc) in schedule.iter().enumerate() {
            if t >= sc.out_start - 1e-4 && t < sc.out_end + 1e-4 {
                active_indices.push(i);
            } else if t > sc.out_end + 0.05 {
                if let Some(st) = clip_streams[i].take() {
                    st.close();
                }
            }
        }
        if active_indices.is_empty() {
            active_indices.push(schedule.len() - 1);
        }

        // Decode & GPU-grade primary active clip.
        let primary_i = active_indices[0];
        if clip_streams[primary_i].is_none() {
            let c = &req.clips[primary_i];
            clip_streams[primary_i] = Some(RawFrameStream::spawn(
                ffmpeg_path,
                &c.source_path,
                c.start,
                c.end,
                width,
                height,
                fps,
                schedule[primary_i].speed,
            )?);
        }
        let _ = clip_streams[primary_i]
            .as_mut()
            .unwrap()
            .next_frame(&mut scratch_a)?;
        let mut current = grade_clip_buf(&req.clips[primary_i], &scratch_a)?;
        let mut frame_gpu_ms = current.gpu_time_ms;

        // If overlapping with incoming clip, GPU-grade incoming clip and blend on GPU via WGSL_COMPOSITE_BLEND.
        if active_indices.len() >= 2 {
            let next_i = active_indices[1];
            if clip_streams[next_i].is_none() {
                let c = &req.clips[next_i];
                clip_streams[next_i] = Some(RawFrameStream::spawn(
                    ffmpeg_path,
                    &c.source_path,
                    c.start,
                    c.end,
                    width,
                    height,
                    fps,
                    schedule[next_i].speed,
                )?);
            }
            let _ = clip_streams[next_i]
                .as_mut()
                .unwrap()
                .next_frame(&mut scratch_b)?;
            let incoming = grade_clip_buf(&req.clips[next_i], &scratch_b)?;
            frame_gpu_ms += incoming.gpu_time_ms;

            let sc_next = &schedule[next_i];
            let alpha = if sc_next.overlap_in > 1e-4 {
                ((t - sc_next.out_start) / sc_next.overlap_in).clamp(0.0, 1.0) as f32
            } else {
                1.0
            };
            let blended = mgr.gpu_composite_layers(
                &current.rgba,
                &incoming.rgba,
                width,
                height,
                alpha,
                0,
            )?;
            frame_gpu_ms += blended.gpu_time_ms;
            current = blended;
        }

        // Composite active multi-track PiP / video overlays via WGSL_COMPOSITE_BLEND on GPU.
        for (oi, ov) in req.overlays.iter().enumerate() {
            if t < ov.start_time - 1e-4 || t >= ov.end_time + 1e-4 {
                if let Some((st, _, _)) = overlay_streams[oi].take() {
                    st.close();
                }
                continue;
            }
            if overlay_streams[oi].is_none() {
                let (ow, oh) = enforce_even_dimensions(
                    ((ov.width.clamp(0.05, 1.0)) * width as f64).round() as u32,
                    ((ov.height.clamp(0.05, 1.0)) * height as f64).round() as u32,
                );
                let trim_s = ov.trim_start.unwrap_or(0.0).max(0.0);
                let dur = (ov.end_time - ov.start_time).max(0.04);
                let stream = RawFrameStream::spawn(
                    ffmpeg_path,
                    &ov.source_path,
                    trim_s,
                    trim_s + dur,
                    ow,
                    oh,
                    fps,
                    1.0,
                )?;
                overlay_streams[oi] = Some((stream, ow, oh));
            }
            if let Some((ref mut st, ow, oh)) = overlay_streams[oi] {
                let mut ov_buf = vec![0u8; (ow as usize) * (oh as usize) * 4];
                let _ = st.next_frame(&mut ov_buf)?;
                blit_overlay_into_canvas(
                    &ov_buf,
                    ow,
                    oh,
                    width,
                    height,
                    ov.x,
                    ov.y,
                    &mut overlay_canvas,
                );
                let mode = blend_mode_index(ov.blend_mode.as_deref().unwrap_or("normal"));
                let opacity = ov.opacity.unwrap_or(1.0).clamp(0.0, 1.0);
                let comp = mgr.gpu_composite_layers(
                    &current.rgba,
                    &overlay_canvas,
                    width,
                    height,
                    opacity,
                    mode,
                )?;
                frame_gpu_ms += comp.gpu_time_ms;
                current = comp;
            }
        }

        backend = current.backend;
        used_hardware_gpu = current.used_hardware_gpu;
        sum_gpu_ms += frame_gpu_ms;

        if let Err(e) = writer.write_all(&current.rgba) {
            for s in clip_streams.into_iter().flatten() {
                s.close();
            }
            for (s, _, _) in overlay_streams.into_iter().flatten() {
                s.close();
            }
            let _ = encoder.kill();
            return Err(format!(
                "Timeline GPU export encoder write error at frame {}: {}",
                frames_rendered, e
            ));
        }

        frames_rendered += 1;
        if frames_rendered == 1 || frames_rendered % 6 == 0 {
            let progress = ((frames_rendered as f64 / total_frames as f64) * 99.0).clamp(0.0, 99.0);
            let _ = app_handle.emit(
                "gpu-export-progress",
                GpuExportProgressEvent {
                    output_path: req.output_path.clone(),
                    frame: frames_rendered,
                    total_frames,
                    progress,
                    avg_gpu_frame_ms: sum_gpu_ms / frames_rendered as f64,
                    backend: backend.clone(),
                },
            );
        }
    }

    for s in clip_streams.into_iter().flatten() {
        s.close();
    }
    for (s, _, _) in overlay_streams.into_iter().flatten() {
        s.close();
    }

    writer
        .flush()
        .map_err(|e| format!("Failed to flush timeline GPU export stream: {}", e))?;
    drop(writer);

    let enc_out = encoder
        .wait_with_output()
        .map_err(|e| format!("Failed waiting for timeline GPU encoder: {}", e))?;
    if !enc_out.status.success() {
        return Err(format!(
            "Timeline GPU export encoder failed: {}",
            String::from_utf8_lossy(&enc_out.stderr).trim()
        ));
    }

    let avg_gpu_frame_ms = sum_gpu_ms / frames_rendered.max(1) as f64;
    let _ = app_handle.emit(
        "gpu-export-progress",
        GpuExportProgressEvent {
            output_path: req.output_path.clone(),
            frame: frames_rendered,
            total_frames: frames_rendered,
            progress: 100.0,
            avg_gpu_frame_ms,
            backend: backend.clone(),
        },
    );

    Ok(GpuExportClipResult {
        output_path: req.output_path.clone(),
        frames_rendered,
        width,
        height,
        fps,
        backend,
        used_hardware_gpu,
        total_ms: t0.elapsed().as_secs_f64() * 1000.0,
        avg_gpu_frame_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn even_dimensions_enforce_mod2_floor() {
        assert_eq!(enforce_even_dimensions(1921, 1081), (1920, 1080));
        assert_eq!(enforce_even_dimensions(1, 1), (2, 2));
        assert_eq!(enforce_even_dimensions(1280, 720), (1280, 720));
    }

    #[test]
    fn encoder_codec_args_cover_h264_hevc_prores_and_av1() {
        let h264 = build_encoder_codec_args(Some("h264"), 18);
        assert!(h264.contains(&"libx264".to_string()));

        let prores = build_encoder_codec_args(Some("prores-422-hq"), 18);
        assert!(prores.contains(&"prores_ks".to_string()));
        assert!(prores.contains(&"yuv422p10le".to_string()));

        let hevc = build_encoder_codec_args(Some("h265-10bit"), 20);
        assert!(hevc.contains(&"libx265".to_string()));
        assert!(hevc.contains(&"hvc1".to_string()));

        let av1 = build_encoder_codec_args(Some("av1"), 24);
        assert!(av1.contains(&"libsvtav1".to_string()));
    }

    #[test]
    fn timeline_scheduler_computes_speed_and_crossfade_overlaps() {
        let clips = vec![
            GpuTimelineClipSpec {
                source_path: "a.mp4".into(),
                start: 0.0,
                end: 10.0,
                speed: Some(2.0), // 5.0s output
                color_graph: None,
                primary_grade: None,
                transition_in_duration: None,
                muted: None,
                volume: None,
            },
            GpuTimelineClipSpec {
                source_path: "b.mp4".into(),
                start: 1.0,
                end: 5.0,
                speed: Some(1.0), // 4.0s output, 1.0s overlap -> 4.0..8.0
                color_graph: None,
                primary_grade: None,
                transition_in_duration: Some(1.0),
                muted: None,
                volume: None,
            },
        ];
        let (sched, total) = schedule_timeline_clips(&clips);
        assert_eq!(sched.len(), 2);
        assert!((sched[0].out_start - 0.0).abs() < 1e-6);
        assert!((sched[0].out_end - 5.0).abs() < 1e-6);
        assert!((sched[1].out_start - 4.0).abs() < 1e-6);
        assert!((sched[1].out_end - 8.0).abs() < 1e-6);
        assert!((total - 8.0).abs() < 1e-6);
    }

    #[test]
    fn blit_overlay_and_audio_filter_compose_cleanly() {
        let ov = vec![255u8, 0, 128, 255].repeat(2 * 2);
        let mut canvas = vec![0u8; 4 * 4 * 4];
        blit_overlay_into_canvas(&ov, 2, 2, 4, 4, 0.5, 0.5, &mut canvas);
        // Pixel (2, 2) should hold the overlay color; pixel (0, 0) remains transparent.
        assert_eq!(&canvas[0..4], &[0, 0, 0, 0]);
        let off = (2 * 4 + 2) * 4;
        assert_eq!(&canvas[off..off + 4], &[255, 0, 128, 255]);

        let clips = vec![GpuTimelineClipSpec {
            source_path: "a.mp4".into(),
            start: 0.0,
            end: 4.0,
            speed: Some(1.5),
            color_graph: None,
            primary_grade: None,
            transition_in_duration: None,
            muted: Some(false),
            volume: Some(0.9),
        }];
        let (sched, _) = schedule_timeline_clips(&clips);
        let audio_ov = vec![GpuTimelineAudioSpec {
            source_path: "music.mp3".into(),
            start_time: 0.5,
            end_time: 3.5,
            trim_start: Some(0.0),
            volume: Some(0.4),
            muted: Some(false),
        }];
        let (fc, lbl) = build_timeline_audio_filter(&clips, &sched, &[true], &audio_ov, &[true], 1)
            .expect("audio filter");
        assert!(fc.contains("atempo=1.5000"));
        assert!(fc.contains("adelay=500|500"));
        assert!(fc.contains("amix=inputs=2"));
        assert_eq!(lbl, "[out_audio]");
    }
}
