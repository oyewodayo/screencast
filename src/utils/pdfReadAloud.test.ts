import { describe, expect, it } from "vitest";
import { chunkPdfText, packPositionedLinesIntoChunks } from "./pdfReadAloud";

describe("pdfReadAloud helpers", () => {
  it("tags selection chunks with pageIndex and yFraction", () => {
    const chunks = chunkPdfText(
      "First sentence on page two. Second sentence continues here.\n\nA new paragraph follows cleanly.",
      1,
      0.35
    );
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(c.pageIndex).toBe(1);
      expect(c.yFraction).toBeCloseTo(0.35, 3);
      expect(c.text.length).toBeGreaterThan(0);
    }
  });

  it("rejoins hyphenated PDF line wraps and preserves vertical positions", () => {
    const chunks = packPositionedLinesIntoChunks(
      [
        { text: "Quantum field inter-", yFraction: 0.1 },
        { text: "actions obey conservation laws.", yFraction: 0.15 },
      ],
      0
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toContain("interactions");
    expect(chunks[0].pageIndex).toBe(0);
    expect(chunks[0].yFraction).toBeCloseTo(0.1, 3);
  });

  it("splits long multi-line pages into multiple chunks with advancing yFractions", () => {
    const lines = Array.from({ length: 24 }, (_, i) => ({
      text: `Sentence number ${i + 1} explains an important detail about this research paper.`,
      yFraction: i / 24,
    }));
    const chunks = packPositionedLinesIntoChunks(lines, 4);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].pageIndex).toBe(4);
    expect(chunks[chunks.length - 1].yFraction).toBeGreaterThan(chunks[0].yFraction);
  });
});
