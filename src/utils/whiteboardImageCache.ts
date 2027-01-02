// utils/whiteboardImageCache.ts
//
// Decoded-image cache + asset import helpers for image nodes on the Whiteboard (see
// whiteboardTypes.ts's "image" shapeType). Deliberately its own module rather than reusing
// boardImageCache.ts: the two features store assets under different project folders, and sharing
// one cache keyed by URL would work only by accident - the moment either feature needed a
// per-feature eviction or preload policy the shared map would have to be split anyway.
//
// The live canvas renders images as ordinary <img> elements (the browser decodes those itself), so
// this cache exists for the OTHER renderer: whiteboardHandlers.ts's Canvas2D PNG export, which is
// synchronous and needs an already-decoded HTMLImageElement rather than a URL. Same "preload once,
// render synchronously after" split boardImageCache.ts's own doc comment describes.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";

const cache = new Map<string, HTMLImageElement>();
const pending = new Map<string, Promise<HTMLImageElement>>();
// Sources whose decode has already failed once. Without this a missing/corrupt asset would be
// retried on every single export and every preload pass, each attempt logging its own failure -
// the node renders its "missing image" placeholder instead, which is a stable end state, not
// something a retry can fix.
const failed = new Set<string>();

export function getCachedWhiteboardImage(src: string): HTMLImageElement | null {
  return cache.get(src) ?? null;
}

export function whiteboardImageFailed(src: string): boolean {
  return failed.has(src);
}

export function preloadWhiteboardImage(src: string): Promise<HTMLImageElement> {
  const existing = cache.get(src);
  if (existing) return Promise.resolve(existing);
  if (failed.has(src)) return Promise.reject(new Error("Image previously failed to decode"));

  const inFlight = pending.get(src);
  if (inFlight) return inFlight;

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    // Without this, drawing an asset://-sourced image to a canvas taints it, and the
    // toDataURL()/toBlob() behind whiteboard thumbnails and PNG export throw a SecurityError
    // instead of producing bytes - same reasoning as boardImageCache.ts's own crossOrigin line.
    img.crossOrigin = "anonymous";
    img.onload = () => {
      cache.set(src, img);
      pending.delete(src);
      resolve(img);
    };
    img.onerror = () => {
      pending.delete(src);
      failed.add(src);
      reject(new Error(`Failed to decode whiteboard image (${src.slice(0, 48)}…)`));
    };
    img.src = src;
  });

  pending.set(src, promise);
  return promise;
}

// Joins a Briefcast-relative whiteboard asset path using whichever separator the root path itself
// uses (backslash on Windows, forward slash elsewhere) - briefcast_dir() returns a native OS path
// string, and this has to stay a valid path for Tauri's convertFileSrc to resolve.
export function whiteboardAssetPath(briefcastDir: string, whiteboardId: string, assetFileName: string): string {
  const sep = briefcastDir.includes("\\") ? "\\" : "/";
  const trimmedRoot = briefcastDir.replace(/[\\/]+$/, "");
  return [trimmedRoot, "Whiteboards", whiteboardId, "assets", assetFileName].join(sep);
}

export function whiteboardAssetUrl(briefcastDir: string, whiteboardId: string, assetFileName: string): string {
  return convertFileSrc(whiteboardAssetPath(briefcastDir, whiteboardId, assetFileName));
}

// Clipboard/drag-drop MIME type to the file extension the asset is stored under. Kept in step with
// whiteboards.rs's own ALLOWED_IMAGE_EXTENSIONS - "image/jpg" is a non-standard MIME some tools
// still emit for a JPEG, mapped alongside the standard "image/jpeg" (same note docImagePaste.ts
// makes about its own copy of this map).
export const EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
};

// Natural pixel dimensions of an image, needed before a node can be created for it (the node's
// starting box preserves the source's aspect ratio - see createImageWhiteboardNode). Resolves via
// the same cache the export path uses, so the decode is paid for once rather than twice.
export async function measureImage(src: string): Promise<{ width: number; height: number }> {
  const img = await preloadWhiteboardImage(src);
  return { width: img.naturalWidth || 1, height: img.naturalHeight || 1 };
}

// Copies a file already on disk (picked through the native file dialog) into this whiteboard's
// assets/ folder. Returns the stored asset FILE NAME, which is what the node persists.
export async function importImageFromPath(whiteboardId: string, sourcePath: string): Promise<string> {
  return invoke<string>("import_whiteboard_image", { whiteboardId, sourcePath, assetId: crypto.randomUUID() });
}

// Fast synchronous header-only dimension parser for PNG, JPEG, GIF, WebP, BMP, and SVG bytes.
// Avoids bouncing every imported PowerPoint/PDF image through the asset:// protocol and Chromium's
// full bitmap decoder just to read naturalWidth/naturalHeight. Returns null for unknown/corrupt
// headers so callers can fall back to measureImage(url).
export function parseImageDimensionsFromBytes(
  bytes: Uint8Array,
  mime?: string
): { width: number; height: number } | null {
  const len = bytes.byteLength;
  if (len < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);

  // PNG: 8-byte signature + IHDR chunk (width at 16..20, height at 20..24 big-endian)
  if (
    len >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // GIF: "GIF87a" / "GIF89a" (width u16 LE at 6, height u16 LE at 8)
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const width = view.getUint16(6, true);
    const height = view.getUint16(8, true);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // BMP: "BM" (width i32 LE at 18, height i32 LE at 22)
  if (len >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = Math.abs(view.getInt32(18, true));
    const height = Math.abs(view.getInt32(22, true));
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // WebP: RIFF....WEBP + VP8X / VP8L / VP8
  if (
    len >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X" && len >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8L" && len >= 25) {
      const bits = view.getUint32(21, true);
      const width = 1 + (bits & 0x3fff);
      const height = 1 + ((bits >> 14) & 0x3fff);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === "VP8 " && len >= 30) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  // JPEG: scan SOI (FFD8) markers for SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= len) {
      if (bytes[offset] !== 0xff) break;
      while (offset < len && bytes[offset] === 0xff) offset++;
      if (offset >= len) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (offset + 2 > len) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > len) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = view.getUint16(offset + 3, false);
        const width = view.getUint16(offset + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segLen;
    }
  }

  // SVG: read viewBox or width/height attributes from the opening tag
  if (mime === "image/svg+xml" || (bytes[0] === 0x3c && len < 2_000_000)) {
    const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, Math.min(len, 2048)));
    const svgTag = /<svg\b[^>]*>/i.exec(head)?.[0];
    if (svgTag) {
      const vb = /viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(svgTag);
      if (vb) {
        const width = Math.round(Number(vb[1]));
        const height = Math.round(Number(vb[2]));
        if (width > 0 && height > 0) return { width, height };
      }
      const w = /\bwidth\s*=\s*["']\s*([\d.]+)/i.exec(svgTag);
      const h = /\bheight\s*=\s*["']\s*([\d.]+)/i.exec(svgTag);
      if (w && h) {
        const width = Math.round(Number(w[1]));
        const height = Math.round(Number(h[1]));
        if (width > 0 && height > 0) return { width, height };
      }
    }
  }

  return null;
}

// Fast raw-binary image upload (no JSON integer-array serialization overhead).
export async function saveWhiteboardImageBytes(
  whiteboardId: string,
  bytes: Uint8Array,
  mime: string
): Promise<string> {
  const extension = EXTENSION_BY_MIME[mime];
  if (!extension) throw new Error(`Unsupported image type: "${mime || "unknown"}"`);
  return invoke<string>("save_whiteboard_image_raw", bytes, {
    headers: {
      "x-whiteboard-id": whiteboardId,
      "x-asset-id": crypto.randomUUID(),
      "x-extension": extension,
    },
  });
}

// In-memory counterpart for a clipboard paste or a drag-and-drop, where the bytes never existed as
// a file the backend could copy. Throws (rather than returning null) on an unsupported type so the
// caller's own error path surfaces a real message instead of the paste silently doing nothing -
// same reasoning docImagePaste.ts's uploadImage gives.
export async function importImageFromBlob(whiteboardId: string, file: File | Blob, typeHint?: string): Promise<string> {
  const mime = typeHint ?? file.type;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return saveWhiteboardImageBytes(whiteboardId, bytes, mime);
}
