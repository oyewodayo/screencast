import type { CaptionSettings, CaptionStylePreset } from "./videoEditTypes";
import type { LetterheadDesign } from "./letterheadSources";
import type { ScreenStyle } from "./screenStyle";

export type WatermarkPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "center";

export interface BrandKit {
  name: string;
  tagline: string;
  website: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  /** Canonical family name from BRAND_FONT_CHOICES (self-hosted offline across all workspaces). */
  headingFont: string;
  bodyFont: string;
  /** Normalized PNG stored under <app_config_dir>/brand/logo.png so every workspace can load it. */
  logoPath: string | null;
  logoAspect: number;
  watermarkPosition: WatermarkPosition;
  watermarkOpacity: number;
  /** Normalized width fraction of the video/canvas frame (0.05..0.22). */
  watermarkSize: number;
  captionPreset: CaptionStylePreset;
  captionPosition: "bottom" | "middle" | "top";
  captionUppercase: boolean;
}

export const DEFAULT_BRAND_KIT: BrandKit = {
  name: "",
  tagline: "",
  website: "",
  primaryColor: "#2563EB",
  secondaryColor: "#0F172A",
  accentColor: "#F59E0B",
  backgroundColor: "#FFFFFF",
  textColor: "#0F172A",
  headingFont: "Montserrat",
  bodyFont: "Inter",
  logoPath: null,
  logoAspect: 1,
  watermarkPosition: "top-right",
  watermarkOpacity: 0.88,
  watermarkSize: 0.09,
  captionPreset: "pop",
  captionPosition: "bottom",
  captionUppercase: false,
};

export interface BrandFontChoice {
  family: string;
  label: string;
  category: "sans" | "serif" | "display" | "mono";
  titleFontId: string;
  titleFontBoldId: string;
  whiteboardStack: string;
  docStack: string;
  captionFallback: string;
}

/**
 * Curated cross-workspace self-hosted font families. Every family here ships offline in Briefcast
 * and maps cleanly to Video Titles/Stage (`titleFonts.ts`), Whiteboard & Design Studio
 * (`whiteboardFonts.ts` / `boardFonts.ts`), Docs (`docFonts.ts`), and libass Captions.
 */
export const BRAND_FONT_CHOICES: BrandFontChoice[] = [
  {
    family: "Inter",
    label: "Inter",
    category: "sans",
    titleFontId: "inter",
    titleFontBoldId: "inter-bold",
    whiteboardStack: "'Inter', system-ui, -apple-system, sans-serif",
    docStack: '"Inter", Arial, sans-serif',
    captionFallback: "Segoe UI",
  },
  {
    family: "Montserrat",
    label: "Montserrat",
    category: "sans",
    titleFontId: "montserrat",
    titleFontBoldId: "montserrat",
    whiteboardStack: "'Montserrat', system-ui, sans-serif",
    docStack: '"Montserrat", Arial, sans-serif',
    captionFallback: "Arial",
  },
  {
    family: "Poppins",
    label: "Poppins",
    category: "sans",
    titleFontId: "poppins",
    titleFontBoldId: "poppins",
    whiteboardStack: "'Poppins', system-ui, sans-serif",
    docStack: '"Poppins", Arial, sans-serif',
    captionFallback: "Segoe UI",
  },
  {
    family: "IBM Plex Sans",
    label: "IBM Plex Sans",
    category: "sans",
    titleFontId: "inter",
    titleFontBoldId: "inter-bold",
    whiteboardStack: "'IBM Plex Sans', system-ui, sans-serif",
    docStack: '"IBM Plex Sans", Arial, sans-serif',
    captionFallback: "Segoe UI",
  },
  {
    family: "Source Sans 3",
    label: "Source Sans 3",
    category: "sans",
    titleFontId: "inter",
    titleFontBoldId: "inter-bold",
    whiteboardStack: "'Source Sans 3', system-ui, sans-serif",
    docStack: '"Source Sans 3", Arial, sans-serif',
    captionFallback: "Segoe UI",
  },
  {
    family: "Fira Sans",
    label: "Fira Sans",
    category: "sans",
    titleFontId: "inter",
    titleFontBoldId: "inter-bold",
    whiteboardStack: "'Fira Sans', system-ui, sans-serif",
    docStack: '"Fira Sans", Arial, sans-serif',
    captionFallback: "Segoe UI",
  },
  {
    family: "Playfair Display",
    label: "Playfair Display",
    category: "serif",
    titleFontId: "playfair",
    titleFontBoldId: "playfair",
    whiteboardStack: "'Playfair Display', Georgia, serif",
    docStack: '"Playfair Display", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "DM Serif Display",
    label: "DM Serif Display",
    category: "serif",
    titleFontId: "dm-serif",
    titleFontBoldId: "dm-serif",
    whiteboardStack: "'DM Serif Display', Georgia, serif",
    docStack: '"DM Serif Display", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "Source Serif 4",
    label: "Source Serif 4",
    category: "serif",
    titleFontId: "playfair",
    titleFontBoldId: "playfair",
    whiteboardStack: "'Source Serif 4', Georgia, serif",
    docStack: '"Source Serif 4", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "EB Garamond",
    label: "EB Garamond",
    category: "serif",
    titleFontId: "playfair",
    titleFontBoldId: "playfair",
    whiteboardStack: "'EB Garamond', Georgia, serif",
    docStack: '"EB Garamond", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "Crimson Pro",
    label: "Crimson Pro",
    category: "serif",
    titleFontId: "playfair",
    titleFontBoldId: "playfair",
    whiteboardStack: "'Crimson Pro', Georgia, serif",
    docStack: '"Crimson Pro", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "Literata",
    label: "Literata",
    category: "serif",
    titleFontId: "playfair",
    titleFontBoldId: "playfair",
    whiteboardStack: "'Literata', Georgia, serif",
    docStack: '"Literata", Georgia, serif',
    captionFallback: "Georgia",
  },
  {
    family: "Bebas Neue",
    label: "Bebas Neue",
    category: "display",
    titleFontId: "bebas",
    titleFontBoldId: "bebas",
    whiteboardStack: "'Bebas Neue', Impact, sans-serif",
    docStack: '"Bebas Neue", Impact, sans-serif',
    captionFallback: "Impact",
  },
  {
    family: "Oswald",
    label: "Oswald",
    category: "display",
    titleFontId: "oswald",
    titleFontBoldId: "oswald",
    whiteboardStack: "'Oswald', Arial, sans-serif",
    docStack: '"Oswald", Arial, sans-serif',
    captionFallback: "Impact",
  },
  {
    family: "JetBrains Mono",
    label: "JetBrains Mono",
    category: "mono",
    titleFontId: "jetbrains-mono",
    titleFontBoldId: "jetbrains-mono",
    whiteboardStack: "'JetBrains Mono', ui-monospace, monospace",
    docStack: '"JetBrains Mono", "Courier New", monospace',
    captionFallback: "Courier New",
  },
];

export interface BrandKitStarterPreset {
  id: string;
  label: string;
  patch: Partial<BrandKit>;
}

export const BRAND_KIT_PRESETS: BrandKitStarterPreset[] = [
  {
    id: "studio-indigo",
    label: "Studio Indigo",
    patch: {
      primaryColor: "#4F46E5",
      secondaryColor: "#0F172A",
      accentColor: "#38BDF8",
      backgroundColor: "#FFFFFF",
      textColor: "#0F172A",
      headingFont: "Montserrat",
      bodyFont: "Inter",
      captionPreset: "pop",
    },
  },
  {
    id: "editorial-ink",
    label: "Editorial Ink",
    patch: {
      primaryColor: "#1E293B",
      secondaryColor: "#7C2D12",
      accentColor: "#D97706",
      backgroundColor: "#FAF7F2",
      textColor: "#1C1917",
      headingFont: "Playfair Display",
      bodyFont: "Source Serif 4",
      captionPreset: "clean",
    },
  },
  {
    id: "emerald-tech",
    label: "Emerald Tech",
    patch: {
      primaryColor: "#059669",
      secondaryColor: "#064E3B",
      accentColor: "#34D399",
      backgroundColor: "#F8FAFC",
      textColor: "#0F172A",
      headingFont: "Poppins",
      bodyFont: "IBM Plex Sans",
      captionPreset: "card",
    },
  },
  {
    id: "creator-coral",
    label: "Creator Coral",
    patch: {
      primaryColor: "#E11D48",
      secondaryColor: "#3B0764",
      accentColor: "#FB923C",
      backgroundColor: "#FFFBF7",
      textColor: "#18181B",
      headingFont: "Bebas Neue",
      bodyFont: "Inter",
      captionPreset: "highlight",
    },
  },
  {
    id: "midnight-gold",
    label: "Midnight Gold",
    patch: {
      primaryColor: "#1D4ED8",
      secondaryColor: "#090D1F",
      accentColor: "#EAB308",
      backgroundColor: "#0F172A",
      textColor: "#F8FAFC",
      headingFont: "DM Serif Display",
      bodyFont: "Inter",
      captionPreset: "neon",
    },
  },
  {
    id: "minimal-mono",
    label: "Minimal Mono",
    patch: {
      primaryColor: "#18181B",
      secondaryColor: "#3F3F46",
      accentColor: "#2563EB",
      backgroundColor: "#FFFFFF",
      textColor: "#18181B",
      headingFont: "JetBrains Mono",
      bodyFont: "IBM Plex Sans",
      captionPreset: "outline",
    },
  },
];

export function normalizeBrandKit(raw?: Partial<BrandKit> | null): BrandKit {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_BRAND_KIT };
  return {
    ...DEFAULT_BRAND_KIT,
    ...raw,
    logoAspect: typeof raw.logoAspect === "number" && raw.logoAspect > 0.05 && raw.logoAspect < 20 ? raw.logoAspect : 1,
    watermarkOpacity:
      typeof raw.watermarkOpacity === "number"
        ? Math.min(1, Math.max(0.1, raw.watermarkOpacity))
        : DEFAULT_BRAND_KIT.watermarkOpacity,
    watermarkSize:
      typeof raw.watermarkSize === "number"
        ? Math.min(0.3, Math.max(0.04, raw.watermarkSize))
        : DEFAULT_BRAND_KIT.watermarkSize,
  };
}

function findFontChoice(family: string): BrandFontChoice {
  return (
    BRAND_FONT_CHOICES.find((f) => f.family.toLowerCase() === (family || "").toLowerCase()) ??
    BRAND_FONT_CHOICES[0]
  );
}

export function brandFontToTitleFontId(family: string, bold = false): string {
  const f = findFontChoice(family);
  return bold ? f.titleFontBoldId : f.titleFontId;
}

export function brandFontToWhiteboardStack(family: string): string {
  return findFontChoice(family).whiteboardStack;
}

export function brandFontToDocStack(family: string): string {
  return findFontChoice(family).docStack;
}

export function brandFontToCaptionFont(family: string): string {
  return findFontChoice(family).captionFallback;
}

export function isBrandFontSerif(family: string): boolean {
  return findFontChoice(family).category === "serif";
}

/** Deduplicated brand color swatches for pickers across Video, Whiteboard, Design Studio & Docs. */
export function brandPaletteSwatches(kit: BrandKit): { label: string; color: string }[] {
  const entries = [
    { label: "Brand Primary", color: kit.primaryColor },
    { label: "Brand Accent", color: kit.accentColor },
    { label: "Brand Secondary", color: kit.secondaryColor },
    { label: "Brand Surface", color: kit.backgroundColor },
    { label: "Brand Text", color: kit.textColor },
  ];
  const seen = new Set<string>();
  return entries.filter((e) => {
    const key = (e.color || "").trim().toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function brandGradient(kit: BrandKit): { from: string; to: string; angle: number } {
  return {
    from: kit.primaryColor,
    to: kit.secondaryColor,
    angle: 135,
  };
}

/** Normalized 0..1 overlay rectangle for stamping the Brand Kit logo onto a video/stage frame. */
export function buildBrandLogoOverlayRect(
  kit: BrandKit,
  frameAspect = 16 / 9
): { x: number; y: number; width: number; height: number } {
  const width = Math.min(0.28, Math.max(0.05, kit.watermarkSize));
  const aspect = kit.logoAspect > 0 ? kit.logoAspect : 1;
  // Convert normalized width -> normalized height accounting for frame aspect ratio.
  const height = Math.min(0.28, Math.max(0.03, (width * frameAspect) / aspect));
  const marginX = 0.03;
  const marginY = 0.04;
  switch (kit.watermarkPosition) {
    case "top-left":
      return { x: marginX, y: marginY, width, height };
    case "bottom-left":
      return { x: marginX, y: Math.max(marginY, 1 - marginY - height), width, height };
    case "bottom-right":
      return {
        x: Math.max(marginX, 1 - marginX - width),
        y: Math.max(marginY, 1 - marginY - height),
        width,
        height,
      };
    case "center":
      return {
        x: Math.max(marginX, (1 - width) / 2),
        y: Math.max(marginY, (1 - height) / 2),
        width,
        height,
      };
    case "top-right":
    default:
      return { x: Math.max(marginX, 1 - marginX - width), y: marginY, width, height };
  }
}

/** Builds a ScreenStyle using the Brand Kit's primary -> secondary gradient for Studio Polish. */
export function buildBrandStudioScreenStyle(kit: BrandKit): ScreenStyle {
  return {
    background: {
      kind: "custom-gradient",
      from: kit.primaryColor,
      to: kit.secondaryColor,
      angle: 135,
    },
    padding: 0.07,
    radius: 0.024,
    shadow: 0.6,
  };
}

/** Builds a CaptionSettings patch matching the Brand Kit's caption look and accent color. */
export function buildBrandCaptionPatch(kit: BrandKit): Partial<CaptionSettings> {
  return {
    preset: kit.captionPreset,
    emphasisColor: kit.accentColor,
    position: kit.captionPosition,
    uppercase: kit.captionUppercase,
  };
}

/** Builds a Docs LetterheadDesign directly from the Global Brand Kit. */
export function buildBrandLetterheadDesign(
  kit: BrandKit,
  logoDataUrl: string | null = null
): LetterheadDesign {
  return {
    style: "modern",
    company: kit.name.trim() || "Your Brand",
    tagline: kit.tagline.trim(),
    address: "",
    contact: kit.website.trim(),
    logo: logoDataUrl,
    logoAspect: kit.logoAspect > 0 ? kit.logoAspect : 1,
    color: kit.primaryColor,
    font: isBrandFontSerif(kit.headingFont) ? "serif" : "sans",
  };
}

/** True when the user has entered any brand identity, logo, or customized colors/fonts. */
export function hasBrandKitConfigured(kit: BrandKit): boolean {
  return Boolean(
    kit.name.trim() ||
      kit.logoPath ||
      kit.primaryColor.toLowerCase() !== DEFAULT_BRAND_KIT.primaryColor.toLowerCase() ||
      kit.accentColor.toLowerCase() !== DEFAULT_BRAND_KIT.accentColor.toLowerCase() ||
      kit.secondaryColor.toLowerCase() !== DEFAULT_BRAND_KIT.secondaryColor.toLowerCase() ||
      kit.headingFont !== DEFAULT_BRAND_KIT.headingFont ||
      kit.bodyFont !== DEFAULT_BRAND_KIT.bodyFont
  );
}

/** Relative luminance check (WCAG) so auto-contrasted text over brand fills stays legible. */
export function isLightHex(hex: string): boolean {
  const clean = (hex || "").replace("#", "").trim();
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.56;
}

export function contrastTextForHex(hex: string): string {
  return isLightHex(hex) ? "#0F172A" : "#FFFFFF";
}
