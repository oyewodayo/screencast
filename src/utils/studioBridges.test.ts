import { describe, expect, it, vi } from "vitest";
import { buildAnimatedWhiteboardVideoState, resolveVideoFrameForAspect } from "./studioBridges";
import { resolveStageConnectorGeometry } from "./stage/stageConnectorGeom";
import { BOARD_QUICK_FRAMES, BOARD_STARTER_TEMPLATES, BOARD_TEXT_PRESETS, applyBoardTemplate } from "./boardTemplates";
import { createEmptyBoardDocument } from "./boardTypes";
import { WHITEBOARD_TEMPLATES, createWhiteboardFromTemplate } from "./whiteboardTemplates";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    if (cmd === "get_blank_frame_image") return "/tmp/blank_1920x1080.png";
    throw new Error(`Unexpected invoke: ${cmd}`);
  }),
}));

describe("Cross-Studio Bridges & Starter Templates", () => {
  it("resolves matching Video Studio frame aspect ratios for landscape, square, and portrait exports", () => {
    expect(resolveVideoFrameForAspect(1600, 900)).toEqual({ width: 1920, height: 1080 });
    expect(resolveVideoFrameForAspect(1280, 720)).toEqual({ width: 1920, height: 1080 });
    expect(resolveVideoFrameForAspect(1080, 1080)).toEqual({ width: 1080, height: 1080 });
    expect(resolveVideoFrameForAspect(1080, 1350)).toEqual({ width: 1080, height: 1080 });
    expect(resolveVideoFrameForAspect(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(resolveVideoFrameForAspect(undefined, undefined)).toEqual({ width: 1920, height: 1080 });
  });

  it("builds all 12 Design starter templates, 8 text presets, and 4 quick frames cleanly", () => {
    expect(BOARD_STARTER_TEMPLATES.length).toBe(12);
    expect(BOARD_TEXT_PRESETS.length).toBe(8);
    expect(BOARD_QUICK_FRAMES.length).toBe(4);
    for (const tpl of BOARD_STARTER_TEMPLATES) {
      const doc = applyBoardTemplate(createEmptyBoardDocument("test-id", tpl.name), tpl);
      expect(doc.canvasWidth).toBeGreaterThanOrEqual(1080);
      expect(doc.canvasHeight).toBeGreaterThanOrEqual(720);
      expect(doc.images.length).toBeGreaterThanOrEqual(3);
      expect(tpl.category).toBeTruthy();
      expect(tpl.preview?.headline).toBeTruthy();
    }
  });

  it("builds all 13 Whiteboard templates cleanly", () => {
    expect(WHITEBOARD_TEMPLATES.length).toBe(13);
    for (const tpl of WHITEBOARD_TEMPLATES) {
      const wb = createWhiteboardFromTemplate("wb-id", tpl.name, tpl.id);
      expect(wb.pages.length).toBeGreaterThanOrEqual(1);
      if (tpl.id !== "blank") {
        expect(wb.pages[0].nodes.length).toBeGreaterThan(0);
      }
    }
  });

  it("builds a 1:1 faithful animated Video Studio scene directly from an in-memory Mind Map whiteboard", async () => {
    const wb = createWhiteboardFromTemplate("wb-mm", "Mind Map 75", "mindmap");
    const state = await buildAnimatedWhiteboardVideoState(
      { whiteboardId: wb.id, name: wb.name, doc: wb, pageId: wb.activePageId },
      { width: 1920, height: 1080 }
    );
    expect(state.scenes?.length).toBe(1);
    const scene = state.scenes![0];
    expect(state.clips.length).toBe(1);
    expect(state.clips[0].sceneId).toBe(scene.id);
    expect(state.clips[0].sourcePath).toBe("/tmp/blank_1920x1080.png");

    // 1. Preserves Crisp Light canvas surface & dot pattern (never overrides with dark navy)
    expect(scene.background.kind).toBe("color");
    if (scene.background.kind === "color") {
      expect(scene.background.color).toBe("#f8fafc");
      expect(scene.background.pattern).toBe("dots");
    }

    // 2. Preserves ALL 13 Mind Map cards (root + 4 branches + 8 child subtopics) with exact colors & sides
    const shapes = scene.elements.filter((el) => el.kind === "shape");
    expect(shapes.length).toBe(13);
    const byText = new Map(shapes.map((el) => [el.props.text, el]));
    const central = byText.get("Central Idea")!;
    const research = byText.get("Research")!;
    const references = byText.get("References")!;
    const goals = byText.get("Goals & Scope")!;
    const arch = byText.get("Architecture")!;
    const components = byText.get("Components")!;
    expect(central).toBeTruthy();
    expect(research).toBeTruthy();
    expect(references).toBeTruthy();
    expect(goals).toBeTruthy();
    expect(arch).toBeTruthy();
    expect(components).toBeTruthy();

    // Left/Right spatial layout matches the Whiteboard 1:1
    expect(research.props.x).toBeLessThan(central.props.x);
    expect(references.props.x).toBeLessThan(research.props.x);
    expect(goals.props.x).toBeGreaterThan(central.props.x);
    expect(arch.props.x).toBeGreaterThan(central.props.x);
    expect(components.props.x).toBeGreaterThan(arch.props.x);

    // Original node fill colors are preserved (never replaced by generic black cards)
    const wbCentral = wb.pages[0].nodes.find((n) => n.text === "Central Idea")!;
    const wbResearch = wb.pages[0].nodes.find((n) => n.text === "Research")!;
    expect(central.props.color).toBe(wbCentral.fillColor);
    expect(research.props.color).toBe(wbResearch.fillColor);

    // 3. Preserves all 12 curved S-Bezier connectors as LIVE element-anchored connectors
    const connectors = scene.elements.filter((el) => el.kind === "connector");
    expect(connectors.length).toBe(12);
    const shapeIds = new Set(shapes.map((s) => s.id));
    expect(connectors.every((c) => c.connector?.routing === "curved")).toBe(true);
    expect(connectors.every((c) => shapeIds.has(c.connector!.from) && shapeIds.has(c.connector!.to))).toBe(true);
    expect(connectors.every((c) => c.enter?.draw === 0)).toBe(true);
    expect(connectors.filter((c) => c.connector?.style === "dashes").length).toBe(8);
    expect(connectors.filter((c) => c.connector?.style === "solid").length).toBe(4);

    // Verify live connector geometry dynamically follows a moved card
    const researchConn = connectors.find((c) => c.connector?.from === central.id && c.connector?.to === research.id)!;
    const beforeGeo = resolveStageConnectorGeometry(central.props, research.props, researchConn.connector!)!;
    const movedResearch = { ...research.props, y: research.props.y - 180 };
    const afterGeo = resolveStageConnectorGeometry(central.props, movedResearch, researchConn.connector!)!;
    expect(afterGeo.end.y).toBeCloseTo(beforeGeo.end.y - 180, 1);

    // 4. Multi-beat choreography: Central Idea -> 4 branches -> Full Hero Overview
    expect(scene.beats.length).toBe(6);
    expect(scene.beats[scene.beats.length - 1].camera?.zoom).toBe(1);
    expect(state.clips[0].end).toBeGreaterThan(8);
  });
});
