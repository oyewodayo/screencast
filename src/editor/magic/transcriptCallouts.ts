// src/editor/magic/transcriptCallouts.ts
//
// 100% offline local "Magic Callouts & Kinetic Stats" analyzer.
// Reads the video's Whisper CaptionLine[] timeline and spots high-retention moments:
//   - Numeric / metric statements ("3x faster", "97%", "$10k", "60fps", "100+") -> Stat Card
//   - Ordered steps / list points ("First...", "Step 2...", "Finally...")       -> Step Badge
//   - Key takeaway / emphasis lines ("pro tip", "the secret", "remember")       -> Callout Pill
// Converts each moment into a validated `overlay.createCustomScene` EditorCommand so every
// callout renders as a transparent, editable, spring-animated StageScene with full Ctrl+Z undo.

import type { CaptionLine } from "../../utils/captions";
import type { EditorCommandOf } from "../editorCommands";

export type MagicCalloutKind = "stat" | "step" | "quote";

export interface MagicCalloutSuggestion {
  id: string;
  kind: MagicCalloutKind;
  startTime: number;
  endTime: number;
  headline: string;
  sublabel: string;
  sourceLine: string;
}

export interface BrandAccentOptions {
  primaryColor?: string;
  accentColor?: string;
}

const STAT_RE =
  /(?:\$\s?\d[\d,.]*\s?[kmbKMB]?|\b\d+(?:\.\d+)?\s?(?:%|x|×|fps|ms|sec|secs|seconds|min|mins|hours|k|m|b|\+)\b)/i;

const STEP_RE =
  /^\s*(?:(?:step|tip|part|point|rule|number)\s*#?\s*(\d+|one|two|three|four|five|six)|(first|firstly|second|secondly|third|thirdly|fourth|finally|lastly)\b)/i;

const EMPHASIS_RE =
  /\b(?:the\s+key|most\s+important|important|remember|pro\s+tip|the\s+secret|here'?s\s+(?:how|why)|game\s+changer|notice\s+that|never\s+forget|best\s+part)\b/i;

function lineText(line: CaptionLine): string {
  return line.words
    .map((w) => w.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanSnippet(text: string, maxLen = 46): string {
  const clean = text.replace(/^[,.\-:;!?]+\s*/, "").trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen).replace(/\s+\S*$/, "");
  return `${cut || clean.slice(0, maxLen)}…`;
}

function normalizeStepBadge(match: RegExpMatchArray): string {
  const raw = (match[1] ?? match[2] ?? "").toLowerCase();
  const map: Record<string, string> = {
    one: "STEP 01",
    first: "STEP 01",
    firstly: "STEP 01",
    two: "STEP 02",
    second: "STEP 02",
    secondly: "STEP 02",
    three: "STEP 03",
    third: "STEP 03",
    thirdly: "STEP 03",
    four: "STEP 04",
    fourth: "STEP 04",
    five: "STEP 05",
    six: "STEP 06",
    finally: "TAKEAWAY",
    lastly: "TAKEAWAY",
  };
  if (map[raw]) return map[raw];
  const n = parseInt(raw, 10);
  if (Number.isFinite(n) && n > 0) return `STEP ${String(n).padStart(2, "0")}`;
  return "KEY STEP";
}

/**
 * Extracts up to `maxCount` well-spaced, high-retention kinetic callout suggestions from
 * Whisper caption lines (minimum 3.5s gap between callouts).
 */
export function extractMagicCallouts(
  lines: CaptionLine[],
  options?: { maxCount?: number; minGapSec?: number }
): MagicCalloutSuggestion[] {
  const maxCount = options?.maxCount ?? 8;
  const minGapSec = options?.minGapSec ?? 3.5;

  const candidates: MagicCalloutSuggestion[] = [];
  let seq = 0;

  for (const line of lines) {
    const text = lineText(line);
    if (text.length < 6) continue;
    const startTime = Math.max(0, line.start);
    const endTime = Math.max(startTime + 2.2, line.end + 0.4);

    // 1. Metric / Stat moment (highest visual impact)
    const statMatch = text.match(STAT_RE);
    if (statMatch) {
      const metric = statMatch[0].replace(/\s+/g, "").toUpperCase();
      candidates.push({
        id: `callout_${++seq}`,
        kind: "stat",
        startTime,
        endTime,
        headline: metric,
        sublabel: cleanSnippet(text, 44),
        sourceLine: text,
      });
      continue;
    }

    // 2. Step / Ordered list point
    const stepMatch = text.match(STEP_RE);
    if (stepMatch) {
      const badge = normalizeStepBadge(stepMatch);
      const rest = text.slice(stepMatch[0].length).replace(/^[\s,.:;-]+/, "").trim();
      candidates.push({
        id: `callout_${++seq}`,
        kind: "step",
        startTime,
        endTime,
        headline: badge,
        sublabel: cleanSnippet(rest || text, 48),
        sourceLine: text,
      });
      continue;
    }

    // 3. Key takeaway / emphasis line
    if (EMPHASIS_RE.test(text)) {
      candidates.push({
        id: `callout_${++seq}`,
        kind: "quote",
        startTime,
        endTime,
        headline: "KEY POINT",
        sublabel: cleanSnippet(text, 52),
        sourceLine: text,
      });
    }
  }

  // Filter for clean non-overlapping temporal spacing.
  const picked: MagicCalloutSuggestion[] = [];
  let lastStart = -Infinity;
  for (const c of candidates) {
    if (picked.length >= maxCount) break;
    if (c.startTime - lastStart < minGapSec) continue;
    picked.push(c);
    lastStart = c.startTime;
  }
  return picked;
}

/**
 * Converts a MagicCalloutSuggestion into an `overlay.createCustomScene` EditorCommand
 * styled with the channel's Brand Kit colors (transparent overlay StageScene).
 */
export function calloutToCustomSceneCommand(
  callout: MagicCalloutSuggestion,
  brand?: BrandAccentOptions
): EditorCommandOf<"overlay.createCustomScene"> {
  const accent = brand?.accentColor || "#38bdf8";
  const primary = brand?.primaryColor || "#0f172a";
  const hold = Math.max(2.0, Math.min(4.2, callout.endTime - callout.startTime));

  if (callout.kind === "stat") {
    return {
      type: "overlay.createCustomScene",
      spec: {
        name: `Stat · ${callout.headline}`,
        startTime: callout.startTime,
        background: null,
        elements: [
          {
            id: "card",
            kind: "shape",
            x: 0.66,
            y: 0.1,
            width: 0.29,
            height: 0.22,
            backgroundColor: primary,
            cornerStyle: "rounded",
          },
          {
            id: "metric",
            kind: "text",
            text: callout.headline,
            x: 0.68,
            y: 0.125,
            width: 0.25,
            height: 0.095,
            color: accent,
            fontSize: 54,
          },
          {
            id: "caption",
            kind: "text",
            text: callout.sublabel,
            x: 0.68,
            y: 0.225,
            width: 0.25,
            height: 0.075,
            color: "#f8fafc",
            fontSize: 22,
          },
        ],
        beats: [{ hold, revealIds: ["card", "metric", "caption"] }],
      },
    };
  }

  if (callout.kind === "step") {
    return {
      type: "overlay.createCustomScene",
      spec: {
        name: `${callout.headline} · ${callout.sublabel.slice(0, 22)}`,
        startTime: callout.startTime,
        background: null,
        elements: [
          {
            id: "panel",
            kind: "shape",
            x: 0.05,
            y: 0.76,
            width: 0.46,
            height: 0.145,
            backgroundColor: primary,
            cornerStyle: "rounded",
          },
          {
            id: "pill",
            kind: "shape",
            x: 0.068,
            y: 0.782,
            width: 0.115,
            height: 0.042,
            backgroundColor: accent,
            cornerStyle: "pill",
          },
          {
            id: "badge",
            kind: "text",
            text: callout.headline,
            x: 0.074,
            y: 0.786,
            width: 0.105,
            height: 0.036,
            color: "#09090b",
            fontSize: 18,
          },
          {
            id: "title",
            kind: "text",
            text: callout.sublabel,
            x: 0.068,
            y: 0.832,
            width: 0.425,
            height: 0.058,
            color: "#f8fafc",
            fontSize: 28,
          },
        ],
        beats: [{ hold, revealIds: ["panel", "pill", "badge", "title"] }],
      },
    };
  }

  // Kinetic Callout Pill ("quote")
  return {
    type: "overlay.createCustomScene",
    spec: {
      name: `Callout · ${callout.sublabel.slice(0, 24)}`,
      startTime: callout.startTime,
      background: null,
      elements: [
        {
          id: "bg",
          kind: "shape",
          x: 0.06,
          y: 0.1,
          width: 0.48,
          height: 0.125,
          backgroundColor: primary,
          cornerStyle: "pill",
        },
        {
          id: "tag",
          kind: "text",
          text: callout.headline,
          x: 0.085,
          y: 0.114,
          width: 0.14,
          height: 0.032,
          color: accent,
          fontSize: 16,
        },
        {
          id: "body",
          kind: "text",
          text: callout.sublabel,
          x: 0.085,
          y: 0.148,
          width: 0.43,
          height: 0.062,
          color: "#ffffff",
          fontSize: 26,
        },
      ],
      beats: [{ hold, revealIds: ["bg", "tag", "body"] }],
    },
  };
}
