// components/docker/VideoTimelineDocker.tsx
import React, { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { analyzeReframe, anchorKnots } from "../../utils/reframeAnalysis";
import { fillWindow } from "../../utils/reframeTrack";
import type { ReframePreview } from "../video/ReframePreviewLayer";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { IoGitBranchOutline, IoLayersOutline } from "react-icons/io5";
import { beatIndexAt, beatRestTime, beatStarts as stageBeatStarts, createMatchCutLink, replaceElementWithImage, sceneDuration, setBeatHold, setElementProps } from "../../utils/stage/stageEditing";
import { snapSceneBeatsToMusic, toggleAudioReactivePulse } from "../../utils/stage/stageBeatSync";
import type { StageElement, StageScene } from "../../utils/stage/stageTypes";
import {
  DeclusteredSceneTracks,
  resolveActiveSequenceTarget,
  TimelineElementsOutliner,
  TimelinePaceHeatmapBar,
} from "./TimelineSceneElementsPanel";
import { analyzeTimelinePace, tightenSceneSlowBeats } from "../../utils/timelinePaceAudit";
import TimelineContextMenu, { type TimelineContextTarget } from "./TimelineContextMenu";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { BsCursor } from "react-icons/bs";
import { MdBlurOn, MdClosedCaptionOff, MdFlip, MdGraphicEq, MdOutlineNoiseControlOff, MdPictureInPictureAlt, MdViewQuilt, MdFlashOn, MdTune, MdVideoLibrary, MdOutlineSettingsVoice } from "react-icons/md";
import {
  IoCutOutline,
  IoTrashOutline,
  IoCropOutline,
  IoSparklesOutline,
  IoText,
  IoMusicalNotesOutline,
  IoScanOutline,
  IoRemove,
  IoAdd,
  IoEyeOutline,
  IoEyeOffOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
  IoSwapHorizontalOutline,
  IoSwapHorizontal,
  IoChevronDown,
  IoSaveOutline,
  IoAddCircleOutline,
  IoImageOutline,
  IoShapesOutline,
  IoLocateOutline,
  IoSpeedometerOutline,
  IoSyncOutline,
  IoDownloadOutline,
  IoDocumentTextOutline,
  IoPhonePortraitOutline,
  IoColorWandOutline,
  IoMicOutline,
  IoTimeOutline,
  IoConstructOutline,
  IoMagnetOutline,
  IoLinkOutline,
} from "react-icons/io5";
import { DockerFile } from "./FileToolsDocker";
import { ExportQuality, MIN_AUDIO_START_ROOM_SEC, UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { AudioOverlay, Clip, ClipTransitionIn, IMAGE_CLIP_EXTENSIONS, TransitionEdge, edgeTransitionWindows, hasAudioCleanup, isImageClipPath, isVideoProjectPath } from "../../utils/videoEditTypes";
import { FILE_CATEGORY_EXTENSIONS, MEDIA_VIDEO_EXTENSIONS } from "../../utils/fileCategory";
import { buildViewSwitchOverlays, mergeClipsInPlace, overlaysActiveAt, packAudioRows, reorderClip as reorderClipOrder, reorderTarget, resizeAudioOverlayTime as resizeAudioOverlayTimeHandler } from "../../handlers/videoEditHandlers";
import type { ViewSwitchEvent } from "../../handlers/videoEditHandlers";
import { PopoverAnchor } from "../../hooks/useClampedPopoverPosition";
const ElementsGallery = lazy(() => import("../video/ElementsGallery"));
const SplitScreenPanel = lazy(() => import("../video/SplitScreenPanel"));
import type { ExistingSplit } from "../video/SplitScreenPanel";
import CanvasPanel from "../video/CanvasPanel";
import { aspectLabel, canvasFromPreset, canvasPreset } from "../../utils/canvasFormats";
import { takeEditorIntent } from "../../utils/editorIntent";
import { splitGroupMembers } from "../../utils/splitGroups";
const HighlightIntroPanel = lazy(() => import("../video/HighlightIntroPanel"));
const ShortsStudio = lazy(() => import("../shorts/ShortsStudio"));
import { OverlayAsset, assetEntry } from "../../utils/videoAssets";
import { isStickerKind, loadStickerResources } from "../../utils/stickerAssets";
import { placeStickerSet, stickerBox } from "../../utils/stickerSets";
import AudioOverlayPopover from "./AudioOverlayPopover";
const MusicLibraryPanel = lazy(() => import("./MusicLibraryPanel"));
import type { MusicLibraryInitialTab } from "./MusicLibraryPanel";
import { libraryInfoOf, restoreMusicTrack, VideoContext } from "../../utils/musicLibrary";
import { computeSpeechTimeline, DEFAULT_DUCK_LEVEL, duckGainAt, isDucked, isSpeechOverlay, TimeRange } from "../../utils/musicDucking";
import ClipEffectsPopover, { DEFAULT_COLOR_INTENSITY, DEFAULT_KEN_BURNS_INTENSITY, DEFAULT_TRANSITION_DURATION, DEFAULT_EDGE_TRANSITION_DURATION, rememberTransitionTab } from "./ClipEffectsPopover";
import ClipContextMenu, { ClipMoveTarget } from "./ClipContextMenu";
import AudioChipContextMenu, { AudioSaveFormat } from "./AudioChipContextMenu";
import AutomationLine from "./AutomationLine";
import { claimPlayback, readPreviewHead, registerPlayback } from "../../utils/previewHead";
import { registerTimelineTransport } from "../../utils/timelineTransport";
import { describeProgress, etaTracker, listenJobProgress, useJobProgress } from "../../utils/jobProgress";
import { startBleedRemoval } from "../../utils/bleed/bleedJob";
import type { BleedStrength } from "../../utils/bleed/bleedJob";
import { cleanedTrackPath, cleanupKey, isCleaned } from "../../utils/audioTrackCleanup";
import type { FileTransferOptions } from "./MoveCopyMenu";
import TimelineAudioMeter from "./TimelineAudioMeter";
import TimelineRuler from "./TimelineRuler";
import TimelineTrackRail from "./TimelineTrackRail";
const ClipViewerModal = lazy(() => import("./ClipViewerModal"));
import { beatOutputTimes } from "../../utils/beatSync";
import { clipOutputDuration, outputOffsetToSource, sourceToOutputOffset } from "../../utils/clipTiming";
const TranscriptEditorPanel = lazy(() => import("./TranscriptEditorPanel"));
import { transitionDuration } from "../video/TransitionPreviewLayer";
import SpeedPopover from "./SpeedPopover";
import NoiseReductionPopover from "./NoiseReductionPopover";
import ExtractAudioPopover, { DetachMode, SeparationEngineStatus } from "./ExtractAudioPopover";
import ExportOptionsPopover, { EXPORT_FORMATS, ExportFormat, ExportFraming } from "./ExportOptionsPopover";
import SilenceDetectionPopover, { SilenceDetectionState } from "./SilenceDetectionPopover";
import SmartCutPopover, { SmartCutMode, SmartCutState } from "./SmartCutPopover";
import AutoZoomPopover, { AutoZoomState } from "./AutoZoomPopover";
import ViewSwitchPopover, { ViewSwitchDetectState } from "./ViewSwitchPopover";
import ToolModePopover, { TimelineToolMode } from "./ToolModePopover";
import { useToolPanelHost } from "./ToolPanelHost";
import { legacyToolToCommand, useOptionalEditor, type EditorPanelId } from "../../editor";
import { endStudioDrag, peekActiveStudioDrag, readStudioDrag, STUDIO_DRAG_MIME } from "../../editor/studio/studioDrag";
const CaptionsPanel = lazy(() => import("./CaptionsPanel"));
import ChaptersPanel from "./ChaptersPanel";
const ScreenStylePanel = lazy(() => import("./ScreenStylePanel"));
import { MdOutlineWallpaper } from "react-icons/md";
import { useClipRecordings } from "../../hooks/useClipRecordings";
import { hasPointerPath, pointerStyleOf } from "../../utils/pointerTrack";
import { buildKeyChips, keystrokeStyleOf } from "../../utils/keystrokes";
import { enqueue as enqueueExport } from "../../utils/exportQueue";
import { copyItems, emptyClipboardItems } from "../../utils/timelineClipboard";
import { chapterAtOutputTime, outputChapters } from "../../utils/videoChapters";
import { IoBookmarkOutline, IoColorFilterOutline, IoPersonCircleOutline } from "react-icons/io5";
import { buildCaptionLines } from "../../utils/captions";
import { ActiveClipEffects, TRANSITION_PRESETS, clipEffectBadges } from "../../utils/videoColorFilters";
import { GRADE_LOOKS } from "../../utils/gradeLooks";
import { CLIP_FX } from "../../utils/clipFx";

import ToolSearch, { type ExtraToolEntry } from "./ToolSearch";
import ToolbarMenuDropdown from "./ToolbarMenuDropdown";
import SnapshotsPopover from "./SnapshotsPopover";
const MixerPanel = lazy(() => import("./MixerPanel"));
import type { MixerChannel } from "./MixerPanel";
import { audioChannelKey, audioChannelName, fileStem, fxForExport, isNeutralFx } from "../../utils/audioFx";

import { isTimelineMuted, resumeMixer, setElementGain, syncElementFx, unrouteElement, useTimelineMuted } from "../../utils/mixerGraph";
import { usePlayheadSourceTime } from "../../utils/playheadStore";
import { Audition, type AuditionPiece, type AuditionState } from "../../utils/audition";
import { getResumeTime } from "../../utils/playbackResume";
import { dbToGain, gainDbAt, hasAutomation } from "../../utils/audioAutomation";
import { fadeLevel, joinFades, NO_FADES } from "../../utils/audioJoins";
import { CUT_SOUNDS_CHANNEL, CUT_SOUNDS_LABEL, DEFAULT_CUT_SOUNDS, cutSoundCues, cutSoundLabel, type CutCue, type CutSounds } from "../../utils/cutSounds";
import { stageSoundCues } from "../../utils/stage/stageSounds";
import { CutSoundPlayer } from "../../utils/cutSoundPlayer";
import DuckShade from "./DuckShade";
import SoundProPopover from "./SoundProPopover";
const StudioPolishPopover = lazy(() => import("./StudioPolishPopover"));
import { useTimelineOverlayDrags } from "./useTimelineOverlayDrags";
import { useTimelinePlaybackSync } from "./useTimelinePlaybackSync";
const VideoToDocModal = lazy(() => import("../video/VideoToDocModal"));
import { VIDEO_CHANNEL, getMixerSession, pipChannelKey, silencedBySolo, useMixerSession } from "../../utils/mixerState";
import { isTrackHidden, pipTrack, videoTrackLabel } from "../../utils/videoTracks";
import { getPlayableUrl, isPictureless } from "../../utils/playableVideo";
import { hasVideoEdits } from "../../utils/videoLibraryMeta";

import {
  AUDIO_DRIFT_TOLERANCE_SEC,
  AUDIO_JUMP_SEC,
  AUDIO_ROW_HEIGHT,
  AUDIO_SEEK_SETTLE_MS,
  AUTOMATION_HEADER_PX,
  AUTOMATION_ROW_HEIGHT,
  BADGE_TONES,
  CLIP_GAP,
  DEFAULT_PX_PER_SEC,
  forgetTimelineBootstrap,
  formatClipLength,
  formatTimestamp,
  FRAME_CACHE_STEP_SEC,
  HANDLE_GRAB_PX,
  isFullFrameLayer,
  leftAtByFile,
  MAX_CACHED_FRAMES,
  MAX_DETAIL_FRAMES,
  MAX_PX_PER_SEC,
  MIN_CLIP_LENGTH,
  MIN_OVERLAY_DURATION,
  MIN_PX_PER_SEC,
  MIN_TICK_SPACING_PX,
  NICE_TICK_INTERVALS,
  PLAYER_MIN_PX,
  readTrackHeight,
  saveTrackHeight,
  SEEK_TOLERANCE_SEC,
  snapToTargets,
  THUMB_CAPTURE_HEIGHT,
  THUMB_TILE_HEIGHT,
  TIMELINE_LANE_CSS,
  TRACK_AUTO_MAX_PX,
  TRACK_MIN_PX,
} from "./timelineHelpers";
export { forgetTimelineBootstrap };
import {
  ActionButton,
  ADD_BUTTON_ROOM_PX,
  AudioChipWaveform,
  AudioFadeKnob,
  AudioFadeShade,
  ClipWaveform,
  ForeignVideoClipTiles,
  FREEZE_FRAME_SECONDS,
  IMAGE_CLIP_TOOL_HINT,
  ImageClipTiles,
  nearestFrame,
  PreviewHeadLine,
  ScrollableToolbarStrip,
  SpokeWheel,
  TrackAudioPopover,
  type DetailWant,
  type ThumbFrame,
} from "./TimelineTrackWidgets";
type StoreClipPatch = Parameters<UseVideoEditStoreResult["updateClipEffects"]>[1];

interface VideoTimelineDockerProps {
  file: DockerFile;
  playableSrc: string;
  // Lifted to Dashboard.tsx (single call site - useVideoEditStore is a stateful hook, unsafe to
  // call from more than one component) so the preview-layer text-overlay editor near VideoPlayer
  // and this docker's timeline lane can share the exact same edit state/undo-redo stack.
  editStore: UseVideoEditStoreResult;
  currentTime: number;
  // sourcePath names which file's timeline `time` belongs to - required now that a clip dragged
  // in from elsewhere means "seek to this time" is ambiguous without saying which file. Dashboard
  // swaps the player's actual source when it differs from what's currently loaded; see its
  // handleSeekActiveFile for the details.
  // `resume`: keep playing after the seek (playback crossing into the next clip).
  onSeek: (sourcePath: string, time: number, resume?: boolean) => void;
  // Real play/pause state of the main player, and a way to toggle it - the transport button in
  // the track control rail below, same round-trip idea as currentTime/onSeek.
  isPlaying: boolean;
  onTogglePlay: () => void;
  onConvert: (file: DockerFile) => void;
  onCompress?: (file: DockerFile) => void;
  onRename: (file: DockerFile, newName: string) => Promise<void>;
  onDelete: (file: DockerFile) => Promise<void>;
  // "Move or copy to..." in the "..." menu (MoveCopyMenu.tsx) - absent hides it.
  fileTransfer?: FileTransferOptions;
  // "Set thumbnail..." in the "..." menu - opens the player's thumbnail picker.
  onSetThumbnail?: () => void;
  // Fired once a Save export finishes - the new (edited) render, added to the library as a
  // separate file. `file` itself is never touched by editing or exporting.
  onExported: (newPath: string, newFileName: string) => void;

  // Drag-in support - inserting a whole other file as a new clip anywhere on the timeline.
  //
  // A file being dragged from the Briefcast sidebar right now (in-page pointer drag, tracked in
  // Dashboard.tsx) - null otherwise. Used only to know a drop here should insert a clip; the
  // actual drop is still a plain HTML5 dragover/drop pair (see the track's onDragOver/onDrop
  // below), since - unlike reordering clips already on this timeline - this drag both starts and
  // ends outside this component, and HTML5 DnD's own target-under-cursor dispatch is the simplest
  // way to know when it lands here. This in-page case is reliable via plain dragover/drop because
  // it never leaves the webview.
  draggingLibraryFile: { path: string; name: string } | null;
  // Files Dashboard has confirmed were dropped on *this* track from an external source (Explorer),
  // with the client-X position they landed at - resolved once (fetch each duration, insert each
  // clip), then cleared via onTimelineInsertHandled. Unlike the in-page case above, an external
  // drag's hover position can't be tracked via this component's own dragover handler - Dashboard
  // resolves it by polling the OS cursor position instead (see its onFileDropEvent handler for
  // why: WebView2's DOM dragover isn't reliably delivered for a drag whose *origin* is a
  // different native window, only Tauri's own file-drop event is, and that carries no position).
  pendingTimelineInsert: { paths: string[]; clientX: number } | null;
  onTimelineInsertHandled: () => void;

  // Reports the current position on the assembled/output timeline (same space text overlay
  // start/endTime use) upward, so the preview-layer overlay (mounted next to VideoPlayer, a
  // sibling subtree Dashboard owns) can time-gate which overlays are visible without duplicating
  // this component's own tricky SEEK_TOLERANCE_SEC-guarded active-clip tracking.
  onOutputTimeChange?: (outputTime: number) => void;
  // The exact output time right now, read off the player itself (Dashboard's getExactOutputTime) -
  // for keeping audio overlays in sync, where the ~4Hz currentTime is too stale to measure against.
  getExactOutputTime?: () => number | null;
  // The player's source time right now, frame-accurate - null while it can't be trusted (mid-switch).
  getPlayerTime?: () => number | null;
  // Pauses the player if it is playing - a no-op otherwise, so the end-of-sequence stop can never
  // start playback instead (a toggle did, whenever the <video> was momentarily paused mid-switch).
  onPausePlayer?: () => void;
  // Reports the ACTIVE clip's own color/Ken Burns effect fields upward, so VideoPlayer (mounted
  // as a sibling subtree by Dashboard) can drive live CSS filter/transform on the <video> element
  // without needing to know about clips at all - same "report state this component already tracks
  // upward for a sibling to consume" reasoning as onOutputTimeChange just above.
  onActiveClipChange?: (effects: ActiveClipEffects | null) => void;
  // While Export is set to Fill another shape: the window it keeps, for the player to show.
  onReframePreviewChange?: (preview: ReframePreview | null) => void;
  // The reverse direction for noise reduction specifically: VideoPlayer (a sibling) is the one
  // that actually knows whether the live Web Audio denoiser is idle/calibrating/active (see its
  // own onNoiseReductionStatusChange prop), and NoiseReductionPopover (rendered by THIS component)
  // is what needs to show that as a spinner - Dashboard just relays the value it already round-
  // trips through activeClipEffects's own reverse-direction sibling, onActiveClipChange, above.
  noiseReductionStatus?: "idle" | "calibrating" | "active";
  // NoiseReductionPopover's "Hold to compare" - forwarded to VideoPlayer's setNoisePreviewBypass
  // (via videoPlayerRef, held by Dashboard - this component has no ref to VideoPlayer itself).
  onPreviewNoiseOriginal?: (bypass: boolean) => void;

  // Text-overlay selection, lifted to Dashboard.tsx since it's shared with the preview-layer
  // editor mounted next to VideoPlayer - keeps a chip's selected styling here in sync with
  // whichever overlay (if any) is actually open for editing there.
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  // Whether the "Text" tool is armed - the next click on the video preview places a new overlay
  // (handled by VideoOverlayLayer) and disarms this. Lifted for the same reason as above.
  isPlacingText?: boolean;
  onToggleArmPlaceText?: () => void;

  // Image-overlay selection/placement, same threading/reasoning as the text-overlay props above.
  selectedImageOverlayId?: string | null;
  onSelectImageOverlay?: (id: string | null) => void;
  isPlacingImage?: boolean;
  onToggleArmPlaceImage?: () => void;

  // Blur-region selection/placement, same threading/reasoning as the text/image-overlay props above.
  selectedBlurOverlayId?: string | null;
  onSelectBlurOverlay?: (id: string | null) => void;
  // Adjustment layers (AdjustmentLayersLayer.tsx draws them and their settings).
  selectedAdjustmentId?: string | null;
  onSelectAdjustment?: (id: string | null) => void;
  // Stage scenes (motion graphics) - selected one edited in StageLayer's panel.
  selectedSceneId?: string | null;
  onSelectScene?: (id: string | null) => void;
  isPlacingBlur?: boolean;
  onToggleArmPlaceBlur?: () => void;

  // PiP-overlay selection/placement, same threading/reasoning as the text/image/blur-overlay props
  // above - see PipOverlayLayer.tsx for where placement/rendering actually happens (a sibling of
  // VideoOverlayLayer, not part of it).
  selectedPipOverlayId?: string | null;
  onSelectPipOverlay?: (id: string | null) => void;
  isPlacingPip?: boolean;
  onToggleArmPlacePip?: () => void;
  // "Fix webcam background" - marks a webcam bubble baked into the recording (WebcamBubbleMarker).
  onMarkWebcamBubble?: () => void;
  // Find & hide - outline something once, hide it everywhere (FindHideTool).
  onFindAndHide?: () => void;

  // Whether the on-canvas crop tool (ClipCropOverlay, mounted as a sibling next to VideoPlayer by
  // Dashboard) is armed - unlike text/image/blur, there's nothing to "place", it just shows/hides
  // a drag window over whichever clip is currently on screen, so there's no onPlacementConsumed
  // counterpart here; toggling this button again (or the same toggle inside ClipEffectsPopover) is
  // what turns it back off.
  isCroppingClip?: boolean;
  onToggleCroppingClip?: () => void;
}

// The video-specific "file tools" docker: a scrubbable timeline (ruler + playhead + reorderable
// clip blocks) instead of the generic info/actions panel FileToolsDocker uses for other
// categories. The playhead is real (synced both ways with the actual player via currentTime/
// onSeek); the thumbnail filmstrip is captured from real frames and sliced per clip. Every toolbar
// button above it is wired to real state (see ActionButton) - split/delete/crop/mirror/effects/
// text/image/blur/audio all mutate the edit store directly.
// Track-level actions (rename/convert/reveal/delete) live in TimelineTrackRail.tsx.

const VideoTimelineDocker: React.FC<VideoTimelineDockerProps> = ({
  file,
  playableSrc,
  editStore,
  onSeek,
  isPlaying,
  onTogglePlay,
  onConvert,
  onCompress,
  onRename,
  onDelete,
  fileTransfer,
  onSetThumbnail,
  onExported,
  draggingLibraryFile,
  pendingTimelineInsert,
  onTimelineInsertHandled,
  onOutputTimeChange,
  getExactOutputTime,
  getPlayerTime,
  onPausePlayer,
  onActiveClipChange,
  onReframePreviewChange,
  noiseReductionStatus = "idle",
  onPreviewNoiseOriginal,
  selectedOverlayId = null,
  onSelectOverlay,
  isPlacingText = false,
  onToggleArmPlaceText,
  selectedImageOverlayId = null,
  onSelectImageOverlay,
  isPlacingImage = false,
  onToggleArmPlaceImage,
  selectedBlurOverlayId = null,
  onSelectBlurOverlay,
  selectedAdjustmentId = null,
  onSelectAdjustment,
  selectedSceneId,
  onSelectScene,
  isPlacingBlur = false,
  onToggleArmPlaceBlur,
  selectedPipOverlayId = null,
  onSelectPipOverlay,
  isPlacingPip = false,
  onToggleArmPlacePip,
  onMarkWebcamBubble,
  onFindAndHide,
  isCroppingClip = false,
  onToggleCroppingClip,
}) => {
  // Subscribes directly to playheadStore so 4Hz playback ticks update only the timeline, never Dashboard.
  const currentTime = usePlayheadSourceTime();
  // The sidebar's Tools tab while it's open (see ToolPanelHost.tsx) - the clip/audio settings
  // popovers dock into it instead of floating, which changes how they open and close below.
  const toolPanelHost = useToolPanelHost();
  const editorCtx = useOptionalEditor();
  const [studioDropClipId, setStudioDropClipId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement>(null);
  // One hidden <audio> per audio overlay, kept in sync with the main player below - no existing
  // pattern for this in the codebase (see the plan's own Context: every other `new Audio(...)`
  // usage is a one-shot UI sound effect, not a seekable/synced source).
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  // Removing a playing <audio> from the DOM does NOT stop it (per the media spec it plays on until
  // garbage collected, which can be seconds later) - so an overlay that's deleted, or the whole
  // timeline closing, pauses its element explicitly.
  const audioOverlayIdsKey = editStore.audioOverlays.map((o) => o.id).join("|");
  // Noise clean-up on audio tracks (audioTrackCleanup.ts): each cleaned track's rendered file once
  // it's ready, by clean-up key - until then (and while "hold to hear original" is held) the track
  // plays its own file.
  const [cleanedFiles, setCleanedFiles] = useState<Record<string, { path?: string; error?: string }>>({});
  const [hearOriginalId, setHearOriginalId] = useState<string | null>(null);
  const cleanupKeys = editStore.audioOverlays.filter(isCleaned).map(cleanupKey);
  const cleanupKeysJoined = Array.from(new Set(cleanupKeys)).join("\n");
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      for (const o of editStore.audioOverlays.filter(isCleaned)) {
        const key = cleanupKey(o);
        if (cleanedFiles[key]?.path) continue;
        cleanedTrackPath(o)
          .then((path) => !cancelled && setCleanedFiles((m) => ({ ...m, [key]: { path } })))
          .catch((err) => !cancelled && setCleanedFiles((m) => ({ ...m, [key]: { error: err instanceof Error ? err.message : String(err) } })));
      }
    }, 350); // a strength drag settles before anything renders
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanupKeysJoined]);
  // What a track plays: its cleaned file when there is one and it's ready - or, while "hold to hear
  // the original" is held, the take as it was recorded (before any bleed removal too).
  const playedSrc = (o: AudioOverlay): string =>
    hearOriginalId === o.id ? o.bleed?.originalSrc ?? o.src : isCleaned(o) ? cleanedFiles[cleanupKey(o)]?.path ?? o.src : o.src;

  // Playback bleed removal (utils/bleed) per track: the run in progress, or how it ended when there
  // was nothing to remove. Progress reaches the panel at most ten times a second.
  type BleedJobState = { stage: string; progress: number; secondsLeft?: number | null; noneFound?: boolean; error?: string };
  const [bleedJobs, setBleedJobs] = useState<Record<string, BleedJobState>>({});
  const bleedCancels = useRef(new Map<string, () => void>());
  useEffect(() => {
    const cancels = bleedCancels.current;
    return () => cancels.forEach((cancel) => cancel());
  }, []);
  const setBleedJob = (id: string, job: BleedJobState | null) =>
    setBleedJobs((m) => {
      const next = { ...m };
      if (job) next[id] = job;
      else delete next[id];
      return next;
    });
  const findBleed = (o: AudioOverlay, strength: BleedStrength) => {
    bleedCancels.current.get(o.id)?.();
    setBleedJob(o.id, { stage: "render", progress: 0 });
    let shownAt = 0;
    const job = startBleedRemoval(
      { clips: editStore.clips, videoAudioMuted: editStore.videoAudioMuted, videoAudioVolume: editStore.videoAudioVolume, audioOverlays: editStore.audioOverlays, pipOverlays: editStore.pipOverlays },
      o,
      strength,
      (stage, progress, secondsLeft) => {
        const now = performance.now();
        if (now - shownAt < 100 && progress < 1) return;
        shownAt = now;
        setBleedJob(o.id, { stage, progress, secondsLeft });
      }
    );
    bleedCancels.current.set(o.id, job.cancel);
    job.promise
      .then((result) => {
        const { path } = result;
        if (path) {
          editStore.updateAudioOverlayContent(o.id, {
            src: path,
            bleed: {
              originalSrc: o.bleed?.originalSrc ?? o.src,
              strength,
              delaysMs: result.segments.map((s) => s.delay * 1000),
              regions: result.regions,
              removedDb: result.removedDb,
              bleedDb: result.bleedDb,
            },
          });
          setBleedJob(o.id, null);
        } else {
          setBleedJob(o.id, { stage: "done", progress: 1, noneFound: true });
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        setBleedJob(o.id, message === "Cancelled" ? null : { stage: "done", progress: 1, error: message });
      })
      .finally(() => bleedCancels.current.delete(o.id));
  };
  const cleanupStatus = (o: AudioOverlay): "idle" | "calibrating" | "active" =>
    !isCleaned(o) ? "idle" : cleanedFiles[cleanupKey(o)]?.path ? "active" : "calibrating";
  useEffect(() => {
    const live = new Set(audioOverlayIdsKey ? audioOverlayIdsKey.split("|") : []);
    audioElementsRef.current.forEach((el, id) => {
      if (live.has(id)) return;
      el.pause();
      unrouteElement(el);
      audioElementsRef.current.delete(id);
    });
  }, [audioOverlayIdsKey]);
  useEffect(() => {
    const elements = audioElementsRef.current;
    return () =>
      elements.forEach((el) => {
        el.pause();
        unrouteElement(el);
      });
  }, []);
  const trackAreaRef = useRef<HTMLDivElement>(null);
  const [viewportHeight, setViewportHeight] = useState(() => (typeof window !== "undefined" ? window.innerHeight : 900));
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [trackHeight, setTrackHeight] = useState<number | null>(readTrackHeight);
  const trackDragRef = useRef<{ startY: number; startH: number; h: number; raf: number } | null>(null);
  // The most the track area may take: whatever leaves the picture PLAYER_MIN_PX, given everything
  // else in the docker (toolbar, status bar) as it stands.
  const maxTrackHeight = () => {
    const area = trackAreaRef.current;
    const docker = rootRef.current?.closest(".fixed") as HTMLElement | null;
    const rest = docker && area ? docker.offsetHeight - area.offsetHeight : 160;
    return Math.max(TRACK_MIN_PX, window.innerHeight - PLAYER_MIN_PX - rest);
  };
  const trackContentRef = useRef<HTMLDivElement>(null);
  // The stretch of the track (in px) worth drawing: what's in view and a screen either side. Only
  // the ruler's ticks, filmstrip tiles and waveforms inside it are made - a timeline a day long is
  // millions of pixels wide, far past what a page or a canvas can hold. Moved only once the view
  // nears its edge, so scrolling doesn't re-render the timeline on every frame.
  const [drawWindow, setDrawWindow] = useState<{ from: number; to: number }>({ from: 0, to: 4000 });
  const [viewWidth, setViewWidth] = useState(1200);
  useEffect(() => {
    const area = trackAreaRef.current;
    if (!area) return;
    const update = () => {
      const left = area.scrollLeft;
      const width = Math.max(1, area.clientWidth);
      setViewWidth(width);
      setDrawWindow((w) => (left >= w.from + width * 0.25 && left + width <= w.to - width * 0.25 && w.to - w.from <= width * 4 ? w : { from: Math.max(0, left - width), to: left + width * 2 }));
    };
    update();
    area.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(area);
    return () => {
      area.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);
  // Whether lanes are sitting below the timeline's capped height right now. The themed scrollbar
  // is subtle enough that rows down there (e.g. a second Voice/Music pair) went unnoticed while
  // still playing, so a visible "more below" hint is shown whenever this is true.
  const [lanesHiddenBelow, setLanesHiddenBelow] = useState(false);
  useEffect(() => {
    const area = trackAreaRef.current;
    const content = trackContentRef.current;
    if (!area || !content) return;
    const update = () => setLanesHiddenBelow(area.scrollHeight - area.scrollTop - area.clientHeight > 4);
    update();
    area.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(area);
    observer.observe(content);
    return () => {
      area.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  const [duration, setDuration] = useState<number>(0);
  // A video project (made from images, see isVideoProjectPath) rather than a recording.
  const isProject = isVideoProjectPath(file.path);
  // Native pixel size of the primary file, read off the same hidden capture <video> already used
  // for thumbnails once its metadata loads - Save needs this to know what resolution to render
  // text/image overlay PNGs at for burn-in (see videoOverlayRender.ts / exportEdited), since
  // TextOverlay/ImageOverlay only store position/size as frame-relative fractions.
  // The open file's own picture size, and the timeline's frame: that, or the canvas chosen for the
  // edit (canvasFormats.ts) - what every clip is fitted into, every layer laid out on and the
  // export made at.
  const [nativePixelSize, setVideoPixelSize] = useState<{ width: number; height: number } | null>(null);
  const canvasWidth = editStore.canvas?.width;
  const canvasHeight = editStore.canvas?.height;
  const videoPixelSize = useMemo(
    () => (canvasWidth && canvasHeight ? { width: canvasWidth, height: canvasHeight } : nativePixelSize),
    [canvasWidth, canvasHeight, nativePixelSize]
  );
  const [pxPerSec, setPxPerSec] = useState<number>(DEFAULT_PX_PER_SEC);
  const [thumbnails, setThumbnails] = useState<ThumbFrame[]>([]);
  const [coverThumbnail, setCoverThumbnail] = useState<string | null>(null);
  // Hands the capture loop the frames the tiles in view want (see the filmstrip detail effect).
  const requestDetailRef = useRef<(wants: DetailWant[]) => void>(() => {});
  // The file's actual thumbnail (get_video_thumbnail - the one the gallery and Explorer show),
  // reloaded the moment "Set thumbnail" saves a new one; the captured first frame above only
  // stands in until it arrives, or for a file whose thumbnail can't be read.
  const [savedThumbnail, setSavedThumbnail] = useState<string | null>(null);
  useEffect(() => {
    setSavedThumbnail(null);
    if (isVideoProjectPath(file.path)) return;
    let cancelled = false;
    const load = (bust: boolean) =>
      invoke<string>("get_video_thumbnail", { inputPath: file.path })
        .then((thumbPath) => invoke<string>("convert_file_path_to_url", { filepath: thumbPath }))
        .then((absolutePath) => {
          if (!cancelled) setSavedThumbnail(convertFileSrc(absolutePath) + (bust ? `?t=${Date.now()}` : ""));
        })
        .catch(() => {});
    void load(false);
    const unlisten = listen<string>("video-thumbnail-updated", (event) => {
      if (event.payload === file.path) void load(true);
    });
    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn());
    };
  }, [file.path]);

  // Main video track visibility (hides the main <video> preview layer) and lock (guards clips
  // against trimming, splitting, dragging, duplicating, or deleting while locked).
  const [trackVisible, setTrackVisible] = useState(true);
  const [trackLocked, setTrackLocked] = useState(false);
  const [showElementsDrawer, setShowElementsDrawer] = useState(false);
  const [declusterSceneTracks, setDeclusterSceneTracks] = useState(false);
  const [showPaceHeatmap, setShowPaceHeatmap] = useState(false);
  // Follows the clip/scene under the playhead automatically while playing or scrubbing;
  // clicking a clip while paused pins selection to that clip until playback/scrubbing resumes.
  const [followPlayheadMode, setFollowPlayheadMode] = useState(true);
  useEffect(() => {
    if (isPlaying) setFollowPlayheadMode(true);
  }, [isPlaying]);
  useEffect(() => {
    setTrackVisible(true);
    setTrackLocked(false);
  }, [file.path]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("briefcast:video-track-visibility", { detail: { visible: trackVisible } }));
    return () => {
      window.dispatchEvent(new CustomEvent("briefcast:video-track-visibility", { detail: { visible: true } }));
    };
  }, [trackVisible]);
  const guardTrackLocked = (): boolean => {
    if (!trackLocked) return false;
    setBusyMessage({ text: "Main video track is locked — unlock it on the left rail to edit clips." });
    window.setTimeout(
      () => setBusyMessage((prev) => (prev?.text.startsWith("Main video track is locked") ? null : prev)),
      2500
    );
    return true;
  };
  const [trackAudioPopoverAnchor, setTrackAudioPopoverAnchor] = useState<PopoverAnchor | null>(null);
  useEffect(() => {
    if (!trackAudioPopoverAnchor) return;
    const close = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-track-audio-popover]")) return;
      setTrackAudioPopoverAnchor(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [trackAudioPopoverAnchor]);

  // Audio overlay selection/placement - unlike text/image, fully local to this component (see the
  // plan's own Context: audio has no box on the video frame, so VideoOverlayLayer/Dashboard never
  // need to know about it at all).
  const [isPlacingAudio, setIsPlacingAudio] = useState(false);
  const [selectedAudioOverlayId, setSelectedAudioOverlayId] = useState<string | null>(null);
  // Every selected audio piece - Ctrl-click adds and removes; the mixer's play plays just these.
  // Always includes the primary selection (selectedAudioOverlayId), which the panels work on.
  const [audioSelection, setAudioSelection] = useState<string[]>([]);
  useEffect(() => {
    setAudioSelection((sel) => (!selectedAudioOverlayId ? [] : sel.includes(selectedAudioOverlayId) ? sel : [selectedAudioOverlayId]));
  }, [selectedAudioOverlayId]);
  const [audioPopoverAnchor, setAudioPopoverAnchor] = useState<PopoverAnchor | null>(null);

  const baseName = (name: string): string => {
    const dotIndex = name.lastIndexOf(".");
    return dotIndex > 0 ? name.slice(0, dotIndex) : name;
  };
  const [renamingInline, setRenamingInline] = useState(false);
  const [renameValue, setRenameValue] = useState(baseName(file.name));
  useEffect(() => {
    setRenameValue(baseName(file.name));
    setRenamingInline(false);
  }, [file.name]);

  // Load metadata once per file, then build a dense frame cache (every FRAME_CACHE_STEP_SEC of
  // source time, downscaled to THUMB_CAPTURE_HEIGHT) by seeking a hidden <video> and drawing each
  // frame to a canvas - the visible player above has its own playback going, so reusing it here
  // would fight the user's own scrubbing/playback. Captured coarse-to-fine (every 16th slot, then
  // 8th, 4th, 2nd, all) so the whole strip is roughly filled within a second or two and then
  // sharpens; clip blocks pick the nearest cached frame per tile at render time, so zooming in
  // reveals short shots a fixed handful of samples would have skipped entirely. On a long video
  // that's a frame every few minutes, so the same loop also serves the tiles in view - each asks
  // for a frame inside its own stretch, nearest the middle of the screen first, ahead of any
  // overview slots still to go: zoomed into hour 20 of a 30-hour video the strip is exact.
  useEffect(() => {
    setDuration(0);
    setThumbnails([]);
    setCoverThumbnail(null);

    const video = hiddenVideoRef.current;
    const canvas = captureCanvasRef.current;
    if (!video || !canvas) return;
    let cancelled = false;

    const captureFrameAt = (time: number, maxHeight: number | null): Promise<string | null> =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (val: string | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutId);
          video.removeEventListener("seeked", onSeeked);
          video.removeEventListener("error", onErr);
          resolve(val);
        };
        const draw = () => {
          const ctx = canvas.getContext("2d");
          if (!ctx || video.videoWidth === 0) {
            finish(null);
            return;
          }
          const scale = maxHeight ? Math.min(1, maxHeight / video.videoHeight) : 1;
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          finish(canvas.toDataURL("image/jpeg", 0.7));
        };
        const onSeeked = () => draw();
        const onErr = () => finish(null);
        // Never deadlock the entire filmstrip loop if WebView2 stalls on a VFR or edge seek.
        const timeoutId = window.setTimeout(() => finish(null), 1200);
        // If the decoder is already sitting on this exact timestamp with a decoded frame, draw
        // immediately (setting currentTime=0 when already 0 does not reliably fire `seeked`).
        if (Math.abs(video.currentTime - time) < 0.005 && video.readyState >= 2) {
          requestAnimationFrame(draw);
          return;
        }
        video.addEventListener("seeked", onSeeked);
        video.addEventListener("error", onErr);
        try {
          video.currentTime = time;
        } catch {
          finish(null);
        }
      });

    let swappedToPlayable = false;
    const handleLoadedMetadata = async () => {
      if (cancelled) return;
      // Sound but no picture (an HEVC .MOV) - capture from the playable copy instead, once. Its
      // own loadedmetadata comes back through here and carries on below.
      if (!isProject && !swappedToPlayable && isPictureless(video)) {
        swappedToPlayable = true;
        try {
          const url = await getPlayableUrl(file.path);
          if (!cancelled) video.src = url;
        } catch (err) {
          console.error("No playable copy for the filmstrip:", err);
        }
        return;
      }
      if (video.videoWidth > 0 && video.videoHeight > 0) setVideoPixelSize({ width: video.videoWidth, height: video.videoHeight });
      // A project's primary file is only its 100-hour blank preview canvas - never record its
      // synthetic duration as real media length and never build a filmstrip from it.
      if (isProject) return;
      const total = video.duration;
      if (!Number.isFinite(total) || total <= 0) return;
      setDuration(total);
      editStore.setDuration(total);

      const cover = await captureFrameAt(0, null);
      if (cancelled) return;
      setCoverThumbnail(cover);

      const count = Math.max(2, Math.min(MAX_CACHED_FRAMES, Math.ceil(total / FRAME_CACHE_STEP_SEC)));
      // Sample each slot's midpoint (never exactly `total`, which some decoders can't seek to).
      const slotTime = (i: number) => Math.min(total - 0.01, ((i + 0.5) / count) * total);
      const order: number[] = [];
      const seen = new Set<number>();
      for (let stride = 16; stride >= 1; stride /= 2) {
        for (let i = 0; i < count; i += stride) {
          if (!seen.has(i)) {
            seen.add(i);
            order.push(i);
          }
        }
      }

      // Kept in time order, for nearestFrame. Seed with frame 0 immediately so every clip
      // shows imagery right away while the coarse-to-fine pass sharpens individual cuts.
      const frames: ThumbFrame[] = [];
      if (cover) {
        frames.push({ time: 0, src: cover });
        setThumbnails([...frames]);
      }
      const insertAt = (time: number) => {
        let lo = 0;
        let hi = frames.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (frames[mid].time < time) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      const has = (w: DetailWant) => {
        const f = nearestFrame(frames, w.time);
        return !!f && Math.abs(f.time - w.time) <= w.tolerance;
      };
      // The tiles' asks, replaced wholesale as the view moves; detail frames in capture order.
      let detail: DetailWant[] = [];
      const detailTimes: number[] = [];
      let wake: (() => void) | null = null;
      requestDetailRef.current = (wants) => {
        detail = wants;
        wake?.();
      };
      let nextSlot = 0;
      let dirty = false;
      let lastFlush = performance.now();
      // Batch React updates - a setState per frame would re-render the whole timeline hundreds of
      // times.
      const flush = () => {
        lastFlush = performance.now();
        dirty = false;
        setThumbnails([...frames]);
      };
      while (!cancelled) {
        let time: number | null = null;
        let isDetail = false;
        while (detail.length > 0 && time === null) {
          const w = detail.shift()!;
          if (!has(w)) {
            time = w.time;
            isDetail = true;
          }
        }
        // An overview slot a tile's frame already covers is skipped.
        while (time === null && nextSlot < order.length) {
          const slot = slotTime(order[nextSlot++]);
          if (!has({ time: slot, tolerance: total / count / 2 })) time = slot;
        }
        if (time === null) {
          // Nothing left to do until the view moves.
          if (dirty) flush();
          await new Promise<void>((r) => (wake = r));
          wake = null;
          continue;
        }
        const frame = await captureFrameAt(time, THUMB_CAPTURE_HEIGHT);
        if (cancelled) return;
        if (frame) {
          frames.splice(insertAt(time), 0, { time, src: frame });
          dirty = true;
          if (isDetail) {
            detailTimes.push(time);
            if (detailTimes.length > MAX_DETAIL_FRAMES) {
              const oldest = detailTimes.shift()!;
              const i = insertAt(oldest);
              if (frames[i]?.time === oldest) frames.splice(i, 1);
            }
          }
        }
        if (dirty && (frames.length <= 4 || performance.now() - lastFlush > 250)) flush();
      }
    };

    video.addEventListener("loadedmetadata", handleLoadedMetadata);
    // If metadata already arrived before the effect attached (e.g. cached asset URL), run now.
    if (video.readyState >= 1) {
      void handleLoadedMetadata();
    }
    return () => {
      cancelled = true;
      requestDetailRef.current = () => {};
      video.removeEventListener("loadedmetadata", handleLoadedMetadata);
    };
  }, [playableSrc]);

  const tickInterval = useMemo(() => {
    return (
      NICE_TICK_INTERVALS.find((interval) => interval * pxPerSec >= MIN_TICK_SPACING_PX) ??
      NICE_TICK_INTERVALS[NICE_TICK_INTERVALS.length - 1]
    );
  }, [pxPerSec]);

  // Which timeline tool is armed - "select" (the pre-existing default: click a clip to select it,
  // drag past a few px to reorder, drag its edges to trim) or "razor" (click anywhere on a clip to
  // split it right there, the same standard-NLE modal-tool idea Premiere/Resolve's own razor tool
  // uses - stays armed across multiple cuts rather than reverting to select after one). Sticky
  // rather than per-click, matching that same convention. The toolbar's "Select tool" button/
  // dropdown is what switches this.
  const [toolMode, setToolMode] = useState<TimelineToolMode>("select");
  const [toolModeAnchor, setToolModeAnchor] = useState<PopoverAnchor | null>(null);
  const toolModeButtonRef = useRef<HTMLButtonElement>(null);
  // The whole toolbar - ToolSearch (Ctrl+K) finds tools by its buttons' titles.
  const toolbarRef = useRef<HTMLDivElement>(null);
  // Ctrl/Shift-click builds a multi-selection (Duplicate/Delete act on all of it). The last clip
  // picked is the primary selectedClipId every single-clip tool - crop, speed, effects - uses.
  const [selectedClipIdsRaw, setSelectedClipIds] = useState<string[]>([]);
  // Pruned to clips that still exist (after a delete or undo).
  const selectedClipIds = selectedClipIdsRaw.filter((id) => editStore.clips.some((c) => c.id === id));
  const selectedClipId = selectedClipIds.length > 0 ? selectedClipIds[selectedClipIds.length - 1] : null;
  const setSelectedClipId = useCallback((id: string | null) => setSelectedClipIds(id ? [id] : []), []);

  // Bridge timeline clip & audio selections into unified EditorContext selection so
  // Right Inspector, MenuBar, and Phase B AI/MCP tools always observe a single source of truth.
  const selectedClipIdsKey = selectedClipIds.join("|");
  useEffect(() => {
    if (!editorCtx || selectedClipIds.length === 0) return;
    if (
      editorCtx.selection?.kind === "clip" &&
      editorCtx.selection.ids.join("|") === selectedClipIdsKey
    ) {
      return;
    }
    editorCtx.setSelectedClipIds(selectedClipIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClipIdsKey]);

  useEffect(() => {
    if (!editorCtx || !selectedAudioOverlayId) return;
    if (editorCtx.selection?.kind === "audio" && editorCtx.selection.id === selectedAudioOverlayId) {
      return;
    }
    editorCtx.setSelectedAudioId(selectedAudioOverlayId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAudioOverlayId]);

  // Mirror external selection changes (e.g. CommandBus selectAllClips / AI commands) back into local timeline state.
  useEffect(() => {
    if (!editorCtx) return;
    const sel = editorCtx.selection;
    if (sel?.kind === "clip") {
      if (sel.ids.join("|") !== selectedClipIdsKey) {
        setSelectedClipIds(sel.ids);
      }
      if (selectedAudioOverlayId !== null) setSelectedAudioOverlayId(null);
    } else if (sel?.kind === "audio") {
      if (selectedAudioOverlayId !== sel.id) setSelectedAudioOverlayId(sel.id);
      if (selectedClipIdsRaw.length > 0) setSelectedClipIds([]);
    } else if (sel !== null) {
      // Another entity (text/image/blur/pip/adjustment/scene) became selected.
      if (selectedClipIdsRaw.length > 0) setSelectedClipIds([]);
      if (selectedAudioOverlayId !== null) setSelectedAudioOverlayId(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorCtx?.selection]);
  const selectedClip = selectedClipId ? editStore.clips.find((c) => c.id === selectedClipId) ?? null : null;
  // Audio cleanup/extraction, silence trimming and the recording-sidecar tools (auto zoom, view
  // switches) all need real footage - a still image clip has no audio or recording data to read.
  const selectedIsImage = !!selectedClip && isImageClipPath(selectedClip.sourcePath);
  // Speed, effects, mirror and audio cleanup act on the WHOLE multi-selection as one undo step,
  // not just its last pick - each popover still shows (and edits from) the primary clip's values.
  // Per clip, a patch drops what that clip can't take: a transition-in on the first clip, footage-
  // only fixes on a still, and Ken Burns keeps each clip's own zoom target.
  const selectedCount = selectedClipIds.length;
  const updateSelectedClips = (patch: StoreClipPatch) => {
    if (selectedCount === 0) return;
    const firstClipId = editStore.clips[0]?.id;
    editStore.updateClipsEffects(selectedClipIds, (clip) => {
      const next: StoreClipPatch = { ...patch };
      const isImage = isImageClipPath(clip.sourcePath);
      if (clip.id === firstClipId) {
        delete next.transitionIn;
        delete next.cutSound;
      }
      if (isImage) {
        delete next.stabilize;
        delete next.noiseReduction;
        delete next.audioCleanup;
      }
      if (next.kenBurns && clip.id !== selectedClipId) next.kenBurns = { ...next.kenBurns, targetX: clip.kenBurns?.targetX, targetY: clip.kenBurns?.targetY };
      return Object.keys(next).length > 0 ? next : null;
    });
  };
  const selectionLabel = selectedCount > 1 ? `${selectedCount} selected clips` : "clip";
  // Effects popover (color grade/Ken Burns/transition) for whichever clip is selected - opened
  // from the toolbar's Effects button, closed the same "outside click" way AudioOverlayPopover
  // closes itself, plus whenever selection moves to a different clip (below) so it never keeps
  // pointing at a clip that's no longer selected.
  const [effectsPopoverAnchor, setEffectsPopoverAnchor] = useState<PopoverAnchor | null>(null);
  const effectsButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!toolPanelHost) setEffectsPopoverAnchor(null);
  }, [selectedClipId, toolPanelHost]);

  // Speed popover - split out of ClipEffectsPopover into its own standalone toolbar button/popover
  // (same "select a clip first" gating, closed the same way on selection change) since speed has
  // enough of its own subfeatures to earn a dedicated surface rather than being one more section
  // buried inside "Clip effects", the same reasoning Crop already got its own toolbar button for.
  const [speedPopoverAnchor, setSpeedPopoverAnchor] = useState<PopoverAnchor | null>(null);
  useEffect(() => {
    if (!toolPanelHost) setSpeedPopoverAnchor(null);
  }, [selectedClipId, toolPanelHost]);

  // Noise reduction popover - same standalone toolbar button/popover shape as Speed just above,
  // for the same reason: an audio-cleanup feature with its own presets/strength control earns its
  // own surface rather than being buried in "Clip effects" (which stays color/Ken Burns/transition
  // only). Backed by both a live preview (VideoPlayer.tsx's Web Audio worklet) and the real
  // export-time filter (afftdn, conversion.rs).
  const [noiseReductionPopoverAnchor, setNoiseReductionPopoverAnchor] = useState<PopoverAnchor | null>(null);
  useEffect(() => {
    if (!toolPanelHost) setNoiseReductionPopoverAnchor(null);
  }, [selectedClipId, toolPanelHost]);

  // Extract-audio popover - same standalone toolbar button/popover shape as Speed/Reduce noise
  // above. isExtractingAudio is local (not threaded through editStore's isExporting/exportProgress)
  // since this is a short, independent operation on one clip's own source file, unrelated to the
  // Save button's whole-timeline export.
  const [extractAudioAnchor, setExtractAudioAnchor] = useState<PopoverAnchor | null>(null);
  const [isExtractingAudio, setIsExtractingAudio] = useState(false);
  useEffect(() => {
    setExtractAudioAnchor(null);
  }, [selectedClipId]);

  // Save button's quality/destination options (ExportOptionsPopover) - both default to exactly
  // the behavior export_trimmed_video already had before this existed: "standard" quality, and a
  // null customOutputPath meaning "next to the source file" (see handleSave below).
  const [exportOptionsAnchor, setExportOptionsAnchor] = useState<PopoverAnchor | null>(null);
  // Active color-coded Timeline Marker quick-edit popover (Press M to drop at playhead, or click a pin).
  const [activeMarkerPopover, setActiveMarkerPopover] = useState<{ id: string; left: number; top: number } | null>(null);
  useEffect(() => {
    if (!activeMarkerPopover) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-marker-popover]")) return;
      setActiveMarkerPopover(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [activeMarkerPopover]);
  const exportOptionsButtonRef = useRef<HTMLButtonElement>(null);
  const [exportQuality, setExportQuality] = useState<ExportQuality>("standard");
  const [customOutputPath, setCustomOutputPath] = useState<string | null>(null);
  // Platform format / framing / loudness for Save (ExportOptionsPopover) - defaults keep the
  // timeline's own frame and mix, exactly what Save always did.
  const [exportFormat, setExportFormat] = useState<ExportFormat>("original");
  const [exportFraming, setExportFraming] = useState<ExportFraming>("fit-blur");
  const [exportLoudness, setExportLoudness] = useState<number | null>(null);
  const [exportAnchor, setExportAnchor] = useState({ x: 0.5, y: 0.5 });
  const [exportFollowSubject, setExportFollowSubject] = useState(true);
  const [reframeStatus, setReframeStatus] = useState<string | null>(null);

  // Trim Silence toolbar button - anchor null means the popover is closed; silenceState only
  // matters while it's open (loading/empty/error/results, see SilenceDetectionPopover). Scoped to
  // the currently SELECTED clip only (same "select a clip first" gating Crop/Effects already use),
  // since detect_silence needs one concrete source file/range to scan.
  const [silenceAnchor, setSilenceAnchor] = useState<PopoverAnchor | null>(null);
  const [silenceState, setSilenceState] = useState<SilenceDetectionState>({ status: "loading" });
  const silenceButtonRef = useRef<HTMLButtonElement>(null);

  // Smart Cut (Trim frozen pauses via freezedetect / Auto-split by scene via scdet)
  const [smartCutAnchor, setSmartCutAnchor] = useState<PopoverAnchor | null>(null);
  const [smartCutState, setSmartCutState] = useState<SmartCutState>({ status: "loading", mode: "freeze", param: 1.5 });

  // Auto Zoom toolbar button - same shape/gating as Trim Silence above, reading load_click_sidecar
  // (recording.rs) instead of running detect_silence.
  const [autoZoomAnchor, setAutoZoomAnchor] = useState<PopoverAnchor | null>(null);
  const [autoZoomState, setAutoZoomState] = useState<AutoZoomState>({ status: "loading" });
  const autoZoomButtonRef = useRef<HTMLButtonElement>(null);

  // Apply View Switches toolbar button - same shape/gating as Auto Zoom above, reading
  // get_webcam_sidecar_path + load_view_switch_sidecar (recording.rs) instead of
  // load_click_sidecar. viewSwitchDataRef holds the raw events + webcam path detect resolved,
  // since handleApplyViewSwitch needs them again (editStore.applyViewSwitchOverlays re-derives the
  // actual overlays itself, same "detect shows a preview, apply re-runs the real logic on the
  // original data" split handleDetectAutoZoom/handleApplyAutoZoom already use) but
  // ViewSwitchDetectState's own "results" variant only carries a count for display.
  const [viewSwitchAnchor, setViewSwitchAnchor] = useState<PopoverAnchor | null>(null);

  // Captions tool (CaptionsPanel) - whole-timeline, so unlike Effects/Speed it needs no selected
  // clip and isn't closed by selection changes.
  const [captionsAnchor, setCaptionsAnchor] = useState<PopoverAnchor | null>(null);
  // Chapters (ChaptersPanel) - whole-timeline like Captions.
  const [chaptersAnchor, setChaptersAnchor] = useState<PopoverAnchor | null>(null);
  // Screen style (ScreenStylePanel) - the frame, the drawn pointer and shortcut keys, whole-video.
  const [screenStyleAnchor, setScreenStyleAnchor] = useState<PopoverAnchor | null>(null);
  const screenStyleButtonRef = useRef<HTMLButtonElement>(null);
  const clipRecordings = useClipRecordings(editStore.clips);
  const hasEditablePointer = useMemo(() => [...clipRecordings.values()].some((r) => hasPointerPath(r)), [clipRecordings]);
  const shortcutCount = useMemo(() => buildKeyChips(editStore.clips, clipRecordings).reduce((n, c) => n + c.count, 0), [editStore.clips, clipRecordings]);
  // Elements gallery (shapes and animated elements - videoAssets.ts).
  const [elementsAnchor, setElementsAnchor] = useState<PopoverAnchor | null>(null);
  const elementsButtonRef = useRef<HTMLButtonElement>(null);
  // Split screen builder (SplitScreenPanel).
  const [splitAnchor, setSplitAnchor] = useState<PopoverAnchor | null>(null);
  // Editing a split screen already made (its group), rather than adding one.
  const [splitEditing, setSplitEditing] = useState<string | null>(null);
  const splitButtonRef = useRef<HTMLButtonElement>(null);
  const [canvasAnchor, setCanvasAnchor] = useState<PopoverAnchor | null>(null);
  // The split screen the selected layer belongs to, if any.
  const selectedSplitGroup =
    (selectedPipOverlayId ? editStore.pipOverlays.find((o) => o.id === selectedPipOverlayId)?.split?.group : undefined) ??
    (selectedImageOverlayId ? editStore.imageOverlays.find((o) => o.id === selectedImageOverlayId)?.split?.group : undefined) ??
    null;
  const openSplitPanel = (group: string | null) => {
    const rect = splitButtonRef.current?.getBoundingClientRect() ?? addMenuButtonRef.current?.getBoundingClientRect();
    setSplitEditing(group);
    setSplitAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 180, top: 80 });
  };
  // "Edit" on the split-screen bar over the picture (SplitArrangeBar, Dashboard) - subscribed once.
  const openSplitPanelRef = useRef(openSplitPanel);
  openSplitPanelRef.current = openSplitPanel;
  useEffect(() => {
    const onEdit = (e: Event) => openSplitPanelRef.current((e as CustomEvent<{ group: string }>).detail.group);
    window.addEventListener("briefcast:edit-split", onEdit);
    return () => window.removeEventListener("briefcast:edit-split", onEdit);
  }, []);
  // The split screen being edited, as the panel reopens it.
  const existingSplit = useMemo((): ExistingSplit | undefined => {
    if (!splitEditing) return undefined;
    const { pips, images, settings } = splitGroupMembers(editStore.pipOverlays, editStore.imageOverlays, splitEditing);
    const cells = [...pips, ...images].filter((o) => (o.split?.cell ?? -1) >= 0);
    if (!settings || cells.length === 0) return undefined;
    return {
      group: splitEditing,
      settings,
      startTime: Math.min(...cells.map((o) => o.startTime)),
      endTime: Math.max(...cells.map((o) => o.endTime)),
      members: [
        ...pips.filter((o) => o.split!.cell >= 0).map((o) => ({ cell: o.split!.cell, path: o.sourcePath, trim: o.trimStart, muted: o.muted !== false, crop: o.crop, shotAspect: o.split!.shotAspect })),
        ...images
          .filter((o) => o.split!.cell >= 0)
          .map((o) => ({
            cell: o.split!.cell,
            path: o.src,
            trim: 0,
            muted: true,
            crop: o.cropWidth !== undefined && o.cropHeight !== undefined ? { x: o.cropX ?? 0, y: o.cropY ?? 0, width: o.cropWidth, height: o.cropHeight } : undefined,
            shotAspect: o.split!.shotAspect,
          })),
      ],
    };
    // Read once as the panel opens - its own state takes over from there.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitEditing]);
  // Split screens made before they could be rearranged are recognised once the edit has loaded and
  // its frame is known (adoptLegacySplits).
  const editLoaded = !!editStore.editState;
  const frameAspectForAdoption = videoPixelSize && videoPixelSize.height > 0 ? videoPixelSize.width / videoPixelSize.height : 0;
  useEffect(() => {
    if (editLoaded && frameAspectForAdoption > 0) editStore.adoptSplitGroups(frameAspectForAdoption);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editLoaded, frameAspectForAdoption, file.path]);
  // Make it a Short (ShortsStudio).
  const [shortsOpen, setShortsOpen] = useState(false);
  // Opened from one of the Video Editor home's starters (editorIntent.ts): once the video has
  // loaded and its frame is known, the editor sets itself up - the canvas, then the split-screen
  // panel or Shorts.
  const intentReady = !!editStore.editState && !!nativePixelSize;
  useEffect(() => {
    if (!intentReady || !videoPixelSize) return;
    const intent = takeEditorIntent(file.path);
    if (!intent) return;
    const preset = intent.canvas ? canvasPreset(intent.canvas) : undefined;
    if (preset && editStore.canvas?.preset !== preset.id) editStore.setCanvas(canvasFromPreset(preset, editStore.canvas?.background ?? "blur"), videoPixelSize, { width: preset.width, height: preset.height });
    // After the canvas has taken (the panel lays its cells out for it).
    if (intent.split) window.setTimeout(() => openSplitPanel(null), 60);
    if (intent.shorts) setShortsOpen(true);
    if (intent.studioPolish) {
      window.setTimeout(() => {
        const rect = studioPolishButtonRef.current?.getBoundingClientRect();
        setStudioPolishAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 160, top: 120 });
      }, 80);
    }
    if (intent.openCaptions) {
      window.setTimeout(() => {
        setCaptionsAnchor({ left: window.innerWidth / 2 - 160, top: 120 });
      }, 80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intentReady, file.path]);
  // Highlight intro builder (HighlightIntroPanel).
  const [introAnchor, setIntroAnchor] = useState<PopoverAnchor | null>(null);
  // 1-Click Studio Polish (StudioPolishPopover) and Turn into Doc modal.
  const [studioPolishAnchor, setStudioPolishAnchor] = useState<PopoverAnchor | null>(null);
  const studioPolishButtonRef = useRef<HTMLButtonElement>(null);
  const [videoToDocOpen, setVideoToDocOpen] = useState(false);
  // Named edit checkpoints (SnapshotsPopover).
  const [snapshotsAnchor, setSnapshotsAnchor] = useState<PopoverAnchor | null>(null);
  const snapshotsButtonRef = useRef<HTMLButtonElement>(null);
  // Grouped toolbar dropdown triggers (fallback anchors for popovers opened via menu/Ctrl+K).
  const clipMenuButtonRef = useRef<HTMLButtonElement>(null);
  const addMenuButtonRef = useRef<HTMLButtonElement>(null);
  const toolsMenuButtonRef = useRef<HTMLButtonElement>(null);
  // The music & sound-effects library (MusicLibraryPanel), also hosting Record & AI Voice tabs.
  const [musicAnchor, setMusicAnchor] = useState<PopoverAnchor | null>(null);
  const [musicInitialTab, setMusicInitialTab] = useState<MusicLibraryInitialTab>("music");
  const openMusicPanel = (tab: MusicLibraryInitialTab, anchorOverride?: PopoverAnchor | null) => {
    if (musicAnchor && musicInitialTab === tab && !anchorOverride) {
      setMusicAnchor(null);
      return;
    }
    setMusicInitialTab(tab);
    if (anchorOverride) {
      setMusicAnchor(anchorOverride);
    } else if (!musicAnchor) {
      const rect = toolsMenuButtonRef.current?.getBoundingClientRect();
      setMusicAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: 160, top: 80 });
    }
  };
  // The mixer (MixerPanel), and the strip it opens with its effects showing.
  const [mixerAnchor, setMixerAnchor] = useState<PopoverAnchor | null>(null);
  // "Make it sound pro" (SoundProPopover).
  const [soundProAnchor, setSoundProAnchor] = useState<PopoverAnchor | null>(null);
  const soundProInput = useMemo(
    () => ({
      clips: editStore.clips,
      audioOverlays: editStore.audioOverlays,
      videoAudioMuted: editStore.videoAudioMuted,
      videoAudioFx: editStore.videoAudioFx,
      master: editStore.master,
      loudnessLufs: exportLoudness,
    }),
    [editStore.clips, editStore.audioOverlays, editStore.videoAudioMuted, editStore.videoAudioFx, editStore.master, exportLoudness]
  );
  // "Make it sound pro" waits on a cleaned voice track rendering - the first still going, and how far.
  const soundProCleaningTrack = soundProAnchor ? editStore.audioOverlays.find((o) => !o.muted && cleanupStatus(o) === "calibrating") ?? null : null;
  const soundProCleaningProgress = useJobProgress(soundProCleaningTrack ? { conversionOf: soundProCleaningTrack.src } : null, !!soundProCleaningTrack);
  const [mixerFocus, setMixerFocus] = useState<string | null>(null);
  const mixerButtonRef = useRef<HTMLButtonElement>(null);
  const mixerSession = useMixerSession();
  const openMixer = (focus: string | null) => {
    const rect = mixerButtonRef.current?.getBoundingClientRect() ?? toolsMenuButtonRef.current?.getBoundingClientRect();
    setMixerFocus(focus);
    setMixerAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: 80, top: 80 });
  };
  // "Mixer & effects" asked for from elsewhere (a picture-in-picture's panel) - mixerState.ts.
  const lastMixerRequest = useRef(mixerSession.request);
  useEffect(() => {
    if (mixerSession.request === lastMixerRequest.current) return;
    lastMixerRequest.current = mixerSession.request;
    if (mixerSession.request) openMixer(mixerSession.request.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixerSession.request]);
  const captionsButtonRef = useRef<HTMLButtonElement>(null);
  // Edit by transcript (TranscriptEditorPanel) - whole-timeline like Captions, sharing its transcripts.
  const [transcriptAnchor, setTranscriptAnchor] = useState<PopoverAnchor | null>(null);
  const transcriptButtonRef = useRef<HTMLButtonElement>(null);
  const captionLines = useMemo(() => buildCaptionLines(editStore.clips, editStore.captions), [editStore.clips, editStore.captions]);
  // Image clips have no speech to transcribe.
  const captionSourcePaths = useMemo(
    () => Array.from(new Set(editStore.clips.map((c) => c.sourcePath).filter((path) => !isImageClipPath(path)))),
    [editStore.clips]
  );

  // Docked, the settings panels follow the clip selection (effects above skip their close when
  // docked) and nothing closes them on an outside click - so opening one closes whichever other
  // was showing, keeping the sidebar's Tools tab to the one tool you're working with.
  const dockedPanelsOpen = {
    effects: effectsPopoverAnchor !== null,
    speed: speedPopoverAnchor !== null,
    noise: noiseReductionPopoverAnchor !== null,
    audio: audioPopoverAnchor !== null,
    captions: captionsAnchor !== null,
    transcript: transcriptAnchor !== null,
    music: musicAnchor !== null,
    mixer: mixerAnchor !== null,
    studioPolish: studioPolishAnchor !== null,
    snapshots: snapshotsAnchor !== null,
  };
  const prevDockedPanelsOpen = useRef(dockedPanelsOpen);
  useEffect(() => {
    const prev = prevDockedPanelsOpen.current;
    prevDockedPanelsOpen.current = dockedPanelsOpen;
    if (!toolPanelHost) return;
    const opened = (Object.keys(dockedPanelsOpen) as (keyof typeof dockedPanelsOpen)[]).find((k) => dockedPanelsOpen[k] && !prev[k]);
    if (!opened) return;
    if (opened !== "effects") setEffectsPopoverAnchor(null);
    if (opened !== "speed") setSpeedPopoverAnchor(null);
    if (opened !== "noise") setNoiseReductionPopoverAnchor(null);
    if (opened !== "audio") setAudioPopoverAnchor(null);
    if (opened !== "captions") setCaptionsAnchor(null);
    if (opened !== "transcript") setTranscriptAnchor(null);
    if (opened !== "music") setMusicAnchor(null);
    if (opened !== "mixer") setMixerAnchor(null);
    if (opened !== "studioPolish") setStudioPolishAnchor(null);
    if (opened !== "snapshots") setSnapshotsAnchor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolPanelHost, dockedPanelsOpen.effects, dockedPanelsOpen.speed, dockedPanelsOpen.noise, dockedPanelsOpen.audio, dockedPanelsOpen.captions, dockedPanelsOpen.transcript, dockedPanelsOpen.music, dockedPanelsOpen.mixer, dockedPanelsOpen.studioPolish, dockedPanelsOpen.snapshots]);
  const [viewSwitchState, setViewSwitchState] = useState<ViewSwitchDetectState>({ status: "loading" });
  const viewSwitchButtonRef = useRef<HTMLButtonElement>(null);
  const viewSwitchDataRef = useRef<{ events: ViewSwitchEvent[]; webcamPath: string; clipOutputStart: number } | null>(null);

  // Live drag state for resizing a single clip's start/end edge - delta-based (pixels moved since
  // the drag began, converted to a time delta) rather than re-deriving from click position, so it
  // works the same regardless of where that clip currently sits in the (reorderable) track.
  // Clamped live against that same clip's *other* edge (captured at drag start, since it doesn't
  // move during this drag) so the block can't visibly invert before the drag even ends.
  // Timeline snapping toggle + visual vertical snap guide line (hold Alt while dragging to bypass).
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [syncLock, setSyncLock] = useState(false);
  const [snapGuideTime, setSnapGuideTime] = useState<number | null>(null);
  // Right-click menu for blur chips on the BLUR timeline lane (delete single, duplicate, or clear all).
  const [blurChipMenu, setBlurChipMenu] = useState<{ id: string; left: number; top: number } | null>(null);
  useEffect(() => {
    if (!blurChipMenu) return;
    const close = () => setBlurChipMenu(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [blurChipMenu]);

  // Marquee (box) selection on the timeline: Shift+drag anywhere in the track area, or drag in
  // empty track space beyond the clips, to select all clips spanning the box.
  const [marquee, setMarquee] = useState<null | {
    startX: number;
    startY: number;
    curX: number;
    curY: number;
    baseSelection: string[];
  }>(null);
  const altHeldRef = useRef(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Alt") altHeldRef.current = true;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") altHeldRef.current = false;
    };
    const onBlur = () => {
      altHeldRef.current = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  const [resizeDrag, setResizeDrag] = useState<null | {
    id: string;
    edge: "start" | "end";
    startClientX: number;
    startValue: number;
    oppositeBound: number;
    maxEnd: number;
    liveValue: number;
    // Playhead, beats, chapters, and overlay edges translated into this clip's source-time space,
    // paired with their output time so snapping illuminates the exact vertical snap guide line.
    snapSourceTargets: { source: number; output: number }[];
    speed: number;
    direction: 1 | -1;
  }>(null);

  // Reordering runs on plain pointer events, not the HTML5 drag-and-drop API - Tauri's window
  // intercepts native browser drag events at the WebView level for its own OS file-drop handling
  // (see Dashboard.tsx's onFileDropEvent, used for dragging files in from Explorer), which meant
  // dragstart/dragover/drop for in-page reordering never actually reached the DOM. Pointer events
  // aren't affected by that, and this app's resize handles already prove the pattern works.
  //
  // A pointer-down on a clip starts tracking; it only becomes a reorder (rather than a plain
  // click-to-select) once the pointer has moved past CLICK_DRAG_THRESHOLD_PX, so a quick tap still
  // selects instead of always triggering a reorder to the same slot.
  const CLICK_DRAG_THRESHOLD_PX = 4;
  const [clipDrag, setClipDrag] = useState<null | {
    index: number;
    clip: Clip;
    startClientX: number;
    // Where the pointer is now - the lifted clip follows it.
    currentClientX: number;
    isDragging: boolean;
    overIndex: number;
  }>(null);

  // Falls back to one clip spanning the whole source while the edit store is still loading (or
  // this is a fresh, never-edited video) - the track/preview always has *something* to render
  // against rather than going blank until the sidecar round-trip resolves. Never draggable/
  // resizable itself (see the `__pending__` checks below) since it isn't real state yet.
  // A project never gets that placeholder: its primary file is a black canvas, not footage, so an
  // empty project's timeline is genuinely empty - unless it has sound, which then plays over a
  // blank picture as long as the audio runs (editStore.playbackClips, blankClipsFor).
  const baseClips: Clip[] =
    editStore.clips.length > 0 || isProject ? editStore.playbackClips : duration > 0 ? [{ id: "__pending__", sourcePath: file.path, start: 0, end: duration }] : [];
  // A project with audio and no pictures: the audio is the timeline. Its blank clips drive playback
  // and Save but never show on the video lane, which keeps offering to add pictures.
  // A project with no clips but sound or scenes plays (and saves) over its blank canvas.
  const isAudioOnly = isProject && editStore.clips.length === 0 && (editStore.audioOverlays.length > 0 || editStore.scenes.length > 0);

  // Applies the in-progress resize (if any) so every position derived below - block widths, tick
  // marks, the playhead, other handles - stays visually consistent with the live drag instead of
  // only jumping once it's released.
  const renderClips: Clip[] = resizeDrag
    ? baseClips.map((c) =>
        c.id === resizeDrag.id ? (resizeDrag.edge === "start" ? { ...c, start: resizeDrag.liveValue } : { ...c, end: resizeDrag.liveValue }) : c
      )
    : baseClips;

  // A clip's OWN output-timeline duration - (end-start)/speed, not just (end-start) - once it has
  // a speed edit (Clip.speed's own doc comment, videoEditTypes.ts): a 10s source range at 2x speed
  // plays back in 5 output seconds. Every position/width derived from this (outputStarts,
  // totalOutputDuration, totalWidth, every clip block/handle's own left/width style) automatically
  // reflects that just by being computed from this array, but currentOutputTime's own
  // source-time-elapsed-within-clip mapping and the resize-drag pixel<->source-seconds conversion
  // below both need their OWN explicit /speed or *speed - grep this file for `.speed` for every site.
  // The clips drawn on the video lane - none of an audio-only project's blank ones.
  const laneClips: Clip[] = isAudioOnly ? [] : renderClips;
  const clipDurations = renderClips.map((c) => clipOutputDuration(c));
  const outputStarts: number[] = [];
  {
    let acc = 0;
    for (const d of clipDurations) {
      outputStarts.push(acc);
      acc += d;
    }
  }
  const totalOutputDuration = clipDurations.reduce((a, b) => a + b, 0);

  // ---- The clip lane's motion -------------------------------------------------------------------------
  // While a clip is dragged, every other clip glides to where it will be if it's dropped now - the
  // reorder the drop will make (reorderClipOrder, the same function), so what you see is what you get.
  const dragPreviewShift: Map<string, number> | null = (() => {
    if (!clipDrag?.isDragging) return null;
    const order = reorderClipOrder(renderClips, clipDrag.index, reorderTarget(clipDrag.index, clipDrag.overIndex));
    const shift = new Map<string, number>();
    let acc = 0;
    for (const c of order) {
      const was = renderClips.indexOf(c);
      shift.set(c.id, (acc - outputStarts[was]) * pxPerSec);
      acc += clipDurations[was];
    }
    return shift;
  })();
  // And whenever the clips change order or membership - a drop, undo/redo, delete, duplicate, paste -
  // each one settles from where it was to where it now is, and a new one grows in, instead of the
  // lane snapping. Not on a zoom or a trim (positions move with the pointer there, and animating them
  // would lag behind it). Web Animations, not React state: no re-render per frame, and nothing for the
  // drag's own transforms to fight with.
  const clipElsRef = useRef(new Map<string, HTMLDivElement>());
  const laneLayoutRef = useRef<{ order: string; pxPerSec: number; lefts: Map<string, number> } | null>(null);
  const dropVisualRef = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const lefts = new Map(laneClips.map((c, i) => [c.id, outputStarts[i] * pxPerSec] as const));
    const order = laneClips.map((c) => c.id).join("|");
    const prev = laneLayoutRef.current;
    const visual = dropVisualRef.current;
    laneLayoutRef.current = { order, pxPerSec, lefts };
    dropVisualRef.current = null;
    if (!prev || prev.order === order || prev.pxPerSec !== pxPerSec || resizeDrag) return;
    // The placeholder lane while a timeline loads isn't a change anyone made.
    if (prev.order === "" || prev.order.includes("__pending__")) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    for (const [id, left] of lefts) {
      const el = clipElsRef.current.get(id);
      if (!el || typeof el.animate !== "function") continue;
      const from = visual?.get(id) ?? prev.lefts.get(id);
      if (from === undefined) {
        el.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
        continue;
      }
      const dx = from - left;
      if (Math.abs(dx) < 0.5) continue;
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: "translateX(0)" }], { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  });

  // The filmstrip tiles in the drawn window, each asking the capture loop for a frame inside its
  // own stretch of source (none finer than a quarter second) - nearest the middle of the view
  // first. Asks the cache already answers cost nothing, so a short video never captures more.
  const filmstripClipsKey = laneClips.map((c) => `${c.sourcePath}|${c.start}|${c.end}|${c.speed ?? 1}`).join(";");
  useEffect(() => {
    if (isProject || !nativePixelSize) return;
    const timer = window.setTimeout(() => {
      const tileWidth = Math.max(24, Math.round((THUMB_TILE_HEIGHT * nativePixelSize.width) / nativePixelSize.height));
      const center = (drawWindow.from + drawWindow.to) / 2;
      const wants: (DetailWant & { distance: number })[] = [];
      const normMain = file.path.replace(/\\/g, "/").toLowerCase();
      laneClips.forEach((clip, i) => {
        if (clip.sourcePath.replace(/\\/g, "/").toLowerCase() !== normMain) return;
        const left = outputStarts[i] * pxPerSec;
        const width = Math.max(1, clipDurations[i] * pxPerSec);
        const tileCount = Math.max(1, Math.ceil(width / tileWidth));
        const first = Math.max(0, Math.min(tileCount, Math.floor((drawWindow.from - left) / tileWidth)));
        const last = Math.max(first, Math.min(tileCount, Math.ceil((drawWindow.to - left) / tileWidth)));
        const tolerance = Math.max(0.25, ((tileWidth / pxPerSec) * (clip.speed ?? 1)) / 2);
        for (let k = first; k < last; k++) {
          const time = Math.min(clip.end, outputOffsetToSource(clip, Math.min((k + 0.5) * tileWidth, width) / pxPerSec));
          wants.push({ time: Math.max(0, Math.min(time, duration - 0.01)), tolerance, distance: Math.abs(left + (k + 0.5) * tileWidth - center) });
        }
      });
      wants.sort((a, b) => a.distance - b.distance);
      requestDetailRef.current(wants.map(({ time, tolerance }) => ({ time, tolerance })));
    }, 150);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawWindow, pxPerSec, filmstripClipsKey, nativePixelSize, duration, isProject, file.path]);
  const totalWidth = Math.max(1, totalOutputDuration * pxPerSec);

  // Overlay drag/resize state, split-screen live following, and quick-add helpers extracted to
  // useTimelineOverlayDrags.ts. Getters/wrappers avoid touching below-the-fold playhead/snap consts
  // until an interaction actually fires.
  const {
    renderOverlays,
    beginOverlayResizeDrag,
    handleOverlayResizeDragMove,
    endOverlayResizeDrag,
    beginOverlayDrag,
    handleOverlayDragMove,
    endOverlayDrag,
    renderImageOverlays,
    beginImageOverlayResizeDrag,
    handleImageOverlayResizeDragMove,
    endImageOverlayResizeDrag,
    beginImageOverlayDrag,
    handleImageOverlayDragMove,
    endImageOverlayDrag,
    renderBlurOverlays,
    beginBlurOverlayResizeDrag,
    handleBlurOverlayResizeDragMove,
    endBlurOverlayResizeDrag,
    beginBlurOverlayDrag,
    handleBlurOverlayDragMove,
    endBlurOverlayDrag,
    renderAdjustmentLayers,
    beginAdjustResizeDrag,
    handleAdjustResizeDragMove,
    endAdjustResizeDrag,
    beginAdjustDrag,
    handleAdjustDragMove,
    endAdjustDrag,
    sceneDrag,
    sceneEdgeDrag,
    renderScenes,
    beginSceneDrag,
    handleSceneDragMove,
    endSceneDrag,
    beginSceneEdgeDrag,
    handleSceneEdgeDragMove,
    endSceneEdgeDrag,
    addScene,
    addAdjustmentLayer,
    pipOverlayDrag,
    renderPipOverlays,
    videoTrackLanes,
    handleAddBroll,
    beginPipOverlayResizeDrag,
    handlePipOverlayResizeDragMove,
    endPipOverlayResizeDrag,
    beginPipOverlayDrag,
    handlePipOverlayDragMove,
    endPipOverlayDrag,
  } = useTimelineOverlayDrags({
    filePath: file.path,
    isProject,
    editStore,
    pxPerSec,
    totalOutputDuration,
    getCurrentOutputTime: () => currentOutputTime,
    getOverlaySnapTargets: () => (snapEnabled && !altHeldRef.current ? overlaySnapTargets : []),
    isPlaying,
    toolMode,
    videoPixelSize,
    rootRef,
    outputTimeFromClientX: (clientX) => outputTimeFromClientX(clientX),
    seekToOutputTime: (outputTime) => seekToOutputTime(outputTime),
    setSelectedClipId,
    onSelectOverlay,
    onSelectImageOverlay,
    onSelectBlurOverlay,
    onSelectAdjustment,
    onSelectScene,
    onSelectPipOverlay,
  });

  // Which kind of thing was selected most recently - what Ctrl+C copies when there are several.
  const lastSelectedRef = useRef<"clips" | "overlay">("overlay");
  useEffect(() => {
    if (selectedClipIds.length > 0) lastSelectedRef.current = "clips";
  }, [selectedClipIds.join()]);
  useEffect(() => {
    if (selectedOverlayId || selectedImageOverlayId || selectedBlurOverlayId || selectedAdjustmentId || selectedAudioOverlayId || selectedPipOverlayId) lastSelectedRef.current = "overlay";
  }, [selectedOverlayId, selectedImageOverlayId, selectedBlurOverlayId, selectedAdjustmentId, selectedAudioOverlayId, selectedPipOverlayId]);

  // ---- Audio overlay placement / drag (move) / resize (trim into source) ---------------------
  //
  // Fully local to this component (see this file's own top-of-plan Context: an audio overlay has
  // no box on the video frame, so unlike text/image, neither VideoOverlayLayer nor Dashboard ever
  // need to know about its selection/placement state at all).
  //
  // Placement mirrors VideoOverlayLayer.tsx's own isPlacingImage effect, including its context-ref
  // snapshot - onAddAudioOverlay-equivalent work here reads currentOutputTime/totalOutputDuration,
  // both of which change continuously during playback, and depending on isPlacingAudio alone (via
  // this ref) is what keeps the effect from tearing down and re-running (re-opening the file
  // dialog) while the async picker is still open - the exact "endless file-dialog" bug that
  // pattern was built to fix for images.
  // Initialized with placeholder 0s, not the real currentOutputTime/totalOutputDuration - both are
  // locals computed later in this component's own body (currentOutputTime from the clip-tracking
  // logic further down), so reading them directly here would be a genuine temporal-dead-zone
  // reference, unlike VideoOverlayLayer's own version of this pattern where the equivalent values
  // are props (available from the top of that function). The effect below - which, unlike this
  // initializer, is a closure not invoked until after the full render completes - overwrites this
  // with real values on every render, well before isPlacingAudio can ever actually flip true.
  const placeAudioContextRef = useRef({ currentOutputTime: 0, totalOutputDuration: 0 });
  useEffect(() => {
    placeAudioContextRef.current = { currentOutputTime, totalOutputDuration };
  });
  useEffect(() => {
    if (!isPlacingAudio) return;
    const { currentOutputTime, totalOutputDuration } = placeAudioContextRef.current;
    let cancelled = false;
    (async () => {
      try {
        const selected = await openFileDialog({ multiple: false, filters: [{ name: "Audio", extensions: FILE_CATEGORY_EXTENSIONS.audio }] });
        if (cancelled || !selected || Array.isArray(selected)) return; // cancelled

        const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: selected });
        const match = info.duration?.match(/[\d.]+/);
        const sourceDuration = match ? parseFloat(match[0]) : NaN;
        if (cancelled || !Number.isFinite(sourceDuration) || sourceDuration <= 0) return;

        // At the playhead - or, with the playhead at the very end, back at the start.
        const startTime = currentOutputTime < totalOutputDuration - MIN_AUDIO_START_ROOM_SEC ? currentOutputTime : 0;
        // The whole file, even past the video's end: the overhang shows dimmed on the lane (and is
        // left out of the export), and stays there to drag/trim back in - cutting it off here lost
        // the rest of the song for good.
        const endTime = startTime + sourceDuration;

        const id = editStore.addAudioOverlay(selected, sourceDuration, startTime, endTime);
        setSelectedAudioOverlayId(id);
      } catch (err) {
        console.error("Failed to add audio overlay:", err);
      } finally {
        if (!cancelled) setIsPlacingAudio(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlacingAudio]);

  const [audioOverlayDrag, setAudioOverlayDrag] = useState<null | {
    id: string;
    startClientX: number;
    startTime: number;
    duration: number;
    isDragging: boolean;
    liveStartTime: number;
  }>(null);
  const [audioOverlayResizeDrag, setAudioOverlayResizeDrag] = useState<null | { id: string; edge: "start" | "end"; startClientX: number; liveValue: number }>(null);

  const renderAudioOverlays: AudioOverlay[] = editStore.audioOverlays.map((o) => {
    if (audioOverlayResizeDrag && o.id === audioOverlayResizeDrag.id) {
      return audioOverlayResizeDrag.edge === "start" ? { ...o, startTime: audioOverlayResizeDrag.liveValue } : { ...o, endTime: audioOverlayResizeDrag.liveValue };
    }
    if (audioOverlayDrag && o.id === audioOverlayDrag.id) {
      return { ...o, startTime: audioOverlayDrag.liveStartTime, endTime: audioOverlayDrag.liveStartTime + audioOverlayDrag.duration };
    }
    return o;
  });
  const audioRows = packAudioRows(renderAudioOverlays);
  // Every piece's fades as heard (its own plus join crossfades) - drawn on its chip.
  const audioFades = joinFades(renderAudioOverlays);
  // The piece whose volume line is open for drawing - its row grows to give the line room.
  const [automationOpenId, setAutomationOpenId] = useState<string | null>(null);
  const automationRow = automationOpenId ? audioRows.rowOf.get(automationOpenId) ?? null : null;
  // How far the timeline is scrolled, while a line is open - its header's controls are kept at the
  // visible left edge with it (the chip clips its contents, so CSS sticky can't do this).
  const [trackScrollLeft, setTrackScrollLeft] = useState(0);
  useEffect(() => {
    const area = trackAreaRef.current;
    if (!automationOpenId || !area) return;
    const update = () => setTrackScrollLeft(area.scrollLeft);
    update();
    area.addEventListener("scroll", update, { passive: true });
    return () => area.removeEventListener("scroll", update);
  }, [automationOpenId]);
  // Esc, or a click anywhere off the open piece, puts the line away.
  useEffect(() => {
    if (!automationOpenId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAutomationOpenId(null);
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      // Its own panel, the mixer and the right-click menu are where the line gets worked on too.
      if (target?.closest?.("[data-audio-overlay-popover], [data-mixer-panel], [role='menu']")) return;
      const chip = target?.closest?.("[data-audio-chip]");
      if (chip?.getAttribute("data-audio-chip") !== automationOpenId) setAutomationOpenId(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [automationOpenId]);
  const audioRowHeight = (row: number) => (row === automationRow ? AUTOMATION_ROW_HEIGHT : AUDIO_ROW_HEIGHT);
  const audioRowTop = (row: number) => {
    let y = 0;
    for (let r = 0; r < row; r++) y += audioRowHeight(r);
    return y;
  };
  // The lanes run as far as the longest audio overhang, so all of it stays on screen to work with.
  const laneEndTime = Math.max(
    renderAudioOverlays.reduce((end, o) => Math.max(end, o.endTime), totalOutputDuration),
    editStore.scenes.reduce((end, sc) => Math.max(end, sc.startTime + sceneDuration(sc)), 0)
  );
  // Zoomed all the way out, the whole timeline fits on screen - however long it is (a day of audio
  // is a fraction of a pixel a second). Never tighter than MIN_PX_PER_SEC for a short one.
  const minPxPerSec = Math.min(MIN_PX_PER_SEC, (viewWidth * 0.95) / Math.max(1, laneEndTime));
  // And zoomed all the way in, still inside what a page can lay out (~33 million px) - only a timeline
  // of well over a day ever meets that.
  const maxPxPerSec = Math.max(minPxPerSec, Math.min(MAX_PX_PER_SEC, 30_000_000 / Math.max(1, laneEndTime + 60)));
  useEffect(() => {
    if (pxPerSec > maxPxPerSec) setPxPerSec(maxPxPerSec);
  }, [pxPerSec, maxPxPerSec]);

  const selectAudioOverlay = (id: string, e: React.PointerEvent) => {
    setSelectedAudioOverlayId(id);
    setAudioPopoverAnchor({ left: e.currentTarget.getBoundingClientRect().left, top: e.currentTarget.getBoundingClientRect().bottom + 6 });
  };

  // Resize's live preview reuses the exact same pure resizeAudioOverlayTime handler the eventual
  // commit calls (rather than re-deriving its own clamping math) - guarantees the chip's live size
  // during the drag can never show something the commit would then clamp back from, which would
  // otherwise read as the chip "snapping" once you let go.
  const beginAudioOverlayResizeDrag = (overlay: AudioOverlay, edge: "start" | "end") => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    selectAudioOverlay(overlay.id, e);
    setAudioOverlayResizeDrag({ id: overlay.id, edge, startClientX: e.clientX, liveValue: edge === "start" ? overlay.startTime : overlay.endTime });
  };
  const handleAudioOverlayResizeDragMove = (e: React.PointerEvent) => {
    if (!audioOverlayResizeDrag) return;
    e.stopPropagation();
    const overlay = editStore.audioOverlays.find((o) => o.id === audioOverlayResizeDrag.id);
    if (!overlay) return;
    const deltaSec = (e.clientX - audioOverlayResizeDrag.startClientX) / pxPerSec;
    const raw = snapToTargets((audioOverlayResizeDrag.edge === "start" ? overlay.startTime : overlay.endTime) + deltaSec, overlaySnapTargets, pxPerSec);
    const preview = resizeAudioOverlayTimeHandler([overlay], overlay.id, audioOverlayResizeDrag.edge, Number.POSITIVE_INFINITY, raw)[0];
    const liveValue = audioOverlayResizeDrag.edge === "start" ? preview.startTime : preview.endTime;
    setAudioOverlayResizeDrag((prev) => (prev ? { ...prev, liveValue } : prev));
  };
  const endAudioOverlayResizeDrag = () => {
    if (!audioOverlayResizeDrag) return;
    const { id, edge, liveValue } = audioOverlayResizeDrag;
    setAudioOverlayResizeDrag(null);
    editStore.resizeAudioOverlayTime(id, edge, liveValue);
  };

  const beginAudioOverlayDrag = (overlay: AudioOverlay) => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button === 2) return;
    // Razor cuts the audio right where it's clicked - the audio lane's counterpart to
    // handleRazorClipPointerDown - and selects the piece after the cut.
    if (toolMode === "razor") {
      const second = editStore.splitAudioOverlay(overlay.id, outputTimeFromClientX(e.clientX));
      if (second) {
        setSelectedAudioOverlayId(second);
        setAudioPopoverAnchor(null);
      }
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setAudioOverlayDrag({
      id: overlay.id,
      startClientX: e.clientX,
      startTime: overlay.startTime,
      duration: overlay.endTime - overlay.startTime,
      isDragging: false,
      liveStartTime: overlay.startTime,
    });
  };
  const handleAudioOverlayDragMove = (e: React.PointerEvent) => {
    if (!audioOverlayDrag) return;
    e.stopPropagation();
    const moved = Math.abs(e.clientX - audioOverlayDrag.startClientX) >= CLICK_DRAG_THRESHOLD_PX;
    const deltaSec = (e.clientX - audioOverlayDrag.startClientX) / pxPerSec;
    const raw = snapToTargets(audioOverlayDrag.startTime + deltaSec, overlaySnapTargets, pxPerSec);
    // Same rule as the store's moveAudioOverlayTime: may hang past the video's end, must start inside
    // it - with no pictures, anywhere.
    const liveStartTime = Math.max(0, editStore.clips.length === 0 ? raw : Math.min(raw, totalOutputDuration - MIN_AUDIO_START_ROOM_SEC));
    setAudioOverlayDrag((prev) => (prev ? { ...prev, isDragging: prev.isDragging || moved, liveStartTime } : prev));
  };
  const endAudioOverlayDrag = (e: React.PointerEvent) => {
    if (!audioOverlayDrag) return;
    const { id, isDragging, liveStartTime, duration } = audioOverlayDrag;
    setAudioOverlayDrag(null);
    if (isDragging) {
      editStore.moveAudioOverlayTime(id, liveStartTime);
    } else if (e.ctrlKey || e.metaKey) {
      // Ctrl-click: in or out of the selection, the rest of it kept.
      const next = audioSelection.includes(id) ? audioSelection.filter((x) => x !== id) : [...audioSelection, id];
      const primary = next.includes(selectedAudioOverlayId ?? "") ? selectedAudioOverlayId : next[next.length - 1] ?? null;
      setAudioSelection(next);
      setSelectedAudioOverlayId(primary);
      return;
    } else {
      // With its panel's playing line showing, a click on the track moves the panel's playback there
      // - for pinning down a moment heard - rather than the timeline's playhead.
      const head = readPreviewHead(id);
      const o = editStore.audioOverlays.find((a) => a.id === id);
      if (head && head.visible && o) {
        head.seek(o.trimStart + (e.clientX - e.currentTarget.getBoundingClientRect().left) / pxPerSec);
        return;
      }
    }
    selectAudioOverlay(id, e);
    // Same reasoning as endOverlayDrag/endImageOverlayDrag: bring the playhead along if it isn't
    // already inside the (possibly just-moved) overlay's own range, so selecting it from the
    // timeline is never visibly a no-op.
    if (currentOutputTime < liveStartTime || currentOutputTime >= liveStartTime + duration) {
      seekToOutputTime(liveStartTime);
    }
  };

  // Only the ticks in the drawn window (see drawWindow) - a long timeline has tens of thousands.
  const ticks = useMemo(() => {
    if (totalOutputDuration <= 0) return [];
    const result: number[] = [];
    const first = Math.max(0, Math.floor(drawWindow.from / pxPerSec / tickInterval) * tickInterval);
    const last = Math.min(laneEndTime, drawWindow.to / pxPerSec);
    for (let t = first; t <= last; t += tickInterval) result.push(t);
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laneEndTime, totalOutputDuration, tickInterval, drawWindow, pxPerSec]);

  // Which clip (by array index) is currently considered "active" for live-preview purposes - the
  // single source of truth the tracking effect below advances, and that every deliberate
  // seek (scrub, clip select) sets directly rather than letting it be *inferred* from currentTime.
  // Inferring it from "whichever clip's source range contains currentTime" is what caused
  // reordered playback to silently ignore the new order: the native <video> defaults to source
  // time 0 on load, and after a reorder that raw position can legitimately belong to some *other*
  // clip than whichever one is actually first in the new playback order.
  const activeClipIndexRef = useRef<number>(-1);
  const [activeClipIndexState, setActiveClipIndexState] = useState<number>(0);
  const setActiveClipIndex = (index: number) => {
    activeClipIndexRef.current = index;
    setActiveClipIndexState((prev) => (prev === index ? prev : index));
  };
  const lastAppliedTimeRef = useRef<number>(-1);

  // Output-timeline (assembled/preview order) pixel position -> which clip it falls into and the
  // corresponding source-video time, by walking the clip list in playback order.
  const clipAtOutputTime = (outputTime: number): { index: number; sourceTime: number } => {
    for (let i = 0; i < renderClips.length; i++) {
      const start = outputStarts[i];
      const dur = clipDurations[i]; // an OUTPUT duration - see its own doc comment
      if (outputTime <= start + dur || i === renderClips.length - 1) {
        // outputTime - start is an OUTPUT-time delta into this clip; * speed converts it to the
        // SOURCE-time delta actually needed to seek the underlying <video> (whose own currentTime
        // is always source time) - a plain 1:1 add here would seek proportionally too little into
        // a sped-up clip's own source range (too much for a slowed-down one).
        return { index: i, sourceTime: outputOffsetToSource(renderClips[i], Math.max(0, Math.min(outputTime - start, dur))) };
      }
    }
    return { index: 0, sourceTime: 0 };
  };

  const outputTimeFromClientX = (clientX: number): number => {
    const el = trackAreaRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const offsetX = clientX - rect.left + el.scrollLeft;
    return Math.max(0, Math.min(offsetX / pxPerSec, totalOutputDuration));
  };

  // A deliberate scrub/seek always knows exactly which clip it landed in, so it sets
  // activeClipIndexRef directly instead of leaving it for the tracking effect to guess.
  const seekToOutputTime = (outputTime: number, resume?: boolean) => {
    const { index, sourceTime } = clipAtOutputTime(outputTime);
    setActiveClipIndex(index);
    lastAppliedTimeRef.current = sourceTime;
    onSeek(renderClips[index].sourcePath, sourceTime, resume);
  };
  // The player's scrub bar reads and seeks the edit through here (timelineTransport.ts) - always
  // against the latest clips, and the active clip as of this very frame.
  const transportRef = useRef<{ seekToOutputTime: (t: number) => void; outputTimeNow: () => number | null }>({ seekToOutputTime: () => {}, outputTimeNow: () => null });
  transportRef.current = {
    seekToOutputTime: (t: number) => renderClips.length > 0 && seekToOutputTime(t),
    outputTimeNow: () => {
      const index = activeClipIndexRef.current;
      const clip = renderClips[index];
      const t = getPlayerTime?.();
      if (!clip || t == null) return null;
      return outputStarts[index] + sourceToOutputOffset(clip, Math.max(clip.start, Math.min(clip.end, t)));
    },
  };
  useEffect(
    () =>
      registerTimelineTransport({
        getTime: () => transportRef.current.outputTimeNow(),
        seek: (t) => transportRef.current.seekToOutputTime(t),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const scrubRafRef = useRef<number | null>(null);
  const pendingScrubClientXRef = useRef<number | null>(null);
  const scrubPointerIdRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (scrubRafRef.current !== null) cancelAnimationFrame(scrubRafRef.current);
    },
    []
  );

  // Clicking/scrubbing the ruler preserves selectedClipId so open clip popovers aren't dismissed,
  // and drag seeks coalesce to 1 per animation frame for smooth mouse/pen/touch scrubbing.
  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return; // right-click opens menus, it doesn't move the playhead
    if (e.pointerType !== "mouse") e.preventDefault();
    setFollowPlayheadMode(true);
    scrubPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failure on synthetic/touch pointers.
    }
    seekToOutputTime(outputTimeFromClientX(e.clientX));
  };
  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const activeTouchOrCaptured = scrubPointerIdRef.current === e.pointerId;
    if (!activeTouchOrCaptured && e.buttons !== 1) return;
    pendingScrubClientXRef.current = e.clientX;
    if (scrubRafRef.current === null) {
      scrubRafRef.current = requestAnimationFrame(() => {
        scrubRafRef.current = null;
        const x = pendingScrubClientXRef.current;
        pendingScrubClientXRef.current = null;
        if (x !== null) seekToOutputTime(outputTimeFromClientX(x));
      });
    }
  };
  const handleScrubPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrubPointerIdRef.current === e.pointerId) {
      scrubPointerIdRef.current = null;
    }
  };

  const handleFitToWindow = () => {
    const containerWidth = trackAreaRef.current?.clientWidth ?? 0;
    if (totalOutputDuration <= 0 || containerWidth <= 0) return;
    const usableWidth = Math.max(80, containerWidth - ADD_BUTTON_ROOM_PX);
    setPxPerSec(Math.max(minPxPerSec, Math.min(maxPxPerSec, usableWidth / totalOutputDuration)));
  };

  // Ctrl+Wheel zooms the timeline around the timestamp under the cursor.
  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;
  useEffect(() => {
    const area = trackAreaRef.current;
    if (!area) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const oldZoom = pxPerSecRef.current;
      const factor = Math.exp(-e.deltaY * 0.002);
      const nextZoom = Math.max(minPxPerSec, Math.min(maxPxPerSec, oldZoom * factor));
      if (Math.abs(nextZoom - oldZoom) < 1e-4) return;
      const rect = area.getBoundingClientRect();
      const cursorInArea = e.clientX - rect.left;
      const timeAtCursor = (area.scrollLeft + cursorInArea) / oldZoom;
      setPxPerSec(nextZoom);
      requestAnimationFrame(() => {
        if (trackAreaRef.current) {
          trackAreaRef.current.scrollLeft = Math.max(0, timeAtCursor * nextZoom - cursorInArea);
        }
      });
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, [minPxPerSec, maxPxPerSec]);

  const beginResizeDrag = (clip: Clip, index: number, handle: "start" | "end") => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (guardTrackLocked()) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedClipId(clip.id);
    // See resizeDrag's `direction`: an image clip's start handle drives its end.
    const direction: 1 | -1 = handle === "start" && isImageClipPath(clip.sourcePath) ? -1 : 1;
    const edge = direction === -1 ? "end" : handle;
    const startValue = edge === "start" ? clip.start : clip.end;
    const oppositeBound = edge === "start" ? clip.end : clip.start;
    const maxEnd = editStore.getSourceDuration(clip.sourcePath) ?? Number.POSITIVE_INFINITY;
    const speed = (clip.end - clip.start) / Math.max(1e-6, clipOutputDuration(clip));
    const clipOutputStart = outputStarts[index];
    const clipOutputEnd = clipOutputStart + clipDurations[index];
    const snapSourceTargets: { source: number; output: number }[] = [];
    if (direction === 1) {
      const candidateOutputs = [
        currentOutputTime,
        ...beatTimes,
        ...chapterMarks.map((c) => c.time),
        ...editStore.textOverlays.flatMap((o) => [o.startTime, o.endTime]),
        ...editStore.imageOverlays.flatMap((o) => [o.startTime, o.endTime]),
        ...editStore.blurOverlays.flatMap((o) => [o.startTime, o.endTime]),
        ...editStore.pipOverlays.flatMap((o) => [o.startTime, o.endTime]),
        ...editStore.audioOverlays.flatMap((o) => [o.startTime, o.endTime]),
      ];
      for (const outT of candidateOutputs) {
        if (outT > clipOutputStart + 0.01 && outT < clipOutputEnd - 0.01) {
          snapSourceTargets.push({ source: outputOffsetToSource(clip, outT - clipOutputStart), output: outT });
        }
      }
    }
    setResizeDrag({ id: clip.id, edge, startClientX: e.clientX, startValue, oppositeBound, maxEnd, liveValue: startValue, snapSourceTargets, speed, direction });
  };
  const handleResizeDragMove = (e: React.PointerEvent) => {
    if (!resizeDrag) return;
    e.stopPropagation();
    const deltaSec = ((e.clientX - resizeDrag.startClientX) / pxPerSec) * resizeDrag.speed * resizeDrag.direction;
    const unsnapped = resizeDrag.startValue + deltaSec;
    let raw = unsnapped;
    let hitOutput: number | null = null;
    if (snapEnabled && !e.altKey && resizeDrag.snapSourceTargets.length > 0) {
      const snapped = snapToTargets(
        unsnapped,
        resizeDrag.snapSourceTargets.map((t) => t.source),
        pxPerSec / resizeDrag.speed
      );
      if (snapped !== unsnapped) {
        raw = snapped;
        hitOutput = resizeDrag.snapSourceTargets.find((t) => Math.abs(t.source - snapped) < 1e-6)?.output ?? null;
      }
    }
    setSnapGuideTime(hitOutput);
    const clamped =
      resizeDrag.edge === "start"
        ? Math.max(0, Math.min(raw, resizeDrag.oppositeBound - MIN_CLIP_LENGTH))
        : Math.min(resizeDrag.maxEnd, Math.max(raw, resizeDrag.oppositeBound + MIN_CLIP_LENGTH));
    setResizeDrag((prev) => (prev ? { ...prev, liveValue: clamped } : prev));
  };
  const endResizeDrag = () => {
    if (!resizeDrag) return;
    const { id, edge, liveValue } = resizeDrag;
    setResizeDrag(null);
    setSnapGuideTime(null);
    if (toolMode === "roll") {
      editStore.rollClipEdge(id, edge, liveValue);
    } else if (toolMode === "ripple") {
      editStore.resizeClipEdge(id, edge, liveValue, true);
    } else {
      editStore.resizeClipEdge(id, edge, liveValue, syncLock);
    }
  };

  // The slot the pointer is over: insert before clip i, where i is the first clip whose midpoint sits
  // to the right of the pointer - or after the last clip (renderClips.length) past every midpoint.
  // A file dropped from the library goes straight in at that slot (insertClip). It used to stop at
  // the last index, so a file dropped after the last clip landed before it.
  const computeOverIndex = (clientX: number): number => {
    const outputPx = outputTimeFromClientX(clientX) * pxPerSec;
    for (let i = 0; i < renderClips.length; i++) {
      const midPx = (outputStarts[i] + clipDurations[i] / 2) * pxPerSec;
      if (outputPx < midPx) return i;
    }
    return renderClips.length;
  };

  const beginClipDrag = (clip: Clip, index: number) => (e: React.PointerEvent) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setClipDrag({ index, clip, startClientX: e.clientX, currentClientX: e.clientX, isDragging: false, overIndex: index });
  };

  // Razor mode's own pointerdown on a clip block - splits right where the click landed instead of
  // starting a drag/select. clipAtOutputTime (not the clip/index this specific block already knows)
  // is what handleSplit/the playhead-based split button already trust to turn a click position into
  // the right (index, sourceTime) pair - reusing it here keeps this one splitting rule instead of a
  // second, subtly different one.
  const handleRazorClipPointerDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (guardTrackLocked()) return;
    const { index, sourceTime } = clipAtOutputTime(outputTimeFromClientX(e.clientX));
    editStore.splitAt(index, sourceTime);
  };

  const handleClipPointerDown = (clip: Clip, index: number) => (e: React.PointerEvent) => {
    // Right button: the clip menu (onContextMenu) - not a drag, a razor cut or a scrub.
    if (e.button === 2) {
      e.stopPropagation();
      return;
    }
    if (toolMode === "razor") {
      handleRazorClipPointerDown(e);
      return;
    }
    if (!isPlaying) setFollowPlayheadMode(false);
    beginClipDrag(clip, index)(e);
  };
  const handleClipDragMove = (e: React.PointerEvent) => {
    if (!clipDrag) return;
    e.stopPropagation();
    if (trackLocked) return;
    const moved = Math.abs(e.clientX - clipDrag.startClientX) >= CLICK_DRAG_THRESHOLD_PX;
    setClipDrag((prev) =>
      prev ? { ...prev, currentClientX: e.clientX, isDragging: prev.isDragging || moved, overIndex: computeOverIndex(e.clientX) } : prev
    );
  };
  const endClipDrag = (e: React.PointerEvent) => {
    if (!clipDrag) return;
    const { index, clip, isDragging, overIndex } = clipDrag;
    setClipDrag(null);
    if (isDragging && toolMode === "slip") {
      const deltaOut = (e.clientX - clipDrag.startClientX) / pxPerSec;
      editStore.slipClip(clip.id, deltaOut * (clip.speed ?? 1));
      return;
    }
    if (isDragging && toolMode === "slide") {
      const deltaOut = (e.clientX - clipDrag.startClientX) / pxPerSec;
      editStore.slideClip(clip.id, deltaOut);
      return;
    }
    if (isDragging) {
      // Where every clip is on screen right now (the lifted one under the pointer, the others already
      // slid aside) - the settle animation starts from here, so nothing jumps on release.
      const visual = new Map<string, number>();
      laneClips.forEach((c, i) => visual.set(c.id, outputStarts[i] * pxPerSec + (dragPreviewShift?.get(c.id) ?? 0)));
      visual.set(clip.id, outputStarts[index] * pxPerSec + (e.clientX - clipDrag.startClientX));
      dropVisualRef.current = visual;
      if (selectedClipIds.length > 1 && selectedClipIds.includes(clip.id)) {
        editStore.reorderClips(selectedClipIds, overIndex);
      } else {
        editStore.reorderClip(index, reorderTarget(index, overIndex));
      }
    } else if (e.ctrlKey || e.metaKey) {
      // Ctrl-click toggles this clip in or out of the selection.
      setSelectedClipIds(selectedClipIds.includes(clip.id) ? selectedClipIds.filter((id) => id !== clip.id) : [...selectedClipIds, clip.id]);
      onSelectPipOverlay?.(null);
    } else if (e.shiftKey && selectedClipId) {
      // Shift-click selects the run from the last-picked clip to this one, this one last (primary).
      const anchorIndex = baseClips.findIndex((c) => c.id === selectedClipId);
      const step = index >= anchorIndex ? 1 : -1;
      const run: string[] = [];
      for (let i = anchorIndex; i !== index + step; i += step) run.push(baseClips[i].id);
      setSelectedClipIds(run);
      onSelectPipOverlay?.(null);
    } else {
      // One selection at a time across the clip and PiP lanes, so Split/Delete (which prefer a
      // selected PiP) can never act on a PiP the user has since clicked away from.
      onSelectPipOverlay?.(null);
      if (clip.sceneId) {
        // Clear clip selection before selecting the scene so the selectedClipIds -> EditorContext
        // sync effect doesn't immediately overwrite { kind: "scene" } back to { kind: "clip" }.
        setSelectedClipIds([]);
        onSelectScene?.(clip.sceneId);
        editorCtx?.setRightTab("inspector");
        if (!isPlaying) {
          const clipStart = outputStarts[index] ?? 0;
          const clipDur = clipDurations[index] ?? 0;
          seekToOutputTime(clipStart + Math.min(clipDur, 1.5) * 0.9);
        }
        return;
      }
      setSelectedClipId(clip.id);
      onSelectScene?.(null);
      // Selecting a clip only jumps the playhead to its start while playback is paused - same
      // reasoning as endPipOverlayDrag's own comment just below: yanking the playhead back to a
      // clip's start on a plain click mid-playback reads as "clicking the timeline restarts the
      // video", not as a deliberate seek.
      if (!isPlaying) {
        setActiveClipIndex(index);
        lastAppliedTimeRef.current = clip.start;
        onSeek(clip.sourcePath, clip.start);
      }
    }
  };

  // Split/Delete always act on the clip currently under the *playhead* (activeClipIndexRef),
  // never on a bare time value searched across all clips - once clips can come from different
  // files, a raw source time alone is ambiguous (two clips from different files can easily share
  // overlapping ranges), so the caller has to say which clip it means.
  //
  // Exception: a selected PiP chip takes over both - Split cuts that PiP at the playhead (if the
  // playhead is inside it) and Delete removes that PiP piece, closing the gap it leaves in its own
  // split chain (deletePipOverlayAndCloseGap). Splitting/deleting the main clip underneath a PiP
  // the user had explicitly selected was exactly the wrong-target surprise this avoids.
  const selectedPip = selectedPipOverlayId ? editStore.pipOverlays.find((o) => o.id === selectedPipOverlayId) : undefined;
  const handleSplit = () => {
    // A selected audio chip takes Split the same way a selected PiP does: cut it at the playhead,
    // keep the second piece selected (it's usually the one to keep trimming/deleting).
    if (selectedAudioOverlayId) {
      const audio = editStore.audioOverlays.find((o) => o.id === selectedAudioOverlayId);
      if (audio && currentOutputTime > audio.startTime && currentOutputTime < audio.endTime) {
        const second = editStore.splitAudioOverlay(audio.id, currentOutputTime);
        if (second) {
          setSelectedAudioOverlayId(second);
          setAudioPopoverAnchor(null);
        }
      }
      return;
    }
    if (selectedPip) {
      // Split at currentOutputTime - the PiP lane's own coordinate space - not currentTime, which
      // is the active clip's SOURCE time. Deliberately never falls through to splitting the clip:
      // with a PiP selected, a playhead outside it just means there's nothing of it to cut there.
      if (currentOutputTime > selectedPip.startTime && currentOutputTime < selectedPip.endTime) {
        editStore.splitPipOverlay(selectedPip.id, currentOutputTime);
      }
      return;
    }
    if (guardTrackLocked()) return;
    const idx = activeClipIndexRef.current;
    if (!isAudioOnly && idx >= 0 && idx < baseClips.length) editStore.splitAt(idx, currentTime);
  };
  const handleDeleteSegment = () => {
    if (selectedPip) {
      editStore.deletePipOverlay(selectedPip.id);
      onSelectPipOverlay?.(null);
      return;
    }
    if (guardTrackLocked()) return;
    if (selectedClipIds.length > 1) {
      editStore.deleteClips(selectedClipIds, syncLock);
      setSelectedClipId(null);
      return;
    }
    const selectedIndex = selectedClipId ? baseClips.findIndex((c) => c.id === selectedClipId) : -1;
    const index = selectedIndex !== -1 ? selectedIndex : activeClipIndexRef.current;
    if (isAudioOnly || index < 0 || index >= baseClips.length) return;
    editStore.deleteClipAt(index, syncLock);
    if (selectedIndex !== -1) setSelectedClipId(null);
  };

  // Delete/Backspace deletes whatever is actually selected - a text overlay takes priority over a
  // clip (an overlay chip and a clip can't be selected at the same time in this UI, but if that
  // ever changed, the overlay is the more "local" selection). Deliberately does NOT fall back to
  // handleDeleteSegment's own "nothing selected -> delete the clip at the playhead" behavior the
  // toolbar button uses - that's fine for a deliberate button click, but a bare keypress with
  // nothing selected acting on whatever the playhead happens to be sitting on would be a surprising
  // way to lose a clip. Same target.tagName/isContentEditable guard Dashboard's own arrow-key
  // navigation effect uses, so this doesn't hijack Delete/Backspace while typing anywhere (renaming
  // a file, typing in a text overlay, etc).
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      // Minimized docker (BottomDocker keeps this mounted, display:none, so docked tool panels
      // survive) - no Delete/Split/undo on a timeline nobody can see.
      if (rootRef.current && rootRef.current.offsetParent === null) return;

      // Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redoes - the two conventional redo
      // bindings, kept both since Windows apps commonly use either. Checked ahead of Delete/
      // Backspace below since they share nothing (different key, mutually exclusive on any given
      // keydown) but both live in this one listener to avoid a second document-level effect doing
      // the same target-is-typing guard. Note TextNoteEditor's own textarea already
      // stopPropagation()s every keydown (see its onKeyDown) specifically so the browser's native
      // in-field undo isn't fought over by this listener - it never even sees those events.
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === "z") {
        e.preventDefault();
        if (e.shiftKey) editStore.redo();
        else editStore.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === "y") {
        e.preventDefault();
        editStore.redo();
        return;
      }
      // Ctrl/Cmd+C copies the selected overlay or clips (Ctrl+X cuts them) - pasted at the playhead
      // with Ctrl+V (Dashboard's paste handler, timelineClipboard.ts).
      if ((e.ctrlKey || e.metaKey) && (key === "c" || key === "x")) {
        const items = emptyClipboardItems();
        const one = <T extends { id: string }>(list: T[], id: string | null) => list.filter((o) => o.id === id);
        // Whatever was selected last wins (a clip and an overlay can both be selected).
        if (lastSelectedRef.current === "clips" && selectedClipIds.length > 0) items.clips = editStore.clips.filter((c) => selectedClipIds.includes(c.id));
        else if (selectedOverlayId) items.textOverlays = one(editStore.textOverlays, selectedOverlayId);
        else if (selectedImageOverlayId) items.imageOverlays = one(editStore.imageOverlays, selectedImageOverlayId);
        else if (selectedBlurOverlayId) items.blurOverlays = one(editStore.blurOverlays, selectedBlurOverlayId);
        else if (selectedAdjustmentId) items.adjustmentLayers = one(editStore.adjustmentLayers, selectedAdjustmentId);
        else if (selectedAudioOverlayId) items.audioOverlays = one(editStore.audioOverlays, selectedAudioOverlayId);
        else if (selectedPipOverlayId) items.pipOverlays = one(editStore.pipOverlays, selectedPipOverlayId);
        else if (selectedClipIds.length > 0) items.clips = editStore.clips.filter((c) => selectedClipIds.includes(c.id));
        else return;
        e.preventDefault();
        void copyItems(items);
        if (key === "x" && items.clips.length > 0) {
          if (editStore.clips.length > selectedClipIds.length) {
            editStore.deleteClips(selectedClipIds);
            setSelectedClipIds([]);
          }
        } else if (key === "x") {
          if (selectedOverlayId) {
            editStore.deleteTextOverlay(selectedOverlayId);
            onSelectOverlay?.(null);
          } else if (selectedImageOverlayId) {
            editStore.deleteImageOverlay(selectedImageOverlayId);
            onSelectImageOverlay?.(null);
          } else if (selectedBlurOverlayId) {
            editStore.deleteBlurOverlay(selectedBlurOverlayId);
            onSelectBlurOverlay?.(null);
          } else if (selectedAdjustmentId) {
            editStore.deleteAdjustmentLayer(selectedAdjustmentId);
            onSelectAdjustment?.(null);
          } else if (selectedAudioOverlayId) {
            editStore.deleteAudioOverlay(selectedAudioOverlayId);
            setSelectedAudioOverlayId(null);
            setAudioPopoverAnchor(null);
          } else if (selectedPipOverlayId) {
            editStore.deletePipOverlay(selectedPipOverlayId);
            onSelectPipOverlay?.(null);
          } else if (items.clips.length > 0 && editStore.clips.length > selectedClipIds.length) {
            editStore.deleteClips(selectedClipIds);
            setSelectedClipIds([]);
          }
        }
        return;
      }

      // Ctrl/Cmd+D duplicates whatever overlay is currently selected - same "text takes priority
      // over image" ordering as Delete/Backspace below, for the same reason (the two can't be
      // selected at once in this UI, but if that ever changed, the more "local" selection wins).
      // preventDefault() here also stops the browser's own Ctrl+D "bookmark this page" default.
      if ((e.ctrlKey || e.metaKey) && key === "d") {
        e.preventDefault();
        if (selectedOverlayId) {
          onSelectOverlay?.(editStore.duplicateTextOverlay(selectedOverlayId));
        } else if (selectedImageOverlayId) {
          onSelectImageOverlay?.(editStore.duplicateImageOverlay(selectedImageOverlayId));
        } else if (selectedBlurOverlayId) {
          onSelectBlurOverlay?.(editStore.duplicateBlurOverlay(selectedBlurOverlayId));
        } else if (selectedAdjustmentId) {
          onSelectAdjustment?.(editStore.duplicateAdjustmentLayer(selectedAdjustmentId));
        } else if (selectedAudioOverlayId) {
          setSelectedAudioOverlayId(editStore.duplicateAudioOverlay(selectedAudioOverlayId));
          setAudioPopoverAnchor(null);
        } else if (selectedClipIds.length > 0) {
          if (guardTrackLocked()) return;
          editStore.duplicateClips(selectedClipIds);
        }
        return;
      }

      // Ctrl/Cmd+A selects every clip on the timeline (then Delete, Duplicate, Speed, Effects...
      // act on all of them); Escape clears the selection. preventDefault stops the page's own
      // select-all highlighting everything.
      if ((e.ctrlKey || e.metaKey) && key === "a") {
        if (editStore.clips.length === 0) return;
        e.preventDefault();
        onSelectOverlay?.(null);
        onSelectImageOverlay?.(null);
        onSelectBlurOverlay?.(null);
        onSelectPipOverlay?.(null);
        setSelectedAudioOverlayId(null);
        setAudioPopoverAnchor(null);
        setSelectedClipIds(editStore.clips.map((c) => c.id));
        return;
      }
      if (e.key === "Escape" && selectedClipIds.length > 1) {
        setSelectedClipIds(selectedClipId ? [selectedClipId] : []);
        return;
      }

      // Timeline Markers: M drops a color-coded marker at the playhead; Shift+M jumps to previous
      // marker; Alt+M jumps to next marker.
      if (!e.ctrlKey && !e.metaKey && key === "m") {
        e.preventDefault();
        if (e.shiftKey) {
          const prev = [...editStore.markers].reverse().find((m) => m.time < currentOutputTime - 0.05) ?? editStore.markers[editStore.markers.length - 1];
          if (prev) seekToOutputTime(prev.time);
          return;
        }
        if (e.altKey) {
          const next = editStore.markers.find((m) => m.time > currentOutputTime + 0.05) ?? editStore.markers[0];
          if (next) seekToOutputTime(next.time);
          return;
        }
        const created = editStore.addMarker(currentOutputTime, "", "sky");
        if (created) {
          const scrollRect = trackAreaRef.current?.getBoundingClientRect();
          const left = scrollRect
            ? Math.max(16, Math.min(window.innerWidth - 260, scrollRect.left + created.time * pxPerSec - (trackAreaRef.current?.scrollLeft ?? 0)))
            : Math.max(16, window.innerWidth / 2 - 120);
          const top = scrollRect ? Math.max(16, scrollRect.top - 156) : Math.max(16, window.innerHeight - 240);
          setActiveMarkerPopover({ id: created.id, left, top });
        }
        return;
      }

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          setPxPerSec((z) => Math.min(maxPxPerSec, z * 1.25));
          return;
        }
        if (e.key === "-") {
          e.preventDefault();
          setPxPerSec((z) => Math.max(minPxPerSec, z * 0.8));
          return;
        }
        // Standard NLE tool & frame-step ergonomics (Premiere / CapCut / Resolve muscle memory).
        if (key === "v") {
          e.preventDefault();
          setToolMode("select");
          return;
        }
        if (key === "c") {
          e.preventDefault();
          setToolMode("razor");
          return;
        }
        if (key === "b") {
          e.preventDefault();
          setToolMode("ripple");
          return;
        }
        if (key === "n") {
          e.preventDefault();
          setToolMode("roll");
          return;
        }
        if (key === "y") {
          e.preventDefault();
          setToolMode("slip");
          return;
        }
        if (key === "u") {
          e.preventDefault();
          setToolMode("slide");
          return;
        }
        if (key === "s") {
          e.preventDefault();
          handleSplit();
          return;
        }
        if (e.key === "," || e.key === ".") {
          e.preventDefault();
          void editorCtx?.commandBus.dispatch(
            { type: "transport.stepFrame", frames: e.key === "," ? -1 : 1 },
            "shortcut"
          );
          return;
        }
        if (key === "j" || key === "k" || key === "l") {
          e.preventDefault();
          void editorCtx?.commandBus.dispatch(
            {
              type: "transport.shuttle",
              direction: key === "j" ? "reverse" : key === "k" ? "stop" : "forward",
            },
            "shortcut"
          );
          return;
        }
      }

      if (e.key !== "Delete" && e.key !== "Backspace") return;

      if (selectedOverlayId) {
        e.preventDefault();
        editStore.deleteTextOverlay(selectedOverlayId);
        onSelectOverlay?.(null);
      } else if (selectedImageOverlayId) {
        e.preventDefault();
        editStore.deleteImageOverlay(selectedImageOverlayId);
        onSelectImageOverlay?.(null);
      } else if (selectedBlurOverlayId) {
        e.preventDefault();
        editStore.deleteBlurOverlay(selectedBlurOverlayId);
        onSelectBlurOverlay?.(null);
      } else if (selectedAdjustmentId) {
        e.preventDefault();
        editStore.deleteAdjustmentLayer(selectedAdjustmentId);
        onSelectAdjustment?.(null);
      } else if (selectedAudioOverlayId) {
        e.preventDefault();
        editStore.deleteAudioOverlay(selectedAudioOverlayId);
        setSelectedAudioOverlayId(null);
        setAudioPopoverAnchor(null);
      } else if (selectedPipOverlayId || selectedClipId) {
        e.preventDefault();
        handleDeleteSegment();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOverlayId, selectedImageOverlayId, selectedBlurOverlayId, selectedAdjustmentId, selectedAudioOverlayId, selectedPipOverlayId, selectedClipId, selectedClipIds.join(), editStore]);

  // Pressing Play after the sequence has already played through to the end needs to restart from
  // clip 0 - native <video> never auto-rewinds on .play() once it's reached "ended", it just sits
  // at the last frame, so without this a stalled-at-the-end timeline looked like Play did nothing
  // at all (because, from the player's point of view, it didn't - there was nowhere further to
  // play to). Only triggers right at the end of the *last* clip, so pausing partway through and
  // pressing Play again still resumes from wherever you paused instead of jumping back to 0.
  const handleTransportPlayClick = () => {
    const lastIndex = baseClips.length - 1;
    const last = baseClips[lastIndex];
    const atEnd = !!last && !isPlaying && activeClipIndexRef.current >= lastIndex && currentTime >= last.end - SEEK_TOLERANCE_SEC;
    if (atEnd) {
      const first = baseClips[0];
      setActiveClipIndex(0);
      lastAppliedTimeRef.current = first.start;
      onSeek(first.sourcePath, first.start);
    }
    onTogglePlay();
  };

  // Fill following the subject: the camera path (reframeAnalysis.ts - memoised, so the preview
  // and Save share one analysis).
  const exportSize = EXPORT_FORMATS.find((f) => f.value === exportFormat)?.size;
  const following = !!exportSize && exportFraming === "fill" && exportFollowSubject && !!videoPixelSize;
  const runReframe = () =>
    analyzeReframe(editStore.clips, videoPixelSize!, exportSize!, (done, total) =>
      setReframeStatus(done < total ? `Finding the subject… clip ${done + 1} of ${total}` : null)
    );

  // Shows live WYSIWYG export framing preview on the player for Fill, Fit (blur), and Fit (bars).
  const exportOptionsOpen = !!exportOptionsAnchor;
  useEffect(() => {
    if (!onReframePreviewChange) return;
    if (!exportOptionsOpen || !exportSize || !videoPixelSize) {
      onReframePreviewChange(null);
      return;
    }
    if (exportFraming !== "fill") {
      onReframePreviewChange({
        mode: exportFraming,
        targetAspect: exportSize.width / exportSize.height,
        sourceAspect: videoPixelSize.width / videoPixelSize.height,
        window: { w: 1, h: 1 },
        knots: [],
        label: `${exportFormat} · ${exportFraming === "fit-blur" ? "Fit (blurred backdrop)" : "Fit (bars)"}`,
      });
      return;
    }
    const win = fillWindow(videoPixelSize, exportSize);
    const label = `${exportFormat}${exportFollowSubject ? " · following the subject" : ""}`;
    if (!exportFollowSubject) {
      onReframePreviewChange({ mode: "fill", window: win, knots: anchorKnots(videoPixelSize, exportSize, exportAnchor), label });
      return;
    }
    let cancelled = false;
    onReframePreviewChange({ mode: "fill", window: win, knots: anchorKnots(videoPixelSize, exportSize, { x: 0.5, y: 0.5 }), label: `${exportFormat} · finding the subject…` });
    runReframe()
      .then((knots) => !cancelled && onReframePreviewChange({ mode: "fill", window: win, knots, label }))
      .catch((err) => {
        if (cancelled) return;
        setReframeStatus(`Couldn't follow the subject: ${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportOptionsOpen, exportFormat, exportFraming, exportFollowSubject, exportAnchor, videoPixelSize, editStore.clips]);
  useEffect(() => () => onReframePreviewChange?.(null), [onReframePreviewChange]);

  // Rendering overlays to pictures for the export takes a moment before the job is queued.
  const [preparingExport, setPreparingExport] = useState(false);
  const [prepExportStatus, setPrepExportStatus] = useState<string | null>(null);
  const handleSave = async () => {
    let track: [number, number, number][] | undefined;
    if (following) {
      try {
        track = (await runReframe()).map((k) => [k.t, k.x, k.y]);
      } catch (err) {
        setReframeStatus(`Couldn't follow the subject: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }
    // Rendered by the background queue (exportQueue.ts) - editing carries straight on, and the
    // exports chip shows the frame being rendered, the progress and what's left.
    setPreparingExport(true);
    setPrepExportStatus("Preparing…");
    try {
      const payload = await editStore.prepareExport(videoPixelSize, {
        quality: exportQuality,
        outputPath: customOutputPath ?? undefined,
        outputFrame: exportSize ? { ...exportSize, mode: exportFraming, anchorX: exportAnchor.x, anchorY: exportAnchor.y, track } : null,
        loudnessLufs: exportLoudness,
        onPrepProgress: (status) => setPrepExportStatus(status),
      });
      if (!payload) return;
      const format = EXPORT_FORMATS.find((f) => f.value === exportFormat);
      const detail = [format && format.size ? format.label : null, exportQuality === "high" ? "High quality" : exportQuality === "small" ? "Small file" : exportQuality === "youtube" ? "YouTube" : exportQuality === "social" ? "WhatsApp / X / Instagram" : "Standard", formatTimestamp(totalOutputDuration)].filter(Boolean).join(" · ");
      enqueueExport(payload, file.name.replace(/\.[^.]+$/, ""), detail);
    } finally {
      setPreparingExport(false);
      setPrepExportStatus(null);
    }
  };

  // Multi-Format Batch Export ("Publish Pack"): prepares and queues each selected aspect ratio
  // (16:9 YouTube, 9:16 Reels/Shorts, 1:1 X/LinkedIn, 4:5 Feed) back-to-back into the background
  // exportQueue so the user can keep editing while every platform master renders.
  const handleBatchExport = async (formats: Exclude<ExportFormat, "original">[]) => {
    if (formats.length === 0 || preparingExport) return;
    setPreparingExport(true);
    const qualityLabel =
      exportQuality === "high"
        ? "High quality"
        : exportQuality === "small"
          ? "Small file"
          : exportQuality === "youtube"
            ? "YouTube"
            : exportQuality === "social"
              ? "WhatsApp / X / Instagram"
              : "Standard";
    const baseTitle = file.name.replace(/\.[^.]+$/, "");
    const withFormatSuffix = (fullPath: string, fmt: string) => {
      const tag = fmt.replace(":", "x");
      const dot = fullPath.lastIndexOf(".");
      const sep = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"));
      return dot > sep ? `${fullPath.slice(0, dot)} - ${tag}${fullPath.slice(dot)}` : `${fullPath} - ${tag}`;
    };
    try {
      for (let i = 0; i < formats.length; i++) {
        const fmt = formats[i];
        const spec = EXPORT_FORMATS.find((f) => f.value === fmt);
        if (!spec?.size) continue;
        setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt})…`);
        let track: [number, number, number][] | undefined;
        if (exportFraming === "fill" && exportFollowSubject && videoPixelSize) {
          try {
            const knots = await analyzeReframe(editStore.clips, videoPixelSize, spec.size, (done, total) =>
              setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt}) · framing ${done + 1}/${total}`)
            );
            track = knots.map((k) => [k.t, k.x, k.y]);
          } catch {
            // Fall back to fixed anchor if subject tracking isn't available for this ratio.
          }
        }
        const payload = await editStore.prepareExport(videoPixelSize, {
          quality: exportQuality,
          outputPath: customOutputPath ? withFormatSuffix(customOutputPath, fmt) : undefined,
          outputFrame: {
            ...spec.size,
            mode: exportFraming,
            anchorX: exportAnchor.x,
            anchorY: exportAnchor.y,
            track,
          },
          loudnessLufs: exportLoudness,
          onPrepProgress: (status) => setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt}) · ${status}`),
        });
        if (!payload) continue;
        const detail = ["Publish Pack", fmt, qualityLabel, formatTimestamp(totalOutputDuration)].join(" · ");
        enqueueExport(payload, `${baseTitle} (${fmt.replace(":", "x")})`, detail);
      }
      setExportOptionsAnchor(null);
    } finally {
      setPreparingExport(false);
      setPrepExportStatus(null);
    }
  };

  // Defaults the save dialog to the same kind of name export_trimmed_video picks on its own -
  // "<name> - v1.<ext>" (export_output_path, conversion.rs; it numbers the versions in the Exports
  // folder) - the user is choosing WHERE to put it, not renaming it.
  const handleChooseExportLocation = async () => {
    const stem = file.path.replace(/\.[^./\\]+$/, "").split(/[\\/]/).pop() ?? file.name;
    // A project renders to "<name>.mp4" (see export_trimmed_video), not another project file.
    const ext = isProject ? "mp4" : file.path.split(".").pop() ?? "mp4";
    const base = stem.replace(/(\s\((edited|share-ready)\)(\s\(\d+\))?|\s-\sv\d+)+$/i, "");
    const chosen = await saveFileDialog({ defaultPath: `${base} - v1.${isProject ? "mp4" : ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (chosen) setCustomOutputPath(chosen);
  };

  // Extracts the selected clip's own audio (trim + speed + noise reduction, same fields
  // export_trimmed_video would apply to this clip, via extract_clip_audio - conversion.rs) to a
  // standalone file the user picks via a native save dialog. Track-level mute/volume folds into a
  // single `volume` the same way effective_video_volume does for the whole-timeline export, since
  // a clip has no volume of its own.
  const handleExtractAudio = async (format: "mp3" | "wav" | "aac") => {
    if (!selectedClip) return;
    const stem = selectedClip.sourcePath.replace(/\.[^./\\]+$/, "").split(/[\\/]/).pop() ?? "audio";
    const chosen = await saveFileDialog({ defaultPath: `${stem} - audio.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!chosen) return;
    setIsExtractingAudio(true);
    try {
      await invoke("extract_clip_audio", {
        sourcePath: selectedClip.sourcePath,
        start: selectedClip.start,
        end: selectedClip.end,
        speed: selectedClip.speed ?? 1,
        noiseReduction: selectedClip.noiseReduction ?? null,
        audioCleanup: selectedClip.audioCleanup ?? null,
        volume: editStore.videoAudioMuted ? 0 : editStore.videoAudioVolume,
        outputFormat: format,
        outputPath: chosen,
      });
      setExtractAudioAnchor(null);
    } catch (err) {
      window.alert(`Failed to extract audio: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsExtractingAudio(false);
    }
  };

  // Right-click on a piece of audio: its menu, and saving it as a file of its own - just the part
  // on the timeline, with its volume, fades and effects, as it sounds there (no ducking: that
  // depends on the rest of the timeline).
  const [audioMenu, setAudioMenu] = useState<{ id: string; anchor: { left: number; top: number } } | null>(null);
  // The audio panel opened from the right-click menu's noise entry - with its noise section open.
  const [audioNoiseFocus, setAudioNoiseFocus] = useState<string | null>(null);
  const menuAudio = audioMenu ? editStore.audioOverlays.find((o) => o.id === audioMenu.id) ?? null : null;
  const handleSaveAudioAs = async (overlay: AudioOverlay, format: AudioSaveFormat) => {
    const stem = (overlay.label ?? overlay.library?.title ?? fileStem(overlay.src)).replace(/[\\/:*?"<>|]/g, "-");
    const chosen = await saveFileDialog({ defaultPath: `${stem}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!chosen) return;
    const name = chosen.split(/[\\/]/).pop() ?? chosen;
    // The chip under the timeline says it's saving, then that it's saved (or why not).
    setBusyMessage({ text: `Saving ${name}…` });
    try {
      await invoke("extract_clip_audio", {
        sourcePath: overlay.src,
        start: overlay.trimStart,
        end: overlay.trimStart + (overlay.endTime - overlay.startTime),
        speed: 1,
        noiseReduction: overlay.noiseReduction ?? null,
        audioCleanup: overlay.audioCleanup ?? null,
        volume: overlay.muted ? 0 : overlay.volume,
        outputFormat: format,
        outputPath: chosen,
        // Its fades as heard - its own, and the edge fades its cuts get (audioJoins.ts).
        fadeIn: pieceFades.get(overlay.id)?.fadeIn || null,
        fadeOut: pieceFades.get(overlay.id)?.fadeOut || null,
        fx: fxForExport(overlay.fx),
      });
      const done = `Saved ${name}`;
      setBusyMessage({ text: done });
      window.setTimeout(() => setBusyMessage((m) => (m?.text === done ? null : m)), 3500);
    } catch (err) {
      console.error("Failed to save audio:", err);
      setBusyMessage({ text: `Couldn't save ${name}: ${err instanceof Error ? err.message : String(err)}`, error: true });
      window.setTimeout(() => setBusyMessage(null), 6000);
    }
  };

  // Detach-audio popover's own facts, fetched each time it opens: how many audio streams the
  // selected clip's source really has, and which (if any) Demucs engine is installed.
  const [detachStreamCount, setDetachStreamCount] = useState<number | null>(null);
  const [separationEngine, setSeparationEngine] = useState<SeparationEngineStatus | undefined>(undefined);
  const [detachStatus, setDetachStatus] = useState<string | null>(null);
  // Backend command that cancels whichever long step is running (engine download or separation);
  // null when nothing cancellable is in flight. Drives the popover's Cancel button.
  const [activeCancelCommand, setActiveCancelCommand] = useState<"cancel_separation_engine_download" | "cancel_voice_music_separation" | null>(null);
  useEffect(() => {
    if (!extractAudioAnchor || !selectedClip) return;
    let cancelled = false;
    setDetachStreamCount(null);
    setSeparationEngine(undefined);
    invoke<unknown[]>("probe_audio_streams", { sourcePath: selectedClip.sourcePath })
      .then((streams) => !cancelled && setDetachStreamCount(streams.length))
      .catch(() => !cancelled && setDetachStreamCount(1));
    invoke<SeparationEngineStatus>("get_separation_engine")
      .then((status) => !cancelled && setSeparationEngine(status))
      .catch(() => !cancelled && setSeparationEngine({ installed: null, downloadBytes: null }));
    return () => {
      cancelled = true;
    };
    // Re-probe only when the popover opens or points at a different source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extractAudioAnchor !== null, selectedClip?.sourcePath]);

  // Detach audio: renders every clip's own audio (trim/speed/noise reduction applied, so each
  // file's length matches that clip's output duration exactly) into the app cache, lays the
  // results on the audio lane at that clip's output position, and mutes the video track - one undo
  // step (detachVideoAudio). Two modes:
  //  - "streams": one file per audio stream the source actually has (probe_audio_streams), so a
  //    multi-track file comes apart into its real tracks; a single-track file gives one row.
  //  - "voice-music": the clip's mixed audio is extracted, then split by Demucs
  //    (separate_voice_music) into "Voice" and "Music" rows.
  // Clips whose source has no audio are skipped. Placement is a snapshot: reordering clips
  // afterwards does not drag their detached audio along.
  const handleDetachAudio = async (mode: DetachMode) => {
    const clips = editStore.clips;
    if (clips.length === 0) return;
    setIsExtractingAudio(true);
    try {
      // First "Voice and music" use: fetch the engine (download_separation_engine, audio_tracks.rs)
      // before touching the timeline. The popover's button already reads "Download engine (~N MB)
      // and detach", so clicking it is the consent - no second confirm dialog.
      if (mode === "voice-music" && !separationEngine?.installed) {
        setActiveCancelCommand("cancel_separation_engine_download");
        setDetachStatus("Downloading AI audio engine…");
        const unlisten = await listen<{ downloaded: number; total: number }>("separation-engine-download", (e) => {
          const { downloaded, total } = e.payload;
          const pct = total > 0 ? Math.floor((downloaded / total) * 100) : 0;
          setDetachStatus(`Downloading AI audio engine… ${pct}% (${Math.round(downloaded / 1_000_000)} of ${Math.round(total / 1_000_000)} MB)`);
        });
        try {
          const installed = await invoke<string>("download_separation_engine");
          setSeparationEngine((prev) => ({ installed, downloadBytes: prev?.downloadBytes ?? null }));
        } finally {
          unlisten();
          setActiveCancelCommand(null);
        }
      }
      const dir = await join(await appCacheDir(), "detached-audio");
      const tracks: { src: string; sourceDuration: number; startTime: number; endTime: number; label?: string }[] = [];
      const streamsBySource = new Map<string, { index: number; language?: string | null; title?: string | null }[]>();
      let outputStart = 0;
      for (let ci = 0; ci < clips.length; ci++) {
        const clip = clips[ci];
        const clipDuration = clipOutputDuration(clip);
        const startTime = outputStart;
        outputStart += clipDuration;
        // A still image clip has no audio to detach - it just leaves silence on the new track.
        if (clipDuration < MIN_OVERLAY_DURATION || isImageClipPath(clip.sourcePath)) continue;
        const clipOf = clips.length > 1 ? ` (clip ${ci + 1} of ${clips.length})` : "";

        let streams = streamsBySource.get(clip.sourcePath);
        if (!streams) {
          streams = await invoke<{ index: number; language?: string | null; title?: string | null }[]>("probe_audio_streams", { sourcePath: clip.sourcePath }).catch(() => [{ index: 0 }]);
          streamsBySource.set(clip.sourcePath, streams);
        }
        if (streams.length === 0) continue;

        // Extracting a long clip takes a while - its progress and time left shown under `label`.
        const extract = async (streamIndex: number | null, label: string) => {
          const outputPath = await join(dir, `${crypto.randomUUID()}.wav`);
          setDetachStatus(`${label}…`);
          const stopProgress = await listenJobProgress({ conversionOf: clip.sourcePath }, (p) => setDetachStatus(`${label}… ${describeProgress(p)}`));
          await invoke("extract_clip_audio", {
            sourcePath: clip.sourcePath,
            start: clip.start,
            end: clip.end,
            speed: clip.speed ?? 1,
            noiseReduction: clip.noiseReduction ?? null,
            audioCleanup: clip.audioCleanup ?? null,
            volume: editStore.videoAudioVolume,
            outputFormat: "wav",
            outputPath,
            streamIndex,
          }).finally(stopProgress);
          return outputPath;
        };
        const place = (src: string, label?: string) => tracks.push({ src, sourceDuration: clipDuration, startTime, endTime: startTime + clipDuration, label });

        if (mode === "streams") {
          for (const stream of streams) {
            const src = await extract(streams.length > 1 ? stream.index : null, `Extracting track ${stream.index + 1} of ${streams.length}${clipOf}`);
            const name = stream.title || (stream.language ? `Track ${stream.index + 1} · ${stream.language}` : `Track ${stream.index + 1}`);
            place(src, streams.length > 1 ? name : undefined);
          }
        } else {
          const mixed = await extract(null, `Extracting audio${clipOf}`);
          // On a laptop CPU this runs several times slower than real time, so show the engine's
          // own progress and allow Cancel rather than a bare spinner.
          const separatingLabel = `Separating voice and music${clipOf}`;
          setDetachStatus(`${separatingLabel}… starting`);
          setActiveCancelCommand("cancel_voice_music_separation");
          const eta = etaTracker();
          const unlisten = await listen<{ percent: number }>("separation-progress", (e) => {
            const fraction = e.payload.percent / 100;
            setDetachStatus(`${separatingLabel}… ${describeProgress({ fraction, secondsLeft: eta(fraction) })}`);
          });
          let stems: { voicePath: string; musicPath: string };
          try {
            stems = await invoke<{ voicePath: string; musicPath: string }>("separate_voice_music", { inputPath: mixed, outputDir: dir });
          } finally {
            unlisten();
            setActiveCancelCommand(null);
          }
          place(stems.voicePath, "Voice");
          place(stems.musicPath, "Music");
        }
      }
      if (tracks.length === 0) {
        window.alert("This video has no audio to detach.");
        return;
      }
      editStore.detachVideoAudio(tracks);
      setExtractAudioAnchor(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "SEPARATION_DOWNLOAD_CANCELLED" || message === "SEPARATION_CANCELLED") return;
      window.alert(
        message === "SEPARATION_ENGINE_MISSING"
          ? "Voice/music separation needs Demucs, which isn't installed. Install it with \"pip install demucs\" and try again."
          : `Failed to detach audio: ${message}`
      );
    } finally {
      setIsExtractingAudio(false);
      setDetachStatus(null);
    }
  };

  // Scans the selected clip's own source file for dead air (detect_silence, conversion.rs), then
  // opens SilenceDetectionPopover to show what it found - nothing is actually cut until the user
  // clicks "Remove" there. Ranges come back in the SOURCE file's own absolute time (detect_silence
  // analyzes the whole file, not just this clip's trim window - see its own doc comment), so
  // trimSilenceForClip does its own intersection against the clip's current [start,end) rather than
  // trusting these as already scoped to it.
  const handleDetectSilence = async () => {
    if (!selectedClip) return;
    const rect = silenceButtonRef.current?.getBoundingClientRect() ?? clipMenuButtonRef.current?.getBoundingClientRect();
    setSilenceAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 140, top: 120 });
    setSilenceState({ status: "loading" });
    try {
      const allRanges = await invoke<{ start: number; end: number }[]>("detect_silence", { inputPath: selectedClip.sourcePath });
      const withinClip = allRanges.filter((r) => r.end > selectedClip.start && r.start < selectedClip.end);
      setSilenceState(withinClip.length > 0 ? { status: "results", ranges: withinClip } : { status: "empty" });
    } catch (err) {
      setSilenceState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };
  const handleRemoveSilence = () => {
    if (!selectedClip || silenceState.status !== "results") return;
    editStore.trimSilenceForClip(selectedClip.id, silenceState.ranges);
    setSilenceAnchor(null);
  };

  const runSmartCutScan = async (mode: SmartCutMode, param: number) => {
    if (!selectedClip) return;
    const rect = clipMenuButtonRef.current?.getBoundingClientRect();
    setSmartCutAnchor((prev) => prev ?? (rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 140, top: 120 }));
    setSmartCutState({ status: "loading", mode, param });
    try {
      if (mode === "freeze") {
        const allRanges = await invoke<{ start: number; end: number }[]>("detect_frozen_segments", {
          inputPath: selectedClip.sourcePath,
          minDuration: param,
        });
        const withinClip = allRanges.filter((r) => r.end > selectedClip.start && r.start < selectedClip.end);
        setSmartCutState(
          withinClip.length > 0
            ? { status: "freeze-results", mode: "freeze", param, ranges: withinClip }
            : { status: "empty", mode: "freeze", param }
        );
      } else {
        const allCuts = await invoke<number[]>("detect_scene_cuts", {
          inputPath: selectedClip.sourcePath,
          threshold: param,
        });
        const withinClip = allCuts.filter((t) => t > selectedClip.start + 0.15 && t < selectedClip.end - 0.15);
        setSmartCutState(
          withinClip.length > 0
            ? { status: "scene-results", mode: "scenes", param, cuts: withinClip }
            : { status: "empty", mode: "scenes", param }
        );
      }
    } catch (err) {
      setSmartCutState({
        status: "error",
        mode,
        param,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleApplySmartCut = () => {
    if (!selectedClip) return;
    if (smartCutState.status === "freeze-results") {
      editStore.trimSilenceForClip(selectedClip.id, smartCutState.ranges);
      setSmartCutAnchor(null);
    } else if (smartCutState.status === "scene-results") {
      editStore.splitClipAtTimes(selectedClip.id, smartCutState.cuts);
      setSmartCutAnchor(null);
    }
  };

  // Reads back whatever click_tracker.rs recorded for the selected clip's own source file (see
  // load_click_sidecar, recording.rs) - None means that recording was never made with "Track
  // clicks" on, not an error. ClickEvent's own fields (conversion.rs) arrive as elapsedSecs -
  // seconds since the hook was installed, which lines up with this clip's own SOURCE time (both
  // are "seconds from the start of the recording") as long as this clip's sourcePath is still the
  // original recording the sidecar belongs to.
  const handleDetectAutoZoom = async () => {
    if (!selectedClip) return;
    const rect = autoZoomButtonRef.current?.getBoundingClientRect() ?? clipMenuButtonRef.current?.getBoundingClientRect();
    setAutoZoomAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 140, top: 120 });
    setAutoZoomState({ status: "loading" });
    try {
      const json = await invoke<string | null>("load_click_sidecar", { videoPath: selectedClip.sourcePath });
      if (!json) {
        setAutoZoomState({ status: "empty", reason: "no-sidecar" });
        return;
      }
      const allClicks: { elapsedSecs: number; xFraction: number; yFraction: number }[] = JSON.parse(json);
      const withinClip = allClicks
        .filter((c) => c.elapsedSecs > selectedClip.start && c.elapsedSecs < selectedClip.end)
        .map((c) => ({ time: c.elapsedSecs, x: c.xFraction, y: c.yFraction }));
      setAutoZoomState(withinClip.length > 0 ? { status: "results", clicks: withinClip } : { status: "empty", reason: "no-clicks-in-range" });
    } catch (err) {
      setAutoZoomState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };
  const handleApplyAutoZoom = () => {
    if (!selectedClip || autoZoomState.status !== "results") return;
    editStore.applyAutoZoomAtClicks(selectedClip.id, autoZoomState.clicks);
    setAutoZoomAnchor(null);
  };

  // Reads back get_webcam_sidecar_path + load_view_switch_sidecar (recording.rs) for the selected
  // clip's own source file - both None/empty is normal (no separate_webcam_capture, or the toggle
  // was simply never used), not an error. clipOutputStart comes straight from the ambient
  // outputStarts/clipDurations this component already computes for every clip on the timeline
  // (see their own doc comment above) - buildViewSwitchOverlays needs it to place the resulting
  // PipOverlays in OUTPUT-timeline coordinates rather than this clip's own source-time ones.
  const handleDetectViewSwitch = async () => {
    if (!selectedClip) return;
    const rect = viewSwitchButtonRef.current?.getBoundingClientRect() ?? clipMenuButtonRef.current?.getBoundingClientRect();
    setViewSwitchAnchor(rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 140, top: 120 });
    setViewSwitchState({ status: "loading" });
    try {
      const webcamPath = await invoke<string | null>("get_webcam_sidecar_path", { videoPath: selectedClip.sourcePath });
      if (!webcamPath) {
        setViewSwitchState({ status: "empty", reason: "no-webcam-file" });
        return;
      }
      const json = await invoke<string | null>("load_view_switch_sidecar", { videoPath: selectedClip.sourcePath });
      if (!json) {
        setViewSwitchState({ status: "empty", reason: "no-sidecar" });
        return;
      }
      const events: ViewSwitchEvent[] = JSON.parse(json).map((e: { elapsedSecs: number; mode: string }) => ({
        time: e.elapsedSecs,
        mode: e.mode,
      }));
      const clipIndex = renderClips.findIndex((c) => c.id === selectedClip.id);
      const clipOutputStart = clipIndex >= 0 ? outputStarts[clipIndex] : 0;
      const overlays = buildViewSwitchOverlays(events, selectedClip.start, selectedClip.end, clipOutputStart, selectedClip.speed, webcamPath);
      if (overlays.length === 0) {
        setViewSwitchState({ status: "empty", reason: "no-switches-in-range" });
        return;
      }
      viewSwitchDataRef.current = { events, webcamPath, clipOutputStart };
      setViewSwitchState({ status: "results", intervalCount: overlays.length });
    } catch (err) {
      setViewSwitchState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  };
  const handleApplyViewSwitch = () => {
    if (!selectedClip || viewSwitchState.status !== "results" || !viewSwitchDataRef.current) return;
    const { events, webcamPath, clipOutputStart } = viewSwitchDataRef.current;
    editStore.applyViewSwitchOverlays(selectedClip.id, events, webcamPath, clipOutputStart);
    setViewSwitchAnchor(null);
  };

  // Drag-in: a file dropped on the track, from either the Briefcast sidebar (draggingLibraryFile,
  // native HTML5 onDrop right below - reliable here since this drag never leaves the webview) or
  // Explorer (pendingTimelineInsert, routed here by Dashboard once its cursor-position polling
  // confirms the drop landed on this track - see pendingTimelineInsert's own doc comment).
  const handleTrackDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault(); // required for onDrop to fire at all
  };
  const handleTrackDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (draggingLibraryFile) {
      void editStore.insertClipAt(draggingLibraryFile.path, computeOverIndex(e.clientX));
    }
  };

  useEffect(() => {
    if (!pendingTimelineInsert) return;
    const { paths, clientX } = pendingTimelineInsert;
    const index = computeOverIndex(clientX);
    (async () => {
      for (const path of paths) {
        // eslint-disable-next-line no-await-in-loop
        await editStore.insertClipAt(path, index);
      }
      onTimelineInsertHandled();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTimelineInsert]);

  // Keeps main-player playback synchronized with the timeline's edited clip sequence (bootstrap,
  // clip-to-clip advancement, 60fps boundary rAF, stop-at-end, and play-from-end restart).
  useTimelinePlaybackSync({
    filePath: file.path,
    isProject,
    editLoading: editStore.loading,
    baseClips,
    editClips: editStore.clips,
    renderClipsCount: renderClips.length,
    currentTime,
    isPlaying,
    activeClipIndexRef,
    lastAppliedTimeRef,
    setActiveClipIndex,
    onSeek,
    onTogglePlay,
    onPausePlayer,
    getPlayerTime,
    seekToOutputTime,
  });

  const commitRename = async () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== baseName(file.name)) await onRename(file, trimmed);
    setRenamingInline(false);
  };

  const handleShowInFolder = () => {
    invoke("open_file_from_directory", { filepath: file.path }).catch((error) =>
      console.error("Failed to reveal file:", error)
    );
  };

  // Reliable fallback to dragging a clip in - a native file picker, unaffected by any of the
  // drag-and-drop fragility (in-page vs. cross-window, WebView2/Tauri interception, etc.) that
  // draggingLibraryFile/pendingTimelineInsert above have to work around. Inserts right after
  // whichever clip is currently under the playhead, same insertion point a drop at the playhead
  // would produce.
  // `atEnd` appends instead (the "+" after the last clip).
  // `atIndex` puts them at that exact slot instead (the clip menu's Insert clip > Before/After).
  const handleInsertClipViaPicker = async (atEnd = false, atIndex?: number) => {
    const selected = await openFileDialog({
      multiple: true,
      filters: [
        { name: "Videos and images", extensions: [...MEDIA_VIDEO_EXTENSIONS, ...IMAGE_CLIP_EXTENSIONS] },
      ],
    });
    if (!selected) return; // cancelled
    const paths = Array.isArray(selected) ? selected : [selected];
    // An empty timeline has no active clip - append; otherwise insert after the one on screen, in
    // the order picked.
    let insertIndex =
      atIndex ?? (atEnd ? editStore.clips.length : editStore.clips.length === 0 ? 0 : Math.max(0, activeClipIndexRef.current + 1));
    for (const path of paths) {
      // eslint-disable-next-line no-await-in-loop
      await editStore.insertClipAt(path, insertIndex);
      insertIndex += 1;
    }
  };

  // ---- Clip menu (right-click a clip) & clip viewer ------------------------------------------
  // The clips a rendered merge is working on (clip menu > Merge) - they show a spinner at each break
  // point between them, with a Cancel under it, until the render finishes.
  const [mergingIds, setMergingIds] = useState<string[] | null>(null);
  // Break points are at the start of every merging clip after the first one in timeline order.
  const firstMergingIndex = mergingIds ? editStore.clips.findIndex((c) => mergingIds.includes(c.id)) : -1;
  const [clipMenu, setClipMenu] = useState<{ clipId: string; anchor: { left: number; top: number } } | null>(null);
  const [viewerClipId, setViewerClipId] = useState<string | null>(null);
  // Selects the clip too (without moving the playhead, so "Split at playhead" still means the
  // playhead's spot), which is what "All effects…" then opens against.
  const openClipMenu = (clip: Clip) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (clip.sceneId) {
      const sc = renderScenes.find((s) => s.id === clip.sceneId);
      if (sc) {
        const idx = baseClips.findIndex((c) => c.id === clip.id);
        setSelectedClipIds([clip.id]);
        onSelectScene?.(sc.id);
        openTimelineContextMenu(
          {
            kind: "scene",
            scene: sc,
            clipId: clip.id,
            clipIndex: idx >= 0 ? idx : undefined,
            clipCount: baseClips.length,
            startSec: idx >= 0 ? (outputStarts[idx] ?? sc.startTime) : sc.startTime,
          },
          { left: e.clientX, top: e.clientY }
        );
        return;
      }
    }
    // Right-clicking inside a multi-selection keeps it, so the menu's Duplicate/Delete cover it all.
    if (!selectedClipIds.includes(clip.id)) setSelectedClipId(clip.id);
    setTimelineContextMenu(null);
    setClipMenu({ clipId: clip.id, anchor: { left: e.clientX, top: e.clientY } });
  };
  const menuClipIndex = clipMenu ? editStore.clips.findIndex((c) => c.id === clipMenu.clipId) : -1;
  const menuClip = menuClipIndex >= 0 ? editStore.clips[menuClipIndex] : null;
  // The selection the menu's Duplicate/Delete act on - just the clicked clip unless it's part of one.
  const menuSelection = menuClip && selectedClipIds.includes(menuClip.id) ? selectedClipIds : menuClip ? [menuClip.id] : [];
  // The playhead's source time, if it's inside `clip` right now.
  const playheadInClip = (clip: Clip): number | null => {
    const active = baseClips[activeClipIndexRef.current];
    return active?.id === clip.id && currentTime > clip.start && currentTime < clip.end ? currentTime : null;
  };
  const moveClip = (index: number, target: ClipMoveTarget) => {
    const last = editStore.clips.length - 1;
    const to = target === "earlier" ? index - 1 : target === "later" ? index + 1 : target === "start" ? 0 : last;
    editStore.reorderClip(index, Math.max(0, Math.min(last, to)));
  };
  const handleSaveClipAs = async (clip: Clip, index: number) => {
    const stem = clip.sourcePath.replace(/\.[^./\\]+$/, "").split(/[\\/]/).pop() ?? "clip";
    const chosen = await saveFileDialog({ defaultPath: `${stem} - clip ${index + 1}.mp4`, filters: [{ name: "MP4", extensions: ["mp4"] }] });
    if (!chosen) return;
    const result = await editStore.exportClip(clip.id, nativePixelSize, chosen);
    if (result) onExported(result.path, result.name);
  };
  const handleViewClip = (clip: Clip) => {
    if (isPlaying) onTogglePlay(); // one thing playing at a time
    setViewerClipId(clip.id);
  };
  const handleReplaceClip = async (clipId: string) => {
    const selected = await openFileDialog({
      multiple: false,
      filters: [{ name: "Videos and images", extensions: [...MEDIA_VIDEO_EXTENSIONS, ...IMAGE_CLIP_EXTENSIONS] }],
    });
    if (!selected || Array.isArray(selected)) return; // cancelled
    await editStore.replaceClipSource(clipId, selected);
  };
  const viewerIndex = viewerClipId ? editStore.clips.findIndex((c) => c.id === viewerClipId) : -1;
  // A clip action that renders media first (freeze frame, reverse): shows what's happening on the
  // track while it runs, and the reason if it fails.
  const [busyMessage, setBusyMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const runBusy = (text: string, task: () => Promise<void>) => {
    setBusyMessage({ text });
    task()
      .then(() => setBusyMessage(null))
      .catch((err) => {
        console.error(text, err);
        setBusyMessage({ text: String(err), error: true });
        window.setTimeout(() => setBusyMessage(null), 6000);
      });
  };

  // Unified panel opener + timeline command handlers registered on EditorCommandBus.
  // Keeps every UI trigger (MenuBar, Toolbar, Ctrl+K, Shortcuts) AND Phase B AI/MCP
  // commands flowing through one strongly typed contract.
  const openEditorPanelRef = useRef<(panel: EditorPanelId, payload?: Record<string, unknown>) => boolean>(() => false);
  openEditorPanelRef.current = (panel: EditorPanelId, payload?: Record<string, unknown>): boolean => {
    const fallbackAnchor = (el?: HTMLElement | null, fallbackOffset = 140): PopoverAnchor => {
      const rect = el?.getBoundingClientRect();
      return rect
        ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }
        : { left: window.innerWidth / 2 - fallbackOffset, top: 120 };
    };
    switch (panel) {
      case "auto-zoom":
        void handleDetectAutoZoom();
        return true;
      case "silence":
        void handleDetectSilence();
        return true;
      case "view-switch":
        void handleDetectViewSwitch();
        return true;
      case "music": {
        const requestedTab = payload?.tab;
        const nextTab: MusicLibraryInitialTab =
          requestedTab === "online" ||
          requestedTab === "sfx" ||
          requestedTab === "record" ||
          requestedTab === "ai"
            ? requestedTab
            : "music";
        openMusicPanel(nextTab);
        return true;
      }
      case "ai-voice":
        openMusicPanel("ai");
        return true;
      case "voice-record":
        openMusicPanel("record");
        return true;
      case "shorts":
        if (captionSourcePaths.length > 0 && editStore.editState) {
          setShortsOpen(true);
          return true;
        }
        return false;
      case "captions":
        setCaptionsAnchor(fallbackAnchor(captionsButtonRef.current, 120));
        return true;
      case "transcript":
        setTranscriptAnchor(fallbackAnchor(transcriptButtonRef.current ?? toolsMenuButtonRef.current, 140));
        return true;
      case "chapters":
        setChaptersAnchor(fallbackAnchor(addMenuButtonRef.current, 140));
        return true;
      case "screen-style":
        setScreenStyleAnchor(fallbackAnchor(screenStyleButtonRef.current ?? toolsMenuButtonRef.current, 160));
        return true;
      case "elements":
        setElementsAnchor(fallbackAnchor(elementsButtonRef.current ?? addMenuButtonRef.current, 150));
        return true;
      case "split-screen":
        setSplitAnchor(fallbackAnchor(splitButtonRef.current ?? addMenuButtonRef.current, 180));
        return true;
      case "canvas":
        setCanvasAnchor(fallbackAnchor(toolsMenuButtonRef.current, 160));
        return true;
      case "highlight-intro":
        setIntroAnchor(fallbackAnchor(addMenuButtonRef.current, 160));
        return true;
      case "snapshots":
        setSnapshotsAnchor(fallbackAnchor(toolsMenuButtonRef.current, 160));
        return true;
      case "mixer":
        openMixer(null);
        return true;
      case "sound-pro":
        setSoundProAnchor(fallbackAnchor(toolsMenuButtonRef.current, 160));
        return true;
      case "studio-polish":
        setStudioPolishAnchor(fallbackAnchor(toolsMenuButtonRef.current, 160));
        return true;
      case "speed": {
        const targetClipId = selectedClipId ?? editStore.clips[activeClipIndexRef.current]?.id ?? editStore.clips[0]?.id ?? null;
        if (!targetClipId) return false;
        if (!selectedClipId) setSelectedClipId(targetClipId);
        setSpeedPopoverAnchor(fallbackAnchor(clipMenuButtonRef.current, 160));
        return true;
      }
      case "noise": {
        const targetClipId = selectedClipId ?? editStore.clips[activeClipIndexRef.current]?.id ?? editStore.clips[0]?.id ?? null;
        if (!targetClipId) return false;
        if (!selectedClipId) setSelectedClipId(targetClipId);
        setNoiseReductionPopoverAnchor(fallbackAnchor(clipMenuButtonRef.current, 160));
        return true;
      }
      case "extract-audio": {
        const targetClipId = selectedClipId ?? editStore.clips[activeClipIndexRef.current]?.id ?? editStore.clips[0]?.id ?? null;
        if (!targetClipId) return false;
        if (!selectedClipId) setSelectedClipId(targetClipId);
        setExtractAudioAnchor(fallbackAnchor(clipMenuButtonRef.current, 160));
        return true;
      }
      case "export-options":
        setExportOptionsAnchor(fallbackAnchor(toolsMenuButtonRef.current, 180));
        return true;
      case "effects": {
        const targetClipId = selectedClipId ?? editStore.clips[activeClipIndexRef.current]?.id ?? editStore.clips[0]?.id ?? null;
        if (!targetClipId) return false;
        if (!selectedClipId) setSelectedClipId(targetClipId);
        setEffectsPopoverAnchor(fallbackAnchor(effectsButtonRef.current ?? clipMenuButtonRef.current, 160));
        return true;
      }
      default:
        return false;
    }
  };

  const timelineCmdRef = useRef({
    split: () => {},
    del: (_clipIds?: string[]) => ({ ok: true } as { ok: boolean; data?: unknown; error?: string }),
    duplicate: (_clipIds?: string[]) => ({ ok: true } as { ok: boolean; data?: unknown; error?: string }),
    selectAll: () => {},
    flipHorizontal: (_clipId?: string) => ({ ok: true } as { ok: boolean; data?: unknown; error?: string }),
    insertFromPicker: () => {},
    openContextMenu: (_clipId: string, _left: number, _top: number) =>
      ({ ok: true } as { ok: boolean; data?: unknown; error?: string }),
    addScene: () => {},
    exportProject: () => {},
  });
  timelineCmdRef.current = {
    split: () => handleSplit(),
    del: (clipIds?: string[]) => {
      if (clipIds && clipIds.length > 0) {
        if (guardTrackLocked()) return { ok: false, error: "Track is locked" };
        editStore.deleteClips(clipIds, syncLock);
        return { ok: true, data: { deleted: clipIds.length } };
      }
      handleDeleteSegment();
      return { ok: true };
    },
    duplicate: (clipIds?: string[]) => {
      if (guardTrackLocked()) return { ok: false, error: "Track is locked" };
      if (clipIds && clipIds.length > 0) {
        if (clipIds.length > 1) editStore.duplicateClips(clipIds);
        else editStore.duplicateClip(clipIds[0]);
        return { ok: true, data: { duplicated: clipIds.length } };
      }
      const targetClip = selectedClip ?? editStore.clips[activeClipIndexRef.current] ?? null;
      if (selectedClipIds.length > 1) {
        editStore.duplicateClips(selectedClipIds);
      } else if (targetClip) {
        editStore.duplicateClip(targetClip.id);
      }
      return { ok: true };
    },
    selectAll: () => setSelectedClipIds(editStore.clips.map((c) => c.id)),
    flipHorizontal: (clipId?: string) => {
      const targetClip = clipId
        ? editStore.clips.find((c) => c.id === clipId) ?? null
        : selectedClip ?? editStore.clips[activeClipIndexRef.current] ?? null;
      if (!targetClip) return { ok: false, error: "No clip found to flip" };
      if (!selectedClipId) setSelectedClipId(targetClip.id);
      editStore.updateClipsEffects([targetClip.id], { flipHorizontal: !targetClip.flipHorizontal });
      return { ok: true, data: { clipId: targetClip.id, flipHorizontal: !targetClip.flipHorizontal } };
    },
    insertFromPicker: () => void handleInsertClipViaPicker(),
    openContextMenu: (clipId: string, left: number, top: number) => {
      const target = editStore.clips.find((c) => c.id === clipId);
      if (!target) return { ok: false, error: `Clip "${clipId}" not found` };
      if (!selectedClipIds.includes(target.id)) setSelectedClipId(target.id);
      setClipMenu({ clipId: target.id, anchor: { left, top } });
      return { ok: true, data: { clipId: target.id } };
    },
    addScene: () => void addScene(),
    exportProject: () => {
      const canExportEdit = isProject
        ? editStore.clips.length > 0 || isAudioOnly
        : editStore.canUndo || (editStore.editState ? hasVideoEdits(editStore.editState, file.path) : false);
      if (canExportEdit && !preparingExport) {
        void handleSave();
      }
    },
  };

  useEffect(() => {
    const bus = editorCtx?.commandBus;
    if (!bus) return;
    return bus.registerMany({
      "clip.split": () => {
        timelineCmdRef.current.split();
        return { ok: true };
      },
      "clip.delete": (cmd) => timelineCmdRef.current.del(cmd.clipIds),
      "clip.duplicate": (cmd) => timelineCmdRef.current.duplicate(cmd.clipIds),
      "selection.selectAllClips": () => {
        timelineCmdRef.current.selectAll();
        return { ok: true };
      },
      "clip.flipHorizontal": (cmd) => timelineCmdRef.current.flipHorizontal(cmd.clipId),
      "clip.insertFromPicker": () => {
        timelineCmdRef.current.insertFromPicker();
        return { ok: true };
      },
      "clip.openContextMenu": (cmd) =>
        timelineCmdRef.current.openContextMenu(cmd.clipId, cmd.left, cmd.top),
      "overlay.addScene": () => {
        timelineCmdRef.current.addScene();
        return { ok: true };
      },
      "project.export": () => {
        timelineCmdRef.current.exportProject();
        return { ok: true };
      },
      "panel.open": (cmd) => {
        const opened = openEditorPanelRef.current(cmd.panel, cmd.payload);
        return opened ? { ok: true } : { ok: false, error: `Panel "${cmd.panel}" could not be opened` };
      },
    });
  }, [editorCtx?.commandBus]);

  // Backward-compatible bridge for any external caller dispatching legacy `briefcast:video-tool-trigger`.
  useEffect(() => {
    const onEditorAction = (e: Event) => {
      const tool = (e as CustomEvent<{ tool: string }>).detail?.tool;
      if (!tool) return;
      const cmd = legacyToolToCommand(tool);
      if (cmd && editorCtx?.commandBus) {
        void editorCtx.commandBus.dispatch(cmd, "ui");
      }
    };
    window.addEventListener("briefcast:video-tool-trigger", onEditorAction);
    return () => window.removeEventListener("briefcast:video-tool-trigger", onEditorAction);
  }, [editorCtx?.commandBus]);

  // Playhead position on the (output/assembled) ruler - maps currentTime (a raw source
  // timestamp) via whichever clip is currently tracked as active (activeClipIndexRef, clamped
  // into range in case clips changed shape since it was last set). Also the "current output
  // time" text overlays are time-gated against - factored out under its own name (rather than
  // just feeding playheadLeft) so it can be reported upward via onOutputTimeChange too.
  const activeIndexForDisplay = Math.min(Math.max(activeClipIndexState, 0), renderClips.length - 1);
  // Read at unmount (leftAtByFile) - the player may be gone by then, so not asked live.
  const outputTimeAtRenderRef = useRef(0);
  const currentOutputTime =
    renderClips.length > 0
      ? outputStarts[activeIndexForDisplay] +
        Math.max(
          0,
          Math.min(
            // (currentTime - clip.start) is a SOURCE-time delta (currentTime is the underlying
            // <video>'s own currentTime) - divide by speed to convert it into the OUTPUT-time
            // delta clipDurations[...] (now itself an output duration, see its own doc comment)
            // is expressed in, or a sped-up clip's own playhead position would read as running
            // past its output duration long before source playback actually finishes.
            sourceToOutputOffset(renderClips[activeIndexForDisplay], currentTime),
            clipDurations[activeIndexForDisplay]
          )
        )
      : 0;
  const playheadLeft = currentOutputTime * pxPerSec;
  outputTimeAtRenderRef.current = currentOutputTime;

  const activeSequenceTarget = useMemo(
    () =>
      resolveActiveSequenceTarget({
        clips: baseClips,
        selectedClipIds,
        selectedSceneId,
        currentOutputTime,
        outputStarts,
        clipDurations,
        scenes: renderScenes,
        fallbackFileName: file.name.replace(/\.briefvideo$/i, ""),
        preferPlayhead: isPlaying || followPlayheadMode,
      }),
    [baseClips, selectedClipIds, selectedSceneId, currentOutputTime, outputStarts, clipDurations, renderScenes, file.name, isPlaying, followPlayheadMode]
  );

  const declusteredSceneEntries = useMemo(() => {
    const entries: { scene: StageScene; startSec: number }[] = [];
    const inlineIds = new Set<string>();
    for (let i = 0; i < baseClips.length; i++) {
      const sid = baseClips[i].sceneId;
      if (!sid) continue;
      const sc = renderScenes.find((s) => s.id === sid);
      if (!sc) continue;
      inlineIds.add(sc.id);
      entries.push({ scene: sc, startSec: outputStarts[i] ?? sc.startTime });
    }
    for (const sc of renderScenes) {
      if (!inlineIds.has(sc.id)) {
        entries.push({ scene: sc, startSec: sc.startTime });
      }
    }
    return entries;
  }, [baseClips, renderScenes, outputStarts]);

  const handleSelectStageElementFromTimeline = useCallback(
    (scene: StageScene, elementId: string, additive: boolean, seekToSecOrFlag?: number | boolean) => {
      const switchingScene = selectedSceneId !== scene.id;
      const inlineClip = baseClips.find((c) => c.sceneId === scene.id);
      if (inlineClip) setSelectedClipIds([inlineClip.id]);
      if (switchingScene) onSelectScene?.(scene.id);
      editorCtx?.setRightTab("inspector");

      const applySelection = () => {
        if (!editorCtx) return;
        if (additive && !switchingScene) editorCtx.toggleSceneElementId(elementId);
        else editorCtx.setSelectedSceneElementIds([elementId]);
      };
      if (switchingScene) {
        // StageLayer clears selectedElementIds in useEffect([selectedSceneId]); re-apply right after.
        window.setTimeout(applySelection, 0);
      } else {
        applySelection();
      }

      if (typeof seekToSecOrFlag === "number" && Number.isFinite(seekToSecOrFlag)) {
        seekToOutputTime(Math.max(0, seekToSecOrFlag));
      } else if (seekToSecOrFlag === true) {
        const entry = declusteredSceneEntries.find((e) => e.scene.id === scene.id);
        const baseStart = entry?.startSec ?? scene.startTime;
        const localRest = beatRestTime(scene, 0) - scene.startTime;
        seekToOutputTime(Math.max(0, baseStart + localRest));
      }
    },
    [selectedSceneId, baseClips, onSelectScene, editorCtx, declusteredSceneEntries, seekToOutputTime]
  );

  const handleToggleStageElementVisible = useCallback(
    (scene: StageScene, beatIndex: number, elementId: string, nextVisible: boolean) => {
      editStore.updateScene(scene.id, (s) => setElementProps(s, beatIndex, elementId, { visible: nextVisible }));
    },
    [editStore]
  );

  const handleToggleStageElementLocked = useCallback(
    (scene: StageScene, elementId: string) => {
      editStore.updateScene(scene.id, (s) => ({
        ...s,
        elements: s.elements.map((el) => (el.id === elementId ? { ...el, locked: !el.locked } : el)),
      }));
    },
    [editStore]
  );

  const handleSelectDeclusteredBeat = useCallback(
    (scene: StageScene, beatIndex: number, sceneStartSec: number) => {
      const inlineClip = baseClips.find((c) => c.sceneId === scene.id);
      if (inlineClip) setSelectedClipIds([inlineClip.id]);
      onSelectScene?.(scene.id);
      editorCtx?.setRightTab("inspector");
      const restLocal = beatRestTime(scene, beatIndex) - scene.startTime;
      seekToOutputTime(Math.max(0, sceneStartSec + restLocal));
    },
    [baseClips, onSelectScene, editorCtx, seekToOutputTime]
  );

  const handleSelectDeclusteredSceneOnly = useCallback(
    (scene: StageScene, seekToSec?: number) => {
      const inlineClip = baseClips.find((c) => c.sceneId === scene.id);
      if (inlineClip) setSelectedClipIds([inlineClip.id]);
      onSelectScene?.(scene.id);
      editorCtx?.setRightTab("inspector");
      if (typeof seekToSec === "number" && Number.isFinite(seekToSec)) {
        seekToOutputTime(Math.max(0, seekToSec));
      }
    },
    [baseClips, onSelectScene, editorCtx, seekToOutputTime]
  );

  const [timelineContextMenu, setTimelineContextMenu] = useState<{
    target: TimelineContextTarget;
    anchor: PopoverAnchor;
  } | null>(null);

  const openTimelineContextMenu = useCallback(
    (target: TimelineContextTarget, anchor: PopoverAnchor) => {
      setClipMenu(null);
      setBlurChipMenu(null);
      setTimelineContextMenu({ target, anchor });
    },
    []
  );

  const handleReplaceStageElementWithImage = useCallback(
    async (scene: StageScene, element: StageElement) => {
      const picked = await openFileDialog({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      const entry = declusteredSceneEntries.find((e) => e.scene.id === scene.id);
      const local = Math.max(0, outputTimeAtRenderRef.current - (entry?.startSec ?? scene.startTime));
      const activeBeat = beatIndexAt(scene, local);
      editStore.updateScene(scene.id, (s) => replaceElementWithImage(s, element.id, activeBeat, picked));
    },
    [editStore, declusteredSceneEntries]
  );

  const hasNextSceneFor = useCallback(
    (sceneId: string) => {
      const idx = declusteredSceneEntries.findIndex((e) => e.scene.id === sceneId);
      return idx >= 0 && idx + 1 < declusteredSceneEntries.length;
    },
    [declusteredSceneEntries]
  );

  const handleMatchCutToNextScene = useCallback(
    (sceneId: string, elementId: string) => {
      const idx = declusteredSceneEntries.findIndex((e) => e.scene.id === sceneId);
      if (idx < 0 || idx + 1 >= declusteredSceneEntries.length) return;
      const prevSc = declusteredSceneEntries[idx].scene;
      const nextEntry = declusteredSceneEntries[idx + 1];
      const linked = createMatchCutLink(prevSc, elementId, nextEntry.scene);
      if (!linked.matchCutId) return;
      editStore.updateScene(prevSc.id, () => linked.prevScene);
      editStore.updateScene(nextEntry.scene.id, () => linked.nextScene);
      onSelectScene?.(nextEntry.scene.id);
      setFollowPlayheadMode(false);
      seekToOutputTime(Math.max(0, nextEntry.startSec + 0.08));
      setBusyMessage({ text: "Match-Cut linked into next scene — element morphs smoothly across the cut." });
      window.setTimeout(
        () => setBusyMessage((prev) => (prev?.text.startsWith("Match-Cut linked") ? null : prev)),
        3000
      );
    },
    [declusteredSceneEntries, editStore, onSelectScene, seekToOutputTime]
  );

  const paceReport = useMemo(() => {
    if (!showPaceHeatmap || totalOutputDuration <= 0.1) return null;
    return analyzeTimelinePace({
      clips: baseClips,
      outputStarts,
      clipDurations,
      scenes: renderScenes,
      textOverlays: renderOverlays,
      imageOverlays: renderImageOverlays,
      blurOverlays: renderBlurOverlays,
      adjustmentLayers: renderAdjustmentLayers,
      pipOverlays: renderPipOverlays,
      totalDuration: totalOutputDuration,
    });
  }, [
    showPaceHeatmap,
    totalOutputDuration,
    baseClips,
    outputStarts,
    clipDurations,
    renderScenes,
    renderOverlays,
    renderImageOverlays,
    renderBlurOverlays,
    renderAdjustmentLayers,
    renderPipOverlays,
  ]);

  const handleResizeDeclusteredBeatHold = useCallback(
    (sceneId: string, beatIndex: number, nextHoldSec: number) => {
      editStore.updateScene(sceneId, (s) => setBeatHold(s, beatIndex, nextHoldSec));
    },
    [editStore]
  );

  const handleScrubDeclusteredElementDelay = useCallback(
    (sceneId: string, elementId: string, nextDelaySec: number) => {
      editStore.updateScene(sceneId, (s) => ({
        ...s,
        elements: s.elements.map((el) =>
          el.id === elementId ? { ...el, delay: nextDelaySec > 0 ? nextDelaySec : undefined } : el
        ),
      }));
    },
    [editStore]
  );

  const handleTightenPace = useCallback(() => {
    if (!paceReport || paceReport.slowZones.length === 0) return;
    const targetSceneIds = new Set(
      paceReport.slowZones.map((z) => z.sceneId).filter((id): id is string => Boolean(id))
    );
    let tightened = 0;
    for (const sid of targetSceneIds) {
      const sc = renderScenes.find((s) => s.id === sid);
      if (!sc) continue;
      const updated = tightenSceneSlowBeats(sc, paceReport.slowZones);
      if (updated !== sc) {
        editStore.updateScene(sid, () => updated);
        tightened++;
      }
    }
    if (tightened > 0) {
      setBusyMessage({ text: `Tightened slow holds across ${tightened} scene${tightened === 1 ? "" : "s"} (Ctrl+Z to undo).` });
      window.setTimeout(
        () => setBusyMessage((prev) => (prev?.text.startsWith("Tightened slow holds") ? null : prev)),
        2800
      );
    }
  }, [paceReport, renderScenes, editStore]);

  const effectiveAutoMaxHeight = declusterSceneTracks && declusteredSceneEntries.length > 0
    ? Math.max(TRACK_AUTO_MAX_PX, Math.min(380, viewportHeight - PLAYER_MIN_PX - 160))
    : TRACK_AUTO_MAX_PX;
  const timelineAreaHeightStyle: React.CSSProperties =
    trackHeight === null
      ? { minHeight: TRACK_MIN_PX, maxHeight: effectiveAutoMaxHeight }
      : { height: Math.max(TRACK_MIN_PX, Math.min(trackHeight, viewportHeight - PLAYER_MIN_PX - 160)) };
  useEffect(
    () => () => {
      leftAtByFile.set(file.path, { outputTime: outputTimeAtRenderRef.current, playerAt: getResumeTime(file.path) });
    },
    [file.path]
  );

  // Picking a transition, motion or effect plays it straight away on the selected clip - the
  // moment around the cut for a transition, the clip's opening for the rest - then stops, so
  // what was picked is seen without reaching for Play. Only discrete picks (a slider's drag
  // would replay on every step); playing or pausing by hand drops it.
  const previewEndRef = useRef<number | null>(null);
  const previewRestAtRef = useRef<number | null>(null);
  const previewSafetyRef = useRef<number | null>(null);
  const previewOwnsPlayRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const stopPickPreview = useCallback(() => {
    previewEndRef.current = null;
    previewRestAtRef.current = null;
    if (previewSafetyRef.current) window.clearTimeout(previewSafetyRef.current);
    previewSafetyRef.current = null;
  }, []);
  const playPickPreview = (from: number, to: number, restAt?: number) => {
    stopPickPreview();
    previewEndRef.current = to;
    previewRestAtRef.current = restAt ?? null;
    previewOwnsPlayRef.current = true;
    seekToOutputTime(Math.max(0, from), true);
    // A safety stop, in case the playhead's reports stall (a slow clip switch).
    previewSafetyRef.current = window.setTimeout(() => {
      const rest = previewRestAtRef.current;
      if (previewEndRef.current !== null && isPlayingRef.current) onTogglePlay();
      stopPickPreview();
      if (rest !== null) seekToOutputTime(rest, false);
    }, (to - from) * 1000 + 3000);
  };
  useEffect(() => {
    const end = previewEndRef.current;
    if (end === null) return;
    if (isPlaying && currentOutputTime >= end) {
      const rest = previewRestAtRef.current;
      stopPickPreview();
      onTogglePlay();
      if (rest !== null) seekToOutputTime(rest, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentOutputTime]);
  useEffect(() => {
    // Our own play just landed - from here on, a pause (by hand, or the clip ending) ends the preview.
    if (isPlaying) previewOwnsPlayRef.current = false;
    else if (!previewOwnsPlayRef.current) stopPickPreview();
  }, [isPlaying, stopPickPreview]);
  useEffect(() => stopPickPreview, [stopPickPreview]);
  // Switches sound on every cut on (or changes it) - turning it on plays the first few cuts, so the
  // switch is heard at once.
  const setCutSounds = (patch: Partial<CutSounds> | null) => {
    const turningOn = patch !== null && !editStore.cutSounds;
    editStore.setCutSounds(patch);
    if (!turningOn) return;
    const first = cutSoundCues(editStore.clips, editStore.edgeTransitions, { ...DEFAULT_CUT_SOUNDS, ...patch })[0];
    if (first) playPickPreview(Math.max(0, first.at - 1), Math.min(totalOutputDuration, first.at + 2.5));
  };
  // Sets the video's intro / outro; a newly picked one plays straight away, as a cut's does.
  const setEdgeTransition = (edge: TransitionEdge, transition: ClipTransitionIn | null) => {
    const isNew = !!transition && transition.type !== editStore.edgeTransitions[edge]?.type;
    editStore.setEdgeTransition(edge, transition);
    if (!isNew || !transition) return;
    const total = totalOutputDuration;
    const windows = edgeTransitionWindows({ ...editStore.edgeTransitions, [edge]: transition }, total);
    if (edge === "intro") playPickPreview(0, Math.min(total, (windows.intro ?? 0) + 0.8));
    else playPickPreview(Math.max(0, total - (windows.outro ?? 0) - 0.8), total);
  };
  const previewPick = (clipIndex: number, patch: StoreClipPatch) => {
    const clip = renderClips[clipIndex];
    if (!clip) return;
    const start = outputStarts[clipIndex] ?? 0;
    const length = clipDurations[clipIndex] ?? 0;
    const newTransition = patch.transitionIn !== undefined && patch.transitionIn?.type !== clip.transitionIn?.type;
    if (newTransition && patch.transitionIn && clipIndex > 0) {
      const lead = Math.min(0.8, (clipDurations[clipIndex - 1] ?? 0) * 0.6);
      playPickPreview(start - lead, Math.min(start + length, start + patch.transitionIn.duration + 0.6));
      return;
    }
    const newMotion = patch.kenBurns !== undefined && patch.kenBurns?.preset !== clip.kenBurns?.preset;
    const newEffect = patch.fx !== undefined && patch.fx?.kind !== clip.fx?.kind;
    if ((newMotion && patch.kenBurns) || (newEffect && patch.fx)) {
      const isIntroFx = newEffect && (patch.fx?.kind === "focus" || patch.fx?.kind === "colorin");
      const restAt = isIntroFx ? start + Math.min(0.2, length * 0.25) : undefined;
      playPickPreview(start, start + Math.min(length, 2.5), restAt);
      return;
    }
    // If paused and editing a clip that isn't currently on screen (or adjusting an intro effect's
    // strength past its intro window), move the playhead into the edited clip so the change shows live.
    if (!isPlayingRef.current) {
      const isIntroSlider = patch.fx && (patch.fx.kind === "focus" || patch.fx.kind === "colorin");
      if (activeClipIndexRef.current !== clipIndex) {
        seekToOutputTime(start + (isIntroSlider ? Math.min(0.2, length * 0.25) : 0), false);
      } else if (isIntroSlider && currentOutputTime - start > 0.6) {
        seekToOutputTime(start + Math.min(0.2, length * 0.25), false);
      }
    }
  };

  // Snap landmarks for every overlay drag/resize handler above (they're all defined earlier in
  // this component but close over this by reference, same forward-reference pattern
  // currentOutputTime's own consumers above already rely on) - the playhead plus every clip's own
  // boundary, deduped isn't needed since snapToTargets just takes whichever is nearest regardless
  // of duplicates.
  // Music beats too (beat sync), so text, images and cuts can be dropped right on the beat.
  const beatTimes = useMemo(() => beatOutputTimes(editStore.audioOverlays), [editStore.audioOverlays]);

  const handleSnapSceneToMusic = useCallback(
    (sceneId: string) => {
      const entry = declusteredSceneEntries.find((e) => e.scene.id === sceneId);
      if (!entry || beatTimes.length < 2) return;
      const res = snapSceneBeatsToMusic(entry.scene, entry.startSec, beatTimes);
      if (res.snappedCount > 0) {
        editStore.updateScene(sceneId, () => res.scene);
        setBusyMessage({
          text: `Snapped ${res.snappedCount} beat${res.snappedCount === 1 ? "" : "s"} to music downbeats (Ctrl+Z to undo).`,
        });
      } else {
        setBusyMessage({ text: "Scene beats are already aligned with nearby musical beats." });
      }
      window.setTimeout(
        () => setBusyMessage((prev) => (prev?.text.includes("beat") ? null : prev)),
        2600
      );
    },
    [declusteredSceneEntries, beatTimes, editStore]
  );

  const handleToggleAudioReactivePulse = useCallback(
    (sceneId: string) => {
      const entry = declusteredSceneEntries.find((e) => e.scene.id === sceneId);
      if (!entry || beatTimes.length < 2) return;
      const res = toggleAudioReactivePulse(entry.scene, entry.startSec, beatTimes);
      editStore.updateScene(sceneId, () => res.scene);
      setBusyMessage({
        text: res.enabled
          ? `Audio-Reactive Pulse enabled (${res.beatCount} music hits synced).`
          : "Audio-Reactive Pulse disabled.",
      });
      window.setTimeout(
        () => setBusyMessage((prev) => (prev?.text.includes("Audio-Reactive") ? null : prev)),
        2600
      );
    },
    [declusteredSceneEntries, beatTimes, editStore]
  );
  const chapterMarks = useMemo(() => outputChapters(editStore.clips, editStore.chapters), [editStore.clips, editStore.chapters]);
  const overlaySnapTargets = [currentOutputTime, ...outputStarts, ...outputStarts.map((s, i) => s + clipDurations[i]), ...beatTimes, ...chapterMarks.map((c) => c.time)];

  useEffect(() => {
    onOutputTimeChange?.(currentOutputTime);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentOutputTime]);

  // Reports the ACTIVE clip's own color/Ken Burns fields upward - only recomputes when the active
  // clip's identity or its own effect fields actually change (not every tick, unlike
  // currentOutputTime above), since color/Ken Burns preview is driven off video.currentTime
  // directly by VideoPlayer's own rAF loop, not by React state per frame.
  const activeClip = renderClips[activeIndexForDisplay] as Clip | undefined;
  useEffect(() => {
    onActiveClipChange?.(
      activeClip
        ? {
            id: activeClip.id,
            sourceStart: activeClip.start,
            sourceEnd: activeClip.end,
            colorFilter: activeClip.colorFilter,
            grade: activeClip.grade,
            kenBurns: activeClip.kenBurns,
            keyframes: activeClip.keyframes,
            crop: activeClip.crop,
            flipHorizontal: activeClip.flipHorizontal,
            speed: activeClip.speed,
            speedRamp: activeClip.speedRamp,
            noiseReduction: activeClip.noiseReduction,
            audioCleanup: activeClip.audioCleanup,
            muted: activeClip.muted,
            sourcePath: activeClip.sourcePath,
            frame: videoPixelSize ?? undefined,
          }
        : null
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoPixelSize?.width, videoPixelSize?.height, activeClip?.id, activeClip?.start, activeClip?.end, activeClip?.colorFilter, activeClip?.grade, activeClip?.kenBurns, activeClip?.crop, activeClip?.flipHorizontal, activeClip?.speed, activeClip?.speedRamp, activeClip?.noiseReduction, activeClip?.audioCleanup, activeClip?.muted, activeClip?.sourcePath]);
  // Leaving the editor takes the timeline's framing with it - otherwise the player keeps fitting
  // whatever it shows next into this file's frame (a wide film shrunk into a tall recording's frame).
  useEffect(() => () => onActiveClipChange?.(null), [onActiveClipChange]);

  // Keeps every audio overlay's hidden <audio> element in lockstep with the main player: paused
  // whenever the playhead is outside its own [startTime,endTime) range (overlaysActiveAt, same
  // gating text/image overlays already use for visibility), otherwise playing/paused to match
  // isPlaying with its own currentTime hard-set only on a real discontinuity (a scrub/seek, or
  // more than ~150ms of drift) - letting the browser's own playback clock advance it the rest of
  // the time avoids fighting/stuttering it every frame the way resetting currentTime continuously
  // would. Volume applies both the overlay's own level and a linear fade in/out envelope.
  //
  // Measured against the player's exact time (getExactOutputTime), not currentOutputTime: that one
  // comes from a ~4Hz timeupdate and reaches here only after a full re-render, by which point the
  // audio has played on - the gap alone used to exceed the old 0.15s threshold, so every tick
  // re-seeked the audio, which is what made detached audio skip and stutter. While playing, small
  // drift is left alone (a seek is far more audible than 0.3s of slip); paused or after a scrub
  // it's snapped exactly. Also re-checked a few times a second while playing, independent of renders.
  // ---- Music library + ducking ----------------------------------------------------------------
  // Where a library track lands (the playhead - or, with it at the very end, the start; same rule
  // as a file) and what the library's "Suggested for this video" goes on.
  const musicPlaceAt = currentOutputTime < totalOutputDuration - MIN_AUDIO_START_ROOM_SEC ? currentOutputTime : 0;
  const musicContext = useMemo<VideoContext>(() => {
    const imageClips = editStore.clips.filter((c) => isImageClipPath(c.sourcePath)).length;
    const hasSpeech =
      (!editStore.videoAudioMuted && editStore.clips.some((c) => !c.muted && !isImageClipPath(c.sourcePath))) || editStore.audioOverlays.some((o) => isSpeechOverlay(o) && !o.muted);
    return { videoDuration: totalOutputDuration, hasSpeech, isMontage: editStore.clips.length > 0 && imageClips / editStore.clips.length >= 0.5 };
  }, [editStore.clips, editStore.videoAudioMuted, editStore.audioOverlays, totalOutputDuration]);

  // Speech on the output timeline, for ducked tracks - only worked out once something is ducked.
  // The per-file scans are cached (musicDucking.ts), so re-running this after an edit is cheap.
  const anyDucked = editStore.audioOverlays.some(isDucked);
  const speechRangesRef = useRef<TimeRange[]>([]);
  // The same, to draw (DuckShade) - and each ducked channel's duck gain right now, as the sync below
  // last set it (the mixer's ducking meter reads this).
  const [speechRanges, setSpeechRanges] = useState<TimeRange[]>([]);
  const duckNowRef = useRef(new Map<string, number>());
  useEffect(() => {
    if (!anyDucked) return;
    let cancelled = false;
    computeSpeechTimeline({ clips: editStore.clips, videoAudioMuted: editStore.videoAudioMuted, audioOverlays: editStore.audioOverlays }).then((r) => {
      if (cancelled) return;
      speechRangesRef.current = r;
      setSpeechRanges(r);
    });
    return () => {
      cancelled = true;
    };
  }, [anyDucked, editStore.clips, editStore.videoAudioMuted, editStore.audioOverlays]);

  // Every cut's sound and when it plays (cutSounds.ts) - preview, timeline dots and mixer strip.
  const cutCues = useMemo(
    () => cutSoundCues(editStore.clips, editStore.edgeTransitions, editStore.cutSounds ?? undefined),
    [editStore.clips, editStore.edgeTransitions, editStore.cutSounds]
  );
  // Built-in SFX attached to Stage scene beats (stageSounds.ts) - played alongside cut sounds.
  const stageCues = useMemo(() => stageSoundCues(editStore.scenes), [editStore.scenes]);
  const allSoundCues = useMemo(() => {
    const cutActive =
      !!editStore.cutSounds?.on &&
      !editStore.cutSounds.muted &&
      !silencedBySolo(mixerSession, CUT_SOUNDS_CHANNEL);
    const merged: CutCue[] = [];
    if (cutActive) merged.push(...cutCues);
    if (stageCues.length > 0) merged.push(...stageCues);
    return merged.sort((a, b) => a.start - b.start);
  }, [cutCues, stageCues, editStore.cutSounds, mixerSession]);

  // Every piece's fades as played: its own, plus a crossfade where pieces of one track overlap and a
  // click-proof edge fade where one is cut mid-sound (audioJoins.ts) - the export's, exactly.
  const pieceFades = useMemo(() => joinFades(editStore.audioOverlays), [editStore.audioOverlays]);

  // A library song missing from disk (app data cleared, project opened on another machine) is
  // fetched again - checked once per overlay per session, which is just a file-exists test.
  const restoreCheckedRef = useRef(new Set<string>());
  useEffect(() => {
    for (const o of editStore.audioOverlays) {
      const key = `${o.id}|${o.src}`;
      if (!o.library || restoreCheckedRef.current.has(key)) continue;
      restoreCheckedRef.current.add(key);
      restoreMusicTrack(o.library.trackId, o.src)
        .then((path) => path && path !== o.src && editStore.updateAudioOverlayContent(o.id, { src: path }))
        .catch((err) => console.warn("Couldn't restore library track", o.library?.title, err));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editStore.audioOverlays]);

  const syncAudioOverlaysRef = useRef<() => void>(() => {});
  const audioSeekAtRef = useRef<Map<string, number>>(new Map());
  syncAudioOverlaysRef.current = () => {
    const now = (isPlaying ? getExactOutputTime?.() : null) ?? currentOutputTime;
    const activeIds = new Set(overlaysActiveAt(editStore.audioOverlays, now).map((o) => o.id));
    const duckNow = new Map<string, number>();
    duckNowRef.current = duckNow;
    editStore.audioOverlays.forEach((o) => {
      const audio = audioElementsRef.current.get(o.id);
      if (!audio) return;
      if (!activeIds.has(o.id)) {
        if (!audio.paused) audio.pause();
        return;
      }
      const desiredTime = o.trimStart + (now - o.startTime);
      const signedDrift = audio.currentTime - desiredTime; // > 0 means audio is ahead of video
      const drift = Math.abs(signedDrift);
      const settling = audio.seeking || performance.now() - (audioSeekAtRef.current.get(o.id) ?? 0) < AUDIO_SEEK_SETTLE_MS;
      if (isPlaying && !audio.paused) {
        // Only hard-seek on a genuine jump/scrub (> 0.85s). For normal WebView2/MP3 buffer drift
        // (0.08s..0.85s), gently nudge playbackRate (±4%) so audio glides back into sync with ZERO
        // audible skips or rebuffer stutters.
        const hardSeekThreshold = Math.max(0.85, AUDIO_DRIFT_TOLERANCE_SEC * 2.5);
        if (drift > hardSeekThreshold && (!settling || drift > AUDIO_JUMP_SEC)) {
          audio.playbackRate = 1;
          audio.currentTime = desiredTime;
          audioSeekAtRef.current.set(o.id, performance.now());
        } else if (!settling && drift > 0.08) {
          const nudge = Math.min(0.04, drift * 0.12);
          const targetRate = signedDrift > 0 ? 1 - nudge : 1 + nudge;
          if (Math.abs(audio.playbackRate - targetRate) > 0.005) audio.playbackRate = targetRate;
        } else if (audio.playbackRate !== 1 && drift < 0.04) {
          audio.playbackRate = 1;
        }
      } else {
        if (audio.playbackRate !== 1) audio.playbackRate = 1;
        if (drift > 0.05 && (!settling || drift > AUDIO_JUMP_SEC)) {
          audio.currentTime = desiredTime;
          audioSeekAtRef.current.set(o.id, performance.now());
        }
      }
      if (isPlaying && !transportPausedNowRef.current && audio.paused) {
        audio.play().catch((err) => console.error("Audio overlay failed to play:", o.src, err));
      }
      if ((!isPlaying || transportPausedNowRef.current) && !audio.paused) audio.pause();

      const envelope = fadeLevel(pieceFades.get(o.id) ?? NO_FADES, now - o.startTime, o.endTime - o.startTime);
      const duck = isDucked(o) ? duckGainAt(speechRangesRef.current, now, o.duckLevel ?? DEFAULT_DUCK_LEVEL) : 1;
      if (isDucked(o)) duckNow.set(audioChannelKey(o), Math.min(duckNow.get(audioChannelKey(o)) ?? 1, duck));
      const session = getMixerSession();
      const soloOff = silencedBySolo(session, audioChannelKey(o));
      const automated = hasAutomation(o);
      const base = o.muted || soloOff || isTimelineMuted() ? 0 : o.volume * Math.max(0, Math.min(1, envelope)) * duck;
      // Its mixer effects - the element is routed through them once it has any, automation (whose
      // boosts and smooth ramps need a Web Audio gain), or the mixer's meters (or an audio-only
      // project's visualizer, mixerAnalyser) want it (mixerGraph.ts).
      // (The selected piece too: its panel's scope reads it.)
      syncElementFx(audio, `audio:${o.id}`, o.fx, !isNeutralFx(o.fx) || automated || session.open || isAudioOnly || o.id === selectedAudioOverlayId);
      // Automation rides on the element's own clock - its media time is the song's time, which is
      // what the points are pinned to. Until it's routed, folded into the volume (cut at unity).
      const gainAt = automated ? (mediaTime: number) => dbToGain(gainDbAt(o.gain, mediaTime)) : null;
      if (setElementGain(audio, gainAt) || !gainAt) audio.volume = base;
      else audio.volume = Math.min(1, base * gainAt(audio.currentTime));
      if (isPlaying) resumeMixer();
    });
  };
  const timelineMuted = useTimelineMuted();
  useEffect(() => {
    syncAudioOverlaysRef.current();
  }, [currentOutputTime, isPlaying, editStore.audioOverlays, mixerSession, timelineMuted]);

  // Stop every audio overlay and cut SFX in the exact same synchronous tick as Spacebar/button pause
  // (without waiting for React's isPlaying prop commit to propagate down from Dashboard).
  const transportPausedNowRef = useRef(false);
  useEffect(() => {
    if (isPlaying) transportPausedNowRef.current = false;
  }, [isPlaying]);
  useEffect(() => {
    const onPauseNow = () => {
      transportPausedNowRef.current = true;
      audioElementsRef.current.forEach((audio) => {
        if (!audio.paused) audio.pause();
      });
      cutSoundPlayerRef.current?.stop();
    };
    window.addEventListener("briefcast:transport-pause-now", onPauseNow);
    return () => window.removeEventListener("briefcast:transport-pause-now", onPauseNow);
  }, []);

  // Smooth 60fps audio envelope, ducking & gain automation loop while playing (replaces 4Hz
  // stepped volume updates; stops immediately when paused so idle CPU is 0%).
  useEffect(() => {
    if (!isPlaying || editStore.audioOverlays.length === 0) return;
    let raf = 0;
    const step = () => {
      syncAudioOverlaysRef.current();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [isPlaying, editStore.audioOverlays.length]);

  // ---- Sound on every cut (cutSounds.ts) -------------------------------------------------------
  // Queued on the audio clock while the timeline plays (CutSoundPlayer), re-queued on a seek or
  // drift; silent with the timeline, its strip muted, or another strip soloed.
  const cutSoundPlayerRef = useRef<CutSoundPlayer | null>(null);
  const cutPlayer = () => (cutSoundPlayerRef.current ??= new CutSoundPlayer());
  useEffect(() => () => cutSoundPlayerRef.current?.dispose(), []);
  useEffect(() => {
    if (allSoundCues.length) cutPlayer().preload(allSoundCues);
  }, [allSoundCues]);
  const cutSoundsSilenced = !editStore.cutSounds || !!editStore.cutSounds.muted || timelineMuted || silencedBySolo(mixerSession, CUT_SOUNDS_CHANNEL);
  const sfxPlayerVolume = timelineMuted
    ? 0
    : !cutSoundsSilenced && editStore.cutSounds?.on
      ? editStore.cutSounds.volume
      : stageCues.length > 0
        ? 0.78
        : 0;
  useEffect(() => {
    cutSoundPlayerRef.current?.setVolume(sfxPlayerVolume);
  }, [sfxPlayerVolume]);
  useEffect(() => {
    const player = cutSoundPlayerRef.current;
    if (!isPlaying || allSoundCues.length === 0) {
      player?.stop();
      return;
    }
    const p = cutPlayer();
    p.setVolume(sfxPlayerVolume);
    const now = () => getExactOutputTime?.() ?? currentOutputTime;
    if (!transportPausedNowRef.current) p.play(allSoundCues, now());
    const timer = window.setInterval(() => {
      if (!transportPausedNowRef.current) p.check(allSoundCues, now());
    }, 200);
    return () => {
      window.clearInterval(timer);
      p.stop();
    };
    // currentOutputTime is read live through getExactOutputTime; a change of it alone isn't a reason
    // to re-queue (check() catches seeks).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, allSoundCues]);

  // The mixer's play: the selected pieces on their own, on their own clock (audition.ts) - the
  // timeline stays where it is. Rebuilt when the selection changes; stopped by the timeline starting,
  // the mixer closing, or the editor going.
  const selectedAudio = editStore.audioOverlays.filter((o) => audioSelection.includes(o.id));
  const auditionRef = useRef<Audition | null>(null);
  const [auditionState, setAuditionState] = useState<AuditionState | null>(null);
  const auditionPiecesRef = useRef<() => AuditionPiece[]>(() => []);
  auditionPiecesRef.current = () =>
    editStore.audioOverlays.map((o) => ({
      id: o.id,
      src: playedSrc(o),
      startTime: o.startTime,
      endTime: o.endTime,
      trimStart: o.trimStart,
      volume: o.volume,
      fades: pieceFades.get(o.id),
      gain: o.gain,
      fx: o.fx,
      silenced: !!o.muted || silencedBySolo(getMixerSession(), audioChannelKey(o)),
    }));
  const selectionKey = audioSelection.join("|");
  useEffect(() => {
    auditionRef.current?.dispose();
    auditionRef.current = null;
    setAuditionState(null);
    return () => {
      auditionRef.current?.dispose();
      auditionRef.current = null;
    };
  }, [selectionKey]);
  useEffect(() => {
    if (!mixerAnchor) {
      auditionRef.current?.dispose();
      auditionRef.current = null;
      setAuditionState(null);
    }
  }, [mixerAnchor]);
  const toggleAudition = () => {
    if (audioSelection.length === 0) return;
    if (!auditionRef.current) auditionRef.current = new Audition([...audioSelection], () => auditionPiecesRef.current(), setAuditionState);
    auditionRef.current.toggle();
  };
  // The timeline starting takes over from the mixer's audition and a panel's preview; either of
  // those starting stops the timeline.
  useEffect(() => {
    if (isPlaying) claimPlayback("timeline");
  }, [isPlaying]);
  useEffect(() => registerPlayback("timeline", () => isPlayingRef.current && onTogglePlay()), [onTogglePlay]);
  // The mixer's strips: the video's own sound, each audio track (its pieces together) and each
  // picture-in-picture whose sound plays.
  const mixerChannels = useMemo<MixerChannel[]>(() => {
    const channels: MixerChannel[] = [
      { key: VIDEO_CHANNEL, name: "Video sound", kind: "video", volume: editStore.videoAudioVolume, muted: editStore.videoAudioMuted, fx: editStore.videoAudioFx, meterIds: ["video"] },
    ];
    const groups = new Map<string, AudioOverlay[]>();
    for (const o of editStore.audioOverlays) {
      const key = audioChannelKey(o);
      groups.set(key, [...(groups.get(key) ?? []), o]);
    }
    for (const [key, pieces] of groups) {
      const first = pieces[0];
      channels.push({
        key,
        name: audioChannelName(first),
        kind: "audio",
        volume: first.volume,
        muted: pieces.every((p) => p.muted),
        fx: first.fx,
        meterIds: pieces.flatMap((p) => [`audio:${p.id}`, `audition:${p.id}`]),
        detail: pieces.length > 1 ? `${pieces.length} pieces` : undefined,
        ducking: pieces.some(isDucked) ? { read: () => duckNowRef.current.get(key) ?? 1, levelDb: 20 * Math.log10(pieces.find(isDucked)?.duckLevel ?? DEFAULT_DUCK_LEVEL) } : undefined,
      });
    }
    // Sound on every cut - all the cut sounds together, one strip (cutSounds.ts).
    if (editStore.cutSounds) {
      channels.push({
        key: CUT_SOUNDS_CHANNEL,
        name: CUT_SOUNDS_LABEL,
        kind: "audio",
        volume: editStore.cutSounds.volume,
        muted: !!editStore.cutSounds.muted,
        fx: undefined,
        meterIds: [],
        detail: `${cutCues.length} cut${cutCues.length === 1 ? "" : "s"}`,
      });
    }
    for (const p of editStore.pipOverlays) {
      if (p.muted !== false) continue;
      channels.push({
        key: pipChannelKey(p.id),
        name: fileStem(p.sourcePath),
        kind: "pip",
        volume: Number.isFinite(p.volume) ? p.volume : 1,
        muted: false,
        fx: p.fx,
        meterIds: [`pip:${p.id}`],
      });
    }
    return channels;
  }, [editStore.videoAudioVolume, editStore.videoAudioMuted, editStore.videoAudioFx, editStore.audioOverlays, editStore.pipOverlays, editStore.cutSounds, cutCues.length]);

  // (Audio overlay sync runs via the single rAF loop above while playing — no duplicate interval.)

  return (
    // The webview's native menu (Save image as / Copy image / Inspect) means nothing on a timeline -
    // clips get their own menu (openClipMenu), everything else simply gets none.
    <div ref={rootRef} className="relative w-full flex flex-col gap-2" onContextMenu={(e) => e.preventDefault()}>
      {/* The divider between the player and the timeline: drag up for more lanes, down for more
          picture. Written straight to the track area while dragging (the docker's ResizeObserver
          re-fits the player as it goes); double-click goes back to automatic. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize timeline"
        title="Drag to give the timeline or the picture more room - double-click for automatic"
        className="group absolute -top-5 inset-x-0 h-5 z-50 cursor-row-resize touch-none"
        onPointerDown={(e) => {
          const area = trackAreaRef.current;
          if (e.button !== 0 || !area) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          trackDragRef.current = { startY: e.clientY, startH: area.offsetHeight, h: area.offsetHeight, raf: 0 };
          document.body.style.cursor = "row-resize";
          document.body.style.userSelect = "none";
        }}
        onPointerMove={(e) => {
          const drag = trackDragRef.current;
          if (!drag) return;
          drag.h = Math.min(maxTrackHeight(), Math.max(TRACK_MIN_PX, drag.startH + drag.startY - e.clientY));
          if (drag.raf) return;
          drag.raf = requestAnimationFrame(() => {
            drag.raf = 0;
            const area = trackAreaRef.current;
            if (!area) return;
            area.style.maxHeight = "none";
            area.style.height = `${drag.h}px`;
          });
        }}
        onPointerUp={(e) => {
          const drag = trackDragRef.current;
          if (!drag) return;
          trackDragRef.current = null;
          cancelAnimationFrame(drag.raf);
          e.currentTarget.releasePointerCapture(e.pointerId);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          if (trackAreaRef.current) trackAreaRef.current.style.maxHeight = "";
          setTrackHeight(drag.h);
          saveTrackHeight(drag.h);
        }}
        onPointerCancel={() => {
          const drag = trackDragRef.current;
          if (!drag) return;
          trackDragRef.current = null;
          cancelAnimationFrame(drag.raf);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          const area = trackAreaRef.current;
          if (area) {
            area.style.maxHeight = trackHeight === null ? `${TRACK_AUTO_MAX_PX}px` : "";
            area.style.height = trackHeight === null ? "" : `${trackHeight}px`;
          }
        }}
        onDoubleClick={() => {
          const area = trackAreaRef.current;
          if (area) {
            area.style.height = "";
            area.style.maxHeight = `${TRACK_AUTO_MAX_PX}px`;
          }
          setTrackHeight(null);
          saveTrackHeight(null);
        }}
      >
        <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-1 w-10 rounded-full bg-neutral-400/30 transition-colors group-hover:bg-neutral-400/80 group-active:bg-blue-500" />
      </div>
      {timelineContextMenu && (
        <TimelineContextMenu
          anchor={timelineContextMenu.anchor}
          target={timelineContextMenu.target}
          currentOutputTime={currentOutputTime}
          showElements={showElementsDrawer}
          declusterEnabled={declusterSceneTracks}
          showPaceHeatmap={showPaceHeatmap}
          hasScenes={declusteredSceneEntries.length > 0}
          hasNextSceneFor={hasNextSceneFor}
          onClose={() => setTimelineContextMenu(null)}
          onSeekToTime={(t) => seekToOutputTime(Math.max(0, t))}
          onToggleShowElements={() => setShowElementsDrawer((v) => !v)}
          onToggleDecluster={() => setDeclusterSceneTracks((v) => !v)}
          onTogglePaceHeatmap={() => setShowPaceHeatmap((v) => !v)}
          onMatchCutToNextScene={handleMatchCutToNextScene}
          hasMusicBeats={beatTimes.length >= 2}
          onSnapSceneToMusic={handleSnapSceneToMusic}
          onToggleAudioReactivePulse={handleToggleAudioReactivePulse}
          onUpdateScene={(id, edit) => editStore.updateScene(id, edit)}
          onSelectScene={(id) => {
            onSelectScene?.(id);
            if (id) editorCtx?.setRightTab("inspector");
          }}
          onSelectStageElement={(sc, elId, seekAt) =>
            handleSelectStageElementFromTimeline(sc, elId, false, seekAt)
          }
          onReplaceElementWithImage={(sc, el) => void handleReplaceStageElementWithImage(sc, el)}
          onDuplicateScene={(id) => {
            const copyId = editStore.duplicateScene(id);
            if (copyId) onSelectScene?.(copyId);
          }}
          onDeleteScene={(id) => {
            editStore.deleteScene(id);
            if (selectedSceneId === id) onSelectScene?.(null);
          }}
          onMoveInlineClip={(idx, where) => moveClip(idx, where)}
          onAddBlankScene={() => void addScene()}
          onAddMarkerAt={(t) => {
            editStore.addMarker(Math.max(0, t));
          }}
          onFitTimeline={handleFitToWindow}
          onSelectTextOverlay={(id) => onSelectOverlay?.(id)}
          onDuplicateTextOverlay={(id) => {
            const copyId = editStore.duplicateTextOverlay(id);
            if (copyId) onSelectOverlay?.(copyId);
          }}
          onTrimTextOverlay={(id, edge, t) => editStore.resizeTextOverlayTime(id, edge, t)}
          onDeleteTextOverlay={(id) => {
            editStore.deleteTextOverlay(id);
            if (selectedOverlayId === id) onSelectOverlay?.(null);
          }}
          onSelectImageOverlay={(id) => onSelectImageOverlay?.(id)}
          onDuplicateImageOverlay={(id) => {
            const copyId = editStore.duplicateImageOverlay(id);
            if (copyId) onSelectImageOverlay?.(copyId);
          }}
          onTrimImageOverlay={(id, edge, t) => editStore.resizeImageOverlayTime(id, edge, t)}
          onDeleteImageOverlay={(id) => {
            editStore.deleteImageOverlay(id);
            if (selectedImageOverlayId === id) onSelectImageOverlay?.(null);
          }}
          onSelectAdjustment={(id) => onSelectAdjustment?.(id)}
          onDuplicateAdjustment={(id) => {
            const copyId = editStore.duplicateAdjustmentLayer(id);
            if (copyId) onSelectAdjustment?.(copyId);
          }}
          onTrimAdjustment={(id, edge, t) => editStore.resizeAdjustmentLayerTime(id, edge, t)}
          onDeleteAdjustment={(id) => {
            editStore.deleteAdjustmentLayer(id);
            if (selectedAdjustmentId === id) onSelectAdjustment?.(null);
          }}
          onSelectPipOverlay={(id) => onSelectPipOverlay?.(id)}
          onTogglePipMuted={(id, nextMuted) => editStore.updatePipOverlayContent(id, { muted: nextMuted })}
          onDuplicatePipOverlay={(id) => {
            const copyId = editStore.duplicatePipOverlay(id);
            if (copyId) onSelectPipOverlay?.(copyId);
          }}
          onTrimPipOverlay={(id, edge, t) => editStore.resizePipOverlayTime(id, edge, t)}
          onDeletePipOverlay={(id) => {
            editStore.deletePipOverlay(id);
            if (selectedPipOverlayId === id) onSelectPipOverlay?.(null);
          }}
        />
      )}
      {clipMenu && menuClip && (
        <ClipContextMenu
          anchor={clipMenu.anchor}
          clip={menuClip}
          index={menuClipIndex}
          clipCount={editStore.clips.length}
          isImage={isImageClipPath(menuClip.sourcePath)}
          canSplit={playheadInClip(menuClip) !== null}
          canDelete={isProject || editStore.clips.length > 1}
          onClose={() => setClipMenu(null)}
          onView={() => handleViewClip(menuClip)}
          onSaveAs={() => void handleSaveClipAs(menuClip, menuClipIndex)}
          onSplit={() => {
            const at = playheadInClip(menuClip);
            if (at !== null) editStore.splitAt(menuClipIndex, at);
          }}
          selectionCount={menuSelection.length}
          transitionTargetCount={menuSelection.filter((id) => id !== editStore.clips[0]?.id).length}
          mergeIsInstant={menuSelection.length > 1 && mergeClipsInPlace(editStore.clips, menuSelection) !== null}
          onMerge={() => {
            const ids = menuSelection;
            if (mergeClipsInPlace(editStore.clips, ids)) {
              void editStore.mergeClips(ids, nativePixelSize).then((mergedId) => mergedId && setSelectedClipId(mergedId));
              return;
            }
            if (mergingIds) return; // one render at a time
            setMergingIds(ids);
            runBusy(`Merging ${ids.length} clips…`, async () => {
              try {
                const mergedId = await editStore.mergeClips(ids, nativePixelSize);
                if (mergedId) setSelectedClipId(mergedId);
              } finally {
                setMergingIds(null);
              }
            });
          }}
          onDuplicate={() => (menuSelection.length > 1 ? editStore.duplicateClips(menuSelection) : editStore.duplicateClip(menuClip.id))}
          onReplace={() => void handleReplaceClip(menuClip.id)}
          onInsert={(where) => void handleInsertClipViaPicker(false, where === "before" ? menuClipIndex : menuClipIndex + 1)}
          onFreezeFrame={() => {
            const at = playheadInClip(menuClip);
            if (at === null) return;
            const clipId = menuClip.id;
            runBusy("Freezing the frame…", async () => {
              const still = await invoke<string>("extract_frame_still", { sourcePath: menuClip.sourcePath, time: at });
              editStore.freezeFrame(clipId, at, still, FREEZE_FRAME_SECONDS);
            });
          }}
          onToggleReverse={() => {
            const clip = menuClip;
            if (clip.reversedFrom) {
              editStore.setClipReversed(clip.id, null);
              return;
            }
            runBusy("Reversing the clip…", async () => {
              const reversed = await invoke<string>("render_reversed_clip", { sourcePath: clip.sourcePath, start: clip.start, end: clip.end });
              editStore.setClipReversed(clip.id, reversed);
            });
          }}
          onMove={(target) => moveClip(menuClipIndex, target)}
          onSetTransition={(type) => {
            const firstClipId = editStore.clips[0]?.id;
            const targets = menuSelection.filter((id) => id !== firstClipId);
            if (targets.length === 0) return;
            editStore.updateClipsEffects(targets, (clip) => ({
              transitionIn: type ? { type, duration: clip.transitionIn?.duration ?? DEFAULT_TRANSITION_DURATION } : undefined,
            }));
          }}
          edgeTransitions={editStore.edgeTransitions}
          cutSoundsOn={!!editStore.cutSounds}
          onToggleCutSounds={() => setCutSounds(editStore.cutSounds ? null : {})}
          onSetCutSound={(sound) => {
            const firstClipId = editStore.clips[0]?.id;
            const targets = menuSelection.filter((id) => id !== firstClipId);
            if (targets.length === 0) return;
            if (sound !== null && !editStore.cutSounds) {
              editStore.setCutSounds({});
            }
            editStore.updateClipsEffects(targets, { cutSound: sound });
          }}
          onSetEdgeTransition={(edge, type) => {
            const current = editStore.edgeTransitions[edge];
            setEdgeTransition(edge, type ? { type, duration: current?.duration ?? DEFAULT_EDGE_TRANSITION_DURATION, ...(current?.look ? { look: current.look } : {}) } : null);
          }}
          onSetMotion={(preset) =>
            editStore.updateClipsEffects(menuSelection, (clip) => ({
              kenBurns: preset ? { ...clip.kenBurns, preset, intensity: clip.kenBurns?.intensity ?? DEFAULT_KEN_BURNS_INTENSITY } : undefined,
            }))
          }
          onSetColor={(preset) =>
            editStore.updateClipsEffects(menuSelection, (clip) => ({
              colorFilter: preset === "none" ? undefined : { preset, intensity: clip.colorFilter?.intensity ?? DEFAULT_COLOR_INTENSITY },
            }))
          }
          onSetAllImageLengths={(seconds) => editStore.setImageClipLengths(seconds)}
          onSetLength={(seconds) => editStore.resizeClipEdge(menuClip.id, "end", menuClip.start + seconds * (menuClip.speed ?? 1), syncLock)}
          onToggleMirror={() => editStore.updateClipsEffects(menuSelection, { flipHorizontal: !menuClip.flipHorizontal })}
          onOpenEffects={() => setEffectsPopoverAnchor({ left: clipMenu.anchor.left, top: clipMenu.anchor.top })}
          onReveal={() => invoke("open_file_from_directory", { filepath: menuClip.sourcePath }).catch((error) => console.error("Failed to reveal file:", error))}
          onDelete={() => {
            if (menuSelection.length > 1) editStore.deleteClips(menuSelection, syncLock);
            else editStore.deleteClipAt(menuClipIndex, syncLock);
            setSelectedClipId(null);
          }}
        />
      )}
      {audioMenu && menuAudio && (
        <AudioChipContextMenu
          anchor={audioMenu.anchor}
          overlay={menuAudio}
          canSplit={currentOutputTime > menuAudio.startTime + 0.1 && currentOutputTime < menuAudio.endTime - 0.1}
          onClose={() => setAudioMenu(null)}
          onSaveAs={(format) => void handleSaveAudioAs(menuAudio, format)}
          onEdit={() => {
            const { left, top } = audioMenu.anchor;
            setAudioPopoverAnchor({ left, top: top + 6 });
          }}
          onDrawVolume={() => setAutomationOpenId(menuAudio.id)}
          onCleanup={() => {
            setSelectedAudioOverlayId(menuAudio.id);
            setAudioNoiseFocus(menuAudio.id);
            setAudioPopoverAnchor({ left: audioMenu.anchor.left, top: audioMenu.anchor.top + 6 });
          }}
          onSplit={() => {
            const second = editStore.splitAudioOverlay(menuAudio.id, currentOutputTime);
            if (second) setSelectedAudioOverlayId(second);
          }}
          onDuplicate={() => setSelectedAudioOverlayId(editStore.duplicateAudioOverlay(menuAudio.id))}
          onToggleMute={() => editStore.updateAudioOverlayContent(menuAudio.id, { muted: !menuAudio.muted })}
          onReveal={() => invoke("open_file_from_directory", { filepath: menuAudio.src }).catch((error) => console.error("Failed to reveal file:", error))}
          onDelete={() => {
            editStore.deleteAudioOverlay(menuAudio.id);
            setSelectedAudioOverlayId(null);
          }}
        />
      )}
      {viewerIndex >= 0 && (
        <ClipViewerModal
          clip={editStore.clips[viewerIndex]}
          index={viewerIndex}
          clipCount={editStore.clips.length}
          frame={videoPixelSize}
          onClose={() => setViewerClipId(null)}
        />
      )}
      {/* Hidden capture rig - never shown, just decodes frames for the filmstrip/cover. */}
      {/* crossOrigin="anonymous" is required here, not optional - without it, drawing this asset://-
          sourced video onto captureCanvasRef taints the canvas, and toDataURL() throws
          ("Tainted canvases may not be exported") on every single capture. That throw happens
          inside captureFrameAt's "seeked" listener, outside the promise chain, so it was never
          visible as a rejection anywhere - it just silently killed the filmstrip and cover capture
          permanently for every video. Same fix already applied to asset://-sourced <img>s
          elsewhere (imageObjectCache.ts, boardImageCache.ts) - just never carried over to this
          <video> capture rig. */}
      <video ref={hiddenVideoRef} src={playableSrc} crossOrigin="anonymous" muted preload="metadata" style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }} />
      <canvas ref={captureCanvasRef} style={{ display: "none" }} />
      {editStore.audioOverlays.map((o) => (
        <audio
          key={o.id}
          // Only registers - an inline ref is detached and re-attached on every render, so pausing
          // on detach here paused the audio several times a second during playback (the sync
          // effect then restarted it), which is what made audio overlays skip. Removal is handled
          // by the effect after audioElementsRef's declaration.
          ref={(el) => {
            if (el) audioElementsRef.current.set(o.id, el);
          }}
          src={convertFileSrc(playedSrc(o))}
          // Lets Web Audio read its samples (the mixer's effects and meters) - asset:// answers CORS.
          crossOrigin="anonymous"
          preload="auto"
          onError={(e) => {
            const el = e.currentTarget;
            console.error("Audio overlay failed to load:", o.src, "mediaError:", el.error?.code, el.error?.message);
          }}
          style={{ display: "none" }}
        />
      ))}

      {/* Toolbar */}
      <div ref={toolbarRef} className="flex items-center justify-between gap-2 px-1 py-1 rounded-md bg-neutral-900 text-neutral-200 min-w-0">
        {/* Select tool stays fixed (never scrolls away) - only the tool cluster to its right, which
            keeps growing as features get added, scrolls once the panel is too narrow to fit it all.
            min-w-0 on every ancestor down to the scroll container itself is required for the
            overflow-x-auto below to ever actually kick in - a flex child's default min-width:auto
            otherwise refuses to shrink below its content's own natural width, which would silently
            defeat this and just widen the whole toolbar (or overflow the panel) instead of scrolling. */}
        <div className="flex items-center gap-0.5 min-w-0 flex-1">
          <button
            ref={toolModeButtonRef}
            type="button"
            title={
              toolMode === "razor"
                ? "Razor tool (C) - click a clip or audio to cut it there"
                : toolMode === "ripple"
                  ? "Ripple Trim (B) - drag clip edge to ripple downstream tracks"
                  : toolMode === "roll"
                    ? "Roll Edit (N) - drag clip edge to move shared cut point"
                    : toolMode === "slip"
                      ? "Slip Edit (Y) - drag clip body to shift source In/Out in place"
                      : toolMode === "slide"
                        ? "Slide Edit (U) - drag clip body between neighbors"
                        : "Select tool (V)"
            }
            onClick={() => {
              if (toolModeAnchor) {
                setToolModeAnchor(null);
                return;
              }
              const rect = toolModeButtonRef.current?.getBoundingClientRect();
              if (rect) setToolModeAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`shrink-0 flex items-center gap-0.5 justify-center h-7 px-1.5 rounded text-white ${
              toolMode !== "select" ? "bg-blue-600" : "bg-neutral-700"
            }`}
          >
            {toolMode === "razor" ? (
              <IoCutOutline size={14} />
            ) : toolMode === "select" ? (
              <BsCursor size={13} />
            ) : (
              <span className="text-[10px] font-semibold uppercase tracking-wide px-0.5">
                {toolMode}
              </span>
            )}
            <IoChevronDown size={10} />
          </button>
          <ToolSearch
            toolbarRef={toolbarRef}
            extraTools={(() => {
              const anchorFrom = (el: HTMLElement | null): PopoverAnchor => {
                const rect = el?.getBoundingClientRect();
                return rect ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top } : { left: window.innerWidth / 2 - 160, top: 120 };
              };
              const list: ExtraToolEntry[] = [
                {
                  id: "ai-voice",
                  title: "AI Voice — text-to-speech voiceover & narration",
                  keywords: "tts ai voice speech voiceover narration kokoro speak generate",
                  category: "Audio",
                  onSelect: () => openMusicPanel("ai", anchorFrom(toolsMenuButtonRef.current)),
                },
                {
                  id: "record-voiceover",
                  title: "Record voiceover — capture mic narration onto timeline",
                  keywords: "mic microphone record voiceover narration audio",
                  category: "Audio",
                  onSelect: () => openMusicPanel("record", anchorFrom(toolsMenuButtonRef.current)),
                },
                {
                  id: "music-sfx",
                  title: "Music & Sound Effects library",
                  keywords: "music sfx sound effects song track audio beat",
                  category: "Audio",
                  onSelect: () => openMusicPanel("music", anchorFrom(toolsMenuButtonRef.current)),
                },
                {
                  id: "snapshots",
                  title: "Edit Snapshots — save or restore named checkpoints",
                  keywords: "snapshot checkpoint version backup restore history save",
                  category: "Timeline",
                  onSelect: () => setSnapshotsAnchor(anchorFrom(snapshotsButtonRef.current)),
                },
                {
                  id: "crop-clip",
                  title: isCroppingClip ? "Stop cropping clip" : "Crop clip",
                  keywords: "crop frame trim zoom clip",
                  category: "Clip",
                  disabled: !selectedClipId,
                  onSelect: () => {
                    if (!isPlaying && selectedClipId) {
                      const idx = renderClips.findIndex((c) => c.id === selectedClipId);
                      if (idx >= 0 && activeClipIndexRef.current !== idx) seekToOutputTime(outputStarts[idx] ?? 0, false);
                    }
                    onToggleCroppingClip?.();
                  },
                },
                {
                  id: "clip-speed",
                  title: selectedCount > 1 ? `Clip speed (${selectionLabel})` : "Clip speed & speed ramp",
                  keywords: "speed fast slow motion ramp timelapse",
                  category: "Clip",
                  disabled: !selectedClipId,
                  onSelect: () => setSpeedPopoverAnchor(anchorFrom(clipMenuButtonRef.current)),
                },
                {
                  id: "clip-effects",
                  title: selectedCount > 1 ? `Clip effects (${selectionLabel})` : "Clip effects — color, LUT, transitions, Ken Burns, stabilize",
                  keywords: "effects filter color grade lut ken burns transition stabilize chroma green screen",
                  category: "Clip",
                  disabled: !selectedClipId,
                  onSelect: () => setEffectsPopoverAnchor(anchorFrom(clipMenuButtonRef.current)),
                },
                {
                  id: "mirror-clip",
                  title: "Mirror / flip clip horizontally",
                  keywords: "flip mirror horizontal reverse",
                  category: "Clip",
                  disabled: !selectedClipId,
                  onSelect: () => {
                    if (!selectedClip) return;
                    if (!isPlaying && selectedClipId) {
                      const idx = renderClips.findIndex((c) => c.id === selectedClipId);
                      if (idx >= 0 && activeClipIndexRef.current !== idx) seekToOutputTime(outputStarts[idx] ?? 0, false);
                    }
                    updateSelectedClips({ flipHorizontal: !selectedClip.flipHorizontal });
                  },
                },
                {
                  id: "clean-audio",
                  title: "Clean up audio — noise reduction, hum, rumble",
                  keywords: "noise reduction denoise rnnoise hum rumble clean voice audio",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => setNoiseReductionPopoverAnchor(anchorFrom(clipMenuButtonRef.current)),
                },
                {
                  id: "extract-audio",
                  title: "Extract or detach audio from clip",
                  keywords: "extract detach unlink separate stems vocals audio",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => setExtractAudioAnchor(anchorFrom(clipMenuButtonRef.current)),
                },
                {
                  id: "trim-silence",
                  title: "Trim silence — remove silent gaps automatically",
                  keywords: "silence dead air pause cut jump cut",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => void handleDetectSilence(),
                },
                {
                  id: "trim-frozen",
                  title: "Trim frozen pauses — remove idle/static screen waits",
                  keywords: "freeze frozen idle static screen pause waiting cut",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => void runSmartCutScan("freeze", 1.5),
                },
                {
                  id: "auto-split-scenes",
                  title: "Auto-split by scene — detect visual scene cuts",
                  keywords: "scene cut detect split chapters shots automatic",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => void runSmartCutScan("scenes", 12),
                },
                {
                  id: "auto-zoom",
                  title: "Auto-zoom on recorded clicks",
                  keywords: "zoom click cursor follow auto zoom",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => void handleDetectAutoZoom(),
                },
                {
                  id: "view-switches",
                  title: "Apply recorded screen/camera view switches",
                  keywords: "view switch camera screen webcam cut",
                  category: "Clip",
                  disabled: !selectedClipId || selectedIsImage,
                  onSelect: () => void handleDetectViewSwitch(),
                },
                {
                  id: "add-image",
                  title: "Add image overlay",
                  keywords: "image picture photo logo watermark sticker overlay",
                  category: "Add",
                  onSelect: () => onToggleArmPlaceImage?.(),
                },
                {
                  id: "add-elements",
                  title: "Add shapes & animated elements",
                  keywords: "shapes arrows callouts stickers elements badges",
                  category: "Add",
                  onSelect: () => setElementsAnchor(anchorFrom(addMenuButtonRef.current)),
                },
                {
                  id: "add-blur",
                  title: "Add blur region",
                  keywords: "blur redact hide censor privacy mosaic",
                  category: "Add",
                  onSelect: () => onToggleArmPlaceBlur?.(),
                },
                {
                  id: "add-adjustment",
                  title: "Add adjustment layer",
                  keywords: "adjustment layer color grade blur vignette",
                  category: "Add",
                  onSelect: () => addAdjustmentLayer(),
                },
                {
                  id: "add-pip",
                  title: "Add picture-in-picture video (PiP)",
                  keywords: "pip webcam overlay video picture in picture cutout green screen",
                  category: "Add",
                  onSelect: () => onToggleArmPlacePip?.(),
                },
                {
                  id: "add-broll",
                  title: "Add B-roll video layer",
                  keywords: "b-roll broll video track overlay cutaway",
                  category: "Add",
                  onSelect: () => void handleAddBroll(),
                },
                {
                  id: "split-screen",
                  title: selectedSplitGroup ? "Edit split screen" : "Split screen — side-by-side layout",
                  keywords: "split screen collage side by side multi cam",
                  category: "Add",
                  onSelect: () => openSplitPanel(selectedSplitGroup),
                },
                {
                  id: "highlight-intro",
                  title: "Highlight intro — quick-cut teaser before video",
                  keywords: "highlight intro hook teaser opener",
                  category: "Add",
                  onSelect: () => setIntroAnchor(anchorFrom(addMenuButtonRef.current)),
                },
                {
                  id: "chapters",
                  title: "Chapters — markers for export & YouTube",
                  keywords: "chapters timestamps youtube markers sections",
                  category: "Add",
                  onSelect: () => setChaptersAnchor(anchorFrom(addMenuButtonRef.current)),
                },
                {
                  id: "screen-style",
                  title: "Screen style — wallpaper frame, pointer & keystrokes",
                  keywords: "screen style wallpaper background padding shadow cursor pointer shortcuts",
                  category: "Tools",
                  onSelect: () => setScreenStyleAnchor(anchorFrom(toolsMenuButtonRef.current)),
                },
                {
                  id: "transcript",
                  title: "Edit by transcript — cut words, fillers & pauses",
                  keywords: "transcript text edit filler words um uh delete speech",
                  category: "Tools",
                  onSelect: () => setTranscriptAnchor(anchorFrom(toolsMenuButtonRef.current)),
                },
                {
                  id: "mixer",
                  title: "Audio Mixer — levels, EQ, compressor & master bus",
                  keywords: "mixer volume eq compression loudness ducking",
                  category: "Audio",
                  onSelect: () => openMixer(null),
                },
                {
                  id: "sound-pro",
                  title: "Make it sound pro — 1-click voice polish & loudness",
                  keywords: "sound pro audio polish voice podcast lufs",
                  category: "Audio",
                  onSelect: () => setSoundProAnchor(anchorFrom(toolsMenuButtonRef.current)),
                },
              ];
              if (onFindAndHide) {
                list.push({
                  id: "find-hide",
                  title: "Find & hide — auto-blur logos, names or faces everywhere",
                  keywords: "find hide blur face logo redact privacy track",
                  category: "Tools",
                  onSelect: onFindAndHide,
                });
              }
              if (onMarkWebcamBubble) {
                list.push({
                  id: "webcam-bg",
                  title: "Fix webcam background — blur or replace bubble backdrop",
                  keywords: "webcam background remove blur cutout bubble",
                  category: "Tools",
                  onSelect: onMarkWebcamBubble,
                });
              }
              return list;
            })()}
          />
          <div className="w-px h-5 bg-neutral-700 mx-1 shrink-0" />
          <ScrollableToolbarStrip>
          <ActionButton
            title={selectedPip ? "Split selected PiP at playhead" : "Split at playhead"}
            onClick={handleSplit}
            disabled={selectedPip ? !(currentOutputTime > selectedPip.startTime && currentOutputTime < selectedPip.endTime) : duration <= 0}
          >
            <IoCutOutline size={15} />
          </ActionButton>
          <ActionButton
            title={selectedPip ? "Delete selected PiP piece" : selectedClipId ? "Delete selected clip" : "Delete clip at playhead"}
            onClick={handleDeleteSegment}
            disabled={!selectedPip && editStore.clips.length <= 1}
          >
            <IoTrashOutline size={15} />
          </ActionButton>
          <div className="w-px h-5 bg-neutral-700 mx-1 shrink-0" />
          <ToolbarMenuDropdown
            buttonRef={clipMenuButtonRef}
            label="Clip"
            title="Clip editing tools — crop, speed, effects, audio cleanup, silence trim, auto-zoom"
            icon={<IoSparklesOutline size={14} />}
            hasActive={Boolean(
              isCroppingClip ||
                (selectedClip?.speed && selectedClip.speed !== 1) ||
                selectedClip?.flipHorizontal ||
                (selectedClip && hasAudioCleanup(selectedClip)) ||
                effectsPopoverAnchor ||
                speedPopoverAnchor ||
                noiseReductionPopoverAnchor ||
                extractAudioAnchor ||
                silenceAnchor ||
                smartCutAnchor ||
                autoZoomAnchor ||
                viewSwitchAnchor
            )}
            items={[
              {
                id: "crop",
                label: isCroppingClip ? "Stop cropping" : "Crop clip",
                hint: selectedClipId ? "Frame & re-center the shot" : "Select a clip first",
                icon: <IoCropOutline size={14} className={isCroppingClip ? "text-blue-400" : undefined} />,
                active: isCroppingClip,
                disabled: !selectedClipId,
                onSelect: () => {
                  if (!isPlaying && selectedClipId) {
                    const idx = renderClips.findIndex((c) => c.id === selectedClipId);
                    if (idx >= 0 && activeClipIndexRef.current !== idx) seekToOutputTime(outputStarts[idx] ?? 0, false);
                  }
                  onToggleCroppingClip?.();
                },
              },
              {
                id: "speed",
                label: selectedCount > 1 ? `Speed (${selectionLabel})` : "Speed & speed ramp",
                hint: selectedClip?.speed && selectedClip.speed !== 1 ? `${selectedClip.speed}× currently` : "Fast, slow-mo, or ramp",
                icon: <IoSpeedometerOutline size={14} className={selectedClip?.speed && selectedClip.speed !== 1 ? "text-blue-400" : undefined} />,
                active: Boolean(speedPopoverAnchor || (selectedClip?.speed && selectedClip.speed !== 1)),
                disabled: !selectedClipId,
                onSelect: (a) => setSpeedPopoverAnchor(a),
              },
              {
                id: "effects",
                label: selectedCount > 1 ? `Clip effects (${selectionLabel})` : "Clip effects",
                hint: "Color looks, LUTs, Ken Burns, transitions",
                icon: <IoSparklesOutline size={14} />,
                active: Boolean(effectsPopoverAnchor),
                disabled: !selectedClipId,
                onSelect: (a) => setEffectsPopoverAnchor(a),
              },
              {
                id: "mirror",
                label: selectedClip?.flipHorizontal ? "Un-mirror horizontally" : "Mirror horizontally",
                icon: <MdFlip size={14} className={selectedClip?.flipHorizontal ? "text-blue-400" : undefined} />,
                active: Boolean(selectedClip?.flipHorizontal),
                disabled: !selectedClipId,
                onSelect: () => {
                  if (!selectedClip) return;
                  if (!isPlaying && selectedClipId) {
                    const idx = renderClips.findIndex((c) => c.id === selectedClipId);
                    if (idx >= 0 && activeClipIndexRef.current !== idx) seekToOutputTime(outputStarts[idx] ?? 0, false);
                  }
                  updateSelectedClips({ flipHorizontal: !selectedClip.flipHorizontal });
                },
              },
              {
                id: "noise",
                label: "Clean up audio",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Reduce noise, hum, and rumble",
                icon:
                  selectedClipId === activeClip?.id && noiseReductionStatus === "calibrating" ? (
                    <IoSyncOutline size={14} className="text-blue-400 animate-spin" />
                  ) : (
                    <MdOutlineNoiseControlOff size={14} className={selectedClip && hasAudioCleanup(selectedClip) ? "text-blue-400" : undefined} />
                  ),
                active: Boolean(noiseReductionPopoverAnchor || (selectedClip && hasAudioCleanup(selectedClip))),
                disabled: !selectedClipId || selectedIsImage,
                dividerBefore: true,
                onSelect: (a) => setNoiseReductionPopoverAnchor(a),
              },
              {
                id: "extract-audio",
                label: "Extract or detach audio",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Unlink audio or export stems",
                icon: <IoDownloadOutline size={14} />,
                active: Boolean(extractAudioAnchor),
                disabled: !selectedClipId || selectedIsImage,
                onSelect: (a) => setExtractAudioAnchor(a),
              },
              {
                id: "silence",
                label: "Trim silence",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Find and remove dead air",
                icon: <MdGraphicEq size={14} />,
                active: Boolean(silenceAnchor),
                disabled: !selectedClipId || selectedIsImage,
                dividerBefore: true,
                onSelect: () => void handleDetectSilence(),
              },
              {
                id: "trim-frozen",
                label: "Trim frozen pauses",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Find and cut idle, unchanging screen waits",
                icon: <IoTimeOutline size={14} />,
                active: Boolean(smartCutAnchor && smartCutState.mode === "freeze"),
                disabled: !selectedClipId || selectedIsImage,
                onSelect: () => void runSmartCutScan("freeze", 1.5),
              },
              {
                id: "auto-split-scenes",
                label: "Auto-split by scene",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Detect visual cuts and split into clips",
                icon: <IoCutOutline size={14} />,
                active: Boolean(smartCutAnchor && smartCutState.mode === "scenes"),
                disabled: !selectedClipId || selectedIsImage,
                onSelect: () => void runSmartCutScan("scenes", 12),
              },
              {
                id: "auto-zoom",
                label: "Auto-zoom on clicks",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Zoom into recorded mouse clicks",
                icon: <IoLocateOutline size={14} />,
                active: Boolean(autoZoomAnchor),
                disabled: !selectedClipId || selectedIsImage,
                onSelect: () => void handleDetectAutoZoom(),
              },
              {
                id: "view-switch",
                label: "Apply view switches",
                hint: selectedIsImage ? IMAGE_CLIP_TOOL_HINT : "Cut to camera during recorded switches",
                icon: <IoSwapHorizontal size={14} />,
                active: Boolean(viewSwitchAnchor),
                disabled: !selectedClipId || selectedIsImage,
                onSelect: () => void handleDetectViewSwitch(),
              },
            ]}
          />
          <ToolbarMenuDropdown
            buttonRef={addMenuButtonRef}
            label="Add"
            title="Add overlays, blur, adjustment layers, B-roll, PiP, split screen, chapters"
            icon={<IoAddCircleOutline size={14} />}
            hasActive={Boolean(
              isPlacingImage ||
                isPlacingBlur ||
                isPlacingPip ||
                elementsAnchor ||
                splitAnchor ||
                introAnchor ||
                chaptersAnchor ||
                selectedAdjustmentId
            )}
            items={[
              {
                id: "image",
                label: isPlacingImage ? "Choosing an image…" : "Image overlay",
                hint: "Logos, watermarks, screenshots",
                icon: <IoImageOutline size={14} className={isPlacingImage ? "text-amber-400" : undefined} />,
                active: isPlacingImage,
                onSelect: () => onToggleArmPlaceImage?.(),
              },
              {
                id: "elements",
                label: "Shapes & animated elements",
                hint: "Arrows, callouts, stickers",
                icon: <IoShapesOutline size={14} />,
                active: Boolean(elementsAnchor),
                onSelect: (a) => setElementsAnchor(a),
              },
              {
                id: "blur",
                label: isPlacingBlur ? "Click preview to place blur" : "Blur region",
                hint: "Hide sensitive text or faces",
                icon: <MdBlurOn size={14} className={isPlacingBlur ? "text-sky-400" : undefined} />,
                active: isPlacingBlur,
                onSelect: () => onToggleArmPlaceBlur?.(),
              },
              {
                id: "adjustment",
                label: "Adjustment layer",
                hint: "Grade or blur everything beneath",
                icon: <IoColorFilterOutline size={14} className={selectedAdjustmentId ? "text-violet-300" : undefined} />,
                active: Boolean(selectedAdjustmentId),
                onSelect: () => addAdjustmentLayer(),
              },
              {
                id: "pip",
                label: isPlacingPip ? "Choosing a video…" : "Picture-in-picture (PiP)",
                hint: "Overlay a webcam or second angle",
                icon: <MdPictureInPictureAlt size={14} className={isPlacingPip ? "text-fuchsia-400" : undefined} />,
                active: isPlacingPip,
                dividerBefore: true,
                onSelect: () => onToggleArmPlacePip?.(),
              },
              {
                id: "broll",
                label: "B-roll video layer",
                hint: "Full-frame cutaway on an upper track",
                icon: <MdVideoLibrary size={14} />,
                onSelect: () => void handleAddBroll(),
              },
              {
                id: "split-screen",
                label: selectedSplitGroup ? "Edit split screen" : "Split screen",
                hint: "Show multiple shots side-by-side",
                icon: <MdViewQuilt size={14} />,
                active: Boolean(splitAnchor),
                onSelect: () => openSplitPanel(selectedSplitGroup),
              },
              {
                id: "intro",
                label: "Highlight intro",
                hint: "Fast-cut teaser before the video",
                icon: <MdFlashOn size={14} />,
                active: Boolean(introAnchor),
                dividerBefore: true,
                onSelect: (a) => setIntroAnchor(a),
              },
              {
                id: "chapters",
                label: "Chapters",
                hint: "Markers for export & YouTube",
                icon: <IoBookmarkOutline size={14} />,
                active: Boolean(chaptersAnchor),
                onSelect: (a) => setChaptersAnchor(a),
              },
            ]}
          />
          <div className="w-px h-5 bg-neutral-700 mx-1 shrink-0" />
          <ActionButton
            title={isPlacingText ? "Click the video preview to place text" : "Add text overlay"}
            onClick={() => onToggleArmPlaceText?.()}
          >
            <IoText size={15} className={isPlacingText ? "text-blue-400" : undefined} />
          </ActionButton>
          <button
            ref={captionsButtonRef}
            type="button"
            title="Captions - generate, style and burn in captions"
            onClick={() => {
              if (captionsAnchor) {
                setCaptionsAnchor(null);
                return;
              }
              const rect = captionsButtonRef.current?.getBoundingClientRect();
              if (rect) setCaptionsAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`shrink-0 flex items-center justify-center w-7 h-7 rounded transition-colors ${
              captionsAnchor ? "bg-neutral-700 text-blue-400" : "text-neutral-300 hover:bg-neutral-700"
            }`}
          >
            <MdClosedCaptionOff size={16} className={editStore.captions?.settings.enabled ? "text-blue-400" : undefined} />
          </button>
          <button
            type="button"
            data-music-library-button
            title="AI Voice — generate natural local text-to-speech voiceovers & narration"
            onClick={(e) => {
              if (musicAnchor && musicInitialTab === "ai") {
                setMusicAnchor(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              openMusicPanel("ai", { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`shrink-0 flex items-center gap-1 h-7 px-2 rounded text-[11.5px] font-medium transition-colors ${
              musicAnchor && musicInitialTab === "ai"
                ? "bg-teal-500/30 text-teal-200 ring-1 ring-teal-400/40"
                : "text-teal-200/90 bg-teal-500/10 hover:bg-teal-500/20"
            }`}
          >
            <IoMicOutline size={13} />
            <span>AI Voice</span>
          </button>
          <button
            type="button"
            data-music-library-button
            title={isPlacingAudio ? "Choosing an audio file…" : "Add music & sound effects (free library, or a file of your own)"}
            onClick={(e) => {
              if (musicAnchor && musicInitialTab !== "ai") {
                setMusicAnchor(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              openMusicPanel("music", { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`shrink-0 flex items-center justify-center w-7 h-7 rounded transition-colors ${
              musicAnchor && musicInitialTab !== "ai" ? "bg-neutral-700 text-teal-300" : "text-neutral-300 hover:bg-neutral-700"
            }`}
          >
            <IoMusicalNotesOutline size={15} className={isPlacingAudio ? "text-teal-400" : undefined} />
          </button>
          <button
            type="button"
            title={`Canvas - ${editStore.canvas ? canvasPreset(editStore.canvas.preset)?.label ?? "custom" : "the video's own shape"}: change the shape for TikTok, Reels, Shorts or a phone screen`}
            onClick={(e) => {
              if (canvasAnchor) {
                setCanvasAnchor(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              setCanvasAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`shrink-0 flex items-center justify-center gap-1 h-7 px-1.5 rounded text-[11px] font-medium tabular-nums transition-colors ${
              canvasAnchor || editStore.canvas ? "bg-neutral-700 text-sky-300" : "text-neutral-300 hover:bg-neutral-700"
            }`}
          >
            <span
              className="block rounded-[2px] border-[1.5px] border-current"
              style={videoPixelSize ? (videoPixelSize.width >= videoPixelSize.height ? { width: 14, height: Math.max(6, (14 * videoPixelSize.height) / videoPixelSize.width) } : { height: 14, width: Math.max(6, (14 * videoPixelSize.width) / videoPixelSize.height) }) : { width: 14, height: 9 }}
            />
            {videoPixelSize ? aspectLabel(videoPixelSize.width, videoPixelSize.height) : ""}
          </button>
          <div className="w-px h-5 bg-neutral-700 mx-1 shrink-0" />
          <ToolbarMenuDropdown
            buttonRef={toolsMenuButtonRef}
            label="Tools"
            title="Screen style, transcript editor, audio mixer, sound pro, voiceover, privacy tools"
            icon={<IoConstructOutline size={13} />}
            hasActive={Boolean(
              editStore.screenStyle ||
                screenStyleAnchor ||
                transcriptAnchor ||
                mixerAnchor ||
                soundProAnchor
            )}
            items={[
              {
                id: "screen-style",
                label: "Screen style",
                hint: "Wallpaper frame, rounded corners, pointer & keys",
                icon: <MdOutlineWallpaper size={14} className={editStore.screenStyle ? "text-emerald-300" : undefined} />,
                active: Boolean(screenStyleAnchor || editStore.screenStyle),
                onSelect: (a) => setScreenStyleAnchor(a),
              },
              {
                id: "transcript",
                label: "Edit by transcript",
                hint: "Cut words, filler words & pauses like a doc",
                icon: <IoDocumentTextOutline size={14} />,
                active: Boolean(transcriptAnchor),
                onSelect: (a) => setTranscriptAnchor(a),
              },
              {
                id: "mixer",
                label: "Audio mixer",
                hint: "Levels, EQ, compression & master bus",
                icon: <MdTune size={14} />,
                active: Boolean(mixerAnchor),
                dividerBefore: true,
                onSelect: () => openMixer(null),
              },
              {
                id: "sound-pro",
                label: "Make it sound pro",
                hint: "Clean voice, music ducking & loudness",
                icon: <MdOutlineSettingsVoice size={14} className="text-amber-300" />,
                active: Boolean(soundProAnchor),
                onSelect: (a) => setSoundProAnchor(a),
              },
              {
                id: "record-voiceover",
                label: "Record voiceover",
                hint: "Record mic narration onto the timeline",
                icon: <IoMicOutline size={14} className="text-red-400" />,
                active: Boolean(musicAnchor && musicInitialTab === "record"),
                onSelect: (a) => openMusicPanel("record", a),
              },
              ...(onFindAndHide
                ? [
                    {
                      id: "find-hide",
                      label: "Find & hide",
                      hint: "Blur logos, names or faces everywhere they appear",
                      icon: <IoEyeOffOutline size={14} />,
                      dividerBefore: true,
                      onSelect: onFindAndHide,
                    },
                  ]
                : []),
              ...(onMarkWebcamBubble
                ? [
                    {
                      id: "webcam-bg",
                      label: "Fix webcam background",
                      hint: "Blur or replace your webcam bubble backdrop",
                      icon: <IoPersonCircleOutline size={14} />,
                      dividerBefore: !onFindAndHide,
                      onSelect: onMarkWebcamBubble,
                    },
                  ]
                : []),
            ]}
          />
          </ScrollableToolbarStrip>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            ref={snapshotsButtonRef}
            type="button"
            data-snapshots-button
            title="Edit snapshots — save or restore named checkpoints"
            disabled={!editStore.editState}
            onClick={(e) => {
              if (snapshotsAnchor) {
                setSnapshotsAnchor(null);
                return;
              }
              const rect = e.currentTarget.getBoundingClientRect();
              setSnapshotsAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`relative flex items-center justify-center h-7 px-2 gap-1 rounded text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-default ${
              snapshotsAnchor
                ? "bg-neutral-700 text-blue-300"
                : "text-neutral-300 hover:bg-neutral-700 hover:text-white"
            }`}
          >
            <IoTimeOutline size={14} />
            {editStore.snapshots.length > 0 && (
              <span className="text-[10px] tabular-nums text-blue-300">{editStore.snapshots.length}</span>
            )}
          </button>
          <button
            ref={studioPolishButtonRef}
            type="button"
            data-studio-polish-button
            title="1-Click Studio Polish - screen frame, pro voice audio, trim dead air & click auto-zoom"
            disabled={!editStore.editState || editStore.clips.length === 0}
            onClick={(e) => {
              if (studioPolishAnchor) return setStudioPolishAnchor(null);
              const rect = e.currentTarget.getBoundingClientRect();
              setStudioPolishAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
            }}
            className={`flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-default ${
              studioPolishAnchor ? "text-neutral-950 bg-amber-400" : "text-amber-200 bg-amber-500/15 hover:bg-amber-500/25"
            }`}
          >
            <IoColorWandOutline size={13} />
            Polish
          </button>
          <button
            type="button"
            title="Add a scene - motion graphics that animate from beat to beat: titles, lists, live numbers, diagrams"
            onClick={() => void addScene()}
            className={`flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium transition-colors ${selectedSceneId ? "text-white bg-teal-500/40" : "text-teal-200 bg-teal-500/15 hover:bg-teal-500/25"}`}
          >
            <IoLayersOutline size={13} />
            Scene
          </button>
          <button
            type="button"
            title="Make it a Short - your best moments as vertical clips with captions"
            onClick={() => setShortsOpen(true)}
            disabled={captionSourcePaths.length === 0 || !editStore.editState}
            className="flex items-center gap-1.5 h-7 px-2.5 rounded text-xs font-medium text-violet-200 bg-violet-500/15 hover:bg-violet-500/25 transition-colors disabled:opacity-40 disabled:cursor-default"
          >
            <IoPhonePortraitOutline size={13} />
            Shorts
          </button>
          {(() => {
            const canExportEdit = isProject
              ? editStore.clips.length > 0 || isAudioOnly
              : editStore.canUndo || (editStore.editState ? hasVideoEdits(editStore.editState, file.path) : false);
            return (
          <div className="flex items-center">
            <button
              type="button"
              title={editStore.exportError ?? "Save the trimmed/cut/reordered result as a new file - the original is never modified"}
              onClick={handleSave}
              // An unedited recording would only export a copy of itself, so Save waits for an edit
              // (either made in this session or already saved in .edits.json) - while a project has
              // never been rendered at all, so it can always be saved once it has a clip or sound.
              disabled={!canExportEdit || preparingExport}
              className="flex items-center gap-1.5 h-7 pl-2.5 pr-2 rounded-l text-xs font-medium bg-blue-600 text-white hover:bg-blue-500 disabled:bg-neutral-700 disabled:text-neutral-400 disabled:cursor-default"
            >
              <IoSaveOutline size={14} />
              {preparingExport ? (prepExportStatus ?? "Preparing…") : "Save"}
            </button>
            <button
              ref={exportOptionsButtonRef}
              type="button"
              title="Export options (quality, destination)"
              disabled={!canExportEdit || preparingExport}
              onClick={() => {
                if (exportOptionsAnchor) {
                  setExportOptionsAnchor(null);
                  return;
                }
                const rect = exportOptionsButtonRef.current?.getBoundingClientRect();
                if (rect) setExportOptionsAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
              }}
              className="flex items-center justify-center h-7 w-5 rounded-r border-l border-blue-500/50 bg-blue-600 text-white hover:bg-blue-500 disabled:bg-neutral-700 disabled:text-neutral-400 disabled:border-neutral-600 disabled:cursor-default"
            >
              <IoChevronDown size={10} />
            </button>
          </div>
            );
          })()}
          <div className="w-px h-5 bg-neutral-700 mx-1" />
          <TimelineAudioMeter
            isPlaying={isPlaying}
            muted={timelineMuted || editStore.videoAudioMuted}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMixerAnchor((prev) => (prev ? null : { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }));
            }}
          />
          <button
            type="button"
            title={snapEnabled ? "Snapping on (hold Alt while dragging to bypass)" : "Snapping off"}
            aria-pressed={snapEnabled}
            onClick={() => setSnapEnabled((s) => !s)}
            className={`flex items-center justify-center w-7 h-7 rounded transition-colors ${
              snapEnabled ? "text-cyan-300 bg-cyan-500/15 hover:bg-cyan-500/25" : "text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200"
            }`}
          >
            <IoMagnetOutline size={15} />
          </button>
          <button
            type="button"
            title={
              syncLock
                ? "Sync-Lock ON — overlays, scenes & audio ripple with main-track cuts and trims"
                : "Sync-Lock OFF — overlays & audio stay pinned to absolute timestamps"
            }
            aria-pressed={syncLock}
            onClick={() => setSyncLock((s) => !s)}
            className={`flex items-center justify-center w-7 h-7 rounded transition-colors ${
              syncLock ? "text-amber-300 bg-amber-500/15 hover:bg-amber-500/25" : "text-neutral-400 hover:bg-neutral-700 hover:text-neutral-200"
            }`}
          >
            <IoLinkOutline size={15} />
          </button>
          <button
            type="button"
            title="Fit to window"
            onClick={handleFitToWindow}
            className="flex items-center justify-center w-7 h-7 rounded text-neutral-300 hover:bg-neutral-700"
          >
            <IoScanOutline size={15} />
          </button>
          <div className="flex items-center gap-1 rounded-full bg-neutral-800 pl-1 pr-2 py-0.5">
            <button
              type="button"
              title="Zoom out"
              onClick={() => setPxPerSec((z) => Math.max(minPxPerSec, z * 0.8))}
              className="flex items-center justify-center w-6 h-6 rounded-full text-neutral-300 hover:bg-neutral-700"
            >
              <IoRemove size={13} />
            </button>
            {/* Logarithmic: from the whole timeline on screen (a day of it, if that's what's there)
                to a fraction of a second - each step of the slider the same zoom factor. */}
            <input
              type="range"
              min={Math.log(minPxPerSec)}
              max={Math.log(maxPxPerSec)}
              step={0.01}
              value={Math.log(pxPerSec)}
              onChange={(e) => setPxPerSec(Math.exp(Number(e.target.value)))}
              className="w-20 accent-blue-500"
            />
            <button
              type="button"
              title="Zoom in"
              onClick={() => setPxPerSec((z) => Math.min(maxPxPerSec, z * 1.25))}
              className="flex items-center justify-center w-6 h-6 rounded-full text-neutral-300 hover:bg-neutral-700"
            >
              <IoAdd size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Save failures previously only showed up as the Save button's hover tooltip, easy to miss
          entirely without devtools open - surfaced here so the actual ffmpeg/IO error is visible
          at a glance. */}
      {editStore.exportError && (
        <div className="px-2 py-1.5 rounded-md bg-red-950/60 border border-red-800 text-red-300 text-xs break-words">
          Save failed: {editStore.exportError}
        </div>
      )}

      {/* Timeline */}
      <div className="relative w-full flex border border-neutral-800 rounded-md overflow-hidden bg-neutral-950 text-neutral-200">
        {/* Memoized V1 Track control rail */}
        <TimelineTrackRail
          file={file}
          isProject={isProject}
          trackVisible={trackVisible}
          trackLocked={trackLocked}
          videoAudioMuted={editStore.videoAudioMuted}
          isPlaying={isPlaying}
          savedThumbnail={savedThumbnail}
          coverThumbnail={coverThumbnail}
          fileTransfer={fileTransfer}
          showElements={showElementsDrawer}
          onToggleShowElements={() => setShowElementsDrawer((v) => !v)}
          declusterTimeline={declusterSceneTracks}
          hasScenes={declusteredSceneEntries.length > 0}
          onToggleDeclusterTimeline={() => setDeclusterSceneTracks((v) => !v)}
          showPaceHeatmap={showPaceHeatmap}
          onTogglePaceHeatmap={() => setShowPaceHeatmap((v) => !v)}
          onToggleTrackVisible={() => setTrackVisible((v) => !v)}
          onToggleTrackLocked={() => setTrackLocked((v) => !v)}
          onOpenTrackAudio={(anchor) => setTrackAudioPopoverAnchor(anchor)}
          onTransportPlayClick={handleTransportPlayClick}
          onStartRename={() => setRenamingInline(true)}
          onInsertClip={() => void handleInsertClipViaPicker()}
          onConvert={onConvert}
          onCompress={onCompress}
          onSetThumbnail={onSetThumbnail}
          onShowInFolder={handleShowInFolder}
          onDelete={onDelete}
          onClearSavedThumbnail={() => setSavedThumbnail(null)}
        />

        {/* Active Sequence Clip Elements Outliner — placed BEFORE the timeline so opening it
            pushes the timeline forward (to the right) and scrolls elements vertically. */}
        {showElementsDrawer && (
          <div
            className="ml-14 shrink-0 w-[248px] border-r border-neutral-800 bg-[#0d1016] flex flex-col min-h-0 overflow-hidden"
            style={timelineAreaHeightStyle}
          >
            <TimelineElementsOutliner
              target={activeSequenceTarget}
              currentOutputTime={currentOutputTime}
              selectedElementIds={editorCtx?.selectedSceneElementIds ?? []}
              declusterEnabled={declusterSceneTracks}
              onToggleDecluster={() => setDeclusterSceneTracks((v) => !v)}
              onClose={() => setShowElementsDrawer(false)}
              onSelectStageElement={handleSelectStageElementFromTimeline}
              onToggleStageElementVisible={handleToggleStageElementVisible}
              onToggleStageElementLocked={handleToggleStageElementLocked}
              onSelectClip={(clipId) => {
                setSelectedClipIds([clipId]);
                onSelectScene?.(null);
                editorCtx?.setRightTab("inspector");
              }}
              textOverlays={renderOverlays}
              imageOverlays={renderImageOverlays}
              blurOverlays={renderBlurOverlays}
              adjustmentLayers={renderAdjustmentLayers}
              pipOverlays={renderPipOverlays}
              audioOverlays={editStore.audioOverlays}
              selectedTextOverlayId={selectedOverlayId}
              selectedImageOverlayId={selectedImageOverlayId}
              selectedBlurOverlayId={selectedBlurOverlayId}
              selectedAdjustmentId={selectedAdjustmentId}
              selectedPipOverlayId={selectedPipOverlayId}
              selectedAudioOverlayId={selectedAudioOverlayId}
              onSelectTextOverlay={(id) => onSelectOverlay?.(id)}
              onSelectImageOverlay={(id) => onSelectImageOverlay?.(id)}
              onSelectBlurOverlay={(id) => onSelectBlurOverlay?.(id)}
              onSelectAdjustment={(id) => onSelectAdjustment?.(id)}
              onSelectPipOverlay={(id) => onSelectPipOverlay?.(id)}
              onSelectAudioOverlay={(id) => setSelectedAudioOverlayId(id)}
              onSeekToTime={(t) => seekToOutputTime(t)}
              onContextMenuTarget={openTimelineContextMenu}
            />
          </div>
        )}

        {/* Scrollable ruler + track */}
        {/* Capped height: lanes only exist once something is on them (empty ones are hidden
            above), and past ~4 lanes the stack scrolls vertically here instead of growing the
            panel up over the video preview. The ruler stays pinned while scrolling. */}
        <div
          ref={trackAreaRef}
          className={`flex-1 min-w-0 ${showElementsDrawer ? "" : "ml-14"} overflow-x-auto overflow-y-auto relative select-none`}
          style={timelineAreaHeightStyle}
        >
          {/* An empty project's track fills the panel (its drop zone/"Add media" needs the room);
              otherwise the clips' own width plus space for the "+" after the last clip. */}
          <div
            ref={trackContentRef}
            // A blank-canvas project's track is never narrower than the panel: a short scene alone
            // mustn't squeeze the drop prompt into a column.
            style={isProject && baseClips.length === 0 && !isAudioOnly ? { width: "100%", minWidth: 320 } : { width: Math.max(totalWidth, laneEndTime * pxPerSec) + ADD_BUTTON_ROOM_PX, minWidth: isProject && editStore.clips.length === 0 ? viewWidth : undefined }}
            className="relative"
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openTimelineContextMenu(
                { kind: "timeline-empty", timeSec: outputTimeFromClientX(e.clientX) },
                { left: e.clientX, top: e.clientY }
              );
            }}
            onPointerDownCapture={(e) => {
              if (e.button !== 0 || !e.shiftKey || baseClips.length === 0) return;
              const content = trackContentRef.current;
              if (!content) return;
              const rect = content.getBoundingClientRect();
              const x = e.clientX - rect.left;
              const y = e.clientY - rect.top;
              e.stopPropagation();
              content.setPointerCapture(e.pointerId);
              setMarquee({ startX: x, startY: y, curX: x, curY: y, baseSelection: e.ctrlKey || e.metaKey ? selectedClipIds : [] });
            }}
            onPointerMove={(e) => {
              if (!marquee || !trackContentRef.current) return;
              const rect = trackContentRef.current.getBoundingClientRect();
              const curX = Math.max(0, e.clientX - rect.left);
              const curY = Math.max(0, e.clientY - rect.top);
              setMarquee((prev) => (prev ? { ...prev, curX, curY } : prev));
              const minX = Math.min(marquee.startX, curX);
              const maxX = Math.max(marquee.startX, curX);
              if (maxX - minX < 4) return;
              const hit = baseClips
                .filter((_, idx) => {
                  const leftPx = (outputStarts[idx] ?? 0) * pxPerSec;
                  const rightPx = leftPx + (clipDurations[idx] ?? 0) * pxPerSec;
                  return rightPx >= minX && leftPx <= maxX;
                })
                .map((c) => c.id);
              const merged = Array.from(new Set([...marquee.baseSelection, ...hit]));
              setSelectedClipIds(merged);
              if (merged.length > 0) onSelectPipOverlay?.(null);
            }}
            onPointerUp={() => {
              if (marquee) setMarquee(null);
            }}
            onPointerCancel={() => {
              if (marquee) setMarquee(null);
            }}
          >
            {/* Memoized Ruler - represents the *assembled* (playback-order) timeline */}
            <TimelineRuler
              ticks={ticks}
              beatTimes={beatTimes}
              chapterMarks={chapterMarks}
              markers={editStore.markers}
              pxPerSec={pxPerSec}
              onPointerDown={handleScrubPointerDown}
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerEnd}
              onMarkerClick={(marker, rect) => {
                seekToOutputTime(marker.time);
                setActiveMarkerPopover({
                  id: marker.id,
                  left: Math.max(12, Math.min(window.innerWidth - 264, rect.left - 110)),
                  top: Math.max(12, rect.top - 156),
                });
              }}
            />

            {/* Phase 4: Cinetic Timeline Pace Heatmap ribbon */}
            {showPaceHeatmap && paceReport && (
              <TimelinePaceHeatmapBar
                report={paceReport}
                pxPerSec={pxPerSec}
                onSeekToTime={(t) => {
                  setFollowPlayheadMode(true);
                  seekToOutputTime(t);
                }}
                onTightenPace={handleTightenPace}
                onClose={() => setShowPaceHeatmap(false)}
              />
            )}

            {/* Filename / total duration - shown once, independent of which clip currently sits
                first (reordering shouldn't make this label jump between blocks). */}
            <div className="h-5 flex items-center justify-between gap-2 px-1.5 text-[11px] text-neutral-300">
              {renamingInline ? (
                <input
                  autoFocus
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    if (e.key === "Escape") setRenamingInline(false);
                  }}
                  className="flex-1 min-w-0 bg-neutral-900 text-white rounded px-1 border border-blue-400"
                />
              ) : (
                <span className="truncate">{file.name.replace(/\.briefvideo$/i, "")}</span>
              )}
              <span className="tabular-nums shrink-0">{formatTimestamp(totalOutputDuration)}</span>
            </div>

            {/* Track - data-timeline-track marks this as the drop target Dashboard looks for via
                document.elementFromPoint when routing an external (Explorer) file drop; see
                pendingTimelineInsert's doc comment above. */}
            <div
              data-timeline-track="true"
              className={`tl-lane h-16 relative py-1 cursor-pointer ${clipDrag?.isDragging ? "tl-lane-dragging" : ""} ${draggingLibraryFile ? "bg-blue-500/10 outline-dashed outline-2 outline-blue-400 -outline-offset-2" : ""}`}
              onPointerDown={handleScrubPointerDown}
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerEnd}
              onPointerCancel={handleScrubPointerEnd}
              onDragOver={handleTrackDragOver}
              onDrop={handleTrackDrop}
            >
              {/* Clip blocks, laid out sequentially in playback order - click to select (dashed
                  outline), drag past a few px to reorder (see beginClipDrag's comment for why
                  this is pointer-based rather than the HTML5 drag-and-drop API), edge handles
                  below to resize. */}
              {busyMessage && (
                <div
                  className={`absolute right-2 -top-6 z-30 px-2 py-0.5 rounded-full text-[10px] font-medium shadow ring-1 ring-black/40 ${
                    busyMessage.error ? "bg-red-600 text-white" : "bg-neutral-800 text-white/80"
                  }`}
                >
                  {busyMessage.text}
                </div>
              )}
              {isProject && editStore.clips.length === 0 && (
                // Under audio alone the lane runs as long as the song, so the prompt rides along at
                // the visible left edge instead of sitting in the middle of it, off-screen.
                <div
                  className={`absolute inset-1 flex items-center gap-2 rounded border border-dashed border-neutral-600 text-[11px] text-neutral-400 ${
                    isAudioOnly ? "justify-start" : "justify-center"
                  }`}
                >
                  <span className={`flex items-center gap-2 whitespace-nowrap ${isAudioOnly ? "sticky left-3 pl-3" : ""}`}>
                    {isAudioOnly ? "Plays over a blank screen - drop images or videos here, or" : "Drop images or videos here, or"}
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => void handleInsertClipViaPicker()}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-teal-600 text-white hover:bg-teal-500"
                    >
                      <IoAddCircleOutline size={12} /> Add media
                    </button>
                    or
                    <button
                      type="button"
                      title="Start from scratch - a scene of titles, lists, numbers or diagrams that animate from beat to beat"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => void addScene()}
                      className="flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 text-teal-100 hover:bg-white/20"
                    >
                      <IoLayersOutline size={12} /> Add scene
                    </button>
                  </span>
                </div>
              )}
              {/* Trim handles show when they're wanted - hovering a clip or the handle, or on the selected
                  clip - in pure CSS (the handles follow their clip in the DOM), so moving the pointer
                  across the lane never re-renders it. */}
              <style>{TIMELINE_LANE_CSS}</style>
              {laneClips.map((clip, i) => {
                const isPending = clip.id === "__pending__";
                const left = outputStarts[i] * pxPerSec;
                const width = Math.max(1, clipDurations[i] * pxPerSec);
                const inlineScene = clip.sceneId ? renderScenes.find((sc) => sc.id === clip.sceneId) : undefined;
                const isSelected = selectedClipIds.includes(clip.id) || (!!inlineScene && selectedSceneId === inlineScene.id);
                const isDragging = clipDrag?.index === i && clipDrag.isDragging;
                // Lifted and under the pointer while dragged; gliding aside for it otherwise.
                const motion: React.CSSProperties = isDragging
                  ? { transform: `translate(${clipDrag!.currentClientX - clipDrag!.startClientX}px, -3px) scale(1.03)`, zIndex: 40, transition: "box-shadow 160ms ease-out" }
                  : dragPreviewShift
                    ? { transform: `translateX(${dragPreviewShift.get(clip.id) ?? 0}px)`, transition: "transform 200ms cubic-bezier(.2,.8,.2,1)" }
                    : {};
                // Fixed-width tiles (video aspect at THUMB_TILE_HEIGHT), each showing the cached
                // frame nearest the source time at its own center - so tile count, and therefore
                // how many distinct shots are visible, grows with zoom instead of stretching a
                // fixed handful of frames across the clip.
                const tileWidth = nativePixelSize ? Math.max(24, Math.round((THUMB_TILE_HEIGHT * nativePixelSize.width) / nativePixelSize.height)) : 92;
                const tileCount = Math.max(1, Math.ceil(width / tileWidth));
                // Only the tiles in the drawn window - a long clip zoomed in is thousands of them.
                const firstTile = Math.max(0, Math.min(tileCount, Math.floor((drawWindow.from - left) / tileWidth)));
                const lastTile = Math.max(firstTile, Math.min(tileCount, Math.ceil((drawWindow.to - left) / tileWidth)));
                const normPath = (p: string) => p.replace(/\\/g, "/").toLowerCase();
                const isForeignVideo = !inlineScene && !isImageClipPath(clip.sourcePath) && normPath(clip.sourcePath) !== normPath(file.path);
                const clipThumbs = inlineScene || thumbnails.length === 0 || isForeignVideo ? [] : Array.from({ length: lastTile - firstTile }, (_, j) => {
                  const k = firstTile + j;
                  const outputOffset = Math.min((k + 0.5) * tileWidth, width) / pxPerSec;
                  return nearestFrame(thumbnails, Math.min(clip.end, outputOffsetToSource(clip, outputOffset)));
                });
                const tileSpacer = firstTile > 0 ? <div className="shrink-0" style={{ width: firstTile * tileWidth }} /> : null;
                const sceneTitle = inlineScene ? (inlineScene.name ?? (inlineScene.elements.find((el) => el.kind === "text")?.props.text ?? "Scene")) : "";
                const sceneBeatStarts = inlineScene ? stageBeatStarts(inlineScene) : [];
                const sceneLocal = inlineScene ? currentOutputTime - outputStarts[i] : 0;
                const isScenePlayingNow =
                  !!inlineScene &&
                  isPlaying &&
                  sceneLocal >= -1e-4 &&
                  sceneLocal < clipDurations[i] - 1e-4;
                return (
                  <React.Fragment key={clip.id}>
                  <div
                    ref={(el) => {
                      if (el) clipElsRef.current.set(clip.id, el);
                      else clipElsRef.current.delete(clip.id);
                    }}
                    onPointerDown={isPending ? undefined : handleClipPointerDown(baseClips[i], i)}
                    onContextMenu={isPending ? undefined : openClipMenu(baseClips[i])}
                    onPointerMove={toolMode === "razor" ? undefined : handleClipDragMove}
                    onPointerUp={toolMode === "razor" ? undefined : endClipDrag}
                    onPointerCancel={toolMode === "razor" ? undefined : endClipDrag}
                    onDragOver={
                      isPending || inlineScene
                        ? undefined
                        : (e) => {
                            if (
                              peekActiveStudioDrag() ||
                              e.dataTransfer.types.includes(STUDIO_DRAG_MIME)
                            ) {
                              e.preventDefault();
                              e.stopPropagation();
                              e.dataTransfer.dropEffect = "copy";
                              if (studioDropClipId !== clip.id) setStudioDropClipId(clip.id);
                            }
                          }
                    }
                    onDragLeave={() => {
                      if (studioDropClipId === clip.id) setStudioDropClipId(null);
                    }}
                    onDrop={
                      isPending || inlineScene
                        ? undefined
                        : (e) => {
                            const payload = readStudioDrag(e);
                            if (!payload) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setStudioDropClipId(null);
                            endStudioDrag();
                            const targetClip = baseClips[i] ?? clip;
                            setSelectedClipIds([targetClip.id]);
                            if (payload.kind === "transition") {
                              if (i === 0) {
                                editStore.setEdgeTransition("intro", payload.transition);
                              } else {
                                editStore.updateClipsEffects([targetClip.id], {
                                  transitionIn: payload.transition,
                                });
                              }
                            } else if (payload.kind === "look") {
                              editStore.updateClipsEffects([targetClip.id], (c) => ({
                                grade: {
                                  ...(c.grade ?? {}),
                                  look: { name: payload.look, intensity: payload.intensity },
                                },
                              }));
                            } else if (payload.kind === "color-filter") {
                              editStore.updateClipsEffects([targetClip.id], {
                                colorFilter: payload.colorFilter ?? undefined,
                              });
                            } else if (payload.kind === "clip-fx") {
                              editStore.updateClipsEffects([targetClip.id], { fx: payload.fx });
                            } else if (payload.kind === "ken-burns") {
                              editStore.updateClipsEffects([targetClip.id], {
                                kenBurns: payload.kenBurns,
                              });
                            } else if (payload.kind === "style-macro") {
                              editStore.updateClipsEffects([targetClip.id], (c) => {
                                const patch: StoreClipPatch = {};
                                if (payload.patch.colorFilter !== undefined) patch.colorFilter = payload.patch.colorFilter;
                                if (payload.patch.grade !== undefined) patch.grade = payload.patch.grade;
                                if (payload.patch.fx !== undefined) patch.fx = payload.patch.fx;
                                if (payload.patch.kenBurns !== undefined) patch.kenBurns = payload.patch.kenBurns;
                                if (payload.patch.speed !== undefined) patch.speed = payload.patch.speed;
                                if (payload.patch.transitionIn !== undefined && c.id !== editStore.clips[0]?.id) {
                                  patch.transitionIn = payload.patch.transitionIn;
                                }
                                return patch;
                              });
                            }
                          }
                    }
                    title={
                      isPending
                        ? undefined
                        : inlineScene
                        ? `${sceneTitle} (${formatClipLength(clipDurations[i])}) — click to edit scene, drag left/right to reorder with media`
                        : toolMode === "razor"
                        ? `Clip ${i + 1} of ${renderClips.length} — click to split here`
                        : `Clip ${i + 1} of ${renderClips.length} — click to select (Ctrl/Shift-click for more), drag to reorder`
                    }
                    className={`tl-clip group/clip absolute inset-y-1 rounded-md overflow-hidden transition-shadow duration-200 ${
                      inlineScene
                        ? `flex flex-col bg-gradient-to-b ${
                            isSelected || isScenePlayingNow
                              ? "from-teal-700/95 to-teal-900/95"
                              : "from-teal-900/90 to-teal-950/95"
                          } ${isScenePlayingNow && !isSelected ? "ring-1 ring-teal-300/75 shadow-[0_0_12px_rgba(45,212,191,0.3)]" : ""}`
                        : "bg-neutral-900 flex"
                    } ${
                      isPending ? "" : toolMode === "razor" ? "cursor-crosshair" : isDragging ? "cursor-grabbing shadow-[0_10px_24px_rgba(0,0,0,0.55)]" : "cursor-grab"
                    } ${mergingIds?.includes(clip.id) ? "animate-pulse" : ""} ${
                      studioDropClipId === clip.id ? "ring-2 ring-blue-400 shadow-[0_0_16px_rgba(59,130,246,0.55)]" : ""
                    }`}
                    // A hairline gap either side: clips read as separate pictures, not one band.
                    style={{ left: left + CLIP_GAP / 2, width: Math.max(1, width - CLIP_GAP), ...motion }}
                  >
                    {inlineScene ? (
                      <>
                        <div className="flex-1 min-h-0 flex flex-col justify-center gap-0.5 px-2.5">
                          <div className="flex items-center justify-between gap-1 min-w-0">
                            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-white/95 min-w-0">
                              <IoLayersOutline size={12} className="shrink-0 text-teal-200" />
                              <span className="truncate">{sceneTitle}</span>
                            </span>
                            {width >= 104 && (
                              <button
                                type="button"
                                title={
                                  declusterSceneTracks
                                    ? "Collapse declustered elements, effects, beats & sounds"
                                    : "Decluster elements, effects, beats & sounds on timeline"
                                }
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedClipIds([clip.id]);
                                  onSelectScene?.(inlineScene.id);
                                  setDeclusterSceneTracks((v) => !v);
                                }}
                                className={`shrink-0 p-0.5 rounded transition-colors ${
                                  declusterSceneTracks
                                    ? "bg-amber-400/25 text-amber-200 ring-1 ring-amber-300/60"
                                    : "text-teal-200/80 hover:text-white hover:bg-white/15"
                                }`}
                              >
                                <IoGitBranchOutline size={11} />
                              </button>
                            )}
                          </div>
                          <span className="text-[9.5px] text-teal-200/75 tabular-nums truncate">
                            Scene · {inlineScene.beats.length} beat{inlineScene.beats.length === 1 ? "" : "s"} · {inlineScene.elements.length} el{inlineScene.elements.length === 1 ? "" : "s"} · {formatClipLength(clipDurations[i])}
                          </span>
                        </div>
                        <span className="flex gap-px h-[4px] mx-1.5 mb-1.5">
                          {inlineScene.beats.map((b, bi) => {
                            const on = sceneLocal >= sceneBeatStarts[bi] && sceneLocal < sceneBeatStarts[bi] + b.hold;
                            return (
                              <span
                                key={b.id}
                                className={`rounded-full transition-colors duration-150 ${on ? "bg-white" : isSelected ? "bg-amber-200/80" : "bg-teal-300/45"}`}
                                style={{ flexGrow: Math.max(b.hold, 0.01), flexBasis: 0 }}
                              />
                            );
                          })}
                        </span>
                      </>
                    ) : isImageClipPath(clip.sourcePath) ? (
                      <>
                        {tileSpacer}
                        <ImageClipTiles sourcePath={clip.sourcePath} first={firstTile} last={lastTile} tileWidth={tileWidth} />
                      </>
                    ) : isForeignVideo ? (
                      <>
                        {tileSpacer}
                        <ForeignVideoClipTiles clip={clip} first={firstTile} last={lastTile} tileWidth={tileWidth} width={width} pxPerSec={pxPerSec} viewCenter={(drawWindow.from + drawWindow.to) / 2 - left} />
                      </>
                    ) : clipThumbs.length > 0 ? (
                      <>
                        {tileSpacer}
                        {clipThumbs.map((t, ti) =>
                          t ? (
                            <img key={firstTile + ti} src={t.src} className="h-full shrink-0 object-cover" style={{ width: tileWidth }} draggable={false} alt="" />
                          ) : coverThumbnail ? (
                            <img key={firstTile + ti} src={coverThumbnail} className="h-full shrink-0 object-cover opacity-50" style={{ width: tileWidth }} draggable={false} alt="" />
                          ) : (
                            <div key={firstTile + ti} className="h-full shrink-0 bg-neutral-800" style={{ width: tileWidth }} />
                          )
                        )}
                      </>
                    ) : coverThumbnail ? (
                      <img src={coverThumbnail} className="h-full w-full object-cover opacity-60" draggable={false} alt="" />
                    ) : (
                      <div className="h-full w-full bg-neutral-800" />
                    )}
                    {/* Compound Clip Group Banner */}
                    {!inlineScene && clip.groupId && (
                      <div
                        title={`Compound Group: ${clip.groupName || "Compound Clip"}`}
                        className="absolute top-0 left-0 right-0 h-[3px] z-[8] bg-indigo-400 pointer-events-none"
                      />
                    )}
                    {/* Direct Timeline Keyframe Diamonds on V1 Clip */}
                    {!inlineScene && clip.keyframes && clip.keyframes.length > 0 && clipDurations[i] > 0 && (
                      <div className="absolute bottom-1 left-0 right-0 h-3 z-[9] pointer-events-none">
                        {clip.keyframes.map((kf, ki) => {
                          const pct = Math.max(2, Math.min(98, (kf.time / clipDurations[i]) * 100));
                          return (
                            <button
                              key={`${kf.time}-${ki}`}
                              type="button"
                              title={`Clip Keyframe @ ${kf.time.toFixed(2)}s · Zoom ${kf.zoom.toFixed(2)}× (${kf.easing})`}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedClipIds([clip.id]);
                                void editorCtx?.commandBus.dispatch(
                                  { type: "transport.seek", outputTime: outputStarts[i] + kf.time },
                                  "ui"
                                );
                              }}
                              style={{ left: `${pct}%` }}
                              className="pointer-events-auto absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 bg-amber-400 hover:bg-white ring-1 ring-black/70 shadow transition-transform hover:scale-125"
                            />
                          );
                        })}
                      </div>
                    )}
                    {/* Multi-clip drag badge */}
                    {isDragging && selectedClipIds.length > 1 && selectedClipIds.includes(clip.id) && (
                      <div className="absolute inset-0 z-30 flex items-center justify-center bg-blue-600/35 pointer-events-none">
                        <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-semibold shadow">
                          Moving {selectedClipIds.length} clips
                        </span>
                      </div>
                    )}
                    {/* What's on this clip - look, colour, effect, motion, speed, framing, sound -
                        as small badges; clicking them opens the clip's effects. Inline Scene clips
                        omit the blank-frame Muted badge so it never crowds the scene title, while
                        still clearly showing any applied Visual FX (e.g. RGB split) or Color Look. */}
                    {!isPending &&
                      (() => {
                        const badges = clipEffectBadges(baseClips[i] ?? clip, {
                          look: (name) => GRADE_LOOKS.find((l) => l.value === name)?.label,
                          fx: (kind) => CLIP_FX.find((f) => f.value === kind)?.label,
                        }).filter((b) => !inlineScene || b.key !== "muted");
                        if (!badges.length) return null;
                        const summary = badges.map((b) => b.label).join(" · ");
                        return (
                          <button
                            type="button"
                            title={`${summary} - click to edit or remove this clip's effects`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setSelectedClipIds([clip.id]);
                              setEffectsPopoverAnchor({ left: rect.left, top: rect.bottom + 4, triggerTop: rect.top });
                            }}
                            className={`absolute top-0.5 ${inlineScene ? "right-1" : "left-0.5"} z-[6] flex gap-0.5 overflow-hidden rounded-sm hover:ring-1 hover:ring-white/70`}
                            style={{ maxWidth: Math.max(0, width - 8) }}
                          >
                            {badges.map((b) => (
                              <span key={b.key} className={`shrink-0 px-1 rounded-sm text-[8.5px] leading-[13px] font-semibold tracking-wide whitespace-nowrap ${BADGE_TONES[b.tone]}`}>
                                {b.label}
                              </span>
                            ))}
                          </button>
                        );
                      })()}
                    {!isPending && !isImageClipPath(clip.sourcePath) && (
                      <ClipWaveform
                        sourcePath={clip.sourcePath}
                        trimStart={clip.start}
                        trimEnd={clip.end}
                        sourceDuration={editStore.getSourceDuration(clip.sourcePath)}
                        widthPx={width}
                        heightPx={20}
                        visible={[drawWindow.from - left, drawWindow.to - left]}
                      />
                    )}
                    {/* The edge, drawn over the pictures (an inset outline on the clip itself would
                        sit under them): a faint line normally, brighter on hover, yellow selected. */}
                    <span
                      className={`pointer-events-none absolute inset-0 z-[7] rounded-md ring-inset transition-shadow duration-150 ${
                        isSelected || isDragging ? "ring-2 ring-amber-400" : "ring-1 ring-white/10 group-hover/clip:ring-white/35"
                      }`}
                    />
                    {/* The selected clip's length, where it doesn't crowd the pictures. */}
                    {isSelected && !isPending && width >= 56 && (
                      <span className="pointer-events-none absolute bottom-1 right-2 z-[7] px-1 rounded-sm bg-black/70 text-[9px] leading-[13px] font-semibold tabular-nums text-amber-300">
                        {formatClipLength(clipDurations[i])}
                      </span>
                    )}
                  </div>
                  {!isPending && (
                    <>
                      {/* Trim handles - siblings right after their clip (not inside it, so grabbing one
                          can't start the clip's reorder drag; and right after it, so CSS can reveal them
                          on the clip's hover). A wide, invisible grab area; what shows is a slim grip on
                          hover, or a yellow bracket on the selected clip. */}
                      <div
                        onPointerDown={beginResizeDrag(baseClips[i], i, "start")}
                        onPointerMove={handleResizeDragMove}
                        onPointerUp={endResizeDrag}
                        onPointerCancel={endResizeDrag}
                        title={isImageClipPath(clip.sourcePath) ? "Drag to change how long this image shows" : "Drag to trim this clip's start"}
                        data-on={isSelected ? "true" : undefined}
                        // Selected, above the cut's transition button: pulling the edge is what matters then.
                        className={`tl-h absolute inset-y-1 ${isSelected ? "z-[12]" : "z-10"} flex items-center justify-start cursor-ew-resize`}
                        style={{ left: left + CLIP_GAP / 2, width: HANDLE_GRAB_PX }}
                      >
                        <span className={isSelected ? "tl-bracket tl-bracket-start" : "tl-grip ml-[3px]"} />
                      </div>
                      <div
                        onPointerDown={beginResizeDrag(baseClips[i], i, "end")}
                        onPointerMove={handleResizeDragMove}
                        onPointerUp={endResizeDrag}
                        onPointerCancel={endResizeDrag}
                        title={isImageClipPath(clip.sourcePath) ? "Drag to change how long this image shows" : "Drag to trim this clip's end"}
                        data-on={isSelected ? "true" : undefined}
                        className={`tl-h absolute inset-y-1 ${isSelected ? "z-[12]" : "z-10"} flex items-center justify-end cursor-ew-resize`}
                        style={{ left: left + width - CLIP_GAP / 2 - HANDLE_GRAB_PX, width: HANDLE_GRAB_PX }}
                      >
                        <span className={isSelected ? "tl-bracket tl-bracket-end" : "tl-grip mr-[3px]"} />
                      </div>
                    </>
                  )}
                  </React.Fragment>
                );
              })}

              {/* "+" right after the last clip - the quick way to keep adding images/videos to the
                  end, without hunting for "Insert" in the track menu. Pointer-down is stopped so it
                  doesn't also scrub the playhead under it. */}
              {laneClips.length > 0 && !resizeDrag && !clipDrag?.isDragging && (
                <button
                  type="button"
                  title="Add images or videos to the end"
                  aria-label="Add images or videos to the end"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void handleInsertClipViaPicker(true)}
                  className="absolute top-1/2 -translate-y-1/2 w-9 h-9 rounded-full flex items-center justify-center bg-neutral-800 border border-dashed border-teal-500/70 text-teal-400 shadow-sm hover:bg-teal-500 hover:text-white hover:border-solid hover:border-teal-400 hover:scale-105 active:scale-95 transition-all"
                  style={{ left: totalOutputDuration * pxPerSec + 10 }}
                >
                  <IoAdd size={20} />
                </button>
              )}

              {/* Transitions - at each boundary where the clip on the RIGHT has transitionIn set: a band
                  over the stretch of that clip the transition plays across (its first `d` seconds -
                  see transition_fold_step), the boundary marker, and the transition's name in small
                  type under the cut. The name opens that clip's menu, to change or remove it. */}
              {laneClips.map((clip, i) => {
                if (i === 0 || clip.id === "__pending__" || !clip.transitionIn) return null;
                if (mergingIds?.includes(clip.id) && i > firstMergingIndex) return null; // the merge's Cancel sits there
                const left = outputStarts[i] * pxPerSec;
                const label = TRANSITION_PRESETS.find((p) => p.value === clip.transitionIn?.type)?.label ?? "Transition";
                const seconds = transitionDuration(clip);
                return (
                  <React.Fragment key={`transition-${clip.id}`}>
                    {/* The stretch it plays over, as a soft light on the incoming clip. */}
                    <div
                      className="absolute inset-y-1 rounded-r pointer-events-none z-[5] bg-gradient-to-r from-white/20 to-white/0"
                      style={{ left, width: seconds * pxPerSec }}
                    />
                    {/* A small white button on the cut itself. */}
                    <div
                      title={`${label} · ${seconds.toFixed(1)}s`}
                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-[18px] h-[18px] flex items-center justify-center rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.5)] ring-1 ring-black/30 z-[11] pointer-events-none"
                      style={{ left }}
                    >
                      <IoSwapHorizontalOutline size={10} className="text-neutral-800" />
                    </div>
                    <button
                      type="button"
                      title={`${label} · ${seconds.toFixed(1)}s - click to change`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => openClipMenu(baseClips[i])(e)}
                      className="absolute z-20 -translate-x-1/2 px-1.5 rounded-full bg-neutral-800/95 text-[9px] leading-[13px] font-medium text-neutral-100 whitespace-nowrap shadow ring-1 ring-white/10 hover:bg-neutral-700"
                      style={{ left, bottom: -6 }}
                    >
                      {label}
                    </button>
                  </React.Fragment>
                );
              })}

              {/* The video's intro / outro (EdgeTransitions): the same soft light over the stretch it
                  plays across - the first or last seconds of the whole video - and its name under
                  that edge, which opens the edge clip's Transition tab. */}
              {laneClips.length > 0 &&
                !laneClips.some((c) => c.id === "__pending__") &&
                (["intro", "outro"] as const).map((edge) => {
                  const transition = editStore.edgeTransitions[edge];
                  const seconds = edgeTransitionWindows(editStore.edgeTransitions, totalOutputDuration)[edge];
                  if (!transition || seconds === null) return null;
                  const intro = edge === "intro";
                  const width = seconds * pxPerSec;
                  const left = intro ? 0 : totalOutputDuration * pxPerSec - width;
                  const name = TRANSITION_PRESETS.find((p) => p.value === transition.type)?.label ?? "Transition";
                  const label = `${intro ? "Intro" : "Outro"} · ${name}`;
                  const edgeClip = intro ? baseClips[0] : baseClips[baseClips.length - 1];
                  return (
                    <React.Fragment key={`edge-${edge}`}>
                      <div
                        className={`absolute inset-y-1 pointer-events-none z-[5] ${intro ? "rounded-l-md bg-gradient-to-r" : "rounded-r-md bg-gradient-to-l"} from-white/25 to-white/0`}
                        style={{ left, width }}
                      />
                      <div
                        className="absolute top-1/2 -translate-y-1/2 w-[18px] h-[18px] flex items-center justify-center rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.5)] ring-1 ring-black/30 z-[11] pointer-events-none"
                        style={intro ? { left: 3 } : { left: left + width - 21 }}
                      >
                        <IoSwapHorizontalOutline size={10} className="text-neutral-800" />
                      </div>
                      <button
                        type="button"
                        title={`${label} · ${seconds.toFixed(1)}s - click to change`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          if (!edgeClip) return;
                          rememberTransitionTab();
                          setSelectedClipId(edgeClip.id);
                          setEffectsPopoverAnchor(null);
                          const anchor = { left: e.clientX, top: e.clientY - 8 };
                          requestAnimationFrame(() => setEffectsPopoverAnchor(anchor));
                        }}
                        className="absolute z-20 px-1.5 rounded-full bg-neutral-800/95 text-[9px] leading-[13px] font-medium text-neutral-100 whitespace-nowrap shadow ring-1 ring-white/10 hover:bg-neutral-700"
                        style={intro ? { left: 2, bottom: -6 } : { right: `calc(100% - ${left + width - 2}px)`, bottom: -6 }}
                      >
                        {label}
                      </button>
                    </React.Fragment>
                  );
                })}

              {/* Sound on every cut: where each sound is. On a transition, a small amber dot on its
                  button; on a plain cut, an amber speaker of its own - which opens that cut's
                  Transition tab, where its sound is picked. */}
              {cutCues.length > 0 &&
                !laneClips.some((c) => c.id === "__pending__") &&
                cutCues.map((cue) => {
                  const index = cue.key === "intro" ? 0 : cue.key === "outro" ? baseClips.length - 1 : baseClips.findIndex((c) => c.id === cue.key);
                  if (index < 0) return null;
                  const name = cutSoundLabel(cue.soundId);
                  // The button it sits on: the cut's (or the intro's / outro's).
                  const onButton = cue.key === "intro" || cue.key === "outro" || !!baseClips[index].transitionIn;
                  const x =
                    cue.key === "intro" ? 3 + 9 : cue.key === "outro" ? totalOutputDuration * pxPerSec - 21 + 9 : (outputStarts[index] ?? 0) * pxPerSec;
                  if (onButton) {
                    return (
                      <span
                        key={`cutsound-${cue.key}`}
                        title={`Sound: ${name}`}
                        className="absolute z-[13] w-[9px] h-[9px] rounded-full bg-amber-400 ring-[1.5px] ring-neutral-900 pointer-events-none"
                        style={{ left: x + 4, top: "calc(50% - 13px)" }}
                      />
                    );
                  }
                  return (
                    <button
                      key={`cutsound-${cue.key}`}
                      type="button"
                      title={`Sound: ${name} - click to change`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        rememberTransitionTab();
                        setSelectedClipId(baseClips[index].id);
                        setEffectsPopoverAnchor(null);
                        const anchor = { left: e.clientX, top: e.clientY - 8 };
                        requestAnimationFrame(() => setEffectsPopoverAnchor(anchor));
                      }}
                      className="absolute z-[13] top-1/2 -translate-y-1/2 -translate-x-1/2 w-4 h-4 flex items-center justify-center rounded-full bg-amber-400 text-neutral-900 shadow-[0_1px_4px_rgba(0,0,0,0.5)] ring-1 ring-black/30 hover:scale-110 transition-transform"
                      style={{ left: x }}
                    >
                      <IoVolumeHighOutline size={9} />
                    </button>
                  );
                })}

              {/* A rendered merge in progress: a fast spinner on every break point between the clips it's
                  joining, and a Cancel under each (where a transition's name usually sits) that stops
                  the render and leaves the timeline as it was. */}
              {mergingIds &&
                renderClips.map((clip, i) => {
                  if (i <= firstMergingIndex || !mergingIds.includes(clip.id)) return null;
                  const left = outputStarts[i] * pxPerSec;
                  return (
                    <React.Fragment key={`merging-${clip.id}`}>
                      <div className="absolute inset-y-1 z-30 -translate-x-1/2 flex items-center justify-center pointer-events-none" style={{ left }}>
                        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-black/60">
                          <SpokeWheel />
                        </span>
                      </div>
                      <button
                        type="button"
                        title="Stop merging - the clips stay as they were"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => editStore.cancelMerge()}
                        className="absolute z-30 -translate-x-1/2 px-1.5 rounded-sm bg-neutral-700 text-[9px] leading-[13px] font-medium text-white whitespace-nowrap shadow ring-1 ring-black/40 hover:bg-red-600"
                        style={{ left, bottom: -6 }}
                      >
                        Cancel
                      </button>
                    </React.Fragment>
                  );
                })}

            </div>

            {/* Declustered Motion Scene sub-lanes: Beats, Sounds (SFX), Effects (FX), and per-Element
                time-aligned bars + beat keyframe diamonds synced 1:1 with pxPerSec & playhead. */}
            {declusterSceneTracks && declusteredSceneEntries.length > 0 && (
              <DeclusteredSceneTracks
                entries={declusteredSceneEntries}
                activeSceneId={activeSequenceTarget?.scene?.id ?? selectedSceneId ?? null}
                pxPerSec={pxPerSec}
                currentOutputTime={currentOutputTime}
                isPlaying={isPlaying}
                followPlayhead={isPlaying || followPlayheadMode}
                selectedElementIds={editorCtx?.selectedSceneElementIds ?? []}
                onCloseDecluster={() => setDeclusterSceneTracks(false)}
                onSelectBeat={handleSelectDeclusteredBeat}
                onSelectElement={handleSelectStageElementFromTimeline}
                onSelectSceneOnly={handleSelectDeclusteredSceneOnly}
                onContextMenuTarget={openTimelineContextMenu}
                onResizeBeatHold={handleResizeDeclusteredBeatHold}
                onScrubElementDelay={handleScrubDeclusteredElementDelay}
                beatTimes={beatTimes}
                onSnapSceneToMusic={handleSnapSceneToMusic}
                onToggleAudioReactivePulse={handleToggleAudioReactivePulse}
              />
            )}

            {/* Text-overlay lane - chips positioned/sized by time (not source-time, since
                overlays have no source file of their own), sharing the same pxPerSec scale as
                the clip track above. Whole-chip drag retimes both edges together (moveTextOverlayTime);
                the two edge handles retime just one side (resizeTextOverlayTime) - same
                move-vs-resize split as the clip track, adapted from beginClipDrag/beginResizeDrag. */}
            <div className={`h-8 relative border-t border-neutral-800 ${renderOverlays.length === 0 ? "hidden" : ""}`}>
              <div className="sticky left-0 z-20 inline-flex items-center h-full pl-1.5 pr-2 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent pointer-events-none">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-purple-300/80">Text</span>
              </div>
              {renderOverlays.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = Math.max(1, (overlay.endTime - overlay.startTime) * pxPerSec);
                const isSelected = selectedOverlayId === overlay.id;
                return (
                  <div
                    key={overlay.id}
                    onPointerDown={beginOverlayDrag(overlay)}
                    onPointerMove={handleOverlayDragMove}
                    onPointerUp={endOverlayDrag}
                    onPointerCancel={endOverlayDrag}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectOverlay?.(overlay.id);
                      openTimelineContextMenu(
                        { kind: "text-overlay", overlay },
                        { left: e.clientX, top: e.clientY }
                      );
                    }}
                    title={overlay.text || "Text overlay"}
                    className={`absolute inset-y-1 rounded overflow-hidden border-2 bg-neutral-800 flex items-center px-2 text-[11px] text-white truncate cursor-grab active:cursor-grabbing ${
                      isSelected ? "border-dashed border-white" : "border-purple-400"
                    }`}
                    style={{ left, width }}
                  >
                    {overlay.text || "Text"}
                  </div>
                );
              })}
              {renderOverlays.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = (overlay.endTime - overlay.startTime) * pxPerSec;
                return (
                  <React.Fragment key={`overlay-resize-${overlay.id}`}>
                    <div
                      onPointerDown={beginOverlayResizeDrag(overlay, "start")}
                      onPointerMove={handleOverlayResizeDragMove}
                      onPointerUp={endOverlayResizeDrag}
                      onPointerCancel={endOverlayResizeDrag}
                      title="Drag to retime this overlay's start"
                      className="absolute inset-y-1 w-2 -ml-1 bg-purple-400 hover:bg-purple-300 rounded cursor-ew-resize z-10"
                      style={{ left }}
                    />
                    <div
                      onPointerDown={beginOverlayResizeDrag(overlay, "end")}
                      onPointerMove={handleOverlayResizeDragMove}
                      onPointerUp={endOverlayResizeDrag}
                      onPointerCancel={endOverlayResizeDrag}
                      title="Drag to retime this overlay's end"
                      className="absolute inset-y-1 w-2 -ml-1 bg-purple-400 hover:bg-purple-300 rounded cursor-ew-resize z-10"
                      style={{ left: left + width }}
                    />
                  </React.Fragment>
                );
              })}
            </div>

            {/* Image-overlay lane - automatically stacks overlapping image overlays into visible
                sub-lanes so stacked duplicates are never hidden behind one another. */}
            {(() => {
              const laneEnds: number[] = [];
              const laneById = new Map<string, number>();
              const sortedImgs = [...renderImageOverlays].sort((a, b) => a.startTime - b.startTime);
              for (const ov of sortedImgs) {
                let lane = laneEnds.findIndex((endT) => endT <= ov.startTime + 0.01);
                if (lane < 0) {
                  lane = laneEnds.length;
                  laneEnds.push(ov.endTime);
                } else {
                  laneEnds[lane] = ov.endTime;
                }
                laneById.set(ov.id, lane);
              }
              const laneCount = Math.max(1, laneEnds.length);
              const rowH = 30;
              const imgDisplayName = (overlay: (typeof renderImageOverlays)[number]) => {
                if (overlay.asset) return assetEntry(overlay.asset.kind).label;
                const refPath = overlay.originalSrc && !overlay.originalSrc.startsWith("data:") ? overlay.originalSrc : overlay.src;
                if (refPath.startsWith("data:")) return overlay.originalSrc ? "Image (transparent)" : "Image";
                const base = refPath.split(/[\\/]/).pop() ?? refPath;
                return overlay.originalSrc ? `${base} (cutout)` : base;
              };
              return (
                <div
                  className={`relative border-t border-neutral-800 ${renderImageOverlays.length === 0 ? "hidden" : ""}`}
                  style={{ height: laneCount * rowH }}
                >
                  <div className="sticky left-0 z-20 inline-flex items-center h-7 pl-1.5 pr-2 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent pointer-events-none">
                    <span className="text-[9px] font-semibold uppercase tracking-wider text-amber-300/80">
                      Image{renderImageOverlays.length > 1 ? ` · ${renderImageOverlays.length}` : ""}
                    </span>
                  </div>
                  {renderImageOverlays.map((overlay) => {
                    const left = overlay.startTime * pxPerSec;
                    const width = Math.max(1, (overlay.endTime - overlay.startTime) * pxPerSec);
                    const isSelected = selectedImageOverlayId === overlay.id;
                    const fileName = imgDisplayName(overlay);
                    const lane = laneById.get(overlay.id) ?? 0;
                    const top = lane * rowH + 3;
                    return (
                      <div
                        key={overlay.id}
                        onPointerDown={beginImageOverlayDrag(overlay)}
                        onPointerMove={handleImageOverlayDragMove}
                        onPointerUp={endImageOverlayDrag}
                        onPointerCancel={endImageOverlayDrag}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onSelectImageOverlay?.(overlay.id);
                          openTimelineContextMenu(
                            { kind: "image-overlay", overlay },
                            { left: e.clientX, top: e.clientY }
                          );
                        }}
                        title={fileName}
                        className={`absolute rounded overflow-hidden border-2 bg-neutral-800 flex items-center gap-1 px-2 text-[11px] text-white truncate cursor-grab active:cursor-grabbing ${
                          isSelected ? "border-dashed border-white z-10" : "border-amber-400"
                        }`}
                        style={{ left, width, top, height: rowH - 6 }}
                      >
                        {overlay.asset ? <IoShapesOutline size={11} className="shrink-0" /> : <IoImageOutline size={11} className="shrink-0" />}
                        {fileName}
                      </div>
                    );
                  })}
                  {renderImageOverlays.map((overlay) => {
                    const left = overlay.startTime * pxPerSec;
                    const width = (overlay.endTime - overlay.startTime) * pxPerSec;
                    const lane = laneById.get(overlay.id) ?? 0;
                    const top = lane * rowH + 3;
                    return (
                      <React.Fragment key={`image-overlay-resize-${overlay.id}`}>
                        <div
                          onPointerDown={beginImageOverlayResizeDrag(overlay, "start")}
                          onPointerMove={handleImageOverlayResizeDragMove}
                          onPointerUp={endImageOverlayResizeDrag}
                          onPointerCancel={endImageOverlayResizeDrag}
                          title="Drag to retime this image's start"
                          className="absolute w-2 -ml-1 bg-amber-400 hover:bg-amber-300 rounded cursor-ew-resize z-20"
                          style={{ left, top, height: rowH - 6 }}
                        />
                        <div
                          onPointerDown={beginImageOverlayResizeDrag(overlay, "end")}
                          onPointerMove={handleImageOverlayResizeDragMove}
                          onPointerUp={endImageOverlayResizeDrag}
                          onPointerCancel={endImageOverlayResizeDrag}
                          title="Drag to retime this image's end"
                          className="absolute w-2 -ml-1 bg-amber-400 hover:bg-amber-300 rounded cursor-ew-resize z-20"
                          style={{ left: left + width, top, height: rowH - 6 }}
                        />
                      </React.Fragment>
                    );
                  })}
                </div>
              );
            })()}

            {/* Blur-overlay lane - same time-based chip/drag/resize pattern as the text/image
                lanes above, sky-blue instead of purple/amber and with no filename/text to show. */}
            <div className={`h-8 relative border-t border-neutral-800 ${renderBlurOverlays.length === 0 ? "hidden" : ""}`}>
              <div className="sticky left-0 z-20 inline-flex items-center gap-1 h-full pl-1.5 pr-2.5 bg-gradient-to-r from-neutral-950 via-neutral-950/95 to-transparent pointer-events-none">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-sky-300/85">
                  Blur{renderBlurOverlays.length > 1 ? ` · ${renderBlurOverlays.length}` : ""}
                </span>
                <button
                  type="button"
                  title={`Remove all ${renderBlurOverlays.length} blur region${renderBlurOverlays.length === 1 ? "" : "s"} (Ctrl+Z to undo)`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    editStore.clearAllBlurOverlays();
                    onSelectBlurOverlay?.(null);
                  }}
                  className="pointer-events-auto p-0.5 rounded text-neutral-400 hover:text-red-400 hover:bg-red-500/15 transition-colors"
                >
                  <IoTrashOutline size={11} />
                </button>
              </div>
              {renderBlurOverlays.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = Math.max(1, (overlay.endTime - overlay.startTime) * pxPerSec);
                const isSelected = selectedBlurOverlayId === overlay.id;
                return (
                  <div
                    key={overlay.id}
                    onPointerDown={beginBlurOverlayDrag(overlay)}
                    onPointerMove={handleBlurOverlayDragMove}
                    onPointerUp={endBlurOverlayDrag}
                    onPointerCancel={endBlurOverlayDrag}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectBlurOverlay?.(overlay.id);
                      setBlurChipMenu({ id: overlay.id, left: e.clientX, top: e.clientY });
                    }}
                    title="Blur region — right-click for delete / clear all"
                    className={`absolute inset-y-1 rounded overflow-hidden border-2 bg-neutral-800 flex items-center gap-1 px-2 text-[11px] text-white truncate cursor-grab active:cursor-grabbing ${
                      isSelected ? "border-dashed border-white" : "border-sky-400"
                    }`}
                    style={{ left, width }}
                  >
                    <MdBlurOn size={12} className="shrink-0" />
                    Blur
                  </div>
                );
              })}
              {blurChipMenu &&
                createPortal(
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{
                      position: "fixed",
                      left: Math.min(blurChipMenu.left, window.innerWidth - 190),
                      top: Math.max(8, blurChipMenu.top - 104),
                      zIndex: 9999,
                    }}
                    className="w-44 py-1 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-xl ring-1 ring-white/15 text-xs text-white"
                  >
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 hover:bg-white/10 transition-colors"
                      onClick={() => {
                        const copyId = editStore.duplicateBlurOverlay(blurChipMenu.id);
                        if (copyId) onSelectBlurOverlay?.(copyId);
                        setBlurChipMenu(null);
                      }}
                    >
                      Duplicate blur
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 hover:bg-white/10 text-red-300 transition-colors"
                      onClick={() => {
                        editStore.deleteBlurOverlay(blurChipMenu.id);
                        if (selectedBlurOverlayId === blurChipMenu.id) onSelectBlurOverlay?.(null);
                        setBlurChipMenu(null);
                      }}
                    >
                      Delete this blur
                    </button>
                    {renderBlurOverlays.length > 1 && (
                      <>
                        <div className="my-1 border-t border-white/10" />
                        <button
                          type="button"
                          className="w-full text-left px-3 py-1.5 hover:bg-red-500/20 text-red-400 font-medium transition-colors"
                          onClick={() => {
                            editStore.clearAllBlurOverlays();
                            onSelectBlurOverlay?.(null);
                            setBlurChipMenu(null);
                          }}
                        >
                          Clear all blurs ({renderBlurOverlays.length})
                        </button>
                      </>
                    )}
                  </div>,
                  document.body
                )}
              {renderBlurOverlays.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = (overlay.endTime - overlay.startTime) * pxPerSec;
                return (
                  <React.Fragment key={`blur-overlay-resize-${overlay.id}`}>
                    <div
                      onPointerDown={beginBlurOverlayResizeDrag(overlay, "start")}
                      onPointerMove={handleBlurOverlayResizeDragMove}
                      onPointerUp={endBlurOverlayResizeDrag}
                      onPointerCancel={endBlurOverlayResizeDrag}
                      title="Drag to retime this blur region's start"
                      className="absolute inset-y-1 w-2 -ml-1 bg-sky-400 hover:bg-sky-300 rounded cursor-ew-resize z-10"
                      style={{ left }}
                    />
                    <div
                      onPointerDown={beginBlurOverlayResizeDrag(overlay, "end")}
                      onPointerMove={handleBlurOverlayResizeDragMove}
                      onPointerUp={endBlurOverlayResizeDrag}
                      onPointerCancel={endBlurOverlayResizeDrag}
                      title="Drag to retime this blur region's end"
                      className="absolute inset-y-1 w-2 -ml-1 bg-sky-400 hover:bg-sky-300 rounded cursor-ew-resize z-10"
                      style={{ left: left + width }}
                    />
                  </React.Fragment>
                );
              })}
            </div>

            {/* Overlay Stage scene lane - only shown for scenes explicitly placed in Overlay mode
                (inline scenes live directly side-by-side on the main timeline lane above). */}
            {(() => {
              const inlineSceneIds = new Set(baseClips.map((c) => c.sceneId).filter((id): id is string => Boolean(id)));
              const overlayScenes = renderScenes.filter((sc) => !inlineSceneIds.has(sc.id));
              const ROW = 32;
              const rowEnds: number[] = [];
              const rowOf = new Map<string, number>();
              for (const sc of [...overlayScenes].sort((a, b) => a.startTime - b.startTime)) {
                const end = sc.startTime + sceneDuration(sc);
                let r = rowEnds.findIndex((e) => e <= sc.startTime + 1e-6);
                if (r < 0) r = rowEnds.push(end) - 1;
                else rowEnds[r] = end;
                rowOf.set(sc.id, r);
              }
              return (
                <div
                  className={`tl-lane relative border-t border-neutral-800 ${sceneDrag?.isDragging || sceneEdgeDrag ? "tl-lane-dragging" : ""} ${overlayScenes.length === 0 ? "hidden" : ""}`}
                  style={{ height: Math.max(1, rowEnds.length) * ROW }}
                >
                  <div className="sticky left-0 z-20 inline-flex items-center h-8 pl-1.5 pr-2 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent pointer-events-none">
                    <span className="text-[9px] font-semibold uppercase tracking-wider text-teal-300/80">Stage</span>
                  </div>
                  {overlayScenes.map((sc) => {
                    const duration = sceneDuration(sc);
                    // Inset by half the gap each side, as clips and audio pieces are.
                    const fullWidth = Math.max(1, duration * pxPerSec);
                    const inset = fullWidth > CLIP_GAP * 4 ? CLIP_GAP / 2 : 0;
                    const left = sc.startTime * pxPerSec + inset;
                    const width = fullWidth - 2 * inset;
                    const top = (rowOf.get(sc.id) ?? 0) * ROW + 3;
                    const height = ROW - 6;
                    const isSelected = selectedSceneId === sc.id;
                    const isDragging = sceneDrag?.isDragging === true && sceneDrag.id === sc.id;
                    const starts = stageBeatStarts(sc);
                    const local = currentOutputTime - sc.startTime;
                    const title = sc.name ?? (sc.elements.find((el) => el.kind === "text")?.props.text ?? "Scene");
                    return (
                      <React.Fragment key={sc.id}>
                        <div
                          onPointerDown={beginSceneDrag(sc)}
                          onPointerMove={handleSceneDragMove}
                          onPointerUp={endSceneDrag}
                          onPointerCancel={endSceneDrag}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onSelectScene?.(sc.id);
                            openTimelineContextMenu(
                              { kind: "scene", scene: sc, startSec: sc.startTime },
                              { left: e.clientX, top: e.clientY }
                            );
                          }}
                          title={`${title} - ${sc.beats.length} beat${sc.beats.length === 1 ? "" : "s"}, ${duration.toFixed(1)}s. Drag to move it.`}
                          className={`tl-clip group/scene absolute rounded-md overflow-hidden flex flex-col cursor-grab active:cursor-grabbing bg-gradient-to-b ${
                            isSelected ? "from-teal-700/90 to-teal-900/90" : "from-teal-900/80 to-teal-950/90"
                          } ${isDragging ? "z-20 shadow-[0_6px_16px_rgba(0,0,0,0.55)]" : ""}`}
                          style={{ left, width, top, height, transform: isDragging ? "translateY(-2px)" : undefined, transition: "box-shadow 150ms, transform 150ms" }}
                        >
                          <span className="flex-1 min-h-0 flex items-center gap-1 px-2 text-[11px] font-medium text-white/95">
                            <IoLayersOutline size={11} className="shrink-0 text-teal-200" />
                            <span className="truncate">{title}</span>
                          </span>
                          {/* The beats, each as long as it holds; the one under the playhead lit. */}
                          <span className="flex gap-px h-[4px] mx-1 mb-1">
                            {sc.beats.map((b, i) => {
                              const on = local >= starts[i] && local < starts[i] + b.hold;
                              return (
                                <span
                                  key={b.id}
                                  className={`rounded-full transition-colors duration-150 ${on ? "bg-white" : isSelected ? "bg-amber-200/70" : "bg-teal-300/45"}`}
                                  style={{ flexGrow: Math.max(b.hold, 0.01), flexBasis: 0 }}
                                />
                              );
                            })}
                          </span>
                          {/* The edge, as the clips' and audio's: faint, brighter on hover, yellow selected. */}
                          <span
                            className={`pointer-events-none absolute inset-0 z-[7] rounded-md ring-inset transition-shadow duration-150 ${
                              isSelected || isDragging ? "ring-2 ring-amber-400" : "ring-1 ring-teal-300/25 group-hover/scene:ring-white/40"
                            }`}
                          />
                          {isSelected && width >= 72 && (
                            <span className="pointer-events-none absolute top-0.5 right-3 z-[7] px-1 rounded-sm bg-black/60 text-[9px] leading-[13px] font-semibold tabular-nums text-amber-300">
                              {formatClipLength(duration)}
                            </span>
                          )}
                        </div>
                        {/* The end handle - right after its scene, so CSS reveals it on hover: a grip,
                            or the yellow bracket once selected. */}
                        <div
                          onPointerDown={beginSceneEdgeDrag(sc, "end")}
                          onPointerMove={handleSceneEdgeDragMove}
                          onPointerUp={endSceneEdgeDrag}
                          onPointerCancel={endSceneEdgeDrag}
                          title="Drag to change how long the last beat holds"
                          data-on={isSelected ? "true" : undefined}
                          className={`tl-h absolute ${isSelected ? "z-[12]" : "z-10"} flex items-center justify-end cursor-ew-resize`}
                          style={{ left: left + width - HANDLE_GRAB_PX, top, height, width: HANDLE_GRAB_PX }}
                        >
                          <span className={isSelected ? "tl-bracket tl-bracket-end" : "tl-grip mr-[3px]"} />
                        </div>
                        {/* Where one beat gives way to the next: a faint notch down by the beats (clear of the
                            title), a bright full-height line on hover -
                            drag it to change how long the beat before holds. */}
                        {starts.slice(1).map((at, i) => (
                          <div
                            key={sc.beats[i + 1].id}
                            onPointerDown={beginSceneEdgeDrag(sc, i)}
                            onPointerMove={handleSceneEdgeDragMove}
                            onPointerUp={endSceneEdgeDrag}
                            onPointerCancel={endSceneEdgeDrag}
                            title={`Beat ${i + 2} begins here - drag to change how long beat ${i + 1} holds`}
                            className="group absolute w-2 -ml-1 cursor-ew-resize z-10 flex justify-center items-end pb-[3px] hover:pb-0"
                            style={{ left: left + at * pxPerSec, top, height }}
                          >
                            <span className={`w-px rounded-full transition-all duration-100 h-[9px] group-hover:h-full group-hover:w-[2px] ${isSelected ? "bg-amber-200/60 group-hover:bg-amber-300" : "bg-white/25 group-hover:bg-white/80"}`} />
                          </div>
                        ))}
                      </React.Fragment>
                    );
                  })}
                </div>
              );
            })()}

            {/* Adjustment-layer lane - violet; the chip names what the layer does. */}
            <div className={`h-8 relative border-t border-neutral-800 ${renderAdjustmentLayers.length === 0 ? "hidden" : ""}`}>
              <div className="sticky left-0 z-20 inline-flex items-center h-full pl-1.5 pr-2 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent pointer-events-none">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-violet-300/80">FX</span>
              </div>
              {renderAdjustmentLayers.map((layer) => {
                const left = layer.startTime * pxPerSec;
                const width = Math.max(1, (layer.endTime - layer.startTime) * pxPerSec);
                const isSelected = selectedAdjustmentId === layer.id;
                const what = [
                  layer.look && layer.look.preset !== "none" ? layer.look.preset : null,
                  (layer.blur ?? 0) > 0 ? "blur" : null,
                  layer.region ? (layer.region.invert ? "outside" : "area") : null,
                ].filter(Boolean).join(" · ");
                return (
                  <React.Fragment key={layer.id}>
                    <div
                      onPointerDown={beginAdjustDrag(layer)}
                      onPointerMove={handleAdjustDragMove}
                      onPointerUp={endAdjustDrag}
                      onPointerCancel={endAdjustDrag}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectAdjustment?.(layer.id);
                        openTimelineContextMenu(
                          { kind: "adjustment", layer },
                          { left: e.clientX, top: e.clientY }
                        );
                      }}
                      title={`Adjustment layer${layer.placement === "over" ? " over everything" : " on the video"}${what ? ` - ${what}` : ""}`}
                      className={`absolute inset-y-1 rounded overflow-hidden border-2 flex items-center gap-1 px-2 text-[11px] text-white truncate cursor-grab active:cursor-grabbing ${
                        isSelected ? "border-dashed border-white bg-violet-900/60" : "border-violet-400 bg-violet-950/60"
                      }`}
                      style={{ left, width }}
                    >
                      <IoColorFilterOutline size={12} className="shrink-0" />
                      {layer.name ?? (what || "Adjustment")}
                    </div>
                    <div
                      onPointerDown={beginAdjustResizeDrag(layer, "start")}
                      onPointerMove={handleAdjustResizeDragMove}
                      onPointerUp={endAdjustResizeDrag}
                      onPointerCancel={endAdjustResizeDrag}
                      title="Drag to retime this adjustment layer's start"
                      className="absolute inset-y-1 w-2 -ml-1 bg-violet-400 hover:bg-violet-300 rounded cursor-ew-resize z-10"
                      style={{ left }}
                    />
                    <div
                      onPointerDown={beginAdjustResizeDrag(layer, "end")}
                      onPointerMove={handleAdjustResizeDragMove}
                      onPointerUp={endAdjustResizeDrag}
                      onPointerCancel={endAdjustResizeDrag}
                      title="Drag to retime this adjustment layer's end"
                      className="absolute inset-y-1 w-2 -ml-1 bg-violet-400 hover:bg-violet-300 rounded cursor-ew-resize z-10"
                      style={{ left: left + width }}
                    />
                  </React.Fragment>
                );
              })}
            </div>

            {/* PiP-overlay lane - same time-based chip/drag pattern as the blur lane above (fuchsia
                instead of sky-blue), with edge handles that trim into the source (resizePipOverlayTime)
                instead of just retiming an empty box, matching the audio lane's own resize style.
                This is the ONLY way to see/reach a PiP layer once the playhead scrubs outside its
                own time range - clicking or dragging a chip brings the playhead back into view
                (endPipOverlayDrag), since PipOverlayLayer only renders a PiP's actual video bubble
                while the playhead is inside that range. */}
            {videoTrackLanes.map((track) => {
              const hidden = isTrackHidden(editStore.hiddenVideoTracks, track);
              const laneLayers = renderPipOverlays.filter((o) => pipTrack(o) === track);
              return (
            <div key={`vtrack-${track}`} data-video-track={track} className={`h-8 relative border-t border-neutral-800 ${pipOverlayDrag?.isDragging && pipOverlayDrag.liveTrack === track ? "bg-fuchsia-500/5" : ""}`}>
              {/* The track's name and eye - stays in view as the timeline scrolls. */}
              <div className="sticky left-0 z-20 inline-flex items-center gap-0.5 h-full pl-1 pr-1.5 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent pointer-events-none">
                <span className="text-[9px] font-semibold text-fuchsia-300/80" title={`Video track ${videoTrackLabel(track)} - higher tracks draw over lower ones`}>
                  {videoTrackLabel(track)}
                  {pipOverlayDrag?.isDragging && pipOverlayDrag.liveTrack === track && laneLayers.length === 1 && !editStore.pipOverlays.some((o) => o.id !== pipOverlayDrag.id && pipTrack(o) === track) && (
                    <span className="ml-1 font-normal text-fuchsia-200/80">new track - over everything below</span>
                  )}
                </span>
                <button
                  type="button"
                  title={hidden ? `Show ${videoTrackLabel(track)} (in the preview and the saved video)` : `Hide ${videoTrackLabel(track)} (in the preview and the saved video)`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => editStore.setVideoTrackHidden(track, !hidden)}
                  className="pointer-events-auto p-0.5 rounded text-neutral-400 hover:text-white"
                >
                  {hidden ? <IoEyeOffOutline size={11} /> : <IoEyeOutline size={11} />}
                </button>
              </div>
              {laneLayers.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = Math.max(1, (overlay.endTime - overlay.startTime) * pxPerSec);
                const isSelected = selectedPipOverlayId === overlay.id;
                return (
                  <div
                    key={overlay.id}
                    onPointerDown={beginPipOverlayDrag(overlay)}
                    onPointerMove={handlePipOverlayDragMove}
                    onPointerUp={endPipOverlayDrag}
                    onPointerCancel={endPipOverlayDrag}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectPipOverlay?.(overlay.id);
                      openTimelineContextMenu(
                        { kind: "pip", overlay },
                        { left: e.clientX, top: e.clientY }
                      );
                    }}
                    title={toolMode === "razor" ? "Picture-in-picture - click to split it here" : "Picture-in-picture - click to select (then Split/Delete act on it), drag to move"}
                    className={`absolute inset-y-1 rounded overflow-hidden border-2 bg-neutral-800 flex items-center justify-between gap-1 px-2 text-[11px] text-white ${hidden ? "opacity-40" : ""} ${
                      toolMode === "razor" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"
                    } ${
                      isSelected ? "border-dashed border-white" : "border-fuchsia-400"
                    }`}
                    style={{ left, width }}
                  >
                    <span className="flex items-center gap-1 min-w-0 truncate">
                      {isFullFrameLayer(overlay) ? <MdVideoLibrary size={12} className="shrink-0" /> : <MdPictureInPictureAlt size={12} className="shrink-0" />}
                      {isFullFrameLayer(overlay) ? fileStem(overlay.sourcePath) : "PiP"}
                    </span>
                    <button
                      type="button"
                      title="Delete this PiP layer"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        editStore.deletePipOverlay(overlay.id);
                        if (selectedPipOverlayId === overlay.id) onSelectPipOverlay?.(null);
                      }}
                      className="shrink-0 p-0.5 rounded hover:bg-white/20 text-white/70 hover:text-white"
                    >
                      <IoTrashOutline size={11} />
                    </button>
                  </div>
                );
              })}
              {laneLayers.map((overlay) => {
                const left = overlay.startTime * pxPerSec;
                const width = (overlay.endTime - overlay.startTime) * pxPerSec;
                return (
                  <React.Fragment key={`pip-overlay-resize-${overlay.id}`}>
                    <div
                      onPointerDown={beginPipOverlayResizeDrag(overlay, "start")}
                      onPointerMove={handlePipOverlayResizeDragMove}
                      onPointerUp={endPipOverlayResizeDrag}
                      onPointerCancel={endPipOverlayResizeDrag}
                      title="Drag to trim this PiP's start"
                      className="absolute inset-y-1 w-2 -ml-1 bg-fuchsia-400 hover:bg-fuchsia-300 rounded cursor-ew-resize z-10"
                      style={{ left }}
                    />
                    <div
                      onPointerDown={beginPipOverlayResizeDrag(overlay, "end")}
                      onPointerMove={handlePipOverlayResizeDragMove}
                      onPointerUp={endPipOverlayResizeDrag}
                      onPointerCancel={endPipOverlayResizeDrag}
                      title="Drag to trim this PiP's end"
                      className="absolute inset-y-1 w-2 -ml-1 bg-fuchsia-400 hover:bg-fuchsia-300 rounded cursor-ew-resize z-10"
                      style={{ left: left + width }}
                    />
                  </React.Fragment>
                );
              })}
            </div>
              );
            })}

            {/* Audio-overlay lane - same time-based chip pattern as the text/image lanes above,
                teal instead of purple/amber, with a real waveform instead of an icon+filename and
                edge handles that trim into the source (resizeAudioOverlayTime) instead of just
                retiming an empty box. */}
            <div
              className={`tl-lane relative border-t border-neutral-800 ${audioOverlayDrag?.isDragging || audioOverlayResizeDrag ? "tl-lane-dragging" : ""} ${renderAudioOverlays.length === 0 ? "hidden" : ""}`}
              style={{ height: audioRowTop(audioRows.rowCount) }}
            >
              {/* Per-row aligned sticky headers (A1, A2, ...) with instant row mute toggle */}
              {Array.from({ length: audioRows.rowCount }, (_, row) => {
                const rowOverlays = renderAudioOverlays.filter((o) => (audioRows.rowOf.get(o.id) ?? 0) === row);
                const allMuted = rowOverlays.length > 0 && rowOverlays.every((o) => o.muted);
                return (
                  <div
                    key={`audio-row-hdr-${row}`}
                    className="sticky left-0 z-20 pointer-events-none"
                    style={{ position: "sticky", left: 0, height: 0 }}
                  >
                    <div
                      className="inline-flex items-center gap-0.5 pl-1.5 pr-2 bg-gradient-to-r from-neutral-950 via-neutral-950/90 to-transparent"
                      style={{ marginTop: audioRowTop(row), height: audioRowHeight(row) }}
                    >
                      <span className="text-[9px] font-semibold text-teal-300/85">A{row + 1}</span>
                      <button
                        type="button"
                        title={allMuted ? `Unmute Audio A${row + 1}` : `Mute Audio A${row + 1}`}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => {
                          rowOverlays.forEach((o) => editStore.updateAudioOverlayContent(o.id, { muted: !allMuted }));
                        }}
                        className={`pointer-events-auto p-0.5 rounded transition-colors ${
                          allMuted ? "text-red-400 hover:text-red-300" : "text-neutral-400 hover:text-white"
                        }`}
                      >
                        {allMuted ? <IoVolumeMuteOutline size={11} /> : <IoVolumeHighOutline size={11} />}
                      </button>
                    </div>
                  </div>
                );
              })}
              {renderAudioOverlays.map((overlay) => {
                // Inset by half the gap each side, so pieces that butt up (a split song) read apart.
                const fullLeft = overlay.startTime * pxPerSec;
                const fullWidth = Math.max(1, (overlay.endTime - overlay.startTime) * pxPerSec);
                const inset = fullWidth > CLIP_GAP * 4 ? CLIP_GAP / 2 : 0;
                const left = fullLeft + inset;
                const width = fullWidth - 2 * inset;
                const row = audioRows.rowOf.get(overlay.id) ?? 0;
                const top = audioRowTop(row) + 4;
                const height = audioRowHeight(row) - 8;
                const isSelected = selectedAudioOverlayId === overlay.id || audioSelection.includes(overlay.id);
                const isDragging = audioOverlayDrag?.isDragging === true && audioOverlayDrag.id === overlay.id;
                const automationOpen = automationOpenId === overlay.id;
                const fileName = overlay.src.split(/[\\/]/).pop() ?? overlay.src;
                const fades = audioFades.get(overlay.id);
                const length = overlay.endTime - overlay.startTime;
                const ownIn = overlay.fadeInSec ?? 0;
                const ownOut = overlay.fadeOutSec ?? 0;
                const knobs = !automationOpen && toolMode !== "razor" && width >= 44;
                const handleStyle = { top, height };
                return (
                  <React.Fragment key={overlay.id}>
                  <div
                    data-audio-chip={overlay.id}
                    onPointerDown={beginAudioOverlayDrag(overlay)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setSelectedAudioOverlayId(overlay.id);
                      setAudioPopoverAnchor(null);
                      setAudioMenu({ id: overlay.id, anchor: { left: e.clientX, top: e.clientY } });
                    }}
                    onPointerMove={handleAudioOverlayDragMove}
                    onPointerUp={endAudioOverlayDrag}
                    onPointerCancel={endAudioOverlayDrag}
                    // Opens its volume line (or closes it again).
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setAutomationOpenId(automationOpen ? null : overlay.id);
                    }}
                    title={
                      toolMode === "razor"
                        ? `${fileName} — click to cut here`
                        : `${overlay.label ? `${overlay.label} — ` : ""}${fileName}${automationOpen ? "" : " · double-click to draw its volume"}`
                    }
                    className={`tl-clip group/audio absolute rounded-md overflow-hidden bg-gradient-to-b from-teal-800/80 to-teal-950/90 ${toolMode === "razor" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"} ${
                      overlay.muted ? "opacity-50 saturate-0" : ""
                    } ${isDragging ? "z-20 shadow-[0_6px_16px_rgba(0,0,0,0.55)]" : ""}`}
                    style={{ left, width, top, height, transform: isDragging ? "translateY(-2px)" : undefined, transition: "box-shadow 150ms, transform 150ms" }}
                  >
                    {/* The cleaned file's waveform once it's in - the noise floor visibly drops - tapering
                        through its fades as the sound does. */}
                    <AudioChipWaveform overlay={{ ...overlay, src: playedSrc(overlay) }} widthPx={width} heightPx={height} visible={[drawWindow.from - left, drawWindow.to - left]} fades={fades} />
                    {fades && fades.fadeIn > 0 && <AudioFadeShade side="in" seconds={fades.fadeIn} curve={fades.fadeInCurve} pxPerSec={pxPerSec} widthPx={width} heightPx={height} />}
                    {fades && fades.fadeOut > 0 && <AudioFadeShade side="out" seconds={fades.fadeOut} curve={fades.fadeOutCurve} pxPerSec={pxPerSec} widthPx={width} heightPx={height} />}
                    {knobs && (
                      <>
                        <AudioFadeKnob
                          side="in"
                          seconds={ownIn}
                          maxSeconds={Math.max(0, length - ownOut)}
                          pxPerSec={pxPerSec}
                          widthPx={width}
                          shown={isSelected}
                          onChange={(fadeInSec) => editStore.updateAudioOverlayContent(overlay.id, { fadeInSec: fadeInSec > 0 ? fadeInSec : undefined })}
                        />
                        <AudioFadeKnob
                          side="out"
                          seconds={ownOut}
                          maxSeconds={Math.max(0, length - ownIn)}
                          pxPerSec={pxPerSec}
                          widthPx={width}
                          shown={isSelected}
                          onChange={(fadeOutSec) => editStore.updateAudioOverlayContent(overlay.id, { fadeOutSec: fadeOutSec > 0 ? fadeOutSec : undefined })}
                        />
                      </>
                    )}
                    {/* Where it dips under the voice (music ducking). */}
                    {isDucked(overlay) && speechRanges.length > 0 && (
                      <DuckShade
                        ranges={speechRanges}
                        startTime={overlay.startTime}
                        endTime={overlay.endTime}
                        level={overlay.duckLevel ?? DEFAULT_DUCK_LEVEL}
                        pxPerSec={pxPerSec}
                        widthPx={width}
                        heightPx={height - 4}
                        visible={[drawWindow.from - left, drawWindow.to - left]}
                      />
                    )}
                    {/* Where playback bleed was found and taken out. */}
                    {overlay.bleed?.regions.map(([a, b], i) => (
                      <div
                        key={i}
                        title="Playback bleed removed here"
                        className="absolute bottom-0 h-[3px] rounded-full bg-gradient-to-r from-teal-300 to-amber-200 pointer-events-none"
                        style={{ left: Math.max(0, (a - overlay.trimStart) * pxPerSec), width: Math.max(2, (b - a) * pxPerSec) }}
                      />
                    ))}
                    {isSelected && <PreviewHeadLine overlayId={overlay.id} trimStart={overlay.trimStart} pxPerSec={pxPerSec} chipLeft={left} scrollRef={trackAreaRef} />}
                    {(automationOpen || hasAutomation(overlay)) && (
                      <AutomationLine
                        overlay={overlay}
                        widthPx={width}
                        heightPx={automationOpen ? height - 4 - AUTOMATION_HEADER_PX : height - 4}
                        pxPerSec={pxPerSec}
                        visible={[drawWindow.from - left, drawWindow.to - left]}
                        playhead={currentOutputTime}
                        playing={isPlaying}
                        getExactTime={getExactOutputTime}
                        editable={automationOpen && toolMode !== "razor"}
                        onChange={(points) => editStore.setAudioGain(overlay.id, points)}
                      />
                    )}
                    {automationOpen && (
                      // The open line's header - still the handle that drags the piece along. Its
                      // controls ride along at the visible left edge, so Done is never off-screen
                      // on a long piece.
                      <div className="absolute left-0 right-0 top-0 bg-black/60" style={{ height: AUTOMATION_HEADER_PX }}>
                        <div
                          className="absolute top-0 inline-flex items-center gap-1.5 h-full pl-1 pr-2 text-[10px] text-amber-200/90 bg-black/40 rounded-br"
                          style={{ left: Math.max(0, Math.min(trackScrollLeft - left, width - 120)) }}
                        >
                          <button
                            type="button"
                            title="Finish drawing (Esc)"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={() => setAutomationOpenId(null)}
                            className="px-1.5 rounded bg-amber-400 text-black font-semibold hover:bg-amber-300"
                          >
                            Done
                          </button>
                          {hasAutomation(overlay) && (
                            <button
                              type="button"
                              title="Remove every point"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={() => editStore.setAudioGain(overlay.id, undefined)}
                              className="px-1 rounded hover:bg-white/15 text-white/70"
                            >
                              Clear
                            </button>
                          )}
                          <span className="font-medium whitespace-nowrap">{overlay.label ?? audioChannelName(overlay)} · Volume</span>
                          <span className="text-white/45 whitespace-nowrap">Click the line to add a point · drag to shape · double-click a point to remove</span>
                        </div>
                      </div>
                    )}
                    {overlay.endTime > totalOutputDuration && !isAudioOnly && (
                      <div
                        title="Past the end of the video - not in the export. Drag the end handle back, or use Fit to video."
                        className="absolute inset-y-0 right-0 bg-neutral-950/70 bg-[repeating-linear-gradient(135deg,transparent_0_4px,rgba(255,255,255,0.08)_4px_8px)] pointer-events-none"
                        style={{ width: Math.min(width, (overlay.endTime - Math.max(overlay.startTime, totalOutputDuration)) * pxPerSec) }}
                      />
                    )}
                    {overlay.label && !automationOpen && (
                      <span className="absolute left-1.5 top-0.5 z-[4] text-[9px] font-semibold leading-[13px] text-white/95 bg-black/55 px-1 rounded-sm pointer-events-none" style={{ marginLeft: ownIn > 0 ? Math.min(width / 2, ownIn * pxPerSec) : undefined }}>
                        {overlay.label}
                      </span>
                    )}
                    {/* The edge, over the waveform: faint, brighter on hover, yellow selected - as the
                        video clips above. */}
                    <span
                      className={`pointer-events-none absolute inset-0 z-[7] rounded-md ring-inset transition-shadow duration-150 ${
                        isSelected || isDragging ? "ring-2 ring-amber-400" : "ring-1 ring-teal-300/25 group-hover/audio:ring-white/40"
                      }`}
                    />
                    {isSelected && width >= 56 && !automationOpen && (
                      <span className="pointer-events-none absolute bottom-0.5 right-2 z-[7] px-1 rounded-sm bg-black/70 text-[9px] leading-[13px] font-semibold tabular-nums text-amber-300">
                        {formatClipLength(length)}
                      </span>
                    )}
                  </div>
                  {/* Trim handles - siblings right after their piece, so CSS reveals them on its hover
                      (the video lane's grips and brackets). They trim into the source. */}
                  <div
                    onPointerDown={beginAudioOverlayResizeDrag(overlay, "start")}
                    onPointerMove={handleAudioOverlayResizeDragMove}
                    onPointerUp={endAudioOverlayResizeDrag}
                    onPointerCancel={endAudioOverlayResizeDrag}
                    title="Drag to trim this audio's start"
                    data-on={isSelected ? "true" : undefined}
                    className={`tl-h absolute ${isSelected ? "z-[12]" : "z-10"} flex items-center justify-start cursor-ew-resize`}
                    style={{ ...handleStyle, left, width: HANDLE_GRAB_PX }}
                  >
                    <span className={isSelected ? "tl-bracket tl-bracket-start" : "tl-grip ml-[3px]"} />
                  </div>
                  <div
                    onPointerDown={beginAudioOverlayResizeDrag(overlay, "end")}
                    onPointerMove={handleAudioOverlayResizeDragMove}
                    onPointerUp={endAudioOverlayResizeDrag}
                    onPointerCancel={endAudioOverlayResizeDrag}
                    title="Drag to trim this audio's end"
                    data-on={isSelected ? "true" : undefined}
                    className={`tl-h absolute ${isSelected ? "z-[12]" : "z-10"} flex items-center justify-end cursor-ew-resize`}
                    style={{ ...handleStyle, left: left + width - HANDLE_GRAB_PX, width: HANDLE_GRAB_PX }}
                  >
                    <span className={isSelected ? "tl-bracket tl-bracket-end" : "tl-grip mr-[3px]"} />
                  </div>
                  </React.Fragment>
                );
              })}
            </div>

            {/* Marquee (box) selection overlay (Shift+Drag) */}
            {marquee && (Math.abs(marquee.curX - marquee.startX) > 3 || Math.abs(marquee.curY - marquee.startY) > 3) && (
              <div
                className="absolute z-50 rounded-sm border border-blue-400/90 bg-blue-500/20 pointer-events-none"
                style={{
                  left: Math.min(marquee.startX, marquee.curX),
                  top: Math.min(marquee.startY, marquee.curY),
                  width: Math.abs(marquee.curX - marquee.startX),
                  height: Math.abs(marquee.curY - marquee.startY),
                }}
              />
            )}

            {/* Active snap guide line */}
            {snapGuideTime !== null && (
              <div
                className="absolute top-0 bottom-0 z-30 w-px bg-cyan-400 pointer-events-none shadow-[0_0_8px_rgba(34,211,238,0.85)]"
                style={{ left: snapGuideTime * pxPerSec }}
              />
            )}

            {/* Playhead */}
            <div className="absolute top-0 bottom-0 z-40 w-px bg-white pointer-events-none" style={{ left: playheadLeft }}>
              <div className="w-2.5 h-2.5 bg-white rounded-sm -ml-[5px] -mt-0.5" />
            </div>
          </div>
        </div>

        {lanesHiddenBelow && (
          <button
            type="button"
            title="Some tracks are below - scroll to see them"
            onClick={() => trackAreaRef.current?.scrollBy({ top: 96, behavior: "smooth" })}
            className="absolute bottom-1.5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] text-white bg-neutral-700/90 hover:bg-neutral-600 shadow ring-1 ring-white/10"
          >
            More tracks below ↓
          </button>
        )}
      </div>

      <Suspense fallback={null}>
      {exportOptionsAnchor && (
        <ExportOptionsPopover
          anchor={exportOptionsAnchor}
          quality={exportQuality}
          onQualityChange={setExportQuality}
          customOutputName={customOutputPath ? customOutputPath.split(/[\\/]/).pop() ?? customOutputPath : null}
          onChooseLocation={handleChooseExportLocation}
          onResetLocation={() => setCustomOutputPath(null)}
          format={exportFormat}
          onFormatChange={setExportFormat}
          framing={exportFraming}
          onFramingChange={setExportFraming}
          loudness={exportLoudness}
          onLoudnessChange={setExportLoudness}
          fillAnchor={exportAnchor}
          onFillAnchorChange={setExportAnchor}
          followSubject={exportFollowSubject}
          onFollowSubjectChange={setExportFollowSubject}
          reframeStatus={reframeStatus}
          onBatchExport={(formats) => void handleBatchExport(formats)}
          isPreparing={preparingExport}
          prepStatus={prepExportStatus}
          onClose={() => setExportOptionsAnchor(null)}
        />
      )}

      {silenceAnchor && (
        <SilenceDetectionPopover anchor={silenceAnchor} state={silenceState} onRemove={handleRemoveSilence} onClose={() => setSilenceAnchor(null)} />
      )}

      {smartCutAnchor && (
        <SmartCutPopover
          anchor={smartCutAnchor}
          state={smartCutState}
          onRescan={(mode, param) => void runSmartCutScan(mode, param)}
          onApply={handleApplySmartCut}
          onClose={() => setSmartCutAnchor(null)}
        />
      )}

      {autoZoomAnchor && (
        <AutoZoomPopover anchor={autoZoomAnchor} state={autoZoomState} onApply={handleApplyAutoZoom} onClose={() => setAutoZoomAnchor(null)} />
      )}

      {viewSwitchAnchor && (
        <ViewSwitchPopover anchor={viewSwitchAnchor} state={viewSwitchState} onApply={handleApplyViewSwitch} onClose={() => setViewSwitchAnchor(null)} />
      )}

      {selectedClipId &&
        effectsPopoverAnchor &&
        (() => {
          const clipIndex = editStore.clips.findIndex((c) => c.id === selectedClipId);
          const clip = editStore.clips[clipIndex];
          if (!clip) return null;
          return (
            <ClipEffectsPopover
              clip={clip}
              hasPrecedingClip={clipIndex > 0 || selectedCount > 1}
              previousClip={clipIndex > 0 ? editStore.clips[clipIndex - 1] : undefined}
              isOnScreen={activeClip?.id === clip.id}
              anchor={effectsPopoverAnchor}
              selectedCount={selectedCount}
              onUpdate={(patch) => {
                previewPick(clipIndex, patch);
                updateSelectedClips(patch);
              }}
              cutSounds={editStore.cutSounds}
              onSetCutSounds={setCutSounds}
              onSetEdgeSound={editStore.setEdgeSound}
              cutCount={cutCues.length}
              atEdges={{ first: clipIndex === 0, last: clipIndex === editStore.clips.length - 1 }}
              edgeTransitions={editStore.edgeTransitions}
              onSetEdgeTransition={setEdgeTransition}
              onClose={() => setEffectsPopoverAnchor(null)}
            />
          );
        })()}

      {selectedClipId &&
        speedPopoverAnchor &&
        (() => {
          const clip = editStore.clips.find((c) => c.id === selectedClipId);
          if (!clip) return null;
          return (
            <SpeedPopover
              speed={clip.speed ?? 1}
              sourceDuration={clip.end - clip.start}
              anchor={speedPopoverAnchor}
              selectedCount={selectedCount}
              onUpdate={(speed) => updateSelectedClips({ speed })}
              ramp={clip.speedRamp}
              onRampChange={(speedRamp) => updateSelectedClips({ speedRamp })}
              onClose={() => setSpeedPopoverAnchor(null)}
            />
          );
        })()}

      {selectedClipId &&
        noiseReductionPopoverAnchor &&
        (() => {
          const clip = editStore.clips.find((c) => c.id === selectedClipId);
          if (!clip) return null;
          return (
            <NoiseReductionPopover
              strength={clip.noiseReduction ?? 0}
              cleanup={clip.audioCleanup}
              status={noiseReductionStatus}
              anchor={noiseReductionPopoverAnchor}
              clipCount={editStore.clips.length}
              selectedCount={selectedCount}
              onUpdate={updateSelectedClips}
              onApplyToAll={(patch) => editStore.updateAllClipEffects(patch)}
              onClose={() => setNoiseReductionPopoverAnchor(null)}
              sourcePath={clip.sourcePath}
              clipStart={clip.start}
              clipEnd={clip.end}
              playhead={activeClip?.id === clip.id ? currentTime : undefined}
              onSeek={(t) => onSeek(clip.sourcePath, t)}
              onPreviewOriginal={onPreviewNoiseOriginal}
              isPlaying={isPlaying}
              onTogglePlay={handleTransportPlayClick}
            />
          );
        })()}

      {snapshotsAnchor && editStore.editState && (
        <SnapshotsPopover
          anchor={snapshotsAnchor}
          snapshots={editStore.snapshots}
          onSave={editStore.saveSnapshot}
          onRestore={editStore.restoreSnapshot}
          onDelete={editStore.deleteSnapshot}
          canRestoreSessionStart={editStore.canRestoreSessionStart}
          onRestoreSessionStart={editStore.restoreSessionStart}
          onClose={() => setSnapshotsAnchor(null)}
        />
      )}

      {studioPolishAnchor && editStore.editState && (
        <StudioPolishPopover
          anchor={studioPolishAnchor}
          clips={editStore.clips}
          primarySourcePath={file.path}
          screenStyle={editStore.screenStyle}
          onScreenStyle={editStore.setScreenStyle}
          soundProInput={soundProInput}
          applyStudioPolish={editStore.applyStudioPolish}
          onLoudnessChange={setExportLoudness}
          hasEditablePointer={hasEditablePointer}
          shortcutCount={shortcutCount}
          onOpenScreenStyle={() => {
            const anchor = studioPolishAnchor;
            setStudioPolishAnchor(null);
            setScreenStyleAnchor(anchor ?? { left: window.innerWidth / 2 - 160, top: 120 });
          }}
          onTurnIntoDoc={() => {
            setStudioPolishAnchor(null);
            setVideoToDocOpen(true);
          }}
          onClose={() => setStudioPolishAnchor(null)}
        />
      )}

      {videoToDocOpen && (
        <VideoToDocModal
          sourceVideoPath={file.path}
          fileName={file.name}
          durationSec={totalOutputDuration}
          clips={editStore.clips}
          captions={editStore.captions}
          sourcePaths={captionSourcePaths}
          chapters={outputChapters(editStore.clips, editStore.chapters).map((c) => ({ time: c.time, label: c.label }))}
          lines={captionLines.map((l) => ({ start: l.start, end: l.end, text: l.words.map((w) => w.text).join(" ") }))}
          onTranscriptGenerated={(language, transcripts) => editStore.setCaptionTranscripts(language, transcripts, { captionsEnabled: false })}
          onClose={() => setVideoToDocOpen(false)}
        />
      )}

      {soundProAnchor && editStore.editState && (
        <SoundProPopover
          anchor={soundProAnchor}
          input={soundProInput}
          apply={editStore.applySoundPro}
          cleaning={{ pending: !!soundProCleaningTrack || noiseReductionStatus === "calibrating", progress: soundProCleaningProgress }}
          undo={editStore.undo}
          redo={editStore.redo}
          undoTopLabel={editStore.undoTopLabel}
          redoTopLabel={editStore.redoTopLabel}
          onLoudnessChange={setExportLoudness}
          isPlaying={isPlaying}
          onTogglePlay={onTogglePlay}
          onClose={() => setSoundProAnchor(null)}
        />
      )}
      {mixerAnchor && (
        <MixerPanel
          anchor={mixerAnchor}
          channels={mixerChannels}
          focusKey={mixerFocus}
          onVolume={(key, volume) => {
            if (key === CUT_SOUNDS_CHANNEL) editStore.setCutSounds({ volume });
            else if (key === VIDEO_CHANNEL) editStore.setVideoAudioVolume(volume);
            else if (key.startsWith("pip:")) editStore.updatePipOverlayContent(key.slice(4), { volume });
            else editStore.updateAudioChannel(key, { volume });
          }}
          onMute={(key, muted) => {
            if (key === CUT_SOUNDS_CHANNEL) editStore.setCutSounds({ muted });
            else if (key === VIDEO_CHANNEL) editStore.setVideoAudioMuted(muted);
            else if (key.startsWith("pip:")) editStore.updatePipOverlayContent(key.slice(4), { muted });
            else editStore.updateAudioChannel(key, { muted });
          }}
          onFx={(key, fx) => {
            if (key === CUT_SOUNDS_CHANNEL) return; // a strip of short effects - nothing to shape
            if (key === VIDEO_CHANNEL) editStore.setVideoAudioFx(fx);
            else if (key.startsWith("pip:")) editStore.updatePipOverlayContent(key.slice(4), { fx: isNeutralFx(fx) ? undefined : fx });
            else editStore.updateAudioChannel(key, { fx });
          }}
          master={editStore.master}
          onMasterChange={editStore.setMaster}
          loudnessTarget={exportLoudness}
          onLoudnessTargetChange={setExportLoudness}
          isPlaying={!!auditionState?.playing}
          onTogglePlay={toggleAudition}
          currentTime={auditionState ? auditionState.from + auditionState.time : selectedAudio.length > 0 ? Math.min(...selectedAudio.map((o) => o.startTime)) : 0}
          selection={
            selectedAudio.length > 0
              ? {
                  label: selectedAudio.length === 1 ? audioChannelName(selectedAudio[0]) : `${selectedAudio.length} pieces`,
                  from: Math.min(...selectedAudio.map((o) => o.startTime)),
                  to: Math.max(...selectedAudio.map((o) => o.endTime)),
                }
              : null
          }
          onClose={() => setMixerAnchor(null)}
        />
      )}

      {musicAnchor && (
        <MusicLibraryPanel
          anchor={musicAnchor}
          initialTab={musicInitialTab}
          placeAt={musicPlaceAt}
          videoDuration={totalOutputDuration}
          context={musicContext}
          timelinePlaying={isPlaying}
          onPreviewStart={() => {
            if (isPlaying) onTogglePlay();
          }}
          onAdd={(track, path, part, beats) => {
            const isMusic = track.kind === "music";
            const startTime = musicPlaceAt;
            const id = editStore.addAudioOverlay(path, track.duration, startTime, startTime + part.length, {
              trimStart: part.start,
              label: track.title,
              library: libraryInfoOf(track),
              ...(beats ?? {}),
              // Starting mid-song fades in so it doesn't land on a cut-off note; stopping before the
              // song does fades out, so it never ends abruptly.
              ...(isMusic && part.start > 0.05 ? { fadeInSec: 0.4 } : {}),
              ...(isMusic && part.start + part.length < track.duration - 0.5 ? { fadeOutSec: Math.min(2, part.length / 4) } : {}),
              // Under a voice, music sits back automatically.
              ...(isMusic && musicContext.hasSpeech ? { duckUnderSpeech: true } : {}),
            });
            setSelectedAudioOverlayId(id);
            if (isMusic) {
              // A song's finer controls live in its own panel - open it where the library was.
              setAudioPopoverAnchor(musicAnchor);
              setMusicAnchor(null);
            }
            return id;
          }}
          onLateBeats={(id, b) => editStore.updateAudioOverlayContent(id, { bpm: b.bpm, beats: b.beats })}
          onPickFile={() => {
            setMusicAnchor(null);
            setIsPlacingAudio(true);
          }}
          recordAt={currentOutputTime}
          onTimelinePlay={(play) => {
            if (isPlayingRef.current !== play) onTogglePlay();
          }}
          onSeek={seekToOutputTime}
          onTakes={(takes, at, replaces) => {
            // Each mic's takes share one strip in the mixer (by label), and all count as speech.
            replaces.forEach((id) => editStore.deleteAudioOverlay(id));
            const ids = takes.map((t) => editStore.addAudioOverlay(t.path, t.seconds, at, at + t.seconds, { label: t.label, recorded: true }));
            if (ids[0]) setSelectedAudioOverlayId(ids[0]);
            return ids;
          }}
          pieces={editStore.audioOverlays}
          onClose={() => setMusicAnchor(null)}
        />
      )}

      {shortsOpen && editStore.editState && (
        <ShortsStudio
          editState={editStore.editState}
          sourcePaths={captionSourcePaths}
          frame={videoPixelSize}
          sourceDuration={editStore.getSourceDuration}
          primaryPath={file.path}
          onTranscribed={(language, transcripts) => editStore.setCaptionTranscripts(language, transcripts, { captionsEnabled: false })}
          prepareExport={editStore.prepareExport}
          onOpenProject={(path, name) => onExported?.(path, name)}
          onClose={() => setShortsOpen(false)}
        />
      )}

      {introAnchor && (
        <HighlightIntroPanel
          anchor={introAnchor}
          clips={editStore.clips}
          selectedClipIds={selectedClipIds}
          audioOverlays={editStore.audioOverlays}
          onApply={(introClips, into, keepMusic) => {
            editStore.insertHighlightIntro(introClips, into, keepMusic);
            setIntroAnchor(null);
          }}
          onClose={() => setIntroAnchor(null)}
        />
      )}

      {canvasAnchor && (
        <CanvasPanel
          anchor={canvasAnchor}
          canvas={editStore.canvas}
          native={nativePixelSize}
          onChange={(canvas) => {
            if ((canvas?.preset ?? null) === (editStore.canvas?.preset ?? null)) {
              // The same shape: only what's around the picture changed.
              if (canvas && canvas.background !== editStore.canvas?.background && videoPixelSize) editStore.setCanvas(canvas, videoPixelSize, videoPixelSize);
              return;
            }
            const from = videoPixelSize;
            const to = canvas ?? nativePixelSize;
            if (!from || !to) return;
            editStore.setCanvas(canvas, from, to);
          }}
          onClose={() => setCanvasAnchor(null)}
        />
      )}

      {splitAnchor && (
        <SplitScreenPanel
          key={splitEditing ?? "new"}
          anchor={splitAnchor}
          clips={editStore.clips}
          selectedClipIds={selectedClipIds}
          playhead={currentOutputTime}
          totalDuration={totalOutputDuration}
          frameAspect={videoPixelSize && videoPixelSize.height > 0 ? videoPixelSize.width / videoPixelSize.height : 16 / 9}
          existing={existingSplit}
          onApply={(cells, startTime, endTime, backdrop, settings) => {
            editStore.addSplitScreen(cells, startTime, endTime, backdrop, { id: existingSplit?.group ?? crypto.randomUUID(), settings, replace: !!existingSplit });
            setSplitAnchor(null);
          }}
          onClose={() => setSplitAnchor(null)}
        />
      )}

      {elementsAnchor && (
        <ElementsGallery
          anchor={elementsAnchor}
          onClose={() => setElementsAnchor(null)}
          onPick={(asset: OverlayAsset) => {
            const kind = asset.kind;
            const entry = assetEntry(kind);
            const frameAspect = videoPixelSize && videoPixelSize.height > 0 ? videoPixelSize.width / videoPixelSize.height : 16 / 9;
            const length = kind === "countdown" ? 3 : kind === "progress" ? 5 : kind === "reveal" ? 2.6 : entry.fullFrame ? 6 : 4;
            const total = totalOutputDuration > 0 ? totalOutputDuration : length;
            const startTime = Math.max(0, Math.min(currentOutputTime, total - Math.min(length, total)));
            const endTime = Math.min(total, startTime + length);
            setElementsAnchor(null);
            if (isStickerKind(kind)) {
              // Sized to its words in its own face - wait for the face before measuring.
              void loadStickerResources(asset).then(() => {
                const box = stickerBox(asset, entry.frameHeight ?? 0.2, frameAspect);
                const id = editStore.addImageOverlay("", Math.max(0.02, 0.5 - box.width / 2), Math.max(0.02, 0.5 - box.height / 2), box.width, box.height, startTime, endTime, asset);
                onSelectImageOverlay?.(id);
              });
              return;
            }
            // Wide elements (underlines, bars) by width; everything else about a third of the frame tall.
            let height = entry.aspect >= 3 ? 0.5 / entry.aspect * frameAspect : 0.32;
            let width = (height * entry.aspect) / frameAspect;
            if (width > 0.6) {
              width = 0.6;
              height = (width * frameAspect) / entry.aspect;
            }
            if (entry.fullFrame) {
              width = 1;
              height = 1;
            }
            const id = editStore.addImageOverlay("", 0.5 - width / 2, 0.5 - height / 2, width, height, startTime, endTime, asset);
            onSelectImageOverlay?.(id);
          }}
          onPickSet={(set) => {
            const frameAspect = videoPixelSize && videoPixelSize.height > 0 ? videoPixelSize.width / videoPixelSize.height : 16 / 9;
            const total = totalOutputDuration > 0 ? totalOutputDuration : set.length;
            const start = Math.max(0, Math.min(currentOutputTime, total - Math.min(set.length, total)));
            setElementsAnchor(null);
            void Promise.all(set.pieces.map((p) => loadStickerResources(p.asset))).then(() => {
              editStore.addImageOverlays(placeStickerSet(set, frameAspect, start, total));
            });
          }}
        />
      )}

      {chaptersAnchor && (
        <ChaptersPanel
          anchor={chaptersAnchor}
          clips={editStore.clips}
          chapters={editStore.chapters}
          captions={editStore.captions}
          currentOutputTime={currentOutputTime}
          durationSec={totalOutputDuration}
          primarySourcePath={file.path}
          onChange={editStore.setChapters}
          onSeek={seekToOutputTime}
          onTurnIntoDoc={() => {
            setChaptersAnchor(null);
            setVideoToDocOpen(true);
          }}
          onClose={() => setChaptersAnchor(null)}
        />
      )}

      {screenStyleAnchor && (
        <ScreenStylePanel
          anchor={screenStyleAnchor}
          screenStyle={editStore.screenStyle}
          onScreenStyle={editStore.setScreenStyle}
          pointerStyle={pointerStyleOf(editStore.pointerStyle)}
          onPointerStyle={editStore.updatePointerStyle}
          keystrokeStyle={keystrokeStyleOf(editStore.keystrokeStyle)}
          onKeystrokeStyle={editStore.updateKeystrokeStyle}
          hasPointer={hasEditablePointer}
          shortcutCount={shortcutCount}
          onClose={() => setScreenStyleAnchor(null)}
        />
      )}

      {captionsAnchor && (
        <CaptionsPanel
          anchor={captionsAnchor}
          captions={editStore.captions}
          lines={captionLines}
          sourcePaths={captionSourcePaths}
          primarySourcePath={file.path}
          currentOutputTime={currentOutputTime}
          onGenerated={editStore.setCaptionTranscripts}
          onUpdateSettings={editStore.updateCaptionSettings}
          onEditLine={editStore.editCaptionLine}
          onClear={editStore.clearCaptions}
          onSeekLine={(line) => onSeek(line.sourcePath, line.sourceStart)}
          onTurnIntoDoc={() => {
            setCaptionsAnchor(null);
            setVideoToDocOpen(true);
          }}
          onClose={() => setCaptionsAnchor(null)}
        />
      )}

      {transcriptAnchor && (
        <TranscriptEditorPanel
          anchor={transcriptAnchor}
          captions={editStore.captions}
          clips={editStore.clips}
          sourcePaths={captionSourcePaths}
          currentOutputTime={currentOutputTime}
          onGenerated={(language, transcripts) => editStore.setCaptionTranscripts(language, transcripts, { captionsEnabled: false })}
          onCut={editStore.cutClipRanges}
          onSeek={(token) => seekToOutputTime(token.outputStart)}
          onClose={() => setTranscriptAnchor(null)}
        />
      )}

      {toolModeAnchor && <ToolModePopover mode={toolMode} anchor={toolModeAnchor} onSelect={setToolMode} onClose={() => setToolModeAnchor(null)} />}

      {selectedClipId && extractAudioAnchor && (
        <ExtractAudioPopover
          anchor={extractAudioAnchor}
          isExtracting={isExtractingAudio}
          onExtract={handleExtractAudio}
          onDetach={handleDetachAudio}
          streamCount={detachStreamCount}
          separationEngine={separationEngine}
          detachStatus={detachStatus}
          onCancel={activeCancelCommand ? () => void invoke(activeCancelCommand) : null}
          onClose={() => setExtractAudioAnchor(null)}
        />
      )}

      {selectedAudioOverlayId &&
        audioPopoverAnchor &&
        (() => {
          const overlay = editStore.audioOverlays.find((o) => o.id === selectedAudioOverlayId);
          if (!overlay) return null;
          return (
            <AudioOverlayPopover
              overlay={overlay}
              anchor={audioPopoverAnchor}
              onUpdate={(patch) => editStore.updateAudioOverlayContent(overlay.id, patch)}
              onDuplicate={() => {
                setSelectedAudioOverlayId(editStore.duplicateAudioOverlay(overlay.id));
                setAudioPopoverAnchor(null);
              }}
              onRepeatToFill={(fadeOutSec) => editStore.repeatAudioOverlayToFill(overlay.id, totalOutputDuration, fadeOutSec)}
              videoEnd={totalOutputDuration}
              timelinePlaying={isPlaying}
              onPreviewStart={() => {
                if (isPlaying) onTogglePlay();
              }}
              onSplitAtPlayhead={
                currentOutputTime > overlay.startTime + 0.1 && currentOutputTime < overlay.endTime - 0.1
                  ? () => {
                      const second = editStore.splitAudioOverlay(overlay.id, currentOutputTime);
                      if (second) {
                        setSelectedAudioOverlayId(second);
                        setAudioPopoverAnchor(null);
                      }
                    }
                  : null
              }
              hasImageClips={editStore.clips.some((c) => isImageClipPath(c.sourcePath))}
              onCutImagesOnBeat={editStore.cutImagesOnBeat}
              onOpenMixer={() => openMixer(audioChannelKey(overlay))}
              onDrawVolume={() => setAutomationOpenId(automationOpenId === overlay.id ? null : overlay.id)}
              cleanupStatus={cleanupStatus(overlay)}
              cleanupError={isCleaned(overlay) ? cleanedFiles[cleanupKey(overlay)]?.error : undefined}
              noiseFocus={audioNoiseFocus === overlay.id}
              onHearOriginal={(hold) => setHearOriginalId(hold ? overlay.id : null)}
              bleedJob={bleedJobs[overlay.id] ?? null}
              onFindBleed={(strength) => findBleed(overlay, strength)}
              onCancelBleed={() => bleedCancels.current.get(overlay.id)?.()}
              onRestoreBleed={() => overlay.bleed && editStore.updateAudioOverlayContent(overlay.id, { src: overlay.bleed.originalSrc, bleed: undefined })}
              volumeLineOpen={automationOpenId === overlay.id}
              onDelete={() => {
                editStore.deleteAudioOverlay(overlay.id);
                setSelectedAudioOverlayId(null);
                setAudioPopoverAnchor(null);
              }}
              onClose={() => {
                setAudioPopoverAnchor(null);
                setAudioNoiseFocus(null);
                setHearOriginalId(null);
              }}
            />
          );
        })()}

      {/* The main video's own audio level - see videoEditTypes.ts's videoAudioMuted/videoAudioVolume
          doc comment for why this is a separate control from any AudioOverlay's own volume/mute.
          Inlined here (not its own component file) since it's only two controls, unlike
          AudioOverlayPopover's fuller set (fades, duplicate, delete). */}
      {activeMarkerPopover &&
        (() => {
          const marker = editStore.markers.find((m) => m.id === activeMarkerPopover.id);
          if (!marker) return null;
          const colors: Array<{ id: "sky" | "amber" | "emerald" | "rose"; label: string; dot: string }> = [
            { id: "sky", label: "Note", dot: "#38BDF8" },
            { id: "amber", label: "Hook", dot: "#FBBF24" },
            { id: "emerald", label: "B-Roll", dot: "#34D399" },
            { id: "rose", label: "Fix", dot: "#FB7185" },
          ];
          return createPortal(
            <div
              data-marker-popover
              style={{ position: "fixed", left: activeMarkerPopover.left, top: activeMarkerPopover.top, zIndex: 9999 }}
              className="w-60 p-2.5 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-xl ring-1 ring-white/15 text-white/90 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-white/90">
                  Marker · {formatTimestamp(marker.time)}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveMarkerPopover(null)}
                  className="text-[10px] text-white/50 hover:text-white px-1"
                >
                  ✕
                </button>
              </div>
              <input
                autoFocus
                type="text"
                value={marker.label}
                placeholder="Label (e.g. Hook, B-roll cut, Fix audio)…"
                onChange={(e) => editStore.updateMarker(marker.id, { label: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    setActiveMarkerPopover(null);
                  }
                }}
                className="w-full px-2 py-1 rounded bg-white/[0.06] border border-white/15 text-[11px] text-white placeholder-white/40 focus:outline-none focus:border-sky-400"
              />
              <div className="grid grid-cols-4 gap-1">
                {colors.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => editStore.updateMarker(marker.id, { color: c.id })}
                    className={`flex items-center justify-center gap-1 py-1 rounded text-[10px] transition-colors ${
                      marker.color === c.id
                        ? "bg-white/15 text-white ring-1 ring-white/30"
                        : "bg-white/[0.04] text-white/60 hover:bg-white/10"
                    }`}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.dot }} />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-white/10">
                <button
                  type="button"
                  title="Convert all timeline markers into YouTube / MP4 chapters"
                  onClick={() => {
                    const converted = editStore.markers
                      .map((m, idx) => chapterAtOutputTime(editStore.clips, m.time, m.label.trim() || `Chapter ${idx + 1}`))
                      .filter((c): c is NonNullable<typeof c> => c !== null);
                    if (converted.length > 0) {
                      editStore.setChapters([...editStore.chapters, ...converted]);
                      setActiveMarkerPopover(null);
                    }
                  }}
                  className="px-2 py-1 rounded text-[10px] font-medium bg-violet-500/20 hover:bg-violet-500/30 text-violet-200 border border-violet-400/30 transition-colors"
                >
                  Markers → Chapters ({editStore.markers.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    editStore.deleteMarker(marker.id);
                    setActiveMarkerPopover(null);
                  }}
                  className="px-2 py-1 rounded text-[10px] text-rose-300 hover:bg-rose-500/20 transition-colors"
                >
                  Delete
                </button>
              </div>
            </div>,
            document.body
          );
        })()}

      {trackAudioPopoverAnchor && (
        <TrackAudioPopover
          anchor={trackAudioPopoverAnchor}
          volume={editStore.videoAudioVolume}
          muted={editStore.videoAudioMuted}
          onSetVolume={editStore.setVideoAudioVolume}
          onSetMuted={editStore.setVideoAudioMuted}
        />
      )}
      </Suspense>
    </div>
  );
};

export default VideoTimelineDocker;
