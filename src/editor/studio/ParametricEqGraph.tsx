// src/editor/studio/ParametricEqGraph.tsx
//
// Interactive FabFilter Pro-Q / DaVinci Fairlight–style 6-Band Parametric EQ drawn over a live
// 60 fps FFT Spectrum Analyzer (tapped directly from `mixerGraph.ts` AnalyserNode):
//   - Drag any colored band node horizontally (20 Hz..20 kHz log scale) & vertically (-18..+18 dB)
//   - Scroll wheel over the selected node to widen/narrow its Q factor
//   - Switch band types: High-Pass, Low Shelf, Bell (Peaking), High Shelf, Low-Pass, Notch
//   - Double-click any band node to toggle bypass

import React, { useEffect, useMemo, useRef, useState } from "react";
import { IoRefreshOutline } from "react-icons/io5";
import {
  createDefaultParametricBands,
  eqResponseDb,
  type AudioEq,
  type ParametricBandType,
  type ParametricEqBand,
} from "../../utils/audioFx";
import { channelAnalyser, mixerAnalyser } from "../../utils/mixerGraph";

const W = 248;
const H = 128;
const MIN_HZ = 20;
const MAX_HZ = 20000;
const RANGE_DB = 18;
const LOG_SPAN = Math.log(MAX_HZ / MIN_HZ);
const FREQS = Array.from({ length: 112 }, (_, i) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, i / 111));

const BAND_COLORS = ["#f87171", "#fb923c", "#facc15", "#34d399", "#38bdf8", "#c084fc"];

const BAND_TYPES: Array<{ id: ParametricBandType; label: string }> = [
  { id: "highpass", label: "HPF" },
  { id: "lowshelf", label: "Low Shelf" },
  { id: "peaking", label: "Bell" },
  { id: "highshelf", label: "High Shelf" },
  { id: "lowpass", label: "LPF" },
  { id: "notch", label: "Notch" },
];

const freqToX = (hz: number) => (Math.log(Math.max(MIN_HZ, Math.min(MAX_HZ, hz)) / MIN_HZ) / LOG_SPAN) * W;
const xToFreq = (x: number) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, Math.max(0, Math.min(1, x / W)));
const dbToY = (db: number) => H / 2 - (Math.max(-RANGE_DB, Math.min(RANGE_DB, db)) / RANGE_DB) * (H / 2 - 6);
const yToDb = (y: number) => Math.max(-RANGE_DB, Math.min(RANGE_DB, ((H / 2 - y) / (H / 2 - 6)) * RANGE_DB));

const fmtHz = (f: number) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`);

interface ParametricEqGraphProps {
  eq: AudioEq | undefined;
  meterId?: string;
  onChange: (nextEq: AudioEq | undefined) => void;
}

export const ParametricEqGraph: React.FC<ParametricEqGraphProps> = ({ eq, meterId, onChange }) => {
  const bands = useMemo<ParametricEqBand[]>(
    () => (eq?.bands && eq.bands.length > 0 ? eq.bands : createDefaultParametricBands(eq)),
    [eq]
  );
  const [selectedId, setSelectedId] = useState<string>(bands[3]?.id ?? bands[0]?.id ?? "b4");
  const [dragId, setDragId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const specCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const selectedBand = bands.find((b) => b.id === selectedId) ?? bands[0];

  const commitBands = (nextBands: ParametricEqBand[]) => {
    onChange({
      low: 0,
      mid: 0,
      high: 0,
      midFreq: 1000,
      midQ: 1,
      bands: nextBands,
    });
  };

  const updateBand = (id: string, patch: Partial<ParametricEqBand>) => {
    commitBands(bands.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  // Live FFT spectrum canvas rendered behind the SVG EQ curve
  useEffect(() => {
    const canvas = specCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let visible = true;
    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            visible = entries[0]?.isIntersecting ?? true;
          })
        : null;
    io?.observe(canvas);

    let raf = 0;
    let bins: Uint8Array | null = null;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (!visible) return;
      ctx.clearRect(0, 0, W, H);
      const analyser = (meterId ? channelAnalyser(meterId) : null) ?? mixerAnalyser();
      if (!analyser) return;
      if (!bins || bins.length !== analyser.frequencyBinCount) {
        bins = new Uint8Array(analyser.frequencyBinCount);
      }
      analyser.getByteFrequencyData(bins);
      const sr = analyser.context.sampleRate || 48000;
      const nyq = sr / 2;

      ctx.beginPath();
      ctx.moveTo(0, H);
      let hasSignal = false;
      for (let px = 0; px <= W; px += 2) {
        const hz = xToFreq(px);
        const idx = Math.max(0, Math.min(bins.length - 1, Math.round((hz / nyq) * (bins.length - 1))));
        const mag = bins[idx] / 255;
        if (mag > 0.01) hasSignal = true;
        const y = H - mag * (H - 10);
        ctx.lineTo(px, y);
      }
      ctx.lineTo(W, H);
      ctx.closePath();
      if (hasSignal) {
        const grad = ctx.createLinearGradient(0, 0, 0, H);
        grad.addColorStop(0, "rgba(56, 189, 248, 0.34)");
        grad.addColorStop(1, "rgba(56, 189, 248, 0.03)");
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.52)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => {
      io?.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [meterId]);

  const compositePath = useMemo(() => {
    const resp = eqResponseDb(
      { low: 0, mid: 0, high: 0, midFreq: 1000, midQ: 1, bands },
      FREQS
    );
    return resp
      .map((db, i) => `${i === 0 ? "M" : "L"}${((i / (FREQS.length - 1)) * W).toFixed(1)},${dbToY(db).toFixed(1)}`)
      .join(" ");
  }, [bands]);

  const fromPointer = (clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { freq: 1000, gain: 0 };
    const r = el.getBoundingClientRect();
    const sx = ((clientX - r.left) / Math.max(1, r.width)) * W;
    const sy = ((clientY - r.top) / Math.max(1, r.height)) * H;
    return { freq: Math.round(xToFreq(sx)), gain: Math.round(yToDb(sy) * 2) / 2 };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragId || e.buttons !== 1) return;
    const band = bands.find((b) => b.id === dragId);
    if (!band) return;
    const { freq, gain } = fromPointer(e.clientX, e.clientY);
    const hasGain = band.type === "lowshelf" || band.type === "peaking" || band.type === "highshelf";
    updateBand(dragId, {
      freq: Math.max(20, Math.min(20000, freq)),
      ...(hasGain ? { gain } : {}),
      enabled: true,
    });
  };

  const hasGain =
    selectedBand.type === "lowshelf" ||
    selectedBand.type === "peaking" ||
    selectedBand.type === "highshelf";

  return (
    <div className="flex flex-col gap-2">
      {/* Live Spectrum + Draggable Parametric EQ Canvas */}
      <div className="relative rounded-lg overflow-hidden bg-[#07090e] ring-1 ring-white/15">
        <canvas
          ref={specCanvasRef}
          width={W}
          height={H}
          className="absolute inset-0 w-full h-[128px] pointer-events-none"
        />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          onPointerMove={handlePointerMove}
          onPointerUp={() => setDragId(null)}
          onPointerCancel={() => setDragId(null)}
          onWheel={(e) => {
            if (!selectedBand) return;
            e.preventDefault();
            const delta = e.deltaY > 0 ? -0.15 : 0.15;
            updateBand(selectedBand.id, {
              q: Math.round(Math.max(0.2, Math.min(8, selectedBand.q + delta)) * 10) / 10,
            });
          }}
          className="relative w-full h-[128px] block select-none touch-none"
        >
          {/* Frequency Grid (100, 1k, 10k Hz) */}
          {[50, 100, 500, 1000, 5000, 10000].map((hz) => {
            const x = freqToX(hz);
            return (
              <g key={hz}>
                <line x1={x} x2={x} y1={0} y2={H} stroke="rgba(255,255,255,0.07)" strokeWidth={1} />
                {(hz === 100 || hz === 1000 || hz === 10000) && (
                  <text x={x + 2} y={H - 3} fontSize={7.5} fill="rgba(255,255,255,0.35)">
                    {fmtHz(hz)}
                  </text>
                )}
              </g>
            );
          })}
          {/* 0 dB & ±9 dB horizontal grid */}
          {[-9, 0, 9].map((db) => (
            <line
              key={db}
              x1={0}
              x2={W}
              y1={dbToY(db)}
              y2={dbToY(db)}
              stroke={db === 0 ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.06)"}
              strokeDasharray={db === 0 ? undefined : "2 3"}
              strokeWidth={1}
            />
          ))}

          {/* Composite EQ Response Fill + Curve */}
          <path
            d={`${compositePath} L${W},${dbToY(0)} L0,${dbToY(0)} Z`}
            fill="rgba(45, 212, 191, 0.14)"
          />
          <path d={compositePath} fill="none" stroke="rgb(45, 212, 191)" strokeWidth={1.8} />

          {/* Draggable Band Handles */}
          {bands.map((b, idx) => {
            const color = BAND_COLORS[idx % BAND_COLORS.length];
            const cx = freqToX(b.freq);
            const cy = dbToY(b.type === "highpass" || b.type === "lowpass" || b.type === "notch" ? 0 : b.gain);
            const selected = b.id === selectedBand.id;
            return (
              <g
                key={b.id}
                className="cursor-grab active:cursor-grabbing"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedId(b.id);
                  setDragId(b.id);
                  svgRef.current?.setPointerCapture(e.pointerId);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  updateBand(b.id, { enabled: !b.enabled });
                }}
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={selected ? 7 : 5.5}
                  fill={b.enabled ? color : "rgba(80,80,90,0.6)"}
                  stroke={selected ? "#ffffff" : "#07090e"}
                  strokeWidth={selected ? 1.8 : 1.2}
                  opacity={b.enabled ? 1 : 0.45}
                />
                <text
                  x={cx}
                  y={cy + 2.5}
                  textAnchor="middle"
                  fontSize={7.5}
                  fontWeight={700}
                  fill="#07090e"
                  pointerEvents="none"
                >
                  {idx + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Band Selector Chips + Reset All */}
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          {bands.map((b, idx) => {
            const color = BAND_COLORS[idx % BAND_COLORS.length];
            const active = b.id === selectedBand.id;
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setSelectedId(b.id)}
                className={`w-6 h-5 rounded text-[10px] font-bold transition-all ${
                  active ? "ring-1 ring-white scale-105" : "opacity-70 hover:opacity-100"
                }`}
                style={{
                  backgroundColor: b.enabled ? `${color}33` : "rgba(255,255,255,0.06)",
                  color: b.enabled ? color : "rgba(255,255,255,0.4)",
                }}
              >
                {idx + 1}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => onChange(undefined)}
          title="Reset all EQ bands to flat"
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] text-white/60 hover:text-white"
        >
          <IoRefreshOutline size={11} />
          Flat
        </button>
      </div>

      {/* Selected Band Inspector */}
      {selectedBand && (
        <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
          <div className="flex items-center justify-between gap-1">
            <label className="flex items-center gap-1.5 text-[10.5px] font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={selectedBand.enabled}
                onChange={(e) => updateBand(selectedBand.id, { enabled: e.target.checked })}
                className="accent-teal-400"
              />
              <span>Band {bands.findIndex((b) => b.id === selectedBand.id) + 1}</span>
            </label>
            <div className="flex items-center gap-0.5">
              {BAND_TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => updateBand(selectedBand.id, { type: t.id, enabled: true })}
                  className={`px-1 py-0.5 rounded text-[9px] ${
                    selectedBand.type === t.id
                      ? "bg-teal-500/30 text-teal-200 ring-1 ring-teal-400/50"
                      : "bg-white/5 text-white/55 hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-[10px]">
            <span className="w-12 text-white/55">Freq</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.002}
              value={Math.log(Math.max(MIN_HZ, selectedBand.freq) / MIN_HZ) / LOG_SPAN}
              onChange={(e) =>
                updateBand(selectedBand.id, {
                  freq: Math.round(MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, parseFloat(e.target.value))),
                  enabled: true,
                })
              }
              className="flex-1 h-1 accent-teal-400 cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-white/75">{fmtHz(selectedBand.freq)} Hz</span>
          </label>

          {hasGain && (
            <label className="flex items-center gap-2 text-[10px]">
              <span className="w-12 text-white/55">Gain</span>
              <input
                type="range"
                min={-18}
                max={18}
                step={0.5}
                value={selectedBand.gain}
                onChange={(e) => updateBand(selectedBand.id, { gain: parseFloat(e.target.value), enabled: true })}
                className="flex-1 h-1 accent-teal-400 cursor-pointer"
              />
              <span className="w-12 text-right font-mono text-white/75">
                {selectedBand.gain > 0 ? "+" : ""}
                {selectedBand.gain.toFixed(1)} dB
              </span>
            </label>
          )}

          <label className="flex items-center gap-2 text-[10px]">
            <span className="w-12 text-white/55">Width Q</span>
            <input
              type="range"
              min={0.2}
              max={8}
              step={0.1}
              value={selectedBand.q}
              onChange={(e) => updateBand(selectedBand.id, { q: parseFloat(e.target.value) })}
              className="flex-1 h-1 accent-teal-400 cursor-pointer"
            />
            <span className="w-12 text-right font-mono text-white/75">Q {selectedBand.q.toFixed(1)}</span>
          </label>
        </div>
      )}
    </div>
  );
};

export default ParametricEqGraph;
