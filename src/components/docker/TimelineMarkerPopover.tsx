// src/components/docker/TimelineMarkerPopover.tsx
//
// Extracted portal popover for editing a color-coded timeline marker and converting
// all timeline markers into YouTube / MP4 chapters.

import React from "react";
import { createPortal } from "react-dom";
import type { UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { chapterAtOutputTime } from "../../utils/videoChapters";
import { formatTimestamp } from "./timelineHelpers";

export interface TimelineMarkerPopoverProps {
  popover: { id: string; left: number; top: number };
  editStore: UseVideoEditStoreResult;
  onClose: () => void;
}

const MARKER_COLORS: Array<{ id: "sky" | "amber" | "emerald" | "rose"; label: string; dot: string }> = [
  { id: "sky", label: "Note", dot: "#38BDF8" },
  { id: "amber", label: "Hook", dot: "#FBBF24" },
  { id: "emerald", label: "B-Roll", dot: "#34D399" },
  { id: "rose", label: "Fix", dot: "#FB7185" },
];

export const TimelineMarkerPopover: React.FC<TimelineMarkerPopoverProps> = ({
  popover,
  editStore,
  onClose,
}) => {
  const marker = editStore.markers.find((m) => m.id === popover.id);
  if (!marker) return null;

  return createPortal(
    <div
      data-marker-popover
      style={{ position: "fixed", left: popover.left, top: popover.top, zIndex: 9999 }}
      className="w-60 p-2.5 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-xl ring-1 ring-white/15 text-white/90 flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-white/90">
          Marker · {formatTimestamp(marker.time)}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[10px] text-white/50 hover:text-white px-1"
        >
          ✕
        </button>
      </div>
      <input
        autoFocus
        type="text"
        value={marker.label}
        placeholder="Label (e.g. Hook, B-roll cut, Fix audio)…"
        onChange={(e) => editStore.updateMarker(marker.id, { label: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        className="w-full px-2 py-1 rounded bg-white/[0.06] border border-white/15 text-[11px] text-white placeholder-white/40 focus:outline-none focus:border-sky-400"
      />
      <div className="grid grid-cols-4 gap-1">
        {MARKER_COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => editStore.updateMarker(marker.id, { color: c.id })}
            className={`flex items-center justify-center gap-1 py-1 rounded text-[10px] transition-colors ${
              marker.color === c.id
                ? "bg-white/15 text-white ring-1 ring-white/30"
                : "bg-white/[0.04] text-white/60 hover:bg-white/10"
            }`}
          >
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.dot }} />
            <span>{c.label}</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-white/10">
        <button
          type="button"
          title="Convert all timeline markers into YouTube / MP4 chapters"
          onClick={() => {
            const converted = editStore.markers
              .map((m, idx) =>
                chapterAtOutputTime(editStore.clips, m.time, m.label.trim() || `Chapter ${idx + 1}`)
              )
              .filter((c): c is NonNullable<typeof c> => c !== null);
            if (converted.length > 0) {
              editStore.setChapters([...editStore.chapters, ...converted]);
              onClose();
            }
          }}
          className="px-2 py-1 rounded text-[10px] font-medium bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-400/30 transition-colors"
        >
          Markers → Chapters ({editStore.markers.length})
        </button>
        <button
          type="button"
          onClick={() => {
            editStore.deleteMarker(marker.id);
            onClose();
          }}
          className="px-2 py-1 rounded text-[10px] text-rose-300 hover:bg-rose-500/20 transition-colors"
        >
          Delete
        </button>
      </div>
    </div>,
    document.body
  );
};

export default TimelineMarkerPopover;
