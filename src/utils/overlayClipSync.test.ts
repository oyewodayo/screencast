import { describe, expect, it } from "vitest";
import { remapOverlaysForClipChanges } from "./overlayClipSync";
import { applyBeatMontageToClips, syntheticBeats } from "../editor/magic/beatMontage";
import { clipFrameAffine } from "./videoColorFilters";
import { keyframeStateAt } from "./keyframes";
import { clipOutputDuration } from "./clipTiming";
import type { BlurOverlay, Clip, ImageOverlay, MotionTrackAsset, TextOverlay } from "./videoEditTypes";

function makeClip(id: string, start: number, end: number, extra?: Partial<Clip>): Clip {
  return { id, sourcePath: "recording.mp4", start, end, ...extra };
}

function makeBlur(id: string, x: number, y: number, width: number, height: number, startTime: number, endTime: number): BlurOverlay {
  return {
    id,
    x,
    y,
    width,
    height,
    intensity: 0.7,
    shape: "rectangle",
    startTime,
    endTime,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("overlayClipSync — keeping blurs & tracked overlays locked across clip edits", () => {
  it("remaps Find & Blur email/phone boxes in both time AND Ken Burns zoom/pan after Auto-Cut to Beat", () => {
    // 4 clips of 4s each (total 16s), with email & phone blurs across every clip
    // plus one blur sitting in a trimmed-off tail (2.5s..3.8s of clip 1).
    const oldClips: Clip[] = [
      makeClip("c0", 0, 4),
      makeClip("c1", 4, 8),
      makeClip("c2", 8, 12),
      makeClip("c3", 12, 16),
    ];

    const emailBox = { x: 0.35, y: 0.28, width: 0.14, height: 0.025 };
    const phoneBox = { x: 0.56, y: 0.28, width: 0.09, height: 0.025 };

    const blurs: BlurOverlay[] = [
      // Clip 0 kept head (0..1s) + tail (1..4s)
      makeBlur("b-c0-email", emailBox.x, emailBox.y, emailBox.width, emailBox.height, 0, 4),
      // Clip 0 trimmed-off tail only (2.5..3.8s) -> must be dropped!
      makeBlur("b-c0-tail", phoneBox.x, phoneBox.y, phoneBox.width, phoneBox.height, 2.5, 3.8),
      // Clip 2 (originally 8..12s) -> must shift to clip 2's NEW output time (2..3s) AND track Ken Burns!
      makeBlur("b-c2-phone", phoneBox.x, phoneBox.y, phoneBox.width, phoneBox.height, 8, 12),
    ];

    const beats = syntheticBeats(120, 0, 30); // 0.5s/beat -> 2 beats = 1.0s per clip
    const { clips: newClips } = applyBeatMontageToClips(oldClips, beats, {
      everyBeats: 2,
      addMotion: true,
      transitionStyle: "whip",
      trimVideos: true,
    });

    const newTotal = newClips.reduce((s, c) => s + clipOutputDuration(c), 0);
    expect(newTotal).toBeCloseTo(4.0, 2);

    const res = remapOverlaysForClipChanges(oldClips, newClips, {
      blurOverlays: blurs,
      textOverlays: [],
      imageOverlays: [],
      pipOverlays: [],
      adjustmentLayers: [],
      motionTracks: [],
    });

    const outBlurs = res.blurOverlays!;
    // Tail-only blur was dropped — no blurs left scattered past the new 4s end!
    expect(outBlurs.find((b) => b.id === "b-c0-tail")).toBeUndefined();
    for (const b of outBlurs) {
      expect(b.endTime).toBeLessThanOrEqual(newTotal + 1e-3);
      expect(b.startTime).toBeGreaterThanOrEqual(0);
    }

    // Clip 2's phone blur moved from 8..12s -> 2..3s and tracks clip 2's Ken Burns frame-by-frame!
    const c2Blur = outBlurs.find((b) => b.id === "b-c2-phone")!;
    expect(c2Blur).toBeDefined();
    expect(c2Blur.startTime).toBeCloseTo(2.0, 2);
    expect(c2Blur.endTime).toBeCloseTo(3.0, 2);

    const c2 = newClips[2];
    expect(c2.kenBurns).toBeDefined();

    // Verify at start, middle, and end of clip 2 that the blur box covers the exact zoomed/panned phone box!
    const phoneCx = phoneBox.x + phoneBox.width / 2;
    const phoneCy = phoneBox.y + phoneBox.height / 2;
    for (const frac of [0, 0.5, 1]) {
      const m = clipFrameAffine(c2, frac);
      const wantCx = m.ax * phoneCx + m.bx;
      const wantCy = m.ay * phoneCy + m.by;
      const wantW = phoneBox.width * Math.abs(m.ax);
      const wantH = phoneBox.height * Math.abs(m.ay);
      const kf = keyframeStateAt(c2Blur.keyframes, frac * (c2Blur.endTime - c2Blur.startTime));
      const bx = kf ? kf.x : c2Blur.x;
      const by = kf ? kf.y : c2Blur.y;
      const gotCx = bx + c2Blur.width / 2;
      const gotCy = by + c2Blur.height / 2;
      expect(Math.abs(gotCx - wantCx)).toBeLessThan(0.002);
      expect(Math.abs(gotCy - wantCy)).toBeLessThan(0.002);
      // Blur box must be at least as large as the zoomed sensitive text at every frame.
      expect(c2Blur.width).toBeGreaterThanOrEqual(wantW - 1e-4);
      expect(c2Blur.height).toBeGreaterThanOrEqual(wantH - 1e-4);
    }
  });

  it("splits blurs cleanly across silence cuts and tracks Auto-Zoom / horizontal flip", () => {
    const oldClips: Clip[] = [makeClip("c0", 0, 10)];
    // Silence 3..5s removed, second piece flipped horizontally + cropped.
    const newClips: Clip[] = [
      makeClip("c0-a", 0, 3),
      makeClip("c0-b", 5, 10, { flipHorizontal: true }),
    ];
    const blur = makeBlur("b1", 0.2, 0.3, 0.1, 0.04, 0, 10);

    const res = remapOverlaysForClipChanges(oldClips, newClips, {
      blurOverlays: [blur],
      textOverlays: [],
      imageOverlays: [],
      pipOverlays: [],
      adjustmentLayers: [],
      motionTracks: [],
    });

    const out = res.blurOverlays!;
    expect(out).toHaveLength(2);
    // Piece 1: 0..3s, unchanged position
    expect(out[0].startTime).toBeCloseTo(0, 3);
    expect(out[0].endTime).toBeCloseTo(3, 3);
    expect(out[0].x).toBeCloseTo(0.2, 3);
    // Piece 2: 3..8s (shifted earlier by 2s!), mirrored horizontally: old cx=0.25 -> new cx=0.75 -> x=0.70!
    expect(out[1].startTime).toBeCloseTo(3, 3);
    expect(out[1].endTime).toBeCloseTo(8, 3);
    expect(out[1].x + out[1].width / 2).toBeCloseTo(0.75, 3);
  });

  it("remaps sourceAnchored redaction covers & reusable MotionTrackAssets while keeping unpinned titles undistorted", () => {
    const oldClips: Clip[] = [makeClip("c0", 0, 5)];
    const newClips: Clip[] = [makeClip("c0", 0, 2, { kenBurns: { preset: "zoom-in", intensity: 0.5 } })];

    const cover: ImageOverlay = {
      id: "cov1",
      src: "",
      sourceAnchored: true,
      x: 0.2,
      y: 0.2,
      width: 0.1,
      height: 0.1,
      opacity: 1,
      startTime: 0,
      endTime: 5,
      createdAt: 1,
      updatedAt: 1,
    };
    const plainTitle: TextOverlay = {
      id: "txt1",
      text: "Hello",
      color: "#fff",
      fontSize: 0.05,
      x: 0.1,
      y: 0.1,
      width: 0.3,
      height: 0.1,
      startTime: 0,
      endTime: 4,
      createdAt: 1,
      updatedAt: 1,
    };
    const trackAsset: MotionTrackAsset = {
      id: "tr1",
      name: "Logo",
      color: "#10b981",
      sourcePath: "recording.mp4",
      outStart: 0,
      outEnd: 5,
      anchorTime: 0,
      target: { x: 0.2, y: 0.2, width: 0.1, height: 0.1 },
      engine: "color-medianflow",
      mode: "auto",
      trackRotation: true,
      smoothing: 0.35,
      lostFraction: 0,
      samples: [
        { t: 0, cx: 0.25, cy: 0.25, w: 0.1, h: 0.1, r: 0, c: 1, lost: false },
        { t: 1, cx: 0.25, cy: 0.25, w: 0.1, h: 0.1, r: 0, c: 1, lost: false },
        { t: 2, cx: 0.25, cy: 0.25, w: 0.1, h: 0.1, r: 0, c: 1, lost: false },
        { t: 4, cx: 0.25, cy: 0.25, w: 0.1, h: 0.1, r: 0, c: 1, lost: false },
      ],
      createdAt: 1,
      updatedAt: 1,
    };

    const res = remapOverlaysForClipChanges(oldClips, newClips, {
      blurOverlays: [],
      textOverlays: [plainTitle],
      imageOverlays: [cover],
      pipOverlays: [],
      adjustmentLayers: [],
      motionTracks: [trackAsset],
    });

    // Cover is trimmed to 2s and scales up with Ken Burns zoom-in.
    const outCover = res.imageOverlays![0];
    expect(outCover.endTime).toBeCloseTo(2, 2);
    const endKf = keyframeStateAt(outCover.keyframes, 2)!;
    expect(endKf.scale).toBeGreaterThan(1.05);

    // Plain title is clamped to 2s but keeps its exact original static position (not warped by Ken Burns).
    const outTitle = res.textOverlays![0];
    expect(outTitle.endTime).toBeCloseTo(2, 2);
    expect(outTitle.x).toBe(0.1);
    expect(outTitle.keyframes).toBeUndefined();

    // MotionTrackAsset drops samples past 2s and zooms surviving samples with Ken Burns.
    const outTrack = res.motionTracks![0];
    expect(outTrack.outEnd).toBeCloseTo(2, 2);
    expect(outTrack.samples.length).toBe(3);
    expect(outTrack.samples[2].w).toBeGreaterThan(0.105);
  });
});
