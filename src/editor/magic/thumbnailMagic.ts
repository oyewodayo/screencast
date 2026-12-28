// src/editor/magic/thumbnailMagic.ts
//
// 1-Click "Text-Behind-Person" Thumbnail Generator (Video Editor -> Design Studio).
// Captures the current video frame at 1280x720, runs Briefcast's local ONNX Background Removal
// engine (`remove_image_background`) when installed to extract a transparent foreground cutout,
// and builds an editable layered Design Studio Board:
//   [Background frame (subtle cinematic darken/blur)] -> [Giant Bold Brand Headline] -> [Subject Cutout on Top]
// If background removal isn't downloaded yet, cleanly builds a framed Brand Kit Hero Thumbnail.

import { invoke } from "@tauri-apps/api/core";
import {
  createDefaultBoardImage,
  createDefaultBoardText,
  createEmptyBoardDocument,
  type BoardItem,
} from "../../utils/boardTypes";

export interface MagicThumbnailBrandKit {
  primaryColor?: string;
  accentColor?: string;
  fontFamily?: string;
  channelName?: string;
}

export interface MagicThumbnailResult {
  boardId: string;
  name: string;
  usedCutout: boolean;
}

function dataUrlToBytes(dataUrl: string): number[] {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const binary = atob(b64);
  const out = new Array<number>(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function cleanDefaultHeadline(fileName: string): string {
  const stem = fileName
    .replace(/\.[^/.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b(?:recording|screen|video|merged|clip)\b/gi, "")
    .replace(/\b\d{2,4}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stem.length >= 3) {
    return stem.slice(0, 26).toUpperCase();
  }
  return "MUST WATCH";
}

function computeHeadlineFontSize(text: string): number {
  const len = text.trim().length;
  if (len <= 10) return 164;
  if (len <= 16) return 134;
  if (len <= 24) return 108;
  return 88;
}

export async function generateMagicThumbnailBoard(params: {
  videoElement: HTMLVideoElement;
  fileName: string;
  headline?: string;
  badgeText?: string;
  brandKit?: MagicThumbnailBrandKit;
  onStatus?: (message: string) => void;
}): Promise<MagicThumbnailResult> {
  const { videoElement, fileName, brandKit, onStatus } = params;
  if (!videoElement || videoElement.videoWidth <= 0 || videoElement.videoHeight <= 0) {
    throw new Error("Wait for the video frame to load before generating a thumbnail.");
  }

  onStatus?.("Capturing 1280×720 frame…");

  const canvas = document.createElement("canvas");
  canvas.width = videoElement.videoWidth;
  canvas.height = videoElement.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);

  const frameDataUrl = canvas.toDataURL("image/png");
  const frameBytes = dataUrlToBytes(frameDataUrl);

  // Check if local ONNX background removal engine is ready so we can do Text-Behind-Person!
  let cutoutBytes: number[] | null = null;
  try {
    const status = await invoke<{ state: string }>("background_removal_status");
    if (status?.state === "ready") {
      onStatus?.("Cutting out subject locally for Text-Behind-Person…");
      const cutoutDataUrl = await invoke<string>("remove_image_background", {
        source: frameDataUrl,
      });
      if (cutoutDataUrl && cutoutDataUrl.startsWith("data:image/png;base64,")) {
        cutoutBytes = dataUrlToBytes(cutoutDataUrl);
      }
    }
  } catch (err) {
    // Non-fatal: fall back cleanly to Hero Frame layout if cutout fails on non-person screen frame.
    console.warn("[thumbnailMagic] Cutout fallback:", err);
  }

  onStatus?.("Building layered Design Studio board…");

  let existingBoards: { id: string; name: string }[] = [];
  try {
    existingBoards = await invoke<{ id: string; name: string }[]>("list_boards");
  } catch {}

  const baseName = fileName.replace(/\.[^/.]+$/, "");
  let designName = `Magic Thumbnail (${baseName})`;
  let counter = 1;
  while (existingBoards.some((b) => b.name.toLowerCase() === designName.toLowerCase())) {
    counter++;
    designName = `Magic Thumbnail (${baseName} ${counter})`;
  }

  const primary = brandKit?.primaryColor || "#0f172a";
  const accent = brandKit?.accentColor || "#38bdf8";
  const fontFamily = brandKit?.fontFamily || "Impact, system-ui, sans-serif";
  const headlineText = (params.headline?.trim() || cleanDefaultHeadline(fileName)).slice(0, 40);
  const badgeText = params.badgeText?.trim() || brandKit?.channelName?.trim() || "";

  const id = crypto.randomUUID();
  const doc = {
    ...createEmptyBoardDocument(id, designName),
    canvasWidth: 1280,
    canvasHeight: 720,
    backgroundMode: "gradient" as const,
    backgroundColor: primary,
    backgroundGradient: { from: primary, to: "#1e1b4b", angleDeg: 135 },
    padding: 0,
  };
  await invoke("create_board", { id, name: doc.name, json: JSON.stringify(doc) });

  const fullAssetName = await invoke<string>("save_board_image_bytes", {
    boardId: id,
    assetId: crypto.randomUUID(),
    bytes: frameBytes,
    ext: "png",
  });

  const items: BoardItem[] = [];

  if (cutoutBytes) {
    // TEXT-BEHIND-PERSON STACK:
    // 1) Full frame backdrop (slightly darkened + subtle depth blur so text & subject pop)
    // 2) Giant bold Brand Kit headline behind the subject
    // 3) Subject PNG cutout aligned pixel-for-pixel on top
    const cutoutAssetName = await invoke<string>("save_board_image_bytes", {
      boardId: id,
      assetId: crypto.randomUUID(),
      bytes: cutoutBytes,
      ext: "png",
    });

    const coverScale = Math.max(doc.canvasWidth / canvas.width, doc.canvasHeight / canvas.height);
    const drawW = Math.round(canvas.width * coverScale);
    const drawH = Math.round(canvas.height * coverScale);
    const drawX = Math.round((doc.canvasWidth - drawW) / 2);
    const drawY = Math.round((doc.canvasHeight - drawH) / 2);

    const bgImage = createDefaultBoardImage(
      crypto.randomUUID(),
      fullAssetName,
      canvas.width,
      canvas.height,
      drawX,
      drawY
    );
    bgImage.width = drawW;
    bgImage.height = drawH;
    bgImage.backgroundColor = "transparent";
    bgImage.adjustments = { brightness: 82, contrast: 112, saturation: 108, blur: 4 };
    items.push(bgImage);

    const titleLayer = createDefaultBoardText(crypto.randomUUID(), 60, 56);
    titleLayer.text = headlineText;
    titleLayer.width = 1160;
    titleLayer.height = 240;
    titleLayer.fontFamily = fontFamily;
    titleLayer.fontSize = computeHeadlineFontSize(headlineText);
    titleLayer.fontWeight = "bold";
    titleLayer.textAlign = "center";
    titleLayer.textTransform = "uppercase";
    titleLayer.letterSpacing = 3;
    titleLayer.color = "#ffffff";
    titleLayer.strokeColor = "#09090b";
    titleLayer.strokeWidth = 6;
    titleLayer.shadow = { blur: 28, offsetX: 0, offsetY: 12, color: "rgba(0,0,0,0.65)" };
    items.push(titleLayer);

    const fgImage = createDefaultBoardImage(
      crypto.randomUUID(),
      cutoutAssetName,
      canvas.width,
      canvas.height,
      drawX,
      drawY
    );
    fgImage.width = drawW;
    fgImage.height = drawH;
    fgImage.backgroundColor = "transparent";
    fgImage.shadow = { blur: 24, offsetX: 0, offsetY: 10, color: "rgba(0,0,0,0.45)" };
    items.push(fgImage);
  } else {
    // HERO FRAME STACK (clean fallback when local BG removal isn't downloaded yet)
    const maxW = 1040;
    const maxH = 520;
    const scale = Math.min(maxW / canvas.width, maxH / canvas.height);
    const fitW = Math.round(canvas.width * scale);
    const fitH = Math.round(canvas.height * scale);
    const frameImg = createDefaultBoardImage(
      crypto.randomUUID(),
      fullAssetName,
      canvas.width,
      canvas.height,
      Math.round((doc.canvasWidth - fitW) / 2),
      152
    );
    frameImg.width = fitW;
    frameImg.height = fitH;
    frameImg.borderWidth = 3;
    frameImg.borderColor = accent;
    frameImg.cornerRadius = 22;
    frameImg.backgroundColor = "transparent";
    frameImg.shadow = { blur: 40, offsetX: 0, offsetY: 18, color: "rgba(0,0,0,0.52)" };
    items.push(frameImg);

    const titleLayer = createDefaultBoardText(crypto.randomUUID(), 64, 34);
    titleLayer.text = headlineText;
    titleLayer.width = 1152;
    titleLayer.height = 110;
    titleLayer.fontFamily = fontFamily;
    titleLayer.fontSize = Math.min(82, computeHeadlineFontSize(headlineText));
    titleLayer.fontWeight = "bold";
    titleLayer.textAlign = "center";
    titleLayer.textTransform = "uppercase";
    titleLayer.letterSpacing = 2;
    titleLayer.color = "#ffffff";
    titleLayer.shadow = { blur: 20, offsetX: 0, offsetY: 8, color: "rgba(0,0,0,0.55)" };
    items.push(titleLayer);
  }

  if (badgeText) {
    const badge = createDefaultBoardText(crypto.randomUUID(), 52, 622);
    badge.text = badgeText.toUpperCase();
    badge.width = Math.min(420, Math.max(180, badgeText.length * 18 + 44));
    badge.height = 54;
    badge.fontFamily = "system-ui, sans-serif";
    badge.fontSize = 24;
    badge.fontWeight = "bold";
    badge.textAlign = "center";
    badge.color = "#09090b";
    badge.backgroundColor = accent;
    badge.cornerRadius = 28;
    badge.padding = 12;
    items.push(badge);
  }

  doc.images = items;
  await invoke("save_board", { id, json: JSON.stringify(doc) });

  return {
    boardId: id,
    name: doc.name,
    usedCutout: Boolean(cutoutBytes),
  };
}
