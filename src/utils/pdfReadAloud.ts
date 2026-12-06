// utils/pdfReadAloud.ts
//
// Extracts clean, naturally paced spoken chunks from pdf.js pages or a PDF text selection,
// preserving each chunk's 0-based `pageIndex`, vertical `yFraction` (0..1 top-to-bottom), and
// exact PDF page-space line boxes (`pdfRects`) so Read Aloud can highlight the active spoken
// passage directly on the PDF page, smoothly scroll tall pages, and visually flip to the next
// page whenever speech advances past the visible page(s).
import type { PDFDocumentProxy } from "pdfjs-dist";
import { cleanSelectedPdfText } from "../handlers/pdfAnnotationHandlers";
import type { PdfRect } from "./pdfAnnotationTypes";

export const PDF_FIRST_CHUNK_CHARS = 180;
export const PDF_TARGET_CHUNK_CHARS = 380;
export const PDF_MAX_CHUNK_CHARS = 780;

export interface PdfReadAloudChunk {
  text: string;
  pageIndex: number; // 0-based
  // Normalized vertical position (0 = top of page, 1 = bottom of page) where this chunk starts.
  yFraction: number;
  // Exact PDF page-space line rects for live visual highlighting while this chunk is spoken.
  pdfRects?: PdfRect[];
}

export interface PositionedLine {
  text: string;
  yFraction: number;
  rect?: PdfRect;
}

/** Splits plain text into sentence-aligned chunks tagged with `pageIndex`, `yFraction`, and optional `pdfRects`. */
export function chunkPdfText(
  rawText: string,
  pageIndex: number,
  yFraction = 0,
  pdfRects?: PdfRect[]
): PdfReadAloudChunk[] {
  const cleaned = cleanSelectedPdfText(rawText).replace(/\r\n?/g, "\n").trim();
  if (!cleaned) return [];

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const chunks: PdfReadAloudChunk[] = [];
  let buf = "";

  const flush = () => {
    const trimmed = buf.trim();
    if (trimmed) {
      chunks.push({ text: trimmed, pageIndex, yFraction, pdfRects });
    }
    buf = "";
  };

  for (const para of paragraphs) {
    const firstLimit = chunks.length === 0 ? PDF_FIRST_CHUNK_CHARS : PDF_TARGET_CHUNK_CHARS;
    if (para.length > PDF_MAX_CHUNK_CHARS || (chunks.length === 0 && !buf && para.length > PDF_FIRST_CHUNK_CHARS * 1.5)) {
      flush();
      const sentences = para.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|\s*$)/g) ?? [para];
      let sentBuf = "";
      for (const s of sentences) {
        const piece = s.trim();
        if (!piece) continue;
        const limit = chunks.length === 0 ? PDF_FIRST_CHUNK_CHARS : PDF_TARGET_CHUNK_CHARS;
        if (sentBuf && sentBuf.length + 1 + piece.length > limit) {
          chunks.push({ text: sentBuf.trim(), pageIndex, yFraction, pdfRects });
          sentBuf = piece;
        } else {
          sentBuf = sentBuf ? `${sentBuf} ${piece}` : piece;
        }
      }
      if (sentBuf.trim()) {
        chunks.push({ text: sentBuf.trim(), pageIndex, yFraction, pdfRects });
      }
      continue;
    }

    if (buf && buf.length + 2 + para.length > firstLimit) {
      flush();
    }
    buf = buf ? `${buf}\n\n${para}` : para;
  }
  flush();
  return chunks;
}

/** Packs positioned lines from a PDF page into chunks preserving accurate vertical yFraction & pdfRects. */
export function packPositionedLinesIntoChunks(
  lines: PositionedLine[],
  pageIndex: number,
  fastFirst = false
): PdfReadAloudChunk[] {
  if (lines.length === 0) return [];
  const chunks: PdfReadAloudChunk[] = [];
  let curText = "";
  let curY = lines[0].yFraction;
  let curRects: PdfRect[] = [];

  const flush = () => {
    const cleaned = cleanSelectedPdfText(curText).trim();
    if (!cleaned) {
      curText = "";
      curRects = [];
      return;
    }
    const rectsCopy = curRects.length > 0 ? [...curRects] : undefined;
    if (cleaned.length > PDF_MAX_CHUNK_CHARS) {
      chunks.push(...chunkPdfText(cleaned, pageIndex, curY, rectsCopy));
    } else {
      chunks.push({ text: cleaned, pageIndex, yFraction: curY, pdfRects: rectsCopy });
    }
    curText = "";
    curRects = [];
  };

  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;
    if (!curText) {
      curText = text;
      curY = line.yFraction;
      curRects = line.rect ? [line.rect] : [];
      continue;
    }
    // Rejoin hyphenated line wraps cleanly ("inter-\naction" -> "interaction").
    const joined =
      curText.endsWith("-") && !curText.endsWith(" -")
        ? `${curText.slice(0, -1)}${text}`
        : `${curText} ${text}`;

    const targetChars = fastFirst && chunks.length === 0 ? PDF_FIRST_CHUNK_CHARS : PDF_TARGET_CHUNK_CHARS;
    const endsSentence = /[.!?…]["'”’)\]]*$/.test(curText);
    if ((curText.length >= targetChars && endsSentence) || joined.length > PDF_MAX_CHUNK_CHARS) {
      flush();
      curText = text;
      curY = line.yFraction;
      curRects = line.rect ? [line.rect] : [];
    } else {
      curText = joined;
      if (line.rect) curRects.push(line.rect);
    }
  }
  flush();
  return chunks;
}

/**
 * Extracts positioned reading lines from a single pdf.js page (`pageIndex` is 0-based) and
 * returns sentence-aligned chunks tagged with `pageIndex`, `yFraction`, and PDF line `pdfRects`.
 */
export async function extractPdfPageChunks(
  pdfDoc: PDFDocumentProxy,
  pageIndex: number,
  fastFirst = false
): Promise<PdfReadAloudChunk[]> {
  if (pageIndex < 0 || pageIndex >= pdfDoc.numPages) return [];
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const pageHeight = Math.max(1, viewport.height);

  type RawItem = {
    str: string;
    x: number;
    y: number;
    height: number;
    pdfX1: number;
    pdfY1: number;
    pdfX2: number;
    pdfY2: number;
    hasEOL: boolean;
  };
  const raw: RawItem[] = [];
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const str = item.str;
    if (!str && !item.hasEOL) continue;
    const tx = item.transform;
    const pdfX = tx?.[4] ?? 0;
    const pdfY = tx?.[5] ?? 0;
    const [vx, vy] = viewport.convertToViewportPoint(pdfX, pdfY);
    const height = Math.max(6, Math.abs(item.height || tx?.[3] || tx?.[0] || 12));
    const width = Math.max(2, Math.abs(item.width || str.length * height * 0.45));
    raw.push({
      str,
      x: vx,
      y: vy,
      height,
      pdfX1: pdfX,
      pdfY1: pdfY - height * 0.2,
      pdfX2: pdfX + width,
      pdfY2: pdfY + height * 0.95,
      hasEOL: Boolean(item.hasEOL),
    });
  }
  if (raw.length === 0) return [];

  // Group items that sit on the same visual line (within ~55% of line height vertically).
  const lines: { y: number; height: number; items: RawItem[] }[] = [];
  for (const item of raw) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(item.y - last.y) <= Math.max(last.height, item.height) * 0.55) {
      last.items.push(item);
    } else {
      lines.push({ y: item.y, height: item.height, items: [item] });
    }
  }

  const positioned: PositionedLine[] = [];
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    const text = line.items
      .map((i) => i.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;
    const yFraction = Math.max(0, Math.min(1, line.y / pageHeight));
    const rect: PdfRect = {
      x1: Math.min(...line.items.map((i) => i.pdfX1)),
      y1: Math.min(...line.items.map((i) => i.pdfY1)),
      x2: Math.max(...line.items.map((i) => i.pdfX2)),
      y2: Math.max(...line.items.map((i) => i.pdfY2)),
    };
    positioned.push({ text, yFraction, rect });
  }

  return packPositionedLinesIntoChunks(positioned, pageIndex, fastFirst);
}
