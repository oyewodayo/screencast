// src/editor/studio/ClipKeyframeInspector.tsx
//
// Per-clip Bezier Keyframe Editor (Zoom, Pan X/Y, Bezier Curve Graph, and 1-Click Recipes)
// mounted inside StudioRightInspector's Clip Basic tab.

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
  buildClipMotionRecipe,
  clipKeyframeAt,
  clipKeyframeStateAt,
  removeClipKeyframeAt,
  upsertClipKeyframe,
  type ClipKeyframe,
  type ClipMotionRecipeId,
  type CubicBezierPoints,
  type KeyframeEasing,
} from "../../utils/keyframes";
import { usePlayheadOutputTime } from "../../utils/playheadStore";
import { useEditor } from "../EditorContext";
import { BezierCurveEditor } from "./BezierCurveEditor";

export interface ClipKeyframeInspectorProps {
  clipOutputStart: number;
  clipOutputDuration: number;
  keyframes?: ClipKeyframe[];
  onChange: (next: ClipKeyframe[] | undefined) => void;
}

const CLIP_RECIPES: Array<{ id: ClipMotionRecipeId; label: string }> = [
  { id: "zoom-punch", label: "Zoom Punch" },
  { id: "smooth-push", label: "Smooth Push" },
  { id: "whip-zoom", label: "Whip Zoom" },
  { id: "focus-pan", label: "Focus Pan" },
];

export const ClipKeyframeInspector: React.FC<ClipKeyframeInspectorProps> = ({
  clipOutputStart,
  clipOutputDuration,
  keyframes,
  onChange,
}) => {
  const { commandBus } = useEditor();
  const playhead = usePlayheadOutputTime();
  const duration = Math.max(0.1, clipOutputDuration);
  const localTime = Math.max(0, Math.min(duration, playhead - clipOutputStart));

  const sorted = [...(keyframes ?? [])].sort((a, b) => a.time - b.time);
  const activeKf = clipKeyframeAt(sorted, localTime) ?? null;
  const current = clipKeyframeStateAt(sorted, localTime) ?? {
    zoom: 1,
    cx: 0.5,
    cy: 0.5,
    opacity: 1,
  };

  const seekLocal = (t: number) => {
    void commandBus.dispatch(
      { type: "transport.seek", outputTime: clipOutputStart + Math.max(0, Math.min(duration, t)) },
      "inspector"
    );
  };

  const addOrUpdate = (patch?: Partial<ClipKeyframe>) => {
    const nextKf: ClipKeyframe = {
      time: activeKf ? activeKf.time : Math.round(localTime * 1000) / 1000,
      zoom: current.zoom,
      cx: current.cx,
      cy: current.cy,
      opacity: current.opacity,
      easing: activeKf?.easing ?? "bezier",
      bezier: activeKf?.bezier ?? DEFAULT_BEZIER,
      ...patch,
    };
    onChange(upsertClipKeyframe(sorted, nextKf));
  };

  const prevKf = [...sorted].reverse().find((k) => k.time < localTime - 0.04);
  const nextKf = sorted.find((k) => k.time > localTime + 0.04);

  return (
    <div className="space-y-2.5 pt-2.5 border-t border-white/[0.08]">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-300 flex items-center gap-1">
          <IoDiamondOutline size={11} className="text-amber-300" />
          Clip Zoom & Pan Keyframes ({sorted.length})
        </span>
        {sorted.length > 0 && (
          <button
            type="button"
            onClick={() => onChange(undefined)}
            className="text-[10px] text-neutral-500 hover:text-red-300"
          >
            Clear
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1">
        {CLIP_RECIPES.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => onChange(buildClipMotionRecipe(r.id, duration))}
            className="px-2 py-1 rounded-md bg-white/[0.04] hover:bg-amber-500/20 border border-white/[0.08] hover:border-amber-400/50 text-[10px] text-neutral-200 transition-colors"
          >
            ✦ {r.label}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={!prevKf}
          onClick={() => prevKf && seekLocal(prevKf.time)}
          className="p-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-30 border border-white/10"
        >
          <IoChevronBack size={12} />
        </button>
        <button
          type="button"
          onClick={() => addOrUpdate()}
          className={`flex-1 py-1.5 px-2 rounded-md text-[10.5px] font-medium flex items-center justify-center gap-1 border ${
            activeKf
              ? "bg-amber-500/20 border-amber-400/60 text-amber-100"
              : "bg-blue-600/20 hover:bg-blue-600/30 border-blue-400/40 text-blue-100"
          }`}
        >
          <IoDiamondOutline size={11} />
          {activeKf ? `KF @ ${activeKf.time.toFixed(2)}s` : `+ Keyframe @ ${localTime.toFixed(2)}s`}
        </button>
        <button
          type="button"
          disabled={!nextKf}
          onClick={() => nextKf && seekLocal(nextKf.time)}
          className="p-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-30 border border-white/10"
        >
          <IoChevronForward size={12} />
        </button>
        {activeKf && (
          <button
            type="button"
            onClick={() => {
              const next = removeClipKeyframeAt(sorted, activeKf.time);
              onChange(next.length > 0 ? next : undefined);
            }}
            className="p-1.5 rounded-md bg-red-500/15 hover:bg-red-500/25 border border-red-400/35 text-red-200"
          >
            <IoTrashOutline size={12} />
          </button>
        )}
      </div>

      {sorted.length > 0 && (
        <div
          className="relative h-6 rounded-md bg-black/45 border border-white/10 px-2 flex items-center cursor-pointer"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
            seekLocal(frac * duration);
          }}
        >
          <div className="w-full h-px bg-white/15" />
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-white/80 pointer-events-none"
            style={{ left: `${(localTime / duration) * 100}%` }}
          />
          {sorted.map((k, i) => (
            <button
              key={`${k.time}-${i}`}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                seekLocal(k.time);
              }}
              style={{ left: `${(k.time / duration) * 100}%` }}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 ${
                activeKf?.time === k.time
                  ? "bg-amber-400 ring-2 ring-amber-200/70 scale-110 z-10"
                  : "bg-blue-400 hover:bg-amber-300"
              }`}
            />
          ))}
        </div>
      )}

      {activeKf && (
        <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
          <div className="space-y-0.5">
            <div className="flex justify-between text-[10px] text-neutral-400">
              <span>Zoom</span>
              <span className="font-mono text-neutral-200">{activeKf.zoom.toFixed(2)}×</span>
            </div>
            <input
              type="range"
              min={1}
              max={3}
              step={0.02}
              value={activeKf.zoom}
              onChange={(e) => addOrUpdate({ zoom: parseFloat(e.target.value) })}
              className="w-full h-1.5 accent-amber-400"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>Focus X</span>
                <span className="font-mono text-neutral-200">{Math.round(activeKf.cx * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={activeKf.cx}
                onChange={(e) => addOrUpdate({ cx: parseFloat(e.target.value) })}
                className="w-full h-1.5 accent-amber-400"
              />
            </div>
            <div className="space-y-0.5">
              <div className="flex justify-between text-[10px] text-neutral-400">
                <span>Focus Y</span>
                <span className="font-mono text-neutral-200">{Math.round(activeKf.cy * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={activeKf.cy}
                onChange={(e) => addOrUpdate({ cy: parseFloat(e.target.value) })}
                className="w-full h-1.5 accent-amber-400"
              />
            </div>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
            <label className="block text-[10px] text-neutral-400">Curve To Next Keyframe</label>
            <select
              value={activeKf.easing}
              onChange={(e) => {
                const easing = e.target.value as KeyframeEasing;
                addOrUpdate({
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
                onChange={(bezier: CubicBezierPoints) => addOrUpdate({ easing: "bezier", bezier })}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ClipKeyframeInspector;
