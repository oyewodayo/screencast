// src/editor/studio/proColorMath.ts
//
// Pure color-wheel vector <-> RGB offset math, frame RGB statistics extraction,
// and 32-bit CST + Serial/Parallel/Layer/Outside Color Node Graph evaluation
// (mirroring `briefcast-engine/src/color/cst.rs` and `nodes.rs` so live WebGL2
// GradeCanvas preview and FFmpeg lut3d export match 100%).

import type {
  EngineColorNode,
  EngineColorNodeGraph,
  EngineColorSpace,
  EngineFrameColorStats,
  EnginePrimaryGrade,
} from "../engineClient";

/**
 * Converts a 2D color wheel puck position `(x, y)` in unit disc `x^2 + y^2 <= 1`
 * plus scalar master wheel value `master` into a balanced RGB triplet.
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
  const x = (2 / 3) * (dr - 0.5 * dg - 0.5 * db) * inv;
  const y = (2 / 3) * (0.8660254 * (dg - db)) * inv;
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

// ---- CST & Node Graph Evaluator (matches briefcast-engine/src/color/cst.rs & nodes.rs) ----

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function decodeTransfer(space: EngineColorSpace, x: number): number {
  switch (space) {
    case "linear-wide-gamut":
      return x;
    case "rec709":
    case "display-p3":
      if (x <= 0) return 0;
      return x < 0.081 ? x / 4.5 : Math.pow((x + 0.099) / 1.099, 1 / 0.45);
    case "s-log3":
      if (x >= 171.2102946929 / 1023) {
        return Math.pow(10, (x * 1023 - 420) / 261.5) * 0.19 - 0.01;
      }
      return ((x * 1023 - 95) * 0.01125) / (171.2102946929 - 95);
    case "c-log":
      return x < 0.0730597
        ? -(Math.pow(10, (0.0730597 - x) / 0.529136) - 1) / 10.1596
        : (Math.pow(10, (x - 0.0730597) / 0.529136) - 1) / 10.1596;
    case "v-log":
      return x < 0.181 ? (x - 0.125) / 5.6 : Math.pow(10, (x - 0.598206) / 0.241514) - 0.00873;
    case "apple-log": {
      const r0 = -0.05641088,
        rt = 0.01,
        c = 47.28711236,
        beta = 0.00964052,
        gamma = 0.08550479,
        delta = 0.69336945;
      const pt = c * (rt - r0) * (rt - r0);
      if (x >= pt) return Math.pow(2, (x - delta) / gamma) - beta;
      return x >= 0 ? Math.sqrt(x / c) + r0 : r0;
    }
    case "aces-cct":
      return x <= 0.155251141552511
        ? (x - 0.0729055341958355) / 10.5402377416545
        : Math.pow(2, x * 17.52 - 9.72);
    case "rec2020-pq": {
      const m1 = 2610 / 16384,
        m2 = 2523 / 32,
        c1 = 3424 / 4096,
        c2 = 2413 / 128,
        c3 = 2392 / 128;
      const p = Math.pow(clamp01(x), 1 / m2);
      return Math.pow(Math.max(0, p - c1) / Math.max(1e-6, c2 - c3 * p), 1 / m1) * 100;
    }
    case "rec2020-hlg": {
      const v = Math.max(0, x);
      return v <= 0.5 ? (v * v) / 3 : (Math.exp((v - 0.55991073) / 0.17883277) + 0.28466892) / 12;
    }
  }
}

function encodeTransfer(space: EngineColorSpace, l: number): number {
  switch (space) {
    case "linear-wide-gamut":
      return l;
    case "rec709":
    case "display-p3": {
      const v = Math.max(0, l);
      return v < 0.018 ? 4.5 * v : 1.099 * Math.pow(v, 0.45) - 0.099;
    }
    case "s-log3":
      return l >= 0.01125
        ? (420 + Math.log10((l + 0.01) / 0.19) * 261.5) / 1023
        : ((l * (171.2102946929 - 95)) / 0.01125 + 95) / 1023;
    case "c-log":
      return l < 0
        ? -0.529136 * Math.log10(-10.1596 * l + 1) + 0.0730597
        : 0.529136 * Math.log10(10.1596 * l + 1) + 0.0730597;
    case "v-log":
      return l < 0.01 ? 5.6 * l + 0.125 : 0.241514 * Math.log10(l + 0.00873) + 0.598206;
    case "apple-log": {
      const r0 = -0.05641088,
        rt = 0.01,
        c = 47.28711236,
        beta = 0.00964052,
        gamma = 0.08550479,
        delta = 0.69336945;
      if (l >= rt) return gamma * Math.log2(l + beta) + delta;
      return l >= r0 ? c * (l - r0) * (l - r0) : 0;
    }
    case "aces-cct":
      return l <= 0.0078125
        ? 10.5402377416545 * l + 0.0729055341958355
        : (Math.log2(l) + 9.72) / 17.52;
    case "rec2020-pq": {
      const m1 = 2610 / 16384,
        m2 = 2523 / 32,
        c1 = 3424 / 4096,
        c2 = 2413 / 128,
        c3 = 2392 / 128;
      const y = Math.pow(clamp01(Math.max(0, l) / 100), m1);
      return Math.pow((c1 + c2 * y) / (1 + c3 * y), m2);
    }
    case "rec2020-hlg": {
      const v = Math.max(0, l);
      return v <= 1 / 12 ? Math.sqrt(3 * v) : 0.17883277 * Math.log(12 * v - 0.28466892) + 0.55991073;
    }
  }
}

function sdrTonemap(x: number): number {
  if (x <= 0) return 0;
  return clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}

export function isPrimaryGradeActive(g: EnginePrimaryGrade | undefined): boolean {
  if (!g) return false;
  const eps = 1e-3;
  return (
    Math.abs(g.exposure) > eps ||
    Math.abs(g.contrast - 1) > eps ||
    Math.abs(g.saturation - 1) > eps ||
    Math.abs(g.temperature) > eps ||
    Math.abs(g.tint) > eps ||
    g.lift.some((v) => Math.abs(v) > eps) ||
    g.gamma.some((v) => Math.abs(v) > eps) ||
    g.gain.some((v) => Math.abs(v - 1) > eps) ||
    g.offset.some((v) => Math.abs(v) > eps)
  );
}

export function isColorNodeActive(node: EngineColorNode): boolean {
  return node.enabled && isPrimaryGradeActive(node.primary);
}

export function hasActiveProGraph(graph: EngineColorNodeGraph | undefined): boolean {
  if (!graph) return false;
  if (graph.inputSpace !== graph.outputSpace) return true;
  return graph.nodes.some(isColorNodeActive);
}

function applyPrimaryOnDisplayRgb(
  r: number,
  g: number,
  b: number,
  p: EnginePrimaryGrade
): [number, number, number] {
  // Exposure & White Balance in linear light
  const exp = Math.pow(2, Math.max(-4, Math.min(4, p.exposure)));
  let lr = decodeTransfer("rec709", r) * exp * (1 + 0.18 * p.temperature) * (1 + 0.06 * p.tint);
  let lg = decodeTransfer("rec709", g) * exp * (1 - 0.12 * p.tint);
  let lb = decodeTransfer("rec709", b) * exp * (1 - 0.18 * p.temperature) * (1 + 0.06 * p.tint);

  // Move to display gamma space for immediate, intuitive Lift / Gamma / Gain / Offset wheel response
  let cr = encodeTransfer("rec709", lr);
  let cg = encodeTransfer("rec709", lg);
  let cb = encodeTransfer("rec709", lb);

  const vals: [number, number, number] = [cr, cg, cb];
  for (let ch = 0; ch < 3; ch++) {
    let v = vals[ch];
    // Lift affects shadows (1 - v), Gain scales highlights, Offset shifts all tones uniformly
    v = v * p.gain[ch] + p.lift[ch] * (1 - v) + p.offset[ch];
    const gammaExp = Math.pow(2, -Math.max(-1, Math.min(1, p.gamma[ch])));
    if (v > 0) v = Math.pow(v, gammaExp);
    v = (v - p.pivot) * p.contrast + p.pivot;
    vals[ch] = clamp01(v);
  }

  // Saturation around luma
  const y = 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2];
  return [
    clamp01(y + (vals[0] - y) * p.saturation),
    clamp01(y + (vals[1] - y) * p.saturation),
    clamp01(y + (vals[2] - y) * p.saturation),
  ];
}

/**
 * Evaluates a full `EngineColorNodeGraph` (Input CST -> Serial/Parallel/Layer/Outside nodes -> Output CST)
 * for one normalized RGB pixel in `[0, 1]`.
 */
export function evaluateProColorGraphPixel(
  r: number,
  g: number,
  b: number,
  graph: EngineColorNodeGraph
): [number, number, number] {
  let cur: [number, number, number] = [r, g, b];

  // Input CST into Rec.709-like display working space (when camera Log / HDR input is chosen)
  if (graph.inputSpace !== "rec709") {
    const lr = decodeTransfer(graph.inputSpace, r);
    const lg = decodeTransfer(graph.inputSpace, g);
    const lb = decodeTransfer(graph.inputSpace, b);
    const useTonemap =
      graph.tonemapHdrToSdr &&
      (graph.outputSpace === "rec709" || graph.outputSpace === "display-p3");
    cur = [
      encodeTransfer("rec709", useTonemap ? sdrTonemap(lr) : lr),
      encodeTransfer("rec709", useTonemap ? sdrTonemap(lg) : lg),
      encodeTransfer("rec709", useTonemap ? sdrTonemap(lb) : lb),
    ];
  }

  let parallelAcc: [number, number, number] | null = null;
  let parallelCount = 0;

  const flushParallel = () => {
    if (parallelAcc && parallelCount > 0) {
      cur = [
        parallelAcc[0] / parallelCount,
        parallelAcc[1] / parallelCount,
        parallelAcc[2] / parallelCount,
      ];
      parallelAcc = null;
      parallelCount = 0;
    }
  };

  for (const node of graph.nodes) {
    if (!node.enabled) continue;
    const gain = clamp01(node.keyOutputGain);
    if (gain <= 1e-4) continue;

    if (node.kind === "parallel") {
      const graded = applyPrimaryOnDisplayRgb(cur[0], cur[1], cur[2], node.primary);
      const mixed: [number, number, number] = [
        cur[0] + (graded[0] - cur[0]) * gain,
        cur[1] + (graded[1] - cur[1]) * gain,
        cur[2] + (graded[2] - cur[2]) * gain,
      ];
      if (!parallelAcc) {
        parallelAcc = mixed;
        parallelCount = 1;
      } else {
        parallelAcc = [
          parallelAcc[0] + mixed[0],
          parallelAcc[1] + mixed[1],
          parallelAcc[2] + mixed[2],
        ];
        parallelCount += 1;
      }
    } else {
      flushParallel();
      const graded = applyPrimaryOnDisplayRgb(cur[0], cur[1], cur[2], node.primary);
      cur = [
        cur[0] + (graded[0] - cur[0]) * gain,
        cur[1] + (graded[1] - cur[1]) * gain,
        cur[2] + (graded[2] - cur[2]) * gain,
      ];
    }
  }
  flushParallel();

  // Output CST when targeting non-Rec.709 output
  if (graph.outputSpace !== "rec709") {
    const lr = decodeTransfer("rec709", cur[0]);
    const lg = decodeTransfer("rec709", cur[1]);
    const lb = decodeTransfer("rec709", cur[2]);
    cur = [
      clamp01(encodeTransfer(graph.outputSpace, lr)),
      clamp01(encodeTransfer(graph.outputSpace, lg)),
      clamp01(encodeTransfer(graph.outputSpace, lb)),
    ];
  }

  return [clamp01(cur[0]), clamp01(cur[1]), clamp01(cur[2])];
}
