import { describe, expect, it } from "vitest";
import {
  extractJsonPlanFromText,
  validateEditorCommand,
  validateEditorCommandBatch,
} from "./aiCommandValidator";
import { parseTranslatedLines } from "./captionTranslate";
import { parseModelsDevCatalog, parseProviderModelsResponse } from "./aiProviderClient";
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

  it("plans custom animated comparison StageScenes offline and parses translated captions", () => {
    const plan = planLocally(
      'Create an explainer scene comparing "Free Plan" vs "Pro Plan"',
      SAMPLE_SNAPSHOT
    );
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0].command.type).toBe("overlay.createCustomScene");
    expect(validateEditorCommand(plan.steps[0].command).ok).toBe(true);

    const translated = parseTranslatedLines('```json\n{"lines":["Hola","Mundo"]}\n```', 2);
    expect(translated).toEqual(["Hola", "Mundo"]);
    expect(parseTranslatedLines('{"lines":["Only one"]}', 2)).toBeNull();
  });

  it("plans offline Find & hide sensitive data redaction without any third-party AI model", () => {
    const plan = planLocally(
      'Blur all emails and phone numbers, then cover API keys and "JCI LAGOS CORAL" in this clip',
      SAMPLE_SNAPSHOT
    );
    expect(plan.provider).toBe("local");
    expect(plan.warnings).toBeUndefined();
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0].command).toMatchObject({
      type: "overlay.redactSensitive",
      detectEmails: true,
      detectPhones: true,
      scope: "all",
      effect: "blur",
    });
    expect(plan.steps[1].command).toMatchObject({
      type: "overlay.redactSensitive",
      detectSecrets: true,
      customTerms: ["JCI LAGOS CORAL"],
      scope: "current",
      effect: "cover",
    });
    expect(validateEditorCommand(plan.steps[0].command).ok).toBe(true);
    expect(validateEditorCommand(plan.steps[1].command).ok).toBe(true);

    const openPlan = planLocally("Open find and hide", SAMPLE_SNAPSHOT);
    expect(openPlan.steps[0].command).toEqual({ type: "mode.set", mode: "find-hide" });

    const captionPlan = planLocally(
      "Apply caption from the video audio and apply a stylish caption at the best location on the screen stylishly",
      SAMPLE_SNAPSHOT
    );
    expect(captionPlan.warnings).toBeUndefined();
    expect(captionPlan.steps).toHaveLength(1);
    expect(captionPlan.steps[0].command).toMatchObject({
      type: "captions.autoGenerateAndStyle",
      preset: "pop",
      position: "bottom",
      emphasis: true,
    });
    expect(validateEditorCommand(captionPlan.steps[0].command).ok).toBe(true);

    const compoundPlan = planLocally(
      'Put "LEGEND" behind me, add neon captions at bottom, apply film look, and export',
      SAMPLE_SNAPSHOT
    );
    expect(compoundPlan.warnings).toBeUndefined();
    expect(compoundPlan.steps.map((s) => s.command.type)).toEqual([
      "fx.textBehindSubject",
      "captions.autoGenerateAndStyle",
      "clip.updateEffects",
      "project.export",
    ]);
    for (const step of compoundPlan.steps) {
      expect(validateEditorCommand(step.command).ok).toBe(true);
    }

    const clipTargetPlan = planLocally("Blur emails on clip 2", SAMPLE_SNAPSHOT);
    expect(clipTargetPlan.steps[0].command).toMatchObject({
      type: "overlay.redactSensitive",
      detectEmails: true,
      scope: "current",
      clipIds: ["clip-2"],
    });
    expect(validateEditorCommand(clipTargetPlan.steps[0].command).ok).toBe(true);
  });
});

describe("parseProviderModelsResponse (live model auto-discovery)", () => {
  it("parses and sorts Anthropic, OpenAI, Gemini, and Ollama models newest-first", () => {
    const anthropic = parseProviderModelsResponse(
      "anthropic",
      JSON.stringify({
        data: [
          {
            id: "claude-3-5-haiku-20241022",
            display_name: "Claude 3.5 Haiku",
            created_at: "2024-10-22T00:00:00Z",
          },
          {
            id: "claude-opus-4-6",
            display_name: "Claude Opus 4.6",
            created_at: "2026-02-01T00:00:00Z",
          },
        ],
      })
    );
    expect(anthropic.map((m) => m.id)).toEqual(["claude-opus-4-6", "claude-3-5-haiku-20241022"]);

    const openai = parseProviderModelsResponse(
      "openai",
      JSON.stringify({
        data: [
          { id: "text-embedding-3-large", created: 1750000000 },
          { id: "whisper-1", created: 1750000000 },
          { id: "gpt-4o-mini", created: 1720000000 },
          { id: "gpt-5", created: 1760000000 },
          { id: "gpt-4.1", created: 1745000000 },
        ],
      })
    );
    expect(openai.map((m) => m.id)).toEqual(["gpt-5", "gpt-4.1", "gpt-4o-mini"]);

    const gemini = parseProviderModelsResponse(
      "gemini",
      JSON.stringify({
        models: [
          {
            name: "models/text-embedding-004",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
          {
            name: "models/gemini-2.0-flash",
            displayName: "Gemini 2.0 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      })
    );
    expect(gemini.map((m) => m.id)).toEqual(["gemini-2.5-flash", "gemini-2.0-flash"]);

    const ollama = parseProviderModelsResponse(
      "ollama",
      JSON.stringify({
        models: [
          { name: "mistral:latest", modified_at: "2025-01-01T00:00:00Z" },
          { name: "qwen2.5:14b", modified_at: "2026-06-01T00:00:00Z" },
        ],
      })
    );
    expect(ollama.map((m) => m.id)).toEqual(["qwen2.5:14b", "mistral:latest"]);
  });

  it("parses public models.dev catalog newest-first and excludes deprecated or non-text models", () => {
    const catalog = parseModelsDevCatalog(
      JSON.stringify({
        anthropic: {
          models: {
            "claude-opus-5": {
              id: "claude-opus-5",
              name: "Claude Opus 5",
              release_date: "2026-07-24",
              status: null,
            },
            "claude-opus-5-5": {
              id: "claude-opus-5-5",
              name: "Claude Opus 5.5",
              release_date: "2026-09-22",
              status: null,
            },
            "claude-fable-5-2": {
              id: "claude-fable-5-2",
              name: "Claude Fable 5.2",
              release_date: "2026-11-09",
              status: null,
            },
          },
        },
        google: {
          models: {
            "gemini-4-argon": {
              id: "gemini-4-argon",
              name: "Gemini 4 Argon",
              release_date: "2026-10-13",
              status: "deprecated",
            },
            "gemini-4-carbon": {
              id: "gemini-4-carbon",
              name: "Gemini 4 Carbon",
              release_date: "2026-11-10",
              status: null,
            },
            "gemini-4-neon": {
              id: "gemini-4-neon",
              name: "Gemini 4 Neon",
              release_date: "2026-11-18",
              status: null,
            },
            "gemini-helium": {
              id: "gemini-helium",
              name: "Gemini Helium",
              release_date: "2026-12-18",
              status: null,
            },
          },
        },
        openai: {
          models: {
            "gpt-5": { id: "gpt-5", name: "GPT-5", release_date: "2025-08-07", status: null },
            "gpt-6.3-astra": {
              id: "gpt-6.3-astra",
              name: "GPT-6.3 Astra",
              release_date: "2026-12-11",
              status: null,
            },
            "text-embedding-3-large": {
              id: "text-embedding-3-large",
              name: "Text Embedding 3 Large",
              release_date: "2026-12-15",
              status: null,
            },
          },
        },
        deepseek: {
          models: {
            "deepseek-v4-pro": {
              id: "deepseek-v4-pro",
              name: "DeepSeek V4 Pro",
              release_date: "2026-08-13",
              status: null,
            },
            "deepseek-v4-flash": {
              id: "deepseek-v4-flash",
              name: "DeepSeek V4 Flash",
              release_date: "2026-12-14",
              status: "deprecated",
            },
            "deepseek-flash": {
              id: "deepseek-flash",
              name: "DeepSeek V4.1 Flash 1214",
              release_date: "2026-12-14",
              status: null,
            },
          },
        },
      })
    );

    expect(catalog.anthropic.map((m) => m.id)).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-opus-5",
    ]);
    expect(catalog.gemini.map((m) => m.id)).toEqual([
      "gemini-helium",
      "gemini-4-neon",
      "gemini-4-carbon",
    ]);
    expect(catalog.openai.map((m) => m.id)).toEqual(["gpt-6.3-astra", "gpt-5"]);
    expect(catalog.deepseek.map((m) => m.id)).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
  });

  it("plans Cinetic GPU motion blur, beat transitions, rack focus, light spill, pace tightening, and presets 100% offline", () => {
    const plan = planLocally(
      "Add halftone transition on beat 2, enable 60% motion blur, add light spill, and tighten pace",
      SAMPLE_SNAPSHOT
    );
    expect(plan.provider).toBe("local");
    expect(plan.warnings).toBeUndefined();
    expect(plan.steps.length).toBeGreaterThanOrEqual(1);
    for (const step of plan.steps) {
      expect(step.command.type).toBe("magic.applyCineticFx");
      expect(validateEditorCommand(step.command).ok).toBe(true);
    }
    const merged = Object.assign({}, ...plan.steps.map((s) => s.command));
    expect(merged).toMatchObject({
      type: "magic.applyCineticFx",
      beatTransition: "halftone",
      beatIndex: 1,
      motionBlur: 0.6,
      lightSpill: true,
      tightenPace: true,
    });

    const presetPlan = planLocally("Add passing images burst then snap scene beats to music", SAMPLE_SNAPSHOT);
    expect(presetPlan.steps).toHaveLength(2);
    expect(presetPlan.steps[0].command).toMatchObject({
      type: "magic.applyCineticFx",
      addPreset: "passing-burst",
    });
    expect(presetPlan.steps[1].command).toMatchObject({
      type: "magic.applyCineticFx",
      snapToMusic: true,
    });
  });
});
