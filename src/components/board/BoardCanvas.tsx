// components/board/BoardCanvas.tsx
//
// The Board feature's interactive <canvas>: renders the composed layout (via
// boardHandlers.ts's renderBoardToCanvas) and handles pointer-driven select/move/resize/rotate.
// The canvas's own pixel buffer always stays at doc.canvasWidth/canvasHeight (renderBoardToCanvas
// draws at scale 1) so it's crisp at any zoom - only its CSS size is scaled by the `zoom` prop
// (BoardEditor owns that state, including fit-to-window). All the pointer/hit-test math below
// works in canvas-buffer space throughout; only pointerToCanvasSpace's canvas.width/rect.width
// ratio needs to know a CSS/buffer size mismatch can exist.
//
// Live drag/resize/rotate updates are staged locally (liveImages) and only committed to the store
// as a single edit/batch-edit on pointer release - a "stage locally, commit once" discipline that
// keeps a whole drag gesture to exactly one undo step.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoAdd,
  IoBrushOutline,
  IoBulbOutline,
  IoCopyOutline,
  IoDownloadOutline,
  IoExpandOutline,
  IoRemove,
  IoSparklesOutline,
  IoSunnyOutline,
  IoSwapHorizontalOutline,
  IoText,
  IoTrashOutline,
} from "react-icons/io5";
import { TbBlur, TbEraser, TbGridDots, TbScissors, TbStackBack, TbStackFront } from "react-icons/tb";
import { BoardBlur, BoardDocument, BoardImage, BoardItem, BoardShape, BoardText } from "../../utils/boardTypes";
import type { CutoutRefineMode } from "../../handlers/cutoutRefineHandlers";
import ColorInput from "../common/ColorInput";
import {
  applyGroupResize,
  applyGroupRotate,
  applyMove,
  applyResize,
  applyRotate,
  GroupBounds,
  groupBoundingBox,
  growTextItemToFitContent,
  hitTestBoardItem,
  paddedCanvasSize,
  renderBoardToCanvas,
  ResizeCorner,
  resizeHandlePoints,
  rotateHandlePoint,
} from "../../handlers/boardHandlers";
import { preloadBoardFonts } from "../../utils/boardFonts";
import useCanvasRestoreTick from "../../hooks/useCanvasRestoreTick";

// All three below are CSS-pixel sizes, not canvas-buffer ones - the buffer stays at
// doc.canvasWidth/canvasHeight regardless of zoom (see this file's own top comment), so a fixed
// buffer-space radius would shrink to almost nothing on screen at a low zoom (a corner handle that
// reads fine at 100% all but disappears at the 27% this got reported at) and balloon at a high one.
// Every use of these below divides by `zoom` to convert back into buffer space, so the actual
// on-screen size - both what's drawn and what's clickable - stays constant no matter the zoom
// level. Bumped from the previous 10/5px buffer-space values (which were already the effective
// on-screen size at 100% zoom) to comfortably-sized targets in their own right, not just
// zoom-corrected versions of numbers that were already on the small side.
const HANDLE_HIT_RADIUS = 14;
const HANDLE_DRAW_RADIUS = 7;
const ROTATE_HANDLE_OFFSET = 32;
// How close (CSS px, divided by zoom at its one use site below, same convention as the three
// constants above) a dragged item's edge/center has to come to another item's edge/center - or the
// canvas's own edges/center - before handlePointerMove's "move" branch snaps it flush and shows a
// guide line. Deliberately smaller than HANDLE_HIT_RADIUS - a hit-test radius wants to be forgiving
// about where you click, but a snap threshold that's too generous makes items feel like they're
// fighting the pointer instead of just landing where you put them.
const SNAP_THRESHOLD = 6;

type DragMode = "move" | "resize" | "rotate";

interface DragState {
  mode: DragMode;
  ids: Set<string>;
  corner?: ResizeCorner;
  startX: number;
  startY: number;
  startImages: BoardItem[]; // full doc.images snapshot at drag start
  // Set ONLY when this resize/rotate started on the multi-selection's own GROUP bounding-box
  // handles (ids.size > 1) rather than a single item's own handles - see handlePointerDown's
  // group-vs-single branch. handlePointerMove checks these to know which transform to apply.
  groupBounds?: GroupBounds; // resize: the bbox as it was at drag start
  groupAnchor?: { x: number; y: number }; // resize: the bbox corner OPPOSITE the one being dragged
  groupCenter?: { x: number; y: number }; // rotate: bbox center to orbit every item around
  startAngle?: number; // rotate: pointer's angle relative to groupCenter when the drag began
}

interface BoardCanvasProps {
  doc: BoardDocument;
  // CSS-only display scale - the canvas's own pixel buffer always stays at doc.canvasWidth/Height
  // (renderBoardToCanvas keeps drawing at scale 1 into it) for crisp rendering; only style width/
  // height shrink or grow to fit the viewport. pointerToCanvasSpace's canvas.width/rect.width ratio
  // already generically handles the CSS/buffer size mismatch this introduces, so no other pointer
  // math below needs to know zoom exists.
  zoom: number;
  removingBackgroundId?: string | null;
  onCancelRemoveBackground?: () => void;
  imageBitmaps: Map<string, HTMLImageElement>;
  selectedIds: Set<string>;
  onSelect: (ids: Set<string>) => void;
  onEditImage: (before: BoardItem, after: BoardItem) => void;
  onBatchEditImages: (before: BoardItem[], after: BoardItem[]) => void;
  // Right-click menu on a single item tile (see the contextMenu state below) - "Replace image"
  // only ever offered for an image (text has no source photo to swap); the rest apply to either
  // kind. All five are the exact same actions BoardStylePanel's own buttons already call; this is
  // just a faster, no-side-panel-required path to them, and also what stops WebView2's native
  // "Save image as / Copy image / Inspect" context menu from appearing over board tiles at all.
  onReplaceImage: (image: BoardImage) => void;
  onFitImageToCanvas?: (image: BoardImage, mode: "fit" | "fill") => void;
  onRemoveBackground?: (image: BoardImage) => void;
  onDownloadImage?: (image: BoardImage) => void;
  onAutoRestoreImage?: (image: BoardImage) => void;
  onSunGlarePresetImage?: (image: BoardImage) => void;
  onToggleDeglare?: (image: BoardImage) => void;
  onToggleRefineCutout?: (image: BoardImage) => void;
  onOpenRelight?: (image: BoardImage) => void;
  deglareImageId?: string | null;
  deglareRadius?: number;
  deglareStrength?: number;
  onCommitDeglareStroke?: (image: BoardImage, points: { x: number; y: number }[], radius: number, strength: number) => void;
  refineCutoutImageId?: string | null;
  refineCutoutMode?: CutoutRefineMode;
  refineCutoutRadius?: number;
  onCommitRefineCutoutStroke?: (image: BoardImage, points: { x: number; y: number }[], radius: number) => void;
  comparingOriginal?: boolean;
  onBringToFront: (ids: Set<string>) => void;
  onSendToBack: (ids: Set<string>) => void;
  onDuplicateItem: (item: BoardItem) => void;
  onDeleteItem: (item: BoardItem) => void;
  onQuickLabelShape?: (shape: BoardShape) => void;
  autoEditTextId?: string | null;
  onConsumedAutoEdit?: () => void;
}

const BoardCanvas: React.FC<BoardCanvasProps> = ({
  doc,
  zoom,
  removingBackgroundId,
  onCancelRemoveBackground,
  imageBitmaps,
  selectedIds,
  onSelect,
  onEditImage,
  onBatchEditImages,
  onReplaceImage,
  onFitImageToCanvas,
  onRemoveBackground,
  onDownloadImage,
  onAutoRestoreImage,
  onSunGlarePresetImage,
  onToggleDeglare,
  onToggleRefineCutout,
  onOpenRelight,
  deglareImageId = null,
  deglareRadius = 85,
  deglareStrength = 0.85,
  onCommitDeglareStroke,
  refineCutoutImageId = null,
  refineCutoutMode = "restore",
  refineCutoutRadius = 64,
  onCommitRefineCutoutStroke,
  comparingOriginal = false,
  onBringToFront,
  onSendToBack,
  onDuplicateItem,
  onDeleteItem,
  onQuickLabelShape,
  autoEditTextId,
  onConsumedAutoEdit,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);
  const [liveImages, setLiveImages] = useState<BoardItem[] | null>(null);
  const dragRef = useRef<DragState | null>(null);
  // Tracks active touch pointer IDs so a 2-finger pinch-to-zoom gesture immediately cancels any
  // accidental single-finger image drag, marquee, or brush stroke.
  const activeTouchPointersRef = useRef<Set<number>>(new Set());
  const pinchAbortedGestureRef = useRef<boolean>(false);
  const [contextMenu, setContextMenu] = useState<{ item: BoardItem; x: number; y: number } | null>(null);
  const [clampedMenuPos, setClampedMenuPos] = useState<{ left: number; top: number } | null>(null);
  // Zero-re-render DOM refs for 120fps light-ray brushing (never triggers React state on pointermove)
  const deglareStrokeRef = useRef<{ x: number; y: number }[] | null>(null);
  const deglareSvgPtsRef = useRef<string>("");
  const deglareFillLineRef = useRef<SVGPolylineElement>(null);
  const deglareDashLineRef = useRef<SVGPolylineElement>(null);
  const brushCursorRef = useRef<HTMLDivElement>(null);

  const clearDeglarePreviewDom = useCallback(() => {
    deglareSvgPtsRef.current = "";
    deglareFillLineRef.current?.setAttribute("points", "");
    deglareDashLineRef.current?.setAttribute("points", "");
  }, []);

  const updateBrushCursorDom = useCallback((docX: number, docY: number, pad: number, z: number, radius: number) => {
    const el = brushCursorRef.current;
    if (!el) return;
    const d = Math.max(10, radius * 2 * z);
    const left = (pad + docX) * z - d / 2;
    const top = (pad + docY) * z - d / 2;
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    el.style.opacity = "1";
  }, []);

  useEffect(() => {
    if (!deglareImageId && !refineCutoutImageId) {
      deglareStrokeRef.current = null;
      clearDeglarePreviewDom();
      if (brushCursorRef.current) brushCursorRef.current.style.opacity = "0";
    }
  }, [deglareImageId, refineCutoutImageId, clearDeglarePreviewDom]);

  // Abort any in-progress single-finger drag/brush if a second finger touches anywhere on screen
  // (e.g. finger 1 on the image, finger 2 on the gray backdrop during pinch-to-zoom).
  useEffect(() => {
    const onGlobalTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        pinchAbortedGestureRef.current = true;
        dragRef.current = null;
        marqueeRef.current = null;
        deglareStrokeRef.current = null;
        clearDeglarePreviewDom();
        setLiveImages(null);
        setMarqueeRect(null);
      }
    };
    const onGlobalTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        activeTouchPointersRef.current.clear();
        pinchAbortedGestureRef.current = false;
      }
    };
    window.addEventListener("touchstart", onGlobalTouchStart, { passive: true, capture: true });
    window.addEventListener("touchend", onGlobalTouchEnd, { passive: true, capture: true });
    window.addEventListener("touchcancel", onGlobalTouchEnd, { passive: true, capture: true });
    return () => {
      window.removeEventListener("touchstart", onGlobalTouchStart, { capture: true });
      window.removeEventListener("touchend", onGlobalTouchEnd, { capture: true });
      window.removeEventListener("touchcancel", onGlobalTouchEnd, { capture: true });
    };
  }, [clearDeglarePreviewDom]);

  useLayoutEffect(() => {
    if (!contextMenu) {
      setClampedMenuPos(null);
      return;
    }
    const el = contextMenuRef.current;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const w = el ? el.offsetWidth : 220;
    const h = el ? el.offsetHeight : 360;
    const pad = 12;
    const left = Math.max(pad, Math.min(contextMenu.x, vw - w - pad));
    const top = Math.max(pad, Math.min(contextMenu.y, vh - h - pad));
    setClampedMenuPos({ left, top });
  }, [contextMenu]);

  // Bumped once BoardText's bundled "Modern" webfonts (see boardFonts.css/preloadBoardFonts's own
  // doc comments) finish loading, purely to force draw() below to run again - draw() never reads
  // this value itself, it's only listed in draw's dependency array as a trigger. Without it, a
  // board that already uses one of these fonts on first open would draw its very first frame (or
  // every frame until the next edit) with a fallback face: canvas text, unlike DOM text, doesn't
  // automatically repaint once a font it already tried to use finishes loading in the background.
  const [fontsReadyTick, setFontsReadyTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    preloadBoardFonts().then(() => {
      if (!cancelled) setFontsReadyTick((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Marquee (rubber-band) select - starts whenever a plain pointerdown misses every item (see
  // handlePointerDown's final fallback below). `marqueeRef` holds the gesture's fixed start info
  // (not React state - nothing here needs to trigger a render on its own, only marqueeRect below
  // does); `marqueeRect` is the live rectangle, read by both draw() (to render the rubber band) and
  // handlePointerMove (to recompute which items are enclosed on every move). Shift+drag is additive
  // - `baseSelection` is a snapshot of whatever was already selected when the drag started, and the
  // live selection sent to onSelect is always baseSelection plus whatever's newly enclosed, so
  // releasing the drag never loses a selection that existed before it began.
  const marqueeRef = useRef<{ baseSelection: Set<string>; startX: number; startY: number } | null>(null);
  const [marqueeRect, setMarqueeRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);

  // Snap guide lines shown while a plain "move" drag (single or multi-item) is in progress - see
  // handlePointerMove's "move" branch, the only place this is ever set to anything non-empty.
  // `vertical`/`horizontal` are canvas-buffer-space (unpadded doc space) line positions, at most one
  // of each since a drag only ever snaps to its single closest target per axis. Cleared on every
  // pointer move that isn't a snapped "move" drag, and always on drag end (see endDrag).
  const [snapGuides, setSnapGuides] = useState<{ vertical: number[]; horizontal: number[] }>({ vertical: [], horizontal: [] });

  // Double-click-to-edit text - see BoardText's own doc comment in boardTypes.ts for why this is a
  // transparent textarea overlay (visible caret/selection only - color: transparent, see the style
  // below) driving the SAME liveImages staging drag/resize/rotate already use, rather than a styled
  // one rendering its own visible text: every keystroke re-stages the draft into liveImages so the
  // canvas underneath redraws with the item's real font/color/background/alignment live, and the
  // overlay never has to duplicate that rendering itself or fight with stale canvas content showing
  // through a transparent-background text box. Committed (via onEditImage, one undo step for the
  // whole edit) on blur; Escape discards the draft instead. Enter is deliberately NOT intercepted -
  // it inserts a newline, same as any multi-line text field; blur (click elsewhere) is what ends
  // editing, matching Notion/Figma text-box conventions.
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [editingTextDraft, setEditingTextDraft] = useState("");

  const textMaxAutoWidth = Math.max(480, paddedCanvasSize(doc).width - 80);

  const commitTextEdit = (): void => {
    const id = editingTextId;
    setEditingTextId(null);
    setLiveImages(null);
    if (!id) return;
    const before = doc.images.find((item) => item.id === id);
    if (!before || before.kind !== "text" || before.text === editingTextDraft) return;
    onEditImage(
      before,
      growTextItemToFitContent(
        { ...before, text: editingTextDraft, updatedAt: Date.now() },
        { growWidth: true, maxWidth: textMaxAutoWidth }
      )
    );
  };

  const cancelTextEdit = (): void => {
    setEditingTextId(null);
    setLiveImages(null);
  };

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [contextMenu]);

  const displayImages = liveImages ?? doc.images;
  const deglareTarget = deglareImageId
    ? (displayImages.find((it) => it.id === deglareImageId && it.kind === "image") as BoardImage | undefined)
    : undefined;
  const refineTarget = refineCutoutImageId
    ? (displayImages.find((it) => it.id === refineCutoutImageId && it.kind === "image") as BoardImage | undefined)
    : undefined;
  const activeBrushTarget = deglareTarget ?? refineTarget;
  const activeBrushRadius = deglareTarget ? deglareRadius : refineCutoutRadius;
  const activeBrushKind: "deglare" | "restore" | "erase" = deglareTarget
    ? "deglare"
    : refineCutoutMode === "erase"
      ? "erase"
      : "restore";

  const draw = useCallback((): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = paddedCanvasSize(doc);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const imagesToRender = comparingOriginal
      ? displayImages.map((item) => {
          if (item.kind !== "image") return item;
          if (!selectedIds.has(item.id) && item.id !== deglareImageId && item.id !== refineCutoutImageId) return item;
          const origAsset =
            item.originalAssetFileName && imageBitmaps.has(item.originalAssetFileName)
              ? item.originalAssetFileName
              : item.assetFileName;
          return {
            ...item,
            assetFileName: origAsset,
            adjustments: undefined,
          };
        })
      : displayImages;

    // Selection gizmos, handles, marquee, and snap guides now render in the unclipped SVG overlay
    // above the canvas so handles on edge-aligned or full-bleed items are never clipped or hidden.
    renderBoardToCanvas(canvas, { ...doc, images: imagesToRender }, imageBitmaps, 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fontsReadyTick is a pure redraw
    // trigger (see its own doc comment above), draw() never reads it directly.
  }, [doc, displayImages, imageBitmaps, selectedIds, comparingOriginal, deglareImageId, refineCutoutImageId, fontsReadyTick]);

  const canvasRestoreTick = useCanvasRestoreTick();
  useLayoutEffect(() => {
    draw();
  }, [draw, canvasRestoreTick]);

  // Converts a client-space (clientX/clientY) point into the board's own unpadded document space -
  // the same space item.x/y, hitTestBoardItem, applyMove/Resize/Rotate, and resizeHandlePoints all
  // work in. canvas.width/rect.width first undoes any zoom (CSS size vs. buffer size), then padding
  // is subtracted back out since the buffer itself is padding pixels bigger than the document on
  // every side (see paddedCanvasSize). Takes plain coordinates rather than a specific event type so
  // both the pointer handlers below AND handleContextMenu (a MouseEvent, not a PointerEvent) can
  // share it.
  const clientToCanvasSpace = (clientX: number, clientY: number): { x: number; y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const { padding } = paddedCanvasSize(doc);
    return { x: (clientX - rect.left) * scaleX - padding, y: (clientY - rect.top) * scaleY - padding };
  };
  const pointerToCanvasSpace = (e: React.PointerEvent<Element>): { x: number; y: number } => clientToCanvasSpace(e.clientX, e.clientY);

  // Right-click on a tile selects it (single-select, replacing whatever else was selected - a
  // context menu acting on a multi-selection would be ambiguous about which item's photo "Replace"
  // even means) and opens the custom menu instead of WebView2's native one (see onReplaceImage/
  // onDeleteItem props' own doc comment). Right-clicking empty canvas space just suppresses the
  // native menu with nothing to replace it - there's no board-level action to offer there today.
  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    e.preventDefault();
    const { x, y } = clientToCanvasSpace(e.clientX, e.clientY);
    const hit = hitTestBoardItem(doc.images, x, y);
    if (!hit) {
      setContextMenu(null);
      return;
    }
    onSelect(new Set([hit.id]));
    setContextMenu({ item: hit, x: e.clientX, y: e.clientY });
  };

  // Double-click a text tile to edit it in place, or double-click a shape to add/edit a centered label on top.
  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const { x, y } = clientToCanvasSpace(e.clientX, e.clientY);
    const hit = hitTestBoardItem(doc.images, x, y);
    if (!hit) return;
    if (hit.kind === "text") {
      onSelect(new Set([hit.id]));
      setEditingTextId(hit.id);
      setEditingTextDraft(hit.text);
      return;
    }
    if (hit.kind === "shape" && onQuickLabelShape) {
      onQuickLabelShape(hit);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (e.pointerType === "touch") {
      activeTouchPointersRef.current.add(e.pointerId);
      if (activeTouchPointersRef.current.size >= 2) {
        // Second finger touched down -> cancel any single-finger drag/marquee/brush so pinch-zoom
        // never moves or paints onto the image underneath.
        pinchAbortedGestureRef.current = true;
        dragRef.current = null;
        marqueeRef.current = null;
        deglareStrokeRef.current = null;
        clearDeglarePreviewDom();
        setLiveImages(null);
        setMarqueeRect(null);
        return;
      }
      pinchAbortedGestureRef.current = false;
    }

    const { x, y } = pointerToCanvasSpace(e);

    if (activeBrushTarget && e.button === 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const { padding: pad } = paddedCanvasSize(doc);
      const pts = [{ x, y }];
      deglareStrokeRef.current = pts;
      const ptStr = `${((pad + x) * zoom).toFixed(1)},${((pad + y) * zoom).toFixed(1)}`;
      deglareSvgPtsRef.current = ptStr;
      deglareFillLineRef.current?.setAttribute("points", ptStr);
      deglareDashLineRef.current?.setAttribute("points", ptStr);
      updateBrushCursorDom(x, y, pad, zoom, activeBrushRadius);
      return;
    }

    // /zoom converts the CSS-pixel constants above back into buffer space - see their own doc
    // comment. Matches exactly what drawSelectionChrome/drawGroupSelectionChrome render, so the
    // clickable area always lines up with what's actually drawn on screen.
    const hitRadius = HANDLE_HIT_RADIUS / zoom;

    if (selectedIds.size === 1) {
      const image = doc.images.find((img) => selectedIds.has(img.id));
      // A locked item can end up selected via BoardLayerPanel (which selects by id, not by hit-
      // testing - see hitTestBoardItem's own doc comment) - its resize/rotate handles simply don't
      // exist as far as pointer-down is concerned, so this falls through to the plain hit-test
      // below, which also skips it, so a click anywhere near it just starts a marquee/deselects.
      if (image && !image.locked) {
        const handles = resizeHandlePoints(image);
        for (const corner of Object.keys(handles) as ResizeCorner[]) {
          if (Math.hypot(x - handles[corner].x, y - handles[corner].y) <= hitRadius) {
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = { mode: "resize", ids: selectedIds, corner, startX: x, startY: y, startImages: doc.images };
            return;
          }
        }
        const rotateHandle = rotateHandlePoint(image, ROTATE_HANDLE_OFFSET / zoom);
        if (Math.hypot(x - rotateHandle.x, y - rotateHandle.y) <= hitRadius) {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { mode: "rotate", ids: selectedIds, startX: x, startY: y, startImages: doc.images };
          return;
        }
      }
    } else if (selectedIds.size > 1) {
      // Group resize/rotate - grabs the WHOLE selection's bounding-box handles (see
      // drawGroupSelectionChrome) instead of any one item's own. Resize scales every selected
      // item's position and size around the anchor corner (see applyGroupResize's own doc
      // comment); rotate orbits every item around the shared bbox center (applyGroupRotate).
      const selectedItems = doc.images.filter((img) => selectedIds.has(img.id) && !img.locked && !img.hidden);
      const transformIds = new Set(selectedItems.map((img) => img.id));
      if (selectedItems.length > 1) {
        const bounds = groupBoundingBox(selectedItems);
        const cornerPoints: Record<ResizeCorner, { x: number; y: number }> = {
          nw: { x: bounds.x, y: bounds.y },
          ne: { x: bounds.x + bounds.width, y: bounds.y },
          sw: { x: bounds.x, y: bounds.y + bounds.height },
          se: { x: bounds.x + bounds.width, y: bounds.y + bounds.height },
        };
        const opposite: Record<ResizeCorner, ResizeCorner> = { nw: "se", ne: "sw", sw: "ne", se: "nw" };
        for (const corner of Object.keys(cornerPoints) as ResizeCorner[]) {
          if (Math.hypot(x - cornerPoints[corner].x, y - cornerPoints[corner].y) <= hitRadius) {
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = {
              mode: "resize",
              ids: transformIds,
              corner,
              startX: x,
              startY: y,
              startImages: doc.images,
              groupBounds: bounds,
              groupAnchor: cornerPoints[opposite[corner]],
            };
            return;
          }
        }
        const groupCenter = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
        const rotateHandlePos = { x: groupCenter.x, y: bounds.y - ROTATE_HANDLE_OFFSET / zoom };
        if (Math.hypot(x - rotateHandlePos.x, y - rotateHandlePos.y) <= hitRadius) {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            mode: "rotate",
            ids: transformIds,
            startX: x,
            startY: y,
            startImages: doc.images,
            groupCenter,
            startAngle: Math.atan2(y - groupCenter.y, x - groupCenter.x),
          };
          return;
        }
      }
    }

    const hit = hitTestBoardItem(doc.images, x, y);
    if (!hit) {
      // Missed every item - start a marquee (rubber-band) drag instead of just clearing the
      // selection outright. Shift+drag is additive: baseSelection snapshots whatever was already
      // selected so handlePointerMove can union it with whatever the rectangle newly encloses,
      // and a plain click-and-release with no movement still behaves like the old "click empty
      // space to deselect" (handlePointerMove never having enlarged marqueeRect off zero size).
      e.currentTarget.setPointerCapture(e.pointerId);
      marqueeRef.current = { baseSelection: e.shiftKey ? new Set(selectedIds) : new Set(), startX: x, startY: y };
      setMarqueeRect({ x, y, width: 0, height: 0 });
      if (!e.shiftKey) onSelect(new Set());
      return;
    }

    let nextSelection: Set<string>;
    if (e.shiftKey) {
      nextSelection = new Set(selectedIds);
      if (nextSelection.has(hit.id)) nextSelection.delete(hit.id);
      else nextSelection.add(hit.id);
    } else {
      nextSelection = selectedIds.has(hit.id) ? selectedIds : new Set([hit.id]);
    }
    onSelect(nextSelection);

    if (nextSelection.has(hit.id)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { mode: "move", ids: nextSelection, startX: x, startY: y, startImages: doc.images };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<Element>): void => {
    if (e.pointerType === "touch" && (activeTouchPointersRef.current.size >= 2 || pinchAbortedGestureRef.current)) {
      return;
    }

    if (activeBrushTarget) {
      const { x, y } = pointerToCanvasSpace(e);
      const { padding: pad } = paddedCanvasSize(doc);
      updateBrushCursorDom(x, y, pad, zoom, activeBrushRadius);
      const stroke = deglareStrokeRef.current;
      if (stroke) {
        const last = stroke[stroke.length - 1];
        const minStep = Math.max(3, 4 / Math.max(0.15, zoom));
        if (!last || Math.hypot(x - last.x, y - last.y) >= minStep) {
          stroke.push({ x, y });
          const nextPt = ` ${((pad + x) * zoom).toFixed(1)},${((pad + y) * zoom).toFixed(1)}`;
          deglareSvgPtsRef.current += nextPt;
          deglareFillLineRef.current?.setAttribute("points", deglareSvgPtsRef.current);
          deglareDashLineRef.current?.setAttribute("points", deglareSvgPtsRef.current);
        }
      }
      return;
    }

    const marquee = marqueeRef.current;
    if (marquee) {
      const { x, y } = pointerToCanvasSpace(e);
      const rect = {
        x: Math.min(marquee.startX, x),
        y: Math.min(marquee.startY, y),
        width: Math.abs(x - marquee.startX),
        height: Math.abs(y - marquee.startY),
      };
      setMarqueeRect(rect);
      const enclosed = doc.images.filter((item) => !item.locked && !item.hidden && rectsIntersect(groupBoundingBox([item]), rect));
      const next = new Set(marquee.baseSelection);
      for (const item of enclosed) next.add(item.id);
      onSelect(next);
      return;
    }

    const drag = dragRef.current;
    if (!drag) {
      const { x, y } = pointerToCanvasSpace(e);
      const hitRadius = HANDLE_HIT_RADIUS / zoom;
      let nextCursor = "default";

      if (selectedIds.size === 1) {
        const image = doc.images.find((img) => selectedIds.has(img.id));
        if (image && !image.locked) {
          const rotateHandle = rotateHandlePoint(image, ROTATE_HANDLE_OFFSET / zoom);
          if (Math.hypot(x - rotateHandle.x, y - rotateHandle.y) <= hitRadius) {
            nextCursor = "grab";
          } else {
            const handles = resizeHandlePoints(image);
            for (const corner of Object.keys(handles) as ResizeCorner[]) {
              if (Math.hypot(x - handles[corner].x, y - handles[corner].y) <= hitRadius) {
                nextCursor = corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize";
                break;
              }
            }
            if (nextCursor === "default" && hitTestBoardItem([image], x, y)) {
              nextCursor = "move";
            }
          }
        }
      } else if (selectedIds.size > 1) {
        const selectedItems = doc.images.filter((img) => selectedIds.has(img.id));
        if (selectedItems.length > 1) {
          const bounds = groupBoundingBox(selectedItems);
          const groupCenter = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
          const rotateHandlePos = { x: groupCenter.x, y: bounds.y - ROTATE_HANDLE_OFFSET / zoom };
          if (Math.hypot(x - rotateHandlePos.x, y - rotateHandlePos.y) <= hitRadius) {
            nextCursor = "grab";
          } else if (hitTestBoardItem(selectedItems, x, y)) {
            nextCursor = "move";
          }
        }
      }

      if (canvasRef.current && canvasRef.current.style.cursor !== nextCursor) {
        canvasRef.current.style.cursor = nextCursor;
      }
      return;
    }

    if (drag.mode === "rotate" && canvasRef.current) {
      canvasRef.current.style.cursor = "grabbing";
    }
    const { x, y } = pointerToCanvasSpace(e);
    const dx = x - drag.startX;
    const dy = y - drag.startY;

    // Group resize/rotate (see handlePointerDown's group branch, which is the only place that ever
    // sets groupBounds/groupAnchor/groupCenter) - transform just the selected items via
    // applyGroupResize/applyGroupRotate, then merge back into the full item list the same way the
    // plain single-item branch below already does.
    if (drag.mode === "resize" && drag.corner && drag.groupBounds && drag.groupAnchor) {
      if (snapGuides.vertical.length > 0 || snapGuides.horizontal.length > 0) setSnapGuides({ vertical: [], horizontal: [] });
      const b = drag.groupBounds;
      const anchor = drag.groupAnchor;
      const startCorner = {
        x: drag.corner === "nw" || drag.corner === "sw" ? b.x : b.x + b.width,
        y: drag.corner === "nw" || drag.corner === "ne" ? b.y : b.y + b.height,
      };
      const scaleX = groupResizeScale(startCorner.x, anchor.x, x);
      const scaleY = groupResizeScale(startCorner.y, anchor.y, y);
      const transformed = applyGroupResize(
        drag.startImages.filter((img) => drag.ids.has(img.id)),
        anchor.x,
        anchor.y,
        scaleX,
        scaleY
      );
      const byId = new Map(transformed.map((item) => [item.id, item]));
      setLiveImages(drag.startImages.map((item) => byId.get(item.id) ?? item));
      return;
    }
    if (drag.mode === "rotate" && drag.groupCenter && drag.startAngle !== undefined) {
      if (snapGuides.vertical.length > 0 || snapGuides.horizontal.length > 0) setSnapGuides({ vertical: [], horizontal: [] });
      const currentAngle = Math.atan2(y - drag.groupCenter.y, x - drag.groupCenter.x);
      const transformed = applyGroupRotate(
        drag.startImages.filter((img) => drag.ids.has(img.id)),
        drag.groupCenter.x,
        drag.groupCenter.y,
        snapAngle(currentAngle - drag.startAngle)
      );
      const byId = new Map(transformed.map((item) => [item.id, item]));
      setLiveImages(drag.startImages.map((item) => byId.get(item.id) ?? item));
      return;
    }

    if (drag.mode === "move") {
      // Snap the whole dragged selection's group bounding box (not each item separately - a
      // multi-item drag should snap as one rigid block, same as it moves as one) to the nearest
      // edge/center of every OTHER item plus the canvas's own edges/center, within SNAP_THRESHOLD.
      // computeSnapTargets/snapMoveDelta do the actual nearest-target search; this just wires their
      // result into the raw pointer delta and remembers where to draw the guide line(s).
      const movedSelected = drag.startImages
        .filter((image) => drag.ids.has(image.id))
        .map((image) => applyMove(image, dx, dy));
      const draggedBox = groupBoundingBox(movedSelected);
      const others = doc.images.filter((image) => !drag.ids.has(image.id));
      const targets = computeSnapTargets(others, doc.canvasWidth, doc.canvasHeight);
      const snap = snapMoveDelta(draggedBox, targets, SNAP_THRESHOLD / zoom);
      setSnapGuides({ vertical: snap.guideX !== null ? [snap.guideX] : [], horizontal: snap.guideY !== null ? [snap.guideY] : [] });
      const finalDx = dx + snap.dx;
      const finalDy = dy + snap.dy;
      setLiveImages(drag.startImages.map((image) => (drag.ids.has(image.id) ? applyMove(image, finalDx, finalDy) : image)));
      return;
    }

    if (drag.mode === "resize" && drag.corner) {
      // Single-item resize snap: the dragged corner's raw (x, y) is snapped independently on each
      // axis to the nearest edge/center of every OTHER item plus the canvas's own edges/center,
      // same target set computeSnapTargets/move-snap already use. Only when the item itself isn't
      // rotated - applyResize below works in the item's own LOCAL (unrotated) frame, so a raw
      // canvas-space snap only lines up with what's visibly on screen when local space and canvas
      // space are the same thing; a rotated item just resizes without snap assistance instead of
      // snapping to the wrong axis.
      const corner = drag.corner;
      const target = drag.startImages.find((image) => drag.ids.has(image.id));
      let snappedX = x;
      let snappedY = y;
      let guideX: number | null = null;
      let guideY: number | null = null;
      if (target && Math.abs(target.rotation) < 0.001) {
        const others = doc.images.filter((image) => !drag.ids.has(image.id));
        const targets = computeSnapTargets(others, doc.canvasWidth, doc.canvasHeight);
        const threshold = SNAP_THRESHOLD / zoom;
        let bestDistX = threshold;
        for (const tx of targets.x) {
          const dist = Math.abs(x - tx);
          if (dist < bestDistX) {
            bestDistX = dist;
            snappedX = tx;
            guideX = tx;
          }
        }
        let bestDistY = threshold;
        for (const ty of targets.y) {
          const dist = Math.abs(y - ty);
          if (dist < bestDistY) {
            bestDistY = dist;
            snappedY = ty;
            guideY = ty;
          }
        }
      }
      setSnapGuides({ vertical: guideX !== null ? [guideX] : [], horizontal: guideY !== null ? [guideY] : [] });
      // A text item specifically also gets grown post-resize: narrowing its width can force more
      // wrapped lines than its (also just-changed) height now fits, which would otherwise silently
      // clip text the same way an untouched box would (see growTextItemToFitContent's own doc
      // comment) - every other kind is unaffected, resized exactly as dragged.
      setLiveImages(
        drag.startImages.map((image) => {
          if (!drag.ids.has(image.id)) return image;
          const resized = applyResize(image, corner, snappedX, snappedY);
          return resized.kind === "text" ? growTextItemToFitContent(resized) : resized;
        })
      );
      return;
    }

    if (snapGuides.vertical.length > 0 || snapGuides.horizontal.length > 0) setSnapGuides({ vertical: [], horizontal: [] });
    setLiveImages(
      drag.startImages.map((image) => {
        if (!drag.ids.has(image.id)) return image;
        if (drag.mode === "rotate") {
          const rotated = applyRotate(image, x, y);
          return { ...rotated, rotation: snapAngle(rotated.rotation) };
        }
        return image;
      })
    );
  };

  const endDrag = (e?: React.PointerEvent<Element>): void => {
    if (e && e.pointerType === "touch") {
      activeTouchPointersRef.current.delete(e.pointerId);
      if (pinchAbortedGestureRef.current) {
        if (activeTouchPointersRef.current.size === 0) {
          pinchAbortedGestureRef.current = false;
        }
        return;
      }
    }

    if (deglareStrokeRef.current) {
      const pts = deglareStrokeRef.current;
      deglareStrokeRef.current = null;
      clearDeglarePreviewDom();
      if (deglareTarget && pts.length > 0) {
        onCommitDeglareStroke?.(deglareTarget, pts, deglareRadius, deglareStrength);
      } else if (refineTarget && pts.length > 0) {
        onCommitRefineCutoutStroke?.(refineTarget, pts, refineCutoutRadius);
      }
      return;
    }

    if (canvasRef.current) canvasRef.current.style.cursor = "default";
    if (marqueeRef.current) {
      marqueeRef.current = null;
      setMarqueeRect(null);
      return;
    }

    if (snapGuides.vertical.length > 0 || snapGuides.horizontal.length > 0) setSnapGuides({ vertical: [], horizontal: [] });

    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || !liveImages) {
      setLiveImages(null);
      return;
    }

    const beforeById = new Map(drag.startImages.map((img) => [img.id, img]));
    const afterById = new Map(liveImages.map((img) => [img.id, img]));
    const before = [...drag.ids].map((id) => beforeById.get(id)).filter((img): img is BoardItem => !!img);
    const after = [...drag.ids].map((id) => afterById.get(id)).filter((img): img is BoardItem => !!img);

    setLiveImages(null);
    if (before.length === 0 || after.length === 0) return;
    const changed = before.some((img, i) => JSON.stringify(img) !== JSON.stringify(after[i]));
    if (!changed) return;
    if (before.length === 1) onEditImage(before[0], after[0]);
    else onBatchEditImages(before, after);
  };

  const { width: bufferWidth, height: bufferHeight, padding } = paddedCanvasSize(doc);
  // From displayImages (liveImages while editing, doc.images otherwise), NOT doc.images directly -
  // the overlay below sizes itself off this item's own x/y/width/height, and doc.images only ever
  // has the pre-edit committed height (the store isn't touched until commitTextEdit on blur). Using
  // the live one is what makes the actual editable/clickable overlay area grow in step with the
  // canvas underneath as growTextItemToFitContent grows it on every keystroke (see the textarea's
  // own onChange above) - without this the overlay would stay stuck at its old (too short) height
  // while the visibly-taller box rendered underneath it.
  const editingItem = editingTextId ? (displayImages.find((item) => item.id === editingTextId) as BoardText | undefined) : undefined;

  // Auto-open inline text editor when a shape label is freshly spawned from double-click or the floating bar.
  useEffect(() => {
    if (!autoEditTextId) return;
    const item = doc.images.find((it) => it.id === autoEditTextId);
    if (item && item.kind === "text") {
      setEditingTextId(item.id);
      setEditingTextDraft(item.text);
      onConsumedAutoEdit?.();
    }
  }, [autoEditTextId, doc.images, onConsumedAutoEdit]);

  // Single selected item for the floating Canva/Figma contextual quick bar (hidden while dragging,
  // typing, or brushing with the light-ray / cutout refine tool).
  const singleSelected =
    selectedIds.size === 1 && !liveImages && !editingTextId && !removingBackgroundId && !activeBrushTarget
      ? displayImages.find((it) => selectedIds.has(it.id)) ?? null
      : null;

  const selectedDisplayItems = displayImages.filter((it) => selectedIds.has(it.id) && !it.hidden);
  const multiGroupBounds = selectedDisplayItems.length > 1 ? groupBoundingBox(selectedDisplayItems) : null;

  // Starts resize/rotate drag directly from an unclipped SVG gizmo handle (works even when the
  // handle floats outside the artboard edge, e.g., when a photo is "Fit to view" or "Fill canvas").
  const startGizmoHandleDrag = (
    e: React.PointerEvent<SVGCircleElement>,
    mode: "resize" | "rotate",
    corner?: ResizeCorner,
    isGroup?: boolean
  ): void => {
    e.stopPropagation();
    e.preventDefault();
    const { x, y } = pointerToCanvasSpace(e);
    e.currentTarget.setPointerCapture(e.pointerId);

    if (isGroup && multiGroupBounds) {
      const unlocked = doc.images.filter((img) => selectedIds.has(img.id) && !img.locked && !img.hidden);
      const transformIds = new Set(unlocked.map((img) => img.id));
      if (unlocked.length < 2) return;
      if (mode === "resize" && corner) {
        const cornerPoints: Record<ResizeCorner, { x: number; y: number }> = {
          nw: { x: multiGroupBounds.x, y: multiGroupBounds.y },
          ne: { x: multiGroupBounds.x + multiGroupBounds.width, y: multiGroupBounds.y },
          sw: { x: multiGroupBounds.x, y: multiGroupBounds.y + multiGroupBounds.height },
          se: { x: multiGroupBounds.x + multiGroupBounds.width, y: multiGroupBounds.y + multiGroupBounds.height },
        };
        const opposite: Record<ResizeCorner, ResizeCorner> = { nw: "se", ne: "sw", sw: "ne", se: "nw" };
        dragRef.current = {
          mode: "resize",
          ids: transformIds,
          corner,
          startX: x,
          startY: y,
          startImages: doc.images,
          groupBounds: multiGroupBounds,
          groupAnchor: cornerPoints[opposite[corner]],
        };
      } else {
        const groupCenter = {
          x: multiGroupBounds.x + multiGroupBounds.width / 2,
          y: multiGroupBounds.y + multiGroupBounds.height / 2,
        };
        dragRef.current = {
          mode: "rotate",
          ids: transformIds,
          startX: x,
          startY: y,
          startImages: doc.images,
          groupCenter,
          startAngle: Math.atan2(y - groupCenter.y, x - groupCenter.x),
        };
      }
      return;
    }

    const item = doc.images.find((img) => selectedIds.has(img.id));
    if (!item || item.locked) return;
    if (mode === "resize" && corner) {
      dragRef.current = { mode: "resize", ids: selectedIds, corner, startX: x, startY: y, startImages: doc.images };
    } else {
      dragRef.current = { mode: "rotate", ids: selectedIds, startX: x, startY: y, startImages: doc.images };
    }
  };

  return (
    <>
      {/* Sized exactly like the canvas below (same width/height) purely so overlays have a
          positioned ancestor to place themselves against with plain left/top math. Overflow is
          deliberately visible so gizmo corner handles and the top rotation handle never clip at
          the artboard edges. */}
      <div className="relative shrink-0 m-auto overflow-visible" style={{ width: bufferWidth * zoom, height: bufferHeight * zoom }}>
        <canvas
          ref={canvasRef}
          style={{
            width: bufferWidth * zoom,
            height: bufferHeight * zoom,
            cursor: activeBrushTarget ? "none" : undefined,
            // Always-on checkerboard sitting behind the canvas's own pixels - invisible wherever the
            // board has an opaque background (a color, a grid with a base fill, or a chosen image),
            // but shows through cleanly wherever that background is transparent - color mode's
            // backgroundColor null, grid mode's baseColor null, or image mode with nothing chosen
            // yet - or an image's own opacity is under 100%, the same "see-through" convention every
            // other image editor uses. See boardHandlers.ts's renderBoardToCanvas for which of the
            // three background modes is actually responsible for what gets drawn into the pixels
            // this sits behind.
            backgroundImage:
              "repeating-conic-gradient(#0000000f 0% 25%, transparent 0% 50%), repeating-conic-gradient(#0000000f 0% 25%, transparent 0% 50%)",
            backgroundSize: "20px 20px",
            backgroundPosition: "0 0, 10px 10px",
          }}
          className="rounded-sm shadow-lg cursor-default touch-none bg-white dark:bg-neutral-700"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => {
            if (brushCursorRef.current) brushCursorRef.current.style.opacity = "0";
          }}
          onContextMenu={handleContextMenu}
          onDoubleClick={handleDoubleClick}
        />

        {/* Unclipped vector gizmo overlay (overflow: visible) — keeps corner handles, rotation
            stem/handle, group bounds, marquee, snap guides, and light-ray brush ribbon sharp and
            100% visible even when an image touches or fills the artboard edges. */}
        <svg
          width={bufferWidth * zoom}
          height={bufferHeight * zoom}
          className="absolute inset-0 pointer-events-none select-none"
          style={{ overflow: "visible", zIndex: 20 }}
        >
          {/* Snap alignment guides */}
          {snapGuides.vertical.map((vx, i) => (
            <line
              key={`sv-${i}`}
              x1={(padding + vx) * zoom}
              y1={padding * zoom}
              x2={(padding + vx) * zoom}
              y2={(padding + doc.canvasHeight) * zoom}
              stroke="#ec4899"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          ))}
          {snapGuides.horizontal.map((hy, i) => (
            <line
              key={`sh-${i}`}
              x1={padding * zoom}
              y1={(padding + hy) * zoom}
              x2={(padding + doc.canvasWidth) * zoom}
              y2={(padding + hy) * zoom}
              stroke="#ec4899"
              strokeWidth={1}
              strokeDasharray="4 4"
            />
          ))}

          {/* Marquee rubber-band */}
          {marqueeRect && (
            <rect
              x={(padding + marqueeRect.x) * zoom}
              y={(padding + marqueeRect.y) * zoom}
              width={marqueeRect.width * zoom}
              height={marqueeRect.height * zoom}
              fill="rgba(37, 99, 235, 0.1)"
              stroke="#2563eb"
              strokeWidth={1.25}
            />
          )}

          {/* Individual selected item outlines & interactive handles (hidden during brushing) */}
          {!activeBrushTarget &&
            selectedDisplayItems.map((item) => {
              const sx = (padding + item.x) * zoom;
              const sy = (padding + item.y) * zoom;
              const sw = item.width * zoom;
              const sh = item.height * zoom;
              const cx = sx + sw / 2;
              const cy = sy + sh / 2;
              const deg = (item.rotation * 180) / Math.PI;
              const showSingleHandles = selectedDisplayItems.length === 1 && !item.locked;
              const corners: { corner: ResizeCorner; hx: number; hy: number; cursor: string }[] = [
                { corner: "nw", hx: sx, hy: sy, cursor: "nwse-resize" },
                { corner: "ne", hx: sx + sw, hy: sy, cursor: "nesw-resize" },
                { corner: "sw", hx: sx, hy: sy + sh, cursor: "nesw-resize" },
                { corner: "se", hx: sx + sw, hy: sy + sh, cursor: "nwse-resize" },
              ];
              return (
                <g key={item.id} transform={deg !== 0 ? `rotate(${deg} ${cx} ${cy})` : undefined}>
                  <rect
                    x={sx}
                    y={sy}
                    width={sw}
                    height={sh}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth={1.75}
                  />
                  {showSingleHandles && (
                    <>
                      <line x1={cx} y1={sy} x2={cx} y2={sy - ROTATE_HANDLE_OFFSET} stroke="#2563eb" strokeWidth={1.75} />
                      <circle
                        cx={cx}
                        cy={sy - ROTATE_HANDLE_OFFSET}
                        r={HANDLE_DRAW_RADIUS}
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth={2}
                        style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.28))" }}
                      />
                      <circle
                        cx={cx}
                        cy={sy - ROTATE_HANDLE_OFFSET}
                        r={HANDLE_HIT_RADIUS}
                        fill="transparent"
                        style={{ pointerEvents: "auto", cursor: "grab" }}
                        onPointerDown={(e) => startGizmoHandleDrag(e, "rotate", undefined, false)}
                        onPointerMove={handlePointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                      />
                      {corners.map((c) => (
                        <React.Fragment key={c.corner}>
                          <circle
                            cx={c.hx}
                            cy={c.hy}
                            r={HANDLE_DRAW_RADIUS}
                            fill="#2563eb"
                            stroke="#ffffff"
                            strokeWidth={2}
                            style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.28))" }}
                          />
                          <circle
                            cx={c.hx}
                            cy={c.hy}
                            r={HANDLE_HIT_RADIUS}
                            fill="transparent"
                            style={{ pointerEvents: "auto", cursor: c.cursor }}
                            onPointerDown={(e) => startGizmoHandleDrag(e, "resize", c.corner, false)}
                            onPointerMove={handlePointerMove}
                            onPointerUp={endDrag}
                            onPointerCancel={endDrag}
                          />
                        </React.Fragment>
                      ))}
                    </>
                  )}
                </g>
              );
            })}

          {/* Multi-select group bounding box + unclipped interactive handles */}
          {!deglareTarget && multiGroupBounds && (() => {
            const gx = (padding + multiGroupBounds.x) * zoom;
            const gy = (padding + multiGroupBounds.y) * zoom;
            const gw = multiGroupBounds.width * zoom;
            const gh = multiGroupBounds.height * zoom;
            const gcx = gx + gw / 2;
            const corners: { corner: ResizeCorner; hx: number; hy: number; cursor: string }[] = [
              { corner: "nw", hx: gx, hy: gy, cursor: "nwse-resize" },
              { corner: "ne", hx: gx + gw, hy: gy, cursor: "nesw-resize" },
              { corner: "sw", hx: gx, hy: gy + gh, cursor: "nesw-resize" },
              { corner: "se", hx: gx + gw, hy: gy + gh, cursor: "nwse-resize" },
            ];
            return (
              <g>
                <rect
                  x={gx}
                  y={gy}
                  width={gw}
                  height={gh}
                  fill="none"
                  stroke="#2563eb"
                  strokeWidth={1.75}
                  strokeDasharray="5 4"
                />
                <line x1={gcx} y1={gy} x2={gcx} y2={gy - ROTATE_HANDLE_OFFSET} stroke="#2563eb" strokeWidth={1.75} />
                <circle
                  cx={gcx}
                  cy={gy - ROTATE_HANDLE_OFFSET}
                  r={HANDLE_DRAW_RADIUS}
                  fill="#2563eb"
                  stroke="#ffffff"
                  strokeWidth={2}
                  style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.28))" }}
                />
                <circle
                  cx={gcx}
                  cy={gy - ROTATE_HANDLE_OFFSET}
                  r={HANDLE_HIT_RADIUS}
                  fill="transparent"
                  style={{ pointerEvents: "auto", cursor: "grab" }}
                  onPointerDown={(e) => startGizmoHandleDrag(e, "rotate", undefined, true)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                />
                {corners.map((c) => (
                  <React.Fragment key={c.corner}>
                    <circle
                      cx={c.hx}
                      cy={c.hy}
                      r={HANDLE_DRAW_RADIUS}
                      fill="#2563eb"
                      stroke="#ffffff"
                      strokeWidth={2}
                      style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.28))" }}
                    />
                    <circle
                      cx={c.hx}
                      cy={c.hy}
                      r={HANDLE_HIT_RADIUS}
                      fill="transparent"
                      style={{ pointerEvents: "auto", cursor: c.cursor }}
                      onPointerDown={(e) => startGizmoHandleDrag(e, "resize", c.corner, true)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  </React.Fragment>
                ))}
              </g>
            );
          })()}

          {/* Live Brush ribbon preview (Light-Ray / Cutout Restore / Cutout Erase — updated via refs, zero React renders) */}
          {activeBrushTarget && (
            <g>
              <polyline
                ref={deglareFillLineRef}
                points=""
                fill="none"
                stroke={
                  activeBrushKind === "restore"
                    ? "rgba(16, 185, 129, 0.32)"
                    : activeBrushKind === "erase"
                      ? "rgba(239, 68, 68, 0.30)"
                      : "rgba(37, 99, 235, 0.3)"
                }
                strokeWidth={Math.max(8, activeBrushRadius * 2 * zoom)}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                ref={deglareDashLineRef}
                points=""
                fill="none"
                stroke="rgba(255, 255, 255, 0.9)"
                strokeWidth={1.75}
                strokeDasharray="6 5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}
        </svg>

        {/* Circular Brush cursor ring (GPU transform updated via ref, zero React renders) */}
        {activeBrushTarget && (
          <div
            ref={brushCursorRef}
            className="pointer-events-none absolute top-0 left-0 rounded-full will-change-transform"
            style={{
              width: Math.max(10, activeBrushRadius * 2 * zoom),
              height: Math.max(10, activeBrushRadius * 2 * zoom),
              opacity: 0,
              border:
                activeBrushKind === "restore"
                  ? "1.5px solid rgba(16, 185, 129, 0.95)"
                  : activeBrushKind === "erase"
                    ? "1.5px solid rgba(239, 68, 68, 0.95)"
                    : "1.5px solid rgba(37, 99, 235, 0.92)",
              boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.9), 0 0 0 1px rgba(15, 23, 42, 0.35)",
              background:
                activeBrushKind === "restore"
                  ? "rgba(16, 185, 129, 0.08)"
                  : activeBrushKind === "erase"
                    ? "rgba(239, 68, 68, 0.08)"
                    : "rgba(37, 99, 235, 0.08)",
              zIndex: 35,
            }}
          >
            <div
              className={`absolute rounded-full ring-1 ring-white ${
                activeBrushKind === "restore"
                  ? "bg-emerald-500"
                  : activeBrushKind === "erase"
                    ? "bg-red-500"
                    : "bg-blue-600"
              }`}
              style={{ left: "50%", top: "50%", width: 4, height: 4, transform: "translate(-50%, -50%)" }}
            />
          </div>
        )}

        {comparingOriginal && (
          <div className="pointer-events-none absolute top-3 left-3 z-40 px-2.5 py-1 rounded-full bg-neutral-900/85 text-white text-[11px] font-medium tracking-wide shadow-md backdrop-blur-sm">
            Original
          </div>
        )}

        {singleSelected && (() => {
          const bbox = groupBoundingBox([singleSelected]);
          const canvasW = bufferWidth * zoom;
          const canvasH = bufferHeight * zoom;
          const centerX = (padding + bbox.x + bbox.width / 2) * zoom;
          const clampedLeft = Math.max(150, Math.min(canvasW - 150, centerX));
          const belowTop = (padding + bbox.y + bbox.height) * zoom + 16;
          // Sit clear above the top rotation handle (-32px - 7px radius) when placed above the box
          const aboveTop = (padding + bbox.y) * zoom - 62;
          const barTop = belowTop + 38 < canvasH + 40 ? belowTop : aboveTop;
          return (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{ left: clampedLeft, top: barTop, transform: "translateX(-50%)" }}
              className="absolute z-30 flex items-center gap-1 px-2 py-1 rounded-xl bg-neutral-900/92 dark:bg-neutral-800/95 backdrop-blur-md text-white border border-white/15 shadow-xl select-none whitespace-nowrap"
            >
              {singleSelected.kind === "text" && (() => {
                const t = singleSelected as BoardText;
                return (
                  <>
                    <div title="Text color" className="flex items-center gap-1 px-1">
                      <span className="text-[10px] text-white/60 font-semibold">A</span>
                      <ColorInput
                        value={t.color}
                        onChange={(e) => onEditImage(t, { ...t, color: e.target.value, updatedAt: Date.now() })}
                        className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer"
                      />
                    </div>
                    <button
                      type="button"
                      title="Bold"
                      onClick={() => onEditImage(t, { ...t, fontWeight: t.fontWeight === "bold" ? "normal" : "bold", updatedAt: Date.now() })}
                      className={`w-6 h-6 rounded-md text-[11px] font-bold flex items-center justify-center transition-colors ${t.fontWeight === "bold" ? "bg-blue-500 text-white" : "hover:bg-white/10 text-white/80"}`}
                    >
                      B
                    </button>
                    <button
                      type="button"
                      title="Italic"
                      onClick={() => onEditImage(t, { ...t, fontStyle: t.fontStyle === "italic" ? "normal" : "italic", updatedAt: Date.now() })}
                      className={`w-6 h-6 rounded-md text-[11px] italic font-serif flex items-center justify-center transition-colors ${t.fontStyle === "italic" ? "bg-blue-500 text-white" : "hover:bg-white/10 text-white/80"}`}
                    >
                      I
                    </button>
                    <div className="flex items-center gap-0.5 border-l border-white/10 pl-1">
                      <button
                        type="button"
                        title="Smaller text"
                        onClick={() =>
                          onEditImage(t, growTextItemToFitContent({ ...t, fontSize: Math.max(10, t.fontSize - 4), updatedAt: Date.now() }))
                        }
                        className="w-5 h-6 rounded hover:bg-white/10 flex items-center justify-center text-white/75"
                      >
                        <IoRemove size={12} />
                      </button>
                      <span className="text-[10px] font-mono tabular-nums text-white/85 w-6 text-center">{Math.round(t.fontSize)}</span>
                      <button
                        type="button"
                        title="Larger text"
                        onClick={() =>
                          onEditImage(t, growTextItemToFitContent({ ...t, fontSize: Math.min(260, t.fontSize + 4), updatedAt: Date.now() }))
                        }
                        className="w-5 h-6 rounded hover:bg-white/10 flex items-center justify-center text-white/75"
                      >
                        <IoAdd size={12} />
                      </button>
                    </div>
                  </>
                );
              })()}

              {singleSelected.kind === "shape" && (() => {
                const sh = singleSelected as BoardShape;
                const isLine = sh.shapeType === "line" || sh.shapeType === "arrow";
                return (
                  <>
                    {!isLine && (
                      <div title="Shape fill color" className="flex items-center gap-1 px-1">
                        <span className="text-[10px] text-white/60">Fill</span>
                        <ColorInput
                          value={sh.fillColor ?? "#2563eb"}
                          onChange={(e) =>
                            onEditImage(sh, { ...sh, fillColor: e.target.value, fillGradient: null, updatedAt: Date.now() })
                          }
                          className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer"
                        />
                      </div>
                    )}
                    <div title="Border / stroke color" className="flex items-center gap-1 px-1 border-l border-white/10">
                      <span className="text-[10px] text-white/60">Border</span>
                      <ColorInput
                        value={sh.strokeColor && sh.strokeColor !== "transparent" ? sh.strokeColor : "#38bdf8"}
                        onChange={(e) =>
                          onEditImage(sh, {
                            ...sh,
                            strokeColor: e.target.value,
                            strokeWidth: sh.strokeWidth > 0 ? sh.strokeWidth : 3,
                            updatedAt: Date.now(),
                          })
                        }
                        className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer"
                      />
                    </div>
                    {!isLine && onQuickLabelShape && (
                      <button
                        type="button"
                        title="Write text inside this shape (or double-click shape)"
                        onClick={() => onQuickLabelShape(sh)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md bg-white/10 hover:bg-white/20 text-[10.5px] font-medium text-white border-l border-white/10"
                      >
                        <IoText size={11} /> Text
                      </button>
                    )}
                  </>
                );
              })()}

              {singleSelected.kind === "image" && (() => {
                const im = singleSelected as BoardImage;
                return (
                  <>
                    {onOpenRelight && (
                      <button
                        type="button"
                        title="Relight Studio — place interactive 3D studio lights on this photo (Shortcut: L)"
                        onClick={() => onOpenRelight(im)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md bg-blue-600/80 hover:bg-blue-500 text-[10.5px] font-semibold text-white"
                      >
                        <IoBulbOutline size={12} /> Relight
                      </button>
                    )}
                    {onAutoRestoreImage && (
                      <button
                        type="button"
                        title="1-click Crystal Clear auto-restore (dehaze, highlight/shadow recovery & clarity)"
                        onClick={() => onAutoRestoreImage(im)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md bg-white/12 hover:bg-white/22 text-[10.5px] font-medium text-white"
                      >
                        <IoSparklesOutline size={12} /> Restore
                      </button>
                    )}
                    {onToggleDeglare && (
                      <button
                        type="button"
                        title="Light-Ray / Glare Eraser Brush — paint directly over sunbeams or glare streaks"
                        onClick={() => onToggleDeglare(im)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md bg-blue-500/25 hover:bg-blue-500/40 text-[10.5px] font-medium text-blue-200"
                      >
                        <IoBrushOutline size={12} /> Erase Ray
                      </button>
                    )}
                    {onRemoveBackground && (
                      <button
                        type="button"
                        title="Remove background with AI"
                        onClick={() => onRemoveBackground(im)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md hover:bg-white/10 text-[10.5px] font-medium text-white/90"
                      >
                        <TbScissors size={12} /> Cutout
                      </button>
                    )}
                    {onToggleRefineCutout && im.originalAssetFileName && (
                      <button
                        type="button"
                        title="Refine Cutout Mask — Restore missed subjects or Erase leftover background (Shortcut: M)"
                        onClick={() => onToggleRefineCutout(im)}
                        className="flex items-center gap-1 px-2 h-6 rounded-md bg-emerald-500/20 hover:bg-emerald-500/35 text-[10.5px] font-medium text-emerald-200"
                      >
                        <TbEraser size={12} /> Refine
                      </button>
                    )}
                    {onFitImageToCanvas && (
                      <button
                        type="button"
                        title="Fit image to canvas (Shift+Click to fill edge-to-edge)"
                        onClick={(e) => onFitImageToCanvas(im, e.shiftKey ? "fill" : "fit")}
                        className="flex items-center gap-1 px-2 h-6 rounded-md hover:bg-white/10 text-[10.5px] font-medium text-white/90"
                      >
                        <IoExpandOutline size={12} /> Fit
                      </button>
                    )}
                    <button
                      type="button"
                      title="Replace image"
                      onClick={() => onReplaceImage(im)}
                      className="flex items-center gap-1 px-2 h-6 rounded-md hover:bg-white/10 text-[10.5px] text-white/85"
                    >
                      <IoSwapHorizontalOutline size={12} /> Replace
                    </button>
                  </>
                );
              })()}

              {singleSelected.kind === "blur" && (() => {
                const bl = singleSelected as BoardBlur;
                const isPix = bl.mode === "pixelate";
                return (
                  <button
                    type="button"
                    title="Switch between Soft Blur and Pixelate"
                    onClick={() => onEditImage(bl, { ...bl, mode: isPix ? "blur" : "pixelate", updatedAt: Date.now() })}
                    className="flex items-center gap-1 px-2 h-6 rounded-md bg-white/10 hover:bg-white/20 text-[10.5px] font-medium text-white"
                  >
                    {isPix ? <TbGridDots size={12} /> : <TbBlur size={12} />}
                    {isPix ? "Pixelate" : "Soft Blur"}
                  </button>
                );
              })()}

              <div className="flex items-center gap-0.5 border-l border-white/15 pl-1">
                <button
                  type="button"
                  title="Bring to front"
                  onClick={() => onBringToFront(new Set([singleSelected.id]))}
                  className="w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center text-white/75 hover:text-white"
                >
                  <TbStackFront size={13} />
                </button>
                <button
                  type="button"
                  title="Duplicate (Ctrl+D)"
                  onClick={() => onDuplicateItem(singleSelected)}
                  className="w-6 h-6 rounded-md hover:bg-white/10 flex items-center justify-center text-white/75 hover:text-white"
                >
                  <IoCopyOutline size={13} />
                </button>
                <button
                  type="button"
                  title="Delete"
                  onClick={() => onDeleteItem(singleSelected)}
                  className="w-6 h-6 rounded-md hover:bg-red-500/25 flex items-center justify-center text-white/75 hover:text-red-300"
                >
                  <IoTrashOutline size={13} />
                </button>
              </div>
            </div>
          );
        })()}

        {editingItem && (
          <textarea
            key={editingItem.id}
            autoFocus
            value={editingTextDraft}
            onChange={(e) => {
              setEditingTextDraft(e.target.value);
              // Grow both width (up to canvas margin) and height live on every keystroke so the
              // text box expands smoothly as you type — matching Figma/Canva with no scrollbar.
              setLiveImages(
                doc.images.map((item) =>
                  item.id === editingItem.id && item.kind === "text"
                    ? growTextItemToFitContent(
                        { ...item, text: e.target.value },
                        { growWidth: true, maxWidth: textMaxAutoWidth }
                      )
                    : item
                )
              );
            }}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={commitTextEdit}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                cancelTextEdit();
              }
              // Enter is deliberately left alone - see this component's editingTextId doc comment.
            }}
            spellCheck={false}
            style={{
              position: "absolute",
              left: (padding + editingItem.x) * zoom,
              top: (padding + editingItem.y) * zoom,
              width: editingItem.width * zoom,
              height: editingItem.height * zoom,
              transform: `rotate(${editingItem.rotation}rad)`,
              transformOrigin: "center",
              padding: editingItem.padding * zoom,
              fontSize: editingItem.fontSize * zoom,
              fontFamily: editingItem.fontFamily,
              fontWeight: editingItem.fontWeight,
              fontStyle: editingItem.fontStyle,
              textAlign: editingItem.textAlign,
              lineHeight: editingItem.lineHeight ?? 1.25,
              letterSpacing: editingItem.letterSpacing ? `${editingItem.letterSpacing * zoom}px` : undefined,
              textTransform: editingItem.textTransform && editingItem.textTransform !== "none" ? editingItem.textTransform : undefined,
              // Invisible text/background on purpose - liveImages (see onChange) restages the same
              // draft into the canvas underneath on every keystroke, which already renders it with
              // the item's real font/color/background/corner-radius. This overlay exists only to
              // capture keystrokes/IME/selection at the right screen position - color: transparent
              // keeps its own (unstyled, unclipped) text invisible while the caret and native
              // selection highlight stay visible, so there's no double-rendered or mismatched text
              // flashing on top of the real one.
              color: "transparent",
              caretColor: editingItem.color,
              background: "transparent",
              border: "none",
              outline: "none",
              resize: "none",
              overflow: "hidden",
              whiteSpace: "pre-wrap",
              boxSizing: "border-box",
            }}
          />
        )}

        {removingBackgroundId && (() => {
          const item = doc.images.find((img) => img.id === removingBackgroundId);
          if (!item) return null;
          const cornerRadius = ((item as BoardImage).cornerRadius ?? 0) * zoom;
          return (
            <div
              style={{
                position: "absolute",
                left: (padding + item.x) * zoom,
                top: (padding + item.y) * zoom,
                width: item.width * zoom,
                height: item.height * zoom,
                transform: `rotate(${item.rotation}rad)`,
                transformOrigin: "center",
                pointerEvents: "none",
                borderRadius: cornerRadius,
                overflow: "hidden",
                zIndex: 40,
              }}
              className="flex flex-col items-center justify-center select-none animate-[boardBgRemovalPulse_2s_ease-in-out_infinite]"
            >
              <style>{`
                @keyframes boardBgRemovalPulse {
                  0%, 100% { background-color: rgba(59, 130, 246, 0.28); box-shadow: 0 0 24px rgba(59, 130, 246, 0.6), inset 0 0 16px rgba(59, 130, 246, 0.4); }
                  33% { background-color: rgba(168, 85, 247, 0.38); box-shadow: 0 0 32px rgba(168, 85, 247, 0.7), inset 0 0 22px rgba(168, 85, 247, 0.45); }
                  66% { background-color: rgba(236, 72, 153, 0.32); box-shadow: 0 0 28px rgba(236, 72, 153, 0.65), inset 0 0 18px rgba(236, 72, 153, 0.4); }
                }
                @keyframes boardBgRemovalScan {
                  0% { top: 0%; opacity: 0.2; }
                  50% { opacity: 1; }
                  100% { top: 100%; opacity: 0.2; }
                }
              `}</style>
              <div className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_12px_#22d3ee] animate-[boardBgRemovalScan_1.8s_ease-in-out_infinite]" />
              <div className="relative z-10 pointer-events-auto flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-full bg-neutral-900/90 backdrop-blur-md text-white text-xs font-medium shadow-2xl border border-white/20">
                <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-cyan-400 rounded-full animate-spin shrink-0" />
                <span>Removing background…</span>
                {onCancelRemoveBackground && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCancelRemoveBackground();
                    }}
                    title="Cancel background removal (Esc)"
                    className="ml-0.5 px-2.5 py-0.5 rounded-full bg-white/15 hover:bg-red-500/80 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>

      {contextMenu &&
        createPortal(
          <div
            ref={contextMenuRef}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: clampedMenuPos ? clampedMenuPos.top : contextMenu.y,
              left: clampedMenuPos ? clampedMenuPos.left : contextMenu.x,
              visibility: clampedMenuPos ? "visible" : "hidden",
            }}
            className="w-56 max-h-[calc(100vh-24px)] overflow-y-auto py-1 rounded-xl bg-white/95 dark:bg-neutral-800/95 backdrop-blur-md border border-neutral-200/80 dark:border-neutral-700/80 shadow-xl ring-1 ring-black/5 z-[9999]"
          >
            {contextMenu.item.kind === "image" && (
              <>
                {(onOpenRelight || onAutoRestoreImage || onSunGlarePresetImage || onToggleDeglare) && (
                  <>
                    <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                      Lighting &amp; Restore
                    </div>
                    {onOpenRelight && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenRelight(contextMenu.item as BoardImage);
                          setContextMenu(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/15 transition-colors"
                      >
                        <IoBulbOutline size={15} className="shrink-0" />
                        Relight Studio (3D Lights)
                      </button>
                    )}
                    {onToggleDeglare && (
                      <button
                        type="button"
                        onClick={() => {
                          onToggleDeglare(contextMenu.item as BoardImage);
                          setContextMenu(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/15 transition-colors"
                      >
                        <IoBrushOutline size={15} className="shrink-0" />
                        Remove light ray brush
                      </button>
                    )}
                    {onAutoRestoreImage && (
                      <button
                        type="button"
                        onClick={() => {
                          onAutoRestoreImage(contextMenu.item as BoardImage);
                          setContextMenu(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                      >
                        <IoSparklesOutline size={15} className="shrink-0 text-neutral-500 dark:text-neutral-400" />
                        Fix &amp; Restore (Crystal Clear)
                      </button>
                    )}
                    {onSunGlarePresetImage && (
                      <button
                        type="button"
                        onClick={() => {
                          onSunGlarePresetImage(contextMenu.item as BoardImage);
                          setContextMenu(null);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                      >
                        <IoSunnyOutline size={15} className="shrink-0 text-neutral-500 dark:text-neutral-400" />
                        Sun glare fix
                      </button>
                    )}
                    <div className="my-1 border-t border-neutral-100 dark:border-neutral-700/70" />
                  </>
                )}
                {onFitImageToCanvas && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onFitImageToCanvas(contextMenu.item as BoardImage, "fit");
                        setContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                    >
                      <IoExpandOutline size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                      Fit to canvas
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onFitImageToCanvas(contextMenu.item as BoardImage, "fill");
                        setContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                    >
                      <IoExpandOutline size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                      Fill canvas
                    </button>
                    <div className="my-1 border-t border-neutral-100 dark:border-neutral-700/70" />
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onReplaceImage(contextMenu.item as BoardImage);
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                >
                  <IoSwapHorizontalOutline size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                  Replace image
                </button>
                {onRemoveBackground && (
                  <button
                    type="button"
                    onClick={() => {
                      onRemoveBackground(contextMenu.item as BoardImage);
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                  >
                    <TbScissors size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                    Remove background
                  </button>
                )}
                {onToggleRefineCutout && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleRefineCutout(contextMenu.item as BoardImage);
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors"
                  >
                    <TbEraser size={15} className="shrink-0" />
                    Refine cutout mask (Restore / Erase)
                  </button>
                )}
                {onDownloadImage && (
                  <button
                    type="button"
                    onClick={() => {
                      onDownloadImage(contextMenu.item as BoardImage);
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
                  >
                    <IoDownloadOutline size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
                    Download image
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => {
                onDuplicateItem(contextMenu.item);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <IoCopyOutline size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
              Duplicate
            </button>
            <button
              type="button"
              onClick={() => {
                onBringToFront(new Set([contextMenu.item.id]));
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <TbStackFront size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
              Bring to front
            </button>
            <button
              type="button"
              onClick={() => {
                onSendToBack(new Set([contextMenu.item.id]));
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700/70 transition-colors"
            >
              <TbStackBack size={15} className="shrink-0 text-neutral-400 dark:text-neutral-500" />
              Send to back
            </button>
            <div className="my-1 border-t border-neutral-100 dark:border-neutral-700/70" />
            <button
              type="button"
              onClick={() => {
                onDeleteItem(contextMenu.item);
                setContextMenu(null);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2 text-left whitespace-nowrap text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
            >
              <IoTrashOutline size={15} className="shrink-0" />
              Delete{" "}
              {contextMenu.item.kind === "text"
                ? "text"
                : contextMenu.item.kind === "blur"
                  ? "blur"
                  : contextMenu.item.kind === "shape"
                    ? "shape"
                    : "image"}
            </button>
          </div>,
          document.body
        )}
    </>
  );
};


// Converts a group-resize pointer position into a scale factor: how far the dragged corner has
// moved from the anchor, relative to how far it started - used identically for both axes (see
// handlePointerMove's two calls). Floors the magnitude (not the sign - dragging back past the
// anchor is allowed to flip the group) so a bbox with near-zero width/height at drag start, or a
// drag pulled almost onto the anchor point, can't collapse the whole selection to nothing.
const MIN_GROUP_SCALE = 0.05;
function groupResizeScale(startCornerCoord: number, anchorCoord: number, currentCoord: number): number {
  const startDist = startCornerCoord - anchorCoord;
  if (Math.abs(startDist) < 1) return 1;
  const scale = (currentCoord - anchorCoord) / startDist;
  return (scale < 0 ? -1 : 1) * Math.max(MIN_GROUP_SCALE, Math.abs(scale));
}

// Plain AABB overlap test - used by the marquee-select move handler to decide which items' own
// (rotated) bounding boxes fall inside the drag rectangle. Both rects are already axis-aligned in
// canvas-buffer space (an item's rect comes from groupBoundingBox([item]), which already accounts
// for rotation), so a simple separating-axis check is all this needs.
function rectsIntersect(a: GroupBounds, b: GroupBounds): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

// Collects every snap-worthy line for a move drag: each non-dragged item's own left/center/right
// (x) and top/center/bottom (y) edges, plus the canvas's own left/center/right and top/center/
// bottom - so a dragged item can snap flush with either another item or the board itself. Used by
// handlePointerMove's "move" branch, recomputed fresh every pointer move (cheap - board item counts
// are small, and only "other" items are considered, not the dragged selection itself).
function computeSnapTargets(others: BoardItem[], canvasWidth: number, canvasHeight: number): { x: number[]; y: number[] } {
  const x: number[] = [0, canvasWidth / 2, canvasWidth];
  const y: number[] = [0, canvasHeight / 2, canvasHeight];
  for (const item of others) {
    const box = groupBoundingBox([item]);
    x.push(box.x, box.x + box.width / 2, box.x + box.width);
    y.push(box.y, box.y + box.height / 2, box.y + box.height);
  }
  return { x, y };
}

// Finds the single closest snap target per axis (if any is within `threshold`) for a dragged
// group's bounding box, checking its own left/center/right against every x target and its top/
// center/bottom against every y target. Returns the extra (dx, dy) to add on top of the raw pointer
// delta to land exactly on that target, plus the target's own position for drawing a guide line -
// null on an axis with nothing close enough to snap to.
function snapMoveDelta(
  draggedBox: GroupBounds,
  targets: { x: number[]; y: number[] },
  threshold: number
): { dx: number; dy: number; guideX: number | null; guideY: number | null } {
  const candidatesX = [draggedBox.x, draggedBox.x + draggedBox.width / 2, draggedBox.x + draggedBox.width];
  const candidatesY = [draggedBox.y, draggedBox.y + draggedBox.height / 2, draggedBox.y + draggedBox.height];

  let dx = 0;
  let bestDistX = threshold;
  let guideX: number | null = null;
  for (const cx of candidatesX) {
    for (const tx of targets.x) {
      const dist = Math.abs(cx - tx);
      if (dist < bestDistX) {
        bestDistX = dist;
        dx = tx - cx;
        guideX = tx;
      }
    }
  }

  let dy = 0;
  let bestDistY = threshold;
  let guideY: number | null = null;
  for (const cy of candidatesY) {
    for (const ty of targets.y) {
      const dist = Math.abs(cy - ty);
      if (dist < bestDistY) {
        bestDistY = dist;
        dy = ty - cy;
        guideY = ty;
      }
    }
  }

  return { dx, dy, guideX, guideY };
}

// Rotation-angle snapping (radians) - separate from the edge/center position snapping above, but
// the same idea applied to angle instead of x/y: rounds to the nearest 15deg increment whenever
// the raw angle is already close, so "make this level" or "make this exactly 45deg" doesn't need
// pixel-perfect pointer precision. Used by both single-item rotate (applyRotate's own absolute
// pointer-angle result) and group rotate (the delta angle applyGroupRotate orbits every item by).
const ROTATION_SNAP_INCREMENT = Math.PI / 12; // 15deg
const ROTATION_SNAP_THRESHOLD = (3 * Math.PI) / 180; // ~3deg
function snapAngle(angle: number): number {
  const nearest = Math.round(angle / ROTATION_SNAP_INCREMENT) * ROTATION_SNAP_INCREMENT;
  return Math.abs(angle - nearest) <= ROTATION_SNAP_THRESHOLD ? nearest : angle;
}

export default BoardCanvas;
