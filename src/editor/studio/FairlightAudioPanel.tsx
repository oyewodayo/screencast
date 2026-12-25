// src/editor/studio/FairlightAudioPanel.tsx
//
// DaVinci Fairlight–inspired Audio Workspace Panel (mounted on `activePage === "audio"`):
//   - Live active-clip voice processing (Mute, Noise Reduction / RNNoise Voice Isolation,
//     80Hz Low-Cut, 50/60Hz Hum Notch, Noise Gate, Auto Loudness Leveller, Pitch Shift)
//     wired directly to `editStore` (audible live via Web Audio worklet + exact FFmpeg export).
//   - Multi-track Audio Overlay Mixer (Music / Voiceover faders & mute).
//   - Local VST3 / CLAP / AU audio plugin scanner (`engineScanAudioPlugins`).

import React, { useMemo, useState } from "react";
import {
  IoCheckmarkDoneOutline,
  IoMusicalNotesOutline,
  IoRefreshOutline,
  IoScanOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import type { AudioCleanup } from "../../utils/videoEditTypes";
import { useEditor } from "../EditorContext";
import {
  engineScanAudioPlugins,
  type EngineDiscoveredAudioPlugin,
} from "../engineClient";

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

export const FairlightAudioPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId } = useEditor();
  const [plugins, setPlugins] = useState<EngineDiscoveredAudioPlugin[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const targetClip = useMemo(() => {
    const byId = (id: string | null | undefined) =>
      id ? editStore.clips.find((c) => c.id === id) : undefined;
    return byId(activeClipEffects?.id) ?? byId(primarySelectedClipId) ?? editStore.clips[0] ?? null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  const clipIndex = targetClip ? editStore.clips.findIndex((c) => c.id === targetClip.id) : -1;
  const cleanup: AudioCleanup = targetClip?.audioCleanup ?? {};
  const nr = targetClip?.noiseReduction ?? 0;
  const pitch = targetClip?.pitchSemitones ?? 0;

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
    setStatus(`Applied audio chain to all ${editStore.clips.length} clips.`);
  };

  const resetClipAudio = () => {
    if (!targetClip) return;
    editStore.updateClipEffects(targetClip.id, {
      muted: undefined,
      noiseReduction: undefined,
      audioCleanup: undefined,
      pitchSemitones: undefined,
    });
    setStatus("Reset audio processing on this clip.");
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

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold">
            Fairlight Audio{targetClip ? ` · Clip ${clipIndex + 1}` : ""}
          </div>
          <div className="text-[10px] text-white/50 truncate">
            Live Web Audio preview + exact FFmpeg export
          </div>
        </div>
        {targetClip && (
          <button
            type="button"
            onClick={resetClipAudio}
            title="Reset clip audio processing"
            className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/60 hover:text-white"
          >
            <IoRefreshOutline size={12} />
          </button>
        )}
      </div>

      {/* Primary Clip Channel Strip */}
      {targetClip ? (
        <div className="flex flex-col gap-2.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-white/85">Dialogue / Clip Track (A1)</span>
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
          </div>

          {/* Noise Reduction Mode + Strength */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[10px] text-white/60">
              <span>Noise Control</span>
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
          </div>

          {/* Broadcast Dynamics & Filters */}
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
              Loudness Leveler (-14 LUFS)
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
              Silence Noise Gate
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

          {/* Pitch Shift */}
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
              Apply audio chain to all {editStore.clips.length} clips
            </button>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-white/50">Add a clip to mix audio.</p>
      )}

      {/* Music & Voiceover Overlay Tracks */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          <IoMusicalNotesOutline size={12} />
          Music &amp; Voiceover Bus ({editStore.audioOverlays.length})
        </span>
        {editStore.audioOverlays.length === 0 ? (
          <p className="text-[10px] text-white/45">
            No added music or voiceover tracks yet. Use the Audio tab on the left rail to add tracks.
          </p>
        ) : (
          <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto">
            {editStore.audioOverlays.map((ov, idx) => (
              <div
                key={ov.id}
                className="p-2 rounded bg-white/[0.04] ring-1 ring-white/10 flex flex-col gap-1"
              >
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
                    editStore.updateAudioOverlayContent(ov.id, {
                      volume: parseFloat(e.target.value),
                    })
                  }
                  className="w-full h-1 accent-emerald-400 cursor-pointer"
                />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* System VST3 / CLAP / AU Plugin Scanner */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
            Audio Plugins (VST3 / CLAP / AU)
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
          <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
            {plugins.slice(0, 12).map((p) => (
              <div
                key={p.id}
                title={p.path}
                className="flex items-center justify-between px-2 py-1 rounded bg-white/[0.04] text-[10px]"
              >
                <span className="truncate text-white/80">{p.name}</span>
                <span className="uppercase font-mono text-[9px] text-sky-300 shrink-0">{p.format}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {status && <p className="text-[10px] text-emerald-300/90 leading-snug">{status}</p>}
    </div>
  );
};

export default FairlightAudioPanel;
