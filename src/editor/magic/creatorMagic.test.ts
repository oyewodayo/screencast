import { describe, expect, it } from "vitest";
import type { CaptionLine } from "../../utils/captions";
import type { Clip } from "../../utils/videoEditTypes";
import { validateEditorCommand } from "../ai/aiCommandValidator";
import { planLocally } from "../ai/localSmartPlanner";
import type { EditorProjectSnapshot } from "../editorTypes";
import {
  analyzeRetentionPacing,
  buildEnergizePacingCommands,
  pickColdOpenHook,
} from "./retentionPacing";
import { stepsToLowerThirdCommands, stepsToVideoChapters } from "./screenSteps";
import { calloutToCustomSceneCommand, extractMagicCallouts } from "./transcriptCallouts";

function makeLine(start: number, end: number, text: string): CaptionLine {
  const words = text.split(/\s+/).map((w, i, arr) => {
    const step = (end - start) / Math.max(1, arr.length);
    return {
      text: w,
      start: start + i * step,
      end: start + (i + 1) * step,
    };
  });
  return {
    id: `line_${start}`,
    sourcePath: "C:/videos/demo.mp4",
    firstWordIndex: 0,
    lastWordIndex: Math.max(0, words.length - 1),
    sourceStart: start,
    start,
    end,
    words,
  };
}

function makeClip(id: string, start: number, end: number, extra?: Partial<Clip>): Clip {
  return {
    id,
    sourcePath: "C:/videos/demo.mp4",
    start,
    end,
    ...extra,
  };
}

const SAMPLE_SNAPSHOT: EditorProjectSnapshot = {
  schemaVersion: 1,
  filePath: "C:/videos/demo.mp4",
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
  selection: { kind: "clip", ids: ["c1"], primaryId: "c1" },
  canvasMode: "select",
  clips: [
    {
      id: "c1",
      index: 0,
      sourcePath: "C:/videos/demo.mp4",
      sourceStart: 0,
      sourceEnd: 12,
      outputStart: 0,
      outputEnd: 12,
      outputDuration: 12,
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
      sourcePath: "C:/videos/demo.mp4",
      sourceStart: 12,
      sourceEnd: 30,
      outputStart: 12,
      outputEnd: 30,
      outputDuration: 18,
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
  captionCount: 3,
  transcriptSnippet: "This workflow is 3x faster than manual editing",
  snapshotCount: 0,
};

describe("Creator Magic Suite", () => {
  it("extracts stat, step, and emphasis callouts and produces valid custom scene commands", () => {
    const lines: CaptionLine[] = [
      makeLine(1.0, 3.2, "This workflow is 3x faster than manual editing"),
      makeLine(6.0, 8.5, "Step 2 open the contacts import page"),
      makeLine(12.0, 14.5, "Pro tip always enable local auto blur before sharing"),
    ];

    const callouts = extractMagicCallouts(lines);
    expect(callouts).toHaveLength(3);
    expect(callouts[0].kind).toBe("stat");
    expect(callouts[0].headline).toBe("3X");
    expect(callouts[1].kind).toBe("step");
    expect(callouts[1].headline).toBe("STEP 02");
    expect(callouts[2].kind).toBe("quote");

    for (const c of callouts) {
      const cmd = calloutToCustomSceneCommand(c, { primaryColor: "#0f172a", accentColor: "#38bdf8" });
      const validated = validateEditorCommand(cmd);
      expect(validated.ok).toBe(true);
    }
  });

  it("analyzes retention pacing, builds valid energize commands, and picks a Cold Open hook", () => {
    const clips: Clip[] = [
      makeClip("c1", 0, 10), // flat (>= 6s, no motion, no overlay)
      makeClip("c2", 10, 18, { kenBurns: { preset: "zoom-in", intensity: 0.4 } }), // has motion -> not flat
      makeClip("c3", 18, 28), // covered by overlay -> not flat
      makeClip("c4", 28, 36), // flat (>= 6s)
    ];

    const report = analyzeRetentionPacing(clips, [{ startTime: 20, endTime: 24 }]);
    expect(report.flatZones).toHaveLength(2);
    expect(report.flatZones.map((z) => z.clipId)).toEqual(["c1", "c4"]);
    expect(report.score).toBeLessThan(85);

    const cmds = buildEnergizePacingCommands(clips, report.flatZones);
    expect(cmds.length).toBeGreaterThanOrEqual(2);
    for (const cmd of cmds) {
      expect(validateEditorCommand(cmd).ok).toBe(true);
    }

    const lines = [
      makeLine(1.0, 3.0, "Welcome back"),
      makeLine(14.0, 17.5, "Watch this 10x faster result right here"),
    ];
    const hook = pickColdOpenHook(clips, lines);
    expect(hook).not.toBeNull();
    expect(hook!.clipId).toBe("c2");
    expect(hook!.sourceEnd - hook!.sourceStart).toBeGreaterThanOrEqual(3.0);
  });

  it("converts detected screen steps into YouTube chapters and valid lower-third commands", () => {
    const steps = [
      {
        id: "s1",
        rangeIndex: 0,
        sourcePath: "C:/videos/demo.mp4",
        sourceTime: 2.0,
        outputTime: 2.0,
        title: "Import Audience Contacts",
        sourceHint: "heading",
      },
      {
        id: "s2",
        rangeIndex: 0,
        sourcePath: "C:/videos/demo.mp4",
        sourceTime: 14.0,
        outputTime: 14.0,
        title: "Schedule Email Campaign",
        sourceHint: "heading",
      },
    ];

    const chapters = stepsToVideoChapters(steps);
    expect(chapters).toHaveLength(2);
    expect(chapters[0].label).toBe("1. Import Audience Contacts");

    const cmds = stepsToLowerThirdCommands(steps);
    expect(cmds).toHaveLength(2);
    for (const cmd of cmds) {
      expect(validateEditorCommand(cmd).ok).toBe(true);
    }
  });

  it("plans all Creator Magic prompts offline in localSmartPlanner", () => {
    const cases: Array<[string, string]> = [
      ["Energize pacing", "magic.energizePacing"],
      ["Insert cold open hook", "magic.insertColdOpen"],
      ["Add magic callouts from transcript", "magic.addTranscriptCallouts"],
      ["Auto-detect screen steps and lower-thirds", "magic.detectScreenSteps"],
      ['Create thumbnail "10X FASTER"', "magic.generateThumbnail"],
      ["Remove all blurs", "overlay.clearBlurs"],
    ];

    for (const [prompt, expectedType] of cases) {
      const plan = planLocally(prompt, SAMPLE_SNAPSHOT);
      expect(plan.steps.length).toBeGreaterThanOrEqual(1);
      expect(plan.steps[0].command.type).toBe(expectedType);
      const valid = validateEditorCommand(plan.steps[0].command);
      expect(valid.ok).toBe(true);
    }

    const thumbPlan = planLocally('Create thumbnail "10X FASTER"', SAMPLE_SNAPSHOT);
    expect(thumbPlan.steps[0].command).toEqual({
      type: "magic.generateThumbnail",
      headline: "10X FASTER",
    });
  });
});
