import { describe, expect, it, vi } from "vitest";
import { EditorCommandBus, legacyToolToCommand } from "./editorCommands";
import { registerStoreCommands } from "./registerStoreCommands";
import type { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import type { EditorCanvasMode, EditorSelection } from "./editorTypes";

describe("EditorCommandBus", () => {
  it("routes typed commands, supports stacked overrides, and restores on unregister", async () => {
    const bus = new EditorCommandBus();
    const base = vi.fn(() => ({ ok: true, data: "base" }));
    const override = vi.fn(() => ({ ok: true, data: "override" }));

    const unregBase = bus.register("edit.undo", base);
    expect(await bus.dispatch({ type: "edit.undo" }, "menu")).toEqual({ ok: true, data: "base" });

    const unregOverride = bus.register("edit.undo", override);
    expect(await bus.dispatch({ type: "edit.undo" }, "shortcut")).toEqual({
      ok: true,
      data: "override",
    });

    unregOverride();
    expect(await bus.dispatch({ type: "edit.undo" }, "ui")).toEqual({ ok: true, data: "base" });

    unregBase();
    const missing = await bus.dispatch({ type: "edit.undo" });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("No handler registered");
  });

  it("executes batches for AI/MCP workflows and stops on first failure by default", async () => {
    const bus = new EditorCommandBus();
    const trace: string[] = [];

    bus.registerMany({
      "edit.undo": () => {
        trace.push("undo");
        return { ok: true };
      },
      "edit.redo": () => {
        trace.push("redo");
        return { ok: false, error: "Nothing to redo" };
      },
      "transport.pause": () => {
        trace.push("pause");
        return { ok: true };
      },
    });

    const stopped = await bus.executeBatch(
      [{ type: "edit.undo" }, { type: "edit.redo" }, { type: "transport.pause" }],
      { source: "mcp" }
    );
    expect(stopped.ok).toBe(false);
    expect(trace).toEqual(["undo", "redo"]);
    expect(stopped.results).toHaveLength(2);

    trace.length = 0;
    const continued = await bus.executeBatch(
      [{ type: "edit.undo" }, { type: "edit.redo" }, { type: "transport.pause" }],
      { source: "ai", continueOnError: true }
    );
    expect(continued.ok).toBe(false);
    expect(trace).toEqual(["undo", "redo", "pause"]);
    expect(continued.results).toHaveLength(3);
  });

  it("records audit log entries and notifies subscribers", async () => {
    const bus = new EditorCommandBus();
    const seen: string[] = [];
    const unsub = bus.subscribe((entry) => seen.push(`${entry.meta.source}:${entry.command.type}`));

    bus.register("transport.play", () => ({ ok: true }));
    await bus.dispatch({ type: "transport.play" }, "ai");

    expect(seen).toEqual(["ai:transport.play"]);
    expect(bus.getAuditLog()).toHaveLength(1);
    expect(bus.getAuditLog()[0].result.ok).toBe(true);

    unsub();
    bus.clearAuditLog();
    expect(bus.getAuditLog()).toHaveLength(0);
  });

  it("translates legacy video-tool-trigger names to typed commands", () => {
    expect(legacyToolToCommand("split")).toEqual({ type: "clip.split" });
    expect(legacyToolToCommand("effects")).toEqual({ type: "panel.open", panel: "effects" });
    expect(legacyToolToCommand("save")).toEqual({ type: "project.export" });
    expect(legacyToolToCommand("unknown-legacy-tool")).toBeNull();
  });

  it("binds deterministic store commands cleanly via registerStoreCommands", async () => {
    const bus = new EditorCommandBus();
    let selection: EditorSelection = null;
    let mode: EditorCanvasMode = "select";

    const mockStore = {
      clips: [
        { id: "c1", sourcePath: "/a.mp4", start: 0, end: 10, speed: 1 },
        { id: "c2", sourcePath: "/a.mp4", start: 10, end: 20, speed: 2 },
      ],
      textOverlays: [],
      canUndo: true,
      canRedo: false,
      undo: vi.fn(),
      redo: vi.fn(),
      updateClipsEffects: vi.fn(),
      cutClipRanges: vi.fn(),
      addTextOverlay: vi.fn(() => "txt-1"),
      updateTextOverlayContent: vi.fn(),
      deleteTextOverlay: vi.fn(),
      saveSnapshot: vi.fn((name?: string) => ({ id: "snap-1", name: name ?? "Snap", createdAt: 1 })),
      restoreSnapshot: vi.fn((id: string) => id === "snap-1"),
    } as unknown as UseVideoEditStoreResult;

    const cleanup = registerStoreCommands({
      bus,
      getEditStore: () => mockStore,
      getSelection: () => selection,
      dispatchSelection: (action) => {
        if (action.type === "select-text") selection = action.id ? { kind: "text", id: action.id } : null;
        if (action.type === "clear") selection = null;
      },
      setCanvasMode: (m) => {
        mode = m;
      },
      getOutputTime: () => 2,
      getTotalDuration: () => 15,
    });

    const addRes = await bus.dispatch<{ id: string }>(
      { type: "overlay.addText", text: "Hello AI", color: "#ffffff" },
      "ai"
    );
    expect(addRes.ok).toBe(true);
    expect(addRes.data?.id).toBe("txt-1");
    expect(selection).toEqual({ kind: "text", id: "txt-1" });
    expect(mockStore.updateTextOverlayContent).toHaveBeenCalledWith("txt-1", {
      text: "Hello AI",
      color: "#ffffff",
    });

    // Cut range spanning clip 1 (0..10s @ 1x) and clip 2 (10..15s output = 10..20s source @ 2x)
    const cutRes = await bus.dispatch({
      type: "clip.cutRanges",
      ranges: [{ start: 8, end: 12 }],
    });
    expect(cutRes.ok).toBe(true);
    expect(mockStore.cutClipRanges).toHaveBeenCalledWith([
      { clipId: "c1", start: 8, end: 10 },
      { clipId: "c2", start: 10, end: 14 },
    ]);

    await bus.dispatch({ type: "mode.set", mode: "crop-clip" });
    expect(mode).toBe("crop-clip");

    const delRes = await bus.dispatch({ type: "overlay.deleteSelected" });
    expect(delRes.ok).toBe(true);
    expect(mockStore.deleteTextOverlay).toHaveBeenCalledWith("txt-1");
    expect(selection).toBeNull();

    cleanup();
  });
});
