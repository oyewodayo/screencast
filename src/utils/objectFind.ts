// utils/objectFind.ts
//
// "Find & hide": the user outlines something once - a logo, a picture or a name on screen, a face,
// a licence plate - and it's found everywhere it appears in the video (find_objects, Rust: the
// motion-track crate's Finder), each appearance followed as it moves and resizes. Each one then gets
// the chosen treatment: a blur region, a solid cover, or a picture over it - ordinary overlays with
// ordinary keyframes, so the preview and the export play them identically and each can still be
// adjusted or removed on its own.
//
// Geometry is motion tracking's (motionTracking.ts): the outline is mapped from the output frame
// into each clip's source picture, and every find back out through that clip's framing (fit, crop,
// Ken Burns, mirror) at its moment.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { BlurOverlay, Clip, ImageOverlay } from "./videoEditTypes";
import type { OverlayKeyframe } from "./keyframes";
import { outputOffsetToSource } from "./clipTiming";
import { clipSpans, fitRect, forward, simplifyTimed, toOutX, toOutY, toSrcX, toSrcY, type Box } from "./motionTracking";
import { assetEntry, type OverlayAsset } from "./videoAssets";

export type HideEffect = { kind: "blur"; strength: number } | { kind: "color"; color: string } | { kind: "image"; path: string };
export type HideShape = "rectangle" | "ellipse";

// One appearance on the output timeline: its box (centre and size, output-frame fractions) at
// output times.
export interface Appearance {
  frames: { t: number; cx: number; cy: number; w: number; h: number }[];
}

interface FoundTrack {
  rangeIndex: number;
  sourcePath: string;
  samples: { t: number; x: number; y: number; w: number; h: number; score: number }[];
}

// Analysis rate of find_objects - one frame's span, added to an appearance's end.
const FIND_STEP = 1 / 12;
// Largest error (output pixels) the baked keyframes may stray from the found path.
const SIMPLIFY_TOLERANCE_PX = 0.25;
// Maximum face-size ratio inside a single BlurOverlay before splitting into a seamless contiguous
// segment (keeps both preview and fixed-box FFmpeg export tightly fitted when someone walks from
// far background into the foreground or under strong Ken Burns zoom).
const BLUR_SCALE_SPLIT_RATIO = 1.38;

function splitBlurScaleBands(frames: Appearance["frames"]): Appearance["frames"][] {
  if (frames.length <= 2) return [frames];
  const segments: Appearance["frames"][] = [];
  let start = 0;
  let anchorSize = Math.max(1e-4, Math.hypot(frames[0].w, frames[0].h));
  for (let i = 1; i < frames.length; i++) {
    const size = Math.max(1e-4, Math.hypot(frames[i].w, frames[i].h));
    const ratio = size > anchorSize ? size / anchorSize : anchorSize / size;
    if (ratio > BLUR_SCALE_SPLIT_RATIO && i - start >= 2) {
      // Include boundary frame `i` as the end of this segment and start of the next so the
      // handoff is frame-exact with zero gap and zero overlap.
      segments.push(frames.slice(start, i + 1));
      start = i;
      anchorSize = size;
    }
  }
  segments.push(frames.slice(start));
  return segments;
}

// A clip whose source time maps straight onto the output (constant speed, not reversed). A photo
// counts: the finder reads it as its picture held for the clip's length (find_objects loops it).
const playsStraight = (c: Clip) => !c.speedRamp && !c.reversedFrom;

// What the finder reads for a clip's source: ffmpeg can't decode HEIC/HEIF, so an iPhone photo is
// read from the PNG it's already decoded to for preview (get_heic_preview, cached).
const readablePath = (path: string): Promise<string> =>
  /\.(heic|heif)$/i.test(path) ? invoke<string>("get_heic_preview", { inputPath: path }) : Promise.resolve(path);

export interface FindRequest {
  clips: Clip[];
  frame: { width: number; height: number } | null;
  // The outline's bounding box (output-frame fractions) at `anchorTime` (output seconds).
  target: Box;
  anchorTime: number;
  // 0 (only near-identical) .. 1 (looser matches too).
  sensitivity: number;
  jobId: string;
  onProgress?: (progress: number, found: number) => void;
  // Look for the person whose face is outlined (find_person, face_find.rs) rather than the pattern.
  person?: boolean;
  // When true (with person=true), keep the outlined face(s) unblurred and blur every OTHER human face.
  excludePerson?: boolean;
}

// The outline, mapped into the source picture of the clip it was drawn on - what both finders, and
// the "is it a face?" check, take as their anchor.
async function anchorOf(req: Pick<FindRequest, "clips" | "frame" | "target" | "anchorTime">) {
  const spans = clipSpans(req.clips);
  const anchorIndex = spans.findIndex((s, i) => req.anchorTime < s.outEnd || i === spans.length - 1);
  const at = spans[anchorIndex];
  if (!at) throw new Error("Add something to the timeline first");
  // Each source's picture size - its fit into the frame decides the mapping - and the file read.
  const sizes = new Map<string, Box>();
  const readable = new Map<string, string>();
  const fitOf = async (path: string) => {
    if (!sizes.has(path)) {
      const file = await readablePath(path);
      readable.set(path, file);
      const [w, h] = await invoke<[number, number]>("video_frame_size", { sourcePath: file });
      sizes.set(path, fitRect({ width: w, height: h }, req.frame));
    }
    return sizes.get(path)!;
  };
  const anchorSource = outputOffsetToSource(at.clip, Math.max(0, req.anchorTime - at.outStart));
  const g0 = forward(at.clip, await fitOf(at.clip.sourcePath), anchorSource);
  const xs = [toSrcX(g0, req.target.x), toSrcX(g0, req.target.x + req.target.width)];
  const ys = [toSrcY(g0, req.target.y), toSrcY(g0, req.target.y + req.target.height)];
  const anchor = { sourcePath: readable.get(at.clip.sourcePath)!, time: anchorSource, x: Math.min(...xs), y: Math.min(...ys), width: Math.abs(xs[1] - xs[0]), height: Math.abs(ys[1] - ys[0]) };
  if (!(anchor.width > 0.004 && anchor.height > 0.004)) throw new Error("Outline something a little bigger");
  return { spans, anchor, sizes, readable, fitOf };
}

// What the outline is around (outline_kind, face_find.rs): a face; a person (an outline well beyond
// their face - that much of them is covered); several faces; several people; or a thing (no face -
// the pattern is looked for). "unknown" until face matching is downloaded.
export type OutlineKind = "face" | "person" | "faces" | "people" | "thing" | "unknown";
export async function outlineKind(req: Pick<FindRequest, "clips" | "frame" | "target" | "anchorTime">): Promise<OutlineKind> {
  const { anchor } = await anchorOf(req);
  return invoke<OutlineKind>("outline_kind_at", { anchor });
}

export async function findEverywhere(req: FindRequest): Promise<Appearance[]> {
  const { spans, anchor, sizes, readable, fitOf } = await anchorOf(req);
  const searched = spans.filter((s) => playsStraight(s.clip));
  for (const s of searched) await fitOf(s.clip.sourcePath);
  const ranges = searched.map((s) => ({ sourcePath: readable.get(s.clip.sourcePath)!, start: s.clip.start, end: s.clip.end }));
  const unlisten = await listen<{ jobId: string; progress: number; found: number }>("find-objects-progress", (e) => {
    if (e.payload.jobId === req.jobId) req.onProgress?.(e.payload.progress, e.payload.found);
  });
  let tracks: FoundTrack[];
  try {
    tracks = await invoke<FoundTrack[]>(req.person ? "find_person" : "find_objects", {
      request: req.person
        ? { jobId: req.jobId, anchor, ranges, sensitivity: req.sensitivity, exclude: Boolean(req.excludePerson) }
        : { jobId: req.jobId, anchor, ranges, sensitivity: req.sensitivity },
    });
  } finally {
    unlisten();
  }
  return tracks.flatMap((track) => {
    const span = searched[track.rangeIndex];
    if (!span) return [];
    const fit = sizes.get(span.clip.sourcePath)!;
    const speed = span.clip.speed ?? 1;
    const frames = track.samples
      .filter((s) => s.t >= span.clip.start - 1e-6 && s.t <= span.clip.end + 1e-6)
      .map((s) => {
        const g = forward(span.clip, fit, s.t);
        const [x0, x1] = [toOutX(g, s.x - s.w / 2), toOutX(g, s.x + s.w / 2)];
        const [y0, y1] = [toOutY(g, s.y - s.h / 2), toOutY(g, s.y + s.h / 2)];
        return { t: span.outStart + (s.t - span.clip.start) / speed, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      })
      // Only what's actually on the frame.
      .filter((f) => f.cx + f.w / 2 > 0 && f.cx - f.w / 2 < 1 && f.cy + f.h / 2 > 0 && f.cy - f.h / 2 < 1);
    return frames.length >= 2 ? [{ frames }] : [];
  });
}

export const cancelFind = (jobId: string) => invoke("cancel_find_objects", { jobId }).catch(() => {});
export const cancelFindSensitive = (jobId: string) =>
  invoke("cancel_find_sensitive_text", { jobId }).catch(() => {});

export interface SensitiveScanOptions {
  detectEmails: boolean;
  detectPhones: boolean;
  detectSecrets: boolean;
  detectCards: boolean;
  customTerms: string[];
  scope: "all" | "current";
  clipIds?: string[];
}

interface SensitiveTrack {
  rangeIndex: number;
  sourcePath: string;
  kind: string;
  matchedText: string;
  samples: { t: number; x: number; y: number; w: number; h: number; score: number }[];
}

interface SensitiveFindResultRaw {
  tracks: SensitiveTrack[];
  counts: Record<string, number>;
  scannedFrames: number;
  ocrFrames: number;
}

export interface SensitiveFindRequest {
  clips: Clip[];
  frame: { width: number; height: number } | null;
  currentTime: number;
  options: SensitiveScanOptions;
  jobId: string;
  onProgress?: (progress: number, found: number) => void;
}

export interface SensitiveFindingSummary {
  kind: string;
  preview: string;
  startTime: number;
  endTime: number;
}

export type RedactProgressEvent =
  | { phase: "scanning"; jobId: string; progress: number; found: number; label: string }
  | {
      phase: "done";
      jobId: string;
      found: number;
      counts: Record<string, number>;
      scannedFrames: number;
      ocrFrames: number;
      findings: SensitiveFindingSummary[];
      summary: string;
    }
  | { phase: "cancelled"; jobId: string }
  | { phase: "error"; jobId: string; message: string };

export function maskSensitivePreview(kind: string, raw: string): string {
  const s = raw.trim();
  if (!s) return kind;
  if (kind === "email") {
    const at = s.indexOf("@");
    if (at > 0) {
      const local = s.slice(0, at);
      const domain = s.slice(at);
      const keep = local.slice(0, Math.min(2, local.length));
      return `${keep}***${domain}`;
    }
  }
  if (kind === "phone" || kind === "card") {
    const tail = s.slice(-4);
    return s.length > 4 ? `•••${tail}` : "••••";
  }
  if (s.length <= 4) return "••••";
  return `${s.slice(0, 2)}•••${s.slice(-2)}`;
}

export interface SensitiveFindOutput {
  appearances: Appearance[];
  counts: Record<string, number>;
  scannedFrames: number;
  ocrFrames: number;
  findings: SensitiveFindingSummary[];
}

export const PII_FIND_STEP = 1 / 8;

export async function findSensitiveEverywhere(req: SensitiveFindRequest): Promise<SensitiveFindOutput> {
  const spans = clipSpans(req.clips);
  const straight = spans.filter((s) => playsStraight(s.clip));
  const explicitIds = req.options.clipIds?.length ? new Set(req.options.clipIds) : null;
  const searched = explicitIds
    ? straight.filter((s) => explicitIds.has(s.clip.id))
    : req.options.scope === "current"
      ? (() => {
          const hit = straight.find((s) => req.currentTime >= s.outStart - 0.05 && req.currentTime <= s.outEnd + 0.05);
          return hit ? [hit] : straight.slice(0, 1);
        })()
      : straight;

  if (searched.length === 0) {
    throw new Error("No scannable clips on the timeline");
  }

  const sizes = new Map<string, Box>();
  const readable = new Map<string, string>();
  for (const s of searched) {
    const p = s.clip.sourcePath;
    if (!sizes.has(p)) {
      const file = await readablePath(p);
      readable.set(p, file);
      const [w, h] = await invoke<[number, number]>("video_frame_size", { sourcePath: file });
      sizes.set(p, fitRect({ width: w, height: h }, req.frame));
    }
  }

  const ranges = searched.map((s) => ({
    sourcePath: readable.get(s.clip.sourcePath)!,
    start: s.clip.start,
    end: s.clip.end,
  }));

  const unlisten = await listen<{ jobId: string; progress: number; found: number }>(
    "find-sensitive-progress",
    (e) => {
      if (e.payload.jobId === req.jobId) req.onProgress?.(e.payload.progress, e.payload.found);
    }
  );

  let result: SensitiveFindResultRaw;
  try {
    result = await invoke<SensitiveFindResultRaw>("find_sensitive_text", {
      request: {
        jobId: req.jobId,
        ranges,
        detectEmails: req.options.detectEmails,
        detectPhones: req.options.detectPhones,
        detectSecrets: req.options.detectSecrets,
        detectCards: req.options.detectCards,
        customTerms: req.options.customTerms,
      },
    });
  } finally {
    unlisten();
  }

  const appearances: Appearance[] = [];
  const findings: SensitiveFindingSummary[] = [];
  for (const track of result.tracks) {
    const span = searched[track.rangeIndex];
    if (!span) continue;
    const fit = sizes.get(span.clip.sourcePath)!;
    const speed = span.clip.speed ?? 1;
    const frames = track.samples
      .filter((s) => s.t >= span.clip.start - 1e-6 && s.t <= span.clip.end + 1e-6)
      .map((s) => {
        const g = forward(span.clip, fit, s.t);
        const [x0, x1] = [toOutX(g, s.x - s.w / 2), toOutX(g, s.x + s.w / 2)];
        const [y0, y1] = [toOutY(g, s.y - s.h / 2), toOutY(g, s.y + s.h / 2)];
        return {
          t: span.outStart + (s.t - span.clip.start) / speed,
          cx: (x0 + x1) / 2,
          cy: (y0 + y1) / 2,
          w: Math.abs(x1 - x0),
          h: Math.abs(y1 - y0),
        };
      })
      .filter((f) => f.cx + f.w / 2 > 0 && f.cx - f.w / 2 < 1 && f.cy + f.h / 2 > 0 && f.cy - f.h / 2 < 1);
    if (frames.length >= 1) {
      appearances.push({ frames });
      findings.push({
        kind: track.kind,
        preview: maskSensitivePreview(track.kind, track.matchedText),
        startTime: frames[0].t,
        endTime: frames[frames.length - 1].t + PII_FIND_STEP,
      });
    }
  }
  findings.sort((a, b) => a.startTime - b.startTime);

  return {
    appearances,
    counts: result.counts,
    scannedFrames: result.scannedFrames,
    ocrFrames: result.ocrFrames,
    findings,
  };
}

// Face matching (face_find.rs) downloads once: the engine background removal also uses, and two
// small models.
export interface FaceMatchingStatus {
  state: "ready" | "needs-download" | "unsupported";
  downloadMb: number;
}
export const faceMatchingStatus = (): Promise<FaceMatchingStatus> => invoke<FaceMatchingStatus>("face_matching_status");
export async function downloadFaceMatching(onProgress: (fraction: number) => void): Promise<void> {
  const unlisten = await listen<{ downloaded: number; total: number }>("face-matching-download", (e) => onProgress(e.payload.total > 0 ? e.payload.downloaded / e.payload.total : 0));
  try {
    await invoke("download_face_matching");
  } finally {
    unlisten();
  }
}
export const cancelFaceMatchingDownload = () => invoke("cancel_face_matching_download").catch(() => {});

// ---- Appearances -> overlays -----------------------------------------------------------------

export interface Covers {
  blurs: BlurOverlay[];
  images: ImageOverlay[];
}

// Overlays hiding every appearance with `effect`, each `padding` (fraction of its size) bigger than
// what was found so edges don't peek out. `W`/`H`: the frame in pixels (for keyframe precision).
export function coversFor(appearances: Appearance[], effect: HideEffect, shape: HideShape, padding: number, W: number, H: number, stepSec = FIND_STEP): Covers {
  const covers: Covers = { blurs: [], images: [] };
  const now = Date.now();
  for (const a of appearances) {
    if (a.frames.length === 0) continue;
    const grow = 1 + Math.max(0, padding) * 2;
    if (effect.kind === "blur") {
      const segments = splitBlurScaleBands(a.frames);
      segments.forEach((seg, segIdx) => {
        const isLast = segIdx === segments.length - 1;
        const startTime = seg[0].t;
        // Interior split boundaries meet cleanly at seg[last].t (zero overlap); the final frame
        // extends by half a sample step so blurs disappear right when the face leaves instead of
        // lingering frozen in mid-air.
        const endTime = isLast ? seg[seg.length - 1].t + stepSec * 0.5 : seg[seg.length - 1].t;
        if (endTime <= startTime + 1e-4) return;
        const sortedW = seg.map((f) => f.w).sort((x, y) => x - y);
        const sortedH = seg.map((f) => f.h).sort((x, y) => x - y);
        const midIdx = Math.floor(sortedW.length / 2);
        const medW = Math.max(1e-4, sortedW[midIdx]);
        const medH = Math.max(1e-4, sortedH[midIdx]);
        const w = Math.min(1, medW * grow);
        const h = Math.min(1, medH * grow);
        const baseArea = Math.max(1e-10, medW * medH);
        const baked: OverlayKeyframe[] = seg.map((f) => {
          const areaScale = Math.sqrt(Math.max(1e-10, f.w * f.h) / baseArea);
          const scale = Math.max(0.45, Math.min(2.2, Math.round(areaScale * 1000) / 1000));
          return { time: f.t - startTime, x: f.cx - w / 2, y: f.cy - h / 2, scale, opacity: 1, easing: "linear" };
        });
        const keyframes = simplifyTimed(
          baked,
          (k) => [k.x * W, k.y * H, k.scale * Math.max(w * W, h * H) * 0.5],
          SIMPLIFY_TOLERANCE_PX
        );
        covers.blurs.push({
          id: crypto.randomUUID(),
          x: keyframes[0].x,
          y: keyframes[0].y,
          width: w,
          height: h,
          intensity: effect.strength,
          shape,
          keyframes: keyframes.length > 1 ? keyframes : undefined,
          startTime,
          endTime,
          createdAt: now,
          updatedAt: now,
        });
      });
      continue;
    }
    const first = a.frames[0];
    const startTime = first.t;
    const endTime = a.frames[a.frames.length - 1].t + stepSec * 0.5;
    // A cover keeps the first find's proportions and follows the object's centre and size.
    const w0 = first.w * grow;
    const h0 = first.h * grow;
    const baked: OverlayKeyframe[] = a.frames.map((f) => ({ time: f.t - startTime, x: f.cx - w0 / 2, y: f.cy - h0 / 2, scale: first.w > 0 ? f.w / first.w : 1, opacity: 1, easing: "linear" }));
    const keyframes = simplifyTimed(baked, (k) => [k.x * W, k.y * H, k.scale * Math.max(w0 * W, h0 * H) * 0.5], SIMPLIFY_TOLERANCE_PX);
    const asset: OverlayAsset | undefined =
      effect.kind === "color"
        ? { ...assetEntry(shape === "ellipse" ? "circle" : "rectangle").defaults, kind: shape === "ellipse" ? "circle" : "rectangle", color: effect.color, color2: undefined, entrance: "none", exit: false, loop: "none", glow: false, outline: false }
        : undefined;
    covers.images.push({
      id: crypto.randomUUID(),
      src: effect.kind === "image" ? effect.path : "",
      asset,
      x: keyframes[0].x,
      y: keyframes[0].y,
      width: w0,
      height: h0,
      opacity: 1,
      // A picture over an ellipse-shaped find is rounded off into one.
      cornerRadius: effect.kind === "image" && shape === "ellipse" ? Math.min(w0 * (W / H), h0) / 2 : undefined,
      sourceAnchored: true,
      keyframes: keyframes.length > 1 ? keyframes : undefined,
      startTime,
      endTime,
      createdAt: now,
      updatedAt: now,
    });
  }
  return covers;
}
