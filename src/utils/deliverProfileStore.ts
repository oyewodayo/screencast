// src/utils/deliverProfileStore.ts
//
// Shared reactive store for Briefcast's export settings & active Deliver mastering codec profile
// so the Deliver workspace panel (`DeliverExportPanel.tsx`), timeline Save button, and Save ▾
// popover (`ExportOptionsPopover.tsx`) always stay in 100% sync as a single source of truth.

import { useSyncExternalStore } from "react";
import type { ExportQuality } from "../hooks/useVideoEditStore";
import type {
  BatchExportFormat,
  ExportFormat,
  ExportFraming,
} from "../components/docker/ExportOptionsPopover";

export interface ExportPreferencesSnapshot {
  deliverProfileId: string | null;
  quality: ExportQuality;
  format: ExportFormat;
  framing: ExportFraming;
  loudness: number | null;
  customOutputPath: string | null;
}

let state: ExportPreferencesSnapshot = {
  deliverProfileId: null,
  quality: "standard",
  format: "original",
  framing: "fit-blur",
  loudness: null,
  customOutputPath: null,
};

interface ExportActionBridge {
  chooseLocation: () => void | Promise<void>;
  batchExport: (formats: BatchExportFormat[]) => void | Promise<void>;
}

let actionBridge: ExportActionBridge | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function getExportPreferences(): ExportPreferencesSnapshot {
  return state;
}

export function updateExportPreferences(
  patch: Partial<ExportPreferencesSnapshot>
): void {
  const next: ExportPreferencesSnapshot = { ...state, ...patch };
  if (
    next.deliverProfileId === state.deliverProfileId &&
    next.quality === state.quality &&
    next.format === state.format &&
    next.framing === state.framing &&
    next.loudness === state.loudness &&
    next.customOutputPath === state.customOutputPath
  ) {
    return;
  }
  state = next;
  emit();
}

export function subscribeExportPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useExportPreferences(): ExportPreferencesSnapshot {
  return useSyncExternalStore(
    subscribeExportPreferences,
    getExportPreferences,
    getExportPreferences
  );
}

export function registerExportActionBridge(
  bridge: ExportActionBridge | null
): () => void {
  actionBridge = bridge;
  return () => {
    if (actionBridge === bridge) actionBridge = null;
  };
}

export function triggerExportChooseLocation(): void {
  void actionBridge?.chooseLocation();
}

export function triggerExportPublishPack(formats: BatchExportFormat[]): void {
  void actionBridge?.batchExport(formats);
}

export function setSelectedDeliverProfileId(id: string | null): void {
  updateExportPreferences({
    deliverProfileId: id && id !== "default-mp4" ? id : null,
  });
}

export function getSelectedDeliverProfileId(): string | null {
  return state.deliverProfileId;
}

// -----------------------------------------------------------------------------
// Persistent Saved Custom Export Presets (`localStorage`)
// -----------------------------------------------------------------------------

export interface SavedExportPreset {
  id: string;
  name: string;
  format: ExportFormat;
  framing: ExportFraming;
  quality: ExportQuality;
  loudness: number | null;
  deliverProfileId: string | null;
  createdAt: number;
}

export const SAVED_EXPORT_PRESETS_KEY = "briefcast.savedExportPresets.v1";

function loadSavedExportPresets(): SavedExportPreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(SAVED_EXPORT_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SavedExportPreset =>
        !!p &&
        typeof p === "object" &&
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        typeof p.format === "string" &&
        typeof p.framing === "string" &&
        typeof p.quality === "string"
    );
  } catch {
    return [];
  }
}

function persistSavedExportPresets(list: SavedExportPreset[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SAVED_EXPORT_PRESETS_KEY, JSON.stringify(list));
  } catch {
    /* storage quota / private mode */
  }
}

let savedPresets: SavedExportPreset[] = loadSavedExportPresets();
const presetListeners = new Set<() => void>();

function emitPresets() {
  presetListeners.forEach((fn) => fn());
}

export function getSavedExportPresets(): SavedExportPreset[] {
  return savedPresets;
}

export function subscribeSavedExportPresets(listener: () => void): () => void {
  presetListeners.add(listener);
  return () => {
    presetListeners.delete(listener);
  };
}

export function useSavedExportPresets(): SavedExportPreset[] {
  return useSyncExternalStore(
    subscribeSavedExportPresets,
    getSavedExportPresets,
    getSavedExportPresets
  );
}

export function saveCurrentExportPreset(name: string): SavedExportPreset {
  const trimmed = name.trim() || "Custom Preset";
  const existingIdx = savedPresets.findIndex(
    (p) => p.name.toLowerCase() === trimmed.toLowerCase()
  );
  const entry: SavedExportPreset = {
    id:
      existingIdx >= 0
        ? savedPresets[existingIdx].id
        : `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    format: state.format,
    framing: state.framing,
    quality: state.quality,
    loudness: state.loudness,
    deliverProfileId: state.deliverProfileId,
    createdAt: Date.now(),
  };
  const next =
    existingIdx >= 0
      ? savedPresets.map((p, i) => (i === existingIdx ? entry : p))
      : [entry, ...savedPresets];
  savedPresets = next;
  persistSavedExportPresets(next);
  emitPresets();
  return entry;
}

export function deleteSavedExportPreset(id: string): void {
  const next = savedPresets.filter((p) => p.id !== id);
  if (next.length === savedPresets.length) return;
  savedPresets = next;
  persistSavedExportPresets(next);
  emitPresets();
}

export function applySavedExportPreset(preset: SavedExportPreset): void {
  updateExportPreferences({
    format: preset.format,
    framing: preset.framing,
    quality: preset.quality,
    loudness: preset.loudness,
    deliverProfileId: preset.deliverProfileId,
  });
}

export function matchesSavedExportPreset(
  prefs: ExportPreferencesSnapshot,
  preset: SavedExportPreset
): boolean {
  return (
    prefs.format === preset.format &&
    prefs.framing === preset.framing &&
    prefs.quality === preset.quality &&
    prefs.loudness === preset.loudness &&
    prefs.deliverProfileId === preset.deliverProfileId
  );
}

export function suggestExportPresetName(prefs: ExportPreferencesSnapshot): string {
  const fmt = prefs.format === "original" ? "Original" : prefs.format;
  const qMap: Record<ExportQuality, string> = {
    small: "Small",
    standard: "Standard",
    high: "High",
    youtube: "YouTube",
    social: "Social",
  };
  const q = qMap[prefs.quality] ?? prefs.quality;
  const lufs = prefs.loudness != null ? ` · ${prefs.loudness} LUFS` : "";
  return `${fmt} · ${q}${lufs}`;
}
