// components/Modals/PhoneCameraModal.tsx
//
// Unified One-QR Phone Camera modal. Rides PhonesHub's trusted `lan_tls` HTTPS server
// (`phone_transfer.rs`), so scanning ONE QR code unlocks Phone Camera + File Transfer +
// Video/Slide Remote with zero self-signed HTTPS browser warnings. Already-paired online phones
// can be prompted directly from here with one click. If trusted LAN TLS is unavailable (e.g. an
// offline dev build without BRIEFCAST_LAN_TLS_API), a one-click fallback starts the legacy local
// self-signed camera server (`phone_camera.rs`).

import { useEffect, useRef, useState } from "react";
import {
    IoClose,
    IoPhonePortraitOutline,
    IoCheckmarkCircle,
    IoWarning,
    IoCopyOutline,
    IoLockClosed,
    IoVideocamOutline,
} from "react-icons/io5";
import {
    listenForPhoneCamera,
    startPhoneCamera,
    stopPhoneCamera,
    subscribePhoneCamera,
    getPhoneCameraState,
    type PhoneCameraState,
} from "../../services/phoneCamera";
import {
    broadcastToPhones,
    getPhoneTransferState,
    startPhoneTransfer,
    subscribePhoneTransfer,
    type PhoneTransferStore,
} from "../../services/phoneTransfer";
import { PairingPanel } from "./PhoneTransferModal";

interface PhoneCameraModalProps {
    onClose: () => void;
    // Fired once a stream is actually live, so the caller can tick "Phone camera" on in the
    // device checklist without the user having to go back and do it by hand.
    onConnected?: () => void;
}

const PhoneCameraModal = ({ onClose, onConnected }: PhoneCameraModalProps) => {
    const [state, setState] = useState<PhoneCameraState>(getPhoneCameraState());
    const [transfer, setTransfer] = useState<PhoneTransferStore>(getPhoneTransferState());
    const [useLegacyFallback, setUseLegacyFallback] = useState(false);
    const [copied, setCopied] = useState(false);
    const [addressIndex, setAddressIndex] = useState(0);
    const [promptedPhone, setPromptedPhone] = useState<string | null>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const notifiedRef = useRef(false);

    useEffect(() => subscribePhoneCamera(setState), []);
    useEffect(() => subscribePhoneTransfer(setTransfer), []);

    // Unified One-QR flow: listen for incoming phone-camera WebRTC signals (bridged from
    // phone_transfer.rs's trusted lan_tls HTTPS server) and ensure the unified PhonesHub server
    // is running. Broadcast `cam_request` so any paired/newly-scanned phone jumps straight to the
    // Remote tab with camera activation ready.
    useEffect(() => {
        void listenForPhoneCamera();
        void startPhoneTransfer().catch(() => {});
        void broadcastToPhones("cam_request", { active: true });
        return () => {
            void broadcastToPhones("cam_request", { active: false });
        };
    }, []);

    // Optional legacy self-signed fallback only when explicitly requested (e.g. offline without lan_tls).
    useEffect(() => {
        if (!useLegacyFallback) return;
        void startPhoneCamera().catch(() => {
            /* surfaced through state.error by the service */
        });
    }, [useLegacyFallback]);

    useEffect(() => {
        if (state.status === "live" && !notifiedRef.current) {
            notifiedRef.current = true;
            onConnected?.();
        }
        if (state.status !== "live") notifiedRef.current = false;
    }, [state.status, onConnected]);

    useEffect(() => {
        if (videoRef.current && state.stream) videoRef.current.srcObject = state.stream;
    }, [state.stream]);

    const onlineDevices = transfer.devices.filter((d) => d.online);

    const legacyAddresses = state.info
        ? [
              { url: state.info.url, host: state.info.host, qr_svg: state.info.qr_svg },
              ...state.info.alternatives,
          ]
        : [];
    const activeLegacy = legacyAddresses[Math.min(addressIndex, Math.max(legacyAddresses.length - 1, 0))];

    const handleCopyLegacy = async () => {
        if (!activeLegacy) return;
        try {
            await navigator.clipboard.writeText(activeLegacy.url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
        } catch {
            /* clipboard unavailable */
        }
    };

    const handleDisconnect = async () => {
        await stopPhoneCamera();
        onClose();
    };

    const statusLabel = () => {
        switch (state.status) {
            case "live":
                return "Phone connected";
            case "connecting":
                return "Phone found - waiting for camera…";
            case "error":
                return "Connection problem";
            default:
                return transfer.info?.encryption.state === "ready"
                    ? "Trusted HTTPS ready"
                    : "Waiting for your phone";
        }
    };

    return (
        <div
            className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/30 backdrop-blur-sm"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="w-[760px] max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-neutral-900 shadow-[0_16px_48px_rgba(0,0,0,0.2)] ring-1 ring-black/[0.06] dark:ring-white/[0.08] overflow-hidden">
                <div className="flex items-center gap-2.5 px-5 py-4 border-b border-neutral-200 dark:border-neutral-800">
                    <IoPhonePortraitOutline className="text-neutral-500 dark:text-neutral-400" size={18} />
                    <h2 className="text-[15px] font-semibold text-neutral-900 dark:text-neutral-100">
                        Use your phone as a camera
                    </h2>
                    <span
                        className={`ml-2 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            state.status === "live"
                                ? "bg-green-50 text-green-700 dark:bg-green-500/10 dark:text-green-400"
                                : state.status === "error"
                                ? "bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-400"
                                : transfer.info?.encryption.state === "ready"
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400"
                                : "bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
                        }`}
                    >
                        {transfer.info?.encryption.state === "ready" && state.status !== "live" ? (
                            <IoLockClosed size={10} />
                        ) : (
                            <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                    state.status === "live"
                                        ? "bg-green-500"
                                        : state.status === "error"
                                        ? "bg-red-500"
                                        : "bg-neutral-400 animate-pulse"
                                }`}
                            />
                        )}
                        {statusLabel()}
                    </span>
                    <button
                        type="button"
                        onClick={onClose}
                        className="ml-auto p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                        title="Close"
                    >
                        <IoClose size={18} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                    {state.error && (
                        <div className="mb-4 flex gap-2.5 p-3 rounded-lg bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-300 text-[13px] leading-relaxed">
                            <IoWarning className="shrink-0 mt-0.5" size={16} />
                            <span>{state.error}</span>
                        </div>
                    )}

                    {state.status === "live" ? (
                        <div>
                            <video
                                ref={videoRef}
                                autoPlay
                                playsInline
                                muted
                                className="w-full aspect-video rounded-xl bg-black object-contain"
                            />
                            <div className="mt-3 flex items-center gap-2 text-[13px] text-neutral-600 dark:text-neutral-400">
                                <IoCheckmarkCircle className="text-green-500" size={16} />
                                <span>
                                    Your phone is now available as{" "}
                                    <strong className="font-medium text-neutral-800 dark:text-neutral-200">
                                        Phone camera
                                    </strong>{" "}
                                    in the recording bar. It records as a separate picture-in-picture layer you can move
                                    and resize in the editor.
                                </span>
                            </div>
                        </div>
                    ) : useLegacyFallback ? (
                        <div>
                            <div className="mb-4 flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 text-amber-800 dark:text-amber-300 text-[12px]">
                                <span>
                                    Using local self-signed HTTPS fallback (your phone browser will ask you to click
                                    Advanced → Proceed).
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setUseLegacyFallback(false)}
                                    className="shrink-0 underline font-medium"
                                >
                                    Back to One-QR
                                </button>
                            </div>
                            <div className="flex gap-6">
                                <div className="shrink-0">
                                    {activeLegacy?.qr_svg ? (
                                        <div
                                            className="w-[212px] h-[212px] p-2 rounded-xl bg-white ring-1 ring-neutral-200 dark:ring-neutral-700 [&>svg]:w-full [&>svg]:h-full"
                                            dangerouslySetInnerHTML={{ __html: activeLegacy.qr_svg }}
                                        />
                                    ) : (
                                        <div className="w-[212px] h-[212px] rounded-xl bg-neutral-100 dark:bg-neutral-800 animate-pulse" />
                                    )}
                                </div>

                                <div className="flex-1 min-w-0">
                                    <ol className="space-y-3 text-[13px] text-neutral-700 dark:text-neutral-300">
                                        <li className="flex gap-2.5">
                                            <span className="shrink-0 w-5 h-5 rounded-full bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-[11px] font-semibold flex items-center justify-center">
                                                1
                                            </span>
                                            <span>Make sure your phone is on the same Wi-Fi network as this computer.</span>
                                        </li>
                                        <li className="flex gap-2.5">
                                            <span className="shrink-0 w-5 h-5 rounded-full bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-[11px] font-semibold flex items-center justify-center">
                                                2
                                            </span>
                                            <span>Scan the code, accept the local certificate warning (Advanced → Proceed), and tap Start camera.</span>
                                        </li>
                                    </ol>
                                    {activeLegacy && (
                                        <div className="mt-4">
                                            <div className="flex items-center gap-2">
                                                <code className="flex-1 min-w-0 truncate px-3 py-2 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-[13px] text-neutral-800 dark:text-neutral-200">
                                                    {activeLegacy.url}
                                                </code>
                                                <button
                                                    type="button"
                                                    onClick={handleCopyLegacy}
                                                    title="Copy address"
                                                    className="shrink-0 px-2.5 py-2 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                                                >
                                                    {copied ? (
                                                        <IoCheckmarkCircle className="text-green-500" size={16} />
                                                    ) : (
                                                        <IoCopyOutline size={16} />
                                                    )}
                                                </button>
                                            </div>
                                            {legacyAddresses.length > 1 && (
                                                <div className="mt-2 flex flex-wrap gap-1.5">
                                                    {legacyAddresses.map((a, i) => (
                                                        <button
                                                            key={a.url}
                                                            type="button"
                                                            onClick={() => setAddressIndex(i)}
                                                            className={`px-2 py-1 rounded-md text-[12px] font-medium border ${
                                                                i === addressIndex
                                                                    ? "bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 border-transparent"
                                                                    : "bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700"
                                                            }`}
                                                        >
                                                            {a.host}
                                                            {i === 0 ? " (auto)" : ""}
                                                        </button>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-5">
                            {onlineDevices.length > 0 && (
                                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 space-y-2">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                                            Already paired & online
                                        </span>
                                        <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                            No QR scan needed
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {onlineDevices.map((dev) => (
                                            <button
                                                key={dev.id}
                                                type="button"
                                                onClick={() => {
                                                    setPromptedPhone(dev.name);
                                                    void broadcastToPhones("cam_request", { active: true });
                                                }}
                                                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white dark:bg-neutral-900 border border-emerald-300 dark:border-emerald-700 text-xs font-medium text-neutral-900 dark:text-neutral-100 hover:border-emerald-500 shadow-xs transition-colors"
                                            >
                                                <IoVideocamOutline className="text-emerald-600 dark:text-emerald-400" size={14} />
                                                <span>Open camera on {dev.name}</span>
                                            </button>
                                        ))}
                                    </div>
                                    {promptedPhone && (
                                        <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                                            Sent camera prompt to {promptedPhone} — tap <strong>This phone</strong> on
                                            your phone screen to start streaming.
                                        </p>
                                    )}
                                </div>
                            )}

                            {transfer.info ? (
                                <PairingPanel
                                    info={transfer.info}
                                    receiving={false}
                                    fileCount={0}
                                    onBack={null}
                                    cameraMode
                                    onLegacyCameraFallback={() => setUseLegacyFallback(true)}
                                />
                            ) : (
                                <div className="flex items-center justify-center py-12 gap-3 text-sm text-neutral-500">
                                    <span className="w-5 h-5 rounded-full border-2 border-neutral-400 border-t-transparent animate-spin" />
                                    Starting unified trusted HTTPS phone server…
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div className="flex items-center gap-2 px-5 py-3.5 border-t border-neutral-200 dark:border-neutral-800">
                    <span className="text-[12px] text-neutral-400 dark:text-neutral-500">
                        One pairing unlocks Phone Camera, File Transfer, Voice-Over & Slide Remote — nothing to install.
                    </span>
                    <div className="ml-auto flex gap-2">
                        {state.status === "live" && (
                            <button
                                type="button"
                                onClick={handleDisconnect}
                                className="px-3.5 py-1.5 rounded-lg text-[13px] font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
                            >
                                Disconnect
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-3.5 py-1.5 rounded-lg text-[13px] font-medium bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 hover:bg-neutral-700 dark:hover:bg-neutral-300"
                        >
                            {state.status === "live" ? "Done" : "Close"}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default PhoneCameraModal;
