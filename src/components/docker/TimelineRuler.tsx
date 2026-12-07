// components/docker/TimelineRuler.tsx
//
// Memoized assembled-timeline ruler extracted out of VideoTimelineDocker.tsx so high-frequency
// playhead ticks and clip selection changes don't re-render hundreds of tick/beat/chapter DOM nodes.

import React from "react";
import { formatTimestamp } from "./timelineHelpers";

export interface TimelineChapterMark {
  id: string;
  time: number;
  label: string;
}

export interface TimelineRulerProps {
  ticks: number[];
  beatTimes: number[];
  chapterMarks: TimelineChapterMark[];
  pxPerSec: number;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
}

const TimelineRuler: React.FC<TimelineRulerProps> = React.memo(
  ({ ticks, beatTimes, chapterMarks, pxPerSec, onPointerDown, onPointerMove }) => (
    <div
      className="sticky top-0 z-30 bg-neutral-950 h-6 border-b border-neutral-800 cursor-pointer"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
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
    </div>
  )
);

TimelineRuler.displayName = "TimelineRuler";

export default TimelineRuler;
