// components/docker/TimelineAudioMeter.tsx
//
// Compact zero-rerender stereo output level meter for the video timeline toolbar (click opens
// Mixer). Reads readMaster() true-peak or falls back to mixerAnalyser() time-domain RMS; runs rAF
// only while playing or decaying so paused CPU overhead is 0%.

import React, { useEffect, useRef } from "react";
import { mixerAnalyser, readMaster } from "../../utils/mixerGraph";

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

    const W = 54;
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

    const draw = () => {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fillRect(0, 2, W, 4);
      ctx.fillRect(0, 8, W, 4);

      const drawBar = (y: number, val: number, peak: number) => {
        const px = Math.round(val * W);
        if (px > 0) {
          const g = ctx.createLinearGradient(0, 0, W, 0);
          g.addColorStop(0, "#10b981");
          g.addColorStop(0.72, "#22c55e");
          g.addColorStop(0.86, "#f59e0b");
          g.addColorStop(1, "#ef4444");
          ctx.fillStyle = g;
          ctx.fillRect(0, y, px, 4);
        }
        const peakX = Math.round(peak * W);
        if (peakX > 1) {
          ctx.fillStyle = peak > 0.92 ? "#ef4444" : peak > 0.78 ? "#fbbf24" : "#e5e7eb";
          ctx.fillRect(Math.min(W - 1.5, peakX - 1), y, 1.5, 4);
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
            const an = mixerAnalyser();
            if (!buf || buf.length !== an.fftSize) buf = new Float32Array(an.fftSize);
            an.getFloatTimeDomainData(buf);
            let max = 0;
            for (let i = 0; i < buf.length; i++) {
              const a = Math.abs(buf[i]);
              if (a > max) max = a;
            }
            rawL = toNorm(max);
            rawR = rawL;
          } catch {
            // Mixer not initialized yet
          }
        }
      }
      levelL = rawL > levelL ? rawL : levelL * 0.82;
      levelR = rawR > levelR ? rawR : levelR * 0.82;
      peakL = Math.max(levelL, peakL - 0.008);
      peakR = Math.max(levelR, peakR - 0.008);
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
      title={muted ? "Audio muted — click to open Mixer" : "Live master audio level — click to open Mixer"}
      className="flex items-center px-1.5 h-7 rounded bg-neutral-800/80 hover:bg-neutral-700/80 border border-neutral-700/60 transition-colors shrink-0"
    >
      <canvas ref={canvasRef} style={{ width: 54, height: 14 }} className="block" />
    </button>
  );
});

TimelineAudioMeter.displayName = "TimelineAudioMeter";

export default TimelineAudioMeter;
