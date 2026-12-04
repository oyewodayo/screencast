// components/whiteboard/WhiteboardSlideThumbnails.tsx
//
// PowerPoint-style docked left slide thumbnail sidebar for Whiteboard decks. Renders crisp,
// lightweight live SVG miniatures of every slide Containment Frame (including backgrounds,
// gradients, shapes, images, connectors, tables, and headings) and glides the canvas smoothly
// to any clicked slide.

import React, { useEffect, useMemo, useRef } from "react";
import { IoListOutline } from "react-icons/io5";
import { resolveEdgeEndpoints } from "../../handlers/whiteboardHandlers";
import {
  resolveFillType,
  resolveGradientStops,
  WhiteboardEdge,
  WhiteboardNode,
} from "../../utils/whiteboardTypes";

export type WhiteboardSlidesViewMode = "strip" | "thumbnails";

interface WhiteboardSlideThumbnailsProps {
  frames: WhiteboardNode[];
  nodes: WhiteboardNode[];
  edges: WhiteboardEdge[];
  activeFrameId: string | null;
  imageSrcFor: (assetFileName: string) => string | undefined;
  onSelectFrame: (frame: WhiteboardNode) => void;
  onSwitchToStrip: () => void;
}

function nodeInsideFrame(node: WhiteboardNode, frame: WhiteboardNode): boolean {
  if (node.id === frame.id || node.shapeType === "artboard") return false;
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  return (
    cx >= frame.x - 4 &&
    cx <= frame.x + frame.width + 4 &&
    cy >= frame.y - 4 &&
    cy <= frame.y + frame.height + 4
  );
}

interface ResolvedPreviewEdge {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeColor: string;
  strokeWidth: number;
}

function edgeInsideFrame(edge: ResolvedPreviewEdge, frame: WhiteboardNode): boolean {
  const cx = (edge.x1 + edge.x2) / 2;
  const cy = (edge.y1 + edge.y2) / 2;
  return (
    cx >= frame.x - 4 &&
    cx <= frame.x + frame.width + 4 &&
    cy >= frame.y - 4 &&
    cy <= frame.y + frame.height + 4
  );
}

function wrapPreviewLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const out: string[] = [];
  const paragraphs = text.replace(/\r/g, "").split("\n");
  for (const para of paragraphs) {
    if (out.length >= maxLines) break;
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (next.length > maxCharsPerLine && cur) {
        out.push(cur);
        if (out.length >= maxLines) break;
        cur = w;
      } else {
        cur = next;
      }
    }
    if (cur && out.length < maxLines) out.push(cur);
  }
  return out;
}

const SlideMiniSvg: React.FC<{
  frame: WhiteboardNode;
  childrenNodes: WhiteboardNode[];
  childrenEdges: ResolvedPreviewEdge[];
  imageSrcFor: (assetFileName: string) => string | undefined;
}> = React.memo(({ frame, childrenNodes, childrenEdges, imageSrcFor }) => {
  const fw = Math.max(1, frame.width);
  const fh = Math.max(1, frame.height);
  const bgFillType = resolveFillType(frame);
  const bgGradId = `thumb-bg-${frame.id}`;

  return (
    <svg
      viewBox={`0 0 ${fw} ${fh}`}
      className="w-full h-full block select-none pointer-events-none"
      preserveAspectRatio="xMidYMid meet"
    >
      <defs>
        {bgFillType === "linear" && (
          <linearGradient
            id={bgGradId}
            gradientTransform={`rotate(${(frame.fillGradientAngle ?? 90) - 90} 0.5 0.5)`}
          >
            {resolveGradientStops(frame).map((stop, si) => (
              <stop key={si} offset={`${Math.round(stop.offset * 100)}%`} stopColor={stop.color} />
            ))}
          </linearGradient>
        )}
        {childrenNodes.map((n) => {
          if (resolveFillType(n) !== "linear") return null;
          return (
            <linearGradient
              key={`grad-${n.id}`}
              id={`thumb-ng-${n.id}`}
              gradientTransform={`rotate(${(n.fillGradientAngle ?? 90) - 90} 0.5 0.5)`}
            >
              {resolveGradientStops(n).map((stop, si) => (
                <stop key={si} offset={`${Math.round(stop.offset * 100)}%`} stopColor={stop.color} />
              ))}
            </linearGradient>
          );
        })}
      </defs>

      {/* Slide background */}
      <rect
        x={0}
        y={0}
        width={fw}
        height={fh}
        fill={bgFillType === "linear" ? `url(#${bgGradId})` : frame.fillColor ?? "#ffffff"}
      />

      {/* Contained nodes */}
      {childrenNodes.map((n) => {
        const lx = n.x - frame.x;
        const ly = n.y - frame.y;
        const w = Math.max(1, n.width);
        const h = Math.max(1, n.height);
        const transform = n.rotation
          ? `rotate(${n.rotation} ${lx + w / 2} ${ly + h / 2})`
          : undefined;
        const fillType = resolveFillType(n);
        const fill =
          fillType === "linear"
            ? `url(#thumb-ng-${n.id})`
            : n.fillColor ?? "none";
        const stroke = n.strokeWidth > 0 ? n.strokeColor : "none";
        const sw = n.strokeWidth > 0 ? Math.max(1, n.strokeWidth) : 0;

        if (n.shapeType === "image" && n.assetFileName) {
          const src = imageSrcFor(n.assetFileName);
          if (!src) {
            return (
              <rect
                key={n.id}
                x={lx}
                y={ly}
                width={w}
                height={h}
                fill="#e2e8f0"
                transform={transform}
              />
            );
          }
          return (
            <image
              key={n.id}
              href={src}
              x={lx}
              y={ly}
              width={w}
              height={h}
              preserveAspectRatio={n.imageFit === "fill" ? "none" : "xMidYMid slice"}
              transform={transform}
            />
          );
        }

        if (n.shapeType === "table") {
          const rows = Math.max(1, n.tableRows ?? 2);
          const cols = Math.max(1, n.tableCols ?? 2);
          const cellW = w / cols;
          const cellH = h / rows;
          const borderColor = n.strokeWidth > 0 ? n.strokeColor : "none";
          const borderW = n.strokeWidth > 0 ? Math.max(0.75, n.strokeWidth) : 0;
          const headerFill = n.tableHeaderFill ?? n.tableCellFill?.[0]?.[0] ?? "#e2e8f0";
          return (
            <g key={n.id} transform={transform}>
              <rect
                x={lx}
                y={ly}
                width={w}
                height={h}
                fill={n.fillColor ?? "#ffffff"}
                stroke={(n.tableOuterBorder ?? true) ? borderColor : "none"}
                strokeWidth={(n.tableOuterBorder ?? true) ? borderW : 0}
              />
              {(n.tableHeaderRow ?? true) && (
                <rect x={lx} y={ly} width={w} height={cellH} fill={headerFill} />
              )}
              {borderW > 0 && Array.from({ length: rows - 1 }).map((_, r) => (
                <line
                  key={`r-${r}`}
                  x1={lx}
                  y1={ly + (r + 1) * cellH}
                  x2={lx + w}
                  y2={ly + (r + 1) * cellH}
                  stroke={borderColor}
                  strokeWidth={borderW}
                />
              ))}
              {borderW > 0 && Array.from({ length: cols - 1 }).map((_, c) => (
                <line
                  key={`c-${c}`}
                  x1={lx + (c + 1) * cellW}
                  y1={ly}
                  x2={lx + (c + 1) * cellW}
                  y2={ly + h}
                  stroke={borderColor}
                  strokeWidth={borderW}
                />
              ))}
            </g>
          );
        }

        const isEllipse = n.shapeType === "ellipse";
        const rx = Math.min(n.cornerRadius ?? 0, w / 2, h / 2);
        const text = n.text?.trim();
        const fontSize = Math.max(8, n.fontSize || 14);
        const padX = n.textPaddingX ?? 6;
        const padY = n.textPaddingY ?? 4;
        const approxCharsPerLine = Math.max(6, Math.floor((w - padX * 2) / (fontSize * 0.56)));
        const maxLines = Math.max(1, Math.min(6, Math.floor((h - padY * 2) / (fontSize * 1.15)) || 1));
        const previewLines = text ? wrapPreviewLines(text, approxCharsPerLine, maxLines) : [];
        const textAnchor = n.textAlign === "center" ? "middle" : n.textAlign === "right" ? "end" : "start";
        const textX =
          n.textAlign === "center"
            ? lx + w / 2
            : n.textAlign === "right"
            ? lx + w - padX
            : lx + padX;
        const lineH = fontSize * (n.lineHeight ?? 1.18);
        const blockH = previewLines.length * lineH;
        const baseY =
          n.verticalAlign === "top"
            ? ly + padY + fontSize * 0.85
            : n.verticalAlign === "bottom"
            ? ly + h - padY - blockH + fontSize * 0.85
            : ly + (h - blockH) / 2 + fontSize * 0.85;

        return (
          <g key={n.id} transform={transform} opacity={n.opacity ?? 1}>
            {n.shapeType !== "text" && n.shapeType !== "equation" && (
              isEllipse ? (
                <ellipse
                  cx={lx + w / 2}
                  cy={ly + h / 2}
                  rx={w / 2}
                  ry={h / 2}
                  fill={fill}
                  fillOpacity={n.fillOpacity ?? 1}
                  stroke={stroke}
                  strokeWidth={sw}
                />
              ) : (
                <rect
                  x={lx}
                  y={ly}
                  width={w}
                  height={h}
                  rx={rx}
                  ry={rx}
                  fill={fill}
                  fillOpacity={n.fillOpacity ?? 1}
                  stroke={stroke}
                  strokeWidth={sw}
                />
              )
            )}
            {previewLines.length > 0 && (
              <text
                x={textX}
                y={baseY}
                textAnchor={textAnchor}
                fill={n.fontColor || "#111827"}
                fontSize={fontSize}
                fontWeight={n.fontWeight === "bold" ? 700 : 400}
                fontFamily="Inter, system-ui, sans-serif"
              >
                {previewLines.map((ln, li) => (
                  <tspan key={li} x={textX} dy={li === 0 ? 0 : lineH}>
                    {ln}
                  </tspan>
                ))}
              </text>
            )}
          </g>
        );
      })}

      {/* Contained connectors */}
      {childrenEdges.map((edge) => (
        <line
          key={edge.id}
          x1={edge.x1 - frame.x}
          y1={edge.y1 - frame.y}
          x2={edge.x2 - frame.x}
          y2={edge.y2 - frame.y}
          stroke={edge.strokeColor || "#475569"}
          strokeWidth={Math.max(1.5, edge.strokeWidth || 2)}
        />
      ))}
    </svg>
  );
});

export const WhiteboardSlideThumbnails: React.FC<WhiteboardSlideThumbnailsProps> = ({
  frames,
  nodes,
  edges,
  activeFrameId,
  imageSrcFor,
  onSelectFrame,
  onSwitchToStrip,
}) => {
  const activeItemRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeFrameId]);

  const frameItems = useMemo(() => {
    const sortedNodes = [...nodes].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    const nodesById = new Map(nodes.map((n) => [n.id, n]));
    const resolvedEdges: ResolvedPreviewEdge[] = edges.map((e) => {
      const pts = resolveEdgeEndpoints(e, nodesById);
      return {
        id: e.id,
        x1: pts.source.x,
        y1: pts.source.y,
        x2: pts.target.x,
        y2: pts.target.y,
        strokeColor: e.strokeColor,
        strokeWidth: e.strokeWidth,
      };
    });
    return frames.map((frame) => ({
      frame,
      childrenNodes: sortedNodes.filter((n) => nodeInsideFrame(n, frame)),
      childrenEdges: resolvedEdges.filter((e) => edgeInsideFrame(e, frame)),
    }));
  }, [frames, nodes, edges]);

  return (
    <aside
      aria-label="Slide thumbnails"
      data-slide-thumbnails="true"
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "PageUp" || e.key === "PageDown") {
          e.preventDefault();
        }
      }}
      className="w-[198px] shrink-0 h-full flex flex-col bg-gray-100/95 dark:bg-neutral-900 border-r border-gray-200 dark:border-neutral-800 select-none z-10"
    >
      <div className="flex items-center justify-between px-2.5 h-8 border-b border-gray-200/80 dark:border-neutral-800 shrink-0">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 dark:text-neutral-400">
          Slides ({frames.length})
        </span>
        <button
          type="button"
          onClick={onSwitchToStrip}
          title="Switch back to compact bottom slide names strip"
          className="h-6 px-1.5 rounded-md flex items-center gap-1 text-[10px] font-medium text-gray-500 dark:text-neutral-400 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] hover:text-neutral-800 dark:hover:text-neutral-100 transition-colors"
        >
          <IoListOutline size={13} />
          <span>Names</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-2 py-2.5 space-y-2.5">
        {frameItems.map(({ frame, childrenNodes, childrenEdges }, idx) => {
          const isActive = frame.id === activeFrameId;
          const aspectRatio = Math.max(0.5, Math.min(2.4, frame.width / Math.max(1, frame.height)));
          const label = frame.text?.trim() || `Slide ${idx + 1}`;
          return (
            <button
              key={frame.id}
              ref={isActive ? activeItemRef : undefined}
              type="button"
              onClick={() => onSelectFrame(frame)}
              title={`Jump to ${label}`}
              className="group w-full flex items-start gap-1.5 text-left focus:outline-none"
            >
              <span
                className={`w-4 shrink-0 pt-0.5 text-right text-[11px] font-medium tabular-nums transition-colors ${
                  isActive
                    ? "text-blue-600 dark:text-blue-400 font-semibold"
                    : "text-gray-400 dark:text-neutral-500 group-hover:text-gray-700 dark:group-hover:text-neutral-300"
                }`}
              >
                {idx + 1}
              </span>
              <div className="flex-1 min-w-0">
                <div
                  style={{ aspectRatio: String(aspectRatio) }}
                  className={`w-full rounded-md overflow-hidden bg-white dark:bg-neutral-800 transition-all ${
                    isActive
                      ? "ring-2 ring-blue-500 shadow-md"
                      : "border border-gray-300/80 dark:border-neutral-700 group-hover:border-blue-400 dark:group-hover:border-blue-500 shadow-xs"
                  }`}
                >
                  <SlideMiniSvg
                    frame={frame}
                    childrenNodes={childrenNodes}
                    childrenEdges={childrenEdges}
                    imageSrcFor={imageSrcFor}
                  />
                </div>
                <p
                  className={`mt-1 text-[10px] truncate px-0.5 ${
                    isActive
                      ? "text-blue-700 dark:text-blue-300 font-medium"
                      : "text-gray-500 dark:text-neutral-400"
                  }`}
                >
                  {label}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
};
