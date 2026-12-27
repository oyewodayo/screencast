// src/utils/cinemaLooks.ts
//
// Complete library of 13 deterministic Subject-Split Relighting & Cinema Looks
// (matching & extending every look from the cinema relighting workflow: Golden Hour
// window gobos, One Lamp at Night, Pink & Blue Neon, Teal & Orange, Old Film 35mm,
// Selective Color Pop, High-Contrast Mono, Red Room, Emerald Studio, Purple Glow,
// Pink Dream, Cold Morning, and Natural Cinema with halo-free bokeh) plus Print Film
// Stock metadata and clean default factories.

import type {
  CinemaAutoCleanSpec,
  CinemaFilmOpticsSpec,
  CinemaNeonWashSpec,
  CinemaRimLightSpec,
  CinemaRoomLampSpec,
  CinemaSelectiveColorSpec,
  CinemaSplitBranchGrade,
  CinemaSplitToneSpec,
  CinemaWindowGoboSpec,
  ClipCinemaLook,
  PrintFilmStock,
} from "./videoEditTypes";

export const DEFAULT_AUTO_CLEAN: CinemaAutoCleanSpec = {
  enabled: false,
  targetP95: 0.74,
  wbStrength: 0.25,
  satBoost: 1.22,
  contrast: 1.1,
  highlightRolloff: 0.8,
};

export const DEFAULT_SPLIT_BRANCH: CinemaSplitBranchGrade = {
  greyMix: 0,
  gamma: 1,
  contrast: 1,
  pivot: 0.45,
  offset: 0,
  tintRgb: [1, 1, 1],
  saturation: 1,
};

export const DEFAULT_RIM_LIGHT: CinemaRimLightSpec = {
  enabled: false,
  color: [0.95, 0.62, 0.26],
  strength: 1,
  shiftX: 0.009,
  shiftY: 0.003,
  blur: 0.0025,
  thinProtect: 0.65,
};

export const DEFAULT_ROOM_LAMP: CinemaRoomLampSpec = {
  enabled: false,
  x: 0.84,
  y: 0.3,
  radius: 0.24,
  color: [0.52, 0.29, 0.09],
  intensity: 1,
};

export const DEFAULT_NEON_WASH: CinemaNeonWashSpec = {
  enabled: false,
  leftColor: [1.0, 0.1, 0.52],
  rightColor: [0.05, 0.62, 1.0],
  baseBoost: 0.05,
  roomGain: 1.05,
  subjectMix: 0.7,
  subjectFloor: 0.34,
};

export const DEFAULT_WINDOW_GOBO: CinemaWindowGoboSpec = {
  enabled: false,
  angleDeg: 18,
  paneW: 0.17,
  paneH: 0.15,
  gap: 0.14,
  blur: 0.012,
  insideMul: 1.38,
  outsideMul: 0.4,
  offsetX: 0,
  offsetY: 0,
};

export const DEFAULT_SELECTIVE_COLOR: CinemaSelectiveColorSpec = {
  enabled: false,
  hueCenterDeg: 335,
  hueWidthDeg: 28,
  hueSoftnessDeg: 14,
  satMin: 0.18,
  satBoost: 1.7,
  protectSkin: true,
};

export const DEFAULT_FILM_OPTICS: CinemaFilmOpticsSpec = {
  halationEnabled: false,
  halationThreshold: 0.66,
  halationRadius: 0.015,
  halationColor: [0.9, 0.4, 0.18],
  halationStrength: 0.85,
  bloomEnabled: false,
  bloomThreshold: 0.42,
  bloomRadius: 0.02,
  bloomColor: [0.4, 0.31, 0.36],
  bloomStrength: 0.65,
  grainAmount: 0,
  grainSize: 1.0,
  gateWeavePx: 0,
  vignetteAmount: 0,
  vignetteFeather: 0.55,
};

export const DEFAULT_SPLIT_TONE: CinemaSplitToneSpec = {
  enabled: false,
  shadowColor: [0.18, 0.42, 0.58],
  highlightColor: [0.92, 0.68, 0.42],
  balance: 0,
  strength: 0.45,
};

export function createEmptyCinemaLook(): ClipCinemaLook {
  return {
    autoClean: { ...DEFAULT_AUTO_CLEAN },
    subjectSplit: {
      enabled: false,
      subject: { ...DEFAULT_SPLIT_BRANCH, tintRgb: [1, 1, 1] },
      room: { ...DEFAULT_SPLIT_BRANCH, tintRgb: [1, 1, 1] },
      roomBokeh: 0,
    },
    rimLights: {
      left: { ...DEFAULT_RIM_LIGHT, color: [0.18, 0.35, 0.7] },
      right: { ...DEFAULT_RIM_LIGHT, color: [0.95, 0.57, 0.21] },
    },
    roomLight: {
      lamp: { ...DEFAULT_ROOM_LAMP },
      neonWash: { ...DEFAULT_NEON_WASH },
      windowGobo: { ...DEFAULT_WINDOW_GOBO },
    },
    selectiveColor: { ...DEFAULT_SELECTIVE_COLOR },
    filmOptics: { ...DEFAULT_FILM_OPTICS },
    printStock: { stock: "none", intensity: 0.85 },
    colorDensity: 0,
    splitTone: { ...DEFAULT_SPLIT_TONE },
  };
}

export interface CinemaLookPreset {
  id: string;
  name: string;
  shortName: string;
  tagline: string;
  swatch: [string, string, string];
  needsMatte: boolean;
  build: (existingMatte?: { mattePath?: string; sourcePath?: string; lockedGainRgb?: [number, number, number] }) => ClipCinemaLook;
}

function withPreservedRefs(
  look: ClipCinemaLook,
  existing?: { mattePath?: string; sourcePath?: string; lockedGainRgb?: [number, number, number] }
): ClipCinemaLook {
  if (!existing) return look;
  return {
    ...look,
    autoClean: look.autoClean
      ? { ...look.autoClean, ...(existing.lockedGainRgb ? { lockedGainRgb: existing.lockedGainRgb } : {}) }
      : look.autoClean,
    subjectSplit: look.subjectSplit
      ? {
          ...look.subjectSplit,
          ...(existing.mattePath ? { mattePath: existing.mattePath } : {}),
          ...(existing.sourcePath ? { sourcePath: existing.sourcePath } : {}),
        }
      : look.subjectSplit,
  };
}

export const CINEMA_LOOK_PRESETS: CinemaLookPreset[] = [
  {
    id: "golden-hour",
    name: "Golden Hour",
    shortName: "Golden",
    tagline: "Tilted sunlit window-pane gobo + warm right rim light",
    swatch: ["#f59e0b", "#b45309", "#451a03"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "golden-hour",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, tintRgb: [1.1, 0.9, 0.68] },
            room: { ...DEFAULT_SPLIT_BRANCH, tintRgb: [1.0, 0.72, 0.42] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: false },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.75, 0.52, 0.24], strength: 1.0 },
          },
          roomLight: {
            lamp: { ...DEFAULT_ROOM_LAMP, enabled: false },
            neonWash: { ...DEFAULT_NEON_WASH, enabled: false },
            windowGobo: {
              ...DEFAULT_WINDOW_GOBO,
              enabled: true,
              angleDeg: 18,
              paneW: 0.17,
              paneH: 0.15,
              gap: 0.14,
              blur: 0.012,
              insideMul: 1.38,
              outsideMul: 0.4,
            },
          },
        },
        ex
      );
    },
  },
  {
    id: "one-lamp-night",
    name: "One Lamp at Night",
    shortName: "Night Lamp",
    tagline: "Midnight room, warm practical lamp + warm/blue dual rim",
    swatch: ["#1d4ed8", "#1e3a8a", "#f97316"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "one-lamp-night",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.35, tintRgb: [0.53, 0.62, 0.86] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.55, gamma: 1.35, tintRgb: [0.19, 0.34, 0.74] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.18, 0.35, 0.7], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.95, 0.57, 0.21], strength: 1.0 },
          },
          roomLight: {
            lamp: {
              enabled: true,
              x: 0.84,
              y: 0.3,
              radius: 0.24,
              color: [0.52, 0.29, 0.09],
              intensity: 1.0,
              subjectSpill: 1.0,
              subjectSpillX: 0.78,
              subjectSpillY: 0.39,
              subjectSpillRadius: 0.32,
              subjectSpillMulRgb: [1.62, 1.22, 1.0],
            },
            neonWash: { ...DEFAULT_NEON_WASH, enabled: false },
            windowGobo: { ...DEFAULT_WINDOW_GOBO, enabled: false },
          },
        },
        ex
      );
    },
  },
  {
    id: "pink-blue-neon",
    name: "Pink & Blue Lights",
    shortName: "Pink & Blue",
    tagline: "Neon magenta-to-cyan room wash + dual rim lights",
    swatch: ["#ec4899", "#8b5cf6", "#0ea5e9"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "pink-blue-neon",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.45, tintRgb: [1, 1, 1] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.15, tintRgb: [1, 1, 1] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.9, 0.14, 0.54], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.09, 0.68, 0.9], strength: 1.0 },
          },
          roomLight: {
            lamp: { ...DEFAULT_ROOM_LAMP, enabled: false },
            neonWash: {
              enabled: true,
              leftColor: [1.0, 0.1, 0.52],
              rightColor: [0.05, 0.62, 1.0],
              baseBoost: 0.05,
              roomGain: 1.05,
              subjectMix: 0.7,
              subjectFloor: 0.34,
            },
            windowGobo: { ...DEFAULT_WINDOW_GOBO, enabled: false },
          },
        },
        ex
      );
    },
  },
  {
    id: "teal-orange",
    name: "Teal & Orange",
    shortName: "Teal & Org",
    tagline: "Deep cyan room behind warm punchy cinematic subject",
    swatch: ["#0891b2", "#0e7490", "#fb923c"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "teal-orange",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, contrast: 1.08, tintRgb: [1.07, 0.95, 0.84] },
            room: {
              ...DEFAULT_SPLIT_BRANCH,
              greyMix: 0.5,
              gamma: 1.18,
              tintRgb: [0.55, 0.94, 1.0],
              shadowTintRgb: [-0.02, 0.05, 0.075],
            },
            roomBokeh: 0,
          },
        },
        ex
      );
    },
  },
  {
    id: "old-film",
    name: "Old Film 35mm",
    shortName: "Old Film",
    tagline: "Faded blacks, warm halation, grain, gate weave & vignette",
    swatch: ["#d97706", "#78716c", "#292524"],
    needsMatte: false,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      const wholeBranch: CinemaSplitBranchGrade = {
        ...DEFAULT_SPLIT_BRANCH,
        greyMix: 0.38,
        contrast: 0.86,
        pivot: 0.5,
        offset: 0.02,
        tintRgb: [1.06, 0.98, 0.8],
      };
      return withPreservedRefs(
        {
          ...base,
          presetId: "old-film",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...wholeBranch },
            room: { ...wholeBranch },
            roomBokeh: 0,
          },
          filmOptics: {
            ...DEFAULT_FILM_OPTICS,
            halationEnabled: true,
            halationThreshold: 0.66,
            halationRadius: 0.015,
            halationColor: [0.9, 0.4, 0.18],
            halationStrength: 1.0,
            grainAmount: 0.026,
            grainSize: 1.0,
            gateWeavePx: 2.0,
            vignetteAmount: 0.3,
            vignetteFeather: 0.55,
            blackLiftRgb: [0.045, 0.035, 0.05],
          },
        },
        ex
      );
    },
  },
  {
    id: "selective-pop",
    name: "Only the Pink (Pop)",
    shortName: "Color Pop",
    tagline: "Isolates one vivid hue while keeping skin & room dark B&W",
    swatch: ["#ec4899", "#3f3f46", "#18181b"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "selective-pop",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.25, tintRgb: [0.92, 0.92, 0.92] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.25, tintRgb: [0.62, 0.62, 0.62] },
            roomBokeh: 0,
          },
          selectiveColor: {
            enabled: true,
            hueCenterDeg: 335,
            hueWidthDeg: 28,
            hueSoftnessDeg: 14,
            satMin: 0.16,
            satBoost: 1.7,
            protectSkin: true,
          },
        },
        ex
      );
    },
  },
  {
    id: "bw-noir",
    name: "Black & White",
    shortName: "B&W Noir",
    tagline: "Dark sculpted monochrome room with high-contrast subject",
    swatch: ["#fafafa", "#71717a", "#09090b"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "bw-noir",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.12, contrast: 1.16, pivot: 0.45, offset: 0.02 },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.7, tintRgb: [0.62, 0.62, 0.62] },
            roomBokeh: 0,
          },
        },
        ex
      );
    },
  },
  {
    id: "red-room",
    name: "Red Room",
    shortName: "Red Room",
    tagline: "Crimson ambient backdrop with dual red rim lighting",
    swatch: ["#ef4444", "#991b1b", "#450a0a"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "red-room",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.45, tintRgb: [0.99, 0.55, 0.5] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.25, tintRgb: [1.03, 0.07, 0.06] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.95, 0.15, 0.1], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.95, 0.15, 0.1], strength: 1.0 },
          },
        },
        ex
      );
    },
  },
  {
    id: "emerald-studio",
    name: "Emerald Green",
    shortName: "Emerald",
    tagline: "Emerald room + corner glow, skin-safe subject & dual rim",
    swatch: ["#10b981", "#047857", "#064e3b"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "emerald-studio",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.15, tintRgb: [0.9, 0.95, 0.82] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.45, tintRgb: [0.1, 0.59, 0.38] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.3, 0.85, 0.38], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.55, 0.41, 0.22], strength: 1.0 },
          },
          roomLight: {
            lamp: {
              enabled: true,
              x: 0.12,
              y: 0.25,
              radius: 0.24,
              color: [0.1, 0.17, 0.05],
              intensity: 1.0,
            },
            neonWash: { ...DEFAULT_NEON_WASH, enabled: false },
            windowGobo: { ...DEFAULT_WINDOW_GOBO, enabled: false },
          },
        },
        ex
      );
    },
  },
  {
    id: "purple-glow",
    name: "Purple Glow",
    shortName: "Purple",
    tagline: "Violet room halo with symmetrical purple rim light",
    swatch: ["#a855f7", "#6b21a8", "#3b0764"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "purple-glow",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.35, tintRgb: [0.84, 0.71, 0.93] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 1.0, gamma: 1.2, tintRgb: [0.58, 0.26, 1.0] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.68, 0.32, 0.9], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.68, 0.32, 0.9], strength: 1.0 },
          },
          roomLight: {
            lamp: {
              enabled: true,
              x: 0.5,
              y: 0.3,
              radius: 0.3,
              color: [0.23, 0.09, 0.29],
              intensity: 1.0,
            },
            neonWash: { ...DEFAULT_NEON_WASH, enabled: false },
            windowGobo: { ...DEFAULT_WINDOW_GOBO, enabled: false },
          },
        },
        ex
      );
    },
  },
  {
    id: "pink-dream",
    name: "Pink Dream",
    shortName: "Pink Dream",
    tagline: "Pastel rose tint with wide dreamy Pro-Mist bloom haze",
    swatch: ["#f472b6", "#fbcfe8", "#831843"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "pink-dream",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, contrast: 0.94, pivot: 0.5, tintRgb: [1.06, 0.95, 1.0] },
            room: { ...DEFAULT_SPLIT_BRANCH, tintRgb: [1.06, 0.8, 0.92] },
            roomBokeh: 0,
          },
          filmOptics: {
            ...DEFAULT_FILM_OPTICS,
            bloomEnabled: true,
            bloomThreshold: 0.42,
            bloomRadius: 0.02,
            bloomColor: [0.4, 0.31, 0.36],
            bloomStrength: 1.0,
            blackLiftRgb: [0.05, 0.02, 0.045],
          },
        },
        ex
      );
    },
  },
  {
    id: "cold-morning",
    name: "Cold Morning",
    shortName: "Cold Morn",
    tagline: "Crisp cool Nordic window wash + pale blue left rim",
    swatch: ["#bae6fd", "#64748b", "#1e293b"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "cold-morning",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.15, tintRgb: [0.95, 1.0, 1.04] },
            room: { ...DEFAULT_SPLIT_BRANCH, greyMix: 0.45, gamma: 1.1, tintRgb: [0.78, 0.92, 1.06] },
            roomBokeh: 0,
          },
          rimLights: {
            left: { ...DEFAULT_RIM_LIGHT, enabled: true, color: [0.45, 0.54, 0.6], strength: 1.0 },
            right: { ...DEFAULT_RIM_LIGHT, enabled: false },
          },
          roomLight: {
            lamp: {
              enabled: true,
              x: 0.05,
              y: 0.25,
              radius: 0.4,
              color: [0.14, 0.17, 0.21],
              intensity: 1.0,
            },
            neonWash: { ...DEFAULT_NEON_WASH, enabled: false },
            windowGobo: { ...DEFAULT_WINDOW_GOBO, enabled: false },
          },
        },
        ex
      );
    },
  },
  {
    id: "natural-cinema",
    name: "Natural Cinema",
    shortName: "Natural",
    tagline: "Balanced film S-curve, clean skin & halo-free room bokeh",
    swatch: ["#f5d0a9", "#cbd5e1", "#334155"],
    needsMatte: true,
    build: (ex) => {
      const base = createEmptyCinemaLook();
      return withPreservedRefs(
        {
          ...base,
          presetId: "natural-cinema",
          autoClean: { ...DEFAULT_AUTO_CLEAN, enabled: true },
          subjectSplit: {
            enabled: true,
            subject: {
              ...DEFAULT_SPLIT_BRANCH,
              saturation: 1.1,
              highlightTintRgb: [1.0, 0.98, 1.05],
              toneCurve: [0.0, -0.025, 0.015, 0.025, -0.03],
            },
            room: {
              ...DEFAULT_SPLIT_BRANCH,
              saturation: 0.7,
              tintRgb: [0.98, 1.0, 0.98],
              toneCurve: [0.0, 0.03, 0.065, 0.02, -0.14],
            },
            roomBokeh: 0.0022,
          },
        },
        ex
      );
    },
  },
];

export const PRINT_FILM_STOCKS: Array<{
  id: PrintFilmStock;
  label: string;
  desc: string;
}> = [
  { id: "none", label: "None (Digital)", desc: "Clean neutral color" },
  { id: "kodak-2383-d65", label: "Kodak 2383 (D65)", desc: "Theatrical print: cyan shadows, rich golden highlights" },
  { id: "kodak-2383-d55", label: "Kodak 2383 Warm (D55)", desc: "Warm golden print for portraits & narrative" },
  { id: "kodak-5219", label: "Kodak Vision3 500T", desc: "Velvety negative latitude & organic amber tones" },
  { id: "fuji-3513", label: "Fujifilm Eterna 3513", desc: "Signature emerald greens & soft skin highlights" },
  { id: "cinestill-800t", label: "CineStill 800T", desc: "Tungsten night stock: electric cyan shadows & sodium highlights" },
  { id: "ilford-hp5", label: "Ilford HP5 Plus 400", desc: "Classic panchromatic silver-halide B&W film" },
];

export function hexToRgb01(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  if (full.length !== 6) return [1, 1, 1];
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgb01ToHex(rgb: readonly [number, number, number]): string {
  const ch = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}
