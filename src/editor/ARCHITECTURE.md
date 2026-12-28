# Briefcast Video Editor — Architectural Foundation (`src/editor/`)

This folder defines the canonical architecture and contract for Briefcast's Video Editor. Every future upgrade — **Phase A (3-Pane Studio UI + Filmstrip)**, **Phase B (Local MCP Server + In-App AI Director)**, **Phase C (Universal Keyframes + Bezier Graph + Scenes Presets)**, and **Phase D (Brand Kit, Presets, Stacked Shorts, Proxy)** — must build on these rules rather than adding state to `Dashboard.tsx` or `VideoTimelineDocker.tsx`.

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
4. **Deterministic Project Snapshot (`editorSnapshot.ts`)**
   - `buildEditorSnapshot(...)` produces a clean, schema-versioned (`schemaVersion: 1`) JSON summary of clips, output timings, overlays, chapters, captions/transcript, selection, and playhead.
   - Consumed directly by the Right Inspector (Phase A) and MCP `get_project_state` / AI Director context (Phase B).
5. **Slot-Based Studio Shell (`EditorStudioShell.tsx` + `editorLayout.ts`)**
   - Workspace layout state (`workspaceMode`, `leftRailOpen/Width/Tab`, `rightInspectorOpen/Width/Tab`, `timelineHeight`) is persisted under `briefcast.editor.layout.v1` and clamped by `sanitizeEditorLayout`.
   - `EditorStudioShell` exposes `leftRail` and `rightInspector` slots + portal hosts (`leftRailHost`, `rightInspectorHost`) via `EditorContext` so Phase A can mount the 3-pane Studio UI cleanly without re-plumbing `Dashboard.tsx`.

---

## Module Map

| Module | Responsibility |
|---|---|
| `editorTypes.ts` | Canonical `EditorSelection`, `EditorCanvasMode`, `EditorPanelId`, `EditorLayoutState`, `EditorProjectSnapshot` |
| `editorSelection.ts` | Pure selection reducer, stale-entity pruner, compatibility selectors |
| `editorCommands.ts` | Typed `EditorCommand` union, `EditorCommandBus` (register/stack/dispatch/batch/audit), legacy bridge |
| `registerStoreCommands.ts` | Store-level deterministic command handlers bound directly to `useVideoEditStore` |
| `editorSnapshot.ts` | Schema v1 project read model for Inspector, MCP Server, and AI Director |
| `editorLayout.ts` | Persistent & clamped Studio 3-pane layout preferences |
| `useEditorController.ts` | Cohesive controller hook extracted from `Dashboard.tsx` |
| `EditorContext.tsx` | `<EditorProvider>` + `useEditor`, `useOptionalEditor`, `useEditorCommandBus`, `useEditorDispatch` |
| `EditorStudioShell.tsx` | Resizable 3-pane Studio viewport shell (`header` + `leftRail` + center stage + `rightInspector`) |
