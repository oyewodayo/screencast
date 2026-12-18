// services/whiteboards.rs
//
// Persistence for the "Whiteboard" feature (src/components/whiteboard/*) - a diagramming surface
// (shapes + connectors), distinct from the "Board" feature (services/boards.rs), which is an
// image-collage/moodboard tool. Each whiteboard is its own project folder under
// briefcast_dir()/Whiteboards/<id>/:
//   whiteboard.json - the frontend's WhiteboardDocument (src/utils/whiteboardTypes.ts), stored as
//                      an opaque string here (this file only ever peeks at a few top-level fields
//                      via serde_json::Value for list_whiteboards - the document shape is
//                      FE-owned, same philosophy as boards.rs treating BoardDocument as opaque)
//   assets/<id>.ext - copies of every image placed on the whiteboard (see
//                      import_whiteboard_image/save_whiteboard_image) so the whiteboard keeps
//                      working even if the original source file is later moved, renamed, or deleted
//                      elsewhere in the user's library - identical convention to boards.rs
//   thumbnail.png   - small preview PNG for the whiteboard-picker grid (see save_whiteboard_thumbnail)
//
// The assets/ folder needs no lifecycle code of its own: duplicate_whiteboard already copies whole
// subdirectories (see copy_dir_recursive) and delete_whiteboard already removes the project folder
// wholesale, so assets follow their whiteboard automatically in both cases.
//
// Write-then-rename on every save, same crash-safety convention as boards.rs/image_annotations.rs.
use super::utility::briefcast_dir;
use std::{fs, path::PathBuf};
use tauri::command;

// Also used by utility.rs's scan_directory to exclude this folder from the normal file list, same
// reasoning as boards.rs's BOARDS_DIR_NAME - whiteboard project files must never show up as loose
// entries in the sidebar's file list.
pub const WHITEBOARDS_DIR_NAME: &str = "Whiteboards";

fn whiteboards_root() -> Result<PathBuf, String> {
    let root = briefcast_dir()?.join(WHITEBOARDS_DIR_NAME);
    fs::create_dir_all(&root).map_err(|e| format!("Failed to create Whiteboards folder: {}", e))?;
    Ok(root)
}

// Whiteboard ids are frontend-generated UUIDs (crypto.randomUUID(), same convention as boards.rs),
// but every command below is directly reachable, so this boundary is enforced here regardless of
// caller - rejects anything that could escape whiteboards_root() via a path separator or a
// "." / ".." segment.
pub(crate) fn whiteboard_dir(id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.contains(['/', '\\']) || id == "." || id == ".." {
        return Err("Invalid whiteboard id".to_string());
    }
    Ok(whiteboards_root()?.join(id))
}

#[derive(Debug, serde::Serialize)]
pub struct WhiteboardSummary {
    id: String,
    name: String,
    created_at: String,
    updated_at: String,
    thumbnail_path: Option<String>,
}

fn read_summary(dir: &PathBuf, id: &str) -> Option<WhiteboardSummary> {
    let json = fs::read_to_string(dir.join("whiteboard.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&json).ok()?;
    let name = value.get("name")?.as_str()?.to_string();
    let created_at = value.get("createdAt")?.as_str()?.to_string();
    let updated_at = value.get("updatedAt")?.as_str()?.to_string();
    let thumbnail = dir.join("thumbnail.png");
    let thumbnail_path = thumbnail
        .is_file()
        .then(|| thumbnail.to_string_lossy().to_string());
    Some(WhiteboardSummary {
        id: id.to_string(),
        name,
        created_at,
        updated_at,
        thumbnail_path,
    })
}

#[command(async)]
pub fn list_whiteboards() -> Result<Vec<WhiteboardSummary>, String> {
    let _serial = crate::services::responsiveness::serial();
    let root = whiteboards_root()?;
    let mut summaries: Vec<WhiteboardSummary> = Vec::new();

    let entries =
        fs::read_dir(&root).map_err(|e| format!("Failed to read Whiteboards folder: {}", e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(id) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if id.starts_with('.') {
            continue;
        }
        // A whiteboard folder that fails to parse (e.g. mid-write, or corrupted) is skipped rather
        // than failing the whole list - one bad whiteboard shouldn't hide every other one.
        if let Some(summary) = read_summary(&path, id) {
            summaries.push(summary);
        }
    }

    summaries.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(summaries)
}

#[command(async)]
pub fn create_whiteboard(id: String, name: String, json: String) -> Result<WhiteboardSummary, String> {
    let _serial = crate::services::responsiveness::serial();
    let dir = whiteboard_dir(&id)?;
    if dir.exists() {
        return Err("A whiteboard with that id already exists".to_string());
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create whiteboard folder: {}", e))?;
    save_whiteboard(id.clone(), json)?;
    read_summary(&dir, &id)
        .ok_or_else(|| "Failed to read back newly created whiteboard".to_string())
        .map(|mut s| {
            s.name = name;
            s
        })
}

// Recursive plain-file copy (whiteboard.json, thumbnail.png) - std::fs has no built-in directory
// copy, so this is the manual equivalent of `cp -r`. Used only by duplicate_whiteboard below.
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Failed to create folder: {}", e))?;
    for entry in fs::read_dir(src).map_err(|e| format!("Failed to read folder: {}", e))? {
        let entry = entry.map_err(|e| format!("Failed to read folder entry: {}", e))?;
        let file_type = entry
            .file_type()
            .map_err(|e| format!("Failed to read entry type: {}", e))?;
        let dest_path = dst.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&entry.path(), &dest_path)?;
        } else {
            fs::copy(entry.path(), &dest_path)
                .map_err(|e| format!("Failed to copy file: {}", e))?;
        }
    }
    Ok(())
}

// Copies an existing whiteboard's whole project folder (whiteboard.json, thumbnail.png) verbatim
// into a new id - deliberately does NOT touch whiteboard.json's id/name/timestamps fields itself,
// same "frontend owns the document shape" division of labor as boards.rs's duplicate_board:
// the frontend calls load_whiteboard/save_whiteboard right after this to patch those fields in.
// `new_id` is frontend-generated (crypto.randomUUID()), same convention create_whiteboard's `id` uses.
#[command(async)]
pub fn duplicate_whiteboard(source_id: String, new_id: String) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let source_dir = whiteboard_dir(&source_id)?;
    if !source_dir.is_dir() {
        return Err("Source whiteboard does not exist".to_string());
    }
    let dest_dir = whiteboard_dir(&new_id)?;
    if dest_dir.exists() {
        return Err("A whiteboard with that id already exists".to_string());
    }
    copy_dir_recursive(&source_dir, &dest_dir)
}

#[command(async)]
pub fn save_whiteboard(id: String, json: String) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let dir = whiteboard_dir(&id)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create whiteboard folder: {}", e))?;

    let target = dir.join("whiteboard.json");
    let tmp = dir.join("whiteboard.json.tmp");
    fs::write(&tmp, json.as_bytes()).map_err(|e| format!("Failed to write whiteboard: {}", e))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Failed to save whiteboard: {}", e))?;
    Ok(())
}

#[command(async)]
pub fn load_whiteboard(id: String) -> Result<String, String> {
    let _serial = crate::services::responsiveness::serial();
    let target = whiteboard_dir(&id)?.join("whiteboard.json");
    fs::read_to_string(&target).map_err(|e| format!("Failed to load whiteboard: {}", e))
}

// Soft-deletes a whiteboard by moving its folder into Whiteboards/.trash/<id>-<ts>/ instead of
// permanently removing it, so accidental deletes can be recovered from disk.
#[command(async)]
pub fn delete_whiteboard(id: String) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let dir = whiteboard_dir(&id)?;
    if !dir.exists() {
        return Ok(());
    }
    let trash_root = whiteboards_root()?.join(".trash");
    fs::create_dir_all(&trash_root)
        .map_err(|e| format!("Failed to create Whiteboards trash folder: {}", e))?;
    let stamp = chrono::Utc::now().format("%Y%m%d%H%M%S");
    let dest = trash_root.join(format!("{}-{}", id, stamp));
    if fs::rename(&dir, &dest).is_err() {
        // Fallback across volumes/locks: copy into trash then remove original.
        copy_dir_recursive(&dir, &dest)?;
        fs::remove_dir_all(&dir).map_err(|e| format!("Failed to delete whiteboard: {}", e))?;
    }
    Ok(())
}

// Copies legacy Mindmap image assets (Briefcast/Mindmaps/<mindmap_id>/assets/*) into the
// migrated Whiteboard's assets/ folder so migrated image nodes survive lossless migration.
#[command(async)]
pub fn copy_mindmap_assets_to_whiteboard(
    mindmap_id: String,
    whiteboard_id: String,
) -> Result<usize, String> {
    let _serial = crate::services::responsiveness::serial();
    if mindmap_id.is_empty() || mindmap_id.contains(['/', '\\']) || mindmap_id == "." || mindmap_id == ".." {
        return Err("Invalid mindmap id".to_string());
    }
    let src_assets = briefcast_dir()?
        .join(super::mindmaps::MINDMAPS_DIR_NAME)
        .join(&mindmap_id)
        .join("assets");
    if !src_assets.is_dir() {
        return Ok(0);
    }
    let dst_assets = whiteboard_assets_dir(&whiteboard_id)?;
    let mut copied = 0usize;
    for entry in fs::read_dir(&src_assets)
        .map_err(|e| format!("Failed to read legacy mindmap assets: {}", e))?
    {
        let entry = entry.map_err(|e| format!("Failed to read asset entry: {}", e))?;
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            let dest = dst_assets.join(entry.file_name());
            if !dest.exists() {
                fs::copy(entry.path(), &dest)
                    .map_err(|e| format!("Failed to copy legacy mindmap asset: {}", e))?;
                copied += 1;
            }
        }
    }
    Ok(copied)
}

// Image extensions accepted into a whiteboard's assets/ folder. Shared by both import paths below:
// save_whiteboard_image gets its "extension" from a clipboard MIME type rather than a real file
// name, so it can't be trusted verbatim, and import_whiteboard_image reads it off a user-picked
// path - neither is a reason to let an arbitrary extension be written into the project folder.
// Kept in step with docs.rs's save_doc_image ALLOWED list, plus the vector/modern formats a
// diagramming surface is more likely to be handed than a rich-text document is.
const ALLOWED_IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"];

fn whiteboard_assets_dir(whiteboard_id: &str) -> Result<PathBuf, String> {
    let assets_dir = whiteboard_dir(whiteboard_id)?.join("assets");
    fs::create_dir_all(&assets_dir)
        .map_err(|e| format!("Failed to create assets folder: {}", e))?;
    Ok(assets_dir)
}

// Copies an arbitrary source image (already chosen via the frontend's file dialog) into this
// whiteboard's own assets/ folder under a fresh name, so the whiteboard keeps working even if the
// original file later moves/is renamed/deleted. Always copies (never moves) - the source lives
// outside this whiteboard's folder and must be left untouched. asset_id comes from the frontend's
// own crypto.randomUUID(), same reasoning as boards.rs's import_board_image.
#[command(async)]
pub fn import_whiteboard_image(
    whiteboard_id: String,
    source_path: String,
    asset_id: String,
) -> Result<String, String> {
    let _serial = crate::services::responsiveness::serial();
    let source = PathBuf::from(&source_path);
    if !source.is_file() {
        return Err(format!("Image does not exist: {}", source_path));
    }
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Unsupported image type: \"{}\"", ext));
    }
    let assets_dir = whiteboard_assets_dir(&whiteboard_id)?;
    let asset_file_name = format!("{}.{}", asset_id, ext);
    fs::copy(&source, assets_dir.join(&asset_file_name))
        .map_err(|e| format!("Failed to copy image: {}", e))?;
    Ok(asset_file_name)
}

// In-memory counterpart to import_whiteboard_image - for a clipboard paste or a drag-and-drop,
// where the bytes exist only in the browser and there is no source path on disk to copy from.
// Returns the asset FILE NAME (not the full path) so both import paths hand the frontend the same
// thing to store in WhiteboardNode.assetFileName; the frontend resolves it to a real path itself
// (see whiteboardImageCache.ts's whiteboardAssetPath), exactly as it already does for boards.
#[command(async)]
pub fn save_whiteboard_image(
    whiteboard_id: String,
    asset_id: String,
    extension: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let _serial = crate::services::responsiveness::serial();
    let ext = extension.to_ascii_lowercase();
    if !ALLOWED_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Unsupported image extension: {}", ext));
    }
    let assets_dir = whiteboard_assets_dir(&whiteboard_id)?;
    let asset_file_name = format!("{}.{}", asset_id, ext);
    // Write-then-rename, same crash-safety convention as every other write in this file - a reader
    // can never observe a half-written asset under its final name.
    let target = assets_dir.join(&asset_file_name);
    let tmp = assets_dir.join(format!("{}.tmp", asset_file_name));
    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write image: {}", e))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Failed to save image: {}", e))?;
    Ok(asset_file_name)
}

/// Fast raw-binary counterpart to `save_whiteboard_image`: accepts raw image bytes directly as the
/// IPC body (skipping JSON number-array encoding/decoding) so importing image-heavy PowerPoint or
/// PDF slide decks writes assets in milliseconds and supports parallel writes.
#[command]
pub async fn save_whiteboard_image_raw(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let header_str = |name: &str| -> Result<String, String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("Missing required header: {}", name))
    };
    let whiteboard_id = header_str("x-whiteboard-id")?;
    let asset_id = header_str("x-asset-id")?;
    if asset_id.contains(['/', '\\']) || asset_id == "." || asset_id == ".." {
        return Err("Invalid asset id".to_string());
    }
    let ext = header_str("x-extension")?.to_ascii_lowercase();
    if !ALLOWED_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("Unsupported image extension: {}", ext));
    }
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Image arrived as JSON rather than raw bytes.".to_string());
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let assets_dir = whiteboard_assets_dir(&whiteboard_id)?;
        let asset_file_name = format!("{}.{}", asset_id, ext);
        let target = assets_dir.join(&asset_file_name);
        let tmp = assets_dir.join(format!("{}.tmp", asset_file_name));
        fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write image: {}", e))?;
        fs::rename(&tmp, &target).map_err(|e| format!("Failed to save image: {}", e))?;
        Ok(asset_file_name)
    })
    .await
    .map_err(|e| format!("Failed to save image: {}", e))?
}

#[command(async)]
pub fn save_whiteboard_thumbnail(whiteboard_id: String, bytes: Vec<u8>) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let dir = whiteboard_dir(&whiteboard_id)?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create whiteboard folder: {}", e))?;

    let target = dir.join("thumbnail.png");
    let tmp = dir.join("thumbnail.png.tmp");
    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write thumbnail: {}", e))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Failed to save thumbnail: {}", e))
}

// Writes a flattened export into a "Whiteboard" subfolder of the Briefcast root (not a
// source-file's sibling - a whiteboard has no single source file, and not the root itself - same
// "keep every export easy to find in one place" reasoning as boards.rs's export_board_png).
// Singular "Whiteboard", not "Whiteboards" (WHITEBOARDS_DIR_NAME) - the latter is this module's own
// internal project storage, excluded from the sidebar entirely; this is a normal, browsable
// library folder, just like any the user creates themselves. Timestamp-suffixed so repeat exports
// of the same whiteboard never collide.
// `extension` is what lets this serve both the PNG and PDF exports from one implementation.
// Whitelisted rather than trusted: a command is directly reachable, and this decides a filename on
// disk. Same shape as mindmaps.rs's own export_mindmap_file.
#[command(async)]
pub fn export_whiteboard_file(
    whiteboard_name: String,
    extension: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let _serial = crate::services::responsiveness::serial();
    const ALLOWED: [&str; 4] = ["png", "pdf", "svg", "pptx"];
    let ext = extension.to_ascii_lowercase();
    if !ALLOWED.contains(&ext.as_str()) {
        return Err(format!("Unsupported export type: {}", ext));
    }
    let root = briefcast_dir()?.join("Whiteboard");
    fs::create_dir_all(&root).map_err(|e| format!("Failed to create Whiteboard folder: {}", e))?;

    let safe_name: String = whiteboard_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == ' ' || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_name = if safe_name.trim().is_empty() {
        "Whiteboard".to_string()
    } else {
        safe_name
    };
    let stamp = chrono::Local::now().format("%Y-%m-%d %H-%M-%S");
    let output = root.join(format!("{} {}.{}", safe_name, stamp, ext));

    let tmp_file_name = format!("{}.tmp", output.file_name().unwrap().to_string_lossy());
    let tmp = output.with_file_name(tmp_file_name);
    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write export: {}", e))?;
    fs::rename(&tmp, &output).map_err(|e| format!("Failed to save export: {}", e))?;
    Ok(output.to_string_lossy().to_string())
}

// "Save As" counterpart to export_whiteboard_png above - writes to an EXACT destination path the
// frontend already resolved via its own native save-file dialog, rather than always landing in
// briefcast_dir()/Whiteboard/. Same write-then-rename crash-safety convention as every other save
// in this file.
#[command(async)]
pub fn export_whiteboard_to_path(dest_path: String, bytes: Vec<u8>) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let dest = PathBuf::from(&dest_path);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create destination folder: {}", e))?;
    }
    let file_name = dest
        .file_name()
        .ok_or("Invalid destination path")?
        .to_string_lossy();
    let tmp = dest.with_file_name(format!("{}.tmp", file_name));
    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write export: {}", e))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("Failed to save export: {}", e))?;
    Ok(())
}

/// Downloads a shared Google Slides deck directly as `.pptx` (editable) or `.pdf` (pixel-perfect)
/// via Google's built-in export endpoint and streams raw bytes back to the frontend without JSON
/// encoding overhead.
#[command]
pub async fn fetch_google_slides_export(
    presentation_id: String,
    format: String,
) -> Result<tauri::ipc::Response, String> {
    let trimmed_id = presentation_id.trim();
    if trimmed_id.len() < 10
        || trimmed_id.len() > 128
        || !trimmed_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Invalid Google Slides presentation ID.".to_string());
    }
    let fmt = format.to_ascii_lowercase();
    if fmt != "pptx" && fmt != "pdf" {
        return Err(format!("Unsupported Google Slides export format: {}", fmt));
    }

    let url = format!(
        "https://docs.google.com/presentation/d/{}/export/{}",
        trimmed_id, fmt
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .user_agent(concat!("Briefcast/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))?;

    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Could not reach Google Slides: {}", e))?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
        || content_type.contains("text/html")
    {
        return Err(
            "This Google Slides deck is private or requires sign-in. Set sharing to \"Anyone with the link can view\", or download it in Google Slides (File → Download → .pptx or .pdf) and import the file directly."
                .to_string(),
        );
    }
    if !status.is_success() {
        return Err(format!(
            "Google Slides returned HTTP {} — check that the link is valid and publicly accessible.",
            status.as_u16()
        ));
    }

    const MAX_SLIDES_BYTES: usize = 120 * 1024 * 1024;
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_SLIDES_BYTES {
            return Err("Presentation exceeds the 120 MB direct import limit.".to_string());
        }
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed while downloading Google Slides deck: {}", e))?;
    if bytes.len() > MAX_SLIDES_BYTES {
        return Err("Presentation exceeds the 120 MB direct import limit.".to_string());
    }

    let valid_magic = if fmt == "pptx" {
        bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04"
    } else {
        bytes.len() >= 4 && &bytes[0..4] == b"%PDF"
    };
    if !valid_magic {
        return Err(
            "Google Slides did not return a valid presentation file. Make sure sharing is set to \"Anyone with the link can view\", or download as .pptx / .pdf and import directly."
                .to_string(),
        );
    }

    Ok(tauri::ipc::Response::new(bytes.to_vec()))
}

fn find_soffice_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    let candidates: &[&str] = &[
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "soffice.exe",
    ];
    #[cfg(target_os = "macos")]
    let candidates: &[&str] = &[
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        "/opt/homebrew/bin/soffice",
        "/usr/local/bin/soffice",
        "soffice",
    ];
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let candidates: &[&str] = &["/usr/bin/soffice", "/usr/local/bin/soffice", "soffice"];

    for cand in candidates {
        let p = PathBuf::from(cand);
        if p.is_absolute() {
            if p.is_file() {
                return Some(p);
            }
        } else if let Some(found) = std::env::var_os("PATH")
            .into_iter()
            .flat_map(|paths| std::env::split_paths(&paths).collect::<Vec<_>>())
            .map(|dir| dir.join(cand))
            .find(|full| full.is_file())
        {
            return Some(found);
        }
    }
    None
}

/// Converts a legacy binary PowerPoint (`.ppt`) file into `.pptx` bytes so Whiteboard can import
/// its full editable slide content. If the file is already ZIP/OOXML (`.pptx` renamed to `.ppt`),
/// returns its bytes directly. Otherwise tries Microsoft PowerPoint COM (Windows) or LibreOffice
/// headless conversion.
#[command(async)]
pub fn convert_ppt_to_pptx(path: String) -> Result<tauri::ipc::Response, String> {
    let input = PathBuf::from(&path);
    if !input.is_file() {
        return Err("Presentation file does not exist".to_string());
    }
    let raw = fs::read(&input).map_err(|e| format!("Failed to read presentation: {}", e))?;
    if raw.len() >= 4 && &raw[0..4] == b"PK\x03\x04" {
        return Ok(tauri::ipc::Response::new(raw));
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_dir = std::env::temp_dir().join(format!("briefcast_ppt_{}_{}", std::process::id(), stamp));
    fs::create_dir_all(&tmp_dir).map_err(|e| format!("Failed to create temp folder: {}", e))?;
    let out_path = tmp_dir.join("converted.pptx");

    // 1. On Windows, try installed Microsoft PowerPoint via COM automation (hidden, read-only).
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let script = r#"
$ErrorActionPreference = 'Stop'
$src = $env:BC_PPT_SRC
$dst = $env:BC_PPT_DST
$app = $null
$pres = $null
try {
  $app = New-Object -ComObject PowerPoint.Application
  $pres = $app.Presentations.Open($src, [Microsoft.Office.Core.MsoTriState]::msoTrue, [Microsoft.Office.Core.MsoTriState]::msoFalse, [Microsoft.Office.Core.MsoTriState]::msoFalse)
  $pres.SaveAs($dst, 24)
} finally {
  if ($pres) { try { $pres.Close() } catch {} }
  if ($app) { try { $app.Quit() } catch {} }
}
"#;
        let abs_src = fs::canonicalize(&input).unwrap_or_else(|_| input.clone());
        // Strip Windows verbatim \\?\ prefix which PowerPoint COM rejects.
        let src_str = abs_src.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        let dst_str = out_path.to_string_lossy().to_string();
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
            .env("BC_PPT_SRC", &src_str)
            .env("BC_PPT_DST", &dst_str)
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        if status.is_ok() && out_path.is_file() {
            if let Ok(bytes) = fs::read(&out_path) {
                let _ = fs::remove_dir_all(&tmp_dir);
                if bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04" {
                    return Ok(tauri::ipc::Response::new(bytes));
                }
            }
        }
    }

    // 2. Try LibreOffice headless (`soffice --headless --convert-to pptx`).
    if let Some(soffice) = find_soffice_binary() {
        let copy_in = tmp_dir.join("source.ppt");
        let _ = fs::write(&copy_in, &raw);
        let mut cmd = std::process::Command::new(&soffice);
        cmd.args([
            "--headless",
            "--nologo",
            "--nodefault",
            "--nofirststartwizard",
            "--convert-to",
            "pptx",
            "--outdir",
        ])
        .arg(&tmp_dir)
        .arg(&copy_in);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let _ = cmd.output();
        let lo_out = tmp_dir.join("source.pptx");
        if lo_out.is_file() {
            if let Ok(bytes) = fs::read(&lo_out) {
                let _ = fs::remove_dir_all(&tmp_dir);
                if bytes.len() >= 4 && &bytes[0..4] == b"PK\x03\x04" {
                    return Ok(tauri::ipc::Response::new(bytes));
                }
            }
        }
    }

    let _ = fs::remove_dir_all(&tmp_dir);
    Err("Could not convert legacy .ppt automatically (neither PowerPoint nor LibreOffice was found).".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whiteboard_dir_rejects_traversal_and_empty_ids() {
        assert!(whiteboard_dir("").is_err());
        assert!(whiteboard_dir(".").is_err());
        assert!(whiteboard_dir("..").is_err());
        assert!(whiteboard_dir("../escape").is_err());
        assert!(whiteboard_dir("a/b").is_err());
        assert!(whiteboard_dir(r"a\b").is_err());
    }

    #[test]
    fn copy_dir_recursive_copies_nested_assets() {
        let base = std::env::temp_dir().join(format!("briefcast-wb-test-{}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(src.join("assets")).unwrap();
        fs::write(src.join("whiteboard.json"), b"{}").unwrap();
        fs::write(src.join("assets").join("pic.png"), b"PNG").unwrap();

        copy_dir_recursive(&src, &dst).unwrap();
        assert_eq!(fs::read(dst.join("whiteboard.json")).unwrap(), b"{}");
        assert_eq!(fs::read(dst.join("assets").join("pic.png")).unwrap(), b"PNG");

        let _ = fs::remove_dir_all(&base);
    }
}
