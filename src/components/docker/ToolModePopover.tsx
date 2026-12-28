// components/docker/ToolModePopover.tsx
//
// Pro NLE timeline tool picker: Select (V), Razor (C), and DaVinci Resolve–style
// Ripple (B), Roll (N), Slip (Y), and Slide (U) trim modes.
import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import { BsCursor } from "react-icons/bs";
import {
  IoCutOutline,
  IoSwapHorizontalOutline,
  IoResizeOutline,
  IoCodeWorkingOutline,
  IoMoveOutline,
} from "react-icons/io5";
import { useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import type { TimelineTrimMode } from "../../editor/editorTypes";

export type TimelineToolMode = TimelineTrimMode;

const TOOLS: {
  id: TimelineToolMode;
  label: string;
  shortcut: string;
  hint: string;
  icon: React.ReactNode;
}[] = [
  {
    id: "select",
    label: "Select",
    shortcut: "V",
    hint: "Select, move, reorder, and standard edge trim",
    icon: <BsCursor size={13} />,
  },
  {
    id: "razor",
    label: "Razor",
    shortcut: "C",
    hint: "Click anywhere on a clip or audio to split it",
    icon: <IoCutOutline size={14} />,
  },
  {
    id: "ripple",
    label: "Ripple Trim",
    shortcut: "B",
    hint: "Trim an edge and shift downstream clips automatically",
    icon: <IoResizeOutline size={14} />,
  },
  {
    id: "roll",
    label: "Roll Trim",
    shortcut: "N",
    hint: "Move the edit point between two adjacent clips (fixed total length)",
    icon: <IoSwapHorizontalOutline size={14} />,
  },
  {
    id: "slip",
    label: "Slip",
    shortcut: "Y",
    hint: "Shift source In/Out inside a clip without moving it on the timeline",
    icon: <IoCodeWorkingOutline size={14} />,
  },
  {
    id: "slide",
    label: "Slide",
    shortcut: "U",
    hint: "Slide a clip between neighbors, trimming adjacent edges to keep length",
    icon: <IoMoveOutline size={14} />,
  },
];

interface ToolModePopoverProps {
  mode: TimelineToolMode;
  anchor: { left: number; top: number };
  onSelect: (mode: TimelineToolMode) => void;
  onClose: () => void;
}

const ToolModePopover: React.FC<ToolModePopoverProps> = ({ mode, anchor, onSelect, onClose }) => {
  const { ref: popoverRef, position } = useClampedPopoverPosition(anchor);

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-tool-mode-popover]")) return;
      onClose();
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onClose]);

  return createPortal(
    <div
      ref={popoverRef}
      data-tool-mode-popover
      style={{ position: "fixed", left: position.left, top: position.top, zIndex: 9999 }}
      className="w-64 max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain p-1.5 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-lg ring-1 ring-white/10 text-white/90 flex flex-col gap-0.5"
    >
      {TOOLS.map((tool) => (
        <button
          key={tool.id}
          type="button"
          onClick={() => {
            onSelect(tool.id);
            onClose();
          }}
          className={`flex items-start gap-2 px-2 py-1.5 rounded text-left transition-colors ${
            mode === tool.id
              ? "text-blue-400 bg-blue-500/10"
              : "text-white/70 hover:text-white hover:bg-white/10"
          }`}
        >
          <span className="mt-0.5 shrink-0">{tool.icon}</span>
          <span className="flex-1 min-w-0 flex flex-col">
            <span className="flex items-center justify-between gap-2 text-xs font-medium">
              <span>{tool.label}</span>
              <kbd className="px-1 py-0.2 rounded bg-white/10 text-[9px] font-mono text-white/50">
                {tool.shortcut}
              </kbd>
            </span>
            <span className="text-[10px] text-white/40 leading-snug">{tool.hint}</span>
          </span>
        </button>
      ))}
    </div>,
    document.body
  );
};

export default ToolModePopover;
