// src/editor/studio/NativeViewportHost.tsx
//
// Coordinates the physical-pixel bounding rect of the center Program Monitor with
// `briefcast-engine`'s Native Child GPU Viewport Surface (`wgpu::Surface` swapchain):
//
// - **Stage 5A Native GPU 60 fps Mode (default for photo/image timelines):**
//   Creates a real Win32 `WS_CHILD` HWND strictly inside the video stage (leaving the bottom
//   transport bar and top header bar 100% uncovered), binds `wgpu::Surface` directly to it, and
//   lets Rust's dedicated 60 fps Master-Clock thread decode raw photos straight into VRAM and
//   composite Ken Burns + Color Grade + Transitions on the GPU with zero `<video>` tags, zero
//   FFmpeg proxy storms, and 100% bit-exact Preview == Export parity.
// - **Auto-Occlusion Guard:** Automatically hides the OS child HWND whenever any modal, dialog,
//   menu, popover, or hidden tab sits over the Program Monitor, and restores it cleanly once closed.
// - **Stage 3 Fallback GPU Monitor Pass:** For standard video timelines, retains the optional
//   `WGSL·F16` live graded frame overlay with before/after wipe comparison.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { clipOutputDuration, outputOffsetToSource } from "../../utils/clipTiming";
import {
  getPlayheadOutputTime,
  setPlayheadOutputTime,
  setPlayheadSourceTime,
} from "../../utils/playheadStore";
import {
  buildNativeTimelinePlan,
  engineNativePlaybackLoad,
  engineNativeViewportAttach,
  engineNativeViewportDetach,
  engineNativeViewportSetRect,
  engineViewportDetach,
  engineViewportSetRect,
  isNativePhotoTimeline,
  isNativeTimelineEligible,
  type EngineGpuPreviewWithScopesResponse,
  type EngineNativePlayheadEvent,
} from "../engineClient";
import {
  applyNativePlaybackStatus,
  applyNativePlayheadEvent,
  setNativeSurfaceOccluded,
  setNativeViewportState,
  useNativePlaybackSnapshot,
} from "../nativePlaybackBus";
import { buildNativeTextAndCaptionOverlays } from "../nativeTextRasterizer";
import { useOptionalEditor } from "../EditorContext";
import { useColorMonitorState } from "./colorMonitorBus";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function hasOccludingUiOpen(): boolean {
  if (typeof document === "undefined") return false;
  if (document.hidden) return true;
  // Any modal dialog, context menu, dropdown, or full-screen overlay in Briefcast.
  const selectors = [
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[role="menu"]',
    '[data-modal-overlay="true"]',
    '.fixed.inset-0',
  ];
  for (const sel of selectors) {
    const nodes = document.querySelectorAll(sel);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i] as HTMLElement;
      if (el.hasAttribute("data-native-viewport-ignore")) continue;
      const style = window.getComputedStyle(el);
      if (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        parseFloat(style.opacity || "1") > 0.05 &&
        el.getBoundingClientRect().width > 20
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface NativeViewportHostProps {
  children: React.ReactNode;
  className?: string;
}

const NATIVE_HEADER_PX = 24;

export const NativeViewportHost: React.FC<NativeViewportHostProps> = ({
  children,
  className = "",
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editor = useOptionalEditor();
  const monitor = useColorMonitorState();
  const nativeSnap = useNativePlaybackSnapshot();
  const gpuInfo = editor?.engineSession.gpuInfo ?? null;
  const gpuBackend = gpuInfo?.backend ?? "initializing";
  const [gpuPassEnabled, setGpuPassEnabled] = useState(false);
  const [gpuFrame, setGpuFrame] = useState<EngineGpuPreviewWithScopesResponse | null>(null);
  const [stageOverlayBottomPx, setStageOverlayBottomPx] = useState<number>(0);
  // null = auto (ON for pure photo timelines, opt-in toggle for video/mixed timelines).
  const [nativeSurfaceOverride, setNativeSurfaceOverride] = useState<boolean | null>(null);
  const [nativeAttachError, setNativeAttachError] = useState<string | null>(null);

  const clips = editor?.editStore.clips ?? [];
  const pipOverlays = editor?.editStore.pipOverlays ?? [];
  const imageOverlays = editor?.editStore.imageOverlays ?? [];
  const textOverlays = editor?.editStore.textOverlays ?? [];
  const adjustmentLayers = editor?.editStore.adjustmentLayers ?? [];
  const captions = editor?.editStore.captions ?? null;
  const hasClips = clips.length > 0;
  const nativePhotoAuto = useMemo(
    () => isTauriRuntime() && isNativePhotoTimeline(clips),
    [clips]
  );
  const nativeTimelineEligible = useMemo(
    () => isTauriRuntime() && isNativeTimelineEligible(clips),
    [clips]
  );
  const wantNativeSurface =
    nativeTimelineEligible && (nativeSurfaceOverride ?? nativePhotoAuto);

  // Keep refs so high-frequency `engine-playhead` events and plan loads stay fresh without churn.
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const pipOverlaysRef = useRef(pipOverlays);
  pipOverlaysRef.current = pipOverlays;
  const imageOverlaysRef = useRef(imageOverlays);
  imageOverlaysRef.current = imageOverlays;
  const textOverlaysRef = useRef(textOverlays);
  textOverlaysRef.current = textOverlays;
  const adjustmentLayersRef = useRef(adjustmentLayers);
  adjustmentLayersRef.current = adjustmentLayers;
  const captionsRef = useRef(captions);
  captionsRef.current = captions;

  const activeClip = useMemo(() => {
    if (clips.length === 0) return null;
    if (editor?.selection?.kind === "clip") {
      const primaryId = editor.selection.primaryId;
      return clips.find((c) => c.id === primaryId) ?? clips[0];
    }
    return clips[0];
  }, [clips, editor?.selection]);

  const gradeKey = useMemo(
    () => JSON.stringify(activeClip?.grade?.proGraph ?? null),
    [activeClip?.grade?.proGraph]
  );

  // Measure the pure picture rectangle (excluding top 24px status strip, bottom VideoPlayer
  // transport bar, AND the bottom timeline dock `--docker-height`) so neither the OS child HWND
  // nor the `WGSL·F16` overlay EVER covers playback buttons, the red scrub bar, or the timeline.
  const measureStageRect = () => {
    const node = hostRef.current;
    if (!node) return null;
    const r = node.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return null;

    const controlsEl = node.querySelector(".video-controls-container") as HTMLElement | null;
    const videoContainerEl = node.querySelector(".video-container") as HTMLElement | null;
    const controlsRect = controlsEl?.getBoundingClientRect();
    const videoContainerRect = videoContainerEl?.getBoundingClientRect();

    let dockerLimit = window.innerHeight;
    if (typeof window !== "undefined") {
      const rawDockerH = window
        .getComputedStyle(document.documentElement)
        .getPropertyValue("--docker-height")
        .trim();
      const parsedDockerH = parseFloat(rawDockerH);
      if (Number.isFinite(parsedDockerH) && parsedDockerH > 0) {
        dockerLimit = Math.min(dockerLimit, window.innerHeight - parsedDockerH);
      }
    }

    let measuredBottom = Math.min(r.bottom, dockerLimit);
    if (controlsRect && controlsRect.height > 1 && controlsRect.top > r.top) {
      measuredBottom = Math.min(measuredBottom, controlsRect.top);
    } else if (videoContainerRect && videoContainerRect.height > 1) {
      measuredBottom = Math.min(measuredBottom, videoContainerRect.bottom);
    }

    const topInset = wantNativeSurface ? NATIVE_HEADER_PX : 0;
    const stageTop = r.top + topInset;
    const stageBottom = Math.max(stageTop + 2, measuredBottom);
    const stageH = Math.max(2, stageBottom - stageTop);
    const bottomInset = Math.max(0, Math.round(r.bottom - stageBottom));
    setStageOverlayBottomPx((prev) => (prev === bottomInset ? prev : bottomInset));

    return {
      x: r.left,
      y: stageTop,
      width: r.width,
      height: stageH,
      scaleFactor: window.devicePixelRatio || 1,
    };
  };

  // Keep stage bottom inset & Rust ViewportCoordinator rect in sync (non-native mode).
  useEffect(() => {
    if (wantNativeSurface) return;
    const el = hostRef.current;
    if (!el) return;

    let rafId = 0;
    const syncRect = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = measureStageRect();
        if (!rect) return;
        if (isTauriRuntime()) {
          void engineViewportSetRect(rect).catch(() => {});
        }
      });
    };

    syncRect();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncRect) : null;
    ro?.observe(el);
    const videoContainerEl = el.querySelector(".video-container");
    if (videoContainerEl && ro) ro.observe(videoContainerEl);
    const controlsEl = el.querySelector(".video-controls-container");
    if (controlsEl && ro) ro.observe(controlsEl);
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(syncRect)
        : null;
    mo?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", syncRect);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", syncRect);
      if (isTauriRuntime()) {
        void engineViewportDetach().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantNativeSurface, gpuPassEnabled]);

  // Stage 5A: Attach & resize the real OS `wgpu::Surface` child HWND for photo timelines.
  useEffect(() => {
    if (!wantNativeSurface) {
      setNativeViewportState(false, false);
      if (isTauriRuntime()) {
        void engineNativeViewportDetach().catch(() => {});
      }
      return;
    }

    const el = hostRef.current;
    if (!el) return;

    let alive = true;
    let attached = false;
    let rafId = 0;

    const syncSurfaceRect = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        if (!alive) return;
        const rect = measureStageRect();
        if (!rect) return;
        if (!attached) {
          void engineNativeViewportAttach(rect)
            .then((st) => {
              if (!alive) return;
              if (st.supported && st.attached) {
                attached = true;
                setNativeAttachError(null);
                setNativeViewportState(true, true, st.backend);
                setNativeSurfaceOccluded("dom-modal", hasOccludingUiOpen());
              } else {
                setNativeViewportState(false, false, st.backend);
              }
            })
            .catch((err) => {
              if (!alive) return;
              setNativeAttachError(err instanceof Error ? err.message : String(err));
              setNativeViewportState(false, false);
            });
        } else {
          void engineNativeViewportSetRect(rect).catch(() => {});
        }
      });
    };

    syncSurfaceRect();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncSurfaceRect) : null;
    ro?.observe(el);
    const videoContainerEl = el.querySelector(".video-container");
    if (videoContainerEl && ro) ro.observe(videoContainerEl);
    const controlsEl = el.querySelector(".video-controls-container");
    if (controlsEl && ro) ro.observe(controlsEl);
    const rootStyleMo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(syncSurfaceRect)
        : null;
    rootStyleMo?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style"],
    });
    window.addEventListener("resize", syncSurfaceRect);

    // Auto-hide the child HWND whenever a modal, menu, popover, or hidden tab opens.
    const checkOcclusion = () => {
      if (!alive) return;
      setNativeSurfaceOccluded("dom-modal", hasOccludingUiOpen());
    };
    const mo =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(checkOcclusion)
        : null;
    mo?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-hidden", "role"],
    });
    document.addEventListener("visibilitychange", checkOcclusion);

    return () => {
      alive = false;
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      rootStyleMo?.disconnect();
      mo?.disconnect();
      window.removeEventListener("resize", syncSurfaceRect);
      document.removeEventListener("visibilitychange", checkOcclusion);
      setNativeViewportState(false, false);
      void engineNativeViewportDetach().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantNativeSurface]);

  // Hide the native HWND when Color Wipe comparison or non-canvas overlays need WebView2 painting.
  useEffect(() => {
    if (!wantNativeSurface) return;
    setNativeSurfaceOccluded("color-wipe", monitor.wipeEnabled);
    return () => setNativeSurfaceOccluded("color-wipe", false);
  }, [wantNativeSurface, monitor.wipeEnabled]);

  // Sync NativeTimelinePlan to Rust's 60 fps Master-Clock playback thread whenever clips/canvas change.
  const canvasW = editor?.editStore.canvas?.width ?? 1080;
  const canvasH = editor?.editStore.canvas?.height ?? 1080;
  const planFingerprint = useMemo(() => {
    if (!wantNativeSurface) return "";
    return JSON.stringify({
      w: canvasW,
      h: canvasH,
      clips: clips.map((c) => ({
        id: c.id,
        p: c.sourcePath,
        s: c.start,
        e: c.end,
        sp: c.speed,
        kb: c.kenBurns,
        cr: c.crop,
        fh: c.flipHorizontal,
        g: c.grade
          ? {
              e: c.grade.exposure,
              c: c.grade.contrast,
              s: c.grade.saturation,
              fo: c.grade.cinema?.filmOptics,
              st: c.grade.cinema?.splitTone,
            }
          : undefined,
        tr: c.transitionIn,
      })),
      pips: pipOverlays.map((p) => ({
        id: p.id,
        p: p.sourcePath,
        s: p.startTime,
        e: p.endTime,
        t: p.trimStart,
        x: p.x,
        y: p.y,
        w: p.width,
        h: p.height,
        o: p.opacity,
        sh: p.shape,
        r: p.cornerRadius,
        bm: p.blendMode,
        tr: p.track,
      })),
      imgs: imageOverlays
        .filter((im) => im.src && !im.asset)
        .map((im) => ({
          id: im.id,
          p: im.src,
          s: im.startTime,
          e: im.endTime,
          x: im.x,
          y: im.y,
          w: im.width,
          h: im.height,
          o: im.opacity,
          rot: im.rotation,
          r: im.cornerRadius,
          fh: im.flipHorizontal,
          bm: im.blendMode,
          l: im.layer,
        })),
      texts: textOverlays.map((t) => ({
        id: t.id,
        tx: t.text,
        s: t.startTime,
        e: t.endTime,
        x: t.x,
        y: t.y,
        w: t.width,
        h: t.height,
        fs: t.fontSize,
        c: t.color,
        bg: t.backgroundColor,
        sc: t.strokeColor,
        sw: t.strokeWidth,
        rot: t.rotation,
        l: t.layer,
      })),
      adjs: adjustmentLayers.map((a) => ({
        id: a.id,
        s: a.startTime,
        e: a.endTime,
        pl: a.placement,
        b: a.brightness,
        c: a.contrast,
        sa: a.saturation,
        hu: a.hue,
        bl: a.blur,
        v: a.vignette,
        o: a.opacity,
        fi: a.fadeIn,
        fo: a.fadeOut,
        rg: a.region,
      })),
      caps: captions?.settings?.enabled ? captions.settings : null,
    });
  }, [
    wantNativeSurface,
    canvasW,
    canvasH,
    clips,
    pipOverlays,
    imageOverlays,
    textOverlays,
    adjustmentLayers,
    captions,
  ]);

  useEffect(() => {
    if (!wantNativeSurface || !planFingerprint) return;
    const textAndCaptionOverlays = buildNativeTextAndCaptionOverlays({
      textOverlays: textOverlaysRef.current,
      captions: captionsRef.current,
      clips: clipsRef.current,
      width: canvasW,
      height: canvasH,
    });
    const plan = buildNativeTimelinePlan(clipsRef.current, {
      width: canvasW,
      height: canvasH,
      fps: 60,
      cover: false,
      pipOverlays: pipOverlaysRef.current,
      imageOverlays: imageOverlaysRef.current,
      extraOverlays: textAndCaptionOverlays,
      adjustmentLayers: adjustmentLayersRef.current,
    });
    const startTime = getPlayheadOutputTime();
    void engineNativePlaybackLoad({ plan, startTime })
      .then((status) => applyNativePlaybackStatus(status))
      .catch(() => {});
  }, [wantNativeSurface, planFingerprint, canvasW, canvasH]);

  // Subscribe to Rust's 30 Hz `"engine-playhead"` Master-Clock sync events.
  useEffect(() => {
    if (!wantNativeSurface || !isTauriRuntime()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;

    void listen<EngineNativePlayheadEvent>("engine-playhead", (ev) => {
      if (!alive) return;
      const p = ev.payload;
      applyNativePlayheadEvent(p);
      setPlayheadOutputTime(p.outputTime);

      // Map outputTime -> active clip's sourceTime so VideoTimelineDocker's playhead needle &
      // CutSoundPlayer track Rust's Master Clock without ever lagging or stalling.
      const list = clipsRef.current;
      if (list.length > 0) {
        let acc = 0;
        let targetSrc = list[0].start;
        for (let i = 0; i < list.length; i++) {
          const d = clipOutputDuration(list[i]);
          if (p.outputTime < acc + d - 1e-5 || i === list.length - 1) {
            targetSrc = outputOffsetToSource(
              list[i],
              Math.max(0, Math.min(p.outputTime - acc, d))
            );
            break;
          }
          acc += d;
        }
        setPlayheadSourceTime(targetSrc);
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [wantNativeSurface]);

  // Stage 3 Live `wgpu` 32-bit float graded frame delivery when GPU Pass is toggled on (video mode).
  useEffect(() => {
    if (wantNativeSurface || !gpuPassEnabled || !gpuInfo?.available || !editor || !hasClips) {
      setGpuFrame(null);
      return;
    }

    let alive = true;
    let inFlight = false;
    let lastKey = "";

    const renderTick = async () => {
      if (!alive || inFlight) return;
      const list = editor.editStore.clips;
      if (list.length === 0) return;

      const outTime = getPlayheadOutputTime();
      let acc = 0;
      let clip = list[0];
      let srcTime = clip.start;
      for (let i = 0; i < list.length; i++) {
        const d = clipOutputDuration(list[i]);
        if (outTime < acc + d - 1e-5 || i === list.length - 1) {
          clip = list[i];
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
    const intervalMs = editor.isPlaying ? 260 : 140;
    const timer = window.setInterval(() => void renderTick(), intervalMs);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [wantNativeSurface, gpuPassEnabled, gpuInfo?.available, editor, editor?.isPlaying, hasClips, gradeKey]);

  const nativeLive = wantNativeSurface && nativeSnap.surfaceAttached;

  return (
    <div
      ref={hostRef}
      data-native-viewport-host
      data-gpu-backend={gpuBackend}
      data-gpu-live-pass={nativeLive ? "native-surface" : gpuPassEnabled ? "active" : "off"}
      className={`flex-1 min-w-0 min-h-0 relative flex flex-col bg-black overflow-hidden ${className}`}
    >
      {/* Non-occluded 24px Native GPU Surface telemetry strip (sits strictly above the HWND) */}
      {wantNativeSurface && (
        <div
          style={{ height: NATIVE_HEADER_PX }}
          className="shrink-0 w-full flex items-center justify-between px-2.5 bg-neutral-950/95 border-b border-white/10 text-[10px] font-mono text-white/75 select-none z-30"
        >
          <div className="flex items-center gap-2">
            <span
              className={`inline-block w-1.5 h-1.5 rounded-full ${
                nativeLive ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            <span className="text-emerald-300 font-semibold">
              {nativeLive
                ? `NATIVE ${(nativeSnap.backend || gpuBackend).toUpperCase()} SURFACE · ${Math.round(
                    nativeSnap.fps
                  )}fps`
                : nativeAttachError
                ? "GPU SURFACE FALLBACK"
                : "ATTACHING GPU SURFACE…"}
            </span>
            {nativeLive && (
              <span className="text-white/45">
                {nativeSnap.gpuTimeMs.toFixed(1)}ms · clip {nativeSnap.activeClipIndex + 1}/
                {clips.length}
                {pipOverlays.length +
                  imageOverlays.filter((i) => i.src && !i.asset).length +
                  textOverlays.length +
                  adjustmentLayers.length >
                0
                  ? ` · +${
                      pipOverlays.length +
                      imageOverlays.filter((i) => i.src && !i.asset).length +
                      textOverlays.length +
                      adjustmentLayers.length
                    }L`
                  : ""}{" "}
                · {nativePhotoAuto ? "PHOTO VRAM" : "HWDEC+CPAL"} · WGSL 1:1
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setNativeSurfaceOverride(false)}
            className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-white/70 hover:text-white transition-colors"
            title="Switch back to browser DOM preview"
          >
            WebView Preview
          </button>
        </div>
      )}

      <div className="flex-1 min-w-0 min-h-0 relative flex items-center justify-center overflow-hidden">
        {children}

        {/* Stage 3 Live wgpu 32-Bit Float GPU Monitor Overlay (strictly bounded above transport bar & timeline dock) */}
        {!wantNativeSurface && gpuPassEnabled && gpuFrame && (
          <div
            className="absolute top-0 left-0 right-0 z-20 pointer-events-none flex items-center justify-center bg-black/95 overflow-hidden"
            style={{
              bottom: stageOverlayBottomPx,
              ...(monitor.wipeEnabled
                ? { clipPath: `inset(0 0 0 ${Math.round(monitor.wipeX * 100)}%)` }
                : {}),
            }}
          >
            <img
              src={gpuFrame.dataUrl}
              alt="wgpu 32-bit float graded frame"
              className="max-w-full max-h-full object-contain select-none"
            />
          </div>
        )}

        {/* Compact GPU Monitor Toggle Pill (when not in Native Surface mode) */}
        {!wantNativeSurface && gpuInfo?.available && hasClips && (
          <div className="absolute top-2 right-2 z-30 flex items-center gap-1.5">
            {nativeTimelineEligible && (
              <button
                type="button"
                onClick={() => setNativeSurfaceOverride(true)}
                title="Switch monitor to Native 60fps wgpu::Surface + HW Video Decoder + cpal Audio Engine (bit-exact WGSL preview == export)"
                className="px-2 py-0.5 rounded-full text-[10px] font-mono backdrop-blur-md transition-colors shadow bg-emerald-500/25 text-emerald-200 hover:bg-emerald-500/40 ring-1 ring-emerald-400/60"
              >
                NATIVE 60fps GPU
              </button>
            )}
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
    </div>
  );
};

export default NativeViewportHost;
