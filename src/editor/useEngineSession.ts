// src/editor/useEngineSession.ts
//
// Live bridge hooking Briefcast's open editor file into the canonical Rust
// `briefcast-engine` session. Runs in strangler-shadow mode during Stage 1:
//   - Opens/closes a Rust `ProjectV2` session automatically per active file
//   - Mirrors supported EditorCommandBus mutations into `briefcast-engine`
//   - Exposes J/K/L shuttle, In/Out loop state, 3-point editing, and pro trim dispatch
//   - Syncs proxy/resolution preferences into `briefcast-engine::media::ProxyRegistry`

import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoEditState } from "../utils/videoEditTypes";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import type { EditorCommandBus } from "./editorCommands";
import {
  ENGINE_FPS,
  editorCommandToEngineCommand,
  engineCloseSession,
  engineDispatch,
  engineOpenFromV1,
  enginePlaybackShuttle,
  engineSetPlaybackPreferences,
  type EngineCommand,
  type EngineDispatchResult,
  type EngineFrameRate,
  type EnginePlaybackState,
  type EngineSessionSummary,
  type EngineShuttleAction,
} from "./engineClient";
import type { PlaybackResolution } from "./editorTypes";

export interface UseEngineSessionInput {
  filePath: string | null;
  fileName: string | null;
  editState: VideoEditState | null;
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
  dispatchEngine: (
    command: EngineCommand,
    mergeKey?: string
  ) => Promise<EngineDispatchResult | null>;
  shuttle: (action: EngineShuttleAction) => Promise<EnginePlaybackState | null>;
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

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function useEngineSession({
  filePath,
  fileName,
  editState,
  commandBus,
  playbackResolution,
  preferProxies = false,
  fps = ENGINE_FPS.FPS_30,
}: UseEngineSessionInput): EngineSessionHandle {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [summary, setSummary] = useState<EngineSessionSummary | null>(null);
  const [playback, setPlayback] = useState<EnginePlaybackState>(DEFAULT_PLAYBACK);
  const [sourceMonitorPath, setSourceMonitorPath] = useState<string | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = sessionId;
  const openedForFileRef = useRef<string | null>(null);

  // Open a canonical Rust `briefcast-engine` session once per opened file's initial editState.
  useEffect(() => {
    if (!filePath || !editState || !isTauriRuntime()) {
      return;
    }
    if (openedForFileRef.current === filePath && sessionIdRef.current) {
      return;
    }

    let cancelled = false;
    openedForFileRef.current = filePath;

    void engineOpenFromV1({
      state: editState,
      projectName: fileName ?? filePath.split(/[\\/]/).pop() ?? "Untitled",
      fps,
      sourcePath: filePath,
      persistV2: false,
    })
      .then((opened) => {
        if (cancelled) {
          void engineCloseSession(opened.sessionId).catch(() => {});
          return;
        }
        setSessionId(opened.sessionId);
        setSummary(opened);
      })
      .catch((err) => {
        console.warn("[briefcast-engine] Failed to open shadow session:", err);
      });

    return () => {
      cancelled = true;
    };
  }, [filePath, fileName, editState, fps]);

  // Close the Rust session when switching files or unmounting.
  useEffect(() => {
    return () => {
      const id = sessionIdRef.current;
      openedForFileRef.current = null;
      if (id && isTauriRuntime()) {
        void engineCloseSession(id).catch(() => {});
      }
      setSessionId(null);
      setSummary(null);
      setPlayback(DEFAULT_PLAYBACK);
    };
  }, [filePath]);

  // Sync proxy & playback resolution preferences into Rust `ProxyRegistry`.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void engineSetPlaybackPreferences(preferProxies, playbackResolution).catch(() => {});
  }, [preferProxies, playbackResolution]);

  // Shadow-mirror supported EditorCommandBus commands into `briefcast-engine`.
  useEffect(() => {
    return commandBus.subscribe((entry) => {
      if (!entry.result.ok) return;
      const id = sessionIdRef.current;
      if (!id || !isTauriRuntime()) return;
      const mapped = editorCommandToEngineCommand(entry.command, {
        playheadSeconds: getPlayheadOutputTime(),
      });
      if (!mapped) return;
      void engineDispatch(id, mapped).catch(() => {});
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

  return {
    sessionId,
    summary,
    playback,
    fps,
    dispatchEngine,
    shuttle,
    sourceMonitorPath,
    setSourceMonitorPath,
  };
}
