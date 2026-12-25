// src/editor/studio/NativeViewportHost.tsx
//
// Coordinates the physical-pixel bounding rect of the center Program Monitor with
// `briefcast-engine`'s Native Child GPU Viewport Surface (`ViewportCoordinator`).
// Tracks ResizeObserver + window DPR changes and cleanly detaches on unmount.

import React, { useEffect, useRef } from "react";
import { engineViewportDetach, engineViewportSetRect } from "../engineClient";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface NativeViewportHostProps {
  children: React.ReactNode;
  className?: string;
}

export const NativeViewportHost: React.FC<NativeViewportHostProps> = ({
  children,
  className = "",
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !isTauriRuntime()) return;

    let rafId = 0;
    const syncRect = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const node = hostRef.current;
        if (!node) return;
        const r = node.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return;
        void engineViewportSetRect({
          x: r.left,
          y: r.top,
          width: r.width,
          height: r.height,
          scaleFactor: window.devicePixelRatio || 1,
        }).catch(() => {});
      });
    };

    syncRect();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncRect) : null;
    ro?.observe(el);
    window.addEventListener("resize", syncRect);

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", syncRect);
      void engineViewportDetach().catch(() => {});
    };
  }, []);

  return (
    <div
      ref={hostRef}
      data-native-viewport-host
      className={`flex-1 min-w-0 min-h-0 relative flex items-center justify-center bg-black overflow-hidden ${className}`}
    >
      {children}
    </div>
  );
};

export default NativeViewportHost;
