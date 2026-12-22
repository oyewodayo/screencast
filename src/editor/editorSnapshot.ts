// src/editor/editorSnapshot.ts
//
// Deterministic, JSON-serializable read model of the current video project.
// Used by the Right Contextual Inspector (Phase A), Local MCP Server & AI Director
// (Phase B), and integration tests.

import { clipOutputDuration } from "../utils/clipTiming";
import { buildCaptionLines } from "../utils/captions";
import { sceneDuration } from "../utils/stage/stageEditing";
import { outputChapters } from "../utils/videoChapters";
import { isImageClipPath, type VideoEditState } from "../utils/videoEditTypes";
import type {
  EditorCanvasMode,
  EditorClipSnapshot,
  EditorOverlaySummary,
  EditorProjectSnapshot,
  EditorSelection,
} from "./editorTypes";

export interface BuildEditorSnapshotInput {
  filePath: string | null;
  fileName: string | null;
  editState: VideoEditState | null;
  playheadTime: number;
  isPlaying: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  selection: EditorSelection;
  canvasMode: EditorCanvasMode;
  maxTranscriptChars?: number;
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

export function buildEditorSnapshot(input: BuildEditorSnapshotInput): EditorProjectSnapshot {
  const {
    filePath,
    fileName,
    editState,
    playheadTime,
    isPlaying,
    canUndo,
    canRedo,
    undoLabel,
    selection,
    canvasMode,
    maxTranscriptChars = 1200,
  } = input;

  if (!editState) {
    return {
      schemaVersion: 1,
      filePath,
      fileName,
      totalDuration: 0,
      playheadTime: round3(Math.max(0, playheadTime)),
      isPlaying,
      canUndo,
      canRedo,
      undoLabel,
      canvas: null,
      hasScreenStyle: false,
      videoAudioMuted: false,
      videoAudioVolume: 1,
      selection,
      canvasMode,
      clips: [],
      overlays: [],
      chapters: [],
      markers: [],
      captionCount: 0,
      transcriptSnippet: "",
      snapshotCount: 0,
      projectAssets: [],
    };
  }

  let cursor = 0;
  const clips: EditorClipSnapshot[] = editState.clips.map((clip, index) => {
    const outDur = clipOutputDuration(clip);
    const outStart = cursor;
    const outEnd = cursor + outDur;
    cursor = outEnd;
    return {
      index,
      id: clip.id,
      sourcePath: clip.sourcePath,
      sourceStart: round3(clip.start),
      sourceEnd: round3(clip.end),
      outputStart: round3(outStart),
      outputEnd: round3(outEnd),
      outputDuration: round3(outDur),
      speed: clip.speed ?? 1,
      muted: !!clip.muted,
      isImage: isImageClipPath(clip.sourcePath),
      hasTransitionIn: !!clip.transitionIn,
      transitionInType: clip.transitionIn?.type,
      colorFilter: clip.colorFilter?.preset,
      hasGrade: !!clip.grade,
      hasKenBurns: !!clip.kenBurns,
      kenBurnsPreset: clip.kenBurns?.preset,
      hasCrop: !!clip.crop,
      crop: clip.crop,
      hasSpeedRamp: !!clip.speedRamp,
      flipHorizontal: !!clip.flipHorizontal,
    };
  });

  const overlays: EditorOverlaySummary[] = [
    ...editState.textOverlays.map((o) => ({
      id: o.id,
      kind: "text" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: o.text.trim().slice(0, 48) || "Text",
      hasKeyframes: !!(o.keyframes && o.keyframes.length > 0),
      isTracked: !!o.track,
    })),
    ...editState.imageOverlays.map((o) => ({
      id: o.id,
      kind: "image" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: o.asset?.kind ? `Element (${o.asset.kind})` : "Image",
      hasKeyframes: !!(o.keyframes && o.keyframes.length > 0),
      isTracked: !!o.track,
    })),
    ...editState.blurOverlays.map((o) => ({
      id: o.id,
      kind: "blur" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: `Blur (${o.shape})`,
      hasKeyframes: !!(o.keyframes && o.keyframes.length > 0),
      isTracked: !!o.track,
    })),
    ...editState.pipOverlays.map((o) => ({
      id: o.id,
      kind: "pip" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: o.sourcePath.split(/[\\/]/).pop() || "Video Layer",
      track: o.track ?? 1,
      muted: o.muted,
      volume: o.volume,
    })),
    ...editState.audioOverlays.map((o) => ({
      id: o.id,
      kind: "audio" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: o.label || o.src.split(/[\\/]/).pop() || "Audio",
      muted: o.muted,
      volume: o.volume,
    })),
    ...(editState.adjustmentLayers ?? []).map((o) => ({
      id: o.id,
      kind: "adjustment" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.endTime),
      label: o.name || "Adjustment",
    })),
    ...(editState.scenes ?? []).map((o) => ({
      id: o.id,
      kind: "scene" as const,
      startTime: round3(o.startTime),
      endTime: round3(o.startTime + sceneDuration(o)),
      label: o.name || "Motion Scene",
    })),
  ].sort((a, b) => a.startTime - b.startTime);

  const captionLines = buildCaptionLines(editState.clips, editState.captions ?? null);
  const fullTranscript = captionLines
    .map((line) => line.words.map((w) => w.text).join(" "))
    .join(" ")
    .trim();
  const transcriptSnippet =
    fullTranscript.length > maxTranscriptChars
      ? `${fullTranscript.slice(0, maxTranscriptChars)}…`
      : fullTranscript;

  const resolvedChapters = outputChapters(editState.clips, editState.chapters ?? []);

  return {
    schemaVersion: 1,
    filePath,
    fileName,
    totalDuration: round3(cursor),
    playheadTime: round3(Math.max(0, playheadTime)),
    isPlaying,
    canUndo,
    canRedo,
    undoLabel,
    canvas: editState.canvas ?? null,
    hasScreenStyle: !!editState.screenStyle,
    videoAudioMuted: !!editState.videoAudioMuted,
    videoAudioVolume: editState.videoAudioVolume ?? 1,
    selection,
    canvasMode,
    clips,
    overlays,
    chapters: resolvedChapters.map((ch) => ({
      id: ch.id,
      time: round3(ch.time),
      title: ch.label,
    })),
    markers: [...(editState.markers ?? [])]
      .sort((a, b) => a.time - b.time)
      .map((m) => ({
        id: m.id,
        time: round3(m.time),
        label: m.label,
        color: m.color,
      })),
    captionCount: captionLines.length,
    transcriptSnippet,
    snapshotCount: (editState.snapshots ?? []).length,
    projectAssets: (editState.projectAssets ?? []).map((a) => ({
      id: a.id,
      path: a.path,
      name: a.name,
      kind: a.kind,
    })),
  };
}
