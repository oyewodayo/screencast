// components/whiteboard/WhiteboardCanvas.tsx
//
// The Whiteboard feature's interactive surface - an infinite pan/zoom canvas built from real DOM
// nodes (each shape is a positioned <div>) plus one SVG layer for connectors, rather than a single
// <canvas> buffer like BoardCanvas.tsx. That split is deliberate: connectors need to track live
// node positions and re-route as shapes move, and inline double-click-to-edit text needs a real
// contentEditable element - both fall out for free with DOM nodes, at the cost of writing our own
// pan/zoom transform instead of relying on canvas's built-in scale.
//
// Renders exactly one WhiteboardPage at a time (the caller's currently active one) - never the
// whole multi-page document, same "one page is one independent canvas" model useWhiteboardStore.ts
// and whiteboardHandlers.ts's page-scoped functions already follow.
//
// Coordinate spaces: "doc space" is this page's own infinite coordinate plane (what every
// WhiteboardNode/Edge's x/y/width/height is expressed in); "screen space" is CSS pixels within
// this component's container. `pan`+`zoom` (owned by WhiteboardEditor) map one to the other:
// screenX = docX * zoom + pan.x. Everything that needs to look a constant size on screen regardless
// of zoom (resize handles, connection dots, stroke widths of UI chrome) divides by `zoom` even
// though it's rendered inside the zoomed/panned group - same reasoning as BoardCanvas.tsx's own
// HANDLE_DRAW_RADIUS/zoom convention, just applied to DOM/CSS sizes instead of canvas-buffer ones.
//
// Every drag gesture (move/resize/connector create-or-reattach/marquee/freehand stroke) stages its
// result in local React state and only commits to the store (one editNode/batchEditNodes/addEdge/
// editEdge/addNode call) on pointer release - the same "stage locally, commit once" discipline
// BoardCanvas.tsx's own liveImages uses, so a whole gesture is exactly one undo step.
import React, { Suspense, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TbRotateClockwise, TbArrowsMove } from "react-icons/tb";
import katex from "katex";
import useCanvasWheel from "../../hooks/useCanvasWheel";
const LatticeGaugeWidget = React.lazy(() => import("./LatticeGaugeWidget"));
import WhiteboardIconGlyph from "./WhiteboardIconGlyph";
import WhiteboardTable from "./WhiteboardTable";
import { FillPaint, nodeFillPaint, PaintedShape } from "./NodeFillPaint";
import { getCachedWhiteboardImage, preloadWhiteboardImage } from "../../utils/whiteboardImageCache";
import {
  ArrowheadType,
  CHART_ANNOTATION_SHAPES,
  createDefaultWhiteboardEdge,
  createDefaultWhiteboardNode,
  createFreehandWhiteboardNode,
  isArtboardNode,
  isMindmapNode,
  isMindmapTopicNode,
  resolveImageCrop,
  DEFAULT_CHART_DATA,
  WhiteboardAnchorSide,
  WhiteboardCanvasTheme,
  WhiteboardEdge,
  WhiteboardEndpoint,
  WhiteboardGridStyle,
  WhiteboardNode,
  WhiteboardNodeAnimation,
  WhiteboardPage,
  WhiteboardShapeType,
  WhiteboardTextRun,
  resolveNodeFill,
} from "../../utils/whiteboardTypes";
import {
  buildNodeAnimationKeyframes,
  computeNodePresentationState,
  scheduleSlideStepAnimations,
} from "../../handlers/whiteboardPresentationAnimations";
import { resolveCanvasTheme } from "../../utils/whiteboardThemes";
import { buildTaperedFreehandPathD } from "../../handlers/whiteboardFreehand";
import {
  buildMindmapBranch,
  buildMindmapSibling,
  getCollapsedState,
  getMindmapSubtree,
  inferMindmapChildSide,
  reorderMindmapSibling,
} from "../../handlers/whiteboardMindmapHandlers";
import { computeAutoTextBoxSize, cullVisibleItems, findContainedFrameItems } from "../../handlers/whiteboardProHandlers";
import {
  buildFlowchartQuickCreate,
  computeSmartGuides,
  hitTestEraserSegment,
  recognizeSmartInkShape,
  SmartSpacingBadge,
  supportsFlowchartQuickCreate,
} from "../../handlers/whiteboardSmartTools";
import {
  AMP_MINUS_Y_FRAC,
  AMP_PLUS_Y_FRAC,
  annotationCoordinateMapper,
  BoundsBox,
  buildEdgePath,
  buildFolderGeometry,
  chartColumnLayout,
  clampAmpLeadTerminalY,
  computeCurveBowFromPath,
  CYLINDER_CAP_RATIO,
  dashArrayFor,
  DEFAULT_AMP_INPUT_LEAD_LENGTH,
  DEFAULT_AMP_OUTPUT_LEAD_LENGTH,
  DEFAULT_CURVE_BOW,
  edgeBoundingBox,
  edgePointAtFraction,
  fillImageSrc,
  hexToRgba,
  imageDestRect,
  MAX_AMP_LEAD_LENGTH,
  MIN_AMP_LEAD_LENGTH,
  nearestSegmentInsertIndex,
  nodeCenter,
  nodeDropShadowCSS,
  nudgeEdgeBy,
  outlineOptionsFor,
  resolveAmplifierGeometry,
  resolveAnchorPoint,
  resolveBoxCornerRadii,
  resolveEdgeEndpoints,
  resolvePageLayerOrder,
  roundedRectSvgD,
  SERIES_FILL_OPACITY,
  shadeHexColor,
  shapeOutlineFor,
  ChartLabel,
  ShapeOutline,
  ShapeOutlineOptions,
} from "../../handlers/whiteboardHandlers";

// ---- Shape outline memo cache -------------------------------------------------------------------
//
// shapeOutlineFor is a pure function of (shapeType, width, height, options), but it is called for
// EVERY node on EVERY render - and React re-renders this canvas on every pointermove of a drag, on
// hover, on selection change. For most shapes that is a handful of arithmetic and nobody notices.
// For the data-heavy ones it is not: a "waterfallChart" with a few dozen traces rebuilds a few dozen
// SVG path strings of a few thousand characters each, and doing that 60 times a second while a node
// is being dragged is exactly the kind of thing that turns a canvas into a slideshow.
//
// The cache below makes that recompute happen only when something the outline actually DEPENDS on
// changed. Note what is deliberately NOT in the key: node.x/node.y. Outlines are built in node-local
// coordinates (see whiteboardHandlers.ts's ShapeOutline doc comment), so dragging a shape around -
// the single most common continuous interaction there is - never invalidates its outline at all.
//
// Options are compared field-by-field with ===, not deep-equal. That is exact rather than
// approximate here because whiteboard nodes are immutable: an edit to seriesData/graphPoints/
// chartData always produces a NEW array (the store spreads rather than mutating), so reference
// equality means "genuinely unchanged" - while a deep comparison of a 20,000-point series would cost
// more than the rebuild it is trying to avoid.
const outlineCache = new Map<string, { shapeType: WhiteboardShapeType; width: number; height: number; opts: ShapeOutlineOptions; outline: ShapeOutline }>();

// Entries are keyed by node id and replaced in place, so this only grows when genuinely new nodes
// appear - but a long session that creates and deletes thousands of shapes would still accumulate
// entries for ids that no longer exist. Dropping everything once past the cap is fine: the cache is
// a pure optimization with no correctness role, so the worst case is one slower frame while it
// refills.
const OUTLINE_CACHE_MAX_ENTRIES = 4000;

function shallowEqualOptions(a: ShapeOutlineOptions, b: ShapeOutlineOptions): boolean {
  for (const key of Object.keys(a) as (keyof ShapeOutlineOptions)[]) if (a[key] !== b[key]) return false;
  for (const key of Object.keys(b) as (keyof ShapeOutlineOptions)[]) if (a[key] !== b[key]) return false;
  return true;
}

function cachedShapeOutline(node: WhiteboardNode): ShapeOutline {
  const opts = outlineOptionsFor(node);
  const hit = outlineCache.get(node.id);
  if (hit && hit.shapeType === node.shapeType && hit.width === node.width && hit.height === node.height && shallowEqualOptions(hit.opts, opts)) {
    return hit.outline;
  }
  const outline = shapeOutlineFor(node.shapeType, node.width, node.height, opts);
  if (outlineCache.size >= OUTLINE_CACHE_MAX_ENTRIES) outlineCache.clear();
  outlineCache.set(node.id, { shapeType: node.shapeType, width: node.width, height: node.height, opts, outline });
  return outline;
}

// One tick number, axis caption, legend entry or annotation label on a "chart" shape. Its own
// component (rather than inline JSX at both of the two places chart labels are drawn - inside the
// inset group and outside it for titles) so the per-label overrides a ChartLabel can carry - its own
// color, a font-size multiplier, a weight, a rotation - are resolved against the node's base text
// style in exactly one place.
function ChartLabelText({ label, node }: { label: ChartLabel; node: WhiteboardNode }) {
  return (
    <text
      x={label.x}
      y={label.y}
      // SVG rotates about the origin unless given a center - passing the label's own anchor point
      // keeps a rotated y-axis caption pivoting in place rather than swinging off the shape.
      transform={label.rotate ? `rotate(${label.rotate},${label.x},${label.y})` : undefined}
      textAnchor={label.anchor}
      dominantBaseline="middle"
      fontFamily={node.fontFamily}
      fontSize={node.fontSize * (label.fontScale ?? 1)}
      fontWeight={label.weight ?? node.fontWeight}
      fontStyle={node.fontStyle}
      textDecoration={node.textDecoration === "underline" ? "underline" : undefined}
      fill={label.color ?? node.fontColor}
      style={{ pointerEvents: "none" }}
    >
      {label.text}
    </text>
  );
}

// The body of a rectangle/equation card/ellipse. A solid fill stays a single CSS-painted div (the
// cheapest thing the compositor can draw, and what nearly every box on a board is); a gradient,
// image or pattern fill adds an SVG underlay carrying the paint, with the div on top drawing only
// the border - so the stroke keeps CSS's crisp inside-the-box placement either way.
function BoxShapeBody({ node, paint }: { node: WhiteboardNode; paint: FillPaint }) {
  const ellipse = node.shapeType === "ellipse";
  const [tl, tr, br, bl] = resolveBoxCornerRadii(node);
  const allEqual = tl === tr && tr === br && br === bl;
  const radius = ellipse ? "50%" : allEqual ? tl : `${tl}px ${tr}px ${br}px ${bl}px`;
  const strokeColor = node.strokeOpacity !== undefined && node.strokeOpacity < 1
    ? hexToRgba(node.strokeColor, node.strokeOpacity)
    : node.strokeColor;
  const borderStyle = node.strokeStyle ?? "solid";
  const border = node.strokeWidth > 0 ? `${node.strokeWidth}px ${borderStyle} ${strokeColor}` : undefined;
  if (!paint.defs) {
    return <div style={{ position: "absolute", inset: 0, backgroundColor: paint.fill === "none" ? "transparent" : paint.fill, border, borderRadius: radius, boxSizing: "border-box" }} />;
  }
  const w = node.width;
  const h = node.height;
  const shape = (p: { fill: string; fillOpacity?: number; opacity?: number }) =>
    ellipse ? (
      <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} {...p} />
    ) : allEqual ? (
      <rect x={0} y={0} width={w} height={h} rx={tl} ry={tl} {...p} />
    ) : (
      <path d={roundedRectSvgD(w, h, [tl, tr, br, bl])} {...p} />
    );
  return (
    <>
      <svg width="100%" height="100%" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" style={{ position: "absolute", inset: 0 }}>
        {paint.defs}
        {shape({ fill: paint.fill, fillOpacity: paint.fillOpacity })}
        {paint.overlay && shape({ fill: paint.overlay, opacity: paint.overlayOpacity })}
      </svg>
      {border && <div style={{ position: "absolute", inset: 0, border, borderRadius: radius, boxSizing: "border-box" }} />}
    </>
  );
}

// The live body of an "image" node. Rendered as a real <img> rather than drawn into a canvas: the
// browser already handles decoding, progressive paint, GPU-side scaling and (critically) redrawing
// during a resize drag far better than re-rasterizing a multi-megapixel bitmap on the main thread
// would - which is the same reason this node kind is the one place the whiteboard's own
// shapeOutlineFor machinery is bypassed entirely.
//
// The mask, the crop, and the fit mode are all expressed as plain CSS so none of them costs a
// repaint of our own: `borderRadius` cuts the silhouette, an `inset` box-shadow draws the ring flush
// inside that silhouette (a real border would sit outside the mask and square off an ellipse's
// corners), and the crop is a scaled/translated `object-fit` image inside an `overflow: hidden` box.
// whiteboardHandlers.ts's paintImageNode reproduces exactly this geometry for the PNG export.
function WhiteboardImageBody({
  node,
  src,
  cropping,
  isRemovingBackground,
}: {
  node: WhiteboardNode;
  src: string | null;
  cropping?: boolean;
  isRemovingBackground?: boolean;
}) {
  const [failed, setFailed] = React.useState(false);
  // A changed src is a different asset (image replaced, or the library root resolved late) - clear
  // the stale failure so the new one gets its own chance to load.
  React.useEffect(() => setFailed(false), [src]);

  const mask = node.imageMask ?? "rect";
  const [tl, tr, br, bl] = resolveBoxCornerRadii(node);
  const hasRadius = tl > 0 || tr > 0 || br > 0 || bl > 0;
  const borderRadius =
    mask === "ellipse"
      ? "50%"
      : mask === "rounded" || hasRadius
      ? tl === tr && tr === br && br === bl
        ? `${tl}px`
        : `${tl}px ${tr}px ${br}px ${bl}px`
      : undefined;
  const crop = resolveImageCrop(node);
  const fit = node.imageFit ?? "cover";

  const frameStyle: React.CSSProperties = {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    borderRadius,
    backgroundColor: resolveNodeFill(node) ?? "transparent",
  };

  // The ring is its OWN empty overlay rather than an inset box-shadow on the frame, because an inset
  // shadow paints beneath its element's descendants - put it on the frame and the photo inside
  // covers it completely. An empty element has no descendants to be covered by, so its shadow lands
  // on top. Inset (not a border) so the ring hugs the mask edge and never grows the node's box,
  // matching how every other shape's stroke behaves and what paintImageNode draws on export.
  const ring =
    node.strokeWidth > 0 ? (
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius,
          boxShadow: `inset 0 0 0 ${node.strokeWidth}px ${node.strokeColor}`,
          pointerEvents: "none",
        }}
      />
    ) : null;

  const bgRemovalOverlay = isRemovingBackground ? (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center pointer-events-none select-none overflow-hidden animate-[wbBgRemovalPulse_2s_ease-in-out_infinite]">
      <style>{`
        @keyframes wbBgRemovalPulse {
          0%, 100% { background-color: rgba(59, 130, 246, 0.28); box-shadow: 0 0 24px rgba(59, 130, 246, 0.6), inset 0 0 16px rgba(59, 130, 246, 0.4); }
          33% { background-color: rgba(168, 85, 247, 0.38); box-shadow: 0 0 32px rgba(168, 85, 247, 0.7), inset 0 0 22px rgba(168, 85, 247, 0.45); }
          66% { background-color: rgba(236, 72, 153, 0.32); box-shadow: 0 0 28px rgba(236, 72, 153, 0.65), inset 0 0 18px rgba(236, 72, 153, 0.4); }
        }
        @keyframes wbBgRemovalScan {
          0% { top: 0%; opacity: 0.2; }
          50% { opacity: 1; }
          100% { top: 100%; opacity: 0.2; }
        }
      `}</style>
      <div className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_12px_#22d3ee] animate-[wbBgRemovalScan_1.8s_ease-in-out_infinite]" />
      <div className="relative z-10 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-neutral-900/85 backdrop-blur-md text-white text-[11px] font-medium shadow-2xl border border-white/20">
        <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-cyan-400 rounded-full animate-spin" />
        <span>Removing background…</span>
      </div>
    </div>
  ) : null;

  if (!src || failed) {
    return (
      <div style={{ ...frameStyle, border: "1.5px dashed #9ca3af", backgroundColor: "#f3f4f6", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span style={{ fontSize: 12, color: "#6b7280", fontFamily: "system-ui, sans-serif", textAlign: "center", padding: 4 }}>
          {src ? "Image missing" : "Loading image…"}
        </span>
      </div>
    );
  }

  // While cropping, the WHOLE source is shown stretched across the node's box (no mask, no fit, no
  // crop applied) so the user can see and reach the parts currently being cropped away - the kept
  // region is marked by the overlay drawn on top of this. That flat 1:1 box mapping is also exactly
  // what the crop drag's own pointer math assumes (see the "imageCrop" pointer-move branch).
  if (cropping) {
    return (
      <div style={{ ...frameStyle, borderRadius: undefined, boxShadow: undefined }}>
        <img src={src} alt="" draggable={false} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "fill", pointerEvents: "none" }} />
      </div>
    );
  }

  const tint: React.CSSProperties = {
    opacity: node.imageOpacity ?? 1,
    filter: node.imageGrayscale ? "grayscale(1)" : undefined,
    pointerEvents: "none",
    // Tailwind's preflight applies `img { max-width: 100% }` globally. A cropped image is
    // deliberately scaled PAST its container (that is how the kept region is made to fill the frame
    // - see the crop math below), and without this the width silently clamps back to 100% while the
    // height scales as asked, shearing the picture. Cost a real debugging session; do not remove.
    maxWidth: "none",
    maxHeight: "none",
  };

  // Crop and fit are two separate stages, and they have to be applied in that order or they fight
  // each other: the crop selects a sub-image, and only THEN is that sub-image fitted into the box.
  // Expressing both with a single object-fit on one <img> silently gets this wrong (object-fit would
  // be fitting the whole source, not the cropped region), so the two stages get one element each -
  // an inner box positioned at exactly the rect imageDestRect computes, holding an image scaled so
  // the kept region fills it.
  //
  // Going through imageDestRect (rather than re-deriving the placement in CSS) is what guarantees
  // the canvas and the exported PNG frame the photo identically - paintImageNode calls the very same
  // function for its drawImage destination.
  const natural = node.naturalWidth && node.naturalHeight ? { w: node.naturalWidth, h: node.naturalHeight } : null;

  if (!natural) {
    // No measured source (an older node, or a decode that never completed) - fall back to a plain
    // object-fit with no crop, which is still correct for the overwhelmingly common uncropped case.
    return (
      <div style={frameStyle}>
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: fit === "fill" ? "fill" : fit, ...tint }}
        />
        {ring}
        {bgRemovalOverlay}
      </div>
    );
  }

  const dest = imageDestRect(node, natural.w * crop.w, natural.h * crop.h);
  return (
    <div style={frameStyle}>
      <div style={{ position: "absolute", left: dest.x, top: dest.y, width: dest.width, height: dest.height, overflow: "hidden" }}>
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailed(true)}
          style={{
            position: "absolute",
            // Percentages are relative to the inner box, which IS the cropped region's footprint -
            // so scaling by 1/crop and shifting by -cropOrigin/crop lands the kept region exactly on
            // it. objectFit is "fill" here because the fitting already happened, above.
            left: `${(-crop.x / crop.w) * 100}%`,
            top: `${(-crop.y / crop.h) * 100}%`,
            width: `${(1 / crop.w) * 100}%`,
            height: `${(1 / crop.h) * 100}%`,
            objectFit: "fill",
            ...tint,
          }}
        />
      </div>
      {ring}
      {bgRemovalOverlay}
    </div>
  );
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const GRID_SIZE = 24;
const HANDLE_SCREEN_SIZE = 9;
// On-screen distance (CSS px, pre-zoom-correction) from a node's top edge out to its rotate handle.
const ROTATE_HANDLE_GAP = 22;
// The rotate handle renders as a small icon button, bigger than the plain resize/connection dots
// so the glyph inside it stays legible.
const ROTATE_ICON_SCREEN_SIZE = 18;
const CONNECTION_DOT_SCREEN_SIZE = 9;
const HIT_STROKE_SCREEN_WIDTH = 14;
// Minimum on-screen movement (CSS px, pre-zoom-correction) between two recorded freehand points -
// keeps a slow stroke from recording hundreds of near-duplicate points that would otherwise bloat
// the saved document for no visible smoothness gain.
const FREEHAND_MIN_POINT_DISTANCE = 3;
// Minimum on-screen movement (CSS px, pre-zoom-correction) between two recorded laser-trail points
// - same "don't bloat with near-duplicate points" reasoning as FREEHAND_MIN_POINT_DISTANCE, just for
// an ephemeral trail instead of a saved stroke.
const LASER_MIN_POINT_DISTANCE = 2;
// Minimum on-screen movement gate (set to 0 for instant, 1:1 responsive drag without dead zones).
const NODE_DRAG_MIN_POINT_DISTANCE = 0;

interface AlignmentGuide {
  id: string;
  type: "x" | "y";
  pos: number;
  from: number;
  to: number;
  kind?: "object" | "grid";
}
// How long (ms) a laser trail point stays visible before it's fully faded/pruned - the "comet tail"
// length. Short enough that the trail reads as "where the pointer just was," not a lingering mark.
const LASER_FADE_MS = 550;

type ResizeCorner = "nw" | "ne" | "sw" | "se";
const RESIZE_CORNERS: ResizeCorner[] = ["nw", "ne", "sw", "se"];

// The lattice a move/resize/connector-endpoint/waypoint drag snaps to when snapping is active (see
// isSnapEnabled) - the SAME GRID_SIZE the background dot-grid is drawn at (showGrid), so a snapped
// shape's corners land visibly on the dots rather than some other, unrelated spacing.
function snapCoord(v: number): number {
  return Math.round(v / GRID_SIZE) * GRID_SIZE;
}
function snapPoint(p: { x: number; y: number }): { x: number; y: number } {
  return { x: snapCoord(p.x), y: snapCoord(p.y) };
}
// Whether THIS gesture should snap - the document's own snapToGrid toggle, inverted for as long as
// Alt is held (mirroring the rotate handle's own shiftKey-for-15deg convention: a modifier changes
// snap behavior for the duration of the drag, rather than needing the toolbar toggle clicked first)
// - lets a snap-on document still place one shape off-grid, and a snap-off document still snap just
// one drag, without a trip to the toolbar either way. Alt is free to reuse here: it only means
// anything at pointerDOWN (start a pan - see handleContainerPointerDown), never during an
// already-captured move/resize/connector/waypoint drag.
function isSnapEnabled(snapToGrid: boolean, e: { altKey: boolean }): boolean {
  return snapToGrid !== e.altKey;
}

function oppositeCorner(corner: ResizeCorner): ResizeCorner {
  return corner === "nw" ? "se" : corner === "se" ? "nw" : corner === "ne" ? "sw" : "ne";
}

// Rotates a LOCAL vector (relative to a node's own center) by `deg` to get its WORLD/doc-space
// vector - the exact same rotation the node's own `transform: rotate(deg)` (see the node div below)
// applies visually, so this and that CSS transform always agree on which way is which. Passing
// `-deg` does the inverse (world -> local) - used by the resize-drag math below to figure out what
// a screen-space pointer movement means in the shape's OWN (possibly tilted) axes.
function rotateVector(x: number, y: number, deg: number): { x: number; y: number } {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

// A box corner's position relative to ITS OWN center, in local (unrotated, unflipped) space - e.g.
// "se" is always (+width/2, +height/2) regardless of where the box actually sits or how it's
// rotated/flipped.
function cornerLocalOffset(width: number, height: number, corner: ResizeCorner): { x: number; y: number } {
  return { x: (corner.includes("w") ? -width : width) / 2, y: (corner.includes("n") ? -height : height) / 2 };
}

// Mirrors a local offset vector per WhiteboardNode.flipHorizontal/flipVertical - flip is its own
// inverse (applying it twice is a no-op), so this same function converts local -> flipped-local in
// both directions.
function flipVector(v: { x: number; y: number }, node: WhiteboardNode): { x: number; y: number } {
  return { x: node.flipHorizontal ? -v.x : v.x, y: node.flipVertical ? -v.y : v.y };
}

// Converts a LOCAL offset vector (relative to a node's own center) to its WORLD/doc-space vector,
// matching the node's own render transform exactly - see the node div's own `transform: rotate(deg)
// scaleX(-1) scaleY(-1)` below (flip applied first/innermost, rotation second/outermost - same
// order whiteboardHandlers.ts's Canvas2D export calls ctx.rotate/ctx.scale in). `worldToLocalVector`
// below is its inverse.
function localToWorldVector(v: { x: number; y: number }, node: WhiteboardNode): { x: number; y: number } {
  const flipped = flipVector(v, node);
  return node.rotation ? rotateVector(flipped.x, flipped.y, node.rotation) : flipped;
}
// Inverse of localToWorldVector - what a screen-space drag delta (already zoom-corrected) means in
// the shape's OWN (possibly rotated AND flipped) local axes. Un-rotate first, then un-flip (flip is
// applied INNERMOST in the forward direction, so it's the LAST step to undo, mirroring
// localToWorldVector's own order in reverse).
function worldToLocalVector(v: { x: number; y: number }, node: WhiteboardNode): { x: number; y: number } {
  const unrotated = node.rotation ? rotateVector(v.x, v.y, -node.rotation) : v;
  return flipVector(unrotated, node);
}

// A box corner's actual WORLD/doc-space position, accounting for the node's own rotation AND flip
// (both applied about its own center, matching transformOrigin: "center" on the node's own wrapper
// div below).
function cornerWorldPoint(node: WhiteboardNode, corner: ResizeCorner): { x: number; y: number } {
  const center = nodeCenter(node);
  const offset = cornerLocalOffset(node.width, node.height, corner);
  const world = localToWorldVector(offset, node);
  return { x: center.x + world.x, y: center.y + world.y };
}

// Same idea as cornerLocalOffset/cornerWorldPoint above, just for the midpoint of the west/east
// edge instead of a corner (y stays 0 - vertically centered) - what the amplifier's lead-terminal
// drag (beginAmpLeadDrag) anchors the OPPOSITE side against, the same "solve so that point stays
// fixed in world space" trick the resize-corner math uses, just for a one-axis (width-only) resize.
function edgeLocalOffset(width: number, edge: "w" | "e"): { x: number; y: number } {
  return { x: (edge === "w" ? -width : width) / 2, y: 0 };
}
function edgeWorldPoint(node: WhiteboardNode, edge: "w" | "e"): { x: number; y: number } {
  const center = nodeCenter(node);
  const offset = edgeLocalOffset(node.width, edge);
  const world = localToWorldVector(offset, node);
  return { x: center.x + world.x, y: center.y + world.y };
}

// Given already-selected node and edge ids, adds every OTHER node AND edge sharing a groupId with
// one of them - a group is meant to act as one unit once formed (see WhiteboardNode.groupId's own
// doc comment), so any selection that catches part of a group (a marquee that only overlaps some of
// its members, e.g.) gets topped up to the whole group rather than leaving it half-selected.
function expandGroupSelection(
  nodeIds: Set<string>,
  edgeIds: Set<string>,
  nodes: WhiteboardNode[],
  edges: WhiteboardEdge[]
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const groupIds = new Set<string>();
  for (const n of nodes) if (n.groupId && nodeIds.has(n.id)) groupIds.add(n.groupId);
  for (const e of edges) if (e.groupId && edgeIds.has(e.id)) groupIds.add(e.groupId);
  if (groupIds.size === 0) return { nodeIds, edgeIds };
  const nextNodes = new Set(nodeIds);
  const nextEdges = new Set(edgeIds);
  for (const n of nodes) if (n.groupId && groupIds.has(n.groupId)) nextNodes.add(n.id);
  for (const e of edges) if (e.groupId && groupIds.has(e.groupId)) nextEdges.add(e.id);
  return { nodeIds: nextNodes, edgeIds: nextEdges };
}

const ANCHOR_SIDES: Exclude<WhiteboardAnchorSide, "auto">[] = ["top", "right", "bottom", "left"];
// Every shape type EXCEPT these two has a meaningful "attach a connector here" edge - a plain
// x/y/width/height box that resolveAnchorPoint/resolveAutoSide can pick a side of, regardless of
// which of the toolbar's palette groups (Basic/General/Waveforms/Science/Charts & Plots/...) it
// comes from, so this is a denylist rather than an allowlist of specific shapeTypes: new shapes
// stay connectable by default without needing to be added here. "freehand" ink and free-floating
// "text" are the only two with no such natural anchor, so they don't show connection dots, don't
// show the hover "quick connect" arrows, and don't accept connector drops aimed at their body (a
// connector can still end at a free point over them, same as empty canvas).
const NON_CONNECTABLE_SHAPES = new Set<WhiteboardShapeType>(["text", "freehand"]);
function isConnectableShape(shapeType: WhiteboardShapeType): boolean {
  return !NON_CONNECTABLE_SHAPES.has(shapeType);
}

type Interaction =
  | {
      mode: "move";
      ids: string[];
      startClientX: number;
      startClientY: number;
      startNodes: WhiteboardNode[];
      // Selected connectors (grouped with these nodes, or just selected alongside them) riding
      // along by the same dx/dy - see nudgeEdgeBy for which of their points actually move.
      startEdges: WhiteboardEdge[];
      // The actually-clicked node (always a member of startNodes) - what snapping (see
      // isSnapEnabled) measures against when several nodes move together as a group, so the WHOLE
      // group's relative layout is preserved (one shared dx/dy) while still landing the node the
      // user actually grabbed on the lattice, the same "snap the thing you're dragging" feel a
      // single-node move gets for free.
      anchorId: string;
    }
  | {
      mode: "resize";
      id: string;
      corner: ResizeCorner;
      startClientX: number;
      startClientY: number;
      startNode: WhiteboardNode;
      // The OPPOSITE corner's world/doc-space position, fixed at drag start - what the resize math
      // solves new x/y against so that corner visually stays put even as the box rotates around its
      // own (recalculated) center every render. See cornerWorldPoint's own doc comment.
      anchorWorld: { x: number; y: number };
    }
  // Rotation is a DELTA from drag start: startAngle is the pointer's own angle around `center` at
  // pointer-down, and each move adds (current pointer angle - startAngle) to the node's own
  // startNode.rotation - see the "rotate" pointer-move branch's own doc comment for why an absolute
  // "pointer angle IS the rotation" formula (what this used to be) breaks once the rotate handle
  // itself doesn't rest at a fixed, predictable angle around center (rendering it at the box's
  // top-right corner instead of top-center, for a non-square box, means its own resting angle isn't
  // simply "straight up" anymore).
  | { mode: "rotate"; id: string; startNode: WhiteboardNode; center: { x: number; y: number }; startAngle: number }
  // Dragging one of an "amplifier" node's lead TERMINALS (see beginAmpLeadDrag) - a diagrams.net-
  // style "grab the actual line" shape-specific handle, the first of its kind in this file (every
  // other special-purpose handle so far - angle's ray lengths - is style-panel-only). A mostly-
  // horizontal drag is structurally a one-axis (width-only) resize: it grows/shrinks the node's own
  // width AND the lead's own length together (keeping the triangle body and the OPPOSITE edge fixed
  // in world space, via anchorWorld - see edgeWorldPoint), so the terminal itself tracks the cursor
  // instead of just changing a value the whole box has to rescale to visualize. A mostly-vertical
  // drag instead bends that one lead's own yOffset, independent of width/height entirely.
  //
  // `axisLocked` starts undefined and is set (mutated directly on this object - see the "ampLead"
  // pointer-move branch) the FIRST time cumulative movement crosses AMP_LEAD_INTENT_THRESHOLD, then
  // reused for the rest of the gesture rather than re-deciding "x or y" from the live delta every
  // frame. Two things this fixes that a naive per-frame |dx| vs |dy| comparison doesn't: (1) a real
  // mouse's first few pixels of movement are rarely perfectly axis-aligned, so without a dead zone
  // and a locked choice, a deliberate vertical drag could commit a stray horizontal (length) change
  // on its very first frame before the gesture's true direction is clear; (2) a plain click (never
  // crosses the threshold, axisLocked stays undefined for the WHOLE gesture) is then trivially
  // distinguished from a drag at pointer-up by checking axisLocked instead of a separate raw-
  // distance check that could disagree with whatever the move handler already decided.
  | {
      mode: "ampLead";
      id: string;
      which: "inputTop" | "inputBottom" | "output";
      startClientX: number;
      startClientY: number;
      startNode: WhiteboardNode;
      anchorWorld: { x: number; y: number };
      axisLocked?: "x" | "y";
    }
  // Dragging one of a "graph" node's own manually-plotted WhiteboardNode.graphPoints (see its own
  // doc comment) - staged through the SAME liveNodes mechanism resize/rotate already use (the drag
  // only ever changes this one node's own graphPoints array, so there's no need for yet another
  // parallel live-state slice the way waypoint/moveEdge needed their own for EDGES).
  | { mode: "graphPoint"; id: string; index: number; startClientX: number; startClientY: number; startNode: WhiteboardNode }
  // Dragging one of a chart's data-space annotation markers (see whiteboardTypes.ts's
  // ChartAnnotation) - same shape as "graphPoint" above and for the same reason: it only ever
  // rewrites this one node's own chartAnnotations array.
  | { mode: "chartAnnotation"; id: string; index: number; startClientX: number; startClientY: number; startNode: WhiteboardNode }
  // Dragging a handle on an image node's crop rectangle while that node is in crop mode (see
  // croppingNodeId). A side handle moves one edge with the opposite one pinned; a CORNER handle
  // moves two edges at once, which is what lets a crop be dragged at any angle rather than one axis
  // at a time. `inside` instead pans the whole crop rectangle without resizing it - dragging the
  // kept region around to reframe, the other half of what a crop tool has to do.
  | { mode: "imageCrop"; id: string; handle: CropHandle; startNode: WhiteboardNode; startPointer: { x: number; y: number } }
  // Dragging one bar/line-point/scatter-dot of a "barChart"/"lineChart"/"scatterPlot" node's own
  // WhiteboardNode.chartData[index] vertically to change that one value - see beginChartDataDrag's
  // own doc comment for why `pixelsPerUnit` is captured once at gesture start rather than
  // recomputed live from the (self-referentially scale-dependent) chart layout every frame.
  | { mode: "chartDataPoint"; id: string; index: number; startClientY: number; startValue: number; pixelsPerUnit: number; startNode: WhiteboardNode }
  | { mode: "marquee"; startDocX: number; startDocY: number }
  | { mode: "pan"; startClientX: number; startClientY: number; startPan: { x: number; y: number } }
  | { mode: "freehand"; points: { x: number; y: number }[]; lastClientX: number; lastClientY: number }
  | { mode: "eraser"; lastDocX: number; lastDocY: number; hitIds: Set<string>; eraseAllShapes: boolean }
  | {
      mode: "connector";
      // null edgeId = creating a brand new edge; otherwise reattaching an existing one's endpoint.
      // The rest of that edge's fields (color/style/arrows) come from page.edges.find(edgeId) at
      // commit time, not from here - this only needs to know which end is moving and where the
      // OTHER (fixed) end currently resolves to.
      edgeId: string | null;
      end: "source" | "target";
      fixed: WhiteboardEndpoint;
      // True when this gesture started because the Arrows toolbar tool was armed (see
      // WhiteboardEditor's ARROW_PRESETS) - a deliberate "I want to draw a connector" action, so
      // releasing over empty canvas still creates a free-floating arrow. False for an ad-hoc drag
      // off a hovered node's connection dot in plain select mode, where releasing over empty space
      // is treated as "changed my mind" and discarded instead (see handlePointerUp's own comment).
      deliberate: boolean;
      // A stable doc-space reference point for the FIXED end, resolved once at gesture start (a
      // node's own center when fixed.nodeId is set, since that never moves mid-drag the way an
      // "auto" anchor point would as the other end moves; the free point itself otherwise) - what
      // pathPoints' deviations are measured against for computeCurveBowFromPath, so the curve's
      // bow direction reflects the actual gesture rather than a point that was itself still moving.
      fixedRefPoint: { x: number; y: number };
      // The pointer's own path over the course of THIS gesture (never saved to the document - see
      // computeCurveBowFromPath's own doc comment) - purely what decides which way a "Curved"
      // connector's curveBow bows, so the created edge curves the direction it was actually drawn.
      pathPoints: { x: number; y: number }[];
      lastPathClientX: number;
      lastPathClientY: number;
    }
  | {
      // Dragging one EXISTING bend point of an edge's WhiteboardEdge.waypoints (beginWaypointDrag,
      // `index` = its current position) - a new one is inserted directly (no drag phase) by
      // double-clicking the edge's own body instead (see insertWaypointAtDoubleClick).
      mode: "waypoint";
      edgeId: string;
      index: number;
      startWaypoints: { x: number; y: number }[];
    }
  | {
      // Dragging an edge's whole BODY (its fat invisible hit-stroke, not a specific endpoint/
      // waypoint dot) to translate it - see beginMoveEdge. Only ever moves a FREE-FLOATING endpoint
      // (WhiteboardEndpoint.nodeId absent); an endpoint anchored to a shape is left untouched, since
      // its position is derived from that shape and "moving the edge" has no meaning for it (see
      // handlePointerMove's own "moveEdge" branch). An edge with both ends anchored to shapes
      // therefore has nothing this gesture can change at all - selecting it still works, dragging
      // its body just does nothing, which is the correct behavior for a connector whose entire path
      // comes from the two shapes it connects.
      mode: "moveEdge";
      id: string;
      startClientX: number;
      startClientY: number;
      startEdge: WhiteboardEdge;
    };

// The eight resize grips plus "inside" (pan the whole crop) - see the "imageCrop" Interaction
// variant. Corner names follow the compass convention every resize handle in this file already uses.
type CropHandle = "left" | "right" | "top" | "bottom" | "nw" | "ne" | "sw" | "se" | "inside";

// Below this on-screen movement (CSS px, pre-zoom-correction) between two recorded connector-drag
// path points, a new one isn't recorded - same "don't bloat with near-duplicate points" reasoning
// as FREEHAND_MIN_POINT_DISTANCE, just for the ephemeral path computeCurveBowFromPath reads instead
// of one that gets saved to the document.
const CURVE_PATH_MIN_POINT_DISTANCE = 4;

// Below this on-screen distance (CSS px, pre-zoom-correction), a connector gesture is treated as a
// stray click rather than a deliberate drag - keeps a plain click with the Arrows tool armed from
// creating a zero-length arrow nobody meant to draw.
const MIN_CONNECTOR_DRAG_DISTANCE = 6;

// Below this on-screen distance (CSS px, pre-zoom-correction), an amplifier lead-terminal gesture
// hasn't shown its intent yet - no length/bend change commits, and the drag's eventual x/y axis
// isn't decided (see the "ampLead" Interaction variant's own axisLocked doc comment). A gesture
// that never crosses this at all is a plain click, a no-op (there's nothing left to toggle now
// that the two input leads are always independent) - same "stray click vs. real drag" distinction
// MIN_CONNECTOR_DRAG_DISTANCE makes, just tighter since committing even a tiny stray length/bend
// change here would be more noticeable than it is for a connector.
const AMP_LEAD_INTENT_THRESHOLD = 5;

export interface WhiteboardCanvasHandle {
  zoomBy: (factor: number) => void;
  resetView: () => void;
  fitToContent: (bounds: BoundsBox) => void;
  animateFitToBounds: (bounds: BoundsBox, paddingPx?: number, durationMs?: number) => void;
  focusPoint: (docX: number, docY: number, minZoom?: number) => void;
  // Called by WhiteboardEditor.tsx once the user picks a shape from the quick-connect popover that
  // opens after clicking one of a node's hover arrows (see onQuickConnectArrowClick below) - builds
  // and places that shape, connected to the source node, in one step.
  placeConnectedShape: (sourceNodeId: string, side: Exclude<WhiteboardAnchorSide, "auto">, shapeType: WhiteboardShapeType, overrides?: Partial<WhiteboardNode>) => void;
  // Phone Presenter Remote hooks: stream a remote laser dot/trail, spotlight beam, and live
  // freehand pen strokes directly onto the presentation canvas without touching desktop pointer state.
  pushRemoteLaser: (docX: number, docY: number, isStart?: boolean) => void;
  releaseRemoteLaser: () => void;
  pushRemoteSpotlight: (docX: number, docY: number) => void;
  releaseRemoteSpotlight: () => void;
  setRemoteFreehandPreview: (points: { x: number; y: number }[] | null) => void;
  commitRemoteFreehand: (points: { x: number; y: number }[]) => void;
  // Live animation preview hooks for the Whiteboard Animate Studio panel
  previewNodeAnimation: (nodeId: string, anim: WhiteboardNodeAnimation, slideSize?: { width: number; height: number }) => void;
  previewSlideAnimations: (nodes: WhiteboardNode[], slideSize?: { width: number; height: number }) => void;
}

interface WhiteboardCanvasProps {
  page: WhiteboardPage;
  showGrid: boolean;
  canvasTheme?: WhiteboardCanvasTheme;
  gridStyle?: WhiteboardGridStyle;
  handArmed?: boolean;
  eraserArmed?: boolean;
  smartInkEnabled?: boolean;
  onEraserDeleteNodes?: (nodeIds: string[]) => void;
  // See WhiteboardDocument.snapToGrid's own doc comment - independent of showGrid, consulted by
  // isSnapEnabled for move/resize drags and free-floating connector endpoint/waypoint drags.
  snapToGrid: boolean;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  pan: { x: number; y: number };
  onPanChange: (pan: { x: number; y: number }) => void;
  selectedNodeIds: Set<string>;
  selectedEdgeIds: Set<string>;
  onSelectionChange: (nodeIds: Set<string>, edgeIds: Set<string>) => void;
  onAddNode: (node: WhiteboardNode) => void;
  // Hover-arrow "quick clone + connect" (see HoverConnectArrows below) - one undo step for both.
  onAddNodeWithEdge: (node: WhiteboardNode, edge: WhiteboardEdge) => void;
  onEditNode: (before: WhiteboardNode, after: WhiteboardNode) => void;
  onBatchEditNodes: (before: WhiteboardNode[], after: WhiteboardNode[]) => void;
  // Shapes and connectors edited together as one undo step - dragging/nudging a mixed selection.
  onBatchEditItems: (beforeNodes: WhiteboardNode[], afterNodes: WhiteboardNode[], beforeEdges: WhiteboardEdge[], afterEdges: WhiteboardEdge[]) => void;
  onDeleteNode: (node: WhiteboardNode) => void;
  onAddEdge: (edge: WhiteboardEdge) => void;
  onEditEdge: (before: WhiteboardEdge, after: WhiteboardEdge) => void;
  onDeleteEdge: (edge: WhiteboardEdge) => void;
  // Which shape the toolbar's palette has armed, if any - the next plain click on empty canvas
  // drops a new node of this type there. Cleared (via onShapePlaced) immediately after, EXCEPT for
  // "freehand": the pen tool stays armed across strokes (see handlePointerUp's freehand branch) so
  // sketching several strokes in a row doesn't need re-clicking the tool each time.
  armedShapeType: WhiteboardShapeType | null;
  // Ink color/width the pen tool draws new strokes with (the toolbar's pen popover owns them).
  penColor?: string;
  penWidth?: number;
  penHighlighter?: boolean;
  onShapePlaced: () => void;
  // The edge-drawing tool's own armed state, kept separate from armedShapeType so a shape and the
  // connector tool can never both be "in progress" at once - see WhiteboardEditor's toolbar. Unlike
  // armedShapeType, this never auto-disarms after one use (same "stays armed across uses" treatment
  // as armedShapeType === "freehand" gets) - drawing several arrows/lines in a row is the common
  // case, not the exception. armedConnectorOverrides is the picked preset's style (color/dash/
  // routing/arrowheads - see WhiteboardEditor's ARROW_PRESETS), merged onto
  // createDefaultWhiteboardEdge's own defaults both for the live drag preview and the finished edge.
  connectorArmed: boolean;
  armedConnectorOverrides?: Partial<WhiteboardEdge>;
  // The laser pointer tool's armed state (see the "Laser pointer" toolbar button in
  // WhiteboardEditor.tsx) - a purely visual, never-saved glowing trail that follows the pointer,
  // for pointing things out live (e.g. while screen-recording a walkthrough) without marking up the
  // actual diagram. Unlike every other tool here, it has no document-side effect at all: no node,
  // no edge, nothing that touches undo history - see this file's own laserTrail state.
  laserArmed: boolean;
  // Spotlight presentation tool: dims the rest of the viewport around the pointer/remote beam.
  spotlightArmed?: boolean;
  // A hover arrow (see HoverConnectArrows below) was clicked - WhiteboardEditor.tsx opens its
  // quick-connect shape-picker popover near `screenPoint` in response; the actual placement happens
  // later, once a shape is picked, via the WhiteboardCanvasHandle's placeConnectedShape.
  onQuickConnectArrowClick: (nodeId: string, side: Exclude<WhiteboardAnchorSide, "auto">, screenPoint: { x: number; y: number }) => void;
  // Right-clicked a node or edge - WhiteboardEditor.tsx opens its context menu (export selection as
  // PNG, delete) near `screenPoint`. Selection is already updated to `nodeIds`/`edgeIds` by the time
  // this fires (see the node/edge onContextMenu handlers below: right-clicking something already
  // part of a multi-selection keeps that whole selection; right-clicking something outside it
  // replaces the selection with just that one item first, same convention most apps use).
  onItemContextMenu: (nodeIds: Set<string>, edgeIds: Set<string>, screenPoint: { x: number; y: number }) => void;
  // Mirrors `liveNodes` (this component's own in-progress-drag staging state) out to the parent -
  // WhiteboardEditor.tsx merges it into what it hands the style panel, so numeric fields (rotation,
  // amplifier lead lengths, position, ...) update live as a shape is dragged instead of only once
  // the drag commits to the store on pointer-up (which is when the store itself - and hence
  // ordinary `selectedNodes` built from it - would otherwise first see the change). `null` while no
  // node-editing drag is in progress. On-screen readouts that live INSIDE this canvas (the rotate
  // angle popover, the amplifier lead handles) don't need this prop at all - they already read
  // `liveNodes`/`interactionRef` directly during render.
  onLiveNodesChange?: (nodes: WhiteboardNode[] | null) => void;
  onLiveEdgesChange?: (edges: WhiteboardEdge[] | null) => void;
  // A "table" node's own currently-selected cell/row/column range (or null) - see
  // WhiteboardTable.tsx's own onRangeChange prop doc comment for why this needs to reach
  // WhiteboardStylePanel.tsx (its "Cell" background/border-style controls). Fired with the owning
  // node's id since, unlike selectedNodeIds, only one table's own internal range is ever "live" at a
  // time regardless of how many nodes exist.
  onTableRangeChange?: (nodeId: string, range: { r0: number; c0: number; r1: number; c1: number } | null) => void;
  // Resolves an "image" node's stored asset filename to a URL this WebView can actually load.
  // Supplied by WhiteboardEditor (which knows the library root and this whiteboard's id) rather than
  // computed here, exactly like the same resolver renderWhiteboardToCanvas takes - a canvas shouldn't
  // need to know where the Briefcast folder lives to draw a photo. Returns null while the library
  // root is still resolving, which renders as the "Loading image…" placeholder.
  imageSrcFor?: (node: WhiteboardNode) => string | null;
  // Raw image bytes dropped onto the canvas, with the document-space point they landed on - the
  // editor owns the actual import (it has the whiteboard id and the undo stack); this just reports
  // the gesture. Returning without a handler leaves drops to the browser's default (nothing).
  onImageDrop?: (files: File[], docPoint: { x: number; y: number }) => void;
  onSlidesFileDrop?: (file: File, docPoint: { x: number; y: number }) => void;
  // Which image node is in crop mode, owned by WhiteboardEditor rather than locally here so the
  // style panel's own Crop button can drive the same state this canvas's double-click gesture does -
  // two entry points into one mode, not two modes. Transient view state, never saved: the crop
  // itself lives on the node, "I am adjusting it right now" does not.
  croppingNodeId: string | null;
  setCroppingNodeId: (id: string | null) => void;
  // A full replacement nodes array the style panel is previewing mid-slider-drag - rendered instead
  // of page.nodes, but never written to the store. This is what lets a slider update the shape in
  // real time while still producing exactly ONE undo entry on release.
  //
  // It has to be a display-only channel rather than just committing on every tick: committing per
  // tick pushes an undo entry and triggers a full re-render (and, for the lattice fields, a complete
  // 3D mesh rebuild) on every pixel of travel - see LiveRangeSlider's own doc comment in
  // WhiteboardStylePanel.tsx for the incident that established this.
  previewNodes?: WhiteboardNode[] | null;
  previewEdges?: WhiteboardEdge[] | null;
  removingBackgroundNodeId?: string | null;
  studyMode?: boolean;
  onOpenTopicDrawer?: (nodeId: string) => void;
  formatPainterActive?: boolean;
  onApplyFormatPainter?: (targetNodeId: string) => void;
  // Presentation animation runtime (PowerPoint Entrance, Emphasis, Exit & Motion Paths)
  presentMode?: boolean;
  presentBuildStep?: number;
  presentSlideKey?: string;
  presentSlideSize?: { width: number; height: number };
  showAnimationBadges?: boolean;
}

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

// SVG <marker> content doesn't reliably inherit the stroking path's color across the WebView2
// versions this app targets (that needs `fill="context-stroke"`, a newer addition some installs
// won't have yet) - so instead of one shared marker, one is defined per distinct (arrowhead type,
// edge stroke color) combination actually in use and referenced by a keyed id. Cheap in practice:
// a whiteboard has a handful of colors and arrow types at most, not one marker per edge.
function markerId(type: ArrowheadType, color: string): string {
  return `wb-arrow-${type}-${color.replace(/[^a-zA-Z0-9]/g, "")}`;
}

// The actual marker content for each arrowhead type, in a shared 0..10 (x) × 0..10 (y) local box
// with the tip at x=10 - orient="auto" rotates this so local +x points along the path's direction
// of travel at that end, and refX/refY (set on the <marker> element itself) is deliberately a
// touch left of the true tip so the arrowhead slightly overshoots the path's mathematical endpoint
// rather than sitting with its base flush against it - the same convention (and refX/refY values)
// the previous single-type marker used, just generalized across shapes. Hand-tuned to visually
// match drawArrowhead's Canvas2D versions in whiteboardHandlers.ts (used for PNG export) so the
// live view and the export show the same arrowheads.
function markerContentFor(type: Exclude<ArrowheadType, "none">, color: string): React.ReactNode {
  switch (type) {
    case "triangle":
      return <path d="M0,0 L10,5 L0,10 Z" fill={color} />;
    case "block":
      return <path d="M0,0 L10,5 L0,10 L3,5 Z" fill={color} />;
    case "triangleOpen":
      return <path d="M2,0 L10,5 L2,10" fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />;
    case "diamond":
      return <path d="M0,5 L5,1.5 L10,5 L5,8.5 Z" fill={color} />;
    case "circle":
      return <circle cx="6" cy="5" r="4" fill={color} />;
  }
}

const MARKER_REF: Record<Exclude<ArrowheadType, "none">, number> = {
  triangle: 8.5,
  block: 8.5,
  triangleOpen: 8.5,
  diamond: 9,
  circle: 9,
};

// Builds a smoothed SVG path through a freehand stroke's LOCAL points (already denormalized to the
// node's own 0..width/0..height box) - quadratic curves through consecutive midpoints, same
// technique as whiteboardHandlers.ts's freehandPath (Canvas2D version), just emitting a `d` string
// instead of ctx calls so the PNG export and the live DOM view render identically.
function smoothedPathD(points: { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y} L ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const mid = { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 };
    d += ` Q ${points[i].x} ${points[i].y} ${mid.x} ${mid.y}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

// Renders `source` (an "equation" node's WhiteboardNode.text, holding raw LaTeX - see that
// shapeType's own doc comment) as real typeset math via KaTeX, memoized so retyping-unrelated
// re-renders of the parent (panning, other nodes moving, etc.) don't re-run KaTeX every frame.
// throwOnError:false makes malformed LaTeX render as an inline error message instead of throwing,
// which matters here specifically because this runs on every keystroke while the source is still
// mid-edit and often momentarily invalid (an unclosed \frac{, say) - throwing would crash the
// canvas rather than just showing a red error span until the syntax is finished.
function InlineMathRun({ latex, fontSize, color }: { latex: string; fontSize?: number; color?: string }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(latex, { throwOnError: false, displayMode: false, output: "html", strict: false });
    } catch {
      return "";
    }
  }, [latex]);
  if (!html) return <span style={{ fontSize, color }}>{latex}</span>;
  return (
    <span
      className="inline-block align-baseline [&_.katex]:text-[1em]"
      style={{ fontSize, color }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function EquationDisplay({ source, fontSize, color }: { source: string; fontSize: number; color: string }) {
  const html = useMemo(() => {
    try {
      const withSlots = (source || "").replace(/\{\s*\}/g, "{\\color{#9ca3af}{\\square}}");
      return katex.renderToString(withSlots || "\\;", { throwOnError: false, displayMode: true, output: "html", strict: false });
    } catch {
      return "";
    }
  }, [source]);
  return (
    <div
      className="[&_.katex-display]:m-0"
      style={{ fontSize, color, lineHeight: 1.2 }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

const WhiteboardCanvas = forwardRef<WhiteboardCanvasHandle, WhiteboardCanvasProps>(({
  page,
  showGrid,
  canvasTheme = "light",
  gridStyle,
  handArmed = false,
  eraserArmed = false,
  smartInkEnabled = true,
  onEraserDeleteNodes,
  snapToGrid,
  zoom,
  onZoomChange,
  pan,
  onPanChange,
  selectedNodeIds,
  selectedEdgeIds,
  onSelectionChange,
  onAddNode,
  onAddNodeWithEdge,
  onEditNode,
  onBatchEditNodes,
  onBatchEditItems,
  onDeleteNode,
  onAddEdge,
  onEditEdge,
  onDeleteEdge,
  armedShapeType,
  penColor = "#111111",
  penWidth = 2.5,
  penHighlighter = false,
  onShapePlaced,
  connectorArmed,
  armedConnectorOverrides,
  laserArmed,
  spotlightArmed = false,
  onQuickConnectArrowClick,
  onItemContextMenu,
  onLiveNodesChange,
  onLiveEdgesChange,
  onTableRangeChange,
  imageSrcFor,
  onImageDrop,
  onSlidesFileDrop,
  croppingNodeId,
  setCroppingNodeId,
  previewNodes,
  previewEdges,
  removingBackgroundNodeId,
  studyMode = false,
  onOpenTopicDrawer,
  formatPainterActive = false,
  onApplyFormatPainter,
  presentMode = false,
  presentBuildStep = 0,
  presentSlideKey = "",
  presentSlideSize,
  showAnimationBadges = false,
}, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const nodeAnimDomMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeNodeAnimsRef = useRef<{ slideKey: string; anim: Animation; infinite: boolean }[]>([]);
  const prevAnimSlideKeyRef = useRef<string>("");
  const cameraAnimRef = useRef<number | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (cameraAnimRef.current !== null) cancelAnimationFrame(cameraAnimRef.current);
    };
  }, []);
  const interactionRef = useRef<Interaction | null>(null);
  const [liveNodes, setLiveNodes] = useState<WhiteboardNode[] | null>(null);
  // Mirrors liveNodes out to the parent throttled during drag to prevent style panel DOM layout thrashing
  useEffect(() => {
    if (!liveNodes) {
      onLiveNodesChange?.(null);
      return;
    }
    const timer = setTimeout(() => {
      onLiveNodesChange?.(liveNodes);
    }, 60);
    return () => clearTimeout(timer);
  }, [liveNodes, onLiveNodesChange]);
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);
  const [smartSpacings, setSmartSpacings] = useState<SmartSpacingBadge[]>([]);
  const [erasingIds, setErasingIds] = useState<Set<string>>(new Set());
  const [eraserCursor, setEraserCursor] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!eraserArmed) {
      setErasingIds((prev) => (prev.size > 0 ? new Set() : prev));
      setEraserCursor((prev) => (prev !== null ? null : prev));
    }
  }, [eraserArmed]);
  const [marqueeRect, setMarqueeRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [connectorPreview, setConnectorPreview] = useState<{
    from: { x: number; y: number; side: "top" | "right" | "bottom" | "left" | null };
    to: { x: number; y: number; side: "top" | "right" | "bottom" | "left" | null };
    mindmapStyle?: boolean;
  } | null>(null);
  // Live-updated bow for connectorPreview's own curve, computed from the gesture's pathPoints so
  // far - keeps the drag preview showing the SAME direction the committed edge will actually get,
  // rather than a fixed placeholder direction until release (see computeCurveBowFromPath).
  const [connectorPreviewBow, setConnectorPreviewBow] = useState<number>(DEFAULT_CURVE_BOW);
  const penStyleRef = useRef({ color: penColor, width: penWidth, highlighter: penHighlighter });
  penStyleRef.current = { color: penColor, width: penWidth, highlighter: penHighlighter };
  const [freehandPreview, setFreehandPreview] = useState<{ x: number; y: number }[] | null>(null);
  // The laser pointer's trail - each point stamped with when it was recorded (performance.now(),
  // ms) so rendering can age it out smoothly. Never touches the document/undo stack - see
  // laserArmed's own doc comment on the props interface.
  const [laserTrail, setLaserTrail] = useState<{ x: number; y: number; t: number }[]>([]);
  // Active hold position from the phone presenter remote so holding a finger/air-pointer steady
  // keeps the red laser dot shining until released (while the trail smoothly tapers into it).
  const [remoteLaserHead, setRemoteLaserHead] = useState<{ x: number; y: number } | null>(null);
  // Active spotlight beam position (either remote phone touch/air-pointer or desktop mouse hover).
  const [remoteSpotlightHead, setRemoteSpotlightHead] = useState<{ x: number; y: number } | null>(null);
  const [mouseSpotlightHead, setMouseSpotlightHead] = useState<{ x: number; y: number } | null>(null);
  // Throttles laser-point recording by on-screen distance (see LASER_MIN_POINT_DISTANCE) - a plain
  // ref since it's pure bookkeeping for that throttle, not something a re-render needs to reflect.
  const lastLaserClientRef = useRef<{ x: number; y: number } | null>(null);
  // Shared across move/resize/rotate (only one is ever active at a time) - see
  // NODE_DRAG_MIN_POINT_DISTANCE's own doc comment for why this gating exists at all.
  const lastDragClientRef = useRef<{ x: number; y: number } | null>(null);
  // Live-in-progress waypoints for whichever edge is currently having a bend point dragged (see the
  // "waypoint" Interaction mode) - same "stage locally, commit once" pattern liveNodes uses for
  // node drags, so a whole drag becomes one undo step instead of one per pointermove tick.
  const [liveWaypointsEdgeId, setLiveWaypointsEdgeId] = useState<string | null>(null);
  const [liveWaypoints, setLiveWaypoints] = useState<{ x: number; y: number }[] | null>(null);
  // Live-in-progress position for whichever edge is currently having its whole BODY dragged (see
  // beginMoveEdge/the "moveEdge" Interaction mode) - same "stage locally, commit once on release"
  // pattern liveNodes uses for node drags, so a drag becomes one undo step instead of one per
  // pointermove tick.
  const [liveEdges, setLiveEdges] = useState<WhiteboardEdge[] | null>(null);
  useEffect(() => {
    if (!liveEdges) {
      onLiveEdgesChange?.(null);
      return;
    }
    const timer = setTimeout(() => {
      onLiveEdgesChange?.(liveEdges);
    }, 60);
    return () => clearTimeout(timer);
  }, [liveEdges, onLiveEdgesChange]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [connectorHoverNodeId, setConnectorHoverNodeId] = useState<string | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  // Leaving the node selected is the only state in which crop mode makes sense - selecting something
  // else (or clearing the selection) should drop it, or the overlay would sit on a node the user has
  // visibly moved on from and keep swallowing pointer events over it.
  useEffect(() => {
    if (croppingNodeId && !selectedNodeIds.has(croppingNodeId)) setCroppingNodeId(null);
  }, [croppingNodeId, selectedNodeIds, setCroppingNodeId]);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);

  // An in-progress canvas drag wins over a style-panel preview: both are "uncommitted display-only
  // state", but only one gesture can be happening at a time, and the drag is the one the pointer is
  // currently driving.
  //
  // The preview holds only the shapes being previewed (the selection), so it's merged over the page
  // rather than standing in for it - used as the whole node list, every unselected shape vanished
  // for as long as a style slider was held.
  const previewedNodes = useMemo(() => {
    if (!previewNodes) return null;
    const byId = new Map(previewNodes.map((n) => [n.id, n]));
    return page.nodes.map((n) => byId.get(n.id) ?? n);
  }, [previewNodes, page.nodes]);
  const previewedEdges = useMemo(() => {
    if (!previewEdges) return null;
    const byId = new Map(previewEdges.map((ed) => [ed.id, ed]));
    return page.edges.map((ed) => byId.get(ed.id) ?? ed);
  }, [previewEdges, page.edges]);
  const nodes = liveNodes ?? previewedNodes ?? page.nodes;
  const nodesById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const edges = liveEdges ?? previewedEdges ?? page.edges;
  const collapsedState = useMemo(() => getCollapsedState(nodes, edges), [nodes, edges]);
  const visibleNodes = useMemo(
    () => (collapsedState.hiddenNodeIds.size === 0 ? nodes : nodes.filter((n) => !collapsedState.hiddenNodeIds.has(n.id))),
    [nodes, collapsedState.hiddenNodeIds]
  );
  const visibleEdges = useMemo(
    () => (collapsedState.hiddenEdgeIds.size === 0 ? edges : edges.filter((ed) => !collapsedState.hiddenEdgeIds.has(ed.id))),
    [edges, collapsedState.hiddenEdgeIds]
  );
  // Phase 4 Viewport Frustum Culling: skips off-screen DOM nodes/SVGs on large boards (>40 nodes)
  // while guaranteeing selected, hovered, editing, and connector-target items always stay mounted.
  const culled = useMemo(() => {
    if (containerSize.width <= 0 || containerSize.height <= 0) {
      return { nodes: visibleNodes, edges: visibleEdges, culledCount: 0 };
    }
    const safeZoom = Math.max(0.05, zoom);
    const viewport = {
      minX: -pan.x / safeZoom,
      minY: -pan.y / safeZoom,
      maxX: (containerSize.width - pan.x) / safeZoom,
      maxY: (containerSize.height - pan.y) / safeZoom,
    };
    const alwaysKeepNodes = new Set<string>(selectedNodeIds);
    if (hoveredNodeId) alwaysKeepNodes.add(hoveredNodeId);
    if (editingNodeId) alwaysKeepNodes.add(editingNodeId);
    if (connectorHoverNodeId) alwaysKeepNodes.add(connectorHoverNodeId);
    if (croppingNodeId) alwaysKeepNodes.add(croppingNodeId);
    return cullVisibleItems(visibleNodes, visibleEdges, viewport, alwaysKeepNodes, selectedEdgeIds);
  }, [visibleNodes, visibleEdges, containerSize, zoom, pan, selectedNodeIds, selectedEdgeIds, hoveredNodeId, editingNodeId, connectorHoverNodeId, croppingNodeId]);
  const renderedNodes = culled.nodes;
  const renderedEdges = culled.edges;
  const layerOrder = useMemo(() => resolvePageLayerOrder({ nodes, edges }), [nodes, edges]);

  const [, setFillImageTick] = useState(0);
  useEffect(() => {
    for (const n of nodes) {
      const src = fillImageSrc(n, imageSrcFor);
      if (src && !getCachedWhiteboardImage(src)) {
        preloadWhiteboardImage(src)
          .then(() => setFillImageTick((t) => t + 1))
          .catch(() => {});
      }
    }
  }, [nodes, imageSrcFor]);

  const clientToDoc = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return { x: (clientX - rect.left - pan.x) / zoom, y: (clientY - rect.top - pan.y) / zoom };
    },
    [pan, zoom]
  );

  // ---- Laser pointer trail fade ------------------------------------------------------------------
  // The trail needs to keep shrinking even while the pointer sits still (a real laser dot doesn't
  // freeze mid-fade), so this runs its own rAF loop pruning points older than LASER_FADE_MS -
  // pointermove alone only re-renders when the pointer actually moves. Stops entirely (and clears
  // whatever's left) the moment the tool is disarmed, so nothing lingers after switching tools.
  useEffect(() => {
    if (!laserArmed) {
      setLaserTrail((prev) => (prev.length > 0 ? [] : prev));
      setRemoteLaserHead((prev) => (prev !== null ? null : prev));
      return;
    }
    let frame: number;
    const tick = () => {
      // Always writes a fresh (filter()-returned) array, even on a frame where nothing actually
      // aged out, so the render below - which computes each point's fade purely from performance.now()
      // - gets a re-render every frame and animates smoothly instead of only updating in the choppy
      // steps a "did anything actually change" bailout would produce. Cheap enough for a small,
      // short-lived trail; only runs while this opt-in tool is armed.
      const cutoff = performance.now() - LASER_FADE_MS;
      setLaserTrail((prev) => prev.filter((p) => p.t >= cutoff));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [laserArmed]);

  useEffect(() => {
    if (!spotlightArmed) {
      setRemoteSpotlightHead((prev) => (prev !== null ? null : prev));
      setMouseSpotlightHead((prev) => (prev !== null ? null : prev));
    }
  }, [spotlightArmed]);

  // ---- Space-bar temporary pan tool (same convention as Figma/draw.io) ------------------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && !editingNodeId) setSpaceHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [editingNodeId]);

  // Changes zoom while keeping the document point currently under (clientX, clientY) fixed on
  // screen - the standard "zoom towards the cursor" feel. Also used (with the viewport's own
  // center as the anchor) by the imperative handle below, so toolbar zoom buttons and fit-to-
  // content get the exact same math as wheel-zoom.
  const zoomAtClientPoint = useCallback(
    (newZoom: number, clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) {
        onZoomChange(newZoom);
        return;
      }
      const clamped = clampZoom(newZoom);
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const docX = (localX - pan.x) / zoom;
      const docY = (localY - pan.y) / zoom;
      onPanChange({ x: localX - docX * clamped, y: localY - docY * clamped });
      onZoomChange(clamped);
    },
    [zoom, pan, onZoomChange, onPanChange]
  );

  // ---- Wheel: two fingers pan, pinch or ctrl/cmd+scroll zooms about the pointer ------------------
  // This used to be a React onWheel calling preventDefault(), which never actually took effect (React
  // registers wheel passively) - so a pinch zoomed the whole app chrome. See useCanvasWheel.
  useCanvasWheel(containerRef, {
    zoom,
    pan,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    onZoomChange,
    onPanChange,
  });

  // ---- Delete / Escape -------------------------------------------------------------------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isTyping = active instanceof HTMLElement && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA");
      if (isTyping) return;
      if (studyMode) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        onSelectionChange(new Set(page.nodes.map((n) => n.id)), new Set(page.edges.map((ed) => ed.id)));
        return;
      }
      // 1-keystroke Mind Map branching: Tab = add child branch (respecting left/right side &
      // auto-balancing roots), Enter = add sibling branch.
      if ((e.key === "Tab" || e.key === "Enter") && !e.ctrlKey && !e.metaKey && !e.altKey && selectedNodeIds.size === 1 && selectedEdgeIds.size === 0 && !editingNodeId) {
        const [selId] = Array.from(selectedNodeIds);
        const selNode = page.nodes.find((n) => n.id === selId);
        if (selNode && isMindmapTopicNode(selNode)) {
          e.preventDefault();
          const built =
            e.key === "Tab"
              ? buildMindmapBranch(
                  selNode,
                  inferMindmapChildSide(selNode, page),
                  page.nodes,
                  crypto.randomUUID(),
                  crypto.randomUUID()
                )
              : buildMindmapSibling(selNode, page, crypto.randomUUID(), crypto.randomUUID());
          if (selNode.mindmapCollapsed && e.key === "Tab") {
            onEditNode(selNode, { ...selNode, mindmapCollapsed: false });
          }
          onAddNodeWithEdge(built.node, built.edge);
          onSelectionChange(new Set([built.node.id]), new Set());
          setEditingNodeId(built.node.id);
          return;
        }
        if (e.key === "Enter" && selNode && !selNode.locked && (selNode.shapeType === "text" || selNode.shapeType === "equation")) {
          e.preventDefault();
          setEditingNodeId(selNode.id);
          return;
        }
      }
      // Alt+Up / Alt+Down on a Mind Map branch reorders it cleanly among its sibling branches.
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.ctrlKey && !e.metaKey && selectedNodeIds.size === 1 && !editingNodeId) {
        const [selId] = Array.from(selectedNodeIds);
        const selNode = page.nodes.find((n) => n.id === selId);
        if (selNode && isMindmapTopicNode(selNode)) {
          const diff = reorderMindmapSibling(selId, e.key === "ArrowUp" ? "up" : "down", page);
          if (diff.after.length > 0) {
            e.preventDefault();
            onBatchEditNodes(diff.before, diff.after);
            return;
          }
        }
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) return;
        e.preventDefault();
        // Shift+Delete on a Mind Map branch removes the topic AND its entire descendant subtree.
        const deleteNodeIds = new Set<string>(selectedNodeIds);
        const deleteEdgeIds = new Set<string>(selectedEdgeIds);
        if (e.shiftKey) {
          for (const id of selectedNodeIds) {
            const node = page.nodes.find((n) => n.id === id);
            if (node && isMindmapTopicNode(node)) {
              const sub = getMindmapSubtree(id, page.nodes, page.edges);
              sub.nodeIds.forEach((nid) => deleteNodeIds.add(nid));
              sub.edgeIds.forEach((eid) => deleteEdgeIds.add(eid));
            }
          }
        }
        for (const id of deleteEdgeIds) {
          const edge = page.edges.find((ed) => ed.id === id);
          if (edge) onDeleteEdge(edge);
        }
        for (const id of deleteNodeIds) {
          const node = page.nodes.find((n) => n.id === id);
          if (node) onDeleteNode(node);
        }
        onSelectionChange(new Set(), new Set());
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        // When keyboard focus sits inside WhiteboardEditor's slide navigation strip or thumbnail
        // sidebar, arrow keys switch slides rather than nudging a previously selected shape.
        if (
          document.activeElement instanceof Element &&
          document.activeElement.closest('[data-slide-thumbnails="true"], [data-slide-names-bar="true"]')
        ) {
          return;
        }
        // Nudges selected nodes AND/OR edges by a fixed step in document space (1px, or 10px with
        // Shift held - the same two-tier step the style panel's own nudge buttons use, so the
        // keyboard shortcut and the manual on-panel control feel like the same feature rather than
        // two different ones). An edge nudge only actually moves its FREE-FLOATING endpoints/
        // waypoints (see nudgeEdgeBy) - one with both ends anchored to shapes has nothing to nudge.
        if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        const selected = page.nodes.filter((n) => selectedNodeIds.has(n.id) && !n.locked);
        const selectedEdges = page.edges.filter((ed) => selectedEdgeIds.has(ed.id) && !ed.locked);
        const after = selected.map((n) => ({ ...n, x: n.x + dx, y: n.y + dy }));
        const afterEdges = selectedEdges.map((ed) => nudgeEdgeBy(ed, dx, dy));
        // One undo step however the selection mixes shapes and connectors.
        if (selected.length > 0 && selectedEdges.length > 0) onBatchEditItems(selected, after, selectedEdges, afterEdges);
        else if (selected.length === 1) onEditNode(selected[0], after[0]);
        else if (selected.length > 1) onBatchEditNodes(selected, after);
        else if (selectedEdges.length === 1) onEditEdge(selectedEdges[0], afterEdges[0]);
        else if (selectedEdges.length > 1) onBatchEditItems([], [], selectedEdges, afterEdges);
      } else if (e.key === "Escape") {
        interactionRef.current = null;
        setConnectorPreview(null);
        setMarqueeRect(null);
        setFreehandPreview(null);
        setLiveNodes(null);
        setLiveEdges(null);
        setAlignmentGuides([]);
        setSmartSpacings([]);
        setErasingIds(new Set());
        setCroppingNodeId(null);
        onSelectionChange(new Set(), new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [studyMode, editingNodeId, selectedNodeIds, selectedEdgeIds, page, onDeleteEdge, onDeleteNode, onSelectionChange, onEditNode, onAddNodeWithEdge, onBatchEditNodes, onBatchEditItems, onEditEdge]);

  // ---- Node move / resize ----------------------------------------------------------------------
  const beginMoveNode = useCallback(
    (node: WhiteboardNode, e: React.PointerEvent, additive: boolean) => {
      e.stopPropagation();
      if (studyMode) {
        if (isMindmapNode(node)) onOpenTopicDrawer?.(node.id);
        return;
      }
      if (formatPainterActive) {
        onApplyFormatPainter?.(node.id);
        return;
      }
      // A grouped node toggles/selects its WHOLE group as one unit, same "acts as one thing" idea
      // moving it below already relies on - clicking (or shift-clicking) just one member would
      // otherwise leave the group only partly selected, which then only partly drags.
      const clickedGroup = node.groupId ? page.nodes.filter((n) => n.groupId === node.groupId).map((n) => n.id) : [node.id];
      const clickedGroupEdges = node.groupId ? page.edges.filter((ed) => ed.groupId === node.groupId).map((ed) => ed.id) : [];
      let nextSelected = selectedNodeIds;
      let nextEdges = selectedEdgeIds;
      if (additive) {
        nextSelected = new Set(selectedNodeIds);
        nextEdges = new Set(selectedEdgeIds);
        const alreadyIn = clickedGroup.some((id) => nextSelected.has(id));
        for (const id of clickedGroup) {
          if (alreadyIn) nextSelected.delete(id);
          else nextSelected.add(id);
        }
        for (const id of clickedGroupEdges) {
          if (alreadyIn) nextEdges.delete(id);
          else nextEdges.add(id);
        }
      } else if (!selectedNodeIds.has(node.id)) {
        nextSelected = new Set(clickedGroup);
        nextEdges = new Set(clickedGroupEdges);
      }
      onSelectionChange(nextSelected, nextEdges);
      // Locked (see WhiteboardNode.locked's own doc comment) still selects normally - just doesn't
      // stage a "move" drag - so a locked node stays reachable to unlock again via the style panel
      // even though clicking-and-dragging its body no longer does anything.
      if (node.locked) return;
      const inSelection = nextSelected.has(node.id);
      const baseIds = inSelection ? Array.from(nextSelected) : [node.id];
      const baseNodes = page.nodes.filter((n) => baseIds.includes(n.id) && !n.locked);
      // True containment frames ("artboard"): dragging a frame automatically carries every unlocked
      // node and free-floating edge whose center/endpoint sits inside the frame's bounds.
      const contained = findContainedFrameItems(baseNodes, page.nodes, page.edges);
      const moveNodeIdSet = new Set<string>([...baseNodes.map((n) => n.id), ...contained.nodeIds]);
      const moveEdgeIdSet = new Set<string>([
        ...(inSelection ? Array.from(nextEdges) : []),
        ...contained.edgeIds,
      ]);
      // Subtree drag for Mind Maps: dragging a collapsed branch (always, so hidden descendants stay
      // attached) or holding Alt while dragging any Mind Map branch carries its whole subtree.
      for (const bn of baseNodes) {
        if (isMindmapTopicNode(bn) && (bn.mindmapCollapsed || e.altKey)) {
          const sub = getMindmapSubtree(bn.id, page.nodes, page.edges);
          for (const nid of sub.nodeIds) {
            const dn = page.nodes.find((x) => x.id === nid);
            if (dn && !dn.locked) moveNodeIdSet.add(nid);
          }
          for (const eid of sub.edgeIds) moveEdgeIdSet.add(eid);
        }
      }
      const ids = Array.from(moveNodeIdSet);
      lastDragClientRef.current = null;
      interactionRef.current = {
        mode: "move",
        ids,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startNodes: page.nodes.filter((n) => moveNodeIdSet.has(n.id)),
        startEdges: page.edges.filter((ed) => moveEdgeIdSet.has(ed.id) && !ed.locked),
        anchorId: node.id,
      };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [studyMode, formatPainterActive, onOpenTopicDrawer, onApplyFormatPainter, selectedNodeIds, selectedEdgeIds, onSelectionChange, page.nodes, page.edges]
  );

  const beginResizeNode = useCallback(
    (node: WhiteboardNode, corner: ResizeCorner, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      const anchorWorld = cornerWorldPoint(node, oppositeCorner(corner));
      lastDragClientRef.current = null;
      interactionRef.current = { mode: "resize", id: node.id, corner, startClientX: e.clientX, startClientY: e.clientY, startNode: node, anchorWorld };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  const beginRotateNode = useCallback(
    (node: WhiteboardNode, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      const center = nodeCenter(node);
      const startPointer = clientToDoc(e.clientX, e.clientY);
      const startAngle = (Math.atan2(startPointer.y - center.y, startPointer.x - center.x) * 180) / Math.PI;
      lastDragClientRef.current = null;
      interactionRef.current = { mode: "rotate", id: node.id, startNode: node, center, startAngle };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange, clientToDoc]
  );

  // ---- "graph" manual point plotting (WhiteboardNode.graphPoints) -------------------------------
  const beginGraphPointDrag = useCallback(
    (node: WhiteboardNode, index: number, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      interactionRef.current = { mode: "graphPoint", id: node.id, index, startClientX: e.clientX, startClientY: e.clientY, startNode: node };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  // Double-clicking a blank part of a selected "graph" node's own plot area adds a new manual
  // point there (converted from the click's pixel position back into the graph's own data-space
  // via graphCoordinateMapper's invMapX/invMapY) - inserted in x-ascending order so a manually
  // plotted curve reads left-to-right, the way a real graph's does, regardless of the order points
  // happened to be added in. The symmetric remove gesture (double-click an EXISTING point's own
  // handle) is removeGraphPoint below.
  const addGraphPoint = useCallback(
    (node: WhiteboardNode, e: React.MouseEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      // The double-clicked element IS the plot-area rect itself (padX..padX+plotW, not the full
      // node box - see this callback's own JSX call site), so its own getBoundingClientRect is
      // ALREADY exactly the plot area in screen space - no need to separately account for padX/padY
      // here, just re-derive the local (node-space) pixel position they correspond to for invMapX/
      // invMapY, which (unlike this rect) DO expect coordinates relative to the full node box.
      const rect = (e.currentTarget as SVGRectElement).getBoundingClientRect();
      const { padX, padY, plotW, plotH, invMapX, invMapY } = annotationCoordinateMapper(node.shapeType, node.width, node.height, outlineOptionsFor(node));
      const px = padX + ((e.clientX - rect.left) / rect.width) * plotW;
      const py = padY + ((e.clientY - rect.top) / rect.height) * plotH;
      const point = { x: invMapX(px), y: invMapY(py) };
      const points = [...(node.graphPoints ?? [])];
      let insertAt = points.findIndex((p) => p.x > point.x);
      if (insertAt === -1) insertAt = points.length;
      points.splice(insertAt, 0, point);
      onSelectionChange(new Set([node.id]), new Set());
      onEditNode(node, { ...node, graphPoints: points });
    },
    [onSelectionChange, onEditNode]
  );

  const removeGraphPoint = useCallback(
    (node: WhiteboardNode, index: number, e: React.MouseEvent) => {
      e.stopPropagation();
      const points = (node.graphPoints ?? []).filter((_, i) => i !== index);
      onEditNode(node, { ...node, graphPoints: points });
    },
    [onEditNode]
  );

  // ---- Data-space annotations (WhiteboardNode.chartAnnotations) ---------------------------------
  // Drag to reposition, double-click to remove - the same two gestures a "graph" node's own manual
  // points already have, so the two kinds of draggable in-plot handle behave identically. Adding is
  // deliberately NOT double-click-on-empty-plot here (that gesture already means "add a manual
  // point" on a "graph" node, and silently doing two different things depending on shapeType would
  // be worse than one explicit button) - annotations are added from the style panel instead.
  const beginAnnotationDrag = useCallback(
    (node: WhiteboardNode, index: number, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      interactionRef.current = { mode: "chartAnnotation", id: node.id, index, startClientX: e.clientX, startClientY: e.clientY, startNode: node };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  const removeAnnotation = useCallback(
    (node: WhiteboardNode, index: number, e: React.MouseEvent) => {
      e.stopPropagation();
      onEditNode(node, { ...node, chartAnnotations: (node.chartAnnotations ?? []).filter((_, i) => i !== index) });
    },
    [onEditNode]
  );

  // ---- Image cropping --------------------------------------------------------------------------
  // Double-clicking an image node enters crop mode: the FULL source is shown faded inside the node's
  // box with the kept region highlighted and one draggable handle per edge. Double-click is free for
  // this shapeType (an image has no text to edit, which is what that gesture does everywhere else)
  // and is the same way photo editors already open a crop. Purely local view state - which node is
  // being cropped is a transient UI mode, not document content, so it never reaches the store.
  const beginImageCropDrag = useCallback(
    (node: WhiteboardNode, handle: CropHandle, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      interactionRef.current = { mode: "imageCrop", id: node.id, handle, startNode: node, startPointer: clientToDoc(e.clientX, e.clientY) };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [clientToDoc]
  );

  // ---- Draggable chart data (barChart/lineChart/scatterPlot) ------------------------------------
  // `pixelsPerUnit` is fixed for the WHOLE gesture, computed once from the layout chartColumnLayout
  // produces at drag START - not recomputed live from the CURRENT (already-edited-this-gesture)
  // data, because that layout's own scale depends on the series' own max, which is itself exactly
  // the value being dragged whenever it's the tallest bar/highest point: recomputing live would make
  // the cursor-to-value mapping self-referential (the scale it should be measured against changes
  // depending on the very value it's solving for) right at the moment a value overtakes the old max.
  // A fixed per-gesture ratio instead tracks the cursor exactly as long as the max doesn't change,
  // and stays smooth (if not pixel-exact) once dragging past it grows the whole chart's own scale on
  // the next render - a reasonable tradeoff for a direct-manipulation nice-to-have, not a precision
  // data-entry tool (the style panel's own comma-separated Data field is still there for exact
  // values).
  const beginChartDataDrag = useCallback(
    (node: WhiteboardNode, index: number, e: React.PointerEvent) => {
      if (node.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      const data = node.chartData ?? DEFAULT_CHART_DATA;
      const { baselineY, topY, max } = chartColumnLayout(node.width, node.height, data);
      const pixelsPerUnit = (baselineY - topY) / max;
      interactionRef.current = { mode: "chartDataPoint", id: node.id, index, startClientY: e.clientY, startValue: data[index] ?? 0, pixelsPerUnit, startNode: node };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  const beginAmpLeadDrag = useCallback(
    (node: WhiteboardNode, which: "inputTop" | "inputBottom" | "output", e: React.PointerEvent) => {
      e.stopPropagation();
      onSelectionChange(new Set([node.id]), new Set());
      // Dragging either INPUT terminal anchors the east (right) edge fixed; the OUTPUT terminal
      // anchors the west (left) edge - each drag only ever moves the side it's grabbing. Only
      // consulted for a horizontal (length) drag - see the "ampLead" pointer-move branch's own
      // dominant-axis check - but cheap enough to always compute up front regardless.
      const anchorWorld = edgeWorldPoint(node, which === "output" ? "w" : "e");
      interactionRef.current = { mode: "ampLead", id: node.id, which, startClientX: e.clientX, startClientY: e.clientY, startNode: node, anchorWorld };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  // ---- Connector create / reattach ---------------------------------------------------------------
  const beginConnectorFromNode = useCallback(
    (node: WhiteboardNode, side: WhiteboardAnchorSide, e: React.PointerEvent, deliberate: boolean) => {
      e.stopPropagation();
      const fixedRefPoint = nodeCenter(node);
      interactionRef.current = {
        mode: "connector",
        edgeId: null,
        end: "target",
        fixed: { nodeId: node.id, anchor: side },
        deliberate,
        fixedRefPoint,
        pathPoints: [fixedRefPoint],
        lastPathClientX: e.clientX,
        lastPathClientY: e.clientY,
      };
      const doc0 = clientToDoc(e.clientX, e.clientY);
      setConnectorPreview({
        from: resolveAnchorPoint(node, side, doc0),
        to: { x: doc0.x, y: doc0.y, side: null },
        mindmapStyle: !armedConnectorOverrides && isMindmapNode(node),
      });
      setConnectorPreviewBow(DEFAULT_CURVE_BOW);
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [clientToDoc, armedConnectorOverrides]
  );

  // Starts a brand new connector from a free document-space point (not anchored to any node) -
  // only reachable while the Arrows toolbar tool is armed (see handleContainerPointerDown), which
  // is why this is always `deliberate: true`: there's no ad-hoc/accidental way to trigger it.
  const beginConnectorFromPoint = useCallback((point: { x: number; y: number }, e: React.PointerEvent) => {
    interactionRef.current = {
      mode: "connector",
      edgeId: null,
      end: "target",
      fixed: { x: point.x, y: point.y },
      deliberate: true,
      fixedRefPoint: point,
      pathPoints: [point],
      lastPathClientX: e.clientX,
      lastPathClientY: e.clientY,
    };
    setConnectorPreview({ from: { x: point.x, y: point.y, side: null }, to: { x: point.x, y: point.y, side: null } });
    setConnectorPreviewBow(DEFAULT_CURVE_BOW);
    (e.target as Element).setPointerCapture?.(e.pointerId);
  }, []);

  const beginConnectorReattach = useCallback(
    (edge: WhiteboardEdge, end: "source" | "target", e: React.PointerEvent) => {
      if (edge.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set(), new Set([edge.id]));
      const fixed = end === "source" ? edge.target : edge.source;
      const fixedRefPoint = fixed.nodeId ? nodeCenter(nodesById.get(fixed.nodeId)!) : { x: fixed.x ?? 0, y: fixed.y ?? 0 };
      // deliberate is meaningless for a reattach (edgeId !== null skips that check entirely at
      // commit time), and curveBow is left untouched rather than recomputed from pathPoints (see
      // handlePointerUp) - set both only so this interaction's shape matches the "connector"
      // variant's required fields.
      interactionRef.current = { mode: "connector", edgeId: edge.id, end, fixed, deliberate: true, fixedRefPoint, pathPoints: [fixedRefPoint], lastPathClientX: e.clientX, lastPathClientY: e.clientY };
      const doc0 = clientToDoc(e.clientX, e.clientY);
      const fixedResolved = fixed.nodeId ? resolveAnchorPoint(nodesById.get(fixed.nodeId)!, fixed.anchor ?? "auto", doc0) : { ...fixedRefPoint, side: null };
      setConnectorPreview(end === "source" ? { from: { x: doc0.x, y: doc0.y, side: null }, to: fixedResolved } : { from: fixedResolved, to: { x: doc0.x, y: doc0.y, side: null } });
      setConnectorPreviewBow(edge.curveBow ?? DEFAULT_CURVE_BOW);
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange, clientToDoc, nodesById]
  );

  // Starts dragging an EXISTING bend point (the small solid dot rendered at edge.waypoints[index]
  // when the edge is selected).
  const beginWaypointDrag = useCallback(
    (edge: WhiteboardEdge, index: number, e: React.PointerEvent) => {
      if (edge.locked) return;
      e.stopPropagation();
      onSelectionChange(new Set(), new Set([edge.id]));
      const startWaypoints = [...(edge.waypoints ?? [])];
      interactionRef.current = { mode: "waypoint", edgeId: edge.id, index, startWaypoints };
      setLiveWaypointsEdgeId(edge.id);
      setLiveWaypoints(startWaypoints);
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange]
  );

  // Double-clicking anywhere on an edge's own body inserts a new bend point right there - the
  // direct, symmetric counterpart to double-clicking an EXISTING point to remove it (removeWaypoint
  // below). This used to be a small hollow "add a point here" handle permanently rendered at each
  // segment's own midpoint, draggable out via its own pointerdown - but that dot sat exactly where
  // a user would naturally try to grab the line to drag the WHOLE edge (see beginMoveEdge), and
  // whichever one happened to catch the pointerdown first won, with no visual way to tell them
  // apart before commiting to a gesture: an attempted "drag to move" that grazed the dot instead
  // silently became "insert and drag a bend point," which could easily tangle the edge into a
  // self-crossing mess with no clear cause. A double-click has no such ambiguity with a plain
  // click-drag (which the hit-stroke's own onPointerDown already claims first for beginMoveEdge on
  // every click, single or double), so "grab the line" and "add a point" can no longer race.
  const insertWaypointAtDoubleClick = useCallback(
    (edge: WhiteboardEdge, source: { x: number; y: number }, target: { x: number; y: number }, waypoints: { x: number; y: number }[], e: React.MouseEvent) => {
      if (edge.locked) return;
      e.stopPropagation();
      const point = clientToDoc(e.clientX, e.clientY);
      const insertAt = nearestSegmentInsertIndex(point, source, target, waypoints);
      const next = [...waypoints];
      next.splice(insertAt, 0, point);
      onSelectionChange(new Set(), new Set([edge.id]));
      onEditEdge(edge, { ...edge, waypoints: next });
    },
    [clientToDoc, onSelectionChange, onEditEdge]
  );

  // Double-clicking an existing bend point removes it outright - the direct, symmetric counterpart
  // to dragging one of the midpoint handles to ADD one.
  const removeWaypoint = useCallback(
    (edge: WhiteboardEdge, index: number, e: React.MouseEvent) => {
      if (edge.locked) return;
      e.stopPropagation();
      const next = (edge.waypoints ?? []).filter((_, i) => i !== index);
      onEditEdge(edge, { ...edge, waypoints: next });
    },
    [onEditEdge]
  );

  // Starts dragging an edge's whole BODY (a pointerdown on its own fat invisible hit-stroke, not one
  // of the small source/target/waypoint dots) - lets a free-floating connector (drawn straight onto
  // empty canvas, neither end attached to a shape) actually be relocated by grabbing the line
  // itself, the same way every node can already be dragged by its body. See the "moveEdge"
  // Interaction variant's own doc comment for why an endpoint anchored to a shape is left alone
  // rather than dragged along with the rest.
  const beginMoveEdge = useCallback(
    (edge: WhiteboardEdge, e: React.PointerEvent) => {
      e.stopPropagation();
      // A connector grouped with shapes grabs the WHOLE group - selects every member and drags
      // them together, exactly as grabbing one of the group's shapes does.
      const groupNodes = edge.groupId ? page.nodes.filter((n) => n.groupId === edge.groupId) : [];
      if (groupNodes.length > 0 && !e.shiftKey) {
        const groupEdges = page.edges.filter((ed) => ed.groupId === edge.groupId);
        onSelectionChange(new Set(groupNodes.map((n) => n.id)), new Set(groupEdges.map((ed) => ed.id)));
        const movable = groupNodes.filter((n) => !n.locked);
        if (edge.locked || movable.length === 0) return;
        lastDragClientRef.current = null;
        interactionRef.current = {
          mode: "move",
          ids: movable.map((n) => n.id),
          startClientX: e.clientX,
          startClientY: e.clientY,
          startNodes: movable,
          startEdges: groupEdges.filter((ed) => !ed.locked),
          anchorId: movable[0].id,
        };
        (e.target as Element).setPointerCapture?.(e.pointerId);
        return;
      }
      if (e.shiftKey) {
        const nextEdges = new Set(selectedEdgeIds);
        if (nextEdges.has(edge.id)) nextEdges.delete(edge.id);
        else nextEdges.add(edge.id);
        onSelectionChange(selectedNodeIds, nextEdges);
      } else if (!selectedEdgeIds.has(edge.id)) {
        onSelectionChange(new Set(), new Set([edge.id]));
      }
      if (edge.locked) return;
      interactionRef.current = { mode: "moveEdge", id: edge.id, startClientX: e.clientX, startClientY: e.clientY, startEdge: edge };
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    [onSelectionChange, selectedEdgeIds, selectedNodeIds, page.nodes, page.edges]
  );

  // How far (doc units) a hover-arrow-placed shape lands from the node it was placed off of - see
  // placeConnectedShape (exposed on the imperative handle below).
  const QUICK_CLONE_GAP = 80;

  // The hover-arrow "connect a new shape" gesture (see HoverConnectArrows and
  // WhiteboardEditor.tsx's quick-connect picker popover, which is what actually calls this via the
  // imperative handle once the user picks a shape) - builds a fresh default-styled node of
  // `shapeType` (own default size, not copied from the source node - a Hourglass placed off a wide
  // Rectangle shouldn't be stretched into the Rectangle's own proportions), positioned just past
  // `sourceNodeId` in `side`'s direction and centered on it along the other axis, plus a
  // fresh default-styled edge connecting the two. Both added as one undo step (onAddNodeWithEdge)
  // since from the user's perspective picking one shape from the popover is a single action.
  const placeConnectedShape = useCallback(
    (sourceNodeId: string, side: Exclude<WhiteboardAnchorSide, "auto">, shapeType: WhiteboardShapeType, overrides?: Partial<WhiteboardNode>) => {
      const source = page.nodes.find((n) => n.id === sourceNodeId);
      if (!source) return;
      const base = createDefaultWhiteboardNode(crypto.randomUUID(), shapeType, 0, 0, {
        sides: overrides?.sides,
        starPoints: overrides?.starPoints,
        starInnerRadiusRatio: overrides?.starInnerRadiusRatio,
        waveStyle: overrides?.waveStyle,
        waveCycles: overrides?.waveCycles,
        angleDegrees: overrides?.angleDegrees,
        angleRay1Length: overrides?.angleRay1Length,
        angleRay2Length: overrides?.angleRay2Length,
      });
      const merged: WhiteboardNode = { ...base, ...overrides };
      const sourceCenter = nodeCenter(source);
      const { x, y } =
        side === "right"
          ? { x: source.x + source.width + QUICK_CLONE_GAP, y: sourceCenter.y - merged.height / 2 }
          : side === "left"
          ? { x: source.x - QUICK_CLONE_GAP - merged.width, y: sourceCenter.y - merged.height / 2 }
          : side === "bottom"
          ? { x: sourceCenter.x - merged.width / 2, y: source.y + source.height + QUICK_CLONE_GAP }
          : { x: sourceCenter.x - merged.width / 2, y: source.y - QUICK_CLONE_GAP - merged.height };
      const newNode: WhiteboardNode = { ...merged, x, y };
      const isMindmapSource = isMindmapNode(source);
      const edge: WhiteboardEdge = isMindmapSource
        ? {
            ...createDefaultWhiteboardEdge(crypto.randomUUID(), { nodeId: source.id, anchor: side }, { nodeId: newNode.id, anchor: "auto" }),
            routing: "curved",
            strokeColor: "#2b7fff",
            strokeWidth: newNode.shapeType === "mindmapTopic" ? 2.5 : 2,
            strokeStyle: newNode.shapeType === "mindmapTopic" ? "solid" : "dashed",
            startArrowType: "none",
            endArrowType: "none",
          }
        : createDefaultWhiteboardEdge(crypto.randomUUID(), { nodeId: source.id, anchor: "auto" }, { nodeId: newNode.id, anchor: "auto" });
      onAddNodeWithEdge(newNode, edge);
      onSelectionChange(new Set([newNode.id]), new Set());
    },
    [page.nodes, onAddNodeWithEdge, onSelectionChange]
  );

  useImperativeHandle(
    ref,
    () => ({
      zoomBy: (factor: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const cx = rect ? rect.left + rect.width / 2 : 0;
        const cy = rect ? rect.top + rect.height / 2 : 0;
        zoomAtClientPoint(zoom * factor, cx, cy);
      },
      resetView: () => {
        onZoomChange(1);
        onPanChange({ x: 0, y: 0 });
      },
      fitToContent: (bounds: BoundsBox) => {
        if (cameraAnimRef.current !== null) {
          cancelAnimationFrame(cameraAnimRef.current);
          cameraAnimRef.current = null;
        }
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) return;
        const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
        const contentHeight = Math.max(1, bounds.maxY - bounds.minY);
        const nextZoom = clampZoom(Math.min(rect.width / contentWidth, rect.height / contentHeight));
        onZoomChange(nextZoom);
        onPanChange({
          x: (rect.width - contentWidth * nextZoom) / 2 - bounds.minX * nextZoom,
          y: (rect.height - contentHeight * nextZoom) / 2 - bounds.minY * nextZoom,
        });
      },
      animateFitToBounds: (bounds: BoundsBox, paddingPx = 48, durationMs = 360) => {
        if (cameraAnimRef.current !== null) {
          cancelAnimationFrame(cameraAnimRef.current);
          cameraAnimRef.current = null;
        }
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) return;
        const availW = Math.max(80, rect.width - paddingPx * 2);
        const availH = Math.max(80, rect.height - paddingPx * 2);
        const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
        const contentHeight = Math.max(1, bounds.maxY - bounds.minY);
        const targetZoom = clampZoom(Math.min(availW / contentWidth, availH / contentHeight));
        const targetPanX = (rect.width - contentWidth * targetZoom) / 2 - bounds.minX * targetZoom;
        const targetPanY = (rect.height - contentHeight * targetZoom) / 2 - bounds.minY * targetZoom;

        if (durationMs <= 0) {
          onZoomChange(targetZoom);
          onPanChange({ x: targetPanX, y: targetPanY });
          return;
        }

        const startZoom = zoom;
        const startPanX = pan.x;
        const startPanY = pan.y;
        const startTime = performance.now();

        const step = (now: number) => {
          const t = Math.min(1, (now - startTime) / Math.max(1, durationMs));
          const ease = 1 - Math.pow(1 - t, 3); // cubic ease-out
          onZoomChange(startZoom + (targetZoom - startZoom) * ease);
          onPanChange({
            x: startPanX + (targetPanX - startPanX) * ease,
            y: startPanY + (targetPanY - startPanY) * ease,
          });
          if (t < 1) {
            cameraAnimRef.current = requestAnimationFrame(step);
          } else {
            cameraAnimRef.current = null;
          }
        };
        cameraAnimRef.current = requestAnimationFrame(step);
      },
      focusPoint: (docX: number, docY: number, minZoom?: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.width === 0 || rect.height === 0) return;
        const nextZoom = minZoom ? clampZoom(Math.max(zoom, minZoom)) : zoom;
        if (nextZoom !== zoom) onZoomChange(nextZoom);
        onPanChange({
          x: rect.width / 2 - docX * nextZoom,
          y: rect.height / 2 - docY * nextZoom,
        });
      },
      placeConnectedShape,
      pushRemoteLaser: (docX: number, docY: number, isStart = false) => {
        const now = performance.now();
        setRemoteLaserHead({ x: docX, y: docY });
        setLaserTrail((prev) => {
          if (isStart) return [{ x: docX, y: docY, t: now }];
          const next = [...prev, { x: docX, y: docY, t: now }];
          return next.length > 48 ? next.slice(next.length - 48) : next;
        });
      },
      releaseRemoteLaser: () => {
        setRemoteLaserHead(null);
      },
      pushRemoteSpotlight: (docX: number, docY: number) => {
        setRemoteSpotlightHead({ x: docX, y: docY });
      },
      releaseRemoteSpotlight: () => {
        setRemoteSpotlightHead(null);
      },
      setRemoteFreehandPreview: (points: { x: number; y: number }[] | null) => {
        setFreehandPreview(points);
      },
      commitRemoteFreehand: (points: { x: number; y: number }[]) => {
        setFreehandPreview(null);
        if (points.length >= 2) {
          const node = createFreehandWhiteboardNode(crypto.randomUUID(), points, {
            color: penStyleRef.current.color,
            width: penStyleRef.current.width,
            highlighter: penStyleRef.current.highlighter,
          });
          onAddNode(node);
        }
      },
      previewNodeAnimation: (nodeId: string, anim: WhiteboardNodeAnimation, slideSize?: { width: number; height: number }) => {
        const el = nodeAnimDomMapRef.current.get(nodeId);
        if (!el || typeof el.animate !== "function") return;
        const sw = slideSize?.width ?? 960;
        const sh = slideSize?.height ?? 540;
        const { keyframes, options } = buildNodeAnimationKeyframes(anim, sw, sh, 0);
        if (keyframes.length < 2) return;
        try {
          const previewOpts: KeyframeAnimationOptions = {
            ...options,
            iterations: options.iterations === Infinity ? 2 : options.iterations,
            fill: "none",
          };
          el.animate(keyframes, previewOpts);
        } catch {
          // ignore unsupported animation errors
        }
      },
      previewSlideAnimations: (nodes: WhiteboardNode[], slideSize?: { width: number; height: number }) => {
        const sw = slideSize?.width ?? 960;
        const sh = slideSize?.height ?? 540;
        let maxStep = 0;
        for (const n of nodes) {
          for (const a of n.animations ?? []) {
            if (a.clickStep > maxStep) maxStep = a.clickStep;
          }
        }
        let cursorMs = 0;
        for (let step = 0; step <= maxStep; step++) {
          const sched = scheduleSlideStepAnimations(nodes, step);
          if (sched.size === 0) continue;
          let stepSpanMs = 0;
          for (const [nodeId, list] of sched.entries()) {
            const el = nodeAnimDomMapRef.current.get(nodeId);
            if (!el || typeof el.animate !== "function") continue;
            for (const item of list) {
              const { keyframes, options } = buildNodeAnimationKeyframes(item.anim, sw, sh, cursorMs + item.startOffsetMs);
              if (keyframes.length < 2) continue;
              const dur = Number(options.duration) || 500;
              stepSpanMs = Math.max(stepSpanMs, item.startOffsetMs + dur);
              try {
                el.animate(keyframes, {
                  ...options,
                  iterations: options.iterations === Infinity ? 2 : options.iterations,
                  fill: "none",
                });
              } catch {
                // ignore
              }
            }
          }
          cursorMs += Math.max(300, stepSpanMs) + 220;
        }
      },
    }),
    [zoom, zoomAtClientPoint, onZoomChange, onPanChange, placeConnectedShape, onAddNode]
  );

  // ---- Pointer move / up on the container --------------------------------------------------------
  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      // Tracked independently of interactionRef (below) since the laser trail follows plain
      // hover-move, not a captured drag the way every other tool here works - it needs to keep
      // recording even when `!interaction`, so this runs before that check ever short-circuits.
      if (laserArmed) {
        const last = lastLaserClientRef.current;
        if (!last || Math.hypot(e.clientX - last.x, e.clientY - last.y) >= LASER_MIN_POINT_DISTANCE) {
          lastLaserClientRef.current = { x: e.clientX, y: e.clientY };
          const point = clientToDoc(e.clientX, e.clientY);
          setLaserTrail((prev) => [...prev, { x: point.x, y: point.y, t: performance.now() }]);
        }
      }
      if (spotlightArmed) {
        setMouseSpotlightHead(clientToDoc(e.clientX, e.clientY));
      }
      if (eraserArmed) {
        setEraserCursor(clientToDoc(e.clientX, e.clientY));
      }

      const interaction = interactionRef.current;
      if (!interaction) return;
      const snapEnabled = isSnapEnabled(snapToGrid, e);

      if (interaction.mode === "eraser") {
        const cur = clientToDoc(e.clientX, e.clientY);
        const radius = Math.max(8, 14 / zoom);
        const hits = hitTestEraserSegment(
          renderedNodes,
          interaction.lastDocX,
          interaction.lastDocY,
          cur.x,
          cur.y,
          radius,
          interaction.eraseAllShapes || e.shiftKey
        );
        interaction.lastDocX = cur.x;
        interaction.lastDocY = cur.y;
        let changed = false;
        for (const id of hits) {
          if (!interaction.hitIds.has(id)) {
            interaction.hitIds.add(id);
            changed = true;
          }
        }
        if (changed) setErasingIds(new Set(interaction.hitIds));
        return;
      }

      if (interaction.mode === "pan") {
        onPanChange({ x: interaction.startPan.x + (e.clientX - interaction.startClientX), y: interaction.startPan.y + (e.clientY - interaction.startClientY) });
        return;
      }

      if (interaction.mode === "move") {
        let dx = (e.clientX - interaction.startClientX) / zoom;
        let dy = (e.clientY - interaction.startClientY) / zoom;

        // Shift key: lock drag strictly to horizontal or vertical axis for precision alignment
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) {
            dy = 0;
          } else {
            dx = 0;
          }
        }

        const newGuides: AlignmentGuide[] = [];
        let nextSpacings: SmartSpacingBadge[] = [];

        if (snapEnabled) {
          const anchor = interaction.startNodes.find((n) => n.id === interaction.anchorId) ?? interaction.startNodes[0];
          if (anchor) {
            const SNAP_THRESHOLD = Math.max(5, 6 / zoom);
            const draggedIds = new Set(interaction.startNodes.map((n) => n.id));
            // Compute combined moved bounding box for crisp alignment & equal-spacing detection
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const sn of interaction.startNodes) {
              if (sn.x + dx < minX) minX = sn.x + dx;
              if (sn.y + dy < minY) minY = sn.y + dy;
              if (sn.x + dx + sn.width > maxX) maxX = sn.x + dx + sn.width;
              if (sn.y + dy + sn.height > maxY) maxY = sn.y + dy + sn.height;
            }
            const smart = computeSmartGuides(
              { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) },
              renderedNodes,
              draggedIds,
              SNAP_THRESHOLD
            );

            let snappedX = false;
            let snappedY = false;
            if (smart.dx !== 0 || smart.lines.some((l) => l.axis === "x")) {
              dx += smart.dx;
              snappedX = true;
            }
            if (smart.dy !== 0 || smart.lines.some((l) => l.axis === "y")) {
              dy += smart.dy;
              snappedY = true;
            }
            for (let i = 0; i < smart.lines.length; i++) {
              const l = smart.lines[i];
              newGuides.push({
                id: `smart-${l.axis}-${i}-${Math.round(l.coord)}`,
                type: l.axis,
                pos: l.coord,
                from: l.from,
                to: l.to,
                kind: "object",
              });
            }
            nextSpacings = smart.spacings;

            // Magnetic Grid snap fallback on any axis that didn't snap to a neighbor object
            const anchorTargetX = anchor.x + dx;
            const anchorTargetY = anchor.y + dy;
            if (!snappedX) {
              const nearestGridX = snapCoord(anchorTargetX);
              if (Math.abs(anchorTargetX - nearestGridX) <= SNAP_THRESHOLD) {
                dx = nearestGridX - anchor.x;
                newGuides.push({
                  id: `grid-x-${nearestGridX}`,
                  type: "x",
                  pos: nearestGridX,
                  from: anchorTargetY - 20,
                  to: anchorTargetY + anchor.height + 20,
                  kind: "grid",
                });
              }
            }
            if (!snappedY) {
              const nearestGridY = snapCoord(anchorTargetY);
              if (Math.abs(anchorTargetY - nearestGridY) <= SNAP_THRESHOLD) {
                dy = nearestGridY - anchor.y;
                newGuides.push({
                  id: `grid-y-${nearestGridY}`,
                  type: "y",
                  pos: nearestGridY,
                  from: anchorTargetX - 20,
                  to: anchorTargetX + anchor.width + 20,
                  kind: "grid",
                });
              }
            }
          }
        }

        setAlignmentGuides(newGuides);
        setSmartSpacings(nextSpacings);

        const movedById = new Map(interaction.startNodes.map((n) => [n.id, { ...n, x: n.x + dx, y: n.y + dy }]));
        setLiveNodes(page.nodes.map((n) => movedById.get(n.id) ?? n));
        if (interaction.startEdges.length > 0) {
          const movedEdges = new Map(interaction.startEdges.map((ed) => [ed.id, nudgeEdgeBy(ed, dx, dy)]));
          setLiveEdges(page.edges.map((ed) => movedEdges.get(ed.id) ?? ed));
        }
        return;
      }

      if (interaction.mode === "resize") {
        const dx = (e.clientX - interaction.startClientX) / zoom;
        const dy = (e.clientY - interaction.startClientY) / zoom;
        const start = interaction.startNode;
        const local = worldToLocalVector({ x: dx, y: dy }, start);
        let width = interaction.corner.includes("w") ? Math.max(20, start.width - local.x) : Math.max(20, start.width + local.x);
        let height = interaction.corner.includes("n") ? Math.max(20, start.height - local.y) : Math.max(20, start.height + local.y);

        // Aspect ratio lock when Shift is held
        if (e.shiftKey && start.width > 0 && start.height > 0) {
          const aspect = start.width / start.height;
          if (width / height > aspect) {
            height = width / aspect;
          } else {
            width = height * aspect;
          }
        }

        if (snapEnabled) {
          const SNAP_THRESHOLD = Math.max(5, 6 / zoom);
          const diagonalLocal = { x: interaction.corner.includes("w") ? -width : width, y: interaction.corner.includes("n") ? -height : height };
          const diagonalWorld = localToWorldVector(diagonalLocal, start);
          const movingWorld = { x: interaction.anchorWorld.x + diagonalWorld.x, y: interaction.anchorWorld.y + diagonalWorld.y };

          let targetX = movingWorld.x;
          let targetY = movingWorld.y;

          const nearestX = snapCoord(movingWorld.x);
          if (Math.abs(movingWorld.x - nearestX) <= SNAP_THRESHOLD) {
            targetX = nearestX;
          }
          const nearestY = snapCoord(movingWorld.y);
          if (Math.abs(movingWorld.y - nearestY) <= SNAP_THRESHOLD) {
            targetY = nearestY;
          }

          if (targetX !== movingWorld.x || targetY !== movingWorld.y) {
            const snappedLocal = worldToLocalVector({ x: targetX - interaction.anchorWorld.x, y: targetY - interaction.anchorWorld.y }, start);
            width = Math.max(20, Math.abs(snappedLocal.x));
            height = Math.max(20, Math.abs(snappedLocal.y));
          }
        }
        const anchorOffset = cornerLocalOffset(width, height, oppositeCorner(interaction.corner));
        const worldAnchorOffset = localToWorldVector(anchorOffset, start);
        const x = interaction.anchorWorld.x - worldAnchorOffset.x - width / 2;
        const y = interaction.anchorWorld.y - worldAnchorOffset.y - height / 2;
        let finalHeight = height;
        if (start.shapeType === "text" && start.text.trim()) {
          const auto = computeAutoTextBoxSize(start.text, start.fontSize, start.fontWeight, width, false, start.fontFamily);
          finalHeight = Math.max(height, auto.height);
        }
        const resized: WhiteboardNode = { ...start, x, y, width, height: finalHeight };
        setLiveNodes(page.nodes.map((n) => (n.id === start.id ? resized : n)));
        return;
      }

      if (interaction.mode === "rotate") {
        // See NODE_DRAG_MIN_POINT_DISTANCE's own doc comment for why this gate exists.
        const last = lastDragClientRef.current;
        if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < NODE_DRAG_MIN_POINT_DISTANCE) return;
        lastDragClientRef.current = { x: e.clientX, y: e.clientY };
        const cur = clientToDoc(e.clientX, e.clientY);
        const curAngle = (Math.atan2(cur.y - interaction.center.y, cur.x - interaction.center.x) * 180) / Math.PI;
        // DELTA from drag start (how far the pointer has swept around center), added to the node's
        // OWN starting rotation - see the "rotate" Interaction variant's own doc comment for why
        // this can't just be "the pointer's angle IS the rotation" (that only works if the handle
        // always rests at a fixed, known angle around center, which stopped being true once the
        // handle moved to the box's top-right corner instead of top-center).
        let deg = (interaction.startNode.rotation ?? 0) + (curAngle - interaction.startAngle);
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        deg = ((deg % 360) + 360) % 360;
        const rotated: WhiteboardNode = { ...interaction.startNode, rotation: deg };
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? rotated : n)));
        return;
      }

      if (interaction.mode === "graphPoint") {
        const cur = clientToDoc(e.clientX, e.clientY);
        const start = interaction.startNode;
        // Local (unrotated) pixel offset within the node's own box - like the rest of "graph"'s own
        // rendering/interaction code, this doesn't account for WhiteboardNode.rotation, so a
        // rotated graph's point handles will track slightly off; an acceptable scope tradeoff since
        // rotating a coordinate-plane-style shape is a rare case, unlike dragging a point on one.
        const mapper = annotationCoordinateMapper(start.shapeType, start.width, start.height, outlineOptionsFor(start));
        const localX = cur.x - start.x - mapper.offsetX;
        const localY = cur.y - start.y - mapper.offsetY;
        const { invMapX, invMapY } = mapper;
        const points = [...(start.graphPoints ?? [])];
        points[interaction.index] = { x: invMapX(localX), y: invMapY(localY) };
        const updated: WhiteboardNode = { ...start, graphPoints: points };
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? updated : n)));
        return;
      }

      if (interaction.mode === "chartAnnotation") {
        const cur = clientToDoc(e.clientX, e.clientY);
        const start = interaction.startNode;
        const mapper = annotationCoordinateMapper(start.shapeType, start.width, start.height, outlineOptionsFor(start));
        // Same unrotated-local-pixel assumption (and same scope tradeoff) as the "graphPoint" branch
        // above, minus the title margins the plot box is shifted by.
        const localX = cur.x - start.x - mapper.offsetX;
        const localY = cur.y - start.y - mapper.offsetY;
        const annotations = [...(start.chartAnnotations ?? [])];
        annotations[interaction.index] = { ...annotations[interaction.index], x: mapper.invMapX(localX), y: mapper.invMapY(localY) };
        const updated: WhiteboardNode = { ...start, chartAnnotations: annotations };
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? updated : n)));
        return;
      }

      if (interaction.mode === "imageCrop") {
        const start = interaction.startNode;
        const cur = clientToDoc(e.clientX, e.clientY);
        // In crop mode the FULL source is displayed stretched across the node's box, so a pointer
        // position maps to a source fraction by plain proportion - no fit-mode math needed, which is
        // exactly why crop mode shows the image that way rather than in its normal fit.
        const toFx = (x: number) => (x - start.x) / Math.max(1, start.width);
        const toFy = (y: number) => (y - start.y) / Math.max(1, start.height);
        const fx = Math.max(0, Math.min(1, toFx(cur.x)));
        const fy = Math.max(0, Math.min(1, toFy(cur.y)));
        const c = resolveImageCrop(start);
        // No edge may cross its opposite - a crop can never invert or collapse to nothing, both of
        // which make drawImage throw rather than draw.
        const MIN = 0.02;
        const h = interaction.handle;
        let next = { x: c.x, y: c.y, w: c.w, h: c.h };

        if (h === "inside") {
          // Pan: shift the whole rectangle by the pointer's own travel, clamped so it stays fully
          // inside the source rather than sliding off and silently shrinking.
          const dx = toFx(cur.x) - toFx(interaction.startPointer.x);
          const dy = toFy(cur.y) - toFy(interaction.startPointer.y);
          next = { ...next, x: Math.max(0, Math.min(1 - c.w, c.x + dx)), y: Math.max(0, Math.min(1 - c.h, c.y + dy)) };
        } else {
          // A corner is just its two sides moving together, so the eight handles are expressed as
          // two independent axis tests rather than eight separate cases.
          const movesLeft = h === "left" || h === "nw" || h === "sw";
          const movesRight = h === "right" || h === "ne" || h === "se";
          const movesTop = h === "top" || h === "nw" || h === "ne";
          const movesBottom = h === "bottom" || h === "sw" || h === "se";
          if (movesLeft) {
            const nx = Math.min(fx, c.x + c.w - MIN);
            next = { ...next, x: nx, w: c.x + c.w - nx };
          } else if (movesRight) {
            next = { ...next, w: Math.max(MIN, Math.min(1 - c.x, fx - c.x)) };
          }
          if (movesTop) {
            const ny = Math.min(fy, c.y + c.h - MIN);
            next = { ...next, y: ny, h: c.y + c.h - ny };
          } else if (movesBottom) {
            next = { ...next, h: Math.max(MIN, Math.min(1 - c.y, fy - c.y)) };
          }
        }
        const updated: WhiteboardNode = { ...start, imageCropX: next.x, imageCropY: next.y, imageCropW: next.w, imageCropH: next.h };
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? updated : n)));
        return;
      }

      if (interaction.mode === "chartDataPoint") {
        // Screen-space delta (pre-zoom-correction, same as every other drag here) - moving the
        // pointer UP increases the value (dyScreen negative -> deltaValue positive), matching how a
        // bar/point visually grows when dragged upward.
        const dyScreen = (e.clientY - interaction.startClientY) / zoom;
        const deltaValue = -dyScreen / interaction.pixelsPerUnit;
        const newValue = Math.max(0, Math.round((interaction.startValue + deltaValue) * 100) / 100);
        const start = interaction.startNode;
        const data = [...(start.chartData ?? DEFAULT_CHART_DATA)];
        data[interaction.index] = newValue;
        const updated: WhiteboardNode = { ...start, chartData: data };
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? updated : n)));
        return;
      }

      if (interaction.mode === "ampLead") {
        const dx = (e.clientX - interaction.startClientX) / zoom;
        const dy = (e.clientY - interaction.startClientY) / zoom;
        const start = interaction.startNode;
        // Same screen-space -> the shape's own rotated/flipped axes projection the resize handles
        // use - dragging a handle on a tilted/mirrored amplifier should still feel like sliding
        // along ITS lead.
        const local = worldToLocalVector({ x: dx, y: dy }, start);
        const isOutput = interaction.which === "output";
        const isTop = interaction.which === "inputTop";

        // Below the intent threshold, this gesture hasn't shown whether it's a click or a drag (or
        // which axis a drag is along) yet - don't touch liveNodes at all, so a hand that isn't
        // perfectly still while clicking never sneaks in a stray length/bend change (see
        // AMP_LEAD_INTENT_THRESHOLD's own doc comment).
        if (!interaction.axisLocked) {
          const totalMoved = Math.hypot(e.clientX - interaction.startClientX, e.clientY - interaction.startClientY);
          if (totalMoved < AMP_LEAD_INTENT_THRESHOLD) return;
          interaction.axisLocked = Math.abs(local.y) > Math.abs(local.x) ? "y" : "x";
        }

        if (interaction.axisLocked === "y") {
          // Vertical drag - bend THIS ONE lead's own terminal up/down, always independent of the
          // other lead and without touching width/height at all - the bend can freely route well
          // outside the shape's own bounding box (see AMP_LEAD_Y_OFFSET_BOUND's own doc comment).
          const naturalY = isOutput ? start.height / 2 : isTop ? start.height * AMP_PLUS_Y_FRAC : start.height * AMP_MINUS_Y_FRAC;
          const oldOffset = isOutput ? start.ampOutputLeadYOffset ?? 0 : isTop ? start.ampInputTopLeadYOffset ?? 0 : start.ampInputBottomLeadYOffset ?? 0;
          const newOffset = clampAmpLeadTerminalY(naturalY, oldOffset + local.y) - naturalY;
          const node: WhiteboardNode = isOutput
            ? { ...start, ampOutputLeadYOffset: newOffset }
            : isTop
            ? { ...start, ampInputTopLeadYOffset: newOffset }
            : { ...start, ampInputBottomLeadYOffset: newOffset };
          setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? node : n)));
          return;
        }

        // Horizontal drag - lengthen/shorten THIS ONE lead, always independent of the other input
        // lead (a real op-amp's +/- inputs are two unrelated wires - there's no scenario where you'd
        // want dragging one to also tug the other). Structurally a one-axis resize: the input
        // terminals sit on the box's own WEST edge (dragging right SHRINKS width), the output
        // terminal on the EAST edge (dragging right GROWS width) - mirror images of a plain "w"/"e"
        // resize handle. See beginAmpLeadDrag's own doc comment for the "grow the box, keep the
        // opposite edge fixed" anchoring this reuses from the resize handles.
        let width: number;
        let node: WhiteboardNode;
        if (isOutput) {
          const oldLen = start.ampOutputLeadLength ?? DEFAULT_AMP_OUTPUT_LEAD_LENGTH;
          const newLen = Math.max(MIN_AMP_LEAD_LENGTH, Math.min(MAX_AMP_LEAD_LENGTH, oldLen + local.x));
          width = Math.max(20, start.width + (newLen - oldLen));
          node = { ...start, ampOutputLeadLength: newLen };
        } else {
          // The box only grows/shrinks in response to changes in whichever input lead is currently
          // LONGER (matching amplifierOutlineParts's own degenerate-guard, which reads their max -
          // not their sum - since they share one triangle edge instead of stacking end to end), so
          // shrinking the currently-shorter one never disturbs the other lead or the box at all.
          const oldTop = start.ampInputTopLeadLength ?? DEFAULT_AMP_INPUT_LEAD_LENGTH;
          const oldBottom = start.ampInputBottomLeadLength ?? DEFAULT_AMP_INPUT_LEAD_LENGTH;
          const draggedOld = isTop ? oldTop : oldBottom;
          const draggedNew = Math.max(MIN_AMP_LEAD_LENGTH, Math.min(MAX_AMP_LEAD_LENGTH, draggedOld - local.x));
          const newTop = isTop ? draggedNew : oldTop;
          const newBottom = isTop ? oldBottom : draggedNew;
          width = Math.max(20, start.width + (Math.max(newTop, newBottom) - Math.max(oldTop, oldBottom)));
          node = { ...start, ampInputTopLeadLength: newTop, ampInputBottomLeadLength: newBottom };
        }
        const anchorOffset = edgeLocalOffset(width, isOutput ? "w" : "e");
        const worldAnchorOffset = localToWorldVector(anchorOffset, start);
        node.x = interaction.anchorWorld.x - worldAnchorOffset.x - width / 2;
        node.y = interaction.anchorWorld.y - worldAnchorOffset.y - start.height / 2;
        node.width = width;
        setLiveNodes(page.nodes.map((n) => (n.id === interaction.id ? node : n)));
        return;
      }

      if (interaction.mode === "waypoint") {
        const cur = clientToDoc(e.clientX, e.clientY);
        const next = [...interaction.startWaypoints];
        next[interaction.index] = snapEnabled ? snapPoint(cur) : cur;
        setLiveWaypoints(next);
        return;
      }

      if (interaction.mode === "moveEdge") {
        const dx = (e.clientX - interaction.startClientX) / zoom;
        const dy = (e.clientY - interaction.startClientY) / zoom;
        const start = interaction.startEdge;
        // Only a FREE-FLOATING endpoint (no nodeId) has an x/y of its own to translate - one
        // anchored to a shape is left exactly as it was (see the "moveEdge" Interaction variant's
        // own doc comment). Each free endpoint snaps its OWN resulting position independently
        // (there's no single shared "anchor" the way a multi-node group move has to preserve one
        // relative layout for).
        const moveEndpoint = (ep: WhiteboardEndpoint): WhiteboardEndpoint => {
          if (ep.nodeId) return ep;
          const moved = { x: (ep.x ?? 0) + dx, y: (ep.y ?? 0) + dy };
          const snapped = snapEnabled ? snapPoint(moved) : moved;
          return { ...ep, x: snapped.x, y: snapped.y };
        };
        const moved: WhiteboardEdge = { ...start, source: moveEndpoint(start.source), target: moveEndpoint(start.target) };
        setLiveEdges(page.edges.map((ed) => (ed.id === interaction.id ? moved : ed)));
        return;
      }

      if (interaction.mode === "marquee") {
        const cur = clientToDoc(e.clientX, e.clientY);
        setMarqueeRect({
          x: Math.min(interaction.startDocX, cur.x),
          y: Math.min(interaction.startDocY, cur.y),
          width: Math.abs(cur.x - interaction.startDocX),
          height: Math.abs(cur.y - interaction.startDocY),
        });
        return;
      }

      if (interaction.mode === "freehand") {
        // Throttle by on-screen distance (not doc distance, which would record fewer points at
        // low zoom and more at high zoom for the same physical mouse movement) - see this file's
        // FREEHAND_MIN_POINT_DISTANCE doc comment.
        const dx = e.clientX - interaction.lastClientX;
        const dy = e.clientY - interaction.lastClientY;
        if (Math.hypot(dx, dy) < FREEHAND_MIN_POINT_DISTANCE) return;
        const point = clientToDoc(e.clientX, e.clientY);
        interaction.points.push(point);
        interaction.lastClientX = e.clientX;
        interaction.lastClientY = e.clientY;
        setFreehandPreview([...interaction.points]);
        return;
      }

      if (interaction.mode === "connector") {
        const cur = clientToDoc(e.clientX, e.clientY);
        // Throttled the same way freehand's own points are (see FREEHAND_MIN_POINT_DISTANCE) -
        // recorded purely to feed computeCurveBowFromPath below, never saved to the document.
        const pdx = e.clientX - interaction.lastPathClientX;
        const pdy = e.clientY - interaction.lastPathClientY;
        if (Math.hypot(pdx, pdy) >= CURVE_PATH_MIN_POINT_DISTANCE) {
          interaction.pathPoints.push(cur);
          interaction.lastPathClientX = e.clientX;
          interaction.lastPathClientY = e.clientY;
        }
        // Only a connector that started anchored to a node (dragged out from a shape's connection
        // dot) snaps its dragged end onto another node's perimeter; a free-floating line drawn with
        // the Arrows/Line toolbar tool (or reattaching one of its free endpoints) stays at the
        // exact document point the user drags to, so lines can be drawn directly across or inside
        // large background shapes (e.g. markings on a football pitch).
        const target = interaction.fixed.nodeId
          ? [...nodes]
              .reverse()
              .find(
                (n) =>
                  n.id !== interaction.fixed.nodeId &&
                  isConnectableShape(n.shapeType) &&
                  cur.x >= n.x &&
                  cur.x <= n.x + n.width &&
                  cur.y >= n.y &&
                  cur.y <= n.y + n.height
              )
          : undefined;
        setConnectorHoverNodeId(target?.id ?? null);
        const fixedPoint = interaction.fixed.nodeId ? nodeCenter(nodesById.get(interaction.fixed.nodeId)!) : { x: interaction.fixed.x ?? 0, y: interaction.fixed.y ?? 0 };
        // A free-floating endpoint (not hovering a node) snaps to the lattice; one landing ON a
        // node instead tracks that node's own anchor point, which is never itself snapped (it
        // follows the shape, not the grid).
        const freePoint = snapEnabled ? snapPoint(cur) : cur;
        const draggedResolved = target ? resolveAnchorPoint(target, "auto", fixedPoint) : { x: freePoint.x, y: freePoint.y, side: null };
        const fixedNode = interaction.fixed.nodeId ? nodesById.get(interaction.fixed.nodeId) : undefined;
        const fixedResolved = fixedNode
          ? resolveAnchorPoint(fixedNode, interaction.fixed.anchor ?? "auto", draggedResolved)
          : { ...fixedPoint, side: null };
        const mindmapStyle =
          interaction.edgeId === null &&
          !armedConnectorOverrides &&
          Boolean((fixedNode && isMindmapNode(fixedNode)) || (target && isMindmapNode(target)));
        setConnectorPreview(
          interaction.end === "target"
            ? { from: fixedResolved, to: draggedResolved, mindmapStyle }
            : { from: draggedResolved, to: fixedResolved, mindmapStyle }
        );
        // Only a brand-new edge's bow follows the drawn path live - reattaching an existing edge's
        // endpoint (edgeId !== null) leaves its curveBow exactly as beginConnectorReattach seeded it.
        if (interaction.edgeId === null) {
          const endRef = target ? nodeCenter(target) : freePoint;
          setConnectorPreviewBow(computeCurveBowFromPath(interaction.fixedRefPoint, endRef, interaction.pathPoints));
        }
      }
    },
    [zoom, page.nodes, page.edges, renderedNodes, clientToDoc, nodes, nodesById, onPanChange, laserArmed, spotlightArmed, eraserArmed, snapToGrid, armedConnectorOverrides]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent) => {
      const interaction = interactionRef.current;
      interactionRef.current = null;
      setAlignmentGuides([]);
      setSmartSpacings([]);
      if (!interaction) return;
      const snapEnabled = isSnapEnabled(snapToGrid, e);

      if (interaction.mode === "eraser") {
        setErasingIds(new Set());
        if (interaction.hitIds.size > 0) {
          onEraserDeleteNodes?.(Array.from(interaction.hitIds));
        }
        return;
      }

      if (interaction.mode === "move" && liveNodes) {
        const idSet = new Set(interaction.ids);
        const after = liveNodes.filter((n) => idSet.has(n.id));
        if (interaction.startEdges.length > 0 && liveEdges) {
          const edgeIdSet = new Set(interaction.startEdges.map((ed) => ed.id));
          onBatchEditItems(interaction.startNodes, after, interaction.startEdges, liveEdges.filter((ed) => edgeIdSet.has(ed.id)));
        } else if (after.length === 1) onEditNode(interaction.startNodes[0], after[0]);
        else onBatchEditNodes(interaction.startNodes, after);
        setLiveNodes(null);
        setLiveEdges(null);
      } else if (interaction.mode === "resize" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "rotate" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after && after.rotation !== interaction.startNode.rotation) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "graphPoint" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "chartAnnotation" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "imageCrop" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "chartDataPoint" && liveNodes) {
        const after = liveNodes.find((n) => n.id === interaction.id);
        if (after) onEditNode(interaction.startNode, after);
        setLiveNodes(null);
      } else if (interaction.mode === "ampLead") {
        // A plain click (axisLocked never set - see the pointer-move branch's own dead-zone check)
        // is a no-op: nothing was ever staged into liveNodes for it to commit.
        if (liveNodes) {
          const after = liveNodes.find((n) => n.id === interaction.id);
          if (after) onEditNode(interaction.startNode, after);
        }
        setLiveNodes(null);
      } else if (interaction.mode === "marquee") {
        if (marqueeRect && (marqueeRect.width > 2 || marqueeRect.height > 2)) {
          const enclosed = page.nodes.filter(
            (n) =>
              n.x < marqueeRect.x + marqueeRect.width &&
              n.x + n.width > marqueeRect.x &&
              n.y < marqueeRect.y + marqueeRect.height &&
              n.y + n.height > marqueeRect.y
          );
          // Edges (connectors) were previously never selectable via marquee at all - only page.nodes
          // was ever filtered here. A "curved" edge with a real bow can visually pass well outside
          // its own straight-line source->target box, so edgeBoundingBox (not a naive source/target
          // rect) is what's tested against the marquee here, same overlap test as nodes get.
          const enclosedEdges = page.edges.filter((edge) => {
            const { source, target } = resolveEdgeEndpoints(edge, nodesById);
            const box = edgeBoundingBox(source, target, edge.routing, edge.curveBow ?? DEFAULT_CURVE_BOW, edge.waypoints ?? []);
            return box.x < marqueeRect.x + marqueeRect.width && box.x + box.width > marqueeRect.x && box.y < marqueeRect.y + marqueeRect.height && box.y + box.height > marqueeRect.y;
          });
          const expanded = expandGroupSelection(new Set(enclosed.map((n) => n.id)), new Set(enclosedEdges.map((edge) => edge.id)), page.nodes, page.edges);
          onSelectionChange(expanded.nodeIds, expanded.edgeIds);
        } else {
          onSelectionChange(new Set(), new Set());
        }
        setMarqueeRect(null);
      } else if (interaction.mode === "freehand") {
        const finalPoint = clientToDoc(e.clientX, e.clientY);
        const points = [...interaction.points, finalPoint];
        setFreehandPreview(null);
        // A tap with (almost) no movement isn't a meaningful stroke - drop it rather than saving a
        // near-invisible dot, same "don't save a no-op gesture" spirit as marquee's width>2 check.
        if (points.length >= 2) {
          const recognized =
            smartInkEnabled && !penStyleRef.current.highlighter
              ? recognizeSmartInkShape(points)
              : null;
          let node: WhiteboardNode;
          if (recognized) {
            if (recognized.shapeType === "line" && recognized.start && recognized.end) {
              node = createFreehandWhiteboardNode(crypto.randomUUID(), [recognized.start, recognized.end], {
                color: penStyleRef.current.color,
                width: penStyleRef.current.width,
                highlighter: false,
              });
            } else {
              const shapeKind = recognized.shapeType === "line" ? "rectangle" : recognized.shapeType;
              const base = createDefaultWhiteboardNode(crypto.randomUUID(), shapeKind, 0, 0);
              node = {
                ...base,
                x: Math.round(recognized.x),
                y: Math.round(recognized.y),
                width: Math.max(24, Math.round(recognized.width)),
                height: Math.max(24, Math.round(recognized.height)),
                fillColor: null,
                strokeColor: penStyleRef.current.color,
                strokeWidth: Math.max(2, Math.round(penStyleRef.current.width * 10) / 10),
                text: "",
              };
            }
          } else {
            node = createFreehandWhiteboardNode(crypto.randomUUID(), points, {
              color: penStyleRef.current.color,
              width: penStyleRef.current.width,
              highlighter: penStyleRef.current.highlighter,
            });
          }
          onAddNode(node);
          onSelectionChange(new Set([node.id]), new Set());
        }
        // Deliberately does NOT call onShapePlaced() - the pen tool stays armed across strokes
        // (see this file's own top comment and armedShapeType's doc comment on the props) so
        // sketching several strokes in a row doesn't need re-arming the tool each time.
      } else if (interaction.mode === "connector") {
        const cur = clientToDoc(e.clientX, e.clientY);
        const droppedOnNode = interaction.fixed.nodeId
          ? [...nodes]
              .reverse()
              .find(
                (n) =>
                  n.id !== interaction.fixed.nodeId &&
                  isConnectableShape(n.shapeType) &&
                  cur.x >= n.x &&
                  cur.x <= n.x + n.width &&
                  cur.y >= n.y &&
                  cur.y <= n.y + n.height
              )
          : undefined;
        const freePoint = snapEnabled ? snapPoint(cur) : cur;
        const draggedEndpoint: WhiteboardEndpoint = droppedOnNode ? { nodeId: droppedOnNode.id, anchor: "auto" } : { x: freePoint.x, y: freePoint.y };

        if (interaction.edgeId === null) {
          if (droppedOnNode || interaction.deliberate) {
            const fixedScreenPoint = interaction.fixed.nodeId ? null : interaction.fixed;
            const longEnough = fixedScreenPoint ? Math.hypot(cur.x - (fixedScreenPoint.x ?? 0), cur.y - (fixedScreenPoint.y ?? 0)) * zoom >= MIN_CONNECTOR_DRAG_DISTANCE : true;
            if (longEnough) {
              const endRef = droppedOnNode ? nodeCenter(droppedOnNode) : freePoint;
              const curveBow = computeCurveBowFromPath(interaction.fixedRefPoint, endRef, interaction.pathPoints);
              const fixedNode = interaction.fixed.nodeId ? nodesById.get(interaction.fixed.nodeId) : undefined;
              const isMindmapConn =
                !armedConnectorOverrides &&
                Boolean((fixedNode && isMindmapNode(fixedNode)) || (droppedOnNode && isMindmapNode(droppedOnNode)));
              const isMainMindmapBranch =
                fixedNode?.shapeType === "mindmapTopic" && droppedOnNode?.shapeType === "mindmapTopic";
              const edge: WhiteboardEdge = isMindmapConn
                ? {
                    ...createDefaultWhiteboardEdge(crypto.randomUUID(), interaction.fixed, draggedEndpoint),
                    routing: "curved",
                    strokeColor: "#2b7fff",
                    strokeWidth: isMainMindmapBranch ? 2.5 : 2,
                    strokeStyle: isMainMindmapBranch ? "solid" : "dashed",
                    startArrowType: "none",
                    endArrowType: "none",
                    curveBow,
                  }
                : { ...createDefaultWhiteboardEdge(crypto.randomUUID(), interaction.fixed, draggedEndpoint), curveBow, ...armedConnectorOverrides };
              onAddEdge(edge);
              onSelectionChange(new Set(), new Set([edge.id]));
            }
          } else if (interaction.fixed.nodeId) {
            // Drag-from-port Quick-Spawn: dragging from any shape's 4 blue connection ports into
            // empty canvas spawns a connected matching node at the drop point and focuses text edit!
            const srcNode = nodesById.get(interaction.fixed.nodeId);
            if (srcNode) {
              const srcAnchor = resolveAnchorPoint(srcNode, interaction.fixed.anchor ?? "auto", freePoint);
              const dragDistScreen = Math.hypot(freePoint.x - srcAnchor.x, freePoint.y - srcAnchor.y) * zoom;
              if (dragDistScreen >= 28) {
                const isSourceMindmap = isMindmapTopicNode(srcNode);
                const spawnType: WhiteboardShapeType = isSourceMindmap
                  ? "mindmapSubtopic"
                  : srcNode.shapeType === "table" ||
                    srcNode.shapeType === "image" ||
                    srcNode.shapeType === "latticeGauge" ||
                    srcNode.shapeType === "freehand" ||
                    srcNode.shapeType === "artboard" ||
                    srcNode.shapeType === "text" ||
                    srcNode.shapeType === "equation"
                  ? "rectangle"
                  : srcNode.shapeType;
                const spawned = createDefaultWhiteboardNode(crypto.randomUUID(), spawnType, freePoint.x, freePoint.y);
                const finalNode: WhiteboardNode = isSourceMindmap
                  ? { ...spawned, text: "New subtopic" }
                  : {
                      ...spawned,
                      fillColor: srcNode.fillColor,
                      strokeColor: srcNode.strokeColor,
                      strokeWidth: srcNode.strokeWidth,
                      cornerRadius: srcNode.cornerRadius,
                    };
                const edge: WhiteboardEdge = isSourceMindmap
                  ? {
                      ...createDefaultWhiteboardEdge(
                        crypto.randomUUID(),
                        { nodeId: srcNode.id, anchor: interaction.fixed.anchor ?? "auto" },
                        { nodeId: finalNode.id, anchor: "auto" }
                      ),
                      routing: "curved",
                      strokeColor: "#2b7fff",
                      strokeStyle: "dashed",
                      startArrowType: "none",
                      endArrowType: "none",
                    }
                  : {
                      ...createDefaultWhiteboardEdge(
                        crypto.randomUUID(),
                        { nodeId: srcNode.id, anchor: interaction.fixed.anchor ?? "auto" },
                        { nodeId: finalNode.id, anchor: "auto" }
                      ),
                      ...armedConnectorOverrides,
                    };
                onAddNodeWithEdge(finalNode, edge);
                onSelectionChange(new Set([finalNode.id]), new Set());
                setEditingNodeId(finalNode.id);
              }
            }
          }
        } else {
          const existing = page.edges.find((ed) => ed.id === interaction.edgeId);
          if (existing) {
            const after: WhiteboardEdge = interaction.end === "target" ? { ...existing, target: draggedEndpoint } : { ...existing, source: draggedEndpoint };
            onEditEdge(existing, after);
          }
        }
        setConnectorPreview(null);
        setConnectorHoverNodeId(null);
        // Deliberately does NOT disarm connectorArmed - the Arrows tool stays armed across uses,
        // same "sketch several in a row without re-arming" treatment as the freehand pen tool gets
        // (see WhiteboardEditor's own doc comment on this).
      } else if (interaction.mode === "waypoint" && liveWaypoints) {
        // A plain click with no drag in between (most likely the first half of a double-click on an
        // existing dot, meant to remove it via removeWaypoint - see the dot's onDoubleClick) leaves
        // liveWaypoints identical to what the gesture started with - skip committing a no-op edit
        // for it rather than polluting undo history with two empty steps before the real removal.
        const moved =
          liveWaypoints.length !== interaction.startWaypoints.length ||
          liveWaypoints.some((p, i) => p.x !== interaction.startWaypoints[i].x || p.y !== interaction.startWaypoints[i].y);
        if (moved) {
          const existing = page.edges.find((ed) => ed.id === interaction.edgeId);
          if (existing) onEditEdge(existing, { ...existing, waypoints: liveWaypoints });
        }
        setLiveWaypointsEdgeId(null);
        setLiveWaypoints(null);
      } else if (interaction.mode === "moveEdge" && liveEdges) {
        // A plain click (no real movement) leaves the moved edge's source/target identical to
        // interaction.startEdge's own (both endpoints anchored to shapes, or no drag ever happened)
        // - skip committing a no-op edit, same "don't pollute undo history" reasoning the waypoint
        // branch above already follows.
        const after = liveEdges.find((ed) => ed.id === interaction.id);
        const start = interaction.startEdge;
        const moved =
          after &&
          (after.source.x !== start.source.x ||
            after.source.y !== start.source.y ||
            after.target.x !== start.target.x ||
            after.target.y !== start.target.y);
        if (after && moved) onEditEdge(start, after);
        setLiveEdges(null);
      }
    },
    [liveNodes, liveWaypoints, liveEdges, marqueeRect, page.nodes, page.edges, onEditNode, onBatchEditNodes, onBatchEditItems, onSelectionChange, clientToDoc, nodes, nodesById, onAddNode, onAddNodeWithEdge, onAddEdge, onEditEdge, zoom, armedConnectorOverrides, snapToGrid, smartInkEnabled, onEraserDeleteNodes]
  );

  // ---- Text editing ------------------------------------------------------------------------------
  // Tracks which node is currently open for inline editing so pointerdown-outside (which unmounts
  // the contentEditable div before the browser fires onBlur) can commit synchronously and any
  // subsequent onBlur event for that same edit session becomes a safe no-op.
  const activeEditingIdRef = useRef<string | null>(null);
  // Live growing bounding box for the currently-edited Text node so the node frame, dashed blue
  // selection border, and corner handles expand smoothly on every keystroke without spamming undo.
  const [liveTextBounds, setLiveTextBounds] = useState<{
    id: string;
    x: number;
    width: number;
    height: number;
  } | null>(null);

  const commitTextEdit = useCallback(
    (node: WhiteboardNode, text: string) => {
      if (activeEditingIdRef.current !== node.id) {
        setEditingNodeId(null);
        setLiveTextBounds(null);
        return;
      }
      activeEditingIdRef.current = null;
      setLiveTextBounds(null);
      const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
      if (node.shapeType === "text") {
        if (normalized.trim().length === 0) {
          // Auto-clean empty ghost text boxes dropped accidentally without typing.
          onDeleteNode(node);
          onSelectionChange(new Set(), new Set());
          setEditingNodeId(null);
          return;
        }
        const auto = computeAutoTextBoxSize(normalized, node.fontSize, node.fontWeight, node.width, true, node.fontFamily);
        const nextWidth = Math.max(node.width, auto.width);
        const nextHeight = Math.max(node.height, auto.height);
        const deltaW = nextWidth - node.width;
        const nextX =
          deltaW > 0
            ? Math.round(
                node.textAlign === "center"
                  ? node.x - deltaW / 2
                  : node.textAlign === "right"
                    ? node.x - deltaW
                    : node.x
              )
            : node.x;
        if (normalized !== node.text || nextX !== node.x || nextWidth !== node.width || nextHeight !== node.height) {
          onEditNode(node, {
            ...node,
            text: normalized,
            textRuns: normalized !== node.text ? undefined : node.textRuns,
            x: nextX,
            width: nextWidth,
            height: nextHeight,
            updatedAt: Date.now(),
          });
        }
        setEditingNodeId(null);
        return;
      }
      if (normalized !== node.text) onEditNode(node, { ...node, text: normalized, textRuns: undefined, updatedAt: Date.now() });
      setEditingNodeId(null);
    },
    [onEditNode, onDeleteNode, onSelectionChange]
  );

  const flushActiveTextEdit = useCallback(() => {
    if (!editingNodeId) return;
    const editingNode = page.nodes.find((n) => n.id === editingNodeId);
    if (!editingNode) {
      activeEditingIdRef.current = null;
      setEditingNodeId(null);
      return;
    }
    const draftText = editorRef.current ? editorRef.current.innerText : editingNode.text;
    commitTextEdit(editingNode, draftText);
  }, [editingNodeId, page.nodes, commitTextEdit]);

  useEffect(() => {
    activeEditingIdRef.current = editingNodeId;
    if (!editingNodeId) {
      setLiveTextBounds(null);
      return;
    }
    const editingNode = page.nodes.find((n) => n.id === editingNodeId);
    if (editorRef.current && editingNode) {
      editorRef.current.innerText = editingNode.text;
    }
    // Deferred one frame: entering edit mode straight from the text tool (armedShapeType ===
    // "text") lands in the SAME commit as WhiteboardStylePanel mounting its own fresh DOM (it was
    // rendering nothing before this node existed to select) - focusing synchronously here can lose
    // a race with the browser's own post-commit focus handling for that newly-mounted subtree.
    // Double-click-to-edit on an already-selected node never hits this (the style panel is already
    // mounted), which is why only the create-and-immediately-type path needs the extra frame.
    const raf = requestAnimationFrame(() => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingNodeId]);

  // ---- Background click: place armed shape, start a freehand stroke, start marquee, or pan --------
  const handleContainerPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (editingNodeId) flushActiveTextEdit();
      if (e.button === 1 || spaceHeld || handArmed || (e.button === 0 && e.altKey) || (studyMode && e.button === 0)) {
        interactionRef.current = { mode: "pan", startClientX: e.clientX, startClientY: e.clientY, startPan: pan };
        return;
      }
      if (e.button !== 0 || studyMode) return;
      // The laser pointer is purely for pointing, not interacting - a click while it's armed does
      // nothing (no marquee, no placement, no selection change). Space-panning above still works so
      // the view can be repositioned while pointing.
      if (laserArmed) return;

      if (eraserArmed) {
        const point = clientToDoc(e.clientX, e.clientY);
        const radius = Math.max(8, 14 / zoom);
        const initialHits = new Set(
          hitTestEraserSegment(renderedNodes, point.x, point.y, point.x, point.y, radius, e.shiftKey)
        );
        interactionRef.current = {
          mode: "eraser",
          lastDocX: point.x,
          lastDocY: point.y,
          hitIds: initialHits,
          eraseAllShapes: e.shiftKey,
        };
        if (initialHits.size > 0) setErasingIds(new Set(initialHits));
        (e.target as Element).setPointerCapture?.(e.pointerId);
        return;
      }

      if (armedShapeType === "freehand") {
        const point = clientToDoc(e.clientX, e.clientY);
        interactionRef.current = { mode: "freehand", points: [point], lastClientX: e.clientX, lastClientY: e.clientY };
        setFreehandPreview([point]);
        (e.target as Element).setPointerCapture?.(e.pointerId);
        return;
      }

      if (armedShapeType) {
        const point = clientToDoc(e.clientX, e.clientY);
        const node = createDefaultWhiteboardNode(crypto.randomUUID(), armedShapeType, point.x, point.y);
        // Snaps the placed box's own top-left corner (not the click point itself) to the lattice -
        // same "corner lands on-grid" target the resize handles snap to, so a freshly-dropped shape
        // and one just finished being resized end up looking the same, rather than a click-point
        // snap that (for a non-GRID_SIZE-multiple default size) would still leave the box's actual
        // edges off-grid.
        const placed = isSnapEnabled(snapToGrid, e) ? { ...node, x: snapCoord(node.x), y: snapCoord(node.y) } : node;
        onAddNode(placed);
        onSelectionChange(new Set([placed.id]), new Set());
        onShapePlaced();
        if (armedShapeType === "text") setEditingNodeId(placed.id);
        return;
      }

      // The Arrows tool is armed and the click landed on empty canvas (a click that landed on a
      // connectable node instead is already handled by that node's own onPointerDown, which calls
      // beginConnectorFromNode directly and stopPropagation()s before this handler ever runs) -
      // start a connector from a free floating point, exactly like starting one from a node except
      // with no shape to snap to.
      if (connectorArmed) {
        const point = clientToDoc(e.clientX, e.clientY);
        beginConnectorFromPoint(isSnapEnabled(snapToGrid, e) ? snapPoint(point) : point, e);
        return;
      }

      // Clear any existing selection the instant this plain background click starts, rather than
      // waiting for pointerUp's marquee-with-no-drag fallback to do it - a marquee drag that goes on
      // to enclose nodes overwrites this with the real result anyway, so eagerly clearing here can
      // only ever make an empty-space click FEEL more immediate, never produce a wrong final state.
      if (selectedNodeIds.size > 0 || selectedEdgeIds.size > 0) onSelectionChange(new Set(), new Set());
      const point = clientToDoc(e.clientX, e.clientY);
      interactionRef.current = { mode: "marquee", startDocX: point.x, startDocY: point.y };
      setMarqueeRect({ x: point.x, y: point.y, width: 0, height: 0 });
    },
    [spaceHeld, handArmed, studyMode, pan, editingNodeId, flushActiveTextEdit, armedShapeType, connectorArmed, laserArmed, eraserArmed, renderedNodes, zoom, clientToDoc, onAddNode, onSelectionChange, onShapePlaced, beginConnectorFromPoint, selectedNodeIds, selectedEdgeIds, snapToGrid]
  );

  const presentStepScheduledMap = useMemo(
    () => (presentMode ? scheduleSlideStepAnimations(renderedNodes, presentBuildStep) : new Map()),
    [presentMode, renderedNodes, presentBuildStep]
  );

  // Fire GPU Web Animations API sequences whenever entering a slide or advancing a click-build step
  // in Present Mode. Outside Present Mode, cancel everything so editing is 100% static and crisp.
  useLayoutEffect(() => {
    if (!presentMode) {
      for (const entry of activeNodeAnimsRef.current) {
        try {
          entry.anim.cancel();
        } catch {
          // ignore already-canceled handles
        }
      }
      activeNodeAnimsRef.current = [];
      prevAnimSlideKeyRef.current = "";
      return;
    }

    const slideChanged = prevAnimSlideKeyRef.current !== presentSlideKey;
    prevAnimSlideKeyRef.current = presentSlideKey;

    // Cancel all animations from a different slide, or non-infinite finished ones on step change.
    const surviving: { slideKey: string; anim: Animation; infinite: boolean }[] = [];
    for (const entry of activeNodeAnimsRef.current) {
      if (slideChanged || !entry.infinite) {
        try {
          entry.anim.cancel();
        } catch {
          // ignore
        }
      } else {
        surviving.push(entry);
      }
    }
    activeNodeAnimsRef.current = surviving;

    const sw = presentSlideSize?.width ?? 960;
    const sh = presentSlideSize?.height ?? 540;
    for (const [nodeId, scheduledList] of presentStepScheduledMap.entries()) {
      const el = nodeAnimDomMapRef.current.get(nodeId);
      if (!el || typeof el.animate !== "function") continue;
      for (const item of scheduledList) {
        const { keyframes, options } = buildNodeAnimationKeyframes(item.anim, sw, sh, item.startOffsetMs);
        if (keyframes.length < 2) continue;
        try {
          const handle = el.animate(keyframes, options);
          activeNodeAnimsRef.current.push({
            slideKey: presentSlideKey,
            anim: handle,
            infinite: options.iterations === Infinity,
          });
        } catch {
          // ignore unsupported animation errors
        }
      }
    }
  }, [presentMode, presentSlideKey, presentBuildStep, presentStepScheduledMap, presentSlideSize?.width, presentSlideSize?.height]);

  // What the connector-drag preview looks like - mirrors the Arrows tool's own armed preset
  // (color/dash/routing/arrowhead) while it's armed, so the live drag matches what actually gets
  // created; falls back to a generic blue dashed arrow for reattach-drags on an existing edge
  // (connectorArmed is false there - dragging one of an edge's own endpoint handles works
  // regardless of which tool, if any, happens to be armed).
  const previewEdgeStyle = useMemo(
    () =>
      connectorPreview?.mindmapStyle
        ? {
            strokeColor: "#2b7fff",
            strokeWidth: 2,
            strokeStyle: "dashed" as const,
            routing: "curved" as const,
            cornerRadius: 12,
            startArrowType: "none" as const,
            endArrowType: "none" as const,
          }
        : connectorArmed
        ? {
            strokeColor: armedConnectorOverrides?.strokeColor ?? "#2563eb",
            strokeWidth: armedConnectorOverrides?.strokeWidth ?? 2,
            strokeStyle: armedConnectorOverrides?.strokeStyle ?? "solid",
            routing: armedConnectorOverrides?.routing ?? "orthogonal",
            cornerRadius: armedConnectorOverrides?.cornerRadius ?? 12,
            startArrowType: armedConnectorOverrides?.startArrowType ?? "none",
            endArrowType: armedConnectorOverrides?.endArrowType ?? "triangle",
          }
        : {
            strokeColor: "#2563eb",
            strokeWidth: 2,
            strokeStyle: "dashed" as const,
            routing: "orthogonal" as const,
            cornerRadius: 12,
            startArrowType: "none" as const,
            endArrowType: "triangle" as const,
          },
    [connectorPreview?.mindmapStyle, connectorArmed, armedConnectorOverrides]
  );

  const markerCombos = useMemo(() => {
    // (type, color) pairs actually needed - the connector-preview's own current style is always
    // included since it can appear regardless of what any existing edge/freehand-arrow uses.
    const combos = new Map<string, { type: Exclude<ArrowheadType, "none">; color: string }>();
    if (previewEdgeStyle.startArrowType !== "none") combos.set(markerId(previewEdgeStyle.startArrowType, previewEdgeStyle.strokeColor), { type: previewEdgeStyle.startArrowType, color: previewEdgeStyle.strokeColor });
    if (previewEdgeStyle.endArrowType !== "none") combos.set(markerId(previewEdgeStyle.endArrowType, previewEdgeStyle.strokeColor), { type: previewEdgeStyle.endArrowType, color: previewEdgeStyle.strokeColor });
    for (const edge of edges) {
      if (edge.startArrowType !== "none") combos.set(markerId(edge.startArrowType, edge.strokeColor), { type: edge.startArrowType, color: edge.strokeColor });
      if (edge.endArrowType !== "none") combos.set(markerId(edge.endArrowType, edge.strokeColor), { type: edge.endArrowType, color: edge.strokeColor });
    }
    for (const node of nodes) {
      if (node.shapeType !== "freehand" && node.shapeType !== "vector") continue;
      if (node.startArrowType && node.startArrowType !== "none") combos.set(markerId(node.startArrowType, node.strokeColor), { type: node.startArrowType, color: node.strokeColor });
      if (node.endArrowType && node.endArrowType !== "none") combos.set(markerId(node.endArrowType, node.strokeColor), { type: node.endArrowType, color: node.strokeColor });
    }
    return Array.from(combos.values());
  }, [edges, nodes, previewEdgeStyle]);

  // Raw doc-space dash pattern for a COMMITTED edge's own rendered path - deliberately NOT divided
  // by zoom (unlike the UI-chrome elements below: hit-test stroke, selection halo, resize/
  // connection-dot handles), so the line's dash/dot rhythm scales with the ambient
  // `transform: scale(zoom)` exactly like node borders and everything else that IS actual document
  // content already does, and exactly like whiteboardHandlers.ts's Canvas2D export (which has no
  // notion of zoom at all) always draws it. A temporary drag preview (connector/freehand) is the
  // one exception that stays zoom-constant on purpose - see previewEdgeStyle's own reasoning.

  const themeCfg = resolveCanvasTheme(canvasTheme);
  const resolvedGridStyle: WhiteboardGridStyle = gridStyle ?? (showGrid ? "dots" : "none");
  const gridBgImage =
    resolvedGridStyle === "dots"
      ? `radial-gradient(circle, ${themeCfg.dotColor} 1px, transparent 1px)`
      : resolvedGridStyle === "lines"
      ? `linear-gradient(to right, ${themeCfg.lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${themeCfg.lineColor} 1px, transparent 1px)`
      : undefined;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden select-none"
      style={{
        backgroundColor: themeCfg.bg,
        backgroundImage: gridBgImage,
        backgroundSize: resolvedGridStyle !== "none" ? `${GRID_SIZE * zoom}px ${GRID_SIZE * zoom}px` : undefined,
        backgroundPosition: resolvedGridStyle !== "none" ? `${pan.x}px ${pan.y}px` : undefined,
        cursor: laserArmed || eraserArmed ? "none" : formatPainterActive ? "copy" : spaceHeld || handArmed || studyMode ? "grab" : armedShapeType === "text" ? "text" : armedShapeType === "freehand" || connectorArmed ? "crosshair" : "default",
        // Without this, a touch-drag is up for grabs between this canvas's own pointer handlers and
        // the browser's native touch gestures (panning/scrolling) - on most touchscreens the browser
        // wins that race, so a finger stroke either scrolls the page or gets cut short by a
        // pointercancel partway through instead of drawing. "none" hands the whole gesture to our own
        // pointer handlers (panning/zooming here are already reimplemented via wheel/pinch and the
        // space-drag shortcut, so there's no native touch behavior actually worth keeping).
        touchAction: "none",
      }}
      onPointerDown={handleContainerPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      // Right-clicking empty canvas has nothing to act on (see the node/edge handlers below for the
      // actual context-menu trigger) - still suppress the OS's own menu here so it doesn't leak
      // through on the one part of the canvas that isn't a node/edge.
      onContextMenu={(e) => e.preventDefault()}
      // Dropping image files anywhere on the canvas imports them at the drop point. dragOver must
      // preventDefault or the browser refuses the drop outright and navigates to the file instead -
      // and it's gated on the drag actually carrying files so dragging something else over the
      // canvas doesn't advertise a drop target that would do nothing.
      onDragOver={(e) => {
        if ((!onImageDrop && !onSlidesFileDrop) || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        const allFiles = Array.from(e.dataTransfer.files);
        if (allFiles.length === 0) return;
        const docPt = clientToDoc(e.clientX, e.clientY);
        const slideFile = allFiles.find((f) => {
          const lower = f.name.toLowerCase();
          return (
            lower.endsWith(".pptx") ||
            lower.endsWith(".ppt") ||
            lower.endsWith(".pdf") ||
            f.type === "application/pdf" ||
            f.type === "application/vnd.ms-powerpoint" ||
            f.type === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
          );
        });
        if (slideFile && onSlidesFileDrop) {
          e.preventDefault();
          onSlidesFileDrop(slideFile, docPt);
          return;
        }
        if (!onImageDrop) return;
        const imageFiles = allFiles.filter((f) => f.type.startsWith("image/"));
        if (imageFiles.length === 0) return;
        e.preventDefault();
        onImageDrop(imageFiles, docPt);
      }}
    >
      <div className="absolute top-0 left-0 w-0 h-0" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: "0 0" }}>
        {/* Nodes layer */}
        {renderedNodes.map((node) => {
          const selected = !studyMode && selectedNodeIds.has(node.id);
          const isHovered = hoveredNodeId === node.id;
          const isConnectorTarget = connectorHoverNodeId === node.id;
          const isEditing = !studyMode && editingNodeId === node.id;
          const isConnectable = isConnectableShape(node.shapeType) && !isArtboardNode(node);
          const showConnectionDots = !studyMode && !formatPainterActive && isConnectable && (isHovered || selected || connectorArmed);
          const showQuickConnectArrows =
            !studyMode && !formatPainterActive && !eraserArmed && isConnectable && node.shapeType !== "table" && node.shapeType !== "mindmapChecklist" && node.shapeType !== "mindmapLinksGroup" && (isHovered || selected) && selectedNodeIds.size <= 1 && !connectorArmed && !armedShapeType && !interactionRef.current;
          const isBeingErased = erasingIds.has(node.id);
          const outline = cachedShapeOutline(node);
          const paint = nodeFillPaint(node, fillImageSrc(node, imageSrcFor));
          const nodeStrokeDash = dashArrayFor(node.strokeStyle, node.strokeWidth);
          const nodeStrokeOpacity = node.strokeOpacity ?? 1;
          const shadowFilter = nodeDropShadowCSS(node);
          const nodeOpacity = node.opacity ?? 1;
          const isTopic = isMindmapTopicNode(node);
          const isArtboard = isArtboardNode(node);
          const topicProgress = node.mindmapProgress ?? "pending";
          const topicResourceCount = node.mindmapResources?.length ?? 0;
          const directChildren = collapsedState.childrenByParent.get(node.id) ?? [];
          const collapsedCount = collapsedState.collapsedCountByNodeId.get(node.id) ?? 0;
          const showCollapseToggle = isTopic && directChildren.length > 0 && (Boolean(node.mindmapCollapsed) || isHovered || selected);
          const presState = presentMode
            ? computeNodePresentationState(node, presentBuildStep, presentStepScheduledMap.get(node.id))
            : null;
          const hasExitNow = Boolean(presState?.stepAnimations.some((s) => s.anim.category === "exit"));
          const hideForPresent = Boolean(presState?.hidden && !hasExitNow);
          const effectiveOpacity = isBeingErased
            ? Math.min(0.28, nodeOpacity)
            : presState?.persistentOpacity !== undefined
              ? nodeOpacity * presState.persistentOpacity
              : nodeOpacity;
          const reflectionStyle = node.reflectionEnabled
            ? ({ WebkitBoxReflect: "below 2px linear-gradient(transparent 55%, rgba(255,255,255,0.28))" } as React.CSSProperties)
            : undefined;
          const liveBounds = liveTextBounds?.id === node.id ? liveTextBounds : null;
          const boxX = liveBounds ? liveBounds.x : node.x;
          const boxW = liveBounds ? liveBounds.width : node.width;
          const boxH = liveBounds ? liveBounds.height : node.height;
          return (
            <div
              key={node.id}
              className="absolute"
              style={{
                left: boxX,
                top: node.y,
                width: boxW,
                height: boxH,
                zIndex: isArtboard ? -1000 + (layerOrder.get(node.id) ?? 0) : layerOrder.get(node.id) ?? 0,
                mixBlendMode: node.blendMode && node.blendMode !== "normal" ? node.blendMode : undefined,
                cursor: studyMode && isMindmapNode(node) ? "pointer" : formatPainterActive ? "copy" : undefined,
                visibility: hideForPresent ? "hidden" : undefined,
                pointerEvents: hideForPresent ? "none" : undefined,
                // Rotate listed FIRST, flip SECOND - CSS composes a `transform` list right-to-left
                // (the last-listed function applies to the element's own local points first), so
                // this ordering flips in local space BEFORE rotating the already-flipped result,
                // matching whiteboardHandlers.ts's Canvas2D export (ctx.rotate called before
                // ctx.scale - see WhiteboardNode.flipHorizontal's own doc comment).
                transform:
                  [node.rotation ? `rotate(${node.rotation}deg)` : null, node.flipHorizontal ? "scaleX(-1)" : null, node.flipVertical ? "scaleY(-1)" : null].filter(Boolean).join(" ") || undefined,
                transformOrigin: "center",
              }}
              onPointerEnter={() => setHoveredNodeId(node.id)}
              onPointerLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
              onPointerDown={(e) => {
                // A tool being armed (shape/text/freehand/connector) means the next click anywhere
                // should place or start a new item there, even if it happens to land on top of an
                // existing shape (for example, drawing a line across a large background rectangle) -
                // returning without stopPropagation lets the event bubble up to the container's
                // handleContainerPointerDown, which owns that placement logic. Without this guard,
                // beginMoveNode's own stopPropagation would swallow the click first and move THIS
                // node instead, silently breaking every tool for any target that overlaps existing
                // content. laserArmed also returns here (not just from the container) so a click
                // doesn't select/move THIS node while the laser tool is meant to be purely
                // non-interactive.
                if (armedShapeType || connectorArmed || laserArmed || handArmed || eraserArmed) return;
                if (editingNodeId && editingNodeId !== node.id) flushActiveTextEdit();
                beginMoveNode(node, e, e.shiftKey);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                if (studyMode) {
                  if (isMindmapNode(node)) onOpenTopicDrawer?.(node.id);
                  return;
                }
                // "image" has no text either, so the gesture is free to mean something else here -
                // it toggles crop mode, matching what double-clicking a photo does in every editor
                // that has a crop tool at all.
                if (node.shapeType === "image") {
                  if (!node.locked) setCroppingNodeId(croppingNodeId === node.id ? null : node.id);
                  return;
                }
                if (node.shapeType === "mindmapChecklist" || node.shapeType === "mindmapLinksGroup") {
                  onOpenTopicDrawer?.(node.id);
                  return;
                }
                // "latticeGauge" has no text concept at all (see its own shapeType doc comment) -
                // same "nothing to edit" exclusion "freehand" ink already gets.
                // "table" has no single node-wide text concept either - it edits per-CELL text
                // instead (see WhiteboardTable.tsx's own double-click handler on each cell).
                if (node.shapeType !== "freehand" && node.shapeType !== "latticeGauge" && node.shapeType !== "table") setEditingNodeId(node.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const nextNodeIds = selectedNodeIds.has(node.id) ? selectedNodeIds : new Set([node.id]);
                const nextEdgeIds = selectedNodeIds.has(node.id) ? selectedEdgeIds : new Set<string>();
                onSelectionChange(nextNodeIds, nextEdgeIds);
                onItemContextMenu(nextNodeIds, nextEdgeIds, { x: e.clientX, y: e.clientY });
              }}
            >
              <div
                ref={(el) => {
                  if (el) nodeAnimDomMapRef.current.set(node.id, el);
                  else nodeAnimDomMapRef.current.delete(node.id);
                }}
                className="absolute inset-0 pointer-events-none"
                style={{
                  filter: isBeingErased ? "drop-shadow(0 0 4px #ef4444)" : shadowFilter,
                  opacity: effectiveOpacity,
                  transform: presState?.persistentTransform || undefined,
                  transformOrigin: "center",
                  ...reflectionStyle,
                }}
              >
                {showAnimationBadges && !presentMode && !isArtboard && node.animations && node.animations.length > 0 && (
                  <div
                    className="absolute -top-2.5 -left-2.5 z-30 flex items-center gap-0.5 pointer-events-none"
                    style={{ transform: `scale(${Math.max(0.65, Math.min(1.4, 1 / Math.max(0.35, zoom)))})`, transformOrigin: "top left" }}
                  >
                    {node.animations.slice(0, 3).map((a) => (
                      <span
                        key={a.id}
                        className={`px-1.5 h-4 rounded-full text-[9px] font-bold font-mono text-white shadow-sm flex items-center justify-center ${
                          a.category === "entrance"
                            ? "bg-emerald-600"
                            : a.category === "emphasis"
                              ? "bg-amber-500"
                              : a.category === "exit"
                                ? "bg-rose-600"
                                : "bg-blue-600"
                        }`}
                      >
                        {a.clickStep}
                      </span>
                    ))}
                  </div>
                )}
                {node.shapeType === "freehand" ? (
                  (() => {
                    const localPts = (node.points ?? []).map((p) => ({ x: p.x * node.width, y: p.y * node.height }));
                    const hasArrows = (node.startArrowType && node.startArrowType !== "none") || (node.endArrowType && node.endArrowType !== "none");
                    const isDashed = node.strokeStyle === "dashed" || node.strokeStyle === "dotted";
                    const useTapered = !hasArrows && !isDashed && localPts.length >= 2;
                    return (
                      <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                        {useTapered ? (
                          <path
                            d={buildTaperedFreehandPathD(localPts, node.strokeWidth, Boolean(node.freehandHighlighter))}
                            fill={node.strokeColor}
                            fillOpacity={nodeStrokeOpacity}
                          />
                        ) : (
                          <path
                            d={smoothedPathD(localPts)}
                            fill="none"
                            stroke={node.strokeColor}
                            strokeWidth={node.strokeWidth}
                            strokeDasharray={nodeStrokeDash}
                            strokeOpacity={nodeStrokeOpacity}
                            markerEnd={node.endArrowType && node.endArrowType !== "none" ? `url(#${markerId(node.endArrowType, node.strokeColor)})` : undefined}
                            markerStart={node.startArrowType && node.startArrowType !== "none" ? `url(#${markerId(node.startArrowType, node.strokeColor)})` : undefined}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                      </svg>
                    );
                  })()
                ) : node.shapeType === "vector" ? (
                  <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                    <line
                      x1={0}
                      y1={node.height / 2}
                      x2={node.width}
                      y2={node.height / 2}
                      stroke={node.strokeColor}
                      strokeWidth={node.strokeWidth}
                      strokeDasharray={nodeStrokeDash}
                      strokeOpacity={nodeStrokeOpacity}
                      markerEnd={node.endArrowType && node.endArrowType !== "none" ? `url(#${markerId(node.endArrowType, node.strokeColor)})` : undefined}
                      markerStart={node.startArrowType && node.startArrowType !== "none" ? `url(#${markerId(node.startArrowType, node.strokeColor)})` : undefined}
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                ) : node.shapeType === "latticeGauge" ? (
                  <div style={{ pointerEvents: "auto", width: "100%", height: "100%" }}>
                    <Suspense fallback={<div className="w-full h-full flex items-center justify-center text-xs text-neutral-400">Loading 3D view…</div>}>
                      <LatticeGaugeWidget
                        node={node}
                        canvasZoom={zoom}
                        onCommit={(patch) => onEditNode(node, { ...node, ...patch })}
                        onSelect={() => onSelectionChange(new Set([node.id]), new Set())}
                      />
                    </Suspense>
                  </div>
                ) : node.shapeType === "image" ? (
                  <WhiteboardImageBody
                    node={node}
                    src={imageSrcFor?.(node) ?? null}
                    cropping={croppingNodeId === node.id}
                    isRemovingBackground={removingBackgroundNodeId === node.id}
                  />
                ) : node.shapeType === "table" ? (
                  <div style={{ pointerEvents: selected ? "auto" : "none", width: "100%", height: "100%" }}>
                    <WhiteboardTable
                      node={node}
                      selected={selected}
                      canvasZoom={zoom}
                      onCommit={(patch) => onEditNode(node, { ...node, ...patch })}
                      onRangeChange={(range) => onTableRangeChange?.(node.id, range)}
                    />
                  </div>
                ) : node.shapeType === "ellipse" ||
                  node.shapeType === "rectangle" ||
                  node.shapeType === "equation" ||
                  node.shapeType === "artboard" ||
                  node.shapeType === "mindmapTopic" ||
                  node.shapeType === "mindmapSubtopic" ||
                  node.shapeType === "mindmapChecklist" ||
                  node.shapeType === "mindmapLinksGroup" ? (
                  <BoxShapeBody node={node} paint={paint} />
                ) : node.shapeType === "folder" ? (
                  (() => {
                    const baseFill = resolveNodeFill(node) ?? "#3b82f6";
                    const backFill = shadeHexColor(baseFill, -0.22);
                    const topFill = shadeHexColor(baseFill, 0.14);
                    const botFill = shadeHexColor(baseFill, -0.08);
                    const geo = buildFolderGeometry(node.width, node.height, node.cornerRadius ?? 12);
                    const gradId = `wb-folder-${node.id}`;
                    return (
                      <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} style={{ overflow: "visible" }}>
                        <defs>
                          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0%" stopColor={topFill} />
                            <stop offset="100%" stopColor={botFill} />
                          </linearGradient>
                        </defs>
                        {/* Back folder tab plate */}
                        <path d={geo.backD} fill={backFill} stroke={node.strokeWidth > 0 ? node.strokeColor : "none"} strokeWidth={Math.max(0, node.strokeWidth * 0.75)} strokeOpacity={0.65} />
                        {/* Peeking crisp white document sheet */}
                        <rect
                          x={geo.paperRect.x}
                          y={geo.paperRect.y}
                          width={geo.paperRect.w}
                          height={geo.paperRect.h}
                          rx={geo.paperRect.r}
                          fill="#ffffff"
                          stroke="rgba(0,0,0,0.1)"
                          strokeWidth={1}
                        />
                        {/* Front folder pocket */}
                        <path
                          d={geo.frontD}
                          fill={`url(#${gradId})`}
                          stroke={node.strokeWidth > 0 ? node.strokeColor : "none"}
                          strokeWidth={node.strokeWidth}
                          strokeDasharray={nodeStrokeDash}
                          strokeOpacity={nodeStrokeOpacity}
                        />
                        {/* Subtle top-edge highlight bevel */}
                        <line
                          x1={Math.max(6, geo.radius)}
                          y1={geo.pocketY + 1.2}
                          x2={Math.max(6, node.width - Math.max(6, geo.radius))}
                          y2={geo.pocketY + 1.2}
                          stroke="rgba(255,255,255,0.42)"
                          strokeWidth={1.25}
                          strokeLinecap="round"
                        />
                      </svg>
                    );
                  })()
                ) : node.shapeType === "icon" ? (
                  <div
                    className="w-full h-full flex items-center justify-center"
                    style={{
                      backgroundColor: node.fillColor ?? undefined,
                      borderRadius: node.fillColor ? node.cornerRadius || 12 : undefined,
                      padding: node.fillColor ? "16%" : "4%",
                    }}
                  >
                    <WhiteboardIconGlyph
                      icon={node.iconName ?? "star"}
                      color={node.strokeColor}
                      strokeWidth={Math.max(1, Math.min(4, node.strokeWidth || 2.1))}
                    />
                  </div>
                ) : node.shapeType === "text" ? (
                  node.fillColor || node.strokeWidth > 0 ? (
                    <BoxShapeBody node={node} paint={paint} />
                  ) : isHovered && !selected ? (
                    <div style={{ position: "absolute", inset: 0, border: `${1 / zoom}px dashed #9ca3af`, borderRadius: 4 }} />
                  ) : null
                ) : outline.kind === "cylinder" ? (
                  <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                    {paint.defs}
                    <PaintedShape
                      paint={paint}
                      stroke={node.strokeColor}
                      strokeWidth={node.strokeWidth}
                      strokeDasharray={nodeStrokeDash}
                      strokeOpacity={nodeStrokeOpacity}
                      draw={(p) => (
                        <path
                          d={`M0,${node.height * CYLINDER_CAP_RATIO} L0,${node.height * (1 - CYLINDER_CAP_RATIO)} A${node.width / 2},${node.height * CYLINDER_CAP_RATIO} 0 0,0 ${node.width},${node.height * (1 - CYLINDER_CAP_RATIO)} L${node.width},${node.height * CYLINDER_CAP_RATIO} Z`}
                          {...p}
                        />
                      )}
                    />
                    <PaintedShape
                      paint={paint}
                      stroke={node.strokeColor}
                      strokeWidth={node.strokeWidth}
                      strokeDasharray={nodeStrokeDash}
                      strokeOpacity={nodeStrokeOpacity}
                      draw={(p) => <ellipse cx={node.width / 2} cy={node.height * CYLINDER_CAP_RATIO} rx={node.width / 2} ry={node.height * CYLINDER_CAP_RATIO} {...p} />}
                    />
                  </svg>
                ) : outline.kind === "polygon" ? (
                  <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                    {paint.defs}
                    <PaintedShape
                      paint={paint}
                      stroke={node.strokeColor}
                      strokeWidth={node.strokeWidth}
                      strokeDasharray={nodeStrokeDash}
                      strokeOpacity={nodeStrokeOpacity}
                      draw={(p) => <polygon points={outline.points.map(([px, py]) => `${px},${py}`).join(" ")} strokeLinejoin="round" {...p} />}
                    />
                    {outline.innerLines?.map((line, i) => (
                      <polyline key={i} points={line.map(([px, py]) => `${px},${py}`).join(" ")} fill="none" stroke={node.strokeColor} strokeWidth={node.strokeWidth} strokeDasharray={nodeStrokeDash} strokeOpacity={nodeStrokeOpacity} strokeLinejoin="round" strokeLinecap="round" />
                    ))}
                    {outline.innerCircle && (
                      <circle cx={outline.innerCircle.cx} cy={outline.innerCircle.cy} r={outline.innerCircle.r} fill="none" stroke={node.strokeColor} strokeWidth={node.strokeWidth} strokeDasharray={nodeStrokeDash} strokeOpacity={nodeStrokeOpacity} />
                    )}
                  </svg>
                ) : outline.kind === "path" ? (
                  <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                    {paint.defs}
                    <PaintedShape paint={paint} stroke={node.strokeColor} strokeWidth={node.strokeWidth} strokeDasharray={nodeStrokeDash} strokeOpacity={nodeStrokeOpacity} draw={(p) => <path d={outline.d} strokeLinejoin="round" {...p} />} />
                  </svg>
                ) : outline.kind === "chart" ? (
                  <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ overflow: "visible" }}>
                    {/* parts/labels are built in the plot box's own coordinates and shifted into place
                        by `inset`; the title captions in overlayLabels are already node-local and sit
                        OUTSIDE this group - see whiteboardHandlers.ts's ShapeOutline "chart" variant. */}
                    <g transform={outline.inset ? `translate(${outline.inset.dx},${outline.inset.dy})` : undefined}>
                      {outline.parts.map((part, i) =>
                        part.role === "fill" ? (
                          <path key={i} d={part.d} fill={resolveNodeFill(node) ?? "none"} stroke="none" />
                        ) : part.role === "marker" ? (
                          <path key={i} d={part.d} fill={node.strokeColor} stroke="none" />
                        ) : part.role === "slice" ? (
                          <path key={i} d={part.d} fill={part.color} stroke="#ffffff" strokeWidth={1} />
                        ) : part.role === "series" ? (
                          <path key={i} d={part.d} fill="none" stroke={part.color} strokeWidth={Math.max(0.5, part.width)} strokeLinecap="round" strokeLinejoin="round" />
                        ) : part.role === "seriesFill" ? (
                          <path key={i} d={part.d} fill={part.color} fillOpacity={SERIES_FILL_OPACITY} stroke="none" />
                        ) : part.role === "annotation" ? (
                          // Filled for the marker glyphs AND stroked so a leader line (a zero-area
                          // path that would fill to nothing) still draws - matching the Canvas2D
                          // export's own annotation branch exactly.
                          <path key={i} d={part.d} fill={part.color} stroke={part.color} strokeWidth={1} strokeLinecap="round" />
                        ) : part.role === "axis" ? (
                          <path key={i} d={part.d} fill="none" stroke={part.color ?? "#9ca3af"} strokeOpacity={part.opacity} strokeWidth={part.width ?? 1} strokeLinecap="square" />
                        ) : part.role === "grid" ? (
                          <path key={i} d={part.d} fill="none" stroke={part.color ?? "#e5e7eb"} strokeOpacity={part.opacity} strokeWidth={0.75} />
                        ) : (
                          <path key={i} d={part.d} fill="none" stroke={node.strokeColor} strokeWidth={Math.max(1, node.strokeWidth)} strokeDasharray={nodeStrokeDash} strokeOpacity={nodeStrokeOpacity} strokeLinecap="round" strokeLinejoin="round" />
                        )
                      )}
                      {outline.labels?.map((label, i) => (
                        <ChartLabelText key={i} label={label} node={node} />
                      ))}
                    </g>
                    {outline.overlayLabels?.map((label, i) => (
                      <ChartLabelText key={`t${i}`} label={label} node={node} />
                    ))}
                  </svg>
                ) : null}

                {/* Manual point-plotting handles for a selected, unlocked "graph" node (see
                    WhiteboardNode.graphPoints' own doc comment) - a transparent rect over just the
                    plot area (not the full node box, so the margin around it stays reachable for the
                    node's own ordinary double-click-to-edit-text below) double-clicks to add a point,
                    and each existing point gets its own small draggable/double-click-to-remove dot. */}
                {node.shapeType === "graph" &&
                  selected &&
                  !node.locked &&
                  (() => {
                    // annotationCoordinateMapper rather than graphCoordinateMapper directly: for a
                    // "graph" it resolves the identical axis window (resolveGraphAxisRange), but it
                    // ALSO accounts for the margins any axis/chart titles reserve - without which
                    // every handle here would sit offset from the curve by exactly those margins the
                    // moment a title was set.
                    const { padX, padY, plotW, plotH, mapX, mapY, offsetX, offsetY } = annotationCoordinateMapper(
                      node.shapeType,
                      node.width,
                      node.height,
                      outlineOptionsFor(node)
                    );
                    const points = node.graphPoints ?? [];
                    return (
                      <svg
                        width="100%"
                        height="100%"
                        viewBox={`0 0 ${node.width} ${node.height}`}
                        preserveAspectRatio="none"
                        // Sibling of the body svg above (both mount as separate children of this
                        // node's own already-`position: absolute` div), not the only child - without
                        // its own `position: absolute` this one would lay out in normal document FLOW
                        // instead of overlaying the body, pushed below it and offset by whatever else
                        // is in between (exactly what happened here before this was added: every
                        // point handle rendered well outside the node's own visible box).
                        style={{ position: "absolute", inset: 0, overflow: "visible" }}
                      >
                        <g transform={`translate(${offsetX},${offsetY})`}>
                          <rect
                            x={padX}
                            y={padY}
                            width={plotW}
                            height={plotH}
                            fill="transparent"
                            style={{ pointerEvents: "all", cursor: "copy" }}
                            onDoubleClick={(e) => addGraphPoint(node, e)}
                          />
                          {points.map((p, i) => (
                            <circle
                              key={i}
                              cx={mapX(p.x)}
                              cy={mapY(p.y)}
                              r={5.5 / zoom}
                              fill="#2563eb"
                              stroke="#ffffff"
                              strokeWidth={1.5 / zoom}
                              style={{ pointerEvents: "all", cursor: "grab" }}
                              onPointerDown={(e) => beginGraphPointDrag(node, i, e)}
                              onDoubleClick={(e) => removeGraphPoint(node, i, e)}
                            />
                          ))}
                        </g>
                      </svg>
                    );
                  })()}

                {/* Crop overlay for an image node in crop mode (double-click to enter, Escape or a
                    click elsewhere to leave). The body behind this is showing the FULL source; this
                    dims everything outside the kept rectangle and puts a drag handle on each of its
                    four edges. */}
                {node.shapeType === "image" &&
                  croppingNodeId === node.id &&
                  !node.locked &&
                  (() => {
                    const c = resolveImageCrop(node);
                    const left = c.x * node.width;
                    const top = c.y * node.height;
                    const w = c.w * node.width;
                    const h = c.h * node.height;
                    const grip = 9 / zoom;
                    // Corners are listed AFTER the sides so they paint (and hit-test) on top where the
                    // two overlap - dragging a corner is the more specific intent.
                    const handles: { handle: CropHandle; x: number; y: number; width: number; height: number; cursor: string }[] = [
                      { handle: "left", x: left - grip / 2, y: top, width: grip, height: h, cursor: "ew-resize" },
                      { handle: "right", x: left + w - grip / 2, y: top, width: grip, height: h, cursor: "ew-resize" },
                      { handle: "top", x: left, y: top - grip / 2, width: w, height: grip, cursor: "ns-resize" },
                      { handle: "bottom", x: left, y: top + h - grip / 2, width: w, height: grip, cursor: "ns-resize" },
                      { handle: "nw", x: left - grip, y: top - grip, width: grip * 2, height: grip * 2, cursor: "nwse-resize" },
                      { handle: "ne", x: left + w - grip, y: top - grip, width: grip * 2, height: grip * 2, cursor: "nesw-resize" },
                      { handle: "sw", x: left - grip, y: top + h - grip, width: grip * 2, height: grip * 2, cursor: "nesw-resize" },
                      { handle: "se", x: left + w - grip, y: top + h - grip, width: grip * 2, height: grip * 2, cursor: "nwse-resize" },
                    ];
                    const corners: [number, number][] = [
                      [left, top],
                      [left + w, top],
                      [left, top + h],
                      [left + w, top + h],
                    ];
                    return (
                      <svg
                        width="100%"
                        height="100%"
                        viewBox={`0 0 ${node.width} ${node.height}`}
                        preserveAspectRatio="none"
                        style={{ position: "absolute", inset: 0, overflow: "visible" }}
                      >
                        {/* The dimmed region is the whole box minus the kept rect - drawn as one path
                            with an inner subpath wound the opposite way so the even-odd rule punches
                            the keeper out, rather than as four separate edge rectangles. */}
                        <path
                          d={`M0,0 H${node.width} V${node.height} H0 Z M${left},${top} V${top + h} H${left + w} V${top} Z`}
                          fill="rgba(17,24,39,0.55)"
                          fillRule="evenodd"
                          style={{ pointerEvents: "none" }}
                        />
                        {/* Dragging anywhere inside the kept region pans the crop without resizing
                            it. Listed before the edge/corner grips so those win where they overlap. */}
                        <rect
                          x={left}
                          y={top}
                          width={w}
                          height={h}
                          fill="transparent"
                          style={{ pointerEvents: "all", cursor: "move" }}
                          onPointerDown={(e) => beginImageCropDrag(node, "inside", e)}
                        />
                        <rect x={left} y={top} width={w} height={h} fill="none" stroke="#ffffff" strokeWidth={1.5 / zoom} style={{ pointerEvents: "none" }} />
                        {/* Rule-of-thirds guides, the standard crop-tool framing aid. */}
                        {[1, 2].map((i) => (
                          <React.Fragment key={`g${i}`}>
                            <line x1={left + (w * i) / 3} y1={top} x2={left + (w * i) / 3} y2={top + h} stroke="rgba(255,255,255,0.4)" strokeWidth={1 / zoom} style={{ pointerEvents: "none" }} />
                            <line x1={left} y1={top + (h * i) / 3} x2={left + w} y2={top + (h * i) / 3} stroke="rgba(255,255,255,0.4)" strokeWidth={1 / zoom} style={{ pointerEvents: "none" }} />
                          </React.Fragment>
                        ))}
                        {handles.map((handle) => (
                          <rect
                            key={handle.handle}
                            x={handle.x}
                            y={handle.y}
                            width={Math.max(handle.width, grip)}
                            height={Math.max(handle.height, grip)}
                            fill="transparent"
                            style={{ pointerEvents: "all", cursor: handle.cursor }}
                            onPointerDown={(e) => beginImageCropDrag(node, handle.handle, e)}
                          />
                        ))}
                        {/* Visible corner marks - the grips themselves are transparent hit areas, so
                            without these there is nothing showing the corners can be grabbed. */}
                        {corners.map(([cx, cy], i) => (
                          <rect
                            key={`c${i}`}
                            x={cx - grip / 2}
                            y={cy - grip / 2}
                            width={grip}
                            height={grip}
                            fill="#ffffff"
                            stroke="#111827"
                            strokeWidth={1 / zoom}
                            style={{ pointerEvents: "none" }}
                          />
                        ))}
                      </svg>
                    );
                  })()}

                {/* Draggable handles for a selected, unlocked chart's data-space annotations (see
                    WhiteboardNode.chartAnnotations) - drag to move the callout to a different data
                    coordinate, double-click to delete it. Rendered as a hollow ring around wherever
                    the annotation's own marker already draws, so the handle reads as "grab this
                    callout" without hiding the marker it belongs to. */}
                {CHART_ANNOTATION_SHAPES.has(node.shapeType) &&
                  selected &&
                  !node.locked &&
                  (node.chartAnnotations?.length ?? 0) > 0 &&
                  (() => {
                    const mapper = annotationCoordinateMapper(node.shapeType, node.width, node.height, outlineOptionsFor(node));
                    return (
                      <svg
                        width="100%"
                        height="100%"
                        viewBox={`0 0 ${node.width} ${node.height}`}
                        preserveAspectRatio="none"
                        style={{ position: "absolute", inset: 0, overflow: "visible" }}
                      >
                        {/* Shifted by the title margins for the same reason the outline's own parts
                            are - see annotationCoordinateMapper's offsetX/offsetY doc comment. */}
                        <g transform={`translate(${mapper.offsetX},${mapper.offsetY})`}>
                          {(node.chartAnnotations ?? []).map((a, i) => (
                            <circle
                              key={i}
                              cx={mapper.mapX(a.x)}
                              cy={mapper.mapY(a.y)}
                              r={7 / zoom}
                              fill="transparent"
                              stroke="#2563eb"
                              strokeWidth={1.5 / zoom}
                              style={{ pointerEvents: "all", cursor: "grab" }}
                              onPointerDown={(e) => beginAnnotationDrag(node, i, e)}
                              onDoubleClick={(e) => removeAnnotation(node, i, e)}
                            />
                          ))}
                        </g>
                      </svg>
                    );
                  })()}

                {/* Draggable data handles for a selected, unlocked bar/line/scatter chart (see
                    beginChartDataDrag's own doc comment) - one small circle per WhiteboardNode.
                    chartData entry, at the exact spot chartColumnLayout already draws it. */}
                {(node.shapeType === "barChart" || node.shapeType === "lineChart" || node.shapeType === "scatterPlot") &&
                  selected &&
                  !node.locked &&
                  (() => {
                    const data = node.chartData ?? DEFAULT_CHART_DATA;
                    const { columnX, valueToY } = chartColumnLayout(node.width, node.height, data);
                    return (
                      // Same "needs its own position: absolute" reasoning as the graph-points overlay
                      // just above - this is also a sibling, not the sole child, of this node's div.
                      <svg width="100%" height="100%" viewBox={`0 0 ${node.width} ${node.height}`} preserveAspectRatio="none" style={{ position: "absolute", inset: 0, overflow: "visible" }}>
                        {data.map((v, i) => (
                          <circle
                            key={i}
                            cx={columnX(i)}
                            cy={valueToY(v)}
                            r={6 / zoom}
                            fill="#2563eb"
                            stroke="#ffffff"
                            strokeWidth={1.5 / zoom}
                            style={{ pointerEvents: "all", cursor: "ns-resize" }}
                            onPointerDown={(e) => beginChartDataDrag(node, i, e)}
                          >
                            <title>{`${v}`}</title>
                          </circle>
                        ))}
                      </svg>
                    );
                  })()}

                {/* Progress status overlay + clean top-right Done badge + resource badge */}
                {isTopic && topicProgress !== "pending" && (
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      borderRadius: node.cornerRadius,
                      backgroundColor:
                        topicProgress === "done"
                          ? "rgba(22, 163, 74, 0.14)"
                          : topicProgress === "in-progress"
                          ? "rgba(234, 179, 8, 0.18)"
                          : "rgba(156, 163, 175, 0.22)",
                      boxShadow: `inset 0 0 0 2px ${
                        topicProgress === "done"
                          ? "#16a34a"
                          : topicProgress === "in-progress"
                          ? "#eab308"
                          : "#9ca3af"
                      }`,
                    }}
                  />
                )}
                {topicProgress === "done" && node.mindmapShowDoneBadge !== false && (() => {
                  const badgeSize = Math.max(9, Math.min(15, 13 / zoom));
                  const offset = -badgeSize * 0.36;
                  const ringWidth = Math.max(1, Math.min(1.8, 1.5 / zoom));
                  return (
                    <div
                      title="Done"
                      className="absolute pointer-events-none flex items-center justify-center rounded-full"
                      style={{
                        top: offset,
                        right: offset,
                        width: badgeSize,
                        height: badgeSize,
                        background: "linear-gradient(135deg, #22c55e 0%, #16a34a 100%)",
                        boxShadow: `0 0 0 ${ringWidth}px #ffffff, 0 ${1.5 / zoom}px ${4 / zoom}px rgba(22, 163, 74, 0.35)`,
                        zIndex: 6,
                      }}
                    >
                      <svg
                        viewBox="0 0 16 16"
                        fill="none"
                        style={{ width: badgeSize * 0.62, height: badgeSize * 0.62 }}
                        aria-hidden="true"
                      >
                        <path
                          d="M3.4 8.35L6.55 11.45L12.6 4.75"
                          stroke="#ffffff"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </div>
                  );
                })()}
                {isTopic && topicResourceCount > 0 && (
                  <button
                    type="button"
                    title={`${topicResourceCount} linked resource${topicResourceCount > 1 ? "s" : ""} — click to open`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTopicDrawer?.(node.id);
                    }}
                    className="absolute flex items-center justify-center rounded-full bg-blue-600 text-white font-semibold shadow-sm hover:bg-blue-700"
                    style={{
                      pointerEvents: "auto",
                      top: -7 / zoom,
                      right:
                        topicProgress === "done" && node.mindmapShowDoneBadge !== false
                          ? Math.max(9, Math.min(15, 13 / zoom)) * 0.72 + 4 / zoom
                          : -7 / zoom,
                      minWidth: 16 / zoom,
                      height: 16 / zoom,
                      padding: `0 ${4 / zoom}px`,
                      fontSize: 9 / zoom,
                      lineHeight: 1,
                      zIndex: 5,
                    }}
                  >
                    {topicResourceCount}
                  </button>
                )}

                {/* Mind Map interactive Checklist & Links Group cards */}
                {(node.shapeType === "mindmapChecklist" || node.shapeType === "mindmapLinksGroup") && (
                  <div
                    className="absolute inset-0 p-2.5 flex flex-col gap-1 overflow-hidden"
                    style={{
                      color: node.fontColor,
                      fontFamily: node.fontFamily,
                      fontSize: node.fontSize,
                      pointerEvents: "auto",
                    }}
                  >
                    <div className="font-semibold truncate text-xs pb-0.5 border-b border-black/10">
                      {node.text || (node.shapeType === "mindmapChecklist" ? "Checklist" : "Resources")}
                    </div>
                    <div className="flex flex-col gap-1 overflow-y-auto flex-1 min-h-0">
                      {(node.mindmapItems ?? []).map((item) =>
                        node.shapeType === "mindmapChecklist" ? (
                          <label
                            key={item.id}
                            onPointerDown={(e) => e.stopPropagation()}
                            className="flex items-start gap-1.5 text-[12px] leading-snug cursor-pointer select-none"
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(item.checked)}
                              onChange={() => {
                                const nextItems = (node.mindmapItems ?? []).map((it) =>
                                  it.id === item.id ? { ...it, checked: !it.checked } : it
                                );
                                onEditNode(node, { ...node, mindmapItems: nextItems, updatedAt: Date.now() });
                              }}
                              className="mt-0.5 rounded accent-emerald-600 cursor-pointer shrink-0"
                            />
                            <span className={item.checked ? "line-through opacity-55" : ""}>{item.text}</span>
                          </label>
                        ) : (
                          <div key={item.id} className="flex items-center gap-1 text-[12px] leading-snug truncate">
                            <span className="text-blue-500 shrink-0">›</span>
                            {item.url ? (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noreferrer"
                                onPointerDown={(e) => e.stopPropagation()}
                                className="text-blue-600 hover:underline truncate"
                              >
                                {item.text || item.url}
                              </a>
                            ) : (
                              <span className="text-blue-600/80 truncate">{item.text}</span>
                            )}
                          </div>
                        )
                      )}
                    </div>
                  </div>
                )}

                {!isEditing && node.text && node.shapeType === "equation" && (
                  <div
                    className="absolute inset-0 flex px-2 overflow-visible pointer-events-none"
                    style={{
                      alignItems: node.verticalAlign === "top" ? "flex-start" : node.verticalAlign === "bottom" ? "flex-end" : "center",
                      justifyContent: node.textAlign === "left" ? "flex-start" : node.textAlign === "right" ? "flex-end" : "center",
                    }}
                  >
                    <EquationDisplay source={node.text} fontSize={node.fontSize} color={node.fontColor} />
                  </div>
                )}
                {!isEditing && (node.text || (node.textRuns && node.textRuns.length > 0)) && node.shapeType !== "equation" && node.shapeType !== "artboard" && node.shapeType !== "mindmapChecklist" && node.shapeType !== "mindmapLinksGroup" && (
                  <div
                    className={`absolute inset-0 flex whitespace-pre-wrap break-words ${node.shapeType === "text" ? "overflow-visible" : "overflow-hidden"}`}
                    style={{
                      paddingLeft: node.textPaddingX ?? 8,
                      paddingRight: node.textPaddingX ?? 8,
                      paddingTop: node.textPaddingY ?? (node.shapeType === "text" ? 6 : 0),
                      paddingBottom: node.textPaddingY ?? (node.shapeType === "text" ? 6 : 0),
                      alignItems: node.verticalAlign === "top" ? "flex-start" : node.verticalAlign === "bottom" ? "flex-end" : "center",
                      justifyContent: node.textAlign === "left" ? "flex-start" : node.textAlign === "right" ? "flex-end" : "center",
                      textAlign: node.textAlign,
                      color: node.fontColor,
                      fontFamily: node.fontFamily,
                      fontSize: node.fontSize,
                      lineHeight: node.lineHeight ?? (node.shapeType === "text" ? 1.38 : 1.28),
                      fontWeight: node.textRuns && node.textRuns.length > 0 ? "normal" : node.fontWeight,
                      fontStyle: node.textRuns && node.textRuns.length > 0 ? "normal" : node.fontStyle,
                      textDecoration: node.textRuns && node.textRuns.length > 0 ? "none" : node.textDecoration,
                      pointerEvents: "none",
                    }}
                  >
                    {node.textRuns && node.textRuns.length > 0 ? (
                      node.paragraphSpacing && node.paragraphSpacing > 0 ? (
                        <div className="w-full flex flex-col" style={{ gap: node.paragraphSpacing }}>
                          {(() => {
                            const paragraphs: WhiteboardTextRun[][] = [[]];
                            for (const run of node.textRuns) {
                              if (!run.mathLatex && run.text === "\n") {
                                paragraphs.push([]);
                              } else {
                                paragraphs[paragraphs.length - 1].push(run);
                              }
                            }
                            return paragraphs.map((pRuns, pi) => (
                              <div key={pi} className="w-full">
                                {pRuns.map((run, ri) =>
                                  run.mathLatex ? (
                                    <InlineMathRun
                                      key={ri}
                                      latex={run.mathLatex}
                                      fontSize={run.fontSize}
                                      color={run.color}
                                    />
                                  ) : (
                                    <span
                                      key={ri}
                                      style={{
                                        fontWeight: run.bold ? "bold" : "normal",
                                        fontStyle: run.italic ? "italic" : "normal",
                                        textDecoration: run.underline ? "underline" : "none",
                                        color: run.color,
                                        fontSize: run.fontSize,
                                        fontFamily: run.fontFamily,
                                      }}
                                    >
                                      {run.text}
                                    </span>
                                  )
                                )}
                              </div>
                            ));
                          })()}
                        </div>
                      ) : (
                        <span className="w-full">
                          {node.textRuns.map((run, ri) =>
                            run.mathLatex ? (
                              <InlineMathRun
                                key={ri}
                                latex={run.mathLatex}
                                fontSize={run.fontSize}
                                color={run.color}
                              />
                            ) : (
                              <span
                                key={ri}
                                style={{
                                  fontWeight: run.bold ? "bold" : "normal",
                                  fontStyle: run.italic ? "italic" : "normal",
                                  textDecoration: run.underline ? "underline" : "none",
                                  color: run.color,
                                  fontSize: run.fontSize,
                                  fontFamily: run.fontFamily,
                                }}
                              >
                                {run.text}
                              </span>
                            )
                          )}
                        </span>
                      )
                    ) : node.paragraphSpacing && node.paragraphSpacing > 0 && node.text.includes("\n") ? (
                      <div className="w-full flex flex-col" style={{ gap: node.paragraphSpacing }}>
                        {node.text.split("\n").map((para, pi) => (
                          <div key={pi} className="w-full">{para || "\u00A0"}</div>
                        ))}
                      </div>
                    ) : (
                      <span className="w-full">{node.text}</span>
                    )}
                  </div>
                )}
                {!isEditing && !node.text && (node.shapeType === "text" || node.shapeType === "equation") && (isHovered || selected) && (
                  <div className="absolute inset-0 flex items-center justify-center text-neutral-400 text-xs pointer-events-none">
                    {node.shapeType === "equation" ? "Double-click to type LaTeX" : "Double-click to type"}
                  </div>
                )}
              </div>

              {isEditing && (
                <div
                  ref={editorRef}
                  contentEditable
                  suppressContentEditableWarning
                  className={`absolute outline-none whitespace-pre-wrap break-words ${
                    node.shapeType === "text"
                      ? "top-0 left-0 px-2 py-1.5 overflow-visible rounded bg-white/75 dark:bg-neutral-900/75 ring-2 ring-blue-500/40"
                      : "inset-0 px-2 overflow-hidden flex"
                  }`}
                  style={{
                    ...(node.shapeType === "text"
                      ? { width: "100%", minHeight: "100%", height: "auto", lineHeight: 1.38 }
                      : {
                          alignItems: node.verticalAlign === "top" ? "flex-start" : node.verticalAlign === "bottom" ? "flex-end" : "center",
                          justifyContent: node.textAlign === "left" ? "flex-start" : node.textAlign === "right" ? "flex-end" : "center",
                          lineHeight: 1.28,
                        }),
                    textAlign: node.textAlign,
                    color: node.fontColor,
                    // Editing shows the raw LaTeX SOURCE, not typeset math - a monospace font here
                    // (regardless of the node's own fontFamily, which only applies once rendered)
                    // makes braces/backslashes/subscript carets easy to see and count while typing.
                    fontFamily: node.shapeType === "equation" ? "monospace" : node.fontFamily,
                    fontSize: node.fontSize,
                    fontWeight: node.fontWeight,
                    fontStyle: node.fontStyle,
                    textDecoration: node.textDecoration,
                    cursor: "text",
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onInput={(e) => {
                    if (node.shapeType !== "text") return;
                    const el = e.currentTarget;
                    const draft = el.innerText.replace(/\r\n/g, "\n");
                    const auto = computeAutoTextBoxSize(draft, node.fontSize, node.fontWeight, node.width, true, node.fontFamily);
                    const nextW = Math.max(node.width, auto.width);
                    const nextH = Math.max(node.height, auto.height, Math.ceil(el.scrollHeight));
                    const deltaW = nextW - node.width;
                    const nextX =
                      deltaW > 0
                        ? Math.round(
                            node.textAlign === "center"
                              ? node.x - deltaW / 2
                              : node.textAlign === "right"
                                ? node.x - deltaW
                                : node.x
                          )
                        : node.x;
                    setLiveTextBounds((prev) =>
                      prev && prev.id === node.id && prev.x === nextX && prev.width === nextW && prev.height === nextH
                        ? prev
                        : { id: node.id, x: nextX, width: nextW, height: nextH }
                    );
                  }}
                  onBlur={(e) => commitTextEdit(node, e.currentTarget.innerText)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    const mod = e.ctrlKey || e.metaKey;
                    if (mod && node.shapeType !== "equation") {
                      const k = e.key.toLowerCase();
                      if (k === "b") {
                        e.preventDefault();
                        onEditNode(node, { ...node, fontWeight: node.fontWeight === "bold" ? "normal" : "bold", updatedAt: Date.now() });
                        return;
                      }
                      if (k === "i") {
                        e.preventDefault();
                        onEditNode(node, { ...node, fontStyle: node.fontStyle === "italic" ? "normal" : "italic", updatedAt: Date.now() });
                        return;
                      }
                      if (k === "u") {
                        e.preventDefault();
                        onEditNode(node, { ...node, textDecoration: node.textDecoration === "underline" ? "none" : "underline", updatedAt: Date.now() });
                        return;
                      }
                      if (e.shiftKey && (e.key === ">" || e.key === ".")) {
                        e.preventDefault();
                        onEditNode(node, { ...node, fontSize: Math.min(200, node.fontSize + 2), updatedAt: Date.now() });
                        return;
                      }
                      if (e.shiftKey && (e.key === "<" || e.key === ",")) {
                        e.preventDefault();
                        onEditNode(node, { ...node, fontSize: Math.max(8, node.fontSize - 2), updatedAt: Date.now() });
                        return;
                      }
                    }
                    if (node.shapeType === "text") {
                      // In dedicated Text nodes, Enter inserts a natural newline; Ctrl+Enter or Escape commits!
                      if ((e.key === "Enter" && mod) || e.key === "Escape") {
                        e.preventDefault();
                        (e.currentTarget as HTMLDivElement).blur();
                      }
                    } else if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      (e.currentTarget as HTMLDivElement).blur();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      (e.currentTarget as HTMLDivElement).blur();
                    }
                  }}
                />
              )}

              {isConnectorTarget && <div className="absolute inset-0 rounded-md ring-2 ring-blue-400 ring-offset-1 pointer-events-none" />}

              {selected && !connectorArmed && (
                <div className="absolute pointer-events-none" style={{ inset: -3 / zoom, border: `${1.5 / zoom}px dashed #2563eb` }} />
              )}

              {/* Resize handles - shown (and draggable) at any rotation; beginResizeNode/the
                  "resize" pointer-move branch project the drag into the box's own rotated axes and
                  solve for the opposite corner staying fixed in world space (see cornerWorldPoint's
                  own doc comment). Cursor icons stay screen-axis-aligned regardless of rotation -
                  a cosmetic simplification, not a functional one. */}
              {selected && selectedNodeIds.size === 1 && !connectorArmed && !node.locked &&
                RESIZE_CORNERS.map((corner) => {
                  const size = HANDLE_SCREEN_SIZE / zoom;
                  const left = corner.includes("w") ? -size / 2 : boxW - size / 2;
                  const top = corner.includes("n") ? -size / 2 : boxH - size / 2;
                  return (
                    <div
                      key={corner}
                      onPointerDown={(e) => beginResizeNode(node, corner, e)}
                      className="absolute bg-white border border-blue-600"
                      style={{ left, top, width: size, height: size, cursor: corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize" }}
                    />
                  );
                })}

              {/* Move handle - "table" and "latticeGauge" are the shapeTypes whose selected-state
                  body intercepts every pointerdown over it (WhiteboardTable.tsx drills into cell
                  editing/range-select once selected - see that file's own top-of-file doc comment;
                  LatticeGaugeWidget.tsx's own viewport stops every pointer event for its own orbit/
                  pan/zoom gestures - see its own top-of-file doc comment), so once selected there is
                  no longer any place to click-drag the shape itself, and no gap to click through to
                  one stacked underneath it either. A dedicated handle above the TOP-LEFT corner
                  (top-right is the rotate handle's spot) hands that back: it's a plain child of this
                  node's own div, so a pointerdown here that does nothing but call beginMoveNode
                  behaves exactly like grabbing any other shape's body would.
                  "graph"'s own body doesn't intercept pointer events the way table/latticeGauge do -
                  a click on any blank area between its axis/grid lines already falls through to this
                  same beginMoveNode via the node div's own onPointerDown - but its curve/axis/grid
                  lines cover enough of a typical box that finding one of those blank gaps to grab can
                  be fiddly, especially once it's full of gridlines. Same handle, same reasoning, just
                  for convenience rather than necessity. */}
              {selected &&
                selectedNodeIds.size === 1 &&
                !connectorArmed &&
                !node.locked &&
                (node.shapeType === "table" || node.shapeType === "latticeGauge" || node.shapeType === "graph") && (
                  <div
                    onPointerDown={(e) => beginMoveNode(node, e, e.shiftKey)}
                    className="absolute rounded-full bg-white border border-blue-600 hover:bg-blue-600 text-blue-600 hover:text-white flex items-center justify-center shadow-sm"
                    style={{
                      left: -ROTATE_ICON_SCREEN_SIZE / zoom / 2,
                      top: -ROTATE_HANDLE_GAP / zoom - ROTATE_ICON_SCREEN_SIZE / zoom / 2,
                      width: ROTATE_ICON_SCREEN_SIZE / zoom,
                      height: ROTATE_ICON_SCREEN_SIZE / zoom,
                      cursor: "grab",
                    }}
                    title={node.shapeType === "table" ? "Drag to move this table" : node.shapeType === "latticeGauge" ? "Drag to move this lattice" : "Drag to move this graph"}
                  >
                    <TbArrowsMove size={ROTATE_ICON_SCREEN_SIZE * 0.7} style={{ width: "70%", height: "70%" }} />
                  </div>
                )}

              {/* Rotate handle - a small icon button above the shape's TOP-RIGHT corner (not
                  top-center, where it used to sit): centered horizontally, it collided with the
                  hover "quick connect" arrow (showQuickConnectArrows below) that occupies the exact
                  same top-center spot, each stealing the other's clicks. Rotating along with
                  everything else in this div since it's a plain child positioned relative to the
                  (possibly already-rotated) box. */}
              {selected && selectedNodeIds.size === 1 && !connectorArmed && !node.locked && (
                <div
                  onPointerDown={(e) => beginRotateNode(node, e)}
                  className="absolute rounded-full bg-white border border-blue-600 hover:bg-blue-600 text-blue-600 hover:text-white flex items-center justify-center shadow-sm"
                  style={{
                    left: node.width - ROTATE_ICON_SCREEN_SIZE / zoom / 2,
                    top: -ROTATE_HANDLE_GAP / zoom - ROTATE_ICON_SCREEN_SIZE / zoom / 2,
                    width: ROTATE_ICON_SCREEN_SIZE / zoom,
                    height: ROTATE_ICON_SCREEN_SIZE / zoom,
                    cursor: "grab",
                  }}
                  title="Drag to rotate (hold Shift to snap to 15°)"
                >
                  <TbRotateClockwise size={ROTATE_ICON_SCREEN_SIZE * 0.7} style={{ width: "70%", height: "70%" }} />
                </div>
              )}

              {/* Live angle readout while THIS node's rotate handle is actively being dragged -
                  reads interactionRef directly rather than needing its own state, since every
                  pointermove of the drag already triggers a re-render via setLiveNodes above.
                  Outer div is positioned in the node's own (pre-rotation) local space, same as the
                  handle above; the inner div counter-rotates by -node.rotation so the number
                  itself always reads upright regardless of how far the shape has turned. */}
              {selected && interactionRef.current?.mode === "rotate" && interactionRef.current.id === node.id && (
                <div
                  className="absolute pointer-events-none"
                  style={{
                    left: node.width - ROTATE_ICON_SCREEN_SIZE / zoom / 2,
                    top: -ROTATE_HANDLE_GAP / zoom - ROTATE_ICON_SCREEN_SIZE / zoom - 10 / zoom,
                    transform: "translate(-50%, -100%)",
                  }}
                >
                  <div
                    className="bg-neutral-900 text-white rounded shadow whitespace-nowrap"
                    style={{
                      transform: `rotate(${-(node.rotation ?? 0)}deg)`,
                      fontSize: 11 / zoom,
                      lineHeight: 1,
                      padding: `${4 / zoom}px ${6 / zoom}px`,
                      borderRadius: 4 / zoom,
                    }}
                  >
                    {Math.round(node.rotation ?? 0)}°
                  </div>
                </div>
              )}

              {showConnectionDots &&
                !connectorArmed &&
                ANCHOR_SIDES.map((side) => {
                  const p = resolveAnchorPoint(node, side, nodeCenter(node));
                  const size = CONNECTION_DOT_SCREEN_SIZE / zoom;
                  return (
                    <div
                      key={side}
                      onPointerDown={(e) => beginConnectorFromNode(node, side, e, false)}
                      className="absolute rounded-full bg-white border-2 border-blue-500 hover:bg-blue-500"
                      style={{ left: p.x - node.x - size / 2, top: p.y - node.y - size / 2, width: size, height: size, cursor: "crosshair" }}
                      title="Drag to connect"
                    />
                  );
                })}

              {/* Amplifier lead-TERMINAL handles - diagrams.net-style "grab the actual line" shape-
                  specific handles (see WhiteboardNode.ampInputTopLeadLength's own doc comment),
                  styled amber/diamond rather than the resize corners' plain white squares so they
                  read as "adjusts this shape's own geometry" rather than "resize the whole box".
                  Positioned at each lead's own FAR/dangling end via resolveAmplifierGeometry (the
                  SAME resolver amplifierOutlineParts itself uses, so a handle always sits exactly on
                  its own rendered wire - including the degenerate-guard scaling and the shared
                  bodyAttachX inset a shorter input lead's terminal needs) - the actual visible tip of
                  the wire, matching where a user would naturally reach to grab it. Dragging mostly
                  sideways lengthens/shortens (see the "ampLead" pointer-move branch's own "grow the
                  box" mechanism); dragging mostly up/down bends it instead - and all three are always
                  independent of one another, matching a real op-amp's +/- inputs being two unrelated
                  wires. Rendered AFTER (so on top of, in DOM stacking order) the generic connection
                  dots above - the "left" connection dot sits at the box's own left-edge midpoint,
                  which can land close enough to the top/bottom input terminals to otherwise steal
                  their clicks. */}
              {selected && selectedNodeIds.size === 1 && !connectorArmed && node.shapeType === "amplifier" && (() => {
                const size = HANDLE_SCREEN_SIZE / zoom;
                const geo = resolveAmplifierGeometry(node.width, node.height, {
                  topLeadLength: node.ampInputTopLeadLength,
                  bottomLeadLength: node.ampInputBottomLeadLength,
                  outputLeadLength: node.ampOutputLeadLength,
                  topLeadYOffset: node.ampInputTopLeadYOffset,
                  bottomLeadYOffset: node.ampInputBottomLeadYOffset,
                  outputLeadYOffset: node.ampOutputLeadYOffset,
                });
                const handleStyle = (x: number, y: number): React.CSSProperties => ({
                  left: x - size / 2,
                  top: y - size / 2,
                  width: size,
                  height: size,
                  transform: "rotate(45deg)",
                  cursor: "move",
                });
                const handleClass = "absolute border border-amber-600 bg-amber-400 hover:bg-amber-500";
                return (
                  <>
                    <div onPointerDown={(e) => beginAmpLeadDrag(node, "inputTop", e)} className={handleClass} style={handleStyle(geo.topTerminalX, geo.topTerminalY)} title="Drag to lengthen/shorten or bend this lead (independent of the other input lead)" />
                    <div onPointerDown={(e) => beginAmpLeadDrag(node, "inputBottom", e)} className={handleClass} style={handleStyle(geo.bottomTerminalX, geo.bottomTerminalY)} title="Drag to lengthen/shorten or bend this lead (independent of the other input lead)" />
                    <div onPointerDown={(e) => beginAmpLeadDrag(node, "output", e)} className={handleClass} style={handleStyle(node.width, geo.outputTerminalY)} title="Drag to lengthen/shorten or bend the output lead" />
                  </>
                );
              })()}

              {/* Artboard / Containment Frame floating title label above top-left corner */}
              {isArtboard && !isEditing && (
                <div
                  onPointerDown={(e) => {
                    if (armedShapeType || connectorArmed || laserArmed || eraserArmed) return;
                    beginMoveNode(node, e, e.shiftKey);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (!studyMode && !node.locked) setEditingNodeId(node.id);
                  }}
                  className="absolute left-0 flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-neutral-600 dark:text-neutral-300 bg-white/90 dark:bg-neutral-800/90 border border-gray-200 dark:border-neutral-700 shadow-sm truncate max-w-full"
                  style={{
                    top: -24 / zoom,
                    fontSize: 11 / zoom,
                    lineHeight: 1.2,
                    cursor: studyMode ? "default" : "grab",
                  }}
                  title="Drag header to move frame & all contained items · Double-click to rename"
                >
                  <span className="truncate">{node.text || "Frame"}</span>
                </div>
              )}

              {/* Mind Map branch collapse/expand pill (- / +N) */}
              {showCollapseToggle && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditNode(node, { ...node, mindmapCollapsed: !node.mindmapCollapsed, updatedAt: Date.now() });
                  }}
                  title={node.mindmapCollapsed ? `Expand ${collapsedCount} hidden branch item(s)` : "Collapse child branches"}
                  className={`absolute flex items-center justify-center rounded-full font-semibold shadow-sm border transition-colors ${
                    node.mindmapCollapsed
                      ? "bg-blue-600 text-white border-blue-700 hover:bg-blue-700"
                      : "bg-white text-neutral-600 border-gray-300 hover:bg-gray-100"
                  }`}
                  style={{
                    right: -10 / zoom,
                    bottom: -10 / zoom,
                    minWidth: 20 / zoom,
                    height: 20 / zoom,
                    padding: `0 ${5 / zoom}px`,
                    fontSize: 10 / zoom,
                    lineHeight: 1,
                  }}
                >
                  {node.mindmapCollapsed ? `+${collapsedCount}` : "−"}
                </button>
              )}

              {showQuickConnectArrows &&
                ANCHOR_SIDES.map((side) => {
                  const isFlowQuick = !isTopic && supportsFlowchartQuickCreate(node);
                  const size = 22 / zoom;
                  const margin = 14 / zoom;
                  const style: React.CSSProperties = { position: "absolute", width: size, height: size };
                  if (side === "top") {
                    style.left = node.width / 2 - size / 2;
                    style.top = -size - margin;
                  } else if (side === "bottom") {
                    style.left = node.width / 2 - size / 2;
                    style.top = node.height + margin;
                  } else if (side === "left") {
                    style.top = node.height / 2 - size / 2;
                    style.left = -size - margin;
                  } else {
                    style.top = node.height / 2 - size / 2;
                    style.left = node.width + margin;
                  }
                  const glyph =
                    isTopic || isFlowQuick ? "+" : side === "top" ? "↑" : side === "bottom" ? "↓" : side === "left" ? "←" : "→";
                  return (
                    <button
                      key={side}
                      type="button"
                      style={style}
                      className="rounded-full bg-white dark:bg-neutral-900 border border-neutral-300 dark:border-neutral-600 text-neutral-600 dark:text-neutral-200 hover:bg-blue-600 hover:text-white hover:border-blue-600 shadow-sm flex items-center justify-center leading-none transition-colors"
                      title={
                        isTopic
                          ? `Add connected branch (${side})`
                          : isFlowQuick
                          ? `Click to add connected shape (${side}) · Shift+Click to pick shape`
                          : "Click to pick a connected shape"
                      }
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isTopic) {
                          if (node.mindmapCollapsed) onEditNode(node, { ...node, mindmapCollapsed: false });
                          const built = buildMindmapBranch(node, side, page.nodes, crypto.randomUUID(), crypto.randomUUID());
                          onAddNodeWithEdge(built.node, built.edge);
                          onSelectionChange(new Set([built.node.id]), new Set());
                          setEditingNodeId(built.node.id);
                        } else if (isFlowQuick && !e.shiftKey) {
                          const built = buildFlowchartQuickCreate(node, side, page.nodes);
                          onAddNodeWithEdge(built.node, built.edge);
                          onSelectionChange(new Set([built.node.id]), new Set());
                          setEditingNodeId(built.node.id);
                        } else {
                          onQuickConnectArrowClick(node.id, side, { x: e.clientX, y: e.clientY });
                        }
                      }}
                    >
                      <span style={{ fontSize: 13 / zoom, fontWeight: 600 }}>{glyph}</span>
                    </button>
                  );
                })}
            </div>
          );
        })}

        {/* Shared arrowhead <defs> for all edges and freehand/vector shapes */}
        <svg style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "visible", pointerEvents: "none" }}>
          <defs>
            {markerCombos.map(({ type, color }) => (
              <marker key={markerId(type, color)} id={markerId(type, color)} markerWidth="10" markerHeight="10" refX={MARKER_REF[type]} refY="5" orient="auto" markerUnits="userSpaceOnUse">
                {markerContentFor(type, color)}
              </marker>
            ))}
          </defs>
        </svg>

        {/* Edges layer - each edge is rendered in its own positioned <svg> carrying its unified
            layerOrder zIndex, so edges and shapes can be freely interleaved via Bring to front /
            Send to back while defaulting to rendering above shapes when zIndex is unset. */}
        {renderedEdges.map((edge) => {
          const { source, target } = resolveEdgeEndpoints(edge, nodesById);
          const waypoints = liveWaypointsEdgeId === edge.id && liveWaypoints ? liveWaypoints : edge.waypoints ?? [];
          const cornerRadius = edge.cornerRadius ?? 0;
          const d = buildEdgePath(source, target, edge.routing, edge.curveBow ?? DEFAULT_CURVE_BOW, waypoints, cornerRadius);
          const selected = selectedEdgeIds.has(edge.id);
          const edgeShadowFilter = nodeDropShadowCSS(edge);
          const edgeOpacity = edge.opacity ?? 1;
          const strokeOpacity = edge.strokeOpacity ?? 1;
          const strokeCap = edge.strokeStyle === "dotted" ? "round" : edge.strokeCap ?? "butt";
          const labelPt = edge.label
            ? edgePointAtFraction(source, target, edge.routing, edge.curveBow ?? DEFAULT_CURVE_BOW, waypoints, edge.labelPosition ?? 0.5)
            : null;
          const labelFontSize = edge.labelFontSize ?? 13;
          const labelPadX = 6;
          const labelPadY = 3;
          const labelBoxW = edge.label ? Math.max(24, edge.label.length * labelFontSize * 0.6 + labelPadX * 2) : 0;
          const labelBoxH = labelFontSize + labelPadY * 2;
          return (
            <svg
              key={edge.id}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                overflow: "visible",
                pointerEvents: "none",
                zIndex: layerOrder.get(edge.id) ?? 0,
              }}
              width={1}
              height={1}
            >
              <g>
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={HIT_STROKE_SCREEN_WIDTH / zoom}
                  style={{ pointerEvents: "stroke", cursor: edge.locked ? "default" : "grab" }}
                  onPointerDown={(e) => {
                    // Same "let an armed tool's click through to the container" reasoning as the
                    // node div's own onPointerDown guard above - an edge's fat invisible hit-stroke
                    // is an easy, easy-to-hit-by-accident target for a click that was meant to
                    // place a new shape/text/stroke/line on top of it. laserArmed additionally means
                    // "just pointing, not editing" - clicks should do nothing at all while it's on.
                    if (armedShapeType || connectorArmed || laserArmed || eraserArmed) return;
                    // beginMoveEdge both selects this edge AND stages a "moveEdge" drag - a plain
                    // click (no real movement before pointerup) still ends up just selecting it, the
                    // same way a node's own beginMoveNode covers both click-to-select and drag-to-
                    // move with one gesture instead of two different handlers.
                    beginMoveEdge(edge, e);
                  }}
                  onDoubleClick={(e) => insertWaypointAtDoubleClick(edge, source, target, waypoints, e)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const nextEdgeIds = selectedEdgeIds.has(edge.id) ? selectedEdgeIds : new Set([edge.id]);
                    const nextNodeIds = selectedEdgeIds.has(edge.id) ? selectedNodeIds : new Set<string>();
                    onSelectionChange(nextNodeIds, nextEdgeIds);
                    onItemContextMenu(nextNodeIds, nextEdgeIds, { x: e.clientX, y: e.clientY });
                  }}
                />
                {selected && <path d={d} fill="none" stroke="#2563eb" strokeWidth={edge.strokeWidth + 5} strokeLinecap="round" opacity={0.35} style={{ pointerEvents: "none" }} />}
                <g style={{ opacity: edgeOpacity, filter: edgeShadowFilter, pointerEvents: "none" }}>
                  <path
                    d={d}
                    fill="none"
                    stroke={edge.strokeColor}
                    strokeWidth={edge.strokeWidth}
                    strokeOpacity={strokeOpacity}
                    strokeDasharray={dashArrayFor(edge.strokeStyle, edge.strokeWidth)}
                    strokeLinecap={strokeCap}
                    strokeLinejoin="round"
                    markerEnd={edge.endArrowType !== "none" ? `url(#${markerId(edge.endArrowType, edge.strokeColor)})` : undefined}
                    markerStart={edge.startArrowType !== "none" ? `url(#${markerId(edge.startArrowType, edge.strokeColor)})` : undefined}
                    style={{ pointerEvents: "none" }}
                  />
                  {edge.label && labelPt && (
                    <g style={{ pointerEvents: "none" }}>
                      {edge.labelShowBackground && (
                        <rect
                          x={labelPt.x - labelBoxW / 2}
                          y={labelPt.y - labelBoxH / 2}
                          width={labelBoxW}
                          height={labelBoxH}
                          rx={4}
                          ry={4}
                          fill={edge.labelBackgroundColor ?? "#ffffff"}
                          stroke="#e5e7eb"
                          strokeWidth={1 / zoom}
                        />
                      )}
                      <text
                        x={labelPt.x}
                        y={labelPt.y}
                        fontSize={labelFontSize / zoom}
                        fontWeight={edge.labelBold ? "bold" : "normal"}
                        fontStyle={edge.labelItalic ? "italic" : "normal"}
                        fill={edge.labelColor ?? "#374151"}
                        textAnchor="middle"
                        dominantBaseline="central"
                        style={{ pointerEvents: "none", paintOrder: "stroke" }}
                        stroke={edge.labelShowBackground ? undefined : "#f7f7f8"}
                        strokeWidth={edge.labelShowBackground ? undefined : 3 / zoom}
                      >
                        {edge.label}
                      </text>
                    </g>
                  )}
                </g>
                {selected && !edge.locked && (
                  <>
                    {/* No more "drag from a midpoint dot" affordance for inserting a new bend point
                        - see insertWaypointAtDoubleClick's own doc comment for why that competed
                        with dragging the edge's body. Double-click anywhere on the line itself
                        (the hit-stroke's own onDoubleClick above) does it instead. */}
                    {waypoints.map((wp, i) => (
                      <circle
                        key={`wp-${i}`}
                        cx={wp.x}
                        cy={wp.y}
                        r={5.5 / zoom}
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth={1.5 / zoom}
                        style={{ pointerEvents: "auto", cursor: "grab" }}
                        onPointerDown={(e) => beginWaypointDrag(edge, i, e)}
                        onDoubleClick={(e) => removeWaypoint(edge, i, e)}
                      />
                    ))}
                    <circle cx={source.x} cy={source.y} r={6 / zoom} fill="#ffffff" stroke="#2563eb" strokeWidth={2 / zoom} style={{ pointerEvents: "auto", cursor: "grab" }} onPointerDown={(e) => beginConnectorReattach(edge, "source", e)} />
                    <circle cx={target.x} cy={target.y} r={6 / zoom} fill="#ffffff" stroke="#2563eb" strokeWidth={2 / zoom} style={{ pointerEvents: "auto", cursor: "grab" }} onPointerDown={(e) => beginConnectorReattach(edge, "target", e)} />
                  </>
                )}
              </g>
            </svg>
          );
        })}

        {/* Live connector / freehand drag preview layer - always sits above all nodes and edges */}
        {(connectorPreview || (freehandPreview && freehandPreview.length > 1)) && (
          <svg style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none", zIndex: nodes.length + edges.length + 10 }} width={1} height={1}>
            {connectorPreview && (
              <path
                d={buildEdgePath(connectorPreview.from, connectorPreview.to, previewEdgeStyle.routing, connectorPreviewBow, [], previewEdgeStyle.cornerRadius)}
                fill="none"
                stroke={previewEdgeStyle.strokeColor}
                strokeWidth={previewEdgeStyle.strokeWidth / zoom}
                strokeDasharray={dashArrayFor(previewEdgeStyle.strokeStyle, previewEdgeStyle.strokeWidth) ?? `${6 / zoom},${4 / zoom}`}
                strokeLinecap="round"
                strokeLinejoin="round"
                markerEnd={previewEdgeStyle.endArrowType !== "none" ? `url(#${markerId(previewEdgeStyle.endArrowType, previewEdgeStyle.strokeColor)})` : undefined}
                markerStart={previewEdgeStyle.startArrowType !== "none" ? `url(#${markerId(previewEdgeStyle.startArrowType, previewEdgeStyle.strokeColor)})` : undefined}
                style={{ pointerEvents: "none" }}
              />
            )}
            {freehandPreview && freehandPreview.length > 1 && (
              <path
                d={buildTaperedFreehandPathD(freehandPreview, penWidth, penHighlighter)}
                fill={penColor}
                fillOpacity={penHighlighter ? 0.42 : 1}
                style={{ pointerEvents: "none", mixBlendMode: penHighlighter ? "multiply" : undefined }}
              />
            )}
          </svg>
        )}

        {marqueeRect && (
          <div
            className="absolute border border-blue-500 bg-blue-500/10 pointer-events-none"
            style={{ left: marqueeRect.x, top: marqueeRect.y, width: marqueeRect.width, height: marqueeRect.height, zIndex: nodes.length + edges.length + 20 }}
          />
        )}

        {/* Dynamic smart alignment & equal-spacing guides */}
        {(alignmentGuides.length > 0 || smartSpacings.length > 0) && (
          <svg
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              overflow: "visible",
              pointerEvents: "none",
              zIndex: nodes.length + edges.length + 25,
            }}
            width={1}
            height={1}
          >
            {alignmentGuides.map((guide) => (
              <line
                key={guide.id}
                x1={guide.type === "x" ? guide.pos : guide.from}
                y1={guide.type === "x" ? guide.from : guide.pos}
                x2={guide.type === "x" ? guide.pos : guide.to}
                y2={guide.type === "x" ? guide.to : guide.pos}
                stroke={guide.kind === "object" ? "#ec4899" : "#0284c7"}
                strokeWidth={(guide.kind === "object" ? 1.25 : 1.5) / zoom}
                strokeDasharray={guide.kind === "object" ? `${5 / zoom},${3 / zoom}` : `${4 / zoom},${3 / zoom}`}
              />
            ))}
            {smartSpacings.map((sp, i) => {
              const mx = (sp.x1 + sp.x2) / 2;
              const my = (sp.y1 + sp.y2) / 2;
              const cap = 4 / zoom;
              const pillW = 34 / zoom;
              const pillH = 16 / zoom;
              return (
                <g key={`sp-${sp.axis}-${i}`}>
                  <line x1={sp.x1} y1={sp.y1} x2={sp.x2} y2={sp.y2} stroke="#ec4899" strokeWidth={1.25 / zoom} />
                  {sp.axis === "x" ? (
                    <>
                      <line x1={sp.x1} y1={sp.y1 - cap} x2={sp.x1} y2={sp.y1 + cap} stroke="#ec4899" strokeWidth={1.25 / zoom} />
                      <line x1={sp.x2} y1={sp.y2 - cap} x2={sp.x2} y2={sp.y2 + cap} stroke="#ec4899" strokeWidth={1.25 / zoom} />
                    </>
                  ) : (
                    <>
                      <line x1={sp.x1 - cap} y1={sp.y1} x2={sp.x1 + cap} y2={sp.y1} stroke="#ec4899" strokeWidth={1.25 / zoom} />
                      <line x1={sp.x2 - cap} y1={sp.y2} x2={sp.x2 + cap} y2={sp.y2} stroke="#ec4899" strokeWidth={1.25 / zoom} />
                    </>
                  )}
                  <rect
                    x={mx - pillW / 2}
                    y={my - pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={pillH / 2}
                    fill="#ec4899"
                  />
                  <text
                    x={mx}
                    y={my}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill="#ffffff"
                    fontSize={9.5 / zoom}
                    fontWeight={600}
                    fontFamily="system-ui, sans-serif"
                  >
                    {sp.gap}px
                  </text>
                </g>
              );
            })}
          </svg>
        )}

        {/* Swipe Eraser circular cursor preview */}
        {eraserArmed && eraserCursor && (
          <svg
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              overflow: "visible",
              pointerEvents: "none",
              zIndex: nodes.length + edges.length + 28,
            }}
            width={1}
            height={1}
          >
            <circle
              cx={eraserCursor.x}
              cy={eraserCursor.y}
              r={Math.max(8, 14 / zoom)}
              fill={erasingIds.size > 0 ? "rgba(239, 68, 68, 0.18)" : "rgba(15, 23, 42, 0.08)"}
              stroke={erasingIds.size > 0 ? "#ef4444" : "#475569"}
              strokeWidth={1.5 / zoom}
            />
          </svg>
        )}

        {/* Laser pointer - rendered last so it always sits above every shape/edge/UI-chrome layer
            above, matching a real presentation pointer. Sizes divide by zoom (UI-chrome convention -
            see this file's own top comment) so the dot stays a constant screen size regardless of
            canvas zoom, and never gets saved anywhere - see laserArmed's doc comment on the props. */}
        {laserArmed &&
          (laserTrail.length > 0 || remoteLaserHead !== null) &&
          (() => {
            const now = performance.now();
            const head = remoteLaserHead ?? laserTrail[laserTrail.length - 1];
            return (
              <svg style={{ position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none", zIndex: nodes.length + edges.length + 30 }} width={1} height={1}>
                <circle cx={head.x} cy={head.y} r={16 / zoom} fill="#ef4444" opacity={0.18} />
                <circle cx={head.x} cy={head.y} r={9 / zoom} fill="#ef4444" opacity={0.35} />
                {/* Connected segments between CONSECUTIVE points, not a dot per point - a dot per
                    point leaves visible gaps whenever two points end up more than a dot-radius
                    apart (exactly the "broken"/dotted look), where a stroked line between them
                    always reads as one continuous tapering trail regardless of point spacing. */}
                {laserTrail.length > 1 && (
                  <g fill="none" stroke="#ef4444" strokeLinecap="round">
                    {laserTrail.slice(1).map((p, i) => {
                      const prev = laserTrail[i];
                      const lifeFrac = Math.max(0, 1 - (now - p.t) / LASER_FADE_MS);
                      return <line key={i} x1={prev.x} y1={prev.y} x2={p.x} y2={p.y} strokeWidth={(1.5 + 3 * lifeFrac) / zoom} opacity={lifeFrac * 0.6} />;
                    })}
                  </g>
                )}
                <circle cx={head.x} cy={head.y} r={4 / zoom} fill="#ef4444" />
              </svg>
            );
          })()}
      </div>
      {/* Spotlight presentation overlay - rendered in viewport coordinates over the canvas so
          the vignette covers 100% of the visible screen at any zoom/pan with a luminous beam. */}
      {spotlightArmed &&
        (remoteSpotlightHead || mouseSpotlightHead) &&
        (() => {
          const beam = remoteSpotlightHead ?? mouseSpotlightHead!;
          const sx = beam.x * zoom + pan.x;
          const sy = beam.y * zoom + pan.y;
          const outerR = 128;
          const ringR = 110;
          return (
            <svg
              style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 60 }}
            >
              <defs>
                <radialGradient id="wb-spotlight-hole" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="black" stopOpacity="1" />
                  <stop offset="80%" stopColor="black" stopOpacity="1" />
                  <stop offset="100%" stopColor="black" stopOpacity="0" />
                </radialGradient>
                <mask id="wb-spotlight-mask">
                  <rect x="0" y="0" width="100%" height="100%" fill="white" />
                  <circle cx={sx} cy={sy} r={outerR} fill="url(#wb-spotlight-hole)" />
                </mask>
              </defs>
              <rect x="0" y="0" width="100%" height="100%" fill="rgba(2, 6, 23, 0.62)" mask="url(#wb-spotlight-mask)" />
              <circle cx={sx} cy={sy} r={ringR} fill="none" stroke="rgba(255, 255, 255, 0.52)" strokeWidth={2} />
            </svg>
          );
        })()}
    </div>
  );
});

WhiteboardCanvas.displayName = "WhiteboardCanvas";

export default WhiteboardCanvas;
