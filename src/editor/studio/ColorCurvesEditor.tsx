// src/editor/studio/ColorCurvesEditor.tsx
//
// Interactive DaVinci Resolve–style RGB/Luma & 6 HSL Curves Editor:
//   - Custom Curves: Y (Luma), R (Red), G (Green), B (Blue)
//   - 6 HSL Curves: Hue vs Hue, Hue vs Sat, Hue vs Lum, Lum vs Sat, Sat vs Sat, Sat vs Lum
//   - Click canvas to add a control point, drag smoothly, double-click to delete,
//     plus 6 quick-anchor hue dots (Red, Yellow, Green, Cyan, Blue, Magenta).

import React, { useMemo, useRef, useState } from "react";
import { IoRefreshOutline } from "react-icons/io5";
import type { EngineColorCurves, EngineCurvePoint } from "../engineClient";
import { evalCurve } from "./proColorMath";

type CurveKey = keyof EngineColorCurves;

interface CurveMeta {
  key: CurveKey;
  label: string;
  shortLabel: string;
  kind: "rgb" | "hsl-delta" | "hsl-mul";
  stroke: string;
  xRainbow?: boolean;
}

const CURVE_LIST: CurveMeta[] = [
  { key: "luma", label: "Luma (Y)", shortLabel: "Y", kind: "rgb", stroke: "#f8fafc" },
  { key: "red", label: "Red", shortLabel: "R", kind: "rgb", stroke: "#f87171" },
  { key: "green", label: "Green", shortLabel: "G", kind: "rgb", stroke: "#4ade80" },
  { key: "blue", label: "Blue", shortLabel: "B", kind: "rgb", stroke: "#60a5fa" },
  { key: "hueVsHue", label: "Hue vs Hue", shortLabel: "H×H", kind: "hsl-delta", stroke: "#f472b6", xRainbow: true },
  { key: "hueVsSat", label: "Hue vs Sat", shortLabel: "H×S", kind: "hsl-mul", stroke: "#38bdf8", xRainbow: true },
  { key: "hueVsLum", label: "Hue vs Lum", shortLabel: "H×L", kind: "hsl-delta", stroke: "#fbbf24", xRainbow: true },
  { key: "lumVsSat", label: "Lum vs Sat", shortLabel: "L×S", kind: "hsl-mul", stroke: "#a78bfa" },
  { key: "satVsSat", label: "Sat vs Sat", shortLabel: "S×S", kind: "hsl-mul", stroke: "#34d399" },
  { key: "satVsLum", label: "Sat vs Lum", shortLabel: "S×L", kind: "hsl-delta", stroke: "#fb923c" },
];

const HUE_ANCHORS = [
  { label: "R", x: 0.01, color: "#ef4444" },
  { label: "Y", x: 0.167, color: "#eab308" },
  { label: "G", x: 0.333, color: "#22c55e" },
  { label: "C", x: 0.5, color: "#06b6d4" },
  { label: "B", x: 0.667, color: "#3b82f6" },
  { label: "M", x: 0.833, color: "#d946ef" },
];

const W = 236;
const H = 148;
const PAD = 10;

function defaultPoints(meta: CurveMeta): EngineCurvePoint[] {
  if (meta.kind === "rgb") {
    return [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ];
  }
  const mid = meta.kind === "hsl-mul" ? 1 : 0;
  return [
    { x: 0, y: mid },
    { x: 1, y: mid },
  ];
}

function valueToNormY(meta: CurveMeta, val: number): number {
  if (meta.kind === "rgb") return Math.max(0, Math.min(1, val));
  if (meta.kind === "hsl-mul") return Math.max(0, Math.min(1, val / 2)); // 0..2 -> 0..1 (1.0 at center)
  return Math.max(0, Math.min(1, val + 0.5)); // -0.5..0.5 -> 0..1 (0.0 at center)
}

function normYToValue(meta: CurveMeta, ny: number): number {
  const c = Math.max(0, Math.min(1, ny));
  if (meta.kind === "rgb") return c;
  if (meta.kind === "hsl-mul") return c * 2;
  return c - 0.5;
}

interface ColorCurvesEditorProps {
  curves: EngineColorCurves;
  onChange: (next: EngineColorCurves) => void;
}

export const ColorCurvesEditor: React.FC<ColorCurvesEditorProps> = ({ curves, onChange }) => {
  const [activeKey, setActiveKey] = useState<CurveKey>("luma");
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const meta = CURVE_LIST.find((c) => c.key === activeKey) ?? CURVE_LIST[0];
  const rawPoints = curves[activeKey];
  const points: EngineCurvePoint[] = useMemo(
    () => (rawPoints && rawPoints.length >= 2 ? rawPoints : defaultPoints(meta)),
    [rawPoints, meta]
  );

  const commitPoints = (nextPts: EngineCurvePoint[]) => {
    const sorted = [...nextPts].sort((a, b) => a.x - b.x);
    onChange({ ...curves, [activeKey]: sorted });
  };

  const resetCurrentCurve = () => {
    const next = { ...curves };
    delete next[activeKey];
    onChange(next);
  };

  const toSvg = (x: number, yVal: number): [number, number] => {
    const sx = PAD + Math.max(0, Math.min(1, x)) * (W - PAD * 2);
    const sy = PAD + (1 - valueToNormY(meta, yVal)) * (H - PAD * 2);
    return [sx, sy];
  };

  const fromPointer = (clientX: number, clientY: number): { x: number; yVal: number } => {
    const el = svgRef.current;
    if (!el) return { x: 0.5, yVal: meta.kind === "hsl-mul" ? 1 : meta.kind === "hsl-delta" ? 0 : 0.5 };
    const rect = el.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left - PAD) / Math.max(1, rect.width - PAD * 2)));
    const ny = Math.max(0, Math.min(1, 1 - (clientY - rect.top - PAD) / Math.max(1, rect.height - PAD * 2)));
    return { x: nx, yVal: normYToValue(meta, ny) };
  };

  const polylinePath = useMemo(() => {
    const idDef = meta.kind === "hsl-mul" ? 1 : meta.kind === "hsl-delta" ? 0 : 0.5;
    const steps = 64;
    const segs: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      const yVal = evalCurve(points, x, meta.kind === "rgb" ? x : idDef);
      const [sx, sy] = toSvg(x, yVal);
      segs.push(`${i === 0 ? "M" : "L"}${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    return segs.join(" ");
  }, [points, meta]);

  const addOrGrabPoint = (e: React.PointerEvent<SVGSVGElement>) => {
    const { x, yVal } = fromPointer(e.clientX, e.clientY);
    const [px, py] = toSvg(x, yVal);
    // Hit test existing points first
    const hit = points.findIndex((pt) => {
      const [sx, sy] = toSvg(pt.x, pt.y);
      return Math.hypot(sx - px, sy - py) < 11;
    });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (hit >= 0) {
      setDragIdx(hit);
      return;
    }
    const next = [...points, { x, y: yVal }].sort((a, b) => a.x - b.x);
    const addedIdx = next.findIndex((p) => p.x === x && p.y === yVal);
    commitPoints(next);
    setDragIdx(addedIdx >= 0 ? addedIdx : null);
  };

  const handleMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (dragIdx === null || e.buttons !== 1) return;
    const { x, yVal } = fromPointer(e.clientX, e.clientY);
    const next = points.map((pt, i) => {
      if (i !== dragIdx) return pt;
      if (i === 0) return { x: 0, y: yVal };
      if (i === points.length - 1) return { x: 1, y: yVal };
      const minX = points[i - 1].x + 0.02;
      const maxX = points[i + 1].x - 0.02;
      return { x: Math.max(minX, Math.min(maxX, x)), y: yVal };
    });
    commitPoints(next);
  };

  const removePoint = (idx: number) => {
    if (idx <= 0 || idx >= points.length - 1) return;
    commitPoints(points.filter((_, i) => i !== idx));
  };

  const dropHueAnchor = (anchorX: number) => {
    const idDef = meta.kind === "hsl-mul" ? 1 : 0;
    const curY = evalCurve(points, anchorX, idDef);
    const existing = points.findIndex((p) => Math.abs(p.x - anchorX) < 0.03);
    if (existing >= 0) return;
    commitPoints([...points, { x: anchorX, y: curY }]);
  };

  return (
    <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
      {/* RGB / Luma Curve Tabs */}
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {CURVE_LIST.slice(0, 4).map((c) => {
            const edited = (curves[c.key]?.length ?? 0) > 0;
            const active = activeKey === c.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setActiveKey(c.key)}
                className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                  active ? "bg-white/15 ring-1 ring-white/30" : "bg-white/5 hover:bg-white/10 opacity-75"
                }`}
                style={{ color: c.stroke }}
              >
                {c.shortLabel}
                {edited && <span className="ml-0.5 text-[8px]">•</span>}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={resetCurrentCurve}
          title={`Reset ${meta.label} curve`}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] text-white/60 hover:text-white"
        >
          <IoRefreshOutline size={11} />
          Reset
        </button>
      </div>

      {/* 6 DaVinci Resolve HSL Curves Tabs */}
      <div className="grid grid-cols-3 gap-1">
        {CURVE_LIST.slice(4).map((c) => {
          const edited = (curves[c.key]?.length ?? 0) > 0;
          const active = activeKey === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => setActiveKey(c.key)}
              className={`px-1.5 py-0.5 rounded text-[9.5px] truncate transition-colors ${
                active
                  ? "bg-blue-500/25 text-blue-100 ring-1 ring-blue-400/50 font-medium"
                  : "bg-white/[0.04] text-white/65 hover:bg-white/10"
              }`}
            >
              {c.label}
              {edited && <span className="ml-1 text-emerald-400">•</span>}
            </button>
          );
        })}
      </div>

      {/* Interactive Spline Graph */}
      <div className="relative rounded overflow-hidden ring-1 ring-white/15 bg-[#090b10]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          onPointerDown={addOrGrabPoint}
          onPointerMove={handleMove}
          onPointerUp={() => setDragIdx(null)}
          onPointerCancel={() => setDragIdx(null)}
          className="w-full h-[148px] block cursor-crosshair select-none touch-none"
        >
          <defs>
            <linearGradient id="briefcastHueGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#ff3b30" />
              <stop offset="17%" stopColor="#ffcc00" />
              <stop offset="33%" stopColor="#34c759" />
              <stop offset="50%" stopColor="#32ade6" />
              <stop offset="67%" stopColor="#007aff" />
              <stop offset="83%" stopColor="#af52de" />
              <stop offset="100%" stopColor="#ff3b30" />
            </linearGradient>
          </defs>

          {/* Subtle rainbow tint for Hue-axis curves */}
          {meta.xRainbow && (
            <rect
              x={PAD}
              y={H - PAD - 6}
              width={W - PAD * 2}
              height={6}
              rx={2}
              fill="url(#briefcastHueGrad)"
              opacity={0.75}
            />
          )}

          {/* 4x4 Grid */}
          {[0.25, 0.5, 0.75].map((f) => {
            const gx = PAD + f * (W - PAD * 2);
            const gy = PAD + f * (H - PAD * 2);
            return (
              <g key={f} stroke="rgba(255,255,255,0.08)" strokeWidth={1}>
                <line x1={gx} y1={PAD} x2={gx} y2={H - PAD} />
                <line x1={PAD} y1={gy} x2={W - PAD} y2={gy} />
              </g>
            );
          })}

          {/* Baseline reference (diagonal for RGB, center horizontal for HSL) */}
          {meta.kind === "rgb" ? (
            <line
              x1={PAD}
              y1={H - PAD}
              x2={W - PAD}
              y2={PAD}
              stroke="rgba(255,255,255,0.18)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          ) : (
            <line
              x1={PAD}
              y1={H / 2}
              x2={W - PAD}
              y2={H / 2}
              stroke="rgba(255,255,255,0.22)"
              strokeDasharray="3 3"
              strokeWidth={1}
            />
          )}

          {/* Smooth curve path */}
          <path d={polylinePath} fill="none" stroke={meta.stroke} strokeWidth={2} />

          {/* Draggable control points */}
          {points.map((pt, idx) => {
            const [cx, cy] = toSvg(pt.x, pt.y);
            return (
              <circle
                key={`${idx}-${pt.x.toFixed(3)}`}
                cx={cx}
                cy={cy}
                r={dragIdx === idx ? 5.5 : 4.2}
                fill={dragIdx === idx ? "#ffffff" : meta.stroke}
                stroke="#090b10"
                strokeWidth={1.5}
                onDoubleClick={(ev) => {
                  ev.stopPropagation();
                  removePoint(idx);
                }}
              />
            );
          })}
        </svg>
      </div>

      {/* Quick Hue Anchor Dots for Hue-vs-* curves */}
      {meta.xRainbow && (
        <div className="flex items-center justify-between gap-1">
          <span className="text-[9.5px] text-white/45">Quick Anchors:</span>
          <div className="flex items-center gap-1">
            {HUE_ANCHORS.map((a) => (
              <button
                key={a.label}
                type="button"
                onClick={() => dropHueAnchor(a.x)}
                title={`Add ${a.label} hue anchor`}
                className="w-4 h-4 rounded-full ring-1 ring-white/30 hover:scale-110 transition-transform"
                style={{ backgroundColor: a.color }}
              />
            ))}
          </div>
        </div>
      )}

      <p className="text-[9.5px] text-white/45 leading-snug">
        Click graph to add points · Drag to sculpt · Double-click a point to remove.
      </p>
    </div>
  );
};

export default ColorCurvesEditor;
