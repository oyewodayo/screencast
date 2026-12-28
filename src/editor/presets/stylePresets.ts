// src/editor/presets/stylePresets.ts
//
// Phase D — Reusable & Shareable `.briefpreset` Style Macros + Brand Kit Scene Builders.
// Lets creators capture any clip's Color Filter, 3D LUT Grade, Visual FX, Camera Motion,
// Transition-In, and Speed into a portable `.briefpreset` JSON macro, apply it in 1 click
// to one or all clips, and import/export preset packs across machines or clients.

import type {
  Clip,
  ClipColorFilter,
  ClipFx,
  ClipGrade,
  ClipKenBurns,
  ClipTransitionIn,
} from "../../utils/videoEditTypes";
import {
  brandFontToTitleFontId,
  contrastTextForHex,
  type BrandKit,
} from "../../utils/brandKit";
import {
  STAGE_HEIGHT,
  defaultStageProps,
  type StageElement,
  type StageScene,
} from "../../utils/stage/stageTypes";

export const STYLE_PRESETS_STORAGE_KEY = "briefcast.editor.stylePresets.v1";

export interface StyleMacroPatch {
  colorFilter?: ClipColorFilter;
  grade?: ClipGrade;
  fx?: ClipFx;
  kenBurns?: ClipKenBurns;
  transitionIn?: ClipTransitionIn;
  speed?: number;
}

export interface StyleMacroPreset {
  schemaVersion: 1;
  id: string;
  name: string;
  category: "YouTube" | "Cinema" | "Shorts" | "Tutorial" | "Stylized" | "Custom";
  description: string;
  accent: string;
  builtin?: boolean;
  createdAt: number;
  patch: StyleMacroPatch;
}

export interface BriefPresetPack {
  format: "briefcast-preset-pack";
  schemaVersion: 1;
  exportedAt: number;
  presets: StyleMacroPreset[];
}

export const BUILTIN_STYLE_MACROS: StyleMacroPreset[] = [
  {
    schemaVersion: 1,
    id: "builtin-youtube-crisp",
    name: "YouTube Crisp",
    category: "YouTube",
    description: "Vibrant punch, subtle contrast lift, and clean 0.35s crossfade.",
    accent: "#ef4444",
    builtin: true,
    createdAt: 0,
    patch: {
      colorFilter: { preset: "vibrant", intensity: 0.45 },
      grade: { contrast: 0.12, saturation: 0.1, exposure: 0.08 },
      transitionIn: { type: "fade", duration: 0.35 },
    },
  },
  {
    schemaVersion: 1,
    id: "builtin-cinematic-essay",
    name: "Cinematic Essay",
    category: "Cinema",
    description: "Soft film stock 3D LUT, slow zoom-in, and smooth dip-to-black cut.",
    accent: "#f59e0b",
    builtin: true,
    createdAt: 0,
    patch: {
      grade: { look: { name: "film", intensity: 0.8 }, contrast: 0.1 },
      kenBurns: { preset: "zoom-in", intensity: 0.3 },
      transitionIn: { type: "fadeblack", duration: 0.6 },
    },
  },
  {
    schemaVersion: 1,
    id: "builtin-high-energy-short",
    name: "High-Energy Short",
    category: "Shorts",
    description: "Teal & orange blockbuster grade, punch-in zoom, whip pan, 1.1× pace.",
    accent: "#a855f7",
    builtin: true,
    createdAt: 0,
    patch: {
      grade: { look: { name: "tealorange", intensity: 0.72 }, contrast: 0.15 },
      kenBurns: { preset: "punch-in", intensity: 0.45 },
      transitionIn: { type: "whip", duration: 0.3 },
      speed: 1.1,
    },
  },
  {
    schemaVersion: 1,
    id: "builtin-tech-tutorial",
    name: "Tech Tutorial Clean",
    category: "Tutorial",
    description: "Neutral clarity boost for crisp UI text and quick fades.",
    accent: "#38bdf8",
    builtin: true,
    createdAt: 0,
    patch: {
      grade: { contrast: 0.08, highlights: 0.05, saturation: 0.06 },
      transitionIn: { type: "fade", duration: 0.25 },
    },
  },
  {
    schemaVersion: 1,
    id: "builtin-moody-doc",
    name: "Moody Documentary",
    category: "Cinema",
    description: "Cool faded shadows, subtle vignette, gentle drift, and dissolve.",
    accent: "#64748b",
    builtin: true,
    createdAt: 0,
    patch: {
      colorFilter: { preset: "vignette", intensity: 0.4 },
      grade: { look: { name: "moody", intensity: 0.82 } },
      kenBurns: { preset: "drift", intensity: 0.35 },
      transitionIn: { type: "dissolve", duration: 0.65 },
    },
  },
  {
    schemaVersion: 1,
    id: "builtin-cyber-glitch",
    name: "Cyber Glitch Pop",
    category: "Stylized",
    description: "Neon night palette, RGB split chromatic shift, and glitch transition.",
    accent: "#2dd4bf",
    builtin: true,
    createdAt: 0,
    patch: {
      grade: { look: { name: "cyber", intensity: 0.75 } },
      fx: { kind: "rgbsplit", intensity: 0.45 },
      transitionIn: { type: "glitch", duration: 0.35 },
    },
  },
];

/** Extracts a reusable StyleMacroPatch from an existing timeline clip. */
export function capturePresetFromClip(
  clip: Clip,
  name: string,
  description?: string
): StyleMacroPreset {
  const patch: StyleMacroPatch = {};
  if (clip.colorFilter && clip.colorFilter.preset !== "none") {
    patch.colorFilter = { ...clip.colorFilter };
  }
  if (clip.grade) {
    patch.grade = {
      ...clip.grade,
      look: clip.grade.look ? { ...clip.grade.look } : undefined,
      lut: clip.grade.lut ? { ...clip.grade.lut } : undefined,
    };
  }
  if (clip.fx) patch.fx = { ...clip.fx };
  if (clip.kenBurns) patch.kenBurns = { ...clip.kenBurns };
  if (clip.transitionIn) patch.transitionIn = { ...clip.transitionIn };
  if (clip.speed && Math.abs(clip.speed - 1) > 0.01) patch.speed = clip.speed;

  return {
    schemaVersion: 1,
    id: `custom-${crypto.randomUUID()}`,
    name: name.trim() || "Custom Look",
    category: "Custom",
    description: description?.trim() || describeMacroPatch(patch),
    accent: "#3b82f6",
    builtin: false,
    createdAt: Date.now(),
    patch,
  };
}

export function describeMacroPatch(patch: StyleMacroPatch): string {
  const parts: string[] = [];
  if (patch.grade?.look) parts.push(`${patch.grade.look.name} LUT`);
  if (patch.colorFilter && patch.colorFilter.preset !== "none") parts.push(patch.colorFilter.preset);
  if (patch.fx) parts.push(patch.fx.kind);
  if (patch.kenBurns) parts.push(patch.kenBurns.preset);
  if (patch.transitionIn) parts.push(`${patch.transitionIn.type} cut`);
  if (patch.speed && Math.abs(patch.speed - 1) > 0.01) parts.push(`${patch.speed}×`);
  return parts.length > 0 ? parts.join(" · ") : "Clean reset";
}

export function loadCustomStyleMacros(storage?: Pick<Storage, "getItem">): StyleMacroPreset[] {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return [];
  try {
    const raw = store.getItem(STYLE_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidStyleMacro);
  } catch {
    return [];
  }
}

export function saveCustomStyleMacros(
  presets: StyleMacroPreset[],
  storage?: Pick<Storage, "setItem">
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(
      STYLE_PRESETS_STORAGE_KEY,
      JSON.stringify(presets.filter((p) => !p.builtin))
    );
  } catch {
    // Ignore storage quota errors
  }
}

function isValidStyleMacro(raw: unknown): raw is StyleMacroPreset {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.id === "string" &&
    obj.id.length > 0 &&
    typeof obj.name === "string" &&
    obj.name.trim().length > 0 &&
    typeof obj.patch === "object" &&
    obj.patch !== null
  );
}

/** Serializes presets into a portable `.briefpreset` JSON pack. */
export function exportBriefPresetPack(presets: StyleMacroPreset[]): string {
  const pack: BriefPresetPack = {
    format: "briefcast-preset-pack",
    schemaVersion: 1,
    exportedAt: Date.now(),
    presets: presets.map((p) => ({ ...p, builtin: false })),
  };
  return JSON.stringify(pack, null, 2);
}

/** Parses and validates a `.briefpreset` JSON string (accepts either a pack or a single preset). */
export function importBriefPresetPack(jsonText: string): {
  presets: StyleMacroPreset[];
  error?: string;
} {
  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const rawList: unknown[] = Array.isArray(parsed.presets)
      ? parsed.presets
      : isValidStyleMacro(parsed)
        ? [parsed]
        : [];
    const valid = rawList
      .filter(isValidStyleMacro)
      .map((p) => ({
        ...p,
        schemaVersion: 1 as const,
        builtin: false,
        category: "Custom" as const,
        id: p.id.startsWith("custom-") ? p.id : `custom-${crypto.randomUUID()}`,
        createdAt: typeof p.createdAt === "number" ? p.createdAt : Date.now(),
        accent: typeof p.accent === "string" ? p.accent : "#3b82f6",
        description:
          typeof p.description === "string" && p.description.trim()
            ? p.description
            : describeMacroPatch(p.patch),
      }));
    if (valid.length === 0) {
      return { presets: [], error: "No valid Briefcast style presets found in file." };
    }
    return { presets: valid };
  } catch {
    return { presets: [], error: "Invalid JSON — expected a .briefpreset file." };
  }
}

const uid = () => crypto.randomUUID();

/**
 * Builds a branded 60fps StageScene Intro or Outro directly from the Global Brand Kit.
 */
export function buildBrandedScene(
  existing: StageScene,
  kit: BrandKit,
  kind: "intro" | "outro"
): StageScene {
  const w = existing.width || 1920;
  const padX = Math.round(w * 0.12);
  const contentW = w - padX * 2;
  const titleFont = brandFontToTitleFontId(kit.headingFont, true);
  const bodyFont = brandFontToTitleFontId(kit.bodyFont, false);
  const fg = contrastTextForHex(kit.secondaryColor);
  const brandTitle = kit.name.trim() || (kind === "intro" ? "Your Brand" : "Thanks for Watching");
  const brandSub =
    kind === "intro"
      ? kit.tagline.trim() || "Crafted with Briefcast Studio"
      : kit.website.trim() || kit.tagline.trim() || "Subscribe & stay connected";

  const accentBar: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Brand Accent Bar",
    shape: { radius: 6, gradient: { to: kit.accentColor, angle: 90 } },
    enter: { dx: -80, dy: 0, scale: 0.4, blur: 0 },
    props: defaultStageProps({
      x: Math.round(w / 2 - 140),
      y: Math.round(STAGE_HEIGHT * 0.34),
      width: 280,
      height: 10,
      color: kit.primaryColor,
    }),
  };

  const titleEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Brand Name",
    fit: "hug",
    textLook: {
      fontFamily: titleFont,
      fontSize: 96,
      textAlign: "center",
      lineHeight: 1.08,
    },
    textReveal: { by: "word", style: "rise", stagger: 0.08 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.4),
      width: contentW,
      height: 140,
      text: brandTitle,
      color: fg,
    }),
  };

  const subEl: StageElement = {
    id: uid(),
    kind: "text",
    name: kind === "intro" ? "Tagline" : "Website CTA",
    fit: "hug",
    textLook: {
      fontFamily: bodyFont,
      fontSize: 34,
      textAlign: "center",
      letterSpacing: 0.04,
      backgroundColor: kind === "outro" ? kit.accentColor : "transparent",
      cornerStyle: "pill",
      paddingX: kind === "outro" ? 32 : 0,
      paddingY: kind === "outro" ? 12 : 0,
    },
    enter: { dx: 0, dy: 28, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.56),
      width: contentW,
      height: 70,
      text: brandSub,
      color: kind === "outro" ? contrastTextForHex(kit.accentColor) : kit.accentColor,
      visible: false,
    }),
  };

  return {
    ...existing,
    name: kind === "intro" ? `${brandTitle} Intro` : `${brandTitle} Outro`,
    background: {
      kind: "gradient",
      from: kit.primaryColor,
      to: kit.secondaryColor,
      angle: 135,
      pattern: "dots",
    },
    elements: [accentBar, titleEl, subEl],
    beats: [
      { id: uid(), hold: 0.65, sound: "whoosh", changes: {} },
      { id: uid(), hold: 2.35, sound: "pop", changes: { [subEl.id]: { visible: true } } },
    ],
    spring: "snappy",
    stagger: 0.05,
    beatSound: "whoosh",
  };
}
