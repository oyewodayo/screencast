// src/editor/EditorContext.tsx
//
// Single React Context provider for the Video Editor subtree.
// Replaces 30+ prop-drilled editor state/callback props across
// Dashboard -> BottomDocker -> FileToolsDocker -> VideoTimelineDocker
// and gives every Studio pane (MenuBar, Left Asset Rail, Stage Overlays,
// Right Inspector, Timeline, AI Director) direct typed access.

import React, { createContext, useContext } from "react";
import type { EditorController } from "./useEditorController";
import type { CommandSource, EditorCommand, EditorCommandBus } from "./editorCommands";

const EditorContext = createContext<EditorController | null>(null);

export interface EditorProviderProps {
  controller: EditorController;
  children: React.ReactNode;
}

export const EditorProvider: React.FC<EditorProviderProps> = ({ controller, children }) => (
  <EditorContext.Provider value={controller}>{children}</EditorContext.Provider>
);

export function useOptionalEditor(): EditorController | null {
  return useContext(EditorContext);
}

export function useEditor(): EditorController {
  const ctx = useContext(EditorContext);
  if (!ctx) {
    throw new Error("useEditor() must be called inside an <EditorProvider>");
  }
  return ctx;
}

export function useEditorCommandBus(): EditorCommandBus | null {
  return useContext(EditorContext)?.commandBus ?? null;
}

export function useEditorDispatch() {
  const bus = useEditorCommandBus();
  return (command: EditorCommand, source: CommandSource = "ui") => {
    if (!bus) {
      return Promise.resolve({
        ok: false,
        error: "EditorProvider is not mounted",
      });
    }
    return bus.dispatch(command, source);
  };
}
