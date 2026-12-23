// src/editor/studio/CreatorMagicPanel.tsx
//
// 100% Local "Creator Magic Suite" panel inside StudioLeftRail's Tools tab:
//   1. Retention Pacing Analyzer (0-100 score, flat zones, 1-Click Energize + Cold Open Hook)
//   2. Magic Callouts & Kinetic Stats from Whisper Transcript (Brand Kit StageScenes)
//   3. Smart OCR Auto-Steps & YouTube Chapters (local Rust `detect_screen_steps`)
//   4. 1-Click Text-Behind-Person Thumbnail -> Design Studio

import React, { useMemo, useRef, useState } from "react";
import {
  IoCheckmarkCircleOutline,
  IoFlashOutline,
  IoImageOutline,
  IoListOutline,
  IoMusicalNotesOutline,
  IoScanOutline,
  IoSparklesOutline,
  IoStopCircleOutline,
  IoTrendingUpOutline,
} from "react-icons/io5";
import type { BeatMontageTransitionStyle } from "../magic/beatMontage";
import { loadSettings } from "../../utils/appSettings";
import { normalizeBrandKit } from "../../utils/brandKit";
import { buildCaptionLines } from "../../utils/captions";
import { useEditor } from "../EditorContext";
import {
  analyzeRetentionPacing,
  pickColdOpenHook,
  type TimedSpan,
} from "../magic/retentionPacing";
import {
  cancelScreenStepsScan,
  scanScreenSteps,
  stepsToLowerThirdCommands,
  stepsToVideoChapters,
  type ScreenStepSuggestion,
} from "../magic/screenSteps";
import { extractMagicCallouts } from "../magic/transcriptCallouts";

function fmtTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

export const CreatorMagicPanel: React.FC = React.memo(() => {
  const { editStore, commandBus } = useEditor();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // OCR Screen Steps state
  const [scanProgress, setScanProgress] = useState<number | null>(null);
  const [detectedSteps, setDetectedSteps] = useState<ScreenStepSuggestion[]>([]);
  const [selectedStepIds, setSelectedStepIds] = useState<Set<string>>(new Set());
  const activeStepJobRef = useRef<string | null>(null);

  // Thumbnail headline state
  const [thumbHeadline, setThumbHeadline] = useState("");

  // Auto-Cut to Beat Montage controls
  const [beatInterval, setBeatInterval] = useState<1 | 2 | 4>(2);
  const [beatTrans, setBeatTrans] = useState<BeatMontageTransitionStyle>("whip");
  const [beatMotion, setBeatMotion] = useState(true);
  const [beatTrimVideos, setBeatTrimVideos] = useState(true);

  const detectedBpm = useMemo(() => {
    const a = editStore.audioOverlays.find((o) => !o.muted && o.bpm && o.bpm > 40);
    return a?.bpm ? Math.round(a.bpm) : null;
  }, [editStore.audioOverlays]);

  const binVisualCount = useMemo(
    () => editStore.projectAssets.filter((a) => a.kind === "image" || a.kind === "video").length,
    [editStore.projectAssets]
  );

  const handleAutoBeatCut = async (fromBin: boolean) => {
    setBusyAction("beat-cut");
    try {
      const res = await commandBus.dispatch(
        {
          type: "magic.autoBeatCut",
          everyBeats: beatInterval,
          addMotion: beatMotion,
          transitionStyle: beatTrans,
          trimVideos: beatTrimVideos,
          fromBin,
        },
        "ui"
      );
      if (res.ok) {
        const msg =
          typeof (res.data as { summary?: string } | undefined)?.summary === "string"
            ? (res.data as { summary: string }).summary
            : "Synced clips to the beat (Ctrl+Z to undo)!";
        flash(msg, "ok");
      } else {
        flash(res.error ?? "Add clips or Project Bin media first.", "err");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const flash = (text: string, kind: "ok" | "err" = "ok") => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((cur) => (cur?.text === text ? null : cur));
    }, 3600);
  };

  // Overlay spans for retention pacing analysis.
  const overlaySpans = useMemo<TimedSpan[]>(() => {
    const spans: TimedSpan[] = [];
    for (const t of editStore.textOverlays) {
      spans.push({ startTime: t.startTime, endTime: t.endTime });
    }
    for (const s of editStore.scenes) {
      const dur = Math.max(
        1.5,
        s.beats.reduce((acc, b) => acc + (b.hold ?? 0) + 0.5, 0)
      );
      spans.push({ startTime: s.startTime, endTime: s.startTime + dur });
    }
    for (const p of editStore.pipOverlays) {
      spans.push({ startTime: p.startTime, endTime: p.endTime });
    }
    return spans;
  }, [editStore.textOverlays, editStore.scenes, editStore.pipOverlays]);

  const pacing = useMemo(
    () => analyzeRetentionPacing(editStore.clips, overlaySpans),
    [editStore.clips, overlaySpans]
  );

  const captionLines = useMemo(() => {
    if (!editStore.captions) return [];
    return buildCaptionLines(editStore.clips, editStore.captions);
  }, [editStore.clips, editStore.captions]);

  const calloutSuggestions = useMemo(
    () => extractMagicCallouts(captionLines, { maxCount: 8 }),
    [captionLines]
  );

  const coldOpenPreview = useMemo(
    () => pickColdOpenHook(editStore.clips, captionLines),
    [editStore.clips, captionLines]
  );

  const scoreTone =
    pacing.score >= 80
      ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/35"
      : pacing.score >= 55
        ? "bg-amber-500/20 text-amber-200 border-amber-400/35"
        : "bg-rose-500/20 text-rose-200 border-rose-400/35";

  const handleEnergizePacing = async () => {
    setBusyAction("pacing");
    try {
      const res = await commandBus.dispatch({ type: "magic.energizePacing" }, "ui");
      if (res.ok) {
        const msg =
          typeof (res.data as { summary?: string } | undefined)?.summary === "string"
            ? (res.data as { summary: string }).summary
            : "Energized flat timeline stretches!";
        flash(msg, "ok");
      } else {
        flash(res.error ?? "No flat sections needed energizing.", "err");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleInsertColdOpen = async () => {
    setBusyAction("cold-open");
    try {
      const res = await commandBus.dispatch({ type: "magic.insertColdOpen" }, "ui");
      if (res.ok) {
        flash("Inserted 3.8s Cold Open hook at 0:00 (Ctrl+Z to undo).", "ok");
      } else {
        flash(res.error ?? "Could not create Cold Open hook.", "err");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddCallouts = async () => {
    setBusyAction("callouts");
    try {
      const res = await commandBus.dispatch(
        { type: "magic.addTranscriptCallouts", maxCount: 8 },
        "ui"
      );
      if (res.ok) {
        const count = (res.data as { count?: number } | undefined)?.count ?? calloutSuggestions.length;
        flash(`Added ${count} Brand Kit kinetic callout${count === 1 ? "" : "s"}!`, "ok");
      } else {
        flash(res.error ?? "Generate captions first to extract callouts.", "err");
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleScanSteps = async () => {
    if (activeStepJobRef.current) {
      await cancelScreenStepsScan(activeStepJobRef.current);
      activeStepJobRef.current = null;
      setScanProgress(null);
      setBusyAction(null);
      return;
    }

    const jobId = `steps_${crypto.randomUUID()}`;
    activeStepJobRef.current = jobId;
    setBusyAction("steps");
    setScanProgress(0.02);
    try {
      const { steps } = await scanScreenSteps({
        clips: editStore.clips,
        jobId,
        onProgress: (p) => setScanProgress(p),
      });
      setDetectedSteps(steps);
      setSelectedStepIds(new Set(steps.map((s) => s.id)));
      if (steps.length === 0) {
        flash("No distinct screen headings detected on this video.", "err");
      } else {
        flash(`Found ${steps.length} screen step${steps.length === 1 ? "" : "s"} locally!`, "ok");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== "CANCELLED") {
        flash(`Screen step scan failed: ${msg}`, "err");
      }
    } finally {
      activeStepJobRef.current = null;
      setScanProgress(null);
      setBusyAction(null);
    }
  };

  const selectedSteps = useMemo(
    () => detectedSteps.filter((s) => selectedStepIds.has(s.id)),
    [detectedSteps, selectedStepIds]
  );

  const handleApplyStepsAsChapters = () => {
    if (selectedSteps.length === 0) return;
    editStore.setChapters(stepsToVideoChapters(selectedSteps));
    flash(`Applied ${selectedSteps.length} YouTube chapters (Ctrl+Z to undo).`, "ok");
  };

  const handleApplyStepsAsLowerThirds = async () => {
    if (selectedSteps.length === 0) return;
    setBusyAction("step-overlays");
    try {
      const kit = normalizeBrandKit(loadSettings().brandKit);
      const cmds = stepsToLowerThirdCommands(selectedSteps, {
        primaryColor: kit.secondaryColor || "#0f172a",
        accentColor: kit.accentColor || "#38bdf8",
      });
      editStore.saveSnapshot("Before Step Lower-Thirds");
      await commandBus.executeBatch(cmds, { source: "ui" });
      flash(`Added ${cmds.length} animated Step lower-thirds!`, "ok");
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateThumbnail = async () => {
    setBusyAction("thumbnail");
    try {
      const res = await commandBus.dispatch(
        {
          type: "magic.generateThumbnail",
          headline: thumbHeadline.trim() || undefined,
        },
        "ui"
      );
      if (res.ok) {
        const usedCutout = Boolean((res.data as { usedCutout?: boolean } | undefined)?.usedCutout);
        flash(
          usedCutout
            ? "Opened Text-Behind-Person thumbnail in Design Studio!"
            : "Opened Hero thumbnail in Design Studio!",
          "ok"
        );
      } else {
        flash(res.error ?? "Failed to generate thumbnail.", "err");
      }
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-2.5 pb-2 border-b border-white/10">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-purple-200">
          <IoSparklesOutline size={13} className="text-purple-400" />
          Creator Magic (Local)
        </div>
        <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
          100% Offline
        </span>
      </div>

      {notice && (
        <div
          className={`px-2 py-1.5 rounded-lg text-[10.5px] flex items-center gap-1.5 border ${
            notice.kind === "ok"
              ? "bg-emerald-500/15 border-emerald-400/30 text-emerald-200"
              : "bg-rose-500/15 border-rose-400/30 text-rose-200"
          }`}
        >
          <IoCheckmarkCircleOutline size={13} className="shrink-0" />
          <span className="leading-snug">{notice.text}</span>
        </div>
      )}

      {/* 0. 1-Click Auto-Cut to Beat Montage */}
      <div className="p-2.5 rounded-lg bg-gradient-to-br from-teal-600/15 to-blue-600/10 border border-teal-400/30 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <IoMusicalNotesOutline size={14} className="text-teal-300 shrink-0" />
            <span className="text-[11px] font-semibold text-neutral-100 truncate">
              Auto-Cut to Beat
            </span>
          </div>
          <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-200 border border-teal-400/30 tabular-nums shrink-0">
            {detectedBpm ? `${detectedBpm} BPM` : "120 BPM"}
          </span>
        </div>

        <div className="flex items-center justify-between gap-1 text-[9.5px]">
          <span className="text-neutral-400">Cut every</span>
          <div className="flex items-center gap-1">
            {([1, 2, 4] as const).map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setBeatInterval(n)}
                className={`px-1.5 py-0.5 rounded border transition-colors ${
                  beatInterval === n
                    ? "bg-teal-500 text-neutral-950 border-teal-400 font-semibold"
                    : "bg-white/[0.05] text-neutral-300 border-white/10 hover:bg-white/10"
                }`}
              >
                {n} {n === 1 ? "beat" : "beats"}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 text-[9.5px]">
          <span className="text-neutral-400">Transition</span>
          <div className="flex items-center gap-1">
            {(["whip", "flash", "fade", "none"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setBeatTrans(t)}
                className={`px-1.5 py-0.5 rounded border capitalize transition-colors ${
                  beatTrans === t
                    ? "bg-teal-500 text-neutral-950 border-teal-400 font-semibold"
                    : "bg-white/[0.05] text-neutral-300 border-white/10 hover:bg-white/10"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-3 text-[10px] text-neutral-300">
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={beatMotion}
              onChange={(e) => setBeatMotion(e.target.checked)}
              className="accent-teal-400"
            />
            Motion
          </label>
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={beatTrimVideos}
              onChange={(e) => setBeatTrimVideos(e.target.checked)}
              className="accent-teal-400"
            />
            Trim videos
          </label>
        </div>

        <button
          type="button"
          disabled={busyAction !== null || (editStore.clips.length === 0 && binVisualCount === 0)}
          onClick={() => void handleAutoBeatCut(editStore.clips.length === 0)}
          className="w-full px-2 py-1.5 rounded-md bg-teal-500 hover:bg-teal-400 disabled:opacity-40 text-[10.5px] font-semibold text-neutral-950 transition-colors"
        >
          {busyAction === "beat-cut"
            ? "Cutting on Beat…"
            : editStore.clips.length > 0
              ? `Auto-Cut ${editStore.clips.length} Clip${editStore.clips.length === 1 ? "" : "s"} to Beat`
              : binVisualCount > 0
                ? `Build Beat Montage from ${binVisualCount} Bin Assets`
                : "Add Clips or Bin Media First"}
        </button>
      </div>

      {/* 1. Retention Pacing & Cold Open Hook */}
      <div className="p-2.5 rounded-lg bg-white/[0.04] border border-white/10 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <IoTrendingUpOutline size={14} className="text-emerald-300 shrink-0" />
            <span className="text-[11px] font-semibold text-neutral-100 truncate">
              Retention Pacing
            </span>
          </div>
          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${scoreTone}`}>
            {pacing.score}/100 · {pacing.grade}
          </span>
        </div>

        {pacing.flatZones.length > 0 ? (
          <div className="space-y-1">
            <div className="text-[10px] text-neutral-400">
              {pacing.flatZones.length} static stretch{pacing.flatZones.length === 1 ? "" : "es"} (≥6s without motion/overlays):
            </div>
            <div className="flex flex-wrap gap-1">
              {pacing.flatZones.slice(0, 6).map((z) => (
                <button
                  key={z.clipId}
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "transport.seek", outputTime: z.start }, "ui")
                  }
                  title={z.reason}
                  className="px-1.5 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[9.5px] text-neutral-200 tabular-nums"
                >
                  Clip {z.clipIndex + 1} · {fmtTime(z.start)} ({z.duration.toFixed(0)}s)
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="text-[10px] text-emerald-300/80">
            Great visual pacing — no long static drop-off stretches detected.
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={busyAction !== null || pacing.flatZones.length === 0}
            onClick={() => void handleEnergizePacing()}
            className="px-2 py-1.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/35 disabled:opacity-40 border border-emerald-400/35 text-[10.5px] font-medium text-emerald-100 flex items-center justify-center gap-1"
          >
            <IoFlashOutline size={12} />
            Energize ({pacing.flatZones.length})
          </button>
          <button
            type="button"
            disabled={busyAction !== null || !coldOpenPreview}
            title={coldOpenPreview?.reason ?? "Need at least 6s of video for a Cold Open hook"}
            onClick={() => void handleInsertColdOpen()}
            className="px-2 py-1.5 rounded-md bg-purple-600/25 hover:bg-purple-600/35 disabled:opacity-40 border border-purple-400/35 text-[10.5px] font-medium text-purple-100"
          >
            + Cold Open Hook
          </button>
        </div>
      </div>

      {/* 2. Magic Callouts & Kinetic Stats */}
      <div className="p-2.5 rounded-lg bg-white/[0.04] border border-white/10 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <IoSparklesOutline size={14} className="text-sky-300 shrink-0" />
            <span className="text-[11px] font-semibold text-neutral-100 truncate">
              Magic Callouts & Stats
            </span>
          </div>
          {calloutSuggestions.length > 0 && (
            <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-200 border border-sky-400/30">
              {calloutSuggestions.length} ready
            </span>
          )}
        </div>

        {captionLines.length === 0 ? (
          <div className="space-y-1.5">
            <div className="text-[10px] text-neutral-400 leading-snug">
              Auto-creates animated Stat Cards, Step Badges & Quote Pills from spoken metrics and takeaways.
            </div>
            <button
              type="button"
              onClick={() =>
                void commandBus.dispatch({ type: "panel.open", panel: "captions" }, "ui")
              }
              className="w-full px-2 py-1.5 rounded-md bg-sky-600/20 hover:bg-sky-600/30 border border-sky-400/30 text-[10.5px] font-medium text-sky-100"
            >
              Generate Whisper Captions First
            </button>
          </div>
        ) : calloutSuggestions.length === 0 ? (
          <div className="text-[10px] text-neutral-400">
            Transcript loaded ({captionLines.length} lines), but no numbers, steps, or key-point phrases were detected yet.
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="max-h-24 overflow-y-auto space-y-1 pr-0.5">
              {calloutSuggestions.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "transport.seek", outputTime: c.startTime },
                      "ui"
                    )
                  }
                  className="w-full px-1.5 py-1 rounded bg-white/[0.04] hover:bg-white/[0.09] border border-white/5 text-left flex items-center gap-1.5"
                >
                  <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-sky-500/20 text-sky-200 shrink-0">
                    {c.headline.slice(0, 10)}
                  </span>
                  <span className="text-[10px] text-neutral-300 truncate flex-1">{c.sublabel}</span>
                  <span className="text-[9px] text-neutral-500 tabular-nums shrink-0">
                    {fmtTime(c.startTime)}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleAddCallouts()}
              className="w-full px-2 py-1.5 rounded-md bg-sky-600/25 hover:bg-sky-600/35 disabled:opacity-40 border border-sky-400/35 text-[10.5px] font-semibold text-sky-100"
            >
              {busyAction === "callouts"
                ? "Adding Brand Callouts…"
                : `Add ${calloutSuggestions.length} Brand Callouts`}
            </button>
          </div>
        )}
      </div>

      {/* 3. Smart OCR Auto-Steps & YouTube Chapters */}
      <div className="p-2.5 rounded-lg bg-white/[0.04] border border-white/10 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <IoListOutline size={14} className="text-amber-300 shrink-0" />
            <span className="text-[11px] font-semibold text-neutral-100 truncate">
              OCR Auto-Steps & Chapters
            </span>
          </div>
          {detectedSteps.length > 0 && (
            <span className="text-[9.5px] text-amber-200 tabular-nums">
              {selectedSteps.length}/{detectedSteps.length}
            </span>
          )}
        </div>

        <div className="text-[10px] text-neutral-400 leading-snug">
          Reads screen headings & pages locally to build YouTube chapters and Step lower-thirds.
        </div>

        <button
          type="button"
          disabled={busyAction !== null && busyAction !== "steps"}
          onClick={() => void handleScanSteps()}
          className="w-full px-2 py-1.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-40 border border-amber-400/35 text-[10.5px] font-semibold text-amber-100 flex items-center justify-center gap-1.5"
        >
          {busyAction === "steps" ? (
            <>
              <IoStopCircleOutline size={13} />
              Cancel Scan ({Math.round((scanProgress ?? 0) * 100)}%)
            </>
          ) : (
            <>
              <IoScanOutline size={13} />
              Scan Screen Steps Locally
            </>
          )}
        </button>

        {detectedSteps.length > 0 && (
          <div className="space-y-1.5">
            <div className="max-h-28 overflow-y-auto space-y-1 pr-0.5">
              {detectedSteps.map((step) => {
                const checked = selectedStepIds.has(step.id);
                return (
                  <div
                    key={step.id}
                    className="flex items-center gap-1.5 px-1.5 py-1 rounded bg-white/[0.04] border border-white/5"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setSelectedStepIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(step.id);
                          else next.delete(step.id);
                          return next;
                        });
                      }}
                      className="accent-amber-400 shrink-0"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "transport.seek", outputTime: step.outputTime },
                          "ui"
                        )
                      }
                      className="text-[9.5px] text-amber-300 hover:underline tabular-nums shrink-0"
                    >
                      {fmtTime(step.outputTime)}
                    </button>
                    <span className="text-[10px] text-neutral-200 truncate flex-1" title={step.title}>
                      {step.title}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={selectedSteps.length === 0}
                onClick={handleApplyStepsAsChapters}
                className="px-2 py-1.5 rounded-md bg-white/[0.07] hover:bg-white/[0.12] disabled:opacity-40 border border-white/15 text-[10px] font-medium text-neutral-100"
              >
                Set YT Chapters
              </button>
              <button
                type="button"
                disabled={selectedSteps.length === 0 || busyAction !== null}
                onClick={() => void handleApplyStepsAsLowerThirds()}
                className="px-2 py-1.5 rounded-md bg-amber-600/25 hover:bg-amber-600/35 disabled:opacity-40 border border-amber-400/35 text-[10px] font-medium text-amber-100"
              >
                + Step Overlays
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 4. 1-Click Text-Behind-Person Thumbnail -> Design Studio */}
      <div className="p-2.5 rounded-lg bg-white/[0.04] border border-white/10 space-y-2">
        <div className="flex items-center gap-1.5">
          <IoImageOutline size={14} className="text-fuchsia-300 shrink-0" />
          <span className="text-[11px] font-semibold text-neutral-100">
            1-Click Magic Thumbnail
          </span>
        </div>
        <div className="text-[10px] text-neutral-400 leading-snug">
          Captures current frame + auto subject cutout (Text-Behind-Person) into Design Studio.
        </div>
        <input
          type="text"
          value={thumbHeadline}
          onChange={(e) => setThumbHeadline(e.target.value)}
          placeholder="Optional headline (e.g. 10X FASTER)"
          maxLength={40}
          className="w-full px-2 py-1 rounded-md bg-black/30 border border-white/15 text-[10.5px] text-neutral-100 placeholder:text-neutral-500 focus:outline-none focus:border-fuchsia-400/60"
        />
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void handleGenerateThumbnail()}
          className="w-full px-2 py-1.5 rounded-md bg-fuchsia-600/25 hover:bg-fuchsia-600/35 disabled:opacity-40 border border-fuchsia-400/35 text-[10.5px] font-semibold text-fuchsia-100"
        >
          {busyAction === "thumbnail"
            ? "Building Design Studio Board…"
            : "Create Thumbnail in Design Studio"}
        </button>
      </div>
    </div>
  );
});

export default CreatorMagicPanel;
