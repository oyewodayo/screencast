import { describe, expect, it } from "vitest";
import {
  computeVisibleItemRects,
  hitTestVisibleItems,
  pickRulerStepSeconds,
  type VirtualTimelineTrack,
  type VirtualViewport,
} from "./virtualTimelineMath";

describe("virtualTimelineMath (1,000+ clip viewport culling)", () => {
  const manyTracks: VirtualTimelineTrack[] = [
    {
      id: "v1",
      name: "V1",
      kind: "video",
      heightPx: 44,
      items: Array.from({ length: 1200 }, (_, i) => ({
        id: `clip_${i}`,
        trackId: "v1",
        label: `Clip ${i}`,
        startSec: i * 2,
        endSec: i * 2 + 2,
        color: "#2563eb",
      })),
    },
    {
      id: "a1",
      name: "A1",
      kind: "audio",
      heightPx: 36,
      items: Array.from({ length: 600 }, (_, i) => ({
        id: `aud_${i}`,
        trackId: "a1",
        label: `Audio ${i}`,
        startSec: i * 4,
        endSec: i * 4 + 4,
        color: "#059669",
      })),
    },
  ];

  const viewport: VirtualViewport = {
    scrollLeftPx: 10_000, // starts at 200s when pxPerSec = 50
    scrollTopPx: 0,
    widthPx: 1000, // covers 200s..220s (20s window)
    heightPx: 200,
    pxPerSec: 50,
    rulerHeightPx: 24,
    trackGapPx: 4,
  };

  it("culls 1,800 clips down to only the visible window", () => {
    const rects = computeVisibleItemRects(manyTracks, viewport);
    // 20s window => 10 video clips (2s each) + 5 audio clips (4s each) = 15 visible rects.
    expect(rects.length).toBe(15);
    expect(rects[0].item.id).toBe("clip_100");
    expect(rects[0].x).toBe(0);
  });

  it("hit-tests start/body/end trim zones accurately", () => {
    const rects = computeVisibleItemRects(manyTracks, viewport);
    const first = rects[0]; // x=0..100, y=26..66

    expect(hitTestVisibleItems(rects, 2, 40)?.zone).toBe("start");
    expect(hitTestVisibleItems(rects, 50, 40)?.zone).toBe("body");
    expect(hitTestVisibleItems(rects, 98, 40)?.zone).toBe("end");
    expect(hitTestVisibleItems(rects, 50, 10)).toBeNull();
    expect(hitTestVisibleItems(rects, 2, 40)?.item.id).toBe(first.item.id);
  });

  it("picks clean ruler steps across zoom levels", () => {
    expect(pickRulerStepSeconds(200, 80)).toBe(0.5);
    expect(pickRulerStepSeconds(40, 80)).toBe(2);
    expect(pickRulerStepSeconds(5, 80)).toBe(30);
  });
});
