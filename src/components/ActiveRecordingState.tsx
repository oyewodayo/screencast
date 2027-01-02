import React, { useEffect, useState } from 'react'
import { PhonesDockButton } from './PhonesHub';
import { IoIosArrowDown, IoIosArrowUp} from 'react-icons/io';
import { IoBrushOutline, IoCameraOutline, IoFlagOutline, IoMic, IoMicCircle, IoMicOff, IoPause, IoPlay, IoRefreshOutline, IoSquare, IoScanSharp, IoTrashOutline, IoVideocam, IoFolder, IoFolderOpen, IoHomeOutline, IoSettingsOutline, IoDocumentAttachOutline, IoImagesOutline, IoDocumentTextOutline, IoGitNetworkOutline, IoCutOutline, IoVolumeHighOutline } from 'react-icons/io5'
import RecentHistoryDropup from './RecentHistoryDropup';
import type { HomeItem } from '../utils/homeLibraryItems';
import type { FileEntry } from '../utils/libraryEntries';
import { useShortcutDisplay } from '../hooks/useShortcuts';

export type RecordSource = "screen" | "video" | "audio";

// Which of the three capture sources each backend-supported record_type is made of (see
// start_recording's match on form_data.record_type in src-tauri/src/commands/recording.rs -
// "sva"/"sa"/"va"/"s"/"v"/"a" are the only values it actually handles). Shared with
// BottomDocker.tsx so the shortcut-icon toggles below and the docker's own toggle logic agree
// on the same mapping.
export const SOURCE_FLAGS: Record<string, { screen: boolean; video: boolean; audio: boolean }> = {
    sva: { screen: true, video: true, audio: true },
    sa: { screen: true, video: false, audio: true },
    va: { screen: false, video: true, audio: true },
    s: { screen: true, video: false, audio: false },
    v: { screen: false, video: true, audio: false },
    a: { screen: false, video: false, audio: true },
};

// Human-readable label for each record_type, including "c" (screenshot) which SOURCE_FLAGS
// doesn't cover since it isn't a screen/webcam/mic combination. Used anywhere the currently
// selected recording option needs to be shown back to the user (e.g. EnhancedScreenOptions'
// "Screen Options" modal, opened from the shortcut icons below with no other indication of
// which sources were armed).
export const RECORD_TYPE_LABELS: Record<string, string> = {
    sva: "Screen + Video + Audio",
    sa: "Screen + Audio",
    va: "Video + Audio",
    s: "Screen only",
    v: "Video only",
    a: "Audio only",
    c: "Screenshot",
};

interface Props {
    recordType: string;
    isRecording:boolean;
    recordingStartTime: number | null;
    handleFolderSettings:()=>void;
    handleGoHome:(force?: boolean)=>void;
    isHome:boolean;
    handleOpenBoard:()=>void;
    isBoard:boolean;
    handleOpenDocs:()=>void;
    isDocs:boolean;
    handleOpenWhiteboard:()=>void;
    isWhiteboard:boolean;
    handleOpenVideoEditor:()=>void;
    isVideoEditor:boolean;
    handleOpenSettings:()=>void;
    handleOpenExternalFile:()=>void;
    handleStopRecording: () => void;
    // Pause/resume timing model - see Dashboard.tsx's own doc comment on these three fields for
    // the elapsed-time formula they feed into below.
    isPaused: boolean;
    pauseStartedAt: number | null;
    pausedAccumulatedMs: number;
    handlePauseRecording: () => void;
    handleResumeRecording: () => void;
    showDocker:boolean;
    setShowDocker:React.Dispatch<React.SetStateAction<boolean>>;
    showFileList?: boolean;
    // Lets the scan/videocam/mic icons act as shortcuts even when the full recording panel
    // (RecordingDocker) is hidden via Settings - toggling which capture sources are armed, and
    // kicking off the same start-recording flow its "Start Recording" button used to be the only
    // way to reach.
    onToggleRecordSource?: (source: RecordSource) => void;
    onStartRecordingClick?: () => void;
    // Same idea as onStartRecordingClick, but for RecordingDocker's other button - a screenshot
    // is a standalone one-shot action, not part of the screen/webcam/mic toggle combo above.
    onScreenshotClick?: () => void;
    // System-wide screen annotation & Privacy Shield overlay toggle (Ctrl+Shift+D).
    isAnnotating?: boolean;
    hasActiveBlur?: boolean;
    onToggleAnnotation?: () => void;
    // Hides the screenshot/screen-webcam-mic/record-button cluster entirely (Ctrl+Shift+B, see
    // Dashboard.tsx's PANEL_BUTTONS_TOGGLE_SHORTCUT) - for hiding Briefcast's own controls right
    // before presenting/recording a screen that includes this window, so they don't end up baked
    // into the video.
    showRecordingPanelButtons: boolean;
    // Live Screen <-> Camera cutting while recording (Alt+Shift+V) - see Dashboard's switchView.
    canSwitchView?: boolean;
    viewMode?: 'screen' | 'camera';
    onSwitchView?: (mode: 'screen' | 'camera') => void;
    // Live per-app WASAPI audio isolation label while recording (e.g. "Google Chrome").
    activeAudioLabel?: string | null;
    // Live pro recording controls (mic mute, chapter markers, retake & discard).
    isMicMuted?: boolean;
    onToggleMicMute?: () => void;
    markerCount?: number;
    onAddMarker?: () => void;
    onRetakeRecording?: () => void;
    onDiscardRecording?: () => void;
    // Recent history dropup for switching to recently touched items when not on home screen
    historyItems?: HomeItem[];
    onOpenHistoryItem?: (item: HomeItem) => void;
    onRefreshHistory?: () => void;
    libraryFilesByPath?: Map<string, FileEntry>;
    arrivals?: Record<string, { from: string; at: number; count: number }>;
    libraryPreviewDurations?: Map<string, number>;
    // Forces dark surface chrome when sandwiched between the dark video player and timeline.
    darkSurface?: boolean;
}
const ActiveRecordingState = (
    {
        recordType,isRecording,recordingStartTime,handleFolderSettings,handleGoHome,isHome,handleOpenBoard,isBoard,handleOpenDocs,isDocs,handleOpenWhiteboard,isWhiteboard,handleOpenVideoEditor,isVideoEditor,handleOpenSettings,handleOpenExternalFile,handleStopRecording,isPaused,pauseStartedAt,pausedAccumulatedMs,handlePauseRecording,handleResumeRecording,showDocker,setShowDocker,showFileList,onToggleRecordSource,onStartRecordingClick,onScreenshotClick,isAnnotating,hasActiveBlur,onToggleAnnotation,showRecordingPanelButtons,canSwitchView,viewMode,onSwitchView,activeAudioLabel,isMicMuted,onToggleMicMute,markerCount,onAddMarker,onRetakeRecording,onDiscardRecording,
        historyItems,onOpenHistoryItem,onRefreshHistory,libraryFilesByPath,arrivals,libraryPreviewDurations,darkSurface

    }:Props) => {
    const [elapsedTime, setElapsedTime] = useState<number>(0);
    const [confirmAction, setConfirmAction] = useState<'discard' | 'retake' | null>(null);
    const kbd = useShortcutDisplay();

    useEffect(() => {
        if (!confirmAction) return;
        const t = window.setTimeout(() => setConfirmAction(null), 3500);
        return () => window.clearTimeout(t);
    }, [confirmAction]);

    useEffect(() => {
        if (!isRecording) setConfirmAction(null);
    }, [isRecording]);


    const formatTime = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins.toString().padStart(2, "0")}:${secs
        .toString()
        .padStart(2, "0")}`;
    };

    const closeDocker =()=>{
       setShowDocker(false)
    }

    const openDocker =()=>{
        setShowDocker(true)
     }
    // Derive elapsed time from the shared start timestamp (rather than accumulating +1 per
    // tick) so this window's timer can't drift apart from the recording-overlay window's. While
    // paused, "now" is pinned to the moment the pause began (pauseStartedAt) instead of the real
    // clock, and pausedAccumulatedMs subtracts out every millisecond already spent paused before
    // that - together these freeze the display during a pause and pick up again, uninterrupted,
    // wherever it left off on resume, rather than counting the paused span as part of the video.
    useEffect(() => {
        let interval: number | undefined;
        if (isRecording && recordingStartTime) {
        const tick = () => {
            const effectiveNow = isPaused && pauseStartedAt ? pauseStartedAt : Date.now();
            setElapsedTime(Math.floor((effectiveNow - recordingStartTime - pausedAccumulatedMs) / 1000));
        };
        tick();
        if (!isPaused) {
            interval = window.setInterval(tick, 1000);
        }
        } else {
        setElapsedTime(0);
        }
        return () => clearInterval(interval);
    }, [isRecording, recordingStartTime, isPaused, pauseStartedAt, pausedAccumulatedMs]);


    // Shared look for every icon button in the bar - compact padded hit-area, neutral icon that
    // darkens on hover, and a tinted "you are here" state for the active view.
    const iconButtonClass = (active = false) =>
        `cursor-pointer p-1.5 rounded-md text-base transition-all duration-150 active:scale-90 outline-none focus-visible:ring-2 focus-visible:ring-blue-400/60 ${
            active
                ? darkSurface
                    ? "bg-blue-500/20 text-blue-400 hover:bg-blue-500/30"
                    : "bg-blue-500/15 text-blue-600 dark:text-blue-400 hover:bg-blue-500/25"
                : darkSurface
                    ? "text-neutral-400 hover:bg-white/10 hover:text-white"
                    : "text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 hover:text-neutral-900 dark:hover:bg-white/10 dark:hover:text-white"
        }`;

    return (
        // This bar floats over whatever the video player is showing (a `fixed bottom-0`
        // overlay), so it can't rely on the page's own background for contrast. While editing video,
        // darkSurface matches the dark player & timeline seamlessly even in Light Mode.
        <div
            className={
                darkSurface
                    ? "bg-[#141416]/95 backdrop-blur-sm border-t border-white/10 text-neutral-200"
                    : "bg-neutral-50/95 dark:bg-neutral-900/95 backdrop-blur-sm border-t border-neutral-200 dark:border-neutral-800"
            }
        >
            <div className='flex justify-between px-2 py-1 items-center align-middle' data-tauri-drag-region>
                <div className="flex items-center gap-0.5">
                    <button
                    type="button"
                    className={iconButtonClass()}
                    onClick={() => handleFolderSettings()}
                    title="Toggle file list"
                    >
                      {showFileList ? <IoFolderOpen /> : <IoFolder />}
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass()}
                    onClick={() => handleOpenExternalFile()}
                    title="Open file from anywhere"
                    >
                      <IoDocumentAttachOutline />
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass(isBoard)}
                    onClick={() => handleOpenBoard()}
                    title="Design"
                    >
                      <IoImagesOutline />
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass(isDocs)}
                    onClick={() => handleOpenDocs()}
                    title="Docs"
                    >
                      <IoDocumentTextOutline />
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass(isWhiteboard)}
                    onClick={() => handleOpenWhiteboard()}
                    title="Whiteboard & Mind maps"
                    >
                      <IoGitNetworkOutline />
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass(isVideoEditor)}
                    onClick={() => handleOpenVideoEditor()}
                    title="Video editor"
                    >
                      <IoCutOutline />
                    </button>
                    <PhonesDockButton className={iconButtonClass()} />
                    <button
                    type="button"
                    className={iconButtonClass()}
                    onClick={() => handleOpenSettings()}
                    title="Settings"
                    >
                      <IoSettingsOutline />
                    </button>
                    <button
                    type="button"
                    className={iconButtonClass(isHome)}
                    onClick={() => handleGoHome()}
                    onDoubleClick={() => handleGoHome(true)}
                    title="Home (double-click to force the main home screen)"
                    >
                      <IoHomeOutline />
                    </button>
                </div>
                <div className='flex items-center'>

                    {/* The recording-in-progress case used to swap this whole panel out for a
                        separate "Stop / elapsed time / active-source icons" panel - now redundant
                        with the draggable overlay window (RecordingOverlayWindow.tsx), which
                        already shows the timer and a Stop button. So this panel stays exactly as
                        it is during recording (sources shown but not toggleable, since recordType
                        can't change mid-recording) and only the record button itself changes: red
                        "start" -> pulsing green "recording, click to stop". Hideable on its own
                        (Ctrl+Shift+B) for presenting/recording a screen that includes this
                        window - see appSettings.ts's showRecordingPanelButtons doc comment. */}
                    {showRecordingPanelButtons && (
                    <div className="px-2 flex items-center gap-0.5">
                        {!isHome && (
                            <RecentHistoryDropup
                                items={historyItems ?? []}
                                onOpenItem={onOpenHistoryItem ?? (() => {})}
                                onOpenMenu={onRefreshHistory}
                                libraryFilesByPath={libraryFilesByPath}
                                arrivals={arrivals}
                                libraryPreviewDurations={libraryPreviewDurations}
                                disabled={isRecording}
                            />
                        )}
                        <button
                            type="button"
                            title={`Take a screenshot (${kbd("snip")})`}
                            onClick={() => onScreenshotClick?.()}
                            disabled={isRecording}
                            className={
                                isRecording
                                    ? "p-1.5 rounded-md text-base outline-none text-neutral-300 dark:text-neutral-600 cursor-not-allowed"
                                    : iconButtonClass()
                            }
                        >
                            <IoCameraOutline />
                        </button>
                        {onToggleAnnotation && (
                            <button
                                type="button"
                                title={hasActiveBlur ? `Annotate & Privacy Shield (active) — ${kbd("annotation-toggle")}` : `Annotate & Privacy Shield (${kbd("annotation-toggle")})`}
                                onClick={onToggleAnnotation}
                                aria-pressed={isAnnotating}
                                className={`relative ${iconButtonClass(isAnnotating)}`}
                            >
                                <IoBrushOutline />
                                {hasActiveBlur && (
                                    <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-500 ring-1 ring-neutral-50 dark:ring-neutral-900" />
                                )}
                            </button>
                        )}
                        <div className="w-px h-4 mx-1 bg-neutral-300 dark:bg-white/20" />
                        {(() => {
                            const flags = SOURCE_FLAGS[recordType] ?? { screen: false, video: false, audio: false };
                            const sourceButtonClass = (active: boolean) =>
                                `p-1.5 rounded-md text-base transition-all duration-150 outline-none ${
                                    isRecording ? "cursor-default" : "cursor-pointer active:scale-90"
                                } ${
                                    active
                                        ? "text-green-600 dark:text-green-400 bg-green-500/10 hover:bg-green-500/20"
                                        : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-200 dark:hover:bg-white/10"
                                }`;
                            return (
                                <>
                                    <button
                                        type="button"
                                        title="Toggle screen capture"
                                        onClick={() => !isRecording && onToggleRecordSource?.("screen")}
                                        className={sourceButtonClass(flags.screen)}
                                    >
                                        <IoScanSharp />
                                    </button>
                                    <button
                                        type="button"
                                        title="Toggle webcam"
                                        onClick={() => !isRecording && onToggleRecordSource?.("video")}
                                        className={sourceButtonClass(flags.video)}
                                    >
                                        <IoVideocam />
                                    </button>
                                    <button
                                        type="button"
                                        title="Toggle microphone"
                                        onClick={() => !isRecording && onToggleRecordSource?.("audio")}
                                        className={sourceButtonClass(flags.audio)}
                                    >
                                        <IoMicCircle />
                                    </button>
                                </>
                            );
                        })()}
                        {isRecording && canSwitchView && (
                            // Which view is live as the main picture right now - a cut is logged
                            // at this moment and applied by the editor and export.
                            <div
                                className="ml-2 flex p-0.5 gap-0.5 rounded-lg bg-neutral-200/70 dark:bg-white/10"
                                title={`Switch the main view (${kbd("view-switch")})`}
                            >
                                {(['screen', 'camera'] as const).map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => onSwitchView?.(m)}
                                        className={`flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-all ${
                                            viewMode === m
                                                ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm"
                                                : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-white"
                                        }`}
                                    >
                                        {m === 'screen' ? <IoScanSharp /> : <IoVideocam />}
                                        {m === 'screen' ? 'Screen' : 'Camera'}
                                    </button>
                                ))}
                            </div>
                        )}
                        {isRecording && activeAudioLabel && (
                            <span
                                title={`Per-app audio isolation active — capturing only ${activeAudioLabel} (background notifications & other apps excluded)`}
                                className="ml-1.5 inline-flex items-center gap-1 h-7 px-2 rounded-full bg-emerald-500/10 ring-1 ring-emerald-500/30 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 max-w-[165px]"
                            >
                                <IoVolumeHighOutline size={12} className="shrink-0" />
                                <span className="truncate">Audio: {activeAudioLabel} only</span>
                            </span>
                        )}
                        {isRecording ? (
                            // One capsule for the recording in progress: state + time, pause, and a
                            // Stop that says what it does. It used to be a pulsing green "radio"
                            // dot, which read as "on" rather than as the way to stop.
                            <div
                                className={`ml-2 flex items-center gap-1 h-8 pl-2.5 pr-1 rounded-full ring-1 transition-colors ${
                                    isPaused
                                        ? "bg-amber-500/10 ring-amber-500/30"
                                        : "bg-red-500/10 ring-red-500/25"
                                }`}
                            >
                                <span className="relative flex h-2 w-2 mr-1">
                                    {!isPaused && <span className="absolute inset-0 rounded-full bg-red-500 opacity-60 animate-ping" />}
                                    <span className={`relative h-2 w-2 rounded-full ${isPaused ? "bg-amber-500" : "bg-red-500"}`} />
                                </span>
                                <span
                                    className={`text-xs font-mono font-semibold tabular-nums ${isPaused ? "text-amber-600 dark:text-amber-400" : "text-neutral-800 dark:text-white"}`}
                                    title={isPaused ? "Paused" : "Recording"}
                                >
                                    {formatTime(elapsedTime)}
                                </span>
                                <button
                                    type="button"
                                    title={isPaused ? `Resume recording (${kbd("record-pause-toggle")})` : `Pause recording (${kbd("record-pause-toggle")})`}
                                    onClick={isPaused ? handleResumeRecording : handlePauseRecording}
                                    className="ml-1 h-6 w-6 flex items-center justify-center rounded-full text-neutral-700 dark:text-neutral-200 hover:bg-black/10 dark:hover:bg-white/15 active:scale-90 transition"
                                >
                                    {isPaused ? <IoPlay size={12} className="ml-px" /> : <IoPause size={12} />}
                                </button>
                                {onToggleMicMute && (SOURCE_FLAGS[recordType]?.audio) && (
                                    <button
                                        type="button"
                                        title={isMicMuted ? `Unmute microphone (${kbd("record-mic-mute")})` : `Mute microphone (${kbd("record-mic-mute")})`}
                                        onClick={onToggleMicMute}
                                        className={`h-6 w-6 flex items-center justify-center rounded-full active:scale-90 transition ${
                                            isMicMuted
                                                ? "bg-red-500/20 text-red-600 dark:text-red-400"
                                                : "text-neutral-700 dark:text-neutral-200 hover:bg-black/10 dark:hover:bg-white/15"
                                        }`}
                                    >
                                        {isMicMuted ? <IoMicOff size={12} /> : <IoMic size={12} />}
                                    </button>
                                )}
                                {onAddMarker && (
                                    <button
                                        type="button"
                                        title={`Add chapter / flub marker (${kbd("record-marker")})`}
                                        onClick={onAddMarker}
                                        className="relative h-6 w-6 flex items-center justify-center rounded-full text-neutral-700 dark:text-neutral-200 hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-400 active:scale-90 transition"
                                    >
                                        <IoFlagOutline size={12} />
                                        {markerCount && markerCount > 0 ? (
                                            <span className="absolute -top-0.5 -right-0.5 min-w-[13px] h-[13px] px-0.5 rounded-full bg-emerald-500 text-[8.5px] font-bold leading-[13px] text-white text-center">
                                                {markerCount}
                                            </span>
                                        ) : null}
                                    </button>
                                )}
                                {onRetakeRecording && (
                                    <button
                                        type="button"
                                        title={confirmAction === 'retake' ? "Click again to discard and restart immediately" : "Discard and retake"}
                                        onClick={() => {
                                            if (confirmAction === 'retake') {
                                                setConfirmAction(null);
                                                onRetakeRecording();
                                            } else {
                                                setConfirmAction('retake');
                                            }
                                        }}
                                        className={`h-6 flex items-center justify-center gap-0.5 rounded-full active:scale-90 transition ${
                                            confirmAction === 'retake'
                                                ? "px-2 bg-amber-500 text-neutral-950 text-[10.5px] font-semibold"
                                                : "w-6 text-neutral-600 dark:text-neutral-300 hover:bg-black/10 dark:hover:bg-white/15"
                                        }`}
                                    >
                                        <IoRefreshOutline size={12} />
                                        {confirmAction === 'retake' && <span>Retake?</span>}
                                    </button>
                                )}
                                {onDiscardRecording && (
                                    <button
                                        type="button"
                                        title={confirmAction === 'discard' ? "Click again to discard without saving" : "Discard recording"}
                                        onClick={() => {
                                            if (confirmAction === 'discard') {
                                                setConfirmAction(null);
                                                onDiscardRecording();
                                            } else {
                                                setConfirmAction('discard');
                                            }
                                        }}
                                        className={`h-6 flex items-center justify-center gap-0.5 rounded-full active:scale-90 transition ${
                                            confirmAction === 'discard'
                                                ? "px-2 bg-red-500 text-white text-[10.5px] font-semibold"
                                                : "w-6 text-neutral-500 dark:text-neutral-400 hover:bg-red-500/15 hover:text-red-500"
                                        }`}
                                    >
                                        <IoTrashOutline size={12} />
                                        {confirmAction === 'discard' && <span>Discard?</span>}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    title={`Stop recording (${kbd("record-toggle")})`}
                                    onClick={handleStopRecording}
                                    className="h-6 flex items-center gap-1 pl-2 pr-2.5 rounded-full bg-red-500 hover:bg-red-600 text-white text-[11px] font-semibold active:scale-95 transition shadow-sm"
                                >
                                    <IoSquare size={8} />
                                    Stop
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                title={`Start recording (${kbd("record-toggle")})`}
                                onClick={onStartRecordingClick}
                                className="cursor-pointer ml-1.5 h-7 w-7 flex items-center justify-center rounded-full ring-2 ring-red-500/80 hover:ring-red-500 hover:bg-red-500/10 active:scale-90 transition-all duration-150 outline-none focus-visible:ring-blue-400"
                            >
                                <span className="h-3 w-3 rounded-full bg-red-500" />
                            </button>
                        )}
                    </div>
                    )}

                    <div className='flex justify-end pl-1'>
                    <button
                        type="button"
                        onClick={showDocker ? closeDocker : openDocker}
                        title={showDocker ? "Hide panel" : "Show panel"}
                        className={iconButtonClass()}
                    >
                        {showDocker ? <IoIosArrowDown /> : <IoIosArrowUp />}
                    </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

export default ActiveRecordingState
