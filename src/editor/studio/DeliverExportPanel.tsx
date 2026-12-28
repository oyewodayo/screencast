// src/editor/studio/DeliverExportPanel.tsx
//
// DaVinci Resolve–inspired Deliver Workspace Panel (mounted on `activePage === "deliver"`):
//   - Displays real Rust `briefcast-engine` delivery codec profiles (H.264, H.265 10-bit,
//     ProRes 422 / 4444 Alpha, DNxHR, AV1) + 1-click launch of Briefcast's full FFmpeg export.
//   - Pro NLE Interchange Export: OpenTimelineIO (.otio), Final Cut Pro XML (.fcpxml),
//     CMX 3600 EDL (.edl), and AAF Manifest (.json) via `engineExportInterchange`.
//   - Media Management / Project Archive consolidation planner (`engineCollectArchivePlan`).

import React, { useEffect, useState } from "react";
import {
  IoArchiveOutline,
  IoCloudDownloadOutline,
  IoCopyOutline,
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
  type EngineInterchangeFormat,
} from "../engineClient";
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
  const { activeFileName, engineSession, commandBus } = useEditor();
  const [profiles, setProfiles] = useState<EngineDeliverCodecProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    () => getSelectedDeliverProfileId() ?? "default-mp4"
  );
  const [handleFrames, setHandleFrames] = useState<number>(24);
  const [archivePlan, setArchivePlan] = useState<EngineArchivePlan | null>(null);
  const [lastInterchange, setLastInterchange] = useState<{ format: string; content: string } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
