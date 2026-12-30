// src/editor/useEditorController.ts
//
// Cohesive Video Editor controller hook extracted from Dashboard.tsx.
// Owns:
//   - Single unified EditorSelection (with automatic stale-entity pruning)
//   - Mutually exclusive EditorCanvasMode (with Esc disarm & file-change reset)
//   - Persistent Studio layout state (left rail / right inspector / timeline)
//   - Typed EditorCommandBus instance + store-level command bindings
//   - Shared preview bridge state (activeClipEffects, reframePreview, noiseReductionStatus)
//   - Keyframe-aware overlay drag patching & project snapshot builder

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import type { ActiveClipEffects } from "../utils/videoColorFilters";
import type { ReframePreview } from "../components/video/ReframePreviewLayer";
import { clipOutputDuration } from "../utils/clipTiming";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import {
  keyframeAt,
  keyframeStateAt,
  upsertKeyframe,
  type OverlayKeyframe,
} from "../utils/keyframes";
import type { OverlayTrackInfo } from "../utils/videoEditTypes";
import { EditorCommandBus } from "./editorCommands";
import { loadEditorLayout, sanitizeEditorLayout, saveEditorLayout } from "./editorLayout";
import {
  getPrimarySelectedClipId,
  getSelectedAdjustmentId,
  getSelectedAudioId,
  getSelectedBlurId,
  getSelectedClipIds,
  getSelectedEdge,
  getSelectedImageId,
  getSelectedPipId,
  getSelectedSceneId,
  getSelectedTextId,
  pruneStaleSelection,
  reduceEditorSelection,
  type SelectionAction,
} from "./editorSelection";
import { buildEditorSnapshot } from "./editorSnapshot";
import { registerStoreCommands } from "./registerStoreCommands";
import { useEditorMcpBridge } from "./ai/useEditorMcpBridge";
import { useEngineSession, type EngineSessionHandle } from "./useEngineSession";
import type {
  EditorCanvasMode,
  EditorLayoutState,
  EditorProjectSnapshot,
  EditorSelection,
  EditorWorkspacePage,
  PlaybackResolution,
  StudioLeftTab,
  StudioRightTab,
  TimelineTrimMode,
} from "./editorTypes";

export interface UseEditorControllerInput {
  editStore: UseVideoEditStoreResult;
  activeFilePath: string | null;
  activeFileName: string | null;
  isPlaying: boolean;
}

export type TrackableOverlayKind = "text" | "image" | "blur" | "pip" | "adjustment";

export interface MotionTrackingBridge {
  startOverlayTrack: (kind: TrackableOverlayKind, id: string) => void;
  startStandaloneTrack: () => void;
  attachOverlayToTrack: (
    kind: TrackableOverlayKind,
    overlayId: string,
    trackId: string,
    options?: { followScale?: boolean; followRotation?: boolean; smoothing?: number }
  ) => void;
  updateOverlayTrackOptions: (
    kind: TrackableOverlayKind,
    overlayId: string,
    patch: { followScale?: boolean; followRotation?: boolean; smoothing?: number }
  ) => void;
  clearOverlayTrack: (kind: TrackableOverlayKind, overlayId: string) => void;
  pinNewOverlayToTrack: (trackId: string, kind: "text" | "blur") => void;
}

export interface EditorController {
  editStore: UseVideoEditStoreResult;
  activeFilePath: string | null;
  activeFileName: string | null;
  isPlaying: boolean;
  totalOutputDuration: number;

  // Unified selection + convenience backward-compatible accessors/setters
  selection: EditorSelection;
  dispatchSelection: (action: SelectionAction) => void;
  clearSelection: () => void;
  selectedClipIds: string[];
  primarySelectedClipId: string | null;
  selectedOverlayId: string | null;
  selectedImageOverlayId: string | null;
  selectedBlurOverlayId: string | null;
  selectedPipOverlayId: string | null;
  selectedAudioId: string | null;
  selectedAdjustmentId: string | null;
  selectedSceneId: string | null;
  selectedEdge: "intro" | "outro" | null;
  setSelectedOverlayId: (id: string | null) => void;
  setSelectedImageOverlayId: (id: string | null) => void;
  setSelectedBlurOverlayId: (id: string | null) => void;
  setSelectedPipOverlayId: (id: string | null) => void;
  setSelectedAudioId: (id: string | null) => void;
  setSelectedAdjustmentId: (id: string | null) => void;
  setSelectedSceneId: (id: string | null) => void;
  setSelectedClipIds: (ids: string[], primaryId?: string) => void;

  // Unified canvas interaction mode + convenience compatibility flags/togglers
  canvasMode: EditorCanvasMode;
  setCanvasMode: (mode: EditorCanvasMode) => void;
  toggleCanvasMode: (mode: Exclude<EditorCanvasMode, "select">) => void;
  isPlacingText: boolean;
  isPlacingImage: boolean;
  isPlacingBlur: boolean;
  isPlacingPip: boolean;
  isCroppingClip: boolean;
  isMarkingBubble: boolean;
  isFinding: boolean;

  // Shared preview bridge (player <-> timeline <-> inspector)
  activeClipEffects: ActiveClipEffects | null;
  setActiveClipEffects: React.Dispatch<React.SetStateAction<ActiveClipEffects | null>>;
  reframePreview: ReframePreview | null;
  setReframePreview: React.Dispatch<React.SetStateAction<ReframePreview | null>>;
  noiseReductionStatus: "idle" | "calibrating" | "active";
  setNoiseReductionStatus: React.Dispatch<React.SetStateAction<"idle" | "calibrating" | "active">>;

  // Motion & Object Tracking bridge (Dashboard <-> Studio Inspector <-> Studio Left Rail)
  visibleMotionTrackId: string | null;
  setVisibleMotionTrackId: React.Dispatch<React.SetStateAction<string | null>>;
  motionTrackingBridgeRef: React.MutableRefObject<MotionTrackingBridge | null>;

  // Studio workspace layout state (persistent)
  layout: EditorLayoutState;
  updateLayout: (patch: Partial<EditorLayoutState>) => void;
  setWorkspaceMode: (mode: EditorLayoutState["workspaceMode"]) => void;
  setActivePage: (page: EditorWorkspacePage) => void;
  setPlaybackResolution: (resolution: PlaybackResolution) => void;
  toggleDualMonitor: () => void;
  toggleDropFrameTimecode: () => void;
  trimMode: TimelineTrimMode;
  setTrimMode: (mode: TimelineTrimMode) => void;
  engineSession: EngineSessionHandle;
  setLeftTab: (tab: StudioLeftTab) => void;
  setRightTab: (tab: StudioRightTab) => void;
  toggleLeftRail: () => void;
  toggleRightInspector: () => void;

  // Portal host DOM targets for Phase A 3-pane Studio Shell
  leftRailHost: HTMLDivElement | null;
  setLeftRailHost: (el: HTMLDivElement | null) => void;
  rightInspectorHost: HTMLDivElement | null;
  setRightInspectorHost: (el: HTMLDivElement | null) => void;
  scenePanelHost: HTMLDivElement | null;
  setScenePanelHost: (el: HTMLDivElement | null) => void;
  textPanelHost: HTMLDivElement | null;
  setTextPanelHost: (el: HTMLDivElement | null) => void;
  /** Currently selected element(s) inside the active Stage Scene (two-way synced between canvas & Right Inspector). */
  selectedSceneElementId: string | null;
  setSelectedSceneElementId: (id: string | null) => void;
  selectedSceneElementIds: string[];
  setSelectedSceneElementIds: (ids: string[]) => void;
  toggleSceneElementId: (id: string) => void;

  // Command Bus & AI/Inspector Snapshot
  commandBus: EditorCommandBus;
  getSnapshot: () => EditorProjectSnapshot;
  keyframeAwarePatch: <P extends { x?: number; y?: number; keyframes?: OverlayKeyframe[] }>(
    overlay:
      | {
          x: number;
          y: number;
          startTime: number;
          endTime: number;
          keyframes?: OverlayKeyframe[];
          track?: OverlayTrackInfo;
        }
      | undefined,
    patch: P
  ) => P;
}

export function useEditorController({
  editStore,
  activeFilePath,
  activeFileName,
  isPlaying,
}: UseEditorControllerInput): EditorController {
  // Stable single command bus per editor session.
  const commandBusRef = useRef<EditorCommandBus | null>(null);
  if (!commandBusRef.current) {
    commandBusRef.current = new EditorCommandBus();
  }
  const commandBus = commandBusRef.current;

  const [selection, dispatchSelection] = useReducer(reduceEditorSelection, null);
  const [canvasMode, setCanvasModeState] = useState<EditorCanvasMode>("select");

  const [activeClipEffects, setActiveClipEffects] = useState<ActiveClipEffects | null>(null);
  const [reframePreview, setReframePreview] = useState<ReframePreview | null>(null);
  const [noiseReductionStatus, setNoiseReductionStatus] = useState<"idle" | "calibrating" | "active">("idle");
  const [visibleMotionTrackId, setVisibleMotionTrackId] = useState<string | null>(null);
  const motionTrackingBridgeRef = useRef<MotionTrackingBridge | null>(null);

  const [layout, setLayout] = useState<EditorLayoutState>(() => loadEditorLayout());
  const [trimMode, setTrimMode] = useState<TimelineTrimMode>("select");

  const engineSession = useEngineSession({
    filePath: activeFilePath,
    fileName: activeFileName,
    editState: editStore.editState,
    editRevision: editStore.editRevision,
    saveSeq: editStore.saveSeq,
    onHydrateFromEngine: editStore.hydrateFromEngineState,
    commandBus,
    playbackResolution: layout.playbackResolution,
  });
  const [leftRailHost, setLeftRailHost] = useState<HTMLDivElement | null>(null);
  const [rightInspectorHost, setRightInspectorHost] = useState<HTMLDivElement | null>(null);
  const [scenePanelHost, setScenePanelHost] = useState<HTMLDivElement | null>(null);
  const [textPanelHost, setTextPanelHost] = useState<HTMLDivElement | null>(null);
  const [selectedSceneElementIds, setSelectedSceneElementIds] = useState<string[]>([]);
  const selectedSceneElementId =
    selectedSceneElementIds.length > 0
      ? selectedSceneElementIds[selectedSceneElementIds.length - 1]
      : null;
  const setSelectedSceneElementId = useCallback(
    (id: string | null) => setSelectedSceneElementIds(id ? [id] : []),
    []
  );
  const toggleSceneElementId = useCallback((id: string) => {
    setSelectedSceneElementIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }, []);

  // Refs for stable reads inside command handlers without re-registering every render.
  const editStoreRef = useRef(editStore);
  editStoreRef.current = editStore;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const totalOutputDuration = useMemo(
    () => editStore.playbackClips.reduce((sum, c) => sum + clipOutputDuration(c), 0),
    [editStore.playbackClips]
  );
  const totalDurationRef = useRef(totalOutputDuration);
  totalDurationRef.current = totalOutputDuration;

  // Prune stale selections automatically when clips/overlays are deleted or undone.
  useEffect(() => {
    const pruned = pruneStaleSelection(selection, editStore.editState);
    if (pruned !== selection) {
      dispatchSelection({ type: "set", selection: pruned });
    }
  }, [selection, editStore.editState]);

  // Reset transient selection and canvas mode when switching open files.
  useEffect(() => {
    dispatchSelection({ type: "clear" });
    setCanvasModeState("select");
  }, [activeFilePath]);

  // Esc disarms any active placement tool (place-text / place-image / place-blur / place-pip).
  const isPlacingAny =
    canvasMode === "place-text" ||
    canvasMode === "place-image" ||
    canvasMode === "place-blur" ||
    canvasMode === "place-pip";
  useEffect(() => {
    if (!isPlacingAny) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setCanvasModeState("select");
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isPlacingAny]);

  const setCanvasMode = useCallback((mode: EditorCanvasMode) => {
    setCanvasModeState(mode);
  }, []);

  const toggleCanvasMode = useCallback((mode: Exclude<EditorCanvasMode, "select">) => {
    setCanvasModeState((prev) => (prev === mode ? "select" : mode));
  }, []);

  // Register deterministic store-level command handlers once on the bus.
  useEffect(() => {
    return registerStoreCommands({
      bus: commandBus,
      getEditStore: () => editStoreRef.current,
      getSelection: () => selectionRef.current,
      dispatchSelection,
      setCanvasMode,
      getOutputTime: getPlayheadOutputTime,
      getTotalDuration: () => totalDurationRef.current,
    });
  }, [commandBus, setCanvasMode]);

  // Layout actions (persisted to localStorage).
  const updateLayout = useCallback((patch: Partial<EditorLayoutState>) => {
    setLayout((prev) => {
      const next = sanitizeEditorLayout({ ...prev, ...patch });
      saveEditorLayout(next);
      return next;
    });
  }, []);

  const setWorkspaceMode = useCallback(
    (workspaceMode: EditorLayoutState["workspaceMode"]) => updateLayout({ workspaceMode }),
    [updateLayout]
  );
  const setActivePage = useCallback(
    (activePage: EditorWorkspacePage) => {
      const leftByPage: Partial<Record<EditorWorkspacePage, StudioLeftTab>> = {
        media: "media",
        edit: "media",
        motion: "scenes",
        color: "effects",
        audio: "audio",
      };
      const nextLeft = leftByPage[activePage];
      updateLayout({
        activePage,
        ...(nextLeft ? { leftTab: nextLeft, leftRailOpen: true } : {}),
        ...(activePage === "color" || activePage === "motion" || activePage === "audio" || activePage === "deliver"
          ? { rightTab: "inspector", rightInspectorOpen: true }
          : {}),
      });
      if (activePage === "deliver") {
        void commandBus.dispatch({ type: "panel.open", panel: "export-options" }, "ui");
      }
    },
    [updateLayout, commandBus]
  );
  const setPlaybackResolution = useCallback(
    (playbackResolution: PlaybackResolution) => updateLayout({ playbackResolution }),
    [updateLayout]
  );
  const toggleDualMonitor = useCallback(() => {
    setLayout((prev) => {
      const next = sanitizeEditorLayout({ ...prev, dualMonitorOpen: !prev.dualMonitorOpen });
      saveEditorLayout(next);
      return next;
    });
  }, []);
  const toggleDropFrameTimecode = useCallback(() => {
    setLayout((prev) => {
      const next = sanitizeEditorLayout({
        ...prev,
        dropFrameTimecode: !prev.dropFrameTimecode,
      });
      saveEditorLayout(next);
      return next;
    });
  }, []);
  const setLeftTab = useCallback(
    (leftTab: StudioLeftTab) => updateLayout({ leftTab, leftRailOpen: true }),
    [updateLayout]
  );
  const setRightTab = useCallback(
    (rightTab: StudioRightTab) => updateLayout({ rightTab, rightInspectorOpen: true }),
    [updateLayout]
  );
  const toggleLeftRail = useCallback(() => {
    setLayout((prev) => {
      const next = sanitizeEditorLayout({ ...prev, leftRailOpen: !prev.leftRailOpen });
      saveEditorLayout(next);
      return next;
    });
  }, []);
  const toggleRightInspector = useCallback(() => {
    setLayout((prev) => {
      const next = sanitizeEditorLayout({
        ...prev,
        rightInspectorOpen: !prev.rightInspectorOpen,
      });
      saveEditorLayout(next);
      return next;
    });
  }, []);

  // Backward-compatible selection setters (each routes through the single reducer).
  const clearSelection = useCallback(() => dispatchSelection({ type: "clear" }), []);
  const setSelectedOverlayId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-text", id }),
    []
  );
  const setSelectedImageOverlayId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-image", id }),
    []
  );
  const setSelectedBlurOverlayId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-blur", id }),
    []
  );
  const setSelectedPipOverlayId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-pip", id }),
    []
  );
  const setSelectedAudioId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-audio", id }),
    []
  );
  const setSelectedAdjustmentId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-adjustment", id }),
    []
  );
  const setSelectedSceneId = useCallback(
    (id: string | null) => dispatchSelection({ type: "select-scene", id }),
    []
  );
  const setSelectedClipIds = useCallback(
    (ids: string[], primaryId?: string) =>
      dispatchSelection({ type: "select-clips", ids, primaryId }),
    []
  );

  // Moving a keyframed overlay updates/inserts its keyframe at the playhead rather than its base x/y.
  const keyframeAwarePatch = useCallback(
    <P extends { x?: number; y?: number; keyframes?: OverlayKeyframe[] }>(
      overlay:
        | {
            x: number;
            y: number;
            startTime: number;
            endTime: number;
            keyframes?: OverlayKeyframe[];
            track?: OverlayTrackInfo;
          }
        | undefined,
      patch: P
    ): P => {
      if (!overlay?.keyframes?.length || patch.keyframes !== undefined) return patch;
      const dx = patch.x !== undefined ? patch.x - overlay.x : 0;
      const dy = patch.y !== undefined ? patch.y - overlay.y : 0;
      if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return patch;
      if (overlay.track) {
        return {
          ...patch,
          keyframes: overlay.keyframes.map((k) => ({ ...k, x: k.x + dx, y: k.y + dy })),
        } as P;
      }
      const local = Math.max(
        0,
        Math.min(overlay.endTime - overlay.startTime, getPlayheadOutputTime() - overlay.startTime)
      );
      const state = keyframeStateAt(overlay.keyframes, local)!;
      const here = keyframeAt(overlay.keyframes, local);
      const { x: _x, y: _y, ...rest } = patch;
      return {
        ...rest,
        keyframes: upsertKeyframe(overlay.keyframes, {
          time: here?.time ?? local,
          easing: here?.easing ?? "ease",
          ...state,
          x: state.x + dx,
          y: state.y + dy,
        }),
      } as P;
    },
    []
  );

  const getSnapshot = useCallback((): EditorProjectSnapshot => {
    const store = editStoreRef.current;
    return buildEditorSnapshot({
      filePath: activeFilePath,
      fileName: activeFileName,
      editState: store.editState,
      playheadTime: getPlayheadOutputTime(),
      isPlaying,
      canUndo: store.canUndo,
      canRedo: store.canRedo,
      undoLabel: store.undoTopLabel,
      selection: selectionRef.current,
      canvasMode,
    });
  }, [activeFilePath, activeFileName, isPlaying, canvasMode]);

  // Listen for live requests from Briefcast's optional loopback MCP server whenever a video is open.
  useEditorMcpBridge({
    enabled: !!activeFilePath,
    commandBus,
    getSnapshot,
  });

  return useMemo(
    () => ({
      editStore,
      activeFilePath,
      activeFileName,
      isPlaying,
      totalOutputDuration,

      selection,
      dispatchSelection,
      clearSelection,
      selectedClipIds: getSelectedClipIds(selection),
      primarySelectedClipId: getPrimarySelectedClipId(selection),
      selectedOverlayId: getSelectedTextId(selection),
      selectedImageOverlayId: getSelectedImageId(selection),
      selectedBlurOverlayId: getSelectedBlurId(selection),
      selectedPipOverlayId: getSelectedPipId(selection),
      selectedAudioId: getSelectedAudioId(selection),
      selectedAdjustmentId: getSelectedAdjustmentId(selection),
      selectedSceneId: getSelectedSceneId(selection),
      selectedEdge: getSelectedEdge(selection),
      setSelectedOverlayId,
      setSelectedImageOverlayId,
      setSelectedBlurOverlayId,
      setSelectedPipOverlayId,
      setSelectedAudioId,
      setSelectedAdjustmentId,
      setSelectedSceneId,
      setSelectedClipIds,

      canvasMode,
      setCanvasMode,
      toggleCanvasMode,
      isPlacingText: canvasMode === "place-text",
      isPlacingImage: canvasMode === "place-image",
      isPlacingBlur: canvasMode === "place-blur",
      isPlacingPip: canvasMode === "place-pip",
      isCroppingClip: canvasMode === "crop-clip",
      isMarkingBubble: canvasMode === "mark-bubble",
      isFinding: canvasMode === "find-hide",

      activeClipEffects,
      setActiveClipEffects,
      reframePreview,
      setReframePreview,
      noiseReductionStatus,
      setNoiseReductionStatus,

      visibleMotionTrackId,
      setVisibleMotionTrackId,
      motionTrackingBridgeRef,

      layout,
      updateLayout,
      setWorkspaceMode,
      setActivePage,
      setPlaybackResolution,
      toggleDualMonitor,
      toggleDropFrameTimecode,
      trimMode,
      setTrimMode,
      engineSession,
      setLeftTab,
      setRightTab,
      toggleLeftRail,
      toggleRightInspector,

      leftRailHost,
      setLeftRailHost,
      rightInspectorHost,
      setRightInspectorHost,
      scenePanelHost,
      setScenePanelHost,
      textPanelHost,
      setTextPanelHost,
      selectedSceneElementId,
      setSelectedSceneElementId,
      selectedSceneElementIds,
      setSelectedSceneElementIds,
      toggleSceneElementId,

      commandBus,
      getSnapshot,
      keyframeAwarePatch,
    }),
    [
      editStore,
      activeFilePath,
      activeFileName,
      isPlaying,
      totalOutputDuration,
      selection,
      clearSelection,
      setSelectedOverlayId,
      setSelectedImageOverlayId,
      setSelectedBlurOverlayId,
      setSelectedPipOverlayId,
      setSelectedAudioId,
      setSelectedAdjustmentId,
      setSelectedSceneId,
      setSelectedClipIds,
      canvasMode,
      setCanvasMode,
      toggleCanvasMode,
      activeClipEffects,
      reframePreview,
      noiseReductionStatus,
      visibleMotionTrackId,
      layout,
      updateLayout,
      setWorkspaceMode,
      setActivePage,
      setPlaybackResolution,
      toggleDualMonitor,
      toggleDropFrameTimecode,
      trimMode,
      engineSession,
      setLeftTab,
      setRightTab,
      toggleLeftRail,
      toggleRightInspector,
      leftRailHost,
      rightInspectorHost,
      scenePanelHost,
      textPanelHost,
      selectedSceneElementId,
      setSelectedSceneElementId,
      selectedSceneElementIds,
      toggleSceneElementId,
      commandBus,
      getSnapshot,
      keyframeAwarePatch,
    ]
  );
}
