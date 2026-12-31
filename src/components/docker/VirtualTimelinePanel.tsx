// src/components/docker/VirtualTimelinePanel.tsx
//
// Mounted Stage 1 High-Performance Canvas N-Track Timeline Panel.
// Wraps `VirtualTimelineCanvas` with a synchronized sticky track-label rail, smooth
// horizontal/vertical scroll, Ctrl+Wheel zoom, live 60fps playhead subscription, and
// bidirectional selection back into Briefcast's EditorController / VideoTimelineDocker.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePlayheadOutputTime } from "../../utils/playheadStore";
import {
  getSmoothNativeOutputTime,
  isNativePhotoModeActive,
} from "../../editor/nativePlaybackBus";
import { sharedPlayheadClock } from "../../utils/smoothPlayheadClock";
import { computeAutoScrollLeft } from "./timelineHelpers";
import {
  buildVirtualTimelineTracks,
  type BuildVirtualTimelineInput,
} from "../../editor/studio/buildVirtualTimelineTracks";
import { VirtualTimelineCanvas } from "../../editor/studio/VirtualTimelineCanvas";
import { ENGINE_FPS, type EngineFrameRate } from "../../editor/engineClient";
import type { VirtualTimelineItem } from "../../editor/studio/virtualTimelineMath";

const RULER_HEIGHT_PX = 24;
const TRACK_GAP_PX = 4;

export interface VirtualTimelinePanelProps extends BuildVirtualTimelineInput {
  pxPerSec: number;
  onChangePxPerSec?: (next: number) => void;
  isPlaying?: boolean;
  getExactOutputTime?: () => number | null;
  autoScrollPlayhead?: boolean;
  onToggleAutoScrollPlayhead?: () => void;
  fps?: EngineFrameRate;
  dropFrame?: boolean;
  heightStyle?: React.CSSProperties;
  onSeek: (seconds: number) => void;
  onSelectClip: (clipId: string) => void;
  onSelectTextOverlay?: (id: string) => void;
  onSelectImageOverlay?: (id: string) => void;
  onSelectBlurOverlay?: (id: string) => void;
  onSelectPipOverlay?: (id: string) => void;
  onSelectAdjustment?: (id: string) => void;
  onSelectScene?: (id: string) => void;
  onSelectAudioOverlay?: (id: string) => void;
  onSwitchToStandard: () => void;
}

export const VirtualTimelinePanel: React.FC<VirtualTimelinePanelProps> = ({
  pxPerSec,
  onChangePxPerSec,
  isPlaying = false,
  getExactOutputTime,
  autoScrollPlayhead = true,
  onToggleAutoScrollPlayhead,
  fps = ENGINE_FPS.FPS_30,
  dropFrame = false,
  heightStyle,
  onSeek,
  onSelectClip,
  onSelectTextOverlay,
  onSelectImageOverlay,
  onSelectBlurOverlay,
  onSelectPipOverlay,
  onSelectAdjustment,
  onSelectScene,
  onSelectAudioOverlay,
  onSwitchToStandard,
  ...trackInput
}) => {
  const storePlayheadSec = usePlayheadOutputTime();
  const [livePlayheadSec, setLivePlayheadSec] = useState<number>(storePlayheadSec);
  const playheadSec = isPlaying ? livePlayheadSec : storePlayheadSec;
  const [scrollLeftPx, setScrollLeftPx] = useState(0);
  const [scrollTopPx, setScrollTopPx] = useState(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const viewportHostRef = useRef<HTMLDivElement | null>(null);
  const scrollLeftRef = useRef(0);
  scrollLeftRef.current = scrollLeftPx;
  const autoScrollRef = useRef(autoScrollPlayhead);
  autoScrollRef.current = autoScrollPlayhead;
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  const getExactOutRef = useRef(getExactOutputTime);
  getExactOutRef.current = getExactOutputTime;
  const storePlayheadRef = useRef(storePlayheadSec);
  storePlayheadRef.current = storePlayheadSec;

  const built = useMemo(
    () => buildVirtualTimelineTracks(trackInput),
    [
      trackInput.clips,
      trackInput.pipOverlays,
      trackInput.textOverlays,
      trackInput.imageOverlays,
      trackInput.blurOverlays,
      trackInput.adjustmentLayers,
      trackInput.scenes,
      trackInput.audioOverlays,
      trackInput.markers,
      trackInput.videoAudioMuted,
      trackInput.selectedClipIds,
      trackInput.selectedOverlayId,
      trackInput.selectedImageOverlayId,
      trackInput.selectedBlurOverlayId,
      trackInput.selectedPipOverlayId,
      trackInput.selectedAdjustmentId,
      trackInput.selectedSceneId,
      trackInput.selectedAudioOverlayId,
    ]
  );

  const totalTracksHeight = useMemo(
    () =>
      RULER_HEIGHT_PX +
      built.tracks.reduce((sum, t) => sum + t.heightPx + TRACK_GAP_PX, 12),
    [built.tracks]
  );

  const totalContentWidth = Math.max(640, Math.ceil((built.totalDurationSec + 5) * pxPerSec));
  const totalContentWidthRef = useRef(totalContentWidth);
  totalContentWidthRef.current = totalContentWidth;

  const applyHorizontalScroll = useCallback((nextLeft: number) => {
    const clamped = Math.max(0, Math.min(totalContentWidthRef.current, nextLeft));
    scrollLeftRef.current = clamped;
    setScrollLeftPx(clamped);
    if (scrollerRef.current && Math.abs(scrollerRef.current.scrollLeft - clamped) > 0.5) {
      scrollerRef.current.scrollLeft = clamped;
    }
  }, []);

  const ensurePlayheadInView = useCallback(
    (timeSec: number) => {
      if (!autoScrollRef.current) return;
      const viewW = viewportHostRef.current?.clientWidth ?? scrollerRef.current?.clientWidth ?? 0;
      if (viewW <= 0) return;
      const next = computeAutoScrollLeft({
        playheadPx: Math.max(0, timeSec) * pxPerSecRef.current,
        scrollLeft: scrollLeftRef.current,
        viewportWidth: viewW,
        scrollWidth: totalContentWidthRef.current,
      });
      if (next !== null) applyHorizontalScroll(next);
    },
    [applyHorizontalScroll]
  );

  // When paused and the playhead jumps (e.g. clicking VideoPlayer scrub bar), follow if enabled.
  const lastPausedTimeRef = useRef<number>(storePlayheadSec);
  useEffect(() => {
    if (isPlaying) {
      lastPausedTimeRef.current = storePlayheadSec;
      return;
    }
    setLivePlayheadSec(storePlayheadSec);
    if (Math.abs(storePlayheadSec - lastPausedTimeRef.current) < 1e-4) return;
    lastPausedTimeRef.current = storePlayheadSec;
    ensurePlayheadInView(storePlayheadSec);
  }, [storePlayheadSec, isPlaying, ensurePlayheadInView]);

  // Keep Compact View playhead locked to explicit scrub/clip snaps immediately.
  useEffect(() => {
    return sharedPlayheadClock.subscribe((snapped) => {
      setLivePlayheadSec(snapped);
      ensurePlayheadInView(snapped);
    });
  }, [ensurePlayheadInView]);

  // Smooth 60 fps playhead + edge auto-scroll during playback in Compact View.
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let pausedNow = false;
    sharedPlayheadClock.onPlayResume();

    const onPauseNow = () => {
      pausedNow = true;
    };
    const onPlayNow = () => {
      pausedNow = false;
      sharedPlayheadClock.onPlayResume();
    };
    window.addEventListener("briefcast:transport-pause-now", onPauseNow);
    window.addEventListener("briefcast:transport-play-now", onPlayNow);

    const tick = () => {
      if (!pausedNow) {
        const visualT = isNativePhotoModeActive()
          ? getSmoothNativeOutputTime()
          : sharedPlayheadClock.step({
              rawTime: getExactOutRef.current?.(),
              playing: true,
              duration: built.totalDurationSec,
            });
        setLivePlayheadSec(visualT);
        ensurePlayheadInView(visualT);
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("briefcast:transport-pause-now", onPauseNow);
      window.removeEventListener("briefcast:transport-play-now", onPlayNow);
    };
  }, [isPlaying, built.totalDurationSec, ensurePlayheadInView]);

  const handleToggleAutoScroll = useCallback(() => {
    const next = !autoScrollRef.current;
    onToggleAutoScrollPlayhead?.();
    if (next) {
      autoScrollRef.current = true;
      ensurePlayheadInView(playheadSec);
    }
  }, [onToggleAutoScrollPlayhead, ensurePlayheadInView, playheadSec]);

  const handleSelectItem = useCallback(
    (item: VirtualTimelineItem) => {
      if (item.trackId === "v1") {
        onSelectClip(item.id);
      } else if (item.trackId === "text") {
        onSelectTextOverlay?.(item.id);
      } else if (item.trackId === "image") {
        onSelectImageOverlay?.(item.id);
      } else if (item.trackId === "blur") {
        onSelectBlurOverlay?.(item.id);
      } else if (item.trackId === "adj") {
        onSelectAdjustment?.(item.id);
      } else if (item.trackId === "scene") {
        onSelectScene?.(item.id);
      } else if (item.trackId.startsWith("pip:")) {
        onSelectPipOverlay?.(item.id);
      } else if (item.trackId.startsWith("audio:")) {
        onSelectAudioOverlay?.(item.id);
      }
    },
    [
      onSelectClip,
      onSelectTextOverlay,
      onSelectImageOverlay,
      onSelectBlurOverlay,
      onSelectAdjustment,
      onSelectScene,
      onSelectPipOverlay,
      onSelectAudioOverlay,
    ]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey) {
        if (!onChangePxPerSec) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        const next = Math.max(4, Math.min(400, pxPerSec * factor));
        onChangePxPerSec(next);
        return;
      }
      if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
        const delta = Math.abs(e.deltaX) > 0 ? e.deltaX : e.deltaY;
        applyHorizontalScroll(scrollLeftRef.current + delta);
      }
    },
    [onChangePxPerSec, pxPerSec, applyHorizontalScroll]
  );

  return (
    <div
      data-virtual-timeline-panel
      className="flex-1 min-w-0 flex flex-col bg-[#0a0a0c] select-none overflow-hidden"
      style={heightStyle}
      onWheel={handleWheel}
    >
      {/* Compact Timeline Header Strip */}
      <div className="h-6 shrink-0 px-2.5 bg-neutral-900/90 border-b border-white/10 flex items-center justify-between text-[10px] text-white/70">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            Compact View
          </span>
          <span className="text-white/45 font-mono tabular-nums">
            {built.tracks.length} tracks · {built.totalItemCount} items ·{" "}
            {built.totalDurationSec.toFixed(1)}s
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {onChangePxPerSec && (
            <>
              <button
                type="button"
                onClick={() => onChangePxPerSec(Math.max(4, pxPerSec / 1.35))}
                className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 text-white/75"
                title="Zoom Out (Ctrl+Wheel)"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => onChangePxPerSec(Math.min(400, pxPerSec * 1.35))}
                className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 text-white/75"
                title="Zoom In (Ctrl+Wheel)"
              >
                +
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onSwitchToStandard}
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-white/85 font-medium"
            title="Switch back to Standard interactive DOM timeline"
          >
            Standard View
          </button>
        </div>
      </div>

      {/* Main Split: Sticky Track Labels + Frustum-Culled Canvas */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Track Label Gutter */}
        <div className="w-16 shrink-0 border-r border-white/10 bg-[#111216] overflow-hidden relative">
          <div
            className="h-6 border-b border-white/10 px-1.5 flex items-center text-[9px] uppercase tracking-wider text-white/40 font-mono"
            style={{ height: RULER_HEIGHT_PX }}
          >
            Tracks
          </div>
          <div
            className="relative"
            style={{ transform: `translateY(${-scrollTopPx}px)` }}
          >
            {built.tracks.map((tr) => (
              <div
                key={tr.id}
                style={{ height: tr.heightPx, marginBottom: TRACK_GAP_PX }}
                className={`px-1.5 flex items-center justify-between text-[10px] font-medium border-b border-white/5 ${
                  tr.kind === "audio" ? "text-emerald-300/80 bg-[#0d1413]" : "text-white/75 bg-[#121318]"
                }`}
              >
                <span className="truncate">{tr.name}</span>
                <span className="text-[9px] text-white/35 font-mono">{tr.items.length}</span>
              </div>
            ))}
          </div>
        </div>

        {/* High-DPI Virtualized Canvas Viewport */}
        <div className="flex-1 min-w-0 min-h-0 relative flex flex-col">
          <div ref={viewportHostRef} className="flex-1 min-h-0 relative">
            <VirtualTimelineCanvas
              tracks={built.tracks}
              markers={built.markers}
              playheadSec={playheadSec}
              pxPerSec={pxPerSec}
              scrollLeftPx={scrollLeftPx}
              scrollTopPx={scrollTopPx}
              fps={fps}
              dropFrame={dropFrame}
              onSeek={onSeek}
              onSelectItem={handleSelectItem}
            />

            {/* Far-right timestamp ruler playhead auto-scroll toggle */}
            {onToggleAutoScrollPlayhead && (
              <div
                style={{ height: RULER_HEIGHT_PX }}
                className="pointer-events-none absolute top-0 right-0 z-30 flex items-center pl-4 pr-1.5 bg-gradient-to-l from-[#16161b] via-[#16161b]/95 to-transparent"
              >
                <button
                  type="button"
                  onClick={handleToggleAutoScroll}
                  aria-pressed={autoScrollPlayhead}
                  aria-label={
                    autoScrollPlayhead
                      ? "Disable timeline auto-scroll with playhead"
                      : "Enable timeline auto-scroll with playhead"
                  }
                  title={
                    autoScrollPlayhead
                      ? "Follow playhead: ON — timeline scrolls automatically at the edge (click to disable)"
                      : "Follow playhead: OFF — click to scroll timeline automatically with the playhead"
                  }
                  className={`pointer-events-auto flex items-center justify-center w-5 h-[18px] rounded transition-colors ${
                    autoScrollPlayhead
                      ? "bg-blue-500/20 text-blue-400 hover:bg-blue-500/30 ring-1 ring-blue-400/45"
                      : "text-neutral-500 hover:text-neutral-200 hover:bg-neutral-800/90 ring-1 ring-white/10"
                  }`}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="4" y1="2.5" x2="4" y2="13.5" />
                    <polygon points="2.2,2.5 5.8,2.5 4,4.8" fill="currentColor" stroke="none" />
                    <path d="M7.5 8h5.5" />
                    <path d="M10.5 5.3L13.2 8l-2.7 2.7" />
                  </svg>
                </button>
              </div>
            )}
          </div>

          {/* Lightweight native horizontal scrollbar driving `scrollLeftPx` */}
          <div
            ref={scrollerRef}
            onScroll={(e) => setScrollLeftPx(e.currentTarget.scrollLeft)}
            className="h-3 shrink-0 overflow-x-auto overflow-y-hidden bg-neutral-950 border-t border-white/10"
          >
            <div style={{ width: totalContentWidth, height: 1 }} />
          </div>
        </div>

        {/* Vertical scrollbar when tracks exceed viewport height */}
        {totalTracksHeight > 180 && (
          <div
            onScroll={(e) => setScrollTopPx(e.currentTarget.scrollTop)}
            className="w-3 shrink-0 overflow-y-auto overflow-x-hidden bg-neutral-950 border-l border-white/10"
          >
            <div style={{ height: totalTracksHeight, width: 1 }} />
          </div>
        )}
      </div>
    </div>
  );
};

export default VirtualTimelinePanel;
