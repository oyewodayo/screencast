// src/editor/studio/buildVirtualTimelineTracks.ts
//
// Pure adapter mapping Briefcast's live `VideoEditState` slices (V1 clips, PiP/B-roll,
// text, images, blurs, adjustment layers, scenes, audio tracks, and markers) into the
// symmetric `VirtualTimelineTrack[]` geometry consumed by `VirtualTimelineCanvas`.

import { clipOutputDuration } from "../../utils/clipTiming";
import { sceneDuration } from "../../utils/stage/stageEditing";
import type { StageScene } from "../../utils/stage/stageTypes";
import {
  isImageClipPath,
  type AdjustmentLayer,
  type AudioOverlay,
  type BlurOverlay,
  type Clip,
  type ImageOverlay,
  type PipOverlay,
  type TextOverlay,
  type TimelineMarker,
} from "../../utils/videoEditTypes";
import type { VirtualTimelineMarker } from "./VirtualTimelineCanvas";
import type { VirtualTimelineItem, VirtualTimelineTrack } from "./virtualTimelineMath";

export interface BuildVirtualTimelineInput {
  clips: readonly Clip[];
  pipOverlays: readonly PipOverlay[];
  textOverlays: readonly TextOverlay[];
  imageOverlays: readonly ImageOverlay[];
  blurOverlays: readonly BlurOverlay[];
  adjustmentLayers: readonly AdjustmentLayer[];
  scenes: readonly StageScene[];
  audioOverlays: readonly AudioOverlay[];
  markers: readonly TimelineMarker[];
  videoAudioMuted?: boolean;
  selectedClipIds?: readonly string[];
  selectedOverlayId?: string | null;
  selectedImageOverlayId?: string | null;
  selectedBlurOverlayId?: string | null;
  selectedPipOverlayId?: string | null;
  selectedAdjustmentId?: string | null;
  selectedSceneId?: string | null;
  selectedAudioOverlayId?: string | null;
}

export interface BuildVirtualTimelineOutput {
  tracks: VirtualTimelineTrack[];
  markers: VirtualTimelineMarker[];
  totalDurationSec: number;
  totalItemCount: number;
}

const MARKER_HEX: Record<string, string> = {
  amber: "#fbbf24",
  sky: "#38bdf8",
  emerald: "#34d399",
  rose: "#fb7185",
  violet: "#a78bfa",
};

function shortFileName(path: string, fallback: string): string {
  const leaf = path.split(/[\\/]/).pop()?.trim();
  return leaf && leaf.length > 0 ? leaf : fallback;
}

export function buildVirtualTimelineTracks(
  input: BuildVirtualTimelineInput
): BuildVirtualTimelineOutput {
  const tracks: VirtualTimelineTrack[] = [];
  const selectedClipSet = new Set(input.selectedClipIds ?? []);
  let totalEnd = 0;
  let totalItemCount = 0;

  const pushTrack = (track: VirtualTimelineTrack) => {
    if (track.items.length === 0 && track.id !== "v1") return;
    for (const item of track.items) {
      if (item.endSec > totalEnd) totalEnd = item.endSec;
    }
    totalItemCount += track.items.length;
    tracks.push(track);
  };

  // Top-down visual stack matching the timeline canvas: Text -> Graphics -> Blurs -> Adjustment -> Scenes -> PiP V2+ -> V1 -> Audio A2+
  if (input.textOverlays.length > 0) {
    pushTrack({
      id: "text",
      name: "Text",
      kind: "video",
      heightPx: 26,
      items: input.textOverlays.map((o) => ({
        id: o.id,
        trackId: "text",
        label: (o.text || "Text").replace(/\s+/g, " ").trim().slice(0, 40),
        startSec: Math.max(0, o.startTime),
        endSec: Math.max(o.startTime + 0.05, o.endTime),
        color: "#6366f1",
        selected: input.selectedOverlayId === o.id,
      })),
    });
  }

  if (input.imageOverlays.length > 0) {
    pushTrack({
      id: "image",
      name: "Graphics",
      kind: "video",
      heightPx: 26,
      items: input.imageOverlays.map((o) => ({
        id: o.id,
        trackId: "image",
        label: o.brandWatermark ? "Brand Logo" : shortFileName(o.src, "Image"),
        startSec: Math.max(0, o.startTime),
        endSec: Math.max(o.startTime + 0.05, o.endTime),
        color: "#0ea5e9",
        selected: input.selectedImageOverlayId === o.id,
        sourcePath: o.src || undefined,
        mediaKind: o.src ? "image" : "overlay",
      })),
    });
  }

  if (input.blurOverlays.length > 0) {
    pushTrack({
      id: "blur",
      name: "Blur",
      kind: "video",
      heightPx: 24,
      items: input.blurOverlays.map((o) => ({
        id: o.id,
        trackId: "blur",
        label: o.shape === "ellipse" ? "Blur (Ellipse)" : "Blur Region",
        startSec: Math.max(0, o.startTime),
        endSec: Math.max(o.startTime + 0.05, o.endTime),
        color: "#f59e0b",
        selected: input.selectedBlurOverlayId === o.id,
      })),
    });
  }

  if (input.adjustmentLayers.length > 0) {
    pushTrack({
      id: "adj",
      name: "Adjust",
      kind: "video",
      heightPx: 24,
      items: input.adjustmentLayers.map((l) => ({
        id: l.id,
        trackId: "adj",
        label: l.name || "Adjustment Layer",
        startSec: Math.max(0, l.startTime),
        endSec: Math.max(l.startTime + 0.05, l.endTime),
        color: "#a855f7",
        selected: input.selectedAdjustmentId === l.id,
      })),
    });
  }

  // Standalone (non-inline) Stage Scenes
  const inlineSceneIds = new Set(input.clips.map((c) => c.sceneId).filter(Boolean));
  const standaloneScenes = input.scenes.filter((s) => !inlineSceneIds.has(s.id));
  if (standaloneScenes.length > 0) {
    pushTrack({
      id: "scene",
      name: "Scenes",
      kind: "video",
      heightPx: 28,
      items: standaloneScenes.map((s) => {
        const dur = Math.max(0.25, sceneDuration(s));
        return {
          id: s.id,
          trackId: "scene",
          label: s.name || "Motion Scene",
          startSec: Math.max(0, s.startTime),
          endSec: Math.max(0, s.startTime) + dur,
          color: "#ec4899",
          selected: input.selectedSceneId === s.id,
        };
      }),
    });
  }

  // PiP / B-Roll tracks (V2..Vn)
  const pipByTrack = new Map<number, PipOverlay[]>();
  for (const p of input.pipOverlays) {
    const lane = Math.max(1, p.track ?? 1);
    const list = pipByTrack.get(lane) ?? [];
    list.push(p);
    pipByTrack.set(lane, list);
  }
  for (const [lane, list] of Array.from(pipByTrack.entries()).sort((a, b) => b[0] - a[0])) {
    const tid = `pip:${lane}`;
    pushTrack({
      id: tid,
      name: `V${lane + 1}`,
      kind: "video",
      heightPx: 30,
      items: list.map((p) => ({
        id: p.id,
        trackId: tid,
        label: shortFileName(p.sourcePath, `B-Roll V${lane + 1}`),
        startSec: Math.max(0, p.startTime),
        endSec: Math.max(p.startTime + 0.05, p.endTime),
        color: "#0284c7",
        selected: input.selectedPipOverlayId === p.id,
        muted: p.muted,
        sourcePath: p.sourcePath || undefined,
        mediaKind: p.sourcePath
          ? isImageClipPath(p.sourcePath)
            ? "image"
            : "video"
          : "overlay",
        sourceStartSec: p.trimStart ?? 0,
        sourceEndSec: (p.trimStart ?? 0) + Math.max(0.05, p.endTime - p.startTime),
      })),
    });
  }

  // Primary V1 Clip Sequence
  const v1Items: VirtualTimelineItem[] = [];
  let cursor = 0;
  const sceneNameById = new Map(input.scenes.map((s) => [s.id, s.name || "Motion Scene"]));
  for (let i = 0; i < input.clips.length; i++) {
    const c = input.clips[i];
    const dur = Math.max(0.04, clipOutputDuration(c));
    const isSceneClip = !!c.sceneId;
    const label = isSceneClip
      ? `Scene: ${sceneNameById.get(c.sceneId!) ?? "Motion"}`
      : shortFileName(c.sourcePath, `Clip ${i + 1}`);
    v1Items.push({
      id: c.id,
      trackId: "v1",
      label,
      startSec: cursor,
      endSec: cursor + dur,
      color: isSceneClip ? "#be185d" : c.groupId ? "#4338ca" : "#2563eb",
      selected: selectedClipSet.has(c.id),
      hasTransitionIn: !!c.transitionIn,
      muted: !!c.muted || !!input.videoAudioMuted,
      sourcePath: isSceneClip ? undefined : c.sourcePath || undefined,
      mediaKind: isSceneClip
        ? "scene"
        : isImageClipPath(c.sourcePath)
        ? "image"
        : "video",
      sourceStartSec: c.start,
      sourceEndSec: c.end,
    });
    cursor += dur;
  }
  pushTrack({
    id: "v1",
    name: "V1",
    kind: "video",
    heightPx: 44,
    muted: input.videoAudioMuted,
    items: v1Items,
  });

  // Audio Overlay Tracks (packed non-overlapping into A2..An)
  if (input.audioOverlays.length > 0) {
    const audioLanes: AudioOverlay[][] = [];
    const sorted = [...input.audioOverlays].sort((a, b) => a.startTime - b.startTime);
    for (const a of sorted) {
      let placed = false;
      for (const lane of audioLanes) {
        const last = lane[lane.length - 1];
        if (!last || last.endTime <= a.startTime + 0.01) {
          lane.push(a);
          placed = true;
          break;
        }
      }
      if (!placed) audioLanes.push([a]);
    }
    audioLanes.forEach((lane, idx) => {
      const tid = `audio:${idx + 2}`;
      pushTrack({
        id: tid,
        name: `A${idx + 2}`,
        kind: "audio",
        heightPx: 28,
        items: lane.map((a) => ({
          id: a.id,
          trackId: tid,
          label: a.label || shortFileName(a.src, "Audio"),
          startSec: Math.max(0, a.startTime),
          endSec: Math.max(a.startTime + 0.05, a.endTime),
          color: "#059669",
          selected: input.selectedAudioOverlayId === a.id,
          muted: !!a.muted,
          sourcePath: a.src || undefined,
          mediaKind: "audio",
          sourceStartSec: a.trimStart ?? 0,
          sourceEndSec: (a.trimStart ?? 0) + Math.max(0.05, a.endTime - a.startTime),
          sourceDurationSec: a.sourceDuration,
        })),
      });
    });
  }

  const markers: VirtualTimelineMarker[] = input.markers.map((m) => ({
    id: m.id,
    timeSec: m.time,
    label: m.label,
    color: MARKER_HEX[m.color] ?? m.color ?? "#fbbf24",
  }));

  return {
    tracks,
    markers,
    totalDurationSec: Math.max(cursor, totalEnd),
    totalItemCount,
  };
}
