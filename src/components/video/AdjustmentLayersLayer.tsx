// components/video/AdjustmentLayersLayer.tsx
//
// Adjustment layers on the player (AdjustmentLayer, videoEditTypes.ts). Each active layer is an
// empty element with a backdrop-filter - it grades/blurs whatever has been painted beneath it -
// confined and feathered by a CSS mask, faded by its opacity, vignetted by its background. Mounted
// three times by Dashboard, matching export's stacking (conversion.rs):
//   "under"    - right above the video (and transition preview), beneath blur regions and every
//                overlay: what export applies before blur regions;
//   "over"     - above every overlay and picture-in-picture, beneath captions;
//   "controls" - on top of everything: the selected layer's area editor and its settings panel.
// The filter list, mask and fades all come from adjustmentLayers.ts, which export also uses.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoClose, IoColorFilterOutline } from "react-icons/io5";
import { AdjustmentLayer } from "../../utils/videoEditTypes";
import { FrameRect } from "../../utils/videoFrameRect";
import {
  adjustmentBackdropFilter,
  adjustmentElementBox,
  adjustmentIsActive,
  adjustmentVignetteBackground,
  fadeEnvelope,
  regionAt,
  regionMaskStyle,
} from "../../utils/adjustmentLayers";
import { DOCKED_PANEL_CLASS, useDockSnap, useToolPanelHost } from "../docker/ToolPanelHost";
import { AdjustmentDockedPanel } from "./OverlayDockedPanels";

interface Props {
  mode: "under" | "over" | "controls";
  frameRect: FrameRect;
  layers: AdjustmentLayer[];
  currentOutputTime: number;
  isPlaying?: boolean;
  getOutputTime?: () => number | null;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  onUpdate?: (id: string, patch: Partial<AdjustmentLayer>) => void;
  onSetTime?: (id: string, edge: "start" | "end", time: number) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void;
  // Follow a subject with the layer's area (motion tracking).
  onTrackMotion?: (id: string) => void;
}

const isOn = (l: AdjustmentLayer, t: number) => t >= l.startTime && t < l.endTime;
const hasFades = (l: AdjustmentLayer) => (l.fadeIn ?? 0) > 0.01 || (l.fadeOut ?? 0) > 0.01;

const AdjustmentLayersLayer: React.FC<Props> = (props) => (props.mode === "controls" ? <Controls {...props} /> : <Layers {...props} />);

const Layers: React.FC<Props> = ({ mode, frameRect, layers, currentOutputTime, isPlaying = false, getOutputTime }) => {
  const active = layers.filter((l) => l.placement === mode && isOn(l, currentOutputTime) && adjustmentIsActive(l));
  // Fades follow the player's exact time every frame ONLY while playing (0% idle CPU when paused).
  const fadingRef = useRef<AdjustmentLayer[]>([]);
  fadingRef.current = active.filter(hasFades);
  const anyFading = fadingRef.current.length > 0;
  useEffect(() => {
    if (!anyFading || !isPlaying) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = getOutputTime?.();
      if (now === null || now === undefined) return;
      for (const l of fadingRef.current) {
        document.querySelectorAll<HTMLElement>(`[data-adj-layer="${l.id}"]`).forEach((el) => {
          el.style.opacity = String(fadeEnvelope(l, now));
        });
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anyFading, isPlaying, getOutputTime]);

  // Moving regions follow the player's exact time every frame ONLY while playing (0% idle CPU when paused).
  const movingRef = useRef<AdjustmentLayer[]>([]);
  movingRef.current = active.filter((l) => !!l.region?.keyframes?.length);
  const anyMoving = movingRef.current.length > 0;
  const frameRef = useRef(frameRect);
  frameRef.current = frameRect;
  useEffect(() => {
    if (!anyMoving || !isPlaying) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = getOutputTime?.();
      if (now === null || now === undefined) return;
      for (const l of movingRef.current) {
        const placed = { ...l, region: regionAt(l.region!, now - l.startTime) };
        const style = placedStyle(placed, frameRef.current) as Record<string, string | number>;
        document.querySelectorAll<HTMLElement>(`[data-adj-layer="${l.id}"]`).forEach((el) => {
          for (const [k, v] of Object.entries(style)) (el.style as unknown as Record<string, string>)[k] = typeof v === "number" ? `${v}px` : v;
        });
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [anyMoving, isPlaying, getOutputTime]);

  return (
    <>
      {active.map((l) => {
        // A moving region where it is now (the frame loop below keeps it in step between renders).
        const placed = l.region ? { ...l, region: regionAt(l.region, currentOutputTime - l.startTime) } : l;
        const filter = adjustmentBackdropFilter(l, frameRect.height);
        return (
          <div
            key={l.id}
            data-adj-layer={l.id}
            className="absolute pointer-events-none"
            style={{
              ...placedStyle(placed, frameRect),
              backdropFilter: filter,
              WebkitBackdropFilter: filter,
              background: l.fill ?? adjustmentVignetteBackground(l),
              opacity: fadeEnvelope(l, currentOutputTime),
            }}
          />
        );
      })}
    </>
  );
};

// The layer element's box and mask for a (placed) layer, in frame pixels.
function placedStyle(layer: AdjustmentLayer, frameRect: { width: number; height: number }): React.CSSProperties {
  const box = adjustmentElementBox(layer);
  return {
    left: box.x * frameRect.width,
    top: box.y * frameRect.height,
    width: box.width * frameRect.width,
    height: box.height * frameRect.height,
    ...(layer.region ? regionMaskStyle(layer.region, frameRect.width, frameRect.height) : {}),
  };
}

type Drag = { kind: "move" | "nw" | "ne" | "sw" | "se"; startX: number; startY: number; box: { x: number; y: number; width: number; height: number } };
const MIN_REGION = 0.03;

const Controls: React.FC<Props> = ({ frameRect, layers, currentOutputTime, selectedId, onSelect, onUpdate, onSetTime, onDuplicate, onDelete, onTrackMotion }) => {
  const host = useToolPanelHost();
  const layer = layers.find((l) => l.id === selectedId) ?? null;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [live, setLive] = useState<Drag["box"] | null>(null);
  // Docked, the panel goes first in the Tools tab and is scrolled to whenever a layer is picked -
  // appended under a panel already open there (a clip's effects), it was out of sight and the
  // layer looked like it had no settings at all. Floating, useDockSnap makes it draggable with
  // magnetic left-sidebar docking and right-edge snapping.
  const panelRef = useRef<HTMLDivElement>(null);
  const stageAnchorRef = useRef<HTMLSpanElement>(null);
  const [floatingPos, setFloatingPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useDockSnap(panelRef, !!host);
  useEffect(() => {
    if (host) return;
    const measure = () => {
      const r = stageAnchorRef.current?.getBoundingClientRect();
      if (!r || r.width <= 0) return;
      const left = Math.max(8, Math.min(window.innerWidth - 270 - 8, r.right - 270 - 8));
      const top = Math.max(8, Math.min(window.innerHeight - 160, r.top + 8));
      const maxHeight = Math.max(160, Math.min(window.innerHeight - top - 16, r.height - 16));
      setFloatingPos((prev) =>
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
  }, [host, selectedId, frameRect.left, frameRect.top, frameRect.width, frameRect.height]);
  useEffect(() => {
    if (!selectedId || !host) return;
    const raf = requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    return () => cancelAnimationFrame(raf);
  }, [selectedId, host]);
  if (!layer || !onUpdate) return null;
  const region = layer.region;
  // A followed area is edited where it is at the playhead; moving it shifts its whole path.
  const here = region && regionAt(region, currentOutputTime - layer.startTime);
  const box = live ?? (here ? { x: here.x, y: here.y, width: here.width, height: here.height } : null);

  const begin = (kind: Drag["kind"]) => (e: React.PointerEvent) => {
    if (!box) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture errors on touch/synthetic pointers.
    }
    setDrag({ kind, startX: e.clientX, startY: e.clientY, box });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag || frameRect.width <= 0 || frameRect.height <= 0) return;
    const dx = (e.clientX - drag.startX) / frameRect.width;
    const dy = (e.clientY - drag.startY) / frameRect.height;
    const b = drag.box;
    let next = { ...b };
    if (drag.kind === "move") next = { ...b, x: b.x + dx, y: b.y + dy };
    else {
      const left = drag.kind === "nw" || drag.kind === "sw";
      const top = drag.kind === "nw" || drag.kind === "ne";
      const x0 = left ? Math.min(b.x + b.width - MIN_REGION, b.x + dx) : b.x;
      const x1 = left ? b.x + b.width : Math.max(b.x + MIN_REGION, b.x + b.width + dx);
      const y0 = top ? Math.min(b.y + b.height - MIN_REGION, b.y + dy) : b.y;
      const y1 = top ? b.y + b.height : Math.max(b.y + MIN_REGION, b.y + b.height + dy);
      next = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }
    setLive(next);
  };
  const end = () => {
    if (drag && live && region && here) {
      const dx = live.x - here.x;
      const dy = live.y - here.y;
      const keyframes = region.keyframes?.map((k) => ({ ...k, x: k.x + dx, y: k.y + dy }));
      onUpdate(layer.id, { region: { ...region, ...live, x: region.x + dx, y: region.y + dy, keyframes } });
    }
    setDrag(null);
    setLive(null);
  };

  const handle = (kind: "nw" | "ne" | "sw" | "se", left: number, top: number) => (
    <div
      key={kind}
      onPointerDown={begin(kind)}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      className="absolute w-8 h-8 flex items-center justify-center touch-none select-none"
      style={{ left: left - 16, top: top - 16, cursor: kind === "nw" || kind === "se" ? "nwse-resize" : "nesw-resize", pointerEvents: "auto", touchAction: "none" }}
    >
      <div className="w-3.5 h-3.5 rounded-full bg-violet-400 ring-2 ring-white/80 shadow pointer-events-none" />
    </div>
  );

  const panel = (
    <AdjustmentDockedPanel
      layer={layer}
      playhead={currentOutputTime}
      onChange={(patch) => onUpdate(layer.id, patch)}
      onSetTime={onSetTime ? (edge, time) => onSetTime(layer.id, edge, time) : undefined}
      onDuplicate={() => onDuplicate?.(layer.id)}
      onTrackMotion={onTrackMotion ? () => onTrackMotion(layer.id) : undefined}
      onDelete={() => {
        onDelete?.(layer.id);
        onSelect?.(null);
      }}
    />
  );
  const header = (
    <div data-tool-drag-handle className="flex items-center justify-between gap-2">
      <span className="text-[13px] font-semibold flex items-center gap-2">
        <IoColorFilterOutline size={15} />
        Adjustment layer
      </span>
      <button type="button" title="Done" onClick={() => onSelect?.(null)} className="shrink-0 p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white">
        <IoClose size={14} />
      </button>
    </div>
  );

  const px = box && { left: box.x * frameRect.width, top: box.y * frameRect.height, width: box.width * frameRect.width, height: box.height * frameRect.height };
  return (
    <>
      {px && (
        <>
          <div
            onPointerDown={begin("move")}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            title={region?.invert ? "Everything outside this area is adjusted - drag to move it" : "The adjusted area - drag to move it"}
            className={`absolute outline outline-2 outline-dashed outline-violet-300/90 cursor-move touch-none select-none ${region?.shape === "ellipse" ? "rounded-[50%]" : ""}`}
            style={{ ...px, pointerEvents: "auto", background: "rgba(167,139,250,0.06)", touchAction: "none" }}
          />
          {handle("nw", px.left, px.top)}
          {handle("ne", px.left + px.width, px.top)}
          {handle("sw", px.left, px.top + px.height)}
          {handle("se", px.left + px.width, px.top + px.height)}
        </>
      )}
      {!isOn(layer, currentOutputTime) && (
        <span className="absolute left-1/2 top-2 -translate-x-1/2 px-2 py-0.5 rounded bg-violet-500/90 text-white text-xs pointer-events-none">
          Move the playhead into the adjustment layer to see it
        </span>
      )}
      <span ref={stageAnchorRef} className="absolute inset-0 pointer-events-none" />
      {host
        ? createPortal(
            <div ref={panelRef} className={`${DOCKED_PANEL_CLASS} p-3.5 gap-4 order-first scroll-mt-3`}>
              {header}
              {panel}
            </div>,
            host
          )
        : floatingPos &&
          createPortal(
            <div
              ref={panelRef}
              className={`${DOCKED_PANEL_CLASS} fixed p-3 gap-3 overflow-y-auto shadow-2xl shadow-black/40`}
              style={{
                left: floatingPos.left,
                top: floatingPos.top,
                width: 270,
                maxHeight: floatingPos.maxHeight,
                pointerEvents: "auto",
                zIndex: 9998,
              }}
            >
              {header}
              {panel}
            </div>,
            document.body
          )}
    </>
  );
};

export default AdjustmentLayersLayer;
