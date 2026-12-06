import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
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
} from 'react-icons/io5';
import { MdClosedCaptionOff } from 'react-icons/md';
import { open } from '@tauri-apps/plugin-shell';
import type { EditorIntent } from '../../utils/editorIntent';
const appWindow = getCurrentWebviewWindow()

// "processing": Stop was pressed and the window is shown straight away, while the backend is still
// cleaning the audio and assembling the file - which takes a while for a long recording, and with
// nothing on screen the first Stop looked ignored. The backend reloads this window as "done" (or
// "failed") when it finishes - see stop_recording's finish_recording_modal.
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

const InfoRow = ({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) => (
  <div className="flex items-center justify-between py-2.5 px-3 border-b border-gray-100 dark:border-neutral-800 last:border-b-0">
    <div className="flex items-center gap-2 text-gray-400 dark:text-neutral-500">
      {icon}
      <span className="text-sm">{label}</span>
    </div>
    <span className="text-sm font-medium text-gray-800 dark:text-neutral-200 truncate max-w-[190px]">{value}</span>
  </div>
);

const FileModal = ({ filePath: initialPath, status = "done", error }: FileModalProps) => {
  // Starts as the path the backend opened this window with; a rename here replaces it, so Play,
  // Convert format and the path row all follow the file to its new name.
  const [filePath, setFilePath] = useState(initialPath);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  // The window is reused for every recording (it's hidden on close, not destroyed), so a new file
  // arrives as a new prop and must win over a previous recording's renamed path.
  useEffect(() => {
    setFilePath(initialPath);
    setRenaming(false);
    setRenameError(null);
  }, [initialPath]);
  const [duration, setDuration] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<string | null>(null);
  const [isLoadingInfo, setIsLoadingInfo] = useState(true);

  useEffect(() => {
    if (!filePath || status !== "done") return;
    invoke<Record<string, string>>('get_conversion_info', { inputPath: filePath })
      .then((info) => {
        if (info.duration) {
          const seconds = parseFloat(info.duration);
          if (!Number.isNaN(seconds)) setDuration(formatDuration(seconds));
        }
        if (info.input_size) setFileSize(info.input_size);
      })
      .catch((error) => console.error('Failed to load recording info:', error))
      .finally(() => setIsLoadingInfo(false));
  }, [filePath, status]);

  if (!filePath && status !== "failed") return null;

  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const dotIndex = fileName.lastIndexOf('.');
  const fileType = dotIndex > 0 ? fileName.slice(dotIndex + 1).toUpperCase() : 'Unknown';

  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;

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
    // This modal runs in its own Tauri window (see src-tauri/src/views/completed_recording.*),
    // so opening the conversion UI means asking the main window to do it, then closing this one.
    await emit('open-conversion-dialog', filePath);
    await appWindow.close();
  };

  // Plays the recording in Briefcast itself rather than handing it to whatever the OS has
  // registered for the extension - the file-path button above already covers "open it elsewhere",
  // and staying in the app is what makes the editor and its tools reachable from here.
  //
  // Same shape as handleConvertFormat: this window can't host the player, so it asks the main
  // window to load the file and then gets out of the way.
  const handlePlay = async () => {
    await emit('open-recording-playback', filePath);
    await appWindow.close();
  };

  const handleOpenInEditor = async (intent?: EditorIntent) => {
    await emit('open-recording-editor', { path: filePath, intent });
    await appWindow.close();
  };

  const handleCreateNotesDoc = async () => {
    await emit('open-recording-notes', filePath);
    await appWindow.close();
  };

  const handleClose = async () => {
    await appWindow.close();
  };

  const isVideoFile = ['MP4', 'MKV', 'MOV', 'WEBM', 'AVI'].includes(fileType);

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
          <p className="text-xs leading-relaxed text-gray-500 dark:text-neutral-400 max-w-[300px]">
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
      <div className="flex-1 flex flex-col items-center px-5 pt-5 pb-3 overflow-y-auto">
        <div className="flex items-center gap-3 w-full mb-3.5">
          <div className="w-11 h-11 rounded-full bg-green-50 dark:bg-green-500/10 flex items-center justify-center shrink-0">
            <IoCheckmarkCircle className="text-green-500 text-3xl" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-gray-900 dark:text-neutral-100">Recording completed</h1>
            <p className="text-xs text-gray-400 dark:text-neutral-500">Saved to your Briefcast library</p>
          </div>
        </div>

        <div className="w-full bg-gray-50 dark:bg-neutral-800 rounded-xl mb-3">
          {renaming ? (
            <div className="py-2 px-3 border-b border-gray-100 dark:border-neutral-800">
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
              className="group w-full flex items-center justify-between gap-3 py-2 px-3 border-b border-gray-100 dark:border-neutral-800 text-left hover:bg-gray-100/70 dark:hover:bg-neutral-700/40 rounded-t-xl transition-colors"
              onClick={startRename}
              title="Rename"
            >
              <span className="flex items-center gap-2 text-gray-400 dark:text-neutral-500 shrink-0">
                <IoDocumentTextOutline className="text-base" />
                <span className="text-sm">File name</span>
              </span>
              <span className="flex items-center gap-1.5 min-w-0">
                <span className="text-sm font-medium text-gray-800 dark:text-neutral-200 truncate">{fileName}</span>
                <IoPencil className="text-xs shrink-0 text-gray-400 dark:text-neutral-500 group-hover:text-blue-500 transition-colors" />
              </span>
            </button>
          )}
          <InfoRow icon={<IoFilmOutline className="text-base" />} label="Type" value={fileType} />
          <InfoRow
            icon={<IoTimeOutline className="text-base" />}
            label="Duration"
            value={isLoadingInfo ? 'Loading…' : duration ?? 'Unknown'}
          />
          {fileSize && (
            <InfoRow icon={<IoServerOutline className="text-base" />} label="Size" value={fileSize} />
          )}
        </div>

        {/* Post-Recording Quick Action Strip */}
        <div className="w-full mb-2.5">
          <div className="text-[10px] font-medium uppercase tracking-wider text-gray-400 dark:text-neutral-500 mb-1.5 px-0.5">
            Next steps
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {isVideoFile && (
              <button
                type="button"
                onClick={() => void handleOpenInEditor({ studioPolish: true })}
                className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-400/25 text-left hover:bg-amber-100/80 dark:hover:bg-amber-500/20 transition-colors"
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
                className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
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
              className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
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
              className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-gray-50 dark:bg-neutral-800 border border-gray-200/80 dark:border-neutral-700 text-left hover:bg-gray-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <IoSwapHorizontalOutline className="text-violet-500 dark:text-violet-400 text-base shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-gray-900 dark:text-neutral-100 leading-tight">Convert</span>
                <span className="block text-[10px] text-gray-500 dark:text-neutral-400 truncate">MP4, GIF, MP3…</span>
              </span>
            </button>
          </div>
        </div>

        <button
          className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-neutral-700 hover:border-gray-300 dark:hover:border-neutral-600 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors text-left"
          onClick={handleOpenFolder}
          title={`Reveal in folder: ${filePath}`}
        >
          <IoFolderOpenOutline className="text-gray-400 dark:text-neutral-500 text-sm shrink-0" />
          <span className="text-[11px] text-gray-500 dark:text-neutral-400 truncate">{filePath}</span>
        </button>
      </div>

      <div className="flex border-t border-gray-100 dark:border-neutral-800">
        <button
          className="flex-1 py-3 text-sm font-medium text-gray-600 dark:text-neutral-300 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors"
          onClick={handleClose}
        >
          Close
        </button>
        <button
          className="flex-1 flex items-center justify-center gap-1.5 py-3 text-sm font-medium bg-black dark:bg-neutral-100 text-white dark:text-neutral-900 hover:bg-gray-800 dark:hover:bg-white transition-colors"
          onClick={handlePlay}
        >
          <IoPlay className="text-base" />
          Play
        </button>
      </div>
    </div>
  );
};

export default FileModal;
