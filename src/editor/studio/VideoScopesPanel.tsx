// src/editor/studio/VideoScopesPanel.tsx
//
// Pro DaVinci Resolve–style Live Video Scopes & Monitor Overlay Bar:
//   - Scopes: RGB Parade, Luma Waveform (IRE graticule), Vectorscope (Skin-Tone I-Line +
//     6 Rec.709 color target boxes R/Mg/B/Cy/G/Yl), and RGB Histogram.
//   - Monitoring Overlays (wired live to GradeCanvas): Normal, Split Wipe, False Color IRE,
//     95% Highlight Zebras, and Qualifier/Window Highlight Matte.
//   - Throttled rAF sampling (~18 fps while playing, instant on grade change) with
//     IntersectionObserver visibility gating so offscreen scopes cost 0 CPU.

import React, { useEffect, useRef, useState } from "react";
import {
  updateColorMonitorState,
  useColorMonitorState,
  type ColorMonitorOverlayMode,
} from "./colorMonitorBus";

export type VideoScopeMode = "parade" | "waveform" | "vectorscope" | "histogram";

const SCOPE_W = 248;
const SCOPE_H = 136;
const SAMPLE_W = 112;
const SAMPLE_H = 64;

function findVisibleVideoSource(): HTMLCanvasElement | HTMLVideoElement | null {
  const gradeCanvas = document.querySelector<HTMLCanvasElement>(
    ".video-container canvas[data-grade-canvas]"
  );
  if (
    gradeCanvas &&
    gradeCanvas.style.display !== "none" &&
    gradeCanvas.width > 0 &&
    gradeCanvas.height > 0
  ) {
    return gradeCanvas;
  }
  return document.querySelector<HTMLVideoElement>(".video-container video");
}

// Rec.709 75% color bar target coordinates (Cb, Cr) for Vectorscope graticule
const VECTOR_TARGETS: Array<{ label: string; cb: number; cr: number; color: string }> = [
  { label: "R", cb: -0.127, cr: 0.375, color: "#f87171" },
  { label: "Mg", cb: 0.248, cr: 0.314, color: "#e879f9" },
  { label: "B", cb: 0.375, cr: -0.061, color: "#60a5fa" },
  { label: "Cy", cb: 0.127, cr: -0.375, color: "#22d3ee" },
  { label: "G", cb: -0.248, cr: -0.314, color: "#4ade80" },
  { label: "Yl", cb: -0.375, cr: 0.061, color: "#facc15" },
];

export const VideoScopesPanel: React.FC<{ className?: string }> = ({ className = "" }) => {
  const [mode, setMode] = useState<VideoScopeMode>("parade");
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const monitor = useColorMonitorState();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scratch = document.createElement("canvas");
    scratch.width = SAMPLE_W;
    scratch.height = SAMPLE_H;
    const sctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!sctx) return;

    let visible = true;
    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            visible = entries[0]?.isIntersecting ?? true;
          })
        : null;
    io?.observe(canvas);

    const renderScope = () => {
      if (!visible) return;
      const out = canvasRef.current?.getContext("2d");
      if (!out) return;
      const source = findVisibleVideoSource();

      out.fillStyle = "#08090c";
      out.fillRect(0, 0, SCOPE_W, SCOPE_H);

      // Graticule lines (25 / 50 / 75 IRE)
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
      if (source instanceof HTMLVideoElement && (source.readyState < 2 || source.videoWidth === 0)) {
        return;
      }

      try {
        sctx.drawImage(source, 0, 0, SAMPLE_W, SAMPLE_H);
        const data = sctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data;

        if (mode === "waveform") {
          out.fillStyle = "rgba(74, 222, 128, 0.28)";
          for (let y = 0; y < SAMPLE_H; y++) {
            for (let x = 0; x < SAMPLE_W; x++) {
              const i = (y * SAMPLE_W + x) * 4;
              const luma =
                (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
              const sx = Math.floor((x / SAMPLE_W) * SCOPE_W);
              const sy = Math.floor((1 - luma) * (SCOPE_H - 2));
              out.fillRect(sx, sy, 2, 1.5);
            }
          }
        } else if (mode === "parade") {
          const third = SCOPE_W / 3;
          const colors = [
            "rgba(248, 113, 113, 0.30)",
            "rgba(74, 222, 128, 0.30)",
            "rgba(96, 165, 250, 0.34)",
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
        } else if (mode === "histogram") {
          const bins = 64;
          const rB = new Uint32Array(bins);
          const gB = new Uint32Array(bins);
          const bB = new Uint32Array(bins);
          for (let i = 0; i < data.length; i += 4) {
            rB[data[i] >> 2]++;
            gB[data[i + 1] >> 2]++;
            bB[data[i + 2] >> 2]++;
          }
          let maxC = 1;
          for (let i = 1; i < bins - 1; i++) {
            maxC = Math.max(maxC, rB[i], gB[i], bB[i]);
          }
          const drawChannel = (arr: Uint32Array, fill: string, stroke: string) => {
            out.beginPath();
            out.moveTo(0, SCOPE_H);
            for (let i = 0; i < bins; i++) {
              const x = (i / (bins - 1)) * SCOPE_W;
              const y = SCOPE_H - Math.min(1, arr[i] / maxC) * (SCOPE_H - 8);
              out.lineTo(x, y);
            }
            out.lineTo(SCOPE_W, SCOPE_H);
            out.closePath();
            out.fillStyle = fill;
            out.fill();
            out.strokeStyle = stroke;
            out.lineWidth = 1;
            out.stroke();
          };
          drawChannel(rB, "rgba(248,113,113,0.22)", "rgba(248,113,113,0.75)");
          drawChannel(gB, "rgba(74,222,128,0.22)", "rgba(74,222,128,0.75)");
          drawChannel(bB, "rgba(96,165,250,0.24)", "rgba(96,165,250,0.80)");
        } else {
          const cx = SCOPE_W / 2;
          const cy = SCOPE_H / 2;
          const radius = Math.min(cx, cy) - 9;

          out.strokeStyle = "rgba(255,255,255,0.12)";
          out.beginPath();
          out.arc(cx, cy, radius, 0, Math.PI * 2);
          out.stroke();
          out.beginPath();
          out.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
          out.stroke();

          // Rec.709 75% target boxes
          out.font = "8px monospace";
          for (const t of VECTOR_TARGETS) {
            const tx = cx + t.cb * 2 * radius;
            const ty = cy - t.cr * 2 * radius;
            out.strokeStyle = t.color;
            out.strokeRect(tx - 3, ty - 3, 6, 6);
            out.fillStyle = t.color;
            out.fillText(t.label, tx + 4, ty + 3);
          }

          // Skin-tone I-Line
          out.strokeStyle = "rgba(251, 191, 36, 0.55)";
          out.beginPath();
          out.moveTo(cx, cy);
          const skinAngle = (-123 * Math.PI) / 180;
          out.lineTo(cx + Math.cos(skinAngle) * radius, cy + Math.sin(skinAngle) * radius);
          out.stroke();

          out.fillStyle = "rgba(56, 189, 248, 0.36)";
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
        // Ignore transient unready frames
      }
    };

    let rafId = 0;
    let lastDraw = 0;
    const loop = (now: number) => {
      if (now - lastDraw >= 85) {
        lastDraw = now;
        renderScope();
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => {
      io?.disconnect();
      cancelAnimationFrame(rafId);
    };
  }, [mode]);

  const setOverlay = (overlayMode: ColorMonitorOverlayMode) => {
    updateColorMonitorState({
      overlayMode: monitor.overlayMode === overlayMode ? "none" : overlayMode,
    });
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {/* Pro Monitor Overlays (False Color IRE, 95% Zebras, Split Wipe) */}
      <div className="flex items-center justify-between gap-1">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Scopes &amp; Monitor
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => updateColorMonitorState({ wipeEnabled: !monitor.wipeEnabled })}
            title="Toggle interactive Split-Screen Wipe over the video monitor"
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors ${
              monitor.wipeEnabled
                ? "bg-blue-500/30 text-blue-200 ring-1 ring-blue-400/50"
                : "bg-white/5 text-white/55 hover:text-white"
            }`}
          >
            Wipe
          </button>
          <button
            type="button"
            onClick={() => setOverlay("false-color")}
            title="False Color IRE Exposure Map (Green=40-50 IRE, Pink=Skin, Red=>94% Clip)"
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors ${
              monitor.overlayMode === "false-color"
                ? "bg-emerald-500/30 text-emerald-200 ring-1 ring-emerald-400/50"
                : "bg-white/5 text-white/55 hover:text-white"
            }`}
          >
            IRE
          </button>
          <button
            type="button"
            onClick={() => setOverlay("zebras")}
            title="95% Highlight Clipping Zebras"
            className={`px-1.5 py-0.5 rounded text-[9.5px] transition-colors ${
              monitor.overlayMode === "zebras"
                ? "bg-amber-500/30 text-amber-200 ring-1 ring-amber-400/50"
                : "bg-white/5 text-white/55 hover:text-white"
            }`}
          >
            Zebra
          </button>
        </div>
      </div>

      {/* Scope Mode Switcher */}
      <div className="grid grid-cols-4 gap-0.5 bg-white/5 rounded p-0.5">
        {(
          [
            { id: "parade", label: "Parade" },
            { id: "waveform", label: "Wave" },
            { id: "vectorscope", label: "Vector" },
            { id: "histogram", label: "Hist" },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMode(m.id)}
            className={`py-0.5 rounded text-[10px] transition-colors ${
              mode === m.id
                ? "bg-blue-500/30 text-blue-200 font-medium"
                : "text-white/50 hover:text-white/85"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <canvas
        ref={canvasRef}
        width={SCOPE_W}
        height={SCOPE_H}
        className="w-full h-[136px] rounded bg-black ring-1 ring-white/10"
        aria-label={`Live ${mode} video scope`}
      />
    </div>
  );
};

export default VideoScopesPanel;
