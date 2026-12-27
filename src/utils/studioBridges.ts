// utils/studioBridges.ts
//
// Thin cross-studio bridges connecting Design Studio, Whiteboard, and Video Studio so creators can
// move assets seamlessly between all three workspaces in 1 click without coupling their canvases.
import { invoke } from "@tauri-apps/api/core";
import { createDefaultBoardImage, createEmptyBoardDocument } from "./boardTypes";
import { importWhiteboardAsScene, sceneFromWhiteboardMindmap } from "./stage/stageImport";
import { sceneDuration } from "./stage/stageEditing";
import { Clip, createProjectState, VideoEditState } from "./videoEditTypes";
import type { WhiteboardDocument } from "./whiteboardTypes";

export const OPEN_BRIEFCAST_BOARD_EVENT = "briefcast:open-board";
export const SEND_TO_VIDEO_STUDIO_EVENT = "briefcast:send-to-video-studio";
export const ANIMATE_WHITEBOARD_IN_VIDEO_EVENT = "briefcast:animate-whiteboard-in-video";

export interface SendToVideoStudioPayload {
  path: string;
  name: string;
  width?: number;
  height?: number;
}

export interface AnimateWhiteboardInVideoPayload {
  whiteboardId: string;
  name: string;
  doc?: WhiteboardDocument;
  pageId?: string;
}

export function openBriefcastBoard(boardId: string): void {
  window.dispatchEvent(new CustomEvent<{ boardId: string }>(OPEN_BRIEFCAST_BOARD_EVENT, { detail: { boardId } }));
}

export function sendImageToVideoStudio(payload: SendToVideoStudioPayload): void {
  window.dispatchEvent(new CustomEvent<SendToVideoStudioPayload>(SEND_TO_VIDEO_STUDIO_EVENT, { detail: payload }));
}

export function animateWhiteboardInVideoStudio(payload: AnimateWhiteboardInVideoPayload): void {
  window.dispatchEvent(
    new CustomEvent<AnimateWhiteboardInVideoPayload>(ANIMATE_WHITEBOARD_IN_VIDEO_EVENT, { detail: payload })
  );
}

/**
 * Builds a complete Video Studio edit state containing an animated multi-beat Stage Scene
 * generated from a Briefcast Whiteboard / Mind Map, placed inline on the main timeline.
 */
export async function buildAnimatedWhiteboardVideoState(
  input: string | AnimateWhiteboardInVideoPayload,
  frame: { width: number; height: number } = { width: 1920, height: 1080 }
): Promise<VideoEditState> {
  const payload: AnimateWhiteboardInVideoPayload =
    typeof input === "string" ? { whiteboardId: input, name: "Mind Map" } : input;

  const [blankPath, scene] = await Promise.all([
    invoke<string>("get_blank_frame_image", {
      width: Math.max(2, Math.round(frame.width)),
      height: Math.max(2, Math.round(frame.height)),
    }),
    payload.doc
      ? Promise.resolve(
          sceneFromWhiteboardMindmap(payload.doc, {
            width: frame.width,
            startTime: 0,
            pageId: payload.pageId ?? payload.doc.activePageId,
          })
        )
      : importWhiteboardAsScene(payload.whiteboardId, { width: frame.width, startTime: 0 }),
  ]);
  const dur = Math.max(0.5, sceneDuration(scene));
  const base = createProjectState([], { imageDuration: dur, kenBurns: false, transition: null });
  const sceneClip: Clip = {
    id: crypto.randomUUID(),
    sourcePath: blankPath,
    start: 0,
    end: dur,
    muted: true,
    sceneId: scene.id,
  };
  return {
    ...base,
    clips: [sceneClip],
    scenes: [scene],
  };
}

/**
 * Picks a standard Video Editor project frame (16:9, 9:16, or 1:1) that best matches a source
 * Design or Whiteboard export's aspect ratio.
 */
export function resolveVideoFrameForAspect(width?: number, height?: number): { width: number; height: number } {
  if (!width || !height || width <= 0 || height <= 0) return { width: 1920, height: 1080 };
  const ratio = width / height;
  if (ratio < 0.78) return { width: 1080, height: 1920 };
  if (ratio <= 1.2) return { width: 1080, height: 1080 };
  return { width: 1920, height: 1080 };
}

/**
 * Creates a fresh Design Studio board pre-populated with a rasterized image (e.g. a Whiteboard
 * diagram, chart, or equation) cleanly centered on a modern studio backdrop with soft card shadow.
 * Returns the newly created board ID ready to pass to `openBriefcastBoard(id)`.
 */
export async function createDesignFromImagePath(opts: {
  sourcePath: string;
  title: string;
  naturalWidth: number;
  naturalHeight: number;
}): Promise<string> {
  const boardId = crypto.randomUUID();
  const cleanTitle = opts.title.trim() || "Diagram Design";
  const aspect = opts.naturalWidth / Math.max(1, opts.naturalHeight);
  const canvasWidth = aspect < 0.8 ? 1080 : aspect <= 1.15 ? 1080 : 1600;
  const canvasHeight = aspect < 0.8 ? 1920 : aspect <= 1.15 ? 1080 : 900;

  const doc = {
    ...createEmptyBoardDocument(boardId, cleanTitle),
    canvasWidth,
    canvasHeight,
    backgroundMode: "gradient" as const,
    backgroundColor: "#0f172a",
    backgroundGradient: { from: "#0f172a", to: "#1e293b", angleDeg: 135 },
    padding: 24,
  };

  // Create the board directory & initial JSON first so import_board_image has Boards/<id>/assets/.
  await invoke("create_board", { id: boardId, name: doc.name, json: JSON.stringify(doc) });

  const imageId = crypto.randomUUID();
  const assetFileName = await invoke<string>("import_board_image", {
    boardId,
    sourcePath: opts.sourcePath,
    assetId: imageId,
  });

  // Fit diagram cleanly inside the artboard with comfortable studio breathing room.
  const maxW = canvasWidth * 0.84;
  const maxH = canvasHeight * 0.82;
  const fitScale = Math.min(maxW / Math.max(1, opts.naturalWidth), maxH / Math.max(1, opts.naturalHeight), 1);
  const drawW = Math.round(opts.naturalWidth * fitScale);
  const drawH = Math.round(opts.naturalHeight * fitScale);
  const x = Math.round((canvasWidth - drawW) / 2);
  const y = Math.round((canvasHeight - drawH) / 2);

  const placed = {
    ...createDefaultBoardImage(imageId, assetFileName, opts.naturalWidth, opts.naturalHeight, x, y),
    width: drawW,
    height: drawH,
    cornerRadius: 20,
    backgroundColor: "transparent",
    shadow: { blur: 36, offsetX: 0, offsetY: 16, color: "rgba(0,0,0,0.35)" },
  };

  const finalDoc = { ...doc, images: [placed], updatedAt: new Date().toISOString() };
  await invoke("save_board", { id: boardId, json: JSON.stringify(finalDoc) });
  return boardId;
}
