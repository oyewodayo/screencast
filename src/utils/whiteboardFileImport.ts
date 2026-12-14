// utils/whiteboardFileImport.ts
//
// Opening a PowerPoint file (.pptx or .ppt) directly in Briefcast Whiteboard — from "Open a file",
// clicking one in the sidebar/library, or Phone Transfer — mirroring docFileImport.ts's flow for
// .docx files.
//
// Opening the same unchanged presentation reopens the Whiteboard previously created from it
// (fingerprinted per path in localStorage) rather than creating duplicate whiteboards. If the
// source file changed on disk, it imports fresh.
//
// Legacy binary `.ppt` files are converted to full-fidelity `.pptx` via PowerPoint COM (Windows)
// or LibreOffice (`convert_ppt_to_pptx`) when available, with a pure-JS OLE2 slide-text extractor
// fallback so `.ppt` files still open even on machines without Office or LibreOffice installed.
import { invoke } from "@tauri-apps/api/core";
import { fingerprintBytes } from "./docFileImport";
import {
  importPptxSlides,
  layoutImportedSlides,
  type ImportedSlide,
  type ImportedSlideDeck,
  type SlideImageSaver,
} from "../handlers/whiteboardSlidesImport";
import {
  createDefaultWhiteboardNode,
  createEmptyWhiteboardDocument,
  type WhiteboardNode,
  type WhiteboardSummary,
} from "./whiteboardTypes";
import {
  measureImage,
  parseImageDimensionsFromBytes,
  saveWhiteboardImageBytes,
  whiteboardAssetUrl,
} from "./whiteboardImageCache";

export const OPENABLE_PRESENTATION_EXTENSIONS = ["pptx", "ppt"];

export function isOpenablePresentation(fileName: string): boolean {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  return OPENABLE_PRESENTATION_EXTENSIONS.includes(ext);
}

const OPENED_KEY = "briefcast.openedPresentationFiles.v3";

interface OpenedPresentationRecord {
  whiteboardId: string;
  fingerprint: string;
}

function readOpened(): Record<string, OpenedPresentationRecord> {
  try {
    const parsed = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rememberOpened(path: string, record: OpenedPresentationRecord) {
  try {
    localStorage.setItem(OPENED_KEY, JSON.stringify({ ...readOpened(), [path.toLowerCase()]: record }));
  } catch {
    // Storage unavailable - file will simply import cleanly next time.
  }
}

export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function makeFallbackSlideNode(
  shapeType: WhiteboardNode["shapeType"],
  x: number,
  y: number,
  width: number,
  height: number,
  extra: {
    text?: string;
    fillColor?: string | null;
    strokeColor?: string;
    strokeWidth?: number;
    cornerRadius?: number;
    fontSize?: number;
    fontWeight?: "normal" | "bold";
    fontColor?: string;
  } = {}
): WhiteboardNode {
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), shapeType, x, y);
  return {
    ...base,
    width,
    height,
    text: extra.text ?? "",
    fillColor: extra.fillColor !== undefined ? extra.fillColor : shapeType === "text" ? null : "#ffffff",
    strokeColor: extra.strokeColor ?? (shapeType === "text" ? "transparent" : "#cbd5e1"),
    strokeWidth: extra.strokeWidth ?? (shapeType === "text" ? 0 : 1.5),
    cornerRadius: extra.cornerRadius ?? base.cornerRadius,
    fontSize: extra.fontSize ?? 18,
    fontWeight: extra.fontWeight ?? base.fontWeight,
    fontColor: extra.fontColor ?? "#1e293b",
    textAlign: "left",
  };
}

// Pure-JS fallback extractor for legacy PowerPoint 97-2003 binary (.ppt / OLE2) files when neither
// Microsoft PowerPoint nor LibreOffice is installed to perform full .ppt -> .pptx conversion.
// Scans PowerPoint binary record headers (8-byte RecordHeader: verInst u16, recType u16, recLen u32)
// for TextCharsAtom (0x0FA0 UTF-16LE), TextBytesAtom (0x0FA8 Latin-1), and SlidePersistAtom (0x03F3)
// slide boundaries.
export function extractLegacyPptSlides(bytes: Uint8Array): ImportedSlideDeck {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.byteLength;

  const slideGroups: string[][] = [];
  let current: string[] = [];

  const pushText = (raw: string) => {
    const cleaned = raw
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFD]/g, "")
      .trim();
    if (cleaned.length > 0 && !current.includes(cleaned)) {
      current.push(cleaned);
    }
  };

  let i = 0;
  while (i + 8 <= len) {
    const verInst = view.getUint16(i, true);
    const recVer = verInst & 0x0f;
    const recType = view.getUint16(i + 2, true);
    const recLen = view.getUint32(i + 4, true);

    if (recType === 0x03f3 && recVer === 0x00 && recLen === 20 && i + 8 + recLen <= len) {
      // SlidePersistAtom marks a slide entry in SlideListWithText
      if (current.length > 0) {
        slideGroups.push(current);
        current = [];
      }
      i += 8 + recLen;
      continue;
    }

    if (recType === 0x0fa0 && recVer === 0x00 && recLen >= 2 && recLen <= 65536 && recLen % 2 === 0 && i + 8 + recLen <= len) {
      // TextCharsAtom: UTF-16LE text
      let text = "";
      for (let p = i + 8; p < i + 8 + recLen; p += 2) {
        text += String.fromCharCode(view.getUint16(p, true));
      }
      pushText(text);
      i += 8 + recLen;
      continue;
    }

    if (recType === 0x0fa8 && recVer === 0x00 && recLen >= 1 && recLen <= 65536 && i + 8 + recLen <= len) {
      // TextBytesAtom: 1-byte-per-char Latin-1 text
      let text = "";
      for (let p = i + 8; p < i + 8 + recLen; p++) {
        text += String.fromCharCode(bytes[p]);
      }
      pushText(text);
      i += 8 + recLen;
      continue;
    }

    i++;
  }
  if (current.length > 0) slideGroups.push(current);

  if (slideGroups.length === 0) {
    throw new Error(
      "Couldn't read this legacy .ppt file. Install PowerPoint or LibreOffice, or save it as .pptx and open it again."
    );
  }

  const slideW = 960;
  const slideH = 540;
  const slides: ImportedSlide[] = slideGroups.map((texts, idx) => {
    const title = texts[0] ?? `Slide ${idx + 1}`;
    const body = texts.slice(1).join("\n\n");
    const frameNode = makeFallbackSlideNode("artboard", 0, 0, slideW, slideH, {
      fillColor: "#ffffff",
      strokeColor: "#cbd5e1",
      strokeWidth: 1.5,
      cornerRadius: 6,
      text: title.split("\n")[0].slice(0, 60) || `Slide ${idx + 1}`,
    });
    const nodes: WhiteboardNode[] = [frameNode];
    nodes.push(
      makeFallbackSlideNode("text", 48, 44, slideW - 96, 84, {
        text: title,
        fontSize: 28,
        fontWeight: "bold",
        fontColor: "#0f172a",
      })
    );
    if (body) {
      nodes.push(
        makeFallbackSlideNode("text", 48, 144, slideW - 96, slideH - 188, {
          text: body,
          fontSize: 18,
          fontColor: "#334155",
        })
      );
    }
    return {
      name: frameNode.text,
      width: slideW,
      height: slideH,
      nodes,
      edges: [],
    };
  });

  return { slides };
}

// Converts raw bytes (or path) of a `.pptx` or `.ppt` into an ImportedSlideDeck.
export async function importPowerPointFile(
  filePath: string,
  fileName: string,
  rawBytes: Uint8Array,
  options: {
    saveImage?: SlideImageSaver;
    includeSpeakerNotes?: boolean;
    onProgress?: (current: number, total: number, label?: string) => void;
  } = {}
): Promise<ImportedSlideDeck> {
  const isLegacyPpt = fileName.toLowerCase().endsWith(".ppt") && !isZipBytes(rawBytes);

  let pptxBytes: Uint8Array = rawBytes;
  if (isLegacyPpt) {
    options.onProgress?.(0, 1, "Converting legacy .ppt presentation…");
    try {
      const converted = await invoke<ArrayBuffer>("convert_ppt_to_pptx", { path: filePath });
      pptxBytes = new Uint8Array(converted);
    } catch (err) {
      console.warn("Native .ppt -> .pptx conversion unavailable, falling back to binary text extraction:", err);
      return extractLegacyPptSlides(rawBytes);
    }
  }

  return importPptxSlides(pptxBytes, {
    saveImage: options.saveImage,
    includeSpeakerNotes: options.includeSpeakerNotes ?? true,
    onProgress: options.onProgress,
  });
}

// Opens a PowerPoint (.pptx or .ppt) file directly into Briefcast Whiteboard.
export async function openPresentationFile(
  filePath: string,
  fileName: string,
  options: { onProgress?: (label: string) => void } = {}
): Promise<{ whiteboardId: string; slideCount: number; reused: boolean }> {
  options.onProgress?.(`Reading ${fileName}…`);
  const rawBuffer = await invoke<ArrayBuffer>("read_file_bytes", { path: filePath });
  const rawBytes = new Uint8Array(rawBuffer);
  const fingerprint = fingerprintBytes(rawBytes);

  const existingRecord = readOpened()[filePath.toLowerCase()];
  if (existingRecord && existingRecord.fingerprint === fingerprint) {
    try {
      const list = await invoke<WhiteboardSummary[]>("list_whiteboards");
      if (list.some((w) => w.id === existingRecord.whiteboardId)) {
        return { whiteboardId: existingRecord.whiteboardId, slideCount: 0, reused: true };
      }
    } catch {
      // Proceed to fresh import if listing fails.
    }
  }

  const whiteboardId = crypto.randomUUID();
  const title = fileName.replace(/\.pptx?$/i, "") || "Presentation";
  const doc = createEmptyWhiteboardDocument(whiteboardId, title);

  // Create the whiteboard folder first so slide images can be stored inside its assets directory,
  // and fetch briefcastDir in parallel.
  const [, briefcastDir] = await Promise.all([
    invoke("create_whiteboard", {
      id: whiteboardId,
      name: doc.name,
      json: JSON.stringify(doc),
    }),
    invoke<string>("get_briefcast_dir").catch(() => null),
  ]);

  try {
    const saveImage: SlideImageSaver | undefined = briefcastDir
      ? async (imgBytes, mime) => {
          const dims = parseImageDimensionsFromBytes(imgBytes, mime);
          const assetFileName = await saveWhiteboardImageBytes(whiteboardId, imgBytes, mime);
          if (dims) {
            return { assetFileName, naturalWidth: dims.width, naturalHeight: dims.height };
          }
          const url = whiteboardAssetUrl(briefcastDir, whiteboardId, assetFileName);
          const { width, height } = await measureImage(url).catch(() => ({ width: 960, height: 540 }));
          return { assetFileName, naturalWidth: width, naturalHeight: height };
        }
      : undefined;

    const deck = await importPowerPointFile(filePath, fileName, rawBytes, {
      saveImage,
      includeSpeakerNotes: true,
      onProgress: (_cur, _tot, label) => {
        if (label) options.onProgress?.(label);
      },
    });

    // Place slides as frames on Page 1 — matching Whiteboard's "PowerPoint / Google Slides / PDF"
    // layout so the left SLIDES thumbnail sidebar, single-slide isolation, keyboard navigation,
    // slide strip, Presenter Notes panel, and Present mode all work seamlessly.
    const laidOut = layoutImportedSlides(deck, "frames");
    if (laidOut.nodes.length > 0 || laidOut.edges.length > 0) {
      doc.pages[0].nodes = laidOut.nodes;
      doc.pages[0].edges = laidOut.edges;
      doc.updatedAt = new Date().toISOString();
      options.onProgress?.("Saving whiteboard…");
      await invoke("save_whiteboard", {
        id: whiteboardId,
        json: JSON.stringify(doc),
      });
    }

    rememberOpened(filePath, { whiteboardId, fingerprint });
    return { whiteboardId, slideCount: deck.slides.length, reused: false };
  } catch (err) {
    // Clean up empty whiteboard stub if import failed.
    await invoke("delete_whiteboard", { id: whiteboardId }).catch(() => {});
    throw err;
  }
}
