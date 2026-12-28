// handlers/whiteboardSmartTools.ts
//
// Pure, high-performance (<0.5ms/frame) geometry helpers for Whiteboard Pro Smart Tools:
//   1. Swipe Eraser hit-testing (fast AABB reject + exact point-to-segment distance)
//   2. Figma/Miro Smart Alignment Guides + Equal-Spacing Gap detection
//   3. Smart Ink freehand shape recognition (Line, Circle/Ellipse, Triangle, Diamond, Rectangle)
//   4. 1-Click Flowchart Quick-Create connected sibling spawner

import {
  createDefaultWhiteboardEdge,
  createDefaultWhiteboardNode,
  isArtboardNode,
  isMindmapNode,
  WhiteboardAnchorSide,
  WhiteboardEdge,
  WhiteboardNode,
  WhiteboardShapeType,
} from "../utils/whiteboardTypes";

// ---------------------------------------------------------------------------
// 1. Swipe Eraser Hit-Testing
// ---------------------------------------------------------------------------

function distPointToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

/**
 * Returns IDs of unlocked nodes intersected by the eraser swipe segment (ax,ay)->(bx,by).
 * Freehand strokes test exact polyline segments; other nodes test their bounding box when
 * `eraseAllShapes` is true (default false -> prioritizes erasing ink strokes without accidentally
 * wiping background frames or diagrams, unless the user explicitly swipes a stroke).
 */
export function hitTestEraserSegment(
  nodes: WhiteboardNode[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius: number,
  eraseAllShapes = false
): string[] {
  const hits: string[] = [];
  const minX = Math.min(ax, bx) - radius;
  const maxX = Math.max(ax, bx) + radius;
  const minY = Math.min(ay, by) - radius;
  const maxY = Math.max(ay, by) + radius;

  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n.locked || isArtboardNode(n)) continue;
    // Fast AABB rejection
    if (n.x + n.width < minX || n.x > maxX || n.y + n.height < minY || n.y > maxY) continue;

    if (n.shapeType === "freehand" && n.points && n.points.length > 0) {
      const hitR = radius + Math.max(2, n.strokeWidth * 0.6);
      const hitRSq = hitR * hitR;
      const pts = n.points;
      let hit = false;
      if (pts.length === 1) {
        const px = n.x + pts[0].x * n.width;
        const py = n.y + pts[0].y * n.height;
        hit = distPointToSegmentSq(px, py, ax, ay, bx, by) <= hitRSq;
      } else {
        // Sample segment against polyline vertices & edges (points are normalized 0..1 within node box)
        const steps = Math.max(1, Math.min(8, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(4, radius))));
        for (let s = 0; s <= steps && !hit; s++) {
          const u = s / steps;
          const sx = ax + (bx - ax) * u;
          const sy = ay + (by - ay) * u;
          for (let j = 0; j < pts.length - 1; j++) {
            const p0x = n.x + pts[j].x * n.width;
            const p0y = n.y + pts[j].y * n.height;
            const p1x = n.x + pts[j + 1].x * n.width;
            const p1y = n.y + pts[j + 1].y * n.height;
            if (distPointToSegmentSq(sx, sy, p0x, p0y, p1x, p1y) <= hitRSq) {
              hit = true;
              break;
            }
          }
        }
      }
      if (hit) hits.push(n.id);
    } else if (eraseAllShapes) {
      hits.push(n.id);
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// 2. Smart Alignment Guides & Equal-Spacing Detection (O(N_visible))
// ---------------------------------------------------------------------------

export interface SmartAlignLine {
  axis: "x" | "y";
  coord: number;
  from: number;
  to: number;
}

export interface SmartSpacingBadge {
  axis: "x" | "y";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  gap: number;
}

export interface SmartSnapResult {
  dx: number;
  dy: number;
  lines: SmartAlignLine[];
  spacings: SmartSpacingBadge[];
}

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes object-to-object alignment snaps (left/center/right, top/middle/bottom) and
 * equal-spacing gap guides against neighboring visible nodes.
 */
export function computeSmartGuides(
  dragged: RectBox,
  neighbors: WhiteboardNode[],
  draggedIds: Set<string>,
  threshold: number
): SmartSnapResult {
  const others: RectBox[] = [];
  for (const n of neighbors) {
    if (draggedIds.has(n.id) || isArtboardNode(n) || n.shapeType === "freehand") continue;
    others.push({ x: n.x, y: n.y, width: n.width, height: n.height });
  }
  if (others.length === 0) return { dx: 0, dy: 0, lines: [], spacings: [] };

  const dLeft = dragged.x;
  const dCx = dragged.x + dragged.width / 2;
  const dRight = dragged.x + dragged.width;
  const dTop = dragged.y;
  const dCy = dragged.y + dragged.height / 2;
  const dBottom = dragged.y + dragged.height;

  let bestDx = 0;
  let bestDistX = threshold + 1e-4;
  let bestAlignX: number | null = null;

  let bestDy = 0;
  let bestDistY = threshold + 1e-4;
  let bestAlignY: number | null = null;

  const dXs = [dLeft, dCx, dRight];
  const dYs = [dTop, dCy, dBottom];

  for (const o of others) {
    const oXs = [o.x, o.x + o.width / 2, o.x + o.width];
    const oYs = [o.y, o.y + o.height / 2, o.y + o.height];

    for (const dxVal of dXs) {
      for (const oxVal of oXs) {
        const dist = Math.abs(oxVal - dxVal);
        if (dist < bestDistX) {
          bestDistX = dist;
          bestDx = oxVal - dxVal;
          bestAlignX = oxVal;
        }
      }
    }
    for (const dyVal of dYs) {
      for (const oyVal of oYs) {
        const dist = Math.abs(oyVal - dyVal);
        if (dist < bestDistY) {
          bestDistY = dist;
          bestDy = oyVal - dyVal;
          bestAlignY = oyVal;
        }
      }
    }
  }

  const lines: SmartAlignLine[] = [];
  const snapped: RectBox = {
    x: dragged.x + bestDx,
    y: dragged.y + bestDy,
    width: dragged.width,
    height: dragged.height,
  };

  if (bestAlignX !== null) {
    let minY = snapped.y;
    let maxY = snapped.y + snapped.height;
    for (const o of others) {
      if (
        Math.abs(o.x - bestAlignX) < 1 ||
        Math.abs(o.x + o.width / 2 - bestAlignX) < 1 ||
        Math.abs(o.x + o.width - bestAlignX) < 1
      ) {
        minY = Math.min(minY, o.y);
        maxY = Math.max(maxY, o.y + o.height);
      }
    }
    lines.push({ axis: "x", coord: bestAlignX, from: minY - 14, to: maxY + 14 });
  }

  if (bestAlignY !== null) {
    let minX = snapped.x;
    let maxX = snapped.x + snapped.width;
    for (const o of others) {
      if (
        Math.abs(o.y - bestAlignY) < 1 ||
        Math.abs(o.y + o.height / 2 - bestAlignY) < 1 ||
        Math.abs(o.y + o.height - bestAlignY) < 1
      ) {
        minX = Math.min(minX, o.x);
        maxX = Math.max(maxX, o.x + o.width);
      }
    }
    lines.push({ axis: "y", coord: bestAlignY, from: minX - 14, to: maxX + 14 });
  }

  // Equal horizontal/vertical spacing detection (for 2+ neighbors in the same row/column band)
  const spacings: SmartSpacingBadge[] = [];

  // Horizontal row neighbors (vertical overlap with snapped box)
  const rowNeighbors = others
    .filter((o) => o.y < snapped.y + snapped.height && o.y + o.height > snapped.y)
    .sort((a, b) => a.x - b.x);
  if (rowNeighbors.length >= 2) {
    // Check if dragged sits between two neighbors or extends an existing gap
    const leftOf = rowNeighbors.filter((o) => o.x + o.width <= snapped.x + threshold);
    const rightOf = rowNeighbors.filter((o) => o.x >= snapped.x + snapped.width - threshold);

    if (leftOf.length >= 1 && rightOf.length >= 1) {
      const L = leftOf[leftOf.length - 1];
      const R = rightOf[0];
      const gapL = snapped.x - (L.x + L.width);
      const gapR = R.x - (snapped.x + snapped.width);
      if (gapL >= 4 && gapR >= 4 && Math.abs(gapL - gapR) <= threshold * 1.5) {
        const eq = (gapL + gapR) / 2;
        if (bestAlignX === null) {
          bestDx += eq - gapL;
          snapped.x = dragged.x + bestDx;
        }
        const midY = snapped.y + snapped.height / 2;
        const finalGap = Math.round(snapped.x - (L.x + L.width));
        if (finalGap >= 4 && Math.abs((R.x - (snapped.x + snapped.width)) - finalGap) <= 2) {
          spacings.push(
            { axis: "x", x1: L.x + L.width, y1: midY, x2: snapped.x, y2: midY, gap: finalGap },
            { axis: "x", x1: snapped.x + snapped.width, y1: midY, x2: R.x, y2: midY, gap: finalGap }
          );
        }
      }
    } else if (leftOf.length >= 2) {
      const L2 = leftOf[leftOf.length - 2];
      const L1 = leftOf[leftOf.length - 1];
      const refGap = L1.x - (L2.x + L2.width);
      const curGap = snapped.x - (L1.x + L1.width);
      if (refGap >= 4 && Math.abs(curGap - refGap) <= threshold) {
        if (bestAlignX === null) {
          bestDx += refGap - curGap;
          snapped.x = dragged.x + bestDx;
        }
        const midY = snapped.y + snapped.height / 2;
        const g = Math.round(refGap);
        spacings.push(
          { axis: "x", x1: L2.x + L2.width, y1: midY, x2: L1.x, y2: midY, gap: g },
          { axis: "x", x1: L1.x + L1.width, y1: midY, x2: snapped.x, y2: midY, gap: g }
        );
      }
    }
  }

  // Vertical column neighbors (horizontal overlap with snapped box)
  const colNeighbors = others
    .filter((o) => o.x < snapped.x + snapped.width && o.x + o.width > snapped.x)
    .sort((a, b) => a.y - b.y);
  if (colNeighbors.length >= 2) {
    const above = colNeighbors.filter((o) => o.y + o.height <= snapped.y + threshold);
    const below = colNeighbors.filter((o) => o.y >= snapped.y + snapped.height - threshold);

    if (above.length >= 1 && below.length >= 1) {
      const A = above[above.length - 1];
      const B = below[0];
      const gapA = snapped.y - (A.y + A.height);
      const gapB = B.y - (snapped.y + snapped.height);
      if (gapA >= 4 && gapB >= 4 && Math.abs(gapA - gapB) <= threshold * 1.5) {
        const eq = (gapA + gapB) / 2;
        if (bestAlignY === null) {
          bestDy += eq - gapA;
          snapped.y = dragged.y + bestDy;
        }
        const midX = snapped.x + snapped.width / 2;
        const finalGap = Math.round(snapped.y - (A.y + A.height));
        if (finalGap >= 4 && Math.abs((B.y - (snapped.y + snapped.height)) - finalGap) <= 2) {
          spacings.push(
            { axis: "y", x1: midX, y1: A.y + A.height, x2: midX, y2: snapped.y, gap: finalGap },
            { axis: "y", x1: midX, y1: snapped.y + snapped.height, x2: midX, y2: B.y, gap: finalGap }
          );
        }
      }
    } else if (above.length >= 2) {
      const A2 = above[above.length - 2];
      const A1 = above[above.length - 1];
      const refGap = A1.y - (A2.y + A2.height);
      const curGap = snapped.y - (A1.y + A1.height);
      if (refGap >= 4 && Math.abs(curGap - refGap) <= threshold) {
        if (bestAlignY === null) {
          bestDy += refGap - curGap;
          snapped.y = dragged.y + bestDy;
        }
        const midX = snapped.x + snapped.width / 2;
        const g = Math.round(refGap);
        spacings.push(
          { axis: "y", x1: midX, y1: A2.y + A2.height, x2: midX, y2: A1.y, gap: g },
          { axis: "y", x1: midX, y1: A1.y + A1.height, x2: midX, y2: snapped.y, gap: g }
        );
      }
    }
  }

  return { dx: bestDx, dy: bestDy, lines, spacings };
}

// ---------------------------------------------------------------------------
// 3. Smart Ink Freehand Shape Recognition (<0.5ms deterministic classifier)
// ---------------------------------------------------------------------------

export interface SmartInkResult {
  shapeType: "rectangle" | "ellipse" | "triangle" | "diamond" | "line";
  x: number;
  y: number;
  width: number;
  height: number;
  // For "line": start and end points in doc space
  start?: { x: number; y: number };
  end?: { x: number; y: number };
}

function rdpSimplify(pts: { x: number; y: number }[], epsilon: number): { x: number; y: number }[] {
  if (pts.length <= 2) return pts;
  const first = pts[0];
  const last = pts[pts.length - 1];
  let maxDistSq = 0;
  let index = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const dSq = distPointToSegmentSq(pts[i].x, pts[i].y, first.x, first.y, last.x, last.y);
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      index = i;
    }
  }
  if (maxDistSq > epsilon * epsilon) {
    const left = rdpSimplify(pts.slice(0, index + 1), epsilon);
    const right = rdpSimplify(pts.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

/**
 * Classifies a raw freehand stroke into a clean vector primitive when the geometry is unambiguous
 * (straight line, circle/ellipse, triangle, diamond, or rectangle). Returns `null` for handwriting,
 * short scribbles, or organic curves so Smart Ink never corrupts normal pen writing.
 */
export function recognizeSmartInkShape(rawPoints: { x: number; y: number }[]): SmartInkResult | null {
  if (rawPoints.length < 6) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let pathLen = 0;
  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (i > 0) {
      pathLen += Math.hypot(p.x - rawPoints[i - 1].x, p.y - rawPoints[i - 1].y);
    }
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const diag = Math.hypot(width, height);
  if (diag < 36 || pathLen < 36) return null;

  const first = rawPoints[0];
  const last = rawPoints[rawPoints.length - 1];
  const endDist = Math.hypot(last.x - first.x, last.y - first.y);

  // 1. Straight line check: path length closely matches straight endpoint distance & max deviation is small
  if (endDist > 36 && pathLen / endDist < 1.12) {
    let maxDevSq = 0;
    for (const p of rawPoints) {
      const dSq = distPointToSegmentSq(p.x, p.y, first.x, first.y, last.x, last.y);
      if (dSq > maxDevSq) maxDevSq = dSq;
    }
    if (Math.sqrt(maxDevSq) < Math.max(10, endDist * 0.08)) {
      return {
        shapeType: "line",
        x: minX,
        y: minY,
        width: Math.max(8, width),
        height: Math.max(8, height),
        start: { x: first.x, y: first.y },
        end: { x: last.x, y: last.y },
      };
    }
  }

  // Remaining shapes MUST be closed loops (start & end within 28% of diagonal) and have meaningful area
  if (width < 28 || height < 28) return null;
  if (endDist > Math.max(32, diag * 0.3)) return null;

  // Reject multi-loop scribbles (perimeter much larger than bounding-box perimeter)
  const boxPerim = 2 * (width + height);
  if (pathLen > boxPerim * 1.45 || pathLen < boxPerim * 0.52) return null;

  // 2. Circle / Ellipse check: normalized radial distance from box center has very low variance
  const cx = minX + width / 2;
  const cy = minY + height / 2;
  const rx = width / 2;
  const ry = height / 2;
  let rSum = 0;
  let rSqSum = 0;
  for (const p of rawPoints) {
    const nr = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
    rSum += nr;
    rSqSum += nr * nr;
  }
  const rMean = rSum / rawPoints.length;
  const rStd = Math.sqrt(Math.max(0, rSqSum / rawPoints.length - rMean * rMean));

  // Also simplify closed polygon to count sharp corners
  const simplified = rdpSimplify(rawPoints, Math.max(8, diag * 0.065));
  // Drop closing vertex if it duplicates start
  const verts =
    simplified.length > 2 &&
    Math.hypot(simplified[simplified.length - 1].x - simplified[0].x, simplified[simplified.length - 1].y - simplified[0].y) <
      Math.max(18, diag * 0.16)
      ? simplified.slice(0, -1)
      : simplified;

  // Triangle: 3 clean corners
  if (verts.length === 3 && rStd > 0.11) {
    return { shapeType: "triangle", x: minX, y: minY, width, height };
  }

  // Rectangle vs Diamond: 4 clean corners
  if (verts.length === 4 && rStd > 0.085) {
    // Check if vertices sit near the midpoints of the bounding box sides (Diamond) vs corners (Rectangle)
    let cornerScore = 0;
    let midScore = 0;
    for (const v of verts) {
      const nx = Math.abs((v.x - cx) / rx); // ~1 at left/right edge, ~0 at center x
      const ny = Math.abs((v.y - cy) / ry); // ~1 at top/bottom edge, ~0 at center y
      // At a rectangle corner, both nx and ny are near 1 -> nx + ny ~ 2
      // At a diamond vertex, one is near 1 and the other near 0 -> nx + ny ~ 1
      if (nx > 0.65 && ny > 0.65) cornerScore++;
      else if ((nx > 0.72 && ny < 0.35) || (ny > 0.72 && nx < 0.35)) midScore++;
    }
    if (midScore >= 3) {
      return { shapeType: "diamond", x: minX, y: minY, width, height };
    }
    if (cornerScore >= 3) {
      return { shapeType: "rectangle", x: minX, y: minY, width, height };
    }
  }

  // Ellipse / Circle: low normalized radial std deviation and close to unit circle
  if (rMean > 0.82 && rMean < 1.15 && rStd < 0.145) {
    // Snap near-square circles cleanly to equal aspect ratio
    const isNearlyCircle = Math.abs(width - height) / Math.max(width, height) < 0.16;
    const side = (width + height) / 2;
    return {
      shapeType: "ellipse",
      x: isNearlyCircle ? cx - side / 2 : minX,
      y: isNearlyCircle ? cy - side / 2 : minY,
      width: isNearlyCircle ? side : width,
      height: isNearlyCircle ? side : height,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// 4. 1-Click Flowchart Quick-Create Spawner
// ---------------------------------------------------------------------------

const QUICK_CREATE_ELIGIBLE = new Set<WhiteboardShapeType>([
  "rectangle",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "parallelogram",
  "cylinder",
  "document",
  "note",
  "callout",
  "step",
  "cloud",
  "polygon",
  "star",
]);

export function supportsFlowchartQuickCreate(node: WhiteboardNode): boolean {
  if (node.locked || isArtboardNode(node) || isMindmapNode(node)) return false;
  return QUICK_CREATE_ELIGIBLE.has(node.shapeType);
}

/**
 * Spawns a cleanly positioned sibling shape on `side` of `source` with an auto-routed orthogonal
 * connector arrow linking them, preserving fill/stroke/typography and avoiding overlap with
 * existing nodes on the page.
 */
export function buildFlowchartQuickCreate(
  source: WhiteboardNode,
  side: Exclude<WhiteboardAnchorSide, "auto">,
  existingNodes: WhiteboardNode[]
): { node: WhiteboardNode; edge: WhiteboardEdge } {
  const gap = 88;
  const w = Math.max(120, Math.round(source.width));
  const h = Math.max(56, Math.round(source.height));

  let x = source.x;
  let y = source.y;
  if (side === "right") {
    x = source.x + source.width + gap;
    y = source.y + (source.height - h) / 2;
  } else if (side === "left") {
    x = source.x - gap - w;
    y = source.y + (source.height - h) / 2;
  } else if (side === "bottom") {
    x = source.x + (source.width - w) / 2;
    y = source.y + source.height + gap;
  } else {
    x = source.x + (source.width - w) / 2;
    y = source.y - gap - h;
  }

  // Nudge perpendicular if another non-frame node already sits at that exact spot
  const overlapsAny = (cx: number, cy: number) =>
    existingNodes.some(
      (n) =>
        n.id !== source.id &&
        !isArtboardNode(n) &&
        cx < n.x + n.width - 8 &&
        cx + w > n.x + 8 &&
        cy < n.y + n.height - 8 &&
        cy + h > n.y + 8
    );

  for (let tries = 0; tries < 6 && overlapsAny(x, y); tries++) {
    if (side === "right" || side === "left") y += h + 32;
    else x += w + 32;
  }

  const nextType: WhiteboardShapeType = source.shapeType === "diamond" ? "rectangle" : source.shapeType;
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), nextType, 0, 0);
  const node: WhiteboardNode = {
    ...base,
    x: Math.round(x),
    y: Math.round(y),
    width: w,
    height: h,
    text: "",
    fillColor: source.fillColor,
    strokeColor: source.strokeColor,
    strokeWidth: source.strokeWidth,
    cornerRadius: source.cornerRadius,
    fontFamily: source.fontFamily,
    fontSize: source.fontSize,
    fontWeight: source.fontWeight,
    fontColor: source.fontColor,
    shadowEnabled: source.shadowEnabled,
    shadowBlur: source.shadowBlur,
    shadowOffsetY: source.shadowOffsetY,
    shadowOpacity: source.shadowOpacity,
  };

  const opposite: Record<Exclude<WhiteboardAnchorSide, "auto">, Exclude<WhiteboardAnchorSide, "auto">> = {
    right: "left",
    left: "right",
    bottom: "top",
    top: "bottom",
  };

  const edge: WhiteboardEdge = {
    ...createDefaultWhiteboardEdge(
      crypto.randomUUID(),
      { nodeId: source.id, anchor: side },
      { nodeId: node.id, anchor: opposite[side] }
    ),
    routing: "orthogonal",
    strokeColor: source.strokeColor && source.strokeColor !== "transparent" ? source.strokeColor : "#475569",
    strokeWidth: 2,
    endArrowType: "triangle",
  };

  return { node, edge };
}
