// src/editor/studio/motionPresets.ts
//
// Phase C — 1-Click Creator Motion Presets (MOGRT-style transparent & title StageScenes).
// Uses Briefcast's existing 60fps spring engine (`utils/stage/`) so creators get
// After-Effects-grade Lower Thirds, Feature Callouts, Big Stat Counters, Subscribe Pills,
// Chapter Cards, and Step Checklists in one click — fully editable & preview==export exact.

import {
  STAGE_HEIGHT,
  defaultStageProps,
  type StageElement,
  type StageScene,
} from "../../utils/stage/stageTypes";

export interface CreatorMotionPreset {
  id: string;
  name: string;
  tag: "Lower Third" | "Callout" | "Counter" | "Social" | "Title" | "Tutorial";
  description: string;
  transparent: boolean;
  accent: string;
  build: (existing: StageScene) => StageScene;
}

const uid = () => crypto.randomUUID();

function buildLowerThird(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const x = Math.round(w * 0.055);
  const y = Math.round(STAGE_HEIGHT * 0.77);

  const card: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Glass Plate",
    shape: { radius: 18, stroke: { color: "rgba(255,255,255,0.16)", width: 2 } },
    enter: { dx: -64, dy: 0, scale: 0.96, blur: 8 },
    props: defaultStageProps({
      x,
      y,
      width: 560,
      height: 136,
      color: "rgba(15, 23, 42, 0.84)",
    }),
  };

  const stripe: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Accent Stripe",
    shape: { radius: 4, gradient: { to: "#2dd4bf", angle: 180 } },
    enter: { dx: 0, dy: 24, scale: 0.5, blur: 0 },
    props: defaultStageProps({
      x: x + 20,
      y: y + 22,
      width: 8,
      height: 92,
      color: "#38bdf8",
    }),
  };

  const speaker: StageElement = {
    id: uid(),
    kind: "text",
    name: "Speaker Name",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: 42, textAlign: "left", lineHeight: 1.1 },
    enter: { dx: -24, dy: 0, scale: 1, blur: 4 },
    props: defaultStageProps({
      x: x + 46,
      y: y + 24,
      width: 490,
      height: 52,
      text: "Alex Rivera",
      color: "#f8fafc",
    }),
  };

  const role: StageElement = {
    id: uid(),
    kind: "text",
    name: "Speaker Role",
    fit: "hug",
    textLook: { fontFamily: "inter", fontSize: 25, textAlign: "left", letterSpacing: 0.03 },
    enter: { dx: -16, dy: 8, scale: 1, blur: 4 },
    props: defaultStageProps({
      x: x + 46,
      y: y + 78,
      width: 490,
      height: 36,
      text: "Product Designer · Briefcast Studio",
      color: "#94a3b8",
      visible: false,
    }),
  };

  return {
    ...existing,
    name: "Glass Lower Third",
    background: { kind: "none" },
    elements: [card, stripe, speaker, role],
    beats: [
      { id: uid(), hold: 0.45, sound: "whoosh", changes: {} },
      { id: uid(), hold: 3.2, sound: "pop", changes: { [role.id]: { visible: true } } },
      {
        id: uid(),
        hold: 0.5,
        changes: {
          [card.id]: { opacity: 0, x: x - 40 },
          [stripe.id]: { opacity: 0 },
          [speaker.id]: { opacity: 0, x: x + 10 },
          [role.id]: { opacity: 0 },
        },
      },
    ],
    spring: "snappy",
    stagger: 0.05,
    beatSound: "whoosh",
  };
}

function buildFeatureCallout(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const x = Math.round(w * 0.58);
  const y = Math.round(STAGE_HEIGHT * 0.16);

  const box: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Callout Card",
    shape: { radius: 20, stroke: { color: "rgba(56,189,248,0.55)", width: 3 } },
    enter: { dx: 0, dy: -26, scale: 0.88, blur: 8 },
    props: defaultStageProps({
      x,
      y,
      width: 520,
      height: 158,
      color: "rgba(9, 13, 24, 0.88)",
    }),
  };

  const pill: StageElement = {
    id: uid(),
    kind: "text",
    name: "Tag Pill",
    fit: "hug",
    textLook: {
      fontFamily: "inter-semibold",
      fontSize: 18,
      letterSpacing: 0.12,
      backgroundColor: "rgba(56,189,248,0.22)",
      cornerStyle: "pill",
      paddingX: 16,
      paddingY: 6,
    },
    props: defaultStageProps({
      x: x + 24,
      y: y + 20,
      width: 220,
      height: 36,
      text: "PRO TIP",
      color: "#7dd3fc",
    }),
  };

  const copy: StageElement = {
    id: uid(),
    kind: "text",
    name: "Callout Text",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: 32, lineHeight: 1.2 },
    props: defaultStageProps({
      x: x + 24,
      y: y + 66,
      width: 472,
      height: 76,
      text: "Click here to sync edits live",
      color: "#f8fafc",
    }),
  };

  return {
    ...existing,
    name: "Feature Callout",
    background: { kind: "none" },
    elements: [box, pill, copy],
    beats: [
      { id: uid(), hold: 3.0, sound: "pop", changes: {} },
      {
        id: uid(),
        hold: 0.45,
        changes: {
          [box.id]: { opacity: 0, scale: 0.92 },
          [pill.id]: { opacity: 0 },
          [copy.id]: { opacity: 0 },
        },
      },
    ],
    spring: "bouncy",
    stagger: 0.04,
  };
}

function buildKineticStat(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const cx = Math.round(w / 2);

  const card: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Stat Backdrop",
    shape: { radius: 28, stroke: { color: "rgba(52,211,153,0.45)", width: 3 } },
    enter: { dx: 0, dy: 40, scale: 0.85, blur: 10 },
    props: defaultStageProps({
      x: cx - 280,
      y: Math.round(STAGE_HEIGHT * 0.34),
      width: 560,
      height: 300,
      color: "rgba(9, 13, 22, 0.9)",
    }),
  };

  const numberEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Big Stat",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: 120,
      textAlign: "center",
      tabularNums: true,
    },
    enter: { dx: 0, dy: 24, scale: 0.75, blur: 6 },
    props: defaultStageProps({
      x: cx - 260,
      y: Math.round(STAGE_HEIGHT * 0.38),
      width: 520,
      height: 140,
      text: "+240%",
      color: "#34d399",
    }),
  };

  const labelEl: StageElement = {
    id: uid(),
    kind: "text",
    name: "Stat Label",
    fit: "hug",
    textLook: { fontFamily: "inter-semibold", fontSize: 32, textAlign: "center" },
    props: defaultStageProps({
      x: cx - 250,
      y: Math.round(STAGE_HEIGHT * 0.53),
      width: 500,
      height: 48,
      text: "Faster Video Turnaround",
      color: "#e2e8f0",
      visible: false,
    }),
  };

  return {
    ...existing,
    name: "Kinetic Stat Card",
    background: { kind: "none" },
    elements: [card, numberEl, labelEl],
    beats: [
      { id: uid(), hold: 0.4, sound: "whoosh", changes: {} },
      { id: uid(), hold: 2.8, sound: "pop", changes: { [labelEl.id]: { visible: true } } },
    ],
    spring: "bouncy",
    stagger: 0.06,
  };
}

function buildSubscribePill(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const cx = Math.round(w / 2);
  const y = Math.round(STAGE_HEIGHT * 0.82);

  const pill: StageElement = {
    id: uid(),
    kind: "shape",
    name: "CTA Pill",
    shape: { radius: 48, stroke: { color: "rgba(255,255,255,0.2)", width: 2 } },
    enter: { dx: 0, dy: 80, scale: 0.85, blur: 6 },
    props: defaultStageProps({
      x: cx - 260,
      y,
      width: 520,
      height: 88,
      color: "rgba(15, 15, 20, 0.92)",
    }),
  };

  const handle: StageElement = {
    id: uid(),
    kind: "text",
    name: "Handle",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: 30, textAlign: "left" },
    props: defaultStageProps({
      x: cx - 224,
      y: y + 24,
      width: 260,
      height: 42,
      text: "@yourchannel",
      color: "#ffffff",
    }),
  };

  const cta: StageElement = {
    id: uid(),
    kind: "text",
    name: "Subscribe Button",
    fit: "hug",
    textLook: {
      fontFamily: "inter-bold",
      fontSize: 24,
      textAlign: "center",
      backgroundColor: "#ef4444",
      cornerStyle: "pill",
      paddingX: 26,
      paddingY: 12,
    },
    props: defaultStageProps({
      x: cx + 44,
      y: y + 16,
      width: 196,
      height: 54,
      text: "SUBSCRIBE",
      color: "#ffffff",
    }),
  };

  return {
    ...existing,
    name: "Subscribe CTA Pill",
    background: { kind: "none" },
    elements: [pill, handle, cta],
    beats: [
      { id: uid(), hold: 1.4, sound: "pop", changes: {} },
      {
        id: uid(),
        hold: 1.8,
        sound: "pop",
        changes: {
          [cta.id]: { text: "SUBSCRIBED ✓", color: "#0f172a", scale: 1.06 },
        },
      },
    ],
    spring: "bouncy",
    stagger: 0.04,
  };
}

function buildChapterDivider(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const padX = Math.round(w * 0.1);

  const kicker: StageElement = {
    id: uid(),
    kind: "text",
    name: "Section Number",
    fit: "hug",
    textLook: { fontFamily: "inter-semibold", fontSize: 28, letterSpacing: 0.18 },
    enter: { dx: 0, dy: -20, scale: 1, blur: 6 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.36),
      width: w - padX * 2,
      height: 44,
      text: "PART 02",
      color: "#fbbf24",
    }),
  };

  const heading: StageElement = {
    id: uid(),
    kind: "text",
    name: "Chapter Title",
    fit: "hug",
    textLook: { fontFamily: "inter-bold", fontSize: 96, lineHeight: 1.06 },
    textReveal: { by: "word", style: "rise", stagger: 0.08 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.43),
      width: w - padX * 2,
      height: 120,
      text: "The Workflow Shift",
      color: "#f8fafc",
    }),
  };

  const rule: StageElement = {
    id: uid(),
    kind: "shape",
    name: "Underline",
    shape: { radius: 4, gradient: { to: "#f59e0b", angle: 90 } },
    enter: { dx: -80, dy: 0, scale: 0.3, blur: 0 },
    props: defaultStageProps({
      x: padX,
      y: Math.round(STAGE_HEIGHT * 0.57),
      width: 280,
      height: 8,
      color: "#fbbf24",
      visible: false,
    }),
  };

  return {
    ...existing,
    name: "Editorial Chapter Card",
    background: { kind: "gradient", from: "#09090b", to: "#1e1b4b", angle: 135 },
    elements: [kicker, heading, rule],
    beats: [
      { id: uid(), hold: 0.5, sound: "whoosh", changes: {} },
      { id: uid(), hold: 2.3, changes: { [rule.id]: { visible: true } } },
    ],
    spring: "smooth",
    stagger: 0.06,
  };
}

function buildChecklist(existing: StageScene): StageScene {
  const w = existing.width || 1920;
  const x = Math.round(w * 0.08);
  const items = ["1. Capture clean 60fps footage", "2. Polish with AI Director", "3. Export in 16:9 & 9:16"];

  const elements: StageElement[] = items.map((label, idx) => ({
    id: uid(),
    kind: "text",
    name: `Step ${idx + 1}`,
    fit: "hug",
    textLook: {
      fontFamily: "inter-semibold",
      fontSize: 34,
      backgroundColor: "rgba(15, 23, 42, 0.85)",
      cornerStyle: "rounded",
      paddingX: 28,
      paddingY: 18,
    },
    enter: { dx: -40, dy: 0, scale: 0.94, blur: 6 },
    props: defaultStageProps({
      x,
      y: Math.round(STAGE_HEIGHT * 0.24) + idx * 108,
      width: 680,
      height: 76,
      text: label,
      color: "#f8fafc",
      visible: idx === 0,
    }),
  }));

  return {
    ...existing,
    name: "3-Step Tutorial Checklist",
    background: { kind: "none" },
    elements,
    beats: [
      { id: uid(), hold: 1.0, sound: "pop", changes: {} },
      { id: uid(), hold: 1.0, sound: "pop", changes: { [elements[1].id]: { visible: true } } },
      { id: uid(), hold: 1.8, sound: "pop", changes: { [elements[2].id]: { visible: true } } },
    ],
    spring: "snappy",
    stagger: 0.05,
  };
}

export const CREATOR_MOTION_PRESETS: CreatorMotionPreset[] = [
  {
    id: "glass-lower-third",
    name: "Glass Lower Third",
    tag: "Lower Third",
    description: "Transparent frosted speaker name + role bar that glides in over your footage.",
    transparent: true,
    accent: "#38bdf8",
    build: buildLowerThird,
  },
  {
    id: "feature-callout",
    name: "Feature Callout",
    tag: "Callout",
    description: "Floating highlighted pro-tip card to spotlight buttons or UI moments.",
    transparent: true,
    accent: "#7dd3fc",
    build: buildFeatureCallout,
  },
  {
    id: "kinetic-stat",
    name: "Kinetic Stat Card",
    tag: "Counter",
    description: "Bouncy oversized metric (+240%) with tabular digits and subtitle reveal.",
    transparent: true,
    accent: "#34d399",
    build: buildKineticStat,
  },
  {
    id: "subscribe-pill",
    name: "Subscribe CTA Pill",
    tag: "Social",
    description: "Creator handle + animated SUBSCRIBE → SUBSCRIBED ✓ bar over video.",
    transparent: true,
    accent: "#ef4444",
    build: buildSubscribePill,
  },
  {
    id: "chapter-divider",
    name: "Editorial Chapter Card",
    tag: "Title",
    description: "Bold section title card with staggered word reveal and amber rule.",
    transparent: false,
    accent: "#fbbf24",
    build: buildChapterDivider,
  },
  {
    id: "tutorial-checklist",
    name: "3-Step Checklist",
    tag: "Tutorial",
    description: "Progressive 3-step transparent overlay list for walkthroughs & courses.",
    transparent: true,
    accent: "#a78bfa",
    build: buildChecklist,
  },
];
