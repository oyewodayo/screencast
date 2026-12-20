// src/editor/studio/KeyframeInspectorSection.tsx
//
// Phase C — Keyframe & Motion Graph Inspector Section for Text, Image/Element, and Blur overlays.
// Provides:
//   - 1-click After Effects Bezier Motion Recipes (Pop In, Slide Up, Zoom Punch, Fade Drift)
//   - Interactive mini-timeline strip showing every keyframe diamond + playhead position
//   - Add / Update / Delete keyframe at playhead + Prev/Next keyframe jumping
//   - Per-keyframe X, Y, Scale, Opacity, Easing, and embedded BezierCurveEditor

import React from "react";
import {
  IoChevronBack,
  IoChevronForward,
  IoDiamondOutline,
  IoTrashOutline,
} from "react-icons/io5";
import {
  DEFAULT_BEZIER,
  KEYFRAME_EASINGS,
  buildMotionRecipe,
  keyframeAt,
  keyframeStateAt,
  removeKeyframeAt,
  upsertKeyframe,
  type CubicBezierPoints,
  type KeyframeEasing,
  type MotionRecipeId,
  type OverlayKeyframe,
} from "../../utils/keyframes";
import { usePlayheadOutputTime } from "../../utils/playheadStore";
import { useEditor } from "../EditorContext";
import { BezierCurveEditor } from "./BezierCurveEditor";

export interface KeyframeInspectorSectionProps {
  startTime: number;
  endTime: number;
  baseX: number;
  baseY: number;
  keyframes?: OverlayKeyframe[];
  supportsScaleOpacity?: boolean;
  onChangeKeyframes: (next: OverlayKeyframe[] | undefined) => void;
}

const MOTION_RECIPES: Array<{ id: MotionRecipeId; label: string }> = [
  { id: "pop-in", label: "Pop In" },
  { id: "slide-up", label: "Slide Up" },
  { id: "zoom-punch", label: "Zoom Punch" },
  { id: "fade-drift", label: "Fade Drift" },
];

export const KeyframeInspectorSection: React.FC<KeyframeInspectorSectionProps> = ({
  startTime,
  endTime,
  baseX,
  baseY,
  keyframes,
  supportsScaleOpacity = true,
  onChangeKeyframes,
}) => {
  const { commandBus } = useEditor();
  const playheadOutput = usePlayheadOutputTime();
  const duration = Math.max(0.1, endTime - startTime);
  const localTime = Math.max(0, Math.min(duration, playheadOutput - startTime));

  const sorted = [...(keyframes ?? [])].sort((a, b) => a.time - b.time);
  const activeKf = keyframeAt(sorted, localTime) ?? null;
  const currentVal = keyframeStateAt(sorted, localTime) ?? {
    x: baseX,
    y: baseY,
    scale: 1,
    opacity: 1,
  };

  const seekToLocal = (localSec: number) => {
    void commandBus.dispatch(
      { type: "transport.seek", outputTime: startTime + Math.max(0, Math.min(duration, localSec)) },
      "inspector"
    );
  };

  const addOrUpdateHere = (patch?: Partial<OverlayKeyframe>) => {
    const nextKf: OverlayKeyframe = {
      time: activeKf ? activeKf.time : Math.round(localTime * 1000) / 1000,
      x: currentVal.x,
      y: currentVal.y,
      scale: currentVal.scale,
      opacity: currentVal.opacity,
      easing: activeKf?.easing ?? "bezier",
      bezier: activeKf?.bezier ?? DEFAULT_BEZIER,
      ...patch,
    };
    onChangeKeyframes(upsertKeyframe(sorted, nextKf));
  };

  const removeHere = () => {
    if (!activeKf) return;
    const next = removeKeyframeAt(sorted, activeKf.time);
    onChangeKeyframes(next.length > 0 ? next : undefined);
  };

  const prevKf = [...sorted].reverse().find((k) => k.time < localTime - 0.04);
  const nextKf = sorted.find((k) => k.time > localTime + 0.04);

  return (
    <div className="space-y-2.5 pt-2.5 border-t border-white/[0.08]">
      {/* Header */}
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1">
          <IoDiamondOutline size={11} className="text-amber-300" />
          Keyframe Motion ({sorted.length})
        </span>
        {sorted.length > 0 && (
          <button
            type="button"
            onClick={() => onChangeKeyframes(undefined)}
            className="text-[10px] text-neutral-500 hover:text-red-300"
          >
            Clear
          </button>
        )}
      </div>

      {/* 1-Click Bezier Motion Recipes */}
      {supportsScaleOpacity && (
        <div className="grid grid-cols-2 gap-1">
          {MOTION_RECIPES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() =>
                onChangeKeyframes(buildMotionRecipe(r.id, { x: baseX, y: baseY }, duration))
              }
              className="px-2 py-1 rounded-md bg-white/[0.04] hover:bg-blue-600/25 border border-white/[0.08] hover:border-blue-400/50 text-[10px] text-neutral-200 transition-colors"
            >
              ✦ {r.label}
            </button>
          ))}
        </div>
      )}

      {/* Keyframe Action Row (Prev / Add-Update Diamond / Next / Delete) */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={!prevKf}
          onClick={() => prevKf && seekToLocal(prevKf.time)}
          title="Previous keyframe"
          className="p-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-30 border border-white/10 text-neutral-200"
        >
          <IoChevronBack size={12} />
        </button>

        <button
          type="button"
          onClick={() => addOrUpdateHere()}
          className={`flex-1 py-1.5 px-2 rounded-md text-[10.5px] font-medium flex items-center justify-center gap-1.5 border transition-colors ${
            activeKf
              ? "bg-amber-500/20 border-amber-400/60 text-amber-100"
              : "bg-blue-600/20 hover:bg-blue-600/30 border-blue-400/40 text-blue-100"
          }`}
        >
          <IoDiamondOutline size={12} />
          {activeKf ? `Keyframe @ ${activeKf.time.toFixed(2)}s` : `+ Keyframe @ ${localTime.toFixed(2)}s`}
        </button>

        <button
          type="button"
          disabled={!nextKf}
          onClick={() => nextKf && seekToLocal(nextKf.time)}
          title="Next keyframe"
          className="p-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-30 border border-white/10 text-neutral-200"
        >
          <IoChevronForward size={12} />
        </button>

        {activeKf && (
          <button
            type="button"
            onClick={removeHere}
            title="Remove this keyframe"
            className="p-1.5 rounded-md bg-red-500/15 hover:bg-red-500/25 border border-red-400/35 text-red-200"
          >
            <IoTrashOutline size={12} />
          </button>
        )}
      </div>

      {/* Mini Keyframe Diamond Strip */}
      {sorted.length > 0 && (
        <div
          className="relative h-6 rounded-md bg-black/45 border border-white/10 px-2 flex items-center cursor-pointer"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            seekToLocal(frac * duration);
          }}
        >
          {/* Baseline */}
          <div className="w-full h-px bg-white/15" />

          {/* Live Playhead Marker */}
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-white/80 pointer-events-none"
            style={{ left: `${(localTime / duration) * 100}%` }}
          />

          {/* Keyframe Diamonds */}
          {sorted.map((k, i) => {
            const isActive = activeKf?.time === k.time;
            return (
              <button
                key={`${k.time}-${i}`}
                type="button"
                title={`Keyframe at ${k.time.toFixed(2)}s (${k.easing})`}
                onClick={(e) => {
                  e.stopPropagation();
                  seekToLocal(k.time);
                }}
                style={{ left: `${(k.time / duration) * 100}%` }}
                className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 transition-transform ${
                  isActive
                    ? "bg-amber-400 ring-2 ring-amber-200/70 scale-110 z-10"
                    : "bg-blue-400 hover:bg-amber-300"
                }`}
              />
            );
          })}
        </div>
      )}

      {/* Active Keyframe Properties & Bezier Motion Graph */}
      {activeKf && (
        <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>Pos X</span>
                <span className="font-mono text-neutral-200">{Math.round(activeKf.x * 100)}%</span>
              </div>
              <input
                type="range"
                min={-0.2}
                max={1.2}
                step={0.01}
                value={activeKf.x}
                onChange={(e) => addOrUpdateHere({ x: parseFloat(e.target.value) })}
                className="w-full h-1.5 accent-amber-400"
              />
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>Pos Y</span>
                <span className="font-mono text-neutral-200">{Math.round(activeKf.y * 100)}%</span>
              </div>
              <input
                type="range"
                min={-0.2}
                max={1.2}
                step={0.01}
                value={activeKf.y}
                onChange={(e) => addOrUpdateHere({ y: parseFloat(e.target.value) })}
                className="w-full h-1.5 accent-amber-400"
              />
            </div>
          </div>

          {supportsScaleOpacity && (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px] text-neutral-400">
                  <span>Scale</span>
                  <span className="font-mono text-neutral-200">{Math.round(activeKf.scale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={2.5}
                  step={0.02}
                  value={activeKf.scale}
                  onChange={(e) => addOrUpdateHere({ scale: parseFloat(e.target.value) })}
                  className="w-full h-1.5 accent-amber-400"
                />
              </div>
              <div className="space-y-0.5">
                <div className="flex justify-between text-[10px] text-neutral-400">
                  <span>Opacity</span>
                  <span className="font-mono text-neutral-200">{Math.round(activeKf.opacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={activeKf.opacity}
                  onChange={(e) => addOrUpdateHere({ opacity: parseFloat(e.target.value) })}
                  className="w-full h-1.5 accent-amber-400"
                />
              </div>
            </div>
          )}

          {/* Outgoing Easing Curve Selector */}
          <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
            <label className="block text-[10px] text-neutral-400">
              Curve To Next Keyframe
            </label>
            <select
              value={activeKf.easing}
              onChange={(e) => {
                const easing = e.target.value as KeyframeEasing;
                addOrUpdateHere({
                  easing,
                  bezier: easing === "bezier" ? activeKf.bezier ?? DEFAULT_BEZIER : activeKf.bezier,
                });
              }}
              className="w-full px-2 py-1 rounded-md bg-[#18181f] border border-white/10 text-[11px] text-neutral-100"
            >
              {KEYFRAME_EASINGS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {activeKf.easing === "bezier" && (
              <BezierCurveEditor
                value={activeKf.bezier ?? DEFAULT_BEZIER}
                onChange={(bezier: CubicBezierPoints) => addOrUpdateHere({ easing: "bezier", bezier })}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default KeyframeInspectorSection;
