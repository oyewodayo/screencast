// utils/videoExportPipeline.ts
//
// Self-contained video export preparation and rendering helpers extracted out of useVideoEditStore.ts.
// Loaded dynamically on demand when the user exports a timeline, saves a single clip, or renders a
// cross-source clip merge - keeping heavy overlay rasterization, LUT baking, speech ducking, and
// stage export dependencies off the Video Editor's initial load path.

import { invoke } from "@tauri-apps/api/core";
import { chromaKeyForExport } from "./chromaKey";
import { cutoutBackgroundForExport } from "./cutoutBackground";
import { hasShapeOrMask, layerMaskGreyPng, revealMaskMotion } from "./layerMask";
import { exportFades, isTrackHidden, pipTrack, stackOrder } from "./videoTracks";
import { fxForExport } from "./audioFx";
import { automationForExport } from "./audioAutomation";
import { EDGE_FADE_SEC, joinFades, NO_FADES } from "./audioJoins";
import { cutSoundCues, cutSoundPieces } from "./cutSounds";
import { stageSoundCues } from "./stage/stageSounds";
import { builtinSfxFile } from "./builtinSfx";
import { cleanedTrackPath, isCleaned } from "./audioTrackCleanup";
import { masterForExport } from "./masterBus";
import { buildCaptionLines, buildCaptionsAss, buildSrt } from "./captions";
import {
  Clip,
  KeepSegment,
  OverlayAnimation,
  VideoEditState,
  IMAGE_CLIP_MAX_SECONDS,
  blankClipsFor,
  canvasEndTime,
  isVideoProjectPath,
} from "./videoEditTypes";
import type { StageLayerSpec } from "./stage/stageExport";
import { adjustmentLayerExport } from "./adjustmentLayers";
import { exportBlendMode } from "./blendModes";
import { chaptersForExport } from "./videoChapters";
import type { ExportJobPayload } from "./exportQueue";
import { overlayStack, toKeepSegments } from "../handlers/videoEditHandlers";
import { gradeCubeForClip } from "./gradeLuts";
import { hasSpatialCinemaGrade } from "./colorGrade";
import { hasSpatialProNodes } from "../editor/studio/proColorMath";
import { getSelectedDeliverProfileId } from "./deliverProfileStore";
import { clipOutputDuration } from "./clipTiming";
import { computeSpeechTimeline, duckEnvelopeFor, isDucked } from "./musicDucking";
import type { OverlayKeyframe } from "./keyframes";
import { renderAssetFrames } from "./videoAssets";
import { keystrokesForExport, loadClipRecordings, screenStyleExport, withPointerLayers } from "./screenPolish";
import { screenContentRect } from "./screenStyle";
import { loadTitleFonts } from "./titleFonts";
import {
  BLUR_SIGMA_FRACTION,
  blurNeedsMask,
  renderBlurMaskToPng,
  imageOverlayAnimates,
  renderImageOverlayToPng,
  renderImageRevealFrames,
  renderTextOverlayToPng,
  renderTextRevealFrames,
} from "./videoOverlayRender";
import { isTextReveal } from "./textReveal";

export type ExportQuality = "standard" | "high" | "small" | "youtube" | "social";

export interface ExportOptions {
  quality?: ExportQuality;
  deliverProfileId?: string | null;
  outputColorSpace?: string | null;
  outputPath?: string;
  outputFrame?: {
    width: number;
    height: number;
    mode: "fit-blur" | "fit" | "fill";
    anchorX?: number;
    anchorY?: number;
    track?: [number, number, number][];
  } | null;
  loudnessLufs?: number | null;
  onPrepProgress?: (status: string) => void;
}

interface ExportKeyframe {
  time: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  easing: string;
  bezier?: [number, number, number, number];
}

const totalOutputDuration = (clips: Clip[]) => clips.reduce((sum, clip) => sum + clipOutputDuration(clip), 0);

// Each graded clip's baked LUT as .cube text, attached to its export segment - the same table the
// preview's WebGL layer draws with (gradeLuts.ts), so the export grades exactly as previewed.
// Also propagates `skipAutoHdrTonemap` (prevents HDR double-tonemap when an explicit Input CST is set),
// `cinemaLook` (Subject-Split Relighting, Rim Lights, Gobos, Film Optics), and spatial Power Windows.
export async function withGradeLuts(segments: KeepSegment[], clips: Clip[]): Promise<KeepSegment[]> {
  const cubes = await Promise.all(clips.map((clip) => gradeCubeForClip(clip.grade)));
  return segments.map((segment, i) => {
    const clip = clips[i];
    const proGraph = clip?.grade?.proGraph;
    const skipAutoHdrTonemap = !!proGraph && proGraph.inputSpace !== "rec709";
    const spatialCinema = hasSpatialCinemaGrade(clip?.grade) ? clip?.grade?.cinema : undefined;
    const spatialGraph = hasSpatialProNodes(proGraph) ? proGraph : undefined;
    return {
      ...segment,
      ...(cubes[i] ? { lutCube: cubes[i]! } : {}),
      ...(skipAutoHdrTonemap ? { skipAutoHdrTonemap: true } : {}),
      ...(spatialCinema ? { cinemaLook: spatialCinema } : {}),
      ...(spatialGraph ? { proGraph: spatialGraph } : {}),
    };
  });
}

// export_trimmed_video's OverlayImage.animation: every whole-overlay animation burns in exactly as
// it previews - "pop" included (a per-frame scale, overlay_pop_scale_expr in conversion.rs).
function exportOverlayAnimation(animation: OverlayAnimation | undefined): string {
  if (!animation || animation === "none") return "none";
  if (isTextReveal(animation)) return "none";
  return animation;
}

export async function prepareVideoExportPayload(params: {
  sourcePath: string;
  saved: VideoEditState;
  timelinePixelSize: { width: number; height: number } | null;
  options?: ExportOptions;
  ensureBlankFrame: (projectPath: string) => Promise<string>;
}): Promise<ExportJobPayload | null> {
  const { sourcePath, saved, timelinePixelSize, options, ensureBlankFrame } = params;
  const canvasOnly = saved.clips.length === 0 && isVideoProjectPath(sourcePath) && canvasEndTime(saved) > 0;
  const current = canvasOnly
    ? { ...saved, clips: blankClipsFor(await ensureBlankFrame(sourcePath), canvasEndTime(saved), IMAGE_CLIP_MAX_SECONDS) }
    : saved;
  if (current.clips.length === 0) return null;

  const videoPixelSize = options?.outputFrame
    ? { width: options.outputFrame.width, height: options.outputFrame.height }
    : timelinePixelSize;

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
    const content = current.screenStyle ? screenContentRect(videoPixelSize.width, videoPixelSize.height, current.screenStyle) : null;
    const { width: pxW, height: pxH } = content ?? videoPixelSize;
    const fps = await invoke<number>("get_export_frame_rate", { sourcePaths: current.clips.map((c) => c.sourcePath) }).catch(() => 30);
    const exportKeyframes = (o: { x: number; y: number; startTime: number; keyframes?: OverlayKeyframe[] }, xPx: number, yPx: number) =>
      o.keyframes && o.keyframes.length > 0
        ? o.keyframes.map((k) => ({
            time: o.startTime + k.time,
            x: xPx + (k.x - o.x) * pxW,
            y: yPx + (k.y - o.y) * pxH,
            scale: k.scale,
            opacity: k.opacity,
            ...(k.rotation ? { rotation: k.rotation } : {}),
            easing: k.easing,
            ...(k.bezier ? { bezier: k.bezier } : {}),
          }))
        : undefined;

    await loadTitleFonts(current.textOverlays.map((o) => o.fontFamily));
    const yieldToMain = () => new Promise<void>((resolve) => window.setTimeout(resolve, 0));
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
        if (rendered) {
          overlays.push({
            dataBase64: rendered.dataUrl,
            x: rendered.xPx,
            y: rendered.yPx,
            startTime: o.startTime,
            endTime: o.endTime,
            animation: exportOverlayAnimation(o.animation),
            keyframes: exportKeyframes(o, rendered.xPx, rendered.yPx),
            blendMode,
          });
        }
        continue;
      }
      const o = entry.o;
      const blendMode = exportBlendMode(o.blendMode);
      if (isTextReveal(o.animation)) {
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
      if (rendered) {
        overlays.push({
          dataBase64: rendered.dataUrl,
          x: rendered.xPx,
          y: rendered.yPx,
          startTime: o.startTime,
          endTime: o.endTime,
          animation: exportOverlayAnimation(o.animation),
          keyframes: exportKeyframes(o, rendered.xPx, rendered.yPx),
          blendMode,
        });
      }
    }
    if (content) {
      for (const ov of overlays) {
        ov.x += content.x;
        ov.y += content.y;
        ov.keyframes = ov.keyframes?.map((k) => ({ ...k, x: k.x + content.x, y: k.y + content.y }));
        ov.onFrame = true;
      }
    }
  }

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
        placed.width = Math.max(2, Math.min(W, placed.width));
        placed.height = Math.max(2, Math.min(H, placed.height));
        if (o.keyframes && o.keyframes.length > 0) {
          const dx = placed.x - o.x * W;
          const dy = placed.y - o.y * H;
          placed.keyframes = o.keyframes.map((k) => ({ time: o.startTime + k.time, x: k.x * W + dx, y: k.y * H + dy, scale: 1, opacity: 1, easing: k.easing, ...(k.bezier ? { bezier: k.bezier } : {}) }));
        } else if (!placed.maskDataBase64) {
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

  const pipOverlays = videoPixelSize
    ? await Promise.all(
        stackOrder(current.pipOverlays.filter((o) => !isTrackHidden(current.hiddenVideoTracks, pipTrack(o)))).map(async (o) => {
          const cutout = o.cutout?.sourcePath === o.sourcePath ? o.cutout : undefined;
          const wPx = Math.round(o.width * videoPixelSize.width);
          const hPx = Math.round(o.height * videoPixelSize.height);
          const xPx = Math.round(o.x * videoPixelSize.width);
          const yPx = Math.round(o.y * videoPixelSize.height);
          const maskMotion = revealMaskMotion(o, wPx, hPx);
          const pipKeyframes =
            o.keyframes && o.keyframes.length > 0
              ? o.keyframes.map((k) => ({
                  time: o.startTime + k.time,
                  x: xPx + (k.x - o.x) * videoPixelSize.width,
                  y: yPx + (k.y - o.y) * videoPixelSize.height,
                  scale: k.scale,
                  opacity: k.opacity,
                  ...(k.rotation ? { rotation: k.rotation } : {}),
                  easing: k.easing,
                  ...(k.bezier ? { bezier: k.bezier } : {}),
                }))
              : undefined;
          return {
            sourcePath: o.sourcePath,
            x: xPx,
            y: yPx,
            width: wPx,
            height: hPx,
            shape: o.shape,
            cornerRadius: o.cornerRadius,
            crop: cutout?.region ? undefined : o.crop,
            trimStart: o.trimStart,
            startTime: o.startTime,
            endTime: o.endTime,
            volume: (o.muted ?? true) ? 0 : o.volume,
            blendMode: exportBlendMode(o.blendMode),
            fx: fxForExport(o.fx),
            opacity: Math.max(0, Math.min(1, o.opacity ?? 1)),
            ...exportFades(o),
            cutoutPath: cutout?.path,
            cutoutBackground: cutout ? await cutoutBackgroundForExport(cutout.background, wPx, hPx, cutout.region ?? o.crop) : null,
            chromaKey: cutout ? null : chromaKeyForExport(o.chromaKey),
            maskDataBase64: maskMotion
              ? hasShapeOrMask({ shape: o.shape })
                ? layerMaskGreyPng({ shape: o.shape, cornerRadius: o.cornerRadius }, wPx, hPx)
                : undefined
              : hasShapeOrMask(o)
                ? layerMaskGreyPng({ shape: o.shape, cornerRadius: o.cornerRadius, mask: o.mask }, wPx, hPx)
                : undefined,
            maskMotion,
            keyframes: pipKeyframes,
            aboveText: Boolean(o.aboveText),
          };
        })
      )
    : [];

  const speech = current.audioOverlays.some(isDucked) ? await computeSpeechTimeline(current) : [];
  const cleanedSrc = new Map<string, string>();
  for (const o of current.audioOverlays) {
    // eslint-disable-next-line no-await-in-loop
    if (!o.muted && isCleaned(o)) cleanedSrc.set(o.id, await cleanedTrackPath(o));
  }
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

  const captionLines = current.captions?.settings.enabled ? buildCaptionLines(current.clips, current.captions) : [];
  const captionsAss =
    videoPixelSize && current.captions && captionLines.length > 0
      ? buildCaptionsAss(captionLines, current.captions.settings, videoPixelSize.width, videoPixelSize.height)
      : null;

  const adjustmentLayers = videoPixelSize
    ? (current.adjustmentLayers ?? []).map((l) => adjustmentLayerExport(l, videoPixelSize.width, videoPixelSize.height)).filter((l) => l !== null)
    : [];

  const stageLayers: StageLayerSpec[] = [];
  if (videoPixelSize && (current.scenes?.length ?? 0) > 0) {
    const fps = await invoke<number>("get_export_frame_rate", { sourcePaths: current.clips.map((c) => c.sourcePath) }).catch(() => 30);
    const { renderStageForExport } = await import("./stage/stageExport");
    const totalScenes = current.scenes!.length;
    for (let si = 0; si < totalScenes; si++) {
      const scene = current.scenes![si];
      const segIdx = current.clips.findIndex((c) => c.sceneId === scene.id);
      const targetSize = segIdx >= 0 ? (timelinePixelSize ?? videoPixelSize) : videoPixelSize;
      options?.onPrepProgress?.(`Scene ${si + 1}/${totalScenes}…`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      // eslint-disable-next-line no-await-in-loop
      const spec = await renderStageForExport(scene, { width: targetSize.width, height: targetSize.height, fps });
      stageLayers.push(segIdx >= 0 ? { ...spec, segmentIndex: segIdx } : spec);
    }
  }
  options?.onPrepProgress?.("Queuing export…");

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
      fitToFrame: !!current.canvas,
      frameBackground: current.canvas?.background === "blur" && !current.screenStyle ? "blur" : null,
      quality: options?.quality ?? null,
      deliverProfileId: options?.deliverProfileId ?? getSelectedDeliverProfileId(),
      outputColorSpace:
        options?.outputColorSpace ??
        current.clips.find((c) => c.grade?.proGraph?.outputSpace && c.grade.proGraph.outputSpace !== "rec709")
          ?.grade?.proGraph?.outputSpace ??
        null,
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
}

export async function renderMergedClipsFile(params: {
  sourcePath: string;
  current: VideoEditState;
  selected: Clip[];
  frame: { width: number; height: number } | null;
  outputPath: string;
}): Promise<string> {
  const { sourcePath, current, selected, frame, outputPath } = params;
  const first = selected[0];
  const mergedClips = [{ ...first, transitionIn: undefined }, ...selected.slice(1)];
  return invoke<string>("export_trimmed_video", {
    outputBasePath: sourcePath,
    segments: await withPointerLayers(
      await withGradeLuts(toKeepSegments(mergedClips), selected),
      mergedClips,
      current,
      await loadClipRecordings(mergedClips)
    ),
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
}

export async function exportSingleClipFile(params: {
  sourcePath: string;
  current: VideoEditState;
  clip: Clip;
  videoPixelSize: { width: number; height: number } | null;
  outputPath: string;
}): Promise<{ path: string; name: string }> {
  const { sourcePath, current, clip, videoPixelSize, outputPath } = params;
  const resultPath = await invoke<string>("export_trimmed_video", {
    outputBasePath: sourcePath,
    segments: await withPointerLayers(
      await withGradeLuts(toKeepSegments([{ ...clip, transitionIn: undefined }]), [clip]),
      [clip],
      current,
      await loadClipRecordings([clip])
    ),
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
    master: masterForExport(current.master),
  });
  return { path: resultPath, name: resultPath.split(/[\\/]/).pop() ?? resultPath };
}
