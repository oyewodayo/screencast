// src/editor/studio/FairlightAudioPanel.tsx
//
// Broadcast Studio Hardware Rack Audio Inspector (mounted on `activePage === "audio"`).
// Automatically follows the channel selected in `AudioConsoleDock` (A1 Dialogue, any A2..An
// Music/Voiceover track, PiP, or Master) so clicking any vertical strip on the console immediately
// loads its 6-Band Parametric EQ, Compressor, De-Esser, Reverb, Stereo Width & Gain Trim here.

import React, { useEffect, useMemo, useState } from "react";
import {
  IoCheckmarkDoneOutline,
  IoPowerOutline,
  IoRefreshOutline,
  IoScanOutline,
  IoSparklesOutline,
} from "react-icons/io5";
import type { AudioCleanup, AudioOverlay } from "../../utils/videoEditTypes";
import { useEditor } from "../EditorContext";
import {
  engineScanAudioPlugins,
  type EngineDiscoveredAudioPlugin,
} from "../engineClient";
import {
  audioChannelKey,
  audioChannelName,
  COMPRESSOR_PRESETS,
  compressorCurveDb,
  DEFAULT_COMPRESSOR,
  DEFAULT_DEESSER,
  DEFAULT_REVERB,
  isNeutralFx,
  REVERB_PRESETS,
  tidyFx,
  VOICE_CHAIN_PRESETS,
  type AudioCompressor,
  type AudioFx,
  type ReverbPresetId,
} from "../../utils/audioFx";
import {
  DEFAULT_LIMITER,
  LOUDNESS_TARGETS,
  SILENT_READING,
  type MasterReading,
} from "../../utils/masterBus";
import {
  readGainReductionDb,
  readMaster,
  resetMasterLoudness,
} from "../../utils/mixerGraph";
import {
  clearAllSolo,
  pipChannelKey,
  setSelectedMixerChannel,
  toggleSolo,
  useMixerSession,
  VIDEO_CHANNEL,
} from "../../utils/mixerState";
import { ParametricEqGraph } from "./ParametricEqGraph";
import {
  StudioConsoleButton,
  StudioGrBar,
  StudioRotaryKnob,
  StudioStereoMeter,
} from "./StudioAudioControls";

type FairlightTab = "channel" | "eq" | "dyn" | "master";

function cleanAudioObj(c: AudioCleanup): AudioCleanup | undefined {
  const out: AudioCleanup = {};
  if (c.mode === "remove") out.mode = "remove";
  if (c.lowCut) out.lowCut = true;
  if (c.hum === 50 || c.hum === 60) out.hum = c.hum;
  if (c.gate) out.gate = true;
  if (c.level) out.level = true;
  if (c.noiseSample) out.noiseSample = c.noiseSample;
  return Object.keys(out).length > 0 ? out : undefined;
}

const fmtLufs = (v: number) => (Number.isFinite(v) && v > -90 ? `${v.toFixed(1)}` : "—");
const fmtDbTp = (lin: number) => (lin > 1e-5 ? `${(20 * Math.log10(lin)).toFixed(1)}` : "-∞");
const fmtPan = (pan: number) =>
  Math.abs(pan) < 0.02 ? "C" : `${Math.round(Math.abs(pan) * 100)}${pan < 0 ? "L" : "R"}`;

export const FairlightAudioPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId, engineSession } = useEditor();
  const session = useMixerSession();
  const [tab, setTab] = useState<FairlightTab>("channel");
  const [plugins, setPlugins] = useState<EngineDiscoveredAudioPlugin[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [compGrDb, setCompGrDb] = useState<number>(0);
  const [masterReading, setMasterReading] = useState<MasterReading>(SILENT_READING);

  // Switch to Master tab automatically if user clicks the Master strip in the Console Desk
  useEffect(() => {
    if (session.selectedChannel === "master") {
      setTab("master");
    }
  }, [session.selectedChannel]);

  const targetClip = useMemo(() => {
    const byId = (id: string | null | undefined) =>
      id ? editStore.clips.find((c) => c.id === id) : undefined;
    return byId(activeClipEffects?.id) ?? byId(primarySelectedClipId) ?? editStore.clips[0] ?? null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  // Resolve the currently focused channel strip (Video A1, Audio A2..An, or PiP)
  const focusedChannel = useMemo(() => {
    const sel = session.selectedChannel;
    if (sel && sel !== VIDEO_CHANNEL && sel !== "master") {
      if (sel.startsWith("pip:")) {
        const pid = sel.slice(4);
        const pip = editStore.pipOverlays.find((p) => p.id === pid);
        if (pip) {
          return {
            key: sel,
            badge: "PiP",
            name: pip.sourcePath.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "PiP Audio",
            isVideo: false,
            muted: !!pip.muted,
            fx: pip.fx ?? {},
            meterId: `pip:${pip.id}`,
          };
        }
      } else {
        const groups = new Map<string, AudioOverlay[]>();
        for (const o of editStore.audioOverlays) {
          const k = audioChannelKey(o);
          groups.set(k, [...(groups.get(k) ?? []), o]);
        }
        let idx = 2;
        for (const [key, pieces] of groups) {
          if (key === sel) {
            return {
              key,
              badge: `A${idx}`,
              name: audioChannelName(pieces[0]),
              isVideo: false,
              muted: pieces.every((p) => p.muted),
              fx: pieces[0].fx ?? {},
              meterId: `audio:${pieces[0].id}`,
            };
          }
          idx++;
        }
      }
    }
    return {
      key: VIDEO_CHANNEL,
      badge: "A1",
      name: "Dialogue",
      isVideo: true,
      muted: editStore.videoAudioMuted,
      fx: editStore.videoAudioFx ?? {},
      meterId: VIDEO_CHANNEL,
    };
  }, [
    session.selectedChannel,
    editStore.videoAudioMuted,
    editStore.videoAudioFx,
    editStore.audioOverlays,
    editStore.pipOverlays,
  ]);

  const cleanup: AudioCleanup = targetClip?.audioCleanup ?? {};
  const nr = targetClip?.noiseReduction ?? 0;
  const pitch = targetClip?.pitchSemitones ?? 0;
  const activeFx: AudioFx = focusedChannel.fx;
  const master = editStore.master ?? {};

  // Poll live Gain-Reduction & EBU R128 Master meters on a lightweight interval (zero 60fps
  // wakeups while paused or recording in another window).
  useEffect(() => {
    if (tab !== "dyn" && tab !== "master") return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      if (tab === "dyn") {
        const nextGr = Math.round(readGainReductionDb(focusedChannel.meterId) * 10) / 10;
        setCompGrDb((prev) => (prev === nextGr ? prev : nextGr));
      } else {
        const next = readMaster();
        setMasterReading((prev) =>
          prev.momentary === next.momentary &&
          prev.shortTerm === next.shortTerm &&
          prev.integrated === next.integrated &&
          prev.truePeakL === next.truePeakL &&
          prev.truePeakR === next.truePeakR &&
          prev.gainReductionDb === next.gainReductionDb
            ? prev
            : next
        );
      }
    }, 150);
    return () => window.clearInterval(id);
  }, [tab, focusedChannel.meterId]);

  const commitChannelFx = (patch: Partial<AudioFx>) => {
    const merged = tidyFx({ ...activeFx, ...patch });
    if (focusedChannel.isVideo) {
      editStore.setVideoAudioFx(merged);
    } else if (focusedChannel.key.startsWith("pip:")) {
      editStore.updatePipOverlayContent(focusedChannel.key.slice(4), {
        fx: isNeutralFx(merged) ? undefined : merged,
      });
    } else {
      editStore.updateAudioChannel(focusedChannel.key, { fx: merged });
    }
  };

  const replaceChannelFx = (nextFx: AudioFx | undefined) => {
    const cleaned = tidyFx(nextFx);
    if (focusedChannel.isVideo) {
      editStore.setVideoAudioFx(cleaned);
    } else if (focusedChannel.key.startsWith("pip:")) {
      editStore.updatePipOverlayContent(focusedChannel.key.slice(4), {
        fx: isNeutralFx(cleaned) ? undefined : cleaned,
      });
    } else {
      editStore.updateAudioChannel(focusedChannel.key, { fx: cleaned });
    }
  };

  const toggleChannelMute = () => {
    const nextMuted = !focusedChannel.muted;
    if (focusedChannel.isVideo) {
      editStore.setVideoAudioMuted(nextMuted);
    } else if (focusedChannel.key.startsWith("pip:")) {
      editStore.updatePipOverlayContent(focusedChannel.key.slice(4), { muted: nextMuted });
    } else {
      editStore.updateAudioChannel(focusedChannel.key, { muted: nextMuted });
    }
  };

  const patchCleanup = (patch: Partial<AudioCleanup>, nextNr?: number) => {
    if (!targetClip) return;
    const merged = cleanAudioObj({ ...cleanup, ...patch });
    const strength = nextNr !== undefined ? nextNr : nr;
    editStore.updateClipEffects(targetClip.id, {
      noiseReduction: strength > 0.005 ? strength : undefined,
      audioCleanup: merged,
    });
  };

  const applyToAllClips = () => {
    if (!targetClip) return;
    editStore.updateAllClipEffects({
      noiseReduction: nr > 0.005 ? nr : undefined,
      audioCleanup: cleanAudioObj(cleanup),
      pitchSemitones: Math.abs(pitch) > 0.01 ? pitch : undefined,
    });
    setStatus(`Applied cleanup & pitch chain to all ${editStore.clips.length} clips.`);
  };

  const resetChannel = () => {
    if (tab === "master") {
      editStore.setMaster(undefined);
      resetMasterLoudness();
      setStatus("Reset Master Trim, Limiter & Loudness meters to default.");
      return;
    }
    if (session.solo.has(focusedChannel.key)) toggleSolo(focusedChannel.key);
    if (focusedChannel.isVideo) {
      editStore.setVideoAudioVolume(1);
      editStore.setVideoAudioMuted(false);
      if (targetClip) {
        editStore.updateClipEffects(targetClip.id, {
          muted: undefined,
          noiseReduction: undefined,
          audioCleanup: undefined,
          pitchSemitones: undefined,
        });
      }
    } else if (focusedChannel.key.startsWith("pip:")) {
      editStore.updatePipOverlayContent(focusedChannel.key.slice(4), { volume: 1, muted: false });
    } else {
      editStore.updateAudioChannel(focusedChannel.key, { volume: 1, muted: false });
    }
    replaceChannelFx(undefined);
    setStatus(`Reset ${focusedChannel.badge} · ${focusedChannel.name} (fader, pan, EQ, FX & mute) to default.`);
  };

  const resetAllAudio = () => {
    clearAllSolo();
    editStore.setVideoAudioVolume(1);
    editStore.setVideoAudioMuted(false);
    editStore.setVideoAudioFx(undefined);
    editStore.updateAllClipEffects({
      muted: undefined,
      noiseReduction: undefined,
      audioCleanup: undefined,
      pitchSemitones: undefined,
    });
    const seen = new Set<string>();
    for (const o of editStore.audioOverlays) {
      const k = audioChannelKey(o);
      if (seen.has(k)) continue;
      seen.add(k);
      editStore.updateAudioChannel(k, { volume: 1, muted: false, fx: undefined });
    }
    for (const p of editStore.pipOverlays) {
      if (p.muted === false) {
        editStore.updatePipOverlayContent(p.id, { volume: 1, muted: false, fx: undefined });
      }
    }
    if (editStore.cutSounds) editStore.setCutSounds({ volume: 0.8, muted: false });
    editStore.setMaster(undefined);
    resetMasterLoudness();
    setStatus("Reset entire audio mix (all tracks, FX, cleanup & master) to default.");
  };

  const handleScanPlugins = async () => {
    setScanning(true);
    try {
      const found = await engineScanAudioPlugins();
      setPlugins(found);
      setStatus(`Found ${found.length} installed audio ${found.length === 1 ? "plugin" : "plugins"}.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  };

  const comp = activeFx.compressor;
  const deesser = activeFx.deesser ?? DEFAULT_DEESSER;
  const reverb = activeFx.reverb ?? DEFAULT_REVERB;
  const width = activeFx.width ?? 1;
  const pan = activeFx.pan ?? 0;
  const gainDb = activeFx.gainDb ?? 0;
  const soloed = session.solo.has(focusedChannel.key);

  // Quick channel picker pills when multiple audio tracks exist
  const channelOptions = useMemo(() => {
    const opts: Array<{ key: string; badge: string; name: string }> = [
      { key: VIDEO_CHANNEL, badge: "A1", name: "Dialogue" },
    ];
    const seen = new Set<string>();
    let n = 2;
    for (const o of editStore.audioOverlays) {
      const k = audioChannelKey(o);
      if (seen.has(k)) continue;
      seen.add(k);
      opts.push({ key: k, badge: `A${n++}`, name: audioChannelName(o) });
    }
    for (const p of editStore.pipOverlays) {
      if (p.muted === false) {
        opts.push({ key: pipChannelKey(p.id), badge: "PiP", name: "PiP" });
      }
    }
    return opts;
  }, [editStore.audioOverlays, editStore.pipOverlays]);

  return (
    <div className="flex flex-col gap-2.5 p-2.5 text-white/90 text-xs bg-[#101217] min-h-full">
      {/* Hardware Rack Header */}
      <div className="flex items-center justify-between gap-1.5 pb-2 border-b border-white/[0.08]">
        <div className="min-w-0 flex items-center gap-2">
          <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 font-mono text-[10px] font-bold text-emerald-300 shrink-0">
            {tab === "master" ? "MIX" : focusedChannel.badge}
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-neutral-100 truncate">
              {tab === "master" ? "Master Broadcast Bus" : focusedChannel.name}
            </div>
            <div className="text-[9px] text-neutral-500 truncate">
              AudioWorklet + FFmpeg 64-bit parity
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {tab !== "master" && (
            <>
              <StudioConsoleButton
                active={focusedChannel.muted}
                tone="mute"
                onClick={toggleChannelMute}
                title={focusedChannel.muted ? "Unmute channel" : "Mute channel"}
              >
                M
              </StudioConsoleButton>
              <StudioConsoleButton
                active={soloed}
                tone="solo"
                onClick={() => toggleSolo(focusedChannel.key)}
                title={soloed ? "Release solo" : "Solo channel"}
              >
                S
              </StudioConsoleButton>
            </>
          )}
          <button
            type="button"
            onClick={resetChannel}
            title={
              tab === "master"
                ? "Reset Master Trim & Limiter"
                : `Reset ${focusedChannel.badge} (${focusedChannel.name}) fader, pan, EQ, FX & mute`
            }
            className="h-[19px] px-1.5 rounded-[3px] bg-[#1a1c22] hover:bg-red-500/20 border border-white/[0.09] hover:border-red-400/40 text-[9px] font-medium text-neutral-300 hover:text-red-200 flex items-center gap-0.5 transition-colors"
          >
            <IoRefreshOutline size={10} />
            Reset
          </button>
        </div>
      </div>

      {/* Quick Track Selector Bar (when multiple channels exist) */}
      {channelOptions.length > 1 && tab !== "master" && (
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          {channelOptions.map((c) => {
            const active = c.key === focusedChannel.key;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setSelectedMixerChannel(c.key)}
                className={`px-2 py-0.5 rounded text-[9.5px] font-medium border whitespace-nowrap transition-colors ${
                  active
                    ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/50"
                    : "bg-[#16181f] text-neutral-400 border-white/[0.07] hover:text-neutral-200"
                }`}
              >
                <span className="font-mono font-bold mr-1">{c.badge}</span>
                {c.name}
              </button>
            );
          })}
        </div>
      )}

      {/* 4 Console Module Tabs */}
      <div className="grid grid-cols-4 gap-0.5 bg-[#090b0f] p-0.5 rounded-lg border border-white/[0.08]">
        {(
          [
            { id: "channel", label: "Channel" },
            { id: "eq", label: "EQ" },
            { id: "dyn", label: "Dyn & FX" },
            { id: "master", label: "Master" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              if (t.id !== "master" && session.selectedChannel === "master") {
                setSelectedMixerChannel(VIDEO_CHANNEL);
              }
            }}
            className={`py-1 rounded-md text-[10px] font-semibold transition-all ${
              tab === t.id
                ? "bg-gradient-to-b from-emerald-500/30 to-emerald-600/20 text-emerald-100 shadow-sm ring-1 ring-emerald-400/50"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: CHANNEL STRIP, VOICE PRESETS & ROTARY INPUT/CLEANUP RACK   */}
      {/* ================================================================= */}
      {tab === "channel" && (
        <div className="flex flex-col gap-2.5">
          {/* 1-Click Broadcast Voice Presets */}
          <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-[9.5px] uppercase tracking-wider text-emerald-300 font-semibold">
                <IoSparklesOutline size={11} />
                Studio Voice Chains
              </span>
              <button
                type="button"
                onClick={() => {
                  replaceChannelFx(undefined);
                  setStatus("Cleared EQ/Dynamics chain.");
                }}
                className="text-[9px] text-neutral-400 hover:text-white"
              >
                Flat
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {VOICE_CHAIN_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.hint}
                  onClick={() => {
                    replaceChannelFx({ ...p.fx, gainDb, pan });
                    setStatus(`Applied "${p.label}" to ${focusedChannel.badge}.`);
                  }}
                  className="py-1.5 px-2 rounded bg-[#1b1e27] hover:bg-emerald-500/20 text-left text-[10px] font-medium text-neutral-200 hover:text-emerald-100 border border-white/[0.08] hover:border-emerald-400/40 transition-colors truncate"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Preamp Input Rack: Machined Rotary Knobs (Pre-FX Gain, Pan, Width) */}
          <div className="p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09] flex flex-col gap-2">
            <div className="text-[9.5px] uppercase tracking-wider text-neutral-400 font-semibold">
              Preamp &amp; Pan Stage
            </div>
            <div className="grid grid-cols-3 gap-2 place-items-center">
              <StudioRotaryKnob
                label="Input Trim"
                value={gainDb}
                min={-24}
                max={24}
                step={0.5}
                resetTo={0}
                bipolar
                tone="emerald"
                size={40}
                valueLabel={`${gainDb > 0 ? "+" : ""}${gainDb.toFixed(1)}dB`}
                onChange={(v) => commitChannelFx({ gainDb: v })}
              />
              <StudioRotaryKnob
                label="Pan"
                value={pan}
                min={-1}
                max={1}
                step={0.02}
                resetTo={0}
                bipolar
                tone="sky"
                size={40}
                valueLabel={fmtPan(pan)}
                onChange={(v) => commitChannelFx({ pan: v })}
              />
              <StudioRotaryKnob
                label="Width"
                value={width}
                min={0}
                max={2}
                step={0.05}
                resetTo={1}
                tone="teal"
                size={40}
                valueLabel={width === 0 ? "Mono" : `${Math.round(width * 100)}%`}
                onChange={(v) => commitChannelFx({ width: v })}
              />
            </div>
          </div>

          {/* AI Noise Isolation & Broadcast Cleanup (Dialogue Track A1) */}
          {focusedChannel.isVideo && targetClip && (
            <div className="flex flex-col gap-2.5 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
              <div className="flex items-center justify-between text-[9.5px]">
                <span className="uppercase tracking-wider text-neutral-400 font-semibold">
                  AI Voice Cleanup
                </span>
                <div className="flex items-center gap-1">
                  {(["reduce", "remove"] as const).map((m) => {
                    const active = (cleanup.mode ?? "reduce") === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => patchCleanup({ mode: m }, nr > 0 ? nr : 0.65)}
                        className={`px-1.5 py-0.5 rounded text-[9px] font-semibold border ${
                          active
                            ? "bg-emerald-500/20 text-emerald-200 border-emerald-400/50"
                            : "bg-[#1a1d26] text-neutral-400 border-white/[0.08] hover:text-white"
                        }`}
                      >
                        {m === "reduce" ? "Reduce" : "Voice Isolate"}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Rotary Knobs for Noise Strength & Pitch */}
              <div className="grid grid-cols-2 gap-2 place-items-center py-0.5">
                <StudioRotaryKnob
                  label="Denoise"
                  value={nr}
                  min={0}
                  max={1}
                  step={0.05}
                  resetTo={0}
                  tone="emerald"
                  size={40}
                  valueLabel={`${Math.round(nr * 100)}%`}
                  onChange={(v) => patchCleanup({}, v)}
                />
                <StudioRotaryKnob
                  label="Pitch Shift"
                  value={pitch}
                  min={-12}
                  max={12}
                  step={0.5}
                  resetTo={0}
                  bipolar
                  tone="sky"
                  size={40}
                  valueLabel={`${pitch > 0 ? "+" : ""}${pitch.toFixed(1)}st`}
                  onChange={(v) =>
                    editStore.updateClipEffects(targetClip.id, {
                      pitchSemitones: Math.abs(v) > 0.01 ? v : undefined,
                    })
                  }
                />
              </div>

              {/* Backlit Cleanup Hardware Switches */}
              <div className="grid grid-cols-2 gap-1.5 text-[9.5px]">
                {(
                  [
                    { active: !!cleanup.level, label: "Loudness Leveler", onClick: () => patchCleanup({ level: !cleanup.level }) },
                    { active: !!cleanup.lowCut, label: "80Hz Rumble Cut", onClick: () => patchCleanup({ lowCut: !cleanup.lowCut }) },
                    { active: !!cleanup.gate, label: "Silence Gate", onClick: () => patchCleanup({ gate: !cleanup.gate }) },
                    {
                      active: !!cleanup.hum,
                      label: `Hum Notch: ${cleanup.hum ? `${cleanup.hum}Hz` : "Off"}`,
                      onClick: () =>
                        patchCleanup({
                          hum: cleanup.hum === undefined ? 50 : cleanup.hum === 50 ? 60 : undefined,
                        }),
                    },
                  ] as const
                ).map((sw) => (
                  <button
                    key={sw.label}
                    type="button"
                    onClick={sw.onClick}
                    className={`py-1.5 px-2 rounded border text-left font-medium flex items-center gap-1.5 transition-all ${
                      sw.active
                        ? "bg-emerald-500/20 text-emerald-100 border-emerald-400/50 shadow-[0_0_8px_rgba(52,211,153,0.18)]"
                        : "bg-[#1a1c24] text-neutral-400 border-white/[0.08] hover:text-neutral-200"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        sw.active ? "bg-emerald-400 shadow-[0_0_5px_#34d399]" : "bg-neutral-600"
                      }`}
                    />
                    <span className="truncate">{sw.label}</span>
                  </button>
                ))}
              </div>

              {editStore.clips.length > 1 && (
                <button
                  type="button"
                  onClick={applyToAllClips}
                  className="w-full py-1.5 rounded bg-[#1b1e27] hover:bg-[#252a36] border border-white/[0.09] text-[10px] text-neutral-200 flex items-center justify-center gap-1"
                >
                  <IoCheckmarkDoneOutline size={12} className="text-emerald-400" />
                  Apply cleanup to all {editStore.clips.length} clips
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: 6-BAND PARAMETRIC EQ + DUAL-LAYER LIVE FFT SPECTRUM        */}
      {/* ================================================================= */}
      {tab === "eq" && (
        <div className="flex flex-col gap-2">
          <ParametricEqGraph
            eq={activeFx.eq}
            meterId={focusedChannel.meterId}
            onChange={(nextEq) => commitChannelFx({ eq: nextEq })}
          />
          <p className="text-[9px] text-neutral-500 leading-snug text-center">
            Drag handles to sculpt · Scroll wheel for Q · Double-click node to bypass
          </p>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: HARDWARE DYNAMICS RACK (COMP, DE-ESSER, REVERB, IMAGING)   */}
      {/* ================================================================= */}
      {tab === "dyn" && (
        <div className="flex flex-col gap-2.5">
          {/* Dynamics Compressor Rack Unit */}
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() =>
                  commitChannelFx({ compressor: comp ? undefined : { ...DEFAULT_COMPRESSOR } })
                }
                className="flex items-center gap-1.5 text-[10.5px] font-semibold text-neutral-100"
              >
                <IoPowerOutline size={12} className={comp ? "text-amber-400" : "text-neutral-600"} />
                <span>Bus Compressor</span>
              </button>
              {comp && (
                <div className="flex items-center gap-1">
                  {COMPRESSOR_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      title={p.hint}
                      onClick={() => commitChannelFx({ compressor: { ...p.comp } })}
                      className="px-1.5 py-0.5 rounded bg-[#1b1e27] hover:bg-amber-400/20 border border-white/[0.07] text-[8.5px] text-neutral-300"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {comp && (
              <>
                <StudioGrBar grDb={compGrDb} />
                <div className="flex items-center gap-2.5">
                  <svg
                    viewBox="0 0 64 64"
                    className="w-16 h-16 shrink-0 rounded bg-[#07090d] border border-white/10 shadow-[inset_0_1px_6px_rgba(0,0,0,0.85)]"
                  >
                    <line x1={0} y1={64} x2={64} y2={0} stroke="rgba(255,255,255,0.12)" />
                    <line
                      x1={((comp.threshold + 60) / 60) * 64}
                      x2={((comp.threshold + 60) / 60) * 64}
                      y1={0}
                      y2={64}
                      stroke="rgba(251,191,36,0.38)"
                      strokeDasharray="2 2"
                    />
                    <path
                      d={Array.from({ length: 33 }, (_, i) => {
                        const inDb = -60 + (i * 60) / 32;
                        const outDb = Math.min(0, compressorCurveDb(comp, inDb));
                        const x = ((inDb + 60) / 60) * 64;
                        const y = 64 - ((outDb + 60) / 60) * 64;
                        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                      }).join(" ")}
                      fill="none"
                      stroke="#fbbf24"
                      strokeWidth={1.7}
                    />
                  </svg>

                  <div className="flex-1 grid grid-cols-3 gap-1 place-items-center">
                    <StudioRotaryKnob
                      label="Thresh"
                      value={comp.threshold}
                      min={-50}
                      max={0}
                      step={1}
                      resetTo={-18}
                      tone="amber"
                      size={34}
                      valueLabel={`${comp.threshold}dB`}
                      onChange={(v) =>
                        commitChannelFx({ compressor: { ...comp, threshold: v } as AudioCompressor })
                      }
                    />
                    <StudioRotaryKnob
                      label="Ratio"
                      value={comp.ratio}
                      min={1}
                      max={20}
                      step={0.5}
                      resetTo={3}
                      tone="amber"
                      size={34}
                      valueLabel={`${comp.ratio}:1`}
                      onChange={(v) =>
                        commitChannelFx({ compressor: { ...comp, ratio: v } as AudioCompressor })
                      }
                    />
                    <StudioRotaryKnob
                      label="Makeup"
                      value={comp.makeup}
                      min={0}
                      max={24}
                      step={0.5}
                      resetTo={0}
                      tone="amber"
                      size={34}
                      valueLabel={`+${comp.makeup}dB`}
                      onChange={(v) =>
                        commitChannelFx({ compressor: { ...comp, makeup: v } as AudioCompressor })
                      }
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1 pt-1.5 border-t border-white/[0.06] place-items-center">
                  <StudioRotaryKnob
                    label="Attack"
                    value={comp.attack}
                    min={1}
                    max={150}
                    step={1}
                    resetTo={10}
                    tone="amber"
                    size={30}
                    valueLabel={`${comp.attack}ms`}
                    onChange={(v) => commitChannelFx({ compressor: { ...comp, attack: v } })}
                  />
                  <StudioRotaryKnob
                    label="Release"
                    value={comp.release}
                    min={20}
                    max={800}
                    step={10}
                    resetTo={120}
                    tone="amber"
                    size={30}
                    valueLabel={`${comp.release}ms`}
                    onChange={(v) => commitChannelFx({ compressor: { ...comp, release: v } })}
                  />
                  <StudioRotaryKnob
                    label="Knee"
                    value={comp.knee}
                    min={0}
                    max={18}
                    step={1}
                    resetTo={6}
                    tone="amber"
                    size={30}
                    valueLabel={`${comp.knee}dB`}
                    onChange={(v) => commitChannelFx({ compressor: { ...comp, knee: v } })}
                  />
                </div>
              </>
            )}
          </div>

          {/* Broadcast De-Esser Rack Unit */}
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
            <button
              type="button"
              onClick={() => commitChannelFx({ deesser: { ...deesser, enabled: !deesser.enabled } })}
              className="flex items-center justify-between text-[10.5px] font-semibold text-neutral-100"
            >
              <span className="flex items-center gap-1.5">
                <IoPowerOutline size={12} className={deesser.enabled ? "text-sky-400" : "text-neutral-600"} />
                Broadcast De-Esser
              </span>
              <span className="text-[9px] font-mono text-neutral-500">
                {deesser.enabled ? `${(deesser.freqHz / 1000).toFixed(1)} kHz` : "BYPASS"}
              </span>
            </button>
            {deesser.enabled && (
              <div className="grid grid-cols-2 gap-2 place-items-center pt-1 border-t border-white/[0.06]">
                <StudioRotaryKnob
                  label="Sibilance Hz"
                  value={deesser.freqHz}
                  min={4000}
                  max={10000}
                  step={100}
                  resetTo={6500}
                  tone="sky"
                  size={36}
                  valueLabel={`${(deesser.freqHz / 1000).toFixed(1)} kHz`}
                  onChange={(v) => commitChannelFx({ deesser: { ...deesser, freqHz: v } })}
                />
                <StudioRotaryKnob
                  label="Reduction"
                  value={deesser.amount}
                  min={0}
                  max={1}
                  step={0.05}
                  resetTo={0.4}
                  tone="sky"
                  size={36}
                  valueLabel={`${Math.round(deesser.amount * 100)}%`}
                  onChange={(v) => commitChannelFx({ deesser: { ...deesser, amount: v } })}
                />
              </div>
            )}
          </div>

          {/* Studio Space Reverb Rack Unit */}
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
            <button
              type="button"
              onClick={() => commitChannelFx({ reverb: { ...reverb, enabled: !reverb.enabled } })}
              className="flex items-center justify-between text-[10.5px] font-semibold text-neutral-100"
            >
              <span className="flex items-center gap-1.5">
                <IoPowerOutline size={12} className={reverb.enabled ? "text-purple-400" : "text-neutral-600"} />
                Studio Space Reverb
              </span>
              <span className="text-[9px] font-mono uppercase text-neutral-500">
                {reverb.enabled ? reverb.preset : "BYPASS"}
              </span>
            </button>
            {reverb.enabled && (
              <>
                <div className="grid grid-cols-4 gap-1">
                  {(["room", "studio", "plate", "hall"] as ReverbPresetId[]).map((pid) => {
                    const p = REVERB_PRESETS[pid];
                    const active = reverb.preset === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        title={p.hint}
                        onClick={() =>
                          commitChannelFx({
                            reverb: { ...reverb, preset: pid, decay: p.decay, damping: p.damping, mix: p.defaultMix },
                          })
                        }
                        className={`py-1 rounded text-[9px] font-medium border ${
                          active
                            ? "bg-purple-500/25 text-purple-100 border-purple-400/55"
                            : "bg-[#1a1c24] text-neutral-400 border-white/[0.07] hover:text-white"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-2 place-items-center pt-1 border-t border-white/[0.06]">
                  <StudioRotaryKnob
                    label="Wet Mix"
                    value={reverb.mix}
                    min={0}
                    max={0.85}
                    step={0.02}
                    resetTo={0.18}
                    tone="violet"
                    size={36}
                    valueLabel={`${Math.round(reverb.mix * 100)}%`}
                    onChange={(v) => commitChannelFx({ reverb: { ...reverb, mix: v } })}
                  />
                  <StudioRotaryKnob
                    label="Decay"
                    value={reverb.decay}
                    min={0.2}
                    max={4.0}
                    step={0.1}
                    resetTo={1.2}
                    tone="violet"
                    size={36}
                    valueLabel={`${reverb.decay.toFixed(1)}s`}
                    onChange={(v) => commitChannelFx({ reverb: { ...reverb, decay: v } })}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: MASTER EBU R128 METERING TOWER, LIMITER & PLUGIN SCANNER   */}
      {/* ================================================================= */}
      {tab === "master" && (
        <div className="flex flex-col gap-2.5">
          {/* Broadcast Master Loudness Console + Live Tall Stereo LED Meter */}
          <div className="p-2.5 rounded-lg bg-[#14161d] border border-amber-400/20 flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] uppercase tracking-wider text-amber-300 font-semibold">
                EBU R128 Broadcast Master
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={resetMasterLoudness}
                  className="px-1.5 py-0.5 rounded bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/25 text-[9px] text-amber-200"
                >
                  Reset Meters
                </button>
                <button
                  type="button"
                  onClick={resetAllAudio}
                  title="Reset every track's volume, pan, EQ, FX, cleanup, mute/solo & master bus"
                  className="px-1.5 py-0.5 rounded bg-white/[0.06] hover:bg-red-500/20 border border-white/[0.09] hover:border-red-400/40 text-[9px] text-neutral-300 hover:text-red-200"
                >
                  Reset All Mix
                </button>
              </div>
            </div>

            <div className="flex items-stretch gap-2.5">
              {/* Calibrated Tall Stereo LED True-Peak Meter */}
              <div className="p-1.5 rounded bg-[#090a0d] border border-white/[0.08] flex items-center justify-center">
                <StudioStereoMeter mode="master" height={134} barWidth={7} showScale />
              </div>

              {/* Digital LED Loudness Readouts */}
              <div className="flex-1 flex flex-col justify-between gap-1.5">
                <div className="grid grid-cols-1 gap-1">
                  {(
                    [
                      { label: "MOMENTARY", val: fmtLufs(masterReading.momentary), cls: "text-white" },
                      { label: "SHORT-TERM", val: fmtLufs(masterReading.shortTerm), cls: "text-emerald-300" },
                      { label: "INTEGRATED", val: fmtLufs(masterReading.integrated), cls: "text-sky-300" },
                    ] as const
                  ).map((row) => (
                    <div
                      key={row.label}
                      className="px-2 py-1 rounded bg-[#080a0e] border border-white/[0.07] flex items-center justify-between"
                    >
                      <span className="text-[8.5px] tracking-wider text-neutral-500">{row.label}</span>
                      <span className={`font-mono text-[11.5px] font-bold tabular-nums ${row.cls}`}>
                        {row.val} <span className="text-[8px] font-normal text-neutral-500">LUFS</span>
                      </span>
                    </div>
                  ))}
                </div>
                <div className="px-2 py-1 rounded bg-[#080a0e] border border-white/[0.07] flex items-center justify-between font-mono text-[9.5px] text-neutral-300">
                  <span>TP L {fmtDbTp(masterReading.truePeakL)}</span>
                  <span>R {fmtDbTp(masterReading.truePeakR)}</span>
                </div>
              </div>
            </div>

            {/* Limiter GR LED Bar */}
            <StudioGrBar grDb={masterReading.gainReductionDb} maxDb={12} label="LIM" />

            {/* Master Rotary Controls: Trim, Limiter Ceiling, Limiter Release */}
            <div className="pt-2 border-t border-white/[0.07] flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() =>
                    editStore.setMaster({
                      ...master,
                      limiter: master.limiter ? undefined : { ...DEFAULT_LIMITER },
                    })
                  }
                  className="flex items-center gap-1.5 text-[10px] font-semibold text-neutral-100"
                >
                  <IoPowerOutline size={12} className={master.limiter ? "text-amber-400" : "text-neutral-600"} />
                  True-Peak Brickwall Limiter
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1 place-items-center">
                <StudioRotaryKnob
                  label="Master Trim"
                  value={master.trimDb ?? 0}
                  min={-12}
                  max={12}
                  step={0.5}
                  resetTo={0}
                  bipolar
                  tone="amber"
                  size={36}
                  valueLabel={`${(master.trimDb ?? 0) > 0 ? "+" : ""}${(master.trimDb ?? 0).toFixed(1)}dB`}
                  onChange={(v) => editStore.setMaster({ ...master, trimDb: v })}
                />
                <StudioRotaryKnob
                  label="Ceiling"
                  value={master.limiter?.ceilingDb ?? -1}
                  min={-6}
                  max={0}
                  step={0.1}
                  resetTo={-1}
                  disabled={!master.limiter}
                  tone="amber"
                  size={36}
                  valueLabel={`${(master.limiter?.ceilingDb ?? -1).toFixed(1)}dB`}
                  onChange={(v) =>
                    editStore.setMaster({
                      ...master,
                      limiter: { ...(master.limiter ?? DEFAULT_LIMITER), ceilingDb: v },
                    })
                  }
                />
                <StudioRotaryKnob
                  label="Release"
                  value={master.limiter?.releaseMs ?? 60}
                  min={10}
                  max={500}
                  step={10}
                  resetTo={60}
                  disabled={!master.limiter}
                  tone="amber"
                  size={36}
                  valueLabel={`${master.limiter?.releaseMs ?? 60}ms`}
                  onChange={(v) =>
                    editStore.setMaster({
                      ...master,
                      limiter: { ...(master.limiter ?? DEFAULT_LIMITER), releaseMs: v },
                    })
                  }
                />
              </div>

              <div className="grid grid-cols-3 gap-1">
                {LOUDNESS_TARGETS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    title={t.hint}
                    onClick={() => {
                      editStore.setMaster({
                        ...master,
                        limiter: { ceilingDb: t.ceilingDb, releaseMs: 60 },
                      });
                      setStatus(`Limiter armed for ${t.label} (${t.lufs} LUFS, ${t.ceilingDb} dBTP).`);
                    }}
                    className="py-1 px-1.5 rounded bg-[#1b1e27] hover:bg-amber-400/20 border border-white/[0.08] text-[9px] text-neutral-300"
                  >
                    {t.label} ({t.lufs})
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Stage 4 Native cpal Audio Engine (Real-Time Multi-Bus DSP & JKL Scrubbing) */}
          <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#14161d] border border-emerald-400/20">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[9.5px] uppercase tracking-wider text-emerald-300 font-semibold">
                Native Audio Engine (cpal)
              </span>
              <span className="font-mono text-[8.5px] text-neutral-300 uppercase">
                {engineSession.audioStatus
                  ? `${engineSession.audioStatus.backend} · ${(
                      engineSession.audioStatus.sampleRate / 1000
                    ).toFixed(1)}kHz`
                  : "Initializing"}
              </span>
            </div>
            {engineSession.audioStatus && (
              <div className="flex items-center justify-between text-[9px] text-neutral-400 font-mono">
                <span className="truncate max-w-[140px]" title={engineSession.audioStatus.deviceName}>
                  {engineSession.audioStatus.deviceName}
                </span>
                <span>
                  {engineSession.audioStatus.meters.momentaryLufs > -90
                    ? `${engineSession.audioStatus.meters.momentaryLufs.toFixed(1)} LUFS`
                    : "Idle"}
                </span>
              </div>
            )}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={audioBusy || !targetClip}
                onClick={async () => {
                  if (!targetClip) return;
                  setAudioBusy(true);
                  try {
                    const loaded = await engineSession.loadAudioClipNative(targetClip.sourcePath);
                    if (loaded) {
                      await engineSession.setAudioTransportNative({
                        action: "setSource",
                        sourcePath: targetClip.sourcePath,
                        timeSeconds: targetClip.start,
                      });
                      setStatus(
                        `Loaded ${loaded.durationSeconds.toFixed(1)}s stereo PCM into native cpal cache (${(
                          loaded.byteSize /
                          (1024 * 1024)
                        ).toFixed(1)} MB).`
                      );
                    }
                  } catch (err) {
                    setStatus(err instanceof Error ? err.message : String(err));
                  } finally {
                    setAudioBusy(false);
                  }
                }}
                className="px-2 py-1 rounded bg-emerald-600/75 hover:bg-emerald-500 text-[9.5px] font-semibold text-white disabled:opacity-40"
              >
                {audioBusy ? "Loading…" : "Load PCM"}
              </button>
              {([-2, -1, 0, 1, 2] as const).map((spd) => (
                <button
                  key={spd}
                  type="button"
                  disabled={audioBusy || !engineSession.audioStatus?.cachedClips}
                  onClick={() =>
                    void engineSession.setAudioTransportNative(
                      spd === 0 ? { action: "pause" } : { action: "shuttle", speed: spd }
                    )
                  }
                  className={`flex-1 py-1 rounded font-mono text-[9px] border transition-colors disabled:opacity-35 ${
                    spd !== 0 &&
                    engineSession.audioStatus?.playing &&
                    Math.abs((engineSession.audioStatus?.speed ?? 0) - spd) < 0.1
                      ? "bg-emerald-500/30 border-emerald-400/50 text-emerald-200"
                      : "bg-[#1c1f28] hover:bg-[#262b38] border-white/10 text-neutral-300"
                  }`}
                >
                  {spd === 0 ? "‖" : `${spd > 0 ? "+" : ""}${spd}x`}
                </button>
              ))}
            </div>
          </div>

          {/* System VST3 / CLAP / AU Plugin Scanner */}
          <div className="flex flex-col gap-1.5 p-2.5 rounded-lg bg-[#14161d] border border-white/[0.09]">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] uppercase tracking-wider text-neutral-400 font-semibold">
                VST3 / CLAP / AU Plugins
              </span>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScanPlugins()}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#1c1f28] hover:bg-[#262b38] border border-white/10 text-[9.5px] text-neutral-200 disabled:opacity-50"
              >
                <IoScanOutline size={11} />
                {scanning ? "Scanning…" : "Scan"}
              </button>
            </div>
            {plugins && plugins.length > 0 && (
              <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                {plugins.slice(0, 12).map((p) => (
                  <div
                    key={p.id}
                    title={p.path}
                    className="flex items-center justify-between px-2 py-1 rounded bg-[#0c0e13] border border-white/[0.06] text-[9.5px]"
                  >
                    <span className="truncate text-neutral-200">{p.name}</span>
                    <span className="uppercase font-mono text-[8.5px] text-sky-300 shrink-0">{p.format}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {status && <p className="text-[9.5px] text-emerald-300/90 leading-snug">{status}</p>}
    </div>
  );
};

export default FairlightAudioPanel;
