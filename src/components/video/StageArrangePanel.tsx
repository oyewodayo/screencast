// components/video/StageArrangePanel.tsx
//
// Where an element is and how big: X, Y, width, height and rotation as exact numbers - each label
// drags to scrub its value (Shift: ten times as fast), the way design tools do - width and height
// linked to keep proportions, and one click to line it up with the stage's edges or centre. Every
// change lands in the beat under the playhead, so a box can grow, move or turn from beat to beat.
import React, { useRef, useState } from "react";
import { IoChevronDown, IoChevronUp, IoExpandOutline, IoLinkOutline, IoUnlinkOutline } from "react-icons/io5";
import {
  MdAlignHorizontalCenter,
  MdAlignHorizontalLeft,
  MdAlignHorizontalRight,
  MdAlignVerticalBottom,
  MdAlignVerticalCenter,
  MdAlignVerticalTop,
  MdCenterFocusStrong,
  MdHorizontalDistribute,
  MdVerticalDistribute,
} from "react-icons/md";
import { IconButton } from "./StagePanelParts";
import { distributeElements, elementInBeat, fitElementToStage, setElementProps } from "../../utils/stage/stageEditing";
import { STAGE_HEIGHT, StageElement, StageProps, StageScene } from "../../utils/stage/stageTypes";

type Update = (edit: (s: StageScene) => StageScene) => void;

// A number whose label scrubs it, with up/down caret steppers (Shift: ten times as fast) and
// smooth unified focus styling across the whole field container.
export const ScrubField: React.FC<{
  label: React.ReactNode;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
  title?: string;
  digits?: number;
}> = ({ label, value, onChange, step = 1, min = -Infinity, max = Infinity, suffix, title, digits = 0 }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<{ x: number; v: number } | null>(null);
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const round = (v: number) => Math.round(v * 10 ** digits) / 10 ** digits;
  const shown = round(value);
  const nudge = (dir: 1 | -1, big: boolean) => {
    const next = clamp(round(value + dir * step * (big ? 10 : 1)));
    onChange(next);
    if (draft !== null) setDraft(String(next));
  };
  return (
    <div
      className="group/field flex items-stretch min-w-0 rounded-md overflow-hidden bg-white/[0.04] border border-white/10 hover:border-white/20 focus-within:border-teal-400/80 focus-within:bg-black/45 transition-colors"
      title={title}
    >
      <span
        className="shrink-0 flex items-center pl-2 pr-1 text-[10px] font-medium text-white/45 cursor-ew-resize select-none hover:text-teal-200"
        onPointerDown={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          scrub.current = { x: e.clientX, v: value };
        }}
        onPointerMove={(e) => {
          if (!scrub.current) return;
          const d = (e.clientX - scrub.current.x) * step * (e.shiftKey ? 10 : 1);
          const next = clamp(round(scrub.current.v + d));
          if (next !== shown) onChange(next);
        }}
        onPointerUp={() => (scrub.current = null)}
        onPointerCancel={() => (scrub.current = null)}
      >
        {label}
      </span>
      <input
        value={draft ?? `${shown}${suffix ?? ""}`}
        onFocus={(e) => {
          setDraft(String(shown));
          requestAnimationFrame(() => e.target.select());
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft !== null) {
            const n = Number(draft.replace(/[−–]/g, "-").replace(/[^\d.+-eE]/g, ""));
            if (draft.trim() !== "" && Number.isFinite(n) && round(n) !== shown) onChange(clamp(round(n)));
          }
          setDraft(null);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraft(null);
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
          }
        }}
        className="w-full min-w-0 bg-transparent py-1 pr-1 text-right text-[11px] tabular-nums text-white outline-none focus:outline-none focus-visible:outline-none selection:bg-teal-500/35"
      />
      <div className="shrink-0 flex flex-col border-l border-white/[0.08] bg-white/[0.02]">
        <button
          type="button"
          tabIndex={-1}
          title={`Increase (+${step}, Shift+click +${step * 10})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => nudge(1, e.shiftKey)}
          className="flex-1 w-4 flex items-center justify-center text-white/40 hover:text-white hover:bg-white/10 active:bg-teal-500/30 transition-colors"
        >
          <IoChevronUp size={9} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          title={`Decrease (-${step}, Shift+click -${step * 10})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => nudge(-1, e.shiftKey)}
          className="flex-1 w-4 flex items-center justify-center border-t border-white/[0.06] text-white/40 hover:text-white hover:bg-white/10 active:bg-teal-500/30 transition-colors"
        >
          <IoChevronDown size={9} />
        </button>
      </div>
    </div>
  );
};

export const ArrangeSection: React.FC<{
  scene: StageScene;
  beat: number;
  element: StageElement;
  here: StageProps;
  selectedElementIds?: string[];
  onUpdate: Update;
  // Kept proportions by default (pictures, icons, equations).
  lockByDefault?: boolean;
}> = ({ scene, beat, element, here, selectedElementIds, onUpdate, lockByDefault }) => {
  const [linked, setLinked] = useState(!!lockByDefault);
  const targetElements =
    selectedElementIds && selectedElementIds.length > 1
      ? scene.elements.filter((e) => selectedElementIds.includes(e.id) && e.kind !== "connector")
      : [element];
  const isMulti = targetElements.length > 1;

  const set = (patch: Partial<StageProps>) =>
    onUpdate((s) =>
      targetElements.reduce((acc, el) => setElementProps(acc, beat, el.id, patch), s)
    );
  const placed =
    !isMulti && !!element.parent && scene.elements.find((e) => e.id === element.parent)?.kind === "stack";
  const square = !isMulti && element.kind === "icon";
  const aspect = here.height > 0 ? here.width / here.height : 1;

  const setW = (w: number) => {
    if (!isMulti) {
      set(square ? { width: w, height: w } : linked ? { width: w, height: Math.max(1, Math.round((w / aspect) * 10) / 10) } : { width: w });
      return;
    }
    onUpdate((s) =>
      targetElements.reduce((acc, el) => {
        const cur = elementInBeat(acc, beat, el.id);
        if (!cur) return acc;
        const a = cur.height > 0 ? cur.width / cur.height : 1;
        const patch: Partial<StageProps> =
          el.kind === "icon"
            ? { width: w, height: w }
            : linked
              ? { width: w, height: Math.max(1, Math.round((w / a) * 10) / 10) }
              : { width: w };
        return setElementProps(acc, beat, el.id, patch);
      }, s)
    );
  };
  const setH = (h: number) => {
    if (!isMulti) {
      set(square ? { width: h, height: h } : linked ? { height: h, width: Math.max(1, Math.round(h * aspect * 10) / 10) } : { height: h });
      return;
    }
    onUpdate((s) =>
      targetElements.reduce((acc, el) => {
        const cur = elementInBeat(acc, beat, el.id);
        if (!cur) return acc;
        const a = cur.height > 0 ? cur.width / cur.height : 1;
        const patch: Partial<StageProps> =
          el.kind === "icon"
            ? { width: h, height: h }
            : linked
              ? { height: h, width: Math.max(1, Math.round(h * a * 10) / 10) }
              : { height: h };
        return setElementProps(acc, beat, el.id, patch);
      }, s)
    );
  };

  const align = (where: "left" | "centre" | "right" | "top" | "middle" | "bottom") => {
    if (!isMulti) {
      set(
        where === "left"
          ? { x: 0 }
          : where === "centre"
            ? { x: Math.round((scene.width - here.width) / 2) }
            : where === "right"
              ? { x: Math.round(scene.width - here.width) }
              : where === "top"
                ? { y: 0 }
                : where === "middle"
                  ? { y: Math.round((STAGE_HEIGHT - here.height) / 2) }
                  : { y: Math.round(STAGE_HEIGHT - here.height) }
      );
      return;
    }
    // Multi-select align: align all selected elements to their shared selection bounding box.
    onUpdate((s) => {
      const boxes = targetElements
        .map((el) => ({ el, p: elementInBeat(s, beat, el.id) }))
        .filter((item): item is { el: StageElement; p: StageProps } => !!item.p);
      if (boxes.length < 2) return s;
      const minX = Math.min(...boxes.map((b) => b.p.x));
      const maxX = Math.max(...boxes.map((b) => b.p.x + b.p.width));
      const minY = Math.min(...boxes.map((b) => b.p.y));
      const maxY = Math.max(...boxes.map((b) => b.p.y + b.p.height));
      const midX = (minX + maxX) / 2;
      const midY = (minY + maxY) / 2;
      return boxes.reduce((acc, { el, p }) => {
        const patch: Partial<StageProps> =
          where === "left"
            ? { x: Math.round(minX) }
            : where === "centre"
              ? { x: Math.round(midX - p.width / 2) }
              : where === "right"
                ? { x: Math.round(maxX - p.width) }
                : where === "top"
                  ? { y: Math.round(minY) }
                  : where === "middle"
                    ? { y: Math.round(midY - p.height / 2) }
                    : { y: Math.round(maxY - p.height) };
        return setElementProps(acc, beat, el.id, patch);
      }, s);
    });
  };

  // Figma Smart Selection: compute & apply live Spacing Gap (H / V) across multi-selected elements.
  const multiBoxes = isMulti
    ? targetElements
        .map((el) => ({ el, p: elementInBeat(scene, beat, el.id) }))
        .filter((item): item is { el: StageElement; p: StageProps } => !!item.p)
    : [];

  const avgGap = (axis: "x" | "y"): number => {
    if (multiBoxes.length < 2) return 0;
    const sorted = [...multiBoxes].sort((a, b) => (axis === "x" ? a.p.x - b.p.x : a.p.y - b.p.y));
    let total = 0;
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1].p;
      const cur = sorted[i].p;
      total += axis === "x" ? cur.x - (prev.x + prev.width) : cur.y - (prev.y + prev.height);
    }
    return Math.round(total / (sorted.length - 1));
  };

  const applyGap = (axis: "x" | "y", gap: number) => {
    if (multiBoxes.length < 2) return;
    onUpdate((s) => {
      const boxes = targetElements
        .map((el) => ({ el, p: elementInBeat(s, beat, el.id) }))
        .filter((item): item is { el: StageElement; p: StageProps } => !!item.p)
        .sort((a, b) => (axis === "x" ? a.p.x - b.p.x : a.p.y - b.p.y));
      if (boxes.length < 2) return s;
      let cursor = axis === "x" ? boxes[0].p.x + boxes[0].p.width : boxes[0].p.y + boxes[0].p.height;
      let out = s;
      for (let i = 1; i < boxes.length; i++) {
        const { el, p } = boxes[i];
        const nextCoord = Math.round(cursor + gap);
        out = setElementProps(out, beat, el.id, axis === "x" ? { x: nextCoord } : { y: nextCoord });
        cursor = nextCoord + (axis === "x" ? p.width : p.height);
      }
      return out;
    });
  };

  const distributeTarget = (axis: "x" | "y") => {
    if (multiBoxes.length >= 3) {
      onUpdate((s) => {
        const boxes = targetElements
          .map((el) => ({ el, p: elementInBeat(s, beat, el.id) }))
          .filter((item): item is { el: StageElement; p: StageProps } => !!item.p)
          .sort((a, b) => (axis === "x" ? a.p.x - b.p.x : a.p.y - b.p.y));
        if (boxes.length < 3) return s;
        const first = boxes[0].p;
        const last = boxes[boxes.length - 1].p;
        const span = axis === "x" ? last.x + last.width - first.x : last.y + last.height - first.y;
        const sumSizes = boxes.reduce((acc, b) => acc + (axis === "x" ? b.p.width : b.p.height), 0);
        const gap = (span - sumSizes) / (boxes.length - 1);
        let cursor = axis === "x" ? first.x + first.width : first.y + first.height;
        let out = s;
        for (let i = 1; i < boxes.length - 1; i++) {
          const { el, p } = boxes[i];
          const nextCoord = Math.round(cursor + gap);
          out = setElementProps(out, beat, el.id, axis === "x" ? { x: nextCoord } : { y: nextCoord });
          cursor = nextCoord + (axis === "x" ? p.width : p.height);
        }
        return out;
      });
      return;
    }
    onUpdate((s) => distributeElements(s, beat, axis));
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-white/60">Position and size</span>
        {isMulti && (
          <span className="px-1.5 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-[9.5px] font-medium text-sky-200">
            {targetElements.length} selected · Batch edit
          </span>
        )}
      </div>
      {placed ? (
        <span className="text-[10px] text-white/40">Its group places it - move the group, or take it out of the group to place it freely.</span>
      ) : (
        <div className="grid grid-cols-2 gap-1">
          <ScrubField label="X" value={here.x} onChange={(v) => set({ x: v })} title="Left edge, in stage units (drag label, type, or use ▲/▼)" />
          <ScrubField label="Y" value={here.y} onChange={(v) => set({ y: v })} title="Top edge (drag label, type, or use ▲/▼)" />
        </div>
      )}
      {element.kind !== "connector" && (
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1">
          <ScrubField label="W" value={here.width} min={1} max={20000} onChange={setW} title={isMulti ? `Apply width to all ${targetElements.length} selected elements` : "Width"} />
          {square ? (
            <span className="w-6" />
          ) : (
            <IconButton title={linked ? "Proportions kept - click to change width and height separately" : "Keep proportions"} onClick={() => setLinked((l) => !l)}>
              {linked ? <IoLinkOutline size={13} className="text-teal-300" /> : <IoUnlinkOutline size={13} />}
            </IconButton>
          )}
          <ScrubField label="H" value={here.height} min={1} max={20000} onChange={setH} title={isMulti ? `Apply height to all ${targetElements.length} selected elements` : "Height"} />
        </div>
      )}
      {element.kind !== "connector" && element.kind !== "stack" && (
        <div className="grid grid-cols-2 gap-1">
          <ScrubField label="Turn" value={here.rotation} step={1} suffix="°" digits={1} onChange={(v) => set({ rotation: v })} title="Rotation, degrees clockwise - it springs to it between beats" />
          <ScrubField label="Scale" value={here.scale * 100} step={1} min={1} max={2000} suffix="%" onChange={(v) => set({ scale: v / 100 })} title="Scale about its anchor - grows or shrinks everything in it" />
        </div>
      )}
      {isMulti && multiBoxes.length >= 2 && (
        <div className="grid grid-cols-2 gap-1">
          <ScrubField
            label="Gap H"
            value={avgGap("x")}
            step={2}
            min={-500}
            max={1200}
            onChange={(g) => applyGap("x", g)}
            title="Live horizontal spacing between selected elements (left-to-right)"
          />
          <ScrubField
            label="Gap V"
            value={avgGap("y")}
            step={2}
            min={-500}
            max={1200}
            onChange={(g) => applyGap("y", g)}
            title="Live vertical spacing between selected elements (top-to-bottom)"
          />
        </div>
      )}
      {!placed && element.kind !== "connector" && (() => {
        const freeVisibleCount = scene.elements.filter(
          (e) => !e.parent && e.kind !== "stack" && e.kind !== "connector" && elementInBeat(scene, beat, e.id)?.visible
        ).length;
        return (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between rounded-md bg-white/[0.04] px-0.5">
              {(
                [
                  ["left", <MdAlignHorizontalLeft size={14} />, isMulti ? "Align selected left edges" : "Align to the stage's left edge"],
                  ["centre", <MdAlignHorizontalCenter size={14} />, isMulti ? "Align selected centers horizontally" : "Centre across the stage"],
                  ["right", <MdAlignHorizontalRight size={14} />, isMulti ? "Align selected right edges" : "Align to the stage's right edge"],
                  ["top", <MdAlignVerticalTop size={14} />, isMulti ? "Align selected top edges" : "Align to the stage's top"],
                  ["middle", <MdAlignVerticalCenter size={14} />, isMulti ? "Align selected middles vertically" : "Centre down the stage"],
                  ["bottom", <MdAlignVerticalBottom size={14} />, isMulti ? "Align selected bottom edges" : "Align to the stage's bottom"],
                ] as const
              ).map(([id, icon, title]) => (
                <IconButton key={id} title={title} onClick={() => align(id)}>
                  {icon}
                </IconButton>
              ))}
            </div>
            <div className="grid grid-cols-4 gap-1">
              <button
                type="button"
                onClick={() =>
                  onUpdate((s) =>
                    targetElements.reduce((acc, el) => {
                      const p = elementInBeat(acc, beat, el.id);
                      if (!p) return acc;
                      return setElementProps(acc, beat, el.id, {
                        x: Math.round((scene.width - p.width) / 2),
                        y: Math.round((STAGE_HEIGHT - p.height) / 2),
                      });
                    }, s)
                  )
                }
                title="Centre both horizontally & vertically on stage"
                className="h-6 rounded-md bg-white/[0.04] hover:bg-white/10 text-[10px] text-white/70 hover:text-white flex items-center justify-center gap-1 transition-colors"
              >
                <MdCenterFocusStrong size={12} />
                Centre
              </button>
              <button
                type="button"
                onClick={() => onUpdate((s) => fitElementToStage(s, beat, element.id))}
                title="Fit proportionally inside stage with breathing margin"
                className="h-6 rounded-md bg-white/[0.04] hover:bg-white/10 text-[10px] text-white/70 hover:text-white flex items-center justify-center gap-1 transition-colors"
              >
                <IoExpandOutline size={11} />
                Fit
              </button>
              <button
                type="button"
                disabled={multiBoxes.length >= 3 ? false : freeVisibleCount < 3}
                onClick={() => distributeTarget("x")}
                title={
                  multiBoxes.length >= 3
                    ? `Evenly distribute ${multiBoxes.length} selected elements horizontally`
                    : freeVisibleCount < 3
                      ? "Select or add 3+ visible elements to distribute horizontally"
                      : "Evenly distribute visible elements horizontally"
                }
                className="h-6 rounded-md bg-white/[0.04] hover:bg-white/10 text-[10px] text-white/70 hover:text-white flex items-center justify-center gap-0.5 disabled:opacity-30 disabled:pointer-events-none transition-colors"
              >
                <MdHorizontalDistribute size={12} />
                H
              </button>
              <button
                type="button"
                disabled={multiBoxes.length >= 3 ? false : freeVisibleCount < 3}
                onClick={() => distributeTarget("y")}
                title={
                  multiBoxes.length >= 3
                    ? `Evenly distribute ${multiBoxes.length} selected elements vertically`
                    : freeVisibleCount < 3
                      ? "Select or add 3+ visible elements to distribute vertically"
                      : "Evenly distribute visible elements vertically"
                }
                className="h-6 rounded-md bg-white/[0.04] hover:bg-white/10 text-[10px] text-white/70 hover:text-white flex items-center justify-center gap-0.5 disabled:opacity-30 disabled:pointer-events-none transition-colors"
              >
                <MdVerticalDistribute size={12} />
                V
              </button>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
