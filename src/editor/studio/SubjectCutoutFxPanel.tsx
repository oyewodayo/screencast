// src/editor/studio/SubjectCutoutFxPanel.tsx
//
// 1-Click AI Subject Cutout & Flash FX Studio Panel.
// Mounted inside StudioLeftRail's Transitions & FX tabs so creators can apply viral CapCut /
// After Effects style subject silhouette flashes, crisp glowing outlines, ghost clone bursts,
// sticker pop-ins, spotlight dims, RGB chromatic splits, and radiant halo glows in 1 click.

import React, { useMemo, useState } from "react";
import {
  IoArrowUndoOutline,
  IoCheckmarkCircleOutline,
  IoColorWandOutline,
  IoFlashOutline,
  IoOptionsOutline,
  IoSparklesOutline,
  IoVolumeHighOutline,
} from "react-icons/io5";
import { useEditor } from "../EditorContext";
import { trackEvent } from "../../utils/telemetry";
import {
  SUBJECT_CUTOUT_FX_PRESETS,
  SUBJECT_FX_COLOR_SWATCHES,
  generateSubjectCutoutFx,
  getSubjectCutoutPreset,
  resolveSubjectCutoutTarget,
  type SubjectCutoutFxMode,
  type SubjectCutoutFxPreset,
  type SubjectCutoutFxPresetId,
} from "../../utils/subjectCutoutFx";
import { clipOutputDuration } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";

interface Props {
  defaultMode: SubjectCutoutFxMode;
  searchQuery?: string;
  primaryTargetClipId?: string | null;
}

const CUT_PACING_OPTIONS = [
  { label: "Snappy", sec: 0.28 },
  { label: "Classic", sec: 0.38 },
  { label: "Dramatic", sec: 0.56 },
] as const;

const PLAYHEAD_PACING_OPTIONS = [
  { label: "Quick", sec: 0.75 },
  { label: "Classic", sec: 1.25 },
  { label: "Hold", sec: 2.0 },
] as const;

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${m}:${rem.toFixed(1).padStart(4, "0")}`;
}

export const SubjectCutoutFxPanel: React.FC<Props> = ({
  defaultMode,
  searchQuery = "",
  primaryTargetClipId,
}) => {
  const { editStore, commandBus } = useEditor();
  const hasCuts = editStore.clips.length >= 2;
  const [mode, setMode] = useState<SubjectCutoutFxMode>(
    defaultMode === "cut" && !hasCuts ? "playhead" : defaultMode
  );
  const [selectedPresetId, setSelectedPresetId] = useState<SubjectCutoutFxPresetId>(
    defaultMode === "cut" ? "white-silhouette-flash" : "spotlight-outline"
  );
  const [color, setColor] = useState<string>(
    getSubjectCutoutPreset(defaultMode === "cut" ? "white-silhouette-flash" : "spotlight-outline").defaultColor
  );
  const [thickness, setThickness] = useState<"thin" | "medium" | "bold">("medium");
  const [glow, setGlow] = useState<"crisp" | "soft" | "intense">("soft");
  const [durationSec, setDurationSec] = useState<number>(defaultMode === "cut" ? 0.38 : 1.25);
  const [includeFlashTransition, setIncludeFlashTransition] = useState(true);
  const [includeCutSound, setIncludeCutSound] = useState(true);
  const [showCustomize, setShowCustomize] = useState(false);
  const [selectedCutClipId, setSelectedCutClipId] = useState<string>("");

  const [busyStatus, setBusyStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastApplied, setLastApplied] = useState<{ label: string; atTime: number } | null>(null);

  const effectiveMode: SubjectCutoutFxMode = mode === "cut" && !hasCuts ? "playhead" : mode;
  const activePreset = useMemo(() => getSubjectCutoutPreset(selectedPresetId), [selectedPresetId]);

  const cutChoices = useMemo(() => {
    const out: { clipId: string; index: number; cutTime: number }[] = [];
    let cursor = 0;
    for (let i = 0; i < editStore.clips.length; i++) {
      if (i >= 1) {
        out.push({ clipId: editStore.clips[i].id, index: i, cutTime: cursor });
      }
      cursor += clipOutputDuration(editStore.clips[i]);
    }
    return out;
  }, [editStore.clips]);

  const q = searchQuery.trim().toLowerCase();
  const visiblePresets = useMemo(() => {
    const list = SUBJECT_CUTOUT_FX_PRESETS.filter(
      (p) =>
        !q ||
        p.label.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.badge.toLowerCase().includes(q)
    );
    // Prioritize transitions first when in cut mode, accents first when in playhead mode.
    return [...list].sort((a, b) => {
      const aMatch = effectiveMode === "cut" ? a.category === "transition" : a.category === "accent";
      const bMatch = effectiveMode === "cut" ? b.category === "transition" : b.category === "accent";
      return aMatch === bMatch ? 0 : aMatch ? -1 : 1;
    });
  }, [q, effectiveMode]);

  const pickPreset = (preset: SubjectCutoutFxPreset) => {
    setSelectedPresetId(preset.id);
    setColor(preset.defaultColor);
    setThickness(preset.defaultThickness);
    setGlow(preset.defaultGlow);
    if (effectiveMode === "cut") {
      setDurationSec(preset.category === "transition" ? preset.defaultDurationSec : 0.42);
    } else {
      setDurationSec(preset.category === "accent" ? preset.defaultDurationSec : 1.1);
    }
    setError(null);
  };

  const switchMode = (next: SubjectCutoutFxMode) => {
    setMode(next);
    setError(null);
    if (next === "cut") {
      setDurationSec(activePreset.category === "transition" ? activePreset.defaultDurationSec : 0.38);
    } else {
      setDurationSec(activePreset.category === "accent" ? activePreset.defaultDurationSec : 1.25);
    }
  };

  const handleApply = async (overridePreset?: SubjectCutoutFxPreset) => {
    if (busyStatus) return;
    const preset = overridePreset ?? activePreset;
    const playhead = getPlayheadOutputTime();
    const preferredClipId = selectedCutClipId || primaryTargetClipId || undefined;
    const target = resolveSubjectCutoutTarget(editStore.clips, effectiveMode, playhead, preferredClipId);
    if (!target) {
      setError(
        effectiveMode === "cut"
          ? "Split your video into at least 2 clips to apply a Cutout Flash transition, or switch to At Playhead mode."
          : "Add a video clip to the timeline first."
      );
      return;
    }

    const useColor = overridePreset ? overridePreset.defaultColor : color;
    const useThickness = overridePreset ? overridePreset.defaultThickness : thickness;
    const useGlow = overridePreset ? overridePreset.defaultGlow : glow;
    const useDuration = overridePreset
      ? effectiveMode === "cut"
        ? overridePreset.category === "transition"
          ? overridePreset.defaultDurationSec
          : 0.42
        : overridePreset.category === "accent"
          ? overridePreset.defaultDurationSec
          : 1.15
      : durationSec;

    setError(null);
    setLastApplied(null);
    setBusyStatus("Preparing AI cutout…");
    try {
      const plan = await generateSubjectCutoutFx(
        target,
        {
          presetId: preset.id,
          mode: effectiveMode,
          color: useColor,
          thickness: useThickness,
          glow: useGlow,
          durationSec: useDuration,
          includeFlashTransition,
          includeCutSound,
        },
        (msg) => setBusyStatus(msg)
      );
      editStore.applySubjectCutoutFx(plan);
      trackEvent("cutout_fx_applied", {
        preset: preset.id,
        mode: effectiveMode,
        category: "video_editor",
      });

      // Jump just before the effect so the creator can immediately press Play and preview it!
      const previewSeek = Math.max(0, target.anchorOutputTime - (effectiveMode === "cut" ? useDuration + 0.45 : 0.35));
      void commandBus.dispatch({ type: "transport.seek", outputTime: previewSeek }, "ui");

      setLastApplied({ label: preset.shortLabel, atTime: target.anchorOutputTime });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || "Couldn't generate AI Subject Cutout FX.");
    } finally {
      setBusyStatus(null);
    }
  };

  if (visiblePresets.length === 0) return null;

  const pacingOptions = effectiveMode === "cut" ? CUT_PACING_OPTIONS : PLAYHEAD_PACING_OPTIONS;

  return (
    <div className="p-2.5 rounded-xl bg-gradient-to-br from-sky-500/[0.12] via-indigo-500/[0.08] to-fuchsia-500/[0.10] border border-sky-400/25 space-y-2.5">
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-sky-200 flex items-center gap-1.5">
          <IoFlashOutline size={13} className="text-amber-300 shrink-0" />
          AI Subject Flash FX
        </span>
        <span className="px-1.5 py-0.5 rounded-full bg-white/10 text-[9px] font-medium text-sky-100">
          100% Local AI
        </span>
      </div>

      {/* Mode Switcher: On Cut vs At Playhead */}
      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-black/35 border border-white/10 text-[10.5px]">
        <button
          type="button"
          disabled={!hasCuts}
          onClick={() => switchMode("cut")}
          title={hasCuts ? "Pop incoming subject cutout right before a clip cut + white flash" : "Split or add a second clip to enable cut transitions"}
          className={`py-1 px-1.5 rounded-md font-medium transition-colors ${
            effectiveMode === "cut"
              ? "bg-sky-500 text-white shadow-sm"
              : hasCuts
                ? "text-neutral-300 hover:text-white"
                : "text-neutral-600 cursor-not-allowed"
          }`}
        >
          On Cut
        </button>
        <button
          type="button"
          onClick={() => switchMode("playhead")}
          title="Freeze & highlight the speaker right at the current playhead"
          className={`py-1 px-1.5 rounded-md font-medium transition-colors ${
            effectiveMode === "playhead"
              ? "bg-fuchsia-500 text-white shadow-sm"
              : "text-neutral-300 hover:text-white"
          }`}
        >
          At Playhead
        </button>
      </div>

      {/* Cut selector when multiple cuts exist */}
      {effectiveMode === "cut" && cutChoices.length > 1 && (
        <div className="flex items-center justify-between gap-1.5 text-[10px]">
          <span className="text-neutral-400 shrink-0">Target cut</span>
          <select
            value={selectedCutClipId}
            onChange={(e) => setSelectedCutClipId(e.target.value)}
            className="flex-1 min-w-0 bg-neutral-900/90 border border-white/15 rounded-md px-1.5 py-1 text-[10.5px] text-neutral-100 outline-none focus:border-sky-400"
          >
            <option value="">Auto (selected / nearest cut)</option>
            {cutChoices.map((c) => (
              <option key={c.clipId} value={c.clipId}>
                Cut #{c.index} · at {fmtTime(c.cutTime)}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* 8 Standout Presets Grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {visiblePresets.map((preset) => {
          const isSelected = selectedPresetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={!!busyStatus}
              onClick={() => pickPreset(preset)}
              onDoubleClick={() => {
                pickPreset(preset);
                void handleApply(preset);
              }}
              title={`${preset.description} (Double-click to apply immediately)`}
              className={`group relative px-2 py-2 rounded-lg text-left border transition-all ${
                isSelected
                  ? "bg-white/[0.13] border-sky-300/80 shadow-[0_0_14px_rgba(56,189,248,0.22)]"
                  : "bg-black/30 hover:bg-white/[0.08] border-white/[0.09]"
              } ${busyStatus ? "opacity-60 cursor-wait" : ""}`}
            >
              <div className="flex items-center justify-between gap-1 mb-1">
                <span className={`h-1.5 w-8 rounded-full bg-gradient-to-r ${preset.accentGradient}`} />
                <span className="text-[8.5px] font-semibold uppercase tracking-wide px-1 py-0.2 rounded bg-white/10 text-white/80">
                  {preset.badge}
                </span>
              </div>
              <div className="text-[11px] font-semibold text-white truncate">{preset.shortLabel}</div>
              <div className="text-[9.5px] text-neutral-400 leading-tight line-clamp-2 mt-0.5">
                {preset.description}
              </div>
            </button>
          );
        })}
      </div>

      {/* Collapsible Style Customization */}
      <div className="pt-0.5">
        <button
          type="button"
          onClick={() => setShowCustomize((v) => !v)}
          className="w-full flex items-center justify-between text-[10px] text-neutral-300 hover:text-white py-0.5"
        >
          <span className="flex items-center gap-1 font-medium">
            <IoOptionsOutline size={12} className="text-sky-300" />
            Customize Color, Outline &amp; Speed
          </span>
          <span className="text-[9.5px] text-neutral-400">{showCustomize ? "Hide" : "Show"}</span>
        </button>

        {showCustomize && (
          <div className="mt-1.5 p-2 rounded-lg bg-black/35 border border-white/[0.08] space-y-2 text-[10px]">
            {/* Color Swatches */}
            <div className="space-y-1">
              <span className="text-neutral-400">Flash / Outline Color</span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {SUBJECT_FX_COLOR_SWATCHES.map((s) => (
                  <button
                    key={s.hex}
                    type="button"
                    title={s.label}
                    onClick={() => setColor(s.hex)}
                    className={`w-5 h-5 rounded-full border-2 transition-transform hover:scale-110 ${
                      color.toLowerCase() === s.hex.toLowerCase()
                        ? "border-sky-400 scale-110 ring-2 ring-sky-400/40"
                        : "border-white/30"
                    }`}
                    style={{ backgroundColor: s.hex }}
                  />
                ))}
                <label
                  title="Pick custom color"
                  className="w-5 h-5 rounded-full border border-white/30 overflow-hidden cursor-pointer flex items-center justify-center bg-gradient-to-tr from-rose-500 via-amber-400 to-cyan-400"
                >
                  <input
                    type="color"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    className="opacity-0 w-full h-full cursor-pointer"
                  />
                </label>
              </div>
            </div>

            {/* Outline Thickness */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-neutral-400">Outline</span>
              <div className="flex gap-1">
                {(["thin", "medium", "bold"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setThickness(t)}
                    className={`px-1.5 py-0.5 rounded capitalize ${
                      thickness === t ? "bg-sky-500 text-white" : "bg-white/10 text-neutral-300 hover:text-white"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {/* Glow Intensity */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-neutral-400">Glow</span>
              <div className="flex gap-1">
                {(["crisp", "soft", "intense"] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGlow(g)}
                    className={`px-1.5 py-0.5 rounded capitalize ${
                      glow === g ? "bg-sky-500 text-white" : "bg-white/10 text-neutral-300 hover:text-white"
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            {/* Speed / Duration */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-neutral-400">Pacing</span>
              <div className="flex gap-1">
                {pacingOptions.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setDurationSec(opt.sec)}
                    className={`px-1.5 py-0.5 rounded ${
                      Math.abs(durationSec - opt.sec) < 0.05
                        ? "bg-sky-500 text-white"
                        : "bg-white/10 text-neutral-300 hover:text-white"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Cut-mode toggles */}
            {effectiveMode === "cut" && (
              <div className="flex items-center gap-3 pt-1 border-t border-white/[0.08]">
                <label className="flex items-center gap-1.5 cursor-pointer text-neutral-200">
                  <input
                    type="checkbox"
                    checked={includeFlashTransition}
                    onChange={(e) => setIncludeFlashTransition(e.target.checked)}
                    className="accent-sky-400"
                  />
                  <span>White Flash</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-neutral-200">
                  <input
                    type="checkbox"
                    checked={includeCutSound}
                    onChange={(e) => setIncludeCutSound(e.target.checked)}
                    className="accent-sky-400"
                  />
                  <IoVolumeHighOutline size={11} className="text-amber-300" />
                  <span>Flash SFX</span>
                </label>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Primary 1-Click Apply CTA */}
      <button
        type="button"
        disabled={!!busyStatus || editStore.clips.length === 0}
        onClick={() => void handleApply()}
        className={`w-full py-2 px-3 rounded-lg text-[11.5px] font-semibold flex items-center justify-center gap-1.5 transition-all shadow-lg ${
          busyStatus
            ? "bg-sky-600/50 text-sky-100 cursor-wait"
            : "bg-gradient-to-r from-sky-500 via-blue-500 to-indigo-500 hover:from-sky-400 hover:to-indigo-400 text-white active:scale-[0.99]"
        }`}
      >
        {busyStatus ? (
          <>
            <IoSparklesOutline size={14} className="animate-spin shrink-0" />
            <span className="truncate">{busyStatus}</span>
          </>
        ) : (
          <>
            <IoColorWandOutline size={14} className="shrink-0" />
            <span>
              Apply {activePreset.shortLabel} {effectiveMode === "cut" ? "to Cut" : "at Playhead"}
            </span>
          </>
        )}
      </button>

      {/* Success feedback + 1-click Undo */}
      {lastApplied && !busyStatus && (
        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-[10px] text-emerald-200">
          <span className="flex items-center gap-1 truncate">
            <IoCheckmarkCircleOutline size={13} className="shrink-0 text-emerald-300" />
            Applied {lastApplied.label} at {fmtTime(lastApplied.atTime)}
          </span>
          {editStore.canUndo && (
            <button
              type="button"
              onClick={() => {
                editStore.undo();
                setLastApplied(null);
              }}
              className="shrink-0 flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white font-medium"
            >
              <IoArrowUndoOutline size={11} />
              Undo
            </button>
          )}
        </div>
      )}

      {/* Error feedback */}
      {error && (
        <div className="px-2 py-1.5 rounded-lg bg-rose-500/15 border border-rose-400/30 text-[10px] text-rose-200 leading-snug">
          {error}
        </div>
      )}
    </div>
  );
};

export default SubjectCutoutFxPanel;
