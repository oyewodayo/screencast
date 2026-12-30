// src/components/docker/VirtualTimelinePanel.tsx
//
// Mounted Stage 1 High-Performance Canvas N-Track Timeline Panel.
// Wraps `VirtualTimelineCanvas` with a synchronized sticky track-label rail, smooth
// horizontal/vertical scroll, Ctrl+Wheel zoom, live 60fps playhead subscription, and
// bidirectional selection back into Briefcast's EditorController / VideoTimelineDocker.

import React, { useCallback, useMemo, useRef, useState } from "react";
import { usePlayheadOutputTime } from "../../utils/playheadStore";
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
  const playheadSec = usePlayheadOutputTime();
  const [scrollLeftPx, setScrollLeftPx] = useState(0);
  const [scrollTopPx, setScrollTopPx] = useState(0);
  const scrollerRef = useRef<HTMLDivElement | null>(null);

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
        setScrollLeftPx((prev) => Math.max(0, Math.min(totalContentWidth, prev + delta)));
      }
    },
    [onChangePxPerSec, pxPerSec, totalContentWidth]
  );

  return (
    <div
      data-virtual-timeline-panel
      className="flex-1 min-w-0 flex flex-col bg-[#0a0a0c] select-none overflow-hidden"
      style={heightStyle}
      onWheel={handleWheel}
    >
      {/* Compact Canvas Mode Header Strip */}
      <div className="h-6 shrink-0 px-2.5 bg-neutral-900/90 border-b border-white/10 flex items-center justify-between text-[10px] text-white/70">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            Canvas 60fps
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
          <div className="flex-1 min-h-0 relative">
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
