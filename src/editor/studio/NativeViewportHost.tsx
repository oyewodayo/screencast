// src/editor/studio/NativeViewportHost.tsx
//
// Coordinates the physical-pixel bounding rect of the center Program Monitor with
// `briefcast-engine`'s Native Child GPU Viewport Surface (`ViewportCoordinator`), and offers
// an optional Stage 3 Live `wgpu` 32-Bit Float GPU Monitor Pass that renders frames through
// the exact same WGSL shader graph used by Unified GPU Export.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { clipOutputDuration, outputOffsetToSource } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import {
  engineViewportDetach,
  engineViewportSetRect,
  type EngineGpuPreviewWithScopesResponse,
} from "../engineClient";
import { useOptionalEditor } from "../EditorContext";
import { useColorMonitorState } from "./colorMonitorBus";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface NativeViewportHostProps {
  children: React.ReactNode;
  className?: string;
}

export const NativeViewportHost: React.FC<NativeViewportHostProps> = ({
  children,
  className = "",
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editor = useOptionalEditor();
  const monitor = useColorMonitorState();
  const gpuInfo = editor?.engineSession.gpuInfo ?? null;
  const gpuBackend = gpuInfo?.backend ?? "initializing";
  const [gpuPassEnabled, setGpuPassEnabled] = useState(false);
  const [gpuFrame, setGpuFrame] = useState<EngineGpuPreviewWithScopesResponse | null>(null);

  const hasClips = (editor?.editStore.clips.length ?? 0) > 0;
  const activeClip = useMemo(() => {
    const clips = editor?.editStore.clips ?? [];
    if (clips.length === 0) return null;
    if (editor?.selection?.kind === "clip") {
      const primaryId = editor.selection.primaryId;
      return clips.find((c) => c.id === primaryId) ?? clips[0];
    }
    return clips[0];
  }, [editor?.editStore.clips, editor?.selection]);

  const gradeKey = useMemo(
    () => JSON.stringify(activeClip?.grade?.proGraph ?? null),
    [activeClip?.grade?.proGraph]
  );

  // Sync physical viewport rect to Rust ViewportCoordinator.
  useEffect(() => {
    const el = hostRef.current;
    if (!el || !isTauriRuntime()) return;

    let rafId = 0;
    const syncRect = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const node = hostRef.current;
        if (!node) return;
        const r = node.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        void engineViewportSetRect({
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          scaleFactor: window.devicePixelRatio || 1,
        }).catch(() => {});
      });
    };

    syncRect();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncRect) : null;
    ro?.observe(el);
    window.addEventListener("resize", syncRect);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", syncRect);
      void engineViewportDetach().catch(() => {});
    };
  }, []);

  // Stage 3 Live `wgpu` 32-bit float graded frame delivery when GPU Pass is toggled on.
  useEffect(() => {
    if (!gpuPassEnabled || !gpuInfo?.available || !editor || !hasClips) {
      setGpuFrame(null);
      return;
    }

    let alive = true;
    let inFlight = false;
    let lastKey = "";

    const renderTick = async () => {
      if (!alive || inFlight) return;
      const clips = editor.editStore.clips;
      if (clips.length === 0) return;

      const outTime = getPlayheadOutputTime();
      let acc = 0;
      let clip = clips[0];
      let srcTime = clip.start;
      for (let i = 0; i < clips.length; i++) {
        const d = clipOutputDuration(clips[i]);
        if (outTime <= acc + d + 1e-3 || i === clips.length - 1) {
          clip = clips[i];
          srcTime = outputOffsetToSource(clip, Math.max(0, Math.min(outTime - acc, d)));
          break;
        }
        acc += d;
      }

      const qTime = Math.round(srcTime * 15) / 15;
      const key = `${clip.sourcePath}|${qTime}|${JSON.stringify(clip.grade?.proGraph ?? null)}`;
      if (key === lastKey) return;

      inFlight = true;
      try {
        const res = await editor.engineSession.renderPreviewWithScopesGpu({
          sourcePath: clip.sourcePath,
          timeSeconds: qTime,
          colorGraph: clip.grade?.proGraph,
        });
        if (!alive || !res) return;
        lastKey = key;
        setGpuFrame(res);
      } catch {
        // Ignore transient decode misses while seeking.
      } finally {
        inFlight = false;
      }
    };

    void renderTick();
    const timer = window.setInterval(() => void renderTick(), 160);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [gpuPassEnabled, gpuInfo?.available, editor, hasClips, gradeKey]);

  return (
    <div
      ref={hostRef}
      data-native-viewport-host
      data-gpu-backend={gpuBackend}
      data-gpu-live-pass={gpuPassEnabled ? "active" : "off"}
      className={`flex-1 min-w-0 min-h-0 relative flex items-center justify-center bg-black overflow-hidden ${className}`}
    >
      {children}

      {/* Stage 3 Live wgpu 32-Bit Float GPU Monitor Overlay (matches Export WGSL bit-for-bit) */}
      {gpuPassEnabled && gpuFrame && (
        <div
          className="absolute inset-0 z-20 pointer-events-none flex items-center justify-center bg-black/95"
          style={
            monitor.wipeEnabled
              ? { clipPath: `inset(0 0 0 ${Math.round(monitor.wipeX * 100)}%)` }
              : undefined
          }
        >
          <img
            src={gpuFrame.dataUrl}
            alt="wgpu 32-bit float graded frame"
            className="max-w-full max-h-full object-contain select-none"
          />
        </div>
      )}

      {/* Compact Stage 3 GPU Monitor Toggle Pill */}
      {gpuInfo?.available && hasClips && (
        <div className="absolute top-2 right-2 z-30 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGpuPassEnabled((v) => !v)}
            title="Toggle Live wgpu 32-bit Float GPU Monitor Pass (exact WGSL preview == export parity)"
            className={`px-2 py-0.5 rounded-full text-[10px] font-mono backdrop-blur-md transition-colors shadow ${
              gpuPassEnabled
                ? "bg-emerald-500/30 text-emerald-200 ring-1 ring-emerald-400/60"
                : "bg-black/60 text-white/60 hover:text-white ring-1 ring-white/15"
            }`}
          >
            {gpuPassEnabled && gpuFrame
              ? `WGSL·F16 ${gpuFrame.gpuTimeMs.toFixed(1)}ms${gpuFrame.fromCache ? " · HIT" : ""}${
                  gpuFrame.isProxy ? " · PXY" : ""
                }`
              : `${gpuBackend.toUpperCase()}·LIVE`}
          </button>
        </div>
      )}
    </div>
  );
};

export default NativeViewportHost;
