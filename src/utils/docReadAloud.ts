// utils/docReadAloud.ts
//
// Extracts clean, naturally paced spoken chunks from a ProseMirror document (from the top, from
// the cursor, or from an arbitrary text selection) along with exact ProseMirror document positions
// for every chunk and every spoken word/equation — enabling real-time passage + word highlighting
// and one-click scroll-to-current-position while Kokoro-82M streams audio.
import type { Node as PmNode } from "@tiptap/pm/model";

// Keep the very first chunk compact (~180 chars, 1–2 sentences) so Kokoro starts speaking almost
// instantaneously while the 4-chunk background lookahead builds a full cushion behind it.
export const FIRST_CHUNK_CHARS = 180;
export const TARGET_CHUNK_CHARS = 450;
export const MAX_CHUNK_CHARS = 900;

export interface SpokenToken {
  text: string;
  // ProseMirror document positions (`from < to`). For plain-text chunks with no editor source,
  // `from` and `to` are `null`.
  from: number | null;
  to: number | null;
  // True when the token corresponds to an atom leaf node (e.g. `mathInline` / `mathBlock`),
  // so ProseMirror can decorate it with `Decoration.node` instead of `Decoration.inline`.
  isAtom?: boolean;
  // Relative speaking duration weight (letters + punctuation/paragraph pause weight).
  weight: number;
}

export interface ReadAloudChunk {
  text: string;
  from: number | null;
  to: number | null;
  // True when the entire chunk is a single atom block (`mathBlock`).
  isAtomBlock?: boolean;
  tokens: SpokenToken[];
}

const GREEK_WORDS: Record<string, string> = {
  alpha: "alpha", beta: "beta", gamma: "gamma", delta: "delta", epsilon: "epsilon",
  varepsilon: "epsilon", zeta: "zeta", eta: "eta", theta: "theta", vartheta: "theta",
  iota: "iota", kappa: "kappa", lambda: "lambda", mu: "mu", nu: "nu", xi: "xi",
  pi: "pi", rho: "rho", sigma: "sigma", tau: "tau", upsilon: "upsilon",
  phi: "phi", varphi: "phi", chi: "chi", psi: "psi", omega: "omega",
  Gamma: "Gamma", Delta: "Delta", Theta: "Theta", Lambda: "Lambda", Xi: "Xi",
  Pi: "Pi", Sigma: "Sigma", Phi: "Phi", Psi: "Psi", Omega: "Omega",
  hbar: "h-bar", infty: "infinity", partial: "partial", nabla: "del",
};

const SYMBOL_WORDS: Record<string, string> = {
  times: "times", cdot: "dot", div: "divided by", pm: "plus or minus", mp: "minus or plus",
  approx: "approximately equal to", cong: "isomorphic to", equiv: "equivalent to",
  sim: "similar to", simeq: "approximately equal to", neq: "not equal to", ne: "not equal to",
  le: "less than or equal to", leq: "less than or equal to",
  ge: "greater than or equal to", geq: "greater than or equal to",
  in: "in", notin: "not in", subset: "subset of", subseteq: "subset of or equal to",
  to: "to", rightarrow: "to", leftarrow: "from", mapsto: "maps to", Rightarrow: "implies",
  Leftrightarrow: "if and only if", forall: "for all", exists: "there exists",
  sum: "sum of", prod: "product of", int: "integral of", lim: "limit of",
  sin: "sine", cos: "cosine", tan: "tangent", log: "log", ln: "natural log", exp: "exponential of",
  dagger: "dagger", perp: "perpendicular to", parallel: "parallel to",
  oplus: "direct sum", otimes: "tensor product",
};

// Best-effort spoken cleanup for inline/display LaTeX so reading a technical document aloud
// sounds natural instead of spelling out `\mathcal`, `\rangle`, or braces.
export function latexToSpeech(latex: string): string {
  let s = latex.trim();
  if (!s) return "";

  // Drop spacing/sizing/tag/label commands that carry no spoken words.
  s = s.replace(/\\(?:label|tag\*?)\{[^{}]*\}/g, " ");
  s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg|quad|qquad|displaystyle|textstyle)\b/g, " ");
  s = s.replace(/\\[,;:!]/g, " ");

  // Unwrap `\frac{a}{b}` -> `a over b`, `\sqrt{x}` -> `square root of x`.
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$1 over $2");
    s = s.replace(/\\sqrt\{([^{}]+)\}/g, "square root of $1");
  }

  // Unwrap text/style wrappers (`\mathcal{H}` -> `H`, `\vec{r}` -> `r`, `\text{if }` -> `if `).
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\(?:text|mathrm|mathbf|mathbb|mathcal|mathfrak|boldsymbol|hat|bar|overline|tilde|vec|dot)\{([^{}]+)\}/g, "$1");
  }

  // Bra-ket notation: `|\psi\rangle` -> `ket psi`, `\langle X \rangle` -> `expectation of X`.
  s = s.replace(/\|([^|\\]+|\\[a-zA-Z]+)\s*\\rangle/g, " ket $1 ");
  s = s.replace(/\\langle\s*([^\\]+?)\s*\\rangle/g, " $1 ");
  s = s.replace(/\\(?:langle|rangle)/g, " ");

  // Matrix/aligned environments: keep inner terms separated by pauses.
  s = s.replace(/\\begin\{[a-zA-Z]+\*?\}/g, " ");
  s = s.replace(/\\end\{[a-zA-Z]+\*?\}/g, " ");
  s = s.replace(/\\\\/g, ", ");
  s = s.replace(/&/g, " ");

  // Common exponents.
  s = s.replace(/\^2\b|\^\{2\}/g, " squared ");
  s = s.replace(/\^3\b|\^\{3\}/g, " cubed ");
  s = s.replace(/\^\\dagger|\^\{\\dagger\}/g, " dagger ");

  // Replace known Greek & operator commands, drop unknown command backslashes.
  s = s.replace(/\\([a-zA-Z]+)/g, (_m, cmd: string) => {
    if (GREEK_WORDS[cmd]) return ` ${GREEK_WORDS[cmd]} `;
    if (SYMBOL_WORDS[cmd]) return ` ${SYMBOL_WORDS[cmd]} `;
    return ` ${cmd} `;
  });

  s = s
    .replace(/\\([{}|%_#$&])/g, "$1")
    .replace(/[{}^_]/g, " ")
    .replace(/=/g, " equals ")
    .replace(/\s+/g, " ")
    .trim();

  return s;
}

// Relative speaking time weight for one word/math token, accounting for punctuation pauses.
function tokenSpeechWeight(word: string, isMath = false): number {
  const letters = word.replace(/[^A-Za-z0-9]/g, "").length;
  let w = isMath ? Math.max(4, word.length * 0.85) : Math.max(2.2, letters + 0.8);
  if (/[.!?…]["'”’)\]]*$/.test(word)) w += 6;
  else if (/[,;:—–]["'”’)\]]*$/.test(word)) w += 2.5;
  return w;
}

// Given playback progress `progress` in `[0, 1]`, returns the index of the token currently being
// spoken based on cumulative weighted durations.
export function tokenIndexForProgress(tokens: SpokenToken[], progress: number): number {
  if (tokens.length === 0) return -1;
  const clamped = Math.max(0, Math.min(1, progress));
  let total = 0;
  for (const t of tokens) total += t.weight;
  if (total <= 0) return 0;
  const target = clamped * total;
  let acc = 0;
  for (let i = 0; i < tokens.length; i++) {
    acc += tokens[i].weight;
    if (target <= acc) return i;
  }
  return tokens.length - 1;
}

interface ParagraphTokens {
  text: string;
  tokens: SpokenToken[];
  isAtomBlock?: boolean;
}

function buildChunkFromTokenGroups(groups: ParagraphTokens[]): ReadAloudChunk {
  const tokens: SpokenToken[] = [];
  const texts: string[] = [];
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    texts.push(g.text);
    for (let i = 0; i < g.tokens.length; i++) {
      const tok = g.tokens[i];
      // Add extra pause weight on the final token of a paragraph when followed by another paragraph.
      const extraPause = gIdx < groups.length - 1 && i === g.tokens.length - 1 ? 7 : 0;
      tokens.push(extraPause > 0 ? { ...tok, weight: tok.weight + extraPause } : tok);
    }
  }
  const firstPos = tokens.find((t) => t.from !== null)?.from ?? null;
  let lastPos: number | null = null;
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i].to !== null) {
      lastPos = tokens[i].to;
      break;
    }
  }
  return {
    text: texts.join("\n\n"),
    from: firstPos,
    to: lastPos,
    isAtomBlock: groups.length === 1 && groups[0].isAtomBlock === true,
    tokens,
  };
}

// Splits a single long paragraph's token list into sentence-aligned chunks <= MAX_CHUNK_CHARS
// while keeping exact ProseMirror positions on every token.
function splitLongTokenParagraph(para: ParagraphTokens, fastFirst = false): ReadAloudChunk[] {
  const maxAllowed = fastFirst ? FIRST_CHUNK_CHARS : MAX_CHUNK_CHARS;
  if (para.text.length <= maxAllowed) return [buildChunkFromTokenGroups([para])];

  // Group tokens into sentences (ending on `.`, `!`, `?`, `…`).
  const sentences: SpokenToken[][] = [];
  let curSentence: SpokenToken[] = [];
  for (const tok of para.tokens) {
    curSentence.push(tok);
    if (/[.!?…]["'”’)\]]*$/.test(tok.text)) {
      sentences.push(curSentence);
      curSentence = [];
    }
  }
  if (curSentence.length > 0) sentences.push(curSentence);

  const chunks: ReadAloudChunk[] = [];
  let buf: SpokenToken[] = [];
  let bufLen = 0;

  const flush = () => {
    if (buf.length === 0) return;
    chunks.push(
      buildChunkFromTokenGroups([
        { text: buf.map((t) => t.text).join(" "), tokens: buf },
      ])
    );
    buf = [];
    bufLen = 0;
  };

  for (const sent of sentences) {
    const sentText = sent.map((t) => t.text).join(" ");
    const targetForCurrent = fastFirst && chunks.length === 0 ? FIRST_CHUNK_CHARS : TARGET_CHUNK_CHARS;
    if (sentText.length > MAX_CHUNK_CHARS) {
      flush();
      // Hard word-level split if a single sentence has no terminal punctuation.
      let wordBuf: SpokenToken[] = [];
      let wordLen = 0;
      for (const tok of sent) {
        if (wordBuf.length > 0 && wordLen + 1 + tok.text.length > targetForCurrent) {
          chunks.push(buildChunkFromTokenGroups([{ text: wordBuf.map((t) => t.text).join(" "), tokens: wordBuf }]));
          wordBuf = [tok];
          wordLen = tok.text.length;
        } else {
          wordBuf.push(tok);
          wordLen += (wordBuf.length > 1 ? 1 : 0) + tok.text.length;
        }
      }
      if (wordBuf.length > 0) {
        chunks.push(buildChunkFromTokenGroups([{ text: wordBuf.map((t) => t.text).join(" "), tokens: wordBuf }]));
      }
      continue;
    }
    if (buf.length > 0 && bufLen + 1 + sentText.length > targetForCurrent) {
      flush();
    }
    buf.push(...sent);
    bufLen += (bufLen > 0 ? 1 : 0) + sentText.length;
  }
  flush();
  return chunks;
}

function packParagraphTokensIntoChunks(paragraphs: ParagraphTokens[]): ReadAloudChunk[] {
  const chunks: ReadAloudChunk[] = [];
  let buf: ParagraphTokens[] = [];
  let bufLen = 0;

  const flush = () => {
    if (buf.length > 0) {
      chunks.push(buildChunkFromTokenGroups(buf));
      buf = [];
      bufLen = 0;
    }
  };

  for (const para of paragraphs) {
    if (para.tokens.length === 0) continue;
    // Keep standalone display math blocks as their own chunk so node decorations match cleanly.
    if (para.isAtomBlock) {
      flush();
      chunks.push(buildChunkFromTokenGroups([para]));
      continue;
    }
    const isFirstChunk = chunks.length === 0 && buf.length === 0;
    if (para.text.length > MAX_CHUNK_CHARS || (isFirstChunk && para.text.length > FIRST_CHUNK_CHARS * 1.5)) {
      flush();
      chunks.push(...splitLongTokenParagraph(para, isFirstChunk));
      continue;
    }
    const targetLimit = chunks.length === 0 ? FIRST_CHUNK_CHARS : TARGET_CHUNK_CHARS;
    if (buf.length > 0 && bufLen + 2 + para.text.length > targetLimit) {
      flush();
    }
    buf.push(para);
    bufLen += (buf.length > 1 ? 2 : 0) + para.text.length;
  }
  flush();
  return chunks;
}

// Extracts positioned tokens from a single ProseMirror textblock, optionally clipped to `[sliceFrom, sliceTo]`.
function extractTextblockTokens(
  node: PmNode,
  blockPos: number,
  sliceFrom?: number,
  sliceTo?: number
): ParagraphTokens | null {
  const tokens: SpokenToken[] = [];
  const contentStart = blockPos + 1;

  node.forEach((child, offset) => {
    const absStart = contentStart + offset;
    const absEnd = absStart + child.nodeSize;
    if (sliceFrom !== undefined && absEnd <= sliceFrom) return;
    if (sliceTo !== undefined && absStart >= sliceTo) return;

    if (child.isText) {
      const full = child.text ?? "";
      const startInChild = sliceFrom !== undefined ? Math.max(0, sliceFrom - absStart) : 0;
      const endInChild = sliceTo !== undefined ? Math.min(full.length, sliceTo - absStart) : full.length;
      const sub = full.slice(startInChild, endInChild);
      const wordRe = /\S+/g;
      let m: RegExpExecArray | null;
      while ((m = wordRe.exec(sub)) !== null) {
        const from = absStart + startInChild + m.index;
        const to = from + m[0].length;
        tokens.push({ text: m[0], from, to, weight: tokenSpeechWeight(m[0], false) });
      }
    } else if (child.type.name === "mathInline") {
      const spoken = latexToSpeech(String(child.attrs.latex ?? ""));
      if (spoken) {
        tokens.push({ text: spoken, from: absStart, to: absEnd, isAtom: true, weight: tokenSpeechWeight(spoken, true) });
      }
    }
  });

  if (tokens.length === 0) return null;
  return { text: tokens.map((t) => t.text).join(" "), tokens };
}

// Splits a plain string (no ProseMirror document positions) into chunks.
export function chunkSpeechText(rawText: string): ReadAloudChunk[] {
  const paragraphs: ParagraphTokens[] = [];
  const lines = rawText.replace(/\r\n?/g, "\n").split(/\n+/);
  for (const line of lines) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const tokens: SpokenToken[] = words.map((w) => ({
      text: w,
      from: null,
      to: null,
      weight: tokenSpeechWeight(w, false),
    }));
    paragraphs.push({ text: words.join(" "), tokens });
  }
  return packParagraphTokensIntoChunks(paragraphs);
}

const SKIP_BLOCKS = new Set(["codeBlock", "tableOfContents", "pageBreak", "docPdfPage"]);

// Extracts positioned spoken chunks from a ProseMirror document starting at `fromPos` (default 0).
export function extractDocSpeechChunks(doc: PmNode, fromPos = 0): ReadAloudChunk[] {
  const paragraphs: ParagraphTokens[] = [];

  doc.descendants((node, pos) => {
    const end = pos + node.nodeSize;
    if (end <= fromPos) return false;
    if (SKIP_BLOCKS.has(node.type.name)) return false;

    if (node.type.name === "mathBlock") {
      const latex = String(node.attrs.latex ?? "");
      if (latex && !/\\begin\{[a-z]*matrix\}/i.test(latex)) {
        const spoken = latexToSpeech(latex);
        if (spoken && spoken.length <= 160) {
          paragraphs.push({
            text: spoken,
            isAtomBlock: true,
            tokens: [{ text: spoken, from: pos, to: end, isAtom: true, weight: tokenSpeechWeight(spoken, true) }],
          });
        }
      }
      return false;
    }

    if (node.isTextblock) {
      const clipFrom = fromPos > pos + 1 ? fromPos : undefined;
      const para = extractTextblockTokens(node, pos, clipFrom, undefined);
      if (para) paragraphs.push(para);
      return false;
    }

    return true;
  });

  return packParagraphTokensIntoChunks(paragraphs);
}

// Extracts positioned spoken chunks for a specific `[from, to]` selection range, preserving exact
// ProseMirror word and math-node positions so even selection read-aloud highlights in real time.
export function extractSelectionSpeechChunks(doc: PmNode, from: number, to: number): ReadAloudChunk[] {
  if (to <= from) return [];
  const paragraphs: ParagraphTokens[] = [];

  doc.descendants((node, pos) => {
    const end = pos + node.nodeSize;
    if (end <= from || pos >= to) return false;
    if (SKIP_BLOCKS.has(node.type.name)) return false;

    if (node.type.name === "mathBlock") {
      const latex = String(node.attrs.latex ?? "");
      if (latex) {
        const spoken = latexToSpeech(latex);
        if (spoken) {
          paragraphs.push({
            text: spoken,
            isAtomBlock: true,
            tokens: [{ text: spoken, from: pos, to: end, isAtom: true, weight: tokenSpeechWeight(spoken, true) }],
          });
        }
      }
      return false;
    }

    if (node.isTextblock) {
      const para = extractTextblockTokens(node, pos, from, to);
      if (para) paragraphs.push(para);
      return false;
    }

    return true;
  });

  return packParagraphTokensIntoChunks(paragraphs);
}
