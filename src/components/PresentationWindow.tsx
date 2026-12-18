// PresentationWindow.tsx
//
// The fullscreen broadcast output window (pre-declared in tauri.conf.json as "presentation").
// Renders the latest PresentationState + live speech-to-text caption packets, opens local USB/HDMI
// webcams directly at up to 1080p, and receives relayed Phone Camera + Screen Share streams via
// zero-hop local WebRTC connections.
//
// Moving the pointer over the stage reveals a sleek, auto-hiding On-Stage Director HUD (especially
// helpful on single-monitor setups!) that fades cleanly after 2.2 seconds of idle so the room or
// clean-feed GPU recording never sees UI clutter.

import { useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
    IoAppsOutline,
    IoBookmarkOutline,
    IoChatbubbleEllipsesOutline,
    IoClose,
    IoCopyOutline,
    IoGridOutline,
    IoPause,
    IoPlay,
    IoRadioButtonOn,
    IoSquareOutline,
    IoStop,
    IoTabletLandscapeOutline,
    IoTextOutline,
} from "react-icons/io5";
import PresentationStage from "./PresentationStage";
import { useCameraStreams } from "../hooks/useCameraStreams";
import { PHONE_CAMERA_DEVICE } from "../services/phoneCamera";
import { formatRecordingTimer } from "../utils/whiteboardRecording";
import {
    PRESENTATION_CAPTION_EVENT,
    PRESENTATION_PHONE_OFFER_EVENT,
    PRESENTATION_REQUEST_EVENT,
    PRESENTATION_SCREEN_OFFER_EVENT,
    PRESENTATION_STATE_EVENT,
    SCREEN_SHARE_SOURCE,
    cameraDisplayName,
    iceGatheringComplete,
    liveCamera,
    presentationActionForKey,
    visibleCameras,
    type PresentationCaptionPacket,
    type PresentationLayout,
    type PresentationRequest,
    type PresentationState,
} from "../services/presentation";

const CURSOR_IDLE_MS = 2200;

const request = (r: PresentationRequest) => void emit(PRESENTATION_REQUEST_EVENT, r);

const HUD_LAYOUTS: { value: PresentationLayout; label: string; icon: React.ReactNode }[] = [
    { value: "grid", label: "Grid (G)", icon: <IoGridOutline size={15} /> },
    { value: "spotlight", label: "Spotlight (S)", icon: <IoAppsOutline size={15} /> },
    { value: "pip", label: "Picture-in-Picture (P)", icon: <IoCopyOutline size={15} /> },
    { value: "side-by-side", label: "Side by side (B)", icon: <IoTabletLandscapeOutline size={15} /> },
    { value: "single", label: "One source (O)", icon: <IoSquareOutline size={15} /> },
];

const PresentationWindow = () => {
    const [state, setState] = useState<PresentationState | null>(null);
    const [captionPacket, setCaptionPacket] = useState<PresentationCaptionPacket | null>(null);
    const [pointerActive, setPointerActive] = useState(false);
    const [hudHovered, setHudHovered] = useState(false);
    const idleTimer = useRef<number | undefined>(undefined);

    const [phoneStream, setPhoneStream] = useState<MediaStream | null>(null);
    const [screenStream, setScreenStream] = useState<MediaStream | null>(null);

    useEffect(() => {
        let phonePc: RTCPeerConnection | null = null;
        let screenPc: RTCPeerConnection | null = null;

        const wireRelay = async (
            kind: "phone" | "screen",
            payload: { sdp: string } | null
        ) => {
            if (kind === "phone") {
                phonePc?.close();
                phonePc = null;
                setPhoneStream(null);
            } else {
                screenPc?.close();
                screenPc = null;
                setScreenStream(null);
            }
            if (!payload) return;

            const conn = new RTCPeerConnection({ iceServers: [] });
            if (kind === "phone") phonePc = conn;
            else screenPc = conn;

            conn.ontrack = (t) => {
                const stream = t.streams[0] ?? new MediaStream([t.track]);
                if (kind === "phone") setPhoneStream(stream);
                else setScreenStream(stream);
            };
            try {
                await conn.setRemoteDescription({ type: "offer", sdp: payload.sdp });
                await conn.setLocalDescription(await conn.createAnswer());
                await iceGatheringComplete(conn);
                const current = kind === "phone" ? phonePc : screenPc;
                if (current !== conn) return;
                request(
                    kind === "phone"
                        ? { type: "phone-answer", sdp: conn.localDescription?.sdp ?? "" }
                        : { type: "screen-answer", sdp: conn.localDescription?.sdp ?? "" }
                );
            } catch (err) {
                console.error(`Couldn't receive ${kind} relay:`, err);
            }
        };

        const unlistenState = listen<PresentationState>(PRESENTATION_STATE_EVENT, (e) => setState(e.payload));
        const unlistenCaption = listen<PresentationCaptionPacket>(PRESENTATION_CAPTION_EVENT, (e) =>
            setCaptionPacket(e.payload)
        );
        const unlistenPhone = listen<{ sdp: string } | null>(PRESENTATION_PHONE_OFFER_EVENT, (e) =>
            void wireRelay("phone", e.payload)
        );
        const unlistenScreen = listen<{ sdp: string } | null>(PRESENTATION_SCREEN_OFFER_EVENT, (e) =>
            void wireRelay("screen", e.payload)
        );

        Promise.all([unlistenState, unlistenCaption, unlistenPhone, unlistenScreen]).then(() =>
            request({ type: "ready" })
        );

        return () => {
            unlistenState.then((fn) => fn());
            unlistenCaption.then((fn) => fn());
            unlistenPhone.then((fn) => fn());
            unlistenScreen.then((fn) => fn());
            phonePc?.close();
            screenPc?.close();
        };
    }, []);

    useEffect(() => {
        const unlisten = getCurrentWindow().onCloseRequested((e) => {
            e.preventDefault();
            request({ type: "close" });
        });
        return () => {
            unlisten.then((fn) => fn());
        };
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                request({ type: "close" });
                return;
            }
            const action = presentationActionForKey(e);
            if (action) {
                e.preventDefault();
                request({ type: "action", action });
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);

    const onPointerMove = () => {
        setPointerActive(true);
        window.clearTimeout(idleTimer.current);
        idleTimer.current = window.setTimeout(() => setPointerActive(false), CURSOR_IDLE_MS);
    };
    useEffect(() => () => window.clearTimeout(idleTimer.current), []);

    const shown = state?.active ? visibleCameras(state) : [];
    const live = state ? liveCamera(state) : null;
    // Open only physical USB/HDMI cameras locally; Phone and Screen Share arrive via loopback WebRTC.
    const physicalCameras = shown.filter((c) => c !== PHONE_CAMERA_DEVICE && c !== SCREEN_SHARE_SOURCE);
    const { streams, errors } = useCameraStreams(physicalCameras, "hd");

    const allStreams: Record<string, MediaStream> = { ...streams };
    if (phoneStream) allStreams[PHONE_CAMERA_DEVICE] = phoneStream;
    if (screenStream) allStreams[SCREEN_SHARE_SOURCE] = screenStream;

    const showHud = pointerActive || hudHovered;
    const rec = state?.recorder;
    const recActive = rec?.status === "recording" || rec?.status === "paused";

    return (
        <div
            className="fixed inset-0 bg-black select-none"
            style={{ cursor: showHud ? "default" : "none" }}
            onPointerMove={onPointerMove}
            onPointerDown={onPointerMove}
        >
            {state?.active && (
                <PresentationStage
                    cameras={shown}
                    live={live}
                    layout={state.layout}
                    fit={state.fit}
                    showNames={state.showNames}
                    streams={allStreams}
                    errors={errors}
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
            )}

            {/* Top-right subtle Exit pill on mouse movement */}
            <button
                type="button"
                onClick={() => request({ type: "close" })}
                onPointerEnter={() => setHudHovered(true)}
                onPointerLeave={() => setHudHovered(false)}
                className={`fixed top-4 right-4 z-40 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-neutral-950/75 hover:bg-neutral-900 text-white text-xs font-medium backdrop-blur-xl border border-white/15 shadow-xl transition-opacity duration-300 ${
                    showHud ? "opacity-100" : "opacity-0 pointer-events-none"
                }`}
            >
                <IoClose size={15} />
                Exit Live (Esc)
            </button>

            {/* Sleek Auto-Hiding On-Stage Director HUD (fades cleanly when pointer rests) */}
            {state?.active && (
                <div
                    onPointerEnter={() => setHudHovered(true)}
                    onPointerLeave={() => setHudHovered(false)}
                    className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 max-w-[calc(100vw-32px)] px-2.5 py-1.5 rounded-2xl bg-neutral-950/82 backdrop-blur-2xl border border-white/15 shadow-[0_20px_50px_rgba(0,0,0,0.65)] text-white transition-all duration-300 ${
                        showHud ? "opacity-100 translate-y-0" : "opacity-0 translate-y-3 pointer-events-none"
                    }`}
                >
                    {/* Active source quick cuts */}
                    <div className="flex items-center gap-1 overflow-x-auto max-w-[34vw]">
                        {state.cameras
                            .filter((c) => c !== PHONE_CAMERA_DEVICE || state.phoneConnected)
                            .map((cam) => {
                                const index = state.cameras.indexOf(cam) + 1;
                                const isOnAir = cam === live && state.layout !== "grid";
                                const isVisible = shown.includes(cam);
                                return (
                                    <button
                                        key={cam}
                                        type="button"
                                        onClick={() => request({ type: "action", action: { type: "cut", index } })}
                                        className={`flex items-center gap-1.5 h-8 px-2.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                                            isOnAir
                                                ? "bg-red-600 text-white"
                                                : isVisible
                                                ? "bg-white/10 text-white/90 hover:bg-white/20"
                                                : "bg-white/5 text-white/45 line-through hover:bg-white/10"
                                        }`}
                                    >
                                        <span className="font-mono text-[10px] opacity-70">{index}</span>
                                        <span className="max-w-[110px] truncate">
                                            {cameraDisplayName(cam, state.customLabels, state.screenLabel)}
                                        </span>
                                    </button>
                                );
                            })}
                    </div>

                    <span className="w-px h-5 bg-white/15 mx-0.5" />

                    {/* Layout switcher */}
                    <div className="flex items-center gap-0.5">
                        {HUD_LAYOUTS.map((l) => (
                            <button
                                key={l.value}
                                type="button"
                                title={l.label}
                                onClick={() =>
                                    request({ type: "action", action: { type: "layout", layout: l.value } })
                                }
                                className={`flex items-center justify-center w-8 h-8 rounded-xl transition-colors ${
                                    state.layout === l.value
                                        ? "bg-white text-neutral-950"
                                        : "text-white/70 hover:text-white hover:bg-white/10"
                                }`}
                            >
                                {l.icon}
                            </button>
                        ))}
                    </div>

                    <span className="w-px h-5 bg-white/15 mx-0.5" />

                    {/* Lower-Third & Live Captions */}
                    <button
                        type="button"
                        title="Toggle Lower-Third (T)"
                        onClick={() => request({ type: "action", action: { type: "toggle-lower-third" } })}
                        className={`flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-medium transition-colors ${
                            state.lowerThird.enabled
                                ? "bg-blue-500 text-white"
                                : "text-white/75 hover:bg-white/10"
                        }`}
                    >
                        <IoTextOutline size={14} />
                        Title
                    </button>
                    <button
                        type="button"
                        title="Toggle Live Speech-to-Text Captions (C)"
                        onClick={() => request({ type: "action", action: { type: "toggle-captions" } })}
                        className={`flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-medium transition-colors ${
                            state.captions.enabled
                                ? "bg-emerald-500 text-white"
                                : "text-white/75 hover:bg-white/10"
                        }`}
                    >
                        <IoChatbubbleEllipsesOutline size={14} />
                        CC
                    </button>
                    {state.pinnedQuote && (
                        <button
                            type="button"
                            title="Clear pinned quote (Q)"
                            onClick={() => request({ type: "action", action: { type: "clear-quote" } })}
                            className="flex items-center gap-1 h-8 px-2 rounded-xl text-xs font-medium bg-amber-500/25 text-amber-200 hover:bg-amber-500/40"
                        >
                            <IoClose size={13} />
                            Quote
                        </button>
                    )}

                    <span className="w-px h-5 bg-white/15 mx-0.5" />

                    {/* Clean-feed GPU Recording controls */}
                    {recActive && rec ? (
                        <div className="flex items-center gap-1">
                            <span className="flex items-center gap-1.5 h-8 px-2 rounded-xl bg-red-500/20 text-red-200 text-xs font-semibold tabular-nums">
                                <span
                                    className={`w-2 h-2 rounded-full ${
                                        rec.status === "paused" ? "bg-amber-400" : "bg-red-500 animate-pulse"
                                    }`}
                                />
                                {formatRecordingTimer(rec.elapsedMs)}
                            </span>
                            <button
                                type="button"
                                title="Drop chapter marker"
                                onClick={() => request({ type: "action", action: { type: "mark-chapter" } })}
                                className="flex items-center justify-center w-8 h-8 rounded-xl text-white/80 hover:bg-white/15"
                            >
                                <IoBookmarkOutline size={14} />
                            </button>
                            <button
                                type="button"
                                title={rec.status === "paused" ? "Resume recording" : "Pause recording"}
                                onClick={() =>
                                    request({ type: "action", action: { type: "record-pause-toggle" } })
                                }
                                className="flex items-center justify-center w-8 h-8 rounded-xl text-white/80 hover:bg-white/15"
                            >
                                {rec.status === "paused" ? <IoPlay size={13} /> : <IoPause size={13} />}
                            </button>
                            <button
                                type="button"
                                title="Stop recording"
                                onClick={() => request({ type: "action", action: { type: "record-toggle" } })}
                                className="flex items-center gap-1 h-8 px-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold"
                            >
                                <IoStop size={12} />
                                Stop
                            </button>
                        </div>
                    ) : (
                        <button
                            type="button"
                            disabled={rec?.status === "starting" || rec?.status === "stopping"}
                            onClick={() => request({ type: "action", action: { type: "record-toggle" } })}
                            className="flex items-center gap-1 h-8 px-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-semibold disabled:opacity-50"
                        >
                            <IoRadioButtonOn size={13} />
                            Rec
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

export default PresentationWindow;
