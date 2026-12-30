// src/editor/engineClient.ts
//
// Typed IPC client and rational time utilities bridging Briefcast's frontend
// EditorCommandBus (`src/editor/editorCommands.ts`) to the canonical Rust
// `briefcast-engine` crate (`src-tauri/src/commands/engine.rs`).

import { invoke } from "@tauri-apps/api/core";
import type { VideoEditState } from "../utils/videoEditTypes";
import type { EditorCommand } from "./editorCommands";

/**
 * Exact tick resolution matching `briefcast_engine::time::TICKS_PER_SECOND` (254.016B ticks/s).
 * Divides every standard video frame rate (23.976..120) and audio sample rate (44.1k..192k)
 * cleanly with zero rounding drift.
 *
 * Note: JavaScript `Number.MAX_SAFE_INTEGER` is `9_007_199_254_740_991` (~35,459 seconds /
 * ~9.85 hours at this tick scale), which safely covers editing timelines while staying JSON-native.
 */
export const TICKS_PER_SECOND = 254_016_000_000;

export interface EngineFrameRate {
  num: number;
  den: number;
}

export const ENGINE_FPS = {
  FPS_23_976: { num: 24_000, den: 1001 } as EngineFrameRate,
  FPS_24: { num: 24, den: 1 } as EngineFrameRate,
  FPS_25: { num: 25, den: 1 } as EngineFrameRate,
  FPS_29_97: { num: 30_000, den: 1001 } as EngineFrameRate,
  FPS_30: { num: 30, den: 1 } as EngineFrameRate,
  FPS_50: { num: 50, den: 1 } as EngineFrameRate,
  FPS_59_94: { num: 60_000, den: 1001 } as EngineFrameRate,
  FPS_60: { num: 60, den: 1 } as EngineFrameRate,
};

export function ticksPerFrame(fps: EngineFrameRate): number {
  return Math.round((TICKS_PER_SECOND * Math.max(1, fps.den)) / Math.max(1, fps.num));
}

export function secondsToTicks(seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.round(seconds * TICKS_PER_SECOND);
}

export function ticksToSeconds(ticks: number): number {
  if (!Number.isFinite(ticks)) return 0;
  return ticks / TICKS_PER_SECOND;
}

export function framesToTicks(frames: number, fps: EngineFrameRate): number {
  return Math.round(frames) * ticksPerFrame(fps);
}

export function quantizeTicksToFrame(ticks: number, fps: EngineFrameRate): number {
  const tpf = Math.max(1, ticksPerFrame(fps));
  return Math.round(ticks / tpf) * tpf;
}

/**
 * Formats rational ticks as SMPTE timecode (`HH:MM:SS:FF` or drop-frame `HH:MM:SS;FF`),
 * mirroring `RationalTime::to_smpte` in `briefcast-engine/src/time.rs`.
 */
export function formatSmpteTicks(
  ticks: number,
  fps: EngineFrameRate = ENGINE_FPS.FPS_30,
  dropFrame = false
): string {
  const neg = ticks < 0;
  const tpf = Math.max(1, ticksPerFrame(fps));
  const totalFrames = Math.floor(Math.abs(ticks) / tpf);
  const nominal = Math.max(1, Math.round(fps.num / Math.max(1, fps.den)));
  const supportsDf =
    (fps.num === 30_000 && fps.den === 1001) || (fps.num === 60_000 && fps.den === 1001);
  const useDf = dropFrame && supportsDf;

  let displayFrames = totalFrames;
  if (useDf) {
    const dropPerMin = nominal >= 60 ? 4 : 2;
    const framesPerMin = nominal * 60 - dropPerMin;
    const framesPer10Min = framesPerMin * 10 + dropPerMin;
    const d = Math.floor(totalFrames / framesPer10Min);
    const m = totalFrames % framesPer10Min;
    const extra = m < dropPerMin ? 0 : dropPerMin * Math.floor((m - dropPerMin) / framesPerMin);
    displayFrames = totalFrames + dropPerMin * 9 * d + extra;
  }

  const ff = displayFrames % nominal;
  const totalSecs = Math.floor(displayFrames / nominal);
  const ss = totalSecs % 60;
  const mm = Math.floor(totalSecs / 60) % 60;
  const hh = Math.floor(totalSecs / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  const sep = useDf ? ";" : ":";
  return `${neg ? "-" : ""}${pad(hh)}:${pad(mm)}:${pad(ss)}${sep}${pad(ff)}`;
}

export interface EngineSessionSummary {
  sessionId: string;
  projectId: string;
  projectName: string;
  schemaVersion: number;
  revision: number;
  activeTimelineId: string;
  timelineCount: number;
  videoTrackCount: number;
  audioTrackCount: number;
  durationTicks: number;
  durationSeconds: number;
  frameRate: EngineFrameRate;
  resolution: [number, number];
  canUndo: boolean;
  canRedo: boolean;
  walReplayedOps: number;
}

export interface EngineDispatchResult {
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
  activeTimelineId: string;
  durationTicks: number;
  data?: Record<string, unknown>;
}

export interface EngineDispatchProjectionResult {
  result: EngineDispatchResult;
  v1State: VideoEditState;
}

export interface EngineFrameCacheStats {
  entries: number;
  usedBytes: number;
  budgetBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface EngineDecodedFrameResponse {
  dataUrl: string;
  width: number;
  height: number;
  frameIndex: number;
  fromCache: boolean;
  isProxy: boolean;
  byteSize: number;
  cacheStats: EngineFrameCacheStats;
}

export type EngineTrimEdge = "start" | "end";
export type EngineThreePointMode = "insert" | "overwrite" | "replace";

export type EngineCommand =
  | { type: "trackAdd"; kind: "video" | "audio"; role?: string; name?: string }
  | { type: "trackRemove"; trackId: string }
  | {
      type: "trackUpdate";
      trackId: string;
      name?: string;
      muted?: boolean;
      solo?: boolean;
      locked?: boolean;
      hidden?: boolean;
      syncLock?: boolean;
      autoSelect?: boolean;
      volumeDb?: number;
      pan?: number;
    }
  | { type: "itemDelete"; itemIds: string[]; ripple?: boolean }
  | { type: "itemSplit"; outputTicks: number; itemIds?: string[] }
  | { type: "itemMove"; itemId: string; targetTrackId: string; newStartTicks: number }
  | {
      type: "itemSetTransitionIn";
      itemId: string;
      transition: { type: string; duration: number; lookJson?: unknown } | null;
    }
  | { type: "trimRipple"; itemId: string; edge: EngineTrimEdge; deltaTicks: number }
  | { type: "trimRoll"; leftItemId: string; rightItemId: string; deltaTicks: number }
  | { type: "trimSlip"; itemId: string; deltaTicks: number }
  | { type: "trimSlide"; itemId: string; deltaTicks: number }
  | {
      type: "threePointEdit";
      mode: EngineThreePointMode;
      trackId: string;
      sourcePath: string;
      sourceInTicks: number;
      durationTicks: number;
      timelineInTicks: number;
    }
  | { type: "timelineCreate"; name: string; frameRate: EngineFrameRate; resolution: [number, number] }
  | { type: "timelineSetActive"; timelineId: string }
  | { type: "compoundCreate"; itemIds: string[]; name: string }
  | { type: "markerAdd"; timeTicks: number; label: string; color: string }
  | { type: "markerDelete"; id: string }
  | { type: "snapshotSave"; name: string }
  | { type: "snapshotRestore"; id: string }
  | { type: "undo" }
  | { type: "redo" };

/**
 * Translates supported frontend `EditorCommand` actions into deterministic `EngineCommand`
 * payloads for incremental strangler-pattern delegation into `briefcast-engine`.
 * Returns `null` for UI-only or not-yet-migrated commands.
 */
export function editorCommandToEngineCommand(
  cmd: EditorCommand,
  ctx: { playheadSeconds: number; selectedClipIds?: string[] }
): EngineCommand | null {
  switch (cmd.type) {
    case "edit.undo":
      return { type: "undo" };
    case "edit.redo":
      return { type: "redo" };
    case "clip.split": {
      const at = typeof cmd.outputTime === "number" ? cmd.outputTime : ctx.playheadSeconds;
      return {
        type: "itemSplit",
        outputTicks: secondsToTicks(at),
        ...(ctx.selectedClipIds && ctx.selectedClipIds.length > 0
          ? { itemIds: ctx.selectedClipIds }
          : {}),
      };
    }
    case "clip.delete": {
      const ids = cmd.clipIds && cmd.clipIds.length > 0 ? cmd.clipIds : ctx.selectedClipIds;
      if (!ids || ids.length === 0) return null;
      return { type: "itemDelete", itemIds: ids, ripple: true };
    }
    case "clip.setTransition":
      return {
        type: "itemSetTransitionIn",
        itemId: cmd.clipId,
        transition: cmd.transition
          ? {
              type: cmd.transition.type,
              duration: secondsToTicks(cmd.transition.duration),
              ...(cmd.transition.look ? { lookJson: cmd.transition.look } : {}),
            }
          : null,
      };
    case "marker.add":
      return {
        type: "markerAdd",
        timeTicks: secondsToTicks(
          typeof cmd.time === "number" ? cmd.time : ctx.playheadSeconds
        ),
        label: cmd.label ?? "Marker",
        color: cmd.color ?? "sky",
      };
    case "marker.delete":
      return { type: "markerDelete", id: cmd.id };
    case "project.saveSnapshot":
      return { type: "snapshotSave", name: cmd.name };
    case "project.restoreSnapshot":
      return { type: "snapshotRestore", id: cmd.id };
    default:
      return null;
  }
}

export async function engineOpenProject(options: {
  name: string;
  fps?: EngineFrameRate;
  resolution?: [number, number];
  projectFile?: string;
}): Promise<EngineSessionSummary> {
  return invoke<EngineSessionSummary>("engine_open_project", {
    name: options.name,
    fpsNum: options.fps?.num,
    fpsDen: options.fps?.den,
    width: options.resolution?.[0],
    height: options.resolution?.[1],
    projectFile: options.projectFile,
  });
}

export async function engineOpenFromV1(options: {
  state: VideoEditState;
  projectName: string;
  fps?: EngineFrameRate;
  resolution?: [number, number];
  sourcePath?: string;
  persistV2?: boolean;
}): Promise<EngineSessionSummary> {
  return invoke<EngineSessionSummary>("engine_open_from_v1", {
    v1Json: JSON.stringify(options.state),
    projectName: options.projectName,
    fpsNum: options.fps?.num,
    fpsDen: options.fps?.den,
    width: options.resolution?.[0],
    height: options.resolution?.[1],
    sourcePath: options.sourcePath,
    persistV2: options.persistV2 ?? false,
  });
}

export async function engineCloseSession(sessionId: string): Promise<void> {
  return invoke<void>("engine_close_session", { sessionId });
}

export async function engineDispatch(
  sessionId: string,
  command: EngineCommand,
  mergeKey?: string
): Promise<EngineDispatchResult> {
  return invoke<EngineDispatchResult>("engine_dispatch", {
    sessionId,
    command,
    mergeKey,
  });
}

export async function engineDispatchAndProject(
  sessionId: string,
  command: EngineCommand,
  mergeKey?: string
): Promise<EngineDispatchProjectionResult> {
  return invoke<EngineDispatchProjectionResult>("engine_dispatch_and_project", {
    sessionId,
    command,
    mergeKey,
  });
}

export async function engineSyncV1(
  sessionId: string,
  state: VideoEditState,
  mergeKey?: string
): Promise<EngineDispatchResult> {
  return invoke<EngineDispatchResult>("engine_sync_v1", {
    sessionId,
    v1Json: JSON.stringify(state),
    mergeKey,
  });
}

export async function engineDiscardWal(sessionId: string): Promise<void> {
  return invoke<void>("engine_discard_wal", { sessionId });
}

export async function engineDecodeFrame(options: {
  sourcePath: string;
  timeSeconds: number;
  fps?: EngineFrameRate;
  resolution?: "full" | "half" | "quarter";
}): Promise<EngineDecodedFrameResponse> {
  return invoke<EngineDecodedFrameResponse>("engine_decode_frame", {
    sourcePath: options.sourcePath,
    timeSeconds: options.timeSeconds,
    fpsNum: options.fps?.num,
    fpsDen: options.fps?.den,
    resolution: options.resolution,
  });
}

export async function enginePrefetchFrames(
  sessionId: string,
  lookaheadFrames = 6
): Promise<EngineFrameCacheStats> {
  return invoke<EngineFrameCacheStats>("engine_prefetch_frames", {
    sessionId,
    lookaheadFrames,
  });
}

export async function engineDispatchBatch(
  sessionId: string,
  commands: EngineCommand[]
): Promise<EngineDispatchResult[]> {
  return invoke<EngineDispatchResult[]>("engine_dispatch_batch", {
    sessionId,
    commands,
  });
}

export async function engineGetSummary(sessionId: string): Promise<EngineSessionSummary> {
  return invoke<EngineSessionSummary>("engine_get_summary", { sessionId });
}

export async function engineExportV1(sessionId: string): Promise<VideoEditState> {
  return invoke<VideoEditState>("engine_export_v1", { sessionId });
}

export async function engineCompactSession(sessionId: string): Promise<void> {
  return invoke<void>("engine_compact_session", { sessionId });
}

export type EngineShuttleAction =
  | "reverse"
  | "stop"
  | "forward"
  | "togglePlay"
  | "toggleLoop"
  | { stepFrames: { frames: number } }
  | { seek: { ticks: number } }
  | { setIn: { ticks: number | null } }
  | { setOut: { ticks: number | null } };

export interface EnginePlaybackState {
  playheadTicks: number;
  speed: number;
  isPlaying: boolean;
  audioScrubbing: boolean;
  loopEnabled: boolean;
  inPointTicks?: number | null;
  outPointTicks?: number | null;
  dropFrameTimecode: boolean;
}

export interface EngineScheduledLayer {
  trackId: string;
  trackKind: "video" | "audio";
  itemId: string;
  sourcePath: string | null;
  sourceTimeTicks: number;
  localTimeTicks: number;
  opacity: number;
  muted: boolean;
}

export interface EngineFramePlaybackPlan {
  timelineTicks: number;
  frameIndex: number;
  smpte: string;
  activeVideoLayers: EngineScheduledLayer[];
  activeAudioLayers: EngineScheduledLayer[];
  prefetchTicks: number[];
}

export interface EngineCacheStatus {
  frameCache: EngineFrameCacheStats;
  renderCacheSegments: number;
  readyProxies: number;
}

export async function enginePlaybackShuttle(
  sessionId: string,
  action: EngineShuttleAction
): Promise<EnginePlaybackState> {
  return invoke<EnginePlaybackState>("engine_playback_shuttle", { sessionId, action });
}

export async function enginePlaybackPlan(
  sessionId: string,
  lookaheadFrames = 12
): Promise<EngineFramePlaybackPlan> {
  return invoke<EngineFramePlaybackPlan>("engine_playback_plan", {
    sessionId,
    lookaheadFrames,
  });
}

export async function engineSetPlaybackPreferences(
  preferProxies: boolean,
  resolution: "full" | "half" | "quarter"
): Promise<void> {
  return invoke<void>("engine_set_playback_preferences", {
    preferProxies,
    resolution,
  });
}

export async function engineRegisterProxy(
  sourcePath: string,
  proxyPath: string,
  quality: "quarter360p" | "half540p" | "edit720p" | "proResProxy1080p" = "edit720p"
): Promise<void> {
  return invoke<void>("engine_register_proxy", {
    sourcePath,
    proxyPath,
    quality,
  });
}

export async function engineCacheStatus(): Promise<EngineCacheStatus> {
  return invoke<EngineCacheStatus>("engine_cache_status");
}

export type EngineColorSpace =
  | "rec709"
  | "display-p3"
  | "rec2020-pq"
  | "rec2020-hlg"
  | "s-log3"
  | "c-log"
  | "v-log"
  | "apple-log"
  | "aces-cct"
  | "linear-wide-gamut";

export interface EnginePrimaryGrade {
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  offset: [number, number, number];
  exposure: number;
  contrast: number;
  pivot: number;
  saturation: number;
  temperature: number;
  tint: number;
}

export const DEFAULT_PRIMARY_GRADE: EnginePrimaryGrade = {
  lift: [0, 0, 0],
  gamma: [0, 0, 0],
  gain: [1, 1, 1],
  offset: [0, 0, 0],
  exposure: 0,
  contrast: 1,
  pivot: 0.435,
  saturation: 1,
  temperature: 0,
  tint: 0,
};

export interface EngineRenderGraph {
  timelineId: string;
  timelineTicks: number;
  outputWidth: number;
  outputHeight: number;
  workingFormat: string;
  nodes: Array<{ id: number; inputs: number[]; pass: Record<string, unknown> }>;
  graphHash: string;
  smartCopyEligible: boolean;
}

export interface EngineViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

export interface EngineViewportState {
  lifecycle: "detached" | "attached" | "suspendedToTray";
  rect: EngineViewportRect;
  physicalWidth: number;
  physicalHeight: number;
  swapchainGeneration: number;
  backend: string;
}

export interface EngineVramPoolStats {
  budgetBytes: number;
  allocatedBytes: number;
  activeTextures: number;
  idleTextures: number;
  reuseHits: number;
  allocations: number;
  evictions: number;
  currentEpoch: number;
}

export async function engineCompileRenderGraph(options: {
  sessionId: string;
  atTicks: number;
  resolution?: "full" | "half" | "quarter";
  target?: "viewportSurface" | "hardwareEncoder" | "renderCacheFile";
  enableScopes?: boolean;
}): Promise<EngineRenderGraph> {
  return invoke<EngineRenderGraph>("engine_compile_render_graph", {
    sessionId: options.sessionId,
    atTicks: options.atTicks,
    resolution: options.resolution,
    target: options.target,
    enableScopes: options.enableScopes,
  });
}

export async function engineBakeCstLut(options: {
  input: EngineColorSpace;
  output: EngineColorSpace;
  grade?: EnginePrimaryGrade;
  tonemapHdrToSdr?: boolean;
  size?: number;
}): Promise<string> {
  return invoke<string>("engine_bake_cst_lut", {
    input: options.input,
    output: options.output,
    grade: options.grade,
    tonemapHdrToSdr: options.tonemapHdrToSdr ?? true,
    size: options.size ?? 33,
  });
}

export async function engineViewportSetRect(
  rect: EngineViewportRect
): Promise<EngineViewportState> {
  return invoke<EngineViewportState>("engine_viewport_set_rect", { rect });
}

export async function engineViewportDetach(): Promise<EngineViewportState> {
  return invoke<EngineViewportState>("engine_viewport_detach");
}

export async function engineViewportState(): Promise<EngineViewportState> {
  return invoke<EngineViewportState>("engine_viewport_state");
}

export async function engineVramStats(): Promise<EngineVramPoolStats> {
  return invoke<EngineVramPoolStats>("engine_vram_stats");
}

export interface EngineGpuAdapterInfo {
  available: boolean;
  backend: string;
  adapterName: string;
  deviceType: string;
  maxTextureDimension2d: number;
  workingFormat: string;
  pipelinesReady: number;
  pooledGpuTextures: number;
}

export interface EngineGpuRenderedFrameResponse {
  dataUrl: string;
  width: number;
  height: number;
  backend: string;
  gpuTimeMs: number;
  usedHardwareGpu: boolean;
  fromCache: boolean;
  isProxy: boolean;
}

export interface EngineGpuScopesResult {
  width: number;
  height: number;
  scopeSize: number;
  paradeWidth: number;
  histBins: number;
  waveform: number[];
  vectorscope: number[];
  paradeR: number[];
  paradeG: number[];
  paradeB: number[];
  histR: number[];
  histG: number[];
  histB: number[];
  gpuTimeMs: number;
  backend: string;
}

export interface EngineGpuPreviewWithScopesResponse extends EngineGpuRenderedFrameResponse {
  scopes: EngineGpuScopesResult;
}

export interface EngineGpuParityReport {
  psnrDb: number;
  bitExact: boolean;
  backend: string;
  width: number;
  height: number;
  previewMs: number;
  exportMs: number;
}

export interface EngineGpuExportClipRequest {
  sourcePath: string;
  outputPath: string;
  startSeconds?: number;
  endSeconds?: number;
  colorGraph?: EngineColorNodeGraph;
  primaryGrade?: EnginePrimaryGrade;
  inputSpace?: EngineColorSpace;
  outputSpace?: EngineColorSpace;
  tonemapHdrToSdr?: boolean;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  codec?: string;
}

export interface EngineGpuExportProgressEvent {
  outputPath: string;
  frame: number;
  totalFrames: number;
  progress: number;
  avgGpuFrameMs: number;
  backend: string;
}

export interface EngineGpuTimelineClipSpec {
  sourcePath: string;
  start: number;
  end: number;
  speed?: number;
  colorGraph?: EngineColorNodeGraph;
  primaryGrade?: EnginePrimaryGrade;
  transitionInDuration?: number;
  muted?: boolean;
  volume?: number;
}

export interface EngineGpuTimelineOverlaySpec {
  sourcePath: string;
  startTime: number;
  endTime: number;
  trimStart?: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  blendMode?: string;
}

export interface EngineGpuTimelineAudioSpec {
  sourcePath: string;
  startTime: number;
  endTime: number;
  trimStart?: number;
  volume?: number;
  muted?: boolean;
}

export interface EngineGpuExportTimelineRequest {
  clips: EngineGpuTimelineClipSpec[];
  overlays?: EngineGpuTimelineOverlaySpec[];
  audioOverlays?: EngineGpuTimelineAudioSpec[];
  outputPath: string;
  width?: number;
  height?: number;
  fps?: number;
  crf?: number;
  codec?: string;
}

export interface EngineGpuExportClipResult {
  outputPath: string;
  framesRendered: number;
  width: number;
  height: number;
  fps: number;
  backend: string;
  usedHardwareGpu: boolean;
  totalMs: number;
  avgGpuFrameMs: number;
}

export async function engineShaderModules(): Promise<
  Array<{ name: string; entryPoint: string; bytes: number }>
> {
  return invoke<Array<{ name: string; entryPoint: string; bytes: number }>>(
    "engine_shader_modules"
  );
}

export async function engineGpuInfo(): Promise<EngineGpuAdapterInfo> {
  return invoke<EngineGpuAdapterInfo>("engine_gpu_info");
}

export async function engineGpuPurgeVram(): Promise<number> {
  return invoke<number>("engine_gpu_purge_vram");
}

export async function engineGpuRenderFrame(options: {
  sourcePath: string;
  timeSeconds: number;
  inputSpace?: EngineColorSpace;
  outputSpace?: EngineColorSpace;
  grade?: EnginePrimaryGrade;
  tonemapHdrToSdr?: boolean;
  resolution?: "full" | "half" | "quarter";
}): Promise<EngineGpuRenderedFrameResponse> {
  return invoke<EngineGpuRenderedFrameResponse>("engine_gpu_render_frame", {
    sourcePath: options.sourcePath,
    timeSeconds: options.timeSeconds,
    inputSpace: options.inputSpace,
    outputSpace: options.outputSpace,
    grade: options.grade,
    tonemapHdrToSdr: options.tonemapHdrToSdr,
    resolution: options.resolution,
  });
}

export async function engineGpuComputeScopes(options: {
  sourcePath: string;
  timeSeconds: number;
  resolution?: "full" | "half" | "quarter";
  colorGraph?: EngineColorNodeGraph;
  grade?: EnginePrimaryGrade;
  inputSpace?: EngineColorSpace;
  outputSpace?: EngineColorSpace;
  tonemapHdrToSdr?: boolean;
}): Promise<EngineGpuScopesResult> {
  return invoke<EngineGpuScopesResult>("engine_gpu_compute_scopes", {
    sourcePath: options.sourcePath,
    timeSeconds: options.timeSeconds,
    resolution: options.resolution,
    colorGraph: options.colorGraph,
    grade: options.grade,
    inputSpace: options.inputSpace,
    outputSpace: options.outputSpace,
    tonemapHdrToSdr: options.tonemapHdrToSdr,
  });
}

export async function engineGpuRenderPreviewWithScopes(options: {
  sourcePath: string;
  timeSeconds: number;
  colorGraph?: EngineColorNodeGraph;
  grade?: EnginePrimaryGrade;
  inputSpace?: EngineColorSpace;
  outputSpace?: EngineColorSpace;
  tonemapHdrToSdr?: boolean;
  resolution?: "full" | "half" | "quarter";
}): Promise<EngineGpuPreviewWithScopesResponse> {
  return invoke<EngineGpuPreviewWithScopesResponse>("engine_gpu_render_preview_with_scopes", {
    sourcePath: options.sourcePath,
    timeSeconds: options.timeSeconds,
    colorGraph: options.colorGraph,
    grade: options.grade,
    inputSpace: options.inputSpace,
    outputSpace: options.outputSpace,
    tonemapHdrToSdr: options.tonemapHdrToSdr,
    resolution: options.resolution,
  });
}

export async function engineGpuVerifyParity(options: {
  sourcePath: string;
  timeSeconds: number;
  colorGraph?: EngineColorNodeGraph;
  resolution?: "full" | "half" | "quarter";
}): Promise<EngineGpuParityReport> {
  return invoke<EngineGpuParityReport>("engine_gpu_verify_parity", {
    sourcePath: options.sourcePath,
    timeSeconds: options.timeSeconds,
    colorGraph: options.colorGraph,
    resolution: options.resolution,
  });
}

export async function engineGpuExportClip(
  request: EngineGpuExportClipRequest
): Promise<EngineGpuExportClipResult> {
  return invoke<EngineGpuExportClipResult>("engine_gpu_export_clip", { request });
}

export async function engineGpuExportTimeline(
  request: EngineGpuExportTimelineRequest
): Promise<EngineGpuExportClipResult> {
  return invoke<EngineGpuExportClipResult>("engine_gpu_export_timeline", { request });
}

export type EngineColorNodeKind = "serial" | "parallel" | "layer" | "outside";

export interface EngineLogWheels {
  shadows: [number, number, number];
  midtones: [number, number, number];
  highlights: [number, number, number];
  lowRange: number;
  highRange: number;
}

export const DEFAULT_LOG_WHEELS: EngineLogWheels = {
  shadows: [0, 0, 0],
  midtones: [0, 0, 0],
  highlights: [0, 0, 0],
  lowRange: 0.33,
  highRange: 0.66,
};

export interface EngineCurvePoint {
  x: number;
  y: number;
}

export interface EngineColorCurves {
  luma?: EngineCurvePoint[];
  red?: EngineCurvePoint[];
  green?: EngineCurvePoint[];
  blue?: EngineCurvePoint[];
  hueVsHue?: EngineCurvePoint[];
  hueVsSat?: EngineCurvePoint[];
  hueVsLum?: EngineCurvePoint[];
  lumVsSat?: EngineCurvePoint[];
  satVsSat?: EngineCurvePoint[];
  satVsLum?: EngineCurvePoint[];
}

export interface EngineHslQualifier {
  enabled: boolean;
  hueCenterDeg: number;
  hueWidthDeg: number;
  hueSoftnessDeg: number;
  satMin: number;
  satMax: number;
  lumMin: number;
  lumMax: number;
  softness: number;
  invert: boolean;
}

export const DEFAULT_HSL_QUALIFIER: EngineHslQualifier = {
  enabled: false,
  hueCenterDeg: 20, // Skin-tone anchor by default
  hueWidthDeg: 22,
  hueSoftnessDeg: 14,
  satMin: 0.15,
  satMax: 0.85,
  lumMin: 0.12,
  lumMax: 0.88,
  softness: 0.08,
  invert: false,
};

export interface EnginePowerWindow {
  enabled: boolean;
  shape: "ellipse" | "rectangle" | "linear";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  rotationDeg?: number;
  feather: number;
  invert: boolean;
}

export const DEFAULT_POWER_WINDOW: EnginePowerWindow = {
  enabled: false,
  shape: "ellipse",
  cx: 0.5,
  cy: 0.5,
  rx: 0.32,
  ry: 0.32,
  rotationDeg: 0,
  feather: 0.25,
  invert: false,
};

export interface EngineColorNode {
  id: string;
  label: string;
  kind: EngineColorNodeKind;
  enabled: boolean;
  keyOutputGain: number;
  primary: EnginePrimaryGrade;
  logWheels?: EngineLogWheels;
  curves?: EngineColorCurves;
  qualifier?: EngineHslQualifier;
  window?: EnginePowerWindow;
  parentId?: string;
}

export interface EngineColorNodeGraph {
  inputSpace: EngineColorSpace;
  outputSpace: EngineColorSpace;
  tonemapHdrToSdr: boolean;
  nodes: EngineColorNode[];
}

export interface EngineFrameColorStats {
  mean: [number, number, number];
  stdDev: [number, number, number];
}

export interface EngineDiscoveredAudioPlugin {
  id: string;
  name: string;
  format: "vst3" | "clap" | "au";
  path: string;
}

export interface EngineDeliverCodecProfile {
  id: string;
  label: string;
  container: string;
  videoCodec: string;
  pixelFormat: string;
  bitDepth: number;
  supportsAlpha: boolean;
  audioCodec: string;
  ffmpegVideoArgs: string[];
  ffmpegAudioArgs: string[];
}

export type EngineInterchangeFormat = "otio" | "fcpxml" | "edl" | "aafManifest";

export interface EngineArchivePlan {
  projectName: string;
  timelineCount: number;
  handleFrames: number;
  media: Array<{
    sourcePath: string;
    usedInTimelines: number;
    minSourceInTicks: number;
    maxSourceOutTicks: number;
  }>;
}

export async function engineBakeColorGraphLut(
  graph: EngineColorNodeGraph,
  size = 33
): Promise<string> {
  return invoke<string>("engine_bake_color_graph_lut", { graph, size });
}

export async function engineShotMatch(
  source: EngineFrameColorStats,
  reference: EngineFrameColorStats
): Promise<EnginePrimaryGrade> {
  return invoke<EnginePrimaryGrade>("engine_shot_match", { source, reference });
}

export async function engineScanAudioPlugins(): Promise<EngineDiscoveredAudioPlugin[]> {
  return invoke<EngineDiscoveredAudioPlugin[]>("engine_scan_audio_plugins");
}

export interface EngineMasterMeterSnapshot {
  peakLDb: number;
  peakRDb: number;
  rmsLDb: number;
  rmsRDb: number;
  momentaryLufs: number;
}

export interface EngineNativeAudioStatus {
  available: boolean;
  backend: string;
  deviceName: string;
  sampleRate: number;
  channels: number;
  playing: boolean;
  speed: number;
  playheadSeconds: number;
  activeSource: string | null;
  cachedClips: number;
  cachedBytes: number;
  busCount: number;
  bufferFillPct: number;
  meters: EngineMasterMeterSnapshot;
}

export interface EngineLoadedAudioClipInfo {
  sourcePath: string;
  sampleRate: number;
  channels: number;
  durationSeconds: number;
  byteSize: number;
  cachedClips: number;
}

export type EngineAudioTransportCommand =
  | { action: "play" }
  | { action: "pause" }
  | { action: "stop" }
  | { action: "seek"; timeSeconds: number }
  | { action: "shuttle"; speed: number }
  | { action: "setSource"; sourcePath: string; timeSeconds?: number };

export interface EngineFairlightBus {
  id: string;
  name: string;
  layout: "mono" | "stereo" | "surround51" | "surround71";
  outputBusId?: string | null;
  gainDb: number;
  muted: boolean;
  solo: boolean;
  sends: Array<{ targetBusId: string; levelDb: number; preFader: boolean }>;
  sidechain?: {
    keyBusId: string;
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    maxReductionDb: number;
  } | null;
  inserts: Array<Record<string, unknown>>;
}

export async function engineAudioStatus(): Promise<EngineNativeAudioStatus> {
  return invoke<EngineNativeAudioStatus>("engine_audio_status");
}

export async function engineAudioLoadClip(
  sourcePath: string,
  sampleRate?: number
): Promise<EngineLoadedAudioClipInfo> {
  return invoke<EngineLoadedAudioClipInfo>("engine_audio_load_clip", {
    sourcePath,
    sampleRate,
  });
}

export async function engineAudioScrub(
  sourcePath: string,
  timeSeconds: number,
  windowMs?: number
): Promise<EngineNativeAudioStatus> {
  return invoke<EngineNativeAudioStatus>("engine_audio_scrub", {
    sourcePath,
    timeSeconds,
    windowMs,
  });
}

export async function engineAudioTransport(
  command: EngineAudioTransportCommand
): Promise<EngineNativeAudioStatus> {
  return invoke<EngineNativeAudioStatus>("engine_audio_transport", { command });
}

export async function engineAudioSetBuses(buses: EngineFairlightBus[]): Promise<string[]> {
  return invoke<string[]>("engine_audio_set_buses", { buses });
}

export async function engineDeliverProfiles(): Promise<EngineDeliverCodecProfile[]> {
  return invoke<EngineDeliverCodecProfile[]>("engine_deliver_profiles");
}

export async function engineExportInterchange(
  sessionId: string,
  format: EngineInterchangeFormat
): Promise<string> {
  return invoke<string>("engine_export_interchange", { sessionId, format });
}

export async function engineImportOtio(otioJson: string): Promise<EngineSessionSummary> {
  return invoke<EngineSessionSummary>("engine_import_otio", { otioJson });
}

export async function engineCollectArchivePlan(
  sessionId: string,
  handleFrames = 24
): Promise<EngineArchivePlan> {
  return invoke<EngineArchivePlan>("engine_collect_archive_plan", {
    sessionId,
    handleFrames,
  });
}

export interface EngineVfxNode {
  id: string;
  label: string;
  x: number;
  y: number;
  enabled: boolean;
  op: Record<string, unknown>;
}

export interface EngineVfxEdge {
  fromNode: string;
  toNode: string;
  toPort: string;
}

export interface EngineVfxNodeGraph {
  id: string;
  name: string;
  nodes: EngineVfxNode[];
  edges: EngineVfxEdge[];
}

export interface EngineCompiledVfxPlan {
  executionOrder: string[];
  outputNodeId: string;
  activeNodeCount: number;
}

export interface EngineFootageMoment {
  id: string;
  sourcePath: string;
  startTicks: number;
  endTicks: number;
  transcript: string;
  ocrText?: string;
  objects?: string[];
  tags?: string[];
  embedding?: number[];
}

export interface EngineFootageSearchHit {
  moment: EngineFootageMoment;
  score: number;
  matchedTerms: string[];
}

export async function engineVfxCompileGraph(
  graph: EngineVfxNodeGraph
): Promise<EngineCompiledVfxPlan> {
  return invoke<EngineCompiledVfxPlan>("engine_vfx_compile_graph", { graph });
}

export async function engineVfxSolveHomography(
  src: [[number, number], [number, number], [number, number], [number, number]],
  dst: [[number, number], [number, number], [number, number], [number, number]]
): Promise<{ m: [[number, number, number], [number, number, number], [number, number, number]] }> {
  return invoke("engine_vfx_solve_homography", { src, dst });
}

export async function engineVisionIndexFootage(
  moments: EngineFootageMoment[]
): Promise<number> {
  return invoke<number>("engine_vision_index_footage", { moments });
}

export async function engineVisionSearchFootage(
  query: string,
  limit = 10,
  queryEmbedding?: number[]
): Promise<EngineFootageSearchHit[]> {
  return invoke<EngineFootageSearchHit[]>("engine_vision_search_footage", {
    query,
    queryEmbedding,
    limit,
  });
}
