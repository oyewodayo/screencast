// src/editor/index.ts
//
// Official public API boundary for Briefcast's Video Editor Foundation.

export * from "./editorTypes";
export * from "./editorSelection";
export * from "./editorCommands";
export * from "./editorSnapshot";
export * from "./editorLayout";
export * from "./engineClient";
export * from "./nativePlaybackBus";
export { useEngineSession, type EngineSessionHandle } from "./useEngineSession";
export { WorkspacePageBar } from "./studio/WorkspacePageBar";
export { SourceMonitorPanel } from "./studio/SourceMonitorPanel";
export { NativeViewportHost } from "./studio/NativeViewportHost";
export { VirtualTimelineCanvas } from "./studio/VirtualTimelineCanvas";
export * from "./studio/virtualTimelineMath";
export { VideoScopesPanel } from "./studio/VideoScopesPanel";
export { ProColorPanel } from "./studio/ProColorPanel";
export * from "./studio/proColorMath";
export { FusionNodeEditorPanel } from "./studio/FusionNodeEditorPanel";
export { Scene3DPreviewCanvas } from "./studio/Scene3DPreviewCanvas";
export { registerStoreCommands, type StoreCommandBindingsInput } from "./registerStoreCommands";
export {
  useEditorController,
  type EditorController,
  type UseEditorControllerInput,
} from "./useEditorController";
export {
  EditorProvider,
  useEditor,
  useOptionalEditor,
  useEditorCommandBus,
  useEditorDispatch,
  type EditorProviderProps,
} from "./EditorContext";
export { EditorStudioShell, type EditorStudioShellProps } from "./EditorStudioShell";
export * from "./ai/aiDirectorTypes";
export * from "./ai/aiCommandValidator";
export { planLocally } from "./ai/localSmartPlanner";
export { generateAiDirectorPlan } from "./ai/aiProviderClient";
