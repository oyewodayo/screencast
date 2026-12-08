import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPronunciationDict,
  estimateSeconds,
  formatDuration,
  isCancelled,
  pauseValueFor,
  readDefaultTtsSetup,
  readVoicePrefs,
  syncVoicePrefsFromDefaults,
  VOICES,
  wordCount,
  writeVoicePrefs,
} from "./aiVoice";
import { DEFAULT_SETTINGS, saveSettings } from "./appSettings";

describe("AI voice helpers", () => {
  it("counts words", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("   ")).toBe(0);
    expect(wordCount("Hello,  world\nagain")).toBe(3);
  });

  it("estimates reading time from words, pace and pauses", () => {
    expect(estimateSeconds("", 1, 1)).toBe(0);
    const text = "One two three four five six seven. Eight nine ten eleven twelve thirteen.";
    const normal = estimateSeconds(text, 1, 1);
    expect(normal).toBeGreaterThan(5);
    expect(normal).toBeLessThan(10);
    expect(estimateSeconds(text, 1.25, 1)).toBeLessThan(normal);
    expect(estimateSeconds(text, 1, 1.6)).toBeGreaterThan(normal);
  });

  it("formats durations", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(42.4)).toBe("42s");
    expect(formatDuration(125)).toBe("2m 05s");
  });

  it("recognises a cancelled run", () => {
    expect(isCancelled("TTS_CANCELLED")).toBe(true);
    expect(isCancelled(new Error("BACKGROUND cancelled"))).toBe(true);
    expect(isCancelled("disk full")).toBe(false);
  });

  it("offers each voice once, with exactly one recommendation", () => {
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(VOICES.length);
    expect(VOICES.filter((v) => v.recommended)).toHaveLength(1);
  });

  it("maps pause styles to gap scales", () => {
    expect(pauseValueFor("brisk")).toBe(0.6);
    expect(pauseValueFor("natural")).toBe(1);
    expect(pauseValueFor("measured")).toBe(1.6);
  });

  it("applies pronunciation dictionary rules with word boundaries, longest-first priority, and symbol safety", () => {
    const dict = [
      { term: "SQL", spoken: "sequel" },
      { term: "Briefcast", spoken: "Brief-cast" },
      { term: "Briefcast Pro", spoken: "Brief-cast Professional" },
      { term: "C++", spoken: "C plus plus" },
    ];
    expect(applyPronunciationDict("Use SQL with MySQL in Briefcast Pro and Briefcast for C++.", dict)).toBe(
      "Use sequel with MySQL in Brief-cast Professional and Brief-cast for C plus plus."
    );
    // Case-insensitive match and literal `$` in replacement string.
    expect(applyPronunciationDict("sql costs", [{ term: "SQL", spoken: "$5 sequel" }])).toBe("$5 sequel costs");
  });
});

describe("default TTS setup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads validated defaults from AppSettings and syncs AI voice prefs without dropping the script draft", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    vi.stubGlobal("CustomEvent", class { constructor(public type: string, public init?: unknown) {} });

    saveSettings({
      ...DEFAULT_SETTINGS,
      ttsDefaultVoice: "bm_george",
      ttsDefaultSpeed: 1.15,
      ttsDefaultPause: "measured",
    });

    expect(readDefaultTtsSetup()).toEqual({
      voice: "bm_george",
      speed: 1.15,
      pause: "measured",
      pauseValue: 1.6,
    });

    writeVoicePrefs({ voice: "af_heart", speed: 1, pause: "natural", text: "Keep my script draft" });
    syncVoicePrefsFromDefaults({ voice: "bm_george", speed: 1.15, pause: "measured" });
    expect(readVoicePrefs()).toEqual({
      voice: "bm_george",
      speed: 1.15,
      pause: "measured",
      text: "Keep my script draft",
    });
  });
});
