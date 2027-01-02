// src/editor/studio/StudioRightInspector.tsx
//
// Phase A — Pro 3-Pane Studio Right Contextual Inspector Rail.
// Automatically tracks `useEditor().selection` and renders precision controls
// for whatever is selected (Clip, Text, Image/Element, Blur, PiP/Video Layer,
// Audio Track, Adjustment Layer, Stage Scene, or Project Overview).
//
// Also includes the `AI` right-rail tab previewing the live EditorCommandBus
// audit trail and Project Snapshot JSON that Phase B's AI Director & MCP Server drive.

import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  IoAddOutline,
  IoArrowBack,
  IoArrowDown,
  IoArrowForward,
  IoArrowUp,
  IoBookmarkOutline,
  IoCaretDown,
  IoCaretUp,
  IoCheckmarkOutline,
  IoChevronBack,
  IoChevronForward,
  IoClose,
  IoCopyOutline,
  IoCropOutline,
  IoDownloadOutline,
  IoLocateOutline,
  IoOptionsOutline,
  IoPlayOutline,
  IoRefreshOutline,
  IoResizeOutline,
  IoSparklesOutline,
  IoStopOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import { MdFlip, MdFormatAlignCenter, MdFormatAlignLeft, MdFormatAlignRight } from "react-icons/md";
import { useEditor } from "../EditorContext";
import { describeSelection } from "../editorSelection";
import { AiDirectorPanel } from "./AiDirectorPanel";
import { FusionNodeEditorPanel } from "./FusionNodeEditorPanel";
import { ProColorPanel } from "./ProColorPanel";
import { FairlightAudioPanel } from "./FairlightAudioPanel";
import { DeliverExportPanel } from "./DeliverExportPanel";
import { KeyframeInspectorSection } from "./KeyframeInspectorSection";
import { ClipKeyframeInspector } from "./ClipKeyframeInspector";
import { MotionTrackInspectorSection } from "./MotionTrackInspectorSection";
import {
  COLOR_FILTER_PRESETS,
  KEN_BURNS_PRESETS,
  TRANSITION_PRESETS,
} from "../../utils/videoColorFilters";
import { GRADE_LOOKS } from "../../utils/gradeLooks";
import { CLIP_FX, DEFAULT_CLIP_FX_INTENSITY } from "../../utils/clipFx";
import { TITLE_STYLES, lookPatch } from "../../utils/titleStyles";
import { TITLE_FONTS } from "../../utils/titleFonts";
import { ANIMATIONS, TEXT_REVEALS } from "../../components/video/OverlayDockedPanels";
import type { OverlayAnimation } from "../../utils/videoEditTypes";
import { clipOutputDuration } from "../../utils/clipTiming";
import { CUT_SOUND_CHOICES, DEFAULT_CUT_SOUNDS, autoCutSound } from "../../utils/cutSounds";
import { aspectLabel } from "../../utils/canvasFormats";
import {
  STAGE_ASPECT_PRESETS,
  addBeat,
  beatIndexAt,
  beatRestTime,
  beatStarts,
  duplicateBeat,
  elementInBeat,
  refitSceneToWidth,
  reorderBeat,
  sceneDuration,
  setElementProps,
  stageWidthFor,
} from "../../utils/stage/stageEditing";
import { captureStageThumbnail, saveUserSceneTemplate } from "../../utils/stage/stageUserTemplates";
import { stageColorToHex } from "../../utils/stage/stageColor";
import { getStageSwatches } from "../../components/video/StagePanelParts";
import ColorInput from "../../components/common/ColorInput";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getPlayheadOutputTime, subscribePlayheadOutput } from "../../utils/playheadStore";
import { hexToRgb, removeOverlayImageBackground } from "../../utils/imageBackgroundCutout";
import { removeImageBackground } from "../../utils/backgroundRemoval";

type ClipInspectorTab = "basic" | "color" | "fx" | "audio";

const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display?: string;
  /** Multiplier converting stored value -> user-facing display unit (e.g. 1080 for px, 100 for %). */
  displayScale?: number;
  /** Unit suffix shown inside the editable value chip (e.g. "px", "%", "°"). Enables click-to-edit + ▲/▼ carets. */
  unit?: string;
  /** Step size in display units when clicking ▲/▼ carets (Shift = 10×). Defaults to step * displayScale. */
  displayStep?: number;
  onChange: (next: number) => void;
}> = ({ label, value, min, max, step, display, displayScale = 1, unit, displayStep, onChange }) => {
  const editable = unit !== undefined || displayScale !== 1;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const shownNum = Math.round(value * displayScale * 100) / 100;
  const stepDisplay = displayStep ?? Math.max(0.01, Math.round(step * displayScale * 100) / 100);
  const clampRaw = (v: number) => Math.max(min, Math.min(max, v));

  const commitDraft = (rawText: string) => {
    const parsed = parseFloat(rawText.replace(/[^0-9.+-]/g, ""));
    if (Number.isFinite(parsed)) {
      onChange(clampRaw(parsed / displayScale));
    }
    setEditing(false);
  };

  const nudge = (dir: 1 | -1, shift = false) => {
    const delta = (dir * stepDisplay * (shift ? 10 : 1)) / displayScale;
    onChange(clampRaw(value + delta));
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className="text-neutral-400">{label}</span>
        {editable ? (
          <div
            className={`inline-flex items-center rounded-md border bg-black/40 transition-colors overflow-hidden ${
              editing
                ? "border-blue-400/80 ring-1 ring-blue-400/35"
                : "border-white/12 hover:border-white/25"
            }`}
          >
            {editing ? (
              <input
                type="text"
                inputMode="decimal"
                autoFocus
                value={draft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => commitDraft(draft)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitDraft(draft);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setEditing(false);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    nudge(1, e.shiftKey);
                    setDraft(String(Math.round((clampRaw(value + (stepDisplay * (e.shiftKey ? 10 : 1)) / displayScale)) * displayScale)));
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    nudge(-1, e.shiftKey);
                    setDraft(String(Math.round((clampRaw(value - (stepDisplay * (e.shiftKey ? 10 : 1)) / displayScale)) * displayScale)));
                  }
                }}
                className="w-12 px-1.5 py-0.5 bg-transparent font-mono text-[10.5px] text-white text-right outline-none tabular-nums"
              />
            ) : (
              <button
                type="button"
                title={`Click to type exact ${label.toLowerCase()}`}
                onClick={() => {
                  setDraft(String(Math.round(shownNum * 10) / 10));
                  setEditing(true);
                }}
                className="px-1.5 py-0.5 font-mono text-[10.5px] text-neutral-100 hover:text-white tabular-nums cursor-text"
              >
                {display ?? `${Math.round(shownNum)}${unit ?? ""}`}
              </button>
            )}
            <div className="flex flex-col border-l border-white/10">
              <button
                type="button"
                tabIndex={-1}
                title={`Increase ${label.toLowerCase()} (Shift for 10×)`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => nudge(1, e.shiftKey)}
                className="px-1 h-[10px] flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/12 transition-colors"
              >
                <IoCaretUp size={8} />
              </button>
              <button
                type="button"
                tabIndex={-1}
                title={`Decrease ${label.toLowerCase()} (Shift for 10×)`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => nudge(-1, e.shiftKey)}
                className="px-1 h-[10px] flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/12 border-t border-white/10 transition-colors"
              >
                <IoCaretDown size={8} />
              </button>
            </div>
          </div>
        ) : (
          <span className="font-mono text-neutral-200 tabular-nums">
            {display ?? value.toFixed(2)}
          </span>
        )}
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full h-1.5 accent-blue-500 bg-white/10 rounded-lg cursor-pointer"
      />
    </div>
  );
};

// Precision Position & Nudge control for Text, Image, and Blur overlays:
// 1px / 5px / 10px / 25px D-pad nudging, click-to-edit X/Y pixel fields with ▲/▼ carets,
// and 1-click Edge/Center alignment snaps.
const NUDGE_STEPS = [1, 5, 10, 25] as const;

const NudgeCoordField: React.FC<{
  axis: "X" | "Y";
  valuePx: number;
  stepPx: number;
  onChangePx: (nextPx: number) => void;
}> = ({ axis, valuePx, stepPx, onChangePx }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const rounded = Math.round(valuePx);

  const commit = (raw: string) => {
    const parsed = parseFloat(raw.replace(/[^0-9.+-]/g, ""));
    if (Number.isFinite(parsed)) onChangePx(parsed);
    setEditing(false);
  };

  return (
    <div
      className={`flex items-center rounded-md border bg-black/40 overflow-hidden transition-colors ${
        editing ? "border-blue-400/80 ring-1 ring-blue-400/35" : "border-white/12 hover:border-white/25"
      }`}
    >
      <span className="pl-1.5 pr-1 text-[9.5px] font-semibold text-neutral-500 select-none">
        {axis}
      </span>
      {editing ? (
        <input
          type="text"
          inputMode="numeric"
          autoFocus
          value={draft}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit(draft)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              commit(draft);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              const next = rounded + stepPx * (e.shiftKey ? 5 : 1);
              onChangePx(next);
              setDraft(String(next));
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              const next = rounded - stepPx * (e.shiftKey ? 5 : 1);
              onChangePx(next);
              setDraft(String(next));
            }
          }}
          className="flex-1 min-w-0 w-10 py-0.5 pr-1 bg-transparent font-mono text-[10.5px] text-white text-right outline-none tabular-nums"
        />
      ) : (
        <button
          type="button"
          title={`Click to type ${axis} position (px)`}
          onClick={() => {
            setDraft(String(rounded));
            setEditing(true);
          }}
          className="flex-1 min-w-0 py-0.5 pr-1 font-mono text-[10.5px] text-neutral-100 hover:text-white text-right tabular-nums cursor-text"
        >
          {rounded}px
        </button>
      )}
      <div className="flex flex-col border-l border-white/10">
        <button
          type="button"
          tabIndex={-1}
          title={`${axis} +${stepPx}px (Shift = 5×)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => onChangePx(valuePx + stepPx * (e.shiftKey ? 5 : 1))}
          className="px-1 h-[10px] flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/12"
        >
          <IoCaretUp size={8} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          title={`${axis} -${stepPx}px (Shift = 5×)`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => onChangePx(valuePx - stepPx * (e.shiftKey ? 5 : 1))}
          className="px-1 h-[10px] flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/12 border-t border-white/10"
        >
          <IoCaretDown size={8} />
        </button>
      </div>
    </div>
  );
};

const PrecisionNudgeCard: React.FC<{
  x: number;
  y: number;
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
  onMove: (nextX: number, nextY: number) => void;
}> = ({ x, y, width, height, frameWidth, frameHeight, onMove }) => {
  const [stepPx, setStepPx] = useState<(typeof NUDGE_STEPS)[number]>(5);
  const fw = Math.max(1, frameWidth);
  const fh = Math.max(1, frameHeight);
  const clampNorm = (v: number) => Math.max(-0.5, Math.min(1.5, v));
  const safeH = Math.max(0.06, height);

  const nudgeBy = (dxPx: number, dyPx: number, shift = false) => {
    const mult = shift ? 5 : 1;
    onMove(clampNorm(x + (dxPx * mult) / fw), clampNorm(y + (dyPx * mult) / fh));
  };

  return (
    <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
          Position &amp; Nudge
        </span>
        <div className="flex items-center gap-0.5">
          {NUDGE_STEPS.map((s) => (
            <button
              key={s}
              type="button"
              title={`Nudge step: ${s}px (hold Shift for 5×)`}
              onClick={() => setStepPx(s)}
              className={`px-1.5 py-0.5 rounded text-[9px] font-mono transition-colors ${
                stepPx === s
                  ? "bg-blue-600/35 text-blue-100 ring-1 ring-blue-400/60"
                  : "bg-white/[0.04] text-neutral-400 hover:text-white hover:bg-white/10"
              }`}
            >
              {s}px
            </button>
          ))}
        </div>
      </div>

      {/* Editable X & Y pixel fields */}
      <div className="grid grid-cols-2 gap-1.5">
        <NudgeCoordField
          axis="X"
          valuePx={x * fw}
          stepPx={stepPx}
          onChangePx={(px) => onMove(clampNorm(px / fw), y)}
        />
        <NudgeCoordField
          axis="Y"
          valuePx={y * fh}
          stepPx={stepPx}
          onChangePx={(px) => onMove(x, clampNorm(px / fh))}
        />
      </div>

      {/* Directional D-Pad + Quick Edge/Center Snaps */}
      <div className="flex items-center gap-2">
        <div className="grid grid-cols-3 gap-0.5 shrink-0">
          <span />
          <button
            type="button"
            title={`Nudge up ${stepPx}px (Shift = 5×)`}
            onClick={(e) => nudgeBy(0, -stepPx, e.shiftKey)}
            className="w-6 h-6 rounded bg-white/[0.06] hover:bg-blue-600/35 border border-white/10 flex items-center justify-center text-neutral-200 hover:text-white transition-colors"
          >
            <IoArrowUp size={11} />
          </button>
          <span />
          <button
            type="button"
            title={`Nudge left ${stepPx}px (Shift = 5×)`}
            onClick={(e) => nudgeBy(-stepPx, 0, e.shiftKey)}
            className="w-6 h-6 rounded bg-white/[0.06] hover:bg-blue-600/35 border border-white/10 flex items-center justify-center text-neutral-200 hover:text-white transition-colors"
          >
            <IoArrowBack size={11} />
          </button>
          <button
            type="button"
            title="Center on canvas"
            onClick={() => onMove((1 - width) / 2, (1 - safeH) / 2)}
            className="w-6 h-6 rounded bg-blue-600/20 hover:bg-blue-600/40 border border-blue-400/40 flex items-center justify-center text-blue-200 hover:text-white transition-colors"
          >
            <IoLocateOutline size={11} />
          </button>
          <button
            type="button"
            title={`Nudge right ${stepPx}px (Shift = 5×)`}
            onClick={(e) => nudgeBy(stepPx, 0, e.shiftKey)}
            className="w-6 h-6 rounded bg-white/[0.06] hover:bg-blue-600/35 border border-white/10 flex items-center justify-center text-neutral-200 hover:text-white transition-colors"
          >
            <IoArrowForward size={11} />
          </button>
          <span />
          <button
            type="button"
            title={`Nudge down ${stepPx}px (Shift = 5×)`}
            onClick={(e) => nudgeBy(0, stepPx, e.shiftKey)}
            className="w-6 h-6 rounded bg-white/[0.06] hover:bg-blue-600/35 border border-white/10 flex items-center justify-center text-neutral-200 hover:text-white transition-colors"
          >
            <IoArrowDown size={11} />
          </button>
          <span />
        </div>

        <div className="flex-1 grid grid-cols-3 gap-1">
          {(
            [
              ["Left", () => onMove(0.04, y)],
              ["Ctr X", () => onMove((1 - width) / 2, y)],
              ["Right", () => onMove(Math.max(0.04, 0.96 - width), y)],
              ["Top", () => onMove(x, 0.06)],
              ["Ctr Y", () => onMove(x, (1 - safeH) / 2)],
              ["Bottom", () => onMove(x, Math.max(0.06, 0.92 - safeH))],
            ] as const
          ).map(([lbl, fn]) => (
            <button
              key={lbl}
              type="button"
              onClick={fn}
              className="py-1 rounded bg-white/[0.04] hover:bg-white/[0.12] border border-white/10 text-[9.5px] text-neutral-300 hover:text-white transition-colors"
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export const StudioRightInspector: React.FC = React.memo(() => {
  const editor = useEditor();
  const {
    editStore,
    selection,
    clearSelection,
    commandBus,
    layout,
    setRightTab,
    getSnapshot,
    totalOutputDuration,
  } = editor;

  const activeRightTab = layout.rightTab === "ai" ? "ai" : "inspector";
  const [clipTab, setClipTab] = useState<ClipInspectorTab>("basic");
  const [sceneTab, setSceneTab] = useState<"quick" | "stage">("quick");
  const [textTab, setTextTab] = useState<"quick" | "studio">("quick");
  const [loopingSceneId, setLoopingSceneId] = useState<string | null>(null);
  const [savedTplFlash, setSavedTplFlash] = useState(false);
  const [removingImgBg, setRemovingImgBg] = useState<null | "instant" | "ai">(null);
  const [imgBgError, setImgBgError] = useState<string | null>(null);
  const [imgBgInterior, setImgBgInterior] = useState(false);
  const [imgBgKeyMode, setImgBgKeyMode] = useState<"auto" | "white" | "black" | "custom">("auto");
  const [imgBgCustomHex, setImgBgCustomHex] = useState("#ffffff");
  const [imgBgRemovedPct, setImgBgRemovedPct] = useState<number | null>(null);

  // Resolve selected entity objects cleanly from the single EditorSelection.
  const selectedClips = useMemo(
    () =>
      selection?.kind === "clip"
        ? editStore.clips.filter((c) => selection.ids.includes(c.id))
        : [],
    [selection, editStore.clips]
  );
  const primaryClip = useMemo(() => {
    if (selection?.kind !== "clip") return null;
    return (
      editStore.clips.find((c) => c.id === selection.primaryId) ??
      selectedClips[selectedClips.length - 1] ??
      null
    );
  }, [selection, editStore.clips, selectedClips]);

  const selectedText = useMemo(
    () =>
      selection?.kind === "text"
        ? editStore.textOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.textOverlays]
  );
  const selectedImage = useMemo(
    () =>
      selection?.kind === "image"
        ? editStore.imageOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.imageOverlays]
  );
  const selectedBlur = useMemo(
    () =>
      selection?.kind === "blur"
        ? editStore.blurOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.blurOverlays]
  );
  const selectedPip = useMemo(
    () =>
      selection?.kind === "pip"
        ? editStore.pipOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.pipOverlays]
  );
  const selectedAudio = useMemo(
    () =>
      selection?.kind === "audio"
        ? editStore.audioOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.audioOverlays]
  );
  const selectedAdjustment = useMemo(
    () =>
      selection?.kind === "adjustment"
        ? editStore.adjustmentLayers.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.adjustmentLayers]
  );
  const selectedScene = useMemo(() => {
    if (selection?.kind === "scene") {
      return editStore.scenes.find((o) => o.id === selection.id) ?? null;
    }
    if (selectedClips.length === 1 && primaryClip?.sceneId) {
      return editStore.scenes.find((o) => o.id === primaryClip.sceneId) ?? null;
    }
    return null;
  }, [selection, selectedClips.length, primaryClip, editStore.scenes]);

  // Auto-switch to the Edit page & Inspector whenever a Motion Scene (or visual stage overlay
  // while on Audio/Deliver) is newly added or selected, so the Stage Studio Inspector opens
  // immediately on the right panel without overriding subsequent manual page switches.
  const prevAutoSwitchKeyRef = React.useRef<string | null>(null);
  useEffect(() => {
    const key = selectedScene
      ? `scene:${selectedScene.id}`
      : selection &&
          (selection.kind === "text" ||
            selection.kind === "image" ||
            selection.kind === "blur" ||
            selection.kind === "pip")
        ? `${selection.kind}:${selection.id}`
        : null;
    if (key === prevAutoSwitchKeyRef.current) return;
    prevAutoSwitchKeyRef.current = key;
    if (!key) return;
    const isScene = key.startsWith("scene:");
    const shouldSwitchToEdit = isScene
      ? layout.activePage !== "edit"
      : layout.activePage === "audio" || layout.activePage === "deliver";
    if (shouldSwitchToEdit) {
      editor.updateLayout({
        activePage: "edit",
        rightTab: "inspector",
        rightInspectorOpen: true,
      });
    } else if (isScene && activeRightTab !== "inspector") {
      editor.updateLayout({ rightTab: "inspector", rightInspectorOpen: true });
    }
  }, [selectedScene, selection, layout.activePage, activeRightTab, editor]);

  // Active beat index for the selected scene (only re-renders when the playhead crosses into another beat).
  const activeSceneBeat = useSyncExternalStore(
    subscribePlayheadOutput,
    () =>
      selectedScene
        ? beatIndexAt(selectedScene, Math.max(0, getPlayheadOutputTime() - selectedScene.startTime))
        : 0,
    () => 0
  );

  // Loop Current Scene preview: keeps playback repeating strictly inside the selected scene while active.
  useEffect(() => {
    if (!loopingSceneId) return;
    if (!selectedScene || selectedScene.id !== loopingSceneId) {
      setLoopingSceneId(null);
      return;
    }
    const start = selectedScene.startTime;
    const end = start + Math.max(0.25, sceneDuration(selectedScene));
    let seeking = false;
    const id = window.setInterval(() => {
      if (!editor.isPlaying || seeking) return;
      const t = getPlayheadOutputTime();
      if (t >= end - 0.06 || t < start - 0.15) {
        seeking = true;
        void commandBus
          .dispatch({ type: "transport.seek", outputTime: start }, "inspector")
          .finally(() => {
            window.setTimeout(() => {
              seeking = false;
            }, 90);
          });
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [loopingSceneId, selectedScene, editor.isPlaying, commandBus]);

  const isFirstClip =
    primaryClip !== null && editStore.clips[0]?.id === primaryClip.id && selectedClips.length === 1;

  const primaryClipOutputStart = useMemo(() => {
    if (!primaryClip) return 0;
    let start = 0;
    for (const c of editStore.clips) {
      if (c.id === primaryClip.id) return start;
      start += clipOutputDuration(c);
    }
    return 0;
  }, [primaryClip, editStore.clips]);

  const updateSelectedClipPatch = (
    patch: Parameters<typeof editStore.updateClipsEffects>[1]
  ) => {
    if (selectedClips.length === 0) return;
    editStore.updateClipsEffects(
      selectedClips.map((c) => c.id),
      patch
    );
  };

  const snapshot = useMemo(
    () => (activeRightTab === "ai" || !selection ? getSnapshot() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeRightTab,
      selection,
      editStore.editState,
      editStore.canUndo,
      editStore.canRedo,
      totalOutputDuration,
    ]
  );

  return (
    <div
      data-studio-dark="true"
      data-text-edit-panel=""
      className="flex-1 min-h-0 flex flex-col bg-[#111114] text-neutral-200 select-none overflow-hidden"
    >
      {/* Top Tab Bar: Inspector | AI */}
      <div className="px-2.5 pt-2 pb-1.5 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0 bg-[#0d0d10]">
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
          <button
            type="button"
            onClick={() => setRightTab("inspector")}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              activeRightTab === "inspector"
                ? "bg-white/12 text-white shadow-sm"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            <IoOptionsOutline size={13} />
            Inspector
          </button>
          <button
            type="button"
            onClick={() => setRightTab("ai")}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              activeRightTab === "ai"
                ? "bg-purple-600/35 text-purple-100 ring-1 ring-purple-400/40"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            <IoSparklesOutline size={13} />
            AI & Bus
          </button>
        </div>

        {selection && activeRightTab === "inspector" && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Duplicate selected"
              onClick={() => {
                if (selection.kind === "clip") {
                  void commandBus.dispatch({ type: "clip.duplicate" }, "inspector");
                } else if (selection.kind === "text") {
                  editor.setSelectedOverlayId(editStore.duplicateTextOverlay(selection.id));
                } else if (selection.kind === "image") {
                  editor.setSelectedImageOverlayId(editStore.duplicateImageOverlay(selection.id));
                } else if (selection.kind === "blur") {
                  editor.setSelectedBlurOverlayId(editStore.duplicateBlurOverlay(selection.id));
                } else if (selection.kind === "pip") {
                  editor.setSelectedPipOverlayId(editStore.duplicatePipOverlay(selection.id));
                } else if (selection.kind === "audio") {
                  editor.setSelectedAudioId(editStore.duplicateAudioOverlay(selection.id));
                } else if (selection.kind === "adjustment") {
                  editor.setSelectedAdjustmentId(editStore.duplicateAdjustmentLayer(selection.id));
                } else if (selection.kind === "scene") {
                  const id = editStore.duplicateScene(selection.id);
                  if (id) editor.setSelectedSceneId(id);
                }
              }}
              className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
            >
              <IoCopyOutline size={13} />
            </button>
            <button
              type="button"
              title="Delete selected"
              onClick={() => void commandBus.dispatch({ type: "overlay.deleteSelected" }, "inspector")}
              className="p-1 rounded hover:bg-red-500/20 text-neutral-400 hover:text-red-300"
            >
              <IoTrashOutline size={13} />
            </button>
            <button
              type="button"
              title="Deselect"
              onClick={clearSelection}
              className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
            >
              <IoClose size={14} />
            </button>
          </div>
        )}
      </div>

      {/* ---------------- INSPECTOR TAB ---------------- */}
      {activeRightTab === "inspector" && layout.activePage === "color" && (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <ProColorPanel />
        </div>
      )}
      {activeRightTab === "inspector" && layout.activePage === "motion" && (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <FusionNodeEditorPanel />
        </div>
      )}
      {activeRightTab === "inspector" && layout.activePage === "audio" && (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <FairlightAudioPanel />
        </div>
      )}
      {activeRightTab === "inspector" && layout.activePage === "deliver" && (
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          <DeliverExportPanel />
        </div>
      )}
      {activeRightTab === "inspector" &&
        layout.activePage !== "color" &&
        layout.activePage !== "motion" &&
        layout.activePage !== "audio" &&
        layout.activePage !== "deliver" && (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-3 overscroll-contain">
          {/* Context Badge */}
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-neutral-100">
              {selectedScene ? `Scene · ${selectedScene.name || "Motion Scene"}` : describeSelection(selection)}
            </span>
            {primaryClip && !selectedScene && (
              <span className="text-[10px] font-mono text-neutral-400 tabular-nums">
                {selectedClips.length > 1
                  ? `${selectedClips.reduce((s, c) => s + clipOutputDuration(c), 0).toFixed(2)}s total`
                  : `${clipOutputDuration(primaryClip).toFixed(2)}s`}
              </span>
            )}
          </div>

          {/* ===== CLIP INSPECTOR ===== */}
          {primaryClip && !selectedScene && (
            <>
              {selectedClips.length > 1 && (
                <div className="px-2.5 py-1.5 rounded-lg bg-blue-500/12 border border-blue-400/30 flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="text-blue-200 font-medium">
                    Batch editing {selectedClips.length} clips
                  </span>
                  <span className="font-mono text-blue-300/80 tabular-nums">
                    avg{" "}
                    {(
                      selectedClips.reduce((s, c) => s + clipOutputDuration(c), 0) /
                      selectedClips.length
                    ).toFixed(2)}
                    s
                  </span>
                </div>
              )}
              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                {(["basic", "color", "fx", "audio"] as ClipInspectorTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setClipTab(tab)}
                    className={`py-1 rounded text-[10.5px] font-medium capitalize transition-colors ${
                      clipTab === tab
                        ? "bg-blue-600/30 text-blue-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {clipTab === "basic" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <SliderRow
                      label={
                        selectedClips.length > 1
                          ? `Playback Speed (${selectedClips.length} clips)`
                          : "Playback Speed"
                      }
                      value={primaryClip.speed ?? 1}
                      min={0.25}
                      max={4}
                      step={0.05}
                      display={`${(primaryClip.speed ?? 1).toFixed(2)}×`}
                      onChange={(speed) => updateSelectedClipPatch({ speed })}
                    />
                    <div className="flex items-center gap-1">
                      {SPEED_PRESETS.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => updateSelectedClipPatch({ speed: sp })}
                          className={`flex-1 py-0.5 rounded text-[10px] font-mono transition-colors ${
                            Math.abs((primaryClip.speed ?? 1) - sp) < 0.01
                              ? "bg-blue-600 text-white"
                              : "bg-white/[0.05] text-neutral-400 hover:text-white"
                          }`}
                        >
                          {sp}×
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Clip Duration (single or atomic multi-selected batch duration) */}
                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-neutral-400">
                        {selectedClips.length > 1
                          ? `Clip Duration (${selectedClips.length} clips)`
                          : "Clip Duration"}
                      </span>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min={0.1}
                          max={60}
                          step={0.05}
                          value={Number(clipOutputDuration(primaryClip).toFixed(2))}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            if (Number.isFinite(val) && val >= 0.05) {
                              editStore.setClipsDuration(
                                selectedClips.map((c) => c.id),
                                val
                              );
                            }
                          }}
                          className="w-16 px-1.5 py-0.5 rounded bg-[#1a1a20] border border-white/10 text-[10.5px] font-mono text-right text-neutral-100 tabular-nums focus:outline-none focus:border-blue-500"
                        />
                        <span className="text-[10px] text-neutral-500">s</span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={10}
                      step={0.05}
                      value={Math.min(10, clipOutputDuration(primaryClip))}
                      onChange={(e) =>
                        editStore.setClipsDuration(
                          selectedClips.map((c) => c.id),
                          parseFloat(e.target.value)
                        )
                      }
                      className="w-full h-1.5 accent-blue-500 bg-white/10 rounded-lg cursor-pointer"
                    />
                    <div className="flex items-center gap-1">
                      {[0.2, 0.3, 0.5, 1, 2, 3].map((dur) => (
                        <button
                          key={dur}
                          type="button"
                          onClick={() =>
                            editStore.setClipsDuration(
                              selectedClips.map((c) => c.id),
                              dur
                            )
                          }
                          className={`flex-1 py-0.5 rounded text-[10px] font-mono transition-colors ${
                            Math.abs(clipOutputDuration(primaryClip) - dur) < 0.02
                              ? "bg-blue-600 text-white"
                              : "bg-white/[0.05] text-neutral-400 hover:text-white"
                          }`}
                        >
                          {dur}s
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedClipPatch({ flipHorizontal: !primaryClip.flipHorizontal })
                      }
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                        primaryClip.flipHorizontal
                          ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                          : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                      }`}
                    >
                      <MdFlip size={14} /> Flip H
                    </button>
                    <button
                      type="button"
                      onClick={() => editor.toggleCanvasMode("crop-clip")}
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                        editor.isCroppingClip
                          ? "bg-amber-500/25 border-amber-400/60 text-amber-100"
                          : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                      }`}
                    >
                      <IoCropOutline size={14} /> Crop
                    </button>
                  </div>

                  {/* Compound Clip Grouping */}
                  {(selectedClips.length >= 2 || primaryClip.groupId) && (
                    <div className="p-2 rounded-lg bg-indigo-500/10 border border-indigo-400/25 flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-indigo-200 truncate">
                        {primaryClip.groupId
                          ? `Group: ${primaryClip.groupName || "Compound Clip"}`
                          : `${selectedClips.length} clips selected`}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {primaryClip.groupId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const members = editStore.clips
                                  .filter((c) => c.groupId === primaryClip.groupId)
                                  .map((c) => c.id);
                                editor.setSelectedClipIds(members, primaryClip.id);
                              }}
                              className="px-1.5 py-0.5 rounded bg-indigo-500/25 hover:bg-indigo-500/40 text-[10px] text-indigo-100"
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void commandBus.dispatch(
                                  { type: "clip.ungroup", groupId: primaryClip.groupId },
                                  "inspector"
                                )
                              }
                              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-neutral-200"
                            >
                              Ungroup
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void commandBus.dispatch(
                                {
                                  type: "clip.group",
                                  clipIds: selectedClips.map((c) => c.id),
                                  name: "Compound Clip",
                                },
                                "inspector"
                              )
                            }
                            className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-[10px] font-medium text-white"
                          >
                            Group Compound
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Per-Clip Bezier Zoom & Pan Keyframes */}
                  <ClipKeyframeInspector
                    clipOutputStart={primaryClipOutputStart}
                    clipOutputDuration={clipOutputDuration(primaryClip)}
                    keyframes={primaryClip.keyframes}
                    onChange={(keyframes) => updateSelectedClipPatch({ keyframes })}
                  />

                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <label className="block text-[10.5px] text-neutral-400">Camera Motion</label>
                    <select
                      value={primaryClip.kenBurns?.preset ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateSelectedClipPatch({
                          kenBurns: val
                            ? {
                                preset: val as (typeof KEN_BURNS_PRESETS)[number]["value"],
                                intensity: primaryClip.kenBurns?.intensity ?? 0.5,
                              }
                            : undefined,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="">None</option>
                      {KEN_BURNS_PRESETS.map((kb) => (
                        <option key={kb.value} value={kb.value}>
                          {kb.label}
                        </option>
                      ))}
                    </select>
                    {primaryClip.kenBurns && (
                      <SliderRow
                        label="Motion Intensity"
                        value={primaryClip.kenBurns.intensity ?? 0.5}
                        min={0.1}
                        max={1}
                        step={0.05}
                        display={`${Math.round((primaryClip.kenBurns.intensity ?? 0.5) * 100)}%`}
                        onChange={(intensity) =>
                          updateSelectedClipPatch({
                            kenBurns: { ...primaryClip.kenBurns!, intensity },
                          })
                        }
                      />
                    )}
                  </div>

                  {!isFirstClip && (
                    <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                      <label className="block text-[10.5px] text-neutral-400">
                        {selectedClips.length > 1
                          ? `Transition Into Clips (${selectedClips.filter((c) => c.id !== editStore.clips[0]?.id).length})`
                          : "Transition Into Clip"}
                      </label>
                      <select
                        value={
                          (selectedClips.length > 1 && primaryClip.id === editStore.clips[0]?.id
                            ? selectedClips[1] ?? primaryClip
                            : primaryClip
                          ).transitionIn?.type ?? ""
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          const firstId = editStore.clips[0]?.id;
                          updateSelectedClipPatch((c) => {
                            if (c.id === firstId) return null;
                            return {
                              transitionIn: val
                                ? {
                                    type: val as (typeof TRANSITION_PRESETS)[number]["value"],
                                    duration: c.transitionIn?.duration ?? primaryClip.transitionIn?.duration ?? 0.5,
                                  }
                                : undefined,
                            };
                          });
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100 focus:outline-none focus:border-blue-500"
                      >
                        <option value="">Hard Cut (None)</option>
                        {TRANSITION_PRESETS.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      {(
                        selectedClips.length > 1 && primaryClip.id === editStore.clips[0]?.id
                          ? selectedClips[1] ?? primaryClip
                          : primaryClip
                      ).transitionIn && (
                        <SliderRow
                          label="Transition Duration"
                          value={
                            (selectedClips.length > 1 && primaryClip.id === editStore.clips[0]?.id
                              ? selectedClips[1] ?? primaryClip
                              : primaryClip
                            ).transitionIn!.duration
                          }
                          min={0.15}
                          max={2}
                          step={0.05}
                          display={`${(
                            selectedClips.length > 1 && primaryClip.id === editStore.clips[0]?.id
                              ? selectedClips[1] ?? primaryClip
                              : primaryClip
                          ).transitionIn!.duration.toFixed(2)}s`}
                          onChange={(duration) => {
                            const firstId = editStore.clips[0]?.id;
                            updateSelectedClipPatch((c) =>
                              c.id === firstId || !c.transitionIn
                                ? null
                                : { transitionIn: { ...c.transitionIn, duration } }
                            );
                          }}
                        />
                      )}

                      {/* Cut Sound Into Clip(s) — single or multi-clip batch */}
                      {(() => {
                        const firstId = editStore.clips[0]?.id;
                        const refClip =
                          selectedClips.length > 1 && primaryClip.id === firstId
                            ? selectedClips[1] ?? primaryClip
                            : primaryClip;
                        const currentVal =
                          refClip.cutSound === null
                            ? "__none__"
                            : refClip.cutSound ?? "__auto__";
                        const autoId = autoCutSound(refClip.transitionIn?.type ?? null);
                        const autoLabel =
                          CUT_SOUND_CHOICES.find((c) => c.id === autoId)?.label ?? "Swoosh";
                        const cutSoundsEnabled = Boolean(editStore.cutSounds?.on);
                        const cutVolume = editStore.cutSounds?.volume ?? DEFAULT_CUT_SOUNDS.volume;
                        return (
                          <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-[10.5px] text-neutral-400">
                                {selectedClips.length > 1
                                  ? `Cut Sound (${selectedClips.filter((c) => c.id !== firstId).length} cuts)`
                                  : "Cut Sound"}
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  editStore.setCutSounds(
                                    cutSoundsEnabled
                                      ? { ...(editStore.cutSounds ?? DEFAULT_CUT_SOUNDS), on: false }
                                      : { ...(editStore.cutSounds ?? DEFAULT_CUT_SOUNDS), on: true }
                                  )
                                }
                                className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors ${
                                  cutSoundsEnabled
                                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/40"
                                    : "bg-white/[0.06] text-neutral-400 hover:text-white border border-white/10"
                                }`}
                              >
                                {cutSoundsEnabled ? "Enabled" : "Off · Enable"}
                              </button>
                            </div>
                            <select
                              value={currentVal}
                              onChange={(e) => {
                                const v = e.target.value;
                                const nextSound: string | null | undefined =
                                  v === "__auto__" ? undefined : v === "__none__" ? null : v;
                                if (v !== "__none__" && !cutSoundsEnabled) {
                                  editStore.setCutSounds({
                                    ...(editStore.cutSounds ?? DEFAULT_CUT_SOUNDS),
                                    on: true,
                                  });
                                }
                                updateSelectedClipPatch((c) =>
                                  c.id === firstId ? null : { cutSound: nextSound }
                                );
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100 focus:outline-none focus:border-blue-500"
                            >
                              <option value="__auto__">Auto ({autoLabel})</option>
                              <option value="__none__">None (Silent)</option>
                              {CUT_SOUND_CHOICES.map((ch) => (
                                <option key={ch.id} value={ch.id}>
                                  {ch.label}
                                </option>
                              ))}
                            </select>
                            {cutSoundsEnabled && (
                              <SliderRow
                                label="Cut Sound Volume"
                                value={cutVolume}
                                min={0}
                                max={1}
                                step={0.05}
                                display={`${Math.round(cutVolume * 100)}%`}
                                onChange={(volume) =>
                                  editStore.setCutSounds({
                                    ...(editStore.cutSounds ?? DEFAULT_CUT_SOUNDS),
                                    on: true,
                                    volume,
                                  })
                                }
                              />
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              )}

              {clipTab === "color" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] text-neutral-400">Color Preset</span>
                      {(primaryClip.grade || primaryClip.colorFilter) && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedClipPatch({ colorFilter: undefined, grade: undefined })
                          }
                          className="text-[10px] text-blue-400 hover:text-blue-300 flex items-center gap-0.5"
                        >
                          <IoRefreshOutline size={11} /> Reset
                        </button>
                      )}
                    </div>
                    <select
                      value={primaryClip.colorFilter?.preset ?? "none"}
                      onChange={(e) => {
                        const preset = e.target.value as (typeof COLOR_FILTER_PRESETS)[number]["value"];
                        updateSelectedClipPatch({
                          colorFilter:
                            preset === "none"
                              ? undefined
                              : { preset, intensity: primaryClip.colorFilter?.intensity ?? 0.75 },
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      {COLOR_FILTER_PRESETS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[10.5px] text-neutral-400">3D LUT Look</label>
                    <select
                      value={primaryClip.grade?.look?.name ?? ""}
                      onChange={(e) => {
                        const name = e.target.value;
                        updateSelectedClipPatch((c) => ({
                          grade: {
                            ...(c.grade ?? {}),
                            look: name
                              ? {
                                  name: name as (typeof GRADE_LOOKS)[number]["value"],
                                  intensity: c.grade?.look?.intensity ?? 0.75,
                                }
                              : undefined,
                          },
                        }));
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      <option value="">None</option>
                      {GRADE_LOOKS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
                    <SliderRow
                      label="Exposure"
                      value={primaryClip.grade?.exposure ?? 0}
                      min={-2}
                      max={2}
                      step={0.05}
                      onChange={(exposure) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), exposure },
                        }))
                      }
                    />
                    <SliderRow
                      label="Contrast"
                      value={primaryClip.grade?.contrast ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(contrast) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), contrast },
                        }))
                      }
                    />
                    <SliderRow
                      label="Saturation"
                      value={primaryClip.grade?.saturation ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(saturation) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), saturation },
                        }))
                      }
                    />
                    <SliderRow
                      label="Temperature"
                      value={primaryClip.grade?.temperature ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(temperature) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), temperature },
                        }))
                      }
                    />
                    <SliderRow
                      label="Highlights"
                      value={primaryClip.grade?.highlights ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(highlights) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), highlights },
                        }))
                      }
                    />
                    <SliderRow
                      label="Shadows"
                      value={primaryClip.grade?.shadows ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(shadows) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), shadows },
                        }))
                      }
                    />
                  </div>
                </div>
              )}

              {clipTab === "fx" && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-1.5">
                    {CLIP_FX.map((fx) => {
                      const active = primaryClip.fx?.kind === fx.value;
                      return (
                        <button
                          key={fx.value}
                          type="button"
                          onClick={() =>
                            updateSelectedClipPatch({
                              fx: active
                                ? undefined
                                : { kind: fx.value, intensity: DEFAULT_CLIP_FX_INTENSITY },
                            })
                          }
                          className={`px-2 py-2 rounded-lg text-[11px] font-medium border text-left transition-colors ${
                            active
                              ? "bg-purple-600/25 border-purple-400/70 text-purple-100"
                              : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-300"
                          }`}
                        >
                          {fx.label}
                        </button>
                      );
                    })}
                  </div>
                  {primaryClip.fx && (
                    <SliderRow
                      label="Effect Intensity"
                      value={primaryClip.fx.intensity}
                      min={0.1}
                      max={1}
                      step={0.05}
                      display={`${Math.round(primaryClip.fx.intensity * 100)}%`}
                      onChange={(intensity) =>
                        updateSelectedClipPatch({
                          fx: { ...primaryClip.fx!, intensity },
                        })
                      }
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void commandBus.dispatch({ type: "panel.open", panel: "effects" }, "inspector")
                    }
                    className="w-full py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px] text-neutral-200"
                  >
                    Open Full Effects & LUT Panel…
                  </button>
                </div>
              )}

              {clipTab === "audio" && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => updateSelectedClipPatch({ muted: !primaryClip.muted })}
                    className={`w-full py-2 px-3 rounded-lg flex items-center justify-between text-[11px] font-medium border ${
                      primaryClip.muted
                        ? "bg-red-500/15 border-red-400/40 text-red-200"
                        : "bg-white/[0.04] border-white/10 text-neutral-200"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {primaryClip.muted ? (
                        <IoVolumeMuteOutline size={15} />
                      ) : (
                        <IoVolumeHighOutline size={15} />
                      )}
                      {primaryClip.muted ? "Clip Audio Muted" : "Clip Audio Active"}
                    </span>
                    <span className="text-[10px] opacity-75">Toggle</span>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch({ type: "panel.open", panel: "noise" }, "inspector")
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Denoise
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "extract-audio" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Extract Audio
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "silence" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Trim Silence
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "auto-zoom" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Auto Zoom
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ===== TEXT OVERLAY INSPECTOR ===== */}
          {selectedText && (
            <div className="space-y-3">
              {/* Switch between Quick Edit and full Pro Text Studio (portaled TextDockedPanel) */}
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => setTextTab("quick")}
                  className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                    textTab === "quick"
                      ? "bg-blue-600/35 text-blue-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Quick Edit
                </button>
                <button
                  type="button"
                  onClick={() => setTextTab("studio")}
                  className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                    textTab === "studio"
                      ? "bg-blue-600/35 text-blue-100"
                      : "text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Pro Text Studio
                </button>
              </div>

              {/* Portal host for full TextDockedPanel (kept mounted so floating TextQuickBar never blocks the video in Studio Mode) */}
              <div
                ref={editor.setTextPanelHost}
                className={textTab === "studio" ? "space-y-3" : "hidden"}
              />

              {textTab === "quick" && (
                <>
                  <textarea
                    rows={3}
                    value={selectedText.text}
                    onChange={(e) =>
                      editStore.updateTextOverlayContent(selectedText.id, { text: e.target.value })
                    }
                    className="w-full p-2 rounded-lg bg-white/[0.05] border border-white/10 text-xs text-white focus:outline-none focus:border-blue-500 resize-none"
                    placeholder="Type overlay text…"
                  />

                  {/* Typography: Font, Size, Spacing, Alignment & Case */}
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Typography
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          title={selectedText.textCase === "upper" ? "Normal case" : "ALL CAPS"}
                          onClick={() =>
                            editStore.updateTextOverlayContent(selectedText.id, {
                              textCase: selectedText.textCase === "upper" ? undefined : "upper",
                            })
                          }
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border transition-colors ${
                            selectedText.textCase === "upper"
                              ? "bg-blue-600/35 border-blue-400/70 text-blue-100"
                              : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                          }`}
                        >
                          AA
                        </button>
                        {(
                          [
                            ["left", <MdFormatAlignLeft size={13} />, "Align left"],
                            ["center", <MdFormatAlignCenter size={13} />, "Center"],
                            ["right", <MdFormatAlignRight size={13} />, "Align right"],
                          ] as const
                        ).map(([align, icon, title]) => (
                          <button
                            key={align}
                            type="button"
                            title={title}
                            onClick={() =>
                              editStore.updateTextOverlayContent(selectedText.id, { textAlign: align })
                            }
                            className={`p-1 rounded border transition-colors ${
                              (selectedText.textAlign ?? "left") === align
                                ? "bg-blue-600/35 border-blue-400/70 text-blue-100"
                                : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                            }`}
                          >
                            {icon}
                          </button>
                        ))}
                      </div>
                    </div>

                    <select
                      value={selectedText.fontFamily ?? ""}
                      onChange={(e) =>
                        editStore.updateTextOverlayContent(selectedText.id, {
                          fontFamily: e.target.value || undefined,
                        })
                      }
                      className="w-full px-2 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      <option value="">System Default</option>
                      {TITLE_FONTS.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label} ({f.category})
                        </option>
                      ))}
                    </select>

                    <SliderRow
                      label="Font Size"
                      value={selectedText.fontSize}
                      min={0.015}
                      max={0.22}
                      step={0.001}
                      displayScale={1080}
                      displayStep={1}
                      unit="px"
                      display={`${Math.round(selectedText.fontSize * 1080)}px`}
                      onChange={(fontSize) =>
                        editStore.updateTextOverlayContent(selectedText.id, { fontSize })
                      }
                    />

                    <SliderRow
                      label="Letter Spacing"
                      value={selectedText.letterSpacing ?? 0}
                      min={-0.05}
                      max={0.4}
                      step={0.01}
                      displayScale={100}
                      displayStep={1}
                      unit="%"
                      display={`${Math.round((selectedText.letterSpacing ?? 0) * 100)}%`}
                      onChange={(v) =>
                        editStore.updateTextOverlayContent(selectedText.id, {
                          letterSpacing: Math.abs(v) < 0.005 ? undefined : v,
                        })
                      }
                    />
                  </div>

                  {/* Precision Position & Nudge Tool */}
                  <PrecisionNudgeCard
                    x={selectedText.x}
                    y={selectedText.y}
                    width={selectedText.width}
                    height={selectedText.height || selectedText.fontSize * 1.4}
                    frameWidth={(editStore.canvas ?? editor.activeClipEffects?.frame)?.width ?? 1920}
                    frameHeight={(editStore.canvas ?? editor.activeClipEffects?.frame)?.height ?? 1080}
                    onMove={(nx, ny) =>
                      editStore.updateTextOverlayContent(selectedText.id, { x: nx, y: ny })
                    }
                  />

                  {/* Colors, Effects & Box */}
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                      Color, Effects &amp; Box
                    </span>

                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-neutral-400">Text Color</span>
                      <div className="flex items-center gap-1.5">
                        {getStageSwatches()
                          .slice(0, 5)
                          .map((hex) => {
                            const active =
                              !selectedText.fill &&
                              selectedText.color.toLowerCase() === hex.toLowerCase();
                            return (
                              <button
                                key={`tc-${hex}`}
                                type="button"
                                title={`Set text color ${hex}`}
                                onClick={() =>
                                  editStore.updateTextOverlayContent(selectedText.id, {
                                    color: hex,
                                    fill: undefined,
                                  })
                                }
                                className={`w-4 h-4 rounded-full transition-transform ${
                                  active
                                    ? "ring-2 ring-blue-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                                    : "ring-1 ring-white/25 hover:scale-110"
                                }`}
                                style={{ backgroundColor: hex }}
                              />
                            );
                          })}
                        <ColorInput
                          title="Pick any text color"
                          value={stageColorToHex(selectedText.color) ?? "#ffffff"}
                          onChange={(e) =>
                            editStore.updateTextOverlayContent(selectedText.id, {
                              color: e.target.value,
                              fill: undefined,
                            })
                          }
                          className="w-4 h-4 rounded-full cursor-pointer ring-1 ring-white/30"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-neutral-400">Backdrop</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          title="No backdrop"
                          onClick={() =>
                            editStore.updateTextOverlayContent(selectedText.id, {
                              backgroundColor: undefined,
                              boxFill: undefined,
                            })
                          }
                          className={`w-4 h-4 rounded-full transition-transform ${
                            !selectedText.backgroundColor && !selectedText.boxFill
                              ? "ring-2 ring-blue-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                              : "ring-1 ring-white/25 hover:scale-110"
                          }`}
                          style={{
                            background:
                              "linear-gradient(135deg, transparent 44%, #f87171 44%, #f87171 56%, transparent 56%), rgba(255,255,255,0.06)",
                          }}
                        />
                        {getStageSwatches()
                          .slice(0, 4)
                          .map((hex) => {
                            const active =
                              (selectedText.backgroundColor ?? "").toLowerCase() ===
                              hex.toLowerCase();
                            return (
                              <button
                                key={`bg-${hex}`}
                                type="button"
                                title={`Set backdrop ${hex}`}
                                onClick={() =>
                                  editStore.updateTextOverlayContent(selectedText.id, {
                                    backgroundColor: hex,
                                    boxFill: undefined,
                                  })
                                }
                                className={`w-4 h-4 rounded-full transition-transform ${
                                  active
                                    ? "ring-2 ring-blue-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                                    : "ring-1 ring-white/25 hover:scale-110"
                                }`}
                                style={{ backgroundColor: hex }}
                              />
                            );
                          })}
                        <ColorInput
                          title="Pick any backdrop color"
                          value={
                            stageColorToHex(selectedText.backgroundColor ?? "#0f172a") ?? "#0f172a"
                          }
                          onChange={(e) =>
                            editStore.updateTextOverlayContent(selectedText.id, {
                              backgroundColor: e.target.value,
                              boxFill: undefined,
                            })
                          }
                          className="w-4 h-4 rounded-full cursor-pointer ring-1 ring-white/30"
                        />
                      </div>
                    </div>

                    {/* Quick Box Corners + Effects toggles */}
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-neutral-400">Corners</span>
                      <div className="flex items-center gap-1">
                        {(["square", "rounded", "pill"] as const).map((cs) => (
                          <button
                            key={cs}
                            type="button"
                            onClick={() =>
                              editStore.updateTextOverlayContent(selectedText.id, {
                                cornerStyle: cs,
                              })
                            }
                            className={`px-1.5 py-0.5 rounded text-[9.5px] capitalize border transition-colors ${
                              (selectedText.cornerStyle ?? "square") === cs
                                ? "bg-blue-600/35 border-blue-400/70 text-blue-100"
                                : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                            }`}
                          >
                            {cs}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          editStore.updateTextOverlayContent(selectedText.id, {
                            strokeWidth: selectedText.strokeWidth ? undefined : 2.5,
                            strokeColor: selectedText.strokeColor ?? "#000000",
                          })
                        }
                        className={`py-1 rounded-md text-[10px] font-medium border transition-colors ${
                          selectedText.strokeWidth
                            ? "bg-blue-600/30 border-blue-400/70 text-blue-100"
                            : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                        }`}
                      >
                        Outline
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          editStore.updateTextOverlayContent(selectedText.id, {
                            glow: selectedText.glow
                              ? undefined
                              : { color: "#22d3ee", size: 0.35 },
                          })
                        }
                        className={`py-1 rounded-md text-[10px] font-medium border transition-colors ${
                          selectedText.glow
                            ? "bg-cyan-600/30 border-cyan-400/70 text-cyan-100"
                            : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                        }`}
                      >
                        Glow
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          editStore.updateTextOverlayContent(selectedText.id, {
                            shadow: selectedText.shadow
                              ? undefined
                              : { color: "rgba(0,0,0,0.6)", x: 0, y: 0.04, blur: 0.14 },
                          })
                        }
                        className={`py-1 rounded-md text-[10px] font-medium border transition-colors ${
                          selectedText.shadow
                            ? "bg-purple-600/30 border-purple-400/70 text-purple-100"
                            : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                        }`}
                      >
                        Shadow
                      </button>
                    </div>
                  </div>

                  {/* Animation & Kinetic Reveal */}
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Animation
                      </span>
                      <button
                        type="button"
                        disabled={!selectedText.animation || selectedText.animation === "none"}
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("briefcast:preview-text-animation", {
                              detail: selectedText.animation,
                            })
                          )
                        }
                        className="px-1.5 py-0.5 rounded bg-blue-600/25 hover:bg-blue-600/40 disabled:opacity-35 border border-blue-400/45 text-[9.5px] font-medium text-blue-100 flex items-center gap-0.5"
                      >
                        <IoPlayOutline size={10} /> Preview
                      </button>
                    </div>
                    <select
                      value={selectedText.animation ?? "none"}
                      onChange={(e) => {
                        const animation = e.target.value as OverlayAnimation;
                        editStore.updateTextOverlayContent(selectedText.id, { animation });
                        window.dispatchEvent(
                          new CustomEvent("briefcast:preview-text-animation", { detail: animation })
                        );
                      }}
                      className="w-full px-2 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      <optgroup label="Entrance Animations">
                        {ANIMATIONS.map((a) => (
                          <option key={`opt-a-${a.value}`} value={a.value}>
                            {a.label} — {a.title}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Kinetic Letter & Word Reveals">
                        {TEXT_REVEALS.map((a) => (
                          <option key={`opt-r-${a.value}`} value={a.value}>
                            {a.label} — {a.title}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>

                  <SliderRow
                    label="Rotation"
                    value={selectedText.rotation ?? 0}
                    min={-180}
                    max={180}
                    step={1}
                    displayScale={1}
                    displayStep={1}
                    unit="°"
                    display={`${Math.round(selectedText.rotation ?? 0)}°`}
                    onChange={(rotation) =>
                      editStore.updateTextOverlayContent(selectedText.id, { rotation })
                    }
                  />

                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Quick Title Styles
                      </span>
                      <button
                        type="button"
                        onClick={() => setTextTab("studio")}
                        className="text-[9.5px] text-blue-400 hover:text-blue-300"
                      >
                        All Studio Controls →
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {TITLE_STYLES.slice(0, 9).map((style) => (
                        <button
                          key={style.id}
                          type="button"
                          onClick={() =>
                            editStore.updateTextOverlayContent(selectedText.id, lookPatch(style.look))
                          }
                          className="px-1.5 py-1 rounded bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-[10px] text-neutral-200 truncate"
                        >
                          {style.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => editStore.bringTextOverlayToFront(selectedText.id)}
                      className="py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px]"
                    >
                      Bring Front
                    </button>
                    <button
                      type="button"
                      onClick={() => editStore.sendTextOverlayToBack(selectedText.id)}
                      className="py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px]"
                    >
                      Send Back
                    </button>
                  </div>

                  <KeyframeInspectorSection
                    startTime={selectedText.startTime}
                    endTime={selectedText.endTime}
                    baseX={selectedText.x}
                    baseY={selectedText.y}
                    keyframes={selectedText.keyframes}
                    onChangeKeyframes={(keyframes) =>
                      editStore.updateTextOverlayContent(selectedText.id, { keyframes })
                    }
                  />
                  <MotionTrackInspectorSection
                    kind="text"
                    overlayId={selectedText.id}
                    track={selectedText.track}
                  />
                </>
              )}
            </div>
          )}

          {/* ===== IMAGE / ELEMENT INSPECTOR ===== */}
          {selectedImage && (() => {
            const stackedDuplicates = editStore.imageOverlays.filter((other) => {
              if (other.id === selectedImage.id || other.asset) return false;
              const timeOverlap =
                other.startTime < selectedImage.endTime - 0.05 &&
                other.endTime > selectedImage.startTime + 0.05;
              if (!timeOverlap) return false;
              return (
                Math.abs(other.x - selectedImage.x) < 0.08 &&
                Math.abs(other.y - selectedImage.y) < 0.08 &&
                Math.abs(other.width - selectedImage.width) < 0.1
              );
            });
            const previewUrl =
              selectedImage.src.startsWith("data:") ||
              selectedImage.src.startsWith("blob:") ||
              selectedImage.src.startsWith("http")
                ? selectedImage.src
                : convertFileSrc(selectedImage.src);
            const resolveKeyColor = (
              mode: "auto" | "white" | "black" | "custom" = imgBgKeyMode,
              customHex: string = imgBgCustomHex
            ): [number, number, number] | undefined => {
              if (mode === "white") return [255, 255, 255];
              if (mode === "black") return [0, 0, 0];
              if (mode === "custom") return hexToRgb(customHex);
              return undefined;
            };
            const runInstantCutout = async (opts?: {
              tolerance?: number;
              interior?: boolean;
              mode?: "auto" | "white" | "black" | "custom";
              customHex?: string;
            }) => {
              setImgBgError(null);
              setRemovingImgBg("instant");
              const baseSrc = selectedImage.originalSrc ?? selectedImage.src;
              const tol = opts?.tolerance ?? selectedImage.bgTolerance ?? 34;
              const interior = opts?.interior ?? imgBgInterior;
              const targetColor = resolveKeyColor(opts?.mode, opts?.customHex);
              try {
                const res = await removeOverlayImageBackground(baseSrc, {
                  tolerance: tol,
                  removeInterior: interior,
                  targetColor,
                });
                setImgBgRemovedPct(
                  res.totalPixels > 0 ? Math.round((res.removedPixels / res.totalPixels) * 100) : 0
                );
                editStore.updateImageOverlayContent(selectedImage.id, {
                  src: res.dataUrl,
                  originalSrc: baseSrc,
                  bgTolerance: tol,
                });
              } catch (err) {
                setImgBgError(err instanceof Error ? err.message : String(err));
              } finally {
                setRemovingImgBg(null);
              }
            };
            return (
            <div className="space-y-3">
              {/* Alert if duplicate image(s) are stacked right behind this image (explains why opacity / transparency looked unchanged!) */}
              {stackedDuplicates.length > 0 && (
                <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-400/45 space-y-1.5">
                  <p className="text-[10.5px] text-amber-100 leading-snug">
                    <strong>{stackedDuplicates.length} duplicate image{stackedDuplicates.length > 1 ? "s" : ""}</strong>{" "}
                    {stackedDuplicates.length > 1 ? "are" : "is"} stacked directly behind this layer, hiding transparency &amp; opacity changes.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      for (const dup of stackedDuplicates) {
                        editStore.deleteImageOverlay(dup.id);
                      }
                    }}
                    className="w-full py-1 px-2 rounded-md bg-amber-500 hover:bg-amber-400 text-neutral-950 text-[10.5px] font-semibold transition-colors"
                  >
                    Remove {stackedDuplicates.length} Duplicate{stackedDuplicates.length > 1 ? "s" : ""} Behind
                  </button>
                </div>
              )}

              {/* Background Removal (Make Transparent) */}
              {!selectedImage.asset && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Background
                    </span>
                    {selectedImage.originalSrc && (
                      <button
                        type="button"
                        onClick={() => {
                          setImgBgError(null);
                          setImgBgRemovedPct(null);
                          editStore.updateImageOverlayContent(selectedImage.id, {
                            src: selectedImage.originalSrc!,
                            originalSrc: undefined,
                            bgTolerance: undefined,
                          });
                        }}
                        className="text-[10px] text-amber-300 hover:text-amber-200 flex items-center gap-0.5"
                      >
                        <IoRefreshOutline size={11} /> Restore
                      </button>
                    )}
                  </div>

                  {/* Live checkerboard preview so transparency & opacity are unmistakably visible */}
                  <div className="flex items-center gap-2">
                    <div
                      className="w-12 h-12 rounded-lg border border-white/15 overflow-hidden shrink-0 flex items-center justify-center p-1"
                      style={{
                        backgroundImage:
                          "linear-gradient(45deg, #27272a 25%, transparent 25%), linear-gradient(-45deg, #27272a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #27272a 75%), linear-gradient(-45deg, transparent 75%, #27272a 75%)",
                        backgroundSize: "10px 10px",
                        backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0px",
                        backgroundColor: "#3f3f46",
                      }}
                    >
                      <img
                        src={previewUrl}
                        alt=""
                        className="w-full h-full object-contain"
                        style={{ opacity: selectedImage.opacity ?? 1 }}
                      />
                    </div>
                    <div className="flex-1 grid grid-cols-1 gap-1.5">
                      <button
                        type="button"
                        disabled={removingImgBg !== null}
                        title="Instantly remove solid/colored background around logos & graphics"
                        onClick={() => void runInstantCutout()}
                        className="py-1.5 px-2 rounded-lg bg-teal-600/25 hover:bg-teal-600/35 border border-teal-400/50 text-teal-100 text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors disabled:opacity-50"
                      >
                        <IoSparklesOutline size={12} />
                        {removingImgBg === "instant" ? "Cutting…" : "Remove Bg"}
                      </button>
                      <button
                        type="button"
                        disabled={removingImgBg !== null}
                        title="AI subject cutout for photos with complex backgrounds"
                        onClick={async () => {
                          setImgBgError(null);
                          setRemovingImgBg("ai");
                          const baseSrc = selectedImage.originalSrc ?? selectedImage.src;
                          try {
                            const cutoutUrl = await removeImageBackground(baseSrc);
                            setImgBgRemovedPct(null);
                            editStore.updateImageOverlayContent(selectedImage.id, {
                              src: cutoutUrl,
                              originalSrc: baseSrc,
                            });
                          } catch (err) {
                            setImgBgError(err instanceof Error ? err.message : String(err));
                          } finally {
                            setRemovingImgBg(null);
                          }
                        }}
                        className="py-1 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-neutral-200 text-[10px] font-medium transition-colors disabled:opacity-50"
                      >
                        {removingImgBg === "ai" ? "AI Cutting…" : "AI Photo Cut"}
                      </button>
                    </div>
                  </div>

                  {/* Backdrop Key Color selector (Auto / White / Black / Custom) */}
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="text-neutral-400">Remove</span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          ["auto", "Auto"],
                          ["white", "White"],
                          ["black", "Black"],
                        ] as const
                      ).map(([mode, lbl]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setImgBgKeyMode(mode);
                            if (selectedImage.originalSrc) void runInstantCutout({ mode });
                          }}
                          className={`px-1.5 py-0.5 rounded border transition-colors ${
                            imgBgKeyMode === mode
                              ? "bg-teal-500/30 border-teal-400/70 text-teal-100"
                              : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                      <ColorInput
                        title="Pick exact background color to remove"
                        value={imgBgCustomHex}
                        onChange={(e) => {
                          const hex = e.target.value;
                          setImgBgCustomHex(hex);
                          setImgBgKeyMode("custom");
                          void runInstantCutout({ mode: "custom", customHex: hex });
                        }}
                        className={`w-4 h-4 rounded-full cursor-pointer shrink-0 ${
                          imgBgKeyMode === "custom" ? "ring-2 ring-teal-400" : "ring-1 ring-white/25"
                        }`}
                      />
                    </div>
                  </div>

                  {selectedImage.originalSrc && (
                    <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                      {imgBgRemovedPct !== null && (
                        <div className="text-[9.5px] text-teal-300">
                          Removed {imgBgRemovedPct}% backdrop → transparent PNG
                        </div>
                      )}
                      <SliderRow
                        label="Edge Sensitivity"
                        value={selectedImage.bgTolerance ?? 34}
                        min={8}
                        max={90}
                        step={2}
                        display={`${Math.round(selectedImage.bgTolerance ?? 34)}`}
                        onChange={(tol) => {
                          void runInstantCutout({ tolerance: tol });
                        }}
                      />
                      <label className="flex items-center gap-1.5 text-[10px] text-neutral-400 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={imgBgInterior}
                          onChange={(e) => {
                            const next = e.target.checked;
                            setImgBgInterior(next);
                            void runInstantCutout({ interior: next });
                          }}
                          className="accent-teal-500 rounded"
                        />
                        Also remove matching interior pockets
                      </label>
                    </div>
                  )}
                  {imgBgError && (
                    <p className="text-[10px] text-rose-300 leading-snug">{imgBgError}</p>
                  )}
                </div>
              )}

              <SliderRow
                label="Opacity"
                value={selectedImage.opacity ?? 1}
                min={0}
                max={1}
                step={0.01}
                displayScale={100}
                displayStep={1}
                unit="%"
                display={`${Math.round((selectedImage.opacity ?? 1) * 100)}%`}
                onChange={(opacity) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { opacity })
                }
              />

              {/* Precision Position & Nudge Tool */}
              <PrecisionNudgeCard
                x={selectedImage.x}
                y={selectedImage.y}
                width={selectedImage.width}
                height={selectedImage.height}
                frameWidth={(editStore.canvas ?? editor.activeClipEffects?.frame)?.width ?? 1920}
                frameHeight={(editStore.canvas ?? editor.activeClipEffects?.frame)?.height ?? 1080}
                onMove={(nx, ny) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { x: nx, y: ny })
                }
              />

              {/* Border & Corners */}
              {!selectedImage.asset && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Border & Corners
                    </span>
                    <div className="flex items-center gap-1">
                      {(
                        [
                          ["Square", 0],
                          ["Rounded", 0.025],
                          ["Pill", 0.5],
                        ] as const
                      ).map(([lbl, rVal]) => {
                        const cur = selectedImage.cornerRadius ?? 0;
                        const active =
                          rVal === 0
                            ? cur < 0.004
                            : rVal >= 0.4
                              ? cur >= 0.2
                              : cur >= 0.004 && cur < 0.2;
                        return (
                          <button
                            key={lbl}
                            type="button"
                            onClick={() =>
                              editStore.updateImageOverlayContent(selectedImage.id, {
                                cornerRadius: rVal,
                              })
                            }
                            className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium border transition-colors ${
                              active
                                ? "bg-teal-500/30 border-teal-400/70 text-teal-100"
                                : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                            }`}
                          >
                            {lbl}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <SliderRow
                    label="Corner Radius"
                    value={selectedImage.cornerRadius ?? 0}
                    min={0}
                    max={0.5}
                    step={0.005}
                    displayScale={100}
                    displayStep={1}
                    unit="%"
                    display={`${Math.round((selectedImage.cornerRadius ?? 0) * 100)}%`}
                    onChange={(cornerRadius) =>
                      editStore.updateImageOverlayContent(selectedImage.id, { cornerRadius })
                    }
                  />

                  {/* Border Color Swatches + Live ColorInput */}
                  {(() => {
                    const activeBorderHex = selectedImage.borderColor ?? null;
                    const palette = getStageSwatches().slice(0, 5);
                    const isCustom =
                      !!activeBorderHex &&
                      !palette.some((p) => p.toLowerCase() === activeBorderHex.toLowerCase());
                    const ringCls = (active: boolean) =>
                      active
                        ? "ring-2 ring-teal-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                        : "ring-1 ring-white/25 hover:scale-110";
                    return (
                      <div className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-neutral-400">Border Color</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            title="No border"
                            onClick={() =>
                              editStore.updateImageOverlayContent(selectedImage.id, {
                                borderColor: undefined,
                                borderWidth: undefined,
                              })
                            }
                            className={`w-4 h-4 rounded-full transition-transform ${ringCls(!activeBorderHex)}`}
                            style={{
                              background:
                                "linear-gradient(135deg, transparent 44%, #f87171 44%, #f87171 56%, transparent 56%), rgba(255,255,255,0.06)",
                            }}
                          />
                          {palette.map((hex) => {
                            const isActive =
                              !!activeBorderHex && hex.toLowerCase() === activeBorderHex.toLowerCase();
                            return (
                              <button
                                key={hex}
                                type="button"
                                title={`Border color ${hex}`}
                                onClick={() =>
                                  editStore.updateImageOverlayContent(selectedImage.id, {
                                    borderColor: hex,
                                    borderWidth: selectedImage.borderWidth ?? 4 / 1080,
                                  })
                                }
                                className={`w-4 h-4 rounded-full transition-transform ${ringCls(isActive)}`}
                                style={{ backgroundColor: hex }}
                              />
                            );
                          })}
                          <ColorInput
                            title={
                              isCustom && activeBorderHex
                                ? `Custom border (${activeBorderHex})`
                                : "Pick any border color"
                            }
                            value={activeBorderHex ?? "#ffffff"}
                            onChange={(e) =>
                              editStore.updateImageOverlayContent(selectedImage.id, {
                                borderColor: e.target.value,
                                borderWidth: selectedImage.borderWidth ?? 4 / 1080,
                              })
                            }
                            style={
                              isCustom
                                ? undefined
                                : {
                                    background:
                                      "conic-gradient(#ef4444, #facc15, #22c55e, #22d3ee, #3b82f6, #a855f7, #ec4899, #ef4444)",
                                  }
                            }
                            className={`w-4 h-4 rounded-full cursor-pointer shrink-0 transition-transform ${ringCls(isCustom)}`}
                          />
                        </div>
                      </div>
                    );
                  })()}

                  <SliderRow
                    label="Border Width"
                    value={
                      selectedImage.borderColor
                        ? Math.round((selectedImage.borderWidth ?? 3 / 1080) * 1080)
                        : 0
                    }
                    min={0}
                    max={36}
                    step={1}
                    displayScale={1}
                    displayStep={1}
                    unit="px"
                    display={`${
                      selectedImage.borderColor
                        ? Math.round((selectedImage.borderWidth ?? 3 / 1080) * 1080)
                        : 0
                    }px`}
                    onChange={(px) => {
                      if (px <= 0) {
                        editStore.updateImageOverlayContent(selectedImage.id, {
                          borderColor: undefined,
                          borderWidth: undefined,
                        });
                      } else {
                        editStore.updateImageOverlayContent(selectedImage.id, {
                          borderColor: selectedImage.borderColor ?? "#ffffff",
                          borderWidth: px / 1080,
                        });
                      }
                    }}
                  />

                  <div className="flex items-center justify-between pt-0.5">
                    <span className="text-[10.5px] text-neutral-400">Drop Shadow</span>
                    <button
                      type="button"
                      onClick={() =>
                        editStore.updateImageOverlayContent(selectedImage.id, {
                          shadow: !selectedImage.shadow,
                        })
                      }
                      className={`px-2 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                        selectedImage.shadow
                          ? "bg-teal-500/25 border-teal-400/70 text-teal-100"
                          : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                      }`}
                    >
                      {selectedImage.shadow ? "On" : "Off"}
                    </button>
                  </div>
                </div>
              )}

              <SliderRow
                label="Rotation"
                value={selectedImage.rotation ?? 0}
                min={-180}
                max={180}
                step={1}
                displayScale={1}
                displayStep={1}
                unit="°"
                display={`${Math.round(selectedImage.rotation ?? 0)}°`}
                onChange={(rotation) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { rotation })
                }
              />

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    editStore.updateImageOverlayContent(selectedImage.id, {
                      flipHorizontal: !selectedImage.flipHorizontal,
                    })
                  }
                  className={`py-1.5 rounded-lg border text-[10.5px] font-medium transition-colors ${
                    selectedImage.flipHorizontal
                      ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-300"
                  }`}
                >
                  Flip Horizontal
                </button>
                <button
                  type="button"
                  onClick={() =>
                    editStore.updateImageOverlayContent(selectedImage.id, {
                      flipVertical: !selectedImage.flipVertical,
                    })
                  }
                  className={`py-1.5 rounded-lg border text-[10.5px] font-medium transition-colors ${
                    selectedImage.flipVertical
                      ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-300"
                  }`}
                >
                  Flip Vertical
                </button>
              </div>

              <KeyframeInspectorSection
                startTime={selectedImage.startTime}
                endTime={selectedImage.endTime}
                baseX={selectedImage.x}
                baseY={selectedImage.y}
                keyframes={selectedImage.keyframes}
                onChangeKeyframes={(keyframes) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { keyframes })
                }
              />
              <MotionTrackInspectorSection
                kind="image"
                overlayId={selectedImage.id}
                track={selectedImage.track}
              />
            </div>
            );
          })()}

          {/* ===== BLUR INSPECTOR ===== */}
          {selectedBlur && (
            <div className="space-y-3">
              <SliderRow
                label="Blur Strength"
                value={selectedBlur.intensity}
                min={0.1}
                max={1}
                step={0.05}
                display={`${Math.round(selectedBlur.intensity * 100)}%`}
                onChange={(intensity) =>
                  editStore.updateBlurOverlayContent(selectedBlur.id, { intensity })
                }
              />
              <div className="grid grid-cols-2 gap-1.5">
                {(["rectangle", "ellipse"] as const).map((shape) => (
                  <button
                    key={shape}
                    type="button"
                    onClick={() => editStore.updateBlurOverlayContent(selectedBlur.id, { shape })}
                    className={`py-1.5 rounded-lg text-[11px] capitalize border ${
                      (selectedBlur.shape ?? "rectangle") === shape
                        ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                        : "bg-white/[0.04] border-white/10 text-neutral-300"
                    }`}
                  >
                    {shape}
                  </button>
                ))}
              </div>
              <KeyframeInspectorSection
                startTime={selectedBlur.startTime}
                endTime={selectedBlur.endTime}
                baseX={selectedBlur.x}
                baseY={selectedBlur.y}
                keyframes={selectedBlur.keyframes}
                supportsScaleOpacity={false}
                onChangeKeyframes={(keyframes) =>
                  editStore.updateBlurOverlayContent(selectedBlur.id, { keyframes })
                }
              />
              <MotionTrackInspectorSection
                kind="blur"
                overlayId={selectedBlur.id}
                track={selectedBlur.track}
                supportsScale={false}
                supportsRotation={false}
              />
            </div>
          )}

          {/* ===== PIP / VIDEO LAYER INSPECTOR ===== */}
          {selectedPip && (
            <div className="space-y-3">
              <SliderRow
                label="Opacity"
                value={selectedPip.opacity ?? 1}
                min={0}
                max={1}
                step={0.02}
                display={`${Math.round((selectedPip.opacity ?? 1) * 100)}%`}
                onChange={(opacity) =>
                  editStore.updatePipOverlayContent(selectedPip.id, { opacity })
                }
              />
              <SliderRow
                label="Layer Volume"
                value={selectedPip.volume ?? 1}
                min={0}
                max={2}
                step={0.05}
                display={`${Math.round((selectedPip.volume ?? 1) * 100)}%`}
                onChange={(volume) =>
                  editStore.updatePipOverlayContent(selectedPip.id, { volume })
                }
              />
              <button
                type="button"
                onClick={() =>
                  editStore.updatePipOverlayContent(selectedPip.id, { muted: !selectedPip.muted })
                }
                className="w-full py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px]"
              >
                {selectedPip.muted ? "Unmute Layer Audio" : "Mute Layer Audio"}
              </button>
              <KeyframeInspectorSection
                startTime={selectedPip.startTime}
                endTime={selectedPip.endTime}
                baseX={selectedPip.x}
                baseY={selectedPip.y}
                keyframes={selectedPip.keyframes}
                onChangeKeyframes={(keyframes) =>
                  editStore.updatePipOverlayContent(selectedPip.id, { keyframes })
                }
              />
              <MotionTrackInspectorSection
                kind="pip"
                overlayId={selectedPip.id}
                track={selectedPip.motionTrack}
              />
            </div>
          )}

          {/* ===== AUDIO OVERLAY INSPECTOR ===== */}
          {selectedAudio && (
            <div className="space-y-3">
              <div className="text-[11px] text-neutral-300 truncate">
                {selectedAudio.label || selectedAudio.src.split(/[\\/]/).pop()}
              </div>
              <SliderRow
                label="Volume"
                value={selectedAudio.volume}
                min={0}
                max={2}
                step={0.05}
                display={`${Math.round(selectedAudio.volume * 100)}%`}
                onChange={(volume) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { volume })
                }
              />
              <SliderRow
                label="Fade In"
                value={selectedAudio.fadeInSec ?? 0}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudio.fadeInSec ?? 0).toFixed(1)}s`}
                onChange={(fadeInSec) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { fadeInSec })
                }
              />
              <SliderRow
                label="Fade Out"
                value={selectedAudio.fadeOutSec ?? 0}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudio.fadeOutSec ?? 0).toFixed(1)}s`}
                onChange={(fadeOutSec) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { fadeOutSec })
                }
              />
              <button
                type="button"
                onClick={() =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, {
                    duckUnderSpeech: !selectedAudio.duckUnderSpeech,
                  })
                }
                className={`w-full py-1.5 rounded-lg border text-[11px] font-medium ${
                  selectedAudio.duckUnderSpeech
                    ? "bg-emerald-600/25 border-emerald-400/60 text-emerald-100"
                    : "bg-white/[0.04] border-white/10 text-neutral-300"
                }`}
              >
                {selectedAudio.duckUnderSpeech
                  ? "Auto-Duck Under Speech: ON"
                  : "Auto-Duck Under Speech: OFF"}
              </button>
            </div>
          )}

          {/* ===== ADJUSTMENT LAYER INSPECTOR ===== */}
          {selectedAdjustment && (
            <div className="space-y-2.5">
              <div className="text-[11px] text-neutral-300">
                {selectedAdjustment.name || "Adjustment Layer"}
              </div>
              <p className="text-[10.5px] text-neutral-400 leading-relaxed">
                Grades and blurs all tracks beneath it from{" "}
                <span className="font-mono text-neutral-200">
                  {selectedAdjustment.startTime.toFixed(1)}s
                </span>{" "}
                to{" "}
                <span className="font-mono text-neutral-200">
                  {selectedAdjustment.endTime.toFixed(1)}s
                </span>
                .
              </p>
              <MotionTrackInspectorSection
                kind="adjustment"
                overlayId={selectedAdjustment.id}
                track={selectedAdjustment.region?.track}
                supportsScale={false}
                supportsRotation={false}
                disabledReason={
                  selectedAdjustment.region
                    ? undefined
                    : "Limit this adjustment layer to a region first to track a moving object."
                }
              />
            </div>
          )}

          {/* ===== STAGE SCENE INSPECTOR (LIVE EDITABLE) ===== */}
          {selectedScene && (
            <div className="space-y-3">
              {/* Switch between Quick Edit and Full Stage Studio + Loop Current Scene button */}
              <div className="flex items-center gap-1.5">
                <div className="flex-1 grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setSceneTab("quick")}
                    className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                      sceneTab === "quick"
                        ? "bg-teal-600/30 text-teal-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    Quick Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setSceneTab("stage")}
                    className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                      sceneTab === "stage"
                        ? "bg-teal-600/30 text-teal-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    Stage Studio
                  </button>
                </div>
                <button
                  type="button"
                  title={
                    loopingSceneId === selectedScene.id
                      ? "Stop looping this scene"
                      : "Play & loop just this scene on repeat"
                  }
                  onClick={async () => {
                    if (loopingSceneId === selectedScene.id) {
                      setLoopingSceneId(null);
                      await commandBus.dispatch({ type: "transport.pause" }, "inspector");
                      return;
                    }
                    setLoopingSceneId(selectedScene.id);
                    await commandBus.dispatch(
                      { type: "transport.seek", outputTime: selectedScene.startTime },
                      "inspector"
                    );
                    await commandBus.dispatch({ type: "transport.play" }, "inspector");
                  }}
                  className={`shrink-0 px-2 py-1.5 rounded-lg text-[10.5px] font-medium flex items-center gap-1 border transition-colors ${
                    loopingSceneId === selectedScene.id
                      ? "bg-teal-600 border-teal-400 text-white"
                      : "bg-white/[0.05] hover:bg-white/[0.1] border-white/10 text-neutral-200"
                  }`}
                >
                  {loopingSceneId === selectedScene.id ? (
                    <>
                      <IoStopOutline size={12} /> Stop
                    </>
                  ) : (
                    <>
                      <IoPlayOutline size={12} /> Loop
                    </>
                  )}
                </button>
              </div>

              {/* Show active Clip Visual FX (e.g. RGB split, Echo) on inline Stage Scene clips with 1-click removal */}
              {(() => {
                const sceneClip = editStore.clips.find((c) => c.sceneId === selectedScene.id);
                const clipsWithFx = editStore.clips.filter((c) => c.fx && c.fx.intensity > 0);
                const activeFx = sceneClip?.fx && sceneClip.fx.intensity > 0 ? sceneClip.fx : null;
                if (!activeFx && clipsWithFx.length === 0) return null;
                const fxMeta = activeFx ? CLIP_FX.find((f) => f.value === activeFx.kind) : null;
                return (
                  <div className="p-2 rounded-xl bg-purple-500/12 border border-purple-400/35 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-medium text-purple-100 truncate">
                        {activeFx
                          ? `Clip FX: ${fxMeta?.label ?? activeFx.kind} (${Math.round(activeFx.intensity * 100)}%)`
                          : `Clip FX active on ${clipsWithFx.length} clip${clipsWithFx.length === 1 ? "" : "s"}`}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {activeFx && sceneClip && (
                          <button
                            type="button"
                            onClick={() => editStore.updateClipsEffects([sceneClip.id], { fx: undefined })}
                            className="px-2 py-0.5 rounded-md bg-purple-500/25 hover:bg-purple-500/40 border border-purple-300/40 text-purple-50 text-[10px] font-medium transition-colors"
                          >
                            Remove FX
                          </button>
                        )}
                        {clipsWithFx.length > (activeFx ? 1 : 0) && (
                          <button
                            type="button"
                            onClick={() =>
                              editStore.updateClipsEffects(
                                clipsWithFx.map((c) => c.id),
                                { fx: undefined }
                              )
                            }
                            className="px-2 py-0.5 rounded-md bg-rose-500/25 hover:bg-rose-500/40 border border-rose-300/40 text-rose-100 text-[10px] font-medium transition-colors"
                          >
                            Clear All ({clipsWithFx.length})
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Portal mount for StageDockedPanel (kept mounted while scene is selected so StageLayer never falls back to floating over the video) */}
              <div
                ref={editor.setScenePanelHost}
                className={sceneTab === "stage" ? "space-y-3" : "hidden"}
              />

              {sceneTab === "quick" && (
                <>
              {/* Scene Name & Backdrop Color */}
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                <div className="flex items-end gap-1.5">
                  <label className="flex-1 min-w-0 block space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-neutral-400">
                      Scene Name
                    </span>
                    <input
                      type="text"
                      value={selectedScene.name ?? ""}
                      onChange={(e) =>
                        editStore.updateScene(selectedScene.id, (sc) => ({
                          ...sc,
                          name: e.target.value,
                        }))
                      }
                      placeholder="Motion Scene"
                      className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/15 text-[11px] text-white focus:outline-none focus:border-teal-400"
                    />
                  </label>
                  <button
                    type="button"
                    title="Save this scene with a live thumbnail into Studio → Scenes → My Templates"
                    onClick={() => {
                      const thumb = captureStageThumbnail();
                      saveUserSceneTemplate(
                        selectedScene.name?.trim() || "Custom Scene",
                        selectedScene,
                        thumb
                      );
                      setSavedTplFlash(true);
                      window.setTimeout(() => setSavedTplFlash(false), 1800);
                    }}
                    className={`shrink-0 h-[26px] px-2 rounded-md border text-[10px] font-medium flex items-center gap-1 transition-colors ${
                      savedTplFlash
                        ? "bg-emerald-500/25 border-emerald-400/70 text-emerald-200"
                        : "bg-white/[0.05] hover:bg-teal-500/20 border-white/15 hover:border-teal-400/60 text-neutral-200"
                    }`}
                  >
                    {savedTplFlash ? (
                      <>
                        <IoCheckmarkOutline size={12} /> Saved
                      </>
                    ) : (
                      <>
                        <IoBookmarkOutline size={11} /> Save Tpl
                      </>
                    )}
                  </button>
                </div>

                {(() => {
                  const bg = selectedScene.background;
                  const isTransparent = bg.kind === "none";
                  const activeBgHex =
                    bg.kind === "color"
                      ? stageColorToHex(bg.color)
                      : bg.kind === "gradient"
                        ? stageColorToHex(bg.from)
                        : null;
                  const palette = getStageSwatches().slice(0, 5);
                  const isCustomBg =
                    !isTransparent &&
                    !!activeBgHex &&
                    !palette.some((p) => p.toLowerCase() === activeBgHex.toLowerCase());
                  const ringCls = (active: boolean) =>
                    active
                      ? "ring-2 ring-teal-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                      : "ring-1 ring-white/25 hover:scale-110";
                  return (
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-neutral-400">
                        Backdrop{" "}
                        <span className="text-[9px] text-neutral-500">
                          ({isTransparent ? "None" : bg.kind === "gradient" ? "Gradient" : "Solid"})
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        <button
                          type="button"
                          title="Transparent (no backdrop — overlays over video)"
                          onClick={() =>
                            editStore.updateScene(selectedScene.id, (sc) => ({
                              ...sc,
                              background: { kind: "none" },
                            }))
                          }
                          className={`relative w-4 h-4 rounded-full transition-transform ${ringCls(isTransparent)}`}
                          style={{
                            background:
                              "linear-gradient(135deg, transparent 44%, #f87171 44%, #f87171 56%, transparent 56%), rgba(255,255,255,0.06)",
                          }}
                        />
                        {palette.map((hex) => {
                          const isActive =
                            !isTransparent &&
                            !!activeBgHex &&
                            hex.toLowerCase() === activeBgHex.toLowerCase();
                          return (
                            <button
                              key={hex}
                              type="button"
                              title={`Set scene backdrop to ${hex}`}
                              onClick={() =>
                                editStore.updateScene(selectedScene.id, (sc) => ({
                                  ...sc,
                                  background:
                                    sc.background.kind === "gradient"
                                      ? { ...sc.background, from: hex }
                                      : { kind: "color", color: hex },
                                }))
                              }
                              className={`w-4 h-4 rounded-full transition-transform ${ringCls(isActive)}`}
                              style={{ backgroundColor: hex }}
                            />
                          );
                        })}
                        <ColorInput
                          title={
                            isCustomBg && activeBgHex
                              ? `Custom backdrop (${activeBgHex})`
                              : "Pick any custom backdrop color"
                          }
                          value={activeBgHex ?? "#0f172a"}
                          onChange={(e) => {
                            const hex = e.target.value;
                            editStore.updateScene(selectedScene.id, (sc) => ({
                              ...sc,
                              background:
                                sc.background.kind === "gradient"
                                  ? { ...sc.background, from: hex }
                                  : { kind: "color", color: hex },
                            }));
                          }}
                          style={
                            isCustomBg
                              ? undefined
                              : {
                                  background:
                                    "conic-gradient(#ef4444, #facc15, #22c55e, #22d3ee, #3b82f6, #a855f7, #ec4899, #ef4444)",
                                }
                          }
                          className={`w-4 h-4 rounded-full cursor-pointer shrink-0 transition-transform ${ringCls(isCustomBg)}`}
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* 1-Click Refit Scene to Canvas (16:9 ↔ 1:1 ↔ 9:16) */}
                {(() => {
                  const projectFrame = editStore.canvas ?? editor.activeClipEffects?.frame ?? { width: 1920, height: 1080 };
                  const projectStageWidth = stageWidthFor(projectFrame.width, projectFrame.height);
                  const needsRefit = Math.abs(selectedScene.width - projectStageWidth) > 12;
                  const mismatchedCount = editStore.scenes.filter(
                    (sc) => Math.abs(sc.width - projectStageWidth) > 12
                  ).length;
                  return (
                    <div className="pt-1.5 border-t border-white/[0.07] space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-neutral-400 flex items-center gap-1">
                          <IoResizeOutline size={12} /> Refit
                        </span>
                        <div className="flex items-center gap-1">
                          {STAGE_ASPECT_PRESETS.map((preset) => {
                            const active = Math.abs(selectedScene.width - preset.width) <= 12;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                title={`Refit scene layout & typography to ${preset.label}`}
                                onClick={() =>
                                  editStore.updateScene(selectedScene.id, (sc) =>
                                    refitSceneToWidth(sc, preset.width)
                                  )
                                }
                                className={`px-1.5 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                                  active
                                    ? "bg-teal-500/30 border-teal-400/70 text-teal-100"
                                    : "bg-white/[0.05] hover:bg-white/[0.12] border-white/10 text-neutral-300"
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      {needsRefit && (
                        <div className="flex gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              editStore.updateScene(selectedScene.id, (sc) =>
                                refitSceneToWidth(sc, projectStageWidth)
                              )
                            }
                            className="flex-1 py-1 px-2 rounded-md bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/45 text-[10px] font-semibold text-teal-100 transition-colors"
                          >
                            Refit to {aspectLabel(projectFrame.width, projectFrame.height)}
                          </button>
                          {mismatchedCount > 1 && (
                            <button
                              type="button"
                              title={`Refit all ${mismatchedCount} scenes to match the project canvas`}
                              onClick={() => {
                                for (const sc of editStore.scenes) {
                                  if (Math.abs(sc.width - projectStageWidth) > 12) {
                                    editStore.updateScene(sc.id, (cur) =>
                                      refitSceneToWidth(cur, projectStageWidth)
                                    );
                                  }
                                }
                              }}
                              className="shrink-0 py-1 px-2 rounded-md bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-[10px] font-medium text-neutral-200 transition-colors"
                            >
                              All ({mismatchedCount})
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Jump Between Beats + Choreography Controls (Play Beat, Reorder ◀/▶, Duplicate, Add) */}
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Beats ({selectedScene.beats.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      title={`Play from start of Beat ${activeSceneBeat + 1}`}
                      onClick={async () => {
                        const startAt =
                          selectedScene.startTime + (beatStarts(selectedScene)[activeSceneBeat] ?? 0);
                        await commandBus.dispatch(
                          { type: "transport.seek", outputTime: startAt },
                          "inspector"
                        );
                        await commandBus.dispatch({ type: "transport.play" }, "inspector");
                      }}
                      className="px-1.5 py-0.5 rounded bg-teal-500/20 hover:bg-teal-500/35 border border-teal-400/45 text-[10px] font-medium text-teal-100 flex items-center gap-0.5 transition-colors"
                    >
                      <IoPlayOutline size={10} /> Play Beat
                    </button>
                    <select
                      value={selectedScene.spring}
                      onChange={(e) =>
                        editStore.updateScene(selectedScene.id, (sc) => ({
                          ...sc,
                          spring: e.target.value as typeof sc.spring,
                        }))
                      }
                      className="px-1.5 py-0.5 rounded bg-black/50 border border-white/15 text-[10px] text-neutral-200"
                      title="Animation feel"
                    >
                      <option value="smooth">Smooth</option>
                      <option value="snappy">Snappy</option>
                      <option value="bouncy">Bouncy</option>
                      <option value="gentle">Gentle</option>
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {selectedScene.beats.map((b, idx) => {
                    const offset = selectedScene.beats
                      .slice(0, idx)
                      .reduce((sum, prev) => sum + prev.hold, 0);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() =>
                          void commandBus.dispatch(
                            {
                              type: "transport.seek",
                              outputTime: selectedScene.startTime + offset + Math.min(0.45, b.hold * 0.5),
                            },
                            "inspector"
                          )
                        }
                        className={`px-2 py-1 rounded-md border text-[10px] tabular-nums transition-colors ${
                          idx === activeSceneBeat
                            ? "bg-teal-500/30 border-teal-400/70 text-teal-100 font-semibold"
                            : "bg-white/[0.06] hover:bg-teal-500/20 border-white/10 text-neutral-200"
                        }`}
                      >
                        Beat {idx + 1} · {b.hold.toFixed(1)}s
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1 pt-0.5">
                  <button
                    type="button"
                    disabled={activeSceneBeat <= 0}
                    title="Move active beat earlier"
                    onClick={() => {
                      const moved = reorderBeat(selectedScene, activeSceneBeat, activeSceneBeat - 1);
                      editStore.updateScene(selectedScene.id, () => moved.scene);
                      requestAnimationFrame(() =>
                        void commandBus.dispatch(
                          { type: "transport.seek", outputTime: beatRestTime(moved.scene, moved.index) },
                          "inspector"
                        )
                      );
                    }}
                    className="px-1.5 py-1 rounded bg-white/[0.05] hover:bg-white/[0.12] disabled:opacity-35 border border-white/10 text-[10px] text-neutral-200 flex items-center gap-0.5"
                  >
                    <IoChevronBack size={11} />
                  </button>
                  <button
                    type="button"
                    disabled={activeSceneBeat >= selectedScene.beats.length - 1}
                    title="Move active beat later"
                    onClick={() => {
                      const moved = reorderBeat(selectedScene, activeSceneBeat, activeSceneBeat + 1);
                      editStore.updateScene(selectedScene.id, () => moved.scene);
                      requestAnimationFrame(() =>
                        void commandBus.dispatch(
                          { type: "transport.seek", outputTime: beatRestTime(moved.scene, moved.index) },
                          "inspector"
                        )
                      );
                    }}
                    className="px-1.5 py-1 rounded bg-white/[0.05] hover:bg-white/[0.12] disabled:opacity-35 border border-white/10 text-[10px] text-neutral-200 flex items-center gap-0.5"
                  >
                    <IoChevronForward size={11} />
                  </button>
                  <button
                    type="button"
                    title="Duplicate active beat right after it"
                    onClick={() => {
                      const dup = duplicateBeat(selectedScene, activeSceneBeat);
                      editStore.updateScene(selectedScene.id, () => dup.scene);
                      requestAnimationFrame(() =>
                        requestAnimationFrame(() =>
                          void commandBus.dispatch(
                            { type: "transport.seek", outputTime: beatRestTime(dup.scene, dup.index) },
                            "inspector"
                          )
                        )
                      );
                    }}
                    className="flex-1 py-1 px-1.5 rounded bg-white/[0.05] hover:bg-white/[0.12] border border-white/10 text-[10px] text-neutral-200 flex items-center justify-center gap-1"
                  >
                    <IoCopyOutline size={11} /> Duplicate
                  </button>
                  <button
                    type="button"
                    title="Add a new beat after the active beat"
                    onClick={() => {
                      const added = addBeat(selectedScene, activeSceneBeat);
                      editStore.updateScene(selectedScene.id, () => added.scene);
                      requestAnimationFrame(() =>
                        requestAnimationFrame(() =>
                          void commandBus.dispatch(
                            { type: "transport.seek", outputTime: beatRestTime(added.scene, added.index) },
                            "inspector"
                          )
                        )
                      );
                    }}
                    className="flex-1 py-1 px-1.5 rounded bg-white/[0.05] hover:bg-teal-500/20 border border-white/10 hover:border-teal-400/50 text-[10px] text-neutral-200 flex items-center justify-center gap-1"
                  >
                    <IoAddOutline size={12} /> Beat
                  </button>
                </div>
              </div>

              {/* Live Editable Text Elements */}
              {selectedScene.elements.some((el) => el.kind === "text") && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                    Text Elements (Live Edit)
                  </span>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                    {selectedScene.elements
                      .filter((el) => el.kind === "text")
                      .map((el) => {
                        const isElSelected = editor.selectedSceneElementIds.includes(el.id);
                        const liveProps = elementInBeat(selectedScene, activeSceneBeat, el.id) ?? el.props;
                        const focusElementOnCanvas = () => {
                          if (selection?.kind !== "scene" || selection.id !== selectedScene.id) {
                            editor.setSelectedSceneId(selectedScene.id);
                          }
                          editor.setSelectedSceneElementId(el.id);
                          // If this text is hidden at the current beat (e.g. reveals in a later beat), seek to the first beat where it's visible so its selection box is live on screen.
                          const firstVisibleBeat = selectedScene.beats.findIndex((_, bIdx) => {
                            const props = elementInBeat(selectedScene, bIdx, el.id);
                            return !!props && (props.opacity ?? 1) > 0.05;
                          });
                          if (firstVisibleBeat >= 0) {
                            const playhead = getSnapshot().playheadTime;
                            const localT = playhead - selectedScene.startTime;
                            const totalDur = sceneDuration(selectedScene);
                            let curBeat = 0;
                            let acc = 0;
                            for (let bi = 0; bi < selectedScene.beats.length; bi++) {
                              acc += selectedScene.beats[bi].hold;
                              if (localT < acc) {
                                curBeat = bi;
                                break;
                              }
                              curBeat = bi;
                            }
                            const curProps = elementInBeat(selectedScene, curBeat, el.id);
                            const visibleNow =
                              localT >= 0 &&
                              localT <= totalDur &&
                              !!curProps &&
                              (curProps.opacity ?? 1) > 0.05;
                            if (!visibleNow) {
                              const offset = selectedScene.beats
                                .slice(0, firstVisibleBeat)
                                .reduce((sum, prev) => sum + prev.hold, 0);
                              const hold = selectedScene.beats[firstVisibleBeat]?.hold ?? 1;
                              void commandBus.dispatch(
                                {
                                  type: "transport.seek",
                                  outputTime:
                                    selectedScene.startTime + offset + Math.min(0.55, hold * 0.6),
                                },
                                "inspector"
                              );
                            }
                          }
                        };
                        return (
                        <div
                          key={el.id}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                              editor.toggleSceneElementId(el.id);
                              return;
                            }
                            focusElementOnCanvas();
                          }}
                          className={`space-y-0.5 rounded-lg p-1 -mx-1 transition-colors ${
                            isElSelected ? "bg-sky-500/15 ring-1 ring-sky-400/50" : ""
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[9.5px] text-neutral-400">
                            <span className={`truncate ${isElSelected ? "text-sky-200 font-medium" : ""}`}>
                              {el.name || "Text"}
                            </span>
                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-0.5" title={`Text color (Beat ${activeSceneBeat + 1})`}>
                                <span className="text-[8.5px] text-neutral-500">A</span>
                                <ColorInput
                                  value={stageColorToHex(liveProps.color) ?? "#ffffff"}
                                  onClick={focusElementOnCanvas}
                                  onChange={(e) => {
                                    const color = e.target.value;
                                    editStore.updateScene(selectedScene.id, (sc) => {
                                      // Update element base & clear conflicting beat overrides so Quick Edit applies cleanly across the scene.
                                      const cleared = {
                                        ...sc,
                                        beats: sc.beats.map((bt) => {
                                          const ch = bt.changes[el.id];
                                          if (!ch || !("color" in ch)) return bt;
                                          const { color: _drop, ...rest } = ch;
                                          const nextChanges = { ...bt.changes };
                                          if (Object.keys(rest).length > 0) nextChanges[el.id] = rest;
                                          else delete nextChanges[el.id];
                                          return { ...bt, changes: nextChanges };
                                        }),
                                      };
                                      return setElementProps(cleared, 0, el.id, { color });
                                    });
                                  }}
                                  className="w-3.5 h-3.5 rounded-sm ring-1 ring-white/30 cursor-pointer"
                                />
                              </div>
                              <div
                                className="flex items-center gap-0.5"
                                title={
                                  el.textLook?.backgroundColor
                                    ? `Button / pill fill (${el.textLook.backgroundColor})`
                                    : "No background — click to add button / pill fill"
                                }
                              >
                                <span className="text-[8.5px] text-neutral-500">Bg</span>
                                {(() => {
                                  const bgHex = stageColorToHex(el.textLook?.backgroundColor);
                                  return (
                                    <ColorInput
                                      value={bgHex ?? "#0f172a"}
                                      onClick={focusElementOnCanvas}
                                      onChange={(e) => {
                                        const bg = e.target.value;
                                        editStore.updateScene(selectedScene.id, (sc) => ({
                                          ...sc,
                                          elements: sc.elements.map((item) =>
                                            item.id === el.id
                                              ? {
                                                  ...item,
                                                  textLook: {
                                                    ...(item.textLook ?? { fontSize: 44 }),
                                                    backgroundColor: bg,
                                                    cornerStyle: item.textLook?.cornerStyle ?? "pill",
                                                    paddingX: item.textLook?.paddingX ?? 24,
                                                    paddingY: item.textLook?.paddingY ?? 12,
                                                  },
                                                }
                                              : item
                                          ),
                                        }));
                                      }}
                                      style={
                                        bgHex
                                          ? undefined
                                          : {
                                              background:
                                                "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.05)",
                                            }
                                      }
                                      className={`w-3.5 h-3.5 rounded-sm cursor-pointer ${
                                        bgHex ? "ring-1 ring-teal-400/70" : "ring-1 ring-white/25"
                                      }`}
                                    />
                                  );
                                })()}
                              </div>
                              {el.textLook?.backgroundColor && (
                                <button
                                  type="button"
                                  title="Clear button background"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    editStore.updateScene(selectedScene.id, (sc) => ({
                                      ...sc,
                                      elements: sc.elements.map((item) =>
                                        item.id === el.id && item.textLook
                                          ? {
                                              ...item,
                                              textLook: {
                                                ...item.textLook,
                                                backgroundColor: undefined,
                                                boxGradient: undefined,
                                                boxStroke: undefined,
                                                boxShadow: undefined,
                                              },
                                            }
                                          : item
                                      ),
                                    }));
                                  }}
                                  className="text-[9px] text-neutral-500 hover:text-white px-0.5"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>
                          <input
                            type="text"
                            value={liveProps.text ?? ""}
                            onFocus={focusElementOnCanvas}
                            onChange={(e) => {
                              const text = e.target.value;
                              editStore.updateScene(selectedScene.id, (sc) =>
                                setElementProps(sc, activeSceneBeat, el.id, { text })
                              );
                            }}
                            className={`w-full px-2 py-1 rounded-md bg-black/45 border text-[11px] text-white focus:outline-none ${
                              isElSelected
                                ? "border-sky-400"
                                : "border-white/15 focus:border-teal-400"
                            }`}
                          />
                        </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Quick Shapes & Cards Fill (recolor cards / buttons without leaving Quick Edit) */}
              {selectedScene.elements.some((el) => el.kind === "shape") && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                    Shapes &amp; Cards (Fill)
                  </span>
                  <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                    {selectedScene.elements
                      .filter((el) => el.kind === "shape")
                      .map((el) => {
                        const isElSelected = editor.selectedSceneElementIds.includes(el.id);
                        const liveShape = elementInBeat(selectedScene, activeSceneBeat, el.id) ?? el.props;
                        const fillHex = stageColorToHex(liveShape.color);
                        return (
                          <div
                            key={el.id}
                            onClick={(e) => {
                              if (e.ctrlKey || e.metaKey || e.shiftKey) {
                                editor.toggleSceneElementId(el.id);
                                return;
                              }
                              editor.setSelectedSceneElementId(el.id);
                            }}
                            className={`flex items-center justify-between gap-2 px-1.5 py-1 rounded-md cursor-pointer transition-colors ${
                              isElSelected
                                ? "bg-sky-500/15 ring-1 ring-sky-400/50 text-sky-100"
                                : "hover:bg-white/[0.05] text-neutral-300"
                            }`}
                          >
                            <span className="text-[10.5px] truncate">{el.name || "Shape"}</span>
                            <div onClick={(e) => e.stopPropagation()} className="shrink-0">
                              <ColorInput
                                title={fillHex ? `Shape / card fill (${fillHex})` : "No fill — click to pick fill color"}
                                value={fillHex ?? "#0f172a"}
                                onClick={() => editor.setSelectedSceneElementId(el.id)}
                                onChange={(e) => {
                                  const color = e.target.value;
                                  editStore.updateScene(selectedScene.id, (sc) => {
                                    const cleared = {
                                      ...sc,
                                      beats: sc.beats.map((bt) => {
                                        const ch = bt.changes[el.id];
                                        if (!ch || !("color" in ch)) return bt;
                                        const { color: _drop, ...rest } = ch;
                                        const nextChanges = { ...bt.changes };
                                        if (Object.keys(rest).length > 0) nextChanges[el.id] = rest;
                                        else delete nextChanges[el.id];
                                        return { ...bt, changes: nextChanges };
                                      }),
                                    };
                                    return setElementProps(cleared, 0, el.id, { color });
                                  });
                                }}
                                style={
                                  fillHex
                                    ? undefined
                                    : {
                                        background:
                                          "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.05)",
                                      }
                                }
                                className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer shrink-0"
                              />
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Quick Image Swap from Project Bin */}
              {selectedScene.elements.some((el) => el.kind === "image") &&
                editStore.projectAssets.some((a) => a.kind === "image") && (
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                      Swap Images from Project Bin
                    </span>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                      {selectedScene.elements
                        .filter((el) => el.kind === "image")
                        .map((el) => {
                          const isElSelected = editor.selectedSceneElementId === el.id;
                          return (
                          <label
                            key={el.id}
                            onClick={() => editor.setSelectedSceneElementId(el.id)}
                            className={`block space-y-0.5 rounded-lg p-1 -mx-1 ${
                              isElSelected ? "bg-sky-500/15 ring-1 ring-sky-400/50" : ""
                            }`}
                          >
                            <span className={`text-[9.5px] truncate block ${isElSelected ? "text-sky-200 font-medium" : "text-neutral-400"}`}>
                              {el.name || "Image"}
                            </span>
                            <select
                              value={el.image?.src ?? ""}
                              onFocus={() => editor.setSelectedSceneElementId(el.id)}
                              onChange={(e) => {
                                const src = e.target.value;
                                if (!src) return;
                                editStore.updateScene(selectedScene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === el.id
                                      ? { ...item, image: { ...(item.image ?? { fit: "cover" }), src } }
                                      : item
                                  ),
                                }));
                              }}
                              className="w-full px-2 py-1 rounded-md bg-black/45 border border-white/15 text-[10.5px] text-neutral-200"
                            >
                              {!editStore.projectAssets.some((a) => a.path === el.image?.src) &&
                                el.image?.src && (
                                  <option value={el.image.src}>
                                    {el.image.src.split(/[\\/]/).pop()}
                                  </option>
                                )}
                              {editStore.projectAssets
                                .filter((a) => a.kind === "image")
                                .map((asset) => (
                                  <option key={asset.id} value={asset.path}>
                                    {asset.name}
                                  </option>
                                ))}
                            </select>
                          </label>
                          );
                        })}
                    </div>
                  </div>
                )}

              <p className="text-[10px] text-neutral-500 leading-snug">
                Tip: Double-click any text directly on the video canvas to edit inline, or switch to{" "}
                <span className="text-teal-300">Stage Studio</span> above for camera, beats &amp; shapes.
              </p>
                </>
              )}
            </div>
          )}

          {/* ===== PROJECT OVERVIEW (NOTHING SELECTED) ===== */}
          {!selection && snapshot && (
            <div className="space-y-3">
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-neutral-400">Format</span>
                  <button
                    type="button"
                    onClick={() =>
                      void commandBus.dispatch({ type: "panel.open", panel: "canvas" }, "inspector")
                    }
                    className="px-2 py-0.5 rounded bg-white/[0.07] hover:bg-white/[0.12] text-neutral-100 font-mono text-[10.5px]"
                  >
                    {editStore.canvas
                      ? aspectLabel(editStore.canvas.width, editStore.canvas.height)
                      : "Original"}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.clips.length}
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Clips</div>
                  </div>
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.overlays.length}
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Layers</div>
                  </div>
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.totalDuration.toFixed(1)}s
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Length</div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Quick Studio Actions
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "panel.open", panel: "studio-polish" },
                      "inspector"
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-100 text-[11px] font-medium text-left flex items-center justify-between"
                >
                  <span>1-Click Studio Polish</span>
                  <IoSparklesOutline size={14} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "panel.open", panel: "screen-style" },
                      "inspector"
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-neutral-200 text-[11px] font-medium text-left flex items-center justify-between"
                >
                  <span>Screen Style & Pointer</span>
                  <span className="text-[10px] text-neutral-400">
                    {editStore.screenStyle ? "Active" : "Off"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "shorts" }, "inspector")
                  }
                  className="w-full py-2 px-3 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 border border-purple-400/35 text-purple-100 text-[11px] font-medium text-left"
                >
                  Make It a Short (9:16)
                </button>
              </div>

              <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "project.export" }, "inspector")
                  }
                  className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <IoDownloadOutline size={15} />
                  Export Video
                </button>
                <button
                  type="button"
                  onClick={() => {
                    editor.updateLayout({ activePage: "deliver", rightInspectorOpen: true });
                    editor.setRightTab("inspector");
                  }}
                  className="w-full py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px] text-neutral-300"
                >
                  Export Settings & Presets…
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------------- AI DIRECTOR & LOCAL MCP BRIDGE TAB ---------------- */}
      {activeRightTab === "ai" && <AiDirectorPanel />}
    </div>
  );
});

export default StudioRightInspector;
