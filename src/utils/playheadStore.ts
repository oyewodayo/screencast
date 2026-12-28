// utils/playheadStore.ts
//
// High-frequency (~4Hz) video playhead timestamps kept outside Dashboard's React state via
// useSyncExternalStore. Prevents every <video> timeupdate and timeline output-time report from
// re-rendering the entire 6,600-line Dashboard, Sidebar, EditorMenuBar, and BottomDocker tree —
// only VideoTimelineDocker and the player's overlay consumer subscribe.
import { useSyncExternalStore } from "react";

let sourceTime = 0;
let outputTime = 0;
const sourceListeners = new Set<() => void>();
const outputListeners = new Set<() => void>();

export const getPlayheadSourceTime = (): number => sourceTime;
export const getPlayheadOutputTime = (): number => outputTime;

export function setPlayheadSourceTime(next: number): void {
  if (Object.is(sourceTime, next)) return;
  sourceTime = next;
  sourceListeners.forEach((fn) => fn());
}

export function setPlayheadOutputTime(next: number): void {
  if (Object.is(outputTime, next)) return;
  outputTime = next;
  outputListeners.forEach((fn) => fn());
}

const subscribeSource = (listener: () => void) => {
  sourceListeners.add(listener);
  return () => {
    sourceListeners.delete(listener);
  };
};

export const subscribePlayheadOutput = (listener: () => void) => {
  outputListeners.add(listener);
  return () => {
    outputListeners.delete(listener);
  };
};

export function usePlayheadSourceTime(): number {
  return useSyncExternalStore(subscribeSource, getPlayheadSourceTime, getPlayheadSourceTime);
}

export function usePlayheadOutputTime(): number {
  return useSyncExternalStore(subscribePlayheadOutput, getPlayheadOutputTime, getPlayheadOutputTime);
}
