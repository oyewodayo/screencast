// components/docker/AudioFxEditor.tsx
//
// Pro Broadcast Channel FX Rack used inside the floating/docked Mixer console:
//   - Full 6-Band Parametric EQ over live 60 fps FFT Spectrum Analyzer (ParametricEqGraph)
//   - Machined StudioRotaryKnob rack for Compressor (with live transfer curve & GR meter),
//     Broadcast De-Esser, Studio Space Reverb, Mid-Side Stereo Width & Pan.
// Sample-exact match between AudioWorklet preview and double-precision FFmpeg export.

import React, { useEffect, useState } from "react";
import {
  COMPRESSOR_PRESETS,
  DEFAULT_COMPRESSOR,
  DEFAULT_DEESSER,
  DEFAULT_REVERB,
  REVERB_PRESETS,
  VOICE_CHAIN_PRESETS,
  compressorCurveDb,
  presetMatching,
  tidyFx,
  type AudioCompressor,
  type AudioFx,
  type ReverbPresetId,
} from "../../utils/audioFx";
import { readGainReductionDb } from "../../utils/mixerGraph";
import { ParametricEqGraph } from "../../editor/studio/ParametricEqGraph";
import { StudioGrBar, StudioRotaryKnob } from "../../editor/studio/StudioAudioControls";

interface AudioFxEditorProps {
  fx: AudioFx | undefined;
  meterId?: string;
  onChange: (fx: AudioFx | undefined) => void;
}

const fmtPan = (pan: number) =>
  Math.abs(pan) < 0.02 ? "C" : `${Math.round(Math.abs(pan) * 100)}${pan < 0 ? "L" : "R"}`;

const CompCurve: React.FC<{ comp: AudioCompressor }> = ({ comp }) => {
  const S = 64;
  const toXY = (db: number) => S - ((db + 60) / 60) * S;
  const pts = Array.from({ length: 61 }, (_, i) => {
    const inDb = -60 + i;
    const out = Math.min(0, compressorCurveDb(comp, inDb));
    return `${i === 0 ? "M" : "L"}${(((inDb + 60) / 60) * S).toFixed(1)},${toXY(out).toFixed(1)}`;
  }).join(" ");
  const tx = ((comp.threshold + 60) / 60) * S;
  return (
    <svg
      viewBox={`0 0 ${S} ${S}`}
      className="w-16 h-16 shrink-0 rounded bg-[#07090d] border border-white/10 shadow-[inset_0_1px_6px_rgba(0,0,0,0.85)]"
      role="img"
      aria-label="Compressor curve"
    >
      <line x1={0} y1={S} x2={S} y2={0} stroke="rgba(255,255,255,0.12)" />
      <line x1={tx} x2={tx} y1={0} y2={S} stroke="rgba(251,191,36,0.4)" strokeDasharray="2 2" />
      <path d={pts} fill="none" stroke="#fbbf24" strokeWidth={1.7} />
    </svg>
  );
};

const AudioFxEditor: React.FC<AudioFxEditorProps> = ({ fx, meterId, onChange }) => {
  const [subTab, setSubTab] = useState<"eq" | "dyn">("eq");
  const [grDb, setGrDb] = useState(0);

  const comp = fx?.compressor;
  const deesser = fx?.deesser ?? DEFAULT_DEESSER;
  const reverb = fx?.reverb ?? DEFAULT_REVERB;
  const width = fx?.width ?? 1;
  const pan = fx?.pan ?? 0;
  const gainDb = fx?.gainDb ?? 0;

  useEffect(() => {
    if (subTab !== "dyn" || !comp || !meterId) {
      setGrDb(0);
      return;
    }
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now - last < 75) return;
      last = now;
      setGrDb(readGainReductionDb(meterId));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [subTab, comp, meterId]);

  const commit = (patch: Partial<AudioFx>) => onChange(tidyFx({ ...fx, ...patch }));
  const setComp = (patch: Partial<AudioCompressor>) =>
    commit({ compressor: { ...(comp ?? DEFAULT_COMPRESSOR), ...patch } });

  return (
    <div className="flex flex-col gap-2">
      {/* Sub-Tabs + Quick Studio Presets */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex p-0.5 rounded-md bg-black/50 border border-white/[0.08]">
          {(
            [
              { id: "eq", label: "6-Band EQ" },
              { id: "dyn", label: "Dynamics & Space" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-2.5 py-1 rounded text-[10px] font-semibold transition-colors ${
                subTab === t.id
                  ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/45"
                  : "text-neutral-400 hover:text-neutral-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 overflow-x-auto">
          {VOICE_CHAIN_PRESETS.slice(0, 3).map((p) => (
            <button
              key={p.id}
              type="button"
              title={p.hint}
              onClick={() => onChange(tidyFx({ ...p.fx, gainDb, pan }))}
              className="px-1.5 py-0.5 rounded bg-[#181a21] hover:bg-emerald-500/20 border border-white/[0.08] text-[9px] text-neutral-300 hover:text-emerald-100 whitespace-nowrap"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {subTab === "eq" ? (
        <ParametricEqGraph
          eq={fx?.eq}
          meterId={meterId}
          onChange={(nextEq) => commit({ eq: nextEq })}
        />
      ) : (
        <div className="grid grid-cols-1 @[480px]:grid-cols-2 gap-2">
          {/* Compressor Hardware Rack */}
          <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-[#12141a] border border-white/[0.09]">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[10.5px] font-semibold text-neutral-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!comp}
                  onChange={(e) => commit({ compressor: e.target.checked ? { ...DEFAULT_COMPRESSOR } : undefined })}
                  className="accent-amber-400"
                />
                Compressor
              </label>
              {comp && (
                <div className="flex items-center gap-1">
                  {COMPRESSOR_PRESETS.map((p) => {
                    const active = presetMatching(COMPRESSOR_PRESETS, comp) === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        title={p.hint}
                        onClick={() => commit({ compressor: { ...p.comp } })}
                        className={`px-1.5 py-0.5 rounded text-[8.5px] border ${
                          active
                            ? "bg-amber-400/20 text-amber-200 border-amber-400/50"
                            : "bg-white/[0.04] text-neutral-400 border-white/[0.07] hover:text-white"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {comp && (
              <>
                <StudioGrBar grDb={grDb} />
                <div className="flex items-center gap-2.5">
                  <CompCurve comp={comp} />
                  <div className="flex-1 grid grid-cols-3 gap-1.5 place-items-center">
                    <StudioRotaryKnob
                      label="Thresh"
                      value={comp.threshold}
                      min={-60}
                      max={0}
                      step={1}
                      resetTo={-18}
                      tone="amber"
                      size={34}
                      valueLabel={`${comp.threshold}dB`}
                      onChange={(v) => setComp({ threshold: v })}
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
                      onChange={(v) => setComp({ ratio: v })}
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
                      onChange={(v) => setComp({ makeup: v })}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-white/[0.06] place-items-center">
                  <StudioRotaryKnob
                    label="Attack"
                    value={comp.attack}
                    min={1}
                    max={200}
                    step={1}
                    resetTo={10}
                    tone="amber"
                    size={30}
                    valueLabel={`${comp.attack}ms`}
                    onChange={(v) => setComp({ attack: v })}
                  />
                  <StudioRotaryKnob
                    label="Release"
                    value={comp.release}
                    min={20}
                    max={1000}
                    step={10}
                    resetTo={120}
                    tone="amber"
                    size={30}
                    valueLabel={`${comp.release}ms`}
                    onChange={(v) => setComp({ release: v })}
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
                    onChange={(v) => setComp({ knee: v })}
                  />
                </div>
              </>
            )}
          </div>

          {/* De-Esser, Reverb & Stereo Imaging Rack */}
          <div className="flex flex-col gap-2">
            {/* De-Esser + Reverb */}
            <div className="p-2.5 rounded-lg bg-[#12141a] border border-white/[0.09] flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10px] font-semibold text-neutral-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deesser.enabled}
                    onChange={(e) => commit({ deesser: { ...deesser, enabled: e.target.checked } })}
                    className="accent-sky-400"
                  />
                  De-Esser
                </label>
                <label className="flex items-center gap-1.5 text-[10px] font-semibold text-neutral-100 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reverb.enabled}
                    onChange={(e) => commit({ reverb: { ...reverb, enabled: e.target.checked } })}
                    className="accent-purple-400"
                  />
                  Studio Reverb
                </label>
              </div>

              {reverb.enabled && (
                <div className="grid grid-cols-4 gap-1">
                  {(["room", "studio", "plate", "hall"] as ReverbPresetId[]).map((pid) => {
                    const p = REVERB_PRESETS[pid];
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() =>
                          commit({
                            reverb: { ...reverb, preset: pid, decay: p.decay, damping: p.damping, mix: p.defaultMix },
                          })
                        }
                        className={`py-0.5 rounded text-[8.5px] border ${
                          reverb.preset === pid
                            ? "bg-purple-500/25 text-purple-200 border-purple-400/50"
                            : "bg-white/[0.04] text-neutral-400 border-white/[0.07]"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-4 gap-1 place-items-center">
                <StudioRotaryKnob
                  label="De-Ess"
                  value={deesser.amount}
                  min={0}
                  max={1}
                  step={0.05}
                  resetTo={0.4}
                  disabled={!deesser.enabled}
                  tone="sky"
                  size={32}
                  valueLabel={`${Math.round(deesser.amount * 100)}%`}
                  onChange={(v) => commit({ deesser: { ...deesser, amount: v, enabled: true } })}
                />
                <StudioRotaryKnob
                  label="Rev Mix"
                  value={reverb.mix}
                  min={0}
                  max={0.85}
                  step={0.02}
                  resetTo={0.18}
                  disabled={!reverb.enabled}
                  tone="violet"
                  size={32}
                  valueLabel={`${Math.round(reverb.mix * 100)}%`}
                  onChange={(v) => commit({ reverb: { ...reverb, mix: v, enabled: true } })}
                />
                <StudioRotaryKnob
                  label="Width"
                  value={width}
                  min={0}
                  max={2}
                  step={0.05}
                  resetTo={1}
                  tone="teal"
                  size={32}
                  valueLabel={width === 0 ? "Mono" : `${Math.round(width * 100)}%`}
                  onChange={(v) => commit({ width: v })}
                />
                <StudioRotaryKnob
                  label="Pan"
                  value={pan}
                  min={-1}
                  max={1}
                  step={0.02}
                  resetTo={0}
                  bipolar
                  tone="emerald"
                  size={32}
                  valueLabel={fmtPan(pan)}
                  onChange={(v) => commit({ pan: v })}
                />
              </div>
            </div>

            {/* Pre-FX Gain Trim */}
            <div className="p-2 rounded-lg bg-[#12141a] border border-white/[0.09] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold text-neutral-200">Pre-FX Gain Trim</div>
                <div className="text-[9px] text-neutral-500">Adjusts input level before EQ &amp; Comp</div>
              </div>
              <StudioRotaryKnob
                value={gainDb}
                min={-24}
                max={24}
                step={0.5}
                resetTo={0}
                bipolar
                tone="emerald"
                size={34}
                valueLabel={`${gainDb > 0 ? "+" : ""}${gainDb.toFixed(1)}dB`}
                onChange={(v) => commit({ gainDb: v })}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AudioFxEditor;
