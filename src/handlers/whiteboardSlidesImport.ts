// handlers/whiteboardSlidesImport.ts
//
// Unified Slide Deck Import engine for Briefcast Whiteboard:
// 1. PowerPoint (.pptx) -> native editable Whiteboard objects (Containment Frames, text boxes,
//    shapes, connectors, embedded images, native tables, and optional speaker notes) using JSZip
//    + @xmldom/xmldom (zero external slide-conversion service, 100% offline).
// 2. PDF Slide Decks (.pdf) -> pixel-perfect 2x HiDPI locked slide images inside Containment
//    Frames via pdfjs-dist so users can present and annotate over complex Canva/Keynote/PPT decks.
// 3. Google Slides URL parser -> feeds directly into the Tauri `fetch_google_slides_export`
//    command (choosing either Editable .pptx or Pixel-Perfect .pdf).

import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { getDocument } from "pdfjs-dist";
import { ensureWorkerConfigured } from "../hooks/usePdfDocument";
import {
  ArrowheadType,
  createDefaultWhiteboardEdge,
  createDefaultWhiteboardNode,
  createEmptyWhiteboardPage,
  TableBorderStyle,
  TableCellBorders,
  TableMergedCell,
  WhiteboardEdge,
  WhiteboardFillType,
  WhiteboardGradientStop,
  WhiteboardNode,
  WhiteboardNodeAnimation,
  WhiteboardAnimCategory,
  WhiteboardAnimEffect,
  WhiteboardPage,
  WhiteboardShapeType,
  WhiteboardSlideTransition,
  WhiteboardSlideTransitionType,
  WhiteboardTextRun,
} from "../utils/whiteboardTypes";

const EMU_PER_PT = 12700;
const DEFAULT_SLIDE_CX = 12192000; // 13.333 in (16:9 widescreen)
const DEFAULT_SLIDE_CY = 6858000; // 7.5 in
const TARGET_SLIDE_WIDTH = 960;

/**
 * Creates a WhiteboardNode positioned strictly by its TOP-LEFT `(x, y)` and exact `(width, height)`.
 * `createDefaultWhiteboardNode` centers nodes on `(x, y)` using each shape's default dimensions,
 * which would misalign every element inside a slide by a different `-defaultW/2, -defaultH/2` offset.
 */
function makeSlideNode(
  shapeType: WhiteboardShapeType,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<WhiteboardNode> = {}
): WhiteboardNode {
  return {
    ...createDefaultWhiteboardNode(crypto.randomUUID(), shapeType, 0, 0),
    ...extra,
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

function parseOoxmlImageCrop(blipFill: Element | null): Partial<WhiteboardNode> {
  const srcRect = firstChild(blipFill, "srcRect");
  if (!srcRect) return {};
  const clampFrac = (v: number) => Math.max(0, Math.min(0.95, v / 100000));
  const l = clampFrac(numAttr(srcRect, "l", 0));
  const t = clampFrac(numAttr(srcRect, "t", 0));
  const r = clampFrac(numAttr(srcRect, "r", 0));
  const b = clampFrac(numAttr(srcRect, "b", 0));
  if (l === 0 && t === 0 && r === 0 && b === 0) return {};
  const w = Math.max(0.02, 1 - l - r);
  const h = Math.max(0.02, 1 - t - b);
  return { imageCropX: l, imageCropY: t, imageCropW: w, imageCropH: h };
}

export type SlideImportPlacement = "frames" | "pages";
export type GoogleSlidesImportFormat = "pptx" | "pdf";

export type SlideImageSaver = (
  bytes: Uint8Array,
  mime: string
) => Promise<{ assetFileName: string; naturalWidth: number; naturalHeight: number }>;

export interface ImportedSlide {
  name: string;
  width: number;
  height: number;
  nodes: WhiteboardNode[];
  edges: WhiteboardEdge[];
}

export interface ImportedSlideDeck {
  title?: string;
  slides: ImportedSlide[];
}

export interface PptxImportOptions {
  saveImage?: SlideImageSaver;
  includeSpeakerNotes?: boolean;
  onProgress?: (current: number, total: number, label?: string) => void;
}

export interface PdfImportOptions {
  saveImage: SlideImageSaver;
  onProgress?: (current: number, total: number, label?: string) => void;
}

// ---- Google Slides URL parsing -----------------------------------------------------------------

export type GoogleSlidesParseResult =
  | { ok: true; presentationId: string }
  | { ok: false; error: string };

/**
 * Extracts a Google Slides presentation ID from any standard link or raw ID.
 */
export function parseGoogleSlidesInput(raw: string): GoogleSlidesParseResult {
  const input = raw.trim();
  if (!input) return { ok: false, error: "Paste a Google Slides link first." };

  if (/docs\.google\.com\/presentation\/d\/e\//i.test(input)) {
    return {
      ok: false,
      error:
        "Published web-embed links (/d/e/...) cannot be exported directly. Copy the standard Share link (/presentation/d/<ID>/edit) instead.",
    };
  }

  const urlMatch = /docs\.google\.com\/presentation\/d\/([a-zA-Z0-9_-]{10,128})/i.exec(input);
  if (urlMatch) {
    return { ok: true, presentationId: urlMatch[1] };
  }

  if (/^[a-zA-Z0-9_-]{16,128}$/.test(input)) {
    return { ok: true, presentationId: input };
  }

  return {
    ok: false,
    error: "Unrecognized Google Slides link. Expected https://docs.google.com/presentation/d/<ID>/edit",
  };
}

// ---- Layout helper (Frames grid vs Separate Pages) ---------------------------------------------

export function layoutImportedSlides(
  deck: ImportedSlideDeck,
  placement: SlideImportPlacement,
  origin: { x: number; y: number } = { x: 80, y: 80 }
): { nodes: WhiteboardNode[]; edges: WhiteboardEdge[]; pages: WhiteboardPage[] } {
  if (placement === "pages") {
    const pages: WhiteboardPage[] = deck.slides.map((slide, idx) => {
      const offsetX = 80;
      const offsetY = 60;
      const nodes = slide.nodes.map((n) => ({ ...n, x: Math.round(n.x + offsetX), y: Math.round(n.y + offsetY) }));
      const edges = slide.edges.map((e) => ({
        ...e,
        source: e.source.nodeId
          ? e.source
          : { x: Math.round((e.source.x ?? 0) + offsetX), y: Math.round((e.source.y ?? 0) + offsetY) },
        target: e.target.nodeId
          ? e.target
          : { x: Math.round((e.target.x ?? 0) + offsetX), y: Math.round((e.target.y ?? 0) + offsetY) },
      }));
      const page = createEmptyWhiteboardPage(crypto.randomUUID(), slide.name || `Slide ${idx + 1}`);
      page.nodes = nodes;
      page.edges = edges;
      return page;
    });
    return { nodes: [], edges: [], pages };
  }

  // "frames" placement: neat grid (3 slides per row) on the current page so Present steps through them
  const cols = Math.min(3, Math.max(1, deck.slides.length));
  const gapX = 96;
  const gapY = 120;
  const maxW = Math.max(TARGET_SLIDE_WIDTH, ...deck.slides.map((s) => s.width));
  // Account for any speaker sticky note sitting below the frame
  const rowHeights: number[] = [];
  deck.slides.forEach((slide, idx) => {
    const row = Math.floor(idx / cols);
    const slideBottom = slide.nodes.reduce((m, n) => Math.max(m, n.y + n.height), slide.height);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, slideBottom);
  });

  const rowYOffsets: number[] = [];
  let accY = origin.y;
  for (let r = 0; r < rowHeights.length; r++) {
    rowYOffsets.push(accY);
    accY += rowHeights[r] + gapY;
  }

  const allNodes: WhiteboardNode[] = [];
  const allEdges: WhiteboardEdge[] = [];
  deck.slides.forEach((slide, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = Math.round(origin.x + col * (maxW + gapX));
    const oy = Math.round(rowYOffsets[row]);
    for (const n of slide.nodes) {
      allNodes.push({ ...n, x: Math.round(n.x + ox), y: Math.round(n.y + oy) });
    }
    for (const e of slide.edges) {
      allEdges.push({
        ...e,
        source: e.source.nodeId
          ? e.source
          : { x: Math.round((e.source.x ?? 0) + ox), y: Math.round((e.source.y ?? 0) + oy) },
        target: e.target.nodeId
          ? e.target
          : { x: Math.round((e.target.x ?? 0) + ox), y: Math.round((e.target.y ?? 0) + oy) },
      });
    }
  });

  return { nodes: allNodes, edges: allEdges, pages: [] };
}

// ---- XML / OOXML helpers -----------------------------------------------------------------------

const xmlParser = new DOMParser();

function parseXml(text: string): Document {
  return xmlParser.parseFromString(text, "application/xml");
}

function localName(node: Node): string {
  const el = node as Element;
  if (el.localName) return el.localName;
  const name = el.nodeName || "";
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function childElements(parent: Node | null | undefined, matchLocalName?: string): Element[] {
  if (!parent || !parent.childNodes) return [];
  const out: Element[] = [];
  for (let i = 0; i < parent.childNodes.length; i++) {
    const ch = parent.childNodes[i];
    if (ch.nodeType === 1) {
      if (!matchLocalName || localName(ch) === matchLocalName) {
        out.push(ch as Element);
      }
    }
  }
  return out;
}

function firstChild(parent: Node | null | undefined, matchLocalName: string): Element | null {
  const list = childElements(parent, matchLocalName);
  return list.length > 0 ? list[0] : null;
}

function findDescendants(parent: Node | null | undefined, matchLocalName: string): Element[] {
  if (!parent || !parent.childNodes) return [];
  const out: Element[] = [];
  const stack: Node[] = [];
  for (let i = parent.childNodes.length - 1; i >= 0; i--) stack.push(parent.childNodes[i]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.nodeType === 1) {
      if (localName(cur) === matchLocalName) out.push(cur as Element);
      for (let i = cur.childNodes.length - 1; i >= 0; i--) stack.push(cur.childNodes[i]);
    }
  }
  return out;
}

function attr(el: Element | null | undefined, name: string): string | null {
  if (!el) return null;
  const direct = el.getAttribute(name);
  if (direct !== null && direct !== "") return direct;
  // Handle namespaced attributes like r:embed or r:id
  if (el.attributes) {
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes[i];
      if (a.name === name || a.localName === name || a.name.endsWith(`:${name}`)) {
        return a.value;
      }
    }
  }
  return null;
}

function numAttr(el: Element | null | undefined, name: string, fallback = 0): number {
  const v = attr(el, name);
  if (v === null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// ---- Theme colors & OOXML color transforms -----------------------------------------------------

type ThemeColors = Record<string, string>;

const DEFAULT_THEME_COLORS: ThemeColors = {
  dk1: "#111827",
  lt1: "#ffffff",
  dk2: "#1f2937",
  lt2: "#f3f4f6",
  tx1: "#111827",
  tx2: "#374151",
  bg1: "#ffffff",
  bg2: "#f3f4f6",
  accent1: "#2563eb",
  accent2: "#ea580c",
  accent3: "#64748b",
  accent4: "#eab308",
  accent5: "#0ea5e9",
  accent6: "#16a34a",
  hlink: "#2563eb",
  folHlink: "#7c3aed",
};

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [17, 24, 39];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, h + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, h) * 255),
    clampByte(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function applyOoxmlColorTransforms(hex: string, colorEl: Element): { color: string; alpha?: number } {
  let [r, g, b] = hexToRgb(hex);
  let alpha: number | undefined;
  const children = childElements(colorEl);
  for (const mod of children) {
    const name = localName(mod);
    const val = numAttr(mod, "val", 100000) / 100000;
    if (name === "alpha") {
      alpha = Math.max(0, Math.min(1, val));
    } else if (name === "tint") {
      r = r * val + 255 * (1 - val);
      g = g * val + 255 * (1 - val);
      b = b * val + 255 * (1 - val);
    } else if (name === "shade") {
      r *= val;
      g *= val;
      b *= val;
    } else if (name === "lumMod" || name === "lumOff") {
      const [h, s, l] = rgbToHsl(r, g, b);
      const nextL = name === "lumMod" ? Math.max(0, Math.min(1, l * val)) : Math.max(0, Math.min(1, l + val));
      [r, g, b] = hslToRgb(h, s, nextL);
    }
  }
  return { color: rgbToHex(r, g, b), alpha };
}

function extractColorFromFillParent(parent: Element | null | undefined, theme: ThemeColors): { color: string; alpha?: number } | null {
  if (!parent) return null;
  const srgb = firstChild(parent, "srgbClr");
  if (srgb) {
    const raw = attr(srgb, "val");
    if (raw && /^[0-9a-fA-F]{6}$/.test(raw)) {
      return applyOoxmlColorTransforms(`#${raw.toLowerCase()}`, srgb);
    }
  }
  const scheme = firstChild(parent, "schemeClr");
  if (scheme) {
    const key = attr(scheme, "val") ?? "";
    const base = theme[key] ?? DEFAULT_THEME_COLORS[key];
    if (base) return applyOoxmlColorTransforms(base, scheme);
  }
  const sys = firstChild(parent, "sysClr");
  if (sys) {
    const last = attr(sys, "lastClr");
    if (last && /^[0-9a-fA-F]{6}$/.test(last)) {
      return applyOoxmlColorTransforms(`#${last.toLowerCase()}`, sys);
    }
  }
  return null;
}

function parseThemeColors(xml: Document): ThemeColors {
  const colors: ThemeColors = { ...DEFAULT_THEME_COLORS };
  const clrScheme = findDescendants(xml, "clrScheme")[0];
  if (!clrScheme) return colors;
  for (const child of childElements(clrScheme)) {
    const key = localName(child);
    const resolved = extractColorFromFillParent(child, colors);
    if (resolved) colors[key] = resolved.color;
  }
  colors.tx1 = colors.dk1;
  colors.bg1 = colors.lt1;
  colors.tx2 = colors.dk2;
  colors.bg2 = colors.lt2;
  return colors;
}

function parseRels(xmlText: string | null): Map<string, { target: string; type: string }> {
  const map = new Map<string, { target: string; type: string }>();
  if (!xmlText) return map;
  const doc = parseXml(xmlText);
  for (const rel of findDescendants(doc, "Relationship")) {
    const id = attr(rel, "Id");
    const target = attr(rel, "Target");
    const type = attr(rel, "Type") ?? "";
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const parts = `${baseDir}/${target}`.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function mimeFromExt(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "svg":
      return "image/svg+xml";
    default:
      return null;
  }
}

function mapPptxFont(rawFont: string | null | undefined): string {
  if (!rawFont) return "Inter, system-ui, sans-serif";
  const f = rawFont.toLowerCase();
  if (f.includes("poppins")) return "'Poppins', system-ui, sans-serif";
  if (f.includes("montserrat")) return "'Montserrat', system-ui, sans-serif";
  if (f.includes("space grotesk")) return "'Space Grotesk', system-ui, sans-serif";
  if (f.includes("ibm plex")) return "'IBM Plex Sans', system-ui, sans-serif";
  if (f.includes("fira sans")) return "'Fira Sans', system-ui, sans-serif";
  if (f.includes("playfair")) return "'Playfair Display', Georgia, serif";
  if (f.includes("garamond")) return "'EB Garamond', Georgia, serif";
  if (f.includes("georgia") || f.includes("times") || f.includes("cambria") || f.includes("serif")) {
    return "'Crimson Pro', Georgia, serif";
  }
  if (f.includes("consolas") || f.includes("courier") || f.includes("mono") || f.includes("fira code") || f.includes("jetbrains")) {
    return "'JetBrains Mono', monospace";
  }
  if (f.includes("oswald")) return "'Oswald', sans-serif";
  if (f.includes("bebas")) return "'Bebas Neue', sans-serif";
  if (f.includes("caveat") || f.includes("comic") || f.includes("hand")) return "'Caveat', cursive";
  return "'Inter', system-ui, sans-serif";
}

function parseRoundRectCornerRadius(prstGeom: Element | null, bw: number, bh: number): number {
  let adj = 16667; // OOXML spec default for roundRect (~1/6 of min dimension)
  const avLst = firstChild(prstGeom, "avLst");
  if (avLst) {
    for (const gd of childElements(avLst, "gd")) {
      const name = attr(gd, "name");
      if (!name || name === "adj" || name === "adj1") {
        const fmla = attr(gd, "fmla") ?? "";
        const m = /val\s+(-?\d+)/i.exec(fmla);
        if (m) {
          const parsed = Number(m[1]);
          if (Number.isFinite(parsed)) {
            adj = Math.max(0, Math.min(50000, parsed));
            break;
          }
        }
      }
    }
  }
  return Math.max(0, Math.round(Math.min(bw, bh) * (adj / 100000)));
}

function mapOoxmlShapePreset(
  prst: string | null,
  prstGeom?: Element | null,
  bw = 120,
  bh = 60
): {
  shapeType: WhiteboardShapeType;
  overrides?: Partial<WhiteboardNode>;
} {
  switch (prst) {
    case "roundRect":
    case "snip1Rect":
    case "snip2SameRect":
    case "round1Rect":
    case "round2SameRect":
      return {
        shapeType: "rectangle",
        overrides: { cornerRadius: parseRoundRectCornerRadius(prstGeom ?? null, bw, bh) },
      };
    case "ellipse":
    case "oval":
      return { shapeType: "ellipse" };
    case "diamond":
    case "flowChartDecision":
      return { shapeType: "diamond" };
    case "triangle":
    case "rtTriangle":
      return { shapeType: "triangle" };
    case "parallelogram":
    case "flowChartInputOutput":
      return { shapeType: "parallelogram" };
    case "trapezoid":
      return { shapeType: "trapezoid" };
    case "hexagon":
      return { shapeType: "hexagon" };
    case "pentagon":
      return { shapeType: "polygon", overrides: { sides: 5 } };
    case "octagon":
      return { shapeType: "polygon", overrides: { sides: 8 } };
    case "star4":
      return { shapeType: "star", overrides: { starPoints: 4 } };
    case "star5":
    case "star6":
      return { shapeType: "star", overrides: { starPoints: 5 } };
    case "star8":
    case "star10":
    case "star12":
      return { shapeType: "star", overrides: { starPoints: 8 } };
    case "cloud":
    case "cloudCallout":
      return { shapeType: "cloud" };
    case "can":
    case "flowChartMagneticDisk":
      return { shapeType: "cylinder" };
    case "cube":
      return { shapeType: "cube" };
    case "plus":
    case "mathPlus":
      return { shapeType: "cross" };
    case "flowChartDocument":
      return { shapeType: "document" };
    case "foldedCorner":
      return { shapeType: "note" };
    case "wedgeRectCallout":
    case "wedgeRoundRectCallout":
    case "wedgeEllipseCallout":
    case "callout1":
    case "callout2":
    case "callout3":
      return { shapeType: "callout" };
    case "chevron":
    case "homePlate":
    case "rightArrow":
      return { shapeType: "step" };
    case "lightningBolt":
      return { shapeType: "lightningBolt" };
    case "teardrop":
      return { shapeType: "teardrop" };
    case "frame":
      return { shapeType: "frame" };
    default:
      return { shapeType: "rectangle" };
  }
}

function mapOoxmlArrowhead(type: string | null): ArrowheadType {
  switch (type) {
    case "triangle":
      return "triangle";
    case "stealth":
      return "block";
    case "arrow":
      return "triangleOpen";
    case "diamond":
      return "diamond";
    case "oval":
      return "circle";
    default:
      return "none";
  }
}

function isDarkHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.45;
}

interface CoordTransform {
  mapX: (emuX: number) => number;
  mapY: (emuY: number) => number;
  mapW: (emuW: number) => number;
  mapH: (emuH: number) => number;
  scaleX: number;
  scaleY: number;
}

function parseXfrm(xfrm: Element | null): {
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
} | null {
  if (!xfrm) return null;
  const off = firstChild(xfrm, "off");
  const ext = firstChild(xfrm, "ext");
  if (!off || !ext) return null;
  const x = numAttr(off, "x", 0);
  const y = numAttr(off, "y", 0);
  const w = numAttr(ext, "cx", 0);
  const h = numAttr(ext, "cy", 0);
  const rotRaw = numAttr(xfrm, "rot", 0);
  const rot = ((Math.round(rotRaw / 60000) % 360) + 360) % 360;
  const flipH = attr(xfrm, "flipH") === "1" || attr(xfrm, "flipH") === "true";
  const flipV = attr(xfrm, "flipV") === "1" || attr(xfrm, "flipV") === "true";
  return { x, y, w, h, rot, flipH, flipV };
}

// ---- OOXML AlternateContent & Office Math (OMML) helpers ---------------------------------------

/**
 * Unwraps `<mc:AlternateContent>` elements by preferring `<mc:Choice>` when it contains
 * renderable element children and falling back to `<mc:Fallback>` otherwise.
 */
function unwrapAlternateContent(el: Element): Element[] {
  const choice = firstChild(el, "Choice");
  const choiceChildren = choice ? childElements(choice) : [];
  if (choiceChildren.length > 0) return choiceChildren;
  const fallback = firstChild(el, "Fallback");
  return fallback ? childElements(fallback) : [];
}

/**
 * Expands `<mc:AlternateContent>` and `<a14:m>` wrappers inside a paragraph `<a:p>` so text runs,
 * line breaks, and `<m:oMath>` / `<m:oMathPara>` elements appear in a single flat sequence.
 */
function expandParagraphChildren(parent: Element): Element[] {
  const out: Element[] = [];
  for (const child of childElements(parent)) {
    const name = localName(child);
    if (name === "AlternateContent") {
      for (const unwrapped of unwrapAlternateContent(child)) {
        const uName = localName(unwrapped);
        if (uName === "m" || uName === "AlternateContent") {
          out.push(...expandParagraphChildren(unwrapped));
        } else {
          out.push(unwrapped);
        }
      }
    } else if (name === "m") {
      out.push(...expandParagraphChildren(child));
    } else {
      out.push(child);
    }
  }
  return out;
}

const UNICODE_TO_LATEX: Record<string, string> = {
  "→": "\\to ",
  "←": "\\leftarrow ",
  "↔": "\\leftrightarrow ",
  "↦": "\\mapsto ",
  "⇒": "\\Rightarrow ",
  "⇐": "\\Leftarrow ",
  "⇔": "\\Leftrightarrow ",
  "†": "\\dagger ",
  "‡": "\\ddagger ",
  "−": "-",
  "–": "-",
  "×": "\\times ",
  "·": "\\cdot ",
  "⋅": "\\cdot ",
  "÷": "\\div ",
  "±": "\\pm ",
  "∓": "\\mp ",
  "≤": "\\le ",
  "≥": "\\ge ",
  "≠": "\\neq ",
  "≈": "\\approx ",
  "≡": "\\equiv ",
  "∼": "\\sim ",
  "≃": "\\simeq ",
  "≅": "\\cong ",
  "∝": "\\propto ",
  "∞": "\\infty ",
  "∂": "\\partial ",
  "∇": "\\nabla ",
  "⊗": "\\otimes ",
  "⊕": "\\oplus ",
  "∈": "\\in ",
  "∉": "\\notin ",
  "⊂": "\\subset ",
  "⊆": "\\subseteq ",
  "⊃": "\\supset ",
  "⊇": "\\supseteq ",
  "∪": "\\cup ",
  "∩": "\\cap ",
  "∀": "\\forall ",
  "∃": "\\exists ",
  "¬": "\\neg ",
  "∧": "\\wedge ",
  "∨": "\\vee ",
  "⟨": "\\langle ",
  "⟩": "\\rangle ",
  "‖": "\\|",
  "ℓ": "\\ell ",
  "ℏ": "\\hbar ",
  "ℝ": "\\mathbb{R}",
  "ℂ": "\\mathbb{C}",
  "ℕ": "\\mathbb{N}",
  "ℤ": "\\mathbb{Z}",
  "ℚ": "\\mathbb{Q}",
  "°": "^\\circ ",
  "′": "'",
  "″": "''",
  "…": "\\ldots ",
  "⋯": "\\cdots ",
  "α": "\\alpha ",
  "β": "\\beta ",
  "γ": "\\gamma ",
  "δ": "\\delta ",
  "ε": "\\varepsilon ",
  "ϵ": "\\epsilon ",
  "ζ": "\\zeta ",
  "η": "\\eta ",
  "θ": "\\theta ",
  "ϑ": "\\vartheta ",
  "ι": "\\iota ",
  "κ": "\\kappa ",
  "λ": "\\lambda ",
  "μ": "\\mu ",
  "ν": "\\nu ",
  "ξ": "\\xi ",
  "π": "\\pi ",
  "ρ": "\\rho ",
  "ϱ": "\\varrho ",
  "σ": "\\sigma ",
  "ς": "\\varsigma ",
  "τ": "\\tau ",
  "υ": "\\upsilon ",
  "φ": "\\phi ",
  "ϕ": "\\varphi ",
  "χ": "\\chi ",
  "ψ": "\\psi ",
  "ω": "\\omega ",
  "Γ": "\\Gamma ",
  "Δ": "\\Delta ",
  "Θ": "\\Theta ",
  "Λ": "\\Lambda ",
  "Ξ": "\\Xi ",
  "Π": "\\Pi ",
  "Σ": "\\Sigma ",
  "Υ": "\\Upsilon ",
  "Φ": "\\Phi ",
  "Ψ": "\\Psi ",
  "Ω": "\\Omega ",
};

/**
 * Normalizes Unicode Mathematical Alphanumeric Symbols (U+1D400..U+1D7FF) — which PowerPoint
 * writes inside `<m:t>` for italic/bold/Greek math variables — back to plain ASCII/Greek letters
 * so KaTeX renders them with proper TeX math typography.
 */
function normalizeMathAlphanumeric(raw: string): string {
  const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const LOWER = "abcdefghijklmnopqrstuvwxyz";
  const GREEK_UPPER = "ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΘΣΤΥΦΧΨΩ";
  const GREEK_LOWER = "αβγδεζηθικλμνξοπρςστυφχψω";
  let out = "";
  for (const ch of raw) {
    const cp = ch.codePointAt(0)!;
    // Mathematical Bold / Italic / Bold-Italic / Script / Fraktur / Sans / Monospace Latin
    if (cp >= 0x1d400 && cp <= 0x1d419) out += UPPER[cp - 0x1d400];
    else if (cp >= 0x1d41a && cp <= 0x1d433) out += LOWER[cp - 0x1d41a];
    else if (cp >= 0x1d434 && cp <= 0x1d44d) out += UPPER[cp - 0x1d434];
    else if (cp >= 0x1d44e && cp <= 0x1d467) out += LOWER[cp - 0x1d44e];
    else if (cp === 0x210e) out += "h"; // Planck constant (italic h slot)
    else if (cp >= 0x1d468 && cp <= 0x1d481) out += UPPER[cp - 0x1d468];
    else if (cp >= 0x1d482 && cp <= 0x1d49b) out += LOWER[cp - 0x1d482];
    else if (cp >= 0x1d5a0 && cp <= 0x1d5b9) out += UPPER[cp - 0x1d5a0];
    else if (cp >= 0x1d5ba && cp <= 0x1d5d3) out += LOWER[cp - 0x1d5ba];
    else if (cp >= 0x1d5d4 && cp <= 0x1d5ed) out += UPPER[cp - 0x1d5d4];
    else if (cp >= 0x1d5ee && cp <= 0x1d607) out += LOWER[cp - 0x1d5ee];
    else if (cp >= 0x1d608 && cp <= 0x1d621) out += UPPER[cp - 0x1d608];
    else if (cp >= 0x1d622 && cp <= 0x1d63b) out += LOWER[cp - 0x1d622];
    else if (cp >= 0x1d63c && cp <= 0x1d655) out += UPPER[cp - 0x1d63c];
    else if (cp >= 0x1d656 && cp <= 0x1d66f) out += LOWER[cp - 0x1d656];
    else if (cp >= 0x1d670 && cp <= 0x1d689) out += UPPER[cp - 0x1d670];
    else if (cp >= 0x1d68a && cp <= 0x1d6a3) out += LOWER[cp - 0x1d68a];
    // Mathematical Bold / Italic / Bold-Italic Greek
    else if (cp >= 0x1d6a8 && cp <= 0x1d6c0) out += GREEK_UPPER[cp - 0x1d6a8] ?? ch;
    else if (cp >= 0x1d6c2 && cp <= 0x1d6da) out += GREEK_LOWER[cp - 0x1d6c2] ?? ch;
    else if (cp >= 0x1d6e2 && cp <= 0x1d6fa) out += GREEK_UPPER[cp - 0x1d6e2] ?? ch;
    else if (cp >= 0x1d6fc && cp <= 0x1d714) out += GREEK_LOWER[cp - 0x1d6fc] ?? ch;
    else if (cp === 0x1d715) out += "∂";
    else if (cp === 0x1d716) out += "ϵ";
    else if (cp === 0x1d717) out += "ϑ";
    else if (cp === 0x1d718) out += "κ";
    else if (cp === 0x1d719) out += "ϕ";
    else if (cp === 0x1d71a) out += "ϱ";
    else if (cp === 0x1d71b) out += "π";
    else if (cp >= 0x1d71c && cp <= 0x1d734) out += GREEK_UPPER[cp - 0x1d71c] ?? ch;
    else if (cp >= 0x1d736 && cp <= 0x1d74e) out += GREEK_LOWER[cp - 0x1d736] ?? ch;
    // Mathematical Bold / Double-Struck / Sans / Mono digits
    else if (cp >= 0x1d7ce && cp <= 0x1d7d7) out += String(cp - 0x1d7ce);
    else if (cp >= 0x1d7d8 && cp <= 0x1d7e1) out += String(cp - 0x1d7d8);
    else if (cp >= 0x1d7e2 && cp <= 0x1d7eb) out += String(cp - 0x1d7e2);
    else if (cp >= 0x1d7ec && cp <= 0x1d7f5) out += String(cp - 0x1d7ec);
    else if (cp >= 0x1d7f6 && cp <= 0x1d7ff) out += String(cp - 0x1d7f6);
    else out += ch;
  }
  return out;
}

function ommlTextToLatex(raw: string): string {
  const norm = normalizeMathAlphanumeric(raw);
  let out = "";
  for (const ch of norm) {
    if (UNICODE_TO_LATEX[ch]) {
      out += UNICODE_TO_LATEX[ch];
    } else if (ch === "%" || ch === "#" || ch === "&" || ch === "$") {
      out += `\\${ch}`;
    } else if (ch === "\u2061" || ch === "\u2062") {
      // Invisible function application / times
    } else {
      out += ch;
    }
  }
  return out;
}

function mapLatexDelimiter(ch: string, isLeft: boolean): string {
  if (!ch) return ".";
  if (ch === "(" || ch === ")" || ch === "[" || ch === "]" || ch === "|") return ch;
  if (ch === "{") return "\\{";
  if (ch === "}") return "\\}";
  if (ch === "⟨" || ch === "〈" || ch === "<") return isLeft ? "\\langle " : "\\rangle ";
  if (ch === "⟩" || ch === "〉" || ch === ">") return "\\rangle ";
  if (ch === "‖") return "\\|";
  if (ch === "⌊") return "\\lfloor ";
  if (ch === "⌋") return "\\rfloor ";
  if (ch === "⌈") return "\\lceil ";
  if (ch === "⌉") return "\\rceil ";
  return ommlTextToLatex(ch);
}

/**
 * Converts an Office Math XML element (`<m:oMath>` or `<m:oMathPara>`) into clean KaTeX LaTeX.
 */
export function ommlToLatex(el: Element | null | undefined): string {
  if (!el) return "";
  const name = localName(el);
  const childrenLatex = (parent: Element | null | undefined) =>
    parent ? childElements(parent).map((c) => ommlToLatex(c)).join("") : "";

  switch (name) {
    case "oMathPara": {
      const parts = childElements(el, "oMath")
        .map((m) => ommlToLatex(m).trim())
        .filter(Boolean);
      return parts.join(" \\\\ ");
    }
    case "oMath":
    case "e":
    case "num":
    case "den":
    case "sup":
    case "sub":
    case "deg":
    case "lim":
    case "fName":
    case "box":
    case "borderBox":
    case "groupChr":
    case "phant":
      return childrenLatex(el);
    case "r": {
      const tEl = firstChild(el, "t");
      const raw = tEl?.textContent ?? "";
      if (!raw) return "";
      const rPr = firstChild(el, "rPr");
      const sty = attr(firstChild(rPr, "sty"), "val");
      const scr = attr(firstChild(rPr, "scr"), "val");
      const latex = ommlTextToLatex(raw);
      if (scr === "double-struck") return `\\mathbb{${latex}}`;
      if (scr === "script") return `\\mathcal{${latex}}`;
      if (scr === "fraktur") return `\\mathfrak{${latex}}`;
      if (sty === "b" || sty === "bi") return `\\mathbf{${latex}}`;
      if (sty === "p" && /^[A-Za-z][A-Za-z0-9\s-]*$/.test(raw.trim())) {
        return `\\mathrm{${latex}}`;
      }
      return latex;
    }
    case "sSup": {
      const base = ommlToLatex(firstChild(el, "e"));
      const sup = ommlToLatex(firstChild(el, "sup"));
      return `{${base}}^{${sup}}`;
    }
    case "sSub": {
      const base = ommlToLatex(firstChild(el, "e"));
      const sub = ommlToLatex(firstChild(el, "sub"));
      return `{${base}}_{${sub}}`;
    }
    case "sSubSup": {
      const base = ommlToLatex(firstChild(el, "e"));
      const sub = ommlToLatex(firstChild(el, "sub"));
      const sup = ommlToLatex(firstChild(el, "sup"));
      return `{${base}}_{${sub}}^{${sup}}`;
    }
    case "sPre": {
      const base = ommlToLatex(firstChild(el, "e"));
      const sub = ommlToLatex(firstChild(el, "sub"));
      const sup = ommlToLatex(firstChild(el, "sup"));
      return `{}_{${sub}}^{${sup}}{${base}}`;
    }
    case "f": {
      const fPr = firstChild(el, "fPr");
      const fType = attr(firstChild(fPr, "type"), "val");
      const num = ommlToLatex(firstChild(el, "num"));
      const den = ommlToLatex(firstChild(el, "den"));
      if (fType === "lin" || fType === "skw") return `${num}/${den}`;
      if (fType === "noBar") return `\\binom{${num}}{${den}}`;
      return `\\frac{${num}}{${den}}`;
    }
    case "rad": {
      const deg = ommlToLatex(firstChild(el, "deg")).trim();
      const base = ommlToLatex(firstChild(el, "e"));
      return deg ? `\\sqrt[${deg}]{${base}}` : `\\sqrt{${base}}`;
    }
    case "d": {
      const dPr = firstChild(el, "dPr");
      const begEl = firstChild(dPr, "begChr");
      const endEl = firstChild(dPr, "endChr");
      const sepEl = firstChild(dPr, "sepChr");
      const beg = begEl ? attr(begEl, "val") ?? "" : "(";
      const end = endEl ? attr(endEl, "val") ?? "" : ")";
      const sep = sepEl ? attr(sepEl, "val") ?? "|" : "|";
      const items = childElements(el, "e").map((item) => ommlToLatex(item));
      const inner = items.join(ommlTextToLatex(sep));
      return `\\left${mapLatexDelimiter(beg, true)}${inner}\\right${mapLatexDelimiter(end, false)}`;
    }
    case "nary": {
      const naryPr = firstChild(el, "naryPr");
      const chr = attr(firstChild(naryPr, "chr"), "val") ?? "∫";
      const opMap: Record<string, string> = {
        "∑": "\\sum",
        "∏": "\\prod",
        "∫": "\\int",
        "∬": "\\iint",
        "∭": "\\iiint",
        "∮": "\\oint",
        "⋃": "\\bigcup",
        "⋂": "\\bigcap",
        "⨁": "\\bigoplus",
        "⨂": "\\bigotimes",
      };
      let op = opMap[chr] ?? ommlTextToLatex(chr);
      const sub = ommlToLatex(firstChild(el, "sub")).trim();
      const sup = ommlToLatex(firstChild(el, "sup")).trim();
      const body = ommlToLatex(firstChild(el, "e"));
      if (sub) op += `_{${sub}}`;
      if (sup) op += `^{${sup}}`;
      return `${op} ${body}`;
    }
    case "acc": {
      const accPr = firstChild(el, "accPr");
      const chr = attr(firstChild(accPr, "chr"), "val") ?? "^";
      const base = ommlToLatex(firstChild(el, "e"));
      if (chr === "\u0303" || chr === "~") return `\\tilde{${base}}`;
      if (chr === "\u0304" || chr === "\u0305" || chr === "¯") return `\\bar{${base}}`;
      if (chr === "\u20d7" || chr === "→") return `\\vec{${base}}`;
      if (chr === "\u0307" || chr === "˙") return `\\dot{${base}}`;
      if (chr === "\u0308" || chr === "¨") return `\\ddot{${base}}`;
      return `\\hat{${base}}`;
    }
    case "bar": {
      const barPr = firstChild(el, "barPr");
      const pos = attr(firstChild(barPr, "pos"), "val");
      const base = ommlToLatex(firstChild(el, "e"));
      return pos === "bot" ? `\\underline{${base}}` : `\\overline{${base}}`;
    }
    case "func": {
      const fn = ommlToLatex(firstChild(el, "fName")).trim();
      const arg = ommlToLatex(firstChild(el, "e"));
      const known = new Set(["sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "log", "ln", "exp", "det", "dim", "min", "max", "arg", "ker", "lim"]);
      const cleanFn = fn.replace(/^\\mathrm\{([^}]+)\}$/, "$1").trim();
      const fnLatex = known.has(cleanFn) ? `\\${cleanFn}` : fn;
      return `${fnLatex} ${arg}`;
    }
    case "limLow": {
      const base = ommlToLatex(firstChild(el, "e")).trim();
      const lim = ommlToLatex(firstChild(el, "lim")).trim();
      if (base === "lim" || base === "\\mathrm{lim}") return `\\lim_{${lim}}`;
      return `\\underset{${lim}}{${base}}`;
    }
    case "limUpp": {
      const base = ommlToLatex(firstChild(el, "e")).trim();
      const lim = ommlToLatex(firstChild(el, "lim")).trim();
      return `\\overset{${lim}}{${base}}`;
    }
    case "m": {
      const rows = childElements(el, "mr").map((mr) =>
        childElements(mr, "e")
          .map((cell) => ommlToLatex(cell))
          .join(" & ")
      );
      return `\\begin{matrix}${rows.join(" \\\\ ")}\\end{matrix}`;
    }
    case "eqArr": {
      const rows = childElements(el, "e").map((row) => ommlToLatex(row));
      return `\\begin{aligned}${rows.join(" \\\\ ")}\\end{aligned}`;
    }
    default:
      return "";
  }
}

/**
 * Converts an Office Math XML element into readable plain Unicode text (used for search,
 * editing fallback, and Canvas2D/SVG exports).
 */
export function ommlToUnicode(el: Element | null | undefined): string {
  if (!el) return "";
  const name = localName(el);
  const childrenText = (parent: Element | null | undefined) =>
    parent ? childElements(parent).map((c) => ommlToUnicode(c)).join("") : "";

  switch (name) {
    case "oMathPara":
      return childElements(el, "oMath")
        .map((m) => ommlToUnicode(m).trim())
        .filter(Boolean)
        .join("\n");
    case "oMath":
    case "e":
    case "num":
    case "den":
    case "sup":
    case "sub":
    case "deg":
    case "lim":
    case "fName":
    case "box":
    case "borderBox":
    case "groupChr":
    case "phant":
      return childrenText(el);
    case "r":
      return normalizeMathAlphanumeric(firstChild(el, "t")?.textContent ?? "").replace(/[\u2061\u2062]/g, "");
    case "sSup": {
      const base = ommlToUnicode(firstChild(el, "e"));
      const sup = ommlToUnicode(firstChild(el, "sup"));
      return `${base}^${sup.length > 1 ? `(${sup})` : sup}`;
    }
    case "sSub": {
      const base = ommlToUnicode(firstChild(el, "e"));
      const sub = ommlToUnicode(firstChild(el, "sub"));
      return `${base}_${sub}`;
    }
    case "sSubSup": {
      const base = ommlToUnicode(firstChild(el, "e"));
      const sub = ommlToUnicode(firstChild(el, "sub"));
      const sup = ommlToUnicode(firstChild(el, "sup"));
      return `${base}_${sub}^${sup.length > 1 ? `(${sup})` : sup}`;
    }
    case "f": {
      const num = ommlToUnicode(firstChild(el, "num"));
      const den = ommlToUnicode(firstChild(el, "den"));
      return `${num}/${den}`;
    }
    case "rad": {
      const base = ommlToUnicode(firstChild(el, "e"));
      return `√(${base})`;
    }
    case "d": {
      const dPr = firstChild(el, "dPr");
      const begEl = firstChild(dPr, "begChr");
      const endEl = firstChild(dPr, "endChr");
      const sepEl = firstChild(dPr, "sepChr");
      const beg = begEl ? attr(begEl, "val") ?? "" : "(";
      const end = endEl ? attr(endEl, "val") ?? "" : ")";
      const sep = sepEl ? attr(sepEl, "val") ?? "|" : "|";
      const items = childElements(el, "e").map((item) => ommlToUnicode(item));
      return `${beg}${items.join(sep)}${end}`;
    }
    case "nary": {
      const naryPr = firstChild(el, "naryPr");
      const chr = attr(firstChild(naryPr, "chr"), "val") ?? "∫";
      const sub = ommlToUnicode(firstChild(el, "sub")).trim();
      const sup = ommlToUnicode(firstChild(el, "sup")).trim();
      const body = ommlToUnicode(firstChild(el, "e"));
      return `${chr}${sub ? `_${sub}` : ""}${sup ? `^${sup}` : ""} ${body}`;
    }
    case "acc":
    case "bar":
      return ommlToUnicode(firstChild(el, "e"));
    case "func":
      return `${ommlToUnicode(firstChild(el, "fName"))} ${ommlToUnicode(firstChild(el, "e"))}`;
    case "limLow":
    case "limUpp":
      return `${ommlToUnicode(firstChild(el, "e"))}(${ommlToUnicode(firstChild(el, "lim"))})`;
    case "m":
      return childElements(el, "mr")
        .map((mr) => childElements(mr, "e").map((c) => ommlToUnicode(c)).join(", "))
        .join("; ");
    case "eqArr":
      return childElements(el, "e").map((r) => ommlToUnicode(r)).join("\n");
    default:
      return "";
  }
}

interface ExtractedTextInfo {
  text: string;
  textRuns?: WhiteboardTextRun[];
  /** Non-empty when the shape contains only Office Math equations and no surrounding prose. */
  pureEquationLatex?: string;
  fontSize: number;
  fontColor?: string;
  fontFamily?: string;
  fontWeight: "normal" | "bold";
  fontStyle: "normal" | "italic";
  textDecoration: "none" | "underline";
  textAlign: "left" | "center" | "right";
  verticalAlign: "top" | "middle" | "bottom";
  textPaddingX: number;
  textPaddingY: number;
  lineHeight: number;
  paragraphSpacing?: number;
  noWrap: boolean;
}

const PPTX_METRIC_SCALE = 0.93;

function extractTxBody(
  txBody: Element | null,
  theme: ThemeColors,
  pxPerPt: number,
  pxPerEmu: number,
  placeholderType: string | null,
  fallbackFontColor?: string
): ExtractedTextInfo {
  const isTitle = placeholderType === "title" || placeholderType === "ctrTitle";
  const isSubtitle = placeholderType === "subTitle";

  let verticalAlign: "top" | "middle" | "bottom" = isTitle ? "middle" : "top";
  const bodyPr = firstChild(txBody, "bodyPr");
  const anchor = attr(bodyPr, "anchor");
  if (anchor === "t") verticalAlign = "top";
  else if (anchor === "ctr") verticalAlign = "middle";
  else if (anchor === "b") verticalAlign = "bottom";

  // PowerPoint default text box margins: 91440 EMU (0.1in ≈ 7px) L/R, 45720 EMU (0.05in ≈ 3.5px) T/B
  const lIns = numAttr(bodyPr, "lIns", 91440);
  const rIns = numAttr(bodyPr, "rIns", 91440);
  const tIns = numAttr(bodyPr, "tIns", 45720);
  const bIns = numAttr(bodyPr, "bIns", 45720);
  const noWrap = attr(bodyPr, "wrap") === "none";
  const textPaddingX = Math.max(0, Math.min(24, Math.round(((lIns + rIns) / 2) * pxPerEmu)));
  const textPaddingY = Math.max(0, Math.min(24, Math.round(((tIns + bIns) / 2) * pxPerEmu)));

  // PowerPoint shrinks overflowing text via <a:normAutofit fontScale="85000"/> (in 1/1000ths of %)
  const normAutofit = firstChild(bodyPr, "normAutofit");
  const fontScale = normAutofit ? Math.max(0.5, Math.min(1, numAttr(normAutofit, "fontScale", 100000) / 100000)) : 1;

  // Read optional <a:lstStyle> level defaults (lvl1pPr..lvl9pPr -> defRPr)
  const lstStyle = firstChild(txBody, "lstStyle");
  const lvlDefRPr = new Map<number, Element>();
  if (lstStyle) {
    for (let lvl = 1; lvl <= 9; lvl++) {
      const lp = firstChild(lstStyle, `lvl${lvl}pPr`);
      const dr = firstChild(lp, "defRPr");
      if (dr) lvlDefRPr.set(lvl - 1, dr);
    }
  }

  const paragraphs = childElements(txBody, "p");
  const lines: string[] = [];
  const rawRuns: Array<{
    text: string;
    ptVal?: number;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    color?: string;
    fontFamily?: string;
    mathLatex?: string;
  }> = [];
  const sizeWeights = new Map<number, number>();
  let firstSizePt: number | null = null;
  let dominantColor: string | undefined;
  let dominantFont: string | undefined;
  let boldChars = 0;
  let italicChars = 0;
  let underlineChars = 0;
  let totalChars = 0;
  let firstAlign: "left" | "center" | "right" | null = null;
  let autoNumIndex = 1;
  let hasMath = false;
  let hasProse = false;
  const mathEquations: string[] = [];
  let detectedLineHeight: number | null = null;
  let maxParaSpacingPx = 0;

  for (const p of paragraphs) {
    const pPr = firstChild(p, "pPr");
    const lvl = numAttr(pPr, "lvl", 0);
    const defRPr = firstChild(pPr, "defRPr") ?? lvlDefRPr.get(lvl) ?? firstChild(p, "endParaRPr");
    const algn = attr(pPr, "algn");
    if (!firstAlign && algn) {
      if (algn === "ctr") firstAlign = "center";
      else if (algn === "r") firstAlign = "right";
      else firstAlign = "left";
    }
    if (pPr) {
      if (detectedLineHeight === null) {
        const lnSpc = firstChild(pPr, "lnSpc");
        const spcPct = firstChild(lnSpc, "spcPct");
        const pctVal = numAttr(spcPct, "val", 0);
        if (pctVal > 0) {
          detectedLineHeight = Math.max(1.05, Math.min(2.0, Math.round((pctVal / 100000) * 1.15 * 100) / 100));
        }
      }
      const spcAft = firstChild(pPr, "spcAft");
      const spcBef = firstChild(pPr, "spcBef");
      const aftPts = numAttr(firstChild(spcAft, "spcPts"), "val", 0) / 100;
      const befPts = numAttr(firstChild(spcBef, "spcPts"), "val", 0) / 100;
      const gapPx = Math.round(Math.max(aftPts, befPts) * pxPerPt);
      if (gapPx > maxParaSpacingPx) maxParaSpacingPx = Math.min(24, gapPx);
    }

    const buNone = firstChild(pPr, "buNone");
    const buChar = firstChild(pPr, "buChar");
    const buAutoNum = firstChild(pPr, "buAutoNum");

    let line = "";
    const pRuns: typeof rawRuns = [];
    for (const child of expandParagraphChildren(p)) {
      const name = localName(child);
      if (name === "r" || name === "fld") {
        const rPr = firstChild(child, "rPr");
        const tEl = firstChild(child, "t");
        const txt = (tEl?.textContent ?? "").replace(/\r/g, "");
        if (!txt) continue;
        line += txt;
        if (txt.trim().length > 0) hasProse = true;
        const charLen = Math.max(1, txt.trim().length);
        totalChars += charLen;

        const sz = numAttr(rPr, "sz", 0) || numAttr(defRPr, "sz", 0);
        let ptVal: number | undefined;
        if (sz > 0) {
          ptVal = sz / 100;
          if (firstSizePt === null) firstSizePt = ptVal;
          sizeWeights.set(ptVal, (sizeWeights.get(ptVal) ?? 0) + charLen);
        }
        const bAttr = attr(rPr, "b") ?? attr(defRPr, "b");
        const isBold = bAttr === "1" || bAttr === "true";
        const iAttr = attr(rPr, "i") ?? attr(defRPr, "i");
        const isItalic = iAttr === "1" || iAttr === "true";
        const uAttr = attr(rPr, "u") ?? attr(defRPr, "u");
        const isUnderline = Boolean(uAttr && uAttr !== "none");
        if (isBold) boldChars += charLen;
        if (isItalic) italicChars += charLen;
        if (isUnderline) underlineChars += charLen;

        const colObj =
          extractColorFromFillParent(firstChild(rPr, "solidFill"), theme) ??
          extractColorFromFillParent(firstChild(defRPr, "solidFill"), theme);
        const runColor = colObj?.color;
        if (!dominantColor && runColor) dominantColor = runColor;

        const latin = firstChild(rPr, "latin") ?? firstChild(defRPr, "latin");
        const tf = attr(latin, "typeface");
        const runFont = tf && !tf.startsWith("+") ? mapPptxFont(tf) : undefined;
        if (!dominantFont && runFont) dominantFont = runFont;

        pRuns.push({
          text: txt,
          ptVal,
          bold: isBold,
          italic: isItalic,
          underline: isUnderline,
          color: runColor,
          fontFamily: runFont,
        });
      } else if (name === "oMath" || name === "oMathPara") {
        const latex = ommlToLatex(child).trim();
        const unicode = ommlToUnicode(child).trim();
        if (!latex && !unicode) continue;
        hasMath = true;
        if (latex) mathEquations.push(latex);
        line += unicode || latex;
        const charLen = Math.max(1, (unicode || latex).length);
        totalChars += charLen;

        // Inspect first math run's embedded <a:rPr> (if any) for font size / color
        const firstMathRPr = findDescendants(child, "rPr").find((el) => el.prefix === "a" || attr(el, "sz") !== null);
        const sz = numAttr(firstMathRPr, "sz", 0) || numAttr(defRPr, "sz", 0);
        let ptVal: number | undefined;
        if (sz > 0) {
          ptVal = sz / 100;
          if (firstSizePt === null) firstSizePt = ptVal;
          sizeWeights.set(ptVal, (sizeWeights.get(ptVal) ?? 0) + charLen);
        }
        const colObj =
          extractColorFromFillParent(firstChild(firstMathRPr, "solidFill"), theme) ??
          extractColorFromFillParent(firstChild(defRPr, "solidFill"), theme);
        const runColor = colObj?.color;
        if (!dominantColor && runColor) dominantColor = runColor;

        pRuns.push({
          text: unicode || latex,
          ptVal,
          color: runColor,
          mathLatex: latex || undefined,
        });
      } else if (name === "br") {
        line += "\n";
        pRuns.push({ text: "\n" });
      }
    }

    const trimmedLine = line.replace(/\r/g, "");
    if (trimmedLine.trim().length > 0) {
      let prefix = "";
      if (!buNone) {
        const indent = lvl > 0 ? "  ".repeat(Math.min(3, lvl)) : "";
        if (buChar) {
          const ch = attr(buChar, "char") || "•";
          prefix = `${indent}${ch} `;
        } else if (buAutoNum) {
          prefix = `${indent}${autoNumIndex}. `;
          autoNumIndex += 1;
        } else if (indent) {
          prefix = indent;
        }
      }
      if (lines.length > 0 && rawRuns.length > 0) {
        rawRuns.push({ text: "\n" });
      }
      if (prefix) {
        rawRuns.push({ text: prefix, color: pRuns[0]?.color, ptVal: pRuns[0]?.ptVal });
      }
      rawRuns.push(...pRuns);
      lines.push(`${prefix}${trimmedLine}`);
    }
  }

  let dominantSizePt: number | null = firstSizePt;
  let bestWeight = -1;
  for (const [ptVal, w] of sizeWeights.entries()) {
    if (w > bestWeight) {
      bestWeight = w;
      dominantSizePt = ptVal;
    }
  }

  const defaultPt = isTitle ? 32 : isSubtitle ? 18 : 14;
  const pt = (dominantSizePt ?? defaultPt) * fontScale;
  const fontSize = Math.max(8, Math.min(96, Math.round(pt * pxPerPt * PPTX_METRIC_SCALE)));

  const nodeBold =
    (totalChars > 0 && boldChars >= totalChars * 0.5) || (isTitle && boldChars === 0 && dominantSizePt === null);
  const nodeItalic = totalChars > 0 && italicChars >= totalChars * 0.5;
  const nodeUnderline = totalChars > 0 && underlineChars >= totalChars * 0.5;

  // Determine whether runs have mixed formatting or inline math that benefits from rich `textRuns`.
  let hasMixedStyles = hasMath;
  if (!hasMixedStyles && rawRuns.length > 1) {
    const styledRuns = rawRuns.filter((r) => r.text.trim().length > 0);
    if (styledRuns.length > 1) {
      const ref = styledRuns[0];
      hasMixedStyles = styledRuns.some(
        (r) =>
          Boolean(r.bold) !== Boolean(ref.bold) ||
          Boolean(r.italic) !== Boolean(ref.italic) ||
          Boolean(r.underline) !== Boolean(ref.underline) ||
          (r.color && ref.color && r.color !== ref.color) ||
          (r.ptVal && ref.ptVal && Math.abs(r.ptVal - ref.ptVal) >= 1)
      );
    }
  }

  let textRuns: WhiteboardTextRun[] | undefined;
  if (hasMixedStyles && rawRuns.length > 0) {
    const resolvedColor = dominantColor ?? fallbackFontColor;
    textRuns = rawRuns.map((r) => {
      const runPx =
        r.ptVal !== undefined
          ? Math.max(8, Math.min(96, Math.round(r.ptVal * fontScale * pxPerPt * PPTX_METRIC_SCALE)))
          : undefined;
      const run: WhiteboardTextRun = { text: r.text };
      if (r.bold) run.bold = true;
      if (r.italic) run.italic = true;
      if (r.underline) run.underline = true;
      if (r.color && r.color !== resolvedColor) run.color = r.color;
      if (runPx !== undefined && runPx !== fontSize) run.fontSize = runPx;
      if (r.fontFamily && r.fontFamily !== dominantFont) run.fontFamily = r.fontFamily;
      if (r.mathLatex) run.mathLatex = r.mathLatex;
      return run;
    });
  }

  return {
    text: lines.join("\n").trim(),
    textRuns,
    pureEquationLatex: hasMath && !hasProse && mathEquations.length > 0 ? mathEquations.join(" \\\\ ") : undefined,
    fontSize,
    fontColor: dominantColor ?? fallbackFontColor,
    fontFamily: dominantFont,
    fontWeight: nodeBold ? "bold" : "normal",
    fontStyle: nodeItalic ? "italic" : "normal",
    textDecoration: nodeUnderline ? "underline" : "none",
    textAlign: firstAlign ?? (placeholderType === "ctrTitle" || placeholderType === "subTitle" ? "center" : "left"),
    verticalAlign,
    textPaddingX: noWrap ? Math.min(textPaddingX, 2) : textPaddingX,
    textPaddingY,
    lineHeight: detectedLineHeight ?? 1.18,
    paragraphSpacing: lines.length > 1 && maxParaSpacingPx > 0 ? maxParaSpacingPx : undefined,
    noWrap,
  };
}

function parseOoxmlGradFill(
  gradFill: Element,
  theme: ThemeColors
): {
  fillColor: string;
  fillOpacity?: number;
  fillType: WhiteboardFillType;
  fillGradientStops?: WhiteboardGradientStop[];
  fillGradientAngle?: number;
} | null {
  const gsList = findDescendants(gradFill, "gs");
  if (gsList.length === 0) return null;
  const stops: { offset: number; color: string; alpha?: number }[] = [];
  for (const gs of gsList) {
    const col = extractColorFromFillParent(gs, theme);
    if (!col) continue;
    const pos = numAttr(gs, "pos", 0);
    stops.push({ offset: Math.max(0, Math.min(1, pos / 100000)), color: col.color, alpha: col.alpha });
  }
  if (stops.length === 0) return null;
  stops.sort((a, b) => a.offset - b.offset);
  if (stops.length === 1) {
    return { fillColor: stops[0].color, fillOpacity: stops[0].alpha, fillType: "solid" };
  }
  const pathEl = firstChild(gradFill, "path");
  if (pathEl) {
    return {
      fillColor: stops[0].color,
      fillOpacity: stops[0].alpha,
      fillType: "radial",
      fillGradientStops: stops.map((s) => ({ offset: s.offset, color: s.color })),
    };
  }
  const lin = firstChild(gradFill, "lin");
  const angRaw = numAttr(lin, "ang", 5400000); // default 90° (top-to-bottom)
  const fillGradientAngle = ((Math.round(angRaw / 60000) % 360) + 360) % 360;
  return {
    fillColor: stops[0].color,
    fillOpacity: stops[0].alpha,
    fillType: "linear",
    fillGradientStops: stops.map((s) => ({ offset: s.offset, color: s.color })),
    fillGradientAngle,
  };
}

/**
 * Extracts PowerPoint OOXML visual effects (`<a:effectLst>` & `<a:sp3d>`): outer drop shadow,
 * luminous glow, soft edge feather, bottom reflection, and 3D bevel.
 */
function parseOoxmlEffects(
  spPr: Element | null,
  theme: ThemeColors,
  pxPerEmu: number
): Partial<WhiteboardNode> {
  if (!spPr) return {};
  const out: Partial<WhiteboardNode> = {};
  const effectLst = firstChild(spPr, "effectLst");
  if (effectLst) {
    const outerShdw = firstChild(effectLst, "outerShdw");
    if (outerShdw) {
      const col = extractColorFromFillParent(outerShdw, theme);
      const blurEmu = numAttr(outerShdw, "blurRad", 50800);
      const distEmu = numAttr(outerShdw, "dist", 38100);
      const dirDeg = numAttr(outerShdw, "dir", 2700000) / 60000;
      const rad = (dirDeg * Math.PI) / 180;
      const distPx = distEmu * pxPerEmu;
      out.shadowEnabled = true;
      out.shadowColor = col?.color ?? "#000000";
      out.shadowOpacity = col?.alpha !== undefined ? Math.max(0.08, Math.min(1, col.alpha)) : 0.35;
      out.shadowBlur = Math.max(1, Math.min(48, Math.round(blurEmu * pxPerEmu * 10) / 10));
      out.shadowOffsetX = Math.round(Math.cos(rad) * distPx * 10) / 10;
      out.shadowOffsetY = Math.round(Math.sin(rad) * distPx * 10) / 10;
    }

    const glow = firstChild(effectLst, "glow");
    if (glow) {
      const col = extractColorFromFillParent(glow, theme);
      const radEmu = numAttr(glow, "rad", 63500);
      out.glowEnabled = true;
      out.glowColor = col?.color ?? "#3b82f6";
      out.glowOpacity = col?.alpha !== undefined ? Math.max(0.15, Math.min(1, col.alpha)) : 0.65;
      out.glowRadius = Math.max(2, Math.min(40, Math.round(radEmu * pxPerEmu * 10) / 10));
    }

    const softEdge = firstChild(effectLst, "softEdge");
    if (softEdge) {
      const radEmu = numAttr(softEdge, "rad", 0);
      const px = Math.round(radEmu * pxPerEmu * 10) / 10;
      if (px > 0.25) out.softEdgeRadius = Math.min(24, px);
    }

    if (firstChild(effectLst, "reflection")) {
      out.reflectionEnabled = true;
    }
  }

  const sp3d = firstChild(spPr, "sp3d");
  if (sp3d && (firstChild(sp3d, "bevelT") || firstChild(sp3d, "bevelB") || numAttr(sp3d, "extrusionH", 0) > 0)) {
    out.bevelEnabled = true;
  }

  return out;
}

// ---- OOXML Slide Transitions (<p:transition>) --------------------------------------------------

function mapTransitionDirection(rawDir: string | null, rawOrient: string | null, rawInOut: string | null): WhiteboardSlideTransition["direction"] {
  const d = (rawDir ?? "").toLowerCase();
  if (d === "l" || d === "ld" || d === "lu") return "left";
  if (d === "r" || d === "rd" || d === "ru") return "right";
  if (d === "u") return "up";
  if (d === "d") return "down";
  const io = (rawInOut ?? "").toLowerCase();
  if (io === "in") return "in";
  if (io === "out") return "out";
  const o = (rawOrient ?? "").toLowerCase();
  if (o === "horz") return "horizontal";
  if (o === "vert") return "vertical";
  return undefined;
}

function parseOoxmlSlideTransition(slideXml: Document): WhiteboardSlideTransition | undefined {
  // PowerPoint 2010+ often wraps modern transitions (morph, cube, curtains, doors, flip, orbit,
  // pageCurlDouble, ripple, vortex, etc.) inside <mc:AlternateContent><mc:Choice><p:transition>.
  let transEl: Element | null = null;
  const sldRoot = slideXml.documentElement;
  for (const ch of childElements(sldRoot)) {
    const name = localName(ch);
    if (name === "transition") {
      transEl = ch;
      break;
    }
    if (name === "AlternateContent") {
      for (const unwrapped of unwrapAlternateContent(ch)) {
        if (localName(unwrapped) === "transition") {
          transEl = unwrapped;
          break;
        }
      }
      if (transEl) break;
    }
  }
  if (!transEl) {
    transEl = findDescendants(slideXml, "transition")[0] ?? null;
  }
  if (!transEl) return undefined;

  const spd = (attr(transEl, "spd") ?? "med").toLowerCase();
  const explicitDur = numAttr(transEl, "dur", 0);
  const durationMs =
    explicitDur > 0
      ? Math.max(120, Math.min(3000, explicitDur))
      : spd === "fast"
        ? 350
        : spd === "slow"
          ? 1000
          : 600;
  const advClickRaw = attr(transEl, "advClick");
  const advanceOnClick = advClickRaw === "0" || advClickRaw === "false" ? false : true;
  const advTmRaw = numAttr(transEl, "advTm", 0);
  const advanceAfterMs = advTmRaw > 0 ? advTmRaw : undefined;

  const effectEl = childElements(transEl).find((c) => localName(c) !== "sndAc" && localName(c) !== "extLst") ?? null;
  if (!effectEl) {
    return { type: "fade", durationMs, advanceOnClick, advanceAfterMs };
  }

  const tag = localName(effectEl);
  const thruBlk = attr(effectEl, "thruBlk") === "1" || attr(effectEl, "thruBlk") === "true";
  const direction = mapTransitionDirection(attr(effectEl, "dir"), attr(effectEl, "orient"), attr(effectEl, "inout"));

  let type: WhiteboardSlideTransitionType = "fade";
  switch (tag) {
    case "cut":
      type = thruBlk ? "fadeBlack" : "cut";
      break;
    case "fade":
      type = thruBlk ? "fadeBlack" : "fade";
      break;
    case "push":
    case "pan":
    case "conveyor":
      type = "push";
      break;
    case "cover":
      type = "cover";
      break;
    case "pull":
    case "uncover":
      type = "uncover";
      break;
    case "wipe":
    case "strips":
    case "comb":
    case "randomBar":
    case "wind":
      type = "wipe";
      break;
    case "split":
    case "shred":
    case "window":
      type = "split";
      break;
    case "blinds":
    case "checker":
      type = "blinds";
      break;
    case "curtains":
    case "drape":
      type = "curtains";
      break;
    case "doors":
      type = "doors";
      break;
    case "circle":
    case "plus":
      type = "circle";
      break;
    case "diamond":
    case "honeycomb":
      type = "diamond";
      break;
    case "wheel":
    case "wheelReverse":
    case "wedge":
    case "newsflash":
      type = "wheel";
      break;
    case "zoom":
    case "warp":
    case "ferris":
      type = "zoom";
      break;
    case "flythrough":
    case "vortex":
      type = "flythrough";
      break;
    case "morph":
      type = "morph";
      break;
    case "flip":
    case "switch":
    case "gallery":
      type = "flip";
      break;
    case "cube":
    case "box":
    case "prism":
      type = "cube";
      break;
    case "rotate":
    case "orbit":
      type = "rotate";
      break;
    case "pageCurlSingle":
    case "pageCurlDouble":
    case "peelOff":
    case "fallOver":
      type = "pageCurl";
      break;
    case "flash":
      type = "flash";
      break;
    case "dissolve":
    case "ripple":
    case "glitter":
    case "prestige":
    case "fracture":
    case "crush":
      type = "dissolve";
      break;
    default:
      type = "fade";
      break;
  }

  return {
    type,
    direction,
    durationMs,
    advanceOnClick,
    advanceAfterMs,
    throughBlack: thruBlk || undefined,
  };
}

// ---- OOXML Animation Timeline Parser (<p:timing>) ----------------------------------------------

function mapPresetSubtypeDirection(subtype: number): WhiteboardNodeAnimation["direction"] {
  // OOXML standard directional bitmask / enum values for Fly, Wipe, Split, Float, etc.
  switch (subtype) {
    case 1:
      return "up";
    case 2:
      return "right";
    case 3:
      return "upRight";
    case 4:
      return "down";
    case 6:
      return "downRight";
    case 8:
      return "left";
    case 9:
      return "upLeft";
    case 12:
      return "downLeft";
    case 16:
      return "in";
    case 32:
      return "out";
    case 5:
    case 10:
      return "horizontal";
    case 26:
      return "vertical";
    default:
      return undefined;
  }
}

function mapPptxPresetToEffect(
  presetClass: WhiteboardAnimCategory,
  presetId: number
): WhiteboardAnimEffect {
  if (presetClass === "motion") return "motionPath";

  if (presetClass === "emphasis") {
    switch (presetId) {
      case 6:
        return "growShrink";
      case 8:
        return "spin";
      case 9:
        return "transparency";
      case 28:
        return "teeter";
      case 31:
        return "wave";
      case 1:
      case 3:
      case 7:
      case 27:
      case 35:
      case 36:
      case 37:
      case 38:
        return "colorPulse";
      case 14:
      case 26:
      default:
        return "pulse";
    }
  }

  // Entrance & Exit share the exact same OOXML presetID numbering table!
  switch (presetId) {
    case 1:
      return "appear";
    case 2:
    case 7:
    case 12:
      return "fly";
    case 3:
    case 5:
    case 24:
      return "blinds";
    case 4:
    case 6:
    case 14:
      return "circle";
    case 8:
      return "diamond";
    case 9:
    case 11:
      return "dissolve";
    case 10:
      return "fade";
    case 16:
      return "split";
    case 17:
    case 56:
      return "stretch";
    case 18:
    case 22:
      return "wipe";
    case 19:
    case 47:
      return "swivel";
    case 20:
    case 21:
    case 49:
      return "wheel";
    case 23:
    case 29:
      return "zoom";
    case 25:
      return "spiral";
    case 26:
    case 27:
    case 42:
      return "float";
    case 28:
    case 53:
      return "growTurn";
    case 31:
      return "flip";
    case 37:
      return "bounce";
    case 55:
      return "compress";
    default:
      return "fade";
  }
}

/**
 * Parses an OOXML `<p:animMotion path="M 0 0 L 0.25 0.1 C ... E"/>` string (normalized in slide
 * width/height fractions) into smoothly sampled `(dx, dy)` pixel offsets for Web Animations API.
 */
function sampleOoxmlMotionPath(pathStr: string, slideW: number, slideH: number): { dx: number; dy: number }[] | undefined {
  const tokens = pathStr.match(/[MLCQZElmcqze]|-?\d*\.?\d+(?:e[+-]?\d+)?/g);
  if (!tokens || tokens.length === 0) return undefined;

  const pts: { dx: number; dy: number }[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let i = 0;
  let cmd = "M";

  const nextNum = (): number => {
    const v = Number(tokens[i++]);
    return Number.isFinite(v) ? v : 0;
  };
  const pushPt = (x: number, y: number) => {
    pts.push({ dx: Math.round(x * slideW * 10) / 10, dy: Math.round(y * slideH * 10) / 10 });
  };

  while (i < tokens.length) {
    const tk = tokens[i];
    if (/^[MLCQZElmcqze]$/.test(tk)) {
      cmd = tk;
      i++;
      if (cmd === "E" || cmd === "e") break;
      if (cmd === "Z" || cmd === "z") {
        cx = sx;
        cy = sy;
        pushPt(cx, cy);
        continue;
      }
    }
    if (cmd === "M" || cmd === "m") {
      const x = nextNum();
      const y = nextNum();
      cx = cmd === "m" ? cx + x : x;
      cy = cmd === "m" ? cy + y : y;
      sx = cx;
      sy = cy;
      pushPt(cx, cy);
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      const x = nextNum();
      const y = nextNum();
      cx = cmd === "l" ? cx + x : x;
      cy = cmd === "l" ? cy + y : y;
      pushPt(cx, cy);
    } else if (cmd === "C" || cmd === "c") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x3 = nextNum();
      const y3 = nextNum();
      const p0x = cx;
      const p0y = cy;
      const c1x = cmd === "c" ? p0x + x1 : x1;
      const c1y = cmd === "c" ? p0y + y1 : y1;
      const c2x = cmd === "c" ? p0x + x2 : x2;
      const c2y = cmd === "c" ? p0y + y2 : y2;
      const p3x = cmd === "c" ? p0x + x3 : x3;
      const p3y = cmd === "c" ? p0y + y3 : y3;
      const steps = 12;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        const bx = u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p3x;
        const by = u * u * u * p0y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p3y;
        pushPt(bx, by);
      }
      cx = p3x;
      cy = p3y;
    } else if (cmd === "Q" || cmd === "q") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const p0x = cx;
      const p0y = cy;
      const c1x = cmd === "q" ? p0x + x1 : x1;
      const c1y = cmd === "q" ? p0y + y1 : y1;
      const p2x = cmd === "q" ? p0x + x2 : x2;
      const p2y = cmd === "q" ? p0y + y2 : y2;
      const steps = 10;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        pushPt(u * u * p0x + 2 * u * t * c1x + t * t * p2x, u * u * p0y + 2 * u * t * c1y + t * t * p2y);
      }
      cx = p2x;
      cy = p2y;
    } else {
      i++;
    }
  }

  return pts.length >= 2 ? pts : undefined;
}

function parseOoxmlDurationMs(ctn: Element | null, fallback = 500): number {
  if (!ctn) return fallback;
  const raw = attr(ctn, "dur");
  if (!raw || raw === "indefinite") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parseOoxmlDelayMs(ctn: Element | null): number {
  if (!ctn) return 0;
  const stCondLst = firstChild(ctn, "stCondLst");
  if (!stCondLst) return 0;
  for (const cond of childElements(stCondLst, "cond")) {
    const raw = attr(cond, "delay");
    if (raw && raw !== "indefinite") {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

function parseOoxmlEasing(ctn: Element | null): string | undefined {
  if (!ctn) return undefined;
  const accel = numAttr(ctn, "accel", 0);
  const decel = numAttr(ctn, "decel", 0);
  if (accel > 0 && decel > 0) return "cubic-bezier(0.45, 0, 0.55, 1)";
  if (accel > 0) return "cubic-bezier(0.55, 0.05, 0.85, 0.25)";
  if (decel > 0) return "cubic-bezier(0.22, 1, 0.36, 1)";
  return undefined;
}

function parseOoxmlTiming(
  slideXml: Document,
  spidToNodeIds: Map<string, string[]>,
  nodesById: Map<string, WhiteboardNode>,
  slideW: number,
  slideH: number,
  theme: ThemeColors
): void {
  const timingEl = findDescendants(slideXml, "timing")[0];
  if (!timingEl) return;

  // Locate mainSeq (or first <p:seq>) inside <p:tnLst>
  const seqEls = findDescendants(timingEl, "seq");
  const mainSeq =
    seqEls.find((s) => attr(firstChild(s, "cTn"), "nodeType") === "mainSeq") ??
    seqEls[0] ??
    null;

  const rootContainers: Element[] = [];
  if (mainSeq) {
    const mainCtn = firstChild(mainSeq, "cTn");
    const mainChildren = firstChild(mainCtn, "childTnLst");
    if (mainChildren) rootContainers.push(...childElements(mainChildren));
  } else {
    const tnLst = firstChild(timingEl, "tnLst");
    if (tnLst) rootContainers.push(...childElements(tnLst));
  }
  if (rootContainers.length === 0) return;

  let currentClickStep = 0;
  let globalOrder = 0;

  const extractEffectFromPar = (
    effectPar: Element,
    inheritedTrigger: "onClick" | "withPrevious" | "afterPrevious",
    inheritedDelayMs: number
  ): void => {
    const ctn = firstChild(effectPar, "cTn");
    const rawClass = (attr(ctn, "presetClass") ?? "").toLowerCase();
    const presetId = numAttr(ctn, "presetID", 0);
    const presetSubtype = numAttr(ctn, "presetSubtype", 0);
    const localDelay = inheritedDelayMs + parseOoxmlDelayMs(ctn);

    // Inspect concrete animation behavior elements inside this effect container
    const animMotionEl = findDescendants(effectPar, "animMotion")[0] ?? null;
    const animScaleEl = findDescendants(effectPar, "animScale")[0] ?? null;
    const animRotEl = findDescendants(effectPar, "animRot")[0] ?? null;
    const animClrEl = findDescendants(effectPar, "animClr")[0] ?? null;
    const animEffectEl = findDescendants(effectPar, "animEffect")[0] ?? null;
    const animEls = findDescendants(effectPar, "anim");
    const setEls = findDescendants(effectPar, "set");

    // Collect every target <p:spTgt spid="..."/> inside this effect
    const spTgts = findDescendants(effectPar, "spTgt");
    if (spTgts.length === 0) return;
    const targetSpids = new Set<string>();
    let paragraphRange: [number, number] | undefined;
    for (const tgt of spTgts) {
      const spid = attr(tgt, "spid");
      if (spid) targetSpids.add(spid);
      if (!paragraphRange) {
        const pRg = findDescendants(tgt, "pRg")[0];
        if (pRg) {
          paragraphRange = [numAttr(pRg, "st", 0), numAttr(pRg, "end", 0)];
        }
      }
    }
    if (targetSpids.size === 0) return;

    // Resolve category & effect
    let category: WhiteboardAnimCategory | null = null;
    if (rawClass === "entr") category = "entrance";
    else if (rawClass === "exit") category = "exit";
    else if (rawClass === "emph") category = "emphasis";
    else if (rawClass === "path") category = "motion";
    else if (animMotionEl) category = "motion";
    else if (animScaleEl || animRotEl || animClrEl) category = "emphasis";
    else if (animEffectEl) {
      category = attr(animEffectEl, "transition") === "out" ? "exit" : "entrance";
    } else if (setEls.length > 0) {
      const toVal = attr(findDescendants(setEls[0], "strVal")[0], "val");
      if (toVal === "visible") category = "entrance";
      else if (toVal === "hidden") category = "exit";
    }
    if (!category) return;

    let effect: WhiteboardAnimEffect =
      presetId > 0
        ? mapPptxPresetToEffect(category, presetId)
        : animMotionEl
          ? "motionPath"
          : animScaleEl
            ? "growShrink"
            : animRotEl
              ? "spin"
              : animClrEl
                ? "colorPulse"
                : animEffectEl
                  ? "fade"
                  : "appear";

    // Refine wipe/fade/dissolve/blinds/wheel/split/diamond/circle from <p:animEffect filter="..."/>
    let direction = mapPresetSubtypeDirection(presetSubtype);
    if (animEffectEl) {
      const filterRaw = (attr(animEffectEl, "filter") ?? "").toLowerCase();
      if (filterRaw.startsWith("wipe")) {
        effect = "wipe";
        if (filterRaw.includes("left")) direction = "left";
        else if (filterRaw.includes("right")) direction = "right";
        else if (filterRaw.includes("down")) direction = "down";
        else if (filterRaw.includes("up")) direction = "up";
      } else if (filterRaw.startsWith("fade")) {
        effect = "fade";
      } else if (filterRaw.startsWith("dissolve")) {
        effect = "dissolve";
      } else if (filterRaw.startsWith("blinds") || filterRaw.startsWith("strips") || filterRaw.startsWith("checkerboard")) {
        effect = "blinds";
      } else if (filterRaw.startsWith("wheel") || filterRaw.startsWith("wedge")) {
        effect = "wheel";
      } else if (filterRaw.startsWith("circle") || filterRaw.startsWith("plus")) {
        effect = "circle";
      } else if (filterRaw.startsWith("diamond")) {
        effect = "diamond";
      } else if (filterRaw.startsWith("barn") || filterRaw.startsWith("split")) {
        effect = "split";
        if (filterRaw.includes("vertical")) direction = "vertical";
        else if (filterRaw.includes("horizontal")) direction = "horizontal";
      }
    }

    // Duration: check concrete behavior cTn first, then effect wrapper cTn
    let durationMs = 0;
    const behaviorCtns = [animMotionEl, animScaleEl, animRotEl, animClrEl, animEffectEl, ...animEls]
      .filter((x): x is Element => Boolean(x))
      .map((x) => firstChild(firstChild(x, "cBhvr"), "cTn"));
    for (const bCtn of behaviorCtns) {
      const d = parseOoxmlDurationMs(bCtn, 0);
      if (d > durationMs) durationMs = d;
    }
    if (durationMs <= 0) {
      durationMs = parseOoxmlDurationMs(ctn, effect === "appear" ? 40 : 500);
    }

    // Repeat & autoReverse
    const repeatRaw = attr(ctn, "repeatCount") ?? behaviorCtns.map((c) => attr(c, "repeatCount")).find(Boolean) ?? null;
    let repeatCount: number | "indefinite" | undefined;
    if (repeatRaw === "indefinite") {
      repeatCount = "indefinite";
    } else if (repeatRaw) {
      const parsed = Number(repeatRaw);
      if (Number.isFinite(parsed) && parsed > 0) {
        // OOXML stores repeatCount in 1/1000ths (e.g. 2000 = 2x, 3000 = 3x)
        repeatCount = parsed >= 100 ? Math.max(1, Math.round(parsed / 1000)) : parsed;
      }
    }
    const autoReverse =
      attr(ctn, "autoRev") === "1" ||
      attr(ctn, "autoRev") === "true" ||
      behaviorCtns.some((c) => attr(c, "autoRev") === "1" || attr(c, "autoRev") === "true") ||
      undefined;

    const easing = parseOoxmlEasing(ctn) ?? behaviorCtns.map(parseOoxmlEasing).find(Boolean);

    // Quantitative payloads
    let scaleByX: number | undefined;
    let scaleByY: number | undefined;
    if (animScaleEl) {
      const byEl = firstChild(animScaleEl, "by");
      const toEl = firstChild(animScaleEl, "to");
      if (byEl) {
        scaleByX = Math.max(0.05, numAttr(byEl, "x", 125000) / 100000);
        scaleByY = Math.max(0.05, numAttr(byEl, "y", 125000) / 100000);
      } else if (toEl) {
        scaleByX = Math.max(0.05, numAttr(toEl, "x", 125000) / 100000);
        scaleByY = Math.max(0.05, numAttr(toEl, "y", 125000) / 100000);
      }
      if (category === "emphasis") effect = "growShrink";
    }

    let rotateByDeg: number | undefined;
    if (animRotEl) {
      const byRaw = numAttr(animRotEl, "by", 21600000);
      rotateByDeg = Math.round(byRaw / 60000);
      if (category === "emphasis") effect = "spin";
    }

    let colorTo: string | undefined;
    if (animClrEl) {
      const toEl = firstChild(animClrEl, "to");
      const resolved = extractColorFromFillParent(toEl, theme);
      if (resolved) colorTo = resolved.color;
    }

    let opacityTo: number | undefined;
    for (const aEl of animEls) {
      const attrNames = findDescendants(aEl, "attrName").map((n) => (n.textContent ?? "").trim().toLowerCase());
      if (attrNames.some((n) => n.includes("opacity"))) {
        const tavs = findDescendants(aEl, "tav");
        const lastTav = tavs[tavs.length - 1];
        const flt = findDescendants(lastTav, "fltVal")[0];
        const str = findDescendants(lastTav, "strVal")[0];
        const rawOp = flt ? numAttr(flt, "val", 0.5) : str ? Number(attr(str, "val")) : NaN;
        if (Number.isFinite(rawOp)) {
          opacityTo = rawOp > 1 ? Math.max(0.05, Math.min(1, rawOp / 100)) : Math.max(0.05, Math.min(1, rawOp));
          if (category === "emphasis") effect = "transparency";
        }
      }
    }

    let motionPath: { dx: number; dy: number }[] | undefined;
    if (animMotionEl) {
      const pathStr = attr(animMotionEl, "path");
      if (pathStr) {
        motionPath = sampleOoxmlMotionPath(pathStr, slideW, slideH);
      }
      if (!motionPath) {
        const byEl = firstChild(animMotionEl, "by");
        if (byEl) {
          const dx = Math.round((numAttr(byEl, "x", 0) / 100000) * slideW * 10) / 10;
          const dy = Math.round((numAttr(byEl, "y", 0) / 100000) * slideH * 10) / 10;
          if (dx !== 0 || dy !== 0) motionPath = [{ dx: 0, dy: 0 }, { dx, dy }];
        }
      }
    }

    const order = globalOrder++;
    for (const spid of targetSpids) {
      const nodeIds = spidToNodeIds.get(spid);
      if (!nodeIds || nodeIds.length === 0) continue;
      for (const nodeId of nodeIds) {
        const targetNode = nodesById.get(nodeId);
        if (!targetNode) continue;
        const anim: WhiteboardNodeAnimation = {
          id: crypto.randomUUID(),
          category,
          effect,
          direction,
          trigger: inheritedTrigger,
          clickStep: currentClickStep,
          order,
          delayMs: localDelay,
          durationMs,
          repeatCount,
          autoReverse,
          easing,
          scaleByX,
          scaleByY,
          rotateByDeg,
          opacityTo,
          colorTo,
          motionPath,
          presetId: presetId || undefined,
          presetSubtype: presetSubtype || undefined,
          paragraphRange,
        };
        if (!targetNode.animations) targetNode.animations = [anim];
        else targetNode.animations.push(anim);
      }
    }
  };

  // Recursively traverse timing groups to accurately capture click steps, withEffect, afterEffect,
  // and nested compound animations.
  const walkTimingNode = (
    el: Element,
    inheritedTrigger: "onClick" | "withPrevious" | "afterPrevious",
    inheritedDelayMs: number
  ): void => {
    const tag = localName(el);
    if (tag !== "par" && tag !== "seq") return;
    const ctn = firstChild(el, "cTn");
    const nodeType = (attr(ctn, "nodeType") ?? "").toLowerCase();
    const presetClass = (attr(ctn, "presetClass") ?? "").toLowerCase();
    const myDelay = inheritedDelayMs + parseOoxmlDelayMs(ctn);

    let nextTrigger = inheritedTrigger;
    if (nodeType === "clickeffect") {
      currentClickStep += 1;
      nextTrigger = "onClick";
    } else if (nodeType === "witheffect") {
      nextTrigger = "withPrevious";
    } else if (nodeType === "aftereffect") {
      nextTrigger = "afterPrevious";
    }

    // If this <p:par> directly carries a presetClass (entr/emph/exit/path), extract it as an effect!
    if (presetClass === "entr" || presetClass === "exit" || presetClass === "emph" || presetClass === "path") {
      extractEffectFromPar(el, nextTrigger, inheritedDelayMs);
      return;
    }

    const childLst = firstChild(ctn, "childTnLst");
    if (!childLst) return;
    const children = childElements(childLst);

    // Check if this <p:par> directly holds raw behavior nodes (custom non-preset animation)
    const hasDirectBehavior = children.some((c) => {
      const n = localName(c);
      return n === "animMotion" || n === "animScale" || n === "animRot" || n === "animClr" || n === "animEffect" || n === "anim";
    });
    if (hasDirectBehavior) {
      extractEffectFromPar(el, nextTrigger, inheritedDelayMs);
      return;
    }

    for (const ch of children) {
      walkTimingNode(ch, nextTrigger, myDelay);
    }
  };

  for (const container of rootContainers) {
    walkTimingNode(container, "withPrevious", 0);
  }
}

function extractFillAndStroke(
  spPr: Element | null,
  theme: ThemeColors,
  pxPerEmu: number
): {
  fillColor: string | null;
  fillOpacity?: number;
  fillType?: WhiteboardFillType;
  fillGradientStops?: WhiteboardGradientStop[];
  fillGradientAngle?: number;
  strokeColor: string;
  strokeWidth: number;
  strokeStyle: "solid" | "dashed" | "dotted";
  strokeOpacity?: number;
} {
  let fillColor: string | null = null;
  let fillOpacity: number | undefined;
  let fillType: WhiteboardFillType | undefined;
  let fillGradientStops: WhiteboardGradientStop[] | undefined;
  let fillGradientAngle: number | undefined;
  let strokeColor = "#1f2937";
  let strokeWidth = 0;
  let strokeStyle: "solid" | "dashed" | "dotted" = "solid";
  let strokeOpacity: number | undefined;

  if (spPr) {
    const noFill = firstChild(spPr, "noFill");
    if (!noFill) {
      const solidFill = firstChild(spPr, "solidFill");
      if (solidFill) {
        const col = extractColorFromFillParent(solidFill, theme);
        if (col) {
          fillColor = col.color;
          fillOpacity = col.alpha;
        }
      } else {
        const gradFill = firstChild(spPr, "gradFill");
        if (gradFill) {
          const parsedGrad = parseOoxmlGradFill(gradFill, theme);
          if (parsedGrad) {
            fillColor = parsedGrad.fillColor;
            fillOpacity = parsedGrad.fillOpacity;
            if (parsedGrad.fillType === "linear" || parsedGrad.fillType === "radial") {
              fillType = parsedGrad.fillType;
              fillGradientStops = parsedGrad.fillGradientStops;
              fillGradientAngle = parsedGrad.fillGradientAngle;
            }
          }
        }
      }
    }

    const ln = firstChild(spPr, "ln");
    if (ln && !firstChild(ln, "noFill")) {
      const lnFill = firstChild(ln, "solidFill");
      const col = extractColorFromFillParent(lnFill, theme);
      if (col) {
        strokeColor = col.color;
        strokeOpacity = col.alpha;
        const wEmu = numAttr(ln, "w", EMU_PER_PT);
        strokeWidth = Math.max(0.5, Math.min(16, Math.round(wEmu * pxPerEmu * 10) / 10));
      }
      const prstDash = firstChild(ln, "prstDash");
      const dashVal = attr(prstDash, "val") ?? "";
      if (dashVal.includes("dot") && !dashVal.includes("dash")) strokeStyle = "dotted";
      else if (dashVal && dashVal !== "solid") strokeStyle = "dashed";
    }
  }

  return {
    fillColor,
    fillOpacity,
    fillType,
    fillGradientStops,
    fillGradientAngle,
    strokeColor,
    strokeWidth,
    strokeStyle,
    strokeOpacity,
  };
}

/**
 * Parses a PowerPoint `.pptx` file into native, editable Whiteboard slides (frames, shapes,
 * text boxes, connectors, images, tables, and optional speaker notes).
 */
export async function importPptxSlides(
  bytes: ArrayBuffer | Uint8Array,
  options: PptxImportOptions = {}
): Promise<ImportedSlideDeck> {
  const zip = await JSZip.loadAsync(bytes);

  // 1. Parse theme colors
  const themeEntry =
    zip.file("ppt/theme/theme1.xml") ??
    Object.values(zip.files).find((f) => /^ppt\/theme\/theme\d+\.xml$/i.test(f.name));
  const themeColors = themeEntry ? parseThemeColors(parseXml(await themeEntry.async("string"))) : { ...DEFAULT_THEME_COLORS };

  // 2. Parse presentation.xml for slide dimensions & ordered slide list
  let slideCx = DEFAULT_SLIDE_CX;
  let slideCy = DEFAULT_SLIDE_CY;
  const slidePaths: string[] = [];

  const presEntry = zip.file("ppt/presentation.xml");
  if (presEntry) {
    const presDoc = parseXml(await presEntry.async("string"));
    const sldSz = findDescendants(presDoc, "sldSz")[0];
    if (sldSz) {
      const cx = numAttr(sldSz, "cx", 0);
      const cy = numAttr(sldSz, "cy", 0);
      if (cx > 0 && cy > 0) {
        slideCx = cx;
        slideCy = cy;
      }
    }
    const presRelsEntry = zip.file("ppt/_rels/presentation.xml.rels");
    const presRels = parseRels(presRelsEntry ? await presRelsEntry.async("string") : null);
    for (const sldId of findDescendants(presDoc, "sldId")) {
      const rId = attr(sldId, "id");
      if (rId && presRels.has(rId)) {
        slidePaths.push(resolveZipPath("ppt", presRels.get(rId)!.target));
      }
    }
  }

  // Fallback: enumerate ppt/slides/slideN.xml numerically
  if (slidePaths.length === 0) {
    const found = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml$/i.exec(a)?.[1] ?? 0);
        const nb = Number(/slide(\d+)\.xml$/i.exec(b)?.[1] ?? 0);
        return na - nb;
      });
    slidePaths.push(...found);
  }

  if (slidePaths.length === 0) {
    throw new Error("No slides were found inside this PowerPoint (.pptx) file.");
  }

  // Read optional slide master background fallback
  let masterBgColor = themeColors.bg1 || "#ffffff";
  const masterEntry = zip.file("ppt/slideMasters/slideMaster1.xml");
  if (masterEntry) {
    const masterDoc = parseXml(await masterEntry.async("string"));
    const bgPr = findDescendants(masterDoc, "bgPr")[0];
    const solid = firstChild(bgPr, "solidFill");
    const col = extractColorFromFillParent(solid, themeColors);
    if (col) masterBgColor = col.color;
  }

  const slideW = TARGET_SLIDE_WIDTH;
  const slideH = Math.max(240, Math.round((slideCy / slideCx) * slideW));
  const pxPerEmu = slideW / slideCx;
  // On a standard 16:9 widescreen slide (13.333 in = 960 pt), 1 pt maps to exactly 1.0 doc px.
  const pxPerPt = EMU_PER_PT * pxPerEmu;

  const rootTransform: CoordTransform = {
    mapX: (emuX) => emuX * pxPerEmu,
    mapY: (emuY) => emuY * pxPerEmu,
    mapW: (emuW) => emuW * pxPerEmu,
    mapH: (emuH) => emuH * pxPerEmu,
    scaleX: pxPerEmu,
    scaleY: pxPerEmu,
  };

  // Deduplicate saved media across slides (caching the in-flight Promise so concurrent reads share one save)
  const savedMediaCache = new Map<
    string,
    Promise<{ assetFileName: string; naturalWidth: number; naturalHeight: number } | null>
  >();

  function saveZipMedia(
    mediaPath: string
  ): Promise<{ assetFileName: string; naturalWidth: number; naturalHeight: number } | null> {
    if (!options.saveImage) return Promise.resolve(null);
    const existing = savedMediaCache.get(mediaPath);
    if (existing) return existing;
    const file = zip.file(mediaPath);
    if (!file) return Promise.resolve(null);
    const mime = mimeFromExt(mediaPath);
    if (!mime) return Promise.resolve(null);
    const task = (async () => {
      const data = await file.async("uint8array");
      return options.saveImage!(data, mime);
    })();
    savedMediaCache.set(mediaPath, task);
    return task;
  }

  // Pre-decompress all slide XMLs, slide rels, and notes XMLs in parallel (much faster than
  // sequential zip reads inside the slide loop) and warm-save unique referenced media concurrently.
  options.onProgress?.(0, slidePaths.length, `Reading ${slidePaths.length} slides…`);
  const preloadedSlides = await Promise.all(
    slidePaths.map(async (slidePath) => {
      const slideFile = zip.file(slidePath);
      if (!slideFile) return null;
      const baseDir = slidePath.slice(0, slidePath.lastIndexOf("/"));
      const fileName = slidePath.slice(slidePath.lastIndexOf("/") + 1);
      const relsEntry = zip.file(`${baseDir}/_rels/${fileName}.rels`);
      const [xmlText, relsText] = await Promise.all([
        slideFile.async("string"),
        relsEntry ? relsEntry.async("string") : Promise.resolve(null),
      ]);
      const slideRels = parseRels(relsText);
      let notesXmlText: string | null = null;
      if (options.includeSpeakerNotes) {
        for (const rel of slideRels.values()) {
          if (rel.type.toLowerCase().includes("notesslide")) {
            const notesPath = resolveZipPath(baseDir, rel.target);
            const notesEntry = zip.file(notesPath);
            if (notesEntry) notesXmlText = await notesEntry.async("string");
            break;
          }
        }
      }
      return { slidePath, baseDir, xmlText, slideRels, notesXmlText };
    })
  );

  // Warm-extract & save all unique images referenced by slides concurrently (pool of 6) so
  // image-heavy decks write assets in parallel instead of waiting one image at a time.
  if (options.saveImage) {
    const mediaPaths = new Set<string>();
    for (const item of preloadedSlides) {
      if (!item) continue;
      for (const rel of item.slideRels.values()) {
        if (rel.type.toLowerCase().includes("image")) {
          const mediaPath = resolveZipPath(item.baseDir, rel.target);
          if (zip.file(mediaPath) && mimeFromExt(mediaPath)) mediaPaths.add(mediaPath);
        }
      }
    }
    const queue = Array.from(mediaPaths);
    if (queue.length > 0) {
      const concurrency = Math.min(6, queue.length);
      let nextIdx = 0;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (nextIdx < queue.length) {
            const mp = queue[nextIdx++];
            await saveZipMedia(mp);
          }
        })
      );
    }
  }

  const slides: ImportedSlide[] = [];

  for (let sIdx = 0; sIdx < preloadedSlides.length; sIdx++) {
    const pre = preloadedSlides[sIdx];
    if (!pre) continue;
    options.onProgress?.(sIdx + 1, slidePaths.length, `Importing slide ${sIdx + 1} of ${slidePaths.length}…`);
    if (sIdx > 0 && sIdx % 8 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const slideXml = parseXml(pre.xmlText);
    const baseDir = pre.baseDir;
    const slideRels = pre.slideRels;

    // Resolve slide background color / gradient / image
    let slideBgColor = masterBgColor;
    let slideBgGradient: {
      fillType: WhiteboardFillType;
      fillGradientStops?: WhiteboardGradientStop[];
      fillGradientAngle?: number;
    } | null = null;
    let slideBgImagePath: string | null = null;
    const bgEl = findDescendants(slideXml, "bg")[0];
    if (bgEl) {
      const bgPr = firstChild(bgEl, "bgPr");
      const bgRef = firstChild(bgEl, "bgRef");
      const solid = firstChild(bgPr, "solidFill");
      const grad = firstChild(bgPr, "gradFill");
      const blipFill = firstChild(bgPr, "blipFill");
      if (solid) {
        const col = extractColorFromFillParent(solid, themeColors);
        if (col) slideBgColor = col.color;
      } else if (grad) {
        const parsedBgGrad = parseOoxmlGradFill(grad, themeColors);
        if (parsedBgGrad) {
          slideBgColor = parsedBgGrad.fillColor;
          if (parsedBgGrad.fillType === "linear") {
            slideBgGradient = {
              fillType: "linear",
              fillGradientStops: parsedBgGrad.fillGradientStops,
              fillGradientAngle: parsedBgGrad.fillGradientAngle,
            };
          }
        }
      } else if (bgRef) {
        const col = extractColorFromFillParent(bgRef, themeColors);
        if (col) slideBgColor = col.color;
      }
      if (blipFill) {
        const blip = firstChild(blipFill, "blip");
        const rId = attr(blip, "embed");
        if (rId && slideRels.has(rId)) {
          slideBgImagePath = resolveZipPath(baseDir, slideRels.get(rId)!.target);
        }
      }
    }

    const slideNodes: WhiteboardNode[] = [];
    const slideEdges: WhiteboardEdge[] = [];
    const spidToNodeIds = new Map<string, string[]>();
    let detectedTitle = "";

    const registerSpid = (spids: string[], nodeId: string) => {
      for (const sid of spids) {
        if (!sid) continue;
        const list = spidToNodeIds.get(sid);
        if (list) list.push(nodeId);
        else spidToNodeIds.set(sid, [nodeId]);
      }
    };

    const slideTransition = parseOoxmlSlideTransition(slideXml);

    // Slide Containment Frame (Artboard) — anchored strictly at top-left (0, 0)
    const frameNode = makeSlideNode("artboard", 0, 0, slideW, slideH, {
      fillColor: slideBgColor,
      ...(slideBgGradient ?? {}),
      strokeColor: isDarkHex(slideBgColor) ? "#334155" : "#cbd5e1",
      strokeWidth: 1.5,
      cornerRadius: 6,
      text: `Slide ${sIdx + 1}`,
      slideTransition,
    });
    slideNodes.push(frameNode);

    if (slideBgImagePath) {
      const savedBg = await saveZipMedia(slideBgImagePath);
      if (savedBg) {
        const bgImgNode = makeSlideNode("image", 0, 0, slideW, slideH, {
          assetFileName: savedBg.assetFileName,
          naturalWidth: savedBg.naturalWidth,
          naturalHeight: savedBg.naturalHeight,
          imageFit: "cover",
          strokeWidth: 0,
          fillColor: null,
          locked: true,
        });
        slideNodes.push(bgImgNode);
      }
    }

    const spTree = findDescendants(slideXml, "spTree")[0];

    async function processElement(el: Element, tr: CoordTransform, groupSpids: string[] = []): Promise<void> {
      const tag = localName(el);

      if (tag === "AlternateContent") {
        for (const unwrapped of unwrapAlternateContent(el)) {
          await processElement(unwrapped, tr, groupSpids);
        }
        return;
      }

      if (tag === "grpSp") {
        const grpNv = firstChild(firstChild(el, "nvGrpSpPr"), "cNvPr");
        const grpId = attr(grpNv, "id");
        const nextGroupSpids = grpId ? [...groupSpids, grpId] : groupSpids;
        const grpSpPr = firstChild(el, "grpSpPr");
        const xfrm = firstChild(grpSpPr, "xfrm");
        const off = firstChild(xfrm, "off");
        const ext = firstChild(xfrm, "ext");
        const chOff = firstChild(xfrm, "chOff");
        const chExt = firstChild(xfrm, "chExt");
        if (off && ext && chOff && chExt) {
          const ox = numAttr(off, "x", 0);
          const oy = numAttr(off, "y", 0);
          const ex = Math.max(1, numAttr(ext, "cx", 1));
          const ey = Math.max(1, numAttr(ext, "cy", 1));
          const cox = numAttr(chOff, "x", 0);
          const coy = numAttr(chOff, "y", 0);
          const cex = Math.max(1, numAttr(chExt, "cx", ex));
          const cey = Math.max(1, numAttr(chExt, "cy", ey));
          const sx = ex / cex;
          const sy = ey / cey;
          const childTr: CoordTransform = {
            mapX: (x) => tr.mapX(ox + (x - cox) * sx),
            mapY: (y) => tr.mapY(oy + (y - coy) * sy),
            mapW: (w) => tr.mapW(w * sx),
            mapH: (h) => tr.mapH(h * sy),
            scaleX: tr.scaleX * sx,
            scaleY: tr.scaleY * sy,
          };
          await processTree(el, childTr, nextGroupSpids);
        } else {
          await processTree(el, tr, nextGroupSpids);
        }
        return;
      }

      if (tag === "sp") {
        const nvSpPr = firstChild(el, "nvSpPr");
        const cNvPr = firstChild(nvSpPr, "cNvPr");
        const spid = attr(cNvPr, "id");
        const mySpids = spid ? [...groupSpids, spid] : groupSpids;
        const nvPr = firstChild(nvSpPr, "nvPr");
        const ph = firstChild(nvPr, "ph");
        const phType = attr(ph, "type");
        const spPr = firstChild(el, "spPr");
        const xfrm = parseXfrm(firstChild(spPr, "xfrm"));

        // Placeholder boxes sometimes omit xfrm and inherit standard title/body positions
        let bx = 0;
        let by = 0;
        let bw = 0;
        let bh = 0;
        if (xfrm && (xfrm.w > 0 || xfrm.h > 0)) {
          bx = tr.mapX(xfrm.x);
          by = tr.mapY(xfrm.y);
          bw = Math.max(1, tr.mapW(xfrm.w));
          bh = Math.max(1, tr.mapH(xfrm.h));
        } else if (phType === "title" || phType === "ctrTitle") {
          bx = 56;
          by = phType === "ctrTitle" ? Math.round(slideH * 0.3) : 34;
          bw = slideW - 112;
          bh = 76;
        } else if (phType === "subTitle") {
          bx = 96;
          by = Math.round(slideH * 0.5);
          bw = slideW - 192;
          bh = 68;
        } else if (phType === "body" || phType === "obj") {
          bx = 56;
          by = 128;
          bw = slideW - 112;
          bh = slideH - 168;
        } else {
          return;
        }

        const prstGeom = firstChild(spPr, "prstGeom");
        const prst = attr(prstGeom, "prst");
        const txBody = firstChild(el, "txBody");
        const pStyle = firstChild(el, "style");
        const fontRef = firstChild(pStyle, "fontRef");
        const fontRefColor = extractColorFromFillParent(fontRef, themeColors)?.color;
        const textInfo = extractTxBody(txBody, themeColors, pxPerPt, pxPerEmu, phType, fontRefColor);
        const style = extractFillAndStroke(spPr, themeColors, pxPerEmu);
        const effects = parseOoxmlEffects(spPr, themeColors, pxPerEmu);

        // Check shape-level style reference (<p:style><a:fillRef>/<a:lnRef>) for themed shapes
        if (pStyle && !firstChild(spPr, "noFill") && !style.fillColor && !phType) {
          const fillRef = firstChild(pStyle, "fillRef");
          if (fillRef && numAttr(fillRef, "idx", 0) > 0) {
            const col = extractColorFromFillParent(fillRef, themeColors);
            if (col) style.fillColor = col.color;
          }
        }
        if (pStyle && style.strokeWidth === 0 && !phType && !firstChild(firstChild(spPr, "ln"), "noFill")) {
          const lnRef = firstChild(pStyle, "lnRef");
          if (lnRef && numAttr(lnRef, "idx", 0) > 0) {
            const col = extractColorFromFillParent(lnRef, themeColors);
            if (col) {
              style.strokeColor = col.color;
              style.strokeWidth = 1.5;
            }
          }
        }

        if ((phType === "title" || phType === "ctrTitle") && textInfo.text && !detectedTitle) {
          detectedTitle = textInfo.text.split("\n")[0].slice(0, 48);
        }

        // Skip invisible empty placeholders (e.g. empty slide number/footer slots)
        if (!textInfo.text && !style.fillColor && style.strokeWidth === 0) return;

        const isPureText =
          Boolean(textInfo.text) &&
          !style.fillColor &&
          style.strokeWidth === 0 &&
          (!prst || prst === "rect" || prst === "roundRect");

        const effectiveBg = style.fillColor ?? slideBgColor;
        const fontColor =
          textInfo.fontColor ?? (isDarkHex(effectiveBg) ? "#f8fafc" : "#111827");

        if (isPureText && textInfo.pureEquationLatex) {
          const eqNode = makeSlideNode("equation", bx, by, bw, bh, {
            ...effects,
            text: textInfo.pureEquationLatex,
            fontSize: textInfo.fontSize,
            fontColor,
            textAlign: textInfo.textAlign,
            verticalAlign: textInfo.verticalAlign,
            fillColor: null,
            strokeWidth: 0,
            rotation: xfrm?.rot ? xfrm.rot : undefined,
          });
          slideNodes.push(eqNode);
          registerSpid(mySpids, eqNode.id);
        } else if (isPureText) {
          const textNode = makeSlideNode("text", bx, by, bw, bh, {
            ...effects,
            text: textInfo.text,
            textRuns: textInfo.textRuns,
            fontSize: textInfo.fontSize,
            fontFamily: textInfo.fontFamily ?? "'Inter', system-ui, sans-serif",
            fontColor,
            fontWeight: textInfo.fontWeight,
            fontStyle: textInfo.fontStyle,
            textDecoration: textInfo.textDecoration,
            textAlign: textInfo.textAlign,
            verticalAlign: textInfo.verticalAlign,
            textPaddingX: textInfo.textPaddingX,
            textPaddingY: textInfo.textPaddingY,
            lineHeight: textInfo.lineHeight,
            paragraphSpacing: textInfo.paragraphSpacing,
            rotation: xfrm?.rot ? xfrm.rot : undefined,
          });
          slideNodes.push(textNode);
          registerSpid(mySpids, textNode.id);
        } else {
          const mapped = mapOoxmlShapePreset(prst, prstGeom, bw, bh);
          const node = makeSlideNode(mapped.shapeType, bx, by, bw, bh, {
            ...mapped.overrides,
            ...effects,
            fillColor: style.fillColor,
            fillOpacity: style.fillOpacity,
            fillType: style.fillType,
            fillGradientStops: style.fillGradientStops,
            fillGradientAngle: style.fillGradientAngle,
            strokeColor: style.strokeColor,
            strokeWidth: style.strokeWidth,
            strokeStyle: style.strokeStyle,
            strokeOpacity: style.strokeOpacity,
            text: textInfo.text,
            textRuns: textInfo.textRuns,
            fontSize: textInfo.fontSize,
            fontFamily: textInfo.fontFamily ?? "'Inter', system-ui, sans-serif",
            fontColor,
            fontWeight: textInfo.fontWeight,
            fontStyle: textInfo.fontStyle,
            textDecoration: textInfo.textDecoration,
            textAlign: textInfo.textAlign,
            verticalAlign: textInfo.text ? textInfo.verticalAlign : "middle",
            textPaddingX: textInfo.text ? textInfo.textPaddingX : undefined,
            textPaddingY: textInfo.text ? textInfo.textPaddingY : undefined,
            lineHeight: textInfo.text ? textInfo.lineHeight : undefined,
            paragraphSpacing: textInfo.text ? textInfo.paragraphSpacing : undefined,
            rotation: xfrm?.rot ? xfrm.rot : undefined,
            flipHorizontal: xfrm?.flipH || undefined,
            flipVertical: xfrm?.flipV || undefined,
          });
          slideNodes.push(node);
          registerSpid(mySpids, node.id);
        }
        return;
      }

      if (tag === "cxnSp") {
        const spPr = firstChild(el, "spPr");
        const xfrm = parseXfrm(firstChild(spPr, "xfrm"));
        if (!xfrm) return;
        const x1 = tr.mapX(xfrm.flipH ? xfrm.x + xfrm.w : xfrm.x);
        const y1 = tr.mapY(xfrm.flipV ? xfrm.y + xfrm.h : xfrm.y);
        const x2 = tr.mapX(xfrm.flipH ? xfrm.x : xfrm.x + xfrm.w);
        const y2 = tr.mapY(xfrm.flipV ? xfrm.y : xfrm.y + xfrm.h);
        const style = extractFillAndStroke(spPr, themeColors, pxPerEmu);
        const effects = parseOoxmlEffects(spPr, themeColors, pxPerEmu);
        const ln = firstChild(spPr, "ln");
        const headEnd = firstChild(ln, "headEnd");
        const tailEnd = firstChild(ln, "tailEnd");
        const edge: WhiteboardEdge = {
          ...createDefaultWhiteboardEdge(
            crypto.randomUUID(),
            { x: Math.round(x1), y: Math.round(y1) },
            { x: Math.round(x2), y: Math.round(y2) }
          ),
          strokeColor: style.strokeColor || (isDarkHex(slideBgColor) ? "#e2e8f0" : "#374151"),
          strokeWidth: Math.max(1, style.strokeWidth || 1.5),
          strokeStyle: style.strokeStyle,
          shadowEnabled: effects.shadowEnabled,
          shadowColor: effects.shadowColor,
          shadowOpacity: effects.shadowOpacity,
          shadowBlur: effects.shadowBlur,
          shadowOffsetX: effects.shadowOffsetX,
          shadowOffsetY: effects.shadowOffsetY,
          startArrowType: mapOoxmlArrowhead(attr(headEnd, "type")),
          endArrowType: mapOoxmlArrowhead(attr(tailEnd, "type")),
          routing: "straight",
        };
        slideEdges.push(edge);
        return;
      }

      if (tag === "pic") {
        const cNvPr = firstChild(firstChild(el, "nvPicPr"), "cNvPr");
        const spid = attr(cNvPr, "id");
        const mySpids = spid ? [...groupSpids, spid] : groupSpids;
        const spPr = firstChild(el, "spPr");
        const xfrm = parseXfrm(firstChild(spPr, "xfrm"));
        const blipFill = firstChild(el, "blipFill");
        const blip = firstChild(blipFill, "blip");
        const rId = attr(blip, "embed");
        if (!xfrm || !rId || !slideRels.has(rId)) return;
        const mediaPath = resolveZipPath(baseDir, slideRels.get(rId)!.target);
        const saved = await saveZipMedia(mediaPath);
        if (!saved) return;
        const cropFields = parseOoxmlImageCrop(blipFill);
        const hasCrop = Object.keys(cropFields).length > 0;
        const effects = parseOoxmlEffects(spPr, themeColors, pxPerEmu);
        const imgNode = makeSlideNode(
          "image",
          tr.mapX(xfrm.x),
          tr.mapY(xfrm.y),
          Math.max(4, tr.mapW(xfrm.w)),
          Math.max(4, tr.mapH(xfrm.h)),
          {
            ...effects,
            assetFileName: saved.assetFileName,
            naturalWidth: saved.naturalWidth,
            naturalHeight: saved.naturalHeight,
            imageFit: hasCrop ? "cover" : "fill",
            ...cropFields,
            fillColor: null,
            strokeWidth: 0,
            rotation: xfrm.rot ? xfrm.rot : undefined,
            flipHorizontal: xfrm.flipH || undefined,
            flipVertical: xfrm.flipV || undefined,
          }
        );
        slideNodes.push(imgNode);
        registerSpid(mySpids, imgNode.id);
        return;
      }

      if (tag === "graphicFrame") {
        const cNvPr = firstChild(firstChild(el, "nvGraphicFramePr"), "cNvPr");
        const spid = attr(cNvPr, "id");
        const mySpids = spid ? [...groupSpids, spid] : groupSpids;
        const tbl = findDescendants(el, "tbl")[0];
        const xfrm = parseXfrm(firstChild(el, "xfrm"));
        if (!tbl || !xfrm) return;
        const tblPr = firstChild(tbl, "tblPr");
        const firstRowFlag = attr(tblPr, "firstRow");
        const bandRowFlag = attr(tblPr, "bandRow");
        const tableHeaderRow = firstRowFlag !== "0" && firstRowFlag !== "false";
        const tableBandedRows = bandRowFlag === "1" || bandRowFlag === "true";

        const gridCols = findDescendants(tbl, "gridCol");
        const rows = childElements(tbl, "tr");
        if (rows.length === 0) return;

        const colCount = Math.max(1, gridCols.length || childElements(rows[0], "tc").length);
        const rowCount = rows.length;
        const cellText: string[][] = [];
        const cellFill: (string | null)[][] = [];
        const cellBorders: TableCellBorders[][] = [];
        const cellAlign: ("left" | "center" | "right" | null)[][] = [];
        const cellTextColor: (string | null)[][] = [];
        const cellBold: (boolean | null)[][] = [];
        const cellRuns: (WhiteboardTextRun[] | null)[][] = [];
        const mergedCells: TableMergedCell[] = [];

        let hasAnyExplicitBorder = false;
        let hasAnyCellFill = false;
        let hasAnyCellRuns = false;
        let hasAnyCellAlign = false;
        let hasAnyCellColor = false;
        let hasAnyCellBold = false;
        const cellFontSizes: number[] = [];
        let firstCellFontColor: string | undefined;

        const parseCellLine = (
          lnEl: Element | null
        ): { style: TableBorderStyle; color?: string; width?: number } | null => {
          if (!lnEl) return null;
          if (firstChild(lnEl, "noFill")) return { style: "none" };
          const col = extractColorFromFillParent(firstChild(lnEl, "solidFill"), themeColors);
          if (!col) return { style: "none" };
          const wEmu = numAttr(lnEl, "w", EMU_PER_PT);
          const width = Math.max(0.5, Math.min(6, Math.round(wEmu * pxPerEmu * 10) / 10));
          const prstDash = attr(firstChild(lnEl, "prstDash"), "val") ?? "";
          let style: TableBorderStyle = "solid";
          if (prstDash.includes("dot") && !prstDash.includes("dash")) style = "dotted";
          else if (prstDash && prstDash !== "solid") style = "dashed";
          return { style, color: col.color, width };
        };

        for (let r = 0; r < rowCount; r++) {
          const trEl = rows[r];
          const cells = childElements(trEl, "tc");
          const tRow: string[] = [];
          const fRow: (string | null)[] = [];
          const bRow: TableCellBorders[] = [];
          const aRow: ("left" | "center" | "right" | null)[] = [];
          const cRow: (string | null)[] = [];
          const boldRow: (boolean | null)[] = [];
          const runsRow: (WhiteboardTextRun[] | null)[] = [];

          for (let c = 0; c < colCount; c++) {
            const tc = cells[c];
            const isHMerge = attr(tc, "hMerge") === "1" || attr(tc, "hMerge") === "true";
            const isVMerge = attr(tc, "vMerge") === "1" || attr(tc, "vMerge") === "true";
            const gridSpan = Math.max(1, numAttr(tc, "gridSpan", 1));
            const rowSpan = Math.max(1, numAttr(tc, "rowSpan", 1));
            if (!isHMerge && !isVMerge && (gridSpan > 1 || rowSpan > 1)) {
              mergedCells.push({ row: r, col: c, rowSpan, colSpan: gridSpan });
            }

            const tx = tc ? extractTxBody(firstChild(tc, "txBody"), themeColors, pxPerPt, pxPerEmu, null) : null;
            tRow.push(tx?.text ?? "");
            if (tx && tx.text) {
              cellFontSizes.push(tx.fontSize);
              if (!firstCellFontColor && tx.fontColor) firstCellFontColor = tx.fontColor;
            }
            if (tx?.textRuns && tx.textRuns.length > 0) {
              runsRow.push(tx.textRuns);
              hasAnyCellRuns = true;
            } else {
              runsRow.push(null);
            }
            if (tx?.textAlign) {
              aRow.push(tx.textAlign);
              hasAnyCellAlign = true;
            } else {
              aRow.push(null);
            }
            if (tx?.fontColor) {
              cRow.push(tx.fontColor);
              hasAnyCellColor = true;
            } else {
              cRow.push(null);
            }
            if (tx && tx.text) {
              const isCellBold = tx.fontWeight === "bold";
              boldRow.push(isCellBold);
              hasAnyCellBold = true;
            } else {
              boldRow.push(null);
            }

            const tcPr = tc ? firstChild(tc, "tcPr") : null;
            const solid = firstChild(tcPr, "solidFill");
            const col = extractColorFromFillParent(solid, themeColors);
            if (col?.color) hasAnyCellFill = true;
            fRow.push(col?.color ?? null);

            const borderObj: TableCellBorders = {};
            const lnT = parseCellLine(firstChild(tcPr, "lnT"));
            const lnR = parseCellLine(firstChild(tcPr, "lnR"));
            const lnB = parseCellLine(firstChild(tcPr, "lnB"));
            const lnL = parseCellLine(firstChild(tcPr, "lnL"));
            if (lnT) {
              hasAnyExplicitBorder = true;
              borderObj.top = lnT.style;
              if (lnT.color) borderObj.topColor = lnT.color;
              if (lnT.width) borderObj.topWidth = lnT.width;
            }
            if (lnR) {
              hasAnyExplicitBorder = true;
              borderObj.right = lnR.style;
              if (lnR.color) borderObj.rightColor = lnR.color;
              if (lnR.width) borderObj.rightWidth = lnR.width;
            }
            if (lnB) {
              hasAnyExplicitBorder = true;
              borderObj.bottom = lnB.style;
              if (lnB.color) borderObj.bottomColor = lnB.color;
              if (lnB.width) borderObj.bottomWidth = lnB.width;
            }
            if (lnL) {
              hasAnyExplicitBorder = true;
              borderObj.left = lnL.style;
              if (lnL.color) borderObj.leftColor = lnL.color;
              if (lnL.width) borderObj.leftWidth = lnL.width;
            }
            bRow.push(borderObj);
          }

          cellText.push(tRow);
          cellFill.push(fRow);
          cellBorders.push(bRow);
          cellAlign.push(aRow);
          cellTextColor.push(cRow);
          cellBold.push(boldRow);
          cellRuns.push(runsRow);
        }

        const colWidthsRaw = gridCols.map((gc) => Math.max(1, numAttr(gc, "w", 1)));
        const totalColW = colWidthsRaw.reduce((a, b) => a + b, 0);
        const tableColWidths =
          colWidthsRaw.length === colCount && totalColW > 0
            ? colWidthsRaw.map((v) => v / totalColW)
            : undefined;

        const rowHeightsRaw = rows.map((trEl) => Math.max(1, numAttr(trEl, "h", 1)));
        const totalRowH = rowHeightsRaw.reduce((a, b) => a + b, 0);
        const tableRowHeights =
          rowHeightsRaw.length === rowCount && totalRowH > 0
            ? rowHeightsRaw.map((v) => v / totalRowH)
            : undefined;

        // Median cell font size (fallback 12px) so PPTX tables match PowerPoint's compact sizing.
        const sortedSizes = [...cellFontSizes].sort((a, b) => a - b);
        const tableFontSize =
          sortedSizes.length > 0 ? sortedSizes[Math.floor(sortedSizes.length / 2)] : 12;

        // PowerPoint tables default to hairline white/light dividers (NOT thick 2px black boxes).
        const defaultBorderColor = hasAnyCellFill ? "#ffffff" : "#e2e8f0";

        const tableNode = makeSlideNode(
          "table",
          tr.mapX(xfrm.x),
          tr.mapY(xfrm.y),
          Math.max(80, tr.mapW(xfrm.w)),
          Math.max(36, tr.mapH(xfrm.h)),
          {
            tableRows: rowCount,
            tableCols: colCount,
            tableHeaderRow,
            tableBandedRows: tableBandedRows && !hasAnyCellFill,
            tableOuterBorder: false,
            fillColor: null,
            strokeColor: defaultBorderColor,
            strokeWidth: hasAnyExplicitBorder ? 0 : 1,
            tableCellText: cellText,
            tableCellFill: cellFill,
            tableCellBorders: hasAnyExplicitBorder ? cellBorders : undefined,
            tableCellAlign: hasAnyCellAlign ? cellAlign : undefined,
            tableCellTextColor: hasAnyCellColor ? cellTextColor : undefined,
            tableCellBold: hasAnyCellBold ? cellBold : undefined,
            tableCellRuns: hasAnyCellRuns ? cellRuns : undefined,
            tableMergedCells: mergedCells.length > 0 ? mergedCells : undefined,
            tableColWidths,
            tableRowHeights,
            tableCellPaddingX: 6,
            tableCellPaddingY: 4,
            fontSize: tableFontSize,
            fontColor: firstCellFontColor ?? (isDarkHex(slideBgColor) ? "#f8fafc" : "#111827"),
            fontFamily: "'Inter', system-ui, sans-serif",
            textAlign: "center",
            verticalAlign: "middle",
          }
        );
        slideNodes.push(tableNode);
        registerSpid(mySpids, tableNode.id);
      }
    }

    async function processTree(container: Element, tr: CoordTransform, groupSpids: string[] = []): Promise<void> {
      for (const el of childElements(container)) {
        await processElement(el, tr, groupSpids);
      }
    }

    if (spTree) {
      await processTree(spTree, rootTransform);
    }

    // Parse full PowerPoint <p:timing> animation timeline (Entrance, Emphasis, Exit, Motion Paths,
    // click-builds, withPrevious/afterPrevious chaining, repeat, autoReverse) and attach to nodes.
    const nodesById = new Map(slideNodes.map((n) => [n.id, n]));
    parseOoxmlTiming(slideXml, spidToNodeIds, nodesById, slideW, slideH, themeColors);

    // Update frame title with detected slide heading
    if (detectedTitle) {
      frameNode.text = `${sIdx + 1}. ${detectedTitle}`;
    }

    // Optional Speaker Notes -> neat yellow sticky note below slide frame
    if (options.includeSpeakerNotes && pre.notesXmlText) {
      const notesDoc = parseXml(pre.notesXmlText);
      const bodyShapes = findDescendants(notesDoc, "sp").filter((sp) => {
        const ph = findDescendants(sp, "ph")[0];
        return attr(ph, "type") === "body";
      });
      const noteChunks = bodyShapes
        .map((sp) => extractTxBody(firstChild(sp, "txBody"), themeColors, pxPerPt, pxPerEmu, null).text)
        .filter(Boolean);
      const noteText = noteChunks.join("\n").trim();
      if (noteText) {
        const stickyH = Math.min(220, Math.max(96, Math.ceil(noteText.length / 44) * 20 + 36));
        const sticky = makeSlideNode("note", 0, slideH + 18, Math.min(slideW, 420), stickyH, {
          fillColor: "#fef08a",
          strokeColor: "#eab308",
          strokeWidth: 1.5,
          shadowEnabled: true,
          shadowBlur: 10,
          shadowOffsetY: 3,
          shadowOpacity: 0.14,
          fontSize: 12,
          textAlign: "left",
          verticalAlign: "top",
          text: `Speaker notes:\n${noteText}`,
        });
        slideNodes.push(sticky);
      }
    }

    slides.push({
      name: frameNode.text,
      width: slideW,
      height: slideH,
      nodes: slideNodes,
      edges: slideEdges,
    });
  }

  return { slides };
}

// ---- PDF Slide Deck Pixel-Perfect Importer -----------------------------------------------------

/**
 * Renders every page of a PDF slide deck at crisp 2x HiDPI into locked slide images placed inside
 * ordered Containment Frames (ready for Presentation Mode + live Ink/Highlighter/Laser overlays).
 */
export async function importPdfSlides(
  bytes: ArrayBuffer | Uint8Array,
  options: PdfImportOptions
): Promise<ImportedSlideDeck> {
  ensureWorkerConfigured();
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const loadingTask = getDocument({ data });
  const pdf = await loadingTask.promise;
  const numPages = pdf.numPages;
  if (numPages === 0) {
    throw new Error("This PDF has no pages.");
  }

  const slides: ImportedSlide[] = [];
  try {
    for (let i = 1; i <= numPages; i++) {
      options.onProgress?.(i, numPages, `Rendering slide ${i} of ${numPages}…`);
      const page = await pdf.getPage(i);
      const baseVp = page.getViewport({ scale: 1 });
      const displayW = TARGET_SLIDE_WIDTH;
      const displayH = Math.max(200, Math.round((baseVp.height / Math.max(1, baseVp.width)) * displayW));

      // Render at ~2x display width (1920px wide) for razor-sharp HiDPI projection & zooming
      const renderScale = Math.min(3, Math.max(1.25, (displayW * 2) / Math.max(1, baseVp.width)));
      const vp = page.getViewport({ scale: renderScale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Failed to acquire 2D canvas context for PDF slide rendering.");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Failed to encode PDF slide image."))), "image/png");
      });
      const pngBytes = new Uint8Array(await blob.arrayBuffer());
      const saved = await options.saveImage(pngBytes, "image/png");

      const frameNode = makeSlideNode("artboard", 0, 0, displayW, displayH, {
        fillColor: "#ffffff",
        strokeColor: "#cbd5e1",
        strokeWidth: 1.5,
        cornerRadius: 6,
        text: `Slide ${i}`,
      });
      const imgNode = makeSlideNode("image", 0, 0, displayW, displayH, {
        assetFileName: saved.assetFileName,
        naturalWidth: saved.naturalWidth,
        naturalHeight: saved.naturalHeight,
        imageFit: "cover",
        fillColor: null,
        strokeWidth: 0,
        locked: true,
      });

      slides.push({
        name: `Slide ${i}`,
        width: displayW,
        height: displayH,
        nodes: [frameNode, imgNode],
        edges: [],
      });
    }
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }

  return { slides };
}
