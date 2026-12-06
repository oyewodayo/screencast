// components/LiveCameraRecordingView.tsx
//
// What the app shows while a camera-only recording ("va"/"v") is in progress: the picture ffmpeg
// is actually writing to the file, including the side-by-side composite when several cameras are
// selected.
//
// It renders JPEG frames fetched from the backend rather than a MediaStream, and that is forced
// rather than chosen. A Windows camera is exclusive - while ffmpeg has it open, this WebView's own
// getUserMedia on the same device fails with NotReadableError ("Could not start video source"),
// verified directly against the recording pipeline. So the app cannot watch the camera itself
// during a recording; the only process that can see it is the ffmpeg already recording it, which
// therefore publishes a small frame for this component to poll (see preview_sidecar_path and
// get_recording_preview_frame in src-tauri/src/commands/recording.rs).
//
// The upside of being forced down this route: what's on screen is the real composite being
// encoded, not a reconstruction of it, so it can't drift from the finished file.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IoVideocam } from "react-icons/io5";
import { PHONE_CAMERA_DEVICE, subscribePhoneCamera } from "../services/phoneCamera";

interface LiveCameraRecordingViewProps {
    // Every camera the user ticked, phone sentinel included - this component works out for itself
    // which of them ffmpeg is actually compositing.
    videoDevices: string[];
    isPaused: boolean;
}

const POLL_MS = 40;
const FALLBACK_DELAY_MS = 1600;

const LiveCameraRecordingView = ({ videoDevices, isPaused }: LiveCameraRecordingViewProps) => {
    const [frame, setFrame] = useState<string | null>(null);
    const [phoneStream, setPhoneStream] = useState<MediaStream | null>(null);
    const [fallbackStream, setFallbackStream] = useState<MediaStream | null>(null);
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const startedRef = useRef(false);
    const urlRef = useRef<string | null>(null);

    const composited = videoDevices.filter((d) => d !== PHONE_CAMERA_DEVICE);
    const hasPhone = videoDevices.includes(PHONE_CAMERA_DEVICE);
    const isPhoneOnly = composited.length === 0 && hasPhone;

    // Phone-only recordings never go through ffmpeg's desktop camera capture - attach directly to
    // the live WebRTC MediaStream for zero-copy 60fps preview across Windows, macOS, and Linux.
    useEffect(() => {
        if (!hasPhone) {
            setPhoneStream(null);
            return;
        }
        return subscribePhoneCamera((next) => setPhoneStream(next.stream));
    }, [hasPhone]);

    // Poll backend RAM MJPEG frames whenever desktop cameras are being recorded by ffmpeg
    // (fed by preview_stream::pump on Windows, macOS, and Linux). If no backend frame arrives
    // shortly on non-Windows systems, fall back gracefully to direct getUserMedia preview.
    useEffect(() => {
        if (composited.length === 0) {
            setFrame(null);
            setFallbackStream(null);
            return;
        }
        let cancelled = false;
        let timer: number | undefined;
        let fallbackTimer: number | undefined;
        let localMediaStream: MediaStream | null = null;
        let lastSeq = 0;

        const isWindows = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);
        if (!isWindows && typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
            fallbackTimer = window.setTimeout(() => {
                if (cancelled || startedRef.current) return;
                void navigator.mediaDevices
                    .getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false })
                    .then((stream) => {
                        if (cancelled || startedRef.current) {
                            stream.getTracks().forEach((t) => t.stop());
                            return;
                        }
                        localMediaStream = stream;
                        setFallbackStream(stream);
                    })
                    .catch(() => {});
            }, FALLBACK_DELAY_MS);
        }

        const poll = async () => {
            try {
                // Raw JPEG bytes prefixed with a 4-byte LE sequence number; empty when unchanged
                // (avoids redundant IPC copy + Blob allocation between 12fps frames).
                const bytes = await invoke<ArrayBuffer>("get_recording_preview_frame", { afterSeq: lastSeq });
                if (cancelled) return;
                if (bytes && bytes.byteLength > 4) {
                    const view = new DataView(bytes);
                    lastSeq = view.getUint32(0, true);
                    const url = URL.createObjectURL(new Blob([bytes.slice(4)], { type: "image/jpeg" }));
                    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
                    urlRef.current = url;
                    startedRef.current = true;
                    if (localMediaStream) {
                        localMediaStream.getTracks().forEach((t) => t.stop());
                        localMediaStream = null;
                        setFallbackStream(null);
                    }
                    setFrame(url);
                }
            } catch {
                // Keep the last frame on screen while unmounting.
            }
            if (!cancelled) timer = window.setTimeout(poll, document.hidden ? 250 : POLL_MS);
        };

        void poll();
        return () => {
            cancelled = true;
            if (timer) window.clearTimeout(timer);
            if (fallbackTimer) window.clearTimeout(fallbackTimer);
            if (localMediaStream) {
                localMediaStream.getTracks().forEach((t) => t.stop());
                localMediaStream = null;
            }
            setFallbackStream(null);
            if (urlRef.current) {
                URL.revokeObjectURL(urlRef.current);
                urlRef.current = null;
            }
        };
    }, [composited.length]);

    const activeVideoStream = isPhoneOnly ? phoneStream : !frame ? fallbackStream : null;

    useEffect(() => {
        const el = videoRef.current;
        if (!el) return;
        if (el.srcObject !== activeVideoStream) {
            el.srcObject = activeVideoStream;
        }
        if (activeVideoStream) {
            void el.play().catch(() => {});
        }
    }, [activeVideoStream]);

    const caption = isPhoneOnly
        ? "Phone camera"
        : (composited.length > 1
              ? `${composited.length} cameras, side by side`
              : composited.length === 1
                ? "1 camera"
                : "No camera selected") +
          (hasPhone ? ", plus your phone as a separate layer" : "");

    return (
        <div className="w-full h-full flex flex-col items-center justify-center gap-4 p-6">
            <div className="relative w-full max-w-3xl aspect-video rounded-xl overflow-hidden bg-black ring-1 ring-black/10 dark:ring-white/10 shadow-lg">
                {frame ? (
                    <img src={frame} alt="" className="w-full h-full object-contain" />
                ) : activeVideoStream ? (
                    <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-contain" />
                ) : (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-neutral-400">
                        <IoVideocam size={26} className="opacity-70" />
                        <span className="text-xs">
                            {startedRef.current ? "Reconnecting…" : isPhoneOnly ? "Connecting to phone camera…" : "Starting camera…"}
                        </span>
                    </div>
                )}

                <div className="absolute top-3 left-3 flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/60 backdrop-blur-sm text-white text-[11px] font-medium">
                    <span
                        className={`w-1.5 h-1.5 rounded-full ${
                            isPaused ? "bg-amber-400" : "bg-red-500 animate-pulse"
                        }`}
                    />
                    {isPaused ? "Paused" : "Recording"}
                </div>
            </div>

            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {caption} — this is what's being saved to your recording.
            </p>
        </div>
    );
};

export default LiveCameraRecordingView;
