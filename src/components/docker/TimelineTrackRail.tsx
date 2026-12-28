// components/docker/TimelineTrackRail.tsx
//
// Memoized V1 left track control rail extracted out of VideoTimelineDocker.tsx so playhead ticks
// and clip drags inside the timeline never re-render the track rail, overflow menu, or cover tile.

import React, { useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoAddCircleOutline,
  IoCheckmark,
  IoContractOutline,
  IoEllipsisHorizontal,
  IoEyeOffOutline,
  IoEyeOutline,
  IoFolderOpenOutline,
  IoFolderOutline,
  IoGitBranchOutline,
  IoImageOutline,
  IoLayersOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoPause,
  IoPhonePortraitOutline,
  IoPlay,
  IoPulseOutline,
  IoSwapHorizontalOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import { DockerFile } from "./FileToolsDocker";
import MoveCopyMenu, { FileTransferOptions } from "./MoveCopyMenu";
import { openPhoneTransfer } from "../../services/phoneTransfer";
import { ViewportClampedMenu } from "./TimelineTrackWidgets";

export interface TimelineTrackRailProps {
  file: DockerFile;
  isProject: boolean;
  trackVisible: boolean;
  trackLocked: boolean;
  videoAudioMuted: boolean;
  isPlaying: boolean;
  savedThumbnail: string | null;
  coverThumbnail: string | null;
  fileTransfer?: FileTransferOptions;
  onToggleTrackVisible: () => void;
  onToggleTrackLocked: () => void;
  onOpenTrackAudio: (anchor: { left: number; top: number }) => void;
  onTransportPlayClick: () => void;
  onStartRename: () => void;
  onInsertClip: () => void;
  onConvert: (file: DockerFile) => void;
  onCompress?: (file: DockerFile) => void;
  onSetThumbnail?: () => void;
  onShowInFolder: () => void;
  onDelete: (file: DockerFile) => void;
  onClearSavedThumbnail: () => void;
  showElements?: boolean;
  onToggleShowElements?: () => void;
  declusterTimeline?: boolean;
  hasScenes?: boolean;
  onToggleDeclusterTimeline?: () => void;
  showPaceHeatmap?: boolean;
  onTogglePaceHeatmap?: () => void;
}

const TimelineTrackRail: React.FC<TimelineTrackRailProps> = React.memo(
  ({
    file,
    isProject,
    trackVisible,
    trackLocked,
    videoAudioMuted,
    isPlaying,
    savedThumbnail,
    coverThumbnail,
    fileTransfer,
    onToggleTrackVisible,
    onToggleTrackLocked,
    onOpenTrackAudio,
    onTransportPlayClick,
    onStartRename,
    onInsertClip,
    onConvert,
    onCompress,
    onSetThumbnail,
    onShowInFolder,
    onDelete,
    onClearSavedThumbnail,
    showElements = false,
    onToggleShowElements,
    declusterTimeline = false,
    hasScenes = false,
    onToggleDeclusterTimeline,
    showPaceHeatmap = false,
    onTogglePaceHeatmap,
  }) => {
    const moreMenuButtonRef = useRef<HTMLButtonElement>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [moreMenuPosition, setMoreMenuPosition] = useState<{ top: number; left: number } | null>(null);
    const [transferAnchor, setTransferAnchor] = useState<{ top: number; left: number } | null>(null);

    return (
      <div className="absolute inset-y-0 left-0 z-10 w-14 flex flex-col items-center gap-1.5 py-1.5 overflow-hidden bg-neutral-900 border-r border-neutral-800">
        <span className="px-1.5 py-px rounded bg-blue-500/20 text-blue-300 text-[9px] font-bold tracking-wider" title="Main video track (V1)">
          V1
        </span>
        <button
          type="button"
          title={trackVisible ? "Hide video track preview" : "Show video track preview"}
          onClick={onToggleTrackVisible}
          className={trackVisible ? "text-neutral-400 hover:text-neutral-200" : "text-amber-400 hover:text-amber-300"}
        >
          {trackVisible ? <IoEyeOutline size={15} /> : <IoEyeOffOutline size={15} />}
        </button>
        <button
          type="button"
          title={trackLocked ? "Unlock video track" : "Lock video track"}
          onClick={onToggleTrackLocked}
          className={trackLocked ? "text-amber-400 hover:text-amber-300" : "text-neutral-400 hover:text-neutral-200"}
        >
          {trackLocked ? <IoLockClosedOutline size={15} /> : <IoLockOpenOutline size={15} />}
        </button>
        <button
          type="button"
          title="Track volume/mute"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenTrackAudio({ left: rect.right + 8, top: rect.top - 4 });
          }}
          className={videoAudioMuted ? "text-red-400 hover:text-red-300" : "text-neutral-400 hover:text-neutral-200"}
        >
          {videoAudioMuted ? <IoVolumeMuteOutline size={15} /> : <IoVolumeHighOutline size={15} />}
        </button>
        <button
          type="button"
          title={isPlaying ? "Pause" : "Play"}
          onClick={onTransportPlayClick}
          className="text-neutral-400 hover:text-neutral-200"
        >
          {isPlaying ? <IoPause size={15} /> : <IoPlay size={15} />}
        </button>
        <div className="relative">
          <button
            ref={moreMenuButtonRef}
            type="button"
            title="More"
            onClick={() => {
              if (menuOpen) {
                setMenuOpen(false);
                return;
              }
              const rect = moreMenuButtonRef.current?.getBoundingClientRect();
              if (rect) setMoreMenuPosition({ top: rect.top, left: rect.right + 4 });
              setMenuOpen(true);
            }}
            className="text-neutral-400 hover:text-neutral-200"
          >
            <IoEllipsisHorizontal size={15} />
          </button>
          {menuOpen &&
            moreMenuPosition &&
            createPortal(
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <ViewportClampedMenu
                  anchor={moreMenuPosition}
                  className="w-60 bg-neutral-800 border border-neutral-700 rounded-md shadow-lg z-50 text-sm text-neutral-200 whitespace-nowrap"
                >
                  {onToggleShowElements && (
                    <button
                      type="button"
                      className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 hover:bg-neutral-700 ${
                        showElements ? "text-teal-300 font-medium" : ""
                      }`}
                      onClick={() => {
                        setMenuOpen(false);
                        onToggleShowElements();
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        <IoLayersOutline size={13} className={showElements ? "text-teal-300" : "text-teal-400/90"} />
                        Show Elements
                      </span>
                      {showElements && <IoCheckmark size={14} className="text-teal-300 shrink-0" />}
                    </button>
                  )}
                  {onToggleDeclusterTimeline && hasScenes && (
                    <button
                      type="button"
                      className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 hover:bg-neutral-700 ${
                        declusterTimeline ? "text-teal-300 font-medium" : ""
                      }`}
                      onClick={() => {
                        setMenuOpen(false);
                        onToggleDeclusterTimeline();
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        <IoGitBranchOutline size={13} className={declusterTimeline ? "text-teal-300" : "text-amber-300/90"} />
                        Decluster Timeline
                      </span>
                      {declusterTimeline && <IoCheckmark size={14} className="text-teal-300 shrink-0" />}
                    </button>
                  )}
                  {onTogglePaceHeatmap && (
                    <button
                      type="button"
                      className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 hover:bg-neutral-700 ${
                        showPaceHeatmap ? "text-emerald-300 font-medium" : ""
                      }`}
                      onClick={() => {
                        setMenuOpen(false);
                        onTogglePaceHeatmap();
                      }}
                    >
                      <span className="flex items-center gap-1.5">
                        <IoPulseOutline size={13} className={showPaceHeatmap ? "text-emerald-300" : "text-emerald-400/90"} />
                        Pace Heatmap
                      </span>
                      {showPaceHeatmap && <IoCheckmark size={14} className="text-emerald-300 shrink-0" />}
                    </button>
                  )}
                  {(onToggleShowElements || (onToggleDeclusterTimeline && hasScenes) || onTogglePaceHeatmap) && (
                    <div className="my-1 border-t border-neutral-700/80" />
                  )}
                  <button
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-neutral-700"
                    onClick={() => {
                      setMenuOpen(false);
                      onStartRename();
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                    onClick={() => {
                      setMenuOpen(false);
                      onInsertClip();
                    }}
                  >
                    <IoAddCircleOutline size={13} /> Insert videos or images…
                  </button>
                  {!isProject && (
                    <button
                      type="button"
                      className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                      onClick={() => {
                        setMenuOpen(false);
                        onConvert(file);
                      }}
                    >
                      <IoSwapHorizontalOutline size={13} /> Convert
                    </button>
                  )}
                  {!isProject && onCompress && (
                    <button
                      type="button"
                      className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                      onClick={() => {
                        setMenuOpen(false);
                        onCompress(file);
                      }}
                    >
                      <IoContractOutline size={13} /> Compress
                    </button>
                  )}
                  {fileTransfer && (
                    <button
                      type="button"
                      className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                      onClick={() => {
                        setMenuOpen(false);
                        setTransferAnchor(moreMenuPosition);
                      }}
                    >
                      <IoFolderOutline size={13} /> Move or copy to…
                    </button>
                  )}
                  {!isProject && (
                    <button
                      type="button"
                      className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                      onClick={() => {
                        setMenuOpen(false);
                        openPhoneTransfer([file]);
                      }}
                    >
                      <IoPhonePortraitOutline size={13} /> Transfer to phone
                    </button>
                  )}
                  {onSetThumbnail && !isProject && (
                    <button
                      type="button"
                      className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                      onClick={() => {
                        setMenuOpen(false);
                        onSetThumbnail();
                      }}
                    >
                      <IoImageOutline size={13} /> Set thumbnail…
                    </button>
                  )}
                  <button
                    type="button"
                    className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700"
                    onClick={() => {
                      setMenuOpen(false);
                      onShowInFolder();
                    }}
                  >
                    <IoFolderOpenOutline size={13} /> Show in folder
                  </button>
                  <button
                    type="button"
                    className="w-full flex items-center gap-1.5 text-left px-3 py-2 hover:bg-neutral-700 text-red-400"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete(file);
                    }}
                  >
                    <IoTrashOutline size={13} /> Delete
                  </button>
                </ViewportClampedMenu>
              </>,
              document.body
            )}
        </div>

        {fileTransfer && transferAnchor && (
          <MoveCopyMenu files={[file]} options={fileTransfer} anchor={transferAnchor} alwaysDark onClose={() => setTransferAnchor(null)} />
        )}

        <button
          type="button"
          title={onSetThumbnail && !isProject ? "Set thumbnail…" : "Cover"}
          disabled={!onSetThumbnail || isProject}
          onClick={() => onSetThumbnail?.()}
          className="mt-1 w-10 h-7 rounded border border-neutral-700 bg-neutral-800 flex items-center justify-center overflow-hidden enabled:hover:ring-2 enabled:hover:ring-blue-400 disabled:cursor-default"
        >
          {savedThumbnail || coverThumbnail ? (
            <img
              src={savedThumbnail ?? coverThumbnail ?? undefined}
              alt="Cover"
              className="w-full h-full object-cover"
              onError={onClearSavedThumbnail}
            />
          ) : (
            <span className="text-[8px] text-neutral-500">Cover</span>
          )}
        </button>
      </div>
    );
  }
);

TimelineTrackRail.displayName = "TimelineTrackRail";

export default TimelineTrackRail;
