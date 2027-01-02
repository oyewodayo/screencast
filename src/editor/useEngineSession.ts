// src/editor/useEngineSession.ts
//
// Authoritative bridge hooking Briefcast's open editor file into the canonical Rust
// `briefcast-engine` session:
//   - Opens a persisted `ProjectV2` session (`persistV2: true`) with crash-safe WAL recovery
//   - Automatically hydrates uncommitted WAL crash-recovery edits into `useVideoEditStore`
//   - Provides `dispatchAuthoritative(...)` so pro NLE ops (3-point edits, Ripple/Roll/Slip/Slide,
//     Split, Delete, Compound) execute directly inside Rust and project cleanly back into React
//   - Continuously journals rich creative edits (`editRevision`) into the Rust WAL (~180ms) and
//     atomically compacts `.v2.json` whenever `.edits.json` saves cleanly (`saveSeq`)
//   - Exposes real Rust-backed `decodeFrame` & `prefetchFrames` over the LRU `FrameCache`

import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoEditCommand, VideoEditState } from "../utils/videoEditTypes";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import type { EditorCommandBus } from "./editorCommands";
import {
  ENGINE_FPS,
  editorCommandToEngineCommand,
  engineAudioLoadClip,
  engineAudioScrub,
  engineAudioSetBuses,
  engineAudioStatus,
  engineAudioTransport,
  engineCacheStatus,
  engineCloseSession,
  engineCompactSession,
  engineDecodeFrame,
  engineDispatch,
  engineDispatchAndProject,
  engineExportV1,
  engineGpuComputeScopes,
  engineGpuExportClip,
  engineGpuExportNativeTimeline,
  engineGpuExportTimeline,
  engineGpuInfo,
  engineGpuPurgeVram,
  engineGpuRenderFrame,
  engineGpuRenderPreviewWithScopes,
  engineGpuVerifyParity,
  engineOpenFromV1,
  enginePlaybackShuttle,
  enginePrefetchFrames,
  engineSetPlaybackPreferences,
  engineSyncV1,
  type EngineAudioTransportCommand,
  type EngineCacheStatus,
  type EngineColorNodeGraph,
  type EngineColorSpace,
  type EngineCommand,
  type EngineDecodedFrameResponse,
  type EngineDispatchProjectionResult,
  type EngineDispatchResult,
  type EngineFairlightBus,
  type EngineFrameRate,
  type EngineGpuAdapterInfo,
  type EngineGpuExportClipRequest,
  type EngineGpuExportClipResult,
  type EngineGpuExportTimelineRequest,
  type EngineNativeTimelineExportRequest,
  type EngineGpuParityReport,
  type EngineGpuPreviewWithScopesResponse,
  type EngineGpuRenderedFrameResponse,
  type EngineGpuScopesResult,
  type EngineLoadedAudioClipInfo,
  type EngineNativeAudioStatus,
  type EnginePlaybackState,
  type EnginePrimaryGrade,
  type EngineSessionSummary,
  type EngineShuttleAction,
} from "./engineClient";
import type { PlaybackResolution } from "./editorTypes";

export interface UseEngineSessionInput {
  filePath: string | null;
  fileName: string | null;
  editState: VideoEditState | null;
  editRevision?: number;
  saveSeq?: number;
  onHydrateFromEngine?: (
    nextState: VideoEditState,
    options?: { markDirty?: boolean; recordUndoLabel?: VideoEditCommand["label"] }
  ) => void;
  commandBus: EditorCommandBus;
  playbackResolution: PlaybackResolution;
  preferProxies?: boolean;
  fps?: EngineFrameRate;
}

export interface EngineSessionHandle {
  sessionId: string | null;
  summary: EngineSessionSummary | null;
  playback: EnginePlaybackState;
  fps: EngineFrameRate;
  /** Non-zero when crash recovery replayed uncommitted WAL ops on session open. */
  walRecoveredOps: number;
  dismissWalRecoveredBadge: () => void;
  /** Low-level dispatch into `briefcast-engine` without re-projecting to React. */
  dispatchEngine: (
    command: EngineCommand,
    mergeKey?: string
  ) => Promise<EngineDispatchResult | null>;
  /**
   * Authoritative dispatch: runs `command` in Rust `briefcast-engine` (updating ProjectV2 + WAL)
   * and atomically projects the resulting `VideoEditState` back into `useVideoEditStore`.
   */
  dispatchAuthoritative: (
    command: EngineCommand,
    options?: { mergeKey?: string; undoLabel?: VideoEditCommand["label"] }
  ) => Promise<EngineDispatchProjectionResult | null>;
  shuttle: (action: EngineShuttleAction) => Promise<EnginePlaybackState | null>;
  /** Decodes/fetches a frame through Rust's ProxyRegistry + LRU FrameCache. */
  decodeFrame: (
    sourcePath: string,
    timeSeconds: number,
    resolution?: PlaybackResolution
  ) => Promise<EngineDecodedFrameResponse | null>;
  /** Warms upcoming playback frames in Rust's LRU FrameCache. */
  prefetchFrames: (lookaheadFrames?: number) => Promise<void>;
  /** Current cache telemetry (updated after decode/prefetch). */
  cacheStatus: EngineCacheStatus | null;
  /** Live `wgpu` Stage 2 GPU adapter & pipeline status. */
  gpuInfo: EngineGpuAdapterInfo | null;
  /** Runs the unified `wgpu` 32-bit float CST + Grade shader pipeline on a frame. */
  renderFrameGpu: (options: {
    sourcePath: string;
    timeSeconds: number;
    inputSpace?: EngineColorSpace;
    outputSpace?: EngineColorSpace;
    grade?: EnginePrimaryGrade;
    tonemapHdrToSdr?: boolean;
    resolution?: PlaybackResolution;
  }) => Promise<EngineGpuRenderedFrameResponse | null>;
  /** Runs the `wgpu` compute shader (`cs_scopes`) for live 4-mode GPU scopes. */
  computeScopesGpu: (
    sourcePath: string,
    timeSeconds: number,
    options?: {
      resolution?: PlaybackResolution;
      colorGraph?: EngineColorNodeGraph;
      grade?: EnginePrimaryGrade;
      inputSpace?: EngineColorSpace;
      outputSpace?: EngineColorSpace;
      tonemapHdrToSdr?: boolean;
    }
  ) => Promise<EngineGpuScopesResult | null>;
  /** Single-pass GPU preview + 4-mode scopes evaluation for live Program Monitor & Color page. */
  renderPreviewWithScopesGpu: (options: {
    sourcePath: string;
    timeSeconds: number;
    colorGraph?: EngineColorNodeGraph;
    grade?: EnginePrimaryGrade;
    inputSpace?: EngineColorSpace;
    outputSpace?: EngineColorSpace;
    tonemapHdrToSdr?: boolean;
    resolution?: PlaybackResolution;
  }) => Promise<EngineGpuPreviewWithScopesResponse | null>;
  /** Measures Preview vs Export PSNR parity on the active GPU compositor. */
  verifyGpuParity: (options: {
    sourcePath: string;
    timeSeconds: number;
    colorGraph?: EngineColorNodeGraph;
    resolution?: PlaybackResolution;
  }) => Promise<EngineGpuParityReport | null>;
  /** Exports a clip through the unified `wgpu` WGSL pipeline (zero intermediate frame files). */
  exportClipGpu: (request: EngineGpuExportClipRequest) => Promise<EngineGpuExportClipResult | null>;
  /** Exports a full multi-clip, multi-track sequence (transitions + PiP + audio) on `wgpu`. */
  exportTimelineGpu: (
    request: EngineGpuExportTimelineRequest
  ) => Promise<EngineGpuExportClipResult | null>;
  /** Exports a Stage 5A native photo/image timeline through the exact preview WGSL shaders. */
  exportNativeTimelineGpu: (
    request: EngineNativeTimelineExportRequest
  ) => Promise<EngineGpuExportClipResult | null>;
  /** Explicitly releases pooled GPU VRAM textures. */
  purgeGpuVram: () => Promise<number>;
  /** Live Stage 4 `cpal` native audio engine status & meters. */
  audioStatus: EngineNativeAudioStatus | null;
  refreshAudioStatus: () => Promise<EngineNativeAudioStatus | null>;
  loadAudioClipNative: (
    sourcePath: string,
    sampleRate?: number
  ) => Promise<EngineLoadedAudioClipInfo | null>;
  scrubAudioNative: (
    sourcePath: string,
    timeSeconds: number,
    windowMs?: number
  ) => Promise<EngineNativeAudioStatus | null>;
  setAudioTransportNative: (
    command: EngineAudioTransportCommand
  ) => Promise<EngineNativeAudioStatus | null>;
  setAudioBusesNative: (buses: EngineFairlightBus[]) => Promise<string[] | null>;
  sourceMonitorPath: string | null;
  setSourceMonitorPath: (path: string | null) => void;
}

const DEFAULT_PLAYBACK: EnginePlaybackState = {
  playheadTicks: 0,
  speed: 0,
  isPlaying: false,
  audioScrubbing: true,
  loopEnabled: false,
  inPointTicks: null,
  outPointTicks: null,
  dropFrameTimecode: false,
};

const WAL_SYNC_DEBOUNCE_MS = 180;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function useEngineSession({
  filePath,
  fileName,
  editState,
  editRevision = 0,
  saveSeq = 0,
  onHydrateFromEngine,
  commandBus,
  playbackResolution,
  preferProxies = false,
  fps = ENGINE_FPS.FPS_30,
}: UseEngineSessionInput): EngineSessionHandle {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [summary, setSummary] = useState<EngineSessionSummary | null>(null);
  const [playback, setPlayback] = useState<EnginePlaybackState>(DEFAULT_PLAYBACK);
  const [walRecoveredOps, setWalRecoveredOps] = useState<number>(0);
  const [cacheStatus, setCacheStatus] = useState<EngineCacheStatus | null>(null);
  const [gpuInfo, setGpuInfo] = useState<EngineGpuAdapterInfo | null>(null);
  const [audioStatus, setAudioStatus] = useState<EngineNativeAudioStatus | null>(null);
  const [sourceMonitorPath, setSourceMonitorPath] = useState<string | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const openedForFileRef = useRef<string | null>(null);
  const editStateRef = useRef<VideoEditState | null>(editState);
  editStateRef.current = editState;
  const onHydrateRef = useRef(onHydrateFromEngine);
  onHydrateRef.current = onHydrateFromEngine;
  // Suppresses redundant WAL echo when a store update originated from `dispatchAuthoritative`.
  const suppressNextSyncRef = useRef(false);
  const lastSyncedRevRef = useRef<number>(editRevision);

  // Open a canonical persisted Rust `briefcast-engine` session once per active file.
  useEffect(() => {
    if (!filePath || !editState || !isTauriRuntime()) {
      return;
    }
    if (openedForFileRef.current === filePath && sessionIdRef.current) {
      return;
    }

    let cancelled = false;
    openedForFileRef.current = filePath;
    lastSyncedRevRef.current = editRevision;

    void engineOpenFromV1({
      state: editState,
      projectName: fileName ?? filePath.split(/[\\/]/).pop() ?? "Untitled",
      fps,
      sourcePath: filePath,
      persistV2: true,
    })
      .then(async (opened) => {
        if (cancelled) {
          void engineCloseSession(opened.sessionId).catch(() => {});
          return;
        }
        setSessionId(opened.sessionId);
        setSummary(opened);
        setWalRecoveredOps(opened.walReplayedOps);

        // If the previous session exited abnormally with uncommitted WAL entries, immediately
        // project the recovered ProjectV2 state back into the live editor store.
        if (opened.walReplayedOps > 0 && onHydrateRef.current) {
          try {
            const recovered = await engineExportV1(opened.sessionId);
            if (!cancelled) {
              suppressNextSyncRef.current = true;
              onHydrateRef.current(recovered, { markDirty: true });
            }
          } catch (err) {
            console.warn("[briefcast-engine] WAL replay hydration failed:", err);
          }
        }
      })
      .catch((err) => {
        console.warn("[briefcast-engine] Failed to open authoritative session:", err);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, fileName, editState, fps]);

  // Compact & close the Rust session cleanly when switching files or unmounting.
  useEffect(() => {
    return () => {
      const id = sessionIdRef.current;
      openedForFileRef.current = null;
      if (id && isTauriRuntime()) {
        void engineCompactSession(id)
          .catch(() => {})
          .finally(() => {
            void engineCloseSession(id).catch(() => {});
          });
      }
      setSessionId(null);
      setSummary(null);
      setPlayback(DEFAULT_PLAYBACK);
      setWalRecoveredOps(0);
    };
  }, [filePath]);

  // Defer live Stage 2 `wgpu` GPU & Stage 4 `cpal` audio probes briefly after mount so initial
  // workspace chunk loading & first video frame decode never contend with Vulkan/DX12 shader compile.
  useEffect(() => {
    if (!sessionId || !isTauriRuntime()) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      if (!alive) return;
      void engineGpuInfo()
        .then((info) => {
          if (alive) setGpuInfo(info);
        })
        .catch(() => {});
      void engineAudioStatus()
        .then((status) => {
          if (alive) setAudioStatus(status);
        })
        .catch(() => {});
    }, 1200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [sessionId]);

  // Sync proxy & playback resolution preferences into Rust `ProxyRegistry`.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void engineSetPlaybackPreferences(preferProxies, playbackResolution).catch(() => {});
  }, [preferProxies, playbackResolution]);

  // Continuously journal rich creative store mutations into the Rust WAL (~180ms debounce) so
  // every studio edit (captions, color relight, scenes, overlays, mixer) gets crash-safe durability.
  useEffect(() => {
    if (!sessionId || !isTauriRuntime()) return;
    if (editRevision === lastSyncedRevRef.current) return;
    lastSyncedRevRef.current = editRevision;

    if (suppressNextSyncRef.current) {
      suppressNextSyncRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      const id = sessionIdRef.current;
      const latest = editStateRef.current;
      if (!id || !latest) return;
      void engineSyncV1(id, latest, "studio-edit")
        .then((res) => {
          setSummary((prev) =>
            prev
              ? {
                  ...prev,
                  revision: res.revision,
                  canUndo: res.canUndo,
                  canRedo: res.canRedo,
                  activeTimelineId: res.activeTimelineId,
                  durationTicks: res.durationTicks,
                }
              : prev
          );
        })
        .catch(() => {});
    }, WAL_SYNC_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [sessionId, editRevision]);

  // Atomically compact `.v2.json` and clear `.v2.json.wal` after `.edits.json` flushes cleanly.
  useEffect(() => {
    if (!sessionId || saveSeq === 0 || !isTauriRuntime()) return;
    const latest = editStateRef.current;
    const id = sessionId;
    const syncFirst = latest ? engineSyncV1(id, latest, "save-sync").catch(() => null) : Promise.resolve(null);
    void syncFirst.finally(() => {
      void engineCompactSession(id).catch(() => {});
    });
  }, [sessionId, saveSeq]);

  // Mirror direct EditorCommandBus editorial actions into the live engine session.
  useEffect(() => {
    return commandBus.subscribe((entry) => {
      if (!entry.result.ok) return;
      const id = sessionIdRef.current;
      if (!id || !isTauriRuntime()) return;
      const mapped = editorCommandToEngineCommand(entry.command, {
        playheadSeconds: getPlayheadOutputTime(),
      });
      if (!mapped) return;
      void engineDispatch(id, mapped)
        .then((res) => {
          setSummary((prev) =>
            prev
              ? {
                  ...prev,
                  revision: res.revision,
                  canUndo: res.canUndo,
                  canRedo: res.canRedo,
                  activeTimelineId: res.activeTimelineId,
                  durationTicks: res.durationTicks,
                }
              : prev
          );
        })
        .catch(() => {});
    });
  }, [commandBus]);

  const dispatchEngine = useCallback(
    async (command: EngineCommand, mergeKey?: string): Promise<EngineDispatchResult | null> => {
      const id = sessionIdRef.current;
      if (!id || !isTauriRuntime()) return null;
      const res = await engineDispatch(id, command, mergeKey);
      setSummary((prev) =>
        prev
          ? {
              ...prev,
              revision: res.revision,
              canUndo: res.canUndo,
              canRedo: res.canRedo,
              activeTimelineId: res.activeTimelineId,
              durationTicks: res.durationTicks,
            }
          : prev
      );
      return res;
    },
    []
  );

  const dispatchAuthoritative = useCallback(
    async (
      command: EngineCommand,
      options?: { mergeKey?: string; undoLabel?: VideoEditCommand["label"] }
    ): Promise<EngineDispatchProjectionResult | null> => {
      const id = sessionIdRef.current;
      if (!id || !isTauriRuntime()) return null;
      const projected = await engineDispatchAndProject(id, command, options?.mergeKey);
      const res = projected.result;
      setSummary((prev) =>
        prev
          ? {
              ...prev,
              revision: res.revision,
              canUndo: res.canUndo,
              canRedo: res.canRedo,
              activeTimelineId: res.activeTimelineId,
              durationTicks: res.durationTicks,
            }
          : prev
      );
      if (onHydrateRef.current) {
        suppressNextSyncRef.current = true;
        onHydrateRef.current(projected.v1State, {
          markDirty: true,
          recordUndoLabel: options?.undoLabel,
        });
      }
      return projected;
    },
    []
  );

  const shuttle = useCallback(
    async (action: EngineShuttleAction): Promise<EnginePlaybackState | null> => {
      const id = sessionIdRef.current;
      if (!id || !isTauriRuntime()) return null;
      const next = await enginePlaybackShuttle(id, action);
      setPlayback(next);
      return next;
    },
    []
  );

  const decodeFrame = useCallback(
    async (
      sourcePath: string,
      timeSeconds: number,
      resolution?: PlaybackResolution
    ): Promise<EngineDecodedFrameResponse | null> => {
      if (!isTauriRuntime()) return null;
      const decoded = await engineDecodeFrame({
        sourcePath,
        timeSeconds,
        fps,
        resolution: resolution ?? playbackResolution,
      });
      setCacheStatus((prev) => ({
        frameCache: decoded.cacheStats,
        renderCacheSegments: prev?.renderCacheSegments ?? 0,
        readyProxies: prev?.readyProxies ?? 0,
      }));
      return decoded;
    },
    [fps, playbackResolution]
  );

  const prefetchFrames = useCallback(async (lookaheadFrames = 6): Promise<void> => {
    const id = sessionIdRef.current;
    if (!id || !isTauriRuntime()) return;
    await enginePrefetchFrames(id, lookaheadFrames);
    const status = await engineCacheStatus().catch(() => null);
    if (status) setCacheStatus(status);
  }, []);

  const renderFrameGpu = useCallback(
    async (options: {
      sourcePath: string;
      timeSeconds: number;
      inputSpace?: EngineColorSpace;
      outputSpace?: EngineColorSpace;
      grade?: EnginePrimaryGrade;
      tonemapHdrToSdr?: boolean;
      resolution?: PlaybackResolution;
    }): Promise<EngineGpuRenderedFrameResponse | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuRenderFrame({
        ...options,
        resolution: options.resolution ?? playbackResolution,
      });
    },
    [playbackResolution]
  );

  const computeScopesGpu = useCallback(
    async (
      sourcePath: string,
      timeSeconds: number,
      options?: {
        resolution?: PlaybackResolution;
        colorGraph?: EngineColorNodeGraph;
        grade?: EnginePrimaryGrade;
        inputSpace?: EngineColorSpace;
        outputSpace?: EngineColorSpace;
        tonemapHdrToSdr?: boolean;
      }
    ): Promise<EngineGpuScopesResult | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuComputeScopes({
        sourcePath,
        timeSeconds,
        resolution: options?.resolution ?? "quarter",
        colorGraph: options?.colorGraph,
        grade: options?.grade,
        inputSpace: options?.inputSpace,
        outputSpace: options?.outputSpace,
        tonemapHdrToSdr: options?.tonemapHdrToSdr,
      });
    },
    []
  );

  const renderPreviewWithScopesGpu = useCallback(
    async (options: {
      sourcePath: string;
      timeSeconds: number;
      colorGraph?: EngineColorNodeGraph;
      grade?: EnginePrimaryGrade;
      inputSpace?: EngineColorSpace;
      outputSpace?: EngineColorSpace;
      tonemapHdrToSdr?: boolean;
      resolution?: PlaybackResolution;
    }): Promise<EngineGpuPreviewWithScopesResponse | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuRenderPreviewWithScopes({
        ...options,
        resolution: options.resolution ?? playbackResolution,
      });
    },
    [playbackResolution]
  );

  const verifyGpuParity = useCallback(
    async (options: {
      sourcePath: string;
      timeSeconds: number;
      colorGraph?: EngineColorNodeGraph;
      resolution?: PlaybackResolution;
    }): Promise<EngineGpuParityReport | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuVerifyParity(options);
    },
    []
  );

  const exportClipGpu = useCallback(
    async (request: EngineGpuExportClipRequest): Promise<EngineGpuExportClipResult | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuExportClip(request);
    },
    []
  );

  const exportTimelineGpu = useCallback(
    async (request: EngineGpuExportTimelineRequest): Promise<EngineGpuExportClipResult | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuExportTimeline(request);
    },
    []
  );

  const exportNativeTimelineGpu = useCallback(
    async (
      request: EngineNativeTimelineExportRequest
    ): Promise<EngineGpuExportClipResult | null> => {
      if (!isTauriRuntime()) return null;
      return engineGpuExportNativeTimeline(request);
    },
    []
  );

  const purgeGpuVram = useCallback(async (): Promise<number> => {
    if (!isTauriRuntime()) return 0;
    const purged = await engineGpuPurgeVram();
    const refreshed = await engineGpuInfo().catch(() => null);
    if (refreshed) setGpuInfo(refreshed);
    return purged;
  }, []);

  const refreshAudioStatus = useCallback(async (): Promise<EngineNativeAudioStatus | null> => {
    if (!isTauriRuntime()) return null;
    const st = await engineAudioStatus();
    setAudioStatus(st);
    return st;
  }, []);

  const loadAudioClipNative = useCallback(
    async (sourcePath: string, sampleRate?: number): Promise<EngineLoadedAudioClipInfo | null> => {
      if (!isTauriRuntime()) return null;
      const loaded = await engineAudioLoadClip(sourcePath, sampleRate);
      const st = await engineAudioStatus().catch(() => null);
      if (st) setAudioStatus(st);
      return loaded;
    },
    []
  );

  const scrubAudioNative = useCallback(
    async (
      sourcePath: string,
      timeSeconds: number,
      windowMs?: number
    ): Promise<EngineNativeAudioStatus | null> => {
      if (!isTauriRuntime()) return null;
      const st = await engineAudioScrub(sourcePath, timeSeconds, windowMs);
      setAudioStatus(st);
      return st;
    },
    []
  );

  const setAudioTransportNative = useCallback(
    async (command: EngineAudioTransportCommand): Promise<EngineNativeAudioStatus | null> => {
      if (!isTauriRuntime()) return null;
      const st = await engineAudioTransport(command);
      setAudioStatus(st);
      return st;
    },
    []
  );

  const setAudioBusesNative = useCallback(
    async (buses: EngineFairlightBus[]): Promise<string[] | null> => {
      if (!isTauriRuntime()) return null;
      const order = await engineAudioSetBuses(buses);
      const st = await engineAudioStatus().catch(() => null);
      if (st) setAudioStatus(st);
      return order;
    },
    []
  );

  const dismissWalRecoveredBadge = useCallback(() => setWalRecoveredOps(0), []);

  return {
    sessionId,
    summary,
    playback,
    fps,
    walRecoveredOps,
    dismissWalRecoveredBadge,
    dispatchEngine,
    dispatchAuthoritative,
    shuttle,
    decodeFrame,
    prefetchFrames,
    cacheStatus,
    gpuInfo,
    renderFrameGpu,
    computeScopesGpu,
    renderPreviewWithScopesGpu,
    verifyGpuParity,
    exportClipGpu,
    exportTimelineGpu,
    exportNativeTimelineGpu,
    purgeGpuVram,
    audioStatus,
    refreshAudioStatus,
    loadAudioClipNative,
    scrubAudioNative,
    setAudioTransportNative,
    setAudioBusesNative,
    sourceMonitorPath,
    setSourceMonitorPath,
  };
}
