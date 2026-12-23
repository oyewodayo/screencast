// utils/imageBackgroundCutout.ts
//
// Instant, zero-download local background removal for image overlays (logos, icons, graphics,
// screenshots, and product cutouts) with border-connected flood-fill + anti-aliased edge feathering
// + background color decontamination so interior matching colors (like a white inner ring inside a
// logo on a white square) stay 100% intact and curved edges have no white/grey fringe.
import { invoke } from "@tauri-apps/api/core";

export interface BackdropCutoutOptions {
  /** Color distance tolerance in RGB space (8..95, default 32). Higher removes wider gradients/JPEG noise. */
  tolerance?: number;
  /** Soft edge feather width in RGB distance beyond `tolerance` (default 22). */
  feather?: number;
  /** When true, also removes enclosed interior pockets matching the backdrop color (e.g. inside O/A). */
  removeInterior?: boolean;
  /** Explicit RGB color to knock out instead of auto-detecting from the outer edges. */
  targetColor?: [number, number, number];
}

export function hexToRgb(hex: string): [number, number, number] | undefined {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (clean.length === 6) {
    const n = parseInt(clean, 16);
    if (!Number.isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  return undefined;
}

export interface BackdropCutoutResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  removedPixels: number;
  backdropRgb: [number, number, number];
}

// Perceptually weighted RGB distance (0..441 scale roughly matching Euclidean RGB).
function colorDist(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db) * 1.732;
}

// Estimates the dominant backdrop RGB color by raycasting inward from all 4 edges to the first
// opaque pixels (alpha >= 200). Works both for full-bleed backgrounds AND rounded-square/padded
// PNG icons whose outermost corners are already transparent.
function detectBorderBackdrop(data: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
  const sample = (x: number, y: number, weight = 1) => {
    const idx = (y * w + x) * 4;
    if (data[idx + 3] < 200) return false;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const cur = counts.get(key);
    if (cur) {
      cur.n += weight;
      cur.r += r * weight;
      cur.g += g * weight;
      cur.b += b * weight;
    } else {
      counts.set(key, { n: weight, r: r * weight, g: g * weight, b: b * weight });
    }
    return true;
  };

  // Sample 4 corners first (full-bleed backgrounds).
  const cornerPad = Math.min(4, Math.max(1, Math.floor(Math.min(w, h) * 0.04)));
  for (let dy = 0; dy < cornerPad; dy++) {
    for (let dx = 0; dx < cornerPad; dx++) {
      sample(dx, dy, 2);
      sample(w - 1 - dx, dy, 2);
      sample(dx, h - 1 - dy, 2);
      sample(w - 1 - dx, h - 1 - dy, 2);
    }
  }

  // Raycast inward from top, bottom, left, right up to 25% depth to catch the true outer rim even
  // when a PNG logo has transparent rounded corners or transparent padding around a white card.
  const maxDepthX = Math.max(1, Math.floor(w * 0.28));
  const maxDepthY = Math.max(1, Math.floor(h * 0.28));
  const stepX = Math.max(1, Math.floor(w / 96));
  const stepY = Math.max(1, Math.floor(h / 96));

  for (let x = 0; x < w; x += stepX) {
    for (let y = 0; y < maxDepthY; y++) if (sample(x, y)) break;
    for (let y = h - 1; y >= h - maxDepthY; y--) if (sample(x, y)) break;
  }
  for (let y = 0; y < h; y += stepY) {
    for (let x = 0; x < maxDepthX; x++) if (sample(x, y)) break;
    for (let x = w - 1; x >= w - maxDepthX; x--) if (sample(x, y)) break;
  }

  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const entry of counts.values()) {
    if (!best || entry.n > best.n) best = entry;
  }
  if (!best || best.n === 0) return [255, 255, 255];
  return [
    Math.round(best.r / best.n),
    Math.round(best.g / best.n),
    Math.round(best.b / best.n),
  ];
}

// Pure pixel-level background remover (unit-testable without DOM).
export function removeImageBackdropRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  options: BackdropCutoutOptions = {}
): BackdropCutoutResult {
  const n = width * height;
  const out = new Uint8ClampedArray(src);
  if (n === 0) return { rgba: out, width, height, removedPixels: 0, backdropRgb: [255, 255, 255] };

  const tol = Math.max(6, Math.min(120, options.tolerance ?? 34));
  const feather = Math.max(6, Math.min(60, options.feather ?? Math.round(tol * 0.7)));
  const hardLimit = tol;
  const softLimit = tol + feather;

  const [bgR, bgG, bgB] = options.targetColor ?? detectBorderBackdrop(src, width, height);

  // 0 = unvisited foreground, 1 = removed background (flood-filled), 2 = soft boundary candidate.
  const state = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const trySeed = (p: number) => {
    if (state[p] !== 0) return;
    const i = p * 4;
    const a = src[i + 3];
    if (a < 16) {
      state[p] = 1;
      queue[tail++] = p;
      return;
    }
    const d = colorDist(src[i], src[i + 1], src[i + 2], bgR, bgG, bgB);
    if (d <= hardLimit) {
      state[p] = 1;
      queue[tail++] = p;
    }
  };

  if (options.removeInterior) {
    for (let p = 0; p < n; p++) trySeed(p);
  } else {
    // Seed from all 4 edges so interior matching regions (e.g. white glyph inside logo) stay intact!
    for (let x = 0; x < width; x++) {
      trySeed(x);
      trySeed((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      trySeed(y * width);
      trySeed(y * width + (width - 1));
    }
  }

  // BFS 4-connected flood-fill across background pixels.
  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;

    const visit = (np: number) => {
      if (state[np] !== 0) return;
      const i = np * 4;
      const a = src[i + 3];
      if (a < 16) {
        state[np] = 1;
        queue[tail++] = np;
        return;
      }
      const d = colorDist(src[i], src[i + 1], src[i + 2], bgR, bgG, bgB);
      if (d <= hardLimit) {
        state[np] = 1;
        queue[tail++] = np;
      } else if (d <= softLimit) {
        state[np] = 2;
      }
    };

    if (x > 0) visit(p - 1);
    if (x + 1 < width) visit(p + 1);
    if (y > 0) visit(p - width);
    if (y + 1 < height) visit(p + width);
  }

  // Second subtle feather pass: any foreground pixel touching a soft boundary within softLimit also gets anti-aliased.
  let removedPixels = 0;
  for (let p = 0; p < n; p++) {
    const st = state[p];
    const i = p * 4;
    if (st === 1) {
      out[i + 3] = 0;
      removedPixels += 1;
    } else if (st === 2) {
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      const origA = src[i + 3] / 255;
      const d = colorDist(r, g, b, bgR, bgG, bgB);
      const t = Math.max(0, Math.min(1, (d - hardLimit) / Math.max(1, softLimit - hardLimit)));
      // Smoothstep anti-aliased alpha transition.
      const smooth = t * t * (3 - 2 * t);
      const nextA = origA * smooth;
      out[i + 3] = Math.round(nextA * 255);
      // Color decontamination: lift the background color out of semi-transparent edge pixels to kill white/grey halos.
      if (smooth > 0.06 && smooth < 0.99) {
        out[i] = Math.max(0, Math.min(255, Math.round((r - (1 - smooth) * bgR) / smooth)));
        out[i + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - smooth) * bgG) / smooth)));
        out[i + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - smooth) * bgB) / smooth)));
      }
    }
  }

  return { rgba: out, width, height, removedPixels, backdropRgb: [bgR, bgG, bgB] };
}

// Loads an overlay image (file path or data URL), removes its backdrop transparently, and returns a PNG data URL.
export async function removeOverlayImageBackground(
  source: string,
  options: BackdropCutoutOptions = {}
): Promise<{ dataUrl: string; removedPixels: number; totalPixels: number }> {
  const dataUrl = source.startsWith("data:")
    ? source
    : await invoke<string>("read_image_data_url", { path: source });

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not decode image for background removal"));
    img.src = dataUrl;
  });

  const maxDim = 1600;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.drawImage(img, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const result = removeImageBackdropRgba(imageData.data, w, h, options);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(result.rgba), w, h), 0, 0);

  return {
    dataUrl: canvas.toDataURL("image/png"),
    removedPixels: result.removedPixels,
    totalPixels: w * h,
  };
}
