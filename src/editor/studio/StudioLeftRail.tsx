// src/editor/studio/StudioLeftRail.tsx
// src/editor/studio/StudioLeftRail.tsx
//
// Phase A — Pro 3-Pane Studio Left Asset & FX Browser Rail.
// Surfaces Briefcast's deep editing capabilities (Media, 24 Title Looks, 30+ Transitions,
// Color Presets, 3D LUT Looks, Clip FX, Camera Motions, 14 Scenes Pro Templates, AI Voice,
// Music/SFX, Captions, Shorts, Screen Style) as visual 1-click cards wired straight into
// EditorContext + EditorCommandBus.

import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoAddCircleOutline,
  IoBookmarkOutline,
  IoColorFilterOutline,
  IoColorPaletteOutline,
  IoFilmOutline,
  IoGlobeOutline,
  IoLayersOutline,
  IoMicOutline,
  IoMusicalNotesOutline,
  IoPhonePortraitOutline,
  IoSearchOutline,
  IoSparklesOutline,
  IoSwapHorizontalOutline,
  IoTextOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
} from "react-icons/io5";
import {
  MdBlurOn,
  MdClosedCaptionOff,
  MdDragIndicator,
  MdOutlineWallpaper,
  MdViewQuilt,
} from "react-icons/md";
import { useEditor } from "../EditorContext";
import type { StudioLeftTab } from "../editorTypes";
import { TITLE_STYLES, lookPatch, type TitleStyle } from "../../utils/titleStyles";
import { titleFontStyle } from "../../utils/titleFonts";
import {
  ANIMATIONS,
  TEXT_GLOW_COLORS,
  TEXT_GRADIENTS,
  TEXT_REVEALS,
  TEXT_SHADOW_PRESETS,
} from "../../components/video/OverlayDockedPanels";
import type { OverlayAnimation, TextOverlay } from "../../utils/videoEditTypes";
import {
  COLOR_FILTER_PRESETS,
  KEN_BURNS_PRESETS,
  TRANSITION_PRESETS,
} from "../../utils/videoColorFilters";
import { GRADE_LOOKS } from "../../utils/gradeLooks";
import { CLIP_FX, DEFAULT_CLIP_FX_INTENSITY } from "../../utils/clipFx";
import { STAGE_TEMPLATES, applyTemplateToScene, stageBackgroundCss } from "../../utils/stage/stageTemplates";
import {
  UserSceneTemplate,
  applyUserSceneTemplate,
  deleteUserSceneTemplate,
  useUserSceneTemplates,
} from "../../utils/stage/stageUserTemplates";
import { beatRestTime } from "../../utils/stage/stageEditing";
import { CREATOR_MOTION_PRESETS, type CreatorMotionPreset } from "./motionPresets";
import { PROMO_LAUNCH_TEMPLATES } from "../magic/promoTemplates";
import { BrandPresetsPanel } from "./BrandPresetsPanel";
import { ProjectMediaBin } from "./ProjectMediaBin";
import { MotionTracksPanel } from "./MotionTracksPanel";
import { SubjectCutoutFxPanel } from "./SubjectCutoutFxPanel";
const CreatorMagicPanel = lazy(() => import("./CreatorMagicPanel"));
import { endStudioDrag, startStudioDrag } from "./studioDrag";
import { clipOutputDuration } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import { getFileCategory } from "../../utils/fileCategory";

interface RailTabItem {
  id: StudioLeftTab;
  label: string;
  icon: React.ReactNode;
}

const RAIL_TABS: RailTabItem[] = [
  { id: "media", label: "Media", icon: <IoFilmOutline size={18} /> },
  { id: "text", label: "Text", icon: <IoTextOutline size={18} /> },
  { id: "transitions", label: "Trans.", icon: <IoSwapHorizontalOutline size={18} /> },
  { id: "effects", label: "FX", icon: <IoColorFilterOutline size={18} /> },
  { id: "scenes", label: "Scenes", icon: <IoLayersOutline size={18} /> },
  { id: "audio", label: "Audio", icon: <IoMusicalNotesOutline size={18} /> },
  { id: "captions", label: "Tools", icon: <MdClosedCaptionOff size={18} /> },
  { id: "brand", label: "Brand", icon: <IoColorPaletteOutline size={18} /> },
];

const TRANSITION_DURATIONS = [0.3, 0.5, 0.8, 1.2];
const SCENE_CATEGORIES = ["All", "Pro", "Intro", "Explainer", "Data", "Social"] as const;

function fileStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function fmtSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = Math.floor(s % 60);
  return `${m}:${rem.toString().padStart(2, "0")}`;
}

export const StudioLeftRail: React.FC = React.memo(() => {
  const editor = useEditor();
  const { editStore, layout, setLeftTab, commandBus, selection, totalOutputDuration } = editor;
  const activeTab = layout.leftTab;

  const [query, setQuery] = useState("");
  const [textSubTab, setTextSubTab] = useState<"styles" | "animate" | "effects">("styles");
  const [transitionDuration, setTransitionDuration] = useState(0.5);
  const [sceneCategory, setSceneCategory] = useState<(typeof SCENE_CATEGORIES)[number]>("All");
  const [addingSceneId, setAddingSceneId] = useState<string | null>(null);
  const userTemplates = useUserSceneTemplates();

  const normalizedQuery = query.trim().toLowerCase();

  // Target clip(s) for 1-click Transitions / Effects / Motion cards.
  const targetClipIds = useMemo(() => {
    if (selection?.kind === "clip" && selection.ids.length > 0) return selection.ids;
    if (editor.activeClipEffects?.id) return [editor.activeClipEffects.id];
    if (editStore.clips[0]) return [editStore.clips[0].id];
    return [];
  }, [selection, editor.activeClipEffects?.id, editStore.clips]);

  const primaryTargetClip = useMemo(
    () => editStore.clips.find((c) => c.id === targetClipIds[targetClipIds.length - 1]) ?? null,
    [editStore.clips, targetClipIds]
  );

  // Clip timings for click-to-jump sequence list.
  const clipTimings = useMemo(() => {
    let cursor = 0;
    return editStore.clips.map((clip, index) => {
      const duration = clipOutputDuration(clip);
      const start = cursor;
      cursor += duration;
      return { clip, index, start, duration };
    });
  }, [editStore.clips]);

  // Smooth pointer-based drag-to-reorder for Sequence Clips (supports single & multi-select).
  const railScrollRef = useRef<HTMLDivElement>(null);
  const seqRowRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const suppressNextSeqClickRef = useRef(false);
  const pendingSeqDragRef = useRef<{
    clipId: string;
    fromIndex: number;
    movingIds: string[];
    primaryLabel: string;
    startX: number;
    startY: number;
    columnLeft: number;
    columnWidth: number;
    rowHeight: number;
    grabOffsetY: number;
  } | null>(null);

  const [seqDrag, setSeqDrag] = useState<{
    movingIds: string[];
    fromIndex: number;
    primaryLabel: string;
    columnLeft: number;
    columnWidth: number;
    rowHeight: number;
    topY: number;
    insertBefore: number;
  } | null>(null);
  const seqDragRef = useRef(seqDrag);
  seqDragRef.current = seqDrag;

  // Live insertion indicator when dragging a video/image from the Media library sidebar or OS
  // File Explorer directly onto the Sequence Clips list.
  const [mediaDropInsert, setMediaDropInsert] = useState<{
    insertBefore: number;
    label?: string;
  } | null>(null);

  const clampSeqDragTop = (clientY: number, grabOffsetY: number, rowHeight: number): number => {
    const rawTop = clientY - grabOffsetY;
    const scroller = railScrollRef.current;
    if (!scroller) return rawTop;
    const rect = scroller.getBoundingClientRect();
    return Math.max(rect.top + 2, Math.min(rect.bottom - rowHeight - 2, rawTop));
  };

  const computeSeqInsertBefore = (clientY: number): number => {
    let insertBefore = clipTimings.length;
    for (let i = 0; i < clipTimings.length; i++) {
      const el = seqRowRefs.current.get(clipTimings[i].clip.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        insertBefore = i;
        break;
      }
    }
    return insertBefore;
  };

  useEffect(() => {
    let rafId = 0;
    let lastClientY = 0;

    const tickAutoScroll = () => {
      rafId = 0;
      const active = seqDragRef.current;
      const scroller = railScrollRef.current;
      if (!active || !scroller) return;
      const rect = scroller.getBoundingClientRect();
      const edge = 38;
      let delta = 0;
      if (lastClientY < rect.top + edge) {
        delta = -Math.max(2, Math.round(((rect.top + edge - lastClientY) / edge) * 10));
      } else if (lastClientY > rect.bottom - edge) {
        delta = Math.max(2, Math.round(((lastClientY - (rect.bottom - edge)) / edge) * 10));
      }
      if (delta !== 0) {
        scroller.scrollTop += delta;
        const nextInsert = computeSeqInsertBefore(lastClientY);
        setSeqDrag((prev) => (prev && prev.insertBefore !== nextInsert ? { ...prev, insertBefore: nextInsert } : prev));
        rafId = window.requestAnimationFrame(tickAutoScroll);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      lastClientY = e.clientY;
      const pending = pendingSeqDragRef.current;
      if (pending && !seqDragRef.current) {
        const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
        if (dist < 5) return;
        suppressNextSeqClickRef.current = true;
        const insertBefore = computeSeqInsertBefore(e.clientY);
        setSeqDrag({
          movingIds: pending.movingIds,
          fromIndex: pending.fromIndex,
          primaryLabel: pending.primaryLabel,
          columnLeft: pending.columnLeft,
          columnWidth: pending.columnWidth,
          rowHeight: pending.rowHeight,
          topY: clampSeqDragTop(e.clientY, pending.grabOffsetY, pending.rowHeight),
          insertBefore,
        });
        if (!rafId) rafId = window.requestAnimationFrame(tickAutoScroll);
        return;
      }
      if (!seqDragRef.current || !pending) return;
      const insertBefore = computeSeqInsertBefore(e.clientY);
      const topY = clampSeqDragTop(e.clientY, pending.grabOffsetY, pending.rowHeight);
      setSeqDrag((prev) => (prev ? { ...prev, topY, insertBefore } : null));
      if (!rafId) rafId = window.requestAnimationFrame(tickAutoScroll);
    };

    const finishDrag = (commit: boolean) => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      const active = seqDragRef.current;
      pendingSeqDragRef.current = null;
      if (!active) return;
      setSeqDrag(null);
      if (commit) {
        if (active.movingIds.length === 1) {
          const toIndex =
            active.fromIndex < active.insertBefore ? active.insertBefore - 1 : active.insertBefore;
          if (toIndex !== active.fromIndex && toIndex >= 0 && toIndex < clipTimings.length) {
            void commandBus.dispatch(
              { type: "clip.reorder", fromIndex: active.fromIndex, toIndex },
              "ui"
            );
          }
        } else {
          editStore.reorderClips(active.movingIds, active.insertBefore);
        }
      }
      // Clear click suppression right after the browser dispatches any trailing click event.
      window.setTimeout(() => {
        suppressNextSeqClickRef.current = false;
      }, 0);
    };

    const onPointerUp = () => finishDrag(true);
    const onPointerCancel = () => finishDrag(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (seqDragRef.current || pendingSeqDragRef.current)) {
        finishDrag(false);
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipTimings, commandBus, editStore]);

  // Accept dragged video/image files from the Briefcast Media sidebar or OS File Explorer at any
  // exact position inside Sequence Clips.
  useEffect(() => {
    const onHover = (e: Event) => {
      const detail = (e as CustomEvent<{ clientY: number | null; label?: string }>).detail;
      if (!detail || detail.clientY === null) {
        setMediaDropInsert(null);
        return;
      }
      const scroller = railScrollRef.current;
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const edge = 36;
        if (detail.clientY < rect.top + edge) scroller.scrollTop -= 8;
        else if (detail.clientY > rect.bottom - edge) scroller.scrollTop += 8;
      }
      const insertBefore = computeSeqInsertBefore(detail.clientY);
      setMediaDropInsert((prev) =>
        prev && prev.insertBefore === insertBefore && prev.label === detail.label
          ? prev
          : { insertBefore, label: detail.label }
      );
    };

    const onDrop = (e: Event) => {
      const detail = (e as CustomEvent<{ paths?: string[]; clientY?: number }>).detail;
      setMediaDropInsert(null);
      if (!detail || !Array.isArray(detail.paths) || detail.paths.length === 0) return;
      const validPaths = detail.paths.filter((p) => {
        const cat = getFileCategory(p);
        return cat === "video" || cat === "image";
      });
      if (validPaths.length === 0) return;
      let insertIndex =
        typeof detail.clientY === "number"
          ? computeSeqInsertBefore(detail.clientY)
          : clipTimings.length;
      void (async () => {
        for (const sourcePath of validPaths) {
          // eslint-disable-next-line no-await-in-loop
          const res = await commandBus.dispatch(
            { type: "clip.insertPath", sourcePath, atIndex: insertIndex },
            "ui"
          );
          if (res.ok) insertIndex += 1;
        }
      })();
    };

    window.addEventListener("briefcast:seq-media-hover", onHover);
    window.addEventListener("briefcast:seq-media-drop", onDrop);
    return () => {
      window.removeEventListener("briefcast:seq-media-hover", onHover);
      window.removeEventListener("briefcast:seq-media-drop", onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipTimings, commandBus]);

  const selectedTextOverlay = useMemo(
    () =>
      selection?.kind === "text"
        ? editStore.textOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.textOverlays]
  );

  const applyToSelectedOrNewText = (
    patch: Partial<TextOverlay>,
    fallbackText = "Your Title"
  ) => {
    if (selection?.kind === "text") {
      editStore.updateTextOverlayContent(selection.id, patch);
      if (patch.animation !== undefined) {
        window.dispatchEvent(
          new CustomEvent("briefcast:preview-text-animation", { detail: patch.animation })
        );
      }
      return;
    }
    const total = Math.max(0.5, totalOutputDuration);
    const start = Math.max(0, Math.min(total - 0.1, getPlayheadOutputTime()));
    const end = Math.max(start + 0.5, Math.min(total, start + 4));
    const id = editStore.addTextOverlay(0.2, 0.4, 0.6, 0.075, start, end);
    if (id) {
      editStore.updateTextOverlayContent(id, { text: fallbackText, ...patch });
      editor.setSelectedOverlayId(id);
      editor.updateLayout({ rightInspectorOpen: true });
      editor.setRightTab("inspector");
      if (patch.animation !== undefined) {
        window.setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent("briefcast:preview-text-animation", { detail: patch.animation })
          );
        }, 60);
      }
    }
  };

  const handleApplyTitleStyle = (style: TitleStyle) => {
    applyToSelectedOrNewText(lookPatch(style.look), style.sample);
  };

  const handleApplyTransition = (type: (typeof TRANSITION_PRESETS)[number]["value"]) => {
    const previewTransitionAtClip = (clipId: string) => {
      if (editor.isPlaying) return;
      const timing = clipTimings.find((t) => t.clip.id === clipId);
      if (!timing) return;
      const dur = Math.max(0.05, Math.min(transitionDuration, timing.duration * 0.9));
      const now = getPlayheadOutputTime();
      if (now < timing.start + 0.02 || now > timing.start + dur - 0.02) {
        void commandBus.dispatch({ type: "transport.seek", outputTime: timing.start + dur * 0.42 }, "ui");
      }
    };
    // Transition-in applies to clips after index 0; if clip 0 is selected, fall back to clip 1 if present.
    const validIds = targetClipIds.filter((id) => editStore.clips[0]?.id !== id);
    if (validIds.length > 0) {
      editStore.updateClipsEffects(validIds, {
        transitionIn: { type, duration: transitionDuration },
      });
      previewTransitionAtClip(validIds[0]);
      return;
    }
    if (editStore.clips.length >= 2) {
      const secondId = editStore.clips[1].id;
      editStore.updateClipsEffects([secondId], {
        transitionIn: { type, duration: transitionDuration },
      });
      editor.setSelectedClipIds([secondId]);
      previewTransitionAtClip(secondId);
      return;
    }
    // Single-clip project: apply as intro transition cleanly and preview its midpoint.
    editStore.setEdgeTransition("intro", { type, duration: transitionDuration });
    if (!editor.isPlaying) {
      const dur = Math.max(0.05, Math.min(transitionDuration, totalOutputDuration * 0.45));
      const now = getPlayheadOutputTime();
      if (now < 0.02 || now > dur - 0.02) {
        void commandBus.dispatch({ type: "transport.seek", outputTime: dur * 0.42 }, "ui");
      }
    }
  };

  const handleInsertSceneTemplate = async (templateId: string) => {
    if (addingSceneId) return;
    setAddingSceneId(templateId);
    try {
      const frame = editor.activeClipEffects?.frame ?? { width: 1920, height: 1080 };
      const created = await editStore.addScene(getPlayheadOutputTime(), frame);
      if (created) {
        editStore.updateScene(created.id, (existing) => applyTemplateToScene(existing, templateId));
        editor.setSelectedSceneId(created.id);
      }
    } finally {
      setAddingSceneId(null);
    }
  };

  const handleInsertMotionPreset = async (preset: CreatorMotionPreset) => {
    if (addingSceneId) return;
    setAddingSceneId(preset.id);
    try {
      const frame = editStore.canvas ?? editor.activeClipEffects?.frame ?? { width: 1920, height: 1080 };
      const created = await editStore.addScene(getPlayheadOutputTime(), frame);
      if (created) {
        editStore.updateScene(created.id, (existing) => preset.build(existing));
        editor.setSelectedSceneId(created.id);
      }
    } finally {
      setAddingSceneId(null);
    }
  };

  const handleInsertUserTemplate = async (tpl: UserSceneTemplate) => {
    if (addingSceneId) return;
    setAddingSceneId(tpl.id);
    try {
      const frame = editStore.canvas ?? editor.activeClipEffects?.frame ?? { width: 1920, height: 1080 };
      const created = await editStore.addScene(getPlayheadOutputTime(), frame);
      if (created) {
        let seekTo = created.startTime;
        editStore.updateScene(created.id, (existing) => {
          const applied = applyUserSceneTemplate(existing, tpl);
          seekTo = beatRestTime(applied, 0);
          return applied;
        });
        editor.setSelectedSceneId(created.id);
        editor.updateLayout({ rightInspectorOpen: true });
        editor.setRightTab("inspector");
        void commandBus.dispatch(
          { type: "transport.seek", outputTime: seekTo },
          "ui"
        );
      }
    } finally {
      setAddingSceneId(null);
    }
  };

  const filteredUserTemplates = useMemo(
    () =>
      normalizedQuery
        ? userTemplates.filter((t) => t.name.toLowerCase().includes(normalizedQuery))
        : userTemplates,
    [userTemplates, normalizedQuery]
  );

  const filteredTitleStyles = useMemo(
    () =>
      normalizedQuery
        ? TITLE_STYLES.filter(
            (s) =>
              s.label.toLowerCase().includes(normalizedQuery) ||
              s.sample.toLowerCase().includes(normalizedQuery)
          )
        : TITLE_STYLES,
    [normalizedQuery]
  );

  const filteredTransitions = useMemo(
    () =>
      normalizedQuery
        ? TRANSITION_PRESETS.filter(
            (t) =>
              t.label.toLowerCase().includes(normalizedQuery) ||
              t.value.toLowerCase().includes(normalizedQuery)
          )
        : TRANSITION_PRESETS,
    [normalizedQuery]
  );

  const filteredScenes = useMemo(
    () =>
      STAGE_TEMPLATES.filter((t) => {
        if (sceneCategory !== "All" && t.category !== sceneCategory) return false;
        if (!normalizedQuery) return true;
        return (
          t.name.toLowerCase().includes(normalizedQuery) ||
          t.description.toLowerCase().includes(normalizedQuery) ||
          t.category.toLowerCase().includes(normalizedQuery)
        );
      }),
    [sceneCategory, normalizedQuery]
  );

  const showSearch = activeTab === "text" || activeTab === "transitions" || activeTab === "scenes";

  return (
    <div
      data-studio-dark="true"
      data-text-edit-panel=""
      onContextMenu={(e) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA") e.preventDefault();
      }}
      className="flex-1 min-h-0 flex bg-[#111114] text-neutral-200 select-none overflow-hidden"
    >
      {/* Slim Left Icon Navigation Rail */}
      <nav
        aria-label="Studio asset categories"
        className="w-[52px] shrink-0 flex flex-col items-center py-2 gap-1 bg-[#0b0b0e] border-r border-white/[0.07]"
      >
        {RAIL_TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setLeftTab(tab.id);
                setQuery("");
              }}
              className={`w-[44px] py-2 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors ${
                active
                  ? "bg-blue-600/20 text-blue-300 ring-1 ring-blue-500/40"
                  : "text-neutral-400 hover:text-white hover:bg-white/[0.06]"
              }`}
              title={tab.label}
            >
              {tab.icon}
              <span className="text-[9px] font-medium leading-none tracking-tight">
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Active Category Browser Body */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <div className="px-3 pt-2.5 pb-2 border-b border-white/[0.07] shrink-0">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">
              {RAIL_TABS.find((t) => t.id === activeTab)?.label ?? "Media"}
            </h2>
            {activeTab === "transitions" && primaryTargetClip && (
              <span className="text-[10px] text-neutral-500 truncate max-w-[120px]">
                {editStore.clips[0]?.id === primaryTargetClip.id && editStore.clips.length > 1
                  ? "Applies to Clip 2"
                  : `Clip ${editStore.clips.findIndex((c) => c.id === primaryTargetClip.id) + 1}`}
              </span>
            )}
          </div>
          {showSearch && (
            <div className="mt-2 relative">
              <IoSearchOutline
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Filter ${activeTab}…`}
                className="w-full pl-7 pr-2.5 py-1.5 rounded-md bg-white/[0.05] border border-white/10 text-[11px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-blue-500/60"
              />
            </div>
          )}
        </div>

        <div
          ref={railScrollRef}
          className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-3 overscroll-contain"
        >
          {/* ---------------- MEDIA ---------------- */}
          {activeTab === "media" && (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => void commandBus.dispatch({ type: "clip.insertFromPicker" }, "ui")}
                  className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-200 text-[11px] font-medium transition-colors"
                >
                  <IoAddCircleOutline size={15} className="shrink-0" />
                  <span className="truncate">Import Clip</span>
                </button>
                <button
                  type="button"
                  onClick={() => editor.toggleCanvasMode("place-image")}
                  className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-[11px] font-medium transition-colors ${
                    editor.isPlacingImage
                      ? "bg-emerald-600/30 border-emerald-400/50 text-emerald-100"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                  }`}
                >
                  <IoAddCircleOutline size={15} className="shrink-0" />
                  <span className="truncate">Image Layer</span>
                </button>
                <button
                  type="button"
                  onClick={() => editor.toggleCanvasMode("place-pip")}
                  className={`flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-[11px] font-medium transition-colors ${
                    editor.isPlacingPip
                      ? "bg-emerald-600/30 border-emerald-400/50 text-emerald-100"
                      : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                  }`}
                >
                  <IoLayersOutline size={14} className="shrink-0" />
                  <span className="truncate">PiP / B-Roll</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "split-screen" }, "ui")
                  }
                  className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-neutral-200 text-[11px] font-medium transition-colors"
                >
                  <MdViewQuilt size={14} className="shrink-0" />
                  <span className="truncate">Split Screen</span>
                </button>
              </div>

              {/* Project Media Bin — stage screenshots, logos, cutouts, B-roll & audio before placing */}
              <ProjectMediaBin searchQuery={query} />

              <div
                data-sequence-clips-drop="true"
                className={`space-y-1.5 pb-2 rounded-xl transition-colors ${
                  mediaDropInsert
                    ? "ring-1 ring-emerald-400/50 bg-emerald-500/[0.04] p-1.5 -m-1.5"
                    : ""
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Sequence Clips ({clipTimings.length})
                  </span>
                  <span className="text-[10px] text-neutral-500 tabular-nums">
                    {mediaDropInsert
                      ? `Drop at #${mediaDropInsert.insertBefore + 1}`
                      : fmtSec(totalOutputDuration)}
                  </span>
                </div>
                {clipTimings.length === 0 ? (
                  <div
                    className={`px-3 py-4 rounded-lg border border-dashed text-center text-[11px] transition-colors ${
                      mediaDropInsert
                        ? "border-emerald-400 bg-emerald-500/10 text-emerald-200"
                        : "border-white/10 text-neutral-500"
                    }`}
                  >
                    Drop video or image files here to start your sequence
                  </div>
                ) : (
                <div className="space-y-1 relative">
                  {clipTimings.map(({ clip, index, start, duration }) => {
                    const selectedIds = selection?.kind === "clip" ? selection.ids : [];
                    const isSelected = selectedIds.includes(clip.id);
                    const isDraggingThis = Boolean(seqDrag?.movingIds.includes(clip.id));
                    const showDropBefore = Boolean(seqDrag && seqDrag.insertBefore === index);
                    const showDropAfter = Boolean(
                      seqDrag &&
                        index === clipTimings.length - 1 &&
                        seqDrag.insertBefore === clipTimings.length
                    );
                    const showMediaBefore = Boolean(
                      !seqDrag && mediaDropInsert && mediaDropInsert.insertBefore === index
                    );
                    const showMediaAfter = Boolean(
                      !seqDrag &&
                        mediaDropInsert &&
                        index === clipTimings.length - 1 &&
                        mediaDropInsert.insertBefore === clipTimings.length
                    );
                    return (
                      <div key={clip.id} className="relative">
                        {showDropBefore && (
                          <div className="pointer-events-none absolute -top-1 left-0 right-0 z-20 flex items-center">
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-400 shadow-[0_0_6px_rgba(96,165,250,0.9)]" />
                            <div className="flex-1 h-[2px] bg-blue-400 rounded-full shadow-[0_0_8px_rgba(96,165,250,0.85)]" />
                          </div>
                        )}
                        {showMediaBefore && (
                          <div className="pointer-events-none absolute -top-1 left-0 right-0 z-20 flex items-center">
                            <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]" />
                            <div className="flex-1 h-[2.5px] bg-emerald-400 rounded-full shadow-[0_0_10px_rgba(52,211,153,0.9)]" />
                          </div>
                        )}
                        <button
                          ref={(el) => {
                            if (el) seqRowRefs.current.set(clip.id, el);
                            else seqRowRefs.current.delete(clip.id);
                          }}
                          type="button"
                          title="Click to select & seek · Drag to reorder · Ctrl/Shift-click to multi-select · Right-click for clip actions"
                          onPointerDown={(e) => {
                            if (e.button !== 0 || clipTimings.length < 2) return;
                            const rowRect = e.currentTarget.getBoundingClientRect();
                            const movingIds =
                              isSelected && selectedIds.length > 1 ? selectedIds : [clip.id];
                            pendingSeqDragRef.current = {
                              clipId: clip.id,
                              fromIndex: index,
                              movingIds,
                              primaryLabel: fileStem(clip.sourcePath),
                              startX: e.clientX,
                              startY: e.clientY,
                              columnLeft: rowRect.left,
                              columnWidth: rowRect.width,
                              rowHeight: rowRect.height,
                              grabOffsetY: e.clientY - rowRect.top,
                            };
                          }}
                          onClick={(e) => {
                            if (suppressNextSeqClickRef.current) {
                              e.preventDefault();
                              return;
                            }
                            if (e.shiftKey && selectedIds.length > 0) {
                              const lastId = selectedIds[selectedIds.length - 1];
                              const lastIdx = clipTimings.findIndex((t) => t.clip.id === lastId);
                              if (lastIdx >= 0) {
                                const lo = Math.min(lastIdx, index);
                                const hi = Math.max(lastIdx, index);
                                editor.setSelectedClipIds(
                                  clipTimings.slice(lo, hi + 1).map((t) => t.clip.id)
                                );
                                return;
                              }
                            }
                            if (e.ctrlKey || e.metaKey) {
                              const next = isSelected
                                ? selectedIds.filter((id) => id !== clip.id)
                                : [...selectedIds, clip.id];
                              editor.setSelectedClipIds(next.length > 0 ? next : [clip.id]);
                              return;
                            }
                            if (clip.sceneId) {
                              editor.setSelectedSceneId(clip.sceneId);
                              editor.updateLayout({ rightInspectorOpen: true });
                              editor.setRightTab("inspector");
                              void commandBus.dispatch(
                                {
                                  type: "transport.seek",
                                  outputTime: start + Math.min(duration, 1.5) * 0.6,
                                },
                                "ui"
                              );
                              return;
                            }
                            editor.setSelectedClipIds([clip.id]);
                            void commandBus.dispatch(
                              { type: "transport.seek", outputTime: start },
                              "ui"
                            );
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            pendingSeqDragRef.current = null;
                            if (!isSelected) {
                              editor.setSelectedClipIds([clip.id]);
                            }
                            void commandBus.dispatch(
                              {
                                type: "clip.openContextMenu",
                                clipId: clip.id,
                                left: e.clientX,
                                top: e.clientY,
                              },
                              "ui"
                            );
                          }}
                          className={`group w-full px-2 py-1.5 rounded-lg text-left flex items-center justify-between gap-1.5 transition-all border ${
                            isDraggingThis
                              ? "opacity-35 scale-[0.98] border-blue-400/40 bg-blue-500/10"
                              : isSelected
                                ? "bg-amber-500/15 border-amber-400/50 text-amber-100"
                                : "bg-white/[0.03] hover:bg-white/[0.07] border-white/[0.06] text-neutral-300"
                          } ${seqDrag ? "cursor-grabbing" : "cursor-grab"}`}
                        >
                          <div className="min-w-0 flex items-center gap-1.5">
                            <MdDragIndicator
                              size={12}
                              className="text-neutral-600 group-hover:text-neutral-400 shrink-0 -ml-0.5 transition-colors"
                            />
                            <span className="text-[10px] font-mono text-neutral-500 w-4 shrink-0">
                              {index + 1}
                            </span>
                            <span className="text-[11px] font-medium truncate">
                              {fileStem(clip.sourcePath)}
                            </span>
                          </div>
                          <span className="text-[10px] font-mono text-neutral-400 shrink-0 tabular-nums">
                            {duration.toFixed(1)}s
                          </span>
                        </button>
                        {showDropAfter && (
                          <div className="pointer-events-none absolute -bottom-1 left-0 right-0 z-20 flex items-center">
                            <span className="w-1.5 h-1.5 rounded-full bg-blue-400 shadow-[0_0_6px_rgba(96,165,250,0.9)]" />
                            <div className="flex-1 h-[2px] bg-blue-400 rounded-full shadow-[0_0_8px_rgba(96,165,250,0.85)]" />
                          </div>
                        )}
                        {showMediaAfter && (
                          <div className="pointer-events-none absolute -bottom-1 left-0 right-0 z-20 flex items-center">
                            <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.95)]" />
                            <div className="flex-1 h-[2.5px] bg-emerald-400 rounded-full shadow-[0_0_10px_rgba(52,211,153,0.9)]" />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                )}
                {seqDrag &&
                  createPortal(
                    <div
                      style={{
                        position: "fixed",
                        left: 0,
                        top: 0,
                        width: seqDrag.columnWidth,
                        height: seqDrag.rowHeight,
                        transform: `translate3d(${seqDrag.columnLeft}px, ${seqDrag.topY}px, 0)`,
                        zIndex: 10050,
                      }}
                      className="pointer-events-none px-2 py-1.5 rounded-lg bg-[#1c2233]/95 border border-blue-400/70 text-blue-50 shadow-xl backdrop-blur-md flex items-center justify-between gap-1.5 text-[11px]"
                    >
                      <div className="min-w-0 flex items-center gap-1.5">
                        <MdDragIndicator size={12} className="text-blue-300 shrink-0" />
                        <span className="truncate font-medium">
                          {seqDrag.movingIds.length > 1
                            ? `Moving ${seqDrag.movingIds.length} clips`
                            : `${seqDrag.fromIndex + 1} · ${seqDrag.primaryLabel}`}
                        </span>
                      </div>
                      <span className="text-[9.5px] font-mono text-blue-300 shrink-0 tabular-nums">
                        → #
                        {seqDrag.movingIds.length === 1
                          ? seqDrag.fromIndex < seqDrag.insertBefore
                            ? seqDrag.insertBefore
                            : seqDrag.insertBefore + 1
                          : Math.min(clipTimings.length, seqDrag.insertBefore + 1)}
                      </span>
                    </div>,
                    document.body
                  )}
              </div>

              {(editStore.textOverlays.length > 0 ||
                editStore.pipOverlays.length > 0 ||
                editStore.audioOverlays.length > 0 ||
                editStore.scenes.length > 0) && (
                <div className="space-y-1.5 pt-1 border-t border-white/[0.07]">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Active Layers
                  </span>
                  <div className="space-y-1">
                    {editStore.textOverlays.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => {
                          editor.setSelectedOverlayId(o.id);
                          void commandBus.dispatch(
                            { type: "transport.seek", outputTime: o.startTime },
                            "ui"
                          );
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-[11px] border ${
                          selection?.kind === "text" && selection.id === o.id
                            ? "bg-blue-500/20 border-blue-400/50 text-blue-100"
                            : "bg-white/[0.03] hover:bg-white/[0.06] border-white/[0.05] text-neutral-300"
                        }`}
                      >
                        <span className="truncate">T · {o.text || "Text"}</span>
                        <span className="text-[10px] text-neutral-500 tabular-nums">
                          {fmtSec(o.startTime)}
                        </span>
                      </button>
                    ))}
                    {editStore.scenes.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          editor.setSelectedSceneId(s.id);
                          void commandBus.dispatch(
                            { type: "transport.seek", outputTime: s.startTime },
                            "ui"
                          );
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-[11px] border ${
                          selection?.kind === "scene" && selection.id === s.id
                            ? "bg-teal-500/20 border-teal-400/50 text-teal-100"
                            : "bg-white/[0.03] hover:bg-white/[0.06] border-white/[0.05] text-neutral-300"
                        }`}
                      >
                        <span className="truncate">Scene · {s.name || "Motion"}</span>
                        <span className="text-[10px] text-neutral-500 tabular-nums">
                          {fmtSec(s.startTime)}
                        </span>
                      </button>
                    ))}
                    {editStore.audioOverlays.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => {
                          editor.setSelectedAudioId(a.id);
                          void commandBus.dispatch(
                            { type: "transport.seek", outputTime: a.startTime },
                            "ui"
                          );
                        }}
                        className={`w-full px-2.5 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-[11px] border ${
                          selection?.kind === "audio" && selection.id === a.id
                            ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-100"
                            : "bg-white/[0.03] hover:bg-white/[0.06] border-white/[0.05] text-neutral-300"
                        }`}
                      >
                        <span className="truncate">♫ · {a.label || fileStem(a.src)}</span>
                        <span className="text-[10px] text-neutral-500 tabular-nums">
                          {fmtSec(a.startTime)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* ---------------- TEXT & TITLE LOOKS, ANIMATIONS & EFFECTS ---------------- */}
          {activeTab === "text" && (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => editor.toggleCanvasMode("place-text")}
                  className={`px-2.5 py-2 rounded-lg text-[11px] font-medium border transition-colors ${
                    editor.isPlacingText
                      ? "bg-blue-600 border-blue-400 text-white"
                      : "bg-blue-600/20 hover:bg-blue-600/30 border-blue-500/30 text-blue-200"
                  }`}
                >
                  + Click on Video
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "elements" }, "ui")
                  }
                  className="px-2.5 py-2 rounded-lg text-[11px] font-medium bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-neutral-200 transition-colors"
                >
                  Shapes & Stickers
                </button>
              </div>

              {/* Sub-tabs: Styles | Animate | Effects */}
              <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                {(
                  [
                    ["styles", "Styles"],
                    ["animate", "Animate"],
                    ["effects", "Effects"],
                  ] as const
                ).map(([id, lbl]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTextSubTab(id)}
                    className={`py-1 rounded-md text-[10.5px] font-medium transition-colors ${
                      textSubTab === id
                        ? "bg-blue-600/35 text-blue-100 shadow-sm"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <p className="text-[10px] text-neutral-400 leading-snug">
                {selectedTextOverlay
                  ? `Applying live to selected text ("${(selectedTextOverlay.text || "Aa").slice(0, 18)}")`
                  : "Click any card to insert styled text at the playhead."}
              </p>

              {/* SUB-TAB 1: 24 TITLE STYLES */}
              {textSubTab === "styles" && (
                <div className="grid grid-cols-2 gap-2">
                  {filteredTitleStyles.map((style) => {
                    const bg = style.look.backgroundColor ?? style.look.boxFill?.from ?? "#18181d";
                    const textColor = style.look.fill?.from ?? style.look.color ?? "#ffffff";
                    const isGrad = Boolean(style.look.fill);
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => handleApplyTitleStyle(style)}
                        className="group flex flex-col rounded-lg overflow-hidden border border-white/10 hover:border-blue-400/70 bg-neutral-900/90 transition-all text-left"
                      >
                        <div
                          className="h-12 w-full flex items-center justify-center px-2 overflow-hidden"
                          style={{
                            background: style.look.boxFill
                              ? `linear-gradient(135deg, ${style.look.boxFill.from}, ${style.look.boxFill.to})`
                              : bg === "transparent"
                                ? "radial-gradient(circle at 50% 30%, #272730, #121216)"
                                : bg,
                          }}
                        >
                          <span
                            className="text-xs font-bold truncate px-1.5 py-0.5 rounded"
                            style={{
                              ...titleFontStyle(style.look.fontFamily),
                              ...(isGrad
                                ? {
                                    backgroundImage: `linear-gradient(180deg, ${style.look.fill!.from}, ${style.look.fill!.to})`,
                                    WebkitBackgroundClip: "text",
                                    color: "transparent",
                                  }
                                : { color: textColor }),
                              textShadow: style.look.glow
                                ? `0 0 10px ${style.look.glow.color}`
                                : style.look.shadow
                                  ? "0 2px 6px rgba(0,0,0,0.8)"
                                  : undefined,
                              WebkitTextStroke: style.look.strokeColor
                                ? `0.6px ${style.look.strokeColor}`
                                : undefined,
                            }}
                          >
                            {style.sample}
                          </span>
                        </div>
                        <div className="px-2 py-1 bg-[#141418] text-[10px] text-neutral-300 group-hover:text-white truncate">
                          {style.label}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* SUB-TAB 2: TEXT ANIMATIONS & KINETIC LETTER REVEALS */}
              {textSubTab === "animate" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Entrance Animations
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {ANIMATIONS.filter(
                        (a) =>
                          !normalizedQuery ||
                          a.label.toLowerCase().includes(normalizedQuery) ||
                          a.title.toLowerCase().includes(normalizedQuery)
                      ).map((a) => {
                        const active = (selectedTextOverlay?.animation ?? "none") === a.value;
                        return (
                          <button
                            key={`anim-${a.value}`}
                            type="button"
                            title={a.title}
                            onClick={() =>
                              applyToSelectedOrNewText(
                                { animation: a.value as OverlayAnimation },
                                a.label === "None" ? "Title" : a.label
                              )
                            }
                            className={`px-2 py-2 rounded-lg text-left border transition-colors ${
                              active
                                ? "bg-blue-600/30 border-blue-400/75 text-blue-100"
                                : "bg-white/[0.03] hover:bg-white/[0.09] border-white/[0.08] text-neutral-200"
                            }`}
                          >
                            <div className="text-[11px] font-semibold truncate">{a.label}</div>
                            <div className="text-[9px] text-neutral-400 truncate">{a.title}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-teal-300">
                      Kinetic Letter &amp; Word Reveals
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {TEXT_REVEALS.filter(
                        (a) =>
                          !normalizedQuery ||
                          a.label.toLowerCase().includes(normalizedQuery) ||
                          a.title.toLowerCase().includes(normalizedQuery)
                      ).map((a) => {
                        const active = selectedTextOverlay?.animation === a.value;
                        return (
                          <button
                            key={`rev-${a.value}`}
                            type="button"
                            title={a.title}
                            onClick={() =>
                              applyToSelectedOrNewText(
                                { animation: a.value as OverlayAnimation },
                                a.label
                              )
                            }
                            className={`px-2 py-2 rounded-lg text-left border transition-colors ${
                              active
                                ? "bg-teal-600/30 border-teal-400/75 text-teal-100"
                                : "bg-white/[0.03] hover:bg-white/[0.09] border-white/[0.08] text-neutral-200"
                            }`}
                          >
                            <div className="text-[11px] font-semibold truncate">{a.label}</div>
                            <div className="text-[9px] text-neutral-400 truncate">{a.title}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* SUB-TAB 3: 1-CLICK TEXT EFFECTS (GRADIENTS, GLOWS, OUTLINES, SHADOWS, CALLOUT BOXES) */}
              {textSubTab === "effects" && (
                <div className="space-y-3">
                  {/* Gradient Fills */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Gradient Text Fill
                      </span>
                      {selectedTextOverlay?.fill && (
                        <button
                          type="button"
                          onClick={() => applyToSelectedOrNewText({ fill: undefined })}
                          className="text-[9.5px] text-blue-400 hover:text-blue-300"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {TEXT_GRADIENTS.map((g) => {
                        const active =
                          selectedTextOverlay?.fill?.from === g.from &&
                          selectedTextOverlay?.fill?.to === g.to;
                        return (
                          <button
                            key={g.title}
                            type="button"
                            onClick={() =>
                              applyToSelectedOrNewText(
                                { fill: { from: g.from, to: g.to } },
                                g.title
                              )
                            }
                            className={`h-9 px-2 rounded-lg border flex items-center gap-2 transition-colors ${
                              active
                                ? "border-blue-400 bg-blue-500/20"
                                : "border-white/10 hover:border-white/25 bg-white/[0.03]"
                            }`}
                          >
                            <span
                              className="w-4 h-4 rounded-full shrink-0 ring-1 ring-white/25"
                              style={{ background: `linear-gradient(135deg, ${g.from}, ${g.to})` }}
                            />
                            <span
                              className="text-[11px] font-bold truncate"
                              style={{
                                backgroundImage: `linear-gradient(90deg, ${g.from}, ${g.to})`,
                                WebkitBackgroundClip: "text",
                                color: "transparent",
                              }}
                            >
                              {g.title}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Neon Glows */}
                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Neon Glow
                      </span>
                      {selectedTextOverlay?.glow && (
                        <button
                          type="button"
                          onClick={() => applyToSelectedOrNewText({ glow: undefined })}
                          className="text-[9.5px] text-blue-400 hover:text-blue-300"
                        >
                          Off
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {TEXT_GLOW_COLORS.map((hex) => {
                        const active = selectedTextOverlay?.glow?.color === hex;
                        return (
                          <button
                            key={hex}
                            type="button"
                            title={`Apply ${hex} neon glow`}
                            onClick={() =>
                              applyToSelectedOrNewText({ glow: { color: hex, size: 0.35 } })
                            }
                            className={`w-7 h-7 rounded-lg flex items-center justify-center text-[11px] font-bold border transition-transform hover:scale-105 ${
                              active
                                ? "border-blue-400 bg-black"
                                : "border-white/15 bg-black/60"
                            }`}
                            style={{
                              color: hex,
                              textShadow: `0 0 8px ${hex}, 0 0 14px ${hex}`,
                            }}
                          >
                            Aa
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Outlines & Shadows */}
                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Outline &amp; Shadow
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({ strokeColor: "#000000", strokeWidth: 3 })
                        }
                        className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200"
                      >
                        Black Outline
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({ strokeColor: "#ffffff", strokeWidth: 2.5 })
                        }
                        className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200"
                      >
                        White Outline
                      </button>
                      {TEXT_SHADOW_PRESETS.filter((s) => s.value !== undefined).map((s) => (
                        <button
                          key={s.label}
                          type="button"
                          title={s.title}
                          onClick={() => applyToSelectedOrNewText({ shadow: s.value })}
                          className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200"
                        >
                          {s.label} Shadow
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Callout Box Styles */}
                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      Callout Boxes
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({
                            backgroundColor: "rgba(15,23,42,0.78)",
                            boxFill: undefined,
                            cornerStyle: "pill",
                            boxBorder: { color: "rgba(255,255,255,0.25)", width: 2 },
                          })
                        }
                        className="py-1.5 px-2 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-white/20 text-[10.5px] text-white"
                      >
                        Dark Glass Pill
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({
                            backgroundColor: undefined,
                            boxFill: { from: "#2563eb", to: "#7c3aed" },
                            cornerStyle: "rounded",
                            boxBorder: undefined,
                            color: "#ffffff",
                          })
                        }
                        className="py-1.5 px-2 rounded-lg bg-gradient-to-r from-blue-600/80 to-violet-600/80 border border-blue-400/40 text-[10.5px] text-white"
                      >
                        Gradient Badge
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({
                            backgroundColor: "#ffffff",
                            boxFill: undefined,
                            cornerStyle: "pill",
                            color: "#0f172a",
                            boxBorder: undefined,
                          })
                        }
                        className="py-1.5 px-2 rounded-lg bg-white text-slate-900 text-[10.5px] font-semibold"
                      >
                        White Pill
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          applyToSelectedOrNewText({
                            backgroundColor: undefined,
                            boxFill: undefined,
                            boxBorder: undefined,
                            strokeWidth: undefined,
                            glow: undefined,
                            shadow: undefined,
                            fill: undefined,
                          })
                        }
                        className="py-1.5 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-[10.5px] text-rose-200"
                      >
                        Reset Effects
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ---------------- TRANSITIONS ---------------- */}
          {activeTab === "transitions" && (
            <>
              <SubjectCutoutFxPanel
                defaultMode="cut"
                searchQuery={query}
                primaryTargetClipId={primaryTargetClip?.id}
              />
              <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-white/[0.07]">
                <span className="text-[10px] text-neutral-400">Standard Cut Duration</span>
                <div className="flex items-center gap-1">
                  {TRANSITION_DURATIONS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setTransitionDuration(d)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                        transitionDuration === d
                          ? "bg-blue-600 text-white"
                          : "bg-white/[0.06] text-neutral-400 hover:text-white"
                      }`}
                    >
                      {d}s
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {filteredTransitions.map((t) => {
                  const isActive = primaryTargetClip?.transitionIn?.type === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      draggable
                      onDragStart={(e) =>
                        startStudioDrag(e, {
                          kind: "transition",
                          transition: { type: t.value, duration: transitionDuration },
                          label: t.label,
                        })
                      }
                      onDragEnd={endStudioDrag}
                      onClick={() => handleApplyTransition(t.value)}
                      title={`Click to apply or drag onto any timeline clip`}
                      className={`px-2.5 py-2 rounded-lg text-left border transition-all cursor-grab active:cursor-grabbing ${
                        isActive
                          ? "bg-blue-600/25 border-blue-400/70 text-blue-100"
                          : "bg-white/[0.03] hover:bg-white/[0.08] border-white/[0.08] text-neutral-200"
                      }`}
                    >
                      <div className="text-[11px] font-medium truncate">{t.label}</div>
                      <div className="text-[9.5px] text-neutral-500 font-mono truncate">
                        {t.value}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {/* ---------------- EFFECTS, LOOKS & MOTION ---------------- */}
          {activeTab === "effects" && (
            <>
              <SubjectCutoutFxPanel
                defaultMode="playhead"
                searchQuery={query}
                primaryTargetClipId={primaryTargetClip?.id}
              />
              <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-white/[0.07]">
                <button
                  type="button"
                  onClick={() => void commandBus.dispatch({ type: "overlay.addAdjustment" }, "ui")}
                  className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/10 text-[11px] font-medium text-neutral-200"
                >
                  + Adjustment
                </button>
                <button
                  type="button"
                  onClick={() => editor.toggleCanvasMode("place-blur")}
                  className={`flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium ${
                    editor.isPlacingBlur
                      ? "bg-blue-600 border-blue-400 text-white"
                      : "bg-white/[0.05] hover:bg-white/[0.09] border-white/10 text-neutral-200"
                  }`}
                >
                  <MdBlurOn size={14} /> Blur Region
                </button>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Creative LUT Looks
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {GRADE_LOOKS.map((look) => {
                    const active = primaryTargetClip?.grade?.look?.name === look.value;
                    return (
                      <button
                        key={look.value}
                        type="button"
                        draggable
                        onDragStart={(e) =>
                          startStudioDrag(e, {
                            kind: "look",
                            look: look.value,
                            intensity: 0.75,
                            label: look.label,
                          })
                        }
                        onDragEnd={endStudioDrag}
                        title={`${look.title} (click or drag onto any clip)`}
                        onClick={() => {
                          if (targetClipIds.length === 0) return;
                          editStore.updateClipsEffects(targetClipIds, (clip) => ({
                            grade: {
                              ...(clip.grade ?? {}),
                              look: active ? undefined : { name: look.value, intensity: 0.75 },
                            },
                          }));
                        }}
                        className={`px-2.5 py-2 rounded-lg text-left text-[11px] font-medium border transition-colors ${
                          active
                            ? "bg-amber-500/20 border-amber-400/70 text-amber-100"
                            : "bg-white/[0.03] hover:bg-white/[0.08] border-white/[0.08] text-neutral-200"
                        }`}
                      >
                        {look.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Color Filters
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {COLOR_FILTER_PRESETS.map((preset) => {
                    const active =
                      (primaryTargetClip?.colorFilter?.preset ?? "none") === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        draggable
                        onDragStart={(e) =>
                          startStudioDrag(e, {
                            kind: "color-filter",
                            colorFilter:
                              preset.value === "none"
                                ? null
                                : { preset: preset.value, intensity: 0.75 },
                            label: preset.label,
                          })
                        }
                        onDragEnd={endStudioDrag}
                        onClick={() => {
                          if (targetClipIds.length === 0) return;
                          editStore.updateClipsEffects(targetClipIds, {
                            colorFilter:
                              preset.value === "none"
                                ? undefined
                                : { preset: preset.value, intensity: 0.75 },
                          });
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-left text-[11px] border transition-colors ${
                          active
                            ? "bg-blue-600/25 border-blue-400/70 text-blue-100"
                            : "bg-white/[0.03] hover:bg-white/[0.08] border-white/[0.08] text-neutral-300"
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Visual FX
                  </span>
                  {(() => {
                    const fxIds = editStore.clips.filter((c) => c.fx && c.fx.intensity > 0).map((c) => c.id);
                    if (fxIds.length === 0) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => editStore.updateClipsEffects(fxIds, { fx: undefined })}
                        className="text-[10px] text-rose-300 hover:text-rose-200 font-medium transition-colors"
                      >
                        Clear All FX ({fxIds.length})
                      </button>
                    );
                  })()}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CLIP_FX.map((fx) => {
                    const active = primaryTargetClip?.fx?.kind === fx.value;
                    return (
                      <button
                        key={fx.value}
                        type="button"
                        draggable
                        onDragStart={(e) =>
                          startStudioDrag(e, {
                            kind: "clip-fx",
                            fx: { kind: fx.value, intensity: DEFAULT_CLIP_FX_INTENSITY },
                            label: fx.label,
                          })
                        }
                        onDragEnd={endStudioDrag}
                        title={`${fx.title} (click or drag onto any clip)`}
                        onClick={() => {
                          if (targetClipIds.length === 0) return;
                          editStore.updateClipsEffects(targetClipIds, {
                            fx: active
                              ? undefined
                              : { kind: fx.value, intensity: DEFAULT_CLIP_FX_INTENSITY },
                          });
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-left text-[11px] border transition-colors ${
                          active
                            ? "bg-purple-600/25 border-purple-400/70 text-purple-100"
                            : "bg-white/[0.03] hover:bg-white/[0.08] border-white/[0.08] text-neutral-300"
                        }`}
                      >
                        {fx.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Camera Motion
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {KEN_BURNS_PRESETS.slice(0, 12).map((kb) => {
                    const active = primaryTargetClip?.kenBurns?.preset === kb.value;
                    return (
                      <button
                        key={kb.value}
                        type="button"
                        draggable
                        onDragStart={(e) =>
                          startStudioDrag(e, {
                            kind: "ken-burns",
                            kenBurns: { preset: kb.value, intensity: 0.5 },
                            label: kb.label,
                          })
                        }
                        onDragEnd={endStudioDrag}
                        title={`${kb.hint} (click or drag onto any clip)`}
                        onClick={() => {
                          if (targetClipIds.length === 0) return;
                          editStore.updateClipsEffects(targetClipIds, {
                            kenBurns: active ? undefined : { preset: kb.value, intensity: 0.5 },
                          });
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-left text-[11px] border transition-colors ${
                          active
                            ? "bg-teal-600/25 border-teal-400/70 text-teal-100"
                            : "bg-white/[0.03] hover:bg-white/[0.08] border-white/[0.08] text-neutral-300"
                        }`}
                      >
                        {kb.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* ---------------- SCENES PRO (MOTION GRAPHICS) ---------------- */}
          {activeTab === "scenes" && (
            <>
              <div className="flex flex-wrap gap-1">
                {SCENE_CATEGORIES.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSceneCategory(cat)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-medium transition-colors ${
                      sceneCategory === cat
                        ? "bg-teal-600 text-white"
                        : "bg-white/[0.06] text-neutral-400 hover:text-white"
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void commandBus.dispatch({ type: "overlay.addScene" }, "ui")}
                className="w-full py-2 rounded-lg bg-teal-600/20 hover:bg-teal-600/30 border border-teal-500/35 text-teal-200 text-[11px] font-medium transition-colors"
              >
                + Blank Motion Scene
              </button>

              {/* SaaS / Creator Launch Promo Pack (Auto-wired to Project Bin + Brand Kit) */}
              <div className="p-2 rounded-xl bg-gradient-to-br from-blue-600/15 via-purple-600/10 to-fuchsia-600/10 border border-blue-400/25 space-y-2">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-blue-200 flex items-center gap-1">
                    <IoSparklesOutline size={12} className="text-blue-300" />
                    Launch Promo Pack
                  </span>
                  <span className="text-[9px] text-blue-200/75 tabular-nums">
                    {editStore.projectAssets.filter((a) => a.kind === "image").length} Bin imgs
                  </span>
                </div>
                <button
                  type="button"
                  disabled={addingSceneId !== null}
                  onClick={async () => {
                    setAddingSceneId("full-launch-pack");
                    try {
                      const res = await commandBus.dispatch(
                        { type: "magic.addPromoScene", templateId: "full-launch-pack" },
                        "ui"
                      );
                      if (res.ok) {
                        editor.updateLayout({ rightInspectorOpen: true });
                        editor.setRightTab("inspector");
                      }
                    } finally {
                      setAddingSceneId(null);
                    }
                  }}
                  className="w-full py-1.5 px-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-[10.5px] font-semibold transition-colors shadow-sm"
                >
                  {addingSceneId === "full-launch-pack"
                    ? "Building 4 Promo Scenes…"
                    : "Build Full 4-Scene Launch Promo"}
                </button>
                <button
                  type="button"
                  disabled={addingSceneId !== null}
                  onClick={async () => {
                    setAddingSceneId("kinetic-launch-pack");
                    try {
                      const res = await commandBus.dispatch(
                        { type: "magic.addPromoScene", templateId: "kinetic-launch-pack" },
                        "ui"
                      );
                      if (res.ok) {
                        editor.updateLayout({ rightInspectorOpen: true });
                        editor.setRightTab("inspector");
                      }
                    } finally {
                      setAddingSceneId(null);
                    }
                  }}
                  className="w-full py-1.5 px-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 disabled:opacity-50 text-white text-[10.5px] font-semibold transition-colors"
                >
                  {addingSceneId === "kinetic-launch-pack"
                    ? "Building 6-Act Kinetic Promo…"
                    : "Build 6-Act Briefcast Kinetic Launch"}
                </button>
                <div className="grid grid-cols-2 gap-1.5">
                  {PROMO_LAUNCH_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={addingSceneId !== null}
                      title={tpl.description}
                      onClick={async () => {
                        setAddingSceneId(tpl.id);
                        try {
                          const res = await commandBus.dispatch(
                            { type: "magic.addPromoScene", templateId: tpl.id },
                            "ui"
                          );
                          if (res.ok) {
                            editor.updateLayout({ rightInspectorOpen: true });
                            editor.setRightTab("inspector");
                          }
                        } finally {
                          setAddingSceneId(null);
                        }
                      }}
                      className="rounded-lg overflow-hidden border border-white/10 hover:border-blue-400/70 bg-neutral-950/90 text-left transition-all"
                    >
                      <div
                        className="h-9 px-2 flex items-end pb-1"
                        style={{
                          background: `linear-gradient(135deg, ${tpl.previewFrom}, ${tpl.previewTo})`,
                        }}
                      >
                        <span className="text-[10px] font-semibold text-white leading-tight truncate drop-shadow">
                          {addingSceneId === tpl.id ? "Adding…" : tpl.name}
                        </span>
                      </div>
                      <div className="px-2 py-1 text-[9px] text-neutral-400 truncate">
                        {tpl.beatCount} beats · Bin + Brand
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 1-Click Creator Motion Presets (Transparent Overlays & Titles) */}
              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Motion Presets (1-Click Overlays)
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  {CREATOR_MOTION_PRESETS.filter(
                    (p) =>
                      !normalizedQuery ||
                      p.name.toLowerCase().includes(normalizedQuery) ||
                      p.tag.toLowerCase().includes(normalizedQuery)
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={addingSceneId === preset.id}
                      onClick={() => void handleInsertMotionPreset(preset)}
                      title={preset.description}
                      className="p-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] border border-white/10 hover:border-teal-400/60 text-left transition-colors"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: preset.accent }}
                        />
                        <span className="text-[9px] uppercase tracking-wide text-neutral-500 truncate">
                          {preset.tag}
                        </span>
                      </div>
                      <div className="mt-1 text-[10.5px] font-semibold text-neutral-100 leading-tight truncate">
                        {addingSceneId === preset.id ? "Adding…" : preset.name}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom "My Templates" Library with Live Thumbnails */}
              <div className="space-y-1.5 pt-1 border-t border-white/[0.07]">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-teal-300 flex items-center gap-1">
                    <IoBookmarkOutline size={11} />
                    My Templates ({filteredUserTemplates.length})
                  </span>
                </div>
                {filteredUserTemplates.length === 0 ? (
                  <p className="px-2 py-2 rounded-lg bg-white/[0.025] border border-dashed border-white/10 text-[10px] text-neutral-500 leading-snug">
                    {userTemplates.length === 0
                      ? 'Save any edited scene with "Save Tpl" in the right Inspector to build your reusable template library.'
                      : "No saved templates match your filter."}
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5">
                    {filteredUserTemplates.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="group relative rounded-lg overflow-hidden border border-white/10 hover:border-teal-400/75 bg-neutral-950/90 transition-all"
                      >
                        <button
                          type="button"
                          disabled={addingSceneId !== null}
                          onClick={() => void handleInsertUserTemplate(tpl)}
                          title={`Insert "${tpl.name}" at playhead`}
                          className="w-full text-left"
                        >
                          <div
                            className="relative h-14 w-full overflow-hidden bg-black flex items-end justify-between p-1.5"
                            style={
                              tpl.thumbnail
                                ? undefined
                                : { background: stageBackgroundCss(tpl.background) }
                            }
                          >
                            {tpl.thumbnail && (
                              <img
                                src={tpl.thumbnail}
                                alt={tpl.name}
                                className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform"
                              />
                            )}
                            <span className="relative z-10 rounded bg-black/65 px-1 py-0.5 text-[8.5px] font-medium text-white/90 tabular-nums">
                              {tpl.beatCount} {tpl.beatCount === 1 ? "beat" : "beats"}
                            </span>
                          </div>
                          <div className="px-2 py-1.5 bg-[#141418]">
                            <div className="text-[10.5px] font-semibold text-neutral-100 group-hover:text-teal-200 truncate">
                              {addingSceneId === tpl.id ? "Adding…" : tpl.name}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          title={`Delete "${tpl.name}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteUserSceneTemplate(tpl.id);
                          }}
                          className="absolute top-1 right-1 z-20 p-1 rounded bg-black/70 text-neutral-300 hover:text-rose-300 hover:bg-black/90 opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          <IoTrashOutline size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2 pt-1 border-t border-white/[0.07]">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Full-Screen Motion Templates ({filteredScenes.length})
                </span>
                {filteredScenes.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    disabled={addingSceneId === tpl.id}
                    onClick={() => void handleInsertSceneTemplate(tpl.id)}
                    className="w-full group rounded-xl overflow-hidden border border-white/10 hover:border-teal-400/70 bg-neutral-900/90 text-left transition-all"
                  >
                    <div
                      className="h-14 px-3 flex items-end justify-between pb-2"
                      style={{
                        background: `linear-gradient(135deg, ${tpl.previewFrom}, ${tpl.previewTo})`,
                      }}
                    >
                      <span className="text-[11px] font-semibold text-white drop-shadow">
                        {tpl.name}
                      </span>
                      <span
                        className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-black/45 text-white/90"
                        style={{ borderLeft: `2px solid ${tpl.accent}` }}
                      >
                        {tpl.beatCount} beats
                      </span>
                    </div>
                    <div className="px-2.5 py-1.5 bg-[#141418] text-[10px] text-neutral-400 group-hover:text-neutral-200 line-clamp-2">
                      {addingSceneId === tpl.id ? "Adding scene…" : tpl.description}
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ---------------- AUDIO & AI VOICE ---------------- */}
          {activeTab === "audio" && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "ai-voice" }, "ui")
                }
                className="w-full p-3 rounded-xl bg-gradient-to-br from-teal-600/25 to-emerald-600/10 hover:from-teal-600/35 border border-teal-400/35 text-left transition-colors"
              >
                <div className="flex items-center gap-2 text-teal-200 text-xs font-semibold">
                  <IoSparklesOutline size={15} />
                  AI Voiceover (Offline Neural TTS)
                </div>
                <p className="mt-1 text-[10.5px] text-neutral-300/80 leading-snug">
                  Type a script and generate natural studio narration locally with Kokoro-82M.
                </p>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch(
                    { type: "panel.open", panel: "music", payload: { tab: "online" } },
                    "ui"
                  )
                }
                className="w-full p-2.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-400/35 text-left flex items-center gap-2.5"
              >
                <IoGlobeOutline size={16} className="text-emerald-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-emerald-100">
                    Online Music & SFX (Openverse)
                  </div>
                  <div className="text-[10px] text-emerald-200/75">
                    Search millions of real CC0 / CC-BY tracks free
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "music" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left flex items-center gap-2.5"
              >
                <IoMusicalNotesOutline size={16} className="text-blue-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-neutral-100">
                    Music & 34 Built-in SFX
                  </div>
                  <div className="text-[10px] text-neutral-400">
                    Beat-synced tracks with auto-ducking
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "voice-record" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left flex items-center gap-2.5"
              >
                <IoMicOutline size={16} className="text-rose-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-neutral-100">Record Voiceover</div>
                  <div className="text-[10px] text-neutral-400">
                    Live mic take directly onto timeline
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "mixer" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left flex items-center gap-2.5"
              >
                <IoVolumeHighOutline size={16} className="text-amber-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-neutral-100">
                    Pro Audio Mixer & EQ
                  </div>
                  <div className="text-[10px] text-neutral-400">
                    6-band Parametric EQ, De-Esser, Reverb &amp; LUFS master bus
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "sound-pro" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left flex items-center gap-2.5"
              >
                <IoSparklesOutline size={16} className="text-amber-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-neutral-100">
                    1-Click Make It Sound Pro
                  </div>
                  <div className="text-[10px] text-neutral-400">
                    Denoise, de-hum, voice EQ & loudness target
                  </div>
                </div>
              </button>
            </div>
          )}

          {/* ---------------- CAPTIONS & SMART TOOLS ---------------- */}
          {activeTab === "captions" && (
            <div className="space-y-2.5">
              <MotionTracksPanel />

              <Suspense
                fallback={
                  <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/10 text-[10.5px] text-neutral-400">
                    Loading Creator Magic…
                  </div>
                }
              >
                <CreatorMagicPanel />
              </Suspense>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "captions" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-left flex items-center gap-2.5"
              >
                <MdClosedCaptionOff size={17} className="text-blue-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-blue-100">
                    Auto Captions (Whisper)
                  </div>
                  <div className="text-[10px] text-blue-200/70">
                    15 animated karaoke caption styles
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "transcript" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left"
              >
                <div className="text-[11px] font-medium text-neutral-100">Edit by Transcript</div>
                <div className="text-[10px] text-neutral-400">
                  Delete words, fillers & long pauses like a doc
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "shorts" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 border border-purple-400/35 text-left flex items-center gap-2.5"
              >
                <IoPhonePortraitOutline size={16} className="text-purple-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-purple-100">Make It a Short</div>
                  <div className="text-[10px] text-purple-200/70">
                    Auto-find viral moments & reframe 9:16
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "screen-style" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-left flex items-center gap-2.5"
              >
                <MdOutlineWallpaper size={16} className="text-teal-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-neutral-100">Screen Style</div>
                  <div className="text-[10px] text-neutral-400">
                    Wallpaper frame, cursor smoothing & keystrokes
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void commandBus.dispatch({ type: "panel.open", panel: "studio-polish" }, "ui")
                }
                className="w-full p-2.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-left flex items-center gap-2.5"
              >
                <IoSparklesOutline size={16} className="text-amber-300 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-amber-100">
                    1-Click Studio Polish
                  </div>
                  <div className="text-[10px] text-amber-200/75">
                    Auto-zoom, trim silence, frame & voice polish
                  </div>
                </div>
              </button>

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "auto-zoom" }, "ui")
                  }
                  className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px] text-neutral-200"
                >
                  Auto Zoom
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "silence" }, "ui")
                  }
                  className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px] text-neutral-200"
                >
                  Trim Silence
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "chapters" }, "ui")
                  }
                  className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px] text-neutral-200"
                >
                  Chapters
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "snapshots" }, "ui")
                  }
                  className="px-2 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px] text-neutral-200"
                >
                  Snapshots
                </button>
              </div>
            </div>
          )}

          {/* ---------------- BRAND KIT & .BRIEFPRESET MACROS ---------------- */}
          {activeTab === "brand" && <BrandPresetsPanel />}
        </div>
      </div>
    </div>
  );
});

export default StudioLeftRail;
