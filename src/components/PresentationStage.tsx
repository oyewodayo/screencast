import React, { useEffect, useState } from "react";
import { IoDesktopOutline, IoMicOutline, IoVideocamOffOutline } from "react-icons/io5";
import { cameraStatusText } from "../hooks/useCameraStreams";
import { PHONE_CAMERA_DEVICE } from "../services/phoneCamera";
import {
    SCREEN_SHARE_SOURCE,
    cameraDisplayName,
    type CaptionFontSize,
    type CaptionPosition,
    type PipCorner,
    type PipShape,
    type PipSize,
    type PresentationBackdrop,
    type PresentationBrandSnapshot,
    type PresentationCaptionConfig,
    type PresentationCaptionPacket,
    type PresentationFit,
    type PresentationLayout,
    type PresentationLowerThird,
    type PresentationPinnedQuote,
    type PresentationTransition,
} from "../services/presentation";

// Broadcast-grade stage renderer shared by the full-screen PresentationWindow and the operator's
// compact live preview in PresentationControls.tsx so preview and program output match 1:1.

export interface PresentationStageProps {
    cameras: string[];
    live: string | null;
    layout: PresentationLayout;
    fit: PresentationFit;
    showNames: boolean;
    streams: Record<string, MediaStream>;
    errors: Record<string, string>;
    compact?: boolean;
    onPick?: (camera: string) => void;
    // Studio enhancements:
    backdrop?: PresentationBackdrop;
    transition?: PresentationTransition;
    mirroredCameras?: string[];
    customLabels?: Record<string, string>;
    screenLabel?: string;
    pipCorner?: PipCorner;
    pipShape?: PipShape;
    pipSize?: PipSize;
    brand?: PresentationBrandSnapshot;
    brandWatermark?: boolean;
    lowerThird?: PresentationLowerThird;
    pinnedQuote?: PresentationPinnedQuote | null;
    captions?: PresentationCaptionConfig;
    captionPacket?: PresentationCaptionPacket | null;
}

const gridColumns = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4);

function backdropStyle(backdrop: PresentationBackdrop, brand?: PresentationBrandSnapshot): React.CSSProperties {
    const p = brand?.primaryColor || "#2563EB";
    const s = brand?.secondaryColor || "#0F172A";
    const a = brand?.accentColor || "#F59E0B";
    switch (backdrop) {
        case "brand-gradient":
            return {
                background: `radial-gradient(circle at 18% 18%, ${p}66 0%, transparent 48%), radial-gradient(circle at 86% 84%, ${a}44 0%, transparent 45%), linear-gradient(135deg, ${s} 0%, #090d16 100%)`,
            };
        case "studio-dark":
            return {
                background:
                    "radial-gradient(circle at 20% 10%, rgba(56,189,248,0.14) 0%, transparent 46%), radial-gradient(circle at 85% 90%, rgba(99,102,241,0.16) 0%, transparent 48%), linear-gradient(145deg, #090d16 0%, #111827 55%, #070b12 100%)",
            };
        case "midnight":
            return {
                background:
                    "radial-gradient(circle at 25% 15%, rgba(129,140,248,0.22) 0%, transparent 50%), linear-gradient(135deg, #07071a 0%, #171540 52%, #0a0a1f 100%)",
            };
        case "aurora":
            return {
                background:
                    "radial-gradient(circle at 15% 20%, rgba(16,185,129,0.25) 0%, transparent 46%), radial-gradient(circle at 82% 24%, rgba(56,189,248,0.22) 0%, transparent 44%), radial-gradient(circle at 60% 88%, rgba(168,85,247,0.22) 0%, transparent 46%), linear-gradient(145deg, #031117 0%, #0b1f2c 55%, #120d26 100%)",
            };
        case "black":
        default:
            return { backgroundColor: "#000000" };
    }
}

const Tile = ({
    camera,
    label,
    stream,
    error,
    fit,
    showName,
    compact,
    isLive,
    mirrored,
    framed,
    circle,
    onPick,
}: {
    camera: string;
    label: string;
    stream?: MediaStream;
    error?: string;
    fit: PresentationFit;
    showName: boolean;
    compact?: boolean;
    isLive?: boolean;
    mirrored?: boolean;
    framed?: boolean;
    circle?: boolean;
    onPick?: (camera: string) => void;
}) => {
    const isScreen = camera === SCREEN_SHARE_SOURCE;
    // Screen shares default to object-contain so text/code/slides are never cropped off the edges.
    const objectCls = isScreen ? "object-contain" : fit === "fill" ? "object-cover" : "object-contain";
    const radiusCls = circle
        ? "rounded-full"
        : framed
        ? compact
            ? "rounded-lg"
            : "rounded-2xl"
        : "";
    const ringCls = framed ? "ring-1 ring-white/15 shadow-2xl" : "";

    return (
        <div
            className={`relative w-full h-full min-w-0 min-h-0 overflow-hidden bg-black ${radiusCls} ${ringCls} ${
                onPick ? "cursor-pointer group" : ""
            }`}
            onClick={onPick ? () => onPick(camera) : undefined}
        >
            {stream ? (
                <video
                    autoPlay
                    muted
                    playsInline
                    className={`w-full h-full ${objectCls} ${mirrored && !isScreen ? "-scale-x-100" : ""}`}
                    ref={(el) => {
                        if (el && el.srcObject !== stream) el.srcObject = stream;
                    }}
                />
            ) : (
                <div
                    className="w-full h-full flex flex-col items-center justify-center gap-1 bg-neutral-900/95 text-white/60"
                    title={error}
                >
                    {isScreen ? (
                        <IoDesktopOutline className={compact ? "text-base" : "text-4xl"} />
                    ) : (
                        <IoVideocamOffOutline className={compact ? "text-base" : "text-4xl"} />
                    )}
                    <span className={compact ? "text-[10px]" : "text-lg"}>
                        {camera === PHONE_CAMERA_DEVICE
                            ? "Phone not connected"
                            : isScreen
                            ? "Connecting screen share…"
                            : cameraStatusText(error)}
                    </span>
                </div>
            )}
            {showName && !circle && (
                <span
                    className={`absolute left-0 bottom-0 m-[2%] rounded-md bg-black/65 backdrop-blur-md text-white font-medium truncate max-w-[90%] border border-white/10 ${
                        compact ? "px-1.5 py-0.5 text-[9px]" : "px-3 py-1 text-base"
                    }`}
                >
                    {label}
                </span>
            )}
            {onPick && isLive !== undefined && (
                <span
                    className={`absolute inset-0 pointer-events-none transition-shadow ${radiusCls} ${
                        isLive
                            ? "shadow-[inset_0_0_0_3px_rgb(239,68,68)]"
                            : "group-hover:shadow-[inset_0_0_0_2px_rgba(255,255,255,0.5)]"
                    }`}
                />
            )}
        </div>
    );
};

// Highlights the newest arriving words softly for a broadcast karaoke-reveal feel.
const KineticText: React.FC<{
    text: string;
    accentColor: string;
    highlightTail?: boolean;
}> = ({ text, accentColor, highlightTail }) => {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    if (!highlightTail || words.length <= 1) {
        return <>{text}</>;
    }
    const splitAt = Math.max(0, words.length - 2);
    return (
        <>
            <span>{words.slice(0, splitAt).join(" ")} </span>
            <span style={{ color: accentColor }} className="transition-colors duration-200">
                {words.slice(splitAt).join(" ")}
            </span>
        </>
    );
};

const LiveCaptionOverlay: React.FC<{
    config: PresentationCaptionConfig;
    packet: PresentationCaptionPacket | null | undefined;
    brand?: PresentationBrandSnapshot;
    speakerName?: string;
    compact?: boolean;
    hasLowerThird?: boolean;
}> = ({ config, packet, brand, speakerName, compact, hasLowerThird }) => {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!config.enabled || !packet?.active) return;
        const id = window.setInterval(() => setNow(Date.now()), 500);
        return () => window.clearInterval(id);
    }, [config.enabled, packet?.active]);

    if (!config.enabled) return null;

    const accent = brand?.accentColor || "#38bdf8";
    const primary = brand?.primaryColor || "#2563EB";
    const lines = packet?.lines ?? [];
    const interim = packet?.interim?.trim() ?? "";
    const latestLine = lines[lines.length - 1];
    const idleSec = packet?.updatedAt ? (now - packet.updatedAt) / 1000 : 999;
    const isFresh = Boolean(interim) || idleSec <= Math.max(2, config.autoHideSec);

    const fontCls: Record<CaptionFontSize, string> = compact
        ? { sm: "text-[9px] leading-snug", md: "text-[10.5px] leading-snug", lg: "text-[12px] leading-snug" }
        : { sm: "text-lg leading-snug", md: "text-2xl leading-snug", lg: "text-3xl leading-snug" };

    // 1. Side Transcript Rail (accessibility / sermon / lecture / keynote mode)
    if (config.style === "rail") {
        return (
            <div
                className={`absolute top-[4%] bottom-[4%] right-[2.5%] z-20 flex flex-col rounded-2xl bg-neutral-950/78 backdrop-blur-xl border border-white/15 shadow-2xl overflow-hidden pointer-events-none transition-opacity duration-300 ${
                    compact ? "w-[32%] p-2 gap-1" : "w-[27%] p-4 gap-2.5"
                }`}
            >
                <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
                    <span className={`flex items-center gap-1.5 font-semibold tracking-wide uppercase text-white/80 ${compact ? "text-[8px]" : "text-xs"}`}>
                        <span
                            className={`rounded-full ${packet?.speaking ? "animate-pulse" : ""}`}
                            style={{
                                width: compact ? 5 : 8,
                                height: compact ? 5 : 8,
                                backgroundColor: packet?.speaking ? "#22c55e" : accent,
                            }}
                        />
                        Live Transcript
                    </span>
                    {packet?.language && (
                        <span className={`uppercase font-mono text-white/45 ${compact ? "text-[7px]" : "text-[11px]"}`}>
                            {packet.language}
                        </span>
                    )}
                </div>
                <div className="flex-1 min-h-0 flex flex-col justify-end gap-1.5 overflow-hidden">
                    {lines.length === 0 && !interim ? (
                        <p className={`text-white/45 italic ${compact ? "text-[8.5px]" : "text-sm"}`}>
                            Listening for speech…
                        </p>
                    ) : (
                        <>
                            {lines.slice(-6).map((line, idx, arr) => {
                                const isLast = idx === arr.length - 1 && !interim;
                                return (
                                    <div
                                        key={line.id}
                                        className={`rounded-lg transition-all duration-300 ${
                                            isLast ? "bg-white/10 text-white" : "text-white/70"
                                        } ${compact ? "px-1.5 py-0.5 text-[8.5px]" : "px-2.5 py-1.5 text-base"}`}
                                    >
                                        <span className={`font-mono text-white/40 mr-1.5 ${compact ? "text-[7px]" : "text-xs"}`}>
                                            {line.timeLabel}
                                        </span>
                                        <span>{line.text}</span>
                                    </div>
                                );
                            })}
                            {interim && (
                                <div
                                    className={`rounded-lg bg-white/14 border border-white/15 text-white font-medium ${
                                        compact ? "px-1.5 py-0.5 text-[8.5px]" : "px-2.5 py-1.5 text-base"
                                    }`}
                                >
                                    <KineticText text={interim} accentColor={accent} highlightTail />
                                </div>
                            )}
                        </>
                    )}
                </div>
            </div>
        );
    }

    // For Cinema & Ribbon styles, fade gently when silent past autoHideSec (show listening hint in compact preview).
    const displayText = interim || (isFresh ? latestLine?.text : "") || "";
    if (!displayText && !compact) return null;

    const posCls: Record<CaptionPosition, string> = {
        top: compact ? "top-2" : "top-7",
        bottom:
            config.style === "ribbon"
                ? compact
                    ? "bottom-1.5"
                    : "bottom-5"
                : hasLowerThird
                ? compact
                    ? "bottom-9"
                    : "bottom-24"
                : compact
                ? "bottom-2.5"
                : "bottom-8",
    };

    // 2. Kinetic Lower-Third Ribbon
    if (config.style === "ribbon") {
        return (
            <div
                className={`absolute left-[3%] right-[3%] ${posCls[config.position]} z-20 pointer-events-none transition-all duration-300 ${
                    displayText ? "opacity-100 translate-y-0" : "opacity-65"
                }`}
            >
                <div
                    className={`flex items-center gap-2.5 rounded-xl bg-neutral-950/82 backdrop-blur-xl border border-white/15 shadow-2xl ${
                        compact ? "px-2.5 py-1.5" : "px-5 py-3"
                    }`}
                    style={{ borderLeftWidth: compact ? 3 : 5, borderLeftColor: primary }}
                >
                    <span className="flex items-end gap-[2px] shrink-0" style={{ height: compact ? 10 : 18 }}>
                        {[0.55, 1, 0.7].map((h, idx) => (
                            <span
                                key={idx}
                                className="rounded-full transition-all duration-150"
                                style={{
                                    width: compact ? 2 : 3.5,
                                    height: `${Math.round(
                                        (packet?.speaking ? Math.max(0.35, Math.min(1, (packet.level || 0.5) * h * 1.4)) : 0.25) * 100
                                    )}%`,
                                    backgroundColor: packet?.speaking ? accent : "rgba(255,255,255,0.4)",
                                }}
                            />
                        ))}
                    </span>
                    {config.showSpeaker && speakerName && (
                        <span
                            className={`shrink-0 font-bold uppercase tracking-wider rounded px-1.5 py-0.5 text-white ${
                                compact ? "text-[8px]" : "text-xs"
                            }`}
                            style={{ backgroundColor: `${primary}cc` }}
                        >
                            {speakerName}
                        </span>
                    )}
                    <p className={`flex-1 min-w-0 text-white font-medium line-clamp-2 ${fontCls[config.fontSize]}`}>
                        {displayText ? (
                            <KineticText text={displayText} accentColor={accent} highlightTail={Boolean(interim)} />
                        ) : (
                            <span className="text-white/45 italic">Live captions ready — speak to appear here</span>
                        )}
                    </p>
                </div>
            </div>
        );
    }

    // 3. Cinema Glass Karaoke Pill (default)
    return (
        <div
            className={`absolute left-1/2 -translate-x-1/2 ${posCls[config.position]} z-20 max-w-[82%] pointer-events-none transition-all duration-300 ${
                displayText ? "opacity-100 scale-100" : "opacity-65 scale-[0.98]"
            }`}
        >
            <div
                className={`inline-flex items-center gap-2 rounded-2xl bg-neutral-950/82 backdrop-blur-xl border border-white/15 shadow-[0_14px_40px_rgba(0,0,0,0.55)] text-center ${
                    compact ? "px-3 py-1" : "px-6 py-3"
                }`}
            >
                {packet?.speaking && (
                    <IoMicOutline
                        size={compact ? 10 : 18}
                        className="shrink-0 animate-pulse"
                        style={{ color: accent }}
                    />
                )}
                <p
                    className={`text-white font-semibold tracking-tight line-clamp-2 ${fontCls[config.fontSize]}`}
                    style={{ textShadow: "0 1px 6px rgba(0,0,0,0.65)" }}
                >
                    {config.showSpeaker && speakerName && displayText ? (
                        <span className="opacity-70 mr-1.5">{speakerName}:</span>
                    ) : null}
                    {displayText ? (
                        <KineticText text={displayText} accentColor={accent} highlightTail={Boolean(interim)} />
                    ) : (
                        <span className="text-white/50 font-normal italic">Live captions listening…</span>
                    )}
                </p>
            </div>
        </div>
    );
};

const PresentationStage = ({
    cameras,
    live,
    layout,
    fit,
    showNames,
    streams,
    errors,
    compact,
    onPick,
    backdrop = "studio-dark",
    transition = "fade",
    mirroredCameras = [],
    customLabels,
    screenLabel,
    pipCorner = "bottom-right",
    pipShape = "rounded",
    pipSize = "md",
    brand,
    brandWatermark = false,
    lowerThird,
    pinnedQuote,
    captions,
    captionPacket,
}: PresentationStageProps) => {
    const framed = backdrop !== "black";
    const gap = compact ? (framed ? "gap-1.5" : "gap-0.5") : framed ? "gap-3.5" : "gap-1";
    const pad = framed ? (compact ? "p-2" : "p-5") : "";
    const primaryColor = brand?.primaryColor || "#2563EB";
    const accentColor = brand?.accentColor || "#F59E0B";

    const onAir = live && cameras.includes(live) ? live : cameras[0] ?? null;
    const transitionKey = `${layout}:${onAir ?? "none"}:${cameras.join(",")}`;
    const animClass =
        transition === "fade"
            ? "animate-[bcStageFade_240ms_ease-out]"
            : transition === "slide"
            ? "animate-[bcStageSlide_260ms_cubic-bezier(0.22,1,0.36,1)]"
            : "";

    const renderTile = (camera: string, opts?: { circle?: boolean; isLiveOverride?: boolean; forceFramed?: boolean }) => (
        <Tile
            key={camera}
            camera={camera}
            label={cameraDisplayName(camera, customLabels, screenLabel)}
            stream={streams[camera]}
            error={errors[camera]}
            fit={fit}
            showName={showNames}
            compact={compact}
            mirrored={mirroredCameras.includes(camera)}
            framed={opts?.forceFramed ?? framed}
            circle={opts?.circle}
            isLive={
                onPick
                    ? opts?.isLiveOverride ?? (camera === onAir && layout !== "grid" && layout !== "side-by-side")
                    : undefined
            }
            onPick={onPick}
        />
    );

    const pipCornerCls: Record<PipCorner, string> = {
        "bottom-right": compact ? "bottom-2.5 right-2.5" : "bottom-7 right-7",
        "bottom-left": compact ? "bottom-2.5 left-2.5" : "bottom-7 left-7",
        "top-right": compact ? "top-2.5 right-2.5" : "top-7 right-7",
        "top-left": compact ? "top-2.5 left-2.5" : "top-7 left-7",
    };

    const pipWidthCls: Record<PipSize, string> =
        pipShape === "circle"
            ? { sm: "w-[18%] aspect-square", md: "w-[23%] aspect-square", lg: "w-[29%] aspect-square" }
            : { sm: "w-[22%] aspect-video", md: "w-[28%] aspect-video", lg: "w-[35%] aspect-video" };

    const watermarkCornerCls: Record<string, string> = {
        "top-left": compact ? "top-2 left-2" : "top-5 left-6",
        "top-right": compact ? "top-2 right-2" : "top-5 right-6",
        "bottom-left": compact ? "bottom-2 left-2" : "bottom-5 left-6",
        "bottom-right": compact ? "bottom-2 right-2" : "bottom-5 right-6",
    };

    const renderSources = () => {
        if (cameras.length === 0 || !onAir) {
            return (
                <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 text-white/55">
                    <IoVideocamOffOutline className={compact ? "text-xl" : "text-5xl"} />
                    <span className={compact ? "text-xs" : "text-2xl"}>No active source on stage</span>
                </div>
            );
        }

        if (layout === "single" || cameras.length === 1) {
            return <div className={`w-full h-full ${pad}`}>{renderTile(onAir)}</div>;
        }

        if (layout === "pip") {
            const insetCam = cameras.find((c) => c !== onAir) ?? cameras[1];
            return (
                <div className={`relative w-full h-full ${pad}`}>
                    <div className="w-full h-full">{renderTile(onAir)}</div>
                    {insetCam && (
                        <div
                            className={`absolute z-10 ${pipCornerCls[pipCorner]} ${pipWidthCls[pipSize]} transition-all duration-300`}
                            style={{
                                filter: "drop-shadow(0 16px 32px rgba(0,0,0,0.55))",
                            }}
                        >
                            <div
                                className={`w-full h-full ${
                                    pipShape === "circle" ? "rounded-full" : compact ? "rounded-lg" : "rounded-2xl"
                                } p-[2px]`}
                                style={{ backgroundColor: `${primaryColor}cc` }}
                            >
                                {renderTile(insetCam, {
                                    circle: pipShape === "circle",
                                    forceFramed: true,
                                    isLiveOverride: false,
                                })}
                            </div>
                        </div>
                    )}
                </div>
            );
        }

        if (layout === "side-by-side") {
            const pair = [onAir, ...cameras.filter((c) => c !== onAir)].slice(0, 2);
            return (
                <div className={`w-full h-full flex items-center justify-center ${pad} ${gap}`}>
                    {pair.map((c) => (
                        <div key={c} className="flex-1 min-w-0 aspect-video max-h-full">
                            {renderTile(c, { forceFramed: true })}
                        </div>
                    ))}
                </div>
            );
        }

        if (layout === "spotlight") {
            const others = cameras.filter((c) => c !== onAir);
            return (
                <div className={`w-full h-full flex ${pad} ${gap}`}>
                    <div className="flex-[3] min-w-0">{renderTile(onAir)}</div>
                    <div className={`flex-1 min-w-0 flex flex-col justify-center ${gap}`}>
                        {others.map((c) => (
                            <div key={c} className="w-full aspect-video max-h-full min-h-0">
                                {renderTile(c)}
                            </div>
                        ))}
                    </div>
                </div>
            );
        }

        const cols = gridColumns(cameras.length);
        const rows = Math.ceil(cameras.length / cols);
        return (
            <div
                className={`w-full h-full grid ${pad} ${gap}`}
                style={{
                    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                    gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
                }}
            >
                {cameras.map((c) => renderTile(c))}
            </div>
        );
    };

    const showLowerThird = Boolean(
        lowerThird?.enabled && (lowerThird.name.trim() || lowerThird.title.trim())
    );

    const captionRailOpen = Boolean(captions?.enabled && captions.style === "rail");

    return (
        <div
            className="relative w-full h-full overflow-hidden select-none"
            style={backdropStyle(backdrop, brand)}
        >
            <style>{`
                @keyframes bcStageFade { from { opacity: 0.28; transform: scale(0.992); } to { opacity: 1; transform: none; } }
                @keyframes bcStageSlide { from { opacity: 0.35; transform: translateX(18px); } to { opacity: 1; transform: none; } }
                @keyframes bcOverlayIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
            `}</style>

            {/* Primary video stage — narrows gracefully when Side Transcript Rail is open */}
            <div
                key={transitionKey}
                className={`h-full transition-all duration-300 ${animClass} ${
                    captionRailOpen ? (compact ? "w-[66%]" : "w-[71%]") : "w-full"
                }`}
            >
                {renderSources()}
            </div>

            {/* Brand Kit Watermark */}
            {brandWatermark && (brand?.logoUrl || brand?.name) && (
                <div
                    className={`absolute z-20 pointer-events-none flex items-center gap-2 ${
                        watermarkCornerCls[brand?.watermarkPosition || "top-right"]
                    }`}
                    style={{ opacity: brand?.watermarkOpacity ?? 0.88 }}
                >
                    {brand?.logoUrl ? (
                        <img
                            src={brand.logoUrl}
                            alt={brand.name || "Brand"}
                            className="object-contain drop-shadow-lg"
                            style={{
                                maxHeight: compact ? 22 : Math.round((brand.watermarkSize || 0.09) * 520),
                                maxWidth: compact ? 64 : Math.round((brand.watermarkSize || 0.09) * 1400),
                            }}
                        />
                    ) : (
                        <span
                            className={`rounded-lg bg-black/55 backdrop-blur-md border border-white/15 font-bold tracking-tight text-white shadow-lg ${
                                compact ? "px-2 py-0.5 text-[9px]" : "px-3.5 py-1.5 text-base"
                            }`}
                            style={{ fontFamily: brand?.headingFont }}
                        >
                            {brand?.name}
                        </span>
                    )}
                </div>
            )}

            {/* Animated Broadcast Lower-Third */}
            {showLowerThird && lowerThird && (
                <div
                    className={`absolute left-[3%] z-20 pointer-events-none animate-[bcOverlayIn_280ms_ease-out] ${
                        compact ? "bottom-2.5 max-w-[68%]" : "bottom-7 max-w-[48%]"
                    }`}
                >
                    {lowerThird.style === "brand" ? (
                        <div
                            className={`rounded-xl shadow-2xl overflow-hidden border border-white/15 ${
                                compact ? "px-2.5 py-1" : "px-5 py-3"
                            }`}
                            style={{
                                background: `linear-gradient(125deg, ${primaryColor}ee 0%, ${brand?.secondaryColor || "#0f172a"}f0 100%)`,
                            }}
                        >
                            {lowerThird.name && (
                                <p
                                    className={`font-bold text-white leading-tight truncate ${
                                        compact ? "text-[10px]" : "text-2xl"
                                    }`}
                                    style={{ fontFamily: brand?.headingFont }}
                                >
                                    {lowerThird.name}
                                </p>
                            )}
                            {lowerThird.title && (
                                <p
                                    className={`text-white/85 font-medium truncate ${
                                        compact ? "text-[8.5px]" : "text-sm mt-0.5"
                                    }`}
                                    style={{ fontFamily: brand?.bodyFont }}
                                >
                                    {lowerThird.title}
                                </p>
                            )}
                        </div>
                    ) : lowerThird.style === "minimal" ? (
                        <div
                            className={`pl-3 border-l-4 ${compact ? "py-0.5" : "py-1"}`}
                            style={{
                                borderColor: accentColor,
                                textShadow: "0 2px 10px rgba(0,0,0,0.85)",
                            }}
                        >
                            {lowerThird.name && (
                                <p
                                    className={`font-bold text-white leading-tight ${
                                        compact ? "text-[10.5px]" : "text-2xl"
                                    }`}
                                    style={{ fontFamily: brand?.headingFont }}
                                >
                                    {lowerThird.name}
                                </p>
                            )}
                            {lowerThird.title && (
                                <p className={`text-white/85 font-medium ${compact ? "text-[8.5px]" : "text-base"}`}>
                                    {lowerThird.title}
                                </p>
                            )}
                        </div>
                    ) : (
                        <div
                            className={`flex items-stretch rounded-xl bg-neutral-950/78 backdrop-blur-xl border border-white/15 shadow-2xl overflow-hidden`}
                        >
                            <div
                                className={compact ? "w-1" : "w-1.5"}
                                style={{ backgroundColor: accentColor }}
                            />
                            <div className={compact ? "px-2.5 py-1" : "px-5 py-3"}>
                                {lowerThird.name && (
                                    <p
                                        className={`font-bold text-white leading-tight ${
                                            compact ? "text-[10px]" : "text-2xl"
                                        }`}
                                        style={{ fontFamily: brand?.headingFont }}
                                    >
                                        {lowerThird.name}
                                    </p>
                                )}
                                {lowerThird.title && (
                                    <p
                                        className={`text-white/75 font-medium ${
                                            compact ? "text-[8.5px]" : "text-sm mt-0.5"
                                        }`}
                                        style={{ fontFamily: brand?.bodyFont }}
                                    >
                                        {lowerThird.title}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* Pin-to-Stage Spotlight Quote Card */}
            {pinnedQuote && pinnedQuote.text.trim() && (
                <div
                    className={`absolute left-1/2 -translate-x-1/2 z-30 pointer-events-none animate-[bcOverlayIn_280ms_ease-out] ${
                        compact ? "top-3 max-w-[76%]" : "top-10 max-w-[66%]"
                    }`}
                >
                    <div
                        className={`rounded-2xl bg-neutral-950/86 backdrop-blur-2xl border border-white/20 shadow-[0_24px_60px_rgba(0,0,0,0.65)] ${
                            compact ? "px-3 py-2" : "px-7 py-5"
                        }`}
                        style={{ borderTopWidth: compact ? 2 : 4, borderTopColor: accentColor }}
                    >
                        <p
                            className={`font-semibold text-white leading-snug ${
                                compact ? "text-[10px]" : "text-2xl"
                            }`}
                            style={{ fontFamily: brand?.headingFont }}
                        >
                            <span style={{ color: accentColor }} className="mr-1 font-serif">
                                &ldquo;
                            </span>
                            {pinnedQuote.text.trim()}
                            <span style={{ color: accentColor }} className="ml-1 font-serif">
                                &rdquo;
                            </span>
                        </p>
                        {(pinnedQuote.author || pinnedQuote.timestamp) && (
                            <div
                                className={`flex items-center justify-between gap-3 text-white/65 font-medium ${
                                    compact ? "mt-1 text-[8px]" : "mt-2.5 text-sm"
                                }`}
                            >
                                <span>{pinnedQuote.author ? `— ${pinnedQuote.author}` : ""}</span>
                                {pinnedQuote.timestamp && (
                                    <span className="font-mono opacity-75">{pinnedQuote.timestamp}</span>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Live Broadcast Speech-to-Text Captions */}
            {captions && (
                <LiveCaptionOverlay
                    config={captions}
                    packet={captionPacket}
                    brand={brand}
                    speakerName={lowerThird?.name || brand?.name || ""}
                    compact={compact}
                    hasLowerThird={showLowerThird}
                />
            )}
        </div>
    );
};

export default PresentationStage;
