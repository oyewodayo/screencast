// src/editor/studio/MotionTrackInspectorSection.tsx
//
// Contextual Motion & Object Tracking section embedded directly inside StudioRightInspector for
// Text, Image/Sticker, Blur, PiP, and Adjustment layers:
//   - 1-click "Track Object on Video" (opens canvas TrackTargetPicker)
//   - Attach to any existing reusable MotionTrackAsset in the project
//   - Live Follow Scale, Follow Rotation, and Smoothing controls (re-bakes instantly, 0 ffmpeg!)
//   - Toggle canvas path visualization & mid-track drag-to-repair overlay
//   - Re-track or Detach cleanly

import React from "react";
import {
  IoEyeOffOutline,
  IoEyeOutline,
  IoLinkOutline,
  IoNavigateOutline,
  IoRefreshOutline,
  IoSparklesOutline,
  IoTrashOutline,
  IoWarningOutline,
} from "react-icons/io5";
import { useEditor } from "../EditorContext";
import type { TrackableOverlayKind } from "../useEditorController";
import type { OverlayTrackInfo } from "../../utils/videoEditTypes";

interface Props {
  kind: TrackableOverlayKind;
  overlayId: string;
  track?: OverlayTrackInfo;
  supportsScale?: boolean;
  supportsRotation?: boolean;
  /** Optional hint when e.g. Adjustment Layer has no region yet. */
  disabledReason?: string;
}

export const MotionTrackInspectorSection: React.FC<Props> = ({
  kind,
  overlayId,
  track,
  supportsScale = true,
  supportsRotation = true,
  disabledReason,
}) => {
  const editor = useEditor();
  const tracks = editor.editStore.motionTracks;
  const bridge = editor.motionTrackingBridgeRef.current;

  const linkedAsset = track?.trackId ? tracks.find((t) => t.id === track.trackId) : undefined;
  const isShowingPath = !!linkedAsset && editor.visibleMotionTrackId === linkedAsset.id;
  const lostPct = track ? Math.round(track.lostFraction * 100) : 0;
  const lockPct = Math.max(0, 100 - lostPct);
  const smoothing = track?.smoothing ?? linkedAsset?.smoothing ?? 0.38;

  return (
    <div className="pt-2.5 border-t border-white/10 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300/90 flex items-center gap-1">
          <IoNavigateOutline size={12} />
          Motion Tracking
        </span>
        {track && (
          <span
            className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium flex items-center gap-1 ${
              lostPct > 15
                ? "bg-amber-500/20 text-amber-200 border border-amber-400/35"
                : "bg-emerald-500/20 text-emerald-200 border border-emerald-400/35"
            }`}
          >
            {track.engine === "hybrid-vittrack" && <IoSparklesOutline size={10} />}
            {lockPct}% lock
          </span>
        )}
      </div>

      {disabledReason ? (
        <p className="text-[10.5px] text-neutral-400 leading-relaxed">{disabledReason}</p>
      ) : !track ? (
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => bridge?.startOverlayTrack(kind, overlayId)}
            className="w-full py-1.5 px-2.5 rounded-lg bg-emerald-600/25 hover:bg-emerald-600/35 border border-emerald-400/45 text-emerald-100 text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
          >
            <IoNavigateOutline size={13} />
            Track Object on Video
          </button>

          {tracks.length > 0 && (
            <div className="flex items-center gap-1.5">
              <IoLinkOutline size={12} className="text-neutral-400 shrink-0" />
              <select
                value=""
                onChange={(e) => {
                  const trackId = e.target.value;
                  if (trackId) bridge?.attachOverlayToTrack(kind, overlayId, trackId);
                }}
                className="flex-1 min-w-0 px-2 py-1 rounded-md bg-white/[0.05] border border-white/10 text-[10.5px] text-neutral-200 outline-none focus:border-emerald-400"
              >
                <option value="" className="bg-neutral-900">
                  Attach to existing track…
                </option>
                {tracks.map((t) => (
                  <option key={t.id} value={t.id} className="bg-neutral-900">
                    {t.name} ({Math.round((1 - t.lostFraction) * 100)}% lock)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2 p-2 rounded-lg bg-white/[0.03] border border-white/10">
          {/* Linked track header & engine info */}
          <div className="flex items-center justify-between gap-1.5">
            <div className="min-w-0 flex items-center gap-1.5">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: linkedAsset?.color ?? "#10b981" }}
              />
              <span className="text-[11px] font-medium text-neutral-100 truncate">
                {linkedAsset?.name ?? "Pinned Motion"}
              </span>
            </div>
            <span className="text-[9.5px] text-neutral-400 shrink-0">
              {track.engine === "hybrid-vittrack" ? "BriefTrack AI" : "BriefTrack"}
            </span>
          </div>

          {lostPct > 15 && (
            <div className="flex items-start gap-1.5 px-2 py-1 rounded bg-amber-500/12 border border-amber-400/30 text-[10px] text-amber-200 leading-snug">
              <IoWarningOutline size={13} className="shrink-0 mt-0.5" />
              <span>
                Target occluded {lostPct}% of span. Show path to drag &amp; repair drifted frames.
              </span>
            </div>
          )}

          {/* Live Scale & Rotation follow toggles */}
          {(supportsScale || supportsRotation) && (
            <div className="grid grid-cols-2 gap-1.5">
              {supportsScale && (
                <button
                  type="button"
                  onClick={() =>
                    bridge?.updateOverlayTrackOptions(kind, overlayId, {
                      followScale: !track.followScale,
                    })
                  }
                  className={`py-1 px-2 rounded-md border text-[10.5px] font-medium transition-colors ${
                    track.followScale
                      ? "bg-emerald-600/25 border-emerald-400/55 text-emerald-100"
                      : "bg-white/[0.04] border-white/10 text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Follow Scale: {track.followScale ? "On" : "Off"}
                </button>
              )}
              {supportsRotation && (
                <button
                  type="button"
                  onClick={() =>
                    bridge?.updateOverlayTrackOptions(kind, overlayId, {
                      followRotation: !track.followRotation,
                    })
                  }
                  className={`py-1 px-2 rounded-md border text-[10.5px] font-medium transition-colors ${
                    track.followRotation
                      ? "bg-emerald-600/25 border-emerald-400/55 text-emerald-100"
                      : "bg-white/[0.04] border-white/10 text-neutral-400 hover:text-neutral-200"
                  }`}
                >
                  Rotation: {track.followRotation ? "On" : "Off"}
                </button>
              )}
            </div>
          )}

          {/* Live smoothing slider (instant lossless re-bake from stored samples) */}
          {linkedAsset && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-neutral-400">
                <span>Path Smoothing</span>
                <span className="font-mono text-neutral-200">{Math.round(smoothing * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={smoothing}
                onChange={(e) =>
                  bridge?.updateOverlayTrackOptions(kind, overlayId, {
                    smoothing: parseFloat(e.target.value),
                  })
                }
                className="w-full h-1.5 accent-emerald-500 bg-white/10 rounded-lg cursor-pointer"
              />
            </div>
          )}

          {/* Switch attached track if multiple exist */}
          {tracks.length > 1 && (
            <select
              value={track.trackId ?? ""}
              onChange={(e) => {
                if (e.target.value) bridge?.attachOverlayToTrack(kind, overlayId, e.target.value);
              }}
              className="w-full px-2 py-1 rounded-md bg-white/[0.05] border border-white/10 text-[10.5px] text-neutral-200 outline-none"
            >
              {tracks.map((t) => (
                <option key={t.id} value={t.id} className="bg-neutral-900">
                  Track: {t.name}
                </option>
              ))}
            </select>
          )}

          {/* Action row: Show Path & Repair / Re-track / Detach */}
          <div className="flex items-center gap-1.5 pt-0.5">
            {linkedAsset && (
              <button
                type="button"
                onClick={() =>
                  editor.setVisibleMotionTrackId(isShowingPath ? null : linkedAsset.id)
                }
                className={`flex-1 py-1 px-2 rounded-md border text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors ${
                  isShowingPath
                    ? "bg-emerald-500/25 border-emerald-400/60 text-emerald-100"
                    : "bg-white/[0.05] hover:bg-white/[0.1] border-white/10 text-neutral-200"
                }`}
              >
                {isShowingPath ? <IoEyeOffOutline size={12} /> : <IoEyeOutline size={12} />}
                {isShowingPath ? "Hide Path" : "Path & Repair"}
              </button>
            )}
            <button
              type="button"
              onClick={() => bridge?.startOverlayTrack(kind, overlayId)}
              title="Pick a new target box and re-track"
              className="py-1 px-2 rounded-md bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200 flex items-center gap-1"
            >
              <IoRefreshOutline size={12} />
              Re-track
            </button>
            <button
              type="button"
              onClick={() => bridge?.clearOverlayTrack(kind, overlayId)}
              title="Detach motion track and remove tracked keyframes"
              className="p-1 rounded-md bg-white/[0.04] hover:bg-rose-500/20 border border-white/10 hover:border-rose-400/40 text-neutral-400 hover:text-rose-200"
            >
              <IoTrashOutline size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default MotionTrackInspectorSection;
