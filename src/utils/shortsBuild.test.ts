import { describe, expect, it } from "vitest";
import { createEmptyState } from "./videoEditTypes";
import { buildShort, DEFAULT_SHORT_STYLE, hasWebcamForStacked, shortCaptionSettings } from "./shortsBuild";

describe("shortsBuild stacked screen + facecam layout", () => {
  it("carries overlapping webcam PiP into the bottom 44% and centers captions on the seam", () => {
    const base = createEmptyState("/videos/demo.mp4", 60);
    expect(hasWebcamForStacked(base)).toBe(false);

    base.pipOverlays = [
      {
        id: "cam-1",
        sourcePath: "/videos/demo_webcam.mp4",
        sourceDuration: 60,
        trimStart: 0,
        x: 0.72,
        y: 0.7,
        width: 0.22,
        height: 0.22,
        startTime: 0,
        endTime: 60,
        volume: 1,
        shape: "circle",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    expect(hasWebcamForStacked(base)).toBe(true);

    const moment = {
      id: "m1",
      start: 10,
      end: 40,
      estimatedSec: 30,
      score: 1,
      title: "Key Insight",
      opening: "Here is the key insight",
      teaser: null,
      reasons: ["Strong opening"],
    };

    const built = buildShort(
      base,
      moment,
      "Key Insight",
      { ...DEFAULT_SHORT_STYLE, layout: "stacked", tighten: false },
      {}
    );

    expect(built.state.pipOverlays).toHaveLength(1);
    expect(built.state.pipOverlays[0]).toMatchObject({
      sourcePath: "/videos/demo_webcam.mp4",
      x: 0,
      y: 0.56,
      width: 1,
      height: 0.44,
      shape: "rectangle",
      cornerRadius: 0,
      startTime: 0,
      endTime: 30,
      trimStart: 10,
    });

    const stackedCaptions = shortCaptionSettings("pop", "stacked");
    expect(stackedCaptions.offset).toBe(0.44);
    expect(shortCaptionSettings("pop", "follow").offset).toBe(0.27);
  });
});
