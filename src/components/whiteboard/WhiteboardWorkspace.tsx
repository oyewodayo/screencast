// components/whiteboard/WhiteboardWorkspace.tsx
//
// Thin "home" | "editor" switch for the Whiteboard feature, so Dashboard.tsx only has to render one
// component and pass one whiteboardScreen/setWhiteboardScreen pair - same convention as
// board/BoardWorkspace.tsx and docs/DocsWorkspace.tsx for their own features.
import React, { lazy, Suspense, useEffect } from "react";
import WhiteboardHome from "./WhiteboardHome";
import type { AnimateWhiteboardInVideoPayload } from "../../utils/studioBridges";

const loadWhiteboardEditor = () => import("./WhiteboardEditor");
const WhiteboardEditor = lazy(loadWhiteboardEditor);

export type WhiteboardScreen = { mode: "home" } | { mode: "editor"; whiteboardId: string };

interface WhiteboardWorkspaceProps {
  screen: WhiteboardScreen;
  onScreenChange: (screen: WhiteboardScreen) => void;
  onPresentingChange?: (presenting: boolean, wantFullscreen: boolean) => void;
  onAnimateInVideoStudio?: (payload: AnimateWhiteboardInVideoPayload) => Promise<void> | void;
}

const WhiteboardWorkspace: React.FC<WhiteboardWorkspaceProps> = ({
  screen,
  onScreenChange,
  onPresentingChange,
  onAnimateInVideoStudio,
}) => {
  // Pre-warm the heavy editor chunk quietly while the user browses the fast home grid.
  useEffect(() => {
    if (screen.mode !== "home") return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => void loadWhiteboardEditor(), { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => void loadWhiteboardEditor(), 600);
    return () => window.clearTimeout(timer);
  }, [screen.mode]);

  return screen.mode === "editor" ? (
    <Suspense
      fallback={
        <div className="w-full h-full flex items-center justify-center bg-gray-50 dark:bg-neutral-950 text-xs text-neutral-500 dark:text-neutral-400">
          Opening whiteboard…
        </div>
      }
    >
      <WhiteboardEditor
        whiteboardId={screen.whiteboardId}
        onBack={() => onScreenChange({ mode: "home" })}
        onPresentingChange={onPresentingChange}
        onAnimateInVideoStudio={onAnimateInVideoStudio}
      />
    </Suspense>
  ) : (
    <WhiteboardHome onOpenWhiteboard={(id) => onScreenChange({ mode: "editor", whiteboardId: id })} />
  );
};

export default WhiteboardWorkspace;
