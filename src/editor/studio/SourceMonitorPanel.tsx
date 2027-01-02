// src/editor/studio/SourceMonitorPanel.tsx
//
// Dual-Monitor Source Viewer for 3-point editing (DaVinci Resolve Edit Page).
// Lets the editor load any clip from the Project Media Bin or current timeline,
// scrub with SMPTE source timecode, mark In (I) / Out (O) points, and perform
// 3-point Insert, Overwrite, or Replace edits into `briefcast-engine`.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  IoClose,
  IoPlay,
  IoPause,
  IoEnterOutline,
  IoLayersOutline,
  IoSwapHorizontalOutline,
} from "react-icons/io5";
import { clipOutputDuration, outputOffsetToSource } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import { useEditor } from "../EditorContext";
import {
  formatSmpteTicks,
  secondsToTicks,
  type EngineThreePointMode,
} from "../engineClient";

export const SourceMonitorPanel: React.FC = () => {
  const { editStore, layout, toggleDualMonitor, engineSession } = useEditor();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const candidates = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ path: string; name: string }> = [];
    for (const a of editStore.projectAssets) {
      if (a.kind === "video" && !seen.has(a.path)) {
        seen.add(a.path);
        out.push({ path: a.path, name: a.name });
      }
    }
    for (const c of editStore.clips) {
      if (!seen.has(c.sourcePath)) {
        seen.add(c.sourcePath);
        out.push({
          path: c.sourcePath,
          name: c.sourcePath.split(/[\\/]/).pop() ?? c.sourcePath,
        });
      }
    }
    return out;
  }, [editStore.projectAssets, editStore.clips]);

  const activeSourcePath = engineSession.sourceMonitorPath ?? candidates[0]?.path ?? null;
  const mediaUrl = useMemo(
    () => (activeSourcePath ? convertFileSrc(activeSourcePath) : null),
    [activeSourcePath]
  );

  const [sourceTime, setSourceTime] = useState(0);
  const [sourceDuration, setSourceDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [inSec, setInSec] = useState<number>(0);
  const [outSec, setOutSec] = useState<number | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    setSourceTime(0);
    setInSec(0);
    setOutSec(null);
    setIsPlaying(false);
  }, [activeSourcePath]);

  const effectiveOut = outSec ?? sourceDuration;

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const runThreePoint = async (mode: EngineThreePointMode) => {
    if (!activeSourcePath) return;
    const timelineInSec = getPlayheadOutputTime();
    const sliceStart = Math.max(0, inSec);
    const sliceEnd = Math.max(sliceStart + 0.15, effectiveOut);
    const actualSpan = sliceEnd - sliceStart;

    // Authoritative path: execute 3-point edit directly in Rust `briefcast-engine` (WAL + rational
    // ticks) and project the resulting timeline back into `editStore` in one atomic round-trip.
    const projected = await engineSession.dispatchAuthoritative(
      {
        type: "threePointEdit",
        mode,
        trackId: "v1",
        sourcePath: activeSourcePath,
        sourceInTicks: secondsToTicks(sliceStart),
        durationTicks: secondsToTicks(actualSpan),
        timelineInTicks: secondsToTicks(timelineInSec),
      },
      { undoLabel: mode === "replace" ? "replace-clip" : "insert" }
    );

    // Non-Tauri browser/preview fallback when Rust engine IPC isn't available.
    if (!projected) {
      if (mode === "insert") {
        let cursor = 0;
        let insertIdx = editStore.clips.length;
        for (let i = 0; i < editStore.clips.length; i++) {
          const c = editStore.clips[i];
          const dur = clipOutputDuration(c);
          if (timelineInSec < cursor + dur - 0.05) {
            if (timelineInSec > cursor + 0.05) {
              const splitSource = outputOffsetToSource(c, timelineInSec - cursor);
              editStore.splitAt(i, splitSource);
              insertIdx = i + 1;
            } else {
              insertIdx = i;
            }
            break;
          }
          cursor += dur;
        }
        editStore.insertClipSliceAt(activeSourcePath, sliceStart, sliceEnd, insertIdx);
      } else if (mode === "overwrite") {
        editStore.overwriteClipSliceAt(activeSourcePath, sliceStart, sliceEnd, timelineInSec);
      } else if (mode === "replace") {
        let cursor = 0;
        let targetClip = editStore.clips[editStore.clips.length - 1];
        for (const c of editStore.clips) {
          const dur = clipOutputDuration(c);
          if (timelineInSec <= cursor + dur + 1e-3) {
            targetClip = c;
            break;
          }
          cursor += dur;
        }
        if (targetClip) {
          editStore.replaceClipSliceAt(targetClip.id, activeSourcePath, sliceStart, sliceEnd);
        } else {
          editStore.insertClipSliceAt(activeSourcePath, sliceStart, sliceEnd, 0);
        }
      }
    }

    setStatusMsg(
      `${mode.toUpperCase()} ${actualSpan.toFixed(2)}s @ ${formatSmpteTicks(
        secondsToTicks(timelineInSec),
        engineSession.fps,
        layout.dropFrameTimecode
      )}`
    );
    window.setTimeout(() => setStatusMsg(null), 2200);
  };

  return (
    <div
      data-editor-pane="source-monitor"
      className="flex-1 min-w-0 min-h-0 flex flex-col bg-neutral-950 border-r border-white/10 overflow-hidden"
    >
      {/* Header */}
      <div className="h-7 shrink-0 px-2 border-b border-white/10 flex items-center justify-between gap-2 text-[11px] text-white/80">
        <div className="flex items-center gap-2 min-w-0">
          <span className="uppercase tracking-wider text-[10px] font-semibold text-emerald-300 shrink-0">
            Source
          </span>
          <select
            value={activeSourcePath ?? ""}
            onChange={(e) => engineSession.setSourceMonitorPath(e.target.value || null)}
            className="bg-black/60 text-white/85 text-[11px] rounded px-1.5 py-0.5 ring-1 ring-white/10 max-w-[180px] truncate outline-none"
          >
            {candidates.length === 0 && <option value="">No media loaded</option>}
            {candidates.map((c) => (
              <option key={c.path} value={c.path}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono text-[10px] text-emerald-300/90 tabular-nums">
            {formatSmpteTicks(
              secondsToTicks(sourceTime),
              engineSession.fps,
              layout.dropFrameTimecode
            )}
          </span>
          <button
            type="button"
            onClick={toggleDualMonitor}
            title="Close Source Monitor"
            className="p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white"
          >
            <IoClose size={13} />
          </button>
        </div>
      </div>

      {/* Picture */}
      <div className="flex-1 min-h-0 relative flex items-center justify-center bg-black overflow-hidden">
        {mediaUrl ? (
          <video
            ref={videoRef}
            src={mediaUrl}
            onTimeUpdate={(e) => setSourceTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => setSourceDuration(e.currentTarget.duration || 0)}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onClick={togglePlay}
            className="max-w-full max-h-full object-contain cursor-pointer"
          />
        ) : (
          <span className="text-xs text-white/40">Select a clip from Media Bin</span>
        )}
        {statusMsg && (
          <div className="absolute bottom-2 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded bg-black/80 ring-1 ring-emerald-400/40 text-[10px] font-mono text-emerald-300">
            {statusMsg}
          </div>
        )}
      </div>

      {/* Scrub bar + In/Out + 3-point Edit actions */}
      <div className="shrink-0 px-2 py-1.5 bg-neutral-900/80 border-t border-white/10 flex flex-col gap-1.5">
        <input
          type="range"
          min={0}
          max={Math.max(0.01, sourceDuration)}
          step={0.01}
          value={Math.min(sourceTime, sourceDuration || 0)}
          onChange={(e) => {
            const t = parseFloat(e.target.value);
            setSourceTime(t);
            if (videoRef.current) videoRef.current.currentTime = t;
          }}
          className="w-full h-1 accent-emerald-400 cursor-pointer"
        />

        <div className="flex items-center justify-between gap-1 text-[10px]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={togglePlay}
              className="p-1 rounded bg-white/10 hover:bg-white/20 text-white"
              title="Play / Pause Source"
            >
              {isPlaying ? <IoPause size={11} /> : <IoPlay size={11} />}
            </button>
            <button
              type="button"
              onClick={() => setInSec(sourceTime)}
              title="Mark In (I)"
              className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 font-mono text-white/80"
            >
              In {inSec.toFixed(1)}s
            </button>
            <button
              type="button"
              onClick={() => setOutSec(Math.max(inSec + 0.1, sourceTime))}
              title="Mark Out (O)"
              className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 font-mono text-white/80"
            >
              Out {effectiveOut.toFixed(1)}s
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!activeSourcePath}
              onClick={() => void runThreePoint("insert")}
              title="3-Point Insert (ripples timeline downstream)"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 disabled:opacity-40"
            >
              <IoEnterOutline size={11} />
              Insert
            </button>
            <button
              type="button"
              disabled={!activeSourcePath}
              onClick={() => void runThreePoint("overwrite")}
              title="3-Point Overwrite (preserves timeline length)"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 disabled:opacity-40"
            >
              <IoLayersOutline size={11} />
              Overwrite
            </button>
            <button
              type="button"
              disabled={!activeSourcePath}
              onClick={() => void runThreePoint("replace")}
              title="3-Point Replace clip under playhead"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 disabled:opacity-40"
            >
              <IoSwapHorizontalOutline size={11} />
              Replace
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SourceMonitorPanel;
