// src/editor/editorSelection.ts
//
// Pure selection reducer, stale-entity pruner, and backward-compatible selectors.
// Every selection change flows through here so there is always at most ONE
// authoritative selection across the preview stage, inspector, and timeline.

import type { TransitionEdge, VideoEditState } from "../utils/videoEditTypes";
import type { EditorSelection } from "./editorTypes";

export type SelectionAction =
  | { type: "clear" }
  | { type: "select-clip"; id: string; additive?: boolean; rangeIds?: string[] }
  | { type: "select-clips"; ids: string[]; primaryId?: string }
  | { type: "select-text"; id: string | null }
  | { type: "select-image"; id: string | null }
  | { type: "select-blur"; id: string | null }
  | { type: "select-pip"; id: string | null }
  | { type: "select-audio"; id: string | null }
  | { type: "select-adjustment"; id: string | null }
  | { type: "select-scene"; id: string | null }
  | { type: "select-edge"; edge: TransitionEdge | null }
  | { type: "set"; selection: EditorSelection };

export function reduceEditorSelection(
  current: EditorSelection,
  action: SelectionAction
): EditorSelection {
  switch (action.type) {
    case "clear":
      return null;

    case "set":
      return action.selection;

    case "select-clips": {
      const unique = Array.from(new Set(action.ids.filter(Boolean)));
      if (unique.length === 0) return null;
      const primaryId =
        action.primaryId && unique.includes(action.primaryId)
          ? action.primaryId
          : unique[unique.length - 1];
      return { kind: "clip", ids: unique, primaryId };
    }

    case "select-clip": {
      if (action.rangeIds && action.rangeIds.length > 0) {
        const unique = Array.from(new Set(action.rangeIds));
        return {
          kind: "clip",
          ids: unique,
          primaryId: unique.includes(action.id) ? action.id : unique[unique.length - 1],
        };
      }
      if (action.additive && current?.kind === "clip") {
        const exists = current.ids.includes(action.id);
        const nextIds = exists
          ? current.ids.filter((id) => id !== action.id)
          : [...current.ids, action.id];
        if (nextIds.length === 0) return null;
        return {
          kind: "clip",
          ids: nextIds,
          primaryId: exists ? nextIds[nextIds.length - 1] : action.id,
        };
      }
      return { kind: "clip", ids: [action.id], primaryId: action.id };
    }

    case "select-text":
      if (action.id === null) return current?.kind === "text" ? null : current;
      return { kind: "text", id: action.id };

    case "select-image":
      if (action.id === null) return current?.kind === "image" ? null : current;
      return { kind: "image", id: action.id };

    case "select-blur":
      if (action.id === null) return current?.kind === "blur" ? null : current;
      return { kind: "blur", id: action.id };

    case "select-pip":
      if (action.id === null) return current?.kind === "pip" ? null : current;
      return { kind: "pip", id: action.id };

    case "select-audio":
      if (action.id === null) return current?.kind === "audio" ? null : current;
      return { kind: "audio", id: action.id };

    case "select-adjustment":
      if (action.id === null) return current?.kind === "adjustment" ? null : current;
      return { kind: "adjustment", id: action.id };

    case "select-scene":
      if (action.id === null) return current?.kind === "scene" ? null : current;
      return { kind: "scene", id: action.id };

    case "select-edge":
      if (action.edge === null) return current?.kind === "edge" ? null : current;
      return { kind: "edge", edge: action.edge };
  }
}

/**
 * Ensures the active selection never points at an entity deleted by undo/redo,
 * timeline delete, or an AI agent batch command.
 */
export function pruneStaleSelection(
  selection: EditorSelection,
  state: VideoEditState | null
): EditorSelection {
  if (!selection || !state) return selection ? null : selection;

  switch (selection.kind) {
    case "clip": {
      const validIds = new Set(state.clips.map((c) => c.id));
      const kept = selection.ids.filter((id) => validIds.has(id));
      if (kept.length === 0) return null;
      if (
        kept.length === selection.ids.length &&
        validIds.has(selection.primaryId)
      ) {
        return selection;
      }
      return {
        kind: "clip",
        ids: kept,
        primaryId: validIds.has(selection.primaryId)
          ? selection.primaryId
          : kept[kept.length - 1],
      };
    }
    case "text":
      return state.textOverlays.some((o) => o.id === selection.id)
        ? selection
        : null;
    case "image":
      return state.imageOverlays.some((o) => o.id === selection.id)
        ? selection
        : null;
    case "blur":
      return state.blurOverlays.some((o) => o.id === selection.id)
        ? selection
        : null;
    case "pip":
      return state.pipOverlays.some((o) => o.id === selection.id)
        ? selection
        : null;
    case "audio":
      return state.audioOverlays.some((o) => o.id === selection.id)
        ? selection
        : null;
    case "adjustment":
      return (state.adjustmentLayers ?? []).some((o) => o.id === selection.id)
        ? selection
        : null;
    case "scene":
      return (state.scenes ?? []).some((o) => o.id === selection.id)
        ? selection
        : null;
    case "edge":
      return selection;
  }
}

// ---------- Convenience compatibility selectors ----------

export const getSelectedClipIds = (sel: EditorSelection): string[] =>
  sel?.kind === "clip" ? sel.ids : [];

export const getPrimarySelectedClipId = (sel: EditorSelection): string | null =>
  sel?.kind === "clip" ? sel.primaryId : null;

export const getSelectedTextId = (sel: EditorSelection): string | null =>
  sel?.kind === "text" ? sel.id : null;

export const getSelectedImageId = (sel: EditorSelection): string | null =>
  sel?.kind === "image" ? sel.id : null;

export const getSelectedBlurId = (sel: EditorSelection): string | null =>
  sel?.kind === "blur" ? sel.id : null;

export const getSelectedPipId = (sel: EditorSelection): string | null =>
  sel?.kind === "pip" ? sel.id : null;

export const getSelectedAudioId = (sel: EditorSelection): string | null =>
  sel?.kind === "audio" ? sel.id : null;

export const getSelectedAdjustmentId = (sel: EditorSelection): string | null =>
  sel?.kind === "adjustment" ? sel.id : null;

export const getSelectedSceneId = (sel: EditorSelection): string | null =>
  sel?.kind === "scene" ? sel.id : null;

export const getSelectedEdge = (sel: EditorSelection): TransitionEdge | null =>
  sel?.kind === "edge" ? sel.edge : null;

export function describeSelection(sel: EditorSelection): string {
  if (!sel) return "Project";
  switch (sel.kind) {
    case "clip":
      return sel.ids.length > 1 ? `${sel.ids.length} Clips` : "Clip";
    case "text":
      return "Text Overlay";
    case "image":
      return "Image / Element";
    case "blur":
      return "Blur Region";
    case "pip":
      return "Video Layer";
    case "audio":
      return "Audio Track";
    case "adjustment":
      return "Adjustment Layer";
    case "scene":
      return "Motion Scene";
    case "edge":
      return sel.edge === "intro" ? "Intro Transition" : "Outro Transition";
  }
}
