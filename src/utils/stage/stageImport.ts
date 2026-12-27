// utils/stage/stageImport.ts
//
// Converts Briefcast Whiteboard Mind Maps, Briefcast Docs, and pasted Markdown/bullet outlines
// directly into multi-beat animated Stage scenes with spring choreography, flowing connectors,
// and camera framing.
import { invoke } from "@tauri-apps/api/core";
import * as Y from "yjs";
import { yXmlFragmentToProsemirrorJSON } from "y-prosemirror";
import {
  isArtboardNode,
  isMindmapNode,
  resolveNodeFill,
  type WhiteboardDocument,
  type WhiteboardEdge,
  type WhiteboardNode,
  type WhiteboardPage,
  type WhiteboardSummary,
} from "../whiteboardTypes";
import { resolveCanvasTheme } from "../whiteboardThemes";
import {
  DEFAULT_CURVE_BOW,
  edgeBoundingBox,
  edgePointAtFraction,
  resolveEdgeEndpoints,
} from "../../handlers/whiteboardHandlers";
import { getCollapsedState } from "../../handlers/whiteboardMindmapHandlers";
import type { DocSummary } from "../docTypes";
import type { ShapeForm } from "./stageShapes";
import {
  CONNECTOR_ENTER,
  PATH_ENTER,
  STAGE_HEIGHT,
  StageBackground,
  StageBeat,
  StageCamera,
  StageElement,
  StagePathPoint,
  StageScene,
  defaultStageProps,
} from "./stageTypes";

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `imp_${Math.random().toString(36).slice(2, 10)}`;

export interface StageImportOptions {
  width: number;
  startTime: number;
  id?: string;
  layer?: number;
  dark?: boolean;
}

export interface ParsedOutline {
  title: string;
  bullets: string[];
}

// Parses Markdown headings/bullets or plain multi-line text into a scene title + concise bullet items.
export function parseOutlineText(raw: string, fallbackTitle = "Key Takeaways"): ParsedOutline {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let title = fallbackTitle;
  const bullets: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch && i === 0) {
      title = headingMatch[1].trim();
      continue;
    }
    const bulletMatch = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (bulletMatch) {
      bullets.push(bulletMatch[1].trim());
    } else if (i === 0 && lines.length > 1 && line.length <= 72) {
      title = line;
    } else {
      bullets.push(line.replace(/^#{1,6}\s+/, "").trim());
    }
  }
  return {
    title: title.slice(0, 84) || fallbackTitle,
    bullets: bullets.filter(Boolean).slice(0, 6).map((b) => b.slice(0, 120)),
  };
}

// Builds a multi-beat Title + Progressive Bullet-Reveal scene from a heading and bullet list.
export function sceneFromOutline(title: string, bullets: string[], opts: StageImportOptions): StageScene {
  const w = opts.width;
  const narrow = w < 1000;
  const dark = opts.dark ?? true;
  const items = bullets.length > 0 ? bullets.slice(0, 6) : ["Point one", "Point two", "Point three"];
  const ink = dark ? "#f8fafc" : "#111827";
  const subInk = dark ? "#94a3b8" : "#475569";
  const accent = dark ? "#2dd4bf" : "#0d9488";
  const cardBg = dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)";

  const padX = narrow ? Math.round(w * 0.08) : Math.round(w * 0.11);
  const contentW = w - padX * 2;
  const titleSize = narrow ? 48 : 66;
  const itemSize = narrow ? 30 : 38;
  const rowH = narrow ? 96 : 104;
  const gapY = narrow ? 18 : 22;

  const titleEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Title",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: titleSize, textAlign: "left", lineHeight: 1.15 },
    textReveal: { by: "word", style: "rise", stagger: 0.06 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.38),
      width: contentW,
      height: titleSize * 1.4,
      text: title,
      color: ink,
    }),
  };

  const kickerEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Kicker",
    fit: "hug",
    textLook: { fontFamily: "inter-semibold", fontSize: narrow ? 20 : 24, textAlign: "left", letterSpacing: 0.12 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.32),
      width: contentW,
      height: 36,
      text: `${items.length} KEY POINTS`,
      color: accent,
    }),
  };

  const elements: StageElement[] = [kickerEl, titleEl];
  const rowCardIds: string[] = [];
  const rowBadgeIds: string[] = [];
  const rowTextIds: string[] = [];

  const listTop = narrow ? 245 : 260;
  const maxVisibleRows = Math.min(items.length, 6);
  const effectiveRowH = Math.min(rowH, Math.floor((STAGE_HEIGHT - listTop - 72 - gapY * (maxVisibleRows - 1)) / Math.max(1, maxVisibleRows)));

  items.forEach((text, idx) => {
    const y = listTop + idx * (effectiveRowH + gapY);
    const card: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Card ${idx + 1}`,
      shape: {
        radius: 18,
        stroke: { color: dark ? "rgba(45,212,191,0.35)" : "rgba(13,148,136,0.28)", width: 2 },
      },
      enter: { dx: -28, dy: 0, scale: 0.98, blur: 6 },
      props: defaultStageProps({
        x: padX,
        y,
        width: contentW,
        height: effectiveRowH,
        color: cardBg,
        visible: false,
      }),
    };
    const badgeSize = Math.min(48, Math.round(effectiveRowH * 0.56));
    const badge: StageElement = {
      id: uid(),
      kind: "text",
      name: `Step ${idx + 1}`,
      textLook: {
        fontFamily: "inter-bold",
        fontSize: Math.round(badgeSize * 0.52),
        textAlign: "center",
        backgroundColor: accent,
        cornerStyle: "pill",
        paddingX: 12,
        paddingY: 6,
      },
      enter: { dx: -16, dy: 0, scale: 0.7, blur: 4 },
      props: defaultStageProps({
        x: padX + 20,
        y: Math.round(y + (effectiveRowH - badgeSize) / 2),
        width: badgeSize + 10,
        height: badgeSize,
        text: String(idx + 1),
        color: "#0b1120",
        visible: false,
      }),
    };
    const txt: StageElement = {
      id: uid(),
      kind: "text",
      name: `Point ${idx + 1}`,
      fit: "hug",
      textLook: { fontFamily: "inter-medium", fontSize: Math.min(itemSize, Math.round(effectiveRowH * 0.4)), textAlign: "left", lineHeight: 1.25 },
      enter: { dx: 24, dy: 0, scale: 1, blur: 6 },
      props: defaultStageProps({
        x: padX + badgeSize + 48,
        y: Math.round(y + (effectiveRowH - Math.min(itemSize, Math.round(effectiveRowH * 0.4)) * 1.25) / 2),
        width: contentW - badgeSize - 72,
        height: effectiveRowH - 16,
        text,
        color: ink,
        visible: false,
      }),
    };
    elements.push(card, badge, txt);
    rowCardIds.push(card.id);
    rowBadgeIds.push(badge.id);
    rowTextIds.push(txt.id);
  });

  // Beat 0: Hero title intro
  const beats: StageBeat[] = [
    {
      id: uid(),
      hold: 2.0,
      sound: "whoosh",
      changes: {},
    },
  ];

  // Beats 1..N: Title glides to top header; each bullet pops in while earlier bullets softly dim
  items.forEach((_, idx) => {
    const changes: StageBeat["changes"] = {};
    if (idx === 0) {
      changes[kickerEl.id] = { y: 78, opacity: 0.85 };
      changes[titleEl.id] = { y: 122, scale: 0.76, anchorX: 0, anchorY: 0 };
    }
    for (let j = 0; j < idx; j++) {
      changes[rowCardIds[j]] = { opacity: 0.45 };
      changes[rowBadgeIds[j]] = { opacity: 0.55 };
      changes[rowTextIds[j]] = { opacity: 0.58, color: subInk };
    }
    changes[rowCardIds[idx]] = { visible: true, opacity: 1 };
    changes[rowBadgeIds[idx]] = { visible: true, opacity: 1 };
    changes[rowTextIds[idx]] = { visible: true, opacity: 1, color: ink };
    beats.push({
      id: uid(),
      hold: 2.2,
      sound: "pop",
      changes,
    });
  });

  // Final beat: All bullets back to full brightness for summary view
  if (items.length > 1) {
    const summaryChanges: StageBeat["changes"] = {};
    for (let j = 0; j < items.length; j++) {
      summaryChanges[rowCardIds[j]] = { opacity: 0.92 };
      summaryChanges[rowBadgeIds[j]] = { opacity: 1 };
      summaryChanges[rowTextIds[j]] = { opacity: 1, color: ink };
    }
    beats.push({
      id: uid(),
      hold: 2.4,
      sound: "swoosh",
      changes: summaryChanges,
    });
  }

  return {
    id: opts.id ?? uid(),
    name: title.slice(0, 32),
    startTime: Math.max(0, opts.startTime),
    layer: opts.layer,
    width: w,
    height: STAGE_HEIGHT,
    background: dark
      ? { kind: "gradient", from: "#0f172a", to: "#1e1b4b", angle: 135, pattern: "dots" }
      : { kind: "gradient", from: "#f8fafc", to: "#e2e8f0", angle: 135, pattern: "dots" },
    elements,
    beats,
    spring: "smooth",
    stagger: 0.05,
    wordStagger: 0.05,
    beatSound: "pop",
  };
}

// ---------------------------------------------------------------------------
// 1:1 Faithful Whiteboard & Mind Map -> Animated Stage Scene Converter
// ---------------------------------------------------------------------------

type ResolvedSide = "top" | "right" | "bottom" | "left" | null;
interface ResolvedPt {
  x: number;
  y: number;
  side: ResolvedSide;
}

function wbSideNormal(side: Exclude<ResolvedSide, null>): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
    case "right":
      return { x: 1, y: 0 };
  }
}

function wbCurveControlPoints(
  source: ResolvedPt,
  target: ResolvedPt,
  bow: number
): { c1: { x: number; y: number }; c2: { x: number; y: number } } {
  const dist = Math.min(120, Math.max(30, Math.hypot(target.x - source.x, target.y - source.y) / 2));
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const len = Math.hypot(dx, dy) || 1;
  const perp = { x: -dy / len, y: dx / len };
  const c1 = source.side
    ? { x: source.x + wbSideNormal(source.side).x * dist, y: source.y + wbSideNormal(source.side).y * dist }
    : { x: source.x + perp.x * dist * bow, y: source.y + perp.y * dist * bow };
  const c2 = target.side
    ? { x: target.x + wbSideNormal(target.side).x * dist, y: target.y + wbSideNormal(target.side).y * dist }
    : { x: target.x + perp.x * dist * bow, y: target.y + perp.y * dist * bow };
  return { c1, c2 };
}

function wbOrthogonalPoints(source: ResolvedPt, target: ResolvedPt): { x: number; y: number }[] {
  if (!source.side && !target.side) {
    if (Math.abs(source.x - target.x) < 0.5 || Math.abs(source.y - target.y) < 0.5) {
      return [
        { x: source.x, y: source.y },
        { x: target.x, y: target.y },
      ];
    }
    if (Math.abs(target.x - source.x) >= Math.abs(target.y - source.y)) {
      const midX = (source.x + target.x) / 2;
      return [
        { x: source.x, y: source.y },
        { x: midX, y: source.y },
        { x: midX, y: target.y },
        { x: target.x, y: target.y },
      ];
    }
    const midY = (source.y + target.y) / 2;
    return [
      { x: source.x, y: source.y },
      { x: source.x, y: midY },
      { x: target.x, y: midY },
      { x: target.x, y: target.y },
    ];
  }
  const srcH = source.side ? source.side === "left" || source.side === "right" : Math.abs(target.x - source.x) >= Math.abs(target.y - source.y);
  const tgtH = target.side ? target.side === "left" || target.side === "right" : srcH;
  if (srcH && tgtH) {
    const midX = (source.x + target.x) / 2;
    return [
      { x: source.x, y: source.y },
      { x: midX, y: source.y },
      { x: midX, y: target.y },
      { x: target.x, y: target.y },
    ];
  }
  if (!srcH && !tgtH) {
    const midY = (source.y + target.y) / 2;
    return [
      { x: source.x, y: source.y },
      { x: source.x, y: midY },
      { x: target.x, y: midY },
      { x: target.x, y: target.y },
    ];
  }
  if (srcH) {
    return [
      { x: source.x, y: source.y },
      { x: target.x, y: source.y },
      { x: target.x, y: target.y },
    ];
  }
  return [
    { x: source.x, y: source.y },
    { x: source.x, y: target.y },
    { x: target.x, y: target.y },
  ];
}

function mapWhiteboardShapeToStageForm(node: WhiteboardNode): { form: ShapeForm; sides?: number; inner?: number } {
  switch (node.shapeType) {
    case "ellipse":
      return { form: "ellipse" };
    case "diamond":
      return { form: "diamond" };
    case "triangle":
      return { form: "triangle" };
    case "hexagon":
      return { form: "polygon", sides: 6 };
    case "polygon":
      return { form: "polygon", sides: Math.max(3, Math.min(12, node.sides ?? 5)) };
    case "star":
      return { form: "star", sides: Math.max(4, Math.min(12, node.starPoints ?? 5)), inner: node.starInnerRadiusRatio ?? 0.45 };
    case "parallelogram":
      return { form: "parallelogram" };
    case "trapezoid":
      return { form: "trapezoid" };
    case "cross":
      return { form: "plus" };
    case "callout":
      return { form: "bubble" };
    case "step":
      return { form: "chevron" };
    default:
      return { form: "rect" };
  }
}

function resolveNodeText(node: WhiteboardNode): string {
  if (node.shapeType === "mindmapChecklist" && node.mindmapItems?.length) {
    return node.mindmapItems.map((it) => `${it.checked ? "✓" : "○"} ${it.text}`).join("\n");
  }
  if (node.shapeType === "mindmapLinksGroup" && node.mindmapItems?.length) {
    return node.mindmapItems.map((it) => `↗ ${it.text}`).join("\n");
  }
  return (node.text ?? "").trim();
}

function computeCameraForBox(
  box: { minX: number; minY: number; maxX: number; maxY: number },
  stageW: number,
  maxZoom = 1.48,
  padFactor = 1.32
): StageCamera {
  const bw = Math.max(120, box.maxX - box.minX);
  const bh = Math.max(80, box.maxY - box.minY);
  const zoom = Math.min(maxZoom, Math.max(1.04, Math.min(stageW / (bw * padFactor), STAGE_HEIGHT / (bh * padFactor))));
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  // Clamp pan gently so the stage never floats far off-frame
  const maxPanX = Math.max(0, (stageW - stageW / zoom) * 0.5 + stageW * 0.08);
  const maxPanY = Math.max(0, (STAGE_HEIGHT - STAGE_HEIGHT / zoom) * 0.5 + STAGE_HEIGHT * 0.08);
  const panX = Math.round(Math.max(-maxPanX, Math.min(maxPanX, cx - stageW / 2)));
  const panY = Math.round(Math.max(-maxPanY, Math.min(maxPanY, cy - STAGE_HEIGHT / 2)));
  return { zoom: Math.round(zoom * 100) / 100, panX, panY, tilt: 0 };
}

/**
 * Converts a Briefcast Whiteboard (Mind Map, Flowchart, System Architecture, Kanban, etc.) into a
 * 1:1 visually faithful, multi-beat animated StageScene preserving exact positions, fill/stroke
 * colors, typography, curved/dashed Bezier connectors with draw-on motion, and canvas theme.
 */
export function sceneFromWhiteboardMindmap(
  wb: WhiteboardDocument,
  opts: StageImportOptions & { pageId?: string }
): StageScene {
  const page: WhiteboardPage | undefined =
    wb.pages.find((p) => p.id === (opts.pageId ?? wb.activePageId)) ?? wb.pages[0];

  if (!page || (page.nodes.length === 0 && page.edges.length === 0)) {
    return sceneFromOutline(wb.name || "Mind Map", ["Topic 1", "Topic 2", "Topic 3"], opts);
  }

  const stageW = opts.width;
  const theme = resolveCanvasTheme(wb.canvasTheme);
  const gridStyle = wb.gridStyle ?? (wb.showGrid === false ? "none" : "dots");
  const bgPattern = gridStyle === "lines" ? "grid" : gridStyle === "none" ? "none" : "dots";

  const background: StageBackground = {
    kind: "color",
    color: theme.bg,
    pattern: bgPattern,
    patternSize: 34,
    patternOpacity: theme.isDark ? 0.28 : 0.24,
    patternColor: theme.isDark ? "#94a3b8" : "#64748b",
  };

  // Respect collapsed Mind Map subtrees so hidden nodes stay hidden in the video too
  const collapsed = getCollapsedState(page.nodes, page.edges);
  const visibleNodes = page.nodes.filter((n) => !collapsed.hiddenNodeIds.has(n.id));
  const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
  const nodesById = new Map(visibleNodes.map((n) => [n.id, n]));
  const visibleEdges = page.edges.filter((ed) => {
    if (collapsed.hiddenEdgeIds.has(ed.id)) return false;
    if (ed.source.nodeId && !visibleNodeIds.has(ed.source.nodeId)) return false;
    if (ed.target.nodeId && !visibleNodeIds.has(ed.target.nodeId)) return false;
    return true;
  });

  if (visibleNodes.length === 0) {
    return sceneFromOutline(wb.name || "Mind Map", ["Topic 1", "Topic 2", "Topic 3"], opts);
  }

  // 1. Compute exact document bounding box across all visible nodes & edges
  let docMinX = Infinity;
  let docMinY = Infinity;
  let docMaxX = -Infinity;
  let docMaxY = -Infinity;
  for (const n of visibleNodes) {
    if (n.x < docMinX) docMinX = n.x;
    if (n.y < docMinY) docMinY = n.y;
    if (n.x + n.width > docMaxX) docMaxX = n.x + n.width;
    if (n.y + n.height > docMaxY) docMaxY = n.y + n.height;
  }
  const resolvedEdges = visibleEdges.map((edge) => {
    const endpoints = resolveEdgeEndpoints(edge, nodesById);
    const box = edgeBoundingBox(
      endpoints.source,
      endpoints.target,
      edge.routing,
      edge.curveBow ?? DEFAULT_CURVE_BOW,
      edge.waypoints ?? []
    );
    if (box.x < docMinX) docMinX = box.x;
    if (box.y < docMinY) docMinY = box.y;
    if (box.x + box.width > docMaxX) docMaxX = box.x + box.width;
    if (box.y + box.height > docMaxY) docMaxY = box.y + box.height;
    return { edge, endpoints };
  });

  const docW = Math.max(80, docMaxX - docMinX);
  const docH = Math.max(80, docMaxY - docMinY);
  const padX = Math.round(stageW * 0.055);
  const padY = Math.round(STAGE_HEIGHT * 0.08);
  const scale = Math.min((stageW - padX * 2) / docW, (STAGE_HEIGHT - padY * 2) / docH, 1.85);
  const offsetX = (stageW - docW * scale) / 2 - docMinX * scale;
  const offsetY = (STAGE_HEIGHT - docH * scale) / 2 - docMinY * scale;

  const sx = (x: number) => x * scale + offsetX;
  const sy = (y: number) => y * scale + offsetY;
  const sl = (v: number) => v * scale;

  // Stage-space bounding box lookup per node ID (used for camera framing & directional arrival)
  const nodeStageBox = new Map<string, { x: number; y: number; w: number; h: number; cx: number; cy: number }>();
  for (const n of visibleNodes) {
    const x = sx(n.x);
    const y = sy(n.y);
    const w = Math.max(12, sl(n.width));
    const h = Math.max(12, sl(n.height));
    nodeStageBox.set(n.id, { x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
  }

  // 2. Analyze graph topology (find root & branch subtrees for hierarchical Mind Map / Flow choreography)
  const nonFrameNodes = visibleNodes.filter((n) => !isArtboardNode(n));
  const frameNodes = visibleNodes.filter((n) => isArtboardNode(n));

  const outEdgesByNode = new Map<string, { edge: WhiteboardEdge; targetId: string }[]>();
  const inDegree = new Map<string, number>();
  for (const { edge } of resolvedEdges) {
    const s = edge.source.nodeId;
    const t = edge.target.nodeId;
    if (!s || !t || s === t || !nodesById.has(s) || !nodesById.has(t)) continue;
    const list = outEdgesByNode.get(s) ?? [];
    list.push({ edge, targetId: t });
    outEdgesByNode.set(s, list);
    inDegree.set(t, (inDegree.get(t) ?? 0) + 1);
  }

  // Pick primary root (prefer mindmapTopic with in-degree 0, then highest out-degree)
  const rootCandidates = [...nonFrameNodes].sort((a, b) => {
    const aIsTopic = a.shapeType === "mindmapTopic" ? 1 : 0;
    const bIsTopic = b.shapeType === "mindmapTopic" ? 1 : 0;
    const aZeroIn = (inDegree.get(a.id) ?? 0) === 0 ? 1 : 0;
    const bZeroIn = (inDegree.get(b.id) ?? 0) === 0 ? 1 : 0;
    const scoreA = aIsTopic * 2 + aZeroIn;
    const scoreB = bIsTopic * 2 + bZeroIn;
    if (scoreA !== scoreB) return scoreB - scoreA;
    return (outEdgesByNode.get(b.id)?.length ?? 0) - (outEdgesByNode.get(a.id)?.length ?? 0);
  });

  const primaryRoot = rootCandidates[0];
  const rootOutEdges = primaryRoot ? outEdgesByNode.get(primaryRoot.id) ?? [] : [];
  const isRadialMindmap = Boolean(
    primaryRoot &&
      rootOutEdges.length >= 2 &&
      (isMindmapNode(primaryRoot) || rootOutEdges.some((e) => isMindmapNode(nodesById.get(e.targetId)!)))
  );

  // 3. Build 1:1 StageElements for frames, edges, and nodes
  const frameElements: StageElement[] = [];
  const edgeElements: StageElement[] = [];
  const nodeElements: StageElement[] = [];
  const labelElements: StageElement[] = [];

  // Map Whiteboard IDs -> primary StageElement ID (so live connectors can bind directly to cards!)
  const nodePrimaryStageId = new Map<string, string>();
  const nodeToStageIds = new Map<string, string[]>();
  const edgeToStageIds = new Map<string, string[]>();
  const elementById = new Map<string, StageElement>();

  const registerEl = (el: StageElement, bucket: StageElement[], map?: Map<string, string[]>, key?: string) => {
    bucket.push(el);
    elementById.set(el.id, el);
    if (map && key) {
      const arr = map.get(key) ?? [];
      arr.push(el.id);
      map.set(key, arr);
    }
  };

  // Pre-assign stable StageElement IDs for every visible Whiteboard node so live connectors can
  // reference their exact `from` and `to` Stage elements and automatically follow them on drag!
  for (const n of visibleNodes) {
    nodePrimaryStageId.set(n.id, uid());
  }

  // 3a. Artboard frames
  for (const frame of frameNodes) {
    const box = nodeStageBox.get(frame.id)!;
    const fill = resolveNodeFill(frame);
    const frameEl: StageElement = {
      id: nodePrimaryStageId.get(frame.id) ?? uid(),
      kind: "shape",
      name: frame.text || "Frame",
      shape: {
        radius: Math.round((frame.cornerRadius ?? 14) * scale),
        stroke:
          frame.strokeWidth > 0
            ? { color: frame.strokeColor, width: Math.max(1.5, sl(frame.strokeWidth)), align: "inside" }
            : undefined,
      },
      enter: { dx: 0, dy: 12, scale: 0.98, blur: 4 },
      props: defaultStageProps({
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.w),
        height: Math.round(box.h),
        color: fill ?? "transparent",
        opacity: frame.opacity ?? 1,
        visible: false,
      }),
    };
    registerEl(frameEl, frameElements, nodeToStageIds, frame.id);

    if (frame.text?.trim()) {
      const labelEl: StageElement = {
        id: uid(),
        kind: "text",
        name: `${frame.text} label`,
        fit: "hug",
        textLook: {
          fontFamily: "inter-semibold",
          fontSize: Math.max(15, Math.round(13 * scale)),
          textAlign: "left",
        },
        enter: { dx: 0, dy: 6, scale: 1, blur: 2 },
        props: defaultStageProps({
          x: Math.round(box.x + 8),
          y: Math.round(box.y - Math.max(24, 22 * scale)),
          width: Math.round(box.w),
          height: Math.round(24 * scale),
          text: frame.text.trim(),
          color: theme.isDark ? "#cbd5e1" : "#475569",
          visible: false,
        }),
      };
      registerEl(labelEl, labelElements, nodeToStageIds, frame.id);
    }
  }

  // 3b. Connectors:
  // Edges anchored between two Whiteboard nodes become LIVE element-anchored `kind: "connector"`
  // elements so dragging ANY shape on the Stage automatically pulls & flexes all attached S-Bezier
  // and orthogonal connectors in real time! Free-floating unanchored edges stay `kind: "path"`.
  for (const { edge, endpoints } of resolvedEdges) {
    const { source, target } = endpoints;
    const thick = Math.max(2.4, Math.round(sl(edge.strokeWidth || 2) * 10) / 10);
    const fromStageId = edge.source.nodeId ? nodePrimaryStageId.get(edge.source.nodeId) : undefined;
    const toStageId = edge.target.nodeId ? nodePrimaryStageId.get(edge.target.nodeId) : undefined;
    const hasCustomWaypoints = Boolean(edge.waypoints && edge.waypoints.length > 0);

    if (fromStageId && toStageId && !hasCustomWaypoints) {
      const srcLabel = (nodesById.get(edge.source.nodeId!)?.text ?? "").trim().slice(0, 16);
      const tgtLabel = (nodesById.get(edge.target.nodeId!)?.text ?? "").trim().slice(0, 16);
      const connName = edge.label?.trim()
        ? `Link · ${edge.label.trim()}`
        : srcLabel && tgtLabel
        ? `${srcLabel} → ${tgtLabel}`
        : "Connector";
      const connStyle: "solid" | "dots" | "dashes" =
        edge.strokeStyle === "dashed" ? "dashes" : edge.strokeStyle === "dotted" ? "dots" : "solid";
      const connEl: StageElement = {
        id: uid(),
        kind: "connector",
        name: connName,
        connector: {
          from: fromStageId,
          to: toStageId,
          style: connStyle,
          thickness: thick,
          gap: 0,
          routing: edge.routing,
          endArrow: edge.endArrowType && edge.endArrowType !== "none" ? "triangle" : "none",
        },
        easing: "expoOut",
        easeDuration: 0.48,
        enter: { ...CONNECTOR_ENTER, opacity: 1 },
        props: defaultStageProps({
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          color: edge.strokeColor || "#2563eb",
          opacity: edge.opacity ?? 1,
          visible: false,
          draw: 1,
        }),
      };
      registerEl(connEl, edgeElements, edgeToStageIds, edge.id);

      if (edge.label?.trim()) {
        const mid = edgePointAtFraction(
          source,
          target,
          edge.routing,
          edge.curveBow ?? DEFAULT_CURVE_BOW,
          [],
          edge.labelPosition ?? 0.5
        );
        const fontSize = Math.max(14, Math.round((edge.labelFontSize ?? 13) * scale));
        const badgeW = Math.max(64, Math.round(edge.label.length * fontSize * 0.68 + 20));
        const badgeH = Math.round(fontSize * 1.55);
        const labelEl: StageElement = {
          id: uid(),
          kind: "text",
          name: `Label · ${edge.label}`,
          fit: "hug",
          textLook: {
            fontFamily: edge.labelBold ? "inter-bold" : "inter-semibold",
            fontSize,
            textAlign: "center",
            verticalAlign: "middle",
            backgroundColor: edge.labelShowBackground === false ? theme.bg : edge.labelBackgroundColor ?? theme.bg,
            cornerStyle: "rounded",
            cornerRadius: 6,
            paddingX: 8,
            paddingY: 3,
          },
          enter: { dx: 0, dy: 4, scale: 0.9, blur: 2 },
          props: defaultStageProps({
            x: Math.round(sx(mid.x) - badgeW / 2),
            y: Math.round(sy(mid.y) - badgeH / 2),
            width: badgeW,
            height: badgeH,
            text: edge.label.trim(),
            color: edge.labelColor ?? (theme.isDark ? "#e2e8f0" : "#334155"),
            visible: false,
          }),
        };
        registerEl(labelEl, labelElements, edgeToStageIds, edge.id);
      }
      continue;
    }

    const pad = Math.max(18, Math.ceil(thick * 3));
    const dash: [number, number] | undefined =
      edge.strokeStyle === "dashed"
        ? [Math.max(8, Math.round(10 * scale)), Math.max(6, Math.round(7 * scale))]
        : edge.strokeStyle === "dotted"
        ? [Math.max(2.5, Math.round(2.5 * scale)), Math.max(6, Math.round(6 * scale))]
        : undefined;

    const waypoints = edge.waypoints ?? [];
    let rawPoints: { x: number; y: number; cx1?: number; cy1?: number; cx2?: number; cy2?: number }[] = [];
    let endTangentAngleDeg = 0;

    if (waypoints.length > 0) {
      const poly = [{ x: sx(source.x), y: sy(source.y) }, ...waypoints.map((wp) => ({ x: sx(wp.x), y: sy(wp.y) })), { x: sx(target.x), y: sy(target.y) }];
      rawPoints = poly.map((p) =>
        edge.routing === "curved"
          ? { x: p.x, y: p.y }
          : { x: p.x, y: p.y, cx1: p.x, cy1: p.y, cx2: p.x, cy2: p.y }
      );
      const prev = poly[poly.length - 2];
      const last = poly[poly.length - 1];
      endTangentAngleDeg = (Math.atan2(last.y - prev.y, last.x - prev.x) * 180) / Math.PI;
    } else if (edge.routing === "curved") {
      const { c1, c2 } = wbCurveControlPoints(source, target, edge.curveBow ?? DEFAULT_CURVE_BOW);
      const p0 = { x: sx(source.x), y: sy(source.y) };
      const cp1 = { x: sx(c1.x), y: sy(c1.y) };
      const cp2 = { x: sx(c2.x), y: sy(c2.y) };
      const p1 = { x: sx(target.x), y: sy(target.y) };
      rawPoints = [
        { x: p0.x, y: p0.y, cx1: cp1.x, cy1: cp1.y },
        { x: p1.x, y: p1.y, cx2: cp2.x, cy2: cp2.y },
      ];
      endTangentAngleDeg = (Math.atan2(p1.y - cp2.y, p1.x - cp2.x) * 180) / Math.PI;
    } else if (edge.routing === "straight") {
      const p0 = { x: sx(source.x), y: sy(source.y) };
      const p1 = { x: sx(target.x), y: sy(target.y) };
      rawPoints = [
        { x: p0.x, y: p0.y, cx1: p0.x, cy1: p0.y },
        { x: p1.x, y: p1.y, cx2: p1.x, cy2: p1.y },
      ];
      endTangentAngleDeg = (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI;
    } else {
      const ortho = wbOrthogonalPoints(source, target).map((p) => ({ x: sx(p.x), y: sy(p.y) }));
      rawPoints = ortho.map((p) => ({ x: p.x, y: p.y, cx1: p.x, cy1: p.y, cx2: p.x, cy2: p.y }));
      const prev = ortho[ortho.length - 2] ?? ortho[0];
      const last = ortho[ortho.length - 1];
      endTangentAngleDeg = (Math.atan2(last.y - prev.y, last.x - prev.x) * 180) / Math.PI;
    }

    // Compute exact bounding box enclosing all anchor & control points
    let pMinX = Infinity, pMinY = Infinity, pMaxX = -Infinity, pMaxY = -Infinity;
    const include = (x?: number, y?: number) => {
      if (x === undefined || y === undefined) return;
      if (x < pMinX) pMinX = x;
      if (x > pMaxX) pMaxX = x;
      if (y < pMinY) pMinY = y;
      if (y > pMaxY) pMaxY = y;
    };
    for (const p of rawPoints) {
      include(p.x, p.y);
      include(p.cx1, p.cy1);
      include(p.cx2, p.cy2);
    }

    const bx = pMinX - pad;
    const by = pMinY - pad;
    const bw = Math.max(pad * 2, pMaxX - pMinX + pad * 2);
    const bh = Math.max(pad * 2, pMaxY - pMinY + pad * 2);

    const normPoints: StagePathPoint[] = rawPoints.map((p) => ({
      x: (p.x - bx) / bw,
      y: (p.y - by) / bh,
      ...(p.cx1 !== undefined ? { cx1: (p.cx1 - bx) / bw } : {}),
      ...(p.cy1 !== undefined ? { cy1: (p.cy1 - by) / bh } : {}),
      ...(p.cx2 !== undefined ? { cx2: (p.cx2 - bx) / bw } : {}),
      ...(p.cy2 !== undefined ? { cy2: (p.cy2 - by) / bh } : {}),
    }));

    const pathEl: StageElement = {
      id: uid(),
      kind: "path",
      name: edge.label ? `Connector · ${edge.label}` : "Connector",
      path: {
        points: normPoints,
        thickness: thick,
        caps: "round",
        ...(dash ? { dash } : {}),
      },
      easing: "expoOut",
      easeDuration: 0.48,
      enter: { ...PATH_ENTER },
      props: defaultStageProps({
        x: bx,
        y: by,
        width: bw,
        height: bh,
        color: edge.strokeColor || "#2563eb",
        opacity: edge.opacity ?? 1,
        visible: false,
        trimStart: 0,
        trimEnd: 1,
      }),
    };
    registerEl(pathEl, edgeElements, edgeToStageIds, edge.id);

    // Optional crisp vector arrowhead at target end for flowcharts / architecture diagrams
    if (edge.endArrowType && edge.endArrowType !== "none") {
      const tipSize = Math.max(12, Math.round(thick * 4.2));
      const tx = sx(target.x);
      const ty = sy(target.y);
      const arrowEl: StageElement = {
        id: uid(),
        kind: "shape",
        name: "Arrowhead",
        enter: { dx: 0, dy: 0, scale: 0.2, blur: 0 },
        easing: "backOut",
        easeDuration: 0.22,
        props: defaultStageProps({
          x: tx - tipSize / 2,
          y: ty - tipSize / 2,
          width: tipSize,
          height: tipSize,
          form: "triangle",
          // Stage triangle points UP (-90deg), so rotate by tangent + 90deg to point along path
          rotation: Math.round(endTangentAngleDeg + 90),
          color: edge.strokeColor || "#2563eb",
          visible: false,
        }),
      };
      registerEl(arrowEl, edgeElements, edgeToStageIds, edge.id);
    }

    // Optional connector label badge at exact midpoint
    if (edge.label?.trim()) {
      const mid = edgePointAtFraction(
        source,
        target,
        edge.routing,
        edge.curveBow ?? DEFAULT_CURVE_BOW,
        waypoints,
        edge.labelPosition ?? 0.5
      );
      const fontSize = Math.max(14, Math.round((edge.labelFontSize ?? 13) * scale));
      const badgeW = Math.max(64, Math.round(edge.label.length * fontSize * 0.68 + 20));
      const badgeH = Math.round(fontSize * 1.55);
      const labelEl: StageElement = {
        id: uid(),
        kind: "text",
        name: `Label · ${edge.label}`,
        fit: "hug",
        textLook: {
          fontFamily: edge.labelBold ? "inter-bold" : "inter-semibold",
          fontSize,
          textAlign: "center",
          verticalAlign: "middle",
          backgroundColor: edge.labelShowBackground === false ? theme.bg : edge.labelBackgroundColor ?? theme.bg,
          cornerStyle: "rounded",
          cornerRadius: 6,
          paddingX: 8,
          paddingY: 3,
        },
        enter: { dx: 0, dy: 4, scale: 0.9, blur: 2 },
        props: defaultStageProps({
          x: Math.round(sx(mid.x) - badgeW / 2),
          y: Math.round(sy(mid.y) - badgeH / 2),
          width: badgeW,
          height: badgeH,
          text: edge.label.trim(),
          color: edge.labelColor ?? (theme.isDark ? "#e2e8f0" : "#334155"),
          visible: false,
        }),
      };
      registerEl(labelEl, labelElements, edgeToStageIds, edge.id);
    }
  }

  // 3c. Shapes, Mind Map cards, Text, and Freehand strokes
  const rootCenter = primaryRoot ? nodeStageBox.get(primaryRoot.id)! : { cx: stageW / 2, cy: STAGE_HEIGHT / 2 };

  for (const node of nonFrameNodes) {
    const box = nodeStageBox.get(node.id)!;
    const text = resolveNodeText(node);

    if (node.shapeType === "freehand" && node.points && node.points.length >= 2) {
      const pad = Math.max(12, Math.ceil(sl(node.strokeWidth || 2.5) * 2));
      const bx = box.x - pad;
      const by = box.y - pad;
      const bw = Math.max(pad * 2, box.w + pad * 2);
      const bh = Math.max(pad * 2, box.h + pad * 2);
      const pts: StagePathPoint[] = node.points.map((p) => ({
        x: (box.x + p.x * box.w - bx) / bw,
        y: (box.y + p.y * box.h - by) / bh,
      }));
      const inkEl: StageElement = {
        id: nodePrimaryStageId.get(node.id) ?? uid(),
        kind: "path",
        name: "Ink Stroke",
        path: {
          points: pts,
          thickness: Math.max(2, sl(node.strokeWidth || 2.5)),
          caps: "round",
        },
        easing: "expoOut",
        easeDuration: 0.5,
        enter: { ...PATH_ENTER },
        props: defaultStageProps({
          x: bx,
          y: by,
          width: bw,
          height: bh,
          color: node.strokeColor || "#111111",
          opacity: node.freehandHighlighter ? 0.42 : node.opacity ?? 1,
          visible: false,
          trimStart: 0,
          trimEnd: 1,
        }),
      };
      registerEl(inkEl, nodeElements, nodeToStageIds, node.id);
      continue;
    }

    if (node.shapeType === "text") {
      const isBold = node.fontWeight === "bold";
      const txtEl: StageElement = {
        id: nodePrimaryStageId.get(node.id) ?? uid(),
        kind: "text",
        name: text.slice(0, 28) || "Text",
        textLook: {
          fontFamily: isBold ? "inter-bold" : "inter-medium",
          fontSize: Math.max(14, Math.round((node.fontSize || 16) * scale)),
          bold: isBold,
          italic: node.fontStyle === "italic",
          textAlign: node.textAlign ?? "left",
          verticalAlign: node.verticalAlign ?? "top",
          lineHeight: 1.25,
        },
        enter: { dx: 0, dy: 12, scale: 0.96, blur: 4 },
        props: defaultStageProps({
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.w),
          height: Math.round(box.h),
          rotation: node.rotation ?? 0,
          text,
          color: node.fontColor || (theme.isDark ? "#f8fafc" : "#111827"),
          opacity: node.opacity ?? 1,
          visible: false,
        }),
      };
      registerEl(txtEl, nodeElements, nodeToStageIds, node.id);
      continue;
    }

    // Standard Shape / Mind Map Topic / Subtopic / Sticky Note / Card
    const fill = resolveNodeFill(node);
    const { form, sides, inner } = mapWhiteboardShapeToStageForm(node);
    const isBold = node.fontWeight === "bold" || node.shapeType === "mindmapTopic";
    const radius =
      form === "rect"
        ? Math.round((node.cornerRadius ?? (isMindmapNode(node) ? 10 : 8)) * scale)
        : Math.round((node.cornerRadius ?? 0) * scale);

    // Directional arrival: cards glide smoothly outward from the Central Idea / root!
    const dirX = box.cx - rootCenter.cx;
    const dirY = box.cy - rootCenter.cy;
    const dirLen = Math.hypot(dirX, dirY);
    const enterDx = node.id === primaryRoot?.id || dirLen < 10 ? 0 : Math.round((-dirX / dirLen) * 26);
    const enterDy = node.id === primaryRoot?.id ? 14 : dirLen < 10 ? 12 : Math.round((-dirY / dirLen) * 16);

    const strokeDash =
      node.strokeStyle === "dashed"
        ? { style: "dash" as const, length: Math.max(8, Math.round(10 * scale)), gap: Math.max(5, Math.round(6 * scale)) }
        : node.strokeStyle === "dotted"
        ? { style: "dot" as const, length: Math.max(2, Math.round(2.5 * scale)), gap: Math.max(5, Math.round(6 * scale)) }
        : undefined;

    const cardEl: StageElement = {
      id: nodePrimaryStageId.get(node.id) ?? uid(),
      kind: "shape",
      name: text.slice(0, 30) || node.shapeType,
      shape: {
        radius,
        stroke:
          node.strokeWidth > 0 && node.strokeColor && node.strokeColor !== "transparent"
            ? {
                color: node.strokeColor,
                width: Math.max(1.8, Math.round(sl(node.strokeWidth) * 10) / 10),
                align: "inside",
                ...(strokeDash ? { dash: strokeDash } : {}),
              }
            : undefined,
        shadow:
          node.shadowEnabled !== false && fill
            ? {
                color: theme.isDark ? "rgba(0,0,0,0.42)" : "rgba(15,23,42,0.09)",
                blur: Math.round((node.shadowBlur ?? 12) * scale),
                y: Math.round((node.shadowOffsetY ?? 4) * scale),
              }
            : undefined,
      },
      textLook: text
        ? {
            fontFamily: isBold ? "inter-bold" : "inter-medium",
            fontSize: Math.max(14, Math.round((node.fontSize || 15) * scale)),
            color: node.fontColor || "#111111",
            bold: isBold,
            italic: node.fontStyle === "italic",
            textAlign: node.textAlign ?? "center",
            verticalAlign: node.verticalAlign ?? "middle",
            paddingX: Math.max(10, Math.round(14 * scale)),
            paddingY: Math.max(6, Math.round(8 * scale)),
            lineHeight: 1.22,
          }
        : undefined,
      enter: {
        dx: enterDx,
        dy: enterDy,
        scale: node.id === primaryRoot?.id ? 0.86 : 0.91,
        blur: 4,
      },
      props: defaultStageProps({
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.round(box.w),
        height: Math.round(box.h),
        form,
        ...(sides !== undefined ? { sides } : {}),
        ...(inner !== undefined ? { inner } : {}),
        radius,
        rotation: node.rotation ?? 0,
        color: fill ?? "transparent",
        ...(text ? { text } : {}),
        opacity: node.opacity ?? 1,
        visible: false,
      }),
    };
    registerEl(cardEl, nodeElements, nodeToStageIds, node.id);
  }

  // 4. Choreograph multi-beat reveals with exact curve draw-on -> card pop-in timing & smart camera glides
  const beats: StageBeat[] = [];
  const revealedNodes = new Set<string>();
  const revealedEdges = new Set<string>();

  const setDelayOnIds = (ids: string[] | undefined, delaySec: number) => {
    if (!ids) return;
    for (const id of ids) {
      const el = elementById.get(id);
      if (el) el.delay = Math.round(delaySec * 100) / 100;
    }
  };

  if (isRadialMindmap && primaryRoot) {
    // Beat 0: Zoom cleanly onto Central Idea (plus any background frames)
    const beat0Changes: StageBeat["changes"] = {};
    for (const f of frameNodes) {
      revealedNodes.add(f.id);
      for (const sid of nodeToStageIds.get(f.id) ?? []) beat0Changes[sid] = { visible: true };
    }
    revealedNodes.add(primaryRoot.id);
    setDelayOnIds(nodeToStageIds.get(primaryRoot.id), 0.06);
    for (const sid of nodeToStageIds.get(primaryRoot.id) ?? []) beat0Changes[sid] = { visible: true };

    const rBox = nodeStageBox.get(primaryRoot.id)!;
    beats.push({
      id: uid(),
      hold: 1.5,
      sound: "whoosh",
      camera: computeCameraForBox(
        { minX: rBox.x - 160, minY: rBox.y - 120, maxX: rBox.x + rBox.w + 160, maxY: rBox.y + rBox.h + 120 },
        stageW,
        1.52,
        1.55
      ),
      changes: beat0Changes,
    });

    // Order top-level branches in natural clockwise visual order: Top-Left -> Top-Right -> Bottom-Right -> Bottom-Left
    const orderedBranches = [...rootOutEdges].sort((a, b) => {
      const ba = nodeStageBox.get(a.targetId)!;
      const bb = nodeStageBox.get(b.targetId)!;
      const angleA = Math.atan2(ba.cy - rBox.cy, ba.cx - rBox.cx);
      const angleB = Math.atan2(bb.cy - rBox.cy, bb.cx - rBox.cx);
      // Shift angle so Top-Left (-3pi/4) comes first and runs clockwise
      const normAngle = (ang: number) => (ang + Math.PI * 1.15 + Math.PI * 2) % (Math.PI * 2);
      return normAngle(angleA) - normAngle(angleB);
    });

    for (const br of orderedBranches) {
      if (revealedNodes.has(br.targetId)) continue;
      const changes: StageBeat["changes"] = {};

      // Reveal root -> branch curve first (0.04s), then branch card (0.28s)
      revealedEdges.add(br.edge.id);
      setDelayOnIds(edgeToStageIds.get(br.edge.id), 0.04);
      for (const sid of edgeToStageIds.get(br.edge.id) ?? []) changes[sid] = { visible: true };

      revealedNodes.add(br.targetId);
      setDelayOnIds(nodeToStageIds.get(br.targetId), 0.26);
      for (const sid of nodeToStageIds.get(br.targetId) ?? []) changes[sid] = { visible: true };

      // BFS all descendants of this branch sorted top-to-bottom so child curves draw sequentially!
      const subtreeNodeIds: string[] = [br.targetId];
      const queue: { id: string; depth: number }[] = [{ id: br.targetId, depth: 0 }];
      let childSeq = 0;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const outgoing = [...(outEdgesByNode.get(cur.id) ?? [])].sort((a, b) => {
          const ba = nodeStageBox.get(a.targetId);
          const bb = nodeStageBox.get(b.targetId);
          return (ba?.cy ?? 0) - (bb?.cy ?? 0);
        });
        for (const next of outgoing) {
          if (!revealedEdges.has(next.edge.id)) {
            revealedEdges.add(next.edge.id);
            const edgeDelay = 0.44 + cur.depth * 0.24 + childSeq * 0.1;
            setDelayOnIds(edgeToStageIds.get(next.edge.id), edgeDelay);
            for (const sid of edgeToStageIds.get(next.edge.id) ?? []) changes[sid] = { visible: true };
          }
          if (!revealedNodes.has(next.targetId)) {
            revealedNodes.add(next.targetId);
            subtreeNodeIds.push(next.targetId);
            const cardDelay = 0.62 + cur.depth * 0.24 + childSeq * 0.1;
            setDelayOnIds(nodeToStageIds.get(next.targetId), cardDelay);
            for (const sid of nodeToStageIds.get(next.targetId) ?? []) changes[sid] = { visible: true };
            queue.push({ id: next.targetId, depth: cur.depth + 1 });
            childSeq += 1;
          }
        }
      }

      // Frame camera smoothly across Central Idea + this branch + all its children
      let bMinX = rBox.x;
      let bMinY = rBox.y;
      let bMaxX = rBox.x + rBox.w;
      let bMaxY = rBox.y + rBox.h;
      for (const nid of subtreeNodeIds) {
        const nb = nodeStageBox.get(nid);
        if (!nb) continue;
        if (nb.x < bMinX) bMinX = nb.x;
        if (nb.y < bMinY) bMinY = nb.y;
        if (nb.x + nb.w > bMaxX) bMaxX = nb.x + nb.w;
        if (nb.y + nb.h > bMaxY) bMaxY = nb.y + nb.h;
      }

      const holdSec = Math.min(2.6, Math.max(1.75, 1.45 + childSeq * 0.22));
      beats.push({
        id: uid(),
        hold: Math.round(holdSec * 10) / 10,
        sound: "pop",
        camera: computeCameraForBox({ minX: bMinX, minY: bMinY, maxX: bMaxX, maxY: bMaxY }, stageW, 1.38, 1.24),
        changes,
      });
    }

    // Final Hero Overview beat: reveal any remaining unconnected items & pull back to 100%
    const finalChanges: StageBeat["changes"] = {};
    for (const n of visibleNodes) {
      if (revealedNodes.has(n.id)) continue;
      revealedNodes.add(n.id);
      for (const sid of nodeToStageIds.get(n.id) ?? []) finalChanges[sid] = { visible: true };
    }
    for (const { edge } of resolvedEdges) {
      if (revealedEdges.has(edge.id)) continue;
      revealedEdges.add(edge.id);
      for (const sid of edgeToStageIds.get(edge.id) ?? []) finalChanges[sid] = { visible: true };
    }
    beats.push({
      id: uid(),
      hold: 2.6,
      sound: "swoosh",
      camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 },
      changes: finalChanges,
    });
  } else {
    // General Flowchart / Architecture / Kanban / Freeform Whiteboard:
    // Group non-frame items into 2..5 clean spatial stages (top-to-bottom or left-to-right)
    const landscapeFlow = docW >= docH * 1.15;
    const sortedNodes = [...nonFrameNodes].sort((a, b) => {
      const ba = nodeStageBox.get(a.id)!;
      const bb = nodeStageBox.get(b.id)!;
      return landscapeFlow ? ba.cx - bb.cx || ba.cy - bb.cy : ba.cy - bb.cy || ba.cx - bb.cx;
    });

    const stageCount = Math.max(1, Math.min(4, Math.ceil(sortedNodes.length / 4)));
    const chunkSize = Math.ceil(sortedNodes.length / stageCount);

    for (let sIdx = 0; sIdx < stageCount; sIdx++) {
      const chunk = sortedNodes.slice(sIdx * chunkSize, (sIdx + 1) * chunkSize);
      const changes: StageBeat["changes"] = {};
      if (sIdx === 0) {
        for (const f of frameNodes) {
          revealedNodes.add(f.id);
          for (const sid of nodeToStageIds.get(f.id) ?? []) changes[sid] = { visible: true };
        }
      }
      chunk.forEach((n, idx) => {
        revealedNodes.add(n.id);
        setDelayOnIds(nodeToStageIds.get(n.id), 0.08 + idx * 0.1);
        for (const sid of nodeToStageIds.get(n.id) ?? []) changes[sid] = { visible: true };
      });
      // Reveal any edges whose endpoints are now both visible
      let edgeIdx = 0;
      for (const { edge } of resolvedEdges) {
        if (revealedEdges.has(edge.id)) continue;
        const sReady = !edge.source.nodeId || revealedNodes.has(edge.source.nodeId);
        const tReady = !edge.target.nodeId || revealedNodes.has(edge.target.nodeId);
        if (sReady && tReady) {
          revealedEdges.add(edge.id);
          setDelayOnIds(edgeToStageIds.get(edge.id), 0.18 + edgeIdx * 0.08);
          for (const sid of edgeToStageIds.get(edge.id) ?? []) changes[sid] = { visible: true };
          edgeIdx += 1;
        }
      }

      let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
      for (const n of chunk) {
        const nb = nodeStageBox.get(n.id)!;
        if (nb.x < cMinX) cMinX = nb.x;
        if (nb.y < cMinY) cMinY = nb.y;
        if (nb.x + nb.w > cMaxX) cMaxX = nb.x + nb.w;
        if (nb.y + nb.h > cMaxY) cMaxY = nb.y + nb.h;
      }

      beats.push({
        id: uid(),
        hold: 1.85,
        sound: sIdx === 0 ? "whoosh" : "pop",
        camera:
          stageCount > 1 && Number.isFinite(cMinX)
            ? computeCameraForBox({ minX: cMinX, minY: cMinY, maxX: cMaxX, maxY: cMaxY }, stageW, 1.32, 1.35)
            : { zoom: 1, panX: 0, panY: 0, tilt: 0 },
        changes,
      });
    }

    // Final full-diagram overview beat
    const finalChanges: StageBeat["changes"] = {};
    for (const { edge } of resolvedEdges) {
      if (revealedEdges.has(edge.id)) continue;
      revealedEdges.add(edge.id);
      for (const sid of edgeToStageIds.get(edge.id) ?? []) finalChanges[sid] = { visible: true };
    }
    if (stageCount > 1 || Object.keys(finalChanges).length > 0) {
      beats.push({
        id: uid(),
        hold: 2.5,
        sound: "swoosh",
        camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 },
        changes: finalChanges,
      });
    }
  }

  // Stacking order: Artboard frames -> Connectors (under cards) -> Cards/Shapes -> Labels
  const elements: StageElement[] = [
    ...frameElements,
    ...edgeElements,
    ...nodeElements,
    ...labelElements,
  ];

  return {
    id: opts.id ?? uid(),
    name: (wb.name || primaryRoot?.text || "Whiteboard").slice(0, 32),
    startTime: Math.max(0, opts.startTime),
    layer: opts.layer,
    width: stageW,
    height: STAGE_HEIGHT,
    background,
    elements,
    beats,
    spring: "snappy",
    stagger: 0.04,
    wordStagger: 0.04,
    beatSound: "pop",
  };
}

// Extracts structured headings & bullet points from a Briefcast Doc's ProseMirror JSON.
interface PmNode {
  type?: string;
  text?: string;
  content?: PmNode[];
}
function pmText(node: PmNode): string {
  if (typeof node.text === "string") return node.text;
  return (node.content ?? []).map(pmText).join("");
}

export async function listImportableWhiteboards(): Promise<WhiteboardSummary[]> {
  try {
    return await invoke<WhiteboardSummary[]>("list_whiteboards");
  } catch {
    return [];
  }
}

export async function importWhiteboardAsScene(id: string, opts: StageImportOptions): Promise<StageScene> {
  const json = await invoke<string>("load_whiteboard", { id });
  const wb = JSON.parse(json) as WhiteboardDocument;
  return sceneFromWhiteboardMindmap(wb, opts);
}

export async function listImportableDocs(): Promise<DocSummary[]> {
  try {
    return await invoke<DocSummary[]>("list_docs");
  } catch {
    return [];
  }
}

export async function importDocAsScene(id: string, docTitle: string, opts: StageImportOptions): Promise<StageScene> {
  const result = await invoke<{ bytes: number[] }>("load_doc", { id });
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, new Uint8Array(result.bytes));
    const json = yXmlFragmentToProsemirrorJSON(ydoc.getXmlFragment("default")) as PmNode;
    let heading = docTitle;
    const bullets: string[] = [];
    const walk = (nodes: PmNode[] | undefined) => {
      for (const n of nodes ?? []) {
        if (n.type === "heading") {
          const t = pmText(n).trim();
          if (t) {
            if (heading === docTitle && bullets.length === 0) heading = t;
            else bullets.push(t);
          }
        } else if (n.type === "listItem" || n.type === "taskItem") {
          const t = pmText(n).trim();
          if (t) bullets.push(t);
        } else if (n.type === "bulletList" || n.type === "orderedList" || n.type === "taskList") {
          walk(n.content);
        } else if (n.type === "paragraph") {
          const t = pmText(n).trim();
          if (t && bullets.length < 6) bullets.push(t);
        }
      }
    };
    walk(json.content);
    return sceneFromOutline(heading || docTitle || "Document Summary", bullets.slice(0, 6), opts);
  } finally {
    ydoc.destroy();
  }
}
