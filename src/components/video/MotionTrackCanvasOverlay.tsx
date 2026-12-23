// components/video/MotionTrackCanvasOverlay.tsx
//
// Interactive motion-path & mid-track repair overlay drawn over the video stage whenever a
// reusable MotionTrackAsset is being inspected/edited:
//   - Draws the full trajectory SVG color-coded by confidence (emerald = locked, amber = weak,
//     rose dashed = occluded/lost).
//   - Marks initial & manual correction anchor keyframes as diamonds along the path.
//   - Draws the live tracked bounding box (including rotation!) at the current playhead time.
//   - Lets the user drag or resize the box on any drifted/lost frame and click "Repair from here"
//     to insert a correction anchor and re-track cleanly with multi-anchor fusion!

import React, { useEffect, useMemo, useState } from "react";
import { IoCheckmarkCircleOutline, IoCloseOutline, IoRefreshOutline } from "react-icons/io5";
import type { FrameRect } from "../../utils/videoFrameRect";
import type { MotionTrackAsset } from "../../utils/videoEditTypes";
import { sampleTrackAt, smoothTrackSamples, type Box } from "../../utils/motionTracking";

interface Props {
  track: MotionTrackAsset;
  frameRect: FrameRect;
  currentOutputTime: number;
  isPlaying: boolean;
  repairing: { progress: number } | null;
  onRepairAt: (trackId: string, time: number, box: Box) => void;
  onClose: () => void;
}

type DragKind = "move" | "nw" | "ne" | "sw" | "se";
const MIN_BOX = 0.02;

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

const MotionTrackCanvasOverlay: React.FC<Props> = ({
  track,
  frameRect,
  currentOutputTime,
  isPlaying,
  repairing,
  onRepairAt,
  onClose,
}) => {
  const W = frameRect.width;
  const H = frameRect.height;

  const smoothed = useMemo(
    () => smoothTrackSamples(track.samples, track.smoothing),
    [track.samples, track.smoothing]
  );

  const liveSample = useMemo(
    () => sampleTrackAt(smoothed, currentOutputTime),
    [smoothed, currentOutputTime]
  );

  const [draftBox, setDraftBox] = useState<Box | null>(null);
  const [drag, setDrag] = useState<{ kind: DragKind; x: number; y: number; start: Box } | null>(null);

  // Clear pending manual adjustment if playhead scrubs away or track updates.
  useEffect(() => {
    setDraftBox(null);
    setDrag(null);
  }, [Math.round(currentOutputTime * 30), track.updatedAt, track.id]);

  // Build confidence-colored SVG polyline segments (downsampled slightly for super crisp 60fps rendering).
  const segments = useMemo(() => {
    if (smoothed.length < 2 || W <= 0 || H <= 0) return [];
    const stride = smoothed.length > 400 ? Math.ceil(smoothed.length / 400) : 1;
    const out: { x1: number; y1: number; x2: number; y2: number; stroke: string; dashed: boolean }[] = [];
    for (let i = 0; i + stride < smoothed.length; i += stride) {
      const a = smoothed[i];
      const b = smoothed[Math.min(smoothed.length - 1, i + stride)];
      const lost = a.lost || b.lost;
      const c = Math.min(a.c, b.c);
      const stroke = lost ? "#f43f5e" : c >= 0.58 ? track.color || "#10b981" : "#f59e0b";
      out.push({
        x1: a.cx * W,
        y1: a.cy * H,
        x2: b.cx * W,
        y2: b.cy * H,
        stroke,
        dashed: lost,
      });
    }
    return out;
  }, [smoothed, W, H, track.color]);

  if (W <= 0 || H <= 0 || !liveSample) return null;

  const baseBox: Box = {
    x: liveSample.cx - liveSample.w / 2,
    y: liveSample.cy - liveSample.h / 2,
    width: liveSample.w,
    height: liveSample.h,
  };
  const box = draftBox ?? baseBox;
  const px = {
    left: box.x * W,
    top: box.y * H,
    width: box.width * W,
    height: box.height * H,
  };

  const beginDrag = (kind: DragKind) => (e: React.PointerEvent) => {
    if (isPlaying || repairing) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on touch/synthetic pointers.
    }
    setDrag({ kind, x: e.clientX, y: e.clientY, start: box });
  };

  const onDragMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = (e.clientX - drag.x) / W;
    const dy = (e.clientY - drag.y) / H;
    const b = drag.start;
    if (drag.kind === "move") {
      setDraftBox({
        ...b,
        x: Math.max(0, Math.min(1 - b.width, b.x + dx)),
        y: Math.max(0, Math.min(1 - b.height, b.y + dy)),
      });
      return;
    }
    const left = drag.kind === "nw" || drag.kind === "sw";
    const top = drag.kind === "nw" || drag.kind === "ne";
    const x0 = left ? Math.max(0, Math.min(b.x + b.width - MIN_BOX, b.x + dx)) : b.x;
    const x1 = left ? b.x + b.width : Math.min(1, Math.max(b.x + MIN_BOX, b.x + b.width + dx));
    const y0 = top ? Math.max(0, Math.min(b.y + b.height - MIN_BOX, b.y + dy)) : b.y;
    const y1 = top ? b.y + b.height : Math.min(1, Math.max(b.y + MIN_BOX, b.y + b.height + dy));
    setDraftBox({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  };

  const endDrag = () => setDrag(null);

  const cornerHandle = (kind: Exclude<DragKind, "move">, cx: number, cy: number) => (
    <div
      key={kind}
      onPointerDown={beginDrag(kind)}
      onPointerMove={onDragMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="absolute w-8 h-8 flex items-center justify-center touch-none select-none"
      style={{
        left: cx - 16,
        top: cy - 16,
        cursor: kind === "nw" || kind === "se" ? "nwse-resize" : "nesw-resize",
        pointerEvents: "auto",
        touchAction: "none",
      }}
    >
      <div className="w-3 h-3 rounded-full bg-white ring-2 ring-emerald-400 shadow pointer-events-none" />
    </div>
  );

  const inRange = currentOutputTime >= track.outStart - 0.05 && currentOutputTime <= track.outEnd + 0.05;
  const confPct = Math.round(liveSample.c * 100);

  return (
    <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 35 }}>
      {/* SVG motion path + anchor diamonds */}
      <svg className="absolute inset-0 w-full h-full overflow-visible pointer-events-none">
        {segments.map((seg, i) => (
          <line
            key={i}
            x1={seg.x1}
            y1={seg.y1}
            x2={seg.x2}
            y2={seg.y2}
            stroke={seg.stroke}
            strokeWidth={2}
            strokeOpacity={0.85}
            strokeDasharray={seg.dashed ? "4 3" : undefined}
            strokeLinecap="round"
          />
        ))}
        {(track.anchors ?? [{ time: track.anchorTime, box: track.target }]).map((a, idx) => {
          const ax = (a.box.x + a.box.width / 2) * W;
          const ay = (a.box.y + a.box.height / 2) * H;
          return (
            <g key={idx} transform={`translate(${ax}, ${ay})`}>
              <rect
                x={-4}
                y={-4}
                width={8}
                height={8}
                transform="rotate(45)"
                fill="#ffffff"
                stroke={track.color || "#10b981"}
                strokeWidth={2}
              />
            </g>
          );
        })}
      </svg>

      {/* Live tracked bounding box (draggable when paused for instant mid-track repair) */}
      {inRange && (
        <>
          <div
            onPointerDown={beginDrag("move")}
            onPointerMove={onDragMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            title={isPlaying ? undefined : "Drag or resize to correct track at this frame"}
            className={`absolute rounded-sm border-2 touch-none select-none ${
              liveSample.lost
                ? "border-rose-400 border-dashed bg-rose-500/10"
                : draftBox
                  ? "border-amber-300 bg-amber-400/10"
                  : "border-emerald-400 bg-emerald-400/5"
            } ${!isPlaying && !repairing ? "cursor-move" : ""}`}
            style={{
              ...px,
              transform: !draftBox && Math.abs(liveSample.r) > 0.1 ? `rotate(${liveSample.r}deg)` : undefined,
              pointerEvents: isPlaying || repairing ? "none" : "auto",
              touchAction: "none",
            }}
          >
            {/* Track name & live confidence pill */}
            <div
              className={`absolute -top-6 left-0 px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap shadow flex items-center gap-1 pointer-events-none ${
                liveSample.lost
                  ? "bg-rose-950/90 text-rose-200 ring-1 ring-rose-500/50"
                  : draftBox
                    ? "bg-amber-950/90 text-amber-200 ring-1 ring-amber-400/50"
                    : "bg-neutral-950/90 text-emerald-200 ring-1 ring-emerald-400/40"
              }`}
            >
              <span>{track.name}</span>
              <span className="opacity-75">
                {draftBox ? "Adjusted" : liveSample.lost ? "LOST" : `${confPct}%`}
              </span>
            </div>
            {/* Center crosshair */}
            <div className="absolute left-1/2 top-1/2 w-3 h-3 -ml-1.5 -mt-1.5 pointer-events-none">
              <div className="absolute left-1/2 top-0 bottom-0 w-px bg-white/80" />
              <div className="absolute top-1/2 left-0 right-0 h-px bg-white/80" />
            </div>
          </div>

          {!isPlaying && !repairing && (
            <>
              {cornerHandle("nw", px.left, px.top)}
              {cornerHandle("ne", px.left + px.width, px.top)}
              {cornerHandle("sw", px.left, px.top + px.height)}
              {cornerHandle("se", px.left + px.width, px.top + px.height)}
            </>
          )}
        </>
      )}

      {/* Top HUD bar for path preview & mid-track repair */}
      <div
        className="absolute left-1/2 top-3 -translate-x-1/2 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-neutral-950/95 ring-1 ring-white/15 shadow-xl text-[11px] text-neutral-100 whitespace-nowrap"
        style={{ pointerEvents: "auto" }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <span
          className="w-2.5 h-2.5 rounded-full shrink-0"
          style={{ backgroundColor: track.color || "#10b981" }}
        />
        <span className="font-semibold">{track.name}</span>
        <span className="text-neutral-400 text-[10px]">
          {track.engine === "hybrid-vittrack" ? "BriefTrack AI" : "BriefTrack"}
          {" · "}
          {(track.anchors?.length ?? 1)} anchor{(track.anchors?.length ?? 1) === 1 ? "" : "s"}
        </span>

        {repairing ? (
          <span className="flex items-center gap-1.5 text-emerald-300">
            <IoRefreshOutline size={13} className="animate-spin" />
            Repairing {Math.round(repairing.progress * 100)}%
          </span>
        ) : draftBox ? (
          <>
            <span className="text-amber-300 text-[10.5px]">Moved at {fmtTime(currentOutputTime)}</span>
            <button
              type="button"
              onClick={() => onRepairAt(track.id, currentOutputTime, draftBox)}
              className="px-2.5 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1"
            >
              <IoCheckmarkCircleOutline size={13} />
              Repair Track
            </button>
            <button
              type="button"
              onClick={() => setDraftBox(null)}
              className="px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/15 text-neutral-300"
            >
              Reset
            </button>
          </>
        ) : (
          <span className="text-neutral-400 text-[10.5px]">
            {isPlaying ? "Pause to drag & repair box" : "Drag box to fix drift at playhead"}
          </span>
        )}

        <button
          type="button"
          onClick={onClose}
          title="Hide motion path overlay"
          className="p-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
        >
          <IoCloseOutline size={14} />
        </button>
      </div>
    </div>
  );
};

export default MotionTrackCanvasOverlay;
