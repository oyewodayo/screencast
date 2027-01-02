// src/editor/magic/beatMontage.ts
//
// 1-Click "Auto-Cut to Beat" Montage Engine (CapCut's signature viral edit workflow).
// Fits both image AND video clips strictly onto detected music beats (every 1, 2, or 4 beats),
// alternating tasteful camera motion (zoom-in / push / zoom-out / drift) and crisp rhythmic
// transitions (whip / flash / fade) — all in one single Ctrl+Z-undoable step.

import { beatOutputTimes } from "../../utils/beatSync";
import { clipOutputDuration } from "../../utils/clipTiming";
import {
  IMAGE_CLIP_MAX_SECONDS,
  isImageClipPath,
  type AudioOverlay,
  type Clip,
  type KenBurnsPreset,
  type TransitionType,
} from "../../utils/videoEditTypes";

export type BeatMontageTransitionStyle = "whip" | "flash" | "fade" | "none";

export interface BeatMontageOptions {
  everyBeats: 1 | 2 | 4;
  addMotion: boolean;
  transitionStyle: BeatMontageTransitionStyle;
  /** When true, video clips are trimmed to land on the beat too (never longer than source). */
  trimVideos: boolean;
}

export const DEFAULT_BEAT_MONTAGE_OPTIONS: BeatMontageOptions = {
  everyBeats: 2,
  addMotion: true,
  transitionStyle: "whip",
  trimVideos: true,
};

const MIN_BEAT_CLIP_SEC = 0.35;
const MONTAGE_MOTIONS: readonly KenBurnsPreset[] = ["zoom-in", "push", "zoom-out", "drift"];

function transitionForStyle(style: BeatMontageTransitionStyle, index: number): { type: TransitionType; duration: number } | undefined {
  if (style === "none" || index === 0) return undefined;
  if (style === "whip") {
    return { type: index % 2 === 1 ? "whip" : "push", duration: 0.22 };
  }
  if (style === "flash") {
    return { type: "fadewhite", duration: 0.16 };
  }
  return { type: "fade", duration: 0.24 };
}

/**
 * Generates synthetic steady beats at `bpm` starting at `startTime` up to `endTime`
 * (fallback when an audio track hasn't had beats detected yet or has very few beats).
 */
export function syntheticBeats(bpm: number, startTime: number, endTime: number): number[] {
  const safeBpm = Math.max(60, Math.min(200, bpm || 120));
  const step = 60 / safeBpm;
  const out: number[] = [];
  for (let t = Math.max(0, startTime); t <= endTime + step; t += step) {
    out.push(Math.round(t * 1000) / 1000);
  }
  return out;
}

/**
 * Resolves the beat timeline for Auto-Cut to Beat: uses real detected beats from any unmuted
 * audio overlay first, or falls back to a steady 120 BPM pulse if no beats exist yet.
 */
export function resolveMontageBeats(
  audioOverlays: AudioOverlay[],
  fallbackDurationSec: number,
  fallbackBpm = 120
): { beats: number[]; source: "detected" | "synthetic" } {
  const real = beatOutputTimes(audioOverlays);
  if (real.length >= 2) {
    return { beats: real, source: "detected" };
  }
  return {
    beats: syntheticBeats(fallbackBpm, 0, Math.max(30, fallbackDurationSec)),
    source: "synthetic",
  };
}

/**
 * Fits every clip (images and optionally videos) cleanly onto the music beat grid,
 * applying optional alternating subtle camera motion and rhythmic transitions.
 */
export function applyBeatMontageToClips(
  clips: Clip[],
  beats: number[],
  options: BeatMontageOptions
): { clips: Clip[]; modifiedCount: number } {
  if (clips.length === 0 || beats.length < 2) {
    return { clips, modifiedCount: 0 };
  }

  let cursor = 0;
  let modifiedCount = 0;

  const next = clips.map((clip, index) => {
    const isImg = isImageClipPath(clip.sourcePath);
    const speed = clip.speed ?? 1;
    const origOutDur = clipOutputDuration(clip);

    // Find next beat target `everyBeats` ahead of `cursor`.
    const firstIdx = beats.findIndex((b) => b >= cursor - 0.05);
    let targetIdx =
      firstIdx === -1
        ? -1
        : firstIdx + options.everyBeats - (Math.abs(beats[firstIdx] - cursor) <= 0.05 ? 0 : 1);
    let target = targetIdx >= 0 && targetIdx < beats.length ? beats[targetIdx] : null;
    while (target !== null && target - cursor < MIN_BEAT_CLIP_SEC) {
      targetIdx++;
      target = targetIdx < beats.length ? beats[targetIdx] : null;
    }

    let updated: Clip = clip;
    let newOutDur = origOutDur;

    if (target !== null && !clip.speedRamp) {
      const desiredOut = target - cursor;
      if (isImg) {
        const clampedSrc = Math.min(IMAGE_CLIP_MAX_SECONDS, desiredOut * speed);
        if (Math.abs(clip.end - clip.start - clampedSrc) > 1e-3) {
          updated = { ...updated, end: clip.start + clampedSrc };
          newOutDur = clampedSrc / speed;
        }
      } else if (options.trimVideos) {
        // For video clips, only shorten to the beat (never extend past the clip's available source).
        const maxAvailSrc = clip.end - clip.start;
        const desiredSrc = desiredOut * speed;
        if (desiredSrc >= MIN_BEAT_CLIP_SEC * speed && desiredSrc < maxAvailSrc - 0.05) {
          updated = { ...updated, end: clip.start + desiredSrc };
          newOutDur = desiredSrc / speed;
        }
      }
    }

    if (options.addMotion && !updated.kenBurns) {
      const preset = MONTAGE_MOTIONS[index % MONTAGE_MOTIONS.length];
      updated = { ...updated, kenBurns: { preset, intensity: 0.34 } };
    }

    const trans = transitionForStyle(options.transitionStyle, index);
    if (trans) {
      // Keep transition duration safely shorter than half the clip so short beat cuts never glitch.
      const safeDur = Math.min(trans.duration, Math.max(0.12, newOutDur * 0.38));
      updated = { ...updated, transitionIn: { type: trans.type, duration: Number(safeDur.toFixed(2)) } };
    }

    cursor += newOutDur;
    if (updated !== clip) modifiedCount++;
    return updated;
  });

  return { clips: modifiedCount > 0 ? next : clips, modifiedCount };
}
