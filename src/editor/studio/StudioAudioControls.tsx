// src/editor/studio/StudioAudioControls.tsx
//
// Hardware-grade Broadcast Audio Console Controls Kit (Premiere Pro / SSL / DaVinci Fairlight aesthetic):
//   - StudioRotaryKnob:     Machined brushed-metal rotary encoder with graduated tick ring, luminous arc,
//                           radial indicator needle, vertical pointer/touch drag, Shift micro-trim,
//                           scroll wheel stepping, and double-click reset.
//   - StudioVerticalFader:  Precision broadcast vertical channel fader with recessed channel slot,
//                           calibrated dB tick scale, sculpted 3D metallic fader cap with center notch,
//                           logarithmic broadcast taper, touch/pointer drag, and double-click unity reset.
//   - StudioStereoMeter:    High-DPI 60 fps canvas dual-channel (L/R) ballistic segmented LED peak meter
//                           with calibrated 0..-60 dB scale ticks, emerald -> amber -> crimson LEDs,
//                           1.4s floating peak-hold ticks, and clickable red CLIP lamps.
//   - StudioGrBar:          Segmented amber LED Gain-Reduction meter for Compressor & Limiter.
//   - StudioConsoleButton:  Backlit recessed console hardware switch (M / S / FX / Read / Bypass).

import React, { useEffect, useId, useRef, useState } from "react";
import { linearToDb } from "../../utils/audioFx";
import { peekMixerAnalyser, readLevel, readMaster } from "../../utils/mixerGraph";

export type StudioTone = "emerald" | "amber" | "sky" | "violet" | "teal" | "rose";

const TONE_HEX: Record<StudioTone, { stroke: string; glow: string; text: string }> = {
  emerald: { stroke: "#34d399", glow: "rgba(52,211,153,0.45)", text: "text-emerald-300" },
  teal: { stroke: "#2dd4bf", glow: "rgba(45,212,191,0.45)", text: "text-teal-300" },
  amber: { stroke: "#fbbf24", glow: "rgba(251,191,36,0.45)", text: "text-amber-300" },
  sky: { stroke: "#38bdf8", glow: "rgba(56,189,248,0.45)", text: "text-sky-300" },
  violet: { stroke: "#c084fc", glow: "rgba(192,132,252,0.45)", text: "text-purple-300" },
  rose: { stroke: "#fb7185", glow: "rgba(251,113,133,0.45)", text: "text-rose-300" },
};

// =============================================================================
// 1. STUDIO ROTARY KNOB (Machined Encoder Dial)
// =============================================================================

export interface StudioRotaryKnobProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  resetTo?: number;
  onChange: (value: number) => void;
  label?: string;
  valueLabel?: string;
  tone?: StudioTone;
  size?: number;
  /** True for log-mapped parameters like frequency where `value` is already normalized or raw. */
  bipolar?: boolean;
  disabled?: boolean;
  title?: string;
}

const KNOB_START_DEG = 135; // 7:30 o'clock (clockwise from 3 o'clock)
const KNOB_SWEEP_DEG = 270; // ends at 4:30 o'clock

function polarPt(cx: number, cy: number, r: number, deg: number): [number, number] {
  const rad = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  if (Math.abs(endDeg - startDeg) < 0.5) return "";
  const lo = Math.min(startDeg, endDeg);
  const hi = Math.max(startDeg, endDeg);
  const [sx, sy] = polarPt(cx, cy, r, lo);
  const [ex, ey] = polarPt(cx, cy, r, hi);
  const large = hi - lo > 180 ? 1 : 0;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}

export const StudioRotaryKnob: React.FC<StudioRotaryKnobProps> = ({
  value,
  min,
  max,
  step = 0.01,
  resetTo,
  onChange,
  label,
  valueLabel,
  tone = "emerald",
  size = 36,
  bipolar,
  disabled = false,
  title,
}) => {
  const uid = useId();
  const span = max - min || 1;
  const norm = Math.max(0, Math.min(1, (value - min) / span));
  const isBipolar = bipolar ?? (min < 0 && max > 0);
  const originNorm = isBipolar ? Math.max(0, Math.min(1, (0 - min) / span)) : 0;

  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dragRef = useRef<{ y: number; from: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const snap = (raw: number) => {
    const snapped = Math.round((raw - min) / step) * step + min;
    return Math.max(min, Math.min(max, Number(snapped.toFixed(6))));
  };

  const svgRef = useRef<SVGSVGElement | null>(null);
  useEffect(() => {
    const el = svgRef.current;
    if (!el || disabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const mult = e.shiftKey ? 1 : Math.max(1, Math.round(span / step / 48));
      const next = snap(valueRef.current + (e.deltaY < 0 ? step : -step) * mult);
      if (next !== valueRef.current) onChangeRef.current(next);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, max, step, disabled]);

  const cx = size / 2;
  const cy = size / 2;
  const ringR = size * 0.43;
  const capR = size * 0.33;
  const curDeg = KNOB_START_DEG + norm * KNOB_SWEEP_DEG;
  const originDeg = KNOB_START_DEG + originNorm * KNOB_SWEEP_DEG;
  const palette = TONE_HEX[tone];

  const [nx1, ny1] = polarPt(cx, cy, capR * 0.28, curDeg);
  const [nx2, ny2] = polarPt(cx, cy, capR * 0.86, curDeg);

  const trackArc = describeArc(cx, cy, ringR, KNOB_START_DEG, KNOB_START_DEG + KNOB_SWEEP_DEG);
  const activeArc = describeArc(cx, cy, ringR, originDeg, curDeg);

  return (
    <div
      className={`inline-flex flex-col items-center select-none ${disabled ? "opacity-40 pointer-events-none" : ""}`}
      title={title ?? (resetTo !== undefined ? "Drag up/down (Shift for fine) · Double-click to reset" : "Drag up/down (Shift for fine)")}
    >
      {label && (
        <span className="text-[8.5px] uppercase tracking-wider text-neutral-400 font-medium leading-none mb-0.5 truncate max-w-[64px]">
          {label}
        </span>
      )}
      <svg
        ref={svgRef}
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className={`cursor-ns-resize touch-none block ${dragging ? "scale-[1.04]" : "hover:scale-[1.03]"} transition-transform`}
        onPointerDown={(e) => {
          if (disabled) return;
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { y: e.clientY, from: valueRef.current };
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          const travel = e.shiftKey ? 900 : 120;
          const next = snap(d.from + ((d.y - e.clientY) / travel) * span);
          if (next !== valueRef.current) onChangeRef.current(next);
        }}
        onPointerUp={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (resetTo !== undefined) onChange(resetTo);
        }}
      >
        <defs>
          <radialGradient id={`cap-${uid}`} cx="36%" cy="30%" r="72%">
            <stop offset="0%" stopColor="#3c3f4a" />
            <stop offset="55%" stopColor="#1e2026" />
            <stop offset="100%" stopColor="#111216" />
          </radialGradient>
        </defs>

        {/* Subtle tick dots around dial perimeter */}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const deg = KNOB_START_DEG + t * KNOB_SWEEP_DEG;
          const [tx1, ty1] = polarPt(cx, cy, ringR + 1.8, deg);
          const [tx2, ty2] = polarPt(cx, cy, ringR + 3.0, deg);
          return (
            <line
              key={t}
              x1={tx1}
              y1={ty1}
              x2={tx2}
              y2={ty2}
              stroke={t === 0.5 && isBipolar ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.2)"}
              strokeWidth={t === 0.5 && isBipolar ? 1.2 : 0.85}
              strokeLinecap="round"
            />
          );
        })}

        {/* Recessed outer ring track */}
        <path
          d={trackArc}
          fill="none"
          stroke="rgba(255,255,255,0.10)"
          strokeWidth={2.2}
          strokeLinecap="round"
        />

        {/* Luminous value arc */}
        {activeArc && (
          <path
            d={activeArc}
            fill="none"
            stroke={palette.stroke}
            strokeWidth={2.2}
            strokeLinecap="round"
            style={{ filter: dragging ? `drop-shadow(0 0 3px ${palette.glow})` : undefined }}
          />
        )}

        {/* Machined brushed-metal cap */}
        <circle
          cx={cx}
          cy={cy}
          r={capR}
          fill={`url(#cap-${uid})`}
          stroke={dragging ? palette.stroke : "rgba(255,255,255,0.18)"}
          strokeWidth={dragging ? 1.2 : 0.85}
        />

        {/* Radial position indicator needle */}
        <line
          x1={nx1}
          y1={ny1}
          x2={nx2}
          y2={ny2}
          stroke={dragging ? "#ffffff" : "rgba(255,255,255,0.92)"}
          strokeWidth={1.6}
          strokeLinecap="round"
        />
      </svg>
      {valueLabel !== undefined && (
        <span className="text-[9px] font-mono tabular-nums text-neutral-300/90 leading-none mt-0.5">
          {valueLabel}
        </span>
      )}
    </div>
  );
};

// =============================================================================
// 2. STUDIO VERTICAL FADER (Broadcast Taper Machined Fader)
// =============================================================================

export const FADER_MIN_DB = -60;

/** Maps linear volume [0..maxLinear] to broadcast fader travel [0..1] (0 = bottom, 1 = top). */
export function faderLinearToNorm(linear: number, maxDb = 0): number {
  if (linear <= 1e-4) return 0;
  const db = Math.max(FADER_MIN_DB, Math.min(maxDb, linearToDb(linear)));
  // Smooth broadcast curve: generous resolution around 0 dB, gentle taper into -60 dB.
  const u = (db - FADER_MIN_DB) / (maxDb - FADER_MIN_DB);
  return Math.pow(Math.max(0, Math.min(1, u)), 1.65);
}

/** Inverse of faderLinearToNorm: maps fader travel [0..1] back to linear volume. */
export function faderNormToLinear(norm: number, maxDb = 0): number {
  const clamped = Math.max(0, Math.min(1, norm));
  if (clamped <= 0.004) return 0;
  const u = Math.pow(clamped, 1 / 1.65);
  const db = FADER_MIN_DB + u * (maxDb - FADER_MIN_DB);
  return Math.pow(10, db / 20);
}

export interface StudioVerticalFaderProps {
  /** Current linear gain (0..1 for standard channel strip, or 0..maxLinear). */
  value: number;
  onChange: (linear: number) => void;
  /** Optional direct dB mode (e.g. Master Trim -12..+12 dB). When set, `value` and `onChange` are in dB. */
  dbRange?: { min: number; max: number; resetTo: number };
  height?: number;
  accent?: StudioTone;
  muted?: boolean;
  title?: string;
}

export const StudioVerticalFader: React.FC<StudioVerticalFaderProps> = ({
  value,
  onChange,
  dbRange,
  height = 172,
  accent = "emerald",
  muted = false,
  title = "Drag fader (Shift for fine) · Double-click for 0.0 dB",
}) => {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const norm = dbRange
    ? Math.max(0, Math.min(1, (value - dbRange.min) / (dbRange.max - dbRange.min || 1)))
    : faderLinearToNorm(value, 0);

  const unityNorm = dbRange
    ? Math.max(0, Math.min(1, (0 - dbRange.min) / (dbRange.max - dbRange.min || 1)))
    : 1;

  const commitFromClientY = (clientY: number, fine: boolean, startState?: { startY: number; startNorm: number }) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const usable = Math.max(24, rect.height - 24);
    let nextNorm: number;
    if (fine && startState) {
      nextNorm = Math.max(0, Math.min(1, startState.startNorm + (startState.startY - clientY) / (usable * 5)));
    } else {
      const rel = 1 - (clientY - (rect.top + 12)) / usable;
      nextNorm = Math.max(0, Math.min(1, rel));
    }

    if (dbRange) {
      const db = dbRange.min + nextNorm * (dbRange.max - dbRange.min);
      const snapped = Math.round(db * 10) / 10;
      onChange(Math.abs(snapped) < 0.15 ? 0 : snapped);
    } else {
      const lin = faderNormToLinear(nextNorm, 0);
      onChange(lin > 0.992 ? 1 : lin < 0.001 ? 0 : Number(lin.toFixed(4)));
    }
  };

  const dragStartRef = useRef<{ startY: number; startNorm: number } | null>(null);
  const palette = TONE_HEX[accent];

  // Calibrated tick marks along the fader slot
  const ticks = dbRange
    ? [12, 6, 0, -6, -12].filter((d) => d >= dbRange.min && d <= dbRange.max).map((d) => ({
        db: d,
        n: (d - dbRange.min) / (dbRange.max - dbRange.min),
        unity: d === 0,
      }))
    : [0, -6, -12, -18, -24, -36, -48].map((d) => ({
        db: d,
        n: faderLinearToNorm(Math.pow(10, d / 20), 0),
        unity: d === 0,
      }));

  const capTopPx = 12 + (1 - norm) * (height - 24);

  return (
    <div
      ref={trackRef}
      style={{ height }}
      title={title}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragStartRef.current = { startY: e.clientY, startNorm: norm };
        setDragging(true);
        commitFromClientY(e.clientY, e.shiftKey);
      }}
      onPointerMove={(e) => {
        if (!dragStartRef.current) return;
        commitFromClientY(e.clientY, e.shiftKey, dragStartRef.current);
      }}
      onPointerUp={() => {
        dragStartRef.current = null;
        setDragging(false);
      }}
      onPointerCancel={() => {
        dragStartRef.current = null;
        setDragging(false);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onChange(dbRange ? dbRange.resetTo : 1);
      }}
      className="relative w-6 shrink-0 select-none touch-none cursor-ns-resize flex justify-center"
    >
      {/* Calibrated horizontal tick notches */}
      {ticks.map((t) => {
        const y = 12 + (1 - t.n) * (height - 24);
        return (
          <div
            key={t.db}
            style={{ top: y }}
            className="absolute inset-x-0.5 flex items-center justify-between pointer-events-none"
          >
            <span className={t.unity ? "w-1.5 h-[1.5px] bg-white/55" : "w-1 h-px bg-white/20"} />
            <span className={t.unity ? "w-1.5 h-[1.5px] bg-white/55" : "w-1 h-px bg-white/20"} />
          </div>
        );
      })}

      {/* Deep recessed fader channel well */}
      <div className="relative my-[10px] w-[5px] rounded-full bg-[#060709] shadow-[inset_0_1px_3px_rgba(0,0,0,0.95)] ring-1 ring-white/[0.08] overflow-hidden">
        {/* Subtle luminous travel fill */}
        <div
          style={{
            height: `${(norm * 100).toFixed(1)}%`,
            background: muted ? "rgba(148,163,184,0.22)" : palette.stroke,
            opacity: muted ? 0.5 : 0.45,
          }}
          className="absolute inset-x-0 bottom-0 transition-[opacity]"
        />
        {/* 0 dB unity hairline inside slot */}
        <div
          style={{ bottom: `${(unityNorm * 100).toFixed(1)}%` }}
          className="absolute inset-x-0 h-px bg-white/40"
        />
      </div>

      {/* Sculpted 3D machined metallic hardware fader cap */}
      <div
        style={{ top: capTopPx - 12 }}
        className={`absolute left-0.5 right-0.5 h-[24px] rounded-[3px] pointer-events-none transition-shadow flex flex-col items-center justify-center gap-[2px] ${
          dragging
            ? "shadow-[0_0_0_1px_rgba(255,255,255,0.65),0_4px_10px_rgba(0,0,0,0.85)]"
            : "shadow-[0_2px_6px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.22)]"
        }`}
      >
        <div
          className="absolute inset-0 rounded-[3px] border border-white/20"
          style={{
            background:
              "linear-gradient(180deg, #4b4f5c 0%, #2a2d36 22%, #191b21 50%, #2a2d36 78%, #3c404b 100%)",
          }}
        />
        {/* Grip ridges + bright center index notch */}
        <span className="relative w-3 h-px bg-black/55" />
        <span
          className="relative w-3.5 h-[2px] rounded-full"
          style={{
            background: muted ? "#94a3b8" : dragging ? palette.stroke : "#e5e7eb",
            boxShadow: dragging && !muted ? `0 0 6px ${palette.glow}` : undefined,
          }}
        />
        <span className="relative w-3 h-px bg-black/55" />
      </div>
    </div>
  );
};

// =============================================================================
// 3. STUDIO STEREO LED PEAK METER (60 fps High-DPI Ballistic Canvas)
// =============================================================================

const METER_DB_TICKS = [0, -3, -6, -9, -12, -15, -18, -21, -24, -30, -36, -42, -48, -54, -60];
const METER_MIN_DB = -60;

function dbToMeterFrac(db: number): number {
  if (!Number.isFinite(db) || db <= METER_MIN_DB) return 0;
  return Math.max(0, Math.min(1, (db - METER_MIN_DB) / -METER_MIN_DB));
}

function linToMeterFrac(lin: number): number {
  if (lin <= 1e-4) return 0;
  return dbToMeterFrac(20 * Math.log10(lin));
}

export interface StudioStereoMeterProps {
  /** Channel meter IDs (from mixerGraph.readLevel). Ignored when `mode="master"`. */
  meterIds?: string[];
  /** "channel" reads `readLevel(id)`; "master" reads `readMaster().truePeakL/R` with analyser fallback. */
  mode?: "channel" | "master";
  /** Height of the meter bar area in CSS px. */
  height?: number;
  /** Width of each L/R LED column in CSS px. */
  barWidth?: number;
  /** Whether to draw the calibrated 0..-60 dB numeric scale alongside the LEDs. */
  showScale?: boolean;
  /** Optional custom reader (e.g. for previewing synthetic/bus levels). */
  readCustom?: () => { l: number; r: number };
}

export const StudioStereoMeter: React.FC<StudioStereoMeterProps> = React.memo(
  ({ meterIds = [], mode = "channel", height = 172, barWidth = 6, showScale = true, readCustom }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const clipResetRef = useRef(false);
    const idsRef = useRef(meterIds);
    idsRef.current = meterIds;
    const customRef = useRef(readCustom);
    customRef.current = readCustom;

    const scaleWidth = showScale ? 21 : 0;
    const barGap = 2;
    const clipH = 5;
    const padTop = clipH + 3;
    const padBot = 3;
    const totalW = barWidth * 2 + barGap + 2 + scaleWidth;

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(totalW * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      let visible = true;
      const io =
        typeof IntersectionObserver !== "undefined"
          ? new IntersectionObserver((entries) => {
              visible = entries[0]?.isIntersecting ?? true;
            })
          : null;
      io?.observe(canvas);

      const barH = height - padTop - padBot;
      const segPitch = 3; // 2px glowing LED + 1px dark gap
      const segH = 2;
      const numSegs = Math.max(8, Math.floor(barH / segPitch));

      let shownL = 0;
      let shownR = 0;
      let holdL = 0;
      let holdR = 0;
      let holdAtL = 0;
      let holdAtR = 0;
      let clippedL = false;
      let clippedR = false;
      let timeBuf: Float32Array | null = null;
      let lastTs = performance.now();
      let drawnIdle = false;
      let raf = 0;
      let idleTimer = 0;
      let disposed = false;

      const scheduleNext = (active: boolean) => {
        if (disposed) return;
        if (active) {
          raf = requestAnimationFrame(draw);
        } else {
          // Idle/paused: zero canvas repaints, lightweight 140ms wake-check so background
          // screen recording or multitasking pays ~0% CPU/GPU overhead.
          idleTimer = window.setTimeout(() => {
            if (!disposed) raf = requestAnimationFrame(draw);
          }, 140);
        }
      };

      const colorForFrac = (f: number): string => {
        // -60..-12 dB = 0..0.80 -> vibrant broadcast emerald green
        // -12..-3 dB  = 0.80..0.95 -> golden amber / yellow
        // -3..0 dB    = 0.95..1.00 -> vivid fiery crimson red
        if (f >= 0.945) return "#ef4444";
        if (f >= 0.89) return "#f97316";
        if (f >= 0.795) return "#facc15";
        if (f >= 0.62) return "#22c55e";
        return "#16a34a";
      };

      const draw = (now: number) => {
        raf = 0;
        if (disposed) return;
        if (!visible || document.hidden) {
          scheduleNext(false);
          return;
        }

        const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
        lastTs = now;

        const forceRepaint = clipResetRef.current || !drawnIdle;
        if (clipResetRef.current) {
          clippedL = false;
          clippedR = false;
          holdL = 0;
          holdR = 0;
          clipResetRef.current = false;
        }

        let rawL = 0;
        let rawR = 0;
        if (customRef.current) {
          const v = customRef.current();
          rawL = v.l;
          rawR = v.r;
        } else if (mode === "master") {
          const m = readMaster();
          if (m.truePeakL > 1e-5 || m.truePeakR > 1e-5) {
            rawL = m.truePeakL;
            rawR = m.truePeakR;
          } else {
            try {
              const an = peekMixerAnalyser();
              if (an) {
                if (!timeBuf || timeBuf.length !== an.fftSize) timeBuf = new Float32Array(an.fftSize);
                an.getFloatTimeDomainData(timeBuf);
                let max = 0;
                for (let i = 0; i < timeBuf.length; i++) {
                  const a = Math.abs(timeBuf[i]);
                  if (a > max) max = a;
                }
                rawL = max;
                rawR = max;
              }
            } catch {
              // AudioContext not initialized yet
            }
          }
        } else {
          for (const id of idsRef.current) {
            const v = readLevel(id);
            if (v.l > rawL) rawL = v.l;
            if (v.r > rawR) rawR = v.r;
          }
        }

        const fL = linToMeterFrac(rawL);
        const fR = linToMeterFrac(rawR);

        if (rawL >= 0.99) clippedL = true;
        if (rawR >= 0.99) clippedR = true;

        // Broadcast meter ballistics: instant attack, ~22 dB/s release (0.37 norm/sec)
        const fall = dt * 0.42;
        shownL = fL >= shownL ? fL : Math.max(0, shownL - fall);
        shownR = fR >= shownR ? fR : Math.max(0, shownR - fall);

        // Peak-hold for 1.35 seconds, then smooth gravity release
        if (fL >= holdL && fL > 0.01) {
          holdL = fL;
          holdAtL = now;
        } else if (now - holdAtL > 1350) {
          holdL = Math.max(shownL, holdL - dt * 0.28);
        }
        if (fR >= holdR && fR > 0.01) {
          holdR = fR;
          holdAtR = now;
        } else if (now - holdAtR > 1350) {
          holdR = Math.max(shownR, holdR - dt * 0.28);
        }

        const isActive = fL > 0.002 || fR > 0.002 || shownL > 0.002 || shownR > 0.002 || holdL > 0.002 || holdR > 0.002;
        if (!isActive && !forceRepaint) {
          scheduleNext(false);
          return;
        }
        drawnIdle = !isActive;

        ctx.clearRect(0, 0, totalW, height);

        // Dark recessed meter bed behind both bars
        const barsX = 1;
        const barsW = barWidth * 2 + barGap;
        ctx.fillStyle = "#060709";
        ctx.fillRect(barsX - 1, 0, barsW + 2, height);

        const drawChannel = (x: number, level: number, hold: number, clipped: boolean) => {
          // Top CLIP LED indicator
          ctx.fillStyle = clipped ? "#ef4444" : "rgba(255,255,255,0.08)";
          ctx.fillRect(x, 1, barWidth, clipH - 1);
          if (clipped) {
            ctx.fillStyle = "rgba(239,68,68,0.45)";
            ctx.fillRect(x - 0.5, 0.5, barWidth + 1, clipH);
          }

          // Segmented LEDs from bottom to top
          const litCount = Math.round(level * numSegs);
          const holdSeg = hold > 0.015 ? Math.min(numSegs - 1, Math.floor(hold * numSegs)) : -1;

          for (let s = 0; s < numSegs; s++) {
            const frac = (s + 0.5) / numSegs;
            const y = padTop + barH - (s + 1) * segPitch;
            if (s < litCount) {
              ctx.fillStyle = colorForFrac(frac);
              ctx.fillRect(x, y, barWidth, segH);
            } else if (s === holdSeg) {
              ctx.fillStyle = frac >= 0.945 ? "#fca5a5" : frac >= 0.795 ? "#fde047" : "#86efac";
              ctx.fillRect(x, y, barWidth, segH);
            } else {
              // Subtle unlit LED matrix cells
              ctx.fillStyle = frac >= 0.945 ? "rgba(239,68,68,0.09)" : frac >= 0.795 ? "rgba(250,204,21,0.07)" : "rgba(34,197,94,0.06)";
              ctx.fillRect(x, y, barWidth, segH);
            }
          }
        };

        drawChannel(barsX, shownL, holdL, clippedL);
        drawChannel(barsX + barWidth + barGap, shownR, holdR, clippedR);

        // Calibrated numeric dB scale ticks (0, -3, -6, -9 ... -60)
        if (showScale) {
          const sx = barsX + barsW + 3;
          ctx.font = "600 7.5px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          const denseStep = height < 155 ? 6 : 3;
          for (const db of METER_DB_TICKS) {
            if (db < 0 && db > -30 && Math.abs(db) % denseStep !== 0) continue;
            const frac = dbToMeterFrac(db);
            const y = padTop + (1 - frac) * barH;
            ctx.fillStyle = db === 0 ? "rgba(248,113,113,0.85)" : db >= -12 ? "rgba(253,224,71,0.65)" : "rgba(255,255,255,0.38)";
            ctx.fillText(db === 0 ? "0" : `${db}`, sx, y);
          }
        }

        scheduleNext(isActive);
      };

      raf = requestAnimationFrame(draw);
      return () => {
        disposed = true;
        io?.disconnect();
        if (raf) cancelAnimationFrame(raf);
        if (idleTimer) window.clearTimeout(idleTimer);
      };
    }, [mode, height, barWidth, showScale, totalW, padTop, padBot]);

    return (
      <canvas
        ref={canvasRef}
        style={{ width: totalW, height }}
        onClick={() => {
          clipResetRef.current = true;
        }}
        title="Stereo L/R peak meter (-60 to 0 dBFS) · Click to clear CLIP & peak hold"
        className="block shrink-0 cursor-pointer rounded-[2px] ring-1 ring-white/[0.06]"
      />
    );
  }
);
StudioStereoMeter.displayName = "StudioStereoMeter";

// =============================================================================
// 4. STUDIO GAIN-REDUCTION LED BAR (Compressor / Limiter GR)
// =============================================================================

export const StudioGrBar: React.FC<{ grDb: number; maxDb?: number; label?: string }> = ({
  grDb,
  maxDb = 18,
  label = "GR",
}) => {
  const segs = 16;
  const active = Math.min(segs, Math.round((Math.max(0, -grDb) / maxDb) * segs));
  return (
    <div className="flex items-center gap-1.5" title={`Gain reduction: ${grDb.toFixed(1)} dB`}>
      <span className="text-[9px] font-mono uppercase text-amber-300/80 shrink-0">{label}</span>
      <div className="flex-1 flex items-center gap-[2px] p-[2px] rounded bg-[#07080b] ring-1 ring-white/[0.08]">
        {Array.from({ length: segs }, (_, i) => {
          // Grows right-to-left like classic hardware GR meters
          const lit = segs - 1 - i < active;
          const hot = i < 4;
          return (
            <span
              key={i}
              className="flex-1 h-[6px] rounded-[1px] transition-colors duration-75"
              style={{
                background: lit
                  ? hot
                    ? "#ef4444"
                    : "#fbbf24"
                  : "rgba(255,255,255,0.06)",
                boxShadow: lit ? (hot ? "0 0 4px rgba(239,68,68,0.6)" : "0 0 4px rgba(251,191,36,0.5)") : undefined,
              }}
            />
          );
        })}
      </div>
      <span className="w-11 text-right font-mono text-[9.5px] tabular-nums text-amber-300 shrink-0">
        {grDb < -0.05 ? `${grDb.toFixed(1)} dB` : "0.0 dB"}
      </span>
    </div>
  );
};

// =============================================================================
// 5. STUDIO CONSOLE BUTTON (Backlit Hardware Switch)
// =============================================================================

export interface StudioConsoleButtonProps {
  active: boolean;
  tone: "mute" | "solo" | "fx" | "neutral";
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
}

const BTN_ACTIVE: Record<StudioConsoleButtonProps["tone"], string> = {
  mute: "bg-red-500/85 text-white border-red-400/80 shadow-[0_0_8px_rgba(239,68,68,0.55),inset_0_1px_0_rgba(255,255,255,0.28)]",
  solo: "bg-amber-400/90 text-neutral-950 border-amber-300 shadow-[0_0_8px_rgba(251,191,36,0.55),inset_0_1px_0_rgba(255,255,255,0.4)]",
  fx: "bg-emerald-500/30 text-emerald-200 border-emerald-400/70 shadow-[0_0_7px_rgba(52,211,153,0.4)]",
  neutral: "bg-sky-500/25 text-sky-200 border-sky-400/60",
};

export const StudioConsoleButton: React.FC<StudioConsoleButtonProps> = ({
  active,
  tone,
  onClick,
  title,
  children,
  className = "",
}) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    className={`h-[19px] min-w-[20px] px-1 rounded-[3px] border text-[9.5px] font-bold tracking-tight flex items-center justify-center transition-all select-none ${
      active
        ? BTN_ACTIVE[tone]
        : "bg-[#1a1c22] hover:bg-[#252831] text-neutral-400 hover:text-neutral-200 border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
    } ${className}`}
  >
    {children}
  </button>
);
