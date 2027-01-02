// utils/captionJobStore.ts
//
// Persistent module-level background job store for 100% offline Whisper auto-captioning.
// Because transcribing long videos takes seconds to minutes, the job lives here rather than
// inside CaptionsPanel's React state: clicking elsewhere or closing the Captions popover never
// cancels or hides progress, and finished transcripts are applied cleanly to the timeline.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CaptionWord } from "./videoEditTypes";
import { trackEvent } from "./telemetry";

export interface CaptionJobState {
  phase: "idle" | "running" | "done" | "error";
  projectKey: string | null;
  language: string;
  index: number;
  total: number;
  progress: number;
  downloadingModel: boolean;
  summary: string | null;
  error: string | null;
}

const IDLE_STATE: CaptionJobState = {
  phase: "idle",
  projectKey: null,
  language: "auto",
  index: 0,
  total: 0,
  progress: 0,
  downloadingModel: false,
  summary: null,
  error: null,
};

let state: CaptionJobState = IDLE_STATE;
let activeJobId = 0;
let cancelled = false;
const listeners = new Set<() => void>();

function emit(next: CaptionJobState) {
  state = next;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useCaptionJob(): CaptionJobState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getCaptionJobState(): CaptionJobState {
  return state;
}

export function dismissCaptionJob(): void {
  if (state.phase === "running") return;
  emit(IDLE_STATE);
}

export function cancelCaptionJob(): void {
  cancelled = true;
  activeJobId += 1;
  void invoke("cancel_transcription").catch(() => {});
  emit(IDLE_STATE);
}

export interface StartCaptionJobOptions {
  paths: string[];
  language: string;
  projectKey?: string | null;
  telemetryEvent?: string;
  onGenerated: (language: string, transcripts: Record<string, CaptionWord[]>) => void;
  onSummary?: (totalWords: number) => string;
}

/**
 * Starts an offline Whisper transcription batch in the background. Safe to call even if the
 * invoking UI popover closes immediately afterward.
 */
export async function startCaptionJob(options: StartCaptionJobOptions): Promise<boolean> {
  const { paths, language, projectKey = null, telemetryEvent, onGenerated, onSummary } = options;
  if (paths.length === 0 || state.phase === "running") return false;

  const jobId = ++activeJobId;
  cancelled = false;
  emit({
    phase: "running",
    projectKey,
    language,
    index: 0,
    total: paths.length,
    progress: 0,
    downloadingModel: false,
    summary: null,
    error: null,
  });

  const unlisten = await listen<number>("captions-progress", (event) => {
    if (activeJobId !== jobId || state.phase !== "running") return;
    emit({ ...state, progress: event.payload, downloadingModel: false });
  });
  const unlistenModel = await listen<{ downloaded: number; total: number }>(
    "whisper-model-download",
    (event) => {
      if (activeJobId !== jobId || state.phase !== "running") return;
      const { downloaded, total } = event.payload;
      const downloading = downloaded < total;
      emit({
        ...state,
        downloadingModel: downloading,
        progress: downloading && total > 0 ? (downloaded / total) * 100 : 0,
      });
    }
  );

  try {
    const transcripts: Record<string, CaptionWord[]> = {};
    for (let i = 0; i < paths.length; i++) {
      if (cancelled || activeJobId !== jobId) return false;
      emit({ ...state, index: i, progress: 0 });
      // eslint-disable-next-line no-await-in-loop
      transcripts[paths[i]] = await invoke<CaptionWord[]>("generate_caption_words", {
        inputPath: paths[i],
        language,
      });
    }
    if (cancelled || activeJobId !== jobId) return false;

    onGenerated(language, transcripts);
    if (telemetryEvent) {
      trackEvent(telemetryEvent, { language, files: paths.length });
    }
    const totalWords = Object.values(transcripts).reduce((acc, w) => acc + w.length, 0);
    emit({
      phase: "done",
      projectKey,
      language,
      index: paths.length,
      total: paths.length,
      progress: 100,
      downloadingModel: false,
      summary:
        onSummary?.(totalWords) ??
        `Captions ready (${totalWords.toLocaleString()} words) — applied to timeline.`,
      error: null,
    });
    return true;
  } catch (err) {
    if (cancelled || activeJobId !== jobId || /cancel/i.test(String(err))) {
      if (activeJobId === jobId) emit(IDLE_STATE);
      return false;
    }
    console.error("Transcription failed:", err);
    emit({
      ...state,
      phase: "error",
      error: String(err instanceof Error ? err.message : err),
    });
    return false;
  } finally {
    unlisten();
    unlistenModel();
  }
}
