// utils/pdfReadAloud.ts
//
// Extracts clean, naturally paced spoken chunks from pdf.js pages or a PDF text selection,
// preserving each chunk's 0-based `pageIndex` and vertical `yFraction` (0..1 top-to-bottom on
// the page) so Read Aloud can smoothly scroll tall pages and visually flip to the next page
// whenever speech advances past the visible page(s).
import type { PDFDocumentProxy } from "pdfjs-dist";
import { cleanSelectedPdfText } from "../handlers/pdfAnnotationHandlers";

export const PDF_TARGET_CHUNK_CHARS = 380;
export const PDF_MAX_CHUNK_CHARS = 780;

export interface PdfReadAloudChunk {
  text: string;
  pageIndex: number; // 0-based
  // Normalized vertical position (0 = top of page, 1 = bottom of page) where this chunk starts.
  yFraction: number;
}

interface PositionedLine {
  text: string;
  yFraction: number;
}

/** Splits plain text into sentence-aligned chunks tagged with `pageIndex` and `yFraction`. */
export function chunkPdfText(
  rawText: string,
  pageIndex: number,
  yFraction = 0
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
      chunks.push({ text: trimmed, pageIndex, yFraction });
    }
    buf = "";
  };

  for (const para of paragraphs) {
    if (para.length > PDF_MAX_CHUNK_CHARS) {
      flush();
      const sentences = para.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|\s*$)/g) ?? [para];
      let sentBuf = "";
      for (const s of sentences) {
        const piece = s.trim();
        if (!piece) continue;
        if (sentBuf && sentBuf.length + 1 + piece.length > PDF_TARGET_CHUNK_CHARS) {
          chunks.push({ text: sentBuf.trim(), pageIndex, yFraction });
          sentBuf = piece;
        } else {
          sentBuf = sentBuf ? `${sentBuf} ${piece}` : piece;
        }
      }
      if (sentBuf.trim()) {
        chunks.push({ text: sentBuf.trim(), pageIndex, yFraction });
      }
      continue;
    }

    if (buf && buf.length + 2 + para.length > PDF_TARGET_CHUNK_CHARS) {
      flush();
    }
    buf = buf ? `${buf}\n\n${para}` : para;
  }
  flush();
  return chunks;
}

/** Packs positioned lines from a PDF page into chunks preserving accurate vertical yFraction. */
export function packPositionedLinesIntoChunks(
  lines: PositionedLine[],
  pageIndex: number
): PdfReadAloudChunk[] {
  if (lines.length === 0) return [];
  const chunks: PdfReadAloudChunk[] = [];
  let curText = "";
  let curY = lines[0].yFraction;

  const flush = () => {
    const cleaned = cleanSelectedPdfText(curText).trim();
    if (!cleaned) {
      curText = "";
      return;
    }
    if (cleaned.length > PDF_MAX_CHUNK_CHARS) {
      chunks.push(...chunkPdfText(cleaned, pageIndex, curY));
    } else {
      chunks.push({ text: cleaned, pageIndex, yFraction: curY });
    }
    curText = "";
  };

  for (const line of lines) {
    const text = line.text.trim();
    if (!text) continue;
    if (!curText) {
      curText = text;
      curY = line.yFraction;
      continue;
    }
    // Rejoin hyphenated line wraps cleanly ("inter-\naction" -> "interaction").
    const joined = curText.endsWith("-") && !curText.endsWith(" -")
      ? `${curText.slice(0, -1)}${text}`
      : `${curText} ${text}`;

    // Prefer splitting at sentence boundaries once past target length.
    const endsSentence = /[.!?…]["'”’)\]]*$/.test(curText);
    if (
      (curText.length >= PDF_TARGET_CHUNK_CHARS && endsSentence) ||
      joined.length > PDF_MAX_CHUNK_CHARS
    ) {
      flush();
      curText = text;
      curY = line.yFraction;
    } else {
      curText = joined;
    }
  }
  flush();
  return chunks;
}

/**
 * Extracts positioned reading lines from a single pdf.js page (`pageIndex` is 0-based) and
 * returns sentence-aligned chunks tagged with `pageIndex` and `yFraction`.
 */
export async function extractPdfPageChunks(
  pdfDoc: PDFDocumentProxy,
  pageIndex: number
): Promise<PdfReadAloudChunk[]> {
  if (pageIndex < 0 || pageIndex >= pdfDoc.numPages) return [];
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const pageHeight = Math.max(1, viewport.height);

  type RawItem = { str: string; x: number; y: number; height: number; hasEOL: boolean };
  const raw: RawItem[] = [];
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const str = item.str;
    if (!str && !item.hasEOL) continue;
    // Transform PDF coords [x, y] to top-down viewport coords.
    const tx = item.transform;
    const pdfX = tx?.[4] ?? 0;
    const pdfY = tx?.[5] ?? 0;
    const [vx, vy] = viewport.convertToViewportPoint(pdfX, pdfY);
    const height = Math.max(6, Math.abs(item.height || tx?.[3] || 12));
    raw.push({ str, x: vx, y: vy, height, hasEOL: Boolean(item.hasEOL) });
  }
  if (raw.length === 0) return [];

  // Group items that sit on the same visual line (within half a line-height vertically).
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
    positioned.push({ text, yFraction });
  }

  return packPositionedLinesIntoChunks(positioned, pageIndex);
}
