// utils/subjectCutoutFx.ts
//
// 1-Click AI Subject Cutout & Flash FX Engine for Briefcast.
//
// Recreates viral CapCut / After Effects subject-cutout transitions & emphasis FX 100% offline:
//   1. Grabs the exact target video frame (`extract_frame_still` in Rust).
//   2. Segments the person/subject into a transparent PNG via local RVM ONNX (`removeImageBackground`).
//   3. Synthesizes razor-sharp alpha silhouettes, multi-ring outlines, neon halos, ghost echoes,
//      chromatic RGB splits, vinyl sticker borders, and subject-centered radiant light bursts on
//      an offscreen HTML5 canvas.
//   4. Plans timed `ImageOverlay` layers + optional spotlight `AdjustmentLayer` + `fadewhite` /
//      `lightleak` cut transition + camera-flash/whoosh SFX — committed in ONE atomic undo step
//      with 100% live preview and FFmpeg export parity.

import { invoke } from "@tauri-apps/api/core";
import { removeImageBackground } from "./backgroundRemoval";
import { clipOutputDuration, outputOffsetToSource } from "./clipTiming";
import { makeAdjustmentLayer } from "./adjustmentLayers";
import {
  AdjustmentLayer,
  Clip,
  ClipTransitionIn,
  ImageOverlay,
  isImageClipPath,
} from "./videoEditTypes";

export type SubjectCutoutFxPresetId =
  | "white-silhouette-flash"
  | "double-strobe-flash"
  | "neon-aura-cutout"
  | "ghost-echo-split"
  | "comic-sticker-pop"
  | "spotlight-outline"
  | "chromatic-split"
  | "holy-halo-glow";

export type SubjectCutoutFxMode = "cut" | "playhead";

export interface SubjectCutoutFxPreset {
  id: SubjectCutoutFxPresetId;
  label: string;
  shortLabel: string;
  category: "transition" | "accent";
  description: string;
  defaultColor: string;
  secondaryColor?: string;
  defaultDurationSec: number;
  defaultThickness: "thin" | "medium" | "bold";
  defaultGlow: "crisp" | "soft" | "intense";
  defaultTransition: ClipTransitionIn["type"] | null;
  defaultCutSound: string;
  badge: string;
  accentGradient: string;
}

export const SUBJECT_CUTOUT_FX_PRESETS: SubjectCutoutFxPreset[] = [
  {
    id: "white-silhouette-flash",
    label: "White Silhouette Flash",
    shortLabel: "White Flash",
    category: "transition",
    description: "Solid white subject flash -> crisp white outline -> full-screen camera flash into the live clip.",
    defaultColor: "#ffffff",
    defaultDurationSec: 0.36,
    defaultThickness: "medium",
    defaultGlow: "soft",
    defaultTransition: "fadewhite",
    defaultCutSound: "builtin:flash",
    badge: "Viral",
    accentGradient: "from-white/90 via-sky-100/80 to-white/60",
  },
  {
    id: "double-strobe-flash",
    label: "Double Strobe Flash",
    shortLabel: "Double Strobe",
    category: "transition",
    description: "High-energy 2-beat silhouette strobe with punch zoom & flash impact on the cut.",
    defaultColor: "#ffffff",
    defaultDurationSec: 0.48,
    defaultThickness: "medium",
    defaultGlow: "intense",
    defaultTransition: "fadewhite",
    defaultCutSound: "builtin:flash",
    badge: "Hype",
    accentGradient: "from-amber-200 via-white to-sky-200",
  },
  {
    id: "neon-aura-cutout",
    label: "Neon Aura Cutout",
    shortLabel: "Neon Aura",
    category: "transition",
    description: "Luminous neon silhouette pulse -> double-ring white+neon outline pop into light-leak cut.",
    defaultColor: "#38bdf8",
    secondaryColor: "#ffffff",
    defaultDurationSec: 0.42,
    defaultThickness: "medium",
    defaultGlow: "intense",
    defaultTransition: "lightleak",
    defaultCutSound: "builtin:whoosh",
    badge: "Glow",
    accentGradient: "from-cyan-400 via-sky-400 to-indigo-400",
  },
  {
    id: "ghost-echo-split",
    label: "Ghost Echo Split",
    shortLabel: "Ghost Split",
    category: "transition",
    description: "Left & right translucent clone echoes snap into the centered outlined subject on the cut.",
    defaultColor: "#ffffff",
    defaultDurationSec: 0.44,
    defaultThickness: "medium",
    defaultGlow: "soft",
    defaultTransition: "fadewhite",
    defaultCutSound: "builtin:whoosh",
    badge: "Clone",
    accentGradient: "from-violet-400 via-fuchsia-300 to-white",
  },
  {
    id: "comic-sticker-pop",
    label: "Sticker Cutout Pop",
    shortLabel: "Sticker Pop",
    category: "transition",
    description: "Bold vinyl die-cut white border + shadow pops onto screen before snapping live.",
    defaultColor: "#ffffff",
    defaultDurationSec: 0.38,
    defaultThickness: "bold",
    defaultGlow: "crisp",
    defaultTransition: "fadewhite",
    defaultCutSound: "builtin:pop",
    badge: "Creator",
    accentGradient: "from-amber-300 via-yellow-200 to-white",
  },
  {
    id: "spotlight-outline",
    label: "Spotlight Dim + Outline",
    shortLabel: "Spotlight",
    category: "accent",
    description: "Dims & softly blurs the background while the speaker pops out with a crisp glowing outline.",
    defaultColor: "#ffffff",
    defaultDurationSec: 1.2,
    defaultThickness: "medium",
    defaultGlow: "soft",
    defaultTransition: null,
    defaultCutSound: "builtin:pop",
    badge: "Focus",
    accentGradient: "from-slate-200 via-blue-200 to-indigo-400",
  },
  {
    id: "chromatic-split",
    label: "RGB Chromatic Split",
    shortLabel: "RGB Split",
    category: "accent",
    description: "Offset Cyan & Magenta glitch silhouettes behind a sharp outlined cutout of the subject.",
    defaultColor: "#22d3ee",
    secondaryColor: "#f43f5e",
    defaultDurationSec: 0.9,
    defaultThickness: "thin",
    defaultGlow: "soft",
    defaultTransition: null,
    defaultCutSound: "builtin:whoosh",
    badge: "Glitch",
    accentGradient: "from-cyan-400 via-white to-rose-500",
  },
  {
    id: "holy-halo-glow",
    label: "Radiant Halo Glow",
    shortLabel: "Halo Glow",
    category: "accent",
    description: "Warm radial light burst centered behind the speaker with luminous rim glow & shine sweep.",
    defaultColor: "#fde68a",
    secondaryColor: "#ffffff",
    defaultDurationSec: 1.35,
    defaultThickness: "medium",
    defaultGlow: "intense",
    defaultTransition: null,
    defaultCutSound: "builtin:sparkle",
    badge: "Sermon",
    accentGradient: "from-amber-300 via-yellow-100 to-orange-300",
  },
];

export const SUBJECT_FX_COLOR_SWATCHES: { label: string; hex: string }[] = [
  { label: "Pure White", hex: "#ffffff" },
  { label: "Warm Gold", hex: "#fde047" },
  { label: "Electric Cyan", hex: "#38bdf8" },
  { label: "Neon Pink", hex: "#f472b6" },
  { label: "Emerald", hex: "#34d399" },
  { label: "Violet", hex: "#a78bfa" },
];

export interface SubjectCutoutFxOptions {
  presetId: SubjectCutoutFxPresetId;
  mode: SubjectCutoutFxMode;
  color: string;
  thickness: "thin" | "medium" | "bold";
  glow: "crisp" | "soft" | "intense";
  durationSec: number;
  includeFlashTransition: boolean;
  includeCutSound: boolean;
}

export interface SubjectCutoutTarget {
  mode: SubjectCutoutFxMode;
  clipIndex: number;
  clip: Clip;
  /** Output timeline time where the cut occurs (for "cut") or playhead sits (for "playhead"). */
  anchorOutputTime: number;
  /** Maximum available lead-in seconds before the cut (outgoing clip length). */
  maxLeadInSec: number;
  /** Remaining timeline duration from anchorOutputTime to end of timeline. */
  maxAfterSec: number;
  /** Source timestamp inside `clip.sourcePath` to extract the still frame from. */
  sourceTime: number;
}

export interface SubjectCutoutFxPlan {
  images: ImageOverlay[];
  adjustments: AdjustmentLayer[];
  transitionClipId?: string;
  transitionIn?: ClipTransitionIn;
  cutSoundClipId?: string;
  cutSound?: string;
  enableCutSounds?: boolean;
}

export interface AlphaBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centerX: number;
  centerY: number;
  coverage: number;
}

const MAX_FX_CANVAS_EDGE = 1280;

export function getSubjectCutoutPreset(id: SubjectCutoutFxPresetId): SubjectCutoutFxPreset {
  return SUBJECT_CUTOUT_FX_PRESETS.find((p) => p.id === id) ?? SUBJECT_CUTOUT_FX_PRESETS[0];
}

/**
 * Resolves which clip & source timestamp should be segmented for either:
 * - `mode === "cut"`: the incoming clip at `preferredClipIndex` (falling back to the nearest cut
 *   to `playheadTime`, or clip index 1 when there are 2+ clips).
 * - `mode === "playhead"`: whichever clip is under `playheadTime`.
 */
export function resolveSubjectCutoutTarget(
  clips: readonly Clip[],
  mode: SubjectCutoutFxMode,
  playheadTime: number,
  preferredClipId?: string | null
): SubjectCutoutTarget | null {
  if (clips.length === 0) return null;

  const timings: { clip: Clip; index: number; start: number; end: number; dur: number }[] = [];
  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const dur = clipOutputDuration(clips[i]);
    timings.push({ clip: clips[i], index: i, start: cursor, end: cursor + dur, dur });
    cursor += dur;
  }
  const totalDur = cursor;

  if (mode === "cut") {
    if (clips.length < 2) return null;
    let chosenIdx = -1;
    if (preferredClipId) {
      const idx = clips.findIndex((c) => c.id === preferredClipId);
      if (idx >= 1) chosenIdx = idx;
      else if (idx === 0 && clips.length >= 2) chosenIdx = 1;
    }
    if (chosenIdx < 1) {
      // Pick the cut boundary closest to the current playhead.
      let bestDist = Infinity;
      for (let i = 1; i < timings.length; i++) {
        const dist = Math.abs(timings[i].start - playheadTime);
        if (dist < bestDist) {
          bestDist = dist;
          chosenIdx = i;
        }
      }
    }
    if (chosenIdx < 1) chosenIdx = 1;
    const incoming = timings[chosenIdx];
    const outgoing = timings[chosenIdx - 1];
    // Sample 40ms into the incoming clip so ffmpeg never lands on a stale keyframe boundary.
    const sampleOffset = Math.min(0.04, Math.max(0, (incoming.clip.end - incoming.clip.start) * 0.1));
    return {
      mode: "cut",
      clipIndex: chosenIdx,
      clip: incoming.clip,
      anchorOutputTime: incoming.start,
      maxLeadInSec: Math.max(0.08, outgoing.dur * 0.85),
      maxAfterSec: Math.max(0.08, totalDur - incoming.start),
      sourceTime: incoming.clip.start + sampleOffset,
    };
  }

  // Playhead accent mode: find clip covering playheadTime (clamped inside timeline).
  const clamped = Math.max(0, Math.min(totalDur, playheadTime));
  let hit = timings.find((t) => clamped >= t.start - 1e-4 && clamped <= t.end + 1e-4) ?? timings[timings.length - 1];
  if (!hit) return null;
  const localOut = Math.max(0, Math.min(hit.dur, clamped - hit.start));
  const rawSource = outputOffsetToSource(hit.clip, localOut);
  const sourceTime = Math.max(hit.clip.start, Math.min(hit.clip.end - 0.02, rawSource));
  return {
    mode: "playhead",
    clipIndex: hit.index,
    clip: hit.clip,
    anchorOutputTime: clamped,
    maxLeadInSec: Math.max(0, clamped),
    maxAfterSec: Math.max(0.12, totalDur - clamped),
    sourceTime,
  };
}

/** Scans RGBA pixel data to locate the subject's non-transparent bounding box & centroid. */
export function computeAlphaBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold = 32
): AlphaBounds | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  let count = 0;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[rowOff + x * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }
  if (count === 0) return null;
  return {
    minX,
    minY,
    maxX,
    maxY,
    centerX: sumX / count,
    centerY: sumY / count,
    coverage: count / (width * height),
  };
}

function thicknessPxFor(height: number, thickness: "thin" | "medium" | "bold"): number {
  const scale = height / 1080;
  const base = thickness === "thin" ? 3.5 : thickness === "bold" ? 11 : 6.5;
  return Math.max(2, base * scale);
}

function glowPxFor(height: number, glow: "crisp" | "soft" | "intense"): number {
  if (glow === "crisp") return 0;
  const scale = height / 1080;
  const base = glow === "intense" ? 26 : 12;
  return Math.max(4, base * scale);
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("2D canvas unavailable");
  return [c, ctx];
}

function makeTintedSilhouette(
  source: HTMLCanvasElement,
  color: string
): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(source.width, source.height);
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.globalCompositeOperation = "source-over";
  return c;
}

/** Draws a smooth circular alpha-dilated outline ring around `silhouette` at `radiusPx`. */
function drawDilatedRing(
  ctx: CanvasRenderingContext2D,
  silhouette: HTMLCanvasElement,
  radiusPx: number,
  steps = 24
): void {
  if (radiusPx <= 0.5) {
    ctx.drawImage(silhouette, 0, 0);
    return;
  }
  const drawAtRadius = (r: number, n: number) => {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ctx.drawImage(silhouette, Math.cos(a) * r, Math.sin(a) * r);
    }
  };
  if (radiusPx > 5) {
    drawAtRadius(radiusPx * 0.52, Math.max(12, Math.round(steps / 2)));
  }
  drawAtRadius(radiusPx, steps);
}

function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace("#", "").trim();
  if (cleaned.length === 3) {
    const r = parseInt(cleaned[0] + cleaned[0], 16);
    const g = parseInt(cleaned[1] + cleaned[1], 16);
    const b = parseInt(cleaned[2] + cleaned[2], 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  if (cleaned.length === 6) {
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return `rgba(255,255,255,${alpha})`;
}

export interface RenderedCutoutLayers {
  silhouetteDataUrl: string;
  outlinedDataUrl: string;
  echoLeftDataUrl?: string;
  echoRightDataUrl?: string;
}

/**
 * Loads the transparent AI cutout PNG and synthesizes the tailored silhouette, outline, glow,
 * sticker, chromatic split, or radiant halo PNG data URLs for the chosen preset.
 */
export async function synthesizeCutoutFxLayers(
  cutoutDataUrl: string,
  options: SubjectCutoutFxOptions
): Promise<RenderedCutoutLayers> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Couldn't decode AI cutout image."));
    el.src = cutoutDataUrl;
  });

  const scale = Math.min(1, MAX_FX_CANVAS_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(2, Math.round(img.naturalWidth * scale));
  const h = Math.max(2, Math.round(img.naturalHeight * scale));

  const [baseCanvas, baseCtx] = makeCanvas(w, h);
  baseCtx.drawImage(img, 0, 0, w, h);

  const imgData = baseCtx.getImageData(0, 0, w, h);
  const bounds = computeAlphaBounds(imgData.data, w, h);
  if (!bounds || bounds.coverage < 0.004) {
    throw new Error("No clear subject was detected in that frame. Try a frame where the person is clearly visible.");
  }

  const preset = getSubjectCutoutPreset(options.presetId);
  const strokePx = thicknessPxFor(h, options.thickness);
  const glowPx = glowPxFor(h, options.glow);
  const mainColor = options.color || preset.defaultColor;

  // 1. Solid glowing silhouette PNG (used for the initial flash pop & strobe beats).
  const silColor = options.presetId === "white-silhouette-flash" || options.presetId === "double-strobe-flash"
    ? mainColor
    : mainColor;
  const rawSil = makeTintedSilhouette(baseCanvas, silColor);
  const [silOut, silOutCtx] = makeCanvas(w, h);
  if (glowPx > 0) {
    silOutCtx.save();
    silOutCtx.shadowColor = silColor;
    silOutCtx.shadowBlur = glowPx * 1.15;
    silOutCtx.drawImage(rawSil, 0, 0);
    silOutCtx.restore();
  }
  // Slightly expand the silhouette by ~1.5px so it feels bright & luminous like a camera flash.
  drawDilatedRing(silOutCtx, rawSil, Math.max(1.5, strokePx * 0.28), 16);
  const silhouetteDataUrl = silOut.toDataURL("image/png");

  // 2. Preset-specific outlined / stylized subject cutout PNG.
  const [outCanvas, outCtx] = makeCanvas(w, h);

  if (options.presetId === "neon-aura-cutout") {
    const outerRing = makeTintedSilhouette(baseCanvas, mainColor);
    const innerCore = makeTintedSilhouette(baseCanvas, "#ffffff");
    outCtx.save();
    outCtx.shadowColor = mainColor;
    outCtx.shadowBlur = Math.max(16, glowPx * 1.35);
    drawDilatedRing(outCtx, outerRing, strokePx * 1.45, 24);
    outCtx.restore();
    drawDilatedRing(outCtx, innerCore, Math.max(2, strokePx * 0.65), 20);
    outCtx.drawImage(baseCanvas, 0, 0);
  } else if (options.presetId === "comic-sticker-pop") {
    const whiteSil = makeTintedSilhouette(baseCanvas, mainColor);
    const [borderLayer, borderCtx] = makeCanvas(w, h);
    drawDilatedRing(borderCtx, whiteSil, Math.max(strokePx * 1.55, h * 0.011), 28);
    // Crisp dark sticker drop shadow behind the thick white vinyl border.
    outCtx.save();
    outCtx.shadowColor = "rgba(0,0,0,0.62)";
    outCtx.shadowBlur = Math.max(10, h * 0.018);
    outCtx.shadowOffsetX = Math.round(h * 0.008);
    outCtx.shadowOffsetY = Math.round(h * 0.01);
    outCtx.drawImage(borderLayer, 0, 0);
    outCtx.restore();
    outCtx.drawImage(baseCanvas, 0, 0);
  } else if (options.presetId === "chromatic-split") {
    const cyanColor = mainColor === "#ffffff" ? "#22d3ee" : mainColor;
    const magColor = preset.secondaryColor ?? "#f43f5e";
    const cyanSil = makeTintedSilhouette(baseCanvas, cyanColor);
    const magSil = makeTintedSilhouette(baseCanvas, magColor);
    const whiteSil = makeTintedSilhouette(baseCanvas, "#ffffff");
    const shiftX = Math.max(6, Math.round(w * 0.016));
    const shiftY = Math.round(h * 0.004);
    outCtx.save();
    outCtx.globalAlpha = 0.82;
    outCtx.shadowColor = cyanColor;
    outCtx.shadowBlur = Math.max(8, glowPx);
    outCtx.drawImage(cyanSil, -shiftX, -shiftY);
    outCtx.shadowColor = magColor;
    outCtx.drawImage(magSil, shiftX, shiftY);
    outCtx.restore();
    drawDilatedRing(outCtx, whiteSil, Math.max(2, strokePx * 0.5), 18);
    outCtx.drawImage(baseCanvas, 0, 0);
  } else if (options.presetId === "holy-halo-glow") {
    // Subject-centered radiant light burst behind the speaker + luminous warm rim.
    const subjectW = Math.max(1, bounds.maxX - bounds.minX);
    const subjectH = Math.max(1, bounds.maxY - bounds.minY);
    const haloRadius = Math.max(subjectW, subjectH) * 0.72;
    const grad = outCtx.createRadialGradient(
      bounds.centerX,
      bounds.centerY - subjectH * 0.06,
      haloRadius * 0.06,
      bounds.centerX,
      bounds.centerY - subjectH * 0.06,
      haloRadius
    );
    grad.addColorStop(0, hexToRgba("#ffffff", 0.78));
    grad.addColorStop(0.32, hexToRgba(mainColor, 0.45));
    grad.addColorStop(0.68, hexToRgba(mainColor, 0.14));
    grad.addColorStop(1, hexToRgba(mainColor, 0));
    outCtx.fillStyle = grad;
    outCtx.fillRect(0, 0, w, h);

    const rimSil = makeTintedSilhouette(baseCanvas, "#ffffff");
    outCtx.save();
    outCtx.shadowColor = mainColor;
    outCtx.shadowBlur = Math.max(22, glowPx * 1.4);
    drawDilatedRing(outCtx, rimSil, Math.max(3, strokePx * 0.9), 24);
    outCtx.restore();
    outCtx.drawImage(baseCanvas, 0, 0);
  } else {
    // Classic White Silhouette Flash / Double Strobe / Ghost Echo / Spotlight Outline:
    // Crisp solid outline around the whole subject + optional soft luminous outer bloom.
    const outlineSil = makeTintedSilhouette(baseCanvas, mainColor);
    if (glowPx > 0) {
      outCtx.save();
      outCtx.shadowColor = mainColor;
      outCtx.shadowBlur = glowPx * 1.25;
      drawDilatedRing(outCtx, outlineSil, strokePx, 24);
      outCtx.restore();
    }
    drawDilatedRing(outCtx, outlineSil, strokePx, 24);
    outCtx.drawImage(baseCanvas, 0, 0);
  }

  const outlinedDataUrl = outCanvas.toDataURL("image/png");

  // 3. Optional left/right translucent clone echoes for Ghost Echo Split.
  let echoLeftDataUrl: string | undefined;
  let echoRightDataUrl: string | undefined;
  if (options.presetId === "ghost-echo-split") {
    const echoOffset = Math.max(12, Math.round(w * 0.055));
    const echoSil = makeTintedSilhouette(baseCanvas, mainColor);

    const [leftC, leftCtx] = makeCanvas(w, h);
    leftCtx.save();
    leftCtx.globalAlpha = 0.58;
    leftCtx.shadowColor = mainColor;
    leftCtx.shadowBlur = Math.max(10, glowPx);
    leftCtx.drawImage(echoSil, -echoOffset, 0);
    leftCtx.globalAlpha = 0.42;
    leftCtx.drawImage(baseCanvas, -echoOffset, 0);
    leftCtx.restore();
    echoLeftDataUrl = leftC.toDataURL("image/png");

    const [rightC, rightCtx] = makeCanvas(w, h);
    rightCtx.save();
    rightCtx.globalAlpha = 0.58;
    rightCtx.shadowColor = mainColor;
    rightCtx.shadowBlur = Math.max(10, glowPx);
    rightCtx.drawImage(echoSil, echoOffset, 0);
    rightCtx.globalAlpha = 0.42;
    rightCtx.drawImage(baseCanvas, echoOffset, 0);
    rightCtx.restore();
    echoRightDataUrl = rightC.toDataURL("image/png");
  }

  return { silhouetteDataUrl, outlinedDataUrl, echoLeftDataUrl, echoRightDataUrl };
}

function makeFullFrameImage(
  src: string,
  startTime: number,
  endTime: number,
  extra: Partial<ImageOverlay> = {}
): ImageOverlay {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    src,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    opacity: 1,
    startTime: Math.max(0, startTime),
    endTime: Math.max(startTime + 0.04, endTime),
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

/**
 * Pure, deterministic timeline planner: lays out the exact sequence of `ImageOverlay`s,
 * optional `AdjustmentLayer`, cut transition, and SFX for a given preset & target.
 */
export function planSubjectCutoutFx(
  target: SubjectCutoutTarget,
  layers: RenderedCutoutLayers,
  options: SubjectCutoutFxOptions
): SubjectCutoutFxPlan {
  const preset = getSubjectCutoutPreset(options.presetId);
  const flipH = target.clip.flipHorizontal ? true : undefined;
  const images: ImageOverlay[] = [];
  const adjustments: AdjustmentLayer[] = [];

  if (target.mode === "cut") {
    const lead = Math.max(0.14, Math.min(options.durationSec, target.maxLeadInSec));
    const cut = target.anchorOutputTime;
    const t0 = Math.max(0, cut - lead);

    if (options.presetId === "double-strobe-flash") {
      const t1 = t0 + lead * 0.22;
      const t2 = t0 + lead * 0.52;
      const t3 = t0 + lead * 0.74;
      images.push(
        makeFullFrameImage(layers.silhouetteDataUrl, t0, t1, { flipHorizontal: flipH }),
        makeFullFrameImage(layers.outlinedDataUrl, t1, t2, { flipHorizontal: flipH }),
        makeFullFrameImage(layers.silhouetteDataUrl, t2, t3, { flipHorizontal: flipH, animation: "pop" }),
        makeFullFrameImage(layers.outlinedDataUrl, t3, cut, { flipHorizontal: flipH })
      );
    } else if (options.presetId === "ghost-echo-split") {
      const tEchoEnd = t0 + lead * 0.55;
      const tCenterStart = t0 + lead * 0.32;
      if (layers.echoLeftDataUrl) {
        images.push(
          makeFullFrameImage(layers.echoLeftDataUrl, t0, tEchoEnd, {
            flipHorizontal: flipH,
            animation: "slide-right",
          })
        );
      }
      if (layers.echoRightDataUrl) {
        images.push(
          makeFullFrameImage(layers.echoRightDataUrl, t0 + lead * 0.08, tEchoEnd, {
            flipHorizontal: flipH,
            animation: "slide-left",
          })
        );
      }
      images.push(
        makeFullFrameImage(layers.outlinedDataUrl, tCenterStart, cut, {
          flipHorizontal: flipH,
          animation: "pop",
        })
      );
    } else if (options.presetId === "comic-sticker-pop") {
      const tSilEnd = t0 + lead * 0.24;
      images.push(
        makeFullFrameImage(layers.silhouetteDataUrl, t0, tSilEnd, { flipHorizontal: flipH, animation: "pop" }),
        makeFullFrameImage(layers.outlinedDataUrl, tSilEnd, cut, {
          flipHorizontal: flipH,
          animation: "pop",
          rotation: -1.5,
        })
      );
    } else if (options.presetId === "spotlight-outline") {
      adjustments.push(
        makeAdjustmentLayer(t0, cut, {
          placement: "under",
          brightness: 0.5,
          blur: 0.01,
          fadeIn: Math.min(0.1, lead * 0.3),
          fadeOut: 0.04,
        })
      );
      images.push(
        makeFullFrameImage(layers.outlinedDataUrl, t0, cut, { flipHorizontal: flipH, animation: "pop" })
      );
    } else if (options.presetId === "holy-halo-glow") {
      const tSilEnd = t0 + lead * 0.28;
      images.push(
        makeFullFrameImage(layers.silhouetteDataUrl, t0, tSilEnd, { flipHorizontal: flipH }),
        makeFullFrameImage(layers.outlinedDataUrl, tSilEnd, cut, {
          flipHorizontal: flipH,
          reveal: { style: "glare", seconds: Math.min(0.45, Math.max(0.18, cut - tSilEnd)), shineColor: options.color },
        })
      );
    } else {
      // White Silhouette Flash / Neon Aura / Chromatic Split on a cut:
      // Stage 1: Solid glowing silhouette flash -> Stage 2: Crisp outlined cutout right up to cut!
      const tSilEnd = t0 + lead * 0.32;
      images.push(
        makeFullFrameImage(layers.silhouetteDataUrl, t0, tSilEnd, { flipHorizontal: flipH }),
        makeFullFrameImage(layers.outlinedDataUrl, tSilEnd, cut, {
          flipHorizontal: flipH,
          animation: options.presetId === "neon-aura-cutout" ? "pop" : "none",
        })
      );
    }

    const plan: SubjectCutoutFxPlan = { images, adjustments };
    if (options.includeFlashTransition) {
      const transType = preset.defaultTransition ?? "fadewhite";
      const transDur = transType === "lightleak" ? 0.24 : 0.14;
      plan.transitionClipId = target.clip.id;
      plan.transitionIn = { type: transType, duration: transDur };
    }
    if (options.includeCutSound) {
      plan.cutSoundClipId = target.clip.id;
      plan.cutSound = preset.defaultCutSound;
      plan.enableCutSounds = true;
    }
    return plan;
  }

  // Playhead freeze-accent mode (works anywhere inside any clip, even single-clip timelines!).
  const dur = Math.max(0.25, Math.min(options.durationSec, target.maxAfterSec));
  const t0 = target.anchorOutputTime;
  const tEnd = t0 + dur;

  if (options.presetId === "spotlight-outline") {
    adjustments.push(
      makeAdjustmentLayer(t0, tEnd, {
        placement: "under",
        brightness: 0.46,
        contrast: 1.08,
        blur: 0.012,
        fadeIn: Math.min(0.16, dur * 0.2),
        fadeOut: Math.min(0.18, dur * 0.22),
      })
    );
    const silEnd = t0 + Math.min(0.1, dur * 0.15);
    images.push(
      makeFullFrameImage(layers.silhouetteDataUrl, t0, silEnd, { flipHorizontal: flipH }),
      makeFullFrameImage(layers.outlinedDataUrl, silEnd, tEnd, { flipHorizontal: flipH, animation: "pop" })
    );
  } else if (options.presetId === "holy-halo-glow") {
    const silEnd = t0 + Math.min(0.1, dur * 0.14);
    images.push(
      makeFullFrameImage(layers.silhouetteDataUrl, t0, silEnd, { flipHorizontal: flipH }),
      makeFullFrameImage(layers.outlinedDataUrl, silEnd, tEnd, {
        flipHorizontal: flipH,
        reveal: { style: "glare", seconds: Math.min(0.7, dur * 0.6), shineColor: options.color },
      })
    );
  } else if (options.presetId === "ghost-echo-split") {
    const tEchoEnd = t0 + Math.min(0.32, dur * 0.5);
    if (layers.echoLeftDataUrl) {
      images.push(makeFullFrameImage(layers.echoLeftDataUrl, t0, tEchoEnd, { flipHorizontal: flipH, animation: "slide-right" }));
    }
    if (layers.echoRightDataUrl) {
      images.push(makeFullFrameImage(layers.echoRightDataUrl, t0 + 0.05, tEchoEnd, { flipHorizontal: flipH, animation: "slide-left" }));
    }
    images.push(makeFullFrameImage(layers.outlinedDataUrl, t0 + 0.08, tEnd, { flipHorizontal: flipH, animation: "pop" }));
  } else if (options.presetId === "double-strobe-flash") {
    const s1 = t0 + Math.min(0.09, dur * 0.16);
    const s2 = s1 + Math.min(0.12, dur * 0.2);
    const s3 = s2 + Math.min(0.09, dur * 0.16);
    images.push(
      makeFullFrameImage(layers.silhouetteDataUrl, t0, s1, { flipHorizontal: flipH }),
      makeFullFrameImage(layers.outlinedDataUrl, s1, s2, { flipHorizontal: flipH }),
      makeFullFrameImage(layers.silhouetteDataUrl, s2, s3, { flipHorizontal: flipH, animation: "pop" }),
      makeFullFrameImage(layers.outlinedDataUrl, s3, tEnd, { flipHorizontal: flipH })
    );
  } else {
    const silEnd = t0 + Math.min(0.11, dur * 0.2);
    images.push(
      makeFullFrameImage(layers.silhouetteDataUrl, t0, silEnd, { flipHorizontal: flipH }),
      makeFullFrameImage(layers.outlinedDataUrl, silEnd, tEnd, {
        flipHorizontal: flipH,
        animation: options.presetId === "comic-sticker-pop" ? "pop" : "none",
        ...(options.presetId === "comic-sticker-pop" ? { rotation: -1.5 } : {}),
      })
    );
  }

  return { images, adjustments };
}

/**
 * Full end-to-end pipeline: extracts the exact still frame from Rust, runs local AI subject
 * cutout (downloading the 15 MB RVM engine automatically on first use if needed), synthesizes
 * the stylized PNG layers, and returns the ready-to-apply `SubjectCutoutFxPlan`.
 */
export async function generateSubjectCutoutFx(
  target: SubjectCutoutTarget,
  options: SubjectCutoutFxOptions,
  onStatus?: (message: string) => void
): Promise<SubjectCutoutFxPlan> {
  onStatus?.("Capturing exact video frame…");
  const framePath = isImageClipPath(target.clip.sourcePath)
    ? target.clip.sourcePath
    : await invoke<string>("extract_frame_still", {
        sourcePath: target.clip.sourcePath,
        time: target.sourceTime,
      });

  onStatus?.("Cutting out subject with local AI…");
  const cutoutDataUrl = await removeImageBackground(framePath, (p) => {
    onStatus?.(`Downloading AI Cutout engine (${Math.round(p * 100)}%)…`);
  });

  onStatus?.("Rendering silhouette & outline glow…");
  const layers = await synthesizeCutoutFxLayers(cutoutDataUrl, options);
  return planSubjectCutoutFx(target, layers, options);
}
