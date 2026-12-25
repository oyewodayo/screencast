// src/editor/studio/VirtualTimelineCanvas.tsx
//
// High-DPI Canvas-Virtualized N-Track Timeline renderer (Stage 1).
// Renders 1,000+ clips across symmetric V1..Vn / A1..An tracks, SMPTE ruler ticks,
// markers, transition badges, and playhead at 60-120 fps via viewport frustum culling.

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ENGINE_FPS,
  formatSmpteTicks,
  secondsToTicks,
  type EngineFrameRate,
} from "../engineClient";
import {
  computeVisibleItemRects,
  computeVisibleTrackBands,
  hitTestVisibleItems,
  pickRulerStepSeconds,
  type VirtualTimelineItem,
  type VirtualTimelineTrack,
  type VirtualViewport,
} from "./virtualTimelineMath";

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

    // Visible items (O(visible) frustum-culled)
    ctx.font = "11px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    for (const r of visibleRects) {
      const radius = Math.min(4, r.width / 2, r.height / 2);
      ctx.fillStyle = r.item.muted ? "rgba(115,115,115,0.45)" : r.item.color;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.width, r.height, radius);
      ctx.fill();

      ctx.strokeStyle = r.item.selected ? "#facc15" : "rgba(255,255,255,0.22)";
      ctx.lineWidth = r.item.selected ? 1.5 : 1;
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

      if (r.width >= 36) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(r.x + 5, r.y, r.width - 10, r.height);
        ctx.clip();
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.fillText(r.item.label, r.x + 6, r.y + r.height / 2);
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
  }, [size, visibleBands, visibleRects, viewport, playheadSec, markers, fps, dropFrame]);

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
