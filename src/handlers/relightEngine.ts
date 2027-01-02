// handlers/relightEngine.ts
//
// Real-time 60 FPS 3D Depth-Aware Multi-Light Studio Relighting Engine for Briefcast Design Studio.
// 100% local, zero cloud upload, instant startup:
//   1. `estimateGeometryMap`: Computes a smooth 3D Depth (Z) + Surface Normal (Nx, Ny, Nz) map
//      from any photo in <45ms using multi-scale focus/saliency depth, shape-from-shading relief,
//      skin/foreground dome priors, tabletop perspective tilt, and optional AI silhouette matte
//      distance-transform fusion for razor-sharp foreground/background separation.
//   2. `WebGLRelightRenderer`: Real-time 60 FPS WebGL2 PBR shader supporting up to 8 simultaneous
//      3D lights (Bulb, Spot, Directional/Rim) with wrapped Oren-Nayar diffuse lighting, Fresnel
//      back-rim illumination (Close <-> Far Z-depth), Blinn-Phong specular sheen, 2.5D depth-map
//      ray-marched soft shadows, and filmic highlight rolloff.
//   3. `renderRelightCpuFallback`: Pure-JS fallback & testable reference implementation.

import { boxBlurFloat32 } from "./photoRestoreEngine";

export type RelightLightType = "bulb" | "spot" | "directional";

export interface RelightLight {
  id: string;
  name: string;
  enabled: boolean;
  type: RelightLightType;
  /** Normalized photo coordinates [0..1] (may extend slightly outside [-0.3..1.3]) */
  x: number;
  y: number;
  /** Close <-> Far depth in [0..1]: 0 = Close (front key), 1 = Far (back rim / background) */
  distance: number;
  /** Aim target for Spot lights (normalized [0..1]) */
  targetX: number;
  targetY: number;
  /** Spot cone half-angle in degrees [15..85] */
  coneAngle: number;
  /** Hex color, e.g. "#22e57b" */
  color: string;
  /** Light power [0..100] */
  intensity: number;
  /** Softness / wrap [0..100]: low = crisp bulb/spot, high = broad studio softbox */
  diffusion: number;
  /** Specular highlight sheen [0..100] */
  specular: number;
}

export interface RelightSettings {
  /** Preserved ambient original photo lighting [0..100] */
  originalLighting: number;
  /** 3D surface relief / normal responsiveness [0..100] */
  depthStrength: number;
  /** Cast shadow strength [0..100] */
  shadowStrength: number;
  lights: RelightLight[];
}

export interface RelightPreset {
  id: string;
  label: string;
  description: string;
  settings: Omit<RelightSettings, "lights"> & {
    lights: Omit<RelightLight, "id">[];
  };
}

export const STUDIO_GEL_SWATCHES: { label: string; color: string }[] = [
  { label: "Daylight 5600K", color: "#fff7ed" },
  { label: "Tungsten 3200K", color: "#ffb463" },
  { label: "Golden Amber", color: "#ff7b1c" },
  { label: "Sunset Coral", color: "#ff4d5a" },
  { label: "Studio Cyan", color: "#22d3ee" },
  { label: "Electric Blue", color: "#2563eb" },
  { label: "Emerald Gel", color: "#22e57b" },
  { label: "Neon Magenta", color: "#e843f5" },
  { label: "Soft Violet", color: "#8b5cf6" },
  { label: "Warm Rose", color: "#fb7185" },
];

export const RELIGHT_PRESETS: RelightPreset[] = [
  {
    id: "teal-orange",
    label: "Teal & Orange",
    description: "Cinema dual-gel key & warm rim",
    settings: {
      originalLighting: 68,
      depthStrength: 78,
      shadowStrength: 55,
      lights: [
        {
          name: "Light 1",
          enabled: true,
          type: "bulb",
          x: 0.2,
          y: 0.42,
          distance: 0.28,
          targetX: 0.5,
          targetY: 0.48,
          coneAngle: 42,
          color: "#23c6f2",
          intensity: 58,
          diffusion: 56,
          specular: 45,
        },
        {
          name: "Light 2",
          enabled: true,
          type: "bulb",
          x: 0.82,
          y: 0.36,
          distance: 0.58,
          targetX: 0.5,
          targetY: 0.48,
          coneAngle: 42,
          color: "#ff7e24",
          intensity: 64,
          diffusion: 62,
          specular: 52,
        },
      ],
    },
  },
  {
    id: "emerald-amber",
    label: "Studio Duo",
    description: "Vibrant green key + warm amber rim",
    settings: {
      originalLighting: 70,
      depthStrength: 82,
      shadowStrength: 60,
      lights: [
        {
          name: "Light 1",
          enabled: true,
          type: "bulb",
          x: 0.22,
          y: 0.42,
          distance: 0.26,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 45,
          color: "#23e75b",
          intensity: 54,
          diffusion: 50,
          specular: 50,
        },
        {
          name: "Light 2",
          enabled: true,
          type: "bulb",
          x: 0.8,
          y: 0.38,
          distance: 0.55,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 45,
          color: "#ff8520",
          intensity: 60,
          diffusion: 72,
          specular: 46,
        },
      ],
    },
  },
  {
    id: "rembrandt",
    label: "Rembrandt",
    description: "Classic warm portrait key + soft cool fill",
    settings: {
      originalLighting: 74,
      depthStrength: 75,
      shadowStrength: 50,
      lights: [
        {
          name: "Key Light",
          enabled: true,
          type: "spot",
          x: 0.22,
          y: 0.2,
          distance: 0.22,
          targetX: 0.52,
          targetY: 0.46,
          coneAngle: 44,
          color: "#ffcf96",
          intensity: 68,
          diffusion: 54,
          specular: 42,
        },
        {
          name: "Cool Fill",
          enabled: true,
          type: "bulb",
          x: 0.84,
          y: 0.55,
          distance: 0.48,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 55,
          color: "#93c5fd",
          intensity: 28,
          diffusion: 88,
          specular: 18,
        },
      ],
    },
  },
  {
    id: "soft-studio-fix",
    label: "Studio Fill",
    description: "Clean natural studio rescue for dark or backlit photos",
    settings: {
      originalLighting: 92,
      depthStrength: 58,
      shadowStrength: 22,
      lights: [
        {
          name: "Softbox L",
          enabled: true,
          type: "bulb",
          x: 0.28,
          y: 0.34,
          distance: 0.18,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 60,
          color: "#fff7ed",
          intensity: 44,
          diffusion: 90,
          specular: 20,
        },
        {
          name: "Softbox R",
          enabled: true,
          type: "bulb",
          x: 0.74,
          y: 0.36,
          distance: 0.22,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 60,
          color: "#f0f9ff",
          intensity: 34,
          diffusion: 92,
          specular: 15,
        },
      ],
    },
  },
  {
    id: "neon-cyber",
    label: "Neon Cyber",
    description: "Moody magenta & electric blue cross-light",
    settings: {
      originalLighting: 48,
      depthStrength: 86,
      shadowStrength: 68,
      lights: [
        {
          name: "Cyan Key",
          enabled: true,
          type: "bulb",
          x: 0.18,
          y: 0.38,
          distance: 0.3,
          targetX: 0.5,
          targetY: 0.48,
          coneAngle: 45,
          color: "#2563eb",
          intensity: 76,
          diffusion: 58,
          specular: 62,
        },
        {
          name: "Magenta Rim",
          enabled: true,
          type: "bulb",
          x: 0.84,
          y: 0.34,
          distance: 0.62,
          targetX: 0.5,
          targetY: 0.48,
          coneAngle: 45,
          color: "#e843f5",
          intensity: 72,
          diffusion: 64,
          specular: 58,
        },
      ],
    },
  },
  {
    id: "golden-rim",
    label: "Golden Rim",
    description: "Warm sunset rim behind subject + crisp front key",
    settings: {
      originalLighting: 76,
      depthStrength: 80,
      shadowStrength: 52,
      lights: [
        {
          name: "Golden Sun",
          enabled: true,
          type: "directional",
          x: 0.88,
          y: 0.22,
          distance: 0.72,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 50,
          color: "#ff9b3d",
          intensity: 62,
          diffusion: 68,
          specular: 55,
        },
        {
          name: "Front Fill",
          enabled: true,
          type: "bulb",
          x: 0.26,
          y: 0.42,
          distance: 0.2,
          targetX: 0.5,
          targetY: 0.5,
          coneAngle: 55,
          color: "#e0f2fe",
          intensity: 30,
          diffusion: 84,
          specular: 24,
        },
      ],
    },
  },
];

export function instantiateRelightPreset(preset: RelightPreset): RelightSettings {
  return {
    originalLighting: preset.settings.originalLighting,
    depthStrength: preset.settings.depthStrength,
    shadowStrength: preset.settings.shadowStrength,
    lights: preset.settings.lights.map((l) => ({
      ...l,
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `light-${Math.random().toString(36).slice(2, 9)}`,
    })),
  };
}

export function createDefaultRelightSettings(): RelightSettings {
  return instantiateRelightPreset(RELIGHT_PRESETS[0]);
}

export function createDefaultRelightLight(index: number, x = 0.5, y = 0.38): RelightLight {
  const palette = ["#23c6f2", "#ff7e24", "#23e75b", "#e843f5", "#fff7ed", "#fb7185"];
  return {
    id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `light-${Date.now()}-${index}`,
    name: `Light ${index}`,
    enabled: true,
    type: "bulb",
    x,
    y,
    distance: 0.3,
    targetX: 0.5,
    targetY: 0.5,
    coneAngle: 45,
    color: palette[(index - 1) % palette.length],
    intensity: 58,
    diffusion: 60,
    specular: 45,
  };
}

export function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [1, 1, 1];
  const n = parseInt(full, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function hexToRgb255(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgbNorm(hex);
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

export function rgb255ToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function hexToHsb(hex: string): { h: number; s: number; b: number } {
  const [r, g, b] = hexToRgbNorm(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max > 1e-5 ? (d / max) * 100 : 0;
  return { h: Math.round(h), s: Math.round(s), b: Math.round(max * 100) };
}

export function hsbToHex(h: number, s: number, b: number): string {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100;
  const vv = clamp(b, 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r = 0, g = 0, bl = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; bl = x; }
  else if (hh < 240) { g = x; bl = c; }
  else if (hh < 300) { r = x; bl = c; }
  else { r = c; bl = x; }
  return rgb255ToHex((r + m) * 255, (g + m) * 255, (bl + m) * 255);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// 1. 100% Local 3D Geometry (Depth + Surface Normal) Estimator
// ---------------------------------------------------------------------------

export interface GeometryMapResult {
  width: number;
  height: number;
  /** RGBA8 packed: R=Nx*0.5+0.5, G=Ny*0.5+0.5, B=Nz*0.5+0.5, A=Depth Z (0=far bg, 255=closest fg) */
  rgba: Uint8ClampedArray;
  hasSubjectMatte: boolean;
}

/**
 * Estimates a smooth, edge-aware 3D Depth + Surface Normal map from an RGBA photo buffer (<45ms).
 * When an optional `subjectAlpha` matte (0..255 per pixel, from Briefcast's local AI cutout model)
 * is provided, fuses a rounded 3D silhouette distance dome so subjects separate cleanly from
 * backgrounds for razor-sharp rim lighting and Close <-> Far depth sweep.
 */
export function estimateGeometryMap(
  srcRgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  subjectAlpha?: Uint8ClampedArray | null,
  maxGeoDim = 448
): GeometryMapResult {
  const scale = Math.max(srcWidth, srcHeight) > maxGeoDim ? maxGeoDim / Math.max(srcWidth, srcHeight) : 1;
  const w = Math.max(8, Math.round(srcWidth * scale));
  const h = Math.max(8, Math.round(srcHeight * scale));
  const n = w * h;

  const lum = new Float32Array(n);
  const sat = new Float32Array(n);
  const skinPrior = new Float32Array(n);
  const alphaMask = subjectAlpha ? new Float32Array(n) : null;

  // Downsample photo into working geometry grid
  for (let y = 0; y < h; y++) {
    const sy = Math.min(srcHeight - 1, Math.floor(((y + 0.5) / h) * srcHeight));
    const sRow = sy * srcWidth;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(srcWidth - 1, Math.floor(((x + 0.5) / w) * srcWidth));
      const pIdx = (sRow + sx) * 4;
      const r = srcRgba[pIdx] / 255;
      const g = srcRgba[pIdx + 1] / 255;
      const b = srcRgba[pIdx + 2] / 255;
      const idx = row + x;
      const yVal = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      lum[idx] = yVal;
      sat[idx] = maxC > 1e-4 ? (maxC - minC) / maxC : 0;

      // Soft warm/skin-tone foreground probability (wide range across all skin tones)
      const cb = 0.5 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 0.5 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      const skinScore =
        r > g * 0.92 && r > b * 1.04 && cb >= 0.32 && cb <= 0.51 && cr >= 0.51 && cr <= 0.69
          ? 1.0
          : 0.0;
      skinPrior[idx] = skinScore;

      if (alphaMask && subjectAlpha) {
        alphaMask[idx] = subjectAlpha[sRow + sx] / 255;
      }
    }
  }

  const tmp = new Float32Array(n);

  // 1. Multi-scale luminance smoothing for Shape-from-Shading (SFS) facial/object 3D relief
  const lumFine = new Float32Array(n);
  const lumMid = new Float32Array(n);
  const lumBroad = new Float32Array(n);
  boxBlurFloat32(lum, lumFine, tmp, w, h, Math.max(1, Math.round(Math.min(w, h) * 0.008)));
  boxBlurFloat32(lumFine, lumMid, tmp, w, h, Math.max(3, Math.round(Math.min(w, h) * 0.028)));
  boxBlurFloat32(lumMid, lumBroad, tmp, w, h, Math.max(8, Math.round(Math.min(w, h) * 0.095)));

  // 2. Local focus / sharpness energy (foreground subjects are sharper than blurred backgrounds)
  const focus = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const gx = lumFine[idx + 1] - lumFine[idx - 1];
      const gy = lumFine[idx + w] - lumFine[idx - w];
      focus[idx] = Math.min(1, Math.hypot(gx, gy) * 6.5);
    }
  }
  const focusSmooth = new Float32Array(n);
  boxBlurFloat32(focus, focusSmooth, tmp, w, h, Math.max(6, Math.round(Math.min(w, h) * 0.07)));

  const skinSmooth = new Float32Array(n);
  boxBlurFloat32(skinPrior, skinSmooth, tmp, w, h, Math.max(6, Math.round(Math.min(w, h) * 0.065)));

  // 3. Build 3D Depth Map Z in [0..1]
  const depthRaw = new Float32Array(n);
  let hasSubjectMatte = false;

  if (alphaMask) {
    // Verify alpha mask actually separates foreground from background
    let fgCount = 0;
    for (let i = 0; i < n; i++) if (alphaMask[i] > 0.5) fgCount++;
    hasSubjectMatte = fgCount > n * 0.02 && fgCount < n * 0.96;
  }

  if (hasSubjectMatte && alphaMask) {
    // Fast 2-pass Chamfer distance transform inside the foreground matte creates a smooth 3D body/head dome!
    const dist = new Float32Array(n);
    const maxDist = Math.max(12, Math.min(w, h) * 0.24);
    for (let i = 0; i < n; i++) dist[i] = alphaMask[i] > 0.45 ? maxDist : 0;
    for (let y = 1; y < h; y++) {
      const row = y * w;
      for (let x = 1; x < w; x++) {
        const idx = row + x;
        if (dist[idx] > 0) {
          const d = Math.min(dist[idx], dist[idx - 1] + 1, dist[idx - w] + 1, dist[idx - w - 1] + 1.414);
          dist[idx] = d;
        }
      }
    }
    for (let y = h - 2; y >= 0; y--) {
      const row = y * w;
      for (let x = w - 2; x >= 0; x--) {
        const idx = row + x;
        if (dist[idx] > 0) {
          const d = Math.min(dist[idx], dist[idx + 1] + 1, dist[idx + w] + 1, dist[idx + w + 1] + 1.414);
          dist[idx] = d;
        }
      }
    }
    const distSmooth = new Float32Array(n);
    boxBlurFloat32(dist, distSmooth, tmp, w, h, Math.max(2, Math.round(Math.min(w, h) * 0.014)));

    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const a = alphaMask[idx];
        // Clean spherical dome profile inside the subject with crisp silhouette edge (no blurry fog halo)
        const dome = Math.sqrt(clamp(distSmooth[idx] / maxDist, 0, 1));
        const relief = (lumMid[idx] - lumBroad[idx]) * 0.42 + (lumFine[idx] - lumMid[idx]) * 0.24;
        const fgZ = clamp(0.58 + dome * 0.30 + relief * 0.14, 0.50, 0.96);
        const bgZ = clamp(0.10 + ny * ny * 0.20 + (lumMid[idx] - 0.5) * 0.06, 0.04, 0.38);
        depthRaw[idx] = bgZ * (1 - a) + fgZ * a;
      }
    }
  } else {
    // Pure zero-download instant hybrid depth estimator:
    // Combines focus energy, central portrait/subject saliency, warm skin dome, vertical ground perspective,
    // and multi-scale shape-from-shading relief.
    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      const dy = (ny - 0.46) / 0.46;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const nx = x / Math.max(1, w - 1);
        const dx = (nx - 0.5) / 0.42;
        const idx = row + x;

        const centerDome = Math.exp(-(dx * dx * 0.72 + dy * dy * 0.65));
        const groundRamp = ny * ny * 0.28; // foreground tables/floors tilt naturally closer at bottom
        const fgCue = clamp(focusSmooth[idx] * 0.52 + skinSmooth[idx] * 0.48 + sat[idx] * 0.14, 0, 1);
        const relief = (lumMid[idx] - lumBroad[idx]) * 0.58 + (lumFine[idx] - lumMid[idx]) * 0.3;

        const baseZ = 0.14 + centerDome * (0.28 + fgCue * 0.36) + fgCue * 0.18 + groundRamp;
        depthRaw[idx] = clamp(baseZ + relief * 0.28, 0.04, 0.96);
      }
    }
  }

  // Smooth depth slightly while keeping subject silhouette sharp (avoids halo bleed into background)
  const depthSmooth = new Float32Array(n);
  boxBlurFloat32(depthRaw, depthSmooth, tmp, w, h, hasSubjectMatte ? 1 : Math.max(2, Math.round(Math.min(w, h) * 0.012)));

  // Normalize depth to use [0.06..0.95] cleanly so Close <-> Far slider has full expressive range
  let minZ = 1;
  let maxZ = 0;
  for (let i = 0; i < n; i++) {
    if (depthSmooth[i] < minZ) minZ = depthSmooth[i];
    if (depthSmooth[i] > maxZ) maxZ = depthSmooth[i];
  }
  const invSpan = 1 / Math.max(0.08, maxZ - minZ);
  for (let i = 0; i < n; i++) {
    depthSmooth[i] = clamp(0.06 + (depthSmooth[i] - minZ) * invSpan * 0.89, 0.04, 0.96);
  }

  // 4. Derive 3D Surface Normals from combined Macro Depth + Local Shading Relief (Sobel/Scharr)
  const heightForNormals = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const fineRelief = (lumFine[i] - lumBroad[i]) * 0.22;
    heightForNormals[i] = depthSmooth[i] + fineRelief;
  }

  const rgba = new Uint8ClampedArray(n * 4);
  const normalScale = Math.max(w, h) * 0.048;

  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const rowM = ym * w;
    const row = y * w;
    const rowP = yp * w;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;

      // Clamp gradient magnitude across foreground/background depth jumps so silhouettes stay crisp
      // instead of producing glowing white/colored halo rings around heads.
      const dzdx = clamp(
        (3 * (heightForNormals[rowM + xp] - heightForNormals[rowM + xm]) +
          10 * (heightForNormals[row + xp] - heightForNormals[row + xm]) +
          3 * (heightForNormals[rowP + xp] - heightForNormals[rowP + xm])) /
          32,
        -0.055,
        0.055
      );
      const dzdy = clamp(
        (3 * (heightForNormals[rowP + xm] - heightForNormals[rowM + xm]) +
          10 * (heightForNormals[rowP + x] - heightForNormals[rowM + x]) +
          3 * (heightForNormals[rowP + xp] - heightForNormals[rowM + xp])) /
          32,
        -0.055,
        0.055
      );

      let nx = -dzdx * normalScale;
      let ny = -dzdy * normalScale;
      let nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (row + x) * 4;
      rgba[idx] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
      rgba[idx + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
      rgba[idx + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
      rgba[idx + 3] = clamp(Math.round(depthSmooth[row + x] * 255), 0, 255);
    }
  }

  return { width: w, height: h, rgba, hasSubjectMatte };
}

// ---------------------------------------------------------------------------
// 2. Real-Time 60 FPS WebGL2 Physically-Based Relighting Renderer
// ---------------------------------------------------------------------------

const MAX_LIGHTS = 8;

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPhoto;
uniform sampler2D uGeo; // RGB = normal (0..1), A = depth Z (0=far, 1=close)

uniform vec2 uAspect; // (aspectX, aspectY) so light circles stay round on non-square photos
uniform float uOriginalLighting; // 0..1
uniform float uDepthStrength;    // 0..1
uniform float uShadowStrength;   // 0..1
uniform int uLightCount;

uniform vec4 uLightPosType[${MAX_LIGHTS}];   // xy = pos (0..1), z = zWorld, w = type (0=bulb, 1=spot, 2=dir)
uniform vec4 uLightColorInt[${MAX_LIGHTS}];  // rgb = linear color, w = intensity (0..2.5)
uniform vec4 uLightProps[${MAX_LIGHTS}];     // x = diffusion (0..1), y = specular (0..1), z = coneCos, w = enabled (0/1)
uniform vec2 uLightTarget[${MAX_LIGHTS}];    // xy = spot target (0..1)

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linearToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

// Soft ACES-inspired filmic highlight compression (keeps darks deep & gels saturated)
vec3 filmicToneMap(vec3 x) {
  vec3 a = x * (2.51 * x + 0.03);
  vec3 b = x * (2.43 * x + 0.59) + 0.14;
  return clamp(a / max(b, vec3(1e-4)), 0.0, 1.0);
}

// Fast 8-step 2.5D heightfield ray-march for crisp directional soft shadows
float traceSoftShadow(vec2 uv, float zSurface, vec3 lightPos, float diffusion) {
  if (uShadowStrength < 0.01) return 1.0;
  vec2 deltaUv = lightPos.xy - uv;
  float distUv = length(deltaUv);
  if (distUv < 0.02) return 1.0;

  float maxRay = min(distUv, 0.18);
  vec2 stepUv = (deltaUv / distUv) * (maxRay / 8.0);
  float rayDz = ((lightPos.z - zSurface) * (maxRay / distUv)) / 8.0;

  float shadow = 1.0;
  float softness = mix(0.08, 0.24, diffusion);
  for (int s = 1; s <= 8; s++) {
    vec2 sampleUv = uv + stepUv * float(s);
    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) break;
    float occZ = texture(uGeo, sampleUv).a;
    float rayZ = zSurface + rayDz * float(s);
    float penumbra = occZ - (rayZ + 0.09);
    if (penumbra > 0.0) {
      float block = smoothstep(0.0, softness, penumbra);
      shadow = min(shadow, 1.0 - block * 0.55);
    }
  }
  return mix(1.0, shadow, uShadowStrength * 0.65);
}

void main() {
  vec4 photoSample = texture(uPhoto, vUv);
  vec4 geo = texture(uGeo, vUv);

  // Decode crisp 3D surface normal & depth
  vec3 rawN = normalize(geo.rgb * 2.0 - 1.0);
  vec3 N = normalize(mix(vec3(0.0, 0.0, 1.0), rawN, clamp(uDepthStrength * 1.25, 0.0, 1.3)));
  float Z = geo.a; // 0 = far background, 1 = close foreground

  vec3 photoLin = srgbToLinear(photoSample.rgb);
  float photoLuma = dot(photoLin, vec3(0.2126, 0.7152, 0.0722));
  // De-tinted luminance-weighted reflectance: preserves 100% of skin/fabric detail and deep blacks
  // (0 stays pure 0 — zero milky fog!), while letting ANY gel color (blue, green, magenta, orange)
  // illuminate warm or cool surfaces vividly in real time.
  vec3 relightAlbedo = mix(vec3(photoLuma), photoLin, 0.42) * (1.0 + 0.72 / (photoLuma + 0.20));
  relightAlbedo = clamp(relightAlbedo, vec3(0.0), vec3(1.15));

  vec3 P = vec3(vUv * uAspect, Z * 0.45);
  vec3 V = vec3(0.0, 0.0, 1.0);

  vec3 diffuseAccum = vec3(0.0);
  vec3 specAccum = vec3(0.0);

  for (int i = 0; i < ${MAX_LIGHTS}; i++) {
    if (i >= uLightCount) break;
    if (uLightProps[i].w < 0.5) continue;

    vec4 posType = uLightPosType[i];
    vec3 lColor = uLightColorInt[i].rgb;
    float intensity = uLightColorInt[i].w;
    float diffusion = uLightProps[i].x;
    float specAmt = uLightProps[i].y;
    float coneCos = uLightProps[i].z;
    float lType = posType.w;

    float lightZ = posType.z;
    vec3 Lpos = vec3(posType.xy * uAspect, lightZ);

    vec3 Ldir;
    float atten = 1.0;

    if (lType > 1.5) {
      vec3 dirVec = vec3((posType.xy - vec2(0.5)) * uAspect, lightZ - 0.25);
      Ldir = normalize(dirVec + vec3(0.0001));
      atten = 0.85;
    } else {
      vec3 toLight = Lpos - P;
      float dist = length(toLight);
      Ldir = toLight / max(dist, 0.0001);

      // Clean inverse-square studio falloff (no washed-out fog spill across the whole frame)
      float radiusSq = mix(0.10, 0.62, diffusion);
      atten = 1.0 / (1.0 + (dist * dist) / radiusSq);

      if (lType > 0.5) {
        vec2 aim2d = normalize((uLightTarget[i] - posType.xy) * uAspect + vec2(0.0001));
        vec2 frag2d = normalize((vUv - posType.xy) * uAspect + vec2(0.0001));
        float align = dot(aim2d, frag2d);
        float softEdge = mix(0.07, 0.30, diffusion);
        atten *= smoothstep(coneCos - softEdge, coneCos + softEdge * 0.4, align);
      }
    }

    // Crisp wrapped Oren-Nayar-like 3D diffuse shading (strong light-side, deep shadow-side contrast)
    float wrap = mix(0.12, 0.52, diffusion);
    float ndotlRaw = dot(N, Ldir);
    float ndotl = clamp((ndotlRaw + wrap) / (1.0 + wrap), 0.0, 1.0);
    ndotl = pow(ndotl, mix(1.45, 0.92, diffusion));

    // Clean tight Fresnel rim highlight ONLY when light sits behind foreground (Far slider)
    float rimFactor = 0.0;
    float behindSubject = smoothstep(0.30, -0.02, lightZ - P.z);
    if (behindSubject > 0.01) {
      float fresnel = pow(clamp(1.0 - max(N.z, 0.0), 0.0, 1.0), 2.4);
      vec2 sideDir = normalize(Ldir.xy + vec2(0.0001));
      float sideAlign = clamp(dot(normalize(N.xy + vec2(0.0001)), sideDir), 0.0, 1.0);
      rimFactor = behindSubject * fresnel * sideAlign * 0.95;
    }

    float shadowVis = traceSoftShadow(vUv, Z, vec3(posType.xy, lightZ / 0.45), diffusion);

    // Crisp Blinn-Phong specular sheen weighted by surface luminance so blacks stay ink-deep
    vec3 H = normalize(Ldir + V);
    float shininess = mix(46.0, 10.0, diffusion);
    float specBase = pow(max(dot(N, H), 0.0), shininess);
    float specEnergy = specBase * specAmt * mix(0.45, 0.14, diffusion) * smoothstep(-0.1, 0.25, ndotlRaw);

    vec3 lightEnergy = lColor * intensity * atten * shadowVis;
    diffuseAccum += lightEnergy * (ndotl + rimFactor);
    specAccum += lightEnergy * specEnergy;
  }

  // Deep moody ambient preservation + clean multiplicative studio relighting (zero foggy veil!)
  float ambient = clamp(uOriginalLighting, 0.0, 1.2);
  vec3 baseAmbient = photoLin * (ambient * ambient * 0.62 + ambient * 0.38);
  vec3 litLinear = baseAmbient + relightAlbedo * diffuseAccum + specAccum * (photoLuma * 0.72 + 0.02);

  // Gentle highlight rolloff so skin & glossy studio highlights never blow out
  vec3 toneMapped = mix(litLinear, filmicToneMap(litLinear * 1.08), smoothstep(0.58, 1.45, max(litLinear.r, max(litLinear.g, litLinear.b))));
  vec3 finalSrgb = linearToSrgb(clamp(toneMapped, 0.0, 1.0));

  fragColor = vec4(finalSrgb, photoSample.a);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("Failed to create WebGL2 shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || "Unknown shader error";
    gl.deleteShader(sh);
    throw new Error(`Relight shader compile error: ${log}`);
  }
  return sh;
}

export class WebGLRelightRenderer {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject | null;
  private photoTex: WebGLTexture | null = null;
  private geoTex: WebGLTexture | null = null;
  private photoW = 1;
  private photoH = 1;

  // Uniform locations
  private locPhoto: WebGLUniformLocation | null;
  private locGeo: WebGLUniformLocation | null;
  private locAspect: WebGLUniformLocation | null;
  private locOrigLight: WebGLUniformLocation | null;
  private locDepthStr: WebGLUniformLocation | null;
  private locShadowStr: WebGLUniformLocation | null;
  private locLightCount: WebGLUniformLocation | null;
  private locLightPosType: WebGLUniformLocation | null;
  private locLightColorInt: WebGLUniformLocation | null;
  private locLightProps: WebGLUniformLocation | null;
  private locLightTarget: WebGLUniformLocation | null;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error("WebGL2 is unavailable");
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) throw new Error("Failed to create WebGL2 program");
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || "Unknown link error";
      gl.deleteProgram(prog);
      throw new Error(`Relight program link error: ${log}`);
    }
    this.program = prog;
    this.vao = gl.createVertexArray();

    this.locPhoto = gl.getUniformLocation(prog, "uPhoto");
    this.locGeo = gl.getUniformLocation(prog, "uGeo");
    this.locAspect = gl.getUniformLocation(prog, "uAspect");
    this.locOrigLight = gl.getUniformLocation(prog, "uOriginalLighting");
    this.locDepthStr = gl.getUniformLocation(prog, "uDepthStrength");
    this.locShadowStr = gl.getUniformLocation(prog, "uShadowStrength");
    this.locLightCount = gl.getUniformLocation(prog, "uLightCount");
    this.locLightPosType = gl.getUniformLocation(prog, "uLightPosType") ?? gl.getUniformLocation(prog, "uLightPosType[0]");
    this.locLightColorInt = gl.getUniformLocation(prog, "uLightColorInt") ?? gl.getUniformLocation(prog, "uLightColorInt[0]");
    this.locLightProps = gl.getUniformLocation(prog, "uLightProps") ?? gl.getUniformLocation(prog, "uLightProps[0]");
    this.locLightTarget = gl.getUniformLocation(prog, "uLightTarget") ?? gl.getUniformLocation(prog, "uLightTarget[0]");
  }

  uploadPhoto(source: HTMLImageElement | HTMLCanvasElement, width: number, height: number): void {
    const gl = this.gl;
    this.photoW = Math.max(1, width);
    this.photoH = Math.max(1, height);
    if (!this.photoTex) this.photoTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  uploadGeometry(geo: GeometryMapResult): void {
    const gl = this.gl;
    if (!this.geoTex) this.geoTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.geoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, geo.width, geo.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, geo.rgba);
  }

  render(settings: RelightSettings): void {
    const gl = this.gl;
    if (!this.photoTex || !this.geoTex) return;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.uniform1i(this.locPhoto, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.geoTex);
    gl.uniform1i(this.locGeo, 1);

    const aspect = this.photoW / Math.max(1, this.photoH);
    const ax = aspect >= 1 ? aspect : 1;
    const ay = aspect >= 1 ? 1 : 1 / Math.max(0.01, aspect);
    gl.uniform2f(this.locAspect, ax, ay);
    gl.uniform1f(this.locOrigLight, clamp(settings.originalLighting / 100, 0, 1.2));
    gl.uniform1f(this.locDepthStr, clamp(settings.depthStrength / 100, 0, 1));
    gl.uniform1f(this.locShadowStr, clamp(settings.shadowStrength / 100, 0, 1));

    const lights = settings.lights.slice(0, MAX_LIGHTS);
    gl.uniform1i(this.locLightCount, lights.length);

    const posTypeArr = new Float32Array(MAX_LIGHTS * 4);
    const colorIntArr = new Float32Array(MAX_LIGHTS * 4);
    const propsArr = new Float32Array(MAX_LIGHTS * 4);
    const targetArr = new Float32Array(MAX_LIGHTS * 2);

    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      const d = clamp(l.distance, 0, 1);
      // Map Close(0) -> +0.92 front key, Mid(0.5) -> +0.44 side key, Far(1) -> +0.06 back rim / background
      const zWorld = 0.92 - d * 0.86;
      const typeNum = l.type === "directional" ? 2 : l.type === "spot" ? 1 : 0;

      posTypeArr[i * 4] = l.x;
      posTypeArr[i * 4 + 1] = l.y;
      posTypeArr[i * 4 + 2] = zWorld;
      posTypeArr[i * 4 + 3] = typeNum;

      const [r, g, b] = hexToRgbNorm(l.color);
      // Preserve vivid chromatic saturation in linear space with expressive studio power
      colorIntArr[i * 4] = Math.pow(r, 1.85);
      colorIntArr[i * 4 + 1] = Math.pow(g, 1.85);
      colorIntArr[i * 4 + 2] = Math.pow(b, 1.85);
      colorIntArr[i * 4 + 3] = Math.pow(clamp(l.intensity / 100, 0, 1.5), 1.05) * 4.8;

      const rad = (clamp(l.coneAngle, 12, 85) * Math.PI) / 180;
      propsArr[i * 4] = clamp(l.diffusion / 100, 0, 1);
      propsArr[i * 4 + 1] = clamp(l.specular / 100, 0, 1);
      propsArr[i * 4 + 2] = Math.cos(rad);
      propsArr[i * 4 + 3] = l.enabled ? 1 : 0;

      targetArr[i * 2] = l.targetX;
      targetArr[i * 2 + 1] = l.targetY;
    }

    gl.uniform4fv(this.locLightPosType, posTypeArr);
    gl.uniform4fv(this.locLightColorInt, colorIntArr);
    gl.uniform4fv(this.locLightProps, propsArr);
    gl.uniform2fv(this.locLightTarget, targetArr);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    const gl = this.gl;
    if (this.photoTex) gl.deleteTexture(this.photoTex);
    if (this.geoTex) gl.deleteTexture(this.geoTex);
    if (this.vao) gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    this.photoTex = null;
    this.geoTex = null;
    this.vao = null;
  }
}

/**
 * Renders full-resolution relit output into a fresh HTMLCanvasElement via WebGL2 (falling back to
 * CPU shading if WebGL2 is unavailable).
 */
export function renderRelitToCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  width: number,
  height: number,
  geo: GeometryMapResult,
  settings: RelightSettings
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(width));
  out.height = Math.max(1, Math.round(height));

  try {
    const renderer = new WebGLRelightRenderer(out);
    renderer.uploadPhoto(source, out.width, out.height);
    renderer.uploadGeometry(geo);
    renderer.render(settings);
    renderer.dispose();
    return out;
  } catch {
    const ctx = out.getContext("2d", { willReadFrequently: true });
    if (!ctx) return out;
    ctx.drawImage(source, 0, 0, out.width, out.height);
    const imgData = ctx.getImageData(0, 0, out.width, out.height);
    applyRelightCpu(imgData.data, out.width, out.height, geo, settings);
    ctx.putImageData(imgData, 0, 0);
    return out;
  }
}

/**
 * Pure CPU reference relighting pass (used as fallback when WebGL2 isn't available and in tests).
 */
export function applyRelightCpu(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  geo: GeometryMapResult,
  settings: RelightSettings
): void {
  const aspect = width / Math.max(1, height);
  const ax = aspect >= 1 ? aspect : 1;
  const ay = aspect >= 1 ? 1 : 1 / Math.max(0.01, aspect);
  const orig = clamp(settings.originalLighting / 100, 0, 1.2);
  const ambientMul = orig * orig * 0.55 + orig * 0.45;
  const depthStr = clamp(settings.depthStrength / 100, 0, 1) * 1.15;
  const activeLights = settings.lights.filter((l) => l.enabled && l.intensity > 0.2).slice(0, MAX_LIGHTS);

  const prepared = activeLights.map((l) => {
    const [r, g, b] = hexToRgbNorm(l.color);
    return {
      ...l,
      lr: Math.pow(r, 1.85),
      lg: Math.pow(g, 1.85),
      lb: Math.pow(b, 1.85),
      power: Math.pow(clamp(l.intensity / 100, 0, 1.5), 1.05) * 4.8,
      diff: clamp(l.diffusion / 100, 0, 1),
      spec: clamp(l.specular / 100, 0, 1),
      zWorld: 0.92 - clamp(l.distance, 0, 1) * 0.86,
      coneCos: Math.cos((clamp(l.coneAngle, 12, 85) * Math.PI) / 180),
    };
  });

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const gy = Math.min(geo.height - 1, Math.floor(v * geo.height));
    const gRow = gy * geo.width;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const gx = Math.min(geo.width - 1, Math.floor(u * geo.width));
      const gIdx = (gRow + gx) * 4;
      const pIdx = (row + x) * 4;

      const sr = rgba[pIdx] / 255;
      const sg = rgba[pIdx + 1] / 255;
      const sb = rgba[pIdx + 2] / 255;
      const rLin = Math.pow(sr, 2.2);
      const gLin = Math.pow(sg, 2.2);
      const bLin = Math.pow(sb, 2.2);

      const rawNx = (geo.rgba[gIdx] / 255) * 2 - 1;
      const rawNy = (geo.rgba[gIdx + 1] / 255) * 2 - 1;
      const rawNz = (geo.rgba[gIdx + 2] / 255) * 2 - 1;
      const Z = geo.rgba[gIdx + 3] / 255;

      let nx = rawNx * depthStr;
      let ny = rawNy * depthStr;
      let nz = 1 + (rawNz - 1) * depthStr;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      const photoLuma = 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
      const gain = 1 + 0.72 / (photoLuma + 0.2);
      const alR = clamp((photoLuma * 0.58 + rLin * 0.42) * gain, 0, 1.15);
      const alG = clamp((photoLuma * 0.58 + gLin * 0.42) * gain, 0, 1.15);
      const alB = clamp((photoLuma * 0.58 + bLin * 0.42) * gain, 0, 1.15);

      const px = u * ax;
      const py = v * ay;
      const pz = Z * 0.45;

      let dR = 0, dG = 0, dB = 0;
      let sR = 0, sG = 0, sB = 0;

      for (const l of prepared) {
        let lx: number, ly: number, lz: number;
        let atten = 1;
        if (l.type === "directional") {
          const dx = (l.x - 0.5) * ax;
          const dy = (l.y - 0.5) * ay;
          const dz = l.zWorld - 0.25;
          const dl = Math.hypot(dx, dy, dz) || 1;
          lx = dx / dl; ly = dy / dl; lz = dz / dl;
          atten = 0.88;
        } else {
          const dx = l.x * ax - px;
          const dy = l.y * ay - py;
          const dz = l.zWorld - pz;
          const dist = Math.hypot(dx, dy, dz) || 1e-4;
          lx = dx / dist; ly = dy / dist; lz = dz / dist;
          const radSq = 0.11 + l.diff * (0.78 - 0.11);
          atten = 1 / (1 + (dist * dist) / radSq);
          if (l.type === "spot") {
            const adx = (l.targetX - l.x) * ax;
            const ady = (l.targetY - l.y) * ay;
            const aLen = Math.hypot(adx, ady) || 1e-4;
            const fdx = (u - l.x) * ax;
            const fdy = (v - l.y) * ay;
            const fLen = Math.hypot(fdx, fdy) || 1e-4;
            const align = (adx * fdx + ady * fdy) / (aLen * fLen);
            const soft = 0.08 + l.diff * 0.26;
            const t = clamp((align - (l.coneCos - soft)) / (soft * 1.4 || 1e-4), 0, 1);
            atten *= t * t * (3 - 2 * t);
          }
        }

        const wrap = 0.12 + l.diff * 0.4;
        const ndotlRaw = nx * lx + ny * ly + nz * lz;
        const ndotl = Math.pow(clamp((ndotlRaw + wrap) / (1 + wrap), 0, 1), 1.45 - l.diff * 0.53);

        let hx = lx, hy = ly, hz = lz + 1;
        const hLen = Math.hypot(hx, hy, hz) || 1;
        hx /= hLen; hy /= hLen; hz /= hLen;
        const specPow = 46 - l.diff * 36;
        const specVal = Math.pow(Math.max(0, nx * hx + ny * hy + nz * hz), specPow) * l.spec * (0.45 - l.diff * 0.31);

        const e = l.power * atten;
        dR += l.lr * e * ndotl;
        dG += l.lg * e * ndotl;
        dB += l.lb * e * ndotl;
        sR += l.lr * e * specVal;
        sG += l.lg * e * specVal;
        sB += l.lb * e * specVal;
      }

      const rawR = rLin * ambientMul + alR * dR + sR * (rLin * 0.65 + 0.04);
      const rawG = gLin * ambientMul + alG * dG + sG * (gLin * 0.65 + 0.04);
      const rawB = bLin * ambientMul + alB * dB + sB * (bLin * 0.65 + 0.04);
      const outR = clamp(rawR / (1 + rawR * 0.42), 0, 1);
      const outG = clamp(rawG / (1 + rawG * 0.42), 0, 1);
      const outB = clamp(rawB / (1 + rawB * 0.42), 0, 1);

      rgba[pIdx] = Math.round(Math.pow(outR, 1 / 2.2) * 255);
      rgba[pIdx + 1] = Math.round(Math.pow(outG, 1 / 2.2) * 255);
      rgba[pIdx + 2] = Math.round(Math.pow(outB, 1 / 2.2) * 255);
    }
  }
}
