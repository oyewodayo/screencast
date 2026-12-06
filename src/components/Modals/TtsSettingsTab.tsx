// components/Modals/TtsSettingsTab.tsx
//
// Default Text-to-Speech setup in General Settings (shown once the offline Kokoro voice model has
// been downloaded). Configures the default voice, speaking speed, and sentence pauses used by
// Docs Read Aloud and the video editor's AI Voice panel, with ear-first voice previews.
import React, { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { IoCheckmark, IoLockClosedOutline, IoPause, IoPlay, IoVolumeHighOutline } from "react-icons/io5";
import { AppSettings } from "../../utils/appSettings";
import {
  isCancelled,
  keepTtsWarm,
  MAX_SPEED,
  MIN_SPEED,
  PAUSE_STYLES,
  pauseValueFor,
  scheduleTtsRelease,
  ttsPreview,
  ttsSpeak,
  VOICES,
  type PauseStyleId,
} from "../../utils/aiVoice";

interface TtsSettingsTabProps {
  settings: AppSettings;
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

const TEST_LINE = "Briefcast reads your selected text aloud using your default offline voice and pace.";

const TtsSettingsTab: React.FC<TtsSettingsTabProps> = ({ settings, update }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null); // voice id or "__test__"
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    keepTtsWarm();
    const audio = new Audio();
    const onDone = () => setPlayingId(null);
    audio.addEventListener("ended", onDone);
    audio.addEventListener("pause", onDone);
    audio.addEventListener("error", onDone);
    audioRef.current = audio;
    return () => {
      audio.pause();
      audio.removeEventListener("ended", onDone);
      audio.removeEventListener("pause", onDone);
      audio.removeEventListener("error", onDone);
      audioRef.current = null;
      scheduleTtsRelease();
    };
  }, []);

  const stopAudio = () => {
    audioRef.current?.pause();
    setPlayingId(null);
  };

  const playFile = (path: string, id: string) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.pause();
    audio.src = convertFileSrc(path);
    setPlayingId(id);
    void audio.play().catch(() => setPlayingId(null));
  };

  const toggleVoiceSample = async (voiceId: string) => {
    if (playingId === voiceId) {
      stopAudio();
      return;
    }
    setError(null);
    setLoadingId(voiceId);
    try {
      const path = await ttsPreview(voiceId);
      playFile(path, voiceId);
    } catch (e) {
      if (!isCancelled(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingId(null);
    }
  };

  const toggleTestSetup = async () => {
    if (playingId === "__test__") {
      stopAudio();
      return;
    }
    setError(null);
    setLoadingId("__test__");
    try {
      const spoken = await ttsSpeak(
        TEST_LINE,
        settings.ttsDefaultVoice,
        settings.ttsDefaultSpeed,
        pauseValueFor(settings.ttsDefaultPause as PauseStyleId)
      );
      playFile(spoken.path, "__test__");
    } catch (e) {
      if (!isCancelled(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingId(null);
    }
  };

  const selectedVoice = VOICES.find((v) => v.id === settings.ttsDefaultVoice) ?? VOICES[0];
  const selectedPause = PAUSE_STYLES.find((p) => p.id === settings.ttsDefaultPause) ?? PAUSE_STYLES[1];

  return (
    <div className="flex flex-col gap-6">
      <div>
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
            Default voice
          </h3>
          <button
            type="button"
            disabled={loadingId !== null && loadingId !== "__test__"}
            onClick={() => void toggleTestSetup()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/25 disabled:opacity-50 transition-colors"
          >
            {playingId === "__test__" ? <IoPause size={12} /> : <IoVolumeHighOutline size={13} />}
            {loadingId === "__test__" ? "Generating…" : playingId === "__test__" ? "Stop test" : `Test ${selectedVoice.name}`}
          </button>
        </div>

        <p className="text-xs text-neutral-500 dark:text-neutral-400 -mt-1.5 mb-3">
          Used when reading selected text aloud in Docs and as the starting voice for AI voice-overs in the video editor.
        </p>

        {error && (
          <div className="mb-3 px-3 py-2 rounded-lg text-xs bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-500/20">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          {VOICES.map((v) => {
            const active = v.id === settings.ttsDefaultVoice;
            const isPlaying = playingId === v.id;
            const isLoading = loadingId === v.id;
            return (
              <div
                key={v.id}
                role="button"
                tabIndex={0}
                onClick={() => update("ttsDefaultVoice", v.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    update("ttsDefaultVoice", v.id);
                  }
                }}
                className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left cursor-pointer transition-colors ${
                  active
                    ? "border-blue-500 bg-blue-50/70 dark:bg-blue-500/10 dark:border-blue-400/70"
                    : "border-neutral-200 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700 bg-white dark:bg-neutral-900"
                }`}
              >
                <button
                  type="button"
                  title={isPlaying ? "Stop sample" : `Preview ${v.name}`}
                  disabled={isLoading}
                  onClick={(e) => {
                    e.stopPropagation();
                    void toggleVoiceSample(v.id);
                  }}
                  className={`shrink-0 h-7 w-7 rounded-full inline-flex items-center justify-center transition-colors ${
                    isPlaying
                      ? "bg-blue-600 text-white"
                      : "bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                  }`}
                >
                  {isLoading ? (
                    <span className="h-3 w-3 rounded-full border-2 border-current border-t-transparent animate-spin" />
                  ) : isPlaying ? (
                    <IoPause size={11} />
                  ) : (
                    <IoPlay size={11} className="ml-0.5" />
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium text-neutral-800 dark:text-neutral-100 truncate">
                      {v.name}
                    </span>
                    {active ? (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300">
                        Default
                      </span>
                    ) : v.recommended ? (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400">
                        Recommended
                      </span>
                    ) : null}
                  </div>
                  <div className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                    {v.accent} {v.gender} · {v.feel}
                  </div>
                </div>
                {active && <IoCheckmark size={16} className="shrink-0 text-blue-600 dark:text-blue-400" />}
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mb-3">
          Default pace
        </h3>
        <div className="flex flex-col gap-3">
          <label className="flex items-center justify-between gap-4">
            <span className="text-sm text-neutral-700 dark:text-neutral-300">Speaking speed</span>
            <div className="flex items-center gap-2.5">
              <input
                type="range"
                min={Math.round(MIN_SPEED * 100)}
                max={Math.round(MAX_SPEED * 100)}
                step={5}
                value={Math.round(settings.ttsDefaultSpeed * 100)}
                onChange={(e) => update("ttsDefaultSpeed", Number(e.target.value) / 100)}
                className="w-32 accent-blue-500"
              />
              <button
                type="button"
                title="Reset speed to 1.00x"
                onClick={() => update("ttsDefaultSpeed", 1)}
                className="text-xs tabular-nums w-11 text-right text-neutral-600 dark:text-neutral-300 hover:text-blue-600 dark:hover:text-blue-400"
              >
                {settings.ttsDefaultSpeed.toFixed(2)}×
              </button>
            </div>
          </label>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-sm text-neutral-700 dark:text-neutral-300">Sentence pauses</span>
              <span className="text-xs text-neutral-400 dark:text-neutral-500">{selectedPause.hint}</span>
            </div>
            <div className="flex items-center gap-1.5 p-1 rounded-lg bg-neutral-100 dark:bg-neutral-800">
              {PAUSE_STYLES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => update("ttsDefaultPause", p.id)}
                  className={`flex-1 px-2.5 py-1.5 rounded-md text-sm font-medium transition-colors ${
                    settings.ttsDefaultPause === p.id
                      ? "bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-50 shadow-sm"
                      : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-4 pt-2 border-t border-neutral-200/70 dark:border-neutral-800 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                Auto-scroll & flip pages while reading
              </div>
              <div className="text-xs text-neutral-500 dark:text-neutral-400">
                Smoothly follows spoken text in Docs and automatically flips PDF pages when reading reaches the end of a page.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.ttsAutoScroll ?? true}
              onChange={(e) => update("ttsAutoScroll", e.target.checked)}
              className="w-4 h-4 accent-blue-500 cursor-pointer shrink-0"
            />
          </label>
        </div>
      </div>

      <div className="flex items-center gap-2 px-3 py-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400">
        <IoLockClosedOutline size={14} className="shrink-0 text-neutral-400" />
        <span>
          Offline neural voice model installed. Text is synthesized locally on your PC and never sent to external servers.
        </span>
      </div>
    </div>
  );
};

export default TtsSettingsTab;
