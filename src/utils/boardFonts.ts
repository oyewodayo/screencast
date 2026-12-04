// utils/boardFonts.ts
//
// Font-family catalog for Design Studio (BoardText): shares all 31 self-hosted modern webfonts
// bundled in components/whiteboard/whiteboardFonts.css (zero extra bundle size) plus classic OS
// fallbacks. Preserves the exact CSS font-family `value` strings of every earlier board font so
// existing saved designs render identically.
import { WHITEBOARD_FONT_OPTIONS } from "./whiteboardFonts";

export type BoardFontGroup =
  | "Modern Sans"
  | "Editorial Serif"
  | "Display"
  | "Mono & Code"
  | "Handwriting"
  | "Classic";

export interface BoardFontOption {
  id: string;
  label: string;
  value: string;
  group: BoardFontGroup;
  custom?: boolean;
}

const CLASSIC_FALLBACKS: BoardFontOption[] = [
  { id: "system", label: "System UI", value: "system-ui, sans-serif", group: "Classic" },
  { id: "helvetica", label: "Helvetica", value: "'Helvetica Neue', Helvetica, Arial, sans-serif", group: "Classic" },
  { id: "arial", label: "Arial", value: "Arial, Helvetica, sans-serif", group: "Classic" },
  { id: "verdana", label: "Verdana", value: "Verdana, Geneva, sans-serif", group: "Classic" },
  { id: "trebuchet", label: "Trebuchet MS", value: "'Trebuchet MS', sans-serif", group: "Classic" },
  { id: "georgia", label: "Georgia", value: "Georgia, 'Times New Roman', serif", group: "Classic" },
  { id: "times", label: "Times New Roman", value: "'Times New Roman', Times, serif", group: "Classic" },
  { id: "palatino", label: "Palatino", value: "'Palatino Linotype', Palatino, serif", group: "Classic" },
  { id: "courier", label: "Courier New", value: "'Courier New', Courier, monospace", group: "Classic" },
  { id: "consolas", label: "Consolas", value: "Consolas, 'Courier New', monospace", group: "Classic" },
  { id: "impact", label: "Impact", value: "Impact, 'Arial Narrow', sans-serif", group: "Classic" },
  { id: "comic-sans", label: "Comic Sans", value: "'Comic Sans MS', 'Comic Sans', cursive", group: "Classic" },
];

const BUNDLED_WEB_FONTS: BoardFontOption[] = WHITEBOARD_FONT_OPTIONS.filter((f) => Boolean(f.webFontFamily)).map((f) => ({
  id: f.label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  label: f.label,
  value: f.value,
  group: f.category as BoardFontGroup,
  custom: true,
}));

export const BOARD_FONT_OPTIONS: BoardFontOption[] = [...BUNDLED_WEB_FONTS, ...CLASSIC_FALLBACKS];

export const BOARD_FONT_GROUPS: BoardFontGroup[] = [
  "Modern Sans",
  "Editorial Serif",
  "Display",
  "Mono & Code",
  "Handwriting",
  "Classic",
];

// A saved font-family string that doesn't match any option's `value` exactly still gets a clean label.
export function boardFontLabel(value: string): string {
  const exact = BOARD_FONT_OPTIONS.find((option) => option.value === value);
  if (exact) return exact.label;
  const primary = value.split(",")[0]?.trim().replace(/^['"]|['"]$/g, "");
  return primary || value;
}

const CUSTOM_FONT_FAMILIES = BOARD_FONT_OPTIONS.filter((option) => option.custom).map((option) => option.label);

// Forces bundled webfonts to load before Canvas2D paints or exports text.
export function preloadBoardFonts(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
  const loads = CUSTOM_FONT_FAMILIES.flatMap((family) => [
    document.fonts.load(`400 16px "${family}"`).catch(() => []),
    document.fonts.load(`700 16px "${family}"`).catch(() => []),
  ]);
  return Promise.all(loads).then(() => undefined);
}
