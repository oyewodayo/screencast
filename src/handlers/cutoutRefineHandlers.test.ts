import { describe, expect, it } from "vitest";
import { applyCutoutRefineStroke, hasImageTransparency } from "./cutoutRefineHandlers";

function makeSolid(w: number, h: number, r: number, g: number, b: number, a: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

describe("cutoutRefineHandlers", () => {
  it("restores accidentally erased subject pixels with exact original RGB and full alpha", () => {
    const w = 64;
    const h = 64;
    const original = makeSolid(w, h, 42, 96, 180, 255);
    const cutout = makeSolid(w, h, 0, 0, 0, 0); // completely erased region

    const changed = applyCutoutRefineStroke(
      cutout,
      original,
      w,
      h,
      [
        { x: 20, y: 32 },
        { x: 44, y: 32 },
      ],
      { mode: "restore", radius: 10, hardness: 0.7, edgeAware: true }
    );

    expect(changed).toBe(true);
    const center = (32 * w + 32) * 4;
    expect(cutout[center]).toBe(42);
    expect(cutout[center + 1]).toBe(96);
    expect(cutout[center + 2]).toBe(180);
    expect(cutout[center + 3]).toBe(255);
    // Untouched corner stays transparent
    expect(cutout[3]).toBe(0);
  });

  it("erases leftover background cleanly to alpha 0", () => {
    const w = 64;
    const h = 64;
    const original = makeSolid(w, h, 220, 220, 210, 255);
    const cutout = new Uint8ClampedArray(original);

    const changed = applyCutoutRefineStroke(
      cutout,
      original,
      w,
      h,
      [{ x: 32, y: 32 }],
      { mode: "erase", radius: 12, hardness: 0.8, edgeAware: false }
    );

    expect(changed).toBe(true);
    const center = (32 * w + 32) * 4;
    expect(cutout[center + 3]).toBe(0);
    // Distant corner stays opaque
    expect(cutout[3]).toBe(255);
  });

  it("Smart Edge Snap protects contrasting background near outer brush edge", () => {
    const w = 64;
    const h = 64;
    // Left half: dark jacket (20, 25, 35). Right half (x >= 32): bright wall (240, 240, 235).
    const original = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x < 32) {
          original[idx] = 20;
          original[idx + 1] = 25;
          original[idx + 2] = 35;
        } else {
          original[idx] = 240;
          original[idx + 1] = 240;
          original[idx + 2] = 235;
        }
        original[idx + 3] = 255;
      }
    }

    const cutoutSnap = makeSolid(w, h, 0, 0, 0, 0);
    const cutoutPlain = makeSolid(w, h, 0, 0, 0, 0);

    // Paint inside the dark jacket at x=24 with radius=16 (outer feather crosses x=32 wall boundary!)
    applyCutoutRefineStroke(cutoutSnap, original, w, h, [{ x: 24, y: 32 }], {
      mode: "restore",
      radius: 16,
      hardness: 0.5,
      edgeAware: true,
    });
    applyCutoutRefineStroke(cutoutPlain, original, w, h, [{ x: 24, y: 32 }], {
      mode: "restore",
      radius: 16,
      hardness: 0.5,
      edgeAware: false,
    });

    // Jacket interior (x=24) restored fully in both
    expect(cutoutSnap[(32 * w + 24) * 4 + 3]).toBe(255);
    // Wall pixel at x=35 (11px from center, inside outer feather) should have far less bleed with Smart Edge Snap
    const wallSnapAlpha = cutoutSnap[(32 * w + 35) * 4 + 3];
    const wallPlainAlpha = cutoutPlain[(32 * w + 35) * 4 + 3];
    expect(wallSnapAlpha).toBeLessThan(wallPlainAlpha * 0.25);
  });

  it("detects transparency accurately", () => {
    const opaque = makeSolid(32, 32, 100, 100, 100, 255);
    expect(hasImageTransparency(opaque)).toBe(false);
    const cutout = makeSolid(32, 32, 100, 100, 100, 255);
    cutout[3] = 0;
    expect(hasImageTransparency(cutout)).toBe(true);
  });
});
