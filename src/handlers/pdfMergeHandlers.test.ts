import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  mergePdfSources,
  parsePageRange,
  reorderMergeItems,
  suggestMergedPdfName,
} from "./pdfMergeHandlers";

async function makeSamplePdf(
  pageSizes: Array<[number, number]>,
  options?: { blank?: boolean }
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [w, h] of pageSizes) {
    const page = doc.addPage([w, h]);
    if (!options?.blank) {
      page.drawRectangle({ x: 10, y: 10, width: Math.max(10, w - 20), height: Math.max(10, h - 20) });
    }
  }
  return doc.save();
}

describe("pdfMergeHandlers", () => {
  describe("parsePageRange", () => {
    it("returns all pages for empty or 'all' specs", () => {
      expect(parsePageRange("", 4)).toEqual({ indices: [0, 1, 2, 3], error: null });
      expect(parsePageRange("ALL", 3)).toEqual({ indices: [0, 1, 2], error: null });
    });

    it("parses mixed single pages, ranges, open ranges, and reverse ranges", () => {
      expect(parsePageRange("1-3, 5, 8-", 10)).toEqual({
        indices: [0, 1, 2, 4, 7, 8, 9],
        error: null,
      });
      expect(parsePageRange("-2, 4-3", 5)).toEqual({
        indices: [0, 1, 3, 2],
        error: null,
      });
    });

    it("returns clear validation errors for out-of-bounds or invalid tokens", () => {
      expect(parsePageRange("1-9", 5).error).toContain("outside 1–5");
      expect(parsePageRange("0", 5).error).toContain("outside 1–5");
      expect(parsePageRange("abc", 5).error).toContain("Invalid page token");
    });
  });

  describe("suggestMergedPdfName", () => {
    it("builds clean descriptive names for 1, 2, and 3+ files", () => {
      expect(suggestMergedPdfName(["Notes.pdf"])).toBe("Notes (merged).pdf");
      expect(suggestMergedPdfName(["Dark Matter.pdf", "Planck 2018.pdf"])).toBe(
        "Dark Matter + Planck 2018 (merged).pdf"
      );
      expect(suggestMergedPdfName(["A.pdf", "B.pdf", "C.pdf", "D.pdf"])).toBe(
        "A + 3 more (merged).pdf"
      );
    });
  });

  describe("reorderMergeItems", () => {
    it("moves items immutably without mutating the source array", () => {
      const orig = ["a", "b", "c", "d"];
      expect(reorderMergeItems(orig, 0, 2)).toEqual(["b", "c", "a", "d"]);
      expect(reorderMergeItems(orig, 3, 1)).toEqual(["a", "d", "b", "c"]);
      expect(orig).toEqual(["a", "b", "c", "d"]);
    });
  });

  describe("mergePdfSources", () => {
    it("merges multiple PDFs in order with page ranges and per-document rotation", async () => {
      const pdfA = await makeSamplePdf([
        [300, 400],
        [310, 410],
        [320, 420],
      ]);
      const pdfB = await makeSamplePdf([
        [500, 600],
        [510, 610],
      ]);

      const progressUpdates: number[] = [];
      const result = await mergePdfSources(
        [
          { name: "A.pdf", loadBytes: async () => pdfA, pageRange: "1, 3" },
          { name: "B.pdf", loadBytes: async () => pdfB, pageRange: "all", rotation: 90 },
        ],
        {
          title: "Combined Research.pdf",
          onProgress: (p) => progressUpdates.push(p.completedDocs),
        }
      );

      expect(result.totalPages).toBe(4);
      expect(result.mergedDocCount).toBe(2);
      expect(progressUpdates).toEqual([0, 1, 2]);

      const loaded = await PDFDocument.load(result.bytes);
      expect(loaded.getPageCount()).toBe(4);
      expect(loaded.getTitle()).toBe("Combined Research");
      expect(loaded.getPage(0).getSize()).toEqual({ width: 300, height: 400 });
      expect(loaded.getPage(1).getSize()).toEqual({ width: 320, height: 420 });
      expect(loaded.getPage(2).getSize()).toEqual({ width: 500, height: 600 });
      expect(loaded.getPage(2).getRotation().angle).toBe(90);
      expect(loaded.getPage(3).getRotation().angle).toBe(90);
    });

    it("supports uniform-portrait, stitch-vertical, and stitch-horizontal vector layouts", async () => {
      const portrait = await makeSamplePdf([[400, 600]]);
      const landscape = await makeSamplePdf([[800, 500]]);

      const uniform = await mergePdfSources(
        [
          { name: "P.pdf", loadBytes: async () => portrait },
          { name: "L.pdf", loadBytes: async () => landscape },
        ],
        { layout: "uniform-portrait" }
      );
      const uniformDoc = await PDFDocument.load(uniform.bytes);
      expect(uniformDoc.getPageCount()).toBe(2);
      expect(uniformDoc.getPage(0).getSize().width).toBeCloseTo(595.28, 1);
      expect(uniformDoc.getPage(1).getSize().height).toBeCloseTo(841.89, 1);

      const vertical = await mergePdfSources(
        [
          { name: "P.pdf", loadBytes: async () => portrait },
          { name: "L.pdf", loadBytes: async () => landscape },
        ],
        { layout: "stitch-vertical" }
      );
      const verticalDoc = await PDFDocument.load(vertical.bytes);
      expect(verticalDoc.getPageCount()).toBe(1);
      const vSize = verticalDoc.getPage(0).getSize();
      expect(vSize.height).toBeGreaterThan(vSize.width);

      const horizontal = await mergePdfSources(
        [
          { name: "P.pdf", loadBytes: async () => portrait },
          { name: "L.pdf", loadBytes: async () => landscape },
        ],
        { layout: "stitch-horizontal" }
      );
      const horizontalDoc = await PDFDocument.load(horizontal.bytes);
      expect(horizontalDoc.getPageCount()).toBe(1);
      const hSize = horizontalDoc.getPage(0).getSize();
      expect(hSize.width).toBeGreaterThan(hSize.height);

      // Blank page without `/Contents` stream must not throw during vertical stitching.
      const blank = await makeSamplePdf([[400, 600]], { blank: true });
      const withBlank = await mergePdfSources(
        [
          { name: "P.pdf", loadBytes: async () => portrait },
          { name: "Blank.pdf", loadBytes: async () => blank },
        ],
        { layout: "stitch-vertical" }
      );
      expect(withBlank.totalPages).toBe(1);
    });
  });
});
