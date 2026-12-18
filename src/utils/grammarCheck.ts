// utils/grammarCheck.ts
//
// Frontend bridge, pure edit helpers, and React hook for Briefcast's offline `harper-core`
// grammar, spelling, punctuation, and style linter (src-tauri/src/services/grammar.rs).
// Works across Screen OCR, Image OCR, Briefcast Docs, Design Board, Whiteboard, and Captions.
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { loadSettings, SETTINGS_CHANGED_DOM_EVENT, type AppSettings } from "./appSettings";

export type GrammarDialect = "american" | "british" | "canadian" | "australian" | "indian";

export type GrammarCategory = "spelling" | "grammar" | "style" | "punctuation" | "capitalization";

export interface GrammarSuggestion {
  kind: "replace" | "remove" | "insertAfter";
  text: string;
  label: string;
}

export interface GrammarLint {
  id: string;
  /** UTF-16 code-unit offsets into the checked string (exact match for JS slice & ProseMirror). */
  start: number;
  end: number;
  original: string;
  category: GrammarCategory;
  message: string;
  suggestions: GrammarSuggestion[];
}

export interface GrammarCheckResult {
  lints: GrammarLint[];
  dialect: GrammarDialect;
}

export interface GrammarBlockInput {
  id: string;
  text: string;
}

export interface GrammarBlockResult {
  id: string;
  lints: GrammarLint[];
}

export const GRAMMAR_DIALECTS: { id: GrammarDialect; label: string; short: string }[] = [
  { id: "american", label: "English (US)", short: "US" },
  { id: "british", label: "English (UK)", short: "UK" },
  { id: "canadian", label: "English (Canada)", short: "CA" },
  { id: "australian", label: "English (Australia)", short: "AU" },
  { id: "indian", label: "English (India)", short: "IN" },
];

export const GRAMMAR_DICT_CHANGED_EVENT = "briefcast:grammar-dictionary-changed";

export function categoryMeta(category: GrammarCategory): {
  label: string;
  actionTitle: string;
  underlineColor: string;
  badgeClass: string;
  dotClass: string;
} {
  switch (category) {
    case "spelling":
      return {
        label: "Spelling",
        actionTitle: "Fix spelling",
        underlineColor: "#ef4444",
        badgeClass: "bg-red-500/15 text-red-600 dark:text-red-300",
        dotClass: "bg-red-500",
      };
    case "style":
      return {
        label: "Style",
        actionTitle: "Improve clarity",
        underlineColor: "#f59e0b",
        badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        dotClass: "bg-amber-500",
      };
    case "punctuation":
      return {
        label: "Punctuation",
        actionTitle: "Fix punctuation",
        underlineColor: "#3b82f6",
        badgeClass: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
        dotClass: "bg-blue-500",
      };
    case "capitalization":
      return {
        label: "Capitalization",
        actionTitle: "Fix capitalization",
        underlineColor: "#3b82f6",
        badgeClass: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
        dotClass: "bg-blue-500",
      };
    default:
      return {
        label: "Grammar",
        actionTitle: "Fix grammar",
        underlineColor: "#3b82f6",
        badgeClass: "bg-blue-500/15 text-blue-600 dark:text-blue-300",
        dotClass: "bg-blue-500",
      };
  }
}

/** Applies a single GrammarSuggestion at `[lint.start, lint.end)` in `text`. */
export function applyGrammarSuggestion(
  text: string,
  lint: Pick<GrammarLint, "start" | "end">,
  suggestion: GrammarSuggestion
): string {
  const start = Math.max(0, Math.min(lint.start, text.length));
  const end = Math.max(start, Math.min(lint.end, text.length));
  if (suggestion.kind === "remove") {
    // Clean up double space left behind when removing a standalone word.
    const before = text.slice(0, start);
    const after = text.slice(end);
    if (before.endsWith(" ") && after.startsWith(" ")) {
      return before + after.slice(1);
    }
    return before + after;
  }
  if (suggestion.kind === "insertAfter") {
    return text.slice(0, end) + suggestion.text + text.slice(end);
  }
  return text.slice(0, start) + suggestion.text + text.slice(end);
}

/**
 * Applies the top suggestion of every non-overlapping actionable lint from right to left so
 * earlier offsets remain valid throughout the pass.
 */
export function applyAllLintsLocally(text: string, lints: GrammarLint[]): string {
  const actionable = lints
    .filter((l) => l.suggestions.length > 0 && l.start >= 0 && l.end <= text.length && l.end >= l.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  // Drop overlapping spans (keep the earliest/longest).
  const nonOverlapping: GrammarLint[] = [];
  let lastEnd = -1;
  for (const lint of actionable) {
    if (lint.start < lastEnd) continue;
    nonOverlapping.push(lint);
    lastEnd = lint.end;
  }

  let out = text;
  for (let i = nonOverlapping.length - 1; i >= 0; i--) {
    const lint = nonOverlapping[i];
    out = applyGrammarSuggestion(out, lint, lint.suggestions[0]);
  }
  return out;
}

export async function checkGrammarText(
  text: string,
  dialect?: GrammarDialect,
  ignoreWords?: string[]
): Promise<GrammarCheckResult> {
  if (!text.trim()) {
    return { lints: [], dialect: dialect ?? "american" };
  }
  return invoke<GrammarCheckResult>("grammar_check_text", {
    text,
    dialect: dialect ?? loadSettings().grammarDialect ?? "american",
    ignoreWords,
  });
}

export async function checkGrammarBlocks(
  blocks: GrammarBlockInput[],
  dialect?: GrammarDialect
): Promise<GrammarBlockResult[]> {
  if (blocks.length === 0) return [];
  return invoke<GrammarBlockResult[]>("grammar_check_blocks", {
    blocks,
    dialect: dialect ?? loadSettings().grammarDialect ?? "american",
  });
}

export async function addGrammarDictionaryWord(word: string): Promise<string[]> {
  const updated = await invoke<string[]>("grammar_add_dictionary_word", { word });
  window.dispatchEvent(new CustomEvent(GRAMMAR_DICT_CHANGED_EVENT, { detail: updated }));
  return updated;
}

export async function removeGrammarDictionaryWord(word: string): Promise<string[]> {
  const updated = await invoke<string[]>("grammar_remove_dictionary_word", { word });
  window.dispatchEvent(new CustomEvent(GRAMMAR_DICT_CHANGED_EVENT, { detail: updated }));
  return updated;
}

export async function listGrammarDictionary(): Promise<string[]> {
  return invoke<string[]>("grammar_list_dictionary");
}

/**
 * Reusable debounced React hook that runs Harper grammar + spell checking on any text string.
 * Automatically tracks global Grammar settings (enabled/dialect) and custom dictionary updates.
 */
export function useGrammarCheck(
  text: string,
  options?: {
    enabled?: boolean;
    dialect?: GrammarDialect;
    debounceMs?: number;
  }
) {
  const [settingsState, setSettingsState] = useState(() => {
    const st = loadSettings();
    return {
      enabled: st.grammarCheckEnabled ?? true,
      dialect: (st.grammarDialect ?? "american") as GrammarDialect,
    };
  });
  const [lints, setLints] = useState<GrammarLint[]>([]);
  const [checking, setChecking] = useState(false);
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => new Set());
  const [dictVersion, setDictVersion] = useState(0);
  const seqRef = useRef(0);

  useEffect(() => {
    const onSettings = (e: Event) => {
      const st = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
      setSettingsState({
        enabled: st.grammarCheckEnabled ?? true,
        dialect: (st.grammarDialect ?? "american") as GrammarDialect,
      });
    };
    const onDict = () => setDictVersion((v) => v + 1);
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
    window.addEventListener(GRAMMAR_DICT_CHANGED_EVENT, onDict);
    return () => {
      window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
      window.removeEventListener(GRAMMAR_DICT_CHANGED_EVENT, onDict);
    };
  }, []);

  const activeEnabled = options?.enabled ?? settingsState.enabled;
  const activeDialect = options?.dialect ?? settingsState.dialect;
  const debounceMs = options?.debounceMs ?? 240;

  useEffect(() => {
    if (!activeEnabled || !text.trim()) {
      seqRef.current += 1;
      setLints([]);
      setChecking(false);
      return;
    }

    const reqId = ++seqRef.current;
    const timer = window.setTimeout(() => {
      setChecking(true);
      checkGrammarText(text, activeDialect)
        .then((res) => {
          if (reqId !== seqRef.current) return;
          setLints(res.lints);
        })
        .catch(() => {
          if (reqId === seqRef.current) setLints([]);
        })
        .finally(() => {
          if (reqId === seqRef.current) setChecking(false);
        });
    }, debounceMs);

    return () => window.clearTimeout(timer);
  }, [text, activeEnabled, activeDialect, debounceMs, dictVersion]);

  const dismissLint = useCallback((id: string) => {
    setIgnoredIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const addToDictionary = useCallback(async (word: string) => {
    try {
      await addGrammarDictionaryWord(word);
    } catch (err) {
      console.error("Failed to add dictionary word:", err);
    }
  }, []);

  const visibleLints = lints.filter((l) => !ignoredIds.has(l.id));

  return {
    lints: visibleLints,
    checking,
    enabled: activeEnabled,
    dialect: activeDialect,
    dismissLint,
    addToDictionary,
  };
}
