// hooks/usePdfReadAloud.ts
//
// Continuous, zero-pause offline Text-to-Speech for the PDF Reader (PdfAnnotator.tsx).
// Supports reading selected text OR reading continuously from the current page through the end
// of the PDF, with:
//   - Lazy multi-page background text extraction (starts reading immediately on page N without
//     blocking to extract a 300-page PDF upfront).
//   - Rolling 4-chunk background Kokoro-82M synthesis + dual `<audio>` pre-buffering for gapless,
//     pause-free continuous reading.
//   - Automatic visual page flipping whenever reading moves onto a page not currently in view,
//     plus smooth vertical scrolling within zoomed-in tall pages (synced with Settings ->
//     Text-to-Speech `ttsAutoScroll` and toggleable right in the floating pill).
import { RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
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
import {
  chunkPdfText,
  extractPdfPageChunks,
  type PdfReadAloudChunk,
} from "../utils/pdfReadAloud";
import type { PdfRect } from "../utils/pdfAnnotationTypes";
import type { ReadAloudPhase } from "./useDocReadAloud";

export interface PdfReadAloudController {
  phase: ReadAloudPhase;
  mode: "selection" | "document";
  activeText: string | null;
  activePageIndex: number | null; // 0-based
  activeRects: PdfRect[] | null;
  chunkIndex: number;
  totalChunks: number;
  autoFollow: boolean;
  toggleAutoFollow: () => void;
  speed: number;
  voice: string;
  setSpeed: (speed: number) => void;
  setVoice: (voiceId: string) => void;
  downloadMb: number;
  downloadProgress: { downloaded: number; total: number } | null;
  error: string | null;
  speakSelection: (text: string, pageIndex: number, yFraction?: number, pdfRects?: PdfRect[]) => void;
  speakFromPage: (startPageIndex: number) => void;
  togglePause: () => void;
  nextChunk: () => void;
  prevChunk: () => void;
  jumpToActivePage: () => void;
  stop: () => void;
  confirmDownload: () => void;
  cancelDownload: () => void;
  dismissPrompt: () => void;
  clearError: () => void;
}

const PREFETCH_AHEAD = 4;

interface UsePdfReadAloudOptions {
  pdfDoc: PDFDocumentProxy | null;
  visiblePageIndices: number[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  onNavigateToPage: (pageIndex: number) => void;
}

export default function usePdfReadAloud({
  pdfDoc,
  visiblePageIndices,
  scrollContainerRef,
  onNavigateToPage,
}: UsePdfReadAloudOptions): PdfReadAloudController {
  const [phase, setPhase] = useState<ReadAloudPhase>("idle");
  const [mode, setMode] = useState<"selection" | "document">("document");
  const [activeText, setActiveText] = useState<string | null>(null);
  const [activePageIndex, setActivePageIndex] = useState<number | null>(null);
  const [activeRects, setActiveRects] = useState<PdfRect[] | null>(null);
  const [chunkIndex, setChunkIndex] = useState(0);
  const [totalChunks, setTotalChunks] = useState(0);
  const [autoFollow, setAutoFollow] = useState<boolean>(() => loadSettings().ttsAutoScroll ?? true);
  const [speed, setSpeedState] = useState<number>(() => readDefaultTtsSetup().speed);
  const [voice, setVoiceState] = useState<string>(() => readDefaultTtsSetup().voice);
  const [downloadMb, setDownloadMb] = useState(340);
  const [downloadProgress, setDownloadProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pdfDocRef = useRef(pdfDoc);
  pdfDocRef.current = pdfDoc;
  const visiblePagesRef = useRef(visiblePageIndices);
  visiblePagesRef.current = visiblePageIndices;
  const onNavigateRef = useRef(onNavigateToPage);
  onNavigateRef.current = onNavigateToPage;
  const autoFollowRef = useRef(autoFollow);
  autoFollowRef.current = autoFollow;

  const audioPairRef = useRef<[HTMLAudioElement, HTMLAudioElement] | null>(null);
  const activeSlotRef = useRef<0 | 1>(0);
  const standbyChunkIndexRef = useRef<number>(-1);

  const runIdRef = useRef(0);
  const chunksRef = useRef<PdfReadAloudChunk[]>([]);
  const chunkIndexRef = useRef(0);
  const nextPageToExtractRef = useRef<number>(-1);
  const extractingPagesRef = useRef(false);
  const modeRef = useRef<"selection" | "document">("document");
  const setupRef = useRef<TtsDefaults | null>(null);
  const prefetchRef = useRef<Map<number, Promise<SpokenFile>>>(new Map());
  const resolvedRef = useRef<Map<number, SpokenFile>>(new Map());
  const chunkSynthSpeedRef = useRef<Map<number, number>>(new Map());
  const pumpRunningRef = useRef(false);
  const pendingStartRef = useRef<
    | { kind: "selection"; chunks: PdfReadAloudChunk[] }
    | { kind: "document"; startPageIndex: number }
    | null
  >(null);
  const phaseRef = useRef<ReadAloudPhase>("idle");
  const usingBrowserFallbackRef = useRef(false);
  phaseRef.current = phase;
  chunkIndexRef.current = chunkIndex;
  modeRef.current = mode;

  useEffect(() => {
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
      setAutoFollow(detail.ttsAutoScroll ?? true);
      const nextSetup = readDefaultTtsSetup();
      setSpeedState(nextSetup.speed);
      setVoiceState(nextSetup.voice);
    };
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
  }, []);

  const toggleAutoFollow = useCallback(() => {
    const next = !autoFollowRef.current;
    setAutoFollow(next);
    autoFollowRef.current = next;
    updateSettings({ ttsAutoScroll: next });
  }, []);

  const activeAudio = (): HTMLAudioElement | null => {
    const pair = audioPairRef.current;
    return pair ? pair[activeSlotRef.current] : null;
  };

  const standbyAudio = (): HTMLAudioElement | null => {
    const pair = audioPairRef.current;
    return pair ? pair[activeSlotRef.current === 0 ? 1 : 0] : null;
  };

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
        // ignore
      }
    }
  }, []);

  const resetToIdle = useCallback(() => {
    chunksRef.current = [];
    prefetchRef.current.clear();
    resolvedRef.current.clear();
    chunkSynthSpeedRef.current.clear();
    pumpRunningRef.current = false;
    extractingPagesRef.current = false;
    nextPageToExtractRef.current = -1;
    standbyChunkIndexRef.current = -1;
    setupRef.current = null;
    usingBrowserFallbackRef.current = false;
    setPhase("idle");
    setActiveText(null);
    setActivePageIndex(null);
    setActiveRects(null);
    setChunkIndex(0);
    setTotalChunks(0);
  }, []);

  const stop = useCallback(() => {
    runIdRef.current += 1;
    pendingStartRef.current = null;
    if (phaseRef.current === "generating" || prefetchRef.current.size > 0) {
      void cancelTts().catch(() => {});
    }
    stopAudioOnly();
    resetToIdle();
  }, [stopAudioOnly, resetToIdle]);

  // Smoothly flip to the chunk's page if not currently visible, or smooth-scroll vertically if tall.
  const followChunkPosition = useCallback(
    (chunk: PdfReadAloudChunk, force = false) => {
      if (!force && !autoFollowRef.current) return;
      if (!visiblePagesRef.current.includes(chunk.pageIndex)) {
        onNavigateRef.current(chunk.pageIndex);
        return;
      }
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      const overflow = scroller.scrollHeight - scroller.clientHeight;
      if (overflow <= 24) return;
      const targetY = chunk.yFraction * scroller.scrollHeight;
      const viewTop = scroller.scrollTop + scroller.clientHeight * 0.12;
      const viewBottom = scroller.scrollTop + scroller.clientHeight * 0.72;
      if (force || targetY < viewTop || targetY > viewBottom) {
        const nextTop = Math.max(0, Math.min(overflow, targetY - scroller.clientHeight * 0.25));
        scroller.scrollTo({ top: nextTop, behavior: "smooth" });
      }
    },
    [scrollContainerRef]
  );

  // Lazily extracts more PDF pages ahead whenever document-mode playback approaches the end of
  // currently extracted chunks, keeping extraction invisible and zero-pause across long PDFs.
  const ensureMorePagesExtracted = useCallback(async (runId: number, minExtraChunks = 6) => {
    if (modeRef.current !== "document") return;
    const doc = pdfDocRef.current;
    if (!doc) return;
    if (extractingPagesRef.current) return;
    const remaining = chunksRef.current.length - 1 - chunkIndexRef.current;
    if (remaining >= minExtraChunks) return;
    if (nextPageToExtractRef.current < 0 || nextPageToExtractRef.current >= doc.numPages) return;

    extractingPagesRef.current = true;
    try {
      while (
        runIdRef.current === runId &&
        nextPageToExtractRef.current < doc.numPages &&
        chunksRef.current.length - 1 - chunkIndexRef.current < minExtraChunks
      ) {
        const pageIdx = nextPageToExtractRef.current++;
        const pageChunks = await extractPdfPageChunks(doc, pageIdx);
        if (runIdRef.current !== runId) return;
        if (pageChunks.length > 0) {
          chunksRef.current = [...chunksRef.current, ...pageChunks];
          setTotalChunks(chunksRef.current.length);
        }
      }
    } finally {
      extractingPagesRef.current = false;
    }
  }, []);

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

  const ensureLookahead = useCallback(
    (runId: number) => {
      if (pumpRunningRef.current) return;
      pumpRunningRef.current = true;
      void (async () => {
        try {
          while (runIdRef.current === runId) {
            await ensureMorePagesExtracted(runId, PREFETCH_AHEAD + 2);
            if (runIdRef.current !== runId) break;

            const chunks = chunksRef.current;
            const cur = chunkIndexRef.current;
            const limit = Math.min(chunks.length - 1, cur + PREFETCH_AHEAD);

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
              break;
            }
          }
        } finally {
          pumpRunningRef.current = false;
        }
      })();
    },
    [ensureMorePagesExtracted, synthChunk, preloadStandby]
  );

  const playChunkAt = useCallback(
    async (index: number, runId: number, forceFollow = false) => {
      if (index >= chunksRef.current.length && modeRef.current === "document") {
        await ensureMorePagesExtracted(runId, 2);
        if (runIdRef.current !== runId) return;
      }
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
      setActiveText(chunk.text);
      setActivePageIndex(chunk.pageIndex);
      setActiveRects(chunk.pdfRects && chunk.pdfRects.length > 0 ? chunk.pdfRects : null);
      followChunkPosition(chunk, forceFollow);

      const alreadyResolved = resolvedRef.current.get(index);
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

        setPhase("playing");
        await targetAudio.play();

        if (runIdRef.current === runId) {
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
    [ensureMorePagesExtracted, followChunkPosition, synthChunk, ensureLookahead, resetToIdle]
  );

  const playBrowserChunkAt = useCallback(
    async (index: number, runId: number, forceFollow = false): Promise<boolean> => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
      if (index >= chunksRef.current.length && modeRef.current === "document") {
        await ensureMorePagesExtracted(runId, 2);
        if (runIdRef.current !== runId) return true;
      }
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
        utter.onend = () => {
          if (runIdRef.current !== runId) return;
          void playBrowserChunkAt(index + 1, runId, false);
        };
        utter.onerror = () => {
          if (runIdRef.current !== runId) return;
          resetToIdle();
        };
        setChunkIndex(index);
        chunkIndexRef.current = index;
        setActiveText(chunk.text);
        setActivePageIndex(chunk.pageIndex);
        setActiveRects(chunk.pdfRects && chunk.pdfRects.length > 0 ? chunk.pdfRects : null);
        followChunkPosition(chunk, forceFollow);
        setPhase("playing");
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utter);
        return true;
      } catch {
        return false;
      }
    },
    [ensureMorePagesExtracted, followChunkPosition, resetToIdle]
  );

  const launchSelection = useCallback(
    (chunks: PdfReadAloudChunk[], runId: number, useBrowser: boolean) => {
      chunksRef.current = chunks;
      nextPageToExtractRef.current = -1;
      prefetchRef.current.clear();
      resolvedRef.current.clear();
      chunkSynthSpeedRef.current.clear();
      pumpRunningRef.current = false;
      standbyChunkIndexRef.current = -1;
      setupRef.current = readDefaultTtsSetup();
      usingBrowserFallbackRef.current = useBrowser;
      setMode("selection");
      modeRef.current = "selection";
      setTotalChunks(chunks.length);
      if (useBrowser) {
        void playBrowserChunkAt(0, runId, false);
      } else {
        void playChunkAt(0, runId, false);
      }
    },
    [playChunkAt, playBrowserChunkAt]
  );

  const launchFromPage = useCallback(
    async (startPageIndex: number, runId: number, useBrowser: boolean) => {
      const doc = pdfDocRef.current;
      if (!doc) return;
      chunksRef.current = [];
      prefetchRef.current.clear();
      resolvedRef.current.clear();
      chunkSynthSpeedRef.current.clear();
      pumpRunningRef.current = false;
      standbyChunkIndexRef.current = -1;
      setupRef.current = readDefaultTtsSetup();
      usingBrowserFallbackRef.current = useBrowser;
      setMode("document");
      modeRef.current = "document";
      setPhase("generating");
      setActiveText("Extracting page text…");

      let pageIdx = Math.max(0, Math.min(startPageIndex, doc.numPages - 1));
      let firstChunks: PdfReadAloudChunk[] = [];
      while (pageIdx < doc.numPages && firstChunks.length === 0) {
        firstChunks = await extractPdfPageChunks(doc, pageIdx, true);
        if (runIdRef.current !== runId) return;
        pageIdx += 1;
      }
      if (firstChunks.length === 0) {
        setError("No readable text found from this page onward (this PDF may be a scanned image).");
        resetToIdle();
        return;
      }
      chunksRef.current = firstChunks;
      nextPageToExtractRef.current = pageIdx;
      setTotalChunks(firstChunks.length);
      if (useBrowser) {
        void playBrowserChunkAt(0, runId, false);
      } else {
        void playChunkAt(0, runId, false);
      }
    },
    [playChunkAt, playBrowserChunkAt, resetToIdle]
  );

  const startWithStatusCheck = useCallback(
    (
      plan:
        | { kind: "selection"; chunks: PdfReadAloudChunk[] }
        | { kind: "document"; startPageIndex: number }
    ) => {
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

      void ttsStatus()
        .then((status) => {
          if (runIdRef.current !== runId) return;
          if (status.state === "ready") {
            if (plan.kind === "selection") launchSelection(plan.chunks, runId, false);
            else void launchFromPage(plan.startPageIndex, runId, false);
          } else if (status.state === "needs-download") {
            pendingStartRef.current = plan;
            setMode(plan.kind);
            setDownloadMb(status.downloadMb || 340);
            setActiveText(plan.kind === "selection" ? plan.chunks[0]?.text ?? null : `Page ${plan.startPageIndex + 1}`);
            setPhase("needs-download");
          } else {
            if (plan.kind === "selection") launchSelection(plan.chunks, runId, true);
            else void launchFromPage(plan.startPageIndex, runId, true);
          }
        })
        .catch(() => {
          if (runIdRef.current !== runId) return;
          if (plan.kind === "selection") launchSelection(plan.chunks, runId, true);
          else void launchFromPage(plan.startPageIndex, runId, true);
        });
    },
    [stopAudioOnly, launchSelection, launchFromPage]
  );

  const speakSelection = useCallback(
    (text: string, pageIndex: number, yFraction = 0, pdfRects?: PdfRect[]) => {
      const chunks = chunkPdfText(text, pageIndex, yFraction, pdfRects);
      if (chunks.length === 0) return;
      startWithStatusCheck({ kind: "selection", chunks });
    },
    [startWithStatusCheck]
  );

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
      ensureLookahead(nextRunId);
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
        void playBrowserChunkAt(curIdx, nextRunId, false);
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
          : 0;
      const remainingSec = currentAudio && curDur > 0 ? curDur - currentAudio.currentTime : 0;

      if (curPhase === "playing" && remainingSec > 0 && remainingSec <= 1.6) {
        ensureLookahead(nextRunId);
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
            ensureLookahead(nextRunId);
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

          const shouldPlay = phaseRef.current === "playing";
          activeSlotRef.current = nextSlot;
          standbyChunkIndexRef.current = -1;
          prevAudio.pause();
          if (shouldPlay) {
            await nextAudio.play();
          }
          if (runIdRef.current === nextRunId) {
            ensureLookahead(nextRunId);
          }
        } catch {
          // Cancelled by another voice switch, skip, or stop.
        }
      })();
    },
    [stopAudioOnly, playBrowserChunkAt, playChunkAt, synthChunk, ensureLookahead]
  );

  const speakFromPage = useCallback(
    (startPageIndex: number) => {
      if (!pdfDocRef.current) return;
      startWithStatusCheck({ kind: "document", startPageIndex });
    },
    [startWithStatusCheck]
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
        activeAudio()?.pause();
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
      if (target < 0) return;
      const runId = ++runIdRef.current;
      const hasResolved = resolvedRef.current.has(target);
      if (!hasResolved) {
        void cancelTts().catch(() => {});
        prefetchRef.current.clear();
      }
      pumpRunningRef.current = false;
      stopAudioOnly();
      if (usingBrowserFallbackRef.current) {
        void playBrowserChunkAt(target, runId, true);
      } else {
        void playChunkAt(target, runId, true);
      }
    },
    [stopAudioOnly, playBrowserChunkAt, playChunkAt]
  );

  const nextChunk = useCallback(() => {
    jumpToChunk(chunkIndexRef.current + 1);
  }, [jumpToChunk]);

  const prevChunk = useCallback(() => {
    const audio = activeAudio();
    if (!usingBrowserFallbackRef.current && audio && audio.currentTime > 2.5) {
      audio.currentTime = 0;
      if (phaseRef.current === "paused") {
        setPhase("playing");
        void audio.play().catch(() => {});
      }
      return;
    }
    jumpToChunk(Math.max(0, chunkIndexRef.current - 1));
  }, [jumpToChunk]);

  const jumpToActivePage = useCallback(() => {
    const chunk = chunksRef.current[chunkIndexRef.current];
    if (chunk) followChunkPosition(chunk, true);
  }, [followChunkPosition]);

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
        if (pending?.kind === "selection") {
          launchSelection(pending.chunks, runId, false);
        } else if (pending?.kind === "document") {
          void launchFromPage(pending.startPageIndex, runId, false);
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
  }, [launchSelection, launchFromPage, resetToIdle]);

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

  // Dual audio lifecycle.
  useEffect(() => {
    const a0 = new Audio();
    const a1 = new Audio();
    audioPairRef.current = [a0, a1];

    const makeOnEnded = (slot: 0 | 1) => () => {
      if (activeSlotRef.current !== slot || phaseRef.current !== "playing") return;
      const runId = runIdRef.current;
      void playChunkAt(chunkIndexRef.current + 1, runId, false);
    };
    const makeOnError = (slot: 0 | 1) => () => {
      if (activeSlotRef.current !== slot) return;
      if (phaseRef.current === "playing") resetToIdle();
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
      scheduleTtsRelease();
    };
  }, [playChunkAt, resetToIdle]);

  // Stop reading if PDF changes.
  useEffect(() => {
    stop();
  }, [pdfDoc, stop]);

  // Keyboard & hardware media key controls while PDF read-aloud is active:
  //   - Escape: stop reading
  //   - Spacebar: toggle pause/play (whenever not typing in a text note, comment box, or input)
  //   - Hardware media keys: MediaPlayPause / MediaPlay / MediaPause / MediaStop / Next / Prev
  useEffect(() => {
    if (phase !== "playing" && phase !== "paused" && phase !== "generating") return;

    const isEditable = (el: EventTarget | null): boolean =>
      el instanceof HTMLElement &&
      (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");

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
      if (
        isSpace &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (phaseRef.current === "playing" || phaseRef.current === "paused") &&
        !isEditable(e.target) &&
        !isEditable(document.activeElement)
      ) {
        e.preventDefault();
        e.stopPropagation();
        togglePause();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [phase, stop, togglePause, nextChunk, prevChunk]);

  // Windows SMTC / OS Media Session integration for hardware keyboard Play/Pause keys.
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
    mode,
    activeText,
    activePageIndex,
    activeRects,
    chunkIndex,
    totalChunks,
    autoFollow,
    toggleAutoFollow,
    speed,
    voice,
    setSpeed,
    setVoice,
    downloadMb,
    downloadProgress,
    error,
    speakSelection,
    speakFromPage,
    togglePause,
    nextChunk,
    prevChunk,
    jumpToActivePage,
    stop,
    confirmDownload,
    cancelDownload,
    dismissPrompt,
    clearError,
  };
}
