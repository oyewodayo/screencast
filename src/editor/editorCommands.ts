// src/editor/editorCommands.ts
//
// Strongly typed, JSON-serializable Command Bus for Briefcast's Video Editor.
//
// Architectural rule:
//   - Every user action (MenuBar, Toolbar, Inspector, Shortcuts, Drag-and-Drop)
//     AND every programmatic / AI-agent action (Phase B MCP Server & AI Director)
//     executes through this single typed bus.
//   - Commands are plain serializable objects, return structured CommandResult,
//     and record an audit trail so AI Director can show diffs and undo cleanly.

import type { CanvasFormat } from "../utils/canvasFormats";
import type { ScreenStyle } from "../utils/screenStyle";
import type { CaptionPosition, CaptionStylePreset, ClipTransitionIn, TransitionEdge } from "../utils/videoEditTypes";
import type {
  CommandClipEffectPatch,
  EditorCanvasMode,
  EditorPanelId,
  EditorSelection,
} from "./editorTypes";

export type CommandSource = "ui" | "menu" | "shortcut" | "inspector" | "ai" | "mcp" | "system";

export type EditorCommand =
  // --- Transport ---
  | { type: "transport.play" }
  | { type: "transport.pause" }
  | { type: "transport.toggle" }
  | { type: "transport.seek"; outputTime: number; resume?: boolean }
  | { type: "transport.stepFrame"; frames: number }
  | { type: "transport.shuttle"; direction: "reverse" | "stop" | "forward" }
  // --- Selection & Canvas Mode ---
  | { type: "selection.set"; selection: EditorSelection }
  | { type: "selection.clear" }
  | { type: "selection.selectAllClips" }
  | { type: "mode.set"; mode: EditorCanvasMode }
  // --- History ---
  | { type: "edit.undo" }
  | { type: "edit.redo" }
  // --- Clip Actions ---
  | { type: "clip.split"; outputTime?: number }
  | { type: "clip.delete"; clipIds?: string[] }
  | { type: "clip.duplicate"; clipIds?: string[] }
  | { type: "clip.flipHorizontal"; clipId?: string }
  | { type: "clip.insertFromPicker" }
  | { type: "clip.insertPath"; sourcePath: string; atIndex?: number }
  | { type: "clip.reorder"; fromIndex: number; toIndex: number }
  | { type: "clip.updateEffects"; clipIds: string[]; patch: CommandClipEffectPatch }
  | { type: "clip.setTransition"; clipId: string; transition: ClipTransitionIn | null }
  | { type: "clip.cutRanges"; ranges: Array<{ start: number; end: number }>; label?: string }
  | { type: "clip.group"; clipIds: string[]; name?: string }
  | { type: "clip.ungroup"; clipIds?: string[]; groupId?: string }
  | { type: "clip.openContextMenu"; clipId: string; left: number; top: number }
  // --- Overlay & Track Actions ---
  | {
      type: "overlay.addText";
      text: string;
      x?: number;
      y?: number;
      startTime?: number;
      endTime?: number;
      fontSize?: number;
      color?: string;
    }
  | {
      type: "overlay.updateText";
      id: string;
      patch: Record<string, unknown>;
    }
  | { type: "overlay.addScene"; templateId?: string }
  | {
      type: "overlay.createCustomScene";
      spec: {
        name: string;
        startTime?: number;
        background?: { from: string; to: string; angle?: number } | null;
        elements: Array<{
          id?: string;
          kind: "text" | "shape";
          text?: string;
          x: number;
          y: number;
          width: number;
          height: number;
          color?: string;
          fontSize?: number;
          backgroundColor?: string;
          cornerStyle?: "square" | "rounded" | "pill";
          visible?: boolean;
        }>;
        beats?: Array<{ hold: number; revealIds?: string[] }>;
      };
    }
  | { type: "overlay.addAdjustment" }
  | {
      type: "overlay.redactSensitive";
      detectEmails?: boolean;
      detectPhones?: boolean;
      detectSecrets?: boolean;
      detectCards?: boolean;
      customTerms?: string[];
      scope?: "all" | "current";
      clipIds?: string[];
      effect?: "blur" | "cover";
      color?: string;
      strength?: number;
      shape?: "rectangle" | "ellipse";
    }
  | { type: "overlay.deleteSelected" }
  | { type: "overlay.clearBlurs" }
  // --- Project Actions ---
  | { type: "project.setCanvas"; canvas: CanvasFormat | null }
  | { type: "project.setScreenStyle"; style: ScreenStyle | null }
  | { type: "project.setEdgeTransition"; edge: TransitionEdge; transition: ClipTransitionIn | null }
  | { type: "project.saveSnapshot"; name: string }
  | { type: "project.restoreSnapshot"; id: string }
  | { type: "project.export" }
  // --- Project Media Bin ---
  | { type: "bin.addAssets"; paths: string[] }
  | { type: "bin.removeAsset"; id: string }
  | { type: "bin.addToScene"; path: string; sceneId?: string; isCutout?: boolean }
  | { type: "bin.addAsLayer"; path: string; kind?: "image" | "video" | "audio" }
  // --- Timeline Markers ---
  | { type: "marker.add"; time?: number; label?: string; color?: "sky" | "amber" | "emerald" | "rose" }
  | { type: "marker.delete"; id: string }
  // --- Creator Magic Suite (100% Local) ---
  | { type: "magic.energizePacing" }
  | { type: "magic.insertColdOpen" }
  | { type: "magic.addTranscriptCallouts"; maxCount?: number }
  | { type: "magic.detectScreenSteps"; applyChapters?: boolean; addLowerThirds?: boolean }
  | { type: "magic.generateThumbnail"; headline?: string; badgeText?: string }
  | {
      type: "magic.addPromoScene";
      templateId:
        | "promo-chat-prompt"
        | "promo-ui-grid-zoom"
        | "promo-color-flip"
        | "promo-brand-outro"
        | "promo-kinetic-hook"
        | "promo-kinetic-ribbon"
        | "promo-kinetic-contrast"
        | "promo-kinetic-studio"
        | "promo-kinetic-cards"
        | "promo-kinetic-lockup"
        | "full-launch-pack"
        | "kinetic-launch-pack";
      headline?: string;
      tagline?: string;
      keywords?: string[];
    }
  | {
      type: "magic.autoBeatCut";
      everyBeats?: 1 | 2 | 4;
      addMotion?: boolean;
      transitionStyle?: "whip" | "flash" | "fade" | "none";
      trimVideos?: boolean;
      fromBin?: boolean;
    }
  | {
      type: "magic.applyCineticFx";
      motionBlur?: number;
      beatTransition?: "none" | "seam" | "halftone" | "bands" | "coarseCut" | "advancingMatte";
      beatIndex?: number;
      lightSpill?: boolean;
      rackFocus?: boolean;
      tightenPace?: boolean;
      snapToMusic?: boolean;
      audioPulse?: boolean;
      addPreset?: "inline-sentence" | "split-type" | "passing-burst";
    }
  // --- AI Subject Cutout & Flash FX (100% Local) ---
  | {
      type: "fx.subjectCutout";
      presetId?:
        | "white-silhouette-flash"
        | "double-strobe-flash"
        | "neon-aura-cutout"
        | "ghost-echo-split"
        | "comic-sticker-pop"
        | "spotlight-outline"
        | "chromatic-split"
        | "holy-halo-glow";
      mode?: "cut" | "playhead";
      color?: string;
      thickness?: "thin" | "medium" | "bold";
      glow?: "crisp" | "soft" | "intense";
      durationSec?: number;
      clipId?: string;
      includeFlashTransition?: boolean;
      includeCutSound?: boolean;
    }
  // --- Moving-Video MagicMask & Text Behind Subject (100% Local GPU RVM) ---
  | { type: "fx.magicMask"; blurBackground?: boolean }
  | {
      type: "fx.textBehindSubject";
      text?: string;
      color?: string;
      fontSize?: number;
      durationSec?: number;
    }
  // --- Offline Auto-Captions & Styling (100% Local Whisper) ---
  | {
      type: "captions.autoGenerateAndStyle";
      language?: string;
      preset?: CaptionStylePreset;
      position?: CaptionPosition;
      offset?: number;
      size?: number;
      emphasis?: boolean;
      emphasisColor?: string;
      uppercase?: boolean;
      maxWordsPerLine?: number;
    }
  // --- UI Panels / Tools ---
  | { type: "panel.open"; panel: EditorPanelId; payload?: Record<string, unknown> }
  | { type: "panel.close"; panel?: EditorPanelId };

export type EditorCommandType = EditorCommand["type"];

export type EditorCommandOf<T extends EditorCommandType> = Extract<EditorCommand, { type: T }>;

export interface CommandResult<TData = unknown> {
  ok: boolean;
  data?: TData;
  error?: string;
}

export interface CommandExecutionMeta {
  source: CommandSource;
  timestamp: number;
  batchId?: string;
}

export interface CommandAuditEntry {
  id: string;
  command: EditorCommand;
  meta: CommandExecutionMeta;
  result: CommandResult;
}

export type CommandHandler<T extends EditorCommandType = EditorCommandType> = (
  command: EditorCommandOf<T>,
  meta: CommandExecutionMeta
) => CommandResult | Promise<CommandResult> | void | Promise<void>;

export type CommandAuditListener = (entry: CommandAuditEntry) => void;

type AnyCommandHandler = (
  command: EditorCommand,
  meta: CommandExecutionMeta
) => CommandResult | Promise<CommandResult> | void | Promise<void>;

const MAX_AUDIT_ENTRIES = 200;

/**
 * Decoupled, synchronous/async command router.
 * Supports stacked overrides per command type (last registration wins, unregistering
 * restores the previous handler cleanly, so nested overlays or temporary modes can override safely).
 */
export class EditorCommandBus {
  private handlerStacks = new Map<EditorCommandType, AnyCommandHandler[]>();
  private listeners = new Set<CommandAuditListener>();
  private auditLog: CommandAuditEntry[] = [];
  private seq = 0;

  register<T extends EditorCommandType>(
    type: T,
    handler: CommandHandler<T>
  ): () => void {
    const stack = this.handlerStacks.get(type) ?? [];
    const wrapped = handler as unknown as AnyCommandHandler;
    stack.push(wrapped);
    this.handlerStacks.set(type, stack);
    return () => {
      const current = this.handlerStacks.get(type);
      if (!current) return;
      const idx = current.lastIndexOf(wrapped);
      if (idx !== -1) current.splice(idx, 1);
      if (current.length === 0) this.handlerStacks.delete(type);
    };
  }

  registerMany(
    handlers: Partial<{ [K in EditorCommandType]: CommandHandler<K> }>
  ): () => void {
    const cleanups: Array<() => void> = [];
    for (const key of Object.keys(handlers) as EditorCommandType[]) {
      const fn = handlers[key];
      if (fn) {
        cleanups.push(this.register(key, fn as CommandHandler<typeof key>));
      }
    }
    return () => {
      for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]();
    };
  }

  hasHandler(type: EditorCommandType): boolean {
    const stack = this.handlerStacks.get(type);
    return !!stack && stack.length > 0;
  }

  listRegisteredCommands(): EditorCommandType[] {
    return Array.from(this.handlerStacks.keys()).sort();
  }

  async dispatch<TData = unknown>(
    command: EditorCommand,
    source: CommandSource = "ui",
    batchId?: string
  ): Promise<CommandResult<TData>> {
    const meta: CommandExecutionMeta = {
      source,
      timestamp: Date.now(),
      batchId,
    };
    const stack = this.handlerStacks.get(command.type);
    const handler = stack && stack.length > 0 ? stack[stack.length - 1] : undefined;

    if (!handler) {
      const missing: CommandResult<TData> = {
        ok: false,
        error: `No handler registered for editor command "${command.type}"`,
      };
      this.recordAudit(command, meta, missing);
      return missing;
    }

    try {
      const raw = await handler(command as never, meta);
      const result: CommandResult<TData> =
        raw && typeof raw === "object" && "ok" in raw
          ? (raw as CommandResult<TData>)
          : { ok: true };
      this.recordAudit(command, meta, result);
      return result;
    } catch (err) {
      const failed: CommandResult<TData> = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      this.recordAudit(command, meta, failed);
      return failed;
    }
  }

  /**
   * Executes a sequence of commands (used by macros, AI Director plans, and MCP tools).
   * Stops on first failure unless `continueOnError` is true.
   */
  async executeBatch(
    commands: EditorCommand[],
    options?: { source?: CommandSource; continueOnError?: boolean }
  ): Promise<{
    ok: boolean;
    batchId: string;
    results: Array<{ command: EditorCommand; result: CommandResult }>;
  }> {
    const batchId = `batch_${++this.seq}_${Date.now()}`;
    const source = options?.source ?? "ai";
    const results: Array<{ command: EditorCommand; result: CommandResult }> = [];
    let allOk = true;

    for (const command of commands) {
      const result = await this.dispatch(command, source, batchId);
      results.push({ command, result });
      if (!result.ok) {
        allOk = false;
        if (!options?.continueOnError) break;
      }
    }

    return { ok: allOk, batchId, results };
  }

  subscribe(listener: CommandAuditListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getAuditLog(): readonly CommandAuditEntry[] {
    return this.auditLog;
  }

  clearAuditLog(): void {
    this.auditLog = [];
  }

  private recordAudit(
    command: EditorCommand,
    meta: CommandExecutionMeta,
    result: CommandResult
  ): void {
    const entry: CommandAuditEntry = {
      id: `cmd_${++this.seq}`,
      command,
      meta,
      result,
    };
    this.auditLog.push(entry);
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.splice(0, this.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    this.listeners.forEach((listener) => {
      try {
        listener(entry);
      } catch (err) {
        console.error("EditorCommandBus listener error:", err);
      }
    });
  }
}

/**
 * Maps legacy `briefcast:video-tool-trigger` tool strings into typed EditorCommands
 * so every existing caller and shortcut maps cleanly onto the Command Bus.
 */
export function legacyToolToCommand(tool: string): EditorCommand | null {
  switch (tool) {
    case "split":
      return { type: "clip.split" };
    case "delete":
      return { type: "clip.delete" };
    case "duplicate":
      return { type: "clip.duplicate" };
    case "select-all":
      return { type: "selection.selectAllClips" };
    case "flip-horizontal":
      return { type: "clip.flipHorizontal" };
    case "insert-clip":
      return { type: "clip.insertFromPicker" };
    case "add-scene":
      return { type: "overlay.addScene" };
    case "text-overlay":
      return { type: "mode.set", mode: "place-text" };
    case "save":
      return { type: "project.export" };
    case "add-audio":
      return { type: "panel.open", panel: "music" };
    case "effects":
      return { type: "panel.open", panel: "effects" };
    case "captions":
      return { type: "panel.open", panel: "captions" };
    case "transcript":
      return { type: "panel.open", panel: "transcript" };
    case "screen-style":
      return { type: "panel.open", panel: "screen-style" };
    case "elements":
      return { type: "panel.open", panel: "elements" };
    case "split-screen":
      return { type: "panel.open", panel: "split-screen" };
    case "auto-zoom":
      return { type: "panel.open", panel: "auto-zoom" };
    case "silence":
      return { type: "panel.open", panel: "silence" };
    case "view-switch":
      return { type: "panel.open", panel: "view-switch" };
    case "shorts":
      return { type: "panel.open", panel: "shorts" };
    default:
      return null;
  }
}
