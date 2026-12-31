// src/utils/smoothPlayheadClock.ts
//
// Single authoritative visual playhead clock shared by VideoPlayer's red scrub bar,
// VideoTimelineDocker's white playhead needle, and Compact View's canvas playhead.
//
// Guarantees:
// 1. Paused / scrubbing / dragging forward or backward -> instant 0 ms snap on BOTH bars.
// 2. Playing forward -> strictly monotonic (never jumps backward on stale clip-swap frames),
//    phase-locked to the real media clock, bridges brief `null` proxy-swap windows smoothly,
//    and locks cleanly if the media clock stops advancing (zero drift / zero snap-back).
// 3. Explicit seeks, clip clicks, or loop-to-zero -> immediate synchronous snap across all bars.

export interface SmoothClockStepInput {
  rawTime: number | null | undefined;
  playing: boolean;
  duration: number;
  nowMs?: number;
  speed?: number;
}

const MAX_DT_SEC = 0.05;
const STATIONARY_LOCK_MS = 220;
const NULL_BRIDGE_MAX_MS = 260;
const PHASE_LOCK_GAIN = 0.28;
const MAX_LEAD_BEFORE_HOLD_SEC = 0.12;
const LARGE_FORWARD_JUMP_SEC = 1.25;
const EOF_WRAP_MARGIN_SEC = 0.35;
const START_WRAP_MARGIN_SEC = 0.25;

export class SmoothPlayheadClock {
  private visualTime = 0;
  private initialized = false;
  private lastWallMs = 0;
  private lastRaw: number | null = null;
  private lastRawChangeMs = 0;
  private lastStepWallMs = -1;
  private listeners = new Set<(time: number) => void>();

  getTime(): number {
    return this.visualTime;
  }

  subscribe(listener: (time: number) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const t = this.visualTime;
    this.listeners.forEach((fn) => fn(t));
  }

  /**
   * Immediately snaps the visual clock to an exact timestamp (used for manual scrub/drag,
   * clicking a clip, pausing on an exact frame, or restarting from 0:00).
   */
  snap(time: number, duration = Number.POSITIVE_INFINITY, nowMs = defaultNowMs()): number {
    const clamped = clampTime(time, duration);
    this.visualTime = clamped;
    this.initialized = true;
    this.lastWallMs = nowMs;
    this.lastRaw = clamped;
    this.lastRawChangeMs = nowMs;
    this.lastStepWallMs = nowMs;
    this.emit();
    return clamped;
  }

  /**
   * Re-anchors wall-clock timing when playback starts/resumes so the very first frame never
   * leaps forward by accumulated paused wall-clock time.
   */
  onPlayResume(nowMs = defaultNowMs()): void {
    this.lastWallMs = nowMs;
    this.lastRawChangeMs = nowMs;
    this.lastStepWallMs = -1;
  }

  /**
   * Freezes timing immediately on pause and optionally snaps to an exact known frame time.
   */
  onPause(exactTime?: number | null, duration = Number.POSITIVE_INFINITY, nowMs = defaultNowMs()): void {
    if (exactTime != null && Number.isFinite(exactTime)) {
      this.snap(exactTime, duration, nowMs);
      return;
    }
    this.lastWallMs = nowMs;
    this.lastStepWallMs = nowMs;
  }

  /**
   * Advances or reads the unified smooth visual playhead for the current animation frame.
   * Safe to call from multiple consumers (scrub bar + timeline playhead) in the same rAF frame:
   * duplicate calls within 4 ms return the exact same computed time without double-stepping!
   */
  step(input: SmoothClockStepInput): number {
    const nowMs = input.nowMs ?? defaultNowMs();
    const duration = Number.isFinite(input.duration) && input.duration > 0 ? input.duration : 0;
    const raw =
      input.rawTime != null && Number.isFinite(input.rawTime)
        ? clampTime(input.rawTime, duration > 0 ? duration : Number.POSITIVE_INFINITY)
        : null;

    if (!input.playing) {
      if (raw !== null) {
        this.visualTime = raw;
        this.initialized = true;
        this.lastRaw = raw;
        this.lastRawChangeMs = nowMs;
      }
      this.lastWallMs = nowMs;
      this.lastStepWallMs = nowMs;
      return this.visualTime;
    }

    // Coalesce multiple consumers reading within the same 60 fps animation frame (< 4 ms apart)
    // so both the red scrub bar and white timeline needle see the exact same millisecond.
    if (this.initialized && this.lastStepWallMs >= 0 && nowMs - this.lastStepWallMs < 4) {
      return this.visualTime;
    }

    const dt =
      this.initialized && this.lastWallMs > 0
        ? Math.min(MAX_DT_SEC, Math.max(0, (nowMs - this.lastWallMs) / 1000))
        : 0;
    this.lastWallMs = nowMs;
    this.lastStepWallMs = nowMs;

    const speed =
      input.speed != null && Number.isFinite(input.speed) && input.speed !== 0
        ? input.speed
        : 1;

    if (!this.initialized) {
      if (raw === null) return 0;
      this.visualTime = raw;
      this.initialized = true;
      this.lastRaw = raw;
      this.lastRawChangeMs = nowMs;
      return this.visualTime;
    }

    if (raw !== null) {
      if (this.lastRaw === null || Math.abs(raw - this.lastRaw) > 1e-4) {
        this.lastRaw = raw;
        this.lastRawChangeMs = nowMs;
      }
      const rawAgeMs = nowMs - this.lastRawChangeMs;
      const predicted = this.visualTime + dt * speed;

      if (speed > 0) {
        // Explicit loop-back from the very end of the timeline to 0:00 while playing.
        const isLoopWrapToStart =
          duration > 1.0 &&
          this.visualTime >= duration - EOF_WRAP_MARGIN_SEC &&
          raw <= START_WRAP_MARGIN_SEC;
        if (isLoopWrapToStart) {
          this.visualTime = raw;
        } else if (raw - this.visualTime > LARGE_FORWARD_JUMP_SEC) {
          // Genuine large forward jump (e.g. external seek ahead while playing).
          this.visualTime = raw;
        } else if (rawAgeMs >= STATIONARY_LOCK_MS) {
          // Underlying media clock has stopped advancing (buffering/stalled): hold steady
          // instead of drifting forward and snapping back. Never jump backward.
          if (raw > this.visualTime) {
            this.visualTime = raw;
          }
        } else if (raw >= this.visualTime) {
          // Real media clock is at or ahead of visual: phase-lock smoothly forward.
          const blended = predicted + (raw - predicted) * PHASE_LOCK_GAIN;
          this.visualTime = Math.max(this.visualTime, blended);
        } else {
          // Real media clock lags slightly behind visual (IPC latency, heavy photo decode, or
          // stale clip-swap frame): NEVER jerk backward! Smoothly brake to 0 over 120 ms so the
          // real clock catches up invisibly with zero sawtooth jitter and zero runaway drift.
          const lead = this.visualTime - raw;
          const brake = Math.max(0, 1 - lead / MAX_LEAD_BEFORE_HOLD_SEC);
          this.visualTime = this.visualTime + dt * speed * brake;
        }
      } else {
        // Reverse playback (`speed < 0`): strictly monotonically non-increasing.
        const isLoopWrapToEnd =
          duration > 1.0 &&
          this.visualTime <= START_WRAP_MARGIN_SEC &&
          raw >= duration - EOF_WRAP_MARGIN_SEC;
        if (isLoopWrapToEnd) {
          this.visualTime = raw;
        } else if (this.visualTime - raw > LARGE_FORWARD_JUMP_SEC) {
          this.visualTime = raw;
        } else if (rawAgeMs >= STATIONARY_LOCK_MS) {
          if (raw < this.visualTime) {
            this.visualTime = raw;
          }
        } else if (raw <= this.visualTime) {
          const blended = predicted + (raw - predicted) * PHASE_LOCK_GAIN;
          this.visualTime = Math.min(this.visualTime, blended);
        } else {
          const lead = raw - this.visualTime;
          const brake = Math.max(0, 1 - lead / MAX_LEAD_BEFORE_HOLD_SEC);
          this.visualTime = this.visualTime + dt * speed * brake;
        }
      }
    } else {
      // Brief `null` during an active clip swap: bridge smoothly for up to NULL_BRIDGE_MAX_MS,
      // decaying smoothly to hold so visual never races far ahead during a slow swap.
      const rawAgeMs = nowMs - this.lastRawChangeMs;
      if (rawAgeMs < NULL_BRIDGE_MAX_MS) {
        const decay = Math.max(0, 1 - rawAgeMs / NULL_BRIDGE_MAX_MS);
        this.visualTime = this.visualTime + dt * speed * decay;
      }
    }

    this.visualTime = clampTime(
      this.visualTime,
      duration > 0 ? duration : Number.POSITIVE_INFINITY
    );
    return this.visualTime;
  }
}

function defaultNowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function clampTime(t: number, duration: number): number {
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.min(duration, t));
}

/** Singleton shared by VideoPlayer scrub bar, VideoTimelineDocker playhead, and Compact View. */
export const sharedPlayheadClock = new SmoothPlayheadClock();
