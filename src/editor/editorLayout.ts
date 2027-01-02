// src/editor/editorLayout.ts
//
// Persistent Studio workspace layout configuration & clamping.
// Guarantees sane dimensions across window resizes and clean defaults
// for Phase A's 3-pane Studio layout (Left Asset Rail, Center Stage,
// Right Contextual Inspector, Bottom Timeline).

import type {
  EditorLayoutState,
  EditorWorkspacePage,
  PlaybackResolution,
  StudioLeftTab,
  StudioRightTab,
} from "./editorTypes";

export const EDITOR_LAYOUT_STORAGE_KEY = "briefcast.editor.layout.v1";

export const LEFT_RAIL_MIN_PX = 240;
export const LEFT_RAIL_MAX_PX = 420;
export const RIGHT_INSPECTOR_MIN_PX = 260;
export const RIGHT_INSPECTOR_MAX_PX = 440;
export const TIMELINE_MIN_PX = 180;
export const TIMELINE_MAX_PX = 560;

const VALID_LEFT_TABS: readonly StudioLeftTab[] = [
  "media",
  "text",
  "transitions",
  "effects",
  "scenes",
  "audio",
  "captions",
  "brand",
];

const VALID_RIGHT_TABS: readonly StudioRightTab[] = ["inspector", "ai", "properties"];

const VALID_PAGES: readonly EditorWorkspacePage[] = [
  "media",
  "edit",
  "motion",
  "color",
  "audio",
  "deliver",
];

const VALID_RESOLUTIONS: readonly PlaybackResolution[] = ["full", "half", "quarter"];

export const DEFAULT_EDITOR_LAYOUT: EditorLayoutState = {
  workspaceMode: "studio",
  activePage: "edit",
  playbackResolution: "full",
  dualMonitorOpen: false,
  dropFrameTimecode: false,
  leftRailOpen: true,
  leftRailWidth: 300,
  leftTab: "media",
  rightInspectorOpen: true,
  rightInspectorWidth: 300,
  rightTab: "inspector",
  timelineHeight: 260,
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function sanitizeEditorLayout(
  raw: Partial<EditorLayoutState> | null | undefined
): EditorLayoutState {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_EDITOR_LAYOUT };
  return {
    workspaceMode: raw.workspaceMode === "classic" ? "classic" : "studio",
    activePage: VALID_PAGES.includes(raw.activePage as EditorWorkspacePage)
      ? (raw.activePage as EditorWorkspacePage)
      : DEFAULT_EDITOR_LAYOUT.activePage,
    playbackResolution: VALID_RESOLUTIONS.includes(raw.playbackResolution as PlaybackResolution)
      ? (raw.playbackResolution as PlaybackResolution)
      : DEFAULT_EDITOR_LAYOUT.playbackResolution,
    dualMonitorOpen:
      typeof raw.dualMonitorOpen === "boolean"
        ? raw.dualMonitorOpen
        : DEFAULT_EDITOR_LAYOUT.dualMonitorOpen,
    dropFrameTimecode:
      typeof raw.dropFrameTimecode === "boolean"
        ? raw.dropFrameTimecode
        : DEFAULT_EDITOR_LAYOUT.dropFrameTimecode,
    leftRailOpen:
      typeof raw.leftRailOpen === "boolean"
        ? raw.leftRailOpen
        : DEFAULT_EDITOR_LAYOUT.leftRailOpen,
    leftRailWidth: clamp(
      typeof raw.leftRailWidth === "number"
        ? raw.leftRailWidth
        : DEFAULT_EDITOR_LAYOUT.leftRailWidth,
      LEFT_RAIL_MIN_PX,
      LEFT_RAIL_MAX_PX
    ),
    leftTab: VALID_LEFT_TABS.includes(raw.leftTab as StudioLeftTab)
      ? (raw.leftTab as StudioLeftTab)
      : DEFAULT_EDITOR_LAYOUT.leftTab,
    rightInspectorOpen:
      typeof raw.rightInspectorOpen === "boolean"
        ? raw.rightInspectorOpen
        : DEFAULT_EDITOR_LAYOUT.rightInspectorOpen,
    rightInspectorWidth: clamp(
      typeof raw.rightInspectorWidth === "number"
        ? raw.rightInspectorWidth
        : DEFAULT_EDITOR_LAYOUT.rightInspectorWidth,
      RIGHT_INSPECTOR_MIN_PX,
      RIGHT_INSPECTOR_MAX_PX
    ),
    rightTab: VALID_RIGHT_TABS.includes(raw.rightTab as StudioRightTab)
      ? (raw.rightTab as StudioRightTab)
      : DEFAULT_EDITOR_LAYOUT.rightTab,
    timelineHeight: clamp(
      typeof raw.timelineHeight === "number"
        ? raw.timelineHeight
        : DEFAULT_EDITOR_LAYOUT.timelineHeight,
      TIMELINE_MIN_PX,
      TIMELINE_MAX_PX
    ),
  };
}

export function loadEditorLayout(storage?: Pick<Storage, "getItem">): EditorLayoutState {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return { ...DEFAULT_EDITOR_LAYOUT };
  try {
    const raw = store.getItem(EDITOR_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EDITOR_LAYOUT };
    return sanitizeEditorLayout(JSON.parse(raw) as Partial<EditorLayoutState>);
  } catch {
    return { ...DEFAULT_EDITOR_LAYOUT };
  }
}

export function saveEditorLayout(
  layout: EditorLayoutState,
  storage?: Pick<Storage, "setItem">
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(EDITOR_LAYOUT_STORAGE_KEY, JSON.stringify(sanitizeEditorLayout(layout)));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}
