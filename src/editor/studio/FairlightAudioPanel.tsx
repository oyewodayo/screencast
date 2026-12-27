// src/editor/studio/FairlightAudioPanel.tsx
//
// Industry-Standard DaVinci Fairlight Pro Audio Console (mounted on `activePage === "audio"`):
//   - Tab 1 (`Channel`): Clip Mute, Clip/Channel Gain Trim (-24..+24 dB), 1-Click Broadcast
//                        Voice Presets, Noise Reduction / Voice Isolate, 80Hz Rumble Cut,
//                        50/60Hz Hum Notch, Silence Gate, Loudness Leveler, Pitch Shift.
//   - Tab 2 (`EQ`):      Interactive 6-Band Parametric EQ over a live 60 fps FFT Spectrum
//                        Analyzer (HPF, Low Shelf, Bell, High Shelf, LPF, Notch) — sample-exact
//                        AudioWorklet preview & double-precision FFmpeg export parity.
//   - Tab 3 (`Dyn & FX`): Compressor (transfer curve + live Gain-Reduction meter + presets),
//                        Broadcast De-Esser, Studio Reverb (Room/Studio/Plate/Hall),
//                        Mid-Side Stereo Width (Mono <-> Wide), and Balance/Pan.
//   - Tab 4 (`Master`):  Live EBU R128 Master Loudness Meters (Momentary, Short-Term, Integrated
//                        LUFS, True Peak dBTP, Limiter GR), Master Trim & True-Peak Limiter,
//                        Music/Voiceover Bus Faders, and VST3/CLAP/AU Plugin Scanner.

import React, { useEffect, useMemo, useState } from "react";
import {
  IoCheckmarkDoneOutline,
  IoMusicalNotesOutline,
  IoRefreshOutline,
  IoScanOutline,
  IoSparklesOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import type { AudioCleanup } from "../../utils/videoEditTypes";
import { useEditor } from "../EditorContext";
import {
  engineScanAudioPlugins,
  type EngineDiscoveredAudioPlugin,
} from "../engineClient";
import {
  COMPRESSOR_PRESETS,
  compressorCurveDb,
  DEFAULT_COMPRESSOR,
  DEFAULT_DEESSER,
  DEFAULT_REVERB,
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
import { VIDEO_CHANNEL } from "../../utils/mixerState";
import { ParametricEqGraph } from "./ParametricEqGraph";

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

export const FairlightAudioPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId } = useEditor();
  const [tab, setTab] = useState<FairlightTab>("channel");
  const [plugins, setPlugins] = useState<EngineDiscoveredAudioPlugin[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [compGrDb, setCompGrDb] = useState<number>(0);
  const [masterReading, setMasterReading] = useState<MasterReading>(SILENT_READING);

  const targetClip = useMemo(() => {
    const byId = (id: string | null | undefined) =>
      id ? editStore.clips.find((c) => c.id === id) : undefined;
    return byId(activeClipEffects?.id) ?? byId(primarySelectedClipId) ?? editStore.clips[0] ?? null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  const clipIndex = targetClip ? editStore.clips.findIndex((c) => c.id === targetClip.id) : -1;
  const cleanup: AudioCleanup = targetClip?.audioCleanup ?? {};
  const nr = targetClip?.noiseReduction ?? 0;
  const pitch = targetClip?.pitchSemitones ?? 0;
  const videoFx: AudioFx = editStore.videoAudioFx ?? {};
  const master = editStore.master ?? {};

  // Poll live Gain-Reduction & EBU R128 Master meters smoothly while on Dyn or Master tabs
  useEffect(() => {
    if (tab !== "dyn" && tab !== "master") return;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 75) return;
      last = now;
      if (tab === "dyn") {
        setCompGrDb(readGainReductionDb(VIDEO_CHANNEL));
      } else {
        setMasterReading(readMaster());
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [tab]);

  const commitVideoFx = (patch: Partial<AudioFx>) => {
    const merged: AudioFx = { ...videoFx, ...patch };
    editStore.setVideoAudioFx(tidyFx(merged));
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
    setStatus(`Applied clip cleanup & pitch chain to all ${editStore.clips.length} clips.`);
  };

  const resetClipAudio = () => {
    if (targetClip) {
      editStore.updateClipEffects(targetClip.id, {
        muted: undefined,
        noiseReduction: undefined,
        audioCleanup: undefined,
        pitchSemitones: undefined,
      });
    }
    editStore.setVideoAudioFx(undefined);
    setStatus("Reset clip & channel audio chain to flat.");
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

  const comp = videoFx.compressor;
  const deesser = videoFx.deesser ?? DEFAULT_DEESSER;
  const reverb = videoFx.reverb ?? DEFAULT_REVERB;
  const width = videoFx.width ?? 1;
  const pan = videoFx.pan ?? 0;
  const gainDb = videoFx.gainDb ?? 0;

  return (
    <div className="flex flex-col gap-2.5 p-2.5 text-white/90 text-xs">
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
            Fairlight Pro Audio{targetClip ? ` · Clip ${clipIndex + 1}` : ""}
          </div>
          <div className="text-[10px] text-white/50 truncate">
            Sample-exact AudioWorklet + FFmpeg export
          </div>
        </div>
        <button
          type="button"
          onClick={resetClipAudio}
          title="Reset audio chain to flat"
          className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/60 hover:text-white"
        >
          <IoRefreshOutline size={12} />
        </button>
      </div>

      {/* 4 Fairlight Console Sub-Tabs */}
      <div className="grid grid-cols-4 gap-0.5 bg-white/[0.06] p-0.5 rounded-lg">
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
            onClick={() => setTab(t.id)}
            className={`py-1 rounded-md text-[10px] font-medium transition-colors ${
              tab === t.id
                ? "bg-emerald-500/30 text-white shadow-sm ring-1 ring-emerald-400/50"
                : "text-white/55 hover:text-white/90"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ================================================================= */}
      {/* TAB 1: CHANNEL STRIP, CLIP GAIN, VOICE PRESETS & NOISE CLEANUP    */}
      {/* ================================================================= */}
      {tab === "channel" && (
        <div className="flex flex-col gap-2.5">
          {/* 1-Click Broadcast Voice Presets */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.03] ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-emerald-300/90 font-semibold">
                <IoSparklesOutline size={11} />
                1-Click Studio Voice Presets
              </span>
              <button
                type="button"
                onClick={() => {
                  editStore.setVideoAudioFx(undefined);
                  setStatus("Cleared channel EQ/Dynamics preset.");
                }}
                className="text-[9.5px] text-white/50 hover:text-white"
              >
                Flat
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {VOICE_CHAIN_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.hint}
                  onClick={() => {
                    editStore.setVideoAudioFx(tidyFx({ ...p.fx, gainDb }));
                    setStatus(`Applied "${p.label}" (6-Band EQ + De-Esser + Vocal Comp).`);
                  }}
                  className="py-1.5 px-2 rounded bg-white/[0.06] hover:bg-emerald-500/20 text-left text-[10.5px] font-medium text-white/85 hover:text-emerald-100 ring-1 ring-white/10 transition-colors truncate"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Clip / Channel Gain Trim (dB) */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-white/85">Dialogue Track (A1)</span>
              {targetClip && (
                <button
                  type="button"
                  onClick={() => editStore.updateClipEffects(targetClip.id, { muted: !targetClip.muted })}
                  className={`flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium ${
                    targetClip.muted
                      ? "bg-red-500/25 text-red-200 ring-1 ring-red-400/40"
                      : "bg-white/10 text-white/80 hover:bg-white/15"
                  }`}
                >
                  {targetClip.muted ? <IoVolumeMuteOutline size={12} /> : <IoVolumeHighOutline size={12} />}
                  {targetClip.muted ? "Muted" : "Active"}
                </button>
              )}
            </div>

            <label className="flex items-center gap-2 text-[10px]" title="Independent pre-FX gain trim in dB (does not move volume automation)">
              <span className="w-16 text-white/60">Clip Gain</span>
              <input
                type="range"
                min={-24}
                max={24}
                step={0.5}
                value={gainDb}
                onChange={(e) => commitVideoFx({ gainDb: parseFloat(e.target.value) })}
                className="flex-1 h-1 accent-emerald-400 cursor-pointer"
              />
              <span className="w-12 text-right font-mono text-emerald-300 tabular-nums">
                {gainDb > 0 ? `+${gainDb.toFixed(1)}` : gainDb.toFixed(1)} dB
              </span>
            </label>
          </div>

          {/* Noise Control & Broadcast Cleanup */}
          {targetClip && (
            <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
              <div className="flex items-center justify-between text-[10px] text-white/60">
                <span>AI Noise &amp; Voice Isolation</span>
                <div className="flex items-center gap-1">
                  {(["reduce", "remove"] as const).map((m) => {
                    const active = (cleanup.mode ?? "reduce") === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => patchCleanup({ mode: m }, nr > 0 ? nr : 0.65)}
                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                          active
                            ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/40"
                            : "bg-white/5 text-white/60 hover:text-white"
                        }`}
                      >
                        {m === "reduce" ? "Reduce" : "Voice Isolate"}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="flex items-center gap-2 text-[10px]">
                <span className="w-14 text-white/55">Strength</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={nr}
                  onChange={(e) => patchCleanup({}, parseFloat(e.target.value))}
                  className="flex-1 h-1 accent-emerald-400 cursor-pointer"
                />
                <span className="w-9 text-right font-mono text-white/75 tabular-nums">
                  {Math.round(nr * 100)}%
                </span>
              </label>

              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => patchCleanup({ level: !cleanup.level })}
                  className={`py-1 px-2 rounded text-left transition-colors ${
                    cleanup.level
                      ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                      : "bg-white/5 text-white/65 hover:bg-white/10"
                  }`}
                >
                  Loudness Leveler
                </button>
                <button
                  type="button"
                  onClick={() => patchCleanup({ lowCut: !cleanup.lowCut })}
                  className={`py-1 px-2 rounded text-left transition-colors ${
                    cleanup.lowCut
                      ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                      : "bg-white/5 text-white/65 hover:bg-white/10"
                  }`}
                >
                  80Hz Rumble Cut
                </button>
                <button
                  type="button"
                  onClick={() => patchCleanup({ gate: !cleanup.gate })}
                  className={`py-1 px-2 rounded text-left transition-colors ${
                    cleanup.gate
                      ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                      : "bg-white/5 text-white/65 hover:bg-white/10"
                  }`}
                >
                  Silence Gate
                </button>
                <button
                  type="button"
                  onClick={() =>
                    patchCleanup({
                      hum: cleanup.hum === undefined ? 50 : cleanup.hum === 50 ? 60 : undefined,
                    })
                  }
                  className={`py-1 px-2 rounded text-left transition-colors ${
                    cleanup.hum
                      ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                      : "bg-white/5 text-white/65 hover:bg-white/10"
                  }`}
                >
                  Hum Notch: {cleanup.hum ? `${cleanup.hum}Hz` : "Off"}
                </button>
              </div>

              <label className="flex items-center gap-2 text-[10px]">
                <span className="w-14 text-white/55">Pitch</span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.5}
                  value={pitch}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value);
                    editStore.updateClipEffects(targetClip.id, {
                      pitchSemitones: Math.abs(v) > 0.01 ? v : undefined,
                    });
                  }}
                  className="flex-1 h-1 accent-blue-400 cursor-pointer"
                />
                <span className="w-9 text-right font-mono text-white/75 tabular-nums">
                  {pitch > 0 ? `+${pitch}` : pitch}st
                </span>
              </label>

              {editStore.clips.length > 1 && (
                <button
                  type="button"
                  onClick={applyToAllClips}
                  className="w-full py-1 rounded bg-white/10 hover:bg-white/15 text-[10.5px] text-white/85 flex items-center justify-center gap-1"
                >
                  <IoCheckmarkDoneOutline size={12} />
                  Apply cleanup to all {editStore.clips.length} clips
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: 6-BAND PARAMETRIC EQ + LIVE FFT SPECTRUM ANALYZER          */}
      {/* ================================================================= */}
      {tab === "eq" && (
        <div className="flex flex-col gap-2">
          <ParametricEqGraph
            eq={videoFx.eq}
            meterId={VIDEO_CHANNEL}
            onChange={(nextEq) => commitVideoFx({ eq: nextEq })}
          />
          <p className="text-[9.5px] text-white/45 leading-snug">
            Drag bands to sculpt · Scroll wheel to adjust Q · Double-click a node to bypass.
          </p>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 3: DYNAMICS (COMPRESSOR + GR METER, DE-ESSER, REVERB, WIDTH)  */}
      {/* ================================================================= */}
      {tab === "dyn" && (
        <div className="flex flex-col gap-2.5">
          {/* Compressor + Live Gain-Reduction Bar */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[10.5px] font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!comp}
                  onChange={(e) =>
                    commitVideoFx({ compressor: e.target.checked ? { ...DEFAULT_COMPRESSOR } : undefined })
                  }
                  className="accent-amber-400"
                />
                <span>Compressor</span>
              </label>
              {comp && (
                <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                  GR {compGrDb < -0.1 ? `${compGrDb.toFixed(1)} dB` : "0.0 dB"}
                </span>
              )}
            </div>

            {comp && (
              <>
                {/* Live Amber GR Meter */}
                <div className="w-full h-1.5 rounded bg-white/10 overflow-hidden">
                  <div
                    className="h-full bg-amber-400 transition-all duration-75 ml-auto"
                    style={{ width: `${Math.min(100, Math.abs(compGrDb) * 5)}%` }}
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {COMPRESSOR_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      title={p.hint}
                      onClick={() => commitVideoFx({ compressor: { ...p.comp } })}
                      className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-amber-500/20 text-[9.5px] text-white/80"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                {/* Mini transfer curve + key sliders */}
                <div className="flex items-center gap-2">
                  <svg viewBox="0 0 60 60" className="w-14 h-14 shrink-0 rounded bg-black/50 ring-1 ring-white/10">
                    <line x1={0} y1={60} x2={60} y2={0} stroke="rgba(255,255,255,0.12)" />
                    <path
                      d={Array.from({ length: 31 }, (_, i) => {
                        const inDb = -60 + i * 2;
                        const outDb = Math.min(0, compressorCurveDb(comp, inDb));
                        const x = ((inDb + 60) / 60) * 60;
                        const y = 60 - ((outDb + 60) / 60) * 60;
                        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                      }).join(" ")}
                      fill="none"
                      stroke="#fbbf24"
                      strokeWidth={1.5}
                    />
                  </svg>
                  <div className="flex-1 flex flex-col gap-1">
                    {(
                      [
                        { k: "threshold", label: "Thresh", min: -50, max: 0, step: 1, unit: "dB" },
                        { k: "ratio", label: "Ratio", min: 1, max: 20, step: 0.5, unit: ":1" },
                        { k: "makeup", label: "Makeup", min: 0, max: 24, step: 0.5, unit: "dB" },
                      ] as const
                    ).map((s) => (
                      <label key={s.k} className="flex items-center gap-1.5 text-[10px]">
                        <span className="w-11 text-white/55">{s.label}</span>
                        <input
                          type="range"
                          min={s.min}
                          max={s.max}
                          step={s.step}
                          value={comp[s.k]}
                          onChange={(e) =>
                            commitVideoFx({
                              compressor: { ...comp, [s.k]: parseFloat(e.target.value) } as AudioCompressor,
                            })
                          }
                          className="flex-1 h-1 accent-amber-400 cursor-pointer"
                        />
                        <span className="w-10 text-right font-mono text-white/75">
                          {comp[s.k]}
                          {s.unit}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex items-center gap-1 text-[9.5px]">
                    <span className="text-white/50">Atk</span>
                    <input
                      type="range"
                      min={1}
                      max={150}
                      step={1}
                      value={comp.attack}
                      onChange={(e) => commitVideoFx({ compressor: { ...comp, attack: parseFloat(e.target.value) } })}
                      className="flex-1 h-1 accent-amber-400"
                    />
                    <span className="font-mono text-white/70 w-9 text-right">{comp.attack}ms</span>
                  </label>
                  <label className="flex items-center gap-1 text-[9.5px]">
                    <span className="text-white/50">Rel</span>
                    <input
                      type="range"
                      min={20}
                      max={800}
                      step={10}
                      value={comp.release}
                      onChange={(e) => commitVideoFx({ compressor: { ...comp, release: parseFloat(e.target.value) } })}
                      className="flex-1 h-1 accent-amber-400"
                    />
                    <span className="font-mono text-white/70 w-10 text-right">{comp.release}ms</span>
                  </label>
                </div>
              </>
            )}
          </div>

          {/* Broadcast De-Esser */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <label className="flex items-center gap-1.5 text-[10.5px] font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={deesser.enabled}
                onChange={(e) => commitVideoFx({ deesser: { ...deesser, enabled: e.target.checked } })}
                className="accent-sky-400"
              />
              <span>Broadcast De-Esser (Sibilance)</span>
            </label>
            {deesser.enabled && (
              <>
                <label className="flex items-center gap-2 text-[10px]">
                  <span className="w-12 text-white/55">Freq</span>
                  <input
                    type="range"
                    min={4000}
                    max={10000}
                    step={100}
                    value={deesser.freqHz}
                    onChange={(e) => commitVideoFx({ deesser: { ...deesser, freqHz: parseFloat(e.target.value) } })}
                    className="flex-1 h-1 accent-sky-400"
                  />
                  <span className="w-12 text-right font-mono text-white/75">{(deesser.freqHz / 1000).toFixed(1)} kHz</span>
                </label>
                <label className="flex items-center gap-2 text-[10px]">
                  <span className="w-12 text-white/55">Amount</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={deesser.amount}
                    onChange={(e) => commitVideoFx({ deesser: { ...deesser, amount: parseFloat(e.target.value) } })}
                    className="flex-1 h-1 accent-sky-400"
                  />
                  <span className="w-12 text-right font-mono text-white/75">{Math.round(deesser.amount * 100)}%</span>
                </label>
              </>
            )}
          </div>

          {/* Studio Reverb Send */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <label className="flex items-center gap-1.5 text-[10.5px] font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={reverb.enabled}
                onChange={(e) => commitVideoFx({ reverb: { ...reverb, enabled: e.target.checked } })}
                className="accent-purple-400"
              />
              <span>Studio Space Reverb</span>
            </label>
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
                          commitVideoFx({
                            reverb: { ...reverb, preset: pid, decay: p.decay, damping: p.damping, mix: p.defaultMix },
                          })
                        }
                        className={`py-1 rounded text-[9.5px] ${
                          active
                            ? "bg-purple-500/30 text-purple-100 ring-1 ring-purple-400/50"
                            : "bg-white/5 text-white/65 hover:text-white"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
                <label className="flex items-center gap-2 text-[10px]">
                  <span className="w-12 text-white/55">Mix</span>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={reverb.mix}
                    onChange={(e) => commitVideoFx({ reverb: { ...reverb, mix: parseFloat(e.target.value) } })}
                    className="flex-1 h-1 accent-purple-400"
                  />
                  <span className="w-11 text-right font-mono text-white/75">{Math.round(reverb.mix * 100)}%</span>
                </label>
                <label className="flex items-center gap-2 text-[10px]">
                  <span className="w-12 text-white/55">Decay</span>
                  <input
                    type="range"
                    min={0.2}
                    max={4.0}
                    step={0.1}
                    value={reverb.decay}
                    onChange={(e) => commitVideoFx({ reverb: { ...reverb, decay: parseFloat(e.target.value) } })}
                    className="flex-1 h-1 accent-purple-400"
                  />
                  <span className="w-11 text-right font-mono text-white/75">{reverb.decay.toFixed(1)}s</span>
                </label>
              </>
            )}
          </div>

          {/* Stereo Imaging (Mid-Side Width & Pan) */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              Stereo Imaging (Mid-Side)
            </span>
            <label className="flex items-center gap-2 text-[10px]">
              <span className="w-12 text-white/55">Width</span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={width}
                onChange={(e) => commitVideoFx({ width: parseFloat(e.target.value) })}
                className="flex-1 h-1 accent-teal-400"
              />
              <span className="w-12 text-right font-mono text-white/75">
                {width === 0 ? "Mono" : `${Math.round(width * 100)}%`}
              </span>
            </label>
            <label className="flex items-center gap-2 text-[10px]">
              <span className="w-12 text-white/55">Pan</span>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.02}
                value={pan}
                onChange={(e) => commitVideoFx({ pan: parseFloat(e.target.value) })}
                className="flex-1 h-1 accent-teal-400"
              />
              <span className="w-12 text-right font-mono text-white/75">
                {Math.abs(pan) < 0.02 ? "C" : `${Math.round(Math.abs(pan) * 100)}${pan < 0 ? "L" : "R"}`}
              </span>
            </label>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 4: MASTER EBU R128 METERS, LIMITER, BUS MIX & PLUGINS         */}
      {/* ================================================================= */}
      {tab === "master" && (
        <div className="flex flex-col gap-2.5">
          {/* Live EBU R128 Master Loudness Console */}
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
                Master EBU R128 Loudness
              </span>
              <button
                type="button"
                onClick={resetMasterLoudness}
                className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[9.5px] text-white/70"
              >
                Reset
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="p-1.5 rounded bg-white/[0.04]">
                <div className="text-[9px] text-white/45">MOMENTARY</div>
                <div className="font-mono text-xs font-semibold text-white">
                  {fmtLufs(masterReading.momentary)}
                </div>
              </div>
              <div className="p-1.5 rounded bg-white/[0.04]">
                <div className="text-[9px] text-white/45">SHORT-TERM</div>
                <div className="font-mono text-xs font-semibold text-emerald-300">
                  {fmtLufs(masterReading.shortTerm)}
                </div>
              </div>
              <div className="p-1.5 rounded bg-white/[0.04]">
                <div className="text-[9px] text-white/45">INTEGRATED</div>
                <div className="font-mono text-xs font-semibold text-sky-300">
                  {fmtLufs(masterReading.integrated)}
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono text-white/70">
              <span>True Peak L: {fmtDbTp(masterReading.truePeakL)} dBTP</span>
              <span>R: {fmtDbTp(masterReading.truePeakR)} dBTP</span>
            </div>

            {/* Master Trim & True-Peak Limiter */}
            <label className="flex items-center gap-2 text-[10px] pt-1 border-t border-white/10">
              <span className="w-16 text-white/60">Master Trim</span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={master.trimDb ?? 0}
                onChange={(e) => editStore.setMaster({ ...master, trimDb: parseFloat(e.target.value) })}
                className="flex-1 h-1 accent-emerald-400"
              />
              <span className="w-12 text-right font-mono text-white/75">
                {(master.trimDb ?? 0) > 0 ? `+${(master.trimDb ?? 0).toFixed(1)}` : (master.trimDb ?? 0).toFixed(1)} dB
              </span>
            </label>

            <label className="flex items-center justify-between text-[10.5px] cursor-pointer">
              <span>True-Peak Brickwall Limiter</span>
              <input
                type="checkbox"
                checked={!!master.limiter}
                onChange={(e) =>
                  editStore.setMaster({
                    ...master,
                    limiter: e.target.checked ? { ...DEFAULT_LIMITER } : undefined,
                  })
                }
                className="accent-emerald-400"
              />
            </label>
            {master.limiter && (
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
                      setStatus(`Master limiter armed for ${t.label} (${t.lufs} LUFS, ${t.ceilingDb} dBTP).`);
                    }}
                    className="py-1 px-1.5 rounded bg-white/5 hover:bg-emerald-500/20 text-[9.5px] text-white/80"
                  >
                    {t.label} ({t.lufs})
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Music & Voiceover Overlay Bus */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
            <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              <IoMusicalNotesOutline size={12} />
              Music &amp; Voiceover Bus ({editStore.audioOverlays.length})
            </span>
            {editStore.audioOverlays.length === 0 ? (
              <p className="text-[10px] text-white/45">
                No extra audio tracks yet. Add music or voiceover from the Audio rail.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto">
                {editStore.audioOverlays.map((ov, idx) => (
                  <div key={ov.id} className="p-1.5 rounded bg-white/[0.04] flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="truncate font-medium text-white/85">
                        A{idx + 2} · {ov.label || ov.src.split(/[\\/]/).pop()}
                      </span>
                      <span className="font-mono text-emerald-300 tabular-nums shrink-0">
                        {Math.round(ov.volume * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={2}
                      step={0.05}
                      value={ov.volume}
                      onChange={(e) =>
                        editStore.updateAudioOverlayContent(ov.id, { volume: parseFloat(e.target.value) })
                      }
                      className="w-full h-1 accent-emerald-400 cursor-pointer"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* System VST3 / CLAP / AU Plugin Scanner */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
                System Plugins (VST3 / CLAP / AU)
              </span>
              <button
                type="button"
                disabled={scanning}
                onClick={() => void handleScanPlugins()}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[10px] text-white/85 disabled:opacity-50"
              >
                <IoScanOutline size={11} />
                {scanning ? "Scanning…" : "Scan"}
              </button>
            </div>
            {plugins && plugins.length > 0 && (
              <div className="flex flex-col gap-1 max-h-24 overflow-y-auto">
                {plugins.slice(0, 12).map((p) => (
                  <div key={p.id} title={p.path} className="flex items-center justify-between px-2 py-1 rounded bg-white/[0.04] text-[10px]">
                    <span className="truncate text-white/80">{p.name}</span>
                    <span className="uppercase font-mono text-[9px] text-sky-300 shrink-0">{p.format}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {status && <p className="text-[10px] text-emerald-300/90 leading-snug">{status}</p>}
    </div>
  );
};

export default FairlightAudioPanel;
