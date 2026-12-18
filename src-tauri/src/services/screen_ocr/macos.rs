// services/screen_ocr/macos.rs
//
// macOS backend for Copy Text:
//   - Screen region capture via CoreGraphics `CGWindowListCreateImage` (same proven FFI as
//     commands/screen_color.rs), with `/usr/sbin/screencapture -x -R` fallback for macOS 15+.
//   - Highest-accuracy offline OCR via Apple's native Vision framework (`VNRecognizeTextRequest`
//     at `.accurate` level with language correction + automatic language detection), invoked
//     through built-in `/usr/bin/osascript -l JavaScript` (JXA) so zero downloads, Xcode, or
//     fragile ObjC block FFI are required. Falls back to `tesseract` CLI if available.

use image::RgbaImage;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use crate::services::responsiveness::output_with_timeout;
use crate::services::utility::find_on_path;

use super::preprocess::{
    is_dark_background, prepare_enhanced_bw, prepare_primary, score_pass, OcrWord, PreparedImage,
};
use super::{OcrStatus, ScreenOcrRect};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

struct TempFile(PathBuf);
impl TempFile {
    fn new(prefix: &str, ext: &str) -> Self {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "briefcast_{}_{}_{}.{}",
            prefix,
            std::process::id(),
            n,
            ext
        ));
        Self(path)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn status() -> OcrStatus {
    if Path::new("/usr/bin/osascript").exists() {
        return OcrStatus {
            available: true,
            engine: "Apple Vision".into(),
            language: Some("auto".into()),
            hint: None,
        };
    }
    if find_on_path("tesseract").is_some() {
        return OcrStatus {
            available: true,
            engine: "Tesseract".into(),
            language: Some("eng".into()),
            hint: None,
        };
    }
    OcrStatus {
        available: false,
        engine: "Apple Vision".into(),
        language: None,
        hint: Some("Install Tesseract (`brew install tesseract`) or ensure macOS Vision is available.".into()),
    }
}

// ---- CoreGraphics screen capture -----------------------------------------------------------------

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

type CGImageRef = *mut c_void;
type CFDataRef = *mut c_void;
type CGDataProviderRef = *mut c_void;

const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1;
const K_CG_NULL_WINDOW_ID: u32 = 0;
const K_CG_WINDOW_IMAGE_BEST_RESOLUTION: u32 = 0;

#[link(name = "CoreGraphics", kind = "framework")]
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CGWindowListCreateImage(
        screen_bounds: CGRect,
        list_options: u32,
        window_id: u32,
        image_options: u32,
    ) -> CGImageRef;
    fn CGImageGetWidth(image: CGImageRef) -> usize;
    fn CGImageGetHeight(image: CGImageRef) -> usize;
    fn CGImageGetBytesPerRow(image: CGImageRef) -> usize;
    fn CGImageGetDataProvider(image: CGImageRef) -> CGDataProviderRef;
    fn CGDataProviderCopyData(provider: CGDataProviderRef) -> CFDataRef;
    fn CFDataGetBytePtr(data: CFDataRef) -> *const u8;
    fn CFDataGetLength(data: CFDataRef) -> isize;
    fn CFRelease(cf: *mut c_void);
}

fn capture_via_cg(x: f64, y: f64, w: f64, h: f64) -> Result<RgbaImage, String> {
    unsafe {
        let rect = CGRect {
            origin: CGPoint { x, y },
            size: CGSize { width: w.max(1.0), height: h.max(1.0) },
        };
        let img = CGWindowListCreateImage(
            rect,
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY,
            K_CG_NULL_WINDOW_ID,
            K_CG_WINDOW_IMAGE_BEST_RESOLUTION,
        );
        if img.is_null() {
            return Err("CoreGraphics screen capture returned null (check Screen Recording permission)".into());
        }

        let img_w = CGImageGetWidth(img);
        let img_h = CGImageGetHeight(img);
        let bytes_per_row = CGImageGetBytesPerRow(img);
        let provider = CGImageGetDataProvider(img);
        if provider.is_null() || img_w == 0 || img_h == 0 {
            CFRelease(img);
            return Err("CoreGraphics screen capture produced an empty image".into());
        }
        let data = CGDataProviderCopyData(provider);
        CFRelease(img);
        if data.is_null() {
            return Err("CoreGraphics screen capture returned no pixel data".into());
        }

        let ptr = CFDataGetBytePtr(data);
        let len = CFDataGetLength(data).max(0) as usize;
        let raw = std::slice::from_raw_parts(ptr, len);

        let mut rgba = vec![0u8; img_w * img_h * 4];
        for row in 0..img_h {
            let src_row = row * bytes_per_row;
            let dst_row = row * img_w * 4;
            for col in 0..img_w {
                let s = src_row + col * 4;
                let d = dst_row + col * 4;
                if s + 3 < len {
                    // CGWindowListCreateImage delivers BGRA (little-endian ARGB).
                    rgba[d] = raw[s + 2];
                    rgba[d + 1] = raw[s + 1];
                    rgba[d + 2] = raw[s];
                    rgba[d + 3] = 255;
                }
            }
        }
        CFRelease(data);
        RgbaImage::from_raw(img_w as u32, img_h as u32, rgba)
            .ok_or_else(|| "Failed to assemble macOS screen capture".into())
    }
}

fn capture_via_screencapture(x: f64, y: f64, w: f64, h: f64) -> Result<RgbaImage, String> {
    let tmp = TempFile::new("ocr_cap", "png");
    let region = format!(
        "{},{},{},{}",
        x.round() as i32,
        y.round() as i32,
        w.round().max(1.0) as i32,
        h.round().max(1.0) as i32
    );
    let mut cmd = Command::new("/usr/sbin/screencapture");
    cmd.args(["-x", "-R", &region]).arg(tmp.path());
    let out = output_with_timeout(cmd, Duration::from_secs(10))
        .map_err(|e| format!("Failed to run screencapture: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "Screen capture failed (grant Screen Recording permission in System Settings → Privacy & Security): {}",
            stderr.trim()
        ));
    }
    let dyn_img = image::open(tmp.path())
        .map_err(|e| format!("Failed to read captured screen region: {e}"))?;
    Ok(dyn_img.to_rgba8())
}

pub fn capture_overlay_region(
    window: &tauri::Window,
    rect: &ScreenOcrRect,
) -> Result<(RgbaImage, f32, f32), String> {
    let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
    let pos = window
        .outer_position()
        .map_err(|e| format!("Couldn't locate overlay window: {e}"))?;
    let screen_x = (pos.x as f64 / scale) + rect.x;
    let screen_y = (pos.y as f64 / scale) + rect.y;
    let img = capture_via_cg(screen_x, screen_y, rect.width, rect.height)
        .or_else(|_| capture_via_screencapture(screen_x, screen_y, rect.width, rect.height))?;
    let sx = (img.width() as f64 / rect.width.max(1.0)) as f32;
    let sy = (img.height() as f64 / rect.height.max(1.0)) as f32;
    Ok((img, sx.max(0.1), sy.max(0.1)))
}

// ---- Apple Vision OCR via JXA --------------------------------------------------------------------

const VISION_JXA_SCRIPT: &str = r#"
ObjC.import('Foundation');
ObjC.import('Vision');

function run(argv) {
    var filePath = argv[0];
    var url = $.NSURL.fileURLWithPath(filePath);
    var req = $.VNRecognizeTextRequest.alloc.init;
    if (req.respondsToSelector('setRevision:')) {
        try { req.revision = 3; } catch (_) {}
    }
    req.recognitionLevel = (typeof $.VNRequestTextRecognitionLevelAccurate === 'number')
        ? $.VNRequestTextRecognitionLevelAccurate : 0;
    req.usesLanguageCorrection = true;
    if (req.respondsToSelector('setAutomaticallyDetectsLanguage:')) {
        req.automaticallyDetectsLanguage = true;
    }
    var handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
    var err = Ref();
    var ok = handler.performRequestsError($.NSArray.arrayWithObject(req), err);
    if (!ok) {
        var msg = (err[0] && err[0].localizedDescription) ? ObjC.unwrap(err[0].localizedDescription) : 'Vision request failed';
        throw new Error(msg);
    }
    var results = req.results;
    var out = [];
    var count = results ? results.count : 0;
    for (var i = 0; i < count; i++) {
        var obs = results.objectAtIndex(i);
        var cands = obs.topCandidates(1);
        if (!cands || cands.count === 0) continue;
        var cand = cands.objectAtIndex(0);
        var str = ObjC.unwrap(cand.string) || '';
        var conf = Number(cand.confidence);
        var box = obs.boundingBox;
        var words = [];
        var re = /\S+/g;
        var m;
        while ((m = re.exec(str)) !== null) {
            var wBox = null;
            try {
                var rErr = Ref();
                var rObj = cand.boundingBoxForRangeError($.NSMakeRange(m.index, m[0].length), rErr);
                if (rObj) {
                    var rb = rObj.boundingBox;
                    wBox = [rb.origin.x, rb.origin.y, rb.size.width, rb.size.height];
                }
            } catch (_) {}
            words.push({ text: m[0], box: wBox });
        }
        out.push({
            text: str,
            confidence: conf,
            box: [box.origin.x, box.origin.y, box.size.width, box.size.height],
            words: words
        });
    }
    return JSON.stringify(out);
}
"#;

#[derive(serde::Deserialize)]
struct VisionWord {
    text: String,
    #[serde(rename = "box")]
    bbox: Option<[f64; 4]>,
}

#[derive(serde::Deserialize)]
struct VisionObs {
    text: String,
    confidence: f32,
    #[serde(rename = "box")]
    bbox: [f64; 4],
    words: Vec<VisionWord>,
}

fn run_vision(prep: &PreparedImage, orig_w: f32, orig_h: f32) -> Result<Vec<Vec<OcrWord>>, String> {
    let tmp = TempFile::new("ocr_vision", "png");
    prep.rgba
        .save(tmp.path())
        .map_err(|e| format!("Failed to stage image for Vision OCR: {e}"))?;

    let mut cmd = Command::new("/usr/bin/osascript");
    cmd.args(["-l", "JavaScript", "-e", VISION_JXA_SCRIPT])
        .arg(tmp.path());
    let output = output_with_timeout(cmd, Duration::from_secs(20))
        .map_err(|e| format!("Failed to run Apple Vision OCR: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Apple Vision OCR failed: {}", stderr.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let parsed: Vec<VisionObs> = serde_json::from_str(stdout.trim())
        .map_err(|e| format!("Couldn't parse Apple Vision OCR output: {e}"))?;

    let (pw, ph) = (prep.rgba.width() as f32, prep.rgba.height() as f32);
    let norm_to_orig = |b: [f64; 4]| -> (f32, f32, f32, f32) {
        // Vision coordinates are normalized 0..1 with origin at bottom-left.
        let px = b[0] as f32 * pw;
        let py = (1.0 - b[1] as f32 - b[3] as f32) * ph;
        let bw = b[2] as f32 * pw;
        let bh = b[3] as f32 * ph;
        prep.unmap_rect(px, py, bw, bh, orig_w, orig_h)
    };

    let mut lines = Vec::with_capacity(parsed.len());
    for obs in parsed {
        let (lx, ly, lw, lh) = norm_to_orig(obs.bbox);
        let mut line_words = Vec::new();
        if !obs.words.is_empty() {
            let total_chars: usize = obs.words.iter().map(|w| w.text.chars().count().max(1)).sum();
            let mut cursor_x = lx;
            for w in obs.words {
                let (wx, wy, ww, wh) = if let Some(wb) = w.bbox {
                    norm_to_orig(wb)
                } else {
                    let frac = w.text.chars().count().max(1) as f32 / total_chars.max(1) as f32;
                    let est_w = (lw * frac).max(1.0);
                    let res = (cursor_x, ly, est_w, lh);
                    cursor_x += est_w;
                    res
                };
                line_words.push(OcrWord {
                    text: w.text,
                    x: wx,
                    y: wy,
                    width: ww,
                    height: wh,
                    confidence: Some(obs.confidence),
                });
            }
        } else if !obs.text.trim().is_empty() {
            line_words.push(OcrWord {
                text: obs.text,
                x: lx,
                y: ly,
                width: lw,
                height: lh,
                confidence: Some(obs.confidence),
            });
        }
        if !line_words.is_empty() {
            lines.push(line_words);
        }
    }
    Ok(lines)
}

pub fn recognize_rgba(img: &RgbaImage) -> Result<(Vec<Vec<OcrWord>>, String), String> {
    let (orig_w, orig_h) = (img.width() as f32, img.height() as f32);
    let dark = is_dark_background(img);
    let primary = prepare_primary(img, None);

    match run_vision(&primary, orig_w, orig_h) {
        Ok(mut best) => {
            let mut best_score = score_pass(&best);
            // If a tiny/dark crop came back empty or sparse, retry on contrast-enhanced B/W.
            if best_score < 16.0 {
                let enhanced = prepare_enhanced_bw(&primary, dark);
                if let Ok(cand) = run_vision(&enhanced, orig_w, orig_h) {
                    if score_pass(&cand) > best_score * 1.05 {
                        best = cand;
                    }
                }
            }
            Ok((best, "Apple Vision (Accurate)".into()))
        }
        Err(vision_err) => {
            // Optional fallback to Tesseract if installed via Homebrew.
            if let Ok(res) = super::tesseract::recognize_rgba(img) {
                return Ok(res);
            }
            Err(vision_err)
        }
    }
}
