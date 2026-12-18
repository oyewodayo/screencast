// utils/whiteboardRemoteMapping.ts
//
// Pure coordinate-mapping and slide-ink helpers shared by WhiteboardEditor's phone presenter
// remote (Laser, Spotlight, Pen, Clear Slide Ink) and its integration tests.

import { computeContentBounds, type BoundsBox } from "../handlers/whiteboardHandlers";
import type { WhiteboardNode, WhiteboardPage } from "./whiteboardTypes";

export type PresentSlideDescriptor =
  | { kind: "frame"; frame: Pick<WhiteboardNode, "x" | "y" | "width" | "height"> }
  | { kind: "page" };

export const DEFAULT_SLIDE_BOUNDS: BoundsBox = { minX: 0, minY: 0, maxX: 1280, maxY: 720 };

export function computePresentSlideBounds(
  slide: PresentSlideDescriptor | undefined,
  slidePage: WhiteboardPage | undefined
): BoundsBox {
  if (!slide) return DEFAULT_SLIDE_BOUNDS;
  if (slide.kind === "frame") {
    return {
      minX: slide.frame.x,
      minY: slide.frame.y,
      maxX: slide.frame.x + Math.max(1, slide.frame.width),
      maxY: slide.frame.y + Math.max(1, slide.frame.height),
    };
  }
  if (slidePage && (slidePage.nodes.length > 0 || slidePage.edges.length > 0)) {
    return computeContentBounds(slidePage);
  }
  return DEFAULT_SLIDE_BOUNDS;
}

export function mapNormalizedRemotePoint(
  val: unknown,
  bounds: BoundsBox
): { x: number; y: number; start: boolean } | null {
  if (!val || typeof val !== "object") return null;
  const obj = val as Record<string, unknown>;
  const nx = Number(obj.x);
  const ny = Number(obj.y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
  const cx = Math.max(0, Math.min(1, nx));
  const cy = Math.max(0, Math.min(1, ny));
  return {
    x: bounds.minX + cx * Math.max(1, bounds.maxX - bounds.minX),
    y: bounds.minY + cy * Math.max(1, bounds.maxY - bounds.minY),
    start: Boolean(obj.start),
  };
}

export function findSlideFreehandInkNodes(
  slide: PresentSlideDescriptor | undefined,
  slidePage: WhiteboardPage | undefined,
  marginPx = 8
): WhiteboardNode[] {
  if (!slide || !slidePage) return [];
  return slidePage.nodes.filter((n) => {
    if (n.shapeType !== "freehand") return false;
    if (slide.kind !== "frame") return true;
    const cx = n.x + n.width / 2;
    const cy = n.y + n.height / 2;
    return (
      cx >= slide.frame.x - marginPx &&
      cx <= slide.frame.x + slide.frame.width + marginPx &&
      cy >= slide.frame.y - marginPx &&
      cy <= slide.frame.y + slide.frame.height + marginPx
    );
  });
}
