// src/editor/editorWorkflowSmoke.test.ts
//
// End-to-end Editor Workflow Smoke Test covering Briefcast's canonical editing lifecycle:
//   open project (.edits.json) -> edit via EditorCommandBus -> split / reorder / effects /
//   overlays / markers -> undo & redo -> authoritative engine command mapping ->
//   snapshot serialization -> export segment assembly (`toKeepSegments` & `overlayStack`).

import { describe, expect, it } from "vitest";
import { EditorCommandBus } from "./editorCommands";
import { registerStoreCommands } from "./registerStoreCommands";
import { buildEditorSnapshot } from "./editorSnapshot";
import { reduceEditorSelection } from "./editorSelection";
import { editorCommandToEngineCommand, ENGINE_FPS, formatSmpteTicks, secondsToTicks } from "./engineClient";
import {
  addOverlay,
  applyCommand,
  deleteClips,
  makeTextOverlay,
  overlayStack,
  reorderClip,
  splitClipAt,
  toKeepSegments,
  updateClip,
  updateOverlay,
} from "../handlers/videoEditHandlers";
import {
  appendVideoSnapshot,
  cloneEditableFields,
  createEmptyState,
  type EditableFields,
  type VideoEditCommand,
  type VideoEditState,
} from "../utils/videoEditTypes";
import { clipOutputDuration } from "../utils/clipTiming";
import type { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import type { EditorCanvasMode, EditorSelection } from "./editorTypes";

/**
 * Lightweight stateful harness replicating `useVideoEditStore`'s pure command + undo/redo +
 * snapshot contract so full multi-step editing workflows run deterministically in Vitest.
 */
function createWorkflowStoreHarness(sourcePath: string, durationSec: number) {
  let state: VideoEditState = createEmptyState(sourcePath, durationSec);
  const undoStack: VideoEditCommand[] = [];
  const redoStack: VideoEditCommand[] = [];
  let savedJson: string | null = null;

  const extractFields = (s: VideoEditState): EditableFields =>
    cloneEditableFields({
      clips: s.clips,
      textOverlays: s.textOverlays,
      imageOverlays: s.imageOverlays,
      blurOverlays: s.blurOverlays,
      audioOverlays: s.audioOverlays,
      pipOverlays: s.pipOverlays,
      adjustmentLayers: s.adjustmentLayers ?? [],
      chapters: s.chapters ?? [],
      markers: s.markers ?? [],
      motionTracks: s.motionTracks ?? [],
      videoAudioMuted: s.videoAudioMuted,
      videoAudioVolume: s.videoAudioVolume,
      videoAudioFx: s.videoAudioFx,
      master: s.master,
      hiddenVideoTracks: s.hiddenVideoTracks,
      captions: s.captions,
      screenStyle: s.screenStyle,
      pointerStyle: s.pointerStyle,
      keystrokeStyle: s.keystrokeStyle,
      scenes: s.scenes ?? [],
      canvas: s.canvas ?? null,
      edgeTransitions: s.edgeTransitions,
      cutSounds: s.cutSounds,
    });

  const commit = (patch: Partial<EditableFields>, label: VideoEditCommand["label"]) => {
    const before = extractFields(state);
    const after: EditableFields = { ...before, ...patch };
    const cmd: VideoEditCommand = { before, after, label };
    state = { ...state, ...applyCommand(cmd), updatedAt: new Date().toISOString() };
    undoStack.push(cmd);
    redoStack.length = 0;
  };

  const store = {
    get editState() {
      return state;
    },
    get clips() {
      return state.clips;
    },
    get playbackClips() {
      return state.clips;
    },
    get textOverlays() {
      return state.textOverlays;
    },
    get imageOverlays() {
      return state.imageOverlays;
    },
    get blurOverlays() {
      return state.blurOverlays;
    },
    get pipOverlays() {
      return state.pipOverlays;
    },
    get audioOverlays() {
      return state.audioOverlays;
    },
    get adjustmentLayers() {
      return state.adjustmentLayers ?? [];
    },
    get scenes() {
      return state.scenes ?? [];
    },
    get chapters() {
      return state.chapters ?? [];
    },
    get markers() {
      return state.markers ?? [];
    },
    get motionTracks() {
      return state.motionTracks ?? [];
    },
    get snapshots() {
      return state.snapshots ?? [];
    },
    get projectAssets() {
      return state.projectAssets ?? [];
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    get videoAudioMuted() {
      return state.videoAudioMuted;
    },
    get videoAudioVolume() {
      return state.videoAudioVolume;
    },
    splitAt(index: number, sourceTime: number) {
      const next = splitClipAt(state.clips, index, sourceTime);
      if (next !== state.clips) commit({ clips: next }, "split");
    },
    reorderClip(fromIndex: number, toIndex: number) {
      const next = reorderClip(state.clips, fromIndex, toIndex);
      if (next !== state.clips) commit({ clips: next }, "reorder");
    },
    deleteClips(ids: string[]) {
      const next = deleteClips(state.clips, ids);
      if (next !== state.clips && next.length > 0) commit({ clips: next }, "delete");
    },
    updateClipsEffects(ids: string[], patch: Record<string, unknown>) {
      let next = state.clips;
      for (const id of ids) {
        next = updateClip(next, id, patch as never);
      }
      commit({ clips: next }, "trim");
    },
    addTextOverlay(x: number, y: number, width: number, fontSize: number, startTime: number, endTime: number) {
      const overlay = makeTextOverlay(x, y, width, fontSize, startTime, endTime);
      commit({ textOverlays: addOverlay(state.textOverlays, overlay) }, "add-text");
      return overlay.id;
    },
    updateTextOverlayContent(id: string, patch: Record<string, unknown>) {
      commit({ textOverlays: updateOverlay(state.textOverlays, id, patch as never) }, "edit-text");
    },
    addMarker(time: number, label: string, color: "sky" | "amber" | "emerald" | "rose" = "sky") {
      const marker = { id: `m_${(state.markers?.length ?? 0) + 1}`, time, label, color };
      commit({ markers: [...(state.markers ?? []), marker] }, "insert");
      return marker;
    },
    saveSnapshot(name?: string) {
      const { snapshots, created } = appendVideoSnapshot(
        state.snapshots ?? [],
        name ?? "Checkpoint",
        extractFields(state)
      );
      state = { ...state, snapshots };
      return created;
    },
    restoreSnapshot(id: string) {
      const found = (state.snapshots ?? []).find((s) => s.id === id);
      if (!found) return false;
      commit(cloneEditableFields(found.state), "restore-snapshot");
      return true;
    },
    undo() {
      const cmd = undoStack.pop();
      if (!cmd) return;
      state = { ...state, ...cmd.before, updatedAt: new Date().toISOString() };
      redoStack.push(cmd);
    },
    redo() {
      const cmd = redoStack.pop();
      if (!cmd) return;
      state = { ...state, ...applyCommand(cmd), updatedAt: new Date().toISOString() };
      undoStack.push(cmd);
    },
    saveToDisk() {
      savedJson = JSON.stringify(state);
      return savedJson;
    },
    reloadFromDisk() {
      if (!savedJson) throw new Error("Nothing saved");
      state = JSON.parse(savedJson) as VideoEditState;
      undoStack.length = 0;
      redoStack.length = 0;
      return state;
    },
  };

  return store;
}

describe("Core Studio End-to-End Workflow Smoke Test", () => {
  it("runs open -> edit -> undo/redo -> save/reload -> snapshot -> export cleanly", async () => {
    // 1. Open recording project (20s primary clip)
    const harness = createWorkflowStoreHarness("/videos/briefcast_demo.mp4", 20);
    const bus = new EditorCommandBus();
    let selection: EditorSelection = null;
    let mode: EditorCanvasMode = "select";
    let playhead = 8.0;

    const engineMirrorLog: string[] = [];
    bus.subscribe((entry) => {
      if (!entry.result.ok) return;
      const mapped = editorCommandToEngineCommand(entry.command, { playheadSeconds: playhead });
      if (mapped) engineMirrorLog.push(mapped.type);
    });

    const unregister = registerStoreCommands({
      bus,
      getEditStore: () => harness as unknown as UseVideoEditStoreResult,
      getSelection: () => selection,
      dispatchSelection: (action) => {
        selection = reduceEditorSelection(selection, action);
      },
      setCanvasMode: (next) => {
        mode = next;
      },
      getOutputTime: () => playhead,
      getTotalDuration: () => harness.clips.reduce((s, c) => s + clipOutputDuration(c), 0),
    });

    // 2. Edit: split at 8s, reorder clips, apply dissolve transition & 2x speed, add title + marker
    harness.splitAt(0, 8.0);
    expect(harness.clips).toHaveLength(2);

    const reorderRes = await bus.dispatch({ type: "clip.reorder", fromIndex: 1, toIndex: 0 }, "ui");
    expect(reorderRes.ok).toBe(true);
    expect(harness.clips[0].start).toBe(8);
    expect(harness.clips[1].start).toBe(0);

    const secondClipId = harness.clips[1].id;
    const fxRes = await bus.dispatch(
      {
        type: "clip.updateEffects",
        clipIds: [secondClipId],
        patch: { speed: 2, transitionIn: { type: "dissolve", duration: 0.5 } },
      },
      "inspector"
    );
    expect(fxRes.ok).toBe(true);

    const textId = harness.addTextOverlay(0.15, 0.2, 0.6, 0.05, 1.0, 5.0);
    harness.updateTextOverlayContent(textId, { text: "v0.3.0 Engine Demo" });
    const markerRes = await bus.dispatch(
      { type: "marker.add", time: 4.5, label: "Hook", color: "amber" },
      "shortcut"
    );
    expect(markerRes.ok).toBe(true);
    expect(engineMirrorLog).toContain("markerAdd");

    // Verify SMPTE timecode alignment for the playhead
    expect(formatSmpteTicks(secondsToTicks(playhead), ENGINE_FPS.FPS_30, false)).toBe("00:00:08:00");

    // 3. Undo & Redo cycle via EditorCommandBus
    const totalBeforeUndo = harness.clips.reduce((s, c) => s + clipOutputDuration(c), 0);
    // Clip 0 is [8..20] = 12s, Clip 1 is [0..8]@2x = 4s -> total 16s
    expect(totalBeforeUndo).toBeCloseTo(16, 4);

    const undoRes = await bus.dispatch({ type: "edit.undo" }, "shortcut");
    expect(undoRes.ok).toBe(true);
    expect(harness.markers).toHaveLength(0);
    expect(engineMirrorLog).toContain("undo");

    const redoRes = await bus.dispatch({ type: "edit.redo" }, "shortcut");
    expect(redoRes.ok).toBe(true);
    expect(harness.markers).toHaveLength(1);
    expect(engineMirrorLog).toContain("redo");

    // 4. Snapshot checkpoint + Save & Reload round-trip
    const snap = harness.saveSnapshot("Before Export");
    const serialized = harness.saveToDisk();
    const reloaded = harness.reloadFromDisk();
    expect(reloaded.clips).toHaveLength(2);
    expect(reloaded.textOverlays).toHaveLength(1);
    expect(reloaded.textOverlays[0].text).toBe("v0.3.0 Engine Demo");
    expect(reloaded.snapshots?.some((s) => s.id === snap.id)).toBe(true);
    expect(serialized.length).toBeGreaterThan(200);

    // 5. Snapshot builder & Export pipeline segment validation
    const projectSnap = buildEditorSnapshot({
      filePath: "/videos/briefcast_demo.mp4",
      fileName: "briefcast_demo.mp4",
      editState: reloaded,
      selection,
      canvasMode: mode,
      playheadTime: playhead,
      isPlaying: false,
      canUndo: harness.canUndo,
      canRedo: harness.canRedo,
      undoLabel: null,
    });
    expect(projectSnap.schemaVersion).toBe(1);
    expect(projectSnap.clips).toHaveLength(2);
    expect(projectSnap.overlays.filter((o) => o.kind === "text")).toHaveLength(1);

    const keepSegments = toKeepSegments(reloaded.clips);
    expect(keepSegments).toHaveLength(2);
    expect(keepSegments[0]).toMatchObject({ start: 8, end: 20 });
    expect(keepSegments[1]).toMatchObject({ start: 0, end: 8, speed: 2 });

    const stacked = overlayStack(reloaded.imageOverlays, reloaded.textOverlays);
    expect(stacked).toHaveLength(1);
    expect(stacked[0].kind).toBe("text");

    unregister();
  });
});
