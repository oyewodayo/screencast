import React, { Dispatch, SetStateAction, Suspense, useEffect, useRef, useState } from "react";
import type { ReframePreview } from "./video/ReframePreviewLayer";
import type { FileTransferOptions } from "./docker/MoveCopyMenu";
import "./docker/bottomDocker.css";
import OsInfo from "./OsInfo";

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import ActiveRecordingState, { RecordSource, SOURCE_FLAGS } from "./ActiveRecordingState";
const EnhancedScreenOptions = React.lazy(() => import("./EnhancedScreenOptions"));
import RecordingDocker from "./docker/RecordingDocker";
import { PHONE_CAMERA_DEVICE } from "../services/phoneCamera";
import type { DockerFile } from "./docker/FileToolsDocker";
const FileToolsDocker = React.lazy(() => import("./docker/FileToolsDocker"));
import { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import { ActiveClipEffects } from "../utils/videoColorFilters";
import { loadSettings, updateSettings } from "../utils/appSettings";
import { startSnip } from "../services/snip";
import type { HomeItem } from "../utils/homeLibraryItems";
import type { FileEntry } from "../utils/libraryEntries";
import { getFileCategory } from "../utils/fileCategory";
import { useOptionalEditor } from "../editor";

// Dispatched (on window) to bring the dock back up when it was minimized.
export const SHOW_DOCKER_EVENT = "briefcast:show-docker";
// Dispatched (on window) to open the Recording Studio setup modal from outside BottomDocker.
export const OPEN_RECORD_MODAL_EVENT = "briefcast:open-record-modal";

const FEEDBACK_EMAIL = "withbriefs@gmail.com";

// Opens the user's mail client with a pre-filled feedback email. Version + OS go in the body so
// bug reports arrive with the basics without the user having to look them up.
async function openFeedbackEmail() {
  const version = await getVersion().catch(() => "unknown");
  const subject = `Briefcast ${version}: Feature request / Bug report`;
  const body = [
    "Type: Feature request / Bug report (delete one)",
    "",
    "What happened / what would you like?",
    "",
    "",
    "Steps to reproduce (for bugs):",
    "1. ",
    "",
    "---",
    `Briefcast version: ${version}`,
    `Platform: ${navigator.userAgent}`,
  ].join("\n");
  const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  try {
    await openExternal(url);
  } catch (err) {
    console.error("Failed to open mail client:", err);
  }
}

// First entry of each is the fallback when Settings' default format is of another kind.
const VIDEO_EXTS = ["mp4", "mkv", "mov", "webm", "avi"];
const AUDIO_EXTS = ["mp3", "wav", "aac", "wma"];
const IMAGE_EXTS = ["png", "jpeg", "webp"];

interface Props {
  // Which content the collapsible panel below ActiveRecordingState shows - the default
  // recording-setup controls, or quick tools for whichever file is currently open. Toggled from
  // Dashboard's sidebar (see the button next to "new folder"); falls back to "record" whenever
  // activeFile is null; either way, the presence check happens in BottomDocker's render, not here.
  dockerMode: "record" | "file-tools";
  activeFile: DockerFile | null;
  // Asset:// URL for activeFile (already converted for the main player) — needed only by the
  // video-tools timeline, which loads its own hidden <video> to capture thumbnail frames.
  activeFilePlayableSrc: string | null;
  // Video-only: Dashboard's single, lifted useVideoEditStore instance - threaded straight through
  // to FileToolsDocker/VideoTimelineDocker so the preview-layer text-overlay editor near the main
  // player and the timeline's own lane share the exact same edit state/undo-redo stack.
  editStore: UseVideoEditStoreResult;
  // Live playback position of the main player, and a way to seek it - what lets the video-tools
  // timeline's playhead track and drive real playback instead of being purely decorative.
  activeFileCurrentTime: number;
  // sourcePath names which file's timeline `time` belongs to - a timeline clip dragged in from
  // elsewhere means "seek to this time" is ambiguous without also saying which file.
  onSeekActiveFile: (sourcePath: string, time: number, resume?: boolean) => void;
  // Same round-trip as activeFileCurrentTime/onSeekActiveFile, for play/pause - lets the video-
  // tools timeline show an accurate transport button and drive real playback from it.
  activeFileIsPlaying: boolean;
  onTogglePlayActiveFile: () => void;
  onConvertFile: (file: DockerFile) => void;
  onCompressFile?: (file: DockerFile) => void;
  onRenameFile: (file: DockerFile, newName: string) => Promise<void>;
  onDeleteFile: (file: DockerFile) => Promise<void>;
  // "Move or copy to..." for the open file (MoveCopyMenu.tsx).
  fileTransfer?: FileTransferOptions;
  // Opens the player's "Set thumbnail" picker for the open video.
  onSetThumbnail?: () => void;
  onExportedFile: (newPath: string, newFileName: string) => void;
  // Video-only: drag-in-a-clip support for the timeline, threaded straight through to
  // VideoTimelineDocker - see its own prop doc comments for what each of these actually does.
  draggingLibraryFile: { path: string; name: string } | null;
  pendingTimelineInsert: { paths: string[]; clientX: number } | null;
  onTimelineInsertHandled: () => void;
  // Video-only: reports the timeline's current output-timeline position upward, threaded
  // straight through to FileToolsDocker/VideoTimelineDocker.
  onOutputTimeChange?: (outputTime: number) => void;
  // The exact output time right now, read off the player itself (Dashboard's getExactOutputTime) -
  // for keeping audio overlays in sync, where the ~4Hz currentTime is too stale to measure against.
  getExactOutputTime?: () => number | null;
  // The player's source time, frame-accurate - null mid-switch (Dashboard's getTimelinePlayerTime).
  getPlayerTime?: () => number | null;
  getPlayerEnded?: () => boolean;
  onResumeIfStalled?: () => void;
  // Pauses the player if it is playing - a no-op otherwise, unlike a toggle.
  onPausePlayer?: () => void;
  // Video-only: reports the active clip's own color/Ken Burns fields upward, same threading as
  // onOutputTimeChange above.
  onActiveClipChange?: (effects: ActiveClipEffects | null) => void;
  onReframePreviewChange?: (preview: ReframePreview | null) => void;
  // Video-only: live status of VideoPlayer's noise-reduction Web Audio graph, threaded straight
  // through to FileToolsDocker/VideoTimelineDocker - same shape as onActiveClipChange above, just
  // travelling player-to-timeline-docker instead of the other way.
  noiseReductionStatus?: "idle" | "calibrating" | "active";
  // Video-only: NoiseReductionPopover's "Hold to compare", forwarded to VideoTimelineDocker.
  onPreviewNoiseOriginal?: (bypass: boolean) => void;
  // Video-only: text-overlay selection/placement state, threaded straight through to
  // FileToolsDocker/VideoTimelineDocker.
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  isPlacingText?: boolean;
  onToggleArmPlaceText?: () => void;
  // Video-only: image-overlay selection/placement state, same threading as the text-overlay props
  // above.
  selectedImageOverlayId?: string | null;
  onSelectImageOverlay?: (id: string | null) => void;
  isPlacingImage?: boolean;
  onToggleArmPlaceImage?: () => void;
  // Video-only: blur-overlay selection/placement state, same threading as the text/image-overlay
  // props above.
  selectedBlurOverlayId?: string | null;
  onSelectBlurOverlay?: (id: string | null) => void;
  selectedAdjustmentId?: string | null;
  onSelectAdjustment?: (id: string | null) => void;
  selectedSceneId?: string | null;
  onSelectScene?: (id: string | null) => void;
  isPlacingBlur?: boolean;
  onToggleArmPlaceBlur?: () => void;
  // Video-only: PiP-overlay selection/placement state, same threading as the overlay props above.
  selectedPipOverlayId?: string | null;
  onSelectPipOverlay?: (id: string | null) => void;
  isPlacingPip?: boolean;
  onToggleArmPlacePip?: () => void;
  onMarkWebcamBubble?: () => void;
  onFindAndHide?: () => void;
  // Video-only: on-canvas crop-tool arm state, same threading as the overlay props above.
  isCroppingClip?: boolean;
  onToggleCroppingClip?: () => void;
  handleFolderSettings: () => void;
  handleGoHome: (force?: boolean) => void;
  isHome: boolean;
  handleOpenBoard: () => void;
  isBoard: boolean;
  handleOpenDocs: () => void;
  isDocs: boolean;
  handleOpenWhiteboard: () => void;
  isWhiteboard: boolean;
  handleOpenVideoEditor: () => void;
  isVideoEditor: boolean;
  handleOpenSettings: () => void;
  handleOpenExternalFile: () => void;
  showFileList: boolean;
  selectScreen: boolean;
  setScreen: () => void;
  unSetScreen: () => void;
  selectedScreen: string;
  setSelectedScreen: React.Dispatch<React.SetStateAction<string>>;
  screenSize: string; // ADD THIS
  setScreenSize: React.Dispatch<React.SetStateAction<string>>; // ADD THIS
  overlayShape: string; // ADD THIS
  setOverlayShape: React.Dispatch<React.SetStateAction<string>>; // ADD THIS
  overlayPosition: string; // ADD THIS
  setOverlayPosition: React.Dispatch<React.SetStateAction<string>>; // ADD THIS
  overlaySize: string; // ADD THIS
  setOverlaySize: React.Dispatch<React.SetStateAction<string>>; // ADD THIS
  includeSystemAudio: boolean;
  setIncludeSystemAudio: React.Dispatch<React.SetStateAction<boolean>>;
  separateWebcamCapture: boolean;
  setSeparateWebcamCapture: React.Dispatch<React.SetStateAction<boolean>>;
  // Live Screen <-> Camera cutting while recording - see Dashboard's switchView.
  canSwitchView: boolean;
  viewMode: 'screen' | 'camera';
  onSwitchView: (mode: 'screen' | 'camera') => void;
  activeAudioLabel?: string | null;
  isMicMuted?: boolean;
  onToggleMicMute?: () => void;
  markerCount?: number;
  onAddMarker?: () => void;
  onRetakeRecording?: () => void;
  onDiscardRecording?: () => void;
  trackClicks: boolean;
  setTrackClicks: React.Dispatch<React.SetStateAction<boolean>>;
  resolutionWidth: number | null;
  setResolutionWidth: React.Dispatch<React.SetStateAction<number | null>>;
  framerate: number | null;
  setFramerate: React.Dispatch<React.SetStateAction<number | null>>;
  isMonitoring: boolean;
  setIsMonitoring: Dispatch<SetStateAction<boolean>>;
  windowTitles?: any[];
  handleStartRecording: (formData: {
    file_name: string;
    file_ext: string;
    record_type: string;
    audio_device: string;
    video_devices: string[];
    screen_size: string; // Make sure this is here
    overlay_shape: string;
    overlay_position: string;
    overlay_size: string;
    include_system_audio: boolean;
    separate_webcam_capture: boolean;
    track_clicks: boolean;
  }) => void;
  handleStopRecording: () => void;
  // Opens the phone-camera pairing panel (PhoneCameraModal) - owned by Dashboard, which is where
  // the modal is mounted, since BottomDocker has no modal layer of its own.
  onOpenPhoneCamera: () => void;
  isPhoneCameraConnected: boolean;
  isRecording: boolean;
  recordingStartTime: number | null;
  // Pause/resume timing model - see Dashboard.tsx's own doc comment on these three fields for the
  // elapsed-time formula they feed into.
  isPaused: boolean;
  pauseStartedAt: number | null;
  pausedAccumulatedMs: number;
  handlePauseRecording: () => void;
  handleResumeRecording: () => void;
  ramInfo: [number, number] | null;
  fileName: string;
  setFileName: React.Dispatch<React.SetStateAction<string>>;
  fileExt: string;
  setFileExt: React.Dispatch<React.SetStateAction<string>>;
  recordType: string;
  setRecordType: React.Dispatch<React.SetStateAction<string>>;
  audioDevice: string;
  setAudioDevice: React.Dispatch<React.SetStateAction<string>>;
  videoDevices: string[];
  setVideoDevices: React.Dispatch<React.SetStateAction<string[]>>;
  // Whether RecordingDocker (Save file as/Type/Recording options/Audio+video devices/Screenshot/
  // Start Recording) still renders in the collapsible panel - its fields now live in Settings as
  // defaults regardless, this just controls whether the panel itself is also still shown here.
  showRecordingDocker: boolean;
  // Whether the screenshot/screen-webcam-mic/record-button cluster (ActiveRecordingState's own
  // bottom-right buttons, distinct from RecordingDocker above) is visible - see
  // appSettings.ts's showRecordingPanelButtons doc comment for why this exists.
  showRecordingPanelButtons: boolean;
  // Whether the last row (date/time, CPU RAM, OS, feedback link) is shown - see appSettings.ts's
  // showDockerStatusBar doc comment.
  showDockerStatusBar: boolean;
  historyItems?: HomeItem[];
  onOpenHistoryItem?: (item: HomeItem) => void;
  onRefreshHistory?: () => void;
  libraryFilesByPath?: Map<string, FileEntry>;
  arrivals?: Record<string, { from: string; at: number; count: number }>;
  libraryPreviewDurations?: Map<string, number>;
  isAnnotating?: boolean;
  hasActiveBlur?: boolean;
  onToggleAnnotation?: () => void;
  onOpenAnnotationSettings?: () => void;
}

type ConnectedDevice = string[];
const BottomDocker = ({
  dockerMode,
  activeFile,
  activeFilePlayableSrc,
  editStore,
  activeFileCurrentTime,
  onSeekActiveFile,
  activeFileIsPlaying,
  onTogglePlayActiveFile,
  onConvertFile,
  onCompressFile,
  onRenameFile,
  onDeleteFile,
  fileTransfer,
  onSetThumbnail,
  onExportedFile,
  draggingLibraryFile,
  pendingTimelineInsert,
  onTimelineInsertHandled,
  onOutputTimeChange,
  getExactOutputTime,
  getPlayerTime,
  getPlayerEnded,
  onResumeIfStalled,
  onPausePlayer,
  onActiveClipChange,
  onReframePreviewChange,
  noiseReductionStatus,
  onPreviewNoiseOriginal,
  selectedOverlayId,
  onSelectOverlay,
  isPlacingText,
  onToggleArmPlaceText,
  selectedImageOverlayId,
  onSelectImageOverlay,
  isPlacingImage,
  onToggleArmPlaceImage,
  selectedBlurOverlayId,
  onSelectBlurOverlay,
  selectedAdjustmentId,
  onSelectAdjustment,
  selectedSceneId,
  onSelectScene,
  isPlacingBlur,
  onToggleArmPlaceBlur,
  selectedPipOverlayId,
  onSelectPipOverlay,
  isPlacingPip,
  onToggleArmPlacePip,
  onMarkWebcamBubble,
  onFindAndHide,
  isCroppingClip,
  onToggleCroppingClip,
  handleFolderSettings,
  handleGoHome,
  isHome,
  handleOpenBoard,
  isBoard,
  handleOpenDocs,
  isDocs,
  handleOpenWhiteboard,
  isWhiteboard,
  handleOpenVideoEditor,
  isVideoEditor,
  handleOpenSettings,
  handleOpenExternalFile,
  showFileList,
  selectScreen,
  setScreen,
  unSetScreen,
  selectedScreen,
  setSelectedScreen,
  screenSize, // ADD THIS
  setScreenSize, // ADD THIS
  overlayShape, // ADD THIS
  setOverlayShape, // ADD THIS
  overlayPosition, // ADD THIS
  setOverlayPosition, // ADD THIS
  overlaySize, // ADD THIS
  setOverlaySize, // ADD THIS
  includeSystemAudio,
  setIncludeSystemAudio,
  separateWebcamCapture,
  setSeparateWebcamCapture,
  canSwitchView,
  viewMode,
  onSwitchView,
  activeAudioLabel,
  isMicMuted,
  onToggleMicMute,
  markerCount,
  onAddMarker,
  onRetakeRecording,
  onDiscardRecording,
  trackClicks,
  setTrackClicks,
  resolutionWidth,
  setResolutionWidth,
  framerate,
  setFramerate,
  handleStartRecording,
  handleStopRecording,
  isPaused,
  pauseStartedAt,
  pausedAccumulatedMs,
  handlePauseRecording,
  handleResumeRecording,
  isMonitoring: _isMonitoring,
  setIsMonitoring: _setIsMonitoring,
  windowTitles,
  isRecording,
  recordingStartTime,
  ramInfo,
  fileName,
  setFileName,
  fileExt,
  setFileExt,
  recordType,
  setRecordType,
  audioDevice,
  setAudioDevice,
  videoDevices,
  setVideoDevices,
  showRecordingDocker,
  onOpenPhoneCamera,
  isPhoneCameraConnected,
  showRecordingPanelButtons,
  showDockerStatusBar,
  historyItems,
  onOpenHistoryItem,
  onRefreshHistory,
  libraryFilesByPath,
  arrivals,
  libraryPreviewDurations,
  isAnnotating,
  hasActiveBlur,
  onToggleAnnotation,
  onOpenAnnotationSettings,
}: Props) => {
  const [modalOpenScreen, setModalOpenScreen] = useState(false);
  // Set while the standalone Screenshot button drives the flow, so recordType can be
  // switched to "c" (screenshot) for the modal/backend and then restored to whatever the
  // Recording options dropdown had selected once the modal closes.
  const [previousRecordType, setPreviousRecordType] = useState<string | null>(null);
  const [connectedAudioDevices, setConnectedAudioDevices] = useState<ConnectedDevice | null>(null);
  const [connectedCameraDevices, setConnectedCameraDevices] = useState<ConnectedDevice | null>(null);
  const [showDocker, setShowDocker] = useState(true);
  // Something asked for the dock (the player's "Edit video") or the Recording Studio setup modal.
  useEffect(() => {
    const openDock = () => setShowDocker(true);
    const openRecordModal = () => setModalOpenScreen(true);
    window.addEventListener(SHOW_DOCKER_EVENT, openDock);
    window.addEventListener(OPEN_RECORD_MODAL_EVENT, openRecordModal);
    return () => {
      window.removeEventListener(SHOW_DOCKER_EVENT, openDock);
      window.removeEventListener(OPEN_RECORD_MODAL_EVENT, openRecordModal);
    };
  }, []);
  // Click tracking (services/click_tracker.rs, a Win32 mouse hook) is still Windows-only with no
  // equivalent elsewhere, unlike system audio ("what you hear"), which is now attempted on every
  // platform (WASAPI on Windows, an auto-selected PulseAudio monitor source on Linux, and
  // best-effort avfoundation + a known virtual-audio device like BlackHole on macOS - see
  // recording/{macos,linux}.rs's own include_system_audio handling) and so no longer needs a
  // support flag of its own. These two used to share one combined flag, which would have silently
  // re-enabled Track clicks on macOS/Linux too once system audio no longer needed gating, letting
  // a user check it there and have it do nothing.
  const [isClickTrackingSupported, setIsClickTrackingSupported] = useState(true);
  useEffect(() => {
    invoke<string>('get_platform')
      .then((platform) =>
        setIsClickTrackingSupported(
          platform === 'windows' || platform === 'macos' || platform === 'linux'
        )
      )
      .catch((err) => console.error('Failed to detect platform:', err));
  }, []);
  // This whole docker is `fixed bottom-0`, sitting on top of the video player rather than
  // participating in its flex layout - so the player's own control bar (see .video-controls-
  // container in player.css) has no natural way to know how tall it is and previously assumed a
  // fixed 64px (the collapsed-only height), which put the controls out of view any time the full
  // panel below (file name/type/recording options/etc.) was expanded. Measuring the real height
  // and publishing it as a CSS var lets the player's controls track it exactly, collapsed or not.
  const dockerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = dockerRef.current;
    if (!el) return;

    const publishHeight = (): void => {
      document.documentElement.style.setProperty('--docker-height', `${el.offsetHeight}px`);
    };

    publishHeight();
    const observer = new ResizeObserver(publishHeight);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty('--docker-height', '0px');
    };
  }, [showDocker]);
  
  // REMOVE THESE - now coming from props:
  // const [screenSize, setScreenSize] = useState("fullscreen")
  // const [overlayShape, setOverlayShape] = useState("rounded")
  // const [overlayPosition, setOverlayPosition] = useState("bottom_right")
  // const [overlaySize, setOverlaySize] = useState("small")

  // ... rest of your component stays the same
  //   // const [windowInfos, setWindowInfos] = useState<WindowInfo[]>([]);
  // const [isLoading, setIsLoading] = useState(false);

  // const captureScreenshots = async () => {
  //   setIsLoading(true);

  //   try {
  //     const result = await invoke<WindowInfo[]>('capture_window_screenshots_by_title_command');
  //     console.log(result)
  //     setWindowInfos(result);
  //   } catch (err) {
  //     // setError('Failed to capture screenshots: ' + (err as Error).message);
  //   } finally {
  //     setIsLoading(false);
  //   }
  // };

  // useEffect(() => {
  //   captureScreenshots();
  // }, []);

  const loadDevices = () => {
    const settings = loadSettings();

    // Fetch cameras and microphones in a single IPC round trip instead of two separate calls.
    invoke<[ConnectedDevice, ConnectedDevice]>("get_connected_devices")
      .then(([cameraDevices, audioDevices]) => {
        setConnectedAudioDevices(audioDevices);
        if (audioDevices.length > 0) {
          // Prefer whatever's configured as the default in Settings, so long as it's actually
          // still plugged in - otherwise fall back to the first detected device like before.
          const preferred = settings.defaultAudioDevice;
          setAudioDevice(preferred && audioDevices.includes(preferred) ? preferred : audioDevices[0]);
        }

        // The phone is appended rather than detected: it can never appear in get_connected_devices
        // (that enumerates DirectShow devices, and a phone isn't one - see
        // src-tauri/src/services/phone_camera.rs), so the entry has to be offered unconditionally
        // and is paired on demand from the panel behind it.
        setConnectedCameraDevices([...cameraDevices, PHONE_CAMERA_DEVICE]);
        // Defaults are chosen from the REAL cameras only - auto-selecting the phone on a machine
        // with no webcam would arm a source that isn't paired yet and record nothing.
        if (cameraDevices.length > 0) {
          const preferred = settings.defaultVideoDevices.filter((d) => cameraDevices.includes(d));
          setVideoDevices(preferred.length > 0 ? preferred : [cameraDevices[0]]); // Default to the first detected camera
        }
      })
      .catch(console.error);
  };

  useEffect(() => {
    loadDevices();
  }, []);

  // Keeps the format valid for the record type: switching between video types keeps the user's
  // choice; moving to a different kind (video/audio/screenshot) takes the Settings default when
  // it's of that kind, otherwise MP4 / MP3 / PNG.
  useEffect(() => {
    const allowed = recordType === "c" ? IMAGE_EXTS : recordType === "a" ? AUDIO_EXTS : VIDEO_EXTS;
    const preferred = loadSettings().defaultFileExt.toLowerCase();
    setFileExt((prev) => {
      const current = prev.toLowerCase();
      if (allowed.includes(current)) return current;
      return allowed.includes(preferred) ? preferred : allowed[0];
    });
  }, [recordType]);

  // For the screen-selection modal's own "Change" control. Clearing previousRecordType matters:
  // closeModalScreen restores it on close, so without this, deliberately switching type inside
  // the modal during a screenshot flow would be silently undone the moment it closed.
  const handleRecordTypeSelected = (value: string) => {
    setPreviousRecordType(null);
    setRecordType(value);
  };

  const handleFileNameChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setFileName(event.target.value);
  };

  // Explicit picks are the user's setup and are saved as such (Rust starts recordings from the
  // settings file with no window - services/recording_setup.rs). loadDevices' automatic choices
  // are deliberately not saved: falling back to the first device while the usual one is unplugged
  // must not replace the user's choice for when it's plugged back in.
  const pickAudioDevice = (device: string) => {
    setAudioDevice(device);
    updateSettings({ defaultAudioDevice: device });
  };

  const toggleVideoDevice = (device: string) => {
    const next = videoDevices.includes(device) ? videoDevices.filter((d) => d !== device) : [...videoDevices, device];
    setVideoDevices(next);
    updateSettings({ defaultVideoDevices: next });
  };

  // Drives the shortcut icons in ActiveRecordingState (scan/videocam/mic) when the full
  // RecordingDocker panel is hidden - each icon toggles whether its source is armed, and the
  // resulting combination is mapped back onto recordType, the same field RecordingDocker's own
  // "Recording options" dropdown drives.
  const toggleRecordSource = (source: RecordSource) => {
    const current = SOURCE_FLAGS[recordType] ?? { screen: false, video: false, audio: false };
    const next = { ...current, [source]: !current[source] };

    // "screen + video without audio" has no backend record_type ("sv" isn't one of the values
    // start_recording matches on) - resolve the ambiguity toward whichever toggle the user just
    // pressed rather than landing on an unsupported combination.
    if (next.screen && next.video && !next.audio) {
      if (source === "audio") next.video = false;
      else next.audio = true;
    }

    const match = Object.entries(SOURCE_FLAGS).find(
      ([, flags]) => flags.screen === next.screen && flags.video === next.video && flags.audio === next.audio
    );
    // No match means every source just got toggled off - refuse the change rather than leaving
    // recordType pointing at nothing, same as never having any capture source selected.
    if (match) setRecordType(match[0]);
  };

  // EnhancedScreenOptions passes the resolved target directly when it has one (e.g. clicking a
  // window thumbnail confirms and starts in the same click) rather than relying on the
  // screenSize/selectedScreen props it just set — those are async state updates, so reading
  // them back here in that same synchronous call would still see the *previous* selection.
  const onStartRecording = (target?: {
    screenSize: string;
    selectedScreen: string;
    systemAudioMode?: "all" | "window" | "app";
    systemAudioPid?: number | null;
    systemAudioAppName?: string | null;
  }) => {
    const effectiveScreenSize = target?.screenSize ?? screenSize;
    const effectiveSelectedScreen = target?.selectedScreen ?? selectedScreen;

    const formData = {
      file_name: fileName,
      file_ext: fileExt,
      record_type: recordType,
      audio_device: audioDevice,
      screen_size: effectiveScreenSize,
      video_devices: videoDevices,
      overlay_shape:overlayShape,
      overlay_position:overlayPosition,
      overlay_size:overlaySize,
      // screen_size only carries the window's hwnd ("window:<hwnd>") — gdigrab targets windows
      // by title, not handle, so the actual title has to travel separately. Monitor capture
      // reuses the same field for its overlay's on-screen label.
      window_title: effectiveScreenSize !== 'fullscreen' ? effectiveSelectedScreen : '',
      include_system_audio: includeSystemAudio,
      system_audio_mode: target?.systemAudioMode,
      system_audio_pid: target?.systemAudioPid ?? null,
      system_audio_app_name: target?.systemAudioAppName ?? '',
      separate_webcam_capture: separateWebcamCapture,
      track_clicks: trackClicks,
      resolution_width: resolutionWidth,
      framerate: framerate,
    };

    handleStartRecording(formData);
    setModalOpenScreen(false)

  };

  const openModalScreen = () => {
    setModalOpenScreen(true);
  };

  const closeModalScreen = ()=>{
    setModalOpenScreen(false)
    if (previousRecordType !== null) {
      setRecordType(previousRecordType);
      setPreviousRecordType(null);
    }
  }

  // Screenshot is a standalone action rather than a "Recording options" choice, but the
  // screen-selection modal and the backend both key off recordType === "c" to behave as a
  // screenshot flow. Switch to it just for this flow and restore the dropdown's value
  // (in closeModalScreen) once the modal closes.
  // The screen picker (services/snip.ts) where it's available; elsewhere, the screenshot modal.
  const handleScreenshotClick = async () => {
    try {
      if (await startSnip()) return;
    } catch (err) {
      console.error("Screenshot picker failed:", err);
    }
    setPreviousRecordType(recordType);
    setRecordType("c");
    openModalScreen();
  }

  const isDarkEditorChrome = dockerMode === "file-tools" && !!activeFile && getFileCategory(activeFile.name) === "video";
  const editorCtx = useOptionalEditor();
  // In 3-Pane Studio Editor mode, hide the middle app-nav/recording strip unless actively recording
  // so the video preview stage flows directly into the timeline without a 4th stacked bar.
  const hideAppNavInStudio =
    isDarkEditorChrome && !isRecording && editorCtx?.layout.workspaceMode === "studio";

  return (
    <>
    {modalOpenScreen && (
    <Suspense fallback={null}>
    <EnhancedScreenOptions
     recordType={recordType}
     videoDevices={videoDevices}
     selectScreen={selectScreen}
     setScreen={setScreen}
     unSetScreen={unSetScreen}
     selectedScreen={selectedScreen}
     setSelectedScreen={setSelectedScreen}
      screenSize={screenSize}
      setScreenSize={setScreenSize}
      windowTitles={windowTitles || []}
      overlayPosition={overlayPosition} 
      overlayShape={overlayShape} 
      overlaySize={overlaySize} 
      setOverlayShape={setOverlayShape}
      setOverlayPosition={setOverlayPosition}
      setOverlaySize={setOverlaySize}
      separateWebcamCapture={separateWebcamCapture}
      setSeparateWebcamCapture={setSeparateWebcamCapture}
      fileName={fileName}
      onFileNameChange={setFileName}
      fileExt={fileExt}
      onFileExtChange={setFileExt}
      audioDevice={audioDevice}
      onAudioDeviceChange={pickAudioDevice}
      connectedAudioDevices={connectedAudioDevices}
      connectedCameraDevices={connectedCameraDevices}
      onToggleVideoDevice={toggleVideoDevice}
      onRefreshDevices={loadDevices}
      onOpenPhoneCamera={onOpenPhoneCamera}
      isPhoneCameraConnected={isPhoneCameraConnected}
      includeSystemAudio={includeSystemAudio}
      onToggleIncludeSystemAudio={() => setIncludeSystemAudio((prev) => !prev)}
      trackClicks={trackClicks}
      onToggleTrackClicks={() => setTrackClicks((prev) => !prev)}
      isClickTrackingSupported={isClickTrackingSupported}
      resolutionWidth={resolutionWidth}
      onResolutionWidthChange={setResolutionWidth}
      framerate={framerate}
      onFramerateChange={setFramerate}
      isOpenScreen={modalOpenScreen} 
      onCloseScreen={closeModalScreen} 
      onStartRecording={onStartRecording} 
      setOpen={setModalOpenScreen}
      onRecordTypeChange={handleRecordTypeSelected}
      onOpenAnnotationSettings={onOpenAnnotationSettings}
    />
    </Suspense>
    )}
    <div ref={dockerRef} className="w-full fixed bottom-0 flex flex-col print:hidden">
     
        {!hideAppNavInStudio && (
        <ActiveRecordingState
            canSwitchView={canSwitchView}
            viewMode={viewMode}
            onSwitchView={onSwitchView}
            activeAudioLabel={activeAudioLabel}
            isMicMuted={isMicMuted}
            onToggleMicMute={onToggleMicMute}
            markerCount={markerCount}
            onAddMarker={onAddMarker}
            onRetakeRecording={onRetakeRecording}
            onDiscardRecording={onDiscardRecording}
            isRecording={isRecording}
            recordingStartTime={recordingStartTime}
            recordType={recordType}
            handleFolderSettings={handleFolderSettings}
            handleGoHome={handleGoHome}
            isHome={isHome}
            handleOpenBoard={handleOpenBoard}
            isBoard={isBoard}
            handleOpenDocs={handleOpenDocs}
            isDocs={isDocs}
            handleOpenWhiteboard={handleOpenWhiteboard}
            isWhiteboard={isWhiteboard}
            handleOpenVideoEditor={handleOpenVideoEditor}
            isVideoEditor={isVideoEditor}
            handleOpenSettings={handleOpenSettings}
            handleOpenExternalFile={handleOpenExternalFile}
            handleStopRecording={handleStopRecording}
            isPaused={isPaused}
            pauseStartedAt={pauseStartedAt}
            pausedAccumulatedMs={pausedAccumulatedMs}
            handlePauseRecording={handlePauseRecording}
            handleResumeRecording={handleResumeRecording}
            showDocker={showDocker}
            setShowDocker={setShowDocker}
            showFileList={showFileList}
            onToggleRecordSource={toggleRecordSource}
            onStartRecordingClick={() => openModalScreen()}
            onScreenshotClick={handleScreenshotClick}
            isAnnotating={isAnnotating}
            hasActiveBlur={hasActiveBlur}
            onToggleAnnotation={onToggleAnnotation}
            showRecordingPanelButtons={showRecordingPanelButtons}
            historyItems={historyItems}
            onOpenHistoryItem={onOpenHistoryItem}
            onRefreshHistory={onRefreshHistory}
            libraryFilesByPath={libraryFilesByPath}
            arrivals={arrivals}
            libraryPreviewDurations={libraryPreviewDurations}
            darkSurface={isDarkEditorChrome}
        />
        )}

      {/* Hidden rather than unmounted when minimized, so the video editor's open tool panel
          (docked in the sidebar - see ToolPanelHost.tsx) and timeline state survive collapsing
          the docker. VideoTimelineDocker ignores its keyboard shortcuts while hidden. */}
      {/* Also hidden when nothing inside would render (no file tools, recording panel and status
          bar both off) - otherwise its padding/border leave an empty strip under the toolbar. */}
      {(<div className={`docker-container w-full flex flex-col gap-3 ${isDarkEditorChrome ? "p-2.5 bg-[#121214] text-neutral-200 border-t border-white/10" : "p-4 bg-neutral-50 dark:bg-neutral-900 text-neutral-800 dark:text-neutral-200 border-t border-neutral-200 dark:border-neutral-800"} ${showDocker && ((dockerMode === "file-tools" && activeFile) || showRecordingDocker || showDockerStatusBar) ? "" : "hidden"}`}>
        {dockerMode === "file-tools" && activeFile ? (
          <Suspense fallback={<div className="h-12 flex items-center justify-center text-xs text-neutral-400">Loading tools…</div>}>
          <FileToolsDocker
            file={activeFile}
            playableSrc={activeFilePlayableSrc}
            editStore={editStore}
            currentTime={activeFileCurrentTime}
            onSeek={onSeekActiveFile}
            isPlaying={activeFileIsPlaying}
            onTogglePlay={onTogglePlayActiveFile}
            onConvert={onConvertFile}
            onCompress={onCompressFile}
            onRename={onRenameFile}
            onDelete={onDeleteFile}
            fileTransfer={fileTransfer}
            onSetThumbnail={onSetThumbnail}
            onExported={onExportedFile}
            draggingLibraryFile={draggingLibraryFile}
            pendingTimelineInsert={pendingTimelineInsert}
            onTimelineInsertHandled={onTimelineInsertHandled}
            onOutputTimeChange={onOutputTimeChange}
            getExactOutputTime={getExactOutputTime}
            getPlayerTime={getPlayerTime}
            getPlayerEnded={getPlayerEnded}
            onResumeIfStalled={onResumeIfStalled}
            onPausePlayer={onPausePlayer}
            onActiveClipChange={onActiveClipChange}
            onReframePreviewChange={onReframePreviewChange}
            noiseReductionStatus={noiseReductionStatus}
            onPreviewNoiseOriginal={onPreviewNoiseOriginal}
            selectedOverlayId={selectedOverlayId}
            onSelectOverlay={onSelectOverlay}
            isPlacingText={isPlacingText}
            onToggleArmPlaceText={onToggleArmPlaceText}
            selectedImageOverlayId={selectedImageOverlayId}
            onSelectImageOverlay={onSelectImageOverlay}
            isPlacingImage={isPlacingImage}
            onToggleArmPlaceImage={onToggleArmPlaceImage}
            selectedBlurOverlayId={selectedBlurOverlayId}
            onSelectBlurOverlay={onSelectBlurOverlay}
            selectedAdjustmentId={selectedAdjustmentId}
            onSelectAdjustment={onSelectAdjustment}
            selectedSceneId={selectedSceneId}
            onSelectScene={onSelectScene}
            isPlacingBlur={isPlacingBlur}
            onToggleArmPlaceBlur={onToggleArmPlaceBlur}
            selectedPipOverlayId={selectedPipOverlayId}
            onSelectPipOverlay={onSelectPipOverlay}
            isPlacingPip={isPlacingPip}
            onToggleArmPlacePip={onToggleArmPlacePip}
            onMarkWebcamBubble={onMarkWebcamBubble}
            onFindAndHide={onFindAndHide}
            isCroppingClip={isCroppingClip}
            onToggleCroppingClip={onToggleCroppingClip}
          />
          </Suspense>
        ) : showRecordingDocker ? (
          <RecordingDocker
            fileName={fileName}
            onFileNameChange={handleFileNameChange}
            fileExt={fileExt}
            onFileExtChange={setFileExt}
            recordType={recordType}
            onRecordTypeChange={setRecordType}
            audioDevice={audioDevice}
            onAudioDeviceChange={pickAudioDevice}
            connectedAudioDevices={connectedAudioDevices}
            connectedCameraDevices={connectedCameraDevices}
            videoDevices={videoDevices}
            onToggleVideoDevice={toggleVideoDevice}
            onRefreshDevices={loadDevices}
            onOpenPhoneCamera={onOpenPhoneCamera}
            isPhoneCameraConnected={isPhoneCameraConnected}
            includeSystemAudio={includeSystemAudio}
            onToggleIncludeSystemAudio={() => setIncludeSystemAudio((prev) => !prev)}
            separateWebcamCapture={separateWebcamCapture}
            onToggleSeparateWebcamCapture={() => setSeparateWebcamCapture((prev) => !prev)}
            trackClicks={trackClicks}
            onToggleTrackClicks={() => setTrackClicks((prev) => !prev)}
            isClickTrackingSupported={isClickTrackingSupported}
            resolutionWidth={resolutionWidth}
            onResolutionWidthChange={setResolutionWidth}
            framerate={framerate}
            onFramerateChange={setFramerate}
            isRecording={isRecording}
            isPaused={isPaused}
            onScreenshotClick={handleScreenshotClick}
            onStartRecordingClick={() => openModalScreen()}
            onStopRecordingClick={handleStopRecording}
            onPauseRecordingClick={handlePauseRecording}
            onResumeRecordingClick={handleResumeRecording}
          />
        ) : null}

        {showDockerStatusBar && (
        <div className="w-full flex items-center justify-between gap-2 text-xs">
          <div className="truncate">
          <span>{Date()}</span>

          <span className="cpu-info">
            {" "}
            | CPU RAM:{" "}
            {ramInfo ? (
              <span>
                {" "}
                <span className="text-green-800 dark:text-green-400">
                  {(ramInfo[1] / 1024).toFixed(2)} GB
                </span>
                /
                <span className="text-blue-500 dark:text-blue-400">
                  {(ramInfo[0] / 1024).toFixed(2)} GB
                </span>
              </span>
            ) : (
              <span>...</span>
            )}
          </span>
          <OsInfo />
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <a
              href={`mailto:${FEEDBACK_EMAIL}`}
              onClick={(e) => { e.preventDefault(); void openFeedbackEmail(); }}
              title={`Email ${FEEDBACK_EMAIL}`}
              className="text-blue-600 dark:text-blue-400 hover:underline"
            >
              Request feature / Report a bug
            </a>
            <a
              href="https://x.com/withbriefs"
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternal("https://x.com/withbriefs");
              }}
              title="Follow on X (x.com/withbriefs)"
              aria-label="X"
              className="inline-flex items-center justify-center text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white transition-colors"
            >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
            </a>
            <a
              href="https://linkedin.com/company/withbriefs"
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternal("https://linkedin.com/company/withbriefs");
              }}
              title="Follow on LinkedIn (linkedin.com/company/withbriefs)"
              aria-label="LinkedIn"
              className="inline-flex items-center justify-center text-neutral-600 dark:text-neutral-400 hover:text-[#0A66C2] dark:hover:text-[#60a5fa] transition-colors"
            >
              <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current" aria-hidden="true">
                <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
              </svg>
            </a>
          </div>
        </div>
        )}
      </div>)}
    </div>
    </>
  );
};

export default BottomDocker;
