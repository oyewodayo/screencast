// src/editor/studio/proColorMath.ts
//
// Pure color-wheel vector <-> RGB offset math, frame RGB statistics extraction,
// 32-bit Wide-Gamut ACEScct CST + Serial/Parallel/Layer/Outside Color Node Graph
// evaluation (1:1 mathematical mirror of `briefcast-engine/src/color/cst.rs` and `nodes.rs`),
// Print Film Stock emulation, Subtractive Color Density, and Split Toning.

import type {
  EngineColorCurves,
  EngineColorNode,
  EngineColorNodeGraph,
  EngineColorSpace,
  EngineCurvePoint,
  EngineFrameColorStats,
  EngineHslQualifier,
  EngineLogWheels,
  EnginePowerWindow,
  EnginePrimaryGrade,
} from "../engineClient";
import type { CinemaSplitToneSpec, PrintFilmStock } from "../../utils/videoEditTypes";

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

/**
 * Computes clip-locked `CLEAN` Auto-Normalize RGB multipliers from a sampled frame buffer:
 * 1) 95th-percentile luma gain toward `targetP95` (default 0.74), clamped to [0.92, 1.35].
 * 2) White-balance nudge (`wbStrength`, default 0.25) toward neutral grey on top-10% brightest pixels.
 */
export function computeAutoCleanGain(
  rgba: Uint8ClampedArray,
  targetP95 = 0.74,
  wbStrength = 0.25
): [number, number, number] {
  const n = Math.floor(rgba.length / 4);
  if (n === 0) return [1, 1, 1];
  const lumas = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4] / 255;
    const g = rgba[i * 4 + 1] / 255;
    const b = rgba[i * 4 + 2] / 255;
    lumas[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const sorted = Float32Array.from(lumas).sort();
  const p95 = Math.max(0.08, sorted[Math.min(n - 1, Math.floor(n * 0.95))]);
  const p90 = sorted[Math.min(n - 1, Math.floor(n * 0.9))];
  const brightGain = Math.max(0.92, Math.min(1.35, targetP95 / p95));

  // Average RGB of the brightest 10% pixels to detect highlight color cast
  let hr = 0,
    hg = 0,
    hb = 0,
    hc = 0;
  for (let i = 0; i < n; i++) {
    if (lumas[i] >= p90) {
      hr += rgba[i * 4] / 255;
      hg += rgba[i * 4 + 1] / 255;
      hb += rgba[i * 4 + 2] / 255;
      hc++;
    }
  }
  if (hc === 0) return [brightGain, brightGain, brightGain];
  hr /= hc;
  hg /= hc;
  hb /= hc;
  const hMean = (hr + hg + hb) / 3;
  const wbR = 1 + (hMean / Math.max(0.05, hr) - 1) * wbStrength;
  const wbG = 1 + (hMean / Math.max(0.05, hg) - 1) * wbStrength;
  const wbB = 1 + (hMean / Math.max(0.05, hb) - 1) * wbStrength;
  return [
    Math.max(0.75, Math.min(1.55, brightGain * wbR)),
    Math.max(0.75, Math.min(1.55, brightGain * wbG)),
    Math.max(0.75, Math.min(1.55, brightGain * wbB)),
  ];
}

// ---- Exact 3x3 Wide-Gamut Chromaticity Matrices (matches briefcast-engine/src/color/cst.rs) ----

type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const REC709_TO_WORKING: Mat3 = [
  [0.613097, 0.339523, 0.047379],
  [0.070194, 0.916354, 0.013452],
  [0.020616, 0.109570, 0.869815],
];

const WORKING_TO_REC709: Mat3 = [
  [1.705051, -0.621792, -0.083259],
  [-0.130256, 1.140805, -0.010548],
  [-0.024003, -0.128969, 1.152972],
];

const P3_TO_WORKING: Mat3 = [
  [0.753833, 0.198597, 0.047570],
  [0.045744, 0.941777, 0.012479],
  [-0.001210, 0.017602, 0.983609],
];

const WORKING_TO_P3: Mat3 = [
  [1.343578, -0.282180, -0.061399],
  [-0.065297, 1.075788, -0.010490],
  [0.002822, -0.019598, 1.016777],
];

const REC2020_TO_WORKING: Mat3 = [
  [0.974895, 0.019599, 0.005506],
  [0.002180, 0.995535, 0.002285],
  [0.004797, 0.024532, 0.970671],
];

const WORKING_TO_REC2020: Mat3 = [
  [1.025825, -0.020053, -0.005772],
  [-0.002234, 1.004587, -0.002352],
  [-0.005013, -0.025290, 1.030303],
];

const IDENTITY_MAT3: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

function mul3x3(m: Mat3, c: readonly [number, number, number]): [number, number, number] {
  return [
    m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2],
    m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2],
    m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2],
  ];
}

function toWorkingMatrix(space: EngineColorSpace): Mat3 {
  switch (space) {
    case "rec709":
    case "c-log":
      return REC709_TO_WORKING;
    case "display-p3":
      return P3_TO_WORKING;
    case "rec2020-pq":
    case "rec2020-hlg":
    case "apple-log":
    case "v-log":
      return REC2020_TO_WORKING;
    case "s-log3":
    case "aces-cct":
    case "linear-wide-gamut":
      return IDENTITY_MAT3;
  }
}

function fromWorkingMatrix(space: EngineColorSpace): Mat3 {
  switch (space) {
    case "rec709":
    case "c-log":
      return WORKING_TO_REC709;
    case "display-p3":
      return WORKING_TO_P3;
    case "rec2020-pq":
    case "rec2020-hlg":
    case "apple-log":
    case "v-log":
      return WORKING_TO_REC2020;
    case "s-log3":
    case "aces-cct":
    case "linear-wide-gamut":
      return IDENTITY_MAT3;
  }
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function decodeTransfer(space: EngineColorSpace, x: number): number {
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

export function encodeTransfer(space: EngineColorSpace, l: number): number {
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
        : (Math.log2(Math.max(1e-7, l)) + 9.72) / 17.52;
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

function sdrTonemapChannel(x: number): number {
  if (x <= 0) return 0;
  return clamp01((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14));
}

/**
 * 1:1 mirror of Rust `cst::transform_pixel`:
 * Input Device Transform (3x3 AP1) -> Linear Exposure/WB -> ACEScct Log Primary Wheels -> Output Display Transform (3x3).
 */
export function transformPixelWideGamut(
  rgb: readonly [number, number, number],
  input: EngineColorSpace,
  output: EngineColorSpace,
  grade: EnginePrimaryGrade | null,
  tonemapHdrToSdr: boolean
): [number, number, number] {
  const linIn: [number, number, number] = [
    decodeTransfer(input, rgb[0]),
    decodeTransfer(input, rgb[1]),
    decodeTransfer(input, rgb[2]),
  ];
  let w = mul3x3(toWorkingMatrix(input), linIn);

  if (grade) {
    const exp = Math.pow(2, Math.max(-4, Math.min(4, grade.exposure)));
    w[0] *= exp * (1 + 0.18 * grade.temperature) * (1 + 0.06 * grade.tint);
    w[1] *= exp * (1 - 0.12 * grade.tint);
    w[2] *= exp * (1 - 0.18 * grade.temperature) * (1 + 0.06 * grade.tint);

    const logC: [number, number, number] = [
      encodeTransfer("aces-cct", w[0]),
      encodeTransfer("aces-cct", w[1]),
      encodeTransfer("aces-cct", w[2]),
    ];
    for (let ch = 0; ch < 3; ch++) {
      let v = logC[ch];
      v = v * grade.gain[ch] + grade.lift[ch] * (1 - v) + grade.offset[ch];
      const gammaExp = Math.pow(2, -Math.max(-1, Math.min(1, grade.gamma[ch])));
      if (v > 0) v = Math.pow(v, gammaExp);
      v = (v - grade.pivot) * grade.contrast + grade.pivot;
      logC[ch] = v;
    }
    const luma = 0.2722287 * logC[0] + 0.6740818 * logC[1] + 0.0536895 * logC[2];
    for (let ch = 0; ch < 3; ch++) {
      logC[ch] = luma + (logC[ch] - luma) * grade.saturation;
    }
    w = [
      decodeTransfer("aces-cct", logC[0]),
      decodeTransfer("aces-cct", logC[1]),
      decodeTransfer("aces-cct", logC[2]),
    ];
  }

  let linOut = mul3x3(fromWorkingMatrix(output), w);
  const isSdr = output === "rec709" || output === "display-p3";
  if (tonemapHdrToSdr && isSdr) {
    linOut = [
      sdrTonemapChannel(linOut[0]),
      sdrTonemapChannel(linOut[1]),
      sdrTonemapChannel(linOut[2]),
    ];
  }
  return [
    clamp01(encodeTransfer(output, linOut[0])),
    clamp01(encodeTransfer(output, linOut[1])),
    clamp01(encodeTransfer(output, linOut[2])),
  ];
}

// ---- Curves, HSL Qualifier & Power Window Math (matches briefcast-engine/src/color/nodes.rs) ----

export function evalCurve(
  points: readonly EngineCurvePoint[] | undefined,
  x: number,
  identityDefault: number
): number {
  if (!points || points.length === 0) return identityDefault;
  if (x <= points[0].x) return points[0].y;
  const last = points.length - 1;
  if (x >= points[last].x) return points[last].y;
  for (let i = 0; i < last; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (x >= a.x && x <= b.x) {
      const span = Math.max(1e-6, b.x - a.x);
      const t = clamp01((x - a.x) / span);
      const s = t * t * (3 - 2 * t);
      return a.y + (b.y - a.y) * s;
    }
  }
  return identityDefault;
}

export function rgbToHslDeg(rgb: readonly [number, number, number]): [number, number, number] {
  const r = clamp01(rgb[0]);
  const g = clamp01(rgb[1]);
  const b = clamp01(rgb[2]);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = 0.5 * (max + min);
  const d = max - min;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (Math.abs(max - r) < 1e-6) {
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  } else if (Math.abs(max - g) < 1e-6) {
    h = ((b - r) / d + 2) * 60;
  } else {
    h = ((r - g) / d + 4) * 60;
  }
  return [((h % 360) + 360) % 360, s, l];
}

export function hslDegToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  if (s < 1e-6) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hk = (((hDeg % 360) + 360) % 360) / 360;
  const hue2rgb = (tIn: number) => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 0.5) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [hue2rgb(hk + 1 / 3), hue2rgb(hk), hue2rgb(hk - 1 / 3)];
}

function softBandMax(dist: number, width: number, softness: number): number {
  if (dist <= width) return 1;
  if (dist >= width + softness) return 0;
  return 1 - (dist - width) / softness;
}

function softRange(val: number, lo: number, hi: number, softness: number): number {
  const a = val >= lo ? 1 : clamp01(1 - (lo - val) / softness);
  const b = val <= hi ? 1 : clamp01(1 - (val - hi) / softness);
  return a * b;
}

export function evalHslQualifierMatte(
  q: EngineHslQualifier | undefined,
  rgb: readonly [number, number, number]
): number {
  if (!q || !q.enabled) return 1;
  const [hDeg, s, l] = rgbToHslDeg(rgb);
  let dh = Math.abs(hDeg - q.hueCenterDeg) % 360;
  if (dh > 180) dh = 360 - dh;
  const hAlpha = softBandMax(dh, q.hueWidthDeg, Math.max(1, q.hueSoftnessDeg));
  const sAlpha = softRange(s, q.satMin, q.satMax, Math.max(0.01, q.softness));
  const lAlpha = softRange(l, q.lumMin, q.lumMax, Math.max(0.01, q.softness));
  const a = clamp01(hAlpha * sAlpha * lAlpha);
  return q.invert ? 1 - a : a;
}

export function evalPowerWindowMatte(
  w: EnginePowerWindow | undefined,
  u: number,
  v: number
): number {
  if (!w || !w.enabled) return 1;
  const rad = ((w.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ox = u - w.cx;
  const oy = v - w.cy;
  const rxCoord = ox * cos + oy * sin;
  const ryCoord = -ox * sin + oy * cos;
  const f = Math.max(0.001, Math.min(1, w.feather));

  let a: number;
  if (w.shape === "linear") {
    // Soft linear gradient across ryCoord / max(ry, 0.01)
    const span = Math.max(0.02, w.ry * f * 2);
    a = clamp01(0.5 - ryCoord / span);
  } else {
    const dx = rxCoord / Math.max(1e-4, w.rx);
    const dy = ryCoord / Math.max(1e-4, w.ry);
    const dist = w.shape === "rectangle" ? Math.max(Math.abs(dx), Math.abs(dy)) : Math.hypot(dx, dy);
    a = clamp01(1 - clamp01((dist - (1 - f)) / f));
  }
  return w.invert ? 1 - a : a;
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

export function isLogWheelsActive(lw: EngineLogWheels | undefined): boolean {
  if (!lw) return false;
  const eps = 1e-3;
  return (
    lw.shadows.some((v) => Math.abs(v) > eps) ||
    lw.midtones.some((v) => Math.abs(v) > eps) ||
    lw.highlights.some((v) => Math.abs(v) > eps)
  );
}

export function isCurvesActive(c: EngineColorCurves | undefined): boolean {
  if (!c) return false;
  return (
    (c.luma?.length ?? 0) > 0 ||
    (c.red?.length ?? 0) > 0 ||
    (c.green?.length ?? 0) > 0 ||
    (c.blue?.length ?? 0) > 0 ||
    (c.hueVsHue?.length ?? 0) > 0 ||
    (c.hueVsSat?.length ?? 0) > 0 ||
    (c.hueVsLum?.length ?? 0) > 0 ||
    (c.lumVsSat?.length ?? 0) > 0 ||
    (c.satVsSat?.length ?? 0) > 0 ||
    (c.satVsLum?.length ?? 0) > 0
  );
}

export function isColorNodeActive(node: EngineColorNode): boolean {
  return (
    node.enabled &&
    (isPrimaryGradeActive(node.primary) ||
      isLogWheelsActive(node.logWheels) ||
      isCurvesActive(node.curves) ||
      !!node.qualifier?.enabled ||
      !!node.window?.enabled)
  );
}

export function hasActiveProGraph(graph: EngineColorNodeGraph | undefined): boolean {
  if (!graph) return false;
  if (graph.inputSpace !== graph.outputSpace) return true;
  return graph.nodes.some(isColorNodeActive);
}

export function hasSpatialProNodes(graph: EngineColorNodeGraph | undefined): boolean {
  if (!graph) return false;
  return graph.nodes.some((n) => n.enabled && !!n.window?.enabled);
}

function applyNodeColor(rgb: [number, number, number], node: EngineColorNode): [number, number, number] {
  // 1. Wide-gamut ACEScct Primary Wheels (1:1 with briefcast-engine/src/color/nodes.rs)
  let c: [number, number, number] = isPrimaryGradeActive(node.primary)
    ? transformPixelWideGamut(rgb, "rec709", "rec709", node.primary, false)
    : [rgb[0], rgb[1], rgb[2]];

  // 2. Log Wheels (Shadows / Midtones / Highlights zoned by luma)
  if (node.logWheels && isLogWheelsActive(node.logWheels)) {
    const lw = node.logWheels;
    const luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const shW = Math.pow(1 - clamp01(luma / Math.max(0.05, lw.lowRange)), 2);
    const hiW = Math.pow(clamp01((luma - lw.highRange) / Math.max(0.05, 1 - lw.highRange)), 2);
    const midW = Math.max(0, 1 - shW - hiW);
    for (let ch = 0; ch < 3; ch++) {
      c[ch] = clamp01(
        c[ch] +
          lw.shadows[ch] * shW * 0.4 +
          lw.midtones[ch] * midW * 0.4 +
          lw.highlights[ch] * hiW * 0.4
      );
    }
  }

  // 3. RGB / Luma Curves
  const curves = node.curves;
  if (curves) {
    if (curves.luma && curves.luma.length > 0) {
      const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      const targetL = evalCurve(curves.luma, l, l);
      const delta = targetL - l;
      c = [clamp01(c[0] + delta), clamp01(c[1] + delta), clamp01(c[2] + delta)];
    }
    if (curves.red && curves.red.length > 0) c[0] = clamp01(evalCurve(curves.red, c[0], c[0]));
    if (curves.green && curves.green.length > 0) c[1] = clamp01(evalCurve(curves.green, c[1], c[1]));
    if (curves.blue && curves.blue.length > 0) c[2] = clamp01(evalCurve(curves.blue, c[2], c[2]));

    // 4. 6 HSL Curves
    const hasHsl =
      (curves.hueVsHue?.length ?? 0) > 0 ||
      (curves.hueVsSat?.length ?? 0) > 0 ||
      (curves.hueVsLum?.length ?? 0) > 0 ||
      (curves.lumVsSat?.length ?? 0) > 0 ||
      (curves.satVsSat?.length ?? 0) > 0 ||
      (curves.satVsLum?.length ?? 0) > 0;
    if (hasHsl) {
      let [hDeg, s, l] = rgbToHslDeg(c);
      const hNorm = clamp01(hDeg / 360);
      if (curves.hueVsHue && curves.hueVsHue.length > 0) {
        hDeg = (((hDeg + evalCurve(curves.hueVsHue, hNorm, 0) * 360) % 360) + 360) % 360;
      }
      if (curves.hueVsSat && curves.hueVsSat.length > 0) {
        s *= Math.max(0, evalCurve(curves.hueVsSat, hNorm, 1));
      }
      if (curves.hueVsLum && curves.hueVsLum.length > 0) {
        l += evalCurve(curves.hueVsLum, hNorm, 0);
      }
      if (curves.lumVsSat && curves.lumVsSat.length > 0) {
        s *= Math.max(0, evalCurve(curves.lumVsSat, clamp01(l), 1));
      }
      if (curves.satVsSat && curves.satVsSat.length > 0) {
        s *= Math.max(0, evalCurve(curves.satVsSat, clamp01(s), 1));
      }
      if (curves.satVsLum && curves.satVsLum.length > 0) {
        l += evalCurve(curves.satVsLum, clamp01(s), 0);
      }
      c = hslDegToRgb(hDeg, clamp01(s), clamp01(l));
    }
  }

  return c;
}

/** Input CST stage (IDT): converts camera Log/HDR into Rec.709-normalized working space. */
export function evaluateProGraphInputCst(
  r: number,
  g: number,
  b: number,
  graph: EngineColorNodeGraph
): [number, number, number] {
  if (graph.inputSpace === "rec709") return [r, g, b];
  return transformPixelWideGamut([r, g, b], graph.inputSpace, "rec709", null, false);
}

/** Node stack stage: Serial, Parallel, Layer, and true matte-inverted Outside nodes. */
export function evaluateProGraphNodes(
  r: number,
  g: number,
  b: number,
  graph: EngineColorNodeGraph,
  u = 0.5,
  v = 0.5,
  ignoreWindows = false
): [number, number, number] {
  let cur: [number, number, number] = [r, g, b];
  let lastMatte = 1;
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

    let matte = gain;
    if (node.qualifier?.enabled) {
      matte *= evalHslQualifierMatte(node.qualifier, cur);
    }
    if (!ignoreWindows && node.window?.enabled) {
      matte *= evalPowerWindowMatte(node.window, u, v);
    }

    if (node.kind === "outside") {
      flushParallel();
      const outMatte = clamp01((1 - lastMatte) * gain);
      const graded = applyNodeColor(cur, node);
      cur = [
        cur[0] + (graded[0] - cur[0]) * outMatte,
        cur[1] + (graded[1] - cur[1]) * outMatte,
        cur[2] + (graded[2] - cur[2]) * outMatte,
      ];
    } else if (node.kind === "parallel") {
      const graded = applyNodeColor(cur, node);
      const mixed: [number, number, number] = [
        cur[0] + (graded[0] - cur[0]) * matte,
        cur[1] + (graded[1] - cur[1]) * matte,
        cur[2] + (graded[2] - cur[2]) * matte,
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
      const graded = applyNodeColor(cur, node);
      cur = [
        cur[0] + (graded[0] - cur[0]) * matte,
        cur[1] + (graded[1] - cur[1]) * matte,
        cur[2] + (graded[2] - cur[2]) * matte,
      ];
      lastMatte = matte;
    }
  }
  flushParallel();
  return [clamp01(cur[0]), clamp01(cur[1]), clamp01(cur[2])];
}

/** Output CST stage (ODT): working space -> output space + optional HDR->SDR filmic tonemap. */
export function evaluateProGraphOutputCst(
  r: number,
  g: number,
  b: number,
  graph: EngineColorNodeGraph
): [number, number, number] {
  const needsTonemap =
    graph.tonemapHdrToSdr &&
    graph.inputSpace !== "rec709" &&
    (graph.outputSpace === "rec709" || graph.outputSpace === "display-p3");
  if (graph.outputSpace === "rec709" && !needsTonemap) {
    return [clamp01(r), clamp01(g), clamp01(b)];
  }
  return transformPixelWideGamut([r, g, b], "rec709", graph.outputSpace, null, needsTonemap);
}

/**
 * Evaluates a full `EngineColorNodeGraph` (Input CST -> Nodes -> Output CST) for one RGB pixel.
 */
export function evaluateProColorGraphPixel(
  r: number,
  g: number,
  b: number,
  graph: EngineColorNodeGraph,
  u = 0.5,
  v = 0.5,
  ignoreWindows = false
): [number, number, number] {
  const afterIn = evaluateProGraphInputCst(r, g, b, graph);
  const afterNodes = evaluateProGraphNodes(afterIn[0], afterIn[1], afterIn[2], graph, u, v, ignoreWindows);
  return evaluateProGraphOutputCst(afterNodes[0], afterNodes[1], afterNodes[2], graph);
}

// ---- Phase 3 LUT-Bakeable Cinema Film Science (Print Film Stocks, Subtractive Density, Split Tone) ----

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / Math.max(1e-6, e1 - e0));
  return t * t * (3 - 2 * t);
};

/**
 * Subtractive film-dye saturation ("Color Density"):
 * Real motion-picture film darkens saturated colors slightly as dye density rises, giving rich,
 * deep cinematic blues/reds/greens instead of glowing neon digital saturation.
 */
export function applyColorDensity(
  r: number,
  g: number,
  b: number,
  density: number
): [number, number, number] {
  if (Math.abs(density) < 1e-4) return [r, g, b];
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const chroma = maxC - minC;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Subtractive darkening proportional to chroma + rich saturation expansion
  const darkMul = Math.max(0.55, 1 - density * chroma * 0.34);
  const satBoost = 1 + density * 0.28;
  return [
    clamp01((y + (r - y) * satBoost) * darkMul),
    clamp01((y + (g - y) * satBoost) * darkMul),
    clamp01((y + (b - y) * satBoost) * darkMul),
  ];
}

/**
 * Cinematic Split Toning (Shadow tint + Highlight tint with movable balance point).
 */
export function applySplitTone(
  r: number,
  g: number,
  b: number,
  st: CinemaSplitToneSpec | undefined
): [number, number, number] {
  if (!st || !st.enabled || st.strength <= 1e-4) return [r, g, b];
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const pivot = clamp01(0.5 - st.balance * 0.35);
  const hiW = smoothstep(Math.max(0, pivot - 0.35), Math.min(1, pivot + 0.35), y);
  const shW = 1 - hiW;
  const k = clamp01(st.strength) * 0.45;
  const tr = r + (st.shadowColor[0] - 0.5) * shW * k + (st.highlightColor[0] - 0.5) * hiW * k;
  const tg = g + (st.shadowColor[1] - 0.5) * shW * k + (st.highlightColor[1] - 0.5) * hiW * k;
  const tb = b + (st.shadowColor[2] - 0.5) * shW * k + (st.highlightColor[2] - 0.5) * hiW * k;
  return [clamp01(tr), clamp01(tg), clamp01(tb)];
}

/**
 * Calibrated Motion-Picture Print & Negative Film Stock Emulation:
 * Models filmic S-curve toe/shoulder roll-off, red-orange-yellow hue rotation, teal-cyan deep
 * shadows, creamy warm highlights, and dye-density saturation — baked cleanly into the 3D LUT.
 */
export function applyPrintFilmStock(
  r: number,
  g: number,
  b: number,
  stock: PrintFilmStock,
  intensity: number
): [number, number, number] {
  const k = clamp01(intensity);
  if (stock === "none" || k <= 1e-4) return [r, g, b];

  let [nr, ng, nb] = [r, g, b];

  // Film S-curve helper with soft toe & creamy shoulder
  const filmCurve = (x: number, toe: number, shoulder: number, contrast: number) => {
    const s = (x - 0.5) * contrast + 0.5;
    const c = clamp01(s);
    const curved = c * c * (3 - 2 * c);
    const mixed = c * 0.62 + curved * 0.38;
    return clamp01(toe + mixed * (1 - toe - shoulder));
  };

  switch (stock) {
    case "kodak-2383-d65": {
      // Classic Hollywood 2383 print: crisp cyan-teal shadows, rich golden-red mid/highlights, deep blacks
      nr = filmCurve(nr, 0.015, 0.02, 1.14);
      ng = filmCurve(ng, 0.018, 0.025, 1.12);
      nb = filmCurve(nb, 0.022, 0.04, 1.10);
      const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      const sh = (1 - y) * (1 - y);
      const hi = y * y;
      // Teal-cyan shadows + warm neutral-gold highlights
      nr += -0.045 * sh + 0.032 * hi;
      ng += 0.012 * sh + 0.014 * hi;
      nb += 0.048 * sh - 0.036 * hi;
      [nr, ng, nb] = applyColorDensity(clamp01(nr), clamp01(ng), clamp01(nb), 0.35);
      break;
    }
    case "kodak-2383-d55": {
      // Warm D55 theatrical print (golden skin tones, warm highlights, deep pine/cyan shadows)
      nr = filmCurve(nr, 0.018, 0.015, 1.15);
      ng = filmCurve(ng, 0.018, 0.025, 1.12);
      nb = filmCurve(nb, 0.020, 0.055, 1.09);
      const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      const sh = (1 - y) * (1 - y);
      const hi = y * y;
      nr += -0.025 * sh + 0.055 * hi;
      ng += 0.016 * sh + 0.022 * hi;
      nb += 0.032 * sh - 0.065 * hi;
      [nr, ng, nb] = applyColorDensity(clamp01(nr), clamp01(ng), clamp01(nb), 0.38);
      break;
    }
    case "kodak-5219": {
      // Kodak Vision3 500T negative: wide latitude, velvety shadows, warm amber highlights, gentle contrast
      nr = filmCurve(nr, 0.032, 0.03, 1.04);
      ng = filmCurve(ng, 0.030, 0.035, 1.03);
      nb = filmCurve(nb, 0.036, 0.045, 1.01);
      const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      const sh = (1 - y) * (1 - y);
      const hi = y * y;
      nr += 0.012 * sh + 0.036 * hi;
      ng += 0.008 * sh + 0.015 * hi;
      nb += 0.026 * sh - 0.028 * hi;
      [nr, ng, nb] = applyColorDensity(clamp01(nr), clamp01(ng), clamp01(nb), 0.22);
      break;
    }
    case "fuji-3513": {
      // Fujifilm Eterna 3513: signature emerald-cyan greens, delicate skin highlights, pastel magenta-clean rolloff
      nr = filmCurve(nr, 0.022, 0.025, 1.10);
      ng = filmCurve(ng, 0.024, 0.020, 1.11);
      nb = filmCurve(nb, 0.028, 0.035, 1.08);
      const [hDeg, s, l] = rgbToHslDeg([nr, ng, nb]);
      // Shift yellow-greens toward rich Fuji emerald/cyan
      let hShift = 0;
      if (hDeg > 65 && hDeg < 155) {
        hShift = 10 * Math.sin(((hDeg - 65) / 90) * Math.PI);
      }
      [nr, ng, nb] = hslDegToRgb(hDeg + hShift, clamp01(s * 1.04), l);
      const sh = (1 - l) * (1 - l);
      nr -= 0.028 * sh;
      ng += 0.018 * sh;
      nb += 0.022 * sh;
      [nr, ng, nb] = applyColorDensity(clamp01(nr), clamp01(ng), clamp01(nb), 0.28);
      break;
    }
    case "cinestill-800t": {
      // CineStill 800T tungsten night stock: cool electric cyan/blue shadows & midtones, warm sodium highlights
      nr = filmCurve(nr, 0.025, 0.02, 1.12);
      ng = filmCurve(ng, 0.028, 0.025, 1.10);
      nb = filmCurve(nb, 0.042, 0.025, 1.08);
      const y = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      const sh = (1 - y) * (1 - y);
      const hi = y * y;
      nr += -0.055 * sh + 0.058 * hi;
      ng += 0.018 * sh + 0.014 * hi;
      nb += 0.075 * sh - 0.035 * hi;
      [nr, ng, nb] = applyColorDensity(clamp01(nr), clamp01(ng), clamp01(nb), 0.30);
      break;
    }
    case "ilford-hp5": {
      // Ilford HP5 Plus 400 panchromatic B&W: red-weighted skin luminance, rich silver contrast, subtle warm paper base
      const pan = clamp01(0.32 * nr + 0.56 * ng + 0.12 * nb);
      const c = filmCurve(pan, 0.022, 0.025, 1.24);
      nr = clamp01(c * 1.015);
      ng = clamp01(c * 1.005);
      nb = clamp01(c * 0.985);
      break;
    }
  }

  return [
    clamp01(r + (nr - r) * k),
    clamp01(g + (ng - g) * k),
    clamp01(b + (nb - b) * k),
  ];
}
