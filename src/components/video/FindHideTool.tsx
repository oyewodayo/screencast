// components/video/FindHideTool.tsx
//
// Find & hide, on the picture: draw around something once - a logo, an email address on screen,
// a face, a number plate - pick how to hide it, and every place it appears in the video gets that
// treatment, following it as it moves (objectFind.ts does the finding and turns each appearance
// into ordinary overlays).
//
// Drags use window listeners (the same WebView2 reliability reason as ClipCropOverlay).
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  IoArrowRedoOutline,
  IoArrowUndoOutline,
  IoClose,
  IoEyeOffOutline,
  IoImageOutline,
  IoPencil,
  IoShieldCheckmarkOutline,
  IoTrashOutline,
} from "react-icons/io5";
import type { FrameRect } from "../../utils/videoFrameRect";
import type { HideEffect, HideShape, OutlineKind, SensitiveScanOptions } from "../../utils/objectFind";
import { BACKGROUND_SWATCHES } from "../../utils/cutoutBackground";
import ColorInput from "../common/ColorInput";
import { useSmartPopup } from "../docker/ToolPanelHost";

export type FindStatus =
  | { phase: "idle" }
  | { phase: "downloading"; progress: number }
  | { phase: "searching"; progress: number; found: number; label?: string }
  | { phase: "done"; found: number; summary?: string }
  | { phase: "error"; message: string };

export interface FindHideHistoryHandle {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => boolean;
  redo: () => boolean;
}

interface Props {
  frameRect: FrameRect;
  status: FindStatus;
  // `anchorTime`: the output time of the frame the outline was drawn on.
  // `person`: find the person whose face is outlined, not the pattern.
  // `excludePerson`: keep the outlined face(s) clear and blur every OTHER human face in the video.
  onFind: (target: { x: number; y: number; width: number; height: number }, effect: HideEffect, shape: HideShape, sensitivity: number, anchorTime: number, person: boolean, excludePerson?: boolean) => void;
  // Auto-redact sensitive text (emails, phone numbers, API keys, credit cards/IPs, custom words).
  onFindSensitive?: (options: SensitiveScanOptions, effect: HideEffect, shape: HideShape) => void;
  // Whether the outline (drawn at `anchorTime`) is around a face - false until face matching is
  // downloaded - and what face matching would need first.
  onProbe: (target: { x: number; y: number; width: number; height: number }, anchorTime: number) => Promise<OutlineKind>;
  faceMatching: { state: "ready" | "needs-download" | "unsupported"; downloadMb: number } | null;
  // The edit's time now (exact, per frame) and as the timeline reports it (a few times a second).
  getTime: () => number | null;
  currentTime: number;
  // Drawing starts: playback stops, so the outline stays on the frame it was drawn on.
  onDrawStart: () => void;
  onCancelSearch: () => void;
  onClose: () => void;
  // Optional bridge so the top menu bar's Undo/Redo buttons also act on the drawn Find & hide outline.
  historyRef?: React.MutableRefObject<FindHideHistoryHandle | null>;
  onHistoryChange?: (state: { canUndo: boolean; canRedo: boolean }) => void;
  existingBlurCount?: number;
  onClearAllBlurs?: () => void;
}

type Point = { x: number; y: number };

// The panel's width (w-72) and its gap from the picture.
const PANEL_WIDTH = 288;
const PANEL_GAP = 12;

// What the panel says once it knows what's outlined - and so what will be found and covered.
const KIND_NOTE: Record<Exclude<OutlineKind, "unknown">, string> = {
  face: "A face - hidden in every shot they're in, at any angle or size.",
  person: "A person - this much of them hidden wherever they appear, sized to them each time.",
  faces: "These faces - each one hidden in every shot it's in.",
  people: "These people - each one covered wherever they appear, sized to them.",
  thing: "An object - found wherever it appears looking like this, at any size or light.",
};

// How far the playhead may drift from the outlined frame before the outline no longer fits it.
const ANCHOR_DRIFT_SEC = 0.1;

const pointInPolygon = (p: Point, pts: Point[]) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

const FindHideTool: React.FC<Props> = ({
  frameRect,
  status,
  onFind,
  onFindSensitive,
  onCancelSearch,
  onClose,
  getTime,
  currentTime,
  onDrawStart,
  onProbe,
  faceMatching,
  historyRef,
  onHistoryChange,
  existingBlurCount = 0,
  onClearAllBlurs,
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  useSmartPopup(panelRef, { dockable: false });
  const [mode, setMode] = useState<"draw" | "sensitive">("draw");
  const [detectEmails, setDetectEmails] = useState(true);
  const [detectPhones, setDetectPhones] = useState(true);
  const [detectSecrets, setDetectSecrets] = useState(false);
  const [detectCards, setDetectCards] = useState(false);
  const [customTermsInput, setCustomTermsInput] = useState("");
  const [sensitiveScope, setSensitiveScope] = useState<"all" | "current">("all");
  const [stroke, setStroke] = useState<Point[] | null>(null);
  const strokeRef = useRef<Point[] | null>(null);
  // Undo/redo stack for drawn & moved outlines so Ctrl+Z / Ctrl+Y / menu Undo work naturally.
  const [outlineHistory, setOutlineHistory] = useState<{
    past: Array<Point[] | null>;
    present: Point[] | null;
    future: Array<Point[] | null>;
  }>({ past: [], present: null, future: [] });
  const outlineHistoryRef = useRef(outlineHistory);
  outlineHistoryRef.current = outlineHistory;
  const [dragOutline, setDragOutline] = useState<Point[] | null>(null);
  const dragOutlineRef = useRef<Point[] | null>(null);
  dragOutlineRef.current = dragOutline;
  const outline = dragOutline ?? outlineHistory.present;
  const canUndoOutline = outlineHistory.past.length > 0;
  const canRedoOutline = outlineHistory.future.length > 0;

  const commitOutline = (next: Point[] | null) => {
    setOutlineHistory((prev) => ({
      past: [...prev.past.slice(-39), prev.present],
      present: next,
      future: [],
    }));
  };

  const resetOutlineHistory = () => {
    setDragOutline(null);
    setOutlineHistory({ past: [], present: null, future: [] });
  };

  const undoOutline = (): boolean => {
    if (drawingRef.current) {
      drawingRef.current = false;
      strokeRef.current = null;
      setStroke(null);
      return true;
    }
    if (moveRef.current) {
      moveRef.current = null;
      setDragOutline(null);
      return true;
    }
    const h = outlineHistoryRef.current;
    if (h.past.length === 0) return false;
    const previous = h.past[h.past.length - 1];
    if (previous && anchorRef.current === null) {
      anchorRef.current = getTimeRef.current() ?? currentTimeRef.current;
    }
    setDragOutline(null);
    setDriftedAway(false);
    setOutlineHistory({
      past: h.past.slice(0, -1),
      present: previous,
      future: [h.present, ...h.future.slice(0, 39)],
    });
    return true;
  };

  const redoOutline = (): boolean => {
    const h = outlineHistoryRef.current;
    if (h.future.length === 0) return false;
    const next = h.future[0];
    if (next && anchorRef.current === null) {
      anchorRef.current = getTimeRef.current() ?? currentTimeRef.current;
    }
    setDragOutline(null);
    setDriftedAway(false);
    setOutlineHistory({
      past: [...h.past.slice(-39), h.present],
      present: next,
      future: h.future.slice(1),
    });
    return true;
  };

  const undoOutlineRef = useRef(undoOutline);
  undoOutlineRef.current = undoOutline;
  const redoOutlineRef = useRef(redoOutline);
  redoOutlineRef.current = redoOutline;
  const commitOutlineRef = useRef(commitOutline);
  commitOutlineRef.current = commitOutline;

  useEffect(() => {
    if (historyRef) {
      historyRef.current = {
        canUndo: canUndoOutline,
        canRedo: canRedoOutline,
        undo: () => undoOutlineRef.current(),
        redo: () => redoOutlineRef.current(),
      };
    }
    onHistoryChange?.({ canUndo: canUndoOutline, canRedo: canRedoOutline });
  }, [canUndoOutline, canRedoOutline, historyRef, onHistoryChange]);

  useEffect(() => {
    return () => {
      if (historyRef) historyRef.current = null;
      onHistoryChange?.({ canUndo: false, canRedo: false });
    };
  }, [historyRef, onHistoryChange]);

  const [effect, setEffect] = useState<HideEffect>({ kind: "blur", strength: 0.8 });
  const [shape, setShape] = useState<HideShape>("ellipse");
  const [sensitivity, setSensitivity] = useState(0.5);
  // What's looked for: the pattern itself ("thing"), the outlined person ("person"), or every
  // OTHER human face while keeping the outlined person(s) clear ("exclude-person").
  const [targetMode, setTargetMode] = useState<"thing" | "person" | "exclude-person">("thing");
  const person = targetMode !== "thing";
  const excludePerson = targetMode === "exclude-person";
  // What the outline turned out to be around - picks what's looked for, and says so.
  const [kind, setKind] = useState<OutlineKind | null>(null);
  const [probing, setProbing] = useState(false);
  // The check under way, so Find can wait for it rather than search for the wrong kind of thing -
  // and whether the user picked This thing / This person / Everyone else themselves (theirs wins).
  const probeDoneRef = useRef<Promise<OutlineKind> | null>(null);
  const chosenRef = useRef(false);
  const drawingRef = useRef(false);
  // Dragging the finished outline: where the drag started and the outline as it was then.
  const moveRef = useRef<{ from: Point; outline: Point[]; moved: boolean } | null>(null);
  // The frame the outline belongs to - zoom and pan move the picture under a still outline, so at
  // another moment it would be around something else.
  const anchorRef = useRef<number | null>(null);
  const [driftedAway, setDriftedAway] = useState(false);
  const getTimeRef = useRef(getTime);
  getTimeRef.current = getTime;
  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  useEffect(() => {
    if (anchorRef.current === null || !outline || Math.abs(currentTime - anchorRef.current) <= ANCHOR_DRIFT_SEC) return;
    anchorRef.current = null;
    resetOutlineHistory();
    setDriftedAway(true);
  }, [currentTime, outline]);
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(frameRect);
  frameRef.current = frameRect;
  // Compute the floating panel's initial viewport coordinates from the video frame's screen rect,
  // and portal it to document.body so dragging it across the Left Rail / Right Inspector never
  // gets clipped by .video-container's `container: player / inline-size` + `overflow: hidden`.
  const [panelPos, setPanelPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const r = rootRef.current?.getBoundingClientRect();
      if (!r || r.width <= 0) return;
      const outside = r.width < PANEL_WIDTH * 2 && r.right + PANEL_GAP + PANEL_WIDTH + PANEL_GAP <= window.innerWidth;
      const rawLeft = outside ? r.right + PANEL_GAP : r.right - PANEL_WIDTH - 12;
      const rawTop = outside ? r.top : r.top + 12;
      const left = Math.max(8, Math.min(window.innerWidth - PANEL_WIDTH - 8, rawLeft));
      const top = Math.max(8, Math.min(window.innerHeight - 120, rawTop));
      setPanelPos((prev) =>
        prev && Math.abs(prev.left - left) < 1 && Math.abs(prev.top - top) < 1
          ? prev
          : { left, top }
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [frameRect.left, frameRect.top, frameRect.width, frameRect.height]);

  useEffect(() => {
    const toFrac = (e: PointerEvent): Point | null => {
      const r = rootRef.current?.getBoundingClientRect();
      if (!r || r.width <= 0) return null;
      return { x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)) };
    };
    const move = (e: PointerEvent) => {
      const moving = moveRef.current;
      if (moving) {
        const p = toFrac(e);
        if (!p) return;
        // Kept whole on the picture.
        const xs = moving.outline.map((q) => q.x);
        const ys = moving.outline.map((q) => q.y);
        const dx = Math.max(-Math.min(...xs), Math.min(1 - Math.max(...xs), p.x - moving.from.x));
        const dy = Math.max(-Math.min(...ys), Math.min(1 - Math.max(...ys), p.y - moving.from.y));
        if (Math.abs(dx) > 0.0005 || Math.abs(dy) > 0.0005) moving.moved = true;
        setDragOutline(moving.outline.map((q) => ({ x: q.x + dx, y: q.y + dy })));
        return;
      }
      if (!drawingRef.current) return;
      const p = toFrac(e);
      if (p) {
        const nextStroke = strokeRef.current ? [...strokeRef.current, p] : [p];
        strokeRef.current = nextStroke;
        setStroke(nextStroke);
      }
    };
    const up = () => {
      if (moveRef.current) {
        const moved = moveRef.current.moved;
        const finalOutline = dragOutlineRef.current;
        moveRef.current = null;
        setDragOutline(null);
        if (moved && finalOutline) {
          commitOutlineRef.current(finalOutline);
        }
        return;
      }
      if (!drawingRef.current) return;
      drawingRef.current = false;
      anchorRef.current = getTimeRef.current() ?? currentTimeRef.current;
      const finishedStroke = strokeRef.current;
      strokeRef.current = null;
      setStroke(null);
      if (finishedStroke && finishedStroke.length > 2) {
        commitOutlineRef.current(finishedStroke);
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();
      if (mod && !e.altKey && lower === "z" && !e.shiftKey) {
        if (undoOutlineRef.current()) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (mod && !e.altKey && (lower === "y" || (lower === "z" && e.shiftKey))) {
        if (redoOutlineRef.current()) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && outlineHistoryRef.current.present) {
        e.preventDefault();
        e.stopPropagation();
        commitOutlineRef.current(null);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("keydown", key, true);
    };
  }, [onClose]);

  const bbox = (pts: Point[]) => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  };
  const box = outline ? bbox(outline) : null;
  const boxKey = box ? `${box.x.toFixed(4)},${box.y.toFixed(4)},${box.width.toFixed(4)},${box.height.toFixed(4)}` : "";
  const probeRef = useRef(onProbe);
  probeRef.current = onProbe;
  useEffect(() => {
    setKind(null);
    if (!box || anchorRef.current === null || stroke) return;
    let stale = false;
    // Moving the outline fires this on every step - check once it settles.
    const timer = window.setTimeout(() => {
      if (faceMatching?.state === "ready") setProbing(true);
      const done = probeRef.current(box, anchorRef.current ?? currentTimeRef.current);
      probeDoneRef.current = done;
      void done.then((k) => {
        if (stale) return;
        setProbing(false);
        setKind(k);
        if (k !== "unknown" && !chosenRef.current) {
          setTargetMode((cur) => (cur === "exclude-person" ? cur : k !== "thing" ? "person" : "thing"));
        }
      });
    }, 250);
    return () => {
      stale = true;
      setProbing(false);
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxKey, !!stroke]);
  const tooSmall = !!box && (box.width * frameRect.width < 12 || box.height * frameRect.height < 12);
  const busy = status.phase === "searching" || status.phase === "downloading";
  const W = frameRect.width;
  const H = frameRect.height;
  const path = (pts: Point[]) => pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x * W},${p.y * H}`).join(" ") + (pts === outline ? " Z" : "");

  const pickPicture = async () => {
    const selected = await openFileDialog({ multiple: false, filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }] });
    if (typeof selected === "string") setEffect({ kind: "image", path: selected });
  };

  const customTerms = customTermsInput
    .split(/[,\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const canScanSensitive =
    detectEmails || detectPhones || detectSecrets || detectCards || customTerms.length > 0;

  return (
    <div
      className="absolute inset-0"
      style={{ pointerEvents: mode === "draw" && !busy ? "auto" : "none", zIndex: 103 }}
    >
      {mode === "draw" ? (
      <div
        ref={rootRef}
        className="absolute inset-0 cursor-crosshair"
        style={{ touchAction: "none" }}
        onPointerDown={(e) => {
          if ((e.pointerType === "mouse" && e.button !== 0) || busy) return;
          e.stopPropagation();
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const p = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
          // Inside the outline: move it. Anywhere else: draw a new one.
          if (outline && pointInPolygon(p, outline)) {
            moveRef.current = { from: p, outline, moved: false };
            return;
          }
          onDrawStart();
          if (!excludePerson) chosenRef.current = false;
          drawingRef.current = true;
          setDriftedAway(false);
          strokeRef.current = [p];
          setStroke([p]);
        }}
        onPointerMove={(e) => {
          if (moveRef.current || drawingRef.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          const over = !!outline && pointInPolygon({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, outline);
          e.currentTarget.style.cursor = over ? "move" : "crosshair";
        }}
      >
        <svg width={W} height={H} className="absolute inset-0 pointer-events-none overflow-visible">
          {(stroke ?? outline) && (
            <>
              <path d={path((stroke ?? outline)!)} fill={outline ? "rgba(52,211,153,0.15)" : "none"} stroke="black" strokeOpacity={0.6} strokeWidth={3} />
              <path d={path((stroke ?? outline)!)} fill="none" stroke="#6ee7b7" strokeWidth={1.5} strokeDasharray="5 4" />
            </>
          )}
        </svg>
        {!stroke && !outline && (
          <div className="absolute left-1/2 bottom-3 -translate-x-1/2 max-w-[calc(100%-24px)] w-max px-3 py-1 rounded-full bg-emerald-600/90 text-white text-xs text-center shadow pointer-events-none">
            {driftedAway
              ? "The picture moved on - draw around it again on this frame"
              : excludePerson
                ? "Circle yourself (or anyone to keep clear) - every other face will be blurred"
                : "Draw around what you want to hide - it'll be found everywhere it appears"}
          </div>
        )}
        {outline && !stroke && status.phase !== "searching" && (
          <div className="absolute left-1/2 bottom-3 -translate-x-1/2 max-w-[calc(100%-24px)] w-max px-3 py-1 rounded-full bg-neutral-900/80 text-white/85 text-[11px] text-center shadow pointer-events-none">
            {excludePerson ? "Drag the outline to adjust who stays clear, or draw a new one" : "Drag the outline to move it, or draw a new one"}
          </div>
        )}
      </div>
      ) : (
        <div ref={rootRef} className="absolute inset-0 pointer-events-none" />
      )}

      {panelPos &&
        createPortal(
          <div
            ref={panelRef}
            className="fixed w-72 p-3 rounded-xl bg-neutral-900/95 backdrop-blur-md shadow-2xl ring-1 ring-white/10 text-white/90 flex flex-col gap-2.5"
            style={{ left: panelPos.left, top: panelPos.top, zIndex: 9998 }}
            onPointerDown={(e) => e.stopPropagation()}
          >
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-medium">
            <IoEyeOffOutline size={14} className="text-emerald-300" /> Find & hide
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={!canUndoOutline || busy}
              title="Undo outline (Ctrl+Z)"
              onClick={() => void undoOutline()}
              className="p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <IoArrowUndoOutline size={13} />
            </button>
            <button
              type="button"
              disabled={!canRedoOutline || busy}
              title="Redo outline (Ctrl+Y)"
              onClick={() => void redoOutline()}
              className="p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <IoArrowRedoOutline size={13} />
            </button>
            <button type="button" title="Close" onClick={onClose} className="p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white">
              <IoClose size={14} />
            </button>
          </div>
        </div>

        {onFindSensitive && (
          <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-white/[0.06] border border-white/10 text-[11px]">
            <button
              type="button"
              disabled={busy}
              onClick={() => setMode("draw")}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition-colors ${
                mode === "draw"
                  ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <IoPencil size={11} /> Draw
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setMode("sensitive");
                setShape("rectangle");
              }}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition-colors ${
                mode === "sensitive"
                  ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                  : "text-white/60 hover:text-white"
              }`}
            >
              <IoShieldCheckmarkOutline size={12} /> Sensitive data
            </button>
          </div>
        )}

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              ["blur", "Blur", <span key="b" className="absolute inset-0 bg-gradient-to-br from-amber-200 via-sky-400 to-indigo-600 blur-[3px] scale-125" />],
              ["color", "Cover", <span key="c" className="absolute inset-0" style={{ background: effect.kind === "color" ? effect.color : "#0f172a" }} />],
              [
                "image",
                "Picture",
                effect.kind === "image" ? (
                  <img key="i" src={convertFileSrc(effect.path)} alt="" className="absolute inset-0 w-full h-full object-cover" />
                ) : (
                  <span key="i" className="absolute inset-0 flex items-center justify-center bg-neutral-700 text-white/60">
                    <IoImageOutline size={13} />
                  </span>
                ),
              ],
            ] as const
          ).map(([kind, label, art]) => (
            <button
              key={kind}
              type="button"
              disabled={busy}
              onClick={() => (kind === "blur" ? setEffect({ kind: "blur", strength: effect.kind === "blur" ? effect.strength : 0.8 }) : kind === "color" ? setEffect({ kind: "color", color: effect.kind === "color" ? effect.color : "#0f172a" }) : void pickPicture())}
              className="flex flex-col items-center gap-1"
            >
              <span className={`relative w-full h-9 rounded-md overflow-hidden ${effect.kind === kind ? "ring-2 ring-emerald-400" : "ring-1 ring-white/15 hover:ring-white/40"}`}>{art}</span>
              <span className={`text-[10px] ${effect.kind === kind ? "text-emerald-300" : "text-white/60"}`}>{label}</span>
            </button>
          ))}
        </div>

        {effect.kind === "blur" && (
          <label className="flex items-center gap-2 text-[11px]">
            <span className="w-14 text-white/60">Strength</span>
            <input type="range" min={0.2} max={1} step={0.01} value={effect.strength} onChange={(e) => setEffect({ kind: "blur", strength: Number(e.target.value) })} className="flex-1 accent-emerald-400" />
          </label>
        )}
        {effect.kind === "color" && (
          <div className="flex flex-wrap gap-1.5">
            {BACKGROUND_SWATCHES.map((c) => (
              <button
                key={c}
                type="button"
                title={c}
                onClick={() => setEffect({ kind: "color", color: c })}
                className={`w-5 h-5 rounded-full ${effect.color.toLowerCase() === c ? "ring-2 ring-emerald-400 ring-offset-1 ring-offset-neutral-900" : "ring-1 ring-white/20"}`}
                style={{ background: c }}
              />
            ))}
            <label className="relative w-5 h-5 rounded-full overflow-hidden ring-1 ring-white/20 cursor-pointer" style={{ background: "conic-gradient(red, yellow, lime, aqua, blue, magenta, red)" }} title="Any colour">
              <ColorInput value={effect.color} onChange={(e) => setEffect({ kind: "color", color: e.target.value })} className="absolute inset-0 opacity-0 cursor-pointer" />
            </label>
          </div>
        )}

        <div className="flex items-center gap-2 text-[11px]">
          <span className="w-14 text-white/60">Shape</span>
          {(["ellipse", "rectangle"] as const).map((s) => (
            <button key={s} type="button" onClick={() => setShape(s)} className={`px-2 py-0.5 rounded ${shape === s ? "text-emerald-300 bg-emerald-500/15 ring-1 ring-emerald-400/40" : "text-white/70 hover:bg-white/10"}`}>
              {s === "ellipse" ? "Oval" : "Box"}
            </button>
          ))}
        </div>

        {mode === "sensitive" ? (
          <div className="flex flex-col gap-2 text-[11px]">
            <div className="text-[10px] text-white/55 leading-snug">
              Auto-detects and blurs only matching text locally (names and labels stay crisp).
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ["Emails", detectEmails, setDetectEmails],
                  ["Phone numbers", detectPhones, setDetectPhones],
                  ["API keys / JWT", detectSecrets, setDetectSecrets],
                  ["Cards & IPs", detectCards, setDetectCards],
                ] as const
              ).map(([label, checked, setter]) => (
                <label
                  key={label}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border cursor-pointer transition-colors ${
                    checked
                      ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-100"
                      : "bg-white/[0.03] border-white/10 text-white/65 hover:bg-white/[0.06]"
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={checked}
                    onChange={(e) => setter(e.target.checked)}
                    className="accent-emerald-400"
                  />
                  <span className="truncate text-[10.5px]">{label}</span>
                </label>
              ))}
            </div>
            <div className="space-y-1">
              <label className="block text-[10px] text-white/55">Custom words (optional)</label>
              <input
                type="text"
                disabled={busy}
                value={customTermsInput}
                onChange={(e) => setCustomTermsInput(e.target.value)}
                placeholder="e.g. JCI Lagos, acme.com…"
                className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-white placeholder:text-white/35 focus:outline-none focus:border-emerald-400/60"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="w-14 text-white/60">Scan</span>
              {(
                [
                  ["all", "Whole video"],
                  ["current", "This clip"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  disabled={busy}
                  onClick={() => setSensitiveScope(val)}
                  className={`px-2 py-0.5 rounded ${
                    sensitiveScope === val
                      ? "text-emerald-300 bg-emerald-500/15 ring-1 ring-emerald-400/40"
                      : "text-white/70 hover:bg-white/10"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
        ) : (
        <>
        {faceMatching?.state !== "unsupported" && (
          <div className="flex flex-col gap-1">
            <div className="flex items-start gap-2 text-[11px]">
              <span className="w-12 shrink-0 pt-0.5 text-white/60">Blur</span>
              <div className="flex flex-wrap gap-1 flex-1">
                {(
                  [
                    ["thing", "This thing", "This exact thing wherever it appears - a logo, a sign, a name on screen"],
                    ["person", "This person", "Blur ONLY the person whose face you outlined - in every shot, from any angle"],
                    ["exclude-person", "Everyone else", "Keep the person(s) you outlined clear and blur every OTHER human face in the video"],
                  ] as const
                ).map(([val, label, tip]) => (
                  <button
                    key={val}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      chosenRef.current = true;
                      setTargetMode(val);
                    }}
                    title={tip}
                    className={`px-2 py-0.5 rounded ${
                      targetMode === val
                        ? "text-emerald-300 bg-emerald-500/15 ring-1 ring-emerald-400/40"
                        : "text-white/70 hover:bg-white/10"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {person && faceMatching?.state === "needs-download" && (
              <p className="pl-14 text-[10px] leading-snug text-white/50">Recognising faces needs a one-time {faceMatching.downloadMb} MB download - it starts when you search.</p>
            )}
            {probing && <p className="pl-14 text-[10px] leading-snug text-white/50 animate-pulse">Looking at what you outlined…</p>}
            {!probing && excludePerson && (
              <p className={`pl-14 text-[10px] leading-snug ${kind && kind === "thing" ? "text-amber-300/90" : "text-emerald-300/90"}`}>
                {kind === "thing"
                  ? "No face detected in your outline yet — circle your own face so Briefcast knows who to keep clear."
                  : "Keeps the outlined face(s) sharp and blurs every other human face in the video."}
              </p>
            )}
            {!probing && !excludePerson && kind && kind !== "unknown" && (
              <p className={`pl-14 text-[10px] leading-snug ${person === (kind !== "thing") ? "text-emerald-300/90" : "text-white/50"}`}>{KIND_NOTE[kind]}</p>
            )}
          </div>
        )}
        <label
          className="flex items-center gap-2 text-[11px]"
          title={
            excludePerson
              ? "Protect me: keeps your face unblurred even when turned away or blurry. Strict: only clear front matches stay unblurred."
              : person
                ? "Sure: only clear matches. Looser: also small, blurry or turned faces."
                : "Exact: only identical copies. Similar: also slightly different ones (other lighting, a little blur)."
          }
        >
          <span className="w-12 shrink-0 text-white/60">Match</span>
          <span className="text-[10px] text-white/40">{excludePerson ? "Strict" : person ? "Sure" : "Exact"}</span>
          <input type="range" min={0} max={1} step={0.01} value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))} className="flex-1 accent-emerald-400" />
          <span className="text-[10px] text-white/40">{excludePerson ? "Protect me" : person ? "Looser" : "Similar"}</span>
        </label>
        </>
        )}

        {status.phase === "downloading" ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between text-[11px] text-white/75">
              <span>Getting face recognition… {Math.round(status.progress * 100)}%</span>
              <button type="button" onClick={onCancelSearch} className="text-[10px] text-white/55 hover:text-white">
                Stop
              </button>
            </div>
            <div className="h-1 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full bg-sky-400 transition-[width]" style={{ width: `${Math.round(status.progress * 100)}%` }} />
            </div>
          </div>
        ) : status.phase === "searching" ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between items-center gap-2 text-[11px] text-white/75">
              <span className="truncate">{status.label ?? (excludePerson ? "Blurring everyone else" : person ? "Looking for them" : "Searching the video")}…{status.found > 0 ? ` found ${status.found}` : ""}</span>
              <button type="button" onClick={onCancelSearch} className="text-[10px] text-red-300/80 hover:text-red-200 shrink-0">
                Stop
              </button>
            </div>
            <div className="h-1 rounded-full bg-white/10 overflow-hidden">
              <div className="h-full bg-emerald-400 transition-[width]" style={{ width: `${Math.round(status.progress * 100)}%` }} />
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-1 rounded-lg text-[11px] font-medium bg-white/10 hover:bg-white/15 text-white/90 transition-colors"
            >
              Continue editing in background
            </button>
          </div>
        ) : mode === "sensitive" ? (
          <button
            type="button"
            disabled={!canScanSensitive || !onFindSensitive}
            onClick={() =>
              onFindSensitive?.(
                {
                  detectEmails,
                  detectPhones,
                  detectSecrets,
                  detectCards,
                  customTerms,
                  scope: sensitiveScope,
                },
                effect,
                shape
              )
            }
            className="w-full py-1.5 rounded-lg text-xs font-medium bg-emerald-500 hover:bg-emerald-400 text-neutral-950 disabled:opacity-40 disabled:hover:bg-emerald-500 flex items-center justify-center gap-1.5"
          >
            <IoShieldCheckmarkOutline size={13} />
            Scan &amp; hide sensitive data
          </button>
        ) : !box ? (
          // Not a disabled button: nothing is wrong yet, the next step just happens on the picture.
          <div className="flex items-center justify-center gap-1.5 w-full py-1.5 rounded-lg text-[11px] text-emerald-200/90 border border-dashed border-emerald-400/40 bg-emerald-500/10">
            <IoPencil size={12} className="animate-pulse" /> {excludePerson ? "Drag on the video to circle who stays clear" : "Drag on the video to circle what to hide"}
          </div>
        ) : (
          <button
            type="button"
            disabled={tooSmall}
            onClick={async () => {
              if (!box) return;
              let lookFor = person;
              const exclude = excludePerson;
              // Still finding out what's outlined: wait for it (unless the user has said).
              if (!exclude && probing && probeDoneRef.current && !chosenRef.current) {
                const k = await probeDoneRef.current;
                if (k !== "unknown") lookFor = k !== "thing";
              }
              onFind(box, effect, shape, sensitivity, anchorRef.current ?? getTime() ?? currentTime, lookFor, exclude);
            }}
            className="w-full py-1.5 rounded-lg text-xs font-medium bg-emerald-500 hover:bg-emerald-400 text-neutral-950 disabled:opacity-40 disabled:hover:bg-emerald-500"
          >
            {tooSmall
              ? "Draw a little bigger"
              : excludePerson
                ? "Blur everyone else (keep clear)"
                : person
                  ? "Find them everywhere & hide"
                  : "Find everywhere & hide"}
          </button>
        )}
        {status.phase === "done" && (
          <p className="text-[11px] leading-snug text-emerald-300">
            {status.summary ??
              `Hidden in ${status.found} ${status.found === 1 ? "place" : "places"} - each one follows it and can be adjusted on the timeline. Draw again to hide something else.`}
          </p>
        )}
        {status.phase === "error" && <p className="text-[11px] leading-snug text-red-300">{status.message}</p>}
        {existingBlurCount > 0 && onClearAllBlurs && !busy && (
          <button
            type="button"
            onClick={onClearAllBlurs}
            title="Remove every blur region on the timeline in one undoable step (Ctrl+Z to restore)"
            className="w-full py-1 rounded-lg text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 border border-red-400/30 text-red-300 flex items-center justify-center gap-1.5 transition-colors"
          >
            <IoTrashOutline size={12} />
            Clear all existing blurs ({existingBlurCount})
          </button>
        )}
          </div>,
          document.body
        )}
    </div>
  );
};

export default FindHideTool;
