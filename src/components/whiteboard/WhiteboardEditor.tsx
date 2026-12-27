// components/whiteboard/WhiteboardEditor.tsx
//
// Top-level Whiteboard editing surface - the Whiteboard feature's counterpart to BoardEditor.tsx.
// Owns the useWhiteboardStore instance, selection state, and view state (zoom/pan - Board has no
// pan since its canvas is a fixed-size buffer, but an infinite diagramming canvas needs one); wires
// the toolbar, the page tab strip, WhiteboardCanvas, and WhiteboardStylePanel together, and runs
// the two IO actions that aren't part of the store's own load/edit/autosave lifecycle: exporting a
// flattened PNG of the current page and saving the home-grid thumbnail on the way back out.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
// Global (loaded once for the whole whiteboard feature, not per-node) - the math glyph fonts/spacing
// rules "equation" nodes need, in both WhiteboardCanvas.tsx's live KaTeX rendering and
// whiteboardHandlers.ts's PNG-export rasterization (which relies on this already being loaded in the
// document by the time it runs - see paintEquation's own doc comment).
import "katex/dist/katex.min.css";
import "./whiteboardFonts.css";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { useBrandKit } from "../../hooks/useBrandKit";
import { brandFontToWhiteboardStack, contrastTextForHex, isLightHex } from "../../utils/brandKit";
import {
  IoAdd,
  IoAlbumsOutline,
  IoArrowBack,
  IoArrowRedo,
  IoArrowUndo,
  IoBookOutline,
  IoBrushOutline,
  IoCheckmark,
  IoChevronBack,
  IoChevronDown,
  IoChevronForward,
  IoCodeSlashOutline,
  IoCopyOutline,
  IoDownloadOutline,
  IoCropOutline,
  IoImageOutline,
  IoLayersOutline,
  IoListOutline,
  IoLockClosedOutline,
  IoLockOpenOutline,
  IoPlayOutline,
  IoReaderOutline,
  IoRefreshOutline,
  IoSearchOutline,
  IoSettingsOutline,
  IoSparklesOutline,
  IoSwapHorizontalOutline,
  IoPencilOutline,
  IoTerminalOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { TbScissors, TbSitemap } from "react-icons/tb";
import useWhiteboardStore from "../../hooks/useWhiteboardStore";
import {
  ArrowheadType,
  createDefaultWhiteboardNode,
  createImageWhiteboardNode,
  hasImageCrop,
  isArtboardNode,
  isMindmapNode,
  LINE_ONLY_SHAPES,
  WhiteboardAnchorSide,
  WhiteboardEdge,
  WhiteboardGridStyle,
  WhiteboardNode,
  WhiteboardPage,
  WhiteboardShapeType,
} from "../../utils/whiteboardTypes";
import { resolveCanvasTheme, WHITEBOARD_CANVAS_THEMES } from "../../utils/whiteboardThemes";
import { StickerIcon } from "../../utils/stickerIcons";
import { canvasesToMultiPagePdfBytes, canvasToPdfBytes, canvasToPngBytes } from "../../handlers/pdfExportHandlers";
import {
  buildFolderGeometry,
  computeContentBounds,
  LayerReorderAction,
  renderWhiteboardToCanvas,
  reorderPageItems,
  reorderPageItemsByDrag,
  resolveEdgeEndpoints,
  shadeHexColor,
  shapeOutlineFor,
  CYLINDER_CAP_RATIO,
  SERIES_FILL_OPACITY,
} from "../../handlers/whiteboardHandlers";
import {
  autoLayoutMindmap,
  buildMindmapBranch,
  buildMindmapInsertedParent,
  buildMindmapSibling,
  computeMindmapProgressStats,
  exportMindmapToOutlineMarkdown,
  findMindmapRoot,
  findMindmapRootId,
  getCollapsedState,
  getMindmapSubtree,
  inferMindmapChildSide,
  MindmapLayoutMode,
  recolorMindmapBranch,
  reorderMindmapSibling,
  setAllMindmapCollapsed,
} from "../../handlers/whiteboardMindmapHandlers";
import { isMindmapTopicNode } from "../../utils/whiteboardTypes";
import type { MindmapColorKey } from "../../utils/mindmapTypes";
import * as Y from "yjs";
import { getSchema } from "@tiptap/core";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import { prosemirrorToYDoc } from "y-prosemirror";
import { markdownToHtml } from "../../utils/docFileImport";
import { getDocContentExtensions } from "../../utils/docSchemaExtensions";
import { openBriefcastDoc } from "../../utils/videoToDoc";
import {
  animateWhiteboardInVideoStudio,
  type AnimateWhiteboardInVideoPayload,
  createDesignFromImagePath,
  openBriefcastBoard,
  sendImageToVideoStudio,
} from "../../utils/studioBridges";
import {
  AlignMode,
  alignNodes,
  applyStyleSnapshot,
  arrangeArtboardFrames,
  DistributeAxis,
  distributeNodes,
  extractStyleSnapshot,
  FrameArrangeAction,
  getOrderedArtboards,
  MatchSizeDimension,
  matchNodeSize,
  searchWhiteboardDocument,
  tidyUpNodes,
  WhiteboardSearchMatch,
  WhiteboardStyleSnapshot,
} from "../../handlers/whiteboardProHandlers";
import { buildTemplatePageContent, WHITEBOARD_TEMPLATES, WhiteboardTemplateId } from "../../utils/whiteboardTemplates";
import {
  importImageFromBlob,
  importImageFromPath,
  measureImage,
  parseImageDimensionsFromBytes,
  saveWhiteboardImageBytes,
  whiteboardAssetPath,
  whiteboardAssetUrl,
} from "../../utils/whiteboardImageCache";
import { isTypingInField, measureTextBlock, readPastePayload, writeInternalMarker } from "../../utils/canvasClipboard";
import { removeImageBackground } from "../../utils/backgroundRemoval";
import WhiteboardCanvas, { WhiteboardCanvasHandle } from "./WhiteboardCanvas";
import WhiteboardStylePanel from "./WhiteboardStylePanel";
import WhiteboardLayerPanel from "./WhiteboardLayerPanel";
import WhiteboardAnimationPanel from "./WhiteboardAnimationPanel";
import WhiteboardAlignToolbar from "./WhiteboardAlignToolbar";
import WhiteboardTextToolbar from "./WhiteboardTextToolbar";
import WhiteboardMinimap from "./WhiteboardMinimap";
import WhiteboardSearchBar from "./WhiteboardSearchBar";
import WhiteboardTopicDrawer from "./WhiteboardTopicDrawer";
import WhiteboardPresentationBar from "./WhiteboardPresentationBar";
import WhiteboardSlideshowSettingsModal, {
  loadSlideshowSettings,
  saveSlideshowSettings,
  type SlideshowSettings,
} from "./WhiteboardSlideshowSettingsModal";
import WhiteboardMindmapBar from "./WhiteboardMindmapBar";
import WhiteboardCommandPalette, { WhiteboardCommandItem } from "./WhiteboardCommandPalette";
import WhiteboardImportModal, { WhiteboardImportTabId } from "./WhiteboardImportModal";
import WhiteboardShortcutsModal from "./WhiteboardShortcutsModal";
import WhiteboardToolRail from "./WhiteboardToolRail";
import WhiteboardFloatingBar from "./WhiteboardFloatingBar";
import WhiteboardRulers, {
  hasAnyRulerEnabled,
  loadWhiteboardRulerConfig,
  RULER_THICKNESS,
  saveWhiteboardRulerConfig,
  WhiteboardRulerConfig,
  WhiteboardRulerUnit,
} from "./WhiteboardRulers";
import WhiteboardViewPill from "./WhiteboardViewPill";
import WhiteboardEmptyState from "./WhiteboardEmptyState";
import { WhiteboardSlidesViewMode, WhiteboardSlideThumbnails } from "./WhiteboardSlideThumbnails";
import { exportWhiteboardToSvg, switchNodesShapeType } from "../../handlers/whiteboardInterchangeHandlers";
import {
  buildSlideTransitionKeyframes,
  getSlideMaxBuildStep,
} from "../../handlers/whiteboardPresentationAnimations";
import { exportWhiteboardToPptx } from "../../handlers/whiteboardPptxExport";
import {
  importPdfSlides,
  importPptxSlides,
  layoutImportedSlides,
  SlideImageSaver,
} from "../../handlers/whiteboardSlidesImport";
import LinksControl from "../links/LinksControl";
import { useItemLinks } from "../../contexts/ItemLinksContext";
import { useWhiteboardPresentationRecorder } from "../../hooks/useWhiteboardPresentationRecorder";
import { broadcastToPhones, onPhoneRemote } from "../../services/phoneTransfer";
import { computePresentSlideBounds, findSlideFreehandInkNodes, mapNormalizedRemotePoint } from "../../utils/whiteboardRemoteMapping";

const THUMBNAIL_MAX_DIMENSION = 480;

// Private OS-clipboard type written on Ctrl+C of shapes - see canvasClipboard.ts.
const WHITEBOARD_CLIPBOARD_MARKER = "application/x-briefcast-whiteboard";
// A pasted paragraph wraps at this width instead of producing one enormously wide text node.
const TEXT_PASTE_MAX_WIDTH = 480;
const TEXT_PASTE_PAD = 8;

// PNG for slides/chat, PDF for printing/sharing, SVG for crisp resolution-independent vectors.
type WhiteboardExportFormat = "png" | "pdf" | "svg";

interface WhiteboardEditorProps {
  whiteboardId: string;
  onBack: () => void;
  onPresentingChange?: (presenting: boolean, wantFullscreen: boolean) => void;
  onAnimateInVideoStudio?: (payload: AnimateWhiteboardInVideoPayload) => Promise<void> | void;
}

interface ShapePreset {
  type: WhiteboardShapeType;
  label: string;
  overrides?: Partial<WhiteboardNode>;
}

// One tile per palette entry - shown in the toolbar's "Shapes" popover, grouped into labeled
// sections (SHAPE_PRESET_GROUPS below) rather than one long flat grid, now that the palette has
// grown past basic flowchart shapes. "Rounded Rectangle" is not its own shapeType (see
// whiteboardTypes.ts's WhiteboardNode.cornerRadius doc comment) - it's a plain rectangle with a
// nonzero cornerRadius override applied at creation time; "Pentagon"/"Octagon" are likewise just
// "polygon" at a different `sides`.
const BASIC_SHAPE_PRESETS: ShapePreset[] = [
  { type: "rectangle", label: "Rectangle" },
  { type: "rectangle", label: "Rounded", overrides: { cornerRadius: 16 } },
  { type: "ellipse", label: "Ellipse" },
  { type: "diamond", label: "Diamond" },
  { type: "triangle", label: "Triangle" },
  { type: "hexagon", label: "Hexagon" },
  { type: "polygon", label: "Pentagon", overrides: { sides: 5 } },
  { type: "polygon", label: "Octagon", overrides: { sides: 8 } },
  { type: "star", label: "Star" },
  { type: "parallelogram", label: "Parallelogram" },
  { type: "trapezoid", label: "Trapezoid" },
  { type: "cross", label: "Cross" },
  { type: "cylinder", label: "Cylinder" },
  { type: "cube", label: "Cube" },
  { type: "cloud", label: "Cloud" },
  { type: "document", label: "Document" },
  { type: "note", label: "Note" },
  { type: "callout", label: "Callout" },
  { type: "step", label: "Step" },
  // Rows/columns are adjustable afterward via the style panel's own Rows/Columns steppers (see
  // WhiteboardStylePanel.tsx's TableStructureFields) - same "one preset, tune it after placing"
  // treatment PHYSICS_3D_SHAPE_PRESETS already gives "latticeGauge", rather than cluttering this
  // palette with a tile per row/column combination.
  { type: "table", label: "Table" },
  // "+" reuses "cross" (already the exact same plus-sign silhouette) rather than a dedicated
  // shapeType - see whiteboardTypes.ts's own doc comment on why only the other three signs are new
  // shapeTypes.
  { type: "cross", label: "Plus (+)" },
  { type: "minusSign", label: "Minus (-)" },
  { type: "multiplySign", label: "Multiply (x)" },
  { type: "divideSign", label: "Divide" },
  { type: "equalsSign", label: "Equals (=)" },
  { type: "greaterThanSign", label: "Greater Than" },
  { type: "lessThanSign", label: "Less Than" },
  { type: "greaterEqualSign", label: "Greater or Equal" },
  { type: "lessEqualSign", label: "Less or Equal" },
];

const WAVE_SHAPE_PRESETS: ShapePreset[] = [
  { type: "wave", label: "Sine Wave", overrides: { waveStyle: "sine" } },
  { type: "wave", label: "Cosine Wave", overrides: { waveStyle: "cosine" } },
  { type: "wave", label: "Square Wave", overrides: { waveStyle: "square" } },
  { type: "wave", label: "Triangle Wave", overrides: { waveStyle: "triangle" } },
  { type: "wave", label: "Sawtooth Wave", overrides: { waveStyle: "sawtooth" } },
];

const SCIENCE_SHAPE_PRESETS: ShapePreset[] = [
  { type: "resistor", label: "Resistor" },
  { type: "capacitor", label: "Capacitor" },
  { type: "battery", label: "Battery" },
  { type: "diode", label: "Diode" },
  { type: "inductor", label: "Inductor" },
  { type: "ground", label: "Ground" },
  { type: "amplifier", label: "Amplifier" },
  { type: "spring", label: "Spring/Coil" },
  { type: "flask", label: "Flask" },
  { type: "beaker", label: "Beaker" },
  { type: "benzeneRing", label: "Benzene Ring" },
  { type: "bondLine", label: "Bond-Line Chain", overrides: { sides: 5 } },
  { type: "axes", label: "Axes" },
  { type: "angle", label: "Angle" },
  { type: "vector", label: "Vector Arrow" },
  { type: "unitCircle", label: "Unit Circle" },
  { type: "numberLine", label: "Number Line" },
];

const GENERAL_SHAPE_PRESETS: ShapePreset[] = [
  { type: "star", label: "4-Point Star", overrides: { starPoints: 4 } },
  { type: "star", label: "8-Point Star", overrides: { starPoints: 8 } },
  { type: "hourglass", label: "Hourglass" },
  { type: "teardrop", label: "Teardrop" },
  { type: "lightningBolt", label: "Lightning Bolt" },
  { type: "halfCircle", label: "Half Circle" },
  { type: "banner", label: "Banner" },
  { type: "frame", label: "Frame" },
  { type: "tape", label: "Tape" },
  { type: "display", label: "Display" },
  { type: "predefinedProcess", label: "Predefined Process" },
  { type: "manualInput", label: "Manual Input" },
  { type: "internalStorage", label: "Internal Storage" },
];

const CHART_SHAPE_PRESETS: ShapePreset[] = [
  // Unlike "functionPlot"'s curated preset list below, "graph" is a single tile (same "one preset,
  // tune it after placing" treatment PHYSICS_3D_SHAPE_PRESETS gives "latticeGauge") - its whole point
  // is a freely-typed formula plus an explicit, independently adjustable x/y window, both edited in
  // the style panel after placement (see WhiteboardStylePanel.tsx's own "graph" field block), not a
  // fixed set of starting curves worth a tile each.
  { type: "graph", label: "Graph" },
  // A coordinate plane with no formula curve at all (WhiteboardNode.graphExpression explicitly set
  // to "" rather than left absent, which would default to "sin(x)" - see graphOutline's own
  // hasExpression branch) - just axes/grid to manually plot points/lines directly onto (see
  // WhiteboardNode.graphPoints' own doc comment), the "Lock" toggle two shapes down in the style
  // panel keeping the plane itself from being dragged out from under whatever's already placed.
  { type: "graph", label: "Blank Graph", overrides: { graphExpression: "" } },
  { type: "barChart", label: "Bar Chart" },
  { type: "lineChart", label: "Line Chart" },
  { type: "pieChart", label: "Pie Chart" },
  { type: "scatterPlot", label: "Scatter Plot" },
  { type: "functionPlot", label: "Linear Plot", overrides: { plotFunction: "linear" } },
  { type: "functionPlot", label: "Quadratic Plot", overrides: { plotFunction: "quadratic" } },
  { type: "functionPlot", label: "Cubic Plot", overrides: { plotFunction: "cubic" } },
  { type: "functionPlot", label: "Sine Plot", overrides: { plotFunction: "sine" } },
  { type: "functionPlot", label: "Cosine Plot", overrides: { plotFunction: "cosine" } },
  { type: "functionPlot", label: "Exponential Plot", overrides: { plotFunction: "exponential" } },
  { type: "functionPlot", label: "Square Root Plot", overrides: { plotFunction: "sqrt" } },
  { type: "functionPlot", label: "Logarithm Plot", overrides: { plotFunction: "logarithm" } },
  { type: "functionPlot", label: "Absolute Value Plot", overrides: { plotFunction: "absolute" } },
  { type: "functionPlot", label: "Normal Distribution", overrides: { plotFunction: "normal" } },
];

// Multi-trace figures - all one shapeType ("waterfallChart") at different spacing/colormap/fill
// settings, the same "one type, several presets" convention the wave and function-plot groups above
// already use. They're a separate palette group rather than more tiles in "Charts & Plots" because
// they answer a different question: those plot ONE series, these compare MANY.
const MULTI_SERIES_SHAPE_PRESETS: ShapePreset[] = [
  { type: "waterfallChart", label: "Waterfall / Stacked Spectra" },
  // Every trace on a shared baseline (seriesOffset 0) - a plain overlaid multi-series line chart.
  { type: "waterfallChart", label: "Overlaid Series", overrides: { seriesOffset: 0, seriesColormap: "turbo" } },
  // Heavily overlapped + shaded: the ridgeline/joyplot look, for showing a distribution evolving.
  { type: "waterfallChart", label: "Ridgeline (filled)", overrides: { seriesOffset: 0.3, seriesFillUnder: true, seriesColormap: "viridis" } },
  { type: "waterfallChart", label: "Separated Traces", overrides: { seriesOffset: 1, seriesShowBaselines: true, seriesColormap: "cividis" } },
];

// Figure-annotation furniture: the unfilled boxes you draw AROUND content to call it out, plus the
// labeled pointers. All plain existing shapeTypes at a particular fill/stroke - a "highlight frame"
// is not a new kind of geometry, it's a rectangle that starts transparent with a heavy colored
// border, and making it a preset rather than a shapeType keeps every existing rectangle control
// (corner radius, resize, rotate) working on it unchanged.
//
// These are placed on TOP of whatever they frame, which is why the transparent fill matters: a
// default white-filled rectangle would hide the panel it was meant to highlight.
const ANNOTATION_SHAPE_PRESETS: ShapePreset[] = [
  { type: "rectangle", label: "Highlight Frame", overrides: { fillColor: null, strokeColor: "#16a34a", strokeWidth: 3, cornerRadius: 4 } },
  { type: "rectangle", label: "Panel Box", overrides: { fillColor: null, strokeColor: "#111111", strokeWidth: 1.5, cornerRadius: 0 } },
  { type: "ellipse", label: "Circle Highlight", overrides: { fillColor: null, strokeColor: "#ea580c", strokeWidth: 3 } },
  // A filled dot with no border - the standalone counterpart to a chart's own data-bound annotation
  // markers, for calling out a point on something that isn't a chart at all (a micrograph, a photo).
  { type: "ellipse", label: "Marker Dot", overrides: { fillColor: "#ea580c", strokeWidth: 0 } },
  { type: "vector", label: "Labeled Arrow", overrides: { strokeColor: "#111111", strokeWidth: 2 } },
  { type: "callout", label: "Callout", overrides: { fillColor: "#fef9c3", strokeColor: "#a16207" } },
];

// Just the one preset for now - unlike every other group, a "latticeGauge" node has no size/style
// variants worth offering as separate tiles (its own on-canvas control panel is where N, spacing,
// and every other knob actually live - see LatticeGaugeWidget.tsx).
const MINDMAP_AND_FRAME_PRESETS: ShapePreset[] = [
  { type: "artboard", label: "Containment Frame" },
  {
    type: "note",
    label: "Sticky Note",
    overrides: { fillColor: "#fef08a", strokeColor: "#eab308", strokeWidth: 1.5, cornerRadius: 8, shadowEnabled: true, shadowBlur: 10, shadowOffsetY: 3, shadowOpacity: 0.14 },
  },
  {
    type: "folder",
    label: "Folder (Blue)",
    overrides: { fillColor: "#3b82f6", strokeColor: "#1d4ed8", strokeWidth: 1.25, cornerRadius: 12, fontColor: "#ffffff", fontWeight: "bold", shadowEnabled: true, shadowBlur: 12, shadowOffsetY: 4, shadowOpacity: 0.16 },
  },
  {
    type: "folder",
    label: "Manila Folder",
    overrides: { fillColor: "#f59e0b", strokeColor: "#b45309", strokeWidth: 1.25, cornerRadius: 12, fontColor: "#1f2937", fontWeight: "bold", shadowEnabled: true, shadowBlur: 12, shadowOffsetY: 4, shadowOpacity: 0.16 },
  },
  { type: "mindmapTopic", label: "Mind Map Topic" },
  { type: "mindmapSubtopic", label: "Subtopic" },
  { type: "mindmapChecklist", label: "Checklist" },
  { type: "mindmapLinksGroup", label: "Links Group" },
];

const PHYSICS_3D_SHAPE_PRESETS: ShapePreset[] = [{ type: "latticeGauge", label: "Lattice Gauge Theory" }];

const SHAPE_PRESET_GROUPS: { label: string; presets: ShapePreset[] }[] = [
  { label: "Mind Map & Frames", presets: MINDMAP_AND_FRAME_PRESETS },
  { label: "Basic", presets: BASIC_SHAPE_PRESETS },
  { label: "General", presets: GENERAL_SHAPE_PRESETS },
  { label: "Waveforms", presets: WAVE_SHAPE_PRESETS },
  { label: "Science", presets: SCIENCE_SHAPE_PRESETS },
  { label: "Charts & Plots", presets: CHART_SHAPE_PRESETS },
  { label: "Multi-series", presets: MULTI_SERIES_SHAPE_PRESETS },
  { label: "Annotation", presets: ANNOTATION_SHAPE_PRESETS },
  { label: "Physics 3D", presets: PHYSICS_3D_SHAPE_PRESETS },
];

const TILE_W = 44;
const TILE_H = 32;

// Renders a small preview of a shape preset using the exact same geometry decision
// (shapeOutlineFor) the real canvas draws with, rather than a hand-picked icon that could drift
// out of sync with what clicking the tile actually produces.
function ShapePresetPreview({ preset }: { preset: ShapePreset }) {
  const w = TILE_W - 4;
  const h = TILE_H - 4;
  // A preset's overrides are exactly the WhiteboardNode fields that will be spread onto the created
  // node (see this toolbar's own onAddNode), and ShapeOutlineOptions names every shape field to
  // match WhiteboardNode's - so spreading them straight in previews precisely what clicking the tile
  // produces, with no per-field list here to fall out of date as new shape fields are added (which
  // is what left several existing fields missing from this preview before).
  const outline = shapeOutlineFor(preset.type, w, h, { ...preset.overrides });
  // Line-only shapes (waves, circuit symbols, axes...) render as an open trace, not a filled
  // silhouette (matches their own default fillColor: null) - filling the preview swatch would shade
  // the implicit-close area under the trace instead of just showing the line shape the tile places.
  // Fill is a light gray rather than the real default (white - see createDefaultWhiteboardNode)
  // purely so the swatch stays visible against this popover's own white background; the stroke
  // does match the real black default, since that's the part actually worth previewing accurately.
  // A preset that explicitly sets fillColor: null (the highlight/panel frames) is previewed unfilled
  // too - otherwise a tile for "an empty box you put around things" would show as a solid swatch,
  // the exact opposite of what it places.
  const fill = LINE_ONLY_SHAPES.has(preset.type) || preset.overrides?.fillColor === null ? "none" : "#f3f4f6";
  const stroke = preset.overrides?.strokeColor ?? "#000000";
  // Thinner and miter-jointed (sharp corners) rather than the real canvas's own strokeWidth/round
  // joins - at this tile's ~40x28px size a 2px round-jointed stroke reads as a heavy, bulbous
  // outline (a plain triangle looks like it has rounded corners purely from the stroke thickness),
  // out of proportion to how the shape actually renders once placed at normal size.
  const sw = 1.25;
  if (preset.type === "folder") {
    const baseFill = preset.overrides?.fillColor ?? "#3b82f6";
    const backFill = shadeHexColor(baseFill, -0.22);
    const geo = buildFolderGeometry(w, h, 4);
    return (
      <svg width={TILE_W} height={TILE_H} viewBox={`0 0 ${TILE_W} ${TILE_H}`}>
        <g transform="translate(2,2)">
          <path d={geo.backD} fill={backFill} />
          <rect x={geo.paperRect.x} y={geo.paperRect.y} width={geo.paperRect.w} height={geo.paperRect.h} rx={1.5} fill="#ffffff" />
          <path d={geo.frontD} fill={baseFill} stroke={stroke} strokeWidth={0.9} />
        </g>
      </svg>
    );
  }
  return (
    <svg width={TILE_W} height={TILE_H} viewBox={`0 0 ${TILE_W} ${TILE_H}`}>
      <g transform="translate(2,2)">
        {outline.kind === "rect" && <rect x={0} y={0} width={w} height={h} rx={preset.overrides?.cornerRadius ?? 0} fill={fill} stroke={stroke} strokeWidth={sw} />}
        {outline.kind === "ellipse" && <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={fill} stroke={stroke} strokeWidth={sw} />}
        {outline.kind === "polygon" && (
          <>
            <polygon points={outline.points.map(([x, y]) => `${x},${y}`).join(" ")} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="miter" />
            {outline.innerLines?.map((line, i) => (
              <polyline key={i} points={line.map(([x, y]) => `${x},${y}`).join(" ")} fill="none" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
            ))}
            {outline.innerCircle && <circle cx={outline.innerCircle.cx} cy={outline.innerCircle.cy} r={outline.innerCircle.r} fill="none" stroke={stroke} strokeWidth={sw} />}
          </>
        )}
        {outline.kind === "path" && <path d={outline.d} fill={fill} stroke={stroke} strokeWidth={sw} strokeLinejoin="miter" />}
        {outline.kind === "cylinder" && (
          <>
            <path
              d={`M0,${h * CYLINDER_CAP_RATIO} L0,${h * (1 - CYLINDER_CAP_RATIO)} A${w / 2},${h * CYLINDER_CAP_RATIO} 0 0,0 ${w},${h * (1 - CYLINDER_CAP_RATIO)} L${w},${h * CYLINDER_CAP_RATIO} Z`}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <ellipse cx={w / 2} cy={h * CYLINDER_CAP_RATIO} rx={w / 2} ry={h * CYLINDER_CAP_RATIO} fill={fill} stroke={stroke} strokeWidth={sw} />
          </>
        )}
        {outline.kind === "chart" &&
          outline.parts.map((part, i) =>
            part.role === "fill" ? (
              <path key={i} d={part.d} fill={fill} stroke="none" />
            ) : part.role === "marker" ? (
              <path key={i} d={part.d} fill={stroke} stroke="none" />
            ) : part.role === "slice" ? (
              <path key={i} d={part.d} fill={part.color} stroke="#ffffff" strokeWidth={sw} />
            ) : part.role === "series" ? (
              // Thinner than the real canvas's own trace weight for the same reason `sw` is thinner
              // than a real stroke here: at ~40x28px a stack of full-weight traces is a solid block.
              <path key={i} d={part.d} fill="none" stroke={part.color} strokeWidth={0.6} strokeLinejoin="round" />
            ) : part.role === "seriesFill" ? (
              <path key={i} d={part.d} fill={part.color} fillOpacity={SERIES_FILL_OPACITY} stroke="none" />
            ) : part.role === "annotation" ? (
              <path key={i} d={part.d} fill={part.color} stroke="none" />
            ) : part.role === "axis" ? (
              <path key={i} d={part.d} fill="none" stroke={part.color ?? "#9ca3af"} strokeOpacity={part.opacity} strokeWidth={sw} />
            ) : part.role === "grid" ? (
              <path key={i} d={part.d} fill="none" stroke={part.color ?? "#e5e7eb"} strokeOpacity={part.opacity} strokeWidth={sw * 0.75} />
            ) : (
              <path key={i} d={part.d} fill="none" stroke={stroke} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
            )
          )}
      </g>
    </svg>
  );
}

// One tile per palette entry - shown in the toolbar's "Arrows" popover. "connector" presets draw a
// real edge (attaches to shapes it starts/ends on, re-routes as they move, editable afterward in
// the style panel); "freehand" is the one exception - a hand-drawn stroke capped with an arrowhead
// (see WhiteboardCanvas.tsx's freehand-drawing gesture and whiteboardTypes.ts's
// WhiteboardNode.endArrowType), armed the same way the Pen tool is rather than through
// connectorArmed, since it follows the pointer's actual path instead of a single drag start->end.
type ArrowPreset =
  | { kind: "connector"; label: string; overrides: Partial<WhiteboardEdge> }
  | { kind: "freehand"; label: string; endArrowType: ArrowheadType; startArrowType?: ArrowheadType };

const ARROW_PRESETS: ArrowPreset[] = [
  { kind: "connector", label: "Arrow", overrides: { endArrowType: "triangle", startArrowType: "none", strokeStyle: "solid", routing: "straight" } },
  { kind: "connector", label: "Bidirectional", overrides: { endArrowType: "triangle", startArrowType: "triangle", strokeStyle: "solid", routing: "straight" } },
  { kind: "connector", label: "Orthogonal", overrides: { endArrowType: "triangle", startArrowType: "none", strokeStyle: "solid", routing: "orthogonal", cornerRadius: 12 } },
  { kind: "connector", label: "Curved", overrides: { endArrowType: "triangle", startArrowType: "none", strokeStyle: "solid", routing: "curved" } },
  { kind: "connector", label: "Curved Line", overrides: { endArrowType: "none", startArrowType: "none", strokeStyle: "solid", routing: "curved" } },
  { kind: "connector", label: "Open Arrow", overrides: { endArrowType: "triangleOpen", startArrowType: "none", strokeStyle: "solid", routing: "straight" } },
  { kind: "connector", label: "Block Arrow", overrides: { endArrowType: "block", startArrowType: "none", strokeStyle: "solid", routing: "straight" } },
  { kind: "connector", label: "Plain Line", overrides: { endArrowType: "none", startArrowType: "none", strokeStyle: "solid", routing: "straight" } },
  { kind: "connector", label: "Dashed Arrow", overrides: { endArrowType: "triangle", startArrowType: "none", strokeStyle: "dashed", routing: "straight" } },
  { kind: "connector", label: "Dashed Line", overrides: { endArrowType: "none", startArrowType: "none", strokeStyle: "dashed", routing: "straight" } },
  { kind: "connector", label: "Dotted Arrow", overrides: { endArrowType: "triangle", startArrowType: "none", strokeStyle: "dotted", routing: "straight" } },
  { kind: "connector", label: "Dotted Line", overrides: { endArrowType: "none", startArrowType: "none", strokeStyle: "dotted", routing: "straight" } },
  { kind: "freehand", label: "Freehand Arrow", endArrowType: "triangle" },
];

const ARROW_TILE_W = 56;
const ARROW_TILE_H = 28;

// A small stand-alone arrowhead glyph for the popover previews - deliberately not the same code
// WhiteboardCanvas.tsx's SVG <marker> defs use (those need a shared marker-per-edge id scheme this
// static preview has no reason to participate in); close enough in proportion to be recognizable,
// not meant to be pixel-identical.
function ArrowTip({ type, x, y, angleDeg, color }: { type: ArrowheadType; x: number; y: number; angleDeg: number; color: string }) {
  if (type === "none") return null;
  const s = 7;
  return (
    <g transform={`translate(${x},${y}) rotate(${angleDeg})`}>
      {type === "triangle" && <path d={`M0,0 L${-s},${s * 0.55} L${-s},${-s * 0.55} Z`} fill={color} />}
      {type === "block" && <path d={`M0,0 L${-s * 1.15},${s * 0.6} L${-s * 0.8},0 L${-s * 1.15},${-s * 0.6} Z`} fill={color} />}
      {type === "triangleOpen" && <path d={`M${-s},${s * 0.55} L0,0 L${-s},${-s * 0.55}`} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
      {type === "diamond" && <path d={`M0,0 L${-s * 0.6},${s * 0.4} L${-s * 1.2},0 L${-s * 0.6},${-s * 0.4} Z`} fill={color} />}
      {type === "circle" && <circle cx={-s * 0.5} cy={0} r={s * 0.45} fill={color} />}
    </g>
  );
}

function ArrowPresetPreview({ preset }: { preset: ArrowPreset }) {
  const y = ARROW_TILE_H / 2;
  if (preset.kind === "freehand") {
    return (
      <svg width={ARROW_TILE_W} height={ARROW_TILE_H} viewBox={`0 0 ${ARROW_TILE_W} ${ARROW_TILE_H}`}>
        <path d={`M6,${ARROW_TILE_H - 4} C16,6 26,${ARROW_TILE_H - 2} 36,10`} fill="none" stroke="#111111" strokeWidth={2} strokeLinecap="round" />
        <ArrowTip type={preset.endArrowType} x={36} y={10} angleDeg={-52} color="#111111" />
      </svg>
    );
  }
  const { strokeStyle, endArrowType, startArrowType, strokeColor = "#374151" } = preset.overrides;
  const dash = strokeStyle === "dashed" ? "6,4" : strokeStyle === "dotted" ? "1.2,3.5" : undefined;
  const x1 = 8;
  const x2 = ARROW_TILE_W - 8;
  return (
    <svg width={ARROW_TILE_W} height={ARROW_TILE_H} viewBox={`0 0 ${ARROW_TILE_W} ${ARROW_TILE_H}`}>
      <line x1={x1} y1={y} x2={x2} y2={y} stroke={strokeColor} strokeWidth={2} strokeDasharray={dash} strokeLinecap={strokeStyle === "dotted" ? "round" : "butt"} />
      {endArrowType && <ArrowTip type={endArrowType} x={x2} y={y} angleDeg={0} color={strokeColor} />}
      {startArrowType && <ArrowTip type={startArrowType} x={x1} y={y} angleDeg={180} color={strokeColor} />}
    </svg>
  );
}

function ToolbarButton({ active, disabled, onClick, title, children }: { active?: boolean; disabled?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; title: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`h-7 min-w-7 px-1.5 flex items-center justify-center rounded-md text-sm transition-colors active:scale-95 disabled:opacity-35 disabled:pointer-events-none ${
        active ? "bg-blue-500/12 dark:bg-blue-500/25 text-blue-600 dark:text-blue-300" : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.07] hover:text-neutral-900 dark:hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

interface PageTabProps {
  page: WhiteboardPage;
  active: boolean;
  canDelete: boolean;
  // Undefined when this page is already at that end of the tab strip - lets the menu just hide the
  // button instead of showing a control that would do nothing.
  onMoveLeft?: () => void;
  onMoveRight?: () => void;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

// One page tab - mirrors draw.io's own Page-1/Page-2 tab strip. Double-click to rename inline;
// a small "..." menu (shown once active, since that's the only tab with room/reason to act on
// right now) offers rename/move/duplicate/delete, the last behind a two-step confirm (same
// convention as BoardHome's card menu) since deleting a page is permanent and NOT undo-tracked.
function PageTab({ page, active, canDelete, onMoveLeft, onMoveRight, onSelect, onRename, onDelete, onDuplicate }: PageTabProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(page.name);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Where the portaled menu anchors, in VIEWPORT coordinates (captured from the chevron button's
  // own rect at the moment it's clicked) - see the menu's own doc comment below for why it's a
  // portal at all rather than a plain absolutely-positioned child.
  const [menuAnchor, setMenuAnchor] = useState<{ left: number; bottom: number } | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => {
      setMenuOpen(false);
      setConfirmDelete(false);
    };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menuOpen]);

  if (renaming) {
    return (
      <input
        autoFocus
        value={draftName}
        onChange={(e) => setDraftName(e.target.value)}
        onBlur={() => {
          setRenaming(false);
          if (draftName.trim()) onRename(draftName.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setDraftName(page.name);
            setRenaming(false);
          }
        }}
        className="h-6 w-24 px-1.5 rounded-md border border-blue-400 bg-white dark:bg-neutral-800 text-xs outline-none"
      />
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onDoubleClick={() => {
        setDraftName(page.name);
        setRenaming(true);
      }}
      className={`relative flex items-center gap-1 h-6 px-2.5 rounded-md text-xs cursor-pointer select-none transition-colors ${
        active ? "bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 shadow-[0_0_0_1px_rgba(0,0,0,0.07),0_1px_2px_rgba(0,0,0,0.06)]" : "text-gray-500 dark:text-neutral-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
      }`}
    >
      <span className="max-w-[120px] truncate">{page.name}</span>
      {active && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setConfirmDelete(false);
            const rect = e.currentTarget.getBoundingClientRect();
            setMenuAnchor({ left: rect.left, bottom: window.innerHeight - rect.top });
            setMenuOpen((prev) => !prev);
          }}
          className="p-0.5 rounded hover:bg-gray-200 dark:hover:bg-neutral-700"
        >
          <IoChevronDown size={11} />
        </button>
      )}
      {menuOpen &&
        menuAnchor &&
        createPortal(
          <div
            onClick={(e) => e.stopPropagation()}
            // A PORTAL into document.body, `position: fixed` anchored to the chevron button's own
            // viewport rect (captured on click, above) - not a plain absolutely-positioned child of
            // this tab. The tab strip's own row needs `overflow-x-auto` (many pages scroll
            // horizontally), and per the CSS spec, setting only one overflow axis forces the OTHER
            // axis to auto too - silently clipping anything that tries to extend past this row's own
            // top edge, including a plain "opens upward" dropdown. Escaping via a portal sidesteps
            // that entirely. Anchored via `bottom` (not `top`) - measured up from the button's own
            // top edge - so the menu still opens upward and never needs to know its own rendered
            // height in advance to position correctly.
            style={{ position: "fixed", left: menuAnchor.left, bottom: menuAnchor.bottom + 4 }}
            className="w-40 bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-md shadow-lg overflow-hidden z-50"
          >
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setDraftName(page.name);
                setRenaming(true);
              }}
              className="w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs text-gray-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-700"
            >
              <IoPencilOutline size={13} /> Rename page
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onDuplicate();
              }}
              className="w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs text-gray-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-700"
            >
              <IoCopyOutline size={13} /> Duplicate page
            </button>
            {(onMoveLeft || onMoveRight) && <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />}
            {onMoveLeft && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onMoveLeft();
                }}
                className="w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs text-gray-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-700"
              >
                <IoChevronBack size={13} /> Move left
              </button>
            )}
            {onMoveRight && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onMoveRight();
                }}
                className="w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs text-gray-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-700"
              >
                <IoChevronForward size={13} /> Move right
              </button>
            )}
            {canDelete && <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />}
            {canDelete && (
              <button
                type="button"
                onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}
                className="w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
              >
                <IoTrashOutline size={13} /> {confirmDelete ? "Confirm delete?" : "Delete page"}
              </button>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}

const WhiteboardEditor: React.FC<WhiteboardEditorProps> = ({
  whiteboardId,
  onBack,
  onPresentingChange,
  onAnimateInVideoStudio,
}) => {
  const store = useWhiteboardStore(whiteboardId);
  const canvasRef = useRef<WhiteboardCanvasHandle>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<Set<string>>(new Set());
  const [showLayerPanel, setShowLayerPanel] = useState(false);
  const [showAnimationPanel, setShowAnimationPanel] = useState(false);
  // A "table" node's own live cell/row/column selection, lifted up from WhiteboardCanvas.tsx (see
  // its own onTableRangeChange prop) so WhiteboardStylePanel.tsx's "Cell" background/border-style
  // controls know which cells to act on - the panel otherwise has no selection concept below "which
  // whole node." Not undo-tracked, not saved - purely a live UI pointer, same treatment every other
  // transient selection state on this component already gets.
  const [tableRangeSelection, setTableRangeSelection] = useState<{ nodeId: string; range: { r0: number; c0: number; r1: number; c1: number } } | null>(null);
  const [armedShapeType, setArmedShapeType] = useState<WhiteboardShapeType | null>(null);
  const [handArmed, setHandArmed] = useState(false);
  const [eraserArmed, setEraserArmed] = useState(false);
  const [smartInkEnabled, setSmartInkEnabled] = useState(true);
  const [penHighlighter, setPenHighlighter] = useState(false);
  const [penColor, setPenColor] = useState("#111111");
  const [penWidth, setPenWidth] = useState(2.5);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [armedNodeOverrides, setArmedNodeOverrides] = useState<Partial<WhiteboardNode> | undefined>(undefined);
  const [connectorArmed, setConnectorArmed] = useState(false);
  const [armedConnectorOverrides, setArmedConnectorOverrides] = useState<Partial<WhiteboardEdge> | undefined>(undefined);
  const [laserArmed, setLaserArmed] = useState(false);
  const [spotlightArmed, setSpotlightArmed] = useState(false);
  // The shape-picker popover that opens after clicking one of a node's hover arrows (see
  // WhiteboardCanvas.tsx's HoverConnectArrows) - lets you choose WHICH shape to add and connect,
  // rather than always cloning the hovered node's own shape type. `x`/`y` are viewport (client)
  // coordinates from the click that opened it, so the popover can anchor itself near the arrow
  // regardless of where on the (possibly panned/zoomed) canvas it was.
  const [quickConnectPicker, setQuickConnectPicker] = useState<{ nodeId: string; side: Exclude<WhiteboardAnchorSide, "auto">; x: number; y: number } | null>(null);
  // Right-click context menu (export selection as PNG, delete) - opened by WhiteboardCanvas.tsx's
  // onItemContextMenu once a node/edge right-click has already updated the selection to match.
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; nodeIds: Set<string>; edgeIds: Set<string> } | null>(null);
  const [removingBackgroundNodeId, setRemovingBackgroundNodeId] = useState<string | null>(null);
  const [exportingSelection, setExportingSelection] = useState(false);
  const [shapesMenuOpen, setShapesMenuOpen] = useState(false);
  const [arrowsMenuOpen, setArrowsMenuOpen] = useState(false);
  const [iconsMenuOpen, setIconsMenuOpen] = useState(false);
  const [emojisMenuOpen, setEmojisMenuOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // Image import failures (unsupported type, unreadable source, backend write error). Its own banner
  // rather than sharing exportError's - the two are unrelated operations, and a stale export error
  // sitting there while an import fails (or vice versa) would point at the wrong thing.
  const [imageError, setImageError] = useState<string | null>(null);
  // Resolved once - the Briefcast library root every image asset path is built from (see
  // whiteboardImageCache.ts's whiteboardAssetPath). Null until it arrives, which is why
  // imageSrcFor below can return null and the image body renders a "Loading image…" placeholder
  // rather than a broken one for the first frame or two after mount.
  const [briefcastDir, setBriefcastDir] = useState<string | null>(null);
  // The element the canvas fills - measured to convert "the middle of the visible canvas" into
  // document space when placing an image that arrived without a position of its own (file dialog,
  // clipboard paste).
  const canvasHostRef = useRef<HTMLDivElement>(null);
  // Which image node is in crop mode. Lives here rather than inside WhiteboardCanvas because three
  // separate surfaces drive it - the canvas's double-click, the style panel's Crop button, and the
  // right-click menu - and they all have to agree on one mode.
  const [croppingNodeId, setCroppingNodeId] = useState<string | null>(null);
  // ---- Phase 1 & 2 Pro Whiteboard & Mind Map state ----------------------------------------------
  const [studyMode, setStudyMode] = useState(false);
  const [topicDrawerNodeId, setTopicDrawerNodeId] = useState<string | null>(null);
  const [autoLayoutMenuOpen, setAutoLayoutMenuOpen] = useState(false);
  const [showMinimap, setShowMinimap] = useState(false);
  const [rulerConfig, setRulerConfig] = useState<WhiteboardRulerConfig>(() => loadWhiteboardRulerConfig());
  const updateRulerConfig = useCallback(
    (updater: WhiteboardRulerConfig | ((prev: WhiteboardRulerConfig) => WhiteboardRulerConfig)) => {
      setRulerConfig((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        saveWhiteboardRulerConfig(next);
        return next;
      });
    },
    []
  );
  const toggleAllRulers = useCallback(() => {
    updateRulerConfig((prev) => {
      const anyOn = hasAnyRulerEnabled(prev);
      return anyOn
        ? { ...prev, top: false, bottom: false, left: false, right: false }
        : { ...prev, top: true, bottom: true, left: true, right: true };
    });
  }, [updateRulerConfig]);
  const cycleRulerUnit = useCallback(() => {
    const order: WhiteboardRulerUnit[] = ["px", "cm", "in", "grid"];
    updateRulerConfig((prev) => ({
      ...prev,
      unit: order[(order.indexOf(prev.unit) + 1) % order.length],
    }));
  }, [updateRulerConfig]);
  const [showToolRail, setShowToolRail] = useState(true);
  const [showViewPill, setShowViewPill] = useState(() => {
    try {
      return localStorage.getItem("briefcast.whiteboard.showViewPill") !== "false";
    } catch {
      return true;
    }
  });
  const toggleViewPill = useCallback((visible: boolean) => {
    setShowViewPill(visible);
    try {
      localStorage.setItem("briefcast.whiteboard.showViewPill", String(visible));
    } catch {
      // ignore storage errors
    }
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const pendingFocusMatchRef = useRef<WhiteboardSearchMatch | null>(null);
  const [copiedStyle, setCopiedStyle] = useState<WhiteboardStyleSnapshot | null>(null);
  const [formatPainterArmed, setFormatPainterArmed] = useState(false);
  const [viewportSize, setViewportSize] = useState({ width: 1000, height: 640 });
  // ---- Phase 3, 4 & 5: Presentation Mode, Command Palette, Interchange & Shortcuts --------------
  const [presentMode, setPresentMode] = useState(false);
  const [presentSlideIndex, setPresentSlideIndex] = useState(0);
  const [presentBuildStep, setPresentBuildStep] = useState(0);
  const presentBuildStepRef = useRef(0);
  presentBuildStepRef.current = presentBuildStep;
  const pendingPresentSlideRef = useRef<
    | { id: string; kind: "frame"; pageId: string; frame: WhiteboardNode; label: string }
    | { id: string; kind: "page"; pageId: string; label: string }
    | null
  >(null);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [importModalTab, setImportModalTab] = useState<WhiteboardImportTabId | null>(null);
  const [slideDropStatus, setSlideDropStatus] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editingEdgeLabel, setEditingEdgeLabel] = useState<{ edge: WhiteboardEdge; value: string } | null>(null);
  const [slidesViewMode, setSlidesViewMode] = useState<WhiteboardSlidesViewMode>(() => {
    try {
      const saved = localStorage.getItem("briefcast.whiteboard.slidesViewMode");
      return saved === "thumbnails" ? "thumbnails" : "strip";
    } catch {
      return "strip";
    }
  });
  const [slidesViewMenuOpen, setSlidesViewMenuOpen] = useState(false);
  const [slideFocusLocked, setSlideFocusLocked] = useState<boolean>(() => {
    try {
      return localStorage.getItem("briefcast.whiteboard.slideFocusLocked") === "true";
    } catch {
      return false;
    }
  });
  const [focusedSlideFrameId, setFocusedSlideFrameId] = useState<string | null>(null);
  const [presentMenuOpen, setPresentMenuOpen] = useState(false);
  const [slideshowSettingsOpen, setSlideshowSettingsOpen] = useState(false);
  const [slideshowSettings, setSlideshowSettings] = useState<SlideshowSettings>(() => loadSlideshowSettings());
  const [autoSlidePaused, setAutoSlidePaused] = useState(false);
  const autoProgressBarRef = useRef<HTMLDivElement>(null);
  const presentTapRef = useRef<{ x: number; y: number; time: number; pointerId: number } | null>(null);
  const slideNamesBarRef = useRef<HTMLDivElement>(null);
  const stageAnimRef = useRef<HTMLDivElement>(null);
  const stageBlurVeilRef = useRef<HTMLDivElement>(null);
  const stageAnimHandleRef = useRef<Animation | null>(null);
  const stageBlurAnimHandleRef = useRef<Animation | null>(null);
  const pendingTransitionRef = useRef<{ direction: 1 | -1 } | null>(null);
  const presentSlideIndexRef = useRef(0);
  presentSlideIndexRef.current = presentSlideIndex;

  const selectSlidesViewMode = useCallback((mode: WhiteboardSlidesViewMode) => {
    setSlidesViewMode(mode);
    setSlidesViewMenuOpen(false);
    try {
      localStorage.setItem("briefcast.whiteboard.slidesViewMode", mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleSlideFocusLocked = useCallback(() => {
    setSlideFocusLocked((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("briefcast.whiteboard.slideFocusLocked", String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!slidesViewMenuOpen) return;
    const close = () => setSlidesViewMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [slidesViewMenuOpen]);

  useEffect(() => {
    if (!presentMenuOpen) return;
    const close = () => setPresentMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [presentMenuOpen]);

  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) {
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [store.loading, store.doc?.id]);

  useEffect(() => {
    if (!autoLayoutMenuOpen) return;
    const close = () => setAutoLayoutMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [autoLayoutMenuOpen]);

  useEffect(() => {
    if (!themeMenuOpen) return;
    const close = () => setThemeMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [themeMenuOpen]);

  useEffect(() => {
    invoke<string>("get_briefcast_dir")
      .then(setBriefcastDir)
      .catch((err) => console.error("Failed to resolve Briefcast folder:", err));
  }, []);

  // Shared by the live canvas and every renderWhiteboardToCanvas call (PNG export, thumbnail,
  // export-selection), so an exported image is sourced from exactly the same file the canvas showed.
  const imageSrcFor = useCallback(
    (node: WhiteboardNode): string | null =>
      briefcastDir && node.assetFileName ? whiteboardAssetUrl(briefcastDir, whiteboardId, node.assetFileName) : null,
    [briefcastDir, whiteboardId]
  );

  // Drops back to plain selection mode - clears every armed tool (shape/text/equation/freehand/
  // connector/laser) at once. Exists as its own dedicated toolbar button rather than relying solely
  // on Escape (see the keydown handler below) because Escape doesn't exist on a touchscreen - a
  // tablet/touch user arming the pen tool had no way at all to get back out of it before this.
  const deselectTools = useCallback(() => {
    setArmedShapeType(null);
    setArmedNodeOverrides(undefined);
    setHandArmed(false);
    setEraserArmed(false);
    setConnectorArmed(false);
    setArmedConnectorOverrides(undefined);
    setLaserArmed(false);
    setSpotlightArmed(false);
    setFormatPainterArmed(false);
    setShapesMenuOpen(false);
    setArrowsMenuOpen(false);
    setIconsMenuOpen(false);
    setEmojisMenuOpen(false);
    setAutoLayoutMenuOpen(false);
    setThemeMenuOpen(false);
  }, []);

  const doc = store.doc;
  const page = store.activePage;
  const activeCanvasTheme = useMemo(() => resolveCanvasTheme(doc?.canvasTheme), [doc?.canvasTheme]);
  const activeGridStyle: WhiteboardGridStyle = doc?.gridStyle ?? (doc?.showGrid === false ? "none" : "dots");

  // While any node-editing drag is in progress (move/resize/rotate/amplifier-lead), WhiteboardCanvas
  // reports its own in-progress liveNodes array here purely for display (see its own
  // onLiveNodesChange doc comment) - the drag itself doesn't commit to the store (and isn't
  // undo-tracked) until pointer-up, but the style panel's numeric fields (Rotation, X/Y, amplifier
  // lead lengths, ...) should still track the shape changing in real time rather than sitting stale
  // until release.
  const [liveNodesOverride, setLiveNodesOverride] = useState<WhiteboardNode[] | null>(null);
  const [liveEdgesOverride, setLiveEdgesOverride] = useState<WhiteboardEdge[] | null>(null);

  // The mirror image of liveNodesOverride: nodes the STYLE PANEL is previewing while one of its
  // sliders is mid-drag, pushed down into the canvas for display only. Committing on every tick
  // instead would be one undo entry (and one full rebuild) per pixel of travel - see
  // WhiteboardCanvas's previewNodes prop and LiveRangeSlider's own doc comment.
  const [previewNodes, setPreviewNodes] = useState<WhiteboardNode[] | null>(null);
  const [previewEdges, setPreviewEdges] = useState<WhiteboardEdge[] | null>(null);

  // Applied to the panel's own view of the selection too, so a slider's paired numeric field tracks
  // the drag rather than sitting at the last committed value until release.
  const selectedNodes = useMemo(() => {
    const list = page ? page.nodes.filter((n) => selectedNodeIds.has(n.id)) : [];
    const override = liveNodesOverride ?? previewNodes;
    if (!override) return list;
    const liveById = new Map(override.map((n) => [n.id, n]));
    return list.map((n) => liveById.get(n.id) ?? n);
  }, [page, selectedNodeIds, liveNodesOverride, previewNodes]);
  const selectedEdges = useMemo(() => {
    const list = page ? page.edges.filter((e) => selectedEdgeIds.has(e.id)) : [];
    const override = liveEdgesOverride ?? previewEdges;
    if (!override) return list;
    const liveById = new Map(override.map((e) => [e.id, e]));
    return list.map((e) => liveById.get(e.id) ?? e);
  }, [page, selectedEdgeIds, liveEdgesOverride, previewEdges]);

  useEffect(() => {
    if (!shapesMenuOpen) return;
    const close = () => setShapesMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [shapesMenuOpen]);

  useEffect(() => {
    if (!arrowsMenuOpen) return;
    const close = () => setArrowsMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [arrowsMenuOpen]);

  useEffect(() => {
    if (!iconsMenuOpen) return;
    const close = () => setIconsMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [iconsMenuOpen]);

  useEffect(() => {
    if (!emojisMenuOpen) return;
    const close = () => setEmojisMenuOpen(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [emojisMenuOpen]);

  useEffect(() => {
    if (!quickConnectPicker) return;
    const close = () => setQuickConnectPicker(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [quickConnectPicker]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [contextMenu]);

  // Fits the view to whichever page is active, every time it changes - covers both "a whiteboard
  // just finished loading" and "the user switched pages" in one code path, since either way the
  // canvas's previous pan/zoom has no reason to still make sense for different content. Keyed on
  // just the id (not the whole page object, which changes on every edit) so this never re-fires
  // mid-edit and stomps the user's own pan/zoom or clears their selection out from under them.
  useEffect(() => {
    if (!page) return;
    setTopicDrawerNodeId(null);
    const pendingSlide = pendingPresentSlideRef.current;
    if (pendingSlide && pendingSlide.pageId === page.id) {
      // Handled synchronously before paint in the presentation useLayoutEffect below so the new
      // page's pan/zoom lands before frame 0 of the slide transition.
      setSelectedNodeIds(new Set());
      setSelectedEdgeIds(new Set());
      return;
    }
    const pending = pendingFocusMatchRef.current;
    if (pending && pending.pageId === page.id) {
      pendingFocusMatchRef.current = null;
      if (pending.itemKind === "node") {
        setSelectedNodeIds(new Set([pending.itemId]));
        setSelectedEdgeIds(new Set());
      } else {
        setSelectedNodeIds(new Set());
        setSelectedEdgeIds(new Set([pending.itemId]));
      }
      requestAnimationFrame(() => canvasRef.current?.focusPoint(pending.x, pending.y, 1));
      return;
    }
    setSelectedNodeIds(new Set());
    setSelectedEdgeIds(new Set());
    const initialFrames = getOrderedArtboards(page.nodes);
    const isInitialSlideDeck =
      initialFrames.length >= 2 &&
      initialFrames.every((f) => f.width >= 600 && f.width / Math.max(1, f.height) >= 1.25);
    if (isInitialSlideDeck && (slidesViewMode === "thumbnails" || slideFocusLocked)) {
      const first = initialFrames[0];
      canvasRef.current?.animateFitToBounds(
        { minX: first.x, minY: first.y, maxX: first.x + first.width, maxY: first.y + first.height },
        40,
        0
      );
    } else if (page.nodes.length > 0 || page.edges.length > 0) {
      canvasRef.current?.fitToContent(computeContentBounds(page));
    } else {
      canvasRef.current?.resetView();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.id]);

  // ---- Mind Map progress stats, topic drawer, and 1-click Auto-Layout ---------------------------
  const mindmapProgress = useMemo(() => computeMindmapProgressStats(page?.nodes ?? []), [page?.nodes]);
  const hasMindmapNodes = mindmapProgress.total > 0 || (page?.nodes.some((n) => isMindmapNode(n)) ?? false);
  const topicDrawerNode = useMemo(
    () => (topicDrawerNodeId && page ? page.nodes.find((n) => n.id === topicDrawerNodeId) ?? null : null),
    [topicDrawerNodeId, page]
  );

  const whiteboardLinks = useItemLinks(
    whiteboardId ? { kind: "whiteboard", id: whiteboardId } : null,
    doc?.name ?? "Whiteboard"
  );

  const handleAutoLayout = useCallback(
    (mode: MindmapLayoutMode) => {
      if (!page) return;
      setAutoLayoutMenuOpen(false);
      const preferred = selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null;
      const rootId = preferred
        ? findMindmapRoot(preferred, page.nodes, page.edges)
        : findMindmapRootId(page.nodes, page.edges, null);
      if (!rootId) return;
      const diff = autoLayoutMindmap(rootId, page.nodes, page.edges, mode);
      if (diff.after.length === 0 && diff.afterEdges.length === 0) return;
      if (diff.afterEdges.length > 0) {
        store.batchEditItems(diff.before, diff.after, diff.beforeEdges, diff.afterEdges);
      } else {
        store.batchEditNodes(diff.before, diff.after);
      }
    },
    [page, selectedNodeIds, store]
  );

  // ---- Pro Mind Map Contextual Actions ----------------------------------------------------------
  const selectedMindmapNode = useMemo(
    () => (selectedNodes.length === 1 && isMindmapTopicNode(selectedNodes[0]) ? selectedNodes[0] : null),
    [selectedNodes]
  );

  const mindmapCollapsedInfo = useMemo(
    () => (page && selectedMindmapNode ? getCollapsedState(page.nodes, page.edges) : null),
    [page, selectedMindmapNode]
  );

  const handleMindmapAddChild = useCallback(() => {
    if (!page || !selectedMindmapNode) return;
    const side = inferMindmapChildSide(selectedMindmapNode, page);
    const built = buildMindmapBranch(selectedMindmapNode, side, page.nodes, crypto.randomUUID(), crypto.randomUUID());
    if (selectedMindmapNode.mindmapCollapsed) {
      store.editNode(selectedMindmapNode, { ...selectedMindmapNode, mindmapCollapsed: false });
    }
    store.addNodeWithEdge(built.node, built.edge);
    setSelectedNodeIds(new Set([built.node.id]));
    setSelectedEdgeIds(new Set());
  }, [page, selectedMindmapNode, store]);

  const handleMindmapAddSibling = useCallback(() => {
    if (!page || !selectedMindmapNode) return;
    const built = buildMindmapSibling(selectedMindmapNode, page, crypto.randomUUID(), crypto.randomUUID());
    store.addNodeWithEdge(built.node, built.edge);
    setSelectedNodeIds(new Set([built.node.id]));
    setSelectedEdgeIds(new Set());
  }, [page, selectedMindmapNode, store]);

  const handleMindmapInsertParent = useCallback(() => {
    if (!page || !selectedMindmapNode) return;
    const res = buildMindmapInsertedParent(selectedMindmapNode, page, crypto.randomUUID(), crypto.randomUUID());
    if (res.shiftedNodes.after.length > 0 || res.updatedIncomingEdge) {
      store.batchEditItems(
        res.shiftedNodes.before,
        res.shiftedNodes.after,
        res.updatedIncomingEdge ? [res.updatedIncomingEdge.before] : [],
        res.updatedIncomingEdge ? [res.updatedIncomingEdge.after] : []
      );
    }
    store.addNodeWithEdge(res.newParent, res.newEdge);
    setSelectedNodeIds(new Set([res.newParent.id]));
    setSelectedEdgeIds(new Set());
  }, [page, selectedMindmapNode, store]);

  const handleMindmapRecolorBranch = useCallback(
    (colorKey: MindmapColorKey) => {
      if (!page || !selectedMindmapNode) return;
      const diff = recolorMindmapBranch(selectedMindmapNode.id, colorKey, page.nodes, page.edges);
      if (diff.after.length === 0 && diff.afterEdges.length === 0) return;
      store.batchEditItems(diff.before, diff.after, diff.beforeEdges, diff.afterEdges);
    },
    [page, selectedMindmapNode, store]
  );

  const handleMindmapExpandCollapseAll = useCallback(
    (collapsed: boolean) => {
      if (!page || !selectedMindmapNode) return;
      const diff = setAllMindmapCollapsed(selectedMindmapNode.id, collapsed, page.nodes, page.edges);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
    },
    [page, selectedMindmapNode, store]
  );

  const handleMindmapReorderSibling = useCallback(
    (dir: "up" | "down") => {
      if (!page || !selectedMindmapNode) return;
      const diff = reorderMindmapSibling(selectedMindmapNode.id, dir, page);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
    },
    [page, selectedMindmapNode, store]
  );

  const handleMindmapSelectSubtree = useCallback(() => {
    if (!page || !selectedMindmapNode) return;
    const sub = getMindmapSubtree(selectedMindmapNode.id, page.nodes, page.edges);
    setSelectedNodeIds(sub.nodeIds);
    setSelectedEdgeIds(sub.edgeIds);
  }, [page, selectedMindmapNode]);

  const handleMindmapDeleteSubtree = useCallback(() => {
    if (!page || !selectedMindmapNode) return;
    const sub = getMindmapSubtree(selectedMindmapNode.id, page.nodes, page.edges);
    for (const eid of sub.edgeIds) {
      const edge = page.edges.find((e) => e.id === eid);
      if (edge) store.deleteEdge(edge);
    }
    for (const nid of sub.nodeIds) {
      const node = page.nodes.find((n) => n.id === nid);
      if (node) store.deleteNode(node);
    }
    setSelectedNodeIds(new Set());
    setSelectedEdgeIds(new Set());
  }, [page, selectedMindmapNode, store]);

  const handleMindmapExportToDoc = useCallback(async () => {
    if (!page || !selectedMindmapNode) return;
    const { title, markdown } = exportMindmapToOutlineMarkdown(selectedMindmapNode.id, page.nodes, page.edges);
    if (!markdown) return;
    try {
      const id = crypto.randomUUID();
      const html = markdownToHtml(markdown);
      const dom = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
      const schema = getSchema(getDocContentExtensions());
      const node = ProseMirrorDOMParser.fromSchema(schema).parse(dom.body);
      const ydoc = prosemirrorToYDoc(node, "default");
      const bytes = Array.from(Y.encodeStateAsUpdate(ydoc));
      await invoke("create_doc", { id, title, bytes });
      await invoke("add_link", {
        a: { kind: "whiteboard", id: whiteboardId },
        b: { kind: "doc", id },
      }).catch(() => {});
      void whiteboardLinks?.refresh();
      openBriefcastDoc(id);
    } catch (err) {
      console.error("Failed to create Briefcast Doc from Mind Map:", err);
    }
  }, [page, selectedMindmapNode, whiteboardId, whiteboardLinks]);

  // ---- Phase 2 Pro Controls: Align / Distribute / Match Size / Tidy Up --------------------------
  const handleAlign = useCallback(
    (mode: AlignMode) => {
      const diff = alignNodes(selectedNodes, mode);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
    },
    [selectedNodes, store]
  );

  const handleDistribute = useCallback(
    (axis: DistributeAxis) => {
      const diff = distributeNodes(selectedNodes, axis);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
    },
    [selectedNodes, store]
  );

  const handleMatchSize = useCallback(
    (dim: MatchSizeDimension) => {
      const diff = matchNodeSize(selectedNodes, dim);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
    },
    [selectedNodes, store]
  );

  const handleTidyUp = useCallback(() => {
    const diff = tidyUpNodes(selectedNodes);
    if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
  }, [selectedNodes, store]);

  const handleArrangeFrame = useCallback(
    (action: FrameArrangeAction) => {
      if (!page) return;
      setContextMenu(null);
      const diff = arrangeArtboardFrames(page.nodes, page.edges, action);
      if (diff.afterNodes.length > 0 || diff.afterEdges.length > 0) {
        if (diff.afterEdges.length > 0) {
          store.batchEditItems(diff.beforeNodes, diff.afterNodes, diff.beforeEdges, diff.afterEdges);
        } else {
          store.batchEditNodes(diff.beforeNodes, diff.afterNodes);
        }
      }
      const focusFrame = diff.targetFrameAfter;
      if (focusFrame) {
        setSelectedNodeIds(new Set([focusFrame.id]));
        setSelectedEdgeIds(new Set());
        requestAnimationFrame(() =>
          canvasRef.current?.animateFitToBounds(
            { minX: focusFrame.x, minY: focusFrame.y, maxX: focusFrame.x + focusFrame.width, maxY: focusFrame.y + focusFrame.height },
            56,
            320
          )
        );
      }
    },
    [page, store]
  );

  // ---- Phase 2 Pro Controls: Format Painter -----------------------------------------------------
  const handleCopyStyle = useCallback(() => {
    if (selectedNodes.length === 0) return;
    setCopiedStyle(extractStyleSnapshot(selectedNodes[0]));
  }, [selectedNodes]);

  const handlePasteStyleToSelection = useCallback(() => {
    if (!copiedStyle || selectedNodes.length === 0) return;
    const unlocked = selectedNodes.filter((n) => !n.locked);
    if (unlocked.length === 0) return;
    store.batchEditNodes(
      unlocked,
      unlocked.map((n) => applyStyleSnapshot(n, copiedStyle))
    );
  }, [copiedStyle, selectedNodes, store]);

  const handleToggleFormatPainter = useCallback(() => {
    if (formatPainterArmed) {
      setFormatPainterArmed(false);
      return;
    }
    if (selectedNodes.length > 0) {
      setCopiedStyle(extractStyleSnapshot(selectedNodes[0]));
      deselectTools();
      setFormatPainterArmed(true);
    } else if (copiedStyle) {
      deselectTools();
      setFormatPainterArmed(true);
    }
  }, [formatPainterArmed, selectedNodes, copiedStyle, deselectTools]);

  const handleApplyFormatPainterToNode = useCallback(
    (targetNodeId: string) => {
      if (!page || !copiedStyle) {
        setFormatPainterArmed(false);
        return;
      }
      const target = page.nodes.find((n) => n.id === targetNodeId);
      if (target && !target.locked) {
        store.editNode(target, applyStyleSnapshot(target, copiedStyle));
        setSelectedNodeIds(new Set([target.id]));
        setSelectedEdgeIds(new Set());
      }
      setFormatPainterArmed(false);
    },
    [page, copiedStyle, store]
  );

  // ---- Phase 2 Pro Controls: Cross-page Canvas Search (Ctrl+F) ----------------------------------
  const searchMatches = useMemo(() => (doc && searchOpen ? searchWhiteboardDocument(doc, searchQuery) : []), [doc, searchOpen, searchQuery]);

  const jumpToSearchMatch = useCallback(
    (match: WhiteboardSearchMatch) => {
      if (!doc) return;
      if (match.pageId !== doc.activePageId) {
        pendingFocusMatchRef.current = match;
        store.setActivePage(match.pageId);
        return;
      }
      if (match.itemKind === "node") {
        setSelectedNodeIds(new Set([match.itemId]));
        setSelectedEdgeIds(new Set());
      } else {
        setSelectedNodeIds(new Set());
        setSelectedEdgeIds(new Set([match.itemId]));
      }
      canvasRef.current?.focusPoint(match.x, match.y, 1);
    },
    [doc, store]
  );

  const handleSearchQueryChange = useCallback(
    (q: string) => {
      setSearchQuery(q);
      setSearchMatchIndex(0);
      if (doc && q.trim()) {
        const hits = searchWhiteboardDocument(doc, q);
        if (hits.length > 0) jumpToSearchMatch(hits[0]);
      }
    },
    [doc, jumpToSearchMatch]
  );

  const handleSearchStep = useCallback(
    (delta: number) => {
      if (searchMatches.length === 0) return;
      const next = (searchMatchIndex + delta + searchMatches.length) % searchMatches.length;
      setSearchMatchIndex(next);
      jumpToSearchMatch(searchMatches[next]);
    },
    [searchMatches, searchMatchIndex, jumpToSearchMatch]
  );

  // ---- Phase 3: Unified Presentation Deck (all Pages + Containment Frames) ----------------------
  const orderedFrames = useMemo(() => getOrderedArtboards(page?.nodes ?? []), [page?.nodes]);
  const presentationDeck = useMemo(() => {
    const pages = doc?.pages ?? [];
    const multiPage = pages.length > 1;
    const slides: (
      | { id: string; kind: "frame"; pageId: string; frame: WhiteboardNode; label: string }
      | { id: string; kind: "page"; pageId: string; label: string }
    )[] = [];
    for (const p of pages) {
      const frames = getOrderedArtboards(p.nodes);
      if (frames.length > 0) {
        frames.forEach((f, idx) => {
          const fname = f.text?.trim() || `Frame ${idx + 1}`;
          slides.push({
            id: `${p.id}::${f.id}`,
            kind: "frame",
            pageId: p.id,
            frame: f,
            label: multiPage ? `${p.name} · ${fname}` : fname,
          });
        });
      } else {
        slides.push({
          id: `page::${p.id}`,
          kind: "page",
          pageId: p.id,
          label: p.name || "Untitled page",
        });
      }
    }
    return slides;
  }, [doc?.pages]);

  const presentationSlides = useMemo(
    () => presentationDeck.map((s) => ({ id: s.id, label: s.label })),
    [presentationDeck]
  );

  const presentationRecorder = useWhiteboardPresentationRecorder({
    whiteboardId,
    whiteboardTitle: doc?.name ?? "Whiteboard Presentation",
    presentMode,
    onLinked: () => void whiteboardLinks?.refresh(),
  });

  const glideToFrame = useCallback(
    (frame: WhiteboardNode, instant = false) => {
      setFocusedSlideFrameId(frame.id);
      canvasRef.current?.animateFitToBounds(
        { minX: frame.x, minY: frame.y, maxX: frame.x + frame.width, maxY: frame.y + frame.height },
        40,
        instant ? 0 : 360
      );
    },
    []
  );

  const selectThumbnailFrame = useCallback(
    (frame: WhiteboardNode) => {
      setSelectedNodeIds(new Set());
      setSelectedEdgeIds(new Set());
      glideToFrame(frame, true);
    },
    [glideToFrame]
  );

  // Only true widescreen presentation decks (e.g. 960x540 slides, imported PPTX/Slides decks)
  // isolate one slide at a time; multi-frame diagrams like System Architecture, Kanban columns,
  // and SWOT quadrants always keep all frames and cross-frame arrows visible together.
  const isSlideDeckPage = useMemo(
    () =>
      orderedFrames.length > 0 &&
      orderedFrames.every((f) => f.width >= 600 && f.width / Math.max(1, f.height) >= 1.25),
    [orderedFrames]
  );
  const isThumbnailSlideMode = !presentMode && slidesViewMode === "thumbnails" && isSlideDeckPage;
  const isSlideIsolatedMode = !presentMode && isSlideDeckPage && (slidesViewMode === "thumbnails" || slideFocusLocked);

  const selectSlideFrame = useCallback(
    (frame: WhiteboardNode, forceInstant = false) => {
      if (forceInstant || isSlideIsolatedMode) {
        setSelectedNodeIds(new Set());
        setSelectedEdgeIds(new Set());
        glideToFrame(frame, true);
      } else {
        glideToFrame(frame, false);
      }
    },
    [glideToFrame, isSlideIsolatedMode]
  );

  const activeSlideFrameId = useMemo(() => {
    if (orderedFrames.length === 0) return null;
    if (isSlideIsolatedMode) {
      if (focusedSlideFrameId && orderedFrames.some((f) => f.id === focusedSlideFrameId)) {
        return focusedSlideFrameId;
      }
      return orderedFrames[0].id;
    }
    const centerDocX = (viewportSize.width / 2 - pan.x) / Math.max(0.05, zoom);
    const centerDocY = (viewportSize.height / 2 - pan.y) / Math.max(0.05, zoom);
    for (const f of orderedFrames) {
      if (
        centerDocX >= f.x &&
        centerDocX <= f.x + f.width &&
        centerDocY >= f.y &&
        centerDocY <= f.y + f.height
      ) {
        return f.id;
      }
    }
    let bestId = orderedFrames[0].id;
    let bestDist = Infinity;
    for (const f of orderedFrames) {
      const dx = f.x + f.width / 2 - centerDocX;
      const dy = f.y + f.height / 2 - centerDocY;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        bestId = f.id;
      }
    }
    return bestId;
  }, [orderedFrames, isSlideIsolatedMode, focusedSlideFrameId, viewportSize.width, viewportSize.height, pan.x, pan.y, zoom]);

  // Keep the active pill visible in the bottom Slide names bar when navigating with keyboard arrows.
  useEffect(() => {
    if (presentMode || slidesViewMode !== "strip" || !activeSlideFrameId) return;
    const container = slideNamesBarRef.current;
    if (!container) return;
    const pill = container.querySelector(`[data-slide-pill-id="${CSS.escape(activeSlideFrameId)}"]`);
    if (pill instanceof HTMLElement) {
      pill.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [presentMode, slidesViewMode, activeSlideFrameId]);

  // Snap cleanly to the focused slide whenever entering Thumbnail View OR toggling Single-Slide
  // Lock ON so only that slide fills the viewport with zero peeking neighbors.
  const prevIsolatedModeRef = useRef(false);
  useEffect(() => {
    if (isSlideIsolatedMode && !prevIsolatedModeRef.current) {
      if (isThumbnailSlideMode) setShowMinimap(false);
      const target =
        orderedFrames.find((f) => f.id === activeSlideFrameId) ?? orderedFrames[0];
      if (target) {
        setFocusedSlideFrameId(target.id);
        requestAnimationFrame(() => glideToFrame(target, true));
      }
    }
    prevIsolatedModeRef.current = isSlideIsolatedMode;
  }, [isSlideIsolatedMode, isThumbnailSlideMode, orderedFrames, activeSlideFrameId, glideToFrame]);

  // Matches a PowerPoint speaker-note sticky note tucked directly below a slide frame
  // (same geometry convention whiteboardPptxExport.ts uses when exporting notesSlideN.xml).
  const isSpeakerNoteForFrame = useCallback(
    (n: WhiteboardNode, f: WhiteboardNode): boolean =>
      n.shapeType === "note" &&
      n.x + n.width > f.x &&
      n.x < f.x + f.width &&
      n.y >= f.y + f.height - 12 &&
      n.y <= f.y + f.height + 160,
    []
  );

  // Single-slide isolation:
  //   - In Thumbnail View or when Single-Slide Lock is enabled, show ONLY the active/clicked slide
  //     (plus its own speaker note below the frame, never leaking notes from other slides).
  //   - In Presentation Mode when presenting a frame slide, also hide the active slide's speaker
  //     note from the projected stage so the audience/recording never sees it — the presenter reads
  //     it in the docked Presenter Notes strip inside WhiteboardPresentationBar instead.
  const canvasPage = useMemo<WhiteboardPage | null>(() => {
    if (!page) return null;
    let isolatedFrameId: string | null = null;
    if (presentMode) {
      const cur = presentationDeck[Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex))];
      if (cur && cur.kind === "frame" && cur.pageId === page.id) {
        isolatedFrameId = cur.frame.id;
      }
    } else if (isSlideIsolatedMode && activeSlideFrameId) {
      isolatedFrameId = activeSlideFrameId;
    }
    if (!isolatedFrameId) return page;
    const activeFrame = orderedFrames.find((f) => f.id === isolatedFrameId) ?? null;
    const otherFrames = orderedFrames.filter((f) => f.id !== isolatedFrameId);
    const inOtherFrame = (cx: number, cy: number) =>
      otherFrames.some(
        (f) => cx >= f.x - 4 && cx <= f.x + f.width + 4 && cy >= f.y - 4 && cy <= f.y + f.height + 4
      );
    const otherFrameIds = new Set(otherFrames.map((f) => f.id));
    const visibleNodes = page.nodes.filter((n) => {
      if (otherFrameIds.has(n.id)) return false;
      if (n.shapeType === "artboard") return true;
      if (otherFrames.some((f) => isSpeakerNoteForFrame(n, f))) return false;
      if (presentMode && activeFrame && isSpeakerNoteForFrame(n, activeFrame)) return false;
      return !inOtherFrame(n.x + n.width / 2, n.y + n.height / 2);
    });
    const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
    const nodesById = new Map(page.nodes.map((n) => [n.id, n]));
    const visibleEdges = page.edges.filter((ed) => {
      if (ed.source.nodeId && !visibleNodeIds.has(ed.source.nodeId)) return false;
      if (ed.target.nodeId && !visibleNodeIds.has(ed.target.nodeId)) return false;
      const pts = resolveEdgeEndpoints(ed, nodesById);
      return !inOtherFrame((pts.source.x + pts.target.x) / 2, (pts.source.y + pts.target.y) / 2);
    });
    return { ...page, nodes: visibleNodes, edges: visibleEdges };
  }, [page, presentMode, presentationDeck, presentSlideIndex, isSlideIsolatedMode, activeSlideFrameId, orderedFrames, isSpeakerNoteForFrame]);

  // Presenter notes for the currently active slide in Presentation Mode (shown cleanly inside
  // WhiteboardPresentationBar below the captured stage rectangle).
  const activePresentSpeakerNotes = useMemo<string>(() => {
    if (!presentMode || !page) return "";
    const cur = presentationDeck[Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex))];
    if (!cur || cur.kind !== "frame" || cur.pageId !== page.id) return "";
    const notes: string[] = [];
    for (const n of page.nodes) {
      if (n.id === cur.frame.id || !n.text.trim()) continue;
      if (isSpeakerNoteForFrame(n, cur.frame)) {
        const cleaned = n.text.replace(/^Speaker notes:\s*\n?/i, "").trim();
        if (cleaned) notes.push(cleaned);
      }
    }
    return notes.join("\n\n");
  }, [presentMode, page, presentationDeck, presentSlideIndex, isSpeakerNoteForFrame]);

  const activePresentEntry = useMemo(() => {
    if (!presentMode || presentationDeck.length === 0) return undefined;
    return presentationDeck[Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex))];
  }, [presentMode, presentationDeck, presentSlideIndex]);

  const activePresentFrame = activePresentEntry?.kind === "frame" ? activePresentEntry.frame : undefined;
  const activeSlideMaxBuildStep = useMemo(
    () => (presentMode && canvasPage ? getSlideMaxBuildStep(canvasPage.nodes) : 0),
    [presentMode, canvasPage]
  );

  const playSlideTransition = useCallback(
    (direction: 1 | -1) => {
      const el = stageAnimRef.current;
      if (!el || typeof el.animate !== "function") return;
      stageAnimHandleRef.current?.cancel();
      stageBlurAnimHandleRef.current?.cancel();

      // Prefer the slide's own imported PowerPoint transition if present; otherwise fall back to
      // global Slideshow Settings.
      const pptTrans = activePresentFrame?.slideTransition;
      const effectiveTransition =
        pptTrans ??
        ({
          type:
            slideshowSettings.transition === "slide"
              ? "push"
              : slideshowSettings.transition === "blur"
                ? "dissolve"
                : slideshowSettings.transition,
          durationMs: Math.max(180, Math.min(1200, slideshowSettings.transitionDurationMs || 420)),
        } as const);

      const built = buildSlideTransitionKeyframes(effectiveTransition, direction);
      if (!built) return;

      if (built.veilKeyframes) {
        const veil = stageBlurVeilRef.current;
        if (veil && typeof veil.animate === "function") {
          veil.style.backgroundColor = built.veilColor ?? "";
          stageBlurAnimHandleRef.current = veil.animate(built.veilKeyframes, {
            duration: built.durationMs,
            easing: built.easing,
            fill: "none",
          });
        }
      }
      stageAnimHandleRef.current = el.animate(built.keyframes, {
        duration: built.durationMs,
        easing: built.easing,
        fill: "none",
      });
    },
    [activePresentFrame?.slideTransition, slideshowSettings.transition, slideshowSettings.transitionDurationMs]
  );

  const fitCurrentPresentSlide = useCallback(
    (slide: (typeof presentationDeck)[number] | undefined) => {
      if (!slide || !page || slide.pageId !== page.id) return;
      if (slide.kind === "frame") {
        setFocusedSlideFrameId(slide.frame.id);
        canvasRef.current?.animateFitToBounds(
          {
            minX: slide.frame.x,
            minY: slide.frame.y,
            maxX: slide.frame.x + slide.frame.width,
            maxY: slide.frame.y + slide.frame.height,
          },
          16,
          0
        );
      } else if (page.nodes.length > 0 || page.edges.length > 0) {
        canvasRef.current?.animateFitToBounds(computeContentBounds(page), 32, 0);
      } else {
        canvasRef.current?.resetView();
      }
    },
    [page]
  );

  // Synchronously snap cross-page presentation slide bounds AND fire armed slide transitions
  // inside useLayoutEffect (after React mutates the DOM and BEFORE the browser paints frame 0),
  // so both same-page and cross-page slides animate purely on the GPU compositor from frame 0.
  useLayoutEffect(() => {
    if (!presentMode) return;
    const pendingSlide = pendingPresentSlideRef.current;
    if (pendingSlide && page && pendingSlide.pageId === page.id) {
      pendingPresentSlideRef.current = null;
      fitCurrentPresentSlide(pendingSlide);
      return;
    }
    const pending = pendingTransitionRef.current;
    if (!pending || pendingPresentSlideRef.current) return;
    pendingTransitionRef.current = null;
    playSlideTransition(pending.direction);
  }, [presentMode, presentSlideIndex, page, zoom, pan.x, pan.y, fitCurrentPresentSlide, playSlideTransition]);

  const goToPresentSlide = useCallback(
    (index: number, instant = false) => {
      if (!page || presentationDeck.length === 0) return;
      const total = presentationDeck.length;
      const prevIdx = presentSlideIndexRef.current;
      const targetIndex = slideshowSettings.loop
        ? ((index % total) + total) % total
        : Math.max(0, Math.min(total - 1, index));
      const slide = presentationDeck[targetIndex];
      const direction: 1 | -1 = index < prevIdx ? -1 : 1;
      if (!instant && targetIndex !== prevIdx) {
        pendingTransitionRef.current = { direction };
      } else {
        pendingTransitionRef.current = null;
      }
      setPresentSlideIndex(targetIndex);
      setPresentBuildStep(0);
      if (autoProgressBarRef.current) {
        autoProgressBarRef.current.style.transform = "scaleX(0)";
      }
      presentationRecorder.recordSlideVisit(slide.label);
      if (slide.pageId !== page.id) {
        pendingPresentSlideRef.current = slide;
        store.setActivePage(slide.pageId);
        return;
      }
      fitCurrentPresentSlide(slide);
    },
    [page, presentationDeck, slideshowSettings.loop, store, fitCurrentPresentSlide, presentationRecorder]
  );

  // Keep a ref to goToPresentSlide so the auto-slideshow interval never resets on unrelated re-renders.
  const goToPresentSlideRef = useRef(goToPresentSlide);
  goToPresentSlideRef.current = goToPresentSlide;

  // Steps through on-slide PowerPoint click-build animations first, then advances to the next slide.
  const advancePresentStep = useCallback(() => {
    if (presentBuildStepRef.current < activeSlideMaxBuildStep) {
      setPresentBuildStep((s) => Math.min(activeSlideMaxBuildStep, s + 1));
      return;
    }
    goToPresentSlideRef.current(presentSlideIndexRef.current + 1, false);
  }, [activeSlideMaxBuildStep]);

  const retreatPresentStep = useCallback(() => {
    if (presentBuildStepRef.current > 0) {
      setPresentBuildStep((s) => Math.max(0, s - 1));
      return;
    }
    goToPresentSlideRef.current(presentSlideIndexRef.current - 1, false);
  }, []);

  const advancePresentStepRef = useRef(advancePresentStep);
  advancePresentStepRef.current = advancePresentStep;

  const enterPresentMode = useCallback(
    (startIndex?: number, settingsOverride?: SlideshowSettings) => {
      if (!page) return;
      const cfg = settingsOverride ?? slideshowSettings;
      let defaultIndex = 0;
      if (startIndex !== undefined) {
        defaultIndex = startIndex;
      } else if (cfg.startFrom === "first") {
        defaultIndex = 0;
      } else {
        const activeFrameDeckIdx = activeSlideFrameId
          ? presentationDeck.findIndex((s) => s.kind === "frame" && s.frame.id === activeSlideFrameId)
          : -1;
        defaultIndex =
          activeFrameDeckIdx >= 0
            ? activeFrameDeckIdx
            : Math.max(
                0,
                presentationDeck.findIndex((s) => s.pageId === page.id)
              );
      }
      deselectTools();
      setPresentMenuOpen(false);
      setStudyMode(false);
      setSearchOpen(false);
      setTopicDrawerNodeId(null);
      setShowLayerPanel(false);
      setShowAnimationPanel(false);
      setSelectedNodeIds(new Set());
      setSelectedEdgeIds(new Set());
      setAutoSlidePaused(false);
      if (autoProgressBarRef.current) autoProgressBarRef.current.style.transform = "scaleX(0)";
      setPresentSlideIndex(defaultIndex);
      setPresentBuildStep(0);
      setPresentMode(true);
      requestAnimationFrame(() => {
        goToPresentSlideRef.current(defaultIndex, true);
      });
    },
    [page, slideshowSettings, activeSlideFrameId, presentationDeck, deselectTools]
  );

  const exitPresentMode = useCallback(() => {
    if (presentationRecorder.isActive) {
      void presentationRecorder.stop();
    }
    stageAnimHandleRef.current?.cancel();
    stageBlurAnimHandleRef.current?.cancel();
    pendingTransitionRef.current = null;
    setPresentMode(false);
    setAutoSlidePaused(false);
    if (autoProgressBarRef.current) autoProgressBarRef.current.style.transform = "scaleX(0)";
    deselectTools();
  }, [deselectTools, presentationRecorder]);

  // Notify Dashboard so entering Presentation Mode auto-closes the opened sidebar, hides the
  // bottom dock, and enters fullscreen (like the Video Player fullscreen), and restores on exit.
  const onPresentingChangeRef = useRef(onPresentingChange);
  onPresentingChangeRef.current = onPresentingChange;
  useEffect(() => {
    onPresentingChangeRef.current?.(presentMode, slideshowSettings.autoFullscreen);
  }, [presentMode, slideshowSettings.autoFullscreen]);
  useEffect(() => {
    return () => {
      onPresentingChangeRef.current?.(false, false);
    };
  }, []);

  // Re-fit the active presentation slide ONLY when entering presentation mode or when the viewport
  // actually resizes (sidebar auto-closing, bottom dock hiding, or OS fullscreen completing).
  // Intentionally excludes `presentSlideIndex` so normal slide stepping never triggers mid-transition
  // re-fit jitter at 140ms / 360ms.
  useEffect(() => {
    if (!presentMode || !page || presentationDeck.length === 0) return;
    const fitActive = () => {
      const idx = Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndexRef.current));
      const cur = presentationDeck[idx];
      if (cur && cur.pageId === page.id) fitCurrentPresentSlide(cur);
    };
    const raf = requestAnimationFrame(fitActive);
    const settle1 = window.setTimeout(fitActive, 140);
    const settle2 = window.setTimeout(fitActive, 360);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle1);
      window.clearTimeout(settle2);
    };
  }, [presentMode, viewportSize.width, viewportSize.height, page?.id, presentationDeck.length, fitCurrentPresentSlide]);

  // Auto-slideshow timer (also honors imported PowerPoint per-slide `advanceAfterMs` timing)
  useEffect(() => {
    const bar = autoProgressBarRef.current;
    const slideAutoMs = activePresentFrame?.slideTransition?.advanceAfterMs;
    const autoEnabled = slideshowSettings.autoAdvance || Boolean(slideAutoMs && slideAutoMs > 0);
    if (
      !presentMode ||
      !autoEnabled ||
      autoSlidePaused ||
      slideshowSettingsOpen ||
      (presentationDeck.length <= 1 && activeSlideMaxBuildStep === 0)
    ) {
      if (bar) bar.style.transform = "scaleX(0)";
      return;
    }
    const atLastWithoutLoop =
      !slideshowSettings.loop &&
      presentSlideIndex >= presentationDeck.length - 1 &&
      presentBuildStep >= activeSlideMaxBuildStep;
    if (atLastWithoutLoop) {
      if (bar) bar.style.transform = "scaleX(1)";
      return;
    }
    const durationMs =
      slideAutoMs && slideAutoMs > 0 && !slideshowSettings.autoAdvance
        ? Math.max(500, slideAutoMs)
        : Math.max(1000, slideshowSettings.intervalSeconds * 1000);
    const startedAt = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - startedAt) / durationMs));
      if (autoProgressBarRef.current) {
        autoProgressBarRef.current.style.transform = `scaleX(${p})`;
      }
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
    const advanceTimer = window.setTimeout(() => {
      advancePresentStepRef.current();
    }, durationMs);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(advanceTimer);
    };
  }, [
    presentMode,
    slideshowSettings.autoAdvance,
    slideshowSettings.intervalSeconds,
    slideshowSettings.loop,
    autoSlidePaused,
    slideshowSettingsOpen,
    presentationDeck.length,
    presentSlideIndex,
    presentBuildStep,
    activeSlideMaxBuildStep,
    activePresentFrame?.slideTransition?.advanceAfterMs,
  ]);

  // ---- Briefcast Transfer phone remote for Slide Presentation Mode ------------------------------
  // Broadcasts the current presentation slide, next slide title, speaker notes (from any sticky
  // note tucked beneath the slide frame), live slide preview snapshot, and laser/pen tool state to
  // paired phones, and handles slide navigation + live remote laser/pen touchpad & air-pointer input.
  const slidePreviewCacheRef = useRef<Map<string, { dataUrl: string; aspect: number }>>(new Map());
  const latestSlidePayloadRef = useRef<Record<string, unknown> | null>(null);
  const remotePenPointsRef = useRef<{ x: number; y: number }[]>([]);

  const getPresentSlideBounds = useCallback(
    (
      slideItem: (typeof presentationDeck)[number] | undefined,
      slidePage: WhiteboardPage | undefined
    ) => computePresentSlideBounds(slideItem, slidePage),
    []
  );

  useEffect(() => {
    if (!presentMode || presentationDeck.length === 0) {
      latestSlidePayloadRef.current = null;
      remotePenPointsRef.current = [];
      canvasRef.current?.releaseRemoteLaser();
      canvasRef.current?.releaseRemoteSpotlight();
      canvasRef.current?.setRemoteFreehandPreview(null);
      setSpotlightArmed(false);
      void broadcastToPhones("slide_state", { active: false });
      return;
    }
    const clampedIdx = Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex));
    const cur = presentationDeck[clampedIdx];
    const slidePage = doc?.pages.find((p) => p.id === cur.pageId);
    let notes = "";
    if (cur.kind === "frame" && slidePage) {
      const f = cur.frame;
      const noteNode = slidePage.nodes.find(
        (n) =>
          n.shapeType === "note" &&
          n.text.trim().length > 0 &&
          n.x + n.width > f.x &&
          n.x < f.x + f.width &&
          n.y >= f.y + f.height - 12 &&
          n.y <= f.y + f.height + 160
      );
      if (noteNode) {
        notes = noteNode.text.replace(/^Speaker notes:\s*\n?/i, "").trim();
      }
    }
    const bounds = getPresentSlideBounds(cur, slidePage);
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const aspect = Math.max(0.4, Math.min(3.2, bw / bh));
    const lastNodeId = slidePage?.nodes[slidePage.nodes.length - 1]?.id ?? "";
    const previewKey = `${cur.id}:${slidePage?.nodes.length ?? 0}:${slidePage?.edges.length ?? 0}:${lastNodeId}:${activeCanvasTheme.bg}`;
    const cached = slidePreviewCacheRef.current.get(previewKey);

    const hasSlideInk = findSlideFreehandInkNodes(cur, slidePage).length > 0;

    const payload: Record<string, unknown> = {
      active: true,
      deckTitle: doc?.name ?? "Presentation",
      index: clampedIdx,
      total: presentationDeck.length,
      slideTitle: cur.label,
      nextSlideTitle: presentationDeck[clampedIdx + 1]?.label ?? null,
      notes,
      slides: presentationDeck.map((s) => s.label),
      laser: laserArmed,
      spotlight: spotlightArmed,
      pen: armedShapeType === "freehand",
      penColor,
      canUndo: store.canUndo,
      hasSlideInk,
      aspect,
      ...(cached ? { preview: cached.dataUrl } : {}),
    };
    latestSlidePayloadRef.current = payload;
    void broadcastToPhones("slide_state", payload);

    if (cached || !slidePage) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void renderWhiteboardToCanvas(slidePage, 560, imageSrcFor, bounds, 1, activeCanvasTheme.bg)
        .then((canvas) => {
          if (cancelled) return;
          const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
          const cache = slidePreviewCacheRef.current;
          cache.set(previewKey, { dataUrl, aspect });
          if (cache.size > 12) {
            const firstKey = cache.keys().next().value;
            if (firstKey !== undefined) cache.delete(firstKey);
          }
          if (latestSlidePayloadRef.current) {
            const updated = { ...latestSlidePayloadRef.current, preview: dataUrl, aspect };
            latestSlidePayloadRef.current = updated;
            void broadcastToPhones("slide_state", updated);
          }
        })
        .catch(() => {});
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    presentMode,
    presentSlideIndex,
    presentationDeck,
    doc,
    laserArmed,
    spotlightArmed,
    armedShapeType,
    penColor,
    store.canUndo,
    activeCanvasTheme.bg,
    imageSrcFor,
    getPresentSlideBounds,
  ]);

  // Clear the phone's presenter card if the user navigates away from the whiteboard altogether.
  useEffect(
    () => () => {
      void broadcastToPhones("slide_state", { active: false });
    },
    []
  );

  const slideRemoteRef = useRef<(action: string, value?: unknown) => void>(() => {});
  slideRemoteRef.current = (action, value) => {
    if (!presentMode) return;
    const mapRemotePoint = (val: unknown): { x: number; y: number; start?: boolean } | null => {
      const clampedIdx = Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex));
      const cur = presentationDeck[clampedIdx];
      const slidePage = doc?.pages.find((p) => p.id === cur?.pageId);
      const bounds = getPresentSlideBounds(cur, slidePage);
      return mapNormalizedRemotePoint(val, bounds);
    };
    const clearRemoteStrokeState = () => {
      remotePenPointsRef.current = [];
      canvasRef.current?.releaseRemoteLaser();
      canvasRef.current?.releaseRemoteSpotlight();
      canvasRef.current?.setRemoteFreehandPreview(null);
    };

    switch (action) {
      case "slide.next":
        clearRemoteStrokeState();
        advancePresentStep();
        break;
      case "slide.prev":
        clearRemoteStrokeState();
        retreatPresentStep();
        break;
      case "slide.jump": {
        const target = Number(value);
        if (Number.isFinite(target)) {
          clearRemoteStrokeState();
          goToPresentSlide(Math.round(target));
        }
        break;
      }
      case "slide.laser":
        remotePenPointsRef.current = [];
        canvasRef.current?.releaseRemoteSpotlight();
        canvasRef.current?.setRemoteFreehandPreview(null);
        setArmedShapeType(null);
        setSpotlightArmed(false);
        setLaserArmed((v) => !v);
        break;
      case "slide.laser.move": {
        const pt = mapRemotePoint(value);
        if (!pt) break;
        if (!laserArmed) {
          setArmedShapeType(null);
          setSpotlightArmed(false);
          setLaserArmed(true);
        }
        canvasRef.current?.pushRemoteLaser(pt.x, pt.y, pt.start);
        break;
      }
      case "slide.laser.up":
        canvasRef.current?.releaseRemoteLaser();
        break;
      case "slide.spotlight":
        remotePenPointsRef.current = [];
        canvasRef.current?.releaseRemoteLaser();
        canvasRef.current?.setRemoteFreehandPreview(null);
        setArmedShapeType(null);
        setLaserArmed(false);
        setSpotlightArmed((v) => !v);
        break;
      case "slide.spotlight.move": {
        const pt = mapRemotePoint(value);
        if (!pt) break;
        if (!spotlightArmed) {
          setArmedShapeType(null);
          setLaserArmed(false);
          setSpotlightArmed(true);
        }
        canvasRef.current?.pushRemoteSpotlight(pt.x, pt.y);
        break;
      }
      case "slide.spotlight.up":
        canvasRef.current?.releaseRemoteSpotlight();
        break;
      case "slide.pen":
        canvasRef.current?.releaseRemoteLaser();
        canvasRef.current?.releaseRemoteSpotlight();
        remotePenPointsRef.current = [];
        canvasRef.current?.setRemoteFreehandPreview(null);
        setLaserArmed(false);
        setSpotlightArmed(false);
        setArmedShapeType((prev) => (prev === "freehand" ? null : "freehand"));
        break;
      case "slide.pen.start": {
        const pt = mapRemotePoint(value);
        if (!pt) break;
        if (armedShapeType !== "freehand") {
          setLaserArmed(false);
          setSpotlightArmed(false);
          setArmedShapeType("freehand");
        }
        remotePenPointsRef.current = [{ x: pt.x, y: pt.y }];
        canvasRef.current?.setRemoteFreehandPreview(remotePenPointsRef.current);
        break;
      }
      case "slide.pen.move": {
        const pt = mapRemotePoint(value);
        if (!pt) break;
        const pts = remotePenPointsRef.current;
        if (pts.length === 0) {
          remotePenPointsRef.current = [{ x: pt.x, y: pt.y }];
        } else {
          const prev = pts[pts.length - 1];
          if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 1.5) break;
          pts.push({ x: pt.x, y: pt.y });
        }
        canvasRef.current?.setRemoteFreehandPreview([...remotePenPointsRef.current]);
        break;
      }
      case "slide.pen.end": {
        const pt = mapRemotePoint(value);
        const pts = [...remotePenPointsRef.current];
        if (pt && (pts.length === 0 || Math.hypot(pt.x - pts[pts.length - 1].x, pt.y - pts[pts.length - 1].y) >= 1)) {
          pts.push({ x: pt.x, y: pt.y });
        }
        remotePenPointsRef.current = [];
        canvasRef.current?.commitRemoteFreehand(pts);
        break;
      }
      case "slide.pen.color": {
        const color =
          typeof value === "string"
            ? value
            : value && typeof value === "object" && typeof (value as Record<string, unknown>).color === "string"
              ? String((value as Record<string, unknown>).color)
              : null;
        if (color && /^#[0-9a-fA-F]{3,8}$/.test(color)) {
          setPenHighlighter(false);
          setPenColor(color);
        }
        break;
      }
      case "slide.pen.clear": {
        const clampedIdx = Math.max(0, Math.min(presentationDeck.length - 1, presentSlideIndex));
        const cur = presentationDeck[clampedIdx];
        const slidePage = doc?.pages.find((p) => p.id === cur?.pageId);
        const inkNodes = findSlideFreehandInkNodes(cur, slidePage);
        if (inkNodes.length > 0) {
          store.deleteItems(inkNodes);
        }
        break;
      }
      case "slide.undo":
        store.undo();
        break;
      case "slide.exit":
        clearRemoteStrokeState();
        exitPresentMode();
        break;
    }
  };

  useEffect(() => {
    if (!presentMode) return;
    return onPhoneRemote((cmd) => {
      if (cmd.action.startsWith("slide.")) {
        slideRemoteRef.current(cmd.action, cmd.value);
      }
    });
  }, [presentMode]);

  const insertTemplateOntoPage = useCallback(
    (templateId: WhiteboardTemplateId) => {
      const rect = canvasHostRef.current?.getBoundingClientRect();
      const center = rect
        ? { x: (rect.width / 2 - pan.x) / zoom, y: (rect.height / 2 - pan.y) / zoom }
        : { x: 0, y: 0 };
      const built = buildTemplatePageContent(templateId, Math.round(center.x - 280), Math.round(center.y - 180));
      if (built.nodes.length === 0 && built.edges.length === 0) return;
      store.pasteItems(built.nodes, built.edges);
      setSelectedNodeIds(new Set(built.nodes.map((n) => n.id)));
      setSelectedEdgeIds(new Set());
    },
    [store, pan, zoom]
  );

  const zoomToSelection = useCallback(() => {
    if (selectedNodes.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of selectedNodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.width > maxX) maxX = n.x + n.width;
      if (n.y + n.height > maxY) maxY = n.y + n.height;
    }
    canvasRef.current?.animateFitToBounds({ minX, minY, maxX, maxY }, 72, 320);
  }, [selectedNodes]);

  const handleSwitchShape = useCallback(
    (targetShape: WhiteboardShapeType, overrides?: Partial<WhiteboardNode>) => {
      const diff = switchNodesShapeType(selectedNodes, targetShape, overrides);
      if (diff.after.length > 0) store.batchEditNodes(diff.before, diff.after);
      setContextMenu(null);
    },
    [selectedNodes, store]
  );

  const handleExportFramePng = useCallback(
    async (frame: WhiteboardNode) => {
      if (!doc || !page) return;
      setContextMenu(null);
      setExportingSelection(true);
      setExportError(null);
      try {
        const canvas = await renderWhiteboardToCanvas(
          page,
          undefined,
          imageSrcFor,
          { minX: frame.x, minY: frame.y, maxX: frame.x + frame.width, maxY: frame.y + frame.height },
          2
        );
        const bytes = await canvasToPngBytes(canvas);
        const safeName = (frame.text?.trim() || doc.name.trim() || "Frame").replace(/[^a-zA-Z0-9 _-]/g, "_");
        const destPath = await saveFileDialog({ defaultPath: `${safeName}.png`, filters: [{ name: "PNG Image", extensions: ["png"] }] });
        if (!destPath) return;
        await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to export frame:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setExportingSelection(false);
      }
    },
    [doc, page, imageSrcFor]
  );

  const handleReorder = useCallback(
    (action: LayerReorderAction) => {
      if (!page || (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0)) return;
      const selectedIds = new Set<string>([...selectedNodeIds, ...selectedEdgeIds]);
      const reordered = reorderPageItems(page, selectedIds, action);
      store.reorderItems(reordered.nodes, reordered.edges);
    },
    [page, selectedNodeIds, selectedEdgeIds, store]
  );

  const handleDragReorder = useCallback(
    (draggedId: string, targetId: string) => {
      if (!page || draggedId === targetId) return;
      const reordered = reorderPageItemsByDrag(page, draggedId, targetId);
      store.reorderItems(reordered.nodes, reordered.edges);
    },
    [page, store]
  );

  const handleStepReorderItem = useCallback(
    (id: string, direction: "forward" | "backward") => {
      if (!page) return;
      const reordered = reorderPageItems(page, new Set([id]), direction);
      store.reorderItems(reordered.nodes, reordered.edges);
    },
    [page, store]
  );

  const handleSelectLayerItem = useCallback(
    (id: string, kind: "node" | "edge", multi: boolean) => {
      if (multi) {
        if (kind === "node") {
          setSelectedNodeIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        } else {
          setSelectedEdgeIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        }
      } else {
        if (kind === "node") {
          setSelectedNodeIds(new Set([id]));
          setSelectedEdgeIds(new Set());
        } else {
          setSelectedEdgeIds(new Set([id]));
          setSelectedNodeIds(new Set());
        }
      }
    },
    []
  );

  const handleToggleLockItem = useCallback(
    (id: string, kind: "node" | "edge") => {
      if (!page) return;
      if (kind === "node") {
        const node = page.nodes.find((n) => n.id === id);
        if (node) store.editNode(node, { ...node, locked: !node.locked });
      } else {
        const edge = page.edges.find((e) => e.id === id);
        if (edge) store.editEdge(edge, { ...edge, locked: !edge.locked });
      }
    },
    [page, store]
  );

  const handleDeleteLayerItem = useCallback(
    (id: string, kind: "node" | "edge") => {
      if (!page) return;
      if (kind === "node") {
        const node = page.nodes.find((n) => n.id === id);
        if (node) {
          store.deleteNode(node);
          setSelectedNodeIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
      } else {
        const edge = page.edges.find((e) => e.id === id);
        if (edge) {
          store.deleteEdge(edge);
          setSelectedEdgeIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
      }
    },
    [page, store]
  );

  // Group/Ungroup are plain batchEditNodes calls that set/clear WhiteboardNode.groupId - no
  // dedicated command type needed (see that field's own doc comment), which also means they're
  // undo-tracked for free the same way any other multi-node style edit already is.
  // Selected connectors join the group too, so a free-floating line (a divider, a pitch's halfway
  // line) moves and flips with the shapes around it instead of being left behind.
  const handleGroup = useCallback(() => {
    if (selectedNodes.length + selectedEdges.length < 2) return;
    const groupId = crypto.randomUUID();
    store.batchEditItems(
      selectedNodes,
      selectedNodes.map((n) => ({ ...n, groupId })),
      selectedEdges,
      selectedEdges.map((e) => ({ ...e, groupId }))
    );
  }, [selectedNodes, selectedEdges, store]);

  const handleUngroup = useCallback(() => {
    const groupedNodes = selectedNodes.filter((n) => n.groupId);
    const groupedEdges = selectedEdges.filter((e) => e.groupId);
    if (groupedNodes.length === 0 && groupedEdges.length === 0) return;
    store.batchEditItems(
      groupedNodes,
      groupedNodes.map((n) => ({ ...n, groupId: undefined })),
      groupedEdges,
      groupedEdges.map((e) => ({ ...e, groupId: undefined }))
    );
  }, [selectedNodes, selectedEdges, store]);

  const handleDuplicateNode = useCallback(
    (node: WhiteboardNode) => {
      const copy: WhiteboardNode = { ...node, id: crypto.randomUUID(), x: node.x + 24, y: node.y + 24, createdAt: Date.now(), updatedAt: Date.now() };
      store.addNode(copy);
      setSelectedNodeIds(new Set([copy.id]));
      setSelectedEdgeIds(new Set());
    },
    [store]
  );

  const handleDuplicateEdge = useCallback(
    (edge: WhiteboardEdge) => {
      const nodesById = new Map((page?.nodes ?? []).map((n) => [n.id, n]));
      const resolved = resolveEdgeEndpoints(edge, nodesById);
      const now = Date.now();
      const copy: WhiteboardEdge = {
        ...edge,
        id: crypto.randomUUID(),
        source: { x: resolved.source.x + 24, y: resolved.source.y + 24 },
        target: { x: resolved.target.x + 24, y: resolved.target.y + 24 },
        waypoints: edge.waypoints?.map((wp) => ({ x: wp.x + 24, y: wp.y + 24 })),
        createdAt: now,
        updatedAt: now,
      };
      store.addEdge(copy);
      setSelectedNodeIds(new Set());
      setSelectedEdgeIds(new Set([copy.id]));
    },
    [page, store]
  );

  const handleSelectionChange = useCallback((nodeIds: Set<string>, edgeIds: Set<string>) => {
    setSelectedNodeIds(nodeIds);
    setSelectedEdgeIds(edgeIds);
  }, []);

  // ---- Clipboard (Ctrl+C / Ctrl+V) ----------------------------------------------------------------
  // In-memory only (never the OS clipboard) - a plain ref rather than state since copying never
  // needs to trigger a render, and a ref survives page switches for free (it lives on this
  // component, not on any one page), which is exactly what lets "copy on page A, switch to page B,
  // paste" work with no extra plumbing (see useWhiteboardStore.ts's own doc comment on why every
  // mutator otherwise only ever targets whichever page is currently active).
  const clipboardRef = useRef<{ nodes: WhiteboardNode[]; edges: WhiteboardEdge[] } | null>(null);
  // How many times the CURRENT clipboard contents have been pasted so far - each paste offsets by
  // one more step than the last (24px, 48px, 72px, ...) so repeatedly pressing Ctrl+V cascades the
  // copies down-right instead of stacking every paste exactly on top of the last one. Reset to 0 by
  // every fresh copy (handleCopy below) so a new Ctrl+C always starts its own cascade over from the
  // first paste's +24/+24 - the same offset handleDuplicateNode already uses for its own single-node
  // copy, kept identical here for a consistent "cloned things land 24px down-right" feel.
  const pasteCountRef = useRef(0);

  const handleCopy = useCallback(() => {
    if (!page || (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0)) return;
    const nodes = page.nodes.filter((n) => selectedNodeIds.has(n.id));
    const nodesById = new Map(page.nodes.map((n) => [n.id, n]));
    // Also copy any edge BETWEEN two copied nodes (not just ones explicitly selected) - pasting a
    // copied group should keep the connectors that ran between its own members, the same
    // expectation copy/paste of a diagram fragment in draw.io itself sets.
    // When an edge is copied WITHOUT one or both of its attached endpoint nodes, resolve that
    // endpoint to its world coordinates so pasting/duplicating the edge creates a free-floating copy.
    const edges = page.edges
      .filter(
        (e) =>
          selectedEdgeIds.has(e.id) ||
          (!!e.source.nodeId && selectedNodeIds.has(e.source.nodeId) && !!e.target.nodeId && selectedNodeIds.has(e.target.nodeId))
      )
      .map((e) => {
        const resolved = resolveEdgeEndpoints(e, nodesById);
        const keepSourceNode = !!e.source.nodeId && selectedNodeIds.has(e.source.nodeId);
        const keepTargetNode = !!e.target.nodeId && selectedNodeIds.has(e.target.nodeId);
        return {
          ...e,
          source: keepSourceNode ? e.source : { x: resolved.source.x, y: resolved.source.y },
          target: keepTargetNode ? e.target : { x: resolved.target.x, y: resolved.target.y },
        };
      });
    // JSON round-trip rather than holding live references - every field here is already plain
    // JSON-serializable data (same assumption save/load already makes), and this guarantees a later
    // edit to the original items can never silently mutate what's sitting in the clipboard.
    clipboardRef.current = JSON.parse(JSON.stringify({ nodes, edges }));
    pasteCountRef.current = 0;
  }, [page, selectedNodeIds, selectedEdgeIds]);

  const handlePaste = useCallback(() => {
    const clipboard = clipboardRef.current;
    if (!clipboard || (clipboard.nodes.length === 0 && clipboard.edges.length === 0)) return;
    pasteCountRef.current += 1;
    const offset = pasteCountRef.current * 24;
    const idMap = new Map<string, string>();
    const now = Date.now();
    const newNodes = clipboard.nodes.map((n) => {
      const id = crypto.randomUUID();
      idMap.set(n.id, id);
      return { ...n, id, x: n.x + offset, y: n.y + offset, createdAt: now, updatedAt: now };
    });
    const newEdges = clipboard.edges.flatMap((e) => {
      const sourceId = e.source.nodeId ? idMap.get(e.source.nodeId) : undefined;
      const targetId = e.target.nodeId ? idMap.get(e.target.nodeId) : undefined;
      if ((e.source.nodeId && !sourceId) || (e.target.nodeId && !targetId)) return [];
      return [
        {
          ...e,
          id: crypto.randomUUID(),
          source: sourceId ? { ...e.source, nodeId: sourceId } : { x: (e.source.x ?? 0) + offset, y: (e.source.y ?? 0) + offset },
          target: targetId ? { ...e.target, nodeId: targetId } : { x: (e.target.x ?? 0) + offset, y: (e.target.y ?? 0) + offset },
          waypoints: e.waypoints?.map((wp) => ({ x: wp.x + offset, y: wp.y + offset })),
          createdAt: now,
          updatedAt: now,
        },
      ];
    });
    store.pasteItems(newNodes, newEdges);
    setSelectedNodeIds(new Set(newNodes.map((n) => n.id)));
    setSelectedEdgeIds(new Set(newEdges.map((e) => e.id)));
  }, [store]);

  const handleDuplicateSelection = useCallback(() => {
    if (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0) return;
    const prevClipboard = clipboardRef.current;
    const prevPasteCount = pasteCountRef.current;
    handleCopy();
    handlePaste();
    clipboardRef.current = prevClipboard;
    pasteCountRef.current = prevPasteCount;
  }, [selectedNodeIds, selectedEdgeIds, handleCopy, handlePaste]);

  // ---- Image nodes -------------------------------------------------------------------------------
  //
  // Every insert path (file dialog, clipboard paste, drag-and-drop) funnels through addImageNode
  // below, so all three produce an identically-shaped node and share one error path. The asset is
  // copied into this whiteboard's own assets/ folder first (see whiteboardImageCache.ts), then
  // measured, then placed - measuring before placing is what lets the node start at the source's own
  // aspect ratio instead of a fixed box the user has to reshape by hand.

  // The document-space point at the middle of what's currently on screen - where a file-dialog or
  // pasted image lands, since neither gesture carries a position of its own the way a drop does.
  const viewportCenterDocPoint = useCallback((): { x: number; y: number } => {
    const rect = canvasHostRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (rect.width / 2 - pan.x) / zoom, y: (rect.height / 2 - pan.y) / zoom };
  }, [pan, zoom]);

  const addImageNode = useCallback(
    async (assetFileName: string, at: { x: number; y: number }) => {
      if (!briefcastDir) throw new Error("Briefcast folder is not available yet");
      const url = whiteboardAssetUrl(briefcastDir, whiteboardId, assetFileName);
      const { width, height } = await measureImage(url);
      const node = createImageWhiteboardNode(crypto.randomUUID(), assetFileName, width, height, at.x, at.y);
      store.addNode(node);
      setSelectedNodeIds(new Set([node.id]));
      setSelectedEdgeIds(new Set());
    },
    [briefcastDir, whiteboardId, store]
  );

  // Several dropped/pasted files are placed in a short cascade rather than stacked exactly on top of
  // each other, so a multi-file drop doesn't look like it imported only one.
  const addImagesFromBlobs = useCallback(
    async (files: (File | Blob)[], at: { x: number; y: number }) => {
      for (let i = 0; i < files.length; i++) {
        try {
          const assetFileName = await importImageFromBlob(whiteboardId, files[i]);
          await addImageNode(assetFileName, { x: at.x + i * 24, y: at.y + i * 24 });
        } catch (err) {
          console.error("Failed to import dropped image:", err);
          setImageError(err instanceof Error ? err.message : "Failed to import image");
        }
      }
    },
    [whiteboardId, addImageNode]
  );

  const handleInsertImage = useCallback(async () => {
    try {
      const picked = await openFileDialog({
        multiple: true,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"] }],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      const at = viewportCenterDocPoint();
      for (let i = 0; i < paths.length; i++) {
        const assetFileName = await importImageFromPath(whiteboardId, paths[i]);
        await addImageNode(assetFileName, { x: at.x + i * 24, y: at.y + i * 24 });
      }
    } catch (err) {
      console.error("Failed to insert image:", err);
      setImageError(err instanceof Error ? err.message : "Failed to insert image");
    }
  }, [whiteboardId, addImageNode, viewportCenterDocPoint]);

  // Swaps the bitmap behind an existing image node. Everything else about the node is preserved -
  // its box, rotation, mask, ring, opacity - because the point of "replace" is fixing the picture,
  // not rebuilding the styling around it. The CROP is deliberately preserved too: it is stored as
  // fractions precisely so it stays meaningful across a source swap (see WhiteboardNode.imageCropX),
  // which is what makes re-exporting a figure with an updated version of the same plot a one-click
  // operation rather than a re-crop.
  //
  // The old asset file is intentionally left on disk rather than deleted: undo restores the node
  // pointing back at it, and a delete here would leave that undo showing a permanently broken image.
  // Assets are small and go away with the whiteboard itself (see whiteboards.rs).
  const handleReplaceImage = useCallback(
    async (node: WhiteboardNode) => {
      try {
        const picked = await openFileDialog({
          multiple: false,
          filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"] }],
        });
        if (!picked || Array.isArray(picked)) return;
        if (!briefcastDir) throw new Error("Briefcast folder is not available yet");
        const assetFileName = await importImageFromPath(whiteboardId, picked);
        const { width, height } = await measureImage(whiteboardAssetUrl(briefcastDir, whiteboardId, assetFileName));
        store.editNode(node, { ...node, assetFileName, naturalWidth: width, naturalHeight: height, updatedAt: Date.now() });
      } catch (err) {
        console.error("Failed to replace image:", err);
        setImageError(err instanceof Error ? err.message : "Failed to replace image");
      }
    },
    [briefcastDir, whiteboardId, store]
  );

  const handleRemoveImageBackground = useCallback(
    async (node: WhiteboardNode) => {
      if (!briefcastDir || !node.assetFileName || removingBackgroundNodeId) return;
      setRemovingBackgroundNodeId(node.id);
      try {
        const assetPath = whiteboardAssetPath(briefcastDir, whiteboardId, node.assetFileName);
        const cutoutDataUrl = await removeImageBackground(assetPath);
        const naturalSize = await new Promise<{ width: number; height: number }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = () => reject(new Error("Failed to decode cutout image"));
          img.src = cutoutDataUrl;
        });
        const comma = cutoutDataUrl.indexOf(",");
        const base64 = comma >= 0 ? cutoutDataUrl.slice(comma + 1) : cutoutDataUrl;
        const binaryString = atob(base64);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        const assetId = crypto.randomUUID();
        const assetFileName = await invoke<string>("save_whiteboard_image", {
          whiteboardId,
          assetId,
          extension: "png",
          bytes: Array.from(bytes),
        });
        store.editNode(node, {
          ...node,
          assetFileName,
          naturalWidth: naturalSize.width,
          naturalHeight: naturalSize.height,
          fillColor: null,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error("Failed to remove image background:", err);
        setImageError(err instanceof Error ? err.message : "Failed to remove image background");
      } finally {
        setRemovingBackgroundNodeId(null);
      }
    },
    [briefcastDir, whiteboardId, removingBackgroundNodeId, store]
  );

  // The Fill section's "Image" fill - same import path as Insert/Replace image, but it only returns
  // the stored asset name; the panel applies it to every selected shape as one undo step.
  const handlePickFillImage = useCallback(async (): Promise<string | null> => {
    try {
      const picked = await openFileDialog({
        multiple: false,
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"] }],
      });
      if (!picked || Array.isArray(picked)) return null;
      return await importImageFromPath(whiteboardId, picked);
    } catch (err) {
      console.error("Failed to import fill image:", err);
      setImageError(err instanceof Error ? err.message : "Failed to import image");
      return null;
    }
  }, [whiteboardId]);

  // Save-as for the lattice loop export (MP4/GIF) - same native-dialog + export_whiteboard_to_path
  // route as the PNG/PDF "Save as…" menu.
  const handleSaveExport = useCallback(
    async (bytes: Uint8Array, extension: "mp4" | "gif"): Promise<boolean> => {
      const destPath = await saveFileDialog({
        defaultPath: `${doc?.name || "Whiteboard"} - lattice.${extension}`,
        filters: [{ name: extension === "mp4" ? "MP4 video" : "GIF animation", extensions: [extension] }],
      });
      if (!destPath) return false;
      await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
      return true;
    },
    [doc?.name]
  );

  const assetUrlFor = useCallback(
    (fileName: string): string | null => (briefcastDir ? whiteboardAssetUrl(briefcastDir, whiteboardId, fileName) : null),
    [briefcastDir, whiteboardId]
  );

  const saveSlideImage = useCallback<SlideImageSaver>(
    async (bytes, mime) => {
      if (!briefcastDir) throw new Error("Briefcast folder is not available yet");
      const dims = parseImageDimensionsFromBytes(bytes, mime);
      const assetFileName = await saveWhiteboardImageBytes(whiteboardId, bytes, mime);
      if (dims) {
        return { assetFileName, naturalWidth: dims.width, naturalHeight: dims.height };
      }
      const url = whiteboardAssetUrl(briefcastDir, whiteboardId, assetFileName);
      const { width, height } = await measureImage(url).catch(() => ({ width: 960, height: 540 }));
      return { assetFileName, naturalWidth: width, naturalHeight: height };
    },
    [briefcastDir, whiteboardId]
  );

  const handleSlidesFileDrop = useCallback(
    async (file: File, docPoint: { x: number; y: number }) => {
      if (slideDropStatus) return;
      const lower = file.name.toLowerCase();
      const isPdf = lower.endsWith(".pdf") || file.type === "application/pdf";
      setImageError(null);
      setSlideDropStatus(isPdf ? `Importing ${file.name}…` : `Opening ${file.name}…`);
      try {
        const buf = await file.arrayBuffer();
        const rawBytes = new Uint8Array(buf);
        let deck;
        if (isPdf) {
          deck = await importPdfSlides(buf, {
            saveImage: saveSlideImage,
            onProgress: (_c, _t, label) => setSlideDropStatus(label ?? "Rendering PDF slides…"),
          });
        } else if (lower.endsWith(".ppt")) {
          const { extractLegacyPptSlides, isZipBytes } = await import("../../utils/whiteboardFileImport");
          deck = isZipBytes(rawBytes)
            ? await importPptxSlides(buf, {
                saveImage: saveSlideImage,
                includeSpeakerNotes: true,
                onProgress: (_c, _t, label) => setSlideDropStatus(label ?? "Importing PowerPoint slides…"),
              })
            : extractLegacyPptSlides(rawBytes);
        } else {
          deck = await importPptxSlides(buf, {
            saveImage: saveSlideImage,
            includeSpeakerNotes: true,
            onProgress: (_c, _t, label) => setSlideDropStatus(label ?? "Importing PowerPoint slides…"),
          });
        }
        const laidOut = layoutImportedSlides(deck, "frames", { x: Math.round(docPoint.x), y: Math.round(docPoint.y) });
        if (laidOut.nodes.length > 0 || laidOut.edges.length > 0) {
          store.pasteItems(laidOut.nodes, laidOut.edges);
          setSelectedNodeIds(new Set());
          setSelectedEdgeIds(new Set());
          const firstFrame = laidOut.nodes.find((n) => n.shapeType === "artboard");
          if (firstFrame) {
            requestAnimationFrame(() =>
              canvasRef.current?.animateFitToBounds(
                { minX: firstFrame.x, minY: firstFrame.y, maxX: firstFrame.x + firstFrame.width, maxY: firstFrame.y + firstFrame.height },
                48,
                340
              )
            );
          }
        }
      } catch (err) {
        console.error("Failed to import dropped slide file:", err);
        setImageError(err instanceof Error ? err.message : "Failed to import slide deck");
      } finally {
        setSlideDropStatus(null);
      }
    },
    [slideDropStatus, saveSlideImage, store]
  );

  // Plain text from the system clipboard lands as a text node at the middle of the view, its box
  // sized to the text (wrapping past TEXT_PASTE_MAX_WIDTH) rather than the 160x40 default.
  const addTextNode = useCallback(
    (text: string, at: { x: number; y: number }) => {
      const base = createDefaultWhiteboardNode(crypto.randomUUID(), "text", at.x, at.y);
      const lineHeight = base.fontSize * 1.3;
      const lineWidths = text.split("\n").map((line) => measureTextBlock(line, base.fontSize).width);
      const width = Math.min(TEXT_PASTE_MAX_WIDTH, Math.max(...lineWidths)) + TEXT_PASTE_PAD * 2;
      const wrappedLines = lineWidths.reduce((sum, w) => sum + Math.max(1, Math.ceil(w / TEXT_PASTE_MAX_WIDTH)), 0);
      const height = wrappedLines * lineHeight + TEXT_PASTE_PAD * 2;
      const node: WhiteboardNode = {
        ...base,
        text,
        x: at.x - width / 2,
        y: at.y - height / 2,
        width,
        height,
        textAlign: lineWidths.length > 1 ? "left" : "center",
      };
      store.addNode(node);
      setSelectedNodeIds(new Set([node.id]));
      setSelectedEdgeIds(new Set());
    },
    [store]
  );

  const handleInsertIconNode = useCallback(
    (iconName: StickerIcon) => {
      const at = viewportCenterDocPoint();
      const base = createDefaultWhiteboardNode(crypto.randomUUID(), "icon", at.x, at.y, { iconName });
      const node: WhiteboardNode = {
        ...base,
        strokeColor: activeCanvasTheme.isDark ? "#f8fafc" : "#111827",
      };
      store.addNode(node);
      setSelectedNodeIds(new Set([node.id]));
      setSelectedEdgeIds(new Set());
      setIconsMenuOpen(false);
    },
    [viewportCenterDocPoint, activeCanvasTheme.isDark, store]
  );

  const handleInsertEmojiNode = useCallback(
    (emoji: string) => {
      const at = viewportCenterDocPoint();
      const base = createDefaultWhiteboardNode(crypto.randomUUID(), "text", at.x, at.y);
      const size = 72;
      const node: WhiteboardNode = {
        ...base,
        x: Math.round(at.x - size / 2),
        y: Math.round(at.y - size / 2),
        width: size,
        height: size,
        text: emoji,
        fontSize: 52,
        textAlign: "center",
        verticalAlign: "middle",
      };
      store.addNode(node);
      setSelectedNodeIds(new Set([node.id]));
      setSelectedEdgeIds(new Set());
      setEmojisMenuOpen(false);
    },
    [viewportCenterDocPoint, store]
  );

  const handleInsertEquationNode = useCallback(() => {
    deselectTools();
    const at = viewportCenterDocPoint();
    const base = createDefaultWhiteboardNode(crypto.randomUUID(), "equation", at.x, at.y);
    const width = 260;
    const height = 80;
    const node: WhiteboardNode = {
      ...base,
      x: Math.round(at.x - width / 2),
      y: Math.round(at.y - height / 2),
      width,
      height,
      text: "y = mx + b",
      fontSize: 28,
      fontColor: activeCanvasTheme.isDark ? "#f8fafc" : "#111827",
      textAlign: "center",
      verticalAlign: "middle",
    };
    store.addNode(node);
    setSelectedNodeIds(new Set([node.id]));
    setSelectedEdgeIds(new Set());
    // Auto-focus the live LaTeX editor in the right-hand Properties Panel
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent("wb-focus-math", { detail: node.id }));
    }, 40);
  }, [deselectTools, viewportCenterDocPoint, activeCanvasTheme.isDark, store]);

  // Ctrl+C / Ctrl+V go through the native copy/paste events (see canvasClipboard.ts for why), so a
  // screenshot, copied text, and copied shapes all paste through the same keystroke - whichever was
  // copied LAST wins. An empty clipboard (or a webview that dropped the marker type) still falls back
  // to the in-memory shape clipboard.
  useEffect(() => {
    const onCopy = (e: ClipboardEvent) => {
      if (isTypingInField() || (selectedNodeIds.size === 0 && selectedEdgeIds.size === 0)) return;
      handleCopy();
      writeInternalMarker(e, WHITEBOARD_CLIPBOARD_MARKER);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTypingInField()) return;
      const payload = readPastePayload(e, WHITEBOARD_CLIPBOARD_MARKER);
      e.preventDefault();
      if (payload.kind === "images") void addImagesFromBlobs(payload.files, viewportCenterDocPoint());
      else if (payload.kind === "text") addTextNode(payload.text, viewportCenterDocPoint());
      else handlePaste();
    };
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  }, [selectedNodeIds, selectedEdgeIds, handleCopy, handlePaste, addImagesFromBlobs, addTextNode, viewportCenterDocPoint]);

  // ---- Keyboard shortcuts: undo/redo (copy/paste are the native events above; Delete/Escape live inside WhiteboardCanvas,
  // which owns selection-adjacent state that undo/redo doesn't need) -------------------------------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isTyping = active instanceof HTMLElement && (active.isContentEditable || active.tagName === "INPUT" || active.tagName === "TEXTAREA");
      if (isTyping) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
        return;
      }
      if (mod && e.key === "\\") {
        e.preventDefault();
        setShowToolRail((v) => !v);
        return;
      }
      if (mod && (e.key === "+" || e.key === "=")) {
        e.preventDefault();
        canvasRef.current?.zoomBy(1.25);
        return;
      }
      if (mod && e.key === "-") {
        e.preventDefault();
        canvasRef.current?.zoomBy(1 / 1.25);
        return;
      }
      if (mod && e.key === "0" && page) {
        e.preventDefault();
        canvasRef.current?.fitToContent(computeContentBounds(canvasPage ?? page));
        return;
      }
      if (presentMode) {
        if (slideshowSettingsOpen) return;
        if (e.key === "Escape") {
          e.preventDefault();
          exitPresentMode();
        } else if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown" || e.key === " ") {
          e.preventDefault();
          advancePresentStep();
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") {
          e.preventDefault();
          retreatPresentStep();
        } else if (e.key.toLowerCase() === "a" && !mod && !e.altKey && slideshowSettings.autoAdvance) {
          e.preventDefault();
          setAutoSlidePaused((v) => !v);
        } else if (e.key.toLowerCase() === "l" && !mod && !e.altKey) {
          e.preventDefault();
          setArmedShapeType(null);
          setLaserArmed((v) => !v);
        } else if (e.key.toLowerCase() === "p" && !mod && !e.altKey) {
          e.preventDefault();
          setLaserArmed(false);
          setArmedShapeType((prev) => (prev === "freehand" ? null : "freehand"));
        }
        return;
      }
      // Keyboard arrow slide navigation for BOTH Thumbnail View and Slide names bar.
      // Runs when no canvas item is selected (so node arrow-nudging still works when a shape is
      // selected) OR whenever keyboard focus sits inside the thumbnail sidebar or slide names bar.
      if (
        orderedFrames.length > 0 &&
        !mod &&
        !e.altKey &&
        !commandPaletteOpen &&
        !importModalTab &&
        !shortcutsOpen &&
        !slideshowSettingsOpen &&
        !editingEdgeLabel &&
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "PageUp" ||
          e.key === "PageDown")
      ) {
        const focusInSlideNav =
          document.activeElement instanceof Element &&
          Boolean(
            document.activeElement.closest('[data-slide-thumbnails="true"]') ||
              document.activeElement.closest('[data-slide-names-bar="true"]')
          );
        const nothingSelected = selectedNodeIds.size === 0 && selectedEdgeIds.size === 0;
        if (focusInSlideNav || nothingSelected) {
          e.preventDefault();
          const curIdx = Math.max(
            0,
            orderedFrames.findIndex((f) => f.id === activeSlideFrameId)
          );
          const delta =
            e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp" ? -1 : 1;
          const nextIdx = Math.max(0, Math.min(orderedFrames.length - 1, curIdx + delta));
          if (orderedFrames[nextIdx]) {
            selectSlideFrame(orderedFrames[nextIdx]);
          }
          return;
        }
      }
      if (mod && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setSearchOpen(true);
      } else if (mod && e.altKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        handleCopyStyle();
      } else if (mod && e.altKey && e.key.toLowerCase() === "v") {
        e.preventDefault();
        handlePasteStyleToSelection();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        handleAutoLayout("right");
      } else if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        store.undo();
      } else if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        store.redo();
      } else if (mod && e.key.toLowerCase() === "d") {
        // Duplicate the selection (also stops the webview's bookmark-page default). Goes through the
        // copy/paste path so groups and the connectors between them come along, then restores the
        // clipboard so a pending Ctrl+V still pastes what the user actually copied.
        e.preventDefault();
        handleDuplicateSelection();
      } else if (mod && e.key.toLowerCase() === "g") {
        // Ctrl+G groups, Ctrl+Shift+G ungroups - same as the panel's Group/Ungroup buttons.
        e.preventDefault();
        if (e.shiftKey) handleUngroup();
        else handleGroup();
      } else if (e.key === "Escape" && (armedShapeType || handArmed || eraserArmed || connectorArmed || laserArmed || formatPainterArmed || searchOpen || topicDrawerNodeId || commandPaletteOpen || importModalTab || shortcutsOpen || editingEdgeLabel)) {
        deselectTools();
        setSearchOpen(false);
        setTopicDrawerNodeId(null);
        setCommandPaletteOpen(false);
        setImportModalTab(null);
        setShortcutsOpen(false);
        setEditingEdgeLabel(null);
      } else if (!mod && !e.altKey && e.key === "?" && !importModalTab && !commandPaletteOpen) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (!mod && !e.altKey && e.shiftKey && e.code === "Digit2" && selectedNodes.length > 0) {
        e.preventDefault();
        zoomToSelection();
      } else if (!mod && !e.altKey && e.shiftKey && e.key.toLowerCase() === "r" && !commandPaletteOpen && !importModalTab && !shortcutsOpen && !slideshowSettingsOpen) {
        e.preventDefault();
        toggleAllRulers();
      } else if (!mod && !e.altKey && e.key === "Enter" && selectedEdgeIds.size === 1 && selectedNodeIds.size === 0 && !studyMode) {
        const edge = selectedEdges[0];
        if (edge && !edge.locked) {
          e.preventDefault();
          setEditingEdgeLabel({ edge, value: edge.label ?? "" });
        }
      } else if (!mod && !e.altKey && !studyMode && !commandPaletteOpen && !importModalTab && !shortcutsOpen && !slideshowSettingsOpen) {
        // Single-key tool shortcuts (Figma/Excalidraw muscle memory)
        const k = e.key.toLowerCase();
        if (k === "v") {
          deselectTools();
        } else if (k === "h") {
          deselectTools();
          setHandArmed(true);
        } else if (k === "e") {
          const next = !eraserArmed;
          deselectTools();
          if (next) setEraserArmed(true);
        } else if (k === "r") {
          deselectTools();
          setArmedShapeType("rectangle");
        } else if (k === "o") {
          deselectTools();
          setArmedShapeType("ellipse");
        } else if (k === "d") {
          deselectTools();
          setArmedShapeType("diamond");
        } else if (k === "t") {
          deselectTools();
          setArmedShapeType("text");
        } else if (k === "f") {
          deselectTools();
          setArmedShapeType("artboard");
        } else if (k === "m") {
          deselectTools();
          setArmedShapeType("mindmapTopic");
        } else if (k === "s") {
          deselectTools();
          setArmedShapeType("note");
          setArmedNodeOverrides({ fillColor: "#fef08a", strokeColor: "#eab308", strokeWidth: 1.5, shadowEnabled: true, shadowBlur: 10, shadowOffsetY: 3, shadowOpacity: 0.14 });
        } else if (k === "p") {
          deselectTools();
          setArmedShapeType("freehand");
        } else if (k === "l") {
          deselectTools();
          setConnectorArmed(true);
        } else if (k === "0" && page) {
          canvasRef.current?.fitToContent(computeContentBounds(canvasPage ?? page));
        } else if (k === "1") {
          canvasRef.current?.resetView();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [store, page, canvasPage, studyMode, presentMode, presentSlideIndex, orderedFrames, activeSlideFrameId, selectSlideFrame, commandPaletteOpen, importModalTab, shortcutsOpen, slideshowSettingsOpen, slideshowSettings.autoAdvance, editingEdgeLabel, selectedNodes.length, selectedNodeIds.size, selectedEdgeIds.size, selectedEdges, armedShapeType, handArmed, eraserArmed, connectorArmed, laserArmed, formatPainterArmed, searchOpen, topicDrawerNodeId, deselectTools, handleDuplicateSelection, handleGroup, handleUngroup, handleCopyStyle, handlePasteStyleToSelection, handleAutoLayout, exitPresentMode, goToPresentSlide, advancePresentStep, retreatPresentStep, zoomToSelection, toggleAllRulers]);

  // PNG, PDF, and crisp vector SVG share one export pipeline.
  const encodeAs = useCallback(
    async (format: WhiteboardExportFormat): Promise<Uint8Array> => {
      if (!page) throw new Error("No page to export");
      if (format === "svg") {
        const imageDataUris = new Map<string, string>();
        const imageNodesByAsset = new Map<string, (typeof page.nodes)[number]>();
        for (const n of page.nodes) {
          if (n.shapeType === "image" && n.assetFileName && !imageNodesByAsset.has(n.assetFileName)) {
            imageNodesByAsset.set(n.assetFileName, n);
          }
        }
        await Promise.all(
          Array.from(imageNodesByAsset.entries()).map(async ([assetFileName, node]) => {
            try {
              const url = imageSrcFor(node);
              if (!url) return;
              const resp = await fetch(url);
              if (!resp.ok) return;
              const blob = await resp.blob();
              const dataUri = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result ?? ""));
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
              });
              if (dataUri) imageDataUris.set(assetFileName, dataUri);
            } catch {
              // Fall back to placeholder rect if asset read fails.
            }
          })
        );
        return new TextEncoder().encode(exportWhiteboardToSvg(page, activeCanvasTheme.bg, imageDataUris));
      }
      const canvas = await renderWhiteboardToCanvas(page, undefined, imageSrcFor, undefined, 1, activeCanvasTheme.bg);
      return format === "pdf" ? canvasToPdfBytes(canvas) : canvasToPngBytes(canvas);
    },
    [page, imageSrcFor, activeCanvasTheme.bg]
  );

  const handleExport = useCallback(
    async (format: WhiteboardExportFormat) => {
      if (!doc || !page) return;
      setExportMenuOpen(false);
      setIsExporting(true);
      setExportError(null);
      try {
        const bytes = await encodeAs(format);
        await invoke<string>("export_whiteboard_file", { whiteboardName: doc.name, extension: format, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to export whiteboard:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsExporting(false);
      }
    },
    [doc, page, encodeAs]
  );

  // Cross-studio bridge: rasterize current Whiteboard page at 2× Retina and open straight inside Design Studio.
  const handleSendToDesignStudio = useCallback(async () => {
    if (!doc || !page) return;
    setExportMenuOpen(false);
    setIsExporting(true);
    setExportError(null);
    try {
      await store.flushSave();
      const canvas = await renderWhiteboardToCanvas(page, undefined, imageSrcFor, undefined, 2, activeCanvasTheme.bg);
      const bytes = await canvasToPngBytes(canvas);
      const savedPath = await invoke<string>("export_whiteboard_file", {
        whiteboardName: `${doc.name || "Whiteboard"} Diagram`,
        extension: "png",
        bytes: Array.from(bytes),
      });
      const boardId = await createDesignFromImagePath({
        sourcePath: savedPath,
        title: `${doc.name || "Diagram"} · Design`,
        naturalWidth: canvas.width,
        naturalHeight: canvas.height,
      });
      openBriefcastBoard(boardId);
    } catch (err) {
      console.error("Failed to send whiteboard to Design Studio:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [doc, page, store, imageSrcFor, activeCanvasTheme.bg]);

  // Cross-studio bridge: rasterize current Whiteboard page at 2× Retina and open in Video Studio.
  const handleSendToVideoStudio = useCallback(async () => {
    if (!doc || !page) return;
    setExportMenuOpen(false);
    setIsExporting(true);
    setExportError(null);
    try {
      await store.flushSave();
      const canvas = await renderWhiteboardToCanvas(page, undefined, imageSrcFor, undefined, 2, activeCanvasTheme.bg);
      const bytes = await canvasToPngBytes(canvas);
      const savedPath = await invoke<string>("export_whiteboard_file", {
        whiteboardName: `${doc.name || "Whiteboard"} Diagram`,
        extension: "png",
        bytes: Array.from(bytes),
      });
      sendImageToVideoStudio({
        path: savedPath,
        name: `${doc.name || "Whiteboard"} Video`,
        width: canvas.width,
        height: canvas.height,
      });
    } catch (err) {
      console.error("Failed to send whiteboard to Video Studio:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [doc, page, store, imageSrcFor, activeCanvasTheme.bg]);

  const handleAnimateInVideoStudio = useCallback(async () => {
    if (!doc) return;
    setExportMenuOpen(false);
    setExportError(null);
    setIsExporting(true);
    try {
      await store.flushSave();
      const payload: AnimateWhiteboardInVideoPayload = {
        whiteboardId,
        name: doc.name || "Mind Map",
        doc,
        pageId: page?.id ?? doc.activePageId,
      };
      if (onAnimateInVideoStudio) {
        await onAnimateInVideoStudio(payload);
      } else {
        animateWhiteboardInVideoStudio(payload);
      }
    } catch (err) {
      console.error("Failed to animate whiteboard in Video Studio:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [doc, page?.id, store, whiteboardId, onAnimateInVideoStudio]);

  const handleEraserDeleteNodes = useCallback(
    (nodeIds: string[]) => {
      if (!page || nodeIds.length === 0) return;
      const idSet = new Set(nodeIds);
      const toDelete = page.nodes.filter((n) => idSet.has(n.id));
      if (toDelete.length === 0) return;
      store.deleteItems(toDelete);
      setSelectedNodeIds((prev) => {
        let mutated = false;
        const next = new Set(prev);
        for (const id of nodeIds) {
          if (next.delete(id)) mutated = true;
        }
        return mutated ? next : prev;
      });
    },
    [page, store]
  );

  const handleSaveAs = useCallback(
    async (format: WhiteboardExportFormat) => {
      if (!doc || !page) return;
      setExportMenuOpen(false);
      setExportError(null);
      try {
        const safeName = doc.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "Whiteboard";
        const destPath = await saveFileDialog({
          defaultPath: `${safeName}.${format}`,
          filters: [
            format === "pdf"
              ? { name: "PDF Document", extensions: ["pdf"] }
              : format === "svg"
              ? { name: "SVG Vector", extensions: ["svg"] }
              : { name: "PNG Image", extensions: ["png"] },
          ],
        });
        if (!destPath) return;
        setIsExporting(true);
        const bytes = await encodeAs(format);
        await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to save whiteboard:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsExporting(false);
      }
    },
    [doc, page, encodeAs]
  );

  // Multi-page PDF export (all pages in this document) or Slide Deck PDF export (every artboard frame).
  const handleExportMultiPagePdf = useCallback(
    async (mode: "allPages" | "framesDeck", saveAs: boolean) => {
      if (!doc || !page) return;
      setExportMenuOpen(false);
      setExportError(null);
      try {
        let destPath: string | null = null;
        if (saveAs) {
          const safeName = doc.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "Whiteboard";
          const suffix = mode === "framesDeck" ? " - slides" : " - all pages";
          destPath = await saveFileDialog({
            defaultPath: `${safeName}${suffix}.pdf`,
            filters: [{ name: "PDF Document", extensions: ["pdf"] }],
          });
          if (!destPath) return;
        }
        setIsExporting(true);
        const canvases: HTMLCanvasElement[] = [];
        if (mode === "allPages") {
          for (const p of doc.pages) {
            canvases.push(await renderWhiteboardToCanvas(p, undefined, imageSrcFor, undefined, 2, activeCanvasTheme.bg));
          }
        } else {
          for (const frame of orderedFrames) {
            canvases.push(
              await renderWhiteboardToCanvas(
                page,
                undefined,
                imageSrcFor,
                { minX: frame.x, minY: frame.y, maxX: frame.x + frame.width, maxY: frame.y + frame.height },
                2,
                activeCanvasTheme.bg
              )
            );
          }
        }
        if (canvases.length === 0) return;
        const bytes = await canvasesToMultiPagePdfBytes(canvases);
        if (saveAs && destPath) {
          await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
        } else {
          const name = mode === "framesDeck" ? `${doc.name} - slides` : `${doc.name} - all pages`;
          await invoke<string>("export_whiteboard_file", { whiteboardName: name, extension: "pdf", bytes: Array.from(bytes) });
        }
      } catch (err) {
        console.error("Failed to export multi-page PDF:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsExporting(false);
      }
    },
    [doc, page, orderedFrames, imageSrcFor]
  );

  const handleExportPptx = useCallback(
    async (saveAs: boolean) => {
      if (!doc || !page) return;
      setExportMenuOpen(false);
      setExportError(null);
      try {
        let destPath: string | null = null;
        if (saveAs) {
          const safeName = doc.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "Whiteboard";
          destPath = await saveFileDialog({
            defaultPath: `${safeName}.pptx`,
            filters: [{ name: "PowerPoint Presentation", extensions: ["pptx"] }],
          });
          if (!destPath) return;
        }
        setIsExporting(true);
        const bytes = await exportWhiteboardToPptx(doc.pages, page, orderedFrames, {
          title: doc.name,
          imageSrcFor,
          defaultBgColor: activeCanvasTheme.bg,
        });
        if (saveAs && destPath) {
          await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
        } else {
          await invoke<string>("export_whiteboard_file", {
            whiteboardName: doc.name,
            extension: "pptx",
            bytes: Array.from(bytes),
          });
        }
      } catch (err) {
        console.error("Failed to export PowerPoint (.pptx):", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsExporting(false);
      }
    },
    [doc, page, orderedFrames, imageSrcFor, activeCanvasTheme.bg]
  );

  // Command Palette registry (Ctrl+K)
  const paletteCommands = useMemo<WhiteboardCommandItem[]>(() => {
    const items: WhiteboardCommandItem[] = [
      { id: "present", category: "Present", label: presentationDeck.length > 1 ? `Present ${presentationDeck.length} slides` : "Present canvas", keywords: "slides deck walkthrough pages frames", run: () => enterPresentMode() },
      { id: "study", category: "Mind Map", label: studyMode ? "Exit Study Mode" : "Enter Study Mode", keywords: "reader progress roadmap", run: () => setStudyMode((v) => !v) },
      { id: "layout-right", category: "Mind Map", label: "Auto-layout: Right Tree", shortcut: "Ctrl+Shift+L", keywords: "tree organize hierarchy", run: () => handleAutoLayout("right") },
      { id: "layout-bal", category: "Mind Map", label: "Auto-layout: Balanced Radial", keywords: "radial mindmap organize", run: () => handleAutoLayout("balanced") },
      { id: "layout-td", category: "Mind Map", label: "Auto-layout: Top-Down Org / Roadmap", keywords: "org chart vertical", run: () => handleAutoLayout("topDown") },
      { id: "search", category: "Navigate", label: "Find text across pages", shortcut: "Ctrl+F", keywords: "search jump", run: () => setSearchOpen(true) },
      { id: "fit", category: "View", label: "Fit to content", shortcut: "0", run: () => page && canvasRef.current?.fitToContent(computeContentBounds(page)) },
      { id: "zoom-100", category: "View", label: "Reset zoom to 100%", shortcut: "1", run: () => canvasRef.current?.resetView() },
      { id: "minimap", category: "View", label: showMinimap ? "Hide minimap" : "Show minimap", run: () => setShowMinimap((v) => !v) },
      { id: "rulers-toggle", category: "View", label: hasAnyRulerEnabled(rulerConfig) ? "Hide edge rulers" : "Show rulers on all 4 edges", shortcut: "Shift+R", keywords: "ruler measure scale px cm in top bottom left right", run: toggleAllRulers },
      { id: "rulers-top-left", category: "View", label: "Rulers: Top & Left edges", keywords: "ruler measure scale", run: () => updateRulerConfig((p) => ({ ...p, top: true, left: true, bottom: false, right: false })) },
      { id: "rulers-all-4", category: "View", label: "Rulers: All 4 edges (Top, Bottom, Left, Right)", keywords: "ruler measure scale all edges", run: () => updateRulerConfig((p) => ({ ...p, top: true, bottom: true, left: true, right: true })) },
      { id: "rulers-unit", category: "View", label: `Cycle ruler unit (current: ${rulerConfig.unit})`, keywords: "ruler unit px cm in grid", run: cycleRulerUnit },
      { id: "tool-rail", category: "View", label: showToolRail ? "Hide tools panel" : "Show tools panel", shortcut: "Ctrl+\\", keywords: "toolbar rail sidebar hide show tools", run: () => setShowToolRail((v) => !v) },
      { id: "grid", category: "View", label: doc?.showGrid ? "Hide grid" : "Show grid", run: () => doc && store.setShowGrid(!doc.showGrid) },
      { id: "layers", category: "View", label: showLayerPanel ? "Hide layers panel" : "Show layers panel", run: () => setShowLayerPanel((v) => !v) },
      { id: "tool-select", category: "Tools", label: "Select tool", shortcut: "V", run: deselectTools },
      { id: "tool-hand", category: "Tools", label: "Hand / Pan tool", shortcut: "H", run: () => { deselectTools(); setHandArmed(true); } },
      { id: "tool-frame", category: "Tools", label: "Insert Containment Frame (Artboard)", shortcut: "F", run: () => { deselectTools(); setArmedShapeType("artboard"); } },
      { id: "tool-topic", category: "Tools", label: "Insert Mind Map Topic", shortcut: "M", run: () => { deselectTools(); setArmedShapeType("mindmapTopic"); } },
      { id: "tool-sticky", category: "Tools", label: "Insert Sticky Note", shortcut: "S", run: () => { deselectTools(); setArmedShapeType("note"); setArmedNodeOverrides({ fillColor: "#fef08a", strokeColor: "#eab308", strokeWidth: 1.5, shadowEnabled: true, shadowBlur: 10, shadowOffsetY: 3, shadowOpacity: 0.14 }); } },
      { id: "tool-rect", category: "Tools", label: "Insert Rectangle", shortcut: "R", run: () => { deselectTools(); setArmedShapeType("rectangle"); } },
      { id: "tool-ellipse", category: "Tools", label: "Insert Ellipse", shortcut: "O", run: () => { deselectTools(); setArmedShapeType("ellipse"); } },
      { id: "tool-diamond", category: "Tools", label: "Insert Diamond", shortcut: "D", run: () => { deselectTools(); setArmedShapeType("diamond"); } },
      { id: "tool-text", category: "Tools", label: "Insert Text", shortcut: "T", run: () => { deselectTools(); setArmedShapeType("text"); } },
      { id: "tool-math", category: "Tools", label: "Insert Maths / Equation (LaTeX)", keywords: "math latex formula equation katex sigma", run: handleInsertEquationNode },
      { id: "tool-icon", category: "Tools", label: "Insert Vector Icon…", keywords: "icon symbol badge glyph", run: () => { deselectTools(); setShowToolRail(true); setIconsMenuOpen(true); } },
      { id: "tool-emoji", category: "Tools", label: "Insert Emoji…", keywords: "emoji sticker smiley reaction", run: () => { deselectTools(); setShowToolRail(true); setEmojisMenuOpen(true); } },
      { id: "tool-pen", category: "Tools", label: "Pen (tapered ink)", shortcut: "P", run: () => { deselectTools(); setPenHighlighter(false); setArmedShapeType("freehand"); } },
      { id: "tool-eraser", category: "Tools", label: "Swipe Eraser", shortcut: "E", keywords: "erase delete ink stroke rub", run: () => { deselectTools(); setEraserArmed(true); } },
      { id: "tool-smart-ink", category: "Tools", label: smartInkEnabled ? "Disable Smart Ink auto-shapes" : "Enable Smart Ink auto-shapes", keywords: "smart ink snap shape circle rect line", run: () => setSmartInkEnabled((v) => !v) },
      { id: "tool-highlighter", category: "Tools", label: "Highlighter marker", run: () => { deselectTools(); setPenHighlighter(true); if (penColor === "#111111") setPenColor("#fde047"); if (penWidth < 6) setPenWidth(10); setArmedShapeType("freehand"); } },
      { id: "tool-arrow", category: "Tools", label: "Connector / Arrow", shortcut: "L", run: () => { deselectTools(); setConnectorArmed(true); } },
      ...WHITEBOARD_CANVAS_THEMES.map((t) => ({
        id: `theme-${t.id}`,
        category: "Theme",
        label: `Canvas theme: ${t.label}`,
        keywords: "theme background color paper dark blueprint light",
        run: () => store.setCanvasTheme(t.id),
      })),
      { id: "add-page", category: "Pages", label: "Add new page", run: store.addPage },
      { id: "import-slides", category: "Import", label: "Import PowerPoint (.pptx), Google Slides, or PDF Deck…", keywords: "powerpoint pptx google slides deck pdf presentation", run: () => setImportModalTab("slides") },
      { id: "import-md", category: "Import", label: "Markdown Outline → Generate Mind Map…", keywords: "markdown bullets outline parse", run: () => setImportModalTab("markdown") },
      { id: "import-mermaid", category: "Import", label: "Mermaid Flowchart → Generate Diagram…", keywords: "mermaid code flowchart graph", run: () => setImportModalTab("mermaid") },
      { id: "export-md", category: "Export", label: "Export Mind Map as Markdown Outline…", keywords: "markdown docs copy", run: () => setImportModalTab("exportMd") },
      { id: "export-svg", category: "Export", label: "Export current page as Vector SVG…", keywords: "svg vector scalable", run: () => void handleSaveAs("svg") },
      { id: "export-png", category: "Export", label: "Export current page as PNG…", run: () => void handleSaveAs("png") },
      { id: "export-pdf", category: "Export", label: "Export current page as PDF…", run: () => void handleSaveAs("pdf") },
      { id: "export-pptx", category: "Export", label: "Export as PowerPoint (.pptx)…", keywords: "save download powerpoint pptx slides deck", run: () => void handleExportPptx(true) },
      { id: "send-to-design", category: "Export", label: "Send diagram to Design Studio", keywords: "design thumbnail social card canva board", run: () => void handleSendToDesignStudio() },
      { id: "animate-in-video", category: "Export", label: "Animate Mind Map as Video Scene (Video Studio)", keywords: "animate motion video scene beats mindmap studio", run: () => void handleAnimateInVideoStudio() },
      { id: "send-to-video", category: "Export", label: "Send diagram image to Video Studio", keywords: "video clip image project", run: () => void handleSendToVideoStudio() },
      { id: "shortcuts", category: "Help", label: "Show keyboard shortcuts", shortcut: "?", keywords: "hotkeys keys cheatsheet", run: () => setShortcutsOpen(true) },
    ];
    if (selectedNodes.length > 0) {
      items.push({ id: "zoom-sel", category: "View", label: "Zoom to selection", shortcut: "Shift+2", run: zoomToSelection });
    }
    if (orderedFrames.length > 0) {
      items.push({ id: "export-deck", category: "Export", label: `Export ${orderedFrames.length} frames as Slide Deck PDF…`, keywords: "slides presentation pdf", run: () => void handleExportMultiPagePdf("framesDeck", true) });
    }
    if (orderedFrames.length >= 2) {
      items.push({ id: "arrange-frames", category: "Arrange", label: `Arrange all ${orderedFrames.length} slides/frames into neat grid`, keywords: "slides artboard frames grid order align tidy", run: () => handleArrangeFrame({ kind: "arrangeAll" }) });
    }
    if ((doc?.pages.length ?? 0) > 1) {
      items.push({ id: "export-all-pages", category: "Export", label: `Export all ${doc?.pages.length} pages as Multi-Page PDF…`, keywords: "pdf", run: () => void handleExportMultiPagePdf("allPages", true) });
    }
    if (selectedNodes.length >= 2) {
      items.push(
        { id: "tidy-up", category: "Arrange", label: "Tidy up selected into neat grid", run: handleTidyUp },
        { id: "align-left", category: "Arrange", label: "Align left", run: () => handleAlign("left") },
        { id: "align-center", category: "Arrange", label: "Align horizontal center", run: () => handleAlign("centerH") },
        { id: "align-top", category: "Arrange", label: "Align top", run: () => handleAlign("top") }
      );
    }
    for (const tpl of WHITEBOARD_TEMPLATES) {
      if (tpl.id === "blank") continue;
      items.push({
        id: `tpl-${tpl.id}`,
        category: "Template",
        label: `Insert template: ${tpl.name}`,
        keywords: tpl.tagline,
        run: () => insertTemplateOntoPage(tpl.id),
      });
    }
    return items;
  }, [orderedFrames.length, studyMode, showMinimap, showToolRail, showLayerPanel, smartInkEnabled, rulerConfig, toggleAllRulers, updateRulerConfig, cycleRulerUnit, doc, page, selectedNodes.length, store, enterPresentMode, handleAutoLayout, deselectTools, handleSaveAs, handleExportMultiPagePdf, handleSendToDesignStudio, handleAnimateInVideoStudio, handleSendToVideoStudio, handleTidyUp, handleAlign, handleArrangeFrame, insertTemplateOntoPage]);

  const { brandKit } = useBrandKit();

  const handleApplyBrandKitToPage = useCallback(() => {
    if (!page) return;
    const headingStack = brandFontToWhiteboardStack(brandKit.headingFont);
    const bodyStack = brandFontToWhiteboardStack(brandKit.bodyFont);
    const onPrimary = contrastTextForHex(brandKit.primaryColor);
    const onSurface = contrastTextForHex(brandKit.backgroundColor);
    const before: WhiteboardNode[] = [];
    const after: WhiteboardNode[] = [];
    for (const node of page.nodes) {
      if (node.shapeType === "artboard") {
        before.push(node);
        after.push({
          ...node,
          fillColor: brandKit.backgroundColor,
          strokeColor: brandKit.primaryColor,
          fontFamily: headingStack,
          fontColor: brandKit.primaryColor,
        });
      } else if (node.shapeType === "text") {
        const isHeading = (node.fontSize ?? 16) >= 22 || node.fontWeight === "bold";
        before.push(node);
        after.push({
          ...node,
          fontFamily: isHeading ? headingStack : bodyStack,
          fontColor: isHeading ? brandKit.primaryColor : brandKit.textColor,
        });
      } else if (
        node.shapeType !== "image" &&
        node.shapeType !== "freehand" &&
        node.shapeType !== "equation"
      ) {
        const isRootOrAccent =
          node.shapeType === "mindmapTopic" ||
          node.shapeType === "diamond" ||
          node.shapeType === "banner" ||
          node.shapeType === "star";
        before.push(node);
        after.push({
          ...node,
          fillColor: isRootOrAccent ? brandKit.primaryColor : brandKit.backgroundColor,
          strokeColor: isRootOrAccent ? brandKit.accentColor : brandKit.primaryColor,
          fontFamily: bodyStack,
          fontColor: isRootOrAccent ? onPrimary : onSurface,
        });
      }
    }
    store.setCanvasTheme(isLightHex(brandKit.backgroundColor) ? "light" : "dark");
    if (after.length > 0) {
      store.batchEditNodes(before, after);
    }
    setThemeMenuOpen(false);
  }, [page, brandKit, store]);

  const handleInsertBrandLogo = useCallback(async () => {
    if (!brandKit.logoPath) return;
    try {
      const assetFileName = await importImageFromPath(whiteboardId, brandKit.logoPath);
      await addImageNode(assetFileName, viewportCenterDocPoint());
      setThemeMenuOpen(false);
    } catch (err) {
      console.error("Failed to insert Brand Kit logo:", err);
      setImageError(err instanceof Error ? err.message : "Failed to insert Brand Kit logo");
    }
  }, [brandKit.logoPath, whiteboardId, addImageNode, viewportCenterDocPoint]);

  const handleBack = useCallback(async () => {
    store.flushSave();
    if (page) {
      try {
        const thumb = await renderWhiteboardToCanvas(page, THUMBNAIL_MAX_DIMENSION, imageSrcFor);
        const bytes = await canvasToPngBytes(thumb);
        await invoke("save_whiteboard_thumbnail", { whiteboardId, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to save whiteboard thumbnail:", err);
      }
    }
    onBack();
  }, [store, page, whiteboardId, onBack]);

  // Right-click "Export selection as PNG" - builds a throwaway WhiteboardPage containing only the
  // right-clicked node(s)/edge(s) (plus, for a selected edge, whichever of its own endpoint nodes
  // weren't ALSO selected - otherwise resolveEdgeEndpoints would have nothing to resolve that
  // endpoint against and the edge would collapse to a point) and reuses renderWhiteboardToCanvas
  // completely unchanged - it only ever reads page.nodes/page.edges, so it can't tell this apart
  // from a real page. Same save-dialog + export_whiteboard_png_to_path plumbing handleSaveAs above
  // already uses for the whole board.
  const handleExportSelection = useCallback(
    async (nodeIds: Set<string>, edgeIds: Set<string>) => {
      if (!doc || !page || (nodeIds.size === 0 && edgeIds.size === 0)) return;
      setContextMenu(null);
      setExportingSelection(true);
      setExportError(null);
      try {
        const referencedNodeIds = new Set<string>();
        for (const edge of page.edges) {
          if (!edgeIds.has(edge.id)) continue;
          if (edge.source.nodeId) referencedNodeIds.add(edge.source.nodeId);
          if (edge.target.nodeId) referencedNodeIds.add(edge.target.nodeId);
        }
        const selectionPage: WhiteboardPage = {
          ...page,
          nodes: page.nodes.filter((n) => nodeIds.has(n.id) || referencedNodeIds.has(n.id)),
          edges: page.edges.filter((e) => edgeIds.has(e.id)),
        };
        if (selectionPage.nodes.length === 0 && selectionPage.edges.length === 0) return;
        const canvas = await renderWhiteboardToCanvas(selectionPage, undefined, imageSrcFor);
        const bytes = await canvasToPngBytes(canvas);
        const safeName = doc.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "Whiteboard";
        const destPath = await saveFileDialog({ defaultPath: `${safeName} - selection.png`, filters: [{ name: "PNG Image", extensions: ["png"] }] });
        if (!destPath) return;
        await invoke("export_whiteboard_to_path", { destPath, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to export selection:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setExportingSelection(false);
      }
    },
    [doc, page]
  );

  // Right-click "Delete" - same edges-then-nodes order WhiteboardCanvas.tsx's own keyboard Delete
  // handler uses (deleting a node cascades its own attached edges - see store.deleteNode - so
  // clearing explicitly-selected edges first avoids any ambiguity about which delete "owns" them).
  const handleDeleteSelection = useCallback(
    (nodeIds: Set<string>, edgeIds: Set<string>) => {
      if (!page) return;
      for (const id of edgeIds) {
        const edge = page.edges.find((e) => e.id === id);
        if (edge) store.deleteEdge(edge);
      }
      for (const id of nodeIds) {
        const node = page.nodes.find((n) => n.id === id);
        if (node) store.deleteNode(node);
      }
      setSelectedNodeIds(new Set());
      setSelectedEdgeIds(new Set());
      setContextMenu(null);
    },
    [page, store]
  );

  const armShape = useCallback((preset: ShapePreset) => {
    setHandArmed(false);
    setEraserArmed(false);
    setLaserArmed(false);
    setConnectorArmed(false);
    setArmedConnectorOverrides(undefined);
    setShapesMenuOpen(false);
    setArmedShapeType((prev) => {
      const isSame = prev === preset.type && JSON.stringify(armedNodeOverrides) === JSON.stringify(preset.overrides);
      return isSame ? null : preset.type;
    });
    setArmedNodeOverrides(preset.overrides);
  }, [armedNodeOverrides]);

  const armArrow = useCallback(
    (preset: ArrowPreset) => {
      setHandArmed(false);
      setEraserArmed(false);
      setLaserArmed(false);
      setArrowsMenuOpen(false);
      if (preset.kind === "freehand") {
        setConnectorArmed(false);
        setArmedConnectorOverrides(undefined);
        const startType = preset.startArrowType ?? "none";
        const isSame = armedShapeType === "freehand" && armedNodeOverrides?.endArrowType === preset.endArrowType && armedNodeOverrides?.startArrowType === startType;
        setArmedShapeType(isSame ? null : "freehand");
        setArmedNodeOverrides(isSame ? undefined : { endArrowType: preset.endArrowType, startArrowType: startType });
        return;
      }
      setArmedShapeType(null);
      setArmedNodeOverrides(undefined);
      const isSame = connectorArmed && JSON.stringify(armedConnectorOverrides) === JSON.stringify(preset.overrides);
      setConnectorArmed(!isSame);
      setArmedConnectorOverrides(isSame ? undefined : preset.overrides);
    },
    [armedShapeType, armedNodeOverrides, connectorArmed, armedConnectorOverrides]
  );

  const handleArmPenMode = useCallback(
    (highlighter: boolean) => {
      const currentlySame =
        armedShapeType === "freehand" && !armedNodeOverrides?.endArrowType && penHighlighter === highlighter;
      if (currentlySame) {
        setArmedShapeType(null);
        return;
      }
      deselectTools();
      setPenHighlighter(highlighter);
      if (highlighter) {
        if (penColor.toLowerCase() === "#111111" || penColor.toLowerCase() === "#ffffff") setPenColor("#fde047");
        if (penWidth < 6) setPenWidth(10);
      } else {
        if (penColor.toLowerCase() === "#fde047") setPenColor("#111111");
        if (penWidth >= 8) setPenWidth(2.5);
      }
      setArmedShapeType("freehand");
    },
    [armedShapeType, armedNodeOverrides, penHighlighter, penColor, penWidth, deselectTools]
  );

  const cycleGridStyle = useCallback(() => {
    const next: WhiteboardGridStyle =
      activeGridStyle === "dots" ? "lines" : activeGridStyle === "lines" ? "none" : "dots";
    store.setGridStyle(next);
  }, [activeGridStyle, store]);

  const selectionBounds = useMemo(() => {
    if (selectedNodes.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of selectedNodes) {
      if (n.x < minX) minX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.x + n.width > maxX) maxX = n.x + n.width;
      if (n.y + n.height > maxY) maxY = n.y + n.height;
    }
    return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
  }, [selectedNodes]);

  // Active slide frame & its content nodes when authoring transitions/animations in Edit Mode
  const activeEditorSlideFrame = useMemo(() => {
    if (!page) return undefined;
    if (selectedNodes.length === 1 && isArtboardNode(selectedNodes[0])) return selectedNodes[0];
    if (activeSlideFrameId) {
      const hit = orderedFrames.find((f) => f.id === activeSlideFrameId);
      if (hit) return hit;
    }
    return orderedFrames[0];
  }, [page, selectedNodes, activeSlideFrameId, orderedFrames]);

  const activeEditorSlideContentNodes = useMemo(() => {
    if (!page) return [];
    const nonFrames = page.nodes.filter((n) => !isArtboardNode(n));
    if (!activeEditorSlideFrame) return nonFrames;
    const f = activeEditorSlideFrame;
    const pad = 16;
    return nonFrames.filter((n) => {
      if (isSpeakerNoteForFrame(n, f)) return false;
      const cx = n.x + n.width / 2;
      const cy = n.y + n.height / 2;
      return cx >= f.x - pad && cx <= f.x + f.width + pad && cy >= f.y - pad && cy <= f.y + f.height + pad;
    });
  }, [page, activeEditorSlideFrame, isSpeakerNoteForFrame]);

  const activeEditorSlideAnimCount = useMemo(
    () =>
      activeEditorSlideContentNodes.reduce((sum, n) => sum + (n.animations?.length ?? 0), 0) +
      (activeEditorSlideFrame?.slideTransition && activeEditorSlideFrame.slideTransition.type !== "none" ? 1 : 0),
    [activeEditorSlideContentNodes, activeEditorSlideFrame]
  );

  const handlePreviewSlideTransition = useCallback((transition: NonNullable<WhiteboardNode["slideTransition"]>) => {
    const el = stageAnimRef.current;
    if (!el || typeof el.animate !== "function") return;
    stageAnimHandleRef.current?.cancel();
    stageBlurAnimHandleRef.current?.cancel();
    const built = buildSlideTransitionKeyframes(transition, 1);
    if (!built) return;
    if (built.veilKeyframes) {
      const veil = stageBlurVeilRef.current;
      if (veil && typeof veil.animate === "function") {
        veil.style.backgroundColor = built.veilColor ?? "";
        stageBlurAnimHandleRef.current = veil.animate(built.veilKeyframes, {
          duration: built.durationMs,
          easing: built.easing,
          fill: "none",
        });
      }
    }
    stageAnimHandleRef.current = el.animate(built.keyframes, {
      duration: built.durationMs,
      easing: built.easing,
      fill: "none",
    });
  }, []);

  if (store.loading || !doc || !page) {
    return (
      <div className="flex items-center justify-center w-full h-full text-gray-400 dark:text-neutral-500 text-sm">
        {store.loadError ? `Failed to load whiteboard: ${store.loadError}` : "Loading whiteboard…"}
      </div>
    );
  }

  const hasRightPanel = Boolean(
    !studyMode && !presentMode && (selectedNodes.length > 0 || selectedEdges.length > 0 || showLayerPanel || showAnimationPanel || topicDrawerNode)
  );
  const armedNodeIsSticky = armedShapeType === "note" && armedNodeOverrides?.fillColor === "#fef08a";
  const armedNodeIsFreehandArrow = armedShapeType === "freehand" && Boolean(armedNodeOverrides?.endArrowType);

  return (
    // pb tracks --docker-height (published by BottomDocker's own ResizeObserver - see
    // BoardStylePanel.tsx's identical comment on the same pattern) so the page tab strip sits flush
    // on the app's fixed bottom icon bar. It used to add a 16px buffer on top of that (to keep the
    // tab chevron clear of the docker's drag-region strip under sub-pixel DPI rounding), which showed
    // up as a dead white band under the tabs; the strip now carries its own small bottom padding
    // instead, so its controls still clear the docker by a few pixels with no visible gap. The
    // background matches the strip so any rounding sliver is invisible too.
    <div className={`flex flex-col w-full h-full bg-gray-50 dark:bg-neutral-900 ${presentMode ? "" : "pb-[var(--docker-height,64px)]"}`}>
      {!presentMode && (
      <div className="relative z-[35] flex items-center gap-1 px-2.5 h-10 bg-white dark:bg-neutral-900 border-b border-gray-200/80 dark:border-neutral-800 shrink-0">
        <ToolbarButton title="Back to whiteboards" onClick={() => void handleBack()}>
          <IoArrowBack size={16} />
        </ToolbarButton>
        <input
          type="text"
          value={doc.name}
          onChange={(e) => store.renameWhiteboard(e.target.value)}
          className="ml-0.5 mr-1 h-7 px-1.5 rounded-md border border-transparent hover:border-gray-200 dark:hover:border-neutral-700 focus:border-blue-400 dark:focus:border-blue-500 bg-transparent text-[13px] font-semibold text-neutral-800 dark:text-neutral-100 outline-none max-w-[240px]"
        />
        <div className="w-px h-4 bg-gray-200 dark:bg-neutral-700 mx-1" />
        <ToolbarButton title="Undo (Ctrl+Z)" disabled={!store.canUndo} onClick={store.undo}>
          <IoArrowUndo size={15} />
        </ToolbarButton>
        <ToolbarButton title="Redo (Ctrl+Y)" disabled={!store.canRedo} onClick={store.redo}>
          <IoArrowRedo size={15} />
        </ToolbarButton>
        {(hasMindmapNodes || selectedNodes.some((n) => isMindmapNode(n))) && (
          <>
            <div className="w-px h-4 bg-gray-200 dark:bg-neutral-700 mx-1" />
            <div className="relative">
              <ToolbarButton
                title="Auto-layout Mind Map tree (Ctrl+Shift+L)"
                active={autoLayoutMenuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setThemeMenuOpen(false);
                  setAutoLayoutMenuOpen((v) => !v);
                }}
              >
                <span className="flex items-center gap-0.5">
                  <TbSitemap size={15} />
                  <IoChevronDown size={10} />
                </span>
              </ToolbarButton>
              {autoLayoutMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-full mt-1 w-44 rounded-lg border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl py-1 text-xs text-neutral-700 dark:text-neutral-200 z-30"
                >
                  <button type="button" onClick={() => handleAutoLayout("right")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                    Right Tree
                  </button>
                  <button type="button" onClick={() => handleAutoLayout("balanced")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                    Balanced Radial
                  </button>
                  <button type="button" onClick={() => handleAutoLayout("topDown")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                    Top-Down Org / Roadmap
                  </button>
                </div>
              )}
            </div>
            {selectedNodes.length === 1 && isMindmapNode(selectedNodes[0]) && (
              <ToolbarButton
                title="Topic details, notes & resources"
                active={topicDrawerNodeId === selectedNodes[0].id}
                onClick={() =>
                  setTopicDrawerNodeId((prev) => (prev === selectedNodes[0].id ? null : selectedNodes[0].id))
                }
              >
                <IoReaderOutline size={15} />
              </ToolbarButton>
            )}
            <button
              type="button"
              onClick={() => {
                setStudyMode((prev) => {
                  const next = !prev;
                  if (next) {
                    deselectTools();
                    setSelectedNodeIds(new Set());
                    setSelectedEdgeIds(new Set());
                  }
                  return next;
                });
              }}
              title="Toggle Study Mode: click any topic to read notes, open links, and track progress"
              className={`flex items-center gap-1.5 h-7 px-2 rounded-md text-xs font-medium transition-colors ${
                studyMode
                  ? "bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900"
                  : "text-neutral-600 dark:text-neutral-300 hover:bg-gray-100 dark:hover:bg-neutral-800"
              }`}
            >
              <IoBookOutline size={14} />
              <span>{studyMode ? "Studying" : "Study"}</span>
              {mindmapProgress.total > 0 && (
                <span className={`text-[10px] tabular-nums px-1 rounded ${studyMode ? "bg-white/20" : "bg-gray-200/80 dark:bg-neutral-700"}`}>
                  {mindmapProgress.done}/{mindmapProgress.total}
                </span>
              )}
            </button>
          </>
        )}
        <div className="flex-1" />
        <ToolbarButton
          title="Find in whiteboard (Ctrl+F)"
          active={searchOpen}
          onClick={() => setSearchOpen((v) => !v)}
        >
          <IoSearchOutline size={15} />
        </ToolbarButton>
        <ToolbarButton
          title="Import Slides (PowerPoint / Google Slides / PDF), Markdown, or Mermaid"
          active={importModalTab !== null}
          onClick={() => setImportModalTab("slides")}
        >
          <IoCodeSlashOutline size={15} />
        </ToolbarButton>
        {/* Canvas Theme & Grid style switcher */}
        <div className="relative">
          <ToolbarButton
            title={`Canvas theme: ${activeCanvasTheme.label}`}
            active={themeMenuOpen}
            onClick={(e) => {
              e.stopPropagation();
              setAutoLayoutMenuOpen(false);
              setThemeMenuOpen((v) => !v);
            }}
          >
            <span className="flex items-center gap-1">
              <span
                className="w-3.5 h-3.5 rounded-full ring-1 ring-inset ring-black/25 dark:ring-white/30"
                style={{ backgroundColor: activeCanvasTheme.bg }}
              />
              <IoChevronDown size={10} />
            </span>
          </ToolbarButton>
          {themeMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1.5 w-60 rounded-xl border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl p-2.5 z-30 flex flex-col gap-2.5"
            >
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500 mb-1.5">Canvas Surface</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {WHITEBOARD_CANVAS_THEMES.map((theme) => {
                    const isActive = activeCanvasTheme.id === theme.id;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => store.setCanvasTheme(theme.id)}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          isActive
                            ? "border-blue-500 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300"
                            : "border-gray-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-gray-50 dark:hover:bg-neutral-700/60"
                        }`}
                      >
                        <span
                          className="w-3.5 h-3.5 rounded-full shrink-0 ring-1 ring-inset ring-black/20"
                          style={{ backgroundColor: theme.bg }}
                        />
                        <span className="truncate">{theme.label.split(" ")[0]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="border-t border-gray-100 dark:border-neutral-700/70 pt-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500 mb-1.5">Grid Style</p>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      ["dots", "Dots"],
                      ["lines", "Lines"],
                      ["none", "None"],
                    ] as [WhiteboardGridStyle, string][]
                  ).map(([g, label]) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => store.setGridStyle(g)}
                      className={`h-7 rounded-md text-xs font-medium transition-colors ${
                        activeGridStyle === g
                          ? "bg-blue-600 text-white"
                          : "bg-gray-100 dark:bg-neutral-700/70 text-neutral-600 dark:text-neutral-300 hover:bg-gray-200 dark:hover:bg-neutral-700"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="border-t border-gray-100 dark:border-neutral-700/70 pt-2 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500">
                    Edge Rulers
                  </p>
                  <span className="text-[10px] font-mono text-gray-400 dark:text-neutral-500">Shift+R</span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  <button
                    type="button"
                    onClick={() => updateRulerConfig((p) => ({ ...p, top: false, bottom: false, left: false, right: false }))}
                    className={`h-6 rounded-md text-[11px] font-medium transition-colors ${
                      !hasAnyRulerEnabled(rulerConfig)
                        ? "bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900"
                        : "bg-gray-100 dark:bg-neutral-700/70 text-neutral-600 dark:text-neutral-300 hover:bg-gray-200 dark:hover:bg-neutral-700"
                    }`}
                  >
                    Off
                  </button>
                  <button
                    type="button"
                    onClick={() => updateRulerConfig((p) => ({ ...p, top: true, left: true, bottom: false, right: false }))}
                    className={`h-6 rounded-md text-[11px] font-medium transition-colors ${
                      rulerConfig.top && rulerConfig.left && !rulerConfig.bottom && !rulerConfig.right
                        ? "bg-blue-600 text-white"
                        : "bg-gray-100 dark:bg-neutral-700/70 text-neutral-600 dark:text-neutral-300 hover:bg-gray-200 dark:hover:bg-neutral-700"
                    }`}
                  >
                    Top & Left
                  </button>
                  <button
                    type="button"
                    onClick={() => updateRulerConfig((p) => ({ ...p, top: true, bottom: true, left: true, right: true }))}
                    className={`h-6 rounded-md text-[11px] font-medium transition-colors ${
                      rulerConfig.top && rulerConfig.bottom && rulerConfig.left && rulerConfig.right
                        ? "bg-blue-600 text-white"
                        : "bg-gray-100 dark:bg-neutral-700/70 text-neutral-600 dark:text-neutral-300 hover:bg-gray-200 dark:hover:bg-neutral-700"
                    }`}
                  >
                    All 4
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      ["top", "Top"],
                      ["bottom", "Bottom"],
                      ["left", "Left"],
                      ["right", "Right"],
                    ] as ["top" | "bottom" | "left" | "right", string][]
                  ).map(([edge, label]) => (
                    <button
                      key={edge}
                      type="button"
                      onClick={() => updateRulerConfig((p) => ({ ...p, [edge]: !p[edge] }))}
                      className={`h-6 rounded-md text-[10px] font-medium border transition-colors ${
                        rulerConfig[edge]
                          ? "border-blue-500 bg-blue-50 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300"
                          : "border-gray-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 hover:bg-gray-50 dark:hover:bg-neutral-700/60"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {(
                    [
                      ["px", "px"],
                      ["cm", "cm"],
                      ["in", "in"],
                      ["grid", "grid"],
                    ] as [WhiteboardRulerUnit, string][]
                  ).map(([unit, label]) => (
                    <button
                      key={unit}
                      type="button"
                      onClick={() => updateRulerConfig((p) => ({ ...p, unit }))}
                      className={`h-6 rounded-md text-[10px] font-medium transition-colors ${
                        rulerConfig.unit === unit
                          ? "bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900"
                          : "bg-gray-100 dark:bg-neutral-700/70 text-neutral-600 dark:text-neutral-300 hover:bg-gray-200 dark:hover:bg-neutral-700"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="border-t border-gray-100 dark:border-neutral-700/70 pt-2 space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500">
                  Brand Kit
                </p>
                <button
                  type="button"
                  onClick={handleApplyBrandKitToPage}
                  className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-gray-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 hover:border-blue-400 dark:hover:border-blue-500 transition-colors"
                >
                  <span
                    className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                    style={{ background: `linear-gradient(135deg, ${brandKit.primaryColor}, ${brandKit.accentColor})` }}
                  />
                  Apply Brand to Slide / Deck
                </button>
                {brandKit.logoPath && (
                  <button
                    type="button"
                    onClick={() => void handleInsertBrandLogo()}
                    className="w-full px-2.5 py-1.5 rounded-lg text-xs font-medium bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors"
                  >
                    + Insert Brand Logo
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
        <ToolbarButton
          title="Command Palette (Ctrl+K)"
          active={commandPaletteOpen}
          onClick={() => setCommandPaletteOpen((v) => !v)}
        >
          <IoTerminalOutline size={15} />
        </ToolbarButton>
        <div className="relative flex items-center">
          <button
            type="button"
            onClick={() => enterPresentMode()}
            title={
              presentationDeck.length > 1
                ? `Present ${presentationDeck.length} slides${slideshowSettings.autoAdvance ? ` (Auto ${slideshowSettings.intervalSeconds}s)` : ""}`
                : "Present canvas"
            }
            className="flex items-center gap-1 h-7 pl-2 pr-1.5 rounded-l-md text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <IoPlayOutline size={14} />
            <span>Present</span>
            {presentationDeck.length > 1 && (
              <span className="text-[10px] tabular-nums px-1 rounded bg-gray-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300">
                {presentationDeck.length}
              </span>
            )}
          </button>
          <button
            type="button"
            aria-label="Presentation options"
            aria-expanded={presentMenuOpen}
            title="Presentation options & slideshow settings"
            onClick={(e) => {
              e.stopPropagation();
              setPresentMenuOpen((v) => !v);
            }}
            className={`h-7 px-1 rounded-r-md flex items-center justify-center text-neutral-600 dark:text-neutral-300 border-l border-gray-200 dark:border-neutral-700 hover:bg-gray-100 dark:hover:bg-neutral-800 transition-colors ${
              presentMenuOpen ? "bg-gray-100 dark:bg-neutral-800" : ""
            }`}
          >
            <IoChevronDown size={12} />
          </button>

          {presentMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1.5 w-52 rounded-lg border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl py-1 text-xs text-neutral-700 dark:text-neutral-200 z-50"
            >
              <button
                type="button"
                onClick={() => {
                  setPresentMenuOpen(false);
                  enterPresentMode();
                }}
                className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
              >
                <IoPlayOutline size={14} className="text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span className="font-medium flex-1">Start now</span>
              </button>
              {presentationDeck.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setPresentMenuOpen(false);
                    enterPresentMode(0);
                  }}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
                >
                  <IoPlayOutline size={14} className="text-neutral-400 shrink-0" />
                  <span className="flex-1">Start from Slide 1</span>
                </button>
              )}
              <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
              <button
                type="button"
                onClick={() => {
                  setPresentMenuOpen(false);
                  setSlideshowSettingsOpen(true);
                }}
                className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
              >
                <IoSettingsOutline size={14} className="text-neutral-500 dark:text-neutral-400 shrink-0" />
                <span className="flex-1">Settings…</span>
                {slideshowSettings.autoAdvance && (
                  <span className="text-[10px] tabular-nums px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 font-medium">
                    {slideshowSettings.intervalSeconds}s
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
        <button
          type="button"
          title="Slide Transitions & Object Animations"
          onClick={() => {
            setShowAnimationPanel((v) => {
              const next = !v;
              if (next) {
                setShowLayerPanel(false);
                setTopicDrawerNodeId(null);
              }
              return next;
            });
          }}
          className={`flex items-center gap-1 h-7 px-2 rounded-md text-xs font-medium transition-colors ${
            showAnimationPanel
              ? "bg-blue-600 text-white shadow-xs"
              : "text-neutral-700 dark:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-800"
          }`}
        >
          <IoSparklesOutline size={13} />
          <span>Animate</span>
          {activeEditorSlideAnimCount > 0 && (
            <span
              className={`text-[10px] tabular-nums px-1 rounded ${
                showAnimationPanel
                  ? "bg-white/20 text-white"
                  : "bg-blue-500/15 text-blue-600 dark:text-blue-400"
              }`}
            >
              {activeEditorSlideAnimCount}
            </span>
          )}
        </button>
        <ToolbarButton
          title={showLayerPanel ? "Hide layers" : "Layers"}
          active={showLayerPanel}
          onClick={() => {
            setShowLayerPanel((v) => {
              const next = !v;
              if (next) setShowAnimationPanel(false);
              return next;
            });
          }}
        >
          <IoLayersOutline size={15} />
        </ToolbarButton>
        <LinksControl self={{ kind: "whiteboard", id: whiteboardId }} title={doc.name} variant="header" />
        {store.isSaving && <span className="text-xs text-gray-400 dark:text-neutral-500 mr-1">Saving…</span>}
        {exportError && <span className="text-xs text-red-500 dark:text-red-400 mr-1">{exportError}</span>}
        {imageError && (
          <button
            type="button"
            onClick={() => setImageError(null)}
            className="text-xs text-red-500 dark:text-red-400 mr-1 underline decoration-dotted"
            title="Dismiss"
          >
            {imageError}
          </button>
        )}
        <div className="relative ml-0.5">
          <button
            type="button"
            disabled={isExporting}
            onClick={() => setExportMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900 text-xs font-medium hover:opacity-90 active:scale-[0.97] transition disabled:opacity-50"
          >
            <IoDownloadOutline size={14} />
            {isExporting ? "Exporting…" : "Export"}
          </button>
          {exportMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setExportMenuOpen(false)} />
              <div className="absolute right-0 top-8 z-50 w-60 rounded-xl border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl py-1 text-xs text-neutral-700 dark:text-neutral-200">
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500">Send to Studio</p>
                <button
                  type="button"
                  onClick={() => void handleAnimateInVideoStudio()}
                  className="w-full flex items-center justify-between gap-2 text-left px-3 py-1.5 font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/15"
                >
                  <span>Animate as Video Scene →</span>
                  <span className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300">
                    Motion
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendToDesignStudio()}
                  className="w-full text-left px-3 py-1.5 font-medium text-neutral-800 dark:text-neutral-100 hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  Send to Design Studio →
                </button>
                <button
                  type="button"
                  onClick={() => void handleSendToVideoStudio()}
                  className="w-full text-left px-3 py-1.5 font-medium text-neutral-800 dark:text-neutral-100 hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  Send image to Video Studio →
                </button>
                <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Save to library</p>
                <button type="button" onClick={() => void handleExport("png")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PNG image
                </button>
                <button type="button" onClick={() => void handleExport("pdf")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PDF document
                </button>
                <button type="button" onClick={() => void handleExport("svg")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  SVG vector
                </button>
                <button type="button" onClick={() => void handleExportPptx(false)} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PowerPoint (.pptx)
                </button>
                <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
                <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Save as…</p>
                <button type="button" onClick={() => void handleSaveAs("png")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PNG image…
                </button>
                <button type="button" onClick={() => void handleSaveAs("pdf")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PDF document…
                </button>
                <button type="button" onClick={() => void handleSaveAs("svg")} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  SVG vector…
                </button>
                <button type="button" onClick={() => void handleExportPptx(true)} className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700">
                  PowerPoint (.pptx)…
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setExportMenuOpen(false);
                    setImportModalTab("exportMd");
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  Markdown outline…
                </button>
                {(orderedFrames.length > 0 || doc.pages.length > 1) && (
                  <>
                    <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
                    <p className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400">Multi-page PDF</p>
                    {orderedFrames.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleExportMultiPagePdf("framesDeck", true)}
                        className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                      >
                        Frames slide deck ({orderedFrames.length})…
                      </button>
                    )}
                    {doc.pages.length > 1 && (
                      <button
                        type="button"
                        onClick={() => void handleExportMultiPagePdf("allPages", true)}
                        className="w-full text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                      >
                        All pages ({doc.pages.length})…
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      )}

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {!presentMode && slidesViewMode === "thumbnails" && orderedFrames.length > 0 && page && (
          <WhiteboardSlideThumbnails
            frames={orderedFrames}
            nodes={page.nodes}
            edges={page.edges}
            activeFrameId={activeSlideFrameId}
            imageSrcFor={(fileName) => assetUrlFor(fileName) ?? undefined}
            onSelectFrame={selectThumbnailFrame}
            onSwitchToStrip={() => selectSlidesViewMode("strip")}
          />
        )}
      <div
        className="relative flex-1 min-w-0 min-h-0"
        ref={canvasHostRef}
        onPointerDownCapture={(e) => {
          if (
            !presentMode ||
            !slideshowSettings.tapToAdvance ||
            armedShapeType === "freehand" ||
            slideshowSettingsOpen ||
            !e.isPrimary ||
            e.button !== 0
          ) {
            presentTapRef.current = null;
            return;
          }
          if (e.target instanceof Element && e.target.closest("button, input, textarea, select, a, [data-present-hud]")) {
            presentTapRef.current = null;
            return;
          }
          presentTapRef.current = { x: e.clientX, y: e.clientY, time: Date.now(), pointerId: e.pointerId };
        }}
        onPointerUpCapture={(e) => {
          const down = presentTapRef.current;
          presentTapRef.current = null;
          if (!down || down.pointerId !== e.pointerId) return;
          if (!presentMode || !slideshowSettings.tapToAdvance || armedShapeType === "freehand" || slideshowSettingsOpen) return;
          const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
          const elapsed = Date.now() - down.time;
          if (dist <= 8 && elapsed < 450 && (presentationDeck.length > 1 || activeSlideMaxBuildStep > 0)) {
            advancePresentStep();
          }
        }}
      >
        {presentMode && slideshowSettings.autoAdvance && slideshowSettings.showAutoProgress && presentationDeck.length > 1 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] z-30 bg-black/15 dark:bg-white/10 overflow-hidden">
            <div
              ref={autoProgressBarRef}
              className={`h-full w-full origin-left will-change-transform ${
                autoSlidePaused ? "bg-amber-400" : "bg-indigo-500"
              }`}
              style={{ transform: "scaleX(0)" }}
            />
          </div>
        )}
        {(presentMode || showAnimationPanel) && (
          <div
            ref={stageBlurVeilRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-20 backdrop-blur-md bg-white/15 dark:bg-black/20 opacity-0 will-change-[opacity]"
          />
        )}
        <div
          ref={stageAnimRef}
          className={`w-full h-full ${presentMode || showAnimationPanel ? "will-change-[transform,opacity] [backface-visibility:hidden]" : ""}`}
        >
        <WhiteboardCanvas
          ref={canvasRef}
          presentMode={presentMode}
          presentBuildStep={presentBuildStep}
          presentSlideKey={`${presentSlideIndex}-${activePresentEntry?.id ?? page?.id ?? ""}`}
          presentSlideSize={activePresentFrame ? { width: activePresentFrame.width, height: activePresentFrame.height } : undefined}
          showAnimationBadges={showAnimationPanel}
          removingBackgroundNodeId={removingBackgroundNodeId}
          imageSrcFor={imageSrcFor}
          onImageDrop={(files, docPoint) => void addImagesFromBlobs(files, docPoint)}
          onSlidesFileDrop={(file, docPoint) => void handleSlidesFileDrop(file, docPoint)}
          croppingNodeId={croppingNodeId}
          setCroppingNodeId={setCroppingNodeId}
          previewNodes={previewNodes}
          previewEdges={previewEdges}
          page={canvasPage ?? page}
          showGrid={doc.showGrid}
          canvasTheme={doc.canvasTheme}
          gridStyle={activeGridStyle}
          snapToGrid={doc.snapToGrid}
          zoom={zoom}
          onZoomChange={setZoom}
          pan={pan}
          onPanChange={setPan}
          selectedNodeIds={selectedNodeIds}
          selectedEdgeIds={selectedEdgeIds}
          onSelectionChange={handleSelectionChange}
          onAddNode={(node) => store.addNode(armedNodeOverrides ? { ...node, ...armedNodeOverrides } : node)}
          onAddNodeWithEdge={store.addNodeWithEdge}
          onEditNode={store.editNode}
          onBatchEditNodes={store.batchEditNodes}
          onLiveNodesChange={setLiveNodesOverride}
          onLiveEdgesChange={setLiveEdgesOverride}
          onDeleteNode={(node) => {
            store.deleteNode(node);
            setSelectedNodeIds((prev) => {
              if (!prev.has(node.id)) return prev;
              const next = new Set(prev);
              next.delete(node.id);
              return next;
            });
          }}
          onAddEdge={store.addEdge}
          onEditEdge={store.editEdge}
          onBatchEditItems={store.batchEditItems}
          onDeleteEdge={(edge) => {
            store.deleteEdge(edge);
            setSelectedEdgeIds((prev) => {
              if (!prev.has(edge.id)) return prev;
              const next = new Set(prev);
              next.delete(edge.id);
              return next;
            });
          }}
          armedShapeType={armedShapeType}
          handArmed={handArmed}
          eraserArmed={eraserArmed}
          smartInkEnabled={smartInkEnabled && !armedNodeIsFreehandArrow}
          onEraserDeleteNodes={handleEraserDeleteNodes}
          penColor={penColor}
          penWidth={penWidth}
          penHighlighter={penHighlighter}
          onShapePlaced={() => {
            setArmedShapeType(null);
            setArmedNodeOverrides(undefined);
          }}
          connectorArmed={connectorArmed}
          armedConnectorOverrides={armedConnectorOverrides}
          laserArmed={laserArmed}
          spotlightArmed={spotlightArmed}
          onQuickConnectArrowClick={(nodeId, side, point) => setQuickConnectPicker({ nodeId, side, x: point.x, y: point.y })}
          onItemContextMenu={(nodeIds, edgeIds, point) => setContextMenu({ x: point.x, y: point.y, nodeIds, edgeIds })}
          onTableRangeChange={(nodeId, range) => setTableRangeSelection(range ? { nodeId, range } : null)}
          studyMode={studyMode || (presentMode && armedShapeType !== "freehand")}
          onOpenTopicDrawer={(nodeId) => setTopicDrawerNodeId(nodeId)}
          formatPainterActive={formatPainterArmed}
          onApplyFormatPainter={handleApplyFormatPainterToNode}
        />
        </div>
        {!presentMode && (
          <WhiteboardRulers
            config={rulerConfig}
            pan={pan}
            zoom={zoom}
            viewportWidth={viewportSize.width}
            viewportHeight={viewportSize.height}
            isDarkCanvas={Boolean(activeCanvasTheme.isDark)}
            selectionBounds={selectionBounds}
            hostRef={canvasHostRef}
            onCycleUnit={cycleRulerUnit}
          />
        )}
        {!presentMode && !studyMode && !showToolRail && (
          <button
            type="button"
            title="Show tools (Ctrl+\)"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setShowToolRail(true)}
            style={{ left: rulerConfig.left ? RULER_THICKNESS + 8 : 10 }}
            className="absolute top-1/2 -translate-y-1/2 z-20 flex items-center justify-center w-7 h-11 rounded-xl bg-white dark:bg-neutral-900 border border-gray-200/90 dark:border-neutral-700/90 shadow-lg text-neutral-500 dark:text-neutral-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors"
          >
            <IoChevronForward size={15} />
          </button>
        )}
        {!presentMode && !studyMode && showToolRail && (
          <WhiteboardToolRail
            leftOffsetPx={rulerConfig.left ? RULER_THICKNESS + 10 : 12}
            armedShapeType={armedShapeType}
            armedNodeIsSticky={armedNodeIsSticky}
            armedNodeIsFreehandArrow={armedNodeIsFreehandArrow}
            handArmed={handArmed}
            eraserArmed={eraserArmed}
            connectorArmed={connectorArmed}
            laserArmed={laserArmed}
            formatPainterArmed={formatPainterArmed}
            canFormatPaint={selectedNodes.length > 0 || Boolean(copiedStyle)}
            penHighlighter={penHighlighter}
            penColor={penColor}
            penWidth={penWidth}
            smartInkEnabled={smartInkEnabled}
            shapesMenuOpen={shapesMenuOpen}
            arrowsMenuOpen={arrowsMenuOpen}
            iconsMenuOpen={iconsMenuOpen}
            emojisMenuOpen={emojisMenuOpen}
            shapesPopover={
              shapesMenuOpen ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-full top-0 ml-2 w-[284px] max-h-[70vh] overflow-y-auto bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl shadow-xl p-2 grid grid-cols-3 gap-1 z-30"
                >
                  {SHAPE_PRESET_GROUPS.map((group) => (
                    <React.Fragment key={group.label}>
                      <p className="col-span-3 text-[10px] font-medium uppercase tracking-wide text-gray-400 dark:text-neutral-500 px-1 pt-1 first:pt-0">{group.label}</p>
                      {group.presets.map((preset) => {
                        const active = armedShapeType === preset.type && JSON.stringify(armedNodeOverrides) === JSON.stringify(preset.overrides);
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => armShape(preset)}
                            className={`flex flex-col items-center gap-0.5 p-1.5 rounded-md ${active ? "bg-blue-100 dark:bg-blue-500/30" : "hover:bg-gray-100 dark:hover:bg-neutral-700"}`}
                          >
                            <ShapePresetPreview preset={preset} />
                            <span className="text-[10px] text-gray-500 dark:text-neutral-400">{preset.label}</span>
                          </button>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </div>
              ) : null
            }
            arrowsPopover={
              arrowsMenuOpen ? (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-full top-0 ml-2 w-[240px] max-h-[70vh] overflow-y-auto bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-xl shadow-xl p-2 flex flex-col gap-0.5 z-30"
                >
                  {ARROW_PRESETS.map((preset) => {
                    const active =
                      preset.kind === "freehand"
                        ? armedShapeType === "freehand" && armedNodeOverrides?.endArrowType === preset.endArrowType && (armedNodeOverrides?.startArrowType ?? "none") === (preset.startArrowType ?? "none")
                        : connectorArmed && JSON.stringify(armedConnectorOverrides) === JSON.stringify(preset.overrides);
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => armArrow(preset)}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded-md ${active ? "bg-blue-100 dark:bg-blue-500/30" : "hover:bg-gray-100 dark:hover:bg-neutral-700"}`}
                      >
                        <ArrowPresetPreview preset={preset} />
                        <span className="text-xs text-gray-600 dark:text-neutral-300">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null
            }
            onSelectTool={deselectTools}
            onToggleHand={() => {
              const next = !handArmed;
              deselectTools();
              if (next) setHandArmed(true);
            }}
            onToggleEraser={() => {
              const next = !eraserArmed;
              deselectTools();
              if (next) setEraserArmed(true);
            }}
            onToggleShapesMenu={(e) => {
              e.stopPropagation();
              setShapesMenuOpen((prev) => {
                const next = !prev;
                if (next) {
                  setArrowsMenuOpen(false);
                  setIconsMenuOpen(false);
                  setEmojisMenuOpen(false);
                  setLaserArmed(false);
                  setHandArmed(false);
                }
                return next;
              });
            }}
            onArmSticky={() => {
              const isAlreadySticky = armedShapeType === "note" && armedNodeOverrides?.fillColor === "#fef08a";
              deselectTools();
              if (!isAlreadySticky) {
                setArmedShapeType("note");
                setArmedNodeOverrides({
                  fillColor: "#fef08a",
                  strokeColor: "#eab308",
                  strokeWidth: 1.5,
                  cornerRadius: 8,
                  shadowEnabled: true,
                  shadowBlur: 10,
                  shadowOffsetY: 3,
                  shadowOpacity: 0.14,
                });
              }
            }}
            onArmText={() => {
              const next = armedShapeType !== "text";
              deselectTools();
              if (next) setArmedShapeType("text");
            }}
            onArmMindmapTopic={() => {
              const next = armedShapeType !== "mindmapTopic";
              deselectTools();
              if (next) setArmedShapeType("mindmapTopic");
            }}
            onToggleArrowsMenu={(e) => {
              e.stopPropagation();
              setArrowsMenuOpen((prev) => {
                const next = !prev;
                if (next) {
                  setShapesMenuOpen(false);
                  setIconsMenuOpen(false);
                  setEmojisMenuOpen(false);
                  setLaserArmed(false);
                  setHandArmed(false);
                }
                return next;
              });
            }}
            onArmPen={handleArmPenMode}
            onPenColorChange={setPenColor}
            onPenWidthChange={setPenWidth}
            onToggleSmartInk={() => setSmartInkEnabled((v) => !v)}
            onArmFrame={() => {
              const next = armedShapeType !== "artboard";
              deselectTools();
              if (next) setArmedShapeType("artboard");
            }}
            onToggleIconsMenu={(e) => {
              e.stopPropagation();
              setIconsMenuOpen((prev) => {
                const next = !prev;
                if (next) {
                  setShapesMenuOpen(false);
                  setArrowsMenuOpen(false);
                  setEmojisMenuOpen(false);
                  setLaserArmed(false);
                  setHandArmed(false);
                }
                return next;
              });
            }}
            onInsertIcon={handleInsertIconNode}
            onToggleEmojisMenu={(e) => {
              e.stopPropagation();
              setEmojisMenuOpen((prev) => {
                const next = !prev;
                if (next) {
                  setShapesMenuOpen(false);
                  setArrowsMenuOpen(false);
                  setIconsMenuOpen(false);
                  setLaserArmed(false);
                  setHandArmed(false);
                }
                return next;
              });
            }}
            onInsertEmoji={handleInsertEmojiNode}
            onInsertImage={() => void handleInsertImage()}
            onInsertEquation={handleInsertEquationNode}
            onToggleFormatPainter={handleToggleFormatPainter}
            onToggleLaser={() => {
              const next = !laserArmed;
              deselectTools();
              if (next) setLaserArmed(true);
            }}
            onHideRail={() => setShowToolRail(false)}
          />
        )}
        {!presentMode && page.nodes.length === 0 && page.edges.length === 0 && (
          <WhiteboardEmptyState
            onInsertTemplate={insertTemplateOntoPage}
            onOpenImport={() => setImportModalTab("markdown")}
            onOpenSlidesImport={() => setImportModalTab("slides")}
            isDarkCanvas={Boolean(activeCanvasTheme.isDark)}
          />
        )}
        {slideDropStatus && (
          <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3.5 py-2 rounded-full bg-neutral-900 text-white text-xs font-medium shadow-xl">
            <span className="w-3 h-3 rounded-full border-2 border-white border-t-transparent animate-spin" />
            <span>{slideDropStatus}</span>
          </div>
        )}
        {!presentMode && !showViewPill && (
          <button
            type="button"
            title="Show zoom & view controls"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => toggleViewPill(true)}
            style={{
              left: rulerConfig.left ? RULER_THICKNESS + 10 : 12,
              bottom: rulerConfig.bottom ? RULER_THICKNESS + 10 : 12,
            }}
            className="absolute z-20 flex items-center gap-1 h-8 px-2 rounded-lg bg-white dark:bg-neutral-900 border border-gray-200/90 dark:border-neutral-700/90 shadow-lg text-[11px] font-medium tabular-nums text-neutral-600 dark:text-neutral-300 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-50 dark:hover:bg-neutral-800 transition-colors select-none"
          >
            <span>{Math.round(zoom * 100)}%</span>
            <IoChevronForward size={13} />
          </button>
        )}
        {!presentMode && showViewPill && (
          <WhiteboardViewPill
            zoom={zoom}
            gridStyle={activeGridStyle}
            snapToGrid={doc.snapToGrid}
            showMinimap={showMinimap}
            rulersActive={hasAnyRulerEnabled(rulerConfig)}
            leftOffsetPx={rulerConfig.left ? RULER_THICKNESS + 10 : 12}
            bottomOffsetPx={rulerConfig.bottom ? RULER_THICKNESS + 10 : 12}
            onZoomOut={() => canvasRef.current?.zoomBy(1 / 1.25)}
            onZoomIn={() => canvasRef.current?.zoomBy(1.25)}
            onResetZoom={() => canvasRef.current?.resetView()}
            onFitToContent={() => canvasRef.current?.fitToContent(computeContentBounds(canvasPage ?? page))}
            onCycleGridStyle={cycleGridStyle}
            onToggleSnap={() => store.setSnapToGrid(!doc.snapToGrid)}
            onToggleRulers={toggleAllRulers}
            onToggleMinimap={() => setShowMinimap((v) => !v)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onHidePill={() => toggleViewPill(false)}
          />
        )}
        {commandPaletteOpen && (
          <WhiteboardCommandPalette
            commands={paletteCommands}
            onClose={() => setCommandPaletteOpen(false)}
          />
        )}
        {importModalTab && page && (
          <WhiteboardImportModal
            page={page}
            initialTab={importModalTab}
            onSaveSlideImage={saveSlideImage}
            onAppendPages={(newPages) => {
              store.appendPages(newPages);
              setSelectedNodeIds(new Set());
              setSelectedEdgeIds(new Set());
            }}
            onInsertItems={(newNodes, newEdges) => {
              store.pasteItems(newNodes, newEdges);
              const firstFrame = newNodes.find((n) => n.shapeType === "artboard");
              if (firstFrame && newNodes.filter((n) => n.shapeType === "artboard").length >= 2) {
                setSelectedNodeIds(new Set());
                setSelectedEdgeIds(new Set());
                requestAnimationFrame(() =>
                  canvasRef.current?.animateFitToBounds(
                    { minX: firstFrame.x, minY: firstFrame.y, maxX: firstFrame.x + firstFrame.width, maxY: firstFrame.y + firstFrame.height },
                    48,
                    340
                  )
                );
              } else {
                setSelectedNodeIds(new Set(newNodes.map((n) => n.id)));
                setSelectedEdgeIds(new Set());
                if (newNodes.length > 0) {
                  const minX = Math.min(...newNodes.map((n) => n.x));
                  const minY = Math.min(...newNodes.map((n) => n.y));
                  const maxX = Math.max(...newNodes.map((n) => n.x + n.width));
                  const maxY = Math.max(...newNodes.map((n) => n.y + n.height));
                  requestAnimationFrame(() => canvasRef.current?.animateFitToBounds({ minX, minY, maxX, maxY }, 64, 340));
                }
              }
            }}
            onClose={() => setImportModalTab(null)}
          />
        )}
        {shortcutsOpen && <WhiteboardShortcutsModal onClose={() => setShortcutsOpen(false)} />}
        {editingEdgeLabel && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute top-14 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-800 border border-blue-400 shadow-xl"
          >
            <span className="text-[11px] font-medium text-gray-500 dark:text-neutral-400">Connector label:</span>
            <input
              autoFocus
              type="text"
              value={editingEdgeLabel.value}
              onChange={(e) => setEditingEdgeLabel((prev) => (prev ? { ...prev, value: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  store.editEdge(editingEdgeLabel.edge, { ...editingEdgeLabel.edge, label: editingEdgeLabel.value.trim(), updatedAt: Date.now() });
                  setEditingEdgeLabel(null);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingEdgeLabel(null);
                }
              }}
              placeholder="e.g. Yes, HTTPS, Next…"
              className="w-44 h-7 px-2 rounded border border-gray-200 dark:border-neutral-700 bg-gray-50 dark:bg-neutral-900 text-xs text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-500"
            />
            <button
              type="button"
              onClick={() => {
                store.editEdge(editingEdgeLabel.edge, { ...editingEdgeLabel.edge, label: editingEdgeLabel.value.trim(), updatedAt: Date.now() });
                setEditingEdgeLabel(null);
              }}
              className="h-7 px-2.5 rounded bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
            >
              Save
            </button>
          </div>
        )}
        {!studyMode && !presentMode && selectedNodes.length === 1 && selectedNodes[0].shapeType === "text" && (
          <WhiteboardTextToolbar node={selectedNodes[0]} onUpdateNode={store.editNode} offsetRight={hasRightPanel} />
        )}
        {!studyMode &&
          !presentMode &&
          !liveNodesOverride &&
          !liveEdgesOverride &&
          !editingEdgeLabel &&
          ((selectedNodes.length === 1 && selectedEdges.length === 0) ||
            (selectedEdges.length === 1 && selectedNodes.length === 0)) && (
            <WhiteboardFloatingBar
              node={selectedNodes.length === 1 ? selectedNodes[0] : null}
              edge={selectedEdges.length === 1 ? selectedEdges[0] : null}
              allNodes={(canvasPage ?? page).nodes}
              pan={pan}
              zoom={zoom}
              viewportWidth={viewportSize.width}
              viewportHeight={viewportSize.height}
              onEditNode={store.editNode}
              onEditEdge={store.editEdge}
              onSwitchShape={handleSwitchShape}
              onDuplicateNode={handleDuplicateNode}
              onDuplicateEdge={handleDuplicateEdge}
              onDeleteNode={(node) => {
                store.deleteNode(node);
                setSelectedNodeIds(new Set());
              }}
              onDeleteEdge={(edge) => {
                store.deleteEdge(edge);
                setSelectedEdgeIds(new Set());
              }}
              onEditEdgeLabel={(edge) => setEditingEdgeLabel({ edge, value: edge.label ?? "" })}
            />
          )}
        {!studyMode && !presentMode && selectedMindmapNode && (
          <WhiteboardMindmapBar
            hasChildren={(mindmapCollapsedInfo?.childrenByParent.get(selectedMindmapNode.id)?.length ?? 0) > 0}
            isCollapsed={Boolean(selectedMindmapNode.mindmapCollapsed)}
            canMoveUp={reorderMindmapSibling(selectedMindmapNode.id, "up", page).after.length > 0}
            canMoveDown={reorderMindmapSibling(selectedMindmapNode.id, "down", page).after.length > 0}
            activeColorKey={selectedMindmapNode.mindmapColorKey}
            offsetRight={hasRightPanel}
            onAddChild={handleMindmapAddChild}
            onAddSibling={handleMindmapAddSibling}
            onInsertParent={handleMindmapInsertParent}
            onAutoLayout={handleAutoLayout}
            onRecolorBranch={handleMindmapRecolorBranch}
            onToggleCollapse={() =>
              store.editNode(selectedMindmapNode, {
                ...selectedMindmapNode,
                mindmapCollapsed: !selectedMindmapNode.mindmapCollapsed,
              })
            }
            onExpandAll={() => handleMindmapExpandCollapseAll(false)}
            onCollapseAll={() => handleMindmapExpandCollapseAll(true)}
            onReorderSibling={handleMindmapReorderSibling}
            onSelectSubtree={handleMindmapSelectSubtree}
            onDeleteSubtree={handleMindmapDeleteSubtree}
            onExportToDoc={() => void handleMindmapExportToDoc()}
          />
        )}
        {!studyMode && !presentMode && (
          <WhiteboardAlignToolbar
            selectedCount={selectedNodes.length}
            hasGrouped={selectedNodes.some((n) => Boolean(n.groupId))}
            onAlign={handleAlign}
            onDistribute={handleDistribute}
            onMatchSize={handleMatchSize}
            onTidyUp={handleTidyUp}
            onGroup={handleGroup}
            onUngroup={handleUngroup}
            offsetRight={hasRightPanel}
          />
        )}
        {searchOpen && !presentMode && (
          <WhiteboardSearchBar
            query={searchQuery}
            onQueryChange={handleSearchQueryChange}
            matches={searchMatches}
            activeIndex={searchMatchIndex}
            activePageId={doc.activePageId}
            onNext={() => handleSearchStep(1)}
            onPrev={() => handleSearchStep(-1)}
            onClose={() => setSearchOpen(false)}
          />
        )}
        {topicDrawerNode && !presentMode && (
          <WhiteboardTopicDrawer
            node={topicDrawerNode}
            studyMode={studyMode}
            onUpdateNode={store.editNode}
            onClose={() => setTopicDrawerNodeId(null)}
          />
        )}
        {showMinimap && !presentMode && page.nodes.length > 0 && !topicDrawerNode && (
          <WhiteboardMinimap
            nodes={liveNodesOverride ?? previewNodes ?? (canvasPage ?? page).nodes}
            selectedNodeIds={selectedNodeIds}
            pan={pan}
            zoom={zoom}
            viewportWidth={viewportSize.width}
            viewportHeight={viewportSize.height}
            onPanChange={setPan}
          />
        )}
        {showLayerPanel && page && !studyMode && !presentMode && (
          <WhiteboardLayerPanel
            page={page}
            selectedNodeIds={selectedNodeIds}
            selectedEdgeIds={selectedEdgeIds}
            onSelectItem={handleSelectLayerItem}
            onStepReorder={handleStepReorderItem}
            onReorder={handleDragReorder}
            onToggleLock={handleToggleLockItem}
            onDelete={handleDeleteLayerItem}
            onClose={() => setShowLayerPanel(false)}
          />
        )}
        {showAnimationPanel && page && !studyMode && !presentMode && (
          <WhiteboardAnimationPanel
            activeSlideFrame={activeEditorSlideFrame}
            allSlideFrames={orderedFrames}
            slideContentNodes={activeEditorSlideContentNodes}
            selectedNodes={selectedNodes}
            offsetRight={false}
            onSelectNode={(nodeId) => {
              setSelectedNodeIds(new Set([nodeId]));
              setSelectedEdgeIds(new Set());
            }}
            onUpdateNode={store.editNode}
            onBatchUpdateNodes={store.batchEditNodes}
            onPreviewTransition={handlePreviewSlideTransition}
            onPreviewNodeAnimation={(nodeId, anim) =>
              canvasRef.current?.previewNodeAnimation(
                nodeId,
                anim,
                activeEditorSlideFrame
                  ? { width: activeEditorSlideFrame.width, height: activeEditorSlideFrame.height }
                  : undefined
              )
            }
            onPreviewSlideSequence={() =>
              canvasRef.current?.previewSlideAnimations(
                activeEditorSlideContentNodes,
                activeEditorSlideFrame
                  ? { width: activeEditorSlideFrame.width, height: activeEditorSlideFrame.height }
                  : undefined
              )
            }
            onClose={() => setShowAnimationPanel(false)}
          />
        )}
        {!studyMode && !presentMode && !topicDrawerNode && (
        <WhiteboardStylePanel
          offsetRight={showLayerPanel || showAnimationPanel}
          selectedNodes={selectedNodes}
          selectedEdges={selectedEdges}
          pageNodes={page.nodes}
          tableRangeSelection={tableRangeSelection}
          onBatchEditNodes={store.batchEditNodes}
          onEditEdge={store.editEdge}
          onBatchEditEdges={store.batchEditEdges}
          onBatchEditItems={store.batchEditItems}
          onDeleteNode={(node: WhiteboardNode) => {
            store.deleteNode(node);
            setSelectedNodeIds(new Set());
          }}
          onDeleteEdge={(edge: WhiteboardEdge) => {
            store.deleteEdge(edge);
            setSelectedEdgeIds(new Set());
          }}
          onDuplicateNode={handleDuplicateNode}
          onDuplicateEdge={handleDuplicateEdge}
          onBringToFront={() => handleReorder("front")}
          onBringForward={() => handleReorder("forward")}
          onSendBackward={() => handleReorder("backward")}
          onSendToBack={() => handleReorder("back")}
          onGroup={handleGroup}
          onUngroup={handleUngroup}
          onReplaceImage={(node) => void handleReplaceImage(node)}
          onRemoveBackground={(node) => void handleRemoveImageBackground(node)}
          isRemovingBackground={Boolean(removingBackgroundNodeId && selectedNodes.some((n) => n.id === removingBackgroundNodeId))}
          onPickFillImage={handlePickFillImage}
          assetUrlFor={assetUrlFor}
          onSaveExport={handleSaveExport}
          croppingNodeId={croppingNodeId}
          onToggleCrop={(node) => setCroppingNodeId((prev) => (prev === node.id ? null : node.id))}
          // null ends the preview (the slider released, or the pointer left it) and lets the
          // committed store state show through again.
          onPreviewNodes={(patch) =>
            setPreviewNodes(patch === null ? null : (page ? page.nodes.filter((n) => selectedNodeIds.has(n.id)) : []).map((n) => ({ ...n, ...patch })))
          }
          onPreviewEdges={(patch) =>
            setPreviewEdges(patch === null ? null : (page ? page.edges.filter((e) => selectedEdgeIds.has(e.id)) : []).map((e) => ({ ...e, ...patch })))
          }
        />
        )}
      </div>
      </div>

      {/* Quick-connect shape picker - opens after clicking one of a node's hover arrows (see
          WhiteboardCanvas.tsx's HoverConnectArrows), anchored near the click via `fixed` viewport
          coordinates rather than the toolbar's own popover positioning since it can open anywhere
          on the canvas, not just under a toolbar button. Reuses the exact same preset groups/preview
          the Shapes toolbar popover does, so "what shapes are offered" never has to be kept in sync
          across two separate lists. */}
      {quickConnectPicker && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed z-30 w-[280px] overflow-y-auto bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-lg shadow-xl p-2 grid grid-cols-3 gap-1"
          style={{
            left: Math.max(8, Math.min(quickConnectPicker.x, window.innerWidth - 290)),
            // maxHeight and the top clamp both read the SAME window.innerHeight * 0.7 expression
            // (rather than one carrying it in a "max-h-[70vh]" Tailwind class while the other
            // guessed a plain pixel number, which is what this used to do) - those two drifted
            // apart once already: a hardcoded "the popover is about 340px tall" guess here was
            // never updated as the shape palette grew past that over time, so the actual (taller)
            // popover's own top could still land low enough to push most of it below the real
            // window edge - outside the OS window entirely, not just clipped by overflow-y-auto
            // (which only helps for content taller than a box that's actually fully on-screen),
            // with no way to scroll down to whatever fell past it.
            top: Math.max(8, Math.min(quickConnectPicker.y, window.innerHeight - window.innerHeight * 0.7 - 8)),
            maxHeight: window.innerHeight * 0.7,
          }}
        >
          {SHAPE_PRESET_GROUPS.map((group) => (
            <React.Fragment key={group.label}>
              <p className="col-span-3 text-[10px] font-medium uppercase tracking-wide text-gray-400 dark:text-neutral-500 px-1 pt-1 first:pt-0">{group.label}</p>
              {group.presets.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    canvasRef.current?.placeConnectedShape(quickConnectPicker.nodeId, quickConnectPicker.side, preset.type, preset.overrides);
                    setQuickConnectPicker(null);
                  }}
                  className="flex flex-col items-center gap-0.5 p-1.5 rounded-md hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  <ShapePresetPreview preset={preset} />
                  <span className="text-[10px] text-gray-500 dark:text-neutral-400">{preset.label}</span>
                </button>
              ))}
            </React.Fragment>
          ))}
        </div>
      )}

      {/* Right-click context menu on a node/edge - see WhiteboardCanvas.tsx's onContextMenu
          handlers on each node/edge for the "select if not already selected, then open here"
          gesture this responds to. Same fixed-viewport-coordinate anchoring as the quick-connect
          picker above, for the same reason (can open anywhere on the canvas). */}
      {contextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed z-30 w-56 max-h-[80vh] overflow-y-auto bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 rounded-lg shadow-xl py-1 text-xs text-neutral-700 dark:text-neutral-200"
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 232)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 360)),
          }}
        >
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleDuplicateSelection();
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
          >
            <IoCopyOutline size={14} /> Duplicate <span className="ml-auto text-[10px] text-gray-400">Ctrl+D</span>
          </button>
          {contextMenu.nodeIds.size > 0 && (
            <>
              <button
                type="button"
                onClick={() => {
                  handleCopyStyle();
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
              >
                <IoBrushOutline size={14} /> Copy style <span className="ml-auto text-[10px] text-gray-400">Ctrl+Alt+C</span>
              </button>
              {copiedStyle && (
                <button
                  type="button"
                  onClick={() => {
                    handlePasteStyleToSelection();
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  <IoBrushOutline size={14} /> Paste style <span className="ml-auto text-[10px] text-gray-400">Ctrl+Alt+V</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const locked = selectedNodes.every((n) => Boolean(n.locked));
                  if (selectedNodes.length > 0) {
                    store.batchEditNodes(
                      selectedNodes,
                      selectedNodes.map((n) => ({ ...n, locked: !locked }))
                    );
                  }
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
              >
                {selectedNodes.every((n) => Boolean(n.locked)) ? <IoLockOpenOutline size={14} /> : <IoLockClosedOutline size={14} />}
                {selectedNodes.every((n) => Boolean(n.locked)) ? "Unlock" : "Lock"}
              </button>
              {selectedNodes.some((n) => n.shapeType !== "image" && n.shapeType !== "freehand" && n.shapeType !== "latticeGauge") && (
                <div className="px-3 py-1.5 border-t border-gray-100 dark:border-neutral-700/70">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 mb-1">Switch shape</p>
                  <div className="grid grid-cols-2 gap-1">
                    {(
                      [
                        ["rectangle", "Rect", { cornerRadius: 0 }],
                        ["rectangle", "Rounded", { cornerRadius: 14 }],
                        ["ellipse", "Ellipse"],
                        ["diamond", "Diamond"],
                        ["mindmapTopic", "Topic"],
                        ["mindmapSubtopic", "Subtopic"],
                        ["note", "Sticky", { fillColor: "#fef08a", strokeColor: "#eab308" }],
                        ["cylinder", "Database"],
                      ] as [WhiteboardShapeType, string, Partial<WhiteboardNode>?][]
                    ).map(([shape, label, ov]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() => handleSwitchShape(shape, ov)}
                        className="px-1.5 py-1 rounded text-[11px] text-left bg-gray-50 dark:bg-neutral-700/60 hover:bg-blue-50 dark:hover:bg-blue-500/20 hover:text-blue-600 dark:hover:text-blue-300 transition-colors"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
          {contextMenu.edgeIds.size === 1 && contextMenu.nodeIds.size === 0 && (
            <button
              type="button"
              onClick={() => {
                const eid = [...contextMenu.edgeIds][0];
                const edge = page?.edges.find((ed) => ed.id === eid);
                setContextMenu(null);
                if (edge && !edge.locked) setEditingEdgeLabel({ edge, value: edge.label ?? "" });
              }}
              className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
            >
              Edit connector label <span className="ml-auto text-[10px] text-gray-400">Enter</span>
            </button>
          )}
          {(() => {
            if (contextMenu.nodeIds.size !== 1 || contextMenu.edgeIds.size > 0) return null;
            const id = [...contextMenu.nodeIds][0];
            const node = page?.nodes.find((n) => n.id === id);
            if (!node || !isArtboardNode(node)) return null;
            const frameIdx = orderedFrames.findIndex((f) => f.id === node.id);
            const hasMultiple = orderedFrames.length >= 2;
            return (
              <>
                {hasMultiple && (
                  <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70 pt-1">
                    <p className="px-3 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-gray-400">
                      Slide / Frame Position
                    </p>
                    <button
                      type="button"
                      onClick={() => handleArrangeFrame({ kind: "moveToStart", frameId: node.id })}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                    >
                      <IoChevronBack size={13} /> Move to start (before Slide 1)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArrangeFrame({ kind: "moveToEnd", frameId: node.id })}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                    >
                      <IoChevronForward size={13} /> Move to end (after last slide)
                    </button>
                    <div className="grid grid-cols-2 gap-1 px-2.5 py-1">
                      <button
                        type="button"
                        disabled={frameIdx <= 0}
                        onClick={() => handleArrangeFrame({ kind: "moveEarlier", frameId: node.id })}
                        className="h-6 rounded text-[11px] font-medium bg-gray-50 dark:bg-neutral-700/60 hover:bg-blue-50 dark:hover:bg-blue-500/20 hover:text-blue-600 dark:hover:text-blue-300 disabled:opacity-35 transition-colors"
                      >
                        ← Earlier
                      </button>
                      <button
                        type="button"
                        disabled={frameIdx < 0 || frameIdx >= orderedFrames.length - 1}
                        onClick={() => handleArrangeFrame({ kind: "moveLater", frameId: node.id })}
                        className="h-6 rounded text-[11px] font-medium bg-gray-50 dark:bg-neutral-700/60 hover:bg-blue-50 dark:hover:bg-blue-500/20 hover:text-blue-600 dark:hover:text-blue-300 disabled:opacity-35 transition-colors"
                      >
                        Later →
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleArrangeFrame({ kind: "arrangeAll" })}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700 text-blue-600 dark:text-blue-400 font-medium"
                    >
                      Arrange all frames in grid
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  disabled={exportingSelection}
                  onClick={() => void handleExportFramePng(node)}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700 disabled:opacity-50"
                >
                  <IoImageOutline size={14} /> Export frame as PNG (2×)
                </button>
              </>
            );
          })()}
          <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleReorder("front");
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
          >
            Bring to front
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleReorder("forward");
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
          >
            Bring forward
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleReorder("backward");
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
          >
            Send backward
          </button>
          <button
            type="button"
            onClick={() => {
              setContextMenu(null);
              handleReorder("back");
            }}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
          >
            Send to back
          </button>
          <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
          <button
            type="button"
            disabled={exportingSelection}
            onClick={() => handleExportSelection(contextMenu.nodeIds, contextMenu.edgeIds)}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700 disabled:opacity-50"
          >
            <IoImageOutline size={14} /> {exportingSelection ? "Exporting…" : "Export selection as PNG"}
          </button>
          {/* Image-specific actions, shown only when the right-click landed on exactly one image
              node - both act on a single node, so offering them for a mixed or multi-node selection
              would be ambiguous about which image they meant. */}
          {(() => {
            if (contextMenu.nodeIds.size !== 1 || contextMenu.edgeIds.size > 0) return null;
            const id = [...contextMenu.nodeIds][0];
            const node = page?.nodes.find((n) => n.id === id);
            if (!node || node.shapeType !== "image") return null;
            return (
              <>
                <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    void handleReplaceImage(node);
                  }}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                >
                  <IoSwapHorizontalOutline size={14} /> Replace image…
                </button>
                <button
                  type="button"
                  disabled={removingBackgroundNodeId === node.id || node.locked}
                  onClick={() => {
                    setContextMenu(null);
                    void handleRemoveImageBackground(node);
                  }}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700 disabled:opacity-50"
                >
                  <TbScissors size={14} /> {removingBackgroundNodeId === node.id ? "Removing background…" : "Remove background"}
                </button>
                <button
                  type="button"
                  disabled={node.locked}
                  onClick={() => {
                    setContextMenu(null);
                    setCroppingNodeId((prev) => (prev === node.id ? null : node.id));
                  }}
                  className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700 disabled:opacity-50"
                >
                  <IoCropOutline size={14} /> {croppingNodeId === node.id ? "Finish cropping" : "Crop image"}
                </button>
                {hasImageCrop(node) && (
                  <button
                    type="button"
                    onClick={() => {
                      setContextMenu(null);
                      store.editNode(node, { ...node, imageCropX: undefined, imageCropY: undefined, imageCropW: undefined, imageCropH: undefined, updatedAt: Date.now() });
                    }}
                    className="w-full flex items-center gap-2 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700"
                  >
                    <IoRefreshOutline size={14} /> Reset crop
                  </button>
                )}
              </>
            );
          })()}
          <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
          <button
            type="button"
            onClick={() => handleDeleteSelection(contextMenu.nodeIds, contextMenu.edgeIds)}
            className="w-full flex items-center gap-2 text-left px-3 py-1.5 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
          >
            <IoTrashOutline size={14} /> Delete
          </button>
        </div>
      )}

      {/* Page tab strip - draw.io's own Page-1/Page-2/+ bar. Always shown, even with just one page,
          so "Add page" is always discoverable rather than appearing only once a second page exists.
          pb-2 gives its own controls (the active tab's chevron menu, in particular) a real gap
          below them on top of the outer container's own pb buffer - see that pb's own doc comment
          for why touching-but-not-overlapping the fixed bottom docker isn't safe to rely on. */}
      {!presentMode && (
      <div className="flex items-center gap-1 px-2 pt-1 pb-1 bg-gray-50 dark:bg-neutral-900 border-t border-gray-200 dark:border-neutral-800 shrink-0">
        <div className="flex items-center gap-0.5 shrink-0">
          {doc.pages.map((p, index) => (
            <PageTab
              key={p.id}
              page={p}
              active={p.id === doc.activePageId}
              canDelete={doc.pages.length > 1}
              onSelect={() => store.setActivePage(p.id)}
              onRename={(name) => store.renamePage(p.id, name)}
              onDelete={() => store.deletePage(p.id)}
              onDuplicate={() => store.duplicatePage(p.id)}
              onMoveLeft={
                index > 0
                  ? () => {
                      const next = [...doc.pages];
                      [next[index - 1], next[index]] = [next[index], next[index - 1]];
                      store.reorderPages(next);
                    }
                  : undefined
              }
              onMoveRight={
                index < doc.pages.length - 1
                  ? () => {
                      const next = [...doc.pages];
                      [next[index], next[index + 1]] = [next[index + 1], next[index]];
                      store.reorderPages(next);
                    }
                  : undefined
              }
            />
          ))}
          <button type="button" title="Add page" onClick={store.addPage} className="h-6 w-6 flex items-center justify-center rounded-md hover:bg-black/[0.06] dark:hover:bg-white/[0.08] text-gray-500 dark:text-neutral-400">
            <IoAdd size={14} />
          </button>
        </div>

        {orderedFrames.length > 0 && (
          <>
            {slidesViewMode === "strip" ? (
              <div
                ref={slideNamesBarRef}
                data-slide-names-bar="true"
                className="flex-1 min-w-0 flex items-center gap-1 pl-3 overflow-x-auto"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500 mr-0.5 shrink-0">
                  Frames
                </span>
                {orderedFrames.map((frame, i) => {
                  const isActive = frame.id === activeSlideFrameId;
                  return (
                    <button
                      key={frame.id}
                      type="button"
                      data-slide-pill-id={frame.id}
                      onClick={() => selectSlideFrame(frame)}
                      title={`Jump to ${frame.text || `Frame ${i + 1}`} (use arrow keys to switch)`}
                      className={`h-6 max-w-[130px] px-2 rounded-md text-[11px] border truncate shrink-0 transition-colors ${
                        isActive
                          ? "bg-indigo-50 dark:bg-indigo-500/20 border-indigo-400 dark:border-indigo-400 text-indigo-700 dark:text-indigo-200 font-medium"
                          : "text-neutral-600 dark:text-neutral-300 bg-white dark:bg-neutral-800 border-gray-200 dark:border-neutral-700 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400"
                      }`}
                    >
                      {i + 1}. {frame.text?.trim() || `Frame ${i + 1}`}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex-1 min-w-0 flex items-center justify-end gap-1.5 pl-3 text-[11px] text-gray-500 dark:text-neutral-400">
                <span className="inline-flex items-center gap-1 px-2 h-6 rounded-md bg-white dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300">
                  <IoAlbumsOutline size={12} className="text-indigo-500" />
                  <span>Thumbnail view ({orderedFrames.length} slides)</span>
                </span>
              </div>
            )}

            {/* Far-right pinned slide view toggle dropdown (Slide names strip <-> PowerPoint thumbnail sidebar + single-slide lock) */}
            <div className="relative shrink-0 pl-1 border-l border-gray-200 dark:border-neutral-800">
              <button
                type="button"
                title={
                  slideFocusLocked
                    ? "Slide view (Locked to active slide)"
                    : "Switch slide view (Slide names / Thumbnails)"
                }
                aria-label="Switch slide view"
                aria-expanded={slidesViewMenuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setSlidesViewMenuOpen((v) => !v);
                }}
                className={`h-6 px-1.5 rounded-md flex items-center gap-1 text-[11px] border transition-colors ${
                  slidesViewMenuOpen || slidesViewMode === "thumbnails" || slideFocusLocked
                    ? "bg-indigo-50 dark:bg-indigo-500/20 border-indigo-300 dark:border-indigo-500/50 text-indigo-700 dark:text-indigo-300"
                    : "bg-white dark:bg-neutral-800 border-gray-200 dark:border-neutral-700 text-gray-600 dark:text-neutral-300 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400"
                }`}
              >
                {slidesViewMode === "thumbnails" ? <IoAlbumsOutline size={13} /> : <IoListOutline size={13} />}
                {slideFocusLocked && <IoLockClosedOutline size={11} className="text-indigo-600 dark:text-indigo-400" />}
                <IoChevronDown size={11} />
              </button>

              {slidesViewMenuOpen && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 bottom-full mb-1.5 w-60 rounded-lg border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 shadow-xl py-1 text-xs text-neutral-700 dark:text-neutral-200 z-40"
                >
                  <div className="px-3 py-1 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-neutral-500">
                      Slide Navigation View
                    </span>
                    <button
                      type="button"
                      onClick={toggleSlideFocusLocked}
                      title={
                        slideFocusLocked
                          ? "Unlock canvas — show neighboring slides"
                          : "Lock to active slide — hide other slides"
                      }
                      aria-pressed={slideFocusLocked}
                      className={`p-1 rounded-md transition-colors ${
                        slideFocusLocked
                          ? "bg-indigo-100 dark:bg-indigo-500/25 text-indigo-600 dark:text-indigo-300"
                          : "text-gray-400 hover:text-gray-700 dark:hover:text-neutral-200 hover:bg-gray-100 dark:hover:bg-neutral-700"
                      }`}
                    >
                      {slideFocusLocked ? <IoLockClosedOutline size={13} /> : <IoLockOpenOutline size={13} />}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectSlidesViewMode("strip")}
                    className="w-full flex items-start gap-2.5 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
                  >
                    <IoListOutline size={14} className="mt-0.5 shrink-0 text-gray-500 dark:text-neutral-400" />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium leading-tight">Slide names bar</div>
                      <div className="text-[10px] text-gray-400 dark:text-neutral-400">Compact horizontal pills at bottom</div>
                    </div>
                    {slidesViewMode === "strip" && (
                      <IoCheckmark size={14} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => selectSlidesViewMode("thumbnails")}
                    className="w-full flex items-start gap-2.5 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
                  >
                    <IoAlbumsOutline size={14} className="mt-0.5 shrink-0 text-gray-500 dark:text-neutral-400" />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium leading-tight">Slide thumbnails</div>
                      <div className="text-[10px] text-gray-400 dark:text-neutral-400">PowerPoint-style left preview sidebar</div>
                    </div>
                    {slidesViewMode === "thumbnails" && (
                      <IoCheckmark size={14} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    )}
                  </button>
                  <div className="my-1 border-t border-gray-100 dark:border-neutral-700/70" />
                  <button
                    type="button"
                    onClick={toggleSlideFocusLocked}
                    className="w-full flex items-start gap-2.5 text-left px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-neutral-700/80"
                  >
                    {slideFocusLocked ? (
                      <IoLockClosedOutline size={14} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <IoLockOpenOutline size={14} className="mt-0.5 shrink-0 text-gray-500 dark:text-neutral-400" />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="font-medium leading-tight">Lock to active slide</div>
                      <div className="text-[10px] text-gray-400 dark:text-neutral-400">
                        {slideFocusLocked ? "Only clicked slide is shown" : "Hide neighboring slides on canvas"}
                      </div>
                    </div>
                    {slideFocusLocked && (
                      <IoCheckmark size={14} className="mt-0.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      )}
      {presentMode && (
        <WhiteboardPresentationBar
          slides={presentationSlides}
          activeIndex={presentSlideIndex}
          buildStep={presentBuildStep}
          maxBuildStep={activeSlideMaxBuildStep}
          speakerNotes={activePresentSpeakerNotes}
          loop={slideshowSettings.loop}
          laserArmed={laserArmed}
          penArmed={armedShapeType === "freehand"}
          onPrev={retreatPresentStep}
          onNext={advancePresentStep}
          onJump={(idx) => goToPresentSlide(idx)}
          onToggleLaser={() => {
            setArmedShapeType(null);
            setLaserArmed((v) => !v);
          }}
          onTogglePen={() => {
            setLaserArmed(false);
            setArmedShapeType((prev) => (prev === "freehand" ? null : "freehand"));
          }}
          onExit={exitPresentMode}
          autoSlideshow={{
            enabled: slideshowSettings.autoAdvance,
            paused: autoSlidePaused,
            intervalSeconds: slideshowSettings.intervalSeconds,
            onTogglePause: () => setAutoSlidePaused((v) => !v),
            onOpenSettings: () => setSlideshowSettingsOpen(true),
          }}
          recorder={{
            status: presentationRecorder.status,
            externalRecordingActive: presentationRecorder.externalRecordingActive,
            onStopExternalRecording: presentationRecorder.stopExternalRecording,
            elapsedMs: presentationRecorder.elapsedMs,
            micDevices: presentationRecorder.micDevices,
            selectedMic: presentationRecorder.selectedMic,
            onSelectMic: presentationRecorder.setSelectedMic,
            includeSystemAudio: presentationRecorder.includeSystemAudio,
            onIncludeSystemAudioChange: presentationRecorder.setIncludeSystemAudio,
            chapterCount: presentationRecorder.chapterCount,
            error: presentationRecorder.error,
            onClearError: presentationRecorder.clearError,
            onStart: () => {
              const currentSlide = presentationSlides[presentSlideIndex]?.label ?? doc.name;
              void presentationRecorder.start(canvasHostRef.current, currentSlide);
            },
            onPause: () => void presentationRecorder.pause(),
            onResume: () => void presentationRecorder.resume(),
            onStop: () => void presentationRecorder.stop(),
          }}
        />
      )}
      {slideshowSettingsOpen && (
        <WhiteboardSlideshowSettingsModal
          settings={slideshowSettings}
          slideCount={presentationDeck.length}
          onClose={() => setSlideshowSettingsOpen(false)}
          onSave={(next, startImmediately) => {
            setSlideshowSettings(next);
            saveSlideshowSettings(next);
            setSlideshowSettingsOpen(false);
            setAutoSlidePaused(false);
            if (startImmediately && !presentMode) {
              enterPresentMode(undefined, next);
            }
          }}
        />
      )}
    </div>
  );
};

export default WhiteboardEditor;
