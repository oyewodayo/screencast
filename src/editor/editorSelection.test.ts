import { describe, expect, it } from "vitest";
import { createEmptyState } from "../utils/videoEditTypes";
import {
  describeSelection,
  getPrimarySelectedClipId,
  getSelectedAdjustmentId,
  getSelectedAudioId,
  getSelectedBlurId,
  getSelectedClipIds,
  getSelectedImageId,
  getSelectedPipId,
  getSelectedSceneId,
  getSelectedTextId,
  pruneStaleSelection,
  reduceEditorSelection,
} from "./editorSelection";

describe("editorSelection", () => {
  it("enforces mutual exclusion across selection kinds", () => {
    let sel = reduceEditorSelection(null, { type: "select-text", id: "t1" });
    expect(getSelectedTextId(sel)).toBe("t1");
    expect(getSelectedClipIds(sel)).toEqual([]);

    sel = reduceEditorSelection(sel, { type: "select-scene", id: "s1" });
    expect(getSelectedSceneId(sel)).toBe("s1");
    expect(getSelectedTextId(sel)).toBeNull();

    sel = reduceEditorSelection(sel, { type: "select-adjustment", id: "adj1" });
    expect(getSelectedAdjustmentId(sel)).toBe("adj1");
    expect(getSelectedSceneId(sel)).toBeNull();

    // Clearing another kind does not wipe out the currently active kind
    sel = reduceEditorSelection(sel, { type: "select-text", id: null });
    expect(getSelectedAdjustmentId(sel)).toBe("adj1");

    // Clearing the active kind returns null
    sel = reduceEditorSelection(sel, { type: "select-adjustment", id: null });
    expect(sel).toBeNull();
  });

  it("supports single, additive, toggle-off, and range clip selection", () => {
    let sel = reduceEditorSelection(null, { type: "select-clip", id: "c1" });
    expect(getSelectedClipIds(sel)).toEqual(["c1"]);
    expect(getPrimarySelectedClipId(sel)).toBe("c1");

    sel = reduceEditorSelection(sel, { type: "select-clip", id: "c2", additive: true });
    expect(getSelectedClipIds(sel)).toEqual(["c1", "c2"]);
    expect(getPrimarySelectedClipId(sel)).toBe("c2");
    expect(describeSelection(sel)).toBe("2 Clips");

    // Additive click on already selected clip removes it
    sel = reduceEditorSelection(sel, { type: "select-clip", id: "c2", additive: true });
    expect(getSelectedClipIds(sel)).toEqual(["c1"]);
    expect(getPrimarySelectedClipId(sel)).toBe("c1");

    // Range selection deduplicates and keeps anchor primary
    sel = reduceEditorSelection(sel, {
      type: "select-clip",
      id: "c3",
      rangeIds: ["c1", "c2", "c3", "c2"],
    });
    expect(getSelectedClipIds(sel)).toEqual(["c1", "c2", "c3"]);
    expect(getPrimarySelectedClipId(sel)).toBe("c3");
  });

  it("prunes stale selections when clips or overlays disappear", () => {
    const state = createEmptyState("/tmp/demo.mp4", 20);
    const clipId = state.clips[0].id;

    // Valid clip stays selected; missing clip is stripped
    const partial = pruneStaleSelection(
      { kind: "clip", ids: [clipId, "deleted-clip"], primaryId: "deleted-clip" },
      state
    );
    expect(partial).toEqual({ kind: "clip", ids: [clipId], primaryId: clipId });

    // All missing clips clear selection to null
    expect(
      pruneStaleSelection({ kind: "clip", ids: ["gone"], primaryId: "gone" }, state)
    ).toBeNull();

    // Missing text/image/blur/pip/audio/adjustment/scene clears cleanly
    expect(pruneStaleSelection({ kind: "text", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "image", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "blur", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "pip", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "audio", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "adjustment", id: "missing" }, state)).toBeNull();
    expect(pruneStaleSelection({ kind: "scene", id: "missing" }, state)).toBeNull();

    // Edge selection remains valid while edit state exists
    expect(pruneStaleSelection({ kind: "edge", edge: "intro" }, state)).toEqual({
      kind: "edge",
      edge: "intro",
    });
  });

  it("exposes convenience accessors for all entity kinds", () => {
    expect(getSelectedImageId({ kind: "image", id: "i1" })).toBe("i1");
    expect(getSelectedBlurId({ kind: "blur", id: "b1" })).toBe("b1");
    expect(getSelectedPipId({ kind: "pip", id: "p1" })).toBe("p1");
    expect(getSelectedAudioId({ kind: "audio", id: "a1" })).toBe("a1");
    expect(describeSelection(null)).toBe("Project");
    expect(describeSelection({ kind: "edge", edge: "outro" })).toBe("Outro Transition");
  });
});
