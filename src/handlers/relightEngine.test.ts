import { describe, expect, it } from "vitest";
import {
  applyRelightCpu,
  createDefaultRelightLight,
  createDefaultRelightSettings,
  estimateGeometryMap,
  hexToHsb,
  hsbToHex,
  instantiateRelightPreset,
  RELIGHT_PRESETS,
} from "./relightEngine";

function makePortraitTestImage(w: number, h: number): { rgba: Uint8ClampedArray; alpha: Uint8ClampedArray } {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const alpha = new Uint8ClampedArray(w * h);
  const cx = w * 0.5;
  const cy = h * 0.5;
  const rx = w * 0.22;
  const ry = h * 0.3;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const inside = dx * dx + dy * dy <= 1;
      if (inside) {
        // Warm neutral portrait subject
        rgba[idx] = 130;
        rgba[idx + 1] = 104;
        rgba[idx + 2] = 88;
        rgba[idx + 3] = 255;
        alpha[y * w + x] = 255;
      } else {
        // Dim moody studio background
        rgba[idx] = 36;
        rgba[idx + 1] = 34;
        rgba[idx + 2] = 38;
        rgba[idx + 3] = 255;
        alpha[y * w + x] = 0;
      }
    }
  }
  return { rgba, alpha };
}

describe("relightEngine", () => {
  it("estimateGeometryMap creates a valid 3D depth & normal map with foreground separation when subject matte is provided", () => {
    const w = 128;
    const h = 128;
    const { rgba, alpha } = makePortraitTestImage(w, h);
    const geo = estimateGeometryMap(rgba, w, h, alpha);

    expect(geo.hasSubjectMatte).toBe(true);
    expect(geo.width).toBe(w);
    expect(geo.height).toBe(h);

    const centerZ = geo.rgba[(64 * w + 64) * 4 + 3];
    const cornerZ = geo.rgba[(8 * w + 8) * 4 + 3];
    // Subject center must be closer (higher Z) than far background corner
    expect(centerZ).toBeGreaterThan(cornerZ + 80);

    // Left cheek normal should face left (Nx < 0 -> R < 128), right cheek normal should face right (Nx > 0 -> R > 128)
    const leftCheekR = geo.rgba[(64 * w + 46) * 4];
    const rightCheekR = geo.rgba[(64 * w + 82) * 4];
    expect(leftCheekR).toBeLessThan(124);
    expect(rightCheekR).toBeGreaterThan(132);
  });

  it("applyRelightCpu illuminates left cheek green and right cheek orange independently with 3D directional falloff", () => {
    const w = 128;
    const h = 128;
    const { rgba, alpha } = makePortraitTestImage(w, h);
    const geo = estimateGeometryMap(rgba, w, h, alpha);

    const settings = {
      originalLighting: 40,
      depthStrength: 85,
      shadowStrength: 50,
      lights: [
        { ...createDefaultRelightLight(1, 0.14, 0.5), color: "#22e57b", intensity: 85, diffusion: 45, distance: 0.25 },
        { ...createDefaultRelightLight(2, 0.86, 0.5), color: "#ff7e24", intensity: 85, diffusion: 45, distance: 0.25 },
      ],
    };

    applyRelightCpu(rgba, w, h, geo, settings);

    const leftIdx = (64 * w + 44) * 4;
    const rightIdx = (64 * w + 84) * 4;
    // Left cheek should pick up strong green light; right cheek should pick up strong warm orange (R > G > B)
    expect(rgba[leftIdx + 1]).toBeGreaterThan(rgba[leftIdx] + 15);
    expect(rgba[rightIdx]).toBeGreaterThan(rgba[rightIdx + 1] + 15);
    expect(rgba[rightIdx]).toBeGreaterThan(rgba[rightIdx + 2] + 35);
  });

  it("instantiates all studio presets cleanly with unique light IDs", () => {
    const def = createDefaultRelightSettings();
    expect(def.lights.length).toBeGreaterThanOrEqual(2);
    for (const preset of RELIGHT_PRESETS) {
      const inst = instantiateRelightPreset(preset);
      expect(inst.lights.length).toBeGreaterThanOrEqual(2);
      const ids = new Set(inst.lights.map((l) => l.id));
      expect(ids.size).toBe(inst.lights.length);
    }
  });

  it("preserves deep blacks with zero milky fog and round-trips HSB/Hex accurately", () => {
    // HSB <-> Hex round-trip for studio orange #ff8000
    const hsb = hexToHsb("#ff8000");
    expect(hsb.h).toBe(30);
    expect(hsb.s).toBe(100);
    expect(hsb.b).toBe(100);
    expect(hsbToHex(hsb.h, hsb.s, hsb.b)).toBe("#ff8000");

    // Pure black pixel must remain dark (no milky gray fog floor) under studio lights
    const w = 32;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) rgba[i * 4 + 3] = 255;
    const geo = estimateGeometryMap(rgba, w, h);
    applyRelightCpu(rgba, w, h, geo, {
      originalLighting: 60,
      depthStrength: 80,
      shadowStrength: 50,
      lights: [{ ...createDefaultRelightLight(1, 0.5, 0.5), color: "#ff8000", intensity: 90, diffusion: 60, specular: 0 }],
    });
    const center = (16 * w + 16) * 4;
    expect(rgba[center]).toBeLessThan(8);
    expect(rgba[center + 1]).toBeLessThan(8);
    expect(rgba[center + 2]).toBeLessThan(8);
  });
});
