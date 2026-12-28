// handlers/boardHandlers.ts
//
// Pure functions only - no React, no closures over component state. Independent implementation
// for the Board feature: technique-only overlap with imageEditHandlers.ts (same hand-rolled
// Canvas 2D approach - save/restore, translate/rotate, drawImage, rotation-aware hit-testing) but
// no shared code, per the Board feature's "build from scratch" requirement (the single-image
// editor's tools don't fit this feature's per-image padding/border/margin/radius needs).

import {
  BoardBackgroundMode,
  BoardBlur,
  BoardCommand,
  BoardDocument,
  BoardGradientBackground,
  BoardGridBackground,
  BoardImage,
  BoardImageAdjustments,
  BoardImageMaskShape,
  BoardItem,
  BoardShape,
  BoardText,
} from "../utils/boardTypes";
import { applyOpticalCorrections } from "./photoRestoreEngine";

// ---- Geometry helpers -----------------------------------------------------------------------

// Rotates (x, y) by -radians around (cx, cy) - brings a query point into a box's own local
// (unrotated) frame, so hit-testing/resizing it is a plain axis-aligned check instead of a
// rotated-rectangle intersection.
function unrotatePoint(x: number, y: number, cx: number, cy: number, radians: number): { x: number; y: number } {
  const cos = Math.cos(-radians);
  const sin = Math.sin(-radians);
  const dx = x - cx;
  const dy = y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

// Inverse of unrotatePoint - takes a point from the box's local frame back into canvas space.
// Used to place resize-handle chrome at a rotated box's actual on-screen corners.
function rotatePoint(x: number, y: number, cx: number, cy: number, radians: number): { x: number; y: number } {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - cx;
  const dy = y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

// "Cover" fit: scale the source image up just enough that it fills the destination box on both
// axes, then crop whichever axis overflows - matches how most collage/board tools fit a photo
// into a frame (no letterboxing). Returns a source-space crop rect for ctx.drawImage's 9-arg form.
export function coverFitRect(naturalWidth: number, naturalHeight: number, boxWidth: number, boxHeight: number): { sx: number; sy: number; sw: number; sh: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0 || boxWidth <= 0 || boxHeight <= 0) {
    return { sx: 0, sy: 0, sw: naturalWidth, sh: naturalHeight };
  }
  const boxAspect = boxWidth / boxHeight;
  const srcAspect = naturalWidth / naturalHeight;
  let sw = naturalWidth;
  let sh = naturalHeight;
  if (srcAspect > boxAspect) {
    sw = naturalHeight * boxAspect; // source is relatively wider than the box - crop its sides
  } else {
    sh = naturalWidth / boxAspect; // source is relatively taller than the box - crop top/bottom
  }
  return { sx: (naturalWidth - sw) / 2, sy: (naturalHeight - sh) / 2, sw, sh };
}

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function heartMaskPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const cx = x + w / 2;
  ctx.beginPath();
  ctx.moveTo(cx, y + h * 0.92);
  ctx.bezierCurveTo(x + w * 0.08, y + h * 0.62, x, y + h * 0.34, x + w * 0.24, y + h * 0.14);
  ctx.bezierCurveTo(x + w * 0.39, y + h * 0.02, cx, y + h * 0.16, cx, y + h * 0.28);
  ctx.bezierCurveTo(cx, y + h * 0.16, x + w * 0.61, y + h * 0.02, x + w * 0.76, y + h * 0.14);
  ctx.bezierCurveTo(x + w, y + h * 0.34, x + w * 0.92, y + h * 0.62, cx, y + h * 0.92);
  ctx.closePath();
}

function archMaskPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const r = Math.min(w / 2, h);
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + r);
  ctx.arc(x + w / 2, y + r, r, Math.PI, 0, false);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

function squircleMaskPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const k = 0.28;
  const rx = w * k;
  const ry = h * k;
  ctx.beginPath();
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + w - rx, y);
  ctx.bezierCurveTo(x + w - rx * 0.12, y, x + w, y + ry * 0.12, x + w, y + ry);
  ctx.lineTo(x + w, y + h - ry);
  ctx.bezierCurveTo(x + w, y + h - ry * 0.12, x + w - rx * 0.12, y + h, x + w - rx, y + h);
  ctx.lineTo(x + rx, y + h);
  ctx.bezierCurveTo(x + rx * 0.12, y + h, x, y + h - ry * 0.12, x, y + h - ry);
  ctx.lineTo(x, y + ry);
  ctx.bezierCurveTo(x, y + ry * 0.12, x + rx * 0.12, y, x + rx, y);
  ctx.closePath();
}

function imageMaskPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  mask: BoardImageMaskShape = "rect"
): void {
  const cx = x + w / 2;
  const cy = y + h / 2;
  if (mask === "circle") {
    ctx.beginPath();
    ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (mask === "squircle") {
    squircleMaskPath(ctx, x, y, w, h);
  } else if (mask === "arch") {
    archMaskPath(ctx, x, y, w, h);
  } else if (mask === "diamond") {
    ctx.beginPath();
    ctx.moveTo(cx, y);
    ctx.lineTo(x + w, cy);
    ctx.lineTo(cx, y + h);
    ctx.lineTo(x, cy);
    ctx.closePath();
  } else if (mask === "hexagon") {
    regularPolygonPath(ctx, cx, cy, w / 2, h / 2, 6);
  } else if (mask === "star") {
    starPath(ctx, cx, cy, w / 2, h / 2, 5, 0.46);
  } else if (mask === "heart") {
    heartMaskPath(ctx, x, y, w, h);
  } else {
    roundedRectPath(ctx, x, y, w, h, radius);
  }
}

export function buildImageFilterCss(adj?: BoardImageAdjustments): string {
  if (!adj) return "none";
  const parts: string[] = [];
  if (adj.brightness !== undefined && adj.brightness !== 100) parts.push(`brightness(${adj.brightness}%)`);
  if (adj.contrast !== undefined && adj.contrast !== 100) parts.push(`contrast(${adj.contrast}%)`);
  if (adj.saturation !== undefined && adj.saturation !== 100) parts.push(`saturate(${adj.saturation}%)`);
  if (adj.sepia !== undefined && adj.sepia > 0) parts.push(`sepia(${adj.sepia}%)`);
  if (adj.hue !== undefined && adj.hue !== 0) parts.push(`hue-rotate(${adj.hue}deg)`);
  if (adj.blur !== undefined && adj.blur > 0) parts.push(`blur(${adj.blur}px)`);
  return parts.length > 0 ? parts.join(" ") : "none";
}

export function hasBoardOpticalAdjustments(adj?: BoardImageAdjustments): boolean {
  if (!adj) return false;
  return (
    Math.abs(adj.dehaze ?? 0) > 0.5 ||
    Math.abs(adj.highlights ?? 0) > 0.5 ||
    Math.abs(adj.shadows ?? 0) > 0.5 ||
    Math.abs(adj.clarity ?? 0) > 0.5 ||
    Math.abs(adj.sharpen ?? 0) > 0.5 ||
    Math.abs(adj.warmth ?? 0) > 0.5
  );
}

const BOARD_OPTICAL_CACHE_MAX = 12;
const boardOpticalCache = new Map<string, HTMLCanvasElement>();

function getOpticallyCorrectedBoardPhoto(
  img: HTMLImageElement,
  adj?: BoardImageAdjustments,
  maxDim = 1280
): HTMLImageElement | HTMLCanvasElement {
  if (!adj || !hasBoardOpticalAdjustments(adj) || typeof document === "undefined") return img;
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (nw <= 0 || nh <= 0) return img;

  const key = [
    img.src,
    nw,
    nh,
    maxDim,
    Math.round(adj.dehaze ?? 0),
    Math.round(adj.highlights ?? 0),
    Math.round(adj.shadows ?? 0),
    Math.round(adj.clarity ?? 0),
    Math.round(adj.sharpen ?? 0),
    Math.round(adj.warmth ?? 0),
  ].join("|");

  const hit = boardOpticalCache.get(key);
  if (hit) {
    // Refresh LRU order
    boardOpticalCache.delete(key);
    boardOpticalCache.set(key, hit);
    return hit;
  }

  const scale = Math.max(nw, nh) > maxDim ? maxDim / Math.max(nw, nh) : 1;
  const pw = Math.max(1, Math.round(nw * scale));
  const ph = Math.max(1, Math.round(nh * scale));

  const off = document.createElement("canvas");
  off.width = pw;
  off.height = ph;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  if (!offCtx) return img;
  offCtx.drawImage(img, 0, 0, pw, ph);
  try {
    const imgData = offCtx.getImageData(0, 0, pw, ph);
    applyOpticalCorrections(imgData.data, pw, ph, {
      brightness: 1,
      contrast: 1,
      saturation: 1,
      dehaze: adj.dehaze ?? 0,
      highlights: adj.highlights ?? 0,
      shadows: adj.shadows ?? 0,
      clarity: adj.clarity ?? 0,
      sharpen: adj.sharpen ?? 0,
      warmth: adj.warmth ?? 0,
    });
    offCtx.putImageData(imgData, 0, 0);
  } catch {
    return img;
  }

  boardOpticalCache.set(key, off);
  if (boardOpticalCache.size > BOARD_OPTICAL_CACHE_MAX) {
    const oldestKey = boardOpticalCache.keys().next().value;
    if (oldestKey !== undefined) boardOpticalCache.delete(oldestKey);
  }
  return off;
}

/**
 * Exact inverse of `drawFittedPhoto`: maps a point in unpadded board document space `(boardX, boardY)`
 * to natural pixel coordinates `(x, y)` on the underlying photo bitmap, accounting for rotation,
 * border+padding inset, fitMode (`cover` vs `contain`), cropZoom, cropOffsetX/Y, and flipH/flipV.
 */
export function boardPointToImageNaturalPoint(
  image: BoardImage,
  boardX: number,
  boardY: number,
  natW: number,
  natH: number
): { x: number; y: number } {
  const cx = image.x + image.width / 2;
  const cy = image.y + image.height / 2;
  const local = unrotatePoint(boardX, boardY, cx, cy, image.rotation);
  const inset = image.borderWidth + image.padding;
  const dw = Math.max(1, image.width - inset * 2);
  const dh = Math.max(1, image.height - inset * 2);
  let rx = local.x - (image.x + inset);
  let ry = local.y - (image.y + inset);
  if (image.flipH) rx = dw - rx;
  if (image.flipV) ry = dh - ry;

  const zoom = Math.max(1, Math.min(3, image.cropZoom || 1));
  const cropOffsetX = image.cropOffsetX ?? 0;
  const cropOffsetY = image.cropOffsetY ?? 0;
  const fitMode = image.fitMode ?? "cover";

  if (fitMode === "contain") {
    const scale = Math.min(dw / natW, dh / natH) * zoom;
    const drawW = natW * scale;
    const drawH = natH * scale;
    const ox = (dw - drawW) / 2 + (cropOffsetX * (dw - drawW)) / 2;
    const oy = (dh - drawH) / 2 + (cropOffsetY * (dh - drawH)) / 2;
    return { x: (rx - ox) / scale, y: (ry - oy) / scale };
  }

  const base = coverFitRect(natW, natH, dw, dh);
  const sw = base.sw / zoom;
  const sh = base.sh / zoom;
  const maxPanX = (natW - sw) / 2;
  const maxPanY = (natH - sh) / 2;
  const sx = Math.max(0, Math.min(natW - sw, (natW - sw) / 2 - cropOffsetX * maxPanX));
  const sy = Math.max(0, Math.min(natH - sh, (natH - sh) / 2 - cropOffsetY * maxPanY));
  return { x: sx + (rx / dw) * sw, y: sy + (ry / dh) * sh };
}

export function boardRadiusToImageNaturalRadius(
  image: BoardImage,
  boardRadius: number,
  natW: number,
  natH: number
): number {
  const inset = image.borderWidth + image.padding;
  const dw = Math.max(1, image.width - inset * 2);
  const dh = Math.max(1, image.height - inset * 2);
  const zoom = Math.max(1, Math.min(3, image.cropZoom || 1));
  const fitMode = image.fitMode ?? "cover";
  if (fitMode === "contain") {
    const scale = Math.min(dw / natW, dh / natH) * zoom;
    return boardRadius / Math.max(0.001, scale);
  }
  const base = coverFitRect(natW, natH, dw, dh);
  const sw = base.sw / zoom;
  return boardRadius * (sw / dw);
}

function drawFittedPhoto(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement,
  naturalWidth: number,
  naturalHeight: number,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  fitMode: "cover" | "contain",
  cropZoom: number,
  cropOffsetX: number,
  cropOffsetY: number,
  flipH: boolean,
  flipV: boolean
): void {
  // Always prefer the real decoded bitmap dimensions over persisted metadata so a stale or
  // fallback naturalWidth/Height can never silently crop only the top-left corner of a photo.
  const bmpW = "naturalWidth" in img ? img.naturalWidth : img.width;
  const bmpH = "naturalHeight" in img ? img.naturalHeight : img.height;
  const nw = bmpW > 0 ? bmpW : naturalWidth;
  const nh = bmpH > 0 ? bmpH : naturalHeight;
  if (nw <= 0 || nh <= 0 || dw <= 0 || dh <= 0) return;
  const zoom = Math.max(1, Math.min(3, cropZoom || 1));

  ctx.save();
  if (flipH || flipV) {
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    ctx.translate(-(dx + dw / 2), -(dy + dh / 2));
  }

  if (fitMode === "contain") {
    const scale = Math.min(dw / nw, dh / nh) * zoom;
    const drawW = nw * scale;
    const drawH = nh * scale;
    const ox = (dw - drawW) / 2 + (cropOffsetX * (dw - drawW)) / 2;
    const oy = (dh - drawH) / 2 + (cropOffsetY * (dh - drawH)) / 2;
    ctx.drawImage(img, 0, 0, nw, nh, dx + ox, dy + oy, drawW, drawH);
  } else {
    const base = coverFitRect(nw, nh, dw, dh);
    const sw = base.sw / zoom;
    const sh = base.sh / zoom;
    const maxPanX = (nw - sw) / 2;
    const maxPanY = (nh - sh) / 2;
    const sx = Math.max(0, Math.min(nw - sw, (nw - sw) / 2 - cropOffsetX * maxPanX));
    const sy = Math.max(0, Math.min(nh - sh, (nh - sh) / 2 - cropOffsetY * maxPanY));
    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
  }
  ctx.restore();
}

// Reusable scratch buffer so transparent-background photos/masks with shadows cast crisp
// alpha-following drop shadows (for AI cutouts, rounded cards, arch/circle masks) without
// allocating a new canvas per frame.
let imageShadowBuffer: HTMLCanvasElement | null = null;
function getImageShadowBuffer(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  if (!imageShadowBuffer) imageShadowBuffer = document.createElement("canvas");
  const pw = Math.max(1, Math.ceil(w));
  const ph = Math.max(1, Math.ceil(h));
  if (imageShadowBuffer.width !== pw) imageShadowBuffer.width = pw;
  if (imageShadowBuffer.height !== ph) imageShadowBuffer.height = ph;
  return imageShadowBuffer;
}

// ---- Rendering --------------------------------------------------------------------------------

// Draws one image's frame (background box + border) and, inset by borderWidth+padding, the photo
// itself clipped to its shape mask (or rounded rect), with optional filters, focal zoom/pan,
// flip, blend mode, and silhouette-following drop shadow.
export function renderBoardImage(ctx: CanvasRenderingContext2D, image: BoardImage, img: HTMLImageElement | null): void {
  if (image.hidden) return;
  ctx.save();
  const cx = image.x + image.width / 2;
  const cy = image.y + image.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate(image.rotation);
  ctx.translate(-cx, -cy);
  ctx.globalAlpha = image.opacity;
  if (image.blendMode && image.blendMode !== "source-over") {
    ctx.globalCompositeOperation = image.blendMode;
  }

  const mask: BoardImageMaskShape = image.maskShape ?? "rect";
  const hasBgColor = Boolean(
    image.backgroundColor && image.backgroundColor !== "transparent" && image.backgroundColor !== "rgba(0,0,0,0)"
  );

  if (hasBgColor && image.shadow) {
    ctx.shadowBlur = image.shadow.blur;
    ctx.shadowOffsetX = image.shadow.offsetX;
    ctx.shadowOffsetY = image.shadow.offsetY;
    ctx.shadowColor = image.shadow.color;
  }

  if (hasBgColor) {
    imageMaskPath(ctx, image.x, image.y, image.width, image.height, image.cornerRadius, mask);
    ctx.fillStyle = image.backgroundColor;
    ctx.fill();
  }

  const inset = image.borderWidth + image.padding;
  const contentX = image.x + inset;
  const contentY = image.y + inset;
  const contentWidth = Math.max(0, image.width - inset * 2);
  const contentHeight = Math.max(0, image.height - inset * 2);
  const filterCss = buildImageFilterCss(image.adjustments);
  const fitMode = image.fitMode ?? "cover";
  const cropZoom = image.cropZoom ?? 1;
  const cropOffsetX = image.cropOffsetX ?? 0;
  const cropOffsetY = image.cropOffsetY ?? 0;
  const flipH = Boolean(image.flipH);
  const flipV = Boolean(image.flipV);

  if (img && contentWidth > 0 && contentHeight > 0) {
    const xform = typeof ctx.getTransform === "function" ? ctx.getTransform() : null;
    const renderScale = xform ? Math.max(1, Math.min(4, Math.hypot(xform.a, xform.b))) : 1;
    // Interactive canvas renders at 1280px optical proxy (~40ms, cached); high-DPI exports use 2400px
    const photoSource = getOpticallyCorrectedBoardPhoto(img, image.adjustments, renderScale > 1.35 ? 2400 : 1280);
    const contentRadius = Math.max(0, image.cornerRadius - image.borderWidth);
    const needsShadowOnPhoto = !hasBgColor && Boolean(image.shadow);
    // Match the destination canvas's active scale (2x/3x exports & HiDPI displays) so cutouts and
    // transparent shadowed cards don't rasterize at 1x and look blurry on high-DPI export.
    const bufW = Math.max(1, Math.ceil(contentWidth * renderScale));
    const bufH = Math.max(1, Math.ceil(contentHeight * renderScale));
    const offscreen = needsShadowOnPhoto ? getImageShadowBuffer(bufW, bufH) : null;
    const offCtx = offscreen?.getContext("2d") ?? null;

    if (needsShadowOnPhoto && offscreen && offCtx && image.shadow) {
      offCtx.clearRect(0, 0, offscreen.width, offscreen.height);
      offCtx.save();
      offCtx.scale(renderScale, renderScale);
      imageMaskPath(offCtx, 0, 0, contentWidth, contentHeight, contentRadius, mask);
      offCtx.clip();
      if (filterCss !== "none") offCtx.filter = filterCss;
      drawFittedPhoto(
        offCtx,
        photoSource,
        image.naturalWidth,
        image.naturalHeight,
        0,
        0,
        contentWidth,
        contentHeight,
        fitMode,
        cropZoom,
        cropOffsetX,
        cropOffsetY,
        flipH,
        flipV
      );
      offCtx.restore();

      ctx.save();
      ctx.shadowBlur = image.shadow.blur;
      ctx.shadowOffsetX = image.shadow.offsetX;
      ctx.shadowOffsetY = image.shadow.offsetY;
      ctx.shadowColor = image.shadow.color;
      ctx.drawImage(offscreen, 0, 0, offscreen.width, offscreen.height, contentX, contentY, contentWidth, contentHeight);
      ctx.restore();
    } else {
      ctx.save();
      ctx.shadowColor = "transparent";
      imageMaskPath(ctx, contentX, contentY, contentWidth, contentHeight, contentRadius, mask);
      ctx.clip();
      if (filterCss !== "none") ctx.filter = filterCss;
      drawFittedPhoto(
        ctx,
        photoSource,
        image.naturalWidth,
        image.naturalHeight,
        contentX,
        contentY,
        contentWidth,
        contentHeight,
        fitMode,
        cropZoom,
        cropOffsetX,
        cropOffsetY,
        flipH,
        flipV
      );
      ctx.restore();
    }
  }

  if (image.borderWidth > 0) {
    ctx.save();
    ctx.shadowColor = "transparent";
    imageMaskPath(ctx, image.x, image.y, image.width, image.height, image.cornerRadius, mask);
    ctx.lineWidth = image.borderWidth;
    ctx.strokeStyle = image.borderColor;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

// Greedy word-wrap: splits on explicit newlines first (a deliberate paragraph break the user
// typed), then wraps each paragraph's words to fit `maxWidth`, measured against whatever font is
// already set on `ctx` - callers must set ctx.font before calling this. A single word wider than
// maxWidth is still placed on its own line rather than split mid-word (this is a text box, not a
// terminal - breaking a word is worse than letting one line overflow slightly).
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(" ");
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (maxWidth > 0 && current && ctx.measureText(candidate).width > maxWidth) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
  }
  return lines;
}

// Lazily-created, module-level scratch canvas used only for text measurement (never drawn to the
// screen or attached to the DOM) - measureBoardTextContentHeight below needs a 2D context to call
// ctx.measureText/wrapText against, and creating a fresh <canvas> per measurement would be wasteful
// given this runs on every keystroke while editing (see BoardCanvas.tsx's text-edit overlay).
let measureCanvas: HTMLCanvasElement | null = null;
function getMeasureContext(): CanvasRenderingContext2D | null {
  if (typeof document === "undefined") return null;
  if (!measureCanvas) measureCanvas = document.createElement("canvas");
  return measureCanvas.getContext("2d");
}

// The height a text item's content actually needs at its CURRENT width - same wrapText/lineHeight
// math renderBoardText itself uses (font set identically, contentWidth computed identically), so
// what this predicts always matches what actually gets drawn. Returns item.height unchanged if a
// measurement context isn't available (SSR/non-browser) or the item has no usable content width -
// never smaller than a single line, so an empty text box still gets a sane minimum.
function applyTextTransform(text: string, transform?: BoardText["textTransform"]): string {
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  return text;
}

export function measureBoardTextContentHeight(item: BoardText): number {
  const ctx = getMeasureContext();
  const lineHeight = item.fontSize * (item.lineHeight ?? 1.25);
  if (!ctx) return item.height;
  const contentWidth = Math.max(0, item.width - item.padding * 2);
  if (contentWidth <= 0) return item.height;
  ctx.font = `${item.fontStyle} ${item.fontWeight} ${item.fontSize}px ${item.fontFamily}`;
  if ("letterSpacing" in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = item.letterSpacing ? `${item.letterSpacing}px` : "0px";
  }
  const lineCount = Math.max(1, wrapText(ctx, applyTextTransform(item.text, item.textTransform), contentWidth).length);
  return Math.ceil(lineCount * lineHeight + item.padding * 2);
}

export interface GrowTextOptions {
  /** Also expand width horizontally as text grows (used while typing / scaling font, not during manual handle resize). */
  growWidth?: boolean;
  /** Soft horizontal cap before wrapping into multiple lines (e.g. canvas width minus margins). */
  maxWidth?: number;
}

// Grows (never shrinks) a text item's height (and optionally width while typing) to fit its own
// content — called after every edit that could make text wider or taller. Grow-only so a user who
// deliberately made a box larger for breathing room never loses that space.
export function growTextItemToFitContent(item: BoardText, options?: GrowTextOptions): BoardText {
  let nextItem = item;
  if (options?.growWidth) {
    const ctx = getMeasureContext();
    if (ctx) {
      ctx.font = `${item.fontStyle} ${item.fontWeight} ${item.fontSize}px ${item.fontFamily}`;
      if ("letterSpacing" in ctx) {
        (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = item.letterSpacing
          ? `${item.letterSpacing}px`
          : "0px";
      }
      const transformed = applyTextTransform(item.text, item.textTransform);
      let widestLine = 0;
      let widestWord = 0;
      for (const paragraph of transformed.split("\n")) {
        const pw = ctx.measureText(paragraph).width;
        if (pw > widestLine) widestLine = pw;
        for (const word of paragraph.split(" ")) {
          const ww = ctx.measureText(word).width;
          if (ww > widestWord) widestWord = ww;
        }
      }
      const caretPad = Math.max(14, Math.ceil(item.fontSize * 0.45));
      const padTotal = item.padding * 2 + caretPad;
      const capWidth = Math.max(item.width, options.maxWidth ?? 1200);
      const naturalWidth = Math.ceil(widestLine + padTotal);
      const minWordWidth = Math.ceil(widestWord + padTotal);
      const targetWidth = Math.max(item.width, Math.min(capWidth, naturalWidth), minWordWidth);
      if (targetWidth > item.width) {
        const delta = targetWidth - item.width;
        const nextX =
          item.textAlign === "center"
            ? item.x - delta / 2
            : item.textAlign === "right"
              ? item.x - delta
              : item.x;
        nextItem = { ...item, x: Math.round(nextX), width: targetWidth };
      }
    }
  }
  const neededHeight = measureBoardTextContentHeight(nextItem);
  if (neededHeight > nextItem.height) {
    nextItem = { ...nextItem, height: neededHeight };
  }
  return nextItem;
}

function renderBoardText(ctx: CanvasRenderingContext2D, item: BoardText): void {
  if (item.hidden) return;
  ctx.save();
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate(item.rotation);
  if (item.flipH || item.flipV) ctx.scale(item.flipH ? -1 : 1, item.flipV ? -1 : 1);
  ctx.translate(-cx, -cy);
  ctx.globalAlpha = item.opacity;
  if (item.blendMode && item.blendMode !== "source-over") {
    ctx.globalCompositeOperation = item.blendMode;
  }

  if (item.backgroundColor) {
    ctx.save();
    if (item.shadow) {
      ctx.shadowBlur = item.shadow.blur;
      ctx.shadowOffsetX = item.shadow.offsetX;
      ctx.shadowOffsetY = item.shadow.offsetY;
      ctx.shadowColor = item.shadow.color;
    }
    roundedRectPath(ctx, item.x, item.y, item.width, item.height, item.cornerRadius);
    ctx.fillStyle = item.backgroundColor;
    ctx.fill();
    ctx.restore();
  }

  const contentX = item.x + item.padding;
  const contentY = item.y + item.padding;
  const contentWidth = Math.max(0, item.width - item.padding * 2);
  const contentHeight = Math.max(0, item.height - item.padding * 2);

  if (contentWidth > 0 && contentHeight > 0 && item.text) {
    ctx.save();
    // Allow text stroke & drop shadow to extend past the inner text box cleanly without hard clipping.
    const strokePad = (item.strokeWidth ?? 0) + (item.shadow ? item.shadow.blur + Math.max(Math.abs(item.shadow.offsetX), Math.abs(item.shadow.offsetY)) : 0);
    ctx.beginPath();
    ctx.rect(contentX - strokePad, contentY - strokePad, contentWidth + strokePad * 2, contentHeight + strokePad * 2);
    ctx.clip();

    ctx.fillStyle = item.color;
    ctx.font = `${item.fontStyle} ${item.fontWeight} ${item.fontSize}px ${item.fontFamily}`;
    ctx.textBaseline = "top";
    ctx.textAlign = item.textAlign;
    if ("letterSpacing" in ctx) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = item.letterSpacing ? `${item.letterSpacing}px` : "0px";
    }

    const displayText = applyTextTransform(item.text, item.textTransform);
    const anchorX = item.textAlign === "center" ? contentX + contentWidth / 2 : item.textAlign === "right" ? contentX + contentWidth : contentX;
    const lineHeight = item.fontSize * (item.lineHeight ?? 1.25);
    const lines = wrapText(ctx, displayText, contentWidth);

    if (!item.backgroundColor && item.shadow) {
      ctx.shadowBlur = item.shadow.blur;
      ctx.shadowOffsetX = item.shadow.offsetX;
      ctx.shadowOffsetY = item.shadow.offsetY;
      ctx.shadowColor = item.shadow.color;
    }

    if ((item.strokeWidth ?? 0) > 0) {
      ctx.lineWidth = (item.strokeWidth ?? 0) * 2;
      ctx.strokeStyle = item.strokeColor ?? "#000000";
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      lines.forEach((line, i) => {
        ctx.strokeText(line, anchorX, contentY + i * lineHeight);
      });
      // Don't double-apply shadow on the fill pass over the outline.
      ctx.shadowColor = "transparent";
    }

    lines.forEach((line, i) => {
      ctx.fillText(line, anchorX, contentY + i * lineHeight);
    });
    ctx.restore();
  }

  ctx.restore();
}

// Traces a regular N-sided polygon's path, first vertex pointing straight up (the natural
// "sitting flat on its base" orientation for an odd `sides` like a triangle/pentagon - rotate the
// item itself to point it elsewhere, same convention line/arrow already use). `rx`/`ry` are
// independent per axis rather than one shared radius, so a non-square box STRETCHES the polygon to
// fill it - same "fills its box, doesn't just inscribe a fixed-aspect shape and leave dead space
// on the wider axis" reasoning ctx.ellipse's own two radii already give BoardBlur/the "ellipse"
// shapeType for free.
function regularPolygonPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, sides: number): void {
  const n = Math.max(3, Math.round(sides));
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const x = cx + Math.cos(angle) * rx;
    const y = cy + Math.sin(angle) * ry;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// Traces an N-pointed star's path - alternates an outer vertex (full rx/ry) with an inner vertex
// (rx/ry scaled by `innerRatio`) every half-step, same up-pointing/box-filling reasoning as
// regularPolygonPath above.
function starPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, rx: number, ry: number, points: number, innerRatio: number): void {
  const n = Math.max(3, Math.round(points));
  const ratio = Math.min(0.95, Math.max(0.05, innerRatio));
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / n;
    const r = i % 2 === 0 ? 1 : ratio;
    const x = cx + Math.cos(angle) * rx * r;
    const y = cy + Math.sin(angle) * ry * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// Traces a classic 7-point block-arrow polygon (a shaft rectangle plus a triangular head) filling
// the item's box left-to-right, in LOCAL space - points elsewhere once the item itself is rotated,
// same convention as every other directional shape here.
function blockArrowPath(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  const midY = y + height / 2;
  const shaftTop = midY - height * 0.25;
  const shaftBottom = midY + height * 0.25;
  const headX = x + width * 0.6;
  ctx.beginPath();
  ctx.moveTo(x, shaftTop);
  ctx.lineTo(headX, shaftTop);
  ctx.lineTo(headX, y);
  ctx.lineTo(x + width, midY);
  ctx.lineTo(headX, y + height);
  ctx.lineTo(headX, shaftBottom);
  ctx.lineTo(x, shaftBottom);
  ctx.closePath();
}

// Sets (or clears) the dash pattern for a shape's stroke - shared by every shapeType's stroke, not
// just line/arrow, so a dashed/dotted outline works equally on a rectangle, a star, anything with a
// stroke at all. Pattern lengths scale with strokeWidth (a heavier stroke wants proportionally
// longer dashes/gaps to still read as dashes rather than a blur), floored so a hairline stroke still
// gets a visible pattern instead of collapsing to a solid-looking line. Dotted relies on
// renderBoardShape's own lineCap: "round" (set once, for every shapeType) to turn each near-zero-
// length dash into an actual round dot rather than a tiny square.
function applyShapeStrokeDash(ctx: CanvasRenderingContext2D, strokeStyle: BoardShape["strokeStyle"], strokeWidth: number): void {
  if (strokeStyle === "dashed") ctx.setLineDash([Math.max(6, strokeWidth * 3), Math.max(4, strokeWidth * 2)]);
  else if (strokeStyle === "dotted") ctx.setLineDash([0.01, Math.max(6, strokeWidth * 2.2)]);
  else ctx.setLineDash([]);
}

// Draws one shape item - see BoardShape's own doc comment in boardTypes.ts for why "line"/"arrow"
// reuse the exact same rotatable border-box every other kind does (a straight horizontal segment
// along the box's own local midline) rather than a dedicated two-point model, and why every other
// shapeType inscribes/stretches into that same box rather than each having its own geometry model.
function renderBoardShape(ctx: CanvasRenderingContext2D, item: BoardShape): void {
  if (item.hidden) return;
  ctx.save();
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate(item.rotation);
  if (item.flipH || item.flipV) ctx.scale(item.flipH ? -1 : 1, item.flipV ? -1 : 1);
  ctx.translate(-cx, -cy);
  ctx.globalAlpha = item.opacity;
  if (item.blendMode && item.blendMode !== "source-over") {
    ctx.globalCompositeOperation = item.blendMode;
  }
  if (item.shadow) {
    ctx.shadowBlur = item.shadow.blur;
    ctx.shadowOffsetX = item.shadow.offsetX;
    ctx.shadowOffsetY = item.shadow.offsetY;
    ctx.shadowColor = item.shadow.color;
  }
  ctx.strokeStyle = item.strokeColor;
  ctx.lineWidth = item.strokeWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  applyShapeStrokeDash(ctx, item.strokeStyle, item.strokeWidth);

  if (item.shapeType === "line" || item.shapeType === "arrow") {
    // A single straight segment along the box's own vertical center, left edge to right edge - see
    // this function's own doc comment above.
    const midY = item.y + item.height / 2;
    const startX = item.x;
    const endX = item.x + item.width;
    ctx.beginPath();
    ctx.moveTo(startX, midY);
    ctx.lineTo(endX, midY);
    if (item.strokeWidth > 0) ctx.stroke();

    if (item.shapeType === "arrow") {
      // Arrowhead size scales with stroke width (a thicker line reads a proportionally bigger
      // head) but is floored so a hairline stroke still gets a legible triangle, and capped so a
      // very heavy stroke on a short line doesn't grow a head wider than the line itself. Filled,
      // not stroked, so the dash pattern above never touches it even when the line itself is
      // dashed/dotted.
      const headLength = Math.max(10, Math.min(item.width * 0.4, item.strokeWidth * 3.5));
      const headWidth = headLength * 0.7;
      ctx.beginPath();
      ctx.moveTo(endX, midY);
      ctx.lineTo(endX - headLength, midY - headWidth / 2);
      ctx.lineTo(endX - headLength, midY + headWidth / 2);
      ctx.closePath();
      ctx.fillStyle = item.strokeColor;
      ctx.fill();
    }
  } else {
    if (item.shapeType === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(cx, cy, item.width / 2, item.height / 2, 0, 0, Math.PI * 2);
    } else if (item.shapeType === "polygon") {
      regularPolygonPath(ctx, cx, cy, item.width / 2, item.height / 2, item.sides ?? 5);
    } else if (item.shapeType === "star") {
      starPath(ctx, cx, cy, item.width / 2, item.height / 2, item.points ?? 5, item.innerRadiusRatio ?? 0.45);
    } else if (item.shapeType === "block-arrow") {
      blockArrowPath(ctx, item.x, item.y, item.width, item.height);
    } else {
      roundedRectPath(ctx, item.x, item.y, item.width, item.height, item.cornerRadius);
    }
    if (item.fillGradient) {
      const radians = ((item.fillGradient.angleDeg - 90) * Math.PI) / 180;
      const half = Math.hypot(item.width, item.height) / 2;
      const grad = ctx.createLinearGradient(
        cx - Math.cos(radians) * half,
        cy - Math.sin(radians) * half,
        cx + Math.cos(radians) * half,
        cy + Math.sin(radians) * half
      );
      grad.addColorStop(0, item.fillGradient.from);
      grad.addColorStop(1, item.fillGradient.to);
      ctx.fillStyle = grad;
      ctx.fill();
      if (item.shadow) ctx.shadowColor = "transparent";
    } else if (item.fillColor) {
      ctx.fillStyle = item.fillColor;
      ctx.fill();
      if (item.shadow) ctx.shadowColor = "transparent";
    }
    if (item.strokeWidth > 0) ctx.stroke();
  }

  ctx.restore();
}

// Draws nothing of its own - re-samples whatever's already been composited onto `canvasSource` (in
// z-order, so only what's BENEATH this item in the stack) through a blurred, clipped copy of
// itself. `canvasSource` is the very canvas `ctx` is drawing into (renderBoardToCanvas passes its
// own `canvas` argument straight through) - drawImage reading from the same canvas it's drawing to
// is well-defined (the source is a snapshot of what's been rasterized so far) and is exactly what
// "blur what's underneath" needs.
//
// The clip path is set up under this item's own rotate/translate transform (so a rotated blur
// region gets a correspondingly rotated - or elliptical - outline), but the actual drawImage below
// deliberately runs under a RESET (identity) transform. That's not an oversight: canvas blur is
// isotropic, so rotating the *sampled* content would just reveal blurred pixels from a different
// part of the board (whatever rotation carried into view) rather than blurring what's actually
// under the clip window - the rotation belongs only to the clip shape, never to the sampling.
function renderBoardBlur(ctx: CanvasRenderingContext2D, canvasSource: HTMLCanvasElement, item: BoardBlur): void {
  if (item.hidden || item.strength <= 0) return;
  ctx.save();
  ctx.globalAlpha = item.opacity;

  // Captured BEFORE this item's own rotate below, deliberately - getTransform().a is only the pure
  // doc-space -> device-pixel scale renderBoardToCanvas's caller set up (1 for the live editing
  // canvas, smaller for a thumbnail/export render) while no rotation is mixed into the matrix yet.
  // Reading it any later would return `scale * cos(item.rotation)` instead (a rotated item's own
  // rotate() call mixes into a/b/c/d too, not just e/f) - at 90° that's ~0, silently killing the
  // blur entirely. item.strength is authored in doc-space px, so it needs exactly this factor to
  // come out looking the same at any zoom or export size.
  const deviceScale = ctx.getTransform().a;

  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  ctx.translate(cx, cy);
  ctx.rotate(item.rotation);
  ctx.translate(-cx, -cy);

  ctx.beginPath();
  if (item.shape === "ellipse") {
    ctx.ellipse(cx, cy, item.width / 2, item.height / 2, 0, 0, Math.PI * 2);
  } else {
    roundedRectPath(ctx, item.x, item.y, item.width, item.height, item.shape === "rounded" ? item.cornerRadius : 0);
  }
  ctx.clip();

  // Clip regions persist across later transform changes (they're resolved against the CTM active
  // at clip() time, not re-evaluated afterward) - so resetting here doesn't affect the shape above,
  // only where/how the source gets sampled.
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (item.mode === "pixelate") {
    // Mosaic effect: draw the WHOLE composited-so-far canvas down to a tiny offscreen buffer (one
    // pixel per block), then blow that back up with smoothing off - each source block collapses to
    // a single flat-colored cell. Cheaper to downscale the whole canvas than just this item's own
    // region (no need to compute/clip a sub-rect in source space), and the clip already set up
    // above restricts what actually ends up visible either way.
    const blockSize = Math.max(2, item.strength) * deviceScale;
    const smallWidth = Math.max(1, Math.round(canvasSource.width / blockSize));
    const smallHeight = Math.max(1, Math.round(canvasSource.height / blockSize));
    const tiny = document.createElement("canvas");
    tiny.width = smallWidth;
    tiny.height = smallHeight;
    const tinyCtx = tiny.getContext("2d");
    if (tinyCtx) {
      tinyCtx.drawImage(canvasSource, 0, 0, smallWidth, smallHeight);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, 0, 0, smallWidth, smallHeight, 0, 0, canvasSource.width, canvasSource.height);
      ctx.imageSmoothingEnabled = true;
    }
  } else {
    ctx.filter = `blur(${item.strength * deviceScale}px)`;
    ctx.drawImage(canvasSource, 0, 0);
    ctx.filter = "none";
  }

  ctx.restore();
}

// Resolves doc.padding defensively (Number.isFinite guard - same reasoning safeGap used to have
// for the old gridlineWidth field: a board saved before `padding` existed loads it as `undefined`,
// which must never reach arithmetic as NaN - this exact bug already slipped through once, into the
// zoom-percentage readout, because paddedCanvasSize was the only place guarding it). Every place
// in this codebase that touches doc.padding for arithmetic - not just this file - must go through
// this function rather than reading doc.padding directly.
export function resolveBoardPadding(doc: BoardDocument): number {
  return Number.isFinite(doc.padding) ? Math.max(0, doc.padding) : 0;
}

// The actual buffer size a canvas needs to hold the board plus its mat/frame border on every side.
export function paddedCanvasSize(doc: BoardDocument): { width: number; height: number; padding: number } {
  const padding = resolveBoardPadding(doc);
  return { width: doc.canvasWidth + padding * 2, height: doc.canvasHeight + padding * 2, padding };
}

// ---- Background --------------------------------------------------------------------------------
//
// Three interchangeable renderers, switched on doc.backgroundMode (BoardBackgroundMode) - a solid
// fill (the original/default), a repeating gridline pattern (spacing/line color/optional base
// fill), or a full-bleed photo. All three cover the FULL padded buffer, including the mat/frame
// border area - same as the original solid-fill behavior this replaced, so switching modes never
// changes what area gets covered, only what's drawn into it.

// Plain 6-digit hex (no alpha) for lineColor/baseColor - both are edited via a plain HTML
// <input type="color">, which silently rejects/ignores an 8-digit #rrggbbaa value, so an alpha
// channel here would be uneditable from the background panel even though it'd render fine.
export const DEFAULT_BOARD_GRID: BoardGridBackground = { spacing: 40, lineColor: "#d9d9d9", baseColor: "#ffffff" };

// Same defensive-default reasoning as resolveBoardPadding above: a board that's never touched the
// grid background (backgroundMode always something else, or this whole feature didn't exist yet
// when it was saved) simply has no backgroundGrid on disk. Guarded on spacing specifically since
// that's the one field a bad/zero value would turn into an infinite or divide-by-zero draw loop.
export function resolveBoardGrid(doc: BoardDocument): BoardGridBackground {
  const grid = doc.backgroundGrid;
  if (!grid || !Number.isFinite(grid.spacing) || grid.spacing <= 0) return DEFAULT_BOARD_GRID;
  return grid;
}

// Same reasoning as resolveBoardPadding/resolveBoardGrid - an old board's JSON simply predates this
// field, so "absent" must resolve to the one behavior every existing board already had: a plain
// color fill.
export function resolveBackgroundMode(doc: BoardDocument): BoardBackgroundMode {
  return doc.backgroundMode ?? "color";
}

export const DEFAULT_BOARD_GRADIENT: BoardGradientBackground = { from: "#6366f1", to: "#ec4899", angleDeg: 135 };

// Same defensive-default reasoning as resolveBoardGrid - a board that's never touched Gradient mode
// simply has no backgroundGradient on disk.
export function resolveBoardGradient(doc: BoardDocument): BoardGradientBackground {
  return doc.backgroundGradient ?? DEFAULT_BOARD_GRADIENT;
}

// CSS linear-gradient's own angle convention (0deg = bottom-to-top, 90deg = left-to-right, clockwise
// from there) rather than canvas's own two-point createLinearGradient call, which this converts
// into - picked because it's the convention a color-picker/angle-slider UI already reads naturally.
function drawGradientBackground(ctx: CanvasRenderingContext2D, width: number, height: number, gradient: BoardGradientBackground): void {
  const radians = ((gradient.angleDeg - 90) * Math.PI) / 180;
  const cx = width / 2;
  const cy = height / 2;
  // Half-diagonal ensures the gradient's two stops always land outside the canvas regardless of
  // angle, so the fill never looks clipped/banded at a corner.
  const halfLength = Math.hypot(width, height) / 2;
  const x0 = cx - Math.cos(radians) * halfLength;
  const y0 = cy - Math.sin(radians) * halfLength;
  const x1 = cx + Math.cos(radians) * halfLength;
  const y1 = cy + Math.sin(radians) * halfLength;
  const linear = ctx.createLinearGradient(x0, y0, x1, y1);
  linear.addColorStop(0, gradient.from);
  linear.addColorStop(1, gradient.to);
  ctx.fillStyle = linear;
  ctx.fillRect(0, 0, width, height);
}

function drawGridBackground(ctx: CanvasRenderingContext2D, width: number, height: number, grid: BoardGridBackground): void {
  if (grid.baseColor) {
    ctx.fillStyle = grid.baseColor;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.save();
  ctx.strokeStyle = grid.lineColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  // +0.5 lands each 1px line on a pixel boundary rather than straddling two (the standard canvas
  // crisp-hairline trick) - without it every line renders as a blurry 2px band instead of a sharp
  // 1px one.
  for (let x = 0; x <= width; x += grid.spacing) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
  }
  for (let y = 0; y <= height; y += grid.spacing) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
  }
  ctx.stroke();
  ctx.restore();
}

// Renders the full board: background (see the three-renderer comment above), then every item
// (image, text, or blur) in array order (last = topmost), inset by paddedCanvasSize's padding so
// item coordinates stay in the document's own unpadded space throughout (BoardItem.x/y never
// account for padding - callers
// doing hit-testing/pointer math against the same buffer must subtract padding back out, see
// BoardCanvas.tsx's pointerToCanvasSpace). `canvas` must already be sized to
// `paddedCanvasSize(doc).width * scale` / `.height * scale` by the caller (same split of
// responsibility as imageEditHandlers.ts's renderComposedCanvas) - `imageBitmaps` maps a
// BoardImage's assetFileName to its decoded HTMLImageElement, and doubles as the source for
// doc.backgroundImage's own decoded bitmap (same map, same assets/ folder, no separate cache
// needed - a background image is decoded/cached exactly like a placed one).
export function renderBoardToCanvas(canvas: HTMLCanvasElement, doc: BoardDocument, imageBitmaps: Map<string, HTMLImageElement>, scale = 1): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height, padding } = paddedCanvasSize(doc);

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const mode = resolveBackgroundMode(doc);
  if (mode === "grid") {
    drawGridBackground(ctx, width, height, resolveBoardGrid(doc));
  } else if (mode === "gradient") {
    drawGradientBackground(ctx, width, height, resolveBoardGradient(doc));
  } else if (mode === "image" && doc.backgroundImage) {
    const bg = imageBitmaps.get(doc.backgroundImage);
    // Left blank (transparent) until decoded - same "frame renders immediately, photo pops in
    // once ready" split renderBoardImage already accepts for placed images.
    if (bg) {
      const { sx, sy, sw, sh } = coverFitRect(bg.naturalWidth, bg.naturalHeight, width, height);
      ctx.drawImage(bg, sx, sy, sw, sh, 0, 0, width, height);
    }
  } else if (doc.backgroundColor) {
    ctx.fillStyle = doc.backgroundColor;
    ctx.fillRect(0, 0, width, height);
  }

  ctx.save();
  ctx.translate(padding, padding);
  for (const item of doc.images) {
    if (item.hidden) continue;
    if (item.kind === "text") renderBoardText(ctx, item);
    else if (item.kind === "blur") renderBoardBlur(ctx, canvas, item);
    else if (item.kind === "shape") renderBoardShape(ctx, item);
    else renderBoardImage(ctx, item, imageBitmaps.get(item.assetFileName) ?? null);
  }
  ctx.restore();
}

// ---- Hit-testing / interaction -----------------------------------------------------------------

// Click-to-select hit test, topmost (last-drawn) item first - works identically for an image or a
// text item since both are BoardItem's shared border-box geometry (see BoardItemBase's own doc
// comment in boardTypes.ts). Skips locked items entirely - see BoardItemBase.locked's own doc
// comment for why a locked item is meant to be unreachable by clicking the canvas at all (only
// BoardLayerPanel, which selects by id, can still reach it).
export function hitTestBoardItem(items: BoardItem[], x: number, y: number): BoardItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.locked || item.hidden) continue;
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    const local = unrotatePoint(x, y, cx, cy, item.rotation);
    if (local.x >= item.x && local.x <= item.x + item.width && local.y >= item.y && local.y <= item.y + item.height) {
      return item;
    }
  }
  return null;
}

export type ResizeCorner = "nw" | "ne" | "sw" | "se";

// On-screen (canvas-space) positions of an item's four resize-handle corners, accounting for its
// current rotation - what BoardCanvas draws handle chrome at and hit-tests drag starts against.
export function resizeHandlePoints(item: BoardItem): Record<ResizeCorner, { x: number; y: number }> {
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  const local: Record<ResizeCorner, { x: number; y: number }> = {
    nw: { x: item.x, y: item.y },
    ne: { x: item.x + item.width, y: item.y },
    sw: { x: item.x, y: item.y + item.height },
    se: { x: item.x + item.width, y: item.y + item.height },
  };
  return {
    nw: rotatePoint(local.nw.x, local.nw.y, cx, cy, item.rotation),
    ne: rotatePoint(local.ne.x, local.ne.y, cx, cy, item.rotation),
    sw: rotatePoint(local.sw.x, local.sw.y, cx, cy, item.rotation),
    se: rotatePoint(local.se.x, local.se.y, cx, cy, item.rotation),
  };
}

// Canvas-space position of the rotate handle - a fixed offset above the box's local top edge,
// rotated along with the box, so it always sits just outside whichever edge is currently "up".
export function rotateHandlePoint(item: BoardItem, offset = 28): { x: number; y: number } {
  const cx = item.x + item.width / 2;
  const cy = item.y + item.height / 2;
  return rotatePoint(cx, item.y - offset, cx, cy, item.rotation);
}

// Generic over T so a BoardImage stays a BoardImage and a BoardText stays a BoardText through the
// operation (a plain BoardItem param/return would collapse the result back to the union, forcing
// every caller to re-narrow by `.kind` even when they already know which one they started with).
export function applyMove<T extends BoardItem>(item: T, dx: number, dy: number): T {
  return { ...item, x: item.x + dx, y: item.y + dy, updatedAt: Date.now() };
}

// Resizes by dragging one corner, keeping the *opposite* corner fixed - pointer coordinates are
// first brought into the box's own local (unrotated) frame so this works the same regardless of
// the box's current rotation. `minSize` prevents the box collapsing to zero/negative.
export function applyResize<T extends BoardItem>(image: T, corner: ResizeCorner, pointerX: number, pointerY: number, minSize = 24): T {
  const cx = image.x + image.width / 2;
  const cy = image.y + image.height / 2;
  const local = unrotatePoint(pointerX, pointerY, cx, cy, image.rotation);

  const left = corner === "nw" || corner === "sw" ? local.x : image.x;
  const right = corner === "ne" || corner === "se" ? local.x : image.x + image.width;
  const top = corner === "nw" || corner === "ne" ? local.y : image.y;
  const bottom = corner === "sw" || corner === "se" ? local.y : image.y + image.height;

  const x = Math.min(left, right - minSize);
  const y = Math.min(top, bottom - minSize);
  return { ...image, x, y, width: Math.max(minSize, right - x), height: Math.max(minSize, bottom - y), updatedAt: Date.now() };
}

export function applyRotate<T extends BoardItem>(image: T, pointerX: number, pointerY: number): T {
  const cx = image.x + image.width / 2;
  const cy = image.y + image.height / 2;
  const rotation = Math.atan2(pointerY - cy, pointerX - cx) + Math.PI / 2;
  return { ...image, rotation, updatedAt: Date.now() };
}

// ---- Group resize/rotate (multi-selection) ---------------------------------------------------
//
// Single-item resize/rotate above (applyResize/applyRotate) reshape that one item's own box. A
// multi-selection needs a different operation entirely - resizing/rotating the SELECTION as one
// shape, the same convention every design tool with a multi-select uses. These three are what
// BoardCanvas.tsx's group drag branch (selectedIds.size > 1) calls instead of the single-item ones.

export interface GroupBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Axis-aligned bounding box of the WHOLE selection, computed from each item's own ROTATED corners
// (resizeHandlePoints already does the rotation math) rather than its raw x/y/width/height - a
// tilted item's true on-screen footprint is bigger than its unrotated box, and the group's handles
// need to actually enclose what's visibly selected.
export function groupBoundingBox(items: BoardItem[]): GroupBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    for (const corner of Object.values(resizeHandlePoints(item))) {
      minX = Math.min(minX, corner.x);
      minY = Math.min(minY, corner.y);
      maxX = Math.max(maxX, corner.x);
      maxY = Math.max(maxY, corner.y);
    }
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// Scales every item's position AND size around a fixed anchor (the bounding-box corner OPPOSITE
// whichever handle is being dragged) by the same factor on each axis - each item's own `rotation`
// is left untouched, only its box moves/resizes. A fully rotation-aware group resize (re-deriving
// each rotated child's true footprint under the new scale) is a substantially harder affine-
// transform problem for comparatively little practical gain over this simpler, still-correct-for-
// the-common-case version.
export function applyGroupResize(items: BoardItem[], anchorX: number, anchorY: number, scaleX: number, scaleY: number): BoardItem[] {
  const now = Date.now();
  return items.map((item) => ({
    ...item,
    x: anchorX + (item.x - anchorX) * scaleX,
    y: anchorY + (item.y - anchorY) * scaleY,
    width: Math.max(8, item.width * Math.abs(scaleX)),
    height: Math.max(8, item.height * Math.abs(scaleY)),
    updatedAt: now,
  }));
}

// Rotates the WHOLE selection as one rigid body around a shared center: every item's own rotation
// increases by the same `deltaAngle`, AND every item's position orbits that same center by the same
// angle. Without the orbit this would just spin each item in place independently - "rotate" for a
// multi-selection means swinging the group around together, the same convention Figma/etc. use.
export function applyGroupRotate(items: BoardItem[], centerX: number, centerY: number, deltaAngle: number): BoardItem[] {
  const now = Date.now();
  return items.map((item) => {
    const center = rotatePoint(item.x + item.width / 2, item.y + item.height / 2, centerX, centerY, deltaAngle);
    return { ...item, x: center.x - item.width / 2, y: center.y - item.height / 2, rotation: item.rotation + deltaAngle, updatedAt: now };
  });
}

// ---- Auto-layout ("arrange side by side") ---------------------------------------------------
//
// A one-shot toolbar action, not continuous/live layout - free drag/resize is the default
// interaction; this just gives "arrange side by side" a fast starting point. Not constrained by
// (or reading) the document's current canvasWidth/canvasHeight - a fixed size only ever meant
// squeezing rows shorter as more images got added, or leaving dead space on whichever side the
// content doesn't reach. Instead it reports back the width and height the row it just laid out
// actually needs; the caller (BoardEditor) applies that via a canvas-size command, so the board
// grows or shrinks to fit.
export interface AutoLayoutResult {
  images: BoardImage[];
  canvasWidth: number;
  canvasHeight: number;
}

// Lays every image left-to-right at a common row height (their average current height), wrapping
// to a new row when the next image would overflow `maxWidth`. Rotation resets to 0 - a tilted
// image in a tidy row would overhang its neighbors, defeating the point of arranging one.
//
// `gap` is the same value as the board's own `padding` (BoardDocument) - one spacing concept
// governing both the mat border around the whole board *and* the space between arranged images,
// rather than two different things both called "padding." Callers should pass
// `resolveBoardPadding(doc)`, not `doc.padding` directly; this function also re-guards it, the
// same defense-in-depth paddedCanvasSize already applies, since a bad gap here would collapse
// every image's position/size to NaN exactly like the old ungaurded gridlineWidth did.
//
// `startY` lets a caller lay out just a *subset* of the board's images (e.g. a freshly-imported
// batch) starting below whatever's already there, rather than always from the very top - see
// BoardEditor.tsx's handleAddImages, which is the only caller that isn't "Arrange in a row" itself.
export function layoutImagesInRow(images: BoardImage[], maxWidth: number, gap: number, startY?: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const rowHeight = images.reduce((sum, img) => sum + img.height, 0) / images.length;

  let x = g;
  let y = startY ?? g;
  let tallestInRow = 0;
  // Rightmost edge actually reached by the current row's images, tracked separately from `x`
  // (which includes the trailing gap toward whatever image *would* come next) - what lets the
  // returned canvasWidth hug the real content instead of always echoing back the `maxWidth` wrap
  // boundary, which is usually wider than any row actually fills.
  let rowRight = 0;
  let maxRowRight = 0;
  const now = Date.now();

  const placed = images.map((image) => {
    const aspect = image.width / Math.max(1, image.height);
    const height = rowHeight;
    const width = height * aspect;

    if (x !== g && x + width > maxWidth - g) {
      maxRowRight = Math.max(maxRowRight, rowRight);
      x = g;
      y += tallestInRow + g;
      tallestInRow = 0;
    }

    const placedImage: BoardImage = { ...image, x, y, width, height, rotation: 0, updatedAt: now };
    x += width + g;
    rowRight = x - g;
    tallestInRow = Math.max(tallestInRow, height);
    return placedImage;
  });
  maxRowRight = Math.max(maxRowRight, rowRight);

  return { images: placed, canvasWidth: maxRowRight + g, canvasHeight: y + tallestInRow + g };
}

// A single common "footprint" size for every image in an auto-layout that deliberately normalizes
// size (grid/circle/fan - unlike layoutImagesInRow, which preserves each image's own aspect ratio
// at a shared row height). Geometric mean of each image's current width/height, averaged across the
// batch, then rounded - keeps the new layout's overall scale in the same ballpark as whatever the
// images were before, rather than snapping to an arbitrary fixed constant that'd feel disconnected
// from a board someone already has images placed on.
function commonFootprint(images: BoardImage[]): number {
  const avg = images.reduce((sum, img) => sum + Math.sqrt(Math.max(1, img.width) * Math.max(1, img.height)), 0) / images.length;
  return Math.max(60, Math.round(avg));
}

// Lays every image into a uniform square grid (Instagram-style) - equal-size cells regardless of
// each photo's own aspect ratio, relying on renderBoardImage's existing cover-fit to crop each
// photo to fill its cell rather than letterboxing it. Columns = ceil(sqrt(n)), which keeps the
// overall shape roughly square for any image count. Rotation resets to 0, same reasoning
// layoutImagesInRow gives for why a tidy arrangement and per-image tilt don't mix.
export function layoutImagesInGrid(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const columns = Math.max(1, Math.ceil(Math.sqrt(images.length)));
  const rows = Math.ceil(images.length / columns);
  const now = Date.now();

  const placed = images.map((image, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    return { ...image, x: g + col * (cell + g), y: g + row * (cell + g), width: cell, height: cell, rotation: 0, updatedAt: now };
  });

  return { images: placed, canvasWidth: columns * cell + (columns + 1) * g, canvasHeight: rows * cell + (rows + 1) * g };
}

// Evenly spaces every image, same uniform size as layoutImagesInGrid, around the circumference of
// a ring - a clean rosette/wreath look. Radius is derived from how much circumference `images.length`
// cells of size `cell` (plus a gap between each) actually need, so the ring never looks over- or
// under-crowded regardless of image count; MIN_RADIUS_FACTOR keeps 2-3 images from collapsing to a
// tiny, huddled circle. Every image stays upright (rotation 0) rather than rotated to face outward -
// reads as a deliberate wreath rather than a spinning pinwheel. Each tile's own cornerRadius is set
// to exactly half its (square) side, which renderBoardImage's roundedRectPath already clamps to
// min(radius, w/2, h/2) - so this turns every tile into a true circular photo, matching the ring
// shape they're arranged in, rather than square photos merely positioned along a circular path.
const MIN_RADIUS_FACTOR = 1.6;

function ringRadius(count: number, cell: number, gap: number): number {
  const circumferenceNeeded = count * (cell + gap);
  return Math.max((cell / 2) * MIN_RADIUS_FACTOR, circumferenceNeeded / (2 * Math.PI));
}

export function layoutImagesInCircle(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const radius = ringRadius(images.length, cell, g);
  const canvasSize = radius * 2 + cell + g * 2;
  const center = canvasSize / 2;
  const now = Date.now();

  const placed = images.map((image, i) => {
    // Starts at 12 o'clock (angle = -90deg) and goes clockwise, matching a clock face - an
    // arbitrary but predictable starting point rather than 3 o'clock (angle 0), which would put
    // the first image at an unremarkable side position instead of "up top."
    const angle = (i / images.length) * Math.PI * 2 - Math.PI / 2;
    const cx = center + radius * Math.cos(angle);
    const cy = center + radius * Math.sin(angle);
    return { ...image, x: cx - cell / 2, y: cy - cell / 2, width: cell, height: cell, cornerRadius: cell / 2, rotation: 0, updatedAt: now };
  });

  return { images: placed, canvasWidth: canvasSize, canvasHeight: canvasSize };
}

// Same wreath as layoutImagesInCircle, except one image (`heroId` if it's actually in this batch,
// else the first image) sits large in the middle and everyone else forms the ring around it - a
// "featured photo" layout. The ring's radius is widened (heroCell/2 + gap on top of the usual
// ringRadius) whenever that's larger than what the ring images alone would need, so the hero's own
// footprint never overlaps the ring - relevant for small rings (2-3 photos) where the plain
// circumference-based radius would otherwise land inside the hero.
export function layoutImagesInCircleWithCenter(images: BoardImage[], gap: number, heroId?: string): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  if (images.length === 1) return layoutImagesInGrid(images, gap); // nothing to ring around a lone image
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;

  const heroIndex = Math.max(0, images.findIndex((img) => img.id === heroId));
  const hero = images[heroIndex];
  const ringImages = images.filter((_, i) => i !== heroIndex);

  const ringCell = commonFootprint(ringImages);
  const heroCell = commonFootprint([hero]) * 1.8;
  const radius = Math.max(ringRadius(ringImages.length, ringCell, g), heroCell / 2 + g + ringCell / 2);
  const canvasSize = radius * 2 + ringCell + g * 2;
  const center = canvasSize / 2;
  const now = Date.now();

  // Both hero and ring get their own cornerRadius = half their (square) side - same "true circle,
  // not just a circular path" reasoning as layoutImagesInCircle above, applied at each tile's own
  // size so the larger hero circle and the smaller ring circles both render perfectly round.
  const placedHero: BoardImage = {
    ...hero,
    x: center - heroCell / 2,
    y: center - heroCell / 2,
    width: heroCell,
    height: heroCell,
    cornerRadius: heroCell / 2,
    rotation: 0,
    updatedAt: now,
  };
  const placedRing = ringImages.map((image, i) => {
    const angle = (i / ringImages.length) * Math.PI * 2 - Math.PI / 2;
    const cx = center + radius * Math.cos(angle);
    const cy = center + radius * Math.sin(angle);
    return { ...image, x: cx - ringCell / 2, y: cy - ringCell / 2, width: ringCell, height: ringCell, cornerRadius: ringCell / 2, rotation: 0, updatedAt: now };
  });

  // Hero drawn first (bottom of z-order) so every ring image's border/shadow reads as sitting
  // slightly on top of it if the two ever touch - a hero that visually "hosts" the ring rather
  // than the reverse.
  return { images: [placedHero, ...placedRing], canvasWidth: canvasSize, canvasHeight: canvasSize };
}

// Loose, overlapping "photos scattered on a table" layout - each image at a common size, heavily
// overlapping its neighbor (OVERLAP_FACTOR), with a deterministic per-slot tilt/vertical-offset
// pulled from a small repeating pattern rather than real randomness: re-running this on the exact
// same images always produces the exact same board (this file's own "pure functions only" rule at
// top - randomness would make the result unreproducible and, worse, different on every undo/redo
// replay). Later images sit on top (z-order = array order, last = topmost), so the fan reads
// left-to-right the same way a hand of cards does.
const FAN_TILT_DEGREES = [-8, 5, -6, 7, -4, 8, -5, 6];
const FAN_VERTICAL_OFFSET_FACTOR = [0.18, -0.12, 0.22, -0.2, 0.1, -0.16, 0.24, -0.1];
const OVERLAP_FACTOR = 0.55;

export function layoutImagesInFan(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const step = cell * OVERLAP_FACTOR;
  const maxVerticalOffset = cell * Math.max(...FAN_VERTICAL_OFFSET_FACTOR.map(Math.abs));
  // A tilted square's axis-aligned bounding box is wider/taller than the square itself
  // (cell * (|cos| + |sin|)) - without accounting for that, a corner of the first/last/tallest-
  // tilted image would poke past canvasWidth/canvasHeight and get clipped, since the canvas element
  // is sized exactly to those dimensions (see renderBoardToCanvas/paddedCanvasSize). Computed once
  // from the whole fixed tilt set (not per-image) since `cell` is common to every image here.
  const maxTiltMargin = Math.max(
    ...FAN_TILT_DEGREES.map((deg) => {
      const rad = (deg * Math.PI) / 180;
      return (cell * (Math.abs(Math.cos(rad)) + Math.abs(Math.sin(rad))) - cell) / 2;
    })
  );
  const now = Date.now();

  const placed = images.map((image, i) => {
    const tilt = (FAN_TILT_DEGREES[i % FAN_TILT_DEGREES.length] * Math.PI) / 180;
    const verticalOffset = cell * FAN_VERTICAL_OFFSET_FACTOR[i % FAN_VERTICAL_OFFSET_FACTOR.length];
    return {
      ...image,
      x: g + maxTiltMargin + i * step,
      y: g + maxTiltMargin + maxVerticalOffset + verticalOffset,
      width: cell,
      height: cell,
      rotation: tilt,
      updatedAt: now,
    };
  });

  const canvasWidth = g * 2 + maxTiltMargin * 2 + (images.length - 1) * step + cell;
  const canvasHeight = g * 2 + maxTiltMargin * 2 + maxVerticalOffset * 2 + cell;
  return { images: placed, canvasWidth, canvasHeight };
}

// Pinterest-style column layout: unlike every other auto-layout above, this one does NOT normalize
// every image to a common square footprint - it keeps each photo's own aspect ratio (same
// commonFootprint-free approach layoutImagesInRow uses, just packed into columns instead of one
// row) and lets column heights differ. Columns = ceil(sqrt(n)), matching layoutImagesInGrid's own
// column-count choice, so switching between Grid and Masonry on the same board doesn't jump
// between wildly different densities. Column WIDTH still comes from commonFootprint (a shared
// target width every image is scaled to, aspect preserved) - only height varies per image.
export function layoutImagesInMasonry(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const colWidth = commonFootprint(images);
  const columns = Math.max(1, Math.ceil(Math.sqrt(images.length)));
  // Running bottom edge of each column, in board space (already includes the leading gap) - the
  // classic masonry/Pinterest packing rule: each new tile goes into whichever column is currently
  // shortest, so the columns fill up roughly evenly regardless of how tall any individual photo is.
  const columnBottoms = new Array(columns).fill(g);
  const now = Date.now();

  const placed = images.map((image) => {
    const aspect = image.height / Math.max(1, image.width);
    const height = colWidth * aspect;
    let col = 0;
    for (let c = 1; c < columns; c++) {
      if (columnBottoms[c] < columnBottoms[col]) col = c;
    }
    const x = g + col * (colWidth + g);
    const y = columnBottoms[col];
    columnBottoms[col] = y + height + g;
    return { ...image, x, y, width: colWidth, height, rotation: 0, updatedAt: now };
  });

  return { images: placed, canvasWidth: columns * colWidth + (columns + 1) * g, canvasHeight: Math.max(...columnBottoms) };
}

// A structured, orderly stepped overlap along a diagonal - the "tidy" counterpart to Fan's loose
// scatter: same uniform square footprint per tile (commonFootprint, no forced cornerRadius - this
// one stays rectangular, not round), but no rotation and no per-slot offset pattern, just a
// constant step down and to the right. Later tiles sit on top, reading as a stack of photos nudged
// into a staircase rather than dropped.
const CASCADE_OVERLAP_FACTOR = 0.35;

export function layoutImagesInCascade(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const step = cell * CASCADE_OVERLAP_FACTOR;
  const now = Date.now();

  const placed = images.map((image, i) => ({ ...image, x: g + i * step, y: g + i * step, width: cell, height: cell, rotation: 0, updatedAt: now }));

  const span = g * 2 + (images.length - 1) * step + cell;
  return { images: placed, canvasWidth: span, canvasHeight: span };
}

// Sunflower/phyllotaxis spiral (Vogel's model): r(i) = c*sqrt(i), theta(i) = i*GOLDEN_ANGLE. Unlike
// a naive spiral (constant angle step per ring, which visibly bands into arms), the golden-angle
// increment is famously the one value that keeps every point's neighbors evenly spaced all the way
// from center to edge - the same packing nature uses for sunflower seeds and pinecone scales. Each
// tile gets the same "true circle" cornerRadius treatment as layoutImagesInCircle - a spiral of
// square photos would read as a grid gone crooked; round tiles read as the deliberate bubbles this
// is going for.
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ≈137.5°, radians

export function layoutImagesInSpiral(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const n = images.length;
  // In Vogel's model each point "owns" an average area of pi*c^2 (the disc packing is uniform-
  // density by construction), so the average nearest-neighbor spacing works out to c*sqrt(pi) -
  // solved here for c so that spacing matches (cell + gap) regardless of how many images there are,
  // the same reasoning ringRadius uses for layoutImagesInCircle's own sizing.
  const c = (cell + g) / Math.sqrt(Math.PI);
  const maxRadius = c * Math.sqrt(n);
  const canvasSize = maxRadius * 2 + cell + g * 2;
  const center = canvasSize / 2;
  const now = Date.now();

  const placed = images.map((image, i) => {
    // i+1, not i: keeps the very first tile off dead-center (r=0), so it reads as the spiral's
    // innermost coil rather than a stray photo someone forgot to place.
    const r = c * Math.sqrt(i + 1);
    const angle = i * GOLDEN_ANGLE;
    const cx = center + r * Math.cos(angle);
    const cy = center + r * Math.sin(angle);
    return { ...image, x: cx - cell / 2, y: cy - cell / 2, width: cell, height: cell, cornerRadius: cell / 2, rotation: 0, updatedAt: now };
  });

  return { images: placed, canvasWidth: canvasSize, canvasHeight: canvasSize };
}

// Parametric heart curve (x=16sin^3 t, y=13cos t - 5cos 2t - 2cos 3t - cos 4t is the textbook
// formula; y is negated here since it's derived assuming math's y-up convention and this file's
// document space is y-down - without the flip the cusp would land at the top, an upside-down
// heart). HEART_GEOMETRY is this curve's own bounding box and total arc length, sampled once at
// module load (a fixed, images-independent property of the curve itself) so layoutImagesInHeart
// below can normalize any image count onto it without re-deriving the curve's shape every call.
function rawHeartPoint(t: number): { x: number; y: number } {
  const x = 16 * Math.sin(t) ** 3;
  const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
  return { x, y };
}

const HEART_SAMPLE_COUNT = 720;

function computeHeartGeometry(): { minX: number; maxX: number; minY: number; maxY: number; perimeter: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let perimeter = 0;
  let prev = rawHeartPoint(0);
  for (let i = 1; i <= HEART_SAMPLE_COUNT; i++) {
    const point = rawHeartPoint((i / HEART_SAMPLE_COUNT) * Math.PI * 2);
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
    perimeter += Math.hypot(point.x - prev.x, point.y - prev.y);
    prev = point;
  }
  return { minX, maxX, minY, maxY, perimeter };
}

const HEART_GEOMETRY = computeHeartGeometry();

export function layoutImagesInHeart(images: BoardImage[], gap: number): AutoLayoutResult {
  if (images.length === 0) return { images, canvasWidth: 0, canvasHeight: 0 };
  const g = Number.isFinite(gap) ? Math.max(0, gap) : 0;
  const cell = commonFootprint(images);
  const heartWidth = HEART_GEOMETRY.maxX - HEART_GEOMETRY.minX;
  // Scale so `images.length` cells (plus a gap between each) fill the curve's own perimeter - same
  // "size the shape to the batch, not the other way round" approach ringRadius uses for Circle.
  // Floored at a minimum width (4 cells across) so 2-3 images still land on a recognizably
  // heart-shaped path with visible gaps between them, rather than collapsing the whole curve down
  // to a tiny cluster - the same reasoning MIN_RADIUS_FACTOR protects Circle's small-n case with.
  const minScale = (4 * cell) / heartWidth;
  const scale = Math.max(minScale, (images.length * (cell + g)) / HEART_GEOMETRY.perimeter);
  const offsetX = g + cell / 2 - HEART_GEOMETRY.minX * scale;
  const offsetY = g + cell / 2 - HEART_GEOMETRY.minY * scale;
  const now = Date.now();

  const placed = images.map((image, i) => {
    // Evenly spaced by curve PARAMETER t, not by arc length - the heart's parametrization isn't
    // uniform-speed, so tiles land slightly denser near the bottom cusp and sparser at the top
    // lobes. A true arc-length resampling would fix that, but the parameter-uniform version is
    // already unmistakably heart-shaped and far simpler - not worth the extra math for this.
    const t = (i / images.length) * Math.PI * 2;
    const raw = rawHeartPoint(t);
    const cx = raw.x * scale + offsetX;
    const cy = raw.y * scale + offsetY;
    return { ...image, x: cx - cell / 2, y: cy - cell / 2, width: cell, height: cell, cornerRadius: cell / 2, rotation: 0, updatedAt: now };
  });

  const canvasWidth = heartWidth * scale + cell + g * 2;
  const canvasHeight = (HEART_GEOMETRY.maxY - HEART_GEOMETRY.minY) * scale + cell + g * 2;
  return { images: placed, canvasWidth, canvasHeight };
}

// ---- Document mutation (pure) --------------------------------------------------------------------

export function applyCommand(doc: BoardDocument, command: BoardCommand): BoardDocument {
  const updatedAt = new Date().toISOString();
  switch (command.type) {
    case "add":
      return { ...doc, images: [...doc.images, command.item], updatedAt };
    case "delete":
      return { ...doc, images: doc.images.filter((img) => img.id !== command.item.id), updatedAt };
    case "edit":
      return { ...doc, images: doc.images.map((img) => (img.id === command.after.id ? command.after : img)), updatedAt };
    case "batch-edit": {
      const afterById = new Map(command.after.map((img) => [img.id, img]));
      return { ...doc, images: doc.images.map((img) => afterById.get(img.id) ?? img), updatedAt };
    }
    case "add-batch":
      return { ...doc, images: [...doc.images, ...command.items], updatedAt };
    case "delete-batch": {
      const removedIds = new Set(command.items.map((item) => item.id));
      return { ...doc, images: doc.images.filter((img) => !removedIds.has(img.id)), updatedAt };
    }
    case "reorder":
      return { ...doc, images: command.after, updatedAt };
    case "background":
      return { ...doc, backgroundColor: command.after, updatedAt };
    case "background-mode":
      return { ...doc, backgroundMode: command.after, updatedAt };
    case "background-grid":
      return { ...doc, backgroundGrid: command.after, updatedAt };
    case "background-image":
      return { ...doc, backgroundImage: command.after, updatedAt };
    case "background-gradient":
      return { ...doc, backgroundGradient: command.after, updatedAt };
    case "canvas-size":
      return { ...doc, canvasWidth: command.after.width, canvasHeight: command.after.height, updatedAt };
    case "padding":
      return { ...doc, padding: command.after, updatedAt };
  }
}

export function invertCommand(command: BoardCommand): BoardCommand {
  switch (command.type) {
    case "add":
      return { type: "delete", item: command.item };
    case "delete":
      return { type: "add", item: command.item };
    case "edit":
      return { type: "edit", before: command.after, after: command.before };
    case "batch-edit":
      return { type: "batch-edit", before: command.after, after: command.before };
    case "add-batch":
      return { type: "delete-batch", items: command.items };
    case "delete-batch":
      return { type: "add-batch", items: command.items };
    case "reorder":
      return { type: "reorder", before: command.after, after: command.before };
    case "background":
      return { type: "background", before: command.after, after: command.before };
    case "background-mode":
      return { type: "background-mode", before: command.after, after: command.before };
    case "background-grid":
      return { type: "background-grid", before: command.after, after: command.before };
    case "background-image":
      return { type: "background-image", before: command.after, after: command.before };
    case "background-gradient":
      return { type: "background-gradient", before: command.after, after: command.before };
    case "canvas-size":
      return { type: "canvas-size", before: command.after, after: command.before };
    case "padding":
      return { type: "padding", before: command.after, after: command.before };
  }
}
