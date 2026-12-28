// src/editor/studio/StudioChannelStrip.tsx
//
// Broadcast Vertical Mixing Console Channel Strip & Pinned Master/Mix Bus Strip.
// Designed with anodized dark chassis, machined rotary pan encoder, backlit M/S/FX console
// switches, sculpted 3D vertical fader, and full-height calibrated 60 fps stereo LED peak meters.

import React, { useEffect, useState } from "react";
import { isNeutralFx, linearToDb, tidyFx, type AudioFx } from "../../utils/audioFx";
import { DEFAULT_LIMITER, type MasterBus } from "../../utils/masterBus";
import { readMaster, resetMasterLoudness } from "../../utils/mixerGraph";
import {
  StudioConsoleButton,
  StudioRotaryKnob,
  StudioStereoMeter,
  StudioVerticalFader,
  type StudioTone,
} from "./StudioAudioControls";

export interface ConsoleStripData {
  key: string;
  slotLabel: string; // e.g. "A1", "A2", "SFX", "PiP"
  name: string;
  kind: "video" | "audio" | "pip";
  volume: number;
  muted: boolean;
  fx: AudioFx | undefined;
  meterIds: string[];
  detail?: string;
  canFx?: boolean;
  ducking?: { read: () => number; levelDb: number };
}

const fmtDbReadout = (lin: number) => {
  if (lin <= 0.0005) return "-∞";
  const db = linearToDb(lin);
  if (Math.abs(db) < 0.05) return "0.0";
  return `${db > 0 ? "+" : ""}${db.toFixed(1)}`;
};

const fmtPan = (pan: number) => {
  if (Math.abs(pan) < 0.02) return "0.0";
  return `${pan < 0 ? "L" : "R"}${Math.round(Math.abs(pan) * 100)}`;
};

const KIND_ACCENT: Record<ConsoleStripData["kind"], { bar: string; tone: StudioTone }> = {
  video: { bar: "#34d399", tone: "emerald" },
  audio: { bar: "#38bdf8", tone: "sky" },
  pip: { bar: "#c084fc", tone: "violet" },
};

export interface StudioChannelStripProps {
  channel: ConsoleStripData;
  selected: boolean;
  soloed: boolean;
  silencedBySolo: boolean;
  faderHeight?: number;
  onSelect: () => void;
  onVolume: (volume: number) => void;
  onMute: (muted: boolean) => void;
  onSolo: () => void;
  onFx?: (fx: AudioFx | undefined) => void;
  onOpenFx?: () => void;
  fxPanelOpen?: boolean;
}

export const StudioChannelStrip: React.FC<StudioChannelStripProps> = ({
  channel,
  selected,
  soloed,
  silencedBySolo,
  faderHeight = 166,
  onSelect,
  onVolume,
  onMute,
  onSolo,
  onFx,
  onOpenFx,
  fxPanelOpen = false,
}) => {
  const hasFx = !isNeutralFx(channel.fx);
  const pan = channel.fx?.pan ?? 0;
  const canEditFx = channel.canFx !== false && !!onFx;
  const accent = KIND_ACCENT[channel.kind];
  const dimmed = channel.muted || silencedBySolo;

  return (
    <div
      onClick={onSelect}
      className={`relative w-[84px] shrink-0 flex flex-col items-center select-none transition-colors border-r border-white/[0.06] ${
        selected
          ? "bg-gradient-to-b from-[#1e2129] via-[#171920] to-[#13151b]"
          : "bg-gradient-to-b from-[#16181e] via-[#13151a] to-[#101216] hover:from-[#1a1d24]"
      }`}
    >
      {/* Top Track Identity Accent Bar */}
      <div
        className="w-full h-[2.5px] shrink-0 transition-opacity"
        style={{
          background: accent.bar,
          opacity: selected ? 1 : 0.4,
          boxShadow: selected ? `0 0 8px ${accent.bar}` : undefined,
        }}
      />

      {/* Bus Routing Tag */}
      <div className="w-full px-1.5 pt-1.5 pb-1 flex items-center justify-between text-[8.5px] text-neutral-400 border-b border-white/[0.05]">
        <span className="font-mono font-semibold text-neutral-300">{channel.slotLabel}</span>
        <span className="px-1 py-[1px] rounded bg-black/40 border border-white/[0.07] text-[8px] text-neutral-400">
          Mix
        </span>
      </div>

      {/* Rotary Pan Encoder */}
      <div className="py-1.5 flex flex-col items-center">
        <StudioRotaryKnob
          value={pan}
          min={-1}
          max={1}
          step={0.02}
          resetTo={0}
          bipolar
          disabled={!canEditFx}
          size={34}
          tone={accent.tone}
          valueLabel={fmtPan(pan)}
          title="Stereo Pan (L/R) · Drag up/down · Double-click to center"
          onChange={(nextPan) => {
            if (!onFx) return;
            onFx(tidyFx({ ...channel.fx, pan: nextPan }));
          }}
        />
      </div>

      {/* Backlit Console Hardware Switches: M / S / FX */}
      <div className="w-full px-1.5 pb-1.5 flex items-center justify-center gap-1 border-b border-white/[0.05]">
        <StudioConsoleButton
          active={channel.muted}
          tone="mute"
          onClick={(e) => {
            e.stopPropagation();
            onMute(!channel.muted);
          }}
          title={channel.muted ? "Unmute channel" : "Mute channel (also muted in export)"}
        >
          M
        </StudioConsoleButton>
        <StudioConsoleButton
          active={soloed}
          tone="solo"
          onClick={(e) => {
            e.stopPropagation();
            onSolo();
          }}
          title={soloed ? "Release solo" : "Solo channel (monitoring only)"}
        >
          S
        </StudioConsoleButton>
        {canEditFx && (
          <StudioConsoleButton
            active={hasFx || fxPanelOpen}
            tone="fx"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
              onOpenFx?.();
            }}
            title="Open 6-Band Parametric EQ & Dynamics rack for this track"
          >
            FX
          </StudioConsoleButton>
        )}
      </div>

      {/* Centerpiece: Sculpted Vertical Fader + Calibrated Stereo L/R Ballistic LED Meter */}
      <div className={`flex-1 w-full px-1.5 py-2 flex items-center justify-center gap-1.5 ${dimmed ? "opacity-55" : ""}`}>
        <StudioVerticalFader
          value={channel.volume}
          onChange={onVolume}
          height={faderHeight}
          accent={accent.tone}
          muted={dimmed}
          title={`${channel.name} level · Drag (Shift for fine) · Double-click for 0.0 dB`}
        />
        <StudioStereoMeter
          meterIds={channel.meterIds}
          mode="channel"
          height={faderHeight}
          barWidth={5}
          showScale
        />
      </div>

      {/* Bottom Monospace Gain Readout & Scribble Strip */}
      <div className="w-full px-1.5 pt-1 pb-1.5 border-t border-white/[0.06] bg-[#0d0e12] flex flex-col items-center gap-0.5">
        <button
          type="button"
          onDoubleClick={(e) => {
            e.stopPropagation();
            onVolume(1);
          }}
          title="Current gain in dB · Double-click for 0.0 dB unity"
          className="w-full text-center font-mono text-[9.5px] tabular-nums text-neutral-200 bg-black/50 rounded py-[1px] border border-white/[0.06] hover:border-white/20"
        >
          {fmtDbReadout(channel.volume)}
        </button>
        <div
          className="w-full text-center text-[9px] text-neutral-400 truncate px-0.5 font-medium"
          title={channel.detail ? `${channel.name} (${channel.detail})` : channel.name}
        >
          {channel.name}
        </div>
      </div>
    </div>
  );
};

// =============================================================================
// PINNED MASTER / MIX BUS STRIP
// =============================================================================

export interface StudioMasterChannelStripProps {
  master: MasterBus | undefined;
  onMasterChange: (master: MasterBus | undefined) => void;
  faderHeight?: number;
  selected?: boolean;
  onSelect?: () => void;
}

export const StudioMasterChannelStrip: React.FC<StudioMasterChannelStripProps> = ({
  master,
  onMasterChange,
  faderHeight = 166,
  selected = false,
  onSelect,
}) => {
  const trimDb = master?.trimDb ?? 0;
  const limiterOn = !!master?.limiter;
  const [shortTerm, setShortTerm] = useState(-Infinity);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      const raw = readMaster().shortTerm;
      const rounded = Number.isFinite(raw) && raw > -70 ? Math.round(raw * 10) / 10 : -Infinity;
      setShortTerm((prev) => (prev === rounded ? prev : rounded));
    }, 200);
    return () => window.clearInterval(id);
  }, []);

  const lufsText = Number.isFinite(shortTerm) && shortTerm > -70 ? `${shortTerm.toFixed(1)}` : "—";

  return (
    <div
      onClick={onSelect}
      className={`relative w-[98px] shrink-0 flex flex-col items-center select-none border-l-2 border-amber-400/35 ${
        selected
          ? "bg-gradient-to-b from-[#231f18] via-[#1a1815] to-[#131210]"
          : "bg-gradient-to-b from-[#1c1915] via-[#151412] to-[#101010]"
      }`}
    >
      {/* Top Gold Master Accent */}
      <div
        className="w-full h-[2.5px] shrink-0 bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-500"
        style={{ boxShadow: "0 0 8px rgba(251,191,36,0.45)" }}
      />

      {/* Master Header */}
      <div className="w-full px-2 pt-1.5 pb-1 flex items-center justify-between text-[8.5px] border-b border-amber-400/15">
        <span className="font-mono font-bold tracking-wider text-amber-300">MIX</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            resetMasterLoudness();
          }}
          title="Reset integrated loudness & peak holds"
          className="px-1 py-[1px] rounded bg-amber-400/10 hover:bg-amber-400/20 text-[7.5px] text-amber-200/90 border border-amber-400/25"
        >
          RST
        </button>
      </div>

      {/* Live Short-Term LUFS Digital Readout + Limiter Toggle */}
      <div className="w-full px-1.5 py-1.5 flex flex-col items-center gap-1 border-b border-white/[0.06]">
        <div
          className="w-full rounded bg-[#07080a] border border-white/[0.08] py-0.5 px-1 text-center"
          title="Live Short-Term EBU R128 Loudness (LUFS)"
        >
          <div className="text-[7px] uppercase tracking-widest text-neutral-500 leading-none">LUFS</div>
          <div className="font-mono text-[11px] font-bold tabular-nums text-emerald-300 leading-tight">
            {lufsText}
          </div>
        </div>
        <StudioConsoleButton
          active={limiterOn}
          tone="solo"
          className="w-full text-[8.5px]"
          onClick={(e) => {
            e.stopPropagation();
            onMasterChange({
              ...master,
              limiter: limiterOn ? undefined : { ...DEFAULT_LIMITER },
            });
          }}
          title={limiterOn ? "True-Peak Brickwall Limiter active — click to bypass" : "Enable True-Peak Brickwall Limiter"}
        >
          {limiterOn ? "LIM ON" : "LIM OFF"}
        </StudioConsoleButton>
      </div>

      {/* Master Trim Fader + Wide Calibrated Stereo True-Peak LED Meter */}
      <div className="flex-1 w-full px-1.5 py-2 flex items-center justify-center gap-1.5">
        <StudioVerticalFader
          value={trimDb}
          dbRange={{ min: -12, max: 12, resetTo: 0 }}
          onChange={(db) => onMasterChange({ ...master, trimDb: db })}
          height={faderHeight}
          accent="amber"
          title="Master Bus Trim (-12 to +12 dB) · Double-click for 0.0 dB"
        />
        <StudioStereoMeter
          mode="master"
          height={faderHeight}
          barWidth={6.5}
          showScale
        />
      </div>

      {/* Bottom Trim Readout & Master Plate */}
      <div className="w-full px-1.5 pt-1 pb-1.5 border-t border-amber-400/15 bg-[#0c0b0a] flex flex-col items-center gap-0.5">
        <button
          type="button"
          onDoubleClick={(e) => {
            e.stopPropagation();
            onMasterChange({ ...master, trimDb: 0 });
          }}
          title="Master Trim dB · Double-click for 0.0 dB"
          className="w-full text-center font-mono text-[9.5px] tabular-nums text-amber-200 bg-black/60 rounded py-[1px] border border-amber-400/20"
        >
          {trimDb > 0 ? `+${trimDb.toFixed(1)}` : trimDb.toFixed(1)}
        </button>
        <div className="text-[9px] font-semibold text-amber-300/90 tracking-wide">Master</div>
      </div>
    </div>
  );
};
