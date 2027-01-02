// commands/conversion/share_fix.rs
//
// Video sharing compatibility doctor & 1-click fixer for WhatsApp, X (Twitter), Instagram,
// Telegram, and Discord. Inspects any video (whether created by Briefcast, OBS, iPhone, Android,
// or another tool) with ffprobe, explains in plain English why messaging/social apps might reject
// it, and produces a universally playable H.264/AAC MP4 copy without touching the original unless
// requested.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShareIssue {
    pub code: String,
    pub severity: String, // "blocker" | "warning"
    pub title: String,
    pub detail: String,
    pub platforms: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoTechSummary {
    pub container: String,
    pub video_codec: String,
    pub profile: Option<String>,
    pub level: Option<i64>,
    pub width: u64,
    pub height: u64,
    pub fps: f64,
    pub is_vfr: bool,
    pub pix_fmt: String,
    pub color_space: Option<String>,
    pub color_range: Option<String>,
    pub color_transfer: Option<String>,
    pub is_hdr: bool,
    pub audio_codec: Option<String>,
    pub bitrate_kbps: u64,
    pub size_bytes: u64,
    pub duration_secs: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareDiagnosis {
    pub compatible: bool,
    pub issues: Vec<ShareIssue>,
    pub current: VideoTechSummary,
    pub target_width: u64,
    pub target_height: u64,
    pub target_fps: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareFixResult {
    pub output_path: String,
    pub file_name: String,
    pub original_size: u64,
    pub fixed_size: u64,
    pub diagnosis_after: ShareDiagnosis,
}

fn parse_fraction(raw: Option<&str>) -> Option<f64> {
    let text = raw?.trim();
    if text.is_empty() {
        return None;
    }
    let val = match text.split_once('/') {
        Some((n, d)) => {
            let num = n.parse::<f64>().ok()?;
            let den = d.parse::<f64>().ok()?;
            if den <= 0.0 {
                return None;
            }
            num / den
        }
        None => text.parse::<f64>().ok()?,
    };
    if val.is_finite() && val > 0.0 { Some(val) } else { None }
}

fn format_level(level: i64) -> String {
    if level >= 10 {
        format!("{}.{}", level / 10, level % 10)
    } else {
        level.to_string()
    }
}

fn probe_media_json(ffprobe_path: &Path, input: &Path) -> Result<serde_json::Value, String> {
    let mut cmd = Command::new(ffprobe_path);
    cmd.args(["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"]);
    cmd.arg(path_to_str(input)?);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    let output = cmd.output().map_err(|e| format!("Failed to run ffprobe: {}", e))?;
    if !output.status.success() {
        return Err("Couldn't inspect this video file".to_string());
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Failed to read video details: {}", e))
}

fn extract_video_rotation(video: &serde_json::Value) -> f64 {
    video["side_data_list"]
        .as_array()
        .and_then(|list| list.iter().find_map(|d| d["rotation"].as_f64()))
        .or_else(|| video["tags"]["rotate"].as_str().and_then(|r| r.parse::<f64>().ok()))
        .unwrap_or(0.0)
}

fn target_fps_for(avg_fps: Option<f64>, r_fps: Option<f64>, cap: f64) -> f64 {
    let sane = |f: f64| f.is_finite() && (1.0..=120.0).contains(&f);
    let source = match (avg_fps.filter(|&f| sane(f)), r_fps.filter(|&f| sane(f))) {
        (Some(a), Some(r)) if (r / a > 1.5 || a / r > 1.5) => a.max(r).min(cap),
        (Some(a), _) => a,
        (None, Some(r)) => r,
        (None, None) => 30.0,
    };
    let clamped = source.min(cap);
    // Keep clean standard rates intact (23.976, 24, 25, 29.97, 30, 60)
    if (clamped - 23.976).abs() < 0.05 {
        23.976
    } else if (clamped - 29.97).abs() < 0.05 {
        29.97
    } else if (clamped - 59.94).abs() < 0.05 {
        59.94
    } else {
        (clamped * 100.0).round() / 100.0
    }
}

pub(crate) fn diagnose_probe_json(probe: &serde_json::Value, path: &Path, size_bytes: u64) -> Result<ShareDiagnosis, String> {
    let streams = probe["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|st| st["codec_type"] == "video" && st["disposition"]["attached_pic"].as_i64() != Some(1))
        .ok_or("This file has no video stream")?;
    let audio = streams.iter().find(|st| st["codec_type"] == "audio");

    let mut width = video["width"].as_u64().unwrap_or(0);
    let mut height = video["height"].as_u64().unwrap_or(0);
    if width == 0 || height == 0 {
        return Err("Couldn't read the video's dimensions".to_string());
    }
    let rotation = extract_video_rotation(video);
    if (rotation.abs() as i64) % 180 == 90 {
        std::mem::swap(&mut width, &mut height);
    }

    let container = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let video_codec = video["codec_name"].as_str().unwrap_or("unknown").to_ascii_lowercase();
    let profile = video["profile"].as_str().map(|s| s.to_string());
    let level = video["level"].as_i64().filter(|&l| l > 0);
    let pix_fmt = video["pix_fmt"].as_str().unwrap_or("unknown").to_ascii_lowercase();
    let color_space = video["color_space"]
        .as_str()
        .filter(|s| !s.is_empty() && *s != "unknown" && *s != "reserved")
        .map(|s| s.to_ascii_lowercase());
    let color_range = video["color_range"]
        .as_str()
        .filter(|s| !s.is_empty() && *s != "unknown")
        .map(|s| s.to_ascii_lowercase());
    let color_transfer = video["color_transfer"]
        .as_str()
        .filter(|s| !s.is_empty() && *s != "unknown" && *s != "reserved")
        .map(|s| s.to_ascii_lowercase());
    let is_hdr = color_transfer.as_deref().is_some_and(is_hdr_transfer);
    let audio_codec = audio.and_then(|a| a["codec_name"].as_str()).map(|s| s.to_ascii_lowercase());

    let r_fps = parse_fraction(video["r_frame_rate"].as_str());
    let avg_fps = parse_fraction(video["avg_frame_rate"].as_str());
    let is_vfr = r_fps.is_some_and(|r| r > 120.0)
        || match (r_fps, avg_fps) {
            (Some(r), Some(a)) if a > 0.0 => (r / a) > 1.5 || (a / r) > 1.5,
            _ => false,
        };
    let effective_fps = avg_fps
        .filter(|&f| f <= 500.0)
        .or_else(|| r_fps.filter(|&f| f <= 500.0))
        .unwrap_or(30.0);

    let duration_secs = probe["format"]["duration"]
        .as_str()
        .and_then(|d| d.parse::<f64>().ok())
        .or_else(|| video["duration"].as_str().and_then(|d| d.parse::<f64>().ok()))
        .unwrap_or(0.0);
    let bitrate_kbps = probe["format"]["bit_rate"]
        .as_str()
        .and_then(|b| b.parse::<u64>().ok())
        .map(|bps| bps / 1000)
        .unwrap_or_else(|| {
            if duration_secs > 0.1 {
                ((size_bytes as f64 * 8.0) / duration_secs / 1000.0) as u64
            } else {
                0
            }
        });

    let mut issues: Vec<ShareIssue> = Vec::new();
    let all_apps = vec!["WhatsApp".into(), "X".into(), "Instagram".into(), "Telegram".into()];

    if !matches!(container.as_str(), "mp4" | "m4v") {
        let label = if container.is_empty() { "unknown".to_string() } else { container.to_uppercase() };
        issues.push(ShareIssue {
            code: "container".into(),
            severity: "blocker".into(),
            title: format!("{label} file container"),
            detail: "Messaging and social apps expect MP4. Non-MP4 files are frequently rejected or fail to preview.".into(),
            platforms: all_apps.clone(),
        });
    }

    if video_codec != "h264" {
        issues.push(ShareIssue {
            code: "codec".into(),
            severity: "blocker".into(),
            title: format!("{} video codec", video_codec.to_uppercase()),
            detail: "WhatsApp, X, and older phones reliably accept H.264 (AVC). Other codecs like HEVC/H.265, VP9, or AV1 often fail to upload or play.".into(),
            platforms: all_apps.clone(),
        });
    }

    if let Some(ref prof) = profile {
        let low = prof.to_ascii_lowercase();
        if video_codec == "h264" && (low.contains("10") || low.contains("4:2:2") || low.contains("4:4:4")) {
            issues.push(ShareIssue {
                code: "profile".into(),
                severity: "blocker".into(),
                title: format!("Unsupported H.264 profile ({prof})"),
                detail: "Mobile and web apps require standard 8-bit 4:2:0 H.264 High/Main/Baseline profile.".into(),
                platforms: all_apps.clone(),
            });
        }
    }

    if video_codec == "h264" {
        if let Some(lvl) = level {
            if lvl > 40 {
                issues.push(ShareIssue {
                    code: "level".into(),
                    severity: "blocker".into(),
                    title: format!("H.264 Level {} is too high", format_level(lvl)),
                    detail: "WhatsApp Status and X reject streams above Level 4.0–4.2 (often caused by >1080p resolution or >60 fps).".into(),
                    platforms: vec!["WhatsApp".into(), "X".into(), "Instagram".into()],
                });
            }
        }
    }

    if matches!(color_space.as_deref(), Some("gbr" | "rgb" | "ycgco")) {
        let cs = color_space.as_deref().unwrap_or("gbr");
        issues.push(ShareIssue {
            code: "color_space".into(),
            severity: "blocker".into(),
            title: format!("Non-standard color space ({cs})"),
            detail: "RGB/GBR color metadata (common on GPU screen recordings) is rejected by encoders, WhatsApp, and X.".into(),
            platforms: all_apps.clone(),
        });
    }

    if pix_fmt != "yuv420p" || color_range.as_deref() == Some("pc") {
        let is_full_range = pix_fmt == "yuvj420p" || color_range.as_deref() == Some("pc");
        if is_full_range {
            issues.push(ShareIssue {
                code: "color_range".into(),
                severity: "blocker".into(),
                title: "Full-range color format (pc / yuvj420p)".into(),
                detail: "Social and messaging apps expect standard limited-range (tv) yuv420p; full-range video can be rejected or look washed out.".into(),
                platforms: vec!["WhatsApp".into(), "X".into(), "Instagram".into()],
            });
        } else {
            issues.push(ShareIssue {
                code: "pix_fmt".into(),
                severity: "blocker".into(),
                title: format!("Unsupported pixel format ({pix_fmt})"),
                detail: "10-bit, 4:2:2, 4:4:4, or RGB pixel formats aren't supported everywhere — standard 8-bit yuv420p works on every platform.".into(),
                platforms: all_apps.clone(),
            });
        }
    }

    if is_hdr {
        issues.push(ShareIssue {
            code: "hdr".into(),
            severity: "warning".into(),
            title: "HDR video (PQ / HLG)".into(),
            detail: "Can look washed out or grey on apps and screens without HDR support. Fixing converts it cleanly to vivid SDR (BT.709).".into(),
            platforms: vec!["WhatsApp".into(), "X".into(), "Discord".into()],
        });
    }

    let (target_width, target_height) = share_ready_dimensions(width, height);
    if width != target_width || height != target_height {
        if width % 2 != 0 || height % 2 != 0 {
            issues.push(ShareIssue {
                code: "odd_dimensions".into(),
                severity: "blocker".into(),
                title: format!("Odd dimensions ({width}×{height})"),
                detail: "H.264 encoders and mobile players require even width and height.".into(),
                platforms: all_apps.clone(),
            });
        } else {
            issues.push(ShareIssue {
                code: "resolution".into(),
                severity: "blocker".into(),
                title: format!("Resolution {width}×{height} exceeds 1080p"),
                detail: format!(
                    "WhatsApp Status and X reject videos larger than 1080p. Scaling cleanly to {target_width}×{target_height} preserves aspect ratio."
                ),
                platforms: vec!["WhatsApp".into(), "X".into(), "Instagram".into()],
            });
        }
    }

    if is_vfr && (effective_fps > 30.5 || r_fps.is_some_and(|r| r > 120.0)) {
        let rate_note = if r_fps.is_some_and(|r| r > 120.0) && effective_fps > 60.5 {
            format!("{:.1} fps variable frame rate (1000000/1 timebase)", effective_fps)
        } else if r_fps.is_some_and(|r| r > 120.0) {
            format!("Unstable variable frame rate ({:.1} fps avg)", effective_fps)
        } else {
            format!("Variable frame rate ({:.1} fps)", effective_fps)
        };
        issues.push(ShareIssue {
            code: "vfr".into(),
            severity: "blocker".into(),
            title: rate_note,
            detail: "WhatsApp and X frequently reject variable-frame-rate or >60 fps videos, or play them out of sync.".into(),
            platforms: vec!["WhatsApp".into(), "X".into(), "Instagram".into()],
        });
    } else if effective_fps > 60.5 {
        issues.push(ShareIssue {
            code: "high_fps".into(),
            severity: "blocker".into(),
            title: format!("Very high frame rate ({:.1} fps)", effective_fps),
            detail: "Exceeds the 30–60 fps ceiling accepted by WhatsApp, X, and Instagram.".into(),
            platforms: vec!["WhatsApp".into(), "X".into(), "Instagram".into()],
        });
    } else if effective_fps > 30.5 {
        issues.push(ShareIssue {
            code: "fps_above_30".into(),
            severity: "warning".into(),
            title: format!("High frame rate ({:.0} fps)", effective_fps.round()),
            detail: "WhatsApp Status requires 30 fps or less (X and YouTube accept up to 60 fps).".into(),
            platforms: vec!["WhatsApp".into(), "Instagram".into()],
        });
    }

    if let Some(ref ac) = audio_codec {
        if ac != "aac" {
            issues.push(ShareIssue {
                code: "audio_codec".into(),
                severity: "blocker".into(),
                title: format!("{} audio track", ac.to_uppercase()),
                detail: "WhatsApp, X, and iOS expect AAC audio inside MP4; other audio codecs can fail or play silently.".into(),
                platforms: all_apps.clone(),
            });
        }
    }

    if bitrate_kbps > 10_000 {
        issues.push(ShareIssue {
            code: "bitrate".into(),
            severity: "warning".into(),
            title: format!("High bitrate ({:.1} Mbps)", bitrate_kbps as f64 / 1000.0),
            detail: "Large bitrates slow down uploads and can hit WhatsApp/Discord file-size caps.".into(),
            platforms: vec!["WhatsApp".into(), "Discord".into(), "X".into()],
        });
    }

    let has_blocker = issues.iter().any(|i| i.severity == "blocker");
    let target_fps = target_fps_for(avg_fps, r_fps, 30.0);

    Ok(ShareDiagnosis {
        compatible: !has_blocker && issues.is_empty(),
        issues,
        current: VideoTechSummary {
            container,
            video_codec,
            profile,
            level,
            width,
            height,
            fps: (effective_fps * 10.0).round() / 10.0,
            is_vfr,
            pix_fmt,
            color_space,
            color_range,
            color_transfer,
            is_hdr,
            audio_codec,
            bitrate_kbps,
            size_bytes,
            duration_secs,
        },
        target_width,
        target_height,
        target_fps,
    })
}

#[tauri::command]
pub async fn diagnose_video_sharing(
    app_handle: AppHandle,
    input_path: String,
) -> Result<ShareDiagnosis, String> {
    let input = PathBuf::from(&input_path);
    if !input.exists() {
        return Err("Video file does not exist".to_string());
    }
    let ffprobe_path = get_ffprobe_path(&app_handle)?;
    blocking(move || {
        let size_bytes = input.metadata().map(|m| m.len()).unwrap_or(0);
        let probe = probe_media_json(&ffprobe_path, &input)?;
        diagnose_probe_json(&probe, &input, size_bytes)
    })
    .await?
}

// Builds the FFmpeg arguments for `fix_video_for_sharing`. Pure helper so tests can assert exact
// encoder/filter invariants without invoking FFmpeg.
pub(crate) fn build_share_fix_args(
    diagnosis: &ShareDiagnosis,
    has_audio: bool,
    preset: &str,
    can_tonemap: bool,
) -> Vec<String> {
    let smooth60 = preset == "smooth60";
    let (w, h) = (diagnosis.target_width, diagnosis.target_height);
    let max_fps = if smooth60 { 60.0 } else { 30.0 };
    let out_fps = if diagnosis.current.fps >= 1.0 && diagnosis.current.fps <= max_fps + 0.5 && !diagnosis.current.is_vfr {
        // Keep exact rate if already CFR within budget
        if (diagnosis.current.fps - 23.976).abs() < 0.05 {
            "24000/1001".to_string()
        } else if (diagnosis.current.fps - 29.97).abs() < 0.05 {
            "30000/1001".to_string()
        } else if (diagnosis.current.fps - 59.94).abs() < 0.05 {
            "60000/1001".to_string()
        } else {
            format!("{:.0}", diagnosis.current.fps.round().max(1.0))
        }
    } else if smooth60 && diagnosis.current.fps > 30.5 {
        "60".to_string()
    } else {
        "30".to_string()
    };

    let matrix = if h >= 720 { "bt709" } else { "bt601" };
    let color_tag = if h >= 720 { "bt709" } else { "smpte170m" };

    let mut vf_parts: Vec<String> = Vec::new();
    if diagnosis.current.is_hdr && can_tonemap {
        vf_parts.push(hdr_to_sdr_chain().to_string());
    }
    vf_parts.push(format!(
        "scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:out_color_matrix={matrix}:out_range=tv"
    ));
    vf_parts.push("setsar=1".to_string());
    vf_parts.push(format!("fps={out_fps}"));
    vf_parts.push("format=yuv420p".to_string());

    let (crf, level, maxrate, bufsize, audio_bitrate) = if smooth60 {
        ("19", "4.2", "10M", "20M", "192k")
    } else {
        ("20", "4.0", "6M", "12M", "128k")
    };

    let mut args: Vec<String> = vec![
        "-map".into(), "0:V:0".into(),
        "-vf".into(), vf_parts.join(","),
        "-c:v".into(), "libx264".into(),
        "-preset".into(), "veryfast".into(),
        "-crf".into(), crf.into(),
        "-profile:v".into(), "high".into(),
        "-level:v".into(), level.into(),
        "-maxrate".into(), maxrate.into(),
        "-bufsize".into(), bufsize.into(),
        "-pix_fmt".into(), "yuv420p".into(),
        "-r".into(), out_fps,
        "-color_range".into(), "tv".into(),
        "-colorspace".into(), color_tag.into(),
        "-color_primaries".into(), color_tag.into(),
        "-color_trc".into(), color_tag.into(),
        "-movflags".into(), "+faststart".into(),
    ];

    if has_audio {
        args.extend([
            "-map".into(), "0:a:0".into(),
            "-c:a".into(), "aac".into(),
            "-b:a".into(), audio_bitrate.into(),
            "-ar".into(), "48000".into(),
            "-ac".into(), "2".into(),
        ]);
    } else {
        args.push("-an".into());
    }
    args
}

#[tauri::command]
pub async fn fix_video_for_sharing(
    app_handle: AppHandle,
    window: Window,
    state: State<'_, ConversionState>,
    input_path: String,
    preset: Option<String>,
    preserve_original: Option<bool>,
) -> Result<ShareFixResult, String> {
    let input = PathBuf::from(&input_path);
    if !input.exists() {
        return Err("Video file does not exist".to_string());
    }
    let preserve = preserve_original.unwrap_or(true);
    let preset_name = preset.unwrap_or_else(|| "universal".to_string());

    let ffprobe_path = get_ffprobe_path(&app_handle)?;
    let ffmpeg_path = get_ffmpeg_path(&app_handle)?;
    let input_for_probe = input.clone();
    let (original_size, diagnosis_before, can_tonemap) = blocking(move || -> Result<_, String> {
        let size = input_for_probe.metadata().map(|m| m.len()).unwrap_or(0);
        let probe = probe_media_json(&ffprobe_path, &input_for_probe)?;
        let diag = diagnose_probe_json(&probe, &input_for_probe, size)?;
        let tonemap = diag.current.is_hdr
            && ffmpeg_has_filter(&ffmpeg_path, "zscale")
            && ffmpeg_has_filter(&ffmpeg_path, "tonemap");
        Ok((size, diag, tonemap))
    })
    .await??;

    let has_audio = diagnosis_before.current.audio_codec.is_some();
    let owned_args = build_share_fix_args(&diagnosis_before, has_audio, &preset_name, can_tonemap);
    let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();

    let stem = input.file_stem().and_then(|s| s.to_str()).unwrap_or("video");
    let parent = input.parent().unwrap_or_else(|| Path::new("."));
    let target = parent.join(format!("{} (share-ready).mp4", export_base_name(stem)));

    let written = run_conversion(
        &app_handle,
        &window,
        &state,
        &[InputSpec::plain(input_path.clone())],
        &input_path,
        target,
        &arg_refs,
    )
    .await?;

    let mut final_path = PathBuf::from(&written);
    if !preserve && final_path != input {
        // Replace original with fixed MP4 (same stem if extension was already mp4).
        let replace_target = input.with_extension("mp4");
        if replace_target == input {
            let _ = std::fs::remove_file(&input);
            if std::fs::rename(&final_path, &replace_target).is_ok() {
                final_path = replace_target;
            }
        } else {
            let _ = std::fs::remove_file(&input);
        }
    }

    let ffprobe_after = get_ffprobe_path(&app_handle)?;
    let verify_path = final_path.clone();
    let (fixed_size, diagnosis_after) = blocking(move || -> Result<_, String> {
        let size = verify_path.metadata().map(|m| m.len()).unwrap_or(0);
        let probe = probe_media_json(&ffprobe_after, &verify_path)?;
        let diag = diagnose_probe_json(&probe, &verify_path, size)?;
        Ok((size, diag))
    })
    .await??;

    let file_name = final_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("video.mp4")
        .to_string();

    Ok(ShareFixResult {
        output_path: path_to_str(&final_path)?.to_string(),
        file_name,
        original_size,
        fixed_size,
        diagnosis_after,
    })
}
