// src/editor/nativePlaybackBus.ts
//
// Zero-prop-drilling synchronization bus bridging Stage 5A's dedicated 60 fps Rust Master-Clock
// playback engine (`services/native_playback.rs` + `wgpu::Surface` child viewport) with
// NativeViewportHost, VideoPlayer transport controls, Dashboard shortcuts, and VideoTimelineDocker.

import { useSyncExternalStore } from "react";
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
let lastOutputUpdatedAtMs = 0;
const listeners = new Set<() => void>();
const hideReasons = new Set<string>();
let lastAppliedVisible = true;

function emit() {
  listeners.forEach((fn) => fn());
}

function updateSnapshot(patch: Partial<NativePlaybackSnapshot>) {
  const next: NativePlaybackSnapshot = { ...snapshot, ...patch };
  if (patch.outputTime !== undefined || patch.playing !== undefined || patch.speed !== undefined) {
    lastOutputUpdatedAtMs = typeof performance !== "undefined" ? performance.now() : 0;
  }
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
 * Returns a 60 fps interpolated output time between Rust's ~30 Hz `engine-playhead` ticks so the
 * red scrub bar and timeline playhead glide smoothly with zero stepping or React churn.
 */
export function getSmoothNativeOutputTime(): number {
  if (!snapshot.playing) return snapshot.outputTime;
  const now = typeof performance !== "undefined" ? performance.now() : 0;
  const elapsed =
    lastOutputUpdatedAtMs > 0 ? Math.min(0.12, Math.max(0, (now - lastOutputUpdatedAtMs) / 1000)) : 0;
  const predicted = snapshot.outputTime + elapsed * (snapshot.speed || 1);
  return snapshot.totalDuration > 0
    ? Math.max(0, Math.min(snapshot.totalDuration, predicted))
    : Math.max(0, predicted);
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
}

export function applyNativePlayheadEvent(ev: EngineNativePlayheadEvent): void {
  updateSnapshot({
    playing: ev.playing,
    speed: ev.speed,
    outputTime: ev.outputTime,
    totalDuration: ev.totalDuration,
    activeClipIndex: ev.activeClipIndex,
    fps: ev.fps,
    gpuTimeMs: ev.gpuTimeMs,
  });
}

export async function nativePlay(speed?: number): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  updateSnapshot({ playing: true, speed: speed ?? (snapshot.speed || 1) });
  try {
    const st = await engineNativePlaybackControl({ type: "play", speed });
    applyNativePlaybackStatus(st);
  } catch {
    updateSnapshot({ playing: false });
  }
}

export async function nativePause(): Promise<void> {
  if (!isNativePhotoModeActive()) return;
  updateSnapshot({ playing: false });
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
  const clamped = Math.max(0, Math.min(snapshot.totalDuration || outputTime, outputTime));
  updateSnapshot({ outputTime: clamped });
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
  updateSnapshot({ playing: false, outputTime: 0, activeClipIndex: 0 });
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
