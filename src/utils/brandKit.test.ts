import { describe, expect, it } from "vitest";
import {
  BRAND_FONT_CHOICES,
  brandFontToCaptionFont,
  brandFontToDocStack,
  brandFontToTitleFontId,
  brandFontToWhiteboardStack,
  brandPaletteSwatches,
  buildBrandCaptionPatch,
  buildBrandLetterheadDesign,
  buildBrandLogoOverlayRect,
  buildBrandStudioScreenStyle,
  contrastTextForHex,
  DEFAULT_BRAND_KIT,
  hasBrandKitConfigured,
  normalizeBrandKit,
} from "./brandKit";

describe("Global Brand Kit utilities", () => {
  it("maps every curated font family cleanly across all four workspaces", () => {
    for (const font of BRAND_FONT_CHOICES) {
      expect(brandFontToTitleFontId(font.family)).toBeTruthy();
      expect(brandFontToWhiteboardStack(font.family)).toContain(font.family);
      expect(brandFontToDocStack(font.family)).toContain(font.family);
      expect(brandFontToCaptionFont(font.family)).toBeTruthy();
    }
  });

  it("positions watermark overlay safely in every corner preserving logo aspect", () => {
    for (const pos of ["top-left", "top-right", "bottom-left", "bottom-right"] as const) {
      const rect = buildBrandLogoOverlayRect(
        { ...DEFAULT_BRAND_KIT, watermarkPosition: pos, watermarkSize: 0.1, logoAspect: 2 },
        16 / 9
      );
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(1);
      expect(rect.y + rect.height).toBeLessThanOrEqual(1);
    }
  });

  it("builds valid Studio Polish, Caption, and Docs Letterhead payloads", () => {
    const kit = normalizeBrandKit({
      name: "Briefcast Studio",
      tagline: "Ship faster",
      website: "briefcast.app",
      primaryColor: "#4F46E5",
      secondaryColor: "#0F172A",
      accentColor: "#38BDF8",
      headingFont: "Playfair Display",
      captionPreset: "card",
      captionPosition: "top",
      captionUppercase: true,
    });

    const screen = buildBrandStudioScreenStyle(kit);
    expect(screen.background).toEqual({
      kind: "custom-gradient",
      from: "#4F46E5",
      to: "#0F172A",
      angle: 135,
    });
    expect(screen.radius).toBeGreaterThan(0);
    expect(screen.radius).toBeLessThanOrEqual(0.1);

    const captions = buildBrandCaptionPatch(kit);
    expect(captions).toEqual({
      preset: "card",
      emphasisColor: "#38BDF8",
      position: "top",
      uppercase: true,
    });

    const letterhead = buildBrandLetterheadDesign(kit, "data:image/png;base64,AAA");
    expect(letterhead.company).toBe("Briefcast Studio");
    expect(letterhead.color).toBe("#4F46E5");
    expect(letterhead.font).toBe("serif");
    expect(letterhead.logo).toBe("data:image/png;base64,AAA");
  });

  it("deduplicates palette swatches and computes accessible contrast text", () => {
    const kit = normalizeBrandKit({
      primaryColor: "#FFFFFF",
      secondaryColor: "#000000",
      accentColor: "#ffffff",
    });
    const swatches = brandPaletteSwatches(kit);
    expect(swatches.filter((s) => s.color.toLowerCase() === "#ffffff")).toHaveLength(1);
    expect(contrastTextForHex("#FFFFFF")).toBe("#0F172A");
    expect(contrastTextForHex("#0F172A")).toBe("#FFFFFF");
    expect(hasBrandKitConfigured(DEFAULT_BRAND_KIT)).toBe(false);
    expect(hasBrandKitConfigured(kit)).toBe(true);
  });
});
