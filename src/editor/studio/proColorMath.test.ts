  import { describe, expect, it } from "vitest";
import { DEFAULT_LOG_WHEELS, DEFAULT_PRIMARY_GRADE } from "../engineClient";
import {
  applyColorDensity,
  applyPrintFilmStock,
  computeAutoCleanGain,
  computeFrameColorStats,
  evaluateProColorGraphPixel,
  evalPowerWindowMatte,
  hasActiveProGraph,
  rgbToWheel,
  transformPixelWideGamut,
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
    const px = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    const stats = computeFrameColorStats(px);
    expect(stats.mean[0]).toBeCloseTo(0.5, 4);
    expect(stats.stdDev[0]).toBeCloseTo(0.5, 4);
  });

  it("computes clip-locked CLEAN auto-normalize gain toward target P95 and neutral highlight WB", () => {
    // Dark warm frame (~0.45 R, 0.40 G, 0.30 B) should brighten (capped <= 1.35) and cool slightly toward neutral.
    const px = new Uint8ClampedArray(4 * 20);
    for (let i = 0; i < 20; i++) {
      px[i * 4] = 128;
      px[i * 4 + 1] = 112;
      px[i * 4 + 2] = 88;
      px[i * 4 + 3] = 255;
    }
    const [gr, _gg, gb] = computeAutoCleanGain(px, 0.74, 0.25);
    expect(gr).toBeGreaterThan(1.0);
    expect(gb).toBeGreaterThan(gr); // neutralizes warm cast by lifting blue more than red
  });

  it("matches Rust wide-gamut 3x3 CST for S-Log3 mid-grey and Rec.709 identity", () => {
    const id = transformPixelWideGamut([0.5, 0.5, 0.5], "rec709", "rec709", null, false);
    expect(id[0]).toBeCloseTo(0.5, 2);
    expect(id[1]).toBeCloseTo(0.5, 2);
    expect(id[2]).toBeCloseTo(0.5, 2);

    const slogGrey = 420 / 1023;
    const out = transformPixelWideGamut([slogGrey, slogGrey, slogGrey], "s-log3", "rec709", null, true);
    expect(out[0]).toBeGreaterThan(0.3);
    expect(out[0]).toBeLessThan(0.6);
  });

  it("evaluates live color wheel adjustments and true Outside node matte inversion", () => {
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

    // Node 1 qualifies green pixels & boosts exposure; Node 2 (Outside) desaturates everything else.
    const splitGraph = {
      ...neutralGraph,
      nodes: [
        {
          ...neutralGraph.nodes[0],
          primary: { ...DEFAULT_PRIMARY_GRADE, exposure: 0.5 },
          qualifier: {
            enabled: true,
            hueCenterDeg: 120,
            hueWidthDeg: 25,
            hueSoftnessDeg: 10,
            satMin: 0.3,
            satMax: 1.0,
            lumMin: 0.1,
            lumMax: 0.9,
            softness: 0.05,
            invert: false,
          },
        },
        {
          id: "n2",
          label: "02 Outside",
          kind: "outside" as const,
          enabled: true,
          keyOutputGain: 1,
          primary: { ...DEFAULT_PRIMARY_GRADE, saturation: 0 },
          logWheels: { ...DEFAULT_LOG_WHEELS },
        },
      ],
    };

    const greenOut = evaluateProColorGraphPixel(0.1, 0.7, 0.1, splitGraph);
    expect(greenOut[1]).toBeGreaterThan(0.72);
    const redOut = evaluateProColorGraphPixel(0.8, 0.1, 0.1, splitGraph);
    expect(Math.abs(redOut[0] - redOut[1])).toBeLessThan(0.05);
  });

  it("evaluates Power Windows, Print Film Stocks, and Subtractive Color Density", () => {
    const win = {
      enabled: true,
      shape: "ellipse" as const,
      cx: 0.5,
      cy: 0.5,
      rx: 0.25,
      ry: 0.25,
      feather: 0.2,
      invert: false,
    };
    expect(evalPowerWindowMatte(win, 0.5, 0.5)).toBeCloseTo(1, 3);
    expect(evalPowerWindowMatte(win, 0.02, 0.02)).toBeCloseTo(0, 3);

    const [kr, _kg, kb] = applyPrintFilmStock(0.2, 0.2, 0.2, "kodak-2383-d65", 1);
    expect(kb).toBeGreaterThan(kr); // Kodak 2383 cool cyan shadow bias

    const [dr, dg, db] = applyColorDensity(0.9, 0.2, 0.1, 0.8);
    expect(dr).toBeLessThan(0.9); // Subtractive dye density deepens bright saturated hues
    expect(dr).toBeGreaterThan(dg);
    expect(dg).toBeGreaterThanOrEqual(db);
  });
});
