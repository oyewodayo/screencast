import { describe, expect, it } from "vitest";
import { findMatchesInPageIndex, type PdfPageTextIndex } from "./pdfSearch";

describe("pdfSearch", () => {
  it("finds multiple case-insensitive matches and computes proportional sub-run rects", () => {
    const index: PdfPageTextIndex = {
      pageIndex: 2,
      text: "Exotic spin interactions and exotic fields",
      lower: "exotic spin interactions and exotic fields",
      runs: [
        { start: 0, end: 24, rect: { x1: 100, y1: 680, x2: 340, y2: 694 } },
        { start: 25, end: 42, rect: { x1: 100, y1: 660, x2: 270, y2: 674 } },
      ],
    };

    const matches = findMatchesInPageIndex(index, "exotic", 792);
    expect(matches).toHaveLength(2);
    expect(matches[0].pageIndex).toBe(2);
    expect(matches[0].rects[0].x1).toBeCloseTo(100, 1);
    expect(matches[0].rects[0].x2).toBeLessThan(200);
    expect(matches[1].rects[0].x1).toBeGreaterThan(100);
    expect(matches[1].yFraction).toBeGreaterThan(matches[0].yFraction);
  });

  it("returns empty array for blank query", () => {
    const index: PdfPageTextIndex = { pageIndex: 0, text: "Hello", lower: "hello", runs: [] };
    expect(findMatchesInPageIndex(index, "   ")).toEqual([]);
  });
});
