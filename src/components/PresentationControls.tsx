// PresentationControls.tsx
//
// The operator's Live Studio console for Briefcast Present mode:
//   - Left: 1:1 program preview (with live Backdrop, Brand Kit watermark, Lower-Third, Pinned Quote,
//     and Live Speech-to-Text captions), quick on-air action pills, and Clean-Feed GPU Recorder.
//   - Right: 4-tab unclipped Studio Inspector (Sources, Look & Brand, Captions & Transcript, Output & Keys).
//   - Floating `PresentationLiveBar`: compact director pill on the main window while live.

import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
    IoAppsOutline,
    IoBookmarkOutline,
    IoChatbubbleEllipsesOutline,
    IoCheckmark,
    IoClose,
    IoColorPaletteOutline,
    IoCopyOutline,
    IoDesktopOutline,
    IoDownloadOutline,
    IoEye,
    IoEyeOffOutline,
    IoGridOutline,
    IoMicOutline,
    IoPause,
    IoPencilOutline,
    IoPhonePortraitOutline,
    IoPinOutline,
    IoPlay,
    IoRadioButtonOn,
    IoSparklesOutline,
    IoSquareOutline,
    IoStop,
    IoSwapHorizontalOutline,
    IoTabletLandscapeOutline,
    IoTextOutline,
    IoTrashOutline,
    IoTvOutline,
    IoVideocamOutline,
    IoVolumeHighOutline,
} from "react-icons/io5";
import PresentationStage from "./PresentationStage";
import { useCameraStreams } from "../hooks/useCameraStreams";
import { DICTATION_LANGUAGES } from "../hooks/useDocDictation";
import { PHONE_CAMERA_DEVICE, subscribePhoneCamera } from "../services/phoneCamera";
import { openPhonesHub } from "../services/phoneTransfer";
import { useActiveRecordingSession } from "../utils/activeRecordingCoordinator";
import { formatRecordingTimer } from "../utils/whiteboardRecording";
import {
    clearLiveDisplayRecordError,
    markLiveDisplayChapter,
    pauseLiveDisplayRecording,
    refreshLiveDisplayMics,
    resumeLiveDisplayRecording,
    setLiveDisplayFramerate,
    setLiveDisplayMic,
    setLiveDisplaySystemAudio,
    startLiveDisplayRecording,
    stopLiveDisplayRecording,
    useLiveDisplayRecorder,
} from "../services/presentationRecorder";
import {
    clearLiveTranscript,
    formatTranscriptPlainText,
    formatTranscriptSrt,
    getCurrentCaptionPacket,
    setLiveCaptionGrammarPolish,
    setLiveCaptionLanguage,
    toggleLiveCaptions,
    usePresentationTranscript,
} from "../services/presentationTranscript";
import {
    SCREEN_SHARE_SOURCE,
    applyPresentationAction,
    cameraDisplayName,
    getPresentationState,
    goLive,
    liveCamera,
    presentationActionForKey,
    setCameraCustomLabel,
    setPinnedQuote,
    startPresentation,
    startScreenShareSource,
    stopPresentation,
    stopScreenShareSource,
    subscribePresentation,
    subscribeScreenShare,
    syncPresentationCameraDevices,
    toggleCameraHidden,
    toggleCameraMirrored,
    updateCaptionsConfig,
    updateLowerThird,
    updatePresentation,
    visibleCameras,
    type CaptionDisplayStyle,
    type CaptionFontSize,
    type LowerThirdStyle,
    type PipCorner,
    type PipShape,
    type PipSize,
    type PresentationBackdrop,
    type PresentationLayout,
    type PresentationState,
    type PresentationTransition,
} from "../services/presentation";

interface MonitorInfo {
    id: string;
    name: string;
    width: number;
    height: number;
    is_primary: boolean;
}

export const usePresentation = () => {
    const [state, setState] = useState<PresentationState>(getPresentationState);
    useEffect(() => subscribePresentation(setState), []);
    return state;
};

let panelsOpen = 0;
const panelListeners = new Set<(open: boolean) => void>();
const setPanelOpen = (delta: number) => {
    panelsOpen += delta;
    panelListeners.forEach((l) => l(panelsOpen > 0));
};
const usePanelOpen = () => {
    const [open, setOpen] = useState(panelsOpen > 0);
    useEffect(() => {
        panelListeners.add(setOpen);
        return () => {
            panelListeners.delete(setOpen);
        };
    }, []);
    return open;
};

const usePresentationKeys = (enabled: boolean) => {
    useEffect(() => {
        if (!enabled) return;
        const onKey = (e: KeyboardEvent) => {
            const action = presentationActionForKey(e);
            if (action) {
                e.preventDefault();
                applyPresentationAction(action);
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [enabled]);
};

const LAYOUTS: { value: PresentationLayout; label: string; short: string; icon: React.ReactNode; key: string }[] = [
    { value: "grid", label: "Grid", short: "Grid", icon: <IoGridOutline size={14} />, key: "G" },
    { value: "spotlight", label: "Spotlight", short: "Spot", icon: <IoAppsOutline size={14} />, key: "S" },
    { value: "pip", label: "Picture-in-Picture", short: "PiP", icon: <IoCopyOutline size={14} />, key: "P" },
    { value: "side-by-side", label: "Side by side", short: "Split", icon: <IoTabletLandscapeOutline size={14} />, key: "B" },
    { value: "single", label: "One source", short: "Full", icon: <IoSquareOutline size={14} />, key: "O" },
];

const BACKDROPS: { value: PresentationBackdrop; label: string; swatch: string }[] = [
    { value: "studio-dark", label: "Studio", swatch: "linear-gradient(135deg,#0f172a,#1e293b)" },
    { value: "brand-gradient", label: "Brand", swatch: "linear-gradient(135deg,#2563eb,#0f172a,#f59e0b)" },
    { value: "midnight", label: "Midnight", swatch: "linear-gradient(135deg,#0b0b29,#312e81)" },
    { value: "aurora", label: "Aurora", swatch: "linear-gradient(135deg,#064e3b,#0c4a6e,#3b0764)" },
    { value: "black", label: "Black", swatch: "#000000" },
];

type StudioTab = "sources" | "look" | "captions" | "output";

const Kbd = ({ children }: { children: React.ReactNode }) => (
    <kbd className="inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 text-[10px] font-mono text-neutral-600 dark:text-neutral-300">
        {children}
    </kbd>
);

const Segmented = <T extends string>({
    value,
    options,
    onChange,
}: {
    value: T;
    options: { value: T; label: string; icon?: React.ReactNode; title?: string }[];
    onChange: (v: T) => void;
}) => (
    <div className="flex p-0.5 gap-0.5 rounded-xl bg-neutral-100 dark:bg-neutral-800">
        {options.map((o) => (
            <button
                key={o.value}
                type="button"
                title={o.title}
                onClick={() => onChange(o.value)}
                className={`flex-1 flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                    o.value === value
                        ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm"
                        : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
                }`}
            >
                {o.icon}
                <span className="truncate">{o.label}</span>
            </button>
        ))}
    </div>
);

const Section = ({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) => (
    <div>
        <div className="flex items-center justify-between mb-1.5">
            <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                {title}
            </h4>
            {hint}
        </div>
        {children}
    </div>
);

export const PresentationPanel = ({ connectedCameraDevices }: { connectedCameraDevices: string[] | null }) => {
    const state = usePresentation();
    const rec = useLiveDisplayRecorder();
    const transcript = usePresentationTranscript();
    const activeSession = useActiveRecordingSession();
    const externalRecording = activeSession && activeSession.owner !== "presentation" ? activeSession : null;

    const [tab, setTab] = useState<StudioTab>("sources");
    const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [renamingCam, setRenamingCam] = useState<string | null>(null);
    const [renameDraft, setRenameDraft] = useState("");
    const [customQuote, setCustomQuote] = useState("");
    const [copiedTranscript, setCopiedTranscript] = useState(false);

    useEffect(() => {
        void refreshLiveDisplayMics();
    }, []);

    const cameraKey = (connectedCameraDevices ?? []).join("|");
    useEffect(() => {
        syncPresentationCameraDevices(connectedCameraDevices ?? []);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cameraKey]);

    useEffect(() => {
        invoke<MonitorInfo[]>("get_monitors")
            .then(setMonitors)
            .catch((err) => console.error("Failed to load monitors:", err));
    }, []);

    usePresentationKeys(true);
    useEffect(() => {
        setPanelOpen(1);
        return () => setPanelOpen(-1);
    }, []);

    const shown = visibleCameras(state);
    const live = liveCamera(state);

    // Physical cameras only; Phone and Screen Share streams come from their own stores.
    const physicalShown = shown.filter((c) => c !== PHONE_CAMERA_DEVICE && c !== SCREEN_SHARE_SOURCE);
    const { streams, errors } = useCameraStreams(physicalShown, "hd");

    const [phoneStream, setPhoneStream] = useState<MediaStream | null>(null);
    const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
    useEffect(() => subscribePhoneCamera((st) => setPhoneStream(st.stream)), []);
    useEffect(() => subscribeScreenShare(setScreenStream), []);

    const allStreams: Record<string, MediaStream> = { ...streams };
    if (phoneStream) allStreams[PHONE_CAMERA_DEVICE] = phoneStream;
    if (screenStream) allStreams[SCREEN_SHARE_SOURCE] = screenStream;

    const captionPacket = getCurrentCaptionPacket();
    const monitorValue = state.monitorId && monitors.some((m) => m.id === state.monitorId) ? state.monitorId : "";
    const lastMonitor = monitors[monitors.length - 1];

    const pickMonitor = async (id: string) => {
        updatePresentation({ monitorId: id || null });
        if (state.active) {
            try {
                await startPresentation(id || null);
            } catch (err) {
                setError(String(err));
            }
        }
    };

    const handleToggleScreenShare = async () => {
        setError(null);
        if (state.screenActive) {
            stopScreenShareSource();
            return;
        }
        try {
            await startScreenShareSource();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            // User cancelling the OS share picker isn't an error worth scaring them with.
            if (!/cancel|abort|denied|permission/i.test(msg)) {
                setError(msg);
            }
        }
    };

    const handleCopyTranscript = async () => {
        const text = formatTranscriptPlainText(transcript.entries);
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            setCopiedTranscript(true);
            window.setTimeout(() => setCopiedTranscript(false), 1800);
        } catch (err) {
            setError(`Couldn't copy transcript: ${err}`);
        }
    };

    const handleExportSrt = async () => {
        const srt = formatTranscriptSrt(transcript.entries);
        if (!srt) return;
        const outputPath = await saveFileDialog({
            defaultPath: `Live_Transcript_${new Date().toISOString().slice(0, 10)}.srt`,
            filters: [{ name: "SubRip Subtitles", extensions: ["srt"] }],
        }).catch(() => null);
        if (!outputPath) return;
        try {
            await invoke<string>("export_doc", {
                docTitle: "Live Transcript",
                extension: "srt",
                content: srt,
                outputPath,
            });
        } catch (err) {
            setError(`Couldn't export .srt: ${err}`);
        }
    };

    const fillLowerThirdFromBrand = () => {
        updateLowerThird({
            name: state.brand.name || "Presenter",
            title: state.brand.tagline || "Live Session",
            enabled: true,
        });
    };

    const captionsRunning = transcript.phase === "listening" || transcript.phase === "starting";

    return (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] items-start">
            {/* LEFT: Live Program Monitor + Quick On-Air Pills + GPU Recorder */}
            <div className="space-y-3 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <h4 className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                            {state.active ? "On air now" : "Live Studio preview"}
                        </h4>
                        {state.active && (
                            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-500/12 text-red-600 dark:text-red-400 text-[11px] font-semibold">
                                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                                LIVE
                            </span>
                        )}
                        {captionsRunning && (
                            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-semibold">
                                <span
                                    className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${
                                        transcript.speaking ? "animate-ping" : ""
                                    }`}
                                />
                                CC Live
                            </span>
                        )}
                    </div>

                    {/* One-click quick broadcast pills */}
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => void handleToggleScreenShare()}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                                state.screenActive
                                    ? "bg-blue-600 text-white border-blue-600 hover:bg-blue-500"
                                    : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                            }`}
                        >
                            <IoDesktopOutline size={13} />
                            {state.screenActive ? "Stop Screen" : "+ Share Screen"}
                        </button>
                        <button
                            type="button"
                            onClick={() => updateLowerThird({ enabled: !state.lowerThird.enabled })}
                            title="Toggle Lower-Third title banner (T)"
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                                state.lowerThird.enabled
                                    ? "bg-blue-600 text-white border-blue-600"
                                    : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                            }`}
                        >
                            <IoTextOutline size={13} />
                            Lower-Third
                        </button>
                        <button
                            type="button"
                            onClick={() => toggleLiveCaptions()}
                            title="Start or stop offline live speech-to-text captions (C)"
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                                captionsRunning
                                    ? "bg-emerald-600 text-white border-emerald-600"
                                    : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                            }`}
                        >
                            <IoChatbubbleEllipsesOutline size={13} />
                            {transcript.phase === "starting" ? "Starting CC…" : captionsRunning ? "CC On" : "Live CC"}
                        </button>
                        {state.pinnedQuote && (
                            <button
                                type="button"
                                onClick={() => setPinnedQuote(null)}
                                title="Clear pinned quote from stage (Q)"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/25"
                            >
                                <IoClose size={12} />
                                Unpin Quote
                            </button>
                        )}
                    </div>
                </div>

                {/* 16:9 Live Program Monitor */}
                <div className="relative w-full aspect-video rounded-2xl overflow-hidden ring-1 ring-black/10 dark:ring-white/10 shadow-xl bg-black">
                    <PresentationStage
                        cameras={shown}
                        live={live}
                        layout={state.layout}
                        fit={state.fit}
                        showNames={state.showNames}
                        streams={allStreams}
                        errors={errors}
                        compact
                        onPick={(c) => goLive(c)}
                        backdrop={state.backdrop}
                        transition={state.transition}
                        mirroredCameras={state.mirroredCameras}
                        customLabels={state.customLabels}
                        screenLabel={state.screenLabel}
                        pipCorner={state.pipCorner}
                        pipShape={state.pipShape}
                        pipSize={state.pipSize}
                        brand={state.brand}
                        brandWatermark={state.brandWatermark}
                        lowerThird={state.lowerThird}
                        pinnedQuote={state.pinnedQuote}
                        captions={state.captions}
                        captionPacket={captionPacket}
                    />
                </div>

                {error && <p className="text-xs text-red-500">{error}</p>}
                {transcript.message && (
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200/70 dark:border-blue-800/50 text-xs text-blue-700 dark:text-blue-300">
                        <IoSparklesOutline size={13} className="shrink-0" />
                        <span>{transcript.message}</span>
                    </div>
                )}
                {rec.error && (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-600 dark:text-red-300">
                        <span>{rec.error}</span>
                        <button
                            type="button"
                            onClick={clearLiveDisplayRecordError}
                            className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10"
                        >
                            <IoClose size={14} />
                        </button>
                    </div>
                )}

                {/* Clean-feed GPU recorder card */}
                <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/80 dark:bg-neutral-900/70 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <IoRadioButtonOn
                                size={15}
                                className={rec.status === "recording" ? "text-red-500 animate-pulse" : "text-red-500/80"}
                            />
                            <span className="text-xs font-semibold text-neutral-800 dark:text-neutral-100">
                                Record live program feed
                            </span>
                        </div>
                        {(rec.status === "recording" || rec.status === "paused") && (
                            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-500/15 text-red-600 dark:text-red-300 text-[11px] font-semibold tabular-nums">
                                <span
                                    className={`w-1.5 h-1.5 rounded-full ${
                                        rec.status === "paused" ? "bg-amber-400" : "bg-red-500 animate-pulse"
                                    }`}
                                />
                                {rec.status === "paused" ? "PAUSED" : "REC"} {formatRecordingTimer(rec.elapsedMs)}
                                {rec.chapterCount > 0 && <span className="opacity-70">· {rec.chapterCount} ch</span>}
                            </span>
                        )}
                    </div>

                    {rec.status === "idle" || rec.status === "starting" ? (
                        <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_auto] items-center">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
                                    <IoMicOutline size={14} className="text-neutral-500 shrink-0" />
                                    <select
                                        value={rec.selectedMic}
                                        disabled={rec.status === "starting"}
                                        onChange={(e) => setLiveDisplayMic(e.target.value)}
                                        className="flex-1 min-w-0 px-2 py-1.5 rounded-lg text-xs bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700"
                                    >
                                        <option value="">Silent (no mic)</option>
                                        {rec.micDevices.map((m) => (
                                            <option key={m} value={m}>
                                                {m}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <label className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300 cursor-pointer whitespace-nowrap">
                                    <input
                                        type="checkbox"
                                        checked={rec.includeSystemAudio}
                                        disabled={rec.status === "starting"}
                                        onChange={(e) => setLiveDisplaySystemAudio(e.target.checked)}
                                        className="accent-red-500"
                                    />
                                    <IoVolumeHighOutline size={13} className="opacity-75" />
                                    System audio
                                </label>
                                <div className="flex p-0.5 rounded-lg bg-neutral-200/70 dark:bg-neutral-800 text-[11px] font-medium">
                                    {([30, 60] as const).map((fps) => (
                                        <button
                                            key={fps}
                                            type="button"
                                            disabled={rec.status === "starting"}
                                            onClick={() => setLiveDisplayFramerate(fps)}
                                            className={`px-2 py-0.5 rounded-md transition-colors ${
                                                rec.framerate === fps
                                                    ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-xs"
                                                    : "text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200"
                                            }`}
                                        >
                                            {fps} fps
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {externalRecording ? (
                                <button
                                    type="button"
                                    onClick={() => void externalRecording.stop()}
                                    className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap"
                                >
                                    <IoStop size={12} />
                                    Stop active recording
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    disabled={rec.status === "starting" || state.cameras.length === 0}
                                    onClick={() => void startLiveDisplayRecording()}
                                    title="Record the clean fullscreen program feed directly on the GPU — camera cuts auto-create chapters and live captions auto-save .srt"
                                    className="flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-45 transition-colors"
                                >
                                    <IoRadioButtonOn size={13} />
                                    {rec.status === "starting"
                                        ? "Starting…"
                                        : state.active
                                        ? "Record live feed"
                                        : "Go live & record"}
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs text-neutral-500 dark:text-neutral-400">
                                Recording at {rec.framerate} fps — source cuts auto-create chapters
                                {captionsRunning ? " & live captions save .srt." : "."}
                            </span>
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={rec.status === "stopping"}
                                    onClick={() => markLiveDisplayChapter()}
                                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                                >
                                    <IoBookmarkOutline size={13} />
                                    Mark
                                </button>
                                <button
                                    type="button"
                                    disabled={rec.status === "stopping"}
                                    onClick={() =>
                                        void (rec.status === "paused"
                                            ? resumeLiveDisplayRecording()
                                            : pauseLiveDisplayRecording())
                                    }
                                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                                >
                                    {rec.status === "paused" ? <IoPlay size={12} /> : <IoPause size={12} />}
                                    {rec.status === "paused" ? "Resume" : "Pause"}
                                </button>
                                <button
                                    type="button"
                                    disabled={rec.status === "stopping"}
                                    onClick={() => void stopLiveDisplayRecording()}
                                    className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold disabled:opacity-50"
                                >
                                    <IoStop size={12} />
                                    {rec.status === "stopping" ? "Saving…" : "Stop"}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* RIGHT: Tabbed Broadcast Studio Inspector (clean, unclipped, zero scroll traps) */}
            <div className="rounded-2xl border border-neutral-200/80 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/50 overflow-hidden flex flex-col">
                <div className="grid grid-cols-4 p-1 gap-1 border-b border-neutral-200/80 dark:border-neutral-800 bg-white/80 dark:bg-neutral-900">
                    {(
                        [
                            { id: "sources", label: "Sources", icon: <IoVideocamOutline size={13} /> },
                            { id: "look", label: "Look", icon: <IoColorPaletteOutline size={13} /> },
                            { id: "captions", label: "Captions", icon: <IoChatbubbleEllipsesOutline size={13} /> },
                            { id: "output", label: "Output", icon: <IoTvOutline size={13} /> },
                        ] as { id: StudioTab; label: string; icon: React.ReactNode }[]
                    ).map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => setTab(t.id)}
                            className={`flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-xl text-[11px] font-semibold transition-all ${
                                tab === t.id
                                    ? "bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 shadow-xs"
                                    : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white"
                            }`}
                        >
                            {t.icon}
                            <span>{t.label}</span>
                        </button>
                    ))}
                </div>

                <div className="p-3.5 space-y-4">
                    {/* TAB 1: SOURCES & LAYOUTS */}
                    {tab === "sources" && (
                        <>
                            <Section
                                title="Sources"
                                hint={
                                    state.cameras.length > 1 && (
                                        <button
                                            type="button"
                                            onClick={() => applyPresentationAction({ type: "all" })}
                                            className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                                            title="Show all connected sources in Grid (0)"
                                        >
                                            Show all
                                        </button>
                                    )
                                }
                            >
                                <div className="space-y-1.5">
                                    {state.cameras.length === 0 ? (
                                        <p className="text-xs text-neutral-500">
                                            No cameras detected. Share your screen or plug in a webcam.
                                        </p>
                                    ) : (
                                        state.cameras.map((camera, i) => {
                                            const isPhone = camera === PHONE_CAMERA_DEVICE;
                                            const isScreen = camera === SCREEN_SHARE_SOURCE;
                                            const phoneOffline = isPhone && !state.phoneConnected;
                                            const isShown = shown.includes(camera);
                                            const onAir = camera === live && state.layout !== "grid" && isShown;
                                            const mirrored = state.mirroredCameras.includes(camera);
                                            const displayLabel = cameraDisplayName(
                                                camera,
                                                state.customLabels,
                                                state.screenLabel
                                            );

                                            return (
                                                <div
                                                    key={camera}
                                                    className={`flex items-center gap-1.5 p-1.5 pl-2 rounded-xl border transition-colors ${
                                                        onAir
                                                            ? "border-red-500/50 bg-red-50 dark:bg-red-500/10"
                                                            : isShown
                                                            ? "border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900"
                                                            : "border-dashed border-neutral-200 dark:border-neutral-800 bg-transparent opacity-65"
                                                    }`}
                                                >
                                                    {i < 9 ? <Kbd>{i + 1}</Kbd> : <span className="w-5" />}

                                                    {renamingCam === camera ? (
                                                        <input
                                                            type="text"
                                                            autoFocus
                                                            value={renameDraft}
                                                            onChange={(e) => setRenameDraft(e.target.value)}
                                                            onBlur={() => {
                                                                setCameraCustomLabel(camera, renameDraft);
                                                                setRenamingCam(null);
                                                            }}
                                                            onKeyDown={(e) => {
                                                                if (e.key === "Enter") {
                                                                    setCameraCustomLabel(camera, renameDraft);
                                                                    setRenamingCam(null);
                                                                } else if (e.key === "Escape") {
                                                                    setRenamingCam(null);
                                                                }
                                                            }}
                                                            className="flex-1 min-w-0 px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-xs outline-none ring-1 ring-blue-500"
                                                        />
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            disabled={phoneOffline}
                                                            onClick={() =>
                                                                applyPresentationAction({ type: "cut", index: i + 1 })
                                                            }
                                                            className="flex-1 min-w-0 text-left disabled:cursor-default"
                                                            title={
                                                                phoneOffline
                                                                    ? "Phone camera is auto-hidden until paired"
                                                                    : `Cut to ${displayLabel}${i < 9 ? ` (${i + 1})` : ""}`
                                                            }
                                                        >
                                                            <div className="text-xs font-medium truncate flex items-center gap-1">
                                                                {isScreen && (
                                                                    <IoDesktopOutline
                                                                        size={12}
                                                                        className="text-blue-500 shrink-0"
                                                                    />
                                                                )}
                                                                {isPhone && (
                                                                    <IoPhonePortraitOutline
                                                                        size={12}
                                                                        className="text-indigo-500 shrink-0"
                                                                    />
                                                                )}
                                                                <span className="truncate">{displayLabel}</span>
                                                            </div>
                                                            {phoneOffline && (
                                                                <span className="block text-[10px] text-neutral-400">
                                                                    Offline — auto-hidden on stage
                                                                </span>
                                                            )}
                                                        </button>
                                                    )}

                                                    {onAir && (
                                                        <span className="text-[9.5px] font-bold text-red-600 dark:text-red-400 px-1">
                                                            LIVE
                                                        </span>
                                                    )}

                                                    {phoneOffline ? (
                                                        <button
                                                            type="button"
                                                            onClick={() => openPhonesHub()}
                                                            className="px-2 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[10.5px] font-medium whitespace-nowrap"
                                                        >
                                                            Connect QR
                                                        </button>
                                                    ) : (
                                                        <div className="flex items-center gap-0.5">
                                                            <button
                                                                type="button"
                                                                title="Rename source label"
                                                                onClick={() => {
                                                                    setRenamingCam(camera);
                                                                    setRenameDraft(displayLabel);
                                                                }}
                                                                className="w-7 h-7 flex items-center justify-center rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                                                            >
                                                                <IoPencilOutline size={13} />
                                                            </button>
                                                            {!isScreen && (
                                                                <button
                                                                    type="button"
                                                                    title={mirrored ? "Unmirror camera" : "Mirror camera horizontally"}
                                                                    onClick={() => toggleCameraMirrored(camera)}
                                                                    className={`w-7 h-7 flex items-center justify-center rounded-lg transition-colors ${
                                                                        mirrored
                                                                            ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
                                                                            : "text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                                                                    }`}
                                                                >
                                                                    <IoSwapHorizontalOutline size={14} />
                                                                </button>
                                                            )}
                                                            {isScreen ? (
                                                                <button
                                                                    type="button"
                                                                    title="Stop screen share"
                                                                    onClick={() => stopScreenShareSource()}
                                                                    className="w-7 h-7 flex items-center justify-center rounded-lg text-red-500 hover:bg-red-500/10"
                                                                >
                                                                    <IoClose size={15} />
                                                                </button>
                                                            ) : (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => toggleCameraHidden(camera)}
                                                                    className={`w-7 h-7 flex items-center justify-center rounded-lg ${
                                                                        isShown
                                                                            ? "text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                                                                            : "text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                                                                    }`}
                                                                    title={`${isShown ? "Hide from" : "Show on"} stage${
                                                                        i < 9 ? ` (Shift+${i + 1})` : ""
                                                                    }`}
                                                                >
                                                                    {isShown ? (
                                                                        <IoEye size={15} />
                                                                    ) : (
                                                                        <IoEyeOffOutline size={15} />
                                                                    )}
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </Section>

                            <Section title="Stage Layout">
                                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl bg-neutral-100 dark:bg-neutral-800">
                                    {LAYOUTS.map((l) => (
                                        <button
                                            key={l.value}
                                            type="button"
                                            title={`${l.label} (${l.key})`}
                                            onClick={() => updatePresentation({ layout: l.value })}
                                            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-lg text-[10px] font-medium transition-all ${
                                                state.layout === l.value
                                                    ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-white shadow-sm"
                                                    : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
                                            }`}
                                        >
                                            {l.icon}
                                            <span>{l.short}</span>
                                        </button>
                                    ))}
                                </div>
                            </Section>

                            {state.layout === "pip" && (
                                <Section title="Picture-in-Picture Framing">
                                    <div className="space-y-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 p-2.5">
                                        <div className="grid grid-cols-4 gap-1">
                                            {(
                                                [
                                                    { id: "top-left", label: "Top L" },
                                                    { id: "top-right", label: "Top R" },
                                                    { id: "bottom-left", label: "Bot L" },
                                                    { id: "bottom-right", label: "Bot R" },
                                                ] as { id: PipCorner; label: string }[]
                                            ).map((c) => (
                                                <button
                                                    key={c.id}
                                                    type="button"
                                                    onClick={() => updatePresentation({ pipCorner: c.id })}
                                                    className={`py-1 rounded-lg text-[10.5px] font-medium transition-colors ${
                                                        state.pipCorner === c.id
                                                            ? "bg-blue-600 text-white"
                                                            : "bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300"
                                                    }`}
                                                >
                                                    {c.label}
                                                </button>
                                            ))}
                                        </div>
                                        <div className="grid grid-cols-2 gap-2">
                                            <Segmented<PipShape>
                                                value={state.pipShape}
                                                options={[
                                                    { value: "rounded", label: "Rounded" },
                                                    { value: "circle", label: "Circle" },
                                                ]}
                                                onChange={(pipShape) => updatePresentation({ pipShape })}
                                            />
                                            <Segmented<PipSize>
                                                value={state.pipSize}
                                                options={[
                                                    { value: "sm", label: "S" },
                                                    { value: "md", label: "M" },
                                                    { value: "lg", label: "L" },
                                                ]}
                                                onChange={(pipSize) => updatePresentation({ pipSize })}
                                            />
                                        </div>
                                    </div>
                                </Section>
                            )}
                        </>
                    )}

                    {/* TAB 2: STUDIO LOOK, BRAND KIT & OVERLAYS */}
                    {tab === "look" && (
                        <>
                            <Section title="Studio Backdrop">
                                <div className="grid grid-cols-5 gap-1.5">
                                    {BACKDROPS.map((b) => (
                                        <button
                                            key={b.value}
                                            type="button"
                                            onClick={() => updatePresentation({ backdrop: b.value })}
                                            className={`flex flex-col items-center gap-1 p-1 rounded-xl border transition-all ${
                                                state.backdrop === b.value
                                                    ? "border-blue-500 ring-2 ring-blue-500/20 bg-white dark:bg-neutral-800"
                                                    : "border-neutral-200 dark:border-neutral-800 hover:border-neutral-300"
                                            }`}
                                        >
                                            <span
                                                className="w-full h-6 rounded-lg border border-black/15"
                                                style={{
                                                    background:
                                                        b.value === "brand-gradient"
                                                            ? `linear-gradient(135deg,${state.brand.primaryColor},${state.brand.secondaryColor},${state.brand.accentColor})`
                                                            : b.swatch,
                                                }}
                                            />
                                            <span className="text-[10px] font-medium">{b.label}</span>
                                        </button>
                                    ))}
                                </div>
                            </Section>

                            <Section title="Cut Transition & Picture">
                                <div className="space-y-2">
                                    <Segmented<PresentationTransition>
                                        value={state.transition}
                                        options={[
                                            { value: "fade", label: "Smooth Fade" },
                                            { value: "slide", label: "Slide" },
                                            { value: "cut", label: "Instant Cut" },
                                        ]}
                                        onChange={(transition) => updatePresentation({ transition })}
                                    />
                                    <Segmented
                                        value={state.fit}
                                        options={[
                                            { value: "fill", label: "Fill tile" },
                                            { value: "fit", label: "Whole picture" },
                                        ]}
                                        onChange={(fit) => updatePresentation({ fit })}
                                    />
                                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                                        <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-xs cursor-pointer">
                                            <span>Source labels</span>
                                            <input
                                                type="checkbox"
                                                checked={state.showNames}
                                                onChange={(e) => updatePresentation({ showNames: e.target.checked })}
                                                className="accent-blue-500"
                                            />
                                        </label>
                                        <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-xs cursor-pointer">
                                            <span>Brand logo</span>
                                            <input
                                                type="checkbox"
                                                checked={state.brandWatermark}
                                                onChange={(e) =>
                                                    updatePresentation({ brandWatermark: e.target.checked })
                                                }
                                                className="accent-blue-500"
                                            />
                                        </label>
                                    </div>
                                </div>
                            </Section>

                            <Section
                                title="Lower-Third Banner"
                                hint={
                                    <button
                                        type="button"
                                        onClick={fillLowerThirdFromBrand}
                                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                                    >
                                        Use Brand Kit
                                    </button>
                                }
                            >
                                <div className="space-y-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 p-2.5">
                                    <label className="flex items-center justify-between text-xs font-medium cursor-pointer">
                                        <span>Show on stage (T)</span>
                                        <input
                                            type="checkbox"
                                            checked={state.lowerThird.enabled}
                                            onChange={(e) => updateLowerThird({ enabled: e.target.checked })}
                                            className="accent-blue-500"
                                        />
                                    </label>
                                    <input
                                        type="text"
                                        value={state.lowerThird.name}
                                        onChange={(e) => updateLowerThird({ name: e.target.value })}
                                        placeholder="Speaker name (e.g. Dr. Temidayo Oyewo)"
                                        className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 outline-none focus:border-blue-500"
                                    />
                                    <input
                                        type="text"
                                        value={state.lowerThird.title}
                                        onChange={(e) => updateLowerThird({ title: e.target.value })}
                                        placeholder="Subtitle / topic / handle"
                                        className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 outline-none focus:border-blue-500"
                                    />
                                    <Segmented<LowerThirdStyle>
                                        value={state.lowerThird.style}
                                        options={[
                                            { value: "glass", label: "Glass" },
                                            { value: "brand", label: "Brand" },
                                            { value: "minimal", label: "Minimal" },
                                        ]}
                                        onChange={(style) => updateLowerThird({ style })}
                                    />
                                </div>
                            </Section>

                            <Section title="Pin Spotlight Quote to Stage">
                                <div className="flex gap-1.5">
                                    <input
                                        type="text"
                                        value={customQuote}
                                        onChange={(e) => setCustomQuote(e.target.value)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter" && customQuote.trim()) {
                                                setPinnedQuote({
                                                    text: customQuote.trim(),
                                                    author: state.lowerThird.name || state.brand.name || undefined,
                                                });
                                            }
                                        }}
                                        placeholder="Type a key takeaway, scripture, or URL…"
                                        className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 outline-none focus:border-blue-500"
                                    />
                                    <button
                                        type="button"
                                        disabled={!customQuote.trim()}
                                        onClick={() =>
                                            setPinnedQuote({
                                                text: customQuote.trim(),
                                                author: state.lowerThird.name || state.brand.name || undefined,
                                            })
                                        }
                                        className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-neutral-950 text-xs font-semibold disabled:opacity-40"
                                    >
                                        Pin
                                    </button>
                                </div>
                            </Section>
                        </>
                    )}

                    {/* TAB 3: LIVE SPEECH-TO-TEXT CAPTIONS & TRANSCRIPT */}
                    {tab === "captions" && (
                        <>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => toggleLiveCaptions()}
                                    className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold transition-colors ${
                                        captionsRunning
                                            ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                                            : "bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90"
                                    }`}
                                >
                                    <IoMicOutline size={15} className={transcript.speaking ? "animate-pulse" : ""} />
                                    {transcript.phase === "starting"
                                        ? "Starting speech engine…"
                                        : captionsRunning
                                        ? "Stop Live Captions"
                                        : "Start Offline Live Captions"}
                                </button>
                                <select
                                    value={transcript.language}
                                    onChange={(e) => setLiveCaptionLanguage(e.target.value)}
                                    title="Speech recognition language"
                                    className="w-[104px] py-2 px-2 rounded-xl text-xs bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700"
                                >
                                    {DICTATION_LANGUAGES.map((l) => (
                                        <option key={l.code} value={l.code}>
                                            {l.code === "auto" ? "Auto" : l.label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <Section title="Broadcast Caption Look">
                                <div className="space-y-2">
                                    <Segmented<CaptionDisplayStyle>
                                        value={state.captions.style}
                                        options={[
                                            { value: "cinema", label: "Cinema Glass" },
                                            { value: "ribbon", label: "Ribbon" },
                                            { value: "rail", label: "Side Rail" },
                                        ]}
                                        onChange={(style) => updateCaptionsConfig({ style })}
                                    />
                                    <div className="grid grid-cols-2 gap-2">
                                        <Segmented<CaptionFontSize>
                                            value={state.captions.fontSize}
                                            options={[
                                                { value: "sm", label: "S" },
                                                { value: "md", label: "M" },
                                                { value: "lg", label: "L" },
                                            ]}
                                            onChange={(fontSize) => updateCaptionsConfig({ fontSize })}
                                        />
                                        <Segmented
                                            value={state.captions.position}
                                            options={[
                                                { value: "bottom", label: "Bottom" },
                                                { value: "top", label: "Top" },
                                            ]}
                                            onChange={(position) => updateCaptionsConfig({ position })}
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        <label className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-[11px] cursor-pointer">
                                            <span>Grammar polish</span>
                                            <input
                                                type="checkbox"
                                                checked={transcript.grammarPolish}
                                                onChange={(e) => setLiveCaptionGrammarPolish(e.target.checked)}
                                                className="accent-emerald-500"
                                            />
                                        </label>
                                        <label className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 text-[11px] cursor-pointer">
                                            <span>Speaker tag</span>
                                            <input
                                                type="checkbox"
                                                checked={state.captions.showSpeaker}
                                                onChange={(e) =>
                                                    updateCaptionsConfig({ showSpeaker: e.target.checked })
                                                }
                                                className="accent-emerald-500"
                                            />
                                        </label>
                                    </div>
                                </div>
                            </Section>

                            <Section
                                title={`Live Transcript (${transcript.entries.length})`}
                                hint={
                                    transcript.entries.length > 0 && (
                                        <div className="flex items-center gap-1">
                                            <button
                                                type="button"
                                                onClick={() => void handleCopyTranscript()}
                                                title="Copy full timestamped transcript"
                                                className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-800 text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
                                            >
                                                {copiedTranscript ? (
                                                    <IoCheckmark size={13} className="text-emerald-500" />
                                                ) : (
                                                    <IoCopyOutline size={13} />
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void handleExportSrt()}
                                                title="Download as .srt subtitles"
                                                className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-800 text-neutral-500 hover:text-neutral-900 dark:hover:text-white"
                                            >
                                                <IoDownloadOutline size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => clearLiveTranscript()}
                                                title="Clear transcript"
                                                className="p-1 rounded hover:bg-neutral-200/70 dark:hover:bg-neutral-800 text-neutral-500 hover:text-red-500"
                                            >
                                                <IoTrashOutline size={13} />
                                            </button>
                                        </div>
                                    )
                                }
                            >
                                <div className="rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 max-h-48 overflow-y-auto divide-y divide-neutral-100 dark:divide-neutral-800/80">
                                    {transcript.entries.length === 0 && !transcript.interim ? (
                                        <p className="p-3 text-[11px] text-neutral-400 leading-relaxed">
                                            Start Live Captions and speak — lines appear smoothly on stage and log here. Click{" "}
                                            <strong>Pin</strong> on any line to spotlight it as a quote card on screen.
                                        </p>
                                    ) : (
                                        <>
                                            {transcript.entries
                                                .slice(-30)
                                                .reverse()
                                                .map((entry) => {
                                                    const isPinned = state.pinnedQuote?.text === entry.text;
                                                    return (
                                                        <div
                                                            key={entry.id}
                                                            className="flex items-start gap-2 px-2.5 py-2 text-[11.5px] group"
                                                        >
                                                            <span className="font-mono text-[10px] text-neutral-400 pt-0.5 shrink-0">
                                                                {entry.timeLabel}
                                                            </span>
                                                            <span className="flex-1 min-w-0 text-neutral-800 dark:text-neutral-200 leading-snug">
                                                                {entry.text}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                title={
                                                                    isPinned
                                                                        ? "Unpin quote from stage"
                                                                        : "Spotlight this quote on the live stage"
                                                                }
                                                                onClick={() =>
                                                                    setPinnedQuote(
                                                                        isPinned
                                                                            ? null
                                                                            : {
                                                                                  text: entry.text,
                                                                                  author:
                                                                                      state.lowerThird.name ||
                                                                                      state.brand.name ||
                                                                                      undefined,
                                                                                  timestamp: entry.timeLabel,
                                                                              }
                                                                    )
                                                                }
                                                                className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium transition-colors ${
                                                                    isPinned
                                                                        ? "bg-amber-500 text-neutral-950"
                                                                        : "bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-amber-500/20 hover:text-amber-700 dark:hover:text-amber-300"
                                                                }`}
                                                            >
                                                                <IoPinOutline size={11} />
                                                                {isPinned ? "On Air" : "Pin"}
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            {transcript.interim && (
                                                <div className="px-2.5 py-2 text-[11.5px] italic text-emerald-700 dark:text-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20">
                                                    {transcript.interim}
                                                </div>
                                            )}
                                        </>
                                    )}
                                </div>
                            </Section>
                        </>
                    )}

                    {/* TAB 4: DISPLAY OUTPUT, PHONE DIRECTOR & SHORTCUTS */}
                    {tab === "output" && (
                        <>
                            <Section title="Display on">
                                <select
                                    value={monitorValue}
                                    onChange={(e) => pickMonitor(e.target.value)}
                                    className="w-full p-2 rounded-xl text-xs bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700"
                                >
                                    <option value="">
                                        Automatic
                                        {lastMonitor
                                            ? ` (${lastMonitor.name}${monitors.length > 1 ? ", external display" : ""})`
                                            : ""}
                                    </option>
                                    {monitors.map((m) => (
                                        <option key={m.id} value={m.id}>
                                            {m.name} — {m.width}×{m.height}
                                            {m.is_primary ? " (this screen)" : ""}
                                        </option>
                                    ))}
                                </select>
                                {monitors.length === 1 && (
                                    <p className="mt-1.5 text-[11px] text-neutral-500 leading-relaxed">
                                        Single display detected: move your mouse to the bottom of the live screen anytime
                                        to reveal the floating Director Bar, or press <strong>Esc</strong> to exit.
                                    </p>
                                )}
                            </Section>

                            <Section title="Wireless Phone Director">
                                <div className="rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 p-2.5 flex items-center justify-between gap-2">
                                    <p className="text-[11px] text-neutral-600 dark:text-neutral-300 leading-snug">
                                        Control camera cuts, layouts, Lower-Thirds, Live CC, and recording wirelessly from
                                        your phone.
                                    </p>
                                    <button
                                        type="button"
                                        onClick={() => openPhonesHub()}
                                        className="shrink-0 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold"
                                    >
                                        Pair Phone
                                    </button>
                                </div>
                            </Section>

                            <Section title="Studio Keyboard Shortcuts">
                                <div className="grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1.5 text-[11px] text-neutral-600 dark:text-neutral-400">
                                    <span>
                                        <Kbd>1</Kbd>–<Kbd>9</Kbd>
                                    </span>
                                    <span>Cut to source</span>
                                    <span>
                                        <Kbd>Shift</Kbd>+<Kbd>1</Kbd>–<Kbd>9</Kbd>
                                    </span>
                                    <span>Show / hide source</span>
                                    <span>
                                        <Kbd>G</Kbd> <Kbd>S</Kbd> <Kbd>P</Kbd> <Kbd>B</Kbd> <Kbd>O</Kbd>
                                    </span>
                                    <span>Grid, Spot, PiP, Split, Full</span>
                                    <span>
                                        <Kbd>T</Kbd> / <Kbd>C</Kbd> / <Kbd>Q</Kbd>
                                    </span>
                                    <span>Lower-Third, Live CC, Clear Quote</span>
                                    <span>
                                        <Kbd>Alt</Kbd>+<Kbd>Shift</Kbd>+…
                                    </span>
                                    <span>Global cuts from any app (1–9, 0, L)</span>
                                </div>
                            </Section>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export const startOrStopPresentation = async (active: boolean) => {
    if (active) await stopPresentation();
    else await startPresentation();
};

// Floating bar on the main window while the display is live and the modal is closed.
export const PresentationLiveBar = () => {
    const state = usePresentation();
    const rec = useLiveDisplayRecorder();
    const transcript = usePresentationTranscript();
    const activeSession = useActiveRecordingSession();
    const externalRecording = activeSession && activeSession.owner !== "presentation" ? activeSession : null;
    const panelOpen = usePanelOpen();
    usePresentationKeys(state.active && !panelOpen);
    useEffect(() => {
        if (state.active) void refreshLiveDisplayMics();
    }, [state.active]);
    if (!state.active || panelOpen) return null;

    const shown = visibleCameras(state);
    const live = liveCamera(state);
    const recActive = rec.status === "recording" || rec.status === "paused";
    const recBusy = rec.status === "starting" || rec.status === "stopping";
    const captionsOn = transcript.phase === "listening" || transcript.phase === "starting";

    return (
        <div className="fixed top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 max-w-[calc(100vw-32px)] p-1.5 pl-3 rounded-2xl border border-neutral-200 dark:border-neutral-700 bg-white/95 dark:bg-neutral-900/95 backdrop-blur shadow-xl">
            <span className="flex items-center gap-1.5 pr-2 mr-0.5 border-r border-neutral-200 dark:border-neutral-700 text-[11px] font-bold text-red-600 dark:text-red-400 whitespace-nowrap">
                <IoTvOutline size={15} />
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                LIVE
            </span>
            <div className="flex items-center gap-1 overflow-x-auto">
                {state.cameras
                    .filter((c) => c !== PHONE_CAMERA_DEVICE || state.phoneConnected)
                    .map((camera) => {
                        const i = state.cameras.indexOf(camera);
                        const isShown = shown.includes(camera);
                        const onAir = camera === live && state.layout !== "grid";
                        const label = cameraDisplayName(camera, state.customLabels, state.screenLabel);
                        return (
                            <button
                                key={camera}
                                type="button"
                                onClick={(e) =>
                                    e.shiftKey
                                        ? toggleCameraHidden(camera)
                                        : applyPresentationAction({ type: "cut", index: i + 1 })
                                }
                                title={`Cut to ${label}${i < 9 ? ` (${i + 1})` : ""} — Shift+click to show/hide`}
                                className={`flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium whitespace-nowrap max-w-[150px] transition-colors ${
                                    onAir
                                        ? "bg-red-600 text-white"
                                        : isShown
                                        ? "bg-neutral-100 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                                        : "text-neutral-400 line-through hover:bg-neutral-100 dark:hover:bg-neutral-800"
                                }`}
                            >
                                {i < 9 && <span className="opacity-60 font-mono">{i + 1}</span>}
                                <span className="truncate">{label}</span>
                            </button>
                        );
                    })}
            </div>
            <span className="w-px h-6 mx-0.5 bg-neutral-200 dark:bg-neutral-700" />
            {LAYOUTS.map((l) => (
                <button
                    key={l.value}
                    type="button"
                    onClick={() => updatePresentation({ layout: l.value })}
                    title={`${l.label} (${l.key})`}
                    className={`flex items-center justify-center w-8 h-8 rounded-lg ${
                        state.layout === l.value
                            ? "bg-neutral-900 dark:bg-white text-white dark:text-neutral-900"
                            : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    }`}
                >
                    {l.icon}
                </button>
            ))}
            <span className="w-px h-6 mx-0.5 bg-neutral-200 dark:bg-neutral-700" />
            <button
                type="button"
                onClick={() => updateLowerThird({ enabled: !state.lowerThird.enabled })}
                title="Toggle Lower-Third (T)"
                className={`flex items-center justify-center w-8 h-8 rounded-lg ${
                    state.lowerThird.enabled
                        ? "bg-blue-600 text-white"
                        : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                }`}
            >
                <IoTextOutline size={15} />
            </button>
            <button
                type="button"
                onClick={() => toggleLiveCaptions()}
                title="Toggle Live Captions (C)"
                className={`flex items-center justify-center w-8 h-8 rounded-lg ${
                    captionsOn
                        ? "bg-emerald-600 text-white"
                        : "text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                }`}
            >
                <IoChatbubbleEllipsesOutline size={15} />
            </button>
            <span className="w-px h-6 mx-0.5 bg-neutral-200 dark:bg-neutral-700" />
            {recActive ? (
                <div className="flex items-center gap-1">
                    <span
                        className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-red-500/15 border border-red-500/35 text-red-600 dark:text-red-300 text-xs font-semibold tabular-nums whitespace-nowrap"
                        title="Recording clean live display feed"
                    >
                        <span
                            className={`w-2 h-2 rounded-full ${
                                rec.status === "paused" ? "bg-amber-400" : "bg-red-500 animate-pulse"
                            }`}
                        />
                        {formatRecordingTimer(rec.elapsedMs)}
                    </span>
                    <button
                        type="button"
                        onClick={() => markLiveDisplayChapter()}
                        title="Add chapter marker at current timestamp"
                        className="flex items-center justify-center w-8 h-8 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    >
                        <IoBookmarkOutline size={14} />
                    </button>
                    <button
                        type="button"
                        onClick={() =>
                            void (rec.status === "paused"
                                ? resumeLiveDisplayRecording()
                                : pauseLiveDisplayRecording())
                        }
                        title={rec.status === "paused" ? "Resume recording" : "Pause recording"}
                        className="flex items-center justify-center w-8 h-8 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    >
                        {rec.status === "paused" ? <IoPlay size={13} /> : <IoPause size={13} />}
                    </button>
                    <button
                        type="button"
                        onClick={() => void stopLiveDisplayRecording()}
                        title="Stop recording (keeps live display running)"
                        className="flex items-center gap-1 h-8 px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap"
                    >
                        <IoStop size={11} />
                        Stop Rec
                    </button>
                </div>
            ) : externalRecording ? (
                <button
                    type="button"
                    onClick={() => void externalRecording.stop()}
                    title="Stop the active recording"
                    className="flex items-center gap-1 h-8 px-2.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold whitespace-nowrap"
                >
                    <IoStop size={11} />
                    Stop Rec
                </button>
            ) : (
                <button
                    type="button"
                    disabled={recBusy}
                    onClick={() => void startLiveDisplayRecording()}
                    title="Record clean live display feed on the GPU (camera cuts auto-create chapters)"
                    className="flex items-center gap-1 h-8 px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-45"
                >
                    <IoRadioButtonOn size={13} />
                    {rec.status === "starting" ? "Starting…" : rec.status === "stopping" ? "Saving…" : "Record"}
                </button>
            )}
            <button
                type="button"
                onClick={() => void stopPresentation()}
                title={recActive ? "Stop recording & end live display" : "Stop the live display"}
                className="flex items-center gap-1.5 h-8 px-3 rounded-lg bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-semibold whitespace-nowrap"
            >
                <IoStop size={11} />
                End Live
            </button>
        </div>
    );
};
