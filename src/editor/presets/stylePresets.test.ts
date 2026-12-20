import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND_KIT } from "../../utils/brandKit";
import { makeStageScene } from "../../utils/stage/stageEditing";
import type { Clip } from "../../utils/videoEditTypes";
import {
  BUILTIN_STYLE_MACROS,
  buildBrandedScene,
  capturePresetFromClip,
  exportBriefPresetPack,
  importBriefPresetPack,
  loadCustomStyleMacros,
  saveCustomStyleMacros,
} from "./stylePresets";

describe("stylePresets (.briefpreset macros)", () => {
  it("captures clip look, grade, FX, motion, transition, and speed cleanly", () => {
    const clip: Clip = {
      id: "c1",
      sourcePath: "/demo.mp4",
      start: 0,
      end: 10,
      speed: 1.25,
      colorFilter: { preset: "vibrant", intensity: 0.6 },
      grade: { exposure: 0.2, look: { name: "film", intensity: 0.8 } },
      fx: { kind: "rgbsplit", intensity: 0.4 },
      kenBurns: { preset: "zoom-in", intensity: 0.5 },
      transitionIn: { type: "whip", duration: 0.35 },
    };

    const captured = capturePresetFromClip(clip, "Creator Signature");
    expect(captured.name).toBe("Creator Signature");
    expect(captured.patch.speed).toBe(1.25);
    expect(captured.patch.grade?.look?.name).toBe("film");
    expect(captured.patch.fx?.kind).toBe("rgbsplit");
    expect(captured.patch.kenBurns?.preset).toBe("zoom-in");
    expect(captured.patch.transitionIn?.type).toBe("whip");
    expect(captured.description).toContain("film LUT");
  });

  it("round-trips portable .briefpreset packs and rejects corrupt files", () => {
    const json = exportBriefPresetPack(BUILTIN_STYLE_MACROS.slice(0, 2));
    const imported = importBriefPresetPack(json);
    expect(imported.error).toBeUndefined();
    expect(imported.presets).toHaveLength(2);
    expect(imported.presets[0].builtin).toBe(false);
    expect(imported.presets[0].category).toBe("Custom");

    const bad = importBriefPresetPack("{not-valid-json");
    expect(bad.presets).toHaveLength(0);
    expect(bad.error).toBeTruthy();
  });

  it("persists custom macros to storage while excluding built-ins", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const custom = capturePresetFromClip(
      { id: "c1", sourcePath: "/a.mp4", start: 0, end: 5, speed: 1.5 },
      "Fast Cut"
    );
    saveCustomStyleMacros([custom, ...BUILTIN_STYLE_MACROS], storage);
    const loaded = loadCustomStyleMacros(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].name).toBe("Fast Cut");
  });

  it("builds branded intro and outro StageScenes from Global Brand Kit", () => {
    const base = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const kit = {
      ...DEFAULT_BRAND_KIT,
      name: "Briefcast Labs",
      tagline: "Edit faster with AI",
      website: "withbriefs.com",
      primaryColor: "#2563EB",
      secondaryColor: "#0F172A",
      accentColor: "#F59E0B",
    };

    const intro = buildBrandedScene(base, kit, "intro");
    expect(intro.name).toBe("Briefcast Labs Intro");
    expect(intro.elements.some((e) => e.props.text === "Briefcast Labs")).toBe(true);
    expect(intro.elements.some((e) => e.props.text === "Edit faster with AI")).toBe(true);

    const outro = buildBrandedScene(base, kit, "outro");
    expect(outro.name).toBe("Briefcast Labs Outro");
    expect(outro.elements.some((e) => e.props.text === "withbriefs.com")).toBe(true);
  });
});
