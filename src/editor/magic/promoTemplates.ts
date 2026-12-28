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
  | "promo-kinetic-ribbon"
  | "promo-kinetic-contrast"
  | "promo-kinetic-studio"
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
// 5-10. Pixel-Accurate 6-Act "Briefcast Kinetic Launch (Minimal)" Promo Pack
// Mirrors the full 21s Apple / Linear launch promo natively through StageEngine (100% editable,
// right-click replaceable, GPU preview == FFmpeg export parity):
//   Act 1: Kinetic Hook ("These days, creating videos lives") -> Pastel "Everywhere" + 14 Feature Pills
//   Act 2: Floating App Tiles + Solid Royal-Blue Bezier Ribbon -> 6 Crisp Editorial Friction Cards
//   Act 3: Clean Minimalist "So, progress slows" -> Hard-Cut Dark CRT "and clarity disappears"
//   Act 4: 3D Studio Display Convergence + 6 Magnetically Flying Tool Tiles + Shockwave Impact
//   Act 5: "Create together." + 3 Stacked Pastel Frosted Feature Cards w/ Sheen & Icon Badges
//   Act 6: Brand Icon Tile Slide-Reveal ("Briefcast. Create. Organized.") -> Dark Studio Finale
// -----------------------------------------------------------------------------------------------

const LIGHT_STUDIO_BG: StageBackground = {
  kind: "gradient",
  from: "#ffffff",
  to: "#e5eaf2",
  radial: true,
  glow: 0.08,
  vignette: 0.04,
};

const EVERYWHERE_PASTEL_BG: StageBackground = {
  kind: "gradient",
  from: "#ecf4ff",
  to: "#ece4ff",
  angle: 135,
  radial: false,
  pattern: "aurora",
  patternColor: "#93c5fd",
  patternOpacity: 0.24,
  glow: 0.12,
};

const DARK_SCANLINE_BG: StageBackground = {
  kind: "gradient",
  from: "#151926",
  to: "#04060a",
  radial: true,
  pattern: "scanlines",
  patternSize: 38,
  patternOpacity: 0.16,
  patternDrift: 14,
  glow: 0.14,
  vignette: 0.36,
};

const DARK_FINALE_BG: StageBackground = {
  kind: "gradient",
  from: "#11172a",
  to: "#04060b",
  radial: true,
  pattern: "aurora",
  patternColor: "#2563eb",
  patternOpacity: 0.24,
  glow: 0.22,
  vignette: 0.32,
};

function kineticBrandName(brand?: Partial<BrandKit>): string {
  const raw = brand?.name?.trim();
  if (!raw || raw.toLowerCase() === "briefs") return "Briefcast";
  return raw;
}

// ACT 1: Kinetic Hook ("These days, creating videos lives") -> Everywhere Feature Map
function buildKineticHookScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = kineticBrandName(input.brand);
  const hookLine = input.headline?.trim() || "These days, creating videos lives";
  const livesStart = hookLine.toLowerCase().lastIndexOf("lives");

  const hook1: StageElement = {
    id: uid(),
    kind: "text",
    name: "Hook Line",
    fit: "hug",
    textReveal: { by: "word", style: "rise", stagger: 0.09 },
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 54 : 88,
      textAlign: "center",
      letterSpacing: -0.04,
    },
    props: defaultStageProps({
      x: Math.round(w * 0.06),
      y: Math.round(STAGE_HEIGHT * 0.43),
      width: Math.round(w * 0.88),
      height: 120,
      text: hookLine,
      color: "#0b0d12",
      ...(livesStart >= 0
        ? { colorRuns: [{ start: livesStart, end: livesStart + 5, color: "#2563eb" }] }
        : {}),
      visible: true,
    }),
  };

  const everywhere: StageElement = {
    id: uid(),
    kind: "text",
    name: "Everywhere Headline",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 96 : 186,
      textAlign: "center",
      letterSpacing: -0.048,
    },
    enter: { dx: 0, dy: 12, scale: 0.72, blur: 8 },
    props: defaultStageProps({
      x: Math.round(w * 0.04),
      y: Math.round(STAGE_HEIGHT * 0.365),
      width: Math.round(w * 0.92),
      height: 210,
      text: "Everywhere",
      color: "#07090f",
      visible: false,
    }),
  };

  const subPillW = narrow ? Math.round(w * 0.88) : 680;
  const subPill: StageElement = {
    id: uid(),
    kind: "text",
    name: "Sub Pill",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 18 : 23,
      textAlign: "center",
      verticalAlign: "middle",
      letterSpacing: 0.14,
      backgroundColor: "#ffffff",
      cornerStyle: "pill",
      paddingX: 28,
      paddingY: 12,
      boxStroke: { color: "rgba(37,99,235,0.18)", width: 1.5, align: "inside" },
      boxShadow: { color: "rgba(15,23,42,0.10)", blur: 28, y: 10 },
    },
    enter: { dx: 0, dy: 24, scale: 0.88, blur: 4 },
    delay: 0.12,
    props: defaultStageProps({
      x: Math.round((w - subPillW) / 2),
      y: Math.round(STAGE_HEIGHT * 0.58),
      width: subPillW,
      height: 56,
      text: "20+ PRO TOOLS · 12 TABS · ZERO FLOW",
      color: "#1d4ed8",
      visible: false,
    }),
  };

  // 14 staggered crisp pastel feature pills framing top & bottom with 100% clean breathing room
  const pillSpecs = narrow
    ? [
        { text: "●  4K Screen & Camera", bg: "#dbeafe", fg: "#1e3a8a", x: 0.06, y: 0.08 },
        { text: "●  Offline AI Director", bg: "#fef3c7", fg: "#92400e", x: 0.42, y: 0.16 },
        { text: "●  Offline Whisper Captions", bg: "#dcfce7", fg: "#166534", x: 0.08, y: 0.24 },
        { text: "●  AI Face Blur · Keep Clear", bg: "#fce7f3", fg: "#9d174d", x: 0.36, y: 0.72 },
        { text: "●  GPU MagicMask Cutout", bg: "#e0f2fe", fg: "#075985", x: 0.06, y: 0.80 },
        { text: "●  Pro Color Wheels & LUTs", bg: "#ede9fe", fg: "#5b21b6", x: 0.34, y: 0.88 },
      ]
    : [
        // Top 3 staggered rows (y = 58, 134, 210)
        { text: "●  4K Screen & Camera · 60fps", bg: "#dbeafe", fg: "#0f172a", x: 0.04, y: 0.055 },
        { text: "●  Offline AI Director · Prompt to Edit", bg: "#fef3c7", fg: "#0f172a", x: 0.27, y: 0.055 },
        { text: "●  3D Scene Space · Orbit Titles", bg: "#f3e8ff", fg: "#0f172a", x: 0.54, y: 0.055 },
        { text: "●  1-Click Launch Promo Scenes", bg: "#ffe4e6", fg: "#0f172a", x: 0.76, y: 0.055 },

        { text: "●  Offline Whisper Auto-Captions", bg: "#dcfce7", fg: "#0f172a", x: 0.08, y: 0.13 },
        { text: "●  AI Face Blur · Keep Me Clear", bg: "#fce7f3", fg: "#0f172a", x: 0.33, y: 0.13 },
        { text: "●  Text Behind Subject · Live Video", bg: "#e0f2fe", fg: "#0f172a", x: 0.56, y: 0.13 },
        { text: "●  Kokoro Offline AI Voiceover", bg: "#ffedd5", fg: "#0f172a", x: 0.78, y: 0.13 },

        { text: "●  AI Subject Flash FX · Spotlight & Strobe", bg: "#ede9fe", fg: "#0f172a", x: 0.06, y: 0.205 },
        { text: "●  Briefcast Vision · Semantic Footage Search", bg: "#fef9c3", fg: "#0f172a", x: 0.36, y: 0.205 },
        { text: "●  Pro Color Wheels · Lift / Gamma / Gain", bg: "#ccfbf1", fg: "#0f172a", x: 0.68, y: 0.205 },

        // Bottom 3 staggered rows (y = 740, 816, 892)
        { text: "●  GPU MagicMask · Subject Cutout", bg: "#e0f2fe", fg: "#0f172a", x: 0.05, y: 0.705 },
        { text: "●  Fairlight Audio · Voice Isolation · -14 LUFS", bg: "#fee2e2", fg: "#0f172a", x: 0.30, y: 0.705 },
        { text: "●  Ripple · Roll · Slip · Slide & 3-Point Edit", bg: "#fef3c7", fg: "#0f172a", x: 0.62, y: 0.705 },

        { text: "●  Auto-Blur Emails & Sensitive Data", bg: "#fce7f3", fg: "#0f172a", x: 0.10, y: 0.78 },
        { text: "●  1-Click Shorts & Reels Reframe", bg: "#dbeafe", fg: "#0f172a", x: 0.38, y: 0.78 },
        { text: "●  Export 4K · ProRes · OTIO / FCPXML / EDL", bg: "#ede9fe", fg: "#0f172a", x: 0.64, y: 0.78 },

        { text: "●  Dual Source & Program Monitors", bg: "#ccfbf1", fg: "#0f172a", x: 0.06, y: 0.855 },
        { text: "●  Background AI Jobs Queue", bg: "#ffedd5", fg: "#0f172a", x: 0.32, y: 0.855 },
        { text: "●  Audio Ducking · EQ & Loudness", bg: "#dcfce7", fg: "#0f172a", x: 0.54, y: 0.855 },
        { text: "●  100% Local · Zero Subscriptions", bg: "#ffe4e6", fg: "#0f172a", x: 0.76, y: 0.855 },
      ];

  const pills: StageElement[] = pillSpecs.map((p, idx) => ({
    id: uid(),
    kind: "text",
    name: p.text.replace(/^●\s+/, ""),
    fit: "hug",
    textLook: {
      fontFamily: "inter-semibold",
      fontSize: narrow ? 16 : 17,
      textAlign: "left",
      verticalAlign: "middle",
      backgroundColor: p.bg,
      cornerStyle: "rounded",
      cornerRadius: 14,
      paddingX: 18,
      paddingY: 13,
      boxStroke: { color: "rgba(255,255,255,0.88)", width: 1.5, align: "inside" },
      boxShadow: { color: "rgba(15,23,42,0.07)", blur: 20, y: 8 },
    },
    enter: { dx: idx % 2 === 0 ? -24 : 24, dy: 12, scale: 0.9, blur: 4 },
    delay: 0.03 + (idx % 7) * 0.035,
    props: defaultStageProps({
      x: Math.round(w * p.x),
      y: Math.round(STAGE_HEIGHT * p.y),
      width: Math.round(w * 0.36),
      height: 50,
      text: p.text,
      color: p.fg,
      visible: false,
    }),
  }));

  const beat2Changes: Record<string, Partial<StageProps>> = {
    [hook1.id]: { visible: false },
    [everywhere.id]: { visible: true },
    [subPill.id]: { visible: true },
  };
  for (const p of pills) beat2Changes[p.id] = { visible: true };

  return {
    id: input.id ?? uid(),
    name: `Kinetic 1 · ${brandName} Hook & Everywhere`,
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [...pills, hook1, everywhere, subPill],
    beats: [
      { id: uid(), hold: 1.15, sound: "whoosh", camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 1.45,
        sound: "pop",
        background: EVERYWHERE_PASTEL_BG,
        transition: { kind: "seam", duration: 0.34, axis: "x" },
        camera: { zoom: 1.04, panX: 0, panY: 0, tilt: 0 },
        changes: beat2Changes,
      },
    ],
    spring: "snappy",
    motionBlur: 0.48,
    stagger: 0.03,
    beatSound: "whoosh",
  };
}

// ACT 2: Floating Tool Tiles + Pure Solid Royal-Blue Bezier Ribbon -> 6 Crisp Editorial Friction Cards
function buildKineticRibbonChaosScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const cx = Math.round(w / 2);
  const cy = Math.round(STAGE_HEIGHT / 2);

  // Pure solid flat royal-blue Bezier ribbon (zero neon fuzz, zero white double-stripe)
  const ribbon: StageElement = {
    id: uid(),
    kind: "path",
    name: "Solid Blue Ribbon",
    path: {
      points: [
        { x: 0.0, y: 0.72 },
        { x: 0.34, y: 0.14 },
        { x: 0.68, y: 0.84 },
        { x: 1.0, y: 0.24 },
      ],
      thickness: 22,
      caps: "round",
    },
    easing: "expoOut",
    easeDuration: 0.62,
    enter: { dx: 0, dy: 0, scale: 1, blur: 0, opacity: 1, trimEnd: 0 },
    exit: { dx: 0, dy: 0, scale: 1, blur: 0, opacity: 1, trimStart: 1 },
    props: defaultStageProps({
      x: -40,
      y: Math.round(STAGE_HEIGHT * 0.2),
      width: w + 80,
      height: 600,
      color: "#2563eb",
      trimStart: 0,
      trimEnd: 0,
      visible: false,
    }),
  };

  // Beat 1 floating tile: Screen Recorder
  const tileSize = narrow ? 200 : 244;
  const recTile: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Screen Recorder Tile",
    shape: {
      radius: 56,
      stroke: { color: "rgba(15,23,42,0.07)", width: 1.5, align: "inside" },
      shadow: { color: "rgba(15,23,42,0.14)", blur: 64, y: 26 },
    },
    enter: { dx: 0, dy: 28, scale: 0.65, blur: 6 },
    exit: { dx: -380, dy: 160, scale: 0.78, blur: 8, rotate: -12 },
    props: defaultStageProps({
      x: Math.round(cx - tileSize / 2),
      y: Math.round(cy - tileSize / 2),
      width: tileSize,
      height: tileSize,
      color: "#ffffff",
      visible: true,
    }),
  };
  const recDot: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Record Dot",
    shape: {
      radius: 999,
      stroke: { color: "#fecaca", width: 14, align: "outside" },
    },
    enter: { dx: 0, dy: 28, scale: 0.65, blur: 4 },
    exit: { dx: -380, dy: 160, scale: 0.78, blur: 8 },
    props: defaultStageProps({
      x: Math.round(cx - 22),
      y: Math.round(cy - 44),
      width: 44,
      height: 44,
      color: "#ef4444",
      visible: true,
    }),
  };
  const recLabel: StageElement = {
    id: uid(),
    kind: "text",
    name: "Screen Recorder Label",
    textLook: { fontFamily: "inter-bold", fontSize: 22, textAlign: "center", verticalAlign: "middle" },
    enter: { dx: 0, dy: 28, scale: 0.65, blur: 4 },
    exit: { dx: -380, dy: 160, scale: 0.78, blur: 8 },
    props: defaultStageProps({
      x: Math.round(cx - tileSize / 2 + 12),
      y: Math.round(cy + 36),
      width: tileSize - 24,
      height: 36,
      text: "Screen Recorder",
      color: "#0f172a",
      visible: true,
    }),
  };

  // Beat 2 floating tile: Video Editor
  const editTile: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Video Editor Tile",
    shape: {
      radius: 56,
      stroke: { color: "rgba(15,23,42,0.07)", width: 1.5, align: "inside" },
      shadow: { color: "rgba(15,23,42,0.14)", blur: 64, y: 26 },
    },
    enter: { dx: 260, dy: 140, scale: 0.68, blur: 6, rotate: 10 },
    exit: { dx: -360, dy: -160, scale: 0.76, blur: 8, rotate: -14 },
    props: defaultStageProps({
      x: Math.round(cx - tileSize / 2),
      y: Math.round(cy - tileSize / 2),
      width: tileSize,
      height: tileSize,
      color: "#ffffff",
      visible: false,
    }),
  };
  const editBars: StageElement[] = [
    { w: 74, dx: -37, dy: -54, col: "#3b82f6" },
    { w: 54, dx: -37, dy: -28, col: "#10b981" },
    { w: 62, dx: -25, dy: -2, col: "#f59e0b" },
  ].map((b, bi) => ({
    id: uid(),
    kind: "shape",
    name: `Editor Bar ${bi + 1}`,
    shape: { radius: 8 },
    enter: { dx: 260, dy: 140, scale: 0.68, blur: 4 },
    exit: { dx: -360, dy: -160, scale: 0.76, blur: 8 },
    props: defaultStageProps({
      x: Math.round(cx + b.dx),
      y: Math.round(cy + b.dy),
      width: b.w,
      height: 16,
      color: b.col,
      visible: false,
    }),
  }));
  const editLabel: StageElement = {
    id: uid(),
    kind: "text",
    name: "Video Editor Label",
    textLook: { fontFamily: "inter-bold", fontSize: 22, textAlign: "center", verticalAlign: "middle" },
    enter: { dx: 260, dy: 140, scale: 0.68, blur: 4 },
    exit: { dx: -360, dy: -160, scale: 0.76, blur: 8 },
    props: defaultStageProps({
      x: Math.round(cx - tileSize / 2 + 12),
      y: Math.round(cy + 36),
      width: tileSize - 24,
      height: 36,
      text: "Video Editor",
      color: "#0f172a",
      visible: false,
    }),
  };

  // Beat 3: 6 Crisp Editorial Scattered Friction Cards + Central Royal-Blue Arrow Tile
  const cardW = narrow ? Math.round(w * 0.42) : 444;
  const cardH = narrow ? 196 : 244;
  const cardDefs = narrow
    ? [
        { tag: "CAPTIONS TOOL", pill: "CLOUD ONLY", title: "Upload to Cloud\nWait 15 Minutes", bg: "#ffffff", fg: "#0f172a", tagFg: "#64748b", pillBg: "#e0f2fe", pillFg: "#0369a1", barBg: "#eef2f6", barFg: "#0284c7", pct: 0.22, x: 0.05, y: 0.12 },
        { tag: "COLOR GRADING", pill: "LOCKED", title: "$295 Paywall\nComplex Nodes", bg: "#ff5a36", fg: "#ffffff", tagFg: "rgba(255,255,255,0.86)", pillBg: "rgba(0,0,0,0.18)", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.24)", barFg: "#ffffff", pct: 0.72, x: 0.53, y: 0.16 },
        { tag: "BACKGROUND CUTOUT", pill: "CHROMA", title: "Green Screen\nRequired", bg: "#10b981", fg: "#ffffff", tagFg: "rgba(255,255,255,0.86)", pillBg: "rgba(0,0,0,0.16)", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.24)", barFg: "#ffffff", pct: 0.52, x: 0.05, y: 0.64 },
        { tag: "SUBSCRIPTIONS", pill: "$89 / MO", title: "4 Monthly Bills\nEvery Creator", bg: "#111318", fg: "#ffffff", tagFg: "#94a3b8", pillBg: "#f43f5e", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.12)", barFg: "#f43f5e", pct: 0.88, x: 0.53, y: 0.68 },
      ]
    : [
        { tag: "CAPTIONS TOOL", pill: "CLOUD ONLY", title: "Upload to Cloud\nWait 15 Minutes", bg: "#ffffff", fg: "#0f172a", tagFg: "#64748b", pillBg: "#e0f2fe", pillFg: "#0369a1", barBg: "#eef2f6", barFg: "#0284c7", pct: 0.20, x: 0.055, y: 0.088 },
        { tag: "COLOR GRADING", pill: "LOCKED", title: "$295 Paywall\nComplex Nodes", bg: "#ff5a36", fg: "#ffffff", tagFg: "rgba(255,255,255,0.88)", pillBg: "rgba(0,0,0,0.18)", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.24)", barFg: "#ffffff", pct: 0.72, x: 0.384, y: 0.058 },
        { tag: "PRIVACY BLUR", pill: "MANUAL", title: "Manual Keyframes\nEvery Frame", bg: "#ffffff", fg: "#0f172a", tagFg: "#64748b", pillBg: "#f3e8ff", pillFg: "#7e22ce", barBg: "#eef2f6", barFg: "#7c3aed", pct: 0.36, x: 0.71, y: 0.098 },
        { tag: "BACKGROUND CUTOUT", pill: "CHROMA", title: "Green Screen\nRequired", bg: "#10b981", fg: "#ffffff", tagFg: "rgba(255,255,255,0.88)", pillBg: "rgba(0,0,0,0.16)", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.24)", barFg: "#ffffff", pct: 0.52, x: 0.068, y: 0.595 },
        { tag: "AUDIO CLEANUP", pill: "ROUND-TRIP", title: "Separate DAW\nExport & Re-Sync", bg: "#ffffff", fg: "#0f172a", tagFg: "#64748b", pillBg: "#fef3c7", pillFg: "#b45309", barBg: "#eef2f6", barFg: "#f59e0b", pct: 0.64, x: 0.384, y: 0.618 },
        { tag: "SUBSCRIPTIONS", pill: "$89 / MO", title: "4 Monthly Bills\nEvery Creator", bg: "#111318", fg: "#ffffff", tagFg: "#94a3b8", pillBg: "#f43f5e", pillFg: "#ffffff", barBg: "rgba(255,255,255,0.12)", barFg: "#f43f5e", pct: 0.88, x: 0.70, y: 0.582 },
      ];

  const cardElements: StageElement[] = [];
  const cardShowIds: string[] = [];
  cardDefs.forEach((cd, idx) => {
    const x0 = Math.round(w * cd.x);
    const y0 = Math.round(STAGE_HEIGHT * cd.y);
    const dly = 0.06 + idx * 0.055;
    const isLight = cd.bg === "#ffffff";
    const bgCard: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Card · ${cd.tag}`,
      shape: {
        radius: 26,
        stroke: { color: isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.16)", width: 1.5, align: "inside" },
        shadow: { color: "rgba(15,23,42,0.12)", blur: 48, y: 20 },
      },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 6 },
      delay: dly,
      props: defaultStageProps({ x: x0, y: y0, width: cardW, height: cardH, color: cd.bg, visible: false }),
    };
    const tagEl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Tag · ${cd.tag}`,
      textLook: { fontFamily: "inter-bold", fontSize: 13, letterSpacing: 0.11, textAlign: "left" },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 4 },
      delay: dly,
      props: defaultStageProps({ x: x0 + 26, y: y0 + 24, width: cardW - 140, height: 22, text: cd.tag, color: cd.tagFg, visible: false }),
    };
    const pillEl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Pill · ${cd.pill}`,
      fit: "hug",
      textLook: {
        fontFamily: "inter-bold",
        fontSize: 12,
        letterSpacing: 0.06,
        textAlign: "center",
        verticalAlign: "middle",
        backgroundColor: cd.pillBg,
        cornerStyle: "pill",
        paddingX: 12,
        paddingY: 5,
      },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 4 },
      delay: dly,
      props: defaultStageProps({ x: x0 + cardW - 130, y: y0 + 18, width: 108, height: 28, text: cd.pill, color: cd.pillFg, visible: false }),
    };
    const titleEl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Headline · ${cd.tag}`,
      textLook: { fontFamily: "inter-bold", fontSize: narrow ? 24 : 31, lineHeight: 1.14, letterSpacing: -0.03, textAlign: "left" },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 4 },
      delay: dly,
      props: defaultStageProps({ x: x0 + 26, y: y0 + 78, width: cardW - 52, height: 84, text: cd.title, color: cd.fg, visible: false }),
    };
    const barW = cardW - 52;
    const trackEl: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Track · ${cd.tag}`,
      shape: { radius: 99 },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 2 },
      delay: dly,
      props: defaultStageProps({ x: x0 + 26, y: y0 + cardH - 42, width: barW, height: 10, color: cd.barBg, visible: false }),
    };
    const fillEl: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Fill · ${cd.tag}`,
      shape: { radius: 99 },
      enter: { dx: 0, dy: 52, scale: 0.84, blur: 2 },
      delay: dly + 0.06,
      props: defaultStageProps({ x: x0 + 26, y: y0 + cardH - 42, width: Math.round(barW * cd.pct), height: 10, color: cd.barFg, visible: false }),
    };
    cardElements.push(bgCard, tagEl, pillEl, titleEl, trackEl, fillEl);
    cardShowIds.push(bgCard.id, tagEl.id, pillEl.id, titleEl.id, trackEl.id, fillEl.id);
  });

  const centerBadge: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Center Blue Tile",
    shape: { radius: 34, shadow: { color: "rgba(37,99,235,0.32)", blur: 44, y: 18 } },
    enter: { dx: 0, dy: 0, scale: 0.45, blur: 6, rotate: -24 },
    loops: [{ kind: "sway", amount: 14, period: 3.2 }],
    delay: 0.14,
    props: defaultStageProps({
      x: Math.round(cx - 66),
      y: Math.round(cy - 76),
      width: 132,
      height: 132,
      color: "#2563eb",
      visible: false,
    }),
  };
  const centerIcon: StageElement = {
    id: uid(),
    kind: "icon",
    name: "Center Arrow Icon",
    icon: { name: "arrow-up" },
    enter: { dx: 0, dy: 0, scale: 0.45, blur: 4, rotate: -24 },
    loops: [{ kind: "sway", amount: 14, period: 3.2 }],
    delay: 0.14,
    props: defaultStageProps({
      x: Math.round(cx - 32),
      y: Math.round(cy - 42),
      width: 64,
      height: 64,
      rotation: 45,
      color: "#ffffff",
      visible: false,
    }),
  };

  const beat2Changes: Record<string, Partial<StageProps>> = {
    [recTile.id]: { visible: false },
    [recDot.id]: { visible: false },
    [recLabel.id]: { visible: false },
    [ribbon.id]: { visible: true, trimStart: 0, trimEnd: 1 },
    [editTile.id]: { visible: true },
    [editLabel.id]: { visible: true },
  };
  for (const b of editBars) beat2Changes[b.id] = { visible: true };

  const beat3Changes: Record<string, Partial<StageProps>> = {
    [editTile.id]: { visible: false },
    [editLabel.id]: { visible: false },
    [ribbon.id]: { trimStart: 1, trimEnd: 1, visible: false },
    [centerBadge.id]: { visible: true },
    [centerIcon.id]: { visible: true },
  };
  for (const b of editBars) beat3Changes[b.id] = { visible: false };
  for (const id of cardShowIds) beat3Changes[id] = { visible: true };

  return {
    id: input.id ?? uid(),
    name: "Kinetic 2 · Solid Ribbon & 6 Cards",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [ribbon, recTile, recDot, recLabel, editTile, ...editBars, editLabel, ...cardElements, centerBadge, centerIcon],
    beats: [
      { id: uid(), hold: 1.0, sound: "pop", camera: { zoom: 1, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      { id: uid(), hold: 1.35, sound: "whoosh", camera: { zoom: 1.02, panX: 0, panY: 0, tilt: 0 }, changes: beat2Changes },
      {
        id: uid(),
        hold: 2.25,
        sound: "pop",
        transition: { kind: "bands", duration: 0.36, axis: "x", density: 6 },
        camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 },
        changes: beat3Changes,
      },
    ],
    spring: "snappy",
    motionBlur: 0.5,
    stagger: 0.03,
    beatSound: "whoosh",
  };
}

// ACT 3: Pure Clean Minimalist "So, progress slows" -> Hard-Cut Dark CRT "and clarity disappears"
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
      fontSize: narrow ? 62 : 112,
      textAlign: "center",
      letterSpacing: -0.04,
    },
    enter: { dx: 0, dy: 24, scale: 0.9, blur: 6 },
    exit: { dx: 0, dy: 0, scale: 1.15, blur: 4, opacity: 0 },
    props: defaultStageProps({
      x: Math.round(w * 0.06),
      y: Math.round(STAGE_HEIGHT * 0.42),
      width: Math.round(w * 0.88),
      height: 140,
      text: "So, progress slows",
      color: "#0b0d12",
      colorRuns: [{ start: 13, end: 18, color: "#2563eb" }],
      visible: true,
    }),
  };

  // Crisp subtle blue underline pill sitting ONLY under "slows" (right third of headline)
  const barW = narrow ? 148 : 262;
  const slowsBar: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Slows Accent Underline",
    shape: { radius: 99 },
    enter: { dx: -40, dy: 0, scale: 0.4, blur: 0 },
    delay: 0.16,
    props: defaultStageProps({
      x: Math.round(w / 2 + (narrow ? 62 : 174)),
      y: Math.round(STAGE_HEIGHT * 0.42 + (narrow ? 72 : 124)),
      width: barW,
      height: narrow ? 7 : 10,
      color: "rgba(37,99,235,0.34)",
      visible: true,
    }),
  };

  const clarity: StageElement = {
    id: uid(),
    kind: "text",
    name: "Clarity Disappears",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 60 : 112,
      textAlign: "center",
      letterSpacing: -0.04,
    },
    enter: { dx: 0, dy: 0, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * 0.06),
      y: Math.round(STAGE_HEIGHT * 0.42),
      width: Math.round(w * 0.88),
      height: 140,
      text: "and clarity disappears",
      color: "#f8fafc",
      visible: false,
    }),
  };

  return {
    id: input.id ?? uid(),
    name: "Kinetic 3 · Contrast & Dark CRT",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [slowsBar, slows, clarity],
    beats: [
      { id: uid(), hold: 1.35, sound: "whoosh", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 1.65,
        sound: "boom",
        background: DARK_SCANLINE_BG,
        bgTransition: "cut",
        camera: { zoom: 1.1, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [slows.id]: { visible: false },
          [slowsBar.id]: { visible: false },
          [clarity.id]: { visible: true },
        },
      },
    ],
    spring: "snappy",
    stagger: 0.03,
    beatSound: "whoosh",
  };
}

// ACT 4: 3D Hero Briefcast Studio Display + 6 Magnetically Converging Tool Tiles + Shockwave
function buildKineticStudioConvergeScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = kineticBrandName(input.brand);
  const { screens } = splitBinImages(input.assets);
  const cx = Math.round(w / 2);
  const cy = Math.round(STAGE_HEIGHT / 2);

  const topPillW = narrow ? Math.round(w * 0.86) : 560;
  const topPill: StageElement = {
    id: uid(),
    kind: "text",
    name: "Workspace Badge",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 14 : 18,
      letterSpacing: 0.08,
      textAlign: "center",
      verticalAlign: "middle",
      backgroundColor: "#0f172a",
      cornerStyle: "pill",
      paddingX: 24,
      paddingY: 10,
      boxShadow: { color: "rgba(15,23,42,0.22)", blur: 28, y: 10 },
    },
    enter: { dx: 0, dy: -22, scale: 0.9, blur: 4 },
    props: defaultStageProps({
      x: Math.round((w - topPillW) / 2),
      y: 44,
      width: topPillW,
      height: 46,
      text: `${brandName.toUpperCase()} STUDIO · COLOR, MOTION & AI FX`,
      color: "#f8fafc",
      visible: true,
    }),
  };

  const devW = narrow ? Math.round(w * 0.86) : Math.min(1180, Math.round(w * 0.62));
  const devH = Math.round(devW * 0.56);
  const devX = Math.round((w - devW) / 2);
  const devY = Math.round((STAGE_HEIGHT - devH) / 2 - 22);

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
    fx: {
      shockwave: true,
      shockwaveColor: "#38bdf8",
      lightSpill: { enabled: true, color: "#38bdf8", radius: 190, intensity: 0.62 },
    },
    enter: { dx: 0, dy: 40, scale: 0.82, blur: 8, rotateY: -28 },
    props: defaultStageProps({
      x: devX,
      y: devY,
      width: devW,
      height: devH,
      rotateY: -12,
      color: "#0f1117",
      visible: true,
    }),
  };

  const capW = narrow ? Math.round(w * 0.9) : 920;
  const captionText = `${brandName} brings everything into one studio.`;
  const bottomCaption: StageElement = {
    id: uid(),
    kind: "text",
    name: "Studio Caption",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 26 : 42,
      letterSpacing: -0.03,
      textAlign: "center",
      verticalAlign: "middle",
      backgroundColor: "rgba(255,255,255,0.88)",
      cornerStyle: "pill",
      paddingX: 28,
      paddingY: 10,
      boxStroke: { color: "rgba(15,23,42,0.08)", width: 1.5, align: "inside" },
      boxShadow: { color: "rgba(15,23,42,0.08)", blur: 24, y: 8 },
    },
    enter: { dx: 0, dy: 28, scale: 0.92, blur: 4 },
    delay: 0.14,
    props: defaultStageProps({
      x: Math.round((w - capW) / 2),
      y: STAGE_HEIGHT - 134,
      width: capW,
      height: 68,
      text: captionText,
      color: "#0b0d12",
      colorRuns: [{ start: 0, end: brandName.length, color: "#2563eb" }],
      visible: true,
    }),
  };

  // 6 Floating White Tool Squircle Tiles that magnetically snap into the Studio Display on Beat 2!
  const toolSpecs = narrow
    ? [
        { label: "4K Record", icon: "video", fg: "#ef4444", x: 0.04, y: 0.14, rot: -10 },
        { label: "Whisper CC", icon: "chat", fg: "#2563eb", x: 0.72, y: 0.14, rot: 10 },
        { label: "MagicMask", icon: "sparkle", fg: "#7c3aed", x: 0.04, y: 0.74, rot: 8 },
        { label: "3D Color", icon: "sun", fg: "#10b981", x: 0.72, y: 0.74, rot: -8 },
      ]
    : [
        { label: "4K Record", icon: "video", fg: "#ef4444", x: 0.045, y: 0.20, rot: -12 },
        { label: "Whisper CC", icon: "chat", fg: "#2563eb", x: 0.028, y: 0.44, rot: -7 },
        { label: "Face Blur", icon: "eye", fg: "#db2777", x: 0.055, y: 0.68, rot: 10 },
        { label: "3D Color", icon: "sun", fg: "#10b981", x: 0.875, y: 0.20, rot: 12 },
        { label: "MagicMask", icon: "sparkle", fg: "#7c3aed", x: 0.892, y: 0.44, rot: 7 },
        { label: "Fairlight", icon: "music", fg: "#d97706", x: 0.865, y: 0.68, rot: -10 },
      ];

  const tileElements: StageElement[] = [];
  const suckChanges: Record<string, Partial<StageProps>> = {};
  const tSize = narrow ? 120 : 140;
  toolSpecs.forEach((ts, ti) => {
    const tx = Math.round(w * ts.x);
    const ty = Math.round(STAGE_HEIGHT * ts.y);
    const box: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Tool · ${ts.label}`,
      shape: {
        radius: 34,
        stroke: { color: "rgba(15,23,42,0.07)", width: 1.5, align: "inside" },
        shadow: { color: "rgba(15,23,42,0.16)", blur: 44, y: 18 },
      },
      enter: { dx: tx < cx ? -120 : 120, dy: 0, scale: 0.55, blur: 6 },
      delay: 0.1 + ti * 0.05,
      props: defaultStageProps({ x: tx, y: ty, width: tSize, height: tSize, rotation: ts.rot, color: "#ffffff", visible: true }),
    };
    const ic: StageElement = {
      id: uid(),
      kind: "icon",
      name: `Icon · ${ts.label}`,
      icon: { name: ts.icon },
      enter: { dx: tx < cx ? -120 : 120, dy: 0, scale: 0.55, blur: 4 },
      delay: 0.1 + ti * 0.05,
      props: defaultStageProps({ x: tx + Math.round((tSize - 44) / 2), y: ty + 24, width: 44, height: 44, rotation: ts.rot, color: ts.fg, visible: true }),
    };
    const lbl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Label · ${ts.label}`,
      textLook: { fontFamily: "inter-bold", fontSize: 15, textAlign: "center", verticalAlign: "middle" },
      enter: { dx: tx < cx ? -120 : 120, dy: 0, scale: 0.55, blur: 4 },
      delay: 0.1 + ti * 0.05,
      props: defaultStageProps({ x: tx + 8, y: ty + tSize - 42, width: tSize - 16, height: 26, rotation: ts.rot, text: ts.label, color: "#0f172a", visible: true }),
    };
    tileElements.push(box, ic, lbl);
    // Magnetically fly into the center of the Studio Display and vanish!
    suckChanges[box.id] = { x: cx - tSize / 2, y: cy - tSize / 2, scale: 0.22, rotation: 0, visible: false };
    suckChanges[ic.id] = { x: cx - 22, y: cy - 22, scale: 0.22, rotation: 0, visible: false };
    suckChanges[lbl.id] = { x: cx - 50, y: cy, scale: 0.22, rotation: 0, visible: false };
  });

  const beat2Device: Partial<StageProps> = {
    rotateY: 0,
    scale: 1.03,
    ...(screens[1]?.path ? { screenSrc: screens[1].path } : {}),
  };
  const beat3Device: Partial<StageProps> = {
    rotateY: 36,
    scale: 0.94,
    ...(screens[2]?.path ? { screenSrc: screens[2].path } : {}),
  };

  return {
    id: input.id ?? uid(),
    name: `Kinetic 4 · ${brandName} 3D Studio`,
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [heroDevice, ...tileElements, topPill, bottomCaption],
    beats: [
      { id: uid(), hold: 1.35, sound: "boom", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 1.5,
        sound: "pop",
        camera: { zoom: 1.03, panX: 0, panY: 0, tilt: 0 },
        changes: { ...suckChanges, [heroDevice.id]: beat2Device },
      },
      {
        id: uid(),
        hold: 1.15,
        sound: "whoosh",
        camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [heroDevice.id]: beat3Device,
          [topPill.id]: { visible: false },
          [bottomCaption.id]: { visible: false },
        },
      },
    ],
    spring: "smooth",
    motionBlur: 0.45,
    stagger: 0.03,
    beatSound: "pop",
  };
}

// ACT 5: "Create together." + 3 Stacked Pastel Frosted Feature Cards
function buildKineticFeatureCardsScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const cardW = narrow ? Math.round(w * 0.88) : 980;
  const cardH = narrow ? 156 : 178;
  const cardX = Math.round((w - cardW) / 2);

  const header: StageElement = {
    id: uid(),
    kind: "text",
    name: "Header",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: narrow ? 56 : 86,
      textAlign: "center",
      letterSpacing: -0.04,
    },
    enter: { dx: 0, dy: -26, scale: 0.92, blur: 6 },
    props: defaultStageProps({
      x: Math.round(w * 0.08),
      y: Math.round(STAGE_HEIGHT * 0.115),
      width: Math.round(w * 0.84),
      height: 110,
      text: "Create together.",
      color: "#0b0d12",
      colorRuns: [{ start: 7, end: 16, color: "#2563eb" }],
      visible: false,
    }),
  };

  const specs = [
    {
      title: "Screen & Camera Recording",
      sub: "4K capture · Webcam PiP · System & Mic audio",
      bg: "#ffe4e6",
      to: "#fecdd3",
      fg: "#881337",
      icon: "video",
      iconFg: "#e11d48",
      y: 0.285,
    },
    {
      title: "Offline AI Editing & Privacy Blur",
      sub: "Whisper captions · Blur everyone else · GPU MagicMask",
      bg: "#dbeafe",
      to: "#bfdbfe",
      fg: "#1e3a8a",
      icon: "sparkle",
      iconFg: "#2563eb",
      y: 0.485,
    },
    {
      title: "Pro Color, Motion & Export",
      sub: "3D LUTs · Fairlight audio · 60fps · Zero subscriptions",
      bg: "#dcfce7",
      to: "#bbf7d0",
      fg: "#14532d",
      icon: "trend",
      iconFg: "#16a34a",
      y: 0.685,
    },
  ];

  const cardGroups: string[][] = [];
  const allEls: StageElement[] = [header];

  specs.forEach((s, idx) => {
    const y0 = Math.round(STAGE_HEIGHT * s.y);
    const vis0 = idx === 0;
    const cardBox: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Card · ${s.title}`,
      shape: {
        radius: 36,
        gradient: { to: s.to, angle: 135, type: "linear" },
        stroke: { color: "rgba(255,255,255,0.78)", width: 1.5, align: "inside" },
        shadow: { color: "rgba(15,23,42,0.11)", blur: 52, y: 22 },
      },
      sheen: { enabled: true, speed: 0.34, angle: 24, opacity: 0.2 },
      enter: { dx: 0, dy: 64, scale: 0.86, blur: 6 },
      props: defaultStageProps({ x: cardX, y: y0, width: cardW, height: cardH, color: s.bg, visible: vis0 }),
    };
    const titleEl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Title · ${s.title}`,
      textLook: { fontFamily: "inter-bold", fontSize: narrow ? 28 : 40, letterSpacing: -0.03, textAlign: "left" },
      enter: { dx: 0, dy: 64, scale: 0.86, blur: 4 },
      props: defaultStageProps({ x: cardX + 44, y: y0 + 38, width: cardW - 180, height: 54, text: s.title, color: s.fg, visible: vis0 }),
    };
    const subEl: StageElement = {
      id: uid(),
      kind: "text",
      name: `Sub · ${s.title}`,
      textLook: { fontFamily: "inter-semibold", fontSize: narrow ? 17 : 22, textAlign: "left" },
      enter: { dx: 0, dy: 64, scale: 0.86, blur: 4 },
      props: defaultStageProps({ x: cardX + 44, y: y0 + 98, width: cardW - 180, height: 38, text: s.sub, color: s.fg, opacity: 0.74, visible: vis0 }),
    };
    const badgeSize = narrow ? 72 : 90;
    const bx = cardX + cardW - badgeSize - 38;
    const by = y0 + Math.round((cardH - badgeSize) / 2);
    const iconBg: StageElement = {
      id: uid(),
      kind: "shape",
      name: `Badge · ${s.title}`,
      shape: { radius: 24, shadow: { color: "rgba(15,23,42,0.08)", blur: 20, y: 8 } },
      enter: { dx: 0, dy: 64, scale: 0.86, blur: 4 },
      props: defaultStageProps({ x: bx, y: by, width: badgeSize, height: badgeSize, color: "rgba(255,255,255,0.68)", visible: vis0 }),
    };
    const iconEl: StageElement = {
      id: uid(),
      kind: "icon",
      name: `Icon · ${s.title}`,
      icon: { name: s.icon },
      enter: { dx: 0, dy: 64, scale: 0.86, blur: 4 },
      props: defaultStageProps({ x: bx + Math.round((badgeSize - 42) / 2), y: by + Math.round((badgeSize - 42) / 2), width: 42, height: 42, color: s.iconFg, visible: vis0 }),
    };
    allEls.push(cardBox, titleEl, subEl, iconBg, iconEl);
    cardGroups.push([cardBox.id, titleEl.id, subEl.id, iconBg.id, iconEl.id]);
  });

  const showGroup = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, { visible: true }]));

  return {
    id: input.id ?? uid(),
    name: "Kinetic 5 · Stacked Pastel Cards",
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: allEls,
    beats: [
      { id: uid(), hold: 0.85, sound: "pop", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      { id: uid(), hold: 0.85, sound: "pop", camera: { zoom: 1.01, panX: 0, panY: 0, tilt: 0 }, changes: showGroup(cardGroups[1]) },
      {
        id: uid(),
        hold: 1.7,
        sound: "click",
        camera: { zoom: 1.03, panX: 0, panY: 0, tilt: 0 },
        changes: { ...showGroup(cardGroups[2]), [header.id]: { visible: true } },
      },
    ],
    spring: "snappy",
    motionBlur: 0.45,
    stagger: 0.02,
    beatSound: "pop",
  };
}

// ACT 6: Brand Icon Slide-Reveal ("Briefcast. Create. Organized.") -> Dark Studio Finale
function buildKineticBrandLockupScene(input: PromoTemplateBuildInput): StageScene {
  const w = input.width;
  const narrow = w < 900;
  const brandName = kineticBrandName(input.brand);
  const taglineText = input.tagline?.trim() || "Create. Organized.";
  const logoPath = input.brand?.logoPath;
  const cx = Math.round(w / 2);
  const cy = Math.round(STAGE_HEIGHT / 2);
  const tileSize = narrow ? 144 : 196;

  // Beat 1: Centered rounded white Icon Tile with shockwave ripple
  const iconTile: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Brand Icon Tile",
    shape: {
      radius: 46,
      stroke: { color: "rgba(15,23,42,0.07)", width: 1.5, align: "inside" },
      shadow: { color: "rgba(15,23,42,0.16)", blur: 64, y: 26 },
    },
    fx: { shockwave: true, shockwaveColor: "#2563eb" },
    enter: { dx: 0, dy: 0, scale: 0.48, blur: 6 },
    props: defaultStageProps({
      x: Math.round(cx - tileSize / 2),
      y: Math.round(cy - tileSize / 2),
      width: tileSize,
      height: tileSize,
      color: "#ffffff",
      visible: true,
    }),
  };

  const iconMark: StageElement = logoPath
    ? {
        id: uid(),
        kind: "image",
        name: "Brand Logo",
        image: { src: logoPath, fit: "contain" },
        shape: { radius: 22 },
        enter: { dx: 0, dy: 0, scale: 0.48, blur: 6 },
        props: defaultStageProps({
          x: Math.round(cx - tileSize / 2 + 28),
          y: Math.round(cy - tileSize / 2 + 28),
          width: tileSize - 56,
          height: tileSize - 56,
          color: "rgba(0,0,0,0)",
          visible: true,
        }),
      }
    : {
        id: uid(),
        kind: "icon",
        name: "Briefcast Mark",
        icon: { name: "briefcast" },
        enter: { dx: 0, dy: 0, scale: 0.48, blur: 6 },
        props: defaultStageProps({
          x: Math.round(cx - 56),
          y: Math.round(cy - 56),
          width: 112,
          height: 112,
          color: "#090b10",
          visible: true,
        }),
      };

  // Beat 2: Icon slides left, revealing "Briefcast." + "Create. Organized."
  const slideX = narrow ? Math.round(w * 0.1) : Math.round(cx - 410);
  const textX = slideX + tileSize + (narrow ? 24 : 44);
  const wordmark: StageElement = {
    id: uid(),
    kind: "text",
    name: "Brand Wordmark",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 64 : 112, textAlign: "left", letterSpacing: -0.045 },
    enter: { dx: -48, dy: 0, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x: textX,
      y: Math.round(cy - 88),
      width: Math.round(w - textX - 40),
      height: 120,
      text: `${brandName}.`,
      color: "#090b10",
      visible: false,
    }),
  };
  const tagline: StageElement = {
    id: uid(),
    kind: "text",
    name: "Tagline",
    fit: "hug",
    textLook: { fontFamily: "inter-semibold", fontSize: narrow ? 34 : 54, textAlign: "left", letterSpacing: -0.03 },
    enter: { dx: 0, dy: 22, scale: 0.96, blur: 4 },
    delay: 0.14,
    props: defaultStageProps({
      x: textX,
      y: Math.round(cy + 26),
      width: Math.round(w - textX - 40),
      height: 76,
      text: taglineText,
      color: "#475569",
      ...(taglineText.includes(".")
        ? { colorRuns: [{ start: 0, end: taglineText.indexOf(".") + 1, color: "#0b0d12" }] }
        : {}),
      visible: false,
    }),
  };

  // Beat 3: Dark Studio Finale ("Briefcast" + "100% Local · Studio Power · Zero Subscriptions")
  const finaleWord: StageElement = {
    id: uid(),
    kind: "text",
    name: "Finale Wordmark",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: narrow ? 76 : 120, textAlign: "center", letterSpacing: -0.045 },
    enter: { dx: 0, dy: 16, scale: 0.88, blur: 8 },
    props: defaultStageProps({
      x: Math.round(w * 0.08),
      y: Math.round(STAGE_HEIGHT * 0.38),
      width: Math.round(w * 0.84),
      height: 144,
      text: brandName,
      color: "#ffffff",
      visible: false,
    }),
  };
  const pillW = narrow ? Math.round(w * 0.88) : 640;
  const finalePill: StageElement = {
    id: uid(),
    kind: "text",
    name: "Finale Pill",
    textLook: {
      fontFamily: "inter-semibold",
      fontSize: narrow ? 18 : 24,
      letterSpacing: 0.04,
      textAlign: "center",
      verticalAlign: "middle",
      backgroundColor: "rgba(255,255,255,0.08)",
      cornerStyle: "pill",
      paddingX: 30,
      paddingY: 12,
      boxStroke: { color: "rgba(147,197,253,0.28)", width: 1.5, align: "inside" },
    },
    enter: { dx: 0, dy: 20, scale: 0.94, blur: 4 },
    delay: 0.12,
    props: defaultStageProps({
      x: Math.round((w - pillW) / 2),
      y: Math.round(STAGE_HEIGHT * 0.56),
      width: pillW,
      height: 58,
      text: "100% Local · Studio Power · Zero Subscriptions",
      color: "#bfdbfe",
      visible: false,
    }),
  };

  return {
    id: input.id ?? uid(),
    name: `Kinetic 6 · ${brandName} Lockup & Finale`,
    startTime: Math.max(0, input.startTime),
    width: w,
    height: STAGE_HEIGHT,
    background: LIGHT_STUDIO_BG,
    elements: [iconTile, iconMark, wordmark, tagline, finaleWord, finalePill],
    beats: [
      { id: uid(), hold: 0.9, sound: "pop", camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 }, changes: {} },
      {
        id: uid(),
        hold: 1.4,
        sound: "click",
        camera: { zoom: 1.02, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [iconTile.id]: { x: slideX },
          [iconMark.id]: { x: logoPath ? slideX + 28 : slideX + Math.round((tileSize - 104) / 2) },
          [wordmark.id]: { visible: true },
          [tagline.id]: { visible: true },
        },
      },
      {
        id: uid(),
        hold: 1.5,
        sound: "whoosh",
        background: DARK_FINALE_BG,
        bgTransition: "fade",
        transition: { kind: "halftone", duration: 0.4, axis: "x", density: 22 },
        camera: { zoom: 1.0, panX: 0, panY: 0, tilt: 0 },
        changes: {
          [iconTile.id]: { visible: false },
          [iconMark.id]: { visible: false },
          [wordmark.id]: { visible: false },
          [tagline.id]: { visible: false },
          [finaleWord.id]: { visible: true },
          [finalePill.id]: { visible: true },
        },
      },
    ],
    spring: "smooth",
    motionBlur: 0.45,
    stagger: 0.04,
    beatSound: "pop",
  };
}

export const KINETIC_LAUNCH_TEMPLATES: PromoTemplateMeta[] = [
  {
    id: "promo-kinetic-hook",
    name: "1 · Hook & Everywhere",
    badge: "Minimal",
    description: "Kinetic word hook -> radiant pastel Everywhere with 20+ feature pills",
    previewFrom: "#ffffff",
    previewTo: "#e6e0ff",
    accent: "#2563eb",
    beatCount: 2,
    build: buildKineticHookScene,
  },
  {
    id: "promo-kinetic-ribbon",
    name: "2 · Solid Ribbon & 6 Cards",
    badge: "Minimal",
    description: "Floating app tiles + solid royal-blue Bezier ribbon -> 6 crisp editorial friction cards",
    previewFrom: "#ffffff",
    previewTo: "#dbeafe",
    accent: "#2563eb",
    beatCount: 3,
    build: buildKineticRibbonChaosScene,
  },
  {
    id: "promo-kinetic-contrast",
    name: "3 · Contrast & Dark CRT",
    badge: "Minimal",
    description: "Clean minimalist Progress slows -> hard cut to dark OLED CRT scanlines",
    previewFrom: "#151926",
    previewTo: "#04060a",
    accent: "#38bdf8",
    beatCount: 2,
    build: buildKineticContrastScene,
  },
  {
    id: "promo-kinetic-studio",
    name: "4 · 3D Studio Convergence",
    badge: "Minimal",
    description: "3D Studio Display pulling in 6 floating tool tiles + shockwave impact",
    previewFrom: "#0f172a",
    previewTo: "#2563eb",
    accent: "#38bdf8",
    beatCount: 3,
    build: buildKineticStudioConvergeScene,
  },
  {
    id: "promo-kinetic-cards",
    name: "5 · Pastel Feature Stack",
    badge: "Minimal",
    description: "Create together. + 3 stacked pastel glass cards with sheen & icon badges",
    previewFrom: "#ffe4e6",
    previewTo: "#dcfce7",
    accent: "#16a34a",
    beatCount: 3,
    build: buildKineticFeatureCardsScene,
  },
  {
    id: "promo-kinetic-lockup",
    name: "6 · Brand Lockup & Finale",
    badge: "Minimal",
    description: "Icon slide-reveal (Briefcast. Create. Organized.) -> dark aurora studio finale",
    previewFrom: "#e2e8f0",
    previewTo: "#04060b",
    accent: "#0f172a",
    beatCount: 3,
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
