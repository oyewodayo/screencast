// src/hooks/useSidebarDragController.ts
//
// Extracted domain hook from Dashboard.tsx owning pointer-based drag-and-drop of library files
// from the sidebar onto the timeline, sequence rail, project media bin, split-screen zones,
// video frame (as overlay/PiP), or paired Phone Shelf.

import { useState, type MutableRefObject } from "react";
import { dropOnPhone, phoneDropAt } from "../components/PhoneShelf";
import { getFileCategory } from "../utils/fileCategory";
import type { FileEntry } from "../utils/libraryEntries";

const SIDEBAR_DRAG_THRESHOLD_PX = 5;

export interface SidebarDragState {
  file: FileEntry;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  isDragging: boolean;
}

export type SidebarDropTarget = "timeline" | "sequence" | "bin" | "video" | "zone" | null;

export interface UseSidebarDragControllerInput {
  sidebarDragRef: MutableRefObject<SidebarDragState | null>;
  getEditingVideo: () => boolean;
  setDraggingFiles: (files: FileEntry[] | null) => void;
  openFileFromSidebar: (file: FileEntry) => Promise<void> | void;
  addMediaToVideo: (
    path: string,
    how: "insert" | "end" | "overlay",
    at?: { x: number; y: number; frameAspect: number }
  ) => Promise<void> | void;
  setPendingTimelineInsert: (insert: { paths: string[]; clientX: number } | null) => void;
}

export function useSidebarDragController(input: UseSidebarDragControllerInput) {
  const {
    sidebarDragRef,
    getEditingVideo,
    setDraggingFiles,
    openFileFromSidebar,
    addMediaToVideo,
    setPendingTimelineInsert,
  } = input;

  const [dragPoint, setDragPoint] = useState<{
    x: number;
    y: number;
    over: SidebarDropTarget;
  } | null>(null);

  const videoFrameAt = (x: number, y: number): HTMLElement | null => {
    const frame = document.querySelector<HTMLElement>("[data-video-frame]");
    const r = frame?.getBoundingClientRect();
    if (!frame || !r || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    const top = document.elementFromPoint(x, y);
    return top && top.closest(".video-container") ? frame : null;
  };

  const dropTargetAt = (x: number, y: number): SidebarDropTarget => {
    const el = document.elementFromPoint(x, y);
    if (el?.closest("[data-project-bin-drop]")) return "bin";
    if (el?.closest("[data-media-drop]")) return "zone";
    if (el?.closest("[data-sequence-clips-drop]")) return "sequence";
    if (el?.closest("[data-timeline-track]")) return "timeline";
    if (videoFrameAt(x, y) && getEditingVideo()) return "video";
    return null;
  };

  const handleSidebarFilePointerDown = (file: FileEntry) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const category = getFileCategory(file.name);
    if (category !== "video" && category !== "image" && category !== "audio") return;
    if (category !== "video" && !getEditingVideo()) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on touch/synthetic pointers.
    }
    sidebarDragRef.current = {
      file,
      pointerId: e.pointerId,
      pointerType: e.pointerType || "mouse",
      startX: e.clientX,
      startY: e.clientY,
      isDragging: false,
    };
  };

  const handleSidebarFilePointerMove = (e: React.PointerEvent) => {
    const drag = sidebarDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const threshold = drag.pointerType === "touch" ? 10 : SIDEBAR_DRAG_THRESHOLD_PX;
    if (!drag.isDragging) {
      if (Math.hypot(dx, dy) < threshold) return;
      if (
        drag.pointerType === "touch" &&
        !getEditingVideo() &&
        Math.abs(dy) > Math.abs(dx) * 1.2
      ) {
        sidebarDragRef.current = null;
        return;
      }
      drag.isDragging = true;
      setDraggingFiles([drag.file]);
    }
    if (drag.isDragging) {
      const over = dropTargetAt(e.clientX, e.clientY);
      setDragPoint({ x: e.clientX, y: e.clientY, over });
      const cat = getFileCategory(drag.file.name);
      const canInsertSeq = cat === "video" || cat === "image";
      window.dispatchEvent(
        new CustomEvent("briefcast:bin-media-hover", {
          detail: {
            active: over === "bin" && (cat === "video" || cat === "image" || cat === "audio"),
          },
        })
      );
      if (over === "sequence" && canInsertSeq) {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", {
            detail: { clientY: e.clientY, label: drag.file.name },
          })
        );
      } else {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
        );
      }
    }
  };

  const handleSidebarFilePointerUp =
    (file: FileEntry) =>
    (e: React.PointerEvent): Promise<void> | void => {
      const drag = sidebarDragRef.current;
      sidebarDragRef.current = null;
      if (!drag?.isDragging) {
        return openFileFromSidebar(file);
      }
      setDraggingFiles(null);
      setDragPoint(null);
      window.dispatchEvent(
        new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
      );
      window.dispatchEvent(
        new CustomEvent("briefcast:bin-media-hover", { detail: { active: false } })
      );
      const phone = phoneDropAt(e.clientX, e.clientY);
      if (phone) {
        void dropOnPhone(phone, [file.path]);
        return;
      }
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el?.closest("[data-project-bin-drop]")) {
        window.dispatchEvent(
          new CustomEvent("briefcast:bin-media-drop", { detail: { paths: [file.path] } })
        );
        return;
      }
      const zone = el?.closest("[data-media-drop]");
      if (zone) {
        zone.dispatchEvent(
          new CustomEvent("media-drop", { detail: { path: file.path }, bubbles: true })
        );
        return;
      }
      if (el?.closest("[data-sequence-clips-drop]")) {
        const cat = getFileCategory(file.name);
        if (cat === "video" || cat === "image") {
          window.dispatchEvent(
            new CustomEvent("briefcast:seq-media-drop", {
              detail: { paths: [file.path], clientY: e.clientY },
            })
          );
        } else if (cat === "audio") {
          void addMediaToVideo(file.path, "end");
        }
        return;
      }
      if (el?.closest("[data-timeline-track]")) {
        if (getFileCategory(file.name) === "audio") void addMediaToVideo(file.path, "end");
        else setPendingTimelineInsert({ paths: [file.path], clientX: e.clientX });
        return;
      }
      const frame = videoFrameAt(e.clientX, e.clientY);
      if (frame && getEditingVideo()) {
        const r = frame.getBoundingClientRect();
        void addMediaToVideo(file.path, "overlay", {
          x: (e.clientX - r.left) / r.width,
          y: (e.clientY - r.top) / r.height,
          frameAspect: r.width / Math.max(1, r.height),
        });
      }
    };

  return {
    dragPoint,
    setDragPoint,
    videoFrameAt,
    dropTargetAt,
    handleSidebarFilePointerDown,
    handleSidebarFilePointerMove,
    handleSidebarFilePointerUp,
  };
}
