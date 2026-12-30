// src/components/docker/useTimelineAudioInteractions.ts
//
// Extracted domain hook from VideoTimelineDocker.tsx owning audio-overlay file placement,
// drag-to-move, edge-trim resize preview/commit, row packing, volume automation height/scroll,
// and fade calculations.

import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  packAudioRows,
  resizeAudioOverlayTime as resizeAudioOverlayTimeHandler,
} from "../../handlers/videoEditHandlers";
import {
  MIN_AUDIO_START_ROOM_SEC,
  type UseVideoEditStoreResult,
} from "../../hooks/useVideoEditStore";
import { joinFades } from "../../utils/audioJoins";
import { FILE_CATEGORY_EXTENSIONS } from "../../utils/fileCategory";
import { readPreviewHead } from "../../utils/previewHead";
import type { AudioOverlay } from "../../utils/videoEditTypes";
import {
  AUDIO_ROW_HEIGHT,
  AUTOMATION_ROW_HEIGHT,
  snapToTargets,
} from "./timelineHelpers";
import type { TimelineToolMode } from "./ToolModePopover";

const CLICK_DRAG_THRESHOLD_PX = 4;

export interface UseTimelineAudioInteractionsInput {
  editStore: UseVideoEditStoreResult;
  trackAreaRef: RefObject<HTMLDivElement | null>;
  isPlacingAudio: boolean;
  setIsPlacingAudio: (val: boolean) => void;
  toolMode: TimelineToolMode;
  pxPerSec: number;
  totalOutputDuration: number;
  selectedAudioOverlayId: string | null;
  setSelectedAudioOverlayId: (id: string | null) => void;
  audioSelection: string[];
  setAudioSelection: Dispatch<SetStateAction<string[]>>;
  setAudioPopoverAnchor: (anchor: { left: number; top: number } | null) => void;
  getCurrentOutputTime: () => number;
  getOverlaySnapTargets: () => number[];
  outputTimeFromClientX: (clientX: number) => number;
  seekToOutputTime: (outputTime: number) => void;
}

export function useTimelineAudioInteractions(input: UseTimelineAudioInteractionsInput) {
  const {
    editStore,
    trackAreaRef,
    isPlacingAudio,
    setIsPlacingAudio,
    toolMode,
    pxPerSec,
    totalOutputDuration,
    selectedAudioOverlayId,
    setSelectedAudioOverlayId,
    audioSelection,
    setAudioSelection,
    setAudioPopoverAnchor,
    getCurrentOutputTime,
    getOverlaySnapTargets,
    outputTimeFromClientX,
    seekToOutputTime,
  } = input;

  const placeAudioContextRef = useRef({ currentOutputTime: 0, totalOutputDuration: 0 });
  useEffect(() => {
    placeAudioContextRef.current = {
      currentOutputTime: getCurrentOutputTime(),
      totalOutputDuration,
    };
  });

  useEffect(() => {
    if (!isPlacingAudio) return;
    const { currentOutputTime, totalOutputDuration: totalDur } = placeAudioContextRef.current;
    let cancelled = false;
    (async () => {
      try {
        const selected = await openFileDialog({
          multiple: false,
          filters: [{ name: "Audio", extensions: FILE_CATEGORY_EXTENSIONS.audio }],
        });
        if (cancelled || !selected || Array.isArray(selected)) return;

        const info = await invoke<Record<string, string>>("get_conversion_info", {
          inputPath: selected,
        });
        const match = info.duration?.match(/[\d.]+/);
        const sourceDuration = match ? parseFloat(match[0]) : NaN;
        if (cancelled || !Number.isFinite(sourceDuration) || sourceDuration <= 0) return;

        const startTime =
          currentOutputTime < totalDur - MIN_AUDIO_START_ROOM_SEC ? currentOutputTime : 0;
        const endTime = startTime + sourceDuration;

        const id = editStore.addAudioOverlay(selected, sourceDuration, startTime, endTime);
        setSelectedAudioOverlayId(id);
      } catch (err) {
        console.error("Failed to add audio overlay:", err);
      } finally {
        if (!cancelled) setIsPlacingAudio(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlacingAudio]);

  const [audioOverlayDrag, setAudioOverlayDrag] = useState<null | {
    id: string;
    startClientX: number;
    startTime: number;
    duration: number;
    isDragging: boolean;
    liveStartTime: number;
  }>(null);

  const [audioOverlayResizeDrag, setAudioOverlayResizeDrag] = useState<null | {
    id: string;
    edge: "start" | "end";
    startClientX: number;
    liveValue: number;
  }>(null);

  const renderAudioOverlays: AudioOverlay[] = editStore.audioOverlays.map((o) => {
    if (audioOverlayResizeDrag && o.id === audioOverlayResizeDrag.id) {
      return audioOverlayResizeDrag.edge === "start"
        ? { ...o, startTime: audioOverlayResizeDrag.liveValue }
        : { ...o, endTime: audioOverlayResizeDrag.liveValue };
    }
    if (audioOverlayDrag && o.id === audioOverlayDrag.id) {
      return {
        ...o,
        startTime: audioOverlayDrag.liveStartTime,
        endTime: audioOverlayDrag.liveStartTime + audioOverlayDrag.duration,
      };
    }
    return o;
  });

  const audioRows = packAudioRows(renderAudioOverlays);
  const audioFades = joinFades(renderAudioOverlays);

  const [automationOpenId, setAutomationOpenId] = useState<string | null>(null);
  const automationRow = automationOpenId ? audioRows.rowOf.get(automationOpenId) ?? null : null;
  const [trackScrollLeft, setTrackScrollLeft] = useState(0);

  useEffect(() => {
    const area = trackAreaRef.current;
    if (!automationOpenId || !area) return;
    const update = () => setTrackScrollLeft(area.scrollLeft);
    update();
    area.addEventListener("scroll", update, { passive: true });
    return () => area.removeEventListener("scroll", update);
  }, [automationOpenId, trackAreaRef]);

  useEffect(() => {
    if (!automationOpenId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAutomationOpenId(null);
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.("[data-audio-overlay-popover], [data-mixer-panel], [role='menu']"))
        return;
      const chip = target?.closest?.("[data-audio-chip]");
      if (chip?.getAttribute("data-audio-chip") !== automationOpenId) setAutomationOpenId(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [automationOpenId]);

  const audioRowHeight = (row: number) =>
    row === automationRow ? AUTOMATION_ROW_HEIGHT : AUDIO_ROW_HEIGHT;

  const audioRowTop = (row: number) => {
    let y = 0;
    for (let r = 0; r < row; r++) y += audioRowHeight(r);
    return y;
  };

  const selectAudioOverlay = (id: string, e: React.PointerEvent) => {
    setSelectedAudioOverlayId(id);
    setAudioPopoverAnchor({
      left: e.currentTarget.getBoundingClientRect().left,
      top: e.currentTarget.getBoundingClientRect().bottom + 6,
    });
  };

  const beginAudioOverlayResizeDrag =
    (overlay: AudioOverlay, edge: "start" | "end") => (e: React.PointerEvent) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      selectAudioOverlay(overlay.id, e);
      setAudioOverlayResizeDrag({
        id: overlay.id,
        edge,
        startClientX: e.clientX,
        liveValue: edge === "start" ? overlay.startTime : overlay.endTime,
      });
    };

  const handleAudioOverlayResizeDragMove = (e: React.PointerEvent) => {
    if (!audioOverlayResizeDrag) return;
    e.stopPropagation();
    const overlay = editStore.audioOverlays.find((o) => o.id === audioOverlayResizeDrag.id);
    if (!overlay) return;
    const deltaSec = (e.clientX - audioOverlayResizeDrag.startClientX) / pxPerSec;
    const raw = snapToTargets(
      (audioOverlayResizeDrag.edge === "start" ? overlay.startTime : overlay.endTime) + deltaSec,
      getOverlaySnapTargets(),
      pxPerSec
    );
    const preview = resizeAudioOverlayTimeHandler(
      [overlay],
      overlay.id,
      audioOverlayResizeDrag.edge,
      Number.POSITIVE_INFINITY,
      raw
    )[0];
    const liveValue =
      audioOverlayResizeDrag.edge === "start" ? preview.startTime : preview.endTime;
    setAudioOverlayResizeDrag((prev) => (prev ? { ...prev, liveValue } : prev));
  };

  const endAudioOverlayResizeDrag = () => {
    if (!audioOverlayResizeDrag) return;
    const { id, edge, liveValue } = audioOverlayResizeDrag;
    setAudioOverlayResizeDrag(null);
    editStore.resizeAudioOverlayTime(id, edge, liveValue);
  };

  const beginAudioOverlayDrag = (overlay: AudioOverlay) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button === 2) return;
    if (toolMode === "razor") {
      const second = editStore.splitAudioOverlay(overlay.id, outputTimeFromClientX(e.clientX));
      if (second) {
        setSelectedAudioOverlayId(second);
        setAudioPopoverAnchor(null);
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setAudioOverlayDrag({
      id: overlay.id,
      startClientX: e.clientX,
      startTime: overlay.startTime,
      duration: overlay.endTime - overlay.startTime,
      isDragging: false,
      liveStartTime: overlay.startTime,
    });
  };

  const handleAudioOverlayDragMove = (e: React.PointerEvent) => {
    if (!audioOverlayDrag) return;
    e.stopPropagation();
    const moved = Math.abs(e.clientX - audioOverlayDrag.startClientX) >= CLICK_DRAG_THRESHOLD_PX;
    const deltaSec = (e.clientX - audioOverlayDrag.startClientX) / pxPerSec;
    const raw = snapToTargets(
      audioOverlayDrag.startTime + deltaSec,
      getOverlaySnapTargets(),
      pxPerSec
    );
    const liveStartTime = Math.max(
      0,
      editStore.clips.length === 0
        ? raw
        : Math.min(raw, totalOutputDuration - MIN_AUDIO_START_ROOM_SEC)
    );
    setAudioOverlayDrag((prev) =>
      prev ? { ...prev, isDragging: prev.isDragging || moved, liveStartTime } : prev
    );
  };

  const endAudioOverlayDrag = (e: React.PointerEvent) => {
    if (!audioOverlayDrag) return;
    const { id, isDragging, liveStartTime, duration } = audioOverlayDrag;
    setAudioOverlayDrag(null);
    if (isDragging) {
      editStore.moveAudioOverlayTime(id, liveStartTime);
    } else if (e.ctrlKey || e.metaKey) {
      const next = audioSelection.includes(id)
        ? audioSelection.filter((x) => x !== id)
        : [...audioSelection, id];
      const primary = next.includes(selectedAudioOverlayId ?? "")
        ? selectedAudioOverlayId
        : next[next.length - 1] ?? null;
      setAudioSelection(next);
      setSelectedAudioOverlayId(primary);
      return;
    } else {
      const head = readPreviewHead(id);
      const o = editStore.audioOverlays.find((a) => a.id === id);
      if (head && head.visible && o) {
        head.seek(
          o.trimStart + (e.clientX - e.currentTarget.getBoundingClientRect().left) / pxPerSec
        );
        return;
      }
    }
    selectAudioOverlay(id, e);
    const curOut = getCurrentOutputTime();
    if (curOut < liveStartTime || curOut >= liveStartTime + duration) {
      seekToOutputTime(liveStartTime);
    }
  };

  return {
    audioOverlayDrag,
    audioOverlayResizeDrag,
    renderAudioOverlays,
    audioRows,
    audioFades,
    automationOpenId,
    setAutomationOpenId,
    automationRow,
    trackScrollLeft,
    audioRowHeight,
    audioRowTop,
    selectAudioOverlay,
    beginAudioOverlayResizeDrag,
    handleAudioOverlayResizeDragMove,
    endAudioOverlayResizeDrag,
    beginAudioOverlayDrag,
    handleAudioOverlayDragMove,
    endAudioOverlayDrag,
  };
}
