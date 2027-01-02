import './player.css';
import React, { startTransition, useState, useRef, useEffect, useMemo, useImperativeHandle, ChangeEvent, MouseEvent, PointerEvent } from 'react';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { trackEvent } from '../utils/telemetry';
import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { createPortal } from 'react-dom';
import { IoPause, IoPlay, IoPlaySkipBack, IoPlaySkipForward, IoPlaySkipForwardOutline, IoRepeat, IoRepeatOutline, IoBookmark, IoBookmarkOutline, IoTrashOutline, IoSparklesOutline, IoClose, IoAddCircleOutline, IoDocumentTextOutline, IoLanguageOutline, IoMicOutline, IoSchoolOutline } from 'react-icons/io5';
import { IoIosArrowBack, IoIosArrowForward } from 'react-icons/io';
import { FaClosedCaptioning, FaCog } from 'react-icons/fa';
import { BsFullscreen, BsFullscreenExit } from 'react-icons/bs';
import { RxDoubleArrowLeft, RxDoubleArrowRight } from 'react-icons/rx';
import Alert from './custom/Alert';
import PlaytimeSettings from './custom/PlaytimeSettings';
import useAutoHideControls from '../hooks/useAutoHideControls';
import { downsamplePeaks, getWaveformPeaks } from '../utils/audioWaveform';

// Import utility functions
import {
  formatDuration,
  getVolumeLevel,
  adjustPlaybackRate,
  skipTime,
  setVolume,
  toggleFullscreen,
  togglePictureInPicture,
  updateTimelineProgress,
  CAPTIONS_LANGUAGE_OPTIONS
} from '../utils/videoUtils';

import { createKeyboardHandler } from '../handlers/keyboardHandlers';
import Dropdown from './custom/Dropdown';
import { FrameRect, computeLetterboxRect } from '../utils/videoFrameRect';
import { ActiveClipEffects, clipFrameAffine, cssFilterForColorPreset, insetFraming, isIdentityAffine, playerFraming, vignetteBackground } from '../utils/videoColorFilters';
import { CaptionSettings, ClipCrop, hasAudioCleanup } from '../utils/videoEditTypes';
import { isNeutralFx, type AudioFx } from '../utils/audioFx';
import { createTrackFxNode, loadTrackFxModule, loadWorkletModule, masterInput, mixerContext, reopenMixerOutput, resumeMixer, setListenLevel, setNodeFx, useTimelineMuted } from '../utils/mixerGraph';
import { SubtitleCue, buildCaptionLines, cuesToCaptionWords, parseSubtitleFile } from '../utils/captions';
import { loadPlayerCaptionSettings, savePlayerCaptionSettings } from '../utils/playerCaptionSettings';
import CaptionOverlayLayer from './video/CaptionOverlayLayer';
import GradeCanvas from './video/GradeCanvas';
import BlurBackdrop from './video/BlurBackdrop';
import { speedAtSource } from '../utils/clipTiming';
import ThumbnailPicker, { ScrubSpriteMeta, ThumbnailChoice } from './video/ThumbnailPicker';
import VideoToDocModal from './video/VideoToDocModal';
import {
  getNativePlaybackSnapshot,
  getSmoothNativeOutputTime,
  isNativePhotoModeActive,
  nativePause,
  nativePlay,
  nativeSetSpeed,
  nativeTogglePlay,
  subscribeNativePlayback,
} from '../editor/nativePlaybackBus';
import { sharedPlayheadClock } from '../utils/smoothPlayheadClock';
import { getPlayableUrl, isNonVideoConformSource, isPictureless } from '../utils/playableVideo';
import type { Lut3D } from '../utils/colorGrade';
import { PlayerCaptionsPanel, PlayerChaptersPanel } from './video/PlayerSidePanels';
import { PlayerStudyPanel, type AbLoopState } from './video/PlayerStudyPanel';
import { captureVideoFrameDataUrl, extractCaptionQuoteAt, loadStudyNotes, saveStudyNotes, sortStudyNotes, type StudyNote, type StudyNoteTag } from '../utils/videoStudyNotes';
import { useToolPanelHost } from './docker/ToolPanelHost';
import { loadRnnoise, RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor';
import rnnoiseWorkletPath from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import BrandLoader from './common/BrandLoader';
import rnnoiseWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasmPath from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';




interface TimelineProgress {
  currentTime: string;
  totalTime: string;
}

// Mirrors the Rust side's ConversionProgress (src-tauri/src/commands/conversion.rs), emitted by
// run_conversion (shared by get_playable_preview and the manual "Convert" dialog).
interface ConversionProgress {
  input_path: string;
  output_path: string;
  progress: number;
  status: 'starting' | 'processing' | 'completed' | 'failed';
  message: string;
}

// Mirrors the Rust side's ScrubSprite (src-tauri/src/commands/conversion.rs), returned by
// get_video_scrub_sprite - a pre-generated grid image of downsampled frames the scrub bar crops
// per-hover instead of decoding a fresh frame on every mouse move.

// A user- or silence-detection-placed marker on the timeline - persisted as a `.chapters.json`
// sidecar next to the video (save_video_chapters/load_video_chapters, video_edits.rs), the same
// write-tmp-then-rename convention as the timeline editor's own `.edits.json`, just a separate,
// much smaller file so having chapters never implies the file has been opened in the full editor.
export interface Chapter {
  id: string;
  time: number;
  label: string;
}

const formatChapterTime = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

// Converts SRT subtitle text to WebVTT, the only format a native <track> element understands.
// The two formats are otherwise line-for-line identical - just a "WEBVTT" header, and "," instead
// of "." as the sub-second separator in timestamps (00:00:01,000 vs 00:00:01.000).
const srtToVtt = (srtText: string): string => {
  const body = srtText.replace(/\r\n?/g, '\n').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${body}`;
};

// Reads a subtitle file's raw bytes via the backend (sidesteps the frontend fs allowlist scope the
// same way docxImport/docImagePaste already do for their own file reads), converts to WebVTT if
// it's an .srt, and wraps it as a Blob URL with an explicit text/vtt type. A Blob URL - not
// convertFileSrc - is required here: Tauri's asset:// protocol guesses Content-Type from the file
// extension, and its MIME table doesn't know .vtt, so it serves one as text/html - which <track>
// silently refuses to parse as WebVTT (no error event, cues just never load). A Blob lets this set
// the exact MIME type itself instead of depending on that guess. media-src in tauri.conf.json's
// CSP was widened to include blob: specifically to allow this.
const loadCaptionsSrc = async (path: string): Promise<string> => {
  const bytes = await invoke<ArrayBuffer>('read_file_bytes', { path });
  const text = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
  const vttText = path.toLowerCase().endsWith('.srt') ? srtToVtt(text) : text;
  return URL.createObjectURL(new Blob([vttText], { type: 'text/vtt' }));
};

type VolumeLevel = 'low' | 'high' | 'muted';
// PDFs are handled by the dedicated PdfAnnotator component (see Dashboard.tsx routing) —
// they never reach this component, so 'pdf' is intentionally not a MediaType here.
type MediaType = 'video' | 'audio' | 'image';

// Component interfaces for keyboard handler
interface KeyboardHandlerActions {
  togglePauseAndPlay: () => void;
  toggleFullScreenMode: () => Promise<void>;
  toggleTheaterMode: () => void;
  toggleMiniPlayerMode: () => Promise<void>;
  toggleMute: () => void;
  toggleCaptions: () => void;
  playbackSpeedIncrease: () => void;
  playbackSpeedReduce: () => void;
  seekBackward: () => void;
  seekForward: () => void;
  stepFrameBackward: () => void;
  stepFrameForward: () => void;
  toggleShortcutsOverlay: () => void;
  playPrevious?: () => void;
  playNext?: () => void;
  toggleEditor?: () => void;
  quickStudyNote?: () => void;
  quickSnapSlide?: () => void;
  quickAddChapter?: () => void;
  setLoopA?: () => void;
  setLoopB?: () => void;
  clearLoop?: () => void;
  seekPercent?: (fraction: number) => void;
}

// Arrow-key nudge amount, in seconds - matches the YouTube/VLC/QuickTime convention for a single
// keypress. Intentionally not tied to `currentSkipTime` (the on-screen skip buttons' own,
// user-adjustable amount): that control is for jumping past whole sections, this one is for
// frame-accurate scrubbing while trimming/reviewing a recording.
const ARROW_SEEK_SECONDS = 5;
export interface EditTimeline {
  duration: number;
  // null while it can't be read (the player is switching clips) - the bar then holds still.
  getTime: () => number | null;
  seek: (time: number) => void;
  // The edit's own chapters, in its time - shown and edited in place of the file's while editing.
  chapters: Chapter[];
  onChaptersChange: (next: Chapter[]) => void;
}
interface VideoPlayerProps {
  src?: string;
  title?: string;
  // "Edit video" in the settings menu - opens (or closes) the editor for what's playing.
  onEditVideo?: () => void;
  isEditingVideo?: boolean;
  // While the timeline editor drives playback: the edit's own time, so the scrub bar and the time
  // readout show where you are in the edit (0:12 / 0:35) instead of inside whichever clip's file is
  // loaded - a photo's preview proxy runs for ten minutes, so its bar barely moved. Seeks go back
  // through the timeline, which knows which clip a time falls in.
  editTimeline?: EditTimeline | null;
  autoPlay?: boolean;
  // Real filesystem path behind `src` (which is already a browser-loadable asset:// URL) -
  // needed only to invoke get_playable_preview if native playback fails. Without it, a decode
  // failure has no recovery path and just shows black, same as before this existed.
  filePath?: string;
  // Seeks here once metadata is loaded — lets a caller resume audio/video where a previous
  // session left off instead of always restarting at 0.
  initialTime?: number;
  // Native <video loop> — used for single-track repeat, since the browser handles it without
  // ever firing 'ended' (and therefore without our own auto-advance logic getting involved).
  loop?: boolean;
  onTimeUpdate?: (time: number) => void;
  onEnded?: () => void;
  // Round-trips play/pause state out, mirroring onTimeUpdate - fires from the native <video>
  // 'play'/'pause' events, so it stays correct regardless of what triggered the change (this
  // player's own button, togglePlay() from outside, keyboard shortcuts, autoplay, etc).
  onPlayStateChange?: (isPlaying: boolean) => void;
  // Controls the Autoplay toggle (button + settings row). When the caller passes both of these,
  // the toggle becomes fully controlled - its displayed state and every click are driven by the
  // caller instead of local state. This matters because this component is fully remounted (`key`)
  // whenever the played file changes, so any local toggle state can't survive across files - the
  // caller (Dashboard) is the only place autoplay-next state can actually persist.
  autoplayNext?: boolean;
  onAutoplayNextChange?: () => void;
  // Renders arbitrary content positioned/sized to exactly the letterboxed picture area (not the
  // whole container) - a render-prop rather than a plain node so the caller can convert its own
  // content's normalized coordinates using the same pixel rect this component already computes,
  // without re-measuring it independently. Keeps VideoPlayer itself fully generic - it has no
  // idea what's actually being rendered inside (text overlays, or anything else later).
  overlay?: (frameRect: FrameRect) => React.ReactNode;
  // Pinned to the left end of the control bar, showing/hiding with it - Dashboard's "Back to …"
  // button, which used to be its own row above the player and cost the picture that height.
  controlsLeading?: React.ReactNode;
  // Opens/closes the player's own sidebar panels (viewing captions, chapters). When set, the
  // parent shows its Tools tab for them (and provides ToolPanelHost); when absent, chapters keep
  // their popup menu and captions have no sidebar option.
  onSidebarPanelChange?: (open: boolean) => void;
  // The primary video's own persisted/exported audio level (useVideoEditStore's
  // videoAudioMuted/videoAudioVolume) - distinct from this component's own volume slider/mute
  // button just below, which is pure local listening convenience that never leaves this session.
  // Applied multiplicatively on top of that local volume (see the effect that computes .volume),
  // so turning either one down is audible, and the local control never overrides what the track
  // itself is actually set to.
  trackVolume?: number; // 0..1, defaults to 1
  trackMuted?: boolean;
  // The video sound's mixer effects (EQ/compressor/balance - audioFx.ts), played through the
  // track-fx worklet after everything else; `meterTrack` routes the sound through it even with no
  // effects set, so the mixer's meter can read its level.
  trackFx?: AudioFx;
  meterTrack?: boolean;
  // The currently active clip's own color grade/Ken Burns fields (VideoTimelineDocker's
  // onActiveClipChange, threaded through by Dashboard) - null/undefined means "no clip tracked
  // yet or neither effect set", same as trackVolume/trackMuted this component stays fully clip-
  // unaware otherwise, just applying whatever small descriptor it's handed straight to the
  // <video> element's own CSS.
  activeClipEffects?: ActiveClipEffects | null;
  // The active clip's color grade, baked to a 3D LUT (colorGrade.ts) - shown through GradeCanvas's
  // WebGL layer. null/undefined = no grade, the video shows directly.
  gradeLut?: Lut3D | null;
  // Playback proxy resolution scale ("full" | "half" | "quarter") from WorkspacePageBar.
  playbackResolution?: 'full' | 'half' | 'quarter';
  // Live status of the noise-reduction Web Audio graph below - "calibrating" while the worklet
  // module is loading and/or its noise profile is being learned, "active" once real subtraction
  // is running, "idle" whenever activeClipEffects?.noiseReduction is unset/0 (including before
  // the feature has ever been touched at all this session). NoiseReductionPopover (mounted by a
  // sibling, VideoTimelineDocker) surfaces this as its spinner - same "report state upward for a
  // sibling to consume" shape as onActiveClipChange itself.
  onNoiseReductionStatusChange?: (status: "idle" | "calibrating" | "active") => void;
  // Previous/next file in the same category (Dashboard's navigateAudio/navigateVideo) - shown as
  // skip buttons either side of play/pause so switching files doesn't need the sidebar. Omitted
  // (no buttons) when there's nothing else to switch to.
  onPrevious?: () => void;
  onNext?: () => void;
  // The Screen Style's content rectangle (fractions of the frame - screenStyle.ts): the picture is
  // drawn inside it instead of filling the frame, the frame's wallpaper drawn around it by the
  // caller. Null/undefined: the picture fills the frame.
  contentInset?: { x: number; y: number; width: number; height: number } | null;
  // "blur": a canvas's Blur background (canvasFormats.ts) - around a clip that doesn't fill the
  // frame, a blurred copy of it instead of black, as export draws it (frame_fit_blur_chain).
  frameBackground?: "blur" | null;
}

// Imperative handle so a caller (Dashboard, for the video-tools timeline's playhead) can seek
// this player from the outside — there's no controlled "currentTime" prop, since native
// <video>/timeupdate already round-trips position out via onTimeUpdate; this is just the one
// missing direction back in. togglePlay is the same idea for play/pause - onPlayStateChange
// below is its own round-trip out, mirroring onTimeUpdate.
//
// loadSource swaps the underlying <video>'s source *without* going through the `src` prop or
// Dashboard's `selectedFile` state - needed for previewing a timeline clip that references a
// different file than the one actually open (a clip dragged in from elsewhere): swapping
// `selectedFile` itself would change what the *whole app* considers open (title, sidebar
// selection, which edit session's timeline is showing), which is wrong for what's meant to be a
// transient preview-only switch. Since the `src` prop is unchanged across this, VideoPlayer's own
// prop-driven load effect never fights this override - it only re-runs when `src` itself changes.
export interface VideoPlayerHandle {
  seek: (time: number) => void;
  togglePlay: () => void;
  // Starts playback if paused (no-op if already playing) - unlike togglePlay, safe to call blind.
  play: () => void;
  // `sourcePath` (the file behind `src`) lets a clip the webview can't show - an HEVC .MOV playing
  // sound over black, an .avi - be swapped for its playable copy (playableVideo.ts).
  // `seekTime` may be a function, read once the new source is ready - a gapless handoff
  // (ClipHandoffLayer) passes where its standby has got to by then. Resolves once the player has
  // landed on that frame (or the load failed).
  // `play`: start playing once there (playback running on into the next clip) - by default it keeps
  // whatever the player was doing, so a seek into another clip while paused stays paused.
  loadSource: (src: string, seekTime: number | (() => number), sourcePath?: string, play?: boolean) => Promise<void>;
  // Imperatively overrides the crop transform for as long as a crop drag is in progress (pass
  // null once it ends) - ClipCropOverlay (Dashboard) calls this on every pointer move so the
  // actual video pixels track the drag in real time instead of only jumping to the new crop once
  // it round-trips through the store and back down as a new activeClipEffects prop. Deliberately
  // NOT plumbed through React state/props: at drag-move frequency that would re-render Dashboard's
  // whole tree every few milliseconds, so this writes video.style.transform directly instead, the
  // same "bypass React for a hot path" idiom the Ken Burns rAF loop below already uses.
  previewCropLive: (crop: ClipCrop | null) => void;
  // A/B compare: true routes the untouched original audio to the speakers instead of the cleaned
  // signal (NoiseReductionPopover's "Hold to hear original"), false switches back.
  setNoisePreviewBypass: (bypass: boolean) => void;
  // What's actually on screen right now, read straight off the <video> - for per-frame preview
  // layers (TransitionPreviewLayer) that need the exact current time and need to know whether a
  // source swap (loadSource) has finished: `src` is the URL last assigned, and `hasFrame` is false
  // until that source has decoded a frame to show. `paused` lets a layer that plays its own
  // <video> in step (the transition's moving outgoing tail) follow play/pause/scrub.
  getPlaybackState: () => {
    src: string | null;
    time: number;
    duration: number;
    hasFrame: boolean;
    paused: boolean;
    ended: boolean;
    seeking: boolean;
    volume: number;
    muted: boolean;
    playbackRate: number;
    isFullscreen: boolean;
    captionsOn: boolean;
    hasCaptions: boolean;
    hasPrev: boolean;
    hasNext: boolean;
  } | null;
  toggleMute: () => void;
  setVolumeLevel: (level: number) => void;
  setPlaybackRate: (rate: number) => void;
  toggleFullscreen: () => void;
  toggleCaptions: () => void;
  playPrevious: () => void;
  playNext: () => void;
  // The <video> itself - transitions that move the incoming clip paint what it shows (with its
  // inline framing transform/filter, or GradeCanvas's graded copy) into their own canvas.
  getVideoElement: () => HTMLVideoElement | null;
  // Opens the "Set thumbnail" picker for this video (waits for it to load if it just opened).
  openThumbnailPicker: () => void;
}

// Decoded noise samples (mono 48kHz PCM from decode_audio_range), keyed by file+range. A handful
// of entries at most - each is <= 10s (~1.9MB) - so the oldest is evicted past NOISE_PCM_CACHE_MAX.
const NOISE_PCM_CACHE_MAX = 6;
const noisePcmCache = new Map<string, Promise<Float32Array>>();
function loadNoiseSamplePcm(sourcePath: string, start: number, end: number): Promise<Float32Array> {
  const key = `${sourcePath}|${start.toFixed(3)}|${end.toFixed(3)}`;
  let cached = noisePcmCache.get(key);
  if (!cached) {
    cached = invoke<ArrayBuffer>('decode_audio_range', { sourcePath, start, end }).then((buf) => new Float32Array(buf));
    cached.catch(() => noisePcmCache.delete(key));
    noisePcmCache.set(key, cached);
    if (noisePcmCache.size > NOISE_PCM_CACHE_MAX) noisePcmCache.delete(noisePcmCache.keys().next().value!);
  }
  return cached;
}

// Settings > Noise - the player's own "just make this sound better while I watch" choice, separate
// from any clip edit: never saved into the file or its edit sidecar, only remembered as a viewing
// preference (localStorage, same as the captions prefs) so it carries over to the next file.
export type PlayerNoise = { mode: 'reduce' | 'remove'; strength: number } | null;
const PLAYER_NOISE_KEY = 'briefcast:playerNoise';
const readPlayerNoise = (): PlayerNoise => {
  try {
    const v = JSON.parse(localStorage.getItem(PLAYER_NOISE_KEY) ?? 'null');
    if ((v?.mode === 'reduce' || v?.mode === 'remove') && typeof v.strength === 'number') {
      return { mode: v.mode, strength: Math.max(0.05, Math.min(1, v.strength)) };
    }
  } catch {
    // Missing/corrupt/locked-down storage - start with it off.
  }
  return null;
};
// Layers the player's noise choice over the active clip's own effects (or stands alone when no
// timeline clip is tracked), so the one cleanup graph below serves both. While it's on it decides
// the denoise mode/strength; the clip's own extras (low-cut, hum, gate, levelling) still apply.
const withPlayerNoise = (fx: ActiveClipEffects | null, noise: PlayerNoise): ActiveClipEffects | null => {
  if (!noise) return fx;
  const base: ActiveClipEffects = fx ?? { id: 'player', sourceStart: 0, sourceEnd: 0 };
  return { ...base, noiseReduction: noise.strength, audioCleanup: { ...base.audioCleanup, mode: noise.mode } };
};

const VideoPlayer = React.forwardRef<VideoPlayerHandle, VideoPlayerProps>(({ src, autoPlay = true, filePath, initialTime, loop = false, onTimeUpdate, onEnded, onPlayStateChange, autoplayNext, onAutoplayNextChange, overlay, trackVolume = 1, trackMuted = false, trackFx, meterTrack = false, activeClipEffects = null, gradeLut = null, playbackResolution = 'full', onNoiseReductionStatusChange, onPrevious, onNext, controlsLeading, onSidebarPanelChange, contentInset = null, onEditVideo, isEditingVideo, editTimeline = null, frameBackground = null }, ref) => {
  // While loadSource is switching files: whether to play once there. Play/pause pressed meanwhile
  // (togglePauseAndPlay) changes it - the timeline's Play-from-the-end seeks and then plays.
  const loadPlayIntentRef = useRef<boolean | null>(null);
  const loadSeqRef = useRef<number>(0);
  const loadCleanupRef = useRef<(() => void) | null>(null);
  const editTimelineRef = useRef(editTimeline);
  editTimelineRef.current = editTimeline;
  // Skips move through the edit while it drives playback, not past the end of one clip's file.
  const skipBy = (seconds: number): void => {
    const edit = editTimelineRef.current;
    const t = edit?.getTime();
    if (edit && t != null) edit.seek(Math.max(0, Math.min(edit.duration, t + seconds)));
    else if (!edit) skipTime(videoRef.current, seconds);
  };
  const contentInsetRef = useRef(contentInset);
  contentInsetRef.current = contentInset;
  // The Blur background's layer (blurInnerRef - moved by the clip's crop / Ken Burns with the
  // picture) and the small canvas the current frame is drawn into, blurred by CSS.
  const blurInnerRef = useRef<HTMLDivElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);
  // Refs
  const videoRef = useRef<HTMLVideoElement>(null);
  // Mirrors the activeClipEffects prop into a ref, kept fresh every render, so applyCropAndKenBurns
  // (called both from the effect below AND imperatively from previewCropLive, whose own closure is
  // frozen at mount - see the comment on the useImperativeHandle factory) always reads the current
  // value instead of whatever activeClipEffects happened to be at mount time.
  //
  // Holds audioEffects (the clip's effects with Settings > Noise layered on top) - identical to the
  // prop for every visual field, which withPlayerNoise never touches.
  const [playerNoise, setPlayerNoiseState] = useState<PlayerNoise>(readPlayerNoise);
  const setPlayerNoise = (next: PlayerNoise): void => {
    setPlayerNoiseState(next);
    try {
      localStorage.setItem(PLAYER_NOISE_KEY, JSON.stringify(next));
    } catch {
      // Private/locked-down storage - still works for this session.
    }
  };
  const isEditingVideoRef = useRef(isEditingVideo);
  isEditingVideoRef.current = isEditingVideo;
  const [videoTrackHidden, setVideoTrackHidden] = useState(false);
  useEffect(() => {
    const onVis = (e: Event) => {
      const visible = (e as CustomEvent<{ visible?: boolean }>).detail?.visible;
      setVideoTrackHidden(visible === false);
    };
    window.addEventListener('briefcast:video-track-visibility', onVis);
    return () => window.removeEventListener('briefcast:video-track-visibility', onVis);
  }, []);
  useEffect(() => {
    if (!isEditingVideo) setVideoTrackHidden(false);
  }, [isEditingVideo]);
  const audioEffects = useMemo(
    () => (isEditingVideo ? activeClipEffects : withPlayerNoise(activeClipEffects, playerNoise)),
    [isEditingVideo, activeClipEffects, playerNoise]
  );
  const activeClipEffectsRef = useRef(audioEffects);
  activeClipEffectsRef.current = audioEffects;
  // Mirrors the cleanup graph's status for the Settings > Noise row.
  const [noiseStatus, setNoiseStatus] = useState<'idle' | 'calibrating' | 'active'>('idle');
  // Non-null exactly while ClipCropOverlay has an in-progress drag - see previewCropLive below and
  // VideoPlayerHandle's own doc comment on it.
  const liveCropOverrideRef = useRef<ClipCrop | null>(null);

  // AudioContext backing live noise-reduction preview - created eagerly on mount (see the pre-warm
  // effect below) rather than lazily on first use, specifically so the worklet module is already
  // loaded and registered by the time any clip's noiseReduction first turns on. That matters
  // because createMediaElementSource(video) - the operation that actually reroutes this element's
  // audio through the graph - can only be safely followed by a gap-free connect() once the
  // AudioWorkletNode it needs to connect THROUGH can be constructed synchronously; constructing it
  // requires addModule() to have already resolved. Doing that resolve-wait BEFORE ever touching the
  // element's audio (rather than after, as an earlier version of this did) is what avoids a real,
  // user-reported stall: detaching an already-playing element's native audio path and only
  // reconnecting it once an async module load finishes left a gap the media pipeline's AV-sync
  // clock could stall on, which read as "clicking the clip stopped playback".
  const noiseCtxRef = useRef<AudioContext | null>(null);
  // Once this element's sound runs through Web Audio it meets the timeline's other sounds on the
  // mixer's master bus, and the listening volume moves there (setListenLevel).
  const [routedToMixer, setRoutedToMixer] = useState(false);
  const noiseWorkletReadyRef = useRef<Promise<void> | null>(null);
  // This element's one MediaElementAudioSourceNode (createMediaElementSource can only ever be called
  // once per element) and the bus everything audible flows through to the speakers, both on
  // noiseCtxRef. Shared by the audio-file visualizer (which taps `bus`) and the cleanup graph
  // (which takes over from the direct source -> bus passthrough) - Settings > Noise means cleanup
  // can now run on audio files too, so the two can no longer live in separate contexts.
  const mediaSourceRef = useRef<{ source: MediaElementAudioSourceNode; bus: GainNode } | null>(null);
  const attachMediaSource = (ctx: AudioContext, video: HTMLVideoElement) => {
    if (!mediaSourceRef.current) {
      const source = ctx.createMediaElementSource(video);
      const bus = new GainNode(ctx, { gain: 1 });
      // Onto the mixer's master bus with every other sound (mixerGraph.ts) - the listening volume
      // is applied after it from here on (see the volume effect).
      bus.connect(masterInput());
      source.connect(bus);
      mediaSourceRef.current = { source, bus };
      setRoutedToMixer(true);
    }
    return mediaSourceRef.current;
  };
  // The video sound's mixer channel: bus -> track-fx worklet -> master bus. Built once, the first
  // time effects or the meter are wanted.
  const trackFxRef = useRef<{ node: AudioWorkletNode } | null>(null);
  const trackFxSetupRef = useRef(false);
  const trackFxLatestRef = useRef(trackFx);
  trackFxLatestRef.current = trackFx;
  // Real-time audio-reactive visualizer for audio-file playback (mediaType 'audio' only).
  const audioAnalyserRef = useRef<AnalyserNode | null>(null);
  const visualizerCanvasRef = useRef<HTMLCanvasElement>(null);
  // The cleanup graph, built once addModule has resolved AND a clip has actually asked for any
  // audio cleanup - null until then, so a session that never touches the feature never pays for a
  // MediaElementAudioSourceNode (the AudioContext/worklet-load above touches nothing about this
  // element's audio by itself; only createMediaElementSource does). Kept for the rest of this
  // mount once created (turning everything off just sets every stage transparent) - never torn
  // down mid-session, since createMediaElementSource can only ever be called once per element.
  //
  // source -> lowCut -> hum[0..2] -> reduce (spectral worklet)      -> reduceGain -+
  //                                -> rnnoise (added lazily)        -> wetGain    -+-> gate -> leveler -> processedGain -> out
  //                                -> dryDelay                      -> dryGain    -+
  // source ----------------------------------------------------------------------------------> originalGain -> out
  //
  // "Remove" mode mixes RNNoise's output with the delay-aligned original (strength = wet share),
  // the same thing arnndn's `mix` does on export. originalGain/processedGain crossfade for the A/B
  // "hold to hear original" compare.
  const noiseGraphRef = useRef<{
    ctx: AudioContext;
    source: MediaElementAudioSourceNode;
    lowCut: BiquadFilterNode;
    hum: BiquadFilterNode[];
    reduce: AudioWorkletNode;
    reduceGain: GainNode;
    rnnoise: AudioWorkletNode | null;
    wetGain: GainNode;
    dryGain: GainNode;
    gate: AudioWorkletNode;
    leveler: AudioWorkletNode;
    processedGain: GainNode;
    originalGain: GainNode;
  } | null>(null);
  // In-flight RNNoise load (wasm fetch + worklet module) - started the first time any clip uses
  // "Remove" mode, shared by every later request.
  const rnnoiseLoadRef = useRef<Promise<void> | null>(null);
  // True from the moment graph attachment (awaiting noiseWorkletReadyRef, then
  // createMediaElementSource+connect) starts until it either succeeds (noiseGraphRef.current gets
  // set) or fails - guards against a second concurrent attempt if the effect below re-fires (the
  // user nudging the strength slider again) while the first attempt is still in flight: since
  // createMediaElementSource may only ever be called ONCE per <video> element, a second call while
  // the first is still pending would throw.
  const noiseGraphSetupInProgressRef = useRef(false);
  // Set once on unmount so a still-in-flight attachment doesn't try to wire up a node after the
  // fact.
  const noiseGraphUnmountedRef = useRef(false);
  // Which clip id the spectral worklet's noise estimate belongs to, so the effect below only sends
  // {type:'reset'} when the ACTIVE CLIP actually changes, not on every strength tweak.
  const lastCalibratedClipIdRef = useRef<string | null>(null);
  // True while a picked noise sample is being decoded and handed to the spectral worklet (it posts
  // 'calibrated' once the profile is in) - keeps the status reported as "calibrating" meanwhile.
  const noiseLearningRef = useRef(false);
  // Which noise sample (sourcePath|start|end) the worklet currently holds a profile for, or null
  // for "adaptive tracking" - so a profile is only re-decoded/re-sent when the pick changes.
  const noiseProfileKeyRef = useRef<string | null>(null);
  // Fresh every render so the keyboard handler (bound once per mediaType) never calls a stale one.
  const onPreviousRef = useRef(onPrevious);
  onPreviousRef.current = onPrevious;
  const onEditVideoRef = useRef(onEditVideo);
  onEditVideoRef.current = onEditVideo;
  const onNextRef = useRef(onNext);
  onNextRef.current = onNext;
  const onNoiseReductionStatusChangeRef = useRef<VideoPlayerProps['onNoiseReductionStatusChange']>(undefined);
  onNoiseReductionStatusChangeRef.current = (status) => {
    setNoiseStatus(status);
    onNoiseReductionStatusChange?.(status);
  };

  // Pre-warm: kicks off the AudioContext + worklet module load immediately on mount, well before
  // any clip has actually asked for noise reduction - see noiseCtxRef's own doc comment for why.
  // Constructing an AudioContext and loading a module into it touches nothing about this <video>
  // element's own audio output, so this is free/invisible for the (common) case where noise
  // reduction is never used at all this session. 48kHz because RNNoise ("Remove" mode) only works
  // at that rate - the media element source is resampled into it automatically.
  useEffect(() => {
    noiseGraphUnmountedRef.current = false;
    // If React StrictMode / HMR remounted after cleanup disconnected the existing MediaElementSource,
    // re-wire source -> bus -> (trackFx | masterInput) immediately so the <video> clock never stalls.
    if (mediaSourceRef.current) {
      const { source, bus } = mediaSourceRef.current;
      try {
        source.connect(bus);
        if (trackFxRef.current) {
          bus.connect(trackFxRef.current.node);
          trackFxRef.current.node.connect(masterInput());
        } else {
          bus.connect(masterInput());
        }
      } catch {
        // Already connected
      }
    }
    return () => {
      noiseGraphUnmountedRef.current = true;
      mediaSourceRef.current?.source.disconnect();
      mediaSourceRef.current?.bus.disconnect();
      trackFxRef.current?.node.disconnect();
    };
  }, []);

  // The one function allowed to write video.style.transform for crop/Ken Burns (see the effect
  // further down) - factored out so previewCropLive can also call it directly, outside of React's
  // effect timing, for the drag-move hot path. Reads everything through refs (never a closed-over
  // prop) so it stays correct no matter which render's closure instance ends up captured by
  // useImperativeHandle's frozen (deps=[]) factory below - the same reasoning as togglePlay's own
  // forward-reference comment, just via refs instead of "runs after the render body".
  const applyCropAndKenBurns = () => {
    const video = videoRef.current;
    if (!video) return;
    const effects = activeClipEffectsRef.current;
    const crop = liveCropOverrideRef.current ?? effects?.crop;
    const kb = effects?.kenBurns;
    const hasClipKfs = !!(effects?.keyframes && effects.keyframes.length > 0);
    const progress = (kb || hasClipKfs) && effects
      ? (video.currentTime - effects.sourceStart) / Math.max(0.01, effects.sourceEnd - effects.sourceStart)
      : 0;
    // Export's exact framing: fitted into the project frame, then flip -> crop -> Ken Burns / Clip Keyframes
    // (clipFrameAffine), clipped to the frame (playerFraming).
    const m = clipFrameAffine({ crop, kenBurns: kb, keyframes: effects?.keyframes, speed: effects?.speed, flipHorizontal: effects?.flipHorizontal, sourceStart: effects?.sourceStart, sourceEnd: effects?.sourceEnd }, progress);
    // ...then, with a Screen Style, into its content rectangle.
    const framing = insetFraming(
      playerFraming(
        m,
        { width: video.clientWidth, height: video.clientHeight },
        { width: video.videoWidth, height: video.videoHeight },
        effects?.frame ?? null
      ),
      contentInsetRef.current
    );
    video.style.transformOrigin = framing.transform ? '0 0' : '';
    video.style.transform = framing.transform;
    video.style.clipPath = framing.clipPath;
    // The Blur background is part of the frame the clip was fitted into, so crop / Ken Burns /
    // mirror move it too (export fits first, then crops - frame_fit_blur_chain before crop_chain).
    const blurInner = blurInnerRef.current;
    if (blurInner) {
      blurInner.style.transformOrigin = '0 0';
      blurInner.style.transform = isIdentityAffine(m) ? '' : `matrix(${m.ax}, 0, 0, ${m.ay}, ${blurInner.clientWidth * m.bx}, ${blurInner.clientHeight * m.by})`;
    }
  };

  const remoteUiStateRef = useRef({ isFullscreen: false, captionsVisible: false });
  const remoteActionsRef = useRef<{
    toggleMute: () => void;
    setVolumeLevel: (level: number) => void;
    setPlaybackRate: (rate: number) => void;
    toggleFullscreen: () => void;
    toggleCaptions: () => void;
  }>({
    toggleMute: () => {},
    setVolumeLevel: () => {},
    setPlaybackRate: () => {},
    toggleFullscreen: () => {},
    toggleCaptions: () => {},
  });

  useImperativeHandle(ref, () => ({
    seek: (time: number) => {
      const video = videoRef.current;
      if (!video) return;
      const duration = video.duration;
      video.currentTime = Number.isFinite(duration) ? Math.max(0, Math.min(time, duration)) : Math.max(0, time);
    },
    // togglePauseAndPlay is declared further down in this component, but this factory only
    // actually runs (via useImperativeHandle's internal effect) after the whole render body -
    // including that declaration - has executed, so the forward reference is safe.
    togglePlay: () => togglePauseAndPlay(),
    play: () => {
      if (isNativePhotoModeActive()) {
        void nativePlay();
        return;
      }
      if (videoRef.current?.paused) togglePauseAndPlay();
    },
    loadSource: (src: string, seekTime: number | (() => number), sourcePath?: string, play?: boolean) => {
      const video = videoRef.current;
      if (!video) return Promise.resolve();
      // Detach any in-flight listeners from a previous clip switch so stale loadedmetadata/error
      // handlers can never race and clobber `loadPlayIntentRef` on rapid 0.5s photo cuts.
      loadCleanupRef.current?.();
      loadCleanupRef.current = null;
      const seq = ++loadSeqRef.current;
      const intendedPlay = play ?? !video.paused;
      loadPlayIntentRef.current = intendedPlay;
      let settled = false;
      let settle: () => void = () => {};
      const done = new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => settle(), 1200);
        settle = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (loadSeqRef.current === seq) {
            loadCleanupRef.current = null;
            loadPlayIntentRef.current = null;
          }
          resolve();
        };
      });
      const startAt = (url: string, onReady?: (v: HTMLVideoElement) => void) => {
        let onSeekedOrData: (() => void) | null = null;
        const cleanup = () => {
          video.removeEventListener("loadedmetadata", onLoaded);
          video.removeEventListener("error", onFailed);
          if (onSeekedOrData) {
            video.removeEventListener("seeked", onSeekedOrData);
            video.removeEventListener("loadeddata", onSeekedOrData);
            video.removeEventListener("canplay", onSeekedOrData);
            video.removeEventListener("playing", onSeekedOrData);
          }
          settle();
        };
        loadCleanupRef.current = cleanup;
        const onLoaded = () => {
          video.removeEventListener("loadedmetadata", onLoaded);
          video.removeEventListener("error", onFailed);
          if (loadSeqRef.current !== seq) return settle();
          if (onReady && video.getAttribute("src") === url && isPictureless(video)) return onReady(video);
          const rawTarget = typeof seekTime === "function" ? seekTime() : seekTime;
          const targetTime = Number.isFinite(rawTarget) ? Math.max(0, rawTarget) : 0;
          const shouldPlay = loadPlayIntentRef.current ?? intendedPlay;

          // Critical Chromium/WebView2 fix:
          // 1) Assigning `video.currentTime = 0` when a freshly loaded clip is ALREADY at 0 often
          //    never fires `seeked` — resolve via `readyState >= 2` / `loadeddata` / `canplay`.
          // 2) Calling `video.play()` AFTER `seeked`/`loadeddata` (and keeping `loadPlayIntentRef`
          //    alive until `play()` resolves) prevents WebView2 from silently dropping `play()`
          //    during a seek and leaving the player stuck paused while the Play button shows `||`!
          const alreadyAtTarget = Math.abs(video.currentTime - targetTime) <= 0.015;
          const finishAndPlay = () => {
            if (loadSeqRef.current !== seq) return settle();
            const wantPlay = loadPlayIntentRef.current ?? shouldPlay;
            if (wantPlay) {
              const p = video.play();
              if (p && typeof p.then === "function") {
                p.then(() => {
                  if (loadSeqRef.current === seq) loadPlayIntentRef.current = null;
                  settle();
                }).catch(() => {
                  // Retry shortly (instead of waiting on `canplay`, which never fires again if
                  // readyState is already >= 3) so rapid short-clip proxy swaps never stall paused.
                  const retryPlay = (attempt: number) => {
                    if (loadSeqRef.current !== seq || !playIntentRef.current) {
                      if (loadSeqRef.current === seq) loadPlayIntentRef.current = null;
                      return;
                    }
                    const rp = video.play();
                    if (rp && typeof rp.then === "function") {
                      rp.then(() => {
                        if (loadSeqRef.current === seq) loadPlayIntentRef.current = null;
                      }).catch(() => {
                        if (attempt < 2) {
                          window.setTimeout(() => retryPlay(attempt + 1), 60);
                        } else if (loadSeqRef.current === seq) {
                          loadPlayIntentRef.current = null;
                        }
                      });
                    } else if (loadSeqRef.current === seq) {
                      loadPlayIntentRef.current = null;
                    }
                  };
                  if (loadSeqRef.current === seq && (loadPlayIntentRef.current ?? false)) {
                    window.setTimeout(() => retryPlay(0), 45);
                  } else if (loadSeqRef.current === seq) {
                    loadPlayIntentRef.current = null;
                  }
                  settle();
                });
                return;
              }
            }
            if (loadSeqRef.current === seq) loadPlayIntentRef.current = null;
            settle();
          };

          onSeekedOrData = () => {
            if (onSeekedOrData) {
              video.removeEventListener("seeked", onSeekedOrData);
              video.removeEventListener("loadeddata", onSeekedOrData);
              video.removeEventListener("canplay", onSeekedOrData);
              video.removeEventListener("playing", onSeekedOrData);
            }
            finishAndPlay();
          };

          if (alreadyAtTarget) {
            if (video.readyState >= 2) {
              finishAndPlay();
              return;
            }
            video.addEventListener("loadeddata", onSeekedOrData, { once: true });
            video.addEventListener("canplay", onSeekedOrData, { once: true });
            video.addEventListener("playing", onSeekedOrData, { once: true });
          } else {
            video.addEventListener("seeked", onSeekedOrData, { once: true });
            video.addEventListener("playing", onSeekedOrData, { once: true });
            video.currentTime = targetTime;
          }
        };
        const onFailed = () => {
          video.removeEventListener("loadedmetadata", onLoaded);
          video.removeEventListener("error", onFailed);
          if (loadSeqRef.current !== seq) return settle();
          if (onReady && video.getAttribute("src") === url) onReady(video);
          else settle();
        };
        video.addEventListener("loadedmetadata", onLoaded);
        video.addEventListener("error", onFailed);
        video.src = url;
        video.load();
      };
      // Can't be shown as-is: switch to the playable copy - unless the player moved on meanwhile.
      const recover = sourcePath
        ? () => {
            setIsRecovering(true);
            setRecoveryProgress(0);
            getPlayableUrl(sourcePath)
              .then((url) => {
                if (loadSeqRef.current === seq && videoRef.current === video && video.getAttribute("src") === src) startAt(url);
              })
              .catch((err) => console.error("Couldn't make a playable copy of", sourcePath, err))
              .finally(() => setIsRecovering(false));
          }
        : undefined;
      startAt(src, recover);
      return done;
    },
    previewCropLive: (crop: ClipCrop | null) => {
      liveCropOverrideRef.current = crop;
      applyCropAndKenBurns();
    },
    setNoisePreviewBypass: (bypass: boolean) => {
      const graph = noiseGraphRef.current;
      if (!graph) return;
      const t = graph.ctx.currentTime;
      graph.originalGain.gain.setTargetAtTime(bypass ? 1 : 0, t, 0.015);
      graph.processedGain.gain.setTargetAtTime(bypass ? 0 : 1, t, 0.015);
    },
    getPlaybackState: () => {
      const video = videoRef.current;
      if (!video) return null;
      return {
        src: video.getAttribute('src'),
        time: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        hasFrame: video.readyState >= 2,
        paused: video.paused,
        ended: video.ended,
        seeking: video.seeking,
        volume: video.volume,
        muted: video.muted,
        playbackRate: video.playbackRate || 1,
        isFullscreen: remoteUiStateRef.current.isFullscreen,
        captionsOn: remoteUiStateRef.current.captionsVisible && Boolean(captionsUrlRef.current),
        hasCaptions: Boolean(captionsUrlRef.current),
        hasPrev: Boolean(onPreviousRef.current),
        hasNext: Boolean(onNextRef.current),
      };
    },
    toggleMute: () => remoteActionsRef.current.toggleMute(),
    setVolumeLevel: (level: number) => remoteActionsRef.current.setVolumeLevel(level),
    setPlaybackRate: (rate: number) => remoteActionsRef.current.setPlaybackRate(rate),
    toggleFullscreen: () => remoteActionsRef.current.toggleFullscreen(),
    toggleCaptions: () => remoteActionsRef.current.toggleCaptions(),
    playPrevious: () => onPreviousRef.current?.(),
    playNext: () => onNextRef.current?.(),
    getVideoElement: () => videoRef.current,
    openThumbnailPicker: () => openThumbnailPickerRef.current(),
  }), []);

  const videoContainerRef = useRef<HTMLDivElement>(null);
  const timelineContainerRef = useRef<HTMLDivElement>(null);
  const animationFrameRef = useRef<number | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);
  // Tracks which `src` a silent conversion fallback has already been attempted for, so a
  // decode failure on the *converted* file (rare, but possible) doesn't retry forever - and so
  // switching to a genuinely different file always gets a fresh attempt.
  const recoveryAttemptedForRef = useRef<string | null>(null);
  // True while the user is actively dragging the timeline scrub handle - suppresses the normal
  // playback-driven progress updates (see updateTimeline) so they can't fight the drag.
  const isDraggingTimelineRef = useRef<boolean>(false);
  const pendingSeekFractionRef = useRef<number | null>(null);
  const dragRafRef = useRef<number | null>(null);

  // Media type detection
  const [mediaType, setMediaType] = useState<MediaType>('video');
  // True only while re-encoding an unplayable file in the background - see handleVideoError.
  // Distinct from the browser's own native "loading metadata" moment, which needs no UI of its
  // own since it's normally near-instant for files that already play fine.
  const [isRecovering, setIsRecovering] = useState<boolean>(false);
  // 0-100, updated live from the backend's conversion-progress events while isRecovering.
  const [recoveryProgress, setRecoveryProgress] = useState<number>(0);
  // Intrinsic pixel size of the loaded video (from loadedmetadata) and the live size of its
  // container (via ResizeObserver, since window resize/theater-mode/fullscreen all change this
  // without the video itself reloading) - together these are exactly what computeLetterboxRect
  // needs to derive the visible (letterboxed) picture rect for the `overlay` render-prop.
  const [videoIntrinsicSize, setVideoIntrinsicSize] = useState<{ width: number; height: number } | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(null);
  // Core player state
  const [, setIsPaused] = useState<boolean>(true);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [, setIsMuted] = useState<boolean>(true);
  const [volume, setVolumeState] = useState<number>(1.0);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const [volumeLevel, setVolumeLevel] = useState<VolumeLevel>('high');
  const [currentPlaySpeed, setCurrentPlaySpeed] = useState<string>("1x");

  // UI state
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isTheatherMode, setIsTheatherMode] = useState<boolean>(true);
  // User-toggled loop, independent of the `loop` prop (which Dashboard only ever sets for audio's
  // own "repeat one" mode - see the native <video loop> attribute's combined value below). Local
  // rather than lifted to Dashboard: nothing outside this player needs to know a single video is
  // set to repeat, unlike autoplay-next, which Dashboard needs for its own "what plays next" logic.
  const [isLoopEnabled, setIsLoopEnabled] = useState<boolean>(false);
  // Chapter markers - loaded from/persisted to the `.chapters.json` sidecar (see the Chapter
  // interface's own comment). Empty until loaded, same "nothing yet, not an error" shape as
  // captionsUrl above.
  const [fileChapters, setChapters] = useState<Chapter[]>([]);
  // While the timeline editor drives playback, the chapters are the edit's (editTimeline).
  const chapters = editTimeline?.chapters ?? fileChapters;
  const [showChaptersMenu, setShowChaptersMenu] = useState<boolean>(false);
  const [showVideoToDocModal, setShowVideoToDocModal] = useState<boolean>(false);
  const [isDetectingChapters, setIsDetectingChapters] = useState<boolean>(false);
  // Which chapter (if any) the cursor is currently near while hovering the timeline - drives the
  // small tooltip in handleTimelineHover below. Plain state (not a ref written directly to the
  // DOM like the sprite-preview position) is fine here: this only changes when the hovered
  // chapter itself changes, not on every mousemove tick, so it doesn't re-render at anywhere near
  // that frequency.
  const [hoveredChapter, setHoveredChapter] = useState<Chapter | null>(null);
  const chaptersBtnRef = useRef<HTMLButtonElement>(null);
  const chaptersMenuRef = useRef<HTMLDivElement>(null);
  // Wraps both skip buttons and their skip-amount picker - clicks inside it don't count as
  // "outside" (the buttons' own double-click is what toggles the picker).
  const skipControlsRef = useRef<HTMLDivElement>(null);
  // "?" toggles this - see keyboardHandlers.ts's own comment on why a keyboard-only affordance
  // (no toolbar button) matches the convention this mirrors.
  const [showShortcutsOverlay, setShowShortcutsOverlay] = useState<boolean>(false);
  const [captionsVisible, setCaptionsVisible] = useState<boolean>(false);
  // Blob URL for the <track>'s src, once a real subtitle file (auto-detected sibling .vtt/.srt, or
  // manually picked via the CC button) has actually been loaded and converted - null means there's
  // genuinely nothing to show yet, distinct from captionsVisible (which only matters once this is
  // non-null). Kept in a ref too so the unmount-only cleanup effect below can revoke whatever the
  // LATEST url is without needing it in that effect's own deps.
  const [captionsUrl, setCaptionsUrl] = useState<string | null>(null);
  const captionsUrlRef = useRef<string | null>(null);
  // Where to resume, as of when this file was opened - see onLoadedMetadata.
  const initialTimeRef = useRef(initialTime);
  captionsUrlRef.current = captionsUrl;
  // Shown when the CC button is clicked with nothing loaded yet - lets the user pick between a
  // file of their own and offline generation, rather than the button jumping straight to one.
  const [showCaptionsSourceMenu, setShowCaptionsSourceMenu] = useState<boolean>(false);
  const captionsBtnRef = useRef<HTMLButtonElement>(null);
  const captionsMenuRef = useRef<HTMLDivElement>(null);
  // Set by a popover's click-outside handler (settings, captions source menu) when the dismissing
  // click landed on the <video> itself - consumed by the video's own onClick (handleVideoClick)
  // so that one click either closes a popover or toggles play/pause, never both. A ref rather than
  // state since it only needs to survive from one native event to the very next one, not trigger
  // a render.
  const suppressNextVideoClickRef = useRef<boolean>(false);
  // Whether a sibling .vtt/.srt file is picked up automatically on open (see the auto-detect
  // effect below) - a plain localStorage flag rather than a prop threaded down from Dashboard/
  // AppSettings, since this component is fully remounted per file (see autoplayNext's own doc
  // comment above for why that matters): reading it fresh from localStorage on each mount is what
  // lets the preference survive across files without needing that remount-safe plumbing for just
  // this one flag. Defaults on (matches this feature's existing behavior before this toggle
  // existed) unless the user has explicitly turned it off before.
  const [autoDetectCaptions, setAutoDetectCaptions] = useState<boolean>(() => {
    try {
      return localStorage.getItem('briefcast:captionsAutoDetect') !== 'false';
    } catch {
      return true;
    }
  });
  const toggleAutoDetectCaptions = (): void => {
    setAutoDetectCaptions((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('briefcast:captionsAutoDetect', String(next));
      } catch {
        // Private/locked-down storage - the toggle still works for this session, just won't
        // persist across a restart.
      }
      return next;
    });
  };
  // Whisper language for "Generate from audio" - "auto" lets whisper.cpp detect it from the
  // audio itself. Same localStorage persistence approach as autoDetectCaptions above, and for the
  // same reason (a stable preference across files/restarts, without needing Dashboard/AppSettings
  // plumbing just for this).
  const [captionsLanguage, setCaptionsLanguage] = useState<string>(() => {
    try {
      return localStorage.getItem('briefcast:captionsLanguage') ?? 'auto';
    } catch {
      return 'auto';
    }
  });
  // The language the captions currently on screen were generated in, or null when they came from
  // a file (or there are none). Lets a language change re-run generation for what's showing -
  // otherwise picking "English" after an auto-detect run that guessed French only changed the
  // preference for the *next* manual Generate, leaving the French captions on screen.
  const [generatedCaptionsLanguage, setGeneratedCaptionsLanguage] = useState<string | null>(null);
  const handleCaptionsLanguageChange = (lang: string): void => {
    setCaptionsLanguage(lang);
    try {
      localStorage.setItem('briefcast:captionsLanguage', lang);
    } catch {
      // Private/locked-down storage - still works for this session.
    }
    // generate_captions caches per language, so switching back to one already generated is instant.
    if (generatedCaptionsLanguage !== null && lang !== generatedCaptionsLanguage && !isGeneratingCaptions) {
      void generateCaptionsFromAudio(lang);
    }
  };
  // True only while a "Generate from audio" transcription is actually running - real model
  // inference (see generate_captions, conversion.rs), so unlike everything else captions-related
  // in this component, this can take anywhere from a few seconds to a minute or more.
  const [isGeneratingCaptions, setIsGeneratingCaptions] = useState<boolean>(false);
  // 0-100, from the backend's "captions-progress" event (see generateCaptionsFromAudio) - real
  // transcription progress, not a guess, so the button can show something more honest than an
  // indefinite spinner for what can be a multi-minute wait on a long recording.
  const [captionsGenerationProgress, setCaptionsGenerationProgress] = useState<number | null>(null);
  // True while the first-ever run is still fetching the speech model (whisper_model.rs) - the
  // progress above then tracks that download instead of transcription.
  const [isDownloadingSpeechModel, setIsDownloadingSpeechModel] = useState<boolean>(false);
  const [captionsGenerationError, setCaptionsGenerationError] = useState<string | null>(null);
  const [thumbnailStatus, setThumbnailStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  // The thumbnail picker (ThumbnailPicker.tsx) - pick any frame or a picture from disk, always
  // previewing the exact pixels about to be used rather than silently taking whatever frame
  // happened to be on screen when the button was clicked.
  const [thumbnailPickerOpen, setThumbnailPickerOpen] = useState(false);
  // The URL last loaded for THIS file (src, or its converted stand-in) - see openThumbnailPicker.
  const primarySrcRef = useRef<string | null>(null);
  const openThumbnailPickerRef = useRef<() => void>(() => {});
  const [thumbnailError, setThumbnailError] = useState<string | null>(null);
  // What a save did (into the file, or Briefcast only) and the share-ready copy's progress, shown
  // over the player until closed with its X - never timed out, since it can carry a next step.
  const [thumbnailNotice, setThumbnailNotice] = useState<{ text: string; progress?: number; action?: { label: string; run: () => void } } | null>(null);
  const showThumbnailNotice = (notice: { text: string; progress?: number; action?: { label: string; run: () => void } }) => setThumbnailNotice(notice);
  // "Also make a share-ready copy" in the picker - remembered, since it's a per-person habit.
  const [shareCopyOnSave, setShareCopyOnSave] = useState<boolean>(() => {
    try {
      return localStorage.getItem('briefcast.thumbnail.shareCopy') === '1';
    } catch {
      return false;
    }
  });
  const updateShareCopyOnSave = (on: boolean) => {
    setShareCopyOnSave(on);
    try {
      localStorage.setItem('briefcast.thumbnail.shareCopy', on ? '1' : '0');
    } catch {
      // per-viewer convenience only
    }
  };
  const shareCopyBusyRef = useRef(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showSkipTime, setShowSkipTime] = useState<boolean>(false);


  // Time and skip state
  const [currentTimeElement, setCurrentTimeElementState] = useState<string>("0:00");
  const [totalTimeElement, setTotalTimeElementState] = useState<string | null>(null);
  const lastCurrentTimeTextRef = useRef<string>("0:00");
  const lastTotalTimeTextRef = useRef<string | null>(null);
  const setCurrentTimeElement = (next: string) => {
    if (lastCurrentTimeTextRef.current === next) return;
    lastCurrentTimeTextRef.current = next;
    setCurrentTimeElementState(next);
  };
  const setTotalTimeElement = (next: string | null) => {
    if (lastTotalTimeTextRef.current === next) return;
    lastTotalTimeTextRef.current = next;
    setTotalTimeElementState(next);
  };
  const [currentSkipTime, setCurrentSkipTime] = useState<number>(30);

  // Scrub-bar hover-preview sprite (see handleTimelineHover) - null until the backend finishes
  // generating it, or permanently for a file it can't be built for (audio/image, or ffmpeg
  // failure), in which case hovering the timeline just shows no preview.
  const [scrubSprite, setScrubSprite] = useState<ScrubSpriteMeta | null>(null);
  const scrubSpriteRequestedForRef = useRef<string | null>(null);
  const previewWrapRef = useRef<HTMLDivElement>(null);
  // Audio's own equivalent of the video scrub-sprite above - a real decoded waveform (see
  // utils/audioWaveform.ts) drawn onto the timeline itself, since there's no video frame to show a
  // thumbnail of. null until decoded, or permanently for a file with no audio track/a failed decode
  // (that util already logs its own failures - this just stays empty rather than erroring).
  const [audioWaveformPeaks, setAudioWaveformPeaks] = useState<Float32Array | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement>(null);
  // Audio's own equivalent of the chapter-hover tooltip / video thumbnail: since there's nothing
  // visual to preview, hovering the timeline just shows the timestamp under the cursor instead of
  // the "(nothing)" a bare, permanently-empty .preview-img-wrap used to render for audio files.
  const [audioHoverTimeLabel, setAudioHoverTimeLabel] = useState<string | null>(null);

  // Settings and preferences
  // Falls back to local state when the caller doesn't pass autoplayNext/onAutoplayNextChange
  // (e.g. used standalone outside Dashboard) - see the effective isAutoPlay/handleAutoplay below.
  const [localAutoPlay, setLocalAutoPlay] = useState<boolean>(true);
  const isAutoPlay = onAutoplayNextChange ? !!autoplayNext : localAutoPlay;
  const [videoOpacity, setVideoOpacity] = useState<number>(1.0);

  // Alert state
  const [showAlert, setShowAlert] = useState<boolean>(false);
  const [alertTitle] = useState<string>("Alert");
  const [alertMessage] = useState<string>("This is an alert message");

  const { visible, show, hide } = useAutoHideControls();

    // Helper function to detect media type
  const detectMediaType = (fileSrc: string): MediaType => {
    const imageExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.tiff', '.webp', '.svg'];
    const audioExtensions = ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'];

    // Query strings/fragments (e.g. Tauri asset URLs) can trail the real extension.
    const lowerSrc = fileSrc.toLowerCase().split(/[?#]/)[0];

    if (imageExtensions.some(ext => lowerSrc.endsWith(ext))) {
      return 'image';
    } else if (audioExtensions.some(ext => lowerSrc.endsWith(ext))) {
      return 'audio';
    }
    return 'video';
  };

  // Detect the media type and reset playback state whenever a new file is selected.
  useEffect(() => {
    if (!src) return;

    setMediaType(detectMediaType(src));
  }, [src]);

  // Tracks autoplay intent independently from src loading so deferring autoPlay until the
  // Video Editor workspace finishes loading never reloads video.src or overrides a manual pause.
  const autoPlayRef = useRef<boolean>(autoPlay);
  autoPlayRef.current = autoPlay;
  const autoPlayedSrcRef = useRef<string | null>(null);
  const userTouchedPlaybackRef = useRef<boolean>(false);

  // Load the file once the <video> element for it is actually mounted.
  // (It only mounts for the 'video'/'audio' types, so this can't run in the same
  // effect as media-type detection above without racing the render that swaps
  // the element in.)
  useEffect(() => {
    if ((mediaType === 'video' || mediaType === 'audio') && src && videoRef.current) {
      videoRef.current.src = src;
      primarySrcRef.current = src;
      autoPlayedSrcRef.current = null;
      userTouchedPlaybackRef.current = false;
    }
  }, [mediaType, src]);

  // Start playback only once BOTH `autoPlay` is enabled (workspace fully loaded in editor mode)
  // AND the media's first frame (or native Rust playback plan) is actually loaded and ready.
  useEffect(() => {
    if (!autoPlay || (mediaType !== 'video' && mediaType !== 'audio') || !src) return;
    if (autoPlayedSrcRef.current === src || userTouchedPlaybackRef.current) return;
    const isEmptyTimeline = editTimelineRef.current != null && editTimelineRef.current.duration <= 0;
    if (isEmptyTimeline) return;

    let cancelled = false;
    let unsubNative: (() => void) | null = null;
    const video = videoRef.current;

    const triggerOnce = () => {
      if (cancelled || autoPlayedSrcRef.current === src || userTouchedPlaybackRef.current) return;
      const emptyNow = editTimelineRef.current != null && editTimelineRef.current.duration <= 0;
      if (emptyNow) return;
      autoPlayedSrcRef.current = src;
      if (isNativePhotoModeActive()) {
        const snap = getNativePlaybackSnapshot();
        if (!snap.playing) void nativePlay();
        return;
      }
      if (video && video.paused) {
        playIntentRef.current = true;
        video.play().catch(() => {
          playIntentRef.current = false;
        });
      }
    };

    const isNativeReady = () => {
      const snap = getNativePlaybackSnapshot();
      return snap.active && snap.surfaceAttached && snap.totalDuration > 0;
    };

    if (isNativePhotoModeActive()) {
      if (isNativeReady()) {
        triggerOnce();
      } else {
        unsubNative = subscribeNativePlayback(() => {
          if (isNativeReady()) {
            unsubNative?.();
            unsubNative = null;
            triggerOnce();
          }
        });
      }
    } else if (video) {
      if (video.readyState >= 2) {
        triggerOnce();
      } else {
        video.addEventListener('loadeddata', triggerOnce, { once: true });
      }
    }

    return () => {
      cancelled = true;
      unsubNative?.();
      video?.removeEventListener('loadeddata', triggerOnce);
    };
  }, [autoPlay, mediaType, src]);

  // Kick off (or reuse the cache for) the scrub-bar hover-preview sprite as soon as a real video
  // file is open - fired well ahead of the user ever hovering the timeline, since generating it
  // takes a real ffmpeg pass. filePath (not `src`, which is an already-loadable asset:// URL) is
  // what the backend needs to actually read the file. Silently gives up on failure (missing
  // ffmpeg, unreadable file, etc) - a hover hint is a nice-to-have, never worth surfacing as an
  // error to the user.
  useEffect(() => {
    setScrubSprite(null); // clear the previous file's sprite immediately, don't show a stale one
    scrubSpriteRequestedForRef.current = null;
  }, [mediaType, filePath]);

  const ensureScrubSprite = (): void => {
    if (mediaType !== 'video' || !filePath || editTimelineRef.current) return;
    if (scrubSpriteRequestedForRef.current === filePath) return;
    const requestedPath = filePath;
    scrubSpriteRequestedForRef.current = requestedPath;
    invoke<{
      spritePath: string;
      columns: number;
      rows: number;
      tileWidth: number;
      tileHeight: number;
      count: number;
      interval: number;
    }>('get_video_scrub_sprite', { inputPath: requestedPath })
      .then((sprite) => {
        if (scrubSpriteRequestedForRef.current !== requestedPath) return;
        setScrubSprite({
          url: convertFileSrc(sprite.spritePath),
          columns: sprite.columns,
          rows: sprite.rows,
          tileWidth: sprite.tileWidth,
          tileHeight: sprite.tileHeight,
          count: sprite.count,
          interval: sprite.interval,
        });
      })
      .catch((err) => {
        console.warn('Scrub-bar preview unavailable for this file:', err);
      });
  };

  // Audio's counterpart to the effect above - decodes the whole file's peak amplitudes (see
  // utils/audioWaveform.ts) as soon as an audio file opens, drawn onto the timeline once ready by
  // the effect further below. filePath, not `src`, for the same reason as the sprite fetch (the
  // waveform decoder fetches the real file itself, not the already-loadable asset:// URL).
  useEffect(() => {
    setAudioWaveformPeaks(null);
    if (mediaType !== 'audio' || !filePath) return;

    let cancelled = false;
    getWaveformPeaks(filePath)
      .then((peaks) => {
        if (!cancelled) setAudioWaveformPeaks(peaks);
      })
      .catch(() => {
        // Already logged by getWaveformPeaks itself - a file with no audio track (or a failed
        // decode) just leaves the timeline waveform-less, same degradation the editor's own
        // ClipWaveform/AudioChipWaveform accept.
      });
    return () => {
      cancelled = true;
    };
  }, [mediaType, filePath]);

  // Sets up the real-time audio-reactive visualizer the first time this element is actually playing
  // audio (mediaType 'audio') - an analyser tapping the shared output bus (see mediaSourceRef), so
  // it draws what's actually heard, cleaned or not. createMediaElementSource detaches the element's
  // native audio output the instant it's called, so attachMediaSource reconnects it to the speakers
  // in the same synchronous block, and the (possibly suspended, per browser autoplay policy) context
  // is resumed right after - otherwise there'd be an audible gap where the file kept "playing" but
  // produced no sound at all until some later resume.
  useEffect(() => {
    if (mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;
    const ctx = noiseCtxRef.current ?? (noiseCtxRef.current = mixerContext());

    let bus: GainNode;
    try {
      bus = attachMediaSource(ctx, video).bus;
    } catch (err) {
      console.error("Failed to set up audio visualizer:", err);
      return;
    }
    // Left unconnected downstream - an analyser is pulled on its own, and the bus already feeds
    // the speakers.
    const analyser = new AnalyserNode(ctx, { fftSize: 1024, smoothingTimeConstant: 0.8 });
    bus.connect(analyser);
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    audioAnalyserRef.current = analyser;

    return () => {
      audioAnalyserRef.current = null;
      try {
        bus.disconnect(analyser);
      } catch {
        // Context already closed on unmount.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType]);

  // Draws the live waveform while playing; shows a flat idle line otherwise. Measures the canvas
  // once per play/pause transition rather than every frame (unlike a naive per-frame resize) - a
  // container resize mid-playback won't be picked up until the next play/pause, an accepted
  // tradeoff for how rarely this container's size actually changes while listening.
  useEffect(() => {
    const canvas = visualizerCanvasRef.current;
    if (mediaType !== 'audio' || !canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);

    const analyser = audioAnalyserRef.current;
    if (!isPlaying || !analyser) {
      ctx2d.clearRect(0, 0, width, height);
      ctx2d.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      ctx2d.lineWidth = 2;
      ctx2d.beginPath();
      ctx2d.moveTo(0, height / 2);
      ctx2d.lineTo(width, height / 2);
      ctx2d.stroke();
      return;
    }

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    let rafId: number;
    const draw = () => {
      analyser.getByteTimeDomainData(dataArray);
      ctx2d.clearRect(0, 0, width, height);
      ctx2d.lineWidth = 2;
      ctx2d.strokeStyle = 'rgba(239, 68, 68, 0.9)';
      ctx2d.beginPath();
      const sliceWidth = width / bufferLength;
      let x = 0;
      for (let i = 0; i < bufferLength; i++) {
        const v = dataArray[i] / 128.0;
        const y = (v * height) / 2;
        if (i === 0) ctx2d.moveTo(x, y);
        else ctx2d.lineTo(x, y);
        x += sliceWidth;
      }
      ctx2d.stroke();
      rafId = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(rafId);
  }, [mediaType, isPlaying]);

  // Sets the hover-preview wrapper's background image + tile-grid sizing once per sprite (not per
  // hover - handleTimelineHover only ever touches backgroundPosition after this). background-size
  // at columns*100%/rows*100% makes one tile exactly fill this element's own box regardless of its
  // actual rendered pixel size - the standard CSS sprite-sheet technique, chosen specifically
  // because it needs no clientHeight/scale math of its own (an earlier transform-based version of
  // this did, and got thrown off by the wrapper's border under box-sizing:border-box, showing
  // several tiles at once instead of one).
  useEffect(() => {
    const wrap = previewWrapRef.current;
    if (!wrap) return;
    if (!scrubSprite) {
      wrap.style.backgroundImage = '';
      return;
    }
    wrap.style.backgroundImage = `url("${scrubSprite.url}")`;
    wrap.style.backgroundSize = `${scrubSprite.columns * 100}% ${scrubSprite.rows * 100}%`;
  }, [scrubSprite, !!editTimeline]);

  // Draws the decoded peaks onto the timeline's own waveform canvas - same devicePixelRatio-aware
  // canvas technique as VideoTimelineDocker's ClipWaveform/AudioChipWaveform (bars centered
  // vertically, like the latter, since this sits within the thin timeline rather than anchored to
  // a tall clip block's own bottom edge). Re-runs on `containerSize` (already tracked elsewhere for
  // the overlay letterbox math) as a proxy for "the timeline's own width may have changed" -
  // window resize/theater mode/fullscreen all change that without peaks themselves changing.
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    const timeline = timelineContainerRef.current;
    if (!canvas || !timeline || !audioWaveformPeaks) return;
    const widthPx = timeline.getBoundingClientRect().width;
    const heightPx = canvas.clientHeight;
    if (widthPx <= 0 || heightPx <= 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(widthPx * dpr));
    canvas.height = Math.max(1, Math.round(heightPx * dpr));
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, widthPx, heightPx);

    const buckets = Math.max(8, Math.floor(widthPx / 2));
    const barWidth = widthPx / buckets;
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    const bars = downsamplePeaks(audioWaveformPeaks, buckets);
    for (let i = 0; i < buckets; i++) {
      const amp = bars[i];
      const barHeight = Math.max(1, amp * heightPx);
      ctx.fillRect(i * barWidth, (heightPx - barHeight) / 2, Math.max(1, barWidth - 1), barHeight);
    }
  }, [audioWaveformPeaks, containerSize]);

  // Loads this video's chapter markers (if any) from its `.chapters.json` sidecar as soon as it
  // opens - unlike captions, there's no "auto-detect from a differently-named file" case here
  // (chapters aren't a format anything outside this app produces), so this either finds this
  // exact video's own sidecar or comes back empty.
  useEffect(() => {
    setChapters([]);
    if (mediaType !== 'video' || !filePath) return;
    let cancelled = false;
    invoke<string | null>('load_video_chapters', { videoPath: filePath })
      .then((json) => {
        if (cancelled || !json) return;
        const parsed = JSON.parse(json);
        if (Array.isArray(parsed)) setChapters(parsed);
      })
      .catch((err) => console.warn('Failed to load chapters:', err));
    return () => {
      cancelled = true;
    };
  }, [mediaType, filePath]);

  // Opportunistically picks up a same-named subtitle file sitting next to the video (e.g.
  // "clip.mp4" -> "clip.vtt" or "clip.srt") as soon as it opens - the common case for anyone who
  // already has captions from another tool. Tries .vtt before .srt so a hand-authored WebVTT file
  // wins over a stray .srt of the same name rather than being silently shadowed by it. Entirely
  // silent either way: read_file_bytes rejecting (file doesn't exist) just means there's nothing to
  // auto-load, not an error - the CC button's own file picker (toggleCaptions) is still there for
  // a subtitle file that doesn't happen to live right next to the video. Gated on
  // autoDetectCaptions (Settings > Captions) - off skips the scan entirely, not just the result.
  useEffect(() => {
    if (captionsUrlRef.current) URL.revokeObjectURL(captionsUrlRef.current);
    setCaptionsUrl(null);
    setCaptionsVisible(false);
    setGeneratedCaptionsLanguage(null);
    setCaptionsGenerationError(null);
    if (mediaType !== 'video' || !filePath || !autoDetectCaptions) return;

    let cancelled = false;
    const basePath = filePath.replace(/\.[^./\\]+$/, '');

    (async () => {
      for (const ext of ['.vtt', '.srt']) {
        try {
          const url = await loadCaptionsSrc(basePath + ext);
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          setCaptionsUrl(url);
          return; // found one - .vtt took priority, or .srt is all there was
        } catch {
          // no sibling file at this extension (read_file_bytes rejected) - try the next one, or
          // give up quietly once both are exhausted
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // autoDetectCaptions is deliberately not a dependency - it's read fresh whenever this effect
    // re-runs for mediaType/filePath anyway (closures always see the latest render's value), which
    // is exactly "apply the current setting to newly-opened files". Adding it as a dependency
    // would instead make toggling it live wipe out whatever's showing for the CURRENT file,
    // including a caption the user loaded manually via the CC button - which the auto-detect
    // setting has no business touching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType, filePath]);

  // The <track> element has no reactive "visible" prop - its `default` attribute only picks the
  // INITIAL mode when the track is first added to the text track list, and never again after that.
  // Actually showing/hiding cues once a track exists requires setting textTracks[0].mode directly.
  // The track is never put in 'showing' mode: the browser's native cue rendering pins captions to
  // the very bottom of the <video> box, which is exactly where BottomDocker's fixed overlay (and the
  // control bar) sit, so they ended up hidden underneath. 'hidden' still loads cues and fires
  // cuechange, so the active cue text is mirrored into state and drawn by our own overlay instead,
  // positioned to clear both (see .caption-overlay in player.css).
  const [activeCaptionText, setActiveCaptionText] = useState<string>('');
  useEffect(() => {
    const video = videoRef.current;
    const track = video?.textTracks[0];
    if (!track || !captionsUrl) {
      setActiveCaptionText('');
      return;
    }
    track.mode = 'hidden';
    const syncCue = () => {
      const cues = track.activeCues;
      const text = cues
        ? Array.from(cues)
            .map((cue) => ((cue as VTTCue).text ?? '').replace(/<[^>]+>/g, '').trim())
            .filter(Boolean)
            .join('\n')
        : '';
      setActiveCaptionText(text);
    };
    syncCue();
    track.addEventListener('cuechange', syncCue);
    return () => track.removeEventListener('cuechange', syncCue);
  }, [captionsUrl]);

  // Viewing captions drawn with the caption presets (CaptionOverlayLayer, the same renderer as the
  // editor's burned-in captions) instead of the plain cue box: the whole cue list is read from the
  // caption Blob once, and lines/words are timed off it (word timing estimated within each cue,
  // since a subtitle file only times whole cues). Style is a viewer preference, never saved into a
  // file - see playerCaptionSettings.ts. The plain cue box below remains the fallback.
  const [playerCaptionSettings, setPlayerCaptionSettings] = useState<CaptionSettings>(loadPlayerCaptionSettings);
  const updatePlayerCaptionSettings = (patch: Partial<CaptionSettings>): void => {
    setPlayerCaptionSettings((prev) => {
      const next = { ...prev, ...patch };
      savePlayerCaptionSettings(next);
      return next;
    });
  };
  const [playerCues, setPlayerCues] = useState<SubtitleCue[]>([]);
  useEffect(() => {
    if (!captionsUrl) {
      setPlayerCues([]);
      return;
    }
    let cancelled = false;
    fetch(captionsUrl)
      .then((r) => r.text())
      .then((text) => !cancelled && setPlayerCues(parseSubtitleFile(text)))
      .catch(() => !cancelled && setPlayerCues([]));
    return () => {
      cancelled = true;
    };
  }, [captionsUrl]);
  const playerCaptionLines = useMemo(
    () =>
      playerCues.length === 0
        ? []
        : buildCaptionLines([{ id: 'player', sourcePath: 'player', start: 0, end: Number.MAX_SAFE_INTEGER }], {
            language: '',
            transcripts: { player: cuesToCaptionWords(playerCues) },
            settings: playerCaptionSettings,
          }),
    [playerCues, playerCaptionSettings]
  );

  // Caption generation is resumable (generate_captions works in saved pieces, conversion.rs) - if a
  // job for this file was interrupted (app closed, file switched), pick it up again on open rather
  // than making the user start it over. Waits a moment first so an auto-detected sibling caption
  // file, if there is one, wins instead.
  useEffect(() => {
    if (!filePath || mediaType !== 'video') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      invoke<{ done: number; total: number } | null>('caption_job_progress', { inputPath: filePath, language: captionsLanguage, words: false })
        .then((job) => {
          if (cancelled || !job || captionsUrlRef.current) return;
          void generateCaptionsFromAudio(captionsLanguage);
        })
        .catch(() => {});
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, mediaType]);

  // The player's sidebar panels (PlayerSidePanels.tsx & PlayerStudyPanel.tsx), portaled into the parent's Tools tab.
  const toolPanelHost = useToolPanelHost();
  const [sidebarPanel, setSidebarPanel] = useState<null | 'captions' | 'chapters' | 'study'>(null);
  const onSidebarPanelChangeRef = useRef(onSidebarPanelChange);
  onSidebarPanelChangeRef.current = onSidebarPanelChange;
  useEffect(() => {
    onSidebarPanelChangeRef.current?.(sidebarPanel !== null);
  }, [sidebarPanel]);
  useEffect(() => () => onSidebarPanelChangeRef.current?.(false), []);

  // ---- Study Mode notes, A–B study loop, and on-screen feedback pill ----------------------------
  const [studyNotes, setStudyNotes] = useState<StudyNote[]>([]);
  const [studyAutoPause, setStudyAutoPause] = useState<boolean>(true);
  const [studyFocusSignal, setStudyFocusSignal] = useState<number>(0);
  const [hoveredNote, setHoveredNote] = useState<StudyNote | null>(null);
  const [abLoop, setAbLoop] = useState<AbLoopState>({ start: null, end: null });
  const [osdMessage, setOsdMessage] = useState<string | null>(null);
  const osdTimerRef = useRef<number | null>(null);

  const showOsd = (message: string) => {
    setOsdMessage(message);
    if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setOsdMessage(null);
      osdTimerRef.current = null;
    }, 1400);
  };
  useEffect(() => () => {
    if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
  }, []);

  // Load persisted Study Mode notes (`.notes.json`) whenever the file switches, and clear A–B loop.
  useEffect(() => {
    setAbLoop({ start: null, end: null });
    setHoveredNote(null);
    if (!filePath || mediaType !== 'video') {
      setStudyNotes([]);
      return;
    }
    let cancelled = false;
    void loadStudyNotes(filePath).then((sidecar) => {
      if (cancelled) return;
      setStudyNotes(sidecar.notes);
      setStudyAutoPause(sidecar.autoPauseOnType);
    });
    return () => {
      cancelled = true;
    };
  }, [filePath, mediaType]);

  const persistStudyNotes = (nextNotes: StudyNote[], nextAutoPause: boolean) => {
    if (!filePath) return;
    void saveStudyNotes(filePath, { version: 1, autoPauseOnType: nextAutoPause, notes: nextNotes }).catch((err) =>
      console.error('Failed to save study notes:', err)
    );
  };

  const addStudyNote = (draft: { time: number; text: string; tag: StudyNoteTag; quote?: string; snapshotDataUrl?: string }) => {
    const now = Date.now();
    const entry: StudyNote = {
      id: crypto.randomUUID(),
      time: Math.max(0, draft.time),
      text: draft.text,
      tag: draft.tag,
      quote: draft.quote,
      snapshotDataUrl: draft.snapshotDataUrl,
      createdAt: now,
      updatedAt: now,
    };
    setStudyNotes((prev) => {
      const next = sortStudyNotes([...prev, entry]);
      persistStudyNotes(next, studyAutoPause);
      return next;
    });
  };

  const updateStudyNote = (id: string, patch: Partial<Pick<StudyNote, 'text' | 'tag' | 'snapshotDataUrl'>>) => {
    setStudyNotes((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n));
      persistStudyNotes(next, studyAutoPause);
      return next;
    });
  };

  const deleteStudyNote = (id: string) => {
    setStudyNotes((prev) => {
      const next = prev.filter((n) => n.id !== id);
      persistStudyNotes(next, studyAutoPause);
      return next;
    });
  };

  const clearAllStudyNotes = () => {
    setStudyNotes([]);
    persistStudyNotes([], studyAutoPause);
  };

  const handleStudyAutoPauseChange = (enabled: boolean) => {
    setStudyAutoPause(enabled);
    persistStudyNotes(studyNotes, enabled);
  };

  const captureCurrentSlide = (): string | null => {
    const video = videoRef.current;
    if (!video) return null;
    return captureVideoFrameDataUrl(video);
  };

  const captureCurrentQuote = (): string => {
    const t = videoRef.current?.currentTime ?? playbackClock;
    const flatLines = playerCaptionLines.map((l) => ({
      start: l.start,
      end: l.end,
      text: l.words.map((w) => w.text).join(' '),
    }));
    return extractCaptionQuoteAt(flatLines, t);
  };

  const setLoopA = () => {
    const t = editTimelineRef.current?.getTime() ?? videoRef.current?.currentTime ?? 0;
    setAbLoop((prev) => {
      const end = prev.end !== null && prev.end > t + 0.5 ? prev.end : null;
      showOsd(end !== null ? `A–B Loop ${formatChapterTime(t)} → ${formatChapterTime(end)}` : `Loop start A set at ${formatChapterTime(t)}`);
      return { start: t, end };
    });
  };

  const setLoopB = () => {
    const t = editTimelineRef.current?.getTime() ?? videoRef.current?.currentTime ?? 0;
    setAbLoop((prev) => {
      const start = prev.start !== null && prev.start < t - 0.5 ? prev.start : Math.max(0, t - 10);
      showOsd(`A–B Loop ${formatChapterTime(start)} → ${formatChapterTime(t)}`);
      return { start, end: t };
    });
  };

  const clearAbLoop = () => {
    setAbLoop({ start: null, end: null });
    showOsd('A–B Loop cleared');
  };

  // Enforce A–B study loop smoothly while active.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || abLoop.start === null || abLoop.end === null || abLoop.end <= abLoop.start) return;
    const loopStart = abLoop.start;
    const loopEnd = abLoop.end;
    const enforce = () => {
      if (video.currentTime >= loopEnd) {
        video.currentTime = loopStart;
        if (video.paused && !isDraggingTimelineRef.current) {
          void video.play().catch(() => {});
        }
      }
    };
    video.addEventListener('timeupdate', enforce);
    return () => video.removeEventListener('timeupdate', enforce);
  }, [abLoop.start, abLoop.end]);

  // Ref-backed smart keyboard actions so createKeyboardHandler always sees fresh state.
  const smartActionsRef = useRef({
    quickStudyNote: () => {},
    quickSnapSlide: () => {},
    quickAddChapter: () => {},
    setLoopA: () => {},
    setLoopB: () => {},
    clearLoop: () => {},
    seekPercent: (_fraction: number) => {},
  });
  smartActionsRef.current = {
    quickStudyNote: () => {
      if (mediaType !== 'video' || !filePath || !onSidebarPanelChangeRef.current) return;
      setSidebarPanel('study');
      setStudyFocusSignal((n) => n + 1);
    },
    quickSnapSlide: () => {
      if (mediaType !== 'video' || !filePath) return;
      const snap = captureCurrentSlide();
      const t = videoRef.current?.currentTime ?? 0;
      if (!snap) return;
      addStudyNote({ time: t, text: '', tag: 'key', snapshotDataUrl: snap });
      showOsd(`Slide captured at ${formatChapterTime(t)}`);
    },
    quickAddChapter: () => {
      if (mediaType !== 'video' || !filePath) return;
      addChapterAtCurrentTime();
      const t = editTimelineRef.current?.getTime() ?? videoRef.current?.currentTime ?? 0;
      showOsd(`Chapter added at ${formatChapterTime(t)}`);
    },
    setLoopA,
    setLoopB,
    clearLoop: clearAbLoop,
    seekPercent: (fraction: number) => {
      const edit = editTimelineRef.current;
      if (edit && edit.duration > 0) {
        const target = fraction * edit.duration;
        edit.seek(target);
        showOsd(`${Math.round(fraction * 100)}% (${formatChapterTime(target)})`);
        return;
      }
      const video = videoRef.current;
      if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
      const target = fraction * video.duration;
      video.currentTime = target;
      showOsd(`${Math.round(fraction * 100)}% (${formatChapterTime(target)})`);
    },
  };

  // Numeric playback time for the caption renderer and the panels (timeupdate, ~4Hz - the caption
  // layer interpolates between ticks itself). Only listened to while something needs it.
  const [playbackClock, setPlaybackClock] = useState(0);
  const needsPlaybackClock = (captionsVisible && playerCaptionLines.length > 0) || sidebarPanel !== null;
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !needsPlaybackClock) return;
    const tick = () => setPlaybackClock(video.currentTime);
    tick();
    video.addEventListener('timeupdate', tick);
    video.addEventListener('seeked', tick);
    return () => {
      video.removeEventListener('timeupdate', tick);
      video.removeEventListener('seeked', tick);
    };
  }, [needsPlaybackClock]);

  // Revokes whatever caption Blob URL is current when this player unmounts entirely (a file
  // switch already revokes the previous one itself, in the effect above) - reads captionsUrlRef
  // rather than closing over captionsUrl so this always sees the latest value regardless of which
  // render's effect instance actually runs on unmount.
  useEffect(() => {
    return () => {
      if (captionsUrlRef.current) URL.revokeObjectURL(captionsUrlRef.current);
    };
  }, []);

  // Tracks the container's live box size for the `overlay` render-prop's letterbox math - window
  // resize, theater mode, and fullscreen all change this without the <video> itself reloading (so
  // this can't just be read once off loadedmetadata the way videoIntrinsicSize below is).
  useEffect(() => {
    const el = videoContainerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setContainerSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // While editing, the picture sits above the control bar rather than under it (player.css
  // .editing): the container is padded by the bar's live height, and since the ResizeObserver
  // above reports the content box, the letterbox math and every overlay fit the space left.
  const controlsBarRef = useRef<HTMLDivElement>(null);
  const [controlsBarHeight, setControlsBarHeight] = useState(0);
  useEffect(() => {
    const el = controlsBarRef.current;
    if (!el || !isEditingVideo) return;
    const observer = new ResizeObserver(() => setControlsBarHeight(Math.round(el.offsetHeight)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [isEditingVideo, mediaType]);
  const reserveControls = !!isEditingVideo && mediaType === 'video' && !isFullscreen;

  // The project frame when editing (every clip is fitted into it, as export does), else the file's.
  const frameSize = activeClipEffects?.frame ?? videoIntrinsicSize;
  const frameRect = useMemo(
    () =>
      containerSize && frameSize
        ? computeLetterboxRect(containerSize.width, containerSize.height, frameSize.width, frameSize.height)
        : null,
    [containerSize, frameSize?.width, frameSize?.height]
  );

  // Some containers/codecs this app can record (most notably .avi - WebView2's <video> element
  // has no container support for it at all, regardless of what's encoded inside) can never play
  // natively no matter what settings produced them. get_playable_preview re-encodes it to a
  // normal, complete, full-quality mp4 (same codec/crf this app already uses elsewhere, no
  // resolution or quality shortcuts) and this waits for that to fully finish before loading it -
  // guaranteed-correct output at the cost of a real wait (roughly 1/3-1/4 of the video's own
  // length on typical hardware, per ultrafast-preset timing measured elsewhere in this codebase).
  //
  // A prior attempt tried to avoid that wait entirely by decoding frame-by-frame into a <canvas>
  // (ffmpeg's own pipeline, bypassing WebView2's <video> stack) - working and glitch-free, but
  // capped in quality by two things no amount of tuning fixes: per-frame JPEG re-compression has
  // no inter-frame compression the way real video codecs do, and every frame has to survive a
  // round-trip through Tauri's JSON/base64 IPC. For this app's actual content (screen recordings
  // full of small UI text), that produced clearly unacceptable blur - so this fallback goes back
  // to the simple, quality-guaranteed path and makes the wait itself transparent instead, via the
  // conversion-progress event run_conversion already emits (shared with the manual "Convert"
  // dialog) rather than an opaque spinner.
  //
  // Only for actual video (not audio - get_playable_preview always outputs h264 video + aac,
  // which isn't the right fix for an audio-only source that fails for a different reason).
  const handleVideoError = async (): Promise<void> => {
    if (mediaType !== 'video' || !filePath || !src || isNonVideoConformSource(filePath)) return;
    // A clip switched in by loadSource recovers itself there - this is for THIS file only.
    const showing = videoRef.current?.getAttribute('src');
    if (showing && showing !== src) return;
    if (recoveryAttemptedForRef.current === src) return; // already tried once for this file

    recoveryAttemptedForRef.current = src;
    setIsRecovering(true);
    setRecoveryProgress(0);

    // Scoped to this file's own input_path so a concurrent, unrelated conversion (e.g. the user
    // manually converting a different file via the "Convert" dialog at the same time) can't
    // make this progress bar jump around with someone else's numbers.
    const unlisten = await listen<ConversionProgress>('conversion-progress', (event) => {
      if (event.payload.input_path !== filePath) return;
      setRecoveryProgress(Math.round(event.payload.progress));
    });

    try {
      const playableUrl = await getPlayableUrl(filePath);
      const video = videoRef.current;
      if (video && video.getAttribute('src') === src) {
        // Pick up where it was - an HEVC file has been playing its sound all along.
        const resumeAt = video.currentTime;
        const wasPlaying = !video.paused || autoPlay;
        video.addEventListener('loadedmetadata', () => {
          if (resumeAt > 0 && resumeAt < video.duration) video.currentTime = resumeAt;
        }, { once: true });
        video.src = playableUrl;
        primarySrcRef.current = playableUrl;
        if (wasPlaying) await video.play().catch(() => {});
      }
    } catch (err) {
      console.error('Playback recovery failed:', err);
    } finally {
      unlisten();
      setIsRecovering(false);
    }
  };

  // Stage 5A: Keep VideoPlayer's play/pause icon, red progress bar, and time readout in lockstep
  // with Rust's 60 fps Master Clock when the native wgpu::Surface photo engine is active.
  useEffect(() => {
    let lastNativePlaying: boolean | null = null;
    let smoothRafId: number | null = null;

    const paintNativeProgress = (t: number, dur: number) => {
      if (isDraggingTimelineRef.current) return;
      const fraction = dur > 0 ? Math.max(0, Math.min(1, t / dur)) : 0;
      timelineContainerRef.current?.style.setProperty('--progress-position', fraction.toString());
      setCurrentTimeElement(formatDuration(t));
      setTotalTimeElement(formatDuration(dur));
    };

    const runSmoothLoop = () => {
      smoothRafId = null;
      if (!isNativePhotoModeActive()) return;
      const snap = getNativePlaybackSnapshot();
      if (!snap.playing) return;
      const dur = editTimelineRef.current?.duration || snap.totalDuration;
      paintNativeProgress(getSmoothNativeOutputTime(), dur);
      smoothRafId = requestAnimationFrame(runSmoothLoop);
    };

    const syncNative = () => {
      if (!isNativePhotoModeActive()) {
        lastNativePlaying = null;
        if (smoothRafId !== null) {
          cancelAnimationFrame(smoothRafId);
          smoothRafId = null;
        }
        return;
      }
      const snap = getNativePlaybackSnapshot();
      const dur = editTimelineRef.current?.duration || snap.totalDuration;
      paintNativeProgress(snap.playing ? getSmoothNativeOutputTime() : snap.outputTime, dur);
      if (lastNativePlaying !== snap.playing) {
        lastNativePlaying = snap.playing;
        setIsPlaying(snap.playing);
        setIsPaused(!snap.playing);
        onPlayStateChangeRef.current?.(snap.playing);
      }
      if (snap.playing && smoothRafId === null) {
        smoothRafId = requestAnimationFrame(runSmoothLoop);
      } else if (!snap.playing && smoothRafId !== null) {
        cancelAnimationFrame(smoothRafId);
        smoothRafId = null;
      }
    };
    syncNative();
    const unsub = subscribeNativePlayback(syncNative);
    return () => {
      unsub();
      if (smoothRafId !== null) {
        cancelAnimationFrame(smoothRafId);
        smoothRafId = null;
      }
    };
  }, []);

  // Latest callback refs so keyboard & media listeners never tear down / re-attach on parent renders.
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;
  const playIntentRef = useRef<boolean>(false);

  const flushExactPauseFrame = (video: HTMLVideoElement): void => {
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    if (video.readyState >= 1) {
      onTimeUpdateRef.current?.(video.currentTime);
    }
    if (editTimelineRef.current) {
      showEditTime();
    } else {
      const progress = updateTimelineProgress(video, timelineContainerRef.current);
      if (progress && Number.isFinite(video.duration)) {
        setCurrentTimeElement(progress.currentTime);
        setTotalTimeElement(progress.totalTime);
      }
    }
  };

  // Player controls
  const togglePauseAndPlay = (): void => {
    if (isNativePhotoModeActive()) {
      void nativeTogglePlay();
      return;
    }
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;
    if (editTimelineRef.current && editTimelineRef.current.duration <= 0) {
      playIntentRef.current = false;
      sharedPlayheadClock.onPause(0, 0);
      window.dispatchEvent(new Event('briefcast:transport-pause-now'));
      if (!video.paused) video.pause();
      setIsPlaying(false);
      setIsPaused(true);
      startTransition(() => onPlayStateChangeRef.current?.(false));
      return;
    }

    const currentlyPlaying = !video.paused || playIntentRef.current;
    userTouchedPlaybackRef.current = true;
    if (currentlyPlaying) {
      // Immediate, frame-exact stop: cancel any pending clip handoff / audio overlays / SFX
      // synchronously BEFORE React state commits so nothing bleeds past the exact keydown frame.
      // Always notify parent (`onPlayStateChange(false)`) here too — if `video.paused` was
      // already `true` mid-clip-swap or at EOF, `video.pause()` emits no DOM `pause` event!
      playIntentRef.current = false;
      if (loadPlayIntentRef.current !== null) loadPlayIntentRef.current = false;
      const edit = editTimelineRef.current;
      sharedPlayheadClock.onPause(edit ? edit.getTime() : null, edit?.duration ?? Number.POSITIVE_INFINITY);
      window.dispatchEvent(new Event('briefcast:transport-pause-now'));
      video.pause();
      flushExactPauseFrame(video);
      setIsPlaying(false);
      setIsPaused(true);
      startTransition(() => onPlayStateChangeRef.current?.(false));
    } else {
      playIntentRef.current = true;
      if (loadPlayIntentRef.current !== null) loadPlayIntentRef.current = true;
      sharedPlayheadClock.onPlayResume();
      window.dispatchEvent(new Event('briefcast:transport-play-now'));
      // Synchronously resume Web Audio inside the user gesture before video.play() so a suspended
      // AudioContext never stalls a MediaElementAudioSourceNode-routed <video> clock on WebView2.
      if (noiseCtxRef.current && noiseCtxRef.current.state !== 'running' && noiseCtxRef.current.state !== 'closed') {
        noiseCtxRef.current.resume().catch(() => {});
      }
      void resumeMixer();
      setIsPlaying(true);
      setIsPaused(false);
      startTransition(() => onPlayStateChangeRef.current?.(true));
      const startTime = video.currentTime;
      const startDecodedFrames =
        typeof video.getVideoPlaybackQuality === 'function'
          ? video.getVideoPlaybackQuality().totalVideoFrames
          : null;
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch((err) => {
          // Ignore AbortError caused by pressing Space again to pause before play() settled.
          if ((err as { name?: string })?.name !== 'AbortError') {
            playIntentRef.current = false;
            setIsPlaying(false);
            setIsPaused(true);
            startTransition(() => onPlayStateChangeRef.current?.(false));
          }
        });
      }
      // WebView2 / Matroska (.mkv) / AudioContext stall guard:
      // 1) Clock stall (650ms): video reports playing (`!paused`) but `currentTime` doesn't advance.
      // 2) Frozen-picture stall (1.6s): audio & `currentTime` advance, yet 0 new video frames were
      //    decoded (classic Windows WebView2 .mkv demuxer bug where the first frame stays frozen
      //    while audio keeps playing underneath) -> auto-conform to a seekable cached MP4 preview.
      const conformAndResume = (resumeAt: number) => {
        // Only conform when playing the primary file directly — never conform a .briefvideo JSON
        // project, a static image clip, or an inline Motion Scene blank-frame proxy swapped in by
        // the timeline (`video.getAttribute('src') !== src`).
        const pathToConform = filePath;
        if (!pathToConform || mediaType !== 'video' || isNonVideoConformSource(pathToConform)) return;
        const showing = video.getAttribute('src');
        if (showing && src && showing !== src) return;
        void getPlayableUrl(pathToConform)
          .then((playableUrl) => {
            if (!videoRef.current || videoRef.current !== video) return;
            if (video.src === playableUrl) return;
            video.src = playableUrl;
            video.load();
            const onReady = () => {
              video.removeEventListener('loadedmetadata', onReady);
              try {
                video.currentTime = Math.min(Math.max(0, (video.duration || resumeAt) - 0.02), resumeAt);
              } catch {
                // ignore
              }
              if (playIntentRef.current) {
                void video.play().catch(() => {});
              }
            };
            video.addEventListener('loadedmetadata', onReady);
          })
          .catch(() => {});
      };

      window.setTimeout(() => {
        if (!playIntentRef.current || video.paused || video.ended) return;
        if (Math.abs(video.currentTime - startTime) < 1e-4) {
          const resumeAudio = async () => {
            if (noiseCtxRef.current && noiseCtxRef.current.state !== 'running' && noiseCtxRef.current.state !== 'closed') {
              await noiseCtxRef.current.resume().catch(() => {});
            }
            await resumeMixer();
            // Only bounce sinkId if the AudioContext is routed AND still didn't unstick playback.
            if (mediaSourceRef.current && playIntentRef.current && !video.paused && Math.abs(video.currentTime - startTime) < 1e-4) {
              await reopenMixerOutput();
            }
          };
          void resumeAudio().finally(() => {
            if (!playIntentRef.current || video.ended) return;
            if (Math.abs(video.currentTime - startTime) >= 1e-4) return;
            try {
              const dur = Number.isFinite(video.duration) ? video.duration : startTime + 1;
              const nudged = Math.min(Math.max(0, dur - 0.02), startTime + 0.005);
              // Do NOT call video.pause() here — handlePause would clear playIntentRef and stop audio overlays!
              video.currentTime = nudged;
              if (video.paused) void video.play().catch(() => {});
            } catch {
              // ignore
            }
          });
          window.setTimeout(() => {
            if (!playIntentRef.current || video.paused || video.ended) return;
            if (Math.abs(video.currentTime - startTime) <= 0.02) {
              conformAndResume(startTime);
            }
          }, 1400);
        }
      }, 650);

      if (mediaType === 'video' && startDecodedFrames !== null) {
        window.setTimeout(() => {
          if (!playIntentRef.current || video.paused || video.ended) return;
          const elapsed = video.currentTime - startTime;
          const nowFrames = video.getVideoPlaybackQuality().totalVideoFrames;
          // Audio/clock moved > 1.2s forward yet zero new video frames decoded -> container video stream frozen.
          if (elapsed > 1.2 && nowFrames <= startDecodedFrames) {
            conformAndResume(video.currentTime);
          }
        }, 1600);
      }
      requestAnimationFrame(updateTimeline);
    }
  };
  const togglePauseAndPlayRef = useRef(togglePauseAndPlay);
  togglePauseAndPlayRef.current = togglePauseAndPlay;

  // Steps exactly one frame forward/backward, always pausing first (frame-accuracy while playback
  // continues isn't meaningful - the frame you land on would already be gone by the time you saw
  // it). No exact per-video frame rate is available here without an extra ffprobe round-trip per
  // file, so this uses a fixed 1/30s step - the same approximation most browser-based players
  // (video.js, Plyr) make for the same reason; close enough to be useful for reviewing/trimming
  // without needing new backend plumbing just for this.
  const stepFrame = (direction: 1 | -1): void => {
    if (isNativePhotoModeActive()) {
      void nativePause();
      const edit = editTimelineRef.current;
      if (edit) {
        const snap = getNativePlaybackSnapshot();
        const step = 1 / Math.max(15, snap.fps || 60);
        edit.seek(Math.max(0, Math.min(edit.duration - step / 2, snap.outputTime + direction * step)));
      }
      return;
    }
    if (mediaType !== 'video') return;
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    if (!video.paused) {
      video.pause();
      setIsPlaying(false);
      setIsPaused(true);
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    }
    const FRAME_STEP_SECONDS = 1 / 30;
    const edit = editTimelineRef.current;
    if (edit) {
      // Through the edit, so a step at a cut lands on the next clip's first frame, not past its file.
      const t = edit.getTime();
      if (t != null) edit.seek(Math.max(0, Math.min(edit.duration - FRAME_STEP_SECONDS / 2, t + direction * FRAME_STEP_SECONDS)));
      return;
    }
    video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + direction * FRAME_STEP_SECONDS));
  };

  const toggleLoop = (): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    setIsLoopEnabled((prev) => !prev);
  };

  // Persists whatever chapter list is passed in - called with the already-updated array right
  // after each mutation below, rather than in a useEffect keyed on `chapters`, so a rapid string
  // of edits (e.g. detectChaptersFromSilence adding several at once) writes the sidecar once with
  // the final state instead of once per intermediate state.
  const persistChapters = (next: Chapter[]): void => {
    if (editTimelineRef.current) return editTimelineRef.current.onChaptersChange(next);
    if (!filePath) return;
    invoke('save_video_chapters', { videoPath: filePath, json: JSON.stringify(next) }).catch((err) =>
      console.error('Failed to save chapters:', err)
    );
  };

  // The edit's chapters live in the edit (persistChapters hands them over); the file's are local.
  const commitChapters = (next: Chapter[]): void => {
    if (!editTimelineRef.current) setChapters(next);
    persistChapters(next);
  };

  const addChapterAtCurrentTime = (): void => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    const time = editTimelineRef.current ? editTimelineRef.current.getTime() : video.currentTime;
    if (time == null) return;
    commitChapters([...chapters, { id: crypto.randomUUID(), time, label: formatChapterTime(time) }].sort((a, b) => a.time - b.time));
  };

  const renameChapter = (id: string, label: string): void => {
    commitChapters(chapters.map((c) => (c.id === id ? { ...c, label } : c)));
  };

  const deleteChapter = (id: string): void => {
    commitChapters(chapters.filter((c) => c.id !== id));
  };

  const clearChapters = (): void => {
    commitChapters([]);
  };

  const seekToChapter = (time: number): void => {
    if (editTimelineRef.current) return editTimelineRef.current.seek(time);
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = time;
  };
  // Where playback is, in the chapters' time.
  const chapterClock = editTimeline ? (editTimeline.getTime() ?? playbackClock) : playbackClock;

  // Overwrites this video's gallery/sidebar poster (get_video_thumbnail's cache, conversion.rs)
  // with whatever frame is on screen right now. That command emits video-thumbnail-updated once
  // it's done - Dashboard.tsx/VideoFolderGallery.tsx listen for that to bust their own already-
  // resolved thumbnail URL for this path, since the URL string itself doesn't change (same
  // content-addressed cache path), only its bytes did.
  // The picker pauses on the frame currently showing and snapshots frames client-side (crossOrigin=
  // "anonymous" on the <video> above is what makes that canvas draw legal rather than throwing a
  // tainted-canvas SecurityError), so what it previews is the EXACT frame ffmpeg extracts at the
  // same currentTime.
  // During timeline playback the <video> may be showing an inserted clip's file (loadSource) -
  // the picker must preview THIS file's frames, since that's whose frame time gets saved. So it
  // switches back to this file first, and also waits out a file that hasn't loaded yet (opened
  // from a menu with "Set thumbnail...").
  const openThumbnailPicker = (): void => {
    const video = videoRef.current;
    if (!video || !filePath || mediaType !== 'video') return;
    ensureScrubSprite();
    video.pause();
    setThumbnailError(null);
    const primary = primarySrcRef.current;
    const showingOther = !!primary && video.getAttribute('src') !== primary;
    if (!showingOther && Number.isFinite(video.duration) && video.readyState >= 2) {
      setThumbnailPickerOpen(true);
      return;
    }
    const onReady = () => {
      video.removeEventListener('loadeddata', onReady);
      video.pause();
      setThumbnailPickerOpen(true);
    };
    video.addEventListener('loadeddata', onReady);
    if (showingOther) {
      video.src = primary;
      video.load();
    }
  };
  openThumbnailPickerRef.current = openThumbnailPicker;

  const handleSetThumbnail = async (choice: ThumbnailChoice): Promise<void> => {
    if (!filePath) return;
    setThumbnailStatus('saving');
    setThumbnailError(null);
    try {
      // "embedded" (it's in the file - Explorer and shared copies show it) or "app-only:<why>" (a
      // .mov can't hold one, or doing so would erase camera metadata) - see embed_cover_and_replace.
      const outcome =
        choice.kind === 'composed'
          ? await invoke<string>('set_video_thumbnail_from_bytes', { inputPath: filePath, bytes: choice.bytes })
          : choice.kind === 'image'
            ? await invoke<string>('set_video_thumbnail_from_image', { inputPath: filePath, imagePath: choice.path })
            : await invoke<string>('set_video_thumbnail', { inputPath: filePath, time: choice.time });
      setThumbnailStatus('saved');
      setThumbnailPickerOpen(false);
      if (shareCopyOnSave) {
        void makeShareReadyCopy();
        return;
      }
      const saved =
        outcome === 'embedded'
          ? 'Thumbnail saved into the video file - File Explorer and shared copies show it too.'
          : `Thumbnail saved in Briefcast. ${
              outcome === 'app-only:metadata'
                ? 'This file carries camera details (date, location) that saving it into the file would erase, so the file was left as it is.'
                : outcome === 'app-only:format'
                  ? "This file type can't hold a thumbnail of its own, so the file was left untouched."
                  : "The file itself couldn't be checked, so it was left untouched."
            }`;
      showThumbnailNotice({
        text: `${saved} Sharing on WhatsApp or Telegram? They show a video's first frame, not its thumbnail - a share-ready copy opens on it.`,
        action: { label: 'Make share-ready copy', run: () => void makeShareReadyCopy() },
      });
    } catch (err) {
      console.error('Failed to set thumbnail:', err);
      setThumbnailStatus('error');
      setThumbnailError(String(err));
    } finally {
      setTimeout(() => setThumbnailStatus('idle'), 2000);
    }
  };

  // A copy that opens on the chosen thumbnail (make_share_ready_copy, conversion.rs) - what makes
  // it show on WhatsApp, Telegram, Instagram..., which preview a video by its first frame and
  // ignore the embedded cover. Saved in the library's Exports folder; progress shows in the notice.
  const makeShareReadyCopy = async (): Promise<void> => {
    if (!filePath || shareCopyBusyRef.current) return;
    shareCopyBusyRef.current = true;
    const key = filePath;
    showThumbnailNotice({ text: 'Making a share-ready copy…', progress: 0 });
    const unlisten = await listen<ConversionProgress>('conversion-progress', (event) => {
      if (event.payload.input_path !== key) return;
      setThumbnailNotice((n) => (n && n.progress !== undefined ? { ...n, progress: Math.round(event.payload.progress) } : n));
    });
    try {
      const output = await invoke<string>('make_share_ready_copy', { inputPath: key });
      const name = output.split(/[\\/]/).pop() ?? output;
      showThumbnailNotice({
        text: `Saved "${name}" in Exports. Share that one - it opens on your thumbnail, so that's what WhatsApp and Telegram show.`,
        action: { label: 'Show in folder', run: () => void invoke('open_file_from_directory', { filepath: output }) },
      });
    } catch (err) {
      showThumbnailNotice({ text: `Couldn't make the share-ready copy: ${err}` });
    } finally {
      unlisten();
      shareCopyBusyRef.current = false;
    }
  };

  // Suggests chapters from detect_silence (conversion.rs) - that command reports silence RANGES
  // (dead air), the inverse of what a chapter boundary means, so a suggested chapter sits at the
  // END of each silence range (where real content resumes after a pause) rather than its start.
  // Merges with, rather than replacing, any chapters already placed by hand: existing ones within
  // MERGE_TOLERANCE_SEC of a suggestion are left alone instead of duplicated.
  const detectChaptersFromSilence = async (): Promise<void> => {
    // The file's silences are in its own time - the edit's chapters come from its own panel.
    if (!filePath || editTimelineRef.current) return;
    const video = videoRef.current;
    const duration = video?.duration;
    setIsDetectingChapters(true);
    try {
      const ranges = await invoke<{ start: number; end: number }[]>('detect_silence', {
        inputPath: filePath,
        noiseDb: null,
        minDuration: null,
      });
      // Every pause in a long talk is a silence range - thousands on a multi-hour video. Chapters
      // come from the LONGEST pauses only, at least minGap apart, and at most maxChapters of
      // them: both scale with the video's length (about one per 4 minutes, 3-40 in total).
      const END_MARGIN_SEC = 2; // skip a suggestion this close to the very end - nothing left to chapter
      const total = Number.isFinite(duration) ? (duration as number) : Math.max(0, ...ranges.map((r) => r.end));
      const maxChapters = Math.max(3, Math.min(40, Math.round(total / 240)));
      const minGap = Math.max(30, total / (maxChapters * 1.5));
      const byLength = ranges
        .filter((r) => r.end > 1 && r.end < total - END_MARGIN_SEC)
        .sort((a, b) => b.end - b.start - (a.end - a.start));

      setChapters((prev) => {
        const additions: Chapter[] = [];
        for (const r of byLength) {
          if (additions.length >= maxChapters) break;
          const time = r.end;
          const tooClose = [...prev, ...additions].some((c) => Math.abs(c.time - time) < minGap);
          if (!tooClose) additions.push({ id: crypto.randomUUID(), time, label: formatChapterTime(time) });
        }
        const next = [...prev, ...additions].sort((a, b) => a.time - b.time);
        persistChapters(next);
        return next;
      });
    } catch (err) {
      console.error('Silence-based chapter detection failed:', err);
    } finally {
      setIsDetectingChapters(false);
    }
  };

  // Wraps togglePauseAndPlay for the <video> element's own onClick - suppresses exactly one
  // toggle right after a popover (settings, captions source menu) was just dismissed by that same
  // click, so dismissing a popover by clicking the video reads as "closed the popover", not also
  // "and now it paused/resumed".
  const handleVideoClick = (): void => {
    if (suppressNextVideoClickRef.current) {
      suppressNextVideoClickRef.current = false;
      return;
    }
    togglePauseAndPlay();
  };

  const toggleMute = (): void => {
     if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;

    video.muted = !video.muted;
    setIsMuted(video.muted);
    setVolumeLevel(getVolumeLevel(video.volume, video.muted));
  };

  // Once a track is actually loaded, this is a plain visibility toggle. Before that, there's
  // nothing to toggle - clicking CC instead opens the source menu (load a file, or generate one)
  // so the button is never a dead end, unlike the stub this replaces (an empty <track src=""> no
  // button action could ever fill in).
  const toggleCaptions = (): void => {
    if (!captionsUrl) {
      setShowCaptionsSourceMenu((prev) => !prev);
      return;
    }
    setCaptionsVisible((prev) => !prev);
  };

  const pickCaptionsFile = async (): Promise<void> => {
    setShowCaptionsSourceMenu(false);
    try {
      const selected = await openFileDialog({ multiple: false, filters: [{ name: 'Subtitles', extensions: ['vtt', 'srt'] }] });
      if (!selected || Array.isArray(selected)) return; // cancelled
      const url = await loadCaptionsSrc(selected);
      if (captionsUrlRef.current) URL.revokeObjectURL(captionsUrlRef.current);
      setCaptionsUrl(url);
      setCaptionsVisible(true);
      setGeneratedCaptionsLanguage(null);
    } catch (err) {
      console.error('Failed to load captions file:', err);
    }
  };

  // Offline speech-to-text (generate_captions, conversion.rs) - genuinely slow (real model
  // inference over the whole audio track), so this only ever runs when the user explicitly asks
  // for it here, never automatically. Surfaces a failure inline (missing model/whisper-cli, no
  // audio track, etc) rather than just console.error - unlike the silent auto-detect/file-picker
  // paths, the user was just waiting on this, so silence would read as "why isn't this working".
  const generateCaptionsFromAudio = async (language: string = captionsLanguage): Promise<void> => {
    setShowCaptionsSourceMenu(false);
    if (!filePath) return;
    setIsGeneratingCaptions(true);
    setCaptionsGenerationProgress(0);
    setCaptionsGenerationError(null);
    const unlisten = await listen<number>('captions-progress', (event) => {
      setIsDownloadingSpeechModel(false);
      setCaptionsGenerationProgress(event.payload);
    });
    const unlistenModel = await listen<{ downloaded: number; total: number }>('whisper-model-download', (event) => {
      const { downloaded, total } = event.payload;
      setIsDownloadingSpeechModel(downloaded < total);
      setCaptionsGenerationProgress(downloaded < total ? (downloaded / total) * 100 : 0);
    });
    try {
      const vttText = await invoke<string>('generate_captions', { inputPath: filePath, language });
      const url = URL.createObjectURL(new Blob([vttText], { type: 'text/vtt' }));
      if (captionsUrlRef.current) URL.revokeObjectURL(captionsUrlRef.current);
      setCaptionsUrl(url);
      setCaptionsVisible(true);
      setGeneratedCaptionsLanguage(language);
      trackEvent('captions_generated', { language });
    } catch (err) {
      console.error('Caption generation failed:', err);
      setCaptionsGenerationError(String(err));
    } finally {
      unlisten();
      unlistenModel();
      setIsGeneratingCaptions(false);
      setIsDownloadingSpeechModel(false);
      setCaptionsGenerationProgress(null);
    }
  };

  const toggleTheaterMode = (): void => {
    setIsTheatherMode(!isTheatherMode);
  };

  const toggleFullScreenMode = async (): Promise<void> => {
    const isFullscreenNow = await toggleFullscreen(videoContainerRef.current);
    setIsFullscreen(isFullscreenNow);
  };

  const toggleMiniPlayerMode = async (): Promise<void> => {
     if (mediaType !== 'video' && mediaType !== 'audio') return;
    await togglePictureInPicture(videoRef.current);
  };

  const playbackSpeedIncrease = (): void => {
    if (isNativePhotoModeActive()) {
      const next = adjustPlaybackRate(getNativePlaybackSnapshot().speed || 1, 0.25);
      void nativeSetSpeed(next);
      setCurrentPlaySpeed(`${next}x`);
      return;
    }
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;

    const newRate = adjustPlaybackRate(video.playbackRate, 0.25);
    video.playbackRate = newRate;
    setCurrentPlaySpeed(`${newRate}x`);
  };

  const playbackSpeedReduce = (): void => {
    if (isNativePhotoModeActive()) {
      const next = adjustPlaybackRate(getNativePlaybackSnapshot().speed || 1, -0.25);
      void nativeSetSpeed(next);
      setCurrentPlaySpeed(`${next}x`);
      return;
    }
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;

    const newRate = adjustPlaybackRate(video.playbackRate, -0.25);
    video.playbackRate = newRate;
    setCurrentPlaySpeed(`${newRate}x`);
  };

  const seekBackward = (): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    skipBy(-ARROW_SEEK_SECONDS);
  };

  const seekForward = (): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    skipBy(ARROW_SEEK_SECONDS);
  };

  const playbackSpeedNormal = (): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;

    video.playbackRate = 1;
    setCurrentPlaySpeed("1x");
  };

  remoteUiStateRef.current = { isFullscreen, captionsVisible };
  remoteActionsRef.current = {
    toggleMute,
    setVolumeLevel: (level: number) => {
      if (mediaType !== 'video' && mediaType !== 'audio') return;
      const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 1));
      const video = videoRef.current;
      if (video && clamped > 0 && video.muted) {
        video.muted = false;
        setIsMuted(false);
      }
      setVolumeState(clamped);
    },
    setPlaybackRate: (rate: number) => {
      if (mediaType !== 'video' && mediaType !== 'audio') return;
      const video = videoRef.current;
      if (!video) return;
      const clamped = Math.max(0.25, Math.min(4, Number.isFinite(rate) ? Math.round(rate * 100) / 100 : 1));
      video.playbackRate = clamped;
      setCurrentPlaySpeed(`${clamped}x`);
    },
    toggleFullscreen: () => {
      void toggleFullScreenMode();
    },
    toggleCaptions,
  };

  const handleVolumeChange = (e: ChangeEvent<HTMLInputElement>): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const newVolume = parseFloat(e.target.value);
    // Only updates local intent here - the effect below (keyed on [volume, trackVolume,
    // trackMuted]) is what actually writes video.volume, combined with the track-level level, so
    // there's one single place that ever does that DOM write. volumeLevel (the speaker icon) is
    // left to the existing native 'volumechange' listener further down, which already resyncs it
    // from the real (combined) video.volume whenever it changes for any reason - setting it here
    // too, from the un-combined newVolume, would just flicker to the wrong icon for a frame.
    setVolumeState(newVolume);
  };

  // Actual video.volume is always the LOCAL listening volume times the track-level one (see
  // VideoPlayerProps.trackVolume's own doc comment) - the one place either axis actually reaches
  // the DOM, so the local slider and the persisted/exported track level can never fight over it.
  // trackMuted collapses this to 0 outright rather than touching video.muted - silence from a 0
  // volume and silence from the muted flag are indistinguishable to the ear, so there's no need to
  // juggle two separate "why is this silent" states for what the local mute button already owns.
  // With the mixer channel built, the listening volume is applied after its effects instead.
  // Routed into the mixer, the listening volume is the master's last stage (setListenLevel) - for
  // every sound on the timeline at once, and after the meters and limiter.
  // Silent while a voice-over records over the picture (setTimelineMuted).
  const timelineMuted = useTimelineMuted();
  useEffect(() => {
    setListenLevel(volume);
    const track = trackMuted || timelineMuted ? 0 : trackVolume;
    setVolume(videoRef.current, routedToMixer ? track : volume * track);
  }, [volume, trackVolume, trackMuted, routedToMixer, timelineMuted]);

  const trackFxKey = JSON.stringify(trackFx ?? null);
  useEffect(() => {
    const existing = trackFxRef.current;
    if (existing) {
      setNodeFx(existing.node, trackFx);
      return;
    }
    // Only hijack <video> via createMediaElementSource when FX are non-neutral OR playback is active
    // while metering — never eagerly attach a suspended AudioContext while the player is paused.
    if ((isNeutralFx(trackFx) && (!meterTrack || !isPlaying)) || trackFxSetupRef.current) return;
    if (!videoRef.current) return;
    const ctx = noiseCtxRef.current ?? (noiseCtxRef.current = mixerContext());
    trackFxSetupRef.current = true;
    loadTrackFxModule(ctx)
      .then(() => {
        const video = videoRef.current;
        if (noiseGraphUnmountedRef.current || !video) return;
        // Rewired in one synchronous block (see attachMediaSource) - no gap in the sound.
        const { bus } = attachMediaSource(ctx, video);
        const node = createTrackFxNode(ctx, 'video');
        try {
          bus.disconnect(masterInput());
        } catch {
          // Not connected straight to the speakers - nothing to undo.
        }
        bus.connect(node).connect(masterInput());
        setNodeFx(node, trackFxLatestRef.current);
        trackFxRef.current = { node };
        if (ctx.state !== 'running' && ctx.state !== 'closed') {
          void ctx.resume().catch(() => {});
        }
      })
      .catch((err) => console.error('Mixer effects unavailable on the video sound:', err))
      .finally(() => {
        trackFxSetupRef.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trackFxKey, meterTrack, isPlaying]);

  // Live-preview color grade - a direct CSS `filter` write on the <video> element itself, the
  // export-side counterpart being ffmpeg's eq/colorbalance/vignette chain (conversion.rs). Cleared
  // (empty string) whenever there's no color filter, or it's explicitly "none", so switching away
  // from a graded clip doesn't leave a stale filter applied.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const cf = activeClipEffects?.colorFilter;
    video.style.filter = cf && cf.preset !== 'none' ? cssFilterForColorPreset(cf) : '';
  }, [activeClipEffects?.colorFilter]);

  // Live-preview playback rate for the active clip's own speed edit - export counterpart is
  // setpts/atempo_chain (conversion.rs). Resets to 1 when a clip has none set, the same "cleared,
  // not left stale" reasoning the color-filter effect above follows. The manual playback-speed
  // buttons below (playbackSpeedIncrease/Reduce/Normal) still write this same property directly for
  // a temporary preview-only override on top of whichever clip is active; this baseline just
  // re-asserts itself the next time the active clip's own speed value actually changes.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const fx = activeClipEffects;
    video.playbackRate = fx?.speed ?? 1;
    if (!fx?.speedRamp) return;
    // A speed ramp: follow its constant-speed steps (clipTiming.ts) - the same steps export renders
    // - switching rate as playback crosses each step's start. Only run rAF while actively playing
    // so paused video clips don't spin at 60fps in the shared WebView2 process during recording/annotation.
    const clip = { start: fx.sourceStart, end: fx.sourceEnd, speed: fx.speed, speedRamp: fx.speedRamp };
    const syncRate = () => {
      const rate = speedAtSource(clip, video.currentTime);
      if (Math.abs(video.playbackRate - rate) > 1e-3) video.playbackRate = rate;
    };
    syncRate();
    let raf = 0;
    const startLoop = () => {
      if (raf) return;
      const tick = () => {
        if (video.paused || video.ended) {
          raf = 0;
          return;
        }
        syncRate();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    const stopLoop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    if (!video.paused && !video.ended) startLoop();
    video.addEventListener('play', startLoop);
    video.addEventListener('pause', stopLoop);
    video.addEventListener('ended', stopLoop);
    video.addEventListener('seeked', syncRate);
    return () => {
      stopLoop();
      video.removeEventListener('play', startLoop);
      video.removeEventListener('pause', stopLoop);
      video.removeEventListener('ended', stopLoop);
      video.removeEventListener('seeked', syncRate);
    };
  }, [activeClipEffects?.speed, activeClipEffects?.speedRamp, activeClipEffects?.sourceStart, activeClipEffects?.sourceEnd]);

  // Live audio-cleanup preview - wires this <video> element's audio through the graph described at
  // noiseGraphRef the first time any clip turns any cleanup on, then just retunes it for whichever
  // clip is active. Export counterpart is audio_cleanup_filters (conversion.rs): highpass ->
  // bandreject x3 -> afftdn|arnndn -> agate, the same order and roughly the same settings, so the
  // preview and export sound alike without being bit-identical.
  const audioCleanupKey = JSON.stringify(audioEffects?.audioCleanup ?? null);
  useEffect(() => {
    const effects = activeClipEffectsRef.current;
    const enabled = !!effects && hasAudioCleanup(effects);
    const clipId = effects?.id ?? null;

    const applySettings = () => {
      const graph = noiseGraphRef.current;
      if (!graph) return;
      const fx = activeClipEffectsRef.current;
      const cleanup = fx?.audioCleanup;
      const strength = fx?.noiseReduction ?? 0;
      const t = graph.ctx.currentTime;
      const ramp = (param: AudioParam | undefined, value: number) => param?.setTargetAtTime(value, t, 0.03);

      // Transparent stages are switched to allpass (flat magnitude) rather than unwired, so the
      // chain never has to be re-connected mid-playback.
      graph.lowCut.type = cleanup?.lowCut ? 'highpass' : 'allpass';
      graph.hum.forEach((notch, i) => {
        notch.type = cleanup?.hum ? 'notch' : 'allpass';
        if (cleanup?.hum) notch.frequency.setValueAtTime(cleanup.hum * (i + 1), t);
      });

      const useRemove = cleanup?.mode === 'remove' && !!graph.rnnoise && strength > 0;
      ramp(graph.reduce.parameters.get('strength'), useRemove ? 0 : strength);
      ramp(graph.reduceGain.gain, useRemove ? 0 : 1);
      ramp(graph.wetGain.gain, useRemove ? strength : 0);
      ramp(graph.dryGain.gain, useRemove ? 1 - strength : 0);
      ramp(graph.gate.parameters.get('enabled'), cleanup?.gate ? 1 : 0);
      ramp(graph.leveler.parameters.get('enabled'), cleanup?.level ? 1 : 0);

      // Reset the spectral tracker when the active clip changes - one clip's room tone says
      // nothing about another's.
      if (clipId !== lastCalibratedClipIdRef.current) {
        lastCalibratedClipIdRef.current = clipId;
        noiseLearningRef.current = false;
        noiseProfileKeyRef.current = null;
        graph.reduce.port.postMessage({ type: 'reset' });
      }

      // Picked noise sample -> fixed profile in the spectral worklet (the live twin of the export's
      // afftdn sample_noise). "Remove" mode doesn't use it.
      const sample = cleanup?.mode !== 'remove' ? cleanup?.noiseSample : undefined;
      const sampleKey = sample && fx?.sourcePath ? `${fx.sourcePath}|${sample.start.toFixed(3)}|${sample.end.toFixed(3)}` : null;
      if (sampleKey !== noiseProfileKeyRef.current) {
        noiseProfileKeyRef.current = sampleKey;
        if (!sampleKey || !sample || !fx?.sourcePath) {
          noiseLearningRef.current = false;
          graph.reduce.port.postMessage({ type: 'profile', pcm: null });
        } else {
          noiseLearningRef.current = true;
          loadNoiseSamplePcm(fx.sourcePath, sample.start, sample.end)
            .then((pcm) => {
              if (noiseProfileKeyRef.current !== sampleKey) return; // superseded by a newer pick
              graph.reduce.port.postMessage({ type: 'profile', pcm });
            })
            .catch((err) => {
              console.error('Failed to decode noise sample:', err);
              if (noiseProfileKeyRef.current !== sampleKey) return;
              noiseLearningRef.current = false;
              applySettings();
            });
        }
      }

      const waitingForRnnoise = cleanup?.mode === 'remove' && strength > 0 && !graph.rnnoise;
      onNoiseReductionStatusChangeRef.current?.(
        !hasAudioCleanup(fx ?? {}) ? 'idle' : waitingForRnnoise || noiseLearningRef.current ? 'calibrating' : 'active'
      );
    };

    // RNNoise is only fetched (wasm + its own worklet module) the first time "Remove" is used.
    const ensureRnnoise = () => {
      const graph = noiseGraphRef.current;
      if (!graph || graph.rnnoise || rnnoiseLoadRef.current) return;
      rnnoiseLoadRef.current = (async () => {
        const wasmBinary = await loadRnnoise({ url: rnnoiseWasmPath, simdUrl: rnnoiseSimdWasmPath });
        await graph.ctx.audioWorklet.addModule(rnnoiseWorkletPath);
        if (noiseGraphUnmountedRef.current) return;
        const rnnoise = new RnnoiseWorkletNode(graph.ctx, { wasmBinary, maxChannels: 2 });
        graph.hum[graph.hum.length - 1].connect(rnnoise);
        rnnoise.connect(graph.wetGain);
        graph.rnnoise = rnnoise;
        applySettings();
      })().catch((err) => {
        console.error('Failed to load RNNoise - "Remove" mode will fall back to spectral reduction:', err);
        rnnoiseLoadRef.current = null;
      });
    };

    if (!enabled) {
      applySettings();
      if (!noiseGraphRef.current) onNoiseReductionStatusChangeRef.current?.('idle');
      return;
    }

    if (noiseGraphRef.current) {
      if (effects?.audioCleanup?.mode === 'remove') ensureRnnoise();
      applySettings();
      return;
    }

    // No graph yet - either this is the very first activation this mount, or an earlier
    // activation's attachment is still in flight (see noiseGraphSetupInProgressRef's own doc
    // comment). Either way this IS "calibrating" from the UI's point of view.
    onNoiseReductionStatusChangeRef.current?.('calibrating');
    if (noiseGraphSetupInProgressRef.current) return;

    const video = videoRef.current;
    if (!video) return;
    const ctx = noiseCtxRef.current ?? (noiseCtxRef.current = mixerContext());
    noiseWorkletReadyRef.current ??= loadWorkletModule(ctx, "/audio-worklets/noise-reduction-processor.js")
      .catch((err) => {
        console.error("Failed to pre-load noise-reduction worklet - noise reduction preview will stay unavailable:", err);
        noiseWorkletReadyRef.current = null;
        throw err;
      });
    noiseGraphSetupInProgressRef.current = true;

    noiseWorkletReadyRef.current
      .then(() => {
        if (noiseGraphUnmountedRef.current) return;
        // Everything that touches this element's live audio routing happens together, in this one
        // synchronous block, with no further `await` in between - createMediaElementSource(video)
        // detaches the element's native audio path the instant it's called, and the worklet module
        // is already guaranteed loaded (this whole callback only runs after that promise resolved),
        // so every node can be constructed and connected on the very next lines. That's what avoids
        // the gap an earlier version of this had (async module-load happening AFTER the detach),
        // which could stall the element's own AV-sync clock and read as "clicking the clip stopped
        // playback".
        // Reuses the visualizer's source if it already exists, taking over from its direct
        // source -> bus passthrough.
        const { source, bus } = attachMediaSource(ctx, video);
        source.disconnect(bus);
        const lowCut = new BiquadFilterNode(ctx, { type: 'allpass', frequency: 80, Q: 0.707 });
        const hum = [1, 2, 3].map((h) => new BiquadFilterNode(ctx, { type: 'allpass', frequency: 50 * h, Q: 8 }));
        const reduce = new AudioWorkletNode(ctx, 'noise-reduction-processor', { outputChannelCount: [2] });
        const gate = new AudioWorkletNode(ctx, 'noise-gate-processor', { outputChannelCount: [2] });
        const leveler = new AudioWorkletNode(ctx, 'leveler-processor', { outputChannelCount: [2] });
        const reduceGain = new GainNode(ctx, { gain: 1 });
        const wetGain = new GainNode(ctx, { gain: 0 });
        const dryGain = new GainNode(ctx, { gain: 0 });
        // RNNoise works on 480-sample (10ms @ 48kHz) frames - delaying the dry branch by the same
        // amount keeps the "Remove" strength blend from comb-filtering.
        const dryDelay = new DelayNode(ctx, { delayTime: 480 / 48000 });
        const processedGain = new GainNode(ctx, { gain: 1 });
        const originalGain = new GainNode(ctx, { gain: 0 });

        reduce.port.onmessage = (e) => {
          if (e.data?.type === 'calibrated') {
            noiseLearningRef.current = false;
            applySettings();
          }
        };

        let tail: AudioNode = source.connect(lowCut);
        for (const notch of hum) tail = tail.connect(notch);
        tail.connect(reduce).connect(reduceGain).connect(gate);
        tail.connect(dryDelay).connect(dryGain).connect(gate);
        wetGain.connect(gate);
        gate.connect(leveler).connect(processedGain).connect(bus);
        source.connect(originalGain).connect(bus);

        noiseGraphRef.current = { ctx, source, lowCut, hum, reduce, reduceGain, rnnoise: null, wetGain, dryGain, gate, leveler, processedGain, originalGain };
        applySettings();
        if (activeClipEffectsRef.current?.audioCleanup?.mode === 'remove') ensureRnnoise();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      })
      .catch(() => {
        // Already logged by the pre-warm effect itself - the video's audio was never touched
        // (createMediaElementSource is only called after this promise resolves, never before), so
        // it just continues playing on its normal native path, unprocessed.
        onNoiseReductionStatusChangeRef.current?.('idle');
      })
      .finally(() => {
        noiseGraphSetupInProgressRef.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioEffects?.id, audioEffects?.noiseReduction, audioEffects?.sourcePath, audioCleanupKey]);

  // Live-preview framing (flip, crop, Ken Burns) - applyCropAndKenBurns is the one thing that ever
  // writes video.style.transform/clipPath. Static framing is rewritten whenever the element or the
  // picture changes size (its offsets are in px); Ken Burns also needs every animation frame, read
  // off video.currentTime ('timeupdate' is ~4x/sec - far too coarse for a smooth move).
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    applyCropAndKenBurns();
    const resize = new ResizeObserver(() => applyCropAndKenBurns());
    resize.observe(video);
    video.addEventListener('loadedmetadata', applyCropAndKenBurns);
    let raf = 0;
    const startKenBurns = () => {
      if (raf) return;
      const tick = () => {
        if (video.paused || video.ended) {
          raf = 0;
          return;
        }
        applyCropAndKenBurns();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    const stopKenBurns = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const hasAnimatedFraming = !!(activeClipEffects?.kenBurns || (activeClipEffects?.keyframes && activeClipEffects.keyframes.length > 0));
    if (hasAnimatedFraming) {
      if (!video.paused && !video.ended) startKenBurns();
      video.addEventListener('play', startKenBurns);
      video.addEventListener('pause', stopKenBurns);
      video.addEventListener('ended', stopKenBurns);
      video.addEventListener('seeked', applyCropAndKenBurns);
    }
    return () => {
      stopKenBurns();
      resize.disconnect();
      video.removeEventListener('loadedmetadata', applyCropAndKenBurns);
      if (hasAnimatedFraming) {
        video.removeEventListener('play', startKenBurns);
        video.removeEventListener('pause', stopKenBurns);
        video.removeEventListener('ended', stopKenBurns);
        video.removeEventListener('seeked', applyCropAndKenBurns);
      }
      video.style.transform = '';
      video.style.transformOrigin = '';
      video.style.clipPath = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClipEffects?.sourceStart, activeClipEffects?.sourceEnd, activeClipEffects?.kenBurns, activeClipEffects?.keyframes, activeClipEffects?.speed, activeClipEffects?.crop, activeClipEffects?.flipHorizontal, activeClipEffects?.frame?.width, activeClipEffects?.frame?.height, contentInset?.x, contentInset?.y, contentInset?.width, contentInset?.height]);

  const handleForwardSkip = (): void => {
    setShowSkipTime(!showSkipTime);
  };

  const handleForwardSkipTime = (e: MouseEvent<HTMLButtonElement>): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const seconds = parseInt(e.currentTarget.innerText);
    skipBy(seconds);
    setCurrentSkipTime(seconds);
    setShowSkipTime(false);
  };

  const handleBackwardSkipTime = (e: MouseEvent<HTMLButtonElement>): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const seconds = parseInt(e.currentTarget.innerText);
    skipBy(-seconds);
    setCurrentSkipTime(seconds);
    setShowSkipTime(false);
  };

  // Updates the visual thumb/progress position immediately (a plain CSS var write, effectively
  // free), independent of whether we actually seek the video this same call - dragging feels
  // laggy if the thumb only moves once the (comparatively expensive) seek finishes.
  const updateTimelineVisual = (fraction: number): void => {
    const timeline = timelineContainerRef.current;
    const video = videoRef.current;
    if (timeline) timeline.style.setProperty('--progress-position', fraction.toString());
    const edit = editTimelineRef.current;
    if (edit) setCurrentTimeElement(formatDuration(fraction * edit.duration));
    else if (video && Number.isFinite(video.duration)) {
      setCurrentTimeElement(formatDuration(fraction * video.duration));
    }
  };
  // Keep the red scrub bar instantaneously synced whenever the user scrubs the timeline ruler or
  // clicks a clip while paused (via `sharedPlayheadClock.snap`).
  useEffect(() => {
    return sharedPlayheadClock.subscribe((snappedTime) => {
      const edit = editTimelineRef.current;
      if (!edit || edit.duration <= 0 || isDraggingTimelineRef.current) return;
      const fraction = Math.max(0, Math.min(1, snappedTime / edit.duration));
      timelineContainerRef.current?.style.setProperty('--progress-position', fraction.toString());
      setCurrentTimeElement(formatDuration(snappedTime));
      setTotalTimeElement(formatDuration(edit.duration));
    });
  }, []);

  // The edit's position on the bar and in the readout (see editTimeline), driven by the single
  // unified `sharedPlayheadClock` so the red scrub bar and timeline playhead are 100% locked.
  const showEditTime = (smooth = false): boolean => {
    const edit = editTimelineRef.current;
    if (!edit) return false;
    const raw = edit.getTime();
    if (!smooth && (raw == null || !Number.isFinite(raw))) return false;
    const displayTime = sharedPlayheadClock.step({
      rawTime: raw,
      playing: smooth,
      duration: edit.duration,
    });
    const fraction = edit.duration > 0 ? Math.max(0, Math.min(1, displayTime / edit.duration)) : 0;
    timelineContainerRef.current?.style.setProperty('--progress-position', fraction.toString());
    setCurrentTimeElement(formatDuration(displayTime));
    setTotalTimeElement(formatDuration(edit.duration));
    return true;
  };

  const seekToClientX = (clientX: number, throttle: boolean): void => {
    const timeline = timelineContainerRef.current;
    const video = videoRef.current;
    const edit = editTimelineRef.current;
    if (!timeline) return;
    if (isNativePhotoModeActive() && edit && edit.duration > 0) {
      const rect = timeline.getBoundingClientRect();
      const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const targetOut = fraction * edit.duration;
      sharedPlayheadClock.snap(targetOut, edit.duration);
      timeline.style.setProperty('--progress-position', fraction.toString());
      setCurrentTimeElement(formatDuration(targetOut));
      setTotalTimeElement(formatDuration(edit.duration));
      edit.seek(targetOut);
      return;
    }
    if (!video || !Number.isFinite(video.duration)) return;
    const rect = timeline.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));

    updateTimelineVisual(fraction);

    if (edit) {
      // Snap the shared clock immediately so the white timeline playhead tracks this drag at 60 fps.
      sharedPlayheadClock.snap(fraction * edit.duration, edit.duration);
      // Every clip change is a source switch, so even mid-drag this is one seek per frame at most.
      pendingSeekFractionRef.current = fraction;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          const f = pendingSeekFractionRef.current;
          pendingSeekFractionRef.current = null;
          if (f !== null) editTimelineRef.current?.seek(f * edit.duration);
        });
      }
      return;
    }

    // While actively dragging, coalesce to one actual seek per animation frame instead of one
    // per mousemove (which can fire far faster than the decoder can usefully keep up with) -
    // the thumb still tracks the cursor at full rate via updateTimelineVisual above, only the
    // (more expensive) real seek is throttled.
    if (throttle) {
      pendingSeekFractionRef.current = fraction;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          if (pendingSeekFractionRef.current === null) return;
          if (videoRef.current && Number.isFinite(videoRef.current.duration)) {
            videoRef.current.currentTime = pendingSeekFractionRef.current * videoRef.current.duration;
          }
          pendingSeekFractionRef.current = null;
        });
      }
    } else {
      video.currentTime = fraction * video.duration;
    }
  };

  // Real-time drag-to-scrub for mouse, touch, and pen via Pointer Events: pointerdown seeks
  // immediately (subsuming tap/click-to-seek), captures the active pointer, and tracks
  // pointermove/pointerup/pointercancel so finger drags on touch laptops never get hijacked
  // by page scroll or dropped if the finger drifts off the thin scrub bar.
  const handleTimelinePointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const container = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      container.setPointerCapture(pointerId);
    } catch {
      // Synthetic/unsupported environments may throw; window listeners still finish the drag.
    }
    container.classList.add('scrubbing');
    isDraggingTimelineRef.current = true;
    seekToClientX(e.clientX, false);

    const updatePreviewForClientX = (clientX: number) => {
      const timeline = timelineContainerRef.current;
      const video = videoRef.current;
      if (!timeline || !video || !Number.isFinite(video.duration)) return;
      const rect = timeline.getBoundingClientRect();
      if (rect.width <= 0) return;
      const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      timeline.style.setProperty('--preview-position', fraction.toString());
    };
    updatePreviewForClientX(e.clientX);

    const handleWindowPointerMove = (moveEvent: globalThis.PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return;
      if (moveEvent.cancelable) moveEvent.preventDefault();
      seekToClientX(moveEvent.clientX, true);
      updatePreviewForClientX(moveEvent.clientX);
    };

    const finishDrag = (endEvent: globalThis.PointerEvent, commitSeek: boolean): void => {
      if (endEvent.pointerId !== pointerId) return;
      isDraggingTimelineRef.current = false;
      container.classList.remove('scrubbing');
      try {
        if (container.hasPointerCapture(pointerId)) {
          container.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if capture was already released.
      }
      if (commitSeek) {
        seekToClientX(endEvent.clientX, false); // final precise seek, not the throttled one
      }
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
    };

    const handleWindowPointerUp = (upEvent: globalThis.PointerEvent): void => {
      finishDrag(upEvent, true);
    };

    const handleWindowPointerCancel = (cancelEvent: globalThis.PointerEvent): void => {
      finishDrag(cancelEvent, false);
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
  };

  // Picks which tile shows through the hover-preview wrapper (.preview-img-wrap) by moving its
  // CSS background-position - written straight to the DOM via a ref rather than React state, the
  // same "skip a re-render on a mousemove-frequency event" idiom updateTimelineVisual above
  // already uses. --preview-position is a separate CSS var from --progress-position (the actual
  // playback thumb) so hovering never moves the real progress indicator.
  const handleTimelineHover = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.pointerType === 'touch' && !isDraggingTimelineRef.current) return;
    const timeline = timelineContainerRef.current;
    const video = videoRef.current;
    const editDuration = editTimelineRef.current?.duration;
    const videoDuration = video && Number.isFinite(video.duration) ? video.duration : 0;
    const totalDuration = editDuration && editDuration > 0 ? editDuration : videoDuration;
    if (!timeline || totalDuration <= 0) return;

    const rect = timeline.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    timeline.style.setProperty('--preview-position', fraction.toString());
    const hoverTime = fraction * totalDuration;

    // Shows the chapter tooltip whenever the cursor is merely *near* a marker, not just exactly
    // on its (very thin, hard to precisely hover) tick - tolerance scales with the video's own
    // length so a 3-hour recording doesn't make every marker impossible to trigger at typical
    // pixel-per-second zoom, floored at 1s so short videos don't make it trigger too eagerly.
    if (chapters.length > 0) {
      const HOVER_TOLERANCE_SEC = Math.max(1, totalDuration * 0.01);
      const nearest = chapters.find((c) => Math.abs(c.time - hoverTime) <= HOVER_TOLERANCE_SEC) ?? null;
      setHoveredChapter((prev) => (prev?.id === nearest?.id ? prev : nearest));
    } else if (hoveredChapter) {
      setHoveredChapter(null);
    }

    if (studyNotes.length > 0) {
      const HOVER_TOLERANCE_SEC = Math.max(1.2, totalDuration * 0.012);
      const nearestNote = studyNotes.find((n) => Math.abs(n.time - hoverTime) <= HOVER_TOLERANCE_SEC) ?? null;
      setHoveredNote((prev) => (prev?.id === nearestNote?.id ? prev : nearestNote));
    } else if (hoveredNote) {
      setHoveredNote(null);
    }

    // Always compute the exact cursor hover time so both thumbnail previews AND thumbnail-less
    // states (photo timelines, edit sequences, audio, or before a sprite finishes loading) display
    // the exact timestamp at the pointer position on the red scrub bar.
    const baseLabel = formatDuration(hoverTime);
    const tenths = Math.floor((hoverTime % 1) * 10);
    const label = totalDuration < 120 ? `${baseLabel}.${tenths}` : baseLabel;
    setAudioHoverTimeLabel((prev) => (prev === label ? prev : label));

    const sprite = scrubSprite;
    if (!sprite && mediaType === 'video' && !editTimelineRef.current) ensureScrubSprite();
    const wrap = previewWrapRef.current;
    if (!sprite || !wrap || sprite.count === 0) return;

    const index = Math.min(sprite.count - 1, Math.floor(hoverTime / sprite.interval));
    const col = index % sprite.columns;
    const row = Math.floor(index / sprite.columns);

    // Standard CSS sprite-sheet positioning to match the background-size set in the effect above
    // (columns*100% / rows*100%): background-position percentages are relative to (background size
    // - element size), which for that background-size lands exactly on tile (col, row) at
    // col/(columns-1)*100% - 0% whenever there's only one column/row, since division by zero would
    // otherwise apply.
    const posX = sprite.columns > 1 ? (col / (sprite.columns - 1)) * 100 : 0;
    const posY = sprite.rows > 1 ? (row / (sprite.rows - 1)) * 100 : 0;
    wrap.style.backgroundPosition = `${posX}% ${posY}%`;
  };

  const selectSkipTiming = (value: number): void => {
    setCurrentSkipTime(value);
    setShowSkipTime(false);
  };

  const toggleSettings = (): void => {
    setShowSettings(!showSettings);
  };

  // Close the settings flyout on any click outside it (its own gear button included, so that
  // click doesn't immediately re-close what toggleSettings just opened) - previously it only ever
  // closed by clicking the gear again. Also arms suppressNextVideoClickRef when the outside click
  // landed on the <video> itself, so that same click doesn't also toggle play/pause (see the
  // video's own onClick below) - without this, dismissing the flyout by clicking the video paused
  // or resumed playback as an unwanted side effect of what the user experienced as just "closing
  // the popover".
  useEffect(() => {
    if (!showSettings) return;

    const handleClickOutside = (event: globalThis.MouseEvent): void => {
      const target = event.target as Node;
      if (settingsMenuRef.current?.contains(target)) return;
      if (settingsBtnRef.current?.contains(target)) return;
      setShowSettings(false);
      suppressNextVideoClickRef.current = true;
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSettings]);

  // Same click-outside pattern as the settings flyout above, for the captions source menu.
  useEffect(() => {
    if (!showCaptionsSourceMenu) return;

    const handleClickOutside = (event: globalThis.MouseEvent): void => {
      const target = event.target as Node;
      if (captionsMenuRef.current?.contains(target)) return;
      if (captionsBtnRef.current?.contains(target)) return;
      setShowCaptionsSourceMenu(false);
      suppressNextVideoClickRef.current = true;
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showCaptionsSourceMenu]);

  // Same click-outside pattern again, for the chapters menu.
  useEffect(() => {
    if (!showChaptersMenu) return;

    const handleClickOutside = (event: globalThis.MouseEvent): void => {
      const target = event.target as Node;
      if (chaptersMenuRef.current?.contains(target)) return;
      if (chaptersBtnRef.current?.contains(target)) return;
      setShowChaptersMenu(false);
      suppressNextVideoClickRef.current = true;
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showChaptersMenu]);

  // Same click-outside pattern again, for the skip-amount picker - plus Escape, since it has no
  // close button of its own.
  useEffect(() => {
    if (!showSkipTime) return;

    const handleClickOutside = (event: globalThis.MouseEvent): void => {
      if (skipControlsRef.current?.contains(event.target as Node)) return;
      setShowSkipTime(false);
      suppressNextVideoClickRef.current = true;
    };
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setShowSkipTime(false);
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [showSkipTime]);

  const handleAutoplay = (): void => {
    if (onAutoplayNextChange) {
      onAutoplayNextChange();
    } else {
      setLocalAutoPlay(!localAutoPlay);
    }
  };

  // Timeline and progress updates
  const updateTimeline = (): void => {
    if (isDraggingTimelineRef.current) {
      // Drag already owns the visual position (see updateTimelineVisual) - just keep the loop
      // alive so it resumes tracking playback the instant the drag ends, without needing to be
      // separately restarted from handleTimelineMouseDown.
      animationFrameRef.current = requestAnimationFrame(updateTimeline);
      return;
    }
    const video = videoRef.current;
    const edit = editTimelineRef.current;
    // Keep the 60 fps loop alive across an actual in-flight `video.load()` clip swap (where
    // `video.paused` briefly flips true while `loadPlayIntentRef.current === true`), but stop
    // immediately if `video` is truly paused with no clip swap in progress.
    if (video && (!video.paused || (edit && playIntentRef.current && loadPlayIntentRef.current === true))) {
      if (edit) {
        showEditTime(true);
        animationFrameRef.current = requestAnimationFrame(updateTimeline);
        return;
      }
      const progress: TimelineProgress | null = updateTimelineProgress(
        video, 
        timelineContainerRef.current
      );
      
      if (progress) {
        setCurrentTimeElement(progress.currentTime);
        setTotalTimeElement(progress.totalTime);
      }
      
      animationFrameRef.current = requestAnimationFrame(updateTimeline);
    }
  };

  // The edit's time while paused, too: a seek or clip switch lands without the playback loop above
  // running. Retries a few frames while the time can't be read yet (mid-switch).
  const editDuration = editTimeline?.duration;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (editDuration == null) {
      // Back to the file's own time (the timeline editor closed).
      const progress = updateTimelineProgress(video, timelineContainerRef.current);
      if (progress && Number.isFinite(video.duration)) {
        setCurrentTimeElement(progress.currentTime);
        setTotalTimeElement(progress.totalTime);
      }
      return;
    }
    if (editDuration === 0) {
      if (!video.paused) video.pause();
      setIsPlaying(false);
      setIsPaused(true);
      timelineContainerRef.current?.style.setProperty('--progress-position', '0');
      setCurrentTimeElement('0:00');
      setTotalTimeElement('0:00');
      return;
    }
    let raf = 0;
    let tries = 0;
    const refresh = () => {
      // Strictly paused-only: never overwrite the 60 fps smooth playback bar on mid-playback
      // `loadeddata` / `seeked` / `timeupdate` clip-swap events!
      if (
        !video.paused ||
        playIntentRef.current ||
        loadPlayIntentRef.current === true ||
        isDraggingTimelineRef.current
      ) {
        return;
      }
      cancelAnimationFrame(raf);
      tries = 0;
      const attempt = () => {
        if (
          !video.paused ||
          playIntentRef.current ||
          loadPlayIntentRef.current === true ||
          isDraggingTimelineRef.current
        ) {
          return;
        }
        if (!showEditTime(false) && ++tries < 30) raf = requestAnimationFrame(attempt);
      };
      attempt();
    };
    refresh();
    const events = ['seeked', 'loadeddata', 'timeupdate'] as const;
    events.forEach((e) => video.addEventListener(e, refresh));
    return () => {
      cancelAnimationFrame(raf);
      events.forEach((e) => video.removeEventListener(e, refresh));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editDuration]);

  // Effects
  useEffect(() => {
     if (mediaType !== 'video' && mediaType !== 'audio') return; // Skip video event listeners for images
    
    const video = videoRef.current;
    if (!video) return;

    const handlePlay = (): void => {
      playIntentRef.current = true;
      sharedPlayheadClock.onPlayResume();
      window.dispatchEvent(new Event('briefcast:transport-play-now'));
      // Sound routed through Web Audio (cleanup, mixer) is silent — and stalls <video> — while suspended.
      if (noiseCtxRef.current && noiseCtxRef.current.state !== 'running' && noiseCtxRef.current.state !== 'closed') {
        noiseCtxRef.current.resume().catch(() => {});
      }
      void resumeMixer();
      setIsPlaying(true);
      setIsPaused(false);
      startTransition(() => onPlayStateChangeRef.current?.(true));
      updateTimeline();
    };

    const handlePause = (): void => {
      // Suppress the synthetic `pause` event that HTML5 `video.load()` emits mid-playback during a
      // seamless cross-clip `loadSource(..., play = true)` swap; otherwise every clip cut fires
      // `briefcast:transport-pause-now`, which immediately kills ClipHandoffLayer's standby video,
      // resets CutSoundPlayer, and tears down playback sync!
      if (loadPlayIntentRef.current === true) return;
      playIntentRef.current = false;
      const edit = editTimelineRef.current;
      sharedPlayheadClock.onPause(edit ? edit.getTime() : null, edit?.duration ?? Number.POSITIVE_INFINITY);
      window.dispatchEvent(new Event('briefcast:transport-pause-now'));
      flushExactPauseFrame(video);
      setIsPlaying(false);
      setIsPaused(true);
      startTransition(() => onPlayStateChangeRef.current?.(false));
    };

    const handleVolumeChange = (): void => {
      // Routed into the mixer, what's heard is the element's (track) volume times the listening volume.
      setVolumeLevel(getVolumeLevel(video.volume * (mediaSourceRef.current ? volumeRef.current : 1), video.muted));
    };

    const handleEnded = (): void => {
      // In timeline editing mode, hitting the end of one clip's proxy file does NOT mean the
      // whole timeline ended — the timeline boundary loop advances to the next clip.
      if (editTimelineRef.current) return;
      playIntentRef.current = false;
      onEndedRef.current?.();
    };

    video.addEventListener('play', handlePlay);
    video.addEventListener('pause', handlePause);
    video.addEventListener('volumechange', handleVolumeChange);
    video.addEventListener('ended', handleEnded);

    // Set up keyboard shortcuts in CAPTURE phase so Spacebar pauses/plays immediately before any
    // focused toolbar button or panel can swallow or delay it.
    const keyboardHandler = createKeyboardHandler({
      togglePauseAndPlay: () => togglePauseAndPlayRef.current(),
      toggleFullScreenMode,
      toggleTheaterMode,
      toggleMiniPlayerMode,
      toggleMute,
      toggleCaptions,
      playbackSpeedIncrease,
      playbackSpeedReduce,
      seekBackward,
      seekForward,
      stepFrameBackward: () => stepFrame(-1),
      stepFrameForward: () => stepFrame(1),
      toggleShortcutsOverlay: () => setShowShortcutsOverlay((prev) => !prev),
      playPrevious: () => onPreviousRef.current?.(),
      playNext: () => onNextRef.current?.(),
      // Read live: the file (and whether it's a video) changes without this effect re-running.
      toggleEditor: () => onEditVideoRef.current?.(),
      quickStudyNote: () => smartActionsRef.current.quickStudyNote(),
      quickSnapSlide: () => smartActionsRef.current.quickSnapSlide(),
      quickAddChapter: () => smartActionsRef.current.quickAddChapter(),
      setLoopA: () => smartActionsRef.current.setLoopA(),
      setLoopB: () => smartActionsRef.current.setLoopB(),
      clearLoop: () => smartActionsRef.current.clearLoop(),
      seekPercent: (fraction: number) => smartActionsRef.current.seekPercent(fraction),
    } as KeyboardHandlerActions, {
      enableArrowSeek: mediaType !== 'audio',
      isEditingVideo: () => !!isEditingVideoRef.current,
    });

    document.addEventListener('keydown', keyboardHandler, true);

    return () => {
      video.removeEventListener('play', handlePlay);
      video.removeEventListener('pause', handlePause);
      video.removeEventListener('volumechange', handleVolumeChange);
      video.removeEventListener('ended', handleEnded);
      document.removeEventListener('keydown', keyboardHandler, true);

      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [mediaType]);

  // Unmount-only: cancels a throttled drag-seek that's still pending if the player goes away
  // mid-drag (window mousemove/mouseup listeners from handleTimelineMouseDown clean themselves
  // up on the next mouseup regardless, since they're plain closures, not refs).
  useEffect(() => {
    return () => {
      if (dragRafRef.current) {
        cancelAnimationFrame(dragRafRef.current);
      }
    };
  }, []);

  // Reports playback position as it advances, and once more on unmount/file-change — the latter
  // is what lets a caller (Dashboard, for audio) capture "wherever this track was" the moment the
  // user navigates away, even if they navigated mid-scrub between two timeupdate ticks.
  //
  // Through a ref, not as an effect dependency: callers pass a fresh inline function every render,
  // which used to re-run this effect on each one - and its cleanup's "report where we are" fired
  // with currentTime 0 while a file was still loading, which the resume store reads as "went back
  // to the start" and deletes the saved position before the player ever seeked to it. The unmount
  // report is also skipped until metadata has loaded, for the same reason.
  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;
  useEffect(() => {
    if (mediaType !== 'video' && mediaType !== 'audio') return;
    const video = videoRef.current;
    if (!video) return;

    const handleTimeUpdate = (): void => {
      if (video.readyState >= 1) onTimeUpdateRef.current?.(video.currentTime);
    };
    video.addEventListener('timeupdate', handleTimeUpdate);

    return () => {
      video.removeEventListener('timeupdate', handleTimeUpdate);
      if (video.readyState >= 1) onTimeUpdateRef.current?.(video.currentTime);
    };
  }, [mediaType]);

  // Icons components (could be moved to separate file)
  const MiniPlayerIcon: React.FC = () => (
    <svg viewBox="0 0 21 21" xmlns="http://www.w3.org/2000/svg" fill="#ffffff" stroke="#ffffff" strokeWidth="1.23">
      <g id="SVGRepo_bgCarrier" strokeWidth="0"></g>
      <g id="SVGRepo_tracerCarrier" strokeLinecap="round" strokeLinejoin="round"></g>
      <g id="SVGRepo_iconCarrier">
        <g fill="none" fillRule="evenodd" stroke="#ffffff" strokeLinecap="round" strokeLinejoin="round" transform="translate(3 4)">
          <path d="m2.5.5h10c1.1045695 0 2 .8954305 2 2v8c0 1.1045695-.8954305 2-2 2h-10c-1.1045695 0-2-.8954305-2-2v-8c0-1.1045695.8954305-2 2-2z"></path>
          <path d="m9.5 6.5h2c.5522847 0 1 .44771525 1 1v2c0 .5522847-.4477153 1-1 1h-2c-.55228475 0-1-.4477153-1-1v-2c0-.55228475.44771525-1 1-1z" fill="#000000"></path>
        </g>
      </g>
    </svg>
  );
  

  const VolumeLowIcon: React.FC = () => (
    <svg className="volume-low-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <g id="SVGRepo_bgCarrier" strokeWidth="0"></g>
      <g id="SVGRepo_tracerCarrier" strokeLinecap="round" strokeLinejoin="round"></g>
      <g id="SVGRepo_iconCarrier">
        <path d="M21.7803 3.53033C22.0732 3.23744 22.0732 2.76256 21.7803 2.46967C21.4874 2.17678 21.0126 2.17678 20.7197 2.46967L16.2705 6.91886C16.2246 6.39532 16.1646 5.93197 16.077 5.52977C15.9052 4.74135 15.6003 4.05581 14.9609 3.60646C14.7259 3.44128 14.4642 3.30809 14.1923 3.21531C13.3741 2.9361 12.5608 3.15928 11.7348 3.56055C10.9212 3.95576 9.93412 4.60663 8.70324 5.41822L8.43647 5.59411C7.98856 5.88944 7.83448 5.98815 7.67513 6.05848C7.50452 6.13378 7.3252 6.18757 7.14132 6.21862C6.96956 6.24762 6.7866 6.25003 6.25008 6.25003L6.08906 6.24998C4.87215 6.24933 4.02659 6.24889 3.27496 6.59664C2.58016 6.9181 1.91141 7.54732 1.54828 8.22128C1.15566 8.94996 1.10959 9.712 1.04409 10.7955L1.03618 10.926C1.01373 11.2943 1 11.6585 1 12C1 12.3416 1.01373 12.7058 1.03618 13.0741L1.04409 13.2045C1.10959 14.2881 1.15566 15.0501 1.54828 15.7788C1.91141 16.4527 2.58016 17.082 3.27496 17.4034C3.88551 17.6859 4.55803 17.7386 5.44121 17.7481L2.71967 20.4697C2.42678 20.7626 2.42678 21.2374 2.71967 21.5303C3.01256 21.8232 3.48744 21.8232 3.78033 21.5303L21.7803 3.53033Z" fill="#ffffff"></path>
        <g opacity="0.4">
          <path d="M16.2382 9.07225L7.61424 17.6963C8.00956 18.1712 9.02592 18.8138 9.33873 19.0002C10.3775 19.6809 11.2373 20.2249 11.9702 20.5491C12.7125 20.8775 13.4501 21.0381 14.1921 20.7849C14.464 20.6921 14.7257 20.5589 14.9607 20.3937C15.6668 19.8975 15.9657 19.1135 16.1276 18.2141C16.2868 17.3297 16.3412 16.1578 16.409 14.6979L16.4117 14.6404C16.4635 13.5254 16.4998 12.5522 16.4998 12.0002C16.4998 11.9729 16.5 11.9363 16.5002 11.8916C16.503 11.3245 16.5122 9.46272 16.2382 9.07225Z" fill="#ffffff"></path>
          <path d="M20.5143 6.31657C20.8918 6.14622 21.336 6.3142 21.5063 6.69176C21.9734 7.7269 22.4998 9.45974 22.4998 12.0002C22.4998 14.1917 22.108 15.783 21.6998 16.8444C21.496 17.3742 21.2892 17.7693 21.1273 18.0392C21.0464 18.174 20.9768 18.2774 20.9246 18.3505C20.8984 18.3871 20.8767 18.4161 20.86 18.4377C20.8516 18.4485 20.8446 18.4574 20.8389 18.4645L20.8314 18.4738L20.8284 18.4774L20.8271 18.4789C20.8271 18.4789 20.826 18.4803 20.2512 18.0013L20.826 18.4803C20.5608 18.7985 20.0879 18.8415 19.7697 18.5763C19.453 18.3124 19.4089 17.8428 19.6698 17.5246L19.6733 17.5202L19.6834 17.5068C19.6888 17.4996 19.6957 17.4902 19.704 17.4787C19.7337 17.437 19.7813 17.3669 19.8411 17.2674C19.9604 17.0685 20.1286 16.7512 20.2998 16.3059C20.6416 15.4173 20.9998 14.0086 20.9998 12.0002C20.9998 9.67383 20.5192 8.15116 20.1391 7.30865C19.9687 6.93109 20.1367 6.48692 20.5143 6.31657Z" fill="#ffffff"></path>
          <path d="M19.3006 9.84771C19.2164 9.44214 18.8194 9.18162 18.4138 9.26583C18.0082 9.35003 17.7477 9.74706 17.8319 10.1526C17.9204 10.5789 17.9998 11.1874 17.9998 12.0002C17.9998 12.99 17.882 13.6773 17.7733 14.1014C17.7189 14.3137 17.6665 14.461 17.6316 14.5482C17.6141 14.5918 17.601 14.6205 17.5941 14.6349L17.5891 14.6452C17.3953 15.0058 17.5266 15.4563 17.8856 15.6558C18.2477 15.8569 18.7043 15.7265 18.9054 15.3644L18.2509 15.0008C18.9054 15.3644 18.9061 15.3631 18.9061 15.3631L18.9069 15.3617L18.9086 15.3586L18.9124 15.3515L18.9221 15.3332C18.9293 15.3191 18.9382 15.3014 18.9484 15.2798C18.9689 15.2368 18.9949 15.1788 19.0243 15.1053C19.0831 14.9581 19.1557 14.7492 19.2263 14.4739C19.3676 13.923 19.4998 13.1103 19.4998 12.0002C19.4998 11.0891 19.4107 10.3782 19.3006 9.84771Z" fill="#ffffff"></path>
        </g>
      </g>
    </svg>
  );

  const VolumeHighIcon: React.FC = () => (
    <svg className="volume-high-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <g id="SVGRepo_bgCarrier" stroke-width="0"></g>
      <g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g>
      <g id="SVGRepo_iconCarrier">
        <path fill="#ffffff" d="M2.00299 11.7155C2.04033 9.87326 2.059 8.95215 2.67093 8.16363C2.78262 8.0197 2.9465 7.8487 3.08385 7.73274C3.83639 7.09741 4.82995 7.09741 6.81706 7.09741C7.527 7.09741 7.88197 7.09741 8.22035 7.00452C8.29067 6.98522 8.36024 6.96296 8.4289 6.93781C8.75936 6.81674 9.05574 6.60837 9.64851 6.19161C11.9872 4.54738 13.1565 3.72527 14.138 4.08241C14.3261 4.15088 14.5083 4.24972 14.671 4.37162C15.5194 5.00744 15.5839 6.48675 15.7128 9.44537C15.7606 10.5409 15.7931 11.4785 15.7931 12C15.7931 12.5215 15.7606 13.4591 15.7128 14.5546C15.5839 17.5132 15.5194 18.9926 14.671 19.6284C14.5083 19.7503 14.3261 19.8491 14.138 19.9176C13.1565 20.2747 11.9872 19.4526 9.64851 17.8084C9.05574 17.3916 8.75936 17.1833 8.4289 17.0622C8.36024 17.037 8.29067 17.0148 8.22035 16.9955C7.88197 16.9026 7.527 16.9026 6.81706 16.9026C4.82995 16.9026 3.83639 16.9026 3.08385 16.2673C2.9465 16.1513 2.78262 15.9803 2.67093 15.8364C2.059 15.0478 2.04033 14.1267 2.00299 12.2845C2.00103 12.1878 2 12.0928 2 12C2 11.9072 2.00103 11.8122 2.00299 11.7155Z"></path>
        <path fill="#ffffff" fill-rule="evenodd" clip-rule="evenodd" d="M19.4895 5.55219C19.7821 5.29218 20.217 5.33434 20.4608 5.64635L19.931 6.11713C20.4608 5.64635 20.4606 5.64602 20.4608 5.64635L20.4619 5.6477L20.4631 5.64921L20.4658 5.65275L20.4727 5.66184C20.4779 5.6688 20.4844 5.67756 20.4921 5.68814C20.5075 5.70929 20.5275 5.73772 20.5515 5.77358C20.5995 5.84529 20.6635 5.94667 20.7379 6.07889C20.8868 6.34345 21.077 6.73092 21.2644 7.25038C21.6397 8.29107 22 9.85136 22 12.0002C22 14.1491 21.6397 15.7094 21.2644 16.7501C21.077 17.2695 20.8868 17.657 20.7379 17.9216C20.6635 18.0538 20.5995 18.1552 20.5515 18.2269C20.5275 18.2627 20.5075 18.2912 20.4921 18.3123C20.4844 18.3229 20.4779 18.3317 20.4727 18.3386L20.4658 18.3477L20.4631 18.3513L20.4619 18.3528C20.4616 18.3531 20.4608 18.3541 19.931 17.8833L20.4608 18.3541C20.217 18.6661 19.7821 18.7083 19.4895 18.4483C19.1983 18.1895 19.1578 17.729 19.3977 17.417C19.3983 17.4163 19.3994 17.4148 19.4009 17.4127C19.4058 17.406 19.4154 17.3925 19.4291 17.372C19.4565 17.3311 19.5003 17.2625 19.5552 17.1649C19.6649 16.9698 19.8195 16.6587 19.977 16.2221C20.2913 15.3508 20.6207 13.9695 20.6207 12.0002C20.6207 10.0309 20.2913 8.64968 19.977 7.77836C19.8195 7.34181 19.6649 7.03066 19.5552 6.8356C19.5003 6.73802 19.4565 6.66934 19.4291 6.62845C19.4154 6.608 19.4058 6.59449 19.4009 6.58778C19.3994 6.58561 19.3983 6.58416 19.3977 6.5834C19.3977 6.5834 19.3977 6.58341 19.3977 6.5834"></path>
        <path fill="#ffffff" fill-rule="evenodd" clip-rule="evenodd" d="M17.7571 8.41595C18.0901 8.21871 18.51 8.34663 18.6949 8.70166L18.0921 9.0588C18.6949 8.70166 18.6948 8.70134 18.6949 8.70166L18.6956 8.70295L18.6963 8.70432L18.6978 8.7073L18.7014 8.71428L18.7102 8.73227C18.7169 8.74607 18.7251 8.76348 18.7345 8.78457C18.7533 8.82676 18.7772 8.88363 18.8042 8.95574C18.8584 9.10004 18.9251 9.3049 18.99 9.57476C19.1199 10.115 19.2415 10.9119 19.2415 12.0003C19.2415 13.0888 19.1199 13.8857 18.99 14.4259C18.9251 14.6958 18.8584 14.9007 18.8042 15.045C18.7772 15.1171 18.7533 15.1739 18.7345 15.2161C18.7251 15.2372 18.7169 15.2546 18.7102 15.2684L18.7014 15.2864L18.6978 15.2934L18.6963 15.2964L18.6956 15.2978C18.6954 15.2981 18.6949 15.299 18.0921 14.9419L18.6949 15.299C18.51 15.6541 18.0901 15.782 17.7571 15.5847C17.427 15.3892 17.3063 14.9474 17.4846 14.5938L17.4892 14.5838C17.4955 14.5697 17.5075 14.5415 17.5236 14.4987C17.5557 14.4132 17.6039 14.2688 17.6539 14.0606C17.7539 13.6448 17.8622 12.9709 17.8622 12.0003C17.8622 11.0298 17.7539 10.3559 17.6539 9.94007C17.6039 9.73193 17.5557 9.58748 17.5236 9.50197C17.5075 9.45918 17.4955 9.43102 17.4892 9.41691L17.4846 9.40687C17.3063 9.05332 17.427 8.61152 17.7571 8.41595Z"></path>
      </g>
    </svg>
    
  );

  const VolumeMutedIcon: React.FC = () => (
    <svg className="volume-muted-icon" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <g id="SVGRepo_bgCarrier" stroke-width="0"></g>
      <g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round"></g>
      <g id="SVGRepo_iconCarrier">
        <path d="M22.5314 13.4197L21.0814 11.9697L22.4814 10.5697C22.7714 10.2797 22.7714 9.79969 22.4814 9.50969C22.1914 9.21969 21.7114 9.21969 21.4214 9.50969L20.0214 10.9097L18.5714 9.45969C18.2814 9.16969 17.8014 9.16969 17.5114 9.45969C17.2214 9.74969 17.2214 10.2297 17.5114 10.5197L18.9614 11.9697L17.4714 13.4597C17.1814 13.7497 17.1814 14.2297 17.4714 14.5197C17.6214 14.6697 17.8114 14.7397 18.0014 14.7397C18.1914 14.7397 18.3814 14.6697 18.5314 14.5197L20.0214 13.0297L21.4714 14.4797C21.6214 14.6297 21.8114 14.6997 22.0014 14.6997C22.1914 14.6997 22.3814 14.6297 22.5314 14.4797C22.8214 14.1897 22.8214 13.7197 22.5314 13.4197Z" fill="#ffffff"></path>
        <path d="M14.02 3.78168C12.9 3.16168 11.47 3.32168 10.01 4.23168L7.09 6.06168C6.89 6.18168 6.66 6.25168 6.43 6.25168H5.5H5C2.58 6.25168 1.25 7.58168 1.25 10.0017V14.0017C1.25 16.4217 2.58 17.7517 5 17.7517H5.5H6.43C6.66 17.7517 6.89 17.8217 7.09 17.9417L10.01 19.7717C10.89 20.3217 11.75 20.5917 12.55 20.5917C13.07 20.5917 13.57 20.4717 14.02 20.2217C15.13 19.6017 15.75 18.3117 15.75 16.5917V7.41168C15.75 5.69168 15.13 4.40168 14.02 3.78168Z" fill="#ffffff"></path>
      </g>
    </svg>
  );

  const renderVolumeIcon = (): React.JSX.Element => {
    switch (volumeLevel) {
      case 'low':
        return <VolumeLowIcon />;
      case 'high':
        return <VolumeHighIcon />;
      case 'muted':
      default:
        return <VolumeMutedIcon />;
    }
  };

  return (

   <div 
		onMouseMove={show}
		onMouseLeave={hide}
		onTouchStart={show}
		onTouchMove={show}
		// h-full of the pane it's given (not h-screen) with the bottom --docker-height reserved:
		// BottomDocker is a fixed overlay, so the player sizes itself to just the strip visible
		// above it - the <video> letterboxes into that and the controls sit at its bottom edge,
		// never under the docker or past the window (a full-window box below the "Back" row
		// overflowed the pane and scrolled the whole page).
		className="flex flex-row relative w-full h-full pb-[var(--docker-height,64px)]">

		{showAlert && (
			<Alert
			title={alertTitle}
			message={alertMessage}
			labelBg="red"
			buttonLabel='Try again'
			onClose={() => setShowAlert(false)}
			/>
		)}

		{showShortcutsOverlay && (
			<div
				className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50"
				onMouseDown={(e) => {
					if (e.target === e.currentTarget) setShowShortcutsOverlay(false);
				}}
			>
				<div className="w-[420px] max-h-[80vh] overflow-y-auto rounded-xl bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-100 shadow-2xl p-5">
					<div className="flex items-center justify-between mb-3">
						<h2 className="text-sm font-semibold">Keyboard shortcuts</h2>
						<button
							className="p-1 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
							onClick={() => setShowShortcutsOverlay(false)}
							title="Close"
						>
							<IoClose size={18} />
						</button>
					</div>
					<div className="flex flex-col gap-3 text-sm">
						{[
							{ title: 'Playback', rows: [['Space / K', 'Play / pause'], ['J / L', 'Slow down / speed up'], ['← / →', 'Seek 5s back / forward'], ['0 – 9', 'Jump to 0% – 90%'], [', / .', 'Previous / next frame'], ['Shift+P / Shift+N', 'Previous / next file']] },
							{ title: 'Study & Smart Player', rows: [['N', 'Open Study Mode & jot a note'], ['S', 'Snap current slide into Study Notes'], ['B', 'Add chapter bookmark here'], ['[ / ]', 'Set A–B study loop start / end'], ['\\', 'Clear A–B study loop']] },
							...(onEditVideo ? [{ title: 'Editing', rows: [['E', isEditingVideo ? 'Close the editor' : 'Open the editor']] }] : []),
							{ title: 'Volume', rows: [['M', 'Mute / unmute']] },
							{ title: 'Display', rows: [['F', 'Fullscreen'], ['T', 'Theater mode'], ['I', 'Picture in picture']] },
							{ title: 'Captions', rows: [['C', 'Toggle captions']] },
							{ title: 'Help', rows: [['?', 'Show / hide this overlay']] },
						].map((group) => (
							<div key={group.title}>
								<h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mb-1.5">{group.title}</h3>
								<div className="flex flex-col gap-1.5">
									{group.rows.map(([keys, description]) => (
										<div key={keys} className="flex items-center justify-between gap-4">
											<span className="text-neutral-600 dark:text-neutral-300">{description}</span>
											<kbd className="shrink-0 px-2 py-1 rounded-md text-xs font-mono bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300">
												{keys}
											</kbd>
										</div>
									))}
								</div>
							</div>
						))}
					</div>
				</div>
			</div>
		)}
      
    	<div
        	className={`w-full h-full video-container ${!isPlaying ? 'paused' : ''} ${captionsVisible ? 'captions' : ''} ${visible ? 'controls-visible' : ''} ${reserveControls ? 'editing' : ''} bg-black rounded-none`}
			ref={videoContainerRef}
			// --player-h (live container height, from the ResizeObserver below) caps the control bar's
			// flyout menus in player.css so a short player scrolls them instead of clipping their top.
			style={{ opacity: videoOpacity, ...(containerSize ? { '--player-h': `${containerSize.height}px` } : {}), ...(reserveControls ? { paddingBottom: controlsBarHeight } : {}) } as React.CSSProperties}
			data-volume-level={volumeLevel}>
			{(mediaType === 'video' || mediaType === 'audio') && (
				<div>
					<div ref={controlsBarRef} className="video-controls-container pt-1 pb-1 place-items-center">
					<div
						className="timeline-container"
						id="timelineContainer"
						ref={timelineContainerRef}
						onPointerDown={handleTimelinePointerDown}
						onPointerMove={handleTimelineHover}
						onPointerLeave={() => { setHoveredChapter(null); setHoveredNote(null); setAudioHoverTimeLabel(null); }}
					>
						<div className="timeline">
						{mediaType === 'audio' && <canvas ref={waveformCanvasRef} className="audio-waveform-canvas" />}
						{/* Show thumbnail sprite with bottom time badge when available, or a sleek floating
						    timestamp pill whenever no thumbnail is shown (edit timelines, photo montages,
						    audio files, or while a video sprite is still generating). */}
						{mediaType === 'video' && scrubSprite && !editTimeline ? (
						<div className="preview-img-wrap" ref={previewWrapRef}>
							{audioHoverTimeLabel && (
								<span className="preview-thumb-time">{audioHoverTimeLabel}</span>
							)}
						</div>
						) : audioHoverTimeLabel ? (
						<div className="scrub-time-pill" aria-hidden="true">
							{audioHoverTimeLabel}
						</div>
						) : null}
						<div className="thumb-indicator"></div>
						{videoRef.current && Number.isFinite(videoRef.current.duration) && videoRef.current.duration > 0 && (() => {
							const duration = editTimeline?.duration ?? videoRef.current!.duration;
							if (abLoop.start !== null && abLoop.end !== null && abLoop.end > abLoop.start) {
								const leftPct = Math.max(0, Math.min(100, (abLoop.start / duration) * 100));
								const widthPct = Math.max(0.5, Math.min(100 - leftPct, ((abLoop.end - abLoop.start) / duration) * 100));
								return <div className="ab-loop-range" style={{ left: `${leftPct}%`, width: `${widthPct}%` }} />;
							}
							if (abLoop.start !== null) {
								return <div className="ab-loop-pin" style={{ left: `${Math.max(0, Math.min(100, (abLoop.start / duration) * 100))}%` }} />;
							}
							return null;
						})()}
						{(hoveredNote || hoveredChapter) && videoRef.current && Number.isFinite(videoRef.current.duration) && (() => {
							const duration = editTimeline?.duration ?? videoRef.current!.duration;
							if (hoveredNote) {
								const preview = hoveredNote.text.trim() || (hoveredNote.snapshotDataUrl ? 'Captured slide' : 'Study note');
								const clipped = preview.length > 44 ? `${preview.slice(0, 44)}…` : preview;
								return (
									<div
										className="chapter-tooltip"
										style={{ left: `${(hoveredNote.time / duration) * 100}%` }}
									>
										{`${formatChapterTime(hoveredNote.time)} · ${clipped}`}
									</div>
								);
							}
							if (hoveredChapter) {
								return (
									<div
										className="chapter-tooltip"
										style={{ left: `${(hoveredChapter.time / duration) * 100}%` }}
									>
										{hoveredChapter.label === formatChapterTime(hoveredChapter.time)
											? hoveredChapter.label
											: `${formatChapterTime(hoveredChapter.time)} — ${hoveredChapter.label}`}
									</div>
								);
							}
							return null;
						})()}
						{videoRef.current && Number.isFinite(videoRef.current.duration) && (() => {
							// At most one tick per 0.75% of the bar - closer ones would merge into a
							// solid white strip over the progress.
							const duration = editTimeline?.duration ?? videoRef.current!.duration;
							let lastPct = -Infinity;
							return chapters.map((chapter) => {
								const pct = (chapter.time / duration) * 100;
								if (pct - lastPct < 0.75) return null;
								lastPct = pct;
								return <div key={chapter.id} className="chapter-tick" style={{ left: `${pct}%` }} title={chapter.label} />;
							});
						})()}
						{videoRef.current && Number.isFinite(videoRef.current.duration) && studyNotes.length > 0 && (() => {
							const duration = editTimeline?.duration ?? videoRef.current!.duration;
							return studyNotes.map((note) => {
								const pct = Math.max(0, Math.min(100, (note.time / duration) * 100));
								return <div key={note.id} className="note-marker" style={{ left: `${pct}%` }} />;
							});
						})()}
						</div>
					</div>
					
					{/* [leading | centred cluster | spacer]: the two flex-1 sides keep the playback cluster
					    centred, and the leading side (Dashboard's "Back to …" + Linked items + Watch-mode
					    Study / Doc pills) keeps player transport controls uncluttered. */}
					<div className="controls flex flex-row items-center">
						<div className="ctl-side ctl-leading">
							{controlsLeading}
							{mediaType === 'video' && !isEditingVideo && filePath && (
								<div className="flex items-center gap-1.5 ml-1 pl-2 border-l border-white/15 shrink-0">
									{onSidebarPanelChange && (
										<button
											type="button"
											onClick={() => setSidebarPanel((prev) => (prev === 'study' ? null : 'study'))}
											title="Study Mode — timestamped notes, slide snaps & A–B loop (N)"
											className={`ctl-action-pill ${sidebarPanel === 'study' ? 'ctl-action-pill-study' : ''}`}
										>
											<IoSchoolOutline size={13} />
											<span className="@max-[760px]/player:hidden">Study</span>
											{studyNotes.length > 0 && (
												<span className="px-1 rounded-full text-[9.5px] tabular-nums bg-emerald-500/30 text-emerald-200">
													{studyNotes.length}
												</span>
											)}
										</button>
									)}
									<button
										type="button"
										onClick={() => setShowVideoToDocModal(true)}
										title="Turn this video into a structured Briefcast Doc (notes, chapters, transcript & screenshots)"
										className="ctl-action-pill"
									>
										<IoDocumentTextOutline size={13} />
										<span className="@max-[860px]/player:hidden">Doc</span>
									</button>
								</div>
							)}
						</div>
						<div className="ctl-cluster">
						<div className='flex gap-5'>
						{onPrevious && !isEditingVideo && (
							<button className="w-7" onClick={onPrevious} data-tip={`Previous ${mediaType === 'audio' ? 'track' : 'video'}`} data-tip-kbd="Shift+P" aria-label="Previous">
								<IoPlaySkipBack className='text-2xl' />
							</button>
						)}
						<button className="play-pause-btn" onClick={togglePauseAndPlay} title={isPlaying ? 'Pause (k)' : 'Play (k)'}>
							{isPlaying ? <IoPause className='text-3xl' /> : <IoPlay className='text-3xl' />}
						</button>
						{onNext && !isEditingVideo && (
							<button className="w-7" onClick={onNext} data-tip={`Next ${mediaType === 'audio' ? 'track' : 'video'}`} data-tip-kbd="Shift+N" aria-label="Next">
								<IoPlaySkipForward className='text-2xl' />
							</button>
						)}

						<div className="volume-container">
							<button className="mute-btn z-20 w-7" onClick={toggleMute} title="Mute (m)">
							{renderVolumeIcon()}
							</button>
							<input 
							className="volume-slider" 
							type="range" 
							min="0" 
							max="1" 
							value={volume} 
							step="any"
							onChange={handleVolumeChange}
							aria-orientation='vertical' 
							/>
						</div>

						<div className="duration-container">
							{src && (
							<>
								<div className="current-time">{currentTimeElement}</div>
								/
								<div className="total-time">{totalTimeElement}</div>
							</>
							)}
						</div>
						</div>
						
						{!isEditingVideo && (
						<div className="ctl-skip flex flex-col place-items-center items-center">
						<div ref={skipControlsRef} className='relative flex gap-4'>
							<button
							className='flex justify-center place-items-center'
							onClick={handleBackwardSkipTime}
							onDoubleClick={handleForwardSkip}
							title={`Back ${currentSkipTime}s (double-click to change)`}
							>
							<RxDoubleArrowLeft className={`text-[20px]`} />
							<span className='text-[10px]'>{currentSkipTime}</span>
							</button>

							<button
							className='flex justify-center place-items-center'
							onClick={handleForwardSkipTime}
							onDoubleClick={handleForwardSkip}
							title={`Forward ${currentSkipTime}s (double-click to change)`}
							>
							<span className='text-[10px]'>{currentSkipTime}</span>
							<RxDoubleArrowRight className={`text-[20px]`} />
							</button>

							{showSkipTime && (
							<Dropdown value={currentSkipTime} onCallback={selectSkipTiming} />
							)}
						</div>
						</div>
						)}

						<div className='flex gap-5'>
						<div className='place-items-center flex'>
							<button className="playback-reduce" onClick={playbackSpeedReduce} title="Slow down (j)">
							<IoIosArrowBack className='text-2xl' />
							</button>

							<button className="speed-btn wide-btn" onClick={playbackSpeedNormal} title="Reset speed to 1x">
							{currentPlaySpeed}
							</button>

							<button className="playback-increase" onClick={playbackSpeedIncrease} title="Speed up (l)">
							<IoIosArrowForward className='text-2xl' />
							</button>
						</div>

						{!isEditingVideo && (
						<button
						className="autoplay-btn w-7"
						onClick={handleAutoplay}
						title={isAutoPlay ? 'Autoplay next is on' : 'Autoplay next is off'}
						aria-pressed={isAutoPlay}
						>
							{/* A "skip forward" glyph reads as "advance to next" - unlike the filled-circle
							    IoPlayCircle this replaces, it can't be mistaken for a record/live indicator
							    (the actual record button, elsewhere in this app, is also a filled circle). */}
							{isAutoPlay
							? <IoPlaySkipForward className='w-[100%] text-2xl text-red-500' />
							: <IoPlaySkipForwardOutline className='w-[100%] text-2xl text-white' />}
						</button>
						)}

						{!isEditingVideo && (
						<button
						className="loop-btn w-7"
						onClick={toggleLoop}
						title={isLoopEnabled ? 'Loop is on' : 'Loop is off'}
						aria-pressed={isLoopEnabled}
						>
							{isLoopEnabled
							? <IoRepeat className='w-[100%] text-2xl text-red-500' />
							: <IoRepeatOutline className='w-[100%] text-2xl text-white' />}
						</button>
						)}

						{!isEditingVideo && (
						<div className="relative">
							<button
								ref={chaptersBtnRef}
								className="chapters-btn w-7"
								onClick={() =>
									onSidebarPanelChange
										? setSidebarPanel((prev) => (prev === 'chapters' ? null : 'chapters'))
										: setShowChaptersMenu((prev) => !prev)
								}
								title={chapters.length > 0 ? `${chapters.length} chapter${chapters.length === 1 ? '' : 's'}` : 'Chapters'}
							>
								{chapters.length > 0
								? <IoBookmark className='w-[100%] text-2xl text-red-500' />
								: <IoBookmarkOutline className='w-[100%] text-2xl text-white' />}
							</button>

							{showChaptersMenu && (() => {
								const now = editTimeline ? chapterClock : videoRef.current?.currentTime ?? 0;
								const activeChapterId = [...chapters].reverse().find((c) => c.time <= now + 0.05)?.id;
								return (
									<div
										ref={chaptersMenuRef}
										className="origin-bottom-right absolute bottom-full right-0 mb-2 settings-menu chapters-menu rounded-lg shadow-xl bg-white dark:bg-neutral-800 text-gray-800 dark:text-neutral-100 ring-1 ring-black/5 dark:ring-white/10 z-50"
									>
										<div className="settings-menu-header flex items-center justify-between">
											<span>Chapters</span>
											{chapters.length > 0 && <span className="normal-case tracking-normal font-normal">{chapters.length}</span>}
										</div>
										{chapters.length > 0 ? (
											<div className="chapters-list">
												{chapters.map((chapter, i) => {
													const untitled = chapter.label === formatChapterTime(chapter.time);
													return (
														<div key={chapter.id} className={`chapter-row ${chapter.id === activeChapterId ? 'chapter-row-active' : ''}`}>
															<button
																className="chapter-time"
																onClick={() => seekToChapter(chapter.time)}
																title="Jump to this chapter"
															>
																{formatChapterTime(chapter.time)}
															</button>
															<input
																className="chapter-label"
																value={untitled ? '' : chapter.label}
																placeholder={`Chapter ${i + 1}`}
																onChange={(e) => renameChapter(chapter.id, e.target.value || formatChapterTime(chapter.time))}
																onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
															/>
															<button
																className="chapter-delete"
																onClick={() => deleteChapter(chapter.id)}
																title="Delete chapter"
															>
																<IoTrashOutline size={14} />
															</button>
														</div>
													);
												})}
											</div>
										) : (
											<div className="chapters-empty">No chapters yet. Mark moments to jump between them.</div>
										)}
										<div className="settings-divider" />
										<button className="settings-row" onClick={addChapterAtCurrentTime}>
											<span className="settings-row-label">
												<IoAddCircleOutline />
												Add chapter here
											</span>
											<span className="settings-row-value tabular-nums">{currentTimeElement}</span>
										</button>
										{!editTimeline && (
										<button
											className="settings-row"
											onClick={() => void detectChaptersFromSilence()}
											disabled={isDetectingChapters}
										>
											<span className="settings-row-label">
												<IoSparklesOutline />
												{isDetectingChapters ? 'Detecting…' : 'Detect from silence'}
											</span>
											<span className="settings-row-value">Auto</span>
										</button>
										)}
									</div>
								);
							})()}
						</div>
						)}

						<div className="relative">
							<button
								ref={captionsBtnRef}
								className="captions-btn w-7"
								onClick={toggleCaptions}
								disabled={isGeneratingCaptions}
								title={
									isGeneratingCaptions
										? isDownloadingSpeechModel
											? `Downloading the speech-to-text model (one time only)… ${Math.round(captionsGenerationProgress ?? 0)}%`
											: `Generating captions from audio… ${Math.round(captionsGenerationProgress ?? 0)}% (can take a while on a long recording)`
										: !captionsUrl
										? 'Add captions (load a file, or generate from audio)'
										: captionsVisible
										? 'Captions on (click to hide)'
										: 'Captions off (click to show)'
								}
							>
								{isGeneratingCaptions ? (
									<div className="flex flex-col items-center gap-0.5">
										<div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
										<span className="text-[9px] leading-none tabular-nums text-white/80">{Math.round(captionsGenerationProgress ?? 0)}%</span>
									</div>
								) : (
									<FaClosedCaptioning className={`w-[100%] text-2xl ${captionsVisible ? 'text-red-500' : 'text-white'} ${captionsUrl ? '' : 'opacity-50'}`} />
								)}
							</button>

							{showCaptionsSourceMenu && (
								<div
									ref={captionsMenuRef}
									className="origin-bottom-right absolute bottom-full right-0 mb-2 settings-menu rounded-lg shadow-xl bg-white dark:bg-neutral-800 text-gray-800 dark:text-neutral-100 ring-1 ring-black/5 dark:ring-white/10 z-50"
								>
									<div className="settings-menu-header">Add captions</div>
									<button className="settings-row" onClick={() => void pickCaptionsFile()}>
										<span className="settings-row-label">
											<IoDocumentTextOutline />
											Load caption file…
										</span>
										<span className="settings-row-value">.vtt / .srt</span>
									</button>
									<div className="settings-divider" />
									<div className="settings-row">
										<span className="settings-row-label">
											<IoLanguageOutline />
											Language
										</span>
										<select
											className="settings-select"
											value={captionsLanguage}
											onChange={(e) => handleCaptionsLanguageChange(e.target.value)}
										>
											{CAPTIONS_LANGUAGE_OPTIONS.map(([code, name]) => (
												<option key={code} value={code}>{name}</option>
											))}
										</select>
									</div>
									<button className="settings-row" onClick={() => void generateCaptionsFromAudio()}>
										<span className="settings-row-label">
											<IoMicOutline />
											Generate from audio
										</span>
										<span className="settings-row-value">Offline</span>
									</button>
								</div>
							)}

							{captionsGenerationError && (
								<div className="absolute bottom-full right-0 mb-1 w-64 rounded-md px-3 py-2 text-xs text-white bg-red-600 shadow-lg">
									{captionsGenerationError}
								</div>
							)}
						</div>

						<button ref={settingsBtnRef} className="settings-btn w-7" onClick={toggleSettings} title="Settings">
							<FaCog className='w-[100%] text-2xl' />
						</button>

						{showSettings && (
							<div ref={settingsMenuRef} className="contents">
							<PlaytimeSettings
							onAutoplayChange={handleAutoplay}
							isAutoplay={isAutoPlay}
							playbackSpeed={currentPlaySpeed}
							onPlaybackSpeedChange={(speed: string) => {
								if (videoRef.current) {
								videoRef.current.playbackRate = parseFloat(speed);
								setCurrentPlaySpeed(`${speed}x`);
								}
							}}
							opacity={videoOpacity}
							onOpacityChange={setVideoOpacity}
							autoDetectCaptions={autoDetectCaptions}
							onAutoDetectCaptionsChange={toggleAutoDetectCaptions}
							hasCaptions={!!captionsUrl}
							captionsVisible={captionsVisible}
							onCaptionsVisibleChange={() => setCaptionsVisible((prev) => !prev)}
							onShowCaptionsInSidebar={
								onSidebarPanelChange
									? () => {
											setShowSettings(false);
											setSidebarPanel('captions');
										}
									: undefined
							}
							generatedCaptionsLanguage={generatedCaptionsLanguage}
							onLoadCaptionsFile={() => { setShowSettings(false); void pickCaptionsFile(); }}
							onGenerateCaptions={() => { setShowSettings(false); void generateCaptionsFromAudio(); }}
							isGeneratingCaptions={isGeneratingCaptions}
							captionsGenerationProgress={captionsGenerationProgress}
							isDownloadingSpeechModel={isDownloadingSpeechModel}
							captionsLanguage={captionsLanguage}
							onCaptionsLanguageChange={handleCaptionsLanguageChange}
							onSetThumbnail={() => { setShowSettings(false); openThumbnailPicker(); }}
							thumbnailStatus={thumbnailStatus}
							noise={playerNoise}
							noiseStatus={noiseStatus}
							onNoiseChange={setPlayerNoise}
							onEditVideo={onEditVideo && !isEditingVideo ? () => { setShowSettings(false); onEditVideo(); } : undefined}
							isEditingVideo={isEditingVideo}
							/>
							</div>
						)}

						{!isEditingVideo && (
						<button className="mini-player-btn w-7" onClick={toggleMiniPlayerMode} title="Picture in picture (i)">
							<MiniPlayerIcon />
						</button>
						)}

						<button className="full-screen-btn w-7" onClick={toggleFullScreenMode} title={isFullscreen ? 'Exit fullscreen (f)' : 'Fullscreen (f)'}>
							{isFullscreen ? <BsFullscreenExit className='text-2xl' /> : <BsFullscreen className='text-2xl' />}
						</button>
						</div>
						</div>
						<div className="ctl-side" />
					</div>
					</div>
				</div>
			)}

			{
				<>
					{frameBackground === 'blur' && frameRect && (
						<div className="absolute pointer-events-none overflow-hidden" style={{ left: frameRect.left, top: frameRect.top, width: frameRect.width, height: frameRect.height }}>
							<div ref={blurInnerRef} className="absolute inset-0">
								<BlurBackdrop videoRef={videoRef} canvasRef={blurCanvasRef} width={frameRect.width} height={frameRect.height} onReady={applyCropAndKenBurns} />
							</div>
						</div>
					)}
					<video
						ref={videoRef}
						// Over the Blur background (positioned, so it paints after it).
						style={
							frameBackground === 'blur' || (isEditingVideo && videoTrackHidden)
								? {
										...(frameBackground === 'blur' ? { position: 'relative' as const } : {}),
										...(isEditingVideo && videoTrackHidden ? { opacity: 0 } : {}),
									}
								: undefined
						}
						loop={loop || isLoopEnabled}
						crossOrigin="anonymous"
						onClick={handleVideoClick}
						onError={handleVideoError}
						onLoadedMetadata={() => {
							if (videoRef.current) {
							if (editTimelineRef.current) {
								setTotalTimeElement(formatDuration(editTimelineRef.current.duration));
								if (editTimelineRef.current.duration <= 0) {
									setCurrentTimeElement('0:00');
									timelineContainerRef.current?.style.setProperty('--progress-position', '0');
									if (!videoRef.current.paused) videoRef.current.pause();
									setIsPlaying(false);
									setIsPaused(true);
								}
							} else {
								setTotalTimeElement(formatDuration(videoRef.current.duration));
							}
							// Restore initial watch-mode resume position ONCE (never during timeline clip swaps,
							// which otherwise sought every newly loaded 0.13s photo proxy past its end!).
							const resumeAt = initialTimeRef.current;
							const isTimelineClipSwap = editTimelineRef.current != null || loadPlayIntentRef.current !== null;
							if (!isTimelineClipSwap && resumeAt && Number.isFinite(resumeAt) && resumeAt > 0 && resumeAt < videoRef.current.duration) {
								initialTimeRef.current = 0;
								videoRef.current.currentTime = resumeAt;
							}
							setVideoIntrinsicSize({ width: videoRef.current.videoWidth, height: videoRef.current.videoHeight });
							// Sound but no picture (HEVC .MOV) never fires "error" - treat it as one.
							if (isPictureless(videoRef.current)) void handleVideoError();
							}
						}}
					>
						{captionsUrl && (
							<track
								kind="captions"
								src={captionsUrl}
								label="English"
								srcLang="en"
							/>
						)}
					</video>
					{/* WebGL color-grade & cinema relighting layer. */}
					{!(isEditingVideo && videoTrackHidden) && (
						<GradeCanvas
							videoRef={videoRef}
							lut={gradeLut}
							grade={activeClipEffects?.grade}
							resolutionScale={playbackResolution === 'quarter' ? 0.25 : playbackResolution === 'half' ? 0.5 : 1}
						/>
					)}
					{isEditingVideo && videoTrackHidden && (
						<div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 pointer-events-none px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-medium backdrop-blur-sm">
							Video track hidden
						</div>
					)}
					{captionsVisible && playerCaptionLines.length > 0 && frameRect ? (
						<div
							className="absolute pointer-events-none"
							style={{ left: frameRect.left, top: frameRect.top, width: frameRect.width, height: frameRect.height, zIndex: 90 }}
							aria-live="polite"
						>
							<CaptionOverlayLayer
								frameRect={frameRect}
								lines={playerCaptionLines}
								settings={{ ...playerCaptionSettings, enabled: true }}
								currentOutputTime={playbackClock}
								isPlaying={isPlaying}
								clipSpeed={1}
							/>
						</div>
					) : (
						captionsVisible &&
						activeCaptionText && (
							<div className="caption-overlay" aria-live="polite">
								<span className="caption-text">{activeCaptionText}</span>
							</div>
						)
					)}
					{toolPanelHost &&
						sidebarPanel === 'captions' &&
						createPortal(
							<PlayerCaptionsPanel
								hasCaptions={!!captionsUrl}
								visible={captionsVisible}
								onVisibleChange={setCaptionsVisible}
								settings={playerCaptionSettings}
								onUpdateSettings={updatePlayerCaptionSettings}
								lines={playerCaptionLines}
								currentTime={playbackClock}
								onSeek={(t) => {
									if (videoRef.current) videoRef.current.currentTime = t;
								}}
								exportBaseName={(filePath?.split(/[\\/]/).pop() ?? 'video').replace(/\.[^.]+$/, '')}
								onLoadFile={() => void pickCaptionsFile()}
								onGenerate={() => void generateCaptionsFromAudio()}
								generating={isGeneratingCaptions ? { progress: captionsGenerationProgress ?? 0, downloadingModel: isDownloadingSpeechModel } : null}
								onClose={() => setSidebarPanel(null)}
							/>,
							toolPanelHost
						)}
					{toolPanelHost &&
						sidebarPanel === 'chapters' &&
						createPortal(
							<PlayerChaptersPanel
								chapters={chapters}
								activeChapterId={[...chapters].reverse().find((c) => c.time <= chapterClock + 0.05)?.id}
								currentTime={chapterClock}
								isDetecting={isDetectingChapters}
								onSeek={seekToChapter}
								onRename={renameChapter}
								onDelete={deleteChapter}
								onAdd={addChapterAtCurrentTime}
								onDetect={() => void detectChaptersFromSilence()}
								onClearAll={clearChapters}
								onClose={() => setSidebarPanel(null)}
							/>,
							toolPanelHost
						)}
					{toolPanelHost &&
						sidebarPanel === 'study' &&
						filePath &&
						createPortal(
							<PlayerStudyPanel
								videoTitle={(filePath.split(/[\\/]/).pop() ?? 'Video').replace(/\.[^.]+$/, '')}
								notes={studyNotes}
								autoPauseOnType={studyAutoPause}
								onAutoPauseChange={handleStudyAutoPauseChange}
								currentTime={playbackClock}
								isPlaying={isPlaying}
								hasCaptions={playerCaptionLines.length > 0}
								abLoop={abLoop}
								onSetLoopA={setLoopA}
								onSetLoopB={setLoopB}
								onClearLoop={clearAbLoop}
								onSeek={(t) => {
									if (videoRef.current) videoRef.current.currentTime = t;
								}}
								onPauseForNote={() => {
									if (videoRef.current && !videoRef.current.paused) videoRef.current.pause();
								}}
								onResumeAfterNote={() => {
									if (videoRef.current && videoRef.current.paused) void videoRef.current.play().catch(() => {});
								}}
								onCaptureFrame={captureCurrentSlide}
								onCaptureQuote={captureCurrentQuote}
								onAddNote={addStudyNote}
								onUpdateNote={updateStudyNote}
								onDeleteNote={deleteStudyNote}
								onClearAllNotes={clearAllStudyNotes}
								onTurnIntoDoc={() => setShowVideoToDocModal(true)}
								focusComposerSignal={studyFocusSignal}
								onClose={() => setSidebarPanel(null)}
							/>,
							toolPanelHost
						)}
					{osdMessage && <div className="player-osd-pill">{osdMessage}</div>}
					{mediaType === 'audio' && (
						<canvas ref={visualizerCanvasRef} className="absolute inset-0 w-full h-full pointer-events-none" />
					)}
					{thumbnailPickerOpen && videoRef.current && (
						<ThumbnailPicker
							video={videoRef.current}
							sprite={scrubSprite}
							saving={thumbnailStatus === 'saving'}
							error={thumbnailError}
							onSave={(choice) => void handleSetThumbnail(choice)}
							onCancel={() => setThumbnailPickerOpen(false)}
							embedsInFile={!!filePath && /\.(mp4|m4v)$/i.test(filePath)}
							shareCopy={shareCopyOnSave}
							onShareCopyChange={updateShareCopyOnSave}
						/>
					)}
					{thumbnailNotice && (
						<div className="absolute top-3 left-1/2 -translate-x-1/2 z-30 max-w-[80%] px-3 py-2 rounded-lg bg-neutral-900/90 ring-1 ring-white/10 text-white text-xs leading-snug shadow-lg flex items-start gap-2">
							<span className="flex-1 flex flex-col gap-1.5">
								<span>{thumbnailNotice.text}</span>
								{thumbnailNotice.progress !== undefined && (
									<span className="flex items-center gap-2">
										<span className="flex-1 h-1 rounded-full bg-white/15 overflow-hidden">
											<span className="block h-full bg-blue-500 transition-[width]" style={{ width: `${thumbnailNotice.progress}%` }} />
										</span>
										<span className="tabular-nums text-neutral-400">{thumbnailNotice.progress}%</span>
									</span>
								)}
								{thumbnailNotice.action && (
									<button
										type="button"
										onClick={() => thumbnailNotice.action?.run()}
										className="self-start px-2 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-medium"
									>
										{thumbnailNotice.action.label}
									</button>
								)}
							</span>
							{thumbnailNotice.progress === undefined && (
								<button type="button" onClick={() => setThumbnailNotice(null)} className="shrink-0 text-neutral-400 hover:text-white" title="Dismiss">
									<IoClose size={14} />
								</button>
							)}
						</div>
					)}
					{isRecovering && (
						<div className="absolute inset-0 z-30 flex items-center justify-center pointer-events-none bg-black/60 backdrop-blur-sm">
							<BrandLoader
								variant="contained"
								size="md"
								message="Preparing video"
								progress={recoveryProgress > 0 ? recoveryProgress : undefined}
							/>
						</div>
					)}
					{activeClipEffects?.colorFilter?.preset === 'vignette' && frameRect && (
						// No CSS `filter` primitive produces a vignette, unlike every other color preset
						// above - a radial-gradient div over the same frameRect the overlay render-prop
						// uses. Beneath that layer: export darkens the clip itself, under every overlay.
						<div
							className="absolute pointer-events-none"
							style={{
								// On the clip's own picture - inside the Screen Style's content rectangle when there is one.
								left: frameRect.left + (contentInset?.x ?? 0) * frameRect.width,
								top: frameRect.top + (contentInset?.y ?? 0) * frameRect.height,
								width: frameRect.width * (contentInset?.width ?? 1),
								height: frameRect.height * (contentInset?.height ?? 1),
								background: vignetteBackground(activeClipEffects.colorFilter.intensity),
							}}
						/>
					)}
					{overlay && frameRect && (
						<div
							// Where files dragged from the sidebar can be dropped onto the picture (Dashboard).
							data-video-frame
							className="absolute pointer-events-none"
							style={{ left: frameRect.left, top: frameRect.top, width: frameRect.width, height: frameRect.height }}
						>
							{overlay(frameRect)}
						</div>
					)}
					</>
			}
    	</div>

      {showVideoToDocModal && filePath && (
        <VideoToDocModal
          sourceVideoPath={filePath}
          fileName={filePath.split(/[\\/]/).pop() || filePath}
          durationSec={videoRef.current?.duration && Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : 0}
          chapters={chapters.map((c) => ({ time: c.time, label: c.label }))}
          lines={playerCaptionLines.map((l) => ({
            start: l.start,
            end: l.end,
            text: l.words.map((w) => w.text).join(" "),
          }))}
          studyNotes={studyNotes}
          onClose={() => setShowVideoToDocModal(false)}
        />
      )}

    </div>

  );
});

export default VideoPlayer;