// Background removal for video-track layers (a webcam picture-in-picture over slides, without a
// green screen).
//
// A person is cut out of their video with Robust Video Matting (RVM, MobileNetV3 - Lin et al. 2021):
// a recurrent network that carries what it saw in earlier frames forward, so hair and edges stay
// steady instead of flickering frame to frame the way per-image segmentation does. It runs on ONNX
// Runtime - through DirectML on Windows (any DirectX 12 GPU; ONNX Runtime falls back to the CPU on
// its own), on the CPU on macOS (Apple Silicon) and Linux.
//
// The result is a derived video: the person's colours (RVM's de-spilled foreground) with an alpha
// channel, as VP9 in WebM - a format the webview plays with its transparency, and ffmpeg decodes
// with it (libvpx-vp9). Preview and export both use that one file, so they show the same cut-out by
// construction. It's made once per source file and kept with the other derived media.
//
// Nothing is bundled: the engine (ONNX Runtime, 17-25 MB, from Microsoft's official PyPI wheel) and
// the model (15 MB, from the RVM authors' release) download on first use into
// <app local data>/background-removal, each pinned by size and SHA-256 (asset_download.rs).
use serde::Serialize;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, Window};

#[cfg(windows)]
use crate::commands::recording::hide_console_window;
use crate::services::asset_download::{download_asset, is_valid_install, sha256_of, DownloadAsset};
use crate::services::utility::{get_ffmpeg_path, get_ffprobe_path};

// ---- The engine -----------------------------------------------------------------------------------

// ONNX Runtime 1.24.4, as Microsoft publishes it for Python - the native libraries inside are plain
// C-API libraries, usable from here. Only those are kept. Which wheel depends on the system:
//   Windows x86-64 - the DirectML build (three DLLs);
//   Linux x86-64   - the CPU build (glibc 2.28 or newer);
//   macOS arm64    - the CPU build, Apple Silicon on macOS 14 or newer. This version has no
//                    Intel Mac build, so the features on this engine aren't offered there.
// Anywhere else the engine is unsupported (ENGINE_SUPPORTED) and these are empty.
#[cfg(all(windows, target_arch = "x86_64"))]
const WHEEL_ASSET: DownloadAsset = DownloadAsset {
    file_name: "onnxruntime_directml-1.24.4.whl",
    url: "https://files.pythonhosted.org/packages/88/ea/33814eb0ec96775eda4c1d30b0d86e91d7d2cd0d84c66d3915aef0e06fa3/onnxruntime_directml-1.24.4-cp312-cp312-win_amd64.whl",
    sha256: "f2ecb68b7b7b259d2ef3112ae760149f9b5a1e7c0fbb73d539da6250a648a614",
    size: 25_111_930,
};
#[cfg(all(windows, target_arch = "x86_64"))]
const DLLS: &[(&str, u64, &str)] = &[
    ("onnxruntime.dll", 21_111_832, "302c69f9779d63ef4ab90316e59444c4acbaca7fe3455020d79d10bcfcb00715"),
    ("DirectML.dll", 18_527_776, "b73972115320e906a49602f2027a3266622881b0d325ba685e0f165a9482a8d7"),
    ("onnxruntime_providers_shared.dll", 21_576, "f6bbae3af4c0673b0d1e6ca8db900dc85ad959a395b69d361038ec7995cc2652"),
];
// The one ONNX Runtime itself is loaded from (the others resolve beside it).
#[cfg(all(windows, target_arch = "x86_64"))]
const MAIN_LIB: &str = "onnxruntime.dll";

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const WHEEL_ASSET: DownloadAsset = DownloadAsset {
    file_name: "onnxruntime-1.24.4.whl",
    url: "https://files.pythonhosted.org/packages/6d/ab/5b68110e0460d73fad814d5bd11c7b1ddcce5c37b10177eb264d6a36e331/onnxruntime-1.24.4-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl",
    sha256: "0d640eb9f3782689b55cfa715094474cd5662f2f137be6a6f847a594b6e9705c",
    size: 17_244_912,
};
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const DLLS: &[(&str, u64, &str)] = &[
    ("libonnxruntime.so.1.24.4", 22_159_232, "2d518e11c7767f9fdc4413bdbeb45acf30db504ff76a82fc19d9238a3f9f6c24"),
    ("libonnxruntime_providers_shared.so", 14_632, "086ec1d5388f64153d9c63470d126693db9a182c8ce236d3a1119068471b8a0d"),
];
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
const MAIN_LIB: &str = "libonnxruntime.so.1.24.4";

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const WHEEL_ASSET: DownloadAsset = DownloadAsset {
    file_name: "onnxruntime-1.24.4.whl",
    url: "https://files.pythonhosted.org/packages/d7/38/31db1b232b4ba960065a90c1506ad7a56995cd8482033184e97fadca17cc/onnxruntime-1.24.4-cp312-cp312-macosx_14_0_arm64.whl",
    sha256: "cad1c2b3f455c55678ab2a8caa51fb420c25e6e3cf10f4c23653cdabedc8de78",
    size: 17_341_875,
};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const DLLS: &[(&str, u64, &str)] = &[("libonnxruntime.1.24.4.dylib", 27_708_456, "f958c8c8f50a787f64cd13aa5f07710b97075d9869c6983dc0001d2452100eaa")];
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const MAIN_LIB: &str = "libonnxruntime.1.24.4.dylib";

#[cfg(not(any(all(windows, target_arch = "x86_64"), all(target_os = "linux", target_arch = "x86_64"), all(target_os = "macos", target_arch = "aarch64"))))]
const WHEEL_ASSET: DownloadAsset = DownloadAsset { file_name: "", url: "", sha256: "", size: 0 };
#[cfg(not(any(all(windows, target_arch = "x86_64"), all(target_os = "linux", target_arch = "x86_64"), all(target_os = "macos", target_arch = "aarch64"))))]
const DLLS: &[(&str, u64, &str)] = &[];
#[cfg(not(any(all(windows, target_arch = "x86_64"), all(target_os = "linux", target_arch = "x86_64"), all(target_os = "macos", target_arch = "aarch64"))))]
const MAIN_LIB: &str = "";

// Whether this system has an engine at all - what "unsupported" in the features' status means. Shared
// with face matching and the AI voice, which run on the same engine.
pub(crate) const ENGINE_SUPPORTED: bool = cfg!(any(all(windows, target_arch = "x86_64"), all(target_os = "linux", target_arch = "x86_64"), all(target_os = "macos", target_arch = "aarch64")));
// RVM MobileNetV3, fp32 (PeterL1n/RobustVideoMatting, release v1.0.0).
const MODEL_ASSET: DownloadAsset = DownloadAsset {
    file_name: "rvm_mobilenetv3_fp32.onnx",
    url: "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx",
    sha256: "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828",
    size: 14_975_696,
};
// Bumped when the cut-out's recipe changes, so files made the old way are made again.
const CUTOUT_VERSION: &str = "rvm-mnv3-v1";

pub(crate) fn engine_dir(app_handle: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_handle.path().app_local_data_dir().map_err(|e| format!("No app data folder: {}", e))?.join("background-removal"))
}

fn dll_ok(dir: &Path, (name, size, sha): &(&str, u64, &str)) -> bool {
    let path = dir.join(name);
    std::fs::metadata(&path).map(|m| m.len() == *size).unwrap_or(false) && sha256_of(&path).map(|h| h == *sha).unwrap_or(false)
}

pub(crate) fn model_path(dir: &Path) -> PathBuf {
    dir.join(MODEL_ASSET.file_name)
}

pub(crate) fn engine_ready(dir: &Path) -> bool {
    DLLS.iter().all(|d| dll_ok(dir, d)) && is_valid_install(&dir.join(MODEL_ASSET.file_name), &MODEL_ASSET)
}

// Fast presence check (file sizes only) for status queries and startup checks: full SHA-256
// verification runs once on download/install (ensure_engine_dlls / download_background_removal),
// so hashing ~55 MB on every modal open or app launch only wastes disk I/O and CPU.
pub(crate) fn engine_present(dir: &Path) -> bool {
    engine_dlls_present(dir)
        && std::fs::metadata(dir.join(MODEL_ASSET.file_name))
            .map(|m| m.len() == MODEL_ASSET.size)
            .unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundRemovalStatus {
    // "ready", "needs-download" (about `download_mb`), or "unsupported" on this platform.
    state: &'static str,
    download_mb: u64,
}

#[tauri::command]
pub async fn background_removal_status(app_handle: AppHandle) -> Result<BackgroundRemovalStatus, String> {
    if !ENGINE_SUPPORTED {
        return Ok(BackgroundRemovalStatus { state: "unsupported", download_mb: 0 });
    }
    let dir = engine_dir(&app_handle)?;
    let ready = tauri::async_runtime::spawn_blocking(move || engine_present(&dir)).await.map_err(|e| e.to_string())?;
    Ok(BackgroundRemovalStatus {
        state: if ready { "ready" } else { "needs-download" },
        download_mb: (WHEEL_ASSET.size + MODEL_ASSET.size) / 1_000_000,
    })
}

static DOWNLOAD_CANCELLED: AtomicBool = AtomicBool::new(false);
const DOWNLOAD_CANCELLED_ERR: &str = "BACKGROUND_REMOVAL_DOWNLOAD_CANCELLED";

#[derive(Clone, Serialize)]
struct EngineDownloadProgress {
    downloaded: u64,
    total: u64,
}

// Fetches (or repairs) the engine and model. Emits "background-removal-download" {downloaded, total}.
#[tauri::command]
pub async fn download_background_removal(app_handle: AppHandle, window: Window) -> Result<(), String> {
    if !ENGINE_SUPPORTED {
        return Err("Background removal isn't available on this system: it needs Windows, Linux on x86-64, or a Mac with Apple Silicon.".into());
    }
    let dir = engine_dir(&app_handle)?;
    DOWNLOAD_CANCELLED.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create the engine folder: {}", e))?;
        let total = WHEEL_ASSET.size + MODEL_ASSET.size;
        let emit = |downloaded: u64| {
            let _ = window.emit("background-removal-download", EngineDownloadProgress { downloaded, total });
        };
        ensure_engine_dlls(&dir, &DOWNLOAD_CANCELLED, DOWNLOAD_CANCELLED_ERR, &emit)?;
        emit(WHEEL_ASSET.size);
        let model = dir.join(MODEL_ASSET.file_name);
        if !is_valid_install(&model, &MODEL_ASSET) {
            download_asset(&MODEL_ASSET, &model, &DOWNLOAD_CANCELLED, DOWNLOAD_CANCELLED_ERR, &|n| emit(WHEEL_ASSET.size + n))?;
        }
        emit(total);
        if engine_ready(&dir) { Ok(()) } else { Err("The background-removal engine didn't verify after downloading.".into()) }
    })
    .await
    .map_err(|e| format!("Download task failed: {}", e))?
}

// The engine's DLLs, downloaded and unpacked unless they're already in place and verified - shared
// with face matching (face_find.rs), which runs its models on the same engine.
pub(crate) const ENGINE_DOWNLOAD_SIZE: u64 = WHEEL_ASSET.size;
pub(crate) fn engine_dlls_ready(dir: &Path) -> bool {
    DLLS.iter().all(|d| dll_ok(dir, d))
}
// In place at their pinned sizes - what a later run checks, once ensure_engine_dlls has verified them
// by hash on the way in (hashing the ~40 MB again on every use costs seconds in a debug build).
pub(crate) fn engine_dlls_present(dir: &Path) -> bool {
    DLLS.iter().all(|(name, size, _)| std::fs::metadata(dir.join(name)).map(|m| m.len() == *size).unwrap_or(false))
}
pub(crate) fn ensure_engine_dlls(dir: &Path, cancel: &AtomicBool, cancelled_err: &str, emit: &dyn Fn(u64)) -> Result<(), String> {
    if engine_dlls_ready(dir) {
        return Ok(());
    }
    let wheel = dir.join(WHEEL_ASSET.file_name);
    if !is_valid_install(&wheel, &WHEEL_ASSET) {
        download_asset(&WHEEL_ASSET, &wheel, cancel, cancelled_err, emit)?;
    }
    extract_dlls(&wheel, dir)?;
    let _ = std::fs::remove_file(&wheel);
    Ok(())
}

#[tauri::command(async)]
pub fn cancel_background_removal_download() {
    DOWNLOAD_CANCELLED.store(true, Ordering::SeqCst);
}

// The engine's libraries out of the wheel (a zip), each checked against its pin before it's put in
// place.
fn extract_dlls(wheel: &Path, dir: &Path) -> Result<(), String> {
    let staging = dir.join("extract");
    let _ = std::fs::remove_dir_all(&staging);
    let unpacked = staging.join("onnxruntime").join("capi");
    std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
    let unpack = || -> Result<(), String> {
        let mut archive = zip::ZipArchive::new(std::fs::File::open(wheel).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        for (name, _, _) in DLLS {
            let mut entry = archive.by_name(&format!("onnxruntime/capi/{name}")).map_err(|e| format!("{name}: {e}"))?;
            let mut file = std::fs::File::create(unpacked.join(name)).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut file).map_err(|e| e.to_string())?;
        }
        Ok(())
    };
    if let Err(e) = unpack() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!("Failed to unpack the engine: {e}"));
    }
    for dll in DLLS {
        if !dll_ok(&unpacked, dll) {
            let _ = std::fs::remove_dir_all(&staging);
            return Err(format!("{} from the engine download didn't verify.", dll.0));
        }
        std::fs::rename(unpacked.join(dll.0), dir.join(dll.0)).or_else(|_| std::fs::copy(unpacked.join(dll.0), dir.join(dll.0)).map(|_| ())).map_err(|e| e.to_string())?;
    }
    let _ = std::fs::remove_dir_all(&staging);
    Ok(())
}

// ONNX Runtime, loaded once per process. On Windows onnxruntime.dll is loaded first by this code with
// its own folder on the search path, so DirectML.dll and the providers library resolve from beside
// it (not System32's older DirectML); ort's own load of the same path then reuses that module.
// Elsewhere ort loads the library by its path and the providers library is found beside it.
static ORT_ENV: OnceLock<Result<ort::environment::Environment, String>> = OnceLock::new();

pub(crate) fn ort_environment(dir: &Path) -> Result<&'static ort::environment::Environment, String> {
    ORT_ENV
        .get_or_init(|| {
            let dll = dir.join(MAIN_LIB);
            #[cfg(windows)]
            unsafe {
                use windows::core::HSTRING;
                use windows::Win32::Foundation::HANDLE;
                use windows::Win32::System::LibraryLoader::{LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH};
                LoadLibraryExW(&HSTRING::from(dll.as_os_str()), HANDLE::default(), LOAD_WITH_ALTERED_SEARCH_PATH).map_err(|e| format!("Couldn't load ONNX Runtime: {}", e))?;
            }
            ort::init_from(&dll).map_err(|e| e.to_string())?.with_name("briefcast").build().map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| e.clone())
}

// Where there is a GPU path, takes it: DirectML on Windows (ONNX Runtime uses the CPU on its own when
// there is no DirectX 12 GPU). Elsewhere the engine is the CPU build already.
#[cfg(windows)]
pub(crate) fn with_gpu(builder: ort::session::builder::SessionBuilder) -> ort::Result<ort::session::builder::SessionBuilder> {
    builder.with_execution_providers([ort::ep::DirectML::default().build()]).map_err(|e| e.into())
}
#[cfg(not(windows))]
pub(crate) fn with_gpu(builder: ort::session::builder::SessionBuilder) -> ort::Result<ort::session::builder::SessionBuilder> {
    Ok(builder)
}

// ---- Cutting a person out -----------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq)]
struct SourceVideo {
    width: u32,
    height: u32,
    // Frames per second (the stream's average rate) and length in seconds.
    fps: f64,
    duration: f64,
    // How the webview decodes its colours (browser_color_for).
    matrix: &'static str,
    range: &'static str,
}

fn probe_source(ffprobe: &Path, source: &str) -> Result<SourceVideo, String> {
    let mut cmd = Command::new(ffprobe);
    #[cfg(windows)]
    hide_console_window(&mut cmd);
    let out = cmd
        .args(["-v", "quiet", "-select_streams", "v:0", "-show_entries", "stream=width,height,avg_frame_rate,r_frame_rate,color_space,color_range:format=duration", "-of", "json", source])
        .output()
        .map_err(|e| format!("Couldn't read the video: {}", e))?;
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|_| "Couldn't read the video's details".to_string())?;
    let s = &v["streams"][0];
    let rate = |key: &str| -> Option<f64> {
        let (n, d) = s[key].as_str()?.split_once('/')?;
        let (n, d) = (n.parse::<f64>().ok()?, d.parse::<f64>().ok()?);
        (d > 0.0 && n > 0.0).then_some(n / d)
    };
    let fps = rate("avg_frame_rate").or_else(|| rate("r_frame_rate")).filter(|f| (1.0..=240.0).contains(f)).unwrap_or(30.0);
    let (width, height) = (s["width"].as_u64().unwrap_or(0) as u32, s["height"].as_u64().unwrap_or(0) as u32);
    if width == 0 || height == 0 {
        return Err("That file has no picture to cut out.".into());
    }
    let duration = v["format"]["duration"].as_str().and_then(|d| d.parse::<f64>().ok()).unwrap_or(0.0);
    let (matrix, range) = crate::commands::conversion::browser_color_for(s["color_space"].as_str().unwrap_or(""), s["color_range"].as_str().unwrap_or(""), height as i64);
    Ok(SourceVideo { width, height, fps, duration, matrix, range })
}

// The size the cut-out is made at: the source's, at most 1280x720 (a picture-in-picture is rarely
// shown bigger), even on both sides; and RVM's downsample ratio for it - the network sees the frame
// at about 384 px on its long side and refines the matte back up to full size (the authors suggest
// 256-512; past ~400 it costs far more time than it adds edge detail).
fn work_size(width: u32, height: u32) -> (u32, u32, f32) {
    let scale = (1280.0 / width as f64).min(720.0 / height as f64).min(1.0);
    let even = |v: f64| ((v / 2.0).round() as u32 * 2).max(2);
    let (w, h) = (even(width as f64 * scale), even(height as f64 * scale));
    let ratio = (384.0 / w.max(h) as f32).min(1.0);
    (w, h, ratio)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CutoutProgress {
    job_id: String,
    // 0..1 of the frames done.
    progress: f64,
}

fn running_jobs() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

const CANCELLED_ERR: &str = "BACKGROUND_REMOVAL_CANCELLED";

// Part of the source frame to cut out alone (fractions of its width/height) - a webcam bubble baked
// into a screen recording.
#[derive(Debug, Clone, Copy, serde::Deserialize, PartialEq)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Region {
    fn clamped(self) -> Option<Region> {
        if ![self.x, self.y, self.width, self.height].iter().all(|v| v.is_finite()) {
            return None;
        }
        let width = self.width.clamp(0.02, 1.0);
        let height = self.height.clamp(0.02, 1.0);
        let r = Region { x: self.x.clamp(0.0, 1.0 - width), y: self.y.clamp(0.0, 1.0 - height), width, height };
        (r.width < 0.999 || r.height < 0.999).then_some(r)
    }
}

// Makes (or finds already made) the cut-out of `source_path` - or of just `region` of it: a VP9+alpha
// WebM the same length and frame timing as the source. Emits "background-removal-progress"
// {jobId, progress}.
#[tauri::command]
pub async fn remove_video_background(app_handle: AppHandle, window: Window, source_path: String, job_id: String, region: Option<Region>) -> Result<String, String> {
    let dir = engine_dir(&app_handle)?;
    let region = region.and_then(Region::clamped);
    let key = match region {
        Some(r) => format!("{CUTOUT_VERSION}|{:.4},{:.4},{:.4},{:.4}", r.x, r.y, r.width, r.height),
        None => CUTOUT_VERSION.to_string(),
    };
    let out = crate::commands::conversion::derived_media_path(&source_path, "cutout", &key, "webm")?;
    if out.exists() {
        return Ok(out.to_string_lossy().to_string());
    }
    let (ffmpeg, ffprobe) = (get_ffmpeg_path(&app_handle)?, get_ffprobe_path(&app_handle)?);
    let cancel = Arc::new(AtomicBool::new(false));
    running_jobs().lock().unwrap_or_else(|e| e.into_inner()).insert(job_id.clone(), cancel.clone());
    let id = job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if !engine_ready(&dir) {
            return Err("ENGINE_MISSING".to_string());
        }
        let env = ort_environment(&dir)?;
        let part = out.with_extension("part.webm");
        let progress = |p: f64| {
            let _ = window.emit("background-removal-progress", CutoutProgress { job_id: id.clone(), progress: p });
        };
        match cut_out(env, &dir.join(MODEL_ASSET.file_name), &ffmpeg, &ffprobe, &source_path, region, &part, &cancel, &progress) {
            Ok(()) => {
                std::fs::rename(&part, &out).map_err(|e| format!("Couldn't save the cut-out: {}", e))?;
                Ok(out.to_string_lossy().to_string())
            }
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                if e != CANCELLED_ERR {
                    log::warn!("Background removal of {} failed: {}", source_path, e);
                }
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| format!("Background removal stopped unexpectedly: {}", e))?;
    running_jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&job_id);
    result
}

#[tauri::command(async)]
pub fn cancel_background_removal(job_id: String) {
    if let Some(flag) = running_jobs().lock().unwrap_or_else(|e| e.into_inner()).get(&job_id) {
        flag.store(true, Ordering::SeqCst);
    }
}

static IMAGE_CUTOUT_CANCEL: AtomicBool = AtomicBool::new(false);

#[tauri::command(async)]
pub fn cancel_image_background_removal() {
    IMAGE_CUTOUT_CANCEL.store(true, Ordering::SeqCst);
}

// Cuts the person(s) out of a still image (given as a filesystem path or a data URL: "data:image/...;base64,...").
// Returns a PNG data URL: "data:image/png;base64,...".
#[tauri::command]
pub async fn remove_image_background(app_handle: AppHandle, source: String) -> Result<String, String> {
    if !ENGINE_SUPPORTED {
        return Err("Background removal isn't available on this system: it needs Windows, Linux on x86-64, or a Mac with Apple Silicon.".into());
    }
    let dir = engine_dir(&app_handle)?;
    IMAGE_CUTOUT_CANCEL.store(false, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        if !engine_ready(&dir) {
            return Err("ENGINE_MISSING".to_string());
        }
        let env = ort_environment(&dir)?;
        let model = dir.join(MODEL_ASSET.file_name);
        cut_out_image(env, &model, &source, &IMAGE_CUTOUT_CANCEL)
    })
    .await
    .map_err(|e| format!("Background removal stopped unexpectedly: {}", e))?
}

/// Runs Robust Video Matting on a single RGB image/tile for `warmup_passes + 1` recurrent steps
/// so RVM's ConvGRU temporal state converges cleanly on still photography.
fn run_rvm_still(
    session: &mut ort::session::Session,
    rgb: &[u8],
    wu: usize,
    hu: usize,
    backbone_target: f32,
    warmup_passes: usize,
    cancel: &AtomicBool,
) -> Result<Vec<f32>, String> {
    use ort::value::Tensor;

    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED_ERR.into());
    }

    let plane = wu * hu;
    let ratio = (backbone_target / (wu.max(hu) as f32)).clamp(0.15, 1.0);
    let mut chw = vec![0f32; plane * 3];
    pixel_convert::rgb_to_planar(rgb, &mut chw);

    let src_tensor = Tensor::from_array(([1usize, 3, hu, wu], chw)).map_err(|e| e.to_string())?;
    let ratio_tensor = Tensor::from_array(([1usize], vec![ratio])).map_err(|e| e.to_string())?;
    let zero = || Tensor::from_array(([1usize, 1, 1, 1], vec![0f32])).map(|t| t.into_dyn());
    let mut rec: Vec<ort::value::DynValue> = (0..4).map(|_| zero()).collect::<Result<_, _>>().map_err(|e| e.to_string())?;

    for _ in 0..warmup_passes {
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED_ERR.into());
        }
        let [r1, r2, r3, r4]: [ort::value::DynValue; 4] = std::mem::take(&mut rec).try_into().map_err(|_| "recurrent state".to_string())?;
        let mut out = session
            .run(ort::inputs!["src" => src_tensor.view(), "r1i" => r1, "r2i" => r2, "r3i" => r3, "r4i" => r4, "downsample_ratio" => ratio_tensor.view()])
            .map_err(|e| format!("Background removal inference failed: {e}"))?;
        for name in ["r1o", "r2o", "r3o", "r4o"] {
            rec.push(out.remove(name).ok_or("recurrent state missing")?);
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED_ERR.into());
    }

    let [r1, r2, r3, r4]: [ort::value::DynValue; 4] = std::mem::take(&mut rec).try_into().map_err(|_| "recurrent state".to_string())?;
    let out_final = session
        .run(ort::inputs!["src" => src_tensor.view(), "r1i" => r1, "r2i" => r2, "r3i" => r3, "r4i" => r4, "downsample_ratio" => ratio_tensor.view()])
        .map_err(|e| format!("Background removal inference failed: {e}"))?;

    let (_, pha) = out_final["pha"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    Ok(pha[..plane].to_vec())
}

/// Computes overlapping tile spans `(start, len)` along one axis (all even lengths) so every
/// subject across wide group shots or tall full-body portraits sits centered in at least one tile.
fn compute_tile_spans(total: usize, fracs: &[(f32, f32)]) -> Vec<(usize, usize)> {
    fracs
        .iter()
        .filter_map(|&(f0, f1)| {
            let start = (((total as f32 * f0).round() as usize) & !1).min(total.saturating_sub(2));
            let end = (((total as f32 * f1).round() as usize) & !1).clamp(start + 2, total);
            let len = (end - start) & !1;
            (len >= 16).then_some((start, len))
        })
        .collect()
}

/// Smooth raised-cosine weight for stitching overlapping tiles without visible seams.
#[inline]
fn tile_feather_weight(pos: usize, len: usize, feather: usize, at_img_start: bool, at_img_end: bool) -> f32 {
    let mut w = 1.0f32;
    if !at_img_start && pos < feather {
        let t = (pos as f32 + 0.5) / feather as f32;
        w = w.min(0.5 - 0.5 * (std::f32::consts::PI * t).cos());
    }
    let from_end = len.saturating_sub(1).saturating_sub(pos);
    if !at_img_end && from_end < feather {
        let t = (from_end as f32 + 0.5) / feather as f32;
        w = w.min(0.5 - 0.5 * (std::f32::consts::PI * t).cos());
    }
    w.max(1e-4)
}

fn cut_out_image(env: &ort::environment::Environment, model: &Path, source: &str, cancel: &AtomicBool) -> Result<String, String> {
    use ort::session::Session;

    let dyn_img = if let Some(payload) = source.strip_prefix("data:") {
        let comma = payload.find(',').ok_or("Invalid data URL")?;
        let base64_data = &payload[comma + 1..];
        let bytes = BASE64.decode(base64_data).map_err(|e| format!("Base64 decode failed: {e}"))?;
        image::load_from_memory(&bytes).map_err(|e| format!("Could not load image: {e}"))?
    } else {
        image::open(source).map_err(|e| format!("Could not open image file: {e}"))?
    };

    let orig_rgb_img = dyn_img.to_rgb8();
    let orig_w = orig_rgb_img.width();
    let orig_h = orig_rgb_img.height();
    if orig_w == 0 || orig_h == 0 {
        return Err("Image has no pixels to cut out.".into());
    }

    // Working resolution for multi-pass inference (up to 1536px long side), later edge-guided
    // upscaled back onto the full original RGB photo for native sharpness.
    let max_dim = 1536.0;
    let scale = (max_dim / (orig_w.max(orig_h) as f64)).min(1.0);
    let even = |v: f64| ((v / 2.0).round() as u32 * 2).max(2);
    let (w, h) = (even(orig_w as f64 * scale), even(orig_h as f64 * scale));
    let (wu, hu) = (w as usize, h as usize);
    let plane = wu * hu;

    let work_rgb_img = if w == orig_w && h == orig_h {
        orig_rgb_img.clone()
    } else {
        image::imageops::resize(&orig_rgb_img, w, h, image::imageops::FilterType::Triangle)
    };
    let work_rgb = work_rgb_img.as_raw();

    let threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4) / 2).clamp(1, 4);
    let mut session = Session::builder(env)
        .and_then(with_gpu)
        .and_then(|b| b.with_intra_threads(threads).map_err(|e| e.into()))
        .and_then(|mut b| b.commit_from_file(model))
        .map_err(|e| format!("The background-removal model didn't load: {e}"))?;

    // 1. Global high-res pass (512px backbone + 2 recurrent warmups) with horizontal-flip TTA on
    //    local-contrast / glare-normalized inference copy.
    let enhanced_global = pixel_convert::enhance_rgb_for_matting(work_rgb, wu, hu);
    let alpha_orig = run_rvm_still(&mut session, &enhanced_global, wu, hu, 512.0, 2, cancel)?;

    let flipped_rgb = pixel_convert::flip_rgb_horizontal(&enhanced_global, wu, hu);
    let alpha_flip_raw = run_rvm_still(&mut session, &flipped_rgb, wu, hu, 512.0, 2, cancel)?;
    let alpha_flip = pixel_convert::flip_alpha_horizontal(&alpha_flip_raw, wu, hu);

    let mut alpha_global = vec![0.0f32; plane];
    pixel_convert::fuse_global_tta(&alpha_orig, &alpha_flip, &mut alpha_global);

    // 2. Adaptive overlapping portrait tiles for wide group photos (w/h >= 1.12) or tall full-body
    //    shots (w/h <= 0.72). Each tile runs its own glare/contrast normalization so backlit or
    //    small edge-of-frame people get full portrait-scale attention from RVM.
    let aspect = wu as f32 / hu as f32;
    let alpha_fused = if aspect >= 1.12 && wu >= 160 {
        let fracs: &[(f32, f32)] = if aspect >= 1.95 {
            &[(0.0, 0.38), (0.20, 0.58), (0.42, 0.80), (0.62, 1.0)]
        } else {
            &[(0.0, 0.48), (0.26, 0.74), (0.52, 1.0)]
        };
        let spans = compute_tile_spans(wu, fracs);
        let mut tiled_sum = vec![0.0f32; plane];
        let mut tiled_w = vec![0.0f32; plane];

        for &(x0, tw) in &spans {
            let tile_raw = pixel_convert::crop_rgb(work_rgb, wu, hu, x0, 0, tw, hu);
            let tile_enh = pixel_convert::enhance_rgb_for_matting(&tile_raw, tw, hu);
            let tile_alpha = run_rvm_still(&mut session, &tile_enh, tw, hu, 512.0, 2, cancel)?;

            let feather = (tw / 5).max(8);
            let at_left = x0 == 0;
            let at_right = x0 + tw >= wu - 1;
            let col_weights: Vec<f32> = (0..tw)
                .map(|tx| tile_feather_weight(tx, tw, feather, at_left, at_right))
                .collect();

            for y in 0..hu {
                let dst_row = y * wu + x0;
                let src_row = y * tw;
                for tx in 0..tw {
                    let wt = col_weights[tx];
                    tiled_sum[dst_row + tx] += tile_alpha[src_row + tx] * wt;
                    tiled_w[dst_row + tx] += wt;
                }
            }
        }
        let mut alpha_tiled = vec![0.0f32; plane];
        for i in 0..plane {
            alpha_tiled[i] = if tiled_w[i] > 1e-5 { tiled_sum[i] / tiled_w[i] } else { alpha_global[i] };
        }
        let mut fused = vec![0.0f32; plane];
        pixel_convert::fuse_global_and_tiled_alpha(&alpha_global, &alpha_tiled, &mut fused);
        fused
    } else if aspect <= 0.72 && hu >= 160 {
        let spans = compute_tile_spans(hu, &[(0.0, 0.64), (0.36, 1.0)]);
        let mut tiled_sum = vec![0.0f32; plane];
        let mut tiled_w = vec![0.0f32; plane];

        for &(y0, th) in &spans {
            let tile_raw = pixel_convert::crop_rgb(work_rgb, wu, hu, 0, y0, wu, th);
            let tile_enh = pixel_convert::enhance_rgb_for_matting(&tile_raw, wu, th);
            let tile_alpha = run_rvm_still(&mut session, &tile_enh, wu, th, 512.0, 2, cancel)?;

            let feather = (th / 5).max(8);
            let at_top = y0 == 0;
            let at_bot = y0 + th >= hu - 1;
            for ty in 0..th {
                let wt = tile_feather_weight(ty, th, feather, at_top, at_bot);
                let dst_row = (y0 + ty) * wu;
                let src_row = ty * wu;
                for x in 0..wu {
                    tiled_sum[dst_row + x] += tile_alpha[src_row + x] * wt;
                    tiled_w[dst_row + x] += wt;
                }
            }
        }
        let mut alpha_tiled = vec![0.0f32; plane];
        for i in 0..plane {
            alpha_tiled[i] = if tiled_w[i] > 1e-5 { tiled_sum[i] / tiled_w[i] } else { alpha_global[i] };
        }
        let mut fused = vec![0.0f32; plane];
        pixel_convert::fuse_global_and_tiled_alpha(&alpha_global, &alpha_tiled, &mut fused);
        fused
    } else {
        alpha_global
    };

    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED_ERR.into());
    }

    // 3. Upscale matte to full original resolution and apply hole repair, luminance-guided edge
    //    snapping, and edge foreground decontamination onto the untouched original RGB pixels.
    let (ow, oh) = (orig_w as usize, orig_h as usize);
    let full_alpha = if wu == ow && hu == oh {
        alpha_fused
    } else {
        let mut up = vec![0.0f32; ow * oh];
        pixel_convert::upscale_alpha_bilinear(&alpha_fused, wu, hu, &mut up, ow, oh);
        up
    };

    let mut rgba = vec![0u8; ow * oh * 4];
    pixel_convert::refine_and_composite_cutout(orig_rgb_img.as_raw(), &full_alpha, ow, oh, &mut rgba);

    let final_img = image::RgbaImage::from_raw(orig_w, orig_h, rgba).ok_or("Failed to construct image from raw buffer")?;
    let mut png_bytes = Vec::new();
    image::DynamicImage::ImageRgba8(final_img)
        .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)
        .map_err(|e| format!("Failed to encode cutout PNG: {e}"))?;

    Ok(format!("data:image/png;base64,{}", BASE64.encode(&png_bytes)))
}

// Kills both ffmpeg processes on the way out, however it ends.
struct Children(Vec<std::process::Child>);
impl Drop for Children {
    fn drop(&mut self) {
        for c in self.0.iter_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn cut_out(
    env: &ort::environment::Environment,
    model: &Path,
    ffmpeg: &Path,
    ffprobe: &Path,
    source: &str,
    region: Option<Region>,
    out: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(f64),
) -> Result<(), String> {
    use ort::session::Session;
    use ort::value::Tensor;

    let src = probe_source(ffprobe, source)?;
    let (rw, rh) = match region {
        Some(r) => (((src.width as f64 * r.width).round() as u32).max(2), ((src.height as f64 * r.height).round() as u32).max(2)),
        None => (src.width, src.height),
    };
    let (w, h, ratio) = work_size(rw, rh);
    let crop = region.map(|r| format!("crop=iw*{:.6}:ih*{:.6}:iw*{:.6}:ih*{:.6},", r.width, r.height, r.x, r.y)).unwrap_or_default();
    let (wu, hu) = (w as usize, h as usize);
    let fps = format!("{:.6}", src.fps);
    let total_frames = (src.duration * src.fps).round().max(1.0);

    // The GPU first where there is a path to one (with_gpu); the CPU otherwise. Half the cores at
    // most, so the editor stays responsive while it runs (all of them starved the webview for ~2 s
    // at a time).
    let threads = (std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4) / 2).clamp(1, 4);
    let mut session = Session::builder(env)
        .and_then(with_gpu)
        .and_then(|b| b.with_intra_threads(threads).map_err(|e| e.into()))
        .and_then(|mut b| b.commit_from_file(model))
        .map_err(|e| format!("The background-removal model didn't load: {}", e))?;

    // Decoder: constant frame rate from 0 (as the webview's media clock counts), RGB the way the
    // webview decodes it.
    let mut dec = Command::new(ffmpeg);
    #[cfg(windows)]
    hide_console_window(&mut dec);
    dec.args(["-v", "error", "-i", source, "-an", "-sn", "-vf"])
        .arg(format!(
            "setpts=PTS-STARTPTS,fps={fps},{crop}scale={w}:{h}:in_color_matrix={m}:in_range={r}:flags=bicubic,format=rgb24",
            m = src.matrix,
            r = src.range
        ))
        .args(["-f", "rawvideo", "pipe:1"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Encoder: VP9 with alpha, tagged BT.709 so the webview and ffmpeg read its colours alike.
    let mut enc = Command::new(ffmpeg);
    #[cfg(windows)]
    hide_console_window(&mut enc);
    enc.args(["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s"])
        .arg(format!("{w}x{h}"))
        .args(["-r", &fps, "-i", "pipe:0", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuva420p"])
        .args(["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-crf", "18", "-b:v", "0", "-deadline", "good", "-cpu-used", "4", "-row-mt", "1", "-auto-alt-ref", "0"])
        .args(["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-f", "webm"])
        .arg(out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut children = Children(Vec::new());
    children.0.push(dec.spawn().map_err(|e| format!("Couldn't start ffmpeg: {}", e))?);
    children.0.push(enc.spawn().map_err(|e| format!("Couldn't start ffmpeg: {}", e))?);
    let mut reader = children.0[0].stdout.take().ok_or("ffmpeg gave no output")?;
    let mut writer = children.0[1].stdin.take().ok_or("ffmpeg took no input")?;

    let plane = wu * hu;
    let mut rgb = vec![0u8; plane * 3];
    let mut chw = vec![0f32; plane * 3];
    let mut rgba = vec![0u8; plane * 4];
    // The recurrent state, carried frame to frame (RVM starts from 1x1x1x1 zeros).
    let zero = || Tensor::from_array(([1usize, 1, 1, 1], vec![0f32])).map(|t| t.into_dyn());
    let mut rec: Vec<ort::value::DynValue> = (0..4).map(|_| zero()).collect::<Result<_, _>>().map_err(|e| e.to_string())?;
    let ratio_tensor = Tensor::from_array(([1usize], vec![ratio])).map_err(|e| e.to_string())?;
    let mut done = 0f64;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED_ERR.into());
        }
        if !read_frame(&mut reader, &mut rgb)? {
            break;
        }
        pixel_convert::rgb_to_planar(&rgb, &mut chw);
        let frame = Tensor::from_array(([1usize, 3, hu, wu], chw.clone())).map_err(|e| e.to_string())?;
        let [r1, r2, r3, r4]: [ort::value::DynValue; 4] = std::mem::take(&mut rec).try_into().map_err(|_| "recurrent state".to_string())?;
        let mut outputs = session
            .run(ort::inputs!["src" => frame, "r1i" => r1, "r2i" => r2, "r3i" => r3, "r4i" => r4, "downsample_ratio" => ratio_tensor.view()])
            .map_err(|e| format!("Background removal failed on a frame: {}", e))?;
        {
            let (_, fgr) = outputs["fgr"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            let (_, pha) = outputs["pha"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            pixel_convert::planar_to_rgba(fgr, pha, &mut rgba);
        }
        for name in ["r1o", "r2o", "r3o", "r4o"] {
            rec.push(outputs.remove(name).ok_or("recurrent state missing")?);
        }
        drop(outputs);
        writer.write_all(&rgba).map_err(|e| format!("Couldn't write the cut-out: {}", e))?;
        done += 1.0;
        if done as u64 % 5 == 0 {
            progress((done / total_frames).min(0.99));
        }
    }
    drop(writer);
    let enc_child = children.0.remove(1);
    let enc_out = enc_child.wait_with_output().map_err(|e| e.to_string())?;
    if !enc_out.status.success() {
        return Err(format!("Couldn't encode the cut-out: {}", String::from_utf8_lossy(&enc_out.stderr).lines().last().unwrap_or("")));
    }
    // How the decoder ended: if it failed part way, the cut-out is shorter than the video and would drift
    // out of step with it - so that's an error, with ffmpeg's own words, not a quietly short file.
    let decoded = children.0.remove(0).wait_with_output().map_err(|e| e.to_string())?;
    if !decoded.status.success() {
        let why = String::from_utf8_lossy(&decoded.stderr);
        return Err(format!("The video couldn't be read to its end (after {done} frames): {}", why.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("ffmpeg stopped")));
    }
    if done < 1.0 {
        return Err("No frames could be read from the video.".into());
    }
    log::info!("Cut out {done} frames of {source}");
    progress(1.0);
    Ok(())
}

// Fills `buf` with the next frame; false at the end of the stream.
fn read_frame(reader: &mut impl Read, buf: &mut [u8]) -> Result<bool, String> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => return if filled == 0 { Ok(false) } else { Err("The video ended mid-frame.".into()) },
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(format!("Couldn't read the video: {}", e)),
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn works_at_up_to_720p_with_a_384px_view_for_the_network() {
        assert_eq!(work_size(1920, 1080), (1280, 720, 0.3));
        assert_eq!(work_size(640, 480), (640, 480, 0.6));
        assert_eq!(work_size(1080, 1920), (406, 720, 384.0 / 720.0));
        // Odd sizes come out even.
        assert_eq!(work_size(321, 241).0 % 2, 0);
    }

    // Not a unit test (it downloads ~32 MB): the whole engine on THIS system - the pinned wheel is fetched
    // and unpacked, ONNX Runtime loads, and a short video is cut out frame by frame through ffmpeg. Run with
    // `cargo test --lib the_engine_ -- --ignored --nocapture`; needs ffmpeg on the PATH (or $FFMPEG_DIR).
    // On a slow connection, put the wheel (as onnxruntime-1.24.4.whl) and the model in a folder and point
    // $BRIEFCAST_ENGINE_TEST_DIR at it: whatever verifies there isn't downloaded again.
    #[test]
    #[ignore]
    fn the_engine_downloads_loads_and_cuts_out_a_video_on_this_system() {
        assert!(ENGINE_SUPPORTED, "this system has no engine");
        let seeded = std::env::var_os("BRIEFCAST_ENGINE_TEST_DIR").map(PathBuf::from);
        let dir = seeded.clone().unwrap_or_else(|| std::env::temp_dir().join(format!("briefcast_engine_test_{}", std::process::id())));
        if seeded.is_none() {
            let _ = std::fs::remove_dir_all(&dir);
        }
        std::fs::create_dir_all(&dir).unwrap();
        let cancel = AtomicBool::new(false);
        let started = std::time::Instant::now();

        ensure_engine_dlls(&dir, &cancel, "cancelled", &|_| {}).expect("the engine downloads and unpacks");
        assert!(engine_dlls_ready(&dir), "every library verifies against its pin");
        let model = dir.join(MODEL_ASSET.file_name);
        if !is_valid_install(&model, &MODEL_ASSET) {
            download_asset(&MODEL_ASSET, &model, &cancel, "cancelled", &|_| {}).expect("the model downloads");
        }
        println!("engine and model ready in {:.1}s", started.elapsed().as_secs_f64());

        let env = ort_environment(&dir).expect("ONNX Runtime loads");
        let ffmpeg = std::env::var("FFMPEG_DIR")
            .map(|d| PathBuf::from(d).join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }))
            .unwrap_or_else(|_| crate::services::utility::find_on_path("ffmpeg").expect("ffmpeg on the PATH"));
        let ffprobe = ffmpeg.with_file_name(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" });
        let source = dir.join("source.mp4");
        let made = Command::new(&ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=15:d=2", "-pix_fmt", "yuv420p"])
            .arg(&source)
            .status()
            .unwrap();
        assert!(made.success());

        let out = dir.join("cutout.webm");
        let run = std::time::Instant::now();
        cut_out(env, &model, &ffmpeg, &ffprobe, source.to_str().unwrap(), None, &out, &cancel, &|_| {}).expect("the video is cut out");
        println!("cut out 30 frames in {:.1}s", run.elapsed().as_secs_f64());
        assert!(std::fs::metadata(&out).map(|m| m.len() > 1000).unwrap_or(false), "a WebM was written");
        // Thirty frames in, thirty out.
        let frames = Command::new(&ffprobe)
            .args(["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0"])
            .arg(&out)
            .output()
            .unwrap();
        let counted = String::from_utf8_lossy(&frames.stdout).trim().to_string();
        println!("the cut-out holds {counted} frames");
        assert_eq!(counted, "30");
        if seeded.is_none() {
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn regions_stay_inside_the_frame() {
        let r = Region { x: 0.9, y: -0.2, width: 0.3, height: 0.25 }.clamped().unwrap();
        assert!((r.x - 0.7).abs() < 1e-9 && r.y == 0.0 && r.width == 0.3);
        assert_eq!(Region { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }.clamped(), None);
        assert_eq!(Region { x: f64::NAN, y: 0.0, width: 0.5, height: 0.5 }.clamped(), None);
    }

    // Not a unit test: runs the real engine ($BGR_ENGINE_DIR: the three DLLs and the model) on a
    // synthetic clip with $FFMPEG_DIR's ffmpeg, and checks the cut-out has every frame and an alpha
    // channel.
    #[test]
    #[ignore]
    fn cuts_out_a_clip_frame_for_frame() {
        let (Ok(engine), Ok(ff)) = (std::env::var("BGR_ENGINE_DIR"), std::env::var("FFMPEG_DIR")) else { return };
        let engine = PathBuf::from(engine);
        let ffmpeg = PathBuf::from(&ff).join("ffmpeg.exe");
        let ffprobe = PathBuf::from(&ff).join("ffprobe.exe");
        let tmp = std::env::temp_dir().join(format!("briefcast_bgr_test_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("src.mp4");
        let st = Command::new(&ffmpeg)
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264"])
            .arg(&src)
            .status()
            .unwrap();
        assert!(st.success());
        let env = ort_environment(&engine).unwrap();
        let out = tmp.join("cut.webm");
        let cancel = AtomicBool::new(false);
        let last = std::sync::Mutex::new(0.0);
        let t = std::time::Instant::now();
        cut_out(env, &engine.join(MODEL_ASSET.file_name), &ffmpeg, &ffprobe, &src.to_string_lossy(), None, &out, &cancel, &|p| *last.lock().unwrap() = p).unwrap();
        eprintln!("50 frames at 640x360 in {:?}", t.elapsed());
        assert_eq!(*last.lock().unwrap(), 1.0);
        // Decoded with libvpx (which keeps the alpha plane): all 50 frames, yuva420p.
        let probe = Command::new(&ffmpeg)
            .args(["-v", "error", "-c:v", "libvpx-vp9", "-i"])
            .arg(&out)
            .args(["-f", "framemd5", "-pix_fmt", "yuva420p", "-"])
            .output()
            .unwrap();
        let frames = String::from_utf8_lossy(&probe.stdout).lines().filter(|l| !l.starts_with('#')).count();
        assert_eq!(frames, 50);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
