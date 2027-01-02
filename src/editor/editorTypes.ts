// src/editor/editorTypes.ts
//
// Canonical domain types for Briefcast's Video Editor shell, selection model,
// canvas interaction modes, studio layout, and AI/Inspector snapshots.
//
// Architectural rule:
//   - All editor UI surfaces (MenuBar, Left Asset Rail, Stage Overlays,
//     Right Inspector, Timeline, Keyboard Shortcuts, and Phase B AI Director / MCP)
//     share these exact types rather than maintaining parallel state.

import type { CanvasFormat } from "../utils/canvasFormats";
import type {
  ClipCrop,
  ClipGrade,
  ClipKenBurns,
  ClipTransitionIn,
  ColorFilterPreset,
  TransitionEdge,
} from "../utils/videoEditTypes";

/**
 * Single discriminated-union selection model across the entire editor.
 * Eliminates fragmented selectedOverlayId / selectedImageOverlayId /
 * selectedBlurOverlayId / selectedPipOverlayId / selectedAdjustmentId /
 * selectedSceneId / selectedClipIds synchronization bugs.
 */
export type EditorSelection =
  | { kind: "clip"; ids: string[]; primaryId: string }
  | { kind: "text"; id: string }
  | { kind: "image"; id: string }
  | { kind: "blur"; id: string }
  | { kind: "pip"; id: string }
  | { kind: "audio"; id: string }
  | { kind: "adjustment"; id: string }
  | { kind: "scene"; id: string }
  | { kind: "edge"; edge: TransitionEdge }
  | null;

export type EditorSelectionKind = NonNullable<EditorSelection>["kind"];

/**
 * Mutually exclusive canvas interaction mode.
 * Impossible to arm two placement tools or crop + place at the same time.
 */
export type EditorCanvasMode =
  | "select"
  | "place-text"
  | "place-image"
  | "place-blur"
  | "place-pip"
  | "crop-clip"
  | "mark-bubble"
  | "find-hide";

/**
 * Named panels/tools that can be opened in either docked Studio panes or floating popovers.
 * Shared by EditorMenuBar, Toolbar, Ctrl+K ToolSearch, Shortcuts, and AI Director.
 */
export type EditorPanelId =
  | "effects"
  | "speed"
  | "captions"
  | "transcript"
  | "chapters"
  | "screen-style"
  | "elements"
  | "split-screen"
  | "canvas"
  | "highlight-intro"
  | "shorts"
  | "snapshots"
  | "mixer"
  | "music"
  | "ai-voice"
  | "voice-record"
  | "auto-zoom"
  | "silence"
  | "view-switch"
  | "noise"
  | "extract-audio"
  | "sound-pro"
  | "studio-polish"
  | "export-options"
  | "ai-director"
  | "keyframe-graph";

/**
 * Tabs available in Phase A's persistent Left Asset & FX Browser rail.
 */
export type StudioLeftTab =
  | "media"
  | "text"
  | "transitions"
  | "effects"
  | "scenes"
  | "audio"
  | "captions"
  | "brand";

/**
 * Tabs available in Phase A's persistent Right Contextual Inspector rail.
 */
export type StudioRightTab = "inspector" | "ai" | "properties";

/**
 * DaVinci Resolve–inspired switchable workspace pages.
 * Changing pages adapts default left/right panels and viewer overlays while keeping the same live project.
 */
export type EditorWorkspacePage =
  | "media"
  | "edit"
  | "motion"
  | "color"
  | "audio"
  | "deliver";

/**
 * Preview playback proxy downscale factor.
 */
export type PlaybackResolution = "full" | "half" | "quarter";

/**
 * Pro NLE timeline edit/trim modes.
 */
export type TimelineTrimMode = "select" | "razor" | "ripple" | "roll" | "slip" | "slide";

/**
 * Persistent Studio workspace layout preferences.
 * Stored in localStorage under `briefcast.editor.layout.v1`.
 */
export interface EditorLayoutState {
  /** Workspace presentation mode ("studio" = 3-pane pro layout, "classic" = legacy docked layout). */
  workspaceMode: "studio" | "classic";
  /** Active Resolve-style workspace page. */
  activePage: EditorWorkspacePage;
  /** Preview playback resolution scale. */
  playbackResolution: PlaybackResolution;
  /** Dual-monitor mode: shows Source Monitor beside the Timeline Program Monitor for 3-point editing. */
  dualMonitorOpen: boolean;
  /** SMPTE drop-frame display (`;`) on NTSC 29.97/59.94 timelines. */
  dropFrameTimecode: boolean;
  /** Left asset/library rail visibility & active tab. */
  leftRailOpen: boolean;
  leftRailWidth: number;
  leftTab: StudioLeftTab;
  /** Right contextual inspector rail visibility & active tab. */
  rightInspectorOpen: boolean;
  rightInspectorWidth: number;
  rightTab: StudioRightTab;
  /** Timeline height in pixels (clamped by shell). */
  timelineHeight: number;
}

/**
 * Clean, deterministic JSON snapshot of the open video project.
 * Consumed by:
 *   1. Right Inspector summary & validation
 *   2. Phase B Local MCP Server (`get_project_state`)
 *   3. Phase B In-App AI Director prompt context
 */
export interface EditorClipSnapshot {
  index: number;
  id: string;
  sourcePath: string;
  sourceStart: number;
  sourceEnd: number;
  outputStart: number;
  outputEnd: number;
  outputDuration: number;
  speed: number;
  muted: boolean;
  isImage: boolean;
  hasTransitionIn: boolean;
  transitionInType?: ClipTransitionIn["type"];
  colorFilter?: ColorFilterPreset;
  hasGrade: boolean;
  hasKenBurns: boolean;
  kenBurnsPreset?: ClipKenBurns["preset"];
  hasCrop: boolean;
  crop?: ClipCrop;
  hasSpeedRamp: boolean;
  flipHorizontal: boolean;
}

export interface EditorOverlaySummary {
  id: string;
  kind: "text" | "image" | "blur" | "pip" | "audio" | "adjustment" | "scene";
  startTime: number;
  endTime: number;
  label: string;
  track?: number;
  muted?: boolean;
  volume?: number;
  hasKeyframes?: boolean;
  isTracked?: boolean;
}

export interface EditorProjectSnapshot {
  schemaVersion: 1;
  filePath: string | null;
  fileName: string | null;
  totalDuration: number;
  playheadTime: number;
  isPlaying: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  canvas: CanvasFormat | null;
  hasScreenStyle: boolean;
  videoAudioMuted: boolean;
  videoAudioVolume: number;
  selection: EditorSelection;
  canvasMode: EditorCanvasMode;
  clips: EditorClipSnapshot[];
  overlays: EditorOverlaySummary[];
  chapters: Array<{ id: string; time: number; title: string }>;
  markers?: Array<{ id: string; time: number; label: string; color: "sky" | "amber" | "emerald" | "rose" }>;
  captionCount: number;
  transcriptSnippet: string;
  snapshotCount: number;
  projectAssets?: Array<{
    id: string;
    path: string;
    name: string;
    kind: "image" | "video" | "audio";
  }>;
}

/**
 * Lightweight patch subset exposed on command payloads for clip mutations.
 */
export interface CommandClipEffectPatch {
  colorFilter?: { preset: ColorFilterPreset; intensity: number } | null;
  grade?: ClipGrade | null;
  kenBurns?: ClipKenBurns | null;
  crop?: ClipCrop | null;
  transitionIn?: ClipTransitionIn | null;
  speed?: number;
  volume?: number;
  muted?: boolean;
  flipHorizontal?: boolean;
}
