import { describe, expect, it } from "vitest";
import {
  DIRECTOR_VIRAL_RECIPES,
  auditProjectForDirector,
  buildViralRecipePlan,
  suggestOfflinePrompts,
} from "./directorIntelligence";
import { planLocally } from "./localSmartPlanner";
import { validateEditorCommand } from "./aiCommandValidator";
import type { EditorProjectSnapshot } from "../editorTypes";

const baseSnapshot: EditorProjectSnapshot = {
  schemaVersion: 1,
  filePath: "demo.mp4",
  fileName: "demo.mp4",
  totalDuration: 18,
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
      id: "c1",
      index: 0,
      sourcePath: "demo.mp4",
      sourceStart: 0,
      sourceEnd: 9,
      outputStart: 0,
      outputEnd: 9,
      outputDuration: 9,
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
      id: "c2",
      index: 1,
      sourcePath: "demo.mp4",
      sourceStart: 9,
      sourceEnd: 18,
      outputStart: 9,
      outputEnd: 18,
      outputDuration: 9,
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
  markers: [],
  captionCount: 0,
  transcriptSnippet: "",
  snapshotCount: 0,
};

describe("directorIntelligence & upgraded offline planner", () => {
  it("audits flat stretches, hard cuts, missing captions, and privacy check instantaneously", () => {
    const items = auditProjectForDirector(baseSnapshot);
    expect(items.length).toBe(4);
    expect(items.map((i) => i.id)).toEqual([
      "audit-pacing",
      "audit-cutout-flash",
      "audit-captions",
      "audit-privacy",
    ]);
  });

  it("builds valid multi-step plans for all 4 viral recipes", () => {
    expect(DIRECTOR_VIRAL_RECIPES).toHaveLength(4);
    for (const r of DIRECTOR_VIRAL_RECIPES) {
      const plan = buildViralRecipePlan(r.id, baseSnapshot);
      expect(plan.steps.length).toBeGreaterThan(0);
      for (const step of plan.steps) {
        const check = validateEditorCommand(step.command);
        expect(check.ok).toBe(true);
      }
    }
  });

  it("plans natural-language Subject Cutout Flash and viral prompts offline", () => {
    const p1 = planLocally("Add white silhouette flash on cut 1", baseSnapshot);
    expect(p1.steps).toHaveLength(1);
    expect(p1.steps[0].command).toMatchObject({
      type: "fx.subjectCutout",
      presetId: "white-silhouette-flash",
      mode: "cut",
      clipId: "c2",
    });

    const p2 = planLocally("Add golden halo glow at playhead", baseSnapshot);
    expect(p2.steps).toHaveLength(1);
    expect(p2.steps[0].command).toMatchObject({
      type: "fx.subjectCutout",
      presetId: "holy-halo-glow",
      mode: "playhead",
      color: "#fde047",
    });

    const p3 = planLocally("Make this viral", baseSnapshot);
    expect(p3.steps.length).toBeGreaterThanOrEqual(3);
  });

  it("returns relevant fuzzy prompt suggestions on unmatched casual prompts", () => {
    const flashSuggestions = suggestOfflinePrompts("do that white glow around the preacher");
    expect(flashSuggestions.some((s) => /silhouette flash/i.test(s))).toBe(true);

    const blurSuggestions = suggestOfflinePrompts("hide my private email");
    expect(blurSuggestions.some((s) => /Blur all emails/i.test(s))).toBe(true);
  });
});
