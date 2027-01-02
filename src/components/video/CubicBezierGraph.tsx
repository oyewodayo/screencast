// components/video/CubicBezierGraph.tsx
//
// Interactive After-Effects-style Cubic-Bezier Value + Speed Graph editor for Stage element easing.
// Supports dragging both P1(x1, y1) and P2(x2, y2) handles with overshoot headroom (-0.35..1.35),
// renders a subtle filled instantaneous speed silhouette behind the curve, and plays a live
// motion preview dot using the exact sculpted cubic-bezier curve.

import React, { useMemo, useRef, useState } from "react";

export type CubicTuple = [number, number, number, number];

export interface CubicBezierGraphProps {
  value: CubicTuple;
  onChange: (next: CubicTuple) => void;
  durationSec?: number;
}

const W = 216;
const H = 128;
const PAD_X = 16;
const PAD_Y = 22;
const PLOT_W = W - PAD_X * 2;
const PLOT_H = H - PAD_Y * 2;

const toSvgX = (nx: number) => PAD_X + nx * PLOT_W;
const toSvgY = (ny: number) => PAD_Y + (1 - ny) * PLOT_H;
const fromSvgX = (sx: number) => Math.max(0, Math.min(1, (sx - PAD_X) / PLOT_W));
const fromSvgY = (sy: number) => Math.max(-0.4, Math.min(1.4, 1 - (sy - PAD_Y) / PLOT_H));

function sampleBezierPoint(t: number, x1: number, y1: number, x2: number, y2: number): [number, number] {
  const it = 1 - t;
  const x = 3 * it * it * t * x1 + 3 * it * t * t * x2 + t * t * t;
  const y = 3 * it * it * t * y1 + 3 * it * t * t * y2 + t * t * t;
  return [x, y];
}

function buildSpeedAreaPath(cb: CubicTuple): string {
  const [x1, y1, x2, y2] = cb;
  const samples = 28;
  const speeds: { x: number; v: number }[] = [];
  let maxV = 1.5;
  let prev = sampleBezierPoint(0, x1, y1, x2, y2);
  for (let i = 1; i <= samples; i++) {
    const t = i / samples;
    const cur = sampleBezierPoint(t, x1, y1, x2, y2);
    const dx = Math.max(0.005, cur[0] - prev[0]);
    const v = Math.abs((cur[1] - prev[1]) / dx);
    if (v > maxV) maxV = v;
    speeds.push({ x: (prev[0] + cur[0]) * 0.5, v });
    prev = cur;
  }
  const baseY = toSvgY(0);
  const pts = speeds.map((s) => `${toSvgX(s.x).toFixed(1)},${(baseY - (s.v / maxV) * PLOT_H * 0.68).toFixed(1)}`);
  return `M ${toSvgX(0).toFixed(1)},${baseY.toFixed(1)} L ${pts.join(" L ")} L ${toSvgX(1).toFixed(1)},${baseY.toFixed(1)} Z`;
}

export const CubicBezierGraph: React.FC<CubicBezierGraphProps> = ({
  value,
  onChange,
  durationSec = 0.65,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [dragging, setDragging] = useState<null | 1 | 2>(null);
  const [draft, setDraft] = useState<CubicTuple | null>(null);

  const cb = draft ?? value;
  const [x1, y1, x2, y2] = cb;

  const p0x = toSvgX(0);
  const p0y = toSvgY(0);
  const p1x = toSvgX(x1);
  const p1y = toSvgY(y1);
  const p2x = toSvgX(x2);
  const p2y = toSvgY(y2);
  const p3x = toSvgX(1);
  const p3y = toSvgY(1);

  const curvePath = `M ${p0x} ${p0y} C ${p1x} ${p1y}, ${p2x} ${p2y}, ${p3x} ${p3y}`;
  const speedPath = useMemo(() => buildSpeedAreaPath(cb), [cb]);

  const updateFromPointer = (clientX: number, clientY: number, handle: 1 | 2): CubicTuple => {
    const svg = svgRef.current;
    if (!svg) return cb;
    const rect = svg.getBoundingClientRect();
    const sx = ((clientX - rect.left) / Math.max(1, rect.width)) * W;
    const sy = ((clientY - rect.top) / Math.max(1, rect.height)) * H;
    const nx = Math.round(fromSvgX(sx) * 100) / 100;
    const ny = Math.round(fromSvgY(sy) * 100) / 100;
    return handle === 1 ? [nx, ny, cb[2], cb[3]] : [cb[0], cb[1], nx, ny];
  };

  const cssTiming = `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
  const previewMs = Math.round(Math.max(350, Math.min(2000, durationSec * 1000)));

  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-black/35 p-2 ring-1 ring-white/10 select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-[124px] overflow-visible touch-none"
        onPointerMove={(e) => {
          if (!dragging) return;
          e.preventDefault();
          setDraft(updateFromPointer(e.clientX, e.clientY, dragging));
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          try {
            e.currentTarget.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          const finalCb = updateFromPointer(e.clientX, e.clientY, dragging);
          setDragging(null);
          setDraft(null);
          onChange(finalCb);
        }}
        onPointerCancel={() => {
          setDragging(null);
          setDraft(null);
        }}
      >
        {/* Unit 0..1 reference box & grid */}
        <rect
          x={p0x}
          y={p3y}
          width={PLOT_W}
          height={PLOT_H}
          rx={4}
          fill="rgba(255,255,255,0.03)"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth={1}
        />
        <line x1={p0x} y1={toSvgY(0.5)} x2={p3x} y2={toSvgY(0.5)} stroke="rgba(255,255,255,0.07)" strokeDasharray="3 3" />
        <line x1={toSvgX(0.5)} y1={p3y} x2={toSvgX(0.5)} y2={p0y} stroke="rgba(255,255,255,0.07)" strokeDasharray="3 3" />
        <line x1={p0x} y1={p0y} x2={p3x} y2={p3y} stroke="rgba(255,255,255,0.10)" strokeWidth={1} />

        {/* Subtle filled speed-graph silhouette behind the value curve */}
        <path d={speedPath} fill="rgba(56,189,248,0.12)" stroke="rgba(56,189,248,0.28)" strokeWidth={1} />

        {/* Tangent handle stems */}
        <line x1={p0x} y1={p0y} x2={p1x} y2={p1y} stroke="#38bdf8" strokeWidth={1.25} strokeOpacity={0.75} />
        <line x1={p3x} y1={p3y} x2={p2x} y2={p2y} stroke="#2dd4bf" strokeWidth={1.25} strokeOpacity={0.75} />

        {/* Main Cubic-Bezier value curve */}
        <path d={curvePath} fill="none" stroke="#ffffff" strokeWidth={2.25} strokeLinecap="round" />

        {/* Fixed endpoints */}
        <circle cx={p0x} cy={p0y} r={3} fill="#94a3b8" />
        <circle cx={p3x} cy={p3y} r={3} fill="#94a3b8" />

        {/* Draggable Handle P1 */}
        <circle
          cx={p1x}
          cy={p1y}
          r={dragging === 1 ? 6.5 : 5.5}
          fill="#38bdf8"
          stroke="#0f172a"
          strokeWidth={1.8}
          className="cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => {
            e.stopPropagation();
            svgRef.current?.setPointerCapture(e.pointerId);
            setDragging(1);
            setDraft(cb);
          }}
        />
        {/* Draggable Handle P2 */}
        <circle
          cx={p2x}
          cy={p2y}
          r={dragging === 2 ? 6.5 : 5.5}
          fill="#2dd4bf"
          stroke="#0f172a"
          strokeWidth={1.8}
          className="cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => {
            e.stopPropagation();
            svgRef.current?.setPointerCapture(e.pointerId);
            setDragging(2);
            setDraft(cb);
          }}
        />
      </svg>

      {/* Live motion feel preview track */}
      <div className="relative h-3 rounded-full bg-white/[0.06] overflow-hidden">
        <style>{`@keyframes cbPreviewSlide { 0%, 10% { left: 4%; } 75%, 100% { left: 90%; } }`}</style>
        <span
          key={`${cssTiming}-${previewMs}`}
          style={{
            animation: `cbPreviewSlide ${previewMs + 550}ms ${cssTiming} infinite`,
          }}
          className="absolute top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full bg-gradient-to-r from-sky-400 to-teal-300 shadow-[0_0_8px_rgba(45,212,191,0.7)]"
        />
      </div>

      <div className="flex items-center justify-between text-[9.5px] text-white/55 tabular-nums">
        <span>Speed + Curve</span>
        <span className="font-mono text-[9px] text-teal-200/90">
          ({x1.toFixed(2)}, {y1.toFixed(2)}, {x2.toFixed(2)}, {y2.toFixed(2)})
        </span>
      </div>
    </div>
  );
};

export default CubicBezierGraph;
