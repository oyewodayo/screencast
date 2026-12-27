// src/editor/EditorStudioShell.tsx
//
// Slot-based 3-pane Studio layout shell for the Video Editor.
//
// In "classic" mode (foundation default until Phase A populates the Left Asset Rail
// and Right Contextual Inspector), this renders the center stage at full width with
// zero layout shift.
// In "studio" mode (Phase A), it mounts resizable Left Asset & FX Browser and Right
// Contextual Inspector panes flanking the stage, publishing their DOM portal hosts
// into EditorContext so docked panels render natively in-place.

import React from "react";
import { useEditor } from "./EditorContext";
import { NativeViewportHost } from "./studio/NativeViewportHost";
import { SourceMonitorPanel } from "./studio/SourceMonitorPanel";
import { WorkspacePageBar } from "./studio/WorkspacePageBar";
import {
  LEFT_RAIL_MAX_PX,
  LEFT_RAIL_MIN_PX,
  RIGHT_INSPECTOR_MAX_PX,
  RIGHT_INSPECTOR_MIN_PX,
} from "./editorLayout";

export interface EditorStudioShellProps {
  /** Whether the video editor is currently active (false = Watch mode, hides studio editing bars). */
  isEditing?: boolean;
  /** Top bar (EditorMenuBar). */
  header?: React.ReactNode;
  /** Optional custom left rail content (Phase A LeftAssetRail). */
  leftRail?: React.ReactNode;
  /** Optional custom right inspector content (Phase A RightInspector). */
  rightInspector?: React.ReactNode;
  /** Center video stage (VideoPlayer + overlays). */
  children: React.ReactNode;
}

export const EditorStudioShell: React.FC<EditorStudioShellProps> = ({
  isEditing,
  header,
  leftRail,
  rightInspector,
  children,
}) => {
  const { layout, updateLayout, setLeftRailHost, setRightInspectorHost } = useEditor();
  const editingActive =
    isEditing ?? (header !== undefined || leftRail !== undefined || rightInspector !== undefined);
  const isStudio = editingActive && layout.workspaceMode === "studio";
  const showLeft = isStudio && layout.leftRailOpen && leftRail !== undefined;
  const showRight = isStudio && layout.rightInspectorOpen && rightInspector !== undefined;

  const startResize = (side: "left" | "right", startEvent: React.PointerEvent<HTMLDivElement>) => {
    if (startEvent.pointerType === "mouse" && startEvent.button !== 0) return;
    startEvent.preventDefault();
    const pid = startEvent.pointerId;
    const startX = startEvent.clientX;
    const startWidth = side === "left" ? layout.leftRailWidth : layout.rightInspectorWidth;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      const dx = ev.clientX - startX;
      if (side === "left") {
        const next = Math.max(LEFT_RAIL_MIN_PX, Math.min(LEFT_RAIL_MAX_PX, startWidth + dx));
        updateLayout({ leftRailWidth: next });
      } else {
        const next = Math.max(
          RIGHT_INSPECTOR_MIN_PX,
          Math.min(RIGHT_INSPECTOR_MAX_PX, startWidth - dx)
        );
        updateLayout({ rightInspectorWidth: next });
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      className="w-full h-full flex flex-col min-w-0 min-h-0 overflow-hidden bg-black"
      data-editor-workspace={layout.workspaceMode}
      data-editor-page={layout.activePage}
    >
      {header}
      {isStudio && <WorkspacePageBar />}
      <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden">
        {showLeft && (
          <>
            <aside
              style={{
                width: layout.leftRailWidth,
                paddingBottom: "var(--docker-height, 0px)",
              }}
              className="shrink-0 h-full min-h-0 flex flex-col bg-neutral-950 border-r border-white/10 overflow-hidden"
              data-editor-pane="left-rail"
            >
              <div ref={setLeftRailHost} className="flex-1 min-h-0 flex flex-col overflow-hidden">
                {leftRail}
              </div>
            </aside>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize left asset rail"
              onPointerDown={(e) => startResize("left", e)}
              className="w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-blue-500/40 transition-colors touch-none select-none"
            />
          </>
        )}

        <div className="flex-1 min-w-0 min-h-0 flex overflow-hidden bg-black">
          {isStudio && layout.dualMonitorOpen && <SourceMonitorPanel />}
          <NativeViewportHost>{children}</NativeViewportHost>
        </div>

        {showRight && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize right inspector"
              onPointerDown={(e) => startResize("right", e)}
              className="w-1.5 shrink-0 cursor-col-resize bg-transparent hover:bg-blue-500/40 transition-colors touch-none select-none"
            />
            <aside
              style={{
                width: layout.rightInspectorWidth,
                paddingBottom: "var(--docker-height, 0px)",
              }}
              className="shrink-0 h-full min-h-0 flex flex-col bg-neutral-950 border-l border-white/10 overflow-hidden"
              data-editor-pane="right-inspector"
            >
              <div
                ref={setRightInspectorHost}
                className="flex-1 min-h-0 flex flex-col overflow-hidden"
              >
                {rightInspector}
              </div>
            </aside>
          </>
        )}
      </div>
    </div>
  );
};

export default EditorStudioShell;
