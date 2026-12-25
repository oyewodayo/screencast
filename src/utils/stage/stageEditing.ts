// utils/stage/stageEditing.ts
//
// Edits to a Stage scene, as pure functions from one scene to the next - what the editor's canvas,
// panel and timeline call, and undo snapshots. The rule they keep: a beat records only what changes
// in it. Editing an element "in beat b" changes how it looks from b on, until a later beat changes
// that same property itself; a value set back to what the element already looks like there stops
// being a change at all. Removing a beat folds its changes into the beat after, so every later beat
// still looks exactly as it did.
import { parseStageColor } from "./stageColor";
import { defaultGraph } from "./stageGraph";
import type { ShapeForm } from "./stageShapes";
import { resolvedBeats } from "./stageEngine";
import { StageBackground, StageBeat, StageBeatSound, StageCamera, StageDeviceStyle, StageElement, StagePathPoint, StageProps, StageScene, STAGE_HEIGHT, defaultStageProps } from "./stageTypes";

// True when a scene background is light enough to take dark ink (supports solid & gradient).
export function isLightStageBackground(bg: StageBackground): boolean {
  if (bg.kind === "none") return false;
  const lum = (css: string) => {
    const rgb = parseStageColor(css);
    return rgb ? (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 : 0;
  };
  if (bg.kind === "color") return lum(bg.color) > 0.55;
  return (lum(bg.from) + lum(bg.to)) * 0.5 > 0.55;
}

export const MIN_BEAT_HOLD = 0.1;
export const MAX_BEAT_HOLD = 600;
const DEFAULT_HOLD = 2;
const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `id${Math.random().toString(36).slice(2)}`);

// The stage's width in stage units for a frame of this aspect (height is always 1080).
export const stageWidthFor = (frameWidth: number, frameHeight: number) => (frameHeight > 0 ? Math.round((STAGE_HEIGHT * frameWidth * 1000) / frameHeight) / 1000 : 1920);

// A new scene: a light stage, one centred title in a centring stack, one beat.
// A new scene; `like` (the scene before it) lends it its background, motion and depth - and its title
// takes the matching ink - so a run of scenes reads as one piece.
export function makeStageScene(opts: { startTime: number; frameWidth: number; frameHeight: number; like?: StageScene }): StageScene {
  const width = stageWidthFor(opts.frameWidth, opts.frameHeight);
  const centre: StageElement = {
    id: newId(),
    kind: "stack",
    name: "Centre",
    stack: { direction: "column", gap: 12, justify: "center", align: "center" },
    props: defaultStageProps({ x: 0, y: 0, width, height: STAGE_HEIGHT }),
  };
  const title = makeTextElement(width, { text: "Your title", fontSize: 72, fontFamily: "inter-semibold", parent: centre.id });
  const fresh: StageScene = {
    id: newId(),
    startTime: Math.max(0, opts.startTime),
    width,
    height: STAGE_HEIGHT,
    background: { kind: "color", color: "#f2f1ee" },
    elements: [centre, title],
    beats: [{ id: newId(), hold: 3, changes: {} }],
    spring: "smooth",
    stagger: 0.05,
    wordStagger: 0.06,
  };
  const like = opts.like;
  if (!like) return fresh;
  const inherited: StageScene = { ...fresh, background: like.background, spring: like.spring, stagger: like.stagger, wordStagger: like.wordStagger, perspective: like.perspective, beatSound: like.beatSound };
  return isLightStageBackground(fresh.background) === isLightStageBackground(inherited.background)
    ? inherited
    : reinkScene(inherited, !isLightStageBackground(inherited.background));
}

// The scene a new one at `t` follows: the latest that starts at or before it.
export function sceneBefore(scenes: StageScene[] | undefined, t: number): StageScene | undefined {
  let best: StageScene | undefined;
  for (const sc of scenes ?? []) if (sc.startTime <= t + 1e-6 && (!best || sc.startTime > best.startTime)) best = sc;
  return best;
}

export function makeTextElement(stageWidth: number, opts: { text?: string; fontSize?: number; fontFamily?: string; parent?: string; x?: number; y?: number; color?: string } = {}): StageElement {
  const fontSize = opts.fontSize ?? 44;
  return {
    id: newId(),
    kind: "text",
    fit: "hug",
    parent: opts.parent,
    textLook: { fontFamily: opts.fontFamily ?? "inter", fontSize, textAlign: "center" },
    props: defaultStageProps({ x: opts.x ?? stageWidth * 0.2, y: opts.y ?? STAGE_HEIGHT * 0.45, width: stageWidth * 0.6, height: fontSize * 1.3, text: opts.text ?? "Text", color: opts.color ?? "#111111" }),
  };
}

export function makeShapeElement(opts: { x: number; y: number; width?: number; height?: number; color?: string; radius?: number; form?: ShapeForm; sides?: number; inner?: number; sweep?: number }): StageElement {
  const form = opts.form && opts.form !== "rect" ? { form: opts.form, ...(opts.sides ? { sides: opts.sides } : {}), ...(opts.inner !== undefined ? { inner: opts.inner } : {}), ...(opts.sweep !== undefined && opts.sweep < 360 ? { sweep: opts.sweep } : {}) } : {};
  return {
    id: newId(),
    kind: "shape",
    shape: { radius: opts.radius ?? 12 },
    props: defaultStageProps({ x: opts.x, y: opts.y, width: opts.width ?? 240, height: opts.height ?? 140, color: opts.color ?? "#3b82f6", ...form }),
  };
}

const sanitizeHold = (h: number) => (Number.isFinite(h) && h > 0 ? h : 0);

export const sceneDuration = (s: StageScene): number => s.beats.reduce((sum, b) => sum + sanitizeHold(b.hold), 0);
export const sceneEnd = (s: StageScene): number => s.startTime + sceneDuration(s);

export function beatStarts(s: StageScene): number[] {
  const out: number[] = [];
  let at = 0;
  for (const b of s.beats) {
    out.push(at);
    at += sanitizeHold(b.hold);
  }
  return out;
}

// The beat whose stretch `local` (seconds into the scene) falls in.
export function beatIndexAt(s: StageScene, local: number): number {
  const starts = beatStarts(s);
  let b = 0;
  while (b + 1 < starts.length && starts[b + 1] <= local) b++;
  return b;
}

// Where to park the playhead to see beat `b` at rest - its moves are settled well within a second
// and a half, but never past the end of the beat itself.
export function beatRestTime(s: StageScene, b: number): number {
  const starts = beatStarts(s);
  const hold = sanitizeHold(s.beats[b]?.hold ?? 0);
  return s.startTime + (starts[b] ?? 0) + Math.max(0, Math.min(1.5, hold - 1 / 60));
}

// An element as it looks in beat `b` (before layout).
export function elementInBeat(s: StageScene, b: number, id: string): StageProps | null {
  const e = s.elements.find((x) => x.id === id);
  if (!e) return null;
  return resolvedBeats(s, e)[Math.max(0, Math.min(b, s.beats.length - 1))] ?? null;
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

// `patch` applied to element `id` from beat `b` on (carried forward until a later beat sets the same
// property). In beat 0 it changes the element itself; later, a value equal to how the element
// already looks there is dropped rather than recorded.
export function setElementProps(s: StageScene, b: number, id: string, patch: Partial<StageProps>): StageScene {
  const element = s.elements.find((e) => e.id === id);
  if (!element || b < 0 || b >= s.beats.length) return s;
  if (b === 0) {
    const beat0 = s.beats[0].changes[id];
    const rest = beat0 ? Object.fromEntries(Object.entries(beat0).filter(([k]) => !(k in patch))) : undefined;
    return {
      ...s,
      elements: s.elements.map((e) => (e.id === id ? { ...e, props: { ...e.props, ...patch } } : e)),
      beats: beat0 ? s.beats.map((bt, i) => (i === 0 ? { ...bt, changes: withChange(bt.changes, id, rest!) } : bt)) : s.beats,
    };
  }
  const before = resolvedBeats(s, element)[b - 1];
  const own: Partial<StageProps> = { ...(s.beats[b].changes[id] ?? {}) };
  for (const [k, v] of Object.entries(patch) as [keyof StageProps, unknown][]) {
    if (same(before[k], v)) delete own[k];
    else (own as Record<string, unknown>)[k] = v;
  }
  return { ...s, beats: s.beats.map((bt, i) => (i === b ? { ...bt, changes: withChange(bt.changes, id, own) } : bt)) };
}

function withChange(changes: StageBeat["changes"], id: string, change: Partial<StageProps>): StageBeat["changes"] {
  const out = { ...changes };
  if (Object.keys(change).length > 0) out[id] = change;
  else delete out[id];
  return out;
}

// A new element arriving in beat `b` (hidden before it), placed last on top.
export function addElement(s: StageScene, b: number, element: StageElement): StageScene {
  const at = Math.max(0, Math.min(b, s.beats.length - 1));
  const shown = element.props.visible;
  const placed: StageElement = { ...element, props: { ...element.props, visible: at === 0 ? shown : false } };
  const next = { ...s, elements: [...s.elements, placed] };
  return at === 0 || !shown ? next : setElementProps(next, at, element.id, { visible: true });
}

// The element and everything it holds gone from the scene, with every beat's changes to them.
// A copy of an element - its look, motion, loops, rules and every beat's changes - placed `offset`
// stage units down and right (in every beat it moves in), just above the original, named after it.
// Returns the scene and the copy's id. A line's copy keeps its ends and style (pick its new end after);
// groups aren't copied this way.
export function duplicateElement(s: StageScene, id: string, offset = 24): { scene: StageScene; id: string } {
  const i = s.elements.findIndex((e) => e.id === id);
  const e = s.elements[i];
  if (!e || e.kind === "stack") return { scene: s, id };
  if (e.kind === "connector") offset = 0;
  const copyId = newId();
  const inGroup = !!e.parent && s.elements.find((x) => x.id === e.parent)?.kind === "stack";
  const shift = (p: Partial<StageProps>): Partial<StageProps> => (inGroup ? p : { ...p, ...(p.x !== undefined ? { x: p.x + offset } : {}), ...(p.y !== undefined ? { y: p.y + offset } : {}) });
  const base = (e.name ?? "").replace(/\s+\d+$/, "");
  const taken = new Set(s.elements.map((x) => x.name));
  let name: string | undefined;
  if (base) for (let n = 2; !name; n++) if (!taken.has(`${base} ${n}`)) name = `${base} ${n}`;
  const copy: StageElement = { ...structuredClone(e), id: copyId, name, props: shift(e.props) as StageProps };
  const elements = [...s.elements.slice(0, i + 1), copy, ...s.elements.slice(i + 1)];
  const beats = s.beats.map((b) => (b.changes[id] ? { ...b, changes: { ...b.changes, [copyId]: shift(structuredClone(b.changes[id])) } } : b));
  return { scene: { ...s, elements, beats }, id: copyId };
}

export function renameElement(s: StageScene, id: string, name: string): StageScene {
  return { ...s, elements: s.elements.map((e) => (e.id === id ? { ...e, name: name.trim() || undefined } : e)) };
}

/** Reorders an element's visual stacking (Z-order) within the scene's elements array. */
export function moveElementOrder(
  s: StageScene,
  id: string,
  direction: "forward" | "backward" | "front" | "back"
): StageScene {
  const idx = s.elements.findIndex((e) => e.id === id);
  if (idx < 0) return s;
  const target =
    direction === "front"
      ? s.elements.length - 1
      : direction === "back"
        ? 0
        : direction === "forward"
          ? Math.min(s.elements.length - 1, idx + 1)
          : Math.max(0, idx - 1);
  if (target === idx) return s;
  const next = [...s.elements];
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return { ...s, elements: next };
}

export function deleteElement(s: StageScene, id: string): StageScene {
  const doomed = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of s.elements) if (e.parent && doomed.has(e.parent) && !doomed.has(e.id)) {
      doomed.add(e.id);
      grew = true;
    }
  }
  return {
    ...s,
    elements: s.elements.filter((e) => !doomed.has(e.id)),
    beats: s.beats.map((bt) => ({ ...bt, changes: Object.fromEntries(Object.entries(bt.changes).filter(([k]) => !doomed.has(k))) })),
  };
}

// A new beat right after `after`, looking exactly like it to begin with (it records no changes).
export function addBeat(s: StageScene, after: number, hold = DEFAULT_HOLD): { scene: StageScene; index: number } {
  const index = Math.max(0, Math.min(after, s.beats.length - 1)) + 1;
  const beats = [...s.beats];
  beats.splice(index, 0, { id: newId(), hold: clampHold(hold), changes: {} });
  return { scene: { ...s, beats }, index };
}

// Duplicates beat `b` right after itself, keeping its hold, sound, spring, stagger, and exact
// resolved visual & camera state without disturbing any later beats.
export function duplicateBeat(s: StageScene, b: number): { scene: StageScene; index: number } {
  if (b < 0 || b >= s.beats.length) return { scene: s, index: Math.max(0, Math.min(b, s.beats.length - 1)) };
  const src = s.beats[b];
  const copy: StageBeat = {
    id: newId(),
    hold: clampHold(src.hold),
    changes: {},
    ...(src.sound !== undefined ? { sound: src.sound } : {}),
    ...(src.spring !== undefined ? { spring: src.spring } : {}),
    ...(src.stagger !== undefined ? { stagger: src.stagger } : {}),
  };
  const index = b + 1;
  const beats = [...s.beats];
  beats.splice(index, 0, copy);
  return { scene: { ...s, beats }, index };
}

// Moves beat `from` to `to`, resolving full element & camera snapshots first so every beat keeps
// its exact visual appearance in its new position and differential changes stay minimal.
export function reorderBeat(s: StageScene, from: number, to: number): { scene: StageScene; index: number } {
  const n = s.beats.length;
  if (n <= 1 || from < 0 || from >= n || to < 0 || to >= n || from === to) {
    return { scene: s, index: Math.max(0, Math.min(from, n - 1)) };
  }
  const order = Array.from({ length: n }, (_, i) => i);
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);

  const resolvedEl = new Map<string, StageProps[]>();
  for (const el of s.elements) {
    resolvedEl.set(el.id, resolvedBeats(s, el));
  }
  const resolvedCams = s.beats.map((_, i) => resolvedBeatCamera(s, i));

  const elements: StageElement[] = s.elements.map((el) => {
    const first = resolvedEl.get(el.id)![order[0]];
    return { ...el, props: structuredClone(first) };
  });

  const beats: StageBeat[] = order.map((oldIdx, newIdx) => {
    const orig = s.beats[oldIdx];
    const changes: StageBeat["changes"] = {};
    if (newIdx > 0) {
      const prevOldIdx = order[newIdx - 1];
      for (const el of s.elements) {
        const prev = resolvedEl.get(el.id)![prevOldIdx];
        const cur = resolvedEl.get(el.id)![oldIdx];
        const diff: Partial<StageProps> = {};
        const keys = new Set([...Object.keys(prev), ...Object.keys(cur)]) as Set<keyof StageProps>;
        for (const k of keys) {
          if (!same(prev[k], cur[k])) {
            (diff as Record<string, unknown>)[k] = structuredClone(cur[k]);
          }
        }
        if (Object.keys(diff).length > 0) changes[el.id] = diff;
      }
    }

    const cam = resolvedCams[oldIdx];
    const prevCam = newIdx === 0 ? NEUTRAL_CAMERA : resolvedCams[order[newIdx - 1]];
    const camChanged =
      Math.abs(cam.zoom - prevCam.zoom) > 1e-4 ||
      Math.abs(cam.panX - prevCam.panX) > 1e-4 ||
      Math.abs(cam.panY - prevCam.panY) > 1e-4 ||
      Math.abs(cam.tilt - prevCam.tilt) > 1e-4;

    const rebuilt: StageBeat = {
      id: orig.id,
      hold: orig.hold,
      changes,
      ...(orig.spring !== undefined ? { spring: orig.spring } : {}),
      ...(orig.stagger !== undefined ? { stagger: orig.stagger } : {}),
      ...(orig.paths ? { paths: structuredClone(orig.paths) } : {}),
      ...(orig.sound !== undefined ? { sound: orig.sound } : {}),
      ...(camChanged ? { camera: { ...cam } } : {}),
    };
    return rebuilt;
  });

  return { scene: { ...s, elements, beats }, index: to };
}

// Beat `b` removed. Its changes fold into the beat after (where that beat doesn't set the same
// thing), or into the elements themselves for the first beat - every later beat looks as before.
export function deleteBeat(s: StageScene, b: number): StageScene {
  if (s.beats.length <= 1 || b < 0 || b >= s.beats.length) return s;
  const gone = s.beats[b];
  if (b === 0) {
    return {
      ...s,
      elements: s.elements.map((e) => (gone.changes[e.id] ? { ...e, props: { ...e.props, ...gone.changes[e.id] } } : e)),
      beats: s.beats.slice(1),
    };
  }
  const beats = s.beats.filter((_, i) => i !== b);
  if (b < s.beats.length - 1) {
    const next = s.beats[b + 1];
    const merged: StageBeat["changes"] = { ...next.changes };
    for (const [id, change] of Object.entries(gone.changes)) merged[id] = { ...change, ...(next.changes[id] ?? {}) };
    beats[b] = { ...next, changes: merged };
  }
  return { ...s, beats };
}

const clampHold = (h: number) => Math.max(MIN_BEAT_HOLD, Math.min(MAX_BEAT_HOLD, Number.isFinite(h) ? h : DEFAULT_HOLD));

export function setBeatHold(s: StageScene, b: number, hold: number): StageScene {
  if (b < 0 || b >= s.beats.length) return s;
  return { ...s, beats: s.beats.map((bt, i) => (i === b ? { ...bt, hold: clampHold(hold) } : bt)) };
}

// The scene stretched or shortened to `duration` by its last beat's hold (never below the minimum).
export function setSceneDuration(s: StageScene, duration: number): StageScene {
  const last = s.beats.length - 1;
  const others = sceneDuration(s) - sanitizeHold(s.beats[last].hold);
  return setBeatHold(s, last, duration - others);
}

// A copy with fresh ids throughout (elements keep their stacking and parents; beats their changes).
export function duplicateScene(s: StageScene, startTime: number): StageScene {
  const ids = new Map(s.elements.map((e) => [e.id, newId()]));
  return {
    ...s,
    id: newId(),
    startTime,
    elements: s.elements.map((e) => ({ ...e, id: ids.get(e.id)!, parent: e.parent ? ids.get(e.parent) ?? e.parent : undefined })),
    beats: s.beats.map((bt) => ({ ...bt, id: newId(), changes: Object.fromEntries(Object.entries(bt.changes).map(([k, v]) => [ids.get(k) ?? k, v])) })),
  };
}

// An icon from the shared set, filling a square box.
export function makeIconElement(opts: { x: number; y: number; size?: number; name?: string; color?: string }): StageElement {
  const size = opts.size ?? 72;
  return { id: newId(), kind: "icon", icon: { name: opts.name ?? "star" }, props: defaultStageProps({ x: opts.x, y: opts.y, width: size, height: size, color: opts.color ?? "#111111" }) };
}

// A dotted line from one element to another - it draws itself on when it arrives and follows both.
export function makeConnectorElement(from: string, to: string, opts: { color?: string; style?: "solid" | "dots" | "dashes" } = {}): StageElement {
  return {
    id: newId(),
    kind: "connector",
    connector: { from, to, style: opts.style ?? "dots", thickness: 6, gap: 18, flow: 40 },
    props: defaultStageProps({ x: 0, y: 0, width: 0, height: 0, color: opts.color ?? "#3b82f6" }),
  };
}

// A picture at its own proportions, at most `longest` on its long side, centred on the stage.
export function makeImageElement(stageWidth: number, src: string, natural: { width: number; height: number }, longest = 720): StageElement {
  const k = longest / Math.max(natural.width, natural.height, 1);
  const width = Math.round(natural.width * k);
  const height = Math.round(natural.height * k);
  return {
    id: newId(),
    kind: "image",
    image: { src, fit: "cover" },
    shape: { radius: 24 },
    props: defaultStageProps({ x: Math.round(stageWidth / 2 - width / 2), y: Math.round(STAGE_HEIGHT / 2 - height / 2), width, height }),
  };
}

// An equation (TeX), its box fitted once it's typeset (StageMathPanel).
// The inks chosen for a light background and their partners on a dark one. When a scene's
// background flips between light and dark, whatever still wears the old automatic ink - text,
// equations, shapes, a graph's axes and first curve - takes the new one, so nothing vanishes.
export const AUTO_INKS: [light: string, dark: string][] = [
  ["#111111", "#f5f5f4"],
  ["#2563eb", "#58c4dd"],
];

export function reinkScene(s: StageScene, toDark: boolean): StageScene {
  // By colour, not by spelling: #111111, rgb(17,17,17) and rgba(17, 17, 17, 1) are the same ink.
  const key = (c: string) => {
    const p = parseStageColor(c);
    return p && p[3] > 0.99 ? `${p[0]},${p[1]},${p[2]}` : null;
  };
  const map = new Map(AUTO_INKS.map(([l, d]) => (toDark ? [key(l), d] : [key(d), l])));
  const swap = (c: string | undefined) => {
    const k = c ? key(c) : null;
    return (k && map.get(k)) ?? c;
  };
  const props = (p: Partial<StageProps>): Partial<StageProps> => {
    let out = p;
    if (p.color !== undefined && swap(p.color) !== p.color) out = { ...out, color: swap(p.color) };
    if (p.graph) {
      const series = p.graph.series.map((x) => (swap(x.color) !== x.color ? { ...x, color: swap(x.color)! } : x));
      if (series.some((x, i) => x !== p.graph!.series[i])) out = { ...out, graph: { ...p.graph, series } };
    }
    return out;
  };
  return {
    ...s,
    elements: s.elements.map((e) => ({ ...e, props: props(e.props) as StageProps })),
    beats: s.beats.map((b) => ({ ...b, changes: Object.fromEntries(Object.entries(b.changes).map(([id, c]) => [id, props(c)])) })),
  };
}

// A graph: axes and a first curve that draw themselves on, slowly enough to follow.
export function makeGraphElement(opts: { x: number; y: number; width?: number; height?: number; color?: string; curve?: string }): StageElement {
  const graph = defaultGraph();
  if (opts.curve) graph.series[0].color = opts.curve;
  return {
    id: newId(),
    kind: "graph",
    spring: "slow",
    enter: { dx: 0, dy: 0, scale: 1, blur: 0, draw: 0, opacity: 1 },
    props: defaultStageProps({ x: opts.x, y: opts.y, width: opts.width ?? 1000, height: opts.height ?? 620, color: opts.color ?? "#111111", graph }),
  };
}

export function makeMathElement(opts: { x: number; y: number; tex?: string; size?: number; color?: string }): StageElement {
  return {
    id: newId(),
    kind: "math",
    textLook: { fontSize: opts.size ?? 72 },
    props: defaultStageProps({ x: opts.x, y: opts.y, width: 480, height: 140, text: opts.tex ?? "y = mx + b", color: opts.color ?? "#111111" }),
  };
}

export const NEUTRAL_CAMERA: Required<StageCamera> = { zoom: 1, panX: 0, panY: 0, tilt: 0 };

// Resolved virtual camera in beat `b`: inherits from earlier beats until a beat overrides it.
export function resolvedBeatCamera(s: StageScene, b: number): Required<StageCamera> {
  const cur: Required<StageCamera> = { ...NEUTRAL_CAMERA };
  const last = Math.max(0, Math.min(b, s.beats.length - 1));
  for (let i = 0; i <= last; i++) {
    const cam = s.beats[i]?.camera;
    if (!cam) continue;
    if (cam.zoom !== undefined) cur.zoom = cam.zoom;
    if (cam.panX !== undefined) cur.panX = cam.panX;
    if (cam.panY !== undefined) cur.panY = cam.panY;
    if (cam.tilt !== undefined) cur.tilt = cam.tilt;
  }
  return cur;
}

const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));

// Updates beat `b`'s virtual camera (`null` resets this beat back to neutral framing).
export function setBeatCamera(s: StageScene, b: number, patch: Partial<StageCamera> | null): StageScene {
  if (b < 0 || b >= s.beats.length) return s;
  const prev = b > 0 ? resolvedBeatCamera(s, b - 1) : NEUTRAL_CAMERA;
  const base = patch === null ? NEUTRAL_CAMERA : { ...resolvedBeatCamera(s, b), ...patch };
  const next: Required<StageCamera> = {
    zoom: Math.round(clampNum(base.zoom, 0.4, 4) * 100) / 100,
    panX: Math.round(clampNum(base.panX, -3000, 3000)),
    panY: Math.round(clampNum(base.panY, -2000, 2000)),
    tilt: Math.round(clampNum(base.tilt, -25, 25) * 10) / 10,
  };
  const sameAsPrev =
    Math.abs(next.zoom - prev.zoom) < 1e-4 &&
    Math.abs(next.panX - prev.panX) < 1e-4 &&
    Math.abs(next.panY - prev.panY) < 1e-4 &&
    Math.abs(next.tilt - prev.tilt) < 1e-4;
  return {
    ...s,
    beats: s.beats.map((bt, i) => {
      if (i !== b) return bt;
      if (sameAsPrev) {
        const { camera: _drop, ...rest } = bt;
        return rest;
      }
      return { ...bt, camera: next };
    }),
  };
}

// Computes camera framing that smoothly zooms & pans to spotlight `rect` with clean breathing room.
export function frameElementCamera(
  scene: StageScene,
  rect: { x: number; y: number; width: number; height: number },
  padding = 1.45
): Required<StageCamera> {
  const safeW = Math.max(40, rect.width);
  const safeH = Math.max(40, rect.height);
  const zoom = clampNum(Math.min(scene.width / (safeW * padding), STAGE_HEIGHT / (safeH * padding)), 1.05, 2.8);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return {
    zoom: Math.round(zoom * 100) / 100,
    panX: Math.round(cx - scene.width / 2),
    panY: Math.round(cy - STAGE_HEIGHT / 2),
    tilt: 0,
  };
}

export function setBeatSound(s: StageScene, b: number, sound: StageBeatSound | undefined): StageScene {
  if (b < 0 || b >= s.beats.length) return s;
  return {
    ...s,
    beats: s.beats.map((bt, i) => {
      if (i !== b) return bt;
      if (sound === undefined) {
        const { sound: _drop, ...rest } = bt;
        return rest;
      }
      return { ...bt, sound };
    }),
  };
}

// Fits a free element proportionally inside the stage with uniform breathing margin and centres it.
export function fitElementToStage(s: StageScene, b: number, id: string, margin = 72): StageScene {
  const el = s.elements.find((e) => e.id === id);
  const p = elementInBeat(s, b, id);
  if (!el || !p || el.kind === "connector") return s;
  const availW = Math.max(64, s.width - margin * 2);
  const availH = Math.max(64, STAGE_HEIGHT - margin * 2);
  const ratio = Math.min(availW / Math.max(1, p.width), availH / Math.max(1, p.height));
  const width = Math.max(8, Math.round(p.width * ratio));
  const height = Math.max(8, Math.round(p.height * ratio));
  return setElementProps(s, b, id, {
    x: Math.round((s.width - width) / 2),
    y: Math.round((STAGE_HEIGHT - height) / 2),
    width,
    height,
  });
}

// Evenly spaces all visible free (non-stacked, non-connector) elements in beat `b` along `axis`.
export function distributeElements(s: StageScene, b: number, axis: "x" | "y"): StageScene {
  const free = s.elements
    .filter((e) => !e.parent && e.kind !== "stack" && e.kind !== "connector")
    .map((e) => ({ id: e.id, p: elementInBeat(s, b, e.id) }))
    .filter((item): item is { id: string; p: StageProps } => !!item.p && item.p.visible);
  if (free.length < 3) return s;
  const posKey = axis;
  const sizeKey = axis === "x" ? "width" : "height";
  const sorted = [...free].sort((a, c) => a.p[posKey] - c.p[posKey]);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const span = last.p[posKey] + last.p[sizeKey] - first.p[posKey];
  const totalSize = sorted.reduce((sum, item) => sum + item.p[sizeKey], 0);
  const gap = (span - totalSize) / (sorted.length - 1);
  let cursor = first.p[posKey] + first.p[sizeKey] + gap;
  let out = s;
  for (let i = 1; i < sorted.length - 1; i++) {
    const item = sorted[i];
    out = setElementProps(out, b, item.id, { [posKey]: Math.round(cursor) } as Partial<StageProps>);
    cursor += item.p[sizeKey] + gap;
  }
  return out;
}

export const STAGE_ASPECT_PRESETS = [
  { id: "16:9", label: "16:9", width: 1920, height: STAGE_HEIGHT },
  { id: "1:1", label: "1:1", width: 1080, height: STAGE_HEIGHT },
  { id: "9:16", label: "9:16", width: 607.5, height: STAGE_HEIGHT },
] as const;

// Refits an entire scene (all elements, typography, padding, rounded corners, beat overrides, and
// camera horizontal pans) cleanly to a new stage width (e.g. 16:9 ↔ 1:1 ↔ 9:16) while preserving
// safe margins and aspect ratio for images/icons.
export function refitSceneToWidth(s: StageScene, targetWidth: number): StageScene {
  const nextW = Math.max(320, Math.round(targetWidth * 1000) / 1000);
  const oldW = Math.max(1, s.width);
  if (Math.abs(nextW - oldW) < 1) return s;

  const scaleX = nextW / oldW;
  // Soften typography & box-width scaling so vertical/square frames stay bold and legible.
  const typeScale = clampNum(Math.pow(scaleX, 0.45), 0.56, 1.45);
  const boxScale = Math.pow(scaleX, 0.72);
  const safeMargin = Math.round(nextW * 0.04);
  const maxSafeW = Math.max(64, nextW - safeMargin * 2);

  const scaleProps = (el: StageElement, p: Partial<StageProps>): Partial<StageProps> => {
    const out: Partial<StageProps> = { ...p };
    const isFullCanvas =
      (el.kind === "stack" && (p.width === undefined || p.width >= oldW * 0.92)) ||
      (el.kind === "shape" && p.x !== undefined && p.width !== undefined && p.x <= 4 && p.width >= oldW * 0.95);

    if (isFullCanvas) {
      if (p.x !== undefined) out.x = 0;
      if (p.width !== undefined) out.width = nextW;
    } else if (p.x !== undefined && p.width !== undefined) {
      const origCx = p.x + p.width / 2;
      const wasOnStage = origCx >= -oldW * 0.05 && origCx <= oldW * 1.05;
      if (el.kind === "image" || el.kind === "icon") {
        // Keep image/icon natural proportions when shrinking to narrow frames.
        const fitRatio = Math.min(
          maxSafeW / Math.max(1, p.width),
          scaleX < 1 ? Math.max(scaleX, boxScale) : boxScale
        );
        const newW = Math.max(20, Math.round(p.width * fitRatio));
        const newH = p.height !== undefined ? Math.max(20, Math.round(p.height * fitRatio)) : undefined;
        let newX = Math.round(origCx * scaleX - newW / 2);
        if (wasOnStage) newX = Math.max(safeMargin, Math.min(Math.round(nextW - safeMargin - newW), newX));
        out.x = newX;
        out.width = newW;
        if (newH !== undefined && p.height !== undefined) {
          out.height = newH;
          if (p.y !== undefined) {
            out.y = Math.round(p.y + (p.height - newH) / 2);
          }
        }
      } else {
        const rawW = Math.round(p.width * boxScale);
        const newW = Math.max(40, Math.min(maxSafeW, rawW));
        let newX = Math.round(origCx * scaleX - newW / 2);
        if (wasOnStage) newX = Math.max(safeMargin, Math.min(Math.round(nextW - safeMargin - newW), newX));
        out.x = newX;
        out.width = newW;
      }
    } else {
      if (p.x !== undefined) {
        const scaledX = Math.round(p.x * scaleX);
        out.x = p.x >= 0 && p.x <= oldW ? Math.max(0, Math.min(Math.round(nextW - safeMargin), scaledX)) : scaledX;
      }
      if (p.width !== undefined) {
        out.width = Math.max(24, Math.min(maxSafeW, Math.round(p.width * boxScale)));
      }
    }
    return out;
  };

  const elById = new Map(s.elements.map((e) => [e.id, e]));
  const elements: StageElement[] = s.elements.map((el) => {
    const nextEl: StageElement = {
      ...el,
      props: scaleProps(el, el.props) as StageProps,
    };
    if (el.textLook) {
      const tl = { ...el.textLook };
      if (tl.fontSize !== undefined) {
        tl.fontSize = Math.round(clampNum(tl.fontSize * typeScale, 14, 220));
      }
      if (tl.paddingX !== undefined) {
        tl.paddingX = Math.max(4, Math.round(tl.paddingX * typeScale));
      }
      if (tl.paddingY !== undefined) {
        tl.paddingY = Math.max(2, Math.round(tl.paddingY * typeScale));
      }
      if (tl.cornerRadius !== undefined && tl.cornerRadius > 0 && tl.cornerRadius < 500) {
        tl.cornerRadius = Math.max(2, Math.round(tl.cornerRadius * typeScale));
      }
      nextEl.textLook = tl;
    }
    if (el.shape?.radius !== undefined && el.shape.radius > 0 && el.shape.radius < 500) {
      nextEl.shape = {
        ...el.shape,
        radius: Math.max(2, Math.round(el.shape.radius * typeScale)),
      };
    }
    if (el.stack && el.stack.direction === "row" && el.stack.gap > 0) {
      nextEl.stack = {
        ...el.stack,
        gap: Math.max(4, Math.round(el.stack.gap * typeScale)),
      };
    }
    return nextEl;
  });

  const beats: StageBeat[] = s.beats.map((bt) => {
    const nextChanges: StageBeat["changes"] = {};
    for (const [id, ch] of Object.entries(bt.changes)) {
      const el = elById.get(id);
      nextChanges[id] = el ? scaleProps(el, ch) : ch;
    }
    const nextCamera =
      bt.camera && bt.camera.panX !== undefined
        ? { ...bt.camera, panX: Math.round(bt.camera.panX * scaleX) }
        : bt.camera;
    return {
      ...bt,
      changes: nextChanges,
      ...(nextCamera !== undefined ? { camera: nextCamera } : {}),
    };
  });

  return { ...s, width: nextW, elements, beats };
}

// ---------- Pro Motion Elements & Non-Destructive Right-Click Replace ----------

export function makePathElement(
  stageWidth: number,
  opts: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    color?: string;
    thickness?: number;
    points?: StagePathPoint[];
    name?: string;
  } = {}
): StageElement {
  const width = opts.width ?? Math.round(stageWidth * 0.88);
  const height = opts.height ?? 380;
  const x = opts.x ?? Math.round((stageWidth - width) / 2);
  const y = opts.y ?? Math.round((STAGE_HEIGHT - height) / 2);
  const points: StagePathPoint[] = opts.points ?? [
    { x: 0.0, y: 0.78 },
    { x: 0.34, y: 0.14 },
    { x: 0.68, y: 0.86 },
    { x: 1.0, y: 0.24 },
  ];
  return {
    id: newId(),
    kind: "path",
    name: opts.name ?? "Bezier Ribbon",
    path: {
      points,
      thickness: opts.thickness ?? 22,
      caps: "round",
    },
    enter: { dx: 0, dy: 0, scale: 1, blur: 0 },
    props: defaultStageProps({
      x,
      y,
      width,
      height,
      color: opts.color ?? "#2563eb",
      trimStart: 0,
      trimEnd: 1,
    }),
  };
}

export function makeDeviceElement(
  stageWidth: number,
  opts: {
    style?: StageDeviceStyle;
    screenSrc?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    bezelColor?: string;
    glint?: boolean;
    name?: string;
    addressText?: string;
  } = {}
): StageElement {
  const style = opts.style ?? "studio";
  const defaultW = style === "phone" ? 360 : Math.min(1180, Math.round(stageWidth * 0.64));
  const defaultH = style === "phone" ? 740 : Math.round(defaultW * 0.58);
  const width = opts.width ?? defaultW;
  const height = opts.height ?? defaultH;
  const x = opts.x ?? Math.round((stageWidth - width) / 2);
  const y = opts.y ?? Math.round((STAGE_HEIGHT - height) / 2 - 20);
  return {
    id: newId(),
    kind: "device",
    name: opts.name ?? (style === "studio" ? "Studio Display" : style === "macbook" ? "Laptop Frame" : style === "browser" ? "Browser Window" : "Phone Frame"),
    device: {
      style,
      screenSrc: opts.screenSrc ?? "",
      bezelColor: opts.bezelColor ?? "#0f1117",
      glint: opts.glint ?? true,
      screenFit: "cover",
      ...(opts.addressText ? { addressText: opts.addressText } : {}),
    },
    shape: {
      radius: style === "phone" ? 48 : 24,
      shadow: { color: "rgba(15,23,42,0.34)", blur: 64, y: 26 },
    },
    props: defaultStageProps({
      x,
      y,
      width,
      height,
      color: "#0f1117",
      ...(opts.screenSrc ? { screenSrc: opts.screenSrc } : {}),
    }),
  };
}

/** Resolved active background for beat `b` (inherits from earlier beats or scene.background). */
export function resolvedBeatBackground(s: StageScene, b: number): StageBackground {
  let cur: StageBackground = s.background;
  const end = Math.max(0, Math.min(b, s.beats.length - 1));
  for (let i = 0; i <= end; i++) {
    if (s.beats[i].background) cur = s.beats[i].background!;
  }
  return cur;
}

/** Sets or clears a per-beat background override (pass undefined to inherit from previous beat/scene). */
export function setBeatBackground(s: StageScene, b: number, bg: StageBackground | undefined): StageScene {
  if (b < 0 || b >= s.beats.length) return s;
  if (b === 0 && bg) {
    // Beat 0 updates the scene's base background and removes any redundant beat-0 override.
    return {
      ...s,
      background: bg,
      beats: s.beats.map((bt, i) => (i === 0 ? { ...bt, background: undefined } : bt)),
    };
  }
  return {
    ...s,
    beats: s.beats.map((bt, i) => (i === b ? { ...bt, background: bg } : bt)),
  };
}

/**
 * Non-destructive Right-Click Replace: replaces an image, device screen, or converts a shape/icon
 * into an image while preserving 100% of its `id`, all `beats[i].changes[id]`, `paths`, `enter`,
 * `exit`, `loops`, `spring`, `delay`, `easing`, `blendMode`, `sheen`, `fx`, corners, stroke, and shadow.
 */
export function replaceElementWithImage(
  s: StageScene,
  id: string,
  beat: number,
  src: string,
  opts: { name?: string; beatOnly?: boolean } = {}
): StageScene {
  const el = s.elements.find((e) => e.id === id);
  if (!el) return s;

  // Device element: swap screenSrc (either base or per-beat screen override)
  if (el.kind === "device") {
    if (opts.beatOnly && beat > 0) {
      return setElementProps(s, beat, id, { screenSrc: src });
    }
    return {
      ...s,
      elements: s.elements.map((e) =>
        e.id === id
          ? {
              ...e,
              device: { ...(e.device ?? { style: "studio", screenSrc: src }), screenSrc: src },
              props: { ...e.props, screenSrc: src },
            }
          : e
      ),
    };
  }

  // Image element: replace src (or per-beat screenSrc when beatOnly is true)
  if (el.kind === "image") {
    if (opts.beatOnly && beat > 0) {
      return setElementProps(s, beat, id, { screenSrc: src });
    }
    return {
      ...s,
      elements: s.elements.map((e) =>
        e.id === id
          ? {
              ...e,
              ...(opts.name ? { name: opts.name } : {}),
              image: { ...(e.image ?? { src, fit: "cover" }), src },
              props: { ...e.props, screenSrc: undefined },
            }
          : e
      ),
    };
  }

  // Shape or Icon: convert cleanly into an Image while keeping EVERY beat, effect, mask/corners, shadow & stroke!
  return {
    ...s,
    elements: s.elements.map((e) =>
      e.id === id
        ? {
            ...e,
            kind: "image",
            ...(opts.name ? { name: opts.name } : {}),
            image: { src, fit: "cover" },
            shape: { ...(e.shape ?? { radius: 16 }) },
          }
        : e
    ),
  };
}

/**
 * Non-destructive Right-Click Wrap in Device: upgrades an existing image or shape into a photorealistic
 * Device mockup (Studio Display / MacBook / Browser / Phone) while keeping all beats, positions, 3D tilt,
 * shadows, and animations intact.
 */
export function wrapElementInDevice(
  s: StageScene,
  id: string,
  style: StageDeviceStyle,
  fallbackSrc = ""
): StageScene {
  const el = s.elements.find((e) => e.id === id);
  if (!el) return s;
  const screenSrc =
    el.kind === "device"
      ? el.device?.screenSrc ?? el.props.screenSrc ?? fallbackSrc
      : el.kind === "image"
        ? el.image?.src ?? fallbackSrc
        : fallbackSrc;
  return {
    ...s,
    elements: s.elements.map((e) =>
      e.id === id
        ? {
            ...e,
            kind: "device",
            device: {
              style,
              screenSrc,
              bezelColor: e.device?.bezelColor ?? "#0f1117",
              glint: e.device?.glint ?? true,
              screenFit: e.device?.screenFit ?? "cover",
            },
            shape: {
              ...(e.shape ?? {}),
              radius: style === "phone" ? 48 : 24,
              shadow: e.shape?.shadow ?? { color: "rgba(15,23,42,0.34)", blur: 64, y: 26 },
            },
          }
        : e
    ),
  };
}

/**
 * Non-destructive Right-Click Replace Shape Form: swaps the shape/mask geometry of a shape or image
 * across the entire element (or current beat) while keeping all beats, colors, animations, and FX intact.
 */
export function replaceElementShapeForm(
  s: StageScene,
  id: string,
  beat: number,
  form: ShapeForm,
  opts: { sides?: number; inner?: number; sweep?: number; radius?: number } = {}
): StageScene {
  const el = s.elements.find((e) => e.id === id);
  if (!el) return s;
  const patch: Partial<StageProps> = {
    form,
    ...(opts.sides !== undefined ? { sides: opts.sides } : {}),
    ...(opts.inner !== undefined ? { inner: opts.inner } : {}),
    ...(opts.sweep !== undefined ? { sweep: opts.sweep } : {}),
    ...(opts.radius !== undefined ? { radius: opts.radius } : {}),
  };
  return setElementProps(s, beat, id, patch);
}
