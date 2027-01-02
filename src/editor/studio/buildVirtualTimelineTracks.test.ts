// src/editor/studio/buildVirtualTimelineTracks.test.ts
//
// Smoke & stress tests verifying the mounted Stage 1 VirtualTimelineCanvas data adapter,
// symmetric N-track ordering, frustum culling at 1,000+ clips, and pointer hit-testing.

import { describe, expect, it } from "vitest";
import { buildVirtualTimelineTracks } from "./buildVirtualTimelineTracks";
import { computeVisibleItemRects, hitTestVisibleItems } from "./virtualTimelineMath";
import type { Clip, TextOverlay, AudioOverlay, PipOverlay, TimelineMarker } from "../../utils/videoEditTypes";

describe("buildVirtualTimelineTracks + VirtualTimelineCanvas math", () => {
  it("builds ordered symmetric tracks with selection, transitions, audio packing, and markers", () => {
    const clips: Clip[] = [
      { id: "c1", sourcePath: "/videos/intro.mp4", start: 0, end: 10, speed: 2 }, // 5s output
      {
        id: "c2",
        sourcePath: "/videos/demo.mp4",
        start: 2,
        end: 12,
        transitionIn: { type: "dissolve", duration: 0.5 },
      }, // 10s output
    ];
    const textOverlays: TextOverlay[] = [
      {
        id: "t1",
        text: "Welcome to Briefcast",
        color: "#ffffff",
        x: 0.1,
        y: 0.1,
        width: 0.5,
        height: 0.1,
        fontSize: 0.05,
        startTime: 1,
        endTime: 4,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const pipOverlays: PipOverlay[] = [
      {
        id: "p1",
        sourcePath: "/videos/cam.mp4",
        x: 0.7,
        y: 0.7,
        width: 0.25,
        height: 0.25,
        shape: "circle",
        trimStart: 0,
        sourceDuration: 20,
        startTime: 2,
        endTime: 9,
        volume: 1,
        muted: true,
        track: 1,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const audioOverlays: AudioOverlay[] = [
      {
        id: "a1",
        src: "/audio/music.mp3",
        startTime: 0,
        endTime: 12,
        trimStart: 0,
        sourceDuration: 60,
        volume: 0.5,
        fadeInSec: 0,
        fadeOutSec: 0,
        label: "Music",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "a2",
        src: "/audio/sfx.wav",
        startTime: 3,
        endTime: 5,
        trimStart: 0,
        sourceDuration: 2,
        volume: 0.8,
        fadeInSec: 0,
        fadeOutSec: 0,
        label: "Whoosh",
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const markers: TimelineMarker[] = [{ id: "m1", time: 5, label: "Cut", color: "amber" }];

    const built = buildVirtualTimelineTracks({
      clips,
      pipOverlays,
      textOverlays,
      imageOverlays: [],
      blurOverlays: [],
      adjustmentLayers: [],
      scenes: [],
      audioOverlays,
      markers,
      selectedClipIds: ["c2"],
      selectedOverlayId: "t1",
    });

    // Track ordering: Text -> V2 (PiP) -> V1 -> A2 -> A3 (overlapping SFX packed onto second lane)
    expect(built.tracks.map((t) => t.id)).toEqual(["text", "pip:1", "v1", "audio:2", "audio:3"]);
    expect(built.totalDurationSec).toBeCloseTo(15, 5);
    expect(built.totalItemCount).toBe(6);
    expect(built.markers).toHaveLength(1);
    expect(built.markers[0].color).toBe("#fbbf24");

    const v1 = built.tracks.find((t) => t.id === "v1")!;
    expect(v1.items[0].startSec).toBeCloseTo(0);
    expect(v1.items[0].endSec).toBeCloseTo(5);
    expect(v1.items[1].startSec).toBeCloseTo(5);
    expect(v1.items[1].endSec).toBeCloseTo(15);
    expect(v1.items[1].selected).toBe(true);
    expect(v1.items[1].hasTransitionIn).toBe(true);
  });

  it("frustum-culls 1,200 clips cleanly in O(visible) and hit-tests clicked items accurately", () => {
    const clips: Clip[] = Array.from({ length: 1200 }, (_, i) => ({
      id: `clip_${i}`,
      sourcePath: `/media/shot_${i}.mp4`,
      start: 0,
      end: 2,
    }));

    const built = buildVirtualTimelineTracks({
      clips,
      pipOverlays: [],
      textOverlays: [],
      imageOverlays: [],
      blurOverlays: [],
      adjustmentLayers: [],
      scenes: [],
      audioOverlays: [],
      markers: [],
    });

    expect(built.totalItemCount).toBe(1200);
    expect(built.totalDurationSec).toBe(2400);

    const viewport = {
      scrollLeftPx: 1000 * 20, // viewing around t = 1000s..1040s
      scrollTopPx: 0,
      widthPx: 800,
      heightPx: 160,
      pxPerSec: 20,
      rulerHeightPx: 24,
      trackGapPx: 4,
    };

    const visible = computeVisibleItemRects(built.tracks, viewport);
    // 800px / 20pxPerSec = 40s window => ~20 visible 2-second clips out of 1,200!
    expect(visible.length).toBeGreaterThanOrEqual(19);
    expect(visible.length).toBeLessThanOrEqual(22);

    const target = visible[5];
    const hit = hitTestVisibleItems(visible, target.x + target.width / 2, target.y + target.height / 2);
    expect(hit?.item.id).toBe(target.item.id);
    expect(hit?.zone).toBe("body");
  });
});
