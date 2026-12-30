// src/editor/studio/DeliverExportPanel.tsx
//
// DaVinci Resolve–inspired Deliver Workspace Panel (mounted on `activePage === "deliver"`):
//   - Displays real Rust `briefcast-engine` delivery codec profiles (H.264, H.265 10-bit,
//     ProRes 422 / 4444 Alpha, DNxHR, AV1) + 1-click launch of Briefcast's full FFmpeg export.
//   - Pro NLE Interchange Export: OpenTimelineIO (.otio), Final Cut Pro XML (.fcpxml),
//     CMX 3600 EDL (.edl), and AAF Manifest (.json) via `engineExportInterchange`.
//   - Media Management / Project Archive consolidation planner (`engineCollectArchivePlan`).

import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  IoArchiveOutline,
  IoCheckmarkCircleOutline,
  IoCloudDownloadOutline,
  IoCopyOutline,
  IoHardwareChipOutline,
  IoRocketOutline,
  IoSwapHorizontalOutline,
} from "react-icons/io5";
import { useEditor } from "../EditorContext";
import {
  engineCollectArchivePlan,
  engineDeliverProfiles,
  engineExportInterchange,
  ticksToSeconds,
  type EngineArchivePlan,
  type EngineDeliverCodecProfile,
  type EngineGpuExportProgressEvent,
  type EngineGpuParityReport,
  type EngineInterchangeFormat,
} from "../engineClient";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import {
  getSelectedDeliverProfileId,
  setSelectedDeliverProfileId,
} from "../../utils/deliverProfileStore";

const INTERCHANGE_FORMATS: Array<{
  id: EngineInterchangeFormat;
  label: string;
  ext: string;
  target: string;
}> = [
  { id: "otio", label: "OpenTimelineIO", ext: "otio", target: "DaVinci Resolve / Nuke / Open-source NLEs" },
  { id: "fcpxml", label: "Final Cut Pro XML", ext: "fcpxml", target: "Final Cut Pro / Resolve / Premiere" },
  { id: "edl", label: "CMX 3600 EDL", ext: "edl", target: "Universal broadcast edit decision list" },
  { id: "aafManifest", label: "AAF Manifest", ext: "json", target: "Avid Media Composer / Pro Tools" },
];

function triggerTextDownload(filename: string, contents: string) {
  const blob = new Blob([contents], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DeliverExportPanel: React.FC = () => {
  const { activeFileName, editStore, engineSession, commandBus, selection } = useEditor();
  const [profiles, setProfiles] = useState<EngineDeliverCodecProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    () => getSelectedDeliverProfileId() ?? "default-mp4"
  );
  const [handleFrames, setHandleFrames] = useState<number>(24);
  const [archivePlan, setArchivePlan] = useState<EngineArchivePlan | null>(null);
  const [lastInterchange, setLastInterchange] = useState<{ format: string; content: string } | null>(null);
  const [parityReport, setParityReport] = useState<EngineGpuParityReport | null>(null);
  const [gpuExportProgress, setGpuExportProgress] = useState<EngineGpuExportProgressEvent | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeClip =
    selection?.kind === "clip"
      ? editStore.clips.find((c) => c.id === selection.primaryId) ?? editStore.clips[0] ?? null
      : editStore.clips[0] ?? null;

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void listen<EngineGpuExportProgressEvent>("gpu-export-progress", (ev) => {
        if (!alive) return;
        setGpuExportProgress(ev.payload);
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    engineDeliverProfiles()
      .then((list) => {
        if (!alive) return;
        setProfiles(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const baseName = (activeFileName ?? "briefcast_project").replace(/\.[^.]+$/, "");

  const handleInterchangeExport = async (fmt: (typeof INTERCHANGE_FORMATS)[number]) => {
    if (!engineSession.sessionId) {
      setStatus("Engine session is still initializing — try again in a second.");
      return;
    }
    setBusy(true);
    try {
      const text = await engineExportInterchange(engineSession.sessionId, fmt.id);
      setLastInterchange({ format: fmt.label, content: text });
      triggerTextDownload(`${baseName}.${fmt.ext}`, text);
      setStatus(`Exported ${fmt.label} (${baseName}.${fmt.ext}) — ${text.length.toLocaleString()} bytes.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveAnalyze = async () => {
    if (!engineSession.sessionId) {
      setStatus("Engine session is not ready yet.");
      return;
    }
    setBusy(true);
    try {
      const plan = await engineCollectArchivePlan(engineSession.sessionId, handleFrames);
      setArchivePlan(plan);
      setStatus(`Archive plan ready: ${plan.media.length} source media file(s) with ${plan.handleFrames}-frame handles.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyGpuParity = async () => {
    if (!activeClip) {
      setStatus("Open a video clip first to verify Preview ↔ Export GPU parity.");
      return;
    }
    setBusy(true);
    try {
      const sampleSec = Math.max(
        activeClip.start,
        Math.min(activeClip.end, activeClip.start + Math.min(getPlayheadOutputTime(), 1.0))
      );
      const report = await engineSession.verifyGpuParity({
        sourcePath: activeClip.sourcePath,
        timeSeconds: sampleSec,
        colorGraph: activeClip.grade?.proGraph,
      });
      if (!report) {
        setStatus("GPU parity verification requires the desktop Tauri runtime.");
        return;
      }
      setParityReport(report);
      setStatus(
        report.bitExact
          ? `Bit-exact Preview ↔ Export parity verified on ${report.backend.toUpperCase()} (${report.width}×${report.height}).`
          : `Parity verified: ${report.psnrDb.toFixed(1)} dB PSNR on ${report.backend.toUpperCase()}.`
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnifiedGpuExport = async () => {
    const clips = editStore.clips;
    if (clips.length === 0) {
      setStatus("No clips available on the timeline for GPU export.");
      return;
    }
    const chosenProfile = profiles.find((p) => p.id === selectedProfileId);
    const ext = chosenProfile?.container ?? "mp4";
    const defaultName = `${baseName}_gpu.${ext}`;
    const targetPath = await saveFileDialog({
      defaultPath: defaultName,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    }).catch(() => null);
    if (!targetPath || typeof targetPath !== "string") return;

    setBusy(true);
    setGpuExportProgress(null);
    try {
      const useMultiTrack =
        clips.length > 1 || editStore.pipOverlays.length > 0 || editStore.audioOverlays.length > 0;
      const res = useMultiTrack
        ? await engineSession.exportTimelineGpu({
            clips: clips.map((c) => ({
              sourcePath: c.sourcePath,
              start: c.start,
              end: c.end,
              speed: c.speed,
              colorGraph: c.grade?.proGraph,
              transitionInDuration: c.transitionIn?.duration,
              muted: editStore.videoAudioMuted,
              volume: editStore.videoAudioVolume,
            })),
            overlays: editStore.pipOverlays.map((p) => ({
              sourcePath: p.sourcePath,
              startTime: p.startTime,
              endTime: p.endTime,
              trimStart: p.trimStart,
              x: p.x,
              y: p.y,
              width: p.width,
              height: p.height,
              opacity: p.opacity ?? 1,
              blendMode: p.blendMode ?? "normal",
            })),
            audioOverlays: editStore.audioOverlays.map((a) => ({
              sourcePath: a.src,
              startTime: a.startTime,
              endTime: a.endTime,
              trimStart: a.trimStart,
              volume: a.volume,
              muted: a.muted,
            })),
            outputPath: targetPath,
            codec: chosenProfile?.id ?? "h264",
          })
        : await engineSession.exportClipGpu({
            sourcePath: clips[0].sourcePath,
            outputPath: targetPath,
            startSeconds: clips[0].start,
            endSeconds: clips[0].end,
            colorGraph: clips[0].grade?.proGraph,
            codec: chosenProfile?.id ?? "h264",
          });
      if (!res) {
        setStatus("Unified GPU export requires the desktop Tauri runtime.");
        return;
      }
      setStatus(
        `GPU ${useMultiTrack ? "Timeline" : "Clip"} Export complete: ${res.framesRendered} frames (${
          res.width
        }×${res.height}) via ${res.backend.toUpperCase()} · ${res.avgGpuFrameMs.toFixed(
          2
        )} ms/frame avg.`
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* Header + Primary Video Export Action */}
      <div className="flex flex-col gap-1.5">
        <div className="text-[10px] uppercase tracking-wider text-sky-300 font-semibold">
          Deliver · Render &amp; Interchange
        </div>
        <button
          type="button"
          onClick={() => {
            setSelectedDeliverProfileId(selectedProfileId);
            void commandBus.dispatch({ type: "project.export" }, "ui");
          }}
          className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow transition-colors"
        >
          <IoRocketOutline size={14} />
          {selectedProfileId === "default-mp4"
            ? "Export Video (MP4 / Render Queue)"
            : `Export Master (${profiles.find((p) => p.id === selectedProfileId)?.label ?? selectedProfileId})`}
        </button>
      </div>

      {/* Stage 3 Unified wgpu 32-Bit Float GPU Export & Parity */}
      <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-emerald-500/[0.06] ring-1 ring-emerald-400/20">
        <div className="flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
            <IoHardwareChipOutline size={12} />
            Unified GPU Engine
          </span>
          <span className="font-mono text-[9px] text-emerald-200/80 uppercase">
            {engineSession.gpuInfo?.available
              ? `${engineSession.gpuInfo.backend} · ${engineSession.gpuInfo.workingFormat}`
              : "CPU Fallback"}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={busy || !activeClip}
            onClick={() => void handleVerifyGpuParity()}
            className="py-1 px-2 rounded bg-white/[0.07] hover:bg-white/[0.13] text-[10px] font-medium text-white/90 disabled:opacity-40"
          >
            Verify Parity
          </button>
          <button
            type="button"
            disabled={busy || editStore.clips.length === 0}
            onClick={() => void handleUnifiedGpuExport()}
            className="py-1 px-2 rounded bg-emerald-600/80 hover:bg-emerald-500 text-[10px] font-semibold text-white disabled:opacity-40"
          >
            {editStore.clips.length > 1 || editStore.pipOverlays.length > 0
              ? `GPU Export (${editStore.clips.length}c)`
              : "GPU Export"}
          </button>
        </div>
        {parityReport && (
          <div className="flex items-center justify-between text-[9.5px] font-mono text-emerald-200 bg-black/40 rounded px-1.5 py-1">
            <span className="flex items-center gap-1">
              <IoCheckmarkCircleOutline size={11} />
              {parityReport.bitExact ? "Bit-Exact (∞ dB)" : `${parityReport.psnrDb.toFixed(1)} dB`}
            </span>
            <span className="text-white/60">
              {parityReport.previewMs.toFixed(1)}ms / {parityReport.exportMs.toFixed(1)}ms
            </span>
          </div>
        )}
        {gpuExportProgress && (
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center justify-between text-[9.5px] font-mono text-white/70">
              <span>
                Frame {gpuExportProgress.frame}/{gpuExportProgress.totalFrames}
              </span>
              <span>{gpuExportProgress.avgGpuFrameMs.toFixed(1)}ms/f</span>
            </div>
            <div className="w-full h-1.5 rounded bg-black/60 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-all"
                style={{ width: `${Math.min(100, Math.max(0, gpuExportProgress.progress))}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Codec / Mastering Profiles */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Mastering Codec Profiles ({profiles.length + 1})
        </span>
        <div className="flex flex-col gap-1 max-h-40 overflow-y-auto">
          <button
            type="button"
            onClick={() => {
              setSelectedProfileId("default-mp4");
              setSelectedDeliverProfileId(null);
            }}
            className={`p-1.5 rounded text-left transition-colors ${
              selectedProfileId === "default-mp4"
                ? "bg-blue-500/20 ring-1 ring-blue-400/50 text-white"
                : "bg-white/[0.04] hover:bg-white/[0.08] text-white/75"
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-medium truncate">Standard H.264 Web / Social</span>
              <span className="font-mono text-[9px] text-sky-300 uppercase shrink-0">
                .mp4 · 8-bit
              </span>
            </div>
            <div className="text-[9.5px] text-white/45 font-mono truncate">
              libx264 / HW · yuv420p · aac · Faststart
            </div>
          </button>
          {profiles
            .filter((p) => p.container === "mp4" || p.container === "mov")
            .map((p) => {
              const active = p.id === selectedProfileId;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedProfileId(p.id);
                    setSelectedDeliverProfileId(p.id);
                  }}
                  className={`p-1.5 rounded text-left transition-colors ${
                    active
                      ? "bg-blue-500/20 ring-1 ring-blue-400/50 text-white"
                      : "bg-white/[0.04] hover:bg-white/[0.08] text-white/75"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-medium truncate">{p.label}</span>
                    <span className="font-mono text-[9px] text-sky-300 uppercase shrink-0">
                      .{p.container} · {p.bitDepth}-bit
                    </span>
                  </div>
                  <div className="text-[9.5px] text-white/45 font-mono truncate">
                    {p.videoCodec} · {p.pixelFormat} · {p.audioCodec}
                    {p.supportsAlpha ? " · Alpha" : ""}
                  </div>
                </button>
              );
            })}
        </div>
      </div>

      {/* NLE Interchange Export (OTIO / FCPXML / EDL / AAF) */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          <IoSwapHorizontalOutline size={12} />
          NLE Interchange Export
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {INTERCHANGE_FORMATS.map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              disabled={busy || !engineSession.sessionId}
              title={fmt.target}
              onClick={() => void handleInterchangeExport(fmt)}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-white/[0.06] hover:bg-white/[0.12] ring-1 ring-white/10 text-[10.5px] font-medium disabled:opacity-40"
            >
              <IoCloudDownloadOutline size={12} className="text-emerald-300 shrink-0" />
              <span className="truncate">{fmt.label}</span>
            </button>
          ))}
        </div>
        {lastInterchange && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(lastInterchange.content);
              setStatus(`Copied ${lastInterchange.format} to clipboard.`);
            }}
            className="w-full py-1 rounded bg-white/5 hover:bg-white/10 text-[10px] text-white/75 flex items-center justify-center gap-1"
          >
            <IoCopyOutline size={11} />
            Copy last {lastInterchange.format} to clipboard
          </button>
        )}
      </div>

      {/* Media Management & Archive Consolidation */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/45 font-semibold">
            <IoArchiveOutline size={12} />
            Project Archive Plan
          </span>
          <select
            value={handleFrames}
            onChange={(e) => setHandleFrames(Number(e.target.value))}
            title="Trim handle frames"
            className="bg-black/60 text-white/80 text-[10px] rounded px-1 py-0.5 ring-1 ring-white/10 outline-none"
          >
            <option value={12}>12f handles</option>
            <option value={24}>24f handles</option>
            <option value={48}>48f handles</option>
          </select>
        </div>
        <button
          type="button"
          disabled={busy || !engineSession.sessionId}
          onClick={() => void handleArchiveAnalyze()}
          className="w-full py-1 rounded bg-white/10 hover:bg-white/15 text-[10.5px] text-white/85 disabled:opacity-40"
        >
          Analyze Consolidated Media
        </button>
        {archivePlan && (
          <div className="flex flex-col gap-1 max-h-28 overflow-y-auto p-1.5 rounded bg-black/40 ring-1 ring-white/10">
            {archivePlan.media.map((m) => (
              <div key={m.sourcePath} className="flex items-center justify-between gap-2 text-[10px]">
                <span className="truncate text-white/80">
                  {m.sourcePath.split(/[\\/]/).pop()}
                </span>
                <span className="font-mono text-amber-300 shrink-0">
                  {ticksToSeconds(m.minSourceInTicks).toFixed(1)}s–{ticksToSeconds(m.maxSourceOutTicks).toFixed(1)}s
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {status && <p className="text-[10px] text-emerald-300/90 leading-snug">{status}</p>}
    </div>
  );
};

export default DeliverExportPanel;
