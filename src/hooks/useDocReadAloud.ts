// hooks/useDocReadAloud.ts
//
// Reads selected text or an entire document aloud in Docs using Briefcast's offline Kokoro-82M
// neural voice engine (src-tauri/src/commands/tts.rs -> tts_speak) and the user's default TTS
// setup from Settings.
//
// Engineered for continuous, zero-pause playback:
//   - Rolling multi-chunk background lookahead queue (up to 4 chunks buffered ahead in strict
//     priority order while audio plays, so CPU idle time builds a deep cushion before short
//     headings/lines arrive).
//   - Dual `<audio>` pre-buffering: the next chunk's WAV is preloaded into a standby `<audio>`
//     element before the current chunk finishes, swapping in <2ms on `ended` with no
//     "Preparing voice..." flash or gap.
//   - Gentle smooth auto-scrolling (configurable in Settings and right in the Read Aloud pill)
//     that follows the spoken line when it nears the bottom of the viewport and yields politely
//     whenever the user manually scrolls.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  cancelTts,
  cancelTtsDownload,
  downloadTts,
  isCancelled,
  keepTtsWarm,
  onTtsDownload,
  readDefaultTtsSetup,
  scheduleTtsRelease,
  ttsSpeak,
  ttsStatus,
  type SpokenFile,
  type TtsDefaults,
} from "../utils/aiVoice";
import {
  loadSettings,
  SETTINGS_CHANGED_DOM_EVENT,
  updateSettings,
  type AppSettings,
} from "../utils/appSettings";
import { chunkSpeechText, tokenIndexForProgress, type ReadAloudChunk } from "../utils/docReadAloud";
import {
  autoScrollToReadAloudPosition,
  findScrollParent,
  scrollToReadAloudPosition,
  setReadAloudHighlight,
  type ReadAloudRange,
} from "../utils/docReadAloudExtension";

export type ReadAloudPhase = "idle" | "needs-download" | "downloading" | "generating" | "playing" | "paused";
export type ReadAloudSource = "selection" | "document";

export interface DocReadAloudController {
  phase: ReadAloudPhase;
  source: ReadAloudSource;
  activeText: string | null;
  chunkIndex: number;
  totalChunks: number;
  canLocate: boolean;
  autoScroll: boolean;
  toggleAutoScroll: () => void;
  speed: number;
  voice: string;
  setSpeed: (speed: number) => void;
  setVoice: (voiceId: string) => void;
  downloadMb: number;
  downloadProgress: { downloaded: number; total: number } | null;
  error: string | null;
  speak: (text: string) => void;
  speakChunks: (chunks: ReadAloudChunk[], source?: ReadAloudSource) => void;
  togglePause: () => void;
  nextChunk: () => void;
  prevChunk: () => void;
  scrollToCurrent: () => void;
  stop: () => void;
  confirmDownload: () => void;
  cancelDownload: () => void;
  dismissPrompt: () => void;
  clearError: () => void;
}

// Keep up to 4 upcoming chunks synthesized ahead in strict priority order (i+1 first, then i+2..i+4)
// so short headings or rapid sections never stall playback waiting for Kokoro synthesis.
const PREFETCH_AHEAD = 4;
const MANUAL_SCROLL_GRACE_MS = 4000;
const AUTO_SCROLL_THROTTLE_MS = 380;

function chunkRangeOf(chunk: ReadAloudChunk | undefined): ReadAloudRange | null {
  if (!chunk || chunk.from === null || chunk.to === null || chunk.to <= chunk.from) return null;
  return { from: chunk.from, to: chunk.to, isAtom: chunk.isAtomBlock };
}

function tokenRangeOf(chunk: ReadAloudChunk | undefined, tokenIdx: number): ReadAloudRange | null {
  if (!chunk || tokenIdx < 0 || tokenIdx >= chunk.tokens.length) return null;
  const tok = chunk.tokens[tokenIdx];
  if (tok.from === null || tok.to === null || tok.to <= tok.from) return null;
  return { from: tok.from, to: tok.to, isAtom: tok.isAtom };
}

export default function useDocReadAloud(editor: Editor | null): DocReadAloudController {
  const [phase, setPhase] = useState<ReadAloudPhase>("idle");
  const [source, setSource] = useState<ReadAloudSource>("selection");
  const [activeText, setActiveText] = useState<string | null>(null);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [totalChunks, setTotalChunks] = useState(0);
  const [canLocate, setCanLocate] = useState(false);
  const [autoScroll, setAutoScroll] = useState<boolean>(() => loadSettings().ttsAutoScroll ?? true);
  const [speed, setSpeedState] = useState<number>(() => readDefaultTtsSetup().speed);
  const [voice, setVoiceState] = useState<string>(() => readDefaultTtsSetup().voice);
  const [downloadMb, setDownloadMb] = useState(340);
  const [downloadProgress, setDownloadProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const editorRef = useRef<Editor | null>(editor);
  editorRef.current = editor;
  const autoScrollRef = useRef<boolean>(autoScroll);
  autoScrollRef.current = autoScroll;

  // Dual audio elements for gapless chunk transitions: one plays while the standby decodes `index + 1`.
  const audioPairRef = useRef<[HTMLAudioElement, HTMLAudioElement] | null>(null);
  const activeSlotRef = useRef<0 | 1>(0);
  const standbyChunkIndexRef = useRef<number>(-1);

  const runIdRef = useRef(0);
  const chunksRef = useRef<ReadAloudChunk[]>([]);
  const chunkIndexRef = useRef(0);
  const chunkDurationRef = useRef(0);
  const setupRef = useRef<TtsDefaults | null>(null);
  const prefetchRef = useRef<Map<number, Promise<SpokenFile>>>(new Map());
  const resolvedRef = useRef<Map<number, SpokenFile>>(new Map());
  const chunkSynthSpeedRef = useRef<Map<number, number>>(new Map());
  const pumpRunningRef = useRef(false);
  const pendingStartRef = useRef<{ chunks: ReadAloudChunk[]; source: ReadAloudSource } | null>(null);
  const phaseRef = useRef<ReadAloudPhase>("idle");
  const activeKeyRef = useRef<string | null>(null);
  const usingBrowserFallbackRef = useRef(false);
  const lastUserScrollAtRef = useRef(0);
  const lastAutoScrollAtRef = useRef(0);
  const editedWhilePausedRef = useRef(false);
  phaseRef.current = phase;
  chunkIndexRef.current = chunkIndex;

  // Sync `autoScroll`, `speed`, and `voice` with Settings -> Text-to-Speech.
  useEffect(() => {
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
      setAutoScroll(detail.ttsAutoScroll ?? true);
      const nextSetup = readDefaultTtsSetup();
      setSpeedState(nextSetup.speed);
      setVoiceState(nextSetup.voice);
    };
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
  }, []);

  const toggleAutoScroll = useCallback(() => {
    const next = !autoScrollRef.current;
    setAutoScroll(next);
    autoScrollRef.current = next;
    updateSettings({ ttsAutoScroll: next });
    if (next) {
      lastUserScrollAtRef.current = 0;
      autoScrollToReadAloudPosition(editorRef.current);
    }
  }, []);

  // Notice manual wheel / touch scrolling so auto-scroll politely pauses for a few seconds.
  useEffect(() => {
    if (phase !== "playing" && phase !== "generating") return;
    const scroller = editorRef.current && !editorRef.current.isDestroyed
      ? findScrollParent(editorRef.current.view.dom)
      : null;
    const target: EventTarget = scroller ?? window;
    const onManualScroll = () => {
      lastUserScrollAtRef.current = Date.now();
    };
    target.addEventListener("wheel", onManualScroll, { passive: true });
    target.addEventListener("touchmove", onManualScroll, { passive: true });
    return () => {
      target.removeEventListener("wheel", onManualScroll);
      target.removeEventListener("touchmove", onManualScroll);
    };
  }, [phase]);

  const activeAudio = (): HTMLAudioElement | null => {
    const pair = audioPairRef.current;
    return pair ? pair[activeSlotRef.current] : null;
  };

  const standbyAudio = (): HTMLAudioElement | null => {
    const pair = audioPairRef.current;
    return pair ? pair[activeSlotRef.current === 0 ? 1 : 0] : null;
  };

  const maybeAutoScroll = useCallback((force = false) => {
    if (!autoScrollRef.current) return;
    const now = Date.now();
    if (!force && now - lastUserScrollAtRef.current < MANUAL_SCROLL_GRACE_MS) return;
    if (!force && now - lastAutoScrollAtRef.current < AUTO_SCROLL_THROTTLE_MS) return;
    lastAutoScrollAtRef.current = now;
    requestAnimationFrame(() => {
      autoScrollToReadAloudPosition(editorRef.current);
    });
  }, []);

  const applyHighlight = useCallback((chunk: ReadAloudChunk | undefined, tokenIdx: number) => {
    const chunkRange = chunkRangeOf(chunk);
    const wordRange = tokenRangeOf(chunk, tokenIdx);
    setCanLocate(Boolean(chunkRange || wordRange));
    setReadAloudHighlight(editorRef.current, chunkRange, wordRange);
  }, []);

  const clearHighlight = useCallback(() => {
    setCanLocate(false);
    setReadAloudHighlight(editorRef.current, null, null);
  }, []);

  const stopAudioOnly = useCallback(() => {
    const pair = audioPairRef.current;
    if (pair) {
      for (const audio of pair) {
        audio.pause();
        audio.removeAttribute("src");
      }
    }
    standbyChunkIndexRef.current = -1;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore WebView implementations without speechSynthesis
      }
    }
  }, []);

  const resetToIdle = useCallback(() => {
    chunksRef.current = [];
    prefetchRef.current.clear();
    resolvedRef.current.clear();
    chunkSynthSpeedRef.current.clear();
    pumpRunningRef.current = false;
    standbyChunkIndexRef.current = -1;
    setupRef.current = null;
    activeKeyRef.current = null;
    chunkDurationRef.current = 0;
    usingBrowserFallbackRef.current = false;
    clearHighlight();
    setPhase("idle");
    setActiveText(null);
    setChunkIndex(0);
    setTotalChunks(0);
  }, [clearHighlight]);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    pendingStartRef.current = null;
    if (phaseRef.current === "generating" || prefetchRef.current.size > 0) {
      void cancelTts().catch(() => {});
    }
    stopAudioOnly();
    resetToIdle();
  }, [stopAudioOnly, resetToIdle]);

  const preloadStandby = useCallback((index: number, spoken: SpokenFile) => {
    const standby = standbyAudio();
    if (!standby) return;
    if (standbyChunkIndexRef.current === index) return;
    standbyChunkIndexRef.current = index;
    standby.preload = "auto";
    standby.src = convertFileSrc(spoken.path);
    standby.load();
  }, []);

  const synthChunk = useCallback(
    (index: number, runId: number): Promise<SpokenFile> => {
      const ready = resolvedRef.current.get(index);
      if (ready) return Promise.resolve(ready);
      const existing = prefetchRef.current.get(index);
      if (existing) return existing;
      const chunk = chunksRef.current[index];
      if (!chunk) return Promise.reject(new Error("Chunk out of range"));
      const setup = setupRef.current ?? readDefaultTtsSetup();
      const synthSpeed = setup.speed;
      const promise = ttsSpeak(chunk.text, setup.voice, synthSpeed, setup.pauseValue).then((spoken) => {
        if (runIdRef.current !== runId) throw new Error("TTS_CANCELLED");
        resolvedRef.current.set(index, spoken);
        chunkSynthSpeedRef.current.set(index, synthSpeed);
        // If this is the exact next chunk up, pre-decode it in the standby <audio> immediately.
        if (index === chunkIndexRef.current + 1) {
          preloadStandby(index, spoken);
        }
        return spoken;
      });
      prefetchRef.current.set(index, promise);
      promise.catch(() => {
        if (prefetchRef.current.get(index) === promise) {
          prefetchRef.current.delete(index);
        }
      });
      return promise;
    },
    [preloadStandby]
  );

  // Rolling sequential lookahead pump: synthesizes i+1, i+2, ..., i+PREFETCH_AHEAD strictly in
  // playback order while the current chunk is playing so Kokoro's mutex is always serving the
  // soonest-needed chunk first and idle playback time builds a deep multi-chunk cushion.
  const ensureLookahead = useCallback(
    (runId: number) => {
      if (pumpRunningRef.current) return;
      pumpRunningRef.current = true;
      void (async () => {
        try {
          while (runIdRef.current === runId) {
            const chunks = chunksRef.current;
            const cur = chunkIndexRef.current;
            const limit = Math.min(chunks.length - 1, cur + PREFETCH_AHEAD);

            // If next chunk is already resolved, ensure standby audio has preloaded it.
            const nextReady = resolvedRef.current.get(cur + 1);
            if (nextReady && standbyChunkIndexRef.current !== cur + 1) {
              preloadStandby(cur + 1, nextReady);
            }

            let nextToSynth = -1;
            for (let i = cur + 1; i <= limit; i++) {
              if (!resolvedRef.current.has(i)) {
                nextToSynth = i;
                break;
              }
            }
            if (nextToSynth === -1) break;

            try {
              await synthChunk(nextToSynth, runId);
            } catch {
              // Cancellation or transient failure stops the background pump cleanly.
              break;
            }
          }
        } finally {
          pumpRunningRef.current = false;
        }
      })();
    },
    [synthChunk, preloadStandby]
  );

  const playChunkAt = useCallback(
    async (index: number, runId: number, scrollAfter = false) => {
      const chunks = chunksRef.current;
      if (index < 0 || index >= chunks.length) {
        if (runIdRef.current === runId) resetToIdle();
        return;
      }
      const chunk = chunks[index];
      keepTtsWarm();
      setError(null);
      setChunkIndex(index);
      chunkIndexRef.current = index;
      chunkDurationRef.current = 0;
      setActiveText(chunk.text);
      applyHighlight(chunk, 0);
      if (scrollAfter) {
        scrollToReadAloudPosition(editorRef.current);
      } else {
        maybeAutoScroll(true);
      }

      const alreadyResolved = resolvedRef.current.get(index);
      // Only show "Preparing voice..." when this chunk genuinely isn't ready yet!
      if (!alreadyResolved) {
        setPhase("generating");
      }

      try {
        const spoken = alreadyResolved ?? (await synthChunk(index, runId));
        if (runIdRef.current !== runId) return;
        const pair = audioPairRef.current;
        if (!pair) {
          resetToIdle();
          return;
        }

        // Fast-path gapless handoff: if standby already preloaded this exact chunk, swap slots
        // and start playing synchronously with zero reload/decode delay!
        let targetAudio: HTMLAudioElement;
        if (standbyChunkIndexRef.current === index) {
          const prevActive = pair[activeSlotRef.current];
          prevActive.pause();
          activeSlotRef.current = activeSlotRef.current === 0 ? 1 : 0;
          standbyChunkIndexRef.current = -1;
          targetAudio = pair[activeSlotRef.current];
          targetAudio.currentTime = 0;
        } else {
          targetAudio = pair[activeSlotRef.current];
          targetAudio.pause();
          targetAudio.src = convertFileSrc(spoken.path);
          targetAudio.currentTime = 0;
        }

        const desiredSpeed = (setupRef.current ?? readDefaultTtsSetup()).speed;
        const synthSpeed = chunkSynthSpeedRef.current.get(index) ?? desiredSpeed;
        targetAudio.playbackRate = Math.max(0.5, Math.min(2.0, desiredSpeed / Math.max(0.5, synthSpeed)));

        chunkDurationRef.current = spoken.seconds;
        applyHighlight(chunk, 0);
        setPhase("playing");
        await targetAudio.play();

        // Keep the 4-chunk rolling lookahead cushion topped up immediately.
        if (runIdRef.current === runId && index + 1 < chunks.length) {
          ensureLookahead(runId);
        }
      } catch (e) {
        if (runIdRef.current !== runId) return;
        if (!isCancelled(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
        resetToIdle();
      }
    },
    [synthChunk, ensureLookahead, applyHighlight, maybeAutoScroll, resetToIdle]
  );

  const playBrowserChunkAt = useCallback(
    (index: number, runId: number, scrollAfter = false): boolean => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
      const chunks = chunksRef.current;
      if (index < 0 || index >= chunks.length) {
        if (runIdRef.current === runId) resetToIdle();
        return true;
      }
      const chunk = chunks[index];
      try {
        usingBrowserFallbackRef.current = true;
        const utter = new SpeechSynthesisUtterance(chunk.text);
        const setup = setupRef.current ?? readDefaultTtsSetup();
        utter.rate = setup.speed;
        utter.onboundary = (ev) => {
          if (runIdRef.current !== runId) return;
          if (ev.name === "word" && chunk.text.length > 0) {
            const frac = Math.min(1, ev.charIndex / chunk.text.length);
            const tokIdx = tokenIndexForProgress(chunk.tokens, frac);
            applyHighlight(chunk, tokIdx);
            maybeAutoScroll(false);
          }
        };
        utter.onend = () => {
          if (runIdRef.current !== runId) return;
          if (index + 1 < chunksRef.current.length) {
            playBrowserChunkAt(index + 1, runId);
          } else {
            resetToIdle();
          }
        };
        utter.onerror = () => {
          if (runIdRef.current !== runId) return;
          resetToIdle();
        };
        setChunkIndex(index);
        chunkIndexRef.current = index;
        setActiveText(chunk.text);
        applyHighlight(chunk, 0);
        if (scrollAfter) scrollToReadAloudPosition(editorRef.current);
        else maybeAutoScroll(true);
        setPhase("playing");
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utter);
        return true;
      } catch {
        return false;
      }
    },
    [applyHighlight, maybeAutoScroll, resetToIdle]
  );

  const beginEngineChunks = useCallback(
    (chunks: ReadAloudChunk[], src: ReadAloudSource, runId: number) => {
      chunksRef.current = chunks;
      prefetchRef.current.clear();
      resolvedRef.current.clear();
      chunkSynthSpeedRef.current.clear();
      pumpRunningRef.current = false;
      standbyChunkIndexRef.current = -1;
      setupRef.current = readDefaultTtsSetup();
      usingBrowserFallbackRef.current = false;
      lastUserScrollAtRef.current = 0;
      setSource(src);
      setTotalChunks(chunks.length);
      void playChunkAt(0, runId, false);
    },
    [playChunkAt]
  );

  const speakChunks = useCallback(
    (rawChunks: ReadAloudChunk[], src: ReadAloudSource = "selection") => {
      const chunks = rawChunks.filter((c) => c.text.trim().length > 0);
      if (chunks.length === 0) return;

      const key = `${src}:${chunks[0].from ?? "x"}:${chunks[0].text}:${chunks.length}`;
      if (
        src === "selection" &&
        (phaseRef.current === "playing" || phaseRef.current === "generating" || phaseRef.current === "paused") &&
        activeKeyRef.current === key
      ) {
        stop();
        return;
      }

      if (phaseRef.current === "downloading") return;

      const runId = ++runIdRef.current;
      if (phaseRef.current === "generating" || prefetchRef.current.size > 0) {
        void cancelTts().catch(() => {});
      }
      stopAudioOnly();
      prefetchRef.current.clear();
      resolvedRef.current.clear();
      pumpRunningRef.current = false;
      setError(null);
      activeKeyRef.current = key;

      void ttsStatus()
        .then((status) => {
          if (runIdRef.current !== runId) return;
          if (status.state === "ready") {
            beginEngineChunks(chunks, src, runId);
          } else if (status.state === "needs-download") {
            pendingStartRef.current = { chunks, source: src };
            setSource(src);
            setDownloadMb(status.downloadMb || 340);
            setActiveText(chunks[0].text);
            setTotalChunks(chunks.length);
            setPhase("needs-download");
          } else {
            chunksRef.current = chunks;
            setupRef.current = readDefaultTtsSetup();
            setSource(src);
            setTotalChunks(chunks.length);
            if (!playBrowserChunkAt(0, runId, false)) {
              setError("Offline voice isn't supported on this system.");
              resetToIdle();
            }
          }
        })
        .catch((e) => {
          if (runIdRef.current !== runId) return;
          chunksRef.current = chunks;
          setupRef.current = readDefaultTtsSetup();
          setSource(src);
          setTotalChunks(chunks.length);
          if (!playBrowserChunkAt(0, runId, false)) {
            setError(e instanceof Error ? e.message : String(e));
            resetToIdle();
          }
        });
    },
    [stop, stopAudioOnly, beginEngineChunks, playBrowserChunkAt, resetToIdle]
  );

  const speak = useCallback(
    (rawText: string) => {
      const chunks = chunkSpeechText(rawText);
      if (chunks.length > 0) speakChunks(chunks, "selection");
    },
    [speakChunks]
  );

  const togglePause = useCallback(() => {
    if (phaseRef.current === "playing") {
      editedWhilePausedRef.current = false;
      if (usingBrowserFallbackRef.current) {
        try {
          window.speechSynthesis.pause();
        } catch {
          // ignore
        }
      } else {
        activeAudio()?.pause();
      }
      setPhase("paused");
    } else if (phaseRef.current === "paused") {
      editedWhilePausedRef.current = false;
      if (usingBrowserFallbackRef.current) {
        try {
          window.speechSynthesis.resume();
        } catch {
          // ignore
        }
        setPhase("playing");
      } else {
        const audio = activeAudio();
        if (audio) {
          setPhase("playing");
          void audio.play().catch(() => setPhase("paused"));
        }
      }
    }
  }, []);

  const jumpToChunk = useCallback(
    (target: number) => {
      const chunks = chunksRef.current;
      if (chunks.length === 0 || target < 0 || target >= chunks.length) return;
      const runId = ++runIdRef.current;
      lastUserScrollAtRef.current = 0;
      const hasResolved = resolvedRef.current.has(target);
      if (!hasResolved) {
        void cancelTts().catch(() => {});
        prefetchRef.current.clear();
      }
      pumpRunningRef.current = false;
      stopAudioOnly();
      if (usingBrowserFallbackRef.current) {
        playBrowserChunkAt(target, runId, true);
      } else {
        void playChunkAt(target, runId, true);
      }
    },
    [stopAudioOnly, playBrowserChunkAt, playChunkAt]
  );

  const nextChunk = useCallback(() => {
    const next = chunkIndexRef.current + 1;
    if (next < chunksRef.current.length) jumpToChunk(next);
  }, [jumpToChunk]);

  const prevChunk = useCallback(() => {
    const audio = activeAudio();
    if (!usingBrowserFallbackRef.current && audio && audio.currentTime > 2.5) {
      audio.currentTime = 0;
      applyHighlight(chunksRef.current[chunkIndexRef.current], 0);
      if (phaseRef.current === "paused") {
        setPhase("playing");
        void audio.play().catch(() => {});
      }
      return;
    }
    const prev = Math.max(0, chunkIndexRef.current - 1);
    jumpToChunk(prev);
  }, [jumpToChunk, applyHighlight]);

  const scrollToCurrent = useCallback(() => {
    lastUserScrollAtRef.current = 0;
    scrollToReadAloudPosition(editorRef.current);
  }, []);

  const setSpeed = useCallback(
    (nextSpeed: number) => {
      const clamped = Math.max(0.7, Math.min(1.5, Math.round(nextSpeed * 100) / 100));
      setSpeedState(clamped);
      updateSettings({ ttsDefaultSpeed: clamped });
      const base = setupRef.current ?? readDefaultTtsSetup();
      setupRef.current = { ...base, speed: clamped };

      const curPhase = phaseRef.current;
      if (curPhase !== "playing" && curPhase !== "paused" && curPhase !== "generating") return;

      const curIdx = chunkIndexRef.current;
      const nextRunId = ++runIdRef.current;
      for (const k of Array.from(resolvedRef.current.keys())) {
        if (k > curIdx) {
          resolvedRef.current.delete(k);
          chunkSynthSpeedRef.current.delete(k);
        }
      }
      for (const k of Array.from(prefetchRef.current.keys())) {
        if (k > curIdx) prefetchRef.current.delete(k);
      }
      standbyChunkIndexRef.current = -1;
      pumpRunningRef.current = false;

      if (usingBrowserFallbackRef.current) return;

      if (curPhase === "generating") {
        resolvedRef.current.delete(curIdx);
        prefetchRef.current.delete(curIdx);
        chunkSynthSpeedRef.current.delete(curIdx);
        void cancelTts().catch(() => {});
        void playChunkAt(curIdx, nextRunId, false);
        return;
      }

      const audio = activeAudio();
      if (audio) {
        const synthSpeed = chunkSynthSpeedRef.current.get(curIdx) ?? clamped;
        audio.playbackRate = Math.max(0.5, Math.min(2.0, clamped / Math.max(0.5, synthSpeed)));
      }
      void cancelTts().catch(() => {});
      if (curIdx + 1 < chunksRef.current.length) {
        ensureLookahead(nextRunId);
      }
    },
    [playChunkAt, ensureLookahead]
  );

  const setVoice = useCallback(
    (nextVoice: string) => {
      if (!nextVoice) return;
      setVoiceState(nextVoice);
      updateSettings({ ttsDefaultVoice: nextVoice });
      const base = setupRef.current ?? readDefaultTtsSetup();
      if (base.voice === nextVoice) return;
      setupRef.current = { ...base, voice: nextVoice };

      const curPhase = phaseRef.current;
      if (curPhase !== "playing" && curPhase !== "paused" && curPhase !== "generating") return;

      const curIdx = chunkIndexRef.current;
      const nextRunId = ++runIdRef.current;
      void cancelTts().catch(() => {});
      prefetchRef.current.clear();
      resolvedRef.current.clear();
      chunkSynthSpeedRef.current.clear();
      standbyChunkIndexRef.current = -1;
      pumpRunningRef.current = false;

      if (usingBrowserFallbackRef.current) {
        stopAudioOnly();
        playBrowserChunkAt(curIdx, nextRunId, false);
        return;
      }

      if (curPhase === "generating") {
        void playChunkAt(curIdx, nextRunId, false);
        return;
      }

      // Seamless background voice hot-swap: keep current audio playing/paused with zero
      // "Preparing voice…" flash, synthesize in the background, and swap at the exact live offset.
      const currentAudio = activeAudio();
      const curDur =
        currentAudio && Number.isFinite(currentAudio.duration) && currentAudio.duration > 0
          ? currentAudio.duration
          : chunkDurationRef.current;
      const remainingSec = currentAudio && curDur > 0 ? curDur - currentAudio.currentTime : 0;

      if (curPhase === "playing" && remainingSec > 0 && remainingSec <= 1.6) {
        if (curIdx + 1 < chunksRef.current.length) ensureLookahead(nextRunId);
        return;
      }

      void (async () => {
        try {
          const spoken = await synthChunk(curIdx, nextRunId);
          if (runIdRef.current !== nextRunId || chunkIndexRef.current !== curIdx) return;
          const pair = audioPairRef.current;
          if (!pair) return;

          const prevAudio = pair[activeSlotRef.current];
          const liveDur =
            Number.isFinite(prevAudio.duration) && prevAudio.duration > 0
              ? prevAudio.duration
              : curDur;
          const progress = liveDur > 0 ? Math.max(0, Math.min(0.95, prevAudio.currentTime / liveDur)) : 0;

          if (phaseRef.current === "playing" && progress >= 0.88) {
            if (curIdx + 1 < chunksRef.current.length) ensureLookahead(nextRunId);
            return;
          }

          const nextSlot: 0 | 1 = activeSlotRef.current === 0 ? 1 : 0;
          const nextAudio = pair[nextSlot];
          nextAudio.pause();
          nextAudio.preload = "auto";
          nextAudio.src = convertFileSrc(spoken.path);

          await new Promise<void>((resolve) => {
            if (nextAudio.readyState >= 1) {
              resolve();
              return;
            }
            const done = () => {
              nextAudio.removeEventListener("loadedmetadata", done);
              nextAudio.removeEventListener("error", done);
              resolve();
            };
            nextAudio.addEventListener("loadedmetadata", done, { once: true });
            nextAudio.addEventListener("error", done, { once: true });
            nextAudio.load();
          });

          if (runIdRef.current !== nextRunId || chunkIndexRef.current !== curIdx) return;

          const liveProgress =
            liveDur > 0 ? Math.max(0, Math.min(0.95, prevAudio.currentTime / liveDur)) : progress;
          const nextDur =
            Number.isFinite(nextAudio.duration) && nextAudio.duration > 0
              ? nextAudio.duration
              : spoken.seconds;
          const seekTime = nextDur > 0 ? Math.max(0, Math.min(nextDur - 0.05, liveProgress * nextDur)) : 0;

          const desiredSpeed = (setupRef.current ?? readDefaultTtsSetup()).speed;
          const synthSpeed = chunkSynthSpeedRef.current.get(curIdx) ?? desiredSpeed;
          nextAudio.playbackRate = Math.max(0.5, Math.min(2.0, desiredSpeed / Math.max(0.5, synthSpeed)));
          nextAudio.currentTime = seekTime;
          chunkDurationRef.current = nextDur;

          const shouldPlay = phaseRef.current === "playing";
          activeSlotRef.current = nextSlot;
          standbyChunkIndexRef.current = -1;
          prevAudio.pause();
          if (shouldPlay) {
            await nextAudio.play();
          }
          if (runIdRef.current === nextRunId && curIdx + 1 < chunksRef.current.length) {
            ensureLookahead(nextRunId);
          }
        } catch {
          // Cancelled by another voice switch, skip, or stop.
        }
      })();
    },
    [stopAudioOnly, playBrowserChunkAt, playChunkAt, synthChunk, ensureLookahead]
  );

  const confirmDownload = useCallback(() => {
    if (phaseRef.current === "downloading") return;
    const pending = pendingStartRef.current;
    const runId = ++runIdRef.current;
    setError(null);
    setDownloadProgress({ downloaded: 0, total: 1 });
    setPhase("downloading");

    let unlisten: (() => void) | null = null;
    void onTtsDownload((p) => {
      if (runIdRef.current === runId) setDownloadProgress(p);
    }).then((off) => {
      if (runIdRef.current === runId) unlisten = off;
      else off();
    });

    void downloadTts()
      .then(() => {
        unlisten?.();
        unlisten = null;
        setDownloadProgress(null);
        if (runIdRef.current !== runId) return;
        pendingStartRef.current = null;
        if (pending && pending.chunks.length > 0) {
          beginEngineChunks(pending.chunks, pending.source, runId);
        } else {
          resetToIdle();
        }
      })
      .catch((e) => {
        unlisten?.();
        unlisten = null;
        setDownloadProgress(null);
        if (runIdRef.current !== runId) return;
        pendingStartRef.current = null;
        if (!isCancelled(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
        resetToIdle();
      });
  }, [beginEngineChunks, resetToIdle]);

  const cancelDownload = useCallback(() => {
    runIdRef.current += 1;
    pendingStartRef.current = null;
    void cancelTtsDownload().catch(() => {});
    setDownloadProgress(null);
    resetToIdle();
  }, [resetToIdle]);

  const dismissPrompt = useCallback(() => {
    pendingStartRef.current = null;
    setError(null);
    if (phaseRef.current === "needs-download") {
      resetToIdle();
    }
  }, [resetToIdle]);

  const clearError = useCallback(() => setError(null), []);

  // Real-time word-highlight + gentle auto-scroll loop synced to the active `<audio>` playback time.
  useEffect(() => {
    if (phase !== "playing" || usingBrowserFallbackRef.current) return;
    let raf = 0;
    let lastTokIdx = -1;
    let lastChunkIdx = -1;
    const tick = () => {
      const audio = activeAudio();
      const cIdx = chunkIndexRef.current;
      const chunk = chunksRef.current[cIdx];
      if (audio && chunk && chunk.tokens.length > 0) {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : chunkDurationRef.current;
        const progress = dur > 0 ? Math.max(0, Math.min(1, audio.currentTime / dur)) : 0;
        const tokIdx = tokenIndexForProgress(chunk.tokens, progress);
        if (cIdx !== lastChunkIdx || tokIdx !== lastTokIdx) {
          lastChunkIdx = cIdx;
          lastTokIdx = tokIdx;
          applyHighlight(chunk, tokIdx);
          maybeAutoScroll(false);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, applyHighlight, maybeAutoScroll]);

  useEffect(() => {
    const a0 = new Audio();
    const a1 = new Audio();
    const pair: [HTMLAudioElement, HTMLAudioElement] = [a0, a1];
    audioPairRef.current = pair;

    const makeOnEnded = (slot: 0 | 1) => () => {
      if (activeSlotRef.current !== slot || phaseRef.current !== "playing") return;
      const runId = runIdRef.current;
      const next = chunkIndexRef.current + 1;
      if (next < chunksRef.current.length) {
        void playChunkAt(next, runId, false);
      } else {
        resetToIdle();
      }
    };
    const makeOnError = (slot: 0 | 1) => () => {
      if (activeSlotRef.current !== slot) return;
      if (phaseRef.current === "playing") {
        resetToIdle();
      }
    };

    const end0 = makeOnEnded(0);
    const end1 = makeOnEnded(1);
    const err0 = makeOnError(0);
    const err1 = makeOnError(1);

    a0.addEventListener("ended", end0);
    a1.addEventListener("ended", end1);
    a0.addEventListener("error", err0);
    a1.addEventListener("error", err1);

    return () => {
      runIdRef.current += 1;
      if (phaseRef.current === "generating" || prefetchRef.current.size > 0) {
        void cancelTts().catch(() => {});
      }
      a0.pause();
      a1.pause();
      a0.removeEventListener("ended", end0);
      a1.removeEventListener("ended", end1);
      a0.removeEventListener("error", err0);
      a1.removeEventListener("error", err1);
      audioPairRef.current = null;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
      setReadAloudHighlight(editorRef.current, null, null);
      scheduleTtsRelease();
    };
  }, [playChunkAt, resetToIdle]);

  // Keyboard & hardware media key controls while reading aloud:
  //   - Escape: stop reading
  //   - MediaPlayPause / MediaPlay / MediaPause / MediaStop / MediaTrackNext / MediaTrackPrevious
  //   - Spacebar: pauses immediately while playing (even if ProseMirror still holds focus), and
  //     resumes while paused unless the user has started typing edits in the document or focused
  //     a form input (Find bar, comment input, title field, etc.).
  useEffect(() => {
    if (phase !== "playing" && phase !== "paused" && phase !== "generating") return;
    if (phase === "playing") editedWhilePausedRef.current = false;

    const isFormInput = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        stop();
        return;
      }

      if (e.key === "MediaPlayPause") {
        if (phaseRef.current === "playing" || phaseRef.current === "paused") {
          e.preventDefault();
          e.stopPropagation();
          togglePause();
        }
        return;
      }
      if (e.key === "MediaPlay") {
        if (phaseRef.current === "paused") {
          e.preventDefault();
          e.stopPropagation();
          togglePause();
        }
        return;
      }
      if (e.key === "MediaPause") {
        if (phaseRef.current === "playing") {
          e.preventDefault();
          e.stopPropagation();
          togglePause();
        }
        return;
      }
      if (e.key === "MediaStop") {
        e.preventDefault();
        e.stopPropagation();
        stop();
        return;
      }
      if (e.key === "MediaTrackNext") {
        e.preventDefault();
        e.stopPropagation();
        nextChunk();
        return;
      }
      if (e.key === "MediaTrackPrevious") {
        e.preventDefault();
        e.stopPropagation();
        prevChunk();
        return;
      }

      const isSpace = e.code === "Space" || e.key === " ";
      if (isSpace && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isFormInput(e.target) || isFormInput(document.activeElement)) return;
        if (phaseRef.current === "playing") {
          e.preventDefault();
          e.stopPropagation();
          togglePause();
        } else if (phaseRef.current === "paused" && !editedWhilePausedRef.current) {
          e.preventDefault();
          e.stopPropagation();
          togglePause();
        }
        return;
      }

      // If the user types a real editing key inside the editor while paused, yield Spacebar back
      // to normal typing until they resume Read Aloud.
      if (
        phaseRef.current === "paused" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete" || e.key === "Enter") &&
        editorRef.current?.isFocused
      ) {
        editedWhilePausedRef.current = true;
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [phase, stop, togglePause, nextChunk, prevChunk]);

  // Windows SMTC / OS Media Session integration so hardware Play/Pause keyboard keys and headset
  // controls reliably toggle Docs Read Aloud even when the OS intercepts VK_MEDIA_PLAY_PAUSE.
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    if (phase !== "playing" && phase !== "paused") return;
    const ms = navigator.mediaSession;
    try {
      ms.playbackState = phase === "playing" ? "playing" : "paused";
      ms.setActionHandler("play", () => {
        if (phaseRef.current === "paused") togglePause();
      });
      ms.setActionHandler("pause", () => {
        if (phaseRef.current === "playing") togglePause();
      });
      ms.setActionHandler("stop", () => stop());
      ms.setActionHandler("nexttrack", () => nextChunk());
      ms.setActionHandler("previoustrack", () => prevChunk());
    } catch {
      // ignore unsupported MediaSession actions
    }
    return () => {
      try {
        ms.playbackState = "none";
        ms.setActionHandler("play", null);
        ms.setActionHandler("pause", null);
        ms.setActionHandler("stop", null);
        ms.setActionHandler("nexttrack", null);
        ms.setActionHandler("previoustrack", null);
      } catch {
        // ignore
      }
    };
  }, [phase, togglePause, stop, nextChunk, prevChunk]);

  return {
    phase,
    source,
    activeText,
    chunkIndex,
    totalChunks,
    canLocate,
    autoScroll,
    toggleAutoScroll,
    speed,
    voice,
    setSpeed,
    setVoice,
    downloadMb,
    downloadProgress,
    error,
    speak,
    speakChunks,
    togglePause,
    nextChunk,
    prevChunk,
    scrollToCurrent,
    stop,
    confirmDownload,
    cancelDownload,
    dismissPrompt,
    clearError,
  };
}
