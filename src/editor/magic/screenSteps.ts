// src/editor/magic/screenSteps.ts
//
// TypeScript bridge for local Rust OCR Auto-Steps & YouTube Chapters (`detect_screen_steps`).
// Scans the open timeline locally at 1 fps (skipping static frames), extracts page titles /
// headings / URL slugs, and converts them into either:
//   - VideoChapter[] for YouTube timestamps & player chapter scrubbing (`editStore.setChapters`), or
//   - Transparent animated Step Lower-Third StageScene commands (`overlay.createCustomScene`).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { clipOutputDuration } from "../../utils/clipTiming";
import type { Clip, VideoChapter } from "../../utils/videoEditTypes";
import type { EditorCommandOf } from "../editorCommands";
import type { BrandAccentOptions } from "./transcriptCallouts";

interface RawDetectedScreenStep {
  rangeIndex: number;
  sourcePath: string;
  sourceTime: number;
  title: string;
  sourceHint: "heading" | "url" | "tab" | string;
}

export interface ScreenStepSuggestion {
  id: string;
  rangeIndex: number;
  sourcePath: string;
  sourceTime: number;
  outputTime: number;
  title: string;
  sourceHint: string;
}

export async function cancelScreenStepsScan(jobId: string): Promise<void> {
  await invoke("cancel_find_sensitive_text", { jobId }).catch(() => {});
}

export async function scanScreenSteps(params: {
  clips: Clip[];
  jobId?: string;
  fps?: number;
  minGapSec?: number;
  maxSteps?: number;
  onProgress?: (progress: number, found: number) => void;
}): Promise<{ jobId: string; steps: ScreenStepSuggestion[] }> {
  const { clips, onProgress } = params;
  const jobId = params.jobId ?? `steps_${crypto.randomUUID()}`;

  // Build range list + output-time mapping for non-image video clips.
  const rangeMeta: Array<{
    clipIndex: number;
    sourcePath: string;
    start: number;
    end: number;
    speed: number;
    outStart: number;
  }> = [];

  let cursor = 0;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const dur = clipOutputDuration(clip);
    const outStart = cursor;
    cursor += dur;
    if (!clip.sourcePath || clip.end - clip.start <= 0.15) continue;
    rangeMeta.push({
      clipIndex: i,
      sourcePath: clip.sourcePath,
      start: clip.start,
      end: clip.end,
      speed: clip.speed ?? 1,
      outStart,
    });
  }

  if (rangeMeta.length === 0) {
    return { jobId, steps: [] };
  }

  const unlisten = await listen<{ jobId: string; progress: number; found: number }>(
    "detect-screen-steps-progress",
    (event) => {
      if (event.payload.jobId === jobId) {
        onProgress?.(event.payload.progress, event.payload.found);
      }
    }
  );

  try {
    const raw = await invoke<RawDetectedScreenStep[]>("detect_screen_steps", {
      request: {
        jobId,
        ranges: rangeMeta.map((r) => ({
          sourcePath: r.sourcePath,
          start: r.start,
          end: r.end,
        })),
        fps: params.fps ?? 1.0,
        minGapSec: params.minGapSec ?? 3.5,
        maxSteps: params.maxSteps ?? 16,
      },
    });

    const steps: ScreenStepSuggestion[] = raw.map((item, idx) => {
      const meta = rangeMeta[item.rangeIndex];
      const relSource = meta ? Math.max(0, item.sourceTime - meta.start) : 0;
      const outputTime = meta ? meta.outStart + relSource / meta.speed : item.sourceTime;
      return {
        id: `step_${idx + 1}_${Math.round(outputTime * 10)}`,
        rangeIndex: item.rangeIndex,
        sourcePath: item.sourcePath,
        sourceTime: item.sourceTime,
        outputTime,
        title: item.title,
        sourceHint: item.sourceHint,
      };
    });

    return { jobId, steps };
  } finally {
    unlisten();
  }
}

export function stepsToVideoChapters(steps: ScreenStepSuggestion[]): VideoChapter[] {
  return steps.map((step, i) => ({
    id: `ch_${crypto.randomUUID()}`,
    sourcePath: step.sourcePath,
    sourceTime: step.sourceTime,
    label: `${i + 1}. ${step.title}`,
  }));
}

export function stepsToLowerThirdCommands(
  steps: ScreenStepSuggestion[],
  brand?: BrandAccentOptions
): EditorCommandOf<"overlay.createCustomScene">[] {
  const accent = brand?.accentColor || "#38bdf8";
  const primary = brand?.primaryColor || "#0f172a";

  return steps.map((step, idx) => {
    const badge = `STEP ${String(idx + 1).padStart(2, "0")}`;
    return {
      type: "overlay.createCustomScene",
      spec: {
        name: `${badge} · ${step.title.slice(0, 24)}`,
        startTime: Math.max(0, step.outputTime),
        background: null,
        elements: [
          {
            id: "bar",
            kind: "shape",
            x: 0.045,
            y: 0.78,
            width: 0.44,
            height: 0.135,
            backgroundColor: primary,
            cornerStyle: "rounded",
          },
          {
            id: "pill",
            kind: "shape",
            x: 0.062,
            y: 0.798,
            width: 0.11,
            height: 0.038,
            backgroundColor: accent,
            cornerStyle: "pill",
          },
          {
            id: "badge",
            kind: "text",
            text: badge,
            x: 0.068,
            y: 0.802,
            width: 0.098,
            height: 0.032,
            color: "#09090b",
            fontSize: 17,
          },
          {
            id: "heading",
            kind: "text",
            text: step.title,
            x: 0.062,
            y: 0.846,
            width: 0.405,
            height: 0.055,
            color: "#ffffff",
            fontSize: 28,
          },
        ],
        beats: [{ hold: 2.8, revealIds: ["bar", "pill", "badge", "heading"] }],
      },
    };
  });
}
