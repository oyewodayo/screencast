// components/custom/RecordingRecoveryBanner.tsx
//
// Checks on startup for any interrupted Windows recording sessions (`<stem>.session.json` +
// `.video.mkv` intermediates saved before a crash or power loss) and lets the user recover them
// into playable MP4s or discard them cleanly.
import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IoAlertCircleOutline, IoRefreshOutline, IoTrashOutline } from "react-icons/io5";

export interface RecoverableRecording {
  id: string;
  fileName: string;
  recordType: string;
  startedAt: number;
  sizeBytes: number;
  hasMic: boolean;
  hasSystem: boolean;
  hasCamera: boolean;
}

interface RecordingRecoveryBannerProps {
  isRecording: boolean;
  onRecovered: (savedPath: string) => void;
  onError: (message: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const RecordingRecoveryBanner: React.FC<RecordingRecoveryBannerProps> = ({
  isRecording,
  onRecovered,
  onError,
}) => {
  const [items, setItems] = useState<RecoverableRecording[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      invoke<RecoverableRecording[]>("list_recoverable_recordings")
        .then((list) => {
          if (active && Array.isArray(list)) setItems(list);
        })
        .catch(() => {});
    }, 900);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  if (isRecording || items.length === 0) return null;
  const current = items[0];
  const isBusy = busyId === current.id;

  const handleRecover = async () => {
    setBusyId(current.id);
    try {
      const savedPath = await invoke<string>("recover_recording", { id: current.id });
      setItems((prev) => prev.filter((it) => it.id !== current.id));
      onRecovered(savedPath);
    } catch (e) {
      onError(`Couldn't recover recording: ${e}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDiscard = async () => {
    setBusyId(current.id);
    try {
      await invoke("discard_recoverable_recording", { id: current.id });
      setItems((prev) => prev.filter((it) => it.id !== current.id));
    } catch (e) {
      onError(`Couldn't discard interrupted recording: ${e}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="w-[340px] rounded-xl bg-neutral-900/95 dark:bg-neutral-800/95 text-white p-3 shadow-2xl ring-1 ring-amber-400/40 backdrop-blur-xl">
      <div className="flex items-start gap-2.5">
        <IoAlertCircleOutline size={18} className="text-amber-400 shrink-0 mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-white">
            Interrupted recording found{items.length > 1 ? ` (${items.length})` : ""}
          </div>
          <p className="mt-0.5 text-[11px] text-neutral-300 truncate" title={current.fileName}>
            {current.fileName} · {formatBytes(current.sizeBytes)}
          </p>
          <div className="mt-2.5 flex items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleRecover()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 text-[11px] font-semibold transition-colors cursor-pointer"
            >
              <IoRefreshOutline size={13} className={isBusy ? "animate-spin" : ""} />
              {isBusy ? "Recovering…" : "Recover video"}
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleDiscard()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/10 hover:bg-white/20 disabled:opacity-50 text-neutral-200 text-[11px] font-medium transition-colors cursor-pointer"
            >
              <IoTrashOutline size={12} />
              Discard
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RecordingRecoveryBanner;
