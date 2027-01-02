// services/file_watcher.rs
//
// Watches the Briefcast root directory (recursively) for filesystem changes made from outside the
// app — a file dropped in from Explorer/Finder, another app saving straight into the folder, etc. —
// and emits "refresh-file-list" so the sidebar and Home screen pick the change up live instead of
// waiting for an app restart or manual refresh click.
//
// Debounced (see DEBOUNCE_MS) since a single file write/move typically fires several raw notify
// events in quick succession, and copying in a whole batch of files should still trigger one
// sidebar refresh rather than dozens.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use tauri::{AppHandle, Emitter, Manager};

const DEBOUNCE_MS: u64 = 350;

// Held for the app's lifetime via .manage() (see lib.rs) purely so the watcher — and the
// background thread notify/the debouncer spawn internally — isn't dropped (and thus silently
// stopped) the moment start_watching returns. Replaced wholesale by start_watching whenever the
// watched root itself changes (see set_briefcast_dir/reset_briefcast_dir), which drops — and so
// stops — whatever watcher was previously running before the new one takes over.
#[derive(Default)]
pub struct FileWatcherState(pub Mutex<Option<Debouncer<RecommendedWatcher>>>);

const INTERNAL_TOP_DIRS: &[&str] = &["Boards", "Whiteboards", "Mindmaps", "Docs", "Projects"];

fn is_internal_file(root: &Path, path: &Path) -> bool {
    let lossy = path.to_string_lossy();
    let lower = lossy.to_ascii_lowercase();
    if lower.ends_with(".progress.log")
        || lower.ends_with(".tmp")
        || lower.ends_with(".crdownload")
        || lower.ends_with(".part")
        || lower.ends_with(".partial")
        || lower.ends_with(".edits.json")
    {
        return true;
    }

    // Only inspect components RELATIVE to the Briefcast root! Checking the full absolute path
    // previously broke Linux completely (where the root lives under `~/.local/share/Briefcast`,
    // whose `.local` ancestor starts with `.`) and broke custom folders nested inside a parent
    // named `Docs` or `Projects`.
    let rel = match path.strip_prefix(root) {
        Ok(r) => r,
        Err(_) => {
            // Best-effort canonical strip (handles Windows `\\?\` prefix or symlinks).
            if let (Ok(canon_root), Ok(canon_path)) = (root.canonicalize(), path.canonicalize()) {
                if let Ok(r) = canon_path.strip_prefix(&canon_root) {
                    return is_internal_relative(r);
                }
            }
            // If `path` is the root directory itself (e.g. Windows firing a directory-level touch),
            // treat it as a real change so the library rescans.
            if path == root {
                return false;
            }
            return false;
        }
    };

    is_internal_relative(rel)
}

fn is_internal_relative(rel: &Path) -> bool {
    let mut comps = rel.components();
    let Some(first) = comps.next() else {
        // Directory-level event on the root itself -> allow refresh.
        return false;
    };
    let first_name = first.as_os_str().to_string_lossy();
    if first_name.starts_with('.') || INTERNAL_TOP_DIRS.contains(&first_name.as_ref()) {
        return true;
    }
    for c in comps {
        if c.as_os_str().to_string_lossy().starts_with('.') {
            return true;
        }
    }
    false
}

// Starts (or restarts) watching `dir` for this app session. Failures are only logged, never
// surfaced to the user — real-time refresh is layered with the frontend's window-focus resync and
// manual refresh button, so the app never fails over watcher issues.
pub fn start_watching(app_handle: &AppHandle, dir: &Path) {
    let emit_handle = app_handle.clone();
    let watch_root: PathBuf = dir.to_path_buf();
    let result = new_debouncer(
        Duration::from_millis(DEBOUNCE_MS),
        move |res: DebounceEventResult| match res {
            // Exclude internal project storage, temporary files, and progress logs from triggering
            // sidebar rescans — only real user library changes should cause a refresh.
            Ok(events) if events.iter().any(|e| !is_internal_file(&watch_root, &e.path)) => {
                if let Err(e) = emit_handle.emit("refresh-file-list", ()) {
                    log::warn!("Failed to emit refresh-file-list from file watcher: {}", e);
                }
            }
            Ok(_) => {}
            Err(e) => log::warn!("File watcher error: {:?}", e),
        },
    )
    .and_then(|mut debouncer| {
        debouncer.watcher().watch(dir, RecursiveMode::Recursive)?;
        Ok(debouncer)
    });

    let state = app_handle.state::<FileWatcherState>();
    match result {
        Ok(debouncer) => *state.0.lock().unwrap() = Some(debouncer),
        Err(e) => {
            log::warn!("Failed to start file watcher on {}: {:?}", dir.display(), e);
            *state.0.lock().unwrap() = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_user_files_even_under_dot_ancestors_like_linux_local_share() {
        let root = Path::new("/home/alice/.local/share/Briefcast");
        assert!(!is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/demo.mp4")));
        assert!(!is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/Client/slide.pptx")));
        assert!(!is_internal_file(root, root));
    }

    #[test]
    fn filters_internal_briefcast_storage_and_temp_files() {
        let root = Path::new("/home/alice/.local/share/Briefcast");
        assert!(is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/.trash/a.mp4")));
        assert!(is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/Boards/b1/data.json")));
        assert!(is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/Docs/d1/doc.json")));
        assert!(is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/clip.mp4.edits.json")));
        assert!(is_internal_file(root, Path::new("/home/alice/.local/share/Briefcast/downloading.crdownload")));
    }
}
