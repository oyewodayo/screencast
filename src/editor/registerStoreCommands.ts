// src/editor/registerStoreCommands.ts
//
// Binds deterministic, store-level editor mutations onto EditorCommandBus.
// Because these handlers operate directly on `UseVideoEditStoreResult` and
// the unified selection/mode state, they work identically whether triggered
// by EditorMenuBar, Right Inspector, Keyboard Shortcuts, or Phase B's MCP / AI Director —
// even if a specific timeline UI popover isn't open.

import type { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import { clipOutputDuration } from "../utils/clipTiming";
import type { EditorCommandBus } from "./editorCommands";
import type { SelectionAction } from "./editorSelection";
import type { EditorCanvasMode, EditorSelection } from "./editorTypes";

export interface StoreCommandBindingsInput {
  bus: EditorCommandBus;
  getEditStore: () => UseVideoEditStoreResult;
  getSelection: () => EditorSelection;
  dispatchSelection: (action: SelectionAction) => void;
  setCanvasMode: (mode: EditorCanvasMode) => void;
  getOutputTime: () => number;
  getTotalDuration: () => number;
}

export function registerStoreCommands(input: StoreCommandBindingsInput): () => void {
  const {
    bus,
    getEditStore,
    getSelection,
    dispatchSelection,
    setCanvasMode,
    getOutputTime,
    getTotalDuration,
  } = input;

  return bus.registerMany({
    "selection.set": (cmd) => {
      dispatchSelection({ type: "set", selection: cmd.selection });
      return { ok: true };
    },

    "selection.clear": () => {
      dispatchSelection({ type: "clear" });
      return { ok: true };
    },

    "selection.selectAllClips": () => {
      const clips = getEditStore().clips;
      if (clips.length === 0) return { ok: false, error: "No clips to select" };
      dispatchSelection({
        type: "select-clips",
        ids: clips.map((c) => c.id),
      });
      return { ok: true, data: { count: clips.length } };
    },

    "mode.set": (cmd) => {
      setCanvasMode(cmd.mode);
      return { ok: true };
    },

    "edit.undo": () => {
      const store = getEditStore();
      if (!store.canUndo) return { ok: false, error: "Nothing to undo" };
      store.undo();
      return { ok: true };
    },

    "edit.redo": () => {
      const store = getEditStore();
      if (!store.canRedo) return { ok: false, error: "Nothing to redo" };
      store.redo();
      return { ok: true };
    },

    "clip.reorder": (cmd) => {
      const store = getEditStore();
      if (
        cmd.fromIndex < 0 ||
        cmd.toIndex < 0 ||
        cmd.fromIndex >= store.clips.length ||
        cmd.toIndex >= store.clips.length
      ) {
        return { ok: false, error: "Clip index out of range" };
      }
      store.reorderClip(cmd.fromIndex, cmd.toIndex);
      return { ok: true };
    },

    "clip.updateEffects": (cmd) => {
      const store = getEditStore();
      if (cmd.clipIds.length === 0) {
        return { ok: false, error: "No clip IDs supplied" };
      }
      const patch: Record<string, unknown> = {};
      if (cmd.patch.colorFilter !== undefined) patch.colorFilter = cmd.patch.colorFilter;
      if (cmd.patch.grade !== undefined) patch.grade = cmd.patch.grade;
      if (cmd.patch.kenBurns !== undefined) patch.kenBurns = cmd.patch.kenBurns;
      if (cmd.patch.crop !== undefined) patch.crop = cmd.patch.crop;
      if (cmd.patch.transitionIn !== undefined) patch.transitionIn = cmd.patch.transitionIn;
      if (cmd.patch.speed !== undefined) patch.speed = cmd.patch.speed;
      if (cmd.patch.volume !== undefined) patch.volume = cmd.patch.volume;
      if (cmd.patch.muted !== undefined) patch.muted = cmd.patch.muted;
      if (cmd.patch.flipHorizontal !== undefined) patch.flipHorizontal = cmd.patch.flipHorizontal;
      store.updateClipsEffects(
        cmd.clipIds,
        patch as Parameters<UseVideoEditStoreResult["updateClipsEffects"]>[1]
      );
      return { ok: true, data: { updated: cmd.clipIds.length } };
    },

    "clip.setTransition": (cmd) => {
      const store = getEditStore();
      if (!store.clips.some((c) => c.id === cmd.clipId)) {
        return { ok: false, error: `Clip "${cmd.clipId}" not found` };
      }
      store.updateClipsEffects([cmd.clipId], { transitionIn: cmd.transition ?? undefined });
      return { ok: true };
    },

    "clip.duplicate": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const ids =
        cmd.clipIds && cmd.clipIds.length > 0
          ? cmd.clipIds
          : sel?.kind === "clip"
            ? sel.ids
            : store.clips[0]
              ? [store.clips[0].id]
              : [];
      if (ids.length === 0) return { ok: false, error: "No clip selected to duplicate" };
      if (ids.length > 1) store.duplicateClips(ids);
      else store.duplicateClip(ids[0]);
      return { ok: true, data: { duplicated: ids.length } };
    },

    "clip.delete": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const ids =
        cmd.clipIds && cmd.clipIds.length > 0
          ? cmd.clipIds
          : sel?.kind === "clip"
            ? sel.ids
            : [];
      if (ids.length === 0) return { ok: false, error: "No clip selected to delete" };
      store.deleteClips(ids);
      return { ok: true, data: { deleted: ids.length } };
    },

    "clip.flipHorizontal": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const targetId =
        cmd.clipId ??
        (sel?.kind === "clip" ? sel.primaryId : undefined) ??
        store.clips[0]?.id;
      const clip = store.clips.find((c) => c.id === targetId);
      if (!clip) return { ok: false, error: "No clip to flip" };
      store.updateClipsEffects([clip.id], { flipHorizontal: !clip.flipHorizontal });
      return { ok: true, data: { clipId: clip.id, flipHorizontal: !clip.flipHorizontal } };
    },

    "clip.cutRanges": (cmd) => {
      const store = getEditStore();
      if (cmd.ranges.length === 0) return { ok: false, error: "No ranges provided" };
      // Map output-timeline ranges onto clip-local source ranges.
      const cuts: { clipId: string; start: number; end: number }[] = [];
      let cursor = 0;
      for (const clip of store.clips) {
        const dur = clipOutputDuration(clip);
        const clipStart = cursor;
        const clipEnd = cursor + dur;
        cursor = clipEnd;
        const speed = clip.speed ?? 1;
        for (const r of cmd.ranges) {
          const ovStart = Math.max(clipStart, r.start);
          const ovEnd = Math.min(clipEnd, r.end);
          if (ovEnd - ovStart > 0.02) {
            cuts.push({
              clipId: clip.id,
              start: clip.start + (ovStart - clipStart) * speed,
              end: clip.start + (ovEnd - clipStart) * speed,
            });
          }
        }
      }
      if (cuts.length === 0) return { ok: false, error: "Ranges do not intersect any clips" };
      store.cutClipRanges(cuts);
      return { ok: true, data: { cutCount: cuts.length } };
    },

    "overlay.addText": (cmd) => {
      const store = getEditStore();
      const total = Math.max(0.5, getTotalDuration());
      const start = Math.max(0, Math.min(total - 0.1, cmd.startTime ?? getOutputTime()));
      const end = Math.max(start + 0.5, Math.min(total, cmd.endTime ?? start + 4));
      const id = store.addTextOverlay(
        cmd.x ?? 0.25,
        cmd.y ?? 0.42,
        0.5,
        cmd.fontSize ?? 0.06,
        start,
        end
      );
      if (!id) return { ok: false, error: "Failed to add text overlay" };
      const patch: Record<string, unknown> = { text: cmd.text };
      if (cmd.color) patch.color = cmd.color;
      store.updateTextOverlayContent(
        id,
        patch as Parameters<UseVideoEditStoreResult["updateTextOverlayContent"]>[1]
      );
      dispatchSelection({ type: "select-text", id });
      return { ok: true, data: { id } };
    },

    "overlay.updateText": (cmd) => {
      const store = getEditStore();
      if (!store.textOverlays.some((o) => o.id === cmd.id)) {
        return { ok: false, error: `Text overlay "${cmd.id}" not found` };
      }
      store.updateTextOverlayContent(
        cmd.id,
        cmd.patch as Parameters<UseVideoEditStoreResult["updateTextOverlayContent"]>[1]
      );
      return { ok: true };
    },

    "overlay.addAdjustment": () => {
      const store = getEditStore();
      const total = Math.max(0.5, getTotalDuration());
      const start = Math.max(0, Math.min(total - 0.1, getOutputTime()));
      const end = Math.max(start + 0.5, Math.min(total, start + 5));
      const id = store.addAdjustmentLayer(start, end);
      if (!id) return { ok: false, error: "Failed to add adjustment layer" };
      dispatchSelection({ type: "select-adjustment", id });
      return { ok: true, data: { id } };
    },

    "overlay.deleteSelected": () => {
      const store = getEditStore();
      const sel = getSelection();
      if (!sel) return { ok: false, error: "Nothing selected" };
      switch (sel.kind) {
        case "text":
          store.deleteTextOverlay(sel.id);
          break;
        case "image":
          store.deleteImageOverlay(sel.id);
          break;
        case "blur":
          store.deleteBlurOverlay(sel.id);
          break;
        case "pip":
          store.deletePipOverlay(sel.id);
          break;
        case "audio":
          store.deleteAudioOverlay(sel.id);
          break;
        case "adjustment":
          store.deleteAdjustmentLayer(sel.id);
          break;
        case "scene":
          store.deleteScene(sel.id);
          break;
        case "clip":
          store.deleteClips(sel.ids);
          break;
        case "edge":
          store.setEdgeTransition(sel.edge, null);
          break;
      }
      dispatchSelection({ type: "clear" });
      return { ok: true };
    },

    "project.setScreenStyle": (cmd) => {
      getEditStore().setScreenStyle(cmd.style);
      return { ok: true };
    },

    "project.setEdgeTransition": (cmd) => {
      getEditStore().setEdgeTransition(cmd.edge, cmd.transition);
      return { ok: true };
    },

    "project.saveSnapshot": (cmd) => {
      const snap = getEditStore().saveSnapshot(cmd.name);
      if (!snap) return { ok: false, error: "Could not save snapshot" };
      return { ok: true, data: { snapshot: snap } };
    },

    "project.restoreSnapshot": (cmd) => {
      const restored = getEditStore().restoreSnapshot(cmd.id);
      if (!restored) return { ok: false, error: `Snapshot "${cmd.id}" not found` };
      return { ok: true };
    },
  });
}
