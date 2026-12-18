// hooks/useDocGrammar.ts
//
// Live paragraph-cached Harper grammar & spell checker for Briefcast Docs (TipTap/ProseMirror).
// Walks textblocks (skipping codeBlock, inline code marks, math, citations, and cross-references),
// checks only uncached paragraphs in one batched Rust IPC call, and pushes non-destructive wavy
// underlines via `docGrammarExtension`.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  addGrammarDictionaryWord,
  checkGrammarBlocks,
  GRAMMAR_DICT_CHANGED_EVENT,
  type GrammarDialect,
  type GrammarLint,
  type GrammarSuggestion,
} from "../utils/grammarCheck";
import {
  DOC_GRAMMAR_CLICK_EVENT,
  setDocGrammarLints,
  type DocGrammarClickDetail,
  type DocGrammarLint,
} from "../utils/docGrammarExtension";
import { loadSettings, SETTINGS_CHANGED_DOM_EVENT, updateSettings, type AppSettings } from "../utils/appSettings";
import { trackEvent } from "../utils/telemetry";

interface ExtractedBlock {
  id: string;
  text: string;
  /** Maps UTF-16 offset `i` inside `text` to the exact ProseMirror position `posAt[i]`. */
  posAt: number[];
}

const SKIP_BLOCK_TYPES = new Set(["codeBlock", "mathBlock"]);

function extractDocBlocks(editor: Editor): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  let idx = 0;

  editor.state.doc.descendants((node, pos) => {
    if (SKIP_BLOCK_TYPES.has(node.type.name)) {
      return false;
    }
    if (!node.isTextblock) {
      return true;
    }

    let text = "";
    const posAt: number[] = [];
    const base = pos + 1;
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        const hasCodeMark = child.marks.some((m) => m.type.name === "code");
        const str = child.text;
        for (let i = 0; i < str.length; i++) {
          // Replace inline code with spaces of the same length so surrounding grammar still flows
          // without flagging variable/command names inside backticks.
          text += hasCodeMark ? " " : str[i];
          posAt.push(base + offset + i);
        }
      } else if (child.isInline) {
        // Inline atom (math equation, citation, cross-ref, hardBreak): placeholder space preserves
        // word separation without mis-aligning ProseMirror positions.
        text += child.type.name === "hardBreak" ? "\n" : " ";
        posAt.push(base + offset);
      }
    });

    if (text.trim().length >= 2) {
      blocks.push({ id: `b${idx++}`, text, posAt });
    }
    return false;
  });

  return blocks;
}

export interface UseDocGrammarResult {
  lints: DocGrammarLint[];
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  dialect: GrammarDialect;
  setDialect: (next: GrammarDialect) => void;
  checking: boolean;
  activePopover: DocGrammarClickDetail | null;
  closePopover: () => void;
  applySuggestion: (lint: DocGrammarLint, suggestion: GrammarSuggestion) => void;
  applyAll: () => void;
  dismissLint: (lint: DocGrammarLint) => void;
  addToDictionary: (word: string) => Promise<void>;
  jumpToLint: (lint: DocGrammarLint) => void;
}

export default function useDocGrammar(editor: Editor | null): UseDocGrammarResult {
  const [enabled, setEnabledState] = useState<boolean>(() => loadSettings().grammarCheckEnabled ?? true);
  const [dialect, setDialectState] = useState<GrammarDialect>(() => (loadSettings().grammarDialect ?? "american") as GrammarDialect);
  const [lints, setLints] = useState<DocGrammarLint[]>([]);
  const [checking, setChecking] = useState(false);
  const [activePopover, setActivePopover] = useState<DocGrammarClickDetail | null>(null);
  const [ignoredKeys, setIgnoredKeys] = useState<Set<string>>(() => new Set());
  const [dictVersion, setDictVersion] = useState(0);

  // Per-paragraph cache keyed by `${dialect}:${text}` so editing one paragraph in a long document
  // only sends that single changed paragraph to Harper.
  const cacheRef = useRef<Map<string, GrammarLint[]>>(new Map());
  const seqRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const setEnabled = useCallback((next: boolean) => {
    setEnabledState(next);
    updateSettings({ grammarCheckEnabled: next });
    if (!next) setActivePopover(null);
  }, []);

  const setDialect = useCallback((next: GrammarDialect) => {
    setDialectState(next);
    updateSettings({ grammarDialect: next });
    cacheRef.current.clear();
  }, []);

  useEffect(() => {
    const onSettings = (e: Event) => {
      const st = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
      setEnabledState(st.grammarCheckEnabled ?? true);
      setDialectState((st.grammarDialect ?? "american") as GrammarDialect);
    };
    const onDict = () => {
      cacheRef.current.clear();
      setDictVersion((v) => v + 1);
    };
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
    window.addEventListener(GRAMMAR_DICT_CHANGED_EVENT, onDict);
    return () => {
      window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
      window.removeEventListener(GRAMMAR_DICT_CHANGED_EVENT, onDict);
    };
  }, []);

  // Listen for clicks on underlined grammar spans dispatched by docGrammarExtension.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const onClick = (e: Event) => {
      const detail = (e as CustomEvent<DocGrammarClickDetail>).detail;
      if (detail) setActivePopover(detail);
    };
    dom.addEventListener(DOC_GRAMMAR_CLICK_EVENT, onClick);
    return () => dom.removeEventListener(DOC_GRAMMAR_CLICK_EVENT, onClick);
  }, [editor]);

  const runCheck = useCallback(async () => {
    if (!editor || editor.isDestroyed || !enabled) {
      setLints([]);
      setDocGrammarLints(editor, []);
      return;
    }

    const reqId = ++seqRef.current;
    const blocks = extractDocBlocks(editor);
    const cache = cacheRef.current;
    const uncached: { id: string; text: string }[] = [];

    for (const b of blocks) {
      const key = `${dialect}:${b.text}`;
      if (!cache.has(key)) {
        uncached.push({ id: b.id, text: b.text });
      }
    }

    if (uncached.length > 0) {
      setChecking(true);
      try {
        const results = await checkGrammarBlocks(uncached, dialect);
        if (reqId !== seqRef.current || editor.isDestroyed) return;
        const byId = new Map(uncached.map((u) => [u.id, u.text]));
        for (const r of results) {
          const text = byId.get(r.id);
          if (text !== undefined) {
            if (cache.size > 400) cache.clear();
            cache.set(`${dialect}:${text}`, r.lints);
          }
        }
      } catch (err) {
        console.error("Docs grammar check failed:", err);
      } finally {
        if (reqId === seqRef.current) setChecking(false);
      }
    }

    if (reqId !== seqRef.current || editor.isDestroyed) return;

    const allDocLints: DocGrammarLint[] = [];
    for (const b of blocks) {
      const raw = cache.get(`${dialect}:${b.text}`) ?? [];
      for (const l of raw) {
        if (l.start < 0 || l.end <= l.start || l.end > b.posAt.length) continue;
        const from = b.posAt[l.start];
        const to = b.posAt[l.end - 1] + 1;
        const stableKey = `${l.category}:${l.original}:${from}`;
        if (ignoredKeys.has(stableKey)) continue;
        allDocLints.push({
          ...l,
          id: `${b.id}-${l.start}-${l.end}-${l.category}`,
          from,
          to,
        });
      }
    }

    setLints(allDocLints);
    setDocGrammarLints(editor, allDocLints);
  }, [editor, enabled, dialect, ignoredKeys]);

  // Schedule debounced re-check whenever the document updates, dialect changes, or dictionary updates.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!enabled) {
      setLints([]);
      setDocGrammarLints(editor, []);
      return;
    }

    const schedule = (delay = 360) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void runCheck();
      }, delay);
    };

    schedule(180);
    const onUpdate = () => schedule(380);
    editor.on("update", onUpdate);
    return () => {
      editor.off("update", onUpdate);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [editor, enabled, dialect, dictVersion, runCheck]);

  const applySuggestion = useCallback(
    (lint: DocGrammarLint, suggestion: GrammarSuggestion) => {
      if (!editor || editor.isDestroyed) return;
      const { state } = editor;
      const maxPos = state.doc.content.size;
      if (lint.from < 0 || lint.to > maxPos || lint.to < lint.from) return;

      const tr = state.tr;
      if (suggestion.kind === "remove") {
        // Avoid leaving double spaces when deleting a repeated word.
        const beforeChar = lint.from > 0 ? state.doc.textBetween(lint.from - 1, lint.from) : "";
        const afterChar = lint.to < maxPos ? state.doc.textBetween(lint.to, lint.to + 1) : "";
        const delTo = beforeChar === " " && afterChar === " " ? lint.to + 1 : lint.to;
        tr.delete(lint.from, delTo);
      } else if (suggestion.kind === "insertAfter") {
        tr.insertText(suggestion.text, lint.to, lint.to);
      } else {
        tr.insertText(suggestion.text, lint.from, lint.to);
      }
      editor.view.dispatch(tr);
      editor.commands.focus();
      setActivePopover(null);
      trackEvent("grammar_fix_applied", { surface: "docs", bulk: false, category: lint.category });
    },
    [editor]
  );

  const applyAll = useCallback(() => {
    if (!editor || editor.isDestroyed || lints.length === 0) return;
    const actionable = lints
      .filter((l) => l.suggestions.length > 0)
      .sort((a, b) => a.from - b.from || b.to - a.to);

    const nonOverlapping: DocGrammarLint[] = [];
    let lastTo = -1;
    for (const l of actionable) {
      if (l.from < lastTo) continue;
      nonOverlapping.push(l);
      lastTo = l.to;
    }
    if (nonOverlapping.length === 0) return;

    const tr = editor.state.tr;
    const maxPos = editor.state.doc.content.size;
    for (let i = nonOverlapping.length - 1; i >= 0; i--) {
      const lint = nonOverlapping[i];
      if (lint.from < 0 || lint.to > maxPos || lint.to < lint.from) continue;
      const s = lint.suggestions[0];
      if (s.kind === "remove") {
        tr.delete(lint.from, lint.to);
      } else if (s.kind === "insertAfter") {
        tr.insertText(s.text, lint.to, lint.to);
      } else {
        tr.insertText(s.text, lint.from, lint.to);
      }
    }
    editor.view.dispatch(tr);
    setActivePopover(null);
    trackEvent("grammar_fix_applied", { surface: "docs", bulk: true, count: nonOverlapping.length });
  }, [editor, lints]);

  const dismissLint = useCallback((lint: DocGrammarLint) => {
    const key = `${lint.category}:${lint.original}:${lint.from}`;
    setIgnoredKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setActivePopover(null);
  }, []);

  const addToDictionary = useCallback(async (word: string) => {
    setActivePopover(null);
    await addGrammarDictionaryWord(word);
  }, []);

  const jumpToLint = useCallback(
    (lint: DocGrammarLint) => {
      if (!editor || editor.isDestroyed) return;
      editor.chain().focus().setTextSelection({ from: lint.from, to: lint.to }).scrollIntoView().run();
      try {
        const coords = editor.view.coordsAtPos(lint.from);
        setActivePopover({
          lint,
          anchor: new DOMRect(coords.left, coords.top, 8, Math.max(16, coords.bottom - coords.top)),
        });
      } catch {
        // Best effort.
      }
    },
    [editor]
  );

  return {
    lints,
    enabled,
    setEnabled,
    dialect,
    setDialect,
    checking,
    activePopover,
    closePopover: () => setActivePopover(null),
    applySuggestion,
    applyAll,
    dismissLint,
    addToDictionary,
    jumpToLint,
  };
}
