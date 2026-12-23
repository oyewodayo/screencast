// utils/overlayClipSync.ts
//
// Keeps video-anchored overlays (ALL blur regions, Find & Hide covers, motion-tracked text/image/
// PiP/adjustment layers, and reusable MotionTrackAssets) pixel-locked AND time-locked whenever
// clips are edited:
//   - Auto-Cut to Beat (trims clips + adds Ken Burns motion + transitions)
//   - Auto-Zoom at Clicks (splits clips + adds Ken Burns zoom/pan)
//   - Trim Silence / Transcript Cut (cuts out source sub-ranges and shifts later clips earlier)
//   - Clip Effects (adding/changing/removing Ken Burns, Crop, Flip Horizontal, Speed, Keyframes)
//   - Reorder / Studio Polish
//
// Mathematical basis:
// For any shared source timestamp `s` appearing on `oldClip` (at old output time `tOld` with
// `mOld = clipFrameAffine(oldClip, oldProgress)`) and `newClip` (at new output time `tNew` with
// `mNew = clipFrameAffine(newClip, newProgress)`), both clips share the exact same `fitRect`
// (same sourcePath inside the same project frame), so `fitRect` cancels out identically:
//   X_new = (mNew.ax / mOld.ax) * (X_old - mOld.bx) + mNew.bx
//   Y_new = (mNew.ay / mOld.ay) * (Y_old - mOld.by) + mNew.by
//   scaleX = |mNew.ax / mOld.ax|,  scaleY = |mNew.ay / mOld.ay|
//
// This runs 100% synchronously (zero ffprobe/IPC calls) inside `useVideoEditStore` so clip edits
// and overlay remapping commit as a single atomic Ctrl+Z undo step.

import type {
  AdjustmentLayer,
  BlurOverlay,
  Clip,
  ImageOverlay,
  MotionTrackAsset,
  MotionTrackSample,
  PipOverlay,
  TextOverlay,
} from "./videoEditTypes";
import { clipOutputDuration, outputOffsetToSource, sourceToOutputOffset } from "./clipTiming";
import { clipFrameAffine, type FrameAffine } from "./videoColorFilters";
import { keyframeStateAt, type OverlayKeyframe } from "./keyframes";
import { simplifyTimed } from "./motionTracking";

const REMAP_FPS = 24;
const REMAP_TOLERANCE_PX = 0.5;
const MIN_PIECE_SEC = 0.04;
const EPS = 1e-4;

interface IndexedClip {
  clip: Clip;
  outStart: number;
  outEnd: number;
}

interface ClipLink {
  oldClip: Clip;
  newClip: Clip;
  oldOutStart: number;
  oldOutEnd: number;
  newOutStart: number;
  newOutEnd: number;
  srcLo: number;
  srcHi: number;
  oldOverlapStart: number;
  oldOverlapEnd: number;
  newOverlapStart: number;
  newOverlapEnd: number;
  sameFraming: boolean;
  sameSpeed: boolean;
  flipChanged: boolean;
}

function indexClips(clips: Clip[]): IndexedClip[] {
  let at = 0;
  return clips.map((clip) => {
    const dur = clipOutputDuration(clip);
    const out = { clip, outStart: at, outEnd: at + dur };
    at += dur;
    return out;
  });
}

function affineClose(a: FrameAffine, b: FrameAffine): boolean {
  return (
    Math.abs(a.ax - b.ax) < 1e-4 &&
    Math.abs(a.bx - b.bx) < 1e-4 &&
    Math.abs(a.ay - b.ay) < 1e-4 &&
    Math.abs(a.by - b.by) < 1e-4
  );
}

function progressInClip(clip: Clip, srcTime: number): number {
  const span = clip.end - clip.start;
  if (span <= 1e-6) return 0;
  return Math.max(0, Math.min(1, (srcTime - clip.start) / span));
}

function sameFramingOver(oldClip: Clip, newClip: Clip, srcLo: number, srcHi: number): boolean {
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const s = srcLo + (srcHi - srcLo) * frac;
    const mOld = clipFrameAffine(oldClip, progressInClip(oldClip, s));
    const mNew = clipFrameAffine(newClip, progressInClip(newClip, s));
    if (!affineClose(mOld, mNew)) return false;
  }
  return true;
}

function sameSpeedOver(oldClip: Clip, newClip: Clip, srcLo: number, srcHi: number): boolean {
  const dOld = sourceToOutputOffset(oldClip, srcHi) - sourceToOutputOffset(oldClip, srcLo);
  const dNew = sourceToOutputOffset(newClip, srcHi) - sourceToOutputOffset(newClip, srcLo);
  if (Math.abs(dOld - dNew) > 1e-3) return false;
  if (Boolean(oldClip.speedRamp) !== Boolean(newClip.speedRamp)) return false;
  return Math.abs((oldClip.speed ?? 1) - (newClip.speed ?? 1)) < 1e-4;
}

/**
 * Computes the exact correspondence links between `oldClips` and `newClips`.
 * - Clips that preserved their `id` map 1-to-1 to their predecessor (never cross-matching duplicate clips).
 * - Newly created split/cut clips match any predecessor of the same `sourcePath` whose source
 *   range overlaps theirs (preferring predecessors that are no longer present verbatim by id).
 */
function buildClipLinks(oldIndexed: IndexedClip[], newIndexed: IndexedClip[]): ClipLink[] {
  const oldById = new Map<string, IndexedClip>();
  for (const item of oldIndexed) oldById.set(item.clip.id, item);

  const keptIds = new Set<string>();
  for (const item of newIndexed) {
    if (oldById.has(item.clip.id)) keptIds.add(item.clip.id);
  }

  const links: ClipLink[] = [];

  const pushLink = (o: IndexedClip, n: IndexedClip) => {
    if (o.clip.sourcePath !== n.clip.sourcePath) return;
    if (Boolean(o.clip.reversedFrom) !== Boolean(n.clip.reversedFrom)) return;
    const srcLo = Math.max(o.clip.start, n.clip.start);
    const srcHi = Math.min(o.clip.end, n.clip.end);
    if (srcHi - srcLo <= EPS) return;

    const oldOverlapStart = o.outStart + sourceToOutputOffset(o.clip, srcLo);
    const oldOverlapEnd = o.outStart + sourceToOutputOffset(o.clip, srcHi);
    const newOverlapStart = n.outStart + sourceToOutputOffset(n.clip, srcLo);
    const newOverlapEnd = n.outStart + sourceToOutputOffset(n.clip, srcHi);
    if (newOverlapEnd - newOverlapStart <= EPS) return;

    links.push({
      oldClip: o.clip,
      newClip: n.clip,
      oldOutStart: o.outStart,
      oldOutEnd: o.outEnd,
      newOutStart: n.outStart,
      newOutEnd: n.outEnd,
      srcLo,
      srcHi,
      oldOverlapStart,
      oldOverlapEnd,
      newOverlapStart,
      newOverlapEnd,
      sameFraming: sameFramingOver(o.clip, n.clip, srcLo, srcHi),
      sameSpeed: sameSpeedOver(o.clip, n.clip, srcLo, srcHi),
      flipChanged: Boolean(o.clip.flipHorizontal) !== Boolean(n.clip.flipHorizontal),
    });
  };

  for (const n of newIndexed) {
    const exact = oldById.get(n.clip.id);
    if (exact) {
      pushLink(exact, n);
      continue;
    }
    // Split / cut piece with a new id: match against old clips from the same source, preferring
    // clips that were replaced (split/trimmed) rather than untouched duplicates.
    const candidates = oldIndexed.filter(
      (o) =>
        o.clip.sourcePath === n.clip.sourcePath &&
        Boolean(o.clip.reversedFrom) === Boolean(n.clip.reversedFrom) &&
        Math.min(o.clip.end, n.clip.end) - Math.max(o.clip.start, n.clip.start) > EPS
    );
    const replaced = candidates.filter((o) => !keptIds.has(o.clip.id));
    const pool = replaced.length > 0 ? replaced : candidates;
    for (const o of pool) {
      pushLink(o, n);
    }
  }

  return links;
}

function mapBoxThroughAffines(
  cx: number,
  cy: number,
  w: number,
  h: number,
  mOld: FrameAffine,
  mNew: FrameAffine
): { cx: number; cy: number; w: number; h: number; scaleX: number; scaleY: number } {
  const axOld = Math.abs(mOld.ax) > 1e-6 ? mOld.ax : 1;
  const ayOld = Math.abs(mOld.ay) > 1e-6 ? mOld.ay : 1;
  const rx = mNew.ax / axOld;
  const ry = mNew.ay / ayOld;
  return {
    cx: rx * (cx - mOld.bx) + mNew.bx,
    cy: ry * (cy - mOld.by) + mNew.by,
    w: w * Math.abs(rx),
    h: h * Math.abs(ry),
    scaleX: Math.abs(rx),
    scaleY: Math.abs(ry),
  };
}

function isBoxVisible(cx: number, cy: number, w: number, h: number): boolean {
  return cx + w * 0.5 > -0.02 && cx - w * 0.5 < 1.02 && cy + h * 0.5 > -0.02 && cy - h * 0.5 < 1.02;
}

/**
 * Remaps a single `BlurOverlay` across all matching `(oldClip, newClip)` links.
 * - Drops portions falling into trimmed/deleted footage (no ghost blurs past timeline end!).
 * - Splits into per-clip pieces when a clip was split or given different framing.
 * - Transforms coordinates AND expands width/height to cover Ken Burns zoom so neither preview
 *   nor FFmpeg export (`blur_region_chain`, which uses constant per-blur `width`/`height` +
 *   keyframed `x`/`y`) ever leaves edges of an email/phone unblurred.
 */
function remapBlurOverlay(o: BlurOverlay, links: ClipLink[]): BlurOverlay[] {
  const matching = links.filter(
    (l) => Math.min(o.endTime, l.oldOverlapEnd) - Math.max(o.startTime, l.oldOverlapStart) > MIN_PIECE_SEC
  );
  if (matching.length === 0) return [];

  // Fast path: untouched single clip with identical framing, speed, and full coverage.
  if (matching.length === 1) {
    const l = matching[0];
    const coversWhole = o.startTime >= l.oldOverlapStart - 0.02 && o.endTime <= l.oldOverlapEnd + 0.02;
    if (coversWhole && l.sameFraming && l.sameSpeed) {
      const dt = l.newOverlapStart - l.oldOverlapStart;
      if (Math.abs(dt) < 1e-4) return [o];
      return [{ ...o, startTime: Math.max(0, o.startTime + dt), endTime: Math.max(0, o.endTime + dt) }];
    }
  }

  const pieces: BlurOverlay[] = [];
  for (let idx = 0; idx < matching.length; idx++) {
    const l = matching[idx];
    const segOldStart = Math.max(o.startTime, l.oldOverlapStart);
    const segOldEnd = Math.min(o.endTime, l.oldOverlapEnd);
    const srcStart = Math.max(l.srcLo, outputOffsetToSource(l.oldClip, segOldStart - l.oldOutStart));
    const srcEnd = Math.min(l.srcHi, outputOffsetToSource(l.oldClip, segOldEnd - l.oldOutStart));
    if (srcEnd - srcStart <= EPS) continue;

    const newStart = l.newOutStart + sourceToOutputOffset(l.newClip, srcStart);
    const newEnd = l.newOutStart + sourceToOutputOffset(l.newClip, srcEnd);
    const newDur = newEnd - newStart;
    if (newDur < MIN_PIECE_SEC) continue;

    const steps = Math.max(1, Math.ceil(newDur * REMAP_FPS));
    const sampled: { local: number; cx: number; cy: number; w: number; h: number }[] = [];
    let anyVisible = false;

    for (let k = 0; k <= steps; k++) {
      const local = Math.min(newDur, (k / steps) * newDur);
      const tNew = newStart + local;
      const src = outputOffsetToSource(l.newClip, tNew - l.newOutStart);
      const tOld = l.oldOutStart + sourceToOutputOffset(l.oldClip, src);
      const kf = keyframeStateAt(o.keyframes, tOld - o.startTime);
      const xOld = kf ? kf.x : o.x;
      const yOld = kf ? kf.y : o.y;
      const scOld = kf ? kf.scale : 1;
      const wOld = o.width * scOld;
      const hOld = o.height * scOld;
      const cxOld = xOld + o.width * 0.5;
      const cyOld = yOld + o.height * 0.5;

      const mOld = clipFrameAffine(l.oldClip, progressInClip(l.oldClip, src));
      const mNew = clipFrameAffine(l.newClip, progressInClip(l.newClip, src));
      const mapped = mapBoxThroughAffines(cxOld, cyOld, wOld, hOld, mOld, mNew);
      if (isBoxVisible(mapped.cx, mapped.cy, mapped.w, mapped.h)) anyVisible = true;
      sampled.push({ local, cx: mapped.cx, cy: mapped.cy, w: mapped.w, h: mapped.h });
    }

    if (!anyVisible || sampled.length === 0) continue;

    // Constant per-piece width/height sized to the max zoomed extent across this clip piece so
    // preview AND FFmpeg blur_region_chain cover 100% of the sensitive text on every frame.
    let maxW = 0;
    let maxH = 0;
    for (const s of sampled) {
      if (s.w > maxW) maxW = s.w;
      if (s.h > maxH) maxH = s.h;
    }
    const width = Math.min(1, Math.max(0.005, maxW));
    const height = Math.min(1, Math.max(0.005, maxH));

    const baked: OverlayKeyframe[] = sampled.map((s) => ({
      time: s.local,
      x: s.cx - width * 0.5,
      y: s.cy - height * 0.5,
      scale: 1,
      opacity: 1,
      easing: "linear",
    }));

    const simplified = simplifyTimed(baked, (k) => [k.x * 1920, k.y * 1080], REMAP_TOLERANCE_PX);
    const stationary =
      simplified.length <= 2 &&
      Math.abs(simplified[0].x - simplified[simplified.length - 1].x) * 1920 < 0.5 &&
      Math.abs(simplified[0].y - simplified[simplified.length - 1].y) * 1080 < 0.5;

    pieces.push({
      ...o,
      id: pieces.length === 0 ? o.id : crypto.randomUUID(),
      x: simplified[0].x,
      y: simplified[0].y,
      width,
      height,
      rotation: l.flipChanged && o.rotation ? -o.rotation : o.rotation,
      keyframes: stationary ? undefined : simplified,
      startTime: newStart,
      endTime: newEnd,
    });
  }

  return pieces;
}

/**
 * Remaps any spatially-anchored overlay that supports keyframed scale + rotation
 * (tracked TextOverlay, tracked/redaction ImageOverlay, tracked PipOverlay).
 */
function remapAnchoredScalableOverlay<
  T extends {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
    startTime: number;
    endTime: number;
    keyframes?: OverlayKeyframe[];
  }
>(o: T, links: ClipLink[]): T[] {
  const matching = links.filter(
    (l) => Math.min(o.endTime, l.oldOverlapEnd) - Math.max(o.startTime, l.oldOverlapStart) > MIN_PIECE_SEC
  );
  if (matching.length === 0) return [];

  if (matching.length === 1) {
    const l = matching[0];
    const coversWhole = o.startTime >= l.oldOverlapStart - 0.02 && o.endTime <= l.oldOverlapEnd + 0.02;
    if (coversWhole && l.sameFraming && l.sameSpeed) {
      const dt = l.newOverlapStart - l.oldOverlapStart;
      if (Math.abs(dt) < 1e-4) return [o];
      return [{ ...o, startTime: Math.max(0, o.startTime + dt), endTime: Math.max(0, o.endTime + dt) }];
    }
  }

  const pieces: T[] = [];
  for (const l of matching) {
    const segOldStart = Math.max(o.startTime, l.oldOverlapStart);
    const segOldEnd = Math.min(o.endTime, l.oldOverlapEnd);
    const srcStart = Math.max(l.srcLo, outputOffsetToSource(l.oldClip, segOldStart - l.oldOutStart));
    const srcEnd = Math.min(l.srcHi, outputOffsetToSource(l.oldClip, segOldEnd - l.oldOutStart));
    if (srcEnd - srcStart <= EPS) continue;

    const newStart = l.newOutStart + sourceToOutputOffset(l.newClip, srcStart);
    const newEnd = l.newOutStart + sourceToOutputOffset(l.newClip, srcEnd);
    const newDur = newEnd - newStart;
    if (newDur < MIN_PIECE_SEC) continue;

    const steps = Math.max(1, Math.ceil(newDur * REMAP_FPS));
    const baked: OverlayKeyframe[] = [];
    let anyVisible = false;

    for (let k = 0; k <= steps; k++) {
      const local = Math.min(newDur, (k / steps) * newDur);
      const tNew = newStart + local;
      const src = outputOffsetToSource(l.newClip, tNew - l.newOutStart);
      const tOld = l.oldOutStart + sourceToOutputOffset(l.oldClip, src);
      const kf = keyframeStateAt(o.keyframes, tOld - o.startTime);
      const xOld = kf ? kf.x : o.x;
      const yOld = kf ? kf.y : o.y;
      const scOld = kf ? kf.scale : 1;
      const opOld = kf ? kf.opacity : 1;
      const rotOld = kf ? kf.rotation : 0;
      const cxOld = xOld + o.width * 0.5;
      const cyOld = yOld + o.height * 0.5;

      const mOld = clipFrameAffine(l.oldClip, progressInClip(l.oldClip, src));
      const mNew = clipFrameAffine(l.newClip, progressInClip(l.newClip, src));
      const mapped = mapBoxThroughAffines(cxOld, cyOld, o.width * scOld, o.height * scOld, mOld, mNew);
      if (isBoxVisible(mapped.cx, mapped.cy, mapped.w, mapped.h)) anyVisible = true;
      const newScale = scOld * 0.5 * (mapped.scaleX + mapped.scaleY);
      const newRot = l.flipChanged ? -rotOld : rotOld;

      baked.push({
        time: local,
        x: mapped.cx - o.width * 0.5,
        y: mapped.cy - o.height * 0.5,
        scale: Math.max(0.05, newScale),
        opacity: opOld,
        ...(Math.abs(newRot) > 0.05 ? { rotation: Math.round(newRot * 100) / 100 } : {}),
        easing: "linear",
      });
    }

    if (!anyVisible || baked.length === 0) continue;

    const halfDiag = Math.max(o.width * 1920, o.height * 1080) * 0.5;
    const simplified = simplifyTimed(
      baked,
      (k) => [k.x * 1920, k.y * 1080, k.scale * halfDiag, ((k.rotation ?? 0) * Math.PI) / 180 * halfDiag, k.opacity * 64],
      REMAP_TOLERANCE_PX
    );
    pieces.push({
      ...o,
      id: pieces.length === 0 ? o.id : crypto.randomUUID(),
      x: simplified[0].x,
      y: simplified[0].y,
      keyframes: simplified.length > 1 ? simplified : undefined,
      startTime: newStart,
      endTime: newEnd,
    });
  }

  return pieces;
}

/**
 * Remaps an unpinned editorial overlay (plain Title, Sticker, PiP, or Adjustment Layer) in time
 * only when the timeline shortens/shifts, clamping cleanly to the new timeline duration so no
 * overlay floats past the end of the video.
 */
function remapUnpinnedTime<T extends { startTime: number; endTime: number }>(
  o: T,
  links: ClipLink[],
  newTotalDur: number
): T | null {
  if (newTotalDur <= MIN_PIECE_SEC) return null;
  // Find the link containing this overlay's startTime (or nearest predecessor).
  const anchorLink =
    links.find((l) => o.startTime >= l.oldOverlapStart - 0.02 && o.startTime <= l.oldOverlapEnd + 0.02) ??
    links.find((l) => l.oldOverlapEnd > o.startTime);

  let nextStart = o.startTime;
  let nextEnd = o.endTime;
  if (anchorLink) {
    const dt = anchorLink.newOverlapStart - anchorLink.oldOverlapStart;
    nextStart = Math.max(0, o.startTime + dt);
    const dur = Math.max(MIN_PIECE_SEC, o.endTime - o.startTime);
    nextEnd = Math.min(newTotalDur, nextStart + dur);
  } else {
    nextStart = Math.min(o.startTime, Math.max(0, newTotalDur - MIN_PIECE_SEC));
    nextEnd = Math.min(newTotalDur, o.endTime);
  }
  if (nextEnd - nextStart < MIN_PIECE_SEC) return null;
  if (Math.abs(nextStart - o.startTime) < 1e-4 && Math.abs(nextEnd - o.endTime) < 1e-4) return o;
  return { ...o, startTime: nextStart, endTime: nextEnd };
}

/**
 * Remaps reusable `MotionTrackAsset` samples through the same source-time + affine transform so
 * saved project tracks stay accurate after beat-cuts, auto-zooms, crops, or silence trims.
 */
function remapMotionTrackAsset(track: MotionTrackAsset, links: ClipLink[]): MotionTrackAsset | null {
  const matching = links.filter(
    (l) =>
      l.oldClip.sourcePath === track.sourcePath &&
      Math.min(track.outEnd, l.oldOverlapEnd) - Math.max(track.outStart, l.oldOverlapStart) > MIN_PIECE_SEC
  );
  if (matching.length === 0) return null;

  const nextSamples: MotionTrackSample[] = [];
  for (const s of track.samples) {
    const l = matching.find((m) => s.t >= m.oldOverlapStart - 0.02 && s.t <= m.oldOverlapEnd + 0.02);
    if (!l) continue;
    const src = outputOffsetToSource(l.oldClip, s.t - l.oldOutStart);
    if (src < l.srcLo - 0.02 || src > l.srcHi + 0.02) continue;
    const tNew = l.newOutStart + sourceToOutputOffset(l.newClip, src);
    const mOld = clipFrameAffine(l.oldClip, progressInClip(l.oldClip, src));
    const mNew = clipFrameAffine(l.newClip, progressInClip(l.newClip, src));
    const mapped = mapBoxThroughAffines(s.cx, s.cy, s.w, s.h, mOld, mNew);
    nextSamples.push({
      t: tNew,
      cx: mapped.cx,
      cy: mapped.cy,
      w: mapped.w,
      h: mapped.h,
      r: l.flipChanged ? -s.r : s.r,
      c: s.c,
      lost: s.lost,
    });
  }
  if (nextSamples.length === 0) return null;
  nextSamples.sort((a, b) => a.t - b.t);
  const lostCount = nextSamples.filter((s) => s.lost).length;
  return {
    ...track,
    outStart: nextSamples[0].t,
    outEnd: nextSamples[nextSamples.length - 1].t,
    anchorTime: Math.max(nextSamples[0].t, Math.min(nextSamples[nextSamples.length - 1].t, track.anchorTime)),
    lostFraction: lostCount / nextSamples.length,
    samples: nextSamples,
    updatedAt: Date.now(),
  };
}

export interface RemapOverlaysInput {
  textOverlays: TextOverlay[];
  imageOverlays: ImageOverlay[];
  blurOverlays: BlurOverlay[];
  pipOverlays: PipOverlay[];
  adjustmentLayers: AdjustmentLayer[];
  motionTracks?: MotionTrackAsset[];
}

export interface RemapOverlaysOutput {
  textOverlays: TextOverlay[];
  imageOverlays: ImageOverlay[];
  blurOverlays: BlurOverlay[];
  pipOverlays: PipOverlay[];
  adjustmentLayers: AdjustmentLayer[];
  motionTracks: MotionTrackAsset[];
}

/**
 * Remaps all overlays & reusable motion tracks from `oldClips` to `newClips`:
 * - Video-anchored layers (ALL blur overlays, Find & Hide covers, and motion-tracked text/image/
 *   PiP/adjustment layers + MotionTrackAssets) follow both source-time changes AND clip spatial
 *   framing changes (Ken Burns, crop, flipHorizontal, clip keyframes).
 * - Unpinned layers follow timeline duration/shift cleanly when `shiftUnpinnedTime` is true.
 */
export function remapOverlaysForClipChanges(
  oldClips: Clip[],
  newClips: Clip[],
  layers: RemapOverlaysInput,
  options?: { shiftUnpinnedTime?: boolean }
): Partial<RemapOverlaysOutput> {
  if (oldClips.length === 0 || newClips.length === 0) return {};
  const hasAnything =
    layers.blurOverlays.length > 0 ||
    layers.textOverlays.length > 0 ||
    layers.imageOverlays.length > 0 ||
    layers.pipOverlays.length > 0 ||
    layers.adjustmentLayers.length > 0 ||
    (layers.motionTracks?.length ?? 0) > 0;
  if (!hasAnything) return {};

  const oldIndexed = indexClips(oldClips);
  const newIndexed = indexClips(newClips);
  const links = buildClipLinks(oldIndexed, newIndexed);
  const newTotalDur = newIndexed.length > 0 ? newIndexed[newIndexed.length - 1].outEnd : 0;
  const shiftUnpinned = options?.shiftUnpinnedTime ?? true;

  // Quick check: did any clip actually change timing or framing?
  const anythingChanged =
    oldIndexed.length !== newIndexed.length ||
    links.some(
      (l) =>
        !l.sameFraming ||
        !l.sameSpeed ||
        Math.abs(l.newOverlapStart - l.oldOverlapStart) > 1e-4 ||
        Math.abs(l.newOverlapEnd - l.oldOverlapEnd) > 1e-4 ||
        Math.abs(l.oldOutEnd - l.oldOutStart - (l.newOutEnd - l.newOutStart)) > 1e-4
    );
  if (!anythingChanged) return {};

  const blurOverlays = layers.blurOverlays.flatMap((o) => remapBlurOverlay(o, links));

  const textOverlays = layers.textOverlays.flatMap((o) => {
    if (o.track) return remapAnchoredScalableOverlay(o, links);
    if (!shiftUnpinned) return [o];
    const shifted = remapUnpinnedTime(o, links, newTotalDur);
    return shifted ? [shifted] : [];
  });

  const imageOverlays = layers.imageOverlays.flatMap((o) => {
    if (o.track || o.sourceAnchored) return remapAnchoredScalableOverlay(o, links);
    if (!shiftUnpinned) return [o];
    const shifted = remapUnpinnedTime(o, links, newTotalDur);
    return shifted ? [shifted] : [];
  });

  const pipOverlays = layers.pipOverlays.flatMap((o) => {
    if (o.motionTrack) return remapAnchoredScalableOverlay(o, links);
    if (!shiftUnpinned) return [o];
    const shifted = remapUnpinnedTime(o, links, newTotalDur);
    return shifted ? [shifted] : [];
  });

  const adjustmentLayers = layers.adjustmentLayers.flatMap((a) => {
    if (a.region?.track) {
      const proxy = {
        id: a.id,
        x: a.region.x,
        y: a.region.y,
        width: a.region.width,
        height: a.region.height,
        startTime: a.startTime,
        endTime: a.endTime,
        keyframes: a.region.keyframes,
      };
      return remapAnchoredScalableOverlay(proxy, links).map((p, idx) => ({
        ...a,
        id: idx === 0 ? a.id : crypto.randomUUID(),
        startTime: p.startTime,
        endTime: p.endTime,
        region: {
          ...a.region!,
          x: p.x,
          y: p.y,
          keyframes: p.keyframes,
        },
      }));
    }
    if (!shiftUnpinned) return [a];
    const shifted = remapUnpinnedTime(a, links, newTotalDur);
    return shifted ? [shifted] : [];
  });

  const motionTracks = (layers.motionTracks ?? [])
    .map((t) => remapMotionTrackAsset(t, links))
    .filter((t): t is MotionTrackAsset => t !== null);

  return {
    blurOverlays,
    textOverlays,
    imageOverlays,
    pipOverlays,
    adjustmentLayers,
    motionTracks,
  };
}
