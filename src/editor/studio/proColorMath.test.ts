import { describe, expect, it } from "vitest";
import { DEFAULT_PRIMARY_GRADE } from "../engineClient";
import {
  computeFrameColorStats,
  evaluateProColorGraphPixel,
  hasActiveProGraph,
  rgbToWheel,
  wheelToRgb,
} from "./proColorMath";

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

  it("evaluates live color wheel adjustments and detects active graphs", () => {
    const neutralGraph = {
      inputSpace: "rec709" as const,
      outputSpace: "rec709" as const,
      tonemapHdrToSdr: true,
      nodes: [
        {
          id: "n1",
          label: "01 Primary",
          kind: "serial" as const,
          enabled: true,
          keyOutputGain: 1,
          primary: { ...DEFAULT_PRIMARY_GRADE },
        },
      ],
    };
    expect(hasActiveProGraph(neutralGraph)).toBe(false);

    const warmGraph = {
      ...neutralGraph,
      nodes: [
        {
          ...neutralGraph.nodes[0],
          primary: { ...DEFAULT_PRIMARY_GRADE, gain: [1.3, 1.0, 0.7] as [number, number, number] },
        },
      ],
    };
    expect(hasActiveProGraph(warmGraph)).toBe(true);
    const [r, g, b] = evaluateProColorGraphPixel(0.5, 0.5, 0.5, warmGraph);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });
});
