// components/docker/TimelineRuler.tsx
//
// Memoized assembled-timeline ruler extracted out of VideoTimelineDocker.tsx so high-frequency
// playhead ticks and clip selection changes don't re-render hundreds of tick/beat/chapter DOM nodes.

import React from "react";
import { formatTimestamp } from "./timelineHelpers";
import type { TimelineMarker, TimelineMarkerColor } from "../../utils/videoEditTypes";

export interface TimelineChapterMark {
  id: string;
  time: number;
  label: string;
}

const MARKER_COLORS: Record<TimelineMarkerColor, { pin: string; line: string }> = {
  sky: { pin: "#38BDF8", line: "rgba(56, 189, 248, 0.75)" },
  amber: { pin: "#FBBF24", line: "rgba(251, 191, 36, 0.8)" },
  emerald: { pin: "#34D399", line: "rgba(52, 211, 153, 0.8)" },
  rose: { pin: "#FB7185", line: "rgba(251, 113, 133, 0.85)" },
};

export interface TimelineRulerProps {
  ticks: number[];
  beatTimes: number[];
  chapterMarks: TimelineChapterMark[];
  markers?: TimelineMarker[];
  pxPerSec: number;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onMarkerClick?: (marker: TimelineMarker, rect: DOMRect) => void;
}

const TimelineRuler: React.FC<TimelineRulerProps> = React.memo(
  ({ ticks, beatTimes, chapterMarks, markers = [], pxPerSec, onPointerDown, onPointerMove, onPointerUp, onMarkerClick }) => (
    <div
      className="sticky top-0 z-30 bg-neutral-950 h-6 border-b border-neutral-800 cursor-pointer touch-none select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {ticks.map((t) => (
        <div key={t} className="absolute top-0 h-full flex flex-col items-start" style={{ left: t * pxPerSec }}>
          <div className="w-px h-2 bg-neutral-700" />
          <span className="text-[10px] text-neutral-500 pl-1">{formatTimestamp(t)}</span>
        </div>
      ))}
      {beatTimes.map((t, i) => (
        <div key={`beat-${i}`} className="absolute bottom-0 w-px h-2 bg-amber-400/80 pointer-events-none" style={{ left: t * pxPerSec }} />
      ))}
      {chapterMarks.map((c) => (
        <div key={c.id} title={c.label} className="absolute top-0 h-full pointer-events-auto" style={{ left: c.time * pxPerSec }}>
          <div className="absolute top-0 bottom-0 w-px bg-violet-400/90" />
          <div
            className="absolute top-0 left-0 w-2.5 h-2 bg-violet-400/90"
            style={{ clipPath: "polygon(0 0, 100% 0, 70% 50%, 100% 100%, 0 100%)" }}
          />
        </div>
      ))}
      {markers.map((m) => {
        const palette = MARKER_COLORS[m.color] ?? MARKER_COLORS.sky;
        const tip = `${formatTimestamp(m.time)}${m.label ? ` · ${m.label}` : ""} (click to edit)`;
        return (
          <button
            key={m.id}
            type="button"
            title={tip}
            onPointerDown={(e) => {
              e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onMarkerClick?.(m, e.currentTarget.getBoundingClientRect());
            }}
            className="absolute top-0 bottom-0 -translate-x-1/2 w-3.5 flex flex-col items-center group cursor-pointer z-20"
            style={{ left: m.time * pxPerSec }}
          >
            <span
              className="w-2.5 h-2.5 mt-0.5 shadow-sm transition-transform group-hover:scale-125"
              style={{
                backgroundColor: palette.pin,
                clipPath: "polygon(0 0, 100% 0, 100% 60%, 50% 100%, 0 60%)",
              }}
            />
            <span className="w-px flex-1" style={{ backgroundColor: palette.line }} />
          </button>
        );
      })}
    </div>
  )
);

TimelineRuler.displayName = "TimelineRuler";

export default TimelineRuler;
