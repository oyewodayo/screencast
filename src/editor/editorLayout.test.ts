import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDITOR_LAYOUT,
  LEFT_RAIL_MAX_PX,
  LEFT_RAIL_MIN_PX,
  RIGHT_INSPECTOR_MAX_PX,
  RIGHT_INSPECTOR_MIN_PX,
  TIMELINE_MAX_PX,
  TIMELINE_MIN_PX,
  loadEditorLayout,
  sanitizeEditorLayout,
  saveEditorLayout,
} from "./editorLayout";

describe("editorLayout", () => {
  it("clamps dimensions and rejects invalid tabs/modes", () => {
    const clean = sanitizeEditorLayout({
      workspaceMode: "studio",
      leftRailWidth: 9999,
      rightInspectorWidth: 10,
      timelineHeight: 50,
      leftTab: "nonexistent" as never,
      rightTab: "bogus" as never,
      leftRailOpen: false,
    });

    expect(clean.workspaceMode).toBe("studio");
    expect(clean.leftRailWidth).toBe(LEFT_RAIL_MAX_PX);
    expect(clean.rightInspectorWidth).toBe(RIGHT_INSPECTOR_MIN_PX);
    expect(clean.timelineHeight).toBe(TIMELINE_MIN_PX);
    expect(clean.leftTab).toBe(DEFAULT_EDITOR_LAYOUT.leftTab);
    expect(clean.rightTab).toBe(DEFAULT_EDITOR_LAYOUT.rightTab);
    expect(clean.leftRailOpen).toBe(false);

    const upper = sanitizeEditorLayout({
      leftRailWidth: 1,
      rightInspectorWidth: 9999,
      timelineHeight: 9999,
    });
    expect(upper.leftRailWidth).toBe(LEFT_RAIL_MIN_PX);
    expect(upper.rightInspectorWidth).toBe(RIGHT_INSPECTOR_MAX_PX);
    expect(upper.timelineHeight).toBe(TIMELINE_MAX_PX);
  });

  it("round-trips through storage and gracefully handles corrupt JSON", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    saveEditorLayout(
      {
        ...DEFAULT_EDITOR_LAYOUT,
        workspaceMode: "studio",
        leftTab: "transitions",
        rightTab: "ai",
        leftRailWidth: 340,
      },
      storage
    );

    expect(loadEditorLayout(storage)).toMatchObject({
      workspaceMode: "studio",
      leftTab: "transitions",
      rightTab: "ai",
      leftRailWidth: 340,
    });

    storage.setItem("briefcast.editor.layout.v1", "{bad-json");
    expect(loadEditorLayout(storage)).toEqual(DEFAULT_EDITOR_LAYOUT);
  });

  it("sanitizes Stage 1 workspace pages, playback resolution, and monitor flags", () => {
    const clean = sanitizeEditorLayout({
      activePage: "color",
      playbackResolution: "half",
      dualMonitorOpen: true,
      dropFrameTimecode: true,
    });
    expect(clean.activePage).toBe("color");
    expect(clean.playbackResolution).toBe("half");
    expect(clean.dualMonitorOpen).toBe(true);
    expect(clean.dropFrameTimecode).toBe(true);

    const fallback = sanitizeEditorLayout({
      activePage: "invalid" as never,
      playbackResolution: "8k" as never,
    });
    expect(fallback.activePage).toBe("edit");
    expect(fallback.playbackResolution).toBe("full");
  });
});
