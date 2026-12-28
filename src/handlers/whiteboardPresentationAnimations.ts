// handlers/whiteboardPresentationAnimations.ts
//
// Pure Web Animations API keyframe & state engine for PowerPoint/Whiteboard presentation playback:
// - Computes per-slide click-build step counts (`0` = auto on slide entry, `1..N` = click steps)
// - Evaluates exact node visibility, persistent motion-path offsets, scale, rotation, and opacity
//   for any `currentBuildStep` (including stepping forward, stepping backward, and jumping directly)
// - Generates 60 fps GPU-composited Keyframe sequences for every PowerPoint Entrance, Emphasis,
//   Exit, Motion Path, and Slide Transition effect (including `withPrevious`, `afterPrevious`,
//   delays, repeatCount / indefinite loops, and autoReverse).

import type {
  WhiteboardNode,
  WhiteboardNodeAnimation,
  WhiteboardSlideTransition,
} from "../utils/whiteboardTypes";

export interface NodePresentationState {
  /** Whether the node should be hidden at the settled end of `currentBuildStep`. */
  hidden: boolean;
  /** Persistent CSS transform accumulated from completed motion paths, scale, and spin animations. */
  persistentTransform: string;
  /** Persistent opacity multiplier (e.g. from Transparency emphasis), or undefined if default. */
  persistentOpacity?: number;
  /** Animations scheduled to fire when arriving at `currentBuildStep` (ordered with exact start delays). */
  stepAnimations: ScheduledNodeAnimation[];
}

export interface ScheduledNodeAnimation {
  anim: WhiteboardNodeAnimation;
  /** Total start delay in ms within this click step (accounts for `afterPrevious` chaining + `delayMs`). */
  startOffsetMs: number;
}

/**
 * Returns the highest animation `clickStep` across all nodes on a slide (0 if no click-builds exist).
 */
export function getSlideMaxBuildStep(nodes: readonly WhiteboardNode[]): number {
  let maxStep = 0;
  for (const node of nodes) {
    if (!node.animations || node.animations.length === 0) continue;
    for (const anim of node.animations) {
      if (Number.isFinite(anim.clickStep) && anim.clickStep > maxStep) {
        maxStep = anim.clickStep;
      }
    }
  }
  return maxStep;
}

/**
 * Computes deterministic start offsets (ms) for every animation firing on `targetClickStep` across
 * the whole slide — properly chaining `afterPrevious` animations even when they target different
 * nodes on the same slide (just like PowerPoint's Animation Pane timeline!).
 */
export function scheduleSlideStepAnimations(
  nodes: readonly WhiteboardNode[],
  targetClickStep: number
): Map<string, ScheduledNodeAnimation[]> {
  type FlatEntry = { nodeId: string; anim: WhiteboardNodeAnimation };
  const flat: FlatEntry[] = [];
  for (const node of nodes) {
    if (!node.animations || node.animations.length === 0) continue;
    for (const anim of node.animations) {
      if (anim.clickStep === targetClickStep) {
        flat.push({ nodeId: node.id, anim });
      }
    }
  }
  flat.sort((a, b) => a.anim.order - b.anim.order);

  const byNode = new Map<string, ScheduledNodeAnimation[]>();
  let prevStartMs = 0;
  let prevEndMs = 0;

  for (let i = 0; i < flat.length; i++) {
    const { nodeId, anim } = flat[i];
    const baseDelay = Math.max(0, anim.delayMs || 0);
    const dur = Math.max(1, anim.durationMs || 500);
    const repeatFactor =
      typeof anim.repeatCount === "number" && anim.repeatCount > 1
        ? anim.repeatCount * (anim.autoReverse ? 2 : 1)
        : anim.autoReverse
          ? 2
          : 1;

    let startOffsetMs: number;
    if (i === 0 || anim.trigger === "onClick") {
      startOffsetMs = baseDelay;
    } else if (anim.trigger === "afterPrevious") {
      startOffsetMs = prevEndMs + baseDelay;
    } else {
      // withPrevious
      startOffsetMs = prevStartMs + baseDelay;
    }

    prevStartMs = startOffsetMs;
    prevEndMs = Math.max(prevEndMs, startOffsetMs + dur * repeatFactor);

    const list = byNode.get(nodeId);
    if (list) list.push({ anim, startOffsetMs });
    else byNode.set(nodeId, [{ anim, startOffsetMs }]);
  }

  return byNode;
}

/**
 * Evaluates a node's visibility & accumulated post-animation transform/opacity at `currentBuildStep`.
 */
export function computeNodePresentationState(
  node: WhiteboardNode,
  currentBuildStep: number,
  scheduledForStep?: ScheduledNodeAnimation[]
): NodePresentationState {
  const anims = node.animations;
  if (!anims || anims.length === 0) {
    return { hidden: false, persistentTransform: "", stepAnimations: [] };
  }

  const sorted = [...anims].sort((a, b) => a.clickStep - b.clickStep || a.order - b.order);

  // If the node's first visibility-changing animation is an Entrance, it starts hidden before that step.
  const firstVisAnim = sorted.find((a) => a.category === "entrance" || a.category === "exit");
  let visible = firstVisAnim ? firstVisAnim.category !== "entrance" : true;

  let accDx = 0;
  let accDy = 0;
  let accScaleX = 1;
  let accScaleY = 1;
  let accRotDeg = 0;
  let persistentOpacity: number | undefined;

  for (const anim of sorted) {
    if (anim.clickStep > currentBuildStep) break;

    if (anim.category === "entrance") {
      visible = true;
    } else if (anim.category === "exit") {
      visible = false;
    } else if (anim.category === "motion" && anim.motionPath && anim.motionPath.length > 0 && !anim.autoReverse) {
      const last = anim.motionPath[anim.motionPath.length - 1];
      accDx += last.dx;
      accDy += last.dy;
    } else if (anim.category === "emphasis" && !anim.autoReverse) {
      if (anim.effect === "growShrink") {
        accScaleX *= anim.scaleByX ?? 1.25;
        accScaleY *= anim.scaleByY ?? 1.25;
      } else if (anim.effect === "spin" && anim.repeatCount !== "indefinite") {
        const reps = typeof anim.repeatCount === "number" ? anim.repeatCount : 1;
        accRotDeg += (anim.rotateByDeg ?? 360) * reps;
      } else if (anim.effect === "transparency" && anim.opacityTo !== undefined) {
        persistentOpacity = Math.max(0.05, Math.min(1, anim.opacityTo));
      }
    }
  }

  const parts: string[] = [];
  if (Math.abs(accDx) > 0.25 || Math.abs(accDy) > 0.25) {
    parts.push(`translate3d(${accDx.toFixed(1)}px, ${accDy.toFixed(1)}px, 0)`);
  }
  if (Math.abs(accRotDeg) > 0.1) {
    parts.push(`rotate(${accRotDeg.toFixed(1)}deg)`);
  }
  if (Math.abs(accScaleX - 1) > 0.005 || Math.abs(accScaleY - 1) > 0.005) {
    parts.push(`scale(${accScaleX.toFixed(3)}, ${accScaleY.toFixed(3)})`);
  }

  return {
    hidden: !visible,
    persistentTransform: parts.join(" "),
    persistentOpacity,
    stepAnimations: scheduledForStep ?? [],
  };
}

function flyVector(
  direction: WhiteboardNodeAnimation["direction"],
  slideW: number,
  slideH: number,
  scale = 0.7
): { x: number; y: number } {
  const dx = Math.round(slideW * scale);
  const dy = Math.round(slideH * scale);
  switch (direction) {
    case "left":
      return { x: -dx, y: 0 };
    case "right":
      return { x: dx, y: 0 };
    case "up":
      return { x: 0, y: -dy };
    case "down":
      return { x: 0, y: dy };
    case "upLeft":
      return { x: -dx, y: -dy };
    case "upRight":
      return { x: dx, y: -dy };
    case "downLeft":
      return { x: -dx, y: dy };
    case "downRight":
      return { x: dx, y: dy };
    default:
      return { x: 0, y: dy };
  }
}

function wipeClipFrom(direction: WhiteboardNodeAnimation["direction"]): string {
  switch (direction) {
    case "left":
      return "inset(0 0 0 100%)";
    case "right":
      return "inset(0 100% 0 0)";
    case "up":
      return "inset(100% 0 0 0)";
    case "down":
      return "inset(0 0 100% 0)";
    default:
      return "inset(100% 0 0 0)";
  }
}

/**
 * Generates Web Animations API keyframes and timing options for any PowerPoint node animation
 * (Entrance, Emphasis, Exit, or Motion Path).
 */
export function buildNodeAnimationKeyframes(
  anim: WhiteboardNodeAnimation,
  slideW = 960,
  slideH = 540,
  startOffsetMs = 0
): { keyframes: Keyframe[]; options: KeyframeAnimationOptions } {
  const isExit = anim.category === "exit";
  const duration = Math.max(16, Math.min(15000, anim.durationMs || 500));
  const easing = anim.easing || "cubic-bezier(0.22, 1, 0.36, 1)";
  const iterations =
    anim.repeatCount === "indefinite"
      ? Infinity
      : typeof anim.repeatCount === "number" && anim.repeatCount > 0
        ? anim.repeatCount
        : 1;
  const direction: PlaybackDirection = anim.autoReverse ? "alternate" : "normal";

  let keyframes: Keyframe[] = [];

  if (anim.category === "motion" && anim.motionPath && anim.motionPath.length >= 2) {
    keyframes = anim.motionPath.map((pt) => ({
      transform: `translate3d(${pt.dx.toFixed(1)}px, ${pt.dy.toFixed(1)}px, 0)`,
    }));
  } else if (anim.category === "emphasis") {
    switch (anim.effect) {
      case "growShrink": {
        const sx = anim.scaleByX ?? 1.25;
        const sy = anim.scaleByY ?? 1.25;
        keyframes = [
          { transform: "scale3d(1, 1, 1)" },
          { transform: `scale3d(${sx.toFixed(3)}, ${sy.toFixed(3)}, 1)` },
        ];
        break;
      }
      case "spin": {
        const deg = anim.rotateByDeg ?? 360;
        keyframes = [{ transform: "rotate(0deg)" }, { transform: `rotate(${deg}deg)` }];
        break;
      }
      case "teeter":
        keyframes = [
          { transform: "rotate(0deg)" },
          { transform: "rotate(-6deg)", offset: 0.25 },
          { transform: "rotate(6deg)", offset: 0.5 },
          { transform: "rotate(-4deg)", offset: 0.75 },
          { transform: "rotate(0deg)" },
        ];
        break;
      case "wave":
        keyframes = [
          { transform: "translate3d(0, 0, 0)" },
          { transform: "translate3d(0, -14px, 0)", offset: 0.35 },
          { transform: "translate3d(0, 4px, 0)", offset: 0.7 },
          { transform: "translate3d(0, 0, 0)" },
        ];
        break;
      case "colorPulse": {
        const glow = anim.colorTo || "#3b82f6";
        keyframes = [
          { filter: "brightness(1) drop-shadow(0 0 0px transparent)" },
          { filter: `brightness(1.18) drop-shadow(0 0 14px ${glow})`, offset: 0.5 },
          { filter: "brightness(1) drop-shadow(0 0 0px transparent)" },
        ];
        break;
      }
      case "transparency": {
        const toOp = Math.max(0.05, Math.min(1, anim.opacityTo ?? 0.5));
        keyframes = [{ opacity: 1 }, { opacity: toOp }];
        break;
      }
      case "pulse":
      default:
        keyframes = [
          { transform: "scale3d(1, 1, 1)", opacity: 1 },
          { transform: "scale3d(1.09, 1.09, 1)", opacity: 0.9, offset: 0.45 },
          { transform: "scale3d(1, 1, 1)", opacity: 1 },
        ];
        break;
    }
  } else {
    // Entrance (and Exit by reversing)
    switch (anim.effect) {
      case "appear":
        keyframes = [{ opacity: 0 }, { opacity: 1 }];
        break;
      case "fly": {
        const v = flyVector(anim.direction ?? "down", slideW, slideH, 0.72);
        keyframes = [
          { opacity: 0.15, transform: `translate3d(${v.x}px, ${v.y}px, 0)` },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ];
        break;
      }
      case "float": {
        const dy = anim.direction === "down" ? -42 : 42;
        keyframes = [
          { opacity: 0, transform: `translate3d(0, ${dy}px, 0)` },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ];
        break;
      }
      case "wipe": {
        const startClip = wipeClipFrom(anim.direction ?? "up");
        keyframes = [
          { clipPath: startClip, opacity: 0.9 },
          { clipPath: "inset(0 0 0 0)", opacity: 1 },
        ];
        break;
      }
      case "split": {
        const isVert = anim.direction === "vertical" || anim.direction === "left" || anim.direction === "right";
        const closed = isVert ? "inset(0 50% 0 50%)" : "inset(50% 0 50% 0)";
        keyframes = [
          { clipPath: closed, opacity: 0.85 },
          { clipPath: "inset(0 0 0 0)", opacity: 1 },
        ];
        break;
      }
      case "blinds":
        keyframes = [
          { clipPath: "inset(0 0 100% 0)", opacity: 0.35, transform: "scaleY(0.86)" },
          { clipPath: "inset(0 0 0 0)", opacity: 1, transform: "scaleY(1)" },
        ];
        break;
      case "circle":
      case "wheel":
        keyframes = [
          { clipPath: "circle(0% at 50% 50%)", opacity: 0.8 },
          { clipPath: "circle(76% at 50% 50%)", opacity: 1 },
        ];
        break;
      case "diamond":
        keyframes = [
          { clipPath: "polygon(50% 50%, 50% 50%, 50% 50%, 50% 50%)", opacity: 0.8 },
          { clipPath: "polygon(50% -50%, 150% 50%, 50% 150%, -50% 50%)", opacity: 1 },
        ];
        break;
      case "zoom":
        keyframes = [
          { opacity: 0, transform: "scale3d(0.18, 0.18, 1)" },
          { opacity: 1, transform: "scale3d(1, 1, 1)" },
        ];
        break;
      case "growTurn":
        keyframes = [
          { opacity: 0, transform: "scale3d(0.25, 0.25, 1) rotate(-90deg)" },
          { opacity: 1, transform: "scale3d(1, 1, 1) rotate(0deg)" },
        ];
        break;
      case "spiral":
        keyframes = [
          { opacity: 0, transform: "translate3d(-120px, -90px, 0) scale3d(0.2, 0.2, 1) rotate(-270deg)" },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale3d(1, 1, 1) rotate(0deg)" },
        ];
        break;
      case "bounce":
        keyframes = [
          { opacity: 0, transform: "translate3d(0, -110px, 0) scale3d(0.88, 1.08, 1)" },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale3d(1.04, 0.94, 1)", offset: 0.45 },
          { opacity: 1, transform: "translate3d(0, -34px, 0) scale3d(0.97, 1.03, 1)", offset: 0.68 },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale3d(1.02, 0.98, 1)", offset: 0.84 },
          { opacity: 1, transform: "translate3d(0, -10px, 0) scale3d(1, 1, 1)", offset: 0.92 },
          { opacity: 1, transform: "translate3d(0, 0, 0) scale3d(1, 1, 1)" },
        ];
        break;
      case "swivel":
        keyframes = [
          { opacity: 0, transform: "perspective(900px) rotateY(-90deg)" },
          { opacity: 1, transform: "perspective(900px) rotateY(12deg)", offset: 0.72 },
          { opacity: 1, transform: "perspective(900px) rotateY(0deg)" },
        ];
        break;
      case "flip":
        keyframes = [
          { opacity: 0, transform: "perspective(900px) rotateX(-85deg) scale3d(0.92, 0.92, 1)" },
          { opacity: 1, transform: "perspective(900px) rotateX(0deg) scale3d(1, 1, 1)" },
        ];
        break;
      case "stretch":
        keyframes = [
          { opacity: 0.2, transform: "scale3d(0.1, 1, 1)" },
          { opacity: 1, transform: "scale3d(1, 1, 1)" },
        ];
        break;
      case "compress":
        keyframes = [
          { opacity: 0, transform: "scale3d(1.55, 0.75, 1)" },
          { opacity: 1, transform: "scale3d(1, 1, 1)" },
        ];
        break;
      case "dissolve":
        keyframes = [
          { opacity: 0, filter: "blur(5px)", transform: "scale3d(1.03, 1.03, 1)" },
          { opacity: 1, filter: "blur(0px)", transform: "scale3d(1, 1, 1)" },
        ];
        break;
      case "fade":
      default:
        keyframes = [{ opacity: 0 }, { opacity: 1 }];
        break;
    }

    if (isExit) {
      keyframes = [...keyframes].reverse().map((kf) => {
        if (typeof kf.offset === "number") {
          return { ...kf, offset: Number((1 - kf.offset).toFixed(3)) };
        }
        return kf;
      });
    }
  }

  return {
    keyframes,
    options: {
      duration: anim.effect === "appear" ? 40 : duration,
      delay: Math.max(0, startOffsetMs),
      easing,
      iterations: anim.autoReverse && iterations !== Infinity ? iterations * 2 : iterations,
      direction,
      fill: anim.category === "entrance" ? "both" : anim.category === "exit" ? "forwards" : "both",
    },
  };
}

/**
 * Generates GPU-composited slide transition keyframes matching all 24 PowerPoint slide transitions.
 */
export function buildSlideTransitionKeyframes(
  transition: WhiteboardSlideTransition,
  navDirection: 1 | -1
): {
  keyframes: Keyframe[];
  durationMs: number;
  easing: string;
  veilKeyframes?: Keyframe[];
  veilColor?: string;
} | null {
  if (transition.type === "none" || transition.type === "cut") return null;
  const durationMs = Math.max(180, Math.min(2400, transition.durationMs || 520));
  const easing = "cubic-bezier(0.22, 1, 0.36, 1)";
  const dir = transition.direction;

  switch (transition.type) {
    case "fadeBlack":
      return {
        keyframes: [
          { opacity: 0 },
          { opacity: 0, offset: 0.35 },
          { opacity: 1 },
        ],
        durationMs,
        easing,
        veilKeyframes: [{ opacity: 0.95 }, { opacity: 0 }],
        veilColor: "#000000",
      };
    case "flash":
      return {
        keyframes: [{ opacity: 0.25 }, { opacity: 1 }],
        durationMs,
        easing,
        veilKeyframes: [{ opacity: 0.92 }, { opacity: 0 }],
        veilColor: "#ffffff",
      };
    case "push":
    case "cover":
    case "uncover": {
      let tx = navDirection * 96;
      let ty = 0;
      if (dir === "left") { tx = 96; ty = 0; }
      else if (dir === "right") { tx = -96; ty = 0; }
      else if (dir === "up") { tx = 0; ty = 72; }
      else if (dir === "down") { tx = 0; ty = -72; }
      return {
        keyframes: [
          { opacity: transition.type === "cover" ? 0.92 : 0.2, transform: `translate3d(${tx}px, ${ty}px, 0)` },
          { opacity: 1, transform: "translate3d(0, 0, 0)" },
        ],
        durationMs,
        easing,
      };
    }
    case "wipe":
    case "blinds": {
      const startClip =
        dir === "right"
          ? "inset(0 100% 0 0)"
          : dir === "up"
            ? "inset(100% 0 0 0)"
            : dir === "down"
              ? "inset(0 0 100% 0)"
              : "inset(0 0 0 100%)";
      return {
        keyframes: [
          { clipPath: startClip, opacity: 0.85 },
          { clipPath: "inset(0 0 0 0)", opacity: 1 },
        ],
        durationMs,
        easing,
      };
    }
    case "split":
    case "curtains":
    case "doors": {
      const isHorz = dir === "horizontal" || dir === "up" || dir === "down";
      return {
        keyframes: [
          { clipPath: isHorz ? "inset(50% 0 50% 0)" : "inset(0 50% 0 50%)", opacity: 0.85 },
          { clipPath: "inset(0 0 0 0)", opacity: 1 },
        ],
        durationMs,
        easing,
      };
    }
    case "circle":
    case "wheel":
      return {
        keyframes: [
          { clipPath: "circle(0% at 50% 50%)", opacity: 0.85 },
          { clipPath: "circle(78% at 50% 50%)", opacity: 1 },
        ],
        durationMs,
        easing,
      };
    case "diamond":
      return {
        keyframes: [
          { clipPath: "polygon(50% 50%, 50% 50%, 50% 50%, 50% 50%)", opacity: 0.85 },
          { clipPath: "polygon(50% -50%, 150% 50%, 50% 150%, -50% 50%)", opacity: 1 },
        ],
        durationMs,
        easing,
      };
    case "zoom":
    case "flythrough":
    case "morph": {
      const zoomOut = dir === "out" || navDirection < 0;
      const s0 = transition.type === "flythrough" ? (zoomOut ? 1.18 : 0.82) : zoomOut ? 1.07 : 0.92;
      return {
        keyframes: [
          { opacity: 0, transform: `scale3d(${s0}, ${s0}, 1)` },
          { opacity: 1, transform: "scale3d(1, 1, 1)" },
        ],
        durationMs,
        easing,
      };
    }
    case "flip":
    case "cube":
    case "rotate":
    case "pageCurl": {
      const deg = transition.type === "cube" ? navDirection * 24 : navDirection * 15;
      const isVert = dir === "up" || dir === "down";
      const rot = isVert ? `rotateX(${deg}deg)` : `rotateY(${deg}deg)`;
      return {
        keyframes: [
          { opacity: 0, transform: `perspective(1400px) ${rot} scale3d(0.95, 0.95, 1)` },
          { opacity: 1, transform: "perspective(1400px) rotateY(0deg) rotateX(0deg) scale3d(1, 1, 1)" },
        ],
        durationMs,
        easing,
      };
    }
    case "dissolve":
      return {
        keyframes: [
          { opacity: 0.2, transform: "scale3d(1.02, 1.02, 1)" },
          { opacity: 1, transform: "scale3d(1, 1, 1)" },
        ],
        durationMs,
        easing,
        veilKeyframes: [{ opacity: 0.85 }, { opacity: 0 }],
      };
    case "fade":
    default:
      return {
        keyframes: [{ opacity: 0 }, { opacity: 1 }],
        durationMs,
        easing,
      };
  }
}
