// utils/stage/stageUserTemplates.ts
//
// Custom user-saved Scene templates persisted in localStorage with live JPEG thumbnails and
// reactive subscription hooks so creators can save their own branded intros, lower-thirds, and
// promo scenes and reuse them from Studio → Scenes → My Templates or Stage Studio → Saved.
import { useSyncExternalStore } from "react";
import { duplicateScene, refitSceneToWidth } from "./stageEditing";
import type { StageBackground, StageScene } from "./stageTypes";

const STORAGE_KEY = "briefcast.stage.userTemplates.v1";
const MAX_USER_TEMPLATES = 32;

export interface UserSceneTemplate {
  id: string;
  name: string;
  createdAt: string;
  beatCount: number;
  background: StageBackground;
  /** Compact JPEG data URL captured from the live WebGL stage canvas (optional). */
  thumbnail?: string;
  scene: StageScene;
}

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `tpl_${Math.random().toString(36).slice(2, 10)}`;

let cachedTemplates: UserSceneTemplate[] | null = null;
const listeners = new Set<() => void>();
let storageListenerAttached = false;

function notify(): void {
  for (const fn of listeners) fn();
}

function readFromStorage(): UserSceneTemplate[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is UserSceneTemplate =>
        !!item &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        !!item.scene &&
        Array.isArray(item.scene.elements) &&
        Array.isArray(item.scene.beats)
    );
  } catch {
    return [];
  }
}

export function loadUserSceneTemplates(): UserSceneTemplate[] {
  cachedTemplates = readFromStorage();
  return cachedTemplates;
}

function getSnapshot(): UserSceneTemplate[] {
  if (cachedTemplates === null) cachedTemplates = readFromStorage();
  return cachedTemplates;
}

export function subscribeUserSceneTemplates(listener: () => void): () => void {
  listeners.add(listener);
  if (!storageListenerAttached && typeof window !== "undefined") {
    storageListenerAttached = true;
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY) {
        cachedTemplates = readFromStorage();
        notify();
      }
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useUserSceneTemplates(): UserSceneTemplate[] {
  return useSyncExternalStore(subscribeUserSceneTemplates, getSnapshot, () => []);
}

function persist(list: UserSceneTemplate[]): void {
  const trimmed = list.slice(0, MAX_USER_TEMPLATES);
  cachedTemplates = trimmed;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
    }
  } catch {
    // If thumbnails exceed localStorage quota, strip thumbnails from oldest entries first and retry.
    try {
      if (typeof localStorage !== "undefined") {
        const compact = trimmed.map((item, idx) =>
          idx >= 8 ? { ...item, thumbnail: undefined } : item
        );
        cachedTemplates = compact;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
      }
    } catch (err) {
      console.warn("Could not save custom scene templates:", err);
    }
  }
  notify();
}

// Captures a compact live JPEG thumbnail from the active WebGL Stage canvas (preserveDrawingBuffer: true).
export function captureStageThumbnail(maxWidth = 320): string | undefined {
  try {
    if (typeof document === "undefined") return undefined;
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-stage-render-canvas="true"]');
    if (!canvas || canvas.width <= 0 || canvas.height <= 0) return undefined;
    const w = Math.min(maxWidth, canvas.width);
    const h = Math.max(1, Math.round((w * canvas.height) / canvas.width));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const ctx = off.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(canvas, 0, 0, w, h);
    const url = off.toDataURL("image/jpeg", 0.78);
    return url.startsWith("data:image/") ? url : undefined;
  } catch {
    return undefined;
  }
}

export function saveUserSceneTemplate(
  name: string,
  scene: StageScene,
  thumbnail?: string
): UserSceneTemplate[] {
  const trimmed = name.trim() || scene.name?.trim() || "Custom scene";
  const snapshot: StageScene = JSON.parse(JSON.stringify(scene));
  const entry: UserSceneTemplate = {
    id: newId(),
    name: trimmed,
    createdAt: new Date().toISOString(),
    beatCount: snapshot.beats.length,
    background: snapshot.background,
    ...(thumbnail ? { thumbnail } : {}),
    scene: { ...snapshot, name: trimmed },
  };
  const next = [entry, ...loadUserSceneTemplates()].slice(0, MAX_USER_TEMPLATES);
  persist(next);
  return cachedTemplates ?? next;
}

export function deleteUserSceneTemplate(id: string): UserSceneTemplate[] {
  const next = loadUserSceneTemplates().filter((t) => t.id !== id);
  persist(next);
  return cachedTemplates ?? next;
}

// Applies a saved user template onto an existing scene, preserving its timeline identity, position,
// and target stage dimensions (refitting layout, typography & camera pans cleanly if aspect differs).
export function applyUserSceneTemplate(existing: StageScene, template: UserSceneTemplate): StageScene {
  const cloned = duplicateScene(template.scene, existing.startTime);
  const refitted =
    Math.abs(cloned.width - existing.width) >= 1
      ? refitSceneToWidth(cloned, existing.width)
      : cloned;
  return {
    ...refitted,
    id: existing.id,
    name: template.name,
    startTime: existing.startTime,
    layer: existing.layer,
    width: existing.width,
    height: existing.height,
  };
}
