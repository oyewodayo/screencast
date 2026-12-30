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
}
