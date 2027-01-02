// components/docker/useTimelinePlaybackSync.ts
//
// Keeps main-player playback synchronized with the timeline's edited clip sequence:
//   - Bootstraps playback onto clip 0 (or the saved return position) when a file/reorder loads.
//   - Advances smoothly from clip N to clip N+1 in playback order (via timeupdate + 60fps rAF
//     boundary checks) and pauses cleanly at the end of the final clip.
//   - Restarts from clip 0 if Play is triggered while parked at the very end of the sequence.
import React, { useEffect, useRef } from "react";
import { clipOutputDuration } from "../../utils/clipTiming";
import { getResumeTime } from "../../utils/playbackResume";
import { isNativePhotoModeActive } from "../../editor/nativePlaybackBus";
import { sharedPlayheadClock } from "../../utils/smoothPlayheadClock";
import { isImageClipPath, type Clip } from "../../utils/videoEditTypes";
import {
  bootstrappedClipIdByFile,
  CLIP_END_EPSILON_SEC,
  FRAME_BOUNDARY_SEC,
  leftAtByFile,
  SEEK_TOLERANCE_SEC,
} from "./timelineHelpers";

export interface UseTimelinePlaybackSyncParams {
  filePath: string;
  isProject: boolean;
  editLoading: boolean;
  baseClips: Clip[];
  editClips: Clip[];
  renderClipsCount: number;
  currentTime: number;
  isPlaying: boolean;
  activeClipIndexRef: React.MutableRefObject<number>;
  lastAppliedTimeRef: React.MutableRefObject<number>;
  setActiveClipIndex: (index: number) => void;
  onSeek: (sourcePath: string, time: number, resume?: boolean) => void;
  onTogglePlay: () => void;
  onPausePlayer?: () => void;
  getPlayerTime?: () => number | null;
  getPlayerEnded?: () => boolean;
  onResumeIfStalled?: () => void;
  seekToOutputTime: (outputTime: number) => void;
}

export function useTimelinePlaybackSync({
  filePath,
  isProject,
  editLoading,
  baseClips,
  editClips,
  renderClipsCount,
  currentTime,
  isPlaying,
  activeClipIndexRef,
  lastAppliedTimeRef,
  setActiveClipIndex,
  onSeek,
  onTogglePlay,
  onPausePlayer,
  getPlayerTime,
  getPlayerEnded,
  onResumeIfStalled,
  seekToOutputTime,
}: UseTimelinePlaybackSyncParams) {
  const stopRequestedRef = useRef(false);
  const transportPausedRef = useRef(false);
  const clipEnteredAtMsRef = useRef<number>(0);
  const lastObservedTimeRef = useRef<number | null>(null);
  const lastObservedAdvanceMsRef = useRef<number>(0);
  const stallNudgedClipRef = useRef<number>(-1);

  // Synchronously block any clip-boundary auto-advance the exact tick Pause is triggered
  // (before React's startTransition commits `isPlaying = false`), and synchronously re-arm on
  // Play so `transportPausedRef` can NEVER stay stuck `true` if `isPlaying` didn't cycle.
  useEffect(() => {
    const onPauseNow = () => {
      transportPausedRef.current = true;
    };
    const onPlayNow = () => {
      transportPausedRef.current = false;
      stopRequestedRef.current = false;
      const now = performance.now();
      clipEnteredAtMsRef.current = now;
      lastObservedAdvanceMsRef.current = now;
      lastObservedTimeRef.current = null;
      stallNudgedClipRef.current = -1;
      requestAnimationFrame(() => {
        if (!transportPausedRef.current) boundaryCheckRef.current();
      });
    };
    window.addEventListener("briefcast:transport-pause-now", onPauseNow);
    window.addEventListener("briefcast:transport-play-now", onPlayNow);
    return () => {
      window.removeEventListener("briefcast:transport-pause-now", onPauseNow);
      window.removeEventListener("briefcast:transport-play-now", onPlayNow);
    };
  }, []);

  useEffect(() => {
    if (isPlaying) transportPausedRef.current = false;
  }, [isPlaying]);

  const advanceToClip = (index: number, resume: boolean) => {
    const clip = baseClips[index];
    const now = performance.now();
    clipEnteredAtMsRef.current = now;
    lastObservedAdvanceMsRef.current = now;
    lastObservedTimeRef.current = null;
    stallNudgedClipRef.current = -1;
    setActiveClipIndex(index);
    lastAppliedTimeRef.current = clip.start;
    onSeek(clip.sourcePath, clip.start, resume && !transportPausedRef.current);
  };

  const stopAtEnd = () => {
    if (onPausePlayer) return onPausePlayer();
    if (stopRequestedRef.current) return;
    stopRequestedRef.current = true;
    onTogglePlay();
  };

  // Bootstrap: force playback onto clip 0 (or saved return point) when a new first clip loads.
  useEffect(() => {
    const first = baseClips[0];
    if (!first && isProject && !editLoading) {
      bootstrappedClipIdByFile.delete(filePath);
      setActiveClipIndex(0);
      onPausePlayer?.();
      onSeek(filePath, 0, false);
      return;
    }
    if (!first || first.id === "__pending__") return;
    if (bootstrappedClipIdByFile.get(filePath) === first.id) {
      if (activeClipIndexRef.current < 0 || activeClipIndexRef.current >= baseClips.length) {
        const idx = baseClips.findIndex(
          (c) => c.sourcePath === filePath && currentTime >= c.start - SEEK_TOLERANCE_SEC && currentTime <= c.end + SEEK_TOLERANCE_SEC
        );
        setActiveClipIndex(idx >= 0 ? idx : 0);
      }
      return;
    }
    bootstrappedClipIdByFile.set(filePath, first.id);
    const leftAt = leftAtByFile.get(filePath);
    leftAtByFile.delete(filePath);
    const playerAt = getResumeTime(filePath);
    const unchanged =
      leftAt && (leftAt.playerAt === undefined ? playerAt === undefined : playerAt !== undefined && Math.abs(playerAt - leftAt.playerAt) < 1.5);
    if (leftAt && unchanged && leftAt.outputTime > 0 && renderClipsCount > 0) {
      seekToOutputTime(leftAt.outputTime);
      return;
    }
    setActiveClipIndex(0);
    lastAppliedTimeRef.current = first.start;
    onSeek(first.sourcePath, first.start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseClips[0]?.id]);

  // Live-preview advancement on timeupdate ticks.
  useEffect(() => {
    if (isNativePhotoModeActive()) return;
    if (baseClips.length === 0 || currentTime === lastAppliedTimeRef.current) return;
    // Never advance & resume across a cut boundary once paused (pausing right on a cut flushes
    // the exact pause frame at `active.end`, which must stay paused rather than starting clip N+1).
    if (!isPlaying || transportPausedRef.current) return;
    const activeIdx = activeClipIndexRef.current;
    if (activeIdx < 0 || activeIdx >= baseClips.length) return;
    const active = baseClips[activeIdx];
    if (currentTime >= active.start - SEEK_TOLERANCE_SEC && currentTime < active.end - CLIP_END_EPSILON_SEC) return;

    const nextIndex = activeIdx + 1;
    if (nextIndex < baseClips.length) {
      advanceToClip(nextIndex, true);
    } else if (currentTime >= active.end - CLIP_END_EPSILON_SEC) {
      stopAtEnd();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime, editClips, isPlaying]);

  // Per-frame boundary check while playing so clip cuts happen on the exact frame, plus EOF and
  // rapid-cut stall recovery so a single hiccuping WebView2 proxy swap can never hang playback.
  const boundaryCheckRef = useRef<() => void>(() => {});
  boundaryCheckRef.current = () => {
    if (isNativePhotoModeActive() || transportPausedRef.current) return;
    const index = activeClipIndexRef.current;
    const clip = baseClips[index];
    if (!clip) return;
    const now = performance.now();
    if (clipEnteredAtMsRef.current <= 0) clipEnteredAtMsRef.current = now;
    if (lastObservedAdvanceMsRef.current <= 0) lastObservedAdvanceMsRef.current = now;

    // 1. Proxy file reached EOF (even if its encoded duration was a hair shorter than `clip.end`).
    if (getPlayerEnded?.()) {
      if (index + 1 < baseClips.length) advanceToClip(index + 1, true);
      else stopAtEnd();
      return;
    }

    const t = getPlayerTime?.();
    if (t != null) {
      if (lastObservedTimeRef.current === null || Math.abs(t - lastObservedTimeRef.current) > 1e-4) {
        lastObservedTimeRef.current = t;
        lastObservedAdvanceMsRef.current = now;
      }
      if (t >= clip.start - SEEK_TOLERANCE_SEC && t >= clip.end - FRAME_BOUNDARY_SEC) {
        if (index + 1 < baseClips.length) advanceToClip(index + 1, true);
        else stopAtEnd();
        return;
      }
    }

    // 2. Stall recovery for rapid short-clip proxy switches in WebView2:
    //    - If the clock hasn't moved for 240ms, nudge play() once.
    //    - If an image clip's output duration + grace (or 650ms stationary) passes with no progress,
    //      advance cleanly to the next clip instead of hanging the timeline forever.
    const stationaryMs = now - lastObservedAdvanceMsRef.current;
    const clipElapsedMs = now - clipEnteredAtMsRef.current;
    if (stationaryMs > 240 && stallNudgedClipRef.current !== index) {
      stallNudgedClipRef.current = index;
      onResumeIfStalled?.();
    }
    const isImage = isImageClipPath(clip.sourcePath);
    const maxStallMs = isImage
      ? Math.max(480, clipOutputDuration(clip) * 1000 + 260)
      : 900;
    if (stationaryMs > maxStallMs && clipElapsedMs > maxStallMs) {
      if (index + 1 < baseClips.length) advanceToClip(index + 1, true);
      else stopAtEnd();
    }
  };

  useEffect(() => {
    if (isPlaying) {
      stopRequestedRef.current = false;
      const now = performance.now();
      clipEnteredAtMsRef.current = now;
      lastObservedAdvanceMsRef.current = now;
      lastObservedTimeRef.current = null;
      stallNudgedClipRef.current = -1;
    }
    if (!isPlaying || isNativePhotoModeActive()) return;
    const lastIndex = baseClips.length - 1;
    const last = baseClips[lastIndex];
    const t = getPlayerTime?.() ?? currentTime;
    if (last && activeClipIndexRef.current >= lastIndex && t >= last.end - SEEK_TOLERANCE_SEC) {
      sharedPlayheadClock.snap(0);
      advanceToClip(0, true);
    }
    if (!getPlayerTime) return;
    let raf = 0;
    const tick = () => {
      if (!transportPausedRef.current) {
        boundaryCheckRef.current();
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, getPlayerTime]);
}
