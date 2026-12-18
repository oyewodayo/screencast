import { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  IoCheckmarkCircle,
  IoDocumentTextOutline,
  IoFilmOutline,
  IoTimeOutline,
  IoServerOutline,
  IoFolderOpenOutline,
  IoPlay,
  IoAlertCircle,
  IoPencil,
  IoSparkles,
  IoSwapHorizontalOutline,
  IoTrashOutline,
  IoMusicalNotesOutline,
} from 'react-icons/io5';
import { MdClosedCaptionOff } from 'react-icons/md';
import { open } from '@tauri-apps/plugin-shell';
import type { EditorIntent } from '../../utils/editorIntent';
const appWindow = getCurrentWebviewWindow();

// "processing": Stop was pressed and the window is shown straight away, while the backend is still
// cleaning the audio and assembling the file - which takes a while for a long recording, and with
// nothing on screen the first Stop looked ignored. The backend reloads this window as "done" (or
// "failed") when it finishes - see stop_recording's create_or_replace_rec_completed_modal.
export type RecordingModalStatus = "processing" | "done" | "failed";

interface FileModalProps {
  filePath: string;
  status?: RecordingModalStatus;
  error?: string;
}

const formatDuration = (totalSeconds: number): string => {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

const InfoCell = ({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) => (
  <div className="flex items-center justify-between gap-2 py-2 px-3">
    <div className="flex items-center gap-1.5 text-gray-400 dark:text-neutral-500 shrink-0">
      {icon}
      <span className="text-xs">{label}</span>
    </div>
    <span className="text-xs font-medium text-gray-800 dark:text-neutral-200 truncate">{value}</span>
  </div>
);

const VIDEO_EXTS = ['MP4', 'MKV', 'MOV', 'WEBM', 'AVI'];
const AUDIO_EXTS = ['MP3', 'WAV', 'AAC', 'WMA', 'M4A', 'OGG', 'FLAC'];
const NATIVE_VIDEO_EXTS = ['MP4', 'MOV', 'WEBM'];

const FileModal = ({ filePath: initialPath, status = "done", error }: FileModalProps) => {
  // Starts as the path the backend opened this window with; a rename here replaces it, so Play,
  // preview, Convert format and the path row all follow the file to its new name.
  const [filePath, setFilePath] = useState(initialPath);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [duration, setDuration] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<string | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = useState(true);

  // Inline preview state (supports native MP4/MOV/WEBM/audio directly, with automatic
  // get_playable_preview fallback for AVI/MKV or codec edge cases).
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewFallbackTriedRef = useRef(false);
  const mediaRef = useRef<HTMLMediaElement | null>(null);

  const stopPreviewPlayback = useCallback(() => {
    const el = mediaRef.current;
    if (el && !el.paused) {
      el.pause();
    }
  }, []);

  // The window is reused for every recording (it's hidden on close, not destroyed), so a new file
  // arrives as a new prop and must win over a previous recording's renamed path.
  useEffect(() => {
    stopPreviewPlayback();
    setFilePath(initialPath);
    setRenaming(false);
    setRenameError(null);
    setConfirmDelete(false);
    setDeleting(false);
    setDuration(null);
    setFileSize(null);
    setIsLoadingInfo(true);
  }, [initialPath, stopPreviewPlayback]);

  // Closing the prewarmed window hides it instead of destroying it, so pause the preview media
  // before hiding to ensure audio never continues playing in the background.
  useEffect(() => {
    const unlisten = appWindow.onCloseRequested(() => {
      stopPreviewPlayback();
    });
    const onHide = () => {
      if (document.hidden) stopPreviewPlayback();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => {
      stopPreviewPlayback();
      document.removeEventListener('visibilitychange', onHide);
      unlisten.then((fn) => fn());
    };
  }, [stopPreviewPlayback]);

  useEffect(() => {
    if (!confirmDelete) return;
    const t = window.setTimeout(() => setConfirmDelete(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmDelete]);

  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const dotIndex = fileName.lastIndexOf('.');
  const fileType = dotIndex > 0 ? fileName.slice(dotIndex + 1).toUpperCase() : 'Unknown';
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const isVideoFile = VIDEO_EXTS.includes(fileType);
  const isAudioFile = AUDIO_EXTS.includes(fileType);

  useEffect(() => {
    if (!filePath || status !== "done") return;
    let cancelled = false;
    setIsLoadingInfo(true);
    invoke<Record<string, string>>('get_conversion_info', { inputPath: filePath })
      .then((info) => {
        if (cancelled) return;
        if (info.duration) {
          const seconds = parseFloat(info.duration);
          if (!Number.isNaN(seconds)) setDuration(formatDuration(seconds));
        }
        if (info.input_size) setFileSize(info.input_size);
      })
      .catch((err) => console.error('Failed to load recording info:', err))
      .finally(() => {
        if (!cancelled) setIsLoadingInfo(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath, status]);

  useEffect(() => {
    if (!filePath || status !== "done" || (!isVideoFile && !isAudioFile)) {
      setPreviewSrc(null);
      setPreviewLoading(false);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    previewFallbackTriedRef.current = false;
    setPreviewError(null);

    if (isAudioFile || NATIVE_VIDEO_EXTS.includes(fileType)) {
      setPreviewLoading(false);
      setPreviewSrc(convertFileSrc(filePath));
      return;
    }

    // Non-native container (AVI, MKV): ask backend for a playable MP4 preview copy.
    previewFallbackTriedRef.current = true;
    setPreviewLoading(true);
    setPreviewSrc(null);
    invoke<string>('get_playable_preview', { inputPath: filePath })
      .then((playablePath) => {
        if (!cancelled) setPreviewSrc(convertFileSrc(playablePath));
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(String(err));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath, status, isVideoFile, isAudioFile, fileType]);

  const handleVideoError = () => {
    if (!isVideoFile || previewFallbackTriedRef.current || !filePath) {
      setPreviewError("Preview unavailable for this format — click Play to open in the player.");
      return;
    }
    previewFallbackTriedRef.current = true;
    setPreviewLoading(true);
    invoke<string>('get_playable_preview', { inputPath: filePath })
      .then((playablePath) => {
        setPreviewSrc(convertFileSrc(playablePath));
        setPreviewError(null);
      })
      .catch(() => {
        setPreviewError("Preview unavailable for this format — click Play to open in the player.");
      })
      .finally(() => setPreviewLoading(false));
  };

  if (!filePath && status !== "failed") return null;

  const startRename = () => {
    setDraftName(stem);
    setRenameError(null);
    setRenaming(true);
  };

  const commitRename = async () => {
    const newName = draftName.trim();
    if (!newName || newName === stem || newName === fileName) {
      setRenaming(false);
      return;
    }
    stopPreviewPlayback();
    try {
      const newPath = await invoke<string>('rename_file', { oldPath: filePath, newName });
      // Same repair the library's own rename does, so nothing linked to the file breaks.
      try {
        await invoke('relink_doc_path', { oldPath: filePath, newPath });
        await invoke('relink_file_path', { oldPath: filePath, newPath });
      } catch (e) {
        console.error('Failed to repair links after rename:', e);
      }
      setFilePath(newPath);
      setRenaming(false);
      setRenameError(null);
      await emit('refresh-file-list');
    } catch (e) {
      setRenameError(String(e));
    }
  };

  const handleOpenFolder = async () => {
    const parent = filePath.replace(/[\\/][^\\/]+$/, "");
    await open(parent || filePath);
  };

  const handleConvertFormat = async () => {
    stopPreviewPlayback();
    await emit('open-conversion-dialog', filePath);
    await appWindow.close();
  };

  const handlePlay = async () => {
    stopPreviewPlayback();
    await emit('open-recording-playback', filePath);
    await appWindow.close();
  };

  const handleOpenInEditor = async (intent?: EditorIntent) => {
    stopPreviewPlayback();
    await emit('open-recording-editor', { path: filePath, intent });
    await appWindow.close();
  };

  const handleCreateNotesDoc = async () => {
    stopPreviewPlayback();
    await emit('open-recording-notes', filePath);
    await appWindow.close();
  };

  const handleClose = async () => {
    stopPreviewPlayback();
    await appWindow.close();
  };

  const handleDeleteTake = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    if (deleting) return;
    stopPreviewPlayback();
    setDeleting(true);
    try {
      await invoke('move_to_trash', { path: filePath });
      await emit('refresh-file-list');
      await appWindow.close();
    } catch (e) {
      console.error('Failed to move recording to trash:', e);
      setRenameError(`Couldn't delete take: ${String(e)}`);
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  if (status !== "done") {
    const processing = status === "processing";
    return (
      <div className="fixed inset-0 flex flex-col bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100" data-tauri-drag-region>
        <div className="flex-1 flex flex-col items-center justify-center px-8 text-center" data-tauri-drag-region>
          {processing ? (
            <div className="w-16 h-16 mb-4 rounded-full border-[3px] border-gray-200 dark:border-neutral-700 border-t-blue-500 animate-spin" />
          ) : (
            <div className="w-16 h-16 mb-3 rounded-full bg-red-50 dark:bg-red-500/10 flex items-center justify-center">
              <IoAlertCircle className="text-red-500 text-4xl" />
            </div>
          )}
          <h1 className="text-base font-semibold mb-1.5">{processing ? "Finishing your recording…" : "Recording couldn't be saved"}</h1>
          <p className="text-xs leading-relaxed text-gray-500 dark:text-neutral-400 max-w-[320px]">
            {processing
              ? "Cleaning up the audio and putting the video together. Long recordings can take a minute or two - you can close this, and the file will appear in your library when it's ready."
              : error || "Something went wrong while saving the recording."}
          </p>
          {fileName && processing && <p className="mt-4 text-[11px] font-mono text-gray-400 dark:text-neutral-500 truncate max-w-full">{fileName}</p>}
        </div>
        <div className="flex border-t border-gray-100 dark:border-neutral-800">
          <button
            className="flex-1 py-3.5 text-sm font-medium text-gray-600 dark:text-neutral-300 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors"
            onClick={handleClose}
          >
            {processing ? "Hide" : "Close"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100" data-tauri-drag-region>
      <div className="flex-1 flex flex-col px-6 pt-5 pb-4 overflow-y-auto gap-4">
        {/* Header */}
        <div className="flex items-center gap-3 w-full">
          <div className="w-10 h-10 rounded-full bg-green-50 dark:bg-green-500/10 flex items-center justify-center shrink-0">
            <IoCheckmarkCircle className="text-green-500 text-2xl" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-base font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Recording completed</h1>
            <p className="text-xs text-gray-500 dark:text-neutral-400">Preview your take below or jump straight into editing</p>
          </div>
        </div>

        {/* Inline Recording Output Preview */}
        {isVideoFile && (
          <div className="w-full rounded-xl overflow-hidden bg-neutral-950 ring-1 ring-black/10 dark:ring-white/10 shadow-sm flex items-center justify-center min-h-[240px] max-h-[340px] aspect-video shrink-0">
            {previewLoading ? (
              <div className="flex flex-col items-center gap-2 text-neutral-400 text-xs">
                <div className="w-7 h-7 rounded-full border-2 border-neutral-700 border-t-emerald-400 animate-spin" />
                <span>Preparing preview…</span>
              </div>
            ) : previewSrc && !previewError ? (
              <video
                key={previewSrc}
                ref={(el) => {
                  mediaRef.current = el;
                }}
                src={previewSrc}
                controls
                playsInline
                preload="metadata"
                onError={handleVideoError}
                className="w-full h-full object-contain bg-black"
              />
            ) : (
              <div className="px-6 text-center text-xs text-neutral-400">
                {previewError || "Preview unavailable"}
              </div>
            )}
          </div>
        )}

        {isAudioFile && (
          <div className="w-full rounded-xl bg-neutral-50 dark:bg-neutral-800/80 border border-neutral-200/80 dark:border-neutral-700/80 p-4 flex items-center gap-3.5 shrink-0">
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <IoMusicalNotesOutline className="text-xl" />
            </div>
            <div className="min-w-0 flex-1">
              {previewSrc ? (
                <audio
                  key={previewSrc}
                  ref={(el) => {
                    mediaRef.current = el;
                  }}
                  src={previewSrc}
                  controls
                  preload="metadata"
                  className="w-full h-9"
                />
              ) : (
                <span className="text-xs text-neutral-500 dark:text-neutral-400">Loading audio preview…</span>
              )}
            </div>
          </div>
        )}

        {/* File Details Card (all current modal data preserved under preview) */}
        <div className="w-full bg-gray-50 dark:bg-neutral-800/90 rounded-xl border border-gray-100 dark:border-neutral-800 overflow-hidden shrink-0">
          {renaming ? (
            <div className="py-2.5 px-3 border-b border-gray-100 dark:border-neutral-700/70">
              <div className="flex items-center gap-2">
                <IoDocumentTextOutline className="text-base text-gray-400 dark:text-neutral-500 shrink-0" />
                <input
                  autoFocus
                  value={draftName}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setRenaming(false);
                      setRenameError(null);
                    }
                  }}
                  className="flex-1 min-w-0 text-sm font-medium bg-white dark:bg-neutral-900 text-gray-800 dark:text-neutral-200 border border-blue-500 rounded-md px-2 py-1 outline-none"
                  aria-label="File name"
                />
                <span className="text-sm text-gray-400 dark:text-neutral-500">{dotIndex > 0 ? fileName.slice(dotIndex) : ''}</span>
              </div>
              {renameError && <p className="text-[11px] text-red-500 mt-1.5 ml-6">{renameError}</p>}
            </div>
          ) : (
            <button
              className="group w-full flex items-center justify-between gap-3 py-2.5 px-3 border-b border-gray-100 dark:border-neutral-700/70 text-left hover:bg-gray-100/70 dark:hover:bg-neutral-700/40 transition-colors"
              onClick={startRename}
              title="Click to rename"
            >
              <span className="flex items-center gap-2 text-gray-400 dark:text-neutral-500 shrink-0">
                <IoDocumentTextOutline className="text-base" />
                <span className="text-xs font-medium">File name</span>
              </span>
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-medium text-gray-800 dark:text-neutral-200 truncate">{fileName}</span>
                <IoPencil className="text-xs shrink-0 text-gray-400 dark:text-neutral-500 group-hover:text-blue-500 transition-colors" />
              </span>
            </button>
          )}
          <div className="grid grid-cols-3 divide-x divide-gray-100 dark:divide-neutral-700/70">
            <InfoCell icon={<IoFilmOutline className="text-sm" />} label="Type" value={fileType} />
            <InfoCell
              icon={<IoTimeOutline className="text-sm" />}
              label="Duration"
              value={isLoadingInfo ? 'Loading…' : duration ?? 'Unknown'}
            />
            <InfoCell
              icon={<IoServerOutline className="text-sm" />}
              label="Size"
              value={isLoadingInfo && !fileSize ? 'Loading…' : fileSize ?? '—'}
            />
          </div>
        </div>

        {/* Post-Recording Quick Action Strip */}
        <div className="w-full shrink-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500 mb-1.5 px-0.5">
            Next steps
          </div>
          <div className={`grid gap-2 ${isVideoFile ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2'}`}>
            {isVideoFile && (
              <button
                type="button"
                onClick={() => void handleOpenInEditor({ studioPolish: true })}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-400/25 text-left hover:bg-amber-100/80 dark:hover:bg-amber-500/20 transition-colors"
              >
                <IoSparkles className="text-amber-500 dark:text-amber-300 text-base shrink-0" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Studio Polish</span>
                  <span className="block text-[10px] text-gray-500 dark:text-neutral-400 truncate">Frame, audio & cuts</span>
                </span>
              </button>
            )}
            {isVideoFile && (
              <button
                type="button"
                onClick={() => void handleOpenInEditor({ openCaptions: true })}
                className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
              >
                <MdClosedCaptionOff className="text-blue-500 dark:text-blue-400 text-base shrink-0" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Add Captions</span>
                  <span className="block text-[10px] text-gray-500 dark:text-neutral-400 truncate">Offline transcript</span>
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleCreateNotesDoc()}
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <IoDocumentTextOutline className="text-emerald-500 dark:text-emerald-400 text-base shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Create Doc</span>
                <span className="block text-[10px] text-gray-500 dark:text-neutral-400 truncate">Linked notes</span>
              </span>
            </button>
            <button
              type="button"
              onClick={handleConvertFormat}
              className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <IoSwapHorizontalOutline className="text-violet-500 dark:text-violet-400 text-base shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Convert</span>
                <span className="block text-[10px] text-gray-500 dark:text-neutral-400 truncate">MP4, GIF, MP3…</span>
              </span>
            </button>
          </div>
        </div>

        {/* Reveal in Folder */}
        <button
          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl border border-gray-200 dark:border-neutral-700 hover:border-gray-300 dark:hover:border-neutral-600 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors text-left shrink-0"
          onClick={handleOpenFolder}
          title={`Reveal in folder: ${filePath}`}
        >
          <IoFolderOpenOutline className="text-gray-400 dark:text-neutral-500 text-sm shrink-0" />
          <span className="text-xs text-gray-500 dark:text-neutral-400 truncate">{filePath}</span>
        </button>
      </div>

      {/* Footer Actions */}
      <div className="flex border-t border-gray-100 dark:border-neutral-800 shrink-0">
        <button
          type="button"
          disabled={deleting}
          onClick={() => void handleDeleteTake()}
          title={confirmDelete ? "Click again to move this take to Trash" : "Delete this take (moves to Trash)"}
          className={`flex items-center justify-center gap-1.5 px-5 py-3.5 text-sm font-medium border-r border-gray-100 dark:border-neutral-800 transition-colors ${
            confirmDelete
              ? "bg-red-600 text-white hover:bg-red-700"
              : "text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10"
          }`}
        >
          <IoTrashOutline className="text-base" />
          {confirmDelete ? (deleting ? "Deleting…" : "Confirm?") : "Delete"}
        </button>
        <button
          className="flex-1 py-3.5 text-sm font-medium text-gray-600 dark:text-neutral-300 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors"
          onClick={handleClose}
        >
          Close
        </button>
        <button
          className="flex-1 flex items-center justify-center gap-1.5 py-3.5 text-sm font-medium bg-black dark:bg-neutral-100 text-white dark:text-neutral-900 hover:bg-gray-800 dark:hover:bg-white transition-colors"
          onClick={handlePlay}
        >
          <IoPlay className="text-base" />
          Open in Player
        </button>
      </div>
    </div>
  );
};

export default FileModal;
