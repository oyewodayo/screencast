import { describe, expect, it } from "vitest";
import {
  extractJsonPlanFromText,
  validateEditorCommand,
  validateEditorCommandBatch,
} from "./aiCommandValidator";
import { planLocally } from "./localSmartPlanner";
import type { EditorProjectSnapshot } from "../editorTypes";

const SAMPLE_SNAPSHOT: EditorProjectSnapshot = {
  schemaVersion: 1,
  filePath: "/videos/demo.mp4",
  fileName: "demo.mp4",
  totalDuration: 30,
  playheadTime: 4,
  isPlaying: false,
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  canvas: null,
  hasScreenStyle: false,
  videoAudioMuted: false,
  videoAudioVolume: 1,
  selection: null,
  canvasMode: "select",
  clips: [
    {
      index: 0,
      id: "clip-1",
      sourcePath: "/videos/demo.mp4",
      sourceStart: 0,
      sourceEnd: 10,
      outputStart: 0,
      outputEnd: 10,
      outputDuration: 10,
      speed: 1,
      muted: false,
      isImage: false,
      hasTransitionIn: false,
      hasGrade: false,
      hasKenBurns: false,
      hasCrop: false,
      hasSpeedRamp: false,
      flipHorizontal: false,
    },
    {
      index: 1,
      id: "clip-2",
      sourcePath: "/videos/demo.mp4",
      sourceStart: 10,
      sourceEnd: 20,
      outputStart: 10,
      outputEnd: 20,
      outputDuration: 10,
      speed: 1,
      muted: false,
      isImage: false,
      hasTransitionIn: false,
      hasGrade: false,
      hasKenBurns: false,
      hasCrop: false,
      hasSpeedRamp: false,
      flipHorizontal: false,
    },
    {
      index: 2,
      id: "clip-3",
      sourcePath: "/videos/demo.mp4",
      sourceStart: 20,
      sourceEnd: 30,
      outputStart: 20,
      outputEnd: 30,
      outputDuration: 10,
      speed: 1,
      muted: false,
      isImage: false,
      hasTransitionIn: false,
      hasGrade: false,
      hasKenBurns: false,
      hasCrop: false,
      hasSpeedRamp: false,
      flipHorizontal: false,
    },
  ],
  overlays: [],
  chapters: [],
  captionCount: 0,
  transcriptSnippet: "",
  snapshotCount: 0,
};

describe("aiCommandValidator", () => {
  it("validates well-formed commands and rejects malformed or unsafe payloads", () => {
    expect(validateEditorCommand({ type: "overlay.addText", text: "Hello", startTime: 2 }).ok).toBe(
      true
    );
    expect(validateEditorCommand({ type: "nonexistent.cmd" }).ok).toBe(false);
    expect(
      validateEditorCommand({
        type: "clip.updateEffects",
        clipIds: ["clip-1"],
        patch: { speed: 99 },
      }).ok
    ).toBe(false);
    expect(
      validateEditorCommand({
        type: "clip.setTransition",
        clipId: "clip-2",
        transition: { type: "not-a-transition", duration: 0.5 },
      }).ok
    ).toBe(false);
    expect(
      validateEditorCommand({
        type: "clip.cutRanges",
        ranges: [{ start: 10, end: 5 }],
      }).ok
    ).toBe(false);
  });

  it("extracts JSON plans from markdown fences and validates batches", () => {
    const raw =
      'Here is your plan:\n```json\n{"summary":"Polish intro","steps":[{"description":"Add title","command":{"type":"overlay.addText","text":"Launch"}},{"description":"Bad","command":{"type":"unknown"}}]}\n```';
    const parsed = extractJsonPlanFromText(raw);
    expect(parsed?.summary).toBe("Polish intro");
    expect(parsed?.steps).toHaveLength(2);

    const batch = validateEditorCommandBatch(parsed!.steps.map((s) => s.command));
    expect(batch.valid).toHaveLength(1);
    expect(batch.errors).toHaveLength(1);
  });
});

describe("localSmartPlanner (offline AI Director)", () => {
  it("parses compound multi-step editing prompts into deterministic EditorCommands", () => {
    const plan = planLocally(
      'Save snapshot "raw", apply film look to all clips, add crossfade transitions 0.6s, speed up clip 1 to 1.5x, and add title "Briefcast 2026" from 0s to 3s',
      SAMPLE_SNAPSHOT
    );

    expect(plan.provider).toBe("local");
    expect(plan.warnings).toBeUndefined();
    expect(plan.steps.map((s) => s.command.type)).toEqual([
      "project.saveSnapshot",
      "clip.updateEffects",
      "clip.setTransition",
      "clip.setTransition",
      "clip.updateEffects",
      "overlay.addText",
    ]);

    expect(plan.steps[0].command).toEqual({ type: "project.saveSnapshot", name: "raw" });
    expect(plan.steps[2].command).toEqual({
      type: "clip.setTransition",
      clipId: "clip-2",
      transition: { type: "fade", duration: 0.6 },
    });
    expect(plan.steps[4].command).toEqual({
      type: "clip.updateEffects",
      clipIds: ["clip-1"],
      patch: { speed: 1.5 },
    });
    expect(plan.steps[5].command).toMatchObject({
      type: "overlay.addText",
      text: "Briefcast 2026",
      startTime: 0,
      endTime: 3,
    });
  });

  it("parses cut ranges with mm:ss notation and studio panel shortcuts", () => {
    const plan = planLocally("Cut from 0:05 to 0:09 then open shorts", SAMPLE_SNAPSHOT);
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0].command).toEqual({
      type: "clip.cutRanges",
      ranges: [{ start: 5, end: 9 }],
      label: "Cut 5.0s–9.0s",
    });
    expect(plan.steps[1].command).toEqual({ type: "panel.open", panel: "shorts" });
  });
});
