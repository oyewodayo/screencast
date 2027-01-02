// src/components/docker/useTimelineKeyboardShortcuts.ts
//
// Extracted domain hook owning all document-level keyboard shortcuts for VideoTimelineDocker:
// Undo/Redo (Ctrl+Z/Y), Copy/Cut (Ctrl+C/X), Duplicate (Ctrl+D), Select All (Ctrl+A),
// Markers (M / Shift+M / Alt+M), Zoom (+/-), Pro NLE Tools (V/C/B/N/Y/U), Split (S),
// Frame Step (,/.), J/K/L Shuttle, and Delete/Backspace.

import { useEffect, type Dispatch, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import type { EditorController } from "../../editor";
import type { UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { copyItems, emptyClipboardItems } from "../../utils/timelineClipboard";
import type { TimelineToolMode } from "./ToolModePopover";

export interface UseTimelineKeyboardShortcutsInput {
  rootRef: RefObject<HTMLDivElement | null>;
  trackAreaRef: RefObject<HTMLDivElement | null>;
  lastSelectedRef: MutableRefObject<"clips" | "overlay" | null>;
  editStore: UseVideoEditStoreResult;
  editorCtx: EditorController | null;
  selectedClipId: string | null;
  selectedClipIds: string[];
  setSelectedClipIds: (ids: string[]) => void;
  selectedOverlayId: string | null;
  selectedImageOverlayId: string | null;
  selectedBlurOverlayId: string | null;
  selectedAdjustmentId: string | null;
  selectedAudioOverlayId: string | null;
  selectedPipOverlayId: string | null;
  onSelectOverlay?: (id: string | null) => void;
  onSelectImageOverlay?: (id: string | null) => void;
  onSelectBlurOverlay?: (id: string | null) => void;
  onSelectAdjustment?: (id: string | null) => void;
  onSelectPipOverlay?: (id: string | null) => void;
  setSelectedAudioOverlayId: (id: string | null) => void;
  setAudioPopoverAnchor: (anchor: null) => void;
  setActiveMarkerPopover: (popover: { id: string; left: number; top: number } | null) => void;
  getCurrentOutputTime: () => number;
  pxPerSec: number;
  minPxPerSec: number;
  maxPxPerSec: number;
  setPxPerSec: Dispatch<SetStateAction<number>>;
  setToolMode: (mode: TimelineToolMode) => void;
  seekToOutputTime: (time: number) => void;
  guardTrackLocked: () => boolean;
  handleSplit: () => void;
  handleDeleteSegment: () => void;
}

export function useTimelineKeyboardShortcuts(input: UseTimelineKeyboardShortcutsInput): void {
  const {
    rootRef,
    trackAreaRef,
    lastSelectedRef,
    editStore,
    editorCtx,
    selectedClipId,
    selectedClipIds,
    setSelectedClipIds,
    selectedOverlayId,
    selectedImageOverlayId,
    selectedBlurOverlayId,
    selectedAdjustmentId,
    selectedAudioOverlayId,
    selectedPipOverlayId,
    onSelectOverlay,
    onSelectImageOverlay,
    onSelectBlurOverlay,
    onSelectAdjustment,
    onSelectPipOverlay,
    setSelectedAudioOverlayId,
    setAudioPopoverAnchor,
    setActiveMarkerPopover,
    getCurrentOutputTime,
    pxPerSec,
    minPxPerSec,
    maxPxPerSec,
    setPxPerSec,
    setToolMode,
    seekToOutputTime,
    guardTrackLocked,
    handleSplit,
    handleDeleteSegment,
  } = input;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (rootRef.current && rootRef.current.offsetParent === null) return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === "z") {
        e.preventDefault();
        if (e.shiftKey) editStore.redo();
        else editStore.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === "y") {
        e.preventDefault();
        editStore.redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (key === "c" || key === "x")) {
        const items = emptyClipboardItems();
        const one = <T extends { id: string }>(list: T[], id: string | null) => list.filter((o) => o.id === id);
        if (lastSelectedRef.current === "clips" && selectedClipIds.length > 0) items.clips = editStore.clips.filter((c) => selectedClipIds.includes(c.id));
        else if (selectedOverlayId) items.textOverlays = one(editStore.textOverlays, selectedOverlayId);
        else if (selectedImageOverlayId) items.imageOverlays = one(editStore.imageOverlays, selectedImageOverlayId);
        else if (selectedBlurOverlayId) items.blurOverlays = one(editStore.blurOverlays, selectedBlurOverlayId);
        else if (selectedAdjustmentId) items.adjustmentLayers = one(editStore.adjustmentLayers, selectedAdjustmentId);
        else if (selectedAudioOverlayId) items.audioOverlays = one(editStore.audioOverlays, selectedAudioOverlayId);
        else if (selectedPipOverlayId) items.pipOverlays = one(editStore.pipOverlays, selectedPipOverlayId);
        else if (selectedClipIds.length > 0) items.clips = editStore.clips.filter((c) => selectedClipIds.includes(c.id));
        else return;
        e.preventDefault();
        void copyItems(items);
        if (key === "x" && items.clips.length > 0) {
          if (editStore.clips.length > selectedClipIds.length) {
            editStore.deleteClips(selectedClipIds);
            setSelectedClipIds([]);
          }
        } else if (key === "x") {
          if (selectedOverlayId) {
            editStore.deleteTextOverlay(selectedOverlayId);
            onSelectOverlay?.(null);
          } else if (selectedImageOverlayId) {
            editStore.deleteImageOverlay(selectedImageOverlayId);
            onSelectImageOverlay?.(null);
          } else if (selectedBlurOverlayId) {
            editStore.deleteBlurOverlay(selectedBlurOverlayId);
            onSelectBlurOverlay?.(null);
          } else if (selectedAdjustmentId) {
            editStore.deleteAdjustmentLayer(selectedAdjustmentId);
            onSelectAdjustment?.(null);
          } else if (selectedAudioOverlayId) {
            editStore.deleteAudioOverlay(selectedAudioOverlayId);
            setSelectedAudioOverlayId(null);
            setAudioPopoverAnchor(null);
          } else if (selectedPipOverlayId) {
            editStore.deletePipOverlay(selectedPipOverlayId);
            onSelectPipOverlay?.(null);
          } else if (items.clips.length > 0 && editStore.clips.length > selectedClipIds.length) {
            editStore.deleteClips(selectedClipIds);
            setSelectedClipIds([]);
          }
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && key === "d") {
        e.preventDefault();
        if (selectedOverlayId) {
          onSelectOverlay?.(editStore.duplicateTextOverlay(selectedOverlayId));
        } else if (selectedImageOverlayId) {
          onSelectImageOverlay?.(editStore.duplicateImageOverlay(selectedImageOverlayId));
        } else if (selectedBlurOverlayId) {
          onSelectBlurOverlay?.(editStore.duplicateBlurOverlay(selectedBlurOverlayId));
        } else if (selectedAdjustmentId) {
          onSelectAdjustment?.(editStore.duplicateAdjustmentLayer(selectedAdjustmentId));
        } else if (selectedAudioOverlayId) {
          setSelectedAudioOverlayId(editStore.duplicateAudioOverlay(selectedAudioOverlayId));
          setAudioPopoverAnchor(null);
        } else if (selectedClipIds.length > 0) {
          if (guardTrackLocked()) return;
          editStore.duplicateClips(selectedClipIds);
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && key === "a") {
        if (editStore.clips.length === 0) return;
        e.preventDefault();
        onSelectOverlay?.(null);
        onSelectImageOverlay?.(null);
        onSelectBlurOverlay?.(null);
        onSelectPipOverlay?.(null);
        setSelectedAudioOverlayId(null);
        setAudioPopoverAnchor(null);
        setSelectedClipIds(editStore.clips.map((c) => c.id));
        return;
      }
      if (e.key === "Escape" && selectedClipIds.length > 1) {
        setSelectedClipIds(selectedClipId ? [selectedClipId] : []);
        return;
      }

      if (!e.ctrlKey && !e.metaKey && key === "m") {
        e.preventDefault();
        const currentOutputTime = getCurrentOutputTime();
        if (e.shiftKey) {
          const prev =
            [...editStore.markers].reverse().find((m) => m.time < currentOutputTime - 0.05) ??
            editStore.markers[editStore.markers.length - 1];
          if (prev) seekToOutputTime(prev.time);
          return;
        }
        if (e.altKey) {
          const next =
            editStore.markers.find((m) => m.time > currentOutputTime + 0.05) ??
            editStore.markers[0];
          if (next) seekToOutputTime(next.time);
          return;
        }
        const created = editStore.addMarker(currentOutputTime, "", "sky");
        if (created) {
          const scrollRect = trackAreaRef.current?.getBoundingClientRect();
          const left = scrollRect
            ? Math.max(
                16,
                Math.min(
                  window.innerWidth - 260,
                  scrollRect.left + created.time * pxPerSec - (trackAreaRef.current?.scrollLeft ?? 0)
                )
              )
            : Math.max(16, window.innerWidth / 2 - 120);
          const top = scrollRect ? Math.max(16, scrollRect.top - 156) : Math.max(16, window.innerHeight - 240);
          setActiveMarkerPopover({ id: created.id, left, top });
        }
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          setPxPerSec((z) => Math.min(maxPxPerSec, z * 1.25));
          return;
        }
        if (e.key === "-") {
          e.preventDefault();
          setPxPerSec((z) => Math.max(minPxPerSec, z * 0.8));
          return;
        }
        if (key === "v") {
          e.preventDefault();
          setToolMode("select");
          return;
        }
        if (key === "c") {
          e.preventDefault();
          setToolMode("razor");
          return;
        }
        if (key === "b") {
          e.preventDefault();
          setToolMode("ripple");
          return;
        }
        if (key === "n") {
          e.preventDefault();
          setToolMode("roll");
          return;
        }
        if (key === "y") {
          e.preventDefault();
          setToolMode("slip");
          return;
        }
        if (key === "u") {
          e.preventDefault();
          setToolMode("slide");
          return;
        }
        if (key === "s") {
          e.preventDefault();
          handleSplit();
          return;
        }
        if (e.key === "," || e.key === ".") {
          e.preventDefault();
          void editorCtx?.commandBus.dispatch(
            { type: "transport.stepFrame", frames: e.key === "," ? -1 : 1 },
            "shortcut"
          );
          return;
        }
        if (key === "j" || key === "k" || key === "l") {
          e.preventDefault();
          void editorCtx?.commandBus.dispatch(
            {
              type: "transport.shuttle",
              direction: key === "j" ? "reverse" : key === "k" ? "stop" : "forward",
            },
            "shortcut"
          );
          return;
        }
      }

      if (e.key !== "Delete" && e.key !== "Backspace") return;

      if (selectedOverlayId) {
        e.preventDefault();
        editStore.deleteTextOverlay(selectedOverlayId);
        onSelectOverlay?.(null);
      } else if (selectedImageOverlayId) {
        e.preventDefault();
        editStore.deleteImageOverlay(selectedImageOverlayId);
        onSelectImageOverlay?.(null);
      } else if (selectedBlurOverlayId) {
        e.preventDefault();
        editStore.deleteBlurOverlay(selectedBlurOverlayId);
        onSelectBlurOverlay?.(null);
      } else if (selectedAdjustmentId) {
        e.preventDefault();
        editStore.deleteAdjustmentLayer(selectedAdjustmentId);
        onSelectAdjustment?.(null);
      } else if (selectedAudioOverlayId) {
        e.preventDefault();
        editStore.deleteAudioOverlay(selectedAudioOverlayId);
        setSelectedAudioOverlayId(null);
        setAudioPopoverAnchor(null);
      } else if (selectedPipOverlayId || selectedClipId) {
        e.preventDefault();
        handleDeleteSegment();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedOverlayId,
    selectedImageOverlayId,
    selectedBlurOverlayId,
    selectedAdjustmentId,
    selectedAudioOverlayId,
    selectedPipOverlayId,
    selectedClipId,
    selectedClipIds.join(),
    editStore,
  ]);
}
