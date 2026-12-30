// src/editor/studio/WorkspacePageBar.tsx
//
// DaVinci Resolve–style workspace page switcher bar (Media · Edit · Motion · Color · Audio · Deliver)
// paired with a live SMPTE timecode readout, J/K/L shuttle HUD, playback proxy resolution toggle
// (Full / 1/2 / 1/4), Dual Source Monitor toggle, and briefcast-engine session badge.

import React from "react";
import {
  IoAlbumsOutline,
  IoColorPaletteOutline,
  IoFilmOutline,
  IoMusicalNotesOutline,
  IoRocketOutline,
  IoSparklesOutline,
  IoDesktopOutline,
  IoPlayBackOutline,
  IoPauseOutline,
  IoPlayForwardOutline,
} from "react-icons/io5";
import { usePlayheadOutputTime } from "../../utils/playheadStore";
import { useEditor } from "../EditorContext";
import { formatSmpteTicks, secondsToTicks } from "../engineClient";
import type { EditorWorkspacePage, PlaybackResolution } from "../editorTypes";

const PAGES: Array<{
  id: EditorWorkspacePage;
  label: string;
  hint: string;
  icon: React.ReactNode;
}> = [
  { id: "media", label: "Media", hint: "Media Pool, bins & ingest", icon: <IoAlbumsOutline size={13} /> },
  { id: "edit", label: "Edit", hint: "Multitrack timeline, trim & 3-point editing", icon: <IoFilmOutline size={13} /> },
  { id: "motion", label: "Motion", hint: "Scenes, keyframes, masks & tracking", icon: <IoSparklesOutline size={13} /> },
  { id: "color", label: "Color", hint: "Color grading, LUTs & scopes", icon: <IoColorPaletteOutline size={13} /> },
  { id: "audio", label: "Audio", hint: "Fairlight mixer, EQ, dynamics & voice", icon: <IoMusicalNotesOutline size={13} /> },
  { id: "deliver", label: "Deliver", hint: "Export formats, codecs & publish packs", icon: <IoRocketOutline size={13} /> },
];

const RESOLUTIONS: Array<{ id: PlaybackResolution; label: string }> = [
  { id: "full", label: "Full" },
  { id: "half", label: "1/2" },
  { id: "quarter", label: "1/4" },
];

export const WorkspacePageBar: React.FC = () => {
  const {
    layout,
    setActivePage,
    setPlaybackResolution,
    toggleDualMonitor,
    toggleDropFrameTimecode,
    engineSession,
    commandBus,
  } = useEditor();

  const playheadSec = usePlayheadOutputTime();

  const smpte = formatSmpteTicks(
    secondsToTicks(playheadSec),
    engineSession.fps,
    layout.dropFrameTimecode
  );
  const shuttleSpeed = engineSession.playback.speed;

  return (
    <div
      data-editor-workspace-bar
      className="h-8 shrink-0 px-2.5 bg-neutral-950 border-t border-white/10 flex items-center justify-between gap-2 select-none text-[11px] text-white/75"
    >
      {/* Left: Live SMPTE Timecode + J/K/L Shuttle controls */}
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={toggleDropFrameTimecode}
          title={`SMPTE Timecode (${layout.dropFrameTimecode ? "Drop-Frame" : "Non-Drop-Frame"}) — click to toggle`}
          className="px-2 py-0.5 rounded bg-black/70 ring-1 ring-white/10 font-mono text-[11px] tracking-wider text-amber-300 hover:ring-amber-400/50 tabular-nums"
        >
          {smpte}
        </button>

        <div className="hidden sm:flex items-center gap-0.5 bg-white/5 rounded p-0.5 ring-1 ring-white/10">
          <button
            type="button"
            title="Shuttle Reverse (J)"
            onClick={() => {
              void engineSession.shuttle("reverse");
              void commandBus.dispatch({ type: "transport.shuttle", direction: "reverse" }, "ui");
            }}
            className="p-1 rounded hover:bg-white/10 text-white/70 hover:text-white"
          >
            <IoPlayBackOutline size={11} />
          </button>
          <button
            type="button"
            title="Shuttle Stop (K)"
            onClick={() => {
              void engineSession.shuttle("stop");
              void commandBus.dispatch({ type: "transport.shuttle", direction: "stop" }, "ui");
            }}
            className="p-1 rounded hover:bg-white/10 text-white/70 hover:text-white"
          >
            <IoPauseOutline size={11} />
          </button>
          <button
            type="button"
            title="Shuttle Forward (L)"
            onClick={() => {
              void engineSession.shuttle("forward");
              void commandBus.dispatch({ type: "transport.shuttle", direction: "forward" }, "ui");
            }}
            className="p-1 rounded hover:bg-white/10 text-white/70 hover:text-white"
          >
            <IoPlayForwardOutline size={11} />
          </button>
          {Math.abs(shuttleSpeed) > 0 && (
            <span className="px-1.5 font-mono text-[10px] text-sky-300 tabular-nums">
              {shuttleSpeed > 0 ? `+${shuttleSpeed}x` : `${shuttleSpeed}x`}
            </span>
          )}
        </div>
      </div>

      {/* Center: DaVinci Resolve–style Workspace Page Switcher */}
      <nav aria-label="Workspace pages" className="flex items-center gap-0.5">
        {PAGES.map((page) => {
          const active = layout.activePage === page.id;
          return (
            <button
              key={page.id}
              type="button"
              title={page.hint}
              onClick={() => setActivePage(page.id)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                active
                  ? "bg-blue-500/20 text-blue-300 ring-1 ring-blue-400/40"
                  : "text-white/55 hover:text-white/90 hover:bg-white/5"
              }`}
            >
              {page.icon}
              <span className="hidden md:inline">{page.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Dual Monitor toggle, Playback Resolution scale & Rust Engine badge */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={toggleDualMonitor}
          title="Toggle Dual Source / Program Monitors for 3-point editing"
          className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
            layout.dualMonitorOpen
              ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
              : "bg-white/5 text-white/60 hover:text-white hover:bg-white/10"
          }`}
        >
          <IoDesktopOutline size={12} />
          <span className="hidden lg:inline">Dual</span>
        </button>

        <div
          title="Timeline Playback Proxy Resolution"
          className="flex items-center rounded bg-white/5 ring-1 ring-white/10 p-0.5"
        >
          {RESOLUTIONS.map((res) => (
            <button
              key={res.id}
              type="button"
              onClick={() => setPlaybackResolution(res.id)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                layout.playbackResolution === res.id
                  ? "bg-white/20 text-white"
                  : "text-white/50 hover:text-white/80"
              }`}
            >
              {res.label}
            </button>
          ))}
        </div>

        {engineSession.walRecoveredOps > 0 && (
          <button
            type="button"
            onClick={engineSession.dismissWalRecoveredBadge}
            title={`Crash recovery replayed ${engineSession.walRecoveredOps} uncommitted edit(s) from the WAL. Click to dismiss.`}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40 text-[10px] font-medium hover:bg-amber-500/30"
          >
            WAL Recovered ({engineSession.walRecoveredOps})
          </button>
        )}

        {engineSession.gpuInfo && (
          <button
            type="button"
            onClick={() => void engineSession.purgeGpuVram()}
            title={`${
              engineSession.gpuInfo.available
                ? `Stage 2 GPU Active: ${engineSession.gpuInfo.adapterName} (${engineSession.gpuInfo.backend}, ${engineSession.gpuInfo.workingFormat}, ${engineSession.gpuInfo.pipelinesReady} WGSL pipelines, ${engineSession.gpuInfo.pooledGpuTextures} pooled textures)`
                : `GPU Fallback: ${engineSession.gpuInfo.adapterName}`
            } — click to purge idle VRAM pool`}
            className="hidden 2xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 text-[10px] font-mono text-sky-300/80"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                engineSession.gpuInfo.available ? "bg-sky-400" : "bg-amber-400"
              }`}
            />
            {engineSession.gpuInfo.available
              ? engineSession.gpuInfo.backend.replace("wgpu-", "").toUpperCase()
              : "CPU"}
            ·F16
          </button>
        )}

        {engineSession.summary && (
          <span
            title={`briefcast-engine v${engineSession.summary.schemaVersion} (WAL authoritative) · rev ${engineSession.summary.revision} · ${engineSession.summary.videoTrackCount}V/${engineSession.summary.audioTrackCount}A${
              engineSession.cacheStatus
                ? ` · FrameCache ${engineSession.cacheStatus.frameCache.entries} frames (${engineSession.cacheStatus.frameCache.hits} hits)`
                : ""
            }`}
            className="hidden xl:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/5 text-[10px] font-mono text-white/45"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            v{engineSession.summary.schemaVersion}·r{engineSession.summary.revision}
          </span>
        )}
      </div>
    </div>
  );
};

export default WorkspacePageBar;
