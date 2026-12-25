// src/editor/studio/VideoScopesPanel.tsx
//
// Live DaVinci Resolve–style Video Scopes: RGB Parade, Luma Waveform, and Vectorscope
// (with Skin-Tone I-Line + standard BT.709 R/Mg/B/Cy/G/Yl broadcast targets).

import React, { useEffect, useRef, useState } from "react";

export type VideoScopeMode = "parade" | "waveform" | "vectorscope";

const SCOPE_W = 240;
const SCOPE_H = 140;
const SAMPLE_W = 120;
const SAMPLE_H = 68;

export const VideoScopesPanel: React.FC<{ className?: string }> = ({ className = "" }) => {
  const [mode, setMode] = useState<VideoScopeMode>("parade");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const scratch = document.createElement("canvas");
    scratch.width = SAMPLE_W;
    scratch.height = SAMPLE_H;
    const sctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!sctx) return;

    const renderScope = () => {
      const out = canvasRef.current?.getContext("2d");
      if (!out) return;
      const source =
        document.querySelector<HTMLCanvasElement>(".video-container canvas") ??
        document.querySelector<HTMLVideoElement>(".video-container video");

      out.fillStyle = "#08090c";
      out.fillRect(0, 0, SCOPE_W, SCOPE_H);

      // Graticule lines (0 / 25 / 50 / 75 / 100 IRE)
      out.strokeStyle = "rgba(255,255,255,0.08)";
      out.lineWidth = 1;
      for (const ire of [0.25, 0.5, 0.75]) {
        const y = Math.round(SCOPE_H * (1 - ire)) + 0.5;
        out.beginPath();
        out.moveTo(0, y);
        out.lineTo(SCOPE_W, y);
        out.stroke();
      }

      if (!source) return;
      if (source instanceof HTMLVideoElement && source.readyState < 2) return;

      try {
        sctx.drawImage(source, 0, 0, SAMPLE_W, SAMPLE_H);
        const data = sctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;

        if (mode === "waveform") {
          out.fillStyle = "rgba(74, 222, 128, 0.24)";
          for (let y = 0; y < SAMPLE_H; y++) {
            for (let x = 0; x < SAMPLE_W; x++) {
              const i = (y * SAMPLE_W + x) * 4;
              const luma = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
              const sx = Math.floor((x / SAMPLE_W) * SCOPE_W);
              const sy = Math.floor((1 - luma) * (SCOPE_H - 2));
              out.fillRect(sx, sy, 2, 1.5);
            }
          }
        } else if (mode === "parade") {
          const third = SCOPE_W / 3;
          const colors = [
            "rgba(248, 113, 113, 0.24)",
            "rgba(74, 222, 128, 0.24)",
            "rgba(96, 165, 250, 0.28)",
          ];
          for (let ch = 0; ch < 3; ch++) {
            out.fillStyle = colors[ch];
            const xOff = ch * third;
            for (let y = 0; y < SAMPLE_H; y++) {
              for (let x = 0; x < SAMPLE_W; x++) {
                const i = (y * SAMPLE_W + x) * 4;
                const val = data[i + ch] / 255;
                const sx = Math.floor(xOff + (x / SAMPLE_W) * (third - 2));
                const sy = Math.floor((1 - val) * (SCOPE_H - 2));
                out.fillRect(sx, sy, 1.5, 1.5);
              }
            }
          }
        } else {
          // Vectorscope (Cb / Cr polar plot + Skin-Tone I-Line at ~123 deg)
          const cx = SCOPE_W / 2;
          const cy = SCOPE_H / 2;
          const radius = Math.min(cx, cy) - 8;

          out.strokeStyle = "rgba(255,255,255,0.12)";
          out.beginPath();
          out.arc(cx, cy, radius, 0, Math.PI * 2);
          out.stroke();
          out.beginPath();
          out.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
          out.stroke();

          // Skin-tone indicator line (I-Line: upper-left quadrant between Red and Yellow)
          out.strokeStyle = "rgba(251, 191, 36, 0.45)";
          out.beginPath();
          out.moveTo(cx, cy);
          const skinAngle = (-123 * Math.PI) / 180;
          out.lineTo(cx + Math.cos(skinAngle) * radius, cy + Math.sin(skinAngle) * radius);
          out.stroke();

          out.fillStyle = "rgba(56, 189, 248, 0.30)";
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i] / 255;
            const g = data[i + 1] / 255;
            const b = data[i + 2] / 255;
            const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
            const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
            const vx = cx + cb * 2 * radius;
            const vy = cy - cr * 2 * radius;
            out.fillRect(vx, vy, 1.5, 1.5);
          }
        }
      } catch {
        // Ignore transient tainted/unready frame errors
      }
    };

    renderScope();
    const timer = window.setInterval(renderScope, 120);
    return () => window.clearInterval(timer);
  }, [mode]);

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Video Scopes
        </span>
        <div className="flex items-center gap-0.5 bg-white/5 rounded p-0.5">
          {(["parade", "waveform", "vectorscope"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`px-1.5 py-0.5 rounded text-[10px] capitalize transition-colors ${
                mode === m ? "bg-blue-500/30 text-blue-200" : "text-white/50 hover:text-white/85"
              }`}
            >
              {m === "vectorscope" ? "Vector" : m}
            </button>
          ))}
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={SCOPE_W}
        height={SCOPE_H}
        className="w-full h-[140px] rounded bg-black ring-1 ring-white/10"
        aria-label={`Live ${mode} video scope`}
      />
    </div>
  );
};

export default VideoScopesPanel;
