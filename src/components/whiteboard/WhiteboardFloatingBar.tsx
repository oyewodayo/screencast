// components/whiteboard/WhiteboardFloatingBar.tsx
//
// Compact floating contextual toolbar anchored cleanly above a single selected shape or connector.
// Gives 1-click access to Fill, Stroke, Quick Shape Swap, Typography, Routing, Arrowheads,
// Duplicate, Lock, and Delete without needing to hunt through the right-hand inspector.

import React, { memo } from "react";
import {
  IoCopyOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoSwapHorizontalOutline,
  IoTrashOutline,
} from "react-icons/io5";
import {
  isArtboardNode,
  isMindmapTopicNode,
  LINE_ONLY_SHAPES,
  WhiteboardEdge,
  WhiteboardNode,
  WhiteboardShapeType,
} from "../../utils/whiteboardTypes";
import { edgeBoundingBox, resolveEdgeEndpoints, DEFAULT_CURVE_BOW } from "../../handlers/whiteboardHandlers";
import ColorInput from "../common/ColorInput";

interface WhiteboardFloatingBarProps {
  node: WhiteboardNode | null;
  edge: WhiteboardEdge | null;
  allNodes: WhiteboardNode[];
  pan: { x: number; y: number };
  zoom: number;
  viewportWidth: number;
  viewportHeight: number;
  onEditNode: (before: WhiteboardNode, after: WhiteboardNode) => void;
  onEditEdge: (before: WhiteboardEdge, after: WhiteboardEdge) => void;
  onSwitchShape: (targetShape: WhiteboardShapeType, overrides?: Partial<WhiteboardNode>) => void;
  onDuplicateNode: (node: WhiteboardNode) => void;
  onDuplicateEdge: (edge: WhiteboardEdge) => void;
  onDeleteNode: (node: WhiteboardNode) => void;
  onDeleteEdge: (edge: WhiteboardEdge) => void;
  onEditEdgeLabel?: (edge: WhiteboardEdge) => void;
}

const SWAPPABLE_SHAPES = new Set<WhiteboardShapeType>([
  "rectangle",
  "ellipse",
  "diamond",
  "triangle",
  "hexagon",
  "parallelogram",
  "note",
  "callout",
  "step",
]);

const QUICK_SWAPS: { shape: WhiteboardShapeType; label: string; icon: React.ReactNode; overrides?: Partial<WhiteboardNode> }[] = [
  {
    shape: "rectangle",
    label: "Rectangle",
    icon: <span className="w-3 h-2.5 rounded-[2px] border-[1.5px] border-current inline-block" />,
  },
  {
    shape: "ellipse",
    label: "Ellipse",
    icon: <span className="w-3 h-3 rounded-full border-[1.5px] border-current inline-block" />,
  },
  {
    shape: "diamond",
    label: "Diamond",
    icon: <span className="w-2.5 h-2.5 rotate-45 border-[1.5px] border-current inline-block" />,
  },
  {
    shape: "note",
    label: "Sticky Note",
    overrides: { fillColor: "#fef08a", strokeColor: "#eab308", strokeWidth: 1.5, cornerRadius: 8 },
    icon: <span className="w-3 h-3 rounded-[2px] bg-amber-300/90 border border-amber-500/70 inline-block" />,
  },
];

const NO_TEXT_SHAPES = new Set<WhiteboardShapeType>(["freehand", "image", "latticeGauge", "table", "icon", "equation"]);
const NO_FILL_SHAPES = new Set<WhiteboardShapeType>(["freehand", "image", "text", "equation", "icon"]);

const IconBtn: React.FC<{
  title: string;
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, active, danger, onClick, children }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    className={`h-6 min-w-6 px-1.5 rounded-md flex items-center justify-center text-[11px] font-medium transition-colors ${
      danger
        ? "text-neutral-400 hover:text-red-400 hover:bg-red-500/15"
        : active
        ? "bg-blue-600 text-white"
        : "text-neutral-200 hover:bg-white/10"
    }`}
  >
    {children}
  </button>
);

const Sep = () => <div className="w-px h-4 bg-white/15 mx-0.5 shrink-0" />;

const WhiteboardFloatingBar: React.FC<WhiteboardFloatingBarProps> = memo(
  ({
    node,
    edge,
    allNodes,
    pan,
    zoom,
    viewportWidth,
    viewportHeight,
    onEditNode,
    onEditEdge,
    onSwitchShape,
    onDuplicateNode,
    onDuplicateEdge,
    onDeleteNode,
    onDeleteEdge,
    onEditEdgeLabel,
  }) => {
    // Skip when specialized top bars own this node type (Text toolbar / Mind Map bar / Artboard)
    if (node && (node.shapeType === "text" || isMindmapTopicNode(node) || isArtboardNode(node))) {
      return null;
    }
    if (!node && !edge) return null;

    // Compute screen-space anchor rectangle of the selected node or edge
    let boxX = 0;
    let boxY = 0;
    let boxW = 0;
    let boxH = 0;

    if (node) {
      boxX = node.x * zoom + pan.x;
      boxY = node.y * zoom + pan.y;
      boxW = node.width * zoom;
      boxH = node.height * zoom;
    } else if (edge) {
      const nodesById = new Map(allNodes.map((n) => [n.id, n]));
      const resolved = resolveEdgeEndpoints(edge, nodesById);
      const b = edgeBoundingBox(
        resolved.source,
        resolved.target,
        edge.routing,
        edge.curveBow ?? DEFAULT_CURVE_BOW,
        edge.waypoints ?? []
      );
      boxX = b.x * zoom + pan.x;
      boxY = b.y * zoom + pan.y;
      boxW = Math.max(16, b.width * zoom);
      boxH = Math.max(16, b.height * zoom);
    }

    // Hide if completely scrolled outside the viewport
    if (boxX + boxW < 0 || boxX > viewportWidth || boxY + boxH < 0 || boxY > viewportHeight) {
      return null;
    }

    const centerX = boxX + boxW / 2;
    const preferTop = boxY - 54;
    const placeBelow = preferTop < 12;
    const top = Math.max(12, Math.min(viewportHeight - 52, placeBelow ? boxY + boxH + 14 : preferTop));
    const left = Math.max(180, Math.min(Math.max(180, viewportWidth - 180), centerX));

    if (node) {
      const showFill = !LINE_ONLY_SHAPES.has(node.shapeType) && !NO_FILL_SHAPES.has(node.shapeType);
      const showSwap = SWAPPABLE_SHAPES.has(node.shapeType) && !node.locked;
      const showText = !NO_TEXT_SHAPES.has(node.shapeType) && !node.locked;
      const isBold = node.fontWeight === "bold";
      const isItalic = node.fontStyle === "italic";

      return (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{ left, top, transform: "translateX(-50%)" }}
          className="absolute z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-neutral-900/95 dark:bg-neutral-950/95 backdrop-blur-md border border-white/12 shadow-2xl text-white select-none"
        >
          {showFill && !node.locked && (
            <>
              <label
                title="Fill color"
                className="relative flex items-center gap-1 h-6 px-1.5 rounded-md hover:bg-white/10 cursor-pointer text-[10px] text-neutral-300"
              >
                <span
                  className="w-3.5 h-3.5 rounded-full border border-white/30"
                  style={{
                    backgroundColor: node.fillColor ?? "transparent",
                    backgroundImage: node.fillColor
                      ? undefined
                      : "linear-gradient(135deg, transparent 44%, #ef4444 45%, #ef4444 55%, transparent 56%)",
                  }}
                />
                <ColorInput
                  value={node.fillColor ?? "#ffffff"}
                  onChange={(e) => onEditNode(node, { ...node, fillColor: e.target.value, updatedAt: Date.now() })}
                  className="absolute inset-0 opacity-0 cursor-pointer"
                />
              </label>
              {node.fillColor !== null && (
                <button
                  type="button"
                  title="Clear fill (transparent)"
                  onClick={() => onEditNode(node, { ...node, fillColor: null, updatedAt: Date.now() })}
                  className="h-5 w-4 rounded text-[10px] text-neutral-400 hover:text-white hover:bg-white/10"
                >
                  ×
                </button>
              )}
            </>
          )}

          {!node.locked && node.shapeType !== "image" && (
            <label
              title="Border / Stroke color"
              className="relative flex items-center gap-1 h-6 px-1.5 rounded-md hover:bg-white/10 cursor-pointer text-[10px] text-neutral-300"
            >
              <span
                className="w-3.5 h-3.5 rounded-full border-2"
                style={{ borderColor: node.strokeColor || "#ffffff", backgroundColor: "transparent" }}
              />
              <ColorInput
                value={node.strokeColor || "#111111"}
                onChange={(e) =>
                  onEditNode(node, {
                    ...node,
                    strokeColor: e.target.value,
                    strokeWidth: Math.max(1.5, node.strokeWidth),
                    updatedAt: Date.now(),
                  })
                }
                className="absolute inset-0 opacity-0 cursor-pointer"
              />
            </label>
          )}

          {showSwap && (
            <>
              <Sep />
              {QUICK_SWAPS.map((sw) => (
                <IconBtn
                  key={sw.label}
                  title={`Switch to ${sw.label}`}
                  active={node.shapeType === sw.shape}
                  onClick={() => onSwitchShape(sw.shape, sw.overrides)}
                >
                  {sw.icon}
                </IconBtn>
              ))}
            </>
          )}

          {showText && (
            <>
              <Sep />
              <IconBtn
                title="Decrease font size"
                onClick={() =>
                  onEditNode(node, { ...node, fontSize: Math.max(10, Math.round(node.fontSize - 2)), updatedAt: Date.now() })
                }
              >
                A−
              </IconBtn>
              <span className="text-[10px] tabular-nums text-neutral-400 px-0.5">{Math.round(node.fontSize)}</span>
              <IconBtn
                title="Increase font size"
                onClick={() =>
                  onEditNode(node, { ...node, fontSize: Math.min(72, Math.round(node.fontSize + 2)), updatedAt: Date.now() })
                }
              >
                A+
              </IconBtn>
              <IconBtn
                title="Bold"
                active={isBold}
                onClick={() =>
                  onEditNode(node, { ...node, fontWeight: isBold ? "normal" : "bold", updatedAt: Date.now() })
                }
              >
                <span className="font-bold">B</span>
              </IconBtn>
              <IconBtn
                title="Italic"
                active={isItalic}
                onClick={() =>
                  onEditNode(node, { ...node, fontStyle: isItalic ? "normal" : "italic", updatedAt: Date.now() })
                }
              >
                <span className="italic">I</span>
              </IconBtn>
            </>
          )}

          <Sep />
          <IconBtn title="Duplicate (Ctrl+D)" onClick={() => onDuplicateNode(node)}>
            <IoCopyOutline size={13} />
          </IconBtn>
          <IconBtn
            title={node.locked ? "Unlock" : "Lock"}
            active={Boolean(node.locked)}
            onClick={() => onEditNode(node, { ...node, locked: !node.locked, updatedAt: Date.now() })}
          >
            {node.locked ? <IoLockClosedOutline size={13} /> : <IoLockOpenOutline size={13} />}
          </IconBtn>
          <IconBtn title="Delete" danger onClick={() => onDeleteNode(node)}>
            <IoTrashOutline size={13} />
          </IconBtn>
        </div>
      );
    }

    // Single selected edge floating mini-toolbar
    const currentEdge = edge!;
    const routings: { id: WhiteboardEdge["routing"]; label: string }[] = [
      { id: "straight", label: "Straight" },
      { id: "curved", label: "Curved" },
      { id: "orthogonal", label: "Elbow" },
    ];
    const hasEndArrow = currentEdge.endArrowType !== "none";
    const hasStartArrow = currentEdge.startArrowType !== "none";

    return (
      <div
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{ left, top, transform: "translateX(-50%)" }}
        className="absolute z-20 flex items-center gap-0.5 px-1.5 py-1 rounded-xl bg-neutral-900/95 dark:bg-neutral-950/95 backdrop-blur-md border border-white/12 shadow-2xl text-white select-none"
      >
        {!currentEdge.locked && (
          <>
            <label
              title="Connector color"
              className="relative flex items-center justify-center h-6 px-1.5 rounded-md hover:bg-white/10 cursor-pointer"
            >
              <span
                className="w-3.5 h-3.5 rounded-full border border-white/30"
                style={{ backgroundColor: currentEdge.strokeColor }}
              />
              <ColorInput
                value={currentEdge.strokeColor}
                onChange={(e) => onEditEdge(currentEdge, { ...currentEdge, strokeColor: e.target.value, updatedAt: Date.now() })}
                className="absolute inset-0 opacity-0 cursor-pointer"
              />
            </label>
            <Sep />
            {routings.map((r) => (
              <IconBtn
                key={r.id}
                title={`${r.label} connector`}
                active={currentEdge.routing === r.id}
                onClick={() => onEditEdge(currentEdge, { ...currentEdge, routing: r.id, updatedAt: Date.now() })}
              >
                {r.label}
              </IconBtn>
            ))}
            <Sep />
            <IconBtn
              title="Cycle arrowheads (→ / ↔ / None)"
              active={hasEndArrow || hasStartArrow}
              onClick={() => {
                if (hasEndArrow && !hasStartArrow) {
                  onEditEdge(currentEdge, {
                    ...currentEdge,
                    startArrowType: "triangle",
                    endArrowType: "triangle",
                    updatedAt: Date.now(),
                  });
                } else if (hasEndArrow && hasStartArrow) {
                  onEditEdge(currentEdge, {
                    ...currentEdge,
                    startArrowType: "none",
                    endArrowType: "none",
                    updatedAt: Date.now(),
                  });
                } else {
                  onEditEdge(currentEdge, {
                    ...currentEdge,
                    startArrowType: "none",
                    endArrowType: "triangle",
                    updatedAt: Date.now(),
                  });
                }
              }}
            >
              {hasStartArrow && hasEndArrow ? "↔" : hasEndArrow ? "→" : "—"}
            </IconBtn>
            <IconBtn
              title="Reverse connector direction"
              onClick={() =>
                onEditEdge(currentEdge, {
                  ...currentEdge,
                  source: currentEdge.target,
                  target: currentEdge.source,
                  waypoints: currentEdge.waypoints ? [...currentEdge.waypoints].reverse() : undefined,
                  updatedAt: Date.now(),
                })
              }
            >
              <IoSwapHorizontalOutline size={13} />
            </IconBtn>
            {onEditEdgeLabel && (
              <IconBtn title="Edit label (Enter)" active={Boolean(currentEdge.label)} onClick={() => onEditEdgeLabel(currentEdge)}>
                Aa
              </IconBtn>
            )}
            <Sep />
          </>
        )}
        <IconBtn title="Duplicate" onClick={() => onDuplicateEdge(currentEdge)}>
          <IoCopyOutline size={13} />
        </IconBtn>
        <IconBtn title="Delete" danger onClick={() => onDeleteEdge(currentEdge)}>
          <IoTrashOutline size={13} />
        </IconBtn>
      </div>
    );
  }
);

WhiteboardFloatingBar.displayName = "WhiteboardFloatingBar";

export default WhiteboardFloatingBar;
