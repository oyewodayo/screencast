// src/editor/index.ts
//
// Official public API boundary for Briefcast's Video Editor Foundation.

export * from "./editorTypes";
export * from "./editorSelection";
export * from "./editorCommands";
export * from "./editorSnapshot";
export * from "./editorLayout";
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
export { StudioLeftRail } from "./studio/StudioLeftRail";
export { StudioRightInspector } from "./studio/StudioRightInspector";
export { AiDirectorPanel } from "./studio/AiDirectorPanel";
export { BezierCurveEditor } from "./studio/BezierCurveEditor";
export { KeyframeInspectorSection } from "./studio/KeyframeInspectorSection";
export { CREATOR_MOTION_PRESETS, type CreatorMotionPreset } from "./studio/motionPresets";
export * from "./ai/aiDirectorTypes";
export * from "./ai/aiCommandValidator";
export { planLocally } from "./ai/localSmartPlanner";
export { generateAiDirectorPlan } from "./ai/aiProviderClient";
