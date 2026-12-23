import { describe, expect, it } from "vitest";
import { classifyProjectAssetKind, createEmptyState } from "../utils/videoEditTypes";
import { validateEditorCommand } from "./ai/aiCommandValidator";
import { buildEditorSnapshot } from "./editorSnapshot";

describe("buildEditorSnapshot", () => {
  it("returns an empty schema v1 snapshot when editState is null", () => {
    const snap = buildEditorSnapshot({
      filePath: null,
      fileName: null,
      editState: null,
      playheadTime: -2,
      isPlaying: false,
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      selection: null,
      canvasMode: "select",
    });
    expect(snap.schemaVersion).toBe(1);
    expect(snap.totalDuration).toBe(0);
    expect(snap.playheadTime).toBe(0);
    expect(snap.clips).toEqual([]);
    expect(snap.overlays).toEqual([]);
  });

  it("computes accurate output-timeline positions across sped-up clips and summarizes overlays", () => {
    const state = createEmptyState("/videos/demo.mp4", 30);
    state.clips = [
      { id: "c1", sourcePath: "/videos/demo.mp4", start: 0, end: 10, speed: 2 },
      {
        id: "c2",
        sourcePath: "/videos/slide.png",
        start: 0,
        end: 4,
        transitionIn: { type: "fade", duration: 0.5 },
        kenBurns: { preset: "zoom-in", intensity: 0.4 },
      },
    ];
    state.textOverlays = [
      {
        id: "t1",
        text: "Welcome to Briefcast",
        x: 0.1,
        y: 0.1,
        width: 0.8,
        height: 0.12,
        fontSize: 0.06,
        color: "#ffffff",
        backgroundColor: "transparent",
        startTime: 1,
        endTime: 4,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    state.chapters = [
      { id: "ch1", sourcePath: "/videos/demo.mp4", sourceTime: 4, label: "Key Feature" },
    ];

    const snap = buildEditorSnapshot({
      filePath: "/videos/demo.mp4",
      fileName: "demo.mp4",
      editState: state,
      playheadTime: 2.3456,
      isPlaying: true,
      canUndo: true,
      canRedo: false,
      undoLabel: "Add text",
      selection: { kind: "text", id: "t1" },
      canvasMode: "select",
    });

    expect(snap.totalDuration).toBe(9);
    expect(snap.playheadTime).toBe(2.346);
    expect(snap.clips).toHaveLength(2);
    expect(snap.clips[0]).toMatchObject({
      id: "c1",
      outputStart: 0,
      outputEnd: 5,
      outputDuration: 5,
      speed: 2,
      isImage: false,
    });
    expect(snap.clips[1]).toMatchObject({
      id: "c2",
      outputStart: 5,
      outputEnd: 9,
      outputDuration: 4,
      isImage: true,
      hasTransitionIn: true,
      transitionInType: "fade",
      hasKenBurns: true,
      kenBurnsPreset: "zoom-in",
    });
    expect(snap.overlays).toEqual([
      {
        id: "t1",
        kind: "text",
        startTime: 1,
        endTime: 4,
        label: "Welcome to Briefcast",
        hasKeyframes: false,
        isTracked: false,
      },
    ]);
    // Source time 4s in a 2x-speed clip maps to output time 2s
    expect(snap.chapters).toEqual([{ id: "ch1", time: 2, title: "Key Feature" }]);
  });

  it("exposes staged Project Media Bin assets in snapshot and validates bin.* commands", () => {
    expect(classifyProjectAssetKind("C:/shots/briefs-contacts.png")).toBe("image");
    expect(classifyProjectAssetKind("C:/clips/broll.mp4")).toBe("video");
    expect(classifyProjectAssetKind("C:/audio/groove.mp3")).toBe("audio");
    expect(classifyProjectAssetKind("C:/docs/notes.pdf")).toBeNull();

    const state = createEmptyState("/videos/demo.mp4", 10);
    state.projectAssets = [
      {
        id: "a1",
        path: "C:/shots/briefs-contacts.png",
        name: "briefs-contacts.png",
        kind: "image",
        addedAt: "2026-12-21T18:00:00Z",
      },
    ];
    const snap = buildEditorSnapshot({
      filePath: "/videos/demo.mp4",
      fileName: "demo.mp4",
      editState: state,
      playheadTime: 0,
      isPlaying: false,
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      selection: null,
      canvasMode: "select",
    });
    expect(snap.projectAssets).toEqual([
      {
        id: "a1",
        path: "C:/shots/briefs-contacts.png",
        name: "briefs-contacts.png",
        kind: "image",
      },
    ]);

    expect(validateEditorCommand({ type: "bin.addAssets", paths: ["C:/a.png"] }).ok).toBe(true);
    expect(validateEditorCommand({ type: "bin.addAssets", paths: [] }).ok).toBe(false);
    expect(validateEditorCommand({ type: "bin.addToScene", path: "C:/a.png", isCutout: true }).ok).toBe(true);
    expect(validateEditorCommand({ type: "bin.addAsLayer", path: "C:/a.png", kind: "image" }).ok).toBe(true);
    expect(validateEditorCommand({ type: "bin.removeAsset", id: "a1" }).ok).toBe(true);
  });

  it("serializes color-coded timeline markers in sorted order and validates marker.* commands", () => {
    const state = createEmptyState("/videos/demo.mp4", 20);
    state.markers = [
      { id: "m2", time: 12.5, label: "B-Roll Cut", color: "emerald" },
      { id: "m1", time: 3.25, label: "Opening Hook", color: "amber" },
    ];
    const snap = buildEditorSnapshot({
      filePath: "/videos/demo.mp4",
      fileName: "demo.mp4",
      editState: state,
      playheadTime: 3.25,
      isPlaying: false,
      canUndo: false,
      canRedo: false,
      undoLabel: null,
      selection: null,
      canvasMode: "select",
    });
    expect(snap.markers).toEqual([
      { id: "m1", time: 3.25, label: "Opening Hook", color: "amber" },
      { id: "m2", time: 12.5, label: "B-Roll Cut", color: "emerald" },
    ]);

    expect(validateEditorCommand({ type: "marker.add", time: 4.5, label: "Fix audio", color: "rose" }).ok).toBe(true);
    expect(validateEditorCommand({ type: "marker.delete", id: "m1" }).ok).toBe(true);
    expect(validateEditorCommand({ type: "marker.delete", id: "" }).ok).toBe(false);
  });
});
