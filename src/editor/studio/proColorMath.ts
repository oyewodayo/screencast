// src/editor/studio/proColorMath.ts
//
// Pure color-wheel vector <-> RGB offset math and frame RGB statistics extraction
// shared by ProColorPanel (Lift/Gamma/Gain/Offset wheels) and VideoScopesPanel.

import type { EngineFrameColorStats } from "../engineClient";

/**
 * Converts a 2D color wheel puck position `(x, y)` in unit disc `x^2 + y^2 <= 1`
 * plus scalar master wheel value `master` into a balanced RGB triplet.
 *
 * Angle 0° = Red (+X), 120° = Green, 240° = Blue (standard Resolve color wheel layout).
 */
export function wheelToRgb(
  x: number,
  y: number,
  master: number,
  base: number,
  chromaScale = 0.5
): [number, number, number] {
  const r = Math.hypot(x, y);
  const clampedScale = r > 1 ? 1 / r : 1;
  const cx = x * clampedScale;
  const cy = y * clampedScale;

  // Project 2D chromaticity vector onto 120-degree RGB axes (zero-sum so luma stays neutral).
  const dr = cx;
  const dg = -0.5 * cx + 0.8660254 * cy;
  const db = -0.5 * cx - 0.8660254 * cy;

  return [
    base + master + dr * chromaScale,
    base + master + dg * chromaScale,
    base + master + db * chromaScale,
  ];
}

/**
 * Inverse projection from an RGB triplet back to `(x, y, master)` for drawing the puck.
 */
export function rgbToWheel(
  rgb: readonly [number, number, number],
  base: number,
  chromaScale = 0.5
): { x: number; y: number; master: number } {
  const mean = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const master = mean - base;
  const dr = rgb[0] - mean;
  const dg = rgb[1] - mean;
  const db = rgb[2] - mean;
  const inv = 1 / Math.max(1e-4, chromaScale);
  // Least-squares inverse of the 3-axis 120-degree projection
  const x = ((2 / 3) * (dr - 0.5 * dg - 0.5 * db)) * inv;
  const y = ((2 / 3) * (0.8660254 * (dg - db))) * inv;
  const mag = Math.hypot(x, y);
  return mag > 1 ? { x: x / mag, y: y / mag, master } : { x, y, master };
}

/**
 * Computes per-channel RGB mean and standard deviation (0..1) from an RGBA pixel buffer
 * for Auto Shot Matching (`engineShotMatch`).
 */
export function computeFrameColorStats(rgba: Uint8ClampedArray): EngineFrameColorStats {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) {
    return { mean: [0.5, 0.5, 0.5], stdDev: [0.1, 0.1, 0.1] };
  }
  let sr = 0,
    sg = 0,
    sb = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    sr += rgba[i] / 255;
    sg += rgba[i + 1] / 255;
    sb += rgba[i + 2] / 255;
  }
  const mr = sr / n;
  const mg = sg / n;
  const mb = sb / n;

  let vr = 0,
    vg = 0,
    vb = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const dr = rgba[i] / 255 - mr;
    const dg = rgba[i + 1] / 255 - mg;
    const db = rgba[i + 2] / 255 - mb;
    vr += dr * dr;
    vg += dg * dg;
    vb += db * db;
  }
  return {
    mean: [mr, mg, mb],
    stdDev: [Math.sqrt(vr / n), Math.sqrt(vg / n), Math.sqrt(vb / n)],
  };
}
