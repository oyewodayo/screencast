// hooks/useRecordingController.ts
//
// Owns the desktop recording lifecycle extracted out of Dashboard.tsx: start (with countdown,
// window activation, camera clash check, phone camera capture, and overlay launch), live view
// switching, mic mute, live chapter markers, discard/retake, pause/resume, and stop (including
// parallel main + phone finalization and overlay event listeners).

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { loadSettings } from "../utils/appSettings";
import { cameraEffectSpec } from "../utils/cameraEffect";
import { getShortcutDisplay } from "../services/globalShortcuts";
import { PHONE_CAMERA_DEVICE, startPhoneCapture, type PhoneCaptureHandle } from "../services/phoneCamera";
import { getPresentationState, visibleCameras } from "../services/presentation";
import { cancelCountdown, isCountdownRunning, runRecordingCountdown } from "../utils/recordingCountdown";
import { clearActiveRecordingSession, getActiveRecordingSession, setActiveRecordingSession, updateActiveRecordingSession } from "../utils/activeRecordingCoordinator";
import { trackEvent } from "../utils/telemetry";

export interface ActiveRecordingMeta {
  recordType: string;
  videoDevices: string[];
  separateWebcamCapture: boolean;
  canSwitchView: boolean;
  systemAudioLabel: string | null;
}

export interface UseRecordingControllerParams {
  // Current reactive state read by handlers
  isRecording: boolean;
  recordingStartTime: number | null;
  isPaused: boolean;
  pauseStartedAt: number | null;
  pausedAccumulatedMs: number;
  viewMode: "screen" | "camera";
  canSwitchView: boolean;
  activeAudioLabel: string | null;
  isMicMuted: boolean;
  isMonitoring: boolean;
  recordType: string;
  videoDevices: string[];
  separateWebcamCapture: boolean;
  // Shared refs also read by other Dashboard listeners/hooks
  phoneCaptureRef: React.MutableRefObject<PhoneCaptureHandle | null>;
  activeRecMetaRef: React.MutableRefObject<ActiveRecordingMeta | null>;
  // State setters & collaborator callbacks
  setIsRecording: (v: boolean) => void;
  setRecordingStartTime: (v: number | null) => void;
  setIsPaused: (v: boolean) => void;
  setPauseStartedAt: (v: number | null) => void;
  setPausedAccumulatedMs: (v: number) => void;
  setCanSwitchView: (v: boolean) => void;
  setViewMode: (v: "screen" | "camera") => void;
  setActiveAudioLabel: (v: string | null) => void;
  setIsMicMuted: (v: boolean) => void;
  setMarkerCount: (v: number) => void;
  setIsMonitoring: (v: boolean) => void;
  setError: (v: string) => void;
  setMessage: (v: string) => void;
  handleTakeScreenshot: (formData: any) => Promise<void>;
  activateTargetWindowIfNeeded: (formData: any) => Promise<void>;
}

export function useRecordingController(p: UseRecordingControllerParams) {
  const lastStartedFormDataRef = useRef<any>(null);
  const isStoppingRef = useRef(false);
  const isPausingRef = useRef(false);

  const viewSwitchRef = useRef({
    startTime: p.recordingStartTime,
    isPaused: p.isPaused,
    pauseStartedAt: p.pauseStartedAt,
    pausedAccumulatedMs: p.pausedAccumulatedMs,
    viewMode: p.viewMode,
    canSwitchView: p.canSwitchView,
  });
  useEffect(() => {
    viewSwitchRef.current = {
      startTime: p.recordingStartTime,
      isPaused: p.isPaused,
      pauseStartedAt: p.pauseStartedAt,
      pausedAccumulatedMs: p.pausedAccumulatedMs,
      viewMode: p.viewMode,
      canSwitchView: p.canSwitchView,
    };
  });

  const switchView = async (requested: "screen" | "camera" | "toggle") => {
    const st = viewSwitchRef.current;
    if (!st.canSwitchView || !st.startTime) return;
    const mode = requested === "toggle" ? (st.viewMode === "screen" ? "camera" : "screen") : requested;
    if (mode === st.viewMode) return;
    st.viewMode = mode;
    p.setViewMode(mode);
    const now = st.isPaused && st.pauseStartedAt ? st.pauseStartedAt : Date.now();
    const elapsedSecs = Math.max(0, (now - st.startTime - st.pausedAccumulatedMs) / 1000);
    try {
      await invoke("record_view_switch", { elapsedSecs, mode });
    } catch (error) {
      console.error("Error recording view switch:", error);
    }
    void emit("view-mode-changed", { mode });
  };
  const switchViewRef = useRef(switchView);
  switchViewRef.current = switchView;

  useEffect(() => {
    const unlisten = listen<{ mode: "screen" | "camera" }>("view-switch-requested", (event) => {
      void switchViewRef.current(event.payload.mode);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const stopRecordingOnce = async (stoppedFrom: "main" | "overlay" = "main") => {
    p.setError("");
    const phoneCapture = p.phoneCaptureRef.current;
    p.phoneCaptureRef.current = null;
    const snap = p.activeRecMetaRef.current;
    const snapType = snap?.recordType ?? p.recordType;
    const snapVideos = snap?.videoDevices ?? p.videoDevices;
    const isPhoneOnly =
      (snapType === "v" || snapType === "va") &&
      snapVideos.length === 1 &&
      snapVideos[0] === PHONE_CAMERA_DEVICE;
    if (phoneCapture) {
      try {
        await phoneCapture.stopRecording();
        if (isPhoneOnly) {
          await phoneCapture.finalize();
        }
      } catch (e) {
        console.error("Error flushing phone camera recording:", e);
      }
    }

    const durationSeconds = p.recordingStartTime ? Math.round((Date.now() - p.recordingStartTime) / 1000) : 0;
    p.setIsRecording(false);
    p.setRecordingStartTime(null);
    p.setIsPaused(false);
    p.setPauseStartedAt(null);
    p.setPausedAccumulatedMs(0);
    p.setCanSwitchView(false);
    p.setActiveAudioLabel(null);
    p.setIsMicMuted(false);
    p.setMarkerCount(0);
    p.activeRecMetaRef.current = null;
    const audio = new Audio("/sounds/option-3.mp3");
    audio.play().catch((err) => console.error("Error playing audio:", err));

    const overlayWindow = await WebviewWindow.getByLabel("recording-overlay");
    if (overlayWindow) {
      await invoke("set_recording_overlay_capture_excluded", { excluded: false }).catch(() => {});
      await overlayWindow.hide();
    }

    try {
      const phoneFinalize = phoneCapture && !isPhoneOnly ? phoneCapture.finalize() : Promise.resolve();
      await Promise.all([invoke<string>("stop_recording"), phoneFinalize]);
      trackEvent("recording_finished", { durationSeconds, stoppedFrom });
    } catch (error) {
      if (!String(error).includes("No recording in progress")) {
        console.error("Error stopping recording:", error);
        p.setError(`Failed to stop recording: ${error}`);
      }
    }

    if (p.isMonitoring) {
      try {
        await invoke("stop_monitoring_windows");
        p.setIsMonitoring(false);
      } catch (error) {
        console.error("Error stopping monitoring:", error);
      }
    }
  };

  const stopRecordingWithOrigin = async (stoppedFrom: "main" | "overlay") => {
    const active = getActiveRecordingSession();
    if (active && active.owner !== "main") {
      await active.stop();
      return;
    }
    if (isStoppingRef.current) return;
    isStoppingRef.current = true;
    try {
      await stopRecordingOnce(stoppedFrom);
    } finally {
      clearActiveRecordingSession("main");
      isStoppingRef.current = false;
    }
  };

  const handleStopRecording = async () => {
    await stopRecordingWithOrigin("main");
  };
  const stopRecordingRef = useRef(stopRecordingWithOrigin);
  stopRecordingRef.current = stopRecordingWithOrigin;

  useEffect(() => {
    const unlisten = listen("recording-stop-requested", () => {
      void emit("recording-stop-ack");
      void stopRecordingRef.current("overlay");
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const handlePauseRecording = async () => {
    const active = getActiveRecordingSession();
    if (active && active.owner !== "main") {
      await active.pause?.();
      return;
    }
    if (isPausingRef.current) return;
    isPausingRef.current = true;
    try {
      await invoke("pause_recording");
      p.phoneCaptureRef.current?.pause();
      const now = Date.now();
      p.setIsPaused(true);
      p.setPauseStartedAt(now);
      p.setMessage("Recording paused");
      updateActiveRecordingSession("main", { isPaused: true, pauseStartedAt: now, pausedAccumulatedMs: p.pausedAccumulatedMs });

      const snap = p.activeRecMetaRef.current;
      const overlayWindow = await WebviewWindow.getByLabel("recording-overlay");
      overlayWindow?.emit("recording-state-update", {
        isRecording: true,
        recordType: snap?.recordType ?? p.recordType,
        startTime: p.recordingStartTime,
        isPaused: true,
        pauseStartedAt: now,
        pausedAccumulatedMs: p.pausedAccumulatedMs,
        canSwitchView:
          snap?.canSwitchView ??
          (p.recordType === "sva" && (p.separateWebcamCapture || p.videoDevices.includes(PHONE_CAMERA_DEVICE))),
        systemAudioLabel: snap?.systemAudioLabel ?? p.activeAudioLabel,
      });
    } catch (error) {
      if (!String(error).includes("already paused")) {
        console.error("Error pausing recording:", error);
        p.setError(`Failed to pause recording: ${error}`);
      }
    } finally {
      isPausingRef.current = false;
    }
  };

  const handleResumeRecording = async () => {
    const active = getActiveRecordingSession();
    if (active && active.owner !== "main") {
      await active.resume?.();
      return;
    }
    if (isPausingRef.current) return;
    isPausingRef.current = true;
    try {
      await invoke("resume_recording");
      p.phoneCaptureRef.current?.resume();
      const addedMs = p.pauseStartedAt ? Date.now() - p.pauseStartedAt : 0;
      const newAccumulatedMs = p.pausedAccumulatedMs + addedMs;
      p.setIsPaused(false);
      p.setPauseStartedAt(null);
      p.setPausedAccumulatedMs(newAccumulatedMs);
      p.setMessage("Recording resumed");
      updateActiveRecordingSession("main", { isPaused: false, pauseStartedAt: null, pausedAccumulatedMs: newAccumulatedMs });

      const snap = p.activeRecMetaRef.current;
      const overlayWindow = await WebviewWindow.getByLabel("recording-overlay");
      overlayWindow?.emit("recording-state-update", {
        isRecording: true,
        recordType: snap?.recordType ?? p.recordType,
        startTime: p.recordingStartTime,
        isPaused: false,
        pauseStartedAt: null,
        pausedAccumulatedMs: newAccumulatedMs,
        canSwitchView:
          snap?.canSwitchView ??
          (p.recordType === "sva" && (p.separateWebcamCapture || p.videoDevices.includes(PHONE_CAMERA_DEVICE))),
        systemAudioLabel: snap?.systemAudioLabel ?? p.activeAudioLabel,
      });
    } catch (error) {
      if (!String(error).includes("not paused")) {
        console.error("Error resuming recording:", error);
        p.setError(`Failed to resume recording: ${error}`);
      }
    } finally {
      isPausingRef.current = false;
    }
  };

  const handleStartRecording = async (formData: any) => {
    if (isCountdownRunning()) {
      cancelCountdown();
      return;
    }
    if (formData.record_type !== "c") {
      const existing = getActiveRecordingSession();
      if (existing && existing.owner !== "main") {
        await existing.stop();
        return;
      }
    }
    const recordingPrefs = loadSettings();
    const defaultSystemAudioMode =
      typeof formData.screen_size === "string" &&
      formData.screen_size.startsWith("window:") &&
      recordingPrefs.systemAudioScope === "window"
        ? "window"
        : "all";
    formData = {
      ...formData,
      system_audio_mode: formData.system_audio_mode ?? defaultSystemAudioMode,
      system_audio_pid: formData.system_audio_pid ?? null,
      enhance_audio: recordingPrefs.autoEnhanceAudio,
      keep_separate_audio_tracks: recordingPrefs.keepSeparateAudioTracks,
      overlay_border: recordingPrefs.cameraBorder,
      overlay_border_color: recordingPrefs.cameraBorderColor,
      capture_cursor: recordingPrefs.captureCursor,
      window_title_bar: recordingPrefs.windowTitleBar,
      track_pointer: recordingPrefs.editablePointer,
      track_keys: recordingPrefs.recordShortcuts,
      mute_notifications: recordingPrefs.muteNotificationsWhileRecording,
      camera_effect: formData.record_type === "sva" && !formData.separate_webcam_capture ? cameraEffectSpec(recordingPrefs.cameraBackground) : null,
    };
    if (formData.record_type === "c") {
      await p.handleTakeScreenshot(formData);
      return;
    }
    const presentation = getPresentationState();
    if (presentation.active && ["sva", "va", "v"].includes(formData.record_type)) {
      const onDisplay = visibleCameras(presentation);
      const clash = (formData.video_devices ?? []).filter((d: string) => d !== PHONE_CAMERA_DEVICE && onDisplay.includes(d));
      if (clash.length > 0) {
        p.setError(
          `${clash.join(", ")} ${clash.length === 1 ? "is" : "are"} on the live display. Take ${clash.length === 1 ? "it" : "them"} off the display (or stop it) to record ${clash.length === 1 ? "that camera" : "those cameras"}.`
        );
        return;
      }
    }
    if (recordingPrefs.recordingCountdownEnabled) {
      const go = await runRecordingCountdown(recordingPrefs.recordingCountdownSeconds);
      if (!go) return;
    }
    try {
      await p.activateTargetWindowIfNeeded(formData);
      const willCaptureOwnSpeakers =
        Boolean(formData.include_system_audio) &&
        formData.system_audio_mode !== "window" &&
        formData.system_audio_mode !== "app";
      if (!willCaptureOwnSpeakers) {
        const audio = new Audio("/sounds/icq-modern-notification-sound.mp3");
        audio.play().catch((err) => console.error("Error playing audio:", err));
      }

      const recordingLaunchedAt = Date.now();
      lastStartedFormDataRef.current = { ...formData };
      p.setIsMicMuted(false);
      p.setMarkerCount(0);
      const response = await invoke<string>("start_recording", { formData });
      const startTime = Date.now();
      trackEvent("recording_started", {
        recordType: String(formData.record_type),
        format: String(formData.file_ext ?? ""),
        phoneCamera: !!formData.video_devices?.includes(PHONE_CAMERA_DEVICE),
      });

      if (formData.video_devices?.includes(PHONE_CAMERA_DEVICE)) {
        p.phoneCaptureRef.current = startPhoneCapture(recordingLaunchedAt, (msg) => p.setError(msg));
        if (!p.phoneCaptureRef.current) {
          p.setError("The screen recording started, but the phone camera wasn't connected so it isn't being recorded.");
        }
      }
      p.setIsRecording(true);
      p.setRecordingStartTime(startTime);
      p.setIsPaused(false);
      p.setPauseStartedAt(null);
      p.setPausedAccumulatedMs(0);
      p.setError("");
      setActiveRecordingSession({
        owner: "main",
        startedAt: startTime,
        isPaused: false,
        pauseStartedAt: null,
        pausedAccumulatedMs: 0,
        stop: () => handleStopRecording(),
        pause: () => handlePauseRecording(),
        resume: () => handleResumeRecording(),
      });

      const { showRecordingOverlayOnStart: showOverlayOnStart, hideRecordingOverlayFromCapture } = loadSettings();
      let overlayWindow = await WebviewWindow.getByLabel("recording-overlay");
      if (!overlayWindow) {
        overlayWindow = new WebviewWindow("recording-overlay", {
          url: "/recording-overlay",
          width: 350,
          height: 100,
          x: 100,
          y: 100,
          resizable: false,
          alwaysOnTop: true,
          skipTaskbar: true,
          decorations: false,
          transparent: true,
          visible: showOverlayOnStart,
          focus: false,
        });
        if (showOverlayOnStart) {
          void invoke("set_recording_overlay_capture_excluded", { excluded: hideRecordingOverlayFromCapture }).catch(() => {});
        }
      } else if (showOverlayOnStart) {
        overlayWindow
          .show()
          .then(() =>
            invoke("set_recording_overlay_capture_excluded", { excluded: hideRecordingOverlayFromCapture }).catch(() => {})
          )
          .catch((err) => console.error("Failed to show recording overlay:", err));
      }

      const liveAudioLabel =
        formData.include_system_audio &&
        (formData.system_audio_mode === "window" || formData.system_audio_mode === "app")
          ? (formData.system_audio_app_name || formData.window_title || "App audio").trim() || "App audio"
          : null;
      const switchable =
        formData.record_type === "sva" &&
        (Boolean(formData.separate_webcam_capture) || Boolean(formData.video_devices?.includes(PHONE_CAMERA_DEVICE)));
      p.activeRecMetaRef.current = {
        recordType: String(formData.record_type),
        videoDevices: Array.isArray(formData.video_devices) ? [...formData.video_devices] : [],
        separateWebcamCapture: Boolean(formData.separate_webcam_capture),
        canSwitchView: switchable,
        systemAudioLabel: liveAudioLabel,
      };
      p.setActiveAudioLabel(liveAudioLabel);

      overlayWindow.emit("recording-state-update", {
        isRecording: true,
        recordType: formData.record_type,
        startTime,
        isPaused: false,
        pauseStartedAt: null,
        pausedAccumulatedMs: 0,
        canSwitchView: switchable,
        systemAudioLabel: liveAudioLabel,
      });

      p.setCanSwitchView(switchable);
      p.setViewMode("screen");
      viewSwitchRef.current.canSwitchView = switchable;
      viewSwitchRef.current.viewMode = "screen";

      if (loadSettings().notifyOnRecordingStart) {
        const switchKey = getShortcutDisplay("view-switch");
        const overlayKey = getShortcutDisplay("overlay-toggle");
        p.setMessage(
          switchable
            ? `${response} (${switchKey} switches between screen and camera, ${overlayKey} shows the recording overlay)`
            : `${response} (${overlayKey} to show/hide the recording overlay)`
        );
      }
    } catch (error) {
      console.error("Error starting recording:", error);
      p.setError(`Failed to start recording: ${error}`);
    }
  };

  const handleToggleMicMute = async () => {
    if (!p.isRecording) return;
    const next = !p.isMicMuted;
    p.setIsMicMuted(next);
    try {
      await invoke<boolean>("set_recording_mic_muted", { muted: next });
      p.setMessage(next ? "Microphone muted" : "Microphone unmuted");
    } catch (err) {
      console.error("Failed to toggle mic mute:", err);
      p.setIsMicMuted(!next);
    }
  };

  const handleAddMarker = async () => {
    if (!p.isRecording) return;
    try {
      const res = await invoke<{ count: number; elapsedSecs: number; label: string }>("add_recording_marker", { label: null });
      const total = Math.max(0, Math.floor(res.elapsedSecs));
      const mm = String(Math.floor(total / 60)).padStart(2, "0");
      const ss = String(total % 60).padStart(2, "0");
      p.setMarkerCount(res.count);
      p.setMessage(`Marker #${res.count} added at ${mm}:${ss}`);
    } catch (err) {
      console.error("Failed to add chapter marker:", err);
    }
  };

  const handleDiscardRecording = async (retake = false) => {
    if (isStoppingRef.current) return;
    isStoppingRef.current = true;
    const savedFormData = lastStartedFormDataRef.current ? { ...lastStartedFormDataRef.current } : null;
    try {
      const phoneCapture = p.phoneCaptureRef.current;
      p.phoneCaptureRef.current = null;
      if (phoneCapture) {
        try {
          await phoneCapture.stopRecording();
        } catch {
          // Best effort when discarding.
        }
      }
      p.setIsRecording(false);
      p.setRecordingStartTime(null);
      p.setIsPaused(false);
      p.setPauseStartedAt(null);
      p.setPausedAccumulatedMs(0);
      p.setCanSwitchView(false);
      p.setActiveAudioLabel(null);
      p.setIsMicMuted(false);
      p.setMarkerCount(0);
      p.activeRecMetaRef.current = null;

      const overlayWindow = await WebviewWindow.getByLabel("recording-overlay");
      if (overlayWindow) {
        await invoke("set_recording_overlay_capture_excluded", { excluded: false }).catch(() => {});
        await overlayWindow.hide().catch(() => {});
      }

      await invoke("discard_recording");
      clearActiveRecordingSession("main");
      if (p.isMonitoring) {
        await invoke("stop_monitoring_windows").catch(() => {});
        p.setIsMonitoring(false);
      }
      if (retake && savedFormData) {
        p.setMessage("Retaking recording…");
        window.setTimeout(() => {
          void handleStartRecordingRef.current?.(savedFormData);
        }, 200);
      } else {
        p.setMessage("Recording discarded");
      }
    } catch (err) {
      console.error("Failed to discard recording:", err);
      p.setError(`Failed to discard recording: ${err}`);
    } finally {
      clearActiveRecordingSession("main");
      isStoppingRef.current = false;
    }
  };

  const handleStartRecordingRef = useRef<((fd: any) => Promise<void>) | null>(null);
  handleStartRecordingRef.current = handleStartRecording;
  const handleDiscardRecordingRef = useRef(handleDiscardRecording);
  handleDiscardRecordingRef.current = handleDiscardRecording;

  useEffect(() => {
    const u1 = listen("recording-discard-requested", () => {
      void emit("recording-discard-ack");
      void handleDiscardRecordingRef.current(false);
    });
    const u2 = listen("recording-retake-requested", () => {
      void emit("recording-discard-ack");
      void handleDiscardRecordingRef.current(true);
    });
    const u3 = listen<{ muted: boolean }>("recording-mic-mute-changed", (e) => {
      p.setIsMicMuted(e.payload.muted);
    });
    const u4 = listen<{ count: number; elapsedSecs: number; label: string }>("recording-marker-added", (e) => {
      p.setMarkerCount(e.payload.count);
    });
    return () => {
      u1.then((fn) => fn());
      u2.then((fn) => fn());
      u3.then((fn) => fn());
      u4.then((fn) => fn());
    };
  }, []);

  return {
    handleStartRecording,
    handleStopRecording,
    stopRecordingRef,
    handlePauseRecording,
    handleResumeRecording,
    handleToggleMicMute,
    handleAddMarker,
    handleDiscardRecording,
    switchView,
    switchViewRef,
  };
}
