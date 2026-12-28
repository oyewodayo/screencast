// src/editor/studio/studioDrag.ts
//
// Typed Drag-and-Drop payloads for dragging Transitions, LUT Looks, Color Filters,
// Visual FX, Camera Motions, Style Macros, Title Looks, and Motion Presets directly
// from StudioLeftRail onto timeline clips or tracks.

import type {
  ClipColorFilter,
  ClipFx,
  ClipKenBurns,
  ClipTransitionIn,
  GradeLookName,
} from "../../utils/videoEditTypes";
import type { StyleMacroPatch } from "../presets/stylePresets";

export const STUDIO_DRAG_MIME = "application/x-briefcast-studio";

export type StudioDragPayload =
  | { kind: "transition"; transition: ClipTransitionIn; label: string }
  | { kind: "look"; look: GradeLookName; intensity: number; label: string }
  | { kind: "color-filter"; colorFilter: ClipColorFilter | null; label: string }
  | { kind: "clip-fx"; fx: ClipFx; label: string }
  | { kind: "ken-burns"; kenBurns: ClipKenBurns; label: string }
  | { kind: "style-macro"; patch: StyleMacroPatch; label: string }
  | { kind: "title-style"; styleId: string; label: string }
  | { kind: "motion-preset"; presetId: string; label: string }
  | { kind: "scene-template"; templateId: string; label: string };

// In-memory active drag fallback (WebView2 sometimes hides custom MIME payloads during dragover).
let activeStudioDrag: StudioDragPayload | null = null;

export function startStudioDrag(
  e: React.DragEvent,
  payload: StudioDragPayload
): void {
  activeStudioDrag = payload;
  try {
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(STUDIO_DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", payload.label);
  } catch {
    // Fallback to in-memory payload
  }
}

export function endStudioDrag(): void {
  activeStudioDrag = null;
}

export function peekActiveStudioDrag(): StudioDragPayload | null {
  return activeStudioDrag;
}

export function readStudioDrag(e: React.DragEvent): StudioDragPayload | null {
  try {
    const raw = e.dataTransfer.getData(STUDIO_DRAG_MIME);
    if (raw) {
      const parsed = JSON.parse(raw) as StudioDragPayload;
      if (parsed && typeof parsed.kind === "string") return parsed;
    }
  } catch {
    // Fallback below
  }
  return activeStudioDrag;
}
