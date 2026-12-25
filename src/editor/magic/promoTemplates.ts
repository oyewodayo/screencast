// src/editor/magic/promoTemplates.ts
//
// Studio-grade Shopify-Shell-inspired SaaS & Creator Launch Promo Stage Templates.
// Every template:
//   - Uses radial studio lighting (glow + subtle vignette + film grain) and refined editorial jewel palettes
//   - Auto-wires to Brand Kit (name, tagline, website, logo) and Project Media Bin (screenshots + cutouts)
//   - Keeps every text pill single-line, balanced, and 100% editable (both on-canvas and in Right Inspector)
//   - Adapts cleanly to 16:9 (1920x1080), 1:1 (1080x1080), and 9:16 (607.5x1080) canvases
//   - Compiles natively through StageEngine (100% preview == FFmpeg export parity)

import type { BrandKit } from "../../utils/brandKit";
import type { ProjectAsset } from "../../utils/videoEditTypes";
import {
  STAGE_HEIGHT,
  defaultStageProps,
  type StageBackground,
  type StageBeat,
  type StageElement,
  type StageProps,
  type StageScene,
} from "../../utils/stage/stageTypes";

const uid = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `promo_${Math.random().toString(36).slice(2, 10)}`;

export interface PromoTemplateBuildInput {
  width: number;
  startTime: number;
  id?: string;
  brand?: Partial<BrandKit>;
  assets?: ProjectAsset[];
  keywords?: string[];
  headline?: string;
  tagline?: string;
  beatHoldSec?: number;
}

export type PromoTemplateId =
  | "promo-chat-prompt"
  | "promo-ui-grid-zoom"
  | "promo-color-flip"
  | "promo-brand-outro"
  | "promo-kinetic-hook"
  | "promo-kinetic-contrast"
  | "promo-kinetic-cards"
  | "promo-kinetic-lockup";

export interface PromoTemplateMeta {
  id: PromoTemplateId;
  name: string;
  badge: string;
  description: string;
  previewFrom: string;
  previewTo: string;
  accent: string;
  beatCount: number;
  build: (input: PromoTemplateBuildInput) => StageScene;
}

// Rich studio cobalt default (deep electric cobalt, never flat washed-out royal blue).
const STUDIO_COBALT_FROM = "#1428FF";
const STUDIO_COBALT_TO = "#07119E";

function studioCobaltBg(primaryOverride?: string): StageBackground {
  // Ignore the generic default blue #2563EB so users who haven't customized Brand Kit still get
  // the deep editorial electric-cobalt studio look instead of flat Tailwind blue-600.
  const custom =
    primaryOverride &&
    primaryOverride.trim().toLowerCase() !== "#2563eb" &&
    /^#[0-9a-f]{6}$/i.test(primaryOverride.trim())
      ? primaryOverride.trim()
      : null;

  return {
    kind: "gradient",
    from: custom ?? STUDIO_COBALT_FROM,
    to: custom ? "#090d24" : STUDIO_COBALT_TO,
    radial: true,
    glow: 0.28,
    vignette: 0.24,
    grain: 0.05,
  };
}

function splitBinImages(assets: ProjectAsset[] = []): {
  screens: ProjectAsset[];
  cutouts: ProjectAsset[];
} {
  const images = assets.filter((a) => a.kind === "image");
  const cutouts = images.filter((a) => Boolean(a.derivedFrom) || /cutout/i.test(a.name));
  const screens = images.filter((a) => !cutouts.includes(a));
  return { screens, cutouts };
}

function labelFromFilename(name: string, fallback: string): string {
  const stem = name
    .replace(/\.[^/.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b(?:screencapture|screenshot|image|img|briefs|withbriefs|com|untitled|design)\b/gi, "")
    .replace(/\b\d{4,}\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (stem.length >= 2) return stem.slice(0, 14).toLowerCase();
  return fallback;
}

// -----------------------------------------------------------------------------------------------
// 1. AI Chat Prompt Reveal (4 beats: 3-ring geometric mark + crisp single-line pills + input bar)
// -----------------------------------------------------------------------------------------------
function buildChatPromptReveal(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const square = w >= 900 && w < 1400;
  const brandName = input.brand?.name?.trim() || "Briefs";

  const colW = narrow ? Math.round(w * 0.86) : square ? 780 : 960;
  const leftX = Math.round((w - colW) / 2);
  const pillH = narrow ? 66 : 74;
  const gap = 24;
  const startY = Math.round(STAGE_HEIGHT * 0.22);

  // Layered 3-ring concentric geometric emblem (Shopify Shell style)
  const markSize = narrow ? 64 : 74;
  const markX = narrow ? leftX : Math.max(36, leftX - markSize - 26);
  const markY = narrow ? startY - markSize - 22 : startY;

  const markBg: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Mark Outer Circle",
    shape: { radius: 999, stroke: { color: "rgba(255,255,255,0.92)", width: 3.5 } },
    enter: { dx: 0, dy: 0, scale: 0.45, blur: 6 },
    props: defaultStageProps({
      x: markX,
      y: markY,
      width: markSize,
      height: markSize,
      color: "rgba(255,255,255,0.12)",
    }),
  };
  const markMid: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Mark Middle Ring",
    shape: { radius: 999, stroke: { color: "rgba(255,255,255,0.85)", width: 3 } },
    enter: { dx: 0, dy: 6, scale: 0.5, blur: 4 },
    props: defaultStageProps({
      x: markX + Math.round(markSize * 0.16),
      y: markY + Math.round(markSize * 0.24),
      width: Math.round(markSize * 0.68),
      height: Math.round(markSize * 0.68),
      color: "transparent",
    }),
  };
  const markInner: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Mark Inner Dot",
    shape: { radius: 999 },
    enter: { dx: 0, dy: 10, scale: 0.4, blur: 2 },
    props: defaultStageProps({
      x: markX + Math.round(markSize * 0.34),
      y: markY + Math.round(markSize * 0.54),
      width: Math.round(markSize * 0.32),
      height: Math.round(markSize * 0.32),
      color: "#ffffff",
    }),
  };

  // Crisp single-line pills (width generously sized so text NEVER wraps onto 2 awkward lines!)
  const messages: Array<{
    text: string;
    right: boolean;
    bg: string;
    color: string;
    widthFrac: number;
    bold?: boolean;
  }> = [
    {
      text: "What are you building?",
      right: false,
      bg: "rgba(255,255,255,0.12)",
      color: "#ffffff",
      widthFrac: narrow ? 0.84 : 0.56,
    },
    {
      text: `A launch campaign in ${brandName}`,
      right: true,
      bg: "rgba(255,255,255,0.24)",
      color: "#ffffff",
      widthFrac: narrow ? 0.88 : 0.68,
    },
    {
      text: "Auto-personalize for every segment?",
      right: false,
      bg: "rgba(255,255,255,0.14)",
      color: "rgba(255,255,255,0.92)",
      widthFrac: narrow ? 0.92 : 0.72,
    },
    {
      text: "Yes — schedule for Friday 9 AM",
      right: true,
      bg: "#ffffff",
      color: "#0b18c4",
      widthFrac: narrow ? 0.86 : 0.64,
      bold: true,
    },
  ];

  const bubbleEls: StageElement[] = messages.map((m, idx) => {
    const bw = Math.round(colW * m.widthFrac);
    const bx = m.right ? leftX + (colW - bw) : leftX;
    const by = startY + idx * (pillH + gap);
    return {
      id: uid(),
      kind: "text",
      name: `Chat Bubble ${idx + 1}`,
      textLook: {
        fontFamily: m.bold ? "inter-bold" : "inter-semibold",
        fontSize: narrow ? 23 : 30,
        textAlign: "center",
        backgroundColor: m.bg,
        cornerStyle: "pill",
        paddingX: 30,
        paddingY: 16,
      },
      shape: {
        radius: 999,
        shadow: m.bold
          ? { color: "rgba(0,0,0,0.28)", blur: 28, x: 0, y: 10 }
          : { color: "rgba(0,0,0,0.14)", blur: 18, x: 0, y: 6 },
      },
      enter: { dx: m.right ? 32 : -32, dy: 16, scale: 0.94, blur: 6 },
      props: defaultStageProps({
        x: bx,
        y: by,
        width: bw,
        height: pillH,
        text: m.text,
        color: m.color,
        visible: idx === 0,
      }),
    };
  });

  // Sleek translucent bottom prompt input bar ("Ask anything..." + send button)
  const inputY = startY + 4 * (pillH + gap) + 26;
  const inputBar: StageElement = {
    id: uid(),
    kind: "text",
    name: "Prompt Input Bar",
    textLook: {
      fontFamily: "inter",
      fontSize: narrow ? 22 : 26,
      textAlign: "left",
      backgroundColor: "rgba(255,255,255,0.10)",
      cornerStyle: "pill",
      paddingX: 30,
      paddingY: 18,
    },
    shape: { radius: 999, stroke: { color: "rgba(255,255,255,0.28)", width: 2 } },
    enter: { dx: 0, dy: 28, scale: 0.96, blur: 6 },
    props: defaultStageProps({
      x: leftX,
      y: inputY,
      width: colW,
      height: 70,
      text: "Ask anything…",
      color: "rgba(255,255,255,0.52)",
      visible: false,
    }),
  };

  const sendDot: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Send Button",
    shape: { radius: 999 },
    enter: { dx: 0, dy: 28, scale: 0.6, blur: 4 },
    props: defaultStageProps({
      x: leftX + colW - 58,
      y: inputY + 12,
      width: 46,
      height: 46,
      color: "rgba(255,255,255,0.88)",
      visible: false,
    }),
  };

  const beats: StageBeat[] = [
    {
      id: uid(),
      hold: 1.0,
      sound: "pop",
      camera: { zoom: 1.04, panX: 0, panY: -40, tilt: 0 },
      changes: {},
    },
    {
      id: uid(),
      hold: 1.0,
      sound: "click",
      camera: { zoom: 1.03, panX: 0, panY: -15, tilt: 0 },
      changes: { [bubbleEls[1].id]: { visible: true } },
    },
    {
      id: uid(),
      hold: 1.05,
      sound: "click",
      camera: { zoom: 1.02, panX: 0, panY: 8, tilt: 0 },
      changes: {
        [bubbleEls[2].id]: { visible: true },
        [inputBar.id]: { visible: true },
        [sendDot.id]: { visible: true },
      },
    },
    {
      id: uid(),
      hold: 1.45,
      sound: "pop",
      camera: { zoom: 1.0, panX: 0, panY: 22, tilt: 0 },
      changes: { [bubbleEls[3].id]: { visible: true } },
    },
  ];

  return {
    id: input.id ?? uid(),
    name: "Promo · AI Chat Prompt",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: studioCobaltBg(input.brand?.primaryColor),
    elements: [markBg, markMid, markInner, ...bubbleEls, inputBar, sendDot],
    beats,
    spring: "smooth",
    stagger: 0.05,
    beatSound: "click",
  };
}

// -----------------------------------------------------------------------------------------------
// 2. 6-Card UI Grid Zoom-Out ("Built for growing" — smooth virtual-camera pullback into 2x3 grid)
// -----------------------------------------------------------------------------------------------
function buildUiGridZoomOut(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const headlineText = input.headline?.trim() || "Built for growing";
  const { screens } = splitBinImages(input.assets);

  const cols = narrow ? 2 : 3;
  const rows = narrow ? 3 : 2;
  const padX = narrow ? 34 : 76;
  const gap = narrow ? 22 : 30;
  const topSpace = narrow ? 190 : 214;
  const gridW = w - padX * 2;
  const gridH = STAGE_HEIGHT - topSpace - 68;
  const cardW = Math.round((gridW - gap * (cols - 1)) / cols);
  const cardH = Math.round((gridH - gap * (rows - 1)) / rows);

  const elements: StageElement[] = [];

  const headline: StageElement = {
    id: uid(),
    kind: "text",
    name: "Hero Headline",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 56 : 88,
      textAlign: "center",
      lineHeight: 1.05,
      letterSpacing: -0.02,
    },
    textReveal: { by: "word", style: "rise", stagger: 0.06 },
    enter: { dx: 0, dy: -28, scale: 0.96, blur: 8 },
    props: defaultStageProps({
      x: padX,
      y: narrow ? 62 : 70,
      width: gridW,
      height: 112,
      text: headlineText,
      color: "#ffffff",
      visible: false,
    }),
  };

  const cardPlaceholders = [
    "Contacts & CRM",
    "AI Composer",
    "Smart Segments",
    "Automations",
    "Live Analytics",
    "Creator Bio",
  ];

  let focusCardCenterX = w / 2;
  let focusCardCenterY = STAGE_HEIGHT / 2;

  for (let i = 0; i < 6; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cx = padX + col * (cardW + gap);
    const cy = topSpace + row * (cardH + gap);

    if (i === 1) {
      focusCardCenterX = cx + cardW / 2;
      focusCardCenterY = cy + cardH / 2;
    }

    const asset = screens.length > 0 ? screens[i % screens.length] : null;
    if (asset) {
      elements.push({
        id: uid(),
        kind: "image",
        name: `UI Screen ${i + 1}`,
        image: { src: asset.path, fit: "cover" },
        shape: {
          radius: 24,
          stroke: { color: "rgba(255,255,255,0.28)", width: 2 },
          shadow: { color: "rgba(2,6,23,0.42)", blur: 42, x: 0, y: 18 },
        },
        props: defaultStageProps({
          x: cx,
          y: cy,
          width: cardW,
          height: cardH,
          visible: true,
        }),
      });
    } else {
      elements.push({
        id: uid(),
        kind: "shape",
        name: `UI Card ${i + 1}`,
        shape: {
          radius: 24,
          stroke: { color: "rgba(255,255,255,0.22)", width: 1.5 },
          shadow: { color: "rgba(2,6,23,0.38)", blur: 36, x: 0, y: 16 },
        },
        props: defaultStageProps({
          x: cx,
          y: cy,
          width: cardW,
          height: cardH,
          color: "#f8fafc",
          visible: true,
        }),
      });
      elements.push({
        id: uid(),
        kind: "text",
        name: `Card Label ${i + 1}`,
        textLook: {
          fontFamily: "inter-bold",
          fontSize: narrow ? 22 : 28,
          textAlign: "center",
        },
        props: defaultStageProps({
          x: cx + 20,
          y: Math.round(cy + cardH / 2 - 20),
          width: cardW - 40,
          height: 44,
          text: cardPlaceholders[i],
          color: "#0f172a",
          visible: true,
        }),
      });
    }
  }

  elements.push(headline);

  const beats: StageBeat[] = [
    {
      id: uid(),
      hold: 1.4,
      sound: "whoosh",
      camera: {
        zoom: narrow ? 1.9 : 2.3,
        panX: Math.round(focusCardCenterX - w / 2),
        panY: Math.round(focusCardCenterY - STAGE_HEIGHT / 2),
        tilt: 0,
      },
      changes: {},
    },
    {
      id: uid(),
      hold: 2.6,
      sound: "pop",
      camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 },
      changes: {
        [headline.id]: { visible: true },
      },
    },
  ];

  return {
    id: input.id ?? uid(),
    name: "Promo · 6-Card UI Grid Zoom-Out",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: studioCobaltBg(input.brand?.primaryColor),
    elements,
    beats,
    spring: "smooth",
    stagger: 0.04,
    beatSound: "whoosh",
  };
}

// -----------------------------------------------------------------------------------------------
// 3. Color-Flip Feature Showcase (6 refined editorial studio jewel tones + smooth word carousel)
// -----------------------------------------------------------------------------------------------
const EDITORIAL_JEWEL_PALETTE = [
  "#1125F5", // Electric Cobalt
  "#5B21B6", // Deep Studio Iris
  "#9F1239", // Editorial Crimson
  "#9A6B16", // Warm Ochre Gold
  "#166534", // Deep Forest Emerald
  "#9D174D", // Studio Berry Magenta
];

const DEFAULT_KEYWORDS = [
  "contacts",
  "segments",
  "ai drafts",
  "sequences",
  "imports",
  "anything",
];

function buildColorFlipCarousel(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const { screens, cutouts } = splitBinImages(input.assets);
  const hold = Math.max(0.75, Math.min(3.5, input.beatHoldSec ?? 1.45));

  const words =
    input.keywords && input.keywords.length >= 6
      ? input.keywords.slice(0, 6)
      : DEFAULT_KEYWORDS.map((fallback, idx) =>
          screens[idx] ? labelFromFilename(screens[idx].name, fallback) : fallback
        );

  // Full-stage backdrop shape whose color glides cleanly across all 6 editorial jewel tones!
  const backdrop: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Color-Flip Backdrop",
    shape: {
      gradient: { to: "rgba(2,6,23,0.42)", angle: 165, type: "linear" },
    },
    props: defaultStageProps({
      x: 0,
      y: 0,
      width: w,
      height: STAGE_HEIGHT,
      color: EDITORIAL_JEWEL_PALETTE[0],
    }),
  };

  // Smooth horizontal keyword carousel along the top
  const slotPitch = narrow ? 370 : 520;
  const wordW = narrow ? 350 : 480;
  const wordY = narrow ? 104 : 96;
  const wordEls: StageElement[] = words.map((word, idx) => ({
    id: uid(),
    kind: "text",
    name: `Keyword · ${word}`,
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 48 : 74,
      textAlign: "center",
      letterSpacing: -0.02,
    },
    props: defaultStageProps({
      x: Math.round(w / 2 - wordW / 2 + idx * slotPitch),
      y: wordY,
      width: wordW,
      height: 94,
      text: word,
      color: "#ffffff",
      opacity: idx === 0 ? 1 : 0.28,
    }),
  }));

  // Floating white app window bezel behind the screenshot for crisp Shopify-Shell depth
  const cardW = narrow ? Math.round(w * 0.88) : Math.min(1220, Math.round(w * 0.78));
  const cardH = narrow ? Math.round(cardW * 0.72) : Math.min(690, Math.round(cardW * 0.56));
  const cardX = Math.round((w - cardW) / 2);
  const cardY = narrow ? Math.round((STAGE_HEIGHT - cardH) / 2 + 36) : Math.round(wordY + 128);

  const cardFrame: StageElement | null =
    screens.length > 0
      ? {
          id: uid(),
          kind: "shape",
          name: "App Window Frame",
          shape: {
            radius: 30,
            stroke: { color: "rgba(255,255,255,0.35)", width: 2 },
            shadow: { color: "rgba(2,6,23,0.46)", blur: 58, x: 0, y: 24 },
          },
          props: defaultStageProps({
            x: cardX - 6,
            y: cardY - 6,
            width: cardW + 12,
            height: cardH + 12,
            color: "#ffffff",
            visible: true,
          }),
        }
      : null;

  const cardEls: StageElement[] = words.map((word, idx) => {
    const asset = screens.length > 0 ? screens[idx % screens.length] : null;
    if (asset) {
      return {
        id: uid(),
        kind: "image",
        name: `Feature Screen ${idx + 1}`,
        image: { src: asset.path, fit: "cover" },
        shape: { radius: 24 },
        enter: { dx: 36, dy: 0, scale: 0.98, blur: 4 },
        exit: { dx: -36, dy: 0, scale: 0.98, blur: 4 },
        props: defaultStageProps({
          x: cardX,
          y: cardY,
          width: cardW,
          height: cardH,
          visible: idx === 0,
        }),
      };
    }
    return {
      id: uid(),
      kind: "text",
      name: `Feature Card ${idx + 1}`,
      textLook: {
        fontFamily: "inter-bold",
        fontSize: narrow ? 32 : 44,
        textAlign: "center",
        verticalAlign: "middle",
        backgroundColor: "#f8fafc",
        cornerStyle: "rounded",
        cornerRadius: 28,
        boxShadow: { color: "rgba(2,6,23,0.42)", blur: 48, y: 20 },
        paddingX: 44,
        paddingY: 40,
      },
      enter: { dx: 36, dy: 0, scale: 0.98, blur: 4 },
      exit: { dx: -36, dy: 0, scale: 0.98, blur: 4 },
      props: defaultStageProps({
        x: cardX,
        y: cardY,
        width: cardW,
        height: cardH,
        text: `${word.toUpperCase()}\nSelect scene to swap screenshot from Project Bin`,
        color: "#0f172a",
        visible: idx === 0,
      }),
    };
  });

  // Pop-out transparent Cutouts from Project Bin overlapping lower-right corner
  const cutoutW = narrow ? Math.round(w * 0.44) : Math.round(cardW * 0.35);
  const cutoutH = Math.round(cutoutW * 1.15);
  const cutoutX = Math.round(cardX + cardW - cutoutW * 0.82);
  const cutoutY = Math.round(cardY + cardH - cutoutH * 0.86);

  const cutoutEls: StageElement[] =
    cutouts.length > 0
      ? words.map((_, idx) => {
          const cut = cutouts[idx % cutouts.length];
          return {
            id: uid(),
            kind: "image",
            name: `Cutout ${idx + 1}`,
            image: { src: cut.path, fit: "contain" },
            shape: { shadow: { color: "rgba(2,6,23,0.48)", blur: 36, x: 0, y: 16 } },
            enter: { dx: 0, dy: 72, scale: 0.92, blur: 4 },
            exit: { dx: 0, dy: 52, scale: 0.94, blur: 4 },
            props: defaultStageProps({
              x: cutoutX,
              y: cutoutY,
              width: cutoutW,
              height: cutoutH,
              visible: idx === 0,
            }),
          };
        })
      : [];

  const beats: StageBeat[] = words.map((_, beatIdx) => {
    const changes: Record<string, Partial<StageProps>> = {
      [backdrop.id]: { color: EDITORIAL_JEWEL_PALETTE[beatIdx % EDITORIAL_JEWEL_PALETTE.length] },
    };

    wordEls.forEach((el, wordIdx) => {
      changes[el.id] = {
        x: Math.round(w / 2 - wordW / 2 + (wordIdx - beatIdx) * slotPitch),
        opacity: wordIdx === beatIdx ? 1 : 0.28,
      };
    });

    cardEls.forEach((el, cardIdx) => {
      changes[el.id] = { visible: cardIdx === beatIdx };
    });

    cutoutEls.forEach((el, cutIdx) => {
      changes[el.id] = { visible: cutIdx === beatIdx };
    });

    return {
      id: uid(),
      hold,
      sound: beatIdx === 0 ? "whoosh" : "pop",
      camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 },
      changes: beatIdx === 0 ? {} : changes,
    };
  });

  return {
    id: input.id ?? uid(),
    name: "Promo · Color-Flip Showcase",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: { kind: "color", color: EDITORIAL_JEWEL_PALETTE[0] },
    elements: [backdrop, ...wordEls, ...(cardFrame ? [cardFrame] : []), ...cardEls, ...cutoutEls],
    beats,
    spring: "smooth",
    stagger: 0.02,
    beatSound: "pop",
  };
}

// -----------------------------------------------------------------------------------------------
// 4. Kinetic Brand Lockup Outro (3 beats: bold word-reveal tagline -> 3-ring badge -> brand URL!)
// -----------------------------------------------------------------------------------------------
function buildBrandLockupOutro(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = input.brand?.name?.trim() || "Briefs";
  const website = input.brand?.website?.trim() || "withbriefs.com";
  const taglineText =
    input.tagline?.trim() || input.brand?.tagline?.trim() || "Software shaped\nby your ideas";

  const padX = narrow ? 48 : 160;
  const contentW = w - padX * 2;

  const tagline: StageElement = {
    id: uid(),
    kind: "text",
    name: "Closing Tagline",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 58 : 92,
      textAlign: "center",
      lineHeight: 1.1,
      letterSpacing: -0.025,
    },
    textReveal: { by: "word", style: "rise", stagger: 0.07 },
    exit: { dx: 0, dy: -22, scale: 0.94, blur: 8 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.38),
      width: contentW,
      height: 220,
      text: taglineText,
      color: "#ffffff",
      visible: true,
    }),
  };

  const badgeSize = narrow ? 184 : 216;
  const badgeX = Math.round((w - badgeSize) / 2);
  const badgeY = Math.round(STAGE_HEIGHT * 0.31);

  const badgeTile: StageElement = {
    id: uid(),
    kind: "shape",
    name: "App Badge Tile",
    shape: {
      radius: 48,
      shadow: { color: "rgba(2,6,23,0.44)", blur: 48, x: 0, y: 20 },
    },
    enter: { dx: 0, dy: 0, scale: 0.35, blur: 10 },
    props: defaultStageProps({
      x: badgeX,
      y: badgeY,
      width: badgeSize,
      height: badgeSize,
      color: "#e0e7ff",
      visible: false,
    }),
  };

  const markEls: StageElement[] = input.brand?.logoPath
    ? [
        {
          id: uid(),
          kind: "image",
          name: "Brand Logo",
          image: { src: input.brand.logoPath, fit: "contain" },
          enter: { dx: 0, dy: 0, scale: 0.5, blur: 6 },
          props: defaultStageProps({
            x: badgeX + 30,
            y: badgeY + 30,
            width: badgeSize - 60,
            height: badgeSize - 60,
            visible: false,
          }),
        },
      ]
    : [
        {
          id: uid(),
          kind: "shape",
          name: "Badge Outer Ring",
          shape: { radius: 999, stroke: { color: "#1428FF", width: 8 } },
          enter: { dx: 0, dy: 0, scale: 0.4, blur: 4 },
          props: defaultStageProps({
            x: badgeX + 34,
            y: badgeY + 34,
            width: badgeSize - 68,
            height: badgeSize - 68,
            color: "transparent",
            visible: false,
          }),
        },
        {
          id: uid(),
          kind: "shape",
          name: "Badge Middle Ring",
          shape: { radius: 999, stroke: { color: "#1428FF", width: 6 } },
          enter: { dx: 0, dy: 12, scale: 0.4, blur: 3 },
          props: defaultStageProps({
            x: badgeX + 58,
            y: badgeY + 72,
            width: badgeSize - 116,
            height: badgeSize - 116,
            color: "transparent",
            visible: false,
          }),
        },
        {
          id: uid(),
          kind: "shape",
          name: "Badge Center Dot",
          shape: { radius: 999 },
          enter: { dx: 0, dy: 18, scale: 0.4, blur: 2 },
          props: defaultStageProps({
            x: badgeX + Math.round(badgeSize / 2 - 22),
            y: badgeY + badgeSize - 82,
            width: 44,
            height: 44,
            color: "#1428FF",
            visible: false,
          }),
        },
      ];

  const wordmark: StageElement = {
    id: uid(),
    kind: "text",
    name: "Brand Wordmark",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 50 : 68,
      textAlign: "center",
      letterSpacing: -0.02,
    },
    enter: { dx: 0, dy: 22, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x: padX,
      y: badgeY + badgeSize + 36,
      width: contentW,
      height: 78,
      text: brandName,
      color: "#ffffff",
      visible: false,
    }),
  };

  const urlEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Brand URL",
    fit: "hug",
    textLook: {
      fontFamily: "inter-semibold",
      fontSize: narrow ? 24 : 30,
      textAlign: "center",
      letterSpacing: 0.03,
      backgroundColor: "rgba(255,255,255,0.12)",
      cornerStyle: "pill",
      paddingX: 28,
      paddingY: 10,
    },
    enter: { dx: 0, dy: 18, scale: 0.96, blur: 4 },
    props: defaultStageProps({
      x: Math.round(w / 2 - 170),
      y: badgeY + badgeSize + 124,
      width: 340,
      height: 52,
      text: website,
      color: "rgba(255,255,255,0.9)",
      visible: false,
    }),
  };

  const revealMarkChanges: Record<string, Partial<StageProps>> = {
    [tagline.id]: { visible: false },
    [badgeTile.id]: { visible: true },
  };
  for (const m of markEls) revealMarkChanges[m.id] = { visible: true };

  const beats: StageBeat[] = [
    {
      id: uid(),
      hold: 1.7,
      sound: "whoosh",
      camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 },
      changes: {},
    },
    {
      id: uid(),
      hold: 0.95,
      sound: "pop",
      camera: { zoom: 1.04, panX: 0, panY: 0, tilt: 0 },
      changes: revealMarkChanges,
    },
    {
      id: uid(),
      hold: 1.75,
      sound: "click",
      camera: { zoom: 1, panX: 0, panY: 16, tilt: 0 },
      changes: {
        [wordmark.id]: { visible: true },
        [urlEl.id]: { visible: true },
      },
    },
  ];

  return {
    id: input.id ?? uid(),
    name: "Promo · Brand Lockup Outro",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: studioCobaltBg(input.brand?.primaryColor),
    elements: [tagline, badgeTile, ...markEls, wordmark, urlEl],
    beats,
    spring: "smooth",
    stagger: 0.05,
    beatSound: "pop",
  };
}

// -----------------------------------------------------------------------------------------------
// 5-8. Apple / Notion-Style "Briefcast Kinetic Launch" Pack (Light -> Chaos -> Dark Flip -> Cards -> Lockup)
// -----------------------------------------------------------------------------------------------

const LIGHT_STUDIO_BG: StageBackground = {
  kind: "gradient",
  from: "#f7f8fa",
  to: "#e5e7eb",
  radial: true,
  glow: 0.14,
  vignette: 0.08,
  grain: 0.02,
};

const DARK_SCANLINE_BG: StageBackground = {
  kind: "gradient",
  from: "#151926",
  to: "#030509",
  radial: true,
  pattern: "scanlines",
  patternOpacity: 0.24,
  patternDrift: 18,
  glow: 0.18,
  vignette: 0.42,
  grain: 0.08,
};

function buildKineticHookScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = input.brand?.name?.trim() || "Briefcast";
  const hook1: StageElement = {
    id: uid(),
    kind: "text",
    name: "Hook Line",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 54 : 74, textAlign: "center" },
    enter: { dx: 0, dy: 28, scale: 0.92, blur: 8 },
    props: defaultStageProps({
      x: Math.round(w * 0.12),
      y: Math.round(STAGE_HEIGHT * 0.44),
      width: Math.round(w * 0.76),
      height: 110,
      text: "These days, creating videos lives",
      color: "#0f172a",
      visible: true,
    }),
  };
  const everywhere: StageElement = {
    id: uid(),
    kind: "text",
    name: "Everywhere Punch",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 96 : 156,
      textAlign: "center",
      letterSpacing: -0.04,
    },
    enter: { dx: 0, dy: 0, scale: 0.72, blur: 10 },
    props: defaultStageProps({
      x: Math.round(w * 0.06),
      y: Math.round(STAGE_HEIGHT * 0.39),
      width: Math.round(w * 0.88),
      height: 190,
      text: "Everywhere.",
      color: "#0f172a",
      visible: false,
    }),
  };
  const pillsData = [
    { text: "Recorder", bg: "#fef3c7", fg: "#92400e", x: 0.14, y: 0.2 },
    { text: "Video Editor", bg: "#dbeafe", fg: "#1e40af", x: 0.64, y: 0.22 },
    { text: "Captions", bg: "#dcfce7", fg: "#166534", x: 0.16, y: 0.72 },
    { text: "Face Blur", bg: "#fce7f3", fg: "#9d174d", x: 0.62, y: 0.7 },
  ];
  const pills: StageElement[] = pillsData.map((p) => ({
    id: uid(),
    kind: "text",
    name: p.text,
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 28 : 34,
      textAlign: "center",
      backgroundColor: p.bg,
      cornerStyle: "pill",
      paddingX: 30,
      paddingY: 16,
    },
    enter: { dx: 0, dy: 30, scale: 0.85, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * p.x),
      y: Math.round(STAGE_HEIGHT * p.y),
      width: Math.round(w * 0.26),
      height: 70,
      text: p.text,
      color: p.fg,
      visible: false,
    }),
  }));

  const showPills: Record<string, Partial<StageProps>> = {
    [hook1.id]: { visible: false },
    [everywhere.id]: { visible: true },
  };
  const scatterOnly: Record<string, Partial<StageProps>> = {
    [everywhere.id]: { visible: false },
  };
  for (const p of pills) {
    showPills[p.id] = { visible: true };
    scatterOnly[p.id] = { visible: true };
  }

  return {
    id: input.id ?? uid(),
    name: `Kinetic · ${brandName} Hook`,
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [hook1, everywhere, ...pills],
    beats: [
      { id: uid(), hold: 1.4, sound: "whoosh", camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      { id: uid(), hold: 1.5, sound: "pop", camera: { zoom: 1.08, panX: 0, panY: 0, tilt: 0 }, changes: showPills },
      { id: uid(), hold: 1.4, sound: "click", camera: { zoom: 1.02, panX: 0, panY: 0, tilt: 0 }, changes: scatterOnly },
    ],
    spring: "snappy",
    stagger: 0.05,
    beatSound: "pop",
  };
}

function buildKineticContrastScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const slows: StageElement = {
    id: uid(),
    kind: "text",
    name: "Progress Slows",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 60 : 96,
      textAlign: "center",
      underlineBar: { color: "rgba(37,99,235,0.32)", height: 12 },
    },
    enter: { dx: 0, dy: 24, scale: 0.9, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * 0.08),
      y: Math.round(STAGE_HEIGHT * 0.42),
      width: Math.round(w * 0.84),
      height: 130,
      text: "So, progress slows",
      color: "#0b0d12",
      colorRuns: [{ start: 13, end: 18, color: "#2563eb" }],
      visible: true,
    }),
  };
  const ribbon: StageElement = {
    id: uid(),
    kind: "path",
    name: "Solid Curve Ribbon",
    path: {
      points: [
        { x: 0.0, y: 0.78 },
        { x: 0.34, y: 0.14 },
        { x: 0.68, y: 0.86 },
        { x: 1.0, y: 0.24 },
      ],
      thickness: 22,
      caps: "round",
    },
    enter: { dx: 0, dy: 0, scale: 1, blur: 0 },
    props: defaultStageProps({
      x: Math.round(w * 0.04),
      y: Math.round(STAGE_HEIGHT * 0.26),
      width: Math.round(w * 0.92),
      height: 520,
      color: "#2563eb",
      trimStart: 0,
      trimEnd: 1,
      visible: true,
    }),
  };
  const clarity: StageElement = {
    id: uid(),
    kind: "text",
    name: "Clarity Disappears",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 60 : 96, textAlign: "center" },
    enter: { dx: 0, dy: 0, scale: 1.12, blur: 10 },
    props: defaultStageProps({
      x: Math.round(w * 0.08),
      y: Math.round(STAGE_HEIGHT * 0.42),
      width: Math.round(w * 0.84),
      height: 130,
      text: "and clarity disappears.",
      color: "#f8fafc",
      visible: false,
    }),
  };
  const { screens } = splitBinImages(input.assets);
  const devW = narrow ? Math.round(w * 0.86) : Math.min(1180, Math.round(w * 0.62));
  const devH = Math.round(devW * 0.58);
  const heroDevice: StageElement = {
    id: uid(),
    kind: "device",
    name: "Hero Studio Display",
    device: {
      style: "studio",
      screenSrc: screens[0]?.path ?? "",
      bezelColor: "#0f1117",
      glint: true,
      screenFit: "cover",
    },
    fx: { shockwave: true, shockwaveColor: "#38bdf8" },
    enter: { dx: 0, dy: 48, scale: 0.86, blur: 8, rotateY: -22 },
    props: defaultStageProps({
      x: Math.round((w - devW) / 2),
      y: Math.round((STAGE_HEIGHT - devH) / 2 - 20),
      width: devW,
      height: devH,
      color: "#0f1117",
      visible: false,
    }),
  };
  return {
    id: input.id ?? uid(),
    name: "Kinetic · Ribbon, CRT Flip & Studio Display",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [ribbon, slows, clarity, heroDevice],
    beats: [
      { id: uid(), hold: 1.5, sound: "whoosh", camera: { zoom: 1.04, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 1.6,
        sound: "boom",
        background: DARK_SCANLINE_BG,
        camera: { zoom: 1.12, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [ribbon.id]: { visible: false, trimStart: 1 },
          [slows.id]: { visible: false },
          [clarity.id]: { visible: true },
        },
      },
      {
        id: uid(),
        hold: 2.4,
        sound: "pop",
        background: LIGHT_STUDIO_BG,
        camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [clarity.id]: { visible: false },
          [heroDevice.id]: { visible: true, rotateY: 0 },
        },
      },
    ],
    spring: "snappy",
    stagger: 0.04,
    beatSound: "whoosh",
  };
}

function buildKineticFeatureCardsScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const cardW = narrow ? Math.round(w * 0.84) : 820;
  const cardX = Math.round((w - cardW) / 2);

  const header: StageElement = {
    id: uid(),
    kind: "text",
    name: "Header",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 52 : 76, textAlign: "center" },
    enter: { dx: 0, dy: -20, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * 0.1),
      y: Math.round(STAGE_HEIGHT * 0.14),
      width: Math.round(w * 0.8),
      height: 100,
      text: "Create together.",
      color: "#0f172a",
      visible: false,
    }),
  };

  const specs = [
    { label: "Screen & Camera Recording   ·   4K + Audio", bg: "#fecdd3", fg: "#881337", y: 0.34 },
    { label: "Offline AI Editing & Blur   ·   Captions + MagicMask", bg: "#bfdbfe", fg: "#1e3a8a", y: 0.51 },
    { label: "Pro Color, Motion & Export   ·   100% Local", bg: "#bbf7d0", fg: "#14532d", y: 0.68 },
  ];

  const cards: StageElement[] = specs.map((s, idx) => ({
    id: uid(),
    kind: "text",
    name: `Feature Card ${idx + 1}`,
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 28 : 34,
      textAlign: "left",
      backgroundColor: s.bg,
      cornerStyle: "rounded",
      paddingX: 36,
      paddingY: 28,
    },
    enter: { dx: 0, dy: 42, scale: 0.9, blur: 6 },
    props: defaultStageProps({
      x: cardX,
      y: Math.round(STAGE_HEIGHT * s.y),
      width: cardW,
      height: 112,
      text: s.label,
      color: s.fg,
      visible: idx === 0,
    }),
  }));

  return {
    id: input.id ?? uid(),
    name: "Kinetic · Stacked Feature Cards",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [header, ...cards],
    beats: [
      { id: uid(), hold: 0.9, sound: "pop", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      { id: uid(), hold: 0.9, sound: "pop", camera: { zoom: 1.02, panX: 0, panY: 0, tilt: 0 }, changes: { [cards[1].id]: { visible: true } } },
      {
        id: uid(),
        hold: 1.7,
        sound: "click",
        camera: { zoom: 1.04, panX: 0, panY: 0, tilt: 0 },
        changes: { [cards[2].id]: { visible: true }, [header.id]: { visible: true } },
      },
    ],
    spring: "snappy",
    stagger: 0.06,
    beatSound: "pop",
  };
}

function buildKineticBrandLockupScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = input.brand?.name?.trim() || "Briefcast";
  const taglineText = input.tagline?.trim() || "Create. Organized.";

  const wordmark: StageElement = {
    id: uid(),
    kind: "text",
    name: "Brand Wordmark",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 78 : 116, textAlign: "center", letterSpacing: -0.03 },
    enter: { dx: 0, dy: 22, scale: 0.88, blur: 8 },
    props: defaultStageProps({
      x: Math.round(w * 0.1),
      y: Math.round(STAGE_HEIGHT * 0.36),
      width: Math.round(w * 0.8),
      height: 150,
      text: `${brandName}.`,
      color: "#0f172a",
      visible: true,
    }),
  };
  const tagline: StageElement = {
    id: uid(),
    kind: "text",
    name: "Tagline",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 46 : 64, textAlign: "center" },
    enter: { dx: 0, dy: 18, scale: 0.96, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * 0.1),
      y: Math.round(STAGE_HEIGHT * 0.52),
      width: Math.round(w * 0.8),
      height: 92,
      text: taglineText,
      color: "#475569",
      visible: false,
    }),
  };

  return {
    id: input.id ?? uid(),
    name: `Kinetic · ${brandName} Lockup`,
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [wordmark, tagline],
    beats: [
      { id: uid(), hold: 1.1, sound: "pop", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 2.0,
        sound: "click",
        camera: { zoom: 1.03, panX: 0, panY: 0, tilt: 0 },
        changes: { [tagline.id]: { visible: true } },
      },
    ],
    spring: "smooth",
    stagger: 0.05,
    beatSound: "pop",
  };
}

export const KINETIC_LAUNCH_TEMPLATES: PromoTemplateMeta[] = [
  {
    id: "promo-kinetic-hook",
    name: "Kinetic Hook",
    badge: "Minimal",
    description: "Apple/Notion light studio hook -> Everywhere punch + floating tool pills",
    previewFrom: "#f1f5f9",
    previewTo: "#cbd5e1",
    accent: "#2563eb",
    beatCount: 3,
    build: buildKineticHookScene,
  },
  {
    id: "promo-kinetic-contrast",
    name: "Dark Contrast Flip",
    badge: "Minimal",
    description: "Progress slows -> dramatic dark CRT scanline clarity flip",
    previewFrom: "#1e293b",
    previewTo: "#020617",
    accent: "#38bdf8",
    beatCount: 2,
    build: buildKineticContrastScene,
  },
  {
    id: "promo-kinetic-cards",
    name: "Pastel Feature Stack",
    badge: "Minimal",
    description: "3 stacked pastel glass feature cards + Create Together reveal",
    previewFrom: "#fecdd3",
    previewTo: "#bbf7d0",
    accent: "#16a34a",
    beatCount: 3,
    build: buildKineticFeatureCardsScene,
  },
  {
    id: "promo-kinetic-lockup",
    name: "Minimal Brand Lockup",
    badge: "Minimal",
    description: "Clean studio wordmark + Create. Organized. closing lockup",
    previewFrom: "#e2e8f0",
    previewTo: "#94a3b8",
    accent: "#0f172a",
    beatCount: 2,
    build: buildKineticBrandLockupScene,
  },
];

export const PROMO_LAUNCH_TEMPLATES: PromoTemplateMeta[] = [
  {
    id: "promo-chat-prompt",
    name: "AI Chat Prompt",
    badge: "Launch",
    description: "4-beat pill chat conversation with 3-ring emblem & input bar",
    previewFrom: "#1428FF",
    previewTo: "#07119E",
    accent: "#60a5fa",
    beatCount: 4,
    build: buildChatPromptReveal,
  },
  {
    id: "promo-ui-grid-zoom",
    name: "6-Card UI Grid Zoom",
    badge: "Launch",
    description: "Smooth camera pullback into a 6-card Project Bin UI grid",
    previewFrom: "#1428FF",
    previewTo: "#1e1b4b",
    accent: "#38bdf8",
    beatCount: 2,
    build: buildUiGridZoomOut,
  },
  {
    id: "promo-color-flip",
    name: "Color-Flip Showcase",
    badge: "Launch",
    description: "6 studio jewel-tone flips + sliding word strip + UI cards + Cutouts",
    previewFrom: "#5B21B6",
    previewTo: "#9D174D",
    accent: "#f472b6",
    beatCount: 6,
    build: buildColorFlipCarousel,
  },
  {
    id: "promo-brand-outro",
    name: "Brand Lockup Outro",
    badge: "Launch",
    description: "Kinetic tagline snapping into 3-ring logo badge & URL pill",
    previewFrom: "#1428FF",
    previewTo: "#090d24",
    accent: "#93c5fd",
    beatCount: 3,
    build: buildBrandLockupOutro,
  },
];

export function findPromoTemplate(id: string): PromoTemplateMeta | undefined {
  return [...PROMO_LAUNCH_TEMPLATES, ...KINETIC_LAUNCH_TEMPLATES].find((t) => t.id === id);
}
