import { describe, expect, it } from "vitest";
import { computeFrameColorStats, rgbToWheel, wheelToRgb } from "./proColorMath";

describe("proColorMath", () => {
  it("round-trips 2D wheel puck coordinates and master ring cleanly", () => {
    const rgb = wheelToRgb(0.4, -0.3, 0.1, 1.0, 0.5);
    const back = rgbToWheel(rgb, 1.0, 0.5);
    expect(back.x).toBeCloseTo(0.4, 4);
    expect(back.y).toBeCloseTo(-0.3, 4);
    expect(back.master).toBeCloseTo(0.1, 4);
  });

  it("computes RGB mean and standard deviation accurately for shot matching", () => {
    // Two pixels: pure black (0,0,0) and pure white (255,255,255) -> mean 0.5, stdDev 0.5.
    const px = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    const stats = computeFrameColorStats(px);
    expect(stats.mean[0]).toBeCloseTo(0.5, 4);
    expect(stats.stdDev[0]).toBeCloseTo(0.5, 4);
  });
});
