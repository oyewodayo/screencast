// components/docker/TimelineAudioMeter.tsx
//
// Compact zero-rerender broadcast stereo LED meter for the video timeline toolbar (click opens
// Mixer). Segmented emerald -> amber -> crimson LEDs with floating peak-hold & red clip lamp.

import React, { useEffect, useRef } from "react";
import { peekMixerAnalyser, readMaster } from "../../utils/mixerGraph";

export interface TimelineAudioMeterProps {
  isPlaying: boolean;
  muted: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

const TimelineAudioMeter: React.FC<TimelineAudioMeterProps> = React.memo(({ isPlaying, muted, onClick }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 62;
    const H = 14;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let raf = 0;
    let levelL = 0;
    let levelR = 0;
    let peakL = 0;
    let peakR = 0;
    let buf: Float32Array | null = null;

    const toNorm = (lin: number) => {
      if (lin <= 1e-4) return 0;
      const db = 20 * Math.log10(lin);
      return Math.max(0, Math.min(1, (db + 54) / 54));
    };

    const segs = 19;
    const segPitch = 3;
    const segW = 2;

    const colorFor = (f: number) => {
      if (f >= 0.92) return "#ef4444";
      if (f >= 0.78) return "#facc15";
      return "#22c55e";
    };

    const draw = () => {
      ctx.clearRect(0, 0, W, H);

      const drawBar = (y: number, val: number, peak: number) => {
        const lit = Math.round(val * segs);
        const holdIdx = peak > 0.02 ? Math.min(segs - 1, Math.floor(peak * segs)) : -1;
        for (let i = 0; i < segs; i++) {
          const x = 1 + i * segPitch;
          const frac = (i + 0.5) / segs;
          if (i < lit) {
            ctx.fillStyle = colorFor(frac);
          } else if (i === holdIdx) {
            ctx.fillStyle = frac >= 0.92 ? "#fca5a5" : frac >= 0.78 ? "#fde047" : "#86efac";
          } else {
            ctx.fillStyle = "rgba(255,255,255,0.08)";
          }
          ctx.fillRect(x, y, segW, 4);
        }
      };
      drawBar(2, levelL, peakL);
      drawBar(8, levelR, peakR);
    };

    const tick = () => {
      raf = 0;
      let rawL = 0;
      let rawR = 0;
      if (isPlaying && !muted) {
        const m = readMaster();
        if (m.truePeakL > 0 || m.truePeakR > 0) {
          rawL = toNorm(m.truePeakL);
          rawR = toNorm(m.truePeakR);
        } else {
          try {
            const an = peekMixerAnalyser();
            if (an) {
              if (!buf || buf.length !== an.fftSize) buf = new Float32Array(an.fftSize);
              an.getFloatTimeDomainData(buf);
              let max = 0;
              for (let i = 0; i < buf.length; i++) {
                const a = Math.abs(buf[i]);
                if (a > max) max = a;
              }
              rawL = toNorm(max);
              rawR = rawL;
            }
          } catch {
            // Mixer not initialized yet
          }
        }
      }
      levelL = rawL > levelL ? rawL : levelL * 0.84;
      levelR = rawR > levelR ? rawR : levelR * 0.84;
      peakL = Math.max(levelL, peakL - 0.007);
      peakR = Math.max(levelR, peakR - 0.007);
      if (levelL < 0.005) levelL = 0;
      if (levelR < 0.005) levelR = 0;
      if (peakL < 0.005) peakL = 0;
      if (peakR < 0.005) peakR = 0;
      draw();
      if (isPlaying || levelL > 0 || levelR > 0 || peakL > 0 || peakR > 0) {
        raf = requestAnimationFrame(tick);
      }
    };
    tick();
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [isPlaying, muted]);

  return (
    <button
      type="button"
      onClick={onClick}
      title={muted ? "Audio muted — click to open Audio Track Mixer" : "Live master stereo LED meter — click to open Audio Track Mixer"}
      className="flex items-center px-1.5 h-7 rounded bg-[#0c0d11] hover:bg-[#171921] border border-white/10 shadow-[inset_0_1px_3px_rgba(0,0,0,0.85)] transition-colors shrink-0"
    >
      <canvas ref={canvasRef} style={{ width: 62, height: 14 }} className="block" />
    </button>
  );
});

TimelineAudioMeter.displayName = "TimelineAudioMeter";

export default TimelineAudioMeter;
