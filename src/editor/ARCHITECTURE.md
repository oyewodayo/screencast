# Briefcast Video Editor — Studio & Engine Architecture (`src/editor/`)

This folder defines the canonical frontend architecture and engine-bridge contract for Briefcast's Video Studio (`v0.2.4`). All 6 Resolve-style Studio pages (**Media**, **Edit**, **Motion**, **Color**, **Audio**, **Deliver**), the live Rust **`briefcast-engine`** runtime, AI Director / Local MCP Server, and timeline views build on these rules rather than re-accumulating monolithic state in `Dashboard.tsx` or `VideoTimelineDocker.tsx`.

---

## Core Architectural Rules

1. **Single Selection Source of Truth (`editorSelection.ts`)**
   - Never add parallel `selected*Id` `useState` hooks or deselect `useEffect` cascades.
   - All selections flow through `EditorSelection` (`clip | text | image | blur | pip | audio | adjustment | scene | edge | null`) via `reduceEditorSelection`, with automatic stale-entity pruning (`pruneStaleSelection`).
2. **Mutually Exclusive Canvas Modes (`editorTypes.ts`)**
   - All armed canvas interactions (`place-text`, `place-image`, `place-blur`, `place-pip`, `crop-clip`, `mark-bubble`, `find-hide`) live in one `EditorCanvasMode` union with automatic `Esc` disarm and file-change reset.
3. **One Typed Command Bus for Humans AND AI Agents (`editorCommands.ts`)**
   - Never add new `window.dispatchEvent(new CustomEvent("briefcast:video-tool-trigger", ...))` calls.
   - Every action from MenuBar, Left Asset Rail, Right Inspector, Timeline Toolbar, Keyboard Shortcuts, Local MCP Server, and In-App AI Director dispatches a typed, JSON-serializable `EditorCommand` onto `EditorCommandBus`.
   - Store-level deterministic commands live in `registerStoreCommands.ts` so AI agents and UI share identical behavior, audit logs, and `executeBatch(...)` execution.
4. **Authoritative `briefcast-engine` Bridge & Native GPU Surface (`engineClient.ts`, `useEngineSession.ts`, `studio/NativeViewportHost.tsx`)**
   - Timeline mutations sync to the Rust `briefcast-engine` session with crash-safe WAL persistence (`persistV2: true`).
   - `NativeViewportHost.tsx` bounds, clips, and synchronizes the native 60 fps `wgpu::Surface` child viewport (`Win32 HWND`, `macOS Metal`, `Linux X11`), `cpal` audio master clock, occlusion guards (modals/popovers/menus), and HiDPI text/caption texture uploads (`nativeTextRasterizer.ts`) strictly above the player transport bar and `--docker-height` timeline dock.
5. **Single Unified Visual Playhead Clock (`src/utils/smoothPlayheadClock.ts`)**
   - The VideoPlayer red scrub bar, Standard Timeline white playhead needle, and Compact View canvas playhead all subscribe to `sharedPlayheadClock` (`requestAnimationFrame` coalesced, source-aware scrub lock) so playback and dragging stay 100% smooth and synchronized without React re-render storms.
6. **Unified Deliver Profile & Saved Presets (`src/utils/deliverProfileStore.ts`)**
   - `DeliverExportPanel.tsx` and the timeline `Save ▾` popover (`ExportOptionsPopover.tsx`) share one persistent store for Format, Framing, Quality, Loudness, Destination, Publish Pack, Mastering Codec, and user-saved custom export presets.
7. **Deterministic Project Snapshot (`editorSnapshot.ts`)**
   - `buildEditorSnapshot(...)` produces a clean, schema-versioned (`schemaVersion: 1`) JSON summary of clips, output timings, overlays, chapters, captions/transcript, selection, and playhead — consumed by the Right Inspector, MCP `get_project_state`, and AI Director.
8. **Slot-Based 6-Page Studio Shell (`EditorStudioShell.tsx` + `editorLayout.ts`)**
   - Workspace layout state (`workspaceMode`, active Studio page, `leftRailOpen/Width/Tab`, `rightInspectorOpen/Width/Tab`, `timelineHeight`) is persisted under `briefcast.editor.layout.v1` and clamped by `sanitizeEditorLayout`.

---

## Module Map

| Module | Responsibility |
|---|---|
| `editorTypes.ts` | Canonical `EditorSelection`, `EditorCanvasMode`, `EditorPanelId`, `EditorLayoutState`, `EditorProjectSnapshot` |
| `editorSelection.ts` | Pure selection reducer, stale-entity pruner, compatibility selectors |
| `editorCommands.ts` | Typed `EditorCommand` union, `EditorCommandBus` (register/stack/dispatch/batch/audit), legacy bridge |
| `registerStoreCommands.ts` | Store-level deterministic command handlers bound directly to `useVideoEditStore` |
| `editorSnapshot.ts` | Schema v1 project read model for Inspector, MCP Server, and AI Director |
| `editorLayout.ts` | Persistent & clamped 6-page Studio 3-pane layout preferences |
| `useEditorController.ts` | Cohesive controller hook extracted from `Dashboard.tsx` |
| `EditorContext.tsx` | `<EditorProvider>` + `useEditor`, `useOptionalEditor`, `useEditorCommandBus`, `useEditorDispatch` |
| `EditorStudioShell.tsx` | Resizable 3-pane Studio viewport shell (`header` + `leftRail` + center stage + `rightInspector`) |
| `engineClient.ts` / `useEngineSession.ts` | Typed Tauri IPC client & authoritative `briefcast-engine` WAL session hook |
| `studio/NativeViewportHost.tsx` | Native 60 fps `wgpu::Surface` viewport host, viewport clamping, occlusion guard & live GPU frame bridge |
| `studio/nativePlaybackBus.ts` | Native Rust playback clock & transport event bus |
| `studio/nativeTextRasterizer.ts` | HiDPI canvas rasterizer for text & caption VRAM overlays |
| `studio/DeliverExportPanel.tsx` | Unified Deliver workspace (Saved Presets, Format/Quality/Loudness, Publish Pack, Unified GPU Export, Mastering Codecs, NLE Interchange) |
| `studio/VirtualTimelineCanvas.tsx` / `VirtualTimelinePanel.tsx` | `O(visible)` Compact timeline canvas with lazy cover-cropped photo thumbnails, video filmstrips, audio waveforms & edge auto-scroll |
| `src/components/docker/useTimeline*.ts` | Extracted timeline domain hooks (`ClipInteractions`, `PlaybackSync`, `ExportController`, `AudioInteractions`, `OverlayDrags`, `KeyboardShortcuts`, `timelineHelpers`) |
