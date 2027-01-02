// src/hooks/useMotionTrackingController.ts
//
// Extracted domain hook from Dashboard.tsx owning hybrid VitTrack/Color-Rust motion & object
// tracking: standalone tracking, overlay pinning, lossless smoothing/scale/rotation re-baking,
// and multi-anchor trajectory repair.

import { useRef, useState, type MutableRefObject } from "react";
import type { EditorController } from "../editor";
import type { UseVideoEditStoreResult } from "./useVideoEditStore";
import type { TrackPickerOptions } from "../components/video/TrackTargetPicker";
import type { VideoPlayerHandle } from "../components/VideoPlayer";
import { keyframeStateAt, type OverlayKeyframe } from "../utils/keyframes";
import {
  bakeTrackToOverlay,
  cancelTracking,
  pickTrackColor,
  sampleTrackAt,
  trackObject,
  trackOverlay,
  type Box as TrackBox,
} from "../utils/motionTracking";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import type { OverlayTrackInfo } from "../utils/videoEditTypes";

export type MotionTrackKind = "text" | "image" | "blur" | "pip" | "adjustment";

export interface MotionTrackSession {
  kind: MotionTrackKind | "standalone";
  id: string;
  initial: TrackBox;
  defaultName?: string;
  tracking: { progress: number; jobId: string } | null;
  error: string | null;
}

export interface MotionTrackRepairState {
  trackId: string;
  progress: number;
  jobId: string;
}

export interface UseMotionTrackingControllerInput {
  editStore: UseVideoEditStoreResult;
  editor: EditorController;
  selectedFile: { sourcePath: string } | null;
  projectFrame: { width: number; height: number } | null | undefined;
  totalOutputDuration: number;
  videoPlayerRef: MutableRefObject<VideoPlayerHandle | null>;
  getExactOutputTime: () => number | null;
  resolveTimelineFrame: (sourcePath: string) => Promise<{ width: number; height: number } | null>;
  setMessage: (msg: string) => void;
}

export function useMotionTrackingController(input: UseMotionTrackingControllerInput) {
  const {
    editStore,
    editor,
    selectedFile,
    projectFrame,
    totalOutputDuration,
    videoPlayerRef,
    getExactOutputTime,
    resolveTimelineFrame,
    setMessage,
  } = input;

  const [trackSession, setTrackSession] = useState<MotionTrackSession | null>(null);
  const [trackRepairing, setTrackRepairing] = useState<MotionTrackRepairState | null>(null);
  const trackAnchorRef = useRef(0);

  const overlayForTracking = (kind: MotionTrackKind, id: string) => {
    if (kind === "adjustment") {
      const l = editStore.adjustmentLayers.find((a) => a.id === id);
      const r = l?.region;
      return l && r
        ? {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            startTime: l.startTime,
            endTime: l.endTime,
            keyframes: r.keyframes,
            track: r.track,
          }
        : undefined;
    }
    if (kind === "pip") {
      const p = editStore.pipOverlays.find((o) => o.id === id);
      return p ? { ...p, track: p.motionTrack } : undefined;
    }
    return kind === "text"
      ? editStore.textOverlays.find((o) => o.id === id)
      : kind === "image"
        ? editStore.imageOverlays.find((o) => o.id === id)
        : editStore.blurOverlays.find((o) => o.id === id);
  };

  const applyOverlayTrackPatch = (
    kind: MotionTrackKind,
    id: string,
    keyframes: OverlayKeyframe[] | undefined,
    track: OverlayTrackInfo | undefined
  ) => {
    if (kind === "text") editStore.updateTextOverlayContent(id, { keyframes, track });
    else if (kind === "image") editStore.updateImageOverlayContent(id, { keyframes, track });
    else if (kind === "blur") editStore.updateBlurOverlayContent(id, { keyframes, track });
    else if (kind === "pip") editStore.updatePipOverlayContent(id, { keyframes, motionTrack: track });
    else if (kind === "adjustment") {
      const region = editStore.adjustmentLayers.find((a) => a.id === id)?.region;
      if (region) editStore.updateAdjustmentLayer(id, { region: { ...region, keyframes, track } });
    }
  };

  const currentTrackTime = () => {
    const exact = getExactOutputTime();
    const outNow = getPlayheadOutputTime();
    return exact !== null && Math.abs(exact - outNow) < 0.5 ? exact : outNow;
  };

  const startMotionTrack = (kind: MotionTrackKind, id: string) => {
    const o = overlayForTracking(kind, id);
    if (!o) return;
    const t = currentTrackTime();
    if (o.endTime - o.startTime < 0.25) {
      setMessage(
        "This overlay is only on screen for a moment - drag its end on the timeline to make it longer, then track"
      );
      return;
    }
    if (t < o.startTime - 1e-3 || t > o.endTime + 1e-3) {
      setMessage("Move the playhead to a moment when the overlay is on screen, then track");
      return;
    }
    if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
      videoPlayerRef.current.togglePlay();
    }
    trackAnchorRef.current = t;
    const state = keyframeStateAt(o.keyframes, t - o.startTime) ?? { x: o.x, y: o.y };
    const initial = {
      x: Math.max(0, Math.min(1 - o.width, state.x)),
      y: Math.max(0, Math.min(1 - o.height, state.y)),
      width: Math.min(1, Math.max(0.06, o.width)),
      height: Math.min(1, Math.max(0.06, o.height)),
    };
    const defaultName = `Track ${editStore.motionTracks.length + 1}`;
    setTrackSession({ kind, id, initial, defaultName, tracking: null, error: null });
  };

  const startStandaloneTrack = () => {
    if (!selectedFile || editStore.clips.length === 0) return;
    const t = currentTrackTime();
    if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
      videoPlayerRef.current.togglePlay();
    }
    trackAnchorRef.current = t;
    const defaultName = `Track ${editStore.motionTracks.length + 1}`;
    setTrackSession({
      kind: "standalone",
      id: "standalone",
      initial: { x: 0.38, y: 0.35, width: 0.24, height: 0.3 },
      defaultName,
      tracking: null,
      error: null,
    });
  };

  const runMotionTrack = async (target: TrackBox, opts: TrackPickerOptions) => {
    const session = trackSession;
    if (!session || !selectedFile) return;
    const jobId = crypto.randomUUID();
    setTrackSession((s) => (s ? { ...s, tracking: { progress: 0, jobId }, error: null } : s));
    const color = pickTrackColor(editStore.motionTracks.length);
    const trackName = opts.name || session.defaultName || `Track ${editStore.motionTracks.length + 1}`;
    try {
      const frame = await resolveTimelineFrame(selectedFile.sourcePath);
      if (session.kind === "standalone") {
        const asset = await trackObject({
          clips: editStore.clips,
          frame,
          target,
          anchorTime: trackAnchorRef.current,
          name: trackName,
          color,
          mode: opts.mode,
          trackRotation: opts.followRotation,
          smoothing: opts.smoothing,
          jobId,
          onProgress: (progress) =>
            setTrackSession((s) =>
              s?.tracking?.jobId === jobId ? { ...s, tracking: { progress, jobId } } : s
            ),
        });
        editStore.addMotionTrack(asset);
        editor.setVisibleMotionTrackId(asset.id);
        setTrackSession(null);
        const lost = Math.round(asset.lostFraction * 100);
        setMessage(
          lost > 20
            ? `Tracked "${asset.name}" (${lost}% occluded) — drag the box on any drifted frame to repair`
            : `Tracked "${asset.name}" — ready to pin overlays`
        );
        return;
      }

      const o = overlayForTracking(session.kind, session.id);
      if (!o) return;
      const result = await trackOverlay({
        clips: editStore.clips,
        frame,
        overlay: o,
        target,
        anchorTime: trackAnchorRef.current,
        followScale: opts.followScale,
        followRotation: opts.followRotation,
        smoothing: opts.smoothing,
        mode: opts.mode,
        name: trackName,
        color,
        positionOnly: session.kind === "blur" || session.kind === "adjustment",
        jobId,
        onProgress: (progress) =>
          setTrackSession((s) =>
            s?.tracking?.jobId === jobId ? { ...s, tracking: { progress, jobId } } : s
          ),
      });
      editStore.addMotionTrack(result.asset);
      applyOverlayTrackPatch(session.kind, session.id, result.keyframes, result.track);
      setTrackSession(null);
      const lost = Math.round(result.track.lostFraction * 100);
      setMessage(
        lost > 20
          ? `Pinned (${lost}% occluded) — open Path & Repair in Inspector to fix any drifted frame`
          : `Pinned with ${result.asset.engine === "hybrid-vittrack" ? "AI VitTrack" : "Color Hybrid"}`
      );
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      setTrackSession((s) =>
        s && s.tracking?.jobId === jobId
          ? { ...s, tracking: null, error: /cancel/i.test(text) ? null : text }
          : s
      );
    }
  };

  const attachOverlayToTrack = (
    kind: MotionTrackKind,
    overlayId: string,
    trackId: string,
    opts?: { followScale?: boolean; followRotation?: boolean; smoothing?: number }
  ) => {
    const asset = editStore.motionTracks.find((t) => t.id === trackId);
    const o = overlayForTracking(kind, overlayId);
    if (!asset || !o) return;
    const positionOnly = kind === "blur" || kind === "adjustment";
    const anchorTime = Math.max(o.startTime, Math.min(o.endTime, currentTrackTime()));
    const followScale = (opts?.followScale ?? !positionOnly) && !positionOnly;
    const followRotation = (opts?.followRotation ?? false) && !positionOnly;
    const smoothing = opts?.smoothing ?? asset.smoothing ?? 0.38;
    const baked = bakeTrackToOverlay(asset.samples, o, {
      anchorTime,
      followScale,
      followRotation,
      smoothing,
      positionOnly,
      frame: projectFrame ?? undefined,
    });
    const trackInfo: OverlayTrackInfo = {
      sourcePath: asset.sourcePath,
      trackId: asset.id,
      target: asset.target,
      anchorTime: anchorTime - o.startTime,
      followScale,
      followRotation,
      smoothing,
      engine: asset.engine,
      mode: asset.mode,
      offsetX: baked.offset.x,
      offsetY: baked.offset.y,
      anchors: asset.anchors,
      lostFraction: baked.lostFraction,
      trackedAt: Date.now(),
    };
    applyOverlayTrackPatch(kind, overlayId, baked.keyframes, trackInfo);
    setMessage(`Pinned to "${asset.name}"`);
  };

  const updateOverlayTrackOptions = (
    kind: MotionTrackKind,
    overlayId: string,
    patch: { followScale?: boolean; followRotation?: boolean; smoothing?: number }
  ) => {
    const o = overlayForTracking(kind, overlayId);
    const existing = o?.track;
    if (!o || !existing) return;
    const asset = existing.trackId
      ? editStore.motionTracks.find((t) => t.id === existing.trackId)
      : undefined;
    const samples = asset?.samples ?? existing.samples;
    if (!samples || samples.length === 0) return;
    const positionOnly = kind === "blur" || kind === "adjustment";
    const followScale = (patch.followScale ?? existing.followScale) && !positionOnly;
    const followRotation = (patch.followRotation ?? existing.followRotation ?? false) && !positionOnly;
    const smoothing = patch.smoothing ?? existing.smoothing ?? asset?.smoothing ?? 0.38;
    const anchorOutTime = o.startTime + existing.anchorTime;
    const offset =
      existing.offsetX !== undefined && existing.offsetY !== undefined
        ? { x: existing.offsetX, y: existing.offsetY }
        : undefined;
    const baked = bakeTrackToOverlay(samples, o, {
      anchorTime: anchorOutTime,
      followScale,
      followRotation,
      smoothing,
      positionOnly,
      offset,
      frame: projectFrame ?? undefined,
    });
    applyOverlayTrackPatch(kind, overlayId, baked.keyframes, {
      ...existing,
      followScale,
      followRotation,
      smoothing,
      offsetX: baked.offset.x,
      offsetY: baked.offset.y,
      lostFraction: baked.lostFraction,
    });
  };

  const clearOverlayTrack = (kind: MotionTrackKind, overlayId: string) => {
    applyOverlayTrackPatch(kind, overlayId, undefined, undefined);
    setMessage("Detached from motion track");
  };

  const pinNewOverlayToTrack = (trackId: string, kind: "text" | "blur") => {
    const asset = editStore.motionTracks.find((t) => t.id === trackId);
    if (!asset) return;
    const sample = sampleTrackAt(asset.samples, asset.anchorTime) ?? asset.samples[0];
    if (!sample) return;
    const startTime = Math.max(0, asset.outStart);
    const endTime = Math.min(totalOutputDuration, Math.max(startTime + 0.5, asset.outEnd));
    if (kind === "blur") {
      const w = Math.max(0.06, Math.min(0.8, sample.w * 1.15));
      const h = Math.max(0.06, Math.min(0.8, sample.h * 1.15));
      const x = Math.max(0, Math.min(1 - w, sample.cx - w / 2));
      const y = Math.max(0, Math.min(1 - h, sample.cy - h / 2));
      const id = editStore.addBlurOverlay(x, y, w, h, 0.7, startTime, endTime);
      const baked = bakeTrackToOverlay(
        asset.samples,
        { x, y, width: w, height: h, startTime, endTime },
        {
          anchorTime: asset.anchorTime,
          followScale: false,
          followRotation: false,
          smoothing: asset.smoothing,
          positionOnly: true,
          offset: { x: 0, y: 0 },
          frame: projectFrame ?? undefined,
        }
      );
      editStore.updateBlurOverlayContent(id, {
        keyframes: baked.keyframes,
        track: {
          sourcePath: asset.sourcePath,
          trackId: asset.id,
          target: asset.target,
          anchorTime: asset.anchorTime - startTime,
          followScale: false,
          followRotation: false,
          smoothing: asset.smoothing,
          engine: asset.engine,
          mode: asset.mode,
          offsetX: 0,
          offsetY: 0,
          anchors: asset.anchors,
          lostFraction: baked.lostFraction,
          trackedAt: Date.now(),
        },
      });
      editor.setSelectedBlurOverlayId(id);
      setMessage(`Pinned new blur region to "${asset.name}"`);
    } else {
      const w = 0.28;
      const h = 0.08;
      const x = Math.max(0, Math.min(1 - w, sample.cx - w / 2));
      const y = Math.max(0.02, Math.min(1 - h, sample.cy - sample.h / 2 - h - 0.02));
      const id = editStore.addTextOverlay(x, y, w, 0.042, startTime, endTime);
      const offset = { x: x + w / 2 - sample.cx, y: y + h / 2 - sample.cy };
      const baked = bakeTrackToOverlay(
        asset.samples,
        { x, y, width: w, height: h, startTime, endTime },
        {
          anchorTime: asset.anchorTime,
          followScale: true,
          followRotation: false,
          smoothing: asset.smoothing,
          offset,
          frame: projectFrame ?? undefined,
        }
      );
      editStore.updateTextOverlayContent(id, {
        text: asset.name,
        keyframes: baked.keyframes,
        track: {
          sourcePath: asset.sourcePath,
          trackId: asset.id,
          target: asset.target,
          anchorTime: asset.anchorTime - startTime,
          followScale: true,
          followRotation: false,
          smoothing: asset.smoothing,
          engine: asset.engine,
          mode: asset.mode,
          offsetX: offset.x,
          offsetY: offset.y,
          anchors: asset.anchors,
          lostFraction: baked.lostFraction,
          trackedAt: Date.now(),
        },
      });
      editor.setSelectedOverlayId(id);
      setMessage(`Pinned new title to "${asset.name}"`);
    }
  };

  const repairTrackAt = async (trackId: string, time: number, box: TrackBox) => {
    const existing = editStore.motionTracks.find((t) => t.id === trackId);
    if (!existing || !selectedFile) return;
    const jobId = crypto.randomUUID();
    setTrackRepairing({ trackId, progress: 0, jobId });
    try {
      const frame = await resolveTimelineFrame(selectedFile.sourcePath);
      const prevAnchors = existing.anchors?.length
        ? existing.anchors
        : [{ time: existing.anchorTime, box: existing.target }];
      const nextAnchors = [
        ...prevAnchors.filter((a) => Math.abs(a.time - time) > 0.08),
        { time, box },
      ].sort((a, b) => a.time - b.time);

      const updated = await trackObject({
        clips: editStore.clips,
        frame,
        target: existing.target,
        anchorTime: existing.anchorTime,
        rangeStart: existing.outStart,
        rangeEnd: existing.outEnd,
        name: existing.name,
        color: existing.color,
        mode: existing.mode,
        trackRotation: existing.trackRotation,
        smoothing: existing.smoothing,
        anchors: nextAnchors,
        jobId,
        onProgress: (progress) =>
          setTrackRepairing((s) => (s?.jobId === jobId ? { ...s, progress } : s)),
      });

      editStore.updateMotionTrack(trackId, {
        samples: updated.samples,
        anchors: nextAnchors,
        lostFraction: updated.lostFraction,
        engine: updated.engine,
      });

      const rebake = (
        kind: MotionTrackKind,
        id: string,
        o: {
          x: number;
          y: number;
          width: number;
          height: number;
          startTime: number;
          endTime: number;
          keyframes?: OverlayKeyframe[];
          track?: OverlayTrackInfo;
        }
      ) => {
        const tr = o.track;
        if (!tr || tr.trackId !== trackId) return;
        const positionOnly = kind === "blur" || kind === "adjustment";
        const offset =
          tr.offsetX !== undefined && tr.offsetY !== undefined
            ? { x: tr.offsetX, y: tr.offsetY }
            : undefined;
        const baked = bakeTrackToOverlay(updated.samples, o, {
          anchorTime: o.startTime + tr.anchorTime,
          followScale: tr.followScale && !positionOnly,
          followRotation: !!tr.followRotation && !positionOnly,
          smoothing: tr.smoothing ?? existing.smoothing,
          positionOnly,
          offset,
          frame,
        });
        applyOverlayTrackPatch(kind, id, baked.keyframes, {
          ...tr,
          anchors: nextAnchors,
          lostFraction: baked.lostFraction,
          trackedAt: Date.now(),
        });
      };
      for (const o of editStore.textOverlays) rebake("text", o.id, o);
      for (const o of editStore.imageOverlays) rebake("image", o.id, o);
      for (const o of editStore.blurOverlays) rebake("blur", o.id, o);
      for (const o of editStore.pipOverlays) rebake("pip", o.id, { ...o, track: o.motionTrack });
      for (const a of editStore.adjustmentLayers) {
        if (a.region) rebake("adjustment", a.id, { ...a.region, startTime: a.startTime, endTime: a.endTime });
      }
      setMessage(`Repaired "${existing.name}" (${nextAnchors.length} anchors)`);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(text)) setMessage(`Track repair failed: ${text}`);
    } finally {
      setTrackRepairing(null);
    }
  };

  const cancelMotionTrack = () => {
    if (trackSession?.tracking) void cancelTracking(trackSession.tracking.jobId);
    setTrackSession(null);
  };

  editor.motionTrackingBridgeRef.current = {
    startOverlayTrack: startMotionTrack,
    startStandaloneTrack,
    attachOverlayToTrack,
    updateOverlayTrackOptions,
    clearOverlayTrack,
    pinNewOverlayToTrack,
  };

  return {
    trackSession,
    trackRepairing,
    startMotionTrack,
    startStandaloneTrack,
    runMotionTrack,
    attachOverlayToTrack,
    updateOverlayTrackOptions,
    clearOverlayTrack,
    pinNewOverlayToTrack,
    repairTrackAt,
    cancelMotionTrack,
  };
}
