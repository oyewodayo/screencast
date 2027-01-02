// src/hooks/usePhoneRemoteSync.ts
//
// Extracted domain hook from Dashboard.tsx owning bidirectional Phone Remote state sync,
// Studio Silence voiceover rolling, remote playback/recording command dispatch, and Beam clip toasts.

import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { VideoPlayerHandle } from "../components/VideoPlayer";
import {
  getPhoneCameraState,
  listenForPhoneCamera,
  PHONE_CAMERA_DEVICE,
} from "../services/phoneCamera";
import {
  broadcastToPhones,
  onPhoneClip,
  onPhoneRemote,
  type PhoneRemoteCommand,
} from "../services/phoneTransfer";
import { clipOutputDuration, outputOffsetToSource } from "../utils/clipTiming";
import { getFileCategory } from "../utils/fileCategory";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import type { UseVideoEditStoreResult } from "./useVideoEditStore";

export interface UsePhoneRemoteSyncInput {
  isRecording: boolean;
  isPaused: boolean;
  recordingStartTime: number | null;
  pauseStartedAt: number | null;
  pausedAccumulatedMs: number;
  externalRecordingSession: {
    startedAt?: number | null;
    isPaused?: boolean;
    pauseStartedAt?: number | null;
    pausedAccumulatedMs?: number;
  } | null;
  canSwitchView: boolean;
  viewMode: string;
  recordType: string;
  setRecordType: (mode: string) => void;
  videoDevices: string[];
  setVideoDevices: Dispatch<SetStateAction<string[]>>;
  selectedFile: { name: string; sourcePath: string } | null;
  phoneTimelineName: string | null;
  editingVideoRef: MutableRefObject<boolean>;
  totalOutputDuration: number;
  editStore: UseVideoEditStoreResult;
  videoPlayerRef: MutableRefObject<VideoPlayerHandle | null>;
  switchViewRef: MutableRefObject<(mode: "toggle") => Promise<void> | void>;
  handleSeekActiveFile: (sourcePath: string, time: number, resume?: boolean) => void;
  handleRecordingToggleHotkey: () => void;
  handlePauseRecording: () => Promise<void> | void;
  handleResumeRecording: () => Promise<void> | void;
  setMessage: (msg: string) => void;
}

export function usePhoneRemoteSync(input: UsePhoneRemoteSyncInput) {
  const {
    isRecording,
    isPaused,
    recordingStartTime,
    pauseStartedAt,
    pausedAccumulatedMs,
    externalRecordingSession,
    canSwitchView,
    viewMode,
    recordType,
    setRecordType,
    videoDevices,
    setVideoDevices,
    selectedFile,
    phoneTimelineName,
    editingVideoRef,
    totalOutputDuration,
    editStore,
    videoPlayerRef,
    switchViewRef,
    handleSeekActiveFile,
    handleRecordingToggleHotkey,
    handlePauseRecording,
    handleResumeRecording,
    setMessage,
  } = input;

  const remoteSnapshotRef = useRef<() => Record<string, unknown>>(() => ({}));
  remoteSnapshotRef.current = () => {
    const now = Date.now();
    const recActive = isRecording || !!externalRecordingSession;
    const recStart = isRecording ? recordingStartTime : externalRecordingSession?.startedAt ?? null;
    const recPaused = isRecording ? isPaused : Boolean(externalRecordingSession?.isPaused);
    const recPauseStart = isRecording ? pauseStartedAt : externalRecordingSession?.pauseStartedAt ?? null;
    const recPausedAcc = isRecording ? pausedAccumulatedMs : externalRecordingSession?.pausedAccumulatedMs ?? 0;
    const elapsedMs =
      recActive && recStart
        ? Math.max(0, (recPaused && recPauseStart ? recPauseStart : now) - recStart - recPausedAcc)
        : 0;
    const activeCat = selectedFile ? getFileCategory(selectedFile.name) : null;
    const isPlayableMedia = activeCat === "video" || activeCat === "audio";
    const playback =
      phoneTimelineName || isPlayableMedia ? videoPlayerRef.current?.getPlaybackState() : null;
    const playerTitle =
      phoneTimelineName ?? (isPlayableMedia && selectedFile ? selectedFile.name : null);
    const timeSec = phoneTimelineName ? getPlayheadOutputTime() : playback?.time ?? 0;
    const durSec = phoneTimelineName ? totalOutputDuration : playback?.duration ?? 0;
    return {
      recording: recActive,
      paused: recPaused,
      elapsedMs,
      canSwitchView: isRecording && canSwitchView,
      view: viewMode,
      editing: phoneTimelineName,
      playerTitle,
      playing: !!playback && !playback.paused,
      time: Math.round(timeSec * 10) / 10,
      duration: Math.round(durSec * 10) / 10,
      volume: playback ? Math.round(playback.volume * 100) / 100 : 1,
      muted: playback ? playback.muted : false,
      rate: playback ? playback.playbackRate : 1,
      fullscreen: playback ? playback.isFullscreen : false,
      captions: playback ? playback.captionsOn : false,
      hasCaptions: playback ? playback.hasCaptions : false,
      hasPrev: !phoneTimelineName && Boolean(playback?.hasPrev),
      hasNext: !phoneTimelineName && Boolean(playback?.hasNext),
      canUndo: !!phoneTimelineName && editStore.canUndo,
      canRedo: !!phoneTimelineName && editStore.canRedo,
      mode: recordType,
      cameraSource: videoDevices.includes(PHONE_CAMERA_DEVICE)
        ? "phone"
        : videoDevices.length
          ? "pc"
          : "none",
      phoneCam: getPhoneCameraState().status,
    };
  };

  useEffect(() => {
    let last = "";
    const send = () => {
      const state = remoteSnapshotRef.current();
      const key = JSON.stringify({ ...state, elapsedMs: 0 });
      if (key === last) return;
      last = key;
      void broadcastToPhones("remote_state", state);
    };
    send();
    const timer = window.setInterval(send, 500);
    return () => window.clearInterval(timer);
  }, []);

  const seekPlaybackTime = (t: number) => {
    let acc = 0;
    const clips = editStore.playbackClips;
    for (let i = 0; i < clips.length; i++) {
      const d = clipOutputDuration(clips[i]);
      if (acc + d > t + 1e-3 || i === clips.length - 1) {
        handleSeekActiveFile(
          clips[i].sourcePath,
          outputOffsetToSource(clips[i], Math.min(d, Math.max(0, t - acc)))
        );
        return;
      }
      acc += d;
    }
  };

  const seekOutputTime = (t: number) => {
    let acc = 0;
    for (const clip of editStore.clips) {
      const d = clipOutputDuration(clip);
      if (acc + d > t + 1e-3) {
        handleSeekActiveFile(clip.sourcePath, outputOffsetToSource(clip, t - acc));
        return;
      }
      acc += d;
    }
  };

  const studioSilenceRef = useRef<{ muted: Map<HTMLMediaElement, boolean>; failsafe: number } | null>(null);
  const endStudioSilence = () => {
    const s = studioSilenceRef.current;
    if (!s) return;
    studioSilenceRef.current = null;
    window.clearTimeout(s.failsafe);
    s.muted.forEach((was, el) => {
      el.muted = was;
    });
    const playback = videoPlayerRef.current?.getPlaybackState();
    if (playback && !playback.paused) videoPlayerRef.current?.togglePlay();
    void broadcastToPhones("voiceover", { state: "idle" });
  };

  const startStudioSilence = async (requestedAt: unknown) => {
    if (!editingVideoRef.current) {
      void broadcastToPhones("voiceover", { state: "unavailable" });
      return;
    }
    endStudioSilence();
    const retakeAt =
      typeof requestedAt === "number" && Number.isFinite(requestedAt) ? requestedAt : null;
    if (retakeAt !== null) {
      seekOutputTime(retakeAt);
      await new Promise((r) => window.setTimeout(r, 300));
    }
    const at = retakeAt ?? Math.max(0, Math.min(getPlayheadOutputTime(), totalOutputDuration));
    const muted = new Map<HTMLMediaElement, boolean>();
    document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((el) => {
      muted.set(el, el.muted);
      el.muted = true;
    });
    studioSilenceRef.current = {
      muted,
      failsafe: window.setTimeout(endStudioSilence, 15 * 60_000),
    };
    videoPlayerRef.current?.play();
    void broadcastToPhones("voiceover", { state: "rolling", at, startedAt: Date.now() });
  };

  const pcCamerasRef = useRef<string[]>([]);
  const remoteActionRef = useRef<(command: PhoneRemoteCommand) => void>(() => {});
  remoteActionRef.current = (command) => {
    const editing = editingVideoRef.current;
    switch (command.action) {
      case "record.mode":
        if (!isRecording && ["sva", "sa", "s", "va", "v", "a"].includes(String(command.value)))
          setRecordType(String(command.value));
        break;
      case "camera.source":
        if (isRecording) break;
        if (command.value === "phone") {
          void listenForPhoneCamera();
          const pc = videoDevices.filter((d) => d !== PHONE_CAMERA_DEVICE);
          if (pc.length) pcCamerasRef.current = pc;
          setVideoDevices([PHONE_CAMERA_DEVICE]);
        } else {
          setVideoDevices((prev) => {
            const pc = prev.filter((d) => d !== PHONE_CAMERA_DEVICE);
            return pc.length ? pc : pcCamerasRef.current;
          });
        }
        break;
      case "record.toggle":
        handleRecordingToggleHotkey();
        break;
      case "record.pause": {
        const anyRecording = isRecording || !!externalRecordingSession;
        const anyPaused = isRecording ? isPaused : externalRecordingSession?.isPaused ?? false;
        if (anyRecording) void (anyPaused ? handleResumeRecording() : handlePauseRecording());
        break;
      }
      case "view.toggle":
        void switchViewRef.current("toggle");
        break;
      case "play.toggle":
        if (editing || videoPlayerRef.current?.getPlaybackState())
          videoPlayerRef.current?.togglePlay();
        break;
      case "seek": {
        const delta = Number(command.value) || 0;
        if (!delta) break;
        if (editing) {
          document.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: delta < 0 ? "ArrowLeft" : "ArrowRight",
              bubbles: true,
            })
          );
        } else {
          const pb = videoPlayerRef.current?.getPlaybackState();
          if (pb)
            videoPlayerRef.current?.seek(
              Math.max(0, Math.min(pb.duration || Infinity, pb.time + delta))
            );
        }
        break;
      }
      case "seek.to": {
        const target = Number(command.value);
        if (!Number.isFinite(target) || target < 0) break;
        if (editing) seekPlaybackTime(target);
        else if (videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.seek(target);
        break;
      }
      case "player.mute":
        if (videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.toggleMute();
        break;
      case "player.volume": {
        const level = Number(command.value);
        if (Number.isFinite(level) && videoPlayerRef.current?.getPlaybackState()) {
          videoPlayerRef.current.setVolumeLevel(level);
        }
        break;
      }
      case "player.rate": {
        const rate = Number(command.value);
        if (Number.isFinite(rate) && videoPlayerRef.current?.getPlaybackState()) {
          videoPlayerRef.current.setPlaybackRate(rate);
        }
        break;
      }
      case "player.fullscreen":
        if (videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.toggleFullscreen();
        break;
      case "player.captions":
        if (videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.toggleCaptions();
        break;
      case "player.prev":
        if (!editing && videoPlayerRef.current?.getPlaybackState())
          videoPlayerRef.current.playPrevious();
        break;
      case "player.next":
        if (!editing && videoPlayerRef.current?.getPlaybackState())
          videoPlayerRef.current.playNext();
        break;
      case "undo":
        if (editing && editStore.canUndo) editStore.undo();
        break;
      case "redo":
        if (editing && editStore.canRedo) editStore.redo();
        break;
      case "voiceover.start":
        void startStudioSilence(command.value);
        break;
      case "voiceover.stop":
        endStudioSilence();
        break;
    }
  };

  useEffect(() => {
    const stopRemote = onPhoneRemote((command) => remoteActionRef.current(command));
    const stopClip = onPhoneClip((clip) =>
      setMessage(
        clip.opened
          ? `Opened a link from ${clip.device_name}`
          : `Copied from ${clip.device_name}: “${clip.text.slice(0, 60)}${clip.text.length > 60 ? "…" : ""}”`
      )
    );
    return () => {
      stopRemote();
      stopClip();
    };
  }, [setMessage]);

  return {
    seekPlaybackTime,
    seekOutputTime,
    studioSilenceRef,
  };
}
