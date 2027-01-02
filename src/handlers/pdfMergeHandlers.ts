// src/handlers/pdfMergeHandlers.ts
//
// Lossless vector PDF merger powered by `pdf-lib`:
// - Preserves original vector text, fonts, links, and diagrams (no bitmap rasterization).
// - Supports per-document page ranges ("all", "1-3, 5, 8-", reverse ranges "5-1"),
//   per-document clockwise rotation (0 / 90 / 180 / 270 deg), smart output naming,
//   and live progress reporting.

import { degrees, PDFDocument, type PDFEmbeddedPage, type PDFPage } from "pdf-lib";

export type PdfPageRotation = 0 | 90 | 180 | 270;

export type PdfMergeLayoutMode =
  | "separate"
  | "uniform-portrait"
  | "stitch-vertical"
  | "stitch-horizontal";

const A4_PORTRAIT_W = 595.28;
const A4_PORTRAIT_H = 841.89;
const UNIFORM_MARGIN_PT = 24;
const STITCH_GAP_PT = 16;
const STITCH_MARGIN_PT = 20;
// PDF 1.7 / Acrobat maximum practical page dimension (~200 in = 14,400 pt).
const MAX_PDF_SHEET_DIM_PT = 13800;

export interface PdfMergeSourceInput {
  /** Display name (used in progress messages and metadata). */
  name: string;
  /** Raw PDF bytes or async loader (lazy-loaded one document at a time to keep RAM low). */
  loadBytes: () => Promise<Uint8Array>;
  /** Optional 1-based page range string, e.g. "all", "", "1-3, 5, 8-". */
  pageRange?: string;
  /** Optional clockwise rotation applied to copied pages from this document. */
  rotation?: PdfPageRotation;
}

export interface PdfMergeProgress {
  completedDocs: number;
  totalDocs: number;
  currentDocName: string;
  totalPagesAdded: number;
}

export interface PdfMergeResult {
  bytes: Uint8Array;
  totalPages: number;
  mergedDocCount: number;
}

export interface PageRangeParseResult {
  /** 0-based page indices in exact output order. */
  indices: number[];
  /** Human-readable validation error, or null when valid. */
  error: string | null;
}

/**
 * Parses a human-friendly 1-based page range string (e.g. "", "all", "1-3, 5, 8-", "-4", "5-2")
 * into 0-based page indices against `totalPages`.
 */
export function parsePageRange(
  spec: string | undefined | null,
  totalPages: number
): PageRangeParseResult {
  if (!Number.isFinite(totalPages) || totalPages <= 0) {
    return { indices: [], error: "PDF has no pages." };
  }
  const trimmed = (spec ?? "").trim();
  if (!trimmed || /^all$/i.test(trimmed)) {
    return {
      indices: Array.from({ length: totalPages }, (_, i) => i),
      error: null,
    };
  }

  const parts = trimmed
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return {
      indices: Array.from({ length: totalPages }, (_, i) => i),
      error: null,
    };
  }

  const out: number[] = [];
  for (const part of parts) {
    const rangeMatch = /^(\d*)\s*[-–]\s*(\d*)$/.exec(part);
    if (rangeMatch) {
      const startStr = rangeMatch[1];
      const endStr = rangeMatch[2];
      if (!startStr && !endStr) {
        return { indices: [], error: `Invalid range "${part}".` };
      }
      const start = startStr ? parseInt(startStr, 10) : 1;
      const end = endStr ? parseInt(endStr, 10) : totalPages;
      if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
        return {
          indices: [],
          error: `Range "${part}" is outside 1–${totalPages}.`,
        };
      }
      const step = start <= end ? 1 : -1;
      for (let p = start; step > 0 ? p <= end : p >= end; p += step) {
        out.push(p - 1);
      }
      continue;
    }

    if (/^\d+$/.test(part)) {
      const pageNum = parseInt(part, 10);
      if (pageNum < 1 || pageNum > totalPages) {
        return {
          indices: [],
          error: `Page ${pageNum} is outside 1–${totalPages}.`,
        };
      }
      out.push(pageNum - 1);
      continue;
    }

    return {
      indices: [],
      error: `Invalid page token "${part}". Use e.g. 1-3, 5, 8-.`,
    };
  }

  if (out.length === 0) {
    return { indices: [], error: "No pages selected." };
  }
  return { indices: out, error: null };
}

/**
 * Generates a clean, descriptive default filename for a merged PDF list.
 */
export function suggestMergedPdfName(fileNames: readonly string[]): string {
  const stems = fileNames
    .map((n) => n.replace(/\.pdf$/i, "").trim())
    .filter(Boolean);
  if (stems.length === 0) return "Merged PDF.pdf";
  const clip = (s: string, max: number) =>
    s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
  if (stems.length === 1) return `${clip(stems[0], 48)} (merged).pdf`;
  if (stems.length === 2) {
    return `${clip(stems[0], 26)} + ${clip(stems[1], 26)} (merged).pdf`;
  }
  return `${clip(stems[0], 26)} + ${stems.length - 1} more (merged).pdf`;
}

/**
 * Reorders an array immutably by moving the element at `fromIndex` to `toIndex`.
 */
export function reorderMergeItems<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number
): T[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length ||
    fromIndex === toIndex
  ) {
    return [...items];
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

function normalizeRotation(angle: number): PdfPageRotation {
  const norm = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  return (norm === 90 || norm === 180 || norm === 270 ? norm : 0) as PdfPageRotation;
}

function drawEmbeddedRotated(
  targetPage: PDFPage,
  embedded: PDFEmbeddedPage,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  clockwiseRot: PdfPageRotation
): void {
  const ew = embedded.width;
  const eh = embedded.height;
  if (ew <= 0 || eh <= 0 || bw <= 0 || bh <= 0) return;

  const swapped = clockwiseRot === 90 || clockwiseRot === 270;
  const scale = swapped
    ? Math.min(bw / eh, bh / ew)
    : Math.min(bw / ew, bh / eh);
  const drawW = ew * scale;
  const drawH = eh * scale;
  const boxW = swapped ? drawH : drawW;
  const boxH = swapped ? drawW : drawH;
  const ox = bx + (bw - boxW) / 2;
  const oy = by + (bh - boxH) / 2;

  if (clockwiseRot === 0) {
    targetPage.drawPage(embedded, { x: ox, y: oy, width: drawW, height: drawH });
  } else if (clockwiseRot === 90) {
    targetPage.drawPage(embedded, {
      x: ox,
      y: oy + boxH,
      width: drawW,
      height: drawH,
      rotate: degrees(-90),
    });
  } else if (clockwiseRot === 180) {
    targetPage.drawPage(embedded, {
      x: ox + boxW,
      y: oy + boxH,
      width: drawW,
      height: drawH,
      rotate: degrees(180),
    });
  } else {
    targetPage.drawPage(embedded, {
      x: ox + boxW,
      y: oy,
      width: drawW,
      height: drawH,
      rotate: degrees(90),
    });
  }
}

/**
 * Merges multiple PDF sources losslessly via `pdf-lib`, keeping original vector text, fonts,
 * and graphics while supporting:
 * - `"separate"`: Standard multi-page PDF at each page's original dimensions.
 * - `"uniform-portrait"`: Fits & centers every page onto uniform A4 portrait pages.
 * - `"stitch-vertical"`: Stacks pages top-to-bottom onto a continuous vertical sheet (auto-splits
 *   safely if exceeding PDF's 14,400 pt page limit).
 * - `"stitch-horizontal"`: Places pages side-by-side onto a continuous horizontal sheet.
 */
export async function mergePdfSources(
  sources: readonly PdfMergeSourceInput[],
  options?: {
    title?: string;
    layout?: PdfMergeLayoutMode;
    onProgress?: (progress: PdfMergeProgress) => void;
  }
): Promise<PdfMergeResult> {
  if (sources.length === 0) {
    throw new Error("Add at least one PDF to merge.");
  }

  const layout: PdfMergeLayoutMode = options?.layout ?? "separate";
  const outDoc = await PDFDocument.create();
  if (options?.title?.trim()) {
    outDoc.setTitle(options.title.trim().replace(/\.pdf$/i, ""));
  }
  outDoc.setCreator("Briefcast");
  outDoc.setProducer("Briefcast PDF Merger");

  if (layout === "separate") {
    let totalPagesAdded = 0;

    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      options?.onProgress?.({
        completedDocs: i,
        totalDocs: sources.length,
        currentDocName: src.name,
        totalPagesAdded,
      });

      const rawBytes = await src.loadBytes();
      let srcDoc: PDFDocument;
      try {
        srcDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
      } catch (err) {
        throw new Error(
          `Could not read "${src.name}". It may be password-protected or corrupted (${
            err instanceof Error ? err.message : String(err)
          }).`
        );
      }

      const pageCount = srcDoc.getPageCount();
      const parsed = parsePageRange(src.pageRange, pageCount);
      if (parsed.error) {
        throw new Error(`${src.name}: ${parsed.error}`);
      }

      const copiedPages = await outDoc.copyPages(srcDoc, parsed.indices);
      const extraRot = src.rotation ?? 0;

      for (const page of copiedPages) {
        if (extraRot !== 0) {
          const cur = page.getRotation().angle;
          page.setRotation(degrees((cur + extraRot) % 360));
        }
        outDoc.addPage(page);
        totalPagesAdded++;
      }
    }

    options?.onProgress?.({
      completedDocs: sources.length,
      totalDocs: sources.length,
      currentDocName: "Finalizing PDF…",
      totalPagesAdded,
    });

    const bytes = await outDoc.save({ useObjectStreams: true });
    return {
      bytes,
      totalPages: totalPagesAdded,
      mergedDocCount: sources.length,
    };
  }

  // Vector embed path for `uniform-portrait`, `stitch-vertical`, and `stitch-horizontal`.
  interface EmbeddedEntry {
    embedded: PDFEmbeddedPage | null;
    rot: PdfPageRotation;
    effW: number;
    effH: number;
  }

  const entries: EmbeddedEntry[] = [];
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    options?.onProgress?.({
      completedDocs: i,
      totalDocs: sources.length,
      currentDocName: src.name,
      totalPagesAdded: entries.length,
    });

    const rawBytes = await src.loadBytes();
    let srcDoc: PDFDocument;
    try {
      srcDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
    } catch (err) {
      throw new Error(
        `Could not read "${src.name}". It may be password-protected or corrupted (${
          err instanceof Error ? err.message : String(err)
        }).`
      );
    }

    const pageCount = srcDoc.getPageCount();
    const parsed = parsePageRange(src.pageRange, pageCount);
    if (parsed.error) {
      throw new Error(`${src.name}: ${parsed.error}`);
    }

    const srcPages = parsed.indices.map((idx) => srcDoc.getPage(idx));
    const extraRot = src.rotation ?? 0;

    for (let j = 0; j < srcPages.length; j++) {
      const srcPage = srcPages[j];
      const baseRot = srcPage.getRotation().angle;
      const rot = normalizeRotation(baseRot + extraRot);
      const swapped = rot === 90 || rot === 270;
      let embedded: PDFEmbeddedPage | null = null;
      let rawW: number;
      let rawH: number;
      if (srcPage.node.Contents()) {
        embedded = await outDoc.embedPage(srcPage);
        rawW = embedded.width;
        rawH = embedded.height;
      } else {
        // Blank pages with no `/Contents` stream throw `MissingPageContentsEmbeddingError` during
        // `outDoc.save()` in pdf-lib; preserve their exact dimensions as blank slots instead.
        const sz = srcPage.getSize();
        rawW = sz.width;
        rawH = sz.height;
      }
      const effW = Math.max(1, swapped ? rawH : rawW);
      const effH = Math.max(1, swapped ? rawW : rawH);
      entries.push({ embedded, rot, effW, effH });
    }
  }

  if (layout === "uniform-portrait") {
    const innerW = A4_PORTRAIT_W - UNIFORM_MARGIN_PT * 2;
    const innerH = A4_PORTRAIT_H - UNIFORM_MARGIN_PT * 2;
    for (const entry of entries) {
      const page = outDoc.addPage([A4_PORTRAIT_W, A4_PORTRAIT_H]);
      if (entry.embedded) {
        drawEmbeddedRotated(
          page,
          entry.embedded,
          UNIFORM_MARGIN_PT,
          UNIFORM_MARGIN_PT,
          innerW,
          innerH,
          entry.rot
        );
      }
    }
  } else if (layout === "stitch-vertical") {
    // Match every page cleanly to a consistent content width (capped sensibly to A4..900pt).
    const targetContentW = Math.max(
      A4_PORTRAIT_W,
      Math.min(900, Math.max(...entries.map((e) => e.effW)))
    );
    const sheetW = targetContentW + STITCH_MARGIN_PT * 2;

    // Partition into vertical sheets that never exceed MAX_PDF_SHEET_DIM_PT.
    const groups: Array<{ items: Array<{ entry: EmbeddedEntry; drawH: number }>; totalH: number }> = [];
    let currentItems: Array<{ entry: EmbeddedEntry; drawH: number }> = [];
    let currentH = STITCH_MARGIN_PT * 2;

    for (const entry of entries) {
      const drawH = (entry.effH / entry.effW) * targetContentW;
      const gap = currentItems.length > 0 ? STITCH_GAP_PT : 0;
      if (currentItems.length > 0 && currentH + gap + drawH > MAX_PDF_SHEET_DIM_PT) {
        groups.push({ items: currentItems, totalH: currentH });
        currentItems = [{ entry, drawH }];
        currentH = STITCH_MARGIN_PT * 2 + drawH;
      } else {
        currentItems.push({ entry, drawH });
        currentH += gap + drawH;
      }
    }
    if (currentItems.length > 0) {
      groups.push({ items: currentItems, totalH: currentH });
    }

    for (const group of groups) {
      const page = outDoc.addPage([sheetW, group.totalH]);
      let cursorTop = group.totalH - STITCH_MARGIN_PT;
      for (const { entry, drawH } of group.items) {
        const y = cursorTop - drawH;
        if (entry.embedded) {
          drawEmbeddedRotated(
            page,
            entry.embedded,
            STITCH_MARGIN_PT,
            y,
            targetContentW,
            drawH,
            entry.rot
          );
        }
        cursorTop = y - STITCH_GAP_PT;
      }
    }
  } else {
    // stitch-horizontal: place pages left-to-right matched to a uniform content height.
    const targetContentH = Math.max(
      A4_PORTRAIT_H * 0.75,
      Math.min(1000, Math.max(...entries.map((e) => e.effH)))
    );
    const sheetH = targetContentH + STITCH_MARGIN_PT * 2;

    const groups: Array<{ items: Array<{ entry: EmbeddedEntry; drawW: number }>; totalW: number }> = [];
    let currentItems: Array<{ entry: EmbeddedEntry; drawW: number }> = [];
    let currentW = STITCH_MARGIN_PT * 2;

    for (const entry of entries) {
      const drawW = (entry.effW / entry.effH) * targetContentH;
      const gap = currentItems.length > 0 ? STITCH_GAP_PT : 0;
      if (currentItems.length > 0 && currentW + gap + drawW > MAX_PDF_SHEET_DIM_PT) {
        groups.push({ items: currentItems, totalW: currentW });
        currentItems = [{ entry, drawW }];
        currentW = STITCH_MARGIN_PT * 2 + drawW;
      } else {
        currentItems.push({ entry, drawW });
        currentW += gap + drawW;
      }
    }
    if (currentItems.length > 0) {
      groups.push({ items: currentItems, totalW: currentW });
    }

    for (const group of groups) {
      const page = outDoc.addPage([group.totalW, sheetH]);
      let cursorX = STITCH_MARGIN_PT;
      for (const { entry, drawW } of group.items) {
        if (entry.embedded) {
          drawEmbeddedRotated(
            page,
            entry.embedded,
            cursorX,
            STITCH_MARGIN_PT,
            drawW,
            targetContentH,
            entry.rot
          );
        }
        cursorX += drawW + STITCH_GAP_PT;
      }
    }
  }

  options?.onProgress?.({
    completedDocs: sources.length,
    totalDocs: sources.length,
    currentDocName: "Finalizing PDF…",
    totalPagesAdded: outDoc.getPageCount(),
  });

  const bytes = await outDoc.save({ useObjectStreams: true });
  return {
    bytes,
    totalPages: outDoc.getPageCount(),
    mergedDocCount: sources.length,
  };
}
