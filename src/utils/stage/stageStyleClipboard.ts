// utils/stage/stageStyleClipboard.ts
//
// Reactive style clipboard for Stage Scene elements (Copy Style: Ctrl+Alt+C, Paste Style: Ctrl+Alt+V).
// Copies visual look (textLook, shape look, beat color/opacity, spring, enter/exit transitions)
// without touching geometry (x, y, width, height) or text copy, and applies cleanly across single
// or multi-selected elements in one undoable step.

import { useSyncExternalStore } from "react";
import { elementInBeat, setElementProps } from "./stageEditing";
import type { StageElement, StageProps, StageScene, StageTextLook, StageTransitionStyle } from "./stageTypes";
import type { SpringPreset } from "./springs";

export interface StageCopiedStyle {
  sourceKind: StageElement["kind"];
  sourceLabel: string;
  color?: string;
  opacity?: number;
  blur?: number;
  radius?: number;
  textLook?: StageTextLook;
  shape?: StageElement["shape"];
  spring?: SpringPreset;
  enter?: Partial<StageTransitionStyle>;
  exit?: Partial<StageTransitionStyle>;
}

let copiedStyle: StageCopiedStyle | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function getCopiedStageStyle(): StageCopiedStyle | null {
  return copiedStyle;
}

export function setCopiedStageStyle(style: StageCopiedStyle | null): void {
  copiedStyle = style;
  emit();
}

export function useCopiedStageStyle(): StageCopiedStyle | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getCopiedStageStyle,
    getCopiedStageStyle
  );
}

export function extractElementStyle(
  scene: StageScene,
  beat: number,
  elementId: string
): StageCopiedStyle | null {
  const el = scene.elements.find((e) => e.id === elementId);
  if (!el) return null;
  const props = elementInBeat(scene, beat, el.id) ?? el.props;
  return {
    sourceKind: el.kind,
    sourceLabel: el.name || (el.kind === "text" ? (props.text ?? "Text").slice(0, 18) : el.kind),
    color: props.color,
    opacity: props.opacity,
    blur: props.blur,
    radius: props.radius,
    textLook: el.textLook ? structuredClone(el.textLook) : undefined,
    shape: el.shape ? structuredClone(el.shape) : undefined,
    spring: el.spring,
    enter: el.enter ? { ...el.enter } : undefined,
    exit: el.exit ? { ...el.exit } : undefined,
  };
}

export function copyElementStyle(
  scene: StageScene,
  beat: number,
  elementId: string
): StageCopiedStyle | null {
  const style = extractElementStyle(scene, beat, elementId);
  if (style) setCopiedStageStyle(style);
  return style;
}

export function applyElementStyle(
  scene: StageScene,
  beat: number,
  targetIds: string[],
  style: StageCopiedStyle
): StageScene {
  if (targetIds.length === 0) return scene;
  const idSet = new Set(targetIds);

  // 1. Update element-level look (textLook, shape, spring, enter/exit).
  let next: StageScene = {
    ...scene,
    elements: scene.elements.map((el) => {
      if (!idSet.has(el.id)) return el;
      const updated: StageElement = {
        ...el,
        ...(style.spring !== undefined ? { spring: style.spring } : {}),
        ...(style.enter !== undefined ? { enter: { ...style.enter } } : {}),
        ...(style.exit !== undefined ? { exit: { ...style.exit } } : {}),
      };
      if (el.kind === "text" && style.textLook) {
        updated.textLook = structuredClone(style.textLook);
      }
      if ((el.kind === "shape" || el.kind === "image") && style.shape) {
        updated.shape = structuredClone(style.shape);
      }
      return updated;
    }),
  };

  // 2. Apply beat-level color/opacity/radius (only matching compatible kinds for color/radius).
  for (const id of targetIds) {
    const el = next.elements.find((e) => e.id === id);
    if (!el) continue;
    const patch: Partial<StageProps> = {};
    if (style.opacity !== undefined) patch.opacity = style.opacity;
    if (style.blur !== undefined) patch.blur = style.blur;
    if (style.color !== undefined && (el.kind === style.sourceKind || (el.kind === "icon" && style.sourceKind === "text"))) {
      patch.color = style.color;
    }
    if (style.radius !== undefined && (el.kind === "shape" || el.kind === "image")) {
      patch.radius = style.radius;
    }
    if (Object.keys(patch).length > 0) {
      next = setElementProps(next, beat, id, patch);
    }
  }

  return next;
}
