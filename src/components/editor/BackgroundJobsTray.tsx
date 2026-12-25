// components/editor/BackgroundJobsTray.tsx
//
// Unified, collapsible, non-blocking Background Jobs Queue in the top-right corner of the
// editor preview. Aggregates all long-running local tasks — Find & Hide face/PII blur,
// Offline Whisper Auto-Captions, Moving-Video MagicMask / RVM Matting, MKV/HEVC Fast-Remux
// preview conform, and Video Export — so the creator can keep editing uninterrupted.

import React, { useEffect, useState } from "react";
import { IoChevronDown, IoChevronUp, IoCloseOutline, IoLayersOutline } from "react-icons/io5";
import type { FindStatus } from "../video/FindHideTool";
import {
  cancelBackgroundRemoval,
  dismissBackgroundError,
  useAllBackgroundJobs,
} from "../../utils/backgroundRemoval";
import {
  cancelCaptionJob,
  dismissCaptionJob,
  useCaptionJob,
} from "../../utils/captionJobStore";
import {
  CLIP_PREVIEW_CONFORM_EVENT,
  type ClipPreviewConformEventDetail,
} from "../../utils/playableVideo";

export interface BackgroundJobsTrayProps {
  isFinding: boolean;
  findStatus: FindStatus;
  onCancelFind: () => void;
  onDismissFind: () => void;
  onRetryFind: () => void;
  isExporting?: boolean;
  exportProgress?: number;
}

interface UnifiedJob {
  id: string;
  label: string;
  sublabel?: string;
  phase: "running" | "done" | "error";
  progress: number; // 0..100
  accent: "emerald" | "blue" | "sky" | "amber";
  onStop?: () => void;
  onDismiss?: () => void;
  onRetry?: () => void;
}

export const BackgroundJobsTray: React.FC<BackgroundJobsTrayProps> = ({
  isFinding,
  findStatus,
  onCancelFind,
  onDismissFind,
  onRetryFind,
  isExporting = false,
  exportProgress = 0,
}) => {
  const captionJob = useCaptionJob();
  const bgJobs = useAllBackgroundJobs();
  const [conformJobs, setConformJobs] = useState<Map<string, ClipPreviewConformEventDetail>>(
    () => new Map()
  );
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const onConform = (ev: Event) => {
      const detail = (ev as CustomEvent<ClipPreviewConformEventDetail>).detail;
      if (!detail?.sourcePath) return;
      setConformJobs((prev) => {
        const next = new Map(prev);
        if (detail.phase === "done") {
          next.delete(detail.sourcePath);
        } else {
          next.set(detail.sourcePath, detail);
        }
        return next;
      });
    };
    window.addEventListener(CLIP_PREVIEW_CONFORM_EVENT, onConform);
    return () => window.removeEventListener(CLIP_PREVIEW_CONFORM_EVENT, onConform);
  }, []);

  const items: UnifiedJob[] = [];

  // 1. Find & Hide (when panel is closed)
  if (!isFinding && findStatus.phase !== "idle") {
    if (findStatus.phase === "downloading" || findStatus.phase === "searching") {
      items.push({
        id: "find-hide",
        label:
          findStatus.phase === "downloading"
            ? "Downloading face AI"
            : findStatus.label ?? "Applying face blur",
        sublabel:
          findStatus.phase === "searching" && findStatus.found > 0
            ? `${findStatus.found} tracked · keep editing`
            : "Running in background — keep editing",
        phase: "running",
        progress: Math.round(findStatus.progress * 100),
        accent: findStatus.phase === "downloading" ? "sky" : "emerald",
        onStop: onCancelFind,
      });
    } else if (findStatus.phase === "done") {
      items.push({
        id: "find-hide",
        label:
          findStatus.summary ??
          `Applied ${findStatus.found} tracked ${findStatus.found === 1 ? "blur" : "blurs"}`,
        phase: "done",
        progress: 100,
        accent: "emerald",
        onDismiss: onDismissFind,
      });
    } else {
      items.push({
        id: "find-hide",
        label: findStatus.message,
        phase: "error",
        progress: 0,
        accent: "emerald",
        onRetry: onRetryFind,
        onDismiss: onDismissFind,
      });
    }
  }

  // 2. Offline Whisper Auto-Captions
  if (captionJob.phase !== "idle") {
    if (captionJob.phase === "running") {
      items.push({
        id: "captions",
        label: captionJob.downloadingModel
          ? "Downloading Whisper"
          : captionJob.total > 1
            ? `Captions (${captionJob.index + 1}/${captionJob.total})`
            : "Transcribing captions",
        sublabel: "Running offline — keep editing",
        phase: "running",
        progress: Math.round(captionJob.progress),
        accent: "blue",
        onStop: cancelCaptionJob,
      });
    } else if (captionJob.phase === "done") {
      items.push({
        id: "captions",
        label: captionJob.summary ?? "Captions ready — applied to timeline",
        phase: "done",
        progress: 100,
        accent: "blue",
        onDismiss: dismissCaptionJob,
      });
    } else {
      items.push({
        id: "captions",
        label: captionJob.error ?? "Caption transcription failed",
        phase: "error",
        progress: 0,
        accent: "blue",
        onDismiss: dismissCaptionJob,
      });
    }
  }

  // 3. Moving-Video MagicMask / RVM Subject Matting
  bgJobs.forEach((job, key) => {
    const isMagic = key.startsWith("magicmask_") || key.startsWith("textbehind_");
    const name = key.startsWith("textbehind_")
      ? "Text Behind Subject"
      : isMagic
        ? "MagicMask subject matting"
        : "Background removal";
    if (job.phase === "error") {
      items.push({
        id: `bg:${key}`,
        label: `${name}: ${job.message}`,
        phase: "error",
        progress: 0,
        accent: "emerald",
        onDismiss: () => dismissBackgroundError(key),
      });
    } else {
      items.push({
        id: `bg:${key}`,
        label: job.phase === "download" ? "Downloading RVM AI" : name,
        sublabel: "DirectML GPU · keep editing",
        phase: "running",
        progress: Math.round(job.progress * 100),
        accent: "emerald",
        onStop: () => cancelBackgroundRemoval(key),
      });
    }
  });

  // 4. MKV / HEVC Fast-Remux Preview Conform
  conformJobs.forEach((detail, key) => {
    if (detail.phase === "error") {
      items.push({
        id: `conform:${key}`,
        label: `Preview prepare failed (${detail.fileName})`,
        phase: "error",
        progress: 0,
        accent: "amber",
        onDismiss: () =>
          setConformJobs((prev) => {
            const next = new Map(prev);
            next.delete(key);
            return next;
          }),
      });
    } else {
      items.push({
        id: `conform:${key}`,
        label: `Fast-remuxing ${detail.fileName}`,
        sublabel: "Optimizing smooth playback",
        phase: "running",
        progress: detail.progress ?? 10,
        accent: "amber",
      });
    }
  });

  // 5. Video Export
  if (isExporting) {
    items.push({
      id: "export",
      label: "Exporting video",
      sublabel: "Rendering final file",
      phase: "running",
      progress: Math.round(exportProgress),
      accent: "sky",
    });
  }

  if (items.length === 0) return null;

  const running = items.filter((i) => i.phase === "running");
  const avgProgress =
    running.length > 0
      ? Math.round(running.reduce((acc, i) => acc + i.progress, 0) / running.length)
      : 100;

  const barClass = (accent: UnifiedJob["accent"]) =>
    accent === "blue"
      ? "bg-blue-400"
      : accent === "sky"
        ? "bg-sky-400"
        : accent === "amber"
          ? "bg-amber-400"
          : "bg-emerald-400";

  return (
    <div
      className="absolute right-3 top-3 pointer-events-auto w-64 rounded-xl bg-neutral-900/92 backdrop-blur-md border border-white/15 shadow-2xl text-white/90 overflow-hidden"
      style={{ zIndex: 106 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Compact Header — click to collapse/expand */}
      <button
        type="button"
        onClick={() => setCollapsed((c) => !c)}
        className="w-full px-3 py-1.5 flex items-center justify-between gap-2 bg-white/[0.04] hover:bg-white/[0.08] text-[10.5px] transition-colors"
      >
        <span className="flex items-center gap-1.5 font-medium truncate">
          {running.length > 0 ? (
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
          ) : (
            <IoLayersOutline size={12} className="text-emerald-300 shrink-0" />
          )}
          <span className="truncate">
            {running.length > 0
              ? `${running.length} background ${running.length === 1 ? "task" : "tasks"} · ${avgProgress}%`
              : `${items.length} completed`}
          </span>
        </span>
        {collapsed ? <IoChevronDown size={12} className="text-white/55" /> : <IoChevronUp size={12} className="text-white/55" />}
      </button>

      {!collapsed && (
        <div className="flex flex-col divide-y divide-white/10">
          {items.map((job) => (
            <div key={job.id} className="px-3 py-2 flex flex-col gap-1">
              <div className="flex items-start justify-between gap-2 text-[11px]">
                <span
                  className={`leading-snug truncate ${
                    job.phase === "error"
                      ? "text-red-300 whitespace-normal"
                      : job.phase === "done"
                        ? "text-emerald-300 whitespace-normal"
                        : "text-white/90 font-medium"
                  }`}
                >
                  {job.label}
                  {job.phase === "running" ? ` · ${job.progress}%` : ""}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {job.phase === "running" && job.onStop && (
                    <button
                      type="button"
                      onClick={job.onStop}
                      className="text-[10px] text-red-300 hover:text-red-200"
                    >
                      Stop
                    </button>
                  )}
                  {job.phase === "error" && job.onRetry && (
                    <button
                      type="button"
                      onClick={job.onRetry}
                      className="text-[10px] text-emerald-300 hover:text-emerald-200 font-medium"
                    >
                      Retry
                    </button>
                  )}
                  {job.phase !== "running" && job.onDismiss && (
                    <button
                      type="button"
                      title="Dismiss"
                      onClick={job.onDismiss}
                      className="text-white/50 hover:text-white"
                    >
                      <IoCloseOutline size={13} />
                    </button>
                  )}
                </div>
              </div>
              {job.phase === "running" && (
                <>
                  <div className="h-1 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className={`h-full transition-[width] ${barClass(job.accent)}`}
                      style={{ width: `${Math.max(4, Math.min(100, job.progress))}%` }}
                    />
                  </div>
                  {job.sublabel && <span className="text-[10px] text-white/50">{job.sublabel}</span>}
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default BackgroundJobsTray;
