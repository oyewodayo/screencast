// utils/stage/stageConnectorGeom.ts
//
// Shared pure geometry for live element-anchored Stage connectors (straight, curved S-Bezier,
// and orthogonal elbow). Used by both stageRenderer.ts (60fps GPU rendering) and StageLayer.tsx
// (exact click hit-testing & interactive Bezier bend handle) so visuals and interaction always agree.

import type { StageConnector } from "./stageTypes";

export interface ConnectorBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ResolvedStageConnector {
  start: { x: number; y: number };
  end: { x: number; y: number };
  points: { x: number; y: number }[];
  midpoint: { x: number; y: number };
  endTangentDeg: number;
  totalLength: number;
}

type Side = "left" | "right" | "top" | "bottom";

function sideNormal(side: Side): { x: number; y: number } {
  switch (side) {
    case "left":
      return { x: -1, y: 0 };
    case "right":
      return { x: 1, y: 0 };
    case "top":
      return { x: 0, y: -1 };
    case "bottom":
      return { x: 0, y: 1 };
  }
}

function anchorOnSide(box: ConnectorBox, side: Side, gap: number): { x: number; y: number } {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  switch (side) {
    case "left":
      return { x: box.x - gap, y: cy };
    case "right":
      return { x: box.x + box.width + gap, y: cy };
    case "top":
      return { x: cx, y: box.y - gap };
    case "bottom":
      return { x: cx, y: box.y + box.height + gap };
  }
}

export function resolveStageConnectorGeometry(
  a: ConnectorBox,
  b: ConnectorBox,
  c: StageConnector
): ResolvedStageConnector | null {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) return null;

  const routing = c.routing ?? "straight";
  const gap = c.gap ?? 0;

  if (routing === "straight") {
    const ux = dx / dist;
    const uy = dy / dist;
    const edgeDist = (box: ConnectorBox) =>
      Math.min(
        Math.abs(ux) > 1e-9 ? box.width / 2 / Math.abs(ux) : Infinity,
        Math.abs(uy) > 1e-9 ? box.height / 2 / Math.abs(uy) : Infinity
      );
    const sDist = edgeDist(a) + gap;
    const eDist = dist - edgeDist(b) - gap;
    if (eDist <= sDist) return null;
    const start = { x: ax + ux * sDist, y: ay + uy * sDist };
    const end = { x: ax + ux * eDist, y: ay + uy * eDist };
    return {
      start,
      end,
      points: [start, end],
      midpoint: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
      endTangentDeg: (Math.atan2(uy, ux) * 180) / Math.PI,
      totalLength: eDist - sDist,
    };
  }

  // Choose natural anchor sides — prefer left/right when horizontal span is meaningful
  // (keeps Mind Maps & horizontal flowcharts anchored cleanly to card side edges).
  const horizClearance = Math.max(0, Math.abs(dx) - (a.width + b.width) / 2);
  const vertClearance = Math.max(0, Math.abs(dy) - (a.height + b.height) / 2);
  const useHorizontal = horizClearance > 0 ? horizClearance >= vertClearance * 0.45 : Math.abs(dx) >= Math.abs(dy) * 0.65;

  let startSide: Side;
  let endSide: Side;
  if (useHorizontal) {
    startSide = dx >= 0 ? "right" : "left";
    endSide = dx >= 0 ? "left" : "right";
  } else {
    startSide = dy >= 0 ? "bottom" : "top";
    endSide = dy >= 0 ? "top" : "bottom";
  }

  const start = anchorOnSide(a, startSide, gap);
  const end = anchorOnSide(b, endSide, gap);
  const segDist = Math.hypot(end.x - start.x, end.y - start.y);
  if (segDist < 1) return null;

  if (routing === "orthogonal") {
    const offX = c.curveOffset?.x ?? 0;
    const offY = c.curveOffset?.y ?? 0;
    let pts: { x: number; y: number }[];
    if (useHorizontal) {
      const midX = (start.x + end.x) / 2 + offX;
      pts = [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end];
    } else {
      const midY = (start.y + end.y) / 2 + offY;
      pts = [start, { x: start.x, y: midY }, { x: end.x, y: midY }, end];
    }
    let totalLength = 0;
    for (let i = 1; i < pts.length; i++) {
      totalLength += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    }
    const prev = pts[pts.length - 2];
    const midpoint = { x: (pts[1].x + pts[2].x) / 2, y: (pts[1].y + pts[2].y) / 2 };
    return {
      start,
      end,
      points: pts,
      midpoint,
      endTangentDeg: (Math.atan2(end.y - prev.y, end.x - prev.x) * 180) / Math.PI,
      totalLength,
    };
  }

  // Smooth S-Bezier curve (exact match to Whiteboard's curveControlPoints + optional manual curveOffset)
  const ctrlDist = Math.min(180, Math.max(36, segDist * 0.48));
  const sn = sideNormal(startSide);
  const en = sideNormal(endSide);
  const offX = c.curveOffset?.x ?? 0;
  const offY = c.curveOffset?.y ?? 0;
  const c1 = { x: start.x + sn.x * ctrlDist + offX, y: start.y + sn.y * ctrlDist + offY };
  const c2 = { x: end.x + en.x * ctrlDist + offX, y: end.y + en.y * ctrlDist + offY };

  const steps = 32;
  const pts: { x: number; y: number }[] = [];
  let totalLength = 0;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const iu = 1 - u;
    const px =
      iu * iu * iu * start.x +
      3 * iu * iu * u * c1.x +
      3 * iu * u * u * c2.x +
      u * u * u * end.x;
    const py =
      iu * iu * iu * start.y +
      3 * iu * iu * u * c1.y +
      3 * iu * u * u * c2.y +
      u * u * u * end.y;
    if (i > 0) totalLength += Math.hypot(px - pts[i - 1].x, py - pts[i - 1].y);
    pts.push({ x: px, y: py });
  }
  const midpoint = pts[Math.floor(steps / 2)];
  const endTangentDeg = (Math.atan2(end.y - c2.y, end.x - c2.x) * 180) / Math.PI;
  return { start, end, points: pts, midpoint, endTangentDeg, totalLength };
}

export function distanceToPolyline(x: number, y: number, pts: { x: number; y: number }[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return Math.hypot(x - pts[0].x, y - pts[0].y);
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1].x;
    const ay = pts[i - 1].y;
    const bx = pts[i].x;
    const by = pts[i].y;
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2));
    const d = Math.hypot(x - (ax + vx * t), y - (ay + vy * t));
    if (d < best) best = d;
  }
  return best;
}
