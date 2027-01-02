// src/editor/studio/VirtualTimelineCanvas.tsx
//
// High-DPI Canvas-Virtualized N-Track Timeline renderer (Stage 1).
// Renders 1,000+ clips across symmetric V1..Vn / A1..An tracks, SMPTE ruler ticks,
// markers, transition badges, and playhead at 60-120 fps via viewport frustum culling.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ENGINE_FPS,
  formatSmpteTicks,
  secondsToTicks,
  type EngineFrameRate,
} from "../engineClient";
import {
  getWaveformPeaks,
  PEAKS_PER_SECOND,
  sliceWaveformWindow,
} from "../../utils/audioWaveform";
import {
  subscribeVideoFrames,
  type CachedFrame,
} from "../../utils/videoFrameCache";
import {
  computeVisibleItemRects,
  computeVisibleTrackBands,
  hitTestVisibleItems,
  pickRulerStepSeconds,
  type VirtualTimelineItem,
  type VirtualTimelineTrack,
  type VirtualViewport,
} from "./virtualTimelineMath";

const MAX_THUMB_CACHE = 256;
type CachedThumbEntry = HTMLImageElement | "loading" | "error";
const thumbImageCache = new Map<string, CachedThumbEntry>();
const audioPeaksMemCache = new Map<string, Float32Array | "loading" | "error">();

function resolveThumbUrl(src: string): string {
  if (/^(https?:|data:|blob:|asset:)/i.test(src)) return src;
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    try {
      return convertFileSrc(src);
    } catch {
      return src;
    }
  }
  return src;
}

function getOrLoadThumbImage(
  key: string,
  url: string,
  onReady: () => void
): HTMLImageElement | null {
  const existing = thumbImageCache.get(key);
  if (existing instanceof HTMLImageElement) {
    // Refresh LRU order
    thumbImageCache.delete(key);
    thumbImageCache.set(key, existing);
    return existing;
  }
  if (existing === "loading" || existing === "error") return null;

  if (thumbImageCache.size >= MAX_THUMB_CACHE) {
    const oldest = thumbImageCache.keys().next().value;
    if (oldest !== undefined) thumbImageCache.delete(oldest);
  }
  thumbImageCache.set(key, "loading");

  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    thumbImageCache.set(key, img);
    onReady();
  };
  img.onerror = () => {
    thumbImageCache.set(key, "error");
  };
  img.src = url;
  return null;
}

function pickNearestFrame(frames: readonly CachedFrame[], timeSec: number): CachedFrame | null {
  if (frames.length === 0) return null;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].time < timeSec) lo = mid + 1;
    else hi = mid;
  }
  if (
    lo > 0 &&
    Math.abs(frames[lo - 1].time - timeSec) <= Math.abs(frames[lo].time - timeSec)
  ) {
    return frames[lo - 1];
  }
  return frames[lo];
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number
): void {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (iw <= 0 || ih <= 0 || dw <= 0 || dh <= 0) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

export interface VirtualTimelineMarker {
  id: string;
  timeSec: number;
  label: string;
  color: string;
}

export interface VirtualTimelineCanvasProps {
  tracks: readonly VirtualTimelineTrack[];
  markers?: readonly VirtualTimelineMarker[];
  playheadSec: number;
  pxPerSec: number;
  scrollLeftPx: number;
  scrollTopPx?: number;
  fps?: EngineFrameRate;
  dropFrame?: boolean;
  onSeek?: (seconds: number) => void;
  onSelectItem?: (item: VirtualTimelineItem, zone: "start" | "body" | "end") => void;
  className?: string;
}

const RULER_HEIGHT_PX = 24;
const TRACK_GAP_PX = 4;

export const VirtualTimelineCanvas: React.FC<VirtualTimelineCanvasProps> = ({
  tracks,
  markers = [],
  playheadSec,
  pxPerSec,
  scrollLeftPx,
  scrollTopPx = 0,
  fps = ENGINE_FPS.FPS_30,
  dropFrame = false,
  onSeek,
  onSelectItem,
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 180 });
  const [mediaRevision, setMediaRevision] = useState(0);
  const repaintRafRef = useRef<number | null>(null);
  const videoFramesByPathRef = useRef<Map<string, CachedFrame[]>>(new Map());

  const scheduleMediaRepaint = useRef(() => {});
  scheduleMediaRepaint.current = () => {
    if (repaintRafRef.current !== null) return;
    repaintRafRef.current = requestAnimationFrame(() => {
      repaintRafRef.current = null;
      setMediaRevision((n) => n + 1);
    });
  };

  useEffect(
    () => () => {
      if (repaintRafRef.current !== null) {
        cancelAnimationFrame(repaintRafRef.current);
        repaintRafRef.current = null;
      }
    },
    []
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setSize({
        width: Math.max(1, Math.floor(rect.width)),
        height: Math.max(1, Math.floor(rect.height)),
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const viewport: VirtualViewport = useMemo(
    () => ({
      scrollLeftPx,
      scrollTopPx,
      widthPx: size.width,
      heightPx: size.height,
      pxPerSec: Math.max(2, pxPerSec),
      rulerHeightPx: RULER_HEIGHT_PX,
      trackGapPx: TRACK_GAP_PX,
    }),
    [scrollLeftPx, scrollTopPx, size.width, size.height, pxPerSec]
  );

  const visibleBands = useMemo(
    () => computeVisibleTrackBands(tracks, viewport),
    [tracks, viewport]
  );
  const visibleRects = useMemo(
    () => computeVisibleItemRects(tracks, viewport),
    [tracks, viewport]
  );

  // Subscribe only to currently visible video source paths so filmstrip frames decode lazily
  // using Briefcast's shared `videoFrameCache`.
  const visibleVideoKey = useMemo(() => {
    const paths = new Set<string>();
    for (const r of visibleRects) {
      if (r.item.mediaKind === "video" && r.item.sourcePath) {
        paths.add(r.item.sourcePath);
      }
    }
    return Array.from(paths).sort().join("\n");
  }, [visibleRects]);

  useEffect(() => {
    if (!visibleVideoKey) return;
    const paths = visibleVideoKey.split("\n").filter(Boolean);
    const unsubs = paths.map((p) =>
      subscribeVideoFrames(p, (frames) => {
        videoFramesByPathRef.current.set(p, frames);
        scheduleMediaRepaint.current();
      })
    );
    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [visibleVideoKey]);

  // Fetch audio waveform peaks lazily for currently visible audio tracks.
  const visibleAudioKey = useMemo(() => {
    const paths = new Set<string>();
    for (const r of visibleRects) {
      if (r.item.mediaKind === "audio" && r.item.sourcePath) {
        paths.add(r.item.sourcePath);
      }
    }
    return Array.from(paths).sort().join("\n");
  }, [visibleRects]);

  useEffect(() => {
    if (!visibleAudioKey) return;
    const paths = visibleAudioKey.split("\n").filter(Boolean);
    let alive = true;
    for (const p of paths) {
      if (audioPeaksMemCache.has(p)) continue;
      audioPeaksMemCache.set(p, "loading");
      void getWaveformPeaks(p)
        .then((peaks) => {
          audioPeaksMemCache.set(p, peaks);
          if (alive) scheduleMediaRepaint.current();
        })
        .catch(() => {
          audioPeaksMemCache.set(p, "error");
        });
    }
    return () => {
      alive = false;
    };
  }, [visibleAudioKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(size.width * dpr);
    const targetH = Math.round(size.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = "#0a0a0c";
    ctx.fillRect(0, 0, size.width, size.height);

    // Track lane backgrounds
    for (const band of visibleBands) {
      ctx.fillStyle = band.track.kind === "video" ? "#121318" : "#0e1514";
      ctx.fillRect(0, band.y, size.width, band.height);
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      ctx.fillRect(0, band.y + band.height - 1, size.width, 1);
    }

    // Visible items (O(visible) frustum-culled, with real photo/video thumbnails & audio waveforms)
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    let newLoadsThisFrame = 0;

    for (const r of visibleRects) {
      const radius = Math.min(4, r.width / 2, r.height / 2);
      const visLeft = Math.max(0, r.x);
      const visRight = Math.min(size.width, r.x + r.width);
      const visW = visRight - visLeft;
      if (visW <= 0) continue;

      // Base color card (acts as instant placeholder while thumbnail/waveform decodes)
      ctx.fillStyle = r.item.muted ? "rgba(115,115,115,0.45)" : r.item.color;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.width, r.height, radius);
      ctx.fill();

      let drewVisualMedia = false;

      // 1) Photo / Image thumbnail
      if (r.item.mediaKind === "image" && r.item.sourcePath && r.width >= 6) {
        const key = `img::${r.item.sourcePath}`;
        const cached = thumbImageCache.get(key);
        const img =
          cached instanceof HTMLImageElement
            ? cached
            : newLoadsThisFrame < 24 && cached === undefined
            ? (() => {
                newLoadsThisFrame++;
                return getOrLoadThumbImage(
                  key,
                  resolveThumbUrl(r.item.sourcePath!),
                  () => scheduleMediaRepaint.current()
                );
              })()
            : null;
        if (img) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(r.x, r.y, r.width, r.height, radius);
          ctx.clip();
          if (r.item.muted) ctx.globalAlpha = 0.55;
          drawImageCover(ctx, img, r.x, r.y, r.width, r.height);
          ctx.restore();
          drewVisualMedia = true;
        }
      }

      // 2) Video filmstrip tiles (only across visible viewport span)
      if (r.item.mediaKind === "video" && r.item.sourcePath && r.width >= 10) {
        const frames = videoFramesByPathRef.current.get(r.item.sourcePath);
        if (frames && frames.length > 0) {
          const srcStart = r.item.sourceStartSec ?? 0;
          const srcEnd = r.item.sourceEndSec ?? srcStart + Math.max(0.05, r.item.endSec - r.item.startSec);
          const srcSpan = Math.max(0.001, srcEnd - srcStart);
          const tileW = Math.max(28, Math.round(r.height * (16 / 9)));
          const firstTile = Math.max(0, Math.floor((visLeft - r.x) / tileW));
          const lastTile = Math.min(
            Math.ceil(r.width / tileW) - 1,
            Math.floor((visRight - r.x) / tileW)
          );

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(r.x, r.y, r.width, r.height, radius);
          ctx.clip();
          if (r.item.muted) ctx.globalAlpha = 0.55;

          for (let ti = firstTile; ti <= lastTile; ti++) {
            const tx = r.x + ti * tileW;
            const frac = Math.min(1, Math.max(0, (ti * tileW + tileW * 0.5) / Math.max(1, r.width)));
            const sampleTime = srcStart + frac * srcSpan;
            const frame = pickNearestFrame(frames, sampleTime);
            if (!frame) continue;
            const fKey = `vid::${r.item.sourcePath}::${frame.time.toFixed(2)}`;
            const img = getOrLoadThumbImage(fKey, frame.src, () =>
              scheduleMediaRepaint.current()
            );
            if (img) {
              drawImageCover(ctx, img, tx, r.y, tileW + 0.5, r.height);
              drewVisualMedia = true;
            }
          }
          ctx.restore();
        }
      }

      // 3) Audio real waveform (sliced strictly to the visible viewport span)
      if (r.item.mediaKind === "audio" && r.item.sourcePath && visW >= 8) {
        const peaksEntry = audioPeaksMemCache.get(r.item.sourcePath);
        if (peaksEntry instanceof Float32Array && peaksEntry.length > 0) {
          const itemDur = Math.max(0.05, r.item.endSec - r.item.startSec);
          const trimStart = r.item.sourceStartSec ?? 0;
          const fullDur =
            r.item.sourceDurationSec && r.item.sourceDurationSec > 0
              ? r.item.sourceDurationSec
              : peaksEntry.length / PEAKS_PER_SECOND;
          const visStartFrac = (visLeft - r.x) / Math.max(1, r.width);
          const visEndFrac = (visRight - r.x) / Math.max(1, r.width);
          const sliceStart = trimStart + visStartFrac * itemDur;
          const sliceDur = Math.max(0.01, (visEndFrac - visStartFrac) * itemDur);
          const buckets = Math.max(4, Math.min(400, Math.floor(visW / 2.5)));
          const bars = sliceWaveformWindow(peaksEntry, fullDur, sliceStart, sliceDur, buckets);

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(r.x, r.y, r.width, r.height, radius);
          ctx.clip();
          // Subtle darker backing so waveform pops crisply
          ctx.fillStyle = r.item.muted ? "rgba(38,38,38,0.65)" : "rgba(6, 78, 59, 0.72)";
          ctx.fillRect(visLeft, r.y, visW, r.height);

          const midY = r.y + r.height * 0.54;
          const maxAmp = r.height * 0.42;
          const stepX = visW / bars.length;
          ctx.fillStyle = r.item.muted ? "rgba(212,212,216,0.45)" : "rgba(110, 231, 183, 0.9)";
          for (let bi = 0; bi < bars.length; bi++) {
            const amp = Math.max(1, bars[bi] * maxAmp);
            const bx = visLeft + bi * stepX;
            const bw = Math.max(1, stepX - 0.8);
            ctx.fillRect(bx, midY - amp, bw, amp * 2);
          }
          ctx.restore();
          drewVisualMedia = true;
        }
      }

      // Subtle scrim for readable text label over bright thumbnails
      if (r.width >= 40 && drewVisualMedia) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, r.width, r.height, radius);
        ctx.clip();
        if (r.item.mediaKind === "audio") {
          ctx.fillStyle = "rgba(0,0,0,0.45)";
          ctx.fillRect(r.x, r.y, Math.min(r.width, 140), 13);
        } else {
          const grad = ctx.createLinearGradient(0, r.y + r.height - 16, 0, r.y + r.height);
          grad.addColorStop(0, "rgba(0,0,0,0)");
          grad.addColorStop(1, "rgba(0,0,0,0.68)");
          ctx.fillStyle = grad;
          ctx.fillRect(r.x, r.y + r.height - 16, r.width, 16);
        }
        ctx.restore();
      }

      ctx.strokeStyle = r.item.selected ? "#facc15" : "rgba(255,255,255,0.22)";
      ctx.lineWidth = r.item.selected ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.width, r.height, radius);
      ctx.stroke();

      if (r.item.hasTransitionIn && r.width > 12) {
        ctx.fillStyle = "#38bdf8";
        ctx.beginPath();
        ctx.moveTo(r.x + 1, r.y + 1);
        ctx.lineTo(r.x + 9, r.y + 1);
        ctx.lineTo(r.x + 1, r.y + 9);
        ctx.closePath();
        ctx.fill();
      }

      if (r.width >= 40) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x + 5, r.y, r.width - 10, r.height);
        ctx.clip();
        ctx.fillStyle = "rgba(255,255,255,0.94)";
        if (drewVisualMedia && r.item.mediaKind === "audio") {
          ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
          ctx.fillText(r.item.label, r.x + 5, r.y + 7);
          ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
        } else if (drewVisualMedia) {
          ctx.font = "10px ui-sans-serif, system-ui, sans-serif";
          ctx.fillText(r.item.label, r.x + 5, r.y + r.height - 7);
          ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
        } else {
          ctx.fillText(r.item.label, r.x + 6, r.y + r.height / 2);
        }
        ctx.restore();
      }
    }

    // Ruler bar
    ctx.fillStyle = "#16161b";
    ctx.fillRect(0, 0, size.width, RULER_HEIGHT_PX);
    ctx.fillStyle = "rgba(255,255,255,0.12)";
    ctx.fillRect(0, RULER_HEIGHT_PX - 1, size.width, 1);

    const stepSec = pickRulerStepSeconds(viewport.pxPerSec, 90);
    const startSec = Math.floor(viewport.scrollLeftPx / viewport.pxPerSec / stepSec) * stepSec;
    const endSec = (viewport.scrollLeftPx + size.width) / viewport.pxPerSec + stepSec;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.strokeStyle = "rgba(255,255,255,0.2)";
    ctx.lineWidth = 1;

    for (let t = Math.max(0, startSec); t <= endSec; t += stepSec) {
      const x = Math.round(t * viewport.pxPerSec - viewport.scrollLeftPx) + 0.5;
      if (x < -40 || x > size.width + 40) continue;
      ctx.beginPath();
      ctx.moveTo(x, RULER_HEIGHT_PX - 7);
      ctx.lineTo(x, RULER_HEIGHT_PX);
      ctx.stroke();
      ctx.fillText(formatSmpteTicks(secondsToTicks(t), fps, dropFrame), x + 3, 10);
    }

    // Markers
    for (const m of markers) {
      const mx = m.timeSec * viewport.pxPerSec - viewport.scrollLeftPx;
      if (mx < -10 || mx > size.width + 10) continue;
      ctx.fillStyle = m.color || "#fbbf24";
      ctx.beginPath();
      ctx.moveTo(mx, RULER_HEIGHT_PX);
      ctx.lineTo(mx - 4, RULER_HEIGHT_PX - 7);
      ctx.lineTo(mx + 4, RULER_HEIGHT_PX - 7);
      ctx.closePath();
      ctx.fill();
    }

    // Playhead needle
    const px = playheadSec * viewport.pxPerSec - viewport.scrollLeftPx;
    if (px >= -2 && px <= size.width + 2) {
      ctx.fillStyle = "#ef4444";
      ctx.fillRect(Math.round(px) - 0.5, 0, 1.5, size.height);
      ctx.beginPath();
      ctx.moveTo(px - 5, 0);
      ctx.lineTo(px + 5, 0);
      ctx.lineTo(px, 8);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }, [size, visibleBands, visibleRects, viewport, playheadSec, markers, fps, dropFrame, mediaRevision]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (y <= RULER_HEIGHT_PX) {
      const sec = Math.max(0, (x + viewport.scrollLeftPx) / viewport.pxPerSec);
      onSeek?.(sec);
      return;
    }
    const hit = hitTestVisibleItems(visibleRects, x, y);
    if (hit) {
      onSelectItem?.(hit.item, hit.zone);
    } else {
      const sec = Math.max(0, (x + viewport.scrollLeftPx) / viewport.pxPerSec);
      onSeek?.(sec);
    }
  };

  return (
    <div ref={containerRef} className={`relative w-full h-full overflow-hidden ${className}`}>
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        style={{ width: size.width, height: size.height }}
        className="block w-full h-full cursor-pointer select-none"
      />
    </div>
  );
};

export default VirtualTimelineCanvas;
