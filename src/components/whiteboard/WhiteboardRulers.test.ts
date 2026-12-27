import { describe, expect, it } from "vitest";
import {
  computeRulerStep,
  formatRulerValue,
  hasAnyRulerEnabled,
  pxPerRulerUnit,
} from "./WhiteboardRulers";

describe("WhiteboardRulers math", () => {
  it("converts unit scales accurately (CSS 96 DPI & 24px grid)", () => {
    expect(pxPerRulerUnit("px")).toBe(1);
    expect(pxPerRulerUnit("in")).toBe(96);
    expect(pxPerRulerUnit("cm")).toBeCloseTo(96 / 2.54, 5);
    expect(pxPerRulerUnit("grid")).toBe(24);
  });

  it("picks clean 1-2-5 major intervals that never crowd labels across zoom levels", () => {
    for (const zoom of [0.15, 0.5, 1, 2, 4]) {
      for (const unit of ["px", "cm", "in", "grid"] as const) {
        const { majorUnits, minorDivisions } = computeRulerStep(zoom, unit, 72);
        const majorScreenPx = majorUnits * pxPerRulerUnit(unit) * zoom;
        expect(majorScreenPx).toBeGreaterThanOrEqual(72 - 1e-6);
        expect(minorDivisions).toBeGreaterThanOrEqual(2);
      }
    }
    expect(computeRulerStep(1, "px", 72).majorUnits).toBe(100);
    expect(computeRulerStep(2, "px", 72).majorUnits).toBe(50);
    expect(computeRulerStep(1, "in", 72).majorUnits).toBe(1);
  });

  it("formats ruler labels cleanly without floating-point noise or -0", () => {
    expect(formatRulerValue(-0, 100)).toBe("0");
    expect(formatRulerValue(-1e-12, 0.5)).toBe("0");
    expect(formatRulerValue(200, 100)).toBe("200");
    expect(formatRulerValue(0.30000000000000004, 0.1)).toBe("0.3");
    expect(formatRulerValue(2.5, 0.5)).toBe("2.5");
  });

  it("detects whether any of the 4 edges are enabled", () => {
    expect(hasAnyRulerEnabled({ top: false, bottom: false, left: false, right: false, unit: "px" })).toBe(false);
    expect(hasAnyRulerEnabled({ top: false, bottom: true, left: false, right: false, unit: "px" })).toBe(true);
    expect(hasAnyRulerEnabled({ top: false, bottom: false, left: false, right: true, unit: "cm" })).toBe(true);
  });
});
