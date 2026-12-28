// components/board/BoardEditor.tsx
//
// Top-level Board editing surface - the "Board" feature's counterpart to ImageEditor.tsx. Owns
// the useBoardStore instance, image-decode cache, and selection state; wires the top toolbar,
// BoardCanvas, and BoardStylePanel together, and runs the two IO actions that aren't part of the
// store's own load/edit/autosave lifecycle: importing a newly-picked image file (copies it into
// this board's own assets/ folder, see import_board_image) and exporting a flattened PNG.
import { forwardRef, ReactNode, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { useBrandKit } from "../../hooks/useBrandKit";
import { brandFontToWhiteboardStack, contrastTextForHex } from "../../utils/brandKit";
// Self-hosted @font-face rules for BoardText's "Modern" font group - see this file's own doc
// comment for why bundled rather than relying on the host OS. A plain side-effect import: nothing
// here references its exports, it just needs to be loaded once wherever the Board feature mounts.
import "./boardFonts.css";
import "../whiteboard/whiteboardFonts.css";
import {
  IoAdd,
  IoAppsOutline,
  IoText,
  IoArrowBack,
  IoArrowRedo,
  IoArrowUndo,
  IoBrushOutline,
  IoCheckmarkCircle,
  IoChevronDown,
  IoCloudDownloadOutline,
  IoColorFilterOutline,
  IoColorPaletteOutline,
  IoCopyOutline,
  IoEllipseOutline,
  IoExpandOutline,
  IoEyeOutline,
  IoFilmOutline,
  IoGridOutline,
  IoHeartOutline,
  IoImageOutline,
  IoLayersOutline,
  IoOptionsOutline,
  IoRadioButtonOnOutline,
  IoRemove,
  IoReorderThreeOutline,
  IoSaveOutline,
  IoShareOutline,
  IoSparklesOutline,
  IoSquareOutline,
} from "react-icons/io5";
import {
  TbArrowBigRight,
  TbArrowUpRight,
  TbAspectRatio,
  TbCircleDashed,
  TbColumns,
  TbHexagon,
  TbLayoutAlignBottom,
  TbLayoutAlignCenter,
  TbLayoutAlignLeft,
  TbLayoutAlignMiddle,
  TbLayoutAlignRight,
  TbLayoutAlignTop,
  TbLayoutDistributeHorizontal,
  TbLayoutDistributeVertical,
  TbLine,
  TbOctagon,
  TbPentagon,
  TbSpiral,
  TbStairsUp,
  TbStar,
  TbTriangle,
} from "react-icons/tb";
import useBoardStore from "../../hooks/useBoardStore";
import {
  BoardBackgroundMode,
  BoardBlur,
  BoardImage,
  BoardItem,
  BoardShape,
  BoardText,
  createDefaultBoardBlur,
  createDefaultBoardImage,
  createDefaultBoardShape,
  createDefaultBoardText,
} from "../../utils/boardTypes";
import { FILE_CATEGORY_EXTENSIONS } from "../../utils/fileCategory";
import { canvasToPngBytes } from "../../handlers/pdfExportHandlers";
import { analyzePhotoForAutoRestore, removeLightRayInPixels, SUN_GLARE_PRESET } from "../../handlers/photoRestoreEngine";
import { applyCutoutRefineStroke, CutoutRefineMode } from "../../handlers/cutoutRefineHandlers";
import {
  applyMove,
  AutoLayoutResult,
  boardPointToImageNaturalPoint,
  boardRadiusToImageNaturalRadius,
  DEFAULT_BOARD_GRADIENT,
  DEFAULT_BOARD_GRID,
  groupBoundingBox,
  layoutImagesInCascade,
  layoutImagesInCircle,
  layoutImagesInCircleWithCenter,
  layoutImagesInFan,
  layoutImagesInGrid,
  layoutImagesInHeart,
  layoutImagesInMasonry,
  layoutImagesInRow,
  layoutImagesInSpiral,
  paddedCanvasSize,
  renderBoardImage,
  renderBoardToCanvas,
  resolveBackgroundMode,
  resolveBoardGradient,
  resolveBoardGrid,
  resolveBoardPadding,
} from "../../handlers/boardHandlers";
import { boardAssetPath, preloadBoardImage } from "../../utils/boardImageCache";
import { removeImageBackground } from "../../utils/backgroundRemoval";
import { BOARD_SIZE_PRESET_GROUPS, BOARD_SIZE_PRESETS } from "../../utils/boardCanvasSizes";
import {
  BoardQuickFramePreset,
  BoardTemplate,
  BoardTextPresetItem,
} from "../../utils/boardTemplates";
import { sendImageToVideoStudio } from "../../utils/studioBridges";
import BoardCanvas from "./BoardCanvas";
import BoardCanvasInspector from "./BoardCanvasInspector";
import BoardRelightModal from "./BoardRelightModal";
import BoardStudioSidebar, { StudioSidebarTab } from "./BoardStudioSidebar";
import BoardStylePanel from "./BoardStylePanel";

const THUMBNAIL_MAX_DIMENSION = 480;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;

// The toolbar's "Shape" menu - one entry per named quick-add. Several share the same underlying
// shapeType ("polygon" for Triangle/Pentagon/Hexagon/Octagon, just at a different `sides` - see
// BoardShape's own doc comment in boardTypes.ts for why that's one parameterized shapeType rather
// than four separate ones) rather than each being its own distinct type; createDefaultBoardShape's
// `overrides` param is what lets this one preset list drive all of them through a single factory.
// Grouped into sections (Basic/Polygons/Stars/Lines) purely for the dropdown's own layout below.
interface ShapeAddPreset {
  id: string;
  label: string;
  icon: ReactNode;
  shapeType: BoardShape["shapeType"];
  sides?: number;
  points?: number;
  group: "Basic" | "Polygons" | "Stars" | "Lines";
}
const SHAPE_ADD_PRESETS: ShapeAddPreset[] = [
  { id: "rectangle", label: "Rectangle", icon: <IoSquareOutline size={16} />, shapeType: "rectangle", group: "Basic" },
  { id: "ellipse", label: "Ellipse", icon: <IoEllipseOutline size={16} />, shapeType: "ellipse", group: "Basic" },
  { id: "triangle", label: "Triangle", icon: <TbTriangle size={16} />, shapeType: "polygon", sides: 3, group: "Basic" },
  { id: "pentagon", label: "Pentagon", icon: <TbPentagon size={16} />, shapeType: "polygon", sides: 5, group: "Polygons" },
  { id: "hexagon", label: "Hexagon", icon: <TbHexagon size={16} />, shapeType: "polygon", sides: 6, group: "Polygons" },
  { id: "octagon", label: "Octagon", icon: <TbOctagon size={16} />, shapeType: "polygon", sides: 8, group: "Polygons" },
  { id: "star", label: "Star", icon: <TbStar size={16} />, shapeType: "star", points: 5, group: "Stars" },
  { id: "starburst", label: "Starburst", icon: <TbStar size={16} />, shapeType: "star", points: 8, group: "Stars" },
  { id: "line", label: "Line", icon: <TbLine size={16} />, shapeType: "line", group: "Lines" },
  { id: "arrow", label: "Arrow", icon: <TbArrowUpRight size={16} />, shapeType: "arrow", group: "Lines" },
  { id: "block-arrow", label: "Block arrow", icon: <TbArrowBigRight size={16} />, shapeType: "block-arrow", group: "Lines" },
];
const SHAPE_ADD_GROUPS: ShapeAddPreset["group"][] = ["Basic", "Polygons", "Stars", "Lines"];

// The toolbar's "Align" menu - edge/center alignment (needs 2+ selected items) plus even
// distribution (needs 3+, since "distribute" is meaningless for a pair). Both act on each
// selected item's own rotated bounding box (groupBoundingBox([item]), the same helper the group
// resize/rotate gizmo in BoardCanvas.tsx uses) rather than raw x/y, so a rotated item aligns by
// what's actually visible on screen, not its unrotated origin.
type AlignEdge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";
const ALIGN_ACTIONS: { key: AlignEdge; label: string; icon: ReactNode }[] = [
  { key: "left", label: "Align left", icon: <TbLayoutAlignLeft size={16} /> },
  { key: "hcenter", label: "Align center", icon: <TbLayoutAlignCenter size={16} /> },
  { key: "right", label: "Align right", icon: <TbLayoutAlignRight size={16} /> },
  { key: "top", label: "Align top", icon: <TbLayoutAlignTop size={16} /> },
  { key: "vcenter", label: "Align middle", icon: <TbLayoutAlignMiddle size={16} /> },
  { key: "bottom", label: "Align bottom", icon: <TbLayoutAlignBottom size={16} /> },
];
type DistributeAxis = "horizontal" | "vertical";
const DISTRIBUTE_ACTIONS: { key: DistributeAxis; label: string; icon: ReactNode }[] = [
  { key: "horizontal", label: "Distribute horizontally", icon: <TbLayoutDistributeHorizontal size={16} /> },
  { key: "vertical", label: "Distribute vertically", icon: <TbLayoutDistributeVertical size={16} /> },
];

// The toolbar's "Arrange" preset menu - one entry per boardHandlers.ts auto-layout function. Order
// here is the order they appear in the dropdown.
type ArrangeStyle = "row" | "grid" | "masonry" | "circle" | "circleCenter" | "spiral" | "heart" | "fan" | "cascade";
const ARRANGE_STYLES: { key: ArrangeStyle; label: string; description: string; icon: ReactNode }[] = [
  { key: "row", label: "Row", description: "Side by side, wrapping to fit", icon: <IoReorderThreeOutline size={16} /> },
  { key: "grid", label: "Grid", description: "Even squares, Instagram-style", icon: <IoAppsOutline size={16} /> },
  { key: "masonry", label: "Masonry", description: "Pinterest-style columns, natural photo shapes kept", icon: <TbColumns size={16} /> },
  { key: "circle", label: "Circle", description: "Round photos, evenly spaced in a ring", icon: <TbCircleDashed size={16} /> },
  { key: "circleCenter", label: "Circle (center focus)", description: "One round photo featured in the middle", icon: <IoRadioButtonOnOutline size={16} /> },
  { key: "spiral", label: "Spiral", description: "A sunflower-seed spiral winding to the center", icon: <TbSpiral size={16} /> },
  { key: "heart", label: "Heart", description: "Round photos arranged into a heart", icon: <IoHeartOutline size={16} /> },
  { key: "fan", label: "Fan", description: "Overlapping, like scattered photos", icon: <IoLayersOutline size={16} /> },
  { key: "cascade", label: "Cascade", description: "A tidy stepped stack along a diagonal", icon: <TbStairsUp size={16} /> },
];

// The toolbar's "Background" mode picker - one entry per BoardBackgroundMode (boardTypes.ts).
// Order here is left-to-right order in the segmented control.
const BACKGROUND_MODE_META: Record<BoardBackgroundMode, { label: string; icon: ReactNode }> = {
  color: { label: "Color", icon: <IoColorPaletteOutline size={16} /> },
  grid: { label: "Grid", icon: <IoGridOutline size={16} /> },
  gradient: { label: "Gradient", icon: <IoColorFilterOutline size={16} /> },
  image: { label: "Image", icon: <IoImageOutline size={16} /> },
};

// Shared toolbar button tokens - three tiers, each reserved for one visual role so the toolbar
// reads as a considered system rather than every button improvising its own treatment:
//  - TOOLBAR_ICON_BTN: a plain icon-only action (Back). Ghost by default, no border - it never
//    needs to announce itself the way a control with a menu behind it does.
//  - TOOLBAR_CHIP / TOOLBAR_CHIP_ACTIVE: a labeled control that opens something (a dropdown, a
//    menu) - a real bordered chip, not a hover-only ghost button, so its "there's more here" role
//    is visible before the pointer ever reaches it. ACTIVE is the open/pressed state.
// Undo/Redo and Zoom intentionally do NOT use these - they're rendered as bordered segmented
// controls instead (see their own comments below), the standard convention for a tightly coupled
// pair/group rather than a menu trigger.
// shrink-0 + whitespace-nowrap on all three: this row has grown past what a narrow window fits
// (see the container's own overflow-x-auto below), and a plain flex child shrinks by default -
// without these, the row didn't wrap or scroll, it silently squeezed each chip's own box down
// until its label text wrapped internally instead ("Add images" broke into two lines). shrink-0
// forces every chip to keep its natural width and let the CONTAINER scroll instead.
const TOOLBAR_ICON_BTN =
  "shrink-0 w-8 h-8 flex items-center justify-center rounded-lg text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-neutral-100 transition-colors disabled:opacity-40 disabled:pointer-events-none";
const TOOLBAR_CHIP =
  "shrink-0 flex items-center gap-1 h-8 px-2.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 text-xs font-medium whitespace-nowrap hover:border-neutral-300 dark:hover:border-neutral-600 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors disabled:opacity-40 disabled:pointer-events-none";
const TOOLBAR_CHIP_ACTIVE =
  "shrink-0 flex items-center gap-1 h-8 px-2.5 rounded-lg border border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/10 text-blue-700 dark:text-blue-400 text-xs font-medium whitespace-nowrap transition-colors";

interface BoardEditorProps {
  boardId: string;
  onBack: () => void;
  // Whatever the sidebar file list is currently dragging (Dashboard.tsx's own draggingFiles state,
  // threaded straight through BoardWorkspace) - lets the canvas below accept a drop of already-
  // imported library images without a second, parallel drag-tracking mechanism. null outside a
  // sidebar drag gesture, same lifetime as the source state.
  libraryDraggingFiles?: { name: string; path: string }[] | null;
}

// Imperative escape hatch for Dashboard.tsx's OTHER entry points into "add these library files to
// the currently-open board" - the sidebar row's "Add to board" menu item and the bulk-selection
// action bar. Both live outside this component (in Dashboard.tsx/its sidebar), and neither has a
// drag gesture to piggyback on the way libraryDraggingFiles above does, so they need a way to reach
// in and reuse the same import pipeline rather than duplicating it up in Dashboard.tsx (which would
// also mean lifting useBoardStore's autosave/undo state out of BoardEditor entirely).
export interface BoardEditorHandle {
  addImagesFromPaths: (paths: string[]) => Promise<void>;
}

// WebView2 has no HEIC/HEIF decoder at all (same limitation Dashboard.tsx's own
// resolveImageDisplayUrl works around) - pre-decode through the backend's cached PNG preview first
// for any HEIC/HEIF source, both so a naturalSize/dimension read can actually decode it AND so
// what gets copied into this board's assets/ is a real PNG the canvas can render later, not a HEIC
// file convertFileSrc can't display either. A no-op passthrough for every other format. Shared by
// importAndPlaceImages (placed images) and handleChooseBackgroundImage (the board background) -
// both need the exact same treatment before handing a path to import_board_image.
async function resolveImportableImagePath(sourcePath: string): Promise<string> {
  const ext = sourcePath.split(".").pop()?.toLowerCase() ?? "";
  if (!["heic", "heif"].includes(ext)) return sourcePath;
  return invoke<string>("get_heic_preview", { inputPath: sourcePath });
}

const isEditableTarget = (el: Element | null): boolean => {
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
};

// Arrow-key nudge direction per key - plain arrow = 1px, Shift+arrow = 10px, same convention
// design tools (Figma, etc.) use for pixel-precise moves too fine to reliably drag by hand.
const NUDGE_DIRECTIONS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const NUDGE_STEP = 1;
const NUDGE_STEP_SHIFT = 10;

const BoardEditor = forwardRef<BoardEditorHandle, BoardEditorProps>(({ boardId, onBack, libraryDraggingFiles }, ref) => {
  const store = useBoardStore(boardId);
  const [briefcastDir, setBriefcastDir] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Left Canva/Figma Creative Studio sidebar tab (null = collapsed to slim 62px rail).
  const [studioTab, setStudioTab] = useState<StudioSidebarTab | null>("templates");
  const didPickInitialTabRef = useRef(false);
  // Docked right studio inspector (Canvas Properties when nothing selected, Element Style Panel when selected).
  const [showInspector, setShowInspector] = useState(true);
  // When double-clicking a shape (or clicking "+ Text" on a shape), auto-open inline typing on the new label.
  const [autoEditTextId, setAutoEditTextId] = useState<string | null>(null);
  const [imageBitmaps, setImageBitmaps] = useState<Map<string, HTMLImageElement>>(new Map());
  const [isImporting, setIsImporting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [importWarning, setImportWarning] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [isDragOverCanvas, setIsDragOverCanvas] = useState(false);
  const [deglareImageId, setDeglareImageId] = useState<string | null>(null);
  const [deglareRadius, setDeglareRadius] = useState<number>(85);
  const [deglareStrength, setDeglareStrength] = useState<number>(0.85);
  const [refineCutoutImageId, setRefineCutoutImageId] = useState<string | null>(null);
  const [refineCutoutMode, setRefineCutoutMode] = useState<CutoutRefineMode>("restore");
  const [refineCutoutRadius, setRefineCutoutRadius] = useState<number>(64);
  const [refineCutoutEdgeSnap, setRefineCutoutEdgeSnap] = useState<boolean>(true);
  const [isApplyingRefine, setIsApplyingRefine] = useState<boolean>(false);
  const isApplyingRefineRef = useRef<boolean>(false);
  const [comparingOriginal, setComparingOriginal] = useState<boolean>(false);
  const [isApplyingDeglare, setIsApplyingDeglare] = useState<boolean>(false);
  const isApplyingDeglareRef = useRef<boolean>(false);
  const [relightImageId, setRelightImageId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const didFitZoomRef = useRef(false);
  const zoomRef = useRef<number>(zoom);
  zoomRef.current = zoom;
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    lastMidX: number;
    lastMidY: number;
  } | null>(null);
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);

  useEffect(() => {
    invoke<string>("get_briefcast_dir").then(setBriefcastDir).catch((err) => console.error("Failed to resolve Briefcast folder:", err));
  }, []);

  // Smoothly zoom around a viewport client coordinate (mouse cursor or two-finger pinch midpoint)
  // while optionally applying an incremental two-finger pan delta.
  const applyZoomAroundClientPoint = useCallback(
    (rawNextZoom: number, clientX: number, clientY: number, panDx = 0, panDy = 0) => {
      const el = containerRef.current;
      const prevZoom = zoomRef.current;
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(rawNextZoom * 1000) / 1000));
      if (!el) {
        setZoom(nextZoom);
        return;
      }
      const rect = el.getBoundingClientRect();
      const vx = clientX - rect.left;
      const vy = clientY - rect.top;
      const scale = prevZoom > 0 ? nextZoom / prevZoom : 1;
      const nextLeft = (el.scrollLeft + vx) * scale - vx - panDx;
      const nextTop = (el.scrollTop + vy) * scale - vy - panDy;
      pendingScrollRef.current = { left: Math.max(0, nextLeft), top: Math.max(0, nextTop) };
      zoomRef.current = nextZoom;
      setZoom(nextZoom);
    },
    []
  );

  // Flush scroll-anchoring immediately after zoom updates the canvas dimensions.
  useEffect(() => {
    const pending = pendingScrollRef.current;
    const el = containerRef.current;
    if (!pending || !el) return;
    pendingScrollRef.current = null;
    el.scrollLeft = pending.left;
    el.scrollTop = pending.top;
  }, [zoom]);

  // Native two-finger touchscreen pinch-to-zoom + pan AND trackpad pinch / Ctrl+Wheel zoom.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const clampedDelta = Math.max(-90, Math.min(90, e.deltaY));
      const factor = Math.exp(-clampedDelta * 0.005);
      applyZoomAroundClientPoint(zoomRef.current * factor, e.clientX, e.clientY);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        pinchStateRef.current = {
          startDist: Math.max(10, Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY)),
          startZoom: zoomRef.current,
          lastMidX: (t1.clientX + t2.clientX) / 2,
          lastMidY: (t1.clientY + t2.clientY) / 2,
        };
      } else if (e.touches.length > 2) {
        e.preventDefault();
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.max(10, Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY));
      const midX = (t1.clientX + t2.clientX) / 2;
      const midY = (t1.clientY + t2.clientY) / 2;

      if (!pinchStateRef.current) {
        pinchStateRef.current = {
          startDist: dist,
          startZoom: zoomRef.current,
          lastMidX: midX,
          lastMidY: midY,
        };
        return;
      }

      const st = pinchStateRef.current;
      const nextZoom = st.startZoom * (dist / st.startDist);
      const panDx = midX - st.lastMidX;
      const panDy = midY - st.lastMidY;
      st.lastMidX = midX;
      st.lastMidY = midY;
      applyZoomAroundClientPoint(nextZoom, midX, midY, panDx, panDy);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStateRef.current = null;
      }
    };

    // macOS WKWebView / Safari trackpad pinch emits gesturestart/gesturechange/gestureend.
    let gestureStartZoom: number | null = null;
    const handleGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStartZoom = zoomRef.current;
    };
    const handleGestureChange = (e: Event) => {
      e.preventDefault();
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (gestureStartZoom === null || typeof ge.scale !== "number") return;
      const rect = el.getBoundingClientRect();
      const cx = typeof ge.clientX === "number" ? ge.clientX : rect.left + rect.width / 2;
      const cy = typeof ge.clientY === "number" ? ge.clientY : rect.top + rect.height / 2;
      applyZoomAroundClientPoint(gestureStartZoom * ge.scale, cx, cy);
    };
    const handleGestureEnd = (e: Event) => {
      e.preventDefault();
      gestureStartZoom = null;
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("touchstart", handleTouchStart, { passive: false, capture: true });
    el.addEventListener("touchmove", handleTouchMove, { passive: false, capture: true });
    el.addEventListener("touchend", handleTouchEnd, { passive: true, capture: true });
    el.addEventListener("touchcancel", handleTouchEnd, { passive: true, capture: true });
    el.addEventListener("gesturestart", handleGestureStart, { passive: false });
    el.addEventListener("gesturechange", handleGestureChange, { passive: false });
    el.addEventListener("gestureend", handleGestureEnd, { passive: false });

    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("touchstart", handleTouchStart, { capture: true });
      el.removeEventListener("touchmove", handleTouchMove, { capture: true });
      el.removeEventListener("touchend", handleTouchEnd, { capture: true });
      el.removeEventListener("touchcancel", handleTouchEnd, { capture: true });
      el.removeEventListener("gesturestart", handleGestureStart);
      el.removeEventListener("gesturechange", handleGestureChange);
      el.removeEventListener("gestureend", handleGestureEnd);
    };
  }, [applyZoomAroundClientPoint]);

  // Sets zoom so the given *unpadded* content size, plus `padding` on every side, fits the
  // visible container - shared by the initial fit-on-load below and by auto-layout
  // (applyAutoLayout/handleAddImages), which pass a freshly-computed height directly rather than
  // waiting a render for store.doc to catch up.
  const fitToSize = useCallback((canvasWidth: number, canvasHeight: number, padding: number) => {
    const el = containerRef.current;
    const totalWidth = canvasWidth + padding * 2;
    const totalHeight = canvasHeight + padding * 2;
    if (!el || totalWidth <= 0 || totalHeight <= 0) return;
    const { clientWidth, clientHeight } = el;
    if (clientWidth === 0 || clientHeight === 0) return;
    const fit = Math.min(1.25, (clientWidth - 64) / totalWidth, (clientHeight - 84) / totalHeight);
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(fit * 100) / 100));
    zoomRef.current = clamped;
    setZoom(clamped);
  }, []);

  const handleFitToWindow = useCallback(() => {
    if (!store.doc) return;
    fitToSize(store.doc.canvasWidth, store.doc.canvasHeight, resolveBoardPadding(store.doc));
  }, [store.doc, fitToSize]);

  // Resets the one-shot fit-on-load guard whenever a different board is opened, then fits as soon
  // as that board's real canvas size is known - waits one frame so sidebar/inspector widths settle.
  useEffect(() => {
    didFitZoomRef.current = false;
    didPickInitialTabRef.current = false;
  }, [boardId]);

  useEffect(() => {
    if (!store.doc || didPickInitialTabRef.current) return;
    didPickInitialTabRef.current = true;
    setStudioTab(store.doc.images.length === 0 ? "templates" : "elements");
  }, [store.doc]);

  useEffect(() => {
    if (didFitZoomRef.current || !store.doc) return;
    didFitZoomRef.current = true;
    const docSnap = store.doc;
    const raf = requestAnimationFrame(() => {
      fitToSize(docSnap.canvasWidth, docSnap.canvasHeight, resolveBoardPadding(docSnap));
    });
    return () => cancelAnimationFrame(raf);
  }, [store.doc, fitToSize]);

  // Decodes any placed image OR the background image (renderBoardToCanvas reads both out of this
  // same imageBitmaps map - see its own doc comment) whose asset isn't cached yet - runs whenever
  // the document's own image list or background image changes (new import, undo/redo landing on a
  // different set of images/background).
  useEffect(() => {
    if (!briefcastDir || !store.doc) return;
    let cancelled = false;
    const missingAssetFileNames = [
      ...store.doc.images
        .filter((item): item is BoardImage => item.kind === "image")
        .flatMap((img) => (img.originalAssetFileName ? [img.assetFileName, img.originalAssetFileName] : [img.assetFileName])),
      ...(store.doc.backgroundImage ? [store.doc.backgroundImage] : []),
    ].filter((assetFileName) => !imageBitmaps.has(assetFileName));
    if (missingAssetFileNames.length === 0) return;

    Promise.all(
      missingAssetFileNames.map(async (assetFileName) => {
        const src = convertFileSrc(boardAssetPath(briefcastDir, boardId, assetFileName));
        const bitmap = await preloadBoardImage(src);
        return [assetFileName, bitmap] as const;
      })
    ).then((loaded) => {
      if (cancelled) return;
      setImageBitmaps((prev) => {
        const next = new Map(prev);
        for (const [key, bitmap] of loaded) next.set(key, bitmap);
        return next;
      });
    });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefcastDir, store.doc?.images, store.doc?.backgroundImage, boardId]);

  // Drops a selection whose image no longer exists (deleted, or undo/redo landed elsewhere).
  useEffect(() => {
    if (!store.doc) return;
    const stillPresent = new Set(store.doc.images.map((img) => img.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => stillPresent.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [store.doc]);

  // Shared by every entry point that adds images to this board: the file-dialog button below, a
  // sidebar drag-drop onto the canvas, and Dashboard.tsx's imperative addImagesFromPaths (the
  // sidebar row's "Add to board" menu item / bulk-selection action bar) - see BoardEditorHandle's
  // doc comment above for why those two need to reach in rather than duplicating this pipeline.
  //
  // Imports every file first (decode + copy into this board's assets/), *then* lays the whole
  // batch out together via layoutImagesInRow, starting below whatever's already on the board - a
  // tidy, non-overlapping row/wrap instead of each image landing at nearly the same diagonal-offset
  // spot and stacking on top of the last one, which is what naively placing each image as it's
  // imported used to do.
  //
  // Each file is imported independently (own try/catch) rather than one try wrapping the whole
  // loop: a library drag/selection is realistically a mixed batch (e.g. a Photos folder of HEIC
  // alongside a few PNGs someone already converted), and one undecodable file used to silently
  // abort the entire batch - including every file before it that had already decoded fine.
  const importAndPlaceImages = useCallback(async (paths: string[]): Promise<void> => {
    if (!store.doc || paths.length === 0) return;
    setIsImporting(true);
    setImportWarning(null);
    const failed: string[] = [];
    try {
      const newImages: BoardImage[] = [];
      for (const sourcePath of paths) {
        try {
          const importablePath = await resolveImportableImagePath(sourcePath);

          const id = crypto.randomUUID();
          const naturalSize = await new Promise<{ width: number; height: number }>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => reject(new Error("Failed to decode image"));
            img.src = convertFileSrc(importablePath);
          });

          const assetFileName = await invoke<string>("import_board_image", { boardId, sourcePath: importablePath, assetId: id });
          newImages.push(createDefaultBoardImage(id, assetFileName, naturalSize.width, naturalSize.height, 0, 0));
        } catch (err) {
          console.error(`Failed to add image to board: ${sourcePath}`, err);
          failed.push(sourcePath.split(/[\\/]/).pop() ?? sourcePath);
        }
      }
      if (newImages.length === 0 || !store.doc) return;

      const gap = resolveBoardPadding(store.doc);
      const startY = store.doc.images.length > 0 ? Math.max(...store.doc.images.map((img) => img.y + img.height)) + gap : gap;
      const result = layoutImagesInRow(newImages, store.doc.canvasWidth, gap, startY);
      store.addItems(result.images);

      // Grow-only, never shrink: importing is additive, so a new (possibly narrower) batch should
      // never shrink a board whose existing content already needed more room - unlike "Arrange in
      // a row" below, which recomputes every image and can legitimately shrink-to-fit.
      const width = Math.max(store.doc.canvasWidth, Math.round(result.canvasWidth));
      const height = Math.max(store.doc.canvasHeight, Math.round(result.canvasHeight));
      if (width !== store.doc.canvasWidth || height !== store.doc.canvasHeight) store.setCanvasSize(width, height);
      fitToSize(width, height, gap);
      setSelectedIds(new Set(result.images.map((img) => img.id)));
    } finally {
      setIsImporting(false);
      if (failed.length > 0) {
        setImportWarning(`Couldn't add ${failed.length} image${failed.length === 1 ? "" : "s"}: ${failed.join(", ")}`);
      }
    }
  }, [store, boardId, fitToSize]);

  const handleAddImages = useCallback(async (): Promise<void> => {
    if (!store.doc) return;
    const selected = await openFileDialog({ multiple: true, filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }] });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    await importAndPlaceImages(paths);
  }, [store, importAndPlaceImages]);

  useImperativeHandle(ref, () => ({ addImagesFromPaths: importAndPlaceImages }), [importAndPlaceImages]);

  // Background-image picker (see BoardBackgroundMode's "image" mode) - a much smaller sibling of
  // importAndPlaceImages above: no layout/canvas-size math (a background isn't a placed image, it
  // doesn't participate in "Arrange"), and only ever one file. Still goes through
  // resolveImportableImagePath (HEIC) and the same import_board_image copy-into-assets/ command -
  // a background image lives in this board's own assets/ folder exactly like a placed one does, so
  // it keeps working even if the original source file is later moved or deleted.
  const [isImportingBackground, setIsImportingBackground] = useState(false);
  const handleChooseBackgroundImage = useCallback(async (): Promise<void> => {
    const selected = await openFileDialog({ multiple: false, filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }] });
    if (!selected || Array.isArray(selected)) return;
    setIsImportingBackground(true);
    try {
      const importablePath = await resolveImportableImagePath(selected);
      const assetFileName = await invoke<string>("import_board_image", { boardId, sourcePath: importablePath, assetId: crypto.randomUUID() });
      store.setBackgroundImage(assetFileName);
    } catch (err) {
      console.error("Failed to set background image:", err);
      setImportWarning("Couldn't set that image as the background.");
    } finally {
      setIsImportingBackground(false);
    }
  }, [boardId, store]);

  // Swaps one placed image's underlying photo without touching anything else about it - position,
  // size, rotation, and every style field (padding/border/corner radius/frame color/opacity) all
  // stay exactly as they were, so a carefully arranged tile keeps its spot in the layout instead of
  // needing to be deleted, re-added, and re-arranged just to fix a wrong photo. Same HEIC-aware
  // import_board_image pipeline as everything else that brings a file onto this board - the old
  // asset file is simply left behind in assets/ (same as a deleted image's asset today; this board
  // feature has never cleaned those up on delete either, so replace isn't introducing a new gap).
  const [isReplacingImage, setIsReplacingImage] = useState(false);
  const handleReplaceImage = useCallback(
    async (target: BoardImage): Promise<void> => {
      const selected = await openFileDialog({ multiple: false, filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }] });
      if (!selected || Array.isArray(selected)) return;
      setIsReplacingImage(true);
      try {
        const importablePath = await resolveImportableImagePath(selected);
        const naturalSize = await new Promise<{ width: number; height: number }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = () => reject(new Error("Failed to decode image"));
          img.src = convertFileSrc(importablePath);
        });
        const assetFileName = await invoke<string>("import_board_image", { boardId, sourcePath: importablePath, assetId: crypto.randomUUID() });
        store.editImage(target, { ...target, assetFileName, naturalWidth: naturalSize.width, naturalHeight: naturalSize.height, updatedAt: Date.now() });
      } catch (err) {
        console.error("Failed to replace image:", err);
        setImportWarning("Couldn't replace that image.");
      } finally {
        setIsReplacingImage(false);
      }
    },
    [boardId, store]
  );

  const handleFitImageToCanvas = useCallback(
    (image: BoardImage, mode: "fit" | "fill") => {
      if (!store.doc) return;
      const bmp = imageBitmaps.get(image.assetFileName);
      const natW = bmp && bmp.naturalWidth > 0 ? bmp.naturalWidth : Math.max(1, image.naturalWidth);
      const natH = bmp && bmp.naturalHeight > 0 ? bmp.naturalHeight : Math.max(1, image.naturalHeight);
      const canvasW = store.doc.canvasWidth;
      const canvasH = store.doc.canvasHeight;

      if (mode === "fill") {
        store.editImage(image, {
          ...image,
          naturalWidth: natW,
          naturalHeight: natH,
          x: 0,
          y: 0,
          width: canvasW,
          height: canvasH,
          rotation: 0,
          fitMode: "cover",
          cropZoom: 1,
          cropOffsetX: 0,
          cropOffsetY: 0,
          updatedAt: Date.now(),
        });
        return;
      }

      const scale = Math.min(canvasW / natW, canvasH / natH);
      const w = Math.max(40, Math.round(natW * scale));
      const h = Math.max(40, Math.round(natH * scale));
      store.editImage(image, {
        ...image,
        naturalWidth: natW,
        naturalHeight: natH,
        x: Math.round((canvasW - w) / 2),
        y: Math.round((canvasH - h) / 2),
        width: w,
        height: h,
        rotation: 0,
        fitMode: "contain",
        cropZoom: 1,
        cropOffsetX: 0,
        cropOffsetY: 0,
        updatedAt: Date.now(),
      });
    },
    [store, imageBitmaps]
  );

  const [removingBackgroundId, setRemovingBackgroundId] = useState<string | null>(null);
  const isRemovingBackground = Boolean(removingBackgroundId);
  const bgRemovalAbortRef = useRef<AbortController | null>(null);
  const bgRemovalTokenRef = useRef<number>(0);

  const handleCancelRemoveBackground = useCallback(() => {
    bgRemovalTokenRef.current += 1;
    bgRemovalAbortRef.current?.abort();
    bgRemovalAbortRef.current = null;
    setRemovingBackgroundId(null);
  }, []);

  // Clear light-ray eraser / refine mask mode if its target image is deleted or deselected
  useEffect(() => {
    if (!deglareImageId) return;
    if (!store.doc?.images.some((it) => it.id === deglareImageId) || !selectedIds.has(deglareImageId)) {
      setDeglareImageId(null);
    }
  }, [deglareImageId, store.doc, selectedIds]);

  useEffect(() => {
    if (!refineCutoutImageId) return;
    if (!store.doc?.images.some((it) => it.id === refineCutoutImageId) || !selectedIds.has(refineCutoutImageId)) {
      setRefineCutoutImageId(null);
    }
  }, [refineCutoutImageId, store.doc, selectedIds]);

  const handleToggleDeglare = useCallback((target: BoardImage) => {
    setRefineCutoutImageId(null);
    setSelectedIds(new Set([target.id]));
    setShowInspector(true);
    setDeglareImageId((prev) => (prev === target.id ? null : target.id));
  }, []);

  const handleToggleRefineCutout = useCallback((target: BoardImage) => {
    setDeglareImageId(null);
    setSelectedIds(new Set([target.id]));
    setShowInspector(true);
    setRefineCutoutImageId((prev) => (prev === target.id ? null : target.id));
  }, []);

  const handleOpenRelight = useCallback((target: BoardImage) => {
    setDeglareImageId(null);
    setRefineCutoutImageId(null);
    setSelectedIds(new Set([target.id]));
    setRelightImageId(target.id);
  }, []);

  const handleApplyRelight = useCallback(
    async (target: BoardImage, relitCanvas: HTMLCanvasElement, hasAlpha: boolean) => {
      if (!briefcastDir) return;
      try {
        const mime = hasAlpha ? "image/png" : "image/jpeg";
        const ext = hasAlpha ? "png" : "jpg";
        const blob = await new Promise<Blob>((resolve, reject) => {
          relitCanvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("Failed to encode relit photo"))),
            mime,
            hasAlpha ? undefined : 0.94
          );
        });
        const blobUrl = URL.createObjectURL(blob);
        const newBmp = await preloadBoardImage(blobUrl);
        URL.revokeObjectURL(blobUrl);

        const bytes = new Uint8Array(await blob.arrayBuffer());
        const assetId = crypto.randomUUID();
        const newFileName = await invoke<string>("save_board_image_bytes", {
          boardId,
          assetId,
          bytes: Array.from(bytes),
          ext,
        });

        setImageBitmaps((prev) => {
          const next = new Map(prev);
          next.set(newFileName, newBmp);
          return next;
        });

        store.editImage(target, {
          ...target,
          assetFileName: newFileName,
          originalAssetFileName: target.originalAssetFileName ?? target.assetFileName,
          naturalWidth: relitCanvas.width,
          naturalHeight: relitCanvas.height,
          updatedAt: Date.now(),
        });
        setRelightImageId(null);
      } catch (err) {
        console.error("Failed to apply Relight Studio result:", err);
        setImportWarning("Could not save relit image.");
      }
    },
    [briefcastDir, boardId, store]
  );

  const handleAutoRestoreImage = useCallback(
    (target: BoardImage) => {
      const bmp = imageBitmaps.get(target.assetFileName);
      if (!bmp) return;
      const nw = bmp.naturalWidth || target.naturalWidth;
      const nh = bmp.naturalHeight || target.naturalHeight;
      if (nw <= 0 || nh <= 0) return;
      const sampleScale = Math.min(1, 512 / Math.max(nw, nh));
      const sw = Math.max(1, Math.round(nw * sampleScale));
      const sh = Math.max(1, Math.round(nh * sampleScale));
      const off = document.createElement("canvas");
      off.width = sw;
      off.height = sh;
      const ctx = off.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(bmp, 0, 0, sw, sh);
      try {
        const imgData = ctx.getImageData(0, 0, sw, sh);
        const auto = analyzePhotoForAutoRestore(imgData.data, sw, sh);
        store.editImage(target, {
          ...target,
          adjustments: {
            ...(target.adjustments ?? {}),
            brightness: Math.round((auto.brightness ?? 1) * 100),
            contrast: Math.round((auto.contrast ?? 1) * 100),
            saturation: Math.round((auto.saturation ?? 1) * 100),
            dehaze: auto.dehaze ?? 0,
            highlights: auto.highlights ?? 0,
            shadows: auto.shadows ?? 0,
            clarity: auto.clarity ?? 0,
            sharpen: auto.sharpen ?? 0,
            warmth: auto.warmth ?? 0,
          },
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error("Failed to analyze photo for auto-restore:", err);
      }
    },
    [imageBitmaps, store]
  );

  const handleSunGlarePresetImage = useCallback(
    (target: BoardImage) => {
      store.editImage(target, {
        ...target,
        adjustments: {
          ...(target.adjustments ?? {}),
          brightness: Math.round((SUN_GLARE_PRESET.brightness ?? 1) * 100),
          contrast: Math.round((SUN_GLARE_PRESET.contrast ?? 1) * 100),
          saturation: Math.round((SUN_GLARE_PRESET.saturation ?? 1) * 100),
          dehaze: SUN_GLARE_PRESET.dehaze ?? 48,
          highlights: SUN_GLARE_PRESET.highlights ?? -42,
          shadows: SUN_GLARE_PRESET.shadows ?? 26,
          clarity: SUN_GLARE_PRESET.clarity ?? 32,
          sharpen: SUN_GLARE_PRESET.sharpen ?? 36,
          warmth: SUN_GLARE_PRESET.warmth ?? 6,
        },
        updatedAt: Date.now(),
      });
    },
    [store]
  );

  const handleCommitDeglareStroke = useCallback(
    async (target: BoardImage, boardPoints: { x: number; y: number }[], boardRadius: number, strength: number) => {
      if (!briefcastDir || boardPoints.length === 0 || isApplyingDeglareRef.current) return;
      const bmp = imageBitmaps.get(target.assetFileName);
      if (!bmp) return;
      const natW = bmp.naturalWidth || target.naturalWidth;
      const natH = bmp.naturalHeight || target.naturalHeight;
      if (natW < 4 || natH < 4) return;

      isApplyingDeglareRef.current = true;
      setIsApplyingDeglare(true);
      // Let the browser clear the brush preview ribbon immediately before processing
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      try {
        const natPoints = boardPoints.map((pt) => {
          const np = boardPointToImageNaturalPoint(target, pt.x, pt.y, natW, natH);
          return { x: np.x, y: np.y, pressure: 0.5 };
        });
        const natRadius = Math.max(8, boardRadiusToImageNaturalRadius(target, boardRadius, natW, natH));

        const off = document.createElement("canvas");
        off.width = natW;
        off.height = natH;
        const ctx = off.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(bmp, 0, 0, natW, natH);

        const imgData = ctx.getImageData(0, 0, natW, natH);
        const changed = removeLightRayInPixels(imgData.data, natW, natH, natPoints, natRadius, strength);
        if (!changed) return;
        ctx.putImageData(imgData, 0, 0);

        // Detect whether the photo has transparency (e.g. background cutout):
        // Opaque photos encode as high-quality JPEG (~15-25x smaller & ~100x faster over IPC than PNG!)
        let hasAlpha = false;
        const data = imgData.data;
        const step = Math.max(4, Math.floor((natW * natH) / 64) * 4);
        for (let i = 3; i < data.length; i += step) {
          if (data[i] < 250) {
            hasAlpha = true;
            break;
          }
        }
        const mime = hasAlpha ? "image/png" : "image/jpeg";
        const ext = hasAlpha ? "png" : "jpg";

        const blob = await new Promise<Blob>((resolve, reject) => {
          off.toBlob(
            (b) => (b ? resolve(b) : reject(new Error("Failed to encode restored photo"))),
            mime,
            hasAlpha ? undefined : 0.94
          );
        });

        // Decode instant preview bitmap straight from Blob URL (zero disk roundtrip delay)
        const blobUrl = URL.createObjectURL(blob);
        const newBmp = await preloadBoardImage(blobUrl);
        URL.revokeObjectURL(blobUrl);

        const bytes = new Uint8Array(await blob.arrayBuffer());
        const assetId = crypto.randomUUID();
        const newFileName = await invoke<string>("save_board_image_bytes", {
          boardId,
          assetId,
          bytes: Array.from(bytes),
          ext,
        });

        setImageBitmaps((prev) => {
          const next = new Map(prev);
          next.set(newFileName, newBmp);
          return next;
        });

        store.editImage(target, {
          ...target,
          assetFileName: newFileName,
          originalAssetFileName: target.originalAssetFileName ?? target.assetFileName,
          naturalWidth: natW,
          naturalHeight: natH,
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error("Failed to apply light-ray removal stroke:", err);
      } finally {
        isApplyingDeglareRef.current = false;
        setIsApplyingDeglare(false);
      }
    },
    [briefcastDir, boardId, imageBitmaps, store]
  );
  const handleCommitRefineCutoutStroke = useCallback(
    async (target: BoardImage, boardPoints: { x: number; y: number }[], boardRadius: number) => {
      if (!briefcastDir || boardPoints.length === 0 || isApplyingRefineRef.current) return;
      const curBmp = imageBitmaps.get(target.assetFileName);
      if (!curBmp) return;
      const origKey = target.originalAssetFileName ?? target.assetFileName;
      const origBmp = imageBitmaps.get(origKey) ?? curBmp;

      const natW = curBmp.naturalWidth || target.naturalWidth;
      const natH = curBmp.naturalHeight || target.naturalHeight;
      if (natW < 4 || natH < 4) return;

      isApplyingRefineRef.current = true;
      setIsApplyingRefine(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      try {
        const natPoints = boardPoints.map((pt) => boardPointToImageNaturalPoint(target, pt.x, pt.y, natW, natH));
        const natRadius = Math.max(4, boardRadiusToImageNaturalRadius(target, boardRadius, natW, natH));

        const curCanvas = document.createElement("canvas");
        curCanvas.width = natW;
        curCanvas.height = natH;
        const curCtx = curCanvas.getContext("2d", { willReadFrequently: true });
        if (!curCtx) return;
        curCtx.drawImage(curBmp, 0, 0, natW, natH);
        const curData = curCtx.getImageData(0, 0, natW, natH);

        const origCanvas = document.createElement("canvas");
        origCanvas.width = natW;
        origCanvas.height = natH;
        const origCtx = origCanvas.getContext("2d", { willReadFrequently: true });
        if (!origCtx) return;
        origCtx.drawImage(origBmp, 0, 0, natW, natH);
        const origData = origCtx.getImageData(0, 0, natW, natH);

        const changed = applyCutoutRefineStroke(curData.data, origData.data, natW, natH, natPoints, {
          mode: refineCutoutMode,
          radius: natRadius,
          hardness: 0.68,
          edgeAware: refineCutoutEdgeSnap,
        });
        if (!changed) return;

        curCtx.putImageData(curData, 0, 0);
        const blob = await new Promise<Blob>((resolve, reject) => {
          curCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Failed to encode refined cutout PNG"))), "image/png");
        });

        const blobUrl = URL.createObjectURL(blob);
        const newBmp = await preloadBoardImage(blobUrl);
        URL.revokeObjectURL(blobUrl);

        const bytes = new Uint8Array(await blob.arrayBuffer());
        const assetId = crypto.randomUUID();
        const newFileName = await invoke<string>("save_board_image_bytes", {
          boardId,
          assetId,
          bytes: Array.from(bytes),
          ext: "png",
        });

        setImageBitmaps((prev) => {
          const next = new Map(prev);
          next.set(newFileName, newBmp);
          return next;
        });

        store.editImage(target, {
          ...target,
          assetFileName: newFileName,
          originalAssetFileName: target.originalAssetFileName ?? target.assetFileName,
          naturalWidth: natW,
          naturalHeight: natH,
          backgroundColor: "transparent",
          updatedAt: Date.now(),
        });
      } catch (err) {
        console.error("Failed to apply cutout refine stroke:", err);
      } finally {
        isApplyingRefineRef.current = false;
        setIsApplyingRefine(false);
      }
    },
    [briefcastDir, boardId, imageBitmaps, refineCutoutMode, refineCutoutEdgeSnap, store]
  );

  const handleRemoveImageBackground = useCallback(
    async (target: BoardImage): Promise<void> => {
      if (!briefcastDir || isRemovingBackground) return;
      const token = ++bgRemovalTokenRef.current;
      const controller = new AbortController();
      bgRemovalAbortRef.current = controller;
      setRemovingBackgroundId(target.id);
      try {
        const assetPath = boardAssetPath(briefcastDir, boardId, target.assetFileName);
        const cutoutDataUrl = await removeImageBackground(assetPath, undefined, controller.signal);
        if (controller.signal.aborted || bgRemovalTokenRef.current !== token) return;
        const naturalSize = await new Promise<{ width: number; height: number }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = () => reject(new Error("Failed to decode cutout image"));
          img.src = cutoutDataUrl;
        });
        if (controller.signal.aborted || bgRemovalTokenRef.current !== token) return;
        const comma = cutoutDataUrl.indexOf(",");
        const base64 = comma >= 0 ? cutoutDataUrl.slice(comma + 1) : cutoutDataUrl;
        const binaryString = atob(base64);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        const assetId = crypto.randomUUID();
        const assetFileName = await invoke<string>("save_board_image_bytes", {
          boardId,
          assetId,
          bytes: Array.from(bytes),
          ext: "png",
        });
        if (controller.signal.aborted || bgRemovalTokenRef.current !== token) return;
        store.editImage(target, {
          ...target,
          assetFileName,
          originalAssetFileName: target.originalAssetFileName ?? target.assetFileName,
          naturalWidth: naturalSize.width,
          naturalHeight: naturalSize.height,
          backgroundColor: "transparent",
          updatedAt: Date.now(),
        });
      } catch (err) {
        if (controller.signal.aborted || String(err).includes("BACKGROUND_REMOVAL_CANCELLED")) return;
        console.error("Failed to remove background from board image:", err);
        setImportWarning("Couldn't remove background from that image.");
      } finally {
        if (bgRemovalTokenRef.current === token) {
          bgRemovalAbortRef.current = null;
          setRemovingBackgroundId(null);
        }
      }
    },
    [briefcastDir, boardId, isRemovingBackground, store]
  );

  const [isDownloadingImage, setIsDownloadingImage] = useState(false);
  const handleDownloadImage = useCallback(
    async (target: BoardImage): Promise<void> => {
      if (!briefcastDir || isDownloadingImage) return;
      setIsDownloadingImage(true);
      try {
        let img = imageBitmaps.get(target.assetFileName);
        if (!img) {
          const assetPath = boardAssetPath(briefcastDir, boardId, target.assetFileName);
          img = new Image();
          img.crossOrigin = "anonymous";
          await new Promise<void>((resolve, reject) => {
            img!.onload = () => resolve();
            img!.onerror = () => reject(new Error("Failed to load image asset"));
            img!.src = convertFileSrc(assetPath);
          });
        }

        const scale = Math.max(1, Math.min(4, (target.naturalWidth || target.width) / target.width));
        const shadow = target.shadow;
        const shadowMargin = shadow
          ? Math.ceil(Math.max(Math.abs(shadow.offsetX), Math.abs(shadow.offsetY)) + (shadow.blur || 0) * 2)
          : 0;

        const cos = Math.abs(Math.cos(target.rotation || 0));
        const sin = Math.abs(Math.sin(target.rotation || 0));
        const rotW = target.width * cos + target.height * sin;
        const rotH = target.width * sin + target.height * cos;
        const extraW = Math.ceil((rotW - target.width) / 2);
        const extraH = Math.ceil((rotH - target.height) / 2);

        const padX = shadowMargin + extraW;
        const padY = shadowMargin + extraH;

        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil((target.width + padX * 2) * scale);
        canvas.height = Math.ceil((target.height + padY * 2) * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        ctx.scale(scale, scale);
        ctx.translate(padX - target.x, padY - target.y);
        renderBoardImage(ctx, target, img);

        const bytes = await canvasToPngBytes(canvas);
        const safeBoardName = store.doc?.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "board";
        const destPath = await saveFileDialog({
          defaultPath: `${safeBoardName}-image.png`,
          filters: [{ name: "PNG Image", extensions: ["png"] }],
        });
        if (!destPath) return;
        await invoke("export_board_png_to_path", { destPath, bytes: Array.from(bytes) });
      } catch (err) {
        console.error("Failed to download board image:", err);
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsDownloadingImage(false);
      }
    },
    [briefcastDir, boardId, imageBitmaps, isDownloadingImage, store.doc]
  );

  // Drops a new text box centered on the board's current canvas (not the viewport - the canvas can
  // be scrolled/zoomed, but its own center is always a well-defined, board-relative spot) and
  // immediately selects it, so BoardStylePanel's text section (the one place its content gets
  // edited - see BoardText's own doc comment) is right there ready to type into. No layout/import
  // step needed the way images have (importAndPlaceImages) - a text item has no source file, so
  // it's just one addImage call.
  const handleAddText = useCallback((): void => {
    if (!store.doc) return;
    const id = crypto.randomUUID();
    const x = store.doc.canvasWidth / 2 - 130;
    const y = store.doc.canvasHeight / 2 - 45;
    const text = createDefaultBoardText(id, x, y);
    store.addImage(text);
    setSelectedIds(new Set([id]));
  }, [store]);

  // Ctrl+V clipboard paste: pastes screenshots/images directly into the board's assets folder
  // (centered and scaled to fit comfortably) or creates a new BoardText box from plain text.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!store.doc) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      const cd = e.clipboardData;
      if (!cd) return;

      const imageItem = Array.from(cd.items).find((item) => item.type.startsWith("image/"));
      if (imageItem) {
        const blob = imageItem.getAsFile();
        if (!blob) return;
        e.preventDefault();
        const docSnap = store.doc;
        void (async () => {
          setIsImporting(true);
          setImportWarning(null);
          try {
            const url = URL.createObjectURL(blob);
            const natural = await new Promise<{ width: number; height: number }>((resolve, reject) => {
              const img = new Image();
              img.onload = () => {
                URL.revokeObjectURL(url);
                resolve({ width: img.naturalWidth, height: img.naturalHeight });
              };
              img.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error("Failed to decode pasted image"));
              };
              img.src = url;
            });
            const extRaw = (blob.type.split("/")[1] ?? "png").toLowerCase();
            const ext = extRaw === "jpeg" ? "jpg" : ["png", "jpg", "webp", "gif"].includes(extRaw) ? extRaw : "png";
            const id = crypto.randomUUID();
            const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
            const assetFileName = await invoke<string>("save_board_image_bytes", {
              boardId,
              assetId: id,
              bytes,
              ext,
            });
            const maxW = Math.max(120, docSnap.canvasWidth * 0.75);
            const maxH = Math.max(120, docSnap.canvasHeight * 0.75);
            const scale = Math.min(1, maxW / Math.max(1, natural.width), maxH / Math.max(1, natural.height));
            const placedW = Math.max(40, Math.round(natural.width * scale));
            const placedH = Math.max(40, Math.round(natural.height * scale));
            const placedX = Math.round((docSnap.canvasWidth - placedW) / 2);
            const placedY = Math.round((docSnap.canvasHeight - placedH) / 2);
            const base = createDefaultBoardImage(id, assetFileName, natural.width, natural.height, placedX, placedY);
            store.addImage({ ...base, width: placedW, height: placedH, x: placedX, y: placedY });
            setSelectedIds(new Set([id]));
          } catch (err) {
            console.error("Failed to paste image into board:", err);
            setImportWarning("Couldn't paste image from clipboard.");
          } finally {
            setIsImporting(false);
          }
        })();
        return;
      }

      const plainText = cd.getData("text/plain")?.trim();
      if (plainText) {
        e.preventDefault();
        const id = crypto.randomUUID();
        const width = Math.min(Math.max(260, plainText.length * 14), Math.round(store.doc.canvasWidth * 0.7));
        const height = Math.max(64, Math.ceil(plainText.length / 40) * 44);
        const x = Math.round((store.doc.canvasWidth - width) / 2);
        const y = Math.round((store.doc.canvasHeight - height) / 2);
        const base = createDefaultBoardText(id, x, y);
        store.addImage({ ...base, text: plainText, width, height });
        setSelectedIds(new Set([id]));
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [boardId, store]);

  const handleAddBlur = useCallback(
    (mode: "blur" | "pixelate" = "blur"): void => {
      if (!store.doc) return;
      const id = crypto.randomUUID();
      const x = store.doc.canvasWidth / 2 - 90;
      const y = store.doc.canvasHeight / 2 - 90;
      const blur = createDefaultBoardBlur(id, x, y);
      store.addImage({ ...blur, mode });
      setSelectedIds(new Set([id]));
    },
    [store]
  );

  const handleAddTextPreset = useCallback(
    (preset: BoardTextPresetItem): void => {
      if (!store.doc) return;
      const id = crypto.randomUUID();
      const x = Math.round(store.doc.canvasWidth / 2 - preset.width / 2);
      const y = Math.round(store.doc.canvasHeight / 2 - preset.height / 2);
      const base = createDefaultBoardText(id, x, y);
      const nextText: BoardText = {
        ...base,
        ...preset.patch,
        width: preset.width,
        height: preset.height,
        id,
        x,
        y,
      };
      store.addImage(nextText);
      setSelectedIds(new Set([id]));
      setAutoEditTextId(id);
    },
    [store]
  );

  const handleAddQuickFrame = useCallback(
    (preset: BoardQuickFramePreset): void => {
      if (!store.doc) return;
      const id = crypto.randomUUID();
      const x = Math.round(store.doc.canvasWidth / 2 - preset.patch.width / 2);
      const y = Math.round(store.doc.canvasHeight / 2 - preset.patch.height / 2);
      const base = createDefaultBoardShape(id, preset.patch.shapeType ?? "rectangle", x, y);
      store.addImage({
        ...base,
        ...preset.patch,
        id,
        x,
        y,
      });
      setSelectedIds(new Set([id]));
    },
    [store]
  );

  const handleQuickLabelShape = useCallback(
    (shape: BoardShape): void => {
      if (!store.doc) return;
      // If there's already a text layer sitting centered over this shape, open it for editing instead of duplicating.
      const cx = shape.x + shape.width / 2;
      const cy = shape.y + shape.height / 2;
      const existing = [...store.doc.images]
        .reverse()
        .find(
          (item): item is BoardText =>
            item.kind === "text" &&
            !item.locked &&
            !item.hidden &&
            cx >= item.x &&
            cx <= item.x + item.width &&
            cy >= item.y &&
            cy <= item.y + item.height
        );
      if (existing) {
        setSelectedIds(new Set([existing.id]));
        setAutoEditTextId(existing.id);
        return;
      }
      const id = crypto.randomUUID();
      const fontSize = Math.max(18, Math.min(44, Math.round(Math.min(shape.width * 0.14, shape.height * 0.36))));
      const width = Math.max(100, Math.round(shape.width - 28));
      const height = Math.max(44, Math.round(fontSize * 1.45));
      const x = Math.round(shape.x + (shape.width - width) / 2);
      const y = Math.round(shape.y + (shape.height - height) / 2);
      const color = shape.fillColor ? contrastTextForHex(shape.fillColor) : "#0f172a";
      const base = createDefaultBoardText(id, x, y);
      store.addImage({
        ...base,
        text: "Label",
        width,
        height,
        fontFamily: "'Inter', system-ui, sans-serif",
        fontSize,
        fontWeight: "bold",
        textAlign: "center",
        color,
        padding: 4,
      });
      setSelectedIds(new Set([id]));
      setAutoEditTextId(id);
    },
    [store]
  );

  const handleApplyBackdropPreset = useCallback(
    (tpl: BoardTemplate): void => {
      if (!store.doc) return;
      store.setBackgroundMode(tpl.backgroundMode);
      if (tpl.backgroundMode === "gradient" && tpl.backgroundGradient) {
        store.setBackgroundGradient(tpl.backgroundGradient);
      } else if (tpl.backgroundMode === "grid" && tpl.backgroundGrid) {
        store.setBackgroundGrid(tpl.backgroundGrid);
      } else {
        store.setBackgroundColor(tpl.backgroundColor);
      }
      if (tpl.padding !== store.doc.padding) {
        store.setPadding(tpl.padding);
      }
    },
    [store]
  );

  const handleApplyStarterTemplate = useCallback(
    (tpl: BoardTemplate): void => {
      if (!store.doc) return;
      const w = tpl.width ?? store.doc.canvasWidth;
      const h = tpl.height ?? store.doc.canvasHeight;
      if (store.doc.images.length > 0) {
        store.deleteItems(store.doc.images);
      }
      if (w !== store.doc.canvasWidth || h !== store.doc.canvasHeight) {
        store.setCanvasSize(w, h);
      }
      handleApplyBackdropPreset(tpl);
      const built = tpl.buildItems ? tpl.buildItems(w, h) : [];
      if (built.length > 0) {
        store.addItems(built);
      }
      setSelectedIds(new Set());
      fitToSize(w, h, tpl.padding);
    },
    [store, handleApplyBackdropPreset, fitToSize]
  );

  const handleApplyBrandKit = useCallback(
    (kit: ReturnType<typeof useBrandKit>["brandKit"]): void => {
      store.setBackgroundMode("gradient");
      store.setBackgroundGradient({
        from: kit.primaryColor,
        to: kit.secondaryColor,
        angleDeg: 135,
      });
      if (store.doc && store.doc.images.length > 0) {
        const headingStack = brandFontToWhiteboardStack(kit.headingFont);
        const bodyStack = brandFontToWhiteboardStack(kit.bodyFont);
        const textInk = contrastTextForHex(kit.primaryColor);
        const now = Date.now();
        const before = store.doc.images;
        const after = before.map((item, idx) => {
          if (item.kind === "text") {
            return {
              ...item,
              fontFamily: idx === 0 || item.fontSize >= 40 ? headingStack : bodyStack,
              color: textInk,
              updatedAt: now,
            };
          }
          if (item.kind === "shape") {
            return {
              ...item,
              fillColor: kit.accentColor,
              strokeColor: kit.backgroundColor,
              updatedAt: now,
            };
          }
          return item;
        });
        store.batchEditImages(before, after);
      }
    },
    [store]
  );

  // Same "drop centered, select immediately" pattern as handleAddText/handleAddBlur above - see
  // createDefaultBoardShape's per-shapeType defaults (boardTypes.ts) for each preset's starting
  // size, and SHAPE_ADD_PRESETS' own doc comment for why several presets share one shapeType.
  const handleAddShape = useCallback(
    (preset: ShapeAddPreset): void => {
      if (!store.doc) return;
      const id = crypto.randomUUID();
      const shape = createDefaultBoardShape(id, preset.shapeType, 0, 0, { sides: preset.sides, points: preset.points });
      const x = store.doc.canvasWidth / 2 - shape.width / 2;
      const y = store.doc.canvasHeight / 2 - shape.height / 2;
      store.addImage({ ...shape, x, y });
      setSelectedIds(new Set([id]));
    },
    [store]
  );

  // Drop target for a sidebar image drag (see libraryDraggingFiles prop doc comment) - accepts the
  // drop only while the dragged batch actually contains at least one image, so dropping e.g. a
  // dragged PDF here shows the browser's native "not droppable" cursor instead of silently doing
  // nothing.
  const draggedLibraryImagePaths = useMemo(
    () =>
      (libraryDraggingFiles ?? [])
        .filter((file) => FILE_CATEGORY_EXTENSIONS.image.includes(file.name.split(".").pop()?.toLowerCase() ?? ""))
        .map((file) => file.path),
    [libraryDraggingFiles]
  );

  const selectedImages = useMemo(() => {
    if (!store.doc) return [];
    const seen = new Set<string>();
    return store.doc.images.filter((img) => {
      if (!selectedIds.has(img.id) || seen.has(img.id)) return false;
      seen.add(img.id);
      return true;
    });
  }, [store.doc, selectedIds]);

  const handleStyleChange = useCallback(
    (before: BoardItem[], after: BoardItem[]) => {
      if (before.length === 1) store.editImage(before[0], after[0]);
      else store.batchEditImages(before, after);
    },
    [store]
  );

  // Copies one image's "look" - everything BoardStylePanel's image section edits EXCEPT geometry
  // (x/y/width/height/rotation stay each target's own) and identity (id/assetFileName/kind/natural
  // size) - onto every OTHER image on the board, regardless of whether those others are currently
  // selected. This is the "apply this image's style to all" the sidebar review flagged: today,
  // giving a whole board a matching border/frame/corner-radius meant repeating the same slider
  // drags per image by hand.
  const handleApplyImageStyleToAll = useCallback(
    (source: BoardImage) => {
      if (!store.doc) return;
      const targets = store.doc.images.filter((item): item is BoardImage => item.kind === "image" && item.id !== source.id);
      if (targets.length === 0) return;
      const styled = targets.map((img) => ({
        ...img,
        padding: source.padding,
        borderWidth: source.borderWidth,
        borderColor: source.borderColor,
        cornerRadius: source.cornerRadius,
        backgroundColor: source.backgroundColor,
        opacity: source.opacity,
        blendMode: source.blendMode,
        shadow: source.shadow,
        maskShape: source.maskShape,
        fitMode: source.fitMode,
        adjustments: source.adjustments ? { ...source.adjustments } : undefined,
        updatedAt: Date.now(),
      }));
      store.batchEditImages(targets, styled);
    },
    [store]
  );

  // Text counterpart to handleApplyImageStyleToAll above - same reasoning, same exclusions
  // (geometry/identity/content stay per-item; only the look copies across).
  const handleApplyTextStyleToAll = useCallback(
    (source: BoardText) => {
      if (!store.doc) return;
      const targets = store.doc.images.filter((item): item is BoardText => item.kind === "text" && item.id !== source.id);
      if (targets.length === 0) return;
      const styled = targets.map((t) => ({
        ...t,
        fontFamily: source.fontFamily,
        fontSize: source.fontSize,
        fontWeight: source.fontWeight,
        fontStyle: source.fontStyle,
        textAlign: source.textAlign,
        color: source.color,
        backgroundColor: source.backgroundColor,
        cornerRadius: source.cornerRadius,
        padding: source.padding,
        strokeColor: source.strokeColor,
        strokeWidth: source.strokeWidth,
        shadow: source.shadow,
        letterSpacing: source.letterSpacing,
        lineHeight: source.lineHeight,
        textTransform: source.textTransform,
        blendMode: source.blendMode,
        opacity: source.opacity,
        updatedAt: Date.now(),
      }));
      store.batchEditImages(targets, styled);
    },
    [store]
  );

  // Blur counterpart to handleApplyImageStyleToAll/handleApplyTextStyleToAll above - same
  // reasoning: geometry (position/size/rotation) stays per-item, only shape/corner radius/strength/
  // opacity copy across.
  const handleApplyBlurStyleToAll = useCallback(
    (source: BoardBlur) => {
      if (!store.doc) return;
      const targets = store.doc.images.filter((item): item is BoardBlur => item.kind === "blur" && item.id !== source.id);
      if (targets.length === 0) return;
      const styled = targets.map((b) => ({
        ...b,
        shape: source.shape,
        mode: source.mode,
        cornerRadius: source.cornerRadius,
        strength: source.strength,
        opacity: source.opacity,
        updatedAt: Date.now(),
      }));
      store.batchEditImages(targets, styled);
    },
    [store]
  );

  // Shape counterpart to the three above - fill/stroke/corner radius/opacity copy across; shapeType
  // itself stays put (turning every rectangle on the board into an arrow because one of them
  // changed its own type would be a bigger, unrequested change than "apply this one's style").
  const handleApplyShapeStyleToAll = useCallback(
    (source: BoardShape) => {
      if (!store.doc) return;
      const targets = store.doc.images.filter((item): item is BoardShape => item.kind === "shape" && item.id !== source.id);
      if (targets.length === 0) return;
      const styled = targets.map((s) => ({
        ...s,
        fillColor: source.fillColor,
        fillGradient: source.fillGradient ? { ...source.fillGradient } : source.fillGradient,
        strokeColor: source.strokeColor,
        strokeWidth: source.strokeWidth,
        strokeStyle: source.strokeStyle,
        cornerRadius: source.cornerRadius,
        shadow: source.shadow,
        blendMode: source.blendMode,
        opacity: source.opacity,
        updatedAt: Date.now(),
      }));
      store.batchEditImages(targets, styled);
    },
    [store]
  );

  const handleDeleteSelected = useCallback(
    (ids: Set<string>) => {
      if (!store.doc) return;
      const targets = store.doc.images.filter((item) => ids.has(item.id));
      // One deleteItems call, not one deleteImage per item - the latter (this function's own
      // previous implementation) created one undo step per deleted item, so undoing a 5-item
      // delete took 5 separate Ctrl+Z presses instead of one.
      store.deleteItems(targets);
      setSelectedIds(new Set());
    },
    [store]
  );

  // Copies every selected item, offset slightly down-right so the duplicates are visibly distinct
  // from their originals rather than sitting exactly on top of them, and selects the copies (not
  // the originals) so the very next drag moves the new ones - the same "duplicate lands ready to
  // reposition" convention Figma/Canva/etc. use. One addItems call for one undo step regardless of
  // how many items were selected. Images/blurs reuse the SAME assetFileName as their original
  // rather than copying the underlying file on disk - nothing about rendering or deletion requires
  // per-BoardImage-uniqueness (imageBitmaps is keyed by assetFileName, and deleting one duplicate
  // was already never wired to delete the shared asset file either), so a physical copy would only
  // add disk I/O for no behavioral benefit.
  const DUPLICATE_OFFSET = 24;
  const handleDuplicateSelected = useCallback(
    (ids: Set<string>) => {
      if (!store.doc || ids.size === 0) return;
      const originals = store.doc.images.filter((item) => ids.has(item.id));
      if (originals.length === 0) return;
      const now = Date.now();
      const copies = originals.map((item) => ({
        ...item,
        id: crypto.randomUUID(),
        x: item.x + DUPLICATE_OFFSET,
        y: item.y + DUPLICATE_OFFSET,
        // Never inherit lock - a duplicate is meant to land ready to reposition (see this
        // function's own doc comment above), which a locked copy would immediately defeat.
        locked: false,
        createdAt: now,
        updatedAt: now,
      }));
      store.addItems(copies);
      setSelectedIds(new Set(copies.map((c) => c.id)));
    },
    [store]
  );

  // Moves every selected item by (dx, dy) * step - shared by the keyboard arrow-key handler below
  // AND BoardStylePanel's own directional-pad control, so the two are guaranteed to always agree on
  // what a "nudge" actually does rather than two independent implementations drifting apart. `dx`/
  // `dy` are unit direction (-1/0/1), `step` is the actual pixel distance - callers pass
  // NUDGE_STEP/NUDGE_STEP_SHIFT for keyboard's plain/Shift convention, and the D-pad's own buttons
  // mirror that exact convention (click vs. Shift-click) rather than inventing a different one.
  const handleNudge = useCallback(
    (dx: number, dy: number, step: number) => {
      if (!store.doc || selectedIds.size === 0) return;
      const targets = store.doc.images.filter((img) => selectedIds.has(img.id));
      if (targets.length === 0) return;
      const moved = targets.map((img) => applyMove(img, dx * step, dy * step));
      if (targets.length === 1) store.editImage(targets[0], moved[0]);
      else store.batchEditImages(targets, moved);
    },
    [store, selectedIds]
  );

  // Aligns every selected item to a shared edge/center line, computed from the group's own
  // rotated bounding boxes (min/max of each item's groupBoundingBox, not raw x/y) so the result
  // matches what's visually flush on screen even when items are rotated. One batch-edit, one undo
  // step, regardless of how many items are selected.
  const handleAlignSelected = useCallback(
    (edge: AlignEdge) => {
      if (!store.doc || selectedIds.size < 2) return;
      const targets = store.doc.images.filter((img) => selectedIds.has(img.id));
      if (targets.length < 2) return;
      const boxed = targets.map((item) => ({ item, box: groupBoundingBox([item]) }));
      let reference: number;
      if (edge === "left") reference = Math.min(...boxed.map((b) => b.box.x));
      else if (edge === "right") reference = Math.max(...boxed.map((b) => b.box.x + b.box.width));
      else if (edge === "hcenter") {
        const minX = Math.min(...boxed.map((b) => b.box.x));
        const maxX = Math.max(...boxed.map((b) => b.box.x + b.box.width));
        reference = (minX + maxX) / 2;
      } else if (edge === "top") reference = Math.min(...boxed.map((b) => b.box.y));
      else if (edge === "bottom") reference = Math.max(...boxed.map((b) => b.box.y + b.box.height));
      else {
        const minY = Math.min(...boxed.map((b) => b.box.y));
        const maxY = Math.max(...boxed.map((b) => b.box.y + b.box.height));
        reference = (minY + maxY) / 2;
      }
      const moved = boxed.map(({ item, box }) => {
        let dx = 0;
        let dy = 0;
        if (edge === "left") dx = reference - box.x;
        else if (edge === "right") dx = reference - (box.x + box.width);
        else if (edge === "hcenter") dx = reference - (box.x + box.width / 2);
        else if (edge === "top") dy = reference - box.y;
        else if (edge === "bottom") dy = reference - (box.y + box.height);
        else dy = reference - (box.y + box.height / 2);
        return applyMove(item, dx, dy);
      });
      store.batchEditImages(targets, moved);
    },
    [store, selectedIds]
  );

  // Spreads 3+ selected items with equal gaps between them along one axis, keeping the two
  // outermost items fixed in place (the natural "distribute" convention - only what's between the
  // ends moves). Sorted by current position along that axis first, so the visual left-to-right (or
  // top-to-bottom) order is preserved rather than shuffled.
  const handleDistributeSelected = useCallback(
    (axis: DistributeAxis) => {
      if (!store.doc || selectedIds.size < 3) return;
      const targets = store.doc.images.filter((img) => selectedIds.has(img.id));
      if (targets.length < 3) return;
      const boxed = targets.map((item) => ({ item, box: groupBoundingBox([item]) }));
      const sizeKey = axis === "horizontal" ? "width" : "height";
      const posKey = axis === "horizontal" ? "x" : "y";
      boxed.sort((a, b) => a.box[posKey] - b.box[posKey]);
      const first = boxed[0].box;
      const last = boxed[boxed.length - 1].box;
      const span = last[posKey] + last[sizeKey] - first[posKey];
      const totalSize = boxed.reduce((sum, b) => sum + b.box[sizeKey], 0);
      const gap = (span - totalSize) / (boxed.length - 1);
      let cursor = first[posKey];
      const orderedTargets: BoardItem[] = [];
      const moved: BoardItem[] = [];
      for (const { item, box } of boxed) {
        const delta = cursor - box[posKey];
        moved.push(applyMove(item, axis === "horizontal" ? delta : 0, axis === "horizontal" ? 0 : delta));
        orderedTargets.push(item);
        cursor += box[sizeKey] + gap;
      }
      store.batchEditImages(orderedTargets, moved);
    },
    [store, selectedIds]
  );

  const handleBringToFront = useCallback(
    (ids: Set<string>) => {
      if (!store.doc) return;
      const rest = store.doc.images.filter((img) => !ids.has(img.id));
      const moved = store.doc.images.filter((img) => ids.has(img.id));
      store.reorderImages([...rest, ...moved]);
    },
    [store]
  );

  const handleSendToBack = useCallback(
    (ids: Set<string>) => {
      if (!store.doc) return;
      const rest = store.doc.images.filter((img) => !ids.has(img.id));
      const moved = store.doc.images.filter((img) => ids.has(img.id));
      store.reorderImages([...moved, ...rest]);
    },
    [store]
  );

  // "Move one step" counterpart to handleBringToFront/handleSendToBack above - swaps the item with
  // whichever single neighbor currently sits one step toward the front (higher index - drawn later,
  // on top) or back (lower index). Used only by BoardLayerPanel's per-row chevrons; the panel itself
  // disables a button once its item is already at that end of the stack, so the bounds check here is
  // just a defensive no-op rather than something a user can normally trigger.
  const handleStepReorder = useCallback(
    (id: string, direction: "forward" | "backward") => {
      if (!store.doc) return;
      const images = store.doc.images;
      const index = images.findIndex((img) => img.id === id);
      if (index === -1) return;
      const swapWith = direction === "forward" ? index + 1 : index - 1;
      if (swapWith < 0 || swapWith >= images.length) return;
      const next = [...images];
      [next[index], next[swapWith]] = [next[swapWith], next[index]];
      store.reorderImages(next);
    },
    [store]
  );

  // Toggles BoardItemBase.locked - see its own doc comment in boardTypes.ts. A plain single-item
  // edit (not undo-tracked as anything special), so locking/unlocking is itself undoable like any
  // other edit.
  const handleToggleLock = useCallback(
    (id: string) => {
      if (!store.doc) return;
      const before = store.doc.images.find((img) => img.id === id);
      if (!before) return;
      store.editImage(before, { ...before, locked: !before.locked, updatedAt: Date.now() });
    },
    [store]
  );

  const handleToggleHidden = useCallback(
    (id: string) => {
      if (!store.doc) return;
      const before = store.doc.images.find((img) => img.id === id);
      if (!before) return;
      store.editImage(before, { ...before, hidden: !before.hidden, updatedAt: Date.now() });
    },
    [store]
  );

  // Free (not just one-step) reorder, driven by BoardLayerPanel's drag-and-drop rows - moves
  // draggedId out of the array and re-inserts it at targetId's current position, shifting whatever
  // was between them by one. One reorderImages call, one undo step, regardless of how far the drag
  // moved the item.
  const handleReorderLayer = useCallback(
    (draggedId: string, targetId: string) => {
      if (!store.doc || draggedId === targetId) return;
      const images = store.doc.images;
      const from = images.findIndex((img) => img.id === draggedId);
      const to = images.findIndex((img) => img.id === targetId);
      if (from === -1 || to === -1) return;
      const next = [...images];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      store.reorderImages(next);
    },
    [store]
  );

  // Applies any of the "Arrange" auto-layouts below AND resizes the canvas (both dimensions - it
  // recomputes every image, so unlike handleAddImages's grow-only batch append, it's safe to
  // shrink-to-fit too, removing any dead space the previous canvas size left unused) to what that
  // arrangement actually needed (see boardHandlers.ts's AutoLayoutResult). Two separate undo-tracked
  // commands, so undoing an arrange takes two steps (positions, then size) rather than one, but
  // keeps setCanvasSize a single-purpose command reusable outside arranging too.
  const applyAutoLayout = useCallback(
    (result: AutoLayoutResult, before: BoardImage[]) => {
      if (!store.doc) return;
      const width = Math.max(200, Math.round(result.canvasWidth));
      const height = Math.max(200, Math.round(result.canvasHeight));
      store.batchEditImages(before, result.images);
      store.setCanvasSize(width, height);
      fitToSize(width, height, resolveBoardPadding(store.doc));
    },
    [store, fitToSize]
  );

  // Manual/preset canvas resize (the toolbar's "Size" menu) - unlike applyAutoLayout above, this
  // never touches item positions, only the canvas dimensions themselves: a settable size is meant
  // to define the *frame* the user is composing into (e.g. "I need this to end up 1080x1920 for an
  // Instagram Story"), not to reflow whatever's already been placed. Re-fits the view afterward
  // since a preset can flip the aspect ratio entirely (a 1600x1000 board going to a 1080x1920 story
  // would otherwise stay at whatever zoom the old, much wider canvas happened to be at).
  const handleApplyCanvasSize = useCallback(
    (width: number, height: number) => {
      if (!store.doc) return;
      const w = Math.max(200, Math.round(width));
      const h = Math.max(200, Math.round(height));
      store.setCanvasSize(w, h);
      fitToSize(w, h, resolveBoardPadding(store.doc));
    },
    [store, fitToSize]
  );

  // Which preset the toolbar's "Arrange" menu last applied - remembered so the Padding row's
  // "Apply" button (see its own comment further down) can re-run the *same* preset with a freshly
  // edited gap, rather than always snapping back to "row" regardless of what's actually on the
  // board.
  const [arrangeStyle, setArrangeStyle] = useState<ArrangeStyle>("row");

  // Portal anchor for the top bar's "Share" menu (Copy to clipboard / Save to library / Save As...).
  const [shareMenuAnchor, setShareMenuAnchor] = useState<{ top: number; left: number } | null>(null);
  const isShareMenuOpen = shareMenuAnchor !== null;
  const shareButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isShareMenuOpen) return;
    const close = () => setShareMenuAnchor(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [isShareMenuOpen]);

  // Same anchor/portal pattern again for the toolbar's "Align" menu (align edges/centers,
  // distribute) - see arrangeMenuAnchor's own doc comment for why a portal over a plain absolute
  // child.
  const [alignMenuAnchor, setAlignMenuAnchor] = useState<{ top: number; left: number } | null>(null);
  const isAlignMenuOpen = alignMenuAnchor !== null;
  const alignButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isAlignMenuOpen) return;
    const close = () => setAlignMenuAnchor(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [isAlignMenuOpen]);

  // Same anchor/portal pattern again for the toolbar's "Size" menu (canvas-size presets + a manual
  // width/height field) - see arrangeMenuAnchor's own doc comment for why a portal over a plain
  // absolute child. `sizeDraft` is the menu's own local width/height text state for the manual
  // fields, reseeded from the board's actual current size every time the menu opens (see its
  // onClick below) rather than staying live-bound to store.doc, so mid-typing an edit isn't
  // clobbered by whatever the canvas size happens to be at that instant.
  const [sizeMenuAnchor, setSizeMenuAnchor] = useState<{ top: number; left: number } | null>(null);
  const isSizeMenuOpen = sizeMenuAnchor !== null;
  const sizeButtonRef = useRef<HTMLButtonElement>(null);
  const [sizeDraft, setSizeDraft] = useState<{ width: string; height: string }>({ width: "", height: "" });

  useEffect(() => {
    if (!isSizeMenuOpen) return;
    const close = () => setSizeMenuAnchor(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [isSizeMenuOpen]);

  // Defensively defaulted the same way every other doc field with a "didn't exist on old boards"
  // story is (resolveBoardPadding, resolveBackgroundMode/resolveBoardGrid themselves) - read once
  // here rather than re-deriving inline at each of the panel's three per-mode branches below.
  const currentBackgroundMode: BoardBackgroundMode = store.doc ? resolveBackgroundMode(store.doc) : "color";
  const currentGrid = store.doc ? resolveBoardGrid(store.doc) : DEFAULT_BOARD_GRID;
  const currentGradient = store.doc ? resolveBoardGradient(store.doc) : DEFAULT_BOARD_GRADIENT;
  // "Arrange"/"Apply" are only ever meaningful across 2+ images - see handleArrange's own comment
  // for why text items don't count here.
  const arrangeableImageCount = store.doc ? store.doc.images.filter((item) => item.kind === "image").length : 0;

  // "Circle (center focus)" needs to know which image is the hero - a single selected image is a
  // deliberate choice ("make THIS one the centerpiece"), so it wins whenever exactly one image is
  // selected; layoutImagesInCircleWithCenter itself falls back to the first image otherwise.
  const singleSelectedImageId = selectedIds.size === 1 ? [...selectedIds][0] : undefined;

  const handleArrange = useCallback(
    (style: ArrangeStyle) => {
      if (!store.doc) return;
      // Text items sit outside every auto-layout (see layoutImagesIn*'s own BoardImage[] param
      // types) - forcing a text box into a uniform image-sized cell would badly distort its
      // readable dimensions, so "Arrange" only ever touches images, leaving any text exactly
      // where it was.
      const imageItems = store.doc.images.filter((item): item is BoardImage => item.kind === "image");
      if (imageItems.length < 2) return;
      const gap = resolveBoardPadding(store.doc);
      const result = ((): AutoLayoutResult => {
        switch (style) {
          case "row":
            return layoutImagesInRow(imageItems, store.doc!.canvasWidth, gap);
          case "grid":
            return layoutImagesInGrid(imageItems, gap);
          case "masonry":
            return layoutImagesInMasonry(imageItems, gap);
          case "circle":
            return layoutImagesInCircle(imageItems, gap);
          case "circleCenter":
            return layoutImagesInCircleWithCenter(imageItems, gap, singleSelectedImageId);
          case "spiral":
            return layoutImagesInSpiral(imageItems, gap);
          case "heart":
            return layoutImagesInHeart(imageItems, gap);
          case "fan":
            return layoutImagesInFan(imageItems, gap);
          case "cascade":
            return layoutImagesInCascade(imageItems, gap);
        }
      })();
      applyAutoLayout(result, imageItems);
      setArrangeStyle(style);
    },
    [store, applyAutoLayout, singleSelectedImageId]
  );

  const [exportScale, setExportScale] = useState<1 | 2 | 3>(2);
  const [exportFormat, setExportFormat] = useState<"png" | "jpg" | "webp">("png");

  const renderOffscreen = useCallback(
    (maxDimension?: number, pixelScale = 1): HTMLCanvasElement | null => {
      if (!store.doc) return null;
      const { width, height } = paddedCanvasSize(store.doc);
      const scale = maxDimension ? Math.min(1, maxDimension / Math.max(width, height)) : pixelScale;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      renderBoardToCanvas(canvas, store.doc, imageBitmaps, scale);
      return canvas;
    },
    [store.doc, imageBitmaps]
  );

  const encodeCanvasBytes = useCallback(async (canvas: HTMLCanvasElement, format: "png" | "jpg" | "webp"): Promise<Uint8Array> => {
    if (format === "png") return canvasToPngBytes(canvas);
    let target = canvas;
    if (format === "jpg") {
      // JPEG has no alpha channel — composite over white so transparent areas don't turn black.
      const flat = document.createElement("canvas");
      flat.width = canvas.width;
      flat.height = canvas.height;
      const ctx = flat.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, flat.width, flat.height);
        ctx.drawImage(canvas, 0, 0);
        target = flat;
      }
    }
    const mime = format === "jpg" ? "image/jpeg" : "image/webp";
    const blob = await new Promise<Blob | null>((resolve) => target.toBlob(resolve, mime, 0.92));
    if (!blob) throw new Error(`Failed to encode ${format.toUpperCase()} image`);
    return new Uint8Array(await blob.arrayBuffer());
  }, []);

  // "Save to library" - one of the three actions behind the toolbar's "Share" menu (see
  // shareMenuAnchor below). Always lands in briefcast_dir()/Board/, so it shows up in the sidebar's
  // Image tab immediately - the fast, no-decisions option for "I just want this in my library."
  const handleExport = useCallback(async () => {
    if (!store.doc) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const canvas = renderOffscreen(undefined, exportScale);
      if (!canvas) return;
      const bytes = await canvasToPngBytes(canvas);
      await invoke<string>("export_board_png", { boardName: store.doc.name, bytes: Array.from(bytes) });
      setCopyStatus(`Saved (${exportScale}× PNG)`);
      if (copyStatusTimerRef.current) clearTimeout(copyStatusTimerRef.current);
      copyStatusTimerRef.current = setTimeout(() => setCopyStatus(null), 1800);
    } catch (err) {
      console.error("Failed to export design:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [store.doc, renderOffscreen, exportScale]);

  // "Save As..." - supports PNG, JPG, and WebP at 1× / 2× / 3× scale.
  const handleSaveAs = useCallback(async () => {
    if (!store.doc) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const canvas = renderOffscreen(undefined, exportScale);
      if (!canvas) return;
      const bytes = await encodeCanvasBytes(canvas, exportFormat);
      const safeName = store.doc.name.trim().replace(/[^a-zA-Z0-9 _-]/g, "_") || "Design";
      const filterName = exportFormat === "png" ? "PNG Image" : exportFormat === "jpg" ? "JPEG Image" : "WebP Image";
      const destPath = await saveFileDialog({
        defaultPath: `${safeName}.${exportFormat}`,
        filters: [{ name: filterName, extensions: [exportFormat] }],
      });
      if (!destPath) return;
      await invoke("export_board_png_to_path", { destPath, bytes: Array.from(bytes) });
      setCopyStatus(`Exported ${exportScale}× ${exportFormat.toUpperCase()}`);
      if (copyStatusTimerRef.current) clearTimeout(copyStatusTimerRef.current);
      copyStatusTimerRef.current = setTimeout(() => setCopyStatus(null), 1800);
    } catch (err) {
      console.error("Failed to save design:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [store.doc, renderOffscreen, exportScale, exportFormat, encodeCanvasBytes]);

  // Same flattened-PNG render as handleExport above, just handed to the OS clipboard instead of
  // written into the library - the fast path for "show someone this board right now" (paste into
  // a chat, a doc, anywhere) without a save-then-attach round trip. Pure browser API
  // (navigator.clipboard.write + ClipboardItem, same mechanism ImageEditor.tsx's own
  // handleCopyToClipboard and ImageFolderGallery.tsx's handleCopyImage already use elsewhere in
  // this app) - no Rust command involved, since Board already has the PNG bytes in memory and
  // never needs to touch disk for this.
  const [isCopyingToClipboard, setIsCopyingToClipboard] = useState(false);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const copyStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyStatusTimerRef.current) clearTimeout(copyStatusTimerRef.current);
    },
    []
  );

  const handleSendToVideoStudio = useCallback(async () => {
    if (!store.doc) return;
    setIsExporting(true);
    setExportError(null);
    try {
      await store.flushSave();
      const canvas = renderOffscreen(undefined, Math.max(2, exportScale));
      if (!canvas) return;
      const bytes = await canvasToPngBytes(canvas);
      const savedPath = await invoke<string>("export_board_png", {
        boardName: store.doc.name,
        bytes: Array.from(bytes),
      });
      // Also refresh board thumbnail before switching studios.
      try {
        const thumb = renderOffscreen(THUMBNAIL_MAX_DIMENSION);
        if (thumb) {
          const thumbBytes = await canvasToPngBytes(thumb);
          await invoke("save_board_thumbnail", { boardId, bytes: Array.from(thumbBytes) });
        }
      } catch {
        // Non-blocking thumbnail refresh
      }
      sendImageToVideoStudio({
        path: savedPath,
        name: store.doc.name || "Design Video",
        width: store.doc.canvasWidth,
        height: store.doc.canvasHeight,
      });
    } catch (err) {
      console.error("Failed to send design to Video Studio:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  }, [store, boardId, renderOffscreen, exportScale]);

  const handleCopyToClipboard = useCallback(async () => {
    if (!store.doc) return;
    setIsCopyingToClipboard(true);
    setExportError(null);
    try {
      const canvas = renderOffscreen(undefined, exportScale);
      if (!canvas) return;
      const bytes = await canvasToPngBytes(canvas);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
      setCopyStatus(`Copied (${exportScale}×)`);
      if (copyStatusTimerRef.current) clearTimeout(copyStatusTimerRef.current);
      copyStatusTimerRef.current = setTimeout(() => setCopyStatus(null), 1800);
    } catch (err) {
      console.error("Failed to copy design to clipboard:", err);
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCopyingToClipboard(false);
    }
  }, [store.doc, renderOffscreen, exportScale]);

  const handleBack = useCallback(async () => {
    await store.flushSave();
    try {
      const thumb = renderOffscreen(THUMBNAIL_MAX_DIMENSION);
      if (thumb) {
        const bytes = await canvasToPngBytes(thumb);
        await invoke("save_board_thumbnail", { boardId, bytes: Array.from(bytes) });
      }
    } catch (err) {
      console.error("Failed to save board thumbnail:", err);
    }
    onBack();
  }, [store, renderOffscreen, boardId, onBack]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isEditableTarget(document.activeElement)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && selectedIds.size > 0) {
        e.preventDefault();
        handleDeleteSelected(selectedIds);
        return;
      }
      if (e.key === "Escape") {
        if (removingBackgroundId) {
          handleCancelRemoveBackground();
          return;
        }
        if (deglareImageId) {
          setDeglareImageId(null);
          return;
        }
        if (refineCutoutImageId) {
          setRefineCutoutImageId(null);
          return;
        }
        setSelectedIds(new Set());
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === "g" && store.doc) {
          const imgs = store.doc.images.filter((it): it is BoardImage => selectedIds.has(it.id) && it.kind === "image");
          if (imgs.length >= 1) {
            e.preventDefault();
            handleToggleDeglare(imgs[imgs.length - 1]);
            return;
          }
        }
        if (lower === "m" && store.doc) {
          const imgs = store.doc.images.filter((it): it is BoardImage => selectedIds.has(it.id) && it.kind === "image");
          if (imgs.length >= 1) {
            e.preventDefault();
            handleToggleRefineCutout(imgs[imgs.length - 1]);
            return;
          }
        }
        if (lower === "x" && refineCutoutImageId) {
          e.preventDefault();
          setRefineCutoutMode((m) => (m === "restore" ? "erase" : "restore"));
          return;
        }
        if (lower === "l" && !relightImageId && store.doc) {
          const imgs = store.doc.images.filter((it): it is BoardImage => selectedIds.has(it.id) && it.kind === "image");
          if (imgs.length >= 1) {
            e.preventDefault();
            handleOpenRelight(imgs[imgs.length - 1]);
            return;
          }
        }
        if (deglareImageId && e.key === "[") {
          e.preventDefault();
          setDeglareRadius((r) => Math.max(24, r - 12));
          return;
        }
        if (deglareImageId && e.key === "]") {
          e.preventDefault();
          setDeglareRadius((r) => Math.min(280, r + 12));
          return;
        }
        if (refineCutoutImageId && e.key === "[") {
          e.preventDefault();
          setRefineCutoutRadius((r) => Math.max(12, r - 10));
          return;
        }
        if (refineCutoutImageId && e.key === "]") {
          e.preventDefault();
          setRefineCutoutRadius((r) => Math.min(240, r + 10));
          return;
        }
      }
      if (!e.ctrlKey && !e.metaKey && e.key in NUDGE_DIRECTIONS && selectedIds.size > 0 && store.doc) {
        e.preventDefault();
        const [dirX, dirY] = NUDGE_DIRECTIONS[e.key];
        handleNudge(dirX, dirY, e.shiftKey ? NUDGE_STEP_SHIFT : NUDGE_STEP);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "z" && !e.shiftKey && store.canUndo) {
          e.preventDefault();
          store.undo();
        } else if ((key === "y" || (key === "z" && e.shiftKey)) && store.canRedo) {
          e.preventDefault();
          store.redo();
        } else if (key === "a") {
          e.preventDefault();
          // Locked items excluded - Ctrl+A is exactly the "accidentally sweep something up" case
          // locking exists to prevent (see BoardItemBase.locked's own doc comment); they're still
          // reachable individually through BoardLayerPanel.
          if (store.doc) setSelectedIds(new Set(store.doc.images.filter((img) => !img.locked && !img.hidden).map((img) => img.id)));
        } else if (key === "d" && selectedIds.size > 0) {
          // preventDefault here is load-bearing, not just tidy - Ctrl+D is the browser's own
          // "bookmark this page" shortcut, which would otherwise fire alongside the duplicate.
          e.preventDefault();
          handleDuplicateSelected(selectedIds);
        } else if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          setZoom((z) => Math.min(MAX_ZOOM, Math.round(z * 1.18 * 100) / 100));
        } else if (e.key === "-") {
          e.preventDefault();
          setZoom((z) => Math.max(MIN_ZOOM, Math.round((z / 1.18) * 100) / 100));
        } else if (e.key === "0") {
          e.preventDefault();
          handleFitToWindow();
        } else if (e.key === "1") {
          e.preventDefault();
          setZoom(1);
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectedIds, removingBackgroundId, handleCancelRemoveBackground, deglareImageId, refineCutoutImageId, relightImageId, handleToggleDeglare, handleToggleRefineCutout, handleOpenRelight, handleDeleteSelected, handleDuplicateSelected, handleNudge, handleFitToWindow, store]);

  const nameInputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="w-full h-full pb-[var(--docker-height,56px)] flex flex-col bg-neutral-100 dark:bg-neutral-950 overflow-hidden">
      {/* Slim Modern Studio Top Header Bar */}
      <header className="shrink-0 h-12 flex items-center gap-2 px-3 border-b border-neutral-200/80 dark:border-white/[0.08] bg-white dark:bg-neutral-950 z-30">
        <button type="button" onClick={handleBack} title="Back to Design Home" className={TOOLBAR_ICON_BTN}>
          <IoArrowBack size={16} />
        </button>

        <input
          ref={nameInputRef}
          value={store.doc?.name ?? ""}
          onChange={(e) => store.renameBoard(e.target.value)}
          placeholder="Untitled design"
          className="min-w-[90px] w-[170px] px-2.5 py-1 rounded-lg text-xs font-semibold bg-transparent border border-transparent hover:bg-neutral-100 dark:hover:bg-white/[0.06] focus:bg-white dark:focus:bg-neutral-900 focus:border-blue-500 outline-none text-neutral-900 dark:text-white transition-colors"
        />

        {/* Canvas Dimensions Pill */}
        <button
          ref={sizeButtonRef}
          type="button"
          title="Canvas size & social presets"
          onClick={(e) => {
            e.stopPropagation();
            if (isSizeMenuOpen) {
              setSizeMenuAnchor(null);
            } else {
              setShareMenuAnchor(null);
              setAlignMenuAnchor(null);
              setSizeDraft({ width: String(store.doc?.canvasWidth ?? ""), height: String(store.doc?.canvasHeight ?? "") });
              const rect = sizeButtonRef.current?.getBoundingClientRect();
              if (rect) setSizeMenuAnchor({ top: rect.bottom + 6, left: rect.left });
            }
          }}
          disabled={!store.doc}
          className={isSizeMenuOpen ? TOOLBAR_CHIP_ACTIVE : TOOLBAR_CHIP}
        >
          <TbAspectRatio size={13} />
          <span className="font-mono tabular-nums text-[11px]">
            {store.doc ? `${store.doc.canvasWidth}×${store.doc.canvasHeight}` : "Size"}
          </span>
          <IoChevronDown size={11} className={`transition-transform ${isSizeMenuOpen ? "rotate-180" : ""}`} />
        </button>
        {sizeMenuAnchor &&
          store.doc &&
          createPortal(
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{ position: "fixed", top: sizeMenuAnchor.top, left: sizeMenuAnchor.left }}
              className="w-64 rounded-2xl bg-white/95 dark:bg-neutral-800/95 backdrop-blur-md border border-neutral-200/80 dark:border-neutral-700/80 shadow-2xl ring-1 ring-black/5 z-[9999] p-3 max-h-[70vh] overflow-y-auto"
            >
              <div className="text-[10.5px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mb-1.5">Custom dimensions</div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={200}
                  value={sizeDraft.width}
                  onChange={(e) => setSizeDraft((d) => ({ ...d, width: e.target.value }))}
                  className="w-full min-w-0 h-8 px-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-100 text-xs tabular-nums outline-none focus:border-blue-500"
                />
                <span className="text-neutral-400 text-xs shrink-0">×</span>
                <input
                  type="number"
                  min={200}
                  value={sizeDraft.height}
                  onChange={(e) => setSizeDraft((d) => ({ ...d, height: e.target.value }))}
                  className="w-full min-w-0 h-8 px-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-100 text-xs tabular-nums outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    const w = Number(sizeDraft.width);
                    const h = Number(sizeDraft.height);
                    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) handleApplyCanvasSize(w, h);
                    setSizeMenuAnchor(null);
                  }}
                  className="shrink-0 px-2.5 h-8 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 transition-colors"
                >
                  Apply
                </button>
              </div>

              {BOARD_SIZE_PRESET_GROUPS.map((group) => (
                <div key={group} className="mt-3">
                  <div className="text-[10.5px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mb-1">{group}</div>
                  {BOARD_SIZE_PRESETS.filter((preset) => preset.group === group).map((preset) => {
                    const isCurrent = store.doc?.canvasWidth === preset.width && store.doc?.canvasHeight === preset.height;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          handleApplyCanvasSize(preset.width, preset.height);
                          setSizeMenuAnchor(null);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                          isCurrent
                            ? "bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300"
                            : "text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70"
                        }`}
                      >
                        <span className="text-xs font-medium">{preset.label}</span>
                        <span className="text-[10.5px] font-mono tabular-nums text-neutral-400 shrink-0">
                          {preset.width}×{preset.height}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>,
            document.body
          )}

        <div className="shrink-0 w-px h-5 bg-neutral-200/80 dark:bg-white/[0.08] mx-0.5" />

        {/* Undo / Redo */}
        <div className="shrink-0 inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-white/10 overflow-hidden divide-x divide-neutral-200 dark:divide-white/10">
          <button
            type="button"
            title="Undo (Ctrl+Z)"
            onClick={store.undo}
            disabled={!store.canUndo}
            className="w-8 h-full flex items-center justify-center text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-white/[0.06] hover:text-neutral-900 dark:hover:text-white transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <IoArrowUndo size={14} />
          </button>
          <button
            type="button"
            title="Redo (Ctrl+Y)"
            onClick={store.redo}
            disabled={!store.canRedo}
            className="w-8 h-full flex items-center justify-center text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-white/[0.06] hover:text-neutral-900 dark:hover:text-white transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <IoArrowRedo size={14} />
          </button>
        </div>

        {/* Contextual Align & Distribute (active whenever 2+ items are selected) */}
        {selectedIds.size >= 2 && (
          <>
            <button
              ref={alignButtonRef}
              type="button"
              title="Align or distribute selected items"
              onClick={(e) => {
                e.stopPropagation();
                if (isAlignMenuOpen) {
                  setAlignMenuAnchor(null);
                } else {
                  setShareMenuAnchor(null);
                  setSizeMenuAnchor(null);
                  const rect = alignButtonRef.current?.getBoundingClientRect();
                  if (rect) setAlignMenuAnchor({ top: rect.bottom + 6, left: rect.left });
                }
              }}
              className={isAlignMenuOpen ? TOOLBAR_CHIP_ACTIVE : TOOLBAR_CHIP}
            >
              <TbLayoutAlignLeft size={13} />
              Align ({selectedIds.size})
              <IoChevronDown size={11} className={`transition-transform ${isAlignMenuOpen ? "rotate-180" : ""}`} />
            </button>
            {alignMenuAnchor &&
              createPortal(
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{ position: "fixed", top: alignMenuAnchor.top, left: alignMenuAnchor.left }}
                  className="w-52 rounded-2xl bg-white/95 dark:bg-neutral-800/95 backdrop-blur-md border border-neutral-200/80 dark:border-neutral-700/80 shadow-2xl ring-1 ring-black/5 overflow-hidden z-[9999] py-1"
                >
                  <div className="px-3 pt-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                    Align
                  </div>
                  {ALIGN_ACTIONS.map((action) => (
                    <button
                      key={action.key}
                      type="button"
                      onClick={() => {
                        handleAlignSelected(action.key);
                        setAlignMenuAnchor(null);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                    >
                      {action.icon}
                      {action.label}
                    </button>
                  ))}
                  <div className="h-px bg-neutral-200/80 dark:bg-neutral-700/80 my-1" />
                  <div className="px-3 pt-1 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                    Distribute
                  </div>
                  {DISTRIBUTE_ACTIONS.map((action) => (
                    <button
                      key={action.key}
                      type="button"
                      disabled={selectedIds.size < 3}
                      onClick={() => {
                        handleDistributeSelected(action.key);
                        setAlignMenuAnchor(null);
                      }}
                      title={selectedIds.size < 3 ? "Select at least 3 items to distribute" : undefined}
                      className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors disabled:opacity-40 disabled:pointer-events-none"
                    >
                      {action.icon}
                      {action.label}
                    </button>
                  ))}
                </div>,
                document.body
              )}
          </>
        )}

        <div className="flex-1" />

        {/* Always-visible Quick Zoom Controls (also supports 2-finger pinch & Ctrl+Wheel) */}
        <div
          className="shrink-0 inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-white/10 bg-white dark:bg-neutral-900 overflow-hidden divide-x divide-neutral-200 dark:divide-white/10"
          title="Zoom canvas (Pinch with 2 fingers, Ctrl+Scroll, or Ctrl + / - / 0)"
        >
          <button
            type="button"
            title="Zoom out (Ctrl+-)"
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z / 1.18) * 100) / 100))}
            className="w-7 h-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <IoRemove size={13} />
          </button>
          <button
            type="button"
            title="Click to Fit to screen (Ctrl+0)"
            onClick={handleFitToWindow}
            disabled={!store.doc}
            className="px-2 h-full text-[11px] font-mono tabular-nums font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors min-w-[46px] text-center"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            title="Zoom in (Ctrl++)"
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round(z * 1.18 * 100) / 100))}
            className="w-7 h-full flex items-center justify-center text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            <IoAdd size={13} />
          </button>
          <button
            type="button"
            title="Fit board to view (Ctrl+0)"
            onClick={handleFitToWindow}
            disabled={!store.doc}
            className="px-2 h-full text-[11px] font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors"
          >
            Fit
          </button>
        </div>

        {/* Quick Inspector Toggle */}
        <button
          type="button"
          title={showInspector ? "Hide Properties Inspector" : "Show Properties Inspector"}
          onClick={() => setShowInspector((v) => !v)}
          className={showInspector ? TOOLBAR_CHIP_ACTIVE : TOOLBAR_CHIP}
        >
          <IoOptionsOutline size={14} />
          Inspector
        </button>

        {/* Primary Share / Export CTA */}
        <button
          ref={shareButtonRef}
          type="button"
          title="Export or copy this design (1× / 2× / 3× Retina)"
          onClick={(e) => {
            e.stopPropagation();
            if (isShareMenuOpen) {
              setShareMenuAnchor(null);
            } else {
              setAlignMenuAnchor(null);
              setSizeMenuAnchor(null);
              const rect = shareButtonRef.current?.getBoundingClientRect();
              if (rect) setShareMenuAnchor({ top: rect.bottom + 6, left: rect.right - 240 });
            }
          }}
          disabled={!store.doc || store.doc.images.length === 0}
          className="shrink-0 flex items-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold tracking-tight bg-gradient-to-b from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white shadow-sm shadow-blue-600/25 transition-all disabled:opacity-45 disabled:shadow-none whitespace-nowrap"
        >
          <IoShareOutline size={15} />
          {isExporting ? "Saving…" : isCopyingToClipboard ? "Copying…" : "Share / Export"}
          <IoChevronDown size={11} className={`transition-transform ${isShareMenuOpen ? "rotate-180" : ""}`} />
        </button>
        {shareMenuAnchor &&
          createPortal(
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{ position: "fixed", top: shareMenuAnchor.top, left: Math.max(12, shareMenuAnchor.left - 16) }}
              className="w-64 rounded-2xl bg-white/95 dark:bg-neutral-800/95 backdrop-blur-md border border-neutral-200/80 dark:border-neutral-700/80 shadow-2xl ring-1 ring-black/5 overflow-hidden z-[9999] py-1.5"
            >
              <div className="px-3 py-2 border-b border-black/[0.06] dark:border-white/[0.08] flex flex-col gap-2 mb-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">Resolution</span>
                  <div className="inline-flex rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
                    {([1, 2, 3] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setExportScale(s)}
                        className={`px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                          exportScale === s
                            ? "bg-blue-600 text-white"
                            : "text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                        }`}
                      >
                        {s}×
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">Format</span>
                  <div className="inline-flex rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
                    {(["png", "jpg", "webp"] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setExportFormat(fmt)}
                        className={`px-2 py-0.5 text-[11px] font-semibold uppercase transition-colors ${
                          exportFormat === fmt
                            ? "bg-blue-600 text-white"
                            : "text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                        }`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShareMenuAnchor(null);
                  void handleCopyToClipboard();
                }}
                className="w-full flex items-start gap-2.5 px-3 py-2 text-left text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
              >
                <IoCopyOutline size={16} className="shrink-0 mt-0.5 text-neutral-400" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">Copy to clipboard ({exportScale}×)</span>
                  <span className="block text-[11px] text-neutral-400">Paste directly into chat, docs, or socials</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShareMenuAnchor(null);
                  void handleExport();
                }}
                className="w-full flex items-start gap-2.5 px-3 py-2 text-left text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
              >
                <IoCloudDownloadOutline size={16} className="shrink-0 mt-0.5 text-neutral-400" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">Save to library ({exportScale}× PNG)</span>
                  <span className="block text-[11px] text-neutral-400">Saves into your Briefcast Design folder</span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShareMenuAnchor(null);
                  void handleSaveAs();
                }}
                className="w-full flex items-start gap-2.5 px-3 py-2 text-left text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
              >
                <IoSaveOutline size={16} className="shrink-0 mt-0.5 text-neutral-400" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">Save As {exportFormat.toUpperCase()} ({exportScale}×)…</span>
                  <span className="block text-[11px] text-neutral-400">Choose destination folder on disk</span>
                </span>
              </button>
              <div className="my-1 border-t border-black/[0.06] dark:border-white/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  setShareMenuAnchor(null);
                  void handleSendToVideoStudio();
                }}
                className="w-full flex items-start gap-2.5 px-3 py-2 text-left text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 transition-colors"
              >
                <IoFilmOutline size={16} className="shrink-0 mt-0.5 text-blue-500" />
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">Send to Video Studio</span>
                  <span className="block text-[11px] text-neutral-400">Animate this design in a Video Project</span>
                </span>
              </button>
            </div>,
            document.body
          )}
      </header>

      {/* Main 3-Column Modern Design Studio Workspace */}
      <div className="relative flex-1 min-h-0 flex overflow-hidden">
        {/* Left Canva/Figma Creative Studio Rail & Drawer */}
        <BoardStudioSidebar
          doc={store.doc}
          boardId={boardId}
          briefcastDir={briefcastDir}
          activeTab={studioTab}
          onSelectTab={setStudioTab}
          onApplyStarterTemplate={handleApplyStarterTemplate}
          onAddText={handleAddText}
          onAddTextPreset={handleAddTextPreset}
          shapePresets={SHAPE_ADD_PRESETS}
          shapeGroups={SHAPE_ADD_GROUPS}
          onAddShape={handleAddShape}
          onAddQuickFrame={handleAddQuickFrame}
          onAddBlur={handleAddBlur}
          onAddImages={() => void handleAddImages()}
          isImporting={isImporting}
          arrangeStyles={ARRANGE_STYLES}
          activeArrangeStyle={arrangeStyle}
          arrangeableImageCount={arrangeableImageCount}
          onArrange={(key) => handleArrange(key as ArrangeStyle)}
          backgroundMode={currentBackgroundMode}
          currentGrid={currentGrid}
          currentGradient={currentGradient}
          isImportingBackground={isImportingBackground}
          onApplyBackdropPreset={handleApplyBackdropPreset}
          onSetBackgroundMode={store.setBackgroundMode}
          onSetBackgroundColor={store.setBackgroundColor}
          onSetBackgroundGrid={store.setBackgroundGrid}
          onSetBackgroundGradient={store.setBackgroundGradient}
          onChooseBackgroundImage={() => void handleChooseBackgroundImage()}
          onRemoveBackgroundImage={() => store.setBackgroundImage(null)}
          onApplyBrandKit={handleApplyBrandKit}
          onInsertBrandLogo={(logoPath) => void importAndPlaceImages([logoPath])}
          selectedIds={selectedIds}
          onSelectLayers={setSelectedIds}
          onStepReorder={handleStepReorder}
          onReorderLayer={handleReorderLayer}
          onToggleLock={handleToggleLock}
          onToggleHidden={handleToggleHidden}
        />

        {/* Center Architectural Studio Canvas Viewport + Bottom Status Bar */}
        <div className="relative flex-1 min-w-0 flex flex-col overflow-hidden">
          {exportError && (
            <div className="shrink-0 mx-auto mt-2 px-3 py-1.5 rounded-lg bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-xs">
              Failed to export: {exportError}
            </div>
          )}
          {importWarning && (
            <div className="shrink-0 mx-auto mt-2 px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 text-xs">
              {importWarning}
            </div>
          )}
          {copyStatus && (
            <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-neutral-900/92 dark:bg-white/95 text-white dark:text-neutral-900 text-xs font-semibold shadow-lg">
              <IoCheckmarkCircle size={14} className="text-emerald-400 dark:text-emerald-600" />
              {copyStatus}
            </div>
          )}

          {refineCutoutImageId && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-[#16181c]/95 text-white border border-white/12 shadow-2xl backdrop-blur-md whitespace-nowrap">
              <div className="flex items-center p-0.5 rounded-lg bg-white/8 border border-white/10">
                <button
                  type="button"
                  onClick={() => setRefineCutoutMode("restore")}
                  title="Restore subject pixels from original photo (Shortcut: X)"
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    refineCutoutMode === "restore" ? "bg-emerald-600 text-white shadow-xs" : "text-white/70 hover:text-white"
                  }`}
                >
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => setRefineCutoutMode("erase")}
                  title="Erase leftover background pixels (Shortcut: X)"
                  className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                    refineCutoutMode === "erase" ? "bg-red-600 text-white shadow-xs" : "text-white/70 hover:text-white"
                  }`}
                >
                  Erase
                </button>
              </div>
              {isApplyingRefine && (
                <span className="w-3.5 h-3.5 border-2 border-white/25 border-t-emerald-400 rounded-full animate-spin shrink-0" />
              )}
              <label className="flex items-center gap-1.5 text-[11px] text-white/80">
                <span>Size</span>
                <input
                  type="range"
                  min={12}
                  max={240}
                  step={4}
                  value={refineCutoutRadius}
                  onChange={(e) => setRefineCutoutRadius(Number(e.target.value))}
                  className="w-20 h-1 accent-emerald-500"
                />
                <span className="w-7 tabular-nums text-right">{refineCutoutRadius}</span>
              </label>
              <button
                type="button"
                onClick={() => setRefineCutoutEdgeSnap((v) => !v)}
                title="Smart Edge Snap hugs clothing & hair borders automatically"
                className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                  refineCutoutEdgeSnap
                    ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200"
                    : "bg-white/5 border-white/10 text-white/65 hover:text-white"
                }`}
              >
                Smart Edge
              </button>
              <button
                type="button"
                onPointerDown={() => setComparingOriginal(true)}
                onPointerUp={() => setComparingOriginal(false)}
                onPointerLeave={() => setComparingOriginal(false)}
                onPointerCancel={() => setComparingOriginal(false)}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-white/10 hover:bg-white/20 text-white/90 transition-colors"
              >
                <IoEyeOutline size={13} />
                <span>Original</span>
              </button>
              <button
                type="button"
                onClick={() => setRefineCutoutImageId(null)}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors"
              >
                Done
              </button>
            </div>
          )}

          {deglareImageId && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 px-3.5 py-2 rounded-xl bg-neutral-900/94 dark:bg-neutral-800/96 text-white border border-white/15 shadow-2xl backdrop-blur-md whitespace-nowrap">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-300 shrink-0">
                {isApplyingDeglare ? (
                  <span className="w-3.5 h-3.5 border-2 border-blue-400/30 border-t-blue-300 rounded-full animate-spin" />
                ) : (
                  <IoBrushOutline size={14} />
                )}
                <span>{isApplyingDeglare ? "Cleaning…" : "Light-Ray Brush"}</span>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-white/80">
                <span>Size</span>
                <input
                  type="range"
                  min={24}
                  max={280}
                  step={4}
                  value={deglareRadius}
                  onChange={(e) => setDeglareRadius(Number(e.target.value))}
                  className="w-20 accent-blue-500"
                />
                <span className="w-8 tabular-nums text-right">{deglareRadius}</span>
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-white/80">
                <span>Power</span>
                <input
                  type="range"
                  min={25}
                  max={100}
                  step={5}
                  value={Math.round(deglareStrength * 100)}
                  onChange={(e) => setDeglareStrength(Number(e.target.value) / 100)}
                  className="w-16 accent-blue-500"
                />
                <span className="w-8 tabular-nums text-right">{Math.round(deglareStrength * 100)}%</span>
              </label>
              <button
                type="button"
                onPointerDown={() => setComparingOriginal(true)}
                onPointerUp={() => setComparingOriginal(false)}
                onPointerLeave={() => setComparingOriginal(false)}
                onPointerCancel={() => setComparingOriginal(false)}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-white/10 hover:bg-white/20 text-white/90 transition-colors"
              >
                <IoEyeOutline size={13} />
                <span>Compare</span>
              </button>
              <button
                type="button"
                onClick={() => setDeglareImageId(null)}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors"
              >
                Done
              </button>
            </div>
          )}

          <div
            ref={containerRef}
            style={{
              backgroundImage: "radial-gradient(rgba(100,116,139,0.22) 1px, transparent 1px)",
              backgroundSize: "20px 20px",
            }}
            className={`relative flex-1 min-w-0 overflow-auto touch-pan-x touch-pan-y grid place-items-center py-16 px-12 transition-colors bg-[#f1f3f7] dark:bg-[#0d1017] ${
              isDragOverCanvas && draggedLibraryImagePaths.length > 0 ? "ring-2 ring-inset ring-blue-500/60" : ""
            }`}
            onPointerDown={(e) => {
              if (
                e.target === e.currentTarget &&
                e.button === 0 &&
                !e.shiftKey &&
                !deglareImageId &&
                !refineCutoutImageId &&
                !pinchStateRef.current &&
                selectedIds.size > 0
              ) {
                setSelectedIds(new Set());
              }
            }}
            onDragOver={(e) => {
              if (draggedLibraryImagePaths.length === 0) return;
              e.preventDefault();
              if (!isDragOverCanvas) setIsDragOverCanvas(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
              setIsDragOverCanvas(false);
            }}
            onDrop={(e) => {
              if (draggedLibraryImagePaths.length === 0) return;
              e.preventDefault();
              setIsDragOverCanvas(false);
              void importAndPlaceImages(draggedLibraryImagePaths);
            }}
          >
            {isDragOverCanvas && draggedLibraryImagePaths.length > 0 && (
              <div className="absolute inset-4 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-500/10 backdrop-blur-[2px] pointer-events-none">
                <span className="px-4 py-2 rounded-full bg-blue-600 text-white text-sm font-semibold shadow-lg">
                  Drop to add {draggedLibraryImagePaths.length} image{draggedLibraryImagePaths.length === 1 ? "" : "s"}
                </span>
              </div>
            )}

            {store.doc ? (
              <div className="relative flex flex-col items-center">
                <BoardCanvas
                  doc={store.doc}
                  zoom={zoom}
                  removingBackgroundId={removingBackgroundId}
                  onCancelRemoveBackground={handleCancelRemoveBackground}
                  imageBitmaps={imageBitmaps}
                  selectedIds={selectedIds}
                  onSelect={setSelectedIds}
                  onEditImage={store.editImage}
                  onBatchEditImages={store.batchEditImages}
                  onReplaceImage={(image) => void handleReplaceImage(image)}
                  onFitImageToCanvas={handleFitImageToCanvas}
                  onRemoveBackground={(image) => void handleRemoveImageBackground(image)}
                  onDownloadImage={(image) => void handleDownloadImage(image)}
                  onAutoRestoreImage={handleAutoRestoreImage}
                  onSunGlarePresetImage={handleSunGlarePresetImage}
                  onToggleDeglare={handleToggleDeglare}
                  onToggleRefineCutout={handleToggleRefineCutout}
                  onOpenRelight={handleOpenRelight}
                  deglareImageId={deglareImageId}
                  deglareRadius={deglareRadius}
                  deglareStrength={deglareStrength}
                  onCommitDeglareStroke={(image, pts, radius, strength) => void handleCommitDeglareStroke(image, pts, radius, strength)}
                  refineCutoutImageId={refineCutoutImageId}
                  refineCutoutMode={refineCutoutMode}
                  refineCutoutRadius={refineCutoutRadius}
                  onCommitRefineCutoutStroke={(image, pts, radius) => void handleCommitRefineCutoutStroke(image, pts, radius)}
                  comparingOriginal={comparingOriginal}
                  onBringToFront={handleBringToFront}
                  onSendToBack={handleSendToBack}
                  onDuplicateItem={(item) => handleDuplicateSelected(new Set([item.id]))}
                  onDeleteItem={(item) => handleDeleteSelected(new Set([item.id]))}
                  onQuickLabelShape={handleQuickLabelShape}
                  autoEditTextId={autoEditTextId}
                  onConsumedAutoEdit={() => setAutoEditTextId(null)}
                />

                {/* Subtle Empty-Canvas Quick Start Card */}
                {store.doc.images.length === 0 && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="pointer-events-auto flex flex-col items-center gap-3 px-6 py-5 rounded-2xl bg-white/92 dark:bg-neutral-900/92 backdrop-blur-md border border-neutral-200/80 dark:border-white/10 shadow-xl max-w-md text-center">
                      <div className="w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                        <IoSparklesOutline size={20} />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-neutral-900 dark:text-white">Start building your design</p>
                        <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
                          Paste a screenshot with Ctrl+V, pick a template on the left, or drop your first element.
                        </p>
                      </div>
                      <div className="flex items-center flex-wrap justify-center gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => void handleAddImages()}
                          className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1 shadow-xs transition-colors"
                        >
                          <IoAdd size={14} /> Upload Image
                        </button>
                        <button
                          type="button"
                          onClick={handleAddText}
                          className="h-8 px-3 rounded-lg border border-neutral-200 dark:border-white/15 bg-white dark:bg-neutral-800 hover:border-blue-400 text-xs font-medium text-neutral-700 dark:text-neutral-200 flex items-center gap-1 transition-colors"
                        >
                          <IoText size={13} /> Add Text
                        </button>
                        <button
                          type="button"
                          onClick={() => setStudioTab("templates")}
                          className="h-8 px-3 rounded-lg border border-neutral-200 dark:border-white/15 bg-white dark:bg-neutral-800 hover:border-blue-400 text-xs font-medium text-neutral-700 dark:text-neutral-200 flex items-center gap-1 transition-colors"
                        >
                          <IoSparklesOutline size={13} /> Templates
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            ) : store.loadError ? (
              <span className="text-red-500 dark:text-red-400 text-sm">Failed to load design: {store.loadError}</span>
            ) : (
              <span className="text-neutral-400 dark:text-neutral-500 text-sm italic">Loading design…</span>
            )}
          </div>

          {/* Sleek Bottom Studio Status & Zoom Bar */}
          <footer className="shrink-0 h-9 px-3.5 flex items-center justify-between gap-3 border-t border-neutral-200/80 dark:border-white/[0.08] bg-white/95 dark:bg-neutral-950 text-[11px] text-neutral-500 dark:text-neutral-400 select-none">
            <div className="flex items-center gap-3 min-w-0">
              {store.doc && (
                <>
                  <span className="font-mono tabular-nums text-neutral-600 dark:text-neutral-300">
                    {store.doc.canvasWidth} × {store.doc.canvasHeight} px
                  </span>
                  <span className="w-px h-3.5 bg-neutral-200 dark:bg-white/10" />
                  <button
                    type="button"
                    onClick={() => setStudioTab((t) => (t === "layers" ? null : "layers"))}
                    className="flex items-center gap-1 hover:text-neutral-900 dark:hover:text-white transition-colors"
                  >
                    <IoLayersOutline size={12} />
                    <span>
                      {store.doc.images.length} {store.doc.images.length === 1 ? "layer" : "layers"}
                    </span>
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <label className="hidden sm:flex items-center gap-1 text-[11px] text-neutral-500 dark:text-neutral-400" title="Board mat / frame padding">
                <span>Padding</span>
                <input
                  type="number"
                  min={0}
                  max={400}
                  value={store.doc?.padding ?? 0}
                  onChange={(e) => store.setPadding(Number(e.target.value))}
                  disabled={!store.doc}
                  className="w-11 h-6 px-1.5 rounded-md border border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-neutral-900 text-neutral-800 dark:text-neutral-100 text-[11px] tabular-nums outline-none focus:border-blue-500"
                />
              </label>
              {arrangeableImageCount >= 2 && (
                <button
                  type="button"
                  title={`Re-apply "${ARRANGE_STYLES.find((s) => s.key === arrangeStyle)?.label}" with current padding`}
                  onClick={() => handleArrange(arrangeStyle)}
                  className="hidden sm:inline-flex h-6 px-2 items-center rounded-md text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10"
                >
                  Apply gap
                </button>
              )}

              <div className="w-px h-3.5 bg-neutral-200 dark:bg-white/10 hidden sm:block" />

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  title="Zoom out"
                  onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - 0.1) * 100) / 100))}
                  className="w-6 h-6 rounded-md flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] text-neutral-600 dark:text-neutral-300"
                >
                  <IoRemove size={12} />
                </button>
                <input
                  type="range"
                  min={Math.round(MIN_ZOOM * 100)}
                  max={Math.round(MAX_ZOOM * 100)}
                  value={Math.round(zoom * 100)}
                  onChange={(e) => setZoom(Math.round(Number(e.target.value)) / 100)}
                  className="w-20 accent-blue-600 hidden md:block"
                  title="Zoom level"
                />
                <span className="w-9 text-center font-mono tabular-nums text-[11px] text-neutral-700 dark:text-neutral-200">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  title="Zoom in"
                  onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + 0.1) * 100) / 100))}
                  className="w-6 h-6 rounded-md flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] text-neutral-600 dark:text-neutral-300"
                >
                  <IoAdd size={12} />
                </button>
                <button
                  type="button"
                  title="Fit canvas to viewport"
                  onClick={handleFitToWindow}
                  disabled={!store.doc}
                  className="h-6 px-2 rounded-md text-[11px] font-medium hover:bg-neutral-100 dark:hover:bg-white/[0.08] text-neutral-600 dark:text-neutral-300 flex items-center gap-1"
                >
                  <IoExpandOutline size={12} /> Fit
                </button>
              </div>
            </div>
          </footer>
        </div>

        {/* Docked Right Studio Properties Inspector */}
        {showInspector && store.doc && (
          <aside className="w-[288px] shrink-0 h-full border-l border-neutral-200/80 dark:border-white/[0.08] bg-white dark:bg-neutral-900 overflow-hidden z-20">
            {selectedImages.length > 0 ? (
              <BoardStylePanel
                docked
                items={selectedImages}
                onChange={handleStyleChange}
                onDelete={handleDeleteSelected}
                onDuplicate={handleDuplicateSelected}
                onBringToFront={handleBringToFront}
                onSendToBack={handleSendToBack}
                onApplyStyleToAllImages={handleApplyImageStyleToAll}
                onApplyStyleToAllTexts={handleApplyTextStyleToAll}
                onApplyStyleToAllBlurs={handleApplyBlurStyleToAll}
                onApplyStyleToAllShapes={handleApplyShapeStyleToAll}
                boardImageCount={store.doc.images.filter((item) => item.kind === "image").length}
                boardTextCount={store.doc.images.filter((item) => item.kind === "text").length}
                boardBlurCount={store.doc.images.filter((item) => item.kind === "blur").length}
                boardShapeCount={store.doc.images.filter((item) => item.kind === "shape").length}
                onReplaceImage={(image) => void handleReplaceImage(image)}
                isReplacingImage={isReplacingImage}
                onRemoveBackground={(image) => void handleRemoveImageBackground(image)}
                onCancelRemoveBackground={handleCancelRemoveBackground}
                isRemovingBackground={isRemovingBackground}
                onDownloadImage={(image) => void handleDownloadImage(image)}
                isDownloadingImage={isDownloadingImage}
                onNudge={handleNudge}
                onFitImageToCanvas={handleFitImageToCanvas}
                onAutoRestoreImage={handleAutoRestoreImage}
                onSunGlarePresetImage={handleSunGlarePresetImage}
                onToggleDeglare={handleToggleDeglare}
                onToggleRefineCutout={handleToggleRefineCutout}
                onOpenRelight={handleOpenRelight}
                deglareImageId={deglareImageId}
                deglareRadius={deglareRadius}
                onDeglareRadiusChange={setDeglareRadius}
                deglareStrength={deglareStrength}
                onDeglareStrengthChange={setDeglareStrength}
                refineCutoutImageId={refineCutoutImageId}
                refineCutoutMode={refineCutoutMode}
                onRefineCutoutModeChange={setRefineCutoutMode}
                refineCutoutRadius={refineCutoutRadius}
                onRefineCutoutRadiusChange={setRefineCutoutRadius}
                refineCutoutEdgeSnap={refineCutoutEdgeSnap}
                onRefineCutoutEdgeSnapChange={setRefineCutoutEdgeSnap}
                comparingOriginal={comparingOriginal}
                onComparingOriginalChange={setComparingOriginal}
              />
            ) : (
              <BoardCanvasInspector
                doc={store.doc}
                boardId={boardId}
                briefcastDir={briefcastDir}
                backgroundMode={currentBackgroundMode}
                backgroundModeMeta={BACKGROUND_MODE_META}
                currentGrid={currentGrid}
                currentGradient={currentGradient}
                isImportingBackground={isImportingBackground}
                onSetBackgroundMode={store.setBackgroundMode}
                onSetBackgroundColor={store.setBackgroundColor}
                onSetBackgroundGrid={store.setBackgroundGrid}
                onSetBackgroundGradient={store.setBackgroundGradient}
                onChooseBackgroundImage={() => void handleChooseBackgroundImage()}
                onRemoveBackgroundImage={() => store.setBackgroundImage(null)}
                onApplyBackdropPreset={handleApplyBackdropPreset}
                onApplyCanvasSize={handleApplyCanvasSize}
                onSetPadding={store.setPadding}
                onApplyBrandKit={handleApplyBrandKit}
                onInsertLogo={(logoPath) => void importAndPlaceImages([logoPath])}
              />
            )}
          </aside>
        )}
      </div>

      {relightImageId && store.doc && (() => {
        const relightTarget = store.doc.images.find((it): it is BoardImage => it.id === relightImageId && it.kind === "image");
        const relightBmp = relightTarget ? imageBitmaps.get(relightTarget.assetFileName) : undefined;
        if (!relightTarget || !relightBmp) return null;
        return (
          <BoardRelightModal
            sourceImage={relightBmp}
            sourceAssetPath={briefcastDir ? boardAssetPath(briefcastDir, boardId, relightTarget.assetFileName) : null}
            onCancel={() => setRelightImageId(null)}
            onApply={(relitCanvas, hasAlpha) => handleApplyRelight(relightTarget, relitCanvas, hasAlpha)}
          />
        );
      })()}
    </div>
  );
});

BoardEditor.displayName = "BoardEditor";

export default BoardEditor;
