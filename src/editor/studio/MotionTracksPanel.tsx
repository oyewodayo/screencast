// src/editor/studio/MotionTracksPanel.tsx
//
// Dedicated Motion & Object Tracking panel in StudioLeftRail ("Tools" tab):
//   - AI Neural Tracker (VitTrack 715 KB ONNX) readiness & 1-click download card
//   - "+ Track New Object" standalone reusable track creator + "Find & Hide Object / Face" launcher
//   - Project Motion Tracks list with inline rename, confidence bar, path visibility toggle,
//     1-click "Attach Selected" or "+ Text / + Blur" pinning, and delete.

import React, { useEffect, useState } from "react";
import {
  IoAddCircleOutline,
  IoCloudDownloadOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoLinkOutline,
  IoNavigateOutline,
  IoScanOutline,
  IoSparklesOutline,
  IoTextOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { MdBlurOn } from "react-icons/md";
import { useEditor } from "../EditorContext";
import {
  cancelNeuralTrackerDownload,
  downloadNeuralTracker,
  neuralTrackerStatus,
  type NeuralTrackerStatus,
} from "../../utils/motionTracking";

export const MotionTracksPanel: React.FC = () => {
  const editor = useEditor();
  const { editStore, selection, visibleMotionTrackId, setVisibleMotionTrackId } = editor;
  const tracks = editStore.motionTracks;
  const bridge = editor.motionTrackingBridgeRef.current;

  const [aiStatus, setAiStatus] = useState<NeuralTrackerStatus | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  useEffect(() => {
    let alive = true;
    neuralTrackerStatus()
      .then((s) => {
        if (alive) setAiStatus(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const handleDownloadAi = async () => {
    setDownloadError(null);
    setDownloadProgress(0);
    try {
      await downloadNeuralTracker((f) => setDownloadProgress(f));
      const next = await neuralTrackerStatus();
      setAiStatus(next);
      setDownloadProgress(null);
    } catch (err) {
      setDownloadProgress(null);
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(msg)) setDownloadError(msg);
    }
  };

  const selectedTrackable =
    selection &&
    (selection.kind === "text" ||
      selection.kind === "image" ||
      selection.kind === "blur" ||
      selection.kind === "pip" ||
      selection.kind === "adjustment")
      ? selection
      : null;

  const countAttached = (trackId: string): number => {
    let n = 0;
    for (const o of editStore.textOverlays) if (o.track?.trackId === trackId) n++;
    for (const o of editStore.imageOverlays) if (o.track?.trackId === trackId) n++;
    for (const o of editStore.blurOverlays) if (o.track?.trackId === trackId) n++;
    for (const o of editStore.pipOverlays) if (o.motionTrack?.trackId === trackId) n++;
    for (const o of editStore.adjustmentLayers) if (o.region?.track?.trackId === trackId) n++;
    return n;
  };

  return (
    <div className="p-2.5 rounded-xl bg-gradient-to-b from-emerald-950/35 to-neutral-950/60 border border-emerald-500/25 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <IoNavigateOutline size={14} className="text-emerald-300 shrink-0" />
          <span className="text-[11px] font-semibold text-emerald-100">
            BriefTrack · Motion Tracking
          </span>
        </div>
        {aiStatus?.state === "ready" && (
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/35 text-[9px] font-medium text-emerald-200 flex items-center gap-0.5">
            <IoSparklesOutline size={9} />
            BriefTrack AI
          </span>
        )}
      </div>

      {/* Primary actions */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => bridge?.startStandaloneTrack()}
          className="py-1.5 px-2 rounded-lg bg-emerald-600/30 hover:bg-emerald-600/45 border border-emerald-400/45 text-emerald-50 text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors"
        >
          <IoAddCircleOutline size={13} />
          Track Object
        </button>
        <button
          type="button"
          onClick={() => editor.toggleCanvasMode("find-hide")}
          className={`py-1.5 px-2 rounded-lg border text-[10.5px] font-medium flex items-center justify-center gap-1 transition-colors ${
            editor.isFinding
              ? "bg-amber-500/30 border-amber-400/60 text-amber-100"
              : "bg-white/[0.05] hover:bg-white/[0.1] border-white/10 text-neutral-200"
          }`}
        >
          <IoScanOutline size={13} />
          Find &amp; Hide
        </button>
      </div>

      {/* Optional 715 KB VitTrack AI neural tracker upgrade banner */}
      {aiStatus?.state === "needs-download" && (
        <div className="p-2 rounded-lg bg-purple-950/35 border border-purple-400/30 space-y-1.5">
          <div className="text-[10px] text-purple-100/90 leading-snug">
            <strong>Upgrade to BriefTrack AI</strong> — handles 3D rotation, fast motion &amp; occlusions locally.
          </div>
          {downloadProgress !== null ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-purple-200">
                <span>Downloading… {Math.round(downloadProgress * 100)}%</span>
                <button
                  type="button"
                  onClick={() => cancelNeuralTrackerDownload()}
                  className="text-neutral-400 hover:text-white underline"
                >
                  Cancel
                </button>
              </div>
              <div className="w-full h-1 rounded-full bg-white/10 overflow-hidden">
                <div
                  className="h-full bg-purple-400 transition-[width]"
                  style={{ width: `${Math.round(downloadProgress * 100)}%` }}
                />
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleDownloadAi()}
              className="w-full py-1 px-2 rounded-md bg-purple-600/35 hover:bg-purple-600/50 border border-purple-400/45 text-purple-100 text-[10.5px] font-medium flex items-center justify-center gap-1"
            >
              <IoCloudDownloadOutline size={12} />
              Enable BriefTrack AI ({aiStatus.downloadMb <= 1 ? `${aiStatus.modelKb} KB` : `${aiStatus.downloadMb} MB`})
            </button>
          )}
          {downloadError && <div className="text-[10px] text-rose-300">{downloadError}</div>}
        </div>
      )}

      {/* Saved Reusable Motion Tracks */}
      {tracks.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-[9.5px] uppercase tracking-wider text-neutral-400 font-semibold">
            Project Tracks ({tracks.length})
          </div>
          {tracks.map((track) => {
            const lockPct = Math.max(0, Math.round((1 - track.lostFraction) * 100));
            const attached = countAttached(track.id);
            const showing = visibleMotionTrackId === track.id;
            return (
              <div
                key={track.id}
                className={`p-2 rounded-lg border transition-colors space-y-1.5 ${
                  showing
                    ? "bg-emerald-950/45 border-emerald-400/50"
                    : "bg-white/[0.03] border-white/10 hover:border-white/20"
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="min-w-0 flex items-center gap-1.5 flex-1">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: track.color || "#10b981" }}
                    />
                    {editingId === track.id ? (
                      <input
                        type="text"
                        autoFocus
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter") {
                            editStore.updateMotionTrack(track.id, {
                              name: draftName.trim() || track.name,
                            });
                            setEditingId(null);
                          } else if (e.key === "Escape") {
                            setEditingId(null);
                          }
                        }}
                        onBlur={() => {
                          editStore.updateMotionTrack(track.id, {
                            name: draftName.trim() || track.name,
                          });
                          setEditingId(null);
                        }}
                        className="flex-1 min-w-0 px-1 py-0.5 rounded bg-black/60 border border-emerald-400/60 text-[10.5px] text-white outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        title="Double-click to rename track"
                        onDoubleClick={() => {
                          setEditingId(track.id);
                          setDraftName(track.name);
                        }}
                        onClick={() => setVisibleMotionTrackId(showing ? null : track.id)}
                        className="text-[11px] font-medium text-neutral-100 truncate text-left hover:text-emerald-200"
                      >
                        {track.name}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      title={showing ? "Hide path overlay" : "Show path & repair on canvas"}
                      onClick={() => setVisibleMotionTrackId(showing ? null : track.id)}
                      className={`p-1 rounded ${
                        showing
                          ? "bg-emerald-500/30 text-emerald-200"
                          : "text-neutral-400 hover:text-white hover:bg-white/10"
                      }`}
                    >
                      {showing ? <IoEyeOffOutline size={12} /> : <IoEyeOutline size={12} />}
                    </button>
                    <button
                      type="button"
                      title="Delete reusable track"
                      onClick={() => {
                        if (showing) setVisibleMotionTrackId(null);
                        editStore.deleteMotionTrack(track.id);
                      }}
                      className="p-1 rounded text-neutral-400 hover:text-rose-300 hover:bg-rose-500/15"
                    >
                      <IoTrashOutline size={12} />
                    </button>
                  </div>
                </div>

                {/* Confidence meter + meta */}
                <div className="flex items-center justify-between text-[9.5px] text-neutral-400">
                  <span>
                    {track.engine === "hybrid-vittrack" ? "BriefTrack AI" : "BriefTrack"} · {lockPct}% lock
                  </span>
                  <span>
                    {attached} pinned
                  </span>
                </div>

                {/* Quick attach / pin buttons */}
                <div className="flex items-center gap-1">
                  {selectedTrackable && (
                    <button
                      type="button"
                      onClick={() =>
                        bridge?.attachOverlayToTrack(
                          selectedTrackable.kind,
                          selectedTrackable.id,
                          track.id
                        )
                      }
                      className="flex-1 py-1 px-1.5 rounded bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-400/40 text-emerald-100 text-[10px] font-medium flex items-center justify-center gap-1"
                    >
                      <IoLinkOutline size={11} />
                      Pin Selected
                    </button>
                  )}
                  <button
                    type="button"
                    title="Create a new title pinned to this track"
                    onClick={() => bridge?.pinNewOverlayToTrack(track.id, "text")}
                    className="py-1 px-1.5 rounded bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[10px] text-neutral-200 flex items-center gap-1"
                  >
                    <IoTextOutline size={11} />
                    + Title
                  </button>
                  <button
                    type="button"
                    title="Create a new blur region pinned to this track"
                    onClick={() => bridge?.pinNewOverlayToTrack(track.id, "blur")}
                    className="py-1 px-1.5 rounded bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[10px] text-neutral-200 flex items-center gap-1"
                  >
                    <MdBlurOn size={11} />
                    + Blur
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[10px] text-neutral-400 leading-relaxed">
          Track any moving subject once, then pin titles, callouts, stickers, blurs, or PiP video layers to it.
        </p>
      )}
    </div>
  );
};

export default MotionTracksPanel;
