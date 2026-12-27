// components/docker/SnapshotsPopover.tsx
//
// Named edit checkpoints stored inside the video's .edits.json sidecar so creators can save
// milestones ("Before cutting intro", "Client review v1"), experiment freely, and restore with
// one click (and undo any restore with Ctrl+Z).
import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoBookmarkOutline,
  IoClose,
  IoReturnUpBackOutline,
  IoTimeOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import { DOCKED_PANEL_CLASS, useDockSnap, useFloatingDismiss, useToolPanelHost } from "./ToolPanelHost";
import { MAX_VIDEO_EDIT_SNAPSHOTS, type VideoEditSnapshot } from "../../utils/videoEditTypes";

interface SnapshotsPopoverProps {
  anchor: { left: number; top: number };
  snapshots: VideoEditSnapshot[];
  onSave: (name?: string) => VideoEditSnapshot | null;
  onRestore: (id: string) => boolean;
  onDelete: (id: string) => void;
  canRestoreSessionStart?: boolean;
  onRestoreSessionStart?: () => boolean;
  onClose: () => void;
}

function formatSnapshotTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  if (diffSec < 3600) return `${Math.round(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function summarizeSnapshot(snap: VideoEditSnapshot): string {
  const s = snap.state;
  const parts: string[] = [];
  parts.push(`${s.clips.length} ${s.clips.length === 1 ? "clip" : "clips"}`);
  const overlays =
    (s.textOverlays?.length ?? 0) +
    (s.imageOverlays?.length ?? 0) +
    (s.blurOverlays?.length ?? 0) +
    (s.pipOverlays?.length ?? 0);
  if (overlays > 0) parts.push(`${overlays} ${overlays === 1 ? "overlay" : "overlays"}`);
  if ((s.audioOverlays?.length ?? 0) > 0) {
    parts.push(`${s.audioOverlays.length} audio`);
  }
  return parts.join(" · ");
}

const SnapshotsPopover: React.FC<SnapshotsPopoverProps> = ({
  anchor,
  snapshots,
  onSave,
  onRestore,
  onDelete,
  canRestoreSessionStart = false,
  onRestoreSessionStart,
  onClose,
}) => {
  const host = useToolPanelHost();
  const [name, setName] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const { ref: popoverRef, position } = useClampedPopoverPosition(anchor, 8, !!host);
  useFloatingDismiss("[data-snapshots-popover], [data-snapshots-button]", onClose, !!host);
  useDockSnap(popoverRef, !!host);

  const defaultPlaceholder = useMemo(
    () => `Checkpoint ${snapshots.length + 1} (e.g. Before trim)`,
    [snapshots.length]
  );

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const created = onSave(name);
    if (created) {
      setName("");
      setStatus(`Saved "${created.name}"`);
    }
  };

  const handleRestore = (snap: VideoEditSnapshot) => {
    const ok = onRestore(snap.id);
    if (ok) {
      setStatus(`Restored "${snap.name}" (Ctrl+Z to undo)`);
    }
  };

  const body = (
    <div
      ref={popoverRef}
      data-snapshots-popover
      style={host ? undefined : { left: position.left, top: position.top }}
      className={
        host
          ? `${DOCKED_PANEL_CLASS} flex flex-col gap-3 p-3 text-neutral-100`
          : "fixed z-[1000] w-[310px] max-h-[calc(100vh-16px)] overflow-y-auto overscroll-contain rounded-xl bg-neutral-900 border border-neutral-700/80 shadow-2xl p-3 flex flex-col gap-3 text-neutral-100"
      }
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-neutral-800">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-neutral-100">
          <IoTimeOutline size={15} className="text-blue-400" />
          <span>Edit Snapshots</span>
          <span className="text-[10px] font-normal text-neutral-400">
            ({snapshots.length}/{MAX_VIDEO_EDIT_SNAPSHOTS})
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close snapshots"
          className="p-1 rounded text-neutral-400 hover:text-white hover:bg-neutral-800"
        >
          <IoClose size={14} />
        </button>
      </div>

      <form onSubmit={handleCreate} className="flex items-center gap-1.5">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={defaultPlaceholder}
          maxLength={60}
          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md bg-neutral-800/90 border border-neutral-700 text-[12px] text-neutral-100 placeholder:text-neutral-500 outline-none focus:border-blue-500"
        />
        <button
          type="submit"
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11.5px] font-medium transition-colors"
        >
          <IoBookmarkOutline size={13} />
          <span>Save</span>
        </button>
      </form>

      {canRestoreSessionStart && onRestoreSessionStart && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/30">
          <div className="min-w-0">
            <div className="text-[11.5px] font-semibold text-emerald-200">
              Start of This Session
            </div>
            <div className="text-[10px] text-emerald-200/70">
              Revert edits made since opening this video
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              if (onRestoreSessionStart()) {
                setStatus("Restored to start of this session (Ctrl+Z to undo)");
              }
            }}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-colors"
          >
            <IoReturnUpBackOutline size={12} />
            <span>Restore</span>
          </button>
        </div>
      )}

      {status && (
        <div className="px-2.5 py-1.5 rounded-md bg-blue-500/12 border border-blue-500/25 text-[11px] text-blue-200">
          {status}
        </div>
      )}

      <div className="flex flex-col gap-1.5 max-h-[240px] overflow-y-auto pr-0.5">
        {snapshots.length === 0 ? (
          <div className="py-5 px-3 text-center text-[11.5px] text-neutral-400 leading-relaxed">
            Save named checkpoints before big cuts or polish passes so you can jump back anytime.
          </div>
        ) : (
          snapshots.map((snap) => (
            <div
              key={snap.id}
              className="group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-neutral-800/60 hover:bg-neutral-800 border border-neutral-700/50 transition-colors"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[12px] font-medium text-neutral-100 truncate" title={snap.name}>
                    {snap.name}
                  </span>
                  {snap.name.startsWith("Session Start") && (
                    <span className="shrink-0 px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-semibold uppercase">
                      Auto
                    </span>
                  )}
                </div>
                <div className="text-[10.5px] text-neutral-400 truncate">
                  {summarizeSnapshot(snap)} · {formatSnapshotTime(snap.createdAt)}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleRestore(snap)}
                  title="Restore this snapshot (undoable with Ctrl+Z)"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-neutral-700/80 hover:bg-blue-600 text-neutral-100 transition-colors"
                >
                  <IoReturnUpBackOutline size={12} />
                  <span>Restore</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(snap.id)}
                  title="Delete snapshot"
                  className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-neutral-700/70 transition-colors"
                >
                  <IoTrashOutline size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  return host ? createPortal(body, host) : createPortal(body, document.body);
};

export default SnapshotsPopover;
