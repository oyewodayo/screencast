// components/docker/SmartCutPopover.tsx
//
// Review/confirm popover for FFmpeg-powered visual auto-edit tools:
//   - "freeze" ("Trim frozen pauses"): scans for unchanging/idle screen intervals (freezedetect)
//     and splices them out in one atomic undo step.
//   - "scenes" ("Auto-split by scene"): scans for visual scene cuts (scdet) and splits the
//     selected clip cleanly at every boundary in one atomic undo step.
import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { IoClose, IoCutOutline, IoTimeOutline } from "react-icons/io5";
import { useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import { useDockSnap } from "./ToolPanelHost";

export type SmartCutMode = "freeze" | "scenes";

export type SmartCutState =
  | { status: "loading"; mode: SmartCutMode; param: number }
  | { status: "empty"; mode: SmartCutMode; param: number }
  | { status: "error"; mode: SmartCutMode; param: number; message: string }
  | { status: "freeze-results"; mode: "freeze"; param: number; ranges: { start: number; end: number }[] }
  | { status: "scene-results"; mode: "scenes"; param: number; cuts: number[] };

interface SmartCutPopoverProps {
  anchor: { left: number; top: number };
  state: SmartCutState;
  onRescan: (mode: SmartCutMode, param: number) => void;
  onApply: () => void;
  onClose: () => void;
}

const FREEZE_MIN_DURATIONS = [
  { value: 1.5, label: "1.5s+" },
  { value: 3.0, label: "3s+" },
  { value: 5.0, label: "5s+" },
];

const SCENE_THRESHOLDS = [
  { value: 8, label: "Sensitive" },
  { value: 12, label: "Balanced" },
  { value: 22, label: "Major cuts" },
];

const SmartCutPopover: React.FC<SmartCutPopoverProps> = ({ anchor, state, onRescan, onApply, onClose }) => {
  const { ref: popoverRef, position } = useClampedPopoverPosition(anchor);
  useDockSnap(popoverRef, false, { dockable: false });

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-smart-cut-popover]")) return;
      onClose();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onClose]);

  const isFreeze = state.mode === "freeze";
  const presets = isFreeze ? FREEZE_MIN_DURATIONS : SCENE_THRESHOLDS;
  const totalFrozen =
    state.status === "freeze-results" ? state.ranges.reduce((sum, r) => sum + (r.end - r.start), 0) : 0;

  return createPortal(
    <div
      ref={popoverRef}
      data-smart-cut-popover
      style={{ position: "fixed", left: position.left, top: position.top, zIndex: 9999 }}
      className="w-72 max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain p-3 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-lg ring-1 ring-white/10 text-white/90 flex flex-col gap-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium flex items-center gap-1.5">
          {isFreeze ? <IoTimeOutline size={13} className="text-sky-400" /> : <IoCutOutline size={13} className="text-violet-400" />}
          {isFreeze ? "Trim frozen pauses" : "Auto-split by scene"}
        </span>
        <button
          type="button"
          title="Close"
          onClick={onClose}
          className="shrink-0 p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white"
        >
          <IoClose size={14} />
        </button>
      </div>

      <div className="flex items-center gap-1">
        <span className="text-[10px] uppercase tracking-wide text-white/40 mr-1">
          {isFreeze ? "Min pause" : "Sensitivity"}
        </span>
        {presets.map((p) => {
          const active = Math.abs(state.param - p.value) < 0.01;
          return (
            <button
              key={p.value}
              type="button"
              disabled={state.status === "loading"}
              onClick={() => onRescan(state.mode, p.value)}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors disabled:opacity-50 ${
                active
                  ? "text-blue-300 bg-blue-500/20 ring-1 ring-blue-400/40"
                  : "text-white/65 hover:text-white hover:bg-white/10"
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {state.status === "loading" && (
        <span className="text-[11px] text-white/60">
          {isFreeze ? "Scanning video frames for idle/frozen pauses…" : "Scanning video frames for scene cuts…"}
        </span>
      )}

      {state.status === "empty" && (
        <span className="text-[11px] text-white/60">
          {isFreeze
            ? `No frozen pauses longer than ${state.param}s found in this clip.`
            : "No distinct scene cuts found at this sensitivity."}
        </span>
      )}

      {state.status === "error" && <span className="text-[11px] text-red-400">{state.message}</span>}

      {state.status === "freeze-results" && (
        <>
          <span className="text-[11px] text-white/75">
            Found {state.ranges.length} frozen {state.ranges.length === 1 ? "pause" : "pauses"} totaling{" "}
            <strong className="text-white">{totalFrozen.toFixed(1)}s</strong>.
          </span>
          <button
            type="button"
            onClick={onApply}
            className="self-start px-2.5 py-1 rounded text-[11px] font-medium bg-blue-600 text-white hover:bg-blue-500 transition-colors"
          >
            Remove {state.ranges.length === 1 ? "it" : "all"}
          </button>
        </>
      )}

      {state.status === "scene-results" && (
        <>
          <span className="text-[11px] text-white/75">
            Found {state.cuts.length} scene {state.cuts.length === 1 ? "cut" : "cuts"} — will split into{" "}
            <strong className="text-white">{state.cuts.length + 1} clips</strong>.
          </span>
          <button
            type="button"
            onClick={onApply}
            className="self-start px-2.5 py-1 rounded text-[11px] font-medium bg-violet-600 text-white hover:bg-violet-500 transition-colors"
          >
            Split into {state.cuts.length + 1} clips
          </button>
        </>
      )}
    </div>,
    document.body
  );
};

export default SmartCutPopover;
