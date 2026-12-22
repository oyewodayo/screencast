// components/docker/ToolPanelHost.tsx
//
// Unified smart floating popup + magnetic docking engine for the entire editor.
//
// Where dockable panels render: Dashboard provides its sidebar's Tools tab element here while a
// video is being edited and the sidebar is open; dockable panels portal into it instead of floating
// over the timeline. While floating (sidebar collapsed, or non-dockable popups), every editor
// popup shares the same zero-reflow, GPU-composited (`translate3d` + rAF) smart drag engine:
//   - Drag by the header anywhere on screen (with live viewport clamping & z-index layering)
//   - Drag near the far left -> frosted magnetic sidebar zone -> opens & docks smoothly (FLIP)
//   - Drag near the far right -> frosted magnetic rail -> spring-snaps flush to the far right edge
//   - Double-click header -> instant smooth toggle between far-right rail and previous spot
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

export const ToolPanelHostContext = createContext<HTMLElement | null>(null);

export const useToolPanelHost = (): HTMLElement | null => useContext(ToolPanelHostContext);

// Opens the sidebar on its Tools tab - for a floating control's "All settings" or magnetic left
// edge dock, which then docks its full panel there. Null where there's no sidebar to open.
export const ToolPanelOpenContext = createContext<(() => void) | null>(null);
export const useOpenToolPanel = (): (() => void) | null => useContext(ToolPanelOpenContext);

// Shown in a docked/floating clip panel's header while a multi-selection is what it edits.
export const SelectionCountBadge: React.FC<{ count?: number }> = ({ count }) =>
  count && count > 1 ? (
    <span title={`Changes apply to all ${count} selected clips`} className="px-1.5 py-0.5 rounded-full text-[10px] font-medium text-blue-300 bg-blue-500/15">
      {count} clips
    </span>
  ) : null;

// Outer shell for a docked panel - fills the sidebar's width instead of a fixed popover width, and
// keeps the popovers' own dark styling (their controls are all white-on-dark) as a card.
// @container: a panel lays itself out by how wide the (resizable) sidebar makes it - the mixer
// two strips across, the AI voice's voices three across - rather than by the window.
export const DOCKED_PANEL_CLASS = "@container w-full rounded-lg bg-neutral-900 ring-1 ring-black/5 dark:ring-white/10 text-white/90 flex flex-col";

export type PopupSnapZone = "left" | "right" | null;

export const LEFT_DOCK_CURSOR_PX = 96;
export const LEFT_DOCK_EDGE_PX = 44;
export const RIGHT_SNAP_CURSOR_PX = 84;
export const RIGHT_SNAP_EDGE_PX = 56;
export const SNAP_EDGE_MARGIN = 12;

export function computePopupSnapZone(
  clientX: number,
  panelLeft: number,
  panelWidth: number,
  viewportWidth: number,
  canDockLeft: boolean
): PopupSnapZone {
  if (viewportWidth <= 0) return null;
  const nearLeft = canDockLeft && (clientX <= LEFT_DOCK_CURSOR_PX || panelLeft <= LEFT_DOCK_EDGE_PX);
  const rightGap = viewportWidth - (panelLeft + panelWidth);
  const nearRight = clientX >= viewportWidth - RIGHT_SNAP_CURSOR_PX || rightGap <= RIGHT_SNAP_EDGE_PX;
  if (nearLeft && nearRight) {
    return clientX <= viewportWidth / 2 ? "left" : "right";
  }
  if (nearLeft) return "left";
  if (nearRight) return "right";
  return null;
}

export function clampFloatingPosition(
  left: number,
  top: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  return {
    left: Math.max(margin, Math.min(maxLeft, left)),
    top: Math.max(margin, Math.min(maxTop, top)),
  };
}

export function applyMagneticPull(
  clampedLeft: number,
  panelWidth: number,
  viewportWidth: number,
  zone: PopupSnapZone
): number {
  if (zone === "left") {
    return SNAP_EDGE_MARGIN + (clampedLeft - SNAP_EDGE_MARGIN) * 0.26;
  }
  if (zone === "right") {
    const targetRight = Math.max(SNAP_EDGE_MARGIN, viewportWidth - panelWidth - SNAP_EDGE_MARGIN);
    return targetRight - (targetRight - clampedLeft) * 0.26;
  }
  return clampedLeft;
}

// Timestamp of the last completed floating panel drag so trailing click events never dismiss the
// panel that was just dragged.
let lastDragEndAt = -Infinity;

export function wasPopupRecentlyDragged(windowMs = 320): boolean {
  return performance.now() - lastDragEndAt < windowMs;
}

/** True for touch/pen pointers or the primary (left) mouse button. */
export function isPrimaryDragPointer(e: { pointerType?: string; button?: number }): boolean {
  if (e.pointerType && e.pointerType !== "mouse") return true;
  return (e.button ?? 0) === 0;
}

/** Generous top drag zone for fingertips/styluses on touchscreen laptops vs precision mouse cursors. */
export function popupHeaderHitHeight(pointerType?: string): number {
  return pointerType === "touch" || pointerType === "pen" ? 58 : 42;
}

// Monotonic z-index counter so clicking/dragging any floating popup smoothly brings it to front
// when multiple editor popups are open at once.
let topPopupZIndex = 9999;
function allocatePopupZ(): string {
  topPopupZIndex = topPopupZIndex >= 10400 ? 10000 : topPopupZIndex + 1;
  return String(topPopupZIndex);
}

const INTERACTIVE_TARGET_SELECTOR =
  'button, input, select, textarea, a, label, [role="button"], [role="slider"], [contenteditable="true"], [data-no-drag]';

type DragPlacement =
  | { mode: "free"; left: number; top: number; zIndex: string }
  | { mode: "right"; top: number; rightMargin: number; zIndex: string; restoreLeft?: number; restoreTop?: number };

function getFixedOrigin(el: HTMLElement): { x: number; y: number } {
  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const cs = window.getComputedStyle(parent);
    if (
      (cs.transform && cs.transform !== "none") ||
      (cs.filter && cs.filter !== "none") ||
      (cs.backdropFilter && cs.backdropFilter !== "none") ||
      (cs.perspective && cs.perspective !== "none") ||
      (cs.containerType && cs.containerType !== "normal") ||
      cs.contain.includes("paint") ||
      cs.contain.includes("layout") ||
      cs.willChange.includes("transform")
    ) {
      const r = parent.getBoundingClientRect();
      return { x: r.left, y: r.top };
    }
    parent = parent.parentElement;
  }
  return { x: 0, y: 0 };
}

function applyDragPlacement(el: HTMLElement, placement: DragPlacement): void {
  const rect = el.getBoundingClientRect();
  const origin = getFixedOrigin(el);
  const margin = placement.mode === "right" ? placement.rightMargin : 8;
  const clampedTop = clampFloatingPosition(
    0,
    placement.top,
    rect.width,
    rect.height,
    window.innerWidth,
    window.innerHeight,
    margin
  ).top;

  el.dataset.popupDragged = "true";
  el.style.position = "fixed";
  el.style.bottom = "auto";
  el.style.top = `${clampedTop - origin.y}px`;
  el.style.zIndex = placement.zIndex;

  if (placement.mode === "right") {
    el.dataset.smartPopupSnapped = "right";
    if (origin.x === 0) {
      el.style.left = "auto";
      el.style.right = `${placement.rightMargin}px`;
    } else {
      const targetLeft = Math.max(placement.rightMargin, window.innerWidth - rect.width - placement.rightMargin);
      el.style.right = "auto";
      el.style.left = `${targetLeft - origin.x}px`;
    }
  } else {
    delete el.dataset.smartPopupSnapped;
    const clampedLeft = clampFloatingPosition(
      placement.left,
      clampedTop,
      rect.width,
      rect.height,
      window.innerWidth,
      window.innerHeight,
      8
    ).left;
    el.style.right = "auto";
    el.style.left = `${clampedLeft - origin.x}px`;
  }
}

function clearDragOverrides(el: HTMLElement): void {
  delete el.dataset.popupDragged;
  delete el.dataset.popupDragging;
  delete el.dataset.popupSnapZone;
  delete el.dataset.smartPopupSnapped;
  el.style.position = "";
  el.style.left = "";
  el.style.right = "";
  el.style.top = "";
  el.style.bottom = "";
  el.style.zIndex = "";
  el.style.transform = "";
  el.style.willChange = "";
}

// Singleton frosted magnetic snap-zone overlay rendered imperatively during drag so 120fps pointer
// moves never trigger React re-renders.
let snapGuideEl: HTMLDivElement | null = null;
let snapGuideLastZone: PopupSnapZone = null;
let snapGuideLastTop = -1;

function removeSnapGuide(): void {
  snapGuideLastZone = null;
  snapGuideLastTop = -1;
  if (snapGuideEl) {
    snapGuideEl.remove();
    snapGuideEl = null;
  }
}

function createGuideIconSvg(zone: "left" | "right"): string {
  if (zone === "left") {
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="6" y1="2.5" x2="6" y2="13.5"/><path d="M10.5 8H7.8M9 6.6L7.6 8l1.4 1.4"/></svg>';
  }
  return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="10" y1="2.5" x2="10" y2="13.5"/><path d="M5.5 8h2.7M7 6.6L8.4 8 7 9.4"/></svg>';
}

function updateSnapGuide(zone: PopupSnapZone, top: number, width: number, height: number): void {
  if (!zone) {
    if (snapGuideEl) removeSnapGuide();
    return;
  }
  const roundedTop = Math.round(top);
  if (snapGuideEl && snapGuideLastZone === zone && (zone === "left" || Math.abs(roundedTop - snapGuideLastTop) < 2)) {
    return;
  }

  if (!snapGuideEl) {
    const el = document.createElement("div");
    el.dataset.toolSnapGuide = "true";
    el.className = "smart-popup-snap-guide";
    const badge = document.createElement("span");
    badge.className = "smart-popup-snap-badge";
    el.appendChild(badge);
    document.body.appendChild(el);
    snapGuideEl = el;
  }
  const el = snapGuideEl;
  const badge = el.firstElementChild as HTMLSpanElement;

  if (zone === "left") {
    el.dataset.zone = "left";
    el.style.left = "8px";
    el.style.right = "auto";
    el.style.top = "8px";
    el.style.bottom = "8px";
    el.style.width = "268px";
    el.style.height = "auto";
    if (snapGuideLastZone !== "left") {
      badge.innerHTML = `${createGuideIconSvg("left")}<span>Dock in Sidebar</span>`;
    }
  } else {
    el.dataset.zone = "right";
    const guideHeight = Math.max(84, Math.min(Math.round(height), window.innerHeight - SNAP_EDGE_MARGIN * 2));
    const guideTop = Math.max(SNAP_EDGE_MARGIN, Math.min(window.innerHeight - guideHeight - SNAP_EDGE_MARGIN, roundedTop));
    el.style.left = "auto";
    el.style.right = `${SNAP_EDGE_MARGIN}px`;
    el.style.top = `${guideTop}px`;
    el.style.bottom = "auto";
    el.style.width = `${Math.max(180, Math.round(width))}px`;
    el.style.height = `${guideHeight}px`;
    if (snapGuideLastZone !== "right") {
      badge.innerHTML = `${createGuideIconSvg("right")}<span>Snap to Right</span>`;
    }
  }

  snapGuideLastZone = zone;
  snapGuideLastTop = roundedTop;
}

// Outside-click dismissal for a floating panel - deferred a couple of frames, so the click that
// opens the sidebar docks the panel (useDockSnap) instead of closing it. Clicks inside `selector`
// (the panel, the button that opened it) never close it. Docked panels don't dismiss at all.
export function useFloatingDismiss(selector: string, onClose: () => void, docked: boolean) {
  const dockedRef = useRef(docked);
  dockedRef.current = docked;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (docked) return;
    const openedAt = performance.now();
    const handle = (e: MouseEvent) => {
      // The click that opened this panel is still bubbling when it mounts - not a click outside it.
      if (e.timeStamp < openedAt) return;
      // Dropping a dragged floating panel emits a trailing click - never dismiss on drag end.
      if (wasPopupRecentlyDragged()) return;
      if (e.target instanceof Element && e.target.closest(selector)) return;
      // A click on something that's gone by now (the Music panel's "Add", which opens the next
      // panel as it closes) was handled by that thing - it isn't a click outside this panel.
      if (e.target instanceof Node && !e.target.isConnected) return;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!dockedRef.current) onCloseRef.current();
        })
      );
    };
    document.addEventListener("click", handle);
    return () => document.removeEventListener("click", handle);
  }, [docked, selector]);
}

export interface UseDockSnapOptions {
  /** Whether dragging to the far left can magnetically open and dock into the sidebar (default true). */
  dockable?: boolean;
  /** Optional custom handler invoked on left-edge magnetic dock (falls back to ToolPanelOpenContext). */
  onDockLeft?: () => void;
  /** Compact horizontal toolbar (uses its own grip handle instead of a centered top drag pill). */
  compact?: boolean;
}

export interface UseSmartPopupOptions extends UseDockSnapOptions {
  /** True while the popup is docked inline inside the sidebar host (disables dragging). */
  docked?: boolean;
}

// Makes any floating editor popup or panel smoothly draggable at 120fps (GPU `translate3d` + rAF):
// - Dragging near the far left edge shows a frosted magnetic sidebar zone and opens/docks the tool
//   into the left Tools sidebar on release (gliding smoothly via FLIP animation).
// - Dragging near the far right edge snaps smoothly to the far right edge of the window and stays
//   pinned there across window resizes and dynamic content height changes.
// - Double-clicking the header toggles smoothly between far-right snap and its previous spot.
export function useDockSnap(
  ref: React.RefObject<HTMLElement | null>,
  docked: boolean,
  options?: UseDockSnapOptions
) {
  const openToolPanel = useOpenToolPanel();
  const openToolPanelRef = useRef(openToolPanel);
  openToolPanelRef.current = openToolPanel;
  const dockable = options?.dockable !== false;
  const dockableRef = useRef(dockable);
  dockableRef.current = dockable;
  const onDockLeftRef = useRef(options?.onDockLeft);
  onDockLeftRef.current = options?.onDockLeft;
  const compact = !!options?.compact;

  const floatingRect = useRef<DOMRect | null>(null);
  const dragPlacementRef = useRef<DragPlacement | null>(null);
  const [attachedEl, setAttachedEl] = useState<HTMLElement | null>(null);

  // Sync the live floating DOM node into state so panels that conditionally render (e.g.
  // returning null until a layer/scene is selected) attach drag handlers as soon as they mount.
  useLayoutEffect(() => {
    const next = docked ? null : ref.current;
    if (next !== attachedEl) setAttachedEl(next);
  });

  // FLIP glide into the docked sidebar slot when transitioning from floating -> docked.
  useLayoutEffect(() => {
    const el = ref.current;
    if (docked) {
      dragPlacementRef.current = null;
      removeSnapGuide();
      if (el) {
        delete el.dataset.smartPopup;
        delete el.dataset.smartPopupCompact;
        clearDragOverrides(el);
      }
    }
    const from = floatingRect.current;
    if (!el || !docked || !from || typeof el.animate !== "function") return;
    floatingRect.current = null;
    const to = el.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) + Math.abs(dy) < 4 || to.width === 0) return;
    el.animate(
      [
        { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width})`, boxShadow: "0 18px 40px rgba(0,0,0,0.45)" },
        { transformOrigin: "top left", transform: "none", boxShadow: "0 0 0 rgba(0,0,0,0)" },
      ],
      { duration: 300, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
    );
  }, [docked, ref]);

  // Re-apply user-dragged / right-snapped placement synchronously after every React commit so
  // slider updates or state re-renders inside the panel never snap it back to its initial anchor.
  useLayoutEffect(() => {
    if (!docked && ref.current && dragPlacementRef.current) {
      applyDragPlacement(ref.current, dragPlacementRef.current);
    }
  });

  // Remember where it floats (its position settles after the first layout, so every render).
  useEffect(() => {
    if (!docked && ref.current) floatingRect.current = ref.current.getBoundingClientRect();
  });

  // Attach GPU-composited pointer drag + magnetic left-sidebar dock & right-edge snap while floating.
  useEffect(() => {
    if (docked || !attachedEl) return;
    const el = attachedEl;

    el.dataset.smartPopup = "floating";
    if (compact) el.dataset.smartPopupCompact = "true";
    else delete el.dataset.smartPopupCompact;

    const getHandle = (): HTMLElement | null =>
      el.querySelector<HTMLElement>("[data-tool-drag-handle]") ?? (el.firstElementChild as HTMLElement | null);

    const resolveDockLeft = (): (() => void) | null => {
      if (!dockableRef.current) return null;
      return onDockLeftRef.current ?? openToolPanelRef.current;
    };

    const handle = getHandle();
    const prevCursor = handle?.style.cursor ?? "";
    const prevUserSelect = handle?.style.userSelect ?? "";
    const prevTouchAction = handle?.style.touchAction ?? "";
    const prevElTouchAction = el.style.touchAction;
    const prevTitle = handle?.getAttribute("title");
    if (handle) {
      handle.dataset.smartPopupHeader = "true";
      handle.style.cursor = "grab";
      handle.style.userSelect = "none";
      handle.style.touchAction = "none";
      if (!prevTitle) {
        handle.setAttribute(
          "title",
          resolveDockLeft()
            ? "Drag to move • Drag far left to dock in sidebar • Drag far right or double-click to snap right"
            : "Drag to move • Drag far right or double-click to snap right"
        );
      }
    }
    if (compact) {
      // Compact horizontal bars (e.g. TextQuickBar) don't scroll; locking touchAction to none
      // lets touch users drag the grip or empty bar background cleanly without triggering page pan.
      el.style.touchAction = "none";
    }

    let active = false;
    let dragging = false;
    let pointerId = -1;
    let activePointerType = "mouse";
    let capturedOnEl = false;
    let startX = 0;
    let startY = 0;
    let latestX = 0;
    let latestY = 0;
    let rafId = 0;
    let startRect: DOMRect | null = null;
    let origin = { x: 0, y: 0 };
    let viewportW = 0;
    let viewportH = 0;
    let savedWidthStyle = "";
    let currentZone: PopupSnapZone = null;
    let lastClamped = { left: 0, top: 0 };
    let lastVisualLeft = 0;
    let dragZIndex = "9999";

    const releaseCaptureIfNeeded = () => {
      if (capturedOnEl && pointerId !== -1) {
        capturedOnEl = false;
        try {
          if (typeof el.hasPointerCapture === "function" ? el.hasPointerCapture(pointerId) : true) {
            el.releasePointerCapture(pointerId);
          }
        } catch {
          // Ignore already-released or synthetic pointer ids.
        }
      }
    };

    const cleanupDragListeners = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("lostpointercapture", onLostCapture);
      releaseCaptureIfNeeded();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const renderDragFrame = () => {
      rafId = 0;
      if (!dragging || !startRect) return;
      const dx = latestX - startX;
      const dy = latestY - startY;
      const rawLeft = startRect.left + dx;
      const rawTop = startRect.top + dy;
      const clamped = clampFloatingPosition(rawLeft, rawTop, startRect.width, startRect.height, viewportW, viewportH, 8);
      lastClamped = clamped;

      const canDockLeft = !!resolveDockLeft();
      const zone = computePopupSnapZone(latestX, rawLeft, startRect.width, viewportW, canDockLeft);
      if (zone !== currentZone) {
        currentZone = zone;
        if (zone) el.dataset.popupSnapZone = zone;
        else delete el.dataset.popupSnapZone;
      }

      const visualLeft = applyMagneticPull(clamped.left, startRect.width, viewportW, zone);
      lastVisualLeft = visualLeft;
      const tx = visualLeft - startRect.left;
      const ty = clamped.top - startRect.top;
      el.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(1.008)`;

      updateSnapGuide(zone, clamped.top, startRect.width, startRect.height);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!active || e.pointerId !== pointerId || !startRect) return;
      latestX = e.clientX;
      latestY = e.clientY;
      if (!dragging) {
        const threshold = activePointerType === "touch" ? 6 : 4;
        if (Math.hypot(latestX - startX, latestY - startY) < threshold) return;
        dragging = true;
        origin = getFixedOrigin(el);
        viewportW = window.innerWidth;
        viewportH = window.innerHeight;
        dragZIndex = allocatePopupZ();
        savedWidthStyle = el.style.width;
        // Lock the element's starting rect once and translate purely on the GPU compositor thread.
        el.dataset.popupDragged = "true";
        el.dataset.popupDragging = "true";
        el.style.position = "fixed";
        el.style.left = `${startRect.left - origin.x}px`;
        el.style.top = `${startRect.top - origin.y}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.width = `${startRect.width}px`;
        el.style.zIndex = dragZIndex;
        el.style.willChange = "transform";
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        const h = getHandle();
        if (h) h.style.cursor = "grabbing";
      }
      if (activePointerType !== "mouse" && e.cancelable) {
        e.preventDefault();
      }

      if (!rafId) {
        rafId = requestAnimationFrame(renderDragFrame);
      }
    };

    const finishDrag = () => {
      if (!active) return;
      active = false;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
        if (dragging) renderDragFrame();
      }
      cleanupDragListeners();
      removeSnapGuide();

      if (!dragging) return;
      dragging = false;
      lastDragEndAt = performance.now();
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      const h = getHandle();
      if (h) h.style.cursor = "grab";

      const zone = currentZone;
      currentZone = null;
      const visualDropLeft = lastVisualLeft;
      const dropRect = el.getBoundingClientRect();

      delete el.dataset.popupDragging;
      delete el.dataset.popupSnapZone;
      el.style.transform = "";
      el.style.willChange = "";
      el.style.width = savedWidthStyle;

      const dockLeft = resolveDockLeft();
      if (zone === "left" && dockLeft) {
        floatingRect.current = dropRect;
        dragPlacementRef.current = null;
        clearDragOverrides(el);
        dockLeft();
        return;
      }

      if (zone === "right") {
        const targetLeft = Math.max(SNAP_EDGE_MARGIN, window.innerWidth - dropRect.width - SNAP_EDGE_MARGIN);
        const clampedTop = clampFloatingPosition(
          targetLeft,
          lastClamped.top,
          dropRect.width,
          dropRect.height,
          window.innerWidth,
          window.innerHeight,
          SNAP_EDGE_MARGIN
        ).top;
        dragPlacementRef.current = {
          mode: "right",
          top: clampedTop,
          rightMargin: SNAP_EDGE_MARGIN,
          zIndex: dragZIndex,
          restoreLeft: startRect?.left,
          restoreTop: startRect?.top,
        };
        applyDragPlacement(el, dragPlacementRef.current);
        floatingRect.current = el.getBoundingClientRect();
        const deltaX = visualDropLeft - targetLeft;
        if (typeof el.animate === "function" && Math.abs(deltaX) > 1) {
          el.animate(
            [{ transform: `translate3d(${deltaX}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
            { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
          );
        }
        return;
      }

      dragPlacementRef.current = { mode: "free", left: lastClamped.left, top: lastClamped.top, zIndex: dragZIndex };
      applyDragPlacement(el, dragPlacementRef.current);
      floatingRect.current = el.getBoundingClientRect();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!active || e.pointerId !== pointerId) return;
      finishDrag();
    };

    const onLostCapture = (e: PointerEvent) => {
      if (!active || e.pointerId !== pointerId) return;
      capturedOnEl = false;
      finishDrag();
    };

    const isHeaderHit = (target: Element, clientY: number, pointerType?: string): boolean => {
      if (target.closest(INTERACTIVE_TARGET_SELECTOR)) return false;
      const currentHandle = getHandle();
      const rect = el.getBoundingClientRect();
      const inExplicitHandle = currentHandle ? currentHandle.contains(target) : false;
      const inCompactBarSurface = compact && el.contains(target);
      const inTopBar = !compact && clientY - rect.top <= popupHeaderHitHeight(pointerType);
      return inExplicitHandle || inCompactBarSurface || inTopBar;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!isPrimaryDragPointer(e)) return;
      const target = e.target;
      if (!(target instanceof Element)) return;

      // Bring this popup smoothly above any sibling floating popup on interaction.
      if (dragPlacementRef.current) {
        const nextZ = allocatePopupZ();
        dragPlacementRef.current.zIndex = nextZ;
        el.style.zIndex = nextZ;
      }

      if (!isHeaderHit(target, e.clientY, e.pointerType)) return;

      // Prevent WebView2 / Chromium from claiming touch/pen drags on the header as scroll or text selection.
      if (e.pointerType !== "mouse" && e.cancelable) {
        e.preventDefault();
      }

      active = true;
      dragging = false;
      pointerId = e.pointerId;
      activePointerType = e.pointerType || "mouse";
      startX = e.clientX;
      startY = e.clientY;
      latestX = e.clientX;
      latestY = e.clientY;
      startRect = el.getBoundingClientRect();
      lastClamped = { left: startRect.left, top: startRect.top };
      lastVisualLeft = startRect.left;
      currentZone = null;
      try {
        if (typeof el.setPointerCapture === "function") {
          el.setPointerCapture(e.pointerId);
          capturedOnEl = true;
        }
      } catch {
        capturedOnEl = false;
      }
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      el.addEventListener("lostpointercapture", onLostCapture);
    };

    // Double-clicking the header smoothly toggles snapping to the far-right rail.
    const onDoubleClick = (e: MouseEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || !isHeaderHit(target, e.clientY)) return;
      const before = el.getBoundingClientRect();
      const current = dragPlacementRef.current;
      const zIndex = allocatePopupZ();

      if (current?.mode === "right") {
        const restoreLeft = current.restoreLeft ?? Math.max(SNAP_EDGE_MARGIN, Math.round((window.innerWidth - before.width) / 2));
        const restoreTop = current.restoreTop ?? before.top;
        const clamped = clampFloatingPosition(restoreLeft, restoreTop, before.width, before.height, window.innerWidth, window.innerHeight, 8);
        dragPlacementRef.current = { mode: "free", left: clamped.left, top: clamped.top, zIndex };
        applyDragPlacement(el, dragPlacementRef.current);
        floatingRect.current = el.getBoundingClientRect();
        const dx = before.left - clamped.left;
        const dy = before.top - clamped.top;
        if (typeof el.animate === "function" && Math.abs(dx) + Math.abs(dy) > 2) {
          el.animate(
            [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
            { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
          );
        }
        return;
      }

      const targetLeft = Math.max(SNAP_EDGE_MARGIN, window.innerWidth - before.width - SNAP_EDGE_MARGIN);
      const clampedTop = clampFloatingPosition(
        targetLeft,
        before.top,
        before.width,
        before.height,
        window.innerWidth,
        window.innerHeight,
        SNAP_EDGE_MARGIN
      ).top;
      dragPlacementRef.current = {
        mode: "right",
        top: clampedTop,
        rightMargin: SNAP_EDGE_MARGIN,
        zIndex,
        restoreLeft: before.left,
        restoreTop: before.top,
      };
      applyDragPlacement(el, dragPlacementRef.current);
      floatingRect.current = el.getBoundingClientRect();
      const dx = before.left - targetLeft;
      const dy = before.top - clampedTop;
      if (typeof el.animate === "function" && Math.abs(dx) + Math.abs(dy) > 2) {
        el.animate(
          [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
        );
      }
    };

    const reClampIfDragged = () => {
      if (!dragging && dragPlacementRef.current && ref.current) {
        applyDragPlacement(ref.current, dragPlacementRef.current);
      }
    };

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(reClampIfDragged) : null;
    ro?.observe(el);

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("dblclick", onDoubleClick);
    window.addEventListener("resize", reClampIfDragged, { passive: true });

    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("dblclick", onDoubleClick);
      window.removeEventListener("resize", reClampIfDragged);
      ro?.disconnect();
      cleanupDragListeners();
      removeSnapGuide();
      if (dragging) {
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
      }
      delete el.dataset.smartPopup;
      delete el.dataset.smartPopupCompact;
      delete el.dataset.popupDragging;
      delete el.dataset.popupSnapZone;
      if (handle) {
        delete handle.dataset.smartPopupHeader;
        handle.style.cursor = prevCursor;
        handle.style.userSelect = prevUserSelect;
        handle.style.touchAction = prevTouchAction;
        if (prevTitle === null) handle.removeAttribute("title");
        else if (prevTitle !== undefined) handle.setAttribute("title", prevTitle);
      }
      if (compact) {
        el.style.touchAction = prevElTouchAction;
      }
    };
  }, [docked, attachedEl, compact, ref]);
}

// Semantic alias for non-sidebar floating popups & modal cards so any popup across the editor can
// opt into the exact same GPU-composited drag & magnetic snap engine in one line.
export function useSmartPopup(
  ref: React.RefObject<HTMLElement | null>,
  options?: UseSmartPopupOptions
) {
  useDockSnap(ref, options?.docked ?? false, options);
}
