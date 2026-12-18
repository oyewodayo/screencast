// hooks/useClampedPopoverPosition.ts
//
// Clamps a fixed-position popover's anchor so it never renders partly (or entirely) off-screen.
// Callers compute an initial anchor from a trigger's own getBoundingClientRect() (e.g. "just below
// this chip"), but that only accounts for where the trigger sits, not how tall/wide the popover's
// own content turns out to be once it actually renders - a popover anchored below a chip that sits
// close to the window's own bottom edge (the audio-overlay timeline lane, in practice) can overflow
// past the bottom with nothing to pull it back, showing only its first row and clipping the rest.
import { useLayoutEffect, useRef, useState } from "react";

export interface PopoverAnchor {
  left: number;
  top: number;
  /** Optional top edge of the trigger element so bottom-edge popovers flip cleanly above it. */
  triggerTop?: number;
}

// Measures the popover's actual rendered size and keeps left/top within [margin, viewport - margin].
// Flips above the trigger when overflowing the bottom edge (common on bottom-docked toolbars), and
// observes post-mount size changes (status banners, expanded options, async results) + window resize
// so dynamic popovers never clip off-screen.
export function useClampedPopoverPosition(anchor: PopoverAnchor, margin = 8, disabled = false) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: anchor.left, top: anchor.top });

  useLayoutEffect(() => {
    if (disabled) return;
    const el = ref.current;
    if (!el) {
      setPosition({ left: anchor.left, top: anchor.top });
      return;
    }

    const compute = () => {
      if (typeof window === "undefined") return;
      // Don't override position once the user has dragged or snapped this floating popup.
      if (el.dataset.popupDragged === "true") return;
      // Don't clamp if currently rendered inline (e.g. docked inside a sidebar host).
      if (window.getComputedStyle(el).position !== "fixed") return;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      let left = anchor.left;
      if (left + rect.width > window.innerWidth - margin) {
        left = Math.max(margin, window.innerWidth - rect.width - margin);
      }
      if (left < margin) left = margin;

      let top = anchor.top;
      if (top + rect.height > window.innerHeight - margin) {
        // Prefer flipping above the trigger button so bottom-toolbar popovers open upward cleanly
        // instead of covering the toolbar or clipping at the bottom edge.
        const triggerTop = anchor.triggerTop ?? anchor.top - 32;
        const aboveTop = triggerTop - rect.height - 6;
        if (aboveTop >= margin) {
          top = aboveTop;
        } else {
          top = Math.max(margin, window.innerHeight - rect.height - margin);
        }
      }
      if (top < margin) top = margin;

      // Apply immediately to avoid a 1-frame flash at the unclamped raw anchor.
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      setPosition((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
    };

    compute();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(compute) : null;
    ro?.observe(el);
    window.addEventListener("resize", compute);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", compute);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor.left, anchor.top, anchor.triggerTop, margin, disabled]);

  return { ref, position };
}
