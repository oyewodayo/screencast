// utils/stage/stageTypes.ts
//
// A Stage scene: elements on a stage, and beats - the states the scene moves through, Keynote
// Magic Move style. Each beat records only what changes in it; an element's state in beat b is its
// own base state with every change from beats 0..b applied in turn, so an edit made in one beat
// carries forward through the beats after it until one of them changes that property itself.
// The engine (stageEngine.ts) springs every element from beat to beat.
//
// Positions and sizes are in stage units: pixels of the frame at 1080 tall (a 16:9 stage is
// 1920 x 1080 units, a 9:16 one 607.5 x 1080), so layout gaps and type sizes keep their proportions
// at any export resolution. Times are seconds from the scene's own start.
import type { SpringPreset } from "./springs";
import type { GraphState } from "./stageGraph";
import type { StageChannel } from "./stageChannels";
import type { ShapeForm } from "./stageShapes";

// A stack draws nothing itself: it lays out the elements whose `parent` it is (stageLayout.ts). An
// icon is a line icon from the shared set (stickerIcons.ts) filling its box. A connector is a line
// between two other elements, following them wherever they go. A path is a multi-point solid Bezier
// ribbon with animatable trimStart/trimEnd. A device is a photorealistic display/laptop/browser/phone
// bezel housing a real screenshot (swappable per beat) with optional animated glass glint.
export type StageElementKind = "text" | "shape" | "image" | "stack" | "icon" | "connector" | "math" | "graph" | "path" | "device";

export type StageBlendMode = "normal" | "screen" | "multiply" | "add";

export type StageEasingKind = "spring" | "expoOut" | "quintInOut" | "backOut" | "linear" | "cubic";

export interface StagePathPoint {
  /** Position in element-normalized space (0..1 of width/height) so resizing scales the curve cleanly. */
  x: number;
  y: number;
  /** Optional explicit outgoing/incoming cubic control handles (normalized 0..1); auto-smoothed when omitted. */
  cx1?: number;
  cy1?: number;
  cx2?: number;
  cy2?: number;
}

export interface StagePathSnakeSpec {
  enabled: boolean;
  /** How fast the snake shoots along the curve in cycles/sec (default 1.25). */
  speed?: number;
  /** Visible snake body fraction of the curve 0.15..0.85 (default 0.45). */
  length?: number;
  /** Optional sinusoidal wave undulation on interior control points in stage units (default 14). */
  wave?: number;
}

export interface StagePathRibbon {
  points: StagePathPoint[];
  /** Stroke thickness in stage units. */
  thickness: number;
  caps?: "round" | "butt";
  closed?: boolean;
  /** Optional dash pattern [dashLen, gapLen] in stage units. */
  dash?: [number, number];
  shadow?: { color: string; blur: number; x?: number; y?: number };
  /** Fast animated snake travel along the curve (head leads, tail follows, optional live wave ripple). */
  snake?: StagePathSnakeSpec;
}

export type StageDeviceStyle = "studio" | "macbook" | "browser" | "phone";

export interface StageDeviceSpec {
  style: StageDeviceStyle;
  /** Primary image path shown on the device screen (can be overridden per beat via StageProps.screenSrc). */
  screenSrc: string;
  /** Outer bezel color (defaults to sleek obsidian #0f1117). */
  bezelColor?: string;
  /** Animated diagonal glass reflection sweep over the screen. */
  glint?: boolean;
  screenFit?: "cover" | "contain";
  /** Optional browser URL label when style === "browser". */
  addressText?: string;
}

export interface StageSheenSpec {
  enabled: boolean;
  /** Cycles per second (default 0.35). */
  speed?: number;
  /** Angle in degrees (default 24). */
  angle?: number;
  /** Specular brightness 0..1 (default 0.22). */
  opacity?: number;
}

export interface StageLightSpillSpec {
  enabled: boolean;
  /** Emissive contact glow color (defaults to element's own color or electric sky #38bdf8). */
  color?: string;
  /** Spill radius in stage units (default 140). */
  radius?: number;
  /** Peak spill intensity 0..1 (default 0.65). */
  intensity?: number;
}

export interface StageFxSpec {
  /** Subtle RGB chromatic aberration split in stage units (0..12). */
  chromatic?: number;
  /** Expanding luminous shockwave ring when the element enters or retargets. */
  shockwave?: boolean;
  shockwaveColor?: string;
  /** Cinetic Light-on-Contact: additive colored light spill that peaks on arrival and decays over ~16 frames. */
  lightSpill?: StageLightSpillSpec;
}

// What a beat can set on an element. The numbers and `color` spring from beat to beat; the rest
// switch when the element's move into the beat begins.
export interface StageProps {
  // Top-left of the box, and its size.
  x: number;
  y: number;
  width: number;
  height: number;
  // The point scale and rotation turn about, as fractions of the box (0.5, 0.5 = its centre).
  anchorX: number;
  anchorY: number;
  scale: number;
  // Degrees clockwise.
  rotation: number;
  // Tilt in depth (degrees; positive rotateY turns the right edge away, rotateX the top away) and
  // distance toward the viewer (stage units) - seen through the scene's perspective.
  rotateX?: number;
  rotateY?: number;
  z?: number;
  // A graph's axes, curves and markers (stageGraph) - its state in a beat; it morphs between beats.
  graph?: GraphState;
  opacity: number;
  // Gaussian blur radius in stage units.
  blur: number;
  visible: boolean;
  // Text colour, or a shape's fill.
  color?: string;
  text?: string;
  // How much of a connector is drawn, from its start (0..1; undefined = all of it). Springs, without
  // overshoot - a line drawing itself on.
  draw?: number;
  // Multi-point Bezier path trim range (0..1): animates draw-on (trimEnd 0->1) and wipe-off (trimStart 0->1).
  trimStart?: number;
  trimEnd?: number;
  // Active typography split-color traversal progress (0..1): sweeps splitColor across letters pixel-for-pixel.
  split?: number;
  // Per-beat screenshot override for a `device` or `image` element (enables multi-screen showcases inside one 3D frame).
  screenSrc?: string;
  // A shape's (or a picture's mask's) form (stageShapes) - a change of form morphs - with its number
  // of sides or points. Its corner radius (stage units), inner ratio (a star's depth, a ring's hole,
  // an arrow's shaft...) and a ring's or pie's sweep (degrees) spring between beats like any number;
  // left out, the element's own corners and the form's defaults.
  form?: ShapeForm;
  sides?: number;
  radius?: number;
  inner?: number;
  sweep?: number;
  // Colours for parts of the text - character ranges of `text` [start, end).
  colorRuns?: StageColorRun[];
  // Font weights for parts of the text (a medium label beside a regular description), same ranges.
  weightRuns?: StageWeightRun[];
}

export interface StageWeightRun {
  start: number;
  end: number;
  weight: number;
}

export interface StageColorRun {
  start: number;
  end: number;
  color: string;
}

export interface StageTextSplitColor {
  enabled: boolean;
  /** Second ink color revealed behind the sweeping split boundary. */
  color: string;
  /** Sweep angle in degrees (0 = left-to-right, 90 = top-to-bottom, 22 = editorial slant). */
  angle?: number;
  /** Optional halftone cell size in stage units (0 = razor-sharp cut through letters; e.g. 14 = printed dot edge). */
  halftone?: number;
}

// How a text element looks. Sizes are stage units; the rest means what it does on a TextOverlay.
export interface StageTextLook {
  fontFamily?: string;
  fontSize: number;
  /** Optional explicit text ink color (used for text typed inside a Shape, independent of the shape's fill color). */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  lineHeight?: number;
  // Fraction of the font size.
  letterSpacing?: number;
  textAlign?: "left" | "center" | "right";
  /** Vertical placement of text inside its box (defaults to "middle" when backgroundColor is set, else "top"). */
  verticalAlign?: "top" | "middle" | "bottom";
  // Room between the text and its box, in stage units.
  paddingX?: number;
  paddingY?: number;
  backgroundColor?: string;
  cornerStyle?: "square" | "rounded" | "pill";
  /** Optional explicit corner radius in stage units when cornerStyle === "rounded". */
  cornerRadius?: number;
  /** Optional gradient, border stroke, and shadow on a text button / pill / badge box (preview == export). */
  boxGradient?: { to: string; angle?: number; type?: "linear" | "radial" };
  boxStroke?: { color: string; width: number; align?: "inside" | "center" | "outside" };
  boxShadow?: { color: string; blur: number; x?: number; y?: number };
  /** Optional linear gradient fill applied directly to the text glyphs (from props.color -> to). */
  textGradient?: { to: string; angle?: number };
  /** Optional crisp highlight underline bar drawn beneath the text baseline. */
  underlineBar?: { color: string; height?: number; offset?: number };
  /** Active Typography: pixel-exact split-color wipe sweeping through letters (driven by props.split 0..1). */
  splitColor?: StageTextSplitColor;
  /** Locks left/baseline anchor when wording changes so shared prefix words stay rock-solid at exact coordinates. */
  lockPrefix?: boolean;
  // Every digit as wide as the widest - a ticking clock or counter doesn't jitter.
  tabularNums?: boolean;
}

// Lays out its children one after another along `direction`, `gap` apart, inside its own box:
// `justify` places the run along the direction, `align` places each child across it. Hidden
// children take no room - the others close up around them.
export interface StageStack {
  direction: "column" | "row";
  gap: number;
  justify: "start" | "center" | "end";
  align: "start" | "center" | "end";
}

// A property following a channel (stageChannels.ts): the channel's `from` range mapped onto `to`,
// held at the ends unless `extrapolate`. It follows the value exactly - no spring.
export type StageBindableProp = "x" | "y" | "width" | "height" | "scale" | "rotation" | "opacity" | "sweep" | "inner" | "radius";
export interface StageBinding {
  channel: string;
  from: [number, number];
  to: [number, number];
  extrapolate?: boolean;
}

// Changes an element takes on while a channel is below / at or above a threshold (both set: inside
// the range). The engine springs into and out of them at the exact moment the channel crosses.
export interface StageCondition {
  channel: string;
  below?: number;
  atOrAbove?: number;
  changes: Partial<StageProps>;
}

// How an element arrives when it appears and leaves when it's hidden: offsets from where it is
// shown, faded from/to nothing - and for a connector, how much of it is drawn then.
export interface StageTransitionStyle {
  dx: number;
  dy: number;
  scale: number;
  blur: number;
  draw?: number;
  // For multi-point Bezier paths: starting/ending trim bounds when arriving/leaving (e.g. trimEnd: 0 draws on).
  trimStart?: number;
  trimEnd?: number;
  // Opacity it arrives from (default 0 - faded in).
  opacity?: number;
  // Turned (degrees), and tilted in depth, as it arrives or leaves - a spin, a card flipping in.
  rotate?: number;
  rotateX?: number;
  rotateY?: number;
  // Revealed (or hidden) by a soft edge sweeping across it toward this side: `draw` is how far.
  wipe?: StageWipe;
}

export type StageWipe = "right" | "left" | "up" | "down" | "centre";

// A motion an element keeps doing on its own - a pulse, a float, a spin - over a run of beats
// ([from, until), beat indexes; open-ended to the scene's end). It eases in and out at the ends,
// and a spin always comes to rest on a whole turn. `amount` and `period` (seconds a cycle) are the
// kind's own (see stageLoops).
export type StageLoopKind = "pulse" | "heartbeat" | "float" | "bounce" | "spin" | "sway" | "wiggle" | "shake" | "tilt" | "orbit" | "breathe" | "blink";
export interface StageLoop {
  kind: StageLoopKind;
  amount?: number;
  period?: number;
  from?: number;
  until?: number;
  // 0..1 of a cycle - so a row of elements can float out of step.
  phase?: number;
}

// How a text arrives (and, with `exit`, leaves) unit by unit: letters, words or lines one after
// another, `stagger` seconds apart, each in the given style.
export interface StageTextReveal {
  by: "letter" | "word" | "line";
  style: "rise" | "fade" | "pop" | "blur" | "drop" | "type" | "slide" | "zoom";
  stagger?: number;
  exit?: boolean;
}

// The route an element takes into a beat when it moves: bent off the straight line by `bend` (a
// fraction of the distance, sideways; negative bends the other way), turning to face along it with
// `orient`.
export interface StagePath {
  bend: number;
  orient?: boolean;
}

// A line between two elements, from the edge of one toward the other, `gap` short of each.
export interface StageConnector {
  from: string;
  to: string;
  style: "solid" | "dots" | "dashes";
  // Stage units.
  thickness: number;
  gap: number;
  // Dots or dashes travelling along it, stage units a second (negative runs backwards; 0 = still).
  flow?: number;
  // Dots in a beat: every rhythm-th dot full size, the ones between small (and closer together).
  rhythm?: number;
  /** Live connector routing style between `from` and `to` (defaults to "straight"). */
  routing?: "straight" | "curved" | "orthogonal";
  /** Optional arrowhead at the target end of the connector. */
  endArrow?: "none" | "triangle";
  /** Optional manual curve/elbow bend offset in stage units (dragged directly on Stage). */
  curveOffset?: { x: number; y: number };
}

export type StageStrokeAnimKind = "none" | "beam" | "trace" | "spin" | "pulse";

export interface StageStrokeAnim {
  kind: StageStrokeAnimKind;
  /** Cycles per second for beam/spin/pulse, or trace speed multiplier (1.0 = 1s full loop, 2.0 = 0.5s fast trace). */
  speed?: number;
  /** Fraction of perimeter lit by the racing beam (0.1..0.85, default 0.34). */
  length?: number;
  /** Optional second/accent color (glow tip for beam/trace, partner color for gradient spin, peak color for pulse). */
  color2?: string;
  /** Reverse travel direction (counter-clockwise). */
  reverse?: boolean;
  /** Base border visibility underneath a racing beam (0..0.6, default 0.18). */
  trackOpacity?: number;
}

export interface StageElement {
  id: string;
  kind: StageElementKind;
  name?: string;
  /** Shared anchor ID linking this element seamlessly across consecutive scenes (Cinetic match-cut continuity). */
  matchCutId?: string;
  /** When true, ignores pointer clicks/drags/marquee on the stage canvas so background cards stay put. */
  locked?: boolean;
  // Its state before any beat changes it.
  props: StageProps;
  // The stack laying it out (its own x/y are then ignored).
  parent?: string;
  // "hug": its size is its content's (a text's measured box; a stack's laid-out children) - width
  // still caps how wide text may run before it wraps. Default: the size in props.
  fit?: "hug";
  textLook?: StageTextLook;
  stack?: StageStack;
  // A shape's corners (stage units; half its height makes a pill) and an outline just inside its edge.
  // A gradient runs from the element's colour to `to`, at a CSS angle (180 = top to bottom); a
  // shadow is CSS's box-shadow: offset, blur radius (stage units), colour.
  // A ring's or pie's start (degrees clockwise from the top) and its ends (round: a progress ring's);
  // mirrored forms (a right triangle, an arrow, a bubble's tail); where along the bottom the tail is.
  // The outline can sit inside the edge (default), on it, or outside it. A radial gradient runs from
  // the centre outward.
  shape?: {
    radius?: number;
    // dash: a dashed or dotted outline, `length` and `gap` in stage units, marching at `flow` units a second.
    // anim: GPU animated border mode (racing laser beam, draw-on perimeter trace, rotating gradient spin, or breathing pulse).
    stroke?: {
      color: string;
      width: number;
      align?: "inside" | "center" | "outside";
      dash?: { style: "dash" | "dot"; length: number; gap: number; flow?: number };
      anim?: StageStrokeAnim;
    };
    gradient?: { to: string; angle?: number; type?: "linear" | "radial" };
    shadow?: { color: string; blur: number; x?: number; y?: number };
    start?: number;
    caps?: "round" | "flat";
    flipX?: boolean;
    flipY?: boolean;
    tail?: number;
  };
  // An icon's name in the shared set (stickerIcons.ts). With a frame, it sits smaller inside a
  // rounded outline of its own colour (stage units), on `fill` if given.
  icon?: { name: string; frame?: { radius: number; width: number; fill?: string } };
  connector?: StageConnector;
  // A picture filling the box (cover: cropped to fill it; contain: all of it, letterboxed on the
  // element's colour). Its corners, outline and shadow are `shape`'s.
  image?: {
    src: string;
    fit?: "cover" | "contain";
    // Arrives as a grid of coloured dots that take on the picture's colours and merge into it.
    reveal?: "dots";
    dots?: { cell?: number; palette?: string[] };
  };
  /** Multi-point Bezier curve/ribbon spec when kind === "path". */
  path?: StagePathRibbon;
  /** Photorealistic studio device bezel spec when kind === "device". */
  device?: StageDeviceSpec;
  /** GPU compositing blend mode (defaults to "normal"). */
  blendMode?: StageBlendMode;
  /** Per-element entrance/retarget delay in seconds inside each beat (overrides layer-order stagger when set). */
  delay?: number;
  /** Easing mode for this element's beat transitions (defaults to physics "spring"). */
  easing?: StageEasingKind;
  /** Transition duration in seconds when easing !== "spring" (default 0.65s). */
  easeDuration?: number;
  /** Custom cubic-bezier [x1, y1, x2, y2] control points when easing === "cubic". */
  cubicBezier?: [number, number, number, number];
  /** Animated diagonal specular gloss sheen sweep over cards/buttons/screens. */
  sheen?: StageSheenSpec;
  /** Optional element-level impact & optical FX (chromatic split, shockwave ring). */
  fx?: StageFxSpec;
  bind?: Partial<Record<StageBindableProp, StageBinding>>;
  when?: StageCondition[];
  // Overrides the scene's spring for this element's own moves.
  spring?: SpringPreset;
  enter?: Partial<StageTransitionStyle>;
  exit?: Partial<StageTransitionStyle>;
  loops?: StageLoop[];
  textReveal?: StageTextReveal;
}

export interface StageCamera {
  // 1 = 100% (default), > 1 zooms in, < 1 zooms out.
  zoom?: number;
  // Stage-unit offset from the stage's centre (positive moves camera right/down).
  panX?: number;
  panY?: number;
  // Clockwise camera roll in degrees.
  tilt?: number;
}

export type StageBeatSound = "none" | "whoosh" | "swoosh" | "swipe" | "pop" | "click" | "sparkle" | "boom";

/** Cinetic GPU compositing transitions fired across beat boundaries (preview == export). */
export type StageBeatTransitionKind =
  | "none"
  | "seam"
  | "halftone"
  | "bands"
  | "coarseCut"
  | "advancingMatte";

export interface StageBeatTransitionSpec {
  kind: StageBeatTransitionKind;
  /** Duration in seconds (default 0.38s). */
  duration?: number;
  /** Primary axis ("x" = horizontal, "y" = vertical). */
  axis?: "x" | "y";
  /** Leading-edge accent color for advancingMatte (default "#3b82f6"). */
  accentColor?: string;
  /** Band count (for "bands") or cell scale (for "halftone" / "coarseCut"). */
  density?: number;
}

/** Cinetic Rack Focus: keeps one focal element razor-sharp while pulling all other elements into shallow DoF blur. */
export interface StageRackFocusSpec {
  /** Element ID to hold in sharp focus (omit/empty to disable rack focus). */
  targetId?: string;
  /** Out-of-focus Gaussian blur radius in stage units (default 10). */
  blur: number;
}

export interface StageBeat {
  id: string;
  // Seconds from this beat's start to the next one's (the last beat's runs to the scene's end).
  hold: number;
  // Overrides the scene's spring and stagger for the moves into this beat.
  spring?: SpringPreset;
  stagger?: number;
  // Element id -> what changes in this beat.
  changes: Record<string, Partial<StageProps>>;
  // Element id -> the route it takes as it moves into this beat (straight when absent).
  paths?: Record<string, StagePath>;
  // Virtual camera framing in this beat (carries forward until a later beat changes it).
  camera?: StageCamera;
  // Optional per-beat background override (carries forward and smoothly crossfades or hard-cuts from previous beat).
  background?: StageBackground;
  // How this beat's background enters ("fade" = smooth 0.28s crossfade, "cut" = instant hard cut).
  bgTransition?: "fade" | "cut";
  // Optional Cinetic GPU compositing transition fired as this beat enters (seam, halftone, bands, coarseCut, advancingMatte).
  transition?: StageBeatTransitionSpec;
  // Optional Cinetic shallow depth-of-field rack focus (carries forward until cleared or retargeted).
  rackFocus?: StageRackFocusSpec;
  // Built-in SFX fired as this beat begins (overrides scene.beatSound; "none" silences).
  sound?: StageBeatSound;
}

export type StageBackgroundPattern = "none" | "dots" | "grid" | "scanlines" | "aurora";

export interface StageBackgroundStyle {
  // Paper texture overlay (GPU-rendered, crisp at any resolution).
  pattern?: StageBackgroundPattern;
  // Cell spacing in stage units (default 42 for dots, 56 for grid).
  patternSize?: number;
  // Pattern opacity 0..1 (default 0.16 dots, 0.09 grid).
  patternOpacity?: number;
  // Optional custom hex/css color for dots/grid (absent = auto light/dark ink).
  patternColor?: string;
  // Animated pattern drift speed in stage units/sec (0 = still).
  patternDrift?: number;
  // Studio backdrop effects (0..1): radial edge vignette, centre spotlight glow, subtle film grain.
  vignette?: number;
  glow?: number;
  grain?: number;
}

export type StageBackground =
  | { kind: "none" }
  | ({ kind: "color"; color: string } & StageBackgroundStyle)
  | ({ kind: "gradient"; from: string; to: string; angle?: number; radial?: boolean; motion?: number } & StageBackgroundStyle);

export interface StageScene {
  id: string;
  name?: string;
  // Output-timeline seconds - where the scene sits among the clips.
  startTime: number;
  layer?: number;
  // The stage's size in stage units (height is always 1080).
  width: number;
  height: number;
  background: StageBackground;
  // Bottom to top.
  elements: StageElement[];
  beats: StageBeat[];
  spring: SpringPreset;
  // How far the viewer stands from the stage, for elements tilted or moved in depth (stage units;
  // default 2000 - about a 30 degree view across a 1080 stage).
  perspective?: number;
  // Seconds between one element starting its move and the next, in stacking order.
  stagger: number;
  // Seconds between one new word of a text arriving and the next.
  wordStagger?: number;
  /** Directional optical motion blur shutter strength (0 = off, 0.5 = 180deg cinema shutter, 1 = strong whip blur). */
  motionBlur?: number;
  // Default sound fired on each beat (per-beat `sound` overrides it).
  beatSound?: StageBeatSound;
  channels?: StageChannel[];
}

export const STAGE_HEIGHT = 1080;

export const DEFAULT_ENTER: StageTransitionStyle = { dx: 0, dy: 24, scale: 1, blur: 10 };
export const DEFAULT_EXIT: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 10 };
// A connector draws itself on and fades away, unblurred.
export const CONNECTOR_ENTER: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 0, draw: 0 };
export const CONNECTOR_EXIT: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 0 };
// A Bezier path ribbon shoots on from head to tail (trimEnd 0->1) at full solid opacity and wipes off tail-first!
export const PATH_ENTER: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 0, opacity: 1, trimEnd: 0 };
export const PATH_EXIT: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 0, opacity: 1, trimStart: 1 };
// A dot-revealed picture: there at once, its dots doing the arriving.
export const DOTS_ENTER: StageTransitionStyle = { dx: 0, dy: 0, scale: 1, blur: 0, draw: 0, opacity: 1 };

export function defaultStageProps(overrides: Partial<StageProps> = {}): StageProps {
  return { x: 0, y: 0, width: 100, height: 100, anchorX: 0.5, anchorY: 0.5, scale: 1, rotation: 0, opacity: 1, blur: 0, visible: true, ...overrides };
}
