// services/presentation.ts
//
// Briefcast Live Studio ("Present" mode): multi-source live video switcher (USB/HDMI webcams,
// wireless Phone Camera, and Screen / Window / Slides share) shown full screen on a chosen
// monitor, TV, or projector — with Brand Kit backdrops, Lower-Thirds, Pin-to-Stage Quotes,
// smooth transitions, live offline speech-to-text captions, clean-feed GPU recording with
// auto-chapters, and wireless Phone Director control.
//
// The main window owns this state. Every change is broadcast as a "presentation-state" event,
// and the display window (PresentationWindow.tsx, its own webview) renders whatever it last
// received. Local USB/HDMI webcams are opened directly by PresentationWindow at up to 1080p;
// Phone Camera and Screen Share streams exist in the main window and are relayed to
// PresentationWindow over zero-hop local WebRTC loopback connections (`iceServers: []`).

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { PhysicalPosition } from "@tauri-apps/api/window";
import { loadSettings, SETTINGS_CHANGED_DOM_EVENT } from "../utils/appSettings";
import { trackEvent } from "../utils/telemetry";
import type { BrandKit, WatermarkPosition } from "../utils/brandKit";
import { onGlobalShortcut, setShortcutGroup, type ShortcutAction } from "./globalShortcuts";
import { PHONE_CAMERA_DEVICE, PHONE_CAMERA_LABEL, getPhoneCameraState, subscribePhoneCamera } from "./phoneCamera";
import { broadcastToPhones, onPhoneRemote } from "./phoneTransfer";

export const SCREEN_SHARE_SOURCE = "__briefcast_screen__";
export const SCREEN_SHARE_LABEL = "Screen Share";

// 5 studio layouts:
// - grid: evenly tiled sources
// - spotlight: primary source large (3:1), others in a right-hand filmstrip
// - pip: primary source full-bleed with secondary camera floating in a chosen corner
// - side-by-side: balanced 2-up split on the studio backdrop
// - single: vision-mixer single source full-bleed
export type PresentationLayout = "grid" | "spotlight" | "pip" | "side-by-side" | "single";
export type PresentationFit = "fill" | "fit";
export type PresentationBackdrop = "black" | "brand-gradient" | "studio-dark" | "midnight" | "aurora";
export type PresentationTransition = "cut" | "fade" | "slide";
export type PipCorner = "bottom-right" | "bottom-left" | "top-right" | "top-left";
export type PipShape = "rounded" | "circle";
export type PipSize = "sm" | "md" | "lg";
export type LowerThirdStyle = "glass" | "brand" | "minimal";
export type CaptionDisplayStyle = "cinema" | "ribbon" | "rail";
export type CaptionPosition = "bottom" | "top";
export type CaptionFontSize = "sm" | "md" | "lg";

export interface PresentationLowerThird {
    enabled: boolean;
    name: string;
    title: string;
    style: LowerThirdStyle;
}

export interface PresentationPinnedQuote {
    text: string;
    author?: string;
    timestamp?: string;
}

export interface PresentationCaptionConfig {
    enabled: boolean;
    style: CaptionDisplayStyle;
    position: CaptionPosition;
    fontSize: CaptionFontSize;
    showSpeaker: boolean;
    autoHideSec: number;
}

export interface PresentationBrandSnapshot {
    name: string;
    tagline: string;
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    headingFont: string;
    bodyFont: string;
    logoUrl: string | null;
    watermarkPosition: WatermarkPosition;
    watermarkOpacity: number;
    watermarkSize: number;
}

export interface PresentationCaptionLine {
    id: string;
    text: string;
    timeLabel: string;
    createdAt: number;
}

export interface PresentationCaptionPacket {
    active: boolean;
    speaking: boolean;
    interim: string;
    lines: PresentationCaptionLine[];
    level: number;
    language: string | null;
    updatedAt: number;
}

export interface PresentationRecorderHudState {
    status: "idle" | "starting" | "recording" | "paused" | "stopping";
    elapsedMs: number;
    chapterCount: number;
}

export interface PresentationState {
    active: boolean;
    // Every source that can be put on the display, in order (Screen Share, USB webcams, Phone).
    cameras: string[];
    // Sources the operator has explicitly hidden from the display.
    hidden: string[];
    // True while the wireless phone camera actually has an active video stream.
    phoneConnected: boolean;
    // True while a screen/window share stream is active.
    screenActive: boolean;
    // Friendly label for the active shared window/monitor (e.g. "Screen Share" or tab/screen name).
    screenLabel: string;
    layout: PresentationLayout;
    // The source that's "on air" in spotlight/pip/single; null means the first shown source.
    live: string | null;
    fit: PresentationFit;
    showNames: boolean;
    // A get_monitors id; null means "the last monitor" (the TV/projector on a multi-monitor setup).
    monitorId: string | null;
    // Studio visual look & overlays:
    backdrop: PresentationBackdrop;
    transition: PresentationTransition;
    mirroredCameras: string[];
    customLabels: Record<string, string>;
    pipCorner: PipCorner;
    pipShape: PipShape;
    pipSize: PipSize;
    brandWatermark: boolean;
    lowerThird: PresentationLowerThird;
    pinnedQuote: PresentationPinnedQuote | null;
    captions: PresentationCaptionConfig;
    brand: PresentationBrandSnapshot;
    // Mirrored live recorder state so PresentationWindow's hover director HUD stays in sync.
    recorder: PresentationRecorderHudState;
}

export const PRESENTATION_STATE_EVENT = "presentation-state";
export const PRESENTATION_REQUEST_EVENT = "presentation-request";
export const PRESENTATION_WINDOW_LABEL = "presentation";
export const PRESENTATION_PHONE_OFFER_EVENT = "presentation-phone-offer";
export const PRESENTATION_SCREEN_OFFER_EVENT = "presentation-screen-offer";
export const PRESENTATION_CAPTION_EVENT = "presentation-caption";

export type PresentationAction =
    | { type: "cut"; index: number }
    | { type: "toggle"; index: number }
    | { type: "all" }
    | { type: "layout"; layout?: PresentationLayout }
    | { type: "toggle-lower-third" }
    | { type: "toggle-captions" }
    | { type: "clear-quote" }
    | { type: "pip-corner"; corner?: PipCorner }
    | { type: "record-toggle" }
    | { type: "record-pause-toggle" }
    | { type: "mark-chapter" };

export type PresentationRequest =
    | { type: "ready" }
    | { type: "close" }
    | { type: "action"; action: PresentationAction }
    | { type: "phone-answer"; sdp: string }
    | { type: "screen-answer"; sdp: string };

export interface PresentationExternalHooks {
    toggleRecord?: () => void;
    pauseResumeRecord?: () => void;
    markChapter?: () => void;
    toggleCaptions?: () => void;
}

const externalHooks: PresentationExternalHooks = {};

export const registerPresentationHooks = (hooks: PresentationExternalHooks) => {
    Object.assign(externalHooks, hooks);
};

// What to call a source on screen.
export const cameraDisplayName = (camera: string, customLabels?: Record<string, string>, screenLabel?: string): string => {
    const custom = customLabels?.[camera]?.trim();
    if (custom) return custom;
    if (camera === SCREEN_SHARE_SOURCE) return screenLabel?.trim() || SCREEN_SHARE_LABEL;
    if (camera === PHONE_CAMERA_DEVICE) return PHONE_CAMERA_LABEL;
    return camera;
};

export const iceGatheringComplete = (pc: RTCPeerConnection, capMs = 1500) =>
    new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        const done = () => {
            pc.removeEventListener("icegatheringstatechange", check);
            clearTimeout(timer);
            resolve();
        };
        const check = () => pc.iceGatheringState === "complete" && done();
        pc.addEventListener("icegatheringstatechange", check);
        const timer = setTimeout(done, capMs);
    });

function buildBrandSnapshot(kit?: BrandKit): PresentationBrandSnapshot {
    const b = kit ?? loadSettings().brandKit;
    let logoUrl: string | null = null;
    if (b?.logoPath) {
        try {
            logoUrl = convertFileSrc(b.logoPath);
        } catch {
            logoUrl = null;
        }
    }
    return {
        name: b?.name ?? "",
        tagline: b?.tagline ?? "",
        primaryColor: b?.primaryColor ?? "#2563EB",
        secondaryColor: b?.secondaryColor ?? "#0F172A",
        accentColor: b?.accentColor ?? "#F59E0B",
        headingFont: b?.headingFont ?? "Montserrat",
        bodyFont: b?.bodyFont ?? "Inter",
        logoUrl,
        watermarkPosition: b?.watermarkPosition ?? "top-right",
        watermarkOpacity: b?.watermarkOpacity ?? 0.88,
        watermarkSize: b?.watermarkSize ?? 0.09,
    };
}

const STORAGE_KEY = "briefcast.presentation";

const PERSISTED: (keyof PresentationState)[] = [
    "hidden",
    "layout",
    "live",
    "fit",
    "showNames",
    "monitorId",
    "backdrop",
    "transition",
    "mirroredCameras",
    "customLabels",
    "pipCorner",
    "pipShape",
    "pipSize",
    "brandWatermark",
    "lowerThird",
    "captions",
];

const DEFAULT_LOWER_THIRD: PresentationLowerThird = {
    enabled: false,
    name: "",
    title: "",
    style: "glass",
};

const DEFAULT_CAPTIONS: PresentationCaptionConfig = {
    enabled: false,
    style: "cinema",
    position: "bottom",
    fontSize: "md",
    showSpeaker: false,
    autoHideSec: 6,
};

const load = (): PresentationState => {
    const brand = buildBrandSnapshot();
    const base: PresentationState = {
        active: false,
        cameras: [],
        hidden: [],
        phoneConnected: false,
        screenActive: false,
        screenLabel: SCREEN_SHARE_LABEL,
        layout: "grid",
        live: null,
        fit: "fill",
        showNames: false,
        monitorId: null,
        backdrop: "studio-dark",
        transition: "fade",
        mirroredCameras: [],
        customLabels: {},
        pipCorner: "bottom-right",
        pipShape: "rounded",
        pipSize: "md",
        brandWatermark: false,
        lowerThird: {
            ...DEFAULT_LOWER_THIRD,
            name: brand.name || "",
            title: brand.tagline || "",
        },
        pinnedQuote: null,
        captions: { ...DEFAULT_CAPTIONS },
        brand,
        recorder: { status: "idle", elapsedMs: 0, chapterCount: 0 },
    };
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const saved = JSON.parse(raw);
            for (const k of PERSISTED) {
                if (saved[k] !== undefined) {
                    if (k === "lowerThird") {
                        base.lowerThird = { ...base.lowerThird, ...saved.lowerThird };
                    } else if (k === "captions") {
                        // Never auto-start microphone listening on cold boot; preserve visual prefs only.
                        base.captions = { ...base.captions, ...saved.captions, enabled: false };
                    } else {
                        (base as any)[k] = saved[k];
                    }
                }
            }
        }
    } catch {
        // Defaults are fine.
    }
    return base;
};

let state: PresentationState = load();
type Listener = (s: PresentationState) => void;
const listeners = new Set<Listener>();

// ---- Screen Share source (main window side) ----
let screenStream: MediaStream | null = null;
const screenListeners = new Set<(stream: MediaStream | null) => void>();

export const getScreenShareStream = () => screenStream;

export const subscribeScreenShare = (listener: (stream: MediaStream | null) => void): (() => void) => {
    screenListeners.add(listener);
    listener(screenStream);
    return () => {
        screenListeners.delete(listener);
    };
};

const notifyScreenListeners = () => {
    screenListeners.forEach((l) => l(screenStream));
};

// ---- Local WebRTC relays (main window -> PresentationWindow) ----
let displayReady = false;

interface RelaySlot {
    pc: RTCPeerConnection | null;
    stream: MediaStream | null;
    offerEvent: string;
    maxBitrate: number;
}

const phoneRelay: RelaySlot = {
    pc: null,
    stream: null,
    offerEvent: PRESENTATION_PHONE_OFFER_EVENT,
    maxBitrate: 8_000_000,
};

const screenRelay: RelaySlot = {
    pc: null,
    stream: null,
    offerEvent: PRESENTATION_SCREEN_OFFER_EVENT,
    maxBitrate: 12_000_000,
};

const closeRelay = (slot: RelaySlot, notify: boolean) => {
    if (!slot.pc) return;
    slot.pc.close();
    slot.pc = null;
    slot.stream = null;
    if (notify) void emit(slot.offerEvent, null);
};

const syncRelaySlot = async (slot: RelaySlot, stream: MediaStream | null, wanted: boolean) => {
    if (!wanted || !stream) return closeRelay(slot, state.active && displayReady);
    if (slot.pc && slot.stream === stream) return;
    closeRelay(slot, false);

    const pc = new RTCPeerConnection({ iceServers: [] });
    slot.pc = pc;
    slot.stream = stream;
    for (const track of stream.getVideoTracks()) {
        const sender = pc.addTrack(track, stream);
        const params = sender.getParameters();
        params.encodings = [{ ...(params.encodings?.[0] ?? {}), maxBitrate: slot.maxBitrate }];
        void sender.setParameters(params).catch(() => {});
    }
    try {
        await pc.setLocalDescription(await pc.createOffer());
        await iceGatheringComplete(pc);
        if (slot.pc !== pc) return;
        await emit(slot.offerEvent, { sdp: pc.localDescription?.sdp });
    } catch (err) {
        console.error(`Live Studio relay (${slot.offerEvent}) failed:`, err);
        if (slot.pc === pc) closeRelay(slot, false);
    }
};

const answerRelaySlot = async (slot: RelaySlot, sdp: string) => {
    try {
        await slot.pc?.setRemoteDescription({ type: "answer", sdp });
    } catch (err) {
        console.error(`Live Studio relay answer (${slot.offerEvent}) rejected:`, err);
    }
};

const syncAllRelays = () => {
    const shown = visibleCameras(state);
    const pStream = getPhoneCameraState().stream;
    void syncRelaySlot(
        phoneRelay,
        pStream,
        state.active && displayReady && !!pStream && shown.includes(PHONE_CAMERA_DEVICE)
    );
    void syncRelaySlot(
        screenRelay,
        screenStream,
        state.active && displayReady && !!screenStream && shown.includes(SCREEN_SHARE_SOURCE)
    );
};

// ---- Phone Director state broadcast ----
let lastPhoneBroadcastJson = "";
const broadcastLiveStudioToPhones = (force = false) => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const shown = visibleCameras(state);
    const live = liveCamera(state);
    const payload = state.active
        ? {
              active: true,
              layout: state.layout,
              live,
              lowerThird: state.lowerThird.enabled,
              captions: state.captions.enabled,
              hasQuote: !!state.pinnedQuote,
              recording: state.recorder.status === "recording",
              paused: state.recorder.status === "paused",
              sources: state.cameras
                  .filter((c) => c !== PHONE_CAMERA_DEVICE || state.phoneConnected)
                  .map((c, idx) => ({
                      id: c,
                      index: state.cameras.indexOf(c) + 1,
                      slot: idx + 1,
                      name: cameraDisplayName(c, state.customLabels, state.screenLabel),
                      visible: shown.includes(c),
                      live: c === live && state.layout !== "grid",
                      isScreen: c === SCREEN_SHARE_SOURCE,
                  })),
          }
        : { active: false };
    const json = JSON.stringify(payload);
    if (!force && json === lastPhoneBroadcastJson) return;
    lastPhoneBroadcastJson = json;
    void broadcastToPhones("live_studio_state", payload);
};

const persist = () => {
    try {
        const saved: Record<string, unknown> = {};
        for (const k of PERSISTED) saved[k] = state[k];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
        // Best effort.
    }
};

const publish = () => {
    listeners.forEach((l) => l(state));
    persist();
    if (state.active) void emit(PRESENTATION_STATE_EVENT, state);
    syncAllRelays();
    broadcastLiveStudioToPhones();
};

// Keep Brand Kit synchronized when changed in Settings.
if (typeof window !== "undefined") {
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, () => {
        const nextBrand = buildBrandSnapshot();
        if (JSON.stringify(nextBrand) !== JSON.stringify(state.brand)) {
            state = { ...state, brand: nextBrand };
            publish();
        }
    });
}

// Keep phone connection status in sync so disconnected phones never render blank black tiles.
let phoneSubscribed = false;
const ensurePhoneStatusWatcher = () => {
    if (phoneSubscribed) return;
    phoneSubscribed = true;
    subscribePhoneCamera((st) => {
        const connected = !!st.stream;
        if (connected !== state.phoneConnected) {
            state = { ...state, phoneConnected: connected };
            publish();
        } else {
            syncAllRelays();
        }
    });
};

export const getPresentationState = () => state;

export const subscribePresentation = (listener: Listener): (() => void) => {
    ensurePhoneStatusWatcher();
    listeners.add(listener);
    listener(state);
    return () => {
        listeners.delete(listener);
    };
};

export const updatePresentation = (patch: Partial<PresentationState>) => {
    state = { ...state, ...patch };
    publish();
};

/**
 * Updates the list of hardware/phone camera devices while preserving an active Screen Share
 * source at index 0.
 */
export const syncPresentationCameraDevices = (devices: string[]) => {
    const deduped = devices.filter((d) => d && d !== SCREEN_SHARE_SOURCE);
    const nextCameras = state.screenActive ? [SCREEN_SHARE_SOURCE, ...deduped] : deduped;
    if (nextCameras.join("|") !== state.cameras.join("|")) {
        updatePresentation({ cameras: nextCameras });
    }
};

/**
 * Starts a Screen / Window / Browser Tab capture as a switchable Live Studio source.
 * Relayed cleanly to PresentationWindow via local loopback WebRTC.
 */
export const startScreenShareSource = async (): Promise<boolean> => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
        throw new Error("Screen sharing is not supported in this environment.");
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
            frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
    });
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error("No video track returned from screen share.");
    }

    // Tear down any previous screen share stream cleanly.
    if (screenStream && screenStream !== stream) {
        screenStream.getTracks().forEach((t) => t.stop());
    }
    screenStream = stream;
    notifyScreenListeners();

    const trackLabel = videoTrack.label?.trim();
    const friendlyLabel =
        trackLabel && !/^screen:\d+:\d+$/i.test(trackLabel) ? trackLabel : SCREEN_SHARE_LABEL;

    videoTrack.addEventListener("ended", () => {
        if (screenStream === stream) {
            stopScreenShareSource();
        }
    });

    const withoutScreen = state.cameras.filter((c) => c !== SCREEN_SHARE_SOURCE);
    const cameras = [SCREEN_SHARE_SOURCE, ...withoutScreen];
    const hidden = state.hidden.filter((c) => c !== SCREEN_SHARE_SOURCE);
    const otherActiveSources = withoutScreen.filter(
        (c) => !hidden.includes(c) && (c !== PHONE_CAMERA_DEVICE || state.phoneConnected)
    );
    // Smart presenter UX: if the user already has a camera live and shares their screen while in
    // grid or single, automatically step into Picture-in-Picture with the screen as hero!
    const nextLayout: PresentationLayout =
        otherActiveSources.length > 0 && (state.layout === "grid" || state.layout === "single")
            ? "pip"
            : state.layout;

    state = {
        ...state,
        cameras,
        hidden,
        screenActive: true,
        screenLabel: friendlyLabel,
        live: SCREEN_SHARE_SOURCE,
        layout: nextLayout,
    };
    publish();
    trackEvent("live_studio_screen_shared", { layout: nextLayout });
    return true;
};

export const stopScreenShareSource = () => {
    if (screenStream) {
        screenStream.getTracks().forEach((t) => t.stop());
        screenStream = null;
        notifyScreenListeners();
    }
    closeRelay(screenRelay, state.active && displayReady);
    const cameras = state.cameras.filter((c) => c !== SCREEN_SHARE_SOURCE);
    const hidden = state.hidden.filter((c) => c !== SCREEN_SHARE_SOURCE);
    const live = state.live === SCREEN_SHARE_SOURCE ? null : state.live;
    if (state.screenActive || state.cameras.includes(SCREEN_SHARE_SOURCE)) {
        state = {
            ...state,
            cameras,
            hidden,
            live,
            screenActive: false,
            screenLabel: SCREEN_SHARE_LABEL,
        };
        publish();
    }
};

/**
 * The sources actually rendered on the live stage, in order.
 * Automatically omits an unconnected Phone Camera whenever another source exists, so presenters
 * never blast a dead black "Phone not connected" half-screen on air.
 */
export const visibleCameras = (s: PresentationState): string[] => {
    const unhidden = s.cameras.filter((c) => !s.hidden.includes(c));
    const connected = unhidden.filter((c) => c !== PHONE_CAMERA_DEVICE || s.phoneConnected);
    return connected.length > 0 ? connected : unhidden;
};

// The source on air in spotlight/pip/single: the chosen one if it's shown, otherwise the first shown.
export const liveCamera = (s: PresentationState): string | null => {
    const shown = visibleCameras(s);
    return s.live && shown.includes(s.live) ? s.live : shown[0] ?? null;
};

export const toggleCameraHidden = (camera: string) => {
    const hidden = state.hidden.includes(camera)
        ? state.hidden.filter((c) => c !== camera)
        : [...state.hidden, camera];
    updatePresentation({ hidden });
};

export const toggleCameraMirrored = (camera: string) => {
    if (camera === SCREEN_SHARE_SOURCE) return;
    const mirroredCameras = state.mirroredCameras.includes(camera)
        ? state.mirroredCameras.filter((c) => c !== camera)
        : [...state.mirroredCameras, camera];
    updatePresentation({ mirroredCameras });
};

export const setCameraCustomLabel = (camera: string, label: string) => {
    const next = { ...state.customLabels };
    const trimmed = label.trim();
    if (trimmed) next[camera] = trimmed;
    else delete next[camera];
    updatePresentation({ customLabels: next });
};

export const updateLowerThird = (patch: Partial<PresentationLowerThird>) => {
    updatePresentation({ lowerThird: { ...state.lowerThird, ...patch } });
};

export const updateCaptionsConfig = (patch: Partial<PresentationCaptionConfig>) => {
    updatePresentation({ captions: { ...state.captions, ...patch } });
};

export const setPinnedQuote = (quote: PresentationPinnedQuote | null) => {
    if (quote && quote.text.trim()) {
        trackEvent("live_studio_quote_pinned", { hasAuthor: Boolean(quote.author) });
    }
    updatePresentation({ pinnedQuote: quote });
};

export const updateRecorderHudState = (recorder: PresentationRecorderHudState) => {
    if (
        state.recorder.status === recorder.status &&
        state.recorder.chapterCount === recorder.chapterCount &&
        Math.floor(state.recorder.elapsedMs / 1000) === Math.floor(recorder.elapsedMs / 1000)
    ) {
        return;
    }
    state = { ...state, recorder };
    listeners.forEach((l) => l(state));
    if (state.active) void emit(PRESENTATION_STATE_EVENT, state);
    broadcastLiveStudioToPhones();
};

export const broadcastCaptionPacket = (packet: PresentationCaptionPacket) => {
    if (!state.active) return;
    void emit(PRESENTATION_CAPTION_EVENT, packet);
};

// Puts a source on air - showing it first if it was hidden.
export const goLive = (camera: string) => {
    updatePresentation({ live: camera, hidden: state.hidden.filter((c) => c !== camera) });
};

const LAYOUT_ORDER: PresentationLayout[] = ["grid", "spotlight", "pip", "side-by-side", "single"];
const PIP_CORNERS: PipCorner[] = ["bottom-right", "bottom-left", "top-left", "top-right"];

export const applyPresentationAction = (action: PresentationAction) => {
    if (action.type === "cut" || action.type === "toggle") {
        const camera = state.cameras[action.index - 1];
        if (!camera) return;
        if (action.type === "toggle") return toggleCameraHidden(camera);
        updatePresentation({
            live: camera,
            hidden: state.hidden.filter((c) => c !== camera),
            layout: state.layout === "grid" ? "single" : state.layout,
        });
    } else if (action.type === "all") {
        updatePresentation({ hidden: [], layout: "grid" });
    } else if (action.type === "layout") {
        const next = action.layout ?? LAYOUT_ORDER[(LAYOUT_ORDER.indexOf(state.layout) + 1) % LAYOUT_ORDER.length];
        updatePresentation({ layout: next });
    } else if (action.type === "toggle-lower-third") {
        updateLowerThird({ enabled: !state.lowerThird.enabled });
    } else if (action.type === "toggle-captions") {
        externalHooks.toggleCaptions?.();
    } else if (action.type === "clear-quote") {
        setPinnedQuote(null);
    } else if (action.type === "pip-corner") {
        const next =
            action.corner ?? PIP_CORNERS[(PIP_CORNERS.indexOf(state.pipCorner) + 1) % PIP_CORNERS.length];
        updatePresentation({ pipCorner: next });
    } else if (action.type === "record-toggle") {
        externalHooks.toggleRecord?.();
    } else if (action.type === "record-pause-toggle") {
        externalHooks.pauseResumeRecord?.();
    } else if (action.type === "mark-chapter") {
        externalHooks.markChapter?.();
    }
};

// Plain keys while a Briefcast window has focus:
// 1-9 cut to source, Shift+1-9 show/hide, 0 show all, G/S/P/B/O pick layout, L cycles layouts,
// T toggles lower-third, C toggles live captions, Q clears pinned quote.
export const presentationActionForKey = (e: KeyboardEvent): PresentationAction | null => {
    if (e.ctrlKey || e.altKey || e.metaKey) return null;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
        return null;
    }
    const digit = /^Digit([0-9])$/.exec(e.code)?.[1];
    if (digit !== undefined) {
        const n = Number(digit);
        if (n === 0) return e.shiftKey ? null : { type: "all" };
        return { type: e.shiftKey ? "toggle" : "cut", index: n };
    }
    if (e.shiftKey) return null;
    switch (e.key.toLowerCase()) {
        case "g":
            return { type: "layout", layout: "grid" };
        case "s":
            return { type: "layout", layout: "spotlight" };
        case "p":
            return { type: "layout", layout: "pip" };
        case "b":
            return { type: "layout", layout: "side-by-side" };
        case "o":
            return { type: "layout", layout: "single" };
        case "l":
            return { type: "layout" };
        case "t":
            return { type: "toggle-lower-third" };
        case "c":
            return { type: "toggle-captions" };
        case "q":
            return { type: "clear-quote" };
        default:
            return null;
    }
};

const shortcutAction = (action: ShortcutAction): PresentationAction | null => {
    if (action === "presentation-all") return { type: "all" };
    if (action === "presentation-layout") return { type: "layout" };
    const cut = /^presentation-cut-(\d)$/.exec(action);
    return cut ? { type: "cut", index: Number(cut[1]) } : null;
};

let stopShortcuts: (() => void) | null = null;

const enableGlobalShortcuts = async () => {
    stopShortcuts ??= onGlobalShortcut((action) => {
        const mapped = shortcutAction(action);
        if (mapped && state.active) applyPresentationAction(mapped);
    });
    await setShortcutGroup("presentation", true);
};

const disableGlobalShortcuts = async () => {
    await setShortcutGroup("presentation", false);
    stopShortcuts?.();
    stopShortcuts = null;
};

let unlistenRequests: (() => void) | null = null;
let unlistenPhoneRemote: (() => void) | null = null;

const ensureRequestListener = async () => {
    ensurePhoneStatusWatcher();
    if (!unlistenRequests) {
        unlistenRequests = await listen<PresentationRequest>(PRESENTATION_REQUEST_EVENT, (event) => {
            const r = event.payload;
            if (r.type === "ready" && state.active) {
                displayReady = true;
                closeRelay(phoneRelay, false);
                closeRelay(screenRelay, false);
                void emit(PRESENTATION_STATE_EVENT, state);
                syncAllRelays();
            }
            if (r.type === "close") void stopPresentation();
            if (r.type === "action") applyPresentationAction(r.action);
            if (r.type === "phone-answer") void answerRelaySlot(phoneRelay, r.sdp);
            if (r.type === "screen-answer") void answerRelaySlot(screenRelay, r.sdp);
        });
    }
    if (!unlistenPhoneRemote) {
        unlistenPhoneRemote = onPhoneRemote((cmd) => {
            if (!state.active) return;
            switch (cmd.action) {
                case "studio-cut": {
                    const idx = Number(cmd.value);
                    if (Number.isFinite(idx) && idx >= 1) applyPresentationAction({ type: "cut", index: idx });
                    break;
                }
                case "studio-all":
                    applyPresentationAction({ type: "all" });
                    break;
                case "studio-layout": {
                    const val = typeof cmd.value === "string" ? (cmd.value as PresentationLayout) : undefined;
                    applyPresentationAction({ type: "layout", layout: val });
                    break;
                }
                case "studio-lower-third":
                    applyPresentationAction({ type: "toggle-lower-third" });
                    break;
                case "studio-captions":
                    applyPresentationAction({ type: "toggle-captions" });
                    break;
                case "studio-clear-quote":
                    applyPresentationAction({ type: "clear-quote" });
                    break;
                case "studio-mark":
                    applyPresentationAction({ type: "mark-chapter" });
                    break;
                case "studio-record":
                    applyPresentationAction({ type: "record-toggle" });
                    break;
                case "studio-stop":
                    void stopPresentation();
                    break;
                default:
                    break;
            }
        });
    }
};

const displayWindow = async () => {
    const w = await WebviewWindow.getByLabel(PRESENTATION_WINDOW_LABEL);
    if (!w) throw new Error("The live display window is missing - restart Briefcast");
    return w;
};

interface MonitorGeometry {
    id: string;
    x: number;
    y: number;
}

const placeOnMonitor = async (w: WebviewWindow, monitorId: string | null) => {
    const monitors = await invoke<MonitorGeometry[]>("get_monitors");
    const m = monitors.find((mon) => mon.id === monitorId) ?? monitors[monitors.length - 1];
    if (!m) throw new Error("No display found");
    await w.setFullscreen(false);
    await w.setPosition(new PhysicalPosition(m.x + 50, m.y + 50));
    await w.setFullscreen(true);
};

export const startPresentation = async (monitorId?: string | null) => {
    await ensureRequestListener();
    const target = monitorId === undefined ? state.monitorId : monitorId;
    state = {
        ...state,
        active: true,
        monitorId: target,
        brand: buildBrandSnapshot(),
        phoneConnected: !!getPhoneCameraState().stream,
    };
    publish();
    try {
        const w = await displayWindow();
        await placeOnMonitor(w, target);
        await w.show();
    } catch (err) {
        state = { ...state, active: false };
        publish();
        throw err;
    }
    displayReady = true;
    void emit(PRESENTATION_STATE_EVENT, state);
    syncAllRelays();
    broadcastLiveStudioToPhones(true);
    void enableGlobalShortcuts();
    trackEvent("live_studio_started", {
        layout: state.layout,
        sourceCount: visibleCameras(state).length,
        hasScreen: state.screenActive,
        hasPhone: state.phoneConnected,
    });
};

export const stopPresentation = async () => {
    displayReady = false;
    closeRelay(phoneRelay, false);
    closeRelay(screenRelay, false);
    state = { ...state, active: false };
    publish();
    void emit(PRESENTATION_STATE_EVENT, state);
    broadcastLiveStudioToPhones(true);
    await disableGlobalShortcuts();
    const w = await WebviewWindow.getByLabel(PRESENTATION_WINDOW_LABEL);
    if (w) {
        await w.setFullscreen(false);
        await w.hide();
    }
};
