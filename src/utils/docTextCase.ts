// utils/docTextCase.ts
//
// Mark-preserving letter-case transforms for Briefcast Docs (Sentence case, lowercase, UPPERCASE,
// Capitalize Each Word, tOGGLE cASE). Walks ProseMirror text runs inside the selection (or the word
// under a collapsed caret) and replaces each text node with `schema.text(next, node.marks)` in a
// single atomic transaction so bold, italic, links, colors, and paragraph structure survive intact.
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

export type TextCaseMode = "sentence" | "lower" | "upper" | "title" | "toggle";

export interface TextCaseOption {
  mode: TextCaseMode;
  label: string;
  badge: string;
  hint: string;
}

export const TEXT_CASE_OPTIONS: TextCaseOption[] = [
  { mode: "sentence", label: "Sentence case", badge: "Aa", hint: "Capitalize first letter of each sentence" },
  { mode: "lower", label: "lowercase", badge: "aa", hint: "All small letters" },
  { mode: "upper", label: "UPPERCASE", badge: "AA", hint: "All capital letters" },
  { mode: "title", label: "Capitalize Each Word", badge: "Ab", hint: "Start each word with a capital letter" },
  { mode: "toggle", label: "tOGGLE cASE", badge: "aA", hint: "Swap uppercase and lowercase letters" },
];

const LETTER_RE = /\p{L}/u;
const WORD_CHAR_RE = /[\p{L}\p{N}''’]/u;
const SENTENCE_END_RE = /[.!?]/;
const TITLE_BREAK_RE = /[\s\-\u2013\u2014/([{"“”«(\n\r\t]/;

export interface CaseTransformState {
  capitalizeNext: boolean;
  sawSentenceEnd: boolean;
  prevChar: string;
}

export function initialCaseState(): CaseTransformState {
  return { capitalizeNext: true, sawSentenceEnd: false, prevChar: "" };
}

// Pure character-level transform that can run continuously across multiple styled text spans within
// the same block (e.g. "hello " + bold("world. next") -> "Hello " + bold("world. Next")).
export function transformTextRun(text: string, mode: TextCaseMode, state: CaseTransformState): string {
  if (!text) return text;
  if (mode === "lower") return text.toLocaleLowerCase();
  if (mode === "upper") return text.toLocaleUpperCase();

  let out = "";
  for (const ch of text) {
    if (mode === "toggle") {
      const up = ch.toLocaleUpperCase();
      const lo = ch.toLocaleLowerCase();
      out += ch === up && ch !== lo ? lo : up;
      state.prevChar = ch;
      continue;
    }

    if (mode === "sentence") {
      if (LETTER_RE.test(ch)) {
        if (state.capitalizeNext) {
          out += ch.toLocaleUpperCase();
          state.capitalizeNext = false;
          state.sawSentenceEnd = false;
        } else {
          out += ch.toLocaleLowerCase();
        }
      } else {
        out += ch;
        if (ch === "\n" || ch === "\r") {
          state.capitalizeNext = true;
          state.sawSentenceEnd = false;
        } else if (SENTENCE_END_RE.test(ch)) {
          state.sawSentenceEnd = true;
        } else if (state.sawSentenceEnd && /\s/.test(ch)) {
          state.capitalizeNext = true;
          state.sawSentenceEnd = false;
        } else if (state.sawSentenceEnd && !/["'”’)\]]/.test(ch)) {
          // e.g. "v1.2" or "example.com" - punctuation wasn't followed by whitespace/closing quote
          state.sawSentenceEnd = false;
        }
      }
      state.prevChar = ch;
      continue;
    }

    // mode === "title" (Capitalize Each Word, keeping apostrophes inside contractions like "don't" lowercase)
    if (LETTER_RE.test(ch)) {
      const startOfWord = state.prevChar === "" || TITLE_BREAK_RE.test(state.prevChar);
      out += startOfWord ? ch.toLocaleUpperCase() : ch.toLocaleLowerCase();
    } else {
      out += ch;
    }
    state.prevChar = ch;
  }
  return out;
}

export function transformPlainText(text: string, mode: TextCaseMode): string {
  return transformTextRun(text, mode, initialCaseState());
}

// Finds the word surrounding a collapsed caret inside its current textblock, or null if none.
function wordRangeAtCaret(editor: Editor): { from: number; to: number } | null {
  const { selection } = editor.state;
  const { $from } = selection;
  if (!$from.parent.isTextblock) return null;
  const blockStart = $from.start();
  const text = $from.parent.textContent;
  const offset = $from.parentOffset;
  if (!text) return null;

  let start = offset;
  let end = offset;
  // If caret sits just after a word, step back into it
  if (start > 0 && (end >= text.length || !WORD_CHAR_RE.test(text[end])) && WORD_CHAR_RE.test(text[start - 1])) {
    start--;
  }
  if (start >= text.length || !WORD_CHAR_RE.test(text[start])) return null;
  while (start > 0 && WORD_CHAR_RE.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR_RE.test(text[end])) end++;
  if (end <= start) return null;
  return { from: blockStart + start, to: blockStart + end };
}

// Applies `mode` to the current selection (or word under the caret if collapsed), preserving every
// inline mark (bold, italic, color, links, etc.) and keeping the selection intact in one undo step.
export function applyTextCase(editor: Editor, mode: TextCaseMode): boolean {
  const { state, view } = editor;
  const { selection } = state;

  let from = selection.from;
  let to = selection.to;
  const wasEmpty = selection.empty;

  if (wasEmpty) {
    const word = wordRangeAtCaret(editor);
    if (!word) return false;
    from = word.from;
    to = word.to;
  }

  interface Replacement {
    from: number;
    to: number;
    text: string;
    marks: readonly import("@tiptap/pm/model").Mark[];
  }

  const replacements: Replacement[] = [];
  let currentBlockKey = -1;
  let caseState = initialCaseState();

  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) {
      if (pos !== currentBlockKey) {
        currentBlockKey = pos;
        caseState = initialCaseState();
      }
      return true;
    }
    if (!node.isText || !node.text) return true;

    const sliceFrom = Math.max(pos, from);
    const sliceTo = Math.min(pos + node.nodeSize, to);
    if (sliceTo <= sliceFrom) return true;

    const original = node.text.slice(sliceFrom - pos, sliceTo - pos);
    const next = transformTextRun(original, mode, caseState);
    if (next !== original) {
      replacements.push({ from: sliceFrom, to: sliceTo, text: next, marks: node.marks });
    }
    return false;
  });

  if (replacements.length === 0) return false;

  const tr = state.tr;
  // Apply from back to front so earlier document positions never shift before they're edited.
  for (let i = replacements.length - 1; i >= 0; i--) {
    const rep = replacements[i];
    tr.replaceWith(rep.from, rep.to, state.schema.text(rep.text, rep.marks));
  }

  if (!wasEmpty) {
    const mappedFrom = tr.mapping.map(from, -1);
    const mappedTo = tr.mapping.map(to, 1);
    tr.setSelection(TextSelection.create(tr.doc, mappedFrom, mappedTo));
  } else {
    const mappedCaret = tr.mapping.map(selection.from, 1);
    tr.setSelection(TextSelection.create(tr.doc, mappedCaret));
  }

  view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
  return true;
}
