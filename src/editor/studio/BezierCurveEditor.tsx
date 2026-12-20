// src/editor/studio/BezierCurveEditor.tsx
//
// Phase C — Interactive After-Effects-style Cubic-Bezier Motion Graph Editor.
// Supports dragging P1 / P2 tangent handles with overshoot & anticipation headroom,
// 1-click motion curve presets, and a live animated velocity preview dot.

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BEZIER_PRESETS,
  clampBezierPoints,
  solveCubicBezier,
  type CubicBezierPoints,
} from "../../utils/keyframes";

export interface BezierCurveEditorProps {
  value: CubicBezierPoints;
  onChange: (next: CubicBezierPoints) => void;
}

const VB_W = 220;
const VB_H = 160;
const PAD_X = 22;
const PAD_TOP = 32; // overshoot room (y > 1)
const PAD_BOTTOM = 32; // anticipation room (y < 0)
const PLOT_W = VB_W - PAD_X * 2;
const PLOT_H = VB_H - PAD_TOP - PAD_BOTTOM;

const toSvgX = (x: number) => PAD_X + x * PLOT_W;
const toSvgY = (y: number) => PAD_TOP + (1 - y) * PLOT_H;
const fromSvgX = (sx: number) => (sx - PAD_X) / PLOT_W;
const fromSvgY = (sy: number) => 1 - (sy - PAD_TOP) / PLOT_H;

export const BezierCurveEditor: React.FC<BezierCurveEditorProps> = ({ value, onChange }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState<1 | 2 | null>(null);
  const [previewPhase, setPreviewPhase] = useState(0);
  const [animating, setAnimating] = useState(false);

  const [x1, y1, x2, y2] = clampBezierPoints(value);

  // Sample curve densely so overshoot/anticipation shapes render smoothly.
  const curvePath = useMemo(() => {
    const pts: string[] = [];
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const y = solveCubicBezier(p, [x1, y1, x2, y2]);
      pts.push(`${i === 0 ? "M" : "L"}${toSvgX(p).toFixed(1)},${toSvgY(y).toFixed(1)}`);
    }
    return pts.join(" ");
  }, [x1, y1, x2, y2]);

  // Live animated preview dot when toggled on.
  useEffect(() => {
    if (!animating) return;
    let raf = 0;
    const start = performance.now();
    const cycleMs = 1400;
    const tick = (now: number) => {
      const elapsed = (now - start) % cycleMs;
      const p = Math.min(1, elapsed / 950);
      setPreviewPhase(p);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [animating]);

  const updateFromPointer = (which: 1 | 2, clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * VB_W;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * VB_H;
    const nx = fromSvgX(sx);
    const ny = fromSvgY(sy);
    const next: CubicBezierPoints =
      which === 1 ? [nx, ny, x2, y2] : [x1, y1, nx, ny];
    onChange(clampBezierPoints(next));
  };

  const previewY = solveCubicBezier(previewPhase, [x1, y1, x2, y2]);

  return (
    <div className="space-y-2">
      {/* Preset Pills */}
      <div className="flex flex-wrap gap-1">
        {BEZIER_PRESETS.map((preset) => {
          const isMatch =
            Math.abs(preset.points[0] - x1) < 0.02 &&
            Math.abs(preset.points[1] - y1) < 0.02 &&
            Math.abs(preset.points[2] - x2) < 0.02 &&
            Math.abs(preset.points[3] - y2) < 0.02;
          return (
            <button
              key={preset.id}
              type="button"
              title={preset.hint}
              onClick={() => onChange(preset.points)}
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors ${
                isMatch
                  ? "bg-blue-600 text-white"
                  : "bg-white/[0.06] text-neutral-300 hover:bg-white/[0.12] hover:text-white"
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Interactive SVG Graph */}
      <div className="rounded-lg bg-[#0a0a0e] border border-white/10 p-1.5 select-none">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          className="w-full h-36 overflow-visible touch-none"
          onPointerMove={(e) => {
            if (dragging !== null) updateFromPointer(dragging, e.clientX, e.clientY);
          }}
          onPointerUp={() => setDragging(null)}
          onPointerCancel={() => setDragging(null)}
        >
          {/* Plot area frame (0..1 x 0..1) */}
          <rect
            x={PAD_X}
            y={PAD_TOP}
            width={PLOT_W}
            height={PLOT_H}
            fill="rgba(255,255,255,0.025)"
            stroke="rgba(255,255,255,0.12)"
            strokeDasharray="3 3"
          />

          {/* Subtle quarter grid lines */}
          {[0.25, 0.5, 0.75].map((g) => (
            <g key={g}>
              <line
                x1={toSvgX(g)}
                y1={PAD_TOP}
                x2={toSvgX(g)}
                y2={PAD_TOP + PLOT_H}
                stroke="rgba(255,255,255,0.05)"
              />
              <line
                x1={PAD_X}
                y1={toSvgY(g)}
                x2={PAD_X + PLOT_W}
                y2={toSvgY(g)}
                stroke="rgba(255,255,255,0.05)"
              />
            </g>
          ))}

          {/* Linear diagonal reference */}
          <line
            x1={toSvgX(0)}
            y1={toSvgY(0)}
            x2={toSvgX(1)}
            y2={toSvgY(1)}
            stroke="rgba(255,255,255,0.12)"
            strokeDasharray="2 3"
          />

          {/* Tangent handle arms */}
          <line
            x1={toSvgX(0)}
            y1={toSvgY(0)}
            x2={toSvgX(x1)}
            y2={toSvgY(y1)}
            stroke="#60a5fa"
            strokeWidth={1.3}
            strokeOpacity={0.75}
          />
          <line
            x1={toSvgX(1)}
            y1={toSvgY(1)}
            x2={toSvgX(x2)}
            y2={toSvgY(y2)}
            stroke="#fbbf24"
            strokeWidth={1.3}
            strokeOpacity={0.75}
          />

          {/* Cubic-bezier curve */}
          <path
            d={curvePath}
            fill="none"
            stroke="#e5e7eb"
            strokeWidth={2.2}
            strokeLinecap="round"
          />

          {/* Start & End anchors */}
          <circle cx={toSvgX(0)} cy={toSvgY(0)} r={3.5} fill="#9ca3af" />
          <circle cx={toSvgX(1)} cy={toSvgY(1)} r={3.5} fill="#9ca3af" />

          {/* Animated preview dot on curve */}
          {animating && (
            <circle
              cx={toSvgX(previewPhase)}
              cy={toSvgY(previewY)}
              r={4.2}
              fill="#34d399"
              stroke="#052e16"
              strokeWidth={1.2}
            />
          )}

          {/* Draggable Control Point P1 (Out Tangent) */}
          <circle
            cx={toSvgX(x1)}
            cy={toSvgY(y1)}
            r={dragging === 1 ? 7 : 5.5}
            fill="#3b82f6"
            stroke="#ffffff"
            strokeWidth={1.5}
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
              setDragging(1);
            }}
          />

          {/* Draggable Control Point P2 (In Tangent) */}
          <circle
            cx={toSvgX(x2)}
            cy={toSvgY(y2)}
            r={dragging === 2 ? 7 : 5.5}
            fill="#f59e0b"
            stroke="#ffffff"
            strokeWidth={1.5}
            className="cursor-grab active:cursor-grabbing"
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.currentTarget as Element).setPointerCapture(e.pointerId);
              setDragging(2);
            }}
          />
        </svg>

        {/* Live Velocity Preview Bar + Numeric Readout */}
        <div className="mt-1.5 flex items-center justify-between gap-2 px-1">
          <span className="text-[9.5px] font-mono text-neutral-400 tabular-nums">
            bezier({x1.toFixed(2)}, {y1.toFixed(2)}, {x2.toFixed(2)}, {y2.toFixed(2)})
          </span>
          <button
            type="button"
            onClick={() => setAnimating((v) => !v)}
            className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors ${
              animating
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-white/[0.06] text-neutral-400 hover:text-white"
            }`}
          >
            {animating ? "Stop Preview" : "Preview"}
          </button>
        </div>

        {animating && (
          <div className="mt-1.5 mx-1 h-2 rounded-full bg-white/[0.06] relative overflow-hidden">
            <div
              className="w-3 h-2 rounded-full bg-emerald-400 absolute top-0"
              style={{
                left: `calc(${Math.max(0, Math.min(100, previewY * 100))}% - 6px)`,
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};

export default BezierCurveEditor;
