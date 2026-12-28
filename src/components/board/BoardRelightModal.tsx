// components/board/BoardRelightModal.tsx
//
// Pro 60 FPS 3D Studio Relighting modal for Design Studio.
// Features a disciplined neutral dark charcoal studio UI, custom hairline precision sliders,
// built-in HSB/RGB/Swatches pro color picker, razor-clean non-shady vector light orbs,
// split-screen before/after curtain, 1-click studio presets, and optional AI Subject Depth.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoAdd,
  IoChevronDown,
  IoClose,
  IoEyeOffOutline,
  IoEyeOutline,
  IoRefreshOutline,
  IoRemove,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { TbFocus2, TbLayoutColumns } from "react-icons/tb";
import {
  applyRelightCpu,
  createDefaultRelightLight,
  createDefaultRelightSettings,
  estimateGeometryMap,
  GeometryMapResult,
  instantiateRelightPreset,
  RELIGHT_PRESETS,
  RelightLight,
  RelightLightType,
  RelightSettings,
  renderRelitToCanvas,
  STUDIO_GEL_SWATCHES,
  WebGLRelightRenderer,
} from "../../handlers/relightEngine";
import { removeImageBackground } from "../../utils/backgroundRemoval";
import RelightColorPicker from "./RelightColorPicker";

interface BoardRelightModalProps {
  sourceImage: HTMLImageElement;
  /** Optional local filesystem path for optional AI Subject Depth enhancement */
  sourceAssetPath?: string | null;
  onCancel: () => void;
  onApply: (relitCanvas: HTMLCanvasElement, hasAlpha: boolean) => Promise<void> | void;
}

const PREVIEW_MAX_DIM = 1280;

const BoardRelightModal: React.FC<BoardRelightModalProps> = ({
  sourceImage,
  sourceAssetPath,
  onCancel,
  onApply,
}) => {
  const natW = Math.max(1, sourceImage.naturalWidth || sourceImage.width);
  const natH = Math.max(1, sourceImage.naturalHeight || sourceImage.height);
  const previewScale = Math.max(natW, natH) > PREVIEW_MAX_DIM ? PREVIEW_MAX_DIM / Math.max(natW, natH) : 1;
  const previewW = Math.max(1, Math.round(natW * previewScale));
  const previewH = Math.max(1, Math.round(natH * previewScale));

  const [settings, setSettings] = useState<RelightSettings>(() => createDefaultRelightSettings());
  const [selectedLightId, setSelectedLightId] = useState<string>(() => settings.lights[0]?.id ?? "");
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [splitMode, setSplitMode] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [showOrbs, setShowOrbs] = useState(true);
  const [viewZoom, setViewZoom] = useState<number>(1);
  const [fitZoom, setFitZoom] = useState<number>(1);
  const [isApplying, setIsApplying] = useState(false);
  const [isEnhancingDepth, setIsEnhancingDepth] = useState(false);
  const [hasAiDepth, setHasAiDepth] = useState(false);
  const [depthError, setDepthError] = useState<string | null>(null);

  const stageWrapRef = useRef<HTMLDivElement>(null);
  const photoBoxRef = useRef<HTMLDivElement>(null);
  const colorControlRef = useRef<HTMLDivElement>(null);
  const glCanvasRef = useRef<HTMLCanvasElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<WebGLRelightRenderer | null>(null);
  const geoRef = useRef<GeometryMapResult | null>(null);
  const sourceHasAlphaRef = useRef<boolean>(false);
  const previewRgbaRef = useRef<Uint8ClampedArray | null>(null);
  const rafRef = useRef<number | null>(null);
  const settingsRef = useRef<RelightSettings>(settings);

  const cpuFallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cpuBaseRgbaRef = useRef<{ rgba: Uint8ClampedArray; w: number; h: number } | null>(null);
  const dragOrbRef = useRef<{ kind: "light" | "target" | "split"; lightId?: string } | null>(null);

  // Compute initial fit zoom for the stage viewport
  useEffect(() => {
    const el = stageWrapRef.current;
    if (!el) return;
    const recompute = () => {
      const availW = Math.max(240, el.clientWidth - 64);
      const availH = Math.max(200, el.clientHeight - 64);
      const fit = Math.min(1, availW / previewW, availH / previewH);
      setFitZoom(fit);
      setViewZoom((prev) => (prev === 1 ? fit : prev));
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewW, previewH]);

  const renderFrame = useCallback((nextSettings: RelightSettings) => {
    if (rendererRef.current) {
      rendererRef.current.render(nextSettings);
      return;
    }
    const glCanvas = glCanvasRef.current;
    const base = cpuBaseRgbaRef.current;
    const geo = geoRef.current;
    if (!glCanvas || !base || !geo) return;
    if (!cpuFallbackCanvasRef.current) {
      cpuFallbackCanvasRef.current = document.createElement("canvas");
      cpuFallbackCanvasRef.current.width = base.w;
      cpuFallbackCanvasRef.current.height = base.h;
    }
    const scratch = cpuFallbackCanvasRef.current;
    const sCtx = scratch.getContext("2d");
    const dstCtx = glCanvas.getContext("2d");
    if (!sCtx || !dstCtx) return;
    const copy = new Uint8ClampedArray(base.rgba);
    applyRelightCpu(copy, base.w, base.h, geo, nextSettings);
    sCtx.putImageData(new ImageData(copy, base.w, base.h), 0, 0);
    dstCtx.clearRect(0, 0, glCanvas.width, glCanvas.height);
    dstCtx.drawImage(scratch, 0, 0, glCanvas.width, glCanvas.height);
  }, []);

  // Initialize WebGL2 renderer + instant 3D depth/normal map once on mount
  useEffect(() => {
    const glCanvas = glCanvasRef.current;
    const origCanvas = origCanvasRef.current;
    if (!glCanvas || !origCanvas) return;

    glCanvas.width = previewW;
    glCanvas.height = previewH;
    origCanvas.width = previewW;
    origCanvas.height = previewH;

    const origCtx = origCanvas.getContext("2d", { willReadFrequently: true });
    if (!origCtx) return;
    origCtx.clearRect(0, 0, previewW, previewH);
    origCtx.drawImage(sourceImage, 0, 0, previewW, previewH);
    const imgData = origCtx.getImageData(0, 0, previewW, previewH);
    previewRgbaRef.current = imgData.data;

    let hasAlpha = false;
    const alphaBuf = new Uint8ClampedArray(previewW * previewH);
    const data = imgData.data;
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const a = data[i + 3];
      alphaBuf[p] = a;
      if (a < 250) hasAlpha = true;
    }
    sourceHasAlphaRef.current = hasAlpha;

    const geo = estimateGeometryMap(data, previewW, previewH, hasAlpha ? alphaBuf : null);
    geoRef.current = geo;
    if (geo.hasSubjectMatte) setHasAiDepth(true);

    try {
      const renderer = new WebGLRelightRenderer(glCanvas);
      renderer.uploadPhoto(origCanvas, previewW, previewH);
      renderer.uploadGeometry(geo);
      renderer.render(settingsRef.current);
      rendererRef.current = renderer;
    } catch (err) {
      console.error("WebGL2 Relight init failed, switching to fast CPU preview:", err);
      const fbScale = Math.min(1, 360 / Math.max(previewW, previewH));
      const fw = Math.max(8, Math.round(previewW * fbScale));
      const fh = Math.max(8, Math.round(previewH * fbScale));
      const tmpC = document.createElement("canvas");
      tmpC.width = fw;
      tmpC.height = fh;
      const tCtx = tmpC.getContext("2d", { willReadFrequently: true });
      if (tCtx) {
        tCtx.drawImage(origCanvas, 0, 0, fw, fh);
        cpuBaseRgbaRef.current = { rgba: tCtx.getImageData(0, 0, fw, fh).data, w: fw, h: fh };
        renderFrame(settingsRef.current);
      }
    }

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, [sourceImage, previewW, previewH, renderFrame]);

  // Coalesced 60 FPS GPU redraw + single authoritative state/ref updater (eliminates stale frames)
  const scheduleRender = useCallback(
    (nextSettings: RelightSettings) => {
      settingsRef.current = nextSettings;
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        renderFrame(settingsRef.current);
      });
    },
    [renderFrame]
  );

  const commitSettings = useCallback(
    (updater: (prev: RelightSettings) => RelightSettings) => {
      const next = updater(settingsRef.current);
      settingsRef.current = next;
      scheduleRender(next);
      setSettings(next);
    },
    [scheduleRender]
  );

  // Close the floating color picker popover whenever clicking anywhere outside it
  useEffect(() => {
    if (!colorPickerOpen) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      if (colorControlRef.current && colorControlRef.current.contains(e.target as Node)) return;
      setColorPickerOpen(false);
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [colorPickerOpen]);

  // Global window drag listeners so orb, spot-target, and split drags run at 60 FPS without dropping
  const clientToNorm = useCallback((clientX: number, clientY: number): { nx: number; ny: number } => {
    const box = photoBoxRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return { nx: 0.5, ny: 0.5 };
    return {
      nx: Math.max(-0.25, Math.min(1.25, (clientX - box.left) / box.width)),
      ny: Math.max(-0.25, Math.min(1.25, (clientY - box.top) / box.height)),
    };
  }, []);

  useEffect(() => {
    const onWinMove = (e: PointerEvent) => {
      const drag = dragOrbRef.current;
      if (!drag) return;
      const { nx, ny } = clientToNorm(e.clientX, e.clientY);
      if (drag.kind === "split") {
        setSplitRatio(Math.max(0.02, Math.min(0.98, nx)));
        return;
      }
      if (drag.lightId) {
        const next: RelightSettings = {
          ...settingsRef.current,
          lights: settingsRef.current.lights.map((l) =>
            l.id === drag.lightId
              ? drag.kind === "light"
                ? { ...l, x: nx, y: ny }
                : { ...l, targetX: nx, targetY: ny }
              : l
          ),
        };
        scheduleRender(next);
        setSettings(next);
      }
    };
    const onWinUp = () => {
      dragOrbRef.current = null;
    };
    window.addEventListener("pointermove", onWinMove);
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinUp);
    return () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinUp);
    };
  }, [clientToNorm, scheduleRender]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (colorPickerOpen) setColorPickerOpen(false);
        else onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [colorPickerOpen, onCancel]);

  const selectedLight = settings.lights.find((l) => l.id === selectedLightId) ?? settings.lights[0] ?? null;

  const updateLight = useCallback(
    (id: string, patch: Partial<RelightLight>) => {
      commitSettings((prev) => ({
        ...prev,
        lights: prev.lights.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      }));
    },
    [commitSettings]
  );

  const handleAddLight = useCallback(
    (x = 0.5, y = 0.36) => {
      commitSettings((prev) => {
        if (prev.lights.length >= 8) return prev;
        const next = createDefaultRelightLight(prev.lights.length + 1, x, y);
        setSelectedLightId(next.id);
        return { ...prev, lights: [...prev.lights, next] };
      });
    },
    [commitSettings]
  );

  const handleDeleteLight = useCallback(
    (id: string) => {
      commitSettings((prev) => {
        const remaining = prev.lights.filter((l) => l.id !== id);
        if (selectedLightId === id) {
          setSelectedLightId(remaining[0]?.id ?? "");
        }
        return { ...prev, lights: remaining };
      });
    },
    [commitSettings, selectedLightId]
  );

  const handleApplyPreset = useCallback(
    (presetIdx: number) => {
      const preset = RELIGHT_PRESETS[presetIdx];
      if (!preset) return;
      const next = instantiateRelightPreset(preset);
      commitSettings(() => next);
      setSelectedLightId(next.lights[0]?.id ?? "");
    },
    [commitSettings]
  );

  const handleEnhanceAiDepth = useCallback(async () => {
    if (isEnhancingDepth || !previewRgbaRef.current) return;
    setIsEnhancingDepth(true);
    setDepthError(null);
    try {
      const origCanvas = origCanvasRef.current;
      const sourceInput = sourceAssetPath || (origCanvas ? origCanvas.toDataURL("image/png") : "");
      if (!sourceInput) throw new Error("No photo source available");

      const cutoutDataUrl = await removeImageBackground(sourceInput);
      const cutoutImg = new Image();
      await new Promise<void>((resolve, reject) => {
        cutoutImg.onload = () => resolve();
        cutoutImg.onerror = () => reject(new Error("Failed to decode AI depth matte"));
        cutoutImg.src = cutoutDataUrl;
      });

      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = previewW;
      maskCanvas.height = previewH;
      const mCtx = maskCanvas.getContext("2d", { willReadFrequently: true });
      if (!mCtx) return;
      mCtx.drawImage(cutoutImg, 0, 0, previewW, previewH);
      const mData = mCtx.getImageData(0, 0, previewW, previewH).data;
      const alphaBuf = new Uint8ClampedArray(previewW * previewH);
      for (let i = 0, p = 0; i < mData.length; i += 4, p++) {
        alphaBuf[p] = mData[i + 3];
      }

      const geo = estimateGeometryMap(previewRgbaRef.current, previewW, previewH, alphaBuf);
      geoRef.current = geo;
      setHasAiDepth(geo.hasSubjectMatte);
      rendererRef.current?.uploadGeometry(geo);
      renderFrame(settingsRef.current);
    } catch (err) {
      console.error("AI Subject Depth failed:", err);
      setDepthError(err instanceof Error ? err.message : "AI depth matte unavailable");
    } finally {
      setIsEnhancingDepth(false);
    }
  }, [isEnhancingDepth, sourceAssetPath, previewW, previewH, renderFrame]);

  const handleStageDoubleClick = (e: React.MouseEvent) => {
    if (settings.lights.length >= 8) return;
    const { nx, ny } = clientToNorm(e.clientX, e.clientY);
    if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
      handleAddLight(nx, ny);
    }
  };

  const handleApplyClick = async () => {
    if (isApplying || !geoRef.current) return;
    setIsApplying(true);
    try {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const maxExport = 4096;
      const expScale = Math.max(natW, natH) > maxExport ? maxExport / Math.max(natW, natH) : 1;
      const outW = Math.max(1, Math.round(natW * expScale));
      const outH = Math.max(1, Math.round(natH * expScale));
      const outCanvas = renderRelitToCanvas(sourceImage, outW, outH, geoRef.current, settingsRef.current);
      await onApply(outCanvas, sourceHasAlphaRef.current);
    } finally {
      setIsApplying(false);
    }
  };

  const displayW = Math.max(1, Math.round(previewW * viewZoom));
  const displayH = Math.max(1, Math.round(previewH * viewZoom));
  const matchedGel = selectedLight
    ? STUDIO_GEL_SWATCHES.find((g) => g.color.toLowerCase() === selectedLight.color.toLowerCase())
    : undefined;

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 select-none"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="w-full max-w-[1240px] h-[89vh] max-h-[840px] flex flex-col rounded-xl bg-[#1c1d21] text-neutral-200 border border-white/[0.09] shadow-[0_28px_90px_rgba(0,0,0,0.75)] overflow-hidden">
        {/* Minimal Pro Titlebar */}
        <div className="shrink-0 h-11 px-4 flex items-center justify-between gap-3 border-b border-white/[0.07] bg-[#202126]">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-[13px] font-semibold tracking-tight text-neutral-100">Relight</span>
            <div className="hidden lg:flex items-center gap-1">
              {RELIGHT_PRESETS.map((preset, idx) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.description}
                  onClick={() => handleApplyPreset(idx)}
                  className="px-2 py-1 rounded-md text-[11px] font-medium text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.07] transition-colors whitespace-nowrap"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            title="Close (Esc)"
            className="w-7 h-7 rounded-md flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/[0.08] transition-colors"
          >
            <IoClose size={16} />
          </button>
        </div>

        {/* Main Workspace: Stage + Right Inspector */}
        <div className="flex-1 min-h-0 flex">
          {/* Left/Center Photo Canvas Stage */}
          <div className="flex-1 min-w-0 flex flex-col bg-[#131417] relative">
            {/* Compact Top View Controls Overlay Strip */}
            <div className="shrink-0 px-3 py-2 flex items-center justify-between gap-2 border-b border-white/[0.05] bg-[#16171b]">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Hold or click to view original photo"
                  onClick={() => {
                    setShowOriginal((v) => !v);
                    setSplitMode(false);
                  }}
                  className={`flex items-center justify-center w-7 h-7 rounded-md border transition-colors ${
                    showOriginal
                      ? "bg-neutral-100 text-neutral-900 border-neutral-100"
                      : "bg-[#222329] text-neutral-300 border-white/[0.07] hover:bg-[#2a2b32] hover:text-white"
                  }`}
                >
                  {showOriginal ? <IoEyeOffOutline size={14} /> : <IoEyeOutline size={14} />}
                </button>
                <button
                  type="button"
                  title="Split before / after curtain"
                  onClick={() => {
                    setSplitMode((v) => !v);
                    setShowOriginal(false);
                  }}
                  className={`flex items-center justify-center w-7 h-7 rounded-md border transition-colors ${
                    splitMode
                      ? "bg-neutral-100 text-neutral-900 border-neutral-100"
                      : "bg-[#222329] text-neutral-300 border-white/[0.07] hover:bg-[#2a2b32] hover:text-white"
                  }`}
                >
                  <TbLayoutColumns size={14} />
                </button>
                <button
                  type="button"
                  title="Show / hide light orbs"
                  onClick={() => setShowOrbs((v) => !v)}
                  className={`flex items-center justify-center w-7 h-7 rounded-md border transition-colors ${
                    showOrbs
                      ? "bg-[#2a2b32] text-white border-white/[0.14]"
                      : "bg-[#1c1d22] text-neutral-500 border-white/[0.06] hover:text-neutral-300"
                  }`}
                >
                  <TbFocus2 size={14} />
                </button>
                <span className="ml-2 hidden md:inline-block px-2 py-0.5 rounded bg-white/[0.04] border border-white/[0.06] text-[10.5px] text-neutral-400">
                  Real-time GPU preview · Full details applied on Apply
                </span>
              </div>

              <div className="flex items-center gap-2">
                {depthError && <span className="text-[10.5px] text-amber-400 truncate max-w-[160px]">{depthError}</span>}
                <button
                  type="button"
                  disabled={isEnhancingDepth}
                  onClick={() => void handleEnhanceAiDepth()}
                  title="Use local AI subject cutout for sharper foreground / background 3D depth separation"
                  className={`flex items-center gap-1.5 h-7 px-2.5 rounded-md text-[11px] font-medium border transition-colors disabled:opacity-50 ${
                    hasAiDepth
                      ? "bg-emerald-500/12 text-emerald-300 border-emerald-500/25"
                      : "bg-[#222329] text-neutral-300 border-white/[0.08] hover:bg-[#2c2d35] hover:text-white"
                  }`}
                >
                  {isEnhancingDepth ? (
                    <span className="w-3 h-3 border-[1.5px] border-neutral-400/30 border-t-neutral-200 rounded-full animate-spin" />
                  ) : (
                    <IoSparklesOutline size={12} />
                  )}
                  <span>{isEnhancingDepth ? "Analyzing…" : hasAiDepth ? "AI Depth On" : "AI Subject Depth"}</span>
                </button>
              </div>
            </div>

            {/* Interactive Canvas Viewport */}
            <div
              ref={stageWrapRef}
              onWheel={(e) => {
                if (!e.ctrlKey && !e.metaKey) return;
                e.preventDefault();
                setViewZoom((z) => Math.max(0.2, Math.min(2.5, z * (1 - Math.max(-80, Math.min(80, e.deltaY)) * 0.0025))));
              }}
              className="flex-1 min-h-0 overflow-auto grid place-items-center p-8 touch-none"
            >
              <div
                ref={photoBoxRef}
                onDoubleClick={handleStageDoubleClick}
                className="relative shadow-[0_18px_50px_rgba(0,0,0,0.65)] overflow-visible"
                style={{ width: displayW, height: displayH }}
              >
                <canvas
                  ref={origCanvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  style={{ opacity: showOriginal || splitMode ? 1 : 0 }}
                />

                <canvas
                  ref={glCanvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  style={{
                    opacity: showOriginal ? 0 : 1,
                    clipPath: splitMode ? `inset(0 0 0 ${Math.round(splitRatio * 1000) / 10}%)` : undefined,
                  }}
                />

                {/* Split Before/After Curtain */}
                {splitMode && (
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      dragOrbRef.current = { kind: "split" };
                    }}
                    className="absolute top-0 bottom-0 z-30 cursor-ew-resize"
                    style={{ left: `${splitRatio * 100}%`, width: 22, transform: "translateX(-50%)" }}
                  >
                    <div className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[1.5px] bg-white/90 shadow-[0_0_6px_rgba(0,0,0,0.7)]" />
                    <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white text-neutral-900 shadow-md flex items-center justify-center text-[10px] font-bold">
                      ⇆
                    </div>
                  </div>
                )}

                {showOriginal && (
                  <div className="pointer-events-none absolute top-2.5 left-2.5 z-30 px-2 py-0.5 rounded bg-black/75 text-neutral-100 text-[10.5px] font-medium border border-white/10">
                    Original
                  </div>
                )}

                {/* Spot aim lines SVG */}
                {showOrbs && !showOriginal && (
                  <svg
                    width={displayW}
                    height={displayH}
                    className="absolute inset-0 pointer-events-none"
                    style={{ overflow: "visible", zIndex: 18 }}
                  >
                    {settings.lights
                      .filter((l) => l.enabled && l.type === "spot")
                      .map((l) => (
                        <line
                          key={`beam-${l.id}`}
                          x1={l.x * displayW}
                          y1={l.y * displayH}
                          x2={l.targetX * displayW}
                          y2={l.targetY * displayH}
                          stroke={l.color}
                          strokeOpacity={l.id === selectedLight?.id ? 0.75 : 0.3}
                          strokeWidth={1.25}
                          strokeDasharray="4 4"
                        />
                      ))}
                  </svg>
                )}

                {/* Crisp, Ultra-Clean Vector Light Orbs (no muddy shade or foggy backdrop) */}
                {showOrbs &&
                  !showOriginal &&
                  settings.lights.map((light) => {
                    const isSelected = light.id === selectedLight?.id;
                    const size = isSelected ? 28 : 20;
                    return (
                      <React.Fragment key={light.id}>
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            setSelectedLightId(light.id);
                            dragOrbRef.current = { kind: "light", lightId: light.id };
                          }}
                          title={`${light.name} — drag to move`}
                          className="absolute cursor-grab active:cursor-grabbing flex items-center justify-center"
                          style={{
                            left: light.x * displayW,
                            top: light.y * displayH,
                            width: size + 10,
                            height: size + 10,
                            transform: "translate(-50%, -50%)",
                            zIndex: isSelected ? 26 : 22,
                            opacity: light.enabled ? 1 : 0.32,
                          }}
                        >
                          <svg width={size} height={size} viewBox="0 0 28 28" className="overflow-visible">
                            {/* Hairline outer dark contrast ring so orb stays sharp on bright skies */}
                            <circle
                              cx="14"
                              cy="14"
                              r={isSelected ? 12 : 9.5}
                              fill="none"
                              stroke="rgba(0,0,0,0.45)"
                              strokeWidth={isSelected ? 3.4 : 2.6}
                            />
                            {/* Crisp primary colored outer ring */}
                            <circle
                              cx="14"
                              cy="14"
                              r={isSelected ? 12 : 9.5}
                              fill="none"
                              stroke={light.color}
                              strokeWidth={isSelected ? 2 : 1.5}
                            />
                            {/* Subtle crisp white inner ring on selected orb */}
                            {isSelected && (
                              <circle
                                cx="14"
                                cy="14"
                                r={8.2}
                                fill="none"
                                stroke="rgba(255,255,255,0.85)"
                                strokeWidth={1.1}
                              />
                            )}
                            {/* Clean crisp solid center point */}
                            <circle
                              cx="14"
                              cy="14"
                              r={isSelected ? 4.2 : 3.2}
                              fill={light.color}
                              stroke="rgba(255,255,255,0.9)"
                              strokeWidth={1}
                            />
                          </svg>
                        </div>

                        {/* Crisp Spot aim target reticle */}
                        {light.enabled && light.type === "spot" && isSelected && (
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              dragOrbRef.current = { kind: "target", lightId: light.id };
                            }}
                            title="Drag spotlight aim target"
                            className="absolute w-5 h-5 rounded-full cursor-crosshair flex items-center justify-center"
                            style={{
                              left: light.targetX * displayW,
                              top: light.targetY * displayH,
                              transform: "translate(-50%, -50%)",
                              zIndex: 25,
                              border: `1.5px dashed ${light.color}`,
                              boxShadow: "0 0 0 1px rgba(0,0,0,0.45)",
                            }}
                          >
                            <div className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: light.color }} />
                          </div>
                        )}
                      </React.Fragment>
                    );
                  })}
              </div>
            </div>

            {/* Bottom Zoom Footer */}
            <div className="shrink-0 h-9 px-3.5 flex items-center justify-between border-t border-white/[0.06] bg-[#16171b] text-[11px] text-neutral-400">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setViewZoom((z) => Math.max(0.2, z - 0.15))}
                  className="w-6 h-5 rounded bg-[#222329] hover:bg-[#2c2d35] flex items-center justify-center text-neutral-300"
                >
                  <IoRemove size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewZoom(fitZoom)}
                  className="px-2 h-5 rounded bg-[#222329] hover:bg-[#2c2d35] font-medium text-neutral-300"
                >
                  Fit
                </button>
                <button
                  type="button"
                  onClick={() => setViewZoom(1)}
                  className="px-2 h-5 rounded bg-[#222329] hover:bg-[#2c2d35] font-medium text-neutral-300"
                >
                  1:1
                </button>
                <button
                  type="button"
                  onClick={() => setViewZoom((z) => Math.min(2.5, z + 0.15))}
                  className="w-6 h-5 rounded bg-[#222329] hover:bg-[#2c2d35] flex items-center justify-center text-neutral-300"
                >
                  <IoAdd size={12} />
                </button>
                <span className="ml-1.5 tabular-nums text-neutral-500">{Math.round(viewZoom * 100)}%</span>
              </div>
              <span className="hidden sm:inline text-neutral-500">
                Drag orbs · Double-click photo to add light · Ctrl+Scroll to zoom
              </span>
            </div>
          </div>

          {/* Right Pro Dark Inspector Panel (Disciplined Charcoal Hierarchy) */}
          <aside className="w-[308px] shrink-0 flex flex-col border-l border-white/[0.07] bg-[#1e1f24]">
            <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 flex flex-col gap-3.5">
              {/* Lights List Box */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-neutral-400">Lights</span>
                  <button
                    type="button"
                    disabled={settings.lights.length >= 8}
                    onClick={() => handleAddLight(0.35 + ((settings.lights.length * 0.17) % 0.45), 0.36)}
                    title="Add light"
                    className="w-6 h-6 rounded flex items-center justify-center text-neutral-300 hover:text-white hover:bg-white/[0.08] disabled:opacity-30 transition-colors"
                  >
                    <IoAdd size={15} />
                  </button>
                </div>

                <div className="rounded-lg bg-[#15161a] border border-white/[0.07] p-1 flex flex-col gap-0.5">
                  {settings.lights.map((light) => {
                    const active = light.id === selectedLight?.id;
                    return (
                      <div
                        key={light.id}
                        onClick={() => setSelectedLightId(light.id)}
                        className={`flex items-center gap-2.5 px-2.5 h-8 rounded-md cursor-pointer transition-colors ${
                          active
                            ? "bg-[#31333b] text-white"
                            : "text-neutral-300 hover:bg-white/[0.04]"
                        }`}
                      >
                        <span
                          className="w-3 h-3 rounded-full shrink-0 ring-1 ring-black/40"
                          style={{ backgroundColor: light.color, opacity: light.enabled ? 1 : 0.35 }}
                        />
                        <span className={`flex-1 text-[12px] font-medium truncate ${light.enabled ? "" : "opacity-45 line-through"}`}>
                          {light.name}
                        </span>
                        <span className="text-[10px] text-neutral-500 capitalize">
                          {light.type === "directional" ? "Sun" : light.type}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Selected Light Section */}
              {selectedLight && (
                <div className="flex flex-col gap-3 pt-2 border-t border-white/[0.07]">
                  {/* Header row with inline Eye / Reset / Delete icons */}
                  <div className="flex items-center justify-between">
                    <span className="text-[12.5px] font-semibold text-neutral-100">{selectedLight.name}</span>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        title={selectedLight.enabled ? "Hide light" : "Show light"}
                        onClick={() => updateLight(selectedLight.id, { enabled: !selectedLight.enabled })}
                        className="w-6 h-6 rounded flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/[0.08] transition-colors"
                      >
                        {selectedLight.enabled ? <IoEyeOutline size={14} /> : <IoEyeOffOutline size={14} />}
                      </button>
                      <button
                        type="button"
                        title="Reset light settings"
                        onClick={() =>
                          updateLight(selectedLight.id, {
                            intensity: 58,
                            diffusion: 60,
                            distance: 0.3,
                            specular: 45,
                          })
                        }
                        className="w-6 h-6 rounded flex items-center justify-center text-neutral-400 hover:text-white hover:bg-white/[0.08] transition-colors"
                      >
                        <IoRefreshOutline size={13} />
                      </button>
                      <button
                        type="button"
                        title="Delete light"
                        onClick={() => handleDeleteLight(selectedLight.id)}
                        className="w-6 h-6 rounded flex items-center justify-center text-neutral-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      >
                        <IoTrashOutline size={13} />
                      </button>
                    </div>
                  </div>

                  {/* Type Row */}
                  <div className="grid grid-cols-[54px_1fr] items-center gap-2">
                    <span className="text-[11.5px] text-neutral-400">Type</span>
                    <div className="relative">
                      <select
                        value={selectedLight.type}
                        onChange={(e) => updateLight(selectedLight.id, { type: e.target.value as RelightLightType })}
                        className="w-full h-7 pl-2.5 pr-7 rounded-md bg-[#15161a] border border-white/[0.09] text-[12px] text-neutral-100 appearance-none outline-none focus:border-white/25 cursor-pointer"
                      >
                        <option value="bulb">Bulb</option>
                        <option value="spot">Spot</option>
                        <option value="directional">Sun / Rim</option>
                      </select>
                      <IoChevronDown size={12} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400" />
                    </div>
                  </div>

                  {/* Color Row + Floating Click-Outside Pro Studio Color Picker */}
                  <div ref={colorControlRef} className="relative flex flex-col gap-2">
                    <div className="grid grid-cols-[54px_1fr_auto] items-center gap-2">
                      <span className="text-[11.5px] text-neutral-400">Color</span>
                      <div className="relative">
                        <select
                          value={matchedGel ? matchedGel.color : "__custom__"}
                          onChange={(e) => {
                            if (e.target.value === "__custom__") {
                              setColorPickerOpen(true);
                            } else {
                              updateLight(selectedLight.id, { color: e.target.value });
                            }
                          }}
                          className="w-full h-7 pl-7 pr-6 rounded-md bg-[#15161a] border border-white/[0.09] text-[11.5px] text-neutral-200 appearance-none outline-none focus:border-white/25 cursor-pointer"
                        >
                          <option value="__custom__">Custom color</option>
                          {STUDIO_GEL_SWATCHES.map((g) => (
                            <option key={g.color} value={g.color}>
                              {g.label}
                            </option>
                          ))}
                        </select>
                        <span
                          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-[3px] border border-white/20"
                          style={{ backgroundColor: selectedLight.color }}
                        />
                        <IoChevronDown size={11} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400" />
                      </div>
                      <button
                        type="button"
                        title={colorPickerOpen ? "Close color picker" : "Open pro color picker"}
                        onClick={() => setColorPickerOpen((v) => !v)}
                        className={`w-7 h-7 rounded-md border transition-all ${
                          colorPickerOpen ? "border-white ring-1 ring-white/40" : "border-white/20 hover:border-white/45"
                        }`}
                        style={{ backgroundColor: selectedLight.color }}
                      />
                    </div>

                    {colorPickerOpen && (
                      <div className="absolute left-0 right-0 top-9 z-50">
                        <RelightColorPicker
                          color={selectedLight.color}
                          onChange={(hex) => updateLight(selectedLight.id, { color: hex })}
                          onClose={() => setColorPickerOpen(false)}
                        />
                      </div>
                    )}
                  </div>

                  {/* Slim Hairline Precision Sliders */}
                  <SlimSlider
                    label="Intensity"
                    display={`${Math.round(selectedLight.intensity)} %`}
                    min={0}
                    max={100}
                    value={selectedLight.intensity}
                    onChange={(v) => updateLight(selectedLight.id, { intensity: v })}
                  />

                  <SlimSlider
                    label="Diffusion"
                    display={`${Math.round(selectedLight.diffusion)} %`}
                    min={0}
                    max={100}
                    value={selectedLight.diffusion}
                    onChange={(v) => updateLight(selectedLight.id, { diffusion: v })}
                  />

                  <SlimSlider
                    label="Close"
                    rightLabel="Far"
                    min={0}
                    max={100}
                    value={Math.round(selectedLight.distance * 100)}
                    onChange={(v) => updateLight(selectedLight.id, { distance: v / 100 })}
                  />

                  {selectedLight.type === "spot" && (
                    <SlimSlider
                      label="Cone angle"
                      display={`${Math.round(selectedLight.coneAngle)}°`}
                      min={15}
                      max={85}
                      value={selectedLight.coneAngle}
                      onChange={(v) => updateLight(selectedLight.id, { coneAngle: v })}
                    />
                  )}

                  <SlimSlider
                    label="Specular sheen"
                    display={`${Math.round(selectedLight.specular)} %`}
                    min={0}
                    max={100}
                    value={selectedLight.specular}
                    onChange={(v) => updateLight(selectedLight.id, { specular: v })}
                  />
                </div>
              )}

              {/* Scene Atmosphere Controls (always visible) */}
              <div className="flex flex-col gap-2.5 pt-2.5 border-t border-white/[0.07]">
                <SlimSlider
                  label="Original lighting"
                  display={`${Math.round(settings.originalLighting)} %`}
                  min={0}
                  max={100}
                  value={settings.originalLighting}
                  onChange={(v) => commitSettings((prev) => ({ ...prev, originalLighting: v }))}
                />
                <SlimSlider
                  label="3D Depth relief"
                  display={`${Math.round(settings.depthStrength)} %`}
                  min={0}
                  max={100}
                  value={settings.depthStrength}
                  onChange={(v) => commitSettings((prev) => ({ ...prev, depthStrength: v }))}
                />
                <SlimSlider
                  label="Cast shadows"
                  display={`${Math.round(settings.shadowStrength)} %`}
                  min={0}
                  max={100}
                  value={settings.shadowStrength}
                  onChange={(v) => commitSettings((prev) => ({ ...prev, shadowStrength: v }))}
                />
              </div>
            </div>

            {/* Clean Footer Actions */}
            <div className="shrink-0 px-3.5 py-3 border-t border-white/[0.07] bg-[#1a1b20] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const def = createDefaultRelightSettings();
                  commitSettings(() => def);
                  setSelectedLightId(def.lights[0]?.id ?? "");
                }}
                className="px-2 py-1.5 rounded-md text-[11.5px] font-medium text-neutral-400 hover:text-white hover:bg-white/[0.06] transition-colors"
              >
                Reset
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-3.5 py-1.5 rounded-md text-[12px] font-medium text-neutral-300 bg-[#282930] hover:bg-[#32343d] border border-white/[0.07] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={() => void handleApplyClick()}
                  className="px-4 py-1.5 rounded-md text-[12px] font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 transition-colors flex items-center gap-1.5"
                >
                  {isApplying && <span className="w-3 h-3 border-[1.5px] border-white/30 border-t-white rounded-full animate-spin" />}
                  <span>{isApplying ? "Applying…" : "Apply"}</span>
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>,
    document.body
  );
};

// Ultra-slim custom precision studio slider (2px hairline track + 11px crisp circular thumb)
const SlimSlider: React.FC<{
  label: string;
  rightLabel?: string;
  display?: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
}> = ({ label, rightLabel, display, min, max, value, onChange }) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const pct = Math.max(0, Math.min(100, ((value - min) / Math.max(1e-4, max - min)) * 100));

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const t = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onChange(Math.round(min + t * (max - min)));
    },
    [min, max, onChange]
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      updateFromClientX(e.clientX);
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [updateFromClientX]);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] font-normal text-neutral-300">{label}</span>
        {rightLabel ? (
          <span className="text-[11.5px] font-normal text-neutral-300">{rightLabel}</span>
        ) : display ? (
          <span className="px-1.5 h-5 inline-flex items-center justify-end min-w-[44px] rounded bg-[#141519] border border-white/[0.08] text-[11px] font-mono tabular-nums text-neutral-200">
            {display}
          </span>
        ) : null}
      </div>
      <div
        ref={trackRef}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingRef.current = true;
          updateFromClientX(e.clientX);
        }}
        className="relative h-4 flex items-center cursor-pointer group"
      >
        <div className="w-full h-[2px] rounded-full bg-white/[0.16] overflow-hidden">
          <div className="h-full bg-neutral-300 group-hover:bg-white transition-colors" style={{ width: `${pct}%` }} />
        </div>
        <div
          className="pointer-events-none absolute top-1/2 w-[11px] h-[11px] rounded-full bg-neutral-200 group-hover:bg-white border border-black/50 shadow-[0_1px_3px_rgba(0,0,0,0.65)] transition-transform group-hover:scale-110"
          style={{ left: `${pct}%`, transform: "translate(-50%, -50%)" }}
        />
      </div>
    </div>
  );
};

export default BoardRelightModal;
