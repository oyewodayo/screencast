// src/editor/ai/directorIntelligence.ts
//
// Zero-overhead, 100% offline proactive intelligence for Briefcast's Free AI Director:
//   1. `auditProjectForDirector(snapshot)` — O(n) instant scan of the open timeline that
//      surfaces smart 1-click improvement chips (flat pacing, hard cuts, missing captions,
//      ungraded footage, privacy check) with zero DOM reads and zero idle CPU.
//   2. `buildViralRecipePlan(recipeId, snapshot)` — 4 multi-step creator recipes that combine
//      Briefcast's local engines (AI Subject Cutout Flash, Pacing Energizer, Auto-Redact PII,
//      Beat-Drop Montage, Spotlight Outline, Grade Looks) into 1-click previewable plans.
//   3. `suggestOfflinePrompts(prompt)` — smart fuzzy fallback suggestions so users never hit
//      a dead end when typing casual creator language offline.

import type { EditorProjectSnapshot } from "../editorTypes";
import type { AiDirectorPlan, AiPlanStep } from "./aiDirectorTypes";

export interface DirectorAuditSuggestion {
  id: string;
  badge: string;
  title: string;
  detail: string;
  tone: "sky" | "amber" | "emerald" | "purple" | "rose";
  prompt: string;
}

export interface DirectorViralRecipe {
  id: "viral-cutout-edit" | "tutorial-pro-polish" | "beat-drop-hype" | "speaker-spotlight";
  title: string;
  subtitle: string;
  badge: string;
  gradient: string;
}

export const DIRECTOR_VIRAL_RECIPES: DirectorViralRecipe[] = [
  {
    id: "viral-cutout-edit",
    title: "Viral Cutout Flash Edit",
    subtitle: "Energize pacing + White Silhouette Cutout Flash + vibrant film look",
    badge: "Viral",
    gradient: "from-sky-500/20 via-indigo-500/15 to-fuchsia-500/20 border-sky-400/35",
  },
  {
    id: "tutorial-pro-polish",
    title: "Pro Tutorial Polish",
    subtitle: "Auto-blur emails & phones + energize flat stretches + OCR chapters",
    badge: "Pro",
    gradient: "from-emerald-500/20 via-teal-500/15 to-cyan-500/15 border-emerald-400/35",
  },
  {
    id: "beat-drop-hype",
    title: "Beat-Drop Hype Montage",
    subtitle: "Auto-cut to music beats + whip pans + dynamic camera motion",
    badge: "Hype",
    gradient: "from-amber-500/20 via-orange-500/15 to-rose-500/15 border-amber-400/35",
  },
  {
    id: "speaker-spotlight",
    title: "Speaker Spotlight Moment",
    subtitle: "Dim & blur background + glowing subject cutout at playhead",
    badge: "Focus",
    gradient: "from-purple-500/20 via-violet-500/15 to-sky-500/15 border-purple-400/35",
  },
];

/**
 * Pure O(n) instant audit of the live timeline snapshot (<0.2ms, zero side effects).
 * Returns up to 4 high-impact 1-click free fixes tailored to what's actually on the timeline.
 */
export function auditProjectForDirector(
  snapshot: EditorProjectSnapshot
): DirectorAuditSuggestion[] {
  if (snapshot.clips.length === 0) return [];
  const out: DirectorAuditSuggestion[] = [];

  // 1. Flat static stretches (>= 6s without motion or transitions)
  const flatClips = snapshot.clips.filter((c) => c.outputDuration >= 6 && !c.hasKenBurns);
  if (flatClips.length > 0) {
    out.push({
      id: "audit-pacing",
      badge: "Pacing",
      title: `${flatClips.length} flat stretch${flatClips.length === 1 ? "" : "es"} (≥6s)`,
      detail: "Add subtle camera motion & smooth transitions",
      tone: "amber",
      prompt: "Energize pacing",
    });
  }

  // 2. Hard cuts with no transitions -> suggest AI Subject Cutout Flash!
  const hardCuts = snapshot.clips.slice(1).filter((c) => !c.hasTransitionIn);
  const imageCount = snapshot.overlays.filter((o) => o.kind === "image").length;
  const blurCount = snapshot.overlays.filter((o) => o.kind === "blur").length;

  if (hardCuts.length > 0) {
    out.push({
      id: "audit-cutout-flash",
      badge: "Viral FX",
      title: `${hardCuts.length} hard cut${hardCuts.length === 1 ? "" : "s"} detected`,
      detail: "Add 1-click White Silhouette Cutout Flash",
      tone: "sky",
      prompt: "Add white silhouette flash on cut",
    });
  } else if (snapshot.totalDuration >= 3 && imageCount === 0) {
    out.push({
      id: "audit-spotlight",
      badge: "Standout",
      title: "Highlight key moment",
      detail: "Freeze & outline speaker at playhead",
      tone: "purple",
      prompt: "Add spotlight outline at playhead",
    });
  }

  // 3. No captions on a video >= 5s
  if (snapshot.totalDuration >= 5 && snapshot.captionCount === 0) {
    out.push({
      id: "audit-captions",
      badge: "Retention",
      title: "No captions yet",
      detail: "Open 100% offline Whisper auto-captions",
      tone: "emerald",
      prompt: "Open auto captions",
    });
  }

  // 4. Privacy check / no blurs yet
  if (blurCount === 0 && snapshot.totalDuration >= 2) {
    out.push({
      id: "audit-privacy",
      badge: "Privacy",
      title: "Protect private info",
      detail: "Auto-blur emails, phones & secrets offline",
      tone: "rose",
      prompt: "Blur all emails and phone numbers",
    });
  }

  return out.slice(0, 4);
}

let recipeSeq = 0;

/** Builds an editable, previewable multi-step AI Director plan for one of the Viral Recipes. */
export function buildViralRecipePlan(
  recipeId: DirectorViralRecipe["id"],
  snapshot: EditorProjectSnapshot
): AiDirectorPlan {
  const allClipIds = snapshot.clips.map((c) => c.id);
  const steps: AiPlanStep[] = [];
  const push = (description: string, command: AiPlanStep["command"]) => {
    steps.push({ id: `recipe_${++recipeSeq}`, description, command, enabled: true });
  };

  if (recipeId === "viral-cutout-edit") {
    push("Energize flat stretches with alternating camera motion & smooth cuts", {
      type: "magic.energizePacing",
    });
    if (snapshot.clips.length >= 2) {
      push("Apply White Silhouette Cutout Flash + camera flash SFX on cut", {
        type: "fx.subjectCutout",
        presetId: "white-silhouette-flash",
        mode: "cut",
        color: "#ffffff",
        includeFlashTransition: true,
        includeCutSound: true,
      });
    } else {
      push("Apply Radiant Halo Glow cutout accent at playhead", {
        type: "fx.subjectCutout",
        presetId: "holy-halo-glow",
        mode: "playhead",
        color: "#fde68a",
      });
    }
    if (allClipIds.length > 0) {
      push(`Apply Film look to all ${allClipIds.length} clip(s)`, {
        type: "clip.updateEffects",
        clipIds: allClipIds,
        patch: { grade: { look: { name: "film", intensity: 0.65 } } },
      });
    }
    return {
      id: `plan_recipe_${++recipeSeq}_${Date.now()}`,
      prompt: "Viral Cutout Flash Edit",
      summary: `Ready to run ${steps.length} viral edit steps offline (auto-snapshot saved)`,
      provider: "local",
      createdAt: Date.now(),
      steps,
    };
  }

  if (recipeId === "tutorial-pro-polish") {
    push("Scan & blur all emails, phone numbers, and API secrets offline", {
      type: "overlay.redactSensitive",
      detectEmails: true,
      detectPhones: true,
      detectSecrets: true,
      detectCards: true,
      scope: "all",
      effect: "blur",
      strength: 0.72,
    });
    push("Energize flat stretches with subtle pacing motion", {
      type: "magic.energizePacing",
    });
    push("Auto-detect screen headings & generate YouTube Chapters (OCR)", {
      type: "magic.detectScreenSteps",
      applyChapters: true,
      addLowerThirds: false,
    });
    return {
      id: `plan_recipe_${++recipeSeq}_${Date.now()}`,
      prompt: "Pro Tutorial Polish",
      summary: `Ready to run ${steps.length} tutorial polish steps offline (auto-snapshot saved)`,
      provider: "local",
      createdAt: Date.now(),
      steps,
    };
  }

  if (recipeId === "beat-drop-hype") {
    push("Auto-cut clips to music beats with Whip transitions & motion", {
      type: "magic.autoBeatCut",
      everyBeats: 2,
      addMotion: true,
      transitionStyle: "whip",
      trimVideos: true,
    });
    if (allClipIds.length > 0) {
      push(`Apply Vibrant color boost to all ${allClipIds.length} clip(s)`, {
        type: "clip.updateEffects",
        clipIds: allClipIds,
        patch: { colorFilter: { preset: "vibrant", intensity: 0.6 } },
      });
    }
    return {
      id: `plan_recipe_${++recipeSeq}_${Date.now()}`,
      prompt: "Beat-Drop Hype Montage",
      summary: `Ready to run ${steps.length} beat-sync steps offline (auto-snapshot saved)`,
      provider: "local",
      createdAt: Date.now(),
      steps,
    };
  }

  // speaker-spotlight
  push("Freeze & spotlight speaker at playhead with dimmed blurred background + white outline", {
    type: "fx.subjectCutout",
    presetId: "spotlight-outline",
    mode: "playhead",
    color: "#ffffff",
    durationSec: 1.25,
  });
  if (allClipIds.length > 0) {
    push(`Apply subtle Cinematic grade across ${allClipIds.length} clip(s)`, {
      type: "clip.updateEffects",
      clipIds: allClipIds,
      patch: { grade: { look: { name: "film", intensity: 0.55 } } },
    });
  }
  return {
    id: `plan_recipe_${++recipeSeq}_${Date.now()}`,
    prompt: "Speaker Spotlight Moment",
    summary: `Ready to run ${steps.length} spotlight steps offline (auto-snapshot saved)`,
    provider: "local",
    createdAt: Date.now(),
    steps,
  };
}

/** Smart fuzzy suggestions shown when a casual offline prompt has no direct rule match. */
export function suggestOfflinePrompts(rawPrompt: string): string[] {
  const lower = rawPrompt.toLowerCase();
  const picks: string[] = [];
  if (/\b(?:flash|cutout|outline|white|glow|halo|neon|capcut|viral|sermon|preach|pop)\b/.test(lower)) {
    picks.push(
      "Add white silhouette flash on cut",
      "Add radiant halo glow at playhead",
      "Add neon aura cutout on cut"
    );
  }
  if (/\b(?:blur|hide|email|phone|private|secret|censor|redact)\b/.test(lower)) {
    picks.push("Blur all emails and phone numbers", "Clear all blurs");
  }
  if (/\b(?:beat|music|hype|fast|ener|boring|pace|slow|trim|pause)\b/.test(lower)) {
    picks.push("Auto cut to beat", "Energize pacing", "Trim silence");
  }
  if (/\b(?:color|look|cinem|film|grade|dark|bright|warm)\b/.test(lower)) {
    picks.push("Apply film look to all clips and add crossfade transitions");
  }
  if (picks.length < 3) {
    const defaults = [
      "Add white silhouette flash on cut",
      "Energize pacing and apply film look to all clips",
      "Blur all emails and phone numbers",
      'Add title "Key Takeaway" at 0s',
    ];
    for (const d of defaults) {
      if (!picks.includes(d)) picks.push(d);
      if (picks.length >= 3) break;
    }
  }
  return picks.slice(0, 3);
}
