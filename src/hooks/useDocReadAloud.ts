// hooks/useDocReadAloud.ts
//
// Reads selected text aloud in Docs using Briefcast's offline Kokoro-82M neural voice engine
// (src-tauri/src/commands/tts.rs -> tts_speak) and the user's default TTS setup from Settings.
// Handles first-time model download with real progress/cancel, instant cached playback on repeats,
// toggle-to-stop, and clean engine memory release after idle.
import { useCallback, useEffect, useRef, useState } from "react";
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
} from "../utils/aiVoice";

export type ReadAloudPhase = "idle" | "needs-download" | "downloading" | "generating" | "playing";

export interface DocReadAloudController {
  phase: ReadAloudPhase;
  activeText: string | null;
  downloadMb: number;
  downloadProgress: { downloaded: number; total: number } | null;
  error: string | null;
  speak: (text: string) => void;
  stop: () => void;
  confirmDownload: () => void;
  cancelDownload: () => void;
  dismissPrompt: () => void;
  clearError: () => void;
}

function normalizeSpeechText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export default function useDocReadAloud(): DocReadAloudController {
  const [phase, setPhase] = useState<ReadAloudPhase>("idle");
  const [activeText, setActiveText] = useState<string | null>(null);
  const [downloadMb, setDownloadMb] = useState(340);
  const [downloadProgress, setDownloadProgress] = useState<{ downloaded: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const runIdRef = useRef(0);
  const pendingTextRef = useRef<string | null>(null);
  const phaseRef = useRef<ReadAloudPhase>("idle");
  const activeTextRef = useRef<string | null>(null);
  phaseRef.current = phase;
  activeTextRef.current = activeText;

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

  const stop = useCallback(() => {
    runIdRef.current += 1;
    pendingTextRef.current = null;
    if (phaseRef.current === "generating") {
      void cancelTts().catch(() => {});
    }
    stopAudioOnly();
    setPhase("idle");
    setActiveText(null);
  }, [stopAudioOnly]);

  const speakWithEngine = useCallback(
    async (text: string, runId: number) => {
      keepTtsWarm();
      setError(null);
      setActiveText(text);
      setPhase("generating");
      try {
        const { voice, speed, pauseValue } = readDefaultTtsSetup();
        const spoken = await ttsSpeak(text, voice, speed, pauseValue);
        if (runIdRef.current !== runId) return;
        const audio = audioRef.current;
        if (!audio) {
          setPhase("idle");
          setActiveText(null);
          return;
        }
        audio.src = convertFileSrc(spoken.path);
        setPhase("playing");
        await audio.play();
      } catch (e) {
        if (runIdRef.current !== runId) return;
        if (!isCancelled(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
        setPhase("idle");
        setActiveText(null);
      }
    },
    []
  );

  const speakFallbackBrowser = useCallback((text: string, runId: number): boolean => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return false;
    try {
      const utter = new SpeechSynthesisUtterance(text);
      const { speed } = readDefaultTtsSetup();
      utter.rate = speed;
      utter.onend = () => {
        if (runIdRef.current !== runId) return;
        setPhase("idle");
        setActiveText(null);
      };
      utter.onerror = () => {
        if (runIdRef.current !== runId) return;
        setPhase("idle");
        setActiveText(null);
      };
      setActiveText(text);
      setPhase("playing");
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
      return true;
    } catch {
      return false;
    }
  }, []);

  const speak = useCallback(
    (rawText: string) => {
      const text = normalizeSpeechText(rawText);
      if (!text) return;

      // Clicking Read aloud again on the same active passage toggles it off.
      if ((phaseRef.current === "playing" || phaseRef.current === "generating") && activeTextRef.current === text) {
        stop();
        return;
      }

      if (phaseRef.current === "downloading") return;

      const runId = ++runIdRef.current;
      if (phaseRef.current === "generating") {
        void cancelTts().catch(() => {});
      }
      stopAudioOnly();
      setError(null);

      void ttsStatus()
        .then((status) => {
          if (runIdRef.current !== runId) return;
          if (status.state === "ready") {
            void speakWithEngine(text, runId);
          } else if (status.state === "needs-download") {
            pendingTextRef.current = text;
            setDownloadMb(status.downloadMb || 340);
            setActiveText(text);
            setPhase("needs-download");
          } else {
            if (!speakFallbackBrowser(text, runId)) {
              setError("Offline voice isn't supported on this system.");
              setPhase("idle");
              setActiveText(null);
            }
          }
        })
        .catch((e) => {
          if (runIdRef.current !== runId) return;
          if (!speakFallbackBrowser(text, runId)) {
            setError(e instanceof Error ? e.message : String(e));
            setPhase("idle");
            setActiveText(null);
          }
        });
    },
    [stop, stopAudioOnly, speakWithEngine, speakFallbackBrowser]
  );

  const confirmDownload = useCallback(() => {
    if (phaseRef.current === "downloading") return;
    const textToSpeak = pendingTextRef.current;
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
        pendingTextRef.current = null;
        if (textToSpeak) {
          void speakWithEngine(textToSpeak, runId);
        } else {
          setPhase("idle");
          setActiveText(null);
        }
      })
      .catch((e) => {
        unlisten?.();
        unlisten = null;
        setDownloadProgress(null);
        if (runIdRef.current !== runId) return;
        pendingTextRef.current = null;
        if (!isCancelled(e)) {
          setError(e instanceof Error ? e.message : String(e));
        }
        setPhase("idle");
        setActiveText(null);
      });
  }, [speakWithEngine]);

  const cancelDownload = useCallback(() => {
    runIdRef.current += 1;
    pendingTextRef.current = null;
    void cancelTtsDownload().catch(() => {});
    setDownloadProgress(null);
    setPhase("idle");
    setActiveText(null);
  }, []);

  const dismissPrompt = useCallback(() => {
    pendingTextRef.current = null;
    setError(null);
    if (phaseRef.current === "needs-download") {
      setPhase("idle");
      setActiveText(null);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    const audio = new Audio();
    const onEnded = () => {
      setPhase((cur) => (cur === "playing" ? "idle" : cur));
      setActiveText((cur) => (phaseRef.current === "playing" ? null : cur));
    };
    const onError = () => {
      if (phaseRef.current === "playing") {
        setPhase("idle");
        setActiveText(null);
      }
    };
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audioRef.current = audio;
    return () => {
      runIdRef.current += 1;
      if (phaseRef.current === "generating") void cancelTts().catch(() => {});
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
      scheduleTtsRelease();
    };
  }, []);

  // Pressing Escape while reading aloud stops playback immediately.
  useEffect(() => {
    if (phase !== "playing" && phase !== "generating") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") stop();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, stop]);

  return {
    phase,
    activeText,
    downloadMb,
    downloadProgress,
    error,
    speak,
    stop,
    confirmDownload,
    cancelDownload,
    dismissPrompt,
    clearError,
  };
}
