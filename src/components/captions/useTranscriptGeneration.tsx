// components/captions/useTranscriptGeneration.tsx
//
// Transcribing the timeline's source files with the offline speech engine (generate_caption_words,
// conversion.rs) - shared by the Captions tool (burned-in captions) and the Transcript panel (edit
// by transcript). Backed by `captionJobStore.ts` so closing or clicking outside the popover keeps
// Whisper running seamlessly in the background and applies captions automatically when done.
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CaptionWord } from "../../utils/videoEditTypes";
import {
  cancelCaptionJob,
  dismissCaptionJob,
  startCaptionJob,
  useCaptionJob,
} from "../../utils/captionJobStore";

export interface GenerationProgress {
  index: number;
  total: number;
  progress: number;
  downloadingModel: boolean;
}

export function useTranscriptGeneration(options: {
  sourcePaths: string[];
  language: string;
  // Whether a transcript already exists - the resume probe only matters before the first one.
  hasTranscripts: boolean;
  onGenerated: (language: string, transcripts: Record<string, CaptionWord[]>) => void;
  telemetryEvent: string;
}) {
  const { sourcePaths, language, hasTranscripts, onGenerated, telemetryEvent } = options;
  const job = useCaptionJob();
  const [localError, setLocalError] = useState<string | null>(null);

  const generating: GenerationProgress | null =
    job.phase === "running"
      ? {
          index: job.index,
          total: job.total,
          progress: job.progress,
          downloadingModel: job.downloadingModel,
        }
      : null;

  const error = localError ?? (job.phase === "error" ? job.error : null);
  const setError = (msg: string | null) => {
    setLocalError(msg);
    if (msg === null && job.phase === "error") dismissCaptionJob();
  };

  // An interrupted generation (app closed mid-way) keeps its finished pieces - generate_caption_words
  // resumes from them. Shown on the button so "Generate" doesn't look like starting over.
  const [resumable, setResumable] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    if (hasTranscripts || generating) return;
    let cancelled = false;
    Promise.all(
      sourcePaths.map((p) =>
        invoke<{ done: number; total: number } | null>("caption_job_progress", {
          inputPath: p,
          language,
          words: true,
        }).catch(() => null)
      )
    ).then((jobs) => {
      if (cancelled) return;
      const found = jobs.filter((j): j is { done: number; total: number } => !!j);
      setResumable(
        found.length > 0
          ? {
              done: found.reduce((a, j) => a + j.done, 0),
              total: found.reduce((a, j) => a + j.total, 0),
            }
          : null
      );
    });
    return () => {
      cancelled = true;
    };
  }, [hasTranscripts, generating, sourcePaths, language]);

  const cancel = () => {
    cancelCaptionJob();
  };

  const generate = async (paths: string[], lang: string) => {
    if (paths.length === 0 || job.phase === "running") return;
    setLocalError(null);
    await startCaptionJob({
      paths,
      language: lang,
      projectKey: sourcePaths[0] ?? null,
      telemetryEvent,
      onGenerated,
    });
  };

  return { generate, cancel, generating, error, setError, resumable };
}

export const GenerationProgressBar: React.FC<{
  generating: GenerationProgress;
  onCancel: () => void;
}> = ({ generating, onCancel }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[11px] text-white/75">
      <span>
        {generating.downloadingModel
          ? "Downloading speech model..."
          : generating.total > 1
            ? `Transcribing clip ${generating.index + 1} of ${generating.total}...`
            : "Transcribing in background..."}
      </span>
      <span className="flex items-center gap-2">
        <span className="tabular-nums text-white/60">{Math.round(generating.progress)}%</span>
        <button
          type="button"
          onClick={onCancel}
          className="text-white/50 hover:text-white transition-colors"
        >
          Cancel
        </button>
      </span>
    </div>
    <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
      <div
        className="h-full bg-blue-500 transition-[width] duration-150"
        style={{ width: `${Math.min(100, Math.max(2, generating.progress))}%` }}
      />
    </div>
    <p className="text-[10px] text-white/45">
      You can close this window and keep editing — captions will apply automatically when done.
    </p>
  </div>
);
