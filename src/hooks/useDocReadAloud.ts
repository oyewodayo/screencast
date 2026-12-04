// hooks/useDocReadAloud.ts
//
// Reads selected text or an entire document aloud in Docs using Briefcast's offline Kokoro-82M
// neural voice engine (src-tauri/src/commands/tts.rs -> tts_speak) and the user's default TTS
// setup from Settings. Supports multi-chunk streaming with lookahead prefetch, real-time passage +
// word highlighting via DocReadAloud ProseMirror decorations, one-click scroll-to-current-position,
// Pause/Resume, Prev/Next navigation, first-time model download, and idle engine release.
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
import { chunkSpeechText, tokenIndexForProgress, type ReadAloudChunk } from "../utils/docReadAloud";
import {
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
  const [downloadMb, setDownloadMb] = useState(340);
  const [downloadProgress, setDownloadProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const editorRef = useRef<Editor | null>(editor);
  editorRef.current = editor;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const runIdRef = useRef(0);
  const chunksRef = useRef<ReadAloudChunk[]>([]);
  const chunkIndexRef = useRef(0);
  const chunkDurationRef = useRef(0);
  const setupRef = useRef<TtsDefaults | null>(null);
  const prefetchRef = useRef<Map<number, Promise<SpokenFile>>>(new Map());
  const pendingStartRef = useRef<{ chunks: ReadAloudChunk[]; source: ReadAloudSource } | null>(null);
  const phaseRef = useRef<ReadAloudPhase>("idle");
  const activeKeyRef = useRef<string | null>(null);
  const usingBrowserFallbackRef = useRef(false);
  phaseRef.current = phase;
  chunkIndexRef.current = chunkIndex;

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
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
    }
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

  const synthChunk = useCallback((index: number, runId: number): Promise<SpokenFile> => {
    const existing = prefetchRef.current.get(index);
    if (existing) return existing;
    const chunk = chunksRef.current[index];
    const setup = setupRef.current ?? readDefaultTtsSetup();
    const promise = ttsSpeak(chunk.text, setup.voice, setup.speed, setup.pauseValue).then((spoken) => {
      if (runIdRef.current !== runId) throw new Error("TTS_CANCELLED");
      return spoken;
    });
    prefetchRef.current.set(index, promise);
    promise.catch(() => {});
    return promise;
  }, []);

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
      if (scrollAfter) scrollToReadAloudPosition(editorRef.current);
      setPhase("generating");
      try {
        const spoken = await synthChunk(index, runId);
        if (runIdRef.current !== runId) return;
        const audio = audioRef.current;
        if (!audio) {
          resetToIdle();
          return;
        }
        chunkDurationRef.current = spoken.seconds;
        audio.src = convertFileSrc(spoken.path);
        applyHighlight(chunk, 0);
        setPhase("playing");
        await audio.play();
        if (runIdRef.current === runId && index + 1 < chunks.length) {
          void synthChunk(index + 1, runId);
        }
      } catch (e) {
        if (runIdRef.current !== runId) return;
        if (!isCancelled(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
        resetToIdle();
      }
    },
    [synthChunk, applyHighlight, resetToIdle]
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
        setPhase("playing");
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utter);
        return true;
      } catch {
        return false;
      }
    },
    [applyHighlight, resetToIdle]
  );

  const beginEngineChunks = useCallback(
    (chunks: ReadAloudChunk[], src: ReadAloudSource, runId: number) => {
      chunksRef.current = chunks;
      prefetchRef.current.clear();
      setupRef.current = readDefaultTtsSetup();
      usingBrowserFallbackRef.current = false;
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
      if (usingBrowserFallbackRef.current) {
        try {
          window.speechSynthesis.pause();
        } catch {
          // ignore
        }
      } else {
        audioRef.current?.pause();
      }
      setPhase("paused");
    } else if (phaseRef.current === "paused") {
      if (usingBrowserFallbackRef.current) {
        try {
          window.speechSynthesis.resume();
        } catch {
          // ignore
        }
        setPhase("playing");
      } else if (audioRef.current) {
        setPhase("playing");
        void audioRef.current.play().catch(() => setPhase("paused"));
      }
    }
  }, []);

  const jumpToChunk = useCallback(
    (target: number) => {
      const chunks = chunksRef.current;
      if (chunks.length === 0 || target < 0 || target >= chunks.length) return;
      const runId = ++runIdRef.current;
      stopAudioOnly();
      if (usingBrowserFallbackRef.current) {
        playBrowserChunkAt(target, runId, true);
      } else {
        prefetchRef.current.clear();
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
    const audio = audioRef.current;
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
    scrollToReadAloudPosition(editorRef.current);
  }, []);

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

  // Real-time word-highlight loop synced to `<audio>` playback time while reading.
  // Only dispatches a ProseMirror decoration update when the active word index actually changes.
  useEffect(() => {
    if (phase !== "playing" || usingBrowserFallbackRef.current) return;
    let raf = 0;
    let lastTokIdx = -1;
    let lastChunkIdx = -1;
    const tick = () => {
      const audio = audioRef.current;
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
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, applyHighlight]);

  useEffect(() => {
    const audio = new Audio();
    const onEnded = () => {
      if (phaseRef.current !== "playing") return;
      const runId = runIdRef.current;
      const next = chunkIndexRef.current + 1;
      if (next < chunksRef.current.length) {
        void playChunkAt(next, runId, false);
      } else {
        resetToIdle();
      }
    };
    const onError = () => {
      if (phaseRef.current === "playing") {
        resetToIdle();
      }
    };
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audioRef.current = audio;
    return () => {
      runIdRef.current += 1;
      if (phaseRef.current === "generating" || prefetchRef.current.size > 0) {
        void cancelTts().catch(() => {});
      }
      audio.pause();
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audioRef.current = null;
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

  // Pressing Escape while reading aloud stops playback immediately.
  useEffect(() => {
    if (phase !== "playing" && phase !== "paused" && phase !== "generating") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") stop();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, stop]);

  return {
    phase,
    source,
    activeText,
    chunkIndex,
    totalChunks,
    canLocate,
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
