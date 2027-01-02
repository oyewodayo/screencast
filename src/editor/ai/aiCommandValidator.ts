// src/editor/ai/aiCommandValidator.ts
//
// Strict runtime validator for EditorCommand payloads coming from LLM responses
// or external MCP/REST agents before they touch EditorCommandBus.

import type { EditorCommand, EditorCommandType } from "../editorCommands";
import type { EditorCanvasMode, EditorPanelId } from "../editorTypes";
import { TRANSITION_PRESETS } from "../../utils/videoColorFilters";

const VALID_TRANSITION_TYPES = new Set<string>(TRANSITION_PRESETS.map((t) => t.value));

const VALID_CANVAS_MODES = new Set<EditorCanvasMode>([
  "select",
  "place-text",
  "place-image",
  "place-blur",
  "place-pip",
  "crop-clip",
  "mark-bubble",
  "find-hide",
]);

const VALID_PANELS = new Set<EditorPanelId>([
  "effects",
  "speed",
  "captions",
  "transcript",
  "chapters",
  "screen-style",
  "elements",
  "split-screen",
  "canvas",
  "highlight-intro",
  "shorts",
  "snapshots",
  "mixer",
  "music",
  "ai-voice",
  "voice-record",
  "auto-zoom",
  "silence",
  "view-switch",
  "noise",
  "extract-audio",
  "sound-pro",
  "studio-polish",
  "export-options",
  "ai-director",
  "keyframe-graph",
]);

const ALLOWED_COMMAND_TYPES = new Set<EditorCommandType>([
  "transport.play",
  "transport.pause",
  "transport.toggle",
  "transport.seek",
  "transport.stepFrame",
  "transport.shuttle",
  "selection.set",
  "selection.clear",
  "selection.selectAllClips",
  "mode.set",
  "edit.undo",
  "edit.redo",
  "clip.split",
  "clip.delete",
  "clip.duplicate",
  "clip.flipHorizontal",
  "clip.insertFromPicker",
  "clip.insertPath",
  "clip.reorder",
  "clip.updateEffects",
  "clip.setTransition",
  "clip.cutRanges",
  "clip.group",
  "clip.ungroup",
  "overlay.addText",
  "overlay.updateText",
  "overlay.addScene",
  "overlay.createCustomScene",
  "overlay.addAdjustment",
  "overlay.redactSensitive",
  "overlay.deleteSelected",
  "overlay.clearBlurs",
  "project.setCanvas",
  "project.setScreenStyle",
  "project.setEdgeTransition",
  "project.saveSnapshot",
  "project.restoreSnapshot",
  "project.export",
  "bin.addAssets",
  "bin.removeAsset",
  "bin.addToScene",
  "bin.addAsLayer",
  "marker.add",
  "marker.delete",
  "magic.energizePacing",
  "magic.insertColdOpen",
  "magic.addTranscriptCallouts",
  "magic.detectScreenSteps",
  "magic.generateThumbnail",
  "magic.addPromoScene",
  "magic.autoBeatCut",
  "magic.applyCineticFx",
  "fx.subjectCutout",
  "fx.magicMask",
  "fx.textBehindSubject",
  "captions.autoGenerateAndStyle",
  "panel.open",
  "panel.close",
]);

export type CommandValidationResult =
  | { ok: true; command: EditorCommand }
  | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isFiniteNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function validateEditorCommand(raw: unknown): CommandValidationResult {
  if (!isObj(raw)) return { ok: false, error: "Command must be a JSON object" };
  const type = raw.type;
  if (typeof type !== "string" || !ALLOWED_COMMAND_TYPES.has(type as EditorCommandType)) {
    return { ok: false, error: `Unknown or disallowed command type: "${String(type)}"` };
  }

  switch (type as EditorCommandType) {
    case "transport.seek":
      if (!isFiniteNum(raw.outputTime) || raw.outputTime < 0) {
        return { ok: false, error: "transport.seek requires non-negative numeric outputTime" };
      }
      return {
        ok: true,
        command: {
          type: "transport.seek",
          outputTime: raw.outputTime,
          resume: typeof raw.resume === "boolean" ? raw.resume : undefined,
        },
      };

    case "transport.stepFrame":
      if (!isFiniteNum(raw.frames) || Math.abs(raw.frames) > 3000) {
        return { ok: false, error: "transport.stepFrame requires numeric frames in [-3000, 3000]" };
      }
      return { ok: true, command: { type: "transport.stepFrame", frames: Math.round(raw.frames) } };

    case "mode.set":
      if (typeof raw.mode !== "string" || !VALID_CANVAS_MODES.has(raw.mode as EditorCanvasMode)) {
        return { ok: false, error: `Invalid canvas mode: "${String(raw.mode)}"` };
      }
      return { ok: true, command: { type: "mode.set", mode: raw.mode as EditorCanvasMode } };

    case "fx.magicMask":
      return {
        ok: true,
        command: {
          type: "fx.magicMask",
          ...(typeof raw.blurBackground === "boolean" ? { blurBackground: raw.blurBackground } : {}),
        },
      };

    case "fx.textBehindSubject":
      return {
        ok: true,
        command: {
          type: "fx.textBehindSubject",
          ...(typeof raw.text === "string" && raw.text.trim() ? { text: raw.text.trim().slice(0, 80) } : {}),
          ...(typeof raw.color === "string" ? { color: raw.color } : {}),
          ...(isFiniteNum(raw.fontSize) ? { fontSize: Math.max(0.04, Math.min(0.32, raw.fontSize)) } : {}),
          ...(isFiniteNum(raw.durationSec) ? { durationSec: Math.max(0.5, Math.min(30, raw.durationSec)) } : {}),
        },
      };

    case "captions.autoGenerateAndStyle":
      return {
        ok: true,
        command: {
          type: "captions.autoGenerateAndStyle",
          ...(typeof raw.language === "string" && raw.language.trim() ? { language: raw.language.trim() } : {}),
          ...(typeof raw.preset === "string" ? { preset: raw.preset as never } : {}),
          ...(raw.position === "top" || raw.position === "middle" || raw.position === "bottom"
            ? { position: raw.position }
            : {}),
          ...(isFiniteNum(raw.offset) ? { offset: Math.max(0.02, Math.min(0.4, raw.offset)) } : {}),
          ...(isFiniteNum(raw.size) ? { size: Math.max(0.5, Math.min(2.0, raw.size)) } : {}),
          ...(typeof raw.emphasis === "boolean" ? { emphasis: raw.emphasis } : {}),
          ...(typeof raw.emphasisColor === "string" ? { emphasisColor: raw.emphasisColor } : {}),
          ...(typeof raw.uppercase === "boolean" ? { uppercase: raw.uppercase } : {}),
          ...(isFiniteNum(raw.maxWordsPerLine)
            ? { maxWordsPerLine: Math.max(1, Math.min(12, Math.trunc(raw.maxWordsPerLine))) }
            : {}),
        },
      };

    case "panel.open":
      if (typeof raw.panel !== "string" || !VALID_PANELS.has(raw.panel as EditorPanelId)) {
        return { ok: false, error: `Invalid panel id: "${String(raw.panel)}"` };
      }
      return {
        ok: true,
        command: {
          type: "panel.open",
          panel: raw.panel as EditorPanelId,
          payload: isObj(raw.payload) ? raw.payload : undefined,
        },
      };

    case "clip.reorder":
      if (!isFiniteNum(raw.fromIndex) || !isFiniteNum(raw.toIndex)) {
        return { ok: false, error: "clip.reorder requires numeric fromIndex and toIndex" };
      }
      return {
        ok: true,
        command: {
          type: "clip.reorder",
          fromIndex: Math.trunc(raw.fromIndex),
          toIndex: Math.trunc(raw.toIndex),
        },
      };

    case "clip.updateEffects": {
      if (!Array.isArray(raw.clipIds) || raw.clipIds.length === 0 || !raw.clipIds.every((id) => typeof id === "string")) {
        return { ok: false, error: "clip.updateEffects requires non-empty string[] clipIds" };
      }
      if (!isObj(raw.patch)) {
        return { ok: false, error: "clip.updateEffects requires a patch object" };
      }
      if (raw.patch.speed !== undefined && (!isFiniteNum(raw.patch.speed) || raw.patch.speed < 0.1 || raw.patch.speed > 16)) {
        return { ok: false, error: "clip.updateEffects patch.speed must be between 0.1 and 16" };
      }
      return {
        ok: true,
        command: {
          type: "clip.updateEffects",
          clipIds: raw.clipIds,
          patch: raw.patch as Extract<EditorCommand, { type: "clip.updateEffects" }>["patch"],
        },
      };
    }

    case "clip.setTransition": {
      if (typeof raw.clipId !== "string" || !raw.clipId) {
        return { ok: false, error: "clip.setTransition requires clipId" };
      }
      if (raw.transition !== null) {
        if (!isObj(raw.transition) || typeof raw.transition.type !== "string" || !VALID_TRANSITION_TYPES.has(raw.transition.type)) {
          return { ok: false, error: `Invalid transition type: "${String(isObj(raw.transition) ? raw.transition.type : raw.transition)}"` };
        }
        if (!isFiniteNum(raw.transition.duration) || raw.transition.duration <= 0 || raw.transition.duration > 5) {
          return { ok: false, error: "Transition duration must be in (0, 5] seconds" };
        }
      }
      return { ok: true, command: raw as EditorCommand };
    }

    case "clip.cutRanges": {
      if (!Array.isArray(raw.ranges) || raw.ranges.length === 0) {
        return { ok: false, error: "clip.cutRanges requires non-empty ranges[]" };
      }
      const ranges: Array<{ start: number; end: number }> = [];
      for (const r of raw.ranges) {
        if (!isObj(r) || !isFiniteNum(r.start) || !isFiniteNum(r.end) || r.start < 0 || r.end <= r.start) {
          return { ok: false, error: "Each cut range requires 0 <= start < end" };
        }
        ranges.push({ start: r.start, end: r.end });
      }
      return {
        ok: true,
        command: {
          type: "clip.cutRanges",
          ranges,
          label: typeof raw.label === "string" ? raw.label : undefined,
        },
      };
    }

    case "overlay.addText":
      if (typeof raw.text !== "string" || !raw.text.trim()) {
        return { ok: false, error: "overlay.addText requires non-empty text" };
      }
      return {
        ok: true,
        command: {
          type: "overlay.addText",
          text: raw.text.trim(),
          x: isFiniteNum(raw.x) ? Math.max(0, Math.min(0.95, raw.x)) : undefined,
          y: isFiniteNum(raw.y) ? Math.max(0, Math.min(0.95, raw.y)) : undefined,
          startTime: isFiniteNum(raw.startTime) ? Math.max(0, raw.startTime) : undefined,
          endTime: isFiniteNum(raw.endTime) ? Math.max(0.2, raw.endTime) : undefined,
          fontSize: isFiniteNum(raw.fontSize) ? Math.max(0.015, Math.min(0.3, raw.fontSize)) : undefined,
          color: typeof raw.color === "string" ? raw.color : undefined,
        },
      };

    case "overlay.updateText":
      if (typeof raw.id !== "string" || !isObj(raw.patch)) {
        return { ok: false, error: "overlay.updateText requires id and patch object" };
      }
      return { ok: true, command: { type: "overlay.updateText", id: raw.id, patch: raw.patch } };

    case "project.saveSnapshot":
      if (typeof raw.name !== "string" || !raw.name.trim()) {
        return { ok: false, error: "project.saveSnapshot requires non-empty name" };
      }
      return { ok: true, command: { type: "project.saveSnapshot", name: raw.name.trim() } };

    case "fx.subjectCutout": {
      const VALID_PRESETS = new Set([
        "white-silhouette-flash",
        "double-strobe-flash",
        "neon-aura-cutout",
        "ghost-echo-split",
        "comic-sticker-pop",
        "spotlight-outline",
        "chromatic-split",
        "holy-halo-glow",
      ]);
      const presetId =
        typeof raw.presetId === "string" && VALID_PRESETS.has(raw.presetId)
          ? (raw.presetId as Extract<EditorCommand, { type: "fx.subjectCutout" }>["presetId"])
          : "white-silhouette-flash";
      const mode = raw.mode === "playhead" ? "playhead" : raw.mode === "cut" ? "cut" : undefined;
      const thickness =
        raw.thickness === "thin" || raw.thickness === "medium" || raw.thickness === "bold"
          ? raw.thickness
          : undefined;
      const glow =
        raw.glow === "crisp" || raw.glow === "soft" || raw.glow === "intense" ? raw.glow : undefined;
      return {
        ok: true,
        command: {
          type: "fx.subjectCutout",
          presetId,
          mode,
          color: typeof raw.color === "string" ? raw.color : undefined,
          thickness,
          glow,
          durationSec:
            isFiniteNum(raw.durationSec) && raw.durationSec >= 0.14 && raw.durationSec <= 5
              ? raw.durationSec
              : undefined,
          clipId: typeof raw.clipId === "string" ? raw.clipId : undefined,
          includeFlashTransition:
            typeof raw.includeFlashTransition === "boolean" ? raw.includeFlashTransition : undefined,
          includeCutSound:
            typeof raw.includeCutSound === "boolean" ? raw.includeCutSound : undefined,
        },
      };
    }

    case "project.restoreSnapshot":
      if (typeof raw.id !== "string" || !raw.id.trim()) {
        return { ok: false, error: "project.restoreSnapshot requires snapshot id" };
      }
      return { ok: true, command: { type: "project.restoreSnapshot", id: raw.id.trim() } };

    case "overlay.createCustomScene": {
      if (!isObj(raw.spec) || typeof raw.spec.name !== "string" || !Array.isArray(raw.spec.elements) || raw.spec.elements.length === 0) {
        return { ok: false, error: "overlay.createCustomScene requires spec with name and non-empty elements[]" };
      }
      for (const el of raw.spec.elements) {
        if (!isObj(el) || (el.kind !== "text" && el.kind !== "shape")) {
          return { ok: false, error: "Each custom scene element must have kind 'text' or 'shape'" };
        }
        if (!isFiniteNum(el.x) || !isFiniteNum(el.y) || !isFiniteNum(el.width) || !isFiniteNum(el.height)) {
          return { ok: false, error: "Each custom scene element requires numeric x, y, width, height (0..1)" };
        }
      }
      return { ok: true, command: raw as EditorCommand };
    }

    case "overlay.redactSensitive": {
      const detectEmails = typeof raw.detectEmails === "boolean" ? raw.detectEmails : false;
      const detectPhones = typeof raw.detectPhones === "boolean" ? raw.detectPhones : false;
      const detectSecrets = typeof raw.detectSecrets === "boolean" ? raw.detectSecrets : false;
      const detectCards = typeof raw.detectCards === "boolean" ? raw.detectCards : false;
      const customTerms = Array.isArray(raw.customTerms)
        ? raw.customTerms
            .filter((s): s is string => typeof s === "string")
            .map((s) => s.trim())
            .filter((s) => s.length >= 2)
            .slice(0, 20)
        : [];
      if (!detectEmails && !detectPhones && !detectSecrets && !detectCards && customTerms.length === 0) {
        return {
          ok: false,
          error: "overlay.redactSensitive requires at least one detector or customTerms entry",
        };
      }
      const scope = raw.scope === "current" ? "current" : "all";
      const clipIds = Array.isArray(raw.clipIds)
        ? raw.clipIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : undefined;
      const effect = raw.effect === "cover" ? "cover" : "blur";
      const shape = raw.shape === "ellipse" ? "ellipse" : "rectangle";
      const strength = isFiniteNum(raw.strength) ? Math.max(0.2, Math.min(1, raw.strength)) : undefined;
      const color = typeof raw.color === "string" && raw.color.trim() ? raw.color.trim() : undefined;
      return {
        ok: true,
        command: {
          type: "overlay.redactSensitive",
          detectEmails,
          detectPhones,
          detectSecrets,
          detectCards,
          customTerms: customTerms.length > 0 ? customTerms : undefined,
          scope,
          clipIds: clipIds && clipIds.length > 0 ? clipIds : undefined,
          effect,
          color,
          strength,
          shape,
        },
      };
    }

    case "magic.energizePacing":
      return { ok: true, command: { type: "magic.energizePacing" } };

    case "overlay.clearBlurs":
      return { ok: true, command: { type: "overlay.clearBlurs" } };

    case "bin.addAssets": {
      const paths = Array.isArray(raw.paths)
        ? raw.paths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
        : [];
      if (paths.length === 0) {
        return { ok: false, error: "bin.addAssets requires non-empty paths[]" };
      }
      return { ok: true, command: { type: "bin.addAssets", paths } };
    }

    case "bin.removeAsset":
      if (typeof raw.id !== "string" || !raw.id.trim()) {
        return { ok: false, error: "bin.removeAsset requires asset id" };
      }
      return { ok: true, command: { type: "bin.removeAsset", id: raw.id.trim() } };

    case "bin.addToScene":
      if (typeof raw.path !== "string" || !raw.path.trim()) {
        return { ok: false, error: "bin.addToScene requires image path" };
      }
      return {
        ok: true,
        command: {
          type: "bin.addToScene",
          path: raw.path.trim(),
          sceneId: typeof raw.sceneId === "string" && raw.sceneId.trim() ? raw.sceneId.trim() : undefined,
          isCutout: typeof raw.isCutout === "boolean" ? raw.isCutout : undefined,
        },
      };

    case "bin.addAsLayer":
      if (typeof raw.path !== "string" || !raw.path.trim()) {
        return { ok: false, error: "bin.addAsLayer requires asset path" };
      }
      return {
        ok: true,
        command: {
          type: "bin.addAsLayer",
          path: raw.path.trim(),
          kind:
            raw.kind === "image" || raw.kind === "video" || raw.kind === "audio"
              ? raw.kind
              : undefined,
        },
      };

    case "magic.insertColdOpen":
      return { ok: true, command: { type: "magic.insertColdOpen" } };

    case "magic.addTranscriptCallouts":
      return {
        ok: true,
        command: {
          type: "magic.addTranscriptCallouts",
          maxCount: isFiniteNum(raw.maxCount) ? Math.max(1, Math.min(16, Math.trunc(raw.maxCount))) : undefined,
        },
      };

    case "magic.detectScreenSteps":
      return {
        ok: true,
        command: {
          type: "magic.detectScreenSteps",
          applyChapters: typeof raw.applyChapters === "boolean" ? raw.applyChapters : true,
          addLowerThirds: typeof raw.addLowerThirds === "boolean" ? raw.addLowerThirds : false,
        },
      };

    case "magic.generateThumbnail":
      return {
        ok: true,
        command: {
          type: "magic.generateThumbnail",
          headline: typeof raw.headline === "string" && raw.headline.trim() ? raw.headline.trim().slice(0, 48) : undefined,
          badgeText: typeof raw.badgeText === "string" && raw.badgeText.trim() ? raw.badgeText.trim().slice(0, 28) : undefined,
        },
      };

    case "magic.addPromoScene": {
      const allowed = new Set([
        "promo-chat-prompt",
        "promo-ui-grid-zoom",
        "promo-color-flip",
        "promo-brand-outro",
        "promo-kinetic-hook",
        "promo-kinetic-ribbon",
        "promo-kinetic-contrast",
        "promo-kinetic-studio",
        "promo-kinetic-cards",
        "promo-kinetic-lockup",
        "full-launch-pack",
        "kinetic-launch-pack",
      ]);
      const tplId = typeof raw.templateId === "string" && allowed.has(raw.templateId)
        ? (raw.templateId as
            | "promo-chat-prompt"
            | "promo-ui-grid-zoom"
            | "promo-color-flip"
            | "promo-brand-outro"
            | "promo-kinetic-hook"
            | "promo-kinetic-ribbon"
            | "promo-kinetic-contrast"
            | "promo-kinetic-studio"
            | "promo-kinetic-cards"
            | "promo-kinetic-lockup"
            | "full-launch-pack"
            | "kinetic-launch-pack")
        : null;
      if (!tplId) {
        return { ok: false, error: `Invalid promo templateId: "${String(raw.templateId)}"` };
      }
      const keywords = Array.isArray(raw.keywords)
        ? raw.keywords
            .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
            .map((k) => k.trim().slice(0, 18))
            .slice(0, 6)
        : undefined;
      return {
        ok: true,
        command: {
          type: "magic.addPromoScene",
          templateId: tplId,
          headline: typeof raw.headline === "string" && raw.headline.trim() ? raw.headline.trim().slice(0, 48) : undefined,
          tagline: typeof raw.tagline === "string" && raw.tagline.trim() ? raw.tagline.trim().slice(0, 72) : undefined,
          keywords: keywords && keywords.length > 0 ? keywords : undefined,
        },
      };
    }

    case "magic.applyCineticFx": {
      const trAllowed = new Set(["none", "seam", "halftone", "bands", "coarseCut", "advancingMatte"]);
      const presetAllowed = new Set(["inline-sentence", "split-type", "passing-burst"]);
      return {
        ok: true,
        command: {
          type: "magic.applyCineticFx",
          motionBlur:
            typeof raw.motionBlur === "number" && Number.isFinite(raw.motionBlur)
              ? Math.max(0, Math.min(1, raw.motionBlur))
              : undefined,
          beatTransition:
            typeof raw.beatTransition === "string" && trAllowed.has(raw.beatTransition)
              ? (raw.beatTransition as "none" | "seam" | "halftone" | "bands" | "coarseCut" | "advancingMatte")
              : undefined,
          beatIndex:
            typeof raw.beatIndex === "number" && Number.isFinite(raw.beatIndex) && raw.beatIndex >= 0
              ? Math.floor(raw.beatIndex)
              : undefined,
          lightSpill: typeof raw.lightSpill === "boolean" ? raw.lightSpill : undefined,
          rackFocus: typeof raw.rackFocus === "boolean" ? raw.rackFocus : undefined,
          tightenPace: typeof raw.tightenPace === "boolean" ? raw.tightenPace : undefined,
          snapToMusic: typeof raw.snapToMusic === "boolean" ? raw.snapToMusic : undefined,
          audioPulse: typeof raw.audioPulse === "boolean" ? raw.audioPulse : undefined,
          addPreset:
            typeof raw.addPreset === "string" && presetAllowed.has(raw.addPreset)
              ? (raw.addPreset as "inline-sentence" | "split-type" | "passing-burst")
              : undefined,
        },
      };
    }

    case "magic.autoBeatCut": {
      const everyBeats = raw.everyBeats === 1 || raw.everyBeats === 2 || raw.everyBeats === 4 ? raw.everyBeats : 2;
      const transitionStyle =
        raw.transitionStyle === "whip" ||
        raw.transitionStyle === "flash" ||
        raw.transitionStyle === "fade" ||
        raw.transitionStyle === "none"
          ? raw.transitionStyle
          : "whip";
      return {
        ok: true,
        command: {
          type: "magic.autoBeatCut",
          everyBeats,
          addMotion: typeof raw.addMotion === "boolean" ? raw.addMotion : true,
          transitionStyle,
          trimVideos: typeof raw.trimVideos === "boolean" ? raw.trimVideos : true,
          fromBin: typeof raw.fromBin === "boolean" ? raw.fromBin : false,
        },
      };
    }

    case "marker.add": {
      const color =
        raw.color === "sky" || raw.color === "amber" || raw.color === "emerald" || raw.color === "rose"
          ? raw.color
          : "sky";
      return {
        ok: true,
        command: {
          type: "marker.add",
          time: isFiniteNum(raw.time) ? Math.max(0, raw.time) : undefined,
          label: typeof raw.label === "string" ? raw.label.trim().slice(0, 60) : undefined,
          color,
        },
      };
    }

    case "marker.delete": {
      if (typeof raw.id !== "string" || !raw.id.trim()) {
        return { ok: false, error: "marker.delete requires non-empty id" };
      }
      return { ok: true, command: { type: "marker.delete", id: raw.id } };
    }

    default:
      return { ok: true, command: raw as EditorCommand };
  }
}

export function validateEditorCommandBatch(rawList: unknown): {
  valid: EditorCommand[];
  errors: string[];
} {
  if (!Array.isArray(rawList)) {
    return { valid: [], errors: ["commands must be a JSON array"] };
  }
  const valid: EditorCommand[] = [];
  const errors: string[] = [];
  rawList.forEach((item, idx) => {
    const res = validateEditorCommand(item);
    if (res.ok) valid.push(res.command);
    else errors.push(`Step ${idx + 1}: ${res.error}`);
  });
  return { valid, errors };
}

/**
 * Extracts a JSON plan object from raw LLM text (supports markdown ```json fences or raw JSON).
 */
export function extractJsonPlanFromText(text: string): {
  summary: string;
  steps: Array<{ description: string; command: unknown }>;
} | null {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as Record<string, unknown>;
    const summary =
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : "AI edit plan";
    const rawSteps = Array.isArray(parsed.steps)
      ? parsed.steps
      : Array.isArray(parsed.commands)
        ? parsed.commands.map((c, i) => ({ description: `Command ${i + 1}`, command: c }))
        : null;
    if (!rawSteps) return null;

    const steps = rawSteps
      .filter((s): s is Record<string, unknown> => isObj(s))
      .map((s, idx) => {
        // Support either `{ description, command: { type, ... } }` or direct `{ type, ... }`
        const command = isObj(s.command) ? s.command : s;
        const description =
          typeof s.description === "string" && s.description.trim()
            ? s.description.trim()
            : `Step ${idx + 1}: ${String(command.type ?? "action")}`;
        return { description, command };
      });
    return { summary, steps };
  } catch {
    return null;
  }
}

export const EDITOR_COMMAND_SCHEMA_GUIDE = `You are Briefcast AI Director, an expert non-linear video editor.
You receive the open project's JSON snapshot and a user request.
Respond ONLY with valid JSON matching:
{
  "summary": "1-sentence summary of the edit plan",
  "steps": [
    { "description": "Short human-readable step label", "command": { "type": "...", ... } }
  ]
}

Allowed EditorCommand objects:
- { "type": "transport.seek", "outputTime": number }
- { "type": "transport.play" | "transport.pause" | "transport.toggle" }
- { "type": "selection.set", "selection": { "kind": "clip", "ids": string[], "primaryId": string } | { "kind": "text", "id": string } | null }
- { "type": "clip.split" }
- { "type": "clip.delete", "clipIds"?: string[] }
- { "type": "clip.duplicate", "clipIds"?: string[] }
- { "type": "clip.flipHorizontal", "clipId"?: string }
- { "type": "clip.reorder", "fromIndex": number, "toIndex": number }
- { "type": "clip.cutRanges", "ranges": [{ "start": number, "end": number }], "label"?: string }
- { "type": "clip.setTransition", "clipId": string, "transition": { "type": "fade"|"fadeblack"|"fadewhite"|"lightleak"|"whip"|"zoomblur"|"glitch"|"cube"|"flip"|"push"|"slideleft"|"slideright"|"wipeleft"|"wiperight"|"spin"|"dissolve"|"iris", "duration": number } | null }
- { "type": "clip.updateEffects", "clipIds": string[], "patch": { "speed"?: number, "muted"?: boolean, "flipHorizontal"?: boolean, "colorFilter"?: { "preset": "none"|"vibrant"|"cinematic"|"bw"|"warm"|"cool"|"vignette", "intensity": number } | null, "grade"?: { "exposure"?: number, "contrast"?: number, "saturation"?: number, "temperature"?: number, "look"?: { "name": "film"|"tealorange"|"moody"|"golden"|"cyber"|"bleach"|"pastel"|"noir", "intensity": number } } | null, "kenBurns"?: { "preset": "zoom-in"|"zoom-out"|"push"|"punch-in"|"bounce-in"|"pan-left"|"pan-right"|"drift"|"sway"|"float"|"breathe"|"pulse"|"shake"|"vibrate", "intensity"?: number } | null } }
- { "type": "overlay.addText", "text": string, "startTime"?: number, "endTime"?: number, "x"?: number, "y"?: number, "fontSize"?: number, "color"?: string }
- { "type": "overlay.updateText", "id": string, "patch": object }
- { "type": "overlay.addScene" }
- { "type": "overlay.createCustomScene", "spec": { "name": string, "startTime"?: number, "background"?: { "from": "#hex", "to": "#hex", "angle"?: number } | null, "elements": [{ "id"?: string, "kind": "text"|"shape", "text"?: string, "x": 0..1, "y": 0..1, "width": 0..1, "height": 0..1, "color"?: "#hex", "fontSize"?: number, "backgroundColor"?: "#hex", "cornerStyle"?: "square"|"rounded"|"pill", "visible"?: boolean }], "beats"?: [{ "hold": number, "revealIds"?: string[] }] } }
- { "type": "overlay.addAdjustment" }
- { "type": "overlay.redactSensitive", "detectEmails"?: boolean, "detectPhones"?: boolean, "detectSecrets"?: boolean, "detectCards"?: boolean, "customTerms"?: string[], "scope"?: "all"|"current", "clipIds"?: string[], "effect"?: "blur"|"cover", "color"?: "#hex", "strength"?: 0.2..1, "shape"?: "rectangle"|"ellipse" }
- { "type": "overlay.clearBlurs" }
- { "type": "project.setEdgeTransition", "edge": "intro"|"outro", "transition": { "type": string, "duration": number } | null }
- { "type": "project.saveSnapshot", "name": string }
- { "type": "project.export" }
- { "type": "bin.addAssets", "paths": string[] }
- { "type": "bin.removeAsset", "id": string }
- { "type": "bin.addToScene", "path": string, "sceneId"?: string, "isCutout"?: boolean }
- { "type": "bin.addAsLayer", "path": string, "kind"?: "image"|"video"|"audio" }
- { "type": "marker.add", "time"?: number, "label"?: string, "color"?: "sky"|"amber"|"emerald"|"rose" }
- { "type": "marker.delete", "id": string }
- { "type": "magic.energizePacing" }
- { "type": "magic.insertColdOpen" }
- { "type": "magic.addTranscriptCallouts", "maxCount"?: number }
- { "type": "magic.detectScreenSteps", "applyChapters"?: boolean, "addLowerThirds"?: boolean }
- { "type": "magic.generateThumbnail", "headline"?: string, "badgeText"?: string }
- { "type": "magic.addPromoScene", "templateId": "promo-chat-prompt"|"promo-ui-grid-zoom"|"promo-color-flip"|"promo-brand-outro"|"promo-kinetic-hook"|"promo-kinetic-contrast"|"promo-kinetic-cards"|"promo-kinetic-lockup"|"full-launch-pack"|"kinetic-launch-pack", "headline"?: string, "tagline"?: string, "keywords"?: string[] }
- { "type": "magic.autoBeatCut", "everyBeats"?: 1|2|4, "addMotion"?: boolean, "transitionStyle"?: "whip"|"flash"|"fade"|"none", "trimVideos"?: boolean, "fromBin"?: boolean }
- { "type": "magic.applyCineticFx", "motionBlur"?: 0..1, "beatTransition"?: "none"|"seam"|"halftone"|"bands"|"coarseCut"|"advancingMatte", "beatIndex"?: number, "lightSpill"?: boolean, "rackFocus"?: boolean, "tightenPace"?: boolean, "snapToMusic"?: boolean, "audioPulse"?: boolean, "addPreset"?: "inline-sentence"|"split-type"|"passing-burst" }
- { "type": "fx.magicMask", "blurBackground"?: boolean }
- { "type": "fx.textBehindSubject", "text"?: string, "color"?: string, "fontSize"?: number, "durationSec"?: number }
- { "type": "captions.autoGenerateAndStyle", "language"?: string, "preset"?: "highlight"|"outline"|"clean"|"card"|"classic"|"pop"|"neon"|"bubble"|"typewriter"|"comic", "position"?: "top"|"middle"|"bottom", "offset"?: number, "emphasis"?: boolean, "emphasisColor"?: string, "uppercase"?: boolean, "maxWordsPerLine"?: number }
- { "type": "panel.open", "panel": "effects"|"captions"|"transcript"|"screen-style"|"shorts"|"studio-polish"|"sound-pro"|"ai-voice"|"music"|"mixer"|"auto-zoom"|"silence"|"chapters"|"snapshots"|"canvas" }

Rules:
- Use REAL clip IDs from the provided snapshot. Never invent IDs.
- For transitions between clips, never set clip.setTransition on clip index 0 (use project.setEdgeTransition for intro/outro).
- Keep plans concise, deterministic, and directly faithful to the user's instruction.`;
