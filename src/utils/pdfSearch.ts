// utils/pdfSearch.ts
//
// Fast, cached full-text search across a pdf.js document (`Ctrl+F` in PdfAnnotator.tsx).
// Builds a per-page normalized text index mapping character ranges back to exact PDF page-space
// rectangles (`PdfRect`), so matches highlight cleanly at any zoom level and jump directly to
// the matched page & vertical position.
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfRect } from "./pdfAnnotationTypes";

export interface PdfSearchRun {
  start: number; // char offset into page's full text
  end: number;
  rect: PdfRect;
}

export interface PdfPageTextIndex {
  pageIndex: number;
  text: string;
  lower: string;
  runs: PdfSearchRun[];
}

export interface PdfSearchMatch {
  id: string;
  pageIndex: number;
  rects: PdfRect[];
  // Normalized vertical fraction (0 = top, 1 = bottom) on the page for smooth scroll-to-match.
  yFraction: number;
}

/** Extracts a searchable text index for a single PDF page (`pageIndex` is 0-based). */
export async function buildPageTextIndex(
  pdfDoc: PDFDocumentProxy,
  pageIndex: number
): Promise<PdfPageTextIndex> {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const content = await page.getTextContent();
  let text = "";
  const runs: PdfSearchRun[] = [];

  for (const item of content.items) {
    if (!("str" in item)) continue;
    const str = item.str;
    if (!str) {
      if (item.hasEOL && text.length > 0 && !text.endsWith(" ")) text += " ";
      continue;
    }
    if (text.length > 0 && !text.endsWith(" ") && !str.startsWith(" ")) {
      text += " ";
    }
    const start = text.length;
    text += str;
    const end = text.length;

    // PDF coordinates (y-up): transform[4]=x, transform[5]=baseline y.
    const tx = item.transform;
    const x1 = tx?.[4] ?? 0;
    const baselineY = tx?.[5] ?? 0;
    const height = Math.max(6, Math.abs(item.height || tx?.[3] || tx?.[0] || 11));
    const width = Math.max(2, Math.abs(item.width || str.length * height * 0.45));
    runs.push({
      start,
      end,
      rect: {
        x1,
        y1: baselineY - height * 0.2,
        x2: x1 + width,
        y2: baselineY + height * 0.95,
      },
    });
  }

  return {
    pageIndex,
    text,
    lower: text.toLowerCase(),
    runs,
  };
}

/** Finds all case-insensitive matches of `query` inside a built `PdfPageTextIndex`. */
export function findMatchesInPageIndex(
  index: PdfPageTextIndex,
  query: string,
  pageHeightPdf = 792
): PdfSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: PdfSearchMatch[] = [];
  let pos = 0;
  let matchOrdinal = 0;
  const h = Math.max(1, pageHeightPdf);

  while (pos < index.lower.length) {
    const idx = index.lower.indexOf(needle, pos);
    if (idx === -1) break;
    const matchEnd = idx + needle.length;
    const rects: PdfRect[] = [];

    for (const run of index.runs) {
      if (run.end <= idx) continue;
      if (run.start >= matchEnd) break;
      const runLen = Math.max(1, run.end - run.start);
      const overlapStart = Math.max(idx, run.start) - run.start;
      const overlapEnd = Math.min(matchEnd, run.end) - run.start;
      const runWidth = run.rect.x2 - run.rect.x1;
      const rx1 = run.rect.x1 + (overlapStart / runLen) * runWidth;
      const rx2 = run.rect.x1 + (overlapEnd / runLen) * runWidth;
      rects.push({
        x1: rx1,
        y1: run.rect.y1,
        x2: Math.max(rx1 + 2, rx2),
        y2: run.rect.y2,
      });
    }

    if (rects.length > 0) {
      // PDF y is bottom-up, so convert top edge to 0..1 top-down fraction.
      const topPdfY = Math.max(...rects.map((r) => r.y2));
      const yFraction = Math.max(0, Math.min(1, 1 - topPdfY / h));
      matches.push({
        id: `${index.pageIndex}:${matchOrdinal++}`,
        pageIndex: index.pageIndex,
        rects,
        yFraction,
      });
    }
    pos = idx + needle.length;
  }

  return matches;
}
