import { describe, expect, it } from "vitest";
import { resolveVideoFrameForAspect } from "./studioBridges";
import { BOARD_QUICK_FRAMES, BOARD_STARTER_TEMPLATES, BOARD_TEXT_PRESETS, applyBoardTemplate } from "./boardTemplates";
import { createEmptyBoardDocument } from "./boardTypes";
import { WHITEBOARD_TEMPLATES, createWhiteboardFromTemplate } from "./whiteboardTemplates";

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

  it("builds all 8 Whiteboard templates cleanly", () => {
    expect(WHITEBOARD_TEMPLATES.length).toBe(8);
    for (const tpl of WHITEBOARD_TEMPLATES) {
      const wb = createWhiteboardFromTemplate("wb-id", tpl.name, tpl.id);
      expect(wb.pages.length).toBeGreaterThanOrEqual(1);
      if (tpl.id !== "blank") {
        expect(wb.pages[0].nodes.length).toBeGreaterThan(0);
      }
    }
  });
});
