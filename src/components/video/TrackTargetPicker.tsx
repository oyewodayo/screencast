// components/video/TrackTargetPicker.tsx
//
// Pro canvas target picker for Briefcast's hybrid motion & object tracking:
//   - Drag & 8-handle resize box over any moving object on the paused frame.
//   - Inline engine selector (Hybrid AI VitTrack / Fast Rust) with 1-click 715 KB AI model
//     download when needed.
//   - Toggles for Scale & Rotation tracking + Smoothing preset + optional Track Name.
//   - Live progress bar & cancellation while tracking runs.

import React, { useEffect, useState } from "react";
import { IoCloudDownloadOutline, IoNavigateOutline, IoSparklesOutline } from "react-icons/io5";
import { FrameRect } from "../../utils/videoFrameRect";
import {
  cancelNeuralTrackerDownload,
  downloadNeuralTracker,
  neuralTrackerStatus,
  type Box,
  type NeuralTrackerStatus,
} from "../../utils/motionTracking";
import type { TrackEngineMode } from "../../utils/videoEditTypes";

export interface TrackPickerOptions {
  followScale: boolean;
  followRotation: boolean;
  smoothing: number;
  mode: TrackEngineMode;
  name?: string;
}

interface Props {
  frameRect: FrameRect;
  initial: Box;
  defaultName?: string;
  // Whether "follow its size" applies (a blur or adjustment region keeps its size).
  canFollowScale: boolean;
  // Whether "follow rotation" applies.
  canFollowRotation?: boolean;
  // Optional hint shown in the bar (e.g. "Box object to track" vs "Box what it should follow").
  promptLabel?: string;
  tracking: { progress: number } | null;
  error: string | null;
  onTrack: (target: Box, options: TrackPickerOptions) => void;
  onCancel: () => void;
}

const MIN = 0.02;
type Kind = "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w";

const SMOOTHING_PRESETS = [
  { label: "Crisp", value: 0.15 },
  { label: "Smooth", value: 0.38 },
  { label: "Cinematic", value: 0.72 },
] as const;

const TrackTargetPicker: React.FC<Props> = ({
  frameRect,
  initial,
  defaultName,
  canFollowScale,
  canFollowRotation = true,
  promptLabel = "Box the object to follow",
  tracking,
  error,
  onTrack,
  onCancel,
}) => {
  const [box, setBox] = useState<Box>(initial);
  const [name, setName] = useState(defaultName ?? "");
  const [followScale, setFollowScale] = useState(canFollowScale);
  const [followRotation, setFollowRotation] = useState(false);
  const [smoothing, setSmoothing] = useState<number>(0.38);
  const [mode, setMode] = useState<TrackEngineMode>("auto");
  const [aiStatus, setAiStatus] = useState<NeuralTrackerStatus | null>(null);
  const [aiDownload, setAiDownload] = useState<number | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ kind: Kind; x: number; y: number; box: Box } | null>(null);

  useEffect(() => {
    let alive = true;
    neuralTrackerStatus()
      .then((s) => {
        if (alive) setAiStatus(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const handleDownloadAi = async () => {
    setAiError(null);
    setAiDownload(0);
    try {
      await downloadNeuralTracker((p) => setAiDownload(p));
      const next = await neuralTrackerStatus();
      setAiStatus(next);
      setAiDownload(null);
      setMode("auto");
    } catch (err) {
      setAiDownload(null);
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(msg)) setAiError(msg);
    }
  };

  const W = frameRect.width;
  const H = frameRect.height;

  const begin = (kind: Kind) => (e: React.PointerEvent) => {
    if (tracking) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic/touch capture errors.
    }
    setDrag({ kind, x: e.clientX, y: e.clientY, box });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag || W <= 0 || H <= 0) return;
    const dx = (e.clientX - drag.x) / W;
    const dy = (e.clientY - drag.y) / H;
    const b = drag.box;
    if (drag.kind === "move") {
      setBox({
        ...b,
        x: Math.max(0, Math.min(1 - b.width, b.x + dx)),
        y: Math.max(0, Math.min(1 - b.height, b.y + dy)),
      });
      return;
    }
    const left = drag.kind === "nw" || drag.kind === "sw" || drag.kind === "w";
    const right = drag.kind === "ne" || drag.kind === "se" || drag.kind === "e";
    const top = drag.kind === "nw" || drag.kind === "ne" || drag.kind === "n";
    const bottom = drag.kind === "sw" || drag.kind === "se" || drag.kind === "s";
    const x0 = left ? Math.max(0, Math.min(b.x + b.width - MIN, b.x + dx)) : b.x;
    const x1 = right ? Math.min(1, Math.max(b.x + MIN, b.x + b.width + dx)) : b.x + b.width;
    const y0 = top ? Math.max(0, Math.min(b.y + b.height - MIN, b.y + dy)) : b.y;
    const y1 = bottom ? Math.min(1, Math.max(b.y + MIN, b.y + b.height + dy)) : b.y + b.height;
    setBox({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  };
  const end = () => setDrag(null);

  const px = { left: box.x * W, top: box.y * H, width: box.width * W, height: box.height * H };
  const handle = (kind: Exclude<Kind, "move">, left: number, top: number, cursor: string, isCorner: boolean) => (
    <div
      key={kind}
      onPointerDown={begin(kind)}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      className="absolute w-8 h-8 flex items-center justify-center touch-none select-none"
      style={{
        left: left - 16,
        top: top - 16,
        cursor,
        pointerEvents: "auto",
        touchAction: "none",
      }}
    >
      <div
        className={
          isCorner
            ? "w-3.5 h-3.5 rounded-full bg-emerald-400 ring-2 ring-white shadow pointer-events-none"
            : "w-2.5 h-2.5 rounded-sm bg-emerald-300/90 ring-1 ring-white/90 shadow pointer-events-none"
        }
      />
    </div>
  );

  const aiReady = aiStatus?.state === "ready";

  return (
    <div
      className="absolute inset-0"
      style={{ pointerEvents: "auto", zIndex: 40 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Dimmed frame with cutout over the tracked target */}
      <div
        onPointerDown={begin("move")}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        title="Drag over what to track"
        className={`absolute rounded-sm outline outline-2 touch-none select-none ${
          tracking ? "outline-emerald-300 animate-pulse" : "outline-emerald-400 cursor-move"
        }`}
        style={{ ...px, boxShadow: "0 0 0 9999px rgba(0,0,0,0.45)", touchAction: "none" }}
      >
        {/* Target crosshair reticle */}
        <div className="absolute left-1/2 top-1/2 w-4 h-4 -ml-2 -mt-2 pointer-events-none">
          <div className="absolute left-1/2 top-0 bottom-0 w-px bg-emerald-300/90" />
          <div className="absolute top-1/2 left-0 right-0 h-px bg-emerald-300/90" />
          <div className="absolute left-1/2 top-1/2 w-1.5 h-1.5 -ml-[3px] -mt-[3px] rounded-full border border-emerald-300" />
        </div>
        {/* Box dimension hint */}
        {!tracking && px.width > 56 && (
          <div className="absolute -bottom-5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/80 text-[9.5px] font-mono text-emerald-200 whitespace-nowrap pointer-events-none">
            {Math.round(box.width * 100)}% × {Math.round(box.height * 100)}%
          </div>
        )}
      </div>

      {!tracking && (
        <>
          {handle("nw", px.left, px.top, "nwse-resize", true)}
          {handle("ne", px.left + px.width, px.top, "nesw-resize", true)}
          {handle("sw", px.left, px.top + px.height, "nesw-resize", true)}
          {handle("se", px.left + px.width, px.top + px.height, "nwse-resize", true)}
          {handle("n", px.left + px.width / 2, px.top, "ns-resize", false)}
          {handle("s", px.left + px.width / 2, px.top + px.height, "ns-resize", false)}
          {handle("w", px.left, px.top + px.height / 2, "ew-resize", false)}
          {handle("e", px.left + px.width, px.top + px.height / 2, "ew-resize", false)}
        </>
      )}

      {/* Floating studio tracking control bar */}
      <div className="absolute left-1/2 top-3 -translate-x-1/2 flex flex-wrap items-center justify-center gap-2 px-3 py-2 rounded-xl bg-neutral-950/95 ring-1 ring-white/15 shadow-2xl text-[11.5px] text-white/90 max-w-[94%]">
        <IoNavigateOutline size={14} className="text-emerald-300 shrink-0" />
        {tracking ? (
          <>
            <span className="font-medium">
              {mode === "classical" || !aiReady ? "BriefTrack" : "BriefTrack AI"}…{" "}
              {Math.round(tracking.progress * 100)}%
            </span>
            <span className="w-28 h-1.5 rounded-full bg-white/15 overflow-hidden">
              <span
                className="block h-full bg-emerald-400 transition-[width]"
                style={{ width: `${Math.round(tracking.progress * 100)}%` }}
              />
            </span>
            <button
              type="button"
              onClick={onCancel}
              className="px-2 py-0.5 rounded text-white/75 hover:text-white hover:bg-white/10"
            >
              Stop
            </button>
          </>
        ) : (
          <>
            <span className="text-neutral-200 font-medium">{promptLabel}</span>

            {defaultName !== undefined && (
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.stopPropagation()}
                placeholder="Track name"
                className="w-24 px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/15 text-[11px] text-white placeholder-neutral-500 outline-none focus:border-emerald-400"
              />
            )}

            {/* Engine mode pill */}
            <div className="flex items-center rounded-md bg-white/[0.06] p-0.5 border border-white/10 text-[10.5px]">
              <button
                type="button"
                onClick={() => setMode("auto")}
                title={aiReady ? "BriefTrack AI — neural subject lock + rotation & occlusion recovery" : "Auto — runs BriefTrack Instant (automatically upgrades when BriefTrack AI is enabled)"}
                className={`px-1.5 py-0.5 rounded flex items-center gap-1 transition-colors ${
                  mode !== "classical" ? "bg-emerald-600/80 text-white" : "text-neutral-400 hover:text-white"
                }`}
              >
                <IoSparklesOutline size={11} />
                {aiReady ? "BriefTrack AI" : "Auto"}
              </button>
              <button
                type="button"
                onClick={() => setMode("classical")}
                title="BriefTrack Instant — zero-download real-time color, Kalman & rotation tracker"
                className={`px-1.5 py-0.5 rounded transition-colors ${
                  mode === "classical" ? "bg-sky-600/80 text-white" : "text-neutral-400 hover:text-white"
                }`}
              >
                BriefTrack
              </button>
            </div>

            {aiStatus?.state === "needs-download" && aiDownload === null && (
              <button
                type="button"
                onClick={() => void handleDownloadAi()}
                title="Download tiny 715 KB BriefTrack AI model for superior 3D rotation & occlusion tracking"
                className="px-2 py-0.5 rounded-md bg-purple-600/25 hover:bg-purple-600/40 border border-purple-400/40 text-purple-200 text-[10.5px] flex items-center gap-1"
              >
                <IoCloudDownloadOutline size={12} />
                BriefTrack AI ({aiStatus.downloadMb <= 1 ? `${aiStatus.modelKb} KB` : `${aiStatus.downloadMb} MB`})
              </button>
            )}
            {aiDownload !== null && (
              <span className="flex items-center gap-1.5 text-[10.5px] text-purple-200">
                <span>AI {Math.round(aiDownload * 100)}%</span>
                <button
                  type="button"
                  onClick={() => cancelNeuralTrackerDownload()}
                  className="text-neutral-400 hover:text-white underline"
                >
                  Cancel
                </button>
              </span>
            )}

            {canFollowScale && (
              <label
                className="flex items-center gap-1 text-neutral-300 cursor-pointer select-none"
                title="Scale overlay as object moves closer or farther"
              >
                <input
                  type="checkbox"
                  checked={followScale}
                  onChange={(e) => setFollowScale(e.target.checked)}
                  className="accent-emerald-500"
                />
                Scale
              </label>
            )}

            {canFollowRotation && (
              <label
                className="flex items-center gap-1 text-neutral-300 cursor-pointer select-none"
                title="Rotate overlay with the object's in-plane angle"
              >
                <input
                  type="checkbox"
                  checked={followRotation}
                  onChange={(e) => setFollowRotation(e.target.checked)}
                  className="accent-emerald-500"
                />
                Rotation
              </label>
            )}

            <select
              value={smoothing}
              onChange={(e) => setSmoothing(parseFloat(e.target.value))}
              title="Motion smoothing"
              className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/15 text-[10.5px] text-neutral-200 outline-none"
            >
              {SMOOTHING_PRESETS.map((p) => (
                <option key={p.label} value={p.value} className="bg-neutral-900">
                  {p.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() =>
                onTrack(box, {
                  followScale: canFollowScale && followScale,
                  followRotation: canFollowRotation && followRotation,
                  smoothing,
                  mode,
                  name: name.trim() || undefined,
                })
              }
              className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold shadow-sm"
            >
              Track
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="px-2 py-1 rounded-md text-white/70 hover:text-white hover:bg-white/10"
            >
              Cancel
            </button>
          </>
        )}
      </div>

      {(error || aiError) && (
        <div className="absolute left-1/2 top-16 -translate-x-1/2 max-w-[82%] px-3 py-1.5 rounded-md bg-red-950/95 ring-1 ring-red-700/80 text-red-200 text-[11px] shadow-lg">
          {error ?? aiError}
        </div>
      )}
    </div>
  );
};

export default TrackTargetPicker;
