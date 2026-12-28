// utils/keyframes.ts
//
// Keyframed motion for text, image, and blur overlays: position, scale and opacity set at moments
// in the overlay's life, eased in between — including full Cubic-Bezier curves (with overshoot &
// anticipation headroom) matching After Effects / CSS cubic-bezier().
//
// One exact curve math shared by preview (VideoOverlayLayer, every frame) and export
// (keyframe_expr / keyframe_value in src-tauri/src/commands/conversion/video_export.rs), so
// every move looks identical on screen and in the rendered file.
//
// Times are seconds from the overlay's own start (so moving the overlay on the timeline moves its
// animation with it); x/y are the box's top-left as fractions of the frame, like the overlay's own
// x/y; scale is about the box's centre (1 = its normal size); opacity multiplies its own.

export type KeyframeEasing = "linear" | "ease" | "ease-in" | "ease-out" | "hold" | "bezier";

/**
 * Standard cubic-bezier control points `[x1, y1, x2, y2]` where:
 *   - `x1, x2` are clamped to `[0, 1]` (monotonic time axis)
 *   - `y1, y2` may go outside `[0, 1]` (e.g. `[-0.5, 1.5]`) for spring overshoot / anticipation
 */
export type CubicBezierPoints = [number, number, number, number];

export const DEFAULT_BEZIER: CubicBezierPoints = [0.16, 1, 0.3, 1];

export interface OverlayKeyframe {
  time: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  // Optional delta rotation in degrees around the box's centre (0 / undefined = unchanged).
  rotation?: number;
  // How motion eases from this keyframe to the next.
  easing: KeyframeEasing;
  // Custom cubic-bezier handles when `easing === "bezier"`.
  bezier?: CubicBezierPoints;
}

export const KEYFRAME_EASINGS: { value: KeyframeEasing; label: string }[] = [
  { value: "ease", label: "Smooth" },
  { value: "bezier", label: "Custom Curve" },
  { value: "linear", label: "Linear" },
  { value: "ease-in", label: "Ease in" },
  { value: "ease-out", label: "Ease out" },
  { value: "hold", label: "Hold" },
];

export interface BezierPreset {
  id: string;
  label: string;
  points: CubicBezierPoints;
  hint: string;
}

export const BEZIER_PRESETS: BezierPreset[] = [
  { id: "expo-out", label: "Expo Out", points: [0.16, 1, 0.3, 1], hint: "Crisp After Effects snappy settle" },
  { id: "snappy", label: "Snappy", points: [0.2, 0.9, 0.2, 1], hint: "Fast launch with gentle landing" },
  { id: "whip", label: "Whip", points: [0.85, 0, 0.15, 1], hint: "Dramatic mid-motion surge" },
  { id: "overshoot", label: "Overshoot", points: [0.34, 1.45, 0.64, 1], hint: "Springy pop past target" },
  { id: "anticipate", label: "Anticipate", points: [0.36, -0.35, 0.66, 1], hint: "Subtle pullback before launch" },
  { id: "smooth", label: "Smooth", points: [0.42, 0, 0.58, 1], hint: "Balanced S-curve ease-in-out" },
  { id: "linear", label: "Linear", points: [0, 0, 1, 1], hint: "Constant speed" },
];

// Two keyframes closer than this are the same moment (one frame at 30fps).
export const KEYFRAME_SNAP_SEC = 1 / 30;

export function clampBezierPoints(points: CubicBezierPoints): CubicBezierPoints {
  const clamp = (v: number, lo: number, hi: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000)) : lo;
  return [
    clamp(points[0], 0, 1),
    clamp(points[1], -0.6, 1.6),
    clamp(points[2], 0, 1),
    clamp(points[3], -0.6, 1.6),
  ];
}

/**
 * Exact cubic-bezier curve solver `y(p)` for `p in [0, 1]` using Newton-Raphson + bisection.
 * Mirrors `solve_cubic_bezier` in `src-tauri/src/commands/conversion/video_export.rs`.
 */
export function solveCubicBezier(p: number, points: CubicBezierPoints = DEFAULT_BEZIER): number {
  const x = Math.max(0, Math.min(1, p));
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = clampBezierPoints(points);
  if (x1 === y1 && x2 === y2) return x;

  const sampleX = (u: number) => ((1 - 3 * x2 + 3 * x1) * u + (3 * x2 - 6 * x1)) * u * u + 3 * x1 * u;
  const sampleDX = (u: number) => (3 * (1 - 3 * x2 + 3 * x1) * u + 2 * (3 * x2 - 6 * x1)) * u + 3 * x1;
  const sampleY = (u: number) => ((1 - 3 * y2 + 3 * y1) * u + (3 * y2 - 6 * y1)) * u * u + 3 * y1 * u;

  // Newton-Raphson refinement
  let u = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(u) - x;
    if (Math.abs(err) < 1e-6) return sampleY(u);
    const dx = sampleDX(u);
    if (Math.abs(dx) < 1e-6) break;
    u -= err / dx;
    if (u < 0 || u > 1) break;
  }

  // Guaranteed-convergent bisection fallback
  let lo = 0;
  let hi = 1;
  u = x;
  for (let i = 0; i < 20; i++) {
    const sx = sampleX(u);
    if (Math.abs(sx - x) < 1e-6) break;
    if (sx < x) lo = u;
    else hi = u;
    u = 0.5 * (lo + hi);
  }
  return sampleY(u);
}

export function easeKeyframe(
  easing: KeyframeEasing,
  p: number,
  bezier?: CubicBezierPoints
): number {
  const t = Math.max(0, Math.min(1, p));
  switch (easing) {
    case "ease":
      return t * t * (3 - 2 * t);
    case "ease-in":
      return t * t;
    case "ease-out":
      return 1 - (1 - t) * (1 - t);
    case "hold":
      return 0;
    case "bezier":
      return solveCubicBezier(t, bezier ?? DEFAULT_BEZIER);
    default:
      return t;
  }
}

export interface KeyframeState {
  x: number;
  y: number;
  scale: number;
  opacity: number;
  rotation: number;
}

// The animated state at `time` (seconds from the overlay's start), or null without keyframes.
export function keyframeStateAt(
  keyframes: OverlayKeyframe[] | undefined,
  time: number
): KeyframeState | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  const state = (k: OverlayKeyframe): KeyframeState => ({
    x: k.x,
    y: k.y,
    scale: k.scale,
    opacity: k.opacity,
    rotation: k.rotation ?? 0,
  });
  if (time <= sorted[0].time) return state(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (time >= last.time) return state(last);
  // The segment [a, b) containing `time` - guaranteed to exist past the two holds above.
  let i = 0;
  while (time >= sorted[i + 1].time) i++;
  const a = sorted[i];
  const b = sorted[i + 1];
  const e = easeKeyframe(a.easing, (time - a.time) / Math.max(1e-3, b.time - a.time), a.bezier);
  const mix = (u: number, v: number) => u + (v - u) * e;
  return {
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    scale: Math.max(0.02, mix(a.scale, b.scale)),
    opacity: Math.max(0, Math.min(1, mix(a.opacity, b.opacity))),
    rotation: mix(a.rotation ?? 0, b.rotation ?? 0),
  };
}

// Adds a keyframe, or replaces the one already at (about) that time - what moving or resizing a
// keyframed overlay at the playhead does.
export function upsertKeyframe(
  keyframes: OverlayKeyframe[] | undefined,
  keyframe: OverlayKeyframe
): OverlayKeyframe[] {
  const rest = (keyframes ?? []).filter((k) => Math.abs(k.time - keyframe.time) > KEYFRAME_SNAP_SEC);
  return [...rest, keyframe].sort((a, b) => a.time - b.time);
}

export function removeKeyframeAt(
  keyframes: OverlayKeyframe[] | undefined,
  time: number
): OverlayKeyframe[] {
  return (keyframes ?? []).filter((k) => Math.abs(k.time - time) > KEYFRAME_SNAP_SEC);
}

export function keyframeAt(
  keyframes: OverlayKeyframe[] | undefined,
  time: number
): OverlayKeyframe | undefined {
  return (keyframes ?? []).find((k) => Math.abs(k.time - time) <= KEYFRAME_SNAP_SEC);
}

export type MotionRecipeId = "pop-in" | "slide-up" | "zoom-punch" | "fade-drift";

/**
 * Generates a 1-click After-Effects-style Bezier keyframe sequence for any overlay.
 */
export function buildMotionRecipe(
  recipe: MotionRecipeId,
  base: { x: number; y: number },
  durationSec: number
): OverlayKeyframe[] {
  const dur = Math.max(0.6, durationSec);
  const intro = Math.min(0.45, dur * 0.35);
  const outroStart = Math.max(intro + 0.1, dur - Math.min(0.35, dur * 0.25));

  switch (recipe) {
    case "pop-in":
      return [
        { time: 0, x: base.x, y: base.y, scale: 0.55, opacity: 0, easing: "bezier", bezier: [0.34, 1.45, 0.64, 1] },
        { time: intro, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "hold" },
        { time: outroStart, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "bezier", bezier: [0.42, 0, 1, 1] },
        { time: dur, x: base.x, y: base.y, scale: 0.85, opacity: 0, easing: "linear" },
      ];
    case "slide-up":
      return [
        { time: 0, x: base.x, y: Math.min(0.95, base.y + 0.08), scale: 0.96, opacity: 0, easing: "bezier", bezier: [0.16, 1, 0.3, 1] },
        { time: intro, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "hold" },
        { time: outroStart, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "bezier", bezier: [0.42, 0, 1, 1] },
        { time: dur, x: base.x, y: Math.max(0, base.y - 0.04), scale: 0.98, opacity: 0, easing: "linear" },
      ];
    case "zoom-punch":
      return [
        { time: 0, x: base.x, y: base.y, scale: 1.35, opacity: 0, easing: "bezier", bezier: [0.2, 0.9, 0.2, 1] },
        { time: intro, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "bezier", bezier: [0.42, 0, 0.58, 1] },
        { time: dur, x: base.x, y: base.y, scale: 1.06, opacity: 1, easing: "linear" },
      ];
    case "fade-drift":
      return [
        { time: 0, x: Math.max(0, base.x - 0.03), y: base.y, scale: 1, opacity: 0, easing: "bezier", bezier: [0.16, 1, 0.3, 1] },
        { time: intro, x: base.x, y: base.y, scale: 1, opacity: 1, easing: "linear" },
        { time: dur, x: Math.min(0.95, base.x + 0.03), y: base.y, scale: 1, opacity: 0.95, easing: "linear" },
      ];
  }
}

// ---------- Clip-level Bezier Keyframes (Zoom, Pan X/Y, Opacity) ----------

export interface ClipKeyframe {
  /** Seconds from the clip's own output start (0..clipOutputDuration). */
  time: number;
  /** Zoom factor >= 1.0 (1 = full frame, 2 = 2x zoom in). */
  zoom: number;
  /** Pan center X in normalized frame coordinates [0..1] (0.5 = center). */
  cx: number;
  /** Pan center Y in normalized frame coordinates [0..1] (0.5 = center). */
  cy: number;
  /** Clip opacity [0..1]. */
  opacity: number;
  easing: KeyframeEasing;
  bezier?: CubicBezierPoints;
}

export interface ClipKeyframeState {
  zoom: number;
  cx: number;
  cy: number;
  opacity: number;
}

export function clipKeyframeStateAt(
  keyframes: ClipKeyframe[] | undefined,
  localOutputTime: number
): ClipKeyframeState | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  const state = (k: ClipKeyframe): ClipKeyframeState => ({
    zoom: Math.max(1, k.zoom),
    cx: Math.max(0, Math.min(1, k.cx)),
    cy: Math.max(0, Math.min(1, k.cy)),
    opacity: Math.max(0, Math.min(1, k.opacity)),
  });
  if (localOutputTime <= sorted[0].time) return state(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (localOutputTime >= last.time) return state(last);
  let i = 0;
  while (localOutputTime >= sorted[i + 1].time) i++;
  const a = sorted[i];
  const b = sorted[i + 1];
  const e = easeKeyframe(a.easing, (localOutputTime - a.time) / Math.max(1e-3, b.time - a.time), a.bezier);
  const mix = (u: number, v: number) => u + (v - u) * e;
  return {
    zoom: Math.max(1, Math.min(4, mix(a.zoom, b.zoom))),
    cx: Math.max(0, Math.min(1, mix(a.cx, b.cx))),
    cy: Math.max(0, Math.min(1, mix(a.cy, b.cy))),
    opacity: Math.max(0, Math.min(1, mix(a.opacity, b.opacity))),
  };
}

export function upsertClipKeyframe(
  keyframes: ClipKeyframe[] | undefined,
  kf: ClipKeyframe
): ClipKeyframe[] {
  const rest = (keyframes ?? []).filter((k) => Math.abs(k.time - kf.time) > KEYFRAME_SNAP_SEC);
  return [...rest, kf].sort((a, b) => a.time - b.time);
}

export function removeClipKeyframeAt(
  keyframes: ClipKeyframe[] | undefined,
  time: number
): ClipKeyframe[] {
  return (keyframes ?? []).filter((k) => Math.abs(k.time - time) > KEYFRAME_SNAP_SEC);
}

export function clipKeyframeAt(
  keyframes: ClipKeyframe[] | undefined,
  time: number
): ClipKeyframe | undefined {
  return (keyframes ?? []).find((k) => Math.abs(k.time - time) <= KEYFRAME_SNAP_SEC);
}

export type ClipMotionRecipeId = "zoom-punch" | "smooth-push" | "whip-zoom" | "focus-pan";

export function buildClipMotionRecipe(
  recipe: ClipMotionRecipeId,
  durationSec: number
): ClipKeyframe[] {
  const dur = Math.max(0.6, durationSec);
  const mid = Math.min(0.6, dur * 0.3);
  const tail = Math.max(mid + 0.15, dur - Math.min(0.5, dur * 0.25));
  switch (recipe) {
    case "zoom-punch":
      return [
        { time: 0, zoom: 1, cx: 0.5, cy: 0.5, opacity: 1, easing: "bezier", bezier: [0.16, 1, 0.3, 1] },
        { time: mid, zoom: 1.38, cx: 0.5, cy: 0.48, opacity: 1, easing: "hold" },
        { time: tail, zoom: 1.38, cx: 0.5, cy: 0.48, opacity: 1, easing: "bezier", bezier: [0.42, 0, 0.58, 1] },
        { time: dur, zoom: 1, cx: 0.5, cy: 0.5, opacity: 1, easing: "linear" },
      ];
    case "smooth-push":
      return [
        { time: 0, zoom: 1, cx: 0.5, cy: 0.5, opacity: 1, easing: "bezier", bezier: [0.42, 0, 0.58, 1] },
        { time: dur, zoom: 1.24, cx: 0.5, cy: 0.5, opacity: 1, easing: "linear" },
      ];
    case "whip-zoom":
      return [
        { time: 0, zoom: 1, cx: 0.5, cy: 0.5, opacity: 1, easing: "bezier", bezier: [0.85, 0, 0.15, 1] },
        { time: mid, zoom: 1.65, cx: 0.5, cy: 0.5, opacity: 1, easing: "bezier", bezier: [0.34, 1.45, 0.64, 1] },
        { time: dur, zoom: 1.15, cx: 0.5, cy: 0.5, opacity: 1, easing: "linear" },
      ];
    case "focus-pan":
      return [
        { time: 0, zoom: 1.35, cx: 0.35, cy: 0.45, opacity: 1, easing: "bezier", bezier: [0.42, 0, 0.58, 1] },
        { time: dur, zoom: 1.35, cx: 0.65, cy: 0.55, opacity: 1, easing: "linear" },
      ];
  }
}
