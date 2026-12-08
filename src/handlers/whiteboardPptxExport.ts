// handlers/whiteboardPptxExport.ts
//
// Native, editable Microsoft PowerPoint (.pptx) exporter for Briefcast Whiteboard using JSZip
// (100% offline, zero external conversion services). Produces ECMA-376 compliant OOXML slides
// with editable shapes, multi-stop gradients, mixed-style text runs, native PowerPoint OMML
// equations (from LaTeX), native tables (including merges, per-cell borders/fills, and inline
// math cells), connectors/arrows, embedded images, and speaker notes.

import JSZip from "jszip";
import {
  ArrowheadType,
  resolveFillType,
  resolveGradientStops,
  resolveNodeFill,
  resolveTableGrid,
  TableBorderStyle,
  WhiteboardEdge,
  WhiteboardNode,
  WhiteboardPage,
  WhiteboardTextRun,
} from "../utils/whiteboardTypes";
import { computeContentBounds, resolveEdgeEndpoints } from "./whiteboardHandlers";

const SLIDE_CX_EMU = 12192000; // 13.333 in (standard 16:9 widescreen width)
const EMU_PER_PT = 12700;
const PPTX_METRIC_SCALE = 0.93;

export interface PptxExportOptions {
  title?: string;
  /** Resolves a Whiteboard image node to a fetchable URL (e.g. Tauri asset:// URL). */
  imageSrcFor?: (node: WhiteboardNode) => string | null;
  /** Optional custom image byte loader (useful in unit tests or non-browser contexts). */
  loadImageBytes?: (node: WhiteboardNode) => Promise<{ bytes: Uint8Array; ext: string } | null>;
  /** Slide background fallback color when exporting pages without artboard frames. */
  defaultBgColor?: string;
  onProgress?: (current: number, total: number, label?: string) => void;
}

function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normalizeHex6(color: string | null | undefined, fallback = "111827"): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  const m6 = /^#?([0-9a-f]{6})/i.exec(trimmed);
  if (m6) return m6[1].toUpperCase();
  const m3 = /^#?([0-9a-f]{3})$/i.exec(trimmed);
  if (m3) {
    return m3[1]
      .split("")
      .map((c) => c + c)
      .join("")
      .toUpperCase();
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  }
  return fallback;
}

function cleanFontFamily(raw: string | undefined): string {
  if (!raw) return "Calibri";
  const first = raw.split(",")[0].replace(/['"]/g, "").trim();
  if (!first || first === "system-ui" || first === "sans-serif") return "Calibri";
  if (first === "serif") return "Georgia";
  if (first === "monospace") return "Consolas";
  return first;
}

function solidFillXml(color: string, opacity?: number): string {
  const hex = normalizeHex6(color);
  const alphaTag =
    opacity !== undefined && opacity < 0.995
      ? `<a:alpha val="${Math.max(0, Math.min(100000, Math.round(opacity * 100000)))}"/>`
      : "";
  return `<a:solidFill><a:srgbClr val="${hex}">${alphaTag}</a:srgbClr></a:solidFill>`;
}

function shapeFillXml(node: WhiteboardNode): string {
  const fType = resolveFillType(node);
  if (fType === "linear") {
    const stops = resolveGradientStops(node);
    const ang = ((((node.fillGradientAngle ?? 90) % 360) + 360) % 360) * 60000;
    const gsXml = stops
      .map(
        (s) =>
          `<a:gs pos="${Math.max(0, Math.min(100000, Math.round(s.offset * 100000)))}"><a:srgbClr val="${normalizeHex6(s.color)}"/></a:gs>`
      )
      .join("");
    return `<a:gradFill><a:gsLst>${gsXml}</a:gsLst><a:lin ang="${ang}" scaled="1"/></a:gradFill>`;
  }
  const solid = resolveNodeFill(node);
  if (!solid || solid === "transparent") return "<a:noFill/>";
  return solidFillXml(solid, node.fillOpacity);
}

function dashXml(style: string | undefined): string {
  if (style === "dashed") return `<a:prstDash val="dash"/>`;
  if (style === "dotted") return `<a:prstDash val="sysDot"/>`;
  return `<a:prstDash val="solid"/>`;
}

function arrowTypeToOoxml(arrow: ArrowheadType | undefined): string | null {
  switch (arrow) {
    case "triangle":
      return "triangle";
    case "triangleOpen":
      return "arrow";
    case "block":
      return "stealth";
    case "diamond":
      return "diamond";
    case "circle":
      return "oval";
    default:
      return null;
  }
}

function mapShapeToOoxmlPreset(
  node: WhiteboardNode,
  bw: number,
  bh: number
): { prst: string; avLst?: string } {
  switch (node.shapeType) {
    case "rectangle":
    case "text":
    case "equation":
    case "mindmapTopic":
    case "mindmapSubtopic":
    case "mindmapChecklist":
    case "mindmapLinksGroup": {
      const r = node.cornerRadius ?? 0;
      if (r > 0 && bw > 0 && bh > 0) {
        const adj = Math.max(0, Math.min(50000, Math.round((r / Math.min(bw, bh)) * 100000)));
        return {
          prst: "roundRect",
          avLst: `<a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst>`,
        };
      }
      return { prst: "rect" };
    }
    case "ellipse":
      return { prst: "ellipse" };
    case "diamond":
      return { prst: "diamond" };
    case "triangle":
      return { prst: "triangle" };
    case "parallelogram":
      return { prst: "parallelogram" };
    case "trapezoid":
      return { prst: "trapezoid" };
    case "hexagon":
      return { prst: "hexagon" };
    case "polygon":
      return { prst: (node.sides ?? 5) >= 8 ? "octagon" : "pentagon" };
    case "star":
      return { prst: (node.starPoints ?? 5) === 4 ? "star4" : (node.starPoints ?? 5) >= 8 ? "star8" : "star5" };
    case "cloud":
      return { prst: "cloud" };
    case "cylinder":
      return { prst: "can" };
    case "cube":
      return { prst: "cube" };
    case "cross":
      return { prst: "plus" };
    case "document":
      return { prst: "flowChartDocument" };
    case "note":
      return { prst: "foldedCorner" };
    case "callout":
      return { prst: "wedgeRoundRectCallout" };
    case "step":
      return { prst: "chevron" };
    case "lightningBolt":
      return { prst: "lightningBolt" };
    case "teardrop":
      return { prst: "teardrop" };
    default:
      return { prst: "rect" };
  }
}

// ---- LaTeX -> Native Office Math (OMML) converter ----------------------------------------------

const LATEX_SYMBOLS: Record<string, string> = {
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ϵ", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", rho: "ρ", varrho: "ϱ",
  sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ", phi: "φ", varphi: "ϕ",
  chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  to: "→", rightarrow: "→", leftarrow: "←", leftrightarrow: "↔", mapsto: "↦",
  Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔", iff: "⇔",
  dagger: "†", ddagger: "‡", times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", neq: "≠", ne: "≠", approx: "≈",
  equiv: "≡", sim: "∼", simeq: "≃", cong: "≅", propto: "∝", ll: "≪", gg: "≫",
  infty: "∞", partial: "∂", nabla: "∇", otimes: "⊗", oplus: "⊕",
  in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", supset: "⊃", supseteq: "⊇",
  cup: "∪", cap: "∩", forall: "∀", exists: "∃", neg: "¬", wedge: "∧", vee: "∨",
  langle: "⟨", rangle: "⟩", ell: "ℓ", hbar: "ℏ", circ: "°",
  ldots: "…", cdots: "⋯", dots: "…", quad: " ", qquad: "  ", ",": " ", ";": " ", "!": "",
  "{": "{", "}": "}", "|": "‖", "%": "%", "#": "#", "&": "&", "$": "$", "_": "_",
};

const NARY_OPS: Record<string, string> = {
  sum: "∑", prod: "∏", int: "∫", iint: "∬", iiint: "∭", oint: "∮",
  bigcup: "⋃", bigcap: "⋂", bigoplus: "⨁", bigotimes: "⨂",
};

const ACCENT_OPS: Record<string, string> = {
  hat: "^", tilde: "~", bar: "¯", vec: "→", dot: "˙", ddot: "¨",
};

const KNOWN_FUNCS = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh",
  "log", "ln", "exp", "det", "dim", "min", "max", "arg", "ker", "lim", "Tr",
]);

function ommlRunXml(text: string, opts?: { sty?: string; scr?: string; rPrInner?: string }): string {
  if (!text) return "";
  const mPrParts: string[] = [];
  if (opts?.scr) mPrParts.push(`<m:scr m:val="${opts.scr}"/>`);
  if (opts?.sty) mPrParts.push(`<m:sty m:val="${opts.sty}"/>`);
  const mPr = mPrParts.length > 0 ? `<m:rPr>${mPrParts.join("")}</m:rPr>` : "";
  const aPr = opts?.rPrInner ? `<a:rPr ${opts.rPrInner}/>` : "";
  return `<m:r>${mPr}${aPr}<m:t xml:space="preserve">${escXml(text)}</m:t></m:r>`;
}

/**
 * Converts a LaTeX math string into clean Office Math Markup Language (OMML) interior XML
 * (contents of `<m:oMath>...</m:oMath>`), supporting sub/superscripts, fractions, roots,
 * delimiters, sums/integrals, accents, styles, Greek letters, and operators.
 */
export function latexToOmmlInner(latex: string, aRPrAttrs = ""): string {
  let pos = 0;
  const src = latex.trim();

  const skipSpaces = () => {
    while (pos < src.length && /\s/.test(src[pos])) pos++;
  };

  const readGroup = (): string => {
    skipSpaces();
    if (pos >= src.length) return "";
    if (src[pos] === "{") {
      pos++;
      let depth = 1;
      const start = pos;
      while (pos < src.length && depth > 0) {
        if (src[pos] === "\\" && pos + 1 < src.length) {
          pos += 2;
          continue;
        }
        if (src[pos] === "{") depth++;
        else if (src[pos] === "}") depth--;
        if (depth > 0) pos++;
      }
      const content = src.slice(start, pos);
      if (pos < src.length && src[pos] === "}") pos++;
      return content;
    }
    if (src[pos] === "\\") {
      const start = pos;
      pos++;
      if (pos < src.length && /[A-Za-z]/.test(src[pos])) {
        while (pos < src.length && /[A-Za-z]/.test(src[pos])) pos++;
      } else if (pos < src.length) {
        pos++;
      }
      return src.slice(start, pos);
    }
    return src[pos++];
  };

  const readDelimiter = (): string => {
    skipSpaces();
    if (pos >= src.length) return "";
    if (src[pos] === ".") {
      pos++;
      return "";
    }
    if (src[pos] === "\\") {
      pos++;
      let cmd = "";
      if (pos < src.length && /[A-Za-z]/.test(src[pos])) {
        while (pos < src.length && /[A-Za-z]/.test(src[pos])) cmd += src[pos++];
      } else if (pos < src.length) {
        cmd = src[pos++];
      }
      return LATEX_SYMBOLS[cmd] ?? cmd;
    }
    return src[pos++];
  };

  const parseAtom = (): string => {
    skipSpaces();
    if (pos >= src.length) return "";
    const ch = src[pos];

    if (ch === "{") {
      const inner = readGroup();
      return latexToOmmlInner(inner, aRPrAttrs);
    }

    if (ch === "\\") {
      pos++;
      let cmd = "";
      if (pos < src.length && /[A-Za-z]/.test(src[pos])) {
        while (pos < src.length && /[A-Za-z]/.test(src[pos])) cmd += src[pos++];
      } else if (pos < src.length) {
        cmd = src[pos++];
      }

      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const num = latexToOmmlInner(readGroup(), aRPrAttrs);
        const den = latexToOmmlInner(readGroup(), aRPrAttrs);
        return `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
      }
      if (cmd === "binom") {
        const num = latexToOmmlInner(readGroup(), aRPrAttrs);
        const den = latexToOmmlInner(readGroup(), aRPrAttrs);
        return `<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
      }
      if (cmd === "sqrt") {
        skipSpaces();
        let degXml = "";
        if (src[pos] === "[") {
          pos++;
          const start = pos;
          while (pos < src.length && src[pos] !== "]") pos++;
          const degStr = src.slice(start, pos);
          if (src[pos] === "]") pos++;
          degXml = `<m:deg>${latexToOmmlInner(degStr, aRPrAttrs)}</m:deg>`;
        } else {
          degXml = `<m:deg/>`;
        }
        const body = latexToOmmlInner(readGroup(), aRPrAttrs);
        return `<m:rad>${degXml}<m:e>${body}</m:e></m:rad>`;
      }
      if (cmd === "left") {
        const beg = readDelimiter();
        // Scan until matching \right
        let depth = 1;
        const bodyStart = pos;
        while (pos < src.length && depth > 0) {
          if (src.startsWith("\\left", pos) && !/[A-Za-z]/.test(src[pos + 5] ?? "")) {
            depth++;
            pos += 5;
          } else if (src.startsWith("\\right", pos) && !/[A-Za-z]/.test(src[pos + 6] ?? "")) {
            depth--;
            if (depth === 0) break;
            pos += 6;
          } else {
            pos++;
          }
        }
        const innerSrc = src.slice(bodyStart, pos);
        let end = "";
        if (src.startsWith("\\right", pos)) {
          pos += 6;
          end = readDelimiter();
        }
        const innerXml = latexToOmmlInner(innerSrc, aRPrAttrs);
        return `<m:d><m:dPr><m:begChr m:val="${escXml(beg)}"/><m:endChr m:val="${escXml(end)}"/></m:dPr><m:e>${innerXml}</m:e></m:d>`;
      }
      if (NARY_OPS[cmd]) {
        let sub = "";
        let sup = "";
        for (let i = 0; i < 2; i++) {
          skipSpaces();
          if (src[pos] === "_") {
            pos++;
            sub = latexToOmmlInner(readGroup(), aRPrAttrs);
          } else if (src[pos] === "^") {
            pos++;
            sup = latexToOmmlInner(readGroup(), aRPrAttrs);
          }
        }
        return `<m:nary><m:naryPr><m:chr m:val="${escXml(NARY_OPS[cmd])}"/><m:subHide m:val="${sub ? "0" : "1"}"/><m:supHide m:val="${sup ? "0" : "1"}"/></m:naryPr><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup><m:e/></m:nary>`;
      }
      if (ACCENT_OPS[cmd]) {
        const body = latexToOmmlInner(readGroup(), aRPrAttrs);
        return `<m:acc><m:accPr><m:chr m:val="${escXml(ACCENT_OPS[cmd])}"/></m:accPr><m:e>${body}</m:e></m:acc>`;
      }
      if (cmd === "overline" || cmd === "underline") {
        const body = latexToOmmlInner(readGroup(), aRPrAttrs);
        const posVal = cmd === "underline" ? "bot" : "top";
        return `<m:bar><m:barPr><m:pos m:val="${posVal}"/></m:barPr><m:e>${body}</m:e></m:bar>`;
      }
      if (cmd === "mathrm" || cmd === "text" || cmd === "operatorname") {
        return ommlRunXml(readGroup(), { sty: "p", rPrInner: aRPrAttrs });
      }
      if (cmd === "mathbf" || cmd === "boldsymbol" || cmd === "bm") {
        return ommlRunXml(readGroup(), { sty: "b", rPrInner: aRPrAttrs });
      }
      if (cmd === "mathbb") {
        return ommlRunXml(readGroup(), { scr: "double-struck", rPrInner: aRPrAttrs });
      }
      if (cmd === "mathcal") {
        return ommlRunXml(readGroup(), { scr: "script", rPrInner: aRPrAttrs });
      }
      if (cmd === "mathfrak") {
        return ommlRunXml(readGroup(), { scr: "fraktur", rPrInner: aRPrAttrs });
      }
      if (KNOWN_FUNCS.has(cmd)) {
        return ommlRunXml(cmd, { sty: "p", rPrInner: aRPrAttrs });
      }
      if (LATEX_SYMBOLS[cmd] !== undefined) {
        return ommlRunXml(LATEX_SYMBOLS[cmd], { rPrInner: aRPrAttrs });
      }
      return ommlRunXml(cmd, { rPrInner: aRPrAttrs });
    }

    pos++;
    if (ch === "-") return ommlRunXml("−", { rPrInner: aRPrAttrs });
    return ommlRunXml(ch, { rPrInner: aRPrAttrs });
  };

  let out = "";
  while (pos < src.length) {
    skipSpaces();
    if (pos >= src.length) break;
    let atom = parseAtom();
    if (!atom) continue;

    // Attach trailing subscripts / superscripts to the parsed atom
    let sub: string | null = null;
    let sup: string | null = null;
    for (let i = 0; i < 2; i++) {
      skipSpaces();
      if (src[pos] === "_" && sub === null) {
        pos++;
        sub = latexToOmmlInner(readGroup(), aRPrAttrs);
      } else if (src[pos] === "^" && sup === null) {
        pos++;
        sup = latexToOmmlInner(readGroup(), aRPrAttrs);
      }
    }

    if (sub !== null && sup !== null) {
      atom = `<m:sSubSup><m:e>${atom}</m:e><m:sub>${sub}</m:sub><m:sup>${sup}</m:sup></m:sSubSup>`;
    } else if (sub !== null) {
      atom = `<m:sSub><m:e>${atom}</m:e><m:sub>${sub}</m:sub></m:sSub>`;
    } else if (sup !== null) {
      atom = `<m:sSup><m:e>${atom}</m:e><m:sup>${sup}</m:sup></m:sSup>`;
    }
    out += atom;
  }

  return out;
}

function wrapInlineOmmlXml(latex: string, fallbackText: string, szHundredths: number, colorHex: string, fontName: string): string {
  const aRPrAttrs = `lang="en-US" sz="${szHundredths}"`;
  const inner = latexToOmmlInner(latex, aRPrAttrs);
  const mathXml = `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${inner}</m:oMath>`;
  const fallbackRun = `<a:r><a:rPr lang="en-US" sz="${szHundredths}" i="1">${solidFillXml(colorHex)}<a:latin typeface="${escXml(fontName)}"/></a:rPr><a:t>${escXml(fallbackText || latex)}</a:t></a:r>`;
  return `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><a14:m>${mathXml}</a14:m></mc:Choice><mc:Fallback>${fallbackRun}</mc:Fallback></mc:AlternateContent>`;
}

function buildTxBodyXml(opts: {
  text: string;
  runs?: WhiteboardTextRun[] | null;
  isEquation?: boolean;
  fontSizePx: number;
  pxPerPt: number;
  fontColor: string;
  fontFamily: string;
  fontWeight: "normal" | "bold";
  fontStyle: "normal" | "italic";
  textDecoration: "none" | "underline";
  textAlign: "left" | "center" | "right";
  verticalAlign: "top" | "middle" | "bottom";
  paddingXPx: number;
  paddingYPx: number;
  emuPerPx: number;
  lineHeight?: number;
  paragraphSpacingPx?: number;
}): string {
  const anchor = opts.verticalAlign === "top" ? "t" : opts.verticalAlign === "bottom" ? "b" : "ctr";
  const algn = opts.textAlign === "center" ? "ctr" : opts.textAlign === "right" ? "r" : "l";
  const lIns = Math.max(0, Math.round(opts.paddingXPx * opts.emuPerPx));
  const tIns = Math.max(0, Math.round(opts.paddingYPx * opts.emuPerPx));
  const toSz = (px: number) => Math.max(600, Math.min(9600, Math.round((px / Math.max(0.1, opts.pxPerPt) / PPTX_METRIC_SCALE) * 100)));
  const baseSz = toSz(opts.fontSizePx);
  const baseFont = cleanFontFamily(opts.fontFamily);
  const baseHex = normalizeHex6(opts.fontColor);

  const lnSpcXml = opts.lineHeight
    ? `<a:lnSpc><a:spcPct val="${Math.max(90000, Math.min(200000, Math.round((opts.lineHeight / 1.15) * 100000)))}"/></a:lnSpc>`
    : "";
  const spcAftXml =
    opts.paragraphSpacingPx && opts.paragraphSpacingPx > 0
      ? `<a:spcAft><a:spcPts val="${Math.round((opts.paragraphSpacingPx / Math.max(0.1, opts.pxPerPt)) * 100)}"/></a:spcAft>`
      : "";
  const pPrXml = `<a:pPr algn="${algn}">${lnSpcXml}${spcAftXml}</a:pPr>`;

  if (opts.isEquation && opts.text.trim()) {
    const aRPrAttrs = `lang="en-US" sz="${baseSz}"`;
    const inner = latexToOmmlInner(opts.text, aRPrAttrs);
    const mathPara = `<m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath>${inner}</m:oMath></m:oMathPara>`;
    const fallback = `<a:r><a:rPr lang="en-US" sz="${baseSz}" i="1">${solidFillXml(baseHex)}<a:latin typeface="${escXml(baseFont)}"/></a:rPr><a:t>${escXml(opts.text)}</a:t></a:r>`;
    return `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="${tIns}" rIns="${lIns}" bIns="${tIns}" anchor="${anchor}"/><a:lstStyle/><a:p>${pPrXml}<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><a14:m>${mathPara}</a14:m></mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent></a:p></p:txBody>`;
  }

  const runXml = (run: WhiteboardTextRun): string => {
    const sz = run.fontSize ? toSz(run.fontSize) : baseSz;
    const hex = run.color ? normalizeHex6(run.color) : baseHex;
    const font = run.fontFamily ? cleanFontFamily(run.fontFamily) : baseFont;
    if (run.mathLatex) {
      return wrapInlineOmmlXml(run.mathLatex, run.text, sz, hex, font);
    }
    const b = run.bold ? ` b="1"` : "";
    const i = run.italic ? ` i="1"` : "";
    const u = run.underline ? ` u="sng"` : "";
    return `<a:r><a:rPr lang="en-US" sz="${sz}"${b}${i}${u}>${solidFillXml(hex)}<a:latin typeface="${escXml(font)}"/></a:rPr><a:t>${escXml(run.text)}</a:t></a:r>`;
  };

  let paragraphsXml = "";
  if (opts.runs && opts.runs.length > 0) {
    const paras: WhiteboardTextRun[][] = [[]];
    for (const r of opts.runs) {
      if (!r.mathLatex && r.text === "\n") {
        paras.push([]);
      } else {
        paras[paras.length - 1].push(r);
      }
    }
    paragraphsXml = paras
      .map((pRuns) => `<a:p>${pPrXml}${pRuns.map(runXml).join("")}<a:endParaRPr lang="en-US" sz="${baseSz}"/></a:p>`)
      .join("");
  } else {
    const lines = opts.text ? opts.text.replace(/\r/g, "").split("\n") : [""];
    const b = opts.fontWeight === "bold" ? ` b="1"` : "";
    const i = opts.fontStyle === "italic" ? ` i="1"` : "";
    const u = opts.textDecoration === "underline" ? ` u="sng"` : "";
    paragraphsXml = lines
      .map((ln) =>
        ln
          ? `<a:p>${pPrXml}<a:r><a:rPr lang="en-US" sz="${baseSz}"${b}${i}${u}>${solidFillXml(baseHex)}<a:latin typeface="${escXml(baseFont)}"/></a:rPr><a:t>${escXml(ln)}</a:t></a:r></a:p>`
          : `<a:p>${pPrXml}<a:endParaRPr lang="en-US" sz="${baseSz}"/></a:p>`
      )
      .join("");
  }

  return `<p:txBody><a:bodyPr wrap="square" lIns="${lIns}" tIns="${tIns}" rIns="${lIns}" bIns="${tIns}" anchor="${anchor}"/><a:lstStyle/>${paragraphsXml}</p:txBody>`;
}

function tableLineXml(
  tag: "a:lnL" | "a:lnR" | "a:lnT" | "a:lnB",
  style: TableBorderStyle | undefined,
  color: string,
  widthPx: number,
  emuPerPx: number
): string {
  if (!style || style === "none" || widthPx <= 0) {
    return `<${tag}><a:noFill/></${tag}>`;
  }
  const wEmu = Math.max(6350, Math.round(widthPx * emuPerPx));
  return `<${tag} w="${wEmu}" cap="flat" cmpd="sng" algn="ctr">${solidFillXml(color)}${dashXml(style)}</${tag}>`;
}

interface ExportSlideSpec {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  bgNode: WhiteboardNode | null;
  bgColor: string;
  nodes: WhiteboardNode[];
  edges: WhiteboardEdge[];
  speakerNotes: string;
}

function collectSlidesFromWhiteboard(
  pages: WhiteboardPage[],
  activePage: WhiteboardPage,
  orderedFrames: WhiteboardNode[],
  defaultBgColor: string
): ExportSlideSpec[] {
  if (orderedFrames.length > 0) {
    const sortedNodes = [...activePage.nodes].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    const nodesById = new Map(activePage.nodes.map((n) => [n.id, n]));
    return orderedFrames.map((frame, idx) => {
      const containedNodes: WhiteboardNode[] = [];
      let speakerNotes = "";
      for (const n of sortedNodes) {
        if (n.id === frame.id || n.shapeType === "artboard") continue;
        // Speaker note tucked directly below the slide frame
        if (
          n.shapeType === "note" &&
          n.text.trim().length > 0 &&
          n.x + n.width > frame.x &&
          n.x < frame.x + frame.width &&
          n.y >= frame.y + frame.height - 12 &&
          n.y <= frame.y + frame.height + 160
        ) {
          speakerNotes = n.text.replace(/^Speaker notes:\s*\n?/i, "").trim();
          continue;
        }
        const cx = n.x + n.width / 2;
        const cy = n.y + n.height / 2;
        if (
          cx >= frame.x - 4 &&
          cx <= frame.x + frame.width + 4 &&
          cy >= frame.y - 4 &&
          cy <= frame.y + frame.height + 4
        ) {
          containedNodes.push(n);
        }
      }
      const containedEdges = activePage.edges.filter((e) => {
        const pts = resolveEdgeEndpoints(e, nodesById);
        const cx = (pts.source.x + pts.target.x) / 2;
        const cy = (pts.source.y + pts.target.y) / 2;
        return (
          cx >= frame.x - 4 &&
          cx <= frame.x + frame.width + 4 &&
          cy >= frame.y - 4 &&
          cy <= frame.y + frame.height + 4
        );
      });
      return {
        name: frame.text?.trim() || `Slide ${idx + 1}`,
        x: frame.x,
        y: frame.y,
        width: Math.max(240, frame.width),
        height: Math.max(180, frame.height),
        bgNode: frame,
        bgColor: frame.fillColor ?? defaultBgColor,
        nodes: containedNodes,
        edges: containedEdges,
        speakerNotes,
      };
    });
  }

  return pages.map((p, idx) => {
    const bounds =
      p.nodes.length > 0 || p.edges.length > 0
        ? computeContentBounds(p)
        : { minX: 0, minY: 0, maxX: 960, maxY: 540 };
    const pad = 24;
    const width = Math.max(480, bounds.maxX - bounds.minX + pad * 2);
    const height = Math.max(270, bounds.maxY - bounds.minY + pad * 2);
    return {
      name: p.name || `Slide ${idx + 1}`,
      x: bounds.minX - pad,
      y: bounds.minY - pad,
      width,
      height,
      bgNode: null,
      bgColor: defaultBgColor,
      nodes: [...p.nodes].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)),
      edges: p.edges,
      speakerNotes: "",
    };
  });
}

function guessExtFromMimeOrUrl(mime: string | null, url: string): string {
  const m = (mime ?? "").toLowerCase();
  if (m.includes("png")) return "png";
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("gif")) return "gif";
  if (m.includes("webp")) return "webp";
  const u = url.split("?")[0].toLowerCase();
  if (u.endsWith(".jpg") || u.endsWith(".jpeg")) return "jpg";
  if (u.endsWith(".gif")) return "gif";
  if (u.endsWith(".webp")) return "webp";
  return "png";
}

/**
 * Exports a Briefcast Whiteboard (all Containment Frame slides on the active page, or all pages)
 * as a native, editable Microsoft PowerPoint `.pptx` file.
 */
export async function exportWhiteboardToPptx(
  pages: WhiteboardPage[],
  activePage: WhiteboardPage,
  orderedFrames: WhiteboardNode[],
  options: PptxExportOptions = {}
): Promise<Uint8Array> {
  const slides = collectSlidesFromWhiteboard(
    pages,
    activePage,
    orderedFrames,
    options.defaultBgColor ?? "#ffffff"
  );
  if (slides.length === 0) {
    throw new Error("No slides or pages to export.");
  }

  const zip = new JSZip();
  const refSlide = slides[0];
  const slideCx = SLIDE_CX_EMU;
  const slideCy = Math.max(
    4572000,
    Math.min(12192000, Math.round((refSlide.height / Math.max(1, refSlide.width)) * slideCx))
  );

  const mediaExtsUsed = new Set<string>();
  const mediaCache = new Map<string, string>(); // assetKey -> "media/imageK.ext"
  let mediaSeq = 1;

  const loadNodeMedia = async (node: WhiteboardNode): Promise<string | null> => {
    const key = node.assetFileName || node.id;
    if (mediaCache.has(key)) return mediaCache.get(key)!;
    let loaded: { bytes: Uint8Array; ext: string } | null = null;
    if (options.loadImageBytes) {
      loaded = await options.loadImageBytes(node);
    } else if (options.imageSrcFor) {
      const url = options.imageSrcFor(node);
      if (url) {
        try {
          const resp = await fetch(url);
          if (resp.ok) {
            const buf = await resp.arrayBuffer();
            const ext = guessExtFromMimeOrUrl(resp.headers.get("content-type"), url);
            loaded = { bytes: new Uint8Array(buf), ext };
          }
        } catch {
          loaded = null;
        }
      }
    }
    if (!loaded || loaded.bytes.length === 0) return null;
    const ext = loaded.ext.replace(/^\./, "").toLowerCase() || "png";
    const relTarget = `media/image${mediaSeq++}.${ext}`;
    zip.file(`ppt/${relTarget}`, loaded.bytes);
    mediaExtsUsed.add(ext);
    mediaCache.set(key, relTarget);
    return relTarget;
  };

  // Static OOXML boilerplate (theme, slideMaster, slideLayout, notesMaster)
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`
  );

  zip.file(
    "ppt/theme/theme1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Briefcast">
  <a:themeElements>
    <a:clrScheme name="Briefcast">
      <a:dk1><a:srgbClr val="111827"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1F2937"/></a:dk2>
      <a:lt2><a:srgbClr val="F3F4F6"/></a:lt2>
      <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
      <a:accent2><a:srgbClr val="EA580C"/></a:accent2>
      <a:accent3><a:srgbClr val="64748B"/></a:accent3>
      <a:accent4><a:srgbClr val="EAB308"/></a:accent4>
      <a:accent5><a:srgbClr val="0EA5E9"/></a:accent5>
      <a:accent6><a:srgbClr val="16A34A"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Briefcast">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Briefcast">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`
  );

  zip.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
  );

  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
  );

  zip.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
</p:sldLayout>`
  );

  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
  );

  const slideContentTypes: string[] = [];
  const presSlideIds: string[] = [];
  const presRels: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ];

  for (let sIdx = 0; sIdx < slides.length; sIdx++) {
    const slide = slides[sIdx];
    const slideNum = sIdx + 1;
    options.onProgress?.(slideNum, slides.length, `Exporting slide ${slideNum} of ${slides.length}…`);

    const emuPerPx = slideCx / Math.max(1, slide.width);
    const emuPerPy = slideCy / Math.max(1, slide.height);
    const pxPerPt = EMU_PER_PT / emuPerPx;
    const mapX = (px: number) => Math.round((px - slide.x) * emuPerPx);
    const mapY = (py: number) => Math.round((py - slide.y) * emuPerPy);
    const mapW = (w: number) => Math.max(1, Math.round(w * emuPerPx));
    const mapH = (h: number) => Math.max(1, Math.round(h * emuPerPy));

    const slideRels: string[] = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
    ];
    let relSeq = 2;
    let shapeId = 2;
    const spTreeParts: string[] = [];

    const nodesById = new Map(slide.nodes.map((n) => [n.id, n]));

    for (const node of slide.nodes) {
      const offX = mapX(node.x);
      const offY = mapY(node.y);
      const extCx = mapW(node.width);
      const extCy = mapH(node.height);
      const rotAttr = node.rotation ? ` rot="${Math.round((((node.rotation % 360) + 360) % 360) * 60000)}"` : "";
      const flipHAttr = node.flipHorizontal ? ` flipH="1"` : "";
      const flipVAttr = node.flipVertical ? ` flipV="1"` : "";

      if (node.shapeType === "image") {
        const mediaTarget = await loadNodeMedia(node);
        if (!mediaTarget) continue;
        const rId = `rId${relSeq++}`;
        slideRels.push(
          `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../${mediaTarget}"/>`
        );
        const srcRectXml =
          node.imageCropX || node.imageCropY || (node.imageCropW && node.imageCropW < 1) || (node.imageCropH && node.imageCropH < 1)
            ? `<a:srcRect l="${Math.round((node.imageCropX ?? 0) * 100000)}" t="${Math.round((node.imageCropY ?? 0) * 100000)}" r="${Math.round((1 - (node.imageCropX ?? 0) - (node.imageCropW ?? 1)) * 100000)}" b="${Math.round((1 - (node.imageCropY ?? 0) - (node.imageCropH ?? 1)) * 100000)}"/>`
            : `<a:srcRect/>`;
        spTreeParts.push(
          `<p:pic><p:nvPicPr><p:cNvPr id="${shapeId++}" name="Picture ${shapeId}"/><p:cNvPicPr><a:picLocks noChangeAspect="0"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/>${srcRectXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm${rotAttr}${flipHAttr}${flipVAttr}><a:off x="${offX}" y="${offY}"/><a:ext cx="${extCx}" cy="${extCy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
        );
        continue;
      }

      if (node.shapeType === "table") {
        const grid = resolveTableGrid(node);
        const headerRow = node.tableHeaderRow ?? true;
        const outerBorder = node.tableOuterBorder ?? true;
        const padX = node.tableCellPaddingX ?? 6;
        const padY = node.tableCellPaddingY ?? 4;

        const mergeAt = new Map<string, { rowSpan: number; colSpan: number }>();
        const coveredH = new Set<string>();
        const coveredV = new Set<string>();
        for (const m of grid.mergedCells) {
          mergeAt.set(`${m.row}-${m.col}`, { rowSpan: m.rowSpan, colSpan: m.colSpan });
          for (let rr = m.row; rr < m.row + m.rowSpan; rr++) {
            for (let cc = m.col; cc < m.col + m.colSpan; cc++) {
              if (rr === m.row && cc === m.col) continue;
              if (cc > m.col) coveredH.add(`${rr}-${cc}`);
              if (rr > m.row) coveredV.add(`${rr}-${cc}`);
            }
          }
        }

        const gridColsXml = grid.colWidths
          .map((f) => `<a:gridCol w="${Math.max(12700, Math.round(f * extCx))}"/>`)
          .join("");

        const rowsXml = Array.from({ length: grid.rows })
          .map((_, r) => {
            const rowH = Math.max(12700, Math.round(grid.rowHeights[r] * extCy));
            const isHeader = headerRow && r === 0;
            const isBanded = !isHeader && Boolean(node.tableBandedRows) && (headerRow ? r % 2 === 0 : r % 2 === 1);

            const cellsXml = Array.from({ length: grid.cols })
              .map((__, c) => {
                const key = `${r}-${c}`;
                const m = mergeAt.get(key);
                const tcAttrs: string[] = [];
                if (m && m.colSpan > 1) tcAttrs.push(`gridSpan="${m.colSpan}"`);
                if (m && m.rowSpan > 1) tcAttrs.push(`rowSpan="${m.rowSpan}"`);
                if (coveredH.has(key)) tcAttrs.push(`hMerge="1"`);
                if (coveredV.has(key)) tcAttrs.push(`vMerge="1"`);

                const cellFill =
                  grid.cellFill[r][c] ??
                  (isHeader ? node.tableHeaderFill ?? "#f1f5f9" : isBanded ? node.tableBandColor ?? "#f8fafc" : node.fillColor);
                const fillXml = cellFill && cellFill !== "transparent" ? solidFillXml(cellFill) : "<a:noFill/>";

                const cb = grid.cellBorders[r][c];
                const defaultW = node.strokeWidth > 0 ? node.strokeWidth : 0;
                const sideXml = (side: "left" | "right" | "top" | "bottom", tag: "a:lnL" | "a:lnR" | "a:lnT" | "a:lnB", isOuter: boolean) => {
                  const style: TableBorderStyle | undefined =
                    cb[side] ?? (isOuter ? (outerBorder && defaultW > 0 ? "solid" : "none") : defaultW > 0 ? "solid" : "none");
                  const col =
                    (side === "left" ? cb.leftColor : side === "right" ? cb.rightColor : side === "top" ? cb.topColor : cb.bottomColor) ??
                    node.strokeColor;
                  const w =
                    (side === "left" ? cb.leftWidth : side === "right" ? cb.rightWidth : side === "top" ? cb.topWidth : cb.bottomWidth) ??
                    (defaultW > 0 ? defaultW : 1);
                  return tableLineXml(tag, style, col, w, emuPerPx);
                };

                const cellBold = grid.cellBold[r][c];
                const isBold = cellBold !== null ? cellBold : isHeader || node.fontWeight === "bold";
                const cellAlign = grid.cellAlign[r][c] ?? node.textAlign;
                const cellColor =
                  grid.cellTextColor[r][c] ?? (isHeader && node.tableHeaderTextColor ? node.tableHeaderTextColor : node.fontColor);
                const txBody = buildTxBodyXml({
                  text: coveredH.has(key) || coveredV.has(key) ? "" : grid.cellText[r][c],
                  runs: coveredH.has(key) || coveredV.has(key) ? null : grid.cellRuns[r][c],
                  fontSizePx: node.fontSize,
                  pxPerPt,
                  fontColor: cellColor,
                  fontFamily: node.fontFamily,
                  fontWeight: isBold ? "bold" : "normal",
                  fontStyle: node.fontStyle,
                  textDecoration: node.textDecoration,
                  textAlign: cellAlign,
                  verticalAlign: node.verticalAlign,
                  paddingXPx: padX,
                  paddingYPx: padY,
                  emuPerPx,
                  lineHeight: node.lineHeight ?? 1.2,
                }).replace(/<p:txBody>/g, "<a:txBody>").replace(/<\/p:txBody>/g, "</a:txBody>");

                const marL = Math.round(padX * emuPerPx);
                const marT = Math.round(padY * emuPerPx);
                const tcAnchor = node.verticalAlign === "top" ? "t" : node.verticalAlign === "bottom" ? "b" : "ctr";

                return `<a:tc${tcAttrs.length ? " " + tcAttrs.join(" ") : ""}>${txBody}<a:tcPr marL="${marL}" marR="${marL}" marT="${marT}" marB="${marT}" anchor="${tcAnchor}">${sideXml("left", "a:lnL", c === 0)}${sideXml("right", "a:lnR", c === grid.cols - 1)}${sideXml("top", "a:lnT", r === 0)}${sideXml("bottom", "a:lnB", r === grid.rows - 1)}${fillXml}</a:tcPr></a:tc>`;
              })
              .join("");

            return `<a:tr h="${rowH}">${cellsXml}</a:tr>`;
          })
          .join("");

        spTreeParts.push(
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${shapeId++}" name="Table ${shapeId}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${offX}" y="${offY}"/><a:ext cx="${extCx}" cy="${extCy}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="${headerRow ? "1" : "0"}" bandRow="${node.tableBandedRows ? "1" : "0"}"/> <a:tblGrid>${gridColsXml}</a:tblGrid>${rowsXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
        );
        continue;
      }

      // Standard shapes, text boxes, and native equations
      const geom = mapShapeToOoxmlPreset(node, node.width, node.height);
      const fillXml = node.shapeType === "text" || node.shapeType === "equation" ? "<a:noFill/>" : shapeFillXml(node);
      const lnXml =
        node.strokeWidth > 0 && node.shapeType !== "text" && node.shapeType !== "equation"
          ? `<a:ln w="${Math.max(6350, Math.round(node.strokeWidth * emuPerPx))}">${solidFillXml(node.strokeColor, node.strokeOpacity)}${dashXml(node.strokeStyle)}</a:ln>`
          : `<a:ln><a:noFill/></a:ln>`;

      const hasText = Boolean(node.text || (node.textRuns && node.textRuns.length > 0));
      const txBodyXml = hasText
        ? buildTxBodyXml({
            text: node.text,
            runs: node.textRuns,
            isEquation: node.shapeType === "equation",
            fontSizePx: node.fontSize,
            pxPerPt,
            fontColor: node.fontColor,
            fontFamily: node.fontFamily,
            fontWeight: node.fontWeight,
            fontStyle: node.fontStyle,
            textDecoration: node.textDecoration,
            textAlign: node.textAlign,
            verticalAlign: node.verticalAlign,
            paddingXPx: node.textPaddingX ?? (node.shapeType === "text" ? 6 : 8),
            paddingYPx: node.textPaddingY ?? (node.shapeType === "text" ? 3 : 4),
            emuPerPx,
            lineHeight: node.lineHeight,
            paragraphSpacingPx: node.paragraphSpacing,
          })
        : `<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>`;

      const isTxBox = node.shapeType === "text" || node.shapeType === "equation";
      spTreeParts.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${shapeId++}" name="${isTxBox ? "TextBox" : "Shape"} ${shapeId}"/><p:cNvSpPr${isTxBox ? ' txBox="1"' : ""}/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${rotAttr}${flipHAttr}${flipVAttr}><a:off x="${offX}" y="${offY}"/><a:ext cx="${extCx}" cy="${extCy}"/></a:xfrm><a:prstGeom prst="${geom.prst}">${geom.avLst ?? "<a:avLst/>"}</a:prstGeom>${fillXml}${lnXml}</p:spPr>${txBodyXml}</p:sp>`
      );
    }

    // Connectors / arrows
    for (const edge of slide.edges) {
      const pts = resolveEdgeEndpoints(edge, nodesById);
      const x1 = mapX(pts.source.x);
      const y1 = mapY(pts.source.y);
      const x2 = mapX(pts.target.x);
      const y2 = mapY(pts.target.y);
      const minX = Math.min(x1, x2);
      const minY = Math.min(y1, y2);
      const cx = Math.abs(x2 - x1);
      const cy = Math.abs(y2 - y1);
      const flipH = x2 < x1 ? ' flipH="1"' : "";
      const flipV = y2 < y1 ? ' flipV="1"' : "";
      const head = arrowTypeToOoxml(edge.startArrowType);
      const tail = arrowTypeToOoxml(edge.endArrowType);
      const headXml = head ? `<a:headEnd type="${head}"/>` : "";
      const tailXml = tail ? `<a:tailEnd type="${tail}"/>` : "";
      const wEmu = Math.max(9525, Math.round((edge.strokeWidth || 1.5) * emuPerPx));
      spTreeParts.push(
        `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${shapeId++}" name="Connector ${shapeId}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm${flipH}${flipV}><a:off x="${minX}" y="${minY}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${wEmu}">${solidFillXml(edge.strokeColor || "#374151")}${dashXml(edge.strokeStyle)}${headXml}${tailXml}</a:ln></p:spPr></p:cxnSp>`
      );
    }

    // Optional speaker notes slide
    if (slide.speakerNotes) {
      const notesRelId = `rId${relSeq++}`;
      slideRels.push(
        `<Relationship Id="${notesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`
      );
      const noteParas = slide.speakerNotes
        .split("\n")
        .map((ln) => `<a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${escXml(ln)}</a:t></a:r></a:p>`)
        .join("");
      zip.file(
        `ppt/notesSlides/notesSlide${slideNum}.xml`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${noteParas}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`
      );
      zip.file(
        `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>
</Relationships>`
      );
      slideContentTypes.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
      );
    }

    const bgFillXml = slide.bgNode ? shapeFillXml(slide.bgNode) : solidFillXml(slide.bgColor);
    zip.file(
      `ppt/slides/slide${slideNum}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr>${bgFillXml}<a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${spTreeParts.join("\n      ")}
    </p:spTree>
  </p:cSld>
</p:sld>`
    );

    zip.file(
      `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels.join("\n  ")}
</Relationships>`
    );

    const presRelId = `rId${slideNum + 1}`;
    presRels.push(
      `<Relationship Id="${presRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`
    );
    presSlideIds.push(`<p:sldId id="${255 + slideNum}" r:id="${presRelId}"/>`);
    slideContentTypes.push(
      `<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    );
  }

  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${presSlideIds.join("")}</p:sldIdLst>
  <p:sldSz cx="${slideCx}" cy="${slideCy}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`
  );

  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join("\n  ")}
</Relationships>`
  );

  const mediaDefaults: string[] = [];
  for (const ext of mediaExtsUsed) {
    const mime =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "gif"
        ? "image/gif"
        : ext === "webp"
        ? "image/webp"
        : "image/png";
    mediaDefaults.push(`<Default Extension="${ext}" ContentType="${mime}"/>`);
  }

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${mediaDefaults.join("\n  ")}
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideContentTypes.join("\n  ")}
</Types>`
  );

  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}
