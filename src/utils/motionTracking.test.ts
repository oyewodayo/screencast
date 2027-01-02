import { describe, expect, it } from "vitest";
import {
  bakeTrackToOverlay,
  sampleTrackAt,
  simplifyTimed,
  smoothTrackSamples,
} from "./motionTracking";
import { keyframeStateAt } from "./keyframes";
import type { MotionTrackSample } from "./videoEditTypes";

describe("motion tracking keyframes", () => {
  it("keeps a straight move as two keyframes", () => {
    const points = Array.from({ length: 31 }, (_, i) => ({ time: i / 30, x: i * 2 }));
    expect(simplifyTimed(points, (p) => [p.x], 0.3)).toEqual([points[0], points[30]]);
  });

  it("stays within the tolerance of every sampled frame", () => {
    // A wobbly path: what a handheld track looks like.
    const points = Array.from({ length: 300 }, (_, i) => {
      const t = i / 30;
      return { time: t, x: 400 + 120 * Math.sin(t * 1.3) + 3 * Math.sin(t * 17), y: 200 + 60 * Math.cos(t * 0.7) };
    });
    const tol = 0.35;
    const kept = simplifyTimed(points, (p) => [p.x, p.y], tol);
    expect(kept.length).toBeLessThan(points.length);
    // Re-interpolate linearly between the kept keyframes: never more than tol off.
    for (const p of points) {
      const j = kept.findIndex((k) => k.time >= p.time);
      if (j <= 0) continue;
      const a = kept[j - 1];
      const b = kept[j];
      const f = (p.time - a.time) / (b.time - a.time);
      expect(Math.abs(a.x + (b.x - a.x) * f - p.x)).toBeLessThanOrEqual(tol + 1e-9);
      expect(Math.abs(a.y + (b.y - a.y) * f - p.y)).toBeLessThanOrEqual(tol + 1e-9);
    }
  });

  it("smooths jittery tracks while respecting lost-frame boundaries", () => {
    const raw: MotionTrackSample[] = Array.from({ length: 21 }, (_, i) => ({
      t: i / 30,
      cx: 0.5 + (i === 10 ? 0.2 : (i % 2 === 0 ? 0.01 : -0.01)),
      cy: 0.5,
      w: 0.1,
      h: 0.1,
      r: i * 1.5,
      c: i === 10 ? 0 : 0.9,
      lost: i === 10,
    }));
    const smoothed = smoothTrackSamples(raw, 0.6);
    // Lost sample is untouched.
    expect(smoothed[10].lost).toBe(true);
    expect(smoothed[10].cx).toBeCloseTo(0.7, 5);
    // Jitter in the found run is damped toward 0.5.
    expect(Math.abs(smoothed[4].cx - 0.5)).toBeLessThan(0.005);
  });

  it("bakes position, scale, and orbiting rotation into keyframes accurately", () => {
    const samples: MotionTrackSample[] = Array.from({ length: 31 }, (_, i) => {
      const f = i / 30;
      return {
        t: f,
        cx: 0.3 + 0.2 * f,
        cy: 0.4,
        w: 0.1 * (1 + 0.5 * f),
        h: 0.1 * (1 + 0.5 * f),
        r: 90 * f,
        c: 0.95,
        lost: false,
      };
    });
    const overlay = { x: 0.25, y: 0.25, width: 0.1, height: 0.1, startTime: 0, endTime: 1 };
    // At t=0: overlay centre is (0.30, 0.30), target centre is (0.30, 0.40) => offset (0, -0.10).
    const baked = bakeTrackToOverlay(samples, overlay, {
      anchorTime: 0,
      followScale: true,
      followRotation: true,
      smoothing: 0,
      frame: { width: 1920, height: 1080 },
    });
    const endState = keyframeStateAt(baked.keyframes, 1)!;
    // At t=1: target centre is (0.50, 0.40), scale=1.5, rot=+90deg.
    // Offset (0, -0.10) rotated +90deg -> (+0.10, 0), scaled 1.5 -> (+0.15, 0) => centre (0.65, 0.40) => top-left (0.60, 0.35).
    expect(endState.x).toBeCloseTo(0.6, 2);
    expect(endState.y).toBeCloseTo(0.35, 2);
    expect(endState.scale).toBeCloseTo(1.5, 2);
    expect(endState.rotation).toBeCloseTo(90, 1);

    // Position-only mode (blur / adjustment) keeps scale = 1 and rotation = 0.
    const posOnly = bakeTrackToOverlay(samples, overlay, {
      anchorTime: 0,
      followScale: true,
      followRotation: true,
      smoothing: 0,
      positionOnly: true,
      frame: { width: 1920, height: 1080 },
    });
    const posEnd = keyframeStateAt(posOnly.keyframes, 1)!;
    expect(posEnd.scale).toBeCloseTo(1, 5);
    expect(posEnd.rotation).toBeCloseTo(0, 5);
    expect(sampleTrackAt(samples, 0.5)?.cx).toBeCloseTo(0.4, 5);
  });
});
