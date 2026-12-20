// src/editor/ai/useEditorMcpBridge.ts
//
// Bridges incoming Rust `editor-mcp-request` events from the local loopback MCP server
// directly into the live EditorCommandBus and buildEditorSnapshot(), replying via
// `editor_mcp_reply` so external AI agents (Antigravity, Claude Code, Cursor, Codex,
// or local scripts) can inspect and edit the open Briefcast timeline in real time.

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { EditorCommandBus } from "../editorCommands";
import type { EditorProjectSnapshot } from "../editorTypes";
import { validateEditorCommand, validateEditorCommandBatch } from "./aiCommandValidator";

interface McpBridgeRequestEvent {
  requestId: string;
  action: string;
  args: Record<string, unknown>;
}

export interface UseEditorMcpBridgeInput {
  enabled: boolean;
  commandBus: EditorCommandBus;
  getSnapshot: () => EditorProjectSnapshot;
}

export function useEditorMcpBridge({
  enabled,
  commandBus,
  getSnapshot,
}: UseEditorMcpBridgeInput): void {
  const getSnapshotRef = useRef(getSnapshot);
  getSnapshotRef.current = getSnapshot;

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;

    let disposed = false;
    let unlisten: (() => void) | null = null;

    const reply = (
      requestId: string,
      ok: boolean,
      payload: unknown,
      error?: string
    ) => {
      void invoke("editor_mcp_reply", {
        requestId,
        ok,
        payload: payload ?? null,
        error: error ?? null,
      }).catch((err) => console.error("editor_mcp_reply failed:", err));
    };

    void listen<McpBridgeRequestEvent>("editor-mcp-request", async (event) => {
      const { requestId, action, args } = event.payload;
      try {
        if (action === "briefcast_get_project_state") {
          reply(requestId, true, getSnapshotRef.current());
          return;
        }

        if (action === "briefcast_list_commands") {
          reply(requestId, true, { commands: commandBus.listRegisteredCommands() });
          return;
        }

        if (action === "briefcast_get_audit_log") {
          reply(requestId, true, { entries: commandBus.getAuditLog() });
          return;
        }

        if (action === "briefcast_execute_command") {
          const rawCmd = args?.command ?? args;
          const validated = validateEditorCommand(rawCmd);
          if (!validated.ok) {
            reply(requestId, false, null, validated.error);
            return;
          }
          const result = await commandBus.dispatch(validated.command, "mcp");
          reply(requestId, result.ok, result.data ?? { ok: result.ok }, result.error);
          return;
        }

        if (action === "briefcast_execute_batch") {
          const { valid, errors } = validateEditorCommandBatch(args?.commands);
          if (errors.length > 0) {
            reply(requestId, false, { validationErrors: errors }, errors.join("; "));
            return;
          }
          if (valid.length === 0) {
            reply(requestId, false, null, "No valid commands supplied in batch");
            return;
          }
          const autoSnapshot = args?.autoSnapshot !== false;
          const toRun = autoSnapshot
            ? [
                {
                  type: "project.saveSnapshot" as const,
                  name: `Before MCP batch (${new Date().toLocaleTimeString()})`,
                },
                ...valid,
              ]
            : valid;
          const batchResult = await commandBus.executeBatch(toRun, { source: "mcp" });
          reply(
            requestId,
            batchResult.ok,
            batchResult,
            batchResult.ok ? undefined : "One or more commands in batch failed"
          );
          return;
        }

        reply(requestId, false, null, `Unknown MCP tool action: "${action}"`);
      } catch (err) {
        reply(
          requestId,
          false,
          null,
          err instanceof Error ? err.message : String(err)
        );
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled, commandBus]);
}
