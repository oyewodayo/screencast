// utils/motionTracking.ts
//
// Robust hybrid motion & object tracking for Briefcast:
//   - Follows any picked object through a clip (and contiguous clips of the same source) via
//     Rust's `track_motion` command: either Hybrid VitTrack ONNX (715 KB neural tracker fused with
//     Kalman prediction & optical-flow rotation) or the upgraded Color-Aware Hybrid Rust engine
//     (opponent-RGB templates, RGB color histogram, Kalman filter, 2D Similarity RANSAC).
//   - Supports multi-anchor repair: add correction boxes at any drifted frame and re-track cleanly.
//   - Produces reusable `MotionTrackAsset`s whose output-space samples can be instantly re-smoothed,
//     visualised on canvas, and baked into ordinary `OverlayKeyframe[]` for Text, Image/Sticker,
//     Blur, PiP, and Adjustment layers — guaranteeing 100% preview & export parity.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  Clip,
  MotionTrackAnchor,
  MotionTrackAsset,
  MotionTrackSample,
  OverlayTrackInfo,
  TrackEngineMode,
  TrackEngineUsed,
} from "./videoEditTypes";
import { isImageClipPath } from "./videoEditTypes";
import { OverlayKeyframe, keyframeStateAt } from "./keyframes";
import { clipOutputDuration, outputOffsetToSource } from "./clipTiming";
import { FrameAffine, clipFrameAffine, containRect } from "./videoColorFilters";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RawTrackSample {
  t: number;
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  c: number;
  lost: boolean;
}

interface RawMotionTrackResult {
  width: number;
  height: number;
  fps: number;
  engine?: TrackEngineUsed;
  samples: RawTrackSample[];
}

interface Size {
  width: number;
  height: number;
}

export interface NeuralTrackerStatus {
  state: "ready" | "needs-download" | "unsupported";
  downloadMb: number;
  modelKb: number;
}

export const neuralTrackerStatus = (): Promise<NeuralTrackerStatus> =>
  invoke<NeuralTrackerStatus>("neural_tracker_status");

export async function downloadNeuralTracker(onProgress: (fraction: number) => void): Promise<void> {
  const unlisten = await listen<{ downloaded: number; total: number }>("neural-tracker-download", (e) => {
    onProgress(e.payload.total > 0 ? e.payload.downloaded / e.payload.total : 0);
  });
  try {
    await invoke("download_neural_tracker");
  } finally {
    unlisten();
  }
}

export const cancelNeuralTrackerDownload = () =>
  invoke("cancel_neural_tracker_download").catch(() => {});

// Keyframes are sampled at this rate before RDP simplification (the export's overlay rate).
const BAKE_FPS = 30;
// Largest error, in output pixels, the simplified keyframes may stray from the tracked path.
const SIMPLIFY_TOLERANCE_PX = 0.35;

export const TRACK_COLORS = ["#10b981", "#38bdf8", "#a855f7", "#f59e0b", "#f43f5e", "#14b8a6"] as const;

export function pickTrackColor(existingCount: number): string {
  return TRACK_COLORS[existingCount % TRACK_COLORS.length];
}

// Where the source picture sits in the project frame, as fractions of the frame (frame_fit_chain).
export function fitRect(source: Size, frame: Size | null): Box {
  if (!frame) return { x: 0, y: 0, width: 1, height: 1 };
  const r = containRect(frame.width, frame.height, source.width, source.height);
  return { x: r.x / frame.width, y: r.y / frame.height, width: r.width / frame.width, height: r.height / frame.height };
}

const progressAt = (clip: Clip, sourceTime: number) =>
  clip.end > clip.start ? (sourceTime - clip.start) / (clip.end - clip.start) : 0;

// Source fraction -> output fraction, per axis, for a clip at a source time.
export function forward(clip: Clip, fit: Box, sourceTime: number): { m: FrameAffine; fit: Box } {
  return { m: clipFrameAffine(clip, progressAt(clip, sourceTime)), fit };
}
export const toOutX = (g: { m: FrameAffine; fit: Box }, u: number) => g.m.ax * (g.fit.x + u * g.fit.width) + g.m.bx;
export const toOutY = (g: { m: FrameAffine; fit: Box }, v: number) => g.m.ay * (g.fit.y + v * g.fit.height) + g.m.by;
export const toSrcX = (g: { m: FrameAffine; fit: Box }, X: number) => ((X - g.m.bx) / g.m.ax - g.fit.x) / g.fit.width;
export const toSrcY = (g: { m: FrameAffine; fit: Box }, Y: number) => ((Y - g.m.by) / g.m.ay - g.fit.y) / g.fit.height;

export interface ClipSpan {
  clip: Clip;
  outStart: number;
  outEnd: number;
}

export function clipSpans(clips: Clip[]): ClipSpan[] {
  let at = 0;
  return clips.map((clip) => {
    const d = clipOutputDuration(clip);
    const span = { clip, outStart: at, outEnd: at + d };
    at += d;
    return span;
  });
}

// The clips the track can follow through: the one at `index`, and its neighbours that carry on the
// same source without a jump (a split, or trimmed pieces still touching).
function continuousRun(spans: ClipSpan[], index: number): ClipSpan[] {
  const same = (a: Clip, b: Clip) =>
    a.sourcePath === b.sourcePath && Math.abs(a.end - b.start) < 0.05 && !a.reversedFrom && !b.reversedFrom;
  let lo = index;
  let hi = index;
  while (lo > 0 && same(spans[lo - 1].clip, spans[lo].clip)) lo--;
  while (hi + 1 < spans.length && same(spans[hi].clip, spans[hi + 1].clip)) hi++;
  return spans.slice(lo, hi + 1);
}

function sampleRawAt(samples: RawTrackSample[], t: number): RawTrackSample {
  if (t <= samples[0].t) return samples[0];
  const last = samples[samples.length - 1];
  if (t >= last.t) return last;
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
  return {
    t,
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
    r: (a.r ?? 0) + ((b.r ?? 0) - (a.r ?? 0)) * k,
    c: Math.min(a.c, b.c),
    lost: a.lost || b.lost,
  };
}

/**
 * Interpolates a `MotionTrackSample` at output timeline time `t` (clamped at endpoints).
 */
export function sampleTrackAt(samples: MotionTrackSample[], t: number): MotionTrackSample | null {
  if (!samples || samples.length === 0) return null;
  if (t <= samples[0].t) return samples[0];
  const last = samples[samples.length - 1];
  if (t >= last.t) return last;
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const k = (t - a.t) / Math.max(1e-6, b.t - a.t);
  return {
    t,
    cx: a.cx + (b.cx - a.cx) * k,
    cy: a.cy + (b.cy - a.cy) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
    r: a.r + (b.r - a.r) * k,
    c: Math.min(a.c, b.c),
    lost: a.lost || b.lost,
  };
}

/**
 * Instant client-side confidence-weighted Gaussian smoothing over found runs (`smoothing` in 0..1).
 * Lets the user scrub the Smoothing slider in the Right Inspector and re-bake keyframes live
 * without re-running ffmpeg tracking!
 */
export function smoothTrackSamples(samples: MotionTrackSample[], smoothing: number): MotionTrackSample[] {
  const s = Math.max(0, Math.min(1, smoothing));
  if (samples.length <= 2 || s <= 0.01) return samples;
  const sigmaPos = 0.5 + s * 4.5;
  const sigmaSize = 1.0 + s * 6.5;
  const sigmaRot = 1.0 + s * 6.5;
  const out = samples.map((p) => ({ ...p }));

  let start = 0;
  while (start < out.length) {
    if (out[start].lost) {
      start++;
      continue;
    }
    let end = start;
    while (end < out.length && !out[end].lost) end++;
    const len = end - start;
    if (len >= 3) {
      const orig = out.slice(start, end);
      const pass = (sigma: number, getter: (p: MotionTrackSample) => number) => {
        const r = Math.ceil(3 * sigma);
        const res = new Float64Array(len);
        const inv2s2 = 1 / (2 * sigma * sigma);
        for (let i = 0; i < len; i++) {
          let acc = 0;
          let wsum = 0;
          const lo = Math.max(0, i - r);
          const hi = Math.min(len - 1, i + r);
          for (let j = lo; j <= hi; j++) {
            const d = j - i;
            const wk = Math.exp(-d * d * inv2s2) * Math.max(0.05, orig[j].c);
            acc += wk * getter(orig[j]);
            wsum += wk;
          }
          res[i] = wsum > 0 ? acc / wsum : getter(orig[i]);
        }
        return res;
      };
      const xs = pass(sigmaPos, (p) => p.cx);
      const ys = pass(sigmaPos, (p) => p.cy);
      const ws = pass(sigmaSize, (p) => p.w);
      const hs = pass(sigmaSize, (p) => p.h);
      const rs = pass(sigmaRot, (p) => p.r);
      for (let i = 0; i < len; i++) {
        out[start + i].cx = xs[i];
        out[start + i].cy = ys[i];
        out[start + i].w = ws[i];
        out[start + i].h = hs[i];
        out[start + i].r = rs[i];
      }
    }
    start = end;
  }
  return out;
}

// Keeps the fewest keyframes whose straight-line interpolation stays within `tol` of every
// sampled point (Ramer-Douglas-Peucker in time).
export function simplifyTimed<T extends { time: number }>(points: T[], values: (p: T) => number[], tol: number): T[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const vi = values(points[i]);
    const vj = values(points[j]);
    const span = points[j].time - points[i].time;
    let worst = -1;
    let worstErr = 0;
    for (let k = i + 1; k < j; k++) {
      const f = span > 0 ? (points[k].time - points[i].time) / span : 0;
      const vk = values(points[k]);
      let err = 0;
      for (let c = 0; c < vk.length; c++) err = Math.max(err, Math.abs(vk[c] - (vi[c] + (vj[c] - vi[c]) * f)));
      if (err > worstErr) {
        worstErr = err;
        worst = k;
      }
    }
    if (worst > 0 && worstErr > tol) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return points.filter((_, k) => keep[k]);
}

export interface TrackObjectRequest {
  clips: Clip[];
  frame: Size | null;
  target: Box;
  anchorTime: number;
  /** Optional output-timeline bounds (defaults to the entire continuous clip run). */
  rangeStart?: number;
  rangeEnd?: number;
  name?: string;
  color?: string;
  mode?: TrackEngineMode;
  trackRotation?: boolean;
  smoothing?: number;
  /** Optional manual correction anchors (output seconds + output-frame box). */
  anchors?: MotionTrackAnchor[];
  jobId: string;
  onProgress?: (progress: number) => void;
}

/**
 * Runs the backend hybrid tracker on a picked object and returns a reusable `MotionTrackAsset`
 * whose samples are mapped into output-timeline seconds and output-frame fractions (0..1).
 */
export async function trackObject(req: TrackObjectRequest): Promise<MotionTrackAsset> {
  const spans = clipSpans(req.clips);
  const index = spans.findIndex((s, i) => req.anchorTime < s.outEnd || i === spans.length - 1);
  const at = spans[index];
  if (!at) throw new Error("Nothing to track here");
  if (isImageClipPath(at.clip.sourcePath)) {
    throw new Error("Motion tracking follows things in a video - this is a still picture");
  }
  const run = continuousRun(spans, index);
  const anchorSource = outputOffsetToSource(at.clip, Math.max(0, req.anchorTime - at.outStart));

  const outFrom = Math.max(req.rangeStart ?? run[0].outStart, run[0].outStart);
  const outTo = Math.min(req.rangeEnd ?? run[run.length - 1].outEnd, run[run.length - 1].outEnd);
  if (outTo - outFrom < 0.1) {
    throw new Error("The tracked span needs to be longer over this clip to follow anything");
  }

  const sourceAt = (t: number) => {
    const clamped = Math.max(run[0].outStart, Math.min(run[run.length - 1].outEnd - 1e-4, t));
    const s = run.find((r, i) => clamped < r.outEnd || i === run.length - 1)!;
    return { span: s, source: outputOffsetToSource(s.clip, Math.max(0, clamped - s.outStart)) };
  };

  const srcFrom = sourceAt(outFrom).source;
  const srcTo = sourceAt(Math.max(outFrom, outTo - 1e-3)).source;

  const [srcW, srcH] = await invoke<[number, number]>("video_frame_size", { sourcePath: at.clip.sourcePath });
  const fit = fitRect({ width: srcW, height: srcH }, req.frame);

  const outBoxToSrc = (outTime: number, b: Box) => {
    const { span, source } = sourceAt(outTime);
    const g = forward(span.clip, fit, source);
    const xs = [toSrcX(g, b.x), toSrcX(g, b.x + b.width)];
    const ys = [toSrcY(g, b.y), toSrcY(g, b.y + b.height)];
    return {
      time: source,
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.abs(xs[1] - xs[0]),
      height: Math.abs(ys[1] - ys[0]),
    };
  };

  const box = outBoxToSrc(req.anchorTime, req.target);
  if (!(box.width > 0.002 && box.height > 0.002)) {
    throw new Error("The box is too small to follow");
  }

  const extraAnchors = (req.anchors ?? [])
    .filter((a) => a.time >= outFrom - 0.05 && a.time <= outTo + 0.05)
    .map((a) => outBoxToSrc(a.time, a.box))
    .filter((a) => a.width > 0.002 && a.height > 0.002);

  const mode: TrackEngineMode = req.mode ?? "auto";
  const trackRotation = req.trackRotation ?? true;
  const smoothing = req.smoothing ?? 0.35;

  const unlisten = await listen<{ jobId: string; progress: number }>("motion-track-progress", (e) => {
    if (e.payload.jobId === req.jobId) req.onProgress?.(e.payload.progress);
  });
  let result: RawMotionTrackResult;
  try {
    result = await invoke<RawMotionTrackResult>("track_motion", {
      request: {
        jobId: req.jobId,
        sourcePath: at.clip.sourcePath,
        start: Math.min(srcFrom, anchorSource),
        end: Math.max(srcTo, anchorSource + 1 / 30),
        anchor: anchorSource,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        mode,
        trackRotation,
        smoothing: 0, // Keep raw output samples cleanly unsmoothed so the UI smoothing slider is lossless!
        anchors: extraAnchors.length > 0 ? extraAnchors : undefined,
      },
    });
  } finally {
    unlisten();
  }
  if (result.samples.length === 0) throw new Error("Couldn't follow anything there");

  // Convert source-space samples onto output timeline at BAKE_FPS.
  const duration = Math.max(0.05, outTo - outFrom);
  const steps = Math.max(1, Math.ceil(duration * BAKE_FPS));
  const samples: MotionTrackSample[] = [];
  let lostCount = 0;
  for (let n = 0; n <= steps; n++) {
    const t = Math.min(outTo, outFrom + n / BAKE_FPS);
    const { span, source } = sourceAt(t);
    const s = sampleRawAt(result.samples, source);
    const g = forward(span.clip, fit, source);
    const x0 = toOutX(g, s.x - s.w / 2);
    const x1 = toOutX(g, s.x + s.w / 2);
    const y0 = toOutY(g, s.y - s.h / 2);
    const y1 = toOutY(g, s.y + s.h / 2);
    // Flip horizontal negates rotation sign so mirrored clips still rotate the right way.
    const rotSign = g.m.ax < 0 !== g.m.ay < 0 ? -1 : 1;
    if (s.lost) lostCount++;
    samples.push({
      t,
      cx: (x0 + x1) / 2,
      cy: (y0 + y1) / 2,
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
      r: (s.r ?? 0) * rotSign,
      c: s.c,
      lost: s.lost,
    });
  }

  const now = Date.now();
  const anchorList: MotionTrackAnchor[] =
    req.anchors && req.anchors.length > 0
      ? req.anchors
      : [{ time: req.anchorTime, box: req.target }];

  return {
    id: crypto.randomUUID(),
    name: req.name?.trim() || "Motion Track",
    color: req.color ?? TRACK_COLORS[0],
    sourcePath: at.clip.sourcePath,
    outStart: outFrom,
    outEnd: outTo,
    anchorTime: req.anchorTime,
    target: req.target,
    anchors: anchorList,
    engine: result.engine ?? "color-medianflow",
    mode,
    trackRotation,
    smoothing,
    lostFraction: samples.length > 0 ? lostCount / samples.length : 0,
    samples,
    createdAt: now,
    updatedAt: now,
  };
}

export interface BakeTrackOptions {
  anchorTime: number;
  followScale: boolean;
  followRotation?: boolean;
  smoothing?: number;
  positionOnly?: boolean;
  /** Optional explicit centre offset (overlayCentre - targetCentre at anchor). Computed from overlay state if omitted. */
  offset?: { x: number; y: number };
  frame?: Size | null;
}

/**
 * Pure deterministic baker: turns a track's output-space samples into simplified `OverlayKeyframe[]`
 * for any overlay. Instant (< 2 ms) — powers live Smoothing, Follow Scale, Follow Rotation, and
 * attaching multiple overlays to a single reusable `MotionTrackAsset`.
 */
export function bakeTrackToOverlay(
  rawSamples: MotionTrackSample[],
  overlay: { x: number; y: number; width: number; height: number; startTime: number; endTime: number; keyframes?: OverlayKeyframe[] },
  opts: BakeTrackOptions
): { keyframes: OverlayKeyframe[]; offset: { x: number; y: number }; lostFraction: number } {
  const smoothed = smoothTrackSamples(rawSamples, opts.smoothing ?? 0.35);
  const t0 = sampleTrackAt(smoothed, opts.anchorTime) ?? smoothed[0];
  if (!t0) {
    return { keyframes: [], offset: { x: 0, y: 0 }, lostFraction: 0 };
  }

  const local0 = Math.max(0, Math.min(overlay.endTime - overlay.startTime, opts.anchorTime - overlay.startTime));
  const state0 = keyframeStateAt(overlay.keyframes, local0) ?? {
    x: overlay.x,
    y: overlay.y,
    scale: 1,
    opacity: 1,
    rotation: 0,
  };
  const halfW = overlay.width / 2;
  const halfH = overlay.height / 2;
  const offset = opts.offset ?? {
    x: state0.x + halfW - t0.cx,
    y: state0.y + halfH - t0.cy,
  };

  const followScale = opts.followScale && !opts.positionOnly;
  const followRotation = !!opts.followRotation && !opts.positionOnly;
  const duration = Math.max(0.05, overlay.endTime - overlay.startTime);
  const frames = Math.max(1, Math.ceil(duration * BAKE_FPS));
  const outFrom = smoothed[0].t;
  const outTo = smoothed[smoothed.length - 1].t;
  const r0 = t0.r;

  const baked: OverlayKeyframe[] = [];
  let lost = 0;
  let tracked = 0;
  for (let n = 0; n <= frames; n++) {
    const local = Math.min(duration, n / BAKE_FPS);
    const t = overlay.startTime + local;
    const target = sampleTrackAt(smoothed, Math.max(outFrom, Math.min(outTo, t)))!;
    if (t >= outFrom && t <= outTo) {
      tracked++;
      if (target.lost) lost++;
    }
    const k = followScale && t0.w > 1e-6 ? target.w / t0.w : 1;
    const dRot = followRotation ? target.r - r0 : 0;
    const rad = (dRot * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);
    // Rotate & scale the offset vector around the tracked target centre so callouts/labels orbit naturally.
    const ox = (offset.x * cosR - offset.y * sinR) * k;
    const oy = (offset.x * sinR + offset.y * cosR) * k;

    const own = keyframeStateAt(overlay.keyframes, local);
    const scale = opts.positionOnly ? 1 : followScale ? state0.scale * k : (own?.scale ?? 1);
    const kf: OverlayKeyframe = {
      time: local,
      x: target.cx + ox - halfW,
      y: target.cy + oy - halfH,
      scale,
      opacity: own?.opacity ?? 1,
      ...(followRotation && Math.abs(dRot) > 0.05 ? { rotation: Math.round(dRot * 100) / 100 } : {}),
      easing: "linear",
    };
    baked.push(kf);
  }

  const W = opts.frame?.width ?? 1920;
  const H = opts.frame?.height ?? 1080;
  const halfDiag = Math.max(overlay.width * W, overlay.height * H) * 0.5;
  const keyframes = simplifyTimed(
    baked,
    (k) => [
      k.x * W,
      k.y * H,
      k.scale * halfDiag,
      ((k.rotation ?? 0) * Math.PI) / 180 * halfDiag,
      k.opacity * 255 * 0.25,
    ],
    SIMPLIFY_TOLERANCE_PX
  );

  return {
    keyframes,
    offset,
    lostFraction: tracked > 0 ? lost / tracked : 0,
  };
}

export interface TrackOverlayRequest {
  clips: Clip[];
  frame: Size | null;
  overlay: { x: number; y: number; width: number; height: number; startTime: number; endTime: number; keyframes?: OverlayKeyframe[] };
  target: Box;
  anchorTime: number;
  followScale: boolean;
  followRotation?: boolean;
  smoothing?: number;
  mode?: TrackEngineMode;
  anchors?: MotionTrackAnchor[];
  name?: string;
  color?: string;
  positionOnly?: boolean;
  jobId: string;
  onProgress?: (progress: number) => void;
}

export interface TrackOverlayResult {
  keyframes: OverlayKeyframe[];
  track: OverlayTrackInfo;
  asset: MotionTrackAsset;
}

export async function trackOverlay(req: TrackOverlayRequest): Promise<TrackOverlayResult> {
  const asset = await trackObject({
    clips: req.clips,
    frame: req.frame,
    target: req.target,
    anchorTime: req.anchorTime,
    rangeStart: req.overlay.startTime,
    rangeEnd: req.overlay.endTime,
    name: req.name,
    color: req.color,
    mode: req.mode,
    trackRotation: (req.followRotation ?? true) && !req.positionOnly,
    smoothing: req.smoothing ?? 0.35,
    anchors: req.anchors,
    jobId: req.jobId,
    onProgress: req.onProgress,
  });

  const followScale = req.followScale && !req.positionOnly;
  const followRotation = !!req.followRotation && !req.positionOnly;
  const baked = bakeTrackToOverlay(asset.samples, req.overlay, {
    anchorTime: req.anchorTime,
    followScale,
    followRotation,
    smoothing: asset.smoothing,
    positionOnly: req.positionOnly,
    frame: req.frame,
  });

  const local0 = req.anchorTime - req.overlay.startTime;
  return {
    keyframes: baked.keyframes,
    asset,
    track: {
      sourcePath: asset.sourcePath,
      trackId: asset.id,
      target: req.target,
      anchorTime: local0,
      followScale,
      followRotation,
      smoothing: asset.smoothing,
      engine: asset.engine,
      mode: asset.mode,
      offsetX: baked.offset.x,
      offsetY: baked.offset.y,
      anchors: asset.anchors,
      lostFraction: baked.lostFraction,
      trackedAt: asset.createdAt,
    },
  };
}

export const cancelTracking = (jobId: string) => invoke("cancel_motion_track", { jobId }).catch(() => {});
