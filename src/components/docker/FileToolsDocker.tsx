// components/docker/FileToolsDocker.tsx
import React, { Suspense, useEffect, useState } from "react";
import type { ReframePreview } from "../video/ReframePreviewLayer";
import { invoke } from "@tauri-apps/api/core";
import {
  IoFolderOpenOutline,
  IoTrashOutline,
  IoSwapHorizontalOutline,
  IoTimeOutline,
  IoServerOutline,
  IoResizeOutline,
  IoCheckmark,
  IoFolderOutline,
  IoPhonePortraitOutline,
  IoContractOutline,
} from "react-icons/io5";
import { openPhoneTransfer } from "../../services/phoneTransfer";
import MoveCopyMenu, { FileTransferOptions } from "./MoveCopyMenu";
import type { PopoverAnchor } from "../../hooks/useClampedPopoverPosition";
import { getFileCategory, isConvertibleCategory, isCompressibleCategory } from "../../utils/fileCategory";
import { FILE_TOOLS_COPY } from "./fileToolsConfig";
const VideoTimelineDocker = React.lazy(() => import("./VideoTimelineDocker"));
import { UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { ActiveClipEffects } from "../../utils/videoColorFilters";

// `path` here is always the real filesystem path (never the asset:// URL used for playback) —
// every action below (ffprobe, rename, reveal, trash) needs the real path, same convention as
// FileEntry elsewhere in Dashboard.tsx.
export interface DockerFile {
  name: string;
  path: string;
}

interface FileInfo {
  duration?: string;
  size?: string;
  resolution?: string;
}

const formatDuration = (totalSeconds: number): string => {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

interface FileToolsDockerProps {
  file: DockerFile;
  // Asset:// URL for `file`, needed only by the video category's timeline (it loads its own
  // hidden <video> to capture thumbnail frames - ffprobe/canvas can't do that on the real fs path).
  playableSrc: string | null;
  // Video-only: Dashboard's single, lifted useVideoEditStore instance - threaded straight through
  // to VideoTimelineDocker, same as onExported/draggingLibraryFile below. Unused (but harmlessly
  // present) for every non-video category.
  editStore: UseVideoEditStoreResult;
  currentTime: number;
  // `resume`: keep playing after the seek (playback crossing into the next clip).
  onSeek: (sourcePath: string, time: number, resume?: boolean) => void;
  // Video-only: lets the timeline's own transport button show accurate state and drive real
  // playback, same round-trip idea as currentTime/onSeek.
  isPlaying: boolean;
  onTogglePlay: () => void;
  onConvert: (file: DockerFile) => void;
  onCompress?: (file: DockerFile) => void;
  onRename: (file: DockerFile, newName: string) => Promise<void>;
  onDelete: (file: DockerFile) => Promise<void>;
  // "Move or copy to..." (MoveCopyMenu.tsx) - absent hides it.
  fileTransfer?: FileTransferOptions;
  // Video-only: opens the player's "Set thumbnail" picker.
  onSetThumbnail?: () => void;
  // Video-only: fired once a timeline Save export finishes. See VideoTimelineDocker's own prop
  // doc comment - the source file is never modified, this is always a newly rendered file.
  onExported: (newPath: string, newFileName: string) => void;

  // Video-only: drag-in-a-clip support, threaded straight through to VideoTimelineDocker - see
  // its own prop doc comments for what each of these actually does.
  draggingLibraryFile: { path: string; name: string } | null;
  pendingTimelineInsert: { paths: string[]; clientX: number } | null;
  onTimelineInsertHandled: () => void;

  // Video-only: reports the timeline's current output-timeline position upward, threaded
  // straight through to VideoTimelineDocker - see its own prop doc comment.
  onOutputTimeChange?: (outputTime: number) => void;
  // The exact output time right now, read off the player itself (Dashboard's getExactOutputTime) -
  // for keeping audio overlays in sync, where the ~4Hz currentTime is too stale to measure against.
  getExactOutputTime?: () => number | null;
  // The player's source time right now, frame-accurate - null mid-switch (Dashboard).
  getPlayerTime?: () => number | null;
  getPlayerEnded?: () => boolean;
  onResumeIfStalled?: () => void;
  // Pauses the player if it is playing - a no-op otherwise, unlike a toggle.
  onPausePlayer?: () => void;
  // Video-only: reports the active clip's own color/Ken Burns fields upward, same threading as
  // onOutputTimeChange above.
  onActiveClipChange?: (effects: ActiveClipEffects | null) => void;
  onReframePreviewChange?: (preview: ReframePreview | null) => void;
  // Video-only: live status of VideoPlayer's noise-reduction Web Audio graph, threaded straight
  // through to VideoTimelineDocker - see its own prop doc comment.
  noiseReductionStatus?: "idle" | "calibrating" | "active";
  // Video-only: NoiseReductionPopover's "Hold to compare", forwarded to VideoTimelineDocker.
  onPreviewNoiseOriginal?: (bypass: boolean) => void;
  // Video-only: text-overlay selection/placement state, threaded straight through to
  // VideoTimelineDocker - see its own prop doc comments.
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  isPlacingText?: boolean;
  onToggleArmPlaceText?: () => void;
  // Video-only: image-overlay selection/placement state, same threading as the text-overlay props
  // above.
  selectedImageOverlayId?: string | null;
  onSelectImageOverlay?: (id: string | null) => void;
  isPlacingImage?: boolean;
  onToggleArmPlaceImage?: () => void;
  // Video-only: blur-overlay selection/placement state, same threading as the text/image-overlay
  // props above.
  selectedBlurOverlayId?: string | null;
  onSelectBlurOverlay?: (id: string | null) => void;
  selectedAdjustmentId?: string | null;
  onSelectAdjustment?: (id: string | null) => void;
  selectedSceneId?: string | null;
  onSelectScene?: (id: string | null) => void;
  isPlacingBlur?: boolean;
  onToggleArmPlaceBlur?: () => void;
  // Video-only: PiP-overlay selection/placement state, same threading as the overlay props above.
  selectedPipOverlayId?: string | null;
  onSelectPipOverlay?: (id: string | null) => void;
  isPlacingPip?: boolean;
  onToggleArmPlacePip?: () => void;
  onMarkWebcamBubble?: () => void;
  onFindAndHide?: () => void;
  // Video-only: on-canvas crop-tool arm state, same threading as the overlay props above.
  isCroppingClip?: boolean;
  onToggleCroppingClip?: () => void;
}

// The file-type-specific alternative to RecordingDocker (see BottomDocker's dockerMode switch):
// instead of screen-recording setup, this shows at-a-glance info and quick actions for whichever
// file is currently open, tailored to its category via FILE_TOOLS_COPY. This is deliberately one
// component rather than four near-identical ones — the info/actions block is identical across
// categories today, and a category's own editing controls (once built) can be added as an
// additional branch here without duplicating the shared parts.
const FileToolsDocker: React.FC<FileToolsDockerProps> = ({
  file,
  playableSrc,
  editStore,
  currentTime,
  onSeek,
  isPlaying,
  onTogglePlay,
  onConvert,
  onCompress,
  onRename,
  onDelete,
  fileTransfer,
  onSetThumbnail,
  onExported,
  draggingLibraryFile,
  pendingTimelineInsert,
  onTimelineInsertHandled,
  onOutputTimeChange,
  getExactOutputTime,
  getPlayerTime,
  getPlayerEnded,
  onResumeIfStalled,
  onPausePlayer,
  onActiveClipChange,
  onReframePreviewChange,
  noiseReductionStatus,
  onPreviewNoiseOriginal,
  selectedOverlayId,
  onSelectOverlay,
  isPlacingText,
  onToggleArmPlaceText,
  selectedImageOverlayId,
  onSelectImageOverlay,
  isPlacingImage,
  onToggleArmPlaceImage,
  selectedBlurOverlayId,
  onSelectBlurOverlay,
  selectedAdjustmentId,
  onSelectAdjustment,
  selectedSceneId,
  onSelectScene,
  isPlacingBlur,
  onToggleArmPlaceBlur,
  selectedPipOverlayId,
  onSelectPipOverlay,
  isPlacingPip,
  onToggleArmPlacePip,
  onMarkWebcamBubble,
  onFindAndHide,
  isCroppingClip,
  onToggleCroppingClip,
}) => {
  const category = getFileCategory(file.name);
  const copy = category ? FILE_TOOLS_COPY[category] : null;

  // Video gets its own rich timeline docker instead of the generic info/actions panel below.
  if (category === "video" && playableSrc) {
    return (
      <Suspense fallback={<div className="h-36 flex items-center justify-center bg-neutral-900 text-xs text-neutral-400">Loading timeline…</div>}>
        <VideoTimelineDocker
        file={file}
        playableSrc={playableSrc}
        editStore={editStore}
        currentTime={currentTime}
        onSeek={onSeek}
        isPlaying={isPlaying}
        onTogglePlay={onTogglePlay}
        onConvert={onConvert}
        onCompress={onCompress}
        onRename={onRename}
        onDelete={onDelete}
        fileTransfer={fileTransfer}
        onSetThumbnail={onSetThumbnail}
        onExported={onExported}
        draggingLibraryFile={draggingLibraryFile}
        pendingTimelineInsert={pendingTimelineInsert}
        onTimelineInsertHandled={onTimelineInsertHandled}
        onOutputTimeChange={onOutputTimeChange}
        getExactOutputTime={getExactOutputTime}
        getPlayerTime={getPlayerTime}
        getPlayerEnded={getPlayerEnded}
        onResumeIfStalled={onResumeIfStalled}
        onPausePlayer={onPausePlayer}
        onActiveClipChange={onActiveClipChange}
        onReframePreviewChange={onReframePreviewChange}
        noiseReductionStatus={noiseReductionStatus}
        onPreviewNoiseOriginal={onPreviewNoiseOriginal}
        selectedOverlayId={selectedOverlayId}
        onSelectOverlay={onSelectOverlay}
        isPlacingText={isPlacingText}
        onToggleArmPlaceText={onToggleArmPlaceText}
        selectedImageOverlayId={selectedImageOverlayId}
        onSelectImageOverlay={onSelectImageOverlay}
        isPlacingImage={isPlacingImage}
        onToggleArmPlaceImage={onToggleArmPlaceImage}
        selectedBlurOverlayId={selectedBlurOverlayId}
        onSelectBlurOverlay={onSelectBlurOverlay}
        selectedAdjustmentId={selectedAdjustmentId}
        onSelectAdjustment={onSelectAdjustment}
        selectedSceneId={selectedSceneId}
        onSelectScene={onSelectScene}
        isPlacingBlur={isPlacingBlur}
        onToggleArmPlaceBlur={onToggleArmPlaceBlur}
        selectedPipOverlayId={selectedPipOverlayId}
        onSelectPipOverlay={onSelectPipOverlay}
        isPlacingPip={isPlacingPip}
        onToggleArmPlacePip={onToggleArmPlacePip}
        onMarkWebcamBubble={onMarkWebcamBubble}
        onFindAndHide={onFindAndHide}
        isCroppingClip={isCroppingClip}
        onToggleCroppingClip={onToggleCroppingClip}
      />
      </Suspense>
    );
  }

  return <FileToolsDockerGeneric file={file} category={category} copy={copy} onConvert={onConvert} onCompress={onCompress} onRename={onRename} onDelete={onDelete} fileTransfer={fileTransfer} />;
};

// The original generic panel (info + rename/convert/reveal/delete), still used for audio/image/
// pdf. Split out from FileToolsDocker itself so the video-vs-everything-else dispatch above stays
// a single, obvious early return instead of one giant component with a category branch buried
// inside its JSX.
const FileToolsDockerGeneric: React.FC<{
  file: DockerFile;
  category: ReturnType<typeof getFileCategory>;
  copy: (typeof FILE_TOOLS_COPY)[keyof typeof FILE_TOOLS_COPY] | null;
  onConvert: (file: DockerFile) => void;
  onCompress?: (file: DockerFile) => void;
  onRename: (file: DockerFile, newName: string) => Promise<void>;
  onDelete: (file: DockerFile) => Promise<void>;
  // "Move or copy to..." (MoveCopyMenu.tsx) - absent hides it.
  fileTransfer?: FileTransferOptions;
}> = ({ file, category, copy, onConvert, onCompress, onRename, onDelete, fileTransfer }) => {
  const [info, setInfo] = useState<FileInfo>({});
  const [transferAnchor, setTransferAnchor] = useState<PopoverAnchor | null>(null);
  const [loadingInfo, setLoadingInfo] = useState(false);

  useEffect(() => {
    setInfo({});
    // ffprobe has nothing meaningful to report for a PDF - skip the round-trip entirely.
    if (category === "pdf") return;
    let cancelled = false;
    setLoadingInfo(true);
    invoke<Record<string, string>>("get_conversion_info", { inputPath: file.path })
      .then((result) => {
        if (cancelled) return;
        const next: FileInfo = {};
        if (result.duration) {
          const seconds = parseFloat(result.duration);
          if (!Number.isNaN(seconds)) next.duration = formatDuration(seconds);
        }
        if (result.input_size) next.size = result.input_size;
        if (result.resolution) next.resolution = result.resolution;
        setInfo(next);
      })
      .catch((error) => console.error("Failed to load file info:", error))
      .finally(() => {
        if (!cancelled) setLoadingInfo(false);
      });
    return () => {
      cancelled = true;
    };
  }, [file.path, category]);

  const baseName = (name: string): string => {
    const dotIndex = name.lastIndexOf(".");
    return dotIndex > 0 ? name.slice(0, dotIndex) : name;
  };

  const [renameValue, setRenameValue] = useState(baseName(file.name));
  useEffect(() => {
    setRenameValue(baseName(file.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.name]);

  const [isRenaming, setIsRenaming] = useState(false);
  const trimmedRenameValue = renameValue.trim();
  const commitRename = async () => {
    if (!trimmedRenameValue || trimmedRenameValue === baseName(file.name)) return;
    setIsRenaming(true);
    try {
      await onRename(file, trimmedRenameValue);
    } finally {
      setIsRenaming(false);
    }
  };

  const handleShowInFolder = () => {
    invoke("open_file_from_directory", { filepath: file.path }).catch((error) =>
      console.error("Failed to reveal file:", error)
    );
  };

  const hasInfo = info.duration || info.resolution || info.size;

  return (
    <div className="docker-panel w-full flex flex-wrap items-end justify-between gap-4 overflow-auto">
      <div className="docker-fields-row flex flex-wrap items-end gap-3">
        <div>
          <div className="docker-field-label px-0.5 pb-1 text-xs font-medium text-neutral-500 dark:text-neutral-400">Rename</div>
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
              }}
              className="px-2.5 py-1 rounded text-xs bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 h-[32px] focus:outline-none focus:border-blue-400"
            />
            <button
              type="button"
              onClick={commitRename}
              disabled={isRenaming || !trimmedRenameValue || trimmedRenameValue === baseName(file.name)}
              title="Save name"
              className="w-[32px] h-[32px] flex items-center justify-center rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-40 disabled:pointer-events-none active:scale-95 transition-all shadow-sm"
            >
              <IoCheckmark size={14} />
            </button>
          </div>
        </div>

        <div>
          <div className="docker-field-label px-0.5 pb-1 text-xs font-medium text-neutral-500 dark:text-neutral-400">Info</div>
          <div className="flex items-center gap-3 px-2.5 py-1 rounded-md text-xs bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700 h-[32px]">
            {category === "pdf" ? (
              <span className="text-neutral-400 dark:text-neutral-500 italic">No file info for PDFs</span>
            ) : loadingInfo ? (
              <span className="text-neutral-400 dark:text-neutral-500 italic">Loading…</span>
            ) : hasInfo ? (
              <>
                {info.duration && (
                  <span className="flex items-center gap-1">
                    <IoTimeOutline size={13} />
                    {info.duration}
                  </span>
                )}
                {info.resolution && (
                  <span className="flex items-center gap-1">
                    <IoResizeOutline size={13} />
                    {info.resolution}
                  </span>
                )}
                {info.size && (
                  <span className="flex items-center gap-1">
                    <IoServerOutline size={13} />
                    {info.size}
                  </span>
                )}
              </>
            ) : (
              <span className="text-neutral-400 dark:text-neutral-500 italic">No info available</span>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-col items-end gap-2">
        <div className="docker-actions-row flex items-end gap-1.5">
          {isConvertibleCategory(category) && (
            <button
              type="button"
              onClick={() => onConvert(file)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 active:scale-95 transition-all shadow-sm"
            >
              <IoSwapHorizontalOutline size={14} /> Convert
            </button>
          )}
          {isCompressibleCategory(category) && onCompress && (
            <button
              type="button"
              onClick={() => onCompress(file)}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 active:scale-95 transition-all shadow-sm"
            >
              <IoContractOutline size={14} /> Compress
            </button>
          )}
          {fileTransfer && (
            <button
              type="button"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setTransferAnchor({ left: rect.left, top: rect.bottom + 4 });
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 active:scale-95 transition-all shadow-sm"
            >
              <IoFolderOutline size={14} /> Move / Copy
            </button>
          )}
          {fileTransfer && transferAnchor && <MoveCopyMenu files={[file]} options={fileTransfer} anchor={transferAnchor} onClose={() => setTransferAnchor(null)} />}
          <button
            type="button"
            onClick={() => openPhoneTransfer([file])}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 active:scale-95 transition-all shadow-sm"
          >
            <IoPhonePortraitOutline size={14} /> Transfer
          </button>
          <button
            type="button"
            onClick={handleShowInFolder}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 active:scale-95 transition-all shadow-sm"
          >
            <IoFolderOpenOutline size={14} /> Show in folder
          </button>
          <button
            type="button"
            onClick={() => onDelete(file)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-red-200 dark:border-red-500/30 bg-white dark:bg-neutral-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 active:scale-95 transition-all shadow-sm"
          >
            <IoTrashOutline size={14} /> Delete
          </button>
        </div>
        {copy && <p className="text-xs text-neutral-400 dark:text-neutral-500 max-w-xs text-right">{copy.blurb}</p>}
      </div>
    </div>
  );
};

export default FileToolsDocker;
