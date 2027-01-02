// pdf_annotations.rs
use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
};
use tauri::command;

// Sidecar lives next to the source PDF as "<name>.pdf.annotations.json". Appends to the
// OsString rather than using PathBuf::with_extension, which would replace ".pdf" instead of
// appending after it.
fn sidecar_path_for(pdf_path: &Path) -> PathBuf {
    let mut name = pdf_path.as_os_str().to_os_string();
    name.push(OsString::from(".annotations.json"));
    PathBuf::from(name)
}

#[command(async)]
pub fn save_pdf_annotations(pdf_path: String, json: String) -> Result<(), String> {
    let _serial = crate::services::responsiveness::serial();
    let pdf = PathBuf::from(&pdf_path);
    if !pdf.exists() {
        return Err(format!("PDF does not exist: {}", pdf_path));
    }

    let sidecar = sidecar_path_for(&pdf);
    let tmp_file_name = format!("{}.tmp", sidecar.file_name().unwrap().to_string_lossy());
    let tmp = sidecar.with_file_name(tmp_file_name);

    // Write-then-rename so a crash mid-write can't leave a truncated/corrupt sidecar behind.
    fs::write(&tmp, json.as_bytes()).map_err(|e| format!("Failed to write annotations: {}", e))?;
    crate::services::sidecars::commit_sidecar(&tmp, &sidecar).map_err(|e| format!("Failed to save annotations: {}", e))?;

    Ok(())
}

#[command(async)]
pub fn load_pdf_annotations(pdf_path: String) -> Result<Option<String>, String> {
    let _serial = crate::services::responsiveness::serial();
    let sidecar = sidecar_path_for(&PathBuf::from(&pdf_path));
    if !sidecar.exists() {
        return Ok(None);
    }
    fs::read_to_string(&sidecar)
        .map(Some)
        .map_err(|e| format!("Failed to read annotations: {}", e))
}

// Writes a fully flattened PDF (annotations baked into the page bitmaps by the frontend, via
// pdf-lib) to "<name> (annotated).pdf" next to the source PDF - same naming convention
// export_trimmed_video uses for its own sibling output file. Unlike the sidecar JSON, this is a
// real, standalone PDF: readable in any viewer, not just this app.
#[command(async)]
pub fn save_exported_pdf(pdf_path: String, bytes: Vec<u8>) -> Result<String, String> {
    let _serial = crate::services::responsiveness::serial();
    let pdf = PathBuf::from(&pdf_path);
    if !pdf.exists() {
        return Err(format!("PDF does not exist: {}", pdf_path));
    }

    let stem = pdf
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let parent = pdf.parent().map(PathBuf::from).unwrap_or_default();
    let output = parent.join(format!("{} (annotated).pdf", stem));

    let tmp_file_name = format!("{}.tmp", output.file_name().unwrap().to_string_lossy());
    let tmp = output.with_file_name(tmp_file_name);

    fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write exported PDF: {}", e))?;
    fs::rename(&tmp, &output).map_err(|e| format!("Failed to save exported PDF: {}", e))?;

    Ok(output.to_string_lossy().to_string())
}

fn percent_decode_header(raw: &str) -> Result<String, String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(a), Some(b)) = (h1, h2) {
                out.push(((a << 4) | b) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).map_err(|e| format!("Invalid UTF-8 in header: {}", e))
}

fn sanitize_pdf_filename(raw: &str) -> String {
    let trimmed = raw.trim();
    let cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect();
    let collapsed = cleaned.trim().trim_matches('.');
    let base = if collapsed.is_empty() {
        "Merged PDF"
    } else {
        collapsed
    };
    if base.to_ascii_lowercase().ends_with(".pdf") {
        base.to_string()
    } else {
        format!("{}.pdf", base)
    }
}

fn unique_pdf_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = candidate
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Merged PDF".to_string());
    for n in 2..=999 {
        let next = dir.join(format!("{} ({}).pdf", stem, n));
        if !next.exists() {
            return next;
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    dir.join(format!("{} ({}).pdf", stem, ts))
}

/// Saves a merged PDF sent as a raw binary IPC body (`Uint8Array`) so even 100 MB+ academic
/// textbooks write atomically in milliseconds without JSON number-array overhead.
///
/// Accepts either:
/// - `x-output-path`: percent-encoded exact destination path (from Save As dialog), OR
/// - `x-target-dir` + `x-file-name`: percent-encoded folder & filename (auto-deduplicated).
#[command]
pub async fn save_merged_pdf_raw(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let read_header = |name: &str| -> Result<Option<String>, String> {
        match request.headers().get(name).and_then(|v| v.to_str().ok()) {
            Some(v) if !v.trim().is_empty() => percent_decode_header(v.trim()).map(Some),
            _ => Ok(None),
        }
    };

    let explicit_output = read_header("x-output-path")?;
    let target_dir = read_header("x-target-dir")?;
    let file_name = read_header("x-file-name")?;

    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Merged PDF arrived as JSON rather than raw bytes.".to_string());
        }
    };
    if bytes.is_empty() {
        return Err("Merged PDF is empty.".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let output = if let Some(explicit) = explicit_output {
            let p = PathBuf::from(explicit);
            if p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false)
            {
                p
            } else {
                p.with_extension("pdf")
            }
        } else {
            let dir = target_dir
                .map(PathBuf::from)
                .ok_or_else(|| "Missing target directory for merged PDF.".to_string())?;
            fs::create_dir_all(&dir)
                .map_err(|e| format!("Failed to prepare target folder: {}", e))?;
            let safe_name = sanitize_pdf_filename(file_name.as_deref().unwrap_or("Merged PDF.pdf"));
            unique_pdf_path(&dir, &safe_name)
        };

        if let Some(parent) = output.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to prepare output folder: {}", e))?;
            }
        }

        let tmp_name = format!(
            ".{}.{}.tmp",
            output
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "merged.pdf".to_string()),
            std::process::id()
        );
        let tmp = output.with_file_name(tmp_name);
        fs::write(&tmp, &bytes).map_err(|e| format!("Failed to write merged PDF: {}", e))?;
        if let Err(rename_err) = fs::rename(&tmp, &output) {
            // On Windows, fs::rename fails if target exists (e.g. explicit Save As overwrite).
            let _ = fs::remove_file(&output);
            if let Err(retry_err) = fs::rename(&tmp, &output) {
                let _ = fs::remove_file(&tmp);
                return Err(format!(
                    "Failed to save merged PDF: {} ({})",
                    retry_err, rename_err
                ));
            }
        }
        Ok(output.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Failed to save merged PDF: {}", e))?
}
