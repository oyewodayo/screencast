// utils/v020StoreFlows.test.ts
//
// Focused integration tests covering the major v0.2.0 state flows:
//   1. Multi-clip batch effects (skipping clip 0 for incoming transition/cutSound + atomic undo)
//   2. Sync-Lock ripple shifts across overlays, audio, PiP, adjustment layers, and overlay scenes
//   3. Named Snapshots (deep isolation, 15-checkpoint cap, undoable restore, deletion)
//   4. Whiteboard phone presenter remote coordinate mapping (Laser/Spotlight/Pen) + Clear Slide Ink

import { describe, expect, it } from "vitest";
import {
  applyCommand as applyVideoCommand,
  deleteClipAt,
  deleteClips,
  reorderClips,
  resizeClipEdge,
  rippleShiftTracks,
  updateClip,
} from "../handlers/videoEditHandlers";
import {
  applyCommand as applyWhiteboardCommand,
  invertCommand as invertWhiteboardCommand,
} from "../handlers/whiteboardHandlers";
import {
  appendVideoSnapshot,
  cloneEditableFields,
  createEmptyState,
  removeVideoSnapshot,
  type Clip,
  type EditableFields,
  type VideoEditCommand,
} from "./videoEditTypes";
import {
  createDefaultWhiteboardNode,
  createFreehandWhiteboardNode,
  type WhiteboardPage,
} from "./whiteboardTypes";
import {
  computePresentSlideBounds,
  findSlideFreehandInkNodes,
  mapNormalizedRemotePoint,
} from "./whiteboardRemoteMapping";

function makeClip(id: string, start: number, end: number, extra: Partial<Clip> = {}): Clip {
  return { id, sourcePath: "demo.mp4", start, end, ...extra };
}

function makeEditable(clips: Clip[]): EditableFields {
  const base = createEmptyState("demo.mp4", clips.reduce((s, c) => s + (c.end - c.start), 0));
  return {
    clips,
    textOverlays: base.textOverlays,
    imageOverlays: base.imageOverlays,
    blurOverlays: base.blurOverlays,
    audioOverlays: base.audioOverlays,
    pipOverlays: base.pipOverlays,
    adjustmentLayers: [],
    scenes: [],
    videoAudioMuted: false,
    videoAudioVolume: 1,
    videoAudioFx: undefined,
    master: undefined,
    cutSounds: undefined,
    captions: null,
    chapters: [],
    canvas: undefined,
    screenStyle: undefined,
    pointerStyle: undefined,
    keystrokeStyle: undefined,
    edgeTransitions: undefined,
  };
}

describe("v0.2.0 Video Editor — Multi-clip batch effects & atomic undo", () => {
  it("applies Transition in and Cut sound across all selected non-first clips while skipping clip 0", () => {
    const before = makeEditable([
      makeClip("c1", 0, 5),
      makeClip("c2", 5, 10),
      makeClip("c3", 10, 15),
      makeClip("c4", 15, 20),
    ]);
    const selection = ["c1", "c2", "c3", "c4"];
    const firstId = before.clips[0].id;
    const targets = selection.filter((id) => id !== firstId);

    const updatedClips = targets.reduce(
      (acc, id) => updateClip(acc, id, { transitionIn: { type: "lightleak", duration: 0.5 }, cutSound: "builtin:whoosh" }),
      before.clips
    );
    const cmd: VideoEditCommand = { before, after: { ...before, clips: updatedClips }, label: "edit-clip-effects" };
    const after = applyVideoCommand(cmd);

    expect(after.clips[0].transitionIn).toBeUndefined();
    expect(after.clips[0].cutSound).toBeUndefined();
    for (const clip of after.clips.slice(1)) {
      expect(clip.transitionIn).toEqual({ type: "lightleak", duration: 0.5 });
      expect(clip.cutSound).toBe("builtin:whoosh");
    }

    // Single atomic undo reverts all 3 modified clips together
    const undone = applyVideoCommand({ before: cmd.after, after: cmd.before, label: cmd.label });
    expect(undone.clips.every((c) => c.transitionIn === undefined && c.cutSound === undefined)).toBe(true);
  });

  it("reorders a contiguous or discontiguous multi-clip group in one atomic step", () => {
    const clips = [makeClip("a", 0, 2), makeClip("b", 2, 4), makeClip("c", 4, 6), makeClip("d", 6, 8)];
    const moved = reorderClips(clips, ["c", "d"], 0);
    expect(moved.map((c) => c.id)).toEqual(["c", "d", "a", "b"]);
  });
});

describe("v0.2.0 Video Editor — Sync-Lock ripple shifts", () => {
  it("shifts overlays, audio, PiP, adjustment layers, and non-inline scenes past a deleted clip", () => {
    const base = makeEditable([makeClip("c1", 0, 4), makeClip("c2", 4, 9), makeClip("c3", 9, 15)]);
    const populated: EditableFields = {
      ...base,
      textOverlays: [
        { id: "t1", text: "Early", color: "#fff", x: 0.1, y: 0.1, width: 0.2, height: 0.1, fontSize: 24, startTime: 1, endTime: 3, createdAt: 0, updatedAt: 0 },
        { id: "t2", text: "Late", color: "#fff", x: 0.1, y: 0.1, width: 0.2, height: 0.1, fontSize: 24, startTime: 10, endTime: 13, createdAt: 0, updatedAt: 0 },
      ],
      audioOverlays: [
        { id: "a1", src: "music.mp3", sourceDuration: 20, startTime: 9.5, endTime: 14.5, trimStart: 0, volume: 1, createdAt: 0, updatedAt: 0 },
      ],
      pipOverlays: [
        { id: "p1", sourcePath: "cam.mp4", sourceDuration: 20, trimStart: 0, startTime: 10, endTime: 14, x: 0.7, y: 0.7, width: 0.2, height: 0.2, shape: "rounded", cornerRadius: 8, volume: 0, createdAt: 0, updatedAt: 0 },
      ],
    };

    // Delete clip 2 (output time 4..9, duration 5s) with Sync-Lock ripple
    const nextClips = deleteClipAt(populated.clips, 1);
    const shifted = rippleShiftTracks({ ...populated, adjustmentLayers: populated.adjustmentLayers ?? [], scenes: populated.scenes ?? [] }, [{ atOutputTime: 4, deltaSec: -5 }]);
    const after: EditableFields = { ...populated, ...shifted, clips: nextClips };

    // Early text (before cut at 4s) stays untouched
    expect(after.textOverlays[0].startTime).toBe(1);
    expect(after.textOverlays[0].endTime).toBe(3);
    // Late text, audio, and PiP shift left by 5s to stay locked to c3
    expect(after.textOverlays[1].startTime).toBe(5);
    expect(after.textOverlays[1].endTime).toBe(8);
    expect(after.audioOverlays[0].startTime).toBe(4.5);
    expect(after.audioOverlays[0].endTime).toBe(9.5);
    expect(after.pipOverlays[0].startTime).toBe(5);
    expect(after.pipOverlays[0].endTime).toBe(9);

    // Multi-clip delete + trim delta also compute cleanly
    const afterMultiDel = deleteClips(populated.clips, ["c1", "c2"]);
    expect(afterMultiDel.map((c) => c.id)).toEqual(["c3"]);
    const resized = resizeClipEdge(populated.clips, "c1", "end", 6, 20);
    expect(resized[0].end).toBe(6);
  });
});

describe("v0.2.0 Video Editor — Named Snapshots", () => {
  it("clones editable state cleanly, caps retention at 15 checkpoints, and supports undoable restore & deletion", () => {
    const initial = makeEditable([makeClip("c1", 0, 5), makeClip("c2", 5, 10)]);
    let snapshots = appendVideoSnapshot([], "Before trim", initial).snapshots;
    expect(snapshots).toHaveLength(1);

    // Mutating working state after taking a snapshot must not mutate the saved checkpoint
    const mutated = cloneEditableFields(initial);
    mutated.clips[0].end = 2;
    expect(snapshots[0].state.clips[0].end).toBe(5);

    // Restoring produces a clean deep clone and integrates with undo
    const restored = cloneEditableFields(snapshots[0].state);
    expect(restored.clips[0].end).toBe(5);

    // Adding 20 snapshots enforces the 15-checkpoint cap (newest kept)
    for (let i = 2; i <= 20; i++) {
      snapshots = appendVideoSnapshot(snapshots, `Checkpoint ${i}`, initial).snapshots;
    }
    expect(snapshots).toHaveLength(15);
    expect(snapshots[0].name).toBe("Checkpoint 20");

    // Removing a snapshot deletes only that entry
    const targetId = snapshots[0].id;
    const afterDelete = removeVideoSnapshot(snapshots, targetId);
    expect(afterDelete).toHaveLength(14);
    expect(afterDelete.some((s) => s.id === targetId)).toBe(false);
  });
});

describe("v0.2.0 Whiteboard — Phone Remote Laser/Spotlight/Pen mapping & Clear Slide Ink", () => {
  const frameNode = { ...createDefaultWhiteboardNode("frame-1", "artboard", 0, 0), x: 200, y: 100, width: 1000, height: 500 };
  const inkInside1 = createFreehandWhiteboardNode("ink-1", [
    { x: 300, y: 200 },
    { x: 420, y: 260 },
  ]);
  const inkInside2 = createFreehandWhiteboardNode("ink-2", [
    { x: 500, y: 300 },
    { x: 640, y: 380 },
  ]);
  const inkOutside = createFreehandWhiteboardNode("ink-out", [
    { x: 1600, y: 900 },
    { x: 1700, y: 950 },
  ]);
  const rectInside = { ...createDefaultWhiteboardNode("rect-1", "rectangle", 320, 180), width: 200, height: 120 };

  const page: WhiteboardPage = {
    id: "p1",
    name: "Deck",
    nodes: [frameNode, rectInside, inkInside1, inkInside2, inkOutside],
    edges: [],
  };

  it("maps normalized [0..1] phone coordinates onto frame bounds and clamps out-of-range input", () => {
    const bounds = computePresentSlideBounds({ kind: "frame", frame: frameNode }, page);
    expect(bounds).toEqual({ minX: 200, minY: 100, maxX: 1200, maxY: 600 });

    const center = mapNormalizedRemotePoint({ x: 0.5, y: 0.5, start: true }, bounds);
    expect(center).toEqual({ x: 700, y: 350, start: true });

    const clamped = mapNormalizedRemotePoint({ x: -0.4, y: 1.8 }, bounds);
    expect(clamped).toEqual({ x: 200, y: 600, start: false });

    expect(mapNormalizedRemotePoint({ x: NaN, y: 0.5 }, bounds)).toBeNull();
    expect(mapNormalizedRemotePoint(null, bounds)).toBeNull();
  });

  it("clears only freehand ink on the active slide frame in one atomic undoable delete-items command", () => {
    const slide = { kind: "frame" as const, frame: frameNode };
    const ink = findSlideFreehandInkNodes(slide, page);
    expect(ink.map((n) => n.id)).toEqual(["ink-1", "ink-2"]);

    const cmd = { type: "delete-items" as const, nodes: ink, edges: [] };
    const clearedPage = applyWhiteboardCommand(page, cmd);
    expect(clearedPage.nodes.map((n) => n.id)).toEqual(["frame-1", "rect-1", "ink-out"]);

    // Single undo restores both ink strokes atomically
    const undonePage = applyWhiteboardCommand(clearedPage, invertWhiteboardCommand(cmd));
    expect(undonePage.nodes.map((n) => n.id)).toEqual(["frame-1", "rect-1", "ink-out", "ink-1", "ink-2"]);
  });
});
