// utils/playableVideo.ts
//
// Transparent preview-conform layer for videos WebView2 can't decode natively.
// Two kinds of sources need a playable H.264/AAC MP4 preview copy:
//   1. Non-web containers (.avi, .wmv, .flv, .ts, .mts, .m2ts, .vob, .mpg, .mpeg) that <video>
//      always rejects outright;
//   2. Containers (.mkv, .mov, .mp4) carrying non-web codecs (HEVC/H.265, MPEG-4 ASP, MJPEG,
//      ProRes, WMV, etc.) where Chromium either errors or silently drops the picture (0x0 frame).
//
// Both get the exact same cure: Rust's `get_playable_preview` builds a cached H.264/AAC MP4 once
// on disk (keyed by path+mtime, atomic rename, in-flight deduplicated). Your original file is never
// touched, and final Export always reads the full-quality original master via FFmpeg.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getFileExtension } from "./fileCategory";
import { isImageClipPath, isVideoProjectPath } from "./videoEditTypes";

// Never attempt to FFmpeg-conform a JSON project container (.briefvideo) or static image file.
export const isNonVideoConformSource = (sourcePath: string): boolean =>
  !sourcePath || isVideoProjectPath(sourcePath) || isImageClipPath(sourcePath);

export interface ClipPreviewConformEventDetail {
  sourcePath: string;
  fileName: string;
  phase: "start" | "progress" | "done" | "error";
  progress?: number;
  error?: string;
}

export const CLIP_PREVIEW_CONFORM_EVENT = "briefcast:clip-preview-conform";

// Containers WebView2 never decodes reliably (including .mkv, whose Matroska demuxer often
// freezes video frames while audio plays) — fast-remuxed (`-c copy`) into a cached seekable MP4
// in ~2-5s while export always reads the untouched original master.
const ALWAYS_CONFORM_VIDEO_EXTS = new Set([
  "mkv",
  "avi",
  "wmv",
  "flv",
  "ts",
  "mts",
  "m2ts",
  "vob",
  "mpg",
  "mpeg",
  "m4v",
]);

// Codecs WebView2 reliably decodes natively across Windows/macOS/Linux without paid extensions.
const WEB_NATIVE_VIDEO_CODECS = new Set(["h264", "vp8", "vp9", "av1"]);
const WEB_NATIVE_AUDIO_CODECS = new Set(["aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le"]);

const normKey = (path: string): string => path.replace(/\\/g, "/").toLowerCase();
const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

// Metadata is in but there's no picture - the silent HEVC case above. (An audio-only file in a
// video container looks the same; converting it just fails and playback carries on as audio.)
export const isPictureless = (video: HTMLVideoElement): boolean =>
  video.readyState >= 1 && video.videoWidth === 0 && video.videoHeight === 0;

export const needsPlayablePreviewByExt = (sourcePath: string): boolean =>
  !isNonVideoConformSource(sourcePath) && ALWAYS_CONFORM_VIDEO_EXTS.has(getFileExtension(sourcePath));

export const needsPlayablePreviewByCodec = (
  sourcePath: string,
  videoCodec?: string | null,
  audioCodec?: string | null
): boolean => {
  if (isNonVideoConformSource(sourcePath)) return false;
  if (needsPlayablePreviewByExt(sourcePath)) return true;
  const v = videoCodec?.trim().toLowerCase();
  if (v && !WEB_NATIVE_VIDEO_CODECS.has(v)) return true;
  const ext = getFileExtension(sourcePath);
  const a = audioCodec?.trim().toLowerCase();
  // MKV / MOV with non-web audio (AC3/EAC3/DTS/WMV audio) also fails or plays silent in WebView2.
  if ((ext === "mkv" || ext === "mov") && a && !WEB_NATIVE_AUDIO_CODECS.has(a)) {
    return true;
  }
  return false;
};

const pending = new Map<string, Promise<string>>();
const resolvedUrls = new Map<string, string>();
const flaggedNeedsPreview = new Set<string>();

function emitConform(detail: ClipPreviewConformEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<ClipPreviewConformEventDetail>(CLIP_PREVIEW_CONFORM_EVENT, { detail }));
}

export const markNeedsPlayablePreview = (sourcePath: string): void => {
  flaggedNeedsPreview.add(normKey(sourcePath));
};

export const getCachedPlayableUrl = (sourcePath: string): string | null =>
  resolvedUrls.get(normKey(sourcePath)) ?? null;

export const shouldUsePlayablePreview = (sourcePath: string): boolean => {
  if (isNonVideoConformSource(sourcePath)) return false;
  const key = normKey(sourcePath);
  return needsPlayablePreviewByExt(sourcePath) || flaggedNeedsPreview.has(key) || resolvedUrls.has(key);
};

export const getPlayableUrl = (sourcePath: string): Promise<string> => {
  if (isNonVideoConformSource(sourcePath)) {
    return Promise.reject(new Error("Skipped preview conform for non-video project/image source"));
  }
  const key = normKey(sourcePath);
  const cached = resolvedUrls.get(key);
  if (cached) return Promise.resolve(cached);

  let p = pending.get(key);
  if (!p) {
    flaggedNeedsPreview.add(key);
    const fileName = baseName(sourcePath);
    emitConform({ sourcePath, fileName, phase: "start", progress: 0 });

    const unlistenPromise =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
        ? listen<{ input_path?: string; progress?: number }>("conversion-progress", (event) => {
            if (!event.payload?.input_path) return;
            if (normKey(event.payload.input_path) !== key) return;
            emitConform({
              sourcePath,
              fileName,
              phase: "progress",
              progress: Math.max(0, Math.min(100, Math.round(event.payload.progress ?? 0))),
            });
          })
        : Promise.resolve(() => {});

    p = invoke<string>("get_playable_preview", { inputPath: sourcePath })
      .then((path) => {
        const url = convertFileSrc(path);
        resolvedUrls.set(key, url);
        emitConform({ sourcePath, fileName, phase: "done", progress: 100 });
        return url;
      })
      .catch((err) => {
        pending.delete(key);
        emitConform({
          sourcePath,
          fileName,
          phase: "error",
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      })
      .finally(() => {
        void unlistenPromise.then((fn) => fn());
      });

    pending.set(key, p);
  }
  return p;
};

export const prewarmPlayablePreview = (sourcePath: string): Promise<string> => getPlayableUrl(sourcePath);

export const resolveVideoPlayableUrl = (
  sourcePath: string,
  fallbackResolve: (path: string) => Promise<string>
): Promise<string> => {
  const cached = getCachedPlayableUrl(sourcePath);
  if (cached) return Promise.resolve(cached);
  if (shouldUsePlayablePreview(sourcePath)) {
    return getPlayableUrl(sourcePath);
  }
  return fallbackResolve(sourcePath);
};
