// src/editor/ai/useEditorMcpBridge.ts
//
// Bridges incoming Rust `editor-mcp-request` events from the local loopback MCP server
// directly into the live EditorCommandBus, buildEditorSnapshot(), frame vision capture,
// and MCP resource reads, replying via `editor_mcp_reply`.

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { EditorCommandBus } from "../editorCommands";
import type { EditorProjectSnapshot } from "../editorTypes";
import { validateEditorCommand, validateEditorCommandBatch } from "./aiCommandValidator";
import { isImageClipPath } from "../../utils/videoEditTypes";
import { resolveSubjectCutoutTarget } from "../../utils/subjectCutoutFx";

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

/** Downscales a PNG/image data URL to a compact JPEG (maxEdge px) for fast LLM vision calls. */
async function imagePathToCompactJpeg(
  filePath: string,
  maxEdge: number
): Promise<{ imageBase64: string; width: number; height: number }> {
  const dataUrl = await invoke<string>("read_image_data_url", { path: filePath });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Failed to decode captured video frame"));
    el.src = dataUrl;
  });
  const natW = Math.max(1, img.naturalWidth);
  const natH = Math.max(1, img.naturalHeight);
  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const width = Math.max(2, Math.round(natW * scale));
  const height = Math.max(2, Math.round(natH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");
  ctx.drawImage(img, 0, 0, width, height);
  const jpegUrl = canvas.toDataURL("image/jpeg", 0.82);
  const imageBase64 = jpegUrl.replace(/^data:image\/jpeg;base64,/, "");
  return { imageBase64, width, height };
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

        if (action === "briefcast_read_resource") {
          const uri = typeof args?.uri === "string" ? args.uri : "";
          const snap = getSnapshotRef.current();
          if (uri === "briefcast://project/snapshot") {
            reply(requestId, true, {
              mimeType: "application/json",
              text: JSON.stringify(snap, null, 2),
            });
            return;
          }
          if (uri === "briefcast://project/transcript") {
            const text = snap.transcriptSnippet?.trim()
              ? snap.transcriptSnippet
              : "No Whisper transcript has been generated for this video yet.";
            reply(requestId, true, { mimeType: "text/plain", text });
            return;
          }
          if (uri === "briefcast://project/commands") {
            reply(requestId, true, {
              mimeType: "application/json",
              text: JSON.stringify({ commands: commandBus.listRegisteredCommands() }, null, 2),
            });
            return;
          }
          reply(requestId, false, null, `Unknown resource URI: "${uri}"`);
          return;
        }

        if (action === "briefcast_capture_frame") {
          const snap = getSnapshotRef.current();
          if (snap.clips.length === 0) {
            reply(requestId, false, null, "No clips on the open timeline to capture a frame from.");
            return;
          }
          const reqTime =
            typeof args?.outputTime === "number" && Number.isFinite(args.outputTime)
              ? Math.max(0, args.outputTime)
              : snap.playheadTime;
          const maxEdge =
            typeof args?.maxEdge === "number" && Number.isFinite(args.maxEdge)
              ? Math.max(240, Math.min(1280, Math.round(args.maxEdge)))
              : 960;

          const clipLike = snap.clips.map((c) => ({
            id: c.id,
            sourcePath: c.sourcePath,
            start: c.sourceStart,
            end: c.sourceEnd,
            speed: c.speed,
          }));
          const target = resolveSubjectCutoutTarget(clipLike, "playhead", reqTime);
          if (!target) {
            reply(requestId, false, null, "Could not resolve a clip at that timestamp.");
            return;
          }

          const framePath = isImageClipPath(target.clip.sourcePath)
            ? target.clip.sourcePath
            : await invoke<string>("extract_frame_still", {
                sourcePath: target.clip.sourcePath,
                time: target.sourceTime,
              });
          const jpeg = await imagePathToCompactJpeg(framePath, maxEdge);
          reply(requestId, true, {
            ...jpeg,
            mimeType: "image/jpeg",
            outputTime: Number(target.anchorOutputTime.toFixed(3)),
            sourceTime: Number(target.sourceTime.toFixed(3)),
            clipId: target.clip.id,
            clipIndex: target.clipIndex,
          });
          return;
        }

        if (action === "briefcast_apply_subject_cutout_fx") {
          const cmd = {
            type: "fx.subjectCutout" as const,
            presetId: typeof args?.presetId === "string" ? args.presetId : "white-silhouette-flash",
            mode: args?.mode === "playhead" ? "playhead" : "cut",
            color: typeof args?.color === "string" ? args.color : undefined,
            thickness: typeof args?.thickness === "string" ? args.thickness : undefined,
            glow: typeof args?.glow === "string" ? args.glow : undefined,
            durationSec: typeof args?.durationSec === "number" ? args.durationSec : undefined,
            clipId: typeof args?.clipId === "string" ? args.clipId : undefined,
            includeFlashTransition:
              typeof args?.includeFlashTransition === "boolean" ? args.includeFlashTransition : undefined,
            includeCutSound:
              typeof args?.includeCutSound === "boolean" ? args.includeCutSound : undefined,
          };
          const validated = validateEditorCommand(cmd);
          if (!validated.ok) {
            reply(requestId, false, null, validated.error);
            return;
          }
          const result = await commandBus.dispatch(validated.command, "mcp");
          reply(requestId, result.ok, result.data ?? { ok: result.ok }, result.error);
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
