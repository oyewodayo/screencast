// utils/timelinePaceAudit.ts
//
// Cinetic-inspired visual pace & dead-air analyzer (`tempo.py` equivalent) for the Briefcast
// timeline. Samples visual motion energy across the entire output timeline in 0.25s bins —
// combining real StageEngine element velocity, beat transitions, camera/rack-focus pulls, clip
// cuts, Ken Burns motion, and overlay activity — to surface weak/slow static stretches and offer
// 1-click beat-hold tightening.

import {
  compileStage,
  sampleStage,
  sampleStageBackground,
  sampleStageCamera,
  sampleStageRackFocus,
  sampleStageTransition,
} from "./stage/stageEngine";
import { beatIndexAt, sceneDuration, setBeatHold } from "./stage/stageEditing";
import type { StageScene } from "./stage/stageTypes";
import type {
  AdjustmentLayer,
  BlurOverlay,
  Clip,
  ImageOverlay,
  PipOverlay,
  TextOverlay,
} from "./videoEditTypes";

export type PaceLevel = "slow" | "steady" | "lively";

export interface TimelinePaceBin {
  startSec: number;
  endSec: number;
  /** Normalized visual energy 0..1 */
  energy: number;
  level: PaceLevel;
}

export interface TimelineSlowZone {
  startSec: number;
  endSec: number;
  duration: number;
  avgEnergy: number;
  /** When the slow stretch falls inside a Motion Scene beat, identifies it for 1-click tightening. */
  sceneId?: string;
  beatIndex?: number;
  suggestion: string;
}

export interface TimelinePaceReport {
  bins: TimelinePaceBin[];
  slowZones: TimelineSlowZone[];
  /** Overall editorial momentum score 0..100 */
  paceScore: number;
  quietestSec: number;
  busiestSec: number;
  totalDuration: number;
}

export interface TimelinePaceInput {
  clips: Clip[];
  outputStarts: number[];
  clipDurations: number[];
  scenes: StageScene[];
  textOverlays?: TextOverlay[];
  imageOverlays?: ImageOverlay[];
  blurOverlays?: BlurOverlay[];
  adjustmentLayers?: AdjustmentLayer[];
  pipOverlays?: PipOverlay[];
  totalDuration: number;
  binSec?: number;
}

const DEFAULT_BIN_SEC = 0.25;
const SLOW_ENERGY_THRESHOLD = 0.16;
const MIN_SLOW_ZONE_SEC = 1.6;

export function analyzeTimelinePace(input: TimelinePaceInput): TimelinePaceReport {
  const totalDuration = Math.max(0, input.totalDuration);
  if (totalDuration < 0.1) {
    return {
      bins: [],
      slowZones: [],
      paceScore: 100,
      quietestSec: 0,
      busiestSec: 0,
      totalDuration: 0,
    };
  }

  const binSec = Math.max(0.15, Math.min(1.0, input.binSec ?? DEFAULT_BIN_SEC));
  const binCount = Math.max(1, Math.min(480, Math.ceil(totalDuration / binSec)));
  const step = totalDuration / binCount;

  // Pre-compile every Stage scene once so sampling stays sub-millisecond
  const sceneById = new Map(input.scenes.map((s) => [s.id, s]));
  const compiledMap = new Map<string, ReturnType<typeof compileStage>>();
  const getCompiled = (sc: StageScene) => {
    let c = compiledMap.get(sc.id);
    if (!c) {
      c = compileStage(sc);
      compiledMap.set(sc.id, c);
    }
    return c;
  };

  // Pre-collect inline scene intervals & overlay event timestamps
  const inlineSceneIntervals: { scene: StageScene; start: number; end: number }[] = [];
  const inlineSceneIds = new Set<string>();
  const cutTimes: number[] = [];

  for (let i = 0; i < input.clips.length; i++) {
    const start = input.outputStarts[i] ?? 0;
    const dur = input.clipDurations[i] ?? 0;
    if (i > 0) cutTimes.push(start);
    const sid = input.clips[i].sceneId;
    if (sid) {
      const sc = sceneById.get(sid);
      if (sc) {
        inlineSceneIds.add(sc.id);
        inlineSceneIntervals.push({ scene: sc, start, end: start + dur });
      }
    }
  }
  const overlayScenes = input.scenes.filter((s) => !inlineSceneIds.has(s.id));

  const overlayEvents: number[] = [];
  for (const list of [
    input.textOverlays,
    input.imageOverlays,
    input.blurOverlays,
    input.adjustmentLayers,
    input.pipOverlays,
  ]) {
    if (!list) continue;
    for (const o of list) {
      overlayEvents.push(o.startTime, o.endTime);
    }
  }

  const bins: TimelinePaceBin[] = [];
  const binSceneRef: ({ sceneId: string; beatIndex: number } | null)[] = [];

  for (let bi = 0; bi < binCount; bi++) {
    const startSec = bi * step;
    const endSec = Math.min(totalDuration, (bi + 1) * step);
    const mid = (startSec + endSec) * 0.5;
    let energy = 0;
    let ref: { sceneId: string; beatIndex: number } | null = null;

    // 1. Cut / transition boundary impulse
    for (const ct of cutTimes) {
      if (Math.abs(ct - mid) <= step * 0.85) {
        energy += 0.65;
        break;
      }
    }

    // 2. Active inline clip (Motion Scene or Media Clip)
    const inline = inlineSceneIntervals.find((s) => mid >= s.start - 1e-4 && mid <= s.end + 1e-4);
    if (inline) {
      const local = Math.max(0, mid - inline.start);
      const compiled = getCompiled(inline.scene);
      const beatIdx = beatIndexAt(inline.scene, local);
      ref = { sceneId: inline.scene.id, beatIndex: beatIdx };

      // Beat arrival impulse
      const bStart = compiled.beatStarts[beatIdx] ?? 0;
      if (local - bStart >= 0 && local - bStart <= Math.max(step, 0.35)) {
        energy += 0.45;
      }
      // Beat GPU transition / camera / rack-focus / background crossfade
      if (sampleStageTransition(compiled, local)) energy += 0.65;
      if (sampleStageCamera(compiled, local).moving) energy += 0.35;
      if (sampleStageRackFocus(compiled, local).moving) energy += 0.3;
      if (sampleStageBackground(compiled, local).moving) energy += 0.2;

      // Actual element motion velocity & active animations
      const samples = sampleStage(compiled, local);
      let maxSpeed = 0;
      let movingCount = 0;
      for (const el of samples) {
        const speed = Math.hypot(el.vx, el.vy);
        if (speed > maxSpeed) maxSpeed = speed;
        if (el.moving) movingCount++;
      }
      if (maxSpeed > 25) {
        energy += Math.min(0.85, maxSpeed / 720);
      } else if (movingCount > 0) {
        energy += Math.min(0.42, movingCount * 0.14);
      }
    } else {
      // Standard video/image clip under `mid`
      for (let i = 0; i < input.clips.length; i++) {
        const start = input.outputStarts[i] ?? 0;
        const dur = input.clipDurations[i] ?? 0;
        if (mid >= start - 1e-4 && mid <= start + dur + 1e-4) {
          const c = input.clips[i];
          if (c.kenBurns) energy += 0.28;
          if (c.fx) energy += 0.16;
          if (c.keyframes && c.keyframes.length > 0) {
            const local = mid - start;
            if (c.keyframes.some((kf) => Math.abs(kf.time - local) <= 0.6)) energy += 0.45;
          }
          // Live video playback has gentle baseline visual change compared to static holds
          if (dur > 0 && !c.sceneId) energy += 0.18;
          break;
        }
      }
    }

    // 3. Overlay Stage scenes
    for (const sc of overlayScenes) {
      const end = sc.startTime + sceneDuration(sc);
      if (mid >= sc.startTime && mid <= end) {
        const compiled = getCompiled(sc);
        const samples = sampleStage(compiled, mid - sc.startTime);
        if (samples.some((el) => el.moving)) energy += 0.45;
      }
    }

    // 4. Overlay entry/exit events (Text, Image, Blur, Adjustment, PiP)
    for (const ev of overlayEvents) {
      if (Math.abs(ev - mid) <= step * 0.85) {
        energy += 0.35;
        break;
      }
    }

    const clamped = Math.max(0, Math.min(1, energy));
    const level: PaceLevel =
      clamped < SLOW_ENERGY_THRESHOLD ? "slow" : clamped < 0.48 ? "steady" : "lively";
    bins.push({ startSec, endSec, energy: clamped, level });
    binSceneRef.push(ref);
  }

  // Group contiguous slow bins into actionable slowZones
  const slowZones: TimelineSlowZone[] = [];
  let runStart = -1;
  let runSum = 0;
  let runCount = 0;
  let runRef: { sceneId: string; beatIndex: number } | null = null;

  const flushRun = (endIdx: number) => {
    if (runStart < 0) return;
    const startSec = bins[runStart].startSec;
    const endSec = bins[endIdx].endSec;
    const duration = endSec - startSec;
    if (duration >= MIN_SLOW_ZONE_SEC - 1e-4) {
      slowZones.push({
        startSec,
        endSec,
        duration,
        avgEnergy: runSum / Math.max(1, runCount),
        ...(runRef ? { sceneId: runRef.sceneId, beatIndex: runRef.beatIndex } : {}),
        suggestion: runRef
          ? `Static hold (${duration.toFixed(1)}s) on Beat ${runRef.beatIndex + 1} — tighten hold or add a Beat Transition`
          : `Low visual momentum (${duration.toFixed(1)}s) — add a cut, zoom keyframe, or callout`,
      });
    }
    runStart = -1;
    runSum = 0;
    runCount = 0;
    runRef = null;
  };

  for (let i = 0; i < bins.length; i++) {
    if (bins[i].level === "slow") {
      if (runStart < 0) {
        runStart = i;
        runRef = binSceneRef[i];
      }
      runSum += bins[i].energy;
      runCount++;
    } else {
      flushRun(i - 1);
    }
  }
  flushRun(bins.length - 1);

  // Compute quietest / busiest moments (over 1s rolling window for editorial stability)
  const winBins = Math.max(1, Math.round(1.0 / step));
  let quietestSec = 0;
  let quietestVal = Infinity;
  let busiestSec = 0;
  let busiestVal = -Infinity;
  for (let i = 0; i <= Math.max(0, bins.length - winBins); i++) {
    let sum = 0;
    for (let k = 0; k < winBins && i + k < bins.length; k++) sum += bins[i + k].energy;
    const avg = sum / winBins;
    if (avg < quietestVal) {
      quietestVal = avg;
      quietestSec = bins[i].startSec;
    }
    if (avg > busiestVal) {
      busiestVal = avg;
      busiestSec = bins[i].startSec;
    }
  }

  const slowDuration = slowZones.reduce((acc, z) => acc + z.duration, 0);
  const slowFraction = Math.min(1, slowDuration / Math.max(0.1, totalDuration));
  const avgEnergy = bins.reduce((acc, b) => acc + b.energy, 0) / Math.max(1, bins.length);
  const paceScore = Math.round(
    Math.max(15, Math.min(100, 100 - slowFraction * 65 + (avgEnergy - 0.35) * 20))
  );

  return {
    bins,
    slowZones,
    paceScore,
    quietestSec,
    busiestSec,
    totalDuration,
  };
}

/**
 * 1-Click Pace Tightener: shortens overly long static beat holds flagged in `slowZones`
 * by ~28% while keeping every beat cleanly readable (>= 0.95s).
 */
export function tightenSceneSlowBeats(
  scene: StageScene,
  slowZones: TimelineSlowZone[]
): StageScene {
  const flaggedBeats = new Set<number>();
  for (const z of slowZones) {
    if (z.sceneId === scene.id && z.beatIndex !== undefined) {
      flaggedBeats.add(z.beatIndex);
    }
  }
  if (flaggedBeats.size === 0) return scene;
  let next = scene;
  for (const bIdx of flaggedBeats) {
    const curHold = next.beats[bIdx]?.hold ?? 0;
    if (curHold > 1.25) {
      const trimmed = Math.max(0.95, Math.round(curHold * 0.72 * 10) / 10);
      next = setBeatHold(next, bIdx, trimmed);
    }
  }
  return next;
}
