// components/docker/TimelineContextMenu.tsx
//
// Unified studio right-click context menu for every interactive item on the timeline:
//   - Motion Scene clips (inline on V1 or overlay on Stage lane)
//   - Declustered Beats, Sounds (SFX), Effects (FX), Element bars, Element rows, & Keyframe diamonds
//   - Outliner elements in "Show Elements"
//   - Text, Image/Shape, Adjustment FX, and PiP overlay chips
//   - Timeline ruler & empty track background
//
// Every edit routes through pure Stage/EditStore mutators so every action is a single undo step.

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoAddCircleOutline,
  IoCheckmark,
  IoChevronForward,
  IoColorFilterOutline,
  IoCopyOutline,
  IoCutOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoFlagOutline,
  IoGitBranchOutline,
  IoImageOutline,
  IoLayersOutline,
  IoLinkOutline,
  IoLocateOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoMoveOutline,
  IoMusicalNotesOutline,
  IoPencilOutline,
  IoPlayOutline,
  IoPulseOutline,
  IoScanOutline,
  IoSparklesOutline,
  IoSwapVerticalOutline,
  IoTimeOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import { PopoverAnchor, useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import {
  addBeat,
  beatIndexAt,
  beatRestTime,
  deleteBeat,
  deleteElement,
  duplicateBeat,
  duplicateElement,
  elementInBeat,
  frameElementCamera,
  moveElementOrder,
  renameElement,
  setBeatBackground,
  setBeatCamera,
  setBeatHold,
  setBeatSound,
  setElementProps,
} from "../../utils/stage/stageEditing";
import type {
  StageBeatSound,
  StageBeatTransitionKind,
  StageEasingKind,
  StageElement,
  StageLoopKind,
  StageScene,
} from "../../utils/stage/stageTypes";
import type {
  AdjustmentLayer,
  ImageOverlay,
  PipOverlay,
  TextOverlay,
} from "../../utils/videoEditTypes";
import type { DeclusteredFxItem } from "./TimelineSceneElementsPanel";
import { stageElementDisplayName, stageSceneDisplayName } from "./TimelineSceneElementsPanel";
import type { ClipMoveTarget } from "./ClipContextMenu";

// ---------------------------------------------------------------------------
// Pure scene mutation helpers (exported for unit tests)
// ---------------------------------------------------------------------------

export function clearElementChangesInBeat(scene: StageScene, beatIndex: number, elementId: string): StageScene {
  if (beatIndex < 0 || beatIndex >= scene.beats.length) return scene;
  const targetBeat = scene.beats[beatIndex];
  if (!targetBeat.changes[elementId]) return scene;
  const nextChanges = { ...targetBeat.changes };
  delete nextChanges[elementId];
  return {
    ...scene,
    beats: scene.beats.map((b, i) => (i === beatIndex ? { ...b, changes: nextChanges } : b)),
  };
}

export function setElementDelay(scene: StageScene, elementId: string, delaySec: number): StageScene {
  const clamped = Math.max(0, Math.round(delaySec * 100) / 100);
  return {
    ...scene,
    elements: scene.elements.map((el) =>
      el.id === elementId ? { ...el, delay: clamped > 0 ? clamped : undefined } : el
    ),
  };
}

export function setElementEasing(scene: StageScene, elementId: string, easing: StageEasingKind): StageScene {
  return {
    ...scene,
    elements: scene.elements.map((el) =>
      el.id === elementId ? { ...el, easing: easing === "spring" ? undefined : easing } : el
    ),
  };
}

export function toggleElementQuickLoop(scene: StageScene, elementId: string, kind: StageLoopKind): StageScene {
  return {
    ...scene,
    elements: scene.elements.map((el) => {
      if (el.id !== elementId) return el;
      const existing = el.loops ?? [];
      const has = existing.some((l) => l.kind === kind);
      const next = has
        ? existing.filter((l) => l.kind !== kind)
        : [...existing, { kind, amount: kind === "float" ? 10 : 0.05, period: kind === "float" ? 3 : 1.8 }];
      return { ...el, loops: next.length > 0 ? next : undefined };
    }),
  };
}

export function toggleElementQuickSurfaceFx(
  scene: StageScene,
  elementId: string,
  fx: "sheen" | "shockwave" | "glint" | "lightSpill"
): StageScene {
  return {
    ...scene,
    elements: scene.elements.map((el) => {
      if (el.id !== elementId) return el;
      if (fx === "sheen") {
        return { ...el, sheen: el.sheen?.enabled ? undefined : { enabled: true, speed: 0.35, opacity: 0.24 } };
      }
      if (fx === "shockwave") {
        const nextShock = !el.fx?.shockwave;
        const nextFx = { ...(el.fx ?? {}), shockwave: nextShock };
        if (!nextFx.shockwave && !nextFx.chromatic && !nextFx.lightSpill?.enabled) {
          const { fx: _removed, ...rest } = el;
          return rest;
        }
        return { ...el, fx: nextFx };
      }
      if (fx === "lightSpill") {
        const nextOn = !el.fx?.lightSpill?.enabled;
        const nextFx = {
          ...(el.fx ?? {}),
          lightSpill: nextOn
            ? { enabled: true, color: el.props.color ?? "#38bdf8", radius: 140, intensity: 0.65 }
            : undefined,
        };
        if (!nextFx.shockwave && !nextFx.chromatic && !nextFx.lightSpill?.enabled) {
          const { fx: _removed, ...rest } = el;
          return rest;
        }
        return { ...el, fx: nextFx };
      }
      if (fx === "glint" && el.device) {
        return { ...el, device: { ...el.device, glint: !el.device.glint } };
      }
      return el;
    }),
  };
}

export function setBeatTransitionKind(
  scene: StageScene,
  beatIndex: number,
  kind: StageBeatTransitionKind
): StageScene {
  if (beatIndex <= 0 || beatIndex >= scene.beats.length) return scene;
  return {
    ...scene,
    beats: scene.beats.map((b, i) =>
      i === beatIndex
        ? {
            ...b,
            transition:
              kind === "none"
                ? undefined
                : { kind, duration: b.transition?.duration ?? 0.38, axis: b.transition?.axis ?? "x" },
          }
        : b
    ),
  };
}

export function setBeatBackgroundTransition(
  scene: StageScene,
  beatIndex: number,
  bgTransition: "fade" | "cut"
): StageScene {
  if (beatIndex < 0 || beatIndex >= scene.beats.length) return scene;
  return {
    ...scene,
    beats: scene.beats.map((b, i) => (i === beatIndex ? { ...b, bgTransition } : b)),
  };
}

export function removeDeclusteredFxFromScene(scene: StageScene, fx: DeclusteredFxItem): StageScene {
  const lower = fx.label.toLowerCase();
  // 0. Beat transition or Rack Focus FX
  if (
    lower.includes("seam") ||
    lower.includes("halftone") ||
    lower.includes("bands") ||
    lower.includes("pixel cut") ||
    lower.includes("matte")
  ) {
    return setBeatTransitionKind(scene, fx.beatIndex, "none");
  }
  if (lower.includes("rack focus")) {
    return {
      ...scene,
      beats: scene.beats.map((b, i) => (i === fx.beatIndex ? { ...b, rackFocus: undefined } : b)),
    };
  }
  // 1. Camera FX on a beat
  if (fx.category === "camera") {
    return setBeatCamera(scene, fx.beatIndex, null);
  }
  // 2. Backdrop FX
  if (fx.category === "backdrop") {
    const beat = scene.beats[fx.beatIndex];
    if (beat?.background) {
      return setBeatBackground(scene, fx.beatIndex, undefined);
    }
    if (scene.background.kind !== "none" && scene.background.pattern) {
      return {
        ...scene,
        background: { ...scene.background, pattern: "none" },
      };
    }
    return scene;
  }
  // 3. Element-level surface / motion FX
  if (!fx.elementId) return scene;
  const elId = fx.elementId;

  if (lower.includes("light spill")) {
    return toggleElementQuickSurfaceFx(scene, elId, "lightSpill");
  }
  if (lower.includes("split type")) {
    return {
      ...scene,
      elements: scene.elements.map((el) =>
        el.id === elId && el.textLook ? { ...el, textLook: { ...el.textLook, splitColor: undefined } } : el
      ),
    };
  }

  if (lower.includes("glint")) {
    return {
      ...scene,
      elements: scene.elements.map((el) =>
        el.id === elId && el.device ? { ...el, device: { ...el.device, glint: false } } : el
      ),
    };
  }
  if (lower.includes("sheen")) {
    return {
      ...scene,
      elements: scene.elements.map((el) => (el.id === elId ? { ...el, sheen: undefined } : el)),
    };
  }
  if (lower.includes("shockwave")) {
    return {
      ...scene,
      elements: scene.elements.map((el) => {
        if (el.id !== elId || !el.fx) return el;
        const nextFx = { ...el.fx, shockwave: false };
        if (!nextFx.chromatic) {
          const { fx: _drop, ...rest } = el;
          return rest;
        }
        return { ...el, fx: nextFx };
      }),
    };
  }
  if (lower.includes("chromatic")) {
    return {
      ...scene,
      elements: scene.elements.map((el) => {
        if (el.id !== elId || !el.fx) return el;
        const nextFx = { ...el.fx, chromatic: undefined };
        if (!nextFx.shockwave) {
          const { fx: _drop, ...rest } = el;
          return rest;
        }
        return { ...el, fx: nextFx };
      }),
    };
  }
  if (lower.includes("trim")) {
    return {
      ...scene,
      elements: scene.elements.map((el) => {
        if (el.id !== elId) return el;
        const { trimStart: _s, trimEnd: _e, ...restProps } = el.props;
        return { ...el, props: restProps };
      }),
      beats: scene.beats.map((b) => {
        const ch = b.changes[elId];
        if (!ch) return b;
        const { trimStart: _s, trimEnd: _e, ...restCh } = ch;
        const nextChanges = { ...b.changes };
        if (Object.keys(restCh).length > 0) nextChanges[elId] = restCh;
        else delete nextChanges[elId];
        return { ...b, changes: nextChanges };
      }),
    };
  }
  if (lower.startsWith("word ") || lower.startsWith("letter ") || lower.startsWith("line ")) {
    return {
      ...scene,
      elements: scene.elements.map((el) => (el.id === elId ? { ...el, textReveal: undefined } : el)),
    };
  }
  return scene;
}

// ---------------------------------------------------------------------------
// Context Target Union
// ---------------------------------------------------------------------------

export type TimelineContextTarget =
  | {
      kind: "scene";
      scene: StageScene;
      clipId?: string;
      clipIndex?: number;
      clipCount?: number;
      startSec: number;
    }
  | {
      kind: "beat";
      scene: StageScene;
      beatIndex: number;
      startSec: number;
    }
  | {
      kind: "sound";
      scene: StageScene;
      beatIndex: number;
      sound: Exclude<StageBeatSound, "none">;
      startSec: number;
    }
  | {
      kind: "fx";
      scene: StageScene;
      fx: DeclusteredFxItem;
      startSec: number;
    }
  | {
      kind: "element";
      scene: StageScene;
      element: StageElement;
      startSec: number;
      /** Set when right-clicking a specific beat keyframe diamond on the element's track. */
      keyframeBeatIndex?: number;
    }
  | {
      kind: "text-overlay";
      overlay: TextOverlay;
    }
  | {
      kind: "image-overlay";
      overlay: ImageOverlay;
    }
  | {
      kind: "adjustment";
      layer: AdjustmentLayer;
    }
  | {
      kind: "pip";
      overlay: PipOverlay;
    }
  | {
      kind: "timeline-empty";
      timeSec: number;
    };

export interface TimelineContextMenuProps {
  anchor: PopoverAnchor;
  target: TimelineContextTarget;
  currentOutputTime: number;
  showElements: boolean;
  declusterEnabled: boolean;
  showPaceHeatmap?: boolean;
  hasScenes: boolean;
  hasNextSceneFor?: (sceneId: string) => boolean;
  onClose: () => void;
  onSeekToTime: (outputTime: number) => void;
  onToggleShowElements: () => void;
  onToggleDecluster: () => void;
  onTogglePaceHeatmap?: () => void;
  onMatchCutToNextScene?: (sceneId: string, elementId: string) => void;
  hasMusicBeats?: boolean;
  onSnapSceneToMusic?: (sceneId: string) => void;
  onToggleAudioReactivePulse?: (sceneId: string) => void;
  onUpdateScene: (sceneId: string, edit: (scene: StageScene) => StageScene) => void;
  onSelectScene: (sceneId: string | null) => void;
  onSelectStageElement: (scene: StageScene, elementId: string, seekToSec?: number) => void;
  onReplaceElementWithImage: (scene: StageScene, element: StageElement) => void;
  onDuplicateScene: (sceneId: string) => void;
  onDeleteScene: (sceneId: string) => void;
  onMoveInlineClip?: (clipIndex: number, where: ClipMoveTarget) => void;
  onAddBlankScene: () => void;
  onAddMarkerAt: (timeSec: number) => void;
  onFitTimeline: () => void;
  // Standard overlay actions
  onSelectTextOverlay?: (id: string | null) => void;
  onDuplicateTextOverlay: (id: string) => void;
  onTrimTextOverlay: (id: string, edge: "start" | "end", time: number) => void;
  onDeleteTextOverlay: (id: string) => void;
  onSelectImageOverlay?: (id: string | null) => void;
  onDuplicateImageOverlay: (id: string) => void;
  onTrimImageOverlay: (id: string, edge: "start" | "end", time: number) => void;
  onDeleteImageOverlay: (id: string) => void;
  onSelectAdjustment?: (id: string | null) => void;
  onDuplicateAdjustment: (id: string) => void;
  onTrimAdjustment: (id: string, edge: "start" | "end", time: number) => void;
  onDeleteAdjustment: (id: string) => void;
  onSelectPipOverlay?: (id: string | null) => void;
  onTogglePipMuted: (id: string, nextMuted: boolean) => void;
  onDuplicatePipOverlay: (id: string) => void;
  onTrimPipOverlay: (id: string, edge: "start" | "end", time: number) => void;
  onDeletePipOverlay: (id: string) => void;
}

const SOUND_CHOICES: { value: StageBeatSound; label: string }[] = [
  { value: "none", label: "Mute / None" },
  { value: "boom", label: "Boom" },
  { value: "pop", label: "Pop" },
  { value: "whoosh", label: "Whoosh" },
  { value: "swoosh", label: "Swoosh" },
  { value: "swipe", label: "Swipe" },
  { value: "click", label: "Click" },
  { value: "sparkle", label: "Sparkle" },
];

const BEAT_HOLD_PRESETS = [0.6, 0.8, 1.0, 1.2, 1.5, 2.0, 3.0];
const DELAY_PRESETS = [0, 0.08, 0.15, 0.25, 0.4, 0.6];

const itemClass =
  "w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs text-neutral-200 hover:bg-white/10 disabled:text-neutral-500 disabled:hover:bg-transparent disabled:cursor-default outline-none";

type SubId =
  | "hold"
  | "beatSound"
  | "beatTransition"
  | "sceneSound"
  | "camera"
  | "bgTrans"
  | "moveScene"
  | "delay"
  | "quickFx"
  | "order";

function fmtSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return m > 0 ? `${m}:${r.toFixed(1).padStart(4, "0")}` : `${r.toFixed(2)}s`;
}

const TimelineContextMenu: React.FC<TimelineContextMenuProps> = (props) => {
  const { anchor, target, currentOutputTime, onClose } = props;
  const { ref, position } = useClampedPopoverPosition(anchor);
  const [openSubmenu, setOpenSubmenu] = useState<SubId | null>(null);
  const [submenuTop, setSubmenuTop] = useState(0);
  const [submenuOffset, setSubmenuOffset] = useState(0);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submenuRef = useRef<HTMLDivElement>(null);

  // Inline rename mode for Scene or Element
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");

  useLayoutEffect(() => {
    const flyout = submenuRef.current;
    const menu = ref.current;
    if (!flyout || !menu) return;
    const menuTop = menu.getBoundingClientRect().top;
    const overflow = menuTop + submenuTop + flyout.offsetHeight - (window.innerHeight - 8);
    setSubmenuOffset(Math.max(8 - menuTop, submenuTop - Math.max(0, overflow)) - submenuTop);
  }, [openSubmenu, submenuTop, ref]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose, ref]);

  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };

  const openSub = (id: SubId) => (event: React.MouseEvent<HTMLElement>) => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    const menuTop = ref.current?.getBoundingClientRect().top ?? 0;
    setSubmenuTop(event.currentTarget.getBoundingClientRect().top - menuTop - 4);
    setOpenSubmenu(id);
  };
  const scheduleCloseSub = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpenSubmenu(null), 180);
  };
  const keepSub = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  };

  const flyLeft = position.left + 225 + 190 > window.innerWidth;

  const submenuRow = (id: SubId, icon: React.ReactNode, label: string, value?: string | null) => (
    <button
      type="button"
      onMouseEnter={openSub(id)}
      onMouseLeave={scheduleCloseSub}
      onClick={openSub(id)}
      className={`${itemClass} ${openSubmenu === id ? "bg-white/10" : ""}`}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {value && <span className="text-[10px] text-neutral-400 truncate max-w-[78px]">{value}</span>}
      <IoChevronForward size={11} className="text-neutral-500 shrink-0" />
    </button>
  );

  // Header tag + title for clarity
  const headerInfo = (() => {
    switch (target.kind) {
      case "scene":
        return { tag: "Scene", tone: "text-teal-300 bg-teal-500/20", title: stageSceneDisplayName(target.scene) };
      case "beat":
        return {
          tag: `Beat ${target.beatIndex + 1}`,
          tone: "text-teal-300 bg-teal-500/20",
          title: stageSceneDisplayName(target.scene),
        };
      case "sound":
        return {
          tag: `SFX · B${target.beatIndex + 1}`,
          tone: "text-amber-300 bg-amber-500/20",
          title: target.sound.charAt(0).toUpperCase() + target.sound.slice(1),
        };
      case "fx":
        return {
          tag: `Effect · B${target.fx.beatIndex + 1}`,
          tone: "text-violet-300 bg-violet-500/20",
          title: target.fx.label,
        };
      case "element":
        return {
          tag:
            target.keyframeBeatIndex !== undefined
              ? `Keyframe · B${target.keyframeBeatIndex + 1}`
              : target.element.kind.toUpperCase(),
          tone:
            target.keyframeBeatIndex !== undefined
              ? "text-amber-300 bg-amber-500/20"
              : "text-sky-300 bg-sky-500/20",
          title: stageElementDisplayName(target.element),
        };
      case "text-overlay":
        return { tag: "Text", tone: "text-purple-300 bg-purple-500/20", title: (target.overlay.text || "Text").slice(0, 26) };
      case "image-overlay":
        return { tag: "Image", tone: "text-amber-300 bg-amber-500/20", title: target.overlay.src.split(/[\\/]/).pop()?.slice(0, 26) || "Image" };
      case "adjustment":
        return { tag: "FX Layer", tone: "text-violet-300 bg-violet-500/20", title: target.layer.name || "Adjustment" };
      case "pip":
        return { tag: "Overlay Video", tone: "text-fuchsia-300 bg-fuchsia-500/20", title: target.overlay.sourcePath.split(/[\\/]/).pop()?.slice(0, 26) || "Video" };
      case "timeline-empty":
        return { tag: "Timeline", tone: "text-blue-300 bg-blue-500/20", title: `@ ${fmtSec(target.timeSec)}` };
    }
  })();

  const commitInlineRename = () => {
    const trimmed = renameDraft.trim();
    if (target.kind === "scene") {
      props.onUpdateScene(target.scene.id, (s) => ({ ...s, name: trimmed || undefined }));
    } else if (target.kind === "element") {
      props.onUpdateScene(target.scene.id, (s) => renameElement(s, target.element.id, trimmed));
    }
    setRenaming(false);
    onClose();
  };

  // Helper for trimming standard overlays to current playhead
  const canTrimStart = (start: number, end: number) =>
    currentOutputTime > start + 0.05 && currentOutputTime < end - 0.15;
  const canTrimEnd = (start: number, end: number) =>
    currentOutputTime > start + 0.15 && currentOutputTime < end - 0.05;

  const renderSubmenu = () => {
    if (!openSubmenu) return null;
    const cls = `absolute z-50 w-44 py-1 rounded-lg bg-neutral-900/95 backdrop-blur-md border border-neutral-700/80 shadow-2xl text-xs text-neutral-200`;
    const style: React.CSSProperties = {
      top: submenuTop + submenuOffset,
      ...(flyLeft ? { right: "calc(100% + 4px)" } : { left: "calc(100% + 4px)" }),
    };

    if (openSubmenu === "hold" && target.kind === "beat") {
      const curHold = target.scene.beats[target.beatIndex]?.hold ?? 1.5;
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatHold(s, target.beatIndex, curHold + 0.5))
            )}
          >
            <span className="flex-1">+0.5s longer</span>
            <span className="text-[10px] text-neutral-400 tabular-nums">{(curHold + 0.5).toFixed(1)}s</span>
          </button>
          <button
            type="button"
            disabled={curHold <= 0.4}
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatHold(s, target.beatIndex, Math.max(0.2, curHold - 0.3)))
            )}
          >
            <span className="flex-1">-0.3s shorter</span>
            <span className="text-[10px] text-neutral-400 tabular-nums">{Math.max(0.2, curHold - 0.3).toFixed(1)}s</span>
          </button>
          <div className="my-1 border-t border-white/10" />
          {BEAT_HOLD_PRESETS.map((sec) => (
            <button
              key={sec}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setBeatHold(s, target.beatIndex, sec))
              )}
            >
              <span className="flex-1 tabular-nums">{sec.toFixed(1)}s</span>
              {Math.abs(curHold - sec) < 0.05 && <IoCheckmark size={12} className="text-teal-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "beatSound" && (target.kind === "beat" || target.kind === "sound")) {
      const beat = target.scene.beats[target.beatIndex];
      const curSound = beat?.sound ?? target.scene.beatSound ?? "none";
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          {SOUND_CHOICES.map((ch) => (
            <button
              key={ch.value}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setBeatSound(s, target.beatIndex, ch.value))
              )}
            >
              <span className="flex-1">{ch.label}</span>
              {curSound === ch.value && <IoCheckmark size={12} className="text-amber-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "beatTransition" && target.kind === "beat") {
      const curKind = target.scene.beats[target.beatIndex]?.transition?.kind ?? "none";
      const choices: { value: StageBeatTransitionKind; label: string }[] = [
        { value: "none", label: "None" },
        { value: "seam", label: "Open Seam (Split)" },
        { value: "halftone", label: "Halftone Crossing" },
        { value: "bands", label: "Motion Bands" },
        { value: "coarseCut", label: "Pixel-Grid Cut" },
        { value: "advancingMatte", label: "Advancing Matte" },
      ];
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          {choices.map((ch) => (
            <button
              key={ch.value}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setBeatTransitionKind(s, target.beatIndex, ch.value))
              )}
            >
              <span className="flex-1">{ch.label}</span>
              {curKind === ch.value && <IoCheckmark size={12} className="text-teal-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "sceneSound" && target.kind === "scene") {
      const curSound = target.scene.beatSound ?? "none";
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          {SOUND_CHOICES.map((ch) => (
            <button
              key={ch.value}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => ({
                  ...s,
                  beatSound: ch.value === "none" ? undefined : ch.value,
                }))
              )}
            >
              <span className="flex-1">{ch.label}</span>
              {curSound === ch.value && <IoCheckmark size={12} className="text-amber-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "camera" && target.kind === "beat") {
      const cam = target.scene.beats[target.beatIndex]?.camera;
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          <button
            type="button"
            className={itemClass}
            onClick={act(() => props.onUpdateScene(target.scene.id, (s) => setBeatCamera(s, target.beatIndex, null)))}
          >
            Reset Camera (100%)
          </button>
          {[1.04, 1.08, 1.15, 1.25].map((z) => (
            <button
              key={z}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setBeatCamera(s, target.beatIndex, { zoom: z }))
              )}
            >
              <span className="flex-1">Zoom {Math.round(z * 100)}%</span>
              {cam?.zoom && Math.abs(cam.zoom - z) < 0.01 && <IoCheckmark size={12} className="text-teal-300" />}
            </button>
          ))}
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatCamera(s, target.beatIndex, { tilt: -2 }))
            )}
          >
            Tilt -2°
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatCamera(s, target.beatIndex, { tilt: 2 }))
            )}
          >
            Tilt +2°
          </button>
        </div>
      );
    }

    if (openSubmenu === "bgTrans" && target.kind === "beat") {
      const curTrans = target.scene.beats[target.beatIndex]?.bgTransition ?? "fade";
      const hasOverride = !!target.scene.beats[target.beatIndex]?.background;
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatBackgroundTransition(s, target.beatIndex, "fade"))
            )}
          >
            <span className="flex-1">Smooth Fade</span>
            {curTrans === "fade" && <IoCheckmark size={12} className="text-teal-300" />}
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => setBeatBackgroundTransition(s, target.beatIndex, "cut"))
            )}
          >
            <span className="flex-1">Instant Hard Cut</span>
            {curTrans === "cut" && <IoCheckmark size={12} className="text-teal-300" />}
          </button>
          {hasOverride && (
            <>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={`${itemClass} text-amber-300`}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => setBeatBackground(s, target.beatIndex, undefined))
                )}
              >
                Clear Beat Backdrop
              </button>
            </>
          )}
        </div>
      );
    }

    if (openSubmenu === "moveScene" && target.kind === "scene" && target.clipIndex !== undefined && props.onMoveInlineClip) {
      const idx = target.clipIndex;
      const count = target.clipCount ?? 1;
      const move = props.onMoveInlineClip;
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          <button type="button" disabled={idx <= 0} className={itemClass} onClick={act(() => move(idx, "earlier"))}>
            Move Earlier
          </button>
          <button type="button" disabled={idx >= count - 1} className={itemClass} onClick={act(() => move(idx, "later"))}>
            Move Later
          </button>
          <div className="my-1 border-t border-white/10" />
          <button type="button" disabled={idx <= 0} className={itemClass} onClick={act(() => move(idx, "start"))}>
            Move to Start
          </button>
          <button type="button" disabled={idx >= count - 1} className={itemClass} onClick={act(() => move(idx, "end"))}>
            Move to End
          </button>
        </div>
      );
    }

    if (openSubmenu === "delay" && target.kind === "element") {
      const cur = target.element.delay ?? 0;
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          {DELAY_PRESETS.map((d) => (
            <button
              key={d}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setElementDelay(s, target.element.id, d))
              )}
            >
              <span className="flex-1 tabular-nums">{d === 0 ? "None (0s)" : `+${d.toFixed(2)}s`}</span>
              {Math.abs(cur - d) < 0.01 && <IoCheckmark size={12} className="text-sky-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "quickFx" && target.kind === "element") {
      const el = target.element;
      const hasFloat = el.loops?.some((l) => l.kind === "float") ?? false;
      const hasPulse = el.loops?.some((l) => l.kind === "pulse") ?? false;
      const curEase = el.easing ?? "spring";
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => toggleElementQuickSurfaceFx(s, el.id, "sheen"))
            )}
          >
            <span className="flex-1">Gloss Sheen</span>
            {el.sheen?.enabled && <IoCheckmark size={12} className="text-teal-300" />}
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => toggleElementQuickSurfaceFx(s, el.id, "shockwave"))
            )}
          >
            <span className="flex-1">Impact Shockwave</span>
            {el.fx?.shockwave && <IoCheckmark size={12} className="text-teal-300" />}
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => toggleElementQuickSurfaceFx(s, el.id, "lightSpill"))
            )}
          >
            <span className="flex-1">Light Spill on Contact</span>
            {el.fx?.lightSpill?.enabled && <IoCheckmark size={12} className="text-sky-300" />}
          </button>
          {el.device && (
            <button
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => toggleElementQuickSurfaceFx(s, el.id, "glint"))
              )}
            >
              <span className="flex-1">3D Glass Glint</span>
              {el.device.glint && <IoCheckmark size={12} className="text-teal-300" />}
            </button>
          )}
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => toggleElementQuickLoop(s, el.id, "float"))
            )}
          >
            <span className="flex-1">Float Loop</span>
            {hasFloat && <IoCheckmark size={12} className="text-violet-300" />}
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={act(() =>
              props.onUpdateScene(target.scene.id, (s) => toggleElementQuickLoop(s, el.id, "pulse"))
            )}
          >
            <span className="flex-1">Pulse Loop</span>
            {hasPulse && <IoCheckmark size={12} className="text-violet-300" />}
          </button>
          <div className="my-1 border-t border-white/10" />
          {(
            [
              ["spring", "Ease: Spring"],
              ["expoOut", "Ease: Expo Out"],
              ["backOut", "Ease: Back Out"],
              ["quintInOut", "Ease: Quint In-Out"],
            ] as const
          ).map(([ease, lbl]) => (
            <button
              key={ease}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => setElementEasing(s, el.id, ease))
              )}
            >
              <span className="flex-1">{lbl}</span>
              {curEase === ease && <IoCheckmark size={12} className="text-teal-300" />}
            </button>
          ))}
        </div>
      );
    }

    if (openSubmenu === "order" && target.kind === "element") {
      return (
        <div ref={submenuRef} className={cls} style={style} onMouseEnter={keepSub} onMouseLeave={scheduleCloseSub}>
          {(
            [
              ["front", "Bring to Front"],
              ["forward", "Bring Forward"],
              ["backward", "Send Backward"],
              ["back", "Send to Back"],
            ] as const
          ).map(([dir, lbl]) => (
            <button
              key={dir}
              type="button"
              className={itemClass}
              onClick={act(() =>
                props.onUpdateScene(target.scene.id, (s) => moveElementOrder(s, target.element.id, dir))
              )}
            >
              {lbl}
            </button>
          ))}
        </div>
      );
    }

    return null;
  };

  return createPortal(
    <div
      ref={ref}
      role="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "fixed",
        left: position.left,
        top: position.top,
        zIndex: 9999,
      }}
      className="w-56 py-1 rounded-lg bg-neutral-900/95 backdrop-blur-md border border-neutral-700/80 shadow-2xl text-xs text-neutral-200 select-none"
    >
      {/* Context Header */}
      <div className="px-3 py-1.5 border-b border-white/10 flex items-center gap-1.5 min-w-0">
        <span className={`shrink-0 px-1.5 py-px rounded text-[9px] font-bold uppercase tracking-wider ${headerInfo.tone}`}>
          {headerInfo.tag}
        </span>
        <span className="text-[11px] font-semibold text-white/95 truncate">{headerInfo.title}</span>
      </div>

      {/* Inline Rename Box (when triggered) */}
      {renaming && (target.kind === "scene" || target.kind === "element") ? (
        <div className="p-2 space-y-1.5">
          <input
            autoFocus
            type="text"
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitInlineRename();
              if (e.key === "Escape") onClose();
            }}
            className="w-full h-7 px-2 rounded bg-black/50 border border-teal-400/70 text-xs text-white focus:outline-none"
          />
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={onClose}
              className="px-2 py-0.5 rounded text-[10.5px] text-neutral-400 hover:text-white hover:bg-white/10"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={commitInlineRename}
              className="px-2.5 py-0.5 rounded text-[10.5px] font-medium bg-teal-600 text-white hover:bg-teal-500"
            >
              Save
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* ---------------- SCENE MENU ---------------- */}
          {target.kind === "scene" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectScene(target.scene.id);
                  const restLocal = beatRestTime(target.scene, 0) - target.scene.startTime;
                  props.onSeekToTime(target.startSec + restLocal);
                })}
              >
                <IoPlayOutline size={13} className="text-teal-300 shrink-0" />
                Edit &amp; Jump to Scene
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectScene(target.scene.id);
                  props.onToggleShowElements();
                })}
              >
                <IoLayersOutline size={13} className="text-teal-300 shrink-0" />
                <span className="flex-1">Show Elements</span>
                {props.showElements && <IoCheckmark size={13} className="text-teal-300" />}
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectScene(target.scene.id);
                  props.onToggleDecluster();
                })}
              >
                <IoGitBranchOutline size={13} className="text-amber-300 shrink-0" />
                <span className="flex-1">Decluster on Timeline</span>
                {props.declusterEnabled && <IoCheckmark size={13} className="text-teal-300" />}
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={() => {
                  setRenameDraft(stageSceneDisplayName(target.scene));
                  setRenaming(true);
                }}
              >
                <IoPencilOutline size={13} className="text-neutral-400 shrink-0" />
                Rename Scene…
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  const lastIdx = Math.max(0, target.scene.beats.length - 1);
                  props.onUpdateScene(target.scene.id, (s) => addBeat(s, lastIdx).scene);
                })}
              >
                <IoAddCircleOutline size={13} className="text-teal-300 shrink-0" />
                Add Beat to Scene
              </button>
              {submenuRow(
                "sceneSound",
                <IoMusicalNotesOutline size={13} className="text-amber-300 shrink-0" />,
                "Default Beat Sound",
                target.scene.beatSound && target.scene.beatSound !== "none" ? target.scene.beatSound : "None"
              )}
              {props.hasMusicBeats && props.onSnapSceneToMusic && (
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() => props.onSnapSceneToMusic?.(target.scene.id))}
                >
                  <IoMusicalNotesOutline size={13} className="text-amber-300 shrink-0" />
                  Snap Beats to Music
                </button>
              )}
              {props.hasMusicBeats && props.onToggleAudioReactivePulse && (
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() => props.onToggleAudioReactivePulse?.(target.scene.id))}
                >
                  <IoPulseOutline size={13} className="text-fuchsia-300 shrink-0" />
                  {(target.scene.channels ?? []).some((c) => c.id === "audio-beat")
                    ? "Disable Audio-Reactive Pulse"
                    : "Enable Audio-Reactive Pulse"}
                </button>
              )}
              {target.clipIndex !== undefined && (target.clipCount ?? 0) > 1 &&
                submenuRow(
                  "moveScene",
                  <IoMoveOutline size={13} className="text-neutral-400 shrink-0" />,
                  "Move Scene"
                )}
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onDuplicateScene(target.scene.id))}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate Scene
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() => props.onDeleteScene(target.scene.id))}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete Scene
              </button>
            </>
          )}

          {/* ---------------- BEAT MENU ---------------- */}
          {target.kind === "beat" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectScene(target.scene.id);
                  const restLocal = beatRestTime(target.scene, target.beatIndex) - target.scene.startTime;
                  props.onSeekToTime(target.startSec + restLocal);
                })}
              >
                <IoPlayOutline size={13} className="text-teal-300 shrink-0" />
                Jump to Beat {target.beatIndex + 1}
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => addBeat(s, target.beatIndex).scene)
                )}
              >
                <IoAddCircleOutline size={13} className="text-teal-300 shrink-0" />
                Insert Beat After
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => duplicateBeat(s, target.beatIndex).scene)
                )}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate Beat
              </button>
              <div className="my-1 border-t border-white/10" />
              {submenuRow(
                "hold",
                <IoTimeOutline size={13} className="text-sky-300 shrink-0" />,
                "Hold Duration",
                `${(target.scene.beats[target.beatIndex]?.hold ?? 1).toFixed(1)}s`
              )}
              {submenuRow(
                "beatSound",
                <IoVolumeHighOutline size={13} className="text-amber-300 shrink-0" />,
                "Beat Sound (SFX)",
                target.scene.beats[target.beatIndex]?.sound ?? target.scene.beatSound ?? "None"
              )}
              {submenuRow(
                "camera",
                <IoScanOutline size={13} className="text-emerald-300 shrink-0" />,
                "Beat Camera",
                target.scene.beats[target.beatIndex]?.camera?.zoom
                  ? `${Math.round((target.scene.beats[target.beatIndex].camera!.zoom ?? 1) * 100)}%`
                  : "100%"
              )}
              {target.beatIndex > 0 &&
                submenuRow(
                  "beatTransition",
                  <IoSparklesOutline size={13} className="text-fuchsia-300 shrink-0" />,
                  "Beat Transition",
                  target.scene.beats[target.beatIndex]?.transition?.kind ?? "None"
                )}
              {submenuRow(
                "bgTrans",
                <IoColorFilterOutline size={13} className="text-violet-300 shrink-0" />,
                "Backdrop Transition",
                target.scene.beats[target.beatIndex]?.bgTransition === "cut" ? "Cut" : "Fade"
              )}
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                disabled={target.scene.beats.length <= 1}
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => deleteBeat(s, target.beatIndex))
                )}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete Beat {target.beatIndex + 1}
              </button>
            </>
          )}

          {/* ---------------- SOUND / SFX MENU ---------------- */}
          {target.kind === "sound" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectScene(target.scene.id);
                  const restLocal = beatRestTime(target.scene, target.beatIndex) - target.scene.startTime;
                  props.onSeekToTime(target.startSec + restLocal);
                })}
              >
                <IoPlayOutline size={13} className="text-amber-300 shrink-0" />
                Jump to Sound Cue
              </button>
              {submenuRow(
                "beatSound",
                <IoMusicalNotesOutline size={13} className="text-amber-300 shrink-0" />,
                "Change Sound Cue",
                target.sound
              )}
              <button
                type="button"
                className={itemClass}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => ({ ...s, beatSound: target.sound }))
                )}
              >
                <IoSparklesOutline size={13} className="text-teal-300 shrink-0" />
                Set as Scene Default Sound
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={`${itemClass} text-amber-300`}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => setBeatSound(s, target.beatIndex, "none"))
                )}
              >
                <IoVolumeMuteOutline size={13} className="shrink-0" />
                Mute Sound on Beat {target.beatIndex + 1}
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => ({
                    ...s,
                    beatSound: undefined,
                    beats: s.beats.map((b) => ({ ...b, sound: "none" })),
                  }))
                )}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Silence All Beats in Scene
              </button>
            </>
          )}

          {/* ---------------- EFFECT / FX MENU ---------------- */}
          {target.kind === "fx" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  const restLocal = beatRestTime(target.scene, target.fx.beatIndex) - target.scene.startTime;
                  const seekAt = target.startSec + restLocal;
                  if (target.fx.elementId) {
                    props.onSelectStageElement(target.scene, target.fx.elementId, seekAt);
                  } else {
                    props.onSelectScene(target.scene.id);
                    props.onSeekToTime(seekAt);
                  }
                })}
              >
                <IoSparklesOutline size={13} className="text-violet-300 shrink-0" />
                Select &amp; Inspect Effect
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  const restLocal = beatRestTime(target.scene, target.fx.beatIndex) - target.scene.startTime;
                  props.onSeekToTime(target.startSec + restLocal);
                })}
              >
                <IoPlayOutline size={13} className="text-teal-300 shrink-0" />
                Jump to Beat {target.fx.beatIndex + 1}
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() =>
                  props.onUpdateScene(target.scene.id, (s) => removeDeclusteredFxFromScene(s, target.fx))
                )}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Remove {target.fx.label}
              </button>
            </>
          )}

          {/* ---------------- ELEMENT / KEYFRAME MENU ---------------- */}
          {target.kind === "element" && (() => {
            const el = target.element;
            const localNow = Math.max(0, currentOutputTime - target.startSec);
            const activeBeat = target.keyframeBeatIndex ?? beatIndexAt(target.scene, localNow);
            const curVisible = el.props.visible !== false;
            const hasBeatChanges =
              target.keyframeBeatIndex !== undefined &&
              !!target.scene.beats[target.keyframeBeatIndex]?.changes[el.id];

            return (
              <>
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() => {
                    const seekAt =
                      target.keyframeBeatIndex !== undefined
                        ? target.startSec + (beatRestTime(target.scene, target.keyframeBeatIndex) - target.scene.startTime)
                        : undefined;
                    props.onSelectStageElement(target.scene, el.id, seekAt);
                  })}
                >
                  <IoLocateOutline size={13} className="text-teal-300 shrink-0" />
                  Select &amp; Edit in Inspector
                </button>
                {target.keyframeBeatIndex !== undefined && (
                  <>
                    <button
                      type="button"
                      className={itemClass}
                      onClick={act(() => {
                        const restLocal =
                          beatRestTime(target.scene, target.keyframeBeatIndex!) - target.scene.startTime;
                        props.onSelectStageElement(target.scene, el.id, target.startSec + restLocal);
                      })}
                    >
                      <IoPlayOutline size={13} className="text-amber-300 shrink-0" />
                      Jump to Beat {target.keyframeBeatIndex + 1}
                    </button>
                    {hasBeatChanges && (
                      <button
                        type="button"
                        className={`${itemClass} text-amber-300`}
                        onClick={act(() =>
                          props.onUpdateScene(target.scene.id, (s) =>
                            clearElementChangesInBeat(s, target.keyframeBeatIndex!, el.id)
                          )
                        )}
                      >
                        <IoTrashOutline size={13} className="shrink-0" />
                        Clear Beat {target.keyframeBeatIndex + 1} Keyframe
                      </button>
                    )}
                    <div className="my-1 border-t border-white/10" />
                  </>
                )}
                <button
                  type="button"
                  className={itemClass}
                  onClick={() => {
                    setRenameDraft(stageElementDisplayName(el));
                    setRenaming(true);
                  }}
                >
                  <IoPencilOutline size={13} className="text-neutral-400 shrink-0" />
                  Rename Element…
                </button>
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() =>
                    props.onUpdateScene(target.scene.id, (s) =>
                      setElementProps(s, activeBeat, el.id, { visible: !curVisible })
                    )
                  )}
                >
                  {curVisible ? (
                    <IoEyeOffOutline size={13} className="text-neutral-300 shrink-0" />
                  ) : (
                    <IoEyeOutline size={13} className="text-teal-300 shrink-0" />
                  )}
                  {curVisible ? `Hide in Beat ${activeBeat + 1}` : `Show in Beat ${activeBeat + 1}`}
                </button>
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() =>
                    props.onUpdateScene(target.scene.id, (s) => ({
                      ...s,
                      elements: s.elements.map((item) =>
                        item.id === el.id ? { ...item, locked: !item.locked } : item
                      ),
                    }))
                  )}
                >
                  {el.locked ? (
                    <IoLockOpenOutline size={13} className="text-amber-300 shrink-0" />
                  ) : (
                    <IoLockClosedOutline size={13} className="text-neutral-400 shrink-0" />
                  )}
                  {el.locked ? "Unlock Element" : "Lock Element"}
                </button>
                {el.kind !== "stack" && el.kind !== "connector" && (
                  <button
                    type="button"
                    className={itemClass}
                    onClick={act(() => props.onReplaceElementWithImage(target.scene, el))}
                  >
                    <IoImageOutline size={13} className="text-amber-300 shrink-0" />
                    Replace with Image…
                  </button>
                )}
                <div className="my-1 border-t border-white/10" />
                {submenuRow(
                  "delay",
                  <IoTimeOutline size={13} className="text-sky-300 shrink-0" />,
                  "Entrance Delay",
                  el.delay && el.delay > 0 ? `+${el.delay.toFixed(2)}s` : "0s"
                )}
                {submenuRow(
                  "quickFx",
                  <IoSparklesOutline size={13} className="text-violet-300 shrink-0" />,
                  "Quick FX & Motion"
                )}
                {submenuRow(
                  "order",
                  <IoSwapVerticalOutline size={13} className="text-neutral-400 shrink-0" />,
                  "Layer Order"
                )}
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() =>
                    props.onUpdateScene(target.scene.id, (s) => {
                      const rect = elementInBeat(s, activeBeat, el.id) ?? el.props;
                      return setBeatCamera(s, activeBeat, frameElementCamera(s, rect));
                    })
                  )}
                >
                  <IoScanOutline size={13} className="text-emerald-300 shrink-0" />
                  Frame Camera Here
                </button>
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() =>
                    props.onUpdateScene(target.scene.id, (s) => ({
                      ...s,
                      beats: s.beats.map((b, i) =>
                        i === activeBeat
                          ? {
                              ...b,
                              rackFocus:
                                b.rackFocus?.targetId === el.id ? undefined : { targetId: el.id, blur: 10 },
                            }
                          : b
                      ),
                    }))
                  )}
                >
                  <IoColorFilterOutline size={13} className="text-violet-300 shrink-0" />
                  {target.scene.beats[activeBeat]?.rackFocus?.targetId === el.id
                    ? "Clear Rack Focus"
                    : "Rack Focus This Element"}
                </button>
                {el.kind !== "stack" &&
                  props.onMatchCutToNextScene &&
                  props.hasNextSceneFor?.(target.scene.id) && (
                    <button
                      type="button"
                      className={itemClass}
                      onClick={act(() => props.onMatchCutToNextScene?.(target.scene.id, el.id))}
                    >
                      <IoLinkOutline size={13} className="text-sky-300 shrink-0" />
                      {el.matchCutId ? "Re-Sync Match-Cut to Next Scene" : "Match-Cut into Next Scene"}
                    </button>
                  )}
                <div className="my-1 border-t border-white/10" />
                {el.kind !== "stack" && (
                  <button
                    type="button"
                    className={itemClass}
                    onClick={act(() => {
                      let createdId = "";
                      props.onUpdateScene(target.scene.id, (s) => {
                        const res = duplicateElement(s, el.id);
                        createdId = res.id;
                        return res.scene;
                      });
                      if (createdId) {
                        window.setTimeout(() => props.onSelectStageElement(target.scene, createdId), 0);
                      }
                    })}
                  >
                    <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                    Duplicate Element
                  </button>
                )}
                <button
                  type="button"
                  className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                  onClick={act(() =>
                    props.onUpdateScene(target.scene.id, (s) => deleteElement(s, el.id))
                  )}
                >
                  <IoTrashOutline size={13} className="shrink-0" />
                  Delete Element
                </button>
              </>
            );
          })()}

          {/* ---------------- TEXT OVERLAY MENU ---------------- */}
          {target.kind === "text-overlay" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectTextOverlay?.(target.overlay.id);
                  props.onSeekToTime((target.overlay.startTime + target.overlay.endTime) / 2);
                })}
              >
                <IoPlayOutline size={13} className="text-purple-300 shrink-0" />
                Jump &amp; Edit Text
              </button>
              <button
                type="button"
                disabled={!canTrimStart(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimTextOverlay(target.overlay.id, "start", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim Start to Playhead
              </button>
              <button
                type="button"
                disabled={!canTrimEnd(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimTextOverlay(target.overlay.id, "end", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim End to Playhead
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onDuplicateTextOverlay(target.overlay.id))}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate Text
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() => props.onDeleteTextOverlay(target.overlay.id))}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete Text
              </button>
            </>
          )}

          {/* ---------------- IMAGE / SHAPE OVERLAY MENU ---------------- */}
          {target.kind === "image-overlay" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectImageOverlay?.(target.overlay.id);
                  props.onSeekToTime((target.overlay.startTime + target.overlay.endTime) / 2);
                })}
              >
                <IoPlayOutline size={13} className="text-amber-300 shrink-0" />
                Jump &amp; Edit Image
              </button>
              <button
                type="button"
                disabled={!canTrimStart(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimImageOverlay(target.overlay.id, "start", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim Start to Playhead
              </button>
              <button
                type="button"
                disabled={!canTrimEnd(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimImageOverlay(target.overlay.id, "end", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim End to Playhead
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onDuplicateImageOverlay(target.overlay.id))}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate Image
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() => props.onDeleteImageOverlay(target.overlay.id))}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete Image
              </button>
            </>
          )}

          {/* ---------------- ADJUSTMENT LAYER MENU ---------------- */}
          {target.kind === "adjustment" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectAdjustment?.(target.layer.id);
                  props.onSeekToTime((target.layer.startTime + target.layer.endTime) / 2);
                })}
              >
                <IoColorFilterOutline size={13} className="text-violet-300 shrink-0" />
                Jump &amp; Edit FX Layer
              </button>
              <button
                type="button"
                disabled={!canTrimStart(target.layer.startTime, target.layer.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimAdjustment(target.layer.id, "start", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim Start to Playhead
              </button>
              <button
                type="button"
                disabled={!canTrimEnd(target.layer.startTime, target.layer.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimAdjustment(target.layer.id, "end", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim End to Playhead
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onDuplicateAdjustment(target.layer.id))}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate FX Layer
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() => props.onDeleteAdjustment(target.layer.id))}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete FX Layer
              </button>
            </>
          )}

          {/* ---------------- PIP / OVERLAY VIDEO MENU ---------------- */}
          {target.kind === "pip" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => {
                  props.onSelectPipOverlay?.(target.overlay.id);
                  props.onSeekToTime((target.overlay.startTime + target.overlay.endTime) / 2);
                })}
              >
                <IoPlayOutline size={13} className="text-fuchsia-300 shrink-0" />
                Jump &amp; Inspect Video
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onTogglePipMuted(target.overlay.id, !target.overlay.muted))}
              >
                {target.overlay.muted ? (
                  <IoVolumeHighOutline size={13} className="text-teal-300 shrink-0" />
                ) : (
                  <IoVolumeMuteOutline size={13} className="text-amber-300 shrink-0" />
                )}
                {target.overlay.muted ? "Unmute Video Audio" : "Mute Video Audio"}
              </button>
              <button
                type="button"
                disabled={!canTrimStart(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimPipOverlay(target.overlay.id, "start", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim Start to Playhead
              </button>
              <button
                type="button"
                disabled={!canTrimEnd(target.overlay.startTime, target.overlay.endTime)}
                className={itemClass}
                onClick={act(() => props.onTrimPipOverlay(target.overlay.id, "end", currentOutputTime))}
              >
                <IoCutOutline size={13} className="text-neutral-300 shrink-0" />
                Trim End to Playhead
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onDuplicatePipOverlay(target.overlay.id))}
              >
                <IoCopyOutline size={13} className="text-neutral-300 shrink-0" />
                Duplicate Overlay Video
              </button>
              <button
                type="button"
                className={`${itemClass} text-red-400 hover:bg-red-500/15`}
                onClick={act(() => props.onDeletePipOverlay(target.overlay.id))}
              >
                <IoTrashOutline size={13} className="shrink-0" />
                Delete Overlay Video
              </button>
            </>
          )}

          {/* ---------------- EMPTY TIMELINE / RULER MENU ---------------- */}
          {target.kind === "timeline-empty" && (
            <>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onSeekToTime(target.timeSec))}
              >
                <IoPlayOutline size={13} className="text-blue-300 shrink-0" />
                Seek Playhead Here ({fmtSec(target.timeSec)})
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onAddMarkerAt(target.timeSec))}
              >
                <IoFlagOutline size={13} className="text-amber-300 shrink-0" />
                Add Marker Here
              </button>
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onToggleShowElements())}
              >
                <IoLayersOutline size={13} className="text-teal-300 shrink-0" />
                <span className="flex-1">Show Elements</span>
                {props.showElements && <IoCheckmark size={13} className="text-teal-300" />}
              </button>
              {props.hasScenes && (
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() => props.onToggleDecluster())}
                >
                  <IoGitBranchOutline size={13} className="text-amber-300 shrink-0" />
                  <span className="flex-1">Decluster Timeline</span>
                  {props.declusterEnabled && <IoCheckmark size={13} className="text-teal-300" />}
                </button>
              )}
              {props.onTogglePaceHeatmap && (
                <button
                  type="button"
                  className={itemClass}
                  onClick={act(() => props.onTogglePaceHeatmap?.())}
                >
                  <IoPulseOutline size={13} className="text-emerald-300 shrink-0" />
                  <span className="flex-1">Pace Heatmap</span>
                  {props.showPaceHeatmap && <IoCheckmark size={13} className="text-emerald-300" />}
                </button>
              )}
              <div className="my-1 border-t border-white/10" />
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onAddBlankScene())}
              >
                <IoAddCircleOutline size={13} className="text-teal-300 shrink-0" />
                Add Motion Scene
              </button>
              <button
                type="button"
                className={itemClass}
                onClick={act(() => props.onFitTimeline())}
              >
                <IoScanOutline size={13} className="text-neutral-300 shrink-0" />
                Fit Timeline to View
              </button>
            </>
          )}
        </>
      )}

      {renderSubmenu()}
    </div>,
    document.body
  );
};

export default TimelineContextMenu;
