// src/components/FixForSharingDialog.tsx
//
// Compatibility doctor & 1-click repair dialog for any video that fails to upload or play on
// WhatsApp, X (Twitter), Instagram, Telegram, or Discord (whether recorded in Briefcast, OBS,
// iPhone HDR/HEVC, Android VFR, or another tool).
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { trackEvent } from "../utils/telemetry";
import { listen } from "@tauri-apps/api/event";
import {
  IoAlertCircleOutline,
  IoBuildOutline,
  IoCheckmarkCircleOutline,
  IoClose,
  IoCopyOutline,
  IoFolderOpenOutline,
  IoWarningOutline,
} from "react-icons/io5";
import { formatBytes } from "./CompressionDialog";

export interface ShareIssue {
  code: string;
  severity: "blocker" | "warning" | string;
  title: string;
  detail: string;
  platforms: string[];
}

export interface VideoTechSummary {
  container: string;
  videoCodec: string;
  profile: string | null;
  level: number | null;
  width: number;
  height: number;
  fps: number;
  isVfr: boolean;
  pixFmt: string;
  colorSpace: string | null;
  colorRange: string | null;
  colorTransfer: string | null;
  isHdr: boolean;
  audioCodec: string | null;
  bitrateKbps: number;
  sizeBytes: number;
  durationSecs: number;
}

export interface ShareDiagnosis {
  compatible: boolean;
  issues: ShareIssue[];
  current: VideoTechSummary;
  targetWidth: number;
  targetHeight: number;
  targetFps: number;
}

export interface ShareFixResult {
  outputPath: string;
  fileName: string;
  originalSize: number;
  fixedSize: number;
  diagnosisAfter: ShareDiagnosis;
}

interface ConversionProgress {
  input_path: string;
  output_path: string;
  progress: number;
  status: "starting" | "processing" | "completed" | "failed";
  message: string;
}

type FixPreset = "universal" | "smooth60";

interface FixForSharingDialogProps {
  filePath: string;
  fileName: string;
  onClose: () => void;
  onFixed: (newPath: string, newFileName: string) => void;
}

const formatLevel = (level: number | null) =>
  level == null ? "" : level >= 10 ? ` Level ${Math.floor(level / 10)}.${level % 10}` : ` Level ${level}`;

const FixForSharingDialog: React.FC<FixForSharingDialogProps> = ({
  filePath,
  fileName,
  onClose,
  onFixed,
}) => {
  const [diagnosis, setDiagnosis] = useState<ShareDiagnosis | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [preset, setPreset] = useState<FixPreset>("universal");
  const [preserveOriginal, setPreserveOriginal] = useState(true);
  const [isFixing, setIsFixing] = useState(false);
  const [progress, setProgress] = useState<ConversionProgress | null>(null);
  const [result, setResult] = useState<ShareFixResult | null>(null);
  const [copiedNote, setCopiedNote] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    invoke<ShareDiagnosis>("diagnose_video_sharing", { inputPath: filePath })
      .then((diag) => {
        if (active) setDiagnosis(diag);
      })
      .catch((err) => {
        if (active) setError(String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [filePath]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<ConversionProgress>("conversion-progress", (e) => {
      if (e.payload.input_path !== filePath) return;
      setProgress(e.payload);
      if (e.payload.status === "completed" || e.payload.status === "failed") {
        setIsFixing(false);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [filePath]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isFixing) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isFixing, onClose]);

  const handleFix = async () => {
    setError(null);
    setIsFixing(true);
    setProgress({
      input_path: filePath,
      output_path: "",
      progress: 0,
      status: "starting",
      message: "Preparing share-ready copy…",
    });
    try {
      const fixed = await invoke<ShareFixResult>("fix_video_for_sharing", {
        inputPath: filePath,
        preset,
        preserveOriginal,
      });
      setResult(fixed);
      trackEvent("video_fix_for_sharing", { preset, preserveOriginal });
    } catch (err) {
      setError(String(err));
    } finally {
      setIsFixing(false);
    }
  };

  const handleCancel = async () => {
    if (isFixing) {
      try {
        await invoke("cancel_conversion");
      } catch {
        // Ignore if process already exited
      }
      setIsFixing(false);
      setProgress(null);
    }
    onClose();
  };

  const blockerCount = diagnosis?.issues.filter((i) => i.severity === "blocker").length ?? 0;
  const warningCount = diagnosis?.issues.filter((i) => i.severity !== "blocker").length ?? 0;
  const targetFpsLabel = preset === "smooth60"
    ? `${Math.min(60, Math.round(diagnosis?.current.fps ?? 60))} fps CFR`
    : `${Math.min(30, Math.round(diagnosis?.targetFps ?? 30))} fps CFR`;

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isFixing) onClose();
      }}
    >
      <div className="bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 rounded-xl border border-gray-200 dark:border-neutral-800 shadow-2xl max-w-lg w-full overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 dark:border-neutral-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <IoBuildOutline size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-semibold leading-tight">Fix for Sharing</h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate" title={fileName}>
                {fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleCancel}
            disabled={isFixing}
            className="p-1.5 rounded-lg text-neutral-500 hover:bg-gray-100 dark:hover:bg-neutral-800 disabled:opacity-40"
            title="Close"
          >
            <IoClose size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex flex-col gap-4">
          {loading && (
            <div className="py-8 text-center text-sm text-neutral-500 dark:text-neutral-400">
              Checking video compatibility for WhatsApp, X, Instagram &amp; Telegram…
            </div>
          )}

          {!loading && error && (
            <div className="rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-200 flex items-start gap-2">
              <IoAlertCircleOutline size={16} className="shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
          )}

          {!loading && result && (
            <div className="flex flex-col gap-3">
              <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 p-4 flex items-start gap-3">
                <IoCheckmarkCircleOutline size={22} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                    Fixed &amp; ready to share!
                  </div>
                  <p className="text-xs text-emerald-800/90 dark:text-emerald-300/80 mt-0.5 break-all">
                    Saved <strong>{result.fileName}</strong> ({formatBytes(result.originalSize)} → {formatBytes(result.fixedSize)})
                  </p>
                  <p className="text-[11px] text-emerald-700/80 dark:text-emerald-300/70 mt-1">
                    {result.diagnosisAfter.current.width}×{result.diagnosisAfter.current.height} · {result.diagnosisAfter.current.fps} fps CFR · H.264{formatLevel(result.diagnosisAfter.current.level)} · yuv420p · BT.709 · AAC
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    invoke("copy_file_to_clipboard", { path: result.outputPath })
                      .then(() => {
                        setCopiedNote(true);
                        setTimeout(() => setCopiedNote(false), 3000);
                      })
                      .catch((err) => setError(String(err)))
                  }
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
                >
                  <IoCopyOutline size={15} />
                  {copiedNote ? "Copied — paste in WhatsApp or X!" : "Copy file to paste"}
                </button>
                <button
                  type="button"
                  onClick={() => void invoke("open_file_from_directory", { filepath: result.outputPath })}
                  className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-gray-100 dark:bg-neutral-800 hover:bg-gray-200 dark:hover:bg-neutral-700 text-xs font-medium"
                >
                  <IoFolderOpenOutline size={15} />
                  Show in folder
                </button>
              </div>
            </div>
          )}

          {!loading && diagnosis && !result && (
            <>
              {/* Diagnosis Banner */}
              {diagnosis.compatible ? (
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 p-3.5 flex items-start gap-2.5">
                  <IoCheckmarkCircleOutline size={20} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                      This video already looks share-ready
                    </div>
                    <p className="text-xs text-emerald-800/80 dark:text-emerald-300/75 mt-0.5">
                      No blockers detected for WhatsApp, X, Instagram, or Telegram. You can still re-encode a fresh copy below if an app is being picky.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 p-3.5">
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
                    <IoWarningOutline size={18} className="text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      Found {blockerCount > 0 ? `${blockerCount} sharing blocker${blockerCount === 1 ? "" : "s"}` : `${warningCount} compatibility warning${warningCount === 1 ? "" : "s"}`}
                    </span>
                  </div>
                  <ul className="mt-2.5 flex flex-col gap-2">
                    {diagnosis.issues.map((issue) => (
                      <li key={issue.code} className="text-xs flex items-start gap-2">
                        <span
                          className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${
                            issue.severity === "blocker" ? "bg-red-500" : "bg-amber-500"
                          }`}
                        />
                        <div className="min-w-0">
                          <span className="font-medium text-neutral-900 dark:text-neutral-100">{issue.title}</span>
                          <span className="text-neutral-600 dark:text-neutral-400"> — {issue.detail}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Before -> After summary */}
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg bg-gray-50 dark:bg-neutral-800/60 border border-gray-200 dark:border-neutral-800 p-3">
                  <div className="text-[10px] uppercase tracking-wider font-semibold text-neutral-500 dark:text-neutral-400 mb-1">
                    Current video
                  </div>
                  <div className="font-medium">
                    {diagnosis.current.width}×{diagnosis.current.height} · {diagnosis.current.fps} fps{diagnosis.current.isVfr ? " (VFR)" : ""}
                  </div>
                  <div className="text-neutral-500 dark:text-neutral-400 mt-0.5">
                    {diagnosis.current.videoCodec.toUpperCase()}
                    {formatLevel(diagnosis.current.level)} · {diagnosis.current.pixFmt}
                    {diagnosis.current.colorSpace ? ` · ${diagnosis.current.colorSpace}` : ""}
                  </div>
                  <div className="text-neutral-500 dark:text-neutral-400 mt-0.5">
                    {formatBytes(diagnosis.current.sizeBytes)}
                  </div>
                </div>

                <div className="rounded-lg bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/60 p-3">
                  <div className="text-[10px] uppercase tracking-wider font-semibold text-blue-600 dark:text-blue-400 mb-1">
                    After fix
                  </div>
                  <div className="font-medium text-blue-950 dark:text-blue-100">
                    {diagnosis.targetWidth}×{diagnosis.targetHeight} · {targetFpsLabel}
                  </div>
                  <div className="text-blue-800/80 dark:text-blue-300/80 mt-0.5">
                    H.264 High@{preset === "smooth60" ? "4.2" : "4.0"} · yuv420p · BT.709
                  </div>
                  <div className="text-blue-800/80 dark:text-blue-300/80 mt-0.5">
                    MP4 (+faststart) · AAC stereo
                  </div>
                </div>
              </div>

              {/* Preset picker */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isFixing}
                  onClick={() => setPreset("universal")}
                  className={`text-left p-2.5 rounded-lg border transition-colors ${
                    preset === "universal"
                      ? "border-blue-500 bg-blue-500/10"
                      : "border-gray-200 dark:border-neutral-800 hover:bg-gray-50 dark:hover:bg-neutral-800/60"
                  }`}
                >
                  <div className="text-xs font-semibold">Universal (Recommended)</div>
                  <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                    1080p · 30 fps · WhatsApp, X, Instagram &amp; Telegram
                  </div>
                </button>
                <button
                  type="button"
                  disabled={isFixing}
                  onClick={() => setPreset("smooth60")}
                  className={`text-left p-2.5 rounded-lg border transition-colors ${
                    preset === "smooth60"
                      ? "border-blue-500 bg-blue-500/10"
                      : "border-gray-200 dark:border-neutral-800 hover:bg-gray-50 dark:hover:bg-neutral-800/60"
                  }`}
                >
                  <div className="text-xs font-semibold">Smooth 60 fps</div>
                  <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                    1080p · 60 fps · X, Discord &amp; YouTube
                  </div>
                </button>
              </div>

              {/* Keep original */}
              <label className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300 select-none cursor-pointer">
                <input
                  type="checkbox"
                  checked={preserveOriginal}
                  disabled={isFixing}
                  onChange={(e) => setPreserveOriginal(e.target.checked)}
                  className="accent-blue-600 rounded"
                />
                Keep original file (saves a new “(share-ready).mp4” beside it)
              </label>

              {/* Progress */}
              {isFixing && progress && (
                <div className="flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs text-neutral-500 dark:text-neutral-400">
                    <span>{progress.message || "Fixing video…"}</span>
                    <span>{Math.min(100, Math.round(progress.progress))}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-gray-200 dark:bg-neutral-800 overflow-hidden">
                    <div
                      className="h-full bg-blue-600 transition-all duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, progress.progress))}%` }}
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-gray-200 dark:border-neutral-800 bg-gray-50/70 dark:bg-neutral-900/80">
          {result ? (
            <button
              type="button"
              onClick={() => onFixed(result.outputPath, result.fileName)}
              className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
            >
              Done &amp; open fixed video
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={handleCancel}
                className="px-3.5 py-1.5 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-gray-200/70 dark:hover:bg-neutral-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={loading || isFixing || !diagnosis}
                onClick={() => void handleFix()}
                className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-medium"
              >
                {isFixing ? "Fixing…" : "Fix for Sharing"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default FixForSharingDialog;
