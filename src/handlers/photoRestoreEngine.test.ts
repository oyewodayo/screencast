import { describe, expect, it } from "vitest";
import {
  SUN_GLARE_PRESET,
  analyzePhotoForAutoRestore,
  applyOpticalCorrections,
  hasAdvancedOpticalAdjustments,
  hasAnyImageAdjustments,
  removeLightRayInPixels,
} from "./photoRestoreEngine";
import { NEUTRAL_ADJUSTMENTS } from "../utils/imageEditTypes";

function makeSolidImage(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

describe("photoRestoreEngine", () => {
  it("detects neutral vs active optical adjustments accurately", () => {
    expect(hasAnyImageAdjustments(NEUTRAL_ADJUSTMENTS)).toBe(false);
    expect(hasAdvancedOpticalAdjustments(NEUTRAL_ADJUSTMENTS)).toBe(false);

    expect(hasAnyImageAdjustments({ ...NEUTRAL_ADJUSTMENTS, brightness: 1.1 })).toBe(true);
    expect(hasAdvancedOpticalAdjustments({ ...NEUTRAL_ADJUSTMENTS, brightness: 1.1 })).toBe(false);

    expect(hasAdvancedOpticalAdjustments({ ...NEUTRAL_ADJUSTMENTS, dehaze: 35 })).toBe(true);
    expect(hasAnyImageAdjustments(SUN_GLARE_PRESET)).toBe(true);
  });

  it("removeLightRayInPixels suppresses a diagonal additive sunbeam while preserving flanking clean pixels", () => {
    const w = 160;
    const h = 160;
    // Clean dark-suit/portrait baseline with mild texture
    const rgba = makeSolidImage(w, h, 36, 40, 48);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // Subtle texture so local contrast recovery is realistic
        const tex = ((x * 7 + y * 13) % 9) - 4;
        const idx = (y * w + x) * 4;
        let r = 36 + tex;
        let g = 40 + tex;
        let b = 48 + tex;

        // Add a diagonal sun ray from (135, 25) to (25, 135) (x + y ~= 160)
        const distToRay = Math.abs(x + y - 160) / Math.SQRT2;
        if (distToRay < 18) {
          const veil = 110 * Math.exp(-(distToRay * distToRay) / (2 * 6.5 * 6.5));
          r = Math.min(255, Math.round(r + veil));
          g = Math.min(255, Math.round(g + veil * 0.98));
          b = Math.min(255, Math.round(b + veil * 0.92));
        }
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
      }
    }

    const beforeCenterIdx = (80 * w + 80) * 4;
    const beforeCenterLuma = rgba[beforeCenterIdx];
    const farCleanIdx = (12 * w + 12) * 4;
    const beforeCleanR = rgba[farCleanIdx];
    const beforeCleanG = rgba[farCleanIdx + 1];
    const beforeCleanB = rgba[farCleanIdx + 2];

    expect(beforeCenterLuma).toBeGreaterThan(120);

    const changed = removeLightRayInPixels(
      rgba,
      w,
      h,
      [
        { x: 135, y: 25, pressure: 0.5 },
        { x: 80, y: 80, pressure: 0.5 },
        { x: 25, y: 135, pressure: 0.5 },
      ],
      24,
      0.9
    );

    expect(changed).toBe(true);
    const afterCenterLuma = rgba[beforeCenterIdx];
    // The bright additive ray at the center must be substantially removed back toward the dark baseline
    expect(afterCenterLuma).toBeLessThan(beforeCenterLuma - 45);
    // Pixels well outside the brush stroke must remain completely untouched
    expect(rgba[farCleanIdx]).toBe(beforeCleanR);
    expect(rgba[farCleanIdx + 1]).toBe(beforeCleanG);
    expect(rgba[farCleanIdx + 2]).toBe(beforeCleanB);
  });

  it("applyOpticalCorrections lowers lifted hazy blacks with dehaze and recovers highlights / lifts shadows", () => {
    const w = 64;
    const h = 64;
    // Left half = hazy lifted shadows (rgb 75,75,75); right half = bright highlights (rgb 240,240,240)
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const v = x < 32 ? 75 : 240;
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = v;
        rgba[idx + 3] = 255;
      }
    }

    // Dehaze should pull down lifted dark veil
    const dehazeCopy = new Uint8ClampedArray(rgba);
    applyOpticalCorrections(dehazeCopy, w, h, { ...NEUTRAL_ADJUSTMENTS, dehaze: 65 });
    expect(dehazeCopy[(32 * w + 10) * 4]).toBeLessThan(70);

    // Negative highlights should darken the bright region far more than the dark region
    const hlCopy = new Uint8ClampedArray(rgba);
    applyOpticalCorrections(hlCopy, w, h, { ...NEUTRAL_ADJUSTMENTS, highlights: -70 });
    const brightDrop = 240 - hlCopy[(32 * w + 50) * 4];
    const darkDrop = Math.abs(75 - hlCopy[(32 * w + 10) * 4]);
    expect(brightDrop).toBeGreaterThan(15);
    expect(brightDrop).toBeGreaterThan(darkDrop * 2);

    // Positive shadows should lift the dark region without blowing out the bright region
    const shCopy = new Uint8ClampedArray(rgba);
    applyOpticalCorrections(shCopy, w, h, { ...NEUTRAL_ADJUSTMENTS, shadows: 70 });
    expect(shCopy[(32 * w + 10) * 4]).toBeGreaterThan(85);
    expect(shCopy[(32 * w + 50) * 4]).toBeLessThanOrEqual(245);
  });

  it("applyOpticalCorrections warmth shifts R up and B down, while clarity/sharpen increase edge contrast", () => {
    const w = 48;
    const h = 48;
    const warmBuf = makeSolidImage(w, h, 128, 128, 128);
    applyOpticalCorrections(warmBuf, w, h, { ...NEUTRAL_ADJUSTMENTS, warmth: 60 });
    const mid = (24 * w + 24) * 4;
    expect(warmBuf[mid]).toBeGreaterThan(128);
    expect(warmBuf[mid + 2]).toBeLessThan(128);

    // Sharp vertical step edge at x=24 (90 -> 150)
    const edgeBuf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const v = x < 24 ? 90 : 150;
        edgeBuf[idx] = v;
        edgeBuf[idx + 1] = v;
        edgeBuf[idx + 2] = v;
        edgeBuf[idx + 3] = 255;
      }
    }
    applyOpticalCorrections(edgeBuf, w, h, { ...NEUTRAL_ADJUSTMENTS, clarity: 60, sharpen: 80 });
    const leftEdge = edgeBuf[(24 * w + 23) * 4];
    const rightEdge = edgeBuf[(24 * w + 24) * 4];
    expect(rightEdge - leftEdge).toBeGreaterThan(60);
  });

  it("analyzePhotoForAutoRestore recommends strong dehaze and highlight recovery for hazy backlit photos", () => {
    const w = 80;
    const h = 80;
    // Simulate a hazy outdoor backlit photo: lifted dark floor (~62), bright sky (>235), low saturation
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const v = y < 12 ? 242 : 62 + Math.round(((x + y) % 45));
        rgba[idx] = v;
        rgba[idx + 1] = v;
        rgba[idx + 2] = Math.min(255, v + 6);
        rgba[idx + 3] = 255;
      }
    }

    const autoAdj = analyzePhotoForAutoRestore(rgba, w, h);
    expect(autoAdj.dehaze ?? 0).toBeGreaterThanOrEqual(40);
    expect(autoAdj.highlights ?? 0).toBeLessThanOrEqual(-25);
    expect(autoAdj.clarity ?? 0).toBeGreaterThan(0);
    expect(autoAdj.sharpen ?? 0).toBeGreaterThan(0);
  });

  it("removeLightRayInPixels processes a full-photo diagonal stroke on a 2048x1536 image without hanging", () => {
    const w = 2048;
    const h = 1536;
    const rgba = makeSolidImage(w, h, 48, 52, 60);
    // Add bright diagonal flare along x + y ~= 1900
    for (let y = 100; y < 1300; y += 2) {
      const xCenter = 1900 - y;
      for (let dx = -30; dx <= 30; dx++) {
        const x = xCenter + dx;
        if (x < 0 || x >= w) continue;
        const idx = (y * w + x) * 4;
        rgba[idx] = 175;
        rgba[idx + 1] = 178;
        rgba[idx + 2] = 182;
      }
    }

    const t0 = performance.now();
    const changed = removeLightRayInPixels(
      rgba,
      w,
      h,
      [
        { x: 1800, y: 100, pressure: 0.5 },
        { x: 1250, y: 650, pressure: 0.5 },
        { x: 600, y: 1300, pressure: 0.5 },
      ],
      85,
      0.85
    );
    const elapsedMs = performance.now() - t0;

    expect(changed).toBe(true);
    // Proxy-grid pyramid finishes a full 3.1MP diagonal stroke in well under 750ms even under load (was >2500ms)
    expect(elapsedMs).toBeLessThan(750);
  });
});
