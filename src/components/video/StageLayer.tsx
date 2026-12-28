// components/video/StageLayer.tsx
//
// Stage scenes on the player (src/utils/stage). Mounted twice by Dashboard, as export stacks them:
//   "render"   - the scenes drawn by the same GPU renderer export uses, over the video and its
//                tracks, beneath blur regions, pictures and text;
//   "controls" - on top: the selected scene's elements picked, dragged and typed into on the canvas,
//                and its panel (StageDockedPanel) in the tool dock.
// The renderer only draws when something changed (the playhead moved, a scene was edited, an element
// is being dragged), prepares the scenes about to play in idle time, and settles on a new canvas
// size only once the window stops resizing - text is drawn for a size, so it isn't redrawn per pixel.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoArrowDown, IoArrowUp, IoChevronDown, IoChevronUp, IoClipboardOutline, IoClose, IoColorWandOutline, IoCopyOutline, IoImageOutline, IoLaptopOutline, IoLayersOutline, IoLockClosedOutline, IoLockOpenOutline, IoShapesOutline, IoTrashOutline } from "react-icons/io5";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { FILE_CATEGORY_EXTENSIONS } from "../../utils/fileCategory";
import { loadStageImage } from "../../utils/stage/stageImages";
import { FrameRect } from "../../utils/videoFrameRect";
import { StageRenderer } from "../../utils/stage/stageRenderer";
import { CompiledStage, SampledElement, sampleStage, sampleStageCamera } from "../../utils/stage/stageEngine";
import { compiledFor, stageDrag, whenCompiled } from "../../utils/stage/stageLive";
import { autoShapeTextColor, beatIndexAt, beatRestTime, defaultShapeTextLook, deleteElement, duplicateElement, elementInBeat, moveElementOrder, replaceElementShapeForm, replaceElementWithImage, sceneEnd, setElementProps, wrapElementInDevice } from "../../utils/stage/stageEditing";
import { stageColorToHex } from "../../utils/stage/stageColor";
import { applyElementStyle, copyElementStyle, useCopiedStageStyle } from "../../utils/stage/stageStyleClipboard";
import { STAGE_HEIGHT, StageDeviceStyle, StageElement, StageScene } from "../../utils/stage/stageTypes";
import { distanceToPolyline, resolveStageConnectorGeometry } from "../../utils/stage/stageConnectorGeom";
import { GeoBox, HANDLES, Handle, boxCorners, insideBox, resizeBox, turnBox } from "../../utils/stage/stageGeometry";
import { setPath } from "../../utils/stage/stageValues";
import { titleFontCss } from "../../utils/titleFonts";
import { DOCKED_PANEL_CLASS, useDockSnap, useToolPanelHost } from "../docker/ToolPanelHost";
import { useOptionalEditor } from "../../editor/EditorContext";
import ColorInput from "../common/ColorInput";
import StageDockedPanel from "./StageDockedPanel";

const isActive = (s: StageScene, t: number) => t >= s.startTime && t < sceneEnd(s);
// Scenes kept ready around the playhead: the one playing, and those starting in the next few seconds.
const isNear = (s: StageScene, t: number) => sceneEnd(s) > t - 2 && s.startTime < t + 6;
const SIZE_SETTLE_MS = 150;

interface RenderProps {
  frameRect: FrameRect;
  scenes: StageScene[];
  currentOutputTime: number;
  getOutputTime?: () => number | null;
  isPlaying?: boolean;
  /** True when rendering scenes attached inline to timeline clips (under transitions & Clip FX). */
  inline?: boolean;
}

const StageCanvas: React.FC<RenderProps> = ({ frameRect, scenes, currentOutputTime, getOutputTime, isPlaying, inline }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<StageRenderer | null>(null);
  const live = useRef({ scenes, frameRect, currentOutputTime, getOutputTime, isPlaying });
  live.current = { scenes, frameRect, currentOutputTime, getOutputTime, isPlaying };
  // Moves on whenever a scene finishes compiling - the loop redraws then.
  const readyRef = useRef(0);
  const scheduleDrawRef = useRef<() => void>(() => {});

  useEffect(() => {
    for (const s of scenes) {
      if (!compiledFor(s))
        void whenCompiled(s).then(() => {
          readyRef.current++;
          scheduleDrawRef.current();
        });
    }
  }, [scenes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: StageRenderer | null = null;
    let raf = 0;
    let lastKey = "";
    let shown = false;
    let applied = { w: 0, h: 0 };
    let sizeTimer = 0;
    let wanted = { w: 0, h: 0 };
    let prepared: CompiledStage[] = [];
    // Each scene's last compilation drawn - drawn on while an edit of it compiles, so it never blinks.
    const lastDrawn = new Map<string, CompiledStage>();
    let idle = 0;
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    scheduleDrawRef.current = schedule;

    const tick = () => {
      raf = 0;
      const { scenes: all, frameRect: fr, currentOutputTime: ct, getOutputTime: get, isPlaying: playing } = live.current;
      const t = get?.() ?? ct;
      let active = all.filter((s) => isActive(s, t));
      if (active.length === 0 && all.length > 0) {
        // Hold the final frame when the playhead sits right on a scene's exact end boundary
        // (e.g. end of timeline or floating-point rounding between adjacent inline scenes).
        const boundary = all.find((s) => Math.abs(t - sceneEnd(s)) <= 0.05);
        if (boundary) active = [boundary];
      }
      if (active.length === 0) {
        if (shown) {
          renderer?.clear();
          canvas.style.visibility = "hidden";
          shown = false;
        }
        lastKey = "";
        if (playing) schedule();
        return;
      }
      // The drawing buffer at the screen's density, settled once a resize stops (stretched meanwhile).
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(fr.width * dpr));
      const h = Math.max(1, Math.round(fr.height * dpr));
      if (w !== wanted.w || h !== wanted.h) {
        wanted = { w, h };
        window.clearTimeout(sizeTimer);
        sizeTimer = window.setTimeout(() => {
          applied = { ...wanted };
          renderer?.setSize(applied.w, applied.h);
          prepared = [];
          lastKey = "";
          schedule();
        }, applied.w === 0 ? 0 : SIZE_SETTLE_MS);
        if (applied.w === 0) return;
      }
      if (applied.w === 0) return;
      renderer ??= rendererRef.current = new StageRenderer(canvas, applied.w, applied.h);
      const drawable = active.map((s) => compiledFor(s) ?? lastDrawn.get(s.id)).filter((c): c is CompiledStage => !!c);
      for (const c of drawable) lastDrawn.set(c.scene.id, c);
      if (drawable.length === 0) {
        if (playing) schedule();
        return;
      }
      const key = `${t}|${applied.w}x${applied.h}|${readyRef.current}|${stageDrag.version}|${drawable.map((c) => c.scene.id).join(",")}|${drawable.map((c) => compiledVersion(c)).join(",")}`;
      if (key === lastKey) {
        if (playing) schedule();
        return;
      }
      lastKey = key;
      // Keep the scenes about to play ready too - added in idle time while playing, so preparing
      // the next scene never costs a frame of this one.
      const near = all.filter((s) => isNear(s, t)).map((s) => compiledFor(s)).filter((c): c is CompiledStage => !!c);
      const missingActive = drawable.some((c) => !prepared.includes(c));
      const sameNear = near.length === prepared.length && near.every((c, i) => c === prepared[i]);
      if (missingActive || (!sameNear && !playing)) {
        prepared = near;
        renderer.prepareAll(near);
      } else if (!sameNear && !idle) {
        idle = requestIdle(() => {
          idle = 0;
          prepared = near;
          renderer?.prepareAll(near);
          lastKey = "";
          schedule();
        });
      }
      // Offsets cleared before drawing, not after: on release the moved scene and the end of the drag
      // arrive together, and a leftover offset on top of the new position drew the element twice as
      // far - a frame that then stayed, nothing having changed since.
      drawable.forEach((c, i) => {
        // A drag's shift belongs to the compilation it began on (stageDrag) - set before drawing,
        // never left over from the frame before.
        for (const e of c.scene.elements) {
          const off = stageDrag.offsets.get(e.id);
          renderer!.setOffset(e.id, off && (off.from === null || off.from === c) ? off : null);
        }
        const localT = Math.max(0, Math.min(Math.max(0, c.duration - 1e-4), t - c.scene.startTime));
        renderer!.render(c, localT, i === 0);
      });
      if (!shown) {
        canvas.style.visibility = "visible";
        shown = true;
      }
      if (playing) schedule();
    };
    const unsubscribeDrag = stageDrag.subscribe(schedule);
    schedule();
    return () => {
      unsubscribeDrag();
      scheduleDrawRef.current = () => {};
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(sizeTimer);
      if (idle) cancelIdle(idle);
      renderer?.dispose();
      rendererRef.current = null;
    };
  }, []);

  // Wake the renderer whenever scenes, layout, time, or playback state changes (0% idle CPU when paused).
  useEffect(() => {
    scheduleDrawRef.current();
  }, [scenes, frameRect.width, frameRect.height, currentOutputTime, isPlaying]);

  return (
    <canvas
      ref={canvasRef}
      data-stage-render-canvas="true"
      data-stage-inline={inline ? "true" : undefined}
      className="absolute left-0 top-0 pointer-events-none"
      style={{ width: frameRect.width, height: frameRect.height, visibility: "hidden" }}
    />
  );
};

// A compiled scene's identity for change detection - the compiled object itself, numbered.
const versions = new WeakMap<CompiledStage, number>();
let nextVersion = 1;
function compiledVersion(c: CompiledStage): number {
  let v = versions.get(c);
  if (!v) versions.set(c, (v = nextVersion++));
  return v;
}

// Idle-time callbacks, falling back to a short timer where the browser has none.
const idleApi = window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
const requestIdle = (fn: () => void): number => (idleApi.requestIdleCallback ? idleApi.requestIdleCallback(fn, { timeout: 500 }) : window.setTimeout(fn, 50));
const cancelIdle = (id: number) => (idleApi.cancelIdleCallback ? idleApi.cancelIdleCallback(id) : window.clearTimeout(id));

// ---------- controls ----------

interface ControlsProps {
  frameRect: FrameRect;
  scenes: StageScene[];
  currentOutputTime: number;
  getOutputTime?: () => number | null;
  selectedSceneId: string | null;
  onSelectScene: (id: string | null) => void;
  onUpdateScene: (id: string, edit: (s: StageScene) => StageScene) => void;
  onDeleteScene: (id: string) => void;
  onDuplicateScene: (id: string) => void;
  isSceneInline?: (id: string) => boolean;
  onToggleScenePlacement?: (id: string) => void;
  onSeek: (t: number) => void;
}

// The element a drag moves: a stacked element moves its stack (the stack places what's in it).
// Where a dragged box may snap: the stage's edges and centre lines, and every other element's
// edges and centre - the nearest within `reach` (stage units) on each axis. Returns the snapped
// shift and the guides to draw (stage units).
type Guide = { axis: "x" | "y"; at: number; from: number; to: number };
function snapMove(box: { x: number; y: number; width: number; height: number }, dx: number, dy: number, others: SampledElement[], stageW: number, reach: number): { dx: number; dy: number; guides: Guide[] } {
  const guides: Guide[] = [];
  const axis = (pos: number, size: number, d: number, targets: { at: number; from: number; to: number }[], key: "x" | "y") => {
    let best: { delta: number; at: number; from: number; to: number } | null = null;
    for (const edge of [pos + d, pos + d + size / 2, pos + d + size]) {
      for (const t of targets) {
        const delta = t.at - edge;
        if (Math.abs(delta) <= reach && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, ...t };
      }
    }
    if (!best) return d;
    guides.push({ axis: key, at: best.at, from: best.from, to: best.to });
    return d + best.delta;
  };
  const xs = [
    { at: 0, from: 0, to: STAGE_HEIGHT },
    { at: stageW / 2, from: 0, to: STAGE_HEIGHT },
    { at: stageW, from: 0, to: STAGE_HEIGHT },
    ...others.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width].map((at) => ({ at, from: Math.min(o.y, box.y + dy), to: Math.max(o.y + o.height, box.y + dy + box.height) }))),
  ];
  const ys = [
    { at: 0, from: 0, to: stageW },
    { at: STAGE_HEIGHT / 2, from: 0, to: stageW },
    { at: STAGE_HEIGHT, from: 0, to: stageW },
    ...others.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height].map((at) => ({ at, from: Math.min(o.x, box.x + dx), to: Math.max(o.x + o.width, box.x + dx + box.width) }))),
  ];
  return { dx: axis(box.x, box.width, dx, xs, "x"), dy: axis(box.y, box.height, dy, ys, "y"), guides };
}

// Distance (stage units) from a point to a connector as drawn now — supports straight, curved
// S-Bezier, and orthogonal elbow connectors using the exact same geometry as stageRenderer.ts.
function connectorDistance(x: number, y: number, a: SampledElement, b: SampledElement, c?: StageElement["connector"]): number {
  if (c && c.routing && c.routing !== "straight") {
    const geo = resolveStageConnectorGeometry(a, b, c);
    if (geo && geo.points.length >= 2) return distanceToPolyline(x, y, geo.points);
  }
  const ax = a.x + a.width / 2, ay = a.y + a.height / 2, bx = b.x + b.width / 2, by = b.y + b.height / 2;
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2));
  return Math.hypot(x - (ax + vx * t), y - (ay + vy * t));
}

// How an element resizes by its handles: which ones it has, whether its proportions are kept unless
// Shift is held (pictures, icons) or kept only with Shift, and whether a corner scales its type.
function resizeRules(e: StageElement | undefined): { handles: string[]; lockAspect: boolean; scalesType: boolean; turns: boolean } {
  const all = HANDLES.map((h) => h.id);
  const corners = ["nw", "ne", "se", "sw"];
  if (!e || e.kind === "connector") return { handles: [], lockAspect: false, scalesType: false, turns: false };
  if (e.kind === "text") return { handles: [...corners, "e", "w"], lockAspect: false, scalesType: true, turns: true };
  if (e.kind === "math") return { handles: corners, lockAspect: true, scalesType: true, turns: true };
  if (e.kind === "icon") return { handles: corners, lockAspect: true, scalesType: false, turns: true };
  if (e.kind === "image") return { handles: all, lockAspect: true, scalesType: false, turns: true };
  if (e.kind === "stack") return { handles: all, lockAspect: false, scalesType: false, turns: false };
  return { handles: all, lockAspect: false, scalesType: false, turns: true };
}

const geoOf = (s: SampledElement): GeoBox => ({ x: s.x, y: s.y, width: s.width, height: s.height, rotation: s.rotation, scale: s.scale, anchorX: s.anchorX, anchorY: s.anchorY });

// The moving edges of a resized, unrotated box snapped to the stage's and the other elements' lines.
function snapResize(r: { x: number; y: number; width: number; height: number }, handle: Handle, others: SampledElement[], stageW: number, reach: number, keepAspect: boolean): { box: typeof r; guides: Guide[] } {
  const guides: Guide[] = [];
  const box = { ...r };
  const xs = [0, stageW / 2, stageW, ...others.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width])];
  const ys = [0, STAGE_HEIGHT / 2, STAGE_HEIGHT, ...others.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height])];
  const nearest = (v: number, list: number[]) => {
    let best: number | null = null;
    for (const t of list) if (Math.abs(t - v) <= reach && (best === null || Math.abs(t - v) < Math.abs(best - v))) best = t;
    return best;
  };
  if (handle.sx !== 0 && !(keepAspect && handle.sy !== 0)) {
    const edge = handle.sx === 1 ? box.x + box.width : box.x;
    const t = nearest(edge, xs);
    if (t !== null) {
      if (handle.sx === 1) box.width = Math.max(4, t - box.x);
      else (box.width = Math.max(4, box.x + box.width - t)), (box.x = t);
      guides.push({ axis: "x", at: t, from: 0, to: STAGE_HEIGHT });
    }
  }
  if (handle.sy !== 0 && !(keepAspect && handle.sx !== 0)) {
    const edge = handle.sy === 1 ? box.y + box.height : box.y;
    const t = nearest(edge, ys);
    if (t !== null) {
      if (handle.sy === 1) box.height = Math.max(4, t - box.y);
      else (box.height = Math.max(4, box.y + box.height - t)), (box.y = t);
      guides.push({ axis: "y", at: t, from: 0, to: stageW });
    }
  }
  return { box, guides };
}

function dragTarget(scene: StageScene, id: string): StageElement | undefined {
  const byId = new Map(scene.elements.map((e) => [e.id, e]));
  let e = byId.get(id);
  while (e?.parent && byId.get(e.parent)?.kind === "stack") e = byId.get(e.parent);
  return e;
}

const StageControls: React.FC<ControlsProps> = ({ frameRect, scenes, currentOutputTime, selectedSceneId, onSelectScene, onUpdateScene, onDeleteScene, onDuplicateScene, isSceneInline, onToggleScenePlacement, onSeek }) => {
  const host = useToolPanelHost();
  const panelRef = useRef<HTMLDivElement>(null);
  const stageAnchorRef = useRef<HTMLSpanElement>(null);
  const editorCtx = useOptionalEditor();
  const inStudioWithInspector =
    editorCtx?.layout.workspaceMode === "studio" && !!editorCtx.layout.rightInspectorOpen;
  const studioSceneHost = inStudioWithInspector ? editorCtx.scenePanelHost : null;
  const [floatingRect, setFloatingRect] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useDockSnap(panelRef, !!host || inStudioWithInspector);
  useEffect(() => {
    if (host || inStudioWithInspector) return;
    const measure = () => {
      const r = stageAnchorRef.current?.getBoundingClientRect();
      if (!r || r.width <= 0) return;
      const top = Math.max(8, r.top - frameRect.top + 8);
      const left = Math.max(8, r.left - frameRect.left + 8);
      const maxHeight = Math.max(180, window.innerHeight - top - 16);
      setFloatingRect((prev) =>
        prev &&
        Math.abs(prev.left - left) < 1 &&
        Math.abs(prev.top - top) < 1 &&
        Math.abs(prev.maxHeight - maxHeight) < 1
          ? prev
          : { left, top, maxHeight }
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [host, inStudioWithInspector, selectedSceneId, frameRect.left, frameRect.top, frameRect.width, frameRect.height]);
  const scene = scenes.find((s) => s.id === selectedSceneId) ?? null;
  const [localSelectedElementIds, setLocalSelectedElementIds] = useState<string[]>([]);
  const selectedElementIds = editorCtx ? editorCtx.selectedSceneElementIds : localSelectedElementIds;
  const setSelectedElementIds = editorCtx ? editorCtx.setSelectedSceneElementIds : setLocalSelectedElementIds;
  const selectedElementId =
    selectedElementIds.length > 0 ? selectedElementIds[selectedElementIds.length - 1] : null;
  const setSelectedElementId = (id: string | null) => setSelectedElementIds(id ? [id] : []);
  const toggleElementId = (id: string) => {
    if (editorCtx) {
      editorCtx.toggleSceneElementId(id);
    } else {
      setLocalSelectedElementIds((prev) =>
        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      );
    }
  };
  const [drag, setDrag] = useState<null | { target: string; targets: string[]; startX: number; startY: number; moved: boolean; dx: number; dy: number; guides: Guide[] }>(null);
  const [marquee, setMarquee] = useState<null | { startX: number; startY: number; curX: number; curY: number; additive: boolean; moved: boolean }>(null);
  const [stageMenu, setStageMenu] = useState<null | { left: number; top: number; elementId: string }>(null);
  const [menuSub, setMenuSub] = useState<null | "bin" | "shape" | "device">(null);
  const [pathPtDrag, setPathPtDrag] = useState<null | { elementId: string; index: number }>(null);
  const copiedStyle = useCopiedStageStyle();
  useEffect(() => {
    setMenuSub(null);
    if (!stageMenu) return;
    const close = (ev: PointerEvent) => {
      if (ev.target instanceof Element && ev.target.closest("[data-stage-context-menu]")) return;
      setStageMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [stageMenu]);
  // A resize or turn by a handle in progress: the box as it was, and the change so far.
  const [xform, setXform] = useState<null | {
    id: string;
    mode: "resize" | "turn";
    handle: Handle;
    startX: number;
    startY: number;
    box: GeoBox;
    next: { x: number; y: number; width: number; height: number; rotation: number };
    guides: Guide[];
  }>(null);
  const [editing, setEditing] = useState<null | { id: string; value: string }>(null);
  // Bending a route by its handle: the bend so far (committed on release).
  const [bending, setBending] = useState<null | { id: string; bend: number; orient?: boolean }>(null);
  // The floating panel (no tools sidebar) folded to its header, to see the stage under it.
  const [folded, setFolded] = useState(false);
  const [compiled, setCompiled] = useState<CompiledStage | null>(scene ? compiledFor(scene) : null);
  useEffect(() => {
    if (!scene) return setCompiled(null);
    setCompiled(compiledFor(scene));
    let cancelled = false;
    void whenCompiled(scene).then((c) => !cancelled && setCompiled(c));
    return () => {
      cancelled = true;
    };
  }, [scene]);
  // Shifts from finished drags go once the scene they were made on has been replaced by its next
  // compilation (the shift is in it now).
  useEffect(() => {
    if (!compiled) return;
    for (const [id, off] of stageDrag.offsets) {
      if (off.from && off.from !== compiled && off.from.scene.id === compiled.scene.id && !(drag && drag.targets.includes(id))) stageDrag.set(id, null);
    }
  }, [compiled, drag]);

  // Prune any selected element IDs that no longer exist (deleted, undone).
  useEffect(() => {
    if (selectedElementIds.length > 0 && scene) {
      const valid = selectedElementIds.filter((id) => scene.elements.some((e) => e.id === id));
      if (valid.length !== selectedElementIds.length) setSelectedElementIds(valid);
    }
  }, [scene, selectedElementIds]);
  useEffect(() => setSelectedElementIds([]), [selectedSceneId]);

  const local = scene ? currentOutputTime - scene.startTime : 0;
  const active = !!scene && isActive(scene, currentOutputTime);
  const beat = scene ? beatIndexAt(scene, Math.max(0, local)) : 0;
  const k = frameRect.height / STAGE_HEIGHT;
  // Everything showing now; boxes are picked by their area, a connector near its line.
  const all: SampledElement[] = useMemo(() => (compiled && active ? sampleStage(compiled, local) : []), [compiled, active, local]);
  const cam = useMemo(
    () => (compiled && active ? sampleStageCamera(compiled, local) : { zoom: 1, panX: 0, panY: 0, tilt: 0, moving: false }),
    [compiled, active, local]
  );
  const samples = useMemo(() => all.filter((s) => s.kind !== "connector"), [all]);
  const byId = useMemo(() => new Map(all.map((s) => [s.id, s])), [all]);
  const sceneRef = useRef(scene);
  sceneRef.current = scene;

  // Keys while a scene is open: Delete removes the selected element (or, with none, the scene), Esc
  // lets the selection go, arrows nudge it in this beat (Shift: ten units). Typing anywhere is left
  // alone.
  useEffect(() => {
    if (!selectedSceneId) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      const sc = sceneRef.current;
      // Ctrl+Alt+C / Ctrl+Alt+V: Copy & Paste visual style across Stage elements.
      if (sc && (e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "c" && selectedElementId) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const at = Math.max(0, currentOutputTime - sc.startTime);
        copyElementStyle(sc, beatIndexAt(sc, at), selectedElementId);
        return;
      }
      if (sc && (e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === "v" && selectedElementIds.length > 0 && copiedStyle) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const at = Math.max(0, currentOutputTime - sc.startTime);
        onUpdateScene(sc.id, (s) => applyElementStyle(s, beatIndexAt(sc, at), selectedElementIds, copiedStyle));
        return;
      }
      // Ctrl+D: a copy of the selected element, selected.
      if (sc && selectedElementId && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        e.stopImmediatePropagation();
        let made = "";
        onUpdateScene(sc.id, (s) => {
          const r = duplicateElement(s, selectedElementId);
          made = r.id;
          return r.scene;
        });
        window.setTimeout(() => made && setSelectedElementId(made), 0);
        return;
      }
      if (!sc || e.ctrlKey || e.metaKey || e.altKey) return;
      const at = Math.max(0, currentOutputTime - sc.startTime);
      const b = beatIndexAt(sc, at);
      if (e.key === "Escape") {
        if (stageMenu) {
          setStageMenu(null);
          return;
        }
        if (selectedElementIds.length > 0) setSelectedElementIds([]);
        else onSelectScene(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (selectedElementIds.length > 0) {
          onUpdateScene(sc.id, (s) => selectedElementIds.reduce((acc, id) => deleteElement(acc, id), s));
          setSelectedElementIds([]);
        } else {
          onDeleteScene(sc.id);
          onSelectScene(null);
        }
        return;
      }
      const step = e.shiftKey ? 10 : 1;
      const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!move || selectedElementIds.length === 0 || !isActive(sc, currentOutputTime)) return;
      const targets = Array.from(
        new Set(selectedElementIds.map((id) => dragTarget(sc, id)?.id).filter((id): id is string => !!id))
      );
      if (targets.length === 0) return;
      // The player steps/seeks on arrows too - with an element selected, they're the element's.
      e.preventDefault();
      e.stopImmediatePropagation();
      onUpdateScene(sc.id, (s) =>
        targets.reduce((acc, tid) => {
          const p = elementInBeat(acc, b, tid);
          return p ? setElementProps(acc, b, tid, { x: p.x + move[0], y: p.y + move[1] }) : acc;
        }, s)
      );
    };
    // Capture, so this runs before the player's and the timeline's own key handlers.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selectedSceneId, selectedElementId, selectedElementIds, currentOutputTime, onUpdateScene, onDeleteScene, onSelectScene]);

  if (!scene) return null;

  const selected = samples.find((s) => s.id === selectedElementId);
  const camRad = (cam.tilt * Math.PI) / 180;
  const camCos = Math.cos(camRad);
  const camSin = Math.sin(camRad);
  const clientToStage = (clientX: number, clientY: number, box: DOMRect) => {
    const rx = (clientX - box.left - box.width / 2) / cam.zoom;
    const ry = (clientY - box.top - box.height / 2) / cam.zoom;
    const ux = rx * camCos + ry * camSin;
    const uy = -rx * camSin + ry * camCos;
    return { x: scene.width / 2 + cam.panX + ux / k, y: STAGE_HEIGHT / 2 + cam.panY + uy / k };
  };
  const screenDeltaToStage = (dxPx: number, dyPx: number) => {
    const rx = dxPx / (cam.zoom * k);
    const ry = dyPx / (cam.zoom * k);
    return { dx: rx * camCos + ry * camSin, dy: -rx * camSin + ry * camCos };
  };
  const hit = (clientX: number, clientY: number, box: DOMRect, cycleBehind = false, includeLocked = false): SampledElement | null => {
    const { x, y } = clientToStage(clientX, clientY, box);
    const hits: SampledElement[] = [];
    for (let i = samples.length - 1; i >= 0; i--) {
      const s = samples[i];
      if (!includeLocked && scene.elements.find((el) => el.id === s.id)?.locked) continue;
      if (insideBox(geoOf(s), x, y)) hits.push(s);
    }
    if (hits.length > 0) {
      if (cycleBehind && hits.length > 1 && selectedElementId) {
        const curIdx = hits.findIndex((h) => h.id === selectedElementId);
        if (curIdx >= 0) return hits[(curIdx + 1) % hits.length];
      }
      return hits[0];
    }
    // Nearest line within a few screen pixels.
    let near: SampledElement | null = null;
    let nearest = 8 / (k * cam.zoom);
    for (const s of all) {
      const el = scene.elements.find((xEl) => xEl.id === s.id);
      if (!includeLocked && el?.locked) continue;
      const c = s.kind === "connector" ? el?.connector : undefined;
      const a = c && byId.get(c.from);
      const b = c && byId.get(c.to);
      if (!a || !b) continue;
      const d = connectorDistance(x, y, a, b, c);
      if (d < nearest) {
        nearest = d;
        near = s;
      }
    }
    return near;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stageMenu) setStageMenu(null);
    if (editing || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // Alt+Click cycles through stacked elements under the cursor (e.g. pick a button/card shape behind text).
    const found = hit(e.clientX, e.clientY, rect, e.altKey);
    if (!found) {
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      if (!additive) setSelectedElementIds([]);
      const pt = clientToStage(e.clientX, e.clientY, rect);
      e.currentTarget.setPointerCapture(e.pointerId);
      setMarquee({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y, additive, moved: false });
      return;
    }
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      toggleElementId(found.id);
      return;
    }
    // If clicking an element that's already part of a multi-selection, keep the group selected so dragging moves all of them together!
    const nextIds = selectedElementIds.includes(found.id) && selectedElementIds.length > 1
      ? [...selectedElementIds.filter((id) => id !== found.id), found.id]
      : [found.id];
    setSelectedElementIds(nextIds);
    // Multi-selection drag: skip connectors because they automatically stay anchored to their `from`/`to` shapes!
    const nonConnectorIds = nextIds.filter((id) => scene.elements.find((el) => el.id === id)?.kind !== "connector");
    if (found.kind === "connector" && nonConnectorIds.length === 0) {
      const connEl = scene.elements.find((el) => el.id === found.id);
      if (connEl?.connector && (connEl.connector.routing === "curved" || connEl.connector.routing === "orthogonal")) {
        const startX = e.clientX;
        const startY = e.clientY;
        const baseOff = { x: connEl.connector.curveOffset?.x ?? 0, y: connEl.connector.curveOffset?.y ?? 0 };
        const elId = connEl.id;
        let moved = false;
        const onMove = (ev: PointerEvent) => {
          if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
          moved = true;
          const { dx, dy } = screenDeltaToStage(ev.clientX - startX, ev.clientY - startY);
          onUpdateScene(scene.id, (sc) => ({
            ...sc,
            elements: sc.elements.map((el) =>
              el.id === elId && el.connector
                ? {
                    ...el,
                    connector: {
                      ...el.connector,
                      curveOffset: { x: Math.round(baseOff.x + dx), y: Math.round(baseOff.y + dy) },
                    },
                  }
                : el
            ),
          }));
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      }
      return;
    }
    const primaryDragId = found.kind === "connector" ? nonConnectorIds[0] : found.id;
    const target = dragTarget(scene, primaryDragId);
    if (!target) return;
    const targets = Array.from(
      new Set(nonConnectorIds.map((id) => dragTarget(scene, id)?.id).filter((id): id is string => !!id))
    );
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ target: target.id, targets, startX: e.clientX, startY: e.clientY, moved: false, dx: 0, dy: 0, guides: [] });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (marquee) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const pt = clientToStage(e.clientX, e.clientY, rect);
      const moved = marquee.moved || Math.hypot(pt.x - marquee.startX, pt.y - marquee.startY) > 6 / Math.max(0.1, k * cam.zoom);
      setMarquee({ ...marquee, curX: pt.x, curY: pt.y, moved });
      return;
    }
    if (xform) {
      const { dx, dy } = screenDeltaToStage(e.clientX - xform.startX, e.clientY - xform.startY);
      const element = scene.elements.find((el) => el.id === xform.id);
      const rules = resizeRules(element);
      let next = { ...xform.next };
      let guides: Guide[] = [];
      if (xform.mode === "turn") {
        const origin = { x: xform.startX, y: xform.startY };
        const at = { x: e.clientX, y: e.clientY };
        const rect = (e.currentTarget as HTMLElement).closest("[data-stage-surface]")?.getBoundingClientRect();
        if (rect) {
          const toStage = (p: { x: number; y: number }) => clientToStage(p.x, p.y, rect);
          next.rotation = turnBox(xform.box, toStage(origin), toStage(at), e.shiftKey);
        }
      } else {
        // Shift flips the proportion rule: kept for pictures and icons unless held, free for the rest unless held.
        const keepAspect = rules.lockAspect !== e.shiftKey || (rules.scalesType && xform.handle.sx !== 0 && xform.handle.sy !== 0);
        const r = resizeBox(xform.box, xform.handle, dx, dy, { keepAspect, fromCentre: e.altKey, minSize: 8 });
        let box = r;
        if (!e.ctrlKey && Math.abs(xform.box.rotation % 360) < 0.01 && xform.box.scale === 1) {
          const others = samples.filter((o) => o.id !== xform.id);
          const snapped = snapResize(r, xform.handle, others, scene.width, 6 / (k * cam.zoom), keepAspect);
          box = snapped.box;
          guides = snapped.guides;
        }
        next = { ...next, ...box };
      }
      const b = xform.box;
      stageDrag.set(xform.id, { dx: next.x - b.x, dy: next.y - b.y, dw: next.width - b.width, dh: next.height - b.height, dr: next.rotation - b.rotation, from: compiled });
      setXform({ ...xform, next, guides });
      return;
    }
    if (!drag) return;
    let { dx, dy } = screenDeltaToStage(e.clientX - drag.startX, e.clientY - drag.startY);
    // Shift keeps the move to one axis - whichever it has gone further along.
    if (e.shiftKey) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    const moved = drag.moved || Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 3;
    let guides: Guide[] = [];
    // Snaps to the stage and the other elements, as in Keynote; Alt moves freely.
    const box = selected ?? samples.find((s) => s.id === drag.target);
    if (moved && box && !e.altKey && !e.shiftKey) {
      const targetSet = new Set(drag.targets);
      const moving = new Set(scene.elements.filter((el) => targetSet.has(el.id) || (dragTarget(scene, el.id)?.id ? targetSet.has(dragTarget(scene, el.id)!.id) : false)).map((el) => el.id));
      const snapped = snapMove(box, dx, dy, samples.filter((s) => !moving.has(s.id)), scene.width, 6 / (k * cam.zoom));
      dx = snapped.dx;
      dy = snapped.dy;
      guides = snapped.guides;
    }
    if (moved) {
      for (const tid of drag.targets) stageDrag.set(tid, { dx, dy, from: compiled });
    }
    setDrag({ ...drag, moved, dx, dy, guides });
  };
  const onPointerUp = () => {
    if (marquee) {
      if (marquee.moved) {
        const minX = Math.min(marquee.startX, marquee.curX);
        const maxX = Math.max(marquee.startX, marquee.curX);
        const minY = Math.min(marquee.startY, marquee.curY);
        const maxY = Math.max(marquee.startY, marquee.curY);
        const picked = samples
          .filter((s) => {
            if (scene.elements.find((el) => el.id === s.id)?.locked) return false;
            return s.x + s.width >= minX && s.x <= maxX && s.y + s.height >= minY && s.y <= maxY;
          })
          .map((s) => s.id);
        if (picked.length > 0) {
          setSelectedElementIds(
            marquee.additive ? Array.from(new Set([...selectedElementIds, ...picked])) : picked
          );
        }
      }
      setMarquee(null);
      return;
    }
    if (xform) {
      const { id, box: b, next } = xform;
      const element = scene.elements.find((el) => el.id === id);
      const at = elementInBeat(scene, beat, id);
      const changed = next.x !== b.x || next.y !== b.y || next.width !== b.width || next.height !== b.height || next.rotation !== b.rotation;
      if (at && element && changed) {
        const rules = resizeRules(element);
        const corner = xform.handle.sx !== 0 && xform.handle.sy !== 0;
        onUpdateScene(scene.id, (sc) => {
          if (xform.mode === "turn") return setElementProps(sc, beat, id, { rotation: next.rotation });
          const f = b.width > 0 ? next.width / b.width : 1;
          let out = setElementProps(sc, beat, id, { x: at.x + (next.x - b.x), y: at.y + (next.y - b.y), width: Math.max(8, at.width + (next.width - b.width)), height: Math.max(8, at.height + (next.height - b.height)) });
          // A corner on text or an equation scales its type with the box.
          if (rules.scalesType && corner && element.textLook) {
            const size = Math.round(Math.max(6, Math.min(600, element.textLook.fontSize * f)) * 10) / 10;
            out = { ...out, elements: out.elements.map((el) => (el.id === id ? { ...el, textLook: { ...el.textLook!, fontSize: size } } : el)) };
          }
          return out;
        });
      } else stageDrag.set(id, null);
      setXform(null);
      return;
    }
    if (!drag) return;
    // A moved element keeps its shift until the moved scene has compiled (the effect below) - the
    // preview holds it where it was let go instead of snapping back meanwhile.
    if (!drag.moved) {
      for (const tid of drag.targets) stageDrag.set(tid, null);
    }
    if (drag.moved) {
      const targets = drag.targets;
      onUpdateScene(scene.id, (s) =>
        targets.reduce((acc, tid) => {
          const at = elementInBeat(acc, beat, tid);
          return at ? setElementProps(acc, beat, tid, { x: at.x + drag.dx, y: at.y + drag.dy }) : acc;
        }, s)
      );
    }
    setDrag(null);
  };
  const startXform = (e: React.PointerEvent, mode: "resize" | "turn", handle: Handle) => {
    if (!selected || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const box = geoOf(selected);
    setXform({ id: selected.id, mode, handle, startX: e.clientX, startY: e.clientY, box, next: { x: box.x, y: box.y, width: box.width, height: box.height, rotation: box.rotation }, guides: [] });
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const found = hit(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
    const element = found && scene.elements.find((el) => el.id === found.id);
    // An equation is edited in the panel, which knows TeX: focus its field.
    if (found && element?.kind === "math") {
      setSelectedElementId(found.id);
      window.setTimeout(() => window.dispatchEvent(new CustomEvent("stage-edit-math", { detail: found.id })), 30);
      return;
    }
    if (!found || (element?.kind !== "text" && element?.kind !== "shape")) return;
    setSelectedElementId(found.id);
    setEditing({ id: found.id, value: elementInBeat(scene, beat, found.id)?.text ?? "" });
  };
  const commitEdit = () => {
    if (!editing) return;
    const { id, value } = editing;
    setEditing(null);
    const el = scene.elements.find((item) => item.id === id);
    const cur = elementInBeat(scene, beat, id);
    const prevText = cur?.text ?? "";
    if (el?.kind === "shape") {
      const nextText = value.length > 0 ? value : undefined;
      if ((nextText ?? "") === prevText) return;
      onUpdateScene(scene.id, (s) => {
        let next = setElementProps(s, beat, id, { text: nextText });
        if (nextText && !el.textLook) {
          const look = defaultShapeTextLook({
            width: cur?.width ?? el.props.width,
            height: cur?.height ?? el.props.height,
            color: cur?.color ?? el.props.color,
          });
          next = {
            ...next,
            elements: next.elements.map((item) => (item.id === id ? { ...item, textLook: look } : item)),
          };
        }
        return next;
      });
      return;
    }
    if (value !== prevText) onUpdateScene(scene.id, (s) => setElementProps(s, beat, id, { text: value }));
  };

  // Where things stand, for placing new elements clear of them: this beat as it looks at rest -
  // not the playhead's moment, which may be before anything has arrived.
  const occupied = compiled ? sampleStage(compiled, beatRestTime(scene, beat) - scene.startTime).filter((s) => s.kind !== "connector") : [];
  const selectedAny = all.find((s) => s.id === selectedElementId);
  const selectedElement = scene.elements.find((el) => el.id === selectedElementId);
  // The box follows the element exactly: the live drag, then - until the moved scene compiles - the
  // shift the preview still holds it at.
  const targetId = selected ? dragTarget(scene, selected.id)?.id : undefined;
  const held = targetId ? stageDrag.offsets.get(targetId) : undefined;
  const shift = drag?.moved && targetId === drag.target ? { dx: drag.dx, dy: drag.dy } : held && held.from === compiled ? held : { dx: 0, dy: 0 };
  const editingSample = editing ? samples.find((s) => s.id === editing.id) : undefined;
  const editingElement = editing ? scene.elements.find((el) => el.id === editing.id) : undefined;
  const editingLook = editingElement?.textLook;

  const panel = (
    <StageDockedPanel
      scene={scene}
      occupied={occupied}
      beat={beat}
      playhead={currentOutputTime}
      selectedElementId={selectedElementId}
      selectedElementIds={selectedElementIds}
      onSelectElement={setSelectedElementId}
      onToggleElement={toggleElementId}
      onUpdate={(edit) => onUpdateScene(scene.id, edit)}
      onSeek={onSeek}
      onDuplicate={() => onDuplicateScene(scene.id)}
      isInline={isSceneInline ? isSceneInline(scene.id) : undefined}
      onTogglePlacement={onToggleScenePlacement ? () => onToggleScenePlacement(scene.id) : undefined}
      onDelete={() => {
        onDeleteScene(scene.id);
        onSelectScene(null);
      }}
    />
  );
  const header = (
    <div data-tool-drag-handle className="flex items-center justify-between gap-2">
      <span className="text-[11px] font-medium uppercase tracking-wider text-teal-300/80 flex items-center gap-1.5">
        <IoLayersOutline size={13} />
        Scene
      </span>
      <span className="flex items-center gap-0.5">
        {!host && (
          <button type="button" title={folded ? "Show the scene's settings" : "Fold the settings away to see the stage"} onClick={() => setFolded((f) => !f)} className="shrink-0 p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white">
            {folded ? <IoChevronDown size={14} /> : <IoChevronUp size={14} />}
          </button>
        )}
        <button type="button" title="Done (Esc)" onClick={() => onSelectScene(null)} className="shrink-0 p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white">
          <IoClose size={14} />
        </button>
      </span>
    </div>
  );
  // With the tools sidebar open the panel lives there (the portal below). Without it, it sits in the
  // dark letterbox left of the stage, never over the scene - narrowing to fit, and only overlapping
  // the frame's left edge when even a narrow panel can't fit beside it.
  const gutter = frameRect.left;
  const PANEL_MIN = 260;
  const panelWidth = Math.min(340, Math.max(PANEL_MIN, gutter - 16));
  const floatingStyle: React.CSSProperties = {
    left: 8 - gutter,
    top: 8 - frameRect.top,
    width: panelWidth,
    // Down to the bottom of the player's picture area. While editing, the transport bar already sits
    // below that area (VideoPlayer's .editing layout), so only in fullscreen - where the bar floats
    // over the picture - is its height kept clear; subtracting it always left an empty black strip
    // under the panel with its last settings cut off above it.
    maxHeight: Math.max(160, frameRect.height + 2 * frameRect.top - 16 - (document.querySelector(".video-container.editing") ? 0 : 64)),
  };

  const camTransform =
    cam.zoom !== 1 || cam.panX !== 0 || cam.panY !== 0 || cam.tilt !== 0
      ? `scale(${cam.zoom}) rotate(${cam.tilt}deg) translate(${-cam.panX * k}px, ${-cam.panY * k}px)`
      : undefined;

  return (
    <>
      {active && (
        <div
          className="absolute left-0 top-0 overflow-hidden"
          data-stage-surface=""
          style={{ width: frameRect.width, height: frameRect.height, pointerEvents: "auto", cursor: drag?.moved ? "grabbing" : "default" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={onDoubleClick}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const found = hit(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect(), false, true);
            if (!found) {
              setStageMenu(null);
              return;
            }
            if (!selectedElementIds.includes(found.id)) {
              setSelectedElementIds([found.id]);
            }
            setStageMenu({
              left: Math.max(8, Math.min(window.innerWidth - 200, e.clientX)),
              top: Math.max(8, Math.min(window.innerHeight - 280, e.clientY)),
              elementId: found.id,
            });
          }}
          title={selected ? "Drag to move · Ctrl+click or drag box to multi-select · Right-click for actions" : "Click or drag box to select elements"}
        >
          <div className="absolute inset-0" style={{ transformOrigin: "50% 50%", transform: camTransform }}>
          {marquee?.moved && (
            <div
              className="absolute pointer-events-none rounded-[2px] border border-sky-400 bg-sky-400/15 z-40"
              style={{
                left: Math.min(marquee.startX, marquee.curX) * k,
                top: Math.min(marquee.startY, marquee.curY) * k,
                width: Math.abs(marquee.curX - marquee.startX) * k,
                height: Math.abs(marquee.curY - marquee.startY) * k,
              }}
            />
          )}
          {!drag?.moved &&
            !xform &&
            samples.map((s) => {
              if (s.id === selectedElementId) return null;
              const isMultiSelected = selectedElementIds.includes(s.id);
              return (
                <div
                  key={s.id}
                  className={`absolute rounded-[3px] transition-[outline-color] duration-100 ${
                    isMultiSelected
                      ? "outline outline-2 outline-sky-400/90 bg-sky-400/[0.06]"
                      : "outline outline-1 outline-white/0 hover:outline-sky-300/70"
                  }`}
                  style={{ left: s.x * k, top: s.y * k, width: s.width * k, height: s.height * k, transformOrigin: `${s.anchorX * 100}% ${s.anchorY * 100}%`, transform: s.rotation || s.scale !== 1 ? `rotate(${s.rotation}deg) scale(${s.scale})` : undefined }}
                />
              );
            })}
          {/* Smart guides while dragging. */}
          {[...(drag?.moved ? drag.guides : []), ...(xform?.guides ?? [])].map((g, i) =>
              g.axis === "x" ? (
                <div key={i} className="absolute w-px bg-fuchsia-400 pointer-events-none" style={{ left: g.at * k, top: g.from * k, height: (g.to - g.from) * k }} />
              ) : (
                <div key={i} className="absolute h-px bg-fuchsia-400 pointer-events-none" style={{ top: g.at * k, left: g.from * k, width: (g.to - g.from) * k }} />
              )
            )}
          {/* The route into this beat: where it was (a ghost), the arc it travels, a handle to bend it. */}
          {selectedElement && !editing && !drag?.moved && !xform && beat > 0 && (() => {
            const id = selectedElement.id;
            if (selectedElement.parent && scene.elements.find((e) => e.id === selectedElement.parent)?.kind === "stack") return null;
            const a = elementInBeat(scene, beat - 1, id);
            const b = elementInBeat(scene, beat, id);
            if (!a || !b || !a.visible || !b.visible) return null;
            const ax = a.x + a.width / 2, ay = a.y + a.height / 2, bx = b.x + b.width / 2, by = b.y + b.height / 2;
            const len = Math.hypot(bx - ax, by - ay);
            if (len < 4) return null;
            const saved = scene.beats[beat].paths?.[id];
            const bend = bending?.id === id ? bending.bend : saved?.bend ?? 0;
            // Sideways, to the left of the direction of travel (as the engine bends it).
            const nx = (by - ay) / len, ny = -(bx - ax) / len;
            const mx = (ax + bx) / 2, my = (ay + by) / 2;
            const peak = { x: mx + nx * bend * len, y: my + ny * bend * len };
            const ctrl = { x: mx + nx * 2 * bend * len, y: my + ny * 2 * bend * len };
            // The arrowhead along the curve's direction at its end.
            const tx = bx - ctrl.x, ty = by - ctrl.y;
            const tl = Math.hypot(tx, ty) || 1;
            const ah = 9 / k;
            const head = [
              [bx, by],
              [bx - (tx / tl) * ah * 1.6 + (ty / tl) * ah * 0.8, by - (ty / tl) * ah * 1.6 - (tx / tl) * ah * 0.8],
              [bx - (tx / tl) * ah * 1.6 - (ty / tl) * ah * 0.8, by - (ty / tl) * ah * 1.6 + (tx / tl) * ah * 0.8],
            ];
            return (
              <svg className="absolute left-0 top-0 overflow-visible pointer-events-none" width={frameRect.width} height={frameRect.height}>
                <rect x={a.x * k} y={a.y * k} width={a.width * k} height={a.height * k} rx={4} fill="none" stroke="rgb(56 189 248 / 0.55)" strokeDasharray="4 4" />
                <path d={`M${ax * k},${ay * k} Q${ctrl.x * k},${ctrl.y * k} ${bx * k},${by * k}`} fill="none" stroke="rgb(56 189 248 / 0.9)" strokeWidth={1.5} strokeDasharray="6 5" />
                <polygon points={head.map(([x, y]) => `${x * k},${y * k}`).join(" ")} fill="rgb(56 189 248)" />
                <circle
                  cx={peak.x * k}
                  cy={peak.y * k}
                  r={6}
                  fill={bend ? "rgb(56 189 248)" : "white"}
                  stroke="rgb(14 165 233)"
                  strokeWidth={1.5}
                  className="pointer-events-auto cursor-move"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    (e.currentTarget as Element).setPointerCapture(e.pointerId);
                    setBending({ id, bend, orient: saved?.orient });
                  }}
                  onPointerMove={(e) => {
                    if (!bending) return;
                    const rect = (e.currentTarget as Element).closest("[data-stage-surface]")!.getBoundingClientRect();
                    const { x: px, y: py } = clientToStage(e.clientX, e.clientY, rect);
                    let next = ((px - mx) * nx + (py - my) * ny) / len;
                    next = Math.max(-1, Math.min(1, next));
                    // Near the line it snaps straight.
                    if (Math.abs(next * len) < 8 / k) next = 0;
                    setBending({ ...bending, bend: Math.round(next * 100) / 100 });
                  }}
                  onPointerUp={() => {
                    if (!bending) return;
                    const { bend: nb, orient } = bending;
                    setBending(null);
                    onUpdateScene(scene.id, (sc) => setPath(sc, beat, id, nb ? { bend: nb, orient } : null));
                  }}
                >
                  <title>Drag to bend its route into this beat - back onto the line for straight</title>
                </circle>
              </svg>
            );
          })()}
          {selected && !editing && (() => {
            const rules = resizeRules(selectedElement);
            // Until a resize or turn has compiled in, the preview holds it - and so does the frame.
            const own = !xform ? stageDrag.offsets.get(selected.id) : undefined;
            const kept = own && own.from === compiled ? own : undefined;
            const live = xform
              ? { ...xform.next, scale: selected.scale }
              : { x: selected.x + shift.dx, y: selected.y + shift.dy, width: selected.width + (kept?.dw ?? 0), height: selected.height + (kept?.dh ?? 0), rotation: selected.rotation + (kept?.dr ?? 0), scale: selected.scale };
            const inv = 1 / (live.scale || 1);
            const showHandles = !drag?.moved && !(xform && xform.mode === "turn");
            return (
            <>
            <div
              className="absolute pointer-events-none"
              style={{
                left: live.x * k,
                top: live.y * k,
                width: live.width * k,
                height: live.height * k,
                transformOrigin: `${selected.anchorX * 100}% ${selected.anchorY * 100}%`,
                transform: live.rotation || live.scale !== 1 ? `rotate(${live.rotation}deg) scale(${live.scale})` : undefined,
              }}
            >
              <div className="absolute -inset-[2px] rounded-[3px] outline outline-2 outline-sky-400" style={{ outlineWidth: 2 * inv }} />
              {showHandles &&
                HANDLES.filter((h) => rules.handles.includes(h.id)).map((h) => (
                  <div
                    key={h.id}
                    onPointerDown={(e) => startXform(e, "resize", h)}
                    className="absolute w-[10px] h-[10px] -ml-[5px] -mt-[5px] rounded-[2px] bg-white ring-1 ring-sky-500 shadow pointer-events-auto hover:scale-125 transition-transform"
                    style={{ left: `${(h.sx + 1) * 50}%`, top: `${(h.sy + 1) * 50}%`, cursor: h.cursor, transform: `scale(${inv})` }}
                    title={rules.scalesType && h.sx !== 0 && h.sy !== 0 ? "Drag to scale it - Alt: from the centre" : rules.lockAspect ? "Drag to resize - Shift: free proportions, Alt: from the centre" : "Drag to resize - Shift: keep proportions, Alt: from the centre, Ctrl: no snapping"}
                  />
                ))}
              {showHandles && rules.turns && (
                <>
                  <div className="absolute left-1/2 w-px bg-sky-400" style={{ top: -22 * inv, height: 20 * inv }} />
                  <div
                    onPointerDown={(e) => startXform(e, "turn", { sx: 0, sy: -1 })}
                    className="absolute left-1/2 w-3 h-3 -ml-1.5 rounded-full bg-white ring-1 ring-sky-500 shadow pointer-events-auto cursor-grab hover:scale-125 transition-transform"
                    style={{ top: -30 * inv, transform: `scale(${inv})` }}
                    title="Drag to turn it - Shift: steps of 15°"
                  />
                </>
              )}
            </div>
            {/* What it is, and where it is while it moves - upright, above the box however it's turned. */}
            {(() => {
              const corners = boxCorners({ ...live, anchorX: selected.anchorX, anchorY: selected.anchorY });
              const left = Math.min(...corners.map((c) => c.x));
              const right = Math.max(...corners.map((c) => c.x));
              const top = Math.min(...corners.map((c) => c.y));
              const bottom = Math.max(...corners.map((c) => c.y));
              const knob = rules.turns && !live.rotation ? 34 : 0;
              const centerX = ((left + right) / 2) * k;
              const clampedBarLeft = Math.max(8, Math.min(frameRect.width - 216, centerX - 104));
              const barTop =
                bottom * k + 10 + 34 < frameRect.height
                  ? bottom * k + 10
                  : Math.max(6, top * k - 42 - knob);
              const curProps = selectedElement ? elementInBeat(scene, beat, selectedElement.id) : null;
              const curColorHex = stageColorToHex(curProps?.color);
              const curBgHex = stageColorToHex(selectedElement?.textLook?.backgroundColor);
              const curBorderHex = stageColorToHex(selectedElement?.shape?.stroke?.color);
              return (
                <>
                  <span
                    className="absolute whitespace-nowrap rounded bg-sky-500 px-1.5 py-0.5 text-[10px] font-medium text-white shadow pointer-events-none"
                    style={{ left: Math.max(4, left * k), top: Math.max(4, top * k - 24 - knob) }}
                  >
                    {xform?.mode === "turn"
                      ? `${Math.round(live.rotation)}°`
                      : xform
                        ? `${Math.round(live.width)} × ${Math.round(live.height)}`
                        : drag?.moved
                          ? `${Math.round(selected.x + shift.dx)}, ${Math.round(selected.y + shift.dy)}`
                          : selectedElement?.kind === "text"
                            ? "Text · double-click to edit · Alt+click behind"
                            : selectedElement?.kind === "math"
                              ? "Equation · double-click to edit"
                              : selectedElement?.kind === "graph"
                                ? "Graph"
                                : selectedElement?.kind === "icon"
                                  ? "Icon · right-click to replace"
                                  : selectedElement?.kind === "shape"
                                    ? "Shape · double-click to type · right-click to replace"
                                    : selectedElement?.kind === "image"
                                      ? "Image · right-click to replace"
                                      : selectedElement?.kind === "device"
                                        ? "Device · right-click to replace screen"
                                        : selectedElement?.kind === "path"
                                          ? "Bezier Curve · drag blue handles"
                                          : "Element"}
                  </span>

                  {/* Floating Canva/Figma-style Mini Action Bar for quick color, button fill, Z-order, duplicate & delete */}
                  {showHandles && selectedElement && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      style={{ left: clampedBarLeft, top: barTop }}
                      className="absolute z-30 flex items-center gap-1 px-1.5 py-1 rounded-lg bg-neutral-950/92 backdrop-blur-md border border-white/15 shadow-xl pointer-events-auto text-white/85"
                    >
                      {(selectedElement.kind === "text" ||
                        selectedElement.kind === "shape" ||
                        selectedElement.kind === "icon" ||
                        selectedElement.kind === "math") && (
                        <div
                          title={selectedElement.kind === "shape" ? "Shape fill color" : "Text / ink color"}
                          className="flex items-center gap-1 px-1 py-0.5 rounded hover:bg-white/10 text-[10px]"
                        >
                          <span className="text-white/60">
                            {selectedElement.kind === "shape" ? "Fill" : "A"}
                          </span>
                          <ColorInput
                            value={curColorHex ?? "#0f172a"}
                            onChange={(e) =>
                              onUpdateScene(scene.id, (sc) =>
                                setElementProps(sc, beat, selectedElement.id, { color: e.target.value })
                              )
                            }
                            style={
                              curColorHex
                                ? undefined
                                : {
                                    background:
                                      "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.06)",
                                  }
                            }
                            className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer"
                          />
                        </div>
                      )}
                      {(selectedElement.kind === "shape" || selectedElement.kind === "image") && (
                        <div className="flex items-center gap-1 border-l border-white/10 pl-1">
                          <div
                            title={
                              curBorderHex
                                ? `Border / outline color (${curBorderHex}) — click to change`
                                : "No border — click to add a colored border / outline"
                            }
                            className="flex items-center gap-1 px-1 py-0.5 rounded hover:bg-white/10 text-[10px]"
                          >
                            <span className="text-white/60">Border</span>
                            <ColorInput
                              value={curBorderHex ?? "#38bdf8"}
                              onChange={(e) => {
                                const borderColor = e.target.value;
                                onUpdateScene(scene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === selectedElement.id
                                      ? {
                                          ...item,
                                          shape: {
                                            ...item.shape,
                                            stroke: {
                                              ...(item.shape?.stroke ?? { width: 4, align: "outside" as const }),
                                              color: borderColor,
                                            },
                                          },
                                        }
                                      : item
                                  ),
                                }));
                              }}
                              style={
                                curBorderHex
                                  ? undefined
                                  : {
                                      background:
                                        "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.06)",
                                    }
                              }
                              className={`w-4 h-4 rounded-sm cursor-pointer ${
                                curBorderHex ? "ring-1 ring-teal-400/70" : "ring-1 ring-white/30"
                              }`}
                            />
                          </div>
                          {selectedElement.shape?.stroke && (
                            <button
                              type="button"
                              title="Remove border"
                              onClick={() =>
                                onUpdateScene(scene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === selectedElement.id && item.shape
                                      ? { ...item, shape: { ...item.shape, stroke: undefined } }
                                      : item
                                  ),
                                }))
                              }
                              className="w-4 h-4 flex items-center justify-center rounded hover:bg-white/10 text-white/50 hover:text-white text-[9px]"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      )}
                      {selectedElement.kind === "shape" && curProps?.text && (
                        <div
                          title="Text color inside shape"
                          className="flex items-center gap-1 border-l border-white/10 pl-1.5 pr-1 py-0.5 rounded hover:bg-white/10 text-[10px]"
                        >
                          <span className="text-white/60">A</span>
                          <ColorInput
                            value={stageColorToHex(selectedElement.textLook?.color ?? autoShapeTextColor(curProps.color)) ?? "#ffffff"}
                            onChange={(e) => {
                              const nextInk = e.target.value;
                              onUpdateScene(scene.id, (sc) => ({
                                ...sc,
                                elements: sc.elements.map((item) =>
                                  item.id === selectedElement.id
                                    ? {
                                        ...item,
                                        textLook: {
                                          ...(item.textLook ??
                                            defaultShapeTextLook({
                                              width: curProps.width,
                                              height: curProps.height,
                                              color: curProps.color,
                                            })),
                                          color: nextInk,
                                        },
                                      }
                                    : item
                                ),
                              }));
                            }}
                            className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer"
                          />
                        </div>
                      )}
                      {selectedElement.kind === "text" && (
                        <div className="flex items-center gap-1 border-l border-white/10 pl-1">
                          <div
                            title={
                              curBgHex
                                ? `Button / pill background (${curBgHex})`
                                : "No background — click to add button / pill fill"
                            }
                            className="flex items-center gap-1 px-1 py-0.5 rounded hover:bg-white/10 text-[10px]"
                          >
                            <span className="text-white/60">Bg</span>
                            <ColorInput
                              value={curBgHex ?? "#0f172a"}
                              onChange={(e) => {
                                const bg = e.target.value;
                                onUpdateScene(scene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === selectedElement.id
                                      ? {
                                          ...item,
                                          textLook: {
                                            ...(item.textLook ?? { fontSize: 44 }),
                                            backgroundColor: bg,
                                            cornerStyle: item.textLook?.cornerStyle ?? "pill",
                                            paddingX: item.textLook?.paddingX ?? 24,
                                            paddingY: item.textLook?.paddingY ?? 12,
                                          },
                                        }
                                      : item
                                  ),
                                }));
                              }}
                              style={
                                curBgHex
                                  ? undefined
                                  : {
                                      background:
                                        "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.06)",
                                    }
                              }
                              className={`w-4 h-4 rounded-sm cursor-pointer ${
                                curBgHex ? "ring-1 ring-teal-400/70" : "ring-1 ring-white/30"
                              }`}
                            />
                          </div>
                          {selectedElement.textLook?.backgroundColor && (
                            <button
                              type="button"
                              title="Remove button background"
                              onClick={() =>
                                onUpdateScene(scene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === selectedElement.id && item.textLook
                                      ? {
                                          ...item,
                                          textLook: {
                                            ...item.textLook,
                                            backgroundColor: undefined,
                                            boxGradient: undefined,
                                            boxStroke: undefined,
                                            boxShadow: undefined,
                                          },
                                        }
                                      : item
                                  ),
                                }))
                              }
                              className="w-4 h-4 flex items-center justify-center rounded hover:bg-white/10 text-white/50 hover:text-white text-[9px]"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      )}
                      <div className="flex items-center gap-0.5 border-l border-white/10 pl-1">
                        <button
                          type="button"
                          title="Copy style (Ctrl+Alt+C)"
                          onClick={() => copyElementStyle(scene, beat, selectedElement.id)}
                          className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-white/70 hover:text-white"
                        >
                          <IoColorWandOutline size={11} />
                        </button>
                        {copiedStyle && (
                          <button
                            type="button"
                            title={`Paste style from ${copiedStyle.sourceLabel} (Ctrl+Alt+V)`}
                            onClick={() =>
                              onUpdateScene(scene.id, (sc) =>
                                applyElementStyle(
                                  sc,
                                  beat,
                                  selectedElementIds.length > 0 ? selectedElementIds : [selectedElement.id],
                                  copiedStyle
                                )
                              )
                            }
                            className="w-5 h-5 flex items-center justify-center rounded bg-teal-500/20 hover:bg-teal-500/35 text-teal-200"
                          >
                            <IoClipboardOutline size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          title="Bring forward"
                          onClick={() => onUpdateScene(scene.id, (sc) => moveElementOrder(sc, selectedElement.id, "forward"))}
                          className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-white/70 hover:text-white"
                        >
                          <IoArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          title="Send backward"
                          onClick={() => onUpdateScene(scene.id, (sc) => moveElementOrder(sc, selectedElement.id, "backward"))}
                          className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-white/70 hover:text-white"
                        >
                          <IoArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          title="Duplicate (Ctrl+D)"
                          onClick={() => {
                            let made = "";
                            onUpdateScene(scene.id, (sc) => {
                              const r = duplicateElement(sc, selectedElement.id);
                              made = r.id;
                              return r.scene;
                            });
                            window.setTimeout(() => made && setSelectedElementId(made), 0);
                          }}
                          className="w-5 h-5 flex items-center justify-center rounded hover:bg-white/10 text-white/70 hover:text-white"
                        >
                          <IoCopyOutline size={11} />
                        </button>
                        <button
                          type="button"
                          title={selectedElementIds.length > 1 ? `Delete ${selectedElementIds.length} selected (Del)` : "Delete (Del)"}
                          onClick={() => {
                            const ids = selectedElementIds.length > 0 ? selectedElementIds : [selectedElement.id];
                            onUpdateScene(scene.id, (sc) => ids.reduce((acc, id) => deleteElement(acc, id), sc));
                            setSelectedElementIds([]);
                          }}
                          className="w-5 h-5 flex items-center justify-center rounded hover:bg-rose-500/25 text-white/70 hover:text-rose-300"
                        >
                          <IoTrashOutline size={11} />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
            </>
            );
          })()}
          {/* A selected Bezier path ribbon: interactive draggable control points right on the canvas! */}
          {selected && selectedElement?.kind === "path" && selectedElement.path && !editing && (
            <svg
              className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
              style={{ zIndex: 25 }}
            >
              {selectedElement.path.points.map((pt, idx) => {
                const cx = (selected.x + shift.dx + pt.x * selected.width) * k;
                const cy = (selected.y + shift.dy + pt.y * selected.height) * k;
                return (
                  <circle
                    key={idx}
                    cx={cx}
                    cy={cy}
                    r={7}
                    fill={pathPtDrag?.index === idx ? "#2dd4bf" : "#2563eb"}
                    stroke="#ffffff"
                    strokeWidth={2}
                    className="pointer-events-auto cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      (e.currentTarget as Element).setPointerCapture(e.pointerId);
                      setPathPtDrag({ elementId: selectedElement.id, index: idx });
                    }}
                    onPointerMove={(e) => {
                      if (!pathPtDrag || pathPtDrag.elementId !== selectedElement.id || pathPtDrag.index !== idx) return;
                      const rect = (e.currentTarget as Element).closest("[data-stage-surface]")!.getBoundingClientRect();
                      const st = clientToStage(e.clientX, e.clientY, rect);
                      const nx = Math.max(-0.25, Math.min(1.25, (st.x - selected.x) / Math.max(1, selected.width)));
                      const ny = Math.max(-0.25, Math.min(1.25, (st.y - selected.y) / Math.max(1, selected.height)));
                      onUpdateScene(scene.id, (sc) => ({
                        ...sc,
                        elements: sc.elements.map((el) =>
                          el.id === selectedElement.id && el.path
                            ? {
                                ...el,
                                path: {
                                  ...el.path,
                                  points: el.path.points.map((p, pi) =>
                                    pi === idx ? { ...p, x: Math.round(nx * 1000) / 1000, y: Math.round(ny * 1000) / 1000 } : p
                                  ),
                                },
                              }
                            : el
                        ),
                      }));
                    }}
                    onPointerUp={() => setPathPtDrag(null)}
                  >
                    <title>Drag point {idx + 1} to sculpt the Bezier curve</title>
                  </circle>
                );
              })}
            </svg>
          )}
          {/* A selected live connector: rings its two anchored shapes + draggable Bezier bend handle! */}
          {selectedAny?.kind === "connector" &&
            (() => {
              const c = selectedElement?.connector;
              const endA = c ? byId.get(c.from) : undefined;
              const endB = c ? byId.get(c.to) : undefined;
              const geo = c && endA && endB ? resolveStageConnectorGeometry(endA, endB, c) : null;
              const isBendable = Boolean(c && (c.routing === "curved" || c.routing === "orthogonal"));
              return (
                <>
                  {[endA, endB].map((end, i) =>
                    end ? (
                      <div
                        key={i}
                        className="absolute rounded-[3px] outline outline-1 outline-dashed outline-sky-400 pointer-events-none"
                        style={{ left: end.x * k - 3, top: end.y * k - 3, width: end.width * k + 6, height: end.height * k + 6 }}
                      />
                    ) : null
                  )}
                  {isBendable && geo && selectedElement && (
                    <div
                      title="Drag to bend curve · Double-click to reset auto-curve"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const startX = e.clientX;
                        const startY = e.clientY;
                        const baseOff = { x: c?.curveOffset?.x ?? 0, y: c?.curveOffset?.y ?? 0 };
                        const elId = selectedElement.id;
                        const onMove = (ev: PointerEvent) => {
                          const { dx, dy } = screenDeltaToStage(ev.clientX - startX, ev.clientY - startY);
                          onUpdateScene(scene.id, (sc) => ({
                            ...sc,
                            elements: sc.elements.map((el) =>
                              el.id === elId && el.connector
                                ? {
                                    ...el,
                                    connector: {
                                      ...el.connector,
                                      curveOffset: {
                                        x: Math.round(baseOff.x + dx),
                                        y: Math.round(baseOff.y + dy),
                                      },
                                    },
                                  }
                                : el
                            ),
                          }));
                        };
                        const onUp = () => {
                          window.removeEventListener("pointermove", onMove);
                          window.removeEventListener("pointerup", onUp);
                        };
                        window.addEventListener("pointermove", onMove);
                        window.addEventListener("pointerup", onUp);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        const elId = selectedElement.id;
                        onUpdateScene(scene.id, (sc) => ({
                          ...sc,
                          elements: sc.elements.map((el) =>
                            el.id === elId && el.connector
                              ? { ...el, connector: { ...el.connector, curveOffset: undefined } }
                              : el
                          ),
                        }));
                      }}
                      className="absolute w-3.5 h-3.5 -ml-[7px] -mt-[7px] rounded-full bg-white border-2 border-blue-500 shadow-md cursor-grab active:cursor-grabbing hover:scale-125 transition-transform pointer-events-auto"
                      style={{ left: geo.midpoint.x * k, top: geo.midpoint.y * k }}
                    />
                  )}
                </>
              );
            })()}
          {editing && editingSample && (() => {
            const isShapeEdit = editingElement?.kind === "shape";
            const shapeDefaultLook = isShapeEdit
              ? defaultShapeTextLook({
                  width: editingSample.width,
                  height: editingSample.height,
                  color: editingSample.color,
                })
              : null;
            const resolvedLook = editingLook ?? shapeDefaultLook ?? ({ fontSize: 40, textAlign: "left" as const } as NonNullable<typeof editingLook>);
            const shapeInk = isShapeEdit
              ? (editingLook?.color ?? autoShapeTextColor(editingSample.color))
              : "#000000";
            const padX = isShapeEdit ? (resolvedLook.paddingX ?? 16) * k : 0;
            const padY = isShapeEdit ? Math.max(4, (editingSample.height * k - (resolvedLook.fontSize * 1.25 * k)) * 0.5) : 0;
            return (
              <textarea
                autoFocus
                value={editing.value}
                placeholder={isShapeEdit ? "Type inside shape…" : undefined}
                onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                onBlur={commitEdit}
                onPointerDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Escape") setEditing(null);
                  else if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    commitEdit();
                  }
                }}
                className={
                  isShapeEdit
                    ? "absolute resize-none bg-black/15 backdrop-blur-[1px] rounded-[6px] outline outline-2 outline-sky-400 leading-tight placeholder:opacity-55"
                    : "absolute resize-none bg-white text-black rounded-[3px] outline outline-2 outline-sky-400 shadow-lg shadow-black/30 p-0 leading-tight"
                }
                style={{
                  left: editingSample.x * k,
                  top: editingSample.y * k,
                  width: isShapeEdit ? Math.max(60, editingSample.width * k) : Math.max(80, editingSample.width * k + 24),
                  height: Math.max(editingSample.height * k, 24),
                  paddingLeft: padX,
                  paddingRight: padX,
                  paddingTop: isShapeEdit ? padY : 0,
                  color: shapeInk,
                  font: titleFontCss(resolvedLook.fontFamily, resolvedLook.fontSize * k, {
                    bold: resolvedLook.bold,
                    italic: resolvedLook.italic,
                  }),
                  textAlign: resolvedLook.textAlign ?? (isShapeEdit ? "center" : "left"),
                }}
              />
            );
          })()}
          </div>
        </div>
      )}
      {!active && (
        <button
          type="button"
          onClick={() => onSeek(scene.startTime + Math.min(sceneEnd(scene) - scene.startTime, 1.5) * 0.9)}
          className="absolute left-1/2 top-3 -translate-x-1/2 px-3 py-1 rounded-full bg-teal-600/95 hover:bg-teal-500 text-white text-xs shadow-lg"
          style={{ pointerEvents: "auto" }}
        >
          The playhead is outside this scene - go to it
        </button>
      )}
      <span ref={stageAnchorRef} className="absolute inset-0 pointer-events-none" />
      {stageMenu &&
        (() => {
          const targetEl = scene.elements.find((e) => e.id === stageMenu.elementId);
          if (!targetEl) return null;
          const menuTargets =
            selectedElementIds.includes(targetEl.id) && selectedElementIds.length > 1
              ? selectedElementIds
              : [targetEl.id];
          const isLocked = !!targetEl.locked;
          const canReplaceMedia =
            targetEl.kind === "image" ||
            targetEl.kind === "shape" ||
            targetEl.kind === "device" ||
            targetEl.kind === "icon";
          const canSwapShape = targetEl.kind === "shape" || targetEl.kind === "image";
          const binImages = (editorCtx?.editStore.projectAssets ?? []).filter((a) => a.kind === "image");
          const doReplaceFromFile = async (beatOnly = false) => {
            setStageMenu(null);
            const chosen = await openFileDialog({
              multiple: false,
              filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }],
            });
            if (!chosen || Array.isArray(chosen)) return;
            await loadStageImage(chosen);
            onUpdateScene(scene.id, (sc) =>
              replaceElementWithImage(sc, targetEl.id, beat, chosen, { beatOnly })
            );
          };
          const doReplaceFromBin = async (src: string, beatOnly = false) => {
            setStageMenu(null);
            await loadStageImage(src);
            onUpdateScene(scene.id, (sc) =>
              replaceElementWithImage(sc, targetEl.id, beat, src, { beatOnly })
            );
          };
          const btnCls =
            "w-full px-2.5 py-1.5 text-left text-[11px] rounded-md flex items-center justify-between gap-2 text-neutral-200 hover:bg-white/10 disabled:opacity-35 disabled:pointer-events-none transition-colors";
          return createPortal(
            <div
              data-stage-context-menu
              style={{
                position: "fixed",
                left: Math.min(stageMenu.left, Math.max(8, window.innerWidth - 248)),
                top: Math.min(stageMenu.top, Math.max(8, window.innerHeight - 360)),
                zIndex: 10020,
              }}
              className="w-56 p-1 rounded-xl bg-neutral-900/95 backdrop-blur-md border border-white/15 shadow-2xl text-white flex flex-col gap-0.5 max-h-[82vh] overflow-y-auto"
            >
              {canReplaceMedia && (
                <>
                  <button
                    type="button"
                    className="w-full px-2.5 py-1.5 text-left text-[11px] font-medium rounded-md flex items-center justify-between gap-2 text-teal-200 hover:bg-teal-500/20 transition-colors"
                    title="Replaces the image/shape while keeping every beat, animation, shadow, corner radius & effect intact"
                    onClick={() => void doReplaceFromFile(false)}
                  >
                    <span className="flex items-center gap-1.5">
                      <IoImageOutline size={12} />
                      {targetEl.kind === "device"
                        ? "Replace screen image…"
                        : targetEl.kind === "image"
                          ? "Replace image…"
                          : "Replace with image…"}
                    </span>
                  </button>
                  {beat > 0 && (targetEl.kind === "device" || targetEl.kind === "image") && (
                    <button
                      type="button"
                      className={btnCls}
                      onClick={() => void doReplaceFromFile(true)}
                    >
                      <span className="flex items-center gap-1.5">
                        <IoImageOutline size={12} /> Swap in Beat {beat + 1} only…
                      </span>
                    </button>
                  )}
                  {binImages.length > 0 && (
                    <>
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => setMenuSub((s) => (s === "bin" ? null : "bin"))}
                      >
                        <span className="flex items-center gap-1.5">
                          <IoLayersOutline size={12} /> Replace from Media Bin ({binImages.length})
                        </span>
                        <span className="text-[10px] text-neutral-400">{menuSub === "bin" ? "▾" : "▸"}</span>
                      </button>
                      {menuSub === "bin" && (
                        <div className="flex flex-col gap-0.5 pl-2 pr-1 py-1 bg-black/35 rounded-lg max-h-32 overflow-y-auto">
                          {binImages.map((asset) => (
                            <button
                              key={asset.id}
                              type="button"
                              onClick={() => void doReplaceFromBin(asset.path, false)}
                              className="w-full px-2 py-1 rounded text-left text-[10.5px] text-neutral-200 hover:bg-teal-500/25 truncate"
                              title={`Replace with ${asset.name} (keeps all beats & effects)`}
                            >
                              {asset.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  {canSwapShape && (
                    <>
                      <button
                        type="button"
                        className={btnCls}
                        onClick={() => setMenuSub((s) => (s === "shape" ? null : "shape"))}
                      >
                        <span className="flex items-center gap-1.5">
                          <IoShapesOutline size={12} /> Replace shape form
                        </span>
                        <span className="text-[10px] text-neutral-400">{menuSub === "shape" ? "▾" : "▸"}</span>
                      </button>
                      {menuSub === "shape" && (
                        <div className="grid grid-cols-3 gap-1 p-1 bg-black/35 rounded-lg">
                          {(
                            [
                              ["Rounded", "rect", { radius: 24 }],
                              ["Circle", "ellipse", {}],
                              ["Pill", "rect", { radius: 999 }],
                              ["Star", "star", { sides: 5, inner: 0.45 }],
                              ["Arrow", "arrow", {}],
                              ["Ring", "ring", { inner: 0.72, sweep: 360 }],
                            ] as const
                          ).map(([lbl, form, extra]) => (
                            <button
                              key={lbl}
                              type="button"
                              onClick={() => {
                                onUpdateScene(scene.id, (sc) =>
                                  replaceElementShapeForm(sc, targetEl.id, beat, form, extra)
                                );
                                setStageMenu(null);
                              }}
                              className="px-1.5 py-1 rounded bg-white/[0.06] hover:bg-teal-500/30 text-[10px] text-white/85"
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                  <button
                    type="button"
                    className={btnCls}
                    onClick={() => setMenuSub((s) => (s === "device" ? null : "device"))}
                  >
                    <span className="flex items-center gap-1.5">
                      <IoLaptopOutline size={12} /> {targetEl.kind === "device" ? "Switch device frame" : "Wrap in device frame"}
                    </span>
                    <span className="text-[10px] text-neutral-400">{menuSub === "device" ? "▾" : "▸"}</span>
                  </button>
                  {menuSub === "device" && (
                    <div className="grid grid-cols-2 gap-1 p-1 bg-black/35 rounded-lg">
                      {(
                        [
                          ["studio", "Display"],
                          ["macbook", "Laptop"],
                          ["browser", "Browser"],
                          ["phone", "Phone"],
                        ] as [StageDeviceStyle, string][]
                      ).map(([st, lbl]) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            onUpdateScene(scene.id, (sc) =>
                              wrapElementInDevice(sc, targetEl.id, st, binImages[0]?.path ?? "")
                            );
                            setStageMenu(null);
                          }}
                          className="px-2 py-1 rounded bg-white/[0.06] hover:bg-teal-500/30 text-[10px] text-white/85"
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="my-0.5 border-t border-white/10" />
                </>
              )}
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  copyElementStyle(scene, beat, targetEl.id);
                  setStageMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5"><IoColorWandOutline size={12} /> Copy style</span>
                <span className="text-[9.5px] text-neutral-500">Ctrl+Alt+C</span>
              </button>
              <button
                type="button"
                disabled={!copiedStyle}
                className={btnCls}
                onClick={() => {
                  if (copiedStyle) {
                    onUpdateScene(scene.id, (sc) => applyElementStyle(sc, beat, menuTargets, copiedStyle));
                  }
                  setStageMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5"><IoClipboardOutline size={12} /> Paste style</span>
                <span className="text-[9.5px] text-neutral-500">Ctrl+Alt+V</span>
              </button>
              <div className="my-0.5 border-t border-white/10" />
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  let made = "";
                  onUpdateScene(scene.id, (sc) => {
                    const r = duplicateElement(sc, targetEl.id);
                    made = r.id;
                    return r.scene;
                  });
                  window.setTimeout(() => made && setSelectedElementId(made), 0);
                  setStageMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5"><IoCopyOutline size={12} /> Duplicate</span>
                <span className="text-[9.5px] text-neutral-500">Ctrl+D</span>
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onUpdateScene(scene.id, (sc) => moveElementOrder(sc, targetEl.id, "front"));
                  setStageMenu(null);
                }}
              >
                <span>Bring to front</span>
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onUpdateScene(scene.id, (sc) => moveElementOrder(sc, targetEl.id, "back"));
                  setStageMenu(null);
                }}
              >
                <span>Send to back</span>
              </button>
              <div className="my-0.5 border-t border-white/10" />
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onUpdateScene(scene.id, (sc) => ({
                    ...sc,
                    elements: sc.elements.map((e) =>
                      menuTargets.includes(e.id) ? { ...e, locked: !isLocked } : e
                    ),
                  }));
                  if (!isLocked) setSelectedElementIds([]);
                  setStageMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5">
                  {isLocked ? <IoLockOpenOutline size={12} /> : <IoLockClosedOutline size={12} />}
                  {isLocked ? "Unlock layer" : "Lock layer"}
                </span>
              </button>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onUpdateScene(scene.id, (sc) =>
                    menuTargets.reduce((acc, id) => setElementProps(acc, beat, id, { visible: false }), sc)
                  );
                  setStageMenu(null);
                }}
              >
                <span>Hide in beat {beat + 1}</span>
              </button>
              <button
                type="button"
                className="w-full px-2.5 py-1.5 text-left text-[11px] rounded-md flex items-center justify-between gap-2 text-rose-300 hover:bg-rose-500/20 transition-colors"
                onClick={() => {
                  onUpdateScene(scene.id, (sc) =>
                    menuTargets.reduce((acc, id) => deleteElement(acc, id), sc)
                  );
                  setSelectedElementIds([]);
                  setStageMenu(null);
                }}
              >
                <span className="flex items-center gap-1.5">
                  <IoTrashOutline size={12} /> Delete{menuTargets.length > 1 ? ` (${menuTargets.length})` : ""}
                </span>
                <span className="text-[9.5px] text-rose-300/60">Del</span>
              </button>
            </div>,
            document.body
          );
        })()}
      {studioSceneHost
        ? createPortal(<div className="flex flex-col gap-3">{panel}</div>, studioSceneHost)
        : inStudioWithInspector
          ? null
          : host
            ? createPortal(
                <div ref={panelRef} className={`${DOCKED_PANEL_CLASS} p-3.5 gap-4`}>
                  {header}
                  {panel}
                </div>,
                host
              )
            : floatingRect &&
              createPortal(
                <div
                  ref={panelRef}
                  className={`${DOCKED_PANEL_CLASS} fixed p-3 gap-3 overflow-y-auto shadow-2xl shadow-black/40`}
                  style={{
                    left: floatingRect.left,
                    top: floatingRect.top,
                    width: floatingStyle.width,
                    maxHeight: floatingStyle.maxHeight ?? floatingRect.maxHeight,
                    pointerEvents: "auto",
                    zIndex: 9998,
                  }}
                >
                  {header}
                  {!folded && panel}
                </div>,
                document.body
              )}
    </>
  );
};

type Props = ({ mode: "render" } & RenderProps) | ({ mode: "controls" } & ControlsProps);

const StageLayer: React.FC<Props> = (props) => (props.mode === "controls" ? <StageControls {...props} /> : <StageCanvas {...props} />);

export default StageLayer;
