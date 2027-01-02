//! Cross-platform OS file-association ("Open with Briefcast") intake queue.
//!
//! Handles all three OS file-launch paths identically:
//! - Cold launch on Windows / Linux (`std::env::args()`)
//! - Second-instance launch on Windows / Linux (`tauri-plugin-single-instance` callback)
//! - Cold or warm Apple Event open on macOS (`RunEvent::Opened { urls }`)
//!
//! Incoming paths are validated against Briefcast's supported extensions, stashed in
//! [`PendingOpenFiles`] (so files passed before React mounts are never lost), and emitted as an
//! `"open-external-files"` event when the main window is already running.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};

pub const OPEN_EXTERNAL_FILES_EVENT: &str = "open-external-files";

const SUPPORTED_EXTENSIONS: &[&str] = &[
    // Briefcast projects & video
    "briefvideo",
    "mp4",
    "m4v",
    "mkv",
    "mov",
    "webm",
    "avi",
    "wmv",
    "flv",
    // Audio
    "mp3",
    "wav",
    "m4a",
    "aac",
    "ogg",
    "opus",
    "flac",
    // Images
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "bmp",
    "heic",
    "heif",
    // PDF, slides & docs
    "pdf",
    "pptx",
    "ppt",
    "docx",
    "md",
    "markdown",
    "txt",
];

#[derive(Default)]
pub struct PendingOpenFiles(Mutex<Vec<String>>);

pub fn is_supported_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_ascii_lowercase();
    SUPPORTED_EXTENSIONS.iter().any(|allowed| *allowed == lower)
}

fn resolve_candidate(raw: &str, cwd: Option<&str>) -> Option<PathBuf> {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return None;
    }
    let path = if trimmed.starts_with("file://") {
        tauri::Url::parse(trimmed)
            .ok()
            .and_then(|u| u.to_file_path().ok())?
    } else {
        let p = PathBuf::from(trimmed);
        if p.is_absolute() {
            p
        } else if let Some(base) = cwd {
            Path::new(base).join(p)
        } else {
            p
        }
    };
    if !is_supported_extension(&path) {
        return None;
    }
    if !path.is_file() {
        return None;
    }
    Some(path)
}

/// Extracts supported, existing file paths from CLI arguments (skipping argv[0] executable path).
pub fn extract_openable_paths(args: &[String], cwd: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    for raw in args.iter().skip(1) {
        if let Some(p) = resolve_candidate(raw, cwd) {
            let s = p.to_string_lossy().to_string();
            if !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}

/// Filters `file://` URLs received from macOS `RunEvent::Opened`.
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
pub fn extract_openable_urls(urls: &[tauri::Url]) -> Vec<String> {
    let mut out = Vec::new();
    for u in urls {
        if let Ok(p) = u.to_file_path() {
            if is_supported_extension(&p) && p.is_file() {
                let s = p.to_string_lossy().to_string();
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
    }
    out
}

/// Stores paths into [`PendingOpenFiles`] and notifies the main window (creating/focusing it if needed).
pub fn enqueue_and_notify(app: &AppHandle, paths: Vec<String>, show_window: bool) {
    if paths.is_empty() {
        return;
    }
    if let Some(state) = app.try_state::<PendingOpenFiles>() {
        if let Ok(mut queue) = state.0.lock() {
            for p in &paths {
                if !queue.contains(p) {
                    queue.push(p.clone());
                }
            }
        }
    }
    if show_window {
        crate::services::tray::show_main(app);
    }
    let _ = app.emit(OPEN_EXTERNAL_FILES_EVENT, paths);
}

/// Drains and returns any OS-opened file paths queued before or since the frontend last polled.
#[tauri::command]
pub async fn take_pending_open_files(state: tauri::State<'_, PendingOpenFiles>) -> Result<Vec<String>, String> {
    Ok(match state.0.lock() {
        Ok(mut queue) => std::mem::take(&mut *queue),
        Err(_) => Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_all_supported_categories() {
        for name in [
            "clip.mp4",
            "recording.MKV",
            "project.briefvideo",
            "track.mp3",
            "photo.heic",
            "paper.pdf",
            "slides.pptx",
            "notes.docx",
            "readme.md",
            "log.txt",
        ] {
            assert!(is_supported_extension(Path::new(name)), "should accept {name}");
        }
        for bad in ["app.exe", "archive.zip", "script.sh", "noext"] {
            assert!(!is_supported_extension(Path::new(bad)), "should reject {bad}");
        }
    }

    #[test]
    fn extracts_existing_supported_files_and_skips_flags() {
        let dir = std::env::temp_dir().join(format!("briefcast_open_files_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let mp4 = dir.join("demo.mp4");
        let pdf = dir.join("doc.pdf");
        let ignored = dir.join("ignore.zip");
        std::fs::write(&mp4, b"ok").unwrap();
        std::fs::write(&pdf, b"ok").unwrap();
        std::fs::write(&ignored, b"ok").unwrap();

        let args = vec![
            "Briefcast.exe".to_string(),
            "--tray".to_string(),
            mp4.to_string_lossy().to_string(),
            ignored.to_string_lossy().to_string(),
            "doc.pdf".to_string(),
            "missing.mp4".to_string(),
        ];
        let found = extract_openable_paths(&args, Some(&dir.to_string_lossy()));
        assert_eq!(found.len(), 2);
        assert!(found[0].ends_with("demo.mp4"));
        assert!(found[1].ends_with("doc.pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
