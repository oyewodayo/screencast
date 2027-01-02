// src/editor/nativeTextRasterizer.ts
//
// Stage 6A HiDPI Canvas Text & Caption Rasterizer for the Native `wgpu::Surface` GPU Engine.
//
// Reuses Briefcast's canonical `renderTextOverlayToPng` (videoOverlayRender.ts) so custom fonts,
// strokes, pill corners, gradient fills, box borders, shadows, glow, and bold/italic/color runs
// render identically inside `WGSL_OVERLAY_COMPOSITE` for both live 60 fps preview and GPU Export.

import { renderTextOverlayToPng } from "../utils/videoOverlayRender";
import { clipOutputDuration, sourceToOutputOffset } from "../utils/clipTiming";
import type { CaptionTrack, Clip, TextOverlay } from "../utils/videoEditTypes";
import type { EngineNativeOverlayDescriptor } from "./engineClient";

const MAX_CACHE_ENTRIES = 96;
const pngCache = new Map<string, string>();

function cachePut(key: string, dataUrl: string): void {
  if (pngCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = pngCache.keys().next().value;
    if (oldest !== undefined) pngCache.delete(oldest);
  }
  pngCache.set(key, dataUrl);
}

function hashTextOverlay(o: TextOverlay, w: number, h: number): string {
  return JSON.stringify([
    o.id,
    w,
    h,
    o.text,
    o.color,
    o.backgroundColor,
    o.colorRuns,
    o.boldRuns,
    o.italicRuns,
    o.textAlign,
    o.strokeColor,
    o.strokeWidth,
    o.cornerStyle,
    o.padding,
    o.paddingX,
    o.lineHeight,
    o.textCase,
    o.fontFamily,
    o.letterSpacing,
    o.fill,
    o.boxFill,
    o.boxBorder,
    o.glow,
    o.shadow,
    o.width,
    o.height,
    o.fontSize,
  ]);
}

function rasterizeCaptionPillToPng(
  text: string,
  frameWidth: number,
  frameHeight: number,
  sizeMult: number,
  uppercase: boolean
): { dataUrl: string; widthFrac: number; heightFrac: number } | null {
  if (typeof document === "undefined" || !text.trim()) return null;
  const label = uppercase ? text.toUpperCase() : text;
  const fontPx = Math.max(18, Math.round(frameHeight * 0.044 * Math.max(0.5, Math.min(2.0, sizeMult))));
  const padX = Math.round(fontPx * 0.55);
  const padY = Math.round(fontPx * 0.28);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const fontSpec = `700 ${fontPx}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.font = fontSpec;
  const measured = ctx.measureText(label);
  const maxBoxW = Math.round(frameWidth * 0.88);
  const boxW = Math.min(maxBoxW, Math.max(64, Math.ceil(measured.width) + padX * 2));
  const boxH = Math.max(32, Math.ceil(fontPx * 1.3) + padY * 2);

  canvas.width = boxW;
  canvas.height = boxH;
  const r = Math.min(boxH * 0.35, 16);

  ctx.fillStyle = "rgba(10, 10, 12, 0.78)";
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(0, 0, boxW, boxH, r);
  } else {
    ctx.rect(0, 0, boxW, boxH);
  }
  ctx.fill();

  ctx.font = fontSpec;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.1));
  ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
  ctx.strokeText(label, boxW / 2, boxH / 2 + 1, boxW - padX * 1.5);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(label, boxW / 2, boxH / 2 + 1, boxW - padX * 1.5);

  return {
    dataUrl: canvas.toDataURL("image/png"),
    widthFrac: Math.min(0.95, boxW / Math.max(1, frameWidth)),
    heightFrac: Math.min(0.35, boxH / Math.max(1, frameHeight)),
  };
}

/**
 * Rasterizes `textOverlays` and enabled `captions` into cached HiDPI transparent PNG overlays
 * consumed directly by `WGSL_OVERLAY_COMPOSITE` on the 60 fps `wgpu::Surface` and GPU Export.
 */
export function buildNativeTextAndCaptionOverlays(options: {
  textOverlays: ReadonlyArray<TextOverlay>;
  captions?: CaptionTrack | null;
  clips: ReadonlyArray<Clip>;
  width: number;
  height: number;
}): EngineNativeOverlayDescriptor[] {
  const { textOverlays, captions, clips, width, height } = options;
  if (typeof document === "undefined") return [];

  const frameW = Math.max(320, Math.round(width));
  const frameH = Math.max(320, Math.round(height));
  const out: EngineNativeOverlayDescriptor[] = [];

  for (const t of textOverlays) {
    if (!t.text.trim() || t.endTime <= t.startTime) continue;
    const hash = hashTextOverlay(t, frameW, frameH);
    let dataUrl = pngCache.get(hash);
    if (!dataUrl) {
      const rendered = renderTextOverlayToPng(t, frameW, frameH);
      if (!rendered?.dataUrl) continue;
      dataUrl = rendered.dataUrl;
      cachePut(hash, dataUrl);
    }
    const key = `overlay::text::${t.id}::${hash.length}`;
    out.push({
      id: `text-${t.id}`,
      sourcePath: key,
      isImage: true,
      inlinePngBase64: dataUrl,
      startTime: t.startTime,
      endTime: t.endTime,
      x: t.x,
      y: t.y,
      width: Math.max(0.02, t.width),
      height: Math.max(0.02, t.height),
      opacity: 1,
      rotationDeg: t.rotation ?? 0,
      cornerRadius: 0,
      flipHorizontal: false,
      blendMode: t.blendMode ?? "normal",
      zIndex: 80 + (t.layer ?? 1),
    });
  }

  // Group enabled caption words into readable timed lines mapped onto output timeline seconds.
  if (captions?.settings?.enabled && captions.transcripts) {
    const maxWords = Math.max(2, captions.settings.maxWordsPerLine || 6);
    const sizeMult = captions.settings.size || 1;
    const uppercase = Boolean(captions.settings.uppercase);
    const pos = captions.settings.position ?? "bottom";
    const offset = captions.settings.offset ?? 0.08;

    let accOut = 0;
    let cueIdx = 0;
    for (const clip of clips) {
      const clipOutDur = clipOutputDuration(clip);
      const words = captions.transcripts[clip.sourcePath];
      if (Array.isArray(words) && words.length > 0) {
        const visible = words.filter(
          (w) => w.end > clip.start + 1e-3 && w.start < clip.end - 1e-3
        );
        for (let i = 0; i < visible.length; i += maxWords) {
          const chunk = visible.slice(i, i + maxWords);
          if (chunk.length === 0) continue;
          const sSrc = Math.max(clip.start, chunk[0].start);
          const eSrc = Math.min(clip.end, chunk[chunk.length - 1].end);
          if (eSrc <= sSrc + 0.02) continue;
          const startTime = accOut + sourceToOutputOffset(clip, sSrc);
          const endTime = accOut + sourceToOutputOffset(clip, eSrc);
          const text = chunk.map((w) => w.text.trim()).filter(Boolean).join(" ");
          if (!text) continue;

          const capHash = `cap|${frameW}|${frameH}|${sizeMult}|${uppercase}|${text}`;
          let dataUrl = pngCache.get(capHash);
          let wFrac = 0.72;
          let hFrac = 0.08;
          const raster = rasterizeCaptionPillToPng(text, frameW, frameH, sizeMult, uppercase);
          if (!raster) continue;
          if (!dataUrl) {
            dataUrl = raster.dataUrl;
            cachePut(capHash, dataUrl);
          }
          wFrac = raster.widthFrac;
          hFrac = raster.heightFrac;

          const y =
            pos === "top"
              ? Math.max(0.02, offset)
              : pos === "middle"
              ? 0.5 - hFrac * 0.5
              : Math.min(0.96 - hFrac, 1 - offset - hFrac);

          out.push({
            id: `caption-${cueIdx++}`,
            sourcePath: `overlay::caption::${cueIdx}::${text.length}`,
            isImage: true,
            inlinePngBase64: dataUrl,
            startTime,
            endTime,
            x: (1 - wFrac) * 0.5,
            y,
            width: wFrac,
            height: hFrac,
            opacity: 1,
            rotationDeg: 0,
            cornerRadius: 0,
            flipHorizontal: false,
            blendMode: "normal",
            zIndex: 200,
          });
        }
      }
      accOut += clipOutDur;
    }
  }

  return out;
}
