// components/whiteboard/WhiteboardAnimationPanel.tsx
//
// PowerPoint / Keynote-grade Slide Transitions & Object Animations Studio for Whiteboard.
// Lets creators add, preview live, customize, reorder, and auto-stagger all 24 Slide Transitions
// and all 27 Object Animations (Entrance, Emphasis, Exit, and Motion Paths) on any slide or
// element they design — fully persisted on WhiteboardNode and played identically in Present Mode.

import React, { useMemo, useState } from "react";
import {
  IoArrowDown,
  IoArrowUp,
  IoClose,
  IoPlay,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import {
  isArtboardNode,
  WhiteboardAnimCategory,
  WhiteboardAnimEffect,
  WhiteboardNode,
  WhiteboardNodeAnimation,
  WhiteboardSlideTransition,
  WhiteboardSlideTransitionType,
} from "../../utils/whiteboardTypes";

interface WhiteboardAnimationPanelProps {
  /** Active slide artboard frame (or undefined on a frameless whiteboard canvas). */
  activeSlideFrame?: WhiteboardNode;
  /** All slide frames on the active page (for "Apply to All Slides"). */
  allSlideFrames: WhiteboardNode[];
  /** All visible nodes belonging to the active slide (excluding the artboard frame itself). */
  slideContentNodes: WhiteboardNode[];
  /** Currently selected non-artboard nodes on the canvas. */
  selectedNodes: WhiteboardNode[];
  /** Whether another right-side panel (e.g. Style Panel or Layer Panel) is already docked. */
  offsetRight?: boolean;
  onSelectNode: (nodeId: string) => void;
  onUpdateNode: (before: WhiteboardNode, after: WhiteboardNode) => void;
  onBatchUpdateNodes: (before: WhiteboardNode[], after: WhiteboardNode[]) => void;
  onPreviewTransition: (transition: WhiteboardSlideTransition) => void;
  onPreviewNodeAnimation: (nodeId: string, anim: WhiteboardNodeAnimation) => void;
  onPreviewSlideSequence: () => void;
  onClose: () => void;
}

const TRANSITION_GROUPS: {
  label: string;
  items: { type: WhiteboardSlideTransitionType; label: string; hasDir?: "cardinal" | "inout" | "axis" }[];
}[] = [
  {
    label: "Subtle",
    items: [
      { type: "none", label: "None" },
      { type: "cut", label: "Cut" },
      { type: "fade", label: "Fade" },
      { type: "fadeBlack", label: "Fade Black" },
      { type: "dissolve", label: "Dissolve" },
      { type: "flash", label: "Flash" },
    ],
  },
  {
    label: "Directional",
    items: [
      { type: "push", label: "Push", hasDir: "cardinal" },
      { type: "cover", label: "Cover", hasDir: "cardinal" },
      { type: "uncover", label: "Uncover", hasDir: "cardinal" },
      { type: "wipe", label: "Wipe", hasDir: "cardinal" },
      { type: "split", label: "Split", hasDir: "axis" },
      { type: "blinds", label: "Blinds", hasDir: "cardinal" },
    ],
  },
  {
    label: "3D & Motion",
    items: [
      { type: "morph", label: "Morph", hasDir: "inout" },
      { type: "zoom", label: "Zoom", hasDir: "inout" },
      { type: "flythrough", label: "Flythrough", hasDir: "inout" },
      { type: "cube", label: "3D Cube", hasDir: "cardinal" },
      { type: "flip", label: "3D Flip", hasDir: "cardinal" },
      { type: "rotate", label: "Rotate", hasDir: "cardinal" },
      { type: "pageCurl", label: "Page Curl", hasDir: "cardinal" },
    ],
  },
  {
    label: "Geometric",
    items: [
      { type: "circle", label: "Circle" },
      { type: "diamond", label: "Diamond" },
      { type: "wheel", label: "Wheel" },
      { type: "curtains", label: "Curtains", hasDir: "axis" },
      { type: "doors", label: "Doors", hasDir: "axis" },
    ],
  },
];

const ENTRANCE_EFFECTS: {
  effect: WhiteboardAnimEffect;
  label: string;
  defaultDir?: WhiteboardNodeAnimation["direction"];
  defaultDur?: number;
}[] = [
  { effect: "appear", label: "Appear", defaultDur: 40 },
  { effect: "fade", label: "Fade", defaultDur: 500 },
  { effect: "fly", label: "Fly In", defaultDir: "down", defaultDur: 550 },
  { effect: "float", label: "Float In", defaultDir: "up", defaultDur: 650 },
  { effect: "wipe", label: "Wipe", defaultDir: "right", defaultDur: 550 },
  { effect: "split", label: "Split", defaultDir: "horizontal", defaultDur: 550 },
  { effect: "zoom", label: "Zoom", defaultDur: 500 },
  { effect: "growTurn", label: "Grow & Turn", defaultDur: 650 },
  { effect: "bounce", label: "Bounce", defaultDur: 850 },
  { effect: "swivel", label: "Swivel", defaultDur: 700 },
  { effect: "flip", label: "3D Flip", defaultDur: 650 },
  { effect: "circle", label: "Circle", defaultDur: 550 },
  { effect: "diamond", label: "Diamond", defaultDur: 550 },
  { effect: "wheel", label: "Wheel", defaultDur: 650 },
  { effect: "blinds", label: "Blinds", defaultDur: 550 },
  { effect: "stretch", label: "Stretch", defaultDur: 500 },
  { effect: "compress", label: "Compress", defaultDur: 500 },
  { effect: "spiral", label: "Spiral In", defaultDur: 800 },
  { effect: "dissolve", label: "Dissolve", defaultDur: 600 },
];

const EMPHASIS_EFFECTS: {
  effect: WhiteboardAnimEffect;
  label: string;
  defaultDur?: number;
  extra?: Partial<WhiteboardNodeAnimation>;
}[] = [
  { effect: "pulse", label: "Pulse", defaultDur: 600 },
  { effect: "growShrink", label: "Grow / Shrink", defaultDur: 650, extra: { scaleByX: 1.22, scaleByY: 1.22, autoReverse: true } },
  { effect: "spin", label: "Spin 360°", defaultDur: 900, extra: { rotateByDeg: 360 } },
  { effect: "teeter", label: "Teeter", defaultDur: 650 },
  { effect: "wave", label: "Wave", defaultDur: 700 },
  { effect: "colorPulse", label: "Glow Pulse", defaultDur: 750, extra: { colorTo: "#3b82f6" } },
  { effect: "transparency", label: "Dim / Fade", defaultDur: 550, extra: { opacityTo: 0.45 } },
];

const EXIT_EFFECTS: {
  effect: WhiteboardAnimEffect;
  label: string;
  defaultDir?: WhiteboardNodeAnimation["direction"];
  defaultDur?: number;
}[] = [
  { effect: "appear", label: "Disappear", defaultDur: 40 },
  { effect: "fade", label: "Fade Out", defaultDur: 450 },
  { effect: "fly", label: "Fly Out", defaultDir: "down", defaultDur: 550 },
  { effect: "float", label: "Float Out", defaultDir: "down", defaultDur: 600 },
  { effect: "wipe", label: "Wipe Out", defaultDir: "left", defaultDur: 500 },
  { effect: "split", label: "Split Out", defaultDir: "horizontal", defaultDur: 500 },
  { effect: "zoom", label: "Zoom Out", defaultDur: 450 },
  { effect: "growTurn", label: "Shrink & Turn", defaultDur: 600 },
  { effect: "bounce", label: "Bounce Out", defaultDur: 750 },
  { effect: "swivel", label: "Swivel Out", defaultDur: 650 },
  { effect: "flip", label: "3D Flip Out", defaultDur: 600 },
  { effect: "circle", label: "Circle Out", defaultDur: 500 },
  { effect: "diamond", label: "Diamond Out", defaultDur: 500 },
  { effect: "dissolve", label: "Dissolve Out", defaultDur: 550 },
];

function sampleCurvePoints(fn: (t: number) => { dx: number; dy: number }, steps = 16): { dx: number; dy: number }[] {
  const pts: { dx: number; dy: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = fn(i / steps);
    pts.push({ dx: Math.round(p.dx * 10) / 10, dy: Math.round(p.dy * 10) / 10 });
  }
  return pts;
}

const MOTION_PRESETS: { id: string; label: string; durationMs: number; build: () => { dx: number; dy: number }[] }[] = [
  { id: "right", label: "Move Right", durationMs: 800, build: () => sampleCurvePoints((t) => ({ dx: 220 * t, dy: 0 }), 8) },
  { id: "left", label: "Move Left", durationMs: 800, build: () => sampleCurvePoints((t) => ({ dx: -220 * t, dy: 0 }), 8) },
  { id: "up", label: "Move Up", durationMs: 800, build: () => sampleCurvePoints((t) => ({ dx: 0, dy: -160 * t }), 8) },
  { id: "down", label: "Move Down", durationMs: 800, build: () => sampleCurvePoints((t) => ({ dx: 0, dy: 160 * t }), 8) },
  {
    id: "arcRight",
    label: "Arc Right",
    durationMs: 950,
    build: () => sampleCurvePoints((t) => ({ dx: 240 * t, dy: -90 * Math.sin(Math.PI * t) }), 18),
  },
  {
    id: "arcDown",
    label: "Arc Dip",
    durationMs: 950,
    build: () => sampleCurvePoints((t) => ({ dx: 240 * t, dy: 90 * Math.sin(Math.PI * t) }), 18),
  },
  {
    id: "sCurve",
    label: "S-Curve",
    durationMs: 1100,
    build: () => sampleCurvePoints((t) => ({ dx: 260 * t, dy: 65 * Math.sin(2 * Math.PI * t) }), 20),
  },
  {
    id: "orbit",
    label: "Orbit Loop",
    durationMs: 1400,
    build: () =>
      sampleCurvePoints((t) => {
        const a = 2 * Math.PI * t;
        return { dx: 70 * (1 - Math.cos(a)), dy: 55 * Math.sin(a) };
      }, 24),
  },
  {
    id: "diagRise",
    label: "Diagonal Rise",
    durationMs: 850,
    build: () => sampleCurvePoints((t) => ({ dx: 200 * t, dy: -120 * t }), 10),
  },
  {
    id: "bouncePath",
    label: "Hop Path",
    durationMs: 1100,
    build: () => sampleCurvePoints((t) => ({ dx: 240 * t, dy: -75 * Math.abs(Math.sin(2 * Math.PI * t)) * (1 - 0.35 * t) }), 24),
  },
];

const DIRECTIONAL_EFFECTS = new Set<WhiteboardAnimEffect>(["fly", "float", "wipe", "split"]);

function nodeDisplayLabel(node: WhiteboardNode): string {
  const txt = (node.text ?? "").replace(/\s+/g, " ").trim();
  if (txt) return txt.length > 26 ? `${txt.slice(0, 26)}…` : txt;
  return node.shapeType.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
}

function categoryAccent(cat: WhiteboardAnimCategory): { bg: string; text: string; label: string } {
  switch (cat) {
    case "entrance":
      return { bg: "bg-emerald-500/15", text: "text-emerald-600 dark:text-emerald-400", label: "In" };
    case "emphasis":
      return { bg: "bg-amber-500/15", text: "text-amber-600 dark:text-amber-400", label: "Emph" };
    case "exit":
      return { bg: "bg-rose-500/15", text: "text-rose-600 dark:text-rose-400", label: "Out" };
    case "motion":
      return { bg: "bg-blue-500/15", text: "text-blue-600 dark:text-blue-400", label: "Path" };
  }
}

/** Recomputes sequential `clickStep` and `order` cleanly across all animations on the slide. */
function recomputeSlideBuildSteps(
  entries: { nodeId: string; anim: WhiteboardNodeAnimation }[]
): { nodeId: string; anim: WhiteboardNodeAnimation }[] {
  let step = 0;
  return entries.map((entry, idx) => {
    if (entry.anim.trigger === "onClick") {
      step += 1;
    }
    return {
      nodeId: entry.nodeId,
      anim: {
        ...entry.anim,
        clickStep: step,
        order: idx,
      },
    };
  });
}

const WhiteboardAnimationPanel: React.FC<WhiteboardAnimationPanelProps> = ({
  activeSlideFrame,
  allSlideFrames,
  slideContentNodes,
  selectedNodes,
  offsetRight = false,
  onSelectNode,
  onUpdateNode,
  onBatchUpdateNodes,
  onPreviewTransition,
  onPreviewNodeAnimation,
  onPreviewSlideSequence,
  onClose,
}) => {
  const nonArtboardSelected = useMemo(() => selectedNodes.filter((n) => !isArtboardNode(n)), [selectedNodes]);
  const [tab, setTab] = useState<"transition" | "object">(() =>
    nonArtboardSelected.length > 0 ? "object" : activeSlideFrame ? "transition" : "object"
  );
  const [animCat, setAnimCat] = useState<WhiteboardAnimCategory>("entrance");
  const [expandedAnimId, setExpandedAnimId] = useState<string | null>(null);

  const curTransition: WhiteboardSlideTransition = activeSlideFrame?.slideTransition ?? {
    type: "none",
    durationMs: 600,
    advanceOnClick: true,
  };

  const activeTransMeta = useMemo(() => {
    for (const grp of TRANSITION_GROUPS) {
      const hit = grp.items.find((i) => i.type === curTransition.type);
      if (hit) return hit;
    }
    return TRANSITION_GROUPS[0].items[0];
  }, [curTransition.type]);

  // Flat ordered animation list for the active slide
  const slideTimeline = useMemo(() => {
    const flat: { node: WhiteboardNode; anim: WhiteboardNodeAnimation }[] = [];
    for (const n of slideContentNodes) {
      if (!n.animations || n.animations.length === 0) continue;
      for (const a of n.animations) {
        flat.push({ node: n, anim: a });
      }
    }
    flat.sort((a, b) => a.anim.clickStep - b.anim.clickStep || a.anim.order - b.anim.order);
    return flat;
  }, [slideContentNodes]);

  const commitTransition = (patch: Partial<WhiteboardSlideTransition>, shouldPreview = false) => {
    if (!activeSlideFrame) return;
    const next: WhiteboardSlideTransition = {
      ...curTransition,
      ...patch,
    };
    const updated: WhiteboardNode = {
      ...activeSlideFrame,
      slideTransition: next.type === "none" ? undefined : next,
      updatedAt: Date.now(),
    };
    onUpdateNode(activeSlideFrame, updated);
    if (shouldPreview && next.type !== "none") {
      onPreviewTransition(next);
    }
  };

  const handleApplyTransitionToAll = () => {
    if (allSlideFrames.length === 0) return;
    const now = Date.now();
    const after = allSlideFrames.map((f) => ({
      ...f,
      slideTransition: curTransition.type === "none" ? undefined : { ...curTransition },
      updatedAt: now,
    }));
    onBatchUpdateNodes(allSlideFrames, after);
  };

  const commitTimelineEntries = (nextFlat: { nodeId: string; anim: WhiteboardNodeAnimation }[]) => {
    const normalized = recomputeSlideBuildSteps(nextFlat);
    const byNode = new Map<string, WhiteboardNodeAnimation[]>();
    for (const item of normalized) {
      const list = byNode.get(item.nodeId);
      if (list) list.push(item.anim);
      else byNode.set(item.nodeId, [item.anim]);
    }
    const before: WhiteboardNode[] = [];
    const after: WhiteboardNode[] = [];
    const now = Date.now();
    for (const n of slideContentNodes) {
      const nextAnims = byNode.get(n.id);
      const hadAnims = (n.animations?.length ?? 0) > 0;
      const hasAnims = (nextAnims?.length ?? 0) > 0;
      if (!hadAnims && !hasAnims) continue;
      if (JSON.stringify(n.animations ?? []) === JSON.stringify(nextAnims ?? [])) continue;
      before.push(n);
      after.push({
        ...n,
        animations: nextAnims && nextAnims.length > 0 ? nextAnims : undefined,
        updatedAt: now,
      });
    }
    if (before.length === 1) onUpdateNode(before[0], after[0]);
    else if (before.length > 1) onBatchUpdateNodes(before, after);
  };

  const handleAddObjectAnimation = (
    category: WhiteboardAnimCategory,
    effect: WhiteboardAnimEffect,
    opts?: {
      direction?: WhiteboardNodeAnimation["direction"];
      durationMs?: number;
      extra?: Partial<WhiteboardNodeAnimation>;
      motionPath?: { dx: number; dy: number }[];
    }
  ) => {
    if (nonArtboardSelected.length === 0) return;
    const baseEntries = slideTimeline.map((t) => ({ nodeId: t.node.id, anim: t.anim }));
    const created: { nodeId: string; anim: WhiteboardNodeAnimation }[] = [];

    nonArtboardSelected.forEach((node, idx) => {
      const anim: WhiteboardNodeAnimation = {
        id: crypto.randomUUID(),
        category,
        effect,
        direction: opts?.direction,
        trigger: idx === 0 ? "onClick" : "withPrevious",
        clickStep: 1,
        order: baseEntries.length + idx,
        delayMs: idx > 0 ? idx * 80 : 0,
        durationMs: opts?.durationMs ?? 550,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        motionPath: opts?.motionPath,
        ...(opts?.extra ?? {}),
      };
      created.push({ nodeId: node.id, anim });
    });

    commitTimelineEntries([...baseEntries, ...created]);
    if (created.length > 0) {
      setExpandedAnimId(created[0].anim.id);
      for (const c of created) {
        onPreviewNodeAnimation(c.nodeId, c.anim);
      }
    }
  };

  const handleUpdateAnim = (animId: string, patch: Partial<WhiteboardNodeAnimation>, preview = false) => {
    const nextFlat = slideTimeline.map((t) =>
      t.anim.id === animId ? { nodeId: t.node.id, anim: { ...t.anim, ...patch } } : { nodeId: t.node.id, anim: t.anim }
    );
    commitTimelineEntries(nextFlat);
    if (preview) {
      const target = nextFlat.find((f) => f.anim.id === animId);
      if (target) onPreviewNodeAnimation(target.nodeId, target.anim);
    }
  };

  const handleMoveAnim = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= slideTimeline.length) return;
    const arr = slideTimeline.map((t) => ({ nodeId: t.node.id, anim: t.anim }));
    const [moved] = arr.splice(index, 1);
    arr.splice(nextIdx, 0, moved);
    commitTimelineEntries(arr);
  };

  const handleDeleteAnim = (animId: string) => {
    const nextFlat = slideTimeline
      .filter((t) => t.anim.id !== animId)
      .map((t) => ({ nodeId: t.node.id, anim: t.anim }));
    if (expandedAnimId === animId) setExpandedAnimId(null);
    commitTimelineEntries(nextFlat);
  };

  const handleAutoStaggerSlide = () => {
    // Sort slide elements in clean reading order (top-to-bottom, left-to-right) and assign
    // crisp Float In / Fade animations!
    const candidates = slideContentNodes
      .filter((n) => !n.locked && !isArtboardNode(n))
      .sort((a, b) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x);
    if (candidates.length === 0) return;

    const entries: { nodeId: string; anim: WhiteboardNodeAnimation }[] = candidates.map((n, idx) => ({
      nodeId: n.id,
      anim: {
        id: crypto.randomUUID(),
        category: "entrance",
        effect: idx === 0 ? "fade" : "float",
        direction: idx === 0 ? undefined : "up",
        trigger: idx === 0 ? "withPrevious" : "onClick",
        clickStep: idx === 0 ? 0 : idx,
        order: idx,
        delayMs: 0,
        durationMs: 520,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    }));
    commitTimelineEntries(entries);
    setTimeout(() => onPreviewSlideSequence(), 50);
  };

  const handleClearSlideAnimations = () => {
    commitTimelineEntries([]);
    setExpandedAnimId(null);
  };

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute top-14 ${offsetRight ? "right-[292px]" : "right-3"} bottom-[calc(var(--docker-height,56px)+52px)] w-[288px] rounded-2xl bg-white/97 dark:bg-[#14161b]/97 backdrop-blur-md border border-neutral-200/90 dark:border-white/[0.09] shadow-2xl flex flex-col overflow-hidden z-30 text-neutral-800 dark:text-neutral-200 select-none`}
    >
      {/* Header */}
      <div className="shrink-0 px-3.5 py-2.5 border-b border-neutral-200/70 dark:border-white/[0.07] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-6 h-6 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
            <IoSparklesOutline size={13} />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-neutral-900 dark:text-white truncate">Animate &amp; Transitions</p>
            <p className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">
              {activeSlideFrame?.text || "Active Canvas"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Close Animate panel"
          className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-400 hover:text-neutral-800 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/10 transition-colors"
        >
          <IoClose size={14} />
        </button>
      </div>

      {/* Main Mode Tabs: Slide Transition | Object Build */}
      <div className="shrink-0 px-3 pt-2.5 pb-2 border-b border-neutral-100 dark:border-white/[0.06]">
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-neutral-100 dark:bg-white/[0.06]">
          <button
            type="button"
            onClick={() => setTab("transition")}
            className={`h-7 rounded-md text-[11px] font-semibold transition-colors ${
              tab === "transition"
                ? "bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-xs"
                : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
            }`}
          >
            Slide Transition
          </button>
          <button
            type="button"
            onClick={() => setTab("object")}
            className={`h-7 rounded-md text-[11px] font-semibold transition-colors flex items-center justify-center gap-1 ${
              tab === "object"
                ? "bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white shadow-xs"
                : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
            }`}
          >
            <span>Animations</span>
            {slideTimeline.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-blue-600/15 text-blue-600 dark:text-blue-400 text-[10px] font-mono tabular-nums">
                {slideTimeline.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto overscroll-contain p-3 flex flex-col gap-3.5">
        {tab === "transition" ? (
          !activeSlideFrame ? (
            <div className="rounded-xl border border-dashed border-neutral-200 dark:border-white/10 p-4 text-center">
              <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">No slide frame selected</p>
              <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-1">
                Add a Slide Frame (Artboard) or open a slide deck to set per-slide PowerPoint transitions.
              </p>
            </div>
          ) : (
            <>
              {/* Live Preview + Apply All */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={curTransition.type === "none"}
                  onClick={() => onPreviewTransition(curTransition)}
                  className="h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
                >
                  <IoPlay size={12} /> Preview
                </button>
                <button
                  type="button"
                  disabled={allSlideFrames.length <= 1}
                  onClick={handleApplyTransitionToAll}
                  title={`Apply "${activeTransMeta.label}" transition to all ${allSlideFrames.length} slides`}
                  className="h-8 px-2.5 rounded-lg border border-neutral-200 dark:border-white/12 bg-neutral-50 dark:bg-white/[0.05] hover:bg-neutral-100 dark:hover:bg-white/[0.1] text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-colors disabled:opacity-40"
                >
                  Apply to All ({allSlideFrames.length})
                </button>
              </div>

              {/* Duration & Direction Controls */}
              {curTransition.type !== "none" && (
                <div className="rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] p-2.5 flex flex-col gap-2.5">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-neutral-600 dark:text-neutral-300">Duration</span>
                      <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                        {(curTransition.durationMs / 1000).toFixed(2)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={200}
                      max={2000}
                      step={50}
                      value={curTransition.durationMs}
                      onChange={(e) => commitTransition({ durationMs: Number(e.target.value) })}
                      className="w-full h-1 accent-blue-600"
                    />
                  </div>

                  {activeTransMeta.hasDir && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">Direction</span>
                      <div className="grid grid-cols-4 gap-1">
                        {(activeTransMeta.hasDir === "cardinal"
                          ? (["left", "right", "up", "down"] as const)
                          : activeTransMeta.hasDir === "axis"
                            ? (["horizontal", "vertical"] as const)
                            : (["in", "out"] as const)
                        ).map((dir) => (
                          <button
                            key={dir}
                            type="button"
                            onClick={() => commitTransition({ direction: dir }, true)}
                            className={`h-6 rounded-md text-[10.5px] font-medium capitalize transition-colors border ${
                              (curTransition.direction ?? (activeTransMeta.hasDir === "cardinal" ? "left" : activeTransMeta.hasDir === "axis" ? "horizontal" : "in")) === dir
                                ? "bg-blue-600 text-white border-blue-600"
                                : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-white/10 text-neutral-600 dark:text-neutral-300 hover:border-blue-400"
                            }`}
                          >
                            {dir}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-neutral-600 dark:text-neutral-300">Auto-advance</span>
                      <span className="font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                        {curTransition.advanceAfterMs ? `${(curTransition.advanceAfterMs / 1000).toFixed(1)}s` : "On click"}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={15000}
                      step={500}
                      value={curTransition.advanceAfterMs ?? 0}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        commitTransition({ advanceAfterMs: v > 0 ? v : undefined });
                      }}
                      className="w-full h-1 accent-blue-600"
                    />
                  </div>
                </div>
              )}

              {/* Transition Gallery */}
              {TRANSITION_GROUPS.map((grp) => (
                <div key={grp.label} className="flex flex-col gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    {grp.label}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {grp.items.map((item) => {
                      const active = curTransition.type === item.type;
                      return (
                        <button
                          key={item.type}
                          type="button"
                          onClick={() =>
                            commitTransition(
                              {
                                type: item.type,
                                direction:
                                  item.hasDir === "cardinal"
                                    ? curTransition.direction ?? "left"
                                    : item.hasDir === "axis"
                                      ? "horizontal"
                                      : item.hasDir === "inout"
                                        ? "in"
                                        : undefined,
                              },
                              true
                            )
                          }
                          className={`h-8 px-1.5 rounded-lg text-[11px] font-medium truncate border transition-all ${
                            active
                              ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                              : "bg-white dark:bg-white/[0.04] border-neutral-200/80 dark:border-white/[0.08] text-neutral-700 dark:text-neutral-200 hover:border-blue-400 dark:hover:border-blue-500"
                          }`}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </>
          )
        ) : (
          <>
            {/* Slide-level quick actions */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={slideTimeline.length === 0}
                onClick={onPreviewSlideSequence}
                className="flex-1 h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
              >
                <IoPlay size={12} /> Preview Slide
              </button>
              <button
                type="button"
                disabled={slideContentNodes.length === 0}
                onClick={handleAutoStaggerSlide}
                title="Auto-animate every element on this slide in reading order"
                className="h-8 px-2.5 rounded-lg border border-neutral-200 dark:border-white/12 bg-neutral-50 dark:bg-white/[0.05] hover:bg-neutral-100 dark:hover:bg-white/[0.1] text-xs font-medium text-neutral-700 dark:text-neutral-200 flex items-center gap-1 transition-colors disabled:opacity-40"
              >
                <IoSparklesOutline size={12} /> Auto-Build
              </button>
            </div>

            {/* Add Animation to Selected Element(s) */}
            <div className="rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                  Add to Selection
                </span>
                <span className="text-[10.5px] font-medium text-neutral-500 dark:text-neutral-400 truncate max-w-[140px]">
                  {nonArtboardSelected.length === 0
                    ? "Select an object"
                    : nonArtboardSelected.length === 1
                      ? nodeDisplayLabel(nonArtboardSelected[0])
                      : `${nonArtboardSelected.length} objects`}
                </span>
              </div>

              {/* 4 Category Pills */}
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    ["entrance", "In", "bg-emerald-600 text-white"],
                    ["emphasis", "Emph", "bg-amber-500 text-white"],
                    ["exit", "Out", "bg-rose-600 text-white"],
                    ["motion", "Path", "bg-blue-600 text-white"],
                  ] as [WhiteboardAnimCategory, string, string][]
                ).map(([cat, label, activeCls]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setAnimCat(cat)}
                    className={`h-6 rounded-md text-[10.5px] font-semibold transition-colors ${
                      animCat === cat
                        ? activeCls
                        : "bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 border border-neutral-200 dark:border-white/10"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {nonArtboardSelected.length === 0 ? (
                <p className="text-[11px] text-neutral-400 dark:text-neutral-500 py-1.5 text-center">
                  Click any text, shape, equation, chart, or image on the slide to add animations.
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-1 max-h-40 overflow-y-auto pr-0.5">
                  {animCat === "entrance" &&
                    ENTRANCE_EFFECTS.map((item) => (
                      <button
                        key={item.effect}
                        type="button"
                        onClick={() =>
                          handleAddObjectAnimation("entrance", item.effect, {
                            direction: item.defaultDir,
                            durationMs: item.defaultDur,
                          })
                        }
                        className="h-7 px-1.5 rounded-md text-[10.5px] font-medium truncate bg-white dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-white/10 hover:border-emerald-500 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  {animCat === "emphasis" &&
                    EMPHASIS_EFFECTS.map((item) => (
                      <button
                        key={item.effect}
                        type="button"
                        onClick={() =>
                          handleAddObjectAnimation("emphasis", item.effect, {
                            durationMs: item.defaultDur,
                            extra: item.extra,
                          })
                        }
                        className="h-7 px-1.5 rounded-md text-[10.5px] font-medium truncate bg-white dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-white/10 hover:border-amber-500 hover:text-amber-700 dark:hover:text-amber-300 transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  {animCat === "exit" &&
                    EXIT_EFFECTS.map((item) => (
                      <button
                        key={item.effect}
                        type="button"
                        onClick={() =>
                          handleAddObjectAnimation("exit", item.effect, {
                            direction: item.defaultDir,
                            durationMs: item.defaultDur,
                          })
                        }
                        className="h-7 px-1.5 rounded-md text-[10.5px] font-medium truncate bg-white dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-white/10 hover:border-rose-500 hover:text-rose-700 dark:hover:text-rose-300 transition-colors"
                      >
                        {item.label}
                      </button>
                    ))}
                  {animCat === "motion" &&
                    MOTION_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          handleAddObjectAnimation("motion", "motionPath", {
                            durationMs: preset.durationMs,
                            motionPath: preset.build(),
                          })
                        }
                        className="h-7 px-1.5 rounded-md text-[10.5px] font-medium truncate bg-white dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-white/10 hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                </div>
              )}
            </div>

            {/* Slide Build Order (Animation Pane) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                  Build Order ({slideTimeline.length})
                </span>
                {slideTimeline.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearSlideAnimations}
                    className="text-[10.5px] font-medium text-rose-500 hover:underline"
                  >
                    Clear all
                  </button>
                )}
              </div>

              {slideTimeline.length === 0 ? (
                <div className="rounded-xl border border-dashed border-neutral-200 dark:border-white/10 p-3.5 text-center text-[11px] text-neutral-400 dark:text-neutral-500">
                  No object animations on this slide yet. Select an object above or click <strong>Auto-Build</strong>.
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {slideTimeline.map(({ node, anim }, idx) => {
                    const accent = categoryAccent(anim.category);
                    const isOpen = expandedAnimId === anim.id;
                    const isDirectional = DIRECTIONAL_EFFECTS.has(anim.effect);
                    return (
                      <div
                        key={anim.id}
                        className={`rounded-xl border transition-colors ${
                          isOpen
                            ? "border-blue-500/60 bg-blue-50/40 dark:bg-blue-500/[0.06]"
                            : "border-neutral-200/80 dark:border-white/[0.08] bg-white dark:bg-white/[0.03]"
                        }`}
                      >
                        <div
                          onClick={() => {
                            onSelectNode(node.id);
                            setExpandedAnimId((prev) => (prev === anim.id ? null : anim.id));
                          }}
                          className="flex items-center gap-1.5 px-2 py-1.5 cursor-pointer"
                        >
                          <span className="w-5 h-5 rounded-md bg-neutral-100 dark:bg-white/10 text-[10px] font-mono font-semibold flex items-center justify-center shrink-0 text-neutral-600 dark:text-neutral-300">
                            {anim.trigger === "onClick" ? anim.clickStep : anim.trigger === "afterPrevious" ? "↳" : "═"}
                          </span>
                          <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold shrink-0 ${accent.bg} ${accent.text}`}>
                            {accent.label}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-semibold text-neutral-800 dark:text-neutral-100 truncate">
                              {nodeDisplayLabel(node)}
                            </p>
                            <p className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate capitalize">
                              {anim.effect} · {(anim.durationMs / 1000).toFixed(2)}s
                            </p>
                          </div>
                          <button
                            type="button"
                            title="Preview animation"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPreviewNodeAnimation(node.id, anim);
                            }}
                            className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-400 hover:text-blue-600 hover:bg-blue-500/10"
                          >
                            <IoPlay size={11} />
                          </button>
                          <button
                            type="button"
                            title="Remove animation"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteAnim(anim.id);
                            }}
                            className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-400 hover:text-rose-500 hover:bg-rose-500/10"
                          >
                            <IoTrashOutline size={12} />
                          </button>
                        </div>

                        {isOpen && (
                          <div className="px-2.5 pb-2.5 pt-1 border-t border-neutral-200/60 dark:border-white/[0.06] flex flex-col gap-2 text-[11px]">
                            {/* Trigger & Reorder */}
                            <div className="flex items-center gap-1">
                              <select
                                value={anim.trigger}
                                onChange={(e) =>
                                  handleUpdateAnim(anim.id, {
                                    trigger: e.target.value as WhiteboardNodeAnimation["trigger"],
                                  })
                                }
                                className="flex-1 h-7 px-2 rounded-md border border-neutral-200 dark:border-white/10 bg-white dark:bg-neutral-800 text-[11px] outline-none"
                              >
                                <option value="onClick">Start: On Click</option>
                                <option value="withPrevious">Start: With Previous</option>
                                <option value="afterPrevious">Start: After Previous</option>
                              </select>
                              <button
                                type="button"
                                disabled={idx === 0}
                                title="Move earlier"
                                onClick={() => handleMoveAnim(idx, -1)}
                                className="w-7 h-7 rounded-md border border-neutral-200 dark:border-white/10 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/10 disabled:opacity-35"
                              >
                                <IoArrowUp size={12} />
                              </button>
                              <button
                                type="button"
                                disabled={idx === slideTimeline.length - 1}
                                title="Move later"
                                onClick={() => handleMoveAnim(idx, 1)}
                                className="w-7 h-7 rounded-md border border-neutral-200 dark:border-white/10 flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/10 disabled:opacity-35"
                              >
                                <IoArrowDown size={12} />
                              </button>
                            </div>

                            {isDirectional && (
                              <div className="grid grid-cols-4 gap-1">
                                {(anim.effect === "split"
                                  ? (["horizontal", "vertical"] as const)
                                  : (["left", "right", "up", "down"] as const)
                                ).map((d) => (
                                  <button
                                    key={d}
                                    type="button"
                                    onClick={() => handleUpdateAnim(anim.id, { direction: d }, true)}
                                    className={`h-6 rounded text-[10px] font-medium capitalize border ${
                                      (anim.direction ?? "down") === d
                                        ? "bg-blue-600 text-white border-blue-600"
                                        : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-white/10 text-neutral-600 dark:text-neutral-300"
                                    }`}
                                  >
                                    {d}
                                  </button>
                                ))}
                              </div>
                            )}

                            <div className="grid grid-cols-2 gap-2">
                              <label className="flex flex-col gap-0.5">
                                <span className="flex justify-between text-[10px] text-neutral-500">
                                  <span>Duration</span>
                                  <span className="font-mono">{(anim.durationMs / 1000).toFixed(2)}s</span>
                                </span>
                                <input
                                  type="range"
                                  min={100}
                                  max={3000}
                                  step={50}
                                  value={anim.durationMs}
                                  onChange={(e) => handleUpdateAnim(anim.id, { durationMs: Number(e.target.value) })}
                                  className="w-full h-1 accent-blue-600"
                                />
                              </label>
                              <label className="flex flex-col gap-0.5">
                                <span className="flex justify-between text-[10px] text-neutral-500">
                                  <span>Delay</span>
                                  <span className="font-mono">{(anim.delayMs / 1000).toFixed(2)}s</span>
                                </span>
                                <input
                                  type="range"
                                  min={0}
                                  max={3000}
                                  step={50}
                                  value={anim.delayMs}
                                  onChange={(e) => handleUpdateAnim(anim.id, { delayMs: Number(e.target.value) })}
                                  className="w-full h-1 accent-blue-600"
                                />
                              </label>
                            </div>

                            {anim.effect === "spin" && (
                              <div className="grid grid-cols-4 gap-1">
                                {[90, 180, 360, -360].map((deg) => (
                                  <button
                                    key={deg}
                                    type="button"
                                    onClick={() => handleUpdateAnim(anim.id, { rotateByDeg: deg }, true)}
                                    className={`h-6 rounded text-[10px] font-mono border ${
                                      (anim.rotateByDeg ?? 360) === deg
                                        ? "bg-amber-500 text-white border-amber-500"
                                        : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-white/10"
                                    }`}
                                  >
                                    {deg}°
                                  </button>
                                ))}
                              </div>
                            )}

                            {anim.effect === "growShrink" && (
                              <div className="grid grid-cols-4 gap-1">
                                {[0.75, 1.15, 1.3, 1.5].map((sc) => (
                                  <button
                                    key={sc}
                                    type="button"
                                    onClick={() => handleUpdateAnim(anim.id, { scaleByX: sc, scaleByY: sc }, true)}
                                    className={`h-6 rounded text-[10px] font-mono border ${
                                      Math.abs((anim.scaleByX ?? 1.22) - sc) < 0.03
                                        ? "bg-amber-500 text-white border-amber-500"
                                        : "bg-white dark:bg-neutral-800 border-neutral-200 dark:border-white/10"
                                    }`}
                                  >
                                    {Math.round(sc * 100)}%
                                  </button>
                                ))}
                              </div>
                            )}

                            <div className="flex items-center justify-between gap-2 pt-0.5">
                              <select
                                value={anim.repeatCount === "indefinite" ? "indefinite" : String(anim.repeatCount ?? 1)}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  handleUpdateAnim(anim.id, {
                                    repeatCount: v === "indefinite" ? "indefinite" : Number(v) > 1 ? Number(v) : undefined,
                                  });
                                }}
                                className="h-6 px-1.5 rounded border border-neutral-200 dark:border-white/10 bg-white dark:bg-neutral-800 text-[10.5px] outline-none"
                              >
                                <option value="1">Repeat: 1×</option>
                                <option value="2">Repeat: 2×</option>
                                <option value="3">Repeat: 3×</option>
                                <option value="indefinite">Repeat: Loop ∞</option>
                              </select>
                              <label className="flex items-center gap-1.5 text-[10.5px] text-neutral-600 dark:text-neutral-300 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(anim.autoReverse)}
                                  onChange={(e) => handleUpdateAnim(anim.id, { autoReverse: e.target.checked || undefined }, true)}
                                  className="accent-blue-600 w-3.5 h-3.5"
                                />
                                <span>Reverse</span>
                              </label>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default WhiteboardAnimationPanel;
