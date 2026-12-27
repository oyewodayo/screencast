// src/editor/studio/ParametricEqGraph.tsx
//
// Broadcast Studio / FabFilter Pro-Q–grade 6-Band Parametric EQ over a live 60 fps Dual-Layer
// FFT Spectrum Analyzer (real-time body + floating peak-hold trace):
//   - Individual translucent color-coded band curves behind the luminous composite EQ curve
//   - Drag any colored band node horizontally (20 Hz..20 kHz log) & vertically (-18..+18 dB)
//   - Scroll wheel over the analyzer to widen/narrow the selected band's Q factor
//   - Double-click any node to toggle bypass
//   - Machined StudioRotaryKnob dials for Frequency, Gain & Q below the analyzer

import React, { useEffect, useMemo, useRef, useState } from "react";
import { IoPowerOutline, IoRefreshOutline } from "react-icons/io5";
import {
  createDefaultParametricBands,
  eqResponseDb,
  type AudioEq,
  type ParametricBandType,
  type ParametricEqBand,
} from "../../utils/audioFx";
import { channelAnalyser, peekMixerAnalyser } from "../../utils/mixerGraph";
import { StudioRotaryKnob, type StudioTone } from "./StudioAudioControls";

const W = 280;
const H = 148;
const MIN_HZ = 20;
const MAX_HZ = 20000;
const RANGE_DB = 18;
const LOG_SPAN = Math.log(MAX_HZ / MIN_HZ);
const FREQS = Array.from({ length: 128 }, (_, i) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, i / 127));

const BAND_COLORS = ["#fb7185", "#fb923c", "#facc15", "#34d399", "#38bdf8", "#c084fc"];
const BAND_TONES: StudioTone[] = ["rose", "amber", "amber", "emerald", "sky", "violet"];

const BAND_TYPES: Array<{ id: ParametricBandType; label: string }> = [
  { id: "highpass", label: "HPF" },
  { id: "lowshelf", label: "L-Shelf" },
  { id: "peaking", label: "Bell" },
  { id: "highshelf", label: "H-Shelf" },
  { id: "lowpass", label: "LPF" },
  { id: "notch", label: "Notch" },
];

const freqToX = (hz: number) => (Math.log(Math.max(MIN_HZ, Math.min(MAX_HZ, hz)) / MIN_HZ) / LOG_SPAN) * W;
const xToFreq = (x: number) => MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, Math.max(0, Math.min(1, x / W)));
const dbToY = (db: number) => H / 2 - (Math.max(-RANGE_DB, Math.min(RANGE_DB, db)) / RANGE_DB) * (H / 2 - 10);
const yToDb = (y: number) => Math.max(-RANGE_DB, Math.min(RANGE_DB, ((H / 2 - y) / (H / 2 - 10)) * RANGE_DB));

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

  const selectedIdx = Math.max(0, bands.findIndex((b) => b.id === selectedId));
  const selectedBand = bands[selectedIdx] ?? bands[0];
  const selectedColor = BAND_COLORS[selectedIdx % BAND_COLORS.length];
  const selectedTone = BAND_TONES[selectedIdx % BAND_TONES.length];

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

  // High-DPI Live 60 fps FFT Spectrum Analyzer + Floating Peak-Hold Trace
  useEffect(() => {
    const canvas = specCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let visible = true;
    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            visible = entries[0]?.isIntersecting ?? true;
          })
        : null;
    io?.observe(canvas);

    let raf = 0;
    let idleTimer = 0;
    let disposed = false;
    let clearedWhenSilent = false;
    let bins: Uint8Array | null = null;
    const cols = Math.floor(W / 2) + 1;
    const peakHold = new Float32Array(cols);

    const scheduleNext = (active: boolean) => {
      if (disposed) return;
      if (active) {
        raf = requestAnimationFrame(draw);
      } else {
        idleTimer = window.setTimeout(() => {
          if (!disposed) raf = requestAnimationFrame(draw);
        }, 140);
      }
    };

    const draw = () => {
      raf = 0;
      if (disposed) return;
      if (!visible || document.hidden) {
        scheduleNext(false);
        return;
      }
      const analyser = (meterId ? channelAnalyser(meterId) : null) ?? peekMixerAnalyser();
      if (!analyser) {
        if (!clearedWhenSilent) {
          ctx.clearRect(0, 0, W, H);
          clearedWhenSilent = true;
        }
        scheduleNext(false);
        return;
      }
      if (!bins || bins.length !== analyser.frequencyBinCount) {
        bins = new Uint8Array(analyser.frequencyBinCount);
      }
      analyser.getByteFrequencyData(bins);
      const sr = analyser.context.sampleRate || 48000;
      const nyq = sr / 2;

      let hasSignal = false;
      for (let i = 0; i < cols; i++) {
        const hz = xToFreq(i * 2);
        const idx = Math.max(0, Math.min(bins.length - 1, Math.round((hz / nyq) * (bins.length - 1))));
        const mag = bins[idx] / 255;
        if (mag > 0.01) hasSignal = true;
        if (mag > peakHold[i]) peakHold[i] = mag;
        else peakHold[i] = Math.max(0, peakHold[i] - 0.0045);
        if (peakHold[i] > 0.01) hasSignal = true;
      }

      if (!hasSignal) {
        if (!clearedWhenSilent) {
          ctx.clearRect(0, 0, W, H);
          clearedWhenSilent = true;
        }
        scheduleNext(false);
        return;
      }

      clearedWhenSilent = false;
      ctx.clearRect(0, 0, W, H);
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < cols; i++) {
        const px = i * 2;
        const hz = xToFreq(px);
        const idx = Math.max(0, Math.min(bins.length - 1, Math.round((hz / nyq) * (bins.length - 1))));
        const mag = bins[idx] / 255;
        ctx.lineTo(px, H - mag * (H - 12));
      }
      ctx.lineTo(W, H);
      ctx.closePath();

      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, "rgba(56, 189, 248, 0.34)");
      grad.addColorStop(0.55, "rgba(16, 185, 129, 0.16)");
      grad.addColorStop(1, "rgba(16, 185, 129, 0.02)");
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Subtle peak-hold ghost trace
      ctx.beginPath();
      for (let i = 0; i < cols; i++) {
        const px = i * 2;
        const y = H - peakHold[i] * (H - 12);
        if (i === 0) ctx.moveTo(px, y);
        else ctx.lineTo(px, y);
      }
      ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
      ctx.lineWidth = 0.8;
      ctx.stroke();

      scheduleNext(true);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      disposed = true;
      io?.disconnect();
      if (raf) cancelAnimationFrame(raf);
      if (idleTimer) window.clearTimeout(idleTimer);
    };
  }, [meterId]);

  const compositePath = useMemo(() => {
    const resp = eqResponseDb({ low: 0, mid: 0, high: 0, midFreq: 1000, midQ: 1, bands }, FREQS);
    return resp
      .map((db, i) => `${i === 0 ? "M" : "L"}${((i / (FREQS.length - 1)) * W).toFixed(1)},${dbToY(db).toFixed(1)}`)
      .join(" ");
  }, [bands]);

  // Individual translucent curve for the currently selected active band (Pro-Q style)
  const selectedBandPath = useMemo(() => {
    if (!selectedBand || !selectedBand.enabled) return "";
    const resp = eqResponseDb({ low: 0, mid: 0, high: 0, midFreq: 1000, midQ: 1, bands: [selectedBand] }, FREQS);
    return resp
      .map((db, i) => `${i === 0 ? "M" : "L"}${((i / (FREQS.length - 1)) * W).toFixed(1)},${dbToY(db).toFixed(1)}`)
      .join(" ");
  }, [selectedBand]);

  const fromPointer = (clientX: number, clientY: number) => {
    const el = svgRef.current;
    if (!el) return { freq: 1000, gain: 0 };
    const r = el.getBoundingClientRect();
    const sx = ((clientX - r.left) / Math.max(1, r.width)) * W;
    const sy = ((clientY - r.top) / Math.max(1, r.height)) * H;
    return { freq: Math.round(xToFreq(sx)), gain: Math.round(yToDb(sy) * 2) / 2 };
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragId || (e.pointerType === "mouse" && e.buttons !== 1)) return;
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

  const freqNorm = Math.log(Math.max(MIN_HZ, selectedBand.freq) / MIN_HZ) / LOG_SPAN;

  return (
    <div className="flex flex-col gap-2">
      {/* Recessed Obsidian Glass Analyzer Bezel */}
      <div className="relative rounded-lg overflow-hidden bg-[#07090d] border border-white/[0.12] shadow-[inset_0_2px_10px_rgba(0,0,0,0.85)]">
        <canvas
          ref={specCanvasRef}
          style={{ width: "100%", height: H }}
          className="absolute inset-0 pointer-events-none"
        />

        {/* Floating Live Band Readout HUD Pill */}
        {selectedBand && (
          <div className="absolute top-1.5 left-2 z-10 pointer-events-none flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-black/70 border border-white/10 backdrop-blur-sm">
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background: selectedBand.enabled ? selectedColor : "#52525b",
                boxShadow: selectedBand.enabled ? `0 0 6px ${selectedColor}` : undefined,
              }}
            />
            <span className="font-mono text-[9px] text-white/90 tabular-nums">
              {fmtHz(selectedBand.freq)} Hz
              {hasGain ? ` · ${selectedBand.gain > 0 ? "+" : ""}${selectedBand.gain.toFixed(1)} dB` : ""}
              {` · Q ${selectedBand.q.toFixed(1)}`}
            </span>
          </div>
        )}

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
          className="relative w-full h-[148px] block select-none touch-none"
        >
          {/* Calibrated Frequency Graticule */}
          {[50, 100, 200, 500, 1000, 2000, 5000, 10000].map((hz) => {
            const x = freqToX(hz);
            const major = hz === 100 || hz === 1000 || hz === 10000;
            return (
              <g key={hz}>
                <line
                  x1={x}
                  x2={x}
                  y1={0}
                  y2={H}
                  stroke={major ? "rgba(255,255,255,0.11)" : "rgba(255,255,255,0.045)"}
                  strokeWidth={1}
                />
                {(major || hz === 50 || hz === 500 || hz === 5000) && (
                  <text x={x + 2} y={H - 3.5} fontSize={7.5} fontFamily="monospace" fill="rgba(255,255,255,0.36)">
                    {fmtHz(hz)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Calibrated dB Graticule (+12, +6, 0, -6, -12) */}
          {[-12, -6, 0, 6, 12].map((db) => (
            <g key={db}>
              <line
                x1={0}
                x2={W}
                y1={dbToY(db)}
                y2={dbToY(db)}
                stroke={db === 0 ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.06)"}
                strokeDasharray={db === 0 ? undefined : "2 3"}
                strokeWidth={1}
              />
              {db !== 0 && (
                <text x={W - 3} y={dbToY(db) - 2} textAnchor="end" fontSize={6.5} fontFamily="monospace" fill="rgba(255,255,255,0.26)">
                  {db > 0 ? `+${db}` : db}
                </text>
              )}
            </g>
          ))}

          {/* Selected Band Individual Shaded Bell Fill (Pro-Q style) */}
          {selectedBandPath && (
            <>
              <path
                d={`${selectedBandPath} L${W},${dbToY(0)} L0,${dbToY(0)} Z`}
                fill={selectedColor}
                fillOpacity={0.14}
              />
              <path
                d={selectedBandPath}
                fill="none"
                stroke={selectedColor}
                strokeOpacity={0.55}
                strokeWidth={1}
                strokeDasharray="3 2"
              />
            </>
          )}

          {/* Composite EQ Response Fill + Luminous Curve */}
          <path
            d={`${compositePath} L${W},${dbToY(0)} L0,${dbToY(0)} Z`}
            fill="rgba(52, 211, 153, 0.13)"
          />
          <path
            d={compositePath}
            fill="none"
            stroke="#34d399"
            strokeWidth={2}
            style={{ filter: "drop-shadow(0 0 4px rgba(52,211,153,0.45))" }}
          />

          {/* Draggable Luminous Band Handles */}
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
                {selected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={11}
                    fill={b.enabled ? color : "rgba(255,255,255,0.2)"}
                    fillOpacity={0.22}
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={selected ? 7 : 5.5}
                  fill={b.enabled ? color : "#27272a"}
                  stroke={selected ? "#ffffff" : "#07090d"}
                  strokeWidth={selected ? 1.8 : 1.2}
                  opacity={b.enabled ? 1 : 0.55}
                />
                <text
                  x={cx}
                  y={cy + 2.6}
                  textAnchor="middle"
                  fontSize={7.5}
                  fontWeight={800}
                  fill={b.enabled ? "#07090d" : "#a1a1aa"}
                  pointerEvents="none"
                >
                  {idx + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Band Selector LED Chips + Flat Reset */}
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
                className={`w-6 h-5 rounded-[4px] border text-[10px] font-bold transition-all ${
                  active ? "border-white/80 scale-105 shadow-sm" : "border-white/10 opacity-75 hover:opacity-100"
                }`}
                style={{
                  backgroundColor: b.enabled ? `${color}28` : "#16181e",
                  color: b.enabled ? color : "#71717a",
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
          title="Reset all 6 EQ bands to flat"
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#181a20] hover:bg-[#23262f] border border-white/10 text-[9.5px] text-neutral-300 hover:text-white transition-colors"
        >
          <IoRefreshOutline size={10} />
          Flat
        </button>
      </div>

      {/* Hardware EQ Band Module: Power + Filter Type + 3 Machined Rotary Knobs */}
      {selectedBand && (
        <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#12141a] border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
          <div className="flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => updateBand(selectedBand.id, { enabled: !selectedBand.enabled })}
              title={selectedBand.enabled ? "Bypass this band" : "Enable this band"}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-semibold transition-all ${
                selectedBand.enabled
                  ? "bg-white/[0.07] border-white/20 text-white"
                  : "bg-black/30 border-white/[0.07] text-neutral-500"
              }`}
            >
              <IoPowerOutline size={10} style={{ color: selectedBand.enabled ? selectedColor : undefined }} />
              B{selectedIdx + 1}
            </button>
            <div className="flex items-center gap-0.5 flex-wrap justify-end">
              {BAND_TYPES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => updateBand(selectedBand.id, { type: t.id, enabled: true })}
                  className={`px-1.5 py-0.5 rounded text-[8.5px] font-medium border transition-colors ${
                    selectedBand.type === t.id
                      ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/50"
                      : "bg-[#1a1c23] text-neutral-400 hover:text-neutral-200 border-white/[0.07]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 pt-1 border-t border-white/[0.06] place-items-center">
            <StudioRotaryKnob
              label="Freq"
              value={freqNorm}
              min={0}
              max={1}
              step={0.002}
              tone={selectedTone}
              size={40}
              valueLabel={`${fmtHz(selectedBand.freq)} Hz`}
              onChange={(n) =>
                updateBand(selectedBand.id, {
                  freq: Math.round(MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, n)),
                  enabled: true,
                })
              }
            />
            <StudioRotaryKnob
              label="Gain"
              value={hasGain ? selectedBand.gain : 0}
              min={-18}
              max={18}
              step={0.5}
              resetTo={0}
              bipolar
              disabled={!hasGain}
              tone={selectedTone}
              size={40}
              valueLabel={hasGain ? `${selectedBand.gain > 0 ? "+" : ""}${selectedBand.gain.toFixed(1)} dB` : "—"}
              onChange={(g) => updateBand(selectedBand.id, { gain: g, enabled: true })}
            />
            <StudioRotaryKnob
              label="Q / Width"
              value={selectedBand.q}
              min={0.2}
              max={8}
              step={0.1}
              resetTo={1}
              tone={selectedTone}
              size={40}
              valueLabel={`Q ${selectedBand.q.toFixed(1)}`}
              onChange={(q) => updateBand(selectedBand.id, { q })}
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default ParametricEqGraph;
