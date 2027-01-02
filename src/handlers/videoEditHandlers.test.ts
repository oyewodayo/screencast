// handlers/videoEditHandlers.test.ts
//
// Unit tests for the pure clip/overlay logic in videoEditHandlers.ts - no React, no Tauri, no
// DOM. These are exactly the functions a future Tauri/React version bump should leave completely
// unchanged; if one of these breaks, the app's actual editing behavior changed, not just plumbing.
import { describe, expect, it } from "vitest";
import {
  reorderTarget,
  insertFreezeFrame,
  reverseClip,
  unreverseClip,
  isDetachedAudioOverlay,
  packAudioRows,
  applyAutoZoomAtClicks,
  buildViewSwitchOverlays,
  bringOverlayToFront,
  clipIndexAt,
  deleteClipAt,
  deleteClips,
  duplicateClips,
  deleteOverlay,
  deletePipOverlayAndCloseGap,
  duplicateOverlay,
  duplicateTimedOverlay,
  insertClip,
  layerBehind,
  layerInFront,
  overlayStack,
  moveOverlayTime,
  overlaysActiveAt,
  removeSilentRanges,
  splitClipAtTimes,
  reorderClip,
  reorderClips,
  rippleShiftTracks,
  setClipsDuration,
  resizeAudioOverlayTime,
  resizeClipEdge,
  resizeOverlayTime,
  sendOverlayToBack,
  splitClipAt,
  splitAudioOverlayAt,
  setImageClipLengths,
  mergeClipsInPlace,
  splitPipOverlayAt,
  toKeepSegments,
  updateClip,
  updateOverlay,
} from "./videoEditHandlers";
import { AudioOverlay, Clip, ImageOverlay, PipOverlay, TextOverlay } from "../utils/videoEditTypes";

function makeClip(overrides: Partial<Clip> = {}): Clip {
  return { id: "clip-1", sourcePath: "video.mp4", start: 0, end: 10, ...overrides };
}

function makeTextOverlay(overrides: Partial<TextOverlay> = {}): TextOverlay {
  return {
    id: "overlay-1",
    text: "hello",
    color: "#fff",
    x: 0.1,
    y: 0.1,
    width: 0.3,
    height: 0.1,
    fontSize: 24,
    startTime: 1,
    endTime: 5,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function makeAudioOverlay(overrides: Partial<AudioOverlay> = {}): AudioOverlay {
  return {
    id: "audio-1",
    src: "music.mp3",
    sourceDuration: 20,
    startTime: 2,
    endTime: 8,
    trimStart: 0,
    volume: 1,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("toKeepSegments", () => {
  it("maps clips to export-ready segments in the same order, sanitizing crop", () => {
    const clips = [
      makeClip({ id: "a", start: 0, end: 5 }),
      makeClip({ id: "b", start: 5, end: 10, crop: { x: 0, y: 0, width: NaN, height: 1 } }),
    ];
    const segments = toKeepSegments(clips);
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ sourcePath: "video.mp4", start: 0, end: 5 });
    // A crop with a non-finite width is dropped back to "uncropped" rather than sent to export.
    expect(segments[1].crop).toBeUndefined();
  });

  it("carries speed and noiseReduction through unchanged", () => {
    const [segment] = toKeepSegments([makeClip({ speed: 1.5, noiseReduction: 0.5 })]);
    expect(segment.speed).toBe(1.5);
    expect(segment.noiseReduction).toBe(0.5);
  });

  it("keeps a valid crop untouched", () => {
    const crop = { x: 0.1, y: 0.1, width: 0.5, height: 0.5 };
    const [segment] = toKeepSegments([makeClip({ crop })]);
    expect(segment.crop).toEqual(crop);
  });
});

describe("clipIndexAt", () => {
  const clips = [makeClip({ id: "a", sourcePath: "x.mp4", start: 0, end: 5 }), makeClip({ id: "b", sourcePath: "y.mp4", start: 0, end: 5 })];

  it("finds the clip matching both sourcePath and time range", () => {
    expect(clipIndexAt(clips, "y.mp4", 2)).toBe(1);
  });

  it("returns -1 when the time falls in another file's overlapping range", () => {
    // Both clips span [0,5) in source time but belong to different files - sourcePath disambiguates.
    expect(clipIndexAt(clips, "z.mp4", 2)).toBe(-1);
  });

  it("end time is exclusive", () => {
    expect(clipIndexAt(clips, "x.mp4", 5)).toBe(-1);
  });
});

describe("splitClipAt", () => {
  it("splits into two adjacent clips carrying the look/motion effects forward", () => {
    const clip = makeClip({ start: 0, end: 10, colorFilter: { preset: "bw", intensity: 1 }, speed: 2 });
    const result = splitClipAt([clip], 0, 4);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ start: 0, end: 4, speed: 2, colorFilter: { preset: "bw", intensity: 1 } });
    expect(result[1]).toMatchObject({ start: 4, end: 10, speed: 2 });
    expect(result[0].id).not.toBe(result[1].id);
  });

  it("only the first half keeps transitionIn", () => {
    const clip = makeClip({ start: 0, end: 10, transitionIn: { type: "fade", duration: 0.5 } });
    const [first, second] = splitClipAt([clip], 0, 4);
    expect(first.transitionIn).toEqual({ type: "fade", duration: 0.5 });
    expect(second.transitionIn).toBeUndefined();
  });

  it("is a no-op when the split point is too close to either edge", () => {
    const clips = [makeClip({ start: 0, end: 10 })];
    expect(splitClipAt(clips, 0, 0.01)).toBe(clips); // too close to start
    expect(splitClipAt(clips, 0, 9.99)).toBe(clips); // too close to end
  });

  it("is a no-op for an out-of-range index", () => {
    const clips = [makeClip()];
    expect(splitClipAt(clips, 5, 4)).toBe(clips);
  });
});

describe("removeSilentRanges", () => {
  it("keeps the non-silent pieces and drops the silent ones", () => {
    const clip = makeClip({ start: 0, end: 10 });
    const result = removeSilentRanges([clip], "clip-1", [{ start: 3, end: 6 }]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ start: 0, end: 3 });
    expect(result[1]).toMatchObject({ start: 6, end: 10 });
  });

  it("intersects ranges against the clip's own bounds rather than trusting the caller", () => {
    // detect_silence scans the WHOLE source file - a range starting before this clip's own start
    // must be clamped, not applied as-is.
    const clip = makeClip({ start: 5, end: 10 });
    const result = removeSilentRanges([clip], "clip-1", [{ start: 0, end: 7 }]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ start: 7, end: 10 });
  });

  it("removes the clip entirely when it's silent throughout", () => {
    const clip = makeClip({ start: 0, end: 10 });
    const result = removeSilentRanges([clip], "clip-1", [{ start: 0, end: 10 }]);
    expect(result).toHaveLength(0);
  });

  it("only the first kept piece retains transitionIn", () => {
    const clip = makeClip({ start: 0, end: 10, transitionIn: { type: "fade", duration: 0.5 } });
    const result = removeSilentRanges([clip], "clip-1", [{ start: 3, end: 6 }]);
    expect(result[0].transitionIn).toEqual({ type: "fade", duration: 0.5 });
    expect(result[1].transitionIn).toBeUndefined();
  });

  it("is a no-op when no range actually overlaps the clip", () => {
    const clips = [makeClip({ start: 0, end: 10 })];
    expect(removeSilentRanges(clips, "clip-1", [{ start: 20, end: 25 }])).toBe(clips);
  });
});

describe("applyAutoZoomAtClicks", () => {
  it("inserts a zoom-in/zoom-out pair around a click roughly in the middle", () => {
    const clip = makeClip({ start: 0, end: 10 });
    const result = applyAutoZoomAtClicks([clip], "clip-1", [{ time: 5, x: 0.5, y: 0.5 }]);
    // lead-in piece, zoom-in, zoom-out, trailing piece
    expect(result.length).toBeGreaterThanOrEqual(3);
    const kenBurnsPresets = result.map((c) => c.kenBurns?.preset).filter(Boolean);
    expect(kenBurnsPresets).toEqual(["zoom-in", "zoom-out"]);
    // Segments stay contiguous and cover the whole original clip.
    expect(result[0].start).toBe(0);
    expect(result[result.length - 1].end).toBe(10);
  });

  it("skips a click too close to the clip's own edge to fit a full zoom window", () => {
    const clips = [makeClip({ start: 0, end: 1 })]; // too short for the ~3.1s zoom envelope
    const result = applyAutoZoomAtClicks(clips, "clip-1", [{ time: 0.5, x: 0.5, y: 0.5 }]);
    // The click doesn't get its own zoom (no room for it), but the clip still comes back as one
    // piece spanning its original range - just rebuilt (new id), not the same object reference.
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ start: 0, end: 1 });
    expect(result[0].kenBurns).toBeUndefined();
  });

  it("ignores clicks outside the clip's own [start,end) range", () => {
    const clips = [makeClip({ start: 5, end: 10 })];
    expect(applyAutoZoomAtClicks(clips, "clip-1", [{ time: 2, x: 0.5, y: 0.5 }])).toBe(clips);
  });
});

describe("buildViewSwitchOverlays", () => {
  it("pairs a screen->camera->screen sequence into one full-frame camera interval", () => {
    const overlays = buildViewSwitchOverlays(
      [
        { time: 2, mode: "camera" },
        { time: 6, mode: "screen" },
      ],
      0,
      10,
      0,
      undefined,
      "webcam.mp4"
    );
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({
      sourcePath: "webcam.mp4",
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      shape: "rectangle",
      trimStart: 2,
      sourceDuration: 4,
      startTime: 2,
      endTime: 6,
      muted: true,
      volume: 0,
    });
  });

  it("infers camera as already active at clipStart from the last event before it", () => {
    // Switched to camera at t=1 (before this clip even starts) and never switched back - the
    // whole clip should come back as one camera interval starting at its own clipStart (source
    // time 5), which - since this clip starts at output time 0 (clipOutputStart=0) - maps to
    // output time 0 through clipEnd-clipStart=5.
    const overlays = buildViewSwitchOverlays([{ time: 1, mode: "camera" }], 5, 10, 0, undefined, "webcam.mp4");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({ trimStart: 5, sourceDuration: 5, startTime: 0, endTime: 5 });
  });

  it("clamps a camera interval still active at clip end to clipEnd", () => {
    const overlays = buildViewSwitchOverlays([{ time: 3, mode: "camera" }], 0, 10, 0, undefined, "webcam.mp4");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({ startTime: 3, endTime: 10 });
  });

  it("returns nothing when the recording never left the screen view during this clip", () => {
    const overlays = buildViewSwitchOverlays([], 0, 10, 0, undefined, "webcam.mp4");
    expect(overlays).toHaveLength(0);
  });

  it("supports multiple non-overlapping camera intervals", () => {
    const overlays = buildViewSwitchOverlays(
      [
        { time: 1, mode: "camera" },
        { time: 2, mode: "screen" },
        { time: 4, mode: "camera" },
        { time: 5, mode: "screen" },
      ],
      0,
      10,
      0,
      undefined,
      "webcam.mp4"
    );
    expect(overlays).toHaveLength(2);
    expect(overlays.map((o) => [o.startTime, o.endTime])).toEqual([
      [1, 2],
      [4, 5],
    ]);
  });

  it("places intervals in OUTPUT-timeline coordinates via clipOutputStart, independent of source-time clipStart", () => {
    // This clip's own source range is [20,30) but it's the SECOND clip on the timeline, starting
    // at output second 10 - a camera interval at source t=22..24 should land at output t=12..14.
    const overlays = buildViewSwitchOverlays(
      [
        { time: 22, mode: "camera" },
        { time: 24, mode: "screen" },
      ],
      20,
      30,
      10,
      undefined,
      "webcam.mp4"
    );
    expect(overlays[0]).toMatchObject({ startTime: 12, endTime: 14, trimStart: 22, sourceDuration: 2 });
  });

  it("converts source-time intervals to output-time using the clip's own speed", () => {
    // 2x speed: a 4-second source interval plays back in 2 output seconds.
    const overlays = buildViewSwitchOverlays(
      [
        { time: 2, mode: "camera" },
        { time: 6, mode: "screen" },
      ],
      0,
      10,
      0,
      2,
      "webcam.mp4"
    );
    expect(overlays[0]).toMatchObject({ trimStart: 2, sourceDuration: 4, startTime: 1, endTime: 3 });
  });
});

describe("deleteClipAt / reorderClip / insertClip", () => {
  it("deleteClipAt removes exactly the targeted clip", () => {
    const clips = [makeClip({ id: "a" }), makeClip({ id: "b" }), makeClip({ id: "c" })];
    const result = deleteClipAt(clips, 1);
    expect(result.map((c) => c.id)).toEqual(["a", "c"]);
  });

  it("reorderClip moves a clip to a new position without touching its own start/end", () => {
    const clips = [makeClip({ id: "a" }), makeClip({ id: "b" }), makeClip({ id: "c" })];
    const result = reorderClip(clips, 0, 2);
    expect(result.map((c) => c.id)).toEqual(["b", "c", "a"]);
  });

  // A drag drops into a slot (insert before clip i, or after the last); reorderTarget turns that into
  // reorderClip's index. Each case is what a person dragging expects to see.
  it("a drop slot lands the clip exactly where it was dropped, in either direction", () => {
    const ids = ["a", "b", "c", "d"];
    const clips = ids.map((id) => makeClip({ id }));
    const drop = (from: number, slot: number) => reorderClip(clips, from, reorderTarget(from, slot)).map((c) => c.id).join("");
    expect(drop(1, 1)).toBe("abcd"); // let go where it started
    expect(drop(1, 2)).toBe("abcd"); // a small nudge right, not past the neighbour: nothing moves
    expect(drop(1, 3)).toBe("acbd"); // just past the right neighbour: swaps with it, one place
    expect(drop(1, 4)).toBe("acdb"); // past everything: the end
    expect(drop(2, 1)).toBe("acbd"); // left past one neighbour
    expect(drop(2, 0)).toBe("cabd"); // all the way to the front
  });

  it("reorderClip clamps an out-of-range target index", () => {
    const clips = [makeClip({ id: "a" }), makeClip({ id: "b" })];
    const result = reorderClip(clips, 0, 99);
    expect(result.map((c) => c.id)).toEqual(["b", "a"]);
  });

  it("insertClip clamps the insertion index into range", () => {
    const clips = [makeClip({ id: "a" })];
    const inserted = makeClip({ id: "new" });
    expect(insertClip(clips, 99, inserted).map((c) => c.id)).toEqual(["a", "new"]);
    expect(insertClip(clips, -5, inserted).map((c) => c.id)).toEqual(["new", "a"]);
  });
});

describe("resizeClipEdge", () => {
  it("clamps the start edge against the opposite edge minus the minimum clip length", () => {
    const clips = [makeClip({ id: "a", start: 2, end: 10 })];
    const result = resizeClipEdge(clips, "a", "start", 100, 20); // way past `end`
    expect(result[0].start).toBeLessThan(10);
    expect(result[0].end).toBe(10);
  });

  it("clamps the end edge against maxEnd (the source file's own duration)", () => {
    const clips = [makeClip({ id: "a", start: 0, end: 5 })];
    const result = resizeClipEdge(clips, "a", "end", 8, 100);
    expect(result[0].end).toBe(8);
  });

  it("leaves other clips untouched", () => {
    const clips = [makeClip({ id: "a" }), makeClip({ id: "b", start: 20, end: 30 })];
    const result = resizeClipEdge(clips, "a", "end", 100, 5);
    expect(result[1]).toEqual(clips[1]);
  });
});

describe("updateClip", () => {
  it("merges the patch into the matching clip only", () => {
    const clips = [makeClip({ id: "a" }), makeClip({ id: "b" })];
    const result = updateClip(clips, "a", { speed: 2, noiseReduction: 0.5 });
    expect(result[0]).toMatchObject({ speed: 2, noiseReduction: 0.5 });
    expect(result[1]).toEqual(clips[1]);
  });

  it("is a no-op (by value) for an unknown id", () => {
    const clips = [makeClip({ id: "a" })];
    expect(updateClip(clips, "missing", { speed: 2 })).toEqual(clips);
  });
});

describe("generic overlay CRUD (updateOverlay / deleteOverlay / overlaysActiveAt)", () => {
  it("updateOverlay merges the patch and bumps updatedAt", () => {
    const overlays = [makeTextOverlay({ id: "a", updatedAt: 0 })];
    const result = updateOverlay(overlays, "a", { text: "changed" });
    expect(result[0].text).toBe("changed");
    expect(result[0].updatedAt).toBeGreaterThan(0);
  });

  it("deleteOverlay removes only the matching overlay", () => {
    const overlays = [makeTextOverlay({ id: "a" }), makeTextOverlay({ id: "b" })];
    expect(deleteOverlay(overlays, "a").map((o) => o.id)).toEqual(["b"]);
  });

  it("overlaysActiveAt is [start,end) - inclusive start, exclusive end", () => {
    const overlays = [makeTextOverlay({ startTime: 1, endTime: 5 })];
    expect(overlaysActiveAt(overlays, 1)).toHaveLength(1);
    expect(overlaysActiveAt(overlays, 4.999)).toHaveLength(1);
    expect(overlaysActiveAt(overlays, 5)).toHaveLength(0);
    expect(overlaysActiveAt(overlays, 0.999)).toHaveLength(0);
  });
});

describe("resizeOverlayTime / moveOverlayTime", () => {
  it("resizeOverlayTime clamps the start edge to leave the minimum overlay duration", () => {
    const overlays = [makeTextOverlay({ id: "a", startTime: 1, endTime: 5 })];
    const result = resizeOverlayTime(overlays, "a", "start", 100, 4.99);
    expect(result[0].startTime).toBeLessThanOrEqual(4.9); // MIN_OVERLAY_DURATION away from endTime
  });

  it("moveOverlayTime preserves duration while shifting both edges", () => {
    const overlays = [makeTextOverlay({ id: "a", startTime: 1, endTime: 5 })]; // duration 4
    const result = moveOverlayTime(overlays, "a", 10, 100);
    expect(result[0].startTime).toBe(10);
    expect(result[0].endTime).toBe(14);
  });

  it("moveOverlayTime clamps so the range never slides past the timeline's own end", () => {
    const overlays = [makeTextOverlay({ id: "a", startTime: 1, endTime: 5 })]; // duration 4
    const result = moveOverlayTime(overlays, "a", 99, 10); // maxEnd = 10
    expect(result[0].endTime).toBe(10);
    expect(result[0].startTime).toBe(6);
  });
});

describe("duplicateOverlay / bringOverlayToFront / sendOverlayToBack", () => {
  it("duplicateOverlay offsets position and assigns a new id", () => {
    const original = makeTextOverlay({ id: "a", x: 0.5, y: 0.5 });
    const copy = duplicateOverlay(original);
    expect(copy.id).not.toBe(original.id);
    expect(copy.x).toBeGreaterThan(original.x);
    expect(copy.y).toBeGreaterThan(original.y);
  });

  it("duplicateOverlay clamps position at the frame's own edge", () => {
    const original = makeTextOverlay({ x: 0.99, y: 0.99 });
    const copy = duplicateOverlay(original);
    expect(copy.x).toBeLessThanOrEqual(1);
    expect(copy.y).toBeLessThanOrEqual(1);
  });

  it("bringOverlayToFront moves the overlay to the end of the array", () => {
    const overlays = [makeTextOverlay({ id: "a" }), makeTextOverlay({ id: "b" }), makeTextOverlay({ id: "c" })];
    expect(bringOverlayToFront(overlays, "a").map((o) => o.id)).toEqual(["b", "c", "a"]);
  });

  it("sendOverlayToBack moves the overlay to the start of the array", () => {
    const overlays = [makeTextOverlay({ id: "a" }), makeTextOverlay({ id: "b" }), makeTextOverlay({ id: "c" })];
    expect(sendOverlayToBack(overlays, "c").map((o) => o.id)).toEqual(["c", "a", "b"]);
  });

  it("is a no-op when already at the target end", () => {
    const overlays = [makeTextOverlay({ id: "a" }), makeTextOverlay({ id: "b" })];
    expect(bringOverlayToFront(overlays, "b")).toBe(overlays);
    expect(sendOverlayToBack(overlays, "a")).toBe(overlays);
  });
});

describe("overlayStack / layerInFront / layerBehind", () => {
  const image = (id: string, layer?: number) => ({ id, layer }) as ImageOverlay;
  const text = (id: string, layer?: number) => makeTextOverlay({ id, layer });
  const order = (images: ImageOverlay[], texts: TextOverlay[]) => overlayStack(images, texts).map((s) => s.o.id);

  it("puts text over pictures when no layer is set", () => {
    expect(order([image("p1"), image("p2")], [text("t1")])).toEqual(["p1", "p2", "t1"]);
  });

  it("stacks text and pictures together by layer", () => {
    expect(order([image("p1", 2)], [text("t1"), text("t2", -1)])).toEqual(["t2", "t1", "p1"]);
  });

  it("brings a picture over the text and sends text under a picture", () => {
    const images = [image("p1")];
    const texts = [text("t1")];
    expect(layerInFront(images, texts, "p1")).toBe(2);
    expect(order([image("p1", 2)], texts)).toEqual(["t1", "p1"]);
    expect(layerBehind(images, texts, "t1")).toBe(-1);
    expect(order(images, [text("t1", -1)])).toEqual(["t1", "p1"]);
  });

  it("is null when already on top / at the bottom", () => {
    expect(layerInFront([image("p1")], [text("t1")], "t1")).toBeNull();
    expect(layerBehind([image("p1")], [text("t1")], "p1")).toBeNull();
  });

  it("gives a new overlay the layer over everything", () => {
    expect(layerInFront([image("p1", 4)], [text("t1")], "")).toBe(5);
    expect(layerInFront([], [], "")).toBeNull();
  });
});

describe("resizeAudioOverlayTime", () => {
  it("trims into the source when dragging the start edge - trimStart tracks the shift", () => {
    const overlays = [makeAudioOverlay({ id: "a", startTime: 2, endTime: 8, trimStart: 1, sourceDuration: 20 })];
    const result = resizeAudioOverlayTime(overlays, "a", "start", 100, 4);
    expect(result[0].startTime).toBe(4);
    expect(result[0].trimStart).toBe(3); // shifted by the same +2 the startTime moved
  });

  it("can't reveal more of the source than exists before the current trim window", () => {
    // trimStart=1 means only 1s of source exists before the current window - dragging start
    // earlier than that (to startTime - trimStart = 1) must clamp, not go to 0.
    const overlays = [makeAudioOverlay({ id: "a", startTime: 2, endTime: 8, trimStart: 1, sourceDuration: 20 })];
    const result = resizeAudioOverlayTime(overlays, "a", "start", 100, -5);
    expect(result[0].startTime).toBe(1);
    expect(result[0].trimStart).toBe(0);
  });

  it("can't extend the end edge past what's left of the source", () => {
    // trimStart=15, duration=5 -> trimEnd=20 = sourceDuration exactly, so there's zero room left.
    const overlays = [makeAudioOverlay({ id: "a", startTime: 2, endTime: 7, trimStart: 15, sourceDuration: 20 })];
    const result = resizeAudioOverlayTime(overlays, "a", "end", 100, 50);
    expect(result[0].endTime).toBe(7); // unchanged - no room to extend into
  });
});

describe("duplicateTimedOverlay", () => {
  it("offsets the time range by the fixed duplicate offset", () => {
    const original = makeTextOverlay({ startTime: 1, endTime: 3 }); // duration 2
    const copy = duplicateTimedOverlay(original, 100);
    expect(copy.endTime - copy.startTime).toBe(2); // duration preserved
    expect(copy.startTime).toBeGreaterThan(original.startTime);
  });

  it("clamps duration itself when the overlay is already longer than the available timeline", () => {
    const original = makeTextOverlay({ startTime: 0, endTime: 50 }); // duration 50
    const copy = duplicateTimedOverlay(original, 10); // timeline only 10s long
    expect(copy.endTime - copy.startTime).toBeLessThanOrEqual(10);
    expect(copy.endTime).toBeLessThanOrEqual(10);
  });
});

describe("packAudioRows", () => {
  const audio = (id: string, startTime: number, endTime: number): AudioOverlay => ({
    id, src: `${id}.wav`, startTime, endTime, trimStart: 0, sourceDuration: endTime - startTime, volume: 1, createdAt: 0, updatedAt: 0,
  });

  it("stacks a detached voice/music pair into two rows", () => {
    const { rowOf, rowCount } = packAudioRows([audio("voice", 0, 99), audio("music", 0, 99)]);
    expect(rowCount).toBe(2);
    expect(new Set([rowOf.get("voice"), rowOf.get("music")])).toEqual(new Set([0, 1]));
  });

  it("reuses a row once the earlier overlay has ended", () => {
    const { rowOf, rowCount } = packAudioRows([audio("a", 0, 5), audio("b", 5, 10), audio("c", 2, 8)]);
    expect(rowCount).toBe(2);
    expect(rowOf.get("a")).toBe(0);
    expect(rowOf.get("c")).toBe(1);
    expect(rowOf.get("b")).toBe(0);
  });

  it("returns zero rows for no overlays", () => {
    expect(packAudioRows([]).rowCount).toBe(0);
  });
});

function makePip(overrides: Partial<PipOverlay> = {}): PipOverlay {
  return {
    id: "pip",
    sourcePath: "cam.mp4",
    x: 0.6,
    y: 0.6,
    width: 0.3,
    height: 0.3,
    shape: "rounded",
    trimStart: 2,
    sourceDuration: 60,
    startTime: 10,
    endTime: 30,
    volume: 1,
    muted: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("splitPipOverlayAt", () => {
  it("cuts one pip into two contiguous pieces that continue through the source", () => {
    const [first, second] = splitPipOverlayAt([makePip({ crop: { x: 0.1, y: 0, width: 0.5, height: 1 } })], "pip", 15);
    expect(first).toMatchObject({ id: "pip", startTime: 10, endTime: 15, trimStart: 2 });
    expect(second).toMatchObject({ startTime: 15, endTime: 30, trimStart: 7, x: 0.6, shape: "rounded", crop: { x: 0.1, y: 0, width: 0.5, height: 1 } });
    expect(second.id).not.toBe("pip");
  });

  it("refuses a cut too close to either edge, or for an unknown id", () => {
    const overlays = [makePip()];
    expect(splitPipOverlayAt(overlays, "pip", 10.05)).toBe(overlays);
    expect(splitPipOverlayAt(overlays, "pip", 29.95)).toBe(overlays);
    expect(splitPipOverlayAt(overlays, "missing", 15)).toBe(overlays);
  });
});

describe("deletePipOverlayAndCloseGap", () => {
  it("removes a cut-out middle piece and joins the rest of the chain back up", () => {
    const [a, rest] = splitPipOverlayAt([makePip()], "pip", 15);
    const [b, c] = splitPipOverlayAt([rest], rest.id, 20);
    const result = deletePipOverlayAndCloseGap([a, b, c], b.id);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ id: a.id, startTime: 10, endTime: 15, trimStart: 2 });
    // Moved back by the deleted piece's 5s, but still plays the same source range as before.
    expect(result[1]).toMatchObject({ id: c.id, startTime: 15, endTime: 25, trimStart: 12 });
  });

  it("moves the whole chain after the deleted piece, not just its immediate neighbour", () => {
    const pieces = [
      makePip({ id: "a", startTime: 0, endTime: 5 }),
      makePip({ id: "b", startTime: 5, endTime: 8 }),
      makePip({ id: "c", startTime: 8, endTime: 12 }),
    ];
    const result = deletePipOverlayAndCloseGap(pieces, "a");
    expect(result.map((o) => [o.id, o.startTime, o.endTime])).toEqual([
      ["b", 0, 3],
      ["c", 3, 7],
    ]);
  });

  it("leaves gapped pieces, other sources and a lone pip where they are", () => {
    const pieces = [
      makePip({ id: "a", startTime: 0, endTime: 5 }),
      makePip({ id: "gapped", startTime: 6, endTime: 9 }),
      makePip({ id: "other", sourcePath: "screen2.mp4", startTime: 5, endTime: 7 }),
    ];
    const result = deletePipOverlayAndCloseGap(pieces, "a");
    expect(result.map((o) => [o.id, o.startTime])).toEqual([
      ["gapped", 6],
      ["other", 5],
    ]);
    expect(deletePipOverlayAndCloseGap([makePip()], "pip")).toEqual([]);
  });
});

describe("isDetachedAudioOverlay", () => {
  const base: AudioOverlay = { id: "a", src: "C:/music/song.mp3", startTime: 0, endTime: 5, trimStart: 0, sourceDuration: 5, volume: 1, createdAt: 0, updatedAt: 0 };

  it("recognizes flagged detach overlays", () => {
    expect(isDetachedAudioOverlay({ ...base, detached: true })).toBe(true);
  });

  it("recognizes legacy detach overlays by their cache folder", () => {
    expect(isDetachedAudioOverlay({ ...base, src: String.raw`C:\Users\x\AppData\Local\com.withbriefs.briefcast\detached-audio\abc-music.wav` })).toBe(true);
  });

  it("leaves user-added music alone", () => {
    expect(isDetachedAudioOverlay(base)).toBe(false);
  });
});

describe("freeze frame and reverse", () => {
  const base = (): Clip[] => [{ id: "a", sourcePath: "v.mp4", start: 2, end: 10, speed: 1.5, transitionIn: { type: "fade", duration: 1 } }];

  it("splits the clip at the frame and puts the still between the halves", () => {
    const clips = insertFreezeFrame(base(), "a", 5, "still.png", 2);
    expect(clips.map((c) => [c.sourcePath, c.start, c.end])).toEqual([
      ["v.mp4", 2, 5],
      ["still.png", 0, 2],
      ["v.mp4", 5, 10],
    ]);
    expect(clips[0].transitionIn).toBeDefined();
    expect(clips[2].transitionIn).toBeUndefined();
    expect(clips[2].speed).toBe(1.5);
  });

  it("puts the still before or after the clip at its very edges", () => {
    expect(insertFreezeFrame(base(), "a", 2, "s.png", 2).map((c) => c.sourcePath)).toEqual(["s.png", "v.mp4"]);
    expect(insertFreezeFrame(base(), "a", 10, "s.png", 2).map((c) => c.sourcePath)).toEqual(["v.mp4", "s.png"]);
  });

  it("reverses to the rendered file and back, keeping the clip's settings", () => {
    const reversed = reverseClip(base(), "a", "rev.mp4");
    expect(reversed[0]).toMatchObject({ sourcePath: "rev.mp4", start: 0, end: 8, speed: 1.5, reversedFrom: { sourcePath: "v.mp4", start: 2, end: 10 } });
    const restored = unreverseClip(reversed, "a");
    expect(restored[0]).toMatchObject({ sourcePath: "v.mp4", start: 2, end: 10, speed: 1.5 });
    expect(restored[0].reversedFrom).toBeUndefined();
  });

  it("un-reverses just the part of the render a trimmed or split piece covers", () => {
    const reversed = reverseClip(base(), "a", "rev.mp4");
    // Render times 0..3 are the LAST three seconds of the original (7..10).
    const piece = [{ ...reversed[0], start: 0, end: 3 }];
    expect(unreverseClip(piece, "a")[0]).toMatchObject({ sourcePath: "v.mp4", start: 7, end: 10 });
  });
});

describe("deleteClips / duplicateClips (multi-select)", () => {
  const clips = [makeClip({ id: "a" }), makeClip({ id: "b" }), makeClip({ id: "c" })];

  it("deletes every selected clip and keeps the rest in order", () => {
    expect(deleteClips(clips, ["a", "c"]).map((c) => c.id)).toEqual(["b"]);
  });

  it("returns the same array when nothing selected is present", () => {
    expect(deleteClips(clips, ["zzz"])).toBe(clips);
    expect(duplicateClips(clips, [], () => "x")).toBe(clips);
  });

  it("puts each copy right after its own original", () => {
    let n = 0;
    const result = duplicateClips(clips, ["a", "c"], () => `copy${++n}`);
    expect(result.map((c) => c.id)).toEqual(["a", "copy1", "b", "c", "copy2"]);
    expect(result[1]).toMatchObject({ sourcePath: "video.mp4", start: 0, end: 10 });
  });
});

describe("splitAudioOverlayAt", () => {
  const song = makeAudioOverlay({ id: "song", sourceDuration: 180, startTime: 2, endTime: 62, trimStart: 10, fadeInSec: 1, fadeOutSec: 3 });

  it("cuts into two back-to-back pieces that pick up where the other left off in the song", () => {
    const [a, b] = splitAudioOverlayAt([song], song.id, 12);
    expect(a).toMatchObject({ id: song.id, startTime: 2, endTime: 12, trimStart: 10, fadeInSec: 1, fadeOutSec: undefined });
    expect(b).toMatchObject({ startTime: 12, endTime: 62, trimStart: 20, fadeInSec: undefined, fadeOutSec: 3 });
    expect(b.id).not.toBe(song.id);
  });

  it("refuses a cut too close to either edge", () => {
    const overlays = [song];
    expect(splitAudioOverlayAt(overlays, song.id, 2.01)).toBe(overlays);
    expect(splitAudioOverlayAt(overlays, song.id, 61.99)).toBe(overlays);
  });
});

describe("setImageClipLengths", () => {
  it("sets every image clip to the length (speed respected) and leaves videos alone", () => {
    const clips = [
      makeClip({ id: "img", sourcePath: "a.jpg", start: 0, end: 5 }),
      makeClip({ id: "vid", sourcePath: "b.mp4", start: 1, end: 9 }),
      makeClip({ id: "fast", sourcePath: "c.png", start: 0, end: 5, speed: 2 }),
    ];
    const result = setImageClipLengths(clips, 0.2);
    expect(result[0].end).toBeCloseTo(0.2);
    expect(result[1]).toBe(clips[1]);
    expect(result[2].end).toBeCloseTo(0.4);
  });
});

describe("mergeClipsInPlace", () => {
  const a = makeClip({ id: "a", start: 0, end: 4 });
  const b = makeClip({ id: "b", start: 4, end: 7 });
  const c = makeClip({ id: "c", start: 7, end: 10 });

  it("joins back-to-back split pieces into one clip spanning them, in the first one's place", () => {
    const result = mergeClipsInPlace([a, b, c], ["c", "b"]);
    expect(result?.map((x) => [x.id, x.start, x.end])).toEqual([["a", 0, 4], ["b", 4, 10]]);
  });

  it("refuses (null) when something was cut out between them", () => {
    expect(mergeClipsInPlace([a, c], ["a", "c"])).toBeNull();
  });

  it("refuses when they aren't side by side on the timeline, differ in settings or source", () => {
    expect(mergeClipsInPlace([a, c, b], ["a", "b"])).toBeNull();
    expect(mergeClipsInPlace([a, { ...b, speed: 2 }], ["a", "b"])).toBeNull();
    expect(mergeClipsInPlace([a, { ...b, sourcePath: "other.mp4" }], ["a", "b"])).toBeNull();
  });
});

describe("splitClipAtTimes & studio polish export projection", () => {
  it("splits a clip at sorted interior scene cuts while preserving id on first piece and all clip settings", () => {
    const clip = makeClip({
      id: "main",
      start: 2,
      end: 12,
      videoPolish: { sharpen: 0.4, denoise: 0.3, deflicker: true },
      pitchSemitones: 2,
    });
    const result = splitClipAtTimes([clip], "main", [9, 5, 5.05, 1.5, 11.98]);
    expect(result).toHaveLength(3);
    expect(result[0].id).toBe("main");
    expect(result.map((c) => [c.start, c.end])).toEqual([
      [2, 5],
      [5, 9],
      [9, 12],
    ]);
    for (const piece of result) {
      expect(piece.videoPolish).toEqual(clip.videoPolish);
      expect(piece.pitchSemitones).toBe(2);
    }

    const segs = toKeepSegments(result);
    expect(segs[0].videoPolish).toEqual(clip.videoPolish);
    expect(segs[0].pitchSemitones).toBe(2);
  });

  it("drops zeroed videoPolish and pitchSemitones when projecting to KeepSegments", () => {
    const clean = makeClip({
      id: "clean",
      start: 0,
      end: 5,
      videoPolish: { sharpen: 0, denoise: 0, deflicker: false },
      pitchSemitones: 0,
    });
    const [seg] = toKeepSegments([clean]);
    expect(seg.videoPolish).toBeUndefined();
    expect(seg.pitchSemitones).toBeUndefined();
  });

  it("reorders a multi-selected group of clips preserving relative order", () => {
    const clips = ["a", "b", "c", "d", "e"].map((id) => makeClip({ id, start: 0, end: 2 }));
    // Move [b, d] to before index 5 (the end)
    expect(reorderClips(clips, ["d", "b"], 5).map((c) => c.id)).toEqual(["a", "c", "e", "b", "d"]);
    // Move [c, e] to the beginning
    expect(reorderClips(clips, ["c", "e"], 0).map((c) => c.id)).toEqual(["c", "e", "a", "b", "d"]);
    // No-op returns exact same array reference
    expect(reorderClips(clips, ["a", "b"], 0)).toBe(clips);
  });

  it("ripple-shifts downstream overlays and audio tracks when Sync-Lock is active", () => {
    const base = {
      textOverlays: [
        { id: "t1", startTime: 1, endTime: 3 } as never,
        { id: "t2", startTime: 10, endTime: 14 } as never,
      ],
      imageOverlays: [],
      blurOverlays: [],
      adjustmentLayers: [],
      pipOverlays: [{ id: "p1", startTime: 12, endTime: 16 } as never],
      audioOverlays: [{ id: "a1", startTime: 8, endTime: 20 } as never],
      scenes: [
        { id: "s-inline", startTime: 10 } as never,
        { id: "s-free", startTime: 10 } as never,
      ],
    };
    const shifted = rippleShiftTracks(base, [{ atOutputTime: 5, deltaSec: -3 }], new Set(["s-inline"]));
    expect((shifted.textOverlays[0] as { startTime: number }).startTime).toBe(1);
    expect((shifted.textOverlays[1] as { startTime: number; endTime: number }).startTime).toBe(7);
    expect((shifted.textOverlays[1] as { startTime: number; endTime: number }).endTime).toBe(11);
    expect((shifted.pipOverlays[0] as { startTime: number; endTime: number }).startTime).toBe(9);
    expect((shifted.audioOverlays[0] as { startTime: number; endTime: number }).startTime).toBe(5);
    // Inline scene stays untouched (syncInlineScenes owns it); free scene ripples
    expect((shifted.scenes[0] as { startTime: number }).startTime).toBe(10);
    expect((shifted.scenes[1] as { startTime: number }).startTime).toBe(7);
  });

  it("batch-sets output duration across multi-selected photo and video clips", () => {
    const clips: Clip[] = [
      { id: "p1", sourcePath: "a.jpg", start: 0, end: 0.5, speed: 2 },
      { id: "p2", sourcePath: "b.png", start: 0, end: 0.5, speed: 1 },
      { id: "v1", sourcePath: "clip.mp4", start: 2, end: 6, speed: 1 },
      { id: "untouched", sourcePath: "c.jpg", start: 0, end: 1.5, speed: 1 },
    ];
    const updated = setClipsDuration(
      clips,
      ["p1", "p2", "v1"],
      1.0,
      (p) => (p === "clip.mp4" ? 2.6 : null)
    );
    // p1 runs at 2x speed -> 1.0s output requires 2.0s source span
    expect(updated[0].end).toBeCloseTo(2.0, 4);
    // p2 runs at 1x speed -> 1.0s output requires 1.0s source span
    expect(updated[1].end).toBeCloseTo(1.0, 4);
    // v1 starts at 2.0s with 2.6s source max -> clamps cleanly to 2.6s (never past EOF)
    expect(updated[2].end).toBeCloseTo(2.6, 4);
    // unselected clip remains untouched
    expect(updated[3]).toBe(clips[3]);
  });
});
