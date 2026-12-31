// src/editor/studio/virtualTimelineMath.ts
//
// Pure geometry, frustum-culling, and hit-testing math for the Stage 1
// Canvas-Virtualized N-Track Timeline (`VirtualTimelineCanvas.tsx`).
// Guarantees O(visible) rendering even on 1,000+ clip timelines.

export interface VirtualTimelineItem {
  id: string;
  trackId: string;
  label: string;
  startSec: number;
  endSec: number;
  color: string;
  selected?: boolean;
  hasTransitionIn?: boolean;
  muted?: boolean;
  /** Optional media source path for lazy thumbnail / audio waveform rendering in Canvas View. */
  sourcePath?: string;
  mediaKind?: "image" | "video" | "audio" | "scene" | "overlay";
  sourceStartSec?: number;
  sourceEndSec?: number;
  sourceDurationSec?: number;
}

export interface VirtualTimelineTrack {
  id: string;
  name: string;
  kind: "video" | "audio";
  heightPx: number;
  locked?: boolean;
  hidden?: boolean;
  muted?: boolean;
  items: VirtualTimelineItem[];
}

export interface VirtualViewport {
  scrollLeftPx: number;
  scrollTopPx: number;
  widthPx: number;
  heightPx: number;
  pxPerSec: number;
  rulerHeightPx: number;
  trackGapPx: number;
}

export interface VisibleItemRect {
  item: VirtualTimelineItem;
  trackIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VisibleTrackBand {
  track: VirtualTimelineTrack;
  trackIndex: number;
  y: number;
  height: number;
}

/**
 * Computes only the track bands intersecting the vertical viewport.
 */
export function computeVisibleTrackBands(
  tracks: readonly VirtualTimelineTrack[],
  viewport: VirtualViewport
): VisibleTrackBand[] {
  const out: VisibleTrackBand[] = [];
  let yCursor = viewport.rulerHeightPx - viewport.scrollTopPx;
  const minY = viewport.rulerHeightPx;
  const maxY = viewport.heightPx;

  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    const top = yCursor;
    const bottom = top + track.heightPx;
    if (bottom >= minY && top <= maxY) {
      out.push({ track, trackIndex: i, y: top, height: track.heightPx });
    }
    yCursor = bottom + viewport.trackGapPx;
    if (yCursor > maxY) break;
  }
  return out;
}

/**
 * Computes only the item rectangles intersecting both the horizontal and vertical viewport.
 * Complexity is O(visible_tracks * items_in_visible_tracks) with fast X bounds culling.
 */
export function computeVisibleItemRects(
  tracks: readonly VirtualTimelineTrack[],
  viewport: VirtualViewport
): VisibleItemRect[] {
  const bands = computeVisibleTrackBands(tracks, viewport);
  const visStartSec = Math.max(0, viewport.scrollLeftPx / Math.max(1e-3, viewport.pxPerSec));
  const visEndSec =
    (viewport.scrollLeftPx + viewport.widthPx) / Math.max(1e-3, viewport.pxPerSec);

  const rects: VisibleItemRect[] = [];
  for (const band of bands) {
    for (const item of band.track.items) {
      if (item.endSec <= visStartSec || item.startSec >= visEndSec) continue;
      const x = item.startSec * viewport.pxPerSec - viewport.scrollLeftPx;
      const rawW = (item.endSec - item.startSec) * viewport.pxPerSec;
      rects.push({
        item,
        trackIndex: band.trackIndex,
        x,
        y: band.y + 2,
        width: Math.max(2, rawW),
        height: Math.max(8, band.height - 4),
      });
    }
  }
  return rects;
}

/**
 * Hit-tests a pointer coordinate `(x, y)` in canvas space against visible item rects.
 * Also reports whether the click landed on the left/right trim handle (within `handlePx`).
 */
export function hitTestVisibleItems(
  rects: readonly VisibleItemRect[],
  x: number,
  y: number,
  handlePx = 7
): { item: VirtualTimelineItem; trackIndex: number; zone: "start" | "body" | "end" } | null {
  for (let i = rects.length - 1; i >= 0; i--) {
    const r = rects[i];
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
      const edgeWidth = Math.min(handlePx, r.width / 3);
      const zone =
        x <= r.x + edgeWidth ? "start" : x >= r.x + r.width - edgeWidth ? "end" : "body";
      return { item: r.item, trackIndex: r.trackIndex, zone };
    }
  }
  return null;
}

const NICE_RULER_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

/**
 * Picks a human-readable major ruler tick interval (seconds) so ticks stay >= `minSpacingPx` apart.
 */
export function pickRulerStepSeconds(pxPerSec: number, minSpacingPx = 80): number {
  const safe = Math.max(1e-3, pxPerSec);
  for (const step of NICE_RULER_STEPS) {
    if (step * safe >= minSpacingPx) return step;
  }
  return 600;
}
