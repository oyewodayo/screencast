// src/components/docker/useTimelineClipInteractions.ts
//
// Extracted domain hook from VideoTimelineDocker.tsx owning active-clip tracking, output-time
// seeking, timeline transport registration, ruler scrubbing, Ctrl+Wheel zoom, clip edge trim
// (Normal / Ripple / Roll), clip body drag (Reorder / Slip / Slide), Razor cuts, and Split/Delete.

import {
  startTransition,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import type { EditorController } from "../../editor";
import { reorderTarget } from "../../handlers/videoEditHandlers";
import type { UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import {
  clipOutputDuration,
  outputOffsetToSource,
  sourceToOutputOffset,
} from "../../utils/clipTiming";
import { registerTimelineTransport } from "../../utils/timelineTransport";
import {
  getNativePlaybackSnapshot,
  getSmoothNativeOutputTime,
  isNativePhotoModeActive,
  nativePlay,
  nativeSeek,
  subscribeNativePlayback,
} from "../../editor/nativePlaybackBus";
import { setPlayheadOutputTime } from "../../utils/playheadStore";
import { sharedPlayheadClock } from "../../utils/smoothPlayheadClock";
import { isImageClipPath, type Clip } from "../../utils/videoEditTypes";
import { findClipIndexAtOutputTime, MIN_CLIP_LENGTH, snapToTargets } from "./timelineHelpers";
import { ADD_BUTTON_ROOM_PX } from "./TimelineTrackWidgets";
import type { TimelineToolMode } from "./ToolModePopover";

const CLICK_DRAG_THRESHOLD_PX = 4;

export interface TimelineResizeDragState {
  id: string;
  edge: "start" | "end";
  startClientX: number;
  startValue: number;
  oppositeBound: number;
  maxEnd: number;
  liveValue: number;
  snapSourceTargets: { source: number; output: number }[];
  speed: number;
  direction: 1 | -1;
}

export interface TimelineClipDragState {
  index: number;
  clip: Clip;
  startClientX: number;
  currentClientX: number;
  isDragging: boolean;
  overIndex: number;
}

export interface UseTimelineClipInteractionsInput {
  editStore: UseVideoEditStoreResult;
  editorCtx: EditorController | null;
  trackAreaRef: RefObject<HTMLDivElement | null>;
  dropVisualRef: MutableRefObject<Map<string, number> | null>;
  renderClips: readonly Clip[];
  baseClips: readonly Clip[];
  laneClips: readonly Clip[];
  outputStarts: readonly number[];
  clipDurations: readonly number[];
  totalOutputDuration: number;
  currentTime: number;
  isPlaying: boolean;
  isAudioOnly: boolean;
  trackLocked: boolean;
  snapEnabled: boolean;
  syncLock: boolean;
  toolMode: TimelineToolMode;
  pxPerSec: number;
  minPxPerSec: number;
  maxPxPerSec: number;
  setPxPerSec: Dispatch<SetStateAction<number>>;
  resizeDrag: TimelineResizeDragState | null;
  setResizeDrag: Dispatch<SetStateAction<TimelineResizeDragState | null>>;
  clipDrag: TimelineClipDragState | null;
  setClipDrag: Dispatch<SetStateAction<TimelineClipDragState | null>>;
  dragPreviewShift: Map<string, number> | null;
  selectedClipId: string | null;
  selectedClipIds: string[];
  setSelectedClipId: (id: string | null) => void;
  setSelectedClipIds: (ids: string[]) => void;
  selectedPipOverlayId: string | null;
  onSelectPipOverlay?: (id: string | null) => void;
  onSelectScene?: (id: string | null) => void;
  selectedAudioOverlayId: string | null;
  setSelectedAudioOverlayId: (id: string | null) => void;
  setAudioPopoverAnchor: (anchor: null) => void;
  setSnapGuideTime: (t: number | null) => void;
  setFollowPlayheadMode: (val: boolean) => void;
  guardTrackLocked: () => boolean;
  onSeek: (sourcePath: string, time: number, resume?: boolean) => void;
  getPlayerTime?: () => number | null;
  getCurrentOutputTime: () => number;
  getBeatTimes: () => number[];
  getChapterMarks: () => { time: number }[];
}

export function useTimelineClipInteractions(input: UseTimelineClipInteractionsInput) {
  const {
    editStore,
    editorCtx,
    trackAreaRef,
    dropVisualRef,
    renderClips,
    baseClips,
    laneClips,
    outputStarts,
    clipDurations,
    totalOutputDuration,
    currentTime,
    isPlaying,
    isAudioOnly,
    trackLocked,
    snapEnabled,
    syncLock,
    toolMode,
    pxPerSec,
    minPxPerSec,
    maxPxPerSec,
    setPxPerSec,
    resizeDrag,
    setResizeDrag,
    clipDrag,
    setClipDrag,
    dragPreviewShift,
    selectedClipId,
    selectedClipIds,
    setSelectedClipId,
    setSelectedClipIds,
    selectedPipOverlayId,
    onSelectPipOverlay,
    onSelectScene,
    selectedAudioOverlayId,
    setSelectedAudioOverlayId,
    setAudioPopoverAnchor,
    setSnapGuideTime,
    setFollowPlayheadMode,
    guardTrackLocked,
    onSeek,
    getPlayerTime,
    getCurrentOutputTime,
    getBeatTimes,
    getChapterMarks,
  } = input;

  const activeClipIndexRef = useRef<number>(-1);
  const [activeClipIndexState, setActiveClipIndexState] = useState<number>(0);
  const setActiveClipIndex = (index: number) => {
    activeClipIndexRef.current = index;
    // Mark timeline active-clip highlight updates as interruptible transitions so rapid 0.13s
    // clip playback across 150+ clips never blocks pointer input, Spacebar pause, or 60fps playhead.
    startTransition(() => {
      setActiveClipIndexState((prev) => (prev === index ? prev : index));
    });
  };
  const lastAppliedTimeRef = useRef<number>(-1);

  const clipAtOutputTime = (outputTime: number): { index: number; sourceTime: number } => {
    if (renderClips.length === 0) return { index: 0, sourceTime: 0 };
    const { index, localOutputOffset } = findClipIndexAtOutputTime(
      outputStarts,
      clipDurations,
      outputTime
    );
    return {
      index,
      sourceTime: outputOffsetToSource(renderClips[index], localOutputOffset),
    };
  };

  const outputTimeFromClientX = (clientX: number): number => {
    const el = trackAreaRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const offsetX = clientX - rect.left + el.scrollLeft;
    return Math.max(0, Math.min(offsetX / pxPerSec, totalOutputDuration));
  };

  const seekToOutputTime = (outputTime: number, resume?: boolean) => {
    const clampedOut = Math.max(0, Math.min(outputTime, totalOutputDuration));
    const { index, sourceTime } = clipAtOutputTime(clampedOut);
    setActiveClipIndex(index);
    lastAppliedTimeRef.current = sourceTime;
    setPlayheadOutputTime(clampedOut);
    sharedPlayheadClock.snap(clampedOut, totalOutputDuration);
    if (isNativePhotoModeActive()) {
      void nativeSeek(clampedOut);
      if (resume && !getNativePlaybackSnapshot().playing) void nativePlay();
      return;
    }
    onSeek(renderClips[index].sourcePath, sourceTime, resume);
  };

  // Keep VideoTimelineDocker's highlighted active clip index in lockstep with Stage 5A's
  // 60 fps Rust Master Clock when the native wgpu::Surface photo engine owns playback.
  useEffect(() => {
    return subscribeNativePlayback(() => {
      if (!isNativePhotoModeActive()) return;
      const idx = getNativePlaybackSnapshot().activeClipIndex;
      if (idx >= 0 && idx < renderClips.length && activeClipIndexRef.current !== idx) {
        setActiveClipIndex(idx);
      }
    });
  }, [renderClips.length]);

  const transportRef = useRef<{
    seekToOutputTime: (t: number) => void;
    outputTimeNow: () => number | null;
  }>({ seekToOutputTime: () => {}, outputTimeNow: () => null });
  transportRef.current = {
    seekToOutputTime: (t: number) => renderClips.length > 0 && seekToOutputTime(t),
    outputTimeNow: () => {
      if (isNativePhotoModeActive()) {
        return getSmoothNativeOutputTime();
      }
      const index = activeClipIndexRef.current;
      const clip = renderClips[index];
      const t = getPlayerTime?.();
      if (!clip || t == null) return null;
      return (
        outputStarts[index] +
        sourceToOutputOffset(clip, Math.max(clip.start, Math.min(clip.end, t)))
      );
    },
  };
  useEffect(
    () =>
      registerTimelineTransport({
        getTime: () => transportRef.current.outputTimeNow(),
        seek: (t) => transportRef.current.seekToOutputTime(t),
      }),
    []
  );

  const scrubRafRef = useRef<number | null>(null);
  const pendingScrubClientXRef = useRef<number | null>(null);
  const scrubPointerIdRef = useRef<number | null>(null);
  const lastAudioScrubMsRef = useRef<number>(0);
  useEffect(
    () => () => {
      if (scrubRafRef.current !== null) cancelAnimationFrame(scrubRafRef.current);
    },
    []
  );

  const maybeScrubNativeAudio = (outputTime: number) => {
    const audioSt = editorCtx?.engineSession.audioStatus;
    if (!audioSt?.available || !editorCtx?.engineSession.playback.audioScrubbing) return;
    if (renderClips.length === 0) return;
    const now = performance.now();
    if (now - lastAudioScrubMsRef.current < 65) return;
    lastAudioScrubMsRef.current = now;
    const { index, sourceTime } = clipAtOutputTime(outputTime);
    const clip = renderClips[index];
    if (!clip || isImageClipPath(clip.sourcePath)) return;
    void editorCtx.engineSession.scrubAudioNative(clip.sourcePath, sourceTime, 32).catch(() => {});
  };

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.pointerType !== "mouse") e.preventDefault();
    setFollowPlayheadMode(true);
    scrubPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure on synthetic/touch pointers.
    }
    seekToOutputTime(outputTimeFromClientX(e.clientX));
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const activeTouchOrCaptured = scrubPointerIdRef.current === e.pointerId;
    if (!activeTouchOrCaptured && e.buttons !== 1) return;
    // Snap visual playhead & red scrub bar immediately on every pointer move for 0ms drag latency.
    sharedPlayheadClock.snap(outputTimeFromClientX(e.clientX), totalOutputDuration);
    pendingScrubClientXRef.current = e.clientX;
    if (scrubRafRef.current === null) {
      scrubRafRef.current = requestAnimationFrame(() => {
        scrubRafRef.current = null;
        const x = pendingScrubClientXRef.current;
        pendingScrubClientXRef.current = null;
        if (x !== null) {
          const outT = outputTimeFromClientX(x);
          seekToOutputTime(outT);
          maybeScrubNativeAudio(outT);
        }
      });
    }
  };

  const handleScrubPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubPointerIdRef.current === e.pointerId) {
      scrubPointerIdRef.current = null;
    }
  };

  const handleFitToWindow = () => {
    const containerWidth = trackAreaRef.current?.clientWidth ?? 0;
    if (totalOutputDuration <= 0 || containerWidth <= 0) return;
    const usableWidth = Math.max(80, containerWidth - ADD_BUTTON_ROOM_PX);
    setPxPerSec(Math.max(minPxPerSec, Math.min(maxPxPerSec, usableWidth / totalOutputDuration)));
  };

  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  useEffect(() => {
    const area = trackAreaRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const oldZoom = pxPerSecRef.current;
      const factor = Math.exp(-e.deltaY * 0.002);
      const nextZoom = Math.max(minPxPerSec, Math.min(maxPxPerSec, oldZoom * factor));
      if (Math.abs(nextZoom - oldZoom) < 1e-4) return;
      const rect = area.getBoundingClientRect();
      const cursorInArea = e.clientX - rect.left;
      const timeAtCursor = (area.scrollLeft + cursorInArea) / oldZoom;
      setPxPerSec(nextZoom);
      requestAnimationFrame(() => {
        if (trackAreaRef.current) {
          trackAreaRef.current.scrollLeft = Math.max(0, timeAtCursor * nextZoom - cursorInArea);
        }
      });
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, [minPxPerSec, maxPxPerSec, setPxPerSec, trackAreaRef]);

  const beginResizeDrag =
    (clip: Clip, index: number, handle: "start" | "end") => (e: React.PointerEvent) => {
      e.stopPropagation();
      if (guardTrackLocked()) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setSelectedClipId(clip.id);
      const direction: 1 | -1 = handle === "start" && isImageClipPath(clip.sourcePath) ? -1 : 1;
      const edge = direction === -1 ? "end" : handle;
      const startValue = edge === "start" ? clip.start : clip.end;
      const oppositeBound = edge === "start" ? clip.end : clip.start;
      const maxEnd = editStore.getSourceDuration(clip.sourcePath) ?? Number.POSITIVE_INFINITY;
      const speed = (clip.end - clip.start) / Math.max(1e-6, clipOutputDuration(clip));
      const clipOutputStart = outputStarts[index];
      const clipOutputEnd = clipOutputStart + clipDurations[index];
      const snapSourceTargets: { source: number; output: number }[] = [];
      if (direction === 1) {
        const candidateOutputs = [
          getCurrentOutputTime(),
          ...getBeatTimes(),
          ...getChapterMarks().map((c) => c.time),
          ...editStore.textOverlays.flatMap((o) => [o.startTime, o.endTime]),
          ...editStore.imageOverlays.flatMap((o) => [o.startTime, o.endTime]),
          ...editStore.blurOverlays.flatMap((o) => [o.startTime, o.endTime]),
          ...editStore.pipOverlays.flatMap((o) => [o.startTime, o.endTime]),
          ...editStore.audioOverlays.flatMap((o) => [o.startTime, o.endTime]),
        ];
        for (const outT of candidateOutputs) {
          if (outT > clipOutputStart + 0.01 && outT < clipOutputEnd - 0.01) {
            snapSourceTargets.push({
              source: outputOffsetToSource(clip, outT - clipOutputStart),
              output: outT,
            });
          }
        }
      }
      setResizeDrag({
        id: clip.id,
        edge,
        startClientX: e.clientX,
        startValue,
        oppositeBound,
        maxEnd,
        liveValue: startValue,
        snapSourceTargets,
        speed,
        direction,
      });
    };

  const handleResizeDragMove = (e: React.PointerEvent) => {
    if (!resizeDrag) return;
    e.stopPropagation();
    const deltaSec =
      ((e.clientX - resizeDrag.startClientX) / pxPerSec) *
      resizeDrag.speed *
      resizeDrag.direction;
    const unsnapped = resizeDrag.startValue + deltaSec;
    let raw = unsnapped;
    let hitOutput: number | null = null;
    if (snapEnabled && !e.altKey && resizeDrag.snapSourceTargets.length > 0) {
      const snapped = snapToTargets(
        unsnapped,
        resizeDrag.snapSourceTargets.map((t) => t.source),
        pxPerSec / resizeDrag.speed
      );
      if (snapped !== unsnapped) {
        raw = snapped;
        hitOutput =
          resizeDrag.snapSourceTargets.find((t) => Math.abs(t.source - snapped) < 1e-6)?.output ??
          null;
      }
    }
    setSnapGuideTime(hitOutput);
    const clamped =
      resizeDrag.edge === "start"
        ? Math.max(0, Math.min(raw, resizeDrag.oppositeBound - MIN_CLIP_LENGTH))
        : Math.min(resizeDrag.maxEnd, Math.max(raw, resizeDrag.oppositeBound + MIN_CLIP_LENGTH));
    setResizeDrag((prev) => (prev ? { ...prev, liveValue: clamped } : prev));
  };

  const endResizeDrag = () => {
    if (!resizeDrag) return;
    const { id, edge, liveValue } = resizeDrag;
    setResizeDrag(null);
    setSnapGuideTime(null);
    if (toolMode === "roll") {
      editStore.rollClipEdge(id, edge, liveValue);
    } else if (toolMode === "ripple") {
      editStore.resizeClipEdge(id, edge, liveValue, true);
    } else {
      editStore.resizeClipEdge(id, edge, liveValue, syncLock);
    }
  };

  const computeOverIndex = (clientX: number): number => {
    const outputPx = outputTimeFromClientX(clientX) * pxPerSec;
    for (let i = 0; i < renderClips.length; i++) {
      const midPx = (outputStarts[i] + clipDurations[i] / 2) * pxPerSec;
      if (outputPx < midPx) return i;
    }
    return renderClips.length;
  };

  const beginClipDrag = (clip: Clip, index: number) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setClipDrag({
      index,
      clip,
      startClientX: e.clientX,
      currentClientX: e.clientX,
      isDragging: false,
      overIndex: index,
    });
  };

  const handleRazorClipPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (guardTrackLocked()) return;
    const { index, sourceTime } = clipAtOutputTime(outputTimeFromClientX(e.clientX));
    editStore.splitAt(index, sourceTime);
  };

  const handleClipPointerDown = (clip: Clip, index: number) => (e: React.PointerEvent) => {
    if (e.button === 2) {
      e.stopPropagation();
      return;
    }
    if (toolMode === "razor") {
      handleRazorClipPointerDown(e);
      return;
    }
    if (!isPlaying) setFollowPlayheadMode(false);
    beginClipDrag(clip, index)(e);
  };

  const handleClipDragMove = (e: React.PointerEvent) => {
    if (!clipDrag) return;
    e.stopPropagation();
    if (trackLocked) return;
    const moved = Math.abs(e.clientX - clipDrag.startClientX) >= CLICK_DRAG_THRESHOLD_PX;
    setClipDrag((prev) =>
      prev
        ? {
            ...prev,
            currentClientX: e.clientX,
            isDragging: prev.isDragging || moved,
            overIndex: computeOverIndex(e.clientX),
          }
        : prev
    );
  };

  const endClipDrag = (e: React.PointerEvent) => {
    if (!clipDrag) return;
    const { index, clip, isDragging, overIndex } = clipDrag;
    setClipDrag(null);
    if (isDragging && toolMode === "slip") {
      const deltaOut = (e.clientX - clipDrag.startClientX) / pxPerSec;
      editStore.slipClip(clip.id, deltaOut * (clip.speed ?? 1));
      return;
    }
    if (isDragging && toolMode === "slide") {
      const deltaOut = (e.clientX - clipDrag.startClientX) / pxPerSec;
      editStore.slideClip(clip.id, deltaOut);
      return;
    }
    if (isDragging) {
      const visual = new Map<string, number>();
      laneClips.forEach((c, i) =>
        visual.set(c.id, outputStarts[i] * pxPerSec + (dragPreviewShift?.get(c.id) ?? 0))
      );
      visual.set(clip.id, outputStarts[index] * pxPerSec + (e.clientX - clipDrag.startClientX));
      dropVisualRef.current = visual;
      if (selectedClipIds.length > 1 && selectedClipIds.includes(clip.id)) {
        editStore.reorderClips(selectedClipIds, overIndex);
      } else {
        editStore.reorderClip(index, reorderTarget(index, overIndex));
      }
    } else if (e.ctrlKey || e.metaKey) {
      setSelectedClipIds(
        selectedClipIds.includes(clip.id)
          ? selectedClipIds.filter((id) => id !== clip.id)
          : [...selectedClipIds, clip.id]
      );
      onSelectPipOverlay?.(null);
    } else if (e.shiftKey && selectedClipId) {
      const anchorIndex = baseClips.findIndex((c) => c.id === selectedClipId);
      const step = index >= anchorIndex ? 1 : -1;
      const run: string[] = [];
      for (let i = anchorIndex; i !== index + step; i += step) run.push(baseClips[i].id);
      setSelectedClipIds(run);
      onSelectPipOverlay?.(null);
    } else {
      onSelectPipOverlay?.(null);
      if (clip.sceneId) {
        setSelectedClipIds([]);
        onSelectScene?.(clip.sceneId);
        editorCtx?.setRightTab("inspector");
        if (!isPlaying) {
          const clipStart = outputStarts[index] ?? 0;
          const clipDur = clipDurations[index] ?? 0;
          seekToOutputTime(clipStart + Math.min(clipDur, 1.5) * 0.9);
        }
        return;
      }
      setSelectedClipId(clip.id);
      onSelectScene?.(null);
      if (!isPlaying) {
        const clipStartOut = outputStarts[index] ?? 0;
        setActiveClipIndex(index);
        lastAppliedTimeRef.current = clip.start;
        setPlayheadOutputTime(clipStartOut);
        sharedPlayheadClock.snap(clipStartOut, totalOutputDuration);
        if (isNativePhotoModeActive()) {
          void nativeSeek(clipStartOut);
        } else {
          onSeek(clip.sourcePath, clip.start);
        }
      }
    }
  };

  const selectedPip = selectedPipOverlayId
    ? editStore.pipOverlays.find((o) => o.id === selectedPipOverlayId)
    : undefined;

  const handleSplit = () => {
    const curOut = getCurrentOutputTime();
    if (selectedAudioOverlayId) {
      const audio = editStore.audioOverlays.find((o) => o.id === selectedAudioOverlayId);
      if (audio && curOut > audio.startTime && curOut < audio.endTime) {
        const second = editStore.splitAudioOverlay(audio.id, curOut);
        if (second) {
          setSelectedAudioOverlayId(second);
          setAudioPopoverAnchor(null);
        }
      }
      return;
    }
    if (selectedPip) {
      if (curOut > selectedPip.startTime && curOut < selectedPip.endTime) {
        editStore.splitPipOverlay(selectedPip.id, curOut);
      }
      return;
    }
    if (guardTrackLocked()) return;
    const idx = activeClipIndexRef.current;
    if (!isAudioOnly && idx >= 0 && idx < baseClips.length) editStore.splitAt(idx, currentTime);
  };

  const handleDeleteSegment = () => {
    if (selectedPip) {
      editStore.deletePipOverlay(selectedPip.id);
      onSelectPipOverlay?.(null);
      return;
    }
    if (guardTrackLocked()) return;
    if (selectedClipIds.length > 1) {
      editStore.deleteClips(selectedClipIds, syncLock);
      setSelectedClipId(null);
      return;
    }
    const selectedIndex = selectedClipId ? baseClips.findIndex((c) => c.id === selectedClipId) : -1;
    const index = selectedIndex !== -1 ? selectedIndex : activeClipIndexRef.current;
    if (isAudioOnly || index < 0 || index >= baseClips.length) return;
    editStore.deleteClipAt(index, syncLock);
    if (selectedIndex !== -1) setSelectedClipId(null);
  };

  return {
    activeClipIndexRef,
    activeClipIndexState,
    setActiveClipIndex,
    lastAppliedTimeRef,
    clipAtOutputTime,
    outputTimeFromClientX,
    seekToOutputTime,
    handleScrubPointerDown,
    handleScrubPointerMove,
    handleScrubPointerEnd,
    handleFitToWindow,
    beginResizeDrag,
    handleResizeDragMove,
    endResizeDrag,
    computeOverIndex,
    beginClipDrag,
    handleRazorClipPointerDown,
    handleClipPointerDown,
    handleClipDragMove,
    endClipDrag,
    selectedPip,
    handleSplit,
    handleDeleteSegment,
  };
}
