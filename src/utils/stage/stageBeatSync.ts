// utils/stage/stageBeatSync.ts
//
// Music-synced Motion Scene choreography:
//   1. snapSceneBeatsToMusic — snaps a StageScene's internal beat boundaries to the nearest
//      detected musical downbeats from the timeline's audio track.
//   2. toggleAudioReactivePulse — builds a deterministic 60fps StageChannel ("audio-beat") with
//      tight attack/decay keyframes at every detected musical beat and binds subtle scale pulses
//      onto the scene's focal elements (100% preview == export, zero runtime audio-analysis drift).

import type { StageChannel, StageChannelKey } from "./stageChannels";
import { beatStarts, sceneDuration } from "./stageEditing";
import type { StageScene } from "./stageTypes";

export const AUDIO_BEAT_CHANNEL_ID = "audio-beat";

const MIN_SNAPPED_HOLD_SEC = 0.35;
const MAX_SNAP_RADIUS_SEC = 0.75;

/**
 * Aligns each internal beat boundary of `scene` to the nearest detected audio beat time
 * (in output timeline seconds). Returns the updated scene and how many boundaries moved.
 */
export function snapSceneBeatsToMusic(
  scene: StageScene,
  sceneStartSec: number,
  beatTimes: number[]
): { scene: StageScene; snappedCount: number } {
  if (scene.beats.length < 2 || beatTimes.length === 0) {
    return { scene, snappedCount: 0 };
  }
  const sortedBeats = [...beatTimes].filter(Number.isFinite).sort((a, b) => a - b);
  const starts = beatStarts(scene);
  const totalDur = sceneDuration(scene);

  // Target output timestamps for each boundary 0..N
  const boundaries: number[] = [
    sceneStartSec,
    ...starts.slice(1).map((s) => sceneStartSec + s),
    sceneStartSec + totalDur,
  ];

  let snappedCount = 0;
  for (let b = 1; b < boundaries.length - 1; b++) {
    const prevBound = boundaries[b - 1];
    const nextBound = boundaries[b + 1];
    const minAllowed = prevBound + MIN_SNAPPED_HOLD_SEC;
    const maxAllowed = nextBound - MIN_SNAPPED_HOLD_SEC;
    if (minAllowed >= maxAllowed) continue;

    const orig = boundaries[b];
    let bestTime: number | null = null;
    let bestDist = MAX_SNAP_RADIUS_SEC;
    for (const bt of sortedBeats) {
      if (bt < minAllowed || bt > maxAllowed) continue;
      const dist = Math.abs(bt - orig);
      if (dist < bestDist) {
        bestDist = dist;
        bestTime = bt;
      }
    }
    if (bestTime !== null && Math.abs(bestTime - orig) >= 0.015) {
      boundaries[b] = Math.round(bestTime * 100) / 100;
      snappedCount++;
    }
  }

  if (snappedCount === 0) return { scene, snappedCount: 0 };

  const nextBeats = scene.beats.map((bt, i) => ({
    ...bt,
    hold: Math.max(MIN_SNAPPED_HOLD_SEC, Math.round((boundaries[i + 1] - boundaries[i]) * 100) / 100),
  }));

  return {
    scene: { ...scene, beats: nextBeats },
    snappedCount,
  };
}

/**
 * Generates (or removes if already active) an `"audio-beat"` StageChannel pulsing 0 -> 1 -> 0
 * on every musical downbeat within the scene's span, and binds a crisp scale pulse (`1.00 -> 1.045`)
 * onto focal visual elements (devices, images, shapes, headlines).
 */
export function toggleAudioReactivePulse(
  scene: StageScene,
  sceneStartSec: number,
  beatTimes: number[],
  opts: { pulseAmount?: number } = {}
): { scene: StageScene; enabled: boolean; beatCount: number } {
  const alreadyHas = (scene.channels ?? []).some((ch) => ch.id === AUDIO_BEAT_CHANNEL_ID);
  if (alreadyHas) {
    const nextChannels = (scene.channels ?? []).filter((ch) => ch.id !== AUDIO_BEAT_CHANNEL_ID);
    const nextElements = scene.elements.map((el) => {
      if (el.bind?.scale?.channel !== AUDIO_BEAT_CHANNEL_ID) return el;
      const { scale: _drop, ...restBind } = el.bind;
      return {
        ...el,
        bind: Object.keys(restBind).length > 0 ? restBind : undefined,
      };
    });
    return {
      scene: {
        ...scene,
        channels: nextChannels.length > 0 ? nextChannels : undefined,
        elements: nextElements,
      },
      enabled: false,
      beatCount: 0,
    };
  }

  const dur = Math.max(0.2, sceneDuration(scene));
  const localHits = beatTimes
    .filter((bt) => Number.isFinite(bt) && bt >= sceneStartSec - 0.05 && bt <= sceneStartSec + dur + 0.05)
    .map((bt) => Math.max(0, Math.min(dur, bt - sceneStartSec)))
    .sort((a, b) => a - b);

  // Deduplicate closely spaced hits (< 0.18s apart)
  const hits: number[] = [];
  for (const h of localHits) {
    if (hits.length === 0 || h - hits[hits.length - 1] >= 0.18) hits.push(h);
  }
  if (hits.length === 0) {
    return { scene, enabled: false, beatCount: 0 };
  }

  const keys: StageChannelKey[] = [{ t: 0, value: 0, easing: "linear" }];
  for (const hit of hits) {
    const pre = Math.max(0, hit - 0.025);
    const peak = Math.min(dur, hit + 0.03);
    const tail = Math.min(dur, hit + 0.24);
    if (pre > keys[keys.length - 1].t + 1e-4) {
      keys.push({ t: pre, value: 0, easing: "ease-out" });
    }
    if (peak > keys[keys.length - 1].t + 1e-4) {
      keys.push({ t: peak, value: 1, easing: "ease-out" });
    }
    if (tail > keys[keys.length - 1].t + 1e-4) {
      keys.push({ t: tail, value: 0, easing: "linear" });
    }
  }
  if (keys[keys.length - 1].t < dur) {
    keys.push({ t: dur, value: 0, easing: "linear" });
  }

  const channel: StageChannel = {
    id: AUDIO_BEAT_CHANNEL_ID,
    name: "Audio Beat Pulse",
    keys,
  };

  const pulsePeak = 1 + Math.max(0.01, Math.min(0.18, opts.pulseAmount ?? 0.045));
  const eligible = scene.elements.filter(
    (el) =>
      (el.kind === "device" || el.kind === "image" || el.kind === "icon" || el.kind === "text" || el.kind === "shape") &&
      !el.bind?.scale
  );
  // Prioritize devices, images, icons, and up to 4 focal elements so the pulse stays tasteful & crisp
  const prioritized = [
    ...eligible.filter((e) => e.kind === "device" || e.kind === "image" || e.kind === "icon"),
    ...eligible.filter((e) => e.kind === "text" || e.kind === "shape"),
  ].slice(0, 5);
  const targetIds = new Set(prioritized.map((e) => e.id));

  const nextElements = scene.elements.map((el) => {
    if (!targetIds.has(el.id)) return el;
    return {
      ...el,
      bind: {
        ...(el.bind ?? {}),
        scale: {
          channel: AUDIO_BEAT_CHANNEL_ID,
          from: [0, 1] as [number, number],
          to: [1, pulsePeak] as [number, number],
        },
      },
    };
  });

  return {
    scene: {
      ...scene,
      channels: [...(scene.channels ?? []).filter((c) => c.id !== AUDIO_BEAT_CHANNEL_ID), channel],
      elements: nextElements,
    },
    enabled: true,
    beatCount: hits.length,
  };
}
