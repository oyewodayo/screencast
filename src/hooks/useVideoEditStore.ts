// hooks/useVideoEditStore.ts
import { chromaKeyForExport } from "../utils/chromaKey";
import { cutoutBackgroundForExport } from "../utils/cutoutBackground";
import { hasShapeOrMask, layerMaskGreyPng, revealMaskMotion } from "../utils/layerMask";
import { compactTracks, exportFades, freeTrack, isTrackHidden, pipTrack, stackOrder } from "../utils/videoTracks";
import { audioChannelKey, fxForExport, tidyFx, type AudioFx } from "../utils/audioFx";
import { automationForExport, type GainPoint } from "../utils/audioAutomation";
import { EDGE_FADE_SEC, joinFades, NO_FADES } from "../utils/audioJoins";
import { DEFAULT_CUT_SOUNDS, cutSoundCues, cutSoundPieces, type CutSounds } from "../utils/cutSounds";
import { stageSoundCues } from "../utils/stage/stageSounds";
import { builtinSfxFile } from "../utils/builtinSfx";
import { cleanedTrackPath, isCleaned } from "../utils/audioTrackCleanup";
import { isNeutralMaster, masterForExport, type MasterBus } from "../utils/masterBus";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CaptionLine, buildCaptionLines, buildCaptionsAss, buildSrt, defaultCaptionSettings, replaceCaptionLineText } from "../utils/captions";
import { listen } from "@tauri-apps/api/event";
import { ask } from "@tauri-apps/plugin-dialog";
import { addCloseGuard, addReleaseBlocker } from "../utils/closeGuards";
import { AdjustmentLayer, AudioOverlay, BlurOverlay, PipShape, CaptionSettings, CaptionTrack, CaptionWord, Clip, ClipCrop, ClipTransitionIn, EdgeTransitions, TransitionEdge, EditableFields, KeepSegment, ImageOverlay, OverlayAnimation, PipOverlay, TextOverlay, VideoEditCommand, VideoEditSnapshot, VideoEditState, appendVideoSnapshot, cloneEditableFields, createEmptyState, isVideoEditState, isImageClipPath, isVideoProjectPath, IMAGE_CLIP_MAX_SECONDS, DEFAULT_IMAGE_CLIP_SECONDS, VideoChapter, VideoProjectFrame, blankClipsFor, canvasEndTime, VIDEO_CANVAS_SECONDS, removeVideoSnapshot } from "../utils/videoEditTypes";
import type { StageScene } from "../utils/stage/stageTypes";
import { duplicateScene as duplicateStageScene, makeStageScene, sceneBefore, sceneDuration, setSceneDuration } from "../utils/stage/stageEditing";
import { insertInlineSceneClip, syncInlineScenes } from "../utils/inlineSceneTimeline";
import type { StageLayerSpec } from "../utils/stage/stageExport";
import { adjustmentLayerExport, makeAdjustmentLayer } from "../utils/adjustmentLayers";
import type { TimelineClipboardItems } from "../utils/timelineClipboard";
import { exportBlendMode } from "../utils/blendModes";
import { chaptersForExport } from "../utils/videoChapters";
import { confirmCloseWithActiveExports, hasActiveJobs, setEditorCloseGuard, type ExportJobPayload } from "../utils/exportQueue";
import {
  applyCommand,
  addOverlay,
  applyAutoZoomAtClicks as applyAutoZoomAtClicksHandler,
  AutoZoomClick,
  buildViewSwitchOverlays,
  ViewSwitchEvent,
  bringOverlayToFront,
  layerBehind,
  layerInFront,
  overlayStack,
  deleteClipAt as deleteClipAtHandler,
  deleteClips as deleteClipsHandler,
  duplicateClips as duplicateClipsHandler,
  setImageClipLengths as setImageClipLengthsHandler,
  mergeClipsInPlace,
  cutClipRanges as cutClipRangesHandler,
  splitClipAtTimes as splitClipAtTimesHandler,
  insertFreezeFrame as insertFreezeFrameHandler,
  reverseClip as reverseClipHandler,
  unreverseClip as unreverseClipHandler,
  deleteOverlay,
  duplicateOverlay,
  duplicateTimedOverlay,
  insertClip as insertClipHandler,
  isDetachedAudioOverlay,
  makeAudioOverlay,
  makeBlurOverlay,
  makeImageOverlay,
  makePipOverlay,
  makeTextOverlay,
  moveOverlayTime,
  removeSilentRanges as removeSilentRangesHandler,
  reorderClip as reorderClipHandler,
  reorderClips as reorderClipsHandler,
  rippleShiftTracks,
  resizeAudioOverlayTime,
  resizeClipEdge as resizeClipEdgeHandler,
  resizeOverlayTime,
  resizePipOverlayTime,
  splitPipOverlayAt,
  splitAudioOverlayAt,
  deletePipOverlayAndCloseGap,
  sendOverlayToBack,
  splitClipAt,
  toKeepSegments,
  updateClip as updateClipHandler,
  updateOverlay,
} from "../handlers/videoEditHandlers";
import { gradeCubeForClip } from "../utils/gradeLuts";
import { clipOutputDuration } from "../utils/clipTiming";
import { computeSpeechTimeline, duckEnvelopeFor, isDucked } from "../utils/musicDucking";
import type { OverlayKeyframe } from "../utils/keyframes";
import type { OverlayAsset } from "../utils/videoAssets";
import type { LayerMask } from "../utils/layerMask";
import type { SplitGroupSettings } from "../utils/splitLayouts";
import { adoptLegacySplits, alignSplitTiming, dropOrphanBackdrops, migrateSplitBackdrops, relayoutSplitGroups, splitBackdrop, type SplitChange, type SplitLayers } from "../utils/splitGroups";

// The layers a split screen is made of (splitGroups.ts).
const splitLayersOf = (s: VideoEditState): SplitLayers => ({ pipOverlays: s.pipOverlays, imageOverlays: s.imageOverlays, adjustmentLayers: s.adjustmentLayers ?? [] });
import { remapLayers, type CanvasFormat } from "../utils/canvasFormats";

// One cell of a split screen (addSplitScreen) - where it sits and which source it plays from where.
export interface SplitScreenCell {
  sourcePath: string;
  sourceDuration: number;
  // Seconds into the source the cell starts playing from.
  trimStart: number;
  x: number;
  y: number;
  width: number;
  height: number;
  // Fraction of the cell's own height; 0 = square corners.
  cornerRadius: number;
  muted: boolean;
  // A picture rather than a video: its natural size, so it can be cropped to fill the cell.
  image?: { width: number; height: number };
  // The output frame's width / height (the cells' fractions are of it).
  frameAspect?: number;
  // The part of the shot the cell shows, with the cell's own shape (framingCrop, splitLayouts.ts);
  // undefined = the centre of it.
  crop?: ClipCrop;
  // Soft edges (a card's - featherMask).
  mask?: LayerMask;
  // The shot's width / height - kept so the split can be rearranged later (splitGroups.ts).
  shotAspect?: number;
}
// The split screen a set of cells makes up: its id and settings, and whether it replaces an
// earlier version of itself (edited in the panel).
export interface SplitScreenGroup {
  id: string;
  settings: SplitGroupSettings;
  replace?: boolean;
}
import { renderAssetFrames } from "../utils/videoAssets";
import { keystrokesForExport, loadClipRecordings, screenStyleExport, withPointerLayers } from "../utils/screenPolish";
import { invalidateEditSummary } from "../utils/videoLibraryMeta";
import { screenContentRect, type ScreenStyle } from "../utils/screenStyle";
import type { PointerStyle } from "../utils/pointerTrack";
import type { KeystrokeStyle } from "../utils/keystrokes";

interface ExportKeyframe {
  time: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  easing: string;
}
import { beatOutputTimes, fitImageClipsToBeats } from "../utils/beatSync";
import { loadTitleFonts } from "../utils/titleFonts";
import { BLUR_SIGMA_FRACTION, blurNeedsMask, renderBlurMaskToPng, imageOverlayAnimates, renderImageOverlayToPng, renderImageRevealFrames, renderTextOverlayToPng, renderTextRevealFrames } from "../utils/videoOverlayRender";
import { isTextReveal } from "../utils/textReveal";

// One shared empty value, so a video with no intro/outro hands consumers a stable reference.
const NO_EDGE_TRANSITIONS: EdgeTransitions = Object.freeze({});

const AUTOSAVE_DEBOUNCE_MS = 800;
// An audio overlay can hang past the video's end, but must start at least this far before it.
export const MIN_AUDIO_START_ROOM_SEC = 0.5;

interface ConversionProgressPayload {
  input_path: string;
  progress: number;
  status: "starting" | "processing" | "completed" | "failed";
  message: string;
}

// Each graded clip's baked LUT as .cube text, attached to its export segment - the same table the
// preview's WebGL layer draws with (gradeLuts.ts), so the export grades exactly as previewed.
async function withGradeLuts(segments: KeepSegment[], clips: Clip[]): Promise<KeepSegment[]> {
  const cubes = await Promise.all(clips.map((clip) => gradeCubeForClip(clip.grade)));
  return segments.map((segment, i) => (cubes[i] ? { ...segment, lutCube: cubes[i]! } : segment));
}

// ffprobe-backed duration lookup for a file that isn't the one this edit session belongs to (a
// clip dragged in from elsewhere) - reuses get_conversion_info, the same command the generic
// file-tools info panel already calls for exactly this kind of "duration of an arbitrary file"
// question. Returns null rather than throwing on failure (unsupported file, ffprobe error, etc.)
// so a bad drag-in degrades to "can't resize this clip's end past what shows on-screen right now"
// instead of crashing the whole editor.
async function fetchDuration(path: string): Promise<number | null> {
  // A still has no length of its own - an image clip can be stretched up to its preview proxy's.
  if (isImageClipPath(path)) return IMAGE_CLIP_MAX_SECONDS;
  try {
    const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: path });
    const match = info.duration?.match(/[\d.]+/);
    const parsed = match ? parseFloat(match[0]) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch (err) {
    console.error("Failed to read duration for", path, err);
    return null;
  }
}

// Same-kind edits closer together than this merge into one undo step (pushCommand).
// Shortest B-roll layer worth placing (when the playhead is right at the end).
const MIN_BROLL_SECONDS = 1;
const EDIT_MERGE_MS = 700;
const MAX_UNDO_STEPS = 100;
const MAX_HISTORY_CACHE_FILES = 5;

// Mirrors export_trimmed_video's own `quality`/`output_path` params (conversion.rs) - both
// optional so a caller that passes nothing gets the exact same default behavior as before this
// existed (resolve_export_quality's own "standard" fallback, and the default "<name> (edited).ext"
// location next to the source). "youtube"/"social" are platform presets - see export_hw_tier.
export type ExportQuality = "standard" | "high" | "small" | "youtube" | "social";
export interface ExportOptions {
  quality?: ExportQuality;
  outputPath?: string;
  // A platform format (Shorts/Reels, square...) and how the picture fits it - see OutputFrame in
  // conversion.rs. Overlays and captions are drawn at this size when it's set.
  // track: Fill following the subject - the crop window's centre over output time as
  // [seconds, x, y] knots (reframeTrack.ts); replaces the anchor.
  outputFrame?: { width: number; height: number; mode: "fit-blur" | "fit" | "fill"; anchorX?: number; anchorY?: number; track?: [number, number, number][] } | null;
  // Loudness target in LUFS (-14 YouTube/Spotify, -16 podcasts); null/undefined = as mixed.
  loudnessLufs?: number | null;
  // Granular non-blocking progress text during overlay/scene export preparation.
  onPrepProgress?: (status: string) => void;
}

// export_trimmed_video's OverlayImage.animation: every whole-overlay animation burns in exactly as
// it previews - "pop" included (a per-frame scale, overlay_pop_scale_expr in conversion.rs).
function exportOverlayAnimation(animation: OverlayAnimation | undefined): string {
  if (!animation || animation === "none") return "none";
  // Title reveals are drawn into their own frames; an image never uses them.
  if (isTextReveal(animation)) return "none";
  return animation;
}

type TextOverlayContentPatch = Partial<
  Pick<TextOverlay, "text" | "color" | "backgroundColor" | "colorRuns" | "boldRuns" | "italicRuns" | "textAlign" | "strokeColor" | "strokeWidth" | "cornerStyle" | "animation" | "x" | "y" | "width" | "height" | "fontSize" | "keyframes" | "reveal" | "blendMode" | "track" | "fontFamily" | "letterSpacing" | "fill" | "glow" | "shadow" | "padding" | "paddingX" | "lineHeight" | "textCase" | "boxFill" | "boxBorder" | "rotation">
>;
type ImageOverlayContentPatch = Partial<
  Pick<ImageOverlay, "x" | "y" | "width" | "height" | "opacity" | "cornerRadius" | "rotation" | "borderColor" | "shadow" | "flipHorizontal" | "flipVertical" | "src" | "keyframes" | "asset" | "reveal" | "blendMode" | "track">
>;
type BlurOverlayContentPatch = Partial<Pick<BlurOverlay, "x" | "y" | "width" | "height" | "intensity" | "shape" | "cornerRadius" | "rotation" | "keyframes" | "track">>;
export type AdjustmentLayerPatch = Partial<Omit<AdjustmentLayer, "id" | "createdAt" | "updatedAt">>;
export type SoundProPatch = Pick<EditableFields, "clips" | "audioOverlays" | "master" | "videoAudioFx">;
export interface StudioPolishPatch {
  screenStyle?: ScreenStyle | null;
  soundPro?: SoundProPatch;
  pointerStyle?: Partial<PointerStyle>;
  keystrokeStyle?: Partial<KeystrokeStyle>;
  autoZoomClips?: { clipId: string; clicks: AutoZoomClick[] }[];
  silentRangesBySource?: Record<string, { start: number; end: number }[]>;
  brandLogoOverlay?: { src: string; x: number; y: number; width: number; height: number; opacity: number };
}
type AudioOverlayContentPatch = Partial<Pick<AudioOverlay, "volume" | "fadeInSec" | "fadeOutSec" | "muted" | "src" | "bpm" | "beats" | "duckUnderSpeech" | "duckLevel" | "fx" | "noiseReduction" | "audioCleanup" | "bleed">>;
// What a caller can set up front on a new audio overlay beyond its timing (a library song arrives
// with its part, title, licence, beats and ducking already decided).
export type NewAudioOverlayExtras = Partial<Pick<AudioOverlay, "trimStart" | "label" | "library" | "bpm" | "beats" | "fadeInSec" | "fadeOutSec" | "volume" | "duckUnderSpeech" | "duckLevel" | "recorded">>;
type PipOverlayContentPatch = Partial<Pick<PipOverlay, "x" | "y" | "width" | "height" | "shape" | "cornerRadius" | "crop" | "volume" | "muted" | "blendMode" | "fx" | "opacity" | "fadeIn" | "fadeOut" | "chromaKey" | "mask" | "cutout">>;
type ClipEffectsPatch = Partial<Pick<Clip, "colorFilter" | "grade" | "stabilize" | "speedRamp" | "kenBurns" | "transitionIn" | "cutSound" | "crop" | "flipHorizontal" | "speed" | "noiseReduction" | "audioCleanup" | "muted" | "fx" | "videoPolish" | "pitchSemitones">>;

export interface UseVideoEditStoreResult {
  loading: boolean;
  // Ordered clips - array order is playback order in preview/export, independent of each clip's
  // own source start/end or which file it comes from. This is the single source of truth;
  // there's no separate trim/gap state.
  clips: Clip[];
  // What actually plays and exports: `clips`, or for a project with sound but no pictures, the
  // black stand-in clips that carry its audio (blankClipsFor) - never saved, never on the lane.
  playbackClips: Clip[];
  // Text overlays (captions/titles) and image overlays (logos/watermarks/stickers), both
  // positioned/timed on the same output/assembled timeline as clips. Preview-only in v1 - not yet
  // burned into exported files (see exportEdited below).
  textOverlays: TextOverlay[];
  imageOverlays: ImageOverlay[];
  // Returns the new overlay's id so the caller (VideoOverlayLayer) can immediately select it and
  // open TextNoteEditor for first-time typing, same "isNew" flow PdfPage's text tool uses.
  addTextOverlay: (x: number, y: number, width: number, fontSize: number, startTime: number, endTime: number) => string;
  // The one generic patch entry point for content/formatting/position/size edits - mirrors
  // updateOverlay (videoEditHandlers.ts) being "the one generic patch fn every edit goes through"
  // for the same reasons resizeClipEdge covers both a clip's edges under one function.
  updateTextOverlayContent: (id: string, patch: TextOverlayContentPatch) => void;
  // Drags one edge of an overlay's time range (the timeline lane's resize handles) - clamped
  // against the current total output duration, computed internally from `clips`.
  resizeTextOverlayTime: (id: string, edge: "start" | "end", time: number) => void;
  // Drags a whole overlay chip (both edges together, preserving duration) - the timeline lane's
  // move-the-chip-body case.
  moveTextOverlayTime: (id: string, newStartTime: number) => void;
  deleteTextOverlay: (id: string) => void;
  // Clones the overlay (new id, nudged position, same everything else - see duplicateOverlay in
  // videoEditHandlers.ts) and returns the copy's id so the caller can select it right away.
  duplicateTextOverlay: (id: string) => string;
  // Reorders within textOverlays only - array order is what determines stacking (later renders on
  // top), and text/image overlays are separate render passes, so this never crosses kinds.
  bringTextOverlayToFront: (id: string) => void;
  sendTextOverlayToBack: (id: string) => void;
  // Same shape as the text-overlay methods above, minus a "content-only, no id yet" add step -
  // an image overlay's identity (the file it points at) is only known once a file's been picked,
  // so it's created with its full src/geometry in one call rather than an empty placeholder.
  // `asset` makes it a shape/animated element (videoAssets.ts) rather than a picture.
  addImageOverlay: (src: string, x: number, y: number, width: number, height: number, startTime: number, endTime: number, asset?: OverlayAsset) => string;
  updateImageOverlayContent: (id: string, patch: ImageOverlayContentPatch) => void;
  resizeImageOverlayTime: (id: string, edge: "start" | "end", time: number) => void;
  moveImageOverlayTime: (id: string, newStartTime: number) => void;
  deleteImageOverlay: (id: string) => void;
  duplicateImageOverlay: (id: string) => string;
  bringImageOverlayToFront: (id: string) => void;
  // Several pictures/elements at once (a sticker set), one undo step, stacked on top in order.
  addImageOverlays: (images: ImageOverlay[]) => string[];
  sendImageOverlayToBack: (id: string) => void;
  // Blurred regions - same frame-relative x/y/width/height basis as image overlays, but with no
  // z-order of their own (see BlurOverlay's own doc comment in videoEditTypes.ts for why) and no
  // content to swap out (only `intensity` is ever patched, alongside position/size).
  blurOverlays: BlurOverlay[];
  addBlurOverlay: (x: number, y: number, width: number, height: number, intensity: number, startTime: number, endTime: number) => string;
  updateBlurOverlayContent: (id: string, patch: BlurOverlayContentPatch) => void;
  resizeBlurOverlayTime: (id: string, edge: "start" | "end", time: number) => void;
  moveBlurOverlayTime: (id: string, newStartTime: number) => void;
  deleteBlurOverlay: (id: string) => void;
  duplicateBlurOverlay: (id: string) => string;
  // Adjustment layers (adjustmentLayers.ts) - timed like overlays, stacked in array order.
  adjustmentLayers: AdjustmentLayer[];
  addAdjustmentLayer: (startTime: number, endTime: number, patch?: AdjustmentLayerPatch) => string;
  updateAdjustmentLayer: (id: string, patch: AdjustmentLayerPatch) => void;
  resizeAdjustmentLayerTime: (id: string, edge: "start" | "end", time: number) => void;
  moveAdjustmentLayerTime: (id: string, newStartTime: number) => void;
  deleteAdjustmentLayer: (id: string) => void;
  duplicateAdjustmentLayer: (id: string) => string;
  // Motion-graphics scenes (Stage). updateScene takes the scene to its next state (stageEditing.ts);
  // a run of quick edits to one scene (a drag, a slider) is one undo step.
  scenes: StageScene[];
  addScene: (startTime: number, frame: { width: number; height: number }) => Promise<{ id: string; startTime: number } | null>;
  updateScene: (id: string, edit: (scene: StageScene) => StageScene) => void;
  moveSceneTime: (id: string, startTime: number) => void;
  deleteScene: (id: string) => void;
  duplicateScene: (id: string) => string;
  toggleScenePlacement: (id: string, frame: { width: number; height: number }) => Promise<number | null>;
  // Chapters (videoChapters.ts), anchored to source moments; replaced as a whole list.
  chapters: VideoChapter[];
  setChapters: (chapters: VideoChapter[]) => void;
  // User-created named checkpoints persisted in the .edits.json sidecar (newest first).
  snapshots: VideoEditSnapshot[];
  saveSnapshot: (name?: string) => VideoEditSnapshot | null;
  restoreSnapshot: (id: string) => boolean;
  deleteSnapshot: (id: string) => void;
  // Everything one export needs, snapshotted now - what the background queue renders while
  // editing carries on (exportQueue.ts). Null when there's nothing to export.
  // `override` exports another timeline built from this one instead of the timeline itself (a
  // short from Make it a Short - shortsBuild.ts); everything else about the export is the same.
  prepareExport: (timelinePixelSize: { width: number; height: number } | null, options?: ExportOptions, override?: VideoEditState) => Promise<ExportJobPayload | null>;
  // The whole timeline as it is now (null while loading) - for tools that derive a new one from it.
  editState: VideoEditState | null;
  // Background music/voiceover overlays - unlike text/image, these have no position on the frame
  // (VideoOverlayLayer isn't involved at all) and their whole UI lives in VideoTimelineDocker's own
  // timeline lane. `addAudioOverlay` takes the source file's own duration (already known by the
  // caller, via get_conversion_info) rather than looking it up itself, matching how addImageOverlay
  // is given its content up front instead of a "content added later" placeholder flow.
  audioOverlays: AudioOverlay[];
  addAudioOverlay: (src: string, sourceDuration: number, startTime: number, endTime: number, extras?: NewAudioOverlayExtras) => string;
  updateAudioOverlayContent: (id: string, patch: AudioOverlayContentPatch) => void;
  cutImagesOnBeat: (everyBeats: number) => void;
  // Trims into the source (see resizeAudioOverlayTime in videoEditHandlers.ts) rather than just
  // retiming an empty box - the one meaningful behavioral difference from resizeTextOverlayTime/
  // resizeImageOverlayTime.
  resizeAudioOverlayTime: (id: string, edge: "start" | "end", time: number) => void;
  moveAudioOverlayTime: (id: string, newStartTime: number) => void;
  deleteAudioOverlay: (id: string) => void;
  duplicateAudioOverlay: (id: string) => string;
  // Plays this audio's part again and again, back to back, until `until` (output seconds) - the
  // last repeat cut short to end there. Its fade-in stays on the first, its fade-out (or `fadeOutSec`)
  // moves to the last, so the run sounds like one piece. One undo step.
  repeatAudioOverlayToFill: (id: string, until: number, fadeOutSec?: number) => void;
  // "Unlink" the primary video's own sound: adds one audio overlay per already-extracted clip
  // audio file AND mutes the video track, as a single undo step - so the result can be trimmed,
  // lowered, muted or deleted per piece without touching the picture. Replaces any overlays a
  // previous detach created (isDetachedAudioOverlay) instead of stacking a second copy.
  detachVideoAudio: (tracks: { src: string; sourceDuration: number; startTime: number; endTime: number; label?: string }[]) => void;
  // Picture-in-picture video layers (e.g. a separately-recorded webcam - see FormData.
  // separate_webcam_capture, recording.rs) - same "real source file, trims into it" shape as audio
  // overlays above, plus frame-relative geometry/shape like image overlays. See PipOverlay's own
  // doc comment (videoEditTypes.ts) for why this can't reuse ImageOverlay's PNG-based rendering.
  pipOverlays: PipOverlay[];
  addPipOverlay: (sourcePath: string, sourceDuration: number, x: number, y: number, width: number, height: number, startTime: number, endTime: number) => string;
  // A whole split screen in one undo step: one PiP per cell, plus an optional full-frame colour
  // backdrop behind them (so the gaps between cells show a colour, not the main video).
  addSplitScreen: (cells: SplitScreenCell[], startTime: number, endTime: number, backdropColor: string | null, group?: SplitScreenGroup) => string[];
  // Rearranges a split screen already made (another layout, shots moved round, the divider...).
  updateSplitGroup: (change: SplitChange, frameAspect: number) => void;
  adoptSplitGroups: (frameAspect: number) => void;
  // The canvas the edit is made in (canvasFormats.ts) - every layer goes along with the picture,
  // split screens are laid out afresh. `from`/`to`: the frame's size before and after.
  canvas: CanvasFormat | null;
  setCanvas: (canvas: CanvasFormat | null, from: { width: number; height: number }, to: { width: number; height: number }) => void;
  // Puts a highlight intro (highlightIntro.ts) in front of the timeline as one undo step: every
  // overlay moves along by the intro's length so it stays on the same shot - except music when
  // `keepMusicInPlace` (a beat-synced intro was cut to the music where it already is) - and the
  // first real shot gets `into` as its transition.
  insertHighlightIntro: (introClips: Clip[], into: ClipTransitionIn | null, keepMusicInPlace: boolean) => void;
  updatePipOverlayContent: (id: string, patch: PipOverlayContentPatch) => void;
  resizePipOverlayTime: (id: string, edge: "start" | "end", time: number) => void;
  // `track`: the video track it was dragged onto, when that changed too.
  movePipOverlayTime: (id: string, newStartTime: number, track?: number) => void;
  // B-roll: videos laid full-frame over the main one from `startTime`, back to back, on the lowest
  // free video track. Resolves the new layers' ids.
  addVideoLayers: (paths: string[], startTime: number) => Promise<string[]>;
  addFoundCovers: (covers: { blurs: BlurOverlay[]; images: ImageOverlay[] }) => void;
  liftWebcamBubble: (sourcePath: string, region: { x: number; y: number; width: number; height: number; shape: PipShape; cornerRadius?: number }) => string[];
  hiddenVideoTracks: number[];
  setVideoTrackHidden: (track: number, hidden: boolean) => void;
  // Screen-recording polish (Screen Style panel): the frame around the video (null = none), and
  // how the editor draws the recorded pointer and the shortcut chips (patches over the defaults).
  screenStyle: ScreenStyle | null;
  setScreenStyle: (style: ScreenStyle | null) => void;
  // The video's intro / outro (EdgeTransitions): set, change or (null) remove one. One undo step
  // per change; a dragged duration slider's run merges into one.
  edgeTransitions: EdgeTransitions;
  setEdgeTransition: (edge: TransitionEdge, transition: ClipTransitionIn | null) => void;
  // The intro's / outro's cut sound: a sound id, null for none, undefined for the automatic one.
  setEdgeSound: (edge: TransitionEdge, sound: string | null | undefined) => void;
  // Sound on every cut (cutSounds.ts): null when off. `setCutSounds(patch)` switches it on (with
  // the defaults) or changes it; `setCutSounds(null)` switches it off, keeping each cut's own pick.
  cutSounds: CutSounds | null;
  setCutSounds: (patch: Partial<CutSounds> | null) => void;
  pointerStyle: Partial<PointerStyle> | undefined;
  updatePointerStyle: (patch: Partial<PointerStyle>) => void;
  keystrokeStyle: Partial<KeystrokeStyle> | undefined;
  updateKeystrokeStyle: (patch: Partial<KeystrokeStyle>) => void;
  // Removes the piece AND closes the gap it leaves in its own split chain - see
  // deletePipOverlayAndCloseGap (videoEditHandlers.ts).
  deletePipOverlay: (id: string) => void;
  // Cuts one PiP at an output-timeline time; returns the new second piece's id ("" if the cut was
  // refused - too close to either edge).
  splitPipOverlay: (id: string, outputTime: number) => string;
  // Cuts an audio overlay at the playhead - returns the second piece's id ("" if refused).
  splitAudioOverlay: (id: string, outputTime: number) => string;
  duplicatePipOverlay: (id: string) => string;
  // The primary video's OWN audio level - see VideoEditState.videoAudioMuted's own doc comment for
  // why this is distinct from any AudioOverlay's own volume/muted. Read by VideoPlayer.tsx (stacked
  // multiplicatively on top of its own local listening volume) and export_trimmed_video.
  videoAudioMuted: boolean;
  videoAudioVolume: number;
  setVideoAudioMuted: (muted: boolean) => void;
  setVideoAudioVolume: (volume: number) => void;
  // Mixer: the video sound's effects, and one strip's change applied to every piece of a track
  // (audioChannelKey, audioFx.ts).
  videoAudioFx: AudioFx | undefined;
  setVideoAudioFx: (fx: AudioFx | undefined) => void;
  // The master bus (masterBus.ts) - one undo step per change.
  master: MasterBus | undefined;
  setMaster: (master: MasterBus | undefined) => void;
  // One audio piece's volume automation (audioAutomation.ts).
  setAudioGain: (id: string, gain: GainPoint[] | undefined) => void;
  updateAudioChannel: (channelKey: string, patch: Partial<Pick<AudioOverlay, "volume" | "muted" | "fx">>) => void;
  // Burned-in captions (the Captions tool) - see CaptionTrack, videoEditTypes.ts. null until the
  // first transcript is added.
  captions: CaptionTrack | null;
  // Adds/replaces word transcripts (keyed by source path), creating the track with default
  // settings the first time.
  setCaptionTranscripts: (language: string, transcripts: Record<string, CaptionWord[]>, options?: { captionsEnabled?: boolean }) => void;
  cutClipRanges: (cuts: { clipId: string; start: number; end: number }[]) => void;
  updateCaptionSettings: (patch: Partial<CaptionSettings>) => void;
  editCaptionLine: (line: CaptionLine, text: string) => void;
  clearCaptions: () => void;
  // Called once the real video duration is known (from the hidden capture <video>'s
  // loadedmetadata) - only seeds a fresh, unedited state; a no-op once real state exists (either
  // loaded from the sidecar or already seeded), so it's safe to call on every metadata load.
  setDuration: (duration: number) => void;
  // Duration of any source file referenced by a clip, if known yet - null until fetched (for a
  // dragged-in file) or before setDuration runs (for the primary file). Callers should treat null
  // as "don't clamp yet" rather than blocking the interaction.
  getSourceDuration: (sourcePath: string) => number | null;
  splitAt: (index: number, sourceTime: number) => void;
  deleteClipAt: (index: number, rippleSync?: boolean) => void;
  reorderClip: (fromIndex: number, toIndex: number) => void;
  reorderClips: (ids: string[], insertBeforeIndex: number) => void;
  duplicateClip: (id: string) => void;
  // Ctrl/Shift multi-selection: one undo step for the whole selection.
  deleteClips: (ids: string[], rippleSync?: boolean) => void;
  duplicateClips: (ids: string[]) => void;
  // Every image clip to one length (a fast photo montage) - one undo step.
  setImageClipLengths: (seconds: number) => void;
  pasteItems: (items: TimelineClipboardItems, atIndex: number, atTime: number) => void;
  // Selected clips -> one clip (clip menu > Merge). Back-to-back split pieces just join (instant,
  // still editable); anything else is rendered into one new file with its effects baked in. Resolves
  // to the merged clip's id, or null if it couldn't be done.
  mergeClips: (ids: string[], frame: { width: number; height: number } | null) => Promise<string | null>;
  // Stops a merge that's still rendering - the timeline is left exactly as it was.
  cancelMerge: () => void;
  freezeFrame: (clipId: string, sourceTime: number, stillPath: string, seconds: number) => void;
  // A reversed render's path to reverse the clip, or null to un-reverse it.
  setClipReversed: (clipId: string, reversedPath: string | null) => void;
  resizeClipEdge: (id: string, edge: "start" | "end", time: number, rippleSync?: boolean) => void;
  // Color grade / Ken Burns / crossfade-in, all three on one patch entry point - same "one
  // generic patch fn" shape as updateTextOverlayContent, just for a clip's own non-geometric
  // fields (see updateClip, videoEditHandlers.ts).
  updateClipEffects: (id: string, patch: ClipEffectsPatch) => void;
  // Same patch applied to every clip as ONE undo step (NoiseReductionPopover's "Apply to all clips").
  updateAllClipEffects: (patch: ClipEffectsPatch) => void;
  // A patch applied to each of `ids` as ONE undo step - the toolbar's effects/speed/cleanup tools
  // acting on a Ctrl/Shift-click multi-selection. A function patch is asked per clip (null skips
  // that clip), for edits that depend on the clip itself.
  // Flushes, then stops saving to the open file's current path - see the implementation.
  prepareFileMove: () => Promise<() => void>;
  updateClipsEffects: (ids: string[], patch: ClipEffectsPatch | ((clip: Clip) => ClipEffectsPatch | null)) => void;
  // Applies the result of a detect_silence scan (conversion.rs) to one clip, splitting out and
  // dropping every detected dead-air range in a single undo step - see removeSilentRanges,
  // videoEditHandlers.ts, for the actual splice logic.
  trimSilenceForClip: (clipId: string, silentRanges: { start: number; end: number }[]) => void;
  // Splits one clip cleanly at multiple source-time cut points (e.g. FFmpeg scdet scene cuts) in
  // one atomic undo step.
  splitClipAtTimes: (clipId: string, splitTimes: number[]) => void;
  // Applies the "auto zoom on click" tool's own splice logic to one clip, inserting a zoom-in/
  // zoom-out Ken Burns pair around each click in a single undo step - see applyAutoZoomAtClicks,
  // videoEditHandlers.ts.
  applyAutoZoomAtClicks: (clipId: string, clicks: AutoZoomClick[]) => void;
  // Applies a recorded screen<->camera view-switch timeline to one clip as a batch of full-frame
  // PipOverlays cutting to `webcamPath`, one per camera-active interval, in a single undo step -
  // see buildViewSwitchOverlays, videoEditHandlers.ts, for the actual interval math.
  applyViewSwitchOverlays: (
    clipId: string,
    events: ViewSwitchEvent[],
    webcamPath: string,
    clipOutputStart: number
  ) => void;
  // Inserts a whole new clip - from the Briefcast library or an external file dropped onto the
  // timeline - at `atIndex`, fetching its duration first if not already known. Resolves once the
  // clip has actually been added (true) or been skipped (false: the duration lookup failed, or
  // another video was opened meanwhile).
  insertClipAt: (sourcePath: string, atIndex: number) => Promise<boolean>;
  // Swaps the media a clip plays (right-click > Replace) - keeps its place, length and effects.
  replaceClipSource: (id: string, newSourcePath: string) => Promise<void>;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  // The kind of the step an undo (or a redo) would take back - "Make it sound pro"'s Before/After
  // is an undo and a redo of its own step, so long as that's still the one on top.
  undoTopLabel: VideoEditCommand["label"] | null;
  redoTopLabel: VideoEditCommand["label"] | null;
  // "Make it sound pro" (soundPro.ts): its clips, tracks and master in one undo step.
  applySoundPro: (patch: SoundProPatch) => void;
  // "1-Click Studio Polish" (StudioPolishPopover.tsx): frame, audio, pointer/keys, auto-zoom and
  // silence removal across all matching clips in a single atomic undo step.
  applyStudioPolish: (patch: StudioPolishPatch) => { zoomedClicks: number; removedGaps: number; removedSec: number };
  canRedo: boolean;
  isSaving: boolean;
  isExporting: boolean;
  exportProgress: number | null;
  exportError: string | null;
  // videoPixelSize (the primary file's native resolution) is required to render text/image
  // overlays for burn-in - pass null (no overlays possible, e.g. audio-only export path) to skip
  // rendering them and export a plain trim, same as before overlays existed.
  exportEdited: (
    videoPixelSize: { width: number; height: number } | null,
    options?: ExportOptions
  ) => Promise<{ path: string; name: string } | null>;
  // Renders just one clip, with its own effects, to `outputPath` - the clip menu's "Save clip as".
  // No overlays/captions/music: those live on the whole timeline, not on any one clip.
  exportClip: (clipId: string, videoPixelSize: { width: number; height: number } | null, outputPath: string) => Promise<{ path: string; name: string } | null>;
}

// Non-destructive edit state (an ordered, reorderable, multi-source-capable list of clips) for
// one video, backed by a JSON sidecar next to the source file - never a duplicated copy of the
// video itself. Modeled on useAnnotationStore.ts: same load-on-file-change, same debounced
// autosave, same undo/redo stack shape. `sourcePath` is this session's *primary* file - the one
// the sidecar is saved next to and the one Save's output is named after - not necessarily the
// source of every clip once files have been dragged in from elsewhere.
export default function useVideoEditStore(sourcePath: string | undefined): UseVideoEditStoreResult {
  const [state, setState] = useState<VideoEditState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [undoStack, setUndoStackState] = useState<VideoEditCommand[]>([]);
  const [redoStack, setRedoStackState] = useState<VideoEditCommand[]>([]);
  // The stacks as of right now, kept in step with every change - so undo/redo read and write them
  // directly instead of from inside a state updater (React runs updaters twice in development's
  // Strict Mode, which pushed every undone step onto the redo stack twice, and back).
  const undoStackRef = useRef<VideoEditCommand[]>([]);
  const redoStackRef = useRef<VideoEditCommand[]>([]);
  const setUndoStack = useCallback((next: VideoEditCommand[] | ((prev: VideoEditCommand[]) => VideoEditCommand[])) => {
    undoStackRef.current = typeof next === "function" ? next(undoStackRef.current) : next;
    setUndoStackState(undoStackRef.current);
  }, []);
  const setRedoStack = useCallback((next: VideoEditCommand[] | ((prev: VideoEditCommand[]) => VideoEditCommand[])) => {
    redoStackRef.current = typeof next === "function" ? next(redoStackRef.current) : next;
    setRedoStackState(redoStackRef.current);
  }, []);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  // Bumped on every duration lookup so components reading getSourceDuration re-render once a
  // fetch resolves - the durations themselves live in a ref (not state) since they're derived,
  // cacheable-forever-per-path data, not part of the edit history.
  const [, setDurationVersion] = useState(0);

  const stateRef = useRef<VideoEditState | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sourceDurationsRef = useRef<Record<string, number>>({});
  // Mirrors isExporting for the close-guard effect below, which needs the CURRENT value at the
  // moment the user tries to close the window, not whatever was true when that effect last
  // re-subscribed - same "ref alongside state" reasoning as activeClipEffectsRef (VideoPlayer.tsx).
  const isExportingRef = useRef(false);
  isExportingRef.current = isExporting;
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  // Tracks the CURRENT sourcePath prop (as opposed to whatever `sourcePath` an in-flight async
  // callback's own closure captured at call time) - written directly during render, not via an
  // effect, so it's already accurate before any awaited callback in this render's closures could
  // possibly resume. insertClipAt's own race guard is the one thing that needs this: `stateRef`
  // alone can't tell "did the user switch files while I was awaiting a duration lookup", since
  // switching files still leaves stateRef.current non-null (just pointing at the NEW file's state).
  const sourcePathRef = useRef(sourcePath);
  sourcePathRef.current = sourcePath;

  const getSourceDuration = useCallback((path: string): number | null => sourceDurationsRef.current[path] ?? null, []);

  // An audio-only project's black picture for the export (see blankClipsFor) - fetched when a save
  // first asks for it and kept per project.
  const blankFrameRef = useRef<{ project: string; path: Promise<string> } | null>(null);
  const ensureBlankFrame = useCallback((project: string): Promise<string> => {
    if (blankFrameRef.current?.project !== project) {
      const path = invoke<VideoProjectFrame>("read_video_project", { projectPath: project }).then((frame) =>
        invoke<string>("get_blank_frame_image", { width: frame.width, height: frame.height })
      );
      path.catch(() => {
        if (blankFrameRef.current?.path === path) blankFrameRef.current = null;
      });
      blankFrameRef.current = { project, path };
    }
    return blankFrameRef.current.path;
  }, []);
  // A project of sound alone plays over its own canvas (the file the player already has open) for as
  // long as the audio runs - available at once, nothing to load.
  // A project with sound or scenes but no clips plays on its blank canvas for as long as they run.
  const canvasEnd = !!sourcePath && isVideoProjectPath(sourcePath) && !!state && state.clips.length === 0 ? canvasEndTime(state) : 0;
  const playbackClips = useMemo(
    () => (canvasEnd > 0 && sourcePath ? blankClipsFor(sourcePath, canvasEnd, VIDEO_CANVAS_SECONDS) : state?.clips ?? []),
    [canvasEnd, sourcePath, state?.clips]
  );

  const registerSourceDuration = useCallback((path: string, duration: number) => {
    if (sourceDurationsRef.current[path] === duration) return;
    sourceDurationsRef.current[path] = duration;
    setDurationVersion((v) => v + 1);
  }, []);

  // In-session undo/redo cache, keyed by file path - VideoTimelineDocker doesn't unmount when the
  // sidebar's selection changes (only its `file` prop changes), so without this the load effect
  // below would wipe undo/redo back to empty every time someone navigates to a different video and
  // back, even though the underlying edit state was correctly reloaded from the sidecar. This is
  // purely in-memory (cleared on app restart) - the sidecar itself only ever needs to remember the
  // *result* of edits, not the steps that produced it.
  const historyCacheRef = useRef<Map<string, { undoStack: VideoEditCommand[]; redoStack: VideoEditCommand[] }>>(new Map());
  const prevSourcePathRef = useRef<string | undefined>(undefined);

  // Load (or note the absence of) the sidecar whenever the target video changes. If there's no
  // sidecar yet, `state` stays null until setDuration seeds a fresh one - duration isn't known
  // here, only in the timeline's own hidden-video metadata load.
  useEffect(() => {
    // Stash the outgoing file's history before switching away from it - `undoStack`/`redoStack`
    // here are still whatever the outgoing file left them as, since nothing has reset them yet.
    if (prevSourcePathRef.current) {
      historyCacheRef.current.delete(prevSourcePathRef.current);
      historyCacheRef.current.set(prevSourcePathRef.current, { undoStack, redoStack });
      while (historyCacheRef.current.size > MAX_HISTORY_CACHE_FILES) {
        const oldestKey = historyCacheRef.current.keys().next().value;
        if (oldestKey === undefined) break;
        historyCacheRef.current.delete(oldestKey);
      }
    }
    prevSourcePathRef.current = sourcePath;

    // No file open (e.g. "Back" to the Video Editor's home) - drop the outgoing file's clips too,
    // or the next video opened would briefly mount its timeline on THEM, and that timeline's first
    // seek would point the player back at the previous file. (The pending autosave is already
    // flushed by the cleanup below, which runs before this.)
    if (!sourcePath) {
      setState(null);
      setUndoStack([]);
      setRedoStack([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setState(null);
    const cached = historyCacheRef.current.get(sourcePath);
    setUndoStack(cached?.undoStack ?? []);
    setRedoStack(cached?.redoStack ?? []);

    invoke<string | null>("load_video_edit_state", { videoPath: sourcePath }).then(
      (json) => {
        if (cancelled) return;
        if (json) {
          try {
            const parsed = JSON.parse(json);
            if (isVideoEditState(parsed)) {
              // textOverlays/imageOverlays didn't exist when isVideoEditState's shape was first
              // written - default them here (once, at load) rather than in the type guard, so
              // sidecars saved before these features existed still load instead of being treated
              // as corrupt.
              // Split-screen backdrops saved as pictures (over their video cells) move beneath them.
              const backdrops = migrateSplitBackdrops(parsed.imageOverlays ?? [], parsed.pipOverlays ?? [], parsed.adjustmentLayers ?? []);
              if (backdrops) Object.assign(parsed, backdrops);
              setState({
                ...parsed,
                textOverlays: parsed.textOverlays ?? [],
                imageOverlays: parsed.imageOverlays ?? [],
                blurOverlays: parsed.blurOverlays ?? [],
                audioOverlays: parsed.audioOverlays ?? [],
                pipOverlays: parsed.pipOverlays ?? [],
                adjustmentLayers: parsed.adjustmentLayers ?? [],
                scenes: parsed.scenes ?? [],
                chapters: parsed.chapters ?? [],
                videoAudioMuted: parsed.videoAudioMuted ?? false,
                videoAudioVolume: parsed.videoAudioVolume ?? 1,
                captions: parsed.captions ?? null,
                snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
              });
              // Any clip referencing a file other than the primary one (dragged in from
              // elsewhere) needs its duration re-fetched after a reload, since the cache above is
              // purely in-memory and doesn't survive switching away and back, let alone a restart.
              const distinctPaths = new Set(parsed.clips.map((c: Clip) => c.sourcePath));
              distinctPaths.delete(sourcePath);
              distinctPaths.forEach((path) => {
                fetchDuration(path).then((duration) => {
                  if (!cancelled && duration != null) registerSourceDuration(path, duration);
                });
              });
            }
          } catch (err) {
            console.error("Failed to parse video edit state:", err);
          }
        } else if (isVideoProjectPath(sourcePath)) {
          // A project whose timeline file is missing (deleted, not synced yet) starts as an empty
          // canvas rather than one nothing can be added to - setDuration never seeds a project.
          setState((prev) => prev ?? { ...createEmptyState(sourcePath, 0), clips: [] });
        }
        setLoading(false);
      },
      (err) => {
        if (cancelled) return;
        console.error("Failed to load video edit state:", err);
        setLoading(false);
      }
    );

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePath]);

  // Returns the save's own promise (rather than firing-and-forgetting it, like most callers here
  // only need) so the close-guard effect below can actually AWAIT it finishing before letting the
  // window close - a bare setTimeout-scheduled invoke() has no way to block window teardown, so
  // without this a close right after an edit could tear down the webview before the IPC call ever
  // reached Rust.
  // The path this file was just moved/renamed AWAY from (prepareFileMove) - nothing is saved there
  // any more, or the switch-files flush below would recreate a stale .edits.json at the old path
  // right after the real one travelled with the file.
  const movedAwayFromRef = useRef<string | null>(null);
  // True only after an actual edit mutation (scheduleAutosave) - never from setDuration seeding a
  // pristine 1-clip state while someone is simply watching a video. Prevents watching a video from
  // writing a fake .edits.json sidecar that makes VideoEditorHome label it "Continue editing".
  const dirtyRef = useRef<boolean>(false);
  const flushSave = useCallback((): Promise<void> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const current = stateRef.current;
    if (!dirtyRef.current || !sourcePath || !current || movedAwayFromRef.current === sourcePath) return Promise.resolve();
    dirtyRef.current = false;
    setIsSaving(true);
    return invoke("save_video_edit_state", { videoPath: sourcePath, json: JSON.stringify(current) })
      .then(() => {
        invalidateEditSummary(sourcePath);
        if (!dirtyRef.current) setIsSaving(false);
      })
      .catch((err) => {
        dirtyRef.current = true;
        setIsSaving(false);
        console.error("Failed to save video edit state:", err);
      });
  }, [sourcePath]);

  // Call right before the open file is moved or renamed: saves any pending edit to the current path
  // (so it travels with the file), then stops saving there. Resolves to an undo for a move that
  // then fails.
  const prepareFileMove = useCallback(async (): Promise<() => void> => {
    await flushSave();
    const path = sourcePath ?? null;
    movedAwayFromRef.current = path;
    return () => {
      if (movedAwayFromRef.current === path) movedAwayFromRef.current = null;
    };
  }, [flushSave, sourcePath]);

  const scheduleAutosave = useCallback(() => {
    dirtyRef.current = true;
    setIsSaving(true);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(flushSave, AUTOSAVE_DEBOUNCE_MS);
  }, [flushSave]);

  // Flush any pending save when switching files or unmounting so a trailing edit isn't lost.
  useEffect(() => {
    return () => {
      void flushSave();
    };
  }, [sourcePath, flushSave]);
  // Runs after the switch's cleanups above, so the moved-away path is only muted for that one flush
  // - a different file later taking the old name saves normally.
  useEffect(() => {
    movedAwayFromRef.current = null;
    dirtyRef.current = false;
    setIsSaving(false);
  }, [sourcePath]);

  // Guards the whole app window closing while this file's editor is open - mirrors
  // useDocsEditStore's own onCloseRequested guard (save-on-quit), plus a video-specific check the
  // docs editor has no equivalent of: closing mid-export would kill the ffmpeg child process
  // mid-write (see cancel_conversion), leaving a truncated "(edited)" file on disk with no
  // indication anything went wrong. Registered only while a file is actually open, same as the
  // docs editor's own version, so closing from anywhere else in the app is unaffected.
  useEffect(() => {
    if (!sourcePath) return;
    const removeGuard = addCloseGuard(async () => {
      if (hasActiveJobs()) {
        // Background exports (exportQueue.ts) - cancelled if the user goes ahead.
        if (!(await confirmCloseWithActiveExports())) return false;
      } else if (isExportingRef.current) {
        const shouldCancelAndClose = await ask(
          "A video export is still in progress. Closing now will cancel it, and the exported file will be incomplete.",
          { title: "Export in progress", kind: "warning" }
        );
        if (!shouldCancelAndClose) return false; // leave the window open - nothing else to do
        await invoke("cancel_conversion").catch(() => {}); // best-effort; proceeding to close either way
      }
      await flushSave();
      return true;
    });

    // The editor's own (foreground) export runs in this page.
    const removeBlocker = addReleaseBlocker(() => (isExportingRef.current ? "a video export is running" : null));

    setEditorCloseGuard(true);
    return () => {
      setEditorCloseGuard(false);
      removeGuard();
      removeBlocker();
    };
  }, [sourcePath, flushSave]);

  const setDuration = useCallback(
    (duration: number) => {
      if (sourcePath) registerSourceDuration(sourcePath, duration);
      // A project's "duration" is only its black preview canvas's - its timeline always comes from
      // the sidecar written when it was created, never a clip spanning the canvas itself.
      if (sourcePath && isVideoProjectPath(sourcePath)) return;
      setState((prev) => (prev ? prev : sourcePath ? createEmptyState(sourcePath, duration) : prev));
    },
    [sourcePath, registerSourceDuration]
  );

  const lastCommandRef = useRef<{ label: VideoEditCommand["label"]; at: number } | null>(null);
  const pushCommand = useCallback(
    (before: EditableFields, after: EditableFields, label: VideoEditCommand["label"]) => {
      // A recording never ends up with nothing to preview/export; a project may be emptied (it's
      // just an empty timeline waiting for media).
      if (after.clips.length === 0 && !(sourcePath && isVideoProjectPath(sourcePath))) return;
      const command: VideoEditCommand = { before, after, label };
      // Kept in step right away, not only once React re-renders (the effect mirroring `state`):
      // every operation builds its `after` from stateRef.current, so back-to-back edits in one
      // go - inserting several picked/dropped files in a row - would otherwise each start from
      // the same stale timeline and overwrite one another, leaving only the last one standing.
      if (stateRef.current) stateRef.current = { ...stateRef.current, ...applyCommand(command) };
      setState((prev) => (prev ? { ...prev, ...applyCommand(command), updatedAt: new Date().toISOString() } : prev));
      // A run of the same kind of edit in quick succession - a slider being dragged, a value being
      // nudged - is one undo step: it keeps the first edit's "before" and the latest "after".
      const now = Date.now();
      const merge = label.startsWith("edit-") && lastCommandRef.current?.label === label && now - lastCommandRef.current.at < EDIT_MERGE_MS;
      lastCommandRef.current = { label, at: now };
      setUndoStack((prev) => {
        const next = merge && prev.length > 0 && prev[prev.length - 1].label === label ? [...prev.slice(0, -1), { ...prev[prev.length - 1], after }] : [...prev, command];
        return next.length > MAX_UNDO_STEPS ? next.slice(next.length - MAX_UNDO_STEPS) : next;
      });
      setRedoStack([]);
      scheduleAutosave();
    },
    [scheduleAutosave, sourcePath]
  );

  // Snapshot helper - every pushCommand call needs the *other* two overlay arrays passed through
  // unchanged alongside whichever one an operation actually touches, so this is the one place that
  // shape is assembled rather than repeating `{ clips, textOverlays, imageOverlays }` at every call
  // site with the risk of one field silently missing from a future addition.
  const snapshot = (current: VideoEditState, patch: Partial<EditableFields>): EditableFields => {
    const merged: EditableFields = {
      clips: current.clips,
      textOverlays: current.textOverlays,
      imageOverlays: current.imageOverlays,
      blurOverlays: current.blurOverlays,
      audioOverlays: current.audioOverlays,
      pipOverlays: current.pipOverlays,
      adjustmentLayers: current.adjustmentLayers ?? [],
      chapters: current.chapters ?? [],
      videoAudioMuted: current.videoAudioMuted,
      videoAudioVolume: current.videoAudioVolume,
      videoAudioFx: current.videoAudioFx,
      master: current.master,
      hiddenVideoTracks: current.hiddenVideoTracks,
      captions: current.captions ?? null,
      screenStyle: current.screenStyle,
      pointerStyle: current.pointerStyle,
      keystrokeStyle: current.keystrokeStyle,
      scenes: current.scenes ?? [],
      canvas: current.canvas ?? null,
      edgeTransitions: current.edgeTransitions,
      cutSounds: current.cutSounds,
      ...patch,
    };
    const mergedScenes = merged.scenes ?? [];
    const synced = syncInlineScenes(merged.clips, mergedScenes);
    return synced.clips === merged.clips && synced.scenes === mergedScenes
      ? merged
      : { ...merged, clips: synced.clips, scenes: synced.scenes };
  };

  const splitAt = useCallback(
    (index: number, sourceTime: number) => {
      const current = stateRef.current;
      if (!current || current.clips[index]?.sceneId) return;
      const clips = splitClipAt(current.clips, index, sourceTime);
      if (clips === current.clips) return; // too close to an edge - no-op
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "split");
    },
    [pushCommand]
  );

  const deleteClipAt = useCallback(
    (index: number, rippleSync = false) => {
      const current = stateRef.current;
      // A recording never deletes down to nothing left (there'd be nothing to fall back on) - a
      // project may, since an empty project is just an empty timeline waiting for media.
      if (!current || (current.clips.length <= 1 && !(sourcePath && isVideoProjectPath(sourcePath)))) return;
      const removed = current.clips[index];
      if (!removed) return;
      const removedSceneId = removed.sceneId;
      const clips = deleteClipAtHandler(current.clips, index);
      if (clips === current.clips) return;
      const baseScenes = removedSceneId ? (current.scenes ?? []).filter((s) => s.id !== removedSceneId) : current.scenes ?? [];
      if (rippleSync) {
        let outStart = 0;
        for (let i = 0; i < index; i++) outStart += clipOutputDuration(current.clips[i]);
        const removedDur = clipOutputDuration(removed);
        const inlineSceneIds = new Set(clips.filter((c) => c.sceneId).map((c) => c.sceneId!));
        const shifted = rippleShiftTracks(
          {
            textOverlays: current.textOverlays,
            imageOverlays: current.imageOverlays,
            blurOverlays: current.blurOverlays,
            adjustmentLayers: current.adjustmentLayers ?? [],
            pipOverlays: current.pipOverlays,
            audioOverlays: current.audioOverlays,
            scenes: baseScenes,
          },
          [{ atOutputTime: outStart + removedDur, deltaSec: -removedDur }],
          inlineSceneIds
        );
        pushCommand(snapshot(current, {}), snapshot(current, { clips, ...shifted }), "delete");
        return;
      }
      pushCommand(snapshot(current, {}), snapshot(current, { clips, scenes: baseScenes }), "delete");
    },
    [pushCommand, sourcePath]
  );

  // Freeze frame / reverse (clip menu): the media they need is rendered by the caller first
  // (extract_frame_still / render_reversed_clip), then applied here as one undo step each.
  const freezeFrame = useCallback(
    (clipId: string, sourceTime: number, stillPath: string, seconds: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = insertFreezeFrameHandler(current.clips, clipId, sourceTime, stillPath, seconds);
      if (clips === current.clips) return;
      registerSourceDuration(stillPath, IMAGE_CLIP_MAX_SECONDS);
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "insert");
    },
    [pushCommand, registerSourceDuration]
  );
  const setClipReversed = useCallback(
    (clipId: string, reversedPath: string | null) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = reversedPath ? reverseClipHandler(current.clips, clipId, reversedPath) : unreverseClipHandler(current.clips, clipId);
      if (reversedPath) {
        const clip = current.clips.find((c) => c.id === clipId);
        if (clip) registerSourceDuration(reversedPath, clip.end - clip.start);
      }
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "edit-clip-effects");
    },
    [pushCommand, registerSourceDuration]
  );

  // A copy of one clip, effects and all, placed right after it.
  const duplicateClip = useCallback(
    (id: string) => {
      const current = stateRef.current;
      const index = current?.clips.findIndex((c) => c.id === id) ?? -1;
      if (!current || index < 0) return;
      const clips = insertClipHandler(current.clips, index + 1, { ...current.clips[index], id: crypto.randomUUID() });
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "insert");
    },
    [pushCommand]
  );

  const deleteClips = useCallback(
    (ids: string[], rippleSync = false) => {
      const current = stateRef.current;
      if (!current) return;
      const idSet = new Set(ids);
      const removedSceneIds = new Set(current.clips.filter((c) => idSet.has(c.id) && c.sceneId).map((c) => c.sceneId!));
      const clips = deleteClipsHandler(current.clips, ids);
      if (clips === current.clips) return;
      const baseScenes = removedSceneIds.size > 0 ? (current.scenes ?? []).filter((s) => !removedSceneIds.has(s.id)) : current.scenes ?? [];
      if (rippleSync) {
        const shifts: { atOutputTime: number; deltaSec: number }[] = [];
        let cursor = 0;
        for (const c of current.clips) {
          const d = clipOutputDuration(c);
          if (idSet.has(c.id)) shifts.push({ atOutputTime: cursor + d, deltaSec: -d });
          cursor += d;
        }
        const inlineSceneIds = new Set(clips.filter((c) => c.sceneId).map((c) => c.sceneId!));
        const shifted = rippleShiftTracks(
          {
            textOverlays: current.textOverlays,
            imageOverlays: current.imageOverlays,
            blurOverlays: current.blurOverlays,
            adjustmentLayers: current.adjustmentLayers ?? [],
            pipOverlays: current.pipOverlays,
            audioOverlays: current.audioOverlays,
            scenes: baseScenes,
          },
          shifts,
          inlineSceneIds
        );
        pushCommand(snapshot(current, {}), snapshot(current, { clips, ...shifted }), "delete");
        return;
      }
      // pushCommand refuses emptying a recording, same rule as deleteClipAt.
      pushCommand(snapshot(current, {}), snapshot(current, { clips, scenes: baseScenes }), "delete");
    },
    [pushCommand]
  );

  const duplicateClips = useCallback(
    (ids: string[]) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = duplicateClipsHandler(current.clips, ids, () => crypto.randomUUID());
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "insert");
    },
    [pushCommand]
  );

  // Paste (timelineClipboard.ts): copied clips go in at `atIndex`, copied overlays start at
  // `atTime` keeping their length (and their own keyframes, which are relative to their start).
  // Everything gets new ids; one undo step.
  const pasteItems = useCallback(
    (items: TimelineClipboardItems, atIndex: number, atTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      const total = totalOutputDuration(current.clips);
      const now = Date.now();
      const fresh = <T extends { id: string }>(o: T): T => ({ ...o, id: crypto.randomUUID(), ...("createdAt" in o ? { createdAt: now, updatedAt: now } : {}) });
      const clips = items.clips.length ? [...current.clips.slice(0, atIndex), ...items.clips.map(fresh), ...current.clips.slice(atIndex)] : current.clips;
      // After the clips go in, the timeline is longer; overlays are timed against that.
      const room = Math.max(0, (items.clips.length ? totalOutputDuration(clips) : total) - atTime);
      const retime = <T extends { id: string; startTime: number; endTime: number }>(o: T): T => {
        const length = Math.min(o.endTime - o.startTime, Math.max(0.1, room));
        return { ...fresh(o), startTime: atTime, endTime: atTime + length };
      };
      pushCommand(
        snapshot(current, {}),
        snapshot(current, {
          clips,
          textOverlays: [...current.textOverlays, ...items.textOverlays.map(retime)],
          imageOverlays: [...current.imageOverlays, ...items.imageOverlays.map(retime)],
          blurOverlays: [...current.blurOverlays, ...items.blurOverlays.map(retime)],
          pipOverlays: [...current.pipOverlays, ...items.pipOverlays.map(retime)],
          audioOverlays: [...current.audioOverlays, ...items.audioOverlays.map((o) => {
            const r = retime(o);
            // A sound can't play past the end of its own file.
            return { ...r, endTime: Math.min(r.endTime, r.startTime + Math.max(0.1, o.sourceDuration - o.trimStart)) };
          })],
          adjustmentLayers: [...(current.adjustmentLayers ?? []), ...items.adjustmentLayers.map(retime)],
        }),
        "insert"
      );
    },
    [pushCommand]
  );

  const setImageClipLengths = useCallback(
    (seconds: number) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips: setImageClipLengthsHandler(current.clips, seconds) }), "trim");
    },
    [pushCommand]
  );

  const trimSilenceForClip = useCallback(
    (clipId: string, silentRanges: { start: number; end: number }[]) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = removeSilentRangesHandler(current.clips, clipId, silentRanges);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "trim-silence");
    },
    [pushCommand]
  );

  const splitClipAtTimes = useCallback(
    (clipId: string, splitTimes: number[]) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = splitClipAtTimesHandler(current.clips, clipId, splitTimes);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "split");
    },
    [pushCommand]
  );

  const applyAutoZoomAtClicks = useCallback(
    (clipId: string, clicks: AutoZoomClick[]) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = applyAutoZoomAtClicksHandler(current.clips, clipId, clicks);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "auto-zoom");
    },
    [pushCommand]
  );

  const applyViewSwitchOverlays = useCallback(
    (clipId: string, events: ViewSwitchEvent[], webcamPath: string, clipOutputStart: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clip = current.clips.find((c) => c.id === clipId);
      if (!clip) return;
      const newOverlays = buildViewSwitchOverlays(events, clip.start, clip.end, clipOutputStart, clip.speed, webcamPath);
      if (newOverlays.length === 0) return;
      const pipOverlays = [...current.pipOverlays, ...newOverlays];
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays }), "view-switch-cut");
    },
    [pushCommand]
  );

  const reorderClip = useCallback(
    (fromIndex: number, toIndex: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = reorderClipHandler(current.clips, fromIndex, toIndex);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "reorder");
    },
    [pushCommand]
  );

  const reorderClips = useCallback(
    (ids: string[], insertBeforeIndex: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = reorderClipsHandler(current.clips, ids, insertBeforeIndex);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "reorder");
    },
    [pushCommand]
  );

  const resizeClipEdge = useCallback(
    (id: string, edge: "start" | "end", time: number, rippleSync = false) => {
      const current = stateRef.current;
      if (!current) return;
      const targetIndex = current.clips.findIndex((c) => c.id === id);
      const target = targetIndex >= 0 ? current.clips[targetIndex] : undefined;
      if (!target) return;
      if (target.sceneId) {
        const scene = (current.scenes ?? []).find((s) => s.id === target.sceneId);
        if (scene) {
          const newDur = Math.max(0.2, edge === "end" ? time - target.start : target.end - time);
          const nextScene = setSceneDuration(scene, newDur);
          const scenes = (current.scenes ?? []).map((s) => (s.id === scene.id ? nextScene : s));
          pushCommand(snapshot(current, {}), snapshot(current, { scenes }), "edit-scene");
          return;
        }
      }
      const maxEnd = getSourceDuration(target.sourcePath) ?? Number.POSITIVE_INFINITY;
      const clips = resizeClipEdgeHandler(current.clips, id, edge, maxEnd, time);
      if (rippleSync) {
        let outStart = 0;
        for (let i = 0; i < targetIndex; i++) outStart += clipOutputDuration(current.clips[i]);
        const oldDur = clipOutputDuration(target);
        const newDur = clipOutputDuration(clips[targetIndex]);
        const deltaSec = newDur - oldDur;
        if (Math.abs(deltaSec) > 1e-4) {
          const inlineSceneIds = new Set(clips.filter((c) => c.sceneId).map((c) => c.sceneId!));
          const shifted = rippleShiftTracks(
            {
              textOverlays: current.textOverlays,
              imageOverlays: current.imageOverlays,
              blurOverlays: current.blurOverlays,
              adjustmentLayers: current.adjustmentLayers ?? [],
              pipOverlays: current.pipOverlays,
              audioOverlays: current.audioOverlays,
              scenes: current.scenes ?? [],
            },
            [{ atOutputTime: outStart + oldDur, deltaSec }],
            inlineSceneIds
          );
          pushCommand(snapshot(current, {}), snapshot(current, { clips, ...shifted }), "trim");
          return;
        }
      }
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "trim");
    },
    [pushCommand, getSourceDuration]
  );

  const updateClipEffects = useCallback(
    (id: string, patch: ClipEffectsPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = updateClipHandler(current.clips, id, patch);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "edit-clip-effects");
    },
    [pushCommand]
  );

  const updateAllClipEffects = useCallback(
    (patch: ClipEffectsPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = current.clips.reduce((acc, clip) => updateClipHandler(acc, clip.id, patch), current.clips);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "edit-clip-effects");
    },
    [pushCommand]
  );

  const updateClipsEffects = useCallback(
    (ids: string[], patch: ClipEffectsPatch | ((clip: Clip) => ClipEffectsPatch | null)) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = ids.reduce((acc, id) => {
        const clip = acc.find((c) => c.id === id);
        const clipPatch = clip && (typeof patch === "function" ? patch(clip) : patch);
        return clipPatch ? updateClipHandler(acc, id, clipPatch) : acc;
      }, current.clips);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "edit-clip-effects");
    },
    [pushCommand]
  );

  // Total duration of the assembled/output timeline right now - the same quantity
  // VideoTimelineDocker derives as `totalOutputDuration` from its (possibly live-drag) render
  // clips, recomputed here from the last *committed* clips since overlay time edits are a
  // separate operation from an in-progress clip resize, never concurrent with one.
  // (end-start)/speed, not just (end-start), once a clip has a speed edit (Clip.speed's own doc
  // comment, videoEditTypes.ts) - a sped-up clip plays back in LESS output time than its source
  // range spans, so summing raw source ranges here would over-clamp every overlay's own end time
  // against a timeline length longer than the real one.
  const totalOutputDuration = (clips: Clip[]): number => clips.reduce((sum, c) => sum + clipOutputDuration(c), 0);

  const addTextOverlay = useCallback(
    (x: number, y: number, width: number, fontSize: number, startTime: number, endTime: number): string => {
      const current = stateRef.current;
      if (!current) return "";
      // New text lands on top of everything already placed.
      const overlay = { ...makeTextOverlay(x, y, width, fontSize, startTime, endTime), layer: layerInFront(current.imageOverlays, current.textOverlays, "") ?? undefined };
      const textOverlays = addOverlay(current.textOverlays, overlay);
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "add-text");
      return overlay.id;
    },
    [pushCommand]
  );

  const updateTextOverlayContent = useCallback(
    (id: string, patch: TextOverlayContentPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const textOverlays = updateOverlay<TextOverlay>(current.textOverlays, id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "edit-text");
    },
    [pushCommand]
  );

  const resizeTextOverlayTime = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      const textOverlays = resizeOverlayTime(current.textOverlays, id, edge, totalOutputDuration(current.clips), time);
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "edit-text");
    },
    [pushCommand]
  );

  const moveTextOverlayTime = useCallback(
    (id: string, newStartTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      const textOverlays = moveOverlayTime(current.textOverlays, id, newStartTime, totalOutputDuration(current.clips));
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "edit-text");
    },
    [pushCommand]
  );

  const deleteTextOverlay = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const textOverlays = deleteOverlay(current.textOverlays, id);
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "delete-text");
    },
    [pushCommand]
  );

  // Returns the new copy's id so the caller (VideoOverlayLayer, from either the right-click menu
  // or the style panel's Duplicate button) can immediately select it, same "hand the new id back"
  // shape addTextOverlay already uses for its own "select it right away" flow.
  const duplicateTextOverlay = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      if (!current) return "";
      const original = current.textOverlays.find((o) => o.id === id);
      if (!original) return "";
      const copy = duplicateOverlay(original);
      const textOverlays = addOverlay(current.textOverlays, copy);
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "add-text");
      return copy.id;
    },
    [pushCommand]
  );

  const bringTextOverlayToFront = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      // Past every other picture and text (overlayStack), and to that end of its own list.
      const layer = layerInFront(current.imageOverlays, current.textOverlays, id);
      if (layer === null) return;
      const textOverlays = bringOverlayToFront(current.textOverlays, id).map((o) => (o.id === id ? { ...o, layer, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "edit-text");
    },
    [pushCommand]
  );

  const sendTextOverlayToBack = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      // Past every other picture and text (overlayStack), and to that end of its own list.
      const layer = layerBehind(current.imageOverlays, current.textOverlays, id);
      if (layer === null) return;
      const textOverlays = sendOverlayToBack(current.textOverlays, id).map((o) => (o.id === id ? { ...o, layer, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { textOverlays }), "edit-text");
    },
    [pushCommand]
  );

  const addImageOverlay = useCallback(
    (src: string, x: number, y: number, width: number, height: number, startTime: number, endTime: number, asset?: OverlayAsset): string => {
      const current = stateRef.current;
      if (!current) return "";
      // A new picture lands on top of everything already placed, text included.
      const overlay = { ...makeImageOverlay(src, x, y, width, height, startTime, endTime, asset), layer: layerInFront(current.imageOverlays, current.textOverlays, "") ?? undefined };
      const imageOverlays = addOverlay(current.imageOverlays, overlay);
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays }), "add-image");
      return overlay.id;
    },
    [pushCommand]
  );

  const updateImageOverlayContent = useCallback(
    (id: string, patch: ImageOverlayContentPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const imageOverlays = updateOverlay<ImageOverlay>(current.imageOverlays, id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays }), "edit-image");
    },
    [pushCommand]
  );

  const resizeImageOverlayTime = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      const imageOverlays = resizeOverlayTime(current.imageOverlays, id, edge, totalOutputDuration(current.clips), time);
      // A split screen's cell trims the whole split screen.
      const layers = alignSplitTiming(splitLayersOf(current), { ...splitLayersOf(current), imageOverlays }, id);
      pushCommand(snapshot(current, {}), snapshot(current, layers), "edit-image");
    },
    [pushCommand]
  );

  const moveImageOverlayTime = useCallback(
    (id: string, newStartTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      const imageOverlays = moveOverlayTime(current.imageOverlays, id, newStartTime, totalOutputDuration(current.clips));
      // A split screen's cell moves the whole split screen.
      const layers = alignSplitTiming(splitLayersOf(current), { ...splitLayersOf(current), imageOverlays }, id);
      pushCommand(snapshot(current, {}), snapshot(current, layers), "edit-image");
    },
    [pushCommand]
  );

  const deleteImageOverlay = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const imageOverlays = deleteOverlay(current.imageOverlays, id);
      // The last cell of a split screen takes its backdrop along.
      pushCommand(snapshot(current, {}), snapshot(current, dropOrphanBackdrops({ ...splitLayersOf(current), imageOverlays })), "delete-image");
    },
    [pushCommand]
  );

  const duplicateImageOverlay = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      if (!current) return "";
      const original = current.imageOverlays.find((o) => o.id === id);
      if (!original) return "";
      const copy = duplicateOverlay(original);
      const imageOverlays = addOverlay(current.imageOverlays, copy);
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays }), "add-image");
      return copy.id;
    },
    [pushCommand]
  );

  const bringImageOverlayToFront = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      // Past every other picture and text (overlayStack), and to that end of its own list.
      const layer = layerInFront(current.imageOverlays, current.textOverlays, id);
      if (layer === null) return;
      const imageOverlays = bringOverlayToFront(current.imageOverlays, id).map((o) => (o.id === id ? { ...o, layer, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays }), "edit-image");
    },
    [pushCommand]
  );

  const sendImageOverlayToBack = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      // Past every other picture and text (overlayStack), and to that end of its own list.
      const layer = layerBehind(current.imageOverlays, current.textOverlays, id);
      if (layer === null) return;
      const imageOverlays = sendOverlayToBack(current.imageOverlays, id).map((o) => (o.id === id ? { ...o, layer, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays }), "edit-image");
    },
    [pushCommand]
  );

  const addImageOverlays = useCallback(
    (images: ImageOverlay[]): string[] => {
      const current = stateRef.current;
      if (!current || images.length === 0) return [];
      const top = layerInFront(current.imageOverlays, current.textOverlays, "") ?? 0;
      const placed = images.map((o, i) => ({ ...o, layer: top + i }));
      pushCommand(snapshot(current, {}), snapshot(current, { imageOverlays: [...current.imageOverlays, ...placed] }), "add-image");
      return placed.map((o) => o.id);
    },
    [pushCommand]
  );

  // Find & hide's result (objectFind.ts): blur regions and covers following every appearance of
  // something - one undo step.
  const addFoundCovers = useCallback(
    (covers: { blurs: BlurOverlay[]; images: ImageOverlay[] }) => {
      const current = stateRef.current;
      if (!current || covers.blurs.length + covers.images.length === 0) return;
      pushCommand(
        snapshot(current, {}),
        snapshot(current, { blurOverlays: [...current.blurOverlays, ...covers.blurs], imageOverlays: [...current.imageOverlays, ...covers.images] }),
        "find-hide"
      );
    },
    [pushCommand]
  );

  const addBlurOverlay = useCallback(
    (x: number, y: number, width: number, height: number, intensity: number, startTime: number, endTime: number): string => {
      const current = stateRef.current;
      if (!current) return "";
      const overlay = makeBlurOverlay(x, y, width, height, intensity, startTime, endTime);
      const blurOverlays = addOverlay(current.blurOverlays, overlay);
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "add-blur");
      return overlay.id;
    },
    [pushCommand]
  );

  const updateBlurOverlayContent = useCallback(
    (id: string, patch: BlurOverlayContentPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const blurOverlays = updateOverlay<BlurOverlay>(current.blurOverlays, id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "edit-blur");
    },
    [pushCommand]
  );

  const resizeBlurOverlayTime = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      const blurOverlays = resizeOverlayTime(current.blurOverlays, id, edge, totalOutputDuration(current.clips), time);
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "edit-blur");
    },
    [pushCommand]
  );

  const moveBlurOverlayTime = useCallback(
    (id: string, newStartTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      const blurOverlays = moveOverlayTime(current.blurOverlays, id, newStartTime, totalOutputDuration(current.clips));
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "edit-blur");
    },
    [pushCommand]
  );

  const deleteBlurOverlay = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const blurOverlays = deleteOverlay(current.blurOverlays, id);
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "delete-blur");
    },
    [pushCommand]
  );

  const duplicateBlurOverlay = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      if (!current) return "";
      const original = current.blurOverlays.find((o) => o.id === id);
      if (!original) return "";
      const copy = duplicateOverlay(original);
      const blurOverlays = addOverlay(current.blurOverlays, copy);
      pushCommand(snapshot(current, {}), snapshot(current, { blurOverlays }), "add-blur");
      return copy.id;
    },
    [pushCommand]
  );

  // ---- Stage scenes -----------------------------------------------------------------------------

  const addScene = useCallback(
    async (startTime: number, frame: { width: number; height: number }): Promise<{ id: string; startTime: number } | null> => {
      const requestedFor = sourcePathRef.current;
      const blankPath = await invoke<string>("get_blank_frame_image", {
        width: Math.max(2, Math.round(frame.width)),
        height: Math.max(2, Math.round(frame.height)),
      }).catch(() => null);
      if (sourcePathRef.current !== requestedFor) return null;
      const current = stateRef.current;
      if (!current) return null;
      const scene = makeStageScene({ startTime, frameWidth: frame.width, frameHeight: frame.height, like: sceneBefore(current.scenes, startTime) });
      if (blankPath) {
        registerSourceDuration(blankPath, IMAGE_CLIP_MAX_SECONDS);
        const dur = Math.max(0.2, sceneDuration(scene));
        const sceneClip: Clip = {
          id: crypto.randomUUID(),
          sourcePath: blankPath,
          start: 0,
          end: dur,
          muted: true,
          sceneId: scene.id,
        };
        const inserted = insertInlineSceneClip(current.clips, startTime, sceneClip, () => crypto.randomUUID());
        const nextScene = { ...scene, startTime: inserted.startTime };
        pushCommand(
          snapshot(current, {}),
          snapshot(current, { clips: inserted.clips, scenes: [...(current.scenes ?? []), nextScene] }),
          "add-scene"
        );
        return { id: scene.id, startTime: inserted.startTime };
      }
      pushCommand(snapshot(current, {}), snapshot(current, { scenes: [...(current.scenes ?? []), scene] }), "add-scene");
      return { id: scene.id, startTime: scene.startTime };
    },
    [pushCommand, registerSourceDuration]
  );

  const updateScene = useCallback(
    (id: string, edit: (scene: StageScene) => StageScene) => {
      const current = stateRef.current;
      const scene = current?.scenes?.find((s) => s.id === id);
      if (!current || !scene) return;
      const next = edit(scene);
      if (next === scene) return;
      pushCommand(snapshot(current, {}), snapshot(current, { scenes: (current.scenes ?? []).map((s) => (s.id === id ? next : s)) }), "edit-scene");
    },
    [pushCommand]
  );

  const moveSceneTime = useCallback(
    (id: string, startTime: number) => updateScene(id, (s) => ({ ...s, startTime: Math.max(0, startTime) })),
    [updateScene]
  );

  const deleteScene = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const nextScenes = (current.scenes ?? []).filter((s) => s.id !== id);
      const linkedIdx = current.clips.findIndex((c) => c.sceneId === id);
      const canDropClip =
        linkedIdx >= 0 && (current.clips.length > 1 || Boolean(sourcePath && isVideoProjectPath(sourcePath)));
      const nextClips = canDropClip ? deleteClipAtHandler(current.clips, linkedIdx) : current.clips;
      pushCommand(snapshot(current, {}), snapshot(current, { clips: nextClips, scenes: nextScenes }), "delete-scene");
    },
    [pushCommand, sourcePath]
  );

  const duplicateScene = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      const original = current?.scenes?.find((s) => s.id === id);
      if (!current || !original) return "";
      const linkedIdx = current.clips.findIndex((c) => c.sceneId === id);
      const copy = duplicateStageScene(original, original.startTime + original.beats.reduce((sum, b) => sum + b.hold, 0));
      if (linkedIdx >= 0) {
        const origClip = current.clips[linkedIdx];
        const copyClip: Clip = {
          ...origClip,
          id: crypto.randomUUID(),
          sceneId: copy.id,
          transitionIn: undefined,
          cutSound: undefined,
        };
        const nextClips = insertClipHandler(current.clips, linkedIdx + 1, copyClip);
        pushCommand(
          snapshot(current, {}),
          snapshot(current, { clips: nextClips, scenes: [...(current.scenes ?? []), copy] }),
          "add-scene"
        );
        return copy.id;
      }
      pushCommand(snapshot(current, {}), snapshot(current, { scenes: [...(current.scenes ?? []), copy] }), "add-scene");
      return copy.id;
    },
    [pushCommand]
  );

  const toggleScenePlacement = useCallback(
    async (id: string, frame: { width: number; height: number }): Promise<number | null> => {
      const current = stateRef.current;
      const scene = current?.scenes?.find((s) => s.id === id);
      if (!current || !scene) return null;
      const linkedIdx = current.clips.findIndex((c) => c.sceneId === id);
      if (linkedIdx >= 0) {
        // Inline -> Overlay: remove its dedicated clip slot so the scene overlays on top of media.
        const canDropClip = current.clips.length > 1 || Boolean(sourcePath && isVideoProjectPath(sourcePath));
        if (!canDropClip) return scene.startTime;
        const nextClips = deleteClipAtHandler(current.clips, linkedIdx);
        const remainingTotal = totalOutputDuration(nextClips);
        const dur = sceneDuration(scene);
        const clampedStart = remainingTotal > 0 ? Math.max(0, Math.min(scene.startTime, Math.max(0, remainingTotal - dur))) : 0;
        const nextScenes = (current.scenes ?? []).map((s) => (s.id === id ? { ...s, startTime: clampedStart } : s));
        pushCommand(snapshot(current, {}), snapshot(current, { clips: nextClips, scenes: nextScenes }), "edit-scene");
        return clampedStart;
      }
      // Overlay -> Inline: allocate a blank-frame slot side-by-side on the main timeline.
      const requestedFor = sourcePathRef.current;
      const blankPath = await invoke<string>("get_blank_frame_image", {
        width: Math.max(2, Math.round(frame.width)),
        height: Math.max(2, Math.round(frame.height)),
      }).catch(() => null);
      if (!blankPath || sourcePathRef.current !== requestedFor) return null;
      const latest = stateRef.current;
      const latestScene = latest?.scenes?.find((s) => s.id === id);
      if (!latest || !latestScene) return null;
      registerSourceDuration(blankPath, IMAGE_CLIP_MAX_SECONDS);
      const sceneClip: Clip = {
        id: crypto.randomUUID(),
        sourcePath: blankPath,
        start: 0,
        end: Math.max(0.2, sceneDuration(latestScene)),
        muted: true,
        sceneId: latestScene.id,
      };
      const inserted = insertInlineSceneClip(latest.clips, latestScene.startTime, sceneClip, () => crypto.randomUUID());
      const nextScenes = (latest.scenes ?? []).map((s) => (s.id === id ? { ...s, startTime: inserted.startTime } : s));
      pushCommand(snapshot(latest, {}), snapshot(latest, { clips: inserted.clips, scenes: nextScenes }), "edit-scene");
      return inserted.startTime;
    },
    [pushCommand, registerSourceDuration, sourcePath]
  );

  const addAdjustmentLayer = useCallback(
    (startTime: number, endTime: number, patch?: AdjustmentLayerPatch): string => {
      const current = stateRef.current;
      if (!current) return "";
      const layer = makeAdjustmentLayer(startTime, endTime, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers: [...(current.adjustmentLayers ?? []), layer] }), "add-adjustment");
      return layer.id;
    },
    [pushCommand]
  );

  const updateAdjustmentLayer = useCallback(
    (id: string, patch: AdjustmentLayerPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const adjustmentLayers = updateOverlay<AdjustmentLayer>(current.adjustmentLayers ?? [], id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers }), "edit-adjustment");
    },
    [pushCommand]
  );

  const resizeAdjustmentLayerTime = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      const adjustmentLayers = resizeOverlayTime(current.adjustmentLayers ?? [], id, edge, totalOutputDuration(current.clips), time);
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers }), "edit-adjustment");
    },
    [pushCommand]
  );

  const moveAdjustmentLayerTime = useCallback(
    (id: string, newStartTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      const adjustmentLayers = moveOverlayTime(current.adjustmentLayers ?? [], id, newStartTime, totalOutputDuration(current.clips));
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers }), "edit-adjustment");
    },
    [pushCommand]
  );

  const deleteAdjustmentLayer = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers: deleteOverlay(current.adjustmentLayers ?? [], id) }), "delete-adjustment");
    },
    [pushCommand]
  );

  const duplicateAdjustmentLayer = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      const original = current?.adjustmentLayers?.find((l) => l.id === id);
      if (!current || !original) return "";
      const now = Date.now();
      const copy: AdjustmentLayer = { ...original, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
      pushCommand(snapshot(current, {}), snapshot(current, { adjustmentLayers: [...current.adjustmentLayers, copy] }), "add-adjustment");
      return copy.id;
    },
    [pushCommand]
  );

  const setChapters = useCallback(
    (chapters: VideoChapter[]) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { chapters }), "edit-chapters");
    },
    [pushCommand]
  );

  const addAudioOverlay = useCallback(
    (src: string, sourceDuration: number, startTime: number, endTime: number, extras?: NewAudioOverlayExtras): string => {
      const current = stateRef.current;
      if (!current) return "";
      const overlay = { ...makeAudioOverlay(src, sourceDuration, startTime, endTime), ...extras };
      const audioOverlays = addOverlay(current.audioOverlays, overlay);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "add-audio");
      return overlay.id;
    },
    [pushCommand]
  );

  const detachVideoAudio = useCallback(
    (tracks: { src: string; sourceDuration: number; startTime: number; endTime: number; label?: string }[]) => {
      const current = stateRef.current;
      if (!current || tracks.length === 0) return;
      // Replace, don't stack: a previous detach's overlays would otherwise keep playing underneath
      // the new ones. User-added music (not from a detach) is left alone.
      let audioOverlays = current.audioOverlays.filter((o) => !isDetachedAudioOverlay(o));
      for (const t of tracks) audioOverlays = addOverlay(audioOverlays, { ...makeAudioOverlay(t.src, t.sourceDuration, t.startTime, t.endTime, t.label), detached: true });
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays, videoAudioMuted: true }), "detach-audio");
    },
    [pushCommand]
  );

  const updateAudioOverlayContent = useCallback(
    (id: string, patch: AudioOverlayContentPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const audioOverlays = updateOverlay<AudioOverlay>(current.audioOverlays, id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-audio");
    },
    [pushCommand]
  );

  // Beat sync: every image clip fitted to end `everyBeats` beats after it starts (beatSync.ts),
  // against all music tracks' beats - one undo step.
  const cutImagesOnBeat = useCallback(
    (everyBeats: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = fitImageClipsToBeats(current.clips, beatOutputTimes(current.audioOverlays), everyBeats);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "trim");
    },
    [pushCommand]
  );

  const resizeAudioOverlayTimeCb = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      // Only the file's own length bounds an audio overlay's end - it may run past the video's end
      // (shown dimmed on the lane; export's amix stops at the video's own length).
      const audioOverlays = resizeAudioOverlayTime(current.audioOverlays, id, edge, Number.POSITIVE_INFINITY, time);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-audio");
    },
    [pushCommand]
  );

  const moveAudioOverlayTime = useCallback(
    (id: string, newStartTime: number) => {
      const current = stateRef.current;
      if (!current) return;
      // Free to hang past the video's end (see resizeAudioOverlayTimeCb), but it has to start inside
      // it - unless there are no pictures at all, where the audio is the timeline.
      const latestStart = current.clips.length === 0 ? Number.POSITIVE_INFINITY : Math.max(0, totalOutputDuration(current.clips) - MIN_AUDIO_START_ROOM_SEC);
      const audioOverlays = moveOverlayTime(current.audioOverlays, id, Math.min(newStartTime, latestStart), Number.POSITIVE_INFINITY);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-audio");
    },
    [pushCommand]
  );

  const deleteAudioOverlay = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const audioOverlays = deleteOverlay(current.audioOverlays, id);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "delete-audio");
    },
    [pushCommand]
  );

  const duplicateAudioOverlay = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      if (!current) return "";
      const original = current.audioOverlays.find((o) => o.id === id);
      if (!original) return "";
      const copy = duplicateTimedOverlay(original, totalOutputDuration(current.clips));
      const audioOverlays = addOverlay(current.audioOverlays, copy);
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "add-audio");
      return copy.id;
    },
    [pushCommand]
  );

  const repeatAudioOverlayToFill = useCallback(
    (id: string, until: number, fadeOutSec?: number) => {
      const current = stateRef.current;
      if (!current) return;
      const original = current.audioOverlays.find((o) => o.id === id);
      if (!original) return;
      const part = original.endTime - original.startTime;
      if (part < 0.1 || until - original.endTime < 0.05) return;
      const fadeOut = fadeOutSec ?? original.fadeOutSec;
      const now = Date.now();
      let audioOverlays = current.audioOverlays.map((o) => (o.id === id ? { ...o, fadeOutSec: undefined, updatedAt: now } : o));
      let pieces = 0;
      // A frame's slack, so float rounding never leaves a sliver of a repeat at the end.
      for (let t = original.endTime; t < until - 0.05 && pieces < 1000; t += part, pieces++) {
        const last = t + part >= until - 0.05;
        audioOverlays = addOverlay(audioOverlays, {
          ...original,
          id: crypto.randomUUID(),
          startTime: t,
          endTime: last ? until : t + part,
          fadeInSec: undefined,
          fadeOutSec: last ? fadeOut : undefined,
          createdAt: now,
          updatedAt: now,
        });
      }
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "add-audio");
    },
    [pushCommand]
  );

  const addPipOverlay = useCallback(
    (sourcePath: string, sourceDuration: number, x: number, y: number, width: number, height: number, startTime: number, endTime: number): string => {
      const current = stateRef.current;
      if (!current) return "";
      // Onto the lowest video track that's free for its time - over anything already there.
      const overlay = { ...makePipOverlay(sourcePath, sourceDuration, x, y, width, height, startTime, endTime), track: freeTrack(current.pipOverlays, startTime, endTime) };
      const pipOverlays = addOverlay(current.pipOverlays, overlay);
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays }), "add-pip");
      return overlay.id;
    },
    [pushCommand]
  );

  // Lifts a webcam bubble baked into `sourcePath` off the picture: one layer per clip of that
  // recording, exactly over the bubble (its crop is the bubble, its box the same spot), so nothing
  // changes until its background is replaced. Clips that don't show the recording as it was - re-timed,
  // reversed, cropped, panned or mirrored - are skipped (the bubble isn't where it was there). One undo
  // step; returns the new layers' ids, earliest first.
  const liftWebcamBubble = useCallback(
    (sourcePath: string, region: { x: number; y: number; width: number; height: number; shape: PipShape; cornerRadius?: number }): string[] => {
      const current = stateRef.current;
      if (!current) return [];
      const sourceDuration = getSourceDuration(sourcePath) ?? current.duration;
      const crop = { x: region.x, y: region.y, width: region.width, height: region.height };
      const pieces: { start: number; end: number; trimStart: number }[] = [];
      let at = 0;
      for (const c of current.clips) {
        const length = clipOutputDuration(c);
        const plays = Math.abs((c.speed ?? 1) - 1) < 1e-6 && !c.speedRamp && !c.reversedFrom && !c.crop && !c.kenBurns && !c.flipHorizontal;
        if (c.sourcePath === sourcePath && plays && length > 0.05) pieces.push({ start: at, end: at + length, trimStart: c.start });
        at += length;
      }
      if (pieces.length === 0) return [];
      const track = freeTrack(current.pipOverlays, pieces[0].start, pieces[pieces.length - 1].end);
      const layers: PipOverlay[] = pieces.map((p) => ({
        ...makePipOverlay(sourcePath, sourceDuration, region.x, region.y, region.width, region.height, p.start, p.end),
        trimStart: p.trimStart,
        shape: region.shape,
        cornerRadius: region.cornerRadius,
        crop,
        bakedBubble: true,
        track,
      }));
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays: [...current.pipOverlays, ...layers] }), "add-pip");
      return layers.map((l) => l.id);
    },
    [pushCommand, getSourceDuration]
  );

  // B-roll: videos laid over the main one, full frame, one after another from `startTime` on the
  // lowest video track free for all of them (videoTracks.ts) - one undo step. Silent; their own
  // sound can be switched on per layer. Returns the new layers' ids.
  const addVideoLayers = useCallback(
    async (paths: string[], startTime: number): Promise<string[]> => {
      const durations = await Promise.all(paths.map(fetchDuration));
      const items = paths.flatMap((sourcePath, i) => (durations[i] ? [{ sourcePath, sourceDuration: durations[i]! }] : []));
      const current = stateRef.current;
      if (!current || items.length === 0) return [];
      const end = totalOutputDuration(current.clips);
      let at = Math.max(0, Math.min(startTime, end - MIN_BROLL_SECONDS));
      const placed: { sourcePath: string; sourceDuration: number; start: number; end: number }[] = [];
      for (const item of items) {
        if (at >= end - 0.05) break;
        const length = Math.min(item.sourceDuration, end - at);
        placed.push({ ...item, start: at, end: at + length });
        at += length;
      }
      if (placed.length === 0) return [];
      const track = freeTrack(current.pipOverlays, placed[0].start, placed[placed.length - 1].end);
      const layers: PipOverlay[] = placed.map((p) => ({ ...makePipOverlay(p.sourcePath, p.sourceDuration, 0, 0, 1, 1, p.start, p.end), shape: "rectangle", track }));
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays: [...current.pipOverlays, ...layers] }), "add-pip");
      return layers.map((l) => l.id);
    },
    [pushCommand]
  );

  // A video track's eye toggle (hiddenVideoTracks) - off in the preview and the export.
  const setVideoTrackHidden = useCallback(
    (track: number, hidden: boolean) => {
      const current = stateRef.current;
      if (!current) return;
      const others = (current.hiddenVideoTracks ?? []).filter((t) => t !== track);
      const hiddenVideoTracks = hidden ? [...others, track].sort((a, b) => a - b) : others;
      pushCommand(snapshot(current, {}), snapshot(current, { hiddenVideoTracks: hiddenVideoTracks.length > 0 ? hiddenVideoTracks : undefined }), "edit-video-tracks");
    },
    [pushCommand]
  );

  // Whole-video settings: one undo step per change (a dragged slider's run merges into one).
  const setScreenStyle = useCallback(
    (screenStyle: ScreenStyle | null) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { screenStyle }), "edit-screen-style");
    },
    [pushCommand]
  );
  const setEdgeTransition = useCallback(
    (edge: TransitionEdge, transition: ClipTransitionIn | null) => {
      const current = stateRef.current;
      if (!current) return;
      const next: EdgeTransitions = { ...(current.edgeTransitions ?? {}) };
      if (transition) next[edge] = transition;
      else delete next[edge];
      const edgeTransitions = next.intro || next.outro ? next : undefined;
      pushCommand(snapshot(current, {}), snapshot(current, { edgeTransitions }), "edit-edge-transition");
    },
    [pushCommand]
  );
  const setEdgeSound = useCallback(
    (edge: TransitionEdge, sound: string | null | undefined) => {
      const current = stateRef.current;
      if (!current) return;
      const sounds = { ...(current.edgeTransitions?.sounds ?? {}) };
      if (sound === undefined) delete sounds[edge];
      else sounds[edge] = sound;
      const edgeTransitions: EdgeTransitions = { ...(current.edgeTransitions ?? {}) };
      if (Object.keys(sounds).length) edgeTransitions.sounds = sounds;
      else delete edgeTransitions.sounds;
      pushCommand(snapshot(current, {}), snapshot(current, { edgeTransitions }), "edit-cut-sounds");
    },
    [pushCommand]
  );
  const setCutSounds = useCallback(
    (patch: Partial<CutSounds> | null) => {
      const current = stateRef.current;
      if (!current) return;
      const cutSounds = patch === null ? undefined : { ...DEFAULT_CUT_SOUNDS, ...(current.cutSounds ?? {}), on: true, ...patch };
      pushCommand(snapshot(current, {}), snapshot(current, { cutSounds }), "edit-cut-sounds");
    },
    [pushCommand]
  );
  const updatePointerStyle = useCallback(
    (patch: Partial<PointerStyle>) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { pointerStyle: { ...(current.pointerStyle ?? {}), ...patch } }), "edit-screen-style");
    },
    [pushCommand]
  );
  const updateKeystrokeStyle = useCallback(
    (patch: Partial<KeystrokeStyle>) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { keystrokeStyle: { ...(current.keystrokeStyle ?? {}), ...patch } }), "edit-screen-style");
    },
    [pushCommand]
  );

  const addSplitScreen = useCallback(
    (cells: SplitScreenCell[], startTime: number, endTime: number, backdropColor: string | null, group?: SplitScreenGroup): string[] => {
      const current = stateRef.current;
      if (!current || cells.length === 0) return [];
      const member = (cell: number, shotAspect = 1) => (group ? { split: { group: group.id, cell, settings: group.settings, shotAspect } } : {});
      // Picture cells are picture overlays, cropped (centred) to fill their cell like a video
      // cell's cover fit; video cells are picture-in-picture layers.
      const frameAspect = cells[0]?.frameAspect ?? 16 / 9;
      const pictures = cells
        .map((c, cell) => ({ c, cell }))
        .filter(({ c }) => c.image)
        .map(({ c, cell }) => {
          const box = (c.width / c.height) * frameAspect;
          const img = c.image!.width / Math.max(1, c.image!.height);
          const centred = img > box ? { width: box / img, height: 1 } : { width: 1, height: img / box };
          const crop = c.crop ?? { x: (1 - centred.width) / 2, y: (1 - centred.height) / 2, ...centred };
          return {
            ...makeImageOverlay(c.sourcePath, c.x, c.y, c.width, c.height, startTime, endTime),
            cropX: crop.x,
            cropY: crop.y,
            cropWidth: crop.width,
            cropHeight: crop.height,
            ...(c.mask ? { mask: c.mask } : {}),
            ...member(cell, c.shotAspect),
            // A picture's corner radius is a fraction of the frame's height, a PiP's of its box's.
            ...(c.cornerRadius > 0 ? { cornerRadius: c.cornerRadius * c.height } : {}),
          };
        });
      const pips = cells
        .map((c, cell) => ({ c, cell }))
        .filter(({ c }) => !c.image)
        .map(({ c, cell }) => ({
        ...makePipOverlay(c.sourcePath, c.sourceDuration, c.x, c.y, c.width, c.height, startTime, endTime),
        shape: (c.cornerRadius > 0 ? "rounded" : "rectangle") as PipOverlay["shape"],
        ...(c.cornerRadius > 0 ? { cornerRadius: c.cornerRadius } : {}),
        // Never past the end of its own source.
        trimStart: Math.max(0, Math.min(c.trimStart, c.sourceDuration - (endTime - startTime))),
        muted: c.muted,
        ...(c.crop ? { crop: c.crop } : {}),
        ...(c.mask ? { mask: c.mask } : {}),
        ...member(cell, c.shotAspect),
      }));
      // The gap colour beneath the cells (a picture would sit over the video cells - splitGroups.ts).
      const backdrop = backdropColor ? [splitBackdrop(backdropColor, startTime, endTime, member(-1).split)] : [];
      // Edited in the panel: the earlier version of this split screen goes, in the same step.
      const keep = <T extends { split?: { group: string } }>(o: T) => !(group?.replace && o.split?.group === group.id);
      pushCommand(
        snapshot(current, {}),
        snapshot(current, {
          pipOverlays: [...current.pipOverlays.filter(keep), ...pips],
          imageOverlays: [...current.imageOverlays.filter(keep), ...pictures],
          adjustmentLayers: [...backdrop, ...(current.adjustmentLayers ?? []).filter(keep)],
        }),
        group?.replace ? "edit-split" : "add-pip"
      );
      return [...pips.map((p) => p.id), ...pictures.map((p) => p.id)];
    },
    [pushCommand]
  );

  const updateSplitGroup = useCallback(
    (change: SplitChange, frameAspect: number) => {
      const current = stateRef.current;
      if (!current) return;
      const next = relayoutSplitGroups(current.pipOverlays, current.imageOverlays, frameAspect, frameAspect, change);
      pushCommand(snapshot(current, {}), snapshot(current, next), "edit-split");
    },
    [pushCommand]
  );

  // Split screens made before their layers carried a group become rearrangeable - recognised once
  // the frame they're laid out on is known (adoptLegacySplits). Not an edit of the user's, so no
  // undo step; just saved.
  const adoptSplitGroups = useCallback(
    (frameAspect: number) => {
      const current = stateRef.current;
      if (!current) return;
      const adopted = adoptLegacySplits(splitLayersOf(current), frameAspect);
      if (!adopted) return;
      const next = { ...current, ...adopted };
      stateRef.current = next;
      setState(next);
      scheduleAutosave();
    },
    [scheduleAutosave]
  );

  const setCanvas = useCallback(
    (canvas: CanvasFormat | null, from: { width: number; height: number }, to: { width: number; height: number }) => {
      const current = stateRef.current;
      if (!current) return;
      const moved = remapLayers(
        { textOverlays: current.textOverlays, imageOverlays: current.imageOverlays, blurOverlays: current.blurOverlays, pipOverlays: current.pipOverlays, adjustmentLayers: current.adjustmentLayers ?? [] },
        from,
        to
      );
      const split = relayoutSplitGroups(moved.pipOverlays, moved.imageOverlays, from.width / from.height, to.width / to.height);
      pushCommand(snapshot(current, {}), snapshot(current, { ...moved, ...split, canvas }), "edit-canvas");
    },
    [pushCommand]
  );

  const insertHighlightIntro = useCallback(
    (introClips: Clip[], into: ClipTransitionIn | null, keepMusicInPlace: boolean) => {
      const current = stateRef.current;
      if (!current || introClips.length === 0) return;
      const shift = introClips.reduce((sum, c) => sum + clipOutputDuration(c), 0);
      const later = <T extends { startTime: number; endTime: number }>(o: T): T => ({ ...o, startTime: o.startTime + shift, endTime: o.endTime + shift });
      const [first, ...rest] = current.clips;
      const firstShot = first ? (into ? { ...first, transitionIn: into } : first) : undefined;
      pushCommand(
        snapshot(current, {}),
        snapshot(current, {
          clips: [...introClips, ...(firstShot ? [firstShot] : []), ...rest],
          textOverlays: current.textOverlays.map(later),
          imageOverlays: current.imageOverlays.map(later),
          blurOverlays: current.blurOverlays.map(later),
          pipOverlays: current.pipOverlays.map(later),
          adjustmentLayers: (current.adjustmentLayers ?? []).map(later),
          audioOverlays: keepMusicInPlace ? current.audioOverlays : current.audioOverlays.map(later),
        }),
        "insert"
      );
    },
    [pushCommand]
  );

  const updatePipOverlayContent = useCallback(
    (id: string, patch: PipOverlayContentPatch) => {
      const current = stateRef.current;
      if (!current) return;
      const pipOverlays = updateOverlay<PipOverlay>(current.pipOverlays, id, patch);
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays }), "edit-pip");
    },
    [pushCommand]
  );

  const resizePipOverlayTimeCb = useCallback(
    (id: string, edge: "start" | "end", time: number) => {
      const current = stateRef.current;
      if (!current) return;
      const pipOverlays = resizePipOverlayTime(current.pipOverlays, id, edge, totalOutputDuration(current.clips), time);
      const layers = alignSplitTiming(splitLayersOf(current), { ...splitLayersOf(current), pipOverlays }, id);
      pushCommand(snapshot(current, {}), snapshot(current, layers), "edit-pip");
    },
    [pushCommand]
  );

  const movePipOverlayTime = useCallback(
    (id: string, newStartTime: number, track?: number) => {
      const current = stateRef.current;
      if (!current) return;
      // A split screen's cell moves the whole split screen.
      const layers = alignSplitTiming(splitLayersOf(current), { ...splitLayersOf(current), pipOverlays: moveOverlayTime(current.pipOverlays, id, newStartTime, totalOutputDuration(current.clips)) }, id);
      // Dragged up or down onto another video track, too - then numbered without gaps.
      if (track === undefined) {
        pushCommand(snapshot(current, {}), snapshot(current, layers), "edit-pip");
        return;
      }
      const retracked = layers.pipOverlays.map((o) => (o.id === id ? { ...o, track: Math.max(1, Math.round(track)) } : o));
      const compact = compactTracks(retracked, current.hiddenVideoTracks);
      pushCommand(snapshot(current, {}), snapshot(current, { ...layers, pipOverlays: compact.layers, hiddenVideoTracks: compact.hidden }), "edit-pip");
    },
    [pushCommand]
  );

  const deletePipOverlay = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      // A split screen's cell just goes - nothing after it moves up.
      const isCell = !!current.pipOverlays.find((o) => o.id === id)?.split;
      const compact = compactTracks(isCell ? current.pipOverlays.filter((o) => o.id !== id) : deletePipOverlayAndCloseGap(current.pipOverlays, id), current.hiddenVideoTracks);
      // The last cell of a split screen takes its backdrop along.
      const layers = dropOrphanBackdrops({ ...splitLayersOf(current), pipOverlays: compact.layers });
      pushCommand(snapshot(current, {}), snapshot(current, { ...layers, hiddenVideoTracks: compact.hidden }), "delete-pip");
    },
    [pushCommand]
  );

  const splitAudioOverlay = useCallback(
    (id: string, outputTime: number): string => {
      const current = stateRef.current;
      if (!current) return "";
      const audioOverlays = splitAudioOverlayAt(current.audioOverlays, id, outputTime);
      if (audioOverlays === current.audioOverlays) return "";
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-audio");
      const index = audioOverlays.findIndex((o) => o.id === id);
      return audioOverlays[index + 1]?.id ?? "";
    },
    [pushCommand]
  );

  const splitPipOverlay = useCallback(
    (id: string, outputTime: number): string => {
      const current = stateRef.current;
      if (!current) return "";
      const pipOverlays = splitPipOverlayAt(current.pipOverlays, id, outputTime);
      if (pipOverlays === current.pipOverlays) return "";
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays }), "edit-pip");
      const index = pipOverlays.findIndex((o) => o.id === id);
      return pipOverlays[index + 1]?.id ?? "";
    },
    [pushCommand]
  );

  const duplicatePipOverlay = useCallback(
    (id: string): string => {
      const current = stateRef.current;
      if (!current) return "";
      const original = current.pipOverlays.find((o) => o.id === id);
      if (!original) return "";
      const copy = duplicateTimedOverlay(original, totalOutputDuration(current.clips));
      const pipOverlays = addOverlay(current.pipOverlays, copy);
      pushCommand(snapshot(current, {}), snapshot(current, { pipOverlays }), "add-pip");
      return copy.id;
    },
    [pushCommand]
  );

  const setVideoAudioMuted = useCallback(
    (muted: boolean) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { videoAudioMuted: muted }), "edit-track-audio");
    },
    [pushCommand]
  );

  const setVideoAudioVolume = useCallback(
    (volume: number) => {
      const current = stateRef.current;
      if (!current) return;
      const clamped = Math.max(0, Math.min(1, volume));
      pushCommand(snapshot(current, {}), snapshot(current, { videoAudioVolume: clamped }), "edit-track-audio");
    },
    [pushCommand]
  );

  // The video sound's mixer effects (audioFx.ts).
  const setVideoAudioFx = useCallback(
    (fx: AudioFx | undefined) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { videoAudioFx: tidyFx(fx) }), "edit-mixer");
    },
    [pushCommand]
  );

  const setMaster = useCallback(
    (master: MasterBus | undefined) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(snapshot(current, {}), snapshot(current, { master: isNeutralMaster(master) ? undefined : master }), "edit-master");
    },
    [pushCommand]
  );

  const applySoundPro = useCallback(
    (patch: SoundProPatch) => {
      const current = stateRef.current;
      if (!current) return;
      pushCommand(
        snapshot(current, {}),
        snapshot(current, { ...patch, videoAudioFx: tidyFx(patch.videoAudioFx), master: isNeutralMaster(patch.master) ? undefined : patch.master }),
        "sound-pro"
      );
    },
    [pushCommand]
  );

  const applyStudioPolish = useCallback(
    (patch: StudioPolishPatch): { zoomedClicks: number; removedGaps: number; removedSec: number } => {
      const current = stateRef.current;
      if (!current) return { zoomedClicks: 0, removedGaps: 0, removedSec: 0 };

      const before = snapshot(current, {});
      let clips = patch.soundPro ? patch.soundPro.clips : current.clips;
      let zoomedClicks = 0;
      let removedGaps = 0;
      let removedSec = 0;

      if (patch.autoZoomClips && patch.autoZoomClips.length > 0) {
        for (const item of patch.autoZoomClips) {
          if (item.clicks.length === 0) continue;
          const next = applyAutoZoomAtClicksHandler(clips, item.clipId, item.clicks);
          if (next !== clips) {
            clips = next;
            zoomedClicks += item.clicks.length;
          }
        }
      }

      if (patch.silentRangesBySource) {
        // Iterate over a snapshot of clip IDs (including any clips created by auto-zoom above)
        // so silence removal trims every matching clip in the timeline, not just clips[0].
        const clipSnapshot = [...clips];
        for (const clip of clipSnapshot) {
          const allRanges = patch.silentRangesBySource[clip.sourcePath];
          if (!allRanges || allRanges.length === 0) continue;
          const within = allRanges
            .map((r) => ({ start: Math.max(r.start, clip.start), end: Math.min(r.end, clip.end) }))
            .filter((r) => r.end - r.start >= 0.25);
          if (within.length === 0) continue;
          const next = removeSilentRangesHandler(clips, clip.id, within);
          if (next !== clips) {
            clips = next;
            removedGaps += within.length;
            removedSec += within.reduce((sum, r) => sum + (r.end - r.start), 0);
          }
        }
      }

      const nextPatch: Partial<EditableFields> = { clips };
      if ("screenStyle" in patch) nextPatch.screenStyle = patch.screenStyle;
      if (patch.soundPro) {
        nextPatch.audioOverlays = patch.soundPro.audioOverlays;
        nextPatch.videoAudioFx = tidyFx(patch.soundPro.videoAudioFx);
        nextPatch.master = isNeutralMaster(patch.soundPro.master) ? undefined : patch.soundPro.master;
      }
      if (patch.pointerStyle) {
        nextPatch.pointerStyle = { ...(current.pointerStyle ?? {}), ...patch.pointerStyle };
      }
      if (patch.keystrokeStyle) {
        nextPatch.keystrokeStyle = { ...(current.keystrokeStyle ?? {}), ...patch.keystrokeStyle };
      }
      if (patch.brandLogoOverlay) {
        const totalDur = Math.max(
          1,
          clips.reduce((sum, c) => sum + Math.max(0.1, (c.end - c.start) / (c.speed || 1)), 0)
        );
        const now = Date.now();
        const existingIdx = current.imageOverlays.findIndex(
          (o) => o.src === patch.brandLogoOverlay!.src
        );
        const logoSpec = patch.brandLogoOverlay;
        if (existingIdx >= 0) {
          const updated = [...current.imageOverlays];
          updated[existingIdx] = {
            ...updated[existingIdx],
            x: logoSpec.x,
            y: logoSpec.y,
            width: logoSpec.width,
            height: logoSpec.height,
            opacity: logoSpec.opacity,
            startTime: 0,
            endTime: totalDur,
            updatedAt: now,
          };
          nextPatch.imageOverlays = updated;
        } else {
          const newLogo: ImageOverlay = {
            id: `brand-logo-${now}`,
            src: logoSpec.src,
            x: logoSpec.x,
            y: logoSpec.y,
            width: logoSpec.width,
            height: logoSpec.height,
            opacity: logoSpec.opacity,
            cornerRadius: 0,
            rotation: 0,
            shadow: false,
            startTime: 0,
            endTime: totalDur,
            createdAt: now,
            updatedAt: now,
          };
          nextPatch.imageOverlays = [...current.imageOverlays, newLogo];
        }
      }

      const after = snapshot(current, nextPatch);
      const changed =
        after.clips !== before.clips ||
        after.screenStyle !== before.screenStyle ||
        after.audioOverlays !== before.audioOverlays ||
        after.videoAudioFx !== before.videoAudioFx ||
        after.master !== before.master ||
        after.pointerStyle !== before.pointerStyle ||
        after.keystrokeStyle !== before.keystrokeStyle ||
        after.imageOverlays !== before.imageOverlays;

      if (changed) {
        pushCommand(before, after, "studio-polish");
      }
      return { zoomedClicks, removedGaps, removedSec };
    },
    [pushCommand]
  );

  // A point drag streams updates - pushCommand folds a quick run of them into one undo step.
  const setAudioGain = useCallback(
    (id: string, gain: GainPoint[] | undefined) => {
      const current = stateRef.current;
      if (!current) return;
      const audioOverlays = current.audioOverlays.map((o) => (o.id === id ? { ...o, gain: gain && gain.length > 0 ? gain : undefined, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-automation");
    },
    [pushCommand]
  );

  // One mixer strip's change, applied to every piece of that track (audioChannelKey) - one undo step.
  const updateAudioChannel = useCallback(
    (channelKey: string, patch: Partial<Pick<AudioOverlay, "volume" | "muted" | "fx">>) => {
      const current = stateRef.current;
      if (!current) return;
      const tidy = "fx" in patch ? { ...patch, fx: tidyFx(patch.fx) } : patch;
      const audioOverlays = current.audioOverlays.map((o) => (audioChannelKey(o) === channelKey ? { ...o, ...tidy, updatedAt: Date.now() } : o));
      pushCommand(snapshot(current, {}), snapshot(current, { audioOverlays }), "edit-mixer");
    },
    [pushCommand]
  );

  const setCaptionTranscripts = useCallback(
    (language: string, transcripts: Record<string, CaptionWord[]>, options?: { captionsEnabled?: boolean }) => {
      const current = stateRef.current;
      if (!current) return;
      const existing = current.captions;
      // A first transcript made just to edit by (the Transcript panel) leaves burned-in captions
      // off until the user turns them on; an existing track keeps whatever it was set to.
      const settings = existing?.settings ?? { ...defaultCaptionSettings(), enabled: options?.captionsEnabled ?? true };
      const captions: CaptionTrack = {
        language,
        transcripts: { ...(existing?.transcripts ?? {}), ...transcripts },
        settings,
      };
      pushCommand(snapshot(current, {}), snapshot(current, { captions }), "edit-captions");
    },
    [pushCommand]
  );

  // Edit by transcript (TranscriptEditorPanel): removes source ranges from specific clips as one
  // undo step - see cutClipRanges (videoEditHandlers.ts) and transcriptEdit.ts for how word
  // selections and pause tightening become these ranges.
  const cutClipRanges = useCallback(
    (cuts: { clipId: string; start: number; end: number }[]) => {
      const current = stateRef.current;
      if (!current) return;
      const clips = cutClipRangesHandler(current.clips, cuts);
      if (clips === current.clips) return;
      pushCommand(snapshot(current, {}), snapshot(current, { clips }), "edit-transcript");
    },
    [pushCommand]
  );

  const updateCaptionSettings = useCallback(
    (patch: Partial<CaptionSettings>) => {
      const current = stateRef.current;
      if (!current?.captions) return;
      const captions: CaptionTrack = { ...current.captions, settings: { ...current.captions.settings, ...patch } };
      pushCommand(snapshot(current, {}), snapshot(current, { captions }), "edit-captions");
    },
    [pushCommand]
  );

  const editCaptionLine = useCallback(
    (line: CaptionLine, text: string) => {
      const current = stateRef.current;
      if (!current?.captions) return;
      const captions = replaceCaptionLineText(current.captions, line, text);
      if (captions === current.captions) return;
      pushCommand(snapshot(current, {}), snapshot(current, { captions }), "edit-captions");
    },
    [pushCommand]
  );

  const clearCaptions = useCallback(() => {
    const current = stateRef.current;
    if (!current?.captions) return;
    pushCommand(snapshot(current, {}), snapshot(current, { captions: null }), "edit-captions");
  }, [pushCommand]);

  const insertClipAt = useCallback(
    async (newClipSourcePath: string, atIndex: number): Promise<boolean> => {
      const current = stateRef.current;
      // `current == null` here means the edit store hasn't finished loading/seeding yet (a real
      // possible race right after opening a file), which would silently swallow every insert.
      if (!current) return false;
      // Captured before the await below - if the user switches to a different video while a
      // duration lookup is in flight, sourcePathRef.current no longer matches this by the time we
      // come back, and the insert (meant for the file open when the drag happened) must be
      // dropped instead of landing on whatever file happens to be open now. Without this,
      // `stateRef.current` after the await still looks perfectly valid - it's just the NEW file's
      // state - so the insert would silently land in the wrong video's edit history.
      const requestedForSourcePath = sourcePath;
      let duration = getSourceDuration(newClipSourcePath);
      if (duration == null) {
        duration = await fetchDuration(newClipSourcePath);
        if (duration == null) return false; // couldn't read this file - nothing to insert
        if (sourcePathRef.current !== requestedForSourcePath) return false; // switched files mid-lookup
        registerSourceDuration(newClipSourcePath, duration);
      }
      if (sourcePathRef.current !== requestedForSourcePath) return false; // switched files mid-lookup
      const latest = stateRef.current;
      if (!latest) return false;
      // An image clip starts at a slideshow-friendly length rather than its (very long) maximum.
      const end = isImageClipPath(newClipSourcePath) ? Math.min(duration, DEFAULT_IMAGE_CLIP_SECONDS) : duration;
      const newClip: Clip = { id: crypto.randomUUID(), sourcePath: newClipSourcePath, start: 0, end };
      const clips = insertClipHandler(latest.clips, atIndex, newClip);
      pushCommand(snapshot(latest, {}), snapshot(latest, { clips }), "insert");
      return true;
    },
    [pushCommand, getSourceDuration, registerSourceDuration, sourcePath]
  );

  // The new media plays from its start for as long as the old clip ran (or all of it, if it's
  // shorter), so the rest of the timeline doesn't shift. Look and motion carry over; what only
  // made sense for the old file's own content - a reversed render, a noise sample - doesn't.
  const replaceClipSource = useCallback(
    async (id: string, newSourcePath: string) => {
      const requestedForSourcePath = sourcePath; // same mid-lookup file-switch guard as insertClipAt
      let duration = getSourceDuration(newSourcePath);
      if (duration == null) {
        duration = await fetchDuration(newSourcePath);
        if (duration == null || sourcePathRef.current !== requestedForSourcePath) return;
        registerSourceDuration(newSourcePath, duration);
      }
      if (sourcePathRef.current !== requestedForSourcePath) return;
      const latest = stateRef.current;
      const old = latest?.clips.find((c) => c.id === id);
      if (!latest || !old) return;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { reversedFrom, ...kept } = old;
      if (kept.audioCleanup?.noiseSample) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { noiseSample, ...cleanup } = kept.audioCleanup;
        kept.audioCleanup = cleanup;
      }
      const sourceLength = old.end - old.start;
      const replaced: Clip = { ...kept, sourcePath: newSourcePath, start: 0, end: Math.min(duration, sourceLength) };
      const clips = latest.clips.map((c) => (c.id === id ? replaced : c));
      pushCommand(snapshot(latest, {}), snapshot(latest, { clips }), "replace-clip");
    },
    [pushCommand, getSourceDuration, registerSourceDuration, sourcePath]
  );

  const undo = useCallback(() => {
    lastCommandRef.current = null;
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const command = stack[stack.length - 1];
    // In step right away, as pushCommand keeps it - the next edit builds on what's undone.
    if (stateRef.current) stateRef.current = { ...stateRef.current, ...command.before };
    setState((prev) => (prev ? { ...prev, ...command.before, updatedAt: new Date().toISOString() } : prev));
    setUndoStack(stack.slice(0, -1));
    setRedoStack([...redoStackRef.current, command]);
    scheduleAutosave();
  }, [scheduleAutosave, setUndoStack, setRedoStack]);

  const redo = useCallback(() => {
    lastCommandRef.current = null;
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    const command = stack[stack.length - 1];
    if (stateRef.current) stateRef.current = { ...stateRef.current, ...applyCommand(command) };
    setState((prev) => (prev ? { ...prev, ...applyCommand(command), updatedAt: new Date().toISOString() } : prev));
    setRedoStack(stack.slice(0, -1));
    setUndoStack([...undoStackRef.current, command]);
    scheduleAutosave();
  }, [scheduleAutosave, setUndoStack, setRedoStack]);

  const saveSnapshot = useCallback(
    (name?: string): VideoEditSnapshot | null => {
      const current = stateRef.current;
      if (!current) return null;
      const { snapshots: nextSnapshots, created } = appendVideoSnapshot(
        current.snapshots ?? [],
        name,
        snapshot(current, {})
      );
      const updated: VideoEditState = {
        ...current,
        snapshots: nextSnapshots,
        updatedAt: new Date().toISOString(),
      };
      stateRef.current = updated;
      setState(updated);
      scheduleAutosave();
      return created;
    },
    [scheduleAutosave]
  );

  const restoreSnapshot = useCallback(
    (id: string): boolean => {
      const current = stateRef.current;
      if (!current) return false;
      const target = (current.snapshots ?? []).find((s) => s.id === id);
      if (!target) return false;
      pushCommand(snapshot(current, {}), cloneEditableFields(target.state), "restore-snapshot");
      return true;
    },
    [pushCommand]
  );

  const deleteSnapshot = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const nextSnapshots = removeVideoSnapshot(current.snapshots ?? [], id);
      if (nextSnapshots.length === (current.snapshots ?? []).length) return;
      const updated: VideoEditState = {
        ...current,
        snapshots: nextSnapshots,
        updatedAt: new Date().toISOString(),
      };
      stateRef.current = updated;
      setState(updated);
      scheduleAutosave();
    },
    [scheduleAutosave]
  );

  // Surfaces export_trimmed_video's progress (it runs through the same run_conversion machinery
  // every other conversion does, so it emits the same 'conversion-progress' event, keyed by the
  // primary file's path regardless of how many distinct source files the export actually reads
  // from - see export_trimmed_video's own comment on `progress_key`) filtered down to this file,
  // so the Save button can show real percentage instead of just a spinner.
  useEffect(() => {
    if (!sourcePath) return;
    let unlisten: (() => void) | undefined;
    listen<ConversionProgressPayload>("conversion-progress", (event) => {
      if (event.payload.input_path !== sourcePath) return;
      if (event.payload.status === "completed" || event.payload.status === "failed") {
        setExportProgress(null);
      } else {
        setExportProgress(event.payload.progress);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [sourcePath]);

  // `videoPixelSize` is the primary file's native pixel resolution - the caller (VideoTimelineDocker)
  // already reads it off the same hidden capture <video> it uses for thumbnails, since
  // TextOverlay/ImageOverlay only ever store position/size as frame-relative fractions (see
  // videoEditTypes.ts) and rendering an overlay to a real PNG needs real pixel dimensions.
  // Overlays whose own render comes back null (empty text, zero-size box, an image that failed to
  // decode) are just skipped rather than failing the whole export.
  // Builds everything one export of the timeline needs - overlays rendered to pictures, blur and
  // picture-in-picture boxes in output pixels, adjustment layers with their masks, captions,
  // chapters - from the timeline as it is right now. The background export queue (exportQueue.ts)
  // renders it later while editing carries on, so nothing here may read the timeline again.
  // `timelinePixelSize` is the primary file's native resolution: TextOverlay/ImageOverlay keep
  // position/size as frame fractions, and rendering an overlay to a real PNG needs real pixels.
  // Overlays whose render comes back null (empty text, zero-size box, an image that failed to
  // decode) are skipped rather than failing the export.
  const prepareExport = useCallback(
    async (timelinePixelSize: { width: number; height: number } | null, options?: ExportOptions, override?: VideoEditState): Promise<ExportJobPayload | null> => {
      const saved = override ?? stateRef.current;
      if (!sourcePath || !saved) return null;
      // Sound with no pictures saves as a video of a blank screen (blankClipsFor).
      // Sound or scenes with no clips save as a video of the blank canvas they play on.
      const canvasOnly = saved.clips.length === 0 && isVideoProjectPath(sourcePath) && canvasEndTime(saved) > 0;
      const current = canvasOnly ? { ...saved, clips: blankClipsFor(await ensureBlankFrame(sourcePath), canvasEndTime(saved), IMAGE_CLIP_MAX_SECONDS) } : saved;
      if (current.clips.length === 0) return null;
      // Overlays, blur regions, picture-in-picture and captions are laid out on the FINAL frame -
      // the platform format's when one is chosen (export fits the video into it first).
      const videoPixelSize = options?.outputFrame ? { width: options.outputFrame.width, height: options.outputFrame.height } : timelinePixelSize;
      const overlays: {
        dataBase64: string;
        x: number;
        y: number;
        startTime: number;
        endTime: number;
        animation: string;
        keyframes?: ExportKeyframe[];
        frames?: { unique: string[]; sequence: number[]; fps: number };
        blendMode?: string;
        onFrame?: boolean;
      }[] = [];
      if (videoPixelSize) {
        // With a Screen Style, text and pictures are laid out on the picture in the frame's hole
        // (as the preview places them) but composited over the frame itself, so they can sit on
        // the padding around it: drawn at the hole's size, then moved to where it is.
        const content = current.screenStyle ? screenContentRect(videoPixelSize.width, videoPixelSize.height, current.screenStyle) : null;
        const { width: pxW, height: pxH } = content ?? videoPixelSize;
        // Animated overlays are drawn at the rate export reads them at - the video's own (a 60fps
        // recording's titles move at 60), so a frame sequence lines up with the video frame for frame.
        const fps = await invoke<number>("get_export_frame_rate", { sourcePaths: current.clips.map((c) => c.sourcePath) }).catch(() => 30);
        // Keyframes in the export's terms: absolute output seconds, and the rendered PNG's own
        // top-left in pixels (offset from the overlay's x/y by however the renderer padded it).
        const exportKeyframes = (o: { x: number; y: number; startTime: number; keyframes?: OverlayKeyframe[] }, xPx: number, yPx: number) =>
          o.keyframes && o.keyframes.length > 0
            ? o.keyframes.map((k) => ({
                time: o.startTime + k.time,
                x: xPx + (k.x - o.x) * pxW,
                y: yPx + (k.y - o.y) * pxH,
                scale: k.scale,
                opacity: k.opacity,
                easing: k.easing,
              }))
            : undefined;
        // A canvas draws a title in the fallback face if its own isn't loaded yet.
        await loadTitleFonts(current.textOverlays.map((o) => o.fontFamily));
        const yieldToMain = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        // Bottom of the pile first (overlayStack), each composited over the ones before - the
        // preview stacks text and pictures the same way. Yields between entries so large animated
        // overlay renders never freeze the UI thread.
        const stack = overlayStack(current.imageOverlays, current.textOverlays);
        for (let idx = 0; idx < stack.length; idx++) {
          const entry = stack[idx];
          if (stack.length > 1) {
            options?.onPrepProgress?.(`Overlays ${idx + 1}/${stack.length}…`);
            // eslint-disable-next-line no-await-in-loop
            await yieldToMain();
          }
          if (entry.kind === "image") {
            const o = entry.o;
            const blendMode = exportBlendMode(o.blendMode);
            if (o.asset) {
              // A shape/animated element burns in as a frame sequence of its own animation -
              // drawn by the same function as the preview (videoAssets.ts).
              // eslint-disable-next-line no-await-in-loop
              const seq = await renderAssetFrames(o, pxW, pxH, fps);
              if (seq)
                overlays.push({
                  dataBase64: "",
                  x: seq.xPx,
                  y: seq.yPx,
                  startTime: o.startTime,
                  endTime: o.endTime,
                  animation: exportOverlayAnimation(o.animation),
                  keyframes: exportKeyframes(o, seq.xPx, seq.yPx),
                  frames: { unique: seq.unique, sequence: seq.sequence, fps },
                  blendMode,
                });
              continue;
            }
            if (imageOverlayAnimates(o)) {
              // A revealing picture (imageReveal.ts) or one whose mask opens (layerMask.ts) burns in
              // as a frame sequence.
              // eslint-disable-next-line no-await-in-loop
              const seq = await renderImageRevealFrames(o, pxW, pxH, fps);
              if (seq)
                overlays.push({
                  dataBase64: "",
                  x: seq.xPx,
                  y: seq.yPx,
                  startTime: o.startTime,
                  endTime: o.endTime,
                  animation: exportOverlayAnimation(o.animation),
                  keyframes: exportKeyframes(o, seq.xPx, seq.yPx),
                  frames: { unique: seq.unique, sequence: seq.sequence, fps },
                  blendMode,
                });
              continue;
            }
            // eslint-disable-next-line no-await-in-loop
            const rendered = await renderImageOverlayToPng(o, pxW, pxH);
            if (rendered) overlays.push({ dataBase64: rendered.dataUrl, x: rendered.xPx, y: rendered.yPx, startTime: o.startTime, endTime: o.endTime, animation: exportOverlayAnimation(o.animation), keyframes: exportKeyframes(o, rendered.xPx, rendered.yPx), blendMode });
            continue;
          }
          const o = entry.o;
          const blendMode = exportBlendMode(o.blendMode);
          if (isTextReveal(o.animation)) {
            // Letter-by-letter titles burn in as a frame sequence (textReveal.ts).
            // eslint-disable-next-line no-await-in-loop
            const seq = await renderTextRevealFrames(o, pxW, pxH, fps);
            if (seq)
              overlays.push({
                dataBase64: "",
                x: seq.xPx,
                y: seq.yPx,
                startTime: o.startTime,
                endTime: o.endTime,
                animation: "none",
                keyframes: exportKeyframes(o, seq.xPx, seq.yPx),
                frames: { unique: seq.unique, sequence: seq.sequence, fps },
                blendMode,
              });
            continue;
          }
          const rendered = renderTextOverlayToPng(o, pxW, pxH);
          if (rendered) overlays.push({ dataBase64: rendered.dataUrl, x: rendered.xPx, y: rendered.yPx, startTime: o.startTime, endTime: o.endTime, animation: exportOverlayAnimation(o.animation), keyframes: exportKeyframes(o, rendered.xPx, rendered.yPx), blendMode });
        }
        if (content)
          for (const ov of overlays) {
            ov.x += content.x;
            ov.y += content.y;
            ov.keyframes = ov.keyframes?.map((k) => ({ ...k, x: k.x + content.x, y: k.y + content.y }));
            ov.onFrame = true;
          }
      }

      // A plain rectangle has no fixed content to pre-render (it depends on whatever the
      // underlying frame looks like at each instant), so it just resolves position/size to real
      // output pixels and lets Rust build the crop+blur+overlay filter chain directly off the
      // video's own decoded frames. Anything else - ellipse, rounded corners, or rotated - gets a
      // black/white mask PNG (renderBlurMaskToPng) that Rust applies via `alphamerge`. `sigma` is
      // the preview's own Gaussian (CSS blur) in output pixels; keyframes (a motion track) move it.
      const blurOverlays = videoPixelSize
        ? current.blurOverlays.map((o) => {
            const W = videoPixelSize.width;
            const H = videoPixelSize.height;
            const base = {
              x: Math.round(o.x * W),
              y: Math.round(o.y * H),
              width: Math.round(o.width * W),
              height: Math.round(o.height * H),
              intensity: o.intensity,
              sigma: Math.max(0, o.intensity) * BLUR_SIGMA_FRACTION * H,
              startTime: o.startTime,
              endTime: o.endTime,
              maskDataBase64: undefined as string | undefined,
              keyframes: undefined as ExportKeyframe[] | undefined,
            };
            const mask = blurNeedsMask(o) ? renderBlurMaskToPng(o, W, H) : null;
            const placed = mask ? { ...base, x: mask.xPx, y: mask.yPx, width: mask.widthPx, height: mask.heightPx, maskDataBase64: mask.dataUrl } : base;
            // The region has to fit in the frame (export crops it out of each frame).
            placed.width = Math.max(2, Math.min(W, placed.width));
            placed.height = Math.max(2, Math.min(H, placed.height));
            if (o.keyframes && o.keyframes.length > 0) {
              const dx = placed.x - o.x * W;
              const dy = placed.y - o.y * H;
              placed.keyframes = o.keyframes.map((k) => ({ time: o.startTime + k.time, x: k.x * W + dx, y: k.y * H + dy, scale: 1, opacity: 1, easing: k.easing }));
            } else if (!placed.maskDataBase64) {
              // A still rectangle is cut to the part of it that's on the frame.
              const x0 = Math.max(0, placed.x);
              const y0 = Math.max(0, placed.y);
              placed.width = Math.max(2, Math.min(W, placed.x + placed.width) - x0);
              placed.height = Math.max(2, Math.min(H, placed.y + placed.height) - y0);
              placed.x = Math.min(x0, W - placed.width);
              placed.y = Math.min(y0, H - placed.height);
            }
            return placed;
          })
        : [];

      // No client-side rendering step for PiP either (unlike text/image) - there's no picture to
      // pre-render (it depends on the pip source's own decoded frames at each instant), so this
      // just resolves position/size to real output pixels and lets Rust build the
      // trim+scale+mask+overlay filter chain directly (see pip_overlay_chain, conversion.rs).
      // Bottom track first - the order export composites in (videoTracks.ts); hidden tracks left out.
      const pipOverlays = videoPixelSize
        ? await Promise.all(stackOrder(current.pipOverlays.filter((o) => !isTrackHidden(current.hiddenVideoTracks, pipTrack(o)))).map(async (o) => {
            const cutout = o.cutout?.sourcePath === o.sourcePath ? o.cutout : undefined;
            const wPx = Math.round(o.width * videoPixelSize.width);
            const hPx = Math.round(o.height * videoPixelSize.height);
            // A revealing mask moves per frame; the layer's own shape stays the still mask.
            const maskMotion = revealMaskMotion(o, wPx, hPx);
            return {
            sourcePath: o.sourcePath,
            x: Math.round(o.x * videoPixelSize.width),
            y: Math.round(o.y * videoPixelSize.height),
            width: Math.round(o.width * videoPixelSize.width),
            height: Math.round(o.height * videoPixelSize.height),
            shape: o.shape,
            cornerRadius: o.cornerRadius,
            // A cut-out of just a region (a baked-in webcam bubble) is already cropped to it.
            crop: cutout?.region ? undefined : o.crop,
            trimStart: o.trimStart,
            startTime: o.startTime,
            endTime: o.endTime,
            // Collapsed to a single 0..1 number for Rust (no separate muted flag) - same
            // "0.0 when muted, otherwise the real level" convention effective_video_volume
            // already uses (conversion.rs) for the primary track's own mute/volume pair.
            volume: (o.muted ?? true) ? 0 : o.volume,
            blendMode: exportBlendMode(o.blendMode),
            fx: fxForExport(o.fx),
            opacity: Math.max(0, Math.min(1, o.opacity ?? 1)),
            ...exportFades(o),
            // A cut-out stands in for the source's picture (and replaces any keying).
            cutoutPath: cutout?.path,
            cutoutBackground: cutout ? await cutoutBackgroundForExport(cutout.background, wPx, hPx, cutout.region ?? o.crop) : null,
            chromaKey: cutout ? null : chromaKeyForExport(o.chromaKey),
            // The shape and mask as one grey picture the size of the box - drawn by the same code
            // as the preview's mask (layerMask.ts).
            maskDataBase64: maskMotion
              ? hasShapeOrMask({ shape: o.shape })
                ? layerMaskGreyPng({ shape: o.shape, cornerRadius: o.cornerRadius }, wPx, hPx)
                : undefined
              : hasShapeOrMask(o)
                ? layerMaskGreyPng({ shape: o.shape, cornerRadius: o.cornerRadius, mask: o.mask }, wPx, hPx)
                : undefined,
            maskMotion,
            };
          }))
        : [];

      // No client-side rendering step for audio - these pass straight through to Rust, which reads
      // the source files directly and builds the amix/afade/adelay chain itself. Ducked music gets
      // the same speech envelope the preview plays (musicDucking.ts).
      const speech = current.audioOverlays.some(isDucked) ? await computeSpeechTimeline(current) : [];
      // A cleaned-up track exports from its cleaned file - the one the preview plays.
      const cleanedSrc = new Map<string, string>();
      for (const o of current.audioOverlays) {
        // eslint-disable-next-line no-await-in-loop
        if (!o.muted && isCleaned(o)) cleanedSrc.set(o.id, await cleanedTrackPath(o));
      }
      // Fades as played: each piece's own, its crossfades and its click-proof edges (audioJoins.ts).
      const fades = joinFades(current.audioOverlays);
      const audioOverlays = current.audioOverlays
        .filter((o) => !o.muted)
        .map((o) => ({
          sourcePath: cleanedSrc.get(o.id) ?? o.src,
          startTime: o.startTime,
          endTime: o.endTime,
          trimStart: o.trimStart,
          volume: o.volume,
          fadeIn: (fades.get(o.id) ?? NO_FADES).fadeIn,
          fadeOut: (fades.get(o.id) ?? NO_FADES).fadeOut,
          fadeInCurve: (fades.get(o.id) ?? NO_FADES).fadeInCurve,
          fadeOutCurve: (fades.get(o.id) ?? NO_FADES).fadeOutCurve,
          duck: duckEnvelopeFor(o, speech),
          fx: fxForExport(o.fx),
          gain: automationForExport(o),
        }));
      // Sound on every cut (cutSounds.ts) + Stage beat SFX (stageSounds.ts): each cue as one more
      // piece of audio, mixed cleanly into the exported soundtrack.
      const totalOut = totalOutputDuration(current.clips);
      const pushSfxPieces = async (cues: ReturnType<typeof cutSoundCues>, volume: number) => {
        if (cues.length === 0 || volume <= 0) return;
        const pieces = await cutSoundPieces(cues, totalOut, builtinSfxFile);
        for (const piece of pieces) {
          audioOverlays.push({
            sourcePath: piece.sourcePath,
            startTime: piece.startTime,
            endTime: piece.endTime,
            trimStart: piece.trimStart,
            volume,
            // A sound cut short (at the video's edges) gets the click-proof edge fade.
            fadeIn: piece.trimStart > 0 ? EDGE_FADE_SEC : 0,
            fadeOut: EDGE_FADE_SEC,
            fadeInCurve: "equalPower" as const,
            fadeOutCurve: "equalPower" as const,
            duck: undefined,
            fx: null,
            gain: null,
          });
        }
      };
      if (current.cutSounds?.on && !current.cutSounds.muted && current.cutSounds.volume > 0) {
        await pushSfxPieces(cutSoundCues(current.clips, current.edgeTransitions, current.cutSounds), current.cutSounds.volume);
      }
      const beatSfxCues = stageSoundCues(current.scenes);
      if (beatSfxCues.length > 0) {
        await pushSfxPieces(beatSfxCues, 0.78);
      }

      // Captions go to Rust as a finished ASS script (burned in last, with libass) rather than
      // per-line PNGs - hundreds of timed lines, each re-drawn per word for emphasis, is exactly
      // what a subtitle renderer is for and far too many overlay inputs for the PNG path.
      const captionLines = current.captions?.settings.enabled ? buildCaptionLines(current.clips, current.captions) : [];
      const captionsAss =
        videoPixelSize && current.captions && captionLines.length > 0
          ? buildCaptionsAss(captionLines, current.captions.settings, videoPixelSize.width, videoPixelSize.height)
          : null;

      const adjustmentLayers = videoPixelSize
        ? (current.adjustmentLayers ?? []).map((l) => adjustmentLayerExport(l, videoPixelSize.width, videoPixelSize.height)).filter((l) => l !== null)
        : [];

      // Stage scenes: each rendered here, frame by frame, by the same renderer as the preview, at the
      // final frame's size and the export's rate (composited before the screen frame goes round it).
      const stageLayers: StageLayerSpec[] = [];
      if (videoPixelSize && (current.scenes?.length ?? 0) > 0) {
        const fps = await invoke<number>("get_export_frame_rate", { sourcePaths: current.clips.map((c) => c.sourcePath) }).catch(() => 30);
        const { renderStageForExport } = await import("../utils/stage/stageExport");
        const totalScenes = current.scenes!.length;
        for (let si = 0; si < totalScenes; si++) {
          const scene = current.scenes![si];
          options?.onPrepProgress?.(`Scene ${si + 1}/${totalScenes}…`);
          // eslint-disable-next-line no-await-in-loop
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          // eslint-disable-next-line no-await-in-loop
          stageLayers.push(await renderStageForExport(scene, { width: videoPixelSize.width, height: videoPixelSize.height, fps }));
        }
      }
      options?.onPrepProgress?.("Queuing export…");

      // Screen-recording polish (screenPolish.ts): the frame around the edited picture and the
      // shortcut chips, both on the final frame, and each clip's drawn pointer.
      const recordings = await loadClipRecordings(current.clips);
      const screenStyle = await screenStyleExport(current, videoPixelSize);
      const keystrokes = videoPixelSize ? keystrokesForExport(current, recordings, videoPixelSize) : null;

      return {
        args: {
          outputBasePath: sourcePath,
          segments: await withPointerLayers(await withGradeLuts(toKeepSegments(current.clips), current.clips), current.clips, current, recordings),
          overlays,
          blurOverlays,
          audioOverlays,
          pipOverlays,
          audioMuted: current.videoAudioMuted,
          audioVolume: current.videoAudioVolume,
          videoWidth: timelinePixelSize?.width ?? null,
          videoHeight: timelinePixelSize?.height ?? null,
          // A canvas of its own: every clip fitted into it, as the preview shows (canvasFormats.ts).
          fitToFrame: !!current.canvas,
          // What fills the canvas around a clip (a Screen Style draws its own wallpaper there).
          frameBackground: current.canvas?.background === "blur" && !current.screenStyle ? "blur" : null,
          quality: options?.quality ?? null,
          outputPath: options?.outputPath ?? null,
          captionsAss,
          outputFrame: options?.outputFrame ?? null,
          loudnessLufs: options?.loudnessLufs ?? null,
          adjustmentLayers,
          chapters: chaptersForExport(current.clips, current.chapters ?? []),
          videoAudioFx: fxForExport(current.videoAudioFx),
          master: masterForExport(current.master),
          screenStyle,
          keystrokes,
          stageLayers,
          edgeTransitions: current.edgeTransitions ?? null,
        },
        sourcePath,
        durationSec: totalOutputDuration(current.clips),
        share: {
          title: (sourcePath.split(/[\\/]/).pop() ?? "Video").replace(/\.[^.]+$/, ""),
          chapters: chaptersForExport(current.clips, current.chapters ?? []),
          srt: captionLines.length > 0 ? buildSrt(captionLines) : null,
          language: current.captions?.language ?? null,
        },
      };
    },
    [sourcePath, ensureBlankFrame]
  );

  // Renders the timeline now, in the foreground - what the queue's runner does with a prepared job.
  const exportEdited = useCallback(
    async (timelinePixelSize: { width: number; height: number } | null, options?: ExportOptions): Promise<{ path: string; name: string } | null> => {
      setIsExporting(true);
      setExportError(null);
      try {
        const payload = await prepareExport(timelinePixelSize, options);
        if (!payload) return null;
        const resultPath = await invoke<string>("export_trimmed_video", { ...payload.args, jobId: null });
        const name = resultPath.split(/[\\/]/).pop() ?? resultPath;
        return { path: resultPath, name };
      } catch (err) {
        setExportError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [prepareExport]
  );

  const mergeCancelledRef = useRef(false);
  const cancelMerge = useCallback(() => {
    mergeCancelledRef.current = true;
    void invoke("cancel_conversion").catch((err) => console.error("Failed to cancel the merge:", err));
  }, []);

  const mergeClips = useCallback(
    async (ids: string[], frame: { width: number; height: number } | null): Promise<string | null> => {
      const current = stateRef.current;
      if (!current || !sourcePath) return null;
      const inPlace = mergeClipsInPlace(current.clips, ids);
      if (inPlace) {
        pushCommand(snapshot(current, {}), snapshot(current, { clips: inPlace }), "merge-clips");
        return inPlace.find((c) => ids.includes(c.id))?.id ?? null;
      }
      const selected = current.clips.filter((c) => ids.includes(c.id));
      if (selected.length < 2) return null;
      const first = selected[0];
      const requestedForSourcePath = sourcePath;
      mergeCancelledRef.current = false;
      const outputPath = await invoke<string>("merged_clip_output_path", { sourcePath: first.sourcePath });
      // Cancelled (cancelMerge kills the render, so the invoke below rejects): no timeline change,
      // and the half-written file goes.
      const discardIfCancelled = () => {
        if (!mergeCancelledRef.current) return false;
        void invoke("discard_merged_clip", { path: outputPath }).catch((err) => console.error(err));
        return true;
      };
      // Same render "Save clip as" uses, over the whole selection in timeline order - so the
      // transitions between the selected clips are kept, while the first one's own transition in
      // stays a live setting on the merged clip.
      let resultPath: string;
      try {
        const mergedClips = [{ ...first, transitionIn: undefined }, ...selected.slice(1)];
        resultPath = await invoke<string>("export_trimmed_video", {
          outputBasePath: sourcePath,
          // The merged file has no pointer track of its own, so the drawn pointer goes into it.
          segments: await withPointerLayers(await withGradeLuts(toKeepSegments(mergedClips), selected), mergedClips, current, await loadClipRecordings(mergedClips)),
          overlays: [],
          blurOverlays: [],
          audioOverlays: [],
          pipOverlays: [],
          audioMuted: false,
          audioVolume: 1,
          videoWidth: frame?.width ?? null,
          videoHeight: frame?.height ?? null,
          quality: null,
          outputPath,
          captionsAss: null,
          outputFrame: null,
          loudnessLufs: null,
        });
      } catch (err) {
        if (discardIfCancelled()) return null;
        throw err;
      }
      if (discardIfCancelled()) return null;
      const duration = await fetchDuration(resultPath);
      if (duration == null || sourcePathRef.current !== requestedForSourcePath) return null;
      registerSourceDuration(resultPath, duration);
      const latest = stateRef.current;
      if (!latest) return null;
      const merged: Clip = { id: crypto.randomUUID(), sourcePath: resultPath, start: 0, end: duration, ...(first.transitionIn ? { transitionIn: first.transitionIn } : {}) };
      const at = latest.clips.findIndex((c) => c.id === first.id);
      if (at < 0) return null; // the first clip was removed while this rendered
      const rest = latest.clips.filter((c) => !ids.includes(c.id));
      const restIndex = latest.clips.slice(0, at).filter((c) => !ids.includes(c.id)).length;
      const clips = [...rest.slice(0, restIndex), merged, ...rest.slice(restIndex)];
      pushCommand(snapshot(latest, {}), snapshot(latest, { clips }), "merge-clips");
      return merged.id;
    },
    [pushCommand, registerSourceDuration, sourcePath]
  );

  const exportClip = useCallback(
    async (clipId: string, videoPixelSize: { width: number; height: number } | null, outputPath: string): Promise<{ path: string; name: string } | null> => {
      const clip = stateRef.current?.clips.find((c) => c.id === clipId);
      if (!sourcePath || !clip || !stateRef.current) return null;
      const current = stateRef.current;
      setIsExporting(true);
      setExportError(null);
      try {
        const resultPath = await invoke<string>("export_trimmed_video", {
          outputBasePath: sourcePath,
          // Alone, there's nothing for it to transition in from.
          segments: await withPointerLayers(await withGradeLuts(toKeepSegments([{ ...clip, transitionIn: undefined }]), [clip]), [clip], current, await loadClipRecordings([clip])),
          overlays: [],
          blurOverlays: [],
          audioOverlays: [],
          pipOverlays: [],
          audioMuted: current.videoAudioMuted,
          audioVolume: current.videoAudioVolume,
          videoWidth: videoPixelSize?.width ?? null,
          videoHeight: videoPixelSize?.height ?? null,
          quality: null,
          outputPath,
          captionsAss: null,
          outputFrame: null,
          loudnessLufs: null,
          videoAudioFx: fxForExport(current.videoAudioFx),
        });
        return { path: resultPath, name: resultPath.split(/[\\/]/).pop() ?? resultPath };
      } catch (err) {
        setExportError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setIsExporting(false);
        setExportProgress(null);
      }
    },
    [sourcePath]
  );

  return {
    loading,
    exportClip,
    cutImagesOnBeat,
    duplicateClip,
    freezeFrame,
    setClipReversed,
    clips: state?.clips ?? [],
    playbackClips,
    textOverlays: state?.textOverlays ?? [],
    imageOverlays: state?.imageOverlays ?? [],
    blurOverlays: state?.blurOverlays ?? [],
    audioOverlays: state?.audioOverlays ?? [],
    pipOverlays: state?.pipOverlays ?? [],
    addTextOverlay,
    updateTextOverlayContent,
    resizeTextOverlayTime,
    moveTextOverlayTime,
    deleteTextOverlay,
    duplicateTextOverlay,
    bringTextOverlayToFront,
    sendTextOverlayToBack,
    addImageOverlay,
    updateImageOverlayContent,
    resizeImageOverlayTime,
    moveImageOverlayTime,
    deleteImageOverlay,
    duplicateImageOverlay,
    bringImageOverlayToFront,
    addImageOverlays,
    sendImageOverlayToBack,
    addBlurOverlay,
    updateBlurOverlayContent,
    resizeBlurOverlayTime,
    moveBlurOverlayTime,
    deleteBlurOverlay,
    duplicateBlurOverlay,
    adjustmentLayers: state?.adjustmentLayers ?? [],
    scenes: state?.scenes ?? [],
    addScene,
    updateScene,
    moveSceneTime,
    deleteScene,
    duplicateScene,
    toggleScenePlacement,
    addAdjustmentLayer,
    updateAdjustmentLayer,
    resizeAdjustmentLayerTime,
    moveAdjustmentLayerTime,
    deleteAdjustmentLayer,
    duplicateAdjustmentLayer,
    chapters: state?.chapters ?? [],
    setChapters,
    snapshots: state?.snapshots ?? [],
    saveSnapshot,
    restoreSnapshot,
    deleteSnapshot,
    prepareExport,
    editState: state,
    addAudioOverlay,
    detachVideoAudio,
    updateAudioOverlayContent,
    resizeAudioOverlayTime: resizeAudioOverlayTimeCb,
    moveAudioOverlayTime,
    deleteAudioOverlay,
    duplicateAudioOverlay,
    repeatAudioOverlayToFill,
    addPipOverlay,
    addVideoLayers,
    liftWebcamBubble,
    addFoundCovers,
    hiddenVideoTracks: state?.hiddenVideoTracks ?? [],
    setVideoTrackHidden,
    screenStyle: state?.screenStyle ?? null,
    setScreenStyle,
    edgeTransitions: state?.edgeTransitions ?? NO_EDGE_TRANSITIONS,
    setEdgeTransition,
    setEdgeSound,
    cutSounds: state?.cutSounds?.on ? state.cutSounds : null,
    setCutSounds,
    pointerStyle: state?.pointerStyle,
    updatePointerStyle,
    keystrokeStyle: state?.keystrokeStyle,
    updateKeystrokeStyle,
    addSplitScreen,
    updateSplitGroup,
    adoptSplitGroups,
    canvas: state?.canvas ?? null,
    setCanvas,
    insertHighlightIntro,
    updatePipOverlayContent,
    resizePipOverlayTime: resizePipOverlayTimeCb,
    movePipOverlayTime,
    deletePipOverlay,
    splitPipOverlay,
    splitAudioOverlay,
    duplicatePipOverlay,
    applyViewSwitchOverlays,
    videoAudioMuted: state?.videoAudioMuted ?? false,
    videoAudioVolume: state?.videoAudioVolume ?? 1,
    setVideoAudioMuted,
    setVideoAudioVolume,
    videoAudioFx: state?.videoAudioFx,
    master: state?.master,
    setMaster,
    setAudioGain,
    setVideoAudioFx,
    updateAudioChannel,
    captions: state?.captions ?? null,
    setCaptionTranscripts,
    cutClipRanges,
    updateCaptionSettings,
    editCaptionLine,
    clearCaptions,
    setDuration,
    getSourceDuration,
    splitAt,
    deleteClipAt,
    reorderClip,
    reorderClips,
    resizeClipEdge,
    updateClipEffects,
    updateAllClipEffects,
    updateClipsEffects,
    prepareFileMove,
    trimSilenceForClip,
    splitClipAtTimes,
    applyAutoZoomAtClicks,
    insertClipAt,
    deleteClips,
    duplicateClips,
    setImageClipLengths,
    pasteItems,
    mergeClips,
    cancelMerge,
    replaceClipSource,
    undo,
    redo,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    undoTopLabel: undoStack[undoStack.length - 1]?.label ?? null,
    redoTopLabel: redoStack[redoStack.length - 1]?.label ?? null,
    applySoundPro,
    applyStudioPolish,
    isSaving,
    isExporting,
    exportProgress,
    exportError,
    exportEdited,
  };
}
