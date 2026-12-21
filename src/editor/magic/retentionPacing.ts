// src/editor/magic/retentionPacing.ts
//
// Local Retention Pacing Analyzer + 1-Click "Energize Pacing" & "Cold Open Hook" planner.
// Identifies stretches >= 6s on the timeline with zero visual motion, cut, zoom, or overlay
// (classic viewer drop-off zones on YouTube/Reels/Loom), computes a 0-100 Retention Score,
// and generates tasteful, undoable EditorCommand batches to bring flat sections to life.

import { clipOutputDuration } from "../../utils/clipTiming";
import type { CaptionLine } from "../../utils/captions";
import type { Clip, KenBurnsPreset } from "../../utils/videoEditTypes";
import type { EditorCommand } from "../editorCommands";

export interface TimedSpan {
  startTime: number;
  endTime: number;
}

export interface FlatRetentionZone {
  clipId: string;
  clipIndex: number;
  start: number;
  end: number;
  duration: number;
  reason: string;
}

export interface RetentionPacingReport {
  score: number;
  grade: "High Energy" | "Balanced" | "Needs Pacing";
  totalDuration: number;
  flatDuration: number;
  flatZones: FlatRetentionZone[];
}

const FLAT_THRESHOLD_SEC = 6.0;

/**
 * Analyzes timeline pacing and returns a 0-100 Retention Score plus any flat zones
 * (>= 6s clip stretches with no camera motion, keyframes, speed ramp, or overlays).
 */
export function analyzeRetentionPacing(
  clips: Clip[],
  overlaySpans: TimedSpan[]
): RetentionPacingReport {
  if (clips.length === 0) {
    return {
      score: 100,
      grade: "High Energy",
      totalDuration: 0,
      flatDuration: 0,
      flatZones: [],
    };
  }

  let cursor = 0;
  let flatDuration = 0;
  const flatZones: FlatRetentionZone[] = [];

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const dur = clipOutputDuration(clip);
    const start = cursor;
    const end = cursor + dur;
    cursor = end;

    if (dur < FLAT_THRESHOLD_SEC) continue;

    const hasMotion =
      Boolean(clip.kenBurns) ||
      Boolean(clip.speedRamp) ||
      Boolean(clip.keyframes && clip.keyframes.length >= 2);
    if (hasMotion) continue;

    // Check how much of this clip is covered by text/scene/PiP overlays.
    const coveredByOverlay = overlaySpans.some(
      (o) => Math.min(o.endTime, end) - Math.max(o.startTime, start) >= 1.5
    );
    if (coveredByOverlay) continue;

    flatDuration += dur;
    flatZones.push({
      clipId: clip.id,
      clipIndex: i,
      start,
      end,
      duration: dur,
      reason: `${dur.toFixed(1)}s static stretch with no zoom, motion, or overlay`,
    });
  }

  const totalDuration = Math.max(0.01, cursor);
  const flatRatio = Math.min(1, flatDuration / totalDuration);
  // Base 100 minus penalty for flat ratio (up to 60 pts) and lack of transitions (up to 12 pts).
  const hasAnyTransition = clips.some((c, idx) => idx > 0 && Boolean(c.transitionIn));
  const transitionPenalty = clips.length >= 3 && !hasAnyTransition ? 10 : 0;
  const score = Math.max(
    18,
    Math.min(100, Math.round(100 - flatRatio * 62 - transitionPenalty))
  );
  const grade: RetentionPacingReport["grade"] =
    score >= 80 ? "High Energy" : score >= 55 ? "Balanced" : "Needs Pacing";

  return {
    score,
    grade,
    totalDuration: cursor,
    flatDuration,
    flatZones,
  };
}

const ENERGIZE_MOTIONS: readonly KenBurnsPreset[] = ["zoom-in", "push", "drift", "zoom-out"];

/**
 * Generates a single-batch EditorCommand list to energize every flat retention zone with
 * tasteful, subtle alternating camera motion + crisp crossfades where missing.
 */
export function buildEnergizePacingCommands(
  clips: Clip[],
  flatZones: FlatRetentionZone[]
): EditorCommand[] {
  const cmds: EditorCommand[] = [];
  if (flatZones.length === 0) return cmds;

  flatZones.forEach((zone, idx) => {
    const preset = ENERGIZE_MOTIONS[idx % ENERGIZE_MOTIONS.length];
    cmds.push({
      type: "clip.updateEffects",
      clipIds: [zone.clipId],
      patch: {
        kenBurns: { preset, intensity: 0.36 },
      },
    });
    if (zone.clipIndex > 0 && !clips[zone.clipIndex]?.transitionIn) {
      cmds.push({
        type: "clip.setTransition",
        clipId: zone.clipId,
        transition: { type: "fade", duration: 0.35 },
      });
    }
  });

  return cmds;
}

export interface ColdOpenSuggestion {
  clipId: string;
  clipIndex: number;
  sourcePath: string;
  sourceStart: number;
  sourceEnd: number;
  outputStart: number;
  reason: string;
}

/**
 * Picks a punchy 3.5-4.5s "Cold Open" hook slice from later in the video (preferring an
 * engaging spoken line from the transcript, or a mid-video payoff clip).
 */
export function pickColdOpenHook(
  clips: Clip[],
  captionLines: CaptionLine[]
): ColdOpenSuggestion | null {
  if (clips.length === 0) return null;

  let cursor = 0;
  const spans = clips.map((clip, index) => {
    const dur = clipOutputDuration(clip);
    const start = cursor;
    cursor += dur;
    return { clip, index, outStart: start, outEnd: cursor, dur };
  });
  const total = cursor;
  if (total < 6) return null;

  // Prefer a punchy transcript line between 20% and 80% of the video.
  const hookLine = captionLines.find((line) => {
    if (line.start < total * 0.2 || line.start > total * 0.8) return false;
    const txt = line.words.map((w) => w.text).join(" ");
    return /(\d+%|\d+x|\$\d+|\bsecret\b|\bimportant\b|\bwatch\b|\bresult\b|\bfaster\b)/i.test(txt);
  });

  const targetOutTime = hookLine ? hookLine.start : total * 0.38;
  const hit =
    spans.find((s) => targetOutTime >= s.outStart && targetOutTime < s.outEnd) ??
    spans[Math.min(spans.length - 1, Math.floor(spans.length / 2))];

  const speed = hit.clip.speed ?? 1;
  const offsetOut = Math.max(0, targetOutTime - hit.outStart);
  const srcStart = Math.min(
    Math.max(hit.clip.start, hit.clip.start + offsetOut * speed),
    Math.max(hit.clip.start, hit.clip.end - 1.5)
  );
  const desiredSourceLen = 3.8 * speed;
  const srcEnd = Math.min(hit.clip.end, srcStart + desiredSourceLen);
  if (srcEnd - srcStart < 0.8) return null;

  return {
    clipId: hit.clip.id,
    clipIndex: hit.index,
    sourcePath: hit.clip.sourcePath,
    sourceStart: srcStart,
    sourceEnd: srcEnd,
    outputStart: hit.outStart + (srcStart - hit.clip.start) / speed,
    reason: hookLine
      ? `Hook line at ${Math.floor(hookLine.start)}s: "${hookLine.words.map((w) => w.text).join(" ").slice(0, 42)}"`
      : `Mid-video payoff highlight from Clip ${hit.index + 1}`,
  };
}
