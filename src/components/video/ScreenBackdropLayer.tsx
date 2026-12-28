// components/video/ScreenBackdropLayer.tsx
//
// The Screen Style's frame over the preview: wallpaper, shadow and the rounded hole the edited
// picture shows through - drawn at the export's own pixel size by drawScreenBackdrop, the very
// picture the export overlays (screenStyle.ts), and scaled to the frame on screen.
import React, { useEffect, useMemo, useRef } from "react";
import { drawScreenBackdrop, loadBackgroundPicture, type ScreenStyle } from "../../utils/screenStyle";
import { affineCssTransform, clipFrameAffine, type ActiveClipEffects } from "../../utils/videoColorFilters";

interface Props {
  style: ScreenStyle;
  // The export's frame size in px.
  frame: { width: number; height: number };
  // Optional live clip zoom state when style.zoomWholeFrame is enabled (Screen Studio style).
  activeClipEffects?: ActiveClipEffects | null;
  progress?: number;
}

const ScreenBackdropLayer: React.FC<Props> = ({ style, frame, activeClipEffects, progress = 0 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(style);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const paint = (picture: HTMLImageElement | null) => {
      if (cancelled) return;
      canvas.width = frame.width;
      canvas.height = frame.height;
      const ctx = canvas.getContext("2d");
      if (ctx) drawScreenBackdrop(ctx, frame.width, frame.height, style, picture);
    };
    if (style.background.kind === "image") void loadBackgroundPicture(style.background.path).then(paint);
    else paint(null);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, frame.width, frame.height]);

  const wholeFrameTransform = useMemo(() => {
    if (!style.zoomWholeFrame || !activeClipEffects) return undefined;
    if (!activeClipEffects.kenBurns && !activeClipEffects.keyframes?.length) return undefined;
    const m = clipFrameAffine(
      {
        kenBurns: activeClipEffects.kenBurns,
        keyframes: activeClipEffects.keyframes,
        speed: activeClipEffects.speed,
        sourceStart: activeClipEffects.sourceStart,
        sourceEnd: activeClipEffects.sourceEnd,
      },
      progress
    );
    const css = affineCssTransform(m);
    return css || undefined;
  }, [style.zoomWholeFrame, activeClipEffects, progress]);

  return (
    <canvas
      ref={canvasRef}
      style={wholeFrameTransform ? { transform: wholeFrameTransform, transformOrigin: "50% 50%" } : undefined}
      className="absolute inset-0 w-full h-full pointer-events-none transition-transform duration-75"
    />
  );
};

export default ScreenBackdropLayer;
