// utils/docMathDetect.ts
//
// Auto-detects and converts LaTeX equations across every way text enters Briefcast Docs:
//   1. Markdown import (markdownToHtml): extracts math BEFORE `marked` parses the document so
//      CommonMark doesn't corrupt LaTeX (`\\` in matrices becoming `\`, `|` in kets breaking GFM
//      tables, `_`/`*` becoming emphasis, `\{` unescaping), while skipping code blocks/spans.
//   2. Plain-text import (textToHtml): splits paragraphs cleanly around display equations and
//      converts inline math while keeping currency ("$5 and $10", "$50-$100") untouched.
//   3. Clipboard paste (docMathExtension.ts): normalizes rendered math HTML copied from ChatGPT,
//      Claude, Gemini, Wikipedia, ArXiv, Notion, GitHub, KaTeX and MathJax, AND converts raw
//      LaTeX delimiters (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, `\begin{equation}...`,
//      `\begin{align}...`, etc.) in pasted ProseMirror slices — including multi-paragraph display
//      equations and display equations sitting inline inside a paragraph.
import katex from "katex";
import { Fragment, Slice, type Mark, type Node as PmNode, type Schema } from "@tiptap/pm/model";

export type MathSegment =
  | { kind: "text"; text: string }
  | { kind: "inline"; latex: string }
  | { kind: "block"; latex: string; numbered: boolean };

// Top-level LaTeX display-math environments recognised even without outer `$$` or `\[...\]`.
const DISPLAY_ENVS = new Set([
  "equation",
  "equation*",
  "align",
  "align*",
  "aligned",
  "gather",
  "gather*",
  "gathered",
  "alignat",
  "alignat*",
  "flalign",
  "flalign*",
  "multline",
  "multline*",
  "eqnarray",
  "eqnarray*",
]);

// Environments for which KaTeX renders its own row numbers — setting `numbered: false` on the
// `mathBlock` node avoids printing Briefcast's `(n)` on top of KaTeX's own numbers.
const KATEX_SELF_NUMBERED_ENV = /\\begin\{(?:equation|align|gather|alignat|flalign)\}/;
const STARRED_DISPLAY_ENV = /\\begin\{(?:equation|align|gather|alignat|flalign|multline|eqnarray)\*\}/;
const HAS_TAG_OR_NOTAG = /\\(?:tag\*?\s*\{|(?:notag|nonumber)\b)/;

// Strip `\label{...}` commands that KaTeX rejects as undefined control sequences.
function stripLabels(latex: string): string {
  return latex.replace(/\\label\{[^{}]*\}/g, "").trim();
}

// Normalizes a detected display equation for KaTeX + Briefcast's `mathBlock` node:
// - Unwraps `\begin{equation}...\end{equation}` (and `equation*`) so Briefcast's document-wide
//   equation numbering, cross-references and Word OMML export all work directly on the body.
// - Maps `eqnarray`/`multline` (which KaTeX doesn't implement) to `aligned`/`gathered`.
// - Sets `numbered: false` when the source is explicitly starred (`*`), contains `\tag`/`\notag`,
//   or uses a KaTeX self-numbered environment (`align`, `gather`), preventing double numbering.
export function normalizeDisplayLatex(raw: string): { latex: string; numbered: boolean } {
  let body = stripLabels(raw.trim());

  const eqMatch = /^\\begin\{equation(\*?)\}([\s\S]*?)\\end\{equation\1\}$/.exec(body);
  if (eqMatch) {
    const starred = eqMatch[1] === "*";
    const inner = stripLabels(eqMatch[2]);
    const numbered = !starred && !HAS_TAG_OR_NOTAG.test(inner);
    return { latex: inner, numbered };
  }

  const eqnArrayMatch = /^\\begin\{eqnarray(\*?)\}([\s\S]*?)\\end\{eqnarray\1\}$/.exec(body);
  if (eqnArrayMatch) {
    const starred = eqnArrayMatch[1] === "*";
    const inner = stripLabels(eqnArrayMatch[2]).replace(/\s*&\s*=\s*&\s*/g, " &= ");
    const numbered = !starred && !HAS_TAG_OR_NOTAG.test(inner);
    return { latex: `\\begin{aligned}\n${inner}\n\\end{aligned}`, numbered };
  }

  const multlineMatch = /^\\begin\{multline(\*?)\}([\s\S]*?)\\end\{multline\1\}$/.exec(body);
  if (multlineMatch) {
    const starred = multlineMatch[1] === "*";
    const inner = stripLabels(multlineMatch[2]);
    const numbered = !starred && !HAS_TAG_OR_NOTAG.test(inner);
    return { latex: `\\begin{gathered}\n${inner}\n\\end{gathered}`, numbered };
  }

  const numbered =
    !STARRED_DISPLAY_ENV.test(body) &&
    !KATEX_SELF_NUMBERED_ENV.test(body) &&
    !HAS_TAG_OR_NOTAG.test(body);
  return { latex: body, numbered };
}

function cleanInlineLatex(raw: string): string {
  return raw.trim().replace(/\s*\n\s*/g, " ");
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === "\\"; k--) backslashes++;
  return backslashes % 2 === 1;
}

function hasBalancedBraces(latex: string): boolean {
  let depth = 0;
  for (let i = 0; i < latex.length; i++) {
    if (latex[i] === "\\") {
      i++;
      continue;
    }
    if (latex[i] === "{") depth++;
    else if (latex[i] === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function canKatexParse(latex: string, displayMode: boolean): boolean {
  try {
    katex.renderToString(latex, { displayMode, output: "html", throwOnError: true, strict: "ignore", trust: false });
    return true;
  } catch {
    return false;
  }
}

// Heuristic guard for single `$ ... $` so currency ("$5 and $10", "$50-$100", "$50 USD"),
// shell paths ("$HOME/$USER"), and prose never get turned into equations, while real inline math
// (`$X$`, `$Z$`, `$2\times 2$`, `$[X,Y] = 2iZ$`, `$\mathcal{H}_2 \cong \mathbb{C}^2$`) always passes.
export function isLikelyInlineLatex(body: string): boolean {
  if (!body || /^\s|\s$/.test(body)) return false;
  if (/\n\s*\n/.test(body)) return false;
  if (/https?:\/\/|mailto:/i.test(body)) return false;
  if (!hasBalancedBraces(body)) return false;

  // Contains a LaTeX control sequence (`\alpha`, `\frac`, `\{`, `\,`, `\!`, `\$`, etc.).
  const hasLatexCommand = /\\(?:[A-Za-z]+|[^A-Za-z\s])/.test(body);
  if (hasLatexCommand) {
    // Guard against Windows paths like `C:\Users\name`.
    if (/^[A-Za-z]:\\/.test(body)) return false;
    return true;
  }

  // Without backslash commands, reject prose/path/currency-like spans.
  if (body.endsWith("/")) return false;
  if (/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(body)) return false;
  if (/^\d[\d,.]*\s+[A-Za-z]{2,}/.test(body)) return false;

  // Remaining candidates (e.g. `x`, `Z`, `x^2 + y^2 = 1`, `[X,Y] = 2iZ`, `r_x, r_y, r_z`, `f(x)`)
  // have no custom macros, so valid ones must parse cleanly in KaTeX.
  return canKatexParse(body, false);
}

// Matches a matching closing run of exactly `tickLen` backticks (CommonMark inline code rule),
// returning the index immediately after the closing run, or -1 if unclosed.
function findClosingCodeSpan(text: string, afterOpen: number, tickLen: number): number {
  let j = afterOpen;
  while (j < text.length) {
    if (text[j] === "`") {
      let run = 0;
      while (j + run < text.length && text[j + run] === "`") run++;
      if (run === tickLen) return j + run;
      j += run;
    } else {
      j++;
    }
  }
  return -1;
}

// Finds the matching `\end{env}` for `\begin{env}` starting at `afterBegin`, respecting nested
// occurrences of the same environment name.
function findEnvEnd(text: string, afterBegin: number, envName: string): number {
  const beginTag = `\\begin{${envName}}`;
  const endTag = `\\end{${envName}}`;
  let depth = 1;
  let pos = afterBegin;
  while (pos < text.length) {
    const nextBegin = text.indexOf(beginTag, pos);
    const nextEnd = text.indexOf(endTag, pos);
    if (nextEnd === -1) return -1;
    if (nextBegin !== -1 && nextBegin < nextEnd) {
      depth++;
      pos = nextBegin + beginTag.length;
    } else {
      depth--;
      if (depth === 0) return nextEnd + endTag.length;
      pos = nextEnd + endTag.length;
    }
  }
  return -1;
}

// Finds closing `$$` starting from `start`, skipping backslash-escaped characters (`\$`, `\\`).
function findClosingDoubleDollar(text: string, start: number): number {
  for (let j = start; j < text.length - 1; j++) {
    if (text[j] === "\\") {
      j++;
      continue;
    }
    if (text[j] === "$" && text[j + 1] === "$") return j;
  }
  return -1;
}

// Finds closing `\]` starting from `start`, skipping `\\` so `\\]` is a line break + `]`, not `\]`.
function findClosingBracketMath(text: string, start: number): number {
  for (let j = start; j < text.length - 1; j++) {
    if (text[j] === "\\") {
      if (text[j + 1] === "]") return j;
      j++;
    }
  }
  return -1;
}

// Finds closing `\)` starting from `start`, stopping at blank lines.
function findClosingParenMath(text: string, start: number): number {
  for (let j = start; j < text.length - 1; j++) {
    if (text[j] === "\n" && /^\s*\n/.test(text.slice(j + 1))) return -1;
    if (text[j] === "\\") {
      if (text[j + 1] === ")") return j;
      j++;
    }
  }
  return -1;
}

// Finds closing single `$` starting from `start`. Aborts at blank lines, markdown block starts,
// or an unescaped `$$` (so `"$5: $$E=mc^2$$"` doesn't swallow into the display opener).
function findClosingSingleDollar(text: string, start: number, stopAtMarkdownBlocks: boolean): number {
  for (let j = start; j < text.length; j++) {
    const ch = text[j];
    if (ch === "\\") {
      j++;
      continue;
    }
    if (ch === "\n") {
      const rest = text.slice(j + 1);
      if (/^\s*\n/.test(rest)) return -1;
      if (stopAtMarkdownBlocks && /^\s*(?:#|>|\||[-*+]\s|\d+\.\s|```|~~~)/.test(rest)) return -1;
      continue;
    }
    if (ch === "$") {
      if (text[j + 1] === "$") return -1;
      return j;
    }
  }
  return -1;
}

export interface ScanOptions {
  // Skip inline backtick code spans (`` `$x$` ``). Enabled by default so inline code is safe
  // in both Markdown and plain-text copy/paste.
  respectBackticks?: boolean;
  // Abort single-`$` scanning across Markdown block boundaries (`\n|`, `\n#`, `\n- `, etc.).
  stopAtMarkdownBlocks?: boolean;
}

// Scans a text string for LaTeX equations (`$$...$$`, `\[...\]`, `\(...\)`, `\begin{env}...\end{env}`,
// `$...$`) and splits it into plain-text, inline-math, and block-math segments.
export function scanLatexInText(text: string, options: ScanOptions = {}): MathSegment[] {
  return scanLatexSpans(text, options).map((span) => {
    if (span.kind === "text") return { kind: "text", text: text.slice(span.start, span.end) };
    if (span.kind === "inline") return { kind: "inline", latex: span.latex };
    return { kind: "block", latex: span.latex, numbered: span.numbered };
  });
}

export function hasMathSegments(segments: MathSegment[]): boolean {
  return segments.some((s) => s.kind !== "text");
}

// ---------------------------------------------------------------------------------------------
// HTML helpers shared by Markdown/text import and pasted HTML normalization

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function mathInlineHtml(latex: string): string {
  const escaped = escapeHtml(latex);
  return `<span data-math-inline="" data-latex="${escaped}">${escaped}</span>`;
}

export function mathBlockHtml(latex: string, numbered: boolean): string {
  const escaped = escapeHtml(latex);
  return `<div data-math-block="" data-latex="${escaped}" data-numbered="${numbered ? "true" : "false"}">${escaped}</div>`;
}

// ---------------------------------------------------------------------------------------------
// Plain text -> HTML with LaTeX detection (used by .txt import)

export function textWithMathToHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  const segments = scanLatexInText(normalized, { respectBackticks: true });
  if (!hasMathSegments(segments)) {
    return normalized
      .split(/\n{2,}/)
      .filter((p) => p.trim() !== "")
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
      .join("");
  }

  const out: string[] = [];
  let inlineBuf = "";
  const flushParagraph = () => {
    const trimmed = inlineBuf.replace(/^(?:<br>|\s)+|(?:<br>|\s)+$/g, "");
    if (trimmed) out.push(`<p>${trimmed}</p>`);
    inlineBuf = "";
  };

  for (const seg of segments) {
    if (seg.kind === "block") {
      flushParagraph();
      out.push(mathBlockHtml(seg.latex, seg.numbered));
    } else if (seg.kind === "inline") {
      inlineBuf += mathInlineHtml(seg.latex);
    } else {
      const parts = seg.text.split(/\n{2,}/);
      for (let idx = 0; idx < parts.length; idx++) {
        if (idx > 0) flushParagraph();
        const piece = parts[idx];
        if (piece) inlineBuf += escapeHtml(piece).replace(/\n/g, "<br>");
      }
    }
  }
  flushParagraph();
  return out.join("");
}

// ---------------------------------------------------------------------------------------------
// Markdown math protection: extract BEFORE `marked.parse`, restore cleanly AFTER `marked.parse`

// Private Use Area sentinels: untouched by CommonMark/GFM emphasis, links, escaping, or tables.
const PH_OPEN = "\uE000BM";
const PH_CLOSE = "\uE001";

interface MathPlaceholder {
  kind: "inline" | "block";
  latex: string;
  numbered: boolean;
}

// Strips leading blockquote markers (`> `) from continuation lines of a multi-line display
// equation inside a blockquote (e.g. Briefcast's own `> $$\n> y \tag{2}\n> $$` export).
function stripBlockquotePrefixes(raw: string, quoteDepth: number): string {
  if (quoteDepth <= 0) return raw;
  return raw
    .split("\n")
    .map((line) => {
      let rest = line;
      for (let q = 0; q < quoteDepth; q++) {
        const m = /^\s*>\s?/.exec(rest);
        if (!m) break;
        rest = rest.slice(m[0].length);
      }
      return rest;
    })
    .join("\n");
}

function countQuotePrefix(linePrefix: string): number {
  const matches = linePrefix.match(/>/g);
  return matches ? matches.length : 0;
}

// Extracts all LaTeX math from Markdown into opaque placeholders while strictly preserving
// fenced code blocks (``` / ~~~) and inline code spans (`...`).
export function extractMarkdownMath(markdown: string): {
  text: string;
  placeholders: MathPlaceholder[];
} {
  const placeholders: MathPlaceholder[] = [];
  const src = markdown.replace(/\r\n?/g, "\n");
  let out = "";
  let i = 0;

  const pushPlaceholder = (p: MathPlaceholder): string => {
    const id = placeholders.length;
    placeholders.push(p);
    return `${PH_OPEN}${p.kind === "block" ? "B" : "I"}${id}${PH_CLOSE}`;
  };

  while (i < src.length) {
    // At start of a line: check for fenced code blocks (even inside blockquotes `> ``` `).
    if (i === 0 || src[i - 1] === "\n") {
      const lineEnd = src.indexOf("\n", i);
      const line = lineEnd === -1 ? src.slice(i) : src.slice(i, lineEnd);
      const fenceMatch = /^((?:\s*>\s?)*[ ]{0,3})(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const fenceChar = fenceMatch[2][0];
        const fenceLen = fenceMatch[2].length;
        // Backtick info strings cannot contain backticks in CommonMark.
        const info = line.slice(fenceMatch[0].length);
        if (fenceChar === "~" || !info.includes("`")) {
          const closeRe = new RegExp(`^(?:\\s*>\\s?)*[ ]{0,3}${fenceChar}{${fenceLen},}\\s*$`);
          let pos = lineEnd === -1 ? src.length : lineEnd + 1;
          while (pos < src.length) {
            const nextEnd = src.indexOf("\n", pos);
            const curLine = nextEnd === -1 ? src.slice(pos) : src.slice(pos, nextEnd);
            pos = nextEnd === -1 ? src.length : nextEnd + 1;
            if (closeRe.test(curLine)) break;
          }
          out += src.slice(i, pos);
          i = pos;
          continue;
        }
      }
    }

    const ch = src[i];

    // Inline code spans (`...`)
    if (ch === "`") {
      let run = 0;
      while (i + run < src.length && src[i + run] === "`") run++;
      const afterClose = findClosingCodeSpan(src, i + run, run);
      if (afterClose !== -1) {
        out += src.slice(i, afterClose);
        i = afterClose;
        continue;
      }
      out += src.slice(i, i + run);
      i += run;
      continue;
    }

    // Backslash sequences: `\\`, `\$`, `\[...\]`, `\(...\)`, `\begin{env}...\end{env}`
    if (ch === "\\") {
      const next = src[i + 1];
      if (next === "\\" || next === "$") {
        out += src.slice(i, i + 2);
        i += 2;
        continue;
      }

      if (next === "[") {
        const close = findClosingBracketMath(src, i + 2);
        if (close !== -1) {
          const lineStart = src.lastIndexOf("\n", i - 1) + 1;
          const quoteDepth = countQuotePrefix(src.slice(lineStart, i));
          const raw = stripBlockquotePrefixes(src.slice(i + 2, close), quoteDepth).trim();
          if (raw) {
            const { latex, numbered } = normalizeDisplayLatex(raw);
            if (latex) {
              out += pushPlaceholder({ kind: "block", latex, numbered });
              i = close + 2;
              continue;
            }
          }
        }
      }

      if (next === "(") {
        const close = findClosingParenMath(src, i + 2);
        if (close !== -1) {
          const raw = src.slice(i + 2, close).trim();
          if (raw) {
            out += pushPlaceholder({ kind: "inline", latex: cleanInlineLatex(raw), numbered: false });
            i = close + 2;
            continue;
          }
        }
      }

      if (src.startsWith("\\begin{", i)) {
        const envMatch = /^\\begin\{([a-zA-Z]+\*?)\}/.exec(src.slice(i));
        if (envMatch && DISPLAY_ENVS.has(envMatch[1])) {
          const endIdx = findEnvEnd(src, i + envMatch[0].length, envMatch[1]);
          if (endIdx !== -1) {
            const lineStart = src.lastIndexOf("\n", i - 1) + 1;
            const quoteDepth = countQuotePrefix(src.slice(lineStart, i));
            const raw = stripBlockquotePrefixes(src.slice(i, endIdx), quoteDepth);
            const { latex, numbered } = normalizeDisplayLatex(raw);
            if (latex) {
              out += pushPlaceholder({ kind: "block", latex, numbered });
              i = endIdx;
              continue;
            }
          }
        }
      }

      out += ch;
      i++;
      continue;
    }

    // Display math `$$ ... $$`
    if (ch === "$" && src[i + 1] === "$") {
      if (!isEscaped(src, i)) {
        const close = findClosingDoubleDollar(src, i + 2);
        if (close !== -1) {
          const lineStart = src.lastIndexOf("\n", i - 1) + 1;
          const quoteDepth = countQuotePrefix(src.slice(lineStart, i));
          const raw = stripBlockquotePrefixes(src.slice(i + 2, close), quoteDepth).trim();
          if (raw && !/^\$+$/.test(raw)) {
            const { latex, numbered } = normalizeDisplayLatex(raw);
            if (latex) {
              out += pushPlaceholder({ kind: "block", latex, numbered });
              i = close + 2;
              continue;
            }
          }
        }
      }
      out += "$$";
      i += 2;
      continue;
    }

    // Inline math `$ ... $`
    if (ch === "$") {
      const prev = i > 0 ? src[i - 1] : "";
      const next = src[i + 1] ?? "";
      const validOpen =
        !isEscaped(src, i) &&
        !(prev && /[A-Za-z0-9_$]/.test(prev)) &&
        next !== "" &&
        !/\s/.test(next);

      if (validOpen) {
        const close = findClosingSingleDollar(src, i + 1, true);
        if (close !== -1) {
          const afterClose = src[close + 1] ?? "";
          const body = src.slice(i + 1, close);
          if (!/[0-9]/.test(afterClose) && isLikelyInlineLatex(body)) {
            out += pushPlaceholder({ kind: "inline", latex: cleanInlineLatex(body), numbered: false });
            i = close + 1;
            continue;
          }
        }
      }
      out += ch;
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return { text: out, placeholders };
}

const BLOCK_PH_RE = /\uE000BMB(\d+)\uE001/g;
const ANY_PH_RE = /\uE000BM([BI])(\d+)\uE001/g;

// Checks whether a slice of HTML has unclosed inline tags (e.g. `<strong>...` without `</strong>`),
// so we never split a `<p>` right through the middle of an open inline formatting tag.
function hasOpenInlineTag(htmlPrefix: string): boolean {
  const stack: string[] = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*(\/?)>/g;
  const VOID = new Set(["br", "hr", "img", "input", "wbr"]);
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(htmlPrefix)) !== null) {
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    const selfClosing = m[3] === "/" || VOID.has(name);
    if (selfClosing) continue;
    if (closing) {
      const idx = stack.lastIndexOf(name);
      if (idx !== -1) stack.splice(idx, 1);
    } else {
      stack.push(name);
    }
  }
  return stack.length > 0;
}

// Restores placeholders after `marked.parse`:
// - Inline placeholders become `<span data-math-inline ...>`.
// - Block placeholders inside `<h1..h6>` become inline math (headings can't hold block nodes).
// - Block placeholders inside `<p>...</p>` split the `<p>` cleanly into `<p>before</p><div data-math-block>...</div><p>after</p>`
//   with no stray empty `<p></p>` tags.
export function restoreMarkdownMathHtml(html: string, placeholders: MathPlaceholder[]): string {
  if (placeholders.length === 0) return html;

  // 1. Inside headings (`<h1>..<h6>`), keep any block placeholder inline so headings stay intact.
  let result = html.replace(/<(h[1-6])(\b[^>]*)>([\s\S]*?)<\/\1>/gi, (full, tag: string, attrs: string, inner: string) => {
    if (!inner.includes(PH_OPEN)) return full;
    const replaced = inner.replace(ANY_PH_RE, (_m, _kind: string, idStr: string) => {
      const entry = placeholders[Number(idStr)];
      return entry ? mathInlineHtml(entry.latex) : "";
    });
    return `<${tag}${attrs}>${replaced}</${tag}>`;
  });

  // 2. Inside `<p>...</p>`, split around top-level block math placeholders.
  result = result.replace(/<p(\b[^>]*)>([\s\S]*?)<\/p>/gi, (full, attrs: string, inner: string) => {
    if (!inner.includes(`${PH_OPEN}B`)) return full;
    BLOCK_PH_RE.lastIndex = 0;
    const pieces: string[] = [];
    let cursor = 0;
    let pendingInline = "";
    let match: RegExpExecArray | null;
    while ((match = BLOCK_PH_RE.exec(inner)) !== null) {
      const entry = placeholders[Number(match[1])];
      if (!entry) continue;
      const before = pendingInline + inner.slice(cursor, match.index);
      // If a display placeholder sits inside an open `<strong>`/`<a>` tag, keep it inline
      // rather than emitting invalid overlapping HTML tags.
      if (hasOpenInlineTag(inner.slice(0, match.index))) {
        pendingInline = before + mathInlineHtml(entry.latex);
        cursor = match.index + match[0].length;
        continue;
      }
      pendingInline = "";
      const trimmedBefore = before.replace(/^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/gi, "");
      if (trimmedBefore) pieces.push(`<p${attrs}>${trimmedBefore}</p>`);
      pieces.push(mathBlockHtml(entry.latex, entry.numbered));
      cursor = match.index + match[0].length;
    }
    const after = pendingInline + inner.slice(cursor);
    const trimmedAfter = after.replace(/^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/gi, "");
    if (trimmedAfter) pieces.push(`<p${attrs}>${trimmedAfter}</p>`);
    return pieces.join("\n");
  });

  // 3. Replace all remaining placeholders (inline math everywhere, plus block math in `<li>`, `<td>`, etc.).
  result = result.replace(ANY_PH_RE, (_m, kind: string, idStr: string) => {
    const entry = placeholders[Number(idStr)];
    if (!entry) return "";
    return kind === "B" ? mathBlockHtml(entry.latex, entry.numbered) : mathInlineHtml(entry.latex);
  });

  return result;
}

// ---------------------------------------------------------------------------------------------
// Pasted HTML normalization (ChatGPT, Claude, Gemini, Wikipedia, ArXiv, MathJax, KaTeX, Notion)

const RENDERED_MATH_HTML_HINT =
  /katex|mwe-math|mjx-|MathJax|application\/x-tex|math\/tex|<math\b|alttext=|data-tex=|data-formula=|math-renderer/i;

// Wikipedia wraps formulas in `{\displaystyle ...}` or `{\textstyle ...}` inside `<annotation>`.
function stripWikiDisplayWrapper(tex: string): string {
  const m = /^\{\s*\\(?:displaystyle|textstyle)\s+([\s\S]*)\}$/.exec(tex.trim());
  return m ? m[1].trim() : tex.trim();
}

function findTexAnnotation(root: Element): string | null {
  const ann =
    root.querySelector('annotation[encoding="application/x-tex"]') ??
    root.querySelector('annotation[encoding*="tex" i]') ??
    root.querySelector("annotation");
  const text = ann?.textContent?.trim();
  return text || null;
}

function replaceWithMathElement(doc: Document, target: Element, latex: string, display: boolean): void {
  const cleaned = stripWikiDisplayWrapper(latex);
  if (!cleaned) return;
  if (display) {
    const { latex: norm, numbered } = normalizeDisplayLatex(cleaned);
    if (!norm) return;
    const div = doc.createElement("div");
    div.setAttribute("data-math-block", "");
    div.setAttribute("data-latex", norm);
    div.setAttribute("data-numbered", numbered ? "true" : "false");
    div.textContent = norm;
    // If the display equation sits inside a `<p>`, hoist it out cleanly so HTML serialization
    // doesn't produce `<p><div data-math-block>...</div></p>` (which HTML5 turns into empty `<p>`s).
    const parent = target.parentElement;
    if (parent && parent.tagName === "P") {
      const before = doc.createElement("p");
      const after = doc.createElement("p");
      let seenTarget = false;
      for (const child of Array.from(parent.childNodes)) {
        if (child === target) {
          seenTarget = true;
          continue;
        }
        (seenTarget ? after : before).appendChild(child);
      }
      const frag = doc.createDocumentFragment();
      if (before.textContent?.trim() || before.querySelector("img, [data-math-inline]")) frag.appendChild(before);
      frag.appendChild(div);
      if (after.textContent?.trim() || after.querySelector("img, [data-math-inline]")) frag.appendChild(after);
      parent.replaceWith(frag);
      return;
    }
    target.replaceWith(div);
  } else {
    const span = doc.createElement("span");
    span.setAttribute("data-math-inline", "");
    span.setAttribute("data-latex", cleaned);
    span.textContent = cleaned;
    target.replaceWith(span);
  }
}

// Converts rendered KaTeX / MathJax / Wikipedia / ArXiv MathML nodes in pasted clipboard HTML into
// Briefcast's `<span data-math-inline>` / `<div data-math-block>` before ProseMirror parses it.
export function preprocessPastedMathHtml(html: string): string {
  if (!html || !RENDERED_MATH_HTML_HINT.test(html) || typeof DOMParser === "undefined") return html;
  let dom: Document;
  try {
    dom = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  } catch {
    return html;
  }

  let changed = false;

  // 1. KaTeX display blocks (ChatGPT, Claude, Gemini, Notion, Obsidian, GitHub, KaTeX sites).
  for (const el of Array.from(dom.querySelectorAll(".katex-display"))) {
    if (el.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = findTexAnnotation(el);
    if (tex) {
      replaceWithMathElement(dom, el, tex, true);
      changed = true;
    }
  }

  // 2. KaTeX inline spans.
  for (const el of Array.from(dom.querySelectorAll(".katex"))) {
    if (el.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = findTexAnnotation(el);
    if (tex) {
      replaceWithMathElement(dom, el, tex, false);
      changed = true;
    }
  }

  // 3. Wikipedia / MediaWiki `.mwe-math-element`.
  for (const el of Array.from(dom.querySelectorAll(".mwe-math-element"))) {
    if (el.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = findTexAnnotation(el) ?? el.querySelector("img[alt]")?.getAttribute("alt")?.trim() ?? null;
    if (!tex) continue;
    const isDisplay =
      Boolean(el.querySelector(".mwe-math-fallback-image-display, math[display='block']")) ||
      (el.parentElement?.tagName === "DD" && el.parentElement.textContent?.trim() === el.textContent?.trim());
    const target = isDisplay && el.parentElement?.tagName === "DD" && el.parentElement.parentElement?.tagName === "DL" && el.parentElement.parentElement.children.length === 1
      ? el.parentElement.parentElement
      : el;
    replaceWithMathElement(dom, target, tex, isDisplay);
    changed = true;
  }

  // 4. MathJax v3/v4 `<mjx-container>` and MathJax v2 `<script type="math/tex">`.
  for (const el of Array.from(dom.querySelectorAll("mjx-container"))) {
    if (el.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = findTexAnnotation(el) ?? el.getAttribute("data-tex") ?? el.getAttribute("data-latex");
    if (!tex) continue;
    const isDisplay = el.getAttribute("display") === "true" || el.classList.contains("MathJax_Display");
    replaceWithMathElement(dom, el, tex, isDisplay);
    changed = true;
  }

  for (const script of Array.from(dom.querySelectorAll('script[type^="math/tex"]'))) {
    const tex = script.textContent?.trim();
    if (!tex) continue;
    const isDisplay = /mode\s*=\s*display/i.test(script.getAttribute("type") ?? "");
    // Remove MathJax v2's adjacent rendered preview span so it isn't pasted alongside the equation.
    const prev = script.previousElementSibling;
    if (prev && (prev.classList.contains("MathJax") || prev.classList.contains("MathJax_Display") || prev.classList.contains("MathJax_Preview"))) {
      prev.remove();
    }
    replaceWithMathElement(dom, script, tex, isDisplay);
    changed = true;
  }

  // 5. Standalone `<math>` elements with `<annotation encoding="*tex*">` or `alttext` (ArXiv/LaTeXML).
  for (const math of Array.from(dom.querySelectorAll("math"))) {
    if (math.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = findTexAnnotation(math) ?? math.getAttribute("alttext")?.trim() ?? null;
    if (!tex) continue;
    const isDisplay = math.getAttribute("display") === "block";
    replaceWithMathElement(dom, math, tex, isDisplay);
    changed = true;
  }

  // 6. Generic `[data-tex]` / `[data-formula]` elements (Notion, Confluence, Typora, etc.).
  for (const el of Array.from(dom.querySelectorAll("[data-tex], [data-formula]"))) {
    if (el.closest("[data-math-block], [data-math-inline]")) continue;
    const tex = (el.getAttribute("data-tex") ?? el.getAttribute("data-formula") ?? "").trim();
    if (!tex) continue;
    const isDisplay = el.tagName === "DIV" || el.getAttribute("data-display") === "true" || el.classList.contains("equation-block");
    replaceWithMathElement(dom, el, tex, isDisplay);
    changed = true;
  }

  return changed ? dom.body.innerHTML : html;
}

// ---------------------------------------------------------------------------------------------
// ProseMirror Slice & Document transformer (used by clipboard paste & .docx import)

const BLOCK_MATH_CONTAINERS = new Set(["doc", "blockquote", "listItem", "tableCell", "tableHeader"]);

function hasCodeMark(marks: readonly Mark[]): boolean {
  return marks.some((m) => m.type.name === "code");
}

// Checks whether a paragraph is plain text (no non-text leaf nodes like images/math, no `code` mark)
// suitable for multi-paragraph display math merging (e.g. plain-text paste of `$$\nE = mc^2\n$$`).
function plainParagraphText(node: PmNode): string | null {
  if (node.type.name !== "paragraph") return null;
  let text = "";
  let ok = true;
  node.forEach((child) => {
    if (!ok) return;
    if (child.isText) {
      if (hasCodeMark(child.marks)) ok = false;
      else text += child.text ?? "";
    } else if (child.type.name === "hardBreak") {
      text += "\n";
    } else {
      ok = false;
    }
  });
  return ok ? text : null;
}

type MultiLineOpener =
  | { kind: "$$"; prefix: string; bodyStart: string }
  | { kind: "\\["; prefix: string; bodyStart: string }
  | { kind: "env"; env: string; prefix: string; bodyStart: string };

// Detects an unclosed display-math opener at the end of a paragraph (e.g. `$$`, `\[`, `\begin{align}`,
// or `"Here is the equation: $$"`).
function detectUnclosedDisplayOpener(text: string): MultiLineOpener | null {
  // Scan past any complete math segments first so we only inspect trailing unclosed text.
  const segs = scanLatexInText(text, { respectBackticks: true });
  const lastSeg = segs[segs.length - 1];
  const tail = lastSeg?.kind === "text" ? lastSeg.text : "";
  if (!tail) return null;
  const tailOffset = text.length - tail.length;

  // Check for unclosed `$$`
  for (let i = 0; i < tail.length - 1; i++) {
    if (tail[i] === "\\") {
      i++;
      continue;
    }
    if (tail[i] === "$" && tail[i + 1] === "$") {
      if (findClosingDoubleDollar(tail, i + 2) === -1) {
        return {
          kind: "$$",
          prefix: text.slice(0, tailOffset + i),
          bodyStart: tail.slice(i + 2),
        };
      }
    }
  }

  // Check for unclosed `\[`
  for (let i = 0; i < tail.length - 1; i++) {
    if (tail[i] === "\\") {
      if (tail[i + 1] === "[") {
        if (findClosingBracketMath(tail, i + 2) === -1) {
          return {
            kind: "\\[",
            prefix: text.slice(0, tailOffset + i),
            bodyStart: tail.slice(i + 2),
          };
        }
      }
      i++;
    }
  }

  // Check for unclosed `\begin{ENV}`
  const beginRe = /\\begin\{([a-zA-Z]+\*?)\}/g;
  let m: RegExpExecArray | null;
  while ((m = beginRe.exec(tail)) !== null) {
    if (!DISPLAY_ENVS.has(m[1])) continue;
    if (findEnvEnd(tail, m.index + m[0].length, m[1]) === -1) {
      return {
        kind: "env",
        env: m[1],
        prefix: text.slice(0, tailOffset + m.index),
        bodyStart: tail.slice(m.index),
      };
    }
  }

  return null;
}

function findMultiLineCloser(text: string, opener: MultiLineOpener): { before: string; after: string } | null {
  if (opener.kind === "$$") {
    const idx = findClosingDoubleDollar(text, 0);
    if (idx === -1) return null;
    return { before: text.slice(0, idx), after: text.slice(idx + 2) };
  }
  if (opener.kind === "\\[") {
    const idx = findClosingBracketMath(text, 0);
    if (idx === -1) return null;
    return { before: text.slice(0, idx), after: text.slice(idx + 2) };
  }
  const endTag = `\\end{${opener.env}}`;
  const idx = text.indexOf(endTag);
  if (idx === -1) return null;
  return { before: text.slice(0, idx + endTag.length), after: text.slice(idx + endTag.length) };
}

const MAX_MULTILINE_EQUATION_PARAS = 60;

interface InlineRun {
  start: number;
  end: number;
  node: PmNode;
}

// Reconstructs ProseMirror inline nodes for slice `[from, to)` of a flattened text+hardBreak run,
// preserving every original mark (bold, italic, textStyle, link, highlight, etc.) and hardBreak.
function sliceInlineRuns(runs: InlineRun[], from: number, to: number, schema: Schema, trimStart: boolean, trimEnd: boolean): PmNode[] {
  const out: PmNode[] = [];
  for (const run of runs) {
    if (run.end <= from || run.start >= to) continue;
    if (run.node.isText) {
      const s = Math.max(0, from - run.start);
      const e = Math.min(run.node.text!.length, to - run.start);
      const piece = run.node.text!.slice(s, e);
      if (piece) out.push(schema.text(piece, run.node.marks));
    } else {
      // hardBreak inside `[from, to)`
      out.push(run.node);
    }
  }

  // Trim boundary whitespace/hardBreaks when splitting a paragraph around a display equation.
  if (trimStart) {
    while (out.length > 0) {
      const first = out[0];
      if (first.type.name === "hardBreak") {
        out.shift();
      } else if (first.isText) {
        const trimmed = first.text!.replace(/^\s+/, "");
        if (!trimmed) out.shift();
        else {
          if (trimmed !== first.text) out[0] = schema.text(trimmed, first.marks);
          break;
        }
      } else {
        break;
      }
    }
  }
  if (trimEnd) {
    while (out.length > 0) {
      const last = out[out.length - 1];
      if (last.type.name === "hardBreak") {
        out.pop();
      } else if (last.isText) {
        const trimmed = last.text!.replace(/\s+$/, "");
        if (!trimmed) out.pop();
        else {
          if (trimmed !== last.text) out[out.length - 1] = schema.text(trimmed, last.marks);
          break;
        }
      } else {
        break;
      }
    }
  }
  return out;
}

function transformTextblock(
  node: PmNode,
  schema: Schema,
  canSplitToMathBlock: boolean,
  mustStartWithParagraph: boolean
): { nodes: PmNode[]; changed: boolean } {
  const mathInlineType = schema.nodes.mathInline;
  const mathBlockType = schema.nodes.mathBlock;
  if (!mathInlineType || !mathBlockType) return { nodes: [node], changed: false };

  // Split inline children into contiguous scannable runs (text without `code` mark + `hardBreak`)
  // separated by atomic/code barriers (images, existing math nodes, citations, `code`-marked text).
  type Piece =
    | { kind: "node"; node: PmNode }
    | { kind: "block"; latex: string; numbered: boolean };

  const pieces: Piece[] = [];
  let changed = false;
  let runText = "";
  let runs: InlineRun[] = [];

  const flushRun = () => {
    if (runs.length === 0) return;
    const spans = scanLatexSpans(runText, { respectBackticks: true });
    if (!spans.some((s) => s.kind !== "text")) {
      for (const r of runs) pieces.push({ kind: "node", node: r.node });
    } else {
      changed = true;
      for (let sIdx = 0; sIdx < spans.length; sIdx++) {
        const span = spans[sIdx];
        if (span.kind === "text") {
          const prevIsBlock = sIdx > 0 && spans[sIdx - 1].kind === "block";
          const nextIsBlock = sIdx < spans.length - 1 && spans[sIdx + 1].kind === "block";
          const restored = sliceInlineRuns(
            runs,
            span.start,
            span.end,
            schema,
            canSplitToMathBlock && prevIsBlock,
            canSplitToMathBlock && nextIsBlock
          );
          for (const n of restored) pieces.push({ kind: "node", node: n });
        } else if (span.kind === "inline") {
          pieces.push({ kind: "node", node: mathInlineType.create({ latex: span.latex }) });
        } else {
          pieces.push({ kind: "block", latex: span.latex, numbered: span.numbered });
        }
      }
    }
    runText = "";
    runs = [];
  };

  node.forEach((child) => {
    if (child.isText && !hasCodeMark(child.marks)) {
      const start = runText.length;
      const t = child.text ?? "";
      runText += t;
      runs.push({ start, end: runText.length, node: child });
    } else if (child.type.name === "hardBreak") {
      const start = runText.length;
      runText += "\n";
      runs.push({ start, end: runText.length, node: child });
    } else {
      flushRun();
      pieces.push({ kind: "node", node: child });
    }
  });
  flushRun();

  if (!changed) return { nodes: [node], changed: false };

  const hasBlocks = pieces.some((p) => p.kind === "block");
  if (!hasBlocks || !canSplitToMathBlock) {
    const inlineNodes = pieces.map((p) =>
      p.kind === "block" ? mathInlineType.create({ latex: p.latex }) : p.node
    );
    return { nodes: [node.copy(Fragment.fromArray(inlineNodes))], changed: true };
  }

  // Split this paragraph around block equations into `[paragraph?, mathBlock, paragraph?, ...]`.
  const outBlocks: PmNode[] = [];
  let currentInline: PmNode[] = [];

  const hasNonWhitespaceInline = (arr: PmNode[]) =>
    arr.some((n) => !n.isText || (n.text ?? "").trim() !== "");

  const flushInline = () => {
    if (hasNonWhitespaceInline(currentInline)) {
      outBlocks.push(node.copy(Fragment.fromArray(currentInline)));
    }
    currentInline = [];
  };

  for (const p of pieces) {
    if (p.kind === "block") {
      // A `listItem` must begin with a `paragraph` — if a display equation is the very first item
      // with no preceding text, keep it inline inside the leading paragraph rather than emitting
      // an invalid listItem or an awkward blank bullet line.
      if (mustStartWithParagraph && outBlocks.length === 0 && !hasNonWhitespaceInline(currentInline)) {
        currentInline.push(mathInlineType.create({ latex: p.latex }));
      } else {
        flushInline();
        outBlocks.push(mathBlockType.create({ latex: p.latex, numbered: p.numbered }));
      }
    } else {
      currentInline.push(p.node);
    }
  }
  flushInline();

  return { nodes: outBlocks.length > 0 ? outBlocks : [node], changed: true };
}

type MathSpan =
  | { kind: "text"; start: number; end: number }
  | { kind: "inline"; start: number; end: number; latex: string }
  | { kind: "block"; start: number; end: number; latex: string; numbered: boolean };

// Span-indexed variant of `scanLatexInText` so callers can slice original mark runs accurately.
function scanLatexSpans(text: string, options: ScanOptions = {}): MathSpan[] {
  const respectBackticks = options.respectBackticks ?? true;
  const stopAtMarkdownBlocks = options.stopAtMarkdownBlocks ?? false;
  const spans: MathSpan[] = [];
  let textStart = 0;

  const flushText = (end: number) => {
    if (end > textStart) {
      const last = spans[spans.length - 1];
      if (last && last.kind === "text") last.end = end;
      else spans.push({ kind: "text", start: textStart, end });
    }
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    if (respectBackticks && ch === "`") {
      let run = 0;
      while (i + run < text.length && text[i + run] === "`") run++;
      const afterClose = findClosingCodeSpan(text, i + run, run);
      if (afterClose !== -1) {
        i = afterClose;
        continue;
      }
      i += run;
      continue;
    }

    if (ch === "\\") {
      const next = text[i + 1];
      if (next === "\\" || next === "$") {
        i += 2;
        continue;
      }

      if (next === "[") {
        const close = findClosingBracketMath(text, i + 2);
        if (close !== -1) {
          const raw = text.slice(i + 2, close).trim();
          if (raw) {
            flushText(i);
            const { latex, numbered } = normalizeDisplayLatex(raw);
            if (latex) spans.push({ kind: "block", start: i, end: close + 2, latex, numbered });
            i = close + 2;
            textStart = i;
            continue;
          }
        }
      }

      if (next === "(") {
        const close = findClosingParenMath(text, i + 2);
        if (close !== -1) {
          const raw = text.slice(i + 2, close).trim();
          if (raw) {
            flushText(i);
            spans.push({ kind: "inline", start: i, end: close + 2, latex: cleanInlineLatex(raw) });
            i = close + 2;
            textStart = i;
            continue;
          }
        }
      }

      if (text.startsWith("\\begin{", i)) {
        const envMatch = /^\\begin\{([a-zA-Z]+\*?)\}/.exec(text.slice(i));
        if (envMatch && DISPLAY_ENVS.has(envMatch[1])) {
          const endIdx = findEnvEnd(text, i + envMatch[0].length, envMatch[1]);
          if (endIdx !== -1) {
            flushText(i);
            const full = text.slice(i, endIdx);
            const { latex, numbered } = normalizeDisplayLatex(full);
            if (latex) spans.push({ kind: "block", start: i, end: endIdx, latex, numbered });
            i = endIdx;
            textStart = i;
            continue;
          }
        }
      }

      i++;
      continue;
    }

    if (ch === "$" && text[i + 1] === "$") {
      if (!isEscaped(text, i)) {
        const close = findClosingDoubleDollar(text, i + 2);
        if (close !== -1) {
          const raw = text.slice(i + 2, close).trim();
          if (raw && !/^\$+$/.test(raw)) {
            flushText(i);
            const { latex, numbered } = normalizeDisplayLatex(raw);
            if (latex) spans.push({ kind: "block", start: i, end: close + 2, latex, numbered });
            i = close + 2;
            textStart = i;
            continue;
          }
        }
      }
      i += 2;
      continue;
    }

    if (ch === "$") {
      const prev = i > 0 ? text[i - 1] : "";
      const next = text[i + 1] ?? "";
      const validOpen =
        !isEscaped(text, i) &&
        !(prev && /[A-Za-z0-9_$]/.test(prev)) &&
        next !== "" &&
        !/\s/.test(next);

      if (validOpen) {
        const close = findClosingSingleDollar(text, i + 1, stopAtMarkdownBlocks);
        if (close !== -1) {
          const afterClose = text[close + 1] ?? "";
          const body = text.slice(i + 1, close);
          if (!/[0-9]/.test(afterClose) && isLikelyInlineLatex(body)) {
            flushText(i);
            spans.push({ kind: "inline", start: i, end: close + 1, latex: cleanInlineLatex(body) });
            i = close + 1;
            textStart = i;
            continue;
          }
        }
      }
      i++;
      continue;
    }

    i++;
  }

  flushText(text.length);
  return spans;
}

function transformFragmentMath(
  fragment: Fragment,
  schema: Schema,
  parentTypeName: string
): { fragment: Fragment; changed: boolean } {
  const mathBlockType = schema.nodes.mathBlock;
  const paragraphType = schema.nodes.paragraph;
  if (!mathBlockType || !paragraphType) return { fragment, changed: false };

  const canHoldMathBlock = BLOCK_MATH_CONTAINERS.has(parentTypeName);
  const children: PmNode[] = [];
  fragment.forEach((child) => children.push(child));

  let changed = false;

  // Pass A: merge multi-paragraph display equations (`$$\n...\n$$`, `\[\n...\n\]`, `\begin{align}\n...\n\end{align}`)
  // split across sibling paragraphs (e.g. from plain-text or Google Docs/Word paste).
  const merged: PmNode[] = [];
  if (canHoldMathBlock) {
    let idx = 0;
    while (idx < children.length) {
      const firstText = plainParagraphText(children[idx]);
      const opener = firstText !== null ? detectUnclosedDisplayOpener(firstText) : null;
      let didMerge = false;
      if (opener) {
        const lines = [opener.bodyStart];
        const limit = Math.min(children.length, idx + MAX_MULTILINE_EQUATION_PARAS);
        for (let k = idx + 1; k < limit; k++) {
          const nextText = plainParagraphText(children[k]);
          if (nextText === null) break;
          const closer = findMultiLineCloser(nextText, opener);
          if (closer) {
            lines.push(closer.before);
            const rawLatex = lines.join("\n").trim();
            const { latex, numbered } = normalizeDisplayLatex(rawLatex);
            if (latex) {
              const prefix = opener.prefix.trim();
              if (prefix) merged.push(paragraphType.create(children[idx].attrs, schema.text(prefix)));
              // Respect `listItem` requirement that its first child is a paragraph.
              if (parentTypeName === "listItem" && merged.length === 0) {
                merged.push(paragraphType.create(null, schema.nodes.mathInline.create({ latex })));
              } else {
                merged.push(mathBlockType.create({ latex, numbered }));
              }
              const suffix = closer.after.trim();
              if (suffix) merged.push(paragraphType.create(children[k].attrs, schema.text(suffix)));
              changed = true;
              didMerge = true;
              idx = k + 1;
            }
            break;
          }
          lines.push(nextText);
        }
      }
      if (!didMerge) {
        merged.push(children[idx]);
        idx++;
      }
    }
  } else {
    merged.push(...children);
  }

  // Pass B: transform each block and recurse into containers.
  const out: PmNode[] = [];
  for (let i = 0; i < merged.length; i++) {
    const child = merged[i];
    if (child.type.spec.code || child.isAtom) {
      out.push(child);
    } else if (child.isTextblock) {
      const canSplit = canHoldMathBlock && child.type.name === "paragraph";
      const mustStartPara = parentTypeName === "listItem" && out.length === 0;
      const res = transformTextblock(child, schema, canSplit, mustStartPara);
      if (res.changed) changed = true;
      out.push(...res.nodes);
    } else {
      const sub = transformFragmentMath(child.content, schema, child.type.name);
      if (sub.changed) {
        changed = true;
        out.push(child.copy(sub.fragment));
      } else {
        out.push(child);
      }
    }
  }

  return changed ? { fragment: Fragment.fromArray(out), changed: true } : { fragment, changed: false };
}

function maxOpenDepth(node: PmNode, side: "start" | "end"): number {
  if (node.isLeaf || node.isAtom) return 0;
  if (node.isTextblock) return 1;
  if (node.childCount === 0) return 1;
  const edge = side === "start" ? node.firstChild! : node.lastChild!;
  return 1 + maxOpenDepth(edge, side);
}

// Transforms a pasted ProseMirror `Slice`, converting raw LaTeX equations into `mathInline` and
// `mathBlock` nodes while preserving marks, structure, and valid `openStart`/`openEnd` depths.
export function transformSliceMath(slice: Slice, schema: Schema): Slice {
  const { fragment, changed } = transformFragmentMath(slice.content, schema, "doc");
  if (!changed) return slice;
  const openStart =
    fragment.childCount > 0 ? Math.min(slice.openStart, maxOpenDepth(fragment.firstChild!, "start")) : 0;
  const openEnd =
    fragment.childCount > 0 ? Math.min(slice.openEnd, maxOpenDepth(fragment.lastChild!, "end")) : 0;
  return new Slice(fragment, openStart, openEnd);
}

// Transforms a full ProseMirror document node (e.g. after .docx import).
export function transformDocMath(doc: PmNode, schema: Schema): PmNode {
  const { fragment, changed } = transformFragmentMath(doc.content, schema, doc.type.name);
  return changed ? doc.copy(fragment) : doc;
}
