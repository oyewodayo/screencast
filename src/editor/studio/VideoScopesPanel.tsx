// src/editor/studio/VideoScopesPanel.tsx
//
// Pro DaVinci Resolve–style Live Video Scopes & Monitor Overlay Bar:
//   - Scopes: RGB Parade, Luma Waveform (IRE graticule), Vectorscope (Skin-Tone I-Line +
//     6 Rec.709 color target boxes R/Mg/B/Cy/G/Yl), and RGB Histogram.
//   - Stage 3 GPU Compute Mode: runs Briefcast's real `wgpu` 4-in-1 WGSL compute shader
//     (`cs_scopes`) on the active clip & live `ColorNodeGraph`, with seamless 2D canvas fallback.
//   - Monitoring Overlays (wired live to GradeCanvas & NativeViewportHost): Normal, Split Wipe,
//     False Color IRE, 95% Highlight Zebras, and Qualifier/Window Highlight Matte.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { clipOutputDuration, outputOffsetToSource } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import { useOptionalEditor } from "../EditorContext";
import type { EngineGpuScopesResult } from "../engineClient";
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

function drawGraticule(out: CanvasRenderingContext2D, mode: VideoScopeMode) {
  out.fillStyle = "#08090c";
  out.fillRect(0, 0, SCOPE_W, SCOPE_H);

  out.strokeStyle = "rgba(255,255,255,0.08)";
  out.lineWidth = 1;
  for (const ire of [0.25, 0.5, 0.75]) {
    const y = Math.round(SCOPE_H * (1 - ire)) + 0.5;
    out.beginPath();
    out.moveTo(0, y);
    out.lineTo(SCOPE_W, y);
    out.stroke();
  }

  if (mode === "vectorscope") {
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

    out.font = "8px monospace";
    for (const t of VECTOR_TARGETS) {
      const tx = cx + t.cb * 2 * radius;
      const ty = cy - t.cr * 2 * radius;
      out.strokeStyle = t.color;
      out.strokeRect(tx - 3, ty - 3, 6, 6);
      out.fillStyle = t.color;
      out.fillText(t.label, tx + 4, ty + 3);
    }

    out.strokeStyle = "rgba(251, 191, 36, 0.55)";
    out.beginPath();
    out.moveTo(cx, cy);
    const skinAngle = (-123 * Math.PI) / 180;
    out.lineTo(cx + Math.cos(skinAngle) * radius, cy + Math.sin(skinAngle) * radius);
    out.stroke();
  }
}

function drawGpuScopeBuffer(
  out: CanvasRenderingContext2D,
  mode: VideoScopeMode,
  gpu: EngineGpuScopesResult
) {
  drawGraticule(out, mode);
  const sz = gpu.scopeSize || 128;
  const pw = gpu.paradeWidth || 64;

  if (mode === "waveform") {
    const cellW = SCOPE_W / sz;
    const cellH = SCOPE_H / sz;
    for (let row = 0; row < sz; row++) {
      const y = (1 - row / (sz - 1)) * (SCOPE_H - 2);
      const rowOff = row * sz;
      for (let col = 0; col < sz; col++) {
        const v = gpu.waveform[rowOff + col] ?? 0;
        if (v < 8) continue;
        const a = Math.min(0.95, (v / 255) * 0.92 + 0.08);
        out.fillStyle = `rgba(74, 222, 128, ${a.toFixed(2)})`;
        out.fillRect(col * cellW, y, Math.max(1.5, cellW + 0.3), Math.max(1.2, cellH + 0.3));
      }
    }
    return;
  }

  if (mode === "parade") {
    const third = SCOPE_W / 3;
    const cellW = (third - 2) / pw;
    const cellH = SCOPE_H / sz;
    const channels: Array<{ bins: number[]; rgb: string }> = [
      { bins: gpu.paradeR, rgb: "248, 113, 113" },
      { bins: gpu.paradeG, rgb: "74, 222, 128" },
      { bins: gpu.paradeB, rgb: "96, 165, 250" },
    ];
    for (let ch = 0; ch < 3; ch++) {
      const xOff = ch * third;
      const { bins, rgb } = channels[ch];
      for (let row = 0; row < sz; row++) {
        const y = (1 - row / (sz - 1)) * (SCOPE_H - 2);
        const rowOff = row * pw;
        for (let col = 0; col < pw; col++) {
          const v = bins[rowOff + col] ?? 0;
          if (v < 8) continue;
          const a = Math.min(0.95, (v / 255) * 0.9 + 0.1);
          out.fillStyle = `rgba(${rgb}, ${a.toFixed(2)})`;
          out.fillRect(
            xOff + col * cellW,
            y,
            Math.max(1.3, cellW + 0.3),
            Math.max(1.2, cellH + 0.3)
          );
        }
      }
    }
    return;
  }

  if (mode === "histogram") {
    const bins = gpu.histBins || 64;
    const drawChannel = (arr: number[], fill: string, stroke: string) => {
      out.beginPath();
      out.moveTo(0, SCOPE_H);
      for (let i = 0; i < bins; i++) {
        const x = (i / Math.max(1, bins - 1)) * SCOPE_W;
        const y = SCOPE_H - ((arr[i] ?? 0) / 255) * (SCOPE_H - 8);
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
    drawChannel(gpu.histR, "rgba(248,113,113,0.22)", "rgba(248,113,113,0.8)");
    drawChannel(gpu.histG, "rgba(74,222,128,0.22)", "rgba(74,222,128,0.8)");
    drawChannel(gpu.histB, "rgba(96,165,250,0.24)", "rgba(96,165,250,0.85)");
    return;
  }

  // Vectorscope
  const cx = SCOPE_W / 2;
  const cy = SCOPE_H / 2;
  const radius = Math.min(cx, cy) - 9;
  for (let vy = 0; vy < sz; vy++) {
    const cr = vy / (sz - 1) - 0.5;
    const rowOff = vy * sz;
    for (let vx = 0; vx < sz; vx++) {
      const v = gpu.vectorscope[rowOff + vx] ?? 0;
      if (v < 8) continue;
      const cb = vx / (sz - 1) - 0.5;
      const px = cx + cb * 2 * radius;
      const py = cy - cr * 2 * radius;
      const a = Math.min(0.95, (v / 255) * 0.9 + 0.12);
      out.fillStyle = `rgba(56, 189, 248, ${a.toFixed(2)})`;
      out.fillRect(px, py, 1.8, 1.8);
    }
  }
}

export const VideoScopesPanel: React.FC<{ className?: string }> = ({ className = "" }) => {
  const editor = useOptionalEditor();
  const gpuAvailable = Boolean(editor?.engineSession.gpuInfo?.available);
  const [mode, setMode] = useState<VideoScopeMode>("parade");
  const [useGpuScopes, setUseGpuScopes] = useState<boolean>(true);
  const [gpuTelemetry, setGpuTelemetry] = useState<{ backend: string; ms: number } | null>(null);
  const lastGpuScopesRef = useRef<EngineGpuScopesResult | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const monitor = useColorMonitorState();

  const gpuModeActive = useGpuScopes && gpuAvailable;

  // Serialize active clip grade graph key so dragging color wheels refreshes GPU scopes cleanly.
  const activeClip = useMemo(() => {
    const clips = editor?.editStore.clips ?? [];
    if (clips.length === 0) return null;
    if (editor?.selection?.kind === "clip") {
      const primaryId = editor.selection.primaryId;
      const sel = clips.find((c) => c.id === primaryId);
      if (sel) return sel;
    }
    return clips[0] ?? null;
  }, [editor?.editStore.clips, editor?.selection]);

  const gradeKey = useMemo(
    () => JSON.stringify(activeClip?.grade?.proGraph ?? null),
    [activeClip?.grade?.proGraph]
  );

  // Stage 3 real-time `wgpu` compute shader scope polling (throttled + cached in Rust FrameCache).
  useEffect(() => {
    if (!gpuModeActive || !editor) return;
    let alive = true;
    let inFlight = false;
    let lastRequestKey = "";

    const sampleGpuScopes = async () => {
      if (!alive || inFlight) return;
      const clips = editor.editStore.clips;
      if (clips.length === 0) return;

      const outTime = getPlayheadOutputTime();
      let acc = 0;
      let targetClip = clips[0];
      let srcTime = targetClip.start;
      for (let i = 0; i < clips.length; i++) {
        const d = clipOutputDuration(clips[i]);
        if (outTime <= acc + d + 1e-3 || i === clips.length - 1) {
          targetClip = clips[i];
          srcTime = outputOffsetToSource(targetClip, Math.max(0, Math.min(outTime - acc, d)));
          break;
        }
        acc += d;
      }

      const quantized = Math.round(srcTime * 15) / 15;
      const graphKey = JSON.stringify(targetClip.grade?.proGraph ?? null);
      const reqKey = `${targetClip.sourcePath}|${quantized}|${graphKey}`;
      if (reqKey === lastRequestKey && lastGpuScopesRef.current) {
        const ctx = canvasRef.current?.getContext("2d");
        if (ctx) drawGpuScopeBuffer(ctx, mode, lastGpuScopesRef.current);
        return;
      }

      inFlight = true;
      try {
        const res = await editor.engineSession.computeScopesGpu(targetClip.sourcePath, quantized, {
          resolution: "quarter",
          colorGraph: targetClip.grade?.proGraph,
        });
        if (!alive || !res) return;
        lastRequestKey = reqKey;
        lastGpuScopesRef.current = res;
        setGpuTelemetry({ backend: res.backend, ms: res.gpuTimeMs });
        const ctx = canvasRef.current?.getContext("2d");
        if (ctx) drawGpuScopeBuffer(ctx, mode, res);
      } catch {
        // Fallback silently on transient frame decode errors.
      } finally {
        inFlight = false;
      }
    };

    void sampleGpuScopes();
    const timer = window.setInterval(() => void sampleGpuScopes(), 220);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [gpuModeActive, editor, mode, gradeKey]);

  // Classic 2D Canvas scope loop (used when toggled to 2D or outside Tauri/wgpu).
  useEffect(() => {
    if (gpuModeActive) return;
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

      drawGraticule(out, mode);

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
  }, [gpuModeActive, mode]);

  const setOverlay = (overlayMode: ColorMonitorOverlayMode) => {
    updateColorMonitorState({
      overlayMode: monitor.overlayMode === overlayMode ? "none" : overlayMode,
    });
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {/* Pro Monitor Overlays + Stage 3 GPU Compute Scopes toggle */}
      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold truncate">
            Scopes
          </span>
          {gpuAvailable && (
            <button
              type="button"
              onClick={() => setUseGpuScopes((v) => !v)}
              title={
                gpuModeActive
                  ? "Using wgpu 32-bit compute shader (cs_scopes). Click to switch to 2D canvas."
                  : "Using 2D canvas sampling. Click to switch to wgpu GPU compute scopes."
              }
              className={`px-1 py-0.5 rounded font-mono text-[8.5px] transition-colors ${
                gpuModeActive
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                  : "bg-white/5 text-white/50 hover:text-white"
              }`}
            >
              {gpuModeActive
                ? gpuTelemetry
                  ? `GPU ${gpuTelemetry.ms.toFixed(1)}ms`
                  : "GPU"
                : "2D"}
            </button>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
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
        data-scope-engine={gpuModeActive ? "wgpu-compute" : "canvas-2d"}
        className="w-full h-[136px] rounded bg-black ring-1 ring-white/10"
        aria-label={`Live ${mode} video scope`}
      />
    </div>
  );
};

export default VideoScopesPanel;
