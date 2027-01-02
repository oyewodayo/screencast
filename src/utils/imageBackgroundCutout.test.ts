import { describe, expect, it } from "vitest";
import { removeImageBackdropRgba } from "./imageBackgroundCutout";
import { DEFAULT_BRAND_KIT, buildBrandLogoOverlayRect, type WatermarkPosition } from "./brandKit";

describe("imageBackgroundCutout & Brand Logo positioning", () => {
  it("removes outer white backdrop while preserving an enclosed white interior ring", () => {
    // 20x20 synthetic logo: white backdrop, dark square ring (x/y in 4..15), white inner square (x/y in 7..12).
    const w = 20;
    const h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inRing = x >= 4 && x <= 15 && y >= 4 && y <= 15;
        const inHole = x >= 7 && x <= 12 && y >= 7 && y <= 12;
        if (inRing && !inHole) {
          rgba[i] = 15;
          rgba[i + 1] = 23;
          rgba[i + 2] = 42;
          rgba[i + 3] = 255;
        } else {
          rgba[i] = 255;
          rgba[i + 1] = 255;
          rgba[i + 2] = 255;
          rgba[i + 3] = 255;
        }
      }
    }

    const outerOnly = removeImageBackdropRgba(rgba, w, h, { tolerance: 30 });
    expect(outerOnly.backdropRgb).toEqual([255, 255, 255]);
    // Outer corner (0,0) must be transparent.
    expect(outerOnly.rgba[3]).toBe(0);
    // Dark logo ring (5,5) must stay opaque.
    expect(outerOnly.rgba[(5 * w + 5) * 4 + 3]).toBe(255);
    // Enclosed white interior (9,9) must stay 100% opaque by default!
    expect(outerOnly.rgba[(9 * w + 9) * 4 + 3]).toBe(255);

    // When removeInterior is true, enclosed white pocket (9,9) is also removed.
    const withInterior = removeImageBackdropRgba(rgba, w, h, { tolerance: 30, removeInterior: true });
    expect(withInterior.rgba[(9 * w + 9) * 4 + 3]).toBe(0);
    expect(withInterior.rgba[(5 * w + 5) * 4 + 3]).toBe(255);
  });

  it("raycasts inward across transparent outer padding to detect and remove a colored card backdrop", () => {
    // 20x20 icon: outer 2px border is fully transparent, then a light-blue card (2..17), then a dark center mark (7..12).
    const w = 20;
    const h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inCard = x >= 2 && x <= 17 && y >= 2 && y <= 17;
        const inMark = x >= 7 && x <= 12 && y >= 7 && y <= 12;
        if (!inCard) {
          rgba[i + 3] = 0;
        } else if (inMark) {
          rgba[i] = 10;
          rgba[i + 1] = 10;
          rgba[i + 2] = 10;
          rgba[i + 3] = 255;
        } else {
          rgba[i] = 210;
          rgba[i + 1] = 230;
          rgba[i + 2] = 250;
          rgba[i + 3] = 255;
        }
      }
    }

    const res = removeImageBackdropRgba(rgba, w, h, { tolerance: 24 });
    // Should detect the light-blue card rim despite transparent outer corners.
    expect(res.backdropRgb[2]).toBeGreaterThan(240);
    // Card pixel (4,4) must now be transparent.
    expect(res.rgba[(4 * w + 4) * 4 + 3]).toBe(0);
    // Dark center mark (9,9) must remain opaque.
    expect(res.rgba[(9 * w + 9) * 4 + 3]).toBe(255);
  });

  it("places brand logo cleanly across all 5 watermark positions", () => {
    const positions: WatermarkPosition[] = ["top-left", "top-right", "bottom-left", "bottom-right", "center"];
    for (const pos of positions) {
      const rect = buildBrandLogoOverlayRect({ ...DEFAULT_BRAND_KIT, watermarkPosition: pos }, 16 / 9);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(1);
      expect(rect.y + rect.height).toBeLessThanOrEqual(1);
    }
    const center = buildBrandLogoOverlayRect({ ...DEFAULT_BRAND_KIT, watermarkPosition: "center" }, 16 / 9);
    expect(center.x + center.width / 2).toBeCloseTo(0.5, 2);
    expect(center.y + center.height / 2).toBeCloseTo(0.5, 2);
  });
});
