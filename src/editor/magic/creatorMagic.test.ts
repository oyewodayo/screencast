import { describe, expect, it } from "vitest";
import type { CaptionLine } from "../../utils/captions";
import { compileStage, sampleStage } from "../../utils/stage/stageEngine";
import { setElementProps } from "../../utils/stage/stageEditing";
import { applyElementStyle, extractElementStyle } from "../../utils/stage/stageStyleClipboard";
import { titleFont } from "../../utils/titleFonts";
import type { Clip, ProjectAsset } from "../../utils/videoEditTypes";
import { validateEditorCommand } from "../ai/aiCommandValidator";
import { planLocally } from "../ai/localSmartPlanner";
import type { EditorProjectSnapshot } from "../editorTypes";
import { applyBeatMontageToClips, syntheticBeats } from "./beatMontage";
import { PROMO_LAUNCH_TEMPLATES } from "./promoTemplates";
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
      ["Build product launch promo", "magic.addPromoScene"],
      ["Add color flip showcase", "magic.addPromoScene"],
      ["Auto-cut clips to beat with flash transitions", "magic.autoBeatCut"],
      ['Add amber marker "Hook" at 5s', "marker.add"],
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

  it("compiles all 4 SaaS Launch Promo templates across 16:9, 1:1, and 9:16 with Project Bin assets & cutouts", () => {
    const binAssets: ProjectAsset[] = [
      { id: "s1", path: "C:/shots/contacts.png", name: "contacts.png", kind: "image", addedAt: "2026-12-21T00:00:00Z" },
      { id: "s2", path: "C:/shots/segments.png", name: "segments.png", kind: "image", addedAt: "2026-12-21T00:00:00Z" },
      { id: "s3", path: "C:/shots/founder (cutout).png", name: "founder (cutout).png", kind: "image", addedAt: "2026-12-21T00:00:00Z", derivedFrom: "C:/shots/founder.png" },
    ];

    expect(PROMO_LAUNCH_TEMPLATES).toHaveLength(4);
    for (const tpl of PROMO_LAUNCH_TEMPLATES) {
      for (const width of [1920, 1080, 607.5]) {
        const scene = tpl.build({
          width,
          startTime: 0,
          brand: { name: "Briefs", website: "withbriefs.com", primaryColor: "#1430FF" },
          assets: binAssets,
        });
        expect(scene.beats).toHaveLength(tpl.beatCount);
        for (const el of scene.elements) {
          if (el.textLook?.fontFamily) {
            expect(titleFont(el.textLook.fontFamily)).not.toBeNull();
          }
        }
        const compiled = compileStage(scene);
        expect(compiled.duration).toBeGreaterThan(1);
        expect(sampleStage(compiled, 0.5).length).toBeGreaterThan(0);
      }
    }

    // Regression: live color edits on Promo 6-Card UI Grid (both text label & card shape) must update sampled colors on Beat 1 & Beat 2.
    const gridScene = PROMO_LAUNCH_TEMPLATES[1].build({
      width: 1920,
      startTime: 0,
      brand: { name: "Briefs", website: "withbriefs.com", primaryColor: "#1430FF" },
      assets: [],
    });
    const label2 = gridScene.elements.find((e) => e.name === "Card Label 2")!;
    const card2 = gridScene.elements.find((e) => e.name === "UI Card 2")!;
    const edited = setElementProps(
      setElementProps(gridScene, 0, label2.id, { color: "#ff0088" }),
      0,
      card2.id,
      { color: "#22c55e" }
    );
    const compiledEdited = compileStage(edited);
    for (const sampleT of [0.8, 2.2]) {
      const sampled = sampleStage(compiledEdited, sampleT);
      const sLabel = sampled.find((s) => s.id === label2.id)!;
      const sCard = sampled.find((s) => s.id === card2.id)!;
      expect(sLabel.rgba?.[0]).toBeGreaterThan(0.85);
      expect(sLabel.rgba?.[1]).toBeLessThan(0.2);
      expect(sCard.rgba?.[1]).toBeGreaterThan(0.65);
    }

    // Copy Style -> Paste Style across multiple elements preserves text copy & geometry while syncing look.
    const label1 = gridScene.elements.find((e) => e.name === "Card Label 1")!;
    const label3 = gridScene.elements.find((e) => e.name === "Card Label 3")!;
    const copied = extractElementStyle(edited, 0, label2.id);
    expect(copied).not.toBeNull();
    const pasted = applyElementStyle(edited, 0, [label1.id, label3.id], copied!);
    expect(pasted.elements.find((e) => e.id === label1.id)?.props.color).toBe("#ff0088");
    expect(pasted.elements.find((e) => e.id === label3.id)?.props.color).toBe("#ff0088");
    expect(pasted.elements.find((e) => e.id === label1.id)?.props.text).toBe("Contacts & CRM");
    expect(pasted.elements.find((e) => e.id === label3.id)?.props.text).toBe("Smart Segments");
  });

  it("auto-cuts image and video clips onto detected beats with motion and safe transitions", () => {
    const beats = syntheticBeats(120, 0, 16); // every 0.5s: 0, 0.5, 1.0, 1.5, 2.0...
    const clips: Clip[] = [
      { id: "i1", sourcePath: "C:/shots/slide1.png", start: 0, end: 4 },
      { id: "v1", sourcePath: "C:/clips/broll.mp4", start: 0, end: 5 },
      { id: "i2", sourcePath: "C:/shots/slide2.png", start: 0, end: 3 },
    ];

    const { clips: cut, modifiedCount } = applyBeatMontageToClips(clips, beats, {
      everyBeats: 2, // 1.0s per clip at 120 BPM
      addMotion: true,
      transitionStyle: "whip",
      trimVideos: true,
    });

    expect(modifiedCount).toBe(3);
    expect(cut[0].end - cut[0].start).toBeCloseTo(1.0, 2);
    expect(cut[1].end - cut[1].start).toBeCloseTo(1.0, 2);
    expect(cut[2].end - cut[2].start).toBeCloseTo(1.0, 2);
    expect(cut[0].kenBurns).toBeDefined();
    expect(cut[0].transitionIn).toBeUndefined();
    expect(cut[1].transitionIn?.type).toBe("whip");
    expect(cut[2].transitionIn?.type).toBe("push");
  });
});
