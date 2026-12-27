// src/editor/studio/colorMonitorBus.ts
//
// Lightweight reactive state bus connecting ProColorPanel, VideoScopesPanel, and GradeCanvas
// for zero-latency 60 fps monitoring overlays (Split-Screen Wipe, False Color IRE, Zebras,
// Qualifier/Window Highlight Matte, and Grabbed Still Wipe Comparison) without re-rendering
// VideoPlayer.tsx on every drag.

import { useSyncExternalStore } from "react";

export type ColorMonitorOverlayMode = "none" | "false-color" | "zebras" | "highlight";

export interface ColorMonitorState {
  overlayMode: ColorMonitorOverlayMode;
  /** Node ID whose qualifier/window matte is shown when `overlayMode === "highlight"`. */
  highlightNodeId: string | null;
  /** Split-screen wipe enabled (left = original or grabbed still, right = live grade). */
  wipeEnabled: boolean;
  /** Normalized horizontal divider (0..1, default 0.5). */
  wipeX: number;
  /** Optional grabbed still data URL to compare on the left of the split wipe (null = Original). */
  wipeStillDataUrl: string | null;
  wipeStillLabel: string | null;
}

let state: ColorMonitorState = {
  overlayMode: "none",
  highlightNodeId: null,
  wipeEnabled: false,
  wipeX: 0.5,
  wipeStillDataUrl: null,
  wipeStillLabel: null,
};

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function getColorMonitorState(): ColorMonitorState {
  return state;
}

export function updateColorMonitorState(patch: Partial<ColorMonitorState>): void {
  state = { ...state, ...patch };
  emit();
}

export function resetColorMonitorState(): void {
  state = {
    overlayMode: "none",
    highlightNodeId: null,
    wipeEnabled: false,
    wipeX: 0.5,
    wipeStillDataUrl: null,
    wipeStillLabel: null,
  };
  emit();
}

export function useColorMonitorState(): ColorMonitorState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getColorMonitorState,
    getColorMonitorState
  );
}
