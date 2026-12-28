// components/docker/MixerPanel.tsx
//
// Pro Broadcast Vertical Multi-Track Mixing Console (floating or docked):
//   - Side-by-side machined vertical channel strips (Rotary Pan -> M / S / FX switches ->
//     Sculpted 3D Vertical Fader + Tall 60 fps Calibrated Stereo L/R LED Peak Meter -> dB readout)
//   - Dedicated Pinned Master / Mix Bus Strip on the right with live LUFS & True-Peak LEDs
//   - Click `FX` on any strip to open its 6-Band Parametric EQ & Rotary Dynamics Rack right below,
//     or click `Master` to expand the EBU R128 loudness radar & delivery target panel.

import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { IoClose, IoOptionsOutline, IoPause, IoPlay, IoRefreshOutline, IoVolumeHighOutline } from "react-icons/io5";
import { useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import { DOCKED_PANEL_CLASS, useDockSnap, useFloatingDismiss, useToolPanelHost } from "./ToolPanelHost";
import AudioFxEditor from "./AudioFxEditor";
import type { AudioFx } from "../../utils/audioFx";
import { channelAnalyser, readLevel, readMaster, reopenMixerOutput, resetMasterLoudness } from "../../utils/mixerGraph";
import type { MasterBus } from "../../utils/masterBus";
import LiveScope from "./LiveScope";
import MasterStrip from "./MasterStrip";
import { clearAllSolo, setMixerOpen, setSelectedMixerChannel, toggleSolo, useMixerSession } from "../../utils/mixerState";
import {
  StudioChannelStrip,
  StudioMasterChannelStrip,
  type ConsoleStripData,
} from "../../editor/studio/StudioChannelStrip";

// A strip's scope source: the piece that's sounding now, else any of its pieces that's routed.
const stripAnalyser = (meterIds: string[]): AnalyserNode | null => {
  const sounding = meterIds.find((id) => readLevel(id).l + readLevel(id).r > 0);
  for (const id of sounding ? [sounding, ...meterIds] : meterIds) {
    const analyser = channelAnalyser(id);
    if (analyser) return analyser;
  }
  return null;
};

export interface MixerChannel {
  key: string;
  name: string;
  kind: "video" | "audio" | "pip";
  volume: number;
  muted: boolean;
  fx: AudioFx | undefined;
  meterIds: string[];
  detail?: string;
  ducking?: { read: () => number; levelDb: number };
}

interface MixerPanelProps {
  anchor: { left: number; top: number };
  channels: MixerChannel[];
  focusKey?: string | null;
  onVolume: (key: string, volume: number) => void;
  onMute: (key: string, muted: boolean) => void;
  onFx: (key: string, fx: AudioFx | undefined) => void;
  master: MasterBus | undefined;
  onMasterChange: (master: MasterBus | undefined) => void;
  loudnessTarget: number | null;
  onLoudnessTargetChange: (lufs: number | null) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  currentTime: number;
  selection: { label: string; from: number; to: number } | null;
  onClose: () => void;
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${Math.floor(sec % 60).toString().padStart(2, "0")}`;

const MixerPanel: React.FC<MixerPanelProps> = ({
  anchor,
  channels,
  focusKey,
  onVolume,
  onMute,
  onFx,
  master,
  onMasterChange,
  loudnessTarget,
  onLoudnessTargetChange,
  isPlaying,
  onTogglePlay,
  currentTime,
  selection,
  onClose,
}) => {
  const dockHost = useToolPanelHost();
  // Compute ideal default floating anchor: right-aligned cleanly inside the center stage (flush
  // next to the Right Inspector if open) and resting just above the bottom timeline docker.
  const defaultStageAnchor = useMemo(() => {
    const estWidth = Math.min(880, Math.max(520, channels.length * 86 + 114));
    const estHeight = 408;
    if (typeof window === "undefined") return anchor;
    const rightPane = document.querySelector<HTMLElement>('[data-editor-pane="right-inspector"]');
    const rightEdge = rightPane ? rightPane.getBoundingClientRect().left : window.innerWidth;
    const leftPane = document.querySelector<HTMLElement>('[data-editor-pane="left-rail"]');
    const leftEdge = leftPane ? leftPane.getBoundingClientRect().right : 8;
    const rawDocker = getComputedStyle(document.documentElement).getPropertyValue("--docker-height");
    const dockerH = parseFloat(rawDocker) || 220;
    const left = Math.max(leftEdge + 10, rightEdge - estWidth - 10);
    const top = Math.max(88, window.innerHeight - dockerH - estHeight - 10);
    return { left: Math.round(left), top: Math.round(top) };
    // Compute once per open so channel edits don't jump the window after the user drags it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { ref: panelRef, position } = useClampedPopoverPosition(defaultStageAnchor, 8, !!dockHost);
  useFloatingDismiss("[data-mixer-panel], [data-mixer-button]", onClose, !!dockHost);
  useDockSnap(panelRef, !!dockHost);
  const session = useMixerSession();

  const [drawerMode, setDrawerMode] = useState<"none" | "fx" | "master">(focusKey ? "fx" : "none");
  const [activeKey, setActiveKey] = useState<string>(focusKey ?? channels[0]?.key ?? "video");
  const [masterLufs, setMasterLufs] = useState<{ i: number; tp: number }>({ i: -Infinity, tp: -Infinity });

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      const m = readMaster();
      const peakLin = Math.max(m.truePeakL, m.truePeakR);
      const nextI = Number.isFinite(m.integrated) && m.integrated > -70 ? Math.round(m.integrated * 10) / 10 : -Infinity;
      const nextTp = peakLin > 1e-5 ? Math.round(20 * Math.log10(peakLin) * 10) / 10 : -Infinity;
      setMasterLufs((prev) => (prev.i === nextI && prev.tp === nextTp ? prev : { i: nextI, tp: nextTp }));
    }, 220);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (focusKey) {
      setActiveKey(focusKey);
      setDrawerMode("fx");
      setSelectedMixerChannel(focusKey);
    }
  }, [focusKey]);

  // Meters need every channel routed; closing ends solo too.
  useEffect(() => {
    setMixerOpen(true);
    return () => setMixerOpen(false);
  }, []);

  const consoleStrips = useMemo<ConsoleStripData[]>(() => {
    let audioIdx = 2;
    let pipIdx = 1;
    return channels.map((ch) => {
      const slotLabel =
        ch.kind === "video"
          ? "A1"
          : ch.kind === "pip"
          ? `P${pipIdx++}`
          : ch.key === "cutsounds"
          ? "SFX"
          : `A${audioIdx++}`;
      return {
        ...ch,
        slotLabel,
        canFx: ch.key !== "cutsounds",
      };
    });
  }, [channels]);

  const activeChannel = consoleStrips.find((c) => c.key === activeKey) ?? consoleStrips[0] ?? null;

  // Dynamic floating width scales smoothly with channel count (fits 4-8 vertical strips side by side)
  const floatingWidthPx = Math.min(880, Math.max(520, consoleStrips.length * 86 + 114));

  return createPortal(
    <div
      ref={panelRef}
      data-mixer-panel
      style={
        dockHost
          ? undefined
          : {
              position: "fixed",
              left: position.left,
              top: position.top,
              width: floatingWidthPx,
              zIndex: 9999,
            }
      }
      className={
        dockHost
          ? `${DOCKED_PANEL_CLASS} overflow-hidden bg-[#111318]`
          : "max-w-[calc(100vw-24px)] max-h-[min(760px,calc(100vh-20px))] rounded-xl bg-[#111318]/98 backdrop-blur-xl shadow-[0_24px_60px_rgba(0,0,0,0.85)] border border-white/[0.12] text-white/90 flex flex-col overflow-hidden"
      }
    >
      {/* Broadcast Console Top Header (Title + Live EBU R128 INT LUFS / TP dB + Close) */}
      <div className="px-3 py-2 bg-gradient-to-b from-[#1e212a] to-[#161820] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <IoVolumeHighOutline size={14} className="text-emerald-400 shrink-0" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-100 whitespace-nowrap">
            Audio Track Mixer
          </span>
          <span className="px-1.5 py-[1px] rounded bg-white/[0.06] border border-white/[0.07] text-[9px] font-mono text-neutral-400 whitespace-nowrap shrink-0">
            {consoleStrips.length} CH + MIX
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 px-2 py-0.5 rounded bg-black/45 border border-white/[0.07] text-[9.5px] font-mono tabular-nums text-neutral-400 whitespace-nowrap">
            <span title="Integrated EBU R128 Loudness">
              INT{" "}
              <strong className="text-emerald-300">
                {Number.isFinite(masterLufs.i) && masterLufs.i > -70 ? masterLufs.i.toFixed(1) : "—"}
              </strong>{" "}
              LUFS
            </span>
            <span className="text-white/15">|</span>
            <span title="Master True Peak (dBTP)">
              TP{" "}
              <strong className={masterLufs.tp > -1 ? "text-red-400" : "text-neutral-200"}>
                {Number.isFinite(masterLufs.tp) ? masterLufs.tp.toFixed(1) : "-∞"}
              </strong>{" "}
              dB
            </span>
          </div>

          <button
            type="button"
            title="Close mixer"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
          >
            <IoClose size={14} />
          </button>
        </div>
      </div>

      {/* Console Action Bar (Audition | Speakers | EQ & FX | LUFS | Reset Mix) */}
      <div className="px-3 py-1.5 bg-[#12141a] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            disabled={!selection && !isPlaying}
            onClick={onTogglePlay}
            title={
              isPlaying
                ? "Pause audition"
                : selection
                ? `Audition ${selection.label}`
                : "Select audio on timeline to audition solo"
            }
            className={`h-6 w-6 shrink-0 flex items-center justify-center rounded-full text-white transition-all disabled:opacity-30 ${
              isPlaying
                ? "bg-emerald-500 hover:bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.55)]"
                : "bg-white/12 hover:bg-white/22"
            }`}
          >
            {isPlaying ? <IoPause size={11} /> : <IoPlay size={11} className="ml-px" />}
          </button>
          {selection ? (
            <span
              className="text-[9.5px] font-mono tabular-nums text-emerald-300/85 truncate"
              title={`Auditions ${selection.label} on its own`}
            >
              {selection.label} · {clock(Math.max(selection.from, Math.min(currentTime, selection.to)))} / {clock(selection.to)}
            </span>
          ) : (
            <span className="text-[9.5px] text-neutral-500 truncate">
              Click FX on any strip to open 6-Band EQ &amp; Dynamics
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void reopenMixerOutput()}
            title="Re-bind audio output to default speakers/headphones"
            className="px-2 py-0.5 rounded text-[9.5px] font-medium border bg-white/[0.04] hover:bg-emerald-500/20 text-neutral-300 hover:text-emerald-200 border-white/[0.08] hover:border-emerald-400/40 flex items-center gap-1 transition-colors whitespace-nowrap"
          >
            <IoVolumeHighOutline size={11} />
            Speakers
          </button>

          <button
            type="button"
            onClick={() => setDrawerMode((m) => (m === "fx" ? "none" : "fx"))}
            title="Toggle 6-Band Parametric EQ & Dynamics rack for selected channel"
            className={`px-2 py-0.5 rounded text-[9.5px] font-medium border flex items-center gap-1 transition-colors whitespace-nowrap ${
              drawerMode === "fx"
                ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/50"
                : "bg-white/[0.04] text-neutral-300 border-white/[0.08] hover:bg-white/10"
            }`}
          >
            <IoOptionsOutline size={11} />
            EQ &amp; FX
          </button>

          <button
            type="button"
            onClick={() => setDrawerMode((m) => (m === "master" ? "none" : "master"))}
            title="Toggle Master EBU R128 Loudness Radar & Delivery Target"
            className={`px-2 py-0.5 rounded text-[9.5px] font-medium border transition-colors whitespace-nowrap ${
              drawerMode === "master"
                ? "bg-amber-400/20 text-amber-200 border-amber-400/50"
                : "bg-white/[0.04] text-neutral-300 border-white/[0.08] hover:bg-white/10"
            }`}
          >
            LUFS
          </button>

          <button
            type="button"
            onClick={() => {
              clearAllSolo();
              for (const ch of consoleStrips) {
                onVolume(ch.key, ch.key === "cutsounds" ? 0.8 : 1);
                onMute(ch.key, false);
                if (ch.canFx) onFx(ch.key, undefined);
              }
              onMasterChange(undefined);
              onLoudnessTargetChange(null);
              resetMasterLoudness();
            }}
            title="Reset all tracks (faders, pan, EQ, FX, mute/solo) & master bus to default"
            className="px-2 py-0.5 rounded text-[9.5px] font-medium border bg-white/[0.04] hover:bg-red-500/20 text-neutral-300 hover:text-red-200 border-white/[0.08] hover:border-red-400/40 flex items-center gap-1 transition-colors whitespace-nowrap"
          >
            <IoRefreshOutline size={10} />
            Reset Mix
          </button>
        </div>
      </div>

      {/* Main Vertical Console Desk: Side-by-Side Channel Strips + Pinned Master Strip */}
      <div className="flex overflow-hidden bg-[#0e1014] shrink-0">
        <div className="flex-1 min-w-0 flex overflow-x-auto overflow-y-hidden">
          {consoleStrips.map((ch) => {
            const soloed = session.solo.has(ch.key);
            const silenced = session.solo.size > 0 && !soloed;
            const isSelected = activeKey === ch.key && drawerMode !== "master";
            return (
              <StudioChannelStrip
                key={ch.key}
                channel={ch}
                selected={isSelected}
                soloed={soloed}
                silencedBySolo={silenced}
                faderHeight={drawerMode === "none" ? 210 : 152}
                fxPanelOpen={drawerMode === "fx" && activeKey === ch.key}
                onSelect={() => {
                  setActiveKey(ch.key);
                  setSelectedMixerChannel(ch.key);
                }}
                onVolume={(v) => onVolume(ch.key, v)}
                onMute={(m) => onMute(ch.key, m)}
                onSolo={() => toggleSolo(ch.key)}
                onFx={ch.canFx ? (fx) => onFx(ch.key, fx) : undefined}
                onOpenFx={() => {
                  setActiveKey(ch.key);
                  setSelectedMixerChannel(ch.key);
                  setDrawerMode((prev) => (prev === "fx" && activeKey === ch.key ? "none" : "fx"));
                }}
              />
            );
          })}
          {consoleStrips.length === 0 && (
            <div className="flex-1 py-10 text-center text-[11px] text-neutral-500">
              No audio tracks in this edit yet.
            </div>
          )}
          <div className="flex-1 min-w-[12px] bg-[radial-gradient(rgba(255,255,255,0.03)_1px,transparent_1px)] [background-size:10px_10px]" />
        </div>

        {/* Pinned Master / Mix Bus Strip */}
        <StudioMasterChannelStrip
          master={master}
          onMasterChange={onMasterChange}
          faderHeight={drawerMode === "none" ? 210 : 152}
          selected={drawerMode === "master"}
          onSelect={() => setDrawerMode((m) => (m === "master" ? "none" : "master"))}
        />
      </div>

      {/* Expandable Bottom Rack: Selected Channel 6-Band EQ & Dynamics OR Master Loudness Radar */}
      {drawerMode === "fx" && activeChannel && activeChannel.canFx && (
        <div className="@container p-3 bg-[#0c0e13] border-t border-white/10 overflow-y-auto flex flex-col gap-2 min-h-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-[10.5px]">
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono font-bold text-[9.5px]">
                {activeChannel.slotLabel}
              </span>
              <span className="font-semibold text-neutral-100">{activeChannel.name}</span>
              <span className="text-neutral-500 text-[9.5px]">Channel Insert Rack</span>
            </div>
            <LiveScope getAnalyser={() => stripAnalyser(activeChannel.meterIds)} active height={26} />
          </div>
          <AudioFxEditor
            fx={activeChannel.fx}
            meterId={activeChannel.meterIds[0]}
            onChange={(fx) => onFx(activeChannel.key, fx)}
          />
        </div>
      )}

      {drawerMode === "master" && (
        <div className="p-2.5 bg-[#0c0e13] border-t border-amber-400/20 overflow-y-auto min-h-0">
          <MasterStrip
            master={master}
            onChange={onMasterChange}
            target={loudnessTarget}
            onTargetChange={onLoudnessTargetChange}
          />
        </div>
      )}
    </div>,
    dockHost ?? document.body
  );
};

export default MixerPanel;
