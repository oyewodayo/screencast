// Covers utils/keyframes.ts - the keyframe curve the preview draws (export builds the same one).
import { describe, expect, it } from "vitest";
import {
  buildClipMotionRecipe,
  buildMotionRecipe,
  clipKeyframeAt,
  clipKeyframeStateAt,
  easeKeyframe,
  keyframeAt,
  keyframeStateAt,
  removeClipKeyframeAt,
  removeKeyframeAt,
  solveCubicBezier,
  upsertClipKeyframe,
  upsertKeyframe,
  OverlayKeyframe,
} from "./keyframes";

const kf = (time: number, x: number, extra: Partial<OverlayKeyframe> = {}): OverlayKeyframe => ({ time, x, y: 0, scale: 1, opacity: 1, easing: "linear", ...extra });

describe("keyframeStateAt", () => {
  it("holds before the first and after the last keyframe, and interpolates between", () => {
    const kfs = [kf(2, 0.8), kf(0, 0.2)];
    expect(keyframeStateAt(kfs, -1)?.x).toBeCloseTo(0.2);
    expect(keyframeStateAt(kfs, 1)?.x).toBeCloseTo(0.5);
    expect(keyframeStateAt(kfs, 5)?.x).toBeCloseTo(0.8);
    expect(keyframeStateAt(undefined, 1)).toBeNull();
  });

  it("eases by the starting keyframe's easing", () => {
    expect(keyframeStateAt([kf(0, 0, { easing: "ease" }), kf(1, 1)], 0.25)?.x).toBeCloseTo(easeKeyframe("ease", 0.25));
    expect(keyframeStateAt([kf(0, 0, { easing: "hold" }), kf(1, 1)], 0.99)?.x).toBe(0);
    expect(keyframeStateAt([kf(0, 0, { scale: 1, opacity: 1 }), kf(1, 0, { scale: 2, opacity: 0 })], 0.5)).toMatchObject({ scale: 1.5, opacity: 0.5 });
  });
});

describe("editing keyframes", () => {
  it("replaces a keyframe at the same moment instead of stacking a second one", () => {
    let kfs = upsertKeyframe(undefined, kf(1, 0.1));
    kfs = upsertKeyframe(kfs, kf(1.01, 0.4));
    kfs = upsertKeyframe(kfs, kf(0, 0));
    expect(kfs.map((k) => [k.time, k.x])).toEqual([[0, 0], [1.01, 0.4]]);
    expect(keyframeAt(kfs, 1)?.x).toBe(0.4);
    expect(removeKeyframeAt(kfs, 1)).toHaveLength(1);
  });
});

describe("cubic-bezier curves & motion recipes", () => {
  it("evaluates standard and overshoot cubic-bezier curves accurately", () => {
    expect(solveCubicBezier(0, [0.34, 1.45, 0.64, 1])).toBe(0);
    expect(solveCubicBezier(1, [0.34, 1.45, 0.64, 1])).toBe(1);
    expect(solveCubicBezier(0.5, [0, 0, 1, 1])).toBeCloseTo(0.5, 5);
    // Overshoot rises past 1.0 mid-curve
    expect(solveCubicBezier(0.55, [0.34, 1.45, 0.64, 1])).toBeGreaterThan(1.0);
    // Anticipate dips below 0.0 early in the curve
    expect(solveCubicBezier(0.18, [0.36, -0.35, 0.66, 1])).toBeLessThan(0);

    const kfs = [
      kf(0, 0, { easing: "bezier", bezier: [0.34, 1.45, 0.64, 1] }),
      kf(1, 0.5, { easing: "linear" }),
    ];
    expect(keyframeStateAt(kfs, 0.55)?.x).toBeGreaterThan(0.5);
  });

  it("builds valid 1-click Bezier motion recipes", () => {
    const pop = buildMotionRecipe("pop-in", { x: 0.2, y: 0.4 }, 3);
    expect(pop.length).toBe(4);
    expect(pop[0].easing).toBe("bezier");
    expect(pop[0].opacity).toBe(0);
    expect(pop[1].opacity).toBe(1);
    expect(pop[pop.length - 1].time).toBeCloseTo(3);

    const slide = buildMotionRecipe("slide-up", { x: 0.1, y: 0.5 }, 2);
    expect(slide[0].y).toBeGreaterThan(0.5);
    expect(slide[1].y).toBe(0.5);
  });

  it("evaluates clip-level zoom/pan Bezier keyframes and recipes accurately", () => {
    const kfs = buildClipMotionRecipe("zoom-punch", 4);
    expect(kfs.length).toBe(4);
    expect(clipKeyframeStateAt(kfs, 0)?.zoom).toBeCloseTo(1);
    expect(clipKeyframeStateAt(kfs, 0.6)?.zoom).toBeCloseTo(1.38);
    expect(clipKeyframeStateAt(kfs, 4)?.zoom).toBeCloseTo(1);

    const updated = upsertClipKeyframe(kfs, {
      time: 2,
      zoom: 1.8,
      cx: 0.3,
      cy: 0.4,
      opacity: 1,
      easing: "bezier",
      bezier: [0.34, 1.45, 0.64, 1],
    });
    expect(clipKeyframeAt(updated, 2)?.zoom).toBe(1.8);
    expect(removeClipKeyframeAt(updated, 2)).toHaveLength(4);
  });
});
