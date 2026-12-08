// components/pdf/PdfPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import { AnnotationObject, AnnotationTool, CommentObject, HighlightObject, PdfRect, Pt, StrokeObject, TextAlign, TextColorRun, TextObject, TextRange } from "../../utils/pdfAnnotationTypes";
import {
  clearCanvas,
  devicePointToPdfPoint,
  findCommentObjectAt,
  findImageObjectAt,
  findInkObjectAt,
  findTextObjectAt,
  makeCommentObject,
  makeHighlightObject,
  makeTextObject,
  measureTextBlock,
  pdfPointToDevicePoint,
  renderObject,
  renderPageObjects,
  TextLine,
  translateInkObject,
} from "../../handlers/pdfAnnotationHandlers";
import useStrokeCapture from "../../hooks/useStrokeCapture";
import { PageRenderCache } from "../../hooks/usePageRenderCache";
import { preloadImage } from "../../utils/imageObjectCache";
import TextNoteEditor from "./TextNoteEditor";
import ImageAnnotationEditor from "./ImageAnnotationEditor";
import InkSelectionEditor from "./InkSelectionEditor";
import PdfTextLayer from "./PdfTextLayer";
import CommentLayer from "./CommentLayer";
import { CommentComposer, SelectionMenu } from "./TextSelectionActions";
import usePdfTextSelection, { PageTextSelection } from "../../hooks/usePdfTextSelection";
import useCanvasRestoreTick from "../../hooks/useCanvasRestoreTick";

const TEXT_NOTE_DEFAULT_WIDTH_PDF = 160;
const INK_SELECT_TOLERANCE_DEVICE_PX = 6; // how close (beyond the line's own width) a tap must land to pick up a stroke
const DRAG_THRESHOLD_DEVICE_PX = 5; // below this, a pointerdown+up on a note is a tap (edit), not a drag (move)

interface PdfPageProps {
  pdfDoc: PDFDocumentProxy;
  pageIndex: number; // 0-based
  numPages: number;
  zoom: number;
  cache: PageRenderCache;
  objects: AnnotationObject[];
  tool: AnnotationTool | null;
  color: string;
  width: number;
  textFontSize: number;
  eraserRadius: number;
  interactive: boolean;
  // The one image or pen/highlighter stroke showing selection chrome (Select mode).
  selectedObjectId: string | null;
  onSelectObject: (id: string | null) => void;
  onStrokeComplete: (object: AnnotationObject) => void;
  onObjectEdit: (before: AnnotationObject, after: AnnotationObject) => void;
  onObjectDelete: (object: AnnotationObject) => void;
  onEraseBegin: (pageIndex: number) => void;
  onEraseAt: (pageIndex: number, point: Pt, radiusInPdfUnits: number) => void;
  onEraseEnd: () => void;
  // A comment picked from the Comments panel. Whichever page holds it opens it once rendered.
  focusComment?: { id: string; nonce: number } | null;
  // Read selected text aloud using Briefcast's offline AI voice.
  onReadSelection?: (text: string, pageIndex: number, yFraction: number, pdfRects: PdfRect[]) => void;
  // Color used when highlighting selected text directly from the selection popover.
  highlighterColor?: string;
  onHighlightColorChange?: (color: string) => void;
  // Full-text search matches on this page (rendered as yellow / active-orange highlight boxes).
  searchMatches?: { id: string; rects: PdfRect[]; active: boolean }[];
  // Active Read Aloud passage rects on this page (rendered as a subtle blue highlight overlay).
  readAloudRects?: PdfRect[] | null;
}

// Local, not-yet-persisted state for the text note currently being typed/edited on this page.
// Nothing is written to the annotation store until the session resolves (commit or cancel) —
// see commitEditingText below.
interface EditingTextState {
  id: string;
  isNew: boolean;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

// One page = three stacked, identically-sized canvases: the pdf.js render target (bottom),
// the committed ink overlay (middle, redrawn from `objects`), and a scratch canvas for the
// in-progress stroke (top, owned by useStrokeCapture). All three get the exact same
// DPR-aware sizing recipe so ink stays pixel-aligned with page content.
//
// This component does NOT remount per page (no `key` on it in PdfAnnotator) — the page/overlay/
// scratch canvases persist across navigation, and the actual bitmap comes from `cache` (a
// LRU-capped render cache shared for the whole document's lifetime) rather than a fresh
// `page.render()` every time. Flipping back to an already-visited page is a synchronous
// `drawImage` instead of a full re-rasterize.
const PdfPage: React.FC<PdfPageProps> = ({
  pdfDoc,
  pageIndex,
  numPages,
  zoom,
  cache,
  objects,
  tool,
  color,
  width,
  textFontSize,
  eraserRadius,
  interactive,
  selectedObjectId,
  onSelectObject,
  onStrokeComplete,
  onObjectEdit,
  onObjectDelete,
  onEraseBegin,
  onEraseAt,
  onEraseEnd,
  focusComment,
  onReadSelection,
  highlighterColor = "#ffd43b",
  onHighlightColorChange,
  searchMatches,
  readAloudRects,
}) => {
  const pageWrapperRef = useRef<HTMLDivElement>(null);
  const pageCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement>(null);

  const [viewport, setViewport] = useState<PageViewport | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [textLines, setTextLines] = useState<TextLine[] | null>(null);
  const [editingText, setEditingText] = useState<EditingTextState | null>(null);
  // Set for the duration of a note drag so the overlay redraw (below) can exclude it — the live,
  // cursor-following position is drawn on the scratch canvas instead, same "only redraw what's
  // actually moving" approach useStrokeCapture uses for in-progress strokes.
  const [draggingTextId, setDraggingTextId] = useState<string | null>(null);
  // Bumped whenever an image object referenced by `objects` finishes decoding, purely to give the
  // overlay-redraw effect below a reason to re-run — renderImageObject silently no-ops until the
  // image is in the decoded-image cache (see imageObjectCache.ts), so the first render after an
  // image is added/loaded is otherwise a blank canvas until *something* else changes.
  const [imageVersion, setImageVersion] = useState<number>(0);

  // Read by the click handler / commit logic below without needing to be effect dependencies —
  // both change far more often than "is the text-tool click listener even attached" should.
  const objectsRef = useRef(objects);
  const editingTextRef = useRef(editingText);
  useEffect(() => {
    objectsRef.current = objects;
  }, [objects]);
  useEffect(() => {
    editingTextRef.current = editingText;
  }, [editingText]);

  // The *live* content of whatever note is being edited — text, base color, and per-range
  // color/bold/italic. TextNoteEditor owns its own reactive copy of all of this locally (it needs
  // that to drive its live colored/styled backdrop preview), and reports the full bundle up here
  // via onContentChange after every change (keystroke, color pick, bold/italic toggle). These
  // stay refs rather than PdfPage's own state — PdfPage itself never needs to react to them, only
  // read the latest values once, at commit time — so staging them here costs nothing per
  // keystroke, unlike editingText (which does need to be reactive, for position/size).
  const liveTextRef = useRef<string>("");
  const liveColorRef = useRef<string>("");
  const liveBackgroundColorRef = useRef<string | undefined>(undefined);
  const liveColorRunsRef = useRef<TextColorRun[]>([]);
  const liveBoldRunsRef = useRef<TextRange[]>([]);
  const liveItalicRunsRef = useRef<TextRange[]>([]);
  const liveTextAlignRef = useRef<TextAlign>("left");
  const canvasRestoreTick = useCanvasRestoreTick();

  // Text selection -> comment flow (Select mode only). `textSelection` is the live native selection
  // on this page; `commentDraft` is a snapshot of it taken when "Comment" is pressed, since the
  // native selection itself is cleared the moment focus moves into the composer.
  const [textSelection, clearTextSelection] = usePdfTextSelection(pageWrapperRef, viewport, interactive && tool === null);
  const [commentDraft, setCommentDraft] = useState<PageTextSelection | null>(null);
  const [openCommentId, setOpenCommentId] = useState<string | null>(null);
  const comments = useMemo(() => objects.filter((o): o is CommentObject => o.type === "comment"), [objects]);

  useEffect(() => {
    let cancelled = false;
    setViewport(null);
    setRenderError(null);

    cache
      .getPage(pdfDoc, pageIndex, zoom)
      .then(({ canvas: srcCanvas, viewport: vp, dpr }) => {
        if (cancelled) return;

        // The overlay/scratch canvases need CSS-pixel-space drawing (matching viewport units) for
        // ink math, so they get the usual scale(dpr, dpr) transform. The page canvas is just a
        // one-shot blit target for the cached bitmap and is sized identically but left at the
        // identity transform so drawImage below copies pixels 1:1, with no extra scaling.
        for (const canvas of [overlayCanvasRef.current, scratchCanvasRef.current]) {
          if (!canvas) continue;
          canvas.width = srcCanvas.width;
          canvas.height = srcCanvas.height;
          canvas.style.width = `${vp.width}px`;
          canvas.style.height = `${vp.height}px`;
          const ctx = canvas.getContext("2d");
          ctx?.setTransform(1, 0, 0, 1, 0, 0);
          ctx?.scale(dpr, dpr);
        }

        const pageCanvas = pageCanvasRef.current;
        if (pageCanvas) {
          pageCanvas.width = srcCanvas.width;
          pageCanvas.height = srcCanvas.height;
          pageCanvas.style.width = `${vp.width}px`;
          pageCanvas.style.height = `${vp.height}px`;
          const pageCtx = pageCanvas.getContext("2d");
          pageCtx?.setTransform(1, 0, 0, 1, 0, 0);
          pageCtx?.drawImage(srcCanvas, 0, 0);
        }

        setViewport(vp);
        cache.prefetchNeighbors(pdfDoc, pageIndex, zoom, numPages);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error("Failed to render PDF page:", err);
        setRenderError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
    };
    // canvasRestoreTick: a pure redraw trigger, see useCanvasRestoreTick.
  }, [pdfDoc, pageIndex, zoom, numPages, cache, canvasRestoreTick]);

  // Text geometry for the highlighter's auto-height snapping. Deliberately a separate effect
  // keyed only on [pdfDoc, pageIndex] (not zoom) — text positions are already in zoom-independent
  // PDF page-space, so there's no need to re-extract them every time the user zooms. `cache`
  // itself already avoids re-extracting on revisits; this just wires the result into state.
  useEffect(() => {
    let cancelled = false;
    setTextLines(null);
    cache
      .getTextLines(pdfDoc, pageIndex)
      .then((lines) => {
        if (!cancelled) setTextLines(lines);
      })
      .catch((err) => {
        console.error("Failed to extract PDF text content:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageIndex, cache]);

  // Decodes any image object's data URL into a cached HTMLImageElement (renderObject/
  // renderImageObject can only draw synchronously from that cache — see imageObjectCache.ts).
  // Bumping imageVersion on resolve is what makes the overlay-redraw effect below pick the newly-
  // decoded image up, since `objects` itself doesn't change just because a decode finished.
  useEffect(() => {
    let cancelled = false;
    for (const object of objects) {
      if (object.type !== "image") continue;
      preloadImage(object.src)
        .then(() => {
          if (!cancelled) setImageVersion((v) => v + 1);
        })
        .catch((err) => console.error("Failed to decode image annotation:", err));
    }
    return () => {
      cancelled = true;
    };
  }, [objects]);

  // Redraw the committed ink overlay whenever the page's stored objects or viewport change
  // (e.g. after a stroke, an undo/redo, an erase, or a text note being added/edited/moved).
  // The object currently being dragged, and the currently-selected image (manipulated live via
  // ImageAnnotationEditor's DOM overlay below), are excluded — their live position/size/rotation
  // is shown elsewhere, so they don't appear twice while a drag/resize/rotate is in progress.
  useEffect(() => {
    if (!viewport) return;
    const canvas = overlayCanvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!ctx || !canvas) return;
    clearCanvas(ctx, canvas);
    const visibleObjects = objects.filter((o) => o.id !== draggingTextId && o.id !== selectedObjectId);
    renderPageObjects(ctx, visibleObjects, viewport, viewport.scale);
    // imageVersion isn't read directly but is exactly what should trigger a redraw once a
    // previously-undecoded image finishes loading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewport, objects, draggingTextId, selectedObjectId, imageVersion]);

  // Resolves whatever text session is currently open: commits it to the store (add / edit /
  // delete-if-cleared-to-empty) or discards it if nothing meaningful changed. Nothing is written
  // to the store while typing — only here, once the session actually ends. Position/font-size
  // (from the move/resize handles) are staged in `editingText` state the same way text is staged
  // in liveTextRef, and only land in the store here too — so a drag mid-creation, before the note
  // even exists yet, works for free instead of needing its own persistence path.
  const commitEditingText = useCallback((): void => {
    const session = editingTextRef.current;
    if (!session) return;
    // Synchronous guard, not just the setEditingText(null) below: two effects (tool-change and
    // page-change cleanup) can both call this in the same tick, before a re-render has had a
    // chance to flow the null back into editingTextRef via its own sync effect. Without this,
    // the second call would still see the "old" session and commit it a second time.
    editingTextRef.current = null;
    setEditingText(null);

    const text = liveTextRef.current;
    const color = liveColorRef.current;
    const backgroundColor = liveBackgroundColorRef.current;
    const colorRuns = liveColorRunsRef.current;
    const boldRuns = liveBoldRunsRef.current;
    const italicRuns = liveItalicRunsRef.current;
    const textAlign = liveTextAlignRef.current;
    const isEmpty = text.trim().length === 0;

    if (session.isNew) {
      if (isEmpty) return; // never existed — nothing to do
      const { height } = measureTextBlock(text, session.fontSize, session.width);
      const object = makeTextObject(pageIndex, session.x, session.y, text, color, session.fontSize, session.width, height);
      onStrokeComplete({
        ...object,
        backgroundColor,
        colorRuns: colorRuns.length > 0 ? colorRuns : undefined,
        boldRuns: boldRuns.length > 0 ? boldRuns : undefined,
        italicRuns: italicRuns.length > 0 ? italicRuns : undefined,
        textAlign: textAlign !== "left" ? textAlign : undefined,
      });
      return;
    }

    const original = objectsRef.current.find((o): o is TextObject => o.type === "text" && o.id === session.id);
    if (!original) return;

    if (isEmpty) {
      onObjectDelete(original);
      return;
    }

    const moved = session.x !== original.x || session.y !== original.y;
    const resized = session.fontSize !== original.fontSize || session.width !== original.width;
    const recolored = color !== original.color || backgroundColor !== original.backgroundColor;
    const realigned = textAlign !== (original.textAlign ?? "left");
    const runsChanged =
      JSON.stringify(colorRuns) !== JSON.stringify(original.colorRuns ?? []) ||
      JSON.stringify(boldRuns) !== JSON.stringify(original.boldRuns ?? []) ||
      JSON.stringify(italicRuns) !== JSON.stringify(original.italicRuns ?? []);
    if (text !== original.text || moved || resized || recolored || realigned || runsChanged) {
      const { height } = measureTextBlock(text, session.fontSize, session.width);
      onObjectEdit(original, {
        ...original,
        text,
        x: session.x,
        y: session.y,
        fontSize: session.fontSize,
        width: session.width,
        height,
        color,
        backgroundColor,
        colorRuns: colorRuns.length > 0 ? colorRuns : undefined,
        boldRuns: boldRuns.length > 0 ? boldRuns : undefined,
        italicRuns: italicRuns.length > 0 ? italicRuns : undefined,
        textAlign: textAlign !== "left" ? textAlign : undefined,
        updatedAt: Date.now(),
      });
    }
  }, [pageIndex, onStrokeComplete, onObjectEdit, onObjectDelete]);

  const cancelEditingText = useCallback((): void => {
    setEditingText(null); // nothing was ever written to the store, so cancelling is just this
  }, []);

  // TextNoteEditor computes/owns all the live editing state itself (needed for its own colored
  // backdrop preview — see its component comment) and reports the full bundle here after every
  // change; this just stages it in refs for commitEditingText to read later. Stable (empty deps)
  // so TextNoteEditor's reporting effect doesn't re-fire on every PdfPage render.
  const handleNoteContentChange = useCallback(
    (
      text: string,
      color: string,
      backgroundColor: string | undefined,
      colorRuns: TextColorRun[],
      boldRuns: TextRange[],
      italicRuns: TextRange[],
      textAlign: TextAlign
    ): void => {
      liveTextRef.current = text;
      liveColorRef.current = color;
      liveBackgroundColorRef.current = backgroundColor;
      liveColorRunsRef.current = colorRuns;
      liveBoldRunsRef.current = boldRuns;
      liveTextAlignRef.current = textAlign;
      liveItalicRunsRef.current = italicRuns;
    },
    []
  );

  // Live position/size updates from the editor's drag/resize handles land in `editingText` state
  // (not the store) — see the commitEditingText doc comment above for why.
  const handleNoteMoveEnd = useCallback(
    (newLeftDevicePx: number, newTopDevicePx: number): void => {
      if (!viewport) return;
      const pdfPoint = devicePointToPdfPoint(viewport, newLeftDevicePx, newTopDevicePx, 1);
      setEditingText((prev) => (prev ? { ...prev, x: pdfPoint.x, y: pdfPoint.y } : prev));
    },
    [viewport]
  );

  const handleNoteResizeEnd = useCallback(
    (newFontSizeDevicePx: number): void => {
      if (!viewport) return;
      setEditingText((prev) => (prev ? { ...prev, fontSize: newFontSizeDevicePx / viewport.scale } : prev));
    },
    [viewport]
  );

  const handleNoteWidthResizeEnd = useCallback(
    (newWidthDevicePx: number): void => {
      if (!viewport) return;
      setEditingText((prev) => (prev ? { ...prev, width: newWidthDevicePx / viewport.scale } : prev));
    },
    [viewport]
  );

  // Text tool: tap an existing note to edit it, tap empty space to place a new one, or press
  // and drag an existing note to move it. All three share one pointer-based state machine
  // (rather than the native `click` event) because dragging needs an explicit, measured
  // tap-vs-drag threshold — relying on the browser's own click-suppression heuristic wouldn't
  // give us the in-progress drag position needed for the live preview below.
  useEffect(() => {
    const canvas = scratchCanvasRef.current;
    if (!canvas || tool !== "text" || !interactive || !viewport) return;

    let phase: "idle" | "pending" | "dragging" = "idle";
    let pointerId: number | null = null;
    let hitObject: TextObject | null = null; // the note under the initial pointerdown, if any
    let grabOffset = { dx: 0, dy: 0 }; // pointerdown position minus the note's x,y, in PDF space
    let startClientPoint = { x: 0, y: 0 };
    let lastPdfPoint: Pt = { x: 0, y: 0, pressure: 1 };
    let rafId: number | null = null;

    const localToPdf = (e: PointerEvent): Pt => {
      const rect = canvas.getBoundingClientRect();
      return devicePointToPdfPoint(viewport, e.clientX - rect.left, e.clientY - rect.top, 1);
    };

    const drawDragPreview = (): void => {
      rafId = null;
      const ctx = canvas.getContext("2d");
      if (!ctx || !hitObject) return;
      clearCanvas(ctx, canvas);
      const preview: TextObject = { ...hitObject, x: lastPdfPoint.x - grabOffset.dx, y: lastPdfPoint.y - grabOffset.dy };
      renderObject(ctx, preview, viewport, viewport.scale);
    };

    const scheduleDragRedraw = (): void => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(drawDragPreview);
    };

    // A tap that didn't turn into a drag: open the note that was under the pointer, or start a
    // new one if there wasn't one. (Any previously-open session was already resolved back in
    // handlePointerDown, before tap-vs-drag was even decided.)
    const openEditorAt = (pdfPoint: Pt, existing: TextObject | null): void => {
      if (existing) {
        liveTextRef.current = existing.text;
        liveColorRef.current = existing.color;
        liveBackgroundColorRef.current = existing.backgroundColor;
        liveColorRunsRef.current = existing.colorRuns ?? [];
        liveBoldRunsRef.current = existing.boldRuns ?? [];
        liveItalicRunsRef.current = existing.italicRuns ?? [];
        liveTextAlignRef.current = existing.textAlign ?? "left";
        setEditingText({
          id: existing.id,
          isNew: false,
          x: existing.x,
          y: existing.y,
          width: existing.width,
          fontSize: existing.fontSize,
        });
      } else {
        liveTextRef.current = "";
        liveColorRef.current = color;
        liveBackgroundColorRef.current = undefined;
        liveColorRunsRef.current = [];
        liveBoldRunsRef.current = [];
        liveItalicRunsRef.current = [];
        liveTextAlignRef.current = "left";
        setEditingText({
          id: crypto.randomUUID(),
          isNew: true,
          x: pdfPoint.x,
          y: pdfPoint.y,
          width: TEXT_NOTE_DEFAULT_WIDTH_PDF,
          fontSize: textFontSize,
        });
      }
    };

    const handlePointerDown = (e: PointerEvent): void => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Deliberately no preventDefault() here — this used to call it unconditionally, which (for
      // mouse input) can suppress the browser's default "blur the currently focused element"
      // behavior, meaning a currently-open note's textarea wouldn't blur when clicking elsewhere
      // to place/select another note. Not needed anyway: it's only useful once a drag is
      // confirmed (see handlePointerMove), to stop incidental text selection during the drag.
      //
      // Resolve any note already open for editing before starting a new tap/drag on a
      // *different* note — otherwise dragging note B while note A is still mid-edit would
      // leave A's editor open and untouched through the whole gesture.
      commitEditingText();
      const pdfPoint = localToPdf(e);
      hitObject = findTextObjectAt(objectsRef.current, pdfPoint);
      grabOffset = hitObject ? { dx: pdfPoint.x - hitObject.x, dy: pdfPoint.y - hitObject.y } : { dx: 0, dy: 0 };
      lastPdfPoint = pdfPoint;
      startClientPoint = { x: e.clientX, y: e.clientY };
      phase = "pending";
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
    };

    const handlePointerMove = (e: PointerEvent): void => {
      if (phase === "idle" || e.pointerId !== pointerId) return;
      lastPdfPoint = localToPdf(e);

      if (phase === "pending") {
        const movedPx = Math.hypot(e.clientX - startClientPoint.x, e.clientY - startClientPoint.y);
        if (movedPx < DRAG_THRESHOLD_DEVICE_PX) return;
        if (!hitObject) return; // dragging empty space isn't a thing here — stay pending, then no-op on release
        phase = "dragging";
        e.preventDefault(); // now that it's a confirmed drag, stop incidental text selection etc.
        setDraggingTextId(hitObject.id);
      }

      scheduleDragRedraw();
    };

    const finishGesture = (): void => {
      if (pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }

      if (phase === "dragging" && hitObject) {
        const ctx = canvas.getContext("2d");
        if (ctx) clearCanvas(ctx, canvas);
        const moved: TextObject = {
          ...hitObject,
          x: lastPdfPoint.x - grabOffset.dx,
          y: lastPdfPoint.y - grabOffset.dy,
          updatedAt: Date.now(),
        };
        onObjectEdit(hitObject, moved);
        setDraggingTextId(null);
      } else if (phase === "pending") {
        openEditorAt(lastPdfPoint, hitObject);
      }

      phase = "idle";
      hitObject = null;
      pointerId = null;
    };

    // A cancelled gesture (e.g. the OS interrupts it) aborts rather than commits — just clear
    // whatever the live preview drew, don't touch the store.
    const abortGesture = (): void => {
      if (pointerId !== null && canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      const ctx = canvas.getContext("2d");
      if (ctx) clearCanvas(ctx, canvas);
      setDraggingTextId(null);
      phase = "idle";
      hitObject = null;
      pointerId = null;
    };

    canvas.addEventListener("pointerdown", handlePointerDown);
    canvas.addEventListener("pointermove", handlePointerMove);
    canvas.addEventListener("pointerup", finishGesture);
    canvas.addEventListener("pointercancel", abortGesture);
    return () => {
      canvas.removeEventListener("pointerdown", handlePointerDown);
      canvas.removeEventListener("pointermove", handlePointerMove);
      canvas.removeEventListener("pointerup", finishGesture);
      canvas.removeEventListener("pointercancel", abortGesture);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [tool, interactive, viewport, pageIndex, color, textFontSize, commitEditingText, onObjectEdit]);

  const handleStartComment = useCallback((): void => {
    if (!textSelection) return;
    setCommentDraft(textSelection);
    setOpenCommentId(null);
    clearTextSelection();
  }, [textSelection, clearTextSelection]);

  const handleSubmitComment = useCallback(
    (text: string): void => {
      if (!commentDraft) return;
      onStrokeComplete(makeCommentObject(pageIndex, commentDraft.pdfRects, commentDraft.text, text));
      setCommentDraft(null);
    },
    [commentDraft, pageIndex, onStrokeComplete]
  );

  const handleCancelComment = useCallback((): void => setCommentDraft(null), []);

  const handleCommentEdit = useCallback((before: CommentObject, after: CommentObject): void => onObjectEdit(before, after), [onObjectEdit]);
  const handleCommentDelete = useCallback((comment: CommentObject): void => onObjectDelete(comment), [onObjectDelete]);

  // Comment UI is per page: drop any open card / unfinished draft when navigating or leaving Select.
  useEffect(() => {
    setCommentDraft(null);
    setOpenCommentId(null);
  }, [pageIndex, tool]);

  // Arriving from the Comments panel. Waits for this page's viewport (the page may have only just
  // been navigated to) and only claims requests for comments it actually holds; each request
  // (nonce) is handled once, so later zooms/re-renders don't reopen a card the user has closed.
  const [commentArrival, setCommentArrival] = useState<{ id: string; nonce: number } | null>(null);
  const handledArrivalRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusComment || !viewport || handledArrivalRef.current === focusComment.nonce) return;
    if (!comments.some((c) => c.id === focusComment.id)) return;
    handledArrivalRef.current = focusComment.nonce;
    setCommentDraft(null);
    setOpenCommentId(focusComment.id);
    setCommentArrival(focusComment);
  }, [focusComment, viewport, comments]);

  // A plain click (not a drag-select) on a comment's anchor text opens that comment, so the text
  // itself is as much a way in as its margin pin.
  useEffect(() => {
    const wrapper = pageWrapperRef.current;
    if (!wrapper || tool !== null || !interactive || !viewport) return;
    const handleClick = (e: MouseEvent): void => {
      if (e.button !== 0 || (e.target instanceof Element && e.target.closest("[data-annotation-editor]"))) return;
      if (!(window.getSelection()?.isCollapsed ?? true)) return;
      const rect = wrapper.getBoundingClientRect();
      const hit = findCommentObjectAt(objectsRef.current, devicePointToPdfPoint(viewport, e.clientX - rect.left, e.clientY - rect.top, 1));
      if (hit) setOpenCommentId(hit.id);
    };
    wrapper.addEventListener("click", handleClick);
    return () => wrapper.removeEventListener("click", handleClick);
  }, [tool, interactive, viewport]);

  // Leaving the text tool (or the page) with a session still open commits it rather than
  // silently dropping whatever was typed.
  useEffect(() => {
    if (tool !== "text") commitEditingText();
  }, [tool, commitEditingText]);
  useEffect(() => {
    return () => commitEditingText();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex]);

  // Image click-to-select: only active in "Select / no tool" mode (tool === null). Every other
  // tool already owns the scratch canvas's pointer events in that state (useStrokeCapture for
  // pen/highlighter/eraser, the effect above for text), so this only ever attaches when nothing
  // else is listening — no gesture conflict to arbitrate.
  //
  // Attached to the page wrapper (not scratchCanvasRef) because scratchCanvas itself goes
  // pointer-events:none in select mode below — the PdfTextLayer needs to be the topmost thing
  // actually receiving the mousedown for native text selection to engage. Geometry-based hit
  // testing here doesn't care which descendant the event bubbled up through, so listening on the
  // wrapper works identically to listening on the canvas used to. preventDefault on an image hit
  // stops that same mousedown from also starting a text selection underneath it.
  useEffect(() => {
    const wrapper = pageWrapperRef.current;
    if (!wrapper || tool !== null || !interactive || !viewport) return;

    const handlePointerDown = (e: PointerEvent): void => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Presses on a selection's own chrome (handles, delete button, the dashed ink box) belong to
      // that editor. This is a native listener on an ancestor, so it runs before React's
      // stopPropagation in those editors ever could - without this check, a press on a handle
      // that sits outside the object's bounds (the rotate knob, half of every corner) misses the
      // hit test below and deselects the very thing being grabbed.
      if (e.target instanceof Element && e.target.closest("[data-annotation-editor]")) return;
      const rect = wrapper.getBoundingClientRect();
      const pdfPoint = devicePointToPdfPoint(viewport, e.clientX - rect.left, e.clientY - rect.top, 1);
      const hit = findImageObjectAt(objectsRef.current, pdfPoint) ?? findInkObjectAt(objectsRef.current, pdfPoint, INK_SELECT_TOLERANCE_DEVICE_PX / viewport.scale);
      onSelectObject(hit?.id ?? null);
      if (hit) e.preventDefault();
    };

    wrapper.addEventListener("pointerdown", handlePointerDown);
    return () => wrapper.removeEventListener("pointerdown", handlePointerDown);
  }, [tool, interactive, viewport, onSelectObject]);

  // Delete/Backspace removes the selected image, as long as this page is the one that actually
  // holds it (selection is a single id shared across the whole document, per PdfAnnotator) and
  // focus isn't in a text field that should get the keystroke instead.
  const selectedObject = selectedObjectId ? objects.find((o) => o.id === selectedObjectId) ?? null : null;
  const selectedImageObject = selectedObject?.type === "image" ? selectedObject : null;
  const selectedInkObject = selectedObject?.type === "stroke" || selectedObject?.type === "highlight" ? (selectedObject as StrokeObject | HighlightObject) : null;
  useEffect(() => {
    if (!selectedObject || selectedObject.type === "text") return;
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "Delete" && e.key !== "Backspace") return;
      const target = document.activeElement;
      if (target instanceof HTMLElement && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      e.preventDefault();
      onObjectDelete(selectedObject);
      onSelectObject(null);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectedObject, onObjectDelete, onSelectObject]);

  // Device-px drag offset -> PDF-space offset (via two converted points, so it stays right for
  // rotated pages too), applied to every point of the stroke as one undoable edit.
  const handleInkMoveEnd = useCallback(
    (dx: number, dy: number): void => {
      if (!viewport || !selectedInkObject) return;
      const [x0, y0] = viewport.convertToPdfPoint(0, 0);
      const [x1, y1] = viewport.convertToPdfPoint(dx, dy);
      onObjectEdit(selectedInkObject, translateInkObject(selectedInkObject, x1 - x0, y1 - y0));
    },
    [viewport, selectedInkObject, onObjectEdit]
  );

  const handleInkDelete = useCallback((): void => {
    if (!selectedInkObject) return;
    onObjectDelete(selectedInkObject);
    onSelectObject(null);
  }, [selectedInkObject, onObjectDelete, onSelectObject]);

  const handleImageMoveEnd = useCallback(
    (newLeftDevicePx: number, newTopDevicePx: number): void => {
      if (!viewport || !selectedImageObject) return;
      const pdfPoint = devicePointToPdfPoint(viewport, newLeftDevicePx, newTopDevicePx, 1);
      onObjectEdit(selectedImageObject, { ...selectedImageObject, x: pdfPoint.x, y: pdfPoint.y, updatedAt: Date.now() });
    },
    [viewport, selectedImageObject, onObjectEdit]
  );

  const handleImageResizeEnd = useCallback(
    (newWidthDevicePx: number, newHeightDevicePx: number, newLeftDevicePx: number, newTopDevicePx: number): void => {
      if (!viewport || !selectedImageObject) return;
      const pdfPoint = devicePointToPdfPoint(viewport, newLeftDevicePx, newTopDevicePx, 1);
      onObjectEdit(selectedImageObject, {
        ...selectedImageObject,
        x: pdfPoint.x,
        y: pdfPoint.y,
        width: newWidthDevicePx / viewport.scale,
        height: newHeightDevicePx / viewport.scale,
        updatedAt: Date.now(),
      });
    },
    [viewport, selectedImageObject, onObjectEdit]
  );

  const handleImageRotateEnd = useCallback(
    (newRotation: number): void => {
      if (!selectedImageObject) return;
      onObjectEdit(selectedImageObject, { ...selectedImageObject, rotation: newRotation, updatedAt: Date.now() });
    },
    [selectedImageObject, onObjectEdit]
  );

  const handleImageDelete = useCallback((): void => {
    if (!selectedImageObject) return;
    onObjectDelete(selectedImageObject);
    onSelectObject(null);
  }, [selectedImageObject, onObjectDelete, onSelectObject]);

  useStrokeCapture({
    scratchCanvasRef,
    enabled: interactive && viewport !== null && tool !== null && tool !== "text",
    tool,
    color,
    width,
    eraserRadius,
    pageIndex,
    viewport,
    textLines,
    onStrokeComplete,
    onEraseBegin,
    onEraseAt,
    onEraseEnd,
  });

  const editorPosition = editingText && viewport ? pdfPointToDevicePoint(viewport, { x: editingText.x, y: editingText.y, pressure: 1 }) : null;

  return (
    <div
      ref={pageWrapperRef}
      data-pdf-page-index={pageIndex}
      className="relative inline-block bg-white shadow-[0_12px_40px_rgba(0,0,0,0.14)] ring-1 ring-black/[0.06]"
    >
      <canvas ref={pageCanvasRef} className="block" style={{ position: "relative" }} />
      {/* Selectable text, positioned pixel-for-pixel over the glyphs the page canvas above just
          painted. Only actually interactive in "Select / no tool" mode — see scratchCanvas below,
          which owns the pointer for every other tool and steps out of the way (pointer-events:
          none) only when this does the opposite, so exactly one of the two is ever clickable. */}
      {viewport && <PdfTextLayer pdfDoc={pdfDoc} pageIndex={pageIndex} viewport={viewport} selectable={tool === null} />}
      <canvas ref={overlayCanvasRef} className="absolute top-0 left-0 pointer-events-none" />
      {viewport && readAloudRects && readAloudRects.length > 0 && (
        <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 11 }}>
          {readAloudRects.map((r, i) => {
            const [vx1, vy1] = viewport.convertToViewportPoint(r.x1, r.y1);
            const [vx2, vy2] = viewport.convertToViewportPoint(r.x2, r.y2);
            const left = Math.min(vx1, vx2);
            const top = Math.min(vy1, vy2);
            const width = Math.abs(vx2 - vx1);
            const height = Math.abs(vy2 - vy1);
            if (width < 1 || height < 1) return null;
            return (
              <div
                key={`tts-${i}`}
                className="absolute rounded-[2px] transition-opacity duration-150"
                style={{
                  left: left - 2,
                  top: top - 1,
                  width: width + 4,
                  height: height + 2,
                  backgroundColor: "rgba(59, 130, 246, 0.22)",
                  boxShadow: "inset 0 -2px 0 rgba(59, 130, 246, 0.65)",
                }}
              />
            );
          })}
        </div>
      )}
      {viewport && searchMatches && searchMatches.length > 0 && (
        <div className="absolute inset-0 pointer-events-none" style={{ zIndex: 12 }}>
          {searchMatches.map((m) =>
            m.rects.map((r, ri) => {
              const [vx1, vy1] = viewport.convertToViewportPoint(r.x1, r.y1);
              const [vx2, vy2] = viewport.convertToViewportPoint(r.x2, r.y2);
              const left = Math.min(vx1, vx2);
              const top = Math.min(vy1, vy2);
              const width = Math.abs(vx2 - vx1);
              const height = Math.abs(vy2 - vy1);
              if (width < 1 || height < 1) return null;
              return (
                <div
                  key={`${m.id}-${ri}`}
                  className={`absolute rounded-[2px] ${m.active ? "ring-1 ring-orange-500" : ""}`}
                  style={{
                    left: left - 1,
                    top: top - 1,
                    width: width + 2,
                    height: height + 2,
                    backgroundColor: m.active ? "rgba(249, 115, 22, 0.48)" : "rgba(250, 204, 21, 0.38)",
                  }}
                />
              );
            })
          )}
        </div>
      )}
      <canvas
        ref={scratchCanvasRef}
        className="absolute top-0 left-0"
        style={{
          cursor: tool === "eraser" ? "cell" : tool === "text" ? "text" : tool ? "crosshair" : "default",
          pointerEvents: tool === null ? "none" : "auto",
        }}
      />
      {viewport && comments.length > 0 && (
        <CommentLayer
          comments={comments}
          viewport={viewport}
          interactive={interactive && tool === null}
          openId={openCommentId}
          onOpen={setOpenCommentId}
          onEdit={handleCommentEdit}
          onDelete={handleCommentDelete}
          arrival={commentArrival}
        />
      )}
      {viewport && textSelection && !commentDraft && (
        <SelectionMenu
          selection={textSelection}
          pageWidth={viewport.width}
          onComment={handleStartComment}
          highlightColor={highlighterColor}
          onHighlight={(chosenColor) => {
            const hlColor = chosenColor || highlighterColor;
            if (chosenColor && chosenColor !== highlighterColor) {
              onHighlightColorChange?.(chosenColor);
            }
            for (const rect of textSelection.pdfRects) {
              const span = rect.x2 - rect.x1;
              const lineHeight = Math.max(6, rect.y2 - rect.y1);
              if (span <= 0.5) continue;
              const midY = (rect.y1 + rect.y2) / 2;
              // Inset endpoints slightly so round stroke caps sit flush with the text edges.
              const inset = Math.min(span * 0.25, lineHeight * 0.32);
              const hl = makeHighlightObject(
                pageIndex,
                [
                  { x: rect.x1 + inset, y: midY, pressure: 0.5 },
                  { x: rect.x2 - inset, y: midY, pressure: 0.5 },
                ],
                hlColor,
                lineHeight
              );
              onStrokeComplete(hl);
            }
            clearTextSelection();
          }}
          onRead={
            onReadSelection
              ? () => {
                  const yFrac = viewport.height > 0 ? Math.max(0, Math.min(1, textSelection.bounds.top / viewport.height)) : 0;
                  onReadSelection(textSelection.text, pageIndex, yFrac, textSelection.pdfRects);
                  clearTextSelection();
                }
              : undefined
          }
          onDismiss={clearTextSelection}
        />
      )}
      {viewport && commentDraft && (
        <CommentComposer draft={commentDraft} pageWidth={viewport.width} pageHeight={viewport.height} onSubmit={handleSubmitComment} onCancel={handleCancelComment} />
      )}
      {editingText && editorPosition && viewport && (
        <TextNoteEditor
          key={editingText.id}
          left={editorPosition.x}
          top={editorPosition.y}
          width={editingText.width * viewport.scale}
          fontSize={editingText.fontSize * viewport.scale}
          initialText={liveTextRef.current}
          initialColor={liveColorRef.current}
          initialBackgroundColor={liveBackgroundColorRef.current}
          initialColorRuns={liveColorRunsRef.current}
          initialBoldRuns={liveBoldRunsRef.current}
          initialItalicRuns={liveItalicRunsRef.current}
          initialTextAlign={liveTextAlignRef.current}
          onContentChange={handleNoteContentChange}
          onCommit={commitEditingText}
          onCancel={cancelEditingText}
          onMoveEnd={handleNoteMoveEnd}
          onResizeEnd={handleNoteResizeEnd}
          onResizeWidthEnd={handleNoteWidthResizeEnd}
        />
      )}
      {selectedInkObject && viewport && (
        <InkSelectionEditor key={selectedInkObject.id} object={selectedInkObject} viewport={viewport} onMoveEnd={handleInkMoveEnd} onDelete={handleInkDelete} />
      )}
      {selectedImageObject && viewport && (() => {
        const topLeft = pdfPointToDevicePoint(viewport, { x: selectedImageObject.x, y: selectedImageObject.y, pressure: 1 });
        return (
          <ImageAnnotationEditor
            key={selectedImageObject.id}
            left={topLeft.x}
            top={topLeft.y}
            width={selectedImageObject.width * viewport.scale}
            height={selectedImageObject.height * viewport.scale}
            rotation={selectedImageObject.rotation}
            src={selectedImageObject.src}
            onMoveEnd={handleImageMoveEnd}
            onResizeEnd={handleImageResizeEnd}
            onRotateEnd={handleImageRotateEnd}
            onDelete={handleImageDelete}
          />
        );
      })()}
      {renderError && (
        <div className="absolute inset-0 flex items-center justify-center bg-white text-red-600 text-sm p-4">
          Failed to render page: {renderError}
        </div>
      )}
    </div>
  );
};

export default PdfPage;
