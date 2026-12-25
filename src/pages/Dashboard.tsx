// Dashboard.tsx
import { lazy, Suspense, useState, useEffect, useRef, useCallback, useMemo, startTransition } from "react";
import type { FindHideHistoryHandle, FindStatus } from "../components/video/FindHideTool";
const FindHideTool = lazy(() => import("../components/video/FindHideTool"));
import {
  cancelFaceMatchingDownload,
  cancelFind,
  cancelFindSensitive,
  coversFor,
  downloadFaceMatching,
  faceMatchingStatus,
  findEverywhere,
  findSensitiveEverywhere,
  outlineKind,
  PII_FIND_STEP,
  type FaceMatchingStatus,
  type HideEffect,
  type HideShape,
  type OutlineKind,
  type RedactProgressEvent,
  type SensitiveFindingSummary,
  type SensitiveScanOptions,
} from "../utils/objectFind";
// What motion tracking can make follow a subject.
type TrackKind = "text" | "image" | "blur" | "pip" | "adjustment";
import WebcamBubbleMarker from "../components/video/WebcamBubbleMarker";
import type { BubbleRegion } from "../utils/webcamBubble";
import { removeBackground } from "../utils/backgroundRemoval";
import { BLUR_DEFAULT, cutoutBackgroundFromPref } from "../utils/cutoutBackground";
import { VIDEO_CHANNEL, silencedBySolo, useMixerSession } from "../utils/mixerState";
import { ToolPanelHostContext, ToolPanelOpenContext } from "../components/docker/ToolPanelHost";
import CaptionOverlayLayer from "../components/video/CaptionOverlayLayer";
import { buildCaptionLines } from "../utils/captions";
import { cancelCaptionJob, dismissCaptionJob, useCaptionJob } from "../utils/captionJobStore";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { ask, open as openFileDialog, message as showMessageDialog } from "@tauri-apps/plugin-dialog";
import MoveCopyMenu, { FileTransferOptions, FileTransferRequest } from "../components/docker/MoveCopyMenu";
import type { PopoverAnchor } from "../hooks/useClampedPopoverPosition";
import BottomDocker, { OPEN_RECORD_MODAL_EVENT, SHOW_DOCKER_EVENT } from "../components/BottomDocker";
import { listen } from '@tauri-apps/api/event';
import { CaptureCapabilities, WindowInfo } from "../Types";
import { WebviewWindow, getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { useAnnotationController } from '../hooks/useAnnotationController';
import { syncInteractiveResourceBudget } from '../utils/concurrencyLimiter';
import { useMediaAssetResolvers } from '../hooks/useMediaAssetResolvers';
import { useDashboardSystemListeners } from '../hooks/useDashboardSystemListeners';
import { useHomeCreationIndexes } from '../hooks/useHomeCreationIndexes';
import { useRecordingController, type ActiveRecordingMeta } from '../hooks/useRecordingController';
import { describeShortcutFailures, onGlobalShortcut, onShortcutFailures, type ShortcutAction } from '../services/globalShortcuts';
import { formatFileName, stripProjectExtension, truncateFileName } from "../utils/Formater";
import { useMediaDurations } from "../hooks/useMediaDurations";
import {
  canMoveFolder,
  folderMatchesQuery,
  getPinnedFolders,
  getSidebarViewMode,
  movedFolderKey,
  orderFolders,
  pinRank,
  repathFolderKey,
  repathPinnedFolders,
  getFolderSorts,
  type FolderSortMap,
  getSidebarCollapsed,
  getSidebarWidth,
  saveSidebarCollapsed,
  saveSidebarWidth,
  SIDEBAR_RAIL_W,
  type SidebarMode,
  type SidebarViewMode,
} from "../utils/sidebarFolders";
import { FileNameText, SidebarRail, SidebarResizeHandle } from "../components/SidebarResize";
import type { EditTimeline, VideoPlayerHandle } from "../components/VideoPlayer";
const VideoPlayer = lazy(() => import("../components/VideoPlayer"));
import EditorMenuBar from "../components/editor/EditorMenuBar";
import { EditorProvider, EditorStudioShell, useEditorController } from "../editor";
const StudioLeftRail = lazy(() => import("../editor/studio/StudioLeftRail"));
const StudioRightInspector = lazy(() => import("../editor/studio/StudioRightInspector"));
import {
  CLIP_PREVIEW_CONFORM_EVENT,
  type ClipPreviewConformEventDetail,
} from "../utils/playableVideo";
import { seekTimeline, timelineTime } from "../utils/timelineTransport";
import { chapterAtOutputTime, outputChapters } from "../utils/videoChapters";
import useVideoEditStore from "../hooks/useVideoEditStore";
import useImageEditStore from "../hooks/useImageEditStore";
const VideoOverlayLayer = lazy(() => import("../components/video/VideoOverlayLayer"));
const PipOverlayLayer = lazy(() => import("../components/video/PipOverlayLayer"));
import { setMasterBus } from "../utils/mixerGraph";
import { isNeutralMaster } from "../utils/masterBus";
const AudioOnlyStage = lazy(() => import("../components/video/AudioOnlyStage"));
const ClipCropOverlay = lazy(() => import("../components/video/ClipCropOverlay"));
import type { BulkConversionSummary } from "../components/BulkConversionDialog";
const ConversionDialog = lazy(() => import("../components/ConversionDialog"));
const CompressionDialog = lazy(() => import("../components/CompressionDialog"));
const FixForSharingDialog = lazy(() => import("../components/FixForSharingDialog"));
const BulkConversionDialog = lazy(() => import("../components/BulkConversionDialog"));
const PdfAnnotator = lazy(() => import("../components/PdfAnnotator"));
const ImageEditor = lazy(() => import("../components/ImageEditor"));
const ImageFolderGallery = lazy(() => import("../components/ImageFolderGallery"));
const VideoFolderGallery = lazy(() => import("../components/VideoFolderGallery"));
const PdfFolderGallery = lazy(() => import("../components/PdfFolderGallery"));
const DocumentFolderGallery = lazy(() => import("../components/DocumentFolderGallery"));
import type { BoardScreen } from "../components/board/BoardWorkspace";
const BoardWorkspace = lazy(() => import("../components/board/BoardWorkspace"));
import type { BoardEditorHandle } from "../components/board/BoardEditor";
import { createEmptyBoardDocument, createDefaultBoardImage } from "../utils/boardTypes";
import type { DocsScreen } from "../components/docs/DocsWorkspace";
const DocsWorkspace = lazy(() => import("../components/docs/DocsWorkspace"));
import { ItemLinksProvider } from "../contexts/ItemLinksContext";
import LinksControl from "../components/links/LinksControl";
import { fileRef, normalizePath, type ItemRef } from "../utils/itemLinks";
import type { WhiteboardScreen } from "../components/whiteboard/WhiteboardWorkspace";
const WhiteboardWorkspace = lazy(() => import("../components/whiteboard/WhiteboardWorkspace"));
const VideoEditorHome = lazy(() => import("../components/video/VideoEditorHome"));
import VideoToDocJobChip from "../components/video/VideoToDocJobChip";
import {
  clearActiveRecordingSession,
  getActiveRecordingSession,
  setActiveRecordingSession,
  updateActiveRecordingSession,
  useActiveRecordingSession,
} from "../utils/activeRecordingCoordinator";
import HomeWorkspace from "../components/HomeWorkspace";
import GlobalCommandPalette, { type GlobalCommandAction } from "../components/GlobalCommandPalette";
import { useShortcutDisplay } from "../hooks/useShortcuts";
import SidebarFileTree, { SidebarSkeleton } from "../components/sidebar/SidebarFileTree";
import SidebarHeader from "../components/sidebar/SidebarHeader";
import { FILE_CATEGORY_TABS } from "../components/sidebar/categoryTabs";
const TidyLibraryDialog = lazy(() => import("../components/video/TidyLibraryDialog"));
import { folderCollapse } from "../components/sidebar/folderCollapse";
import { useStableCallbacks } from "../hooks/useStableCallbacks";
import { FileEntry, GALLERY_CATEGORIES, SidebarTab, TrashEntry } from "../utils/libraryEntries";
import { setEditorIntent, type EditorIntent } from "../utils/editorIntent";
import type { NewVideoProjectRequest } from "../components/video/NewVideoProjectDialog";
const NewVideoProjectDialog = lazy(() => import("../components/video/NewVideoProjectDialog"));
import ProjectPrepOverlay from "../components/video/ProjectPrepOverlay";
import { endPrep, getPrep, setWarm, startPrep, updatePrep } from "../utils/projectPrep";
import { Clip, createProjectState, isImageClipPath, isVideoProjectPath } from "../utils/videoEditTypes";
import { hasVideoEdits } from "../utils/videoLibraryMeta";
import {
  getPlayheadOutputTime,
  setPlayheadOutputTime,
  setPlayheadSourceTime,
  usePlayheadOutputTime,
} from "../utils/playheadStore";

// Isolates 4Hz output-time re-renders inside the VideoPlayer overlay subtree instead of Dashboard.
const PlayheadOutputConsumer: React.FC<{ children: (currentOutputTime: number) => React.ReactNode }> = ({ children }) => {
  const currentOutputTime = usePlayheadOutputTime();
  return <>{children(currentOutputTime)}</>;
};
import PhonePreviewLayer from "../components/video/PhonePreviewLayer";
import SplitArrangeBar from "../components/video/SplitArrangeBar";
import { usePhonePreview } from "../hooks/usePhonePreview";
import { splitGroupMembers } from "../utils/splitGroups";
const AdjustmentLayersLayer = lazy(() => import("../components/video/AdjustmentLayersLayer"));
const StageLayer = lazy(() => import("../components/video/StageLayer"));
import TrackTargetPicker, { type TrackPickerOptions } from "../components/video/TrackTargetPicker";
import MotionTrackCanvasOverlay from "../components/video/MotionTrackCanvasOverlay";
import ExportQueueChip from "../components/docker/ExportQueueChip";
import {
  type Box as TrackBox,
  bakeTrackToOverlay,
  cancelTracking,
  pickTrackColor,
  sampleTrackAt,
  trackObject,
  trackOverlay,
} from "../utils/motionTracking";
import { type ExportJob, installGlobalCloseGuard, onJobFinished } from "../utils/exportQueue";
import { addCloseGuard, addReleaseBlocker, installCloseGuards, quitApp } from "../utils/closeGuards";
import { heldItemsFor, isTimelineMarker } from "../utils/timelineClipboard";
const SharePanel = lazy(() => import("../components/video/SharePanel"));
import { loadWorkspace, saveWorkspace } from "../utils/sessionRestore";
import { useGradeLut } from "../utils/gradeLuts";
import { clipOutputDuration, outputOffsetToSource, sourceToOutputOffset } from "../utils/clipTiming";
import { type OverlayKeyframe, keyframeStateAt } from "../utils/keyframes";
import TransitionPreviewLayer from "../components/video/TransitionPreviewLayer";
import EdgeTransitionPreviewLayer from "../components/video/EdgeTransitionPreviewLayer";
import ClipFxLayer from "../components/video/ClipFxLayer";
import { forgetTimelineBootstrap } from "../components/docker/timelineHelpers";
import ClipHandoffLayer, { ClipHandoffApi } from "../components/video/ClipHandoffLayer";
import ReframePreviewLayer from "../components/video/ReframePreviewLayer";
import PointerLayer from "../components/video/PointerLayer";
import KeystrokeLayer from "../components/video/KeystrokeLayer";
import ScreenBackdropLayer from "../components/video/ScreenBackdropLayer";
import { useClipRecordings } from "../hooks/useClipRecordings";
import { pointerStyleOf } from "../utils/pointerTrack";
import { buildKeyChips, keystrokeStyleOf } from "../utils/keystrokes";
import { screenContentRect } from "../utils/screenStyle";
import ErrorBoundary from "../components/ErrorBoundary";
import type { SettingsInitialTarget } from "../components/Modals/SettingsModal";
const SettingsModal = lazy(() => import("../components/Modals/SettingsModal"));
const PhoneCameraModal = lazy(() => import("../components/Modals/PhoneCameraModal"));
import { PhoneTransferHost } from "../components/Modals/PhoneTransferModal";
import {
  broadcastToPhones,
  IncomingStatus,
  onPhoneClip,
  onPhoneRemote,
  onPhoneTimelineFile,
  PhoneRemoteCommand,
  openPhoneTransfer,
  reportPhonePlacement,
  setPhoneTimeline,
} from "../services/phoneTransfer";
import PhoneIncomingTray from "../components/PhoneIncomingTray";
import UsbPhoneTray from "../components/UsbPhoneTray";
import { UsbImportHost } from "../components/Modals/UsbImportModal";
const FileInfoModal = lazy(() => import("../components/Modals/FileInfoModal"));
import { PresentationLiveBar } from "../components/PresentationControls";
import { getPresentationState } from "../services/presentation";
import { SnipResult, startSnip } from "../services/snip";
import {
  getPhoneCameraState,
  listenForPhoneCamera,
  PHONE_CAMERA_DEVICE,
  subscribePhoneCamera,
  type PhoneCaptureHandle,
} from "../services/phoneCamera";
import Toast from "../components/custom/Toast";
import { copyImageUrlToClipboard } from "../utils/imageClipboard";
import PhoneShelf, { dropOnPhone, phoneDropAt, phonesPaired } from "../components/PhoneShelf";
import { PhonesHubHost } from "../components/PhonesHub";
import UpdateBanner from "../components/custom/UpdateBanner";
import FfmpegSetupBanner from "../components/custom/FfmpegSetupBanner";
import RecordingRecoveryBanner from "../components/custom/RecordingRecoveryBanner";
import TelemetryNotice from "../components/custom/TelemetryNotice";
import { trackWorkspaceOpened } from "../utils/telemetry";
import type { RecordingStatus } from "../utils/recordingStatus";
import { AppSettings, loadSettings, saveSettings, updateSettings } from "../utils/appSettings";
import { FileCategory, FILE_CATEGORY_EXTENSIONS, getFileCategory, getFileExtension } from "../utils/fileCategory";
import {
  togglePin,
  recordFileOpened,
  repathFile,
  forgetFile,
  recordExternalFile,
} from "../utils/homeScreenFiles";
import { type HomeItem } from "../utils/homeLibraryItems";
const OPENABLE_DOC_EXTENSIONS = ["docx", "md", "markdown", "txt"];
const isOpenableDocument = (fileName: string): boolean =>
  OPENABLE_DOC_EXTENSIONS.includes(fileName.split(".").pop()?.toLowerCase() ?? "");
const OPENABLE_PRESENTATION_EXTENSIONS = ["pptx", "ppt"];
const isOpenablePresentation = (fileName: string): boolean =>
  OPENABLE_PRESENTATION_EXTENSIONS.includes(fileName.split(".").pop()?.toLowerCase() ?? "");
import {
  getResumeTime,
  recordPlaybackPosition,
  clearPlaybackPosition,
  flushPlaybackPositions,
  getLastOpenedFile,
  recordLastOpenedFile,
  forgetLastOpenedFile,
  repathPlaybackState,
  forgetPlaybackState,
} from "../utils/playbackResume";
import {
  IoDocumentText,
  IoChevronBack,
  IoClose,
  IoArrowUndoOutline,
  IoFolderOutline,
  IoOptionsOutline,
  IoLocateOutline,
  IoDocumentTextOutline,
  IoGitNetworkOutline,
  IoMapOutline,
  IoImagesOutline,
  IoFolderOpenOutline,
  IoRadioButtonOn,
  IoStopCircleOutline,
  IoPauseCircleOutline,
  IoPlayCircleOutline,
  IoCameraOutline,
  IoCutOutline,
  IoBrushOutline,
  IoShieldCheckmarkOutline,
  IoScanOutline,
  IoPhonePortraitOutline,
  IoSettingsOutline,
  IoHomeOutline,
  IoFilmOutline,
} from "react-icons/io5";
import { MdOutlineDescription } from "react-icons/md";
const appWindow = getCurrentWebviewWindow()


// The sidebar's active tab is either a real file category or the Trash view — the latter isn't
// a FileCategory (getFileCategory never returns it; it's a distinct data source, not an
// extension-based filter over `files`), so it gets its own type rather than being folded in.

// Filters shown in the native "open file" dialog — same extensions the sidebar already
// understands, so anything pickable there is guaranteed playable/viewable here too.
const OPEN_FILE_DIALOG_FILTERS = [
  { name: "All supported files", extensions: Object.values(FILE_CATEGORY_EXTENSIONS).flat() },
  { name: "Presentation (PowerPoint)", extensions: ["pptx", "ppt"] },
  { name: "Video", extensions: FILE_CATEGORY_EXTENSIONS.video },
  { name: "Audio", extensions: FILE_CATEGORY_EXTENSIONS.audio },
  { name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image },
  { name: "PDF", extensions: FILE_CATEGORY_EXTENSIONS.pdf },
  { name: "Document", extensions: ["docx", "md", "txt"] },
];

// Every system-wide shortcut is registered by Rust (src-tauri/src/services/shortcuts.rs, which
// holds the key combinations) and arrives here as a `global-shortcut` action - see the dispatcher
// effect below. The constants that remain are for labels shown to the user.


const toggleOverlayVisibility = async () => {
  const overlayWindow = await WebviewWindow.getByLabel('recording-overlay');
  if (!overlayWindow) return;
  if (await overlayWindow.isVisible()) {
    await invoke("set_recording_overlay_capture_excluded", { excluded: false }).catch(() => {});
    await overlayWindow.hide();
  } else {
    await overlayWindow.show();
    await invoke("set_recording_overlay_capture_excluded", {
      excluded: loadSettings().hideRecordingOverlayFromCapture,
    }).catch(() => {});
  }
};

// The record shortcut (Ctrl+Shift+R, "record-toggle") starts a full-screen recording with the
// current setup when not recording, or stops the one in progress - a single toggle rather than two
// bindings. It deliberately skips EnhancedScreenOptions' target picker (screen_size is always
// "fullscreen"), since the whole point of a global shortcut is starting without switching to this
// window first.

// Whether a format from the bottom bar can carry this record type - a format picked while on
// "mic only" (mp3) must not be handed to a screen recording started from the tray.
const formatSuitsRecordType = (ext: string, recordType: string): boolean =>
	recordType === 'a' ? ['mp3', 'wav', 'aac', 'wma'].includes(ext) : ['mp4', 'mkv', 'mov', 'webm', 'avi'].includes(ext);


interface FileMap {
    [folder: string]: FileEntry[]
}

// The Video Editor tool's two states - its landing screen (pick a video), and "a video picked
// there is now open in the editor". See videoEditorScreen's own doc comment below for why the
// second carries no payload of its own.
type VideoEditorScreen = { mode: "home" } | { mode: "editing" };

const Dashboard = () => {
  const [message, setMessage] = useState<string>("");
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingStartTime, setRecordingStartTime] = useState<number | null>(null);
  // Pause/resume timing model: elapsed time is (now or, while paused, the moment it paused) minus
  // recordingStartTime minus every millisecond already spent paused so far. pausedAccumulatedMs
  // only changes at a pause->resume transition (not every tick), so unlike recordingStartTime this
  // is cheap to keep as ordinary state - ActiveRecordingState/RecordingOverlayWindow both need it
  // as a prop/event field to compute their own ticking display, since each runs its own timer.
  const [isPaused, setIsPaused] = useState<boolean>(false);
  // Live Screen <-> Camera cutting for the recording in progress. canSwitchView: the recording has
  // a second (camera) file to cut to - a separately recorded webcam or the phone camera. The
  // current view is owned here, so the hotkey, the recording bar's buttons and the overlay
  // window's buttons all act on one state (see switchView).
  const [canSwitchView, setCanSwitchView] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'screen' | 'camera'>('screen');
  const [activeAudioLabel, setActiveAudioLabel] = useState<string | null>(null);
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const [markerCount, setMarkerCount] = useState<number>(0);
  const autoAttachedStemsRef = useRef<Set<string>>(new Set());
  const activeRecMetaRef = useRef<ActiveRecordingMeta | null>(null);
  const kbd = useShortcutDisplay();
  const [pauseStartedAt, setPauseStartedAt] = useState<number | null>(null);
  const [pausedAccumulatedMs, setPausedAccumulatedMs] = useState<number>(0);
  const [error, setError] = useState<string>("");
  const [fileName, setFileName] = useState(
    () => loadSettings().defaultFileNamePrefix + "_" + new Date().toLocaleDateString().replace(/\//g, "_")
  );
  const [fileExt, setFileExt] = useState(() => loadSettings().defaultFileExt);
  const [recordType, setRecordType] = useState(() => loadSettings().defaultRecordType);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showRecordingDocker, setShowRecordingDocker] = useState<boolean>(() => loadSettings().showRecordingDocker);
  const [showRecordingPanelButtons, setShowRecordingPanelButtons] = useState<boolean>(() => loadSettings().showRecordingPanelButtons);
  const [showDockerStatusBar, setShowDockerStatusBar] = useState<boolean>(() => loadSettings().showDockerStatusBar);

  // The main window is created hidden (tauri.conf.json's "visible": false on the main window
  // entry) specifically so this can show it only once there's real, already-painted UI behind it
  // to reveal - showing it immediately on native window creation (the default) meant the window
  // appeared before WebView2 had finished loading/painting the bundled app, showing its own blank
  // default background (black) for a beat first. A hidden window's webview still loads and paints
  // normally in the background, so by the time this effect fires (useEffect intentionally, not
  // useLayoutEffect - it's deferred until *after* the browser has actually painted this render),
  // there's already a fully rendered frame ready to reveal instantly instead of a flash of black.
  // Scoped correctly to only the main window: Dashboard only ever mounts on the "/" route (see
  // App.tsx's router), never in the recording-overlay/screenshot-overlay/annotation-overlay
  // windows, which manage their own visibility entirely separately.
  //
  // Not revealed when Rust rebuilt this window hidden to run a recording that needs a page (the
  // phone camera - services/main_window.rs). If asking fails, reveal anyway.
  useEffect(() => {
    let cancelled = false;
    let fallbackTimer: number | undefined;
    const revealWindow = (): void => {
      appWindow.show().catch((err) => console.error("Failed to show main window:", err));
      appWindow.setFocus().catch((err) => console.error("Failed to focus main window:", err));
    };
    void invoke<boolean>("main_window_should_reveal")
      .catch(() => true)
      .then((reveal) => {
        if (cancelled || !reveal) return;
        revealWindow();
        // Safety net: showing an already-visible window is a harmless no-op, so retrying shortly
        // after is free insurance against this specific call failing/never resolving for some
        // reason - a bug in this effect must never be able to leave the user with an app that
        // looks like it silently failed to launch (permanently hidden behind nothing).
        fallbackTimer = window.setTimeout(revealWindow, 1500);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
    };
  }, []);
  // Tag the main window's root element so CSS paints an opaque theme-matched background only on
  // the main window (never on transparent recording/annotation overlays), sync WebView2's native
  // background brush with the active theme, and pause CSS transitions/backdrop-filters briefly
  // during OS maximize/restore resizes so Windows doesn't show a gray flash or scrambled frame.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.mainWindow = "true";
    void invoke("set_main_window_background", { dark: root.classList.contains("dark") }).catch(() => {});

    let settleTimer: number | undefined;
    const onResize = () => {
      document.body.classList.add("window-resizing");
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        document.body.classList.remove("window-resizing");
      }, 180);
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.removeEventListener("resize", onResize);
      window.clearTimeout(settleTimer);
      document.body.classList.remove("window-resizing");
      delete root.dataset.mainWindow;
    };
  }, []);
  // Presentation mode for the PDF viewer: hides the sidebar and BottomDocker (not just the PDF's
  // own toolbar, which PdfAnnotator hides itself) and puts the actual OS window into fullscreen,
  // so it reads as a real presentation rather than just a bigger PDF pane with app chrome still
  // visible around it.
  const [isPdfFullscreen, setIsPdfFullscreen] = useState<boolean>(false);
  const [isWhiteboardPresenting, setIsWhiteboardPresenting] = useState<boolean>(false);
  const whiteboardEnteredFullscreenRef = useRef<boolean>(false);
  const isWorkspaceFullscreen = isPdfFullscreen || isWhiteboardPresenting;
  const [audioDevice, setAudioDevice] = useState("");
  const [videoDevices, setVideoDevices] = useState<string[]>([]);
  const [selectScreen, setSelectScreen] = useState(false);
  const [selectedScreen, setSelectedScreen] = useState("");
  const [screenSize, setScreenSize] = useState("fullscreen");
  // The webcam bubble's look, remembered between launches - see AppSettings.cameraOverlayShape.
  const [overlayShape, setOverlayShape] = useState(() => loadSettings().cameraOverlayShape);
  const [overlayPosition, setOverlayPosition] = useState(() => loadSettings().cameraOverlayPosition);
  const [overlaySize, setOverlaySize] = useState(() => loadSettings().cameraOverlaySize);
  // Phone-as-camera (see src/services/phoneCamera.ts). Only the connected flag lives in React
  // state here - the stream itself is held by the service singleton, because the pairing modal,
  // the overlay preview and the recorder below all need the same one.
  const [showPhoneCamera, setShowPhoneCamera] = useState(false);
  const [isPhoneCameraConnected, setIsPhoneCameraConnected] = useState(false);
  // The in-flight phone recording, if any. A ref rather than state: handleStopRecording has to
  // read it synchronously, and nothing renders from it.
  const phoneCaptureRef = useRef<PhoneCaptureHandle | null>(null);
  // Active recording owned by a scoped presenter (e.g. Whiteboard Presentation Mode) so the main
  // bottom bar and global hotkeys reflect it live and delegate Stop/Pause cleanly without colliding.
  const activeRecordingSession = useActiveRecordingSession();
  const externalRecordingSession = activeRecordingSession && activeRecordingSession.owner !== "main" ? activeRecordingSession : null;

  useEffect(
    () => subscribePhoneCamera((s) => setIsPhoneCameraConnected(s.status === "live")),
    []
  );

  // WASAPI loopback ("what you hear") capture, Windows-only - see start_recording's handling of
  // FormData.include_system_audio and services/loopback_audio.rs for why this exists (dshow alone
  // can't capture system audio on a machine with no Stereo Mix-equivalent device). Only
  // meaningful for the screen-capture record types (sva/sa/s); RecordingDocker only shows the
  // toggle for those.
  const [includeSystemAudio, setIncludeSystemAudio] = useState<boolean>(() => loadSettings().defaultIncludeSystemAudio);
  // Opt-in, off by default every session (this is a new, less-proven capture path, so it shouldn't
  // silently carry forward as someone's default). Held in the settings so the Rust-built start
  // request sees it, but settings_store.rs drops it at every launch - see SESSION_ONLY_KEYS.
  // When on (and exactly one camera is selected - see start_recording's own doc comment on why
  // more than one isn't supported), recording_with_output_sva writes the webcam as its own
  // second, uncomposited file alongside the main recording instead of baking it into a single
  // overlay - lets the editor's new PiP layer reposition/resize/reshape it after the fact, which
  // baked-in footage never could be. Recording with this off is byte-for-byte the same as before
  // this feature existed.
  const [separateWebcamCapture, setSeparateWebcamCapture] = useState<boolean>(() => loadSettings().separateWebcamCapture);
  // Opt-in, off by default every session (session-only, same reasoning as separateWebcamCapture
  // above - a new, less-proven capture path). When on, start_recording installs a Windows mouse
  // hook (services/click_tracker.rs) for the duration of the recording and writes every click's
  // time+position to a "<name>.clicks.json" sidecar - the editor's own "auto zoom on click" tool
  // reads this back to suggest where to punch in. Recording with this off starts no hook at all.
  const [trackClicks, setTrackClicks] = useState<boolean>(() => loadSettings().trackClicks);
  // Max output width for screen-capture record types - null means "use the backend's own default"
  // (1920px, see FormData.resolution_width's own doc comment on the Rust side), so a caller that
  // never touches this control gets byte-for-byte the same recording as before it existed. The
  // "Native" option is represented as a very large number rather than a separate flag - see the
  // same doc comment for why that needs no special-casing on either side.
  const [resolutionWidth, setResolutionWidth] = useState<number | null>(() => loadSettings().defaultResolutionWidth);
  // Target capture framerate for screen-capture record types - null means "use the backend's own
  // per-mode default" (60 for sva, 30 for sa/s), same "untouched control changes nothing" reasoning
  // as resolutionWidth above.
  const [framerate, setFramerate] = useState<number | null>(() => loadSettings().defaultFramerate);
  const [windowTitles, setWindowTitles] = useState<WindowInfo[]>([]);
  // Whether a picked window is captured on its own (covered or not) - asked once; until it
  // answers, the cautious answer (it isn't) keeps the bring-it-forward steps in place.
  const captureCapsRef = useRef<CaptureCapabilities>({ window_isolated: false });
  useEffect(() => {
    invoke<CaptureCapabilities>('get_capture_capabilities')
      .then((caps) => { captureCapsRef.current = caps; })
      .catch((err) => console.error('Failed to read capture capabilities:', err));
  }, []);
  const [isMonitoring, setIsMonitoring] = useState<boolean>(false);
  const [showFileList, setShowFileList] = useState<boolean>(false);
  const [sidebarContentReady, setSidebarContentReady] = useState<boolean>(false);
  const [isLoadingFiles, setIsLoadingFiles] = useState<boolean>(true);
  const [isLoadingTrash, setIsLoadingTrash] = useState<boolean>(false);
  const [files, setFiles] = useState<FileMap>({});
  const [activeFileCategory, setActiveFileCategory] = useState<SidebarTab>("video");
  const [trashItems, setTrashItems] = useState<TrashEntry[]>([]);

  useEffect(() => {
    if (!showFileList) {
      setSidebarContentReady(false);
      return;
    }
    const raf = requestAnimationFrame(() => {
      startTransition(() => setSidebarContentReady(true));
    });
    return () => cancelAnimationFrame(raf);
  }, [showFileList]);
  // Sidebar file-list search - filters the active category's files (and trash) by name, case-
  // insensitive substring match. Kept as a single query shared across every tab/trash rather than
  // per-tab state, same as a normal file explorer's search box.
  const [fileSearchQuery, setFileSearchQuery] = useState<string>("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  // Which Board screen (if any) is showing in the main content pane - null means Board mode is
  // off entirely (showing the normal selectedFile/home content instead). See handleOpenBoard.
  const [boardScreen, setBoardScreen] = useState<BoardScreen | null>(null);
  // Imperative handle onto whichever BoardEditor is currently mounted (see BoardEditorHandle) -
  // lets the sidebar's "Add to board" menu item and bulk action bar reach into it and reuse its
  // image-import pipeline, the same way videoPlayerRef lets the sidebar reach into VideoPlayer.
  // null whenever boardScreen isn't in "editor" mode (BoardWorkspace renders BoardHome instead,
  // which never attaches anything to this ref).
  const boardEditorRef = useRef<BoardEditorHandle>(null);
  // Which Docs screen (if any) is showing in the main content pane - same null-means-off pattern
  // as boardScreen. See handleOpenDocs.
  const [docsScreen, setDocsScreen] = useState<DocsScreen | null>(null);
  // Which Whiteboard screen (if any) is showing in the main content pane - same null-means-off
  // pattern as boardScreen/docsScreen. See handleOpenWhiteboard.
  const [whiteboardScreen, setWhiteboardScreen] = useState<WhiteboardScreen | null>(null);
  // Which Video Editor screen (if any) is active - same null-means-off pattern as the tool
  // screens above, but with one deliberate difference: "editing" renders nothing of its own. The
  // video editor has always been "an open video in VideoPlayer + FileToolsDocker's video tools",
  // so this state's only job in that mode is to remember that the user got here through the Video
  // Editor tool rather than by clicking a file - which is what keeps the docker's Video Editor
  // icon lit and gives the open video a "Back to video editor" way out. See
  // components/video/VideoEditorHome.tsx's own doc comment.
  const [videoEditorScreen, setVideoEditorScreen] = useState<VideoEditorScreen | null>(null);
  // On the Video Editor's home, a video dragged in from outside opens for editing instead of
  // being imported (VideoEditorHome shows where to drop it, and opens it set up for whatever
  // starter it was asking for).
  const videoEditorHomeRef = useRef(false);
  videoEditorHomeRef.current = videoEditorScreen?.mode === "home";
  const [editorHomeDrag, setEditorHomeDrag] = useState(false);
  const [editorHomeDrop, setEditorHomeDrop] = useState<{ paths: string[]; at: number } | null>(null);
  // "Link notes" flyout inside a file's 3-dot menu when 2+ docs are already linked to it - same
  // expand-in-place pattern the old "Move to" flyout used.
  const [linkDocsMenuOpenFor, setLinkDocsMenuOpenFor] = useState<string | null>(null);
  // Spins the sidebar's manual refresh icon while a refresh is in flight — see handleRefreshFiles.
  const [isRefreshingFiles, setIsRefreshingFiles] = useState<boolean>(false);
  const [renamingFile, setRenamingFile] = useState<string | null>(null);
  // Which surface owns the inline rename field. The sidebar row and the folder gallery tile both
  // show the same file, so keying the field off renamingFile alone mounted two autoFocus inputs:
  // the second stole focus, the first blurred and committed the untouched name straight away.
  const [renameInGallery, setRenameInGallery] = useState<boolean>(false);
  // Folder relative-path (see FileMap's keys) whose inline "new folder" input is active, or null
  // if none is. "" means creating a top-level folder directly under Briefcast.
  const [creatingFolderIn, setCreatingFolderIn] = useState<string | null>(null);
  const [newFolderValue, setNewFolderValue] = useState<string>("");
  // Which folders are collapsed lives in the sidebar tree's own store (folderCollapse.ts).
  // Sidebar declutter/ordering controls for the active category's file list - both in-memory
  // only, same lifetime as collapsedFolders above. Hiding empty folders only affects folders with
  // zero files in the *active* category (the "No {category} files" ones) — it never hides a
  // folder while searching (isFolderEmpty-style filtering already takes over then) and the root
  // is never eligible to be hidden.
  const [hideEmptyFolders, setHideEmptyFolders] = useState<boolean>(false);
  // Folders pinned to the top of the sidebar (a work folder kept in reach while editing) and the
  // list/grid choice - both remembered across restarts, see utils/sidebarFolders.ts.
  const [pinnedFolders, setPinnedFolders] = useState<string[]>(() => getPinnedFolders());
  const [sidebarViewMode, setSidebarViewMode] = useState<SidebarViewMode>(() => getSidebarViewMode());
  // The sidebar's width, dragged by its right edge (SidebarResizeHandle below) and kept across
  // launches - one for browsing, one for editing (sidebarFolders.ts) - or folded to its icon rail.
  const [sidebarWidths, setSidebarWidths] = useState<Record<SidebarMode, number>>(() => ({ browsing: getSidebarWidth("browsing"), editing: getSidebarWidth("editing") }));
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => getSidebarCollapsed());
  const setSidebarFolded = (collapsed: boolean) => {
    setSidebarCollapsed(collapsed);
    saveSidebarCollapsed(collapsed);
  };
  const sidebarRef = useRef<HTMLDivElement>(null);
  const [resizingSidebar, setResizingSidebar] = useState(false);
  const [fileSortMode, setFileSortMode] = useState<"name-asc" | "name-desc" | "type">("name-asc");
  const [folderSorts, setFolderSorts] = useState<FolderSortMap>(() => getFolderSorts());
  const sortFileList = (fileList: FileEntry[], folder: string): FileEntry[] => {
    const sorted = [...fileList];
    const folderSort = folderSorts[folder];
    if (folderSort) {
      const dir = folderSort === "date-desc" ? -1 : 1;
      sorted.sort((a, b) => dir * ((a.modified ?? 0) - (b.modified ?? 0)) || a.name.localeCompare(b.name));
      return sorted;
    }
    if (fileSortMode === "name-desc") sorted.sort((a, b) => b.name.localeCompare(a.name));
    else if (fileSortMode === "type") {
      sorted.sort((a, b) => {
        const extA = a.name.split(".").pop()?.toLowerCase() ?? "";
        const extB = b.name.split(".").pop()?.toLowerCase() ?? "";
        return extA.localeCompare(extB) || a.name.localeCompare(b.name);
      });
    } else sorted.sort((a, b) => a.name.localeCompare(b.name));
    return sorted;
  };
  // Drag-and-drop move: the file(s) currently being dragged (more than one if the dragged file
  // was part of the active multi-selection below), and whichever folder header the pointer is
  // presently over (for the drop-target highlight). Both null outside a drag gesture.
  const [draggingFiles, setDraggingFiles] = useState<FileEntry[] | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  // A folder header being dragged (to move the whole folder) and the "Move folder to…" popover.
  const [draggingFolder, setDraggingFolder] = useState<string | null>(null);
  // Where the user was before a folder gallery took over the main pane (an open video being edited,
  // a board, a document...), so the gallery can offer a one-click way back. `restore` closes over
  // what was on screen at that moment.
  const [returnPoint, setReturnPoint] = useState<{ label: string; restore: () => void } | null>(null);
  const [folderMoveMenu, setFolderMoveMenu] = useState<{ folder: string; anchor: { left: number; top: number } } | null>(null);
  // Sidebar-file-to-timeline dragging runs on plain pointer events, not the native HTML5 drag-and-
  // drop API (draggable/onDragStart/onDrop) that the folder-move feature above uses - the same
  // root cause as the external Explorer-drag investigation turned out to be broader than just
  // "cross-window drags": this app's window has a native OS-level drop-target hook registered
  // (needed for onFileDropEvent, the only way to get real filesystem paths out of an external
  // drop at all), and that hook appears to take over drag handling for the whole webview, not just
  // drags that cross a window boundary - confirmed by this exact pattern (native DnD -> plain
  // pointer events) being what got clip-reordering inside the timeline itself working earlier.
  // The click-vs-drag threshold mirrors VideoTimelineDocker's own clip-drag handling: a plain tap
  // still opens/plays the file, it only becomes a drag once the pointer moves a few px.
  const SIDEBAR_DRAG_THRESHOLD_PX = 5;
  const sidebarDragRef = useRef<{
    file: FileEntry;
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    isDragging: boolean;
  } | null>(null);

  const clearAllFileDragState = useCallback(() => {
    sidebarDragRef.current = null;
    setDraggingFiles(null);
    setDragPoint(null);
    setDragOverFolder(null);
    setExternalDrag(false);
    setShelfPoint(null);
    shelfPointRef.current = null;
    window.dispatchEvent(
      new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
    );
    window.dispatchEvent(
      new CustomEvent("briefcast:bin-media-hover", { detail: { active: false } })
    );
  }, []);

  const handleSidebarFilePointerDown = (file: FileEntry) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Videos, pictures and sound can be dragged into the open video (addMediaToVideo).
    const category = getFileCategory(file.name);
    if (category !== "video" && category !== "image" && category !== "audio") return;
    if (category !== "video" && !editingVideoRef.current) return;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on touch/synthetic pointers.
    }
    sidebarDragRef.current = {
      file,
      pointerId: e.pointerId,
      pointerType: e.pointerType || "mouse",
      startX: e.clientX,
      startY: e.clientY,
      isDragging: false,
    };
  };
  const handleSidebarFilePointerMove = (e: React.PointerEvent) => {
    const drag = sidebarDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const threshold = drag.pointerType === "touch" ? 10 : SIDEBAR_DRAG_THRESHOLD_PX;
    if (!drag.isDragging) {
      if (Math.hypot(dx, dy) < threshold) return;
      // On touchscreens, a vertical swipe in the library list is a scroll gesture unless editing.
      if (drag.pointerType === "touch" && !editingVideoRef.current && Math.abs(dy) > Math.abs(dx) * 1.2) {
        sidebarDragRef.current = null;
        return;
      }
      drag.isDragging = true;
      setDraggingFiles([drag.file]);
    }
    if (drag.isDragging) {
      const over = dropTargetAt(e.clientX, e.clientY);
      setDragPoint({ x: e.clientX, y: e.clientY, over });
      const cat = getFileCategory(drag.file.name);
      const canInsertSeq = cat === "video" || cat === "image";
      window.dispatchEvent(
        new CustomEvent("briefcast:bin-media-hover", {
          detail: { active: over === "bin" && (cat === "video" || cat === "image" || cat === "audio") },
        })
      );
      if (over === "sequence" && canInsertSeq) {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", {
            detail: { clientY: e.clientY, label: drag.file.name },
          })
        );
      } else {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
        );
      }
    }
  };
  const handleSidebarFilePointerUp = (file: FileEntry) => (e: React.PointerEvent): Promise<void> | void => {
    const drag = sidebarDragRef.current;
    sidebarDragRef.current = null;
    if (!drag?.isDragging) {
      // No real drag happened - a plain tap, handled the same as clicking the filename always has.
      return openFileFromSidebar(file);
    }
    setDraggingFiles(null);
    setDragPoint(null);
    window.dispatchEvent(
      new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
    );
    window.dispatchEvent(
      new CustomEvent("briefcast:bin-media-hover", { detail: { active: false } })
    );
    const phone = phoneDropAt(e.clientX, e.clientY);
    if (phone) {
      void dropOnPhone(phone, [file.path]);
      return;
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    // Project Media Bin: stage without inserting onto V1 yet.
    if (el?.closest("[data-project-bin-drop]")) {
      window.dispatchEvent(
        new CustomEvent("briefcast:bin-media-drop", { detail: { paths: [file.path] } })
      );
      return;
    }
    // A drop zone that takes a file itself (a split screen's shot rows).
    const zone = el?.closest("[data-media-drop]");
    if (zone) {
      zone.dispatchEvent(new CustomEvent("media-drop", { detail: { path: file.path }, bubbles: true }));
      return;
    }
    if (el?.closest("[data-sequence-clips-drop]")) {
      const cat = getFileCategory(file.name);
      if (cat === "video" || cat === "image") {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-drop", {
            detail: { paths: [file.path], clientY: e.clientY },
          })
        );
      } else if (cat === "audio") {
        void addMediaToVideo(file.path, "end");
      }
      return;
    }
    if (el?.closest("[data-timeline-track]")) {
      // Sound gets its own track at the playhead; a video or picture goes where it was dropped.
      if (getFileCategory(file.name) === "audio") void addMediaToVideo(file.path, "end");
      else setPendingTimelineInsert({ paths: [file.path], clientX: e.clientX });
      return;
    }
    // On the picture: shown there, where it was dropped.
    const frame = videoFrameAt(e.clientX, e.clientY);
    if (frame && editingVideoRef.current) {
      const r = frame.getBoundingClientRect();
      void addMediaToVideo(file.path, "overlay", { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, frameAspect: r.width / Math.max(1, r.height) });
    }
  };
  // The player's picture under (x, y), if that's where the point is - by its rectangle: the frame
  // layer lets clicks through (pointer-events: none), so elementFromPoint never returns it.
  const videoFrameAt = (x: number, y: number): HTMLElement | null => {
    const frame = document.querySelector<HTMLElement>("[data-video-frame]");
    const r = frame?.getBoundingClientRect();
    if (!frame || !r || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    // Not when something else (a dialog, a menu) is on top there.
    const top = document.elementFromPoint(x, y);
    return top && top.closest(".video-container") ? frame : null;
  };
  // Where a sidebar drag would land, for the hint that follows the pointer.
  const dropTargetAt = (x: number, y: number): "timeline" | "sequence" | "bin" | "video" | "zone" | null => {
    const el = document.elementFromPoint(x, y);
    if (el?.closest("[data-project-bin-drop]")) return "bin";
    if (el?.closest("[data-media-drop]")) return "zone";
    if (el?.closest("[data-sequence-clips-drop]")) return "sequence";
    if (el?.closest("[data-timeline-track]")) return "timeline";
    if (videoFrameAt(x, y) && editingVideoRef.current) return "video";
    return null;
  };
  const [dragPoint, setDragPoint] = useState<{ x: number; y: number; over: "timeline" | "sequence" | "bin" | "video" | "zone" | null } | null>(null);
  // The phone shelf (PhoneShelf.tsx): where the pointer is during a drag the shelf should follow -
  // a library file dragged the browser's own way, or files dragged in from Explorer.
  const [externalDrag, setExternalDrag] = useState(false);
  const [shelfPoint, setShelfPoint] = useState<{ x: number; y: number } | null>(null);
  const shelfPointRef = useRef<{ x: number; y: number } | null>(null);
  // Multi-select for bulk move — a set of file.path values, spanning whichever folders are
  // currently visible under the active category. Cleared whenever the category tab changes so
  // a stale selection from "Video" doesn't silently carry over into "Audio".
  const [selectedFilePaths, setSelectedFilePaths] = useState<Set<string>>(new Set());
  // The one "Move or copy to..." menu (MoveCopyMenu.tsx) every sidebar/gallery Move-to opens.
  const [transferMenu, setTransferMenu] = useState<{ files: { name: string; path: string }[]; anchor: PopoverAnchor } | null>(null);
  const [selectedFile, setSelectedFile] = useState<{ path: string; name: string; sourcePath: string } | null>(null);
  // Memoized flat list of all library files + home/history/creation indexes.
  const allLibraryFiles = useMemo(() => Object.values(files).flat(), [files]);
  const {
    pinnedPaths,
    setPinnedPaths,
    recentPaths,
    setRecentPaths,
    setExternalFiles,
    homeLibraryView,
    markFileRecent,
    handleHomeLibraryViewChange,
    homeLibrarySearch,
    setHomeLibrarySearch,
    handleTogglePinHomeKey,
    arrivals,
    refreshDocsIndex,
    linkedDocsByPath,
    libraryFilesByPath,
    boardThumbById,
    homeItems,
    hasAnyHomeItems,
    historyItems,
    homeFiles,
  } = useHomeCreationIndexes({
    allLibraryFiles,
    hasSelectedFile: Boolean(selectedFile),
    isVideoEditorHome: videoEditorScreen?.mode === "home",
    boardScreen,
    docsScreen,
    whiteboardScreen,
  });
  // Folder relative-path whose images are shown as a thumbnail grid in the main board - set by
  // clicking an Image-tab folder header in the sidebar (see the folder header onClick below), and
  // cleared whenever the active category tab changes so a stale gallery can't linger into another
  // tab's empty state. Independent of selectedFile: opening a thumbnail sets selectedFile without
  // clearing this, so the board's "Back to <folder>" button (below) can return to the grid.
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  // Lifted here (single call site - useVideoEditStore is a stateful hook, unsafe to call from
  // more than one component) so both the video-tools timeline (via BottomDocker/FileToolsDocker/
  // VideoTimelineDocker) and the text-overlay preview layer mounted alongside VideoPlayer below
  // share the exact same edit state/undo-redo stack. Gated to video files only so selecting a
  // pdf/audio/image never triggers a wasted load_video_edit_state invoke.
  const editStore = useVideoEditStore(
    selectedFile && getFileCategory(selectedFile.name) === "video" ? selectedFile.sourcePath : undefined
  );

  // When opening a freshly recorded video that has non-destructive companion audio stems
  // (`<stem>_mic.m4a`, `<stem>_system.m4a`) and no saved timeline edits yet, automatically
  // detach and attach those stems onto independent tracks so the user can balance or mute
  // microphone and system audio separately right away.
  useEffect(() => {
    const src = selectedFile && getFileCategory(selectedFile.name) === "video" ? selectedFile.sourcePath : null;
    if (
      !src ||
      editStore.loading ||
      !editStore.editState ||
      editStore.videoAudioMuted ||
      editStore.audioOverlays.length > 0 ||
      editStore.clips.length !== 1
    ) {
      return;
    }
    if (autoAttachedStemsRef.current.has(src)) return;
    const duration = editStore.getSourceDuration(src) ?? editStore.clips[0]?.end ?? 0;
    if (!duration || duration <= 0) return;
    autoAttachedStemsRef.current.add(src);
    let cancelled = false;
    invoke<{ label: string; path: string }[]>("find_recording_audio_stems", { videoPath: src })
      .then((stems) => {
        if (cancelled || !stems || stems.length === 0) return;
        editStore.detachVideoAudio(
          stems.map((s) => ({
            src: s.path,
            sourceDuration: duration,
            startTime: 0,
            endTime: duration,
            label: s.label,
          }))
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    selectedFile,
    editStore.loading,
    editStore.editState,
    editStore.videoAudioMuted,
    editStore.audioOverlays.length,
    editStore.clips,
    editStore.getSourceDuration,
    editStore.detachVideoAudio,
  ]);
  // The mixer's session state (open for its meters, solo) - mixerState.ts.
  const mixerSession = useMixerSession();
  // The open project's master bus drives the preview's (mixerGraph.ts) - none outside the editor.
  const editingMaster = selectedFile && getFileCategory(selectedFile.name) === "video" ? editStore.master : undefined;
  useEffect(() => setMasterBus(editingMaster), [editingMaster]);
  const [playerIsPlaying, setPlayerIsPlaying] = useState<boolean>(false);
  // Canonical Video Editor controller (src/editor/useEditorController.ts):
  // unifies selection, canvas mode, studio layout, preview bridge state, and typed CommandBus.
  const editor = useEditorController({
    editStore,
    activeFilePath:
      selectedFile && getFileCategory(selectedFile.name) === "video" ? selectedFile.sourcePath : null,
    activeFileName:
      selectedFile && getFileCategory(selectedFile.name) === "video" ? selectedFile.name : null,
    isPlaying: playerIsPlaying,
  });
  const {
    totalOutputDuration,
    activeClipEffects,
    setActiveClipEffects,
    reframePreview,
    setReframePreview,
    noiseReductionStatus,
    setNoiseReductionStatus,
    selectedOverlayId,
    setSelectedOverlayId,
    selectedImageOverlayId,
    setSelectedImageOverlayId,
    selectedBlurOverlayId,
    setSelectedBlurOverlayId,
    selectedAdjustmentId,
    setSelectedAdjustmentId,
    selectedSceneId,
    setSelectedSceneId,
    selectedPipOverlayId,
    setSelectedPipOverlayId,
    isPlacingText,
    isPlacingImage,
    isPlacingBlur,
    isPlacingPip,
    isCroppingClip,
    isMarkingBubble,
    isFinding,
    keyframeAwarePatch,
  } = editor;
  // Fast-scrub 720p proxy state for heavy 4K / long-GOP footage (preview only; exports always read sourcePath).
  const [proxyMap, setProxyMap] = useState<Record<string, { proxyUrl: string; origUrl: string }>>({});
  const [proxyBuilding, setProxyBuilding] = useState(false);
  // Non-blocking progress pill for clips (e.g. .avi / .mkv / HEVC .mov) whose one-time cached
  // playable H.264 preview is being prepared in the background.
  const [conformStatus, setConformStatus] = useState<{
    sourcePath: string;
    fileName: string;
    progress: number;
  } | null>(null);

  useEffect(() => {
    const onConform = (e: Event) => {
      const detail = (e as CustomEvent<ClipPreviewConformEventDetail>).detail;
      if (!detail) return;
      if (detail.phase === "start" || detail.phase === "progress") {
        setConformStatus({
          sourcePath: detail.sourcePath,
          fileName: detail.fileName,
          progress: detail.progress ?? 0,
        });
      } else if (detail.phase === "done") {
        setConformStatus((cur) => (cur?.sourcePath === detail.sourcePath ? null : cur));
      } else if (detail.phase === "error") {
        setConformStatus((cur) => (cur?.sourcePath === detail.sourcePath ? null : cur));
        setError(`Could not prepare preview for ${detail.fileName}: ${detail.error ?? "unsupported format"}`);
      }
    };
    window.addEventListener(CLIP_PREVIEW_CONFORM_EVENT, onConform);
    return () => window.removeEventListener(CLIP_PREVIEW_CONFORM_EVENT, onConform);
  }, []);
  const activeProxy =
    selectedFile && getFileCategory(selectedFile.name) === "video"
      ? proxyMap[selectedFile.sourcePath] ?? null
      : null;

  const handleToggleProxy = useCallback(async () => {
    if (!selectedFile || getFileCategory(selectedFile.name) !== "video" || proxyBuilding) return;
    const src = selectedFile.sourcePath;
    const existing = proxyMap[src];
    if (existing) {
      setProxyMap((prev) => {
        const copy = { ...prev };
        delete copy[src];
        return copy;
      });
      setSelectedFile((cur) =>
        cur && cur.sourcePath === src ? { ...cur, path: existing.origUrl } : cur
      );
      return;
    }
    setProxyBuilding(true);
    try {
      const proxyFsPath = await invoke<string>("create_edit_proxy", { sourcePath: src });
      const proxyUrl = convertFileSrc(proxyFsPath);
      const origUrl = selectedFile.path;
      setProxyMap((prev) => ({ ...prev, [src]: { proxyUrl, origUrl } }));
      setSelectedFile((cur) =>
        cur && cur.sourcePath === src ? { ...cur, path: proxyUrl } : cur
      );
      setMessage("Fast-scrub 720p proxy active (export still renders from full-res master).");
    } catch (err) {
      setError(`Could not create proxy: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProxyBuilding(false);
    }
  }, [selectedFile, proxyBuilding, proxyMap]);

  // Burned-in captions preview (CaptionOverlayLayer) - the same lines Save exports.
  const captionLines = useMemo(() => buildCaptionLines(editStore.clips, editStore.captions), [editStore.clips, editStore.captions]);
  // Gated to image files only so selecting a pdf/audio/video never triggers a wasted
  // load_image_edit_state invoke. HEIC/HEIF included - selectedFile.path is already a decoded
  // PNG for them by the time this reads it (see resolveImageDisplayUrl/loadFileForPlayback), so
  // there's nothing left to fail decoding.
  const isImageFileSelected = !!selectedFile && getFileCategory(selectedFile.name) === "image";
  const selectedCategory = selectedFile ? getFileCategory(selectedFile.name) : null;
  const isMediaFileSelected = selectedCategory === "video" || selectedCategory === "audio";
  const imageEditStore = useImageEditStore(
    isImageFileSelected ? selectedFile!.sourcePath : undefined,
    isImageFileSelected ? selectedFile!.path : undefined
  );
  // The on-screen clip's color grade, baked for the player's WebGL layer (gradeLuts.ts).
  const activeGradeLut = useGradeLut(activeClipEffects?.grade);
  // Screen-recording polish (Screen Style panel): each source's recorded pointer and shortcuts, the
  // shortcut chips on the output timeline, and the frame's content rectangle (fractions of the
  // project frame) the edited picture is laid out in.
  const clipRecordings = useClipRecordings(editStore.clips);
  const pointerStyle = useMemo(() => pointerStyleOf(editStore.pointerStyle), [editStore.pointerStyle]);
  const keystrokeStyle = useMemo(() => keystrokeStyleOf(editStore.keystrokeStyle), [editStore.keystrokeStyle]);
  const keyChips = useMemo(() => buildKeyChips(editStore.clips, clipRecordings), [editStore.clips, clipRecordings]);
  const projectFrame = activeClipEffects?.frame ?? null;
  const screenContentInset = useMemo(() => {
    if (!editStore.screenStyle || !projectFrame) return null;
    const r = screenContentRect(projectFrame.width, projectFrame.height, editStore.screenStyle);
    return { x: r.x / projectFrame.width, y: r.y / projectFrame.height, width: r.width / projectFrame.width, height: r.height / projectFrame.height };
  }, [editStore.screenStyle, projectFrame?.width, projectFrame?.height]);

  // Motion tracking (motionTracking.ts): picking what to follow, then following it.
  const [trackSession, setTrackSession] = useState<null | {
    kind: TrackKind | "standalone";
    id: string;
    initial: TrackBox;
    defaultName?: string;
    tracking: { progress: number; jobId: string } | null;
    error: string | null;
  }>(null);
  const [trackRepairing, setTrackRepairing] = useState<null | {
    trackId: string;
    progress: number;
    jobId: string;
  }>(null);
  // Background Whisper auto-caption job (persists even when Captions popover closes).
  const captionJob = useCaptionJob();
  useEffect(() => {
    if (captionJob.phase !== "done") return;
    const timer = window.setTimeout(() => dismissCaptionJob(), 6000);
    return () => window.clearTimeout(timer);
  }, [captionJob.phase]);
  // Find & hide (FindHideTool / objectFind.ts): search progress + outline undo/redo bridge.
  const [findStatus, setFindStatus] = useState<FindStatus>({ phase: "idle" });
  const findJobRef = useRef<string | null>(null);
  const findHideHistoryRef = useRef<FindHideHistoryHandle | null>(null);
  const [findHideHistoryState, setFindHideHistoryState] = useState({ canUndo: false, canRedo: false });
  // Auto-dismiss the background completion pill after 6 seconds so it doesn't clutter the preview.
  useEffect(() => {
    if (isFinding || findStatus.phase !== "done") return;
    const timer = window.setTimeout(() => {
      setFindStatus((cur) => (cur.phase === "done" ? { phase: "idle" } : cur));
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [isFinding, findStatus.phase]);
  // Face matching's state, read when Find & hide opens (and again once it's been downloaded).
  const [faceMatching, setFaceMatching] = useState<FaceMatchingStatus | null>(null);
  useEffect(() => {
    if (!isFinding) return;
    faceMatchingStatus()
      .then((status) => {
        setFaceMatching(status);
        // Ready: load the models now, while the user draws.
        if (status.state === "ready") void invoke("prepare_face_matching").catch(() => {});
      })
      .catch(() => setFaceMatching(null));
  }, [isFinding]);
  const probeOutline = async (target: { x: number; y: number; width: number; height: number }, anchorTime: number): Promise<OutlineKind> => {
    if (!selectedFile || faceMatching?.state !== "ready") return "unknown";
    try {
      return await outlineKind({ clips: editStore.clips, frame: await resolveTimelineFrame(selectedFile.sourcePath), target, anchorTime });
    } catch {
      return "unknown";
    }
  };
  const runFindAndHide = async (target: { x: number; y: number; width: number; height: number }, effect: HideEffect, shape: HideShape, sensitivity: number, anchorTime: number, person: boolean, excludePerson = false) => {
    if (!selectedFile) return;
    const jobSourcePath = selectedFile.sourcePath;
    const jobLabel = excludePerson ? "Blurring everyone else" : person ? "Tracking person & blurring" : "Finding & hiding";
    // Release the Find & hide drawing overlay immediately so the user can keep editing
    // color, audio, cuts, captions, or playing the video while Rust tracks in the background.
    editor.setCanvasMode("select");
    const jobId = crypto.randomUUID();
    findJobRef.current = jobId;
    try {
      if (person && faceMatching?.state !== "ready") {
        setFindStatus({ phase: "downloading", progress: 0 });
        await downloadFaceMatching((progress) => findJobRef.current === jobId && setFindStatus({ phase: "downloading", progress }));
        if (findJobRef.current !== jobId) return;
        setFaceMatching(await faceMatchingStatus());
      }
      setFindStatus({ phase: "searching", progress: 0, found: 0, label: jobLabel });
      const frame = await resolveTimelineFrame(jobSourcePath);
      const appearances = await findEverywhere({
        clips: editStore.clips,
        frame,
        target,
        anchorTime,
        sensitivity,
        jobId,
        person,
        excludePerson,
        onProgress: (progress, found) => findJobRef.current === jobId && setFindStatus({ phase: "searching", progress, found, label: jobLabel }),
      });
      if (findJobRef.current !== jobId) return;
      if (selectedFileRef.current?.sourcePath !== jobSourcePath) {
        setFindStatus({ phase: "idle" });
        return;
      }
      const W = frame?.width ?? 1920;
      const H = frame?.height ?? 1080;
      const covers = coversFor(appearances, effect, shape, person ? 0.08 : 0.12, W, H);
      editStore.addFoundCovers(covers);
      const appliedCount = covers.blurs.length + covers.images.length;
      setFindStatus({
        phase: "done",
        found: appliedCount,
        summary: excludePerson
          ? `Blurred ${appearances.length} other ${appearances.length === 1 ? "face" : "faces"} while keeping you clear.`
          : undefined,
      });
    } catch (err) {
      if (findJobRef.current !== jobId) return;
      const message = String(err instanceof Error ? err.message : err);
      if (message.includes("cancelled") || message.includes("CANCELLED")) setFindStatus({ phase: "idle" });
      else if (message.includes("NO_FACE_IN_OUTLINE")) setFindStatus({ phase: "error", message: "There's no face inside the outline - draw around the face, or choose This thing." });
      else setFindStatus({ phase: "error", message });
    } finally {
      if (findJobRef.current === jobId) findJobRef.current = null;
    }
  };

  const runFindSensitive = async (
    options: SensitiveScanOptions,
    effect: HideEffect,
    shape: HideShape
  ): Promise<{
    ok: boolean;
    found: number;
    counts: Record<string, number>;
    scannedFrames: number;
    ocrFrames: number;
    findings: SensitiveFindingSummary[];
    summary: string;
  }> => {
    if (!selectedFile) {
      return {
        ok: false,
        found: 0,
        counts: {},
        scannedFrames: 0,
        ocrFrames: 0,
        findings: [],
        summary: "No video is open in Editor mode.",
      };
    }
    if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
      videoPlayerRef.current.togglePlay();
    }
    const jobId = crypto.randomUUID();
    findJobRef.current = jobId;
    const emitRedact = (detail: RedactProgressEvent) => {
      window.dispatchEvent(new CustomEvent<RedactProgressEvent>("briefcast:redact-progress", { detail }));
    };
    const onCancelRequest = (ev: Event) => {
      const targetId = (ev as CustomEvent<{ jobId?: string }>).detail?.jobId;
      if (targetId && targetId !== jobId) return;
      if (findJobRef.current === jobId) {
        findJobRef.current = null;
        void cancelFindSensitive(jobId);
        setFindStatus({ phase: "idle" });
        emitRedact({ phase: "cancelled", jobId });
      }
    };
    window.addEventListener("briefcast:redact-cancel", onCancelRequest);
    try {
      const scopeLabel = options.scope === "current" ? "Scanning selected clip locally" : "Scanning video locally";
      setFindStatus({ phase: "searching", progress: 0, found: 0, label: scopeLabel });
      emitRedact({ phase: "scanning", jobId, progress: 0, found: 0, label: scopeLabel });
      const frame = await resolveTimelineFrame(selectedFile.sourcePath);
      const res = await findSensitiveEverywhere({
        clips: editStore.clips,
        frame,
        currentTime: getExactOutputTime() ?? getPlayheadOutputTime(),
        options,
        jobId,
        onProgress: (progress, found) => {
          if (findJobRef.current !== jobId) return;
          setFindStatus({ phase: "searching", progress, found, label: scopeLabel });
          emitRedact({ phase: "scanning", jobId, progress, found, label: scopeLabel });
        },
      });
      if (findJobRef.current !== jobId) {
        emitRedact({ phase: "cancelled", jobId });
        return {
          ok: false,
          found: 0,
          counts: {},
          scannedFrames: 0,
          ocrFrames: 0,
          findings: [],
          summary: "Scan cancelled.",
        };
      }
      const W = frame?.width ?? 1920;
      const H = frame?.height ?? 1080;
      if (res.appearances.length > 0) {
        editStore.addFoundCovers(coversFor(res.appearances, effect, shape, 0.04, W, H, PII_FIND_STEP));
      }
      const parts: string[] = [];
      const labels: Record<string, [string, string]> = {
        email: ["email", "emails"],
        phone: ["phone number", "phone numbers"],
        secret: ["secret", "secrets"],
        card: ["card/IP", "cards/IPs"],
        custom: ["custom match", "custom matches"],
      };
      for (const [k, count] of Object.entries(res.counts)) {
        if (count > 0) {
          const [sg, pl] = labels[k] ?? [k, `${k}s`];
          parts.push(`${count} ${count === 1 ? sg : pl}`);
        }
      }
      const summary =
        res.appearances.length === 0
          ? `No matching sensitive text found (${res.ocrFrames} changed frame${res.ocrFrames === 1 ? "" : "s"} scanned).`
          : `Hidden ${parts.join(", ")} across the video — press Ctrl+Z to undo all in one step.`;
      setFindStatus({ phase: "done", found: res.appearances.length, summary });
      emitRedact({
        phase: "done",
        jobId,
        found: res.appearances.length,
        counts: res.counts,
        scannedFrames: res.scannedFrames,
        ocrFrames: res.ocrFrames,
        findings: res.findings,
        summary,
      });
      return {
        ok: true,
        found: res.appearances.length,
        counts: res.counts,
        scannedFrames: res.scannedFrames,
        ocrFrames: res.ocrFrames,
        findings: res.findings,
        summary,
      };
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      if (findJobRef.current === jobId) {
        if (message.includes("cancelled") || message.includes("CANCELLED")) {
          setFindStatus({ phase: "idle" });
          emitRedact({ phase: "cancelled", jobId });
        } else {
          setFindStatus({ phase: "error", message });
          emitRedact({ phase: "error", jobId, message });
        }
      }
      return {
        ok: false,
        found: 0,
        counts: {},
        scannedFrames: 0,
        ocrFrames: 0,
        findings: [],
        summary: message,
      };
    } finally {
      window.removeEventListener("briefcast:redact-cancel", onCancelRequest);
      if (findJobRef.current === jobId) findJobRef.current = null;
    }
  };
  const runFindSensitiveRef = useRef(runFindSensitive);
  runFindSensitiveRef.current = runFindSensitive;
  const [pipPanelRequest, setPipPanelRequest] = useState<{ id: string } | null>(null);
  // A separately recorded webcam put on the timeline (its own layer, *_webcam.mp4) gets the live
  // background the user records with - automatically, in the editor's full quality: its background is
  // removed and the same blur/colour/picture goes behind them. Only layers added from now on; layers
  // already in a project when it opens are left as they are.
  const seenPipIdsRef = useRef<Set<string> | null>(null);
  const seenForPathRef = useRef<string | null>(null);
  useEffect(() => {
    const path = selectedFile?.sourcePath ?? null;
    if (seenForPathRef.current !== path || seenPipIdsRef.current === null) {
      seenForPathRef.current = path;
      seenPipIdsRef.current = new Set(editStore.pipOverlays.map((o) => o.id));
      return;
    }
    const seen = seenPipIdsRef.current;
    const fresh = editStore.pipOverlays.filter((o) => !seen.has(o.id));
    fresh.forEach((o) => seen.add(o.id));
    const pref = loadSettings().cameraBackground;
    const background = cutoutBackgroundFromPref(pref);
    if (!background) return;
    const webcams = fresh.filter((o) => /_webcam\.[a-z0-9]+$/i.test(o.sourcePath) && !o.cutout && !o.bakedBubble);
    const bySource = new Map<string, string[]>();
    webcams.forEach((o) => bySource.set(o.sourcePath, [...(bySource.get(o.sourcePath) ?? []), o.id]));
    bySource.forEach((ids, sourcePath) => {
      void removeBackground(ids[0], sourcePath, (path) => ids.forEach((id) => editStore.updatePipOverlayContent(id, { cutout: { path, sourcePath, background } })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editStore.pipOverlays, selectedFile?.sourcePath]);

  const handleBubbleMarked = useCallback(
    (sourcePath: string, region: BubbleRegion) => {
      editor.setCanvasMode("select");
      const ids = editStore.liftWebcamBubble(sourcePath, region);
      if (ids.length === 0) {
        window.alert("This clip is sped up, cropped or panned, so its webcam bubble can't be lifted off it.");
        return;
      }
      setSelectedPipOverlayId(ids[0]);
      setPipPanelRequest({ id: ids[0] });
      const crop = { x: region.x, y: region.y, width: region.width, height: region.height };
      // One cut-out serves every piece (same recording, same spot); it starts blurred behind you.
      void removeBackground(
        ids[0],
        sourcePath,
        (path) => ids.forEach((id) => editStore.updatePipOverlayContent(id, { cutout: { path, sourcePath, region: crop, background: { kind: "blur", amount: BLUR_DEFAULT } } })),
        crop
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editStore.liftWebcamBubble, editStore.updatePipOverlayContent, editor.setCanvasMode, setSelectedPipOverlayId]
  );
const [conversionFile, setConversionFile] = useState<{path: string; name: string} | null>(null);
const [compressionFile, setCompressionFile] = useState<{path: string; name: string} | null>(null);
const [fixSharingFile, setFixSharingFile] = useState<{path: string; name: string} | null>(null);
// File whose "Info" panel (FileInfoModal) is open, from the sidebar file menu.
const [infoFile, setInfoFile] = useState<{path: string; name: string} | null>(null);
// Same panel for a Trash row, which is addressed by its trashed name rather than a live path.
const [infoTrashItem, setInfoTrashItem] = useState<TrashEntry | null>(null);
const [bulkConversionFiles, setBulkConversionFiles] = useState<FileEntry[] | null>(null);
  // What BottomDocker's collapsible panel shows: the default recording-setup controls, or quick
  // tools (rename/convert/reveal/delete + at-a-glance info) for whichever file is currently open.
  // Toggled from the sidebar header's tools icon (next to "new folder"); falls back to "record"
  // whenever there's no open file to show tools for, so it never gets stuck on an empty panel.
  const [dockerMode, setDockerMode] = useState<"record" | "file-tools">("record");
  // While a video is being edited, the sidebar swaps between the timeline tools' docked settings
  // panels ("tools" - see components/docker/ToolPanelHost.tsx) and the usual file list ("media",
  // still needed there to drag clips onto the timeline). toolPanelHostEl is the Tools tab's panel
  // container, held in state (callback ref) so the context re-renders the popovers once it mounts.
  const [videoSidebarTab, setVideoSidebarTab] = useState<"tools" | "media">("tools");
  const [toolPanelHostEl, setToolPanelHostEl] = useState<HTMLDivElement | null>(null);
  // The player's own sidebar panels (viewing captions, chapters) are open - shows the Tools tab
  // for them even when no video is being edited. See VideoPlayer's onSidebarPanelChange.
  const [playerSidebarOpen, setPlayerSidebarOpen] = useState<boolean>(false);
  const handlePlayerSidebarPanelChange = useCallback((open: boolean) => {
    setPlayerSidebarOpen(open);
    if (open) {
      setShowFileList(true);
      setVideoSidebarTab("tools");
    }
  }, []);
  const showFileListRef = useRef(showFileList);
  showFileListRef.current = showFileList;
  const videoSidebarTabRef = useRef(videoSidebarTab);
  videoSidebarTabRef.current = videoSidebarTab;
  // Tracks whether the left Tools sidebar was auto-opened by dragging a floating popup tool to the
  // left edge, so closing the last docked tool automatically folds the sidebar back out of the way.
  const autoOpenedByDockRef = useRef(false);

  const openToolsPanel = useCallback(() => {
    if (!showFileListRef.current) {
      autoOpenedByDockRef.current = true;
    }
    setSidebarFolded(false);
    setShowFileList(true);
    setVideoSidebarTab("tools");
  }, []);
  // Opening a tool from the timeline while the Media tab is showing brings its panel into view;
  // closing the last docked tool auto-closes the sidebar if it was opened just for that dock.
  useEffect(() => {
    if (!toolPanelHostEl) return;
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.addedNodes.length > 0)) {
        setVideoSidebarTab("tools");
        return;
      }
      if (
        records.some((r) => r.removedNodes.length > 0) &&
        toolPanelHostEl.childElementCount === 0 &&
        autoOpenedByDockRef.current &&
        videoSidebarTabRef.current === "tools"
      ) {
        autoOpenedByDockRef.current = false;
        setShowFileList(false);
      }
    });
    observer.observe(toolPanelHostEl, { childList: true });
    return () => observer.disconnect();
  }, [toolPanelHostEl]);
  useEffect(() => {
    if (!selectedFile) setDockerMode("record");
  }, [selectedFile]);
  // Whether each video had its editor open when it was left (a linked document opened, a folder,
  // home, another file), so coming back to it brings the editor back exactly as it was - open or
  // closed - instead of always closed. Session-only. Read in the cleanup, which runs before the
  // reset just above has had its own render, so it still sees the mode the video was left in.
  const dockerModeRef = useRef(dockerMode);
  dockerModeRef.current = dockerMode;
  const editorOpenByVideoRef = useRef(new Map<string, boolean>());
  const selectedVideoPath = selectedFile && getFileCategory(selectedFile.name) === "video" ? selectedFile.sourcePath : null;
  useEffect(() => {
    if (!selectedVideoPath) return;
    return () => {
      editorOpenByVideoRef.current.set(selectedVideoPath, dockerModeRef.current === "file-tools");
    };
  }, [selectedVideoPath]);
  // Lets the video-tools timeline (FileToolsDocker -> VideoTimelineDocker) seek the actual player
  // imperatively — there's no controlled "currentTime" prop on VideoPlayer, since native
  // <video>/timeupdate already reports position out via onTimeUpdate below; this ref is just the
  // one missing direction back in. Playhead position itself is tracked in state (not read
  // straight off the ref) so the timeline re-renders as playback advances.
  const videoPlayerRef = useRef<VideoPlayerHandle>(null);
  const magicDepsRef = useRef({ editStore, selectedFile });
  magicDepsRef.current = { editStore, selectedFile };
  // Floating panels drop their backdrop blur while the video plays (index.css) - it costs a frame.
  useEffect(() => {
    document.body.classList.toggle("media-playing", playerIsPlaying);
  }, [playerIsPlaying]);

  // Register transport commands on the unified EditorCommandBus so MenuBar, shortcuts,
  // Studio panes, and Phase B AI/MCP tools all drive playback through one typed contract.
  useEffect(() => {
    return editor.commandBus.registerMany({
      "transport.toggle": () => {
        videoPlayerRef.current?.togglePlay();
        return { ok: true };
      },
      "transport.play": () => {
        if (videoPlayerRef.current?.getPlaybackState()?.paused !== false) {
          videoPlayerRef.current?.togglePlay();
        }
        return { ok: true };
      },
      "transport.pause": () => {
        if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
          videoPlayerRef.current?.togglePlay();
        }
        return { ok: true };
      },
      "transport.seek": (cmd) => {
        seekTimeline(Math.max(0, cmd.outputTime));
        return { ok: true };
      },
      "transport.stepFrame": (cmd) => {
        const next = Math.max(0, getPlayheadOutputTime() + cmd.frames / 30);
        seekTimeline(next);
        return { ok: true };
      },
      "transport.shuttle": (cmd) => {
        if (cmd.direction === "stop") {
          if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
            videoPlayerRef.current?.togglePlay();
          }
          return { ok: true };
        }
        if (cmd.direction === "reverse") {
          if (videoPlayerRef.current?.getPlaybackState()?.paused === false) {
            videoPlayerRef.current?.togglePlay();
          }
          seekTimeline(Math.max(0, getPlayheadOutputTime() - 1.0));
          return { ok: true };
        }
        // forward shuttle: start playback if paused, or step playback speed 1x -> 2x -> 4x
        const pb = videoPlayerRef.current?.getPlaybackState();
        if (pb?.paused !== false) {
          videoPlayerRef.current?.setPlaybackRate(1);
          videoPlayerRef.current?.togglePlay();
        } else {
          const curRate = pb.playbackRate || 1;
          const nextRate = curRate < 1.5 ? 2 : curRate < 3 ? 4 : 1;
          videoPlayerRef.current?.setPlaybackRate(nextRate);
        }
        return { ok: true };
      },
      "overlay.redactSensitive": async (cmd) => {
        const effect: HideEffect =
          cmd.effect === "cover"
            ? { kind: "color", color: cmd.color ?? "#0f172a" }
            : { kind: "blur", strength: cmd.strength ?? 0.85 };
        const liveSel = editor.getSnapshot().selection;
        const fallbackSelectedIds =
          cmd.scope === "current" && !cmd.clipIds?.length && liveSel?.kind === "clip"
            ? liveSel.ids
            : undefined;
        const result = await runFindSensitiveRef.current(
          {
            detectEmails: Boolean(cmd.detectEmails),
            detectPhones: Boolean(cmd.detectPhones),
            detectSecrets: Boolean(cmd.detectSecrets),
            detectCards: Boolean(cmd.detectCards),
            customTerms: cmd.customTerms ?? [],
            scope: cmd.scope ?? "all",
            clipIds: cmd.clipIds ?? fallbackSelectedIds,
          },
          effect,
          cmd.shape ?? "rectangle"
        );
        return result.ok
          ? {
              ok: true,
              data: {
                found: result.found,
                counts: result.counts,
                scannedFrames: result.scannedFrames,
                ocrFrames: result.ocrFrames,
                findings: result.findings,
                summary: result.summary,
              },
            }
          : { ok: false, error: result.summary };
      },
      "magic.energizePacing": async () => {
        const store = magicDepsRef.current.editStore;
        const { analyzeRetentionPacing, buildEnergizePacingCommands } = await import(
          "../editor/magic/retentionPacing"
        );
        const spans = [
          ...store.textOverlays.map((t) => ({ startTime: t.startTime, endTime: t.endTime })),
          ...store.scenes.map((s) => ({
            startTime: s.startTime,
            endTime: s.startTime + Math.max(1.5, s.beats.reduce((acc, b) => acc + (b.hold ?? 0) + 0.5, 0)),
          })),
          ...store.pipOverlays.map((p) => ({ startTime: p.startTime, endTime: p.endTime })),
        ];
        const report = analyzeRetentionPacing(store.clips, spans);
        if (report.flatZones.length === 0) {
          return {
            ok: false,
            error: `Pacing is already strong (${report.score}/100) — no ≥6s static stretches found.`,
          };
        }
        store.saveSnapshot("Before Energize Pacing");
        const cmds = buildEnergizePacingCommands(store.clips, report.flatZones);
        await editor.commandBus.executeBatch(cmds, { source: "ai" });
        return {
          ok: true,
          data: {
            zonesEnergized: report.flatZones.length,
            summary: `Energized ${report.flatZones.length} static stretch${report.flatZones.length === 1 ? "" : "es"} (Ctrl+Z to undo).`,
          },
        };
      },
      "magic.insertColdOpen": async () => {
        const store = magicDepsRef.current.editStore;
        const { pickColdOpenHook } = await import("../editor/magic/retentionPacing");
        const lines = store.captions ? buildCaptionLines(store.clips, store.captions) : [];
        const suggestion = pickColdOpenHook(store.clips, lines);
        if (!suggestion) {
          return {
            ok: false,
            error: "Need at least 6 seconds of video to create a Cold Open hook.",
          };
        }
        const ok = store.insertClipSliceAt(
          suggestion.sourcePath,
          suggestion.sourceStart,
          suggestion.sourceEnd,
          0,
          { transitionAfter: { type: "whip", duration: 0.3 } }
        );
        if (!ok) return { ok: false, error: "Could not insert Cold Open clip." };
        seekTimeline(0);
        return {
          ok: true,
          data: { reason: suggestion.reason, duration: suggestion.sourceEnd - suggestion.sourceStart },
        };
      },
      "magic.addTranscriptCallouts": async (cmd) => {
        const store = magicDepsRef.current.editStore;
        if (!store.captions) {
          return {
            ok: false,
            error: "No Whisper transcript yet — open Auto Captions first to generate one.",
          };
        }
        const { extractMagicCallouts, calloutToCustomSceneCommand } = await import(
          "../editor/magic/transcriptCallouts"
        );
        const { loadSettings } = await import("../utils/appSettings");
        const { normalizeBrandKit } = await import("../utils/brandKit");
        const lines = buildCaptionLines(store.clips, store.captions);
        const suggestions = extractMagicCallouts(lines, { maxCount: cmd.maxCount ?? 8 });
        if (suggestions.length === 0) {
          return {
            ok: false,
            error: "No spoken metrics, steps, or key-point phrases were detected in the transcript.",
          };
        }
        const kit = normalizeBrandKit(loadSettings().brandKit);
        store.saveSnapshot("Before Magic Callouts");
        const cmds = suggestions.map((s) =>
          calloutToCustomSceneCommand(s, {
            primaryColor: kit.secondaryColor || "#0f172a",
            accentColor: kit.accentColor || "#38bdf8",
          })
        );
        await editor.commandBus.executeBatch(cmds, { source: "ai" });
        return { ok: true, data: { count: cmds.length } };
      },
      "magic.detectScreenSteps": async (cmd) => {
        const store = magicDepsRef.current.editStore;
        const {
          scanScreenSteps,
          stepsToVideoChapters,
          stepsToLowerThirdCommands,
        } = await import("../editor/magic/screenSteps");
        const { steps } = await scanScreenSteps({ clips: store.clips });
        if (steps.length === 0) {
          return { ok: false, error: "No distinct screen headings were detected on this video." };
        }
        if (cmd.applyChapters !== false) {
          store.setChapters(stepsToVideoChapters(steps));
        }
        if (cmd.addLowerThirds) {
          const { loadSettings } = await import("../utils/appSettings");
          const { normalizeBrandKit } = await import("../utils/brandKit");
          const kit = normalizeBrandKit(loadSettings().brandKit);
          const cmds = stepsToLowerThirdCommands(steps, {
            primaryColor: kit.secondaryColor || "#0f172a",
            accentColor: kit.accentColor || "#38bdf8",
          });
          await editor.commandBus.executeBatch(cmds, { source: "ai" });
        }
        return { ok: true, data: { count: steps.length, steps } };
      },
      "magic.generateThumbnail": async (cmd) => {
        const video = videoPlayerRef.current?.getVideoElement();
        const file = magicDepsRef.current.selectedFile;
        if (!video || !file) {
          return { ok: false, error: "Open a video frame before generating a thumbnail." };
        }
        const { generateMagicThumbnailBoard } = await import("../editor/magic/thumbnailMagic");
        const { loadSettings } = await import("../utils/appSettings");
        const { normalizeBrandKit } = await import("../utils/brandKit");
        const kit = normalizeBrandKit(loadSettings().brandKit);
        const result = await generateMagicThumbnailBoard({
          videoElement: video,
          fileName: file.name,
          headline: cmd.headline,
          badgeText: cmd.badgeText,
          brandKit: {
            primaryColor: kit.secondaryColor || "#0f172a",
            accentColor: kit.accentColor || "#38bdf8",
            fontFamily: kit.headingFont || "Impact, system-ui, sans-serif",
            channelName: kit.name || undefined,
          },
        });
        setSelectedFile(null);
        setDockerMode("record");
        setBoardScreen({ mode: "editor", boardId: result.boardId });
        return { ok: true, data: result };
      },
    });
  }, [editor.commandBus]);

  // Ctrl+J: jump directly into Studio AI Director from anywhere while editing a video.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "j") return;
      if (dockerMode !== "file-tools" || !selectedFile || getFileCategory(selectedFile.name) !== "video") return;
      e.preventDefault();
      editor.updateLayout({ workspaceMode: "studio", rightInspectorOpen: true, rightTab: "ai" });
      window.dispatchEvent(new Event("briefcast:focus-ai-director"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dockerMode, selectedFile, editor]);
  useEffect(() => {
    setPlayheadSourceTime(0);
    setPlayheadOutputTime(0);
    setPlayerIsPlaying(false);
    // A cross-clip preview switch (see resolvePreviewAssetUrl/handleSeekActiveFile below) may have
    // left the player pointed at some *other* file's asset URL - opening a genuinely different
    // file here always starts fresh, so the "what's actually loaded" tracker needs to reset too.
    previewSourcePathRef.current = selectedFile?.sourcePath ?? null;
    previewSwitchPendingRef.current = false;
    // Closing/replacing the open file is exactly the moment where the position updates still
    // sitting in playbackResume's write-behind buffer matter most (leaving for Docs/home unmounts
    // the player, so no further ticks are coming), so force them out instead of waiting for the
    // timer. Runs on unmount too, via the cleanup.
    return flushPlaybackPositions;
  }, [selectedFile?.path]);

  // Which source file's content is actually loaded into the player right now - starts matching
  // selectedFile.sourcePath, but a cross-clip preview seek (see handleSeekActiveFile below) can
  // point it at a different file entirely without touching selectedFile itself.
  const previewSourcePathRef = useRef<string | null>(null);
  // True while handleSeekActiveFile is switching the player to a different file - from resolving its
  // URL until the player has landed on the requested frame. Meanwhile the player still shows and
  // reports the clip being left, so its time reports are ignored.
  const previewSwitchPendingRef = useRef(false);
  // Where that switch is headed (source time) - what the playback state reports until it's there.
  const pendingSeekTimeRef = useRef(0);
  // Gapless clip changes (ClipHandoffLayer): a warmed standby of the next clip that covers the switch.
  const handoffRef = useRef<ClipHandoffApi | null>(null);

  // A canvas's Blur background (canvasFormats.ts) - not under a Screen Style, which draws its own.
  const canvasBlur = editStore.canvas?.background === "blur" && !editStore.screenStyle;
  const {
    resolvePreviewAssetUrl,
    resolveTimelineFrame,
    resolveImageClipProxyUrl,
    resolveProjectCanvasUrl,
    resolveImageDisplayUrl,
    resolveImageThumbnailUrl,
    resolveVideoThumbnailUrl,
  } = useMediaAssetResolvers({ canvas: editStore.canvas, canvasBlur });
  // Stable (TransitionPreviewLayer's animation loop restarts whenever it changes).
  // During a clip handoff, the standby stands in for the player; mid-switch without one, the player's
  // own report still belongs to the clip it's leaving, so it reads as "not there yet".
  const getMainPlaybackState = useCallback(() => videoPlayerRef.current?.getPlaybackState() ?? null, []);
  const getMainVideoElement = useCallback(() => videoPlayerRef.current?.getVideoElement() ?? null, []);
  const getPlayerPlaybackState = useCallback(() => {
    const handoff = handoffRef.current;
    if (handoff?.isActive()) return handoff.state();
    const main = videoPlayerRef.current?.getPlaybackState() ?? null;
    if (main && previewSwitchPendingRef.current) return { ...main, src: null, time: pendingSeekTimeRef.current, hasFrame: false };
    return main;
  }, []);
  // The timeline's frame-accurate clip-boundary check reads this - null while it can't be trusted.
  const getTimelinePlayerTime = useCallback((): number | null => {
    const handoff = handoffRef.current;
    if (handoff?.isActive()) return handoff.state()?.time ?? null;
    if (previewSwitchPendingRef.current) return null;
    const main = videoPlayerRef.current?.getPlaybackState();
    return main && !main.seeking ? main.time : null;
  }, []);
  const isMainSwitching = useCallback(() => previewSwitchPendingRef.current, []);
  const seekMainPlayer = useCallback((time: number) => videoPlayerRef.current?.seek(time), []);

  // The exact output time right now - the on-screen clip's output start plus how far the player is
  // into it, read from the <video> itself. For per-frame preview (keyframed overlays); the
  // timeline's own currentOutputTime only updates a few times a second.
  const outputTimingRef = useRef<{ clips: Clip[]; activeId: string | null }>({ clips: [], activeId: null });
  outputTimingRef.current = { clips: editStore.playbackClips, activeId: activeClipEffects?.id ?? null };
  const getExactOutputTime = useCallback((): number | null => {
    const playback = getPlayerPlaybackState();
    const { clips, activeId } = outputTimingRef.current;
    const index = clips.findIndex((c) => c.id === activeId);
    if (!playback || index < 0) return null;
    let start = 0;
    for (let i = 0; i < index; i++) start += clipOutputDuration(clips[i]);
    const clip = clips[index];
    return start + sourceToOutputOffset(clip, Math.max(clip.start, Math.min(clip.end, playback.time)));
  }, [getPlayerPlaybackState]);
  const isSelectedVideoProject = !!selectedFile && isVideoProjectPath(selectedFile.sourcePath);
  const isEmptyVideoProject = isSelectedVideoProject && editStore.playbackClips.length === 0;
  // The player's bar and time readout follow the edit while the timeline editor is open —
  // including empty .briefvideo projects (0:00 / 0:00) so the raw 100-hour black canvas proxy
  // duration never leaks into the transport bar.
  const editingTimeline =
    (dockerMode === "file-tools" && (editStore.playbackClips.length > 0 || isSelectedVideoProject)) ||
    isSelectedVideoProject;
  // Its chapters on the edit's time; a changed one is re-anchored to the moment now under it, and
  // chapters on footage that's been cut out (not on the timeline) are kept as they are.
  const editChapters = editStore.chapters;
  const editClips = editStore.clips;
  const setEditChapters = editStore.setChapters;
  const playerEditTimeline = useMemo<EditTimeline | null>(() => {
    if (!editingTimeline) return null;
    if (editStore.playbackClips.length === 0) {
      return {
        duration: 0,
        getTime: () => 0,
        seek: () => {},
        chapters: [],
        onChaptersChange: () => {},
      };
    }
    const shown = outputChapters(editClips, editChapters);
    return {
      duration: totalOutputDuration,
      getTime: () => timelineTime() ?? getExactOutputTime(),
      seek: seekTimeline,
      chapters: shown,
      onChaptersChange: (next) => {
        const before = new Map(shown.map((c) => [c.id, c]));
        const cutOut = editChapters.filter((c) => !before.has(c.id));
        const kept = next.flatMap((c) => {
          const was = before.get(c.id);
          const original = editChapters.find((o) => o.id === c.id);
          if (was && original && Math.abs(was.time - c.time) < 1e-3) return [{ ...original, label: c.label }];
          const anchored = chapterAtOutputTime(editClips, c.time, c.label);
          return anchored ? [{ ...anchored, id: c.id }] : [];
        });
        setEditChapters([...cutOut, ...kept]);
      },
    };
  }, [editingTimeline, editStore.playbackClips.length, totalOutputDuration, getExactOutputTime, editClips, editChapters, setEditChapters]);

  // ---- Motion & Object tracking: hybrid VitTrack/Color-Rust engine, reusable named tracks,
  // instant lossless smoothing/scale/rotation re-baking, and interactive multi-anchor repair.
  const trackAnchorRef = useRef(0);
  const overlayForTracking = (kind: TrackKind, id: string) => {
    if (kind === "adjustment") {
      const l = editStore.adjustmentLayers.find((a) => a.id === id);
      const r = l?.region;
      return l && r
        ? { x: r.x, y: r.y, width: r.width, height: r.height, startTime: l.startTime, endTime: l.endTime, keyframes: r.keyframes, track: r.track }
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
    kind: TrackKind,
    id: string,
    keyframes: OverlayKeyframe[] | undefined,
    track: import("../utils/videoEditTypes").OverlayTrackInfo | undefined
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

  const startMotionTrack = (kind: TrackKind, id: string) => {
    const o = overlayForTracking(kind, id);
    if (!o) return;
    const t = currentTrackTime();
    if (o.endTime - o.startTime < 0.25) {
      setMessage("This overlay is only on screen for a moment - drag its end on the timeline to make it longer, then track");
      return;
    }
    if (t < o.startTime - 1e-3 || t > o.endTime + 1e-3) {
      setMessage("Move the playhead to a moment when the overlay is on screen, then track");
      return;
    }
    if (videoPlayerRef.current?.getPlaybackState()?.paused === false) videoPlayerRef.current.togglePlay();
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
    if (videoPlayerRef.current?.getPlaybackState()?.paused === false) videoPlayerRef.current.togglePlay();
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
            setTrackSession((s) => (s?.tracking?.jobId === jobId ? { ...s, tracking: { progress, jobId } } : s)),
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
          setTrackSession((s) => (s?.tracking?.jobId === jobId ? { ...s, tracking: { progress, jobId } } : s)),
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
        s && s.tracking?.jobId === jobId ? { ...s, tracking: null, error: /cancel/i.test(text) ? null : text } : s
      );
    }
  };

  const attachOverlayToTrack = (
    kind: TrackKind,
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
      frame: projectFrame,
    });
    const trackInfo: import("../utils/videoEditTypes").OverlayTrackInfo = {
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
    kind: TrackKind,
    overlayId: string,
    patch: { followScale?: boolean; followRotation?: boolean; smoothing?: number }
  ) => {
    const o = overlayForTracking(kind, overlayId);
    const existing = o?.track;
    if (!o || !existing) return;
    const asset = existing.trackId ? editStore.motionTracks.find((t) => t.id === existing.trackId) : undefined;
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
      frame: projectFrame,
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

  const clearOverlayTrack = (kind: TrackKind, overlayId: string) => {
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
        { anchorTime: asset.anchorTime, followScale: false, followRotation: false, smoothing: asset.smoothing, positionOnly: true, offset: { x: 0, y: 0 }, frame: projectFrame }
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
        { anchorTime: asset.anchorTime, followScale: true, followRotation: false, smoothing: asset.smoothing, offset, frame: projectFrame }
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

      // Automatically re-bake every overlay linked to this track so repairs propagate instantly!
      const rebake = (kind: TrackKind, id: string, o: { x: number; y: number; width: number; height: number; startTime: number; endTime: number; keyframes?: OverlayKeyframe[]; track?: import("../utils/videoEditTypes").OverlayTrackInfo }) => {
        const tr = o.track;
        if (!tr || tr.trackId !== trackId) return;
        const positionOnly = kind === "blur" || kind === "adjustment";
        const offset =
          tr.offsetX !== undefined && tr.offsetY !== undefined ? { x: tr.offsetX, y: tr.offsetY } : undefined;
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

  // ---- Adding a library file to the open video: dragged from the sidebar or from its "+" menu.
  // "insert" puts a video or picture on the timeline after the clip at the playhead, "end" after
  // the last clip, "overlay" shows a picture (or a video, as picture-in-picture) on the video -
  // at `at` (frame fractions) when dropped there - and sound always goes on its own track.
  const editingVideoRef = useRef(false);
  editingVideoRef.current = !!selectedFile && getFileCategory(selectedFile.name) === "video" && dockerMode === "file-tools";
  const addMediaToVideo = async (path: string, how: "insert" | "end" | "overlay", at?: { x: number; y: number; frameAspect: number }) => {
    const category = getFileCategory(path.split(/[\\/]/).pop() ?? path);
    const total = totalOutputDuration;
    const t = Math.max(0, Math.min(getPlayheadOutputTime(), total));
    const fileDuration = async () => {
      const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: path });
      const d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
      if (!Number.isFinite(d) || d <= 0) throw new Error("Couldn't read how long it is");
      return d;
    };
    try {
      if (category === "audio") {
        const d = await fileDuration();
        editStore.addAudioOverlay(path, d, t, Math.min(total, t + d));
        setMessage("Added on its own audio track at the playhead");
        return;
      }
      if (how !== "overlay") {
        let index = editStore.clips.length;
        if (how === "insert") {
          let end = 0;
          index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
          if (index <= 0) index = editStore.clips.length;
        }
        await editStore.insertClipAt(path, index);
        return;
      }
      // On the video, centred where it was dropped (or in the middle), a third of the frame wide.
      const frameAspect = at?.frameAspect ?? 16 / 9;
      const place = (aspect: number) => {
        const width = 0.33;
        const height = Math.min(1, (width * frameAspect) / aspect);
        const cx = at?.x ?? 0.5;
        const cy = at?.y ?? 0.5;
        return { x: Math.max(0, Math.min(1 - width, cx - width / 2)), y: Math.max(0, Math.min(1 - height, cy - height / 2)), width, height };
      };
      const start = total > 0 ? Math.max(0, Math.min(t, total - Math.min(5, total))) : 0;
      if (category === "image") {
        const size = await new Promise<{ w: number; h: number }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
          img.onerror = () => reject(new Error("Couldn't open the picture"));
          img.src = convertFileSrc(path);
        });
        const box = place(size.w / Math.max(1, size.h));
        setSelectedImageOverlayId(editStore.addImageOverlay(path, box.x, box.y, box.width, box.height, start, Math.min(total, start + 5)));
        return;
      }
      const [w, h] = await invoke<[number, number]>("video_frame_size", { sourcePath: path });
      const d = await fileDuration();
      const box = place(w / Math.max(1, h));
      setSelectedPipOverlayId(editStore.addPipOverlay(path, d, box.x, box.y, box.width, box.height, t, Math.min(total, t + d)));
    } catch (err) {
      setError(`Couldn't add ${path.split(/[\\/]/).pop()}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const [addMenuFor, setAddMenuFor] = useState<string | null>(null);

  // ---- From a phone: its "Add to timeline" button and Android's share sheet (see
  // phone_transfer_page.html). Phones are told which video is open, and offer "Add to timeline"
  // while there is one. Files arrive one at a time; a batch goes in after the clip at the playhead
  // in the order it was picked - each after the one before - and sound lines up on its own track
  // from the playhead. Every file gets an answer, so the phone can say where it really landed.
  const phoneTimelineName =
    selectedFile && getFileCategory(selectedFile.name) === "video" && dockerMode === "file-tools" ? selectedFile.name : null;
  useEffect(() => {
    void setPhoneTimeline(phoneTimelineName);
  }, [phoneTimelineName]);
  const phoneBatchRef = useRef<{ batch: string; index: number; audioAt: number; added: number } | null>(null);
  // Voice-over takes on the timeline, by the upload that brought them - a Retake swaps one out.
  const voiceTakesRef = useRef(new Map<string, string>());
  const placeFromPhoneRef = useRef<(file: IncomingStatus) => Promise<void>>(async () => {});
  placeFromPhoneRef.current = async (file) => {
    const keep = (why: string) => void reportPhonePlacement(file, false, why);
    if (!editingVideoRef.current || !file.path) return keep("No video is open in Briefcast — saved to your library");
    if (file.target === "voiceover") {
      let d = file.duration ?? NaN;
      if (!Number.isFinite(d) || d <= 0) {
        const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: file.path }).catch(() => ({} as Record<string, string>));
        d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
      }
      if (!Number.isFinite(d) || d <= 0) return keep("Briefcast couldn't read this take — saved to your library");
      const at = Math.max(0, Math.min(file.at ?? getPlayheadOutputTime(), totalOutputDuration));
      const replaced = file.replaces ? voiceTakesRef.current.get(file.replaces) : undefined;
      if (replaced) {
        editStore.deleteAudioOverlay(replaced);
        voiceTakesRef.current.delete(file.replaces!);
      }
      const end = Math.max(at + 0.1, Math.min(totalOutputDuration, at + d));
      voiceTakesRef.current.set(file.id, editStore.addAudioOverlay(file.path, d, at, end));
      setMessage(`${replaced ? "Retake" : "Voice-over"} from ${file.device_name} placed on its own track`);
      void reportPhonePlacement(file, true);
      return;
    }
    const category = getFileCategory(file.name);
    if (category !== "video" && category !== "image" && category !== "audio") {
      return keep("Not a picture, video or sound — saved to your library");
    }
    const batch = file.batch ?? file.id;
    let cursor = phoneBatchRef.current;
    if (!cursor || cursor.batch !== batch) {
      const t = Math.max(0, Math.min(getPlayheadOutputTime(), totalOutputDuration));
      let end = 0;
      let index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
      if (index <= 0) index = editStore.clips.length;
      cursor = phoneBatchRef.current = { batch, index, audioAt: t, added: 0 };
    }
    try {
      if (category === "audio") {
        const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: file.path });
        const d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
        if (!Number.isFinite(d) || d <= 0) return keep("Briefcast couldn't read this sound — saved to your library");
        const total = Math.max(totalOutputDuration, cursor.audioAt + d);
        editStore.addAudioOverlay(file.path, d, cursor.audioAt, Math.min(total, cursor.audioAt + d));
        cursor.audioAt += d;
      } else {
        if (!(await editStore.insertClipAt(file.path, cursor.index))) {
          return keep("Briefcast couldn't open this file — saved to your library");
        }
        cursor.index += 1;
      }
      cursor.added += 1;
      setMessage(
        cursor.added === 1
          ? `Added ${file.name} from ${file.device_name}`
          : `Added ${cursor.added} files from ${file.device_name} to the timeline`
      );
      void reportPhonePlacement(file, true);
    } catch (err) {
      keep(`Couldn't add it (${err instanceof Error ? err.message : String(err)}) — saved to your library`);
    }
  };
  // One at a time, in arrival order - a batch's files must not race each other into the timeline.
  useEffect(() => {
    let chain = Promise.resolve();
    const stop = onPhoneTimelineFile((file) => {
      chain = chain.then(() => placeFromPhoneRef.current(file)).catch(() => {});
    });
    return () => {
      stop();
      void setPhoneTimeline(null);
    };
  }, []);

  // Ctrl+V in the video editor: what was copied on the timeline (timelineClipboard.ts), pasted at
  // the playhead - or, when something else was copied since, that: files copied in Explorer
  // (videos go in as clips at the playhead, pictures onto the video, sound on its own track), or a
  // picture on the clipboard (a screenshot, an image copied in a browser), saved to the library's
  // Pasted folder and put on the video.
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  pasteRef.current = (e: ClipboardEvent) => {
    if (!editingVideoRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    const data = e.clipboardData;
    const text = data ? data.getData("text/plain") : null;
    const held = heldItemsFor(text);
    const t = Math.max(0, Math.min(getPlayheadOutputTime(), totalOutputDuration));
    if (held) {
      e.preventDefault();
      // Clips go in after the clip at the playhead.
      let end = 0;
      let index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
      if (index <= 0) index = editStore.clips.length;
      editStore.pasteItems(held, index, t);
      return;
    }
    if (text && isTimelineMarker(text)) return; // a copy from an older session - nothing held
    const hasFiles = !!data && (data.files.length > 0 || Array.from(data.types).includes("Files"));
    if (!hasFiles) return;
    e.preventDefault();
    const picture = data ? Array.from(data.files).find((f) => f.type.startsWith("image/")) : undefined;
    void (async () => {
      const paths = await invoke<string[]>("clipboard_file_paths").catch(() => [] as string[]);
      const usable = paths.filter((p) => ["video", "image", "audio"].includes(getFileCategory(p.split(/[\\/]/).pop() ?? p) ?? ""));
      if (usable.length > 0) {
        for (const path of usable) {
          // eslint-disable-next-line no-await-in-loop
          await addMediaToVideo(path, getFileCategory(path.split(/[\\/]/).pop() ?? path) === "image" ? "overlay" : "insert");
        }
        setMessage(usable.length === 1 ? "Pasted into the video" : `Pasted ${usable.length} files into the video`);
        return;
      }
      if (picture) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(picture);
        });
        const saved = await invoke<string>("save_pasted_image", { dataBase64: dataUrl, extension: picture.type.split("/")[1] ?? "png" });
        await addMediaToVideo(saved, "overlay");
        void handleDirectoryFiles();
        setMessage("Pasted the picture onto the video (saved in Pasted)");
        return;
      }
      if (paths.length > 0) setMessage("Only videos, pictures and sound can be pasted into a video");
    })().catch((err) => setError(`Couldn't paste: ${err instanceof Error ? err.message : String(err)}`));
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  // Unified selection in useEditorController guarantees mutual exclusion across overlays,
  // adjustment layers, and Stage scenes automatically — keep alias names for readability.
  const selectAdjustment = setSelectedAdjustmentId;
  const selectScene = setSelectedSceneId;
  // A click on the player around the picture (the black bars) lets go of the selected picture,
  // region or PiP - as a click on the picture away from them already does (VideoOverlayLayer) -
  // and, like that one, only deselects: the click doesn't also start or pause playback.
  // The split screen the selected layer belongs to (SplitArrangeBar).
  const [phonePreview] = usePhonePreview();
  const selectedSplitGroup =
    (selectedPipOverlayId ? editStore.pipOverlays.find((o) => o.id === selectedPipOverlayId)?.split?.group : undefined) ??
    (selectedImageOverlayId ? editStore.imageOverlays.find((o) => o.id === selectedImageOverlayId)?.split?.group : undefined);
  const selectedSplit = useMemo(() => {
    if (!selectedSplitGroup) return null;
    const { cells, settings } = splitGroupMembers(editStore.pipOverlays, editStore.imageOverlays, selectedSplitGroup);
    return settings && cells > 0 ? { group: selectedSplitGroup, cells, settings } : null;
  }, [selectedSplitGroup, editStore.pipOverlays, editStore.imageOverlays]);
  const hasPictureSelectionRef = useRef(false);
  hasPictureSelectionRef.current = !!(selectedImageOverlayId || selectedBlurOverlayId || selectedPipOverlayId);
  useEffect(() => {
    let swallowClick = false;
    const aroundPicture = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null;
      if (!el || !el.closest(".video-container") || el.closest("[data-video-frame]")) return false;
      return el.tagName === "VIDEO" || el.tagName === "CANVAS" || el.classList.contains("video-container");
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !hasPictureSelectionRef.current || !aroundPicture(e.target)) return;
      swallowClick = true;
      editor.clearSelection();
    };
    const onClick = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, [editor.clearSelection]);
  // Any clip's preview source as the player loads it - the primary file's already-resolved URL,
  // an image's proxy, or another video's asset URL (TransitionPreviewLayer compares this against
  // what the player actually has loaded).
  const resolveTimelineClipUrl = useCallback(
    (sourcePath: string): Promise<string> => {
      const open = selectedFileRef.current;
      if (open && sourcePath === open.sourcePath) return Promise.resolve(open.path);
      return open && isImageClipPath(sourcePath) ? resolveImageClipProxyUrl(sourcePath, open.sourcePath) : resolvePreviewAssetUrl(sourcePath);
    },
    [resolveImageClipProxyUrl, resolvePreviewAssetUrl]
  );

  // The video-tools timeline's own seek, extended to know *which file* it's seeking within -
  // once a clip can be dragged in from a different file than the one currently open, "seek to
  // this time" is ambiguous without also saying which file's timeline that time belongs to. Swaps
  // the player's actual source (via the imperative loadSource, not the `src` prop/selectedFile -
  // see VideoPlayerHandle's own comment for why) only when the target differs from what's already
  // loaded, so scrubbing within the same clip stays a plain, cheap seek.
  // `resume` (playback running from one clip into the next): keep playing even if the previous
  // clip ran to the very end of its file, which leaves the <video> paused in "ended".
  const handleSeekActiveFile = (sourcePath: string, time: number, resume = false) => {
    // Playback running on into the next clip: a warmed standby of it takes over on this very frame
    // (ClipHandoffLayer) while the player gets there, then the player lands where the standby is.
    const handoff = handoffRef.current;
    const bridged = !!handoff && resume && handoff.begin(sourcePath, time);
    if (!bridged && handoff?.isActive()) handoff.cancel();
    const target = () => (bridged && handoffRef.current?.isActive() ? handoffRef.current.targetTime() : time);
    pendingSeekTimeRef.current = time;
    // The playhead goes straight to the new spot. Until the player gets there it still reports the
    // clip it's leaving - for an image clip, a time at that clip's end, which the timeline read as
    // "already at the end of the next clip": the playhead leapt ahead, then fell back.
    setPlayheadSourceTime(time);
    if (previewSourcePathRef.current === sourcePath) {
      const player = videoPlayerRef.current;
      const state = player?.getPlaybackState();
      // Running straight on into a clip that starts where playback already is (a split) - no seek,
      // so no stutter.
      const continuous = resume && !!state && !state.paused && Math.abs(state.time - time) < 0.08;
      if (!continuous) player?.seek(target());
      if (resume) player?.play();
      return;
    }
    previewSourcePathRef.current = sourcePath;
    previewSwitchPendingRef.current = true;
    const settled = () => {
      if (previewSourcePathRef.current === sourcePath) previewSwitchPendingRef.current = false;
    };
    if (sourcePath === selectedFile?.sourcePath) {
      // Back to the primary file - its asset URL is already resolved (selectedFile.path).
      void (videoPlayerRef.current?.loadSource(selectedFile.path, target, selectedFile.sourcePath, resume || undefined) ?? Promise.resolve()).finally(settled);
      return;
    }
    resolveTimelineClipUrl(sourcePath)
      .then((url) => {
        // Dropped if the player has moved on while the URL resolved - opening a different file
        // resets previewSourcePathRef (effect above), and a late load here would otherwise swap
        // the newly opened video back out for this one.
        if (previewSourcePathRef.current !== sourcePath) return;
        return videoPlayerRef.current?.loadSource(url, target, isImageClipPath(sourcePath) ? undefined : sourcePath, resume || undefined);
      })
      .catch((error) => console.error("Failed to load preview source for", sourcePath, error))
      .finally(settled);
  };
  // Prepares every image clip's preview proxy, so playback crossing into a photo never stalls on its
  // first encode and transitions have the pictures they need. Two at a time - measured fastest with
  // full-size phone photos (2-3 at once; more only slow each other down) - which leaves the backend's
  // third slot (get_image_clip_proxy) for the photo actually under the playhead. Re-runs on every
  // edit, but anything already prepared is a cached promise - only newly added photos do any work.
  // Reports how far it is (utils/projectPrep.ts), which the "Making your video" screen waits on.
  // The canvas is a dependency: its size and Blur background decide which proxy each photo needs.
  useEffect(() => {
    const primaryPath = selectedFile?.sourcePath;
    if (!primaryPath || getFileCategory(selectedFile.name) !== "video") return;
    const imagePaths = Array.from(new Set(editStore.playbackClips.map((clip) => clip.sourcePath).filter(isImageClipPath)));
    const total = imagePaths.length;
    let cancelled = false;
    let done = 0;
    setWarm({ primaryPath, done, total });
    const queue = [...imagePaths];
    const worker = async () => {
      for (let imagePath = queue.shift(); imagePath; imagePath = queue.shift()) {
        if (cancelled) return;
        // eslint-disable-next-line no-await-in-loop
        await resolveImageClipProxyUrl(imagePath, primaryPath).catch((error) => console.error("Failed to prepare image clip preview", imagePath, error));
        if (cancelled) return;
        done += 1;
        setWarm({ primaryPath, done, total });
      }
    };
    void Promise.all([worker(), worker()]);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFile?.sourcePath, editStore.playbackClips, resolveImageClipProxyUrl, canvasBlur, editStore.canvas?.width, editStore.canvas?.height]);
  // Audio playlist controls (repeat/shuffle/autoplay-next) — see navigateAudio/handleAudioEnded.
  const [audioRepeatMode, setAudioRepeatMode] = useState<"off" | "all" | "one">("off");
  const [audioShuffle, setAudioShuffle] = useState<boolean>(false);
  const [audioAutoplayNext, setAudioAutoplayNext] = useState<boolean>(true);
  // Video autoplay-next-file — mirrors audioAutoplayNext, but there's no video repeat/shuffle UI,
  // so it's just the one flag. Driven by VideoPlayer's own Autoplay button/settings row (it can't
  // hold this itself since it fully remounts on every file change via `key={selectedFile.path}`).
  const [videoAutoplayNext, setVideoAutoplayNext] = useState<boolean>(true);
  // The "Nothing playing yet" home screen's backdrop (Settings > Appearance > "Home screen
  // background") - see HomeWorkspace.
  const [homeBackgroundStyle, setHomeBackgroundStyle] = useState<AppSettings["homeBackgroundStyle"]>(() => loadSettings().homeBackgroundStyle);

  // Playback positions used to live here as an audio-only ref; they're now in
  // utils/playbackResume.ts, which covers video too and survives an app restart. See
  // handleMediaTimeUpdate below for the write side and the `initialTime` prop for the read side.
  // Sourcepaths visited while shuffle is on, so "previous" can undo a shuffled "next" instead of
  // computing a sequential-order previous that wouldn't match what was actually just played.
  const shuffleHistoryRef = useRef<string[]>([]);
  // Lets stable (useCallback, empty-deps) callbacks passed down to VideoPlayer read whichever
  // file is *currently* selected without needing to be recreated every time it changes.
  const selectedFileRef = useRef(selectedFile);
  useEffect(() => {
    selectedFileRef.current = selectedFile;
  }, [selectedFile]);

  // Native window title shows what's open - "lecture.mp4 - Briefcast", the usual Windows order -
  // and goes back to plain "Briefcast" when nothing is.
  useEffect(() => {
    const title = selectedFile ? `${stripProjectExtension(selectedFile.name)} - Briefcast` : "Briefcast";
    getCurrentWebviewWindow()
      .setTitle(title)
      .catch((err) => console.error("Failed to set window title:", err));
  }, [selectedFile?.name]);


useEffect(() => {
  const setupListener = async () => {
    const unlisten = await listen('recording-stopped', async () => {
      // Flush and finalize any active phone camera capture if the overlay fell back to a direct stop.
      const phoneCapture = phoneCaptureRef.current;
      phoneCaptureRef.current = null;
      if (phoneCapture) {
        phoneCapture
          .stopRecording()
          .then(() => phoneCapture.finalize())
          .catch((err) => console.error("Error finalizing phone camera on overlay stop:", err));
      }
      clearActiveRecordingSession("main");
      
      // Play stop sound
      const audio = new Audio("/sounds/option-3.mp3");
      audio.play().catch(err => console.error("Error playing audio:", err));
      
      // Update main window state
      setIsRecording(false);
      setRecordingStartTime(null);
      setIsPaused(false);
      setPauseStartedAt(null);
      setPausedAccumulatedMs(0);
      setMessage("Recording stopped");

      // Stop monitoring if active
      if (isMonitoring) {
        try {
          await invoke("stop_monitoring_windows");
          setIsMonitoring(false);
        } catch (error) {
          console.error("Error stopping monitoring:", error);
        }
      }
      
      // Hide the overlay window and drop the toggle shortcut now that there's nothing to show
      const overlayWindow = await WebviewWindow.getByLabel('recording-overlay');
      if (overlayWindow) {
        await invoke("set_recording_overlay_capture_excluded", { excluded: false }).catch(() => {});
        await overlayWindow.hide();
      }
      setCanSwitchView(false);
      setActiveAudioLabel(null);
    });
    
    return unlisten;
  };

  let unlistenFn: (() => void) | undefined;
  setupListener().then(fn => {
    unlistenFn = fn;
  });

  return () => {
    if (unlistenFn) {
      unlistenFn();
    }
  };
}, [isMonitoring]);

  // Mirrors the recording-overlay window's own pause/resume buttons back into this window's state
  // - same "whichever window acted, sync the other one" idea as the recording-stopped listener
  // above, just for pause instead of stop.
  useEffect(() => {
    const unlistenPromise = listen<{ isPaused: boolean; pauseStartedAt: number | null; pausedAccumulatedMs: number }>(
      'recording-pause-changed',
      (event) => {
        if (event.payload.isPaused) {
          phoneCaptureRef.current?.pause();
        } else {
          phoneCaptureRef.current?.resume();
        }
        setIsPaused(event.payload.isPaused);
        setPauseStartedAt(event.payload.pauseStartedAt);
        setPausedAccumulatedMs(event.payload.pausedAccumulatedMs);
        updateActiveRecordingSession("main", {
          isPaused: event.payload.isPaused,
          pauseStartedAt: event.payload.pauseStartedAt,
          pausedAccumulatedMs: event.payload.pausedAccumulatedMs,
        });
        setMessage(event.payload.isPaused ? "Recording paused" : "Recording resumed");
      }
    );
    return () => {
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  // Listen for backend recording health events directly in the main window too (so even if the
  // overlay webview isn't open/alive, window-closed, camera-lost, audio fallback, and low disk
  // space are always handled cleanly).
  useEffect(() => {
    const u1 = listen<string>("recording-capture-status", (event) => {
      if (event.payload === "window-closed") {
        setMessage("Recording stopped because the captured window was closed.");
        void stopRecordingRef.current("main");
      } else if (event.payload === "camera-lost") {
        setError("Webcam disconnected mid-recording — screen and audio capture are continuing.");
      }
    });
    const u2 = listen<string>("recording-audio-fallback", (event) => {
      setActiveAudioLabel(null);
      if (activeRecMetaRef.current) {
        activeRecMetaRef.current.systemAudioLabel = null;
      }
      setMessage(event.payload || "Per-app audio isolation unavailable — recording all system audio.");
    });
    const u3 = listen<string>("recording-disk-low", (event) => {
      if (event.payload === "critical") {
        setError("Disk space is critically low (<150 MB) — stopping and saving your recording safely.");
        void stopRecordingRef.current("main");
      } else {
        setError("Disk space is running low (<500 MB left). Consider finishing your recording soon.");
      }
    });
    return () => {
      u1.then((fn) => fn());
      u2.then((fn) => fn());
      u3.then((fn) => fn());
    };
  }, []);

  // System-level app integrations (RAM readout, delayed update check, hidden-to-tray media pause,
  // post-recording popup actions, and opening docs generated from video tools).
  const { ramInfo, pendingUpdate, setPendingUpdate } = useDashboardSystemListeners({
    videoPlayerRef,
    onOpenConversionFile: setConversionFile,
    onOpenRecordingPlayback: (path, name) => loadFileForPlayback(path, name),
    onOpenRecordingEditor: (file, intent) => handleOpenVideoInEditor(file, intent),
    onOpenRecordingNotes: (file) => handleLinkNotes({ path: file.path, name: file.name, size: 0 }),
    onRecordingSavedToast: (_path, name) => {
      setMessage(`Saved "${name}" to your library`);
    },
    onOpenBriefcastDoc: async (docId) => {
      await refreshDocsIndex();
      setShareJob(null);
      setSelectedFile(null);
      setBoardScreen(null);
      setWhiteboardScreen(null);
      setVideoEditorScreen(null);
      setDocsScreen({ mode: "editor", docId });
    },
  });

  // ScreenshotOverlayWindow does the actual capture itself (it's the one holding the formData
  // by then) and reports the outcome back here purely for the toast — the sidebar refresh
  // already happens on its own via the existing refresh-file-list listener below, since
  // take_screenshot emits that on the backend regardless of which window called it.
  useEffect(() => {
    const setupListener = async () => {
      const unlisten = await listen<{ message: string; isError?: boolean }>('screenshot-captured', (event) => {
        if (event.payload.isError) {
          setError(event.payload.message);
        } else {
          setMessage(event.payload.message);
          setError("");
        }
      });
      return unlisten;
    };

    let unlistenFn: (() => void) | undefined;
    setupListener().then(fn => {
      unlistenFn = fn;
    });

    return () => {
      if (unlistenFn) {
        unlistenFn();
      }
    };
  }, []);

const setScreen = () => {
    invoke<WindowInfo[]>('capture_window_screenshots_by_title_command')
      .then((windowTitles) => {
        setWindowTitles(windowTitles);
        setSelectScreen(true);
      })
      .catch((error) => {
        console.error('Error capturing screenshots:', error);
        setError(`Failed to capture screenshots: ${error}`);
      });
};

  const unSetScreen = () => {
    setSelectScreen(false);
  };

  // A window captured on its own needs nothing done to it - it's recorded wherever it is, so
  // focus stays where the user has it. Only when a window is recorded as the screen area it covers
  // is it raised first (best effort: Windows' SetForegroundWindow restriction - see
  // openScreenshotOverlay below - can no-op, and the user can bring it forward themselves).
  const windowHwnd = (formData: any): number | null => {
    const raw = typeof formData.screen_size === 'string' && formData.screen_size.startsWith('window:')
      ? Number(formData.screen_size.slice('window:'.length))
      : NaN;
    return Number.isFinite(raw) && raw !== 0 ? raw : null;
  };
  const activateTargetWindowIfNeeded = async (formData: any): Promise<void> => {
    const hwnd = windowHwnd(formData);
    if (hwnd === null || captureCapsRef.current.window_isolated) return;
    await invoke('activate_and_open_window', { title: formData.window_title ?? '', hwnd });
    await new Promise(resolve => setTimeout(resolve, 500));
  };

  // Anything other than Full Screen always goes through the overlay - Window capture can't rely
  // on auto-focus at all (there's no "fix it after the fact" for a single frame, see
  // openScreenshotOverlay below), and Monitor capture gets the same confirm-before-capture beat
  // so nothing gets grabbed the instant a target is picked. Full Screen has no specific target to
  // confirm against, so it stays instant.
  //
  // Reads screen_size off `formData` (built moments ago from whatever target was just resolved)
  // rather than the ambient `screenSize` state - that state update and this call can land in the
  // same synchronous tick (e.g. clicking a window thumbnail), in which case reading the state
  // directly here would still see the *previous* selection.
  const handleTakeScreenshot = async (formData: any) => {
    // A window captured on its own is taken straight away, wherever it is - Briefcast's own
    // window included. The short wait lets the options dialog that was just closed leave the
    // screen first, so a screenshot of Briefcast shows Briefcast, not the dialog.
    const isolatedWindow = windowHwnd(formData) !== null && captureCapsRef.current.window_isolated;
    if (formData.screen_size !== 'fullscreen' && !isolatedWindow) {
      await openScreenshotOverlay(formData);
      return;
    }
    if (isolatedWindow) await new Promise(resolve => setTimeout(resolve, 250));
    try {
      const playShutterSound = () => {
        return new Promise<void>((resolve) => {
          const audio = new Audio("/sounds/option-3.mp3");
          audio.onended = () => resolve();
          audio.play().catch(() => resolve());
        });
      };
      // Fired off without awaiting — the capture itself shouldn't wait on playback finishing,
      // this is just audible feedback that something happened.
      playShutterSound();

      const savedPath = await invoke<string>("take_screenshot", { formData });
      const fileName = savedPath.split(/[\\/]/).pop() ?? savedPath;
      setMessage(`Screenshot saved: ${fileName}`);
      setError("");
    } catch (error) {
      console.error("Error taking screenshot:", error);
      setError(`Failed to take screenshot: ${error}`);
    }
  };

  // Replaces auto-focusing the target window (which routinely failed — see the module-level
  // comment on ScreenshotOverlayWindow.tsx for the Windows-level reason why) with a small
  // always-on-top overlay: the user brings the real target window forward themselves — genuine
  // user input always wins the focus fight a program can't — then confirms capture on the
  // overlay, which hides itself immediately before the actual frame grab so it's never part of
  // the captured pixels.
  //
  // screenshot-overlay is pre-declared in tauri.conf.json (visible: false) and only ever
  // shown/hidden from here on, exactly like recording-overlay — not created fresh via
  // `new WebviewWindow(...)` each time, which is an unproven path in this app (every other
  // overlay window already existed by the time anything tried to show it) and turned out to be
  // unreliable in practice. Data reaches it via an event rather than the URL, since the window
  // (and its listener) already exists long before any particular capture request does.
  const openScreenshotOverlay = async (formData: any) => {
    try {
      const overlayWindow = await WebviewWindow.getByLabel('screenshot-overlay');
      if (!overlayWindow) {
        setError('Screenshot overlay window is not available');
        return;
      }
      await overlayWindow.emit('screenshot-overlay-armed', { title: formData.window_title, formData });
      await overlayWindow.show();
      await overlayWindow.setFocus();
    } catch (error) {
      console.error('Error opening screenshot overlay:', error);
      setError(`Failed to open screenshot overlay: ${error}`);
    }
  };

  const {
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
  } = useRecordingController({
    isRecording,
    recordingStartTime,
    isPaused,
    pauseStartedAt,
    pausedAccumulatedMs,
    viewMode,
    canSwitchView,
    activeAudioLabel,
    isMicMuted,
    isMonitoring,
    recordType,
    videoDevices,
    separateWebcamCapture,
    phoneCaptureRef,
    activeRecMetaRef,
    setIsRecording,
    setRecordingStartTime,
    setIsPaused,
    setPauseStartedAt,
    setPausedAccumulatedMs,
    setCanSwitchView,
    setViewMode,
    setActiveAudioLabel,
    setIsMicMuted,
    setMarkerCount,
    setIsMonitoring,
    setError,
    setMessage,
    handleTakeScreenshot,
    activateTargetWindowIfNeeded,
  });

  // One library scan at a time: a burst of refresh events (a batch copy, a recording finishing)
  // runs at most one more scan after the current one, instead of stacking them up.
  const fileScanRef = useRef<{ running: boolean; again: boolean }>({ running: false, again: false });
  const handleDirectoryFiles = async () => {
    if (fileScanRef.current.running) {
      fileScanRef.current.again = true;
      return;
    }
    fileScanRef.current.running = true;
    try {
      do {
        fileScanRef.current.again = false;
        await scanDirectoryFiles();
      } while (fileScanRef.current.again);
    } finally {
      fileScanRef.current.running = false;
    }
  };

  const scanDirectoryFiles = async () => {
    try {
      const data = await invoke<FileMap>("list_briefcast_files");
      setFiles(data); 
    } catch (error) {
      console.error("Error getting files:", error);
      setError(`Failed to load files: ${error}`);
    } finally {
      setIsLoadingFiles(false);
    }
  };

	useEffect(() => {
		handleDirectoryFiles();
	}, []);

	// Best-effort, once per launch: self-heals absolute file paths baked into .edits.json/trash
	// manifest sidecars that no longer resolve (e.g. an image overlay's `src` left pointing at the
	// old Briefcast folder after a Settings > Storage relocation, or any file moved/renamed by hand
	// outside the app) - see repair_stale_file_references's own comment in utility.rs. Silent when
	// nothing needed fixing; only surfaces a message when it actually changed something, so this
	// isn't a mysterious toast on every ordinary launch.
	useEffect(() => {
		invoke<number>("repair_stale_file_references")
			.then((count) => {
				if (count > 0) setMessage(`Fixed ${count} file reference${count === 1 ? "" : "s"} broken by a previous move`);
			})
			.catch((error) => console.error("Failed to repair stale file references:", error));
	}, []);

	// Runs once per launch, not a background timer — same "check whenever it's opened" policy
	// the backend's purge_expired_trash itself is built around (see its own comment for why).
	useEffect(() => {
		const retentionDays = loadSettings().trashRetentionDays;
		invoke<number>("purge_expired_trash", { retentionDays })
			.catch((error) => console.error("Error purging expired trash:", error));
	}, []);

	// A recording can outlive this page: services/webview_recovery.rs reloads it if its renderer
	// crashes. Picking the running recording back up keeps the Stop button (and timer) working -
	// otherwise the page would offer Record, which the backend refuses while one is in progress.
	useEffect(() => {
		invoke<RecordingStatus>("get_recording_status")
			.then(({ recording, clock }) => {
				if (!recording || !clock) return;
				setIsRecording(true);
				if (clock.recordType) setRecordType(clock.recordType);
				setRecordingStartTime(clock.startedAt);
				setIsPaused(clock.pauseStartedAt !== null);
				setPauseStartedAt(clock.pauseStartedAt);
				setPausedAccumulatedMs(clock.pausedAccumulatedMs);
				setActiveAudioLabel(clock.systemAudioLabel ?? null);
				setCanSwitchView(Boolean(clock.canSwitchView));
				activeRecMetaRef.current = {
					recordType: clock.recordType || "sva",
					videoDevices: [],
					separateWebcamCapture: Boolean(clock.canSwitchView),
					canSwitchView: Boolean(clock.canSwitchView),
					systemAudioLabel: clock.systemAudioLabel ?? null,
				};
				setActiveRecordingSession({
					owner: "main",
					startedAt: clock.startedAt,
					isPaused: clock.pauseStartedAt !== null,
					pauseStartedAt: clock.pauseStartedAt,
					pausedAccumulatedMs: clock.pausedAccumulatedMs,
					stop: () => stopRecordingRef.current("main"),
				});
			})
			.catch((error) => console.error("Error checking for a recording in progress:", error));
	}, []);

	// Quitting Briefcast (main.rs) would end a recording in progress abruptly - its parts never
	// assembled into a file. So while recording (whether main, Whiteboard, or Live Display),
	// quitting asks first, and "Stop and quit" saves the recording properly before letting the quit through.
	const anyRecordingActive = isRecording || !!externalRecordingSession;
	useEffect(() => {
		if (!anyRecordingActive) return;
		return addCloseGuard(async (reason) => {
			if (reason === "release") return true;
			const stopAndQuit = await ask("A recording is in progress. Stop and save it, then quit Briefcast?", {
				title: "Recording in progress",
				kind: "warning",
				okLabel: "Stop and quit",
				cancelLabel: "Keep recording",
			});
			if (!stopAndQuit) return false;
			try {
				const active = getActiveRecordingSession();
				if (active && active.owner !== "main") {
					await active.stop();
				} else {
					await invoke("stop_recording");
				}
			} catch (error) {
				console.error("Error stopping recording before quitting:", error);
			}
			return true;
		});
	}, [anyRecordingActive]);

	const loadTrash = async () => {
		setIsLoadingTrash(true);
		try {
			const items = await invoke<TrashEntry[]>("list_trash");
			setTrashItems(items);
		} catch (error) {
			console.error("Error loading trash:", error);
			setError(`Failed to load trash: ${error}`);
		} finally {
			setIsLoadingTrash(false);
		}
	};

	// One-step "notes for this file" action from a file's 3-dot menu: create-and-link if nothing's
	// linked yet, jump straight in if exactly one doc is, or open the flyout (linkDocsMenuOpenFor)
	// if there's more than one - handled inline at the call site since the 2+ case needs UI state.
	const handleLinkNotes = async (file: FileEntry) => {
		setOpenMenu(null);
		const existing = linkedDocsByPath.get(file.path) ?? [];
		if (existing.length === 1) {
			setSelectedFile(null);
			setDocsScreen({ mode: "editor", docId: existing[0].id });
			return;
		}
		if (existing.length >= 2) {
			setLinkDocsMenuOpenFor(file.path);
			return;
		}
		try {
			const id = crypto.randomUUID();
			const title = `Notes for ${file.name}`;
			const Y = await import("yjs");
			const bytes = Array.from(Y.encodeStateAsUpdate(new Y.Doc()));
			await invoke("create_doc", { id, title, bytes });
			await invoke("link_doc_to_file", { id, filePath: file.path });
			await refreshDocsIndex();
			setSelectedFile(null);
			setDocsScreen({ mode: "editor", docId: id });
		} catch (error) {
			console.error("Failed to create linked notes:", error);
			setError(`Failed to create linked notes: ${error}`);
		}
	};

	// Manual escape hatch for the sidebar's "Files:" refresh button — the backend also watches the
	// Briefcast folder itself and emits refresh-file-list on external changes (see the
	// 'refresh-file-list' listener below), but this covers watcher failures/platforms without one,
	// and just gives an immediate, visible "yes, it's current" action for the user to reach for.
	const handleRefreshFiles = async () => {
		setIsRefreshingFiles(true);
		try {
			await Promise.all([handleDirectoryFiles(), loadTrash(), refreshDocsIndex()]);
		} finally {
			setIsRefreshingFiles(false);
		}
	};

	const handleDeleteFile = async (file: { name: string; path: string }) => {
		try {
			await invoke("move_to_trash", { path: file.path });
			if (selectedFile?.sourcePath === file.path) setSelectedFile(null);
			setOpenMenu(null);
			const { pinned, recent } = forgetFile(file.path);
			setPinnedPaths(pinned);
			setRecentPaths(recent);
			forgetPlaybackState(file.path);
			await handleDirectoryFiles();
			setMessage(`Moved to trash: ${formatFileName(file.name)}`);
		} catch (error) {
			console.error("Error deleting file:", error);
			setError(`Failed to delete file: ${error}`);
		}
	};

	const handleRestoreFromTrash = async (item: TrashEntry) => {
		try {
			await invoke("restore_from_trash", { trashedName: item.trashed_name });
			await Promise.all([loadTrash(), handleDirectoryFiles()]);
			setMessage(`Restored: ${formatFileName(item.name)}`);
		} catch (error) {
			console.error("Error restoring file:", error);
			setError(`Failed to restore file: ${error}`);
		}
	};

	const handleDeleteForever = async (item: TrashEntry) => {
		try {
			await invoke("delete_trash_item", { trashedName: item.trashed_name });
			await loadTrash();
		} catch (error) {
			console.error("Error permanently deleting file:", error);
			setError(`Failed to permanently delete file: ${error}`);
		}
	};

	const handleEmptyTrash = async () => {
		try {
			await invoke("empty_trash");
			await loadTrash();
			setMessage("Trash emptied");
		} catch (error) {
			console.error("Error emptying trash:", error);
			setError(`Failed to empty trash: ${error}`);
		}
	};

	const handleOpenTrash = () => {
		setActiveFileCategory("trash");
		setSelectedFilePaths(new Set());
		loadTrash();
	};

	useEffect(() => {
		const setupListener = async () => {
			const unlistenRefresh = await listen('refresh-file-list', () => {
			handleDirectoryFiles();
			});

			return () => {
			unlistenRefresh();
			};
		};

		let cleanupFn: (() => void) | undefined;
		setupListener().then(fn => {
			cleanupFn = fn;
		});

		return () => {
			if (cleanupFn) cleanupFn();
		};
	}, []);
  
	const toggleFileList = () => setShowFileList(prev => !prev);

	// `force` (double-click on Home): also leave a folder gallery and drop the "back to…" point, so
	// it always lands on the main home screen whatever was on top.
	const handleGoHome = (force?: boolean) => { if (force === true) { setSelectedFolder(null); setReturnPoint(null); } setSelectedFile(null); setBoardScreen(null); setDocsScreen(null); setWhiteboardScreen(null); setVideoEditorScreen(null); };
	const handleOpenBoard = () => { setSelectedFile(null); setBoardScreen({ mode: "home" }); setDocsScreen(null); setWhiteboardScreen(null); setVideoEditorScreen(null); };
	const handleOpenDocs = () => { setSelectedFile(null); setBoardScreen(null); setDocsScreen({ mode: "home" }); setWhiteboardScreen(null); setVideoEditorScreen(null); };
	const handleOpenWhiteboard = () => { setSelectedFile(null); setBoardScreen(null); setDocsScreen(null); setWhiteboardScreen({ mode: "home" }); setVideoEditorScreen(null); };
	const handleOpenVideoEditor = () => { setSelectedFile(null); setBoardScreen(null); setDocsScreen(null); setWhiteboardScreen(null); setVideoEditorScreen({ mode: "home" }); };
	// Opening a video from the Video Editor's landing screen: exactly the same load the sidebar
	// does, then two extra beats - stay in the editor (so the tool icon stays lit and "Back to
	// video editor" is offered), and open the tools panel straight away, since arriving via the
	// Video Editor already said "I'm here to edit" and shouldn't need the separate
	// "show tools for this file" click. Ordered after the await because loadFileForPlayback
	// resolves videoEditorScreen itself (see its own handling below).
	// `intent`: opened from one of the home's starters - the editor sets itself up for it once
	// the video has loaded (editorIntent.ts).
	const handleOpenVideoInEditor = async (file: { path: string; name: string }, intent?: EditorIntent): Promise<void> => {
		setEditorIntent(file.path, intent);
		await loadFileForPlayback(file.path, file.name);
		setVideoEditorScreen({ mode: "editing" });
		setDockerMode("file-tools");
	};
	// The Video Editor's "Open video from anywhere" - same OS picker as the docker's own
	// open-from-anywhere button, but filtered to video only, since anything else can't be edited
	// by the tool the user is standing in.
	const handleOpenExternalVideoForEditing = async (intent?: EditorIntent): Promise<void> => {
		try {
			const selected = await openFileDialog({
				multiple: false,
				filters: [{ name: "Video", extensions: FILE_CATEGORY_EXTENSIONS.video }],
			});
			if (!selected || Array.isArray(selected)) return; // cancelled

			const name = selected.split(/[\\/]/).pop() ?? selected;
			if (getFileCategory(name) !== "video") {
				await showMessageDialog(`"${name}" isn't a video file the editor can open.`, {
					title: 'Unsupported file',
					kind: 'warning',
				});
				return;
			}

			await handleOpenVideoInEditor({ path: selected, name }, intent);
		} catch (error) {
			console.error('Error opening video for editing:', error);
			setError(`Failed to open video: ${error}`);
		}
	};
	const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsInitialTarget>("appearance");
	const handleOpenSettings = (initialSection: SettingsInitialTarget = "appearance") => {
		setSettingsInitialSection(initialSection);
		setShowSettings(true);
	};
	const handleCloseSettings = () => setShowSettings(false);
	// Settings apply immediately to the current session too, not just future ones — otherwise
	// saving a new default file extension/type wouldn't visibly do anything until next launch.
	const handleSettingsSaved = (settings: ReturnType<typeof loadSettings>) => {
		setFileExt(settings.defaultFileExt);
		setRecordType(settings.defaultRecordType);
		setAnnotationEnabled(settings.enableAnnotationTool);
		setHomeBackgroundStyle(settings.homeBackgroundStyle);
		setShowRecordingDocker(settings.showRecordingDocker);
		setShowRecordingPanelButtons(settings.showRecordingPanelButtons);
		setShowDockerStatusBar(settings.showDockerStatusBar);
		setIncludeSystemAudio(settings.defaultIncludeSystemAudio);
		setResolutionWidth(settings.defaultResolutionWidth);
		setFramerate(settings.defaultFramerate);
		setOverlayShape(settings.cameraOverlayShape);
		setOverlayPosition(settings.cameraOverlayPosition);
		setOverlaySize(settings.cameraOverlaySize);
		setSeparateWebcamCapture(settings.separateWebcamCapture);
		setTrackClicks(settings.trackClicks);
		setAudioDevice(settings.defaultAudioDevice);
		setVideoDevices(settings.defaultVideoDevices);
	};
	// After the Briefcast folder itself has been relocated (see SettingsModal's Storage section):
	// re-list from the new location, and drop whatever's currently open - its sourcePath was inside
	// the old root and no longer resolves to anything now that everything has actually moved.
	const handleStorageChanged = () => {
		handleDirectoryFiles();
		setSelectedFile(null);
	};

	// System-wide screen annotation & Privacy Shield orchestration (overlay window lifecycle,
	// live blur rule syncing, and cross-window events).
	const {
		annotationEnabled,
		setAnnotationEnabled,
		annotationDrawMode,
		hasActiveBlur,
		toggleAnnotationDrawMode,
		handleToggleAnnotationFromUI,
	} = useAnnotationController({
		isRecording: isRecording || !!externalRecordingSession,
		showSettings,
		onOpenSettings: handleOpenSettings,
	});

	// Scale background thumbnail/media decode concurrency down while recording or annotating so
	// simultaneous Video Editor + Recording + Annotation never starves pointer/overlay responsiveness.
	const recordingActiveNow = isRecording || !!externalRecordingSession;
	useEffect(() => {
		syncInteractiveResourceBudget({ isRecording: recordingActiveNow, isAnnotating: annotationDrawMode });
		return () => {
			syncInteractiveResourceBudget({ isRecording: false, isAnnotating: false });
		};
	}, [recordingActiveNow, annotationDrawMode]);

	// Flips the panel-buttons visibility and persists it directly - bypassing the Settings modal's
	// "must click Save" flow is the whole point here, so the next time Settings is opened it should
	// still show the state this shortcut/checkbox last left it in, not silently revert on save.
	const toggleRecordingPanelButtons = useCallback(() => {
		setShowRecordingPanelButtons((prev) => {
			const next = !prev;
			saveSettings({ ...loadSettings(), showRecordingPanelButtons: next });
			return next;
		});
	}, []);

	// handleStartRecording/handleStopRecording (and the bottom bar's name/format below) are
	// recreated or reassigned on every render, so a stable (empty-deps) hotkey callback can't
	// reference them directly without capturing a stale first-render snapshot forever - this ref
	// is refreshed after every render instead (same pattern as selectedFileRef above) so the
	// hotkey handler, registered once, always acts on the latest values.
	const recordingHotkeyRef = useRef({
		isRecording: isRecording || !!externalRecordingSession, startRecording: handleStartRecording, stopRecording: handleStopRecording,
		fileName, fileExt,
	});
	useEffect(() => {
		recordingHotkeyRef.current = {
			isRecording: isRecording || !!externalRecordingSession, startRecording: handleStartRecording, stopRecording: handleStopRecording,
			fileName, fileExt,
		};
	});

	// recordTypeOverride: the tray's "Start recording" submenu picks the setup and starts in one go.
	const handleRecordingToggleHotkey = useCallback((recordTypeOverride?: string) => {
		const s = recordingHotkeyRef.current;
		if (s.isRecording) {
			void s.stopRecording();
			return;
		}
		if (recordTypeOverride) setRecordType(recordTypeOverride);
		void (async () => {
			try {
				// Built in Rust from the settings file (services/recording_setup.rs) - the same request
				// a start with no window gets, so the two can't drift. It records the whole screen,
				// skipping EnhancedScreenOptions' target picker (see the note on the record shortcut).
				const request = await invoke<Record<string, unknown>>("get_current_setup_request", {
					recordTypeOverride: recordTypeOverride ?? null,
				});
				// The name and format in the bottom bar belong to this take only and are never saved,
				// so with a window open they win - as they always have.
				const fileExt = s.fileExt?.toLowerCase();
				void s.startRecording({
					...request,
					file_name: s.fileName || request.file_name,
					...(fileExt && formatSuitsRecordType(fileExt, String(request.record_type)) ? { file_ext: fileExt } : {}),
				});
			} catch (err) {
				console.error("Couldn't build the recording request:", err);
				setError(`Failed to start recording: ${err}`);
			}
		})();
	}, []);

	// Every system-wide shortcut lands here as an action (registered by Rust - see
	// services/globalShortcuts.ts). One subscription for the window's life; the handlers are read
	// through a ref so a press always acts on the latest render's state. Presentation cuts are
	// handled by services/presentation.ts, which subscribes on its own.
	const shortcutHandlersRef = useRef<Partial<Record<ShortcutAction, () => void>>>({});
	shortcutHandlersRef.current = {
		'record-toggle': () => handleRecordingToggleHotkey(),
		'record-pause-toggle': () => {
			if (!isRecording && !externalRecordingSession) return;
			const pausedNow = isRecording ? isPaused : Boolean(externalRecordingSession?.isPaused);
			if (pausedNow) void handleResumeRecording();
			else void handlePauseRecording();
		},
		'record-mic-mute': () => {
			if (!isRecording) return;
			void handleToggleMicMute();
		},
		'record-marker': () => {
			if (!isRecording) return;
			void handleAddMarker();
		},
		'panel-buttons-toggle': toggleRecordingPanelButtons,
		'snip': () => {
			startSnip().then((started) => {
				if (!started) {
					void handleTakeScreenshot({ screen_size: 'fullscreen', format: 'png', quality: 'high', window_title: 'Full Screen' });
				}
			}).catch((err) => setError(`Couldn't start a screenshot: ${err}`));
		},
		'copy-text': () => {
			void handleToggleAnnotationFromUI('ocr');
		},
		'annotation-toggle': () => {
			if (annotationEnabled) void toggleAnnotationDrawMode();
		},
		'blur-window': () => {
			if (annotationEnabled) invoke('screen_blur_toggle_window').catch((err) => console.error('Blur window:', err));
		},
		'overlay-toggle': () => void toggleOverlayVisibility(),
		'view-switch': () => void switchViewRef.current('toggle'),
	};
	useEffect(() => onGlobalShortcut((action) => shortcutHandlersRef.current[action]?.()), []);

	// A shortcut another app holds would otherwise just silently do nothing.
	useEffect(() => onShortcutFailures((failures) => setError(describeShortcutFailures(failures))), []);

	// The live setup is what Ctrl+Shift+R, the tray and the phone remote record with - and Rust
	// builds that start request itself (services/recording_setup.rs), so every part of it is written
	// through to the settings file as it changes. Bottom bar and Settings are therefore one setting.
	// "c" is only the screenshot flow's brief detour, never a recording setup to keep. Devices are
	// saved by the pickers themselves (BottomDocker), on an explicit pick only: an automatic fallback
	// to the first device while the usual one is unplugged must not overwrite the user's choice.
	useEffect(() => {
		updateSettings({
			...(["sva", "sa", "s", "va", "v", "a"].includes(recordType) ? { defaultRecordType: recordType } : {}),
			defaultIncludeSystemAudio: includeSystemAudio,
			defaultResolutionWidth: resolutionWidth,
			defaultFramerate: framerate,
			cameraOverlayShape: overlayShape,
			cameraOverlayPosition: overlayPosition,
			cameraOverlaySize: overlaySize,
			separateWebcamCapture,
			trackClicks,
		});
	}, [recordType, includeSystemAudio, resolutionWidth, framerate, overlayShape, overlayPosition, overlaySize, separateWebcamCapture, trackClicks]);

	// The tray icon's menu (services/tray.rs) - it can be used with this window hidden in the tray.
	// Also the work Rust queued for this page (services/main_window.rs): a start that needs a page
	// (the phone camera) or an error to show, from a shortcut/tray/remote press while no window
	// existed. The queue is pulled once the listeners are in place - pushed events could arrive
	// before them and be lost.
	const mainActionRef = useRef<(payload: { action: string; recordType?: string; message?: string }) => void>(() => {});
	mainActionRef.current = (payload) => {
		switch (payload.action) {
			case "record":
				if (!recordingHotkeyRef.current.isRecording) handleRecordingToggleHotkey(payload.recordType);
				break;
			case "stop":
				if (recordingHotkeyRef.current.isRecording) handleRecordingToggleHotkey();
				break;
			case "screenshot":
				startSnip().then((started) => {
					if (!started) {
						void handleTakeScreenshot({ screen_size: 'fullscreen', format: 'png', quality: 'high', window_title: 'Full Screen' });
					}
				}).catch((err) => setError(`Couldn't start a screenshot: ${err}`));
				break;
			case "quit":
				void quitApp();
				break;
			case "error":
				if (payload.message) setError(payload.message);
				break;
			case "recording-saved":
				if (payload.message) markFileRecent(payload.message);
				break;
		}
	};
	useEffect(() => {
		let disposed = false;
		const unlisteners: Array<() => void> = [];
		void (async () => {
			for (const event of ["tray-action", "main-action"]) {
				const fn = await listen<{ action: string; recordType?: string; message?: string }>(event, ({ payload }) => mainActionRef.current(payload));
				if (disposed) fn();
				else unlisteners.push(fn);
			}
			if (disposed) return;
			const pending = await invoke<Array<{ action: string; recordType?: string; message?: string }>>("take_main_window_actions").catch(() => []);
			pending.forEach((payload) => mainActionRef.current(payload));
		})();
		return () => {
			disposed = true;
			unlisteners.forEach((fn) => fn());
		};
	}, []);

	// (The tray's red dot and the recording-only shortcuts are set by the recording commands
	// themselves - services/recording_session.rs - so they're right whoever starts or stops.)

	// ---- The phone app's Remote, Voice-over and Beam (phone_transfer_page.html). Phones mirror this
	// window's state: recording (with a pause-aware elapsed snapshot the phone ticks on from, so the
	// two clocks never have to agree), the screen/camera view, and the open video's playback. It goes
	// out when something meaningful changes - checked twice a second, a few bytes each time.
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
		const playback = phoneTimelineName || isPlayableMedia ? videoPlayerRef.current?.getPlaybackState() : null;
		const playerTitle = phoneTimelineName ?? (isPlayableMedia && selectedFile ? selectedFile.name : null);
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
			// What a Record press will capture, and with which camera - the phone's Remote picks both.
			mode: recordType,
			cameraSource: videoDevices.includes(PHONE_CAMERA_DEVICE) ? "phone" : videoDevices.length ? "pc" : "none",
			phoneCam: getPhoneCameraState().status,
		};
	};
	useEffect(() => {
		let last = "";
		const send = () => {
			const state = remoteSnapshotRef.current();
			// The elapsed time ticks on by itself on the phone - only a change of state is news.
			const key = JSON.stringify({ ...state, elapsedMs: 0 });
			if (key === last) return;
			last = key;
			void broadcastToPhones("remote_state", state);
		};
		send();
		const timer = window.setInterval(send, 500);
		return () => window.clearInterval(timer);
	}, []);

	// The playhead to timeline time `t` - on the clips as they play, so a project made only of scenes
	// (on its blank canvas) seeks too. What the scene panel uses to show a beat at rest.
	const seekPlaybackTime = (t: number) => {
		let acc = 0;
		const clips = editStore.playbackClips;
		for (let i = 0; i < clips.length; i++) {
			const d = clipOutputDuration(clips[i]);
			if (acc + d > t + 1e-3 || i === clips.length - 1) {
				handleSeekActiveFile(clips[i].sourcePath, outputOffsetToSource(clips[i], Math.min(d, Math.max(0, t - acc))));
				return;
			}
			acc += d;
		}
	};

	// Timeline time -> the clip and source time under it, for the remote's Retake (which goes back to
	// where the take it replaces began).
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

	// Studio Silence: while a voice-over take rolls, everything this window plays is muted, so the
	// phone's mic hears only the voice - then each element goes back to exactly how it was. If the
	// phone vanishes mid-take, a failsafe brings the sound back.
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
		const retakeAt = typeof requestedAt === "number" && Number.isFinite(requestedAt) ? requestedAt : null;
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
		studioSilenceRef.current = { muted, failsafe: window.setTimeout(endStudioSilence, 15 * 60_000) };
		videoPlayerRef.current?.play();
		void broadcastToPhones("voiceover", { state: "rolling", at, startedAt: Date.now() });
	};

	// The computer cameras that were picked before the phone took over, so "Computer camera" on the
	// Remote goes back to exactly those.
	const pcCamerasRef = useRef<string[]>([]);
	const remoteActionRef = useRef<(command: PhoneRemoteCommand) => void>(() => {});
	remoteActionRef.current = (command) => {
		const editing = editingVideoRef.current;
		switch (command.action) {
			case "record.mode":
				if (!isRecording && ["sva", "sa", "s", "va", "v", "a"].includes(String(command.value))) setRecordType(String(command.value));
				break;
			case "camera.source":
				if (isRecording) break;
				if (command.value === "phone") {
					// The phone app is about to offer its camera over its own connection.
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
				if (editing || videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current?.togglePlay();
				break;
			case "seek": {
				const delta = Number(command.value) || 0;
				if (!delta) break;
				if (editing) {
					document.dispatchEvent(new KeyboardEvent("keydown", { key: delta < 0 ? "ArrowLeft" : "ArrowRight", bubbles: true }));
				} else {
					const pb = videoPlayerRef.current?.getPlaybackState();
					if (pb) videoPlayerRef.current?.seek(Math.max(0, Math.min(pb.duration || Infinity, pb.time + delta)));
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
				if (!editing && videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.playPrevious();
				break;
			case "player.next":
				if (!editing && videoPlayerRef.current?.getPlaybackState()) videoPlayerRef.current.playNext();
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
			setMessage(clip.opened ? `Opened a link from ${clip.device_name}` : `Copied from ${clip.device_name}: “${clip.text.slice(0, 60)}${clip.text.length > 60 ? "…" : ""}”`)
		);
		return () => {
			stopRemote();
			stopClip();
		};
	}, []);

	// Screenshots: Alt+Shift+S from any app opens the screen picker, and the picker reports back
	// here when it's done (commands/snip.rs emits snip-done; null means cancelled).
	useEffect(() => {
		const unlisten = listen<SnipResult | null>('snip-done', (event) => {
			if (!event.payload) return;
			const name = event.payload.path.split(/[\\/]/).pop() ?? event.payload.path;
			setError('');
			setMessage(event.payload.copied ? `Screenshot saved and copied to the clipboard: ${name}` : `Screenshot saved: ${name}`);
		});
		const unlistenOcr = listen<{ text: string; lineCount: number; wordCount: number; copied: boolean }>('snip-ocr-done', (event) => {
			const res = event.payload;
			if (!res) return;
			setError('');
			if (res.copied && res.text.trim()) {
				setMessage(`Copied ${res.lineCount} ${res.lineCount === 1 ? 'line' : 'lines'} (${res.wordCount} ${res.wordCount === 1 ? 'word' : 'words'}) of text to the clipboard.`);
			} else if (!res.text.trim()) {
				setMessage('No text detected in the selected area.');
			}
		});
		return () => {
			unlisten.then((fn) => fn());
			unlistenOcr.then((fn) => fn());
		};
	}, []);

	const handleTogglePdfFullscreen = async () => {
		const next = !isPdfFullscreen;
		setIsPdfFullscreen(next);
		try {
			await appWindow.setFullscreen(next);
		} catch (err) {
			console.error('Failed to toggle window fullscreen:', err);
		}
	};

	const handleWhiteboardPresentingChange = useCallback(async (presenting: boolean, wantFullscreen: boolean) => {
		setIsWhiteboardPresenting(presenting);
		try {
			if (presenting && wantFullscreen) {
				whiteboardEnteredFullscreenRef.current = true;
				await appWindow.setFullscreen(true);
			} else if (!presenting && whiteboardEnteredFullscreenRef.current) {
				whiteboardEnteredFullscreenRef.current = false;
				await appWindow.setFullscreen(false);
			}
		} catch (err) {
			console.error('Failed to toggle whiteboard presentation fullscreen:', err);
		}
	}, []);

	// Ensure leaving Whiteboard editor always restores sidebar + window fullscreen state.
	useEffect(() => {
		if (whiteboardScreen?.mode === "editor") return;
		if (isWhiteboardPresenting || whiteboardEnteredFullscreenRef.current) {
			void handleWhiteboardPresentingChange(false, false);
		}
	}, [whiteboardScreen, isWhiteboardPresenting, handleWhiteboardPresentingChange]);

  // Shared by the sidebar (files already in the Briefcast library) and the "open file from
  // anywhere" picker below — both just need a raw filesystem path turned into a playable URL.
	// The Video Editor's "Create video" - a new project (services/video_edits.rs) in the library,
	// seeded with one clip per picked image (or none, for a blank timeline), opened straight into
	// the editor. Errors are thrown back to NewVideoProjectDialog so it can show them in place.
	const [isNewVideoProjectOpen, setIsNewVideoProjectOpen] = useState(false);
	const [newVideoInitialPhotos, setNewVideoInitialPhotos] = useState<string[] | undefined>(undefined);
	const openNewVideoProjectDialog = (initialPhotos?: string[]) => {
		setNewVideoInitialPhotos(initialPhotos?.length ? initialPhotos : undefined);
		setIsNewVideoProjectOpen(true);
	};
	const handleCreateBlankVideoProject = async () => {
		const today = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
		await handleCreateVideoProject({
			name: `Video ${today}`,
			frame: { width: 1920, height: 1080 },
			imagePaths: [],
			options: { imageDuration: 3, kenBurns: true, transition: null },
		});
	};
	// The "Making your video" screen (ProjectPrepOverlay) - its progress lives in utils/projectPrep.ts,
	// so only whether it's up is Dashboard state. While it's up the dialog is hidden but kept, so a
	// failure brings it back with every choice in place.
	const [isMakingVideo, setIsMakingVideo] = useState(false);
	const [isNewVideoDialogHidden, setIsNewVideoDialogHidden] = useState(false);
	const prepAbortRef = useRef<AbortController | null>(null);
	const handleCancelMakingVideo = useCallback(() => {
		prepAbortRef.current?.abort();
	}, []);
	const handleCreateVideoProject = async (request: NewVideoProjectRequest): Promise<void> => {
		const runId = crypto.randomUUID();
		const started = performance.now();
		const controller = new AbortController();
		prepAbortRef.current = controller;
		// Each step's time goes to app.log, so a slow machine's report says where the time went.
		const logStep = (label: string) =>
			void invoke("report_frontend_event", { message: `create video: ${label} at ${Math.round(performance.now() - started)}ms` }).catch(() => {});
		// The screen opens now - before anything slow - and the dialog steps aside.
		startPrep({ id: runId, name: request.name, thumbs: request.thumbs ?? [] });
		setIsMakingVideo(true);
		setIsNewVideoDialogHidden(true);
		let projectPath: string;
		let state;
		try {
			state = request.prepare
				? ((await request.prepare((step, done = 0, total = 0) => updatePrep(runId, { step, done, total }), controller.signal)) ?? createProjectState(request.imagePaths, request.options))
				: createProjectState(request.imagePaths, request.options);
			if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
			logStep("project built");
			updatePrep(runId, { step: "Saving the project…", done: 0, total: 0 });
			projectPath = await invoke<string>("create_video_project", {
				name: request.name,
				width: request.frame.width,
				height: request.frame.height,
				editStateJson: JSON.stringify(state),
			});
		} catch (error) {
			// Back to the dialog, everything still chosen, with the reason shown there.
			if (prepAbortRef.current === controller) prepAbortRef.current = null;
			endPrep(runId);
			setIsMakingVideo(false);
			setIsNewVideoDialogHidden(false);
			throw error;
		}
		if (prepAbortRef.current === controller) prepAbortRef.current = null;
		setIsNewVideoProjectOpen(false);
		setIsNewVideoDialogHidden(false);
		// What "ready" waits for: every distinct photo on the new timeline prepared to play (the
		// preparation effect below reports that for whatever timeline is open).
		const expectedPhotos = new Set(state.clips.map((clip) => clip.sourcePath).filter(isImageClipPath)).size;
		updatePrep(runId, { step: "Opening the editor…", primaryPath: projectPath, expectedPhotos, editorOpened: false });
		try {
			// Opens underneath the screen, which stays until the photos are ready (or "Start editing now").
			await handleOpenVideoInEditor({ path: projectPath, name: projectPath.split(/[\\/]/).pop() ?? projectPath });
			updatePrep(runId, { editorOpened: true });
			logStep("editor open");
		} catch (error) {
			endPrep(runId);
			setIsMakingVideo(false);
			setError(`The video was made, but couldn't be opened: ${error instanceof Error ? error.message : error}`);
		} finally {
			// The library re-listing waits until the editor is up - its re-render of the whole library
			// competed with opening the project and made Create feel slow.
			void handleDirectoryFiles();
		}
	};
	const handleMakingVideoFinished = useCallback(() => {
		const run = getPrep();
		if (run) {
			void invoke("report_frontend_event", { message: `create video: screen closed (photos ${run.expectedPhotos})` }).catch(() => {});
			endPrep(run.id);
		}
		setIsMakingVideo(false);
	}, []);
	// Back to where the user was after a reload (sleep/wake, a recovered WebView, Ctrl+R) rather
	// than the home screen - see sessionRestore.ts. Restored once on mount; saving only starts
	// after that attempt, so the empty first render can't overwrite what's about to be restored.
	const workspaceRestoredRef = useRef(false);
	useEffect(() => {
		const saved = loadWorkspace();
		if (!saved) {
			workspaceRestoredRef.current = true;
			return;
		}
		(async () => {
			try {
				if (saved.file) {
					await loadFileForPlayback(saved.file.path, saved.file.name);
					// loadFileForPlayback leaves the Video Editor unless it was already open.
					setVideoEditorScreen(saved.videoEditor);
				} else if (saved.videoEditor) setVideoEditorScreen(saved.videoEditor);
				else if (saved.docs) setDocsScreen(saved.docs);
				else if (saved.whiteboard) setWhiteboardScreen(saved.whiteboard);
				else if (saved.board) setBoardScreen(saved.board);
				setDockerMode(saved.dockerMode);
			} catch (error) {
				console.error("Couldn't restore the previous workspace:", error);
			} finally {
				workspaceRestoredRef.current = true;
			}
		})();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		if (!workspaceRestoredRef.current) return;
		saveWorkspace({
			file: selectedFile ? { path: selectedFile.sourcePath, name: selectedFile.name } : null,
			videoEditor: videoEditorScreen,
			docs: docsScreen,
			whiteboard: whiteboardScreen,
			board: boardScreen,
			dockerMode,
		});
	}, [selectedFile, videoEditorScreen, docsScreen, whiteboardScreen, boardScreen, dockerMode]);
	const loadFileForPlayback = async (filePath: string, fileName: string) => {
	// PowerPoint files (.pptx/.ppt) open directly in Briefcast Whiteboard as editable slides.
	if (isOpenablePresentation(fileName)) {
		setMessage(`Opening ${fileName} in Whiteboard…`);
		await new Promise((resolve) => setTimeout(resolve, 0));
		try {
			const { openPresentationFile } = await import("../utils/whiteboardFileImport");
			const { whiteboardId } = await openPresentationFile(filePath, fileName, {
				onProgress: (label) => setMessage(`${fileName}: ${label}`),
			});
			handleOpenWhiteboard();
			setWhiteboardScreen({ mode: "editor", whiteboardId });
			setMessage("");
		} catch (error) {
			console.error("Error opening presentation:", error);
			setMessage("");
			setError(`Couldn't open ${fileName}: ${error instanceof Error ? error.message : error}`);
		}
		return;
	}
	// Document files (.docx/.md/.txt) open in Briefcast Docs - converted into a Briefcast document,
	// or the one already made from the same unchanged file - rather than in another app.
	if (isOpenableDocument(fileName)) {
		setMessage(`Opening ${fileName}…`);
		try {
			const { openDocumentFile } = await import("../utils/docFileImport");
			const { docId } = await openDocumentFile(filePath, fileName);
			handleOpenDocs();
			setDocsScreen({ mode: "editor", docId });
			setMessage("");
			void refreshDocsIndex();
		} catch (error) {
			console.error("Error opening document:", error);
			setMessage("");
			setError(`Couldn't open ${fileName}: ${error instanceof Error ? error.message : error}`);
		}
		return;
	}
	try {
		// Images (including HEIC/HEIF, auto-decoded to a cached PNG - see resolveImageDisplayUrl)
		// resolve through their own path; everything else is the plain convert_file_path_to_url +
		// convertFileSrc round-trip.
		const fileUrl = getFileCategory(fileName) === "image"
			? await resolveImageDisplayUrl({ name: fileName, path: filePath })
			: isVideoProjectPath(filePath)
				? await resolveProjectCanvasUrl(filePath)
				: convertFileSrc(await invoke<string>("convert_file_path_to_url", { filepath: filePath }));

		// Update the selected file state
		setSelectedFile({
		path: fileUrl,
		name: fileName,
		sourcePath: filePath
		});
		setBoardScreen(null);
		setDocsScreen(null);
		setWhiteboardScreen(null);
		// Opening another video while the Video Editor is open stays in the editor (jumping from
		// clip to clip is ordinary editing); opening anything it can't edit - an image, a PDF -
		// leaves it, since the tool has nothing to do with what's now on screen.
		setVideoEditorScreen((prev) => (prev && getFileCategory(fileName) === "video" ? { mode: "editing" } : null));
		// The player starts over on the file's own picture - the timeline must re-seat playback on
		// its first clip (see forgetTimelineBootstrap).
		forgetTimelineBootstrap(filePath);
		// A project has nothing to show but its timeline (its own picture is a blank canvas), so it
		// always opens in the editor.
		if (isVideoProjectPath(filePath)) {
			setVideoEditorScreen({ mode: "editing" });
			setDockerMode("file-tools");
			window.dispatchEvent(new Event(SHOW_DOCKER_EVENT));
		} else if (getFileCategory(fileName) === "video" && editorOpenByVideoRef.current.has(filePath)) {
			// Back to a video seen earlier this session: its editor as it was left (see
			// editorOpenByVideoRef). The timeline puts the playhead back too (leftAtByFile).
			const wasOpen = editorOpenByVideoRef.current.get(filePath);
			setDockerMode(wasOpen ? "file-tools" : "record");
			if (wasOpen) window.dispatchEvent(new Event(SHOW_DOCKER_EVENT));
		}
		setRecentPaths(recordFileOpened(filePath, { name: fileName }));
		setExternalFiles((prev) => {
			const existing = prev[filePath];
			return {
				...prev,
				[filePath]: { path: filePath, name: fileName, size: existing?.size, modified: existing?.modified },
			};
		});
		void invoke<{ sizeBytes: number; modifiedMs?: number }>("get_file_info", { path: filePath })
			.then((info) => {
				if (info && typeof info.sizeBytes === "number") {
					const updated = recordExternalFile({
						path: filePath,
						name: fileName,
						size: info.sizeBytes,
						modified: info.modifiedMs ?? undefined,
					});
					setExternalFiles(updated);
				}
			})
			.catch(() => {});
		// Remembered per category so clicking the sidebar's Video/Audio/Image/Pdf/Documents tab can
		// bring this file back later (see restoreLastOpenedForCategory below), rather than leaving
		// whatever unrelated file happens to be on screen when the tab changes.
		const openedCategory = getFileCategory(fileName);
		if (openedCategory) recordLastOpenedFile(openedCategory, { path: filePath, name: fileName });
	} catch (error) {
		console.error('Error loading file:', error);
		setError(`Failed to load file: ${error}`);
	}
	};

	// A plain click on a sidebar file. Mid-edit it would swap the editor out for that file, so it
	// asks first - same prompt as opening a folder (openFolderGallery).
	const openFileFromSidebar = async (file: FileEntry): Promise<void> => {
		if (editingVideoRef.current && file.path !== selectedFile?.sourcePath) {
			const proceed = await ask(`You are about to open "${file.name}". The video you're editing will be closed.`, {
				title: "Open file?",
				kind: "warning",
				okLabel: "Open",
				cancelLabel: "Close",
			});
			if (!proceed) return;
		}
		await handleFileClick(file);
	};

	const handleFileClick = async (file: FileEntry) => {
		await loadFileForPlayback(file.path, file.name);
	};

	// Fired by VideoTimelineDocker's Save button once export_trimmed_video finishes - same
	// refresh-list-then-select-the-result shape as ConversionDialog's onConverted below, since
	// this is exactly the same kind of event (a new file appeared in the library, backed by a
	// real render already sitting on disk). The video that was being edited is left exactly as it
	// was; this just adds its trimmed/cut sibling alongside it.
	// Background exports (exportQueue.ts): each finished file joins the library; nothing jumps away
	// from what's being edited - the exports panel offers to open, show or share it.
	const libraryRefreshRef = useRef<() => void>(() => {});
	libraryRefreshRef.current = () => void handleDirectoryFiles();
	useEffect(() => {
		installCloseGuards();
		// What this page is doing that can't carry on without it - the window is kept (only hidden)
		// in the tray while any of these is true. A plain recording isn't one: Rust runs it.
		const stopBlocking = addReleaseBlocker(() => {
			if (phoneCaptureRef.current) return "the phone camera is being recorded";
			if (getPresentationState().active) return "the live display is on";
			if (studioSilenceRef.current) return "a voice-over take is rolling";
			return null;
		});
		installGlobalCloseGuard();
		const stopListening = onJobFinished((job) => {
			libraryRefreshRef.current();
			setMessage(`Exported ${formatFileName(job.resultPath?.split(/[\\/]/).pop() ?? job.title)}`);
		});
		return () => {
			stopBlocking();
			stopListening();
		};
	}, []);
	const [shareJob, setShareJob] = useState<ExportJob | null>(null);

	const handleVideoExported = async (newPath: string, newFileName: string) => {
		await handleDirectoryFiles();
		if (isVideoProjectPath(newPath)) {
			setMessage(`Opened project in editor: ${formatFileName(newFileName)}`);
			await handleOpenVideoInEditor({ path: newPath, name: newFileName });
			return;
		}
		setMessage(`Saved edited video: ${formatFileName(newFileName)}`);
		await loadFileForPlayback(newPath, newFileName);
	};

	// Fired by ImageEditor's "Save a copy" once save_edited_image finishes - same
	// refresh-list-then-select-the-result shape as handleVideoExported above; the source image is
	// left untouched, this just adds its edited sibling alongside it.
	const handleImageSaved = async (newPath: string, newFileName: string) => {
		await handleDirectoryFiles();
		setMessage(`Saved edited image: ${formatFileName(newFileName)}`);
		await loadFileForPlayback(newPath, newFileName);
	};

	const handleOpenImageWithBoard = async (file: { path: string; name: string; sourcePath: string }) => {
		try {
			// Find a non-colliding name for the new board
			let existingBoards: { id: string; name: string }[] = [];
			try {
				existingBoards = await invoke<{ id: string; name: string }[]>("list_boards");
			} catch {}
			const baseName = file.name.replace(/\.[^/.]+$/, "");
			let boardName = `Design (${baseName})`;
			let counter = 1;
			while (existingBoards.some((b) => b.name.toLowerCase() === boardName.toLowerCase())) {
				counter++;
				boardName = `Design (${baseName} ${counter})`;
			}

			// Generate a fresh unique board ID, retrying with a new UUID if an id collision ever occurs
			let id = crypto.randomUUID();
			let doc = createEmptyBoardDocument(id, boardName);
			for (let attempt = 0; attempt < 5; attempt++) {
				try {
					await invoke("create_board", { id, name: doc.name, json: JSON.stringify(doc) });
					break;
				} catch (err) {
					if (attempt === 4) throw err;
					id = crypto.randomUUID();
					doc = createEmptyBoardDocument(id, boardName);
				}
			}

			let assetFileName: string;
			let naturalWidth = 0;
			let naturalHeight = 0;

			if (imageEditStore.doc?.baseImageOverride) {
				const dataUrl = imageEditStore.doc.baseImageOverride;
				const comma = dataUrl.indexOf(",");
				const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
				const bin = atob(b64);
				const bytes = new Uint8Array(bin.length);
				for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
				assetFileName = await invoke<string>("save_board_image_bytes", {
					boardId: id,
					assetId: crypto.randomUUID(),
					bytes: Array.from(bytes),
					ext: "png",
				});
				naturalWidth = imageEditStore.doc.baseWidth;
				naturalHeight = imageEditStore.doc.baseHeight;
			} else {
				assetFileName = await invoke<string>("import_board_image", {
					boardId: id,
					sourcePath: file.sourcePath,
					assetId: crypto.randomUUID(),
				});
				const size = await new Promise<{ width: number; height: number }>((resolve) => {
					const img = new Image();
					img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
					img.onerror = () => resolve({ width: 800, height: 600 });
					img.src = convertFileSrc(file.path);
				});
				naturalWidth = size.width;
				naturalHeight = size.height;
			}

			const boardImg = createDefaultBoardImage(crypto.randomUUID(), assetFileName, naturalWidth, naturalHeight, 0, 0);
			if (imageEditStore.doc?.baseImageOverride) {
				boardImg.backgroundColor = "transparent";
			}
			boardImg.x = Math.round((doc.canvasWidth - boardImg.width) / 2);
			boardImg.y = Math.round((doc.canvasHeight - boardImg.height) / 2);
			doc.images = [boardImg];

			// Persist the design document with the placed image
			await invoke("save_board", { id, json: JSON.stringify(doc) });
			setSelectedFile(null);
			setBoardScreen({ mode: "editor", boardId: id });
		} catch (err) {
			console.error("Failed to open image in Design:", err);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	const handleOpenVideoFrameInDesign = async (file: { name: string; sourcePath: string }) => {
		try {
			const video = videoPlayerRef.current?.getVideoElement();
			if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
				setError("Wait for the video frame to load before opening it in Design.");
				return;
			}
			const canvas = document.createElement("canvas");
			canvas.width = video.videoWidth;
			canvas.height = video.videoHeight;
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("Canvas 2D context unavailable");
			ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
			if (!blob) throw new Error("Failed to capture current video frame");
			const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));

			let existingBoards: { id: string; name: string }[] = [];
			try {
				existingBoards = await invoke<{ id: string; name: string }[]>("list_boards");
			} catch {}
			const baseName = file.name.replace(/\.[^/.]+$/, "");
			let designName = `Thumbnail (${baseName})`;
			let counter = 1;
			while (existingBoards.some((b) => b.name.toLowerCase() === designName.toLowerCase())) {
				counter++;
				designName = `Thumbnail (${baseName} ${counter})`;
			}

			const id = crypto.randomUUID();
			const doc = {
				...createEmptyBoardDocument(id, designName),
				canvasWidth: 1280,
				canvasHeight: 720,
				backgroundMode: "gradient" as const,
				backgroundColor: "#0f172a",
				backgroundGradient: { from: "#0f172a", to: "#312e81", angleDeg: 135 },
				padding: 0,
			};
			await invoke("create_board", { id, name: doc.name, json: JSON.stringify(doc) });

			const assetFileName = await invoke<string>("save_board_image_bytes", {
				boardId: id,
				assetId: crypto.randomUUID(),
				bytes,
				ext: "png",
			});
			const maxW = 1060;
			const maxH = 596;
			const scale = Math.min(maxW / canvas.width, maxH / canvas.height);
			const fitW = Math.round(canvas.width * scale);
			const fitH = Math.round(canvas.height * scale);
			const boardImg = createDefaultBoardImage(
				crypto.randomUUID(),
				assetFileName,
				canvas.width,
				canvas.height,
				Math.round((doc.canvasWidth - fitW) / 2),
				Math.round((doc.canvasHeight - fitH) / 2)
			);
			boardImg.width = fitW;
			boardImg.height = fitH;
			boardImg.padding = 0;
			boardImg.borderWidth = 2;
			boardImg.borderColor = "#ffffff";
			boardImg.cornerRadius = 20;
			boardImg.backgroundColor = "transparent";
			boardImg.shadow = { blur: 36, offsetX: 0, offsetY: 16, color: "rgba(0,0,0,0.42)" };
			doc.images = [boardImg];

			await invoke("save_board", { id, json: JSON.stringify(doc) });
			setSelectedFile(null);
			setDockerMode("record");
			setBoardScreen({ mode: "editor", boardId: id });
		} catch (err) {
			console.error("Failed to open video frame in Design:", err);
			setError(err instanceof Error ? err.message : String(err));
		}
	};

	// Small icon shown next to a file name in the home-screen "From your library" preview list, the
	// sidebar file list, and the "Now open" banner.
	const categoryIcon = (category: FileCategory | null): React.ReactNode =>
		FILE_CATEGORY_TABS.find((tab) => tab.category === category)?.icon ?? <IoDocumentText size={18} />;

	// A distinct color per category, matching categoryIcon 1:1 - gives the sidebar's otherwise
	// text-only file rows a quick, scannable visual cue for "what kind of file is this" at a
	// glance, the same job the old per-row emoji (formatFileName's icon) used to do less legibly.
	const CATEGORY_ICON_COLOR: Record<FileCategory, string> = {
		video: "text-violet-500 dark:text-violet-400",
		audio: "text-pink-500 dark:text-pink-400",
		image: "text-emerald-500 dark:text-emerald-400",
		pdf: "text-red-500 dark:text-red-400",
		document: "text-blue-500 dark:text-blue-400",
	};
	const categoryIconColorClassName = (category: FileCategory | null): string =>
		category ? CATEGORY_ICON_COLOR[category] : "text-neutral-400 dark:text-neutral-500";

	// Each library file's folder, looked up at once (findFileFolder walks every folder).
	const folderByPath = useMemo(() => new Map(Object.entries(files).flatMap(([folder, list]) => list.map((f) => [f.path, folder] as const))), [files]);
	const folderOfPath = useCallback((path: string) => folderByPath.get(path) ?? null, [folderByPath]);
	// "Tidy up library" (TidyLibraryDialog) - from the Video Editor's home.
	const [tidyOpen, setTidyOpen] = useState(false);
	const libraryVideoFiles = useMemo(() => allLibraryFiles.filter((file) => getFileCategory(file.name) === "video"), [allLibraryFiles]);
	const libraryImageClipFiles = useMemo(() => allLibraryFiles.filter((file) => isImageClipPath(file.path)), [allLibraryFiles]);
	const libraryClipVideoFiles = useMemo(() => libraryVideoFiles.filter((file) => !isVideoProjectPath(file.path)), [libraryVideoFiles]);
	const openHomeItem = (item: HomeItem) => {
		if (item.kind === "file") {
			const file = libraryFilesByPath.get(item.id);
			if (file) {
				handleFileClick(file);
			} else {
				void loadFileForPlayback(item.id, item.name);
			}
		} else if (item.kind === "doc") {
			handleOpenDocs();
			setDocsScreen({ mode: "editor", docId: item.id });
		} else if (item.kind === "whiteboard") {
			handleOpenWhiteboard();
			setWhiteboardScreen({ mode: "editor", whiteboardId: item.id });
		} else if (item.kind === "board") {
			handleOpenBoard();
			setBoardScreen({ mode: "editor", boardId: item.id });
		} else {
			// Legacy standalone mindmaps open seamlessly inside Whiteboard via idempotent migration.
			void import("../utils/mindmapMigration")
				.then(({ openOrMigrateLegacyMindmap }) => openOrMigrateLegacyMindmap(item.id))
				.then((whiteboardId) => {
					handleOpenWhiteboard();
					setWhiteboardScreen({ mode: "editor", whiteboardId });
				})
				.catch((err) => {
					console.error("Failed to open legacy mindmap in Whiteboard:", err);
					setError(`Couldn't migrate mind map into Whiteboard: ${err instanceof Error ? err.message : String(err)}`);
				});
		}
	};
	// Cross-links (contexts/ItemLinksContext): every viewer's "Linked" control lands here to switch
	// to the other end, whatever it is.
	const openLinkedItem = (target: ItemRef) => {
		if (target.kind === "file") {
			const wanted = normalizePath(target.id);
			const file = allLibraryFiles.find((f) => normalizePath(f.path) === wanted);
			if (file) handleFileClick(file);
			return;
		}
		openHomeItem({ kind: target.kind, id: target.id } as HomeItem);
	};
	const HOME_KIND: Record<Exclude<HomeItem["kind"], "file">, { label: string; icon: React.ReactNode; color: string }> = {
		doc: { label: "Document", icon: <IoDocumentTextOutline size={18} />, color: "text-blue-500 dark:text-blue-400" },
		whiteboard: { label: "Whiteboard", icon: <IoGitNetworkOutline size={18} />, color: "text-amber-500 dark:text-amber-400" },
		mindmap: { label: "Mind map", icon: <IoMapOutline size={18} />, color: "text-teal-500 dark:text-teal-400" },
		board: { label: "Design", icon: <IoImagesOutline size={18} />, color: "text-emerald-500 dark:text-emerald-400" },
	};
	// Length shown next to each audio/video row's size - probed only for those (at most
	// HOME_LIST_SIZE) rows, never the whole library.
	const libraryPreviewDurations = useMediaDurations(
		homeFiles.filter((file) => {
			const category = getFileCategory(file.name);
			return category === "video" || category === "audio";
		})
	);

	// Flattened, sidebar-order file list for a category — spans all folders, not just the one
	// the currently selected file happens to live in, so prev/next still works when a category
	// is split across multiple folders.
	const getFlatFilesForCategory = (category: FileCategory): FileEntry[] =>
		Object.values(files)
			.flat()
			.filter((file) => getFileCategory(file.name) === category);

	// Switching to a sidebar category tab reopens whatever was last open under it, so the tabs
	// behave like the per-type workspaces they look like rather than only re-filtering the file
	// list while some unrelated file stays on screen. Paired with the resume positions above, that
	// means clicking Video mid-way through a podcast and clicking back to Audio lands exactly where
	// each was left.
	//
	// Deliberately conservative about *not* acting:
	//   - nothing remembered for the category, or the file list hasn't loaded yet: leave the main
	//     pane exactly as it is, rather than blanking out whatever the user is looking at.
	//   - the remembered file is gone from disk (deleted/moved outside the app): drop the entry so
	//     the tab stops trying, and leave the pane alone this time.
	//   - it's already what's open: don't reload it, which would restart playback from the resume
	//     point and throw away the live player's position.
	const restoreLastOpenedForCategory = async (category: FileCategory) => {
		const last = getLastOpenedFile(category);
		if (!last) return;

		const categoryFiles = getFlatFilesForCategory(category);
		// An empty list here means "not loaded yet" as often as it means "none left", and forgetting
		// the entry on the former would quietly lose it, so only treat a *populated* list that's
		// missing the file as proof it's gone.
		if (categoryFiles.length === 0) return;
		if (!categoryFiles.some((file) => file.path === last.path)) {
			forgetLastOpenedFile(category);
			return;
		}

		if (selectedFileRef.current?.sourcePath === last.path) return;
		await loadFileForPlayback(last.path, last.name);
	};

	// Cycles to the previous/next image relative to whatever's currently selected, wrapping
	// around at either end (matches how most image viewers handle prev/next at the boundaries).
	//
	// `images` is `getFlatFilesForCategory`'s raw order - whatever list_briefcast_files' own
	// std::fs::read_dir happened to return (no sort applied on either side), which is an NTFS
	// directory-enumeration order, not a guaranteed name/date order. Confirmed directly (both the
	// on-screen "Next (→)" button and the keyboard Down/Right arrows, which call this with the
	// exact same direction=1) that walking that raw order forward from a file lands on what a
	// user reading the gallery grid perceives as the PREVIOUS tile, not the next one - so `next`/
	// `previous` here are named for what they mean to the caller (Next button, Right/Down arrow =
	// "forward"), and the sign flip below is what makes that match raw array order rather than
	// fight it.
	const navigateImage = (direction: 1 | -1) => {
		if (!selectedFile) return;
		const images = getFlatFilesForCategory("image");
		if (images.length === 0) return;
		const currentIndex = images.findIndex((file) => file.path === selectedFile.sourcePath);
		if (currentIndex === -1) return;
		const nextIndex = (currentIndex - direction + images.length) % images.length;
		const next = images[nextIndex];
		loadFileForPlayback(next.path, next.name);
	};

	// Persists the currently-playing file's position on every tick, keyed by its filesystem path —
	// read back in the `initialTime` passed to VideoPlayer below so navigating away and back
	// (leaving for Docs/Board/home, switching sidebar tabs, or an accidental prev/next tap)
	// resumes instead of restarting. Applies to video and audio alike; the persistence itself,
	// including the throttling that keeps ~4 ticks/sec off localStorage, lives in
	// utils/playbackResume.ts. Stable identity (empty deps) so VideoPlayer's own timeupdate
	// listener doesn't get torn down and re-attached on every unrelated Dashboard re-render.
	const handleMediaTimeUpdate = useCallback((time: number) => {
		const current = selectedFileRef.current;
		if (!current || isVideoProjectPath(current.sourcePath)) return;
		const category = getFileCategory(current.name);
		if (category === "video" || category === "audio") {
			recordPlaybackPosition(current.sourcePath, time);
		}
	}, []);

	// Prev/next for audio — shuffle-aware. Manual navigation (arrow keys, the sidebar buttons)
	// always wraps at the ends; auto-advance-on-end (handleAudioEnded below) opts out of that via
	// `wrap: false` unless repeat-all is on, so a non-repeating playlist actually stops instead of
	// looping forever.
	const navigateAudio = (direction: 1 | -1, options?: { wrap?: boolean }) => {
		const wrap = options?.wrap ?? true;
		const current = selectedFileRef.current;
		if (!current) return;
		const tracks = getFlatFilesForCategory("audio");
		if (tracks.length === 0) return;
		const currentIndex = tracks.findIndex((file) => file.path === current.sourcePath);
		if (currentIndex === -1) return;

		let nextIndex: number;
		if (direction === -1 && audioShuffle && shuffleHistoryRef.current.length > 0) {
			// Undo the last shuffled "next" rather than computing a sequential-order previous,
			// which wouldn't match whatever was actually played before this.
			const previousPath = shuffleHistoryRef.current.pop() as string;
			const foundIndex = tracks.findIndex((file) => file.path === previousPath);
			nextIndex = foundIndex === -1 ? currentIndex : foundIndex;
		} else if (audioShuffle && tracks.length > 1) {
			if (direction === 1) shuffleHistoryRef.current.push(current.sourcePath);
			do {
				nextIndex = Math.floor(Math.random() * tracks.length);
			} while (nextIndex === currentIndex);
		} else {
			nextIndex = currentIndex + direction;
			if (nextIndex < 0) {
				if (!wrap) return;
				nextIndex = tracks.length - 1;
			} else if (nextIndex >= tracks.length) {
				if (!wrap) return;
				nextIndex = 0;
			}
		}

		const next = tracks[nextIndex];
		loadFileForPlayback(next.path, next.name);
	};

	// Repeat-one is handled natively via <video loop> on VideoPlayer (see its `loop` prop below)
	// — 'ended' never even fires in that case, so it doesn't need to be special-cased here.
	const handleAudioEnded = useCallback(() => {
		const current = selectedFileRef.current;
		if (!current || getFileCategory(current.name) !== "audio") return;
		if (audioRepeatMode === "one") return;
		if (audioRepeatMode !== "all" && !audioAutoplayNext) return; // just stop, like today
		navigateAudio(1, { wrap: audioRepeatMode === "all" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [audioRepeatMode, audioAutoplayNext, audioShuffle, files]);

	const cycleAudioRepeatMode = (): void => {
		setAudioRepeatMode((prev) => (prev === "off" ? "all" : prev === "all" ? "one" : "off"));
	};

	// Video equivalent of navigateAudio — no shuffle/repeat-all for video, so this is the simple
	// sequential-with-wrap form (matches navigateImage's shape).
	const navigateVideo = (direction: 1 | -1, options?: { wrap?: boolean }) => {
		const wrap = options?.wrap ?? true;
		const current = selectedFileRef.current;
		if (!current) return;
		const videos = getFlatFilesForCategory("video");
		if (videos.length === 0) return;
		const currentIndex = videos.findIndex((file) => file.path === current.sourcePath);
		if (currentIndex === -1) return;
		let nextIndex = currentIndex + direction;
		if (nextIndex < 0) {
			if (!wrap) return;
			nextIndex = videos.length - 1;
		} else if (nextIndex >= videos.length) {
			if (!wrap) return;
			nextIndex = 0;
		}
		const next = videos[nextIndex];
		loadFileForPlayback(next.path, next.name);
	};

	// Video equivalent of handleAudioEnded — advances to the next video in the list when the
	// player's own Autoplay toggle is on. No repeat mode for video, so a non-wrapping advance
	// (stops at the last file rather than looping) is the only behavior.
	//
	// Suppressed entirely while the video-tools timeline panel is open: autoplaying away from the
	// video someone is mid-edit on is disorienting (the player silently switches out from under
	// them) and is also what was quietly discarding in-session undo/redo history - see
	// useVideoEditStore's per-path history cache for the other half of that fix.
	const handleVideoEnded = useCallback(() => {
		const current = selectedFileRef.current;
		if (!current || getFileCategory(current.name) !== "video") return;
		if (!videoAutoplayNext) return;
		if (dockerMode === "file-tools") return;
		navigateVideo(1, { wrap: false });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [videoAutoplayNext, files, dockerMode]);

	// Single onEnded handed to VideoPlayer for both audio and video playback — each of the two
	// handlers above bails immediately if the file that just ended isn't its category, so exactly
	// one of them actually does anything on any given call.
	const handleMediaEnded = useCallback(() => {
		// A file watched to the end has no position worth resuming - without this it would reopen a
		// second before the end and immediately end again. Done before the auto-advance handlers
		// below, which may change what selectedFileRef points at.
		const finished = selectedFileRef.current;
		if (finished) clearPlaybackPosition(finished.sourcePath);
		handleAudioEnded();
		handleVideoEnded();
	}, [handleAudioEnded, handleVideoEnded]);

	// Arrow-key navigation — only active while an image or audio file is the currently displayed
	// one, so it doesn't hijack arrow keys elsewhere (video seeking, PDF page turns, form inputs).
	// Suppressed for images while the image tools panel is open (dockerMode === "file-tools"):
	// ImageEditor.tsx binds its own arrow-key handler there to nudge a selected annotation object,
	// and this listener - being on `document` same as that one, with no relation between the two -
	// would otherwise ALSO fire for the exact same keypress and flip to the next/previous file out
	// from under whatever the user was actually trying to nudge.
	useEffect(() => {
		if (!selectedFile) return;
		const category = getFileCategory(selectedFile.name);
		if (category !== "image" && category !== "audio") return;
		if (category === "image" && dockerMode === "file-tools") return;

		const handleKeyDown = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;

			if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
				e.preventDefault();
				if (category === "audio") navigateAudio(-1);
				else navigateImage(-1);
			} else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
				e.preventDefault();
				if (category === "audio") navigateAudio(1);
				else navigateImage(1);
			}
		};

		document.addEventListener("keydown", handleKeyDown);
		return () => document.removeEventListener("keydown", handleKeyDown);
	}, [selectedFile, files, audioShuffle, dockerMode]);

	// Escape clears the current multi-selection - the sidebar's checkbox multi-select and the
	// image gallery's Ctrl/Shift-click selection (ImageFolderGallery.tsx) are the same
	// selectedFilePaths Set, so this one shortcut covers both. Only attached while there's
	// actually a selection to clear, and skipped while focus is in a text field (the search box,
	// an inline rename, a new-folder name) so it doesn't steal Escape from whatever that field's
	// own handler - or its default browser behavior - would otherwise do with it.
	useEffect(() => {
		if (selectedFilePaths.size === 0) return;

		const handleEscape = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			const target = e.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
			setSelectedFilePaths(new Set());
		};

		document.addEventListener("keydown", handleEscape);
		return () => document.removeEventListener("keydown", handleEscape);
	}, [selectedFilePaths.size]);

	// Closes a file row's 3-dot menu (and its Move-to/Link-notes submenus) on a click anywhere
	// else, or on Escape - previously it only closed via its own toggle button or by picking an
	// action, so clicking away (or even just wanting out without picking anything) left it stuck
	// open. pointerdown, not click, so a press that's opening a *different* row's menu doesn't get
	// eaten by this one closing first (same reasoning as ImageFolderGallery.tsx's own outside-click
	// handler for its context menu) - and it never fires for the toggle button's own click in the
	// first place, since that handler already calls stopPropagation.
	useEffect(() => {
		if (!openMenu) return;

		const close = (e: Event) => {
			if (e instanceof KeyboardEvent && e.key !== "Escape") return;
			setOpenMenu(null);
			setLinkDocsMenuOpenFor(null);
		};

		document.addEventListener("pointerdown", close);
		document.addEventListener("keydown", close);
		return () => {
			document.removeEventListener("pointerdown", close);
			document.removeEventListener("keydown", close);
		};
	}, [openMenu]);

	// Opens a native OS file picker scoped to nowhere in particular — unlike the sidebar (which
	// only ever lists files under the app's own Briefcast folder), this lets the user view/play
	// any video, audio, image, or PDF already sitting anywhere else on their system. Selecting
	// one just opens it in the player/annotator; it does not get copied or added to the sidebar.
	const handleOpenExternalFile = async () => {
		try {
			const selected = await openFileDialog({ multiple: false, filters: OPEN_FILE_DIALOG_FILTERS });
			if (!selected || Array.isArray(selected)) return; // cancelled

			const name = selected.split(/[\\/]/).pop() ?? selected;
			if (!getFileCategory(name)) {
				await showMessageDialog(`"${name}" isn't a supported file type (video, audio, image, PDF, document, or PowerPoint).`, {
					title: 'Unsupported file',
					kind: 'warning',
				});
				return;
			}

			await loadFileForPlayback(selected, name);
		} catch (error) {
			console.error('Error opening file:', error);
			setError(`Failed to open file: ${error}`);
		}
	};

	// FileMap's keys are relative_key-shaped paths from the Rust side ("" = Briefcast root,
	// "Workshops/Papers" = a nested folder) — these two just adapt that raw key for display.
	const folderDisplayName = (folder: string): string => (folder === "" ? "Briefcast" : folder.split("/").pop()!);
	const folderDepth = (folder: string): number => (folder === "" ? 0 : folder.split("/").length);

	// Memoized for the same reason resolvePreviewAssetUrl etc. are useCallback'd above: passed as
	// the `files`/`folderOptions` props into ImageFolderGallery/VideoFolderGallery, which use
	// `files`'s identity as a dependency of their own thumbnail-resolving effect. Recomputing a
	// fresh array here on every Dashboard render (as this used to do inline in the JSX below)
	// handed the gallery a new array reference on every render regardless of whether the underlying
	// file list had actually changed - including on every selection click - which re-triggered that
	// effect needlessly.
	const selectedFolderImages = useMemo(
		() => (selectedFolder !== null ? (files[selectedFolder] || []).filter((file) => getFileCategory(file.name) === "image") : []),
		[files, selectedFolder]
	);
	const selectedFolderVideos = useMemo(
		() => (selectedFolder !== null ? (files[selectedFolder] || []).filter((file) => getFileCategory(file.name) === "video") : []),
		[files, selectedFolder]
	);
	const selectedFolderPdfs = useMemo(
		() => (selectedFolder !== null ? (files[selectedFolder] || []).filter((file) => getFileCategory(file.name) === "pdf") : []),
		[files, selectedFolder]
	);
	const selectedFolderDocuments = useMemo(
		() => (selectedFolder !== null ? (files[selectedFolder] || []).filter((file) => getFileCategory(file.name) === "document") : []),
		[files, selectedFolder]
	);
	// Not category-specific despite living alongside the memos above - every folder in the
	// library, for any gallery's "Move to" list.
	const folderOptions = useMemo(
		() => Object.keys(files).sort((a, b) => a.localeCompare(b)).map((key) => ({ key, label: folderDisplayName(key) })),
		[files]
	);

	const findFileFolder = (path: string): string | null => {
		for (const [folder, list] of Object.entries(files)) {
			if (list.some((f) => f.path === path)) return folder;
		}
		return null;
	};

	// Set right before a scroll-into-view should happen, then consumed (and reset to null) by the
	// effect below - not read directly, just a trigger. A plain function call can't do this itself
	// because the target row may not exist in the DOM yet (its category tab might not be active,
	// its folder might be collapsed) until the state changes below actually re-render the sidebar.
	const [pendingScrollToPath, setPendingScrollToPath] = useState<string | null>(null);

	// Jumps the sidebar to wherever the currently open file actually lives - switches to its
	// category tab and expands its folder if either is hiding it, then scrolls its row into view.
	// See the "now open" sticky banner below for the one caller.
	const handleJumpToOpenFile = () => {
		if (!selectedFile) return;
		const category = getFileCategory(selectedFile.name);
		if (category && category !== activeFileCategory) {
			setActiveFileCategory(category);
			setSelectedFilePaths(new Set());
			setSelectedFolder(null);
		}
		const folder = findFileFolder(selectedFile.sourcePath);
		if (folder !== null) folderCollapse.expand(folder);
		setPendingScrollToPath(selectedFile.sourcePath);
	};

	// Runs after whichever of the category/collapse-state changes above actually needed to happen
	// has committed and re-rendered the sidebar, so the target row is guaranteed to exist in the
	// DOM by the time this queries for it - a plain setTimeout/rAF after the click would be racing
	// that render instead of waiting on it.
	useEffect(() => {
		if (!pendingScrollToPath) return;
		// A frame on, so a folder just expanded (folderCollapse - the tree re-renders on its own) is in.
		const target = pendingScrollToPath;
		requestAnimationFrame(() => document.querySelector(`[data-file-path="${CSS.escape(target)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
		setPendingScrollToPath(null);
	}, [pendingScrollToPath, activeFileCategory]);

	// True only if the filesystem folder is completely empty — no files of any type, no
	// subfolders — not merely "no files in the currently active category". Root can never be
	// deleted, so it's always reported non-empty here regardless of its real contents.
	const isFolderEmpty = (folder: string): boolean => {
		if (folder === "") return false;
		if ((files[folder]?.length ?? 0) > 0) return false;
		return !Object.keys(files).some((key) => key.startsWith(`${folder}/`));
	};

	const toggleFileSelected = (path: string) => {
		setSelectedFilePaths((prev) => {
			const next = new Set(prev);
			if (next.has(path)) next.delete(path);
			else next.add(path);
			return next;
		});
	};

	const getSelectedFileEntries = (): FileEntry[] => Object.values(files).flat().filter((f) => selectedFilePaths.has(f.path));

	// Whichever of "just this one file" or "the whole active selection" a drag/move action on
	// `file` should apply to — the shared rule behind both drag-and-drop and the per-file
	// "Move to" menu: dragging/moving a file that's part of a multi-selection moves the whole
	// selection, dragging/moving anything else only moves that one file.
	const filesToActOn = (file: FileEntry): FileEntry[] => {
		if (!selectedFilePaths.has(file.path)) return [file];
		const selection = getSelectedFileEntries();
		return selection.length > 1 ? selection : [file];
	};

	const startCreateFolder = (parentFolder: string) => {
		setCreatingFolderIn(parentFolder);
		setNewFolderValue("");
		setOpenMenu(null);
		// The new-subfolder input renders inside parentFolder's own (collapsible) body - expand it
		// first so starting to create a folder never opens an input the user can't actually see.
		folderCollapse.expand(parentFolder);
	};

	const commitCreateFolder = async () => {
		const parent = creatingFolderIn;
		const name = newFolderValue.trim();
		setCreatingFolderIn(null);
		if (parent === null || !name) return;
		// The backend only rejects a duplicate name within the same parent directory - nothing stops
		// two folders sharing a name elsewhere in the tree (e.g. "MSC Research" under two different
		// parents), and since the sidebar only ever shows a folder's last path segment, that pair
		// would otherwise render identically with no indication anything's ambiguous. Non-blocking:
		// this only warns after creation succeeds, it never prevents it.
		const collidesElsewhere = Object.keys(files).some((existingFolder) => folderDisplayName(existingFolder) === name && existingFolder !== `${parent}/${name}` && existingFolder !== name);
		try {
			await invoke<string>("create_folder", { parentPath: parent, name });
			await handleDirectoryFiles();
			setMessage(
				collidesElsewhere
					? `Created folder: ${name} (note: another folder is already named "${name}" elsewhere - hover a folder to see its full path)`
					: `Created folder: ${name}`
			);
		} catch (error) {
			console.error("Error creating folder:", error);
			setError(`Failed to create folder: ${error}`);
		}
	};

	// Handles both a single-file move and a bulk move — `fileList` is whatever filesToActOn()
	// decided applies (see its comment). Files already in destFolder are silently skipped rather
	// than erroring, since a multi-selection spanning folders will often already include some
	// that are exactly where they're being dropped.
	const handleMoveFiles = async (fileList: FileEntry[], destFolder: string, quiet = false): Promise<number> => {
		setOpenMenu(null);
		setDragOverFolder(null);
		const toMove = fileList.filter((file) => findFileFolder(file.path) !== destFolder);
		if (toMove.length === 0) return 0;
		try {
			const results = await Promise.allSettled(
				// A name already taken there: both kept, this one numbered ("name (2).ext") - never overwritten.
				toMove.map((file) => invoke<string>("move_file", { sourcePath: file.path, destFolderPath: destFolder, keepBoth: true }))
			);

			// Keep pin/recent-history pointed at each moved file's new path — repathFile reads then
			// writes localStorage synchronously, so chaining through fulfilled results in order is safe.
			results.forEach((result, i) => {
				if (result.status === "fulfilled") {
					const { pinned, recent } = repathFile(toMove[i].path, result.value);
					setPinnedPaths(pinned);
					setRecentPaths(recent);
					repathPlaybackState(toMove[i].path, result.value);
				}
			});

			// Same repair for any doc's linked_to pointing at a moved file - one refresh after the
			// loop rather than per-file, to avoid redundant list_docs calls during a bulk move.
			const relinkResults = await Promise.allSettled(
				results
					.map((result, i) => (result.status === "fulfilled" ? Promise.all([invoke("relink_doc_path", { oldPath: toMove[i].path, newPath: result.value }), invoke("relink_file_path", { oldPath: toMove[i].path, newPath: result.value })]) as Promise<unknown> : null))
					.filter((p): p is Promise<unknown> => p !== null)
			);
			if (relinkResults.length > 0) await refreshDocsIndex();

			await handleDirectoryFiles();

			// The file's playback URL is derived from its old absolute path, so a currently-open
			// file needs reloading from its new location rather than just refreshing the list.
			const openIndex = toMove.findIndex((file) => selectedFile?.sourcePath === file.path);
			if (openIndex !== -1) {
				const openResult = results[openIndex];
				if (openResult.status === "fulfilled") await loadFileForPlayback(openResult.value, toMove[openIndex].name);
			}

			setSelectedFilePaths(new Set());
			const failedCount = results.filter((r) => r.status === "rejected").length;
			if (failedCount > 0) {
				const firstError = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
				setError(`Moved ${toMove.length - failedCount} of ${toMove.length} file(s) — ${failedCount} failed: ${firstError}`);
			} else if (quiet) {
					// the caller reports the combined result
				} else if (toMove.length === 1) {
				const newName = results[0].status === "fulfilled" ? results[0].value.split(/[\\/]/).pop() ?? toMove[0].name : toMove[0].name;
				setMessage(
					newName === toMove[0].name
						? `Moved ${formatFileName(toMove[0].name)} to ${folderDisplayName(destFolder)}`
						: `Moved ${formatFileName(toMove[0].name)} to ${folderDisplayName(destFolder)} as ${formatFileName(newName)} - that name was taken`
				);
			} else {
				const renamed = results.filter((r, i) => r.status === "fulfilled" && (r.value.split(/[\\/]/).pop() ?? "") !== toMove[i].name).length;
				setMessage(`Moved ${toMove.length} files to ${folderDisplayName(destFolder)}${renamed ? ` (${renamed} numbered - their names were taken)` : ""}`);
			}
			return failedCount;
		} catch (error) {
			console.error("Error moving files:", error);
			setError(`Failed to move files: ${error}`);
			return fileList.length;
		}
	};

	// Moves a whole folder (its files and subfolders) under another folder, or to the root ("").
	// Done file by file through handleMoveFiles rather than one directory rename, so every file
	// keeps what travels with it - saved edits, linked notes, pins, playback position. The old
	// folders are removed afterwards, deepest first; delete_folder refuses a non-empty one, so a
	// folder still holding something that couldn't be moved stays put instead of losing it.
	const handleMoveFolder = async (folder: string, destFolder: string): Promise<void> => {
		setDragOverFolder(null);
		setDraggingFolder(null);
		setFolderMoveMenu(null);
		if (!canMoveFolder(folder, destFolder)) return;
		const newKey = movedFolderKey(folder, destFolder);
		if (newKey in files) {
			setError(`"${folderDisplayName(destFolder)}" already has a folder named "${folderDisplayName(folder)}"`);
			return;
		}
		const subtree = Object.keys(files)
			.filter((key) => key === folder || key.startsWith(`${folder}/`))
			.sort((a, b) => folderDepth(a) - folderDepth(b) || a.localeCompare(b));
		const target = (key: string): string => newKey + key.slice(folder.length);
		try {
			for (const key of subtree) {
				const to = target(key);
				const slash = to.lastIndexOf("/");
				await invoke<string>("create_folder", { parentPath: slash === -1 ? "" : to.slice(0, slash), name: to.slice(slash + 1) });
			}
			let failed = 0;
			let movedCount = 0;
			for (const key of subtree) {
				const list = files[key] ?? [];
				movedCount += list.length;
				failed += await handleMoveFiles(list, target(key), true);
			}
			const leftovers: string[] = [];
			for (const key of [...subtree].reverse()) {
				try {
					await invoke("delete_folder", { folderPath: key });
				} catch {
					leftovers.push(key);
				}
			}
			if (leftovers.length === 0) {
				setPinnedFolders(repathPinnedFolders(folder, newKey));
				folderCollapse.repath((k) => repathFolderKey(k, folder, newKey));
				setSelectedFolder((prev) => (prev === null ? prev : repathFolderKey(prev, folder, newKey)));
			}
			await handleDirectoryFiles();
			if (failed > 0 || leftovers.length > 0) {
				setError(
					`Moved "${folderDisplayName(folder)}" to ${folderDisplayName(destFolder)}, but ${failed || "some"} item(s) could not be moved, so the original folder was kept`
				);
			} else {
				setMessage(`Moved folder "${folderDisplayName(folder)}" (${movedCount} file${movedCount === 1 ? "" : "s"}) to ${folderDisplayName(destFolder)}`);
			}
		} catch (error) {
			console.error("Error moving folder:", error);
			await handleDirectoryFiles();
			setError(`Failed to move folder: ${error}`);
		}
	};

	// Routes a batch of already-in-the-library files (a sidebar row's "Add to board" menu item, the
	// bulk action bar's own button, or - separately - a sidebar drag onto the canvas, which
	// BoardEditor handles itself via the libraryDraggingFiles prop rather than this function) into
	// whichever board is currently open, via boardEditorRef's imperative handle. Silently drops any
	// non-image file rather than erroring - both call sites already only show the option for image
	// files/the image tab, so this filter is a safety net, not the primary gate.
	const handleAddFilesToBoard = async (fileList: FileEntry[]): Promise<void> => {
		setOpenMenu(null);
		const imagePaths = fileList.filter((file) => getFileCategory(file.name) === "image").map((file) => file.path);
		if (imagePaths.length === 0 || !boardEditorRef.current) return;
		await boardEditorRef.current.addImagesFromPaths(imagePaths);
		setSelectedFilePaths(new Set());
	};

	// Bulk counterpart to handleDeleteFile above - same move_to_trash-per-file/Promise.allSettled/
	// combined-message shape handleMoveFiles uses for a bulk move. Shared by the sidebar's own
	// bulk action bar and the image gallery's selection panel (ImageFolderGallery.tsx).
	const handleBulkDeleteFiles = async (fileList: FileEntry[]) => {
		if (fileList.length === 0) return;
		try {
			const results = await Promise.allSettled(fileList.map((file) => invoke("move_to_trash", { path: file.path })));
			results.forEach((result, i) => {
				if (result.status === "fulfilled") {
					if (selectedFile?.sourcePath === fileList[i].path) setSelectedFile(null);
					const { pinned, recent } = forgetFile(fileList[i].path);
					setPinnedPaths(pinned);
					setRecentPaths(recent);
					forgetPlaybackState(fileList[i].path);
				}
			});
			await handleDirectoryFiles();
			setSelectedFilePaths(new Set());
			const failedCount = results.filter((r) => r.status === "rejected").length;
			if (failedCount > 0) {
				const firstError = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
				setError(`Moved ${fileList.length - failedCount} of ${fileList.length} file(s) to trash — ${failedCount} failed: ${firstError}`);
			} else if (fileList.length === 1) {
				setMessage(`Moved to trash: ${formatFileName(fileList[0].name)}`);
			} else {
				setMessage(`Moved ${fileList.length} files to trash`);
			}
		} catch (error) {
			console.error("Error deleting files:", error);
			setError(`Failed to delete files: ${error}`);
		}
	};

	// Copies files dragged in from outside the app (e.g. Windows Explorer) into destFolder — the
	// external-source counterpart to handleMoveFiles above, same Promise.allSettled/refresh/
	// combined-message shape, but via the import_file command (fs::copy, source left in place)
	// rather than move_file. `paths` are real absolute filesystem paths, which (unlike a plain
	// HTML5 drop's dataTransfer.files) only Tauri's own native file-drop event actually provides —
	// see the onFileDropEvent listener below for why.
	const handleImportFiles = async (paths: string[], destFolder: string) => {
		if (paths.length === 0) return;
		const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
		try {
			const results = await Promise.allSettled(
				paths.map((path) => invoke<string>("import_file", { sourcePath: path, destFolderPath: destFolder }))
			);
			await handleDirectoryFiles();

			const failedCount = results.filter((r) => r.status === "rejected").length;
			if (failedCount > 0) {
				const firstError = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
				setError(`Imported ${paths.length - failedCount} of ${paths.length} file(s) — ${failedCount} failed: ${firstError}`);
			} else if (paths.length === 1) {
				setMessage(`Imported ${formatFileName(baseName(paths[0]))} to ${folderDisplayName(destFolder)}`);
			} else {
				setMessage(`Imported ${paths.length} files to ${folderDisplayName(destFolder)}`);
			}
		} catch (error) {
			console.error("Error importing files:", error);
			setError(`Failed to import files: ${error}`);
		}
	};

	// Real OS file drops never reach the browser's own `drop` event with usable data on Tauri v1 —
	// browsers/webviews never expose an absolute filesystem path on a dropped File object (that's
	// what Tauri's native file-drop event exists to provide instead). So targeting still comes from
	// plain DOM dragover on each folder <div> (dragOverFolder, updated below) for the *visual*
	// highlight and "which folder" tracking, while the *paths* come from here — read via a ref
	// since this listener is registered once and would otherwise close over a stale dragOverFolder.
	// Tauri v1's FileDropEvent payload carries no cursor position, which is the reason this can't be
	// done with the native event alone.
	const dragOverFolderRef = useRef<string | null>(null);
	useEffect(() => {
		dragOverFolderRef.current = dragOverFolder;
	}, [dragOverFolder]);

	// The video-tools timeline's own drop target has the *same* "no cursor position in the native
	// event" problem as dragOverFolderRef above, but plain DOM dragover can't solve it the same way
	// here: that only works because an in-page drag (e.g. dragging a Briefcast sidebar row) never
	// leaves the webview, so Chromium's own drag-tracking dispatches it normally. A drag whose
	// *origin* is a different native window (Explorer) is a real OS-level drag session - Tauri's
	// file-drop event fires reliably for it, but WebView2's DOM dragover does not (confirmed: it
	// silently never fired, so the timeline's drop target was never detected and every external
	// drop fell through to a library import instead). The fix is to poll the cursor position
	// (get_cursor_position_in_window) each time Tauri's own 'hover' event fires and hit-test it
	// against the DOM directly - which works regardless of whether Chromium ever saw a dragover.
	//
	// get_cursor_position_in_window does the whole cursor-position-to-client-coordinates
	// conversion natively in one Win32-only call rather than combining a native GetCursorPos with
	// this window's own innerPosition()/scaleFactor() - an earlier version mixed those two sources
	// and produced consistently wrong coordinates on a 250%-scaled display (confirmed: a drop over
	// the visible timeline resolved to a DOM element in the sidebar instead), most likely because
	// Tauri 1.8.3 itself depends on an older `windows` crate than this app's own Rust code and the
	// two disagree on DPI virtualization for a plain cross-process GetCursorPos call.
	//
	// The actual insert can't happen here - it needs editStore, which lives inside
	// VideoTimelineDocker - so a confirmed timeline-targeted drop is just handed down as
	// pendingTimelineInsert for that component to act on and then clear.
	const dragOverTimelineXRef = useRef<number | null>(null);
	const dragOverSequenceYRef = useRef<number | null>(null);
	const dragOverBinRef = useRef<boolean>(false);
	const [pendingTimelineInsert, setPendingTimelineInsert] = useState<{ paths: string[]; clientX: number } | null>(null);
	const hoverTokenRef = useRef(0);

	const resolveExternalDropTarget = async (): Promise<
		{ kind: "timeline"; clientX: number } | { kind: "sequence"; clientY: number } | { kind: "bin" } | null
	> => {
		try {
			const [clientX, clientY] = await invoke<[number, number]>("get_cursor_position_in_window");
			if (phonesPaired()) {
				shelfPointRef.current = { x: clientX, y: clientY };
				setShelfPoint(shelfPointRef.current);
				setExternalDrag(true);
			}
			const el = document.elementFromPoint(clientX, clientY);
			if (el?.closest("[data-project-bin-drop]")) {
				window.dispatchEvent(
					new CustomEvent("briefcast:bin-media-hover", { detail: { active: true } })
				);
				window.dispatchEvent(
					new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
				);
				return { kind: "bin" };
			}
			window.dispatchEvent(
				new CustomEvent("briefcast:bin-media-hover", { detail: { active: false } })
			);
			if (el?.closest("[data-sequence-clips-drop]")) {
				window.dispatchEvent(
					new CustomEvent("briefcast:seq-media-hover", { detail: { clientY } })
				);
				return { kind: "sequence", clientY };
			}
			window.dispatchEvent(
				new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
			);
			const overTimeline = !!el?.closest("[data-timeline-track]");
			return overTimeline ? { kind: "timeline", clientX } : null;
		} catch (error) {
			console.error("Failed to resolve external drag position:", error);
			return null;
		}
	};

	useEffect(() => {
		const unlistenPromise = appWindow.onDragDropEvent(async (event) => {
			if (event.payload.type === "enter" || event.payload.type === "over") {
				if (videoEditorHomeRef.current) setEditorHomeDrag(true);
				const token = ++hoverTokenRef.current;
				const hit = await resolveExternalDropTarget();
				if (hoverTokenRef.current === token) {
					dragOverTimelineXRef.current = hit?.kind === "timeline" ? hit.clientX : null;
					dragOverSequenceYRef.current = hit?.kind === "sequence" ? hit.clientY : null;
					dragOverBinRef.current = hit?.kind === "bin";
				}
				return;
			}
			if (event.payload.type === "drop" || event.payload.type === "leave") {
				window.dispatchEvent(
					new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
				);
				window.dispatchEvent(
					new CustomEvent("briefcast:bin-media-hover", { detail: { active: false } })
				);
				const at = shelfPointRef.current;
				shelfPointRef.current = null;
				setExternalDrag(false);
				setShelfPoint(null);
				// Dropped on a phone (the shelf, or a card in the Phones panel): it's sent, not imported.
				const phone = event.payload.type === "drop" && at ? phoneDropAt(at.x, at.y) : null;
				if (phone && event.payload.type === "drop") {
					dragOverTimelineXRef.current = null;
					dragOverSequenceYRef.current = null;
					dragOverBinRef.current = false;
					void dropOnPhone(phone, event.payload.paths);
					return;
				}
			}
			if (event.payload.type === "drop" || event.payload.type === "leave") setEditorHomeDrag(false);
			if (event.payload.type === "drop" && videoEditorHomeRef.current && event.payload.paths.some((p) => getFileCategory(p) === "video")) {
				setEditorHomeDrop({ paths: event.payload.paths, at: Date.now() });
				return;
			}
			if (event.payload.type === "drop") {
				if (dragOverBinRef.current) {
					dragOverBinRef.current = false;
					dragOverSequenceYRef.current = null;
					dragOverTimelineXRef.current = null;
					window.dispatchEvent(
						new CustomEvent("briefcast:bin-media-drop", {
							detail: { paths: event.payload.paths },
						})
					);
					return;
				}
				if (dragOverSequenceYRef.current !== null) {
					const clientY = dragOverSequenceYRef.current;
					dragOverSequenceYRef.current = null;
					dragOverTimelineXRef.current = null;
					window.dispatchEvent(
						new CustomEvent("briefcast:seq-media-drop", {
							detail: { paths: event.payload.paths, clientY },
						})
					);
					return;
				}
				if (dragOverTimelineXRef.current !== null) {
					setPendingTimelineInsert({ paths: event.payload.paths, clientX: dragOverTimelineXRef.current });
					dragOverTimelineXRef.current = null;
					return;
				}
				const destFolder = dragOverFolderRef.current ?? "";
				setDragOverFolder(null);
				handleImportFiles(event.payload.paths, destFolder);
			} else if (event.payload.type === "leave") {
				setDragOverFolder(null);
				dragOverTimelineXRef.current = null;
				dragOverSequenceYRef.current = null;
				dragOverBinRef.current = false;
			}
		});
		return () => {
			unlistenPromise.then((unlisten) => unlisten());
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (!draggingFiles && !dragPoint && !externalDrag) return;
		const over = (e: DragEvent) => {
			setShelfPoint({ x: e.clientX, y: e.clientY });
			if ((e.target as Element | null)?.closest?.("[data-phone-drop]")) {
				e.preventDefault();
				if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
			}
		};
		const drop = (e: DragEvent) => {
			const phone = (e.target as Element | null)?.closest?.<HTMLElement>("[data-phone-drop]")?.dataset.phoneDrop;
			if (!phone || !draggingFiles) return;
			e.preventDefault();
			void dropOnPhone(phone, draggingFiles.map((f) => f.path));
			clearAllFileDragState();
		};
		// Safety net: if a touch scroll, HTML5 drag takeover, window blur, Escape key, or element
		// unmount interrupts a pointer drag so the row's own onPointerUp never runs, always clear
		// the floating drag badge and PhoneShelf so they can never get stuck on screen.
		const onGlobalPointerUp = () => {
			window.setTimeout(() => {
				if (sidebarDragRef.current || dragPoint || draggingFiles) {
					clearAllFileDragState();
				}
			}, 0);
		};
		const onDragStart = () => {
			// Native HTML5 drag (e.g. moving a file to a folder on the Home screen) cancels pointer
			// events; clear any pointer-drag badge so it can never linger after HTML5 drag takes over.
			if (!editingVideoRef.current) {
				sidebarDragRef.current = null;
				setDragPoint(null);
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") clearAllFileDragState();
		};
		document.addEventListener("dragover", over);
		document.addEventListener("drop", drop);
		window.addEventListener("dragstart", onDragStart);
		window.addEventListener("pointercancel", clearAllFileDragState);
		window.addEventListener("pointerup", onGlobalPointerUp);
		window.addEventListener("dragend", clearAllFileDragState);
		window.addEventListener("blur", clearAllFileDragState);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("dragover", over);
			document.removeEventListener("drop", drop);
			window.removeEventListener("dragstart", onDragStart);
			window.removeEventListener("pointercancel", clearAllFileDragState);
			window.removeEventListener("pointerup", onGlobalPointerUp);
			window.removeEventListener("dragend", clearAllFileDragState);
			window.removeEventListener("blur", clearAllFileDragState);
			window.removeEventListener("keydown", onKeyDown);
			setShelfPoint(null);
		};
	}, [draggingFiles, dragPoint, externalDrag, clearAllFileDragState]);
	const shelfDragging = !!draggingFiles || externalDrag;
	const shelfAt = dragPoint ?? shelfPoint;
	const phoneHover = shelfDragging && shelfAt ? phoneDropAt(shelfAt.x, shelfAt.y) : null;

	const handleDeleteFolder = async (folder: string) => {
		try {
			await invoke("delete_folder", { folderPath: folder });
			await handleDirectoryFiles();
			setMessage(`Deleted folder: ${folderDisplayName(folder)}`);
		} catch (error) {
			console.error("Error deleting folder:", error);
			setError(`Failed to delete folder: ${error}`);
		}
	};

	const handleTogglePin = (file: FileEntry) => {
		setPinnedPaths(togglePin(file.path));
		setOpenMenu(null);
	};

	const startRename = (file: FileEntry, inGallery = false) => {
		setRenameInGallery(inGallery);
		setRenamingFile(file.path);
		setOpenMenu(null);
	};

	// Shared by the sidebar's inline rename (commitRename below) and the "file tools" docker's
	// rename field — also fixes a latent staleness bug the inline rename used to have on its own:
	// renaming the file currently open in the player left `selectedFile` pointing at a path that
	// no longer existed on disk until the next unrelated refresh happened to fix it.
	// "Move or copy to..." (MoveCopyMenu.tsx) for one file or a whole selection - a library folder,
	// a brand-new one made right there, or anywhere on disk. Works the same for a file opened from
	// outside the library; transfer_file (utility.rs) handles name clashes, other drives and saved
	// edits. Files go one at a time (the backend serializes file moves anyway), so a failure part
	// way leaves every earlier file correctly moved and accounted for.
	const handleTransferFiles = async (fileList: { name: string; path: string }[], request: FileTransferRequest): Promise<void> => {
		setOpenMenu(null);
		setTransferMenu(null);
		if (fileList.length === 0) return;
		const pathName = (p: string) => p.split(/[\/]/).pop() ?? p;
		let destFolder: string;
		let absolute = false;
		try {
			if (request.dest.kind === "pick") {
				const picked = await openFileDialog({ directory: true, multiple: false, title: request.copy ? "Copy to folder" : "Move to folder" });
				if (typeof picked !== "string") return;
				destFolder = picked;
				absolute = true;
			} else if (request.dest.kind === "new-folder") {
				destFolder = await invoke<string>("create_folder", { parentPath: request.dest.parent, name: request.dest.name });
			} else {
				destFolder = request.dest.folder;
			}
		} catch (error) {
			setError(`Failed to create folder: ${error}`);
			return;
		}
		const destLabel = absolute ? pathName(destFolder) : folderDisplayName(destFolder);
		const verb = request.copy ? "copy" : "move";
		let done = 0;
		let alreadyThere = 0;
		let reopen: { path: string; name: string } | null = null;
		const failures: string[] = [];
		for (const file of fileList) {
			const isOpen = selectedFile?.sourcePath === file.path;
			// Moving the open video: its pending timeline edits go with it, nothing is left behind.
			const undoPrepare = !request.copy && isOpen ? await editStore.prepareFileMove() : null;
			try {
				const newPath = await invoke<string>("transfer_file", { sourcePath: file.path, destFolderPath: destFolder, destIsAbsolute: absolute, copy: request.copy });
				if (!request.copy && newPath === file.path) {
					undoPrepare?.();
					alreadyThere++;
					continue;
				}
				done++;
				if (!request.copy) {
					const { pinned, recent } = repathFile(file.path, newPath);
					setPinnedPaths(pinned);
					setRecentPaths(recent);
					repathPlaybackState(file.path, newPath);
					await invoke("relink_doc_path", { oldPath: file.path, newPath }).catch((error) => console.error("Failed to repair doc links after move:", error));
				await invoke("relink_file_path", { oldPath: file.path, newPath }).catch((error) => console.error("Failed to repair item links after move:", error));
					if (isOpen) reopen = { path: newPath, name: pathName(newPath) };
				}
			} catch (error) {
				undoPrepare?.();
				console.error(`Error trying to ${verb} file:`, file.path, error);
				failures.push(`${formatFileName(file.name)}: ${error}`);
			}
		}
		if (!request.copy && done > 0) await refreshDocsIndex().catch(() => {});
		await handleDirectoryFiles();
		if (reopen) await loadFileForPlayback(reopen.path, reopen.name);
		if (done > 0) setSelectedFilePaths(new Set());

		const what = fileList.length === 1 ? formatFileName(fileList[0].name) : `${done} files`;
		if (failures.length > 0) {
			setError(`${request.copy ? "Copied" : "Moved"} ${done} of ${fileList.length} — couldn't ${verb} ${failures[0]}${failures.length > 1 ? ` (+${failures.length - 1} more)` : ""}`);
		} else if (done > 0) {
			setMessage(`${request.copy ? "Copied" : "Moved"} ${what} to ${destLabel}${alreadyThere > 0 ? ` (${alreadyThere} already there)` : ""}`);
		} else if (alreadyThere > 0) {
			setMessage(`${fileList.length === 1 ? formatFileName(fileList[0].name) + " is" : "They're"} already in ${destLabel}`);
		}
	};

	// Opens "Set thumbnail" for a video - from the sidebar/gallery menus as well as the player's own
	// settings. A video that isn't open yet is opened first; the picker then waits for it to load.
	const [pendingThumbnailFor, setPendingThumbnailFor] = useState<string | null>(null);
	const handleSetThumbnail = async (file: { name: string; path: string }) => {
		setOpenMenu(null);
		if (selectedFile?.sourcePath === file.path) {
			videoPlayerRef.current?.openThumbnailPicker();
			return;
		}
		setPendingThumbnailFor(file.path);
		await loadFileForPlayback(file.path, file.name);
	};
	// Runs after VideoPlayer's own effects in the same commit, so the player already holds the newly
	// opened file by now and openThumbnailPicker waits on the right <video> load.
	useEffect(() => {
		if (!pendingThumbnailFor || selectedFile?.sourcePath !== pendingThumbnailFor) return;
		setPendingThumbnailFor(null);
		videoPlayerRef.current?.openThumbnailPicker();
	}, [pendingThumbnailFor, selectedFile?.sourcePath]);

	const fileTransferOptions: FileTransferOptions = { folders: folderOptions, folderOf: findFileFolder, onTransfer: handleTransferFiles };

	const renameFile = async (file: { name: string; path: string }, newName: string): Promise<void> => {
		if (!newName || newName === file.name) return;
		// The rename field shows the name without its extension, and rename_file adds it back - so
		// an untouched stem is the same name, not a clash with itself.
		const dotIndex = file.name.lastIndexOf('.');
		if (dotIndex > 0 && newName === file.name.slice(0, dotIndex)) return;
		const undoPrepare = selectedFile?.sourcePath === file.path ? await editStore.prepareFileMove() : null;
		try {
			const newPath = await invoke<string>('rename_file', { oldPath: file.path, newName });
			const { pinned, recent } = repathFile(file.path, newPath);
			setPinnedPaths(pinned);
			setRecentPaths(recent);
			repathPlaybackState(file.path, newPath);
			try {
				await invoke("relink_doc_path", { oldPath: file.path, newPath });
				await invoke("relink_file_path", { oldPath: file.path, newPath });
				await refreshDocsIndex();
			} catch (error) {
				console.error("Failed to repair doc links after rename:", error);
			}
			await handleDirectoryFiles();
			if (selectedFile?.sourcePath === file.path) {
				const newFileName = newPath.split(/[\\/]/).pop() ?? newName;
				await loadFileForPlayback(newPath, newFileName);
			}
		} catch (error) {
			undoPrepare?.();
			console.error('Error renaming file:', error);
			setError(`Failed to rename file: ${error}`);
		}
	};

	// The draft lives in InlineRenameInput, which also guarantees a single commit per rename.
	const commitRename = async (file: FileEntry, newName: string) => {
		setRenamingFile(null);
		await renameFile(file, newName);
	};

	const cancelRename = () => setRenamingFile(null);

	const handleCopyFilePath = async (file: FileEntry) => {
		setOpenMenu(null);
		try {
			await navigator.clipboard.writeText(file.path);
			setMessage("Path copied");
		} catch (error) {
			console.error("Failed to copy path to clipboard:", error);
			setError(`Failed to copy path: ${error}`);
		}
	};

	const handleCopyFileImage = async (file: FileEntry) => {
		setOpenMenu(null);
		try {
			await copyImageUrlToClipboard(await resolveImageDisplayUrl(file));
			setMessage("Image copied");
		} catch (error) {
			console.error("Failed to copy image to clipboard:", error);
			setError(`Failed to copy image: ${error}`);
		}
	};

	// Computed once per render so both the fixed sidebar header and the scrollable list below
	// it can share the same grouping — previously this was recomputed inside an IIFE local to
	// just the list, which the header (now pulled out so it can stay fixed) couldn't reach.
	// Every real folder is kept (even ones with zero files in the active category) so it stays
	// visible — and usable as a create-subfolder/move/drop target — regardless of which file-type
	// tab happens to be open. Sorted lexicographically on the relative-path key, which conveniently
	// also sorts every folder after its own parent ("Workshops" before "Workshops/Papers") and
	// puts the root ("") first, so this doubles as the hierarchical display order.
	// Clicking a folder's name loads its files as a thumbnail grid in the main board (gallery
	// categories only - the audio tab has no gallery view yet). Mid-edit that would swap the
	// editor out from under the user, so it asks first. Collapsing is the caret's job alone.
	const openFolderGallery = async (folder: string): Promise<void> => {
		if (!GALLERY_CATEGORIES.includes(activeFileCategory)) return;
		if (editingVideoRef.current) {
			const proceed = await ask(`You are about to open the folder "${folderDisplayName(folder)}". The video you're editing will be closed.`, {
				title: "Open folder?",
				kind: "warning",
				okLabel: "Open",
				cancelLabel: "Close",
			});
			if (!proceed) return;
		}
		const somethingOpen = selectedFile !== null || !!boardScreen || !!docsScreen || !!whiteboardScreen || !!videoEditorScreen;
		if (somethingOpen) {
			const prev = { selectedFile, boardScreen, docsScreen, whiteboardScreen, videoEditorScreen, dockerMode };
			const label = prev.selectedFile
				? `${editingVideoRef.current ? "editing " : ""}${truncateFileName(prev.selectedFile.name)}`
				: prev.docsScreen
				? "your document"
				: prev.whiteboardScreen
				? "your whiteboard"
				: prev.boardScreen
				? "your board"
				: "the video editor";
			setReturnPoint({
				label,
				restore: () => {
					setSelectedFolder(null);
					setBoardScreen(prev.boardScreen);
					setDocsScreen(prev.docsScreen);
					setWhiteboardScreen(prev.whiteboardScreen);
					setVideoEditorScreen(prev.videoEditorScreen);
					setSelectedFile(prev.selectedFile);
					setDockerMode(prev.dockerMode);
					setReturnPoint(null);
				},
			});
		} else if (selectedFolder === null) {
			setReturnPoint(null);
		}
		setSelectedFolder(folder);
		setSelectedFile(null);
		setBoardScreen(null);
		setDocsScreen(null);
		setWhiteboardScreen(null);
		// The main board is about to show this folder's gallery, so no tool screen can still be
		// the thing on it.
		setVideoEditorScreen(null);
	};
	const normalizedSearchQuery = fileSearchQuery.trim().toLowerCase();
	const isSearchingFiles = normalizedSearchQuery.length > 0;
	// Search also matches folder names: a folder whose path matches shows all of its files (and
	// stays listed even if it holds none in this tab), otherwise only files whose name matches.
	const filteredEntries = useMemo(() => orderFolders(Object.entries(files)
		.map(([folder, fileList]) => {
			const folderMatches = folderMatchesQuery(folder, normalizedSearchQuery);
			return [
				folder,
				sortFileList(
					fileList.filter(
						(file) =>
							getFileCategory(file.name) === activeFileCategory &&
							(!isSearchingFiles || folderMatches || file.name.toLowerCase().includes(normalizedSearchQuery))
					),
						folder
				),
				folderMatches,
			] as [string, FileEntry[], boolean];
		})
		// A folder with zero matches is only worth hiding while actively searching - normally
		// every real folder stays visible (even empty ones, per this file's own comment above)
		// so it's still usable as a create-subfolder/move/drop target. hideEmptyFolders is the
		// opt-in exception: user has explicitly asked to declutter, so folders with nothing in
		// the active category are dropped too (root exempted - it's never hidden).
		.filter(([, fileList, folderMatches]) => !isSearchingFiles || fileList.length > 0 || folderMatches)
		.filter(([folder, fileList]) => !hideEmptyFolders || fileList.length > 0 || folder === "")
		.map(([folder, fileList]) => [folder, fileList] as [string, FileEntry[]]),
		// Pinned folders (and what's inside them) first, then the usual path order.
		pinnedFolders),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[files, normalizedSearchQuery, activeFileCategory, hideEmptyFolders, pinnedFolders, fileSortMode, folderSorts]);
	// Folders the search is leaving out (of those this tab would otherwise list).
	const hiddenBySearch = useMemo(
		() =>
			isSearchingFiles
				? Object.entries(files).filter(([folder, list]) => !hideEmptyFolders || folder === "" || list.some((f) => getFileCategory(f.name) === activeFileCategory)).length - filteredEntries.length
				: 0,
		[isSearchingFiles, files, hideEmptyFolders, activeFileCategory, filteredEntries]
	);
	const isGridView = sidebarViewMode === "grid";
	const firstUnpinnedIndex = filteredEntries.findIndex(([folder]) => pinRank(folder, pinnedFolders) === -1);
	const filteredTrashItems = useMemo(
		() => (normalizedSearchQuery ? trashItems.filter((item) => item.name.toLowerCase().includes(normalizedSearchQuery)) : trashItems),
		[trashItems, normalizedSearchQuery]
	);
	const sidebarHeaderLabel =
		activeFileCategory === "trash"
			? "Trash:"
			: isSearchingFiles
			? "Search results:"
			: filteredEntries.length === 1 ? `${folderDisplayName(filteredEntries[0][0])}:` : filteredEntries.length > 1 ? "Files:" : "Briefcast:";
	const isAudioSelected = selectedFile !== null && getFileCategory(selectedFile.name) === "audio";
	// Whether the player's own prev/next buttons have anywhere to go - same list navigateAudio/
	// navigateVideo walk.
	const selectedMediaCategory = selectedFile ? getFileCategory(selectedFile.name) : null;
	const hasSiblingMedia =
		(selectedMediaCategory === "audio" || selectedMediaCategory === "video") &&
		getFlatFilesForCategory(selectedMediaCategory).length > 1;

  // The timeline (VideoTimelineDocker) is showing for the open video - see BottomDocker.
  const isEditingVideo =
    dockerMode === "file-tools" &&
    !!selectedFile &&
    getFileCategory(selectedFile.name) === "video" &&
    !boardScreen &&
    !docsScreen &&
    !whiteboardScreen &&
    videoEditorScreen?.mode !== "home";

  // First-party anonymous workspace adoption telemetry (deduped once per workspace per session).
  useEffect(() => {
    if (docsScreen) trackWorkspaceOpened("docs");
    else if (whiteboardScreen) trackWorkspaceOpened("whiteboard");
    else if (boardScreen) trackWorkspaceOpened("design_studio");
    else if (isEditingVideo || videoEditorScreen) trackWorkspaceOpened("video_editor");
    else if (selectedMediaCategory === "document") trackWorkspaceOpened("pdf_annotator");
    else if (selectedMediaCategory === "image") trackWorkspaceOpened("image_editor");
  }, [docsScreen, whiteboardScreen, boardScreen, isEditingVideo, videoEditorScreen, selectedMediaCategory]);
  // Tools/Media tabs (and a docking host) whenever something wants the sidebar's Tools tab.
  const showToolsSidebar = isEditingVideo || playerSidebarOpen;
  // Its own width while editing, so opening the editor can widen it for the docked panels and
  // closing it gives the picture its room back - animated by the sidebar's width transition.
  const sidebarMode: SidebarMode = isEditingVideo ? "editing" : "browsing";
  const sidebarWidth = sidebarCollapsed ? SIDEBAR_RAIL_W : sidebarWidths[sidebarMode];
  // Picking a file type tab - the sidebar's own tabs and the folded rail's.
  const selectFileCategory = (category: FileCategory) => {
    setActiveFileCategory(category);
    setSelectedFilePaths(new Set());
    setSelectedFolder(null);
    // Mid-edit these tabs only switch which files the sidebar lists - reopening the
    // category's last file would replace the editor with it.
    if (!editingVideoRef.current && videoEditorScreen?.mode !== "editing") {
      setTimeout(() => {
        void restoreLastOpenedForCategory(category);
      }, 0);
    }
  };
  const railGroups = [
    ...(showToolsSidebar
      ? [
          [
            { key: "tools", label: "Tools", icon: <IoOptionsOutline size={18} />, active: videoSidebarTab === "tools", onSelect: () => { setVideoSidebarTab("tools"); setSidebarFolded(false); } },
            { key: "media", label: "Media", icon: <IoFolderOpenOutline size={18} />, active: videoSidebarTab === "media", onSelect: () => { setVideoSidebarTab("media"); setSidebarFolded(false); } },
          ],
        ]
      : []),
    FILE_CATEGORY_TABS.map(({ category, label, icon }) => ({
      key: category,
      label,
      icon,
      active: activeFileCategory === category && !(showToolsSidebar && videoSidebarTab === "tools"),
      onSelect: () => {
        if (showToolsSidebar) setVideoSidebarTab("media");
        selectFileCategory(category);
        setSidebarFolded(false);
      },
    })),
  ];
  // Ctrl+\ folds the sidebar to its rail and back (opening it first if it's hidden). Not while
  // typing - and not Ctrl+B, which is bold in Docs and the text tools.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key !== "\\") return;
      const target = e.target as HTMLElement | null;
      if (target && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      if (!showFileList) {
        setShowFileList(true);
        setSidebarFolded(false);
        return;
      }
      setSidebarCollapsed((prev) => {
        saveSidebarCollapsed(!prev);
        return !prev;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showFileList]);

  // The icon-only curved back button for whatever VideoPlayer is showing - rendered at the left end
  // of its control bar (fading with it) rather than as a row above the picture.
  const playerBackButtonClass =
    "w-7 h-7 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white/90 hover:text-white transition-colors shrink-0";
  const curvedBackIcon = (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
  const playerBackButton =
    videoEditorScreen?.mode === "editing" ? (
      <button
        type="button"
        title="Back to video editor"
        aria-label="Back to video editor"
        className={playerBackButtonClass}
        onClick={() => {
          setSelectedFile(null);
          setVideoEditorScreen({ mode: "home" });
        }}
      >
        {curvedBackIcon}
      </button>
    ) : selectedFolder !== null ? (
      <button
        type="button"
        title={`Back to ${folderDisplayName(selectedFolder)}`}
        aria-label={`Back to ${folderDisplayName(selectedFolder)}`}
        className={playerBackButtonClass}
        onClick={() => setSelectedFile(null)}
      >
        {curvedBackIcon}
      </button>
    ) : undefined;

  // The sidebar file tree's actions - stable, so the memoized tree skips re-rendering when nothing
  // it shows changed (SidebarFileTree), yet always the latest.
  const sidebarTreeActions = useStableCallbacks({
    addMediaToVideo,
    cancelRename,
    categoryIcon,
    categoryIconColorClassName,
    commitCreateFolder,
    commitRename,
    filesToActOn,
    folderDepth,
    folderDisplayName,
    handleAddFilesToBoard,
    handleCopyFileImage,
    handleCopyFilePath,
    handleDeleteFile,
    handleDeleteFolder,
    handleDeleteForever,
    handleEmptyTrash,
    handleLinkNotes,
    handleMoveFiles,
    handleMoveFolder,
    handleRestoreFromTrash,
    handleSetThumbnail,
    handleSidebarFilePointerDown,
    handleSidebarFilePointerMove,
    handleSidebarFilePointerUp,
    handleTogglePin,
    isFolderEmpty,
    isSidebarDragging: () => !!sidebarDragRef.current?.isDragging,
    openFolderGallery,
    refreshDocsIndex,
    resolveImageThumbnailUrl,
    resolveVideoThumbnailUrl,
    startCreateFolder,
    startRename,
    toggleFileSelected,
    setAddMenuFor,
    setConversionFile,
    setCompressionFile,
    setFixSharingFile,
    setCreatingFolderIn,
    setDocsScreen,
    setDraggingFiles,
    setDraggingFolder,
    setDragOverFolder,
    setError,
    setFolderMoveMenu,
    setInfoFile,
    setInfoTrashItem,
    setLinkDocsMenuOpenFor,
    setNewFolderValue,
    setOpenMenu,
    setPinnedFolders,
    setSelectedFile,
    setTransferMenu,
  });

  return (
    <ItemLinksProvider files={allLibraryFiles} onOpen={openLinkedItem}>
    <EditorProvider controller={editor}>
    <ToolPanelHostContext.Provider value={showToolsSidebar ? toolPanelHostEl : null}>
    <ToolPanelOpenContext.Provider value={isEditingVideo ? openToolsPanel : null}>
    <div className="w-full h-screen flex flex-col overflow-hidden bg-neutral-50 dark:bg-neutral-950 text-neutral-900 dark:text-neutral-100">
      {/* flex-1 min-h-0 here (and h-full min-h-0 on the row below) is load-bearing, not
          cosmetic: without a real height bound propagated all the way down, the main content
          pane (ImageEditor/PdfAnnotator/VideoPlayer) had nothing stopping it from growing taller
          than the viewport whenever its own content did - at which point the *whole document*
          became the only thing left to scroll, dragging the sidebar's fixed h-screen column along
          with it despite the sidebar's own file list having nothing to do with that scroll. That's
          also why the main content pane's internal overflow-auto panes (ImageEditor.tsx's canvas
          pane, ImageEditorToolbar's own panel) never had a genuine bounded scroll range of their
          own to begin with - see those files' own overscroll-contain comments for the other half
          of making each of the three panels scroll independently. */}
      <div className="p- flex-1 min-h-0 min-w-0 overflow-hidden">
        <div className="flex justify-between h-full min-h-0">
          {/* File list sidebar — force-collapsed in PDF fullscreen/presentation mode,
              regardless of showFileList, so it never reappears over the presented page. */}
          <div
            ref={sidebarRef}
            // No width transition while it's being dragged - the edge must stay under the pointer.
            // Height stops cleanly at the top of BottomDocker so docked tool panels and media lists
            // are never occluded behind the timeline.
            className={`relative shrink-0 bg-neutral-50 dark:bg-neutral-900 border-b border-gray-300 dark:border-neutral-700 overflow-hidden ${
              resizingSidebar || isWorkspaceFullscreen ? "" : "transition-[width,opacity] duration-150 ease-out"
            } ${showFileList && !isWorkspaceFullscreen ? "opacity-100" : "w-0 opacity-0"}`}
            style={
              showFileList && !isWorkspaceFullscreen
                ? { width: sidebarWidth, height: "calc(100vh - var(--docker-height, 0px))" }
                : { height: "100vh" }
            }
          >
            {showFileList && !isWorkspaceFullscreen && (
              <SidebarResizeHandle
                sidebarRef={sidebarRef}
                width={sidebarWidths[sidebarMode]}
                collapsed={sidebarCollapsed}
                onResizingChange={setResizingSidebar}
                onCollapsedChange={setSidebarCollapsed}
                onCommit={(w, collapsed) => {
                  setSidebarFolded(collapsed);
                  if (!collapsed) setSidebarWidths((prev) => ({ ...prev, [sidebarMode]: saveSidebarWidth(sidebarMode, w) }));
                }}
              />
            )}
            {showFileList && !isWorkspaceFullscreen && sidebarCollapsed && <SidebarRail groups={railGroups} onExpand={() => setSidebarFolded(false)} />}
            {showFileList && !isWorkspaceFullscreen && !sidebarCollapsed && (
              <div
                className="flex flex-col h-full"
                style={!resizingSidebar ? { width: sidebarWidths[sidebarMode], minWidth: sidebarWidths[sidebarMode] } : undefined}
              >
                {showToolsSidebar && (
                  <div className="flex items-center gap-1 p-2 border-b border-gray-300 dark:border-neutral-700 shrink-0">
                    {([
                      { tab: "tools", label: "Tools", icon: <IoOptionsOutline size={15} /> },
                      { tab: "media", label: "Media", icon: <IoFolderOpenOutline size={15} /> },
                    ] as const).map(({ tab, label, icon }) => (
                      <button
                        key={tab}
                        type="button"
                        onClick={() => {
                          if (tab === "media") autoOpenedByDockRef.current = false;
                          setVideoSidebarTab(tab);
                        }}
                        className={`flex-1 flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors ${
                          videoSidebarTab === tab
                            ? "text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10"
                            : "text-gray-500 dark:text-neutral-400 hover:text-blue-500 dark:hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-neutral-800"
                        }`}
                      >
                        {icon}
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      title="Collapse sidebar to icons"
                      onClick={() => {
                        autoOpenedByDockRef.current = false;
                        setSidebarFolded(true);
                      }}
                      className="p-1.5 rounded-md text-gray-500 dark:text-neutral-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors shrink-0"
                    >
                      <IoChevronBack size={14} />
                    </button>
                    <button
                      type="button"
                      title="Close sidebar"
                      onClick={() => {
                        autoOpenedByDockRef.current = false;
                        setShowFileList(false);
                      }}
                      className="p-1.5 rounded-md text-gray-500 dark:text-neutral-400 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors shrink-0"
                    >
                      <IoClose size={15} />
                    </button>
                  </div>
                )}
                {/* Tools tab - the timeline's settings popovers portal into the host div below
                    (ToolPanelHost.tsx). Kept mounted (just hidden) on the Media tab so an open
                    panel isn't torn down, and so a panel opening there can flip back to it. */}
                {showToolsSidebar && (
                  <div
                    className={`flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 pb-4 ${
                      videoSidebarTab === "tools" ? "" : "hidden"
                    }`}
                  >
                    <div ref={setToolPanelHostEl} className="peer flex flex-col gap-3" />
                    <div className="hidden peer-empty:flex flex-col items-center text-center gap-2 px-4 pt-10 text-neutral-500 dark:text-neutral-400">
                      <IoOptionsOutline size={28} className="text-neutral-300 dark:text-neutral-600" />
                      <p className="text-sm font-medium text-neutral-700 dark:text-neutral-300">No tool selected</p>
                      <p className="text-xs leading-relaxed">
                        Select a clip on the timeline, then choose Effects, Speed or Reduce noise from the toolbar - or click an audio clip - to adjust it here.
                      </p>
                      <div className="mt-2 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            autoOpenedByDockRef.current = false;
                            setSidebarFolded(true);
                          }}
                          className="px-2.5 py-1 rounded-md text-xs font-medium bg-gray-100 dark:bg-neutral-800 hover:bg-gray-200 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 transition-colors"
                        >
                          Collapse to icons
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            autoOpenedByDockRef.current = false;
                            setShowFileList(false);
                          }}
                          className="px-2.5 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors"
                        >
                          Close sidebar
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <div className={`flex flex-col flex-1 min-h-0 ${showToolsSidebar && videoSidebarTab === "tools" ? "hidden" : ""}`}>
                <SidebarHeader
                  activeFileCategory={activeFileCategory}
                  selectFileCategory={selectFileCategory}
                  handleOpenTrash={handleOpenTrash}
                  fileSearchQuery={fileSearchQuery}
                  setFileSearchQuery={setFileSearchQuery}
                  isSearchingFiles={isSearchingFiles}
                  hiddenBySearch={hiddenBySearch}
                  sidebarHeaderLabel={sidebarHeaderLabel}
                  isRefreshingFiles={isRefreshingFiles}
                  handleRefreshFiles={handleRefreshFiles}
                  startCreateFolder={startCreateFolder}
                  hideEmptyFolders={hideEmptyFolders}
                  setHideEmptyFolders={setHideEmptyFolders}
                  fileSortMode={fileSortMode}
                  setFileSortMode={setFileSortMode}
                  isGridView={isGridView}
                  setSidebarViewMode={setSidebarViewMode}
                  selectedFile={selectedFile}
                  isImageFileSelected={isImageFileSelected}
                  audioRepeatMode={audioRepeatMode}
                  cycleAudioRepeatMode={cycleAudioRepeatMode}
                  audioShuffle={audioShuffle}
                  setAudioShuffle={setAudioShuffle}
                  audioAutoplayNext={audioAutoplayNext}
                  setAudioAutoplayNext={setAudioAutoplayNext}
                  navigateAudio={navigateAudio}
                  navigateImage={navigateImage}
                  dockerMode={dockerMode}
                  setDockerMode={setDockerMode}
                  selectedFilePaths={selectedFilePaths}
                  setSelectedFilePaths={setSelectedFilePaths}
                  getSelectedFileEntries={getSelectedFileEntries}
                  handleBulkDeleteFiles={handleBulkDeleteFiles}
                  handleAddFilesToBoard={handleAddFilesToBoard}
                  boardScreen={boardScreen}
                  setBulkConversionFiles={setBulkConversionFiles}
                  setTransferMenu={setTransferMenu}
                />

                {/* pb tracks --docker-height (published by BottomDocker's ResizeObserver, see
                    player.css for the sibling usage) so the last row can always scroll clear of
                    the fixed bottom icon bar instead of rendering underneath it, unclickable.
                    overscroll-contain stops scroll momentum at this list's own top/bottom instead
                    of chaining into whatever's behind it (the main content pane, the tools panel)
                    once you scroll past its own content - each panel should scroll on its own. */}
                <div
                  className={`px-3 ${selectedFile ? "pt-0" : "pt-3"} pb-[var(--docker-height,64px)] text-sm overflow-y-auto overscroll-contain flex-1 isolate [contain:paint] text-neutral-800 dark:text-neutral-200`}
                >
                {/* isolate + contain:paint: the grid cards' checkboxes are absolutely positioned (z-10, fading
                    opacity), which WebView2 otherwise paints unclipped once scrolled out of this list - over the
                    timeline and the bottom docker. The scroller now owns their stacking and clipping. */}
                {/* "Now open" banner - pinned to the top of this scrolling list (not the whole
                    sidebar; the search box/tabs/Files header above it never scroll away in the
                    first place) so it's always reachable no matter how deep the currently open
                    file's row has scrolled off screen in a long library. Clicking it switches to
                    that file's category tab and expands its folder if either is hiding its row
                    (see handleJumpToOpenFile), then scrolls straight to it - the file itself is
                    already visually marked once found (the existing bg-blue-50/text-blue-600
                    "currently open" row styling below), so this doesn't add a second, redundant
                    highlight on arrival. */}
                {selectedFile && (
                  <button
                    type="button"
                    onClick={handleJumpToOpenFile}
                    title={`Locate "${selectedFile.name}" in the sidebar`}
                    className="sticky top-0 z-10 -mx-3 mb-2 flex w-[calc(100%+1.5rem)] items-center gap-2 border-b border-blue-200 bg-blue-50/95 px-3 py-2 text-left backdrop-blur-sm transition-colors hover:bg-blue-100 dark:border-blue-500/30 dark:bg-blue-500/15 dark:hover:bg-blue-500/25"
                  >
                    <span className="shrink-0 text-blue-500 dark:text-blue-400">
                      {categoryIcon(getFileCategory(selectedFile.name))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="mb-0.5 block text-[10px] font-semibold uppercase leading-none tracking-wide text-blue-400 dark:text-blue-500/80">
                        Now open
                      </span>
                      <FileNameText name={selectedFile.name} className="text-xs font-medium leading-tight text-blue-700 dark:text-blue-300" />
                    </span>
                    <IoLocateOutline size={14} className="shrink-0 text-blue-400 dark:text-blue-500" />
                  </button>
                )}
                {!sidebarContentReady ? (
                  <SidebarSkeleton isGridView={isGridView} />
                ) : (
                  <SidebarFileTree
                    activeFileCategory={activeFileCategory}
                    filteredEntries={filteredEntries}
                    filteredTrashItems={filteredTrashItems}
                    firstUnpinnedIndex={firstUnpinnedIndex}
                    isSearchingFiles={isSearchingFiles}
                    fileSearchQuery={fileSearchQuery}
                    isGridView={isGridView}
                    isLoading={activeFileCategory === "trash" ? isLoadingTrash : isLoadingFiles}
                    selectedPath={selectedFile?.sourcePath}
                    selectedFolder={selectedFolder}
                    selectedFilePaths={selectedFilePaths}
                    editingVideo={editingVideoRef.current}
                    boardScreen={boardScreen}
                    pinnedFolders={pinnedFolders}
                    folderSorts={folderSorts}
                    setFolderSorts={setFolderSorts}
                    pinnedPaths={pinnedPaths}
                    linkedDocsByPath={linkedDocsByPath}
                    openMenu={openMenu}
                    addMenuFor={addMenuFor}
                    linkDocsMenuOpenFor={linkDocsMenuOpenFor}
                    renamingFile={renamingFile}
                    renameInGallery={renameInGallery}
                    creatingFolderIn={creatingFolderIn}
                    newFolderValue={newFolderValue}
                    draggingFiles={draggingFiles}
                    draggingFolder={draggingFolder}
                    dragOverFolder={dragOverFolder}
                    {...sidebarTreeActions}
                  />
                )}
                </div>
                </div>
              </div>
            )}
          </div>

          <Suspense fallback={null}>
          {tidyOpen && (
            <TidyLibraryDialog
              files={allLibraryFiles}
              folderOf={folderOfPath}
              // handleMoveFiles answers how many failed; the dialog wants how many moved.
              onMove={async (list, folder) => list.length - (await handleMoveFiles(list, folder, true))}
              onDone={() => void handleDirectoryFiles()}
              onClose={() => setTidyOpen(false)}
            />
          )}

          {infoTrashItem && (
            <Suspense fallback={null}>
              <FileInfoModal
                item={{ kind: "trash", id: infoTrashItem.trashed_name }}
                fileName={infoTrashItem.name}
                onClose={() => setInfoTrashItem(null)}
              />
            </Suspense>
          )}

          {folderMoveMenu && (
            <>
              <div className="fixed inset-0 z-40" onPointerDown={() => setFolderMoveMenu(null)} />
              <div
                style={{ left: Math.max(8, Math.min(folderMoveMenu.anchor.left - 180, window.innerWidth - 248)), top: Math.min(folderMoveMenu.anchor.top, window.innerHeight - 300) }}
                className="fixed z-50 w-60 max-h-72 overflow-y-auto rounded-xl bg-white/95 dark:bg-neutral-800/95 backdrop-blur-md border border-gray-200/80 dark:border-neutral-700/80 shadow-xl ring-1 ring-black/5 py-1 text-sm text-neutral-700 dark:text-neutral-200"
              >
                <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-400 dark:text-neutral-500 truncate">
                  Move "{folderDisplayName(folderMoveMenu.folder)}" to
                </div>
                {Object.keys(files)
                  .sort((a, b) => a.localeCompare(b))
                  .filter((dest) => canMoveFolder(folderMoveMenu.folder, dest) && !(movedFolderKey(folderMoveMenu.folder, dest) in files))
                  .map((dest) => (
                    <button
                      key={dest || "__root"}
                      type="button"
                      onClick={() => void handleMoveFolder(folderMoveMenu.folder, dest)}
                      className="w-full flex items-center gap-2 pr-3 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
                      style={{ paddingLeft: 12 + folderDepth(dest) * 12 }}
                    >
                      <IoFolderOutline size={14} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                      <span className="truncate">{dest === "" ? "Briefcast (top level)" : folderDisplayName(dest)}</span>
                    </button>
                  ))}
              </div>
            </>
          )}
          {transferMenu && (
            <MoveCopyMenu files={transferMenu.files} options={fileTransferOptions} anchor={transferMenu.anchor} onClose={() => setTransferMenu(null)} />
          )}

          {infoFile && (
            <Suspense fallback={null}>
              <FileInfoModal
                filePath={infoFile.path}
                fileName={infoFile.name}
                onClose={() => setInfoFile(null)}
              />
            </Suspense>
          )}

          {/* Conversion Dialog */}
          {conversionFile && (
            <ConversionDialog
              filePath={conversionFile.path}
              fileName={conversionFile.name}
              onClose={() => setConversionFile(null)}
              onConverted={async (newPath, newFileName) => {
                setConversionFile(null);
                
                // Refresh file list
                await handleDirectoryFiles();
                
                // Optionally auto-play the converted file
                try {
                  const absolutePath = await invoke<string>("convert_file_path_to_url", { 
                    filepath: newPath 
                  });
                  const fileUrl = convertFileSrc(absolutePath);
                  
                  setSelectedFile({
                    path: fileUrl,
                    name: newFileName,
                    sourcePath: newPath
                  });
                  setBoardScreen(null);
                  setDocsScreen(null);
                  setWhiteboardScreen(null);
                  // Same stay-in-the-editor-only-for-videos rule loadFileForPlayback applies.
                  setVideoEditorScreen((prev) => (prev && getFileCategory(newFileName) === "video" ? { mode: "editing" } : null));
                } catch (error) {
                  console.error('Error loading converted file:', error);
                }
              }}
            />
          )}

          {/* Compression Dialog */}
          {compressionFile && (
            <CompressionDialog
              filePath={compressionFile.path}
              fileName={compressionFile.name}
              onClose={() => setCompressionFile(null)}
              onCompressed={async (newPath, newFileName) => {
                setCompressionFile(null);
                await handleDirectoryFiles();
                if (getFileExtension(newFileName) === "zip") {
                  return;
                }
                try {
                  const absolutePath = await invoke<string>("convert_file_path_to_url", { 
                    filepath: newPath 
                  });
                  const fileUrl = convertFileSrc(absolutePath);
                  
                  setSelectedFile({
                    path: fileUrl,
                    name: newFileName,
                    sourcePath: newPath
                  });
                  setBoardScreen(null);
                  setDocsScreen(null);
                  setWhiteboardScreen(null);
                  setVideoEditorScreen((prev) => (prev && getFileCategory(newFileName) === "video" ? { mode: "editing" } : null));
                } catch (error) {
                  console.error('Error loading compressed file:', error);
                }
              }}
            />
          )}

          {/* Fix for Sharing Dialog */}
          {fixSharingFile && (
            <FixForSharingDialog
              filePath={fixSharingFile.path}
              fileName={fixSharingFile.name}
              onClose={() => setFixSharingFile(null)}
              onFixed={async (newPath, newFileName) => {
                setFixSharingFile(null);
                await handleDirectoryFiles();
                try {
                  const absolutePath = await invoke<string>("convert_file_path_to_url", {
                    filepath: newPath,
                  });
                  const fileUrl = convertFileSrc(absolutePath);
                  setSelectedFile({
                    path: fileUrl,
                    name: newFileName,
                    sourcePath: newPath,
                  });
                  setBoardScreen(null);
                  setDocsScreen(null);
                  setWhiteboardScreen(null);
                  setVideoEditorScreen((prev) => (prev && getFileCategory(newFileName) === "video" ? { mode: "editing" } : null));
                } catch (error) {
                  console.error("Error loading fixed file:", error);
                }
              }}
            />
          )}

          {/* Bulk Conversion Dialog */}
          {bulkConversionFiles && (
            <BulkConversionDialog
              files={bulkConversionFiles}
              onClose={() => setBulkConversionFiles(null)}
              onDone={async (summary: BulkConversionSummary) => {
                setBulkConversionFiles(null);
                setSelectedFilePaths(new Set());
                await handleDirectoryFiles();
                setMessage(
                  summary.failedCount > 0
                    ? `Converted ${summary.converted.length} file${summary.converted.length === 1 ? "" : "s"}, ${summary.failedCount} failed`
                    : `Converted ${summary.converted.length} file${summary.converted.length === 1 ? "" : "s"}`
                );
              }}
            />
          )}
          </Suspense>
         <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden flex flex-col bg-gray-100 dark:bg-neutral-950">

          {/* selectedFolder !== null, not a truthy check - the root ("Briefcast") folder's key is
              "", which is falsy in JS even though it's a perfectly valid, currently-selected
              folder. A truthy check here silently treated selecting the root folder as "nothing
              selected" (observed directly: clicking it fell through to the empty state instead of
              showing a gallery). Same fix applies to the two ternary branches below.

              A real row above the viewer, not an absolute overlay on top of it - it used to float
              at top-3 left-3 directly over whatever the active viewer rendered there, which for
              ImageEditor/PdfAnnotator is that viewer's own persistent header (also flush top-left:
              a tools-toggle icon then the filename) - the two sat in the exact same few pixels, so
              this button visually swallowed the icon and the start of the filename (observed
              directly: only the filename's tail end still peeked out past this button's right
              edge). Stacking it as its own shrink-0 row instead means every viewer's own header,
              image/pdf included, renders in the space actually left for it. */}
          {/* Video/audio files (VideoPlayer) carry their "Back to …" button inside the player's own
              control bar instead (playerBackButton below), so the picture gets this row's height
              back - this row is only for the image/pdf/document viewers. */}
          {selectedFolder !== null && selectedFile && !isMediaFileSelected && !boardScreen && !docsScreen && (
            <div className="shrink-0 px-3 pt-3">
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                className="flex items-center gap-1 px-3 py-1.5 rounded-md bg-white/90 dark:bg-neutral-900/90 backdrop-blur-sm border border-gray-200 dark:border-neutral-800 text-sm text-gray-700 dark:text-neutral-200 hover:border-blue-400 dark:hover:border-blue-500 shadow-sm"
              >
                <IoChevronBack size={14} />
                Back to {folderDisplayName(selectedFolder)}
              </button>
            </div>
          )}

          {/* Folder gallery on screen after leaving something open: one click back to it. */}
          {selectedFolder !== null && !selectedFile && !boardScreen && !docsScreen && !whiteboardScreen && !videoEditorScreen && returnPoint && (
            <div className="shrink-0 px-3 pt-3">
              <button
                type="button"
                onClick={returnPoint.restore}
                title={`Go back to ${returnPoint.label}`}
                className="flex items-center gap-1 pl-2 pr-3 py-1 rounded-full bg-white/90 dark:bg-neutral-900/90 border border-gray-200 dark:border-neutral-800 text-xs font-medium text-gray-700 dark:text-neutral-200 hover:border-blue-400 dark:hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400 shadow-sm transition-colors"
              >
                <IoArrowUndoOutline size={13} />
                Back to {returnPoint.label}
              </button>
            </div>
          )}

          <div className="relative flex-1 min-w-0 min-h-0 overflow-hidden flex items-center justify-center">
          <Suspense
            fallback={
              <div className="w-full h-full flex items-center justify-center bg-gray-50 dark:bg-neutral-950 text-xs text-neutral-500 dark:text-neutral-400">
                Loading workspace…
              </div>
            }
          >
          {isNewVideoProjectOpen && (
            <NewVideoProjectDialog
              libraryImages={libraryImageClipFiles}
              libraryVideos={libraryClipVideoFiles}
              initialPickedPaths={newVideoInitialPhotos}
              resolveThumbnailUrl={resolveImageThumbnailUrl}
              resolveVideoThumbnailUrl={resolveVideoThumbnailUrl}
              onCreate={handleCreateVideoProject}
              onClose={() => {
                setIsNewVideoProjectOpen(false);
                setNewVideoInitialPhotos(undefined);
              }}
              hidden={isNewVideoDialogHidden}
            />
          )}
          {isMakingVideo && <ProjectPrepOverlay onFinished={handleMakingVideoFinished} onCancel={handleCancelMakingVideo} />}
          {videoEditorScreen?.mode === "home" ? (
            <VideoEditorHome
              videos={libraryVideoFiles}
              recentPaths={recentPaths}
              resolveThumbnailUrl={resolveVideoThumbnailUrl}
              onOpenVideo={(file, intent) => void handleOpenVideoInEditor(file, intent)}
              onWatchVideo={(file) => {
                setVideoEditorScreen(null);
                setDockerMode("record");
                void loadFileForPlayback(file.path, file.name);
              }}
              onOpenExternalVideo={(intent) => void handleOpenExternalVideoForEditing(intent)}
              onCreateVideo={(initialPhotos) => openNewVideoProjectDialog(initialPhotos)}
              onCreateBlankProject={() => void handleCreateBlankVideoProject()}
              onRenameVideo={(file, newName) => void renameFile({ name: file.name, path: file.path }, newName)}
              onDeleteVideo={(file) => void handleDeleteFile({ name: file.name, path: file.path })}
              onSendToPhone={openPhoneTransfer}
              externalDrag={editorHomeDrag}
              droppedPaths={editorHomeDrop}
              onTidyUp={() => setTidyOpen(true)}
            />
          ) : whiteboardScreen ? (
            <ErrorBoundary
              key={whiteboardScreen.mode === "editor" ? `editor-${whiteboardScreen.whiteboardId}` : "home"}
              fallbackTitle="This whiteboard ran into a problem"
              onReset={() => setWhiteboardScreen({ mode: "home" })}
            >
              <WhiteboardWorkspace
                screen={whiteboardScreen}
                onScreenChange={setWhiteboardScreen}
                onPresentingChange={handleWhiteboardPresentingChange}
              />
            </ErrorBoundary>
          ) : boardScreen ? (
            <ErrorBoundary
              key={boardScreen.mode === "editor" ? `board-${boardScreen.boardId}` : "board-home"}
              fallbackTitle="This design ran into a problem"
              onReset={() => setBoardScreen({ mode: "home" })}
            >
              <BoardWorkspace ref={boardEditorRef} screen={boardScreen} onScreenChange={setBoardScreen} libraryDraggingFiles={draggingFiles} />
            </ErrorBoundary>
          ) : docsScreen ? (
            <ErrorBoundary
              key={docsScreen.mode === "editor" ? `editor-${docsScreen.docId}` : "home"}
              fallbackTitle="This document ran into a problem"
              onReset={() => setDocsScreen({ mode: "home" })}
            >
              <DocsWorkspace
                screen={docsScreen}
                onScreenChange={setDocsScreen}
                libraryFiles={allLibraryFiles}
                onOpenLinkedFile={(path, name) => {
                  setDocsScreen(null);
                  void loadFileForPlayback(path, name);
                }}
              />
            </ErrorBoundary>
          ) : selectedFile ? (
            getFileCategory(selectedFile.name) === "pdf" ? (
              <ErrorBoundary
                key={`pdf-${selectedFile.path}`}
                fallbackTitle="This PDF viewer ran into a problem"
                onReset={() => setSelectedFile(null)}
              >
                <PdfAnnotator
                  key={selectedFile.path}
                  src={selectedFile.path}
                  sourcePath={selectedFile.sourcePath}
                  isFullscreen={isPdfFullscreen}
                  onToggleFullscreen={handleTogglePdfFullscreen}
                />
              </ErrorBoundary>
            ) : getFileCategory(selectedFile.name) === "image" ? (
              // HEIC/HEIF (iPhone's default photo format) has no Chromium/WebView2 decoder, but
              // selectedFile.path is already a silently-decoded, cached PNG for those by the time
              // it gets here (see resolveImageDisplayUrl/loadFileForPlayback) - ImageEditor never
              // has to know the source was HEIC at all.
              <ErrorBoundary
                key={`img-${selectedFile.path}`}
                fallbackTitle="This image editor ran into a problem"
                onReset={() => setSelectedFile(null)}
              >
                <ImageEditor
                  key={selectedFile.path}
                  sourcePath={selectedFile.sourcePath}
                  title={selectedFile.name}
                  onSaved={handleImageSaved}
                  store={imageEditStore}
                  isToolsPanelOpen={dockerMode === "file-tools"}
                  onToolsPanelOpenChange={(open) => setDockerMode(open ? "file-tools" : "record")}
                  onBack={() => setSelectedFile(null)}
                  onOpenWithBoard={() => handleOpenImageWithBoard(selectedFile)}
                />
              </ErrorBoundary>
            ) : getFileCategory(selectedFile.name) === "document" || getFileExtension(selectedFile.name) === "zip" ? (
              // .docx/.md/.txt/.zip have no in-app renderer, unlike
              // pdf/image/video above - hand off to the OS's own default app rather than pretending
              // to preview them.
              <div key={selectedFile.path} className="w-full h-full flex flex-col items-center justify-center gap-3 bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300">
                <MdOutlineDescription size={48} className="text-neutral-300 dark:text-neutral-600" />
                <p className="text-sm font-medium max-w-md truncate px-4">{selectedFile.name}</p>
                <p className="text-xs text-neutral-400 dark:text-neutral-500">This file type can't be previewed inside Briefcast.</p>
                <button
                  type="button"
                  onClick={() => invoke("open_file_with_default_app", { filepath: selectedFile.sourcePath }).catch((err) => setError(`Failed to open file: ${err}`))}
                  className="mt-1 px-4 py-2 text-sm rounded-md bg-blue-600 text-white hover:bg-blue-700"
                >
                  Open with default app
                </button>
              </div>
            ) : (
              <EditorStudioShell
                leftRail={
                  isEditingVideo ? (
                    <Suspense fallback={<div className="flex-1 bg-[#111114]" />}>
                      <StudioLeftRail />
                    </Suspense>
                  ) : undefined
                }
                rightInspector={
                  isEditingVideo ? (
                    <Suspense fallback={<div className="flex-1 bg-[#111114]" />}>
                      <StudioRightInspector />
                    </Suspense>
                  ) : undefined
                }
                header={
                  isEditingVideo ? (
                  <EditorMenuBar
                    fileName={selectedFile.name}
                    filePath={selectedFile.sourcePath}
                    duration={totalOutputDuration > 0 ? totalOutputDuration : (playerEditTimeline?.duration ?? 0)}
                    isEdited={editStore.canUndo}
                    isSaving={editStore.isSaving}
                    canUndo={editStore.canUndo || (isFinding && findHideHistoryState.canUndo)}
                    canRedo={editStore.canRedo || (isFinding && findHideHistoryState.canRedo)}
                    canExport={
                      isSelectedVideoProject
                        ? editStore.clips.length > 0 || editStore.audioOverlays.length > 0
                        : editStore.canUndo || (editStore.editState ? hasVideoEdits(editStore.editState, selectedFile.sourcePath) : false)
                    }
                    hasClips={editStore.clips.length > 0}
                    hasSelection={editStore.clips.length > 0}
                    onNewProject={() => setIsNewVideoProjectOpen(true)}
                    onOpenFile={() => void handleOpenExternalFile()}
                    onRename={(newName) => void renameFile({ name: selectedFile.name, path: selectedFile.sourcePath }, newName)}
                    onConvert={isSelectedVideoProject ? undefined : () => setConversionFile(selectedFile)}
                    onCompress={isSelectedVideoProject ? undefined : () => setCompressionFile(selectedFile)}
                    onFixForSharing={isSelectedVideoProject ? undefined : () => setFixSharingFile({ path: selectedFile.sourcePath, name: selectedFile.name })}
                    onMoveOrCopy={() => {
                      const rect = document.querySelector("[data-docker-menu-trigger]")?.getBoundingClientRect();
                      setTransferMenu({
                        files: [{ name: selectedFile.name, path: selectedFile.sourcePath }],
                        anchor: rect ? { left: rect.left, top: rect.top - 100 } : { left: 100, top: 100 },
                      });
                    }}
                    onTransferToPhone={isSelectedVideoProject ? undefined : () => openPhoneTransfer([selectedFile])}
                    onSetThumbnail={isSelectedVideoProject ? undefined : () => videoPlayerRef.current?.openThumbnailPicker()}
                    onOpenFrameInDesign={isSelectedVideoProject ? undefined : () => void handleOpenVideoFrameInDesign(selectedFile)}
                    onShowInFolder={() => void invoke("open_file_from_directory", { filepath: selectedFile.sourcePath })}
                    onExport={() => void editor.commandBus.dispatch({ type: "project.export" }, "menu")}
                    onSwitchToWatch={
                      isSelectedVideoProject
                        ? undefined
                        : () => {
                            setDockerMode("record");
                            setVideoEditorScreen(null);
                          }
                    }
                    onClose={() => {
                      setSelectedFile(null);
                      setDockerMode("record");
                      setVideoEditorScreen(null);
                    }}
                    onUndo={() => {
                      if (isFinding && findHideHistoryRef.current?.undo()) return;
                      void editor.commandBus.dispatch({ type: "edit.undo" }, "menu");
                    }}
                    onRedo={() => {
                      if (isFinding && findHideHistoryRef.current?.redo()) return;
                      void editor.commandBus.dispatch({ type: "edit.redo" }, "menu");
                    }}
                    onSplit={() => void editor.commandBus.dispatch({ type: "clip.split" }, "menu")}
                    onDelete={() => void editor.commandBus.dispatch({ type: "clip.delete" }, "menu")}
                    onDuplicate={() => void editor.commandBus.dispatch({ type: "clip.duplicate" }, "menu")}
                    onSelectAll={() => void editor.commandBus.dispatch({ type: "selection.selectAllClips" }, "menu")}
                    onFlipHorizontal={() => void editor.commandBus.dispatch({ type: "clip.flipHorizontal" }, "menu")}
                    onOpenEffects={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "effects" }, "menu")}
                    onInsertMedia={() => void editor.commandBus.dispatch({ type: "clip.insertFromPicker" }, "menu")}
                    onAddAudio={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "music" }, "menu")}
                    onAddText={() => editor.toggleCanvasMode("place-text")}
                    onAddScene={() => void editor.commandBus.dispatch({ type: "overlay.addScene" }, "menu")}
                    onAddElements={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "elements" }, "menu")}
                    onAddStickers={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "elements" }, "menu")}
                    onAutoZoom={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "auto-zoom" }, "menu")}
                    onTrimSilence={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "silence" }, "menu")}
                    onViewSwitches={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "view-switch" }, "menu")}
                    onCaptions={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "captions" }, "menu")}
                    onTranscript={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "transcript" }, "menu")}
                    onScreenStyle={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "screen-style" }, "menu")}
                    onColorGrade={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "effects" }, "menu")}
                    onFindShorts={() => void editor.commandBus.dispatch({ type: "panel.open", panel: "shorts" }, "menu")}
                    onScreenOptions={() => handleOpenSettings("recording")}
                    onAudioSettings={() => handleOpenSettings("audio")}
                    onShortcuts={() => handleOpenSettings("help")}
                    onPreferences={() => handleOpenSettings("appearance")}
                    proxyEnabled={!!activeProxy}
                    proxyBuilding={proxyBuilding}
                    onToggleProxy={isSelectedVideoProject ? undefined : () => void handleToggleProxy()}
                    isRecording={anyRecordingActive}
                    onRecord={() => {
                      if (anyRecordingActive) {
                        void handleStopRecording();
                      } else {
                        window.dispatchEvent(new CustomEvent(OPEN_RECORD_MODAL_EVENT));
                      }
                    }}
                  />
                  ) : undefined
                }
              >
                  <ErrorBoundary
                    key={`video-${selectedFile.path}`}
                    fallbackTitle="The media player ran into a problem"
                    onReset={() => {
                      setSelectedFile(null);
                      setDockerMode("record");
                      setVideoEditorScreen(null);
                    }}
                  >
                  <VideoPlayer
                ref={videoPlayerRef}
                key={selectedFile.path}
                src={selectedFile.path}
                filePath={selectedFile.sourcePath}
                title={selectedFile.name}
                autoPlay={!isEmptyVideoProject}
                initialTime={isSelectedVideoProject ? 0 : getResumeTime(selectedFile.sourcePath)}
                loop={isAudioSelected && audioRepeatMode === "one"}
                onTimeUpdate={(time) => {
                  handleMediaTimeUpdate(time);
                  if (!previewSwitchPendingRef.current && !handoffRef.current?.isActive()) setPlayheadSourceTime(time);
                }}
                onPlayStateChange={setPlayerIsPlaying}
                onEnded={handleMediaEnded}
                onPrevious={hasSiblingMedia ? () => (isAudioSelected ? navigateAudio(-1) : navigateVideo(-1)) : undefined}
                onNext={hasSiblingMedia ? () => (isAudioSelected ? navigateAudio(1) : navigateVideo(1)) : undefined}
                autoplayNext={isAudioSelected ? audioAutoplayNext : videoAutoplayNext}
                onEditVideo={
                  getFileCategory(selectedFile.name) === "video" && !isSelectedVideoProject
                    ? () => {
                        if (dockerMode === "file-tools") {
                          setDockerMode("record");
                          setVideoEditorScreen(null);
                          return;
                        }
                        setDockerMode("file-tools");
                        setVideoEditorScreen({ mode: "editing" });
                        window.dispatchEvent(new Event(SHOW_DOCKER_EVENT));
                      }
                    : undefined
                }
                isEditingVideo={dockerMode === "file-tools"}
                editTimeline={playerEditTimeline}
                onAutoplayNextChange={() =>
                  isAudioSelected ? setAudioAutoplayNext((prev) => !prev) : setVideoAutoplayNext((prev) => !prev)
                }
                overlay={
                  getFileCategory(selectedFile.name) === "video"
                    ? (fullFrame) => (
                      <PlayheadOutputConsumer>
                        {(currentOutputTime) => {
                        // With a Screen Style the edited picture - and every layer placed on it - is laid
                        // out in the frame's content rectangle with the wallpaper around it; only the
                        // shortcut chips and captions sit on the whole frame, as export composites them.
                        const inset = screenContentInset;
                        const frameRect = inset
                          ? { left: fullFrame.left + inset.x * fullFrame.width, top: fullFrame.top + inset.y * fullFrame.height, width: inset.width * fullFrame.width, height: inset.height * fullFrame.height }
                          : fullFrame;
                        const contentBox = { left: (inset?.x ?? 0) * fullFrame.width, top: (inset?.y ?? 0) * fullFrame.height, width: frameRect.width, height: frameRect.height };
                        // Pictures and text: on the picture, or - with a Screen Style - over the frame
                        // around it, laid out on the picture still but free to sit on the padding
                        // (export composites them after the frame too, prepareExport's onFrame).
                        const overlayLayer = (
                        <VideoOverlayLayer
                          frameRect={frameRect}
                          overlays={editStore.textOverlays}
                          imageOverlays={editStore.imageOverlays}
                          currentOutputTime={currentOutputTime}
                          selectedOverlayId={selectedOverlayId}
                          onSelectOverlay={setSelectedOverlayId}
                          selectedImageOverlayId={selectedImageOverlayId}
                          onSelectImageOverlay={setSelectedImageOverlayId}
                          isPlaying={playerIsPlaying}
                          isPlacingText={isPlacingText}
                          onPlacementConsumed={() => editor.setCanvasMode("select")}
                          onAddTextOverlay={editStore.addTextOverlay}
                          onUpdateTextOverlayContent={(id, patch) => editStore.updateTextOverlayContent(id, keyframeAwarePatch(editStore.textOverlays.find((o) => o.id === id), patch))}
                          getOutputTime={getExactOutputTime}
                          onDeleteTextOverlay={editStore.deleteTextOverlay}
                          onDuplicateTextOverlay={(id) => setSelectedOverlayId(editStore.duplicateTextOverlay(id))}
                          onBringTextOverlayToFront={editStore.bringTextOverlayToFront}
                          onSendTextOverlayToBack={editStore.sendTextOverlayToBack}
                          isPlacingImage={isPlacingImage}
                          onPlacementImageConsumed={() => editor.setCanvasMode("select")}
                          onAddImageOverlay={editStore.addImageOverlay}
                          onUpdateImageOverlayContent={(id, patch) => editStore.updateImageOverlayContent(id, keyframeAwarePatch(editStore.imageOverlays.find((o) => o.id === id), patch))}
                          onDeleteImageOverlay={editStore.deleteImageOverlay}
                          onDuplicateImageOverlay={(id) => setSelectedImageOverlayId(editStore.duplicateImageOverlay(id))}
                          onBringImageOverlayToFront={editStore.bringImageOverlayToFront}
                          onSendImageOverlayToBack={editStore.sendImageOverlayToBack}
                          blurOverlays={editStore.blurOverlays}
                          selectedBlurOverlayId={selectedBlurOverlayId}
                          onSelectBlurOverlay={setSelectedBlurOverlayId}
                          isPlacingBlur={isPlacingBlur}
                          onPlacementBlurConsumed={() => editor.setCanvasMode("select")}
                          onAddBlurOverlay={editStore.addBlurOverlay}
                          onUpdateBlurOverlayContent={editStore.updateBlurOverlayContent}
                          onDeleteBlurOverlay={editStore.deleteBlurOverlay}
                          onClearAllBlurOverlays={() => {
                            editStore.clearAllBlurOverlays();
                            setSelectedBlurOverlayId(null);
                          }}
                          onDuplicateBlurOverlay={(id) => setSelectedBlurOverlayId(editStore.duplicateBlurOverlay(id))}
                          onSetOverlayTime={(kind, id, edge, time) => {
                            const clamped = Math.max(0, Math.min(totalOutputDuration, time));
                            if (kind === "text") editStore.resizeTextOverlayTime(id, edge, clamped);
                            else if (kind === "image") editStore.resizeImageOverlayTime(id, edge, clamped);
                            else editStore.resizeBlurOverlayTime(id, edge, clamped);
                          }}
                          onTrackMotion={startMotionTrack}
                          totalOutputDuration={totalOutputDuration}
                          placeBounds={inset ? { x0: -inset.x / inset.width, y0: -inset.y / inset.height, x1: (1 - inset.x) / inset.width, y1: (1 - inset.y) / inset.height } : undefined}
                        />
                        );
                        return (
                        <>
                          <div className="absolute pointer-events-none" style={contentBox}>
                          {/* Empty .briefvideo project: welcoming canvas prompt instead of inert black screen. */}
                          {isEmptyVideoProject && !editStore.loading && (
                            <div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none px-4">
                              <div className="pointer-events-auto flex flex-col items-center text-center max-w-sm rounded-2xl border border-white/10 bg-neutral-950/85 backdrop-blur-md px-6 py-6 shadow-2xl">
                                <div className="w-11 h-11 rounded-xl bg-white/[0.06] border border-white/10 flex items-center justify-center text-white/75 mb-3">
                                  <IoFilmOutline size={22} />
                                </div>
                                <h3 className="text-sm font-semibold text-white">Your project is empty</h3>
                                <p className="mt-1 text-xs text-white/55 leading-relaxed">
                                  Drop videos or photos onto the timeline below, or add media to start editing.
                                </p>
                                <div className="mt-4 flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void editor.commandBus.dispatch({ type: "clip.insertFromPicker" }, "ui")}
                                    className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors"
                                  >
                                    Add media
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void editor.commandBus.dispatch({ type: "overlay.addScene" }, "ui")}
                                    className="px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white/90 text-xs font-medium transition-colors"
                                  >
                                    Add scene
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}
                          {/* A project that is only sound: its live waveform over the blank picture. */}
                          {isVideoProjectPath(selectedFile.sourcePath) && editStore.clips.length === 0 && editStore.audioOverlays.length > 0 && (
                            <AudioOnlyStage audioOverlays={editStore.audioOverlays} isPlaying={playerIsPlaying} currentOutputTime={currentOutputTime} />
                          )}
                          {/* The next clip, covering the player while it switches to it. Under
                              the transition preview, which draws the outgoing clip over it. */}
                          <ClipHandoffLayer
                            frameRect={frameRect}
                            clips={editStore.playbackClips}
                            activeClipId={activeClipEffects?.id ?? null}
                            apiRef={handoffRef}
                            resolveClipUrl={resolveTimelineClipUrl}
                            getMainState={getMainPlaybackState}
                            isMainSwitching={isMainSwitching}
                            seekMain={seekMainPlayer}
                            onTime={setPlayheadSourceTime}
                          />
                          {/* Inline Stage scenes belong to the base video track — mounted BEFORE
                              ClipFxLayer, TransitionPreviewLayer and EdgeTransitionPreviewLayer so
                              every transition (Cube, Glitch, Page Curl, Crossfade...) and clip FX
                              composites live over inline Stage Scenes just as export renders them. */}
                          {(() => {
                            const inlineIds = new Set(editStore.clips.map((c) => c.sceneId).filter((id): id is string => !!id));
                            const inlineScenes = editStore.scenes.filter((s) => inlineIds.has(s.id));
                            const overlayScenes = editStore.scenes.filter((s) => !inlineIds.has(s.id));
                            return (
                              <>
                                {inlineScenes.length > 0 && (
                                  <StageLayer mode="render" inline frameRect={frameRect} scenes={inlineScenes} currentOutputTime={currentOutputTime} getOutputTime={getExactOutputTime} isPlaying={playerIsPlaying} />
                                )}
                                {/* The clip's effect (echo, RGB split...) over its picture (clipFx.ts). */}
                                <ClipFxLayer
                                  frameRect={frameRect}
                                  clips={editStore.clips}
                                  activeClipId={activeClipEffects?.id ?? null}
                                  currentOutputTime={currentOutputTime}
                                  isPlaying={playerIsPlaying}
                                  getOutputTime={getExactOutputTime}
                                  getPlaybackState={getPlayerPlaybackState}
                                  getVideoElement={getMainVideoElement}
                                />
                                {/* The recorded pointer, drawn on the clip's own picture (pointerTrack.ts). */}
                                <PointerLayer
                                  frameRect={frameRect}
                                  clips={editStore.clips}
                                  activeClipId={activeClipEffects?.id ?? null}
                                  recordings={clipRecordings}
                                  style={pointerStyle}
                                  frame={projectFrame}
                                  currentOutputTime={currentOutputTime}
                                  isPlaying={playerIsPlaying}
                                  getPlaybackState={getPlayerPlaybackState}
                                />
                                {/* Transition preview over both video clips and inline Stage Scenes —
                                    beneath adjustment layers, PiP tracks, overlay scenes and overlays. */}
                                <TransitionPreviewLayer
                                  frameRect={frameRect}
                                  clips={editStore.clips}
                                  scenes={editStore.scenes}
                                  activeClipId={activeClipEffects?.id ?? null}
                                  currentOutputTime={currentOutputTime}
                                  isPlaying={playerIsPlaying}
                                  getOutputTime={getExactOutputTime}
                                  getPlaybackState={getPlayerPlaybackState}
                                  getVideoElement={getMainVideoElement}
                                  resolveClipUrl={resolveTimelineClipUrl}
                                />
                                {/* The video's intro / outro, on the assembled video as export draws them. */}
                                <EdgeTransitionPreviewLayer
                                  frameRect={frameRect}
                                  edges={editStore.edgeTransitions}
                                  totalDuration={totalOutputDuration}
                                  currentOutputTime={currentOutputTime}
                                  isPlaying={playerIsPlaying}
                                  getOutputTime={getExactOutputTime}
                                  getVideoElement={getMainVideoElement}
                                />
                                {/* Adjustment layers on the video itself - beneath blur regions and every
                                    overlay, where export applies them. */}
                                <AdjustmentLayersLayer mode="under" frameRect={frameRect} layers={editStore.adjustmentLayers} currentOutputTime={currentOutputTime} isPlaying={playerIsPlaying} getOutputTime={getExactOutputTime} />
                                {reframePreview && <ReframePreviewLayer preview={reframePreview} getOutputTime={getExactOutputTime} fallbackTime={currentOutputTime} isPlaying={playerIsPlaying} />}
                                {/* Video tracks (PiP, B-roll) straight on the video - under blur regions,
                                    pictures and text, where export composites them (videoTracks.ts). */}
                                <PipOverlayLayer
                                  frameRect={frameRect}
                                  pipOverlays={editStore.pipOverlays}
                                  currentOutputTime={currentOutputTime}
                                  totalOutputDuration={totalOutputDuration}
                                  isPlaying={playerIsPlaying}
                                  selectedPipOverlayId={selectedPipOverlayId}
                                  onSelectPipOverlay={setSelectedPipOverlayId}
                                  isPlacingPip={isPlacingPip}
                                  onPlacementPipConsumed={() => editor.setCanvasMode("select")}
                                  onAddPipOverlay={editStore.addPipOverlay}
                                  onUpdatePipOverlayContent={editStore.updatePipOverlayContent}
                                  onDeletePipOverlay={editStore.deletePipOverlay}
                                  getOutputTime={getExactOutputTime}
                                  hiddenTracks={editStore.hiddenVideoTracks}
                                  panelRequest={pipPanelRequest}
                                />
                                {/* Overlay Stage scenes (e.g. lower-thirds over footage) over PiP tracks,
                                    beneath blur regions, pictures and text — matching export stacking. */}
                                {overlayScenes.length > 0 && (
                                  <StageLayer mode="render" frameRect={frameRect} scenes={overlayScenes} currentOutputTime={currentOutputTime} getOutputTime={getExactOutputTime} isPlaying={playerIsPlaying} />
                                )}
                              </>
                            );
                          })()}
                          {!inset && overlayLayer}
                        <AdjustmentLayersLayer mode="over" frameRect={frameRect} layers={editStore.adjustmentLayers} currentOutputTime={currentOutputTime} isPlaying={playerIsPlaying} getOutputTime={getExactOutputTime} />
                        </div>
                        {/* The frame around the edited picture, then what sits on the frame itself. */}
                        {editStore.screenStyle && projectFrame && (
                          <ScreenBackdropLayer
                            style={editStore.screenStyle}
                            frame={projectFrame}
                            activeClipEffects={activeClipEffects}
                            progress={
                              activeClipEffects
                                ? Math.max(
                                    0,
                                    Math.min(
                                      1,
                                      (currentOutputTime - 0) /
                                        Math.max(
                                          0.01,
                                          (activeClipEffects.sourceEnd - activeClipEffects.sourceStart) /
                                            Math.max(0.1, activeClipEffects.speed ?? 1)
                                        )
                                    )
                                  )
                                : 0
                            }
                          />
                        )}
                        {inset && (
                          <div className="absolute pointer-events-none" style={contentBox}>
                            {overlayLayer}
                          </div>
                        )}
                        <KeystrokeLayer frameRect={fullFrame} chips={keyChips} style={keystrokeStyle} getOutputTime={getExactOutputTime} fallbackTime={currentOutputTime} isPlaying={playerIsPlaying} />
                        {/* The canvas as the phone's screen - its corners, camera and app areas (guides only). */}
                        {editStore.canvas && phonePreview && <PhonePreviewLayer canvas={editStore.canvas} width={fullFrame.width} height={fullFrame.height} isPlaying={playerIsPlaying} />}
                        {/* Rearranging the selected layer's split screen, right over the picture. */}
                        {selectedSplit && !playerIsPlaying && (
                          <div className="absolute left-0 right-0 flex justify-center pointer-events-none" style={{ top: Math.max(6, fullFrame.height * 0.055), zIndex: 70 }}>
                            <SplitArrangeBar
                              settings={selectedSplit.settings}
                              cells={selectedSplit.cells}
                              frameAspect={frameRect.width / Math.max(1, frameRect.height)}
                              onChange={(change) => editStore.updateSplitGroup({ group: selectedSplit.group, ...change }, frameRect.width / Math.max(1, frameRect.height))}
                              onEdit={() => window.dispatchEvent(new CustomEvent("briefcast:edit-split", { detail: { group: selectedSplit.group } }))}
                            />
                          </div>
                        )}
                        {/* Above PiP and every other overlay - same stacking as the export, where the
                            captions are the last video stage (export_trimmed_video). */}
                        {editStore.captions?.settings.enabled && captionLines.length > 0 && (
                          <CaptionOverlayLayer
                            frameRect={fullFrame}
                            lines={captionLines}
                            settings={editStore.captions.settings}
                            currentOutputTime={currentOutputTime}
                            isPlaying={playerIsPlaying}
                            clipSpeed={activeClipEffects?.speed ?? 1}
                          />
                        )}
                        {/* Tools that work on the picture itself, laid out with it. */}
                        <div className="absolute pointer-events-none" style={contentBox}>
                        {isFinding && (
                          <FindHideTool
                            frameRect={frameRect}
                            status={findStatus}
                            historyRef={findHideHistoryRef}
                            onHistoryChange={setFindHideHistoryState}
                            existingBlurCount={editStore.blurOverlays.length}
                            onClearAllBlurs={() => {
                              editStore.clearAllBlurOverlays();
                              setSelectedBlurOverlayId(null);
                              setFindStatus({ phase: "idle" });
                            }}
                            onFind={(target, effect, shape, sensitivity, anchorTime, person, excludePerson) => void runFindAndHide(target, effect, shape, sensitivity, anchorTime, person, excludePerson)}
                            onFindSensitive={(options, effect, shape) => {
                              const clipIds =
                                options.scope === "current" && editor.selection?.kind === "clip" && editor.selection.ids.length > 0
                                  ? editor.selection.ids
                                  : undefined;
                              void runFindSensitive({ ...options, clipIds }, effect, shape);
                            }}
                            onProbe={probeOutline}
                            faceMatching={faceMatching}
                            getTime={getExactOutputTime}
                            currentTime={currentOutputTime}
                            onDrawStart={() => {
                              if (videoPlayerRef.current?.getPlaybackState()?.paused === false) videoPlayerRef.current.togglePlay();
                            }}
                            onCancelSearch={() => {
                              if (findStatus.phase === "downloading") void cancelFaceMatchingDownload();
                              if (findJobRef.current) {
                                void cancelFind(findJobRef.current);
                                void cancelFindSensitive(findJobRef.current);
                              }
                              findJobRef.current = null;
                              setFindStatus({ phase: "idle" });
                            }}
                            onClose={() => {
                              // Keep any active Find & hide job running in the background so closing
                              // the tool never throws away progress; only the Stop button cancels it.
                              editor.setCanvasMode("select");
                            }}
                          />
                        )}
                        {((!isFinding && findStatus.phase !== "idle") || captionJob.phase !== "idle") && (
                          <div
                            className="absolute right-3 top-3 pointer-events-none flex flex-col gap-2 w-64"
                            style={{ zIndex: 106 }}
                          >
                            {!isFinding && findStatus.phase !== "idle" && (
                              <div
                                className="pointer-events-auto rounded-xl bg-neutral-900/92 backdrop-blur-md border border-white/15 shadow-2xl px-3 py-2 text-white/90 flex flex-col gap-1.5"
                                onPointerDown={(e) => e.stopPropagation()}
                              >
                                {findStatus.phase === "downloading" || findStatus.phase === "searching" ? (
                                  <>
                                    <div className="flex items-center justify-between gap-2 text-[11px]">
                                      <span className="flex items-center gap-1.5 truncate font-medium">
                                        <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                                        <span className="truncate">
                                          {findStatus.phase === "downloading"
                                            ? `Downloading face AI… ${Math.round(findStatus.progress * 100)}%`
                                            : `${findStatus.label ?? "Applying blur"}… ${Math.round(findStatus.progress * 100)}%`}
                                        </span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (findStatus.phase === "downloading") void cancelFaceMatchingDownload();
                                          if (findJobRef.current) {
                                            void cancelFind(findJobRef.current);
                                            void cancelFindSensitive(findJobRef.current);
                                          }
                                          findJobRef.current = null;
                                          setFindStatus({ phase: "idle" });
                                        }}
                                        className="text-[10px] text-red-300 hover:text-red-200 shrink-0"
                                      >
                                        Stop
                                      </button>
                                    </div>
                                    <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                                      <div
                                        className={`h-full transition-[width] ${findStatus.phase === "downloading" ? "bg-sky-400" : "bg-emerald-400"}`}
                                        style={{ width: `${Math.max(4, Math.round(findStatus.progress * 100))}%` }}
                                      />
                                    </div>
                                    <div className="flex items-center justify-between text-[10px] text-white/55">
                                      <span>Running in background — keep editing</span>
                                      {findStatus.phase === "searching" && findStatus.found > 0 && (
                                        <span className="text-emerald-300 font-medium">{findStatus.found} found</span>
                                      )}
                                    </div>
                                  </>
                                ) : findStatus.phase === "done" ? (
                                  <div className="flex items-start justify-between gap-2 text-[11px]">
                                    <span className="text-emerald-300 leading-snug">
                                      {findStatus.summary ?? `Applied ${findStatus.found} tracked ${findStatus.found === 1 ? "blur" : "blurs"} to timeline.`}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setFindStatus({ phase: "idle" })}
                                      className="text-[10px] text-white/55 hover:text-white shrink-0"
                                    >
                                      Dismiss
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex flex-col gap-1.5 text-[11px]">
                                    <span className="text-red-300 leading-snug">{findStatus.message}</span>
                                    <div className="flex items-center justify-end gap-2 text-[10px]">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setFindStatus({ phase: "idle" });
                                          editor.setCanvasMode("find-hide");
                                        }}
                                        className="text-emerald-300 hover:text-emerald-200 font-medium"
                                      >
                                        Try again
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setFindStatus({ phase: "idle" })}
                                        className="text-white/55 hover:text-white"
                                      >
                                        Dismiss
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            {captionJob.phase !== "idle" && (
                              <div
                                className="pointer-events-auto rounded-xl bg-neutral-900/92 backdrop-blur-md border border-white/15 shadow-2xl px-3 py-2 text-white/90 flex flex-col gap-1.5"
                                onPointerDown={(e) => e.stopPropagation()}
                              >
                                {captionJob.phase === "running" ? (
                                  <>
                                    <div className="flex items-center justify-between gap-2 text-[11px]">
                                      <span className="flex items-center gap-1.5 truncate font-medium">
                                        <span className="inline-block w-2 h-2 rounded-full bg-blue-400 animate-pulse shrink-0" />
                                        <span className="truncate">
                                          {captionJob.downloadingModel
                                            ? `Downloading Whisper… ${Math.round(captionJob.progress)}%`
                                            : captionJob.total > 1
                                              ? `Captions (${captionJob.index + 1}/${captionJob.total})… ${Math.round(captionJob.progress)}%`
                                              : `Transcribing captions… ${Math.round(captionJob.progress)}%`}
                                        </span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={cancelCaptionJob}
                                        className="text-[10px] text-red-300 hover:text-red-200 shrink-0"
                                      >
                                        Stop
                                      </button>
                                    </div>
                                    <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                                      <div
                                        className="h-full bg-blue-400 transition-[width]"
                                        style={{ width: `${Math.max(4, Math.min(100, Math.round(captionJob.progress)))}%` }}
                                      />
                                    </div>
                                    <span className="text-[10px] text-white/55">
                                      Running in background — keep editing
                                    </span>
                                  </>
                                ) : captionJob.phase === "done" ? (
                                  <div className="flex items-start justify-between gap-2 text-[11px]">
                                    <span className="text-emerald-300 leading-snug">
                                      {captionJob.summary ?? "Captions ready — applied to timeline."}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={dismissCaptionJob}
                                      className="text-[10px] text-white/55 hover:text-white shrink-0"
                                    >
                                      Dismiss
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-start justify-between gap-2 text-[11px]">
                                    <span className="text-red-300 leading-snug">
                                      {captionJob.error ?? "Caption transcription failed."}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={dismissCaptionJob}
                                      className="text-[10px] text-white/55 hover:text-white shrink-0"
                                    >
                                      Dismiss
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        {isMarkingBubble && (
                          <WebcamBubbleMarker
                            frameRect={frameRect}
                            sourcePath={activeClipEffects?.sourcePath ?? selectedFile.sourcePath}
                            onConfirm={(region) => handleBubbleMarked(activeClipEffects?.sourcePath ?? selectedFile.sourcePath, region)}
                            onCancel={() => editor.setCanvasMode("select")}
                          />
                        )}
                        <StageLayer
                          mode="controls"
                          frameRect={frameRect}
                          scenes={editStore.scenes}
                          currentOutputTime={currentOutputTime}
                          getOutputTime={getExactOutputTime}
                          selectedSceneId={selectedSceneId}
                          onSelectScene={selectScene}
                          onUpdateScene={editStore.updateScene}
                          onDeleteScene={editStore.deleteScene}
                          onDuplicateScene={(id) => selectScene(editStore.duplicateScene(id))}
                          isSceneInline={(id) => editStore.clips.some((c) => c.sceneId === id)}
                          onToggleScenePlacement={(id) => {
                            const frame = { width: Math.max(2, Math.round(frameRect.width || 1920)), height: Math.max(2, Math.round(frameRect.height || 1080)) };
                            void editStore.toggleScenePlacement(id, frame).then((t) => {
                              if (t !== null) requestAnimationFrame(() => seekPlaybackTime(t + 0.5));
                            });
                          }}
                          onSeek={(t) => {
                            if (videoPlayerRef.current?.getPlaybackState()?.paused === false) videoPlayerRef.current.togglePlay();
                            seekPlaybackTime(t);
                          }}
                        />
                        <AdjustmentLayersLayer
                          mode="controls"
                          frameRect={frameRect}
                          layers={editStore.adjustmentLayers}
                          currentOutputTime={currentOutputTime}
                          selectedId={selectedAdjustmentId}
                          onSelect={selectAdjustment}
                          onUpdate={editStore.updateAdjustmentLayer}
                          onSetTime={(id, edge, time) => editStore.resizeAdjustmentLayerTime(id, edge, Math.max(0, Math.min(totalOutputDuration, time)))}
                          onDuplicate={(id) => selectAdjustment(editStore.duplicateAdjustmentLayer(id))}
                          onDelete={editStore.deleteAdjustmentLayer}
                          onTrackMotion={(id) => startMotionTrack("adjustment", id)}
                        />
                        {trackSession && (
                          <TrackTargetPicker
                            key={`${trackSession.kind}:${trackSession.id}`}
                            frameRect={frameRect}
                            initial={trackSession.initial}
                            defaultName={trackSession.defaultName}
                            canFollowScale={trackSession.kind !== "blur" && trackSession.kind !== "adjustment"}
                            canFollowRotation={trackSession.kind !== "blur" && trackSession.kind !== "adjustment"}
                            promptLabel={
                              trackSession.kind === "standalone"
                                ? "Box the object to track"
                                : "Box what it should follow"
                            }
                            tracking={trackSession.tracking}
                            error={trackSession.error}
                            onTrack={(target, opts) => void runMotionTrack(target, opts)}
                            onCancel={cancelMotionTrack}
                          />
                        )}
                        {!trackSession && editor.visibleMotionTrackId && (() => {
                          const visibleTrack = editStore.motionTracks.find((t) => t.id === editor.visibleMotionTrackId);
                          if (!visibleTrack) return null;
                          return (
                            <MotionTrackCanvasOverlay
                              track={visibleTrack}
                              frameRect={frameRect}
                              currentOutputTime={currentOutputTime}
                              isPlaying={editor.isPlaying}
                              repairing={trackRepairing?.trackId === visibleTrack.id ? { progress: trackRepairing.progress } : null}
                              onRepairAt={(trackId, time, box) => void repairTrackAt(trackId, time, box)}
                              onClose={() => editor.setVisibleMotionTrackId(null)}
                            />
                          );
                        })()}
                        {isCroppingClip && activeClipEffects && (
                          // Keyed on the active clip's own id so a clip change mid-drag (playback
                          // crossing a cut while the user is still holding a handle down - rare,
                          // but possible) unmounts/remounts this instead of silently committing
                          // the in-progress drag to whatever clip happens to be active at release:
                          // onChange closes over `activeClipEffects.id` fresh every render, so
                          // without this key a mid-drag identity change would let the commit land
                          // on the wrong clip using frame geometry computed against the OLD one.
                          <ClipCropOverlay
                            key={activeClipEffects.id}
                            frameRect={frameRect}
                            crop={activeClipEffects.crop}
                            onChange={(crop) => editStore.updateClipEffects(activeClipEffects.id, { crop })}
                            onLivePreview={(crop) => videoPlayerRef.current?.previewCropLive(crop)}
                          />
                        )}
                        </div>
                      </>
                        );
                        }}
                      </PlayheadOutputConsumer>
                    )
                    : undefined
                }
                contentInset={screenContentInset}
                controlsLeading={
                  <div className="flex items-center gap-1.5 min-w-0">
                    {playerBackButton}
                    <LinksControl self={fileRef(selectedFile.sourcePath)} title={selectedFile.name} variant="player" />
                  </div>
                }
                onSidebarPanelChange={handlePlayerSidebarPanelChange}
                trackVolume={editStore.videoAudioVolume}
                trackMuted={editStore.videoAudioMuted || !!activeClipEffects?.muted || silencedBySolo(mixerSession, VIDEO_CHANNEL)}
                trackFx={editStore.videoAudioFx}
                // The master bus in use takes every sound through it - this one included.
                meterTrack={mixerSession.open || !isNeutralMaster(editStore.master)}
                activeClipEffects={activeClipEffects}
                frameBackground={canvasBlur ? "blur" : null}
                gradeLut={activeGradeLut}
                playbackResolution={editor.layout.playbackResolution}
                onNoiseReductionStatusChange={setNoiseReductionStatus}
              />
                  </ErrorBoundary>
              </EditorStudioShell>
            )
          ) : selectedFolder !== null && activeFileCategory === "image" ? (
            <ImageFolderGallery
              files={selectedFolderImages}
              folderLabel={folderDisplayName(selectedFolder)}
              resolveThumbnailUrl={resolveImageThumbnailUrl}
              resolveFullUrl={resolveImageDisplayUrl}
              onOpenImage={(file) => loadFileForPlayback(file.path, file.name)}
              onDeleteFile={handleDeleteFile}
              onShowInfo={(file) => setInfoFile(file)}
              onConvertFile={(file) => setConversionFile(file)}
              onCompressFile={(file) => setCompressionFile(file)}
              renamingFile={renameInGallery ? renamingFile : null}
              onStartRename={(file) => startRename(file, true)}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              selectedFilePaths={selectedFilePaths}
              onToggleFileSelected={toggleFileSelected}
              onSelectOnly={(path) => setSelectedFilePaths(new Set([path]))}
              onSelectRange={(paths) => setSelectedFilePaths((prev) => new Set([...prev, ...paths]))}
              onClearSelection={() => setSelectedFilePaths(new Set())}
              onOpenMoveCopy={(fileList, anchor) => setTransferMenu({ files: fileList, anchor })}
              onBulkDelete={handleBulkDeleteFiles}
            />
          ) : selectedFolder !== null && activeFileCategory === "video" ? (
            <VideoFolderGallery
              files={selectedFolderVideos}
              folderLabel={folderDisplayName(selectedFolder)}
              resolveThumbnailUrl={resolveVideoThumbnailUrl}
              onOpenVideo={(file) => loadFileForPlayback(file.path, file.name)}
              onSetThumbnail={(file) => void handleSetThumbnail(file)}
              onDeleteFile={handleDeleteFile}
              onShowInfo={(file) => setInfoFile(file)}
              onConvertFile={(file) => setConversionFile(file)}
              onCompressFile={(file) => setCompressionFile(file)}
              onFixForSharing={(file) => setFixSharingFile(file)}
              renamingFile={renameInGallery ? renamingFile : null}
              onStartRename={(file) => startRename(file, true)}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              selectedFilePaths={selectedFilePaths}
              onToggleFileSelected={toggleFileSelected}
              onSelectOnly={(path) => setSelectedFilePaths(new Set([path]))}
              onSelectRange={(paths) => setSelectedFilePaths((prev) => new Set([...prev, ...paths]))}
              onClearSelection={() => setSelectedFilePaths(new Set())}
              onOpenMoveCopy={(fileList, anchor) => setTransferMenu({ files: fileList, anchor })}
              onBulkDelete={handleBulkDeleteFiles}
            />
          ) : selectedFolder !== null && activeFileCategory === "pdf" ? (
            <PdfFolderGallery
              files={selectedFolderPdfs}
              folderLabel={folderDisplayName(selectedFolder)}
              resolveAssetUrl={resolvePreviewAssetUrl}
              onOpenPdf={(file) => loadFileForPlayback(file.path, file.name)}
              onDeleteFile={handleDeleteFile}
              onShowInfo={(file) => setInfoFile(file)}
              renamingFile={renameInGallery ? renamingFile : null}
              onStartRename={(file) => startRename(file, true)}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              selectedFilePaths={selectedFilePaths}
              onToggleFileSelected={toggleFileSelected}
              onSelectOnly={(path) => setSelectedFilePaths(new Set([path]))}
              onSelectRange={(paths) => setSelectedFilePaths((prev) => new Set([...prev, ...paths]))}
              onClearSelection={() => setSelectedFilePaths(new Set())}
              onOpenMoveCopy={(fileList, anchor) => setTransferMenu({ files: fileList, anchor })}
              onBulkDelete={handleBulkDeleteFiles}
            />
          ) : selectedFolder !== null && activeFileCategory === "document" ? (
            <DocumentFolderGallery
              files={selectedFolderDocuments}
              folderLabel={folderDisplayName(selectedFolder)}
              onOpenDocument={(file) => loadFileForPlayback(file.path, file.name)}
              onDeleteFile={handleDeleteFile}
              onShowInfo={(file) => setInfoFile(file)}
              renamingFile={renameInGallery ? renamingFile : null}
              onStartRename={(file) => startRename(file, true)}
              onCommitRename={commitRename}
              onCancelRename={cancelRename}
              selectedFilePaths={selectedFilePaths}
              onToggleFileSelected={toggleFileSelected}
              onSelectOnly={(path) => setSelectedFilePaths(new Set([path]))}
              onSelectRange={(paths) => setSelectedFilePaths((prev) => new Set([...prev, ...paths]))}
              onClearSelection={() => setSelectedFilePaths(new Set())}
              onOpenMoveCopy={(fileList, anchor) => setTransferMenu({ files: fileList, anchor })}
              onBulkDelete={handleBulkDeleteFiles}
            />
          ) : (
            <HomeWorkspace
              homeBackgroundStyle={homeBackgroundStyle}
              isRecording={isRecording}
              recordType={recordType}
              videoDevices={videoDevices}
              isPaused={isPaused}
              homeItems={homeItems}
              hasAnyHomeItems={hasAnyHomeItems}
              homeLibraryView={homeLibraryView}
              onHomeLibraryViewChange={handleHomeLibraryViewChange}
              homeLibrarySearch={homeLibrarySearch}
              onHomeLibrarySearchChange={setHomeLibrarySearch}
              libraryFilesByPath={libraryFilesByPath}
              boardThumbById={boardThumbById}
              arrivals={arrivals}
              durations={libraryPreviewDurations}
              homeKinds={HOME_KIND}
              categoryIcon={categoryIcon}
              categoryIconColorClassName={categoryIconColorClassName}
              resolveImageThumbnailUrl={resolveImageThumbnailUrl}
              resolveVideoThumbnailUrl={resolveVideoThumbnailUrl}
              onOpenItem={openHomeItem}
              onTogglePinKey={handleTogglePinHomeKey}
              onOpenVideoEditor={handleOpenVideoEditor}
              onOpenDocs={handleOpenDocs}
              onOpenWhiteboard={handleOpenWhiteboard}
              onOpenBoard={handleOpenBoard}
              onOpenExternalFile={handleOpenExternalFile}
              onStartRecordingSetup={() => window.dispatchEvent(new Event(OPEN_RECORD_MODAL_EVENT))}
              onTryAnnotation={() => void handleToggleAnnotationFromUI()}
              onOpenPhoneCamera={() => setShowPhoneCamera(true)}
            />
          )}
          </Suspense>
          </div>
        </div>
        </div>
      </div>

      {/* Cut cameras on the live display without reopening the modal - only while it's live. */}
      <PresentationLiveBar />

      {!isWorkspaceFullscreen && (
      <BottomDocker
        dockerMode={dockerMode}
        activeFile={selectedFile ? { name: selectedFile.name, path: selectedFile.sourcePath } : null}
        activeFilePlayableSrc={selectedFile?.path ?? null}
        editStore={editStore}
        activeFileCurrentTime={0}
        onSeekActiveFile={handleSeekActiveFile}
        activeFileIsPlaying={playerIsPlaying}
        onTogglePlayActiveFile={() => videoPlayerRef.current?.togglePlay()}
        onConvertFile={(file) => setConversionFile(file)}
        onCompressFile={(file) => setCompressionFile(file)}
        onRenameFile={renameFile}
        onDeleteFile={handleDeleteFile}
        fileTransfer={fileTransferOptions}
        onSetThumbnail={() => videoPlayerRef.current?.openThumbnailPicker()}
        onExportedFile={handleVideoExported}
        draggingLibraryFile={
          draggingFiles && draggingFiles.length === 1 && ["video", "image", "audio"].includes(getFileCategory(draggingFiles[0].name) ?? "")
            ? { path: draggingFiles[0].path, name: draggingFiles[0].name }
            : null
        }
        pendingTimelineInsert={pendingTimelineInsert}
        onTimelineInsertHandled={() => setPendingTimelineInsert(null)}
        onOutputTimeChange={setPlayheadOutputTime}
        getExactOutputTime={getExactOutputTime}
        getPlayerTime={getTimelinePlayerTime}
        onPausePlayer={() => {
          if (videoPlayerRef.current?.getPlaybackState()?.paused === false) videoPlayerRef.current.togglePlay();
        }}
        onActiveClipChange={setActiveClipEffects}
        onReframePreviewChange={setReframePreview}
        noiseReductionStatus={noiseReductionStatus}
        onPreviewNoiseOriginal={(bypass) => videoPlayerRef.current?.setNoisePreviewBypass(bypass)}
        selectedOverlayId={selectedOverlayId}
        onSelectOverlay={setSelectedOverlayId}
        isPlacingText={isPlacingText}
        onToggleArmPlaceText={() => editor.toggleCanvasMode("place-text")}
        selectedImageOverlayId={selectedImageOverlayId}
        onSelectImageOverlay={setSelectedImageOverlayId}
        isPlacingImage={isPlacingImage}
        onToggleArmPlaceImage={() => editor.toggleCanvasMode("place-image")}
        selectedBlurOverlayId={selectedBlurOverlayId}
        onSelectBlurOverlay={setSelectedBlurOverlayId}
        selectedAdjustmentId={selectedAdjustmentId}
        onSelectAdjustment={selectAdjustment}
        selectedSceneId={selectedSceneId}
        onSelectScene={selectScene}
        isPlacingBlur={isPlacingBlur}
        onToggleArmPlaceBlur={() => editor.toggleCanvasMode("place-blur")}
        selectedPipOverlayId={selectedPipOverlayId}
        onSelectPipOverlay={setSelectedPipOverlayId}
        isPlacingPip={isPlacingPip}
        onToggleArmPlacePip={() => editor.toggleCanvasMode("place-pip")}
        onMarkWebcamBubble={() => editor.setCanvasMode("mark-bubble")}
        onFindAndHide={() => {
          setFindStatus({ phase: "idle" });
          editor.setCanvasMode("find-hide");
        }}
        isCroppingClip={isCroppingClip}
        onToggleCroppingClip={() => editor.toggleCanvasMode("crop-clip")}
        selectScreen={selectScreen}
        setScreen={setScreen}
        unSetScreen={unSetScreen}
		screenSize={screenSize} 
        setScreenSize={setScreenSize} 
        overlayShape={overlayShape} 
        setOverlayShape={setOverlayShape} 
        overlayPosition={overlayPosition} 
        setOverlayPosition={setOverlayPosition} 
        overlaySize={overlaySize}
        setOverlaySize={setOverlaySize}
        includeSystemAudio={includeSystemAudio}
        setIncludeSystemAudio={setIncludeSystemAudio}
        activeAudioLabel={activeAudioLabel}
        isMicMuted={isMicMuted}
        onToggleMicMute={() => void handleToggleMicMute()}
        markerCount={markerCount}
        onAddMarker={() => void handleAddMarker()}
        onRetakeRecording={() => void handleDiscardRecording(true)}
        onDiscardRecording={() => void handleDiscardRecording(false)}
        separateWebcamCapture={separateWebcamCapture}
        setSeparateWebcamCapture={setSeparateWebcamCapture}
        trackClicks={trackClicks}
        setTrackClicks={setTrackClicks}
        resolutionWidth={resolutionWidth}
        setResolutionWidth={setResolutionWidth}
        framerate={framerate}
        setFramerate={setFramerate}
        selectedScreen={selectedScreen}
        setSelectedScreen={setSelectedScreen}
        windowTitles={windowTitles}
        isMonitoring={isMonitoring}
        setIsMonitoring={setIsMonitoring}
        isRecording={isRecording || !!externalRecordingSession}
        recordingStartTime={isRecording ? recordingStartTime : externalRecordingSession?.startedAt ?? null}
        handleStartRecording={handleStartRecording}
        handleStopRecording={handleStopRecording}
        onOpenPhoneCamera={() => setShowPhoneCamera(true)}
        isPhoneCameraConnected={isPhoneCameraConnected}
        isPaused={isRecording ? isPaused : externalRecordingSession?.isPaused ?? false}
        canSwitchView={canSwitchView}
        viewMode={viewMode}
        onSwitchView={(mode: 'screen' | 'camera') => void switchView(mode)}
        pauseStartedAt={isRecording ? pauseStartedAt : externalRecordingSession?.pauseStartedAt ?? null}
        pausedAccumulatedMs={isRecording ? pausedAccumulatedMs : externalRecordingSession?.pausedAccumulatedMs ?? 0}
        handlePauseRecording={handlePauseRecording}
        handleResumeRecording={handleResumeRecording}
        ramInfo={ramInfo}
        fileName={fileName}
        setFileName={setFileName}
        fileExt={fileExt}
        setFileExt={setFileExt}
        recordType={recordType}
        setRecordType={setRecordType}
        audioDevice={audioDevice}
        videoDevices={videoDevices}
        setVideoDevices={setVideoDevices}
        setAudioDevice={setAudioDevice}
        showRecordingDocker={showRecordingDocker}
        showRecordingPanelButtons={showRecordingPanelButtons}
        showDockerStatusBar={showDockerStatusBar}
        handleFolderSettings={toggleFileList}
        handleGoHome={handleGoHome}
        isHome={selectedFile === null && selectedFolder === null && boardScreen === null && docsScreen === null && whiteboardScreen === null && videoEditorScreen === null}
        handleOpenBoard={handleOpenBoard}
        isBoard={boardScreen !== null}
        handleOpenDocs={handleOpenDocs}
        isDocs={docsScreen !== null}
        handleOpenWhiteboard={handleOpenWhiteboard}
        isWhiteboard={whiteboardScreen !== null}
        handleOpenVideoEditor={handleOpenVideoEditor}
        isVideoEditor={videoEditorScreen !== null}
        handleOpenSettings={handleOpenSettings}
        handleOpenExternalFile={handleOpenExternalFile}
        showFileList={showFileList}
        historyItems={historyItems}
        onOpenHistoryItem={openHomeItem}
        libraryFilesByPath={libraryFilesByPath}
        arrivals={arrivals}
        libraryPreviewDurations={libraryPreviewDurations}
        isAnnotating={annotationDrawMode}
        hasActiveBlur={hasActiveBlur}
        onToggleAnnotation={() => void handleToggleAnnotationFromUI()}
        onOpenAnnotationSettings={() => handleOpenSettings("annotation")}
      />
      )}

      <PhoneTransferHost />
      <GlobalCommandPalette
        enabled={!isEditingVideo && docsScreen?.mode !== "editor" && whiteboardScreen?.mode !== "editor"}
        items={historyItems}
        onOpenItem={openHomeItem}
        actions={[
          ...(isRecording || !!externalRecordingSession
            ? [
                {
                  id: "stop-recording",
                  label: "Stop recording",
                  subtitle: "Finish and save the active recording",
                  keywords: "record capture end finish",
                  category: "Record" as const,
                  icon: <IoStopCircleOutline size={15} className="text-red-500" />,
                  shortcut: kbd("record-toggle"),
                  onSelect: () => void handleStopRecording(),
                },
                {
                  id: "pause-resume-recording",
                  label: (isRecording ? isPaused : externalRecordingSession?.isPaused) ? "Resume recording" : "Pause recording",
                  subtitle: "Toggle pause on the current recording",
                  keywords: "pause resume hold recording",
                  category: "Record" as const,
                  icon: (isRecording ? isPaused : externalRecordingSession?.isPaused)
                    ? <IoPlayCircleOutline size={15} className="text-emerald-500" />
                    : <IoPauseCircleOutline size={15} className="text-amber-500" />,
                  shortcut: kbd("record-pause-toggle"),
                  onSelect: () => {
                    const pausedNow = isRecording ? isPaused : Boolean(externalRecordingSession?.isPaused);
                    if (pausedNow) void handleResumeRecording();
                    else void handlePauseRecording();
                  },
                },
              ]
            : [
                {
                  id: "start-recording",
                  label: "Start recording setup",
                  subtitle: "Record screen, window, webcam, or audio",
                  keywords: "record screencast capture screen webcam mic",
                  category: "Record" as const,
                  icon: <IoRadioButtonOn size={15} className="text-red-500" />,
                  shortcut: kbd("record-toggle"),
                  onSelect: () => window.dispatchEvent(new Event(OPEN_RECORD_MODAL_EVENT)),
                },
              ]),
          {
            id: "screenshot",
            label: "Take screenshot",
            subtitle: "Capture a region or full screen",
            keywords: "snip screenshot capture image",
            category: "Record",
            icon: <IoCameraOutline size={15} className="text-sky-400" />,
            shortcut: kbd("snip"),
            onSelect: () => {
              startSnip()
                .then((started) => {
                  if (!started) {
                    void handleTakeScreenshot({ screen_size: "fullscreen", format: "png", quality: "high", window_title: "Full Screen" });
                  }
                })
                .catch((err) => setError(`Couldn't start a screenshot: ${err}`));
            },
          },
          {
            id: "annotate",
            label: annotationDrawMode ? "Stop screen annotation" : "Annotate / draw on screen",
            subtitle: "Toggle live on-screen drawing overlay",
            keywords: "draw ink pen annotate overlay",
            category: "Tools",
            icon: <IoBrushOutline size={15} className="text-amber-400" />,
            shortcut: kbd("annotation-toggle"),
            onSelect: () => void handleToggleAnnotationFromUI("ink"),
          },
          {
            id: "privacy-shield",
            label: hasActiveBlur ? "Privacy Shield (active)" : "Privacy Shield",
            subtitle: `Drag to blur private regions on screen (${kbd("blur-window")} blurs active window)`,
            keywords: "privacy shield blur redact hide mask screen window sensitive",
            category: "Tools",
            icon: <IoShieldCheckmarkOutline size={15} className={hasActiveBlur ? "text-emerald-400" : "text-sky-400"} />,
            onSelect: () => void handleToggleAnnotationFromUI("blur"),
          },
          {
            id: "copy-text-screen",
            label: "Copy text from screen (OCR)",
            subtitle: "Drag over any image, video, or window to extract and copy its text",
            keywords: "ocr copy text extract screen image zoom terminal read scan",
            category: "Tools",
            icon: <IoScanOutline size={15} className="text-emerald-400" />,
            shortcut: kbd("copy-text"),
            onSelect: () => void handleToggleAnnotationFromUI("ocr"),
          },
          {
            id: "open-video-editor",
            label: "Open Video Editor",
            subtitle: "Create or edit a video project",
            keywords: "video edit timeline captions clips ai voice",
            category: "Create",
            icon: <IoCutOutline size={15} className="text-blue-400" />,
            onSelect: handleOpenVideoEditor,
          },
          {
            id: "open-docs",
            label: "Open Documents",
            subtitle: "Write notes, scripts, and linked docs",
            keywords: "doc document notes write markdown",
            category: "Create",
            icon: <IoDocumentTextOutline size={15} className="text-blue-400" />,
            onSelect: handleOpenDocs,
          },
          {
            id: "open-whiteboard",
            label: "Open Whiteboard",
            subtitle: "Diagram, sketch, and brainstorm on an infinite canvas",
            keywords: "whiteboard diagram flowchart mindmap canvas",
            category: "Create",
            icon: <IoGitNetworkOutline size={15} className="text-violet-400" />,
            onSelect: handleOpenWhiteboard,
          },
          {
            id: "open-board",
            label: "Open Design Studio",
            subtitle: "Thumbnails, social cards, and image layouts",
            keywords: "design thumbnail banner mockup canvas board",
            category: "Create",
            icon: <IoImagesOutline size={15} className="text-pink-400" />,
            onSelect: handleOpenBoard,
          },
          {
            id: "open-file",
            label: "Open external file…",
            subtitle: "Load a video, image, PDF, audio, or doc from disk",
            keywords: "import browse open file disk",
            category: "Create",
            icon: <IoFolderOpenOutline size={15} className="text-neutral-400" />,
            onSelect: () => void handleOpenExternalFile(),
          },
          {
            id: "phone-camera",
            label: "Phone Camera",
            subtitle: "Pair your phone as a wireless camera or remote",
            keywords: "mobile phone camera webcam qr pair",
            category: "Tools",
            icon: <IoPhonePortraitOutline size={15} className="text-emerald-400" />,
            onSelect: () => setShowPhoneCamera(true),
          },
          {
            id: "go-home",
            label: "Go Home",
            subtitle: "Return to the Home screen",
            keywords: "home dashboard start",
            category: "Navigate",
            icon: <IoHomeOutline size={15} className="text-neutral-400" />,
            onSelect: () => handleGoHome(true),
          },
          {
            id: "settings",
            label: "Open Settings",
            subtitle: "Recording defaults, shortcuts, storage, and appearance",
            keywords: "preferences config shortcuts audio video storage",
            category: "Tools",
            icon: <IoSettingsOutline size={15} className="text-neutral-400" />,
            onSelect: () => handleOpenSettings("appearance"),
          },
        ] satisfies GlobalCommandAction[]}
      />
      <PhonesHubHost dropHover={phoneHover} />
      <PhoneShelf dragging={shelfDragging} point={shelfAt} onDismiss={clearAllFileDragState} />
      <UsbImportHost />
      {showSettings && (
        <Suspense fallback={null}>
        <SettingsModal
          initialSection={settingsInitialSection}
          onClose={handleCloseSettings}
          onSave={handleSettingsSaved}
          onStorageChanged={handleStorageChanged}
        />
        </Suspense>
      )}
      {showPhoneCamera && (
        <Suspense fallback={null}>
          <PhoneCameraModal
            onClose={() => setShowPhoneCamera(false)}
            onConnected={() => {
              // Arm the phone the moment it's actually usable AND persist to settings so
              // Ctrl+Shift+R, tray starts, and device refreshes keep the phone selected.
              setVideoDevices((prev) => {
                const next = prev.includes(PHONE_CAMERA_DEVICE) ? prev : [...prev, PHONE_CAMERA_DEVICE];
                updateSettings({ defaultVideoDevices: next });
                return next;
              });
            }}
          />
        </Suspense>
      )}

      <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 items-end">
        {conformStatus && (
          <div className="px-3 py-2 rounded-lg bg-neutral-900/95 border border-sky-400/35 text-sky-100 shadow-xl backdrop-blur-md flex items-center gap-2.5 text-xs max-w-[320px]">
            <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">
                Preparing preview: {conformStatus.fileName}
              </div>
              <div className="mt-1 h-1 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-sky-400 transition-[width] duration-200"
                  style={{ width: `${Math.max(8, conformStatus.progress)}%` }}
                />
              </div>
            </div>
            <span className="text-[10px] font-mono text-sky-300 tabular-nums shrink-0">
              {conformStatus.progress}%
            </span>
          </div>
        )}
        {dragPoint && draggingFiles?.length === 1 && (
          <div
            className="fixed z-[90] pointer-events-none px-2.5 py-1.5 rounded-lg shadow-lg text-[12px] whitespace-nowrap bg-neutral-900/95 text-white ring-1 ring-white/10"
            style={{ left: dragPoint.x + 14, top: dragPoint.y + 14 }}
          >
            <span className="font-medium">{draggingFiles[0].name}</span>
            <span className="text-white/55">
              {" · "}
              {dragPoint.over === "bin"
                ? "drop to stage in Project Bin"
                : dragPoint.over === "sequence"
                ? getFileCategory(draggingFiles[0].name) === "audio"
                  ? "drop to add as a sound track"
                  : "drop to insert in sequence"
                : dragPoint.over === "timeline"
                ? getFileCategory(draggingFiles[0].name) === "audio"
                  ? "drop to add as a sound track"
                  : "drop to insert here"
                : dragPoint.over === "video"
                  ? getFileCategory(draggingFiles[0].name) === "audio"
                    ? "drop to add as a sound track"
                    : "drop to show it here on the video"
                  : dragPoint.over === "zone"
                    ? "drop to use it here"
                    : "drop on the timeline or the picture"}
            </span>
          </div>
        )}
        <PhoneIncomingTray onOpen={(path, name) => void loadFileForPlayback(path, name)} />
        <UsbPhoneTray />
        <ExportQueueChip
          onOpen={(job) => job.resultPath && void loadFileForPlayback(job.resultPath, job.resultPath.split(/[\\/]/).pop() ?? job.title)}
          onShare={setShareJob}
        />
        <VideoToDocJobChip />
        {shareJob?.resultPath && (
          <Suspense fallback={null}>
            <SharePanel
              filePath={shareJob.resultPath}
              meta={shareJob.share}
              durationSec={shareJob.durationSec}
              onClose={() => setShareJob(null)}
              onFixForSharing={(file) => setFixSharingFile(file)}
            />
          </Suspense>
        )}
        {message && <Toast key={`msg-${message}`} message={message} variant="info" onDismiss={() => setMessage("")} />}
        {error && <Toast key={`err-${error}`} message={error} variant="error" onDismiss={() => setError("")} />}
        {pendingUpdate && (
          <UpdateBanner update={pendingUpdate} isRecording={isRecording || !!externalRecordingSession} onDismiss={() => setPendingUpdate(null)} />
        )}
        <RecordingRecoveryBanner
          isRecording={isRecording || !!externalRecordingSession}
          onRecovered={(savedPath) => {
            const name = savedPath.split(/[\\/]/).pop() ?? "Recovered recording";
            setMessage(`Recovered recording saved to ${name}`);
            void handleDirectoryFiles();
            void loadFileForPlayback(savedPath, name);
          }}
          onError={(msg) => setError(msg)}
        />
        <FfmpegSetupBanner onReady={(v) => setMessage(`ffmpeg ${v ?? ""} found — recording and export are ready.`)} />
        <TelemetryNotice /> 
      </div>
    </div>
    </ToolPanelOpenContext.Provider>
    </ToolPanelHostContext.Provider>
    </EditorProvider>
    </ItemLinksProvider>
  );
};

export default Dashboard;