// components/docker/TimelineSceneElementsPanel.tsx
//
// Two tightly integrated timeline upgrades:
//   1. TimelineElementsOutliner — docked vertical outliner placed BEFORE the timeline (pushing the
//      timeline forward/right) that lists & vertically scrolls every element of the active Sequence
//      clip (Stage elements for Motion Scenes, or attached FX & overlapping layers for media clips).
//   2. DeclusteredSceneTracks — expands Motion Scene clips directly on the timeline into time-aligned
//      Beats, Sounds (SFX), Effects (FX), and per-Element timing/keyframe lanes synced 1:1 with
//      pxPerSec, horizontal scroll, and the timeline playhead.

import React, { useMemo, useState } from "react";
import {
  IoCloseOutline,
  IoColorFilterOutline,
  IoColorWandOutline,
  IoDesktopOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoFilmOutline,
  IoGitBranchOutline,
  IoImageOutline,
  IoLayersOutline,
  IoLinkOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoMusicalNotesOutline,
  IoSearchOutline,
  IoShapesOutline,
  IoSparklesOutline,
  IoStatsChartOutline,
  IoText,
  IoVolumeHighOutline,
} from "react-icons/io5";
import { MdBlurOn, MdPictureInPictureAlt } from "react-icons/md";
import { resolvedBeats } from "../../utils/stage/stageEngine";
import {
  beatIndexAt,
  beatRestTime,
  beatStarts,
  isLightStageBackground,
  sceneDuration,
} from "../../utils/stage/stageEditing";
import type {
  StageBackground,
  StageBeatSound,
  StageElement,
  StageElementKind,
  StageScene,
} from "../../utils/stage/stageTypes";
import type {
  AdjustmentLayer,
  AudioOverlay,
  BlurOverlay,
  Clip,
  ImageOverlay,
  PipOverlay,
  TextOverlay,
} from "../../utils/videoEditTypes";
import { assetEntry } from "../../utils/videoAssets";
import type { PopoverAnchor } from "../../hooks/useClampedPopoverPosition";
import type { TimelineContextTarget } from "./TimelineContextMenu";
import type { TimelinePaceReport } from "../../utils/timelinePaceAudit";

// ---------------------------------------------------------------------------
// Pure data helpers (exported for unit tests)
// ---------------------------------------------------------------------------

export interface ActiveSequenceTarget {
  clip: Clip | null;
  clipIndex: number;
  scene: StageScene | null;
  startTime: number;
  duration: number;
  title: string;
}

export interface DeclusteredBeatItem {
  sceneId: string;
  beatIndex: number;
  beatId: string;
  startSec: number;
  endSec: number;
  hold: number;
  label: string;
  zoomLabel: string | null;
  bgBadge: string | null;
  sound: Exclude<StageBeatSound, "none"> | null;
  changeCount: number;
}

export interface DeclusteredSoundItem {
  id: string;
  sceneId: string;
  beatIndex: number;
  sound: Exclude<StageBeatSound, "none">;
  atSec: number;
  endSec: number;
}

export interface DeclusteredFxItem {
  id: string;
  sceneId: string;
  beatIndex: number;
  elementId?: string;
  label: string;
  category: "backdrop" | "camera" | "motion" | "surface";
  startSec: number;
  endSec: number;
}

export interface DeclusteredElementSpan {
  startSec: number;
  rawStartSec: number;
  endSec: number;
  firstBeat: number;
  lastBeat: number;
}

export interface DeclusteredElementKeyframe {
  beatIndex: number;
  atSec: number;
  changedKeys: string[];
  visibleInBeat: boolean;
}

export interface DeclusteredElementRow {
  sceneId: string;
  element: StageElement;
  name: string;
  kind: StageElementKind;
  swatchColor: string;
  locked: boolean;
  parentName: string | null;
  delay: number;
  fxBadges: string[];
  spans: DeclusteredElementSpan[];
  keyframes: DeclusteredElementKeyframe[];
  visibleBeatIndices: number[];
}

export interface DeclusteredSceneData {
  sceneId: string;
  sceneTitle: string;
  sceneStart: number;
  totalDuration: number;
  beats: DeclusteredBeatItem[];
  sounds: DeclusteredSoundItem[];
  fxItems: DeclusteredFxItem[];
  elements: DeclusteredElementRow[];
}

const SOUND_LABELS: Record<Exclude<StageBeatSound, "none">, string> = {
  whoosh: "Whoosh",
  swoosh: "Swoosh",
  swipe: "Swipe",
  pop: "Pop",
  click: "Click",
  sparkle: "Sparkle",
  boom: "Boom",
};

const KIND_ACCENTS: Record<
  StageElementKind,
  { bar: string; border: string; badge: string; dot: string; label: string }
> = {
  device: {
    bar: "bg-sky-500/35 hover:bg-sky-500/45",
    border: "border-sky-400/70",
    badge: "text-sky-300",
    dot: "#38bdf8",
    label: "Device",
  },
  path: {
    bar: "bg-blue-500/35 hover:bg-blue-500/45",
    border: "border-blue-400/75",
    badge: "text-blue-300",
    dot: "#3b82f6",
    label: "Path",
  },
  text: {
    bar: "bg-emerald-500/30 hover:bg-emerald-500/40",
    border: "border-emerald-400/70",
    badge: "text-emerald-300",
    dot: "#34d399",
    label: "Text",
  },
  shape: {
    bar: "bg-indigo-500/35 hover:bg-indigo-500/45",
    border: "border-indigo-400/70",
    badge: "text-indigo-300",
    dot: "#818cf8",
    label: "Shape",
  },
  image: {
    bar: "bg-amber-500/30 hover:bg-amber-500/40",
    border: "border-amber-400/70",
    badge: "text-amber-300",
    dot: "#fbbf24",
    label: "Image",
  },
  icon: {
    bar: "bg-pink-500/30 hover:bg-pink-500/40",
    border: "border-pink-400/70",
    badge: "text-pink-300",
    dot: "#f472b6",
    label: "Icon",
  },
  stack: {
    bar: "bg-slate-500/25 hover:bg-slate-500/35",
    border: "border-slate-400/50",
    badge: "text-slate-300",
    dot: "#94a3b8",
    label: "Group",
  },
  connector: {
    bar: "bg-cyan-500/30 hover:bg-cyan-500/40",
    border: "border-cyan-400/70",
    badge: "text-cyan-300",
    dot: "#22d3ee",
    label: "Line",
  },
  graph: {
    bar: "bg-violet-500/35 hover:bg-violet-500/45",
    border: "border-violet-400/70",
    badge: "text-violet-300",
    dot: "#a78bfa",
    label: "Graph",
  },
  math: {
    bar: "bg-purple-500/35 hover:bg-purple-500/45",
    border: "border-purple-400/70",
    badge: "text-purple-300",
    dot: "#c084fc",
    label: "Math",
  },
};

export function stageSceneDisplayName(scene: StageScene): string {
  if (scene.name && scene.name.trim().length > 0) return scene.name.trim();
  const textEl = scene.elements.find((e) => e.kind === "text" && e.props.text?.trim());
  if (textEl?.props.text) {
    return textEl.props.text.replace(/\s+/g, " ").trim().slice(0, 32);
  }
  return "Motion Scene";
}

export function stageElementDisplayName(el: StageElement): string {
  if (el.name && el.name.trim().length > 0) return el.name.trim();
  switch (el.kind) {
    case "text": {
      const cleaned = (el.props.text ?? "").replace(/\s+/g, " ").trim();
      return cleaned.length > 0 ? (cleaned.length > 28 ? `${cleaned.slice(0, 27)}…` : cleaned) : "Text";
    }
    case "device": {
      const s = el.device?.style ?? "studio";
      return `Device · ${s.charAt(0).toUpperCase()}${s.slice(1)}`;
    }
    case "path":
      return "Curve Ribbon";
    case "shape": {
      const form = el.props.form ?? "rect";
      const formName = form === "rect" ? "Shape" : `${form.charAt(0).toUpperCase()}${form.slice(1)}`;
      const cleaned = (el.props.text ?? "").replace(/\s+/g, " ").trim();
      if (cleaned.length > 0) {
        const snippet = cleaned.length > 20 ? `${cleaned.slice(0, 19)}…` : cleaned;
        return `${formName} · ${snippet}`;
      }
      return formName;
    }
    case "icon":
      return el.icon?.name ? `Icon · ${el.icon.name}` : "Icon";
    case "image": {
      const src = el.image?.src ?? "";
      if (!src || src.startsWith("data:")) return "Image";
      return src.split(/[\\/]/).pop() ?? "Image";
    }
    case "stack":
      return "Stack Group";
    case "connector":
      return "Connector";
    case "graph":
      return "Graph";
    case "math":
      return "Formula";
    default:
      return "Element";
  }
}

export function extractElementFxBadges(el: StageElement): string[] {
  const badges: string[] = [];
  if (el.device?.glint) badges.push("Glint");
  if (el.sheen?.enabled) badges.push("Sheen");
  if (el.fx?.shockwave) badges.push("Shockwave");
  if (el.fx?.lightSpill?.enabled) badges.push("Light Spill");
  if ((el.fx?.chromatic ?? 0) > 0) badges.push("Chromatic");
  if (el.shape?.stroke?.anim && el.shape.stroke.anim.kind !== "none") {
    const labelMap: Record<string, string> = {
      beam: "Beam Border",
      trace: "Trace Border",
      spin: "Spin Border",
      pulse: "Pulse Border",
    };
    badges.push(labelMap[el.shape.stroke.anim.kind] ?? "Border FX");
  } else if (el.shape?.stroke?.dash?.flow) {
    badges.push("March Border");
  }
  if (el.kind === "path" && el.path?.snake?.enabled) {
    badges.push("Fast Snake");
  } else if (el.kind === "path" && (el.props.trimStart !== undefined || el.props.trimEnd !== undefined)) {
    badges.push("Trim");
  }
  if (el.textReveal) {
    const unit = el.textReveal.by === "word" ? "Word" : el.textReveal.by === "letter" ? "Letter" : "Line";
    badges.push(`${unit} ${el.textReveal.style}`);
  }
  if (el.loops && el.loops.length > 0) {
    for (const lp of el.loops.slice(0, 2)) {
      badges.push(lp.kind.charAt(0).toUpperCase() + lp.kind.slice(1));
    }
  }
  if (el.easing && el.easing !== "spring") {
    badges.push(el.easing);
  }
  if (el.blendMode && el.blendMode !== "normal") {
    badges.push(el.blendMode);
  }
  if (el.props.rotateX || el.props.rotateY || el.props.z) {
    badges.push("3D");
  }
  if (el.textLook?.textGradient) badges.push("Gradient");
  if (el.textLook?.underlineBar) badges.push("Underline");
  if (el.textLook?.splitColor?.enabled) badges.push("Split Type");
  if (el.matchCutId) badges.push("Match-Cut");
  return badges;
}

function describeBackdropBadge(bg: StageBackground, transition?: "fade" | "cut"): string | null {
  if (bg.kind === "none") return null;
  const parts: string[] = [];
  if (bg.pattern === "scanlines") parts.push("CRT");
  else if (bg.pattern === "aurora") parts.push("Aurora");
  else if (bg.pattern === "grid") parts.push("Grid");
  else if (bg.pattern === "dots") parts.push("Dots");
  else parts.push(isLightStageBackground(bg) ? "Light" : "Dark");
  if (transition === "cut") parts.push("Cut");
  return parts.join(" · ");
}

function clipDisplayName(clip: Clip, clipIndex: number, fallbackFileName?: string): string {
  if (clip.sourcePath) {
    const base = clip.sourcePath.split(/[\\/]/).pop();
    if (base) return base;
  }
  return fallbackFileName ? `${fallbackFileName} · Clip ${clipIndex + 1}` : `Clip ${clipIndex + 1}`;
}

export function resolveActiveSequenceTarget(params: {
  clips: Clip[];
  selectedClipIds: string[];
  selectedSceneId: string | null | undefined;
  currentOutputTime: number;
  outputStarts: number[];
  clipDurations: number[];
  scenes: StageScene[];
  fallbackFileName?: string;
  /** When true (during playback or scrubbing), prioritize whichever clip/scene the playhead is over. */
  preferPlayhead?: boolean;
}): ActiveSequenceTarget | null {
  const {
    clips,
    selectedClipIds,
    selectedSceneId,
    currentOutputTime,
    outputStarts,
    clipDurations,
    scenes,
    fallbackFileName,
    preferPlayhead = false,
  } = params;

  const findUnderPlayhead = (): ActiveSequenceTarget | null => {
    for (let i = 0; i < clips.length; i++) {
      const start = outputStarts[i] ?? 0;
      const dur = clipDurations[i] ?? 0;
      const isLast = i === clips.length - 1;
      const inSpan = isLast
        ? currentOutputTime >= start - 1e-4 && currentOutputTime <= start + dur + 1e-4
        : currentOutputTime >= start - 1e-4 && currentOutputTime < start + dur - 1e-4;
      if (inSpan) {
        const clip = clips[i];
        const sc = clip.sceneId ? scenes.find((s) => s.id === clip.sceneId) ?? null : null;
        return {
          clip,
          clipIndex: i,
          scene: sc,
          startTime: start,
          duration: dur,
          title: sc ? stageSceneDisplayName(sc) : clipDisplayName(clip, i, fallbackFileName),
        };
      }
    }
    const overlayScene = scenes.find((sc) => {
      const dur = sceneDuration(sc);
      return currentOutputTime >= sc.startTime - 1e-4 && currentOutputTime <= sc.startTime + dur + 1e-4;
    });
    if (overlayScene) {
      return {
        clip: null,
        clipIndex: -1,
        scene: overlayScene,
        startTime: overlayScene.startTime,
        duration: sceneDuration(overlayScene),
        title: stageSceneDisplayName(overlayScene),
      };
    }
    return null;
  };

  // 0. Live playhead priority while playing or scrubbing across clips
  if (preferPlayhead) {
    const live = findUnderPlayhead();
    if (live) return live;
  }

  // 1. Explicitly selected scene (inline or overlay)
  if (selectedSceneId) {
    const sc = scenes.find((s) => s.id === selectedSceneId);
    if (sc) {
      const idx = clips.findIndex((c) => c.sceneId === sc.id);
      return {
        clip: idx >= 0 ? clips[idx] : null,
        clipIndex: idx,
        scene: sc,
        startTime: idx >= 0 ? (outputStarts[idx] ?? sc.startTime) : sc.startTime,
        duration: idx >= 0 ? (clipDurations[idx] ?? sceneDuration(sc)) : sceneDuration(sc),
        title: stageSceneDisplayName(sc),
      };
    }
  }

  // 2. Explicitly selected clip on V1
  if (selectedClipIds.length > 0) {
    const idx = clips.findIndex((c) => selectedClipIds.includes(c.id));
    if (idx >= 0) {
      const clip = clips[idx];
      const sc = clip.sceneId ? scenes.find((s) => s.id === clip.sceneId) ?? null : null;
      return {
        clip,
        clipIndex: idx,
        scene: sc,
        startTime: outputStarts[idx] ?? 0,
        duration: clipDurations[idx] ?? 0,
        title: sc ? stageSceneDisplayName(sc) : clipDisplayName(clip, idx, fallbackFileName),
      };
    }
  }

  // 3. Clip currently under the playhead
  const atPlayhead = findUnderPlayhead();
  if (atPlayhead) return atPlayhead;

  // 4. Fallback to first clip or first scene
  if (clips.length > 0) {
    const clip = clips[0];
    const sc = clip.sceneId ? scenes.find((s) => s.id === clip.sceneId) ?? null : null;
    return {
      clip,
      clipIndex: 0,
      scene: sc,
      startTime: outputStarts[0] ?? 0,
      duration: clipDurations[0] ?? 0,
      title: sc ? stageSceneDisplayName(sc) : clipDisplayName(clip, 0, fallbackFileName),
    };
  }
  if (scenes.length > 0) {
    const sc = scenes[0];
    return {
      clip: null,
      clipIndex: -1,
      scene: sc,
      startTime: sc.startTime,
      duration: sceneDuration(sc),
      title: stageSceneDisplayName(sc),
    };
  }
  return null;
}

export function buildDeclusteredSceneData(
  scene: StageScene,
  sceneStartOverride?: number
): DeclusteredSceneData {
  const sceneStart = sceneStartOverride ?? scene.startTime;
  const starts = beatStarts(scene);
  const totalDuration = sceneDuration(scene);
  const byId = new Map(scene.elements.map((e) => [e.id, e]));

  const beats: DeclusteredBeatItem[] = [];
  const sounds: DeclusteredSoundItem[] = [];
  const fxItems: DeclusteredFxItem[] = [];

  let activeBg: StageBackground = scene.background;
  let activeZoom = 1;

  for (let b = 0; b < scene.beats.length; b++) {
    const beat = scene.beats[b];
    const hold = Number.isFinite(beat.hold) && beat.hold > 0 ? beat.hold : 0;
    const startSec = sceneStart + (starts[b] ?? 0);
    const endSec = startSec + hold;

    if (beat.background) activeBg = beat.background;
    if (beat.camera?.zoom !== undefined) activeZoom = beat.camera.zoom;

    const effectiveSound: StageBeatSound | null =
      beat.sound !== undefined ? beat.sound : scene.beatSound ?? null;
    const activeSound =
      effectiveSound && effectiveSound !== "none" ? effectiveSound : null;

    const bgBadge =
      b === 0 || beat.background
        ? describeBackdropBadge(activeBg, beat.bgTransition)
        : null;
    const zoomLabel =
      Math.abs(activeZoom - 1) > 0.005 ? `${Math.round(activeZoom * 100)}%` : null;

    beats.push({
      sceneId: scene.id,
      beatIndex: b,
      beatId: beat.id,
      startSec,
      endSec,
      hold,
      label: `B${b + 1}`,
      zoomLabel,
      bgBadge,
      sound: activeSound,
      changeCount: Object.keys(beat.changes ?? {}).length,
    });

    if (activeSound) {
      sounds.push({
        id: `${scene.id}-sfx-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        sound: activeSound,
        atSec: startSec,
        endSec: Math.min(endSec, startSec + Math.max(0.32, Math.min(hold * 0.65, 0.85))),
      });
    }

    // Scene/beat-level FX chips
    if (b === 0 && activeBg.kind !== "none" && activeBg.pattern && activeBg.pattern !== "none") {
      fxItems.push({
        id: `${scene.id}-fx-pat-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        label: activeBg.pattern === "scanlines" ? "CRT Scanlines" : activeBg.pattern.charAt(0).toUpperCase() + activeBg.pattern.slice(1),
        category: "backdrop",
        startSec,
        endSec,
      });
    } else if (beat.background && beat.background.kind !== "none") {
      const bLabel =
        beat.background.pattern === "scanlines"
          ? "CRT Flip"
          : beat.background.pattern === "aurora"
            ? "Aurora Flip"
            : beat.bgTransition === "cut"
              ? "Hard BG Cut"
              : "BG Fade";
      fxItems.push({
        id: `${scene.id}-fx-bg-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        label: bLabel,
        category: "backdrop",
        startSec,
        endSec,
      });
    }

    if (beat.transition && beat.transition.kind !== "none") {
      const trLabel =
        beat.transition.kind === "seam"
          ? "Seam Split"
          : beat.transition.kind === "halftone"
            ? "Halftone"
            : beat.transition.kind === "bands"
              ? "Motion Bands"
              : beat.transition.kind === "coarseCut"
                ? "Pixel Cut"
                : "Adv. Matte";
      fxItems.push({
        id: `${scene.id}-fx-tr-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        label: trLabel,
        category: "motion",
        startSec,
        endSec,
      });
    }

    if (beat.rackFocus?.targetId && beat.rackFocus.blur > 0.05) {
      fxItems.push({
        id: `${scene.id}-fx-rf-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        elementId: beat.rackFocus.targetId,
        label: "Rack Focus",
        category: "camera",
        startSec,
        endSec,
      });
    }

    if (beat.camera && (beat.camera.zoom || beat.camera.panX || beat.camera.panY || beat.camera.tilt)) {
      const camBits: string[] = [];
      if (beat.camera.zoom && Math.abs(beat.camera.zoom - 1) > 0.005) {
        camBits.push(`Zoom ${Math.round(beat.camera.zoom * 100)}%`);
      }
      if (beat.camera.tilt && Math.abs(beat.camera.tilt) > 0.2) {
        camBits.push(`Tilt ${beat.camera.tilt.toFixed(1)}°`);
      }
      if (camBits.length === 0) camBits.push("Camera Move");
      fxItems.push({
        id: `${scene.id}-fx-cam-${b}`,
        sceneId: scene.id,
        beatIndex: b,
        label: camBits.join(" · "),
        category: "camera",
        startSec,
        endSec,
      });
    }
  }

  // Element rows (topmost layer first for familiar compositor/timeline stacking order)
  const fxSeenPerBeat = new Set<string>();
  const elements: DeclusteredElementRow[] = [];

  for (let idx = scene.elements.length - 1; idx >= 0; idx--) {
    const el = scene.elements[idx];
    const resolved = resolvedBeats(scene, el);
    const delay = Math.max(0, el.delay ?? 0);
    const fxBadges = extractElementFxBadges(el);

    const spans: DeclusteredElementSpan[] = [];
    const visibleBeatIndices: number[] = [];
    const keyframes: DeclusteredElementKeyframe[] = [];

    let curSpan: DeclusteredElementSpan | null = null;

    for (let b = 0; b < scene.beats.length; b++) {
      const state = resolved[b];
      const hold = Number.isFinite(scene.beats[b].hold) && scene.beats[b].hold > 0 ? scene.beats[b].hold : 0;
      const bStart = sceneStart + (starts[b] ?? 0);
      const bEnd = bStart + hold;
      const visible = state ? state.visible !== false && (state.opacity ?? 1) > 0.001 : false;

      const ownChanges = scene.beats[b].changes?.[el.id];
      const changedKeys = ownChanges ? Object.keys(ownChanges) : [];
      if (changedKeys.length > 0 || (b === 0 && visible)) {
        keyframes.push({
          beatIndex: b,
          atSec: bStart,
          changedKeys: changedKeys.length > 0 ? changedKeys : ["enter"],
          visibleInBeat: visible,
        });
      }

      if (visible) {
        visibleBeatIndices.push(b);
        if (!curSpan) {
          const appliedDelay = Math.min(delay, Math.max(0, hold * 0.6));
          curSpan = {
            rawStartSec: bStart,
            startSec: bStart + appliedDelay,
            endSec: bEnd,
            firstBeat: b,
            lastBeat: b,
          };
        } else {
          curSpan.endSec = bEnd;
          curSpan.lastBeat = b;
        }

        // Surface notable element-level FX into the scene's FX lane (deduped per beat+label)
        for (const badge of fxBadges) {
          if (
            badge === "Glint" ||
            badge === "Sheen" ||
            badge === "Shockwave" ||
            badge === "Light Spill" ||
            badge === "Split Type" ||
            badge === "Chromatic" ||
            badge === "Trim" ||
            badge.startsWith("Word ") ||
            badge.startsWith("Letter ")
          ) {
            const key = `${b}:${badge}`;
            if (!fxSeenPerBeat.has(key)) {
              fxSeenPerBeat.add(key);
              fxItems.push({
                id: `${scene.id}-fx-el-${el.id}-${b}-${badge}`,
                sceneId: scene.id,
                beatIndex: b,
                elementId: el.id,
                label: badge === "Trim" ? "Path Trim" : badge === "Glint" ? "3D Glint" : badge,
                category: badge === "Trim" || badge.startsWith("Word ") || badge.startsWith("Letter ") ? "motion" : "surface",
                startSec: bStart,
                endSec: bEnd,
              });
            }
          }
        }
      } else if (curSpan) {
        spans.push(curSpan);
        curSpan = null;
      }
    }
    if (curSpan) spans.push(curSpan);

    const parent = el.parent ? byId.get(el.parent) : undefined;
    const swatchColor =
      el.props.color && el.props.color !== "transparent"
        ? el.props.color
        : KIND_ACCENTS[el.kind].dot;

    elements.push({
      sceneId: scene.id,
      element: el,
      name: stageElementDisplayName(el),
      kind: el.kind,
      swatchColor,
      locked: !!el.locked,
      parentName: parent ? stageElementDisplayName(parent) : null,
      delay,
      fxBadges,
      spans,
      keyframes,
      visibleBeatIndices,
    });
  }

  return {
    sceneId: scene.id,
    sceneTitle: stageSceneDisplayName(scene),
    sceneStart,
    totalDuration,
    beats,
    sounds,
    fxItems,
    elements,
  };
}

// ---------------------------------------------------------------------------
// Shared Element Kind Icon
// ---------------------------------------------------------------------------

function ElementKindIcon({ kind, size = 12 }: { kind: StageElementKind; size?: number }) {
  switch (kind) {
    case "text":
      return <IoText size={size} className="shrink-0 text-emerald-300" />;
    case "device":
      return <IoDesktopOutline size={size} className="shrink-0 text-sky-300" />;
    case "path":
      return <IoGitBranchOutline size={size} className="shrink-0 text-blue-300" />;
    case "shape":
      return <IoShapesOutline size={size} className="shrink-0 text-indigo-300" />;
    case "image":
      return <IoImageOutline size={size} className="shrink-0 text-amber-300" />;
    case "icon":
      return <IoSparklesOutline size={size} className="shrink-0 text-pink-300" />;
    case "stack":
      return <IoLayersOutline size={size} className="shrink-0 text-slate-400" />;
    case "connector":
      return <IoLinkOutline size={size} className="shrink-0 text-cyan-300" />;
    case "graph":
    case "math":
      return <IoStatsChartOutline size={size} className="shrink-0 text-violet-300" />;
    default:
      return <IoShapesOutline size={size} className="shrink-0 text-neutral-400" />;
  }
}

// ---------------------------------------------------------------------------
// Component 1: TimelineElementsOutliner (BEFORE the timeline, pushes timeline right)
// ---------------------------------------------------------------------------

export interface TimelineElementsOutlinerProps {
  target: ActiveSequenceTarget | null;
  currentOutputTime: number;
  selectedElementIds: string[];
  declusterEnabled: boolean;
  onToggleDecluster: () => void;
  onClose: () => void;
  onSelectStageElement: (scene: StageScene, elementId: string, additive: boolean, seekToSec?: number) => void;
  onToggleStageElementVisible: (scene: StageScene, beatIndex: number, elementId: string, nextVisible: boolean) => void;
  onToggleStageElementLocked: (scene: StageScene, elementId: string) => void;
  onSelectClip: (clipId: string) => void;
  // Standard (non-scene) clip overlays overlapping the active clip
  textOverlays: TextOverlay[];
  imageOverlays: ImageOverlay[];
  blurOverlays: BlurOverlay[];
  adjustmentLayers: AdjustmentLayer[];
  pipOverlays: PipOverlay[];
  audioOverlays: AudioOverlay[];
  selectedTextOverlayId?: string | null;
  selectedImageOverlayId?: string | null;
  selectedBlurOverlayId?: string | null;
  selectedAdjustmentId?: string | null;
  selectedPipOverlayId?: string | null;
  selectedAudioOverlayId?: string | null;
  onSelectTextOverlay?: (id: string) => void;
  onSelectImageOverlay?: (id: string) => void;
  onSelectBlurOverlay?: (id: string) => void;
  onSelectAdjustment?: (id: string) => void;
  onSelectPipOverlay?: (id: string) => void;
  onSelectAudioOverlay?: (id: string) => void;
  onSeekToTime: (outputTime: number) => void;
  onContextMenuTarget?: (target: TimelineContextTarget, anchor: PopoverAnchor) => void;
}

type OutlinerFilterKind = "all" | "text" | "shape" | "media" | "fx";

export const TimelineElementsOutliner: React.FC<TimelineElementsOutlinerProps> = React.memo(
  ({
    target,
    currentOutputTime,
    selectedElementIds,
    declusterEnabled,
    onToggleDecluster,
    onClose,
    onSelectStageElement,
    onToggleStageElementVisible,
    onToggleStageElementLocked,
    onSelectClip,
    textOverlays,
    imageOverlays,
    blurOverlays,
    adjustmentLayers,
    pipOverlays,
    audioOverlays,
    selectedTextOverlayId,
    selectedImageOverlayId,
    selectedBlurOverlayId,
    selectedAdjustmentId,
    selectedPipOverlayId,
    selectedAudioOverlayId,
    onSelectTextOverlay,
    onSelectImageOverlay,
    onSelectBlurOverlay,
    onSelectAdjustment,
    onSelectPipOverlay,
    onSelectAudioOverlay,
    onSeekToTime,
    onContextMenuTarget,
  }) => {
    const [query, setQuery] = useState("");
    const [kindFilter, setKindFilter] = useState<OutlinerFilterKind>("all");

    const scene = target?.scene ?? null;
    const declustered = useMemo(
      () => (scene ? buildDeclusteredSceneData(scene, target?.startTime) : null),
      [scene, target?.startTime]
    );

    const activeBeatIdx = useMemo(() => {
      if (!scene) return 0;
      const local = currentOutputTime - (target?.startTime ?? scene.startTime);
      if (local < 0) return 0;
      return beatIndexAt(scene, local);
    }, [scene, target?.startTime, currentOutputTime]);

    const filteredSceneRows = useMemo(() => {
      if (!declustered) return [];
      const q = query.trim().toLowerCase();
      return declustered.elements.filter((row) => {
        if (kindFilter === "text" && row.kind !== "text" && row.kind !== "math") return false;
        if (kindFilter === "shape" && row.kind !== "shape" && row.kind !== "path" && row.kind !== "connector" && row.kind !== "stack") return false;
        if (kindFilter === "media" && row.kind !== "device" && row.kind !== "image" && row.kind !== "icon" && row.kind !== "graph") return false;
        if (kindFilter === "fx" && row.fxBadges.length === 0 && row.delay <= 0) return false;
        if (q.length > 0) {
          const hay = `${row.name} ${row.kind} ${row.fxBadges.join(" ")} ${row.parentName ?? ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }, [declustered, query, kindFilter]);

    // Standard clip items (when active clip is NOT a Motion Scene)
    const clipItems = useMemo(() => {
      if (!target || target.scene || !target.clip) return [];
      const start = target.startTime;
      const end = target.startTime + target.duration;
      const overlaps = (s: number, e: number) => e > start + 1e-3 && s < end - 1e-3;
      const q = query.trim().toLowerCase();

      type ClipOutlinerItem = {
        id: string;
        kind: "clip-fx" | "text" | "image" | "blur" | "fx" | "pip" | "audio";
        label: string;
        sub: string;
        selected: boolean;
        onClick: () => void;
        contextTarget?: TimelineContextTarget;
      };
      const items: ClipOutlinerItem[] = [];
      const c = target.clip;

      // Clip-level properties
      if (c.grade?.look?.name) {
        items.push({
          id: `clip-look-${c.id}`,
          kind: "clip-fx",
          label: `Look · ${c.grade.look.name}`,
          sub: "Color Grade",
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }
      if (c.colorFilter) {
        items.push({
          id: `clip-filter-${c.id}`,
          kind: "clip-fx",
          label: `Filter · ${c.colorFilter}`,
          sub: "Color",
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }
      if (c.fx) {
        items.push({
          id: `clip-fx-${c.id}`,
          kind: "clip-fx",
          label: `Clip FX · ${c.fx}`,
          sub: "Effect",
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }
      if (c.kenBurns) {
        items.push({
          id: `clip-kb-${c.id}`,
          kind: "clip-fx",
          label: `Motion · ${c.kenBurns}`,
          sub: "Camera",
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }
      if (c.transitionIn) {
        items.push({
          id: `clip-tr-${c.id}`,
          kind: "clip-fx",
          label: `Transition · ${c.transitionIn.type}`,
          sub: `${(c.transitionIn.duration ?? 0.5).toFixed(1)}s`,
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }
      if (c.keyframes && c.keyframes.length > 0) {
        items.push({
          id: `clip-kf-${c.id}`,
          kind: "clip-fx",
          label: `Keyframes (${c.keyframes.length})`,
          sub: "Zoom / Pan",
          selected: false,
          onClick: () => onSelectClip(c.id),
        });
      }

      for (const ov of textOverlays) {
        if (!overlaps(ov.startTime, ov.endTime)) continue;
        items.push({
          id: `txt-${ov.id}`,
          kind: "text",
          label: (ov.text || "Text").replace(/\s+/g, " ").trim().slice(0, 28),
          sub: `${ov.startTime.toFixed(1)}s–${ov.endTime.toFixed(1)}s`,
          selected: selectedTextOverlayId === ov.id,
          contextTarget: { kind: "text-overlay", overlay: ov },
          onClick: () => {
            onSelectTextOverlay?.(ov.id);
            if (currentOutputTime < ov.startTime || currentOutputTime > ov.endTime) {
              onSeekToTime((ov.startTime + ov.endTime) / 2);
            }
          },
        });
      }
      for (const ov of imageOverlays) {
        if (!overlaps(ov.startTime, ov.endTime)) continue;
        const label = ov.asset
          ? assetEntry(ov.asset.kind).label
          : (ov.originalSrc && !ov.originalSrc.startsWith("data:") ? ov.originalSrc : ov.src)
              .split(/[\\/]/)
              .pop() || "Image";
        items.push({
          id: `img-${ov.id}`,
          kind: "image",
          label,
          sub: `${ov.startTime.toFixed(1)}s–${ov.endTime.toFixed(1)}s`,
          selected: selectedImageOverlayId === ov.id,
          contextTarget: { kind: "image-overlay", overlay: ov },
          onClick: () => {
            onSelectImageOverlay?.(ov.id);
            if (currentOutputTime < ov.startTime || currentOutputTime > ov.endTime) {
              onSeekToTime((ov.startTime + ov.endTime) / 2);
            }
          },
        });
      }
      for (const ov of blurOverlays) {
        if (!overlaps(ov.startTime, ov.endTime)) continue;
        items.push({
          id: `blur-${ov.id}`,
          kind: "blur",
          label: ov.shape === "ellipse" ? "Blur Mask (Oval)" : "Blur Mask",
          sub: `${ov.startTime.toFixed(1)}s–${ov.endTime.toFixed(1)}s`,
          selected: selectedBlurOverlayId === ov.id,
          onClick: () => {
            onSelectBlurOverlay?.(ov.id);
            if (currentOutputTime < ov.startTime || currentOutputTime > ov.endTime) {
              onSeekToTime((ov.startTime + ov.endTime) / 2);
            }
          },
        });
      }
      for (const layer of adjustmentLayers) {
        if (!overlaps(layer.startTime, layer.endTime)) continue;
        items.push({
          id: `adj-${layer.id}`,
          kind: "fx",
          label: layer.name || (layer.look?.preset && layer.look.preset !== "none" ? `FX · ${layer.look.preset}` : "Adjustment FX"),
          sub: `${layer.startTime.toFixed(1)}s–${layer.endTime.toFixed(1)}s`,
          selected: selectedAdjustmentId === layer.id,
          contextTarget: { kind: "adjustment", layer },
          onClick: () => {
            onSelectAdjustment?.(layer.id);
            if (currentOutputTime < layer.startTime || currentOutputTime > layer.endTime) {
              onSeekToTime((layer.startTime + layer.endTime) / 2);
            }
          },
        });
      }
      for (const pip of pipOverlays) {
        if (!overlaps(pip.startTime, pip.endTime)) continue;
        items.push({
          id: `pip-${pip.id}`,
          kind: "pip",
          label: pip.sourcePath.split(/[\\/]/).pop() || "Overlay Video",
          sub: `${pip.startTime.toFixed(1)}s–${pip.endTime.toFixed(1)}s`,
          selected: selectedPipOverlayId === pip.id,
          contextTarget: { kind: "pip", overlay: pip },
          onClick: () => {
            onSelectPipOverlay?.(pip.id);
            if (currentOutputTime < pip.startTime || currentOutputTime > pip.endTime) {
              onSeekToTime((pip.startTime + pip.endTime) / 2);
            }
          },
        });
      }
      for (const au of audioOverlays) {
        if (!overlaps(au.startTime, au.endTime)) continue;
        items.push({
          id: `aud-${au.id}`,
          kind: "audio",
          label: au.label || au.src.split(/[\\/]/).pop() || "Audio",
          sub: `${au.startTime.toFixed(1)}s–${au.endTime.toFixed(1)}s`,
          selected: selectedAudioOverlayId === au.id,
          onClick: () => {
            onSelectAudioOverlay?.(au.id);
          },
        });
      }

      if (!q) return items;
      return items.filter((it) => `${it.label} ${it.sub}`.toLowerCase().includes(q));
    }, [
      target,
      query,
      textOverlays,
      imageOverlays,
      blurOverlays,
      adjustmentLayers,
      pipOverlays,
      audioOverlays,
      selectedTextOverlayId,
      selectedImageOverlayId,
      selectedBlurOverlayId,
      selectedAdjustmentId,
      selectedPipOverlayId,
      selectedAudioOverlayId,
      currentOutputTime,
      onSelectClip,
      onSelectTextOverlay,
      onSelectImageOverlay,
      onSelectBlurOverlay,
      onSelectAdjustment,
      onSelectPipOverlay,
      onSelectAudioOverlay,
      onSeekToTime,
    ]);

    const totalCount = scene ? declustered?.elements.length ?? 0 : clipItems.length;

    return (
      <div
        className="h-full flex flex-col min-h-0 bg-[#0d1016] text-neutral-200 select-none"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Outliner Header */}
        <div className="shrink-0 flex items-center justify-between gap-1 px-2 py-1.5 border-b border-white/10 bg-[#121620]">
          <div className="min-w-0 flex items-center gap-1.5">
            <span
              className={`shrink-0 px-1 py-px rounded text-[8.5px] font-bold uppercase tracking-wider ${
                scene ? "bg-teal-500/20 text-teal-300" : "bg-blue-500/20 text-blue-300"
              }`}
            >
              {scene ? "Scene" : "Clip"}
            </span>
            <span className="text-[11px] font-semibold text-white/95 truncate" title={target?.title ?? "Elements"}>
              {target?.title ?? "Elements"}
            </span>
            <span className="shrink-0 px-1 rounded-full bg-white/10 text-[9px] tabular-nums text-neutral-300">
              {totalCount}
            </span>
          </div>
          <div className="shrink-0 flex items-center gap-0.5">
            {scene && (
              <button
                type="button"
                title={
                  declusterEnabled
                    ? "Collapse declustered Beats, Sounds, FX & Element lanes on timeline"
                    : "Decluster Beats, Sounds, FX & Elements directly onto the timeline"
                }
                onClick={onToggleDecluster}
                className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors flex items-center gap-1 ${
                  declusterEnabled
                    ? "bg-teal-500/25 text-teal-200 ring-1 ring-teal-400/50"
                    : "bg-white/5 text-neutral-300 hover:bg-white/15 hover:text-white"
                }`}
              >
                <IoGitBranchOutline size={10} />
                <span>{declusterEnabled ? "Expanded" : "Decluster"}</span>
              </button>
            )}
            <button
              type="button"
              title="Close Elements panel"
              onClick={onClose}
              className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
            >
              <IoCloseOutline size={14} />
            </button>
          </div>
        </div>

        {/* Search + compact kind filters */}
        <div className="shrink-0 px-1.5 pt-1.5 pb-1 space-y-1 border-b border-white/5">
          <div className="relative flex items-center">
            <IoSearchOutline size={11} className="absolute left-2 text-neutral-500 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter elements..."
              className="w-full h-6 pl-6 pr-5 rounded bg-black/40 border border-white/10 text-[10.5px] text-neutral-200 placeholder:text-neutral-500 focus:outline-none focus:border-teal-400/60"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-1.5 text-neutral-400 hover:text-white"
              >
                <IoCloseOutline size={12} />
              </button>
            )}
          </div>
          {scene && totalCount > 4 && (
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {(
                [
                  ["all", "All"],
                  ["text", "Text"],
                  ["shape", "Shape"],
                  ["media", "Media"],
                  ["fx", "FX"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter(k)}
                  className={`px-1.5 py-0.5 rounded text-[9px] font-medium transition-colors shrink-0 ${
                    kindFilter === k
                      ? "bg-teal-500/25 text-teal-200"
                      : "bg-white/5 text-neutral-400 hover:text-neutral-200 hover:bg-white/10"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Vertically Scrollable Elements List */}
        <div className="flex-1 min-h-0 overflow-y-auto px-1.5 py-1 space-y-0.5">
          {!target ? (
            <div className="px-2 py-4 text-center text-[10.5px] text-neutral-500">
              Select a clip or Motion Scene on the timeline to inspect its elements.
            </div>
          ) : scene && declustered ? (
            filteredSceneRows.length === 0 ? (
              <div className="px-2 py-4 text-center text-[10.5px] text-neutral-500">
                No matching elements in this scene.
              </div>
            ) : (
              filteredSceneRows.map((row) => {
                const isSelected = selectedElementIds.includes(row.element.id);
                const visibleNow = row.visibleBeatIndices.includes(activeBeatIdx);
                const firstVisibleBeat = row.visibleBeatIndices[0];
                const beatRangeLabel =
                  row.visibleBeatIndices.length === 0
                    ? "Hidden"
                    : row.visibleBeatIndices.length === scene.beats.length
                      ? `All ${scene.beats.length}B`
                      : `B${row.visibleBeatIndices[0] + 1}${
                          row.visibleBeatIndices.length > 1
                            ? `–B${row.visibleBeatIndices[row.visibleBeatIndices.length - 1] + 1}`
                            : ""
                        }`;
                return (
                  <div
                    key={row.element.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
                      const seekTo =
                        !visibleNow && firstVisibleBeat !== undefined
                          ? (target.startTime + (beatRestTime(scene, firstVisibleBeat) - scene.startTime))
                          : undefined;
                      onSelectStageElement(scene, row.element.id, additive, seekTo);
                    }}
                    onContextMenu={(e) => {
                      if (!onContextMenuTarget) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectStageElement(scene, row.element.id, false);
                      onContextMenuTarget(
                        { kind: "element", scene, element: row.element, startSec: target.startTime },
                        { left: e.clientX, top: e.clientY }
                      );
                    }}
                    title={`${row.name} (${KIND_ACCENTS[row.kind].label})${row.fxBadges.length ? ` · FX: ${row.fxBadges.join(", ")}` : ""}${row.delay > 0 ? ` · Delay +${row.delay.toFixed(2)}s` : ""} — right-click for actions`}
                    className={`group flex items-center gap-1.5 px-1.5 py-1 rounded cursor-pointer transition-colors ${
                      isSelected
                        ? "bg-teal-500/25 ring-1 ring-teal-400/70 text-white"
                        : visibleNow
                          ? "hover:bg-white/10 text-neutral-200"
                          : "hover:bg-white/5 text-neutral-500"
                    }`}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: visibleNow ? row.swatchColor : "#475569",
                      }}
                    />
                    <ElementKindIcon kind={row.kind} size={11} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className={`text-[10.5px] leading-tight truncate ${isSelected ? "font-semibold" : "font-medium"}`}>
                          {row.name}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 mt-0.5 text-[8.5px] text-neutral-400 truncate">
                        <span className="tabular-nums shrink-0">{beatRangeLabel}</span>
                        {row.delay > 0 && (
                          <span className="px-1 rounded bg-sky-500/15 text-sky-300 tabular-nums shrink-0">
                            +{row.delay.toFixed(2)}s
                          </span>
                        )}
                        {row.fxBadges.slice(0, 2).map((b) => (
                          <span
                            key={b}
                            className="px-1 rounded bg-violet-500/20 text-violet-200 truncate"
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Quick actions: Eye & Lock */}
                    <div className="shrink-0 flex items-center gap-0.5 opacity-75 group-hover:opacity-100">
                      <button
                        type="button"
                        title={
                          visibleNow
                            ? `Hide in Beat ${activeBeatIdx + 1}`
                            : firstVisibleBeat !== undefined
                              ? `Show in Beat ${activeBeatIdx + 1}`
                              : "Show element"
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStageElementVisible(scene, activeBeatIdx, row.element.id, !visibleNow);
                        }}
                        className={`p-0.5 rounded hover:bg-white/15 ${
                          visibleNow ? "text-neutral-300" : "text-amber-400/80"
                        }`}
                      >
                        {visibleNow ? <IoEyeOutline size={11} /> : <IoEyeOffOutline size={11} />}
                      </button>
                      <button
                        type="button"
                        title={row.locked ? "Unlock element" : "Lock element"}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStageElementLocked(scene, row.element.id);
                        }}
                        className={`p-0.5 rounded hover:bg-white/15 ${
                          row.locked ? "text-amber-400" : "text-neutral-500 hover:text-neutral-200"
                        }`}
                      >
                        {row.locked ? <IoLockClosedOutline size={10} /> : <IoLockOpenOutline size={10} />}
                      </button>
                    </div>
                  </div>
                );
              })
            )
          ) : clipItems.length === 0 ? (
            <div className="px-2 py-4 text-center text-[10.5px] text-neutral-500 space-y-1">
              <IoFilmOutline size={16} className="mx-auto text-neutral-600" />
              <div>No attached overlays or FX on this clip yet.</div>
            </div>
          ) : (
            clipItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                onContextMenu={(e) => {
                  if (!onContextMenuTarget || !item.contextTarget) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenuTarget(item.contextTarget, { left: e.clientX, top: e.clientY });
                }}
                className={`w-full text-left flex items-center gap-1.5 px-1.5 py-1 rounded transition-colors ${
                  item.selected
                    ? "bg-blue-500/25 ring-1 ring-blue-400/70 text-white"
                    : "hover:bg-white/10 text-neutral-200"
                }`}
              >
                {item.kind === "text" && <IoText size={11} className="shrink-0 text-purple-300" />}
                {item.kind === "image" && <IoImageOutline size={11} className="shrink-0 text-amber-300" />}
                {item.kind === "blur" && <MdBlurOn size={12} className="shrink-0 text-sky-300" />}
                {item.kind === "fx" && <IoColorFilterOutline size={11} className="shrink-0 text-violet-300" />}
                {item.kind === "clip-fx" && <IoColorWandOutline size={11} className="shrink-0 text-teal-300" />}
                {item.kind === "pip" && <MdPictureInPictureAlt size={11} className="shrink-0 text-fuchsia-300" />}
                {item.kind === "audio" && <IoMusicalNotesOutline size={11} className="shrink-0 text-emerald-300" />}
                <div className="min-w-0 flex-1">
                  <div className="text-[10.5px] font-medium truncate">{item.label}</div>
                  <div className="text-[8.5px] text-neutral-400 tabular-nums truncate">{item.sub}</div>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    );
  }
);

TimelineElementsOutliner.displayName = "TimelineElementsOutliner";

// ---------------------------------------------------------------------------
// Component 2: DeclusteredSceneTracks (Time-aligned Beats, Sounds, FX & Element lanes)
// ---------------------------------------------------------------------------

export interface DeclusteredSceneEntry {
  scene: StageScene;
  startSec: number;
}

export interface DeclusteredSceneTracksProps {
  entries: DeclusteredSceneEntry[];
  activeSceneId: string | null;
  pxPerSec: number;
  currentOutputTime: number;
  isPlaying?: boolean;
  followPlayhead?: boolean;
  selectedElementIds: string[];
  onCloseDecluster: () => void;
  onSelectBeat: (scene: StageScene, beatIndex: number, sceneStartSec: number) => void;
  onSelectElement: (scene: StageScene, elementId: string, additive: boolean, seekToSec?: number) => void;
  onSelectSceneOnly: (scene: StageScene, seekToSec?: number) => void;
  onContextMenuTarget?: (target: TimelineContextTarget, anchor: PopoverAnchor) => void;
  onResizeBeatHold?: (sceneId: string, beatIndex: number, nextHoldSec: number) => void;
  onScrubElementDelay?: (sceneId: string, elementId: string, nextDelaySec: number) => void;
  beatTimes?: number[];
  onSnapSceneToMusic?: (sceneId: string) => void;
  onToggleAudioReactivePulse?: (sceneId: string) => void;
}

const DECLUSTER_ANIM_CSS = `
@keyframes tlDeclusterReveal {
  from { opacity: 0; transform: translateY(3px); }
  to { opacity: 1; transform: translateY(0); }
}
`;

export const DeclusteredSceneTracks: React.FC<DeclusteredSceneTracksProps> = React.memo(
  ({
    entries,
    activeSceneId,
    pxPerSec,
    currentOutputTime,
    isPlaying = false,
    followPlayhead = true,
    selectedElementIds,
    onCloseDecluster,
    onSelectBeat,
    onSelectElement,
    onSelectSceneOnly,
    onContextMenuTarget,
    onResizeBeatHold,
    onScrubElementDelay,
    beatTimes = [],
    onSnapSceneToMusic,
    onToggleAudioReactivePulse,
  }) => {
    const [scopeAllScenes, setScopeAllScenes] = useState(false);
    const [beatDrag, setBeatDrag] = useState<{
      sceneId: string;
      beatIndex: number;
      startClientX: number;
      baseHold: number;
      liveHold: number;
    } | null>(null);
    const [delayDrag, setDelayDrag] = useState<{
      sceneId: string;
      elementId: string;
      startClientX: number;
      baseDelay: number;
      maxDelay: number;
      liveDelay: number;
    } | null>(null);

    const allSceneData = useMemo(
      () => entries.map((e) => ({ entry: e, data: buildDeclusteredSceneData(e.scene, e.startSec) })),
      [entries]
    );

    const playheadSceneId = useMemo(() => {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const d = sceneDuration(e.scene);
        const isLast = i === entries.length - 1;
        const inside = isLast
          ? currentOutputTime >= e.startSec - 1e-4 && currentOutputTime <= e.startSec + d + 1e-4
          : currentOutputTime >= e.startSec - 1e-4 && currentOutputTime < e.startSec + d - 1e-4;
        if (inside) return e.scene.id;
      }
      return null;
    }, [entries, currentOutputTime]);

    const resolvedActiveId = useMemo(() => {
      if ((isPlaying || followPlayhead) && playheadSceneId) return playheadSceneId;
      if (activeSceneId && entries.some((e) => e.scene.id === activeSceneId)) return activeSceneId;
      return playheadSceneId ?? entries[0]?.scene.id ?? null;
    }, [isPlaying, followPlayhead, playheadSceneId, activeSceneId, entries]);

    const elementLaneGroups = useMemo(() => {
      if (scopeAllScenes) return allSceneData;
      return allSceneData.filter((g) => g.entry.scene.id === resolvedActiveId);
    }, [allSceneData, scopeAllScenes, resolvedActiveId]);

    const activeGroup = useMemo(
      () => allSceneData.find((g) => g.entry.scene.id === resolvedActiveId) ?? allSceneData[0] ?? null,
      [allSceneData, resolvedActiveId]
    );

    if (entries.length === 0) return null;

    const totalSounds = allSceneData.reduce((n, g) => n + g.data.sounds.length, 0);
    const totalFx = allSceneData.reduce((n, g) => n + g.data.fxItems.length, 0);
    const totalElementRows = elementLaneGroups.reduce((n, g) => n + g.data.elements.length, 0);

    return (
      <div
        className="border-t border-teal-500/35 bg-[#0a0e14]/95"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <style>{DECLUSTER_ANIM_CSS}</style>
        {/* Sticky Decluster Control Bar */}
        <div className="h-6 relative border-b border-white/10 bg-[#0e1520]">
          <div className="sticky left-0 z-20 inline-flex items-center gap-2 h-full pl-2 pr-3 bg-gradient-to-r from-[#0e1520] via-[#0e1520]/95 to-transparent">
            <span className="inline-flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-wider text-teal-300">
              <IoGitBranchOutline size={11} />
              Declustered
            </span>
            {isPlaying && (
              <span className="inline-flex items-center gap-1 px-1.5 py-px rounded-full bg-emerald-500/20 border border-emerald-400/40 text-[8.5px] font-semibold uppercase tracking-wider text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Live
              </span>
            )}
            {activeGroup && (
              <span className="text-[10px] text-neutral-200 font-medium truncate max-w-[190px] transition-opacity duration-150">
                {scopeAllScenes ? `All ${entries.length} Scenes` : activeGroup.data.sceneTitle}
              </span>
            )}
            {entries.length > 1 && (
              <div className="inline-flex items-center rounded bg-black/40 p-px border border-white/10">
                <button
                  type="button"
                  onClick={() => setScopeAllScenes(false)}
                  className={`px-1.5 py-px rounded text-[8.5px] font-medium transition-colors ${
                    !scopeAllScenes ? "bg-teal-500/30 text-teal-100" : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Active Scene
                </button>
                <button
                  type="button"
                  onClick={() => setScopeAllScenes(true)}
                  className={`px-1.5 py-px rounded text-[8.5px] font-medium transition-colors ${
                    scopeAllScenes ? "bg-teal-500/30 text-teal-100" : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  All ({entries.length})
                </button>
              </div>
            )}
            {activeGroup && beatTimes.length >= 2 && onSnapSceneToMusic && (
              <button
                type="button"
                onClick={() => onSnapSceneToMusic(activeGroup.entry.scene.id)}
                title="Snap this scene's beat holds to the soundtrack's detected musical downbeats"
                className="px-1.5 py-px rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/40 text-[8.5px] font-semibold text-amber-200 transition-colors"
              >
                Snap to Music
              </button>
            )}
            {activeGroup && beatTimes.length >= 2 && onToggleAudioReactivePulse && (
              <button
                type="button"
                onClick={() => onToggleAudioReactivePulse(activeGroup.entry.scene.id)}
                title="Add or toggle an Audio-Reactive Pulse channel synced to music beats"
                className="px-1.5 py-px rounded bg-fuchsia-500/20 hover:bg-fuchsia-500/35 border border-fuchsia-400/40 text-[8.5px] font-semibold text-fuchsia-200 transition-colors"
              >
                Audio Pulse
              </button>
            )}
            <button
              type="button"
              title="Collapse declustered timeline lanes"
              onClick={onCloseDecluster}
              className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-white/10"
            >
              <IoCloseOutline size={13} />
            </button>
          </div>
        </div>

        {/* LANE 1: BEATS & CAMERA */}
        <div className="h-[26px] relative border-b border-white/5">
          <div className="sticky left-0 z-20 inline-flex items-center h-full pl-1.5 pr-2 bg-gradient-to-r from-[#0a0e14] via-[#0a0e14]/90 to-transparent pointer-events-none">
            <span className="px-1 py-px rounded bg-[#0a0e14]/90 border border-teal-500/25 text-[8.5px] font-bold uppercase tracking-wider text-teal-300/95">
              Beats
            </span>
          </div>
          {allSceneData.map(({ entry, data }) =>
            data.beats.map((b) => {
              const isDraggingThisBeat =
                beatDrag !== null && beatDrag.sceneId === entry.scene.id && beatDrag.beatIndex === b.beatIndex;
              const liveDeltaSec =
                beatDrag !== null && beatDrag.sceneId === entry.scene.id && b.beatIndex > beatDrag.beatIndex
                  ? beatDrag.liveHold - beatDrag.baseHold
                  : 0;
              const displayHold = isDraggingThisBeat ? beatDrag!.liveHold : b.hold;
              const left = (b.startSec + liveDeltaSec) * pxPerSec;
              const width = Math.max(4, displayHold * pxPerSec - 2);
              const isNow =
                currentOutputTime >= b.startSec - 1e-4 &&
                currentOutputTime < b.endSec - 1e-4;
              const isActiveScene = entry.scene.id === resolvedActiveId;
              return (
                <div
                  key={`${entry.scene.id}-beat-${b.beatId}`}
                  style={{ left: left + 1, width }}
                  className="group/beat absolute top-[3px] bottom-[3px]"
                >
                  <button
                    type="button"
                    onClick={() => onSelectBeat(entry.scene, b.beatIndex, entry.startSec)}
                    onContextMenu={(e) => {
                      if (!onContextMenuTarget) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuTarget(
                        { kind: "beat", scene: entry.scene, beatIndex: b.beatIndex, startSec: entry.startSec },
                        { left: e.clientX, top: e.clientY }
                      );
                    }}
                    title={`${data.sceneTitle} · Beat ${b.beatIndex + 1} (${displayHold.toFixed(2)}s)${b.zoomLabel ? ` · Cam ${b.zoomLabel}` : ""}${b.bgBadge ? ` · BG ${b.bgBadge}` : ""}${b.sound ? ` · SFX ${SOUND_LABELS[b.sound]}` : ""} — click to jump, drag right edge to retime, right-click for actions`}
                    className={`w-full h-full rounded px-1.5 flex items-center gap-1 text-[9.5px] overflow-hidden border transition-colors ${
                      isDraggingThisBeat
                        ? "bg-amber-500/35 border-amber-300 text-white font-semibold z-20"
                        : isNow
                          ? "bg-teal-500/40 border-amber-300/90 text-white font-semibold z-10"
                          : isActiveScene
                            ? "bg-teal-900/55 border-teal-400/50 text-teal-100 hover:bg-teal-800/65"
                            : "bg-teal-950/50 border-teal-700/40 text-teal-300/75 hover:bg-teal-900/60"
                    }`}
                  >
                    <span className="shrink-0 font-bold tabular-nums">{b.label}</span>
                    {width >= 48 && (
                      <span className="text-[8.5px] text-teal-200/80 tabular-nums shrink-0">
                        {displayHold.toFixed(1)}s
                      </span>
                    )}
                    {width >= 82 && b.zoomLabel && (
                      <span className="px-1 rounded bg-black/35 text-[8px] text-amber-200 tabular-nums shrink-0">
                        {b.zoomLabel}
                      </span>
                    )}
                    {width >= 112 && b.bgBadge && (
                      <span className="px-1 rounded bg-white/10 text-[8px] text-sky-200 truncate">
                        {b.bgBadge}
                      </span>
                    )}
                  </button>
                  {/* Direct right-edge drag handle to retime this beat's hold duration at 60fps */}
                  {onResizeBeatHold && width >= 18 && (
                    <div
                      title={`Drag to retime Beat ${b.beatIndex + 1} hold (${displayHold.toFixed(2)}s)`}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setBeatDrag({
                          sceneId: entry.scene.id,
                          beatIndex: b.beatIndex,
                          startClientX: e.clientX,
                          baseHold: b.hold,
                          liveHold: b.hold,
                        });
                      }}
                      onPointerMove={(e) => {
                        if (!beatDrag || beatDrag.sceneId !== entry.scene.id || beatDrag.beatIndex !== b.beatIndex) return;
                        const deltaSec = (e.clientX - beatDrag.startClientX) / Math.max(1, pxPerSec);
                        const nextHold = Math.max(0.2, Math.min(30, Math.round((beatDrag.baseHold + deltaSec) * 20) / 20));
                        if (nextHold !== beatDrag.liveHold) {
                          setBeatDrag((prev) => (prev ? { ...prev, liveHold: nextHold } : null));
                        }
                      }}
                      onPointerUp={(e) => {
                        if (!beatDrag || beatDrag.sceneId !== entry.scene.id || beatDrag.beatIndex !== b.beatIndex) return;
                        try {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        } catch {
                          // ignore
                        }
                        const finalHold = beatDrag.liveHold;
                        setBeatDrag(null);
                        if (Math.abs(finalHold - beatDrag.baseHold) >= 0.01) {
                          onResizeBeatHold(entry.scene.id, b.beatIndex, finalHold);
                        }
                      }}
                      onPointerCancel={() => setBeatDrag(null)}
                      className={`absolute top-0 bottom-0 -right-[3px] w-[7px] z-20 cursor-ew-resize flex items-center justify-center transition-opacity ${
                        isDraggingThisBeat ? "opacity-100" : "opacity-0 group-hover/beat:opacity-100"
                      }`}
                    >
                      <span className="w-[2px] h-3 rounded-full bg-amber-300 shadow" />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* LANE 2: SOUNDS / SFX */}
        <div className="h-[24px] relative border-b border-white/5">
          <div className="sticky left-0 z-20 inline-flex items-center gap-1 h-full pl-1.5 pr-2 bg-gradient-to-r from-[#0a0e14] via-[#0a0e14]/90 to-transparent pointer-events-none">
            <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-[#0a0e14]/90 border border-amber-500/25 text-[8.5px] font-bold uppercase tracking-wider text-amber-300/95">
              <IoVolumeHighOutline size={9} />
              SFX{totalSounds > 0 ? ` ${totalSounds}` : ""}
            </span>
          </div>
          {allSceneData.map(({ entry, data }) =>
            data.sounds.map((s) => {
              const left = s.atSec * pxPerSec;
              const width = Math.max(46, Math.min(84, (s.endSec - s.atSec) * pxPerSec));
              const isSoundLive =
                currentOutputTime >= s.atSec - 0.03 && currentOutputTime <= s.endSec + 0.02;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelectBeat(entry.scene, s.beatIndex, entry.startSec)}
                  onContextMenu={(e) => {
                    if (!onContextMenuTarget) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onContextMenuTarget(
                      { kind: "sound", scene: entry.scene, beatIndex: s.beatIndex, sound: s.sound, startSec: entry.startSec },
                      { left: e.clientX, top: e.clientY }
                    );
                  }}
                  title={`${data.sceneTitle} · Beat ${s.beatIndex + 1} SFX: ${SOUND_LABELS[s.sound]} @ ${s.atSec.toFixed(2)}s — right-click to swap or mute`}
                  style={{ left: left + 1, width }}
                  className={`absolute top-[3px] bottom-[3px] rounded-full px-1.5 flex items-center gap-1 border text-[9px] font-medium overflow-hidden transition-all duration-150 ${
                    isSoundLive
                      ? "bg-amber-400/40 border-amber-200 text-white shadow-[0_0_8px_rgba(251,191,36,0.45)] z-10"
                      : "bg-amber-500/20 hover:bg-amber-500/35 border-amber-400/55 text-amber-100"
                  }`}
                >
                  <IoMusicalNotesOutline size={9} className={`shrink-0 ${isSoundLive ? "text-white" : "text-amber-300"}`} />
                  <span className="truncate">{SOUND_LABELS[s.sound]}</span>
                </button>
              );
            })
          )}
        </div>

        {/* LANE 3: EFFECTS / ANIMATIONS */}
        <div className="h-[24px] relative border-b border-white/10">
          <div className="sticky left-0 z-20 inline-flex items-center gap-1 h-full pl-1.5 pr-2 bg-gradient-to-r from-[#0a0e14] via-[#0a0e14]/90 to-transparent pointer-events-none">
            <span className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-[#0a0e14]/90 border border-violet-500/25 text-[8.5px] font-bold uppercase tracking-wider text-violet-300/95">
              <IoSparklesOutline size={9} />
              FX{totalFx > 0 ? ` ${totalFx}` : ""}
            </span>
          </div>
          {(() => {
            // Non-overlapping horizontal packing across the entire FX lane so chips never collide
            let nextFreePx = -Infinity;
            return allSceneData.map(({ entry, data }) =>
              data.fxItems.map((fx) => {
                const startPx = fx.startSec * pxPerSec;
                const endPx = fx.endSec * pxPerSec;
                const leftPx = Math.max(startPx + 1, nextFreePx + 3);
                const availPx = endPx - leftPx - 2;
                const desiredPx = Math.max(42, Math.min(88, fx.label.length * 5.8 + 14));
                if (availPx < 30 && leftPx > startPx + 1) return null;
                const widthPx = Math.max(30, Math.min(desiredPx, Math.max(30, endPx - leftPx - 2)));
                nextFreePx = leftPx + widthPx;
                const tone =
                  fx.category === "backdrop"
                    ? "bg-sky-500/20 border-sky-400/55 text-sky-100 hover:bg-sky-500/35"
                    : fx.category === "camera"
                      ? "bg-emerald-500/20 border-emerald-400/55 text-emerald-100 hover:bg-emerald-500/35"
                      : fx.category === "motion"
                        ? "bg-fuchsia-500/20 border-fuchsia-400/55 text-fuchsia-100 hover:bg-fuchsia-500/35"
                        : "bg-violet-500/25 border-violet-400/55 text-violet-100 hover:bg-violet-500/40";
                const isFxLive =
                  currentOutputTime >= fx.startSec - 0.02 && currentOutputTime <= fx.endSec + 0.02;
                return (
                  <button
                    key={fx.id}
                    type="button"
                    onClick={() => {
                      const seekAt = beatRestTime(entry.scene, fx.beatIndex) - entry.scene.startTime + entry.startSec;
                      if (fx.elementId) {
                        onSelectElement(entry.scene, fx.elementId, false, seekAt);
                      } else {
                        onSelectSceneOnly(entry.scene, seekAt);
                      }
                    }}
                    onContextMenu={(e) => {
                      if (!onContextMenuTarget) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuTarget(
                        { kind: "fx", scene: entry.scene, fx, startSec: entry.startSec },
                        { left: e.clientX, top: e.clientY }
                      );
                    }}
                    title={`${data.sceneTitle} · Beat ${fx.beatIndex + 1} · ${fx.label} — right-click to inspect or remove`}
                    style={{ left: leftPx, width: widthPx }}
                    className={`absolute top-[3px] bottom-[3px] rounded px-1.5 flex items-center text-[8.5px] font-medium border truncate transition-all duration-150 ${tone} ${
                      isFxLive ? "brightness-125 ring-1 ring-white/40 z-10" : isPlaying ? "opacity-65" : ""
                    }`}
                  >
                    {fx.label}
                  </button>
                );
              })
            );
          })()}
        </div>

        {/* LANES 4..N: PER-ELEMENT TIMELINE TRACKS */}
        {totalElementRows > 0 && (
          <div
            key={scopeAllScenes ? "all-scenes" : (resolvedActiveId ?? "none")}
            style={{ animation: "tlDeclusterReveal 180ms cubic-bezier(0.22, 1, 0.36, 1)" }}
            className="divide-y divide-white/[0.04]"
          >
            {elementLaneGroups.map(({ entry, data }) =>
              data.elements.map((row) => {
                const isSelected = selectedElementIds.includes(row.element.id);
                const accent = KIND_ACCENTS[row.kind];
                const isRowLive = row.spans.some(
                  (sp) => currentOutputTime >= sp.startSec - 0.01 && currentOutputTime <= sp.endSec + 0.01
                );
                const isRowInDelay =
                  !isRowLive &&
                  row.spans.some(
                    (sp) => currentOutputTime >= sp.rawStartSec - 0.01 && currentOutputTime < sp.startSec
                  );
                return (
                  <div
                    key={`${entry.scene.id}-el-${row.element.id}`}
                    className={`h-[24px] relative transition-colors duration-200 ${
                      isSelected
                        ? "bg-teal-500/15"
                        : isRowLive
                          ? "bg-white/[0.03]"
                          : "hover:bg-white/[0.03]"
                    }`}
                  >
                    {/* Sticky left label so each element row stays readable while scrolling horizontally */}
                    <button
                      type="button"
                      onClick={(e) => {
                        const firstSpan = row.spans[0];
                        const seekTo =
                          firstSpan &&
                          (currentOutputTime < firstSpan.startSec || currentOutputTime > firstSpan.endSec)
                            ? firstSpan.startSec + Math.min(0.45, Math.max(0, (firstSpan.endSec - firstSpan.startSec) * 0.45))
                            : undefined;
                        onSelectElement(entry.scene, row.element.id, e.ctrlKey || e.metaKey || e.shiftKey, seekTo);
                      }}
                      onContextMenu={(e) => {
                        if (!onContextMenuTarget) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectElement(entry.scene, row.element.id, false);
                        onContextMenuTarget(
                          { kind: "element", scene: entry.scene, element: row.element, startSec: entry.startSec },
                          { left: e.clientX, top: e.clientY }
                        );
                      }}
                      title={`Select ${row.name} (${accent.label}) — right-click for actions`}
                      className={`sticky left-0 z-20 inline-flex items-center gap-1 h-full pl-2 pr-3 max-w-[152px] bg-gradient-to-r from-[#0a0e14] via-[#0a0e14]/92 to-transparent text-left transition-all duration-200 ${
                        isSelected
                          ? "text-teal-200 font-semibold"
                          : isRowLive
                            ? "text-white font-medium"
                            : isPlaying
                              ? "text-neutral-500"
                              : "text-neutral-300 hover:text-white"
                      }`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0 transition-all duration-200"
                        style={{
                          backgroundColor: isRowLive || !isPlaying ? row.swatchColor : "#475569",
                          boxShadow: isRowLive ? `0 0 6px ${row.swatchColor}` : undefined,
                        }}
                      />
                      <ElementKindIcon kind={row.kind} size={10} />
                      <span className="text-[9.5px] truncate">{row.name}</span>
                    </button>

                    {/* Visible time span bars for this element */}
                    {row.spans.map((sp, si) => {
                      const isScrubbingDelay =
                        si === 0 &&
                        delayDrag !== null &&
                        delayDrag.sceneId === entry.scene.id &&
                        delayDrag.elementId === row.element.id;
                      const effectiveStartSec = isScrubbingDelay ? sp.rawStartSec + delayDrag!.liveDelay : sp.startSec;
                      const rawLeft = sp.rawStartSec * pxPerSec;
                      const barLeft = effectiveStartSec * pxPerSec;
                      const delayPx = Math.max(0, barLeft - rawLeft);
                      const barWidth = Math.max(6, (sp.endSec - effectiveStartSec) * pxPerSec - 2);
                      const spanLive =
                        currentOutputTime >= effectiveStartSec - 0.01 && currentOutputTime <= sp.endSec + 0.01;
                      const spanDur = Math.max(0.001, sp.endSec - effectiveStartSec);
                      const progressPct = spanLive
                        ? Math.max(0, Math.min(100, ((currentOutputTime - effectiveStartSec) / spanDur) * 100))
                        : 0;
                      const firstBeatHold = Math.max(0.2, entry.scene.beats[sp.firstBeat]?.hold ?? 1);
                      const maxDelayForSpan = Math.max(0, Math.min(2.5, firstBeatHold * 0.72));
                      return (
                        <React.Fragment key={`${row.element.id}-sp-${si}`}>
                          {delayPx >= 2 && (
                            <div
                              title={`Entrance delay: +${(isScrubbingDelay ? delayDrag!.liveDelay : row.delay).toFixed(2)}s`}
                              style={{ left: rawLeft + 1, width: delayPx }}
                              className={`absolute top-[9px] h-[6px] rounded-l border-y border-l border-dashed pointer-events-none transition-colors duration-150 ${
                                isScrubbingDelay || isRowInDelay
                                  ? "bg-sky-300/40 border-sky-300/85"
                                  : "bg-white/15 border-white/30"
                              }`}
                            />
                          )}
                          <div
                            style={{ left: barLeft + 1, width: barWidth }}
                            className="group/bar absolute top-[3px] bottom-[3px]"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                const seekTo =
                                  currentOutputTime < effectiveStartSec || currentOutputTime > sp.endSec
                                    ? effectiveStartSec + Math.min(0.45, Math.max(0, (sp.endSec - effectiveStartSec) * 0.45))
                                    : undefined;
                                onSelectElement(
                                  entry.scene,
                                  row.element.id,
                                  e.ctrlKey || e.metaKey || e.shiftKey,
                                  seekTo
                                );
                              }}
                              onContextMenu={(e) => {
                                if (!onContextMenuTarget) return;
                                e.preventDefault();
                                e.stopPropagation();
                                onSelectElement(entry.scene, row.element.id, false);
                                onContextMenuTarget(
                                  { kind: "element", scene: entry.scene, element: row.element, startSec: entry.startSec },
                                  { left: e.clientX, top: e.clientY }
                                );
                              }}
                              title={`${row.name} · B${sp.firstBeat + 1}–B${sp.lastBeat + 1}${row.fxBadges.length ? ` · ${row.fxBadges.join(", ")}` : ""} — drag left edge to adjust delay, right-click for actions`}
                              className={`w-full h-full rounded border px-1.5 flex items-center gap-1 text-[9px] text-white/95 overflow-hidden transition-all duration-200 ${
                                accent.bar
                              } ${
                                isScrubbingDelay
                                  ? "border-sky-300 ring-1 ring-sky-300/70 z-20"
                                  : isSelected
                                    ? "border-amber-300 ring-1 ring-amber-300/60 z-10"
                                    : spanLive
                                      ? `${accent.border} brightness-125 shadow-[0_0_10px_rgba(56,189,248,0.28)] z-[5]`
                                      : `${accent.border} ${isPlaying ? "opacity-45" : "opacity-90"}`
                              }`}
                            >
                              {spanLive && (
                                <span
                                  className="pointer-events-none absolute inset-y-0 left-0 bg-white/15 transition-[width] duration-100 ease-linear"
                                  style={{ width: `${progressPct}%` }}
                                />
                              )}
                              <span className="relative truncate font-medium">
                                {isScrubbingDelay ? `+${delayDrag!.liveDelay.toFixed(2)}s` : row.name}
                              </span>
                              {!isScrubbingDelay && barWidth >= 96 && row.fxBadges.length > 0 && (
                                <span className="relative shrink-0 px-1 rounded bg-black/35 text-[8px] text-white/85">
                                  {row.fxBadges[0]}
                                </span>
                              )}
                            </button>
                            {/* Direct left-edge drag handle to scrub entrance delay at 60fps */}
                            {si === 0 && onScrubElementDelay && barWidth >= 14 && (
                              <div
                                title={`Drag left edge to adjust entrance delay (+${row.delay.toFixed(2)}s)`}
                                onPointerDown={(e) => {
                                  if (e.button !== 0) return;
                                  e.stopPropagation();
                                  e.currentTarget.setPointerCapture(e.pointerId);
                                  setDelayDrag({
                                    sceneId: entry.scene.id,
                                    elementId: row.element.id,
                                    startClientX: e.clientX,
                                    baseDelay: row.delay,
                                    maxDelay: maxDelayForSpan,
                                    liveDelay: row.delay,
                                  });
                                }}
                                onPointerMove={(e) => {
                                  if (
                                    !delayDrag ||
                                    delayDrag.sceneId !== entry.scene.id ||
                                    delayDrag.elementId !== row.element.id
                                  )
                                    return;
                                  const deltaSec = (e.clientX - delayDrag.startClientX) / Math.max(1, pxPerSec);
                                  const nextDelay = Math.max(
                                    0,
                                    Math.min(delayDrag.maxDelay, Math.round((delayDrag.baseDelay + deltaSec) * 50) / 50)
                                  );
                                  if (nextDelay !== delayDrag.liveDelay) {
                                    setDelayDrag((prev) => (prev ? { ...prev, liveDelay: nextDelay } : null));
                                  }
                                }}
                                onPointerUp={(e) => {
                                  if (
                                    !delayDrag ||
                                    delayDrag.sceneId !== entry.scene.id ||
                                    delayDrag.elementId !== row.element.id
                                  )
                                    return;
                                  try {
                                    e.currentTarget.releasePointerCapture(e.pointerId);
                                  } catch {
                                    // ignore
                                  }
                                  const finalDelay = delayDrag.liveDelay;
                                  setDelayDrag(null);
                                  if (Math.abs(finalDelay - delayDrag.baseDelay) >= 0.005) {
                                    onScrubElementDelay(entry.scene.id, row.element.id, finalDelay);
                                  }
                                }}
                                onPointerCancel={() => setDelayDrag(null)}
                                className={`absolute top-0 bottom-0 -left-[3px] w-[7px] z-20 cursor-ew-resize flex items-center justify-center transition-opacity ${
                                  isScrubbingDelay ? "opacity-100" : "opacity-0 group-hover/bar:opacity-100"
                                }`}
                              >
                                <span className="w-[2px] h-3 rounded-full bg-sky-300 shadow" />
                              </div>
                            )}
                          </div>
                        </React.Fragment>
                      );
                    })}

                    {/* Beat keyframe diamonds where this element changes properties */}
                    {row.keyframes.map((kf) => (
                      <button
                        key={`${row.element.id}-kf-${kf.beatIndex}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const restLocal = beatRestTime(entry.scene, kf.beatIndex) - entry.scene.startTime;
                          onSelectElement(entry.scene, row.element.id, false, entry.startSec + restLocal);
                        }}
                        onContextMenu={(e) => {
                          if (!onContextMenuTarget) return;
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectElement(entry.scene, row.element.id, false);
                          onContextMenuTarget(
                            {
                              kind: "element",
                              scene: entry.scene,
                              element: row.element,
                              startSec: entry.startSec,
                              keyframeBeatIndex: kf.beatIndex,
                            },
                            { left: e.clientX, top: e.clientY }
                          );
                        }}
                        title={`${row.name} · Beat ${kf.beatIndex + 1} keyframe (${kf.changedKeys.join(", ")}) — click to jump, right-click for actions`}
                        style={{ left: kf.atSec * pxPerSec - 4 }}
                        className="absolute top-1/2 -translate-y-1/2 z-[15] w-2 h-2 rotate-45 bg-amber-300 hover:bg-white border border-black/70 shadow-sm transition-transform hover:scale-125"
                      />
                    ))}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    );
  }
);

DeclusteredSceneTracks.displayName = "DeclusteredSceneTracks";

// ---------------------------------------------------------------------------
// Component 3: TimelinePaceHeatmapBar (Phase 4 — Cinetic tempo.py pace ribbon)
// ---------------------------------------------------------------------------

export interface TimelinePaceHeatmapBarProps {
  report: TimelinePaceReport;
  pxPerSec: number;
  onSeekToTime: (sec: number) => void;
  onTightenPace: () => void;
  onClose: () => void;
}

export const TimelinePaceHeatmapBar: React.FC<TimelinePaceHeatmapBarProps> = React.memo(
  ({ report, pxPerSec, onSeekToTime, onTightenPace, onClose }) => {
    if (report.bins.length === 0) return null;
    const slowCount = report.slowZones.length;
    const hasTightenable = report.slowZones.some((z) => z.sceneId !== undefined && z.beatIndex !== undefined);

    return (
      <div
        className="h-[22px] relative border-y border-white/10 bg-[#0b0f17] select-none"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Sticky left Pace summary & 1-click Tighten button */}
        <div className="sticky left-0 z-20 inline-flex items-center gap-1.5 h-full pl-1.5 pr-3 bg-gradient-to-r from-[#0b0f17] via-[#0b0f17]/95 to-transparent">
          <span
            className={`px-1.5 py-px rounded text-[8.5px] font-bold uppercase tracking-wider tabular-nums ${
              report.paceScore >= 80
                ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/35"
                : report.paceScore >= 60
                  ? "bg-amber-500/20 text-amber-200 border border-amber-400/35"
                  : "bg-rose-500/25 text-rose-200 border border-rose-400/45"
            }`}
            title={`Editorial Pace Score: ${report.paceScore}/100`}
          >
            Pace {report.paceScore}
          </span>
          {slowCount > 0 && (
            <button
              type="button"
              onClick={() => onSeekToTime(report.slowZones[0].startSec)}
              title={`Jump to first slow stretch (${report.slowZones[0].duration.toFixed(1)}s)`}
              className="px-1.5 py-px rounded bg-rose-500/20 hover:bg-rose-500/35 text-[8.5px] font-medium text-rose-200 transition-colors"
            >
              {slowCount} slow
            </button>
          )}
          {hasTightenable && (
            <button
              type="button"
              onClick={onTightenPace}
              title="Automatically tighten overly long static Motion Scene beat holds by ~28% (Ctrl+Z to undo)"
              className="px-1.5 py-px rounded bg-teal-500/25 hover:bg-teal-500/40 border border-teal-400/40 text-[8.5px] font-semibold text-teal-100 transition-colors"
            >
              Tighten
            </button>
          )}
          <button
            type="button"
            onClick={() => onSeekToTime(report.quietestSec)}
            title={`Jump to quietest 1s window (${report.quietestSec.toFixed(1)}s)`}
            className="px-1 py-px rounded bg-white/5 hover:bg-white/15 text-[8.5px] text-neutral-300"
          >
            Quietest
          </button>
          <button
            type="button"
            onClick={() => onSeekToTime(report.busiestSec)}
            title={`Jump to busiest 1s window (${report.busiestSec.toFixed(1)}s)`}
            className="px-1 py-px rounded bg-white/5 hover:bg-white/15 text-[8.5px] text-neutral-300"
          >
            Busiest
          </button>
          <button
            type="button"
            title="Hide Pace Heatmap"
            onClick={onClose}
            className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-white/10"
          >
            <IoCloseOutline size={12} />
          </button>
        </div>

        {/* Continuous energy bins */}
        {report.bins.map((bin, idx) => {
          const left = bin.startSec * pxPerSec;
          const width = Math.max(2, (bin.endSec - bin.startSec) * pxPerSec);
          const barH = Math.max(3, Math.round(bin.energy * 16));
          const color =
            bin.level === "lively"
              ? "bg-emerald-400/75"
              : bin.level === "steady"
                ? "bg-amber-400/65"
                : "bg-rose-500/55";
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onSeekToTime(bin.startSec)}
              title={`${bin.startSec.toFixed(1)}s · Energy ${Math.round(bin.energy * 100)}% (${bin.level})`}
              style={{ left, width, height: barH }}
              className={`absolute bottom-[2px] rounded-t-[1px] transition-opacity hover:opacity-100 opacity-85 ${color}`}
            />
          );
        })}

        {/* Highlighted Slow-Zone warning overlays */}
        {report.slowZones.map((z, zi) => {
          const left = z.startSec * pxPerSec;
          const width = Math.max(12, z.duration * pxPerSec);
          return (
            <button
              key={`slow-${zi}`}
              type="button"
              onClick={() => onSeekToTime(z.startSec)}
              title={z.suggestion}
              style={{ left, width }}
              className="absolute inset-y-0.5 z-10 rounded border border-rose-400/70 bg-rose-500/20 hover:bg-rose-500/35 flex items-center justify-center overflow-hidden transition-colors"
            >
              {width >= 48 && (
                <span className="text-[8px] font-semibold text-rose-100 truncate px-1">
                  Slow {z.duration.toFixed(1)}s
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }
);

TimelinePaceHeatmapBar.displayName = "TimelinePaceHeatmapBar";
