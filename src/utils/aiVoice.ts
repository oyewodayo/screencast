// The AI voice (components/docker/AiVoicePanel.tsx, Docs Read Aloud, Settings > Text-to-Speech;
// engine in src-tauri/src/services/tts.rs). Wrappers for its commands, what each voice is like,
// and the small pure helpers shared across video voice-overs, Docs read-aloud, and Settings.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadSettings, updateSettings, type TtsPronunciationEntry } from "./appSettings";

export interface VoiceMeta {
  id: string;
  name: string;
  // "Female" / "Male" and the accent - what a person picks a voice by.
  gender: "Female" | "Male";
  accent: "American" | "British";
  // A few words on what it sounds like.
  feel: string;
  recommended?: boolean;
}

// Mirrors the voices services/tts.rs offers (it refuses an id it doesn't know).
export const VOICES: VoiceMeta[] = [
  { id: "af_heart", name: "Heart", gender: "Female", accent: "American", feel: "Warm and expressive", recommended: true },
  { id: "af_bella", name: "Bella", gender: "Female", accent: "American", feel: "Bright and upbeat" },
  { id: "af_nicole", name: "Nicole", gender: "Female", accent: "American", feel: "Soft and close" },
  { id: "af_aoede", name: "Aoede", gender: "Female", accent: "American", feel: "Smooth and clear" },
  { id: "af_kore", name: "Kore", gender: "Female", accent: "American", feel: "Calm and steady" },
  { id: "af_sarah", name: "Sarah", gender: "Female", accent: "American", feel: "Friendly, conversational" },
  { id: "af_nova", name: "Nova", gender: "Female", accent: "American", feel: "Crisp and modern" },
  { id: "am_michael", name: "Michael", gender: "Male", accent: "American", feel: "Confident narrator" },
  { id: "am_fenrir", name: "Fenrir", gender: "Male", accent: "American", feel: "Deep and grounded" },
  { id: "am_puck", name: "Puck", gender: "Male", accent: "American", feel: "Light and lively" },
  { id: "bf_emma", name: "Emma", gender: "Female", accent: "British", feel: "Polished and clear" },
  { id: "bf_isabella", name: "Isabella", gender: "Female", accent: "British", feel: "Warm and measured" },
  { id: "bm_george", name: "George", gender: "Male", accent: "British", feel: "Classic narrator" },
  { id: "bm_fable", name: "Fable", gender: "Male", accent: "British", feel: "Storyteller" },
];

export type TtsStatus = { state: "ready" | "needs-download" | "unsupported"; downloadMb: number };
export interface SpokenFile {
  path: string;
  seconds: number;
  cached: boolean;
}

// A voice-over in the library, with what it was made from (services' tts_history). text/speed/
// pause are null for one made before v0.1.4, when scripts weren't kept.
export interface VoiceOverEntry {
  path: string;
  seconds: number;
  text: string | null;
  voice: string | null;
  speed: number | null;
  pause: number | null;
  createdAt: number;
}

export const ttsStatus = () => invoke<TtsStatus>("tts_status");
export const ttsHistory = () => invoke<VoiceOverEntry[]>("tts_history");
export const downloadTts = () => invoke<void>("download_tts");
export const cancelTtsDownload = () => invoke<void>("cancel_tts_download");
export function readPronunciationDict(): TtsPronunciationEntry[] {
  const raw = loadSettings().ttsPronunciationDict;
  return Array.isArray(raw) ? raw.filter((e) => e && typeof e.term === "string" && typeof e.spoken === "string") : [];
}

export function writePronunciationDict(entries: TtsPronunciationEntry[]): void {
  const cleaned = entries
    .map((e) => ({ term: e.term.trim(), spoken: e.spoken.trim() }))
    .filter((e) => e.term.length > 0 && e.spoken.length > 0);
  updateSettings({ ttsPronunciationDict: cleaned });
}

// Rewrites custom brand names, acronyms, and technical terms into their spoken form before Kokoro
// synthesizes audio. Longest terms match first, and word-character edges respect token boundaries
// so e.g. "SQL" -> "sequel" won't corrupt "MySQL" unless "MySQL" has its own entry.
export function applyPronunciationDict(text: string, entries?: TtsPronunciationEntry[]): string {
  const list = (entries ?? readPronunciationDict())
    .map((e) => ({ term: e.term.trim(), spoken: e.spoken.trim() }))
    .filter((e) => e.term.length > 0 && e.spoken.length > 0);
  if (list.length === 0 || !text) return text;
  const sorted = [...list].sort((a, b) => b.term.length - a.term.length);
  let out = text;
  for (const { term, spoken } of sorted) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const startsWord = /^[A-Za-z0-9_]/.test(term);
    const endsWord = /[A-Za-z0-9_]$/.test(term);
    const pattern = `${startsWord ? "(?<![A-Za-z0-9_])" : ""}${escaped}${endsWord ? "(?![A-Za-z0-9_])" : ""}`;
    out = out.replace(new RegExp(pattern, "gi"), () => spoken);
  }
  return out;
}

export const ttsSynthesize = (text: string, voice: string, speed: number, pause: number) =>
  invoke<SpokenFile>("tts_synthesize", { text: applyPronunciationDict(text), voice, speed, pause });
export const ttsSpeak = (text: string, voice: string, speed: number, pause: number) =>
  invoke<SpokenFile>("tts_speak", { text: applyPronunciationDict(text), voice, speed, pause });
export const cancelTts = () => invoke<void>("cancel_tts");
export const ttsPreview = (voice: string) => invoke<string>("tts_preview", { voice });
export const ttsRelease = () => invoke<void>("tts_release");

// Shared idle-release timer for the loaded Kokoro engine (~500 MB in RAM). Every surface that uses
// TTS (AiVoicePanel, Docs Read Aloud, Settings > Text-to-Speech) cancels the timer on use and
// schedules a 2-minute release when done so switching between Docs and Settings finds it warm.
let sharedReleaseTimer: ReturnType<typeof setTimeout> | undefined;

export function keepTtsWarm(): void {
  if (sharedReleaseTimer) {
    clearTimeout(sharedReleaseTimer);
    sharedReleaseTimer = undefined;
  }
}

export function scheduleTtsRelease(delayMs = 120_000): void {
  keepTtsWarm();
  sharedReleaseTimer = setTimeout(() => {
    sharedReleaseTimer = undefined;
    void ttsRelease().catch(() => {});
  }, delayMs);
}

export const onTtsDownload = (cb: (p: { downloaded: number; total: number }) => void) => listen<{ downloaded: number; total: number }>("tts-download", (e) => cb(e.payload));
export const onTtsProgress = (cb: (p: { done: number; total: number }) => void) => listen<{ done: number; total: number }>("tts-progress", (e) => cb(e.payload));

export const isCancelled = (err: unknown) => /cancel/i.test(err instanceof Error ? err.message : String(err));

// How the gaps between sentences are set. The number scales the silence the engine puts between them.
export const PAUSE_STYLES = [
  { id: "brisk", label: "Brisk", value: 0.6, hint: "Short gaps - energetic, ad or social style" },
  { id: "natural", label: "Natural", value: 1, hint: "How a person reads aloud" },
  { id: "measured", label: "Measured", value: 1.6, hint: "Long gaps - lectures and documentary narration" },
] as const;
export type PauseStyleId = (typeof PAUSE_STYLES)[number]["id"];

// The pause style nearest a stored gap scale.
export function pauseStyleFor(value: number): PauseStyleId {
  return PAUSE_STYLES.reduce((best, p) => (Math.abs(p.value - value) < Math.abs(best.value - value) ? p : best)).id;
}

export function pauseValueFor(id: PauseStyleId): number {
  return PAUSE_STYLES.find((p) => p.id === id)?.value ?? 1;
}

// The words a pre-v0.1.4 voice-over still carries, from "AI voice - <words> - <voice> <key>.wav".
export function wordsFromFileName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const m = /^AI voice - (.*) - [a-z]{2}_[a-z]+ [0-9a-f]+\.wav$/i.exec(name);
  return m ? m[1] : name.replace(/\.wav$/i, "");
}

export const MIN_SPEED = 0.7;
export const MAX_SPEED = 1.3;

export function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

// A reading estimate shown before generating: the voice reads about 2.6 words a second at its own
// pace, plus the gaps after sentences. Within a few seconds of the real thing - it only sets expectations.
export function estimateSeconds(text: string, speed: number, pause: number): number {
  const words = wordCount(text);
  if (words === 0) return 0;
  const sentences = (text.match(/[.!?…]+(\s|$)/g) ?? []).length + (text.match(/\n+/g) ?? []).length;
  const speech = words / 2.6 / speed;
  const gaps = (sentences * 0.3 * pause) / speed;
  return speech + gaps;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export interface VoicePrefs {
  voice: string;
  speed: number;
  pause: PauseStyleId;
  text: string;
}
const PREFS_KEY = "briefcast.aiVoice";
const DEFAULT_PREFS: VoicePrefs = { voice: "af_heart", speed: 1, pause: "natural", text: "" };

export interface TtsDefaults {
  voice: string;
  speed: number;
  pause: PauseStyleId;
  pauseValue: number;
}

export function readDefaultTtsSetup(): TtsDefaults {
  const s = loadSettings();
  const voice = VOICES.some((v) => v.id === s.ttsDefaultVoice) ? s.ttsDefaultVoice : DEFAULT_PREFS.voice;
  const speed = typeof s.ttsDefaultSpeed === "number" ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, s.ttsDefaultSpeed)) : DEFAULT_PREFS.speed;
  const pause: PauseStyleId = PAUSE_STYLES.some((p) => p.id === s.ttsDefaultPause) ? s.ttsDefaultPause : DEFAULT_PREFS.pause;
  return { voice, speed, pause, pauseValue: pauseValueFor(pause) };
}

export function readVoicePrefs(): VoicePrefs {
  const defaults = readDefaultTtsSetup();
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      voice: VOICES.some((v) => v.id === saved.voice) ? saved.voice : defaults.voice,
      speed: typeof saved.speed === "number" ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, saved.speed)) : defaults.speed,
      pause: PAUSE_STYLES.some((p) => p.id === saved.pause) ? saved.pause : defaults.pause,
      text: typeof saved.text === "string" ? saved.text : "",
    };
  } catch {
    return { voice: defaults.voice, speed: defaults.speed, pause: defaults.pause, text: "" };
  }
}

export function writeVoicePrefs(prefs: VoicePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode or a full quota: the panel works the same, it just forgets.
  }
}

// Updates the AI voice panel's stored voice/speed/pause when the user changes their default TTS
// setup in General Settings, while keeping whatever script draft they had in progress.
export function syncVoicePrefsFromDefaults(defaults: { voice: string; speed: number; pause: PauseStyleId }): void {
  const current = readVoicePrefs();
  writeVoicePrefs({ ...current, voice: defaults.voice, speed: defaults.speed, pause: defaults.pause });
}
