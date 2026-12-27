// components/whiteboard/WhiteboardRulers.tsx
//
// High-performance (<0.2ms/frame) HiDPI <canvas> 4-edge rulers (Top, Bottom, Left, Right) for
// WhiteboardCanvas. Tracks pan, zoom, active unit (px / cm / in / grid), live selection bounds,
// live pointer coordinates (via rAF without React re-renders), and draggable ruler guides.

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import type { BoundsBox } from "../../handlers/whiteboardHandlers";

export type WhiteboardRulerUnit = "px" | "cm" | "in" | "grid";

export interface WhiteboardRulerConfig {
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  unit: WhiteboardRulerUnit;
}

export const RULER_THICKNESS = 22;

export const DEFAULT_RULER_CONFIG: WhiteboardRulerConfig = {
  top: false,
  bottom: false,
  left: false,
  right: false,
  unit: "px",
};

const STORAGE_KEY = "briefcast.whiteboard.rulers";
const UNIT_ORDER: WhiteboardRulerUnit[] = ["px", "cm", "in", "grid"];

export function loadWhiteboardRulerConfig(): WhiteboardRulerConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RULER_CONFIG };
    const parsed = JSON.parse(raw) as Partial<WhiteboardRulerConfig>;
    return {
      top: Boolean(parsed.top),
      bottom: Boolean(parsed.bottom),
      left: Boolean(parsed.left),
      right: Boolean(parsed.right),
      unit: UNIT_ORDER.includes(parsed.unit as WhiteboardRulerUnit)
        ? (parsed.unit as WhiteboardRulerUnit)
        : "px",
    };
  } catch {
    return { ...DEFAULT_RULER_CONFIG };
  }
}

export function saveWhiteboardRulerConfig(cfg: WhiteboardRulerConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export function hasAnyRulerEnabled(cfg: WhiteboardRulerConfig): boolean {
  return cfg.top || cfg.bottom || cfg.left || cfg.right;
}

/**
 * Document pixels per 1 ruler unit (CSS 96 DPI standard for cm/in, 24px Whiteboard grid lattice).
 */
export function pxPerRulerUnit(unit: WhiteboardRulerUnit): number {
  switch (unit) {
    case "cm":
      return 96 / 2.54; // ~37.7952756 px
    case "in":
      return 96;
    case "grid":
      return 24;
    case "px":
    default:
      return 1;
  }
}

/**
 * Computes a clean 1-2-5 × 10^n major tick interval in ruler units so adjacent major labels are
 * always at least `minMajorScreenPx` apart, plus crisp minor subdivisions that never crowd together.
 */
export function computeRulerStep(
  zoom: number,
  unit: WhiteboardRulerUnit,
  minMajorScreenPx = 72
): { majorUnits: number; minorDivisions: number } {
  const safeZoom = Math.max(0.05, zoom);
  const screenPxPerUnit = pxPerRulerUnit(unit) * safeZoom;
  const rawUnits = minMajorScreenPx / Math.max(1e-6, screenPxPerUnit);

  const exp = Math.floor(Math.log10(rawUnits));
  const base = Math.pow(10, exp);
  const norm = rawUnits / base;

  let mult = 1;
  if (norm <= 1) mult = 1;
  else if (norm <= 2) mult = 2;
  else if (norm <= 5) mult = 5;
  else mult = 10;

  const majorUnits = mult * base;
  const majorScreenPx = majorUnits * screenPxPerUnit;

  let minorDivisions = 5;
  if (unit === "in" && majorUnits <= 2) {
    minorDivisions = majorScreenPx / 8 >= 6 ? 8 : 4;
  } else if (mult === 2) {
    minorDivisions = majorScreenPx / 4 >= 6 ? 4 : 2;
  } else if (mult === 5) {
    minorDivisions = majorScreenPx / 5 >= 6 ? 5 : 2;
  } else {
    minorDivisions = majorScreenPx / 10 >= 6 ? 10 : majorScreenPx / 5 >= 6 ? 5 : 2;
  }

  return { majorUnits, minorDivisions };
}

/**
 * Formats a numeric ruler tick value cleanly with zero floating-point artifacts or "-0".
 */
export function formatRulerValue(valueInUnits: number, majorUnits: number): string {
  const decimals = majorUnits >= 1 ? 0 : Math.min(3, Math.max(0, Math.ceil(-Math.log10(majorUnits))));
  const rounded = Number(valueInUnits.toFixed(decimals));
  const clean = Object.is(rounded, -0) || Math.abs(rounded) < 1e-9 ? 0 : rounded;
  return decimals > 0 ? clean.toFixed(decimals).replace(/\.?0+$/, "") : String(clean);
}

interface RulerGuide {
  id: string;
  axis: "x" | "y";
  docCoord: number;
}

interface WhiteboardRulersProps {
  config: WhiteboardRulerConfig;
  pan: { x: number; y: number };
  zoom: number;
  viewportWidth: number;
  viewportHeight: number;
  isDarkCanvas: boolean;
  selectionBounds: BoundsBox | null;
  hostRef: React.RefObject<HTMLDivElement | null>;
  onCycleUnit: () => void;
}

function drawHorizontalRuler(
  canvas: HTMLCanvasElement,
  edge: "top" | "bottom",
  width: number,
  leftInset: number,
  panX: number,
  zoom: number,
  unit: WhiteboardRulerUnit,
  isDark: boolean,
  selectionBounds: BoundsBox | null,
  pointerScreenX: number | null
) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(width));
  const h = RULER_THICKNESS;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  // Background fill + inner edge border
  ctx.fillStyle = isDark ? "rgba(18, 20, 26, 0.94)" : "rgba(255, 255, 255, 0.95)";
  ctx.fillRect(0, 0, w, h);

  const unitPx = pxPerRulerUnit(unit);
  const { majorUnits, minorDivisions } = computeRulerStep(zoom, unit, 72);
  const minorUnits = majorUnits / minorDivisions;

  // Selection span highlight
  if (selectionBounds) {
    const sx0 = selectionBounds.minX * zoom + panX - leftInset;
    const sx1 = selectionBounds.maxX * zoom + panX - leftInset;
    const c0 = Math.max(0, sx0);
    const c1 = Math.min(w, sx1);
    if (c1 > c0) {
      ctx.fillStyle = isDark ? "rgba(59, 130, 246, 0.24)" : "rgba(37, 99, 235, 0.13)";
      ctx.fillRect(c0, 0, c1 - c0, h);
      ctx.fillStyle = "#2563eb";
      if (sx0 >= 0 && sx0 <= w) ctx.fillRect(Math.round(sx0), 0, 1.5, h);
      if (sx1 >= 0 && sx1 <= w) ctx.fillRect(Math.round(sx1) - 1, 0, 1.5, h);
    }
  }

  // Visible doc range mapped into ruler units
  const docMin = (leftInset - panX) / zoom;
  const docMax = (leftInset + w - panX) / zoom;
  const startMinorIdx = Math.floor(docMin / (minorUnits * unitPx)) - 1;
  const endMinorIdx = Math.ceil(docMax / (minorUnits * unitPx)) + 1;

  const tickMajorColor = isDark ? "rgba(203, 213, 225, 0.55)" : "rgba(71, 85, 105, 0.55)";
  const tickMinorColor = isDark ? "rgba(148, 163, 184, 0.28)" : "rgba(148, 163, 184, 0.48)";
  const labelColor = isDark ? "#94a3b8" : "#64748b";

  ctx.font = "500 9.5px ui-sans-serif, system-ui, -apple-system, sans-serif";
  ctx.textBaseline = edge === "top" ? "top" : "bottom";
  ctx.textAlign = "left";

  // Draw ticks
  for (let i = startMinorIdx; i <= endMinorIdx; i++) {
    const valUnits = i * minorUnits;
    const docX = valUnits * unitPx;
    const sx = docX * zoom + panX - leftInset;
    if (sx < -40 || sx > w + 40) continue;

    const mod = ((i % minorDivisions) + minorDivisions) % minorDivisions;
    const isMajor = mod === 0;
    const isMid = !isMajor && minorDivisions % 2 === 0 && mod === minorDivisions / 2;

    const tickLen = isMajor ? 11 : isMid ? 7 : 4;
    const px = Math.round(sx) + 0.5;
    ctx.strokeStyle = isMajor ? tickMajorColor : tickMinorColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (edge === "top") {
      ctx.moveTo(px, h);
      ctx.lineTo(px, h - tickLen);
    } else {
      ctx.moveTo(px, 0);
      ctx.lineTo(px, tickLen);
    }
    ctx.stroke();

    if (isMajor) {
      ctx.fillStyle = labelColor;
      const text = formatRulerValue(valUnits, majorUnits);
      ctx.fillText(text, px + 3, edge === "top" ? 2.5 : h - 2.5);
    }
  }

  // Live cursor indicator tick
  if (pointerScreenX !== null) {
    const lx = pointerScreenX - leftInset;
    if (lx >= 0 && lx <= w) {
      const px = Math.round(lx) + 0.5;
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
    }
  }

  // Crisp 1px separator line along the canvas-facing edge
  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(15, 23, 42, 0.1)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  const borderY = edge === "top" ? h - 0.5 : 0.5;
  ctx.moveTo(0, borderY);
  ctx.lineTo(w, borderY);
  ctx.stroke();

  ctx.restore();
}

function drawVerticalRuler(
  canvas: HTMLCanvasElement,
  edge: "left" | "right",
  height: number,
  topInset: number,
  panY: number,
  zoom: number,
  unit: WhiteboardRulerUnit,
  isDark: boolean,
  selectionBounds: BoundsBox | null,
  pointerScreenY: number | null
) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = RULER_THICKNESS;
  const h = Math.max(1, Math.floor(height));
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = isDark ? "rgba(18, 20, 26, 0.94)" : "rgba(255, 255, 255, 0.95)";
  ctx.fillRect(0, 0, w, h);

  const unitPx = pxPerRulerUnit(unit);
  const { majorUnits, minorDivisions } = computeRulerStep(zoom, unit, 72);
  const minorUnits = majorUnits / minorDivisions;

  if (selectionBounds) {
    const sy0 = selectionBounds.minY * zoom + panY - topInset;
    const sy1 = selectionBounds.maxY * zoom + panY - topInset;
    const c0 = Math.max(0, sy0);
    const c1 = Math.min(h, sy1);
    if (c1 > c0) {
      ctx.fillStyle = isDark ? "rgba(59, 130, 246, 0.24)" : "rgba(37, 99, 235, 0.13)";
      ctx.fillRect(0, c0, w, c1 - c0);
      ctx.fillStyle = "#2563eb";
      if (sy0 >= 0 && sy0 <= h) ctx.fillRect(0, Math.round(sy0), w, 1.5);
      if (sy1 >= 0 && sy1 <= h) ctx.fillRect(0, Math.round(sy1) - 1, w, 1.5);
    }
  }

  const docMin = (topInset - panY) / zoom;
  const docMax = (topInset + h - panY) / zoom;
  const startMinorIdx = Math.floor(docMin / (minorUnits * unitPx)) - 1;
  const endMinorIdx = Math.ceil(docMax / (minorUnits * unitPx)) + 1;

  const tickMajorColor = isDark ? "rgba(203, 213, 225, 0.55)" : "rgba(71, 85, 105, 0.55)";
  const tickMinorColor = isDark ? "rgba(148, 163, 184, 0.28)" : "rgba(148, 163, 184, 0.48)";
  const labelColor = isDark ? "#94a3b8" : "#64748b";

  ctx.font = "500 9.5px ui-sans-serif, system-ui, -apple-system, sans-serif";

  for (let i = startMinorIdx; i <= endMinorIdx; i++) {
    const valUnits = i * minorUnits;
    const docY = valUnits * unitPx;
    const sy = docY * zoom + panY - topInset;
    if (sy < -40 || sy > h + 40) continue;

    const mod = ((i % minorDivisions) + minorDivisions) % minorDivisions;
    const isMajor = mod === 0;
    const isMid = !isMajor && minorDivisions % 2 === 0 && mod === minorDivisions / 2;

    const tickLen = isMajor ? 11 : isMid ? 7 : 4;
    const py = Math.round(sy) + 0.5;
    ctx.strokeStyle = isMajor ? tickMajorColor : tickMinorColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (edge === "left") {
      ctx.moveTo(w, py);
      ctx.lineTo(w - tickLen, py);
    } else {
      ctx.moveTo(0, py);
      ctx.lineTo(tickLen, py);
    }
    ctx.stroke();

    if (isMajor) {
      const text = formatRulerValue(valUnits, majorUnits);
      ctx.save();
      ctx.fillStyle = labelColor;
      if (edge === "left") {
        ctx.translate(2.5, py - 3);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(text, 0, 0);
      } else {
        ctx.translate(w - 2.5, py + 3);
        ctx.rotate(Math.PI / 2);
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(text, 0, 0);
      }
      ctx.restore();
    }
  }

  if (pointerScreenY !== null) {
    const ly = pointerScreenY - topInset;
    if (ly >= 0 && ly <= h) {
      const py = Math.round(ly) + 0.5;
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
      ctx.stroke();
    }
  }

  ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(15, 23, 42, 0.1)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  const borderX = edge === "left" ? w - 0.5 : 0.5;
  ctx.moveTo(borderX, 0);
  ctx.lineTo(borderX, h);
  ctx.stroke();

  ctx.restore();
}

const WhiteboardRulers: React.FC<WhiteboardRulersProps> = memo(
  ({
    config,
    pan,
    zoom,
    viewportWidth,
    viewportHeight,
    isDarkCanvas,
    selectionBounds,
    hostRef,
    onCycleUnit,
  }) => {
    const anyVisible = hasAnyRulerEnabled(config);
    const topCanvasRef = useRef<HTMLCanvasElement>(null);
    const bottomCanvasRef = useRef<HTMLCanvasElement>(null);
    const leftCanvasRef = useRef<HTMLCanvasElement>(null);
    const rightCanvasRef = useRef<HTMLCanvasElement>(null);

    const pointerRef = useRef<{ x: number | null; y: number | null }>({ x: null, y: null });
    const rafRef = useRef<number | null>(null);

    // Draggable custom ruler guides (session-scoped helper lines pulled from any ruler edge)
    const [guides, setGuides] = useState<RulerGuide[]>([]);
    const [draggingGuide, setDraggingGuide] = useState<RulerGuide | null>(null);

    const leftInset = config.left ? RULER_THICKNESS : 0;
    const rightInset = config.right ? RULER_THICKNESS : 0;
    const topInset = config.top ? RULER_THICKNESS : 0;
    const bottomInset = config.bottom ? RULER_THICKNESS : 0;

    const horizWidth = Math.max(0, viewportWidth - leftInset - rightInset);
    const vertHeight = Math.max(0, viewportHeight - topInset - bottomInset);

    const paintAll = useCallback(() => {
      if (!anyVisible) return;
      const ptr = pointerRef.current;
      if (config.top && topCanvasRef.current && horizWidth > 0) {
        drawHorizontalRuler(
          topCanvasRef.current,
          "top",
          horizWidth,
          leftInset,
          pan.x,
          zoom,
          config.unit,
          isDarkCanvas,
          selectionBounds,
          ptr.x
        );
      }
      if (config.bottom && bottomCanvasRef.current && horizWidth > 0) {
        drawHorizontalRuler(
          bottomCanvasRef.current,
          "bottom",
          horizWidth,
          leftInset,
          pan.x,
          zoom,
          config.unit,
          isDarkCanvas,
          selectionBounds,
          ptr.x
        );
      }
      if (config.left && leftCanvasRef.current && vertHeight > 0) {
        drawVerticalRuler(
          leftCanvasRef.current,
          "left",
          vertHeight,
          topInset,
          pan.y,
          zoom,
          config.unit,
          isDarkCanvas,
          selectionBounds,
          ptr.y
        );
      }
      if (config.right && rightCanvasRef.current && vertHeight > 0) {
        drawVerticalRuler(
          rightCanvasRef.current,
          "right",
          vertHeight,
          topInset,
          pan.y,
          zoom,
          config.unit,
          isDarkCanvas,
          selectionBounds,
          ptr.y
        );
      }
    }, [
      anyVisible,
      config.top,
      config.bottom,
      config.left,
      config.right,
      config.unit,
      horizWidth,
      vertHeight,
      leftInset,
      topInset,
      pan.x,
      pan.y,
      zoom,
      isDarkCanvas,
      selectionBounds,
    ]);

    useEffect(() => {
      paintAll();
    }, [paintAll]);

    // Passive pointer tracking on host element — redraws ruler ticks via rAF without React state churn
    useEffect(() => {
      if (!anyVisible) return;
      const host = hostRef.current;
      if (!host) return;
      const schedulePaint = () => {
        if (rafRef.current !== null) return;
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          paintAll();
        });
      };
      const onMove = (e: PointerEvent) => {
        const rect = host.getBoundingClientRect();
        pointerRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        schedulePaint();
      };
      const onLeave = () => {
        pointerRef.current = { x: null, y: null };
        schedulePaint();
      };
      host.addEventListener("pointermove", onMove, { passive: true });
      host.addEventListener("pointerleave", onLeave, { passive: true });
      return () => {
        host.removeEventListener("pointermove", onMove);
        host.removeEventListener("pointerleave", onLeave);
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      };
    }, [anyVisible, hostRef, paintAll]);

    // Drag a new guide off any ruler edge
    const beginPullGuide = useCallback(
      (axis: "x" | "y", e: React.PointerEvent) => {
        e.stopPropagation();
        const host = hostRef.current;
        if (!host) return;
        const rect = host.getBoundingClientRect();
        const toDoc = (ev: PointerEvent) =>
          axis === "x"
            ? (ev.clientX - rect.left - pan.x) / zoom
            : (ev.clientY - rect.top - pan.y) / zoom;

        const id = crypto.randomUUID();
        let latestCoord = toDoc(e.nativeEvent);
        let moved = false;
        const startX = e.clientX;
        const startY = e.clientY;

        const onWindowMove = (ev: PointerEvent) => {
          if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
          moved = true;
          latestCoord = toDoc(ev);
          setDraggingGuide({ id, axis, docCoord: latestCoord });
        };

        const onWindowUp = () => {
          window.removeEventListener("pointermove", onWindowMove);
          window.removeEventListener("pointerup", onWindowUp);
          setDraggingGuide(null);
          if (moved) {
            setGuides((prev) => [...prev, { id, axis, docCoord: latestCoord }]);
          }
        };

        window.addEventListener("pointermove", onWindowMove);
        window.addEventListener("pointerup", onWindowUp);
      },
      [hostRef, pan.x, pan.y, zoom]
    );

    if (!anyVisible) return null;

    const unitShort = config.unit === "grid" ? "gd" : config.unit;
    const unitPx = pxPerRulerUnit(config.unit);
    const { majorUnits } = computeRulerStep(zoom, config.unit, 72);
    const cornerSurface = isDarkCanvas
      ? "bg-[#12141a]/95 text-neutral-400 hover:text-white border-white/10"
      : "bg-white/95 text-neutral-500 hover:text-neutral-900 border-slate-900/10";

    const allGuides = draggingGuide ? [...guides, draggingGuide] : guides;

    return (
      <>
        {/* Pulled ruler guide lines */}
        {allGuides.map((g) => {
          const isVert = g.axis === "x";
          const screenPos = isVert ? g.docCoord * zoom + pan.x : g.docCoord * zoom + pan.y;
          const labelVal = `${formatRulerValue(g.docCoord / unitPx, majorUnits)} ${config.unit}`;
          return (
            <div
              key={g.id}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setGuides((prev) => prev.filter((item) => item.id !== g.id));
              }}
              title="Double-click guide to remove"
              style={
                isVert
                  ? { left: screenPos, top: topInset, bottom: bottomInset, width: 1 }
                  : { top: screenPos, left: leftInset, right: rightInset, height: 1 }
              }
              className={`absolute z-[14] group ${
                isVert ? "cursor-col-resize" : "cursor-row-resize"
              } bg-blue-500/75 hover:bg-blue-500`}
            >
              <span
                className="pointer-events-none absolute px-1.5 py-0.5 rounded bg-blue-600 text-white text-[9.5px] font-medium tabular-nums shadow-sm whitespace-nowrap opacity-85 group-hover:opacity-100"
                style={isVert ? { top: 4, left: 4 } : { left: 4, top: 4 }}
              >
                {labelVal}
              </span>
            </div>
          );
        })}

        {/* Top Ruler */}
        {config.top && (
          <canvas
            ref={topCanvasRef}
            onPointerDown={(e) => beginPullGuide("y", e)}
            title="Top ruler — drag down to pull a horizontal guide"
            style={{
              position: "absolute",
              top: 0,
              left: leftInset,
              width: horizWidth,
              height: RULER_THICKNESS,
              zIndex: 15,
              cursor: "ns-resize",
            }}
          />
        )}

        {/* Bottom Ruler */}
        {config.bottom && (
          <canvas
            ref={bottomCanvasRef}
            onPointerDown={(e) => beginPullGuide("y", e)}
            title="Bottom ruler — drag up to pull a horizontal guide"
            style={{
              position: "absolute",
              bottom: 0,
              left: leftInset,
              width: horizWidth,
              height: RULER_THICKNESS,
              zIndex: 15,
              cursor: "ns-resize",
            }}
          />
        )}

        {/* Left Ruler */}
        {config.left && (
          <canvas
            ref={leftCanvasRef}
            onPointerDown={(e) => beginPullGuide("x", e)}
            title="Left ruler — drag right to pull a vertical guide"
            style={{
              position: "absolute",
              left: 0,
              top: topInset,
              width: RULER_THICKNESS,
              height: vertHeight,
              zIndex: 15,
              cursor: "ew-resize",
            }}
          />
        )}

        {/* Right Ruler */}
        {config.right && (
          <canvas
            ref={rightCanvasRef}
            onPointerDown={(e) => beginPullGuide("x", e)}
            title="Right ruler — drag left to pull a vertical guide"
            style={{
              position: "absolute",
              right: 0,
              top: topInset,
              width: RULER_THICKNESS,
              height: vertHeight,
              zIndex: 15,
              cursor: "ew-resize",
            }}
          />
        )}

        {/* Corner Intersection Badges (click any corner to cycle unit: px / cm / in / grid) */}
        {config.top && config.left && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCycleUnit}
            title={`Ruler unit: ${config.unit} — click to cycle (px / cm / in / grid)`}
            style={{ width: RULER_THICKNESS, height: RULER_THICKNESS }}
            className={`absolute top-0 left-0 z-[16] flex items-center justify-center text-[9px] font-semibold uppercase tracking-tight border-r border-b select-none transition-colors ${cornerSurface}`}
          >
            {unitShort}
          </button>
        )}
        {config.top && config.right && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCycleUnit}
            title={`Ruler unit: ${config.unit} — click to cycle (px / cm / in / grid)`}
            style={{ width: RULER_THICKNESS, height: RULER_THICKNESS }}
            className={`absolute top-0 right-0 z-[16] flex items-center justify-center text-[9px] font-semibold uppercase tracking-tight border-l border-b select-none transition-colors ${cornerSurface}`}
          >
            {!config.left ? unitShort : ""}
          </button>
        )}
        {config.bottom && config.left && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCycleUnit}
            title={`Ruler unit: ${config.unit} — click to cycle (px / cm / in / grid)`}
            style={{ width: RULER_THICKNESS, height: RULER_THICKNESS }}
            className={`absolute bottom-0 left-0 z-[16] flex items-center justify-center text-[9px] font-semibold uppercase tracking-tight border-r border-t select-none transition-colors ${cornerSurface}`}
          >
            {!config.top ? unitShort : ""}
          </button>
        )}
        {config.bottom && config.right && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onCycleUnit}
            title={`Ruler unit: ${config.unit} — click to cycle (px / cm / in / grid)`}
            style={{ width: RULER_THICKNESS, height: RULER_THICKNESS }}
            className={`absolute bottom-0 right-0 z-[16] flex items-center justify-center text-[9px] font-semibold uppercase tracking-tight border-l border-t select-none transition-colors ${cornerSurface}`}
          >
            {!config.top && !config.left ? unitShort : ""}
          </button>
        )}
      </>
    );
  }
);

WhiteboardRulers.displayName = "WhiteboardRulers";

export default WhiteboardRulers;
