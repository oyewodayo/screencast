// components/video/ReframePreviewLayer.tsx
//
// While Export is set to Fill another shape, shows on the player which part of the frame the export
// keeps: everything outside the window dimmed, the window following its path (reframeTrack.ts -
// the same eased curve export renders) at the player's exact output time, every animation frame.
import React, { useEffect, useRef } from "react";
import { ReframeKnot, reframeWindowAt } from "../../utils/reframeTrack";

export interface ReframePreview {
  mode?: "fill" | "fit" | "fit-blur";
  targetAspect?: number;
  sourceAspect?: number;
  window: { w: number; h: number };
  knots: ReframeKnot[];
  label: string;
}

interface ReframePreviewLayerProps {
  preview: ReframePreview;
  getOutputTime: () => number | null;
  fallbackTime: number;
  isPlaying?: boolean;
}

const ReframePreviewLayer: React.FC<ReframePreviewLayerProps> = ({ preview, getOutputTime, fallbackTime, isPlaying = false }) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const fallbackRef = useRef(fallbackTime);
  fallbackRef.current = fallbackTime;
  const mode = preview.mode ?? "fill";

  useEffect(() => {
    if (mode !== "fill") return;
    let raf = 0;
    const applyOnce = () => {
      const box = boxRef.current;
      if (!box) return;
      const { x, y } = reframeWindowAt(preview.knots, getOutputTime() ?? fallbackRef.current);
      box.style.left = `${(x - preview.window.w / 2) * 100}%`;
      box.style.top = `${(y - preview.window.h / 2) * 100}%`;
    };
    const tick = () => {
      applyOnce();
      if (isPlaying) raf = requestAnimationFrame(tick);
    };
    if (isPlaying) {
      raf = requestAnimationFrame(tick);
    } else {
      applyOnce();
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
    };
  }, [mode, preview, isPlaying, fallbackTime, getOutputTime]);

  if (mode === "fit" || mode === "fit-blur") {
    const srcAspect = preview.sourceAspect ?? 16 / 9;
    const tgtAspect = preview.targetAspect ?? srcAspect;
    // Show the target aspect frame centred over the preview with realistic letterbox / blur-margin bands.
    const boxW = tgtAspect < srcAspect ? (tgtAspect / srcAspect) * 100 : 100;
    const boxH = tgtAspect > srcAspect ? (srcAspect / tgtAspect) * 100 : 100;
    const isBlur = mode === "fit-blur";
    return (
      <div className="absolute inset-0 overflow-hidden pointer-events-none flex items-center justify-center" style={{ zIndex: 80 }}>
        <div
          className="relative ring-1 ring-white/85 flex items-center justify-center"
          style={{
            width: `${boxW}%`,
            height: `${boxH}%`,
            boxShadow: "0 0 0 9999px rgba(0,0,0,0.45)",
          }}
        >
          {/* Letterbox / pillarbox margin preview inside target frame */}
          {tgtAspect < srcAspect ? (
            <>
              <div
                className={`absolute inset-x-0 top-0 border-b border-dashed border-white/30 ${isBlur ? "bg-white/10 backdrop-blur-[3px]" : "bg-black/65"}`}
                style={{ height: `${((1 - tgtAspect / srcAspect) / 2) * 100}%` }}
              />
              <div
                className={`absolute inset-x-0 bottom-0 border-t border-dashed border-white/30 ${isBlur ? "bg-white/10 backdrop-blur-[3px]" : "bg-black/65"}`}
                style={{ height: `${((1 - tgtAspect / srcAspect) / 2) * 100}%` }}
              />
            </>
          ) : tgtAspect > srcAspect ? (
            <>
              <div
                className={`absolute inset-y-0 left-0 border-r border-dashed border-white/30 ${isBlur ? "bg-white/10 backdrop-blur-[3px]" : "bg-black/65"}`}
                style={{ width: `${((1 - srcAspect / tgtAspect) / 2) * 100}%` }}
              />
              <div
                className={`absolute inset-y-0 right-0 border-l border-dashed border-white/30 ${isBlur ? "bg-white/10 backdrop-blur-[3px]" : "bg-black/65"}`}
                style={{ width: `${((1 - srcAspect / tgtAspect) / 2) * 100}%` }}
              />
            </>
          ) : null}
          <span className="absolute left-1/2 top-1.5 -translate-x-1/2 whitespace-nowrap rounded bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white/95 shadow">
            {preview.label}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" style={{ zIndex: 80 }}>
      <div
        ref={boxRef}
        className="absolute ring-1 ring-white/80"
        style={{ width: `${preview.window.w * 100}%`, height: `${preview.window.h * 100}%`, boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)" }}
      >
        <span className="absolute left-1/2 top-1.5 -translate-x-1/2 whitespace-nowrap rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white/90">{preview.label}</span>
      </div>
    </div>
  );
};

export default ReframePreviewLayer;
