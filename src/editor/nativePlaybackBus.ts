// src/editor/nativePlaybackBus.ts
//
// Zero-prop-drilling synchronization bus bridging Stage 5A's dedicated 60 fps Rust Master-Clock
// playback engine (`services/native_playback.rs` + `wgpu::Surface` child viewport) with
// NativeViewportHost, VideoPlayer transport controls, Dashboard shortcuts, and VideoTimelineDocker.

import { useSyncExternalStore } from "react";
import { sharedPlayheadClock } from "../utils/smoothPlayheadClock";
import {
  engineNativePlaybackControl,
  engineNativeViewportSetVisible,
  type EngineNativePlayheadEvent,
  type EngineNativePlaybackStatus,
} from "./engineClient";

export interface NativePlaybackSnapshot {
  active: boolean;
  surfaceAttached: boolean;
  playing: boolean;
  speed: number;
  outputTime: number;
  totalDuration: number;
  activeClipIndex: number;
  fps: number;
  gpuTimeMs: number;
  backend: string;
}

const DEFAULT_SNAPSHOT: NativePlaybackSnapshot = {
  active: false,
  surfaceAttached: false,
  playing: false,
  speed: 1,
  outputTime: 0,
  totalDuration: 0,
  activeClipIndex: 0,
  fps: 60,
  gpuTimeMs: 0,
  backend: "",
};

let snapshot: NativePlaybackSnapshot = { ...DEFAULT_SNAPSHOT };
const listeners = new Set<() => void>();
const hideReasons = new Set<string>();
let lastAppliedVisible = true;

function emit() {
  listeners.forEach((fn) => fn());
}

function updateSnapshot(patch: Partial<NativePlaybackSnapshot>) {
  const next: NativePlaybackSnapshot = { ...snapshot, ...patch };
  if (
    next.active === snapshot.active &&
    next.surfaceAttached === snapshot.surfaceAttached &&
    next.playing === snapshot.playing &&
    next.speed === snapshot.speed &&
    next.outputTime === snapshot.outputTime &&
    next.totalDuration === snapshot.totalDuration &&
    next.activeClipIndex === snapshot.activeClipIndex &&
    next.fps === snapshot.fps &&
    next.gpuTimeMs === snapshot.gpuTimeMs &&
    next.backend === snapshot.backend
  ) {
    return;
  }
  snapshot = next;
  emit();
}

export function getNativePlaybackSnapshot(): NativePlaybackSnapshot {
  return snapshot;
}

/**
 * Returns the 60 fps strictly-monotonic smooth output time for native Rust playback via the
 * single shared `sharedPlayheadClock` — eliminating sawtooth backward jerks when 30 Hz Rust
 * `engine-playhead` IPC events arrive with variable decode/IPC latency.
 */
export function getSmoothNativeOutputTime(): number {
  const dur = snapshot.totalDuration > 0 ? snapshot.totalDuration : Number.POSITIVE_INFINITY;
  return sharedPlayheadClock.step({
    rawTime: snapshot.outputTime,
    playing: snapshot.playing,
    duration: dur,
    speed: snapshot.speed || 1,
  });
}

export function isNativePhotoModeActive(): boolean {
  return snapshot.active && snapshot.surfaceAttached;
}

export function subscribeNativePlayback(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNativePlaybackSnapshot(): NativePlaybackSnapshot {
  return useSyncExternalStore(
    subscribeNativePlayback,
    getNativePlaybackSnapshot,
    getNativePlaybackSnapshot
  );
}

export function setNativeViewportState(
  active: boolean,
  surfaceAttached: boolean,
  backend = snapshot.backend
): void {
  if (!active || !surfaceAttached) {
    hideReasons.clear();
    lastAppliedVisible = true;
    updateSnapshot({
      active,
      surfaceAttached,
      playing: false,
      backend,
    });
    return;
  }
  updateSnapshot({ active, surfaceAttached, backend });
}

export function applyNativePlaybackStatus(status: EngineNativePlaybackStatus): void {
  const wasPlaying = snapshot.playing;
  const prevTime = snapshot.outputTime;
  updateSnapshot({
    surfaceAttached: status.surfaceAttached || snapshot.surfaceAttached,
    playing: status.playing,
    speed: status.speed,
    outputTime: status.outputTime,
    totalDuration: status.totalDuration,
    activeClipIndex: status.activeClipIndex,
    fps: status.fps,
    gpuTimeMs: status.lastGpuMs,
  });
  const dur = status.totalDuration > 0 ? status.totalDuration : Number.POSITIVE_INFINITY;
  if (!status.playing) {
    sharedPlayheadClock.onPause(status.outputTime, dur);
  } else if (!wasPlaying) {
    if (dur > 1 && prevTime >= dur - 0.35 && status.outputTime <= 0.25) {
      sharedPlayheadClock.snap(status.outputTime, dur);
    } else {
      sharedPlayheadClock.onPlayResume();
    }
  }
}

export function applyNativePlayheadEvent(ev: EngineNativePlayheadEvent): void {
  const wasPlaying = snapshot.playing;
  updateSnapshot({
    playing: ev.playing,
    speed: ev.speed,
    outputTime: ev.outputTime,
    totalDuration: ev.totalDuration,
    activeClipIndex: ev.activeClipIndex,
    fps: ev.fps,
    gpuTimeMs: ev.gpuTimeMs,
  });
  const dur = ev.totalDuration > 0 ? ev.totalDuration : Number.POSITIVE_INFINITY;
  if (!ev.playing && wasPlaying) {
    sharedPlayheadClock.onPause(ev.outputTime, dur);
  } else if (ev.playing && !wasPlaying) {
    sharedPlayheadClock.onPlayResume();
  }
}

export async function nativePlay(speed?: number): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  const effSpeed = speed ?? (snapshot.speed || 1);
  const dur = snapshot.totalDuration > 0 ? snapshot.totalDuration : Number.POSITIVE_INFINITY;
  if (effSpeed > 0 && snapshot.totalDuration > 0 && snapshot.outputTime >= snapshot.totalDuration - 0.05) {
    sharedPlayheadClock.snap(0, dur);
  } else {
    sharedPlayheadClock.onPlayResume();
  }
  updateSnapshot({ playing: true, speed: effSpeed });
  try {
    const st = await engineNativePlaybackControl({ type: "play", speed });
    applyNativePlaybackStatus(st);
  } catch {
    updateSnapshot({ playing: false });
  }
}

export async function nativePause(): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  const dur = snapshot.totalDuration > 0 ? snapshot.totalDuration : Number.POSITIVE_INFINITY;
  updateSnapshot({ playing: false });
  sharedPlayheadClock.onPause(snapshot.outputTime, dur);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("briefcast:transport-pause-now"));
  }
  try {
    const st = await engineNativePlaybackControl({ type: "pause" });
    applyNativePlaybackStatus(st);
  } catch {
    // ignore
  }
}

export async function nativeTogglePlay(): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  if (snapshot.playing) {
    await nativePause();
  } else {
    await nativePlay();
  }
}

export async function nativeSeek(outputTime: number): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  const dur = snapshot.totalDuration > 0 ? snapshot.totalDuration : Number.POSITIVE_INFINITY;
  const clamped = Math.max(0, Math.min(snapshot.totalDuration || outputTime, outputTime));
  updateSnapshot({ outputTime: clamped });
  sharedPlayheadClock.snap(clamped, dur);
  try {
    const st = await engineNativePlaybackControl({ type: "seek", outputTime: clamped });
    applyNativePlaybackStatus(st);
  } catch {
    // ignore
  }
}

export async function nativeSetSpeed(speed: number): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  updateSnapshot({ speed });
  try {
    const st = await engineNativePlaybackControl({ type: "setSpeed", speed });
    applyNativePlaybackStatus(st);
  } catch {
    // ignore
  }
}

export async function nativeStop(): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  const dur = snapshot.totalDuration > 0 ? snapshot.totalDuration : Number.POSITIVE_INFINITY;
  updateSnapshot({ playing: false, outputTime: 0, activeClipIndex: 0 });
  sharedPlayheadClock.snap(0, dur);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("briefcast:transport-pause-now"));
  }
  try {
    const st = await engineNativePlaybackControl({ type: "stop" });
    applyNativePlaybackStatus(st);
  } catch {
    // ignore
  }
}

/**
 * Reference-counted temporary occlusion hide for the native Win32 child HWND whenever a modal,
 * popover, dropdown menu, export dialog, or non-editor view sits over the Program Monitor.
 */
export function setNativeSurfaceOccluded(reason: string, occluded: boolean): void {
  if (occluded) {
    hideReasons.add(reason);
  } else {
    hideReasons.delete(reason);
  }
  if (!isNativePhotoModeActive()) return;
  const shouldBeVisible = hideReasons.size === 0;
  if (shouldBeVisible === lastAppliedVisible) return;
  lastAppliedVisible = shouldBeVisible;
  void engineNativeViewportSetVisible(shouldBeVisible).catch(() => {});
}
