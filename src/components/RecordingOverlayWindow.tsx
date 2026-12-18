// RecordingOverlayWindow.tsx - This should be a separate component/page
import { useEffect, useRef, useState } from 'react'
import { IoBrushOutline, IoContractOutline, IoExpandOutline, IoFlagOutline, IoMic, IoMicOff, IoPause, IoPlay, IoRefreshOutline, IoScanSharp, IoShieldCheckmarkOutline, IoSquare, IoTrashOutline, IoVideocam, IoVolumeHighOutline } from 'react-icons/io5'
import { getCurrentWebviewWindow, WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { LogicalSize, PhysicalPosition } from '@tauri-apps/api/dpi';
import { listen, emit } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { message } from '@tauri-apps/plugin-dialog';
import { trackEvent } from "../utils/telemetry";
import type { RecordingStatus } from "../utils/recordingStatus";
import { loadSettings, SETTINGS_CHANGED_DOM_EVENT, type AppSettings } from "../utils/appSettings";
import { isPrivacyShieldArmed } from "../utils/privacyShield";
import type { BlurRegion } from "../hooks/useScreenBlur";
import { useShortcutDisplay } from "../hooks/useShortcuts";
const appWindow = getCurrentWebviewWindow()

// The window is sized to the pill it's showing (plus room for the shadow) rather than staying at
// the full bar's size when minimized - a transparent window still takes clicks across its whole
// rectangle, so a small pill in a big window blocked whatever was underneath it.
const MINI_SIZE = new LogicalSize(196, 52);

function computeFullPillSize(opts: {
    hasScreen: boolean;
    hasMic: boolean;
    canSwitchView: boolean;
    hasAudioBadge: boolean;
    confirming: boolean;
}): LogicalSize {
    let w = 446;
    if (opts.hasMic) w += 56;
    if (opts.hasScreen) w += 96;
    if (opts.canSwitchView) w += 36;
    if (opts.hasAudioBadge) w += 126;
    if (opts.confirming) w += 58;
    return new LogicalSize(w, 68);
}

// Which inputs this recording captures, as small icons - the same set in both sizes of the bar.
function SourceIcons({ recordType }: { recordType: string }) {
    const screen = ["sva", "sa", "s", "c"].includes(recordType);
    const camera = ["sva", "va", "v"].includes(recordType);
    const mic = ["sva", "sa", "va", "a"].includes(recordType);
    return (
        <span className="flex items-center gap-1.5 text-white/60">
            {screen && <IoScanSharp size={14} title="Screen" />}
            {camera && <IoVideocam size={14} title="Camera" />}
            {mic && <IoMic size={14} title="Microphone" />}
        </span>
    );
}

// The same, in words - shown for the first moments of a recording, so one started blind from
// Ctrl+Shift+R or the tray says what it's actually capturing.
function sourceLabel(recordType: string): string {
    const parts: string[] = [];
    if (["sva", "sa", "s", "c"].includes(recordType)) parts.push("screen");
    if (["sva", "va", "v"].includes(recordType)) parts.push("camera");
    if (["sva", "sa", "va", "a"].includes(recordType)) parts.push("mic");
    return parts.join(" + ");
}

// The live dot + timer. Red and pulsing while capturing, amber and still while paused, so the
// state reads from across the screen without having to look at the buttons.
function RecTimer({ time, paused, compact }: { time: string; paused: boolean; compact?: boolean }) {
    return (
        <span className="flex items-center gap-2 select-none">
            <span className="relative flex h-2.5 w-2.5">
                {!paused && <span className="absolute inset-0 rounded-full bg-red-500 opacity-50" />}
                <span className={`relative h-2.5 w-2.5 rounded-full ${paused ? "bg-amber-400" : "bg-red-500"}`} />
            </span>
            <span className={`font-mono tabular-nums ${compact ? "text-[13px]" : "text-[15px]"} font-semibold tracking-tight ${paused ? "text-amber-300" : "text-white"}`}>
                {time}
            </span>
        </span>
    );
}

const PILL_CLASS =
    "flex items-center rounded-full bg-neutral-900/95 ring-1 ring-white/15 shadow-[0_8px_24px_rgba(0,0,0,0.4)] text-white cursor-move select-none";
const ICON_BUTTON_CLASS =
    "h-8 w-8 shrink-0 flex items-center justify-center rounded-full transition active:scale-95";

const RecordingOverlayWindow = () => {
    // Only the pill should show: this window is transparent, but the app's global stylesheet gives
    // the root element a light background (App.css :root), which painted a grey box around it.
    // Capture exclusion (WDA_EXCLUDEFROMCAPTURE / NSWindowSharingNone) is applied once shown so
    // Windows never triggers its hidden-window DWM titlebar quirk at startup.
    useEffect(() => {
        document.documentElement.style.background = "transparent";
        document.body.style.background = "transparent";
    }, []);
    const [elapsedTime, setElapsedTime] = useState<number>(0);
    const [isMinimized, setIsMinimized] = useState<boolean>(false);
    const [recordType, setRecordType] = useState<string>("sva");
    const [isRecording, setIsRecording] = useState<boolean>(false);
    const [startTime, setStartTime] = useState<number | null>(null);
    // Pause/resume timing model - see Dashboard.tsx's own doc comment on these three fields for
    // the elapsed-time formula they feed into below. Kept in sync with the main window in both
    // directions: 'recording-state-update' carries it here whenever the main window's own pause
    // button changes it, and this window's own pause button below emits 'recording-pause-changed'
    // for the main window to pick back up, mirroring how stop already works both ways.
    const [isPaused, setIsPaused] = useState<boolean>(false);
    const [pauseStartedAt, setPauseStartedAt] = useState<number | null>(null);
    const [pausedAccumulatedMs, setPausedAccumulatedMs] = useState<number>(0);
    // Live capture diagnostics from the backend's ffmpeg `-progress` sidecar (Windows only for
    // now - see services/progress_watch.rs). fps/dropFrames are the two numbers that actually
    // tell a user their capture is struggling in real time, rather than only finding out once
    // they watch the finished file back.
    const [captureFps, setCaptureFps] = useState<number | null>(null);
    const [droppedFrames, setDroppedFrames] = useState<number>(0);
    // The screen capture died and is being restarted ('lost'), or just was ('recovered') - see
    // capture_watchdog.rs. The audio carries on throughout.
    // 'window-minimized': the window being recorded on its own is minimized, so its picture is
    // held until it's back ('window-restored' clears it).
    const [captureStatus, setCaptureStatus] = useState<'lost' | 'recovered' | 'window-minimized' | 'camera-lost' | null>(null);
    // Live screen<->camera view switching - only meaningful for "sva" recordings with
    // separate_webcam_capture on (see FormData's own doc comment, recording.rs), which is the one
    // combination that actually produces a second (camera) file to switch to. canSwitchView comes
    // from the main window (Dashboard.tsx) alongside every other recording-state-update field;
    // viewMode is purely local UI state - the backend only cares about the *events* (see
    // handleSwitchView below), not which mode is "current" at any given moment.
    const [canSwitchView, setCanSwitchView] = useState<boolean>(false);
    const [showSourceLabel, setShowSourceLabel] = useState<boolean>(false);
    const [viewMode, setViewMode] = useState<'screen' | 'camera'>('screen');
    const [annotationActive, setAnnotationActive] = useState<boolean>(false);
    const [annotationTool, setAnnotationTool] = useState<'ink' | 'blur'>('ink');
    const [blurCount, setBlurCount] = useState<number>(0);
    const [privacyShieldArmed, setPrivacyShieldArmed] = useState<boolean>(() => isPrivacyShieldArmed(loadSettings()));
    const [hideFromCapture, setHideFromCapture] = useState<boolean>(() => loadSettings().hideRecordingOverlayFromCapture);
    const [autoHideOverlay, setAutoHideOverlay] = useState<boolean>(() => loadSettings().autoHideRecordingOverlay);
    const [isHovered, setIsHovered] = useState<boolean>(false);
    const [systemAudioLabel, setSystemAudioLabel] = useState<string | null>(null);
    const [micMuted, setMicMuted] = useState<boolean>(false);
    const [micLevel, setMicLevel] = useState<number>(0);
    const [micSilentSecs, setMicSilentSecs] = useState<number>(0);
    const [markerCount, setMarkerCount] = useState<number>(0);
    const [markerFlash, setMarkerFlash] = useState<boolean>(false);
    const [confirmAction, setConfirmAction] = useState<'discard' | 'retake' | null>(null);
    const confirmTimerRef = useRef<number | null>(null);
    const markerFlashTimerRef = useRef<number | null>(null);
    const isPausingRef = useRef<boolean>(false);
    const micLastUpdateRef = useRef<number>(0);
    const micLastVisualRef = useRef<{ level: number; muted: boolean; silent: boolean }>({ level: 0, muted: false, silent: false });
    // Custom pointer drag (replaces `data-tauri-drag-region` / Win32 `WM_NCLBUTTONDOWN(HTCAPTION)`):
    // avoids Windows painting a classic gray GDI title bar behind the transparent pill while
    // `WDA_EXCLUDEFROMCAPTURE` is active, and never enters a modal OS move loop.
    const pillDragRef = useRef<{
        active: boolean;
        startScreenX: number;
        startScreenY: number;
        originX: number;
        originY: number;
        dpr: number;
        raf: number | null;
        pendingX: number;
        pendingY: number;
    }>({
        active: false,
        startScreenX: 0,
        startScreenY: 0,
        originX: 0,
        originY: 0,
        dpr: 1,
        raf: null,
        pendingX: 0,
        pendingY: 0,
    });

    const handlePillPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement | null)?.closest("button")) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const startScreenX = e.screenX;
        const startScreenY = e.screenY;
        const dpr = window.devicePixelRatio || 1;
        void appWindow.outerPosition().then((pos) => {
            const d = pillDragRef.current;
            d.active = true;
            d.startScreenX = startScreenX;
            d.startScreenY = startScreenY;
            d.originX = pos.x;
            d.originY = pos.y;
            d.dpr = dpr;
        }).catch(() => {});
    };

    const handlePillPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = pillDragRef.current;
        if (!d.active) return;
        d.pendingX = Math.round(d.originX + (e.screenX - d.startScreenX) * d.dpr);
        d.pendingY = Math.round(d.originY + (e.screenY - d.startScreenY) * d.dpr);
        if (d.raf === null) {
            d.raf = requestAnimationFrame(() => {
                d.raf = null;
                if (!d.active) return;
                void appWindow.setPosition(new PhysicalPosition(d.pendingX, d.pendingY)).catch(() => {});
            });
        }
    };

    const handlePillPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = pillDragRef.current;
        if (!d.active) return;
        d.active = false;
        if (d.raf !== null) {
            cancelAnimationFrame(d.raf);
            d.raf = null;
        }
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };
    const kbd = useShortcutDisplay();
    const hasScreen = ["sva", "sa", "s"].includes(recordType);
    const hasMic = ["sva", "sa", "va", "a"].includes(recordType);

    const formatTime = (seconds: number): string => {
        const mins = Math.floor(seconds / 60);
        const secs = seconds % 60;
        return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    };

    const toggleMinimize = () => {
        setIsMinimized(!isMinimized);
    };

    useEffect(() => {
        const size = isMinimized
            ? MINI_SIZE
            : computeFullPillSize({
                  hasScreen,
                  hasMic,
                  canSwitchView,
                  hasAudioBadge: hasScreen && Boolean(systemAudioLabel),
                  confirming: confirmAction !== null,
              });
        appWindow.setSize(size).catch((err) => console.error("Couldn't resize the recording bar:", err));
    }, [isMinimized, hasScreen, hasMic, systemAudioLabel, canSwitchView, confirmAction]);

    useEffect(() => {
        const onSettings = (e: Event) => {
            const next = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
            setPrivacyShieldArmed(isPrivacyShieldArmed(next));
            setHideFromCapture(next.hideRecordingOverlayFromCapture);
            setAutoHideOverlay(next.autoHideRecordingOverlay);
        };
        window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
        const unlistenMode = listen<{ active: boolean; tool?: 'ink' | 'blur' }>('annotation-mode-changed', (e) => {
            setAnnotationActive(e.payload.active);
            if (e.payload.tool) setAnnotationTool(e.payload.tool);
            else if (!e.payload.active) setAnnotationTool('ink');
        });
        const unlistenTool = listen<{ tool: 'ink' | 'blur' }>('annotation-tool-changed', (e) => {
            setAnnotationTool(e.payload.tool);
        });
        const unlistenBlur = listen<BlurRegion[]>('screen-blur-changed', (e) => {
            setBlurCount(e.payload.length);
        });
        invoke<BlurRegion[]>('screen_blur_list').then((list) => setBlurCount(list.length)).catch(() => {});
        return () => {
            window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
            unlistenMode.then((fn) => fn());
            unlistenTool.then((fn) => fn());
            unlistenBlur.then((fn) => fn());
        };
    }, []);

    const handleStopRecording = async () => {
        // Hidden immediately so a slow post-stop assembly never makes Stop feel ignored.
        setIsRecording(false);
        await appWindow.hide();

        // When the main window is alive, delegate Stop to it so any active Phone Camera
        // MediaRecorder flushes and finalizes cleanly before/alongside stop_recording, and the
        // active recording session lock is cleared. Fall back to calling stop_recording directly
        // if the main window is closed to tray or doesn't acknowledge promptly.
        try {
            const mainWin = await WebviewWindow.getByLabel('main');
            if (mainWin) {
                const acked = await new Promise<boolean>((resolve) => {
                    let settled = false;
                    let unlistenFn: (() => void) | undefined;
                    const done = (ok: boolean) => {
                        if (settled) return;
                        settled = true;
                        window.clearTimeout(timer);
                        unlistenFn?.();
                        resolve(ok);
                    };
                    const timer = window.setTimeout(() => done(false), 1500);
                    listen('recording-stop-ack', () => done(true))
                        .then((fn) => {
                            if (settled) {
                                fn();
                            } else {
                                unlistenFn = fn;
                                void emit('recording-stop-requested');
                            }
                        })
                        .catch(() => done(false));
                });
                if (acked) return;
            }
        } catch {
            // Fall through to direct backend stop below.
        }

        await emit('recording-stopped');
        try {
            await invoke("stop_recording");
            trackEvent("recording_finished", { durationSeconds: elapsedTime, stoppedFrom: "overlay" });
        } catch (error) {
            // Already stopped from the main window and still finishing - nothing to report.
            if (String(error).includes("No recording in progress")) return;
            console.error("Error stopping recording:", error);
            await message(String(error), { title: 'Recording failed', kind: 'error' });
        }
    };

    const stopRef = useRef<(() => Promise<void>) | null>(null);
    stopRef.current = handleStopRecording;

    const armConfirm = (kind: 'discard' | 'retake') => {
        if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current);
        setConfirmAction(kind);
        confirmTimerRef.current = window.setTimeout(() => {
            confirmTimerRef.current = null;
            setConfirmAction(null);
        }, 3500);
    };

    const handleDiscardOrRetake = async (retake: boolean) => {
        const expected = retake ? 'retake' : 'discard';
        if (confirmAction !== expected) {
            armConfirm(expected);
            return;
        }
        if (confirmTimerRef.current !== null) {
            window.clearTimeout(confirmTimerRef.current);
            confirmTimerRef.current = null;
        }
        setConfirmAction(null);
        setIsRecording(false);
        await appWindow.hide();

        const eventName = retake ? 'recording-retake-requested' : 'recording-discard-requested';
        try {
            const mainWin = await WebviewWindow.getByLabel('main');
            if (mainWin) {
                const acked = await new Promise<boolean>((resolve) => {
                    let settled = false;
                    let unlistenFn: (() => void) | undefined;
                    const done = (ok: boolean) => {
                        if (settled) return;
                        settled = true;
                        window.clearTimeout(timer);
                        unlistenFn?.();
                        resolve(ok);
                    };
                    const timer = window.setTimeout(() => done(false), 1500);
                    listen('recording-discard-ack', () => done(true))
                        .then((fn) => {
                            if (settled) fn();
                            else {
                                unlistenFn = fn;
                                void emit(eventName);
                            }
                        })
                        .catch(() => done(false));
                });
                if (acked) return;
            }
        } catch {
            // Fall through to direct backend discard below.
        }
        try {
            await invoke("discard_recording");
        } catch (err) {
            console.error("Failed to discard recording:", err);
        }
    };

    const handleToggleMicMute = async () => {
        const next = !micMuted;
        setMicMuted(next);
        try {
            await invoke<boolean>("set_recording_mic_muted", { muted: next });
        } catch (err) {
            console.error("Failed to toggle mic mute:", err);
            setMicMuted(!next);
        }
    };

    const handleAddMarker = async () => {
        try {
            await invoke("add_recording_marker", { label: null });
        } catch (err) {
            console.error("Failed to add recording marker:", err);
        }
    };

    const handlePauseRecording = async () => {
        if (isPausingRef.current) return;
        isPausingRef.current = true;
        try {
            await invoke("pause_recording");
            const now = Date.now();
            setIsPaused(true);
            setPauseStartedAt(now);
            await emit('recording-pause-changed', { isPaused: true, pauseStartedAt: now, pausedAccumulatedMs });
        } catch (error) {
            if (!String(error).includes("already paused")) {
                console.error("Error pausing recording:", error);
                await message(String(error), { title: 'Failed to pause recording', kind: 'error' });
            }
        } finally {
            isPausingRef.current = false;
        }
    };

    const handleResumeRecording = async () => {
        if (isPausingRef.current) return;
        isPausingRef.current = true;
        try {
            await invoke("resume_recording");
            const addedMs = pauseStartedAt ? Date.now() - pauseStartedAt : 0;
            const newAccumulatedMs = pausedAccumulatedMs + addedMs;
            setIsPaused(false);
            setPauseStartedAt(null);
            setPausedAccumulatedMs(newAccumulatedMs);
            await emit('recording-pause-changed', { isPaused: false, pauseStartedAt: null, pausedAccumulatedMs: newAccumulatedMs });
        } catch (error) {
            if (!String(error).includes("not paused")) {
                console.error("Error resuming recording:", error);
                await message(String(error), { title: 'Failed to resume recording', kind: 'error' });
            }
        } finally {
            isPausingRef.current = false;
        }
    };

    // This window's page can be reloaded mid-recording (renderer crash recovery, see
    // services/webview_recovery.rs) - take the timer and controls back from the backend rather
    // than waiting for a 'recording-state-update' that already came and went.
    useEffect(() => {
        invoke<RecordingStatus>("get_recording_status")
            .then(({ recording, clock }) => {
                if (!recording || !clock) return;
                setIsRecording(true);
                setRecordType(clock.recordType);
                setStartTime(clock.startedAt);
                setIsPaused(clock.pauseStartedAt !== null);
                setPauseStartedAt(clock.pauseStartedAt);
                setPausedAccumulatedMs(clock.pausedAccumulatedMs);
                setSystemAudioLabel(clock.systemAudioLabel ?? null);
                setCanSwitchView(Boolean(clock.canSwitchView));
            })
            .catch(() => {});
        invoke<boolean>("get_recording_mic_muted").then(setMicMuted).catch(() => {});
    }, []);

    // Listen for recording updates from main window
    useEffect(() => {
        const setupListeners = async () => {
            // Listen for recording state updates
            const unlistenRecordingState = await listen<{
                isRecording: boolean;
                recordType: string;
                startTime: number;
                isPaused?: boolean;
                pauseStartedAt?: number | null;
                pausedAccumulatedMs?: number;
                canSwitchView?: boolean;
                systemAudioLabel?: string | null;
            }>('recording-state-update', (event) => {
                setIsRecording(event.payload.isRecording);
                setRecordType(event.payload.recordType);
                setStartTime(event.payload.startTime);
                setIsPaused(event.payload.isPaused ?? false);
                setPauseStartedAt(event.payload.pauseStartedAt ?? null);
                setPausedAccumulatedMs(event.payload.pausedAccumulatedMs ?? 0);
                setCanSwitchView(event.payload.canSwitchView ?? false);
                setSystemAudioLabel(event.payload.systemAudioLabel ?? null);
            });

            const unlistenProgress = await listen<{
                frame?: number;
                fps?: number;
                bitrateKbps?: number;
                outTimeSecs?: number;
                dupFrames?: number;
                dropFrames?: number;
                speed?: number;
            }>('recording-progress', (event) => {
                const nextFps = event.payload.fps ?? null;
                const nextDrop = event.payload.dropFrames ?? 0;
                setCaptureFps((prev) => (prev === nextFps ? prev : nextFps));
                setDroppedFrames((prev) => (prev === nextDrop ? prev : nextDrop));
            });

            const unlistenCapture = await listen<'lost' | 'recovered' | 'window-minimized' | 'window-restored' | 'window-closed' | 'camera-lost'>(
                'recording-capture-status',
                (event) => {
                    // The recorded window is gone - nothing more of it can be recorded, so the
                    // recording ends there rather than carrying on with a frozen picture.
                    if (event.payload === 'window-closed') {
                        void stopRef.current?.();
                        return;
                    }
                    setCaptureStatus(event.payload === 'window-restored' ? null : event.payload);
                }
            );

            const unlistenMicLevel = await listen<{
                level: number;
                peak: number;
                muted: boolean;
                silentSecs: number;
            }>('recording-mic-level', (event) => {
                // Quantize to the 4 discrete visual bar levels and throttle to ~10Hz so mic audio
                // packets don't trigger 30+ wasted full React re-renders/sec on the shared WebView2
                // process while editing + recording + annotating simultaneously.
                const now = performance.now();
                const raw = event.payload.muted ? 0 : Math.min(1, event.payload.peak * 1.4);
                const quantized = raw >= 0.85 ? 0.95 : raw >= 0.68 ? 0.72 : raw >= 0.4 ? 0.45 : raw >= 0.18 ? 0.22 : 0;
                const silentWarn = (event.payload.silentSecs ?? 0) >= 4;
                const prev = micLastVisualRef.current;
                const changed =
                    prev.level !== quantized ||
                    prev.muted !== event.payload.muted ||
                    prev.silent !== silentWarn;
                if (!changed) return;
                if (prev.muted === event.payload.muted && now - micLastUpdateRef.current < 90) return;
                micLastUpdateRef.current = now;
                micLastVisualRef.current = { level: quantized, muted: event.payload.muted, silent: silentWarn };
                setMicLevel(quantized);
                setMicMuted(event.payload.muted);
                setMicSilentSecs(event.payload.silentSecs ?? 0);
            });

            const unlistenMicMute = await listen<{ muted: boolean }>('recording-mic-mute-changed', (event) => {
                setMicMuted(event.payload.muted);
                if (event.payload.muted) {
                    setMicLevel(0);
                    setMicSilentSecs(0);
                }
            });

            const unlistenMarker = await listen<{ count: number; elapsedSecs: number; label: string }>(
                'recording-marker-added',
                (event) => {
                    setMarkerCount(event.payload.count);
                    setMarkerFlash(true);
                    if (markerFlashTimerRef.current !== null) window.clearTimeout(markerFlashTimerRef.current);
                    markerFlashTimerRef.current = window.setTimeout(() => {
                        markerFlashTimerRef.current = null;
                        setMarkerFlash(false);
                    }, 700);
                }
            );

            return () => {
                unlistenRecordingState();
                unlistenProgress();
                unlistenCapture();
                unlistenMicLevel();
                unlistenMicMute();
                unlistenMarker();
            };
        };

        let cleanup: (() => void) | undefined;
        setupListeners().then(fn => {
            cleanup = fn;
        });

        return () => {
            if (cleanup) cleanup();
        };
    }, []);

    // Clear stale diagnostics from whatever recording just ended, rather than leaving last
    // session's fps/dropped-frame numbers on screen once a new (or no) recording starts.
    useEffect(() => {
        if (!isRecording) {
            setCaptureFps(null);
            setDroppedFrames(0);
            setCaptureStatus(null);
            setSystemAudioLabel(null);
            setMicMuted(false);
            setMicLevel(0);
            setMicSilentSecs(0);
            setMarkerCount(0);
            setConfirmAction(null);
        }
    }, [isRecording]);

    // "recovered" is news for a few seconds, not a lasting state.
    useEffect(() => {
        if (captureStatus !== 'recovered') return;
        const timer = setTimeout(() => setCaptureStatus(null), 6000);
        return () => clearTimeout(timer);
    }, [captureStatus]);

    // Every new recording starts on "screen" by construction (that's what recording_with_output_sva
    // actually captures as the main file's baked-in frame) - reset local UI state so a previous
    // recording's last-picked view doesn't carry over and look wrong from the very first frame.
    // Keyed on startTime (unique per recording) rather than isRecording, which wouldn't change
    // between two recordings started back to back without ever passing through "not recording".
    useEffect(() => {
        setViewMode('screen');
        setMarkerCount(0);
        setMicMuted(false);
        setMicSilentSecs(0);
        setConfirmAction(null);
    }, [startTime]);

    // Logs a screen<->camera switch to the backend's own in-memory timeline (written out as a
    // sidecar once the recording stops - see record_view_switch's own doc comment, recording.rs)
    // and flips the local button state immediately for responsive feedback, independent of
    // whether the backend call actually lands. elapsedSecs uses the exact same pause-aware formula
    // the timer above derives from (effectiveNow frozen at pauseStartedAt while paused) so a switch
    // logged mid-pause still lines up with what the displayed timer read at that moment.
    const handleSwitchView = async (mode: 'screen' | 'camera') => {
        if (mode === viewMode) return;
        // The main window owns the view (it also takes the Alt+Shift+V hotkey) and logs the cut;
        // this window just asks, and follows 'view-mode-changed' like every other control.
        setViewMode(mode);
        try {
            await emit('view-switch-requested', { mode });
        } catch (error) {
            console.error('Error requesting view switch:', error);
        }
    };

    useEffect(() => {
        const unlisten = listen<{ mode: 'screen' | 'camera' }>('view-mode-changed', (event) => {
            setViewMode(event.payload.mode);
        });
        return () => {
            unlisten.then((fn) => fn());
        };
    }, []);

    // Derive elapsed time from the shared start timestamp (see Dashboard.tsx /
    // ActiveRecordingState.tsx) so this window's timer can't drift apart from the main window's -
    // same pause-aware formula as ActiveRecordingState.tsx's own copy (see its doc comment).
    useEffect(() => {
        let interval: number | undefined;
        if (isRecording && startTime) {
            const tick = () => {
                const effectiveNow = isPaused && pauseStartedAt ? pauseStartedAt : Date.now();
                setElapsedTime(Math.floor((effectiveNow - startTime - pausedAccumulatedMs) / 1000));
            };
            tick();
            if (!isPaused) {
                interval = window.setInterval(tick, 1000);
            }
        } else {
            setElapsedTime(0);
        }
        return () => clearInterval(interval);
    }, [isRecording, startTime, isPaused, pauseStartedAt, pausedAccumulatedMs]);

    useEffect(() => {
        if (!isRecording) return;
        setShowSourceLabel(true);
        const timer = window.setTimeout(() => setShowSourceLabel(false), 4000);
        return () => window.clearTimeout(timer);
    }, [isRecording]);

    // Live-sync capture exclusion when the user toggles "Hide floating pill from recordings" in Settings.
    useEffect(() => {
        if (!isRecording) return;
        void invoke("set_recording_overlay_capture_excluded", { excluded: hideFromCapture }).catch(() => {});
    }, [isRecording, hideFromCapture]);

    // Optional "Auto-hide floating pill while recording": hides the pill 3s after recording starts
    // (or after the cursor leaves it) so the screen stays unobstructed. Ctrl+Shift+H brings it back.
    useEffect(() => {
        if (!isRecording || !autoHideOverlay || isHovered || confirmAction !== null) return;
        const timer = window.setTimeout(() => {
            void (async () => {
                if (!(await appWindow.isVisible().catch(() => false))) return;
                await invoke("set_recording_overlay_capture_excluded", { excluded: false }).catch(() => {});
                await appWindow.hide().catch(() => {});
            })();
        }, 3000);
        return () => window.clearTimeout(timer);
    }, [isRecording, autoHideOverlay, isHovered, confirmAction]);

    const pauseButton = (
        <button
            type="button"
            className={`${ICON_BUTTON_CLASS} bg-white/10 hover:bg-white/20 text-white`}
            onClick={isPaused ? handleResumeRecording : handlePauseRecording}
            title={isPaused ? `Resume recording (${kbd("record-pause-toggle")})` : `Pause recording (${kbd("record-pause-toggle")})`}
        >
            {isPaused ? <IoPlay size={15} className="ml-0.5" /> : <IoPause size={15} />}
        </button>
    );
    const stopButton = (
        <button
            type="button"
            className={`${ICON_BUTTON_CLASS} bg-red-500 hover:bg-red-600 text-white shadow-[0_0_0_3px_rgba(239,68,68,0.25)]`}
            onClick={handleStopRecording}
            title={`Stop recording (${kbd("record-toggle")})`}
        >
            <IoSquare size={11} />
        </button>
    );

    // Minimized: just the state, the time, and the one action that matters - stopping.
    if (isMinimized) {
        return (
            <div
                className="w-full h-full flex items-center justify-center p-1.5"
                onMouseEnter={() => setIsHovered(true)}
                onMouseLeave={() => setIsHovered(false)}
            >
                <div
                    className={`${PILL_CLASS} gap-2 h-10 pl-3.5 pr-1`}
                    onPointerDown={handlePillPointerDown}
                    onPointerMove={handlePillPointerMove}
                    onPointerUp={handlePillPointerUp}
                    onPointerCancel={handlePillPointerUp}
                >
                    <RecTimer time={formatTime(elapsedTime)} paused={isPaused} compact />
                    <div className="flex items-center gap-1">
                        <span className="scale-[0.85] flex">{stopButton}</span>
                        <button type="button" onClick={toggleMinimize} title="Expand" className={`${ICON_BUTTON_CLASS} h-7 w-7 text-white/60 hover:text-white hover:bg-white/10`}>
                            <IoExpandOutline size={14} />
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div
            className="w-full h-full flex items-center justify-center p-1.5"
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
        >
            <div
                className={`${PILL_CLASS} gap-3 h-[52px] pl-4 pr-1.5`}
                onPointerDown={handlePillPointerDown}
                onPointerMove={handlePillPointerMove}
                onPointerUp={handlePillPointerUp}
                onPointerCancel={handlePillPointerUp}
            >
                <div className="flex flex-col justify-center min-w-[64px]">
                    <RecTimer time={formatTime(elapsedTime)} paused={isPaused} />
                    <span className="pl-[18px] font-mono text-[10px] leading-tight text-white/45 select-none">
                        {isPaused ? (
                            <span className="text-amber-300/80">paused</span>
                        ) : captureStatus === 'lost' ? (
                            <span className="text-amber-300/90" title="The screen capture stopped and is being restarted - your audio is still recording">
                                reconnecting
                            </span>
                        ) : captureStatus === 'window-minimized' ? (
                            <span className="text-amber-300/90" title="The window you're recording is minimized - its picture holds until you bring it back. Your audio is still recording.">
                                window hidden
                            </span>
                        ) : captureStatus === 'camera-lost' ? (
                            <span className="text-amber-300/90" title="The separate webcam stream disconnected mid-recording — screen and audio are still recording.">
                                camera lost
                            </span>
                        ) : captureStatus === 'recovered' ? (
                            <span className="text-emerald-300/90" title="The screen capture was restarted - nothing recorded was lost">
                                recovered
                            </span>
                        ) : hasMic && !micMuted && !isPaused && micSilentSecs >= 6 ? (
                            <span className="text-amber-300 font-medium" title="Your microphone has been completely silent for over 6 seconds — check your mic mute switch or input device">
                                no mic signal
                            </span>
                        ) : showSourceLabel ? (
                            sourceLabel(recordType)
                        ) : droppedFrames > 0 ? (
                            <span className="text-amber-300/90" title="Frames dropped during capture - the encoder may be falling behind">
                                {droppedFrames} dropped
                            </span>
                        ) : captureFps !== null ? (
                            `${Math.round(captureFps)} fps`
                        ) : (
                            "recording"
                        )}
                    </span>
                </div>

                <div className="flex items-center gap-1.5">
                    {pauseButton}
                    {stopButton}
                    <button
                        type="button"
                        onClick={() => void handleAddMarker()}
                        title={`Add chapter / flub marker (${kbd("record-marker")})`}
                        aria-label="Add chapter marker"
                        className={`relative ${ICON_BUTTON_CLASS} ${
                            markerFlash
                                ? "bg-emerald-500 text-white shadow-[0_0_0_2px_rgba(16,185,129,0.4)]"
                                : markerCount > 0
                                ? "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300"
                                : "bg-white/10 hover:bg-white/20 text-white/85 hover:text-white"
                        }`}
                    >
                        <IoFlagOutline size={14} />
                        {markerCount > 0 && (
                            <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-emerald-500 text-[9px] font-semibold leading-[14px] text-white text-center">
                                {markerCount}
                            </span>
                        )}
                    </button>
                    {hasMic && (
                        <button
                            type="button"
                            onClick={() => void handleToggleMicMute()}
                            title={
                                micMuted
                                    ? `Unmute microphone (${kbd("record-mic-mute")})`
                                    : micSilentSecs >= 6
                                    ? `No mic signal detected — click to mute (${kbd("record-mic-mute")})`
                                    : `Mute microphone (${kbd("record-mic-mute")})`
                            }
                            aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
                            aria-pressed={micMuted}
                            className={`h-8 px-2 shrink-0 flex items-center gap-1.5 rounded-full transition active:scale-95 ${
                                micMuted
                                    ? "bg-red-500/25 hover:bg-red-500/35 text-red-300 ring-1 ring-red-400/40"
                                    : micSilentSecs >= 6 && !isPaused
                                    ? "bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 ring-1 ring-amber-400/35"
                                    : "bg-white/10 hover:bg-white/20 text-white/90"
                            }`}
                        >
                            {micMuted ? <IoMicOff size={14} /> : <IoMic size={14} />}
                            {!micMuted && (
                                <span className="flex items-end gap-[2px] h-3" aria-hidden="true">
                                    {[0.18, 0.4, 0.68].map((thresh, i) => {
                                        const active = micLevel >= thresh;
                                        return (
                                            <span
                                                key={i}
                                                className={`w-[2.5px] rounded-full transition-all duration-75 ${
                                                    active
                                                        ? i === 2 && micLevel > 0.85
                                                            ? "bg-amber-400"
                                                            : "bg-emerald-400"
                                                        : "bg-white/25"
                                                }`}
                                                style={{ height: `${4 + i * 3}px` }}
                                            />
                                        );
                                    })}
                                </span>
                            )}
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => void handleDiscardOrRetake(true)}
                        title={confirmAction === 'retake' ? "Click again to discard and restart immediately" : "Discard this take and restart"}
                        className={`h-8 shrink-0 flex items-center justify-center gap-1 rounded-full transition active:scale-95 ${
                            confirmAction === 'retake'
                                ? "px-2.5 bg-amber-500 text-neutral-950 text-[11px] font-semibold"
                                : "w-8 bg-white/10 hover:bg-white/20 text-white/75 hover:text-white"
                        }`}
                    >
                        <IoRefreshOutline size={14} />
                        {confirmAction === 'retake' && <span>Retake?</span>}
                    </button>
                    <button
                        type="button"
                        onClick={() => void handleDiscardOrRetake(false)}
                        title={confirmAction === 'discard' ? "Click again to discard without saving" : "Discard recording"}
                        className={`h-8 shrink-0 flex items-center justify-center gap-1 rounded-full transition active:scale-95 ${
                            confirmAction === 'discard'
                                ? "px-2.5 bg-red-500 text-white text-[11px] font-semibold"
                                : "w-8 bg-white/10 hover:bg-red-500/25 text-white/70 hover:text-red-300"
                        }`}
                    >
                        <IoTrashOutline size={14} />
                        {confirmAction === 'discard' && <span>Discard?</span>}
                    </button>
                </div>

                {hasScreen && (
                    <>
                        <span className="w-px h-6 bg-white/15" />
                        <div className="flex items-center gap-1">
                            <button
                                type="button"
                                onClick={() => void emit('annotation-toggle-request', { tool: 'ink' })}
                                title={`Draw on screen (${kbd("annotation-toggle")})`}
                                aria-label="Draw on screen"
                                aria-pressed={annotationActive && annotationTool === 'ink'}
                                className={`${ICON_BUTTON_CLASS} ${
                                    annotationActive && annotationTool === 'ink'
                                        ? "bg-blue-500 text-white shadow-[0_0_0_2px_rgba(59,130,246,0.35)]"
                                        : "bg-white/10 hover:bg-white/20 text-white/85 hover:text-white"
                                }`}
                            >
                                <IoBrushOutline size={15} />
                            </button>
                            <button
                                type="button"
                                onClick={() => void emit('annotation-toggle-request', { tool: 'blur' })}
                                title={`Privacy Shield — drag to blur (B) or ${kbd("blur-window")} to blur active window`}
                                aria-label="Privacy Shield"
                                aria-pressed={annotationActive && annotationTool === 'blur'}
                                className={`relative ${ICON_BUTTON_CLASS} ${
                                    annotationActive && annotationTool === 'blur'
                                        ? "bg-sky-500 text-white shadow-[0_0_0_2px_rgba(14,165,233,0.35)]"
                                        : blurCount > 0 || privacyShieldArmed
                                        ? "bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300"
                                        : "bg-white/10 hover:bg-white/20 text-white/85 hover:text-white"
                                }`}
                            >
                                <IoShieldCheckmarkOutline size={15} />
                                {blurCount > 0 ? (
                                    <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-sky-500 text-[9px] font-semibold leading-[14px] text-white text-center">
                                        {blurCount}
                                    </span>
                                ) : privacyShieldArmed ? (
                                    <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                ) : null}
                            </button>
                        </div>
                    </>
                )}

                {hasScreen && systemAudioLabel && (
                    <span
                        title={`Per-app audio isolation: ${systemAudioLabel} only`}
                        className="inline-flex items-center gap-1 h-6 px-2 rounded-full bg-emerald-500/20 ring-1 ring-emerald-400/35 text-[10.5px] font-medium text-emerald-300 max-w-[112px] select-none"
                    >
                        <IoVolumeHighOutline size={11} className="shrink-0" />
                        <span className="truncate">{systemAudioLabel}</span>
                    </span>
                )}

                <span className="w-px h-6 bg-white/15" />

                {canSwitchView ? (
                    // Interactive - which one is "live" as the main view right now. See
                    // handleSwitchView's own doc comment for what a click here does.
                    <div className="flex items-center p-0.5 rounded-full bg-white/10" title={`Switch the main view between screen and camera (${kbd("view-switch")})`}>
                        {(["screen", "camera"] as const).map((mode) => (
                            <button
                                key={mode}
                                type="button"
                                onClick={() => handleSwitchView(mode)}
                                className={`h-7 w-7 flex items-center justify-center rounded-full transition ${viewMode === mode ? "bg-white text-neutral-900" : "text-white/60 hover:text-white"}`}
                                title={mode === "screen" ? "Show screen as the main view" : "Show camera as the main view"}
                            >
                                {mode === "screen" ? <IoScanSharp size={14} /> : <IoVideocam size={14} />}
                            </button>
                        ))}
                    </div>
                ) : (
                    <SourceIcons recordType={recordType} />
                )}

                <button type="button" onClick={toggleMinimize} title="Minimize" className={`${ICON_BUTTON_CLASS} text-white/60 hover:text-white hover:bg-white/10`}>
                    <IoContractOutline size={15} />
                </button>
            </div>
        </div>
    );
}

export default RecordingOverlayWindow;