// services/presentationTranscript.ts
//
// Smooth, 100% offline live speech-to-text & broadcast captioning engine for Briefcast Live Studio.
// Runs independently of modal mount state (closing the Screen Options modal keeps live captions
// streaming seamlessly to PresentationWindow via lightweight `presentation-caption` packets).
//
// Pipeline:
//   Mic (16kHz mono PCM)
//     -> speech-band (100–3800 Hz) + zero-crossing VAD with adaptive noise floor
//     -> rolling Whisper (`transcribe_doc_audio`) previews + optional Web Speech instant interim
//     -> smooth word-by-word progressive reveal ticker (22ms cadence)
//     -> optional sub-2ms offline Harper grammar/spelling/punctuation polish on committed lines
//     -> timestamped transcript log (Copy, Export .srt/.txt, and 1-click Pin Quote to Stage).

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DICTATION_LANGUAGES } from "../hooks/useDocDictation";
import { isLikelyHallucination, stripNonSpeech } from "../utils/dictationText";
import { applyAllLintsLocally, checkGrammarText } from "../utils/grammarCheck";
import { loadSettings } from "../utils/appSettings";
import { trackEvent } from "../utils/telemetry";
import {
    broadcastCaptionPacket,
    registerPresentationHooks,
    updateCaptionsConfig,
    type PresentationCaptionLine,
    type PresentationCaptionPacket,
} from "./presentation";

export type LiveCaptionPhase = "idle" | "starting" | "listening" | "finishing";

export interface TranscriptEntry {
    id: string;
    text: string;
    startSec: number;
    endSec: number;
    timeLabel: string;
    createdAt: number;
}

export interface LiveTranscriptSnapshot {
    phase: LiveCaptionPhase;
    speaking: boolean;
    level: number;
    interim: string;
    entries: TranscriptEntry[];
    language: string;
    detectedLanguage: string | null;
    grammarPolish: boolean;
    message: string | null;
    updatedAt: number;
}

const SAMPLE_RATE = 16000;
const FRAME_SIZE = 1024;
const PRE_ROLL_MS = 140;
const END_SILENCE_MS = 280;
const CLAUSE_MAX_MS = 1250;
const CLAUSE_SILENCE_MS = 180;
const SOFT_MAX_MS = 2600;
const SOFT_SILENCE_MS = 125;
const HARD_MAX_MS = 4600;
const MIN_SPEECH_MS = 220;
const PREVIEW_MIN_SPEECH_MS = 240;
const PREVIEW_INTERVAL_MS = 340;
const WORD_TICK_MS = 22;
const LANG_STORAGE_KEY = "briefcast.presentation.captionLang";
const POLISH_STORAGE_KEY = "briefcast.presentation.captionGrammarPolish";

let webSpeechUnavailable = false;

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;
interface SpeechRecognitionLike {
    continuous: boolean;
    interimResults: boolean;
    lang: string;
    onresult:
        | ((event: {
              resultIndex: number;
              results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
          }) => void)
        | null;
    onerror: ((event: { error: string }) => void) | null;
    onend: (() => void) | null;
    start: () => void;
    stop: () => void;
    abort: () => void;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
    if (webSpeechUnavailable || typeof window === "undefined") return null;
    const w = window as typeof window & {
        SpeechRecognition?: SpeechRecognitionCtor;
        webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function readStoredLang(): string {
    try {
        const stored = localStorage.getItem(LANG_STORAGE_KEY);
        if (stored && DICTATION_LANGUAGES.some((l) => l.code === stored)) return stored;
    } catch {
        // ignore
    }
    return "en";
}

function readStoredPolish(): boolean {
    try {
        const stored = localStorage.getItem(POLISH_STORAGE_KEY);
        if (stored === "0") return false;
    } catch {
        // ignore
    }
    return true;
}

function formatClock(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function formatSrtTime(sec: number): string {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    const rem = ms % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(rem).padStart(3, "0")}`;
}

export function formatTranscriptSrt(entries: TranscriptEntry[]): string {
    return entries
        .filter((e) => e.text.trim().length > 0)
        .map((e, i) => {
            const start = e.startSec;
            const end = Math.max(start + 1.2, e.endSec);
            return `${i + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${e.text.trim()}\n`;
        })
        .join("\n");
}

export function formatTranscriptPlainText(entries: TranscriptEntry[]): string {
    return entries
        .filter((e) => e.text.trim().length > 0)
        .map((e) => `[${e.timeLabel}] ${e.text.trim()}`)
        .join("\n");
}

function encodeWav(samples: Float32Array): Uint8Array {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeString = (offset: number, s: string) => {
        for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeString(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeString(8, "WAVE");
    writeString(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeString(36, "data");
    view.setUint32(40, samples.length * 2, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
        const s = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Uint8Array(buffer);
}

function encodeWavBase64(samples: Float32Array): string {
    const bytes = encodeWav(samples);
    let binary = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
}

function downsample(input: Float32Array, fromRate: number): Float32Array {
    if (fromRate === SAMPLE_RATE) return new Float32Array(input);
    const ratio = fromRate / SAMPLE_RATE;
    const out = new Float32Array(Math.floor(input.length / ratio));
    for (let i = 0; i < out.length; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(input.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = start; j < end; j++) sum += input[j];
        out[i] = sum / Math.max(1, end - start);
    }
    return out;
}

function concat(frames: Float32Array[]): Float32Array {
    const out = new Float32Array(frames.reduce((n, f) => n + f.length, 0));
    let offset = 0;
    for (const f of frames) {
        out.set(f, offset);
        offset += f.length;
    }
    return out;
}

function analyzeSpeechFrame(frame: Float32Array): { bandRms: number; zcr: number } {
    const n = frame.length;
    if (n === 0) return { bandRms: 0, zcr: 0 };
    let mean = 0;
    for (let i = 0; i < n; i++) mean += frame[i];
    mean /= n;

    const hpAlpha = 0.955;
    const lpAlpha = 0.62;
    let prevX = frame[0] - mean;
    let hpY = 0;
    let lpY = 0;
    let prevLpY = 0;
    let sumSq = 0;
    let zeroCrossings = 0;

    for (let i = 0; i < n; i++) {
        const x = frame[i] - mean;
        hpY = hpAlpha * (hpY + x - prevX);
        prevX = x;
        lpY = lpY + lpAlpha * (hpY - lpY);
        sumSq += lpY * lpY;
        if (i > 0 && ((lpY >= 0 && prevLpY < 0) || (lpY < 0 && prevLpY >= 0))) {
            zeroCrossings++;
        }
        prevLpY = lpY;
    }
    return { bandRms: Math.sqrt(sumSq / n), zcr: zeroCrossings / n };
}

interface ActiveAudioSession {
    stream: MediaStream;
    ctx: AudioContext;
    processor: ScriptProcessorNode;
    recognition: SpeechRecognitionLike | null;
    flush: () => void;
}

let snap: LiveTranscriptSnapshot = {
    phase: "idle",
    speaking: false,
    level: 0,
    interim: "",
    entries: [],
    language: readStoredLang(),
    detectedLanguage: null,
    grammarPolish: readStoredPolish(),
    message: null,
    updatedAt: 0,
};

let session: ActiveAudioSession | null = null;
let sessionStartMs = 0;
let queue: Promise<void> = Promise.resolve();
let previewRun: Promise<unknown> = Promise.resolve();
let latestPreview: {
    segmentId: number;
    speechMs: number;
    lang: string;
    promise: Promise<{ text: string; language: string | null } | null>;
} | null = null;
let pendingCount = 0;
let webSpeechLive = false;
let msgTimer: number | null = null;
let entrySeq = 0;
let previewTargetWords: string[] = [];
let previewShownCount = 0;
let previewTickTimer: number | null = null;
let lastLevelEmitAt = 0;
let unlistenModelProgress: (() => void) | null = null;

const listeners = new Set<() => void>();

function toCaptionPacket(s: LiveTranscriptSnapshot): PresentationCaptionPacket {
    const recent: PresentationCaptionLine[] = s.entries.slice(-12).map((e) => ({
        id: e.id,
        text: e.text,
        timeLabel: e.timeLabel,
        createdAt: e.createdAt,
    }));
    return {
        active: s.phase === "listening" || s.phase === "finishing",
        speaking: s.speaking,
        interim: s.interim,
        lines: recent,
        level: s.level,
        language: s.detectedLanguage ?? (s.language === "auto" ? null : s.language),
        updatedAt: s.updatedAt,
    };
}

function emitUpdate(broadcast = true) {
    for (const l of listeners) l();
    if (broadcast) {
        broadcastCaptionPacket(toCaptionPacket(snap));
    }
}

function setSnap(patch: Partial<LiveTranscriptSnapshot>, broadcast = true) {
    snap = { ...snap, ...patch };
    emitUpdate(broadcast);
}

function flashMessage(text: string | null, ms = 4200) {
    if (msgTimer !== null) {
        window.clearTimeout(msgTimer);
        msgTimer = null;
    }
    setSnap({ message: text }, false);
    if (text && ms > 0) {
        msgTimer = window.setTimeout(() => setSnap({ message: null }, false), ms);
    }
}

function clearPreviewTicker() {
    if (previewTickTimer !== null) {
        window.clearTimeout(previewTickTimer);
        previewTickTimer = null;
    }
}

function setInterimImmediate(text: string) {
    clearPreviewTicker();
    const cleaned = text.trim();
    previewTargetWords = cleaned ? cleaned.split(/\s+/) : [];
    previewShownCount = previewTargetWords.length;
    setSnap({ interim: cleaned, updatedAt: Date.now() }, true);
}

function streamInterimWords(fullText: string) {
    const cleaned = fullText.trim();
    if (!cleaned) {
        setInterimImmediate("");
        return;
    }
    const nextWords = cleaned.split(/\s+/);
    let common = 0;
    const maxCheck = Math.min(previewShownCount, previewTargetWords.length, nextWords.length);
    while (common < maxCheck && previewTargetWords[common] === nextWords[common]) {
        common++;
    }
    previewTargetWords = nextWords;
    previewShownCount = Math.max(1, common + 1);
    setSnap({ interim: nextWords.slice(0, previewShownCount).join(" "), updatedAt: Date.now() }, true);

    clearPreviewTicker();
    const step = () => {
        if (previewShownCount < previewTargetWords.length) {
            previewShownCount += 1;
            setSnap(
                { interim: previewTargetWords.slice(0, previewShownCount).join(" "), updatedAt: Date.now() },
                true
            );
            previewTickTimer = window.setTimeout(step, WORD_TICK_MS);
        } else {
            previewTickTimer = null;
        }
    };
    if (previewShownCount < nextWords.length) {
        previewTickTimer = window.setTimeout(step, WORD_TICK_MS);
    }
}

async function maybePolishEnglish(text: string, lang: string): Promise<string> {
    if (!snap.grammarPolish) return text;
    if (lang !== "en" && lang !== "auto") return text;
    if (text.trim().length < 4) return text;
    try {
        const dialect = loadSettings().grammarDialect ?? "american";
        const result = await checkGrammarText(text, dialect);
        const safe = result.lints.filter(
            (l) =>
                l.suggestions.length > 0 &&
                (l.category === "spelling" ||
                    l.category === "capitalization" ||
                    l.category === "punctuation")
        );
        if (safe.length === 0) return text;
        const polished = applyAllLintsLocally(text, safe).trim();
        return polished || text;
    } catch {
        return text;
    }
}

function updatePending(delta: number) {
    pendingCount = Math.max(0, pendingCount + delta);
    if (pendingCount === 0 && !session) {
        setSnap({ phase: "idle", speaking: false, level: 0 }, true);
    }
}

async function commitUtterance(
    samples: Float32Array,
    speechMs: number,
    startSec: number,
    reusePreview?: Promise<{ text: string; language: string | null } | null>
) {
    const lang = snap.language;
    const precedingText = snap.entries
        .slice(-3)
        .map((e) => e.text)
        .join(" ");
    try {
        let result: { text: string; language: string | null } | null = null;
        if (reusePreview) {
            result = await reusePreview;
        }
        if (!result) {
            result = await invoke<{ text: string; language: string | null }>("transcribe_doc_audio", {
                audioBase64: encodeWavBase64(samples),
                mimeType: "audio/wav",
                language: lang,
                prompt: precedingText ? precedingText.slice(-180) : null,
            });
        }
        if (!result) return;
        if (lang === "auto" && result.language) {
            setSnap({ detectedLanguage: result.language }, false);
        }
        if (isLikelyHallucination(result.text, speechMs, { precedingText })) {
            if (pendingCount <= 1) setInterimImmediate("");
            return;
        }
        const cleaned = stripNonSpeech(result.text).replace(/\s+/g, " ").trim();
        if (!cleaned) {
            if (pendingCount <= 1) setInterimImmediate("");
            return;
        }
        const effectiveLang = lang === "auto" ? result.language ?? "en" : lang;
        const finalText = await maybePolishEnglish(cleaned, effectiveLang);
        const now = Date.now();
        const endSec = Math.max(startSec + speechMs / 1000, (now - sessionStartMs) / 1000);
        const entry: TranscriptEntry = {
            id: `tr-${++entrySeq}-${now}`,
            text: finalText,
            startSec,
            endSec,
            timeLabel: formatClock(startSec),
            createdAt: now,
        };
        clearPreviewTicker();
        previewTargetWords = [];
        previewShownCount = 0;
        setSnap(
            {
                interim: "",
                entries: [...snap.entries.slice(-199), entry],
                updatedAt: now,
            },
            true
        );
    } catch (err) {
        console.error("Live Studio caption chunk failed:", err);
        setInterimImmediate("");
        flashMessage(err instanceof Error ? err.message : String(err), 5500);
    }
}

export async function startLiveCaptions(): Promise<void> {
    if (session || snap.phase === "starting") return;
    setSnap({ phase: "starting", message: null }, true);
    updateCaptionsConfig({ enabled: true });

    let stream: MediaStream | null = null;
    try {
        if (!unlistenModelProgress) {
            unlistenModelProgress = await listen<{ progress?: number; status?: string }>(
                "whisper-model-progress",
                (e) => {
                    const p = e.payload?.progress;
                    if (typeof p === "number" && p < 100) {
                        flashMessage(`Downloading offline speech model (${Math.round(p)}%)…`, 0);
                    }
                }
            );
        }

        const ready = await invoke<boolean>("is_whisper_model_ready").catch(() => false);
        if (!ready) {
            flashMessage("Downloading offline speech model (one-time)…", 0);
            await invoke("ensure_whisper_model");
            flashMessage("Offline speech model ready", 2000);
        }

        stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                channelCount: 1,
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
            },
        });

        const AudioCtx =
            window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        let ctx: AudioContext;
        try {
            ctx = new AudioCtx({ sampleRate: SAMPLE_RATE });
        } catch {
            ctx = new AudioCtx();
        }
        if (ctx.state === "suspended") await ctx.resume();

        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(FRAME_SIZE, 1, 1);
        const silenceGain = ctx.createGain();
        silenceGain.gain.value = 0;

        const frameMs = (FRAME_SIZE / ctx.sampleRate) * 1000;
        const preRollFrames = Math.max(1, Math.ceil(PRE_ROLL_MS / frameMs));
        const preRoll: Float32Array[] = [];
        let collected: Float32Array[] = [];
        let inSpeech = false;
        let speechMs = 0;
        let silenceMs = 0;
        let noiseFloor = 0.008;
        let segmentId = 0;
        let segmentStartSec = 0;
        let previewInFlight = false;
        let lastPreviewAt = 0;
        let previewSeq = 0;
        sessionStartMs = sessionStartMs || Date.now();

        const schedulePreview = (segId: number, currentSpeechMs: number, framesSnapshot: Float32Array[]) => {
            if (previewInFlight || webSpeechLive) return;
            previewInFlight = true;
            lastPreviewAt = performance.now();
            const mySeq = ++previewSeq;
            const samples = concat(framesSnapshot);
            const lang = snap.language;

            const runPromise = previewRun
                .then(async (): Promise<{ text: string; language: string | null } | null> => {
                    if (!session || segId !== segmentId) return null;
                    try {
                        const res = await invoke<{ text: string; language: string | null }>("transcribe_doc_audio", {
                            audioBase64: encodeWavBase64(samples),
                            mimeType: "audio/wav",
                            language: lang,
                            prompt: null,
                        });
                        if (!session || segId !== segmentId || mySeq !== previewSeq) return res;
                        const cleaned = stripNonSpeech(res.text).replace(/\s+/g, " ").trim();
                        if (cleaned && !isLikelyHallucination(cleaned, currentSpeechMs, {})) {
                            streamInterimWords(cleaned);
                        }
                        return res;
                    } catch {
                        return null;
                    }
                })
                .finally(() => {
                    previewInFlight = false;
                });

            previewRun = runPromise;
            latestPreview = { segmentId: segId, speechMs: currentSpeechMs, lang, promise: runPromise };
        };

        const commitSegment = () => {
            if (!inSpeech) return;
            const hadEnough = speechMs >= MIN_SPEECH_MS;
            const frames = collected;
            const durMs = speechMs;
            const segId = segmentId;
            const startSec = segmentStartSec;
            collected = [];
            inSpeech = false;
            speechMs = 0;
            silenceMs = 0;
            setSnap({ speaking: false }, true);

            if (!hadEnough) {
                setInterimImmediate("");
                return;
            }
            const samples = concat(frames);
            const lp = latestPreview;
            const reusePreview =
                lp && lp.segmentId === segId && durMs - lp.speechMs <= 260 && lp.lang === snap.language
                    ? lp.promise
                    : undefined;
            latestPreview = null;

            updatePending(1);
            queue = queue
                .then(() => commitUtterance(samples, durMs, startSec, reusePreview))
                .finally(() => updatePending(-1));
        };

        processor.onaudioprocess = (ev) => {
            const raw = ev.inputBuffer.getChannelData(0);
            const frame = downsample(raw, ctx.sampleRate);
            const { bandRms, zcr } = analyzeSpeechFrame(frame);

            const now = performance.now();
            const levelNorm = Math.min(1, bandRms / 0.14);
            if (now - lastLevelEmitAt > 120) {
                lastLevelEmitAt = now;
                setSnap({ level: Math.round(levelNorm * 20) / 20 }, inSpeech);
            }

            const startThresh = Math.max(0.013, noiseFloor * 2.5);
            const keepThresh = Math.max(0.0085, noiseFloor * 1.75);
            const speechLike = zcr >= 0.012 && zcr <= 0.42;

            if (!inSpeech) {
                preRoll.push(frame);
                if (preRoll.length > preRollFrames) preRoll.shift();
                if (bandRms < startThresh) {
                    noiseFloor = noiseFloor * 0.96 + bandRms * 0.04;
                }
                if (bandRms >= startThresh && speechLike) {
                    inSpeech = true;
                    segmentId++;
                    segmentStartSec = Math.max(0, (Date.now() - sessionStartMs) / 1000);
                    collected = [...preRoll];
                    preRoll.length = 0;
                    speechMs = frameMs;
                    silenceMs = 0;
                    lastPreviewAt = 0;
                    setSnap({ speaking: true }, true);
                }
            } else {
                collected.push(frame);
                if (bandRms >= keepThresh && speechLike) {
                    speechMs += frameMs;
                    silenceMs = 0;
                } else {
                    silenceMs += frameMs;
                }

                if (
                    speechMs >= PREVIEW_MIN_SPEECH_MS &&
                    silenceMs < 160 &&
                    now - lastPreviewAt >= PREVIEW_INTERVAL_MS
                ) {
                    schedulePreview(segmentId, speechMs, collected.slice());
                }

                const shouldCommit =
                    silenceMs >= END_SILENCE_MS ||
                    (speechMs >= CLAUSE_MAX_MS && silenceMs >= CLAUSE_SILENCE_MS) ||
                    (speechMs >= SOFT_MAX_MS && silenceMs >= SOFT_SILENCE_MS) ||
                    speechMs >= HARD_MAX_MS;

                if (shouldCommit) {
                    commitSegment();
                }
            }
        };

        source.connect(processor);
        processor.connect(silenceGain);
        silenceGain.connect(ctx.destination);

        // Optional Web Speech API instant interim overlay when supported by the OS WebView.
        let recognition: SpeechRecognitionLike | null = null;
        const RecCtor = getSpeechRecognitionCtor();
        if (RecCtor) {
            try {
                const rec = new RecCtor();
                rec.continuous = true;
                rec.interimResults = true;
                rec.lang = snap.language === "auto" ? navigator.language || "en-US" : snap.language;
                rec.onresult = (e) => {
                    if (!session) return;
                    let interimText = "";
                    for (let i = e.resultIndex; i < e.results.length; i++) {
                        if (!e.results[i].isFinal) {
                            interimText += e.results[i][0]?.transcript ?? "";
                        }
                    }
                    if (interimText.trim()) {
                        webSpeechLive = true;
                        streamInterimWords(interimText.trim());
                    }
                };
                rec.onerror = (e) => {
                    if (e.error === "service-not-allowed" || e.error === "not-allowed" || e.error === "network") {
                        webSpeechUnavailable = true;
                        webSpeechLive = false;
                        try {
                            rec.abort();
                        } catch {
                            // ignore
                        }
                    }
                };
                rec.onend = () => {
                    webSpeechLive = false;
                };
                rec.start();
                recognition = rec;
            } catch {
                recognition = null;
            }
        }

        session = { stream, ctx, processor, recognition, flush: commitSegment };
        setSnap({ phase: "listening", speaking: false, message: null, updatedAt: Date.now() }, true);
        trackEvent("live_studio_captions_started", {
            language: snap.language,
            grammarPolish: snap.grammarPolish,
        });
    } catch (err) {
        stream?.getTracks().forEach((t) => t.stop());
        updateCaptionsConfig({ enabled: false });
        setSnap({ phase: "idle", speaking: false, level: 0 }, true);
        flashMessage(err instanceof Error ? err.message : String(err), 6000);
    }
}

export function stopLiveCaptions(): void {
    const active = session;
    session = null;
    webSpeechLive = false;
    updateCaptionsConfig({ enabled: false });
    if (active) {
        try {
            active.flush();
        } catch {
            // ignore
        }
        try {
            active.recognition?.abort();
        } catch {
            // ignore
        }
        try {
            active.processor.disconnect();
        } catch {
            // ignore
        }
        try {
            void active.ctx.close();
        } catch {
            // ignore
        }
        active.stream.getTracks().forEach((t) => t.stop());
    }
    clearPreviewTicker();
    if (pendingCount > 0) {
        setSnap({ phase: "finishing", speaking: false, level: 0 }, true);
    } else {
        setSnap({ phase: "idle", speaking: false, level: 0, interim: "" }, true);
    }
}

export function toggleLiveCaptions(): void {
    if (session || snap.phase === "starting" || snap.phase === "listening") {
        stopLiveCaptions();
    } else {
        void startLiveCaptions();
    }
}

export function setLiveCaptionLanguage(code: string): void {
    try {
        localStorage.setItem(LANG_STORAGE_KEY, code);
    } catch {
        // ignore
    }
    setSnap({ language: code, detectedLanguage: null }, true);
}

export function setLiveCaptionGrammarPolish(enabled: boolean): void {
    try {
        localStorage.setItem(POLISH_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
        // ignore
    }
    setSnap({ grammarPolish: enabled }, false);
}

export function clearLiveTranscript(): void {
    sessionStartMs = Date.now();
    setSnap({ entries: [], interim: "", updatedAt: Date.now() }, true);
}

export function getLiveTranscriptSnapshot(): LiveTranscriptSnapshot {
    return snap;
}

export function getCurrentCaptionPacket(): PresentationCaptionPacket {
    return toCaptionPacket(snap);
}

export function subscribeLiveTranscript(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function usePresentationTranscript(): LiveTranscriptSnapshot {
    return useSyncExternalStore(
        subscribeLiveTranscript,
        getLiveTranscriptSnapshot,
        getLiveTranscriptSnapshot
    );
}

// Wire hotkey (`C`), on-stage Hover HUD, and Phone Director caption toggle cleanly.
registerPresentationHooks({
    toggleCaptions: toggleLiveCaptions,
});
