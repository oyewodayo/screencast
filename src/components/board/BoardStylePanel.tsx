// components/board/BoardStylePanel.tsx
//
// Per-item style controls for the Board editor's current selection - the one property-editing
// surface for every board item (see BoardText's own doc comment in boardTypes.ts for why text
// content itself is edited here too, not in-canvas). Branches on item kind: an all-image selection
// gets the original padding/border/corner-radius/frame-color controls (plus Replace image / Apply
// style to all), an all-text selection gets font/alignment/color/background controls (plus a
// content textarea when exactly one text item is selected - editing shared text across several
// boxes at once doesn't mean anything), and a mixed selection falls back to just the
// kind-independent controls (opacity, front/back, delete).
//
// Visual language: white cards floating on a tinted page background (not everything the same flat
// white BoardEditor.tsx's own toolbar sits on), one restrained neutral icon treatment per section
// header rather than a different accent per card (color stays reserved for what it's actually
// signaling - the kind badge up top, primary actions, destructive ones), and every slider as a
// two-row field (label + value badge, then a full-width track) rather than cramming both onto one
// line - the same "considered system, not just grouped boxes" bar the toolbar redesign set. All
// fields commit immediately on change (no debounce/live-preview split like the image editor's
// brightness/contrast sliders use - these are discrete numeric/color fields, not a continuous drag
// gesture that needs its own pre-commit staging).
import React, { ReactNode, useState } from "react";
import { useBrandKit } from "../../hooks/useBrandKit";
import { brandPaletteSwatches } from "../../utils/brandKit";
import GrammarLintStrip from "../common/GrammarLintStrip";
import {
  IoBrushOutline,
  IoBulbOutline,
  IoChevronBack,
  IoChevronDown,
  IoChevronForward,
  IoChevronUp,
  IoColorFillOutline,
  IoColorFilterOutline,
  IoContrastOutline,
  IoCopyOutline,
  IoCropOutline,
  IoDownloadOutline,
  IoExpandOutline,
  IoEyeOutline,
  IoImageOutline,
  IoEllipseOutline,
  IoLockClosed,
  IoLockOpenOutline,
  IoOptionsOutline,
  IoShapesOutline,
  IoSparklesOutline,
  IoSquareOutline,
  IoSunnyOutline,
  IoSwapHorizontalOutline,
  IoText,
  IoTrashOutline,
} from "react-icons/io5";
import { TbArrowBigRight, TbArrowsMove, TbArrowUpRight, TbBlur, TbEraser, TbFlipHorizontal, TbFlipVertical, TbHexagon, TbLine, TbOctagon, TbPentagon, TbScissors, TbStackFront, TbStar, TbTriangle } from "react-icons/tb";
import type { CutoutRefineMode } from "../../handlers/cutoutRefineHandlers";
import {
  BOARD_BLEND_MODES,
  BoardBlendMode,
  BoardBlur,
  BoardGradientBackground,
  BoardImage,
  BoardImageAdjustments,
  BoardImageMaskShape,
  BoardItem,
  BoardShadow,
  BoardShape,
  BoardText,
} from "../../utils/boardTypes";
import { BOARD_FONT_GROUPS, BOARD_FONT_OPTIONS } from "../../utils/boardFonts";
import { growTextItemToFitContent } from "../../handlers/boardHandlers";
import ColorInput from "../common/ColorInput";

const DEFAULT_SHADOW: BoardShadow = { blur: 16, offsetX: 0, offsetY: 6, color: "rgba(0,0,0,0.35)" };

interface ImageFramePreset {
  id: string;
  label: string;
  title: string;
  patch: Pick<BoardImage, "padding" | "borderWidth" | "borderColor" | "cornerRadius" | "backgroundColor" | "shadow">;
}

const IMAGE_FRAME_PRESETS: ImageFramePreset[] = [
  {
    id: "clean",
    label: "Clean",
    title: "Flat image with no border or shadow",
    patch: { padding: 0, borderWidth: 0, borderColor: "#ffffff", cornerRadius: 0, backgroundColor: "transparent", shadow: undefined },
  },
  {
    id: "soft-card",
    label: "Soft Card",
    title: "Rounded corners with a gentle studio drop shadow",
    patch: {
      padding: 0,
      borderWidth: 0,
      borderColor: "#ffffff",
      cornerRadius: 20,
      backgroundColor: "transparent",
      shadow: { blur: 28, offsetX: 0, offsetY: 12, color: "rgba(0,0,0,0.28)" },
    },
  },
  {
    id: "shot",
    label: "Shot",
    title: "Beautified screenshot frame with subtle border and deep shadow",
    patch: {
      padding: 0,
      borderWidth: 2,
      borderColor: "#ffffff",
      cornerRadius: 18,
      backgroundColor: "transparent",
      shadow: { blur: 40, offsetX: 0, offsetY: 18, color: "rgba(0,0,0,0.38)" },
    },
  },
  {
    id: "polaroid",
    label: "Polaroid",
    title: "Classic white photo print frame with soft shadow",
    patch: {
      padding: 18,
      borderWidth: 0,
      borderColor: "#ffffff",
      cornerRadius: 6,
      backgroundColor: "#ffffff",
      shadow: { blur: 22, offsetX: 0, offsetY: 10, color: "rgba(0,0,0,0.24)" },
    },
  },
  {
    id: "cutout",
    label: "Cutout",
    title: "Transparent frame with crisp shadow — pairs with Remove background",
    patch: {
      padding: 0,
      borderWidth: 0,
      borderColor: "#ffffff",
      cornerRadius: 0,
      backgroundColor: "transparent",
      shadow: { blur: 24, offsetX: 0, offsetY: 10, color: "rgba(0,0,0,0.45)" },
    },
  },
];

const IMAGE_MASK_PICKS: { value: BoardImageMaskShape; label: string }[] = [
  { value: "rect", label: "Rect" },
  { value: "circle", label: "Circle" },
  { value: "squircle", label: "Squircle" },
  { value: "arch", label: "Arch" },
  { value: "diamond", label: "Diamond" },
  { value: "hexagon", label: "Hex" },
  { value: "star", label: "Star" },
  { value: "heart", label: "Heart" },
];

const PHOTO_FILTER_PRESETS: { id: string; label: string; adj: BoardImageAdjustments | undefined }[] = [
  { id: "original", label: "Original", adj: undefined },
  { id: "vivid", label: "Vivid", adj: { brightness: 105, contrast: 114, saturation: 132 } },
  { id: "bw", label: "B&W", adj: { brightness: 102, contrast: 115, saturation: 0 } },
  { id: "noir", label: "Noir", adj: { brightness: 94, contrast: 138, saturation: 0 } },
  { id: "warm", label: "Warm", adj: { brightness: 104, contrast: 106, saturation: 118, sepia: 28 } },
  { id: "cool", label: "Cool", adj: { brightness: 102, contrast: 108, saturation: 92, hue: -12 } },
  { id: "fade", label: "Fade", adj: { brightness: 108, contrast: 84, saturation: 82, sepia: 12 } },
  { id: "cinema", label: "Cinema", adj: { brightness: 96, contrast: 122, saturation: 114, sepia: 14 } },
];

const TEXT_STYLE_PRESETS: { id: string; label: string; patch: Partial<BoardText> }[] = [
  {
    id: "clean",
    label: "Clean",
    patch: { color: "#111111", backgroundColor: null, strokeWidth: 0, shadow: undefined, textTransform: "none", letterSpacing: 0 },
  },
  {
    id: "yt-punch",
    label: "YouTube",
    patch: {
      fontWeight: "bold",
      color: "#ffffff",
      backgroundColor: null,
      strokeWidth: 4,
      strokeColor: "#000000",
      shadow: { blur: 18, offsetX: 0, offsetY: 6, color: "rgba(0,0,0,0.65)" },
      textTransform: "uppercase",
      letterSpacing: 1,
    },
  },
  {
    id: "neon",
    label: "Neon Glow",
    patch: {
      fontWeight: "bold",
      color: "#ffffff",
      backgroundColor: null,
      strokeWidth: 1,
      strokeColor: "#38bdf8",
      shadow: { blur: 26, offsetX: 0, offsetY: 0, color: "#38bdf8" },
      textTransform: "none",
    },
  },
  {
    id: "badge",
    label: "Badge Pill",
    patch: {
      fontWeight: "bold",
      color: "#ffffff",
      backgroundColor: "#2563eb",
      cornerRadius: 28,
      padding: 14,
      strokeWidth: 0,
      shadow: { blur: 18, offsetX: 0, offsetY: 8, color: "rgba(37,99,235,0.4)" },
      textTransform: "uppercase",
      letterSpacing: 1.5,
    },
  },
  {
    id: "editorial",
    label: "Editorial",
    patch: {
      fontWeight: "normal",
      fontStyle: "italic",
      color: "#ffffff",
      backgroundColor: null,
      strokeWidth: 0,
      shadow: { blur: 14, offsetX: 0, offsetY: 4, color: "rgba(0,0,0,0.45)" },
      textTransform: "none",
      letterSpacing: 0.5,
    },
  },
];

const DEFAULT_SHAPE_GRADIENT: BoardGradientBackground = { from: "#3b82f6", to: "#8b5cf6", angleDeg: 135 };

// Same shapeType/sides/points parameterization as BoardEditor.tsx's SHAPE_ADD_PRESETS (Triangle/
// Pentagon/Hexagon/Octagon all share the "polygon" shapeType at a different `sides` - see
// BoardShape's own doc comment in boardTypes.ts), but this list SWITCHES the current selection's
// type rather than creating a new item, so it only needs the icon/title/target fields, not a label
// or add-menu group.
const SHAPE_TYPE_PICKS: { icon: ReactNode; title: string; shapeType: BoardShape["shapeType"]; sides?: number; points?: number }[] = [
  { icon: <IoSquareOutline size={14} />, title: "Rectangle", shapeType: "rectangle" },
  { icon: <IoEllipseOutline size={14} />, title: "Ellipse", shapeType: "ellipse" },
  { icon: <TbTriangle size={14} />, title: "Triangle", shapeType: "polygon", sides: 3 },
  { icon: <TbPentagon size={14} />, title: "Pentagon", shapeType: "polygon", sides: 5 },
  { icon: <TbHexagon size={14} />, title: "Hexagon", shapeType: "polygon", sides: 6 },
  { icon: <TbOctagon size={14} />, title: "Octagon", shapeType: "polygon", sides: 8 },
  { icon: <TbStar size={14} />, title: "Star", shapeType: "star", points: 5 },
  { icon: <TbLine size={14} />, title: "Line", shapeType: "line" },
  { icon: <TbArrowUpRight size={14} />, title: "Arrow", shapeType: "arrow" },
  { icon: <TbArrowBigRight size={14} />, title: "Block arrow", shapeType: "block-arrow" },
];

// Which shapeTypes have an interior worth filling - a straight line/arrow has none (see BoardShape's
// own doc comment), everything else does.
const SHAPE_FILL_TYPES: BoardShape["shapeType"][] = ["rectangle", "ellipse", "polygon", "star", "block-arrow"];

// A native <input type="color"> only ever accepts/reports a 6-digit hex - it silently rejects an
// rgba() string outright, which is how DEFAULT_SHADOW's own color (and any shadow color set some
// other way) is stored. Converts just enough to seed the swatch's displayed value; editing through
// the swatch itself then writes back a plain opaque hex, same "no alpha via a plain color input"
// limitation every other ColorField in this panel already has.
function rgbaToHex(color: string): string {
  const match = color.match(/rgba?\(([^)]+)\)/i);
  if (match) {
    const [r, g, b] = match[1].split(",").map((part) => parseFloat(part.trim()));
    if ([r, g, b].every((n) => Number.isFinite(n))) {
      const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
      return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }
  }
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#000000";
}

interface BoardStylePanelProps {
  items: BoardItem[]; // the full selected set - fields showing a mixed value across them just show the first one's
  onChange: (before: BoardItem[], after: BoardItem[]) => void;
  onDelete: (ids: Set<string>) => void;
  // Copies every selected item (offset slightly, selects the copies) - see BoardEditor.tsx's
  // handleDuplicateSelected. Also reachable via Ctrl+D and BoardCanvas.tsx's own right-click menu;
  // all three just call this same handler.
  onDuplicate: (ids: Set<string>) => void;
  onBringToFront: (ids: Set<string>) => void;
  onSendToBack: (ids: Set<string>) => void;
  // "Apply this image's/text's style to every other image/text on the board" - copies everything
  // this panel edits EXCEPT geometry/identity/content onto every other item of the same kind,
  // regardless of selection (see BoardEditor.tsx's handleApplyImageStyleToAll/
  // handleApplyTextStyleToAll for exactly what counts as "style"). Only offered for a single-item
  // selection - "apply THIS one's style" stops meaning anything once several are already selected
  // with potentially different values of their own. `boardImageCount`/`boardTextCount` are the
  // WHOLE board's totals (not just the selection) so the button can hide itself when there's
  // nothing else on the board to apply to.
  onApplyStyleToAllImages: (source: BoardImage) => void;
  onApplyStyleToAllTexts: (source: BoardText) => void;
  onApplyStyleToAllBlurs: (source: BoardBlur) => void;
  onApplyStyleToAllShapes: (source: BoardShape) => void;
  boardImageCount: number;
  boardTextCount: number;
  boardBlurCount: number;
  boardShapeCount: number;
  // Swaps the selected image's underlying photo, keeping its position/size/rotation/style exactly
  // as they are (see BoardEditor.tsx's handleReplaceImage) - single-image selection only, same
  // reasoning as onApplyStyleToAllImages above. Also reachable from BoardCanvas.tsx's own
  // right-click menu on a single image tile - this button and that menu item both just call this
  // same prop.
  onReplaceImage: (image: BoardImage) => void;
  isReplacingImage: boolean;
  onRemoveBackground?: (image: BoardImage) => void;
  onCancelRemoveBackground?: () => void;
  isRemovingBackground?: boolean;
  onDownloadImage?: (image: BoardImage) => void;
  isDownloadingImage?: boolean;
  // Moves every selected item by (dx, dy) * step - the same function the keyboard arrow-key handler
  // calls (see BoardEditor.tsx's handleNudge), so a click here and pressing an arrow key always
  // agree on what "nudge" means. Works for any selection regardless of kind - position is the one
  // thing every board item shares, unlike the kind-specific cards below.
  onNudge: (dx: number, dy: number, step: number) => void;
  onFitImageToCanvas?: (image: BoardImage, mode: "fit" | "fill") => void;
  onAutoRestoreImage?: (image: BoardImage) => void;
  onSunGlarePresetImage?: (image: BoardImage) => void;
  onToggleDeglare?: (image: BoardImage) => void;
  onToggleRefineCutout?: (image: BoardImage) => void;
  onOpenRelight?: (image: BoardImage) => void;
  deglareImageId?: string | null;
  deglareRadius?: number;
  onDeglareRadiusChange?: (radius: number) => void;
  deglareStrength?: number;
  onDeglareStrengthChange?: (strength: number) => void;
  refineCutoutImageId?: string | null;
  refineCutoutMode?: CutoutRefineMode;
  onRefineCutoutModeChange?: (mode: CutoutRefineMode) => void;
  refineCutoutRadius?: number;
  onRefineCutoutRadiusChange?: (radius: number) => void;
  refineCutoutEdgeSnap?: boolean;
  onRefineCutoutEdgeSnapChange?: (enabled: boolean) => void;
  comparingOriginal?: boolean;
  onComparingOriginalChange?: (comparing: boolean) => void;
  offsetRight?: boolean;
  docked?: boolean;
}

// ---- Shared field primitives -------------------------------------------------------------------
// Small building blocks so every card below renders the exact same field shape rather than each
// hand-rolling its own label/value/input markup - what makes the panel read as one system.

// Deliberately no shadow (a shadow on top of an already-tinted page background read as the card
// "bulging out" rather than sitting in it) - just a hairline border a shade lighter than the panel
// background's own tint, enough to separate one section from the next without the card looking
// like a sticker pasted on top.
const CARD = "rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200/60 dark:border-neutral-800/80 p-3.5 flex flex-col gap-3.5";
const SWATCH = "w-8 h-8 rounded-lg cursor-pointer border-2 border-white dark:border-neutral-900 ring-1 ring-neutral-200 dark:ring-neutral-700 shadow-sm shrink-0";
const GHOST_BUTTON =
  "px-2.5 py-2 rounded-lg text-xs font-semibold text-neutral-600 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors disabled:opacity-50 disabled:pointer-events-none";
const SEGMENT_ON = "bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400";
const SEGMENT_OFF = "text-neutral-500 dark:text-neutral-400 hover:bg-neutral-50 dark:hover:bg-neutral-800";

const SectionHeader: React.FC<{ icon: ReactNode; label: string }> = ({ icon, label }) => (
  <div className="flex items-center gap-2">
    <div className="w-5 h-5 rounded-md flex items-center justify-center bg-neutral-100 dark:bg-neutral-800 text-neutral-400 dark:text-neutral-500">{icon}</div>
    <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">{label}</span>
  </div>
);

// The value badge (e.g. "36px") doubles as a click-to-edit number field - dragging the slider isn't
// precise enough to land on an exact value, so typing one directly is the other half of this
// control, not a separate feature. `isEditingValue`/`draftValue` are local UI state (which mode this
// one field is in right now), not the field's actual value - that still comes from `value`/
// `onChange` same as the slider itself, and both fire on every keystroke for the same real-time
// effect the slider already has, only clamping to [min, max] on commit (blur/Enter) so a value
// typed mid-edit (e.g. "1" on the way to "12") isn't force-clamped before the user finishes typing.
const SliderField: React.FC<{ label: string; value: number; display: string; min: number; max: number; step?: number; onChange: (v: number) => void }> = ({
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}) => {
  const [isEditingValue, setIsEditingValue] = useState(false);
  const [draftValue, setDraftValue] = useState("");

  const commit = (raw: string): void => {
    const parsed = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(parsed)) onChange(Math.min(max, Math.max(min, parsed)));
    setIsEditingValue(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">{label}</span>
        {isEditingValue ? (
          <input
            type="number"
            autoFocus
            value={draftValue}
            min={min}
            max={max}
            step={step ?? 1}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setDraftValue(e.target.value);
              const parsed = Number(e.target.value);
              if (e.target.value.trim() !== "" && Number.isFinite(parsed)) onChange(parsed);
            }}
            onBlur={(e) => commit(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.preventDefault();
                setIsEditingValue(false);
              }
            }}
            className="w-14 text-[11px] font-semibold tabular-nums text-neutral-700 dark:text-neutral-200 bg-white dark:bg-neutral-900 border border-blue-300 dark:border-blue-500/50 rounded-md px-1.5 py-0.5 text-right outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftValue(String(value));
              setIsEditingValue(true);
            }}
            title="Click to type an exact value"
            className="text-[11px] font-semibold tabular-nums text-neutral-500 dark:text-neutral-400 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 px-1.5 py-0.5 rounded-md transition-colors"
          >
            {display}
          </button>
        )}
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-blue-500" />
    </div>
  );
};

const ColorField: React.FC<{ label: string; value: string; onChange: (v: string) => void; dimmed?: boolean }> = ({ label, value, onChange, dimmed }) => {
  const { brandKit } = useBrandKit();
  const swatches = brandPaletteSwatches(brandKit);
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">{label}</span>
        <ColorInput value={value} onChange={(e) => onChange(e.target.value)} className={`${SWATCH} ${dimmed ? "opacity-30" : ""}`} />
      </label>
      <div className="flex items-center justify-end gap-1">
        <span className="text-[9.5px] text-neutral-400 mr-0.5">Brand</span>
        {swatches.map((s) => (
          <button
            key={s.label}
            type="button"
            title={`${s.label} (${s.color})`}
            onClick={() => onChange(s.color)}
            className={`w-3.5 h-3.5 rounded-full border transition-transform hover:scale-110 ${
              value.toLowerCase() === s.color.toLowerCase()
                ? "border-blue-500 ring-1 ring-blue-500"
                : "border-black/15 dark:border-white/20"
            }`}
            style={{ backgroundColor: s.color }}
          />
        ))}
      </div>
    </div>
  );
};

const BoardStylePanel: React.FC<BoardStylePanelProps> = ({
  items,
  onChange,
  onDelete,
  onDuplicate,
  onBringToFront,
  onSendToBack,
  onApplyStyleToAllImages,
  onApplyStyleToAllTexts,
  onApplyStyleToAllBlurs,
  onApplyStyleToAllShapes,
  boardImageCount,
  boardTextCount,
  boardBlurCount,
  boardShapeCount,
  onReplaceImage,
  isReplacingImage,
  onRemoveBackground,
  onCancelRemoveBackground,
  isRemovingBackground,
  onDownloadImage,
  isDownloadingImage,
  onNudge,
  onFitImageToCanvas,
  onAutoRestoreImage,
  onSunGlarePresetImage,
  onToggleDeglare,
  onToggleRefineCutout,
  onOpenRelight,
  deglareImageId = null,
  deglareRadius = 85,
  onDeglareRadiusChange,
  deglareStrength = 0.85,
  onDeglareStrengthChange,
  refineCutoutImageId = null,
  refineCutoutMode = "restore",
  onRefineCutoutModeChange,
  refineCutoutRadius = 64,
  onRefineCutoutRadiusChange,
  refineCutoutEdgeSnap = true,
  onRefineCutoutEdgeSnapChange,
  comparingOriginal = false,
  onComparingOriginalChange,
  offsetRight,
  docked,
}) => {
  if (items.length === 0) return null;
  const primary = items[0];
  const ids = new Set(items.map((item) => item.id));

  // Narrowed once here rather than re-filtering inline at each field below - also what lets
  // setImageField/setTextField/setBlurField/setShapeField stay fully typed against
  // BoardImage/BoardText/BoardBlur/BoardShape instead of casting.
  const imageItems = items.filter((item): item is BoardImage => item.kind === "image");
  const textItems = items.filter((item): item is BoardText => item.kind === "text");
  const blurItems = items.filter((item): item is BoardBlur => item.kind === "blur");
  const shapeItems = items.filter((item): item is BoardShape => item.kind === "shape");
  const allImages = imageItems.length === items.length;
  const allText = textItems.length === items.length;
  const allBlur = blurItems.length === items.length;
  const allShapes = shapeItems.length === items.length;
  const allLocked = items.every((item) => item.locked);
  const kindLabel = allText ? "text" : allBlur ? "blur" : allShapes ? "shape" : "image";

  const setImageField = <K extends keyof BoardImage>(key: K, value: BoardImage[K]): void => {
    onChange(imageItems, imageItems.map((img) => ({ ...img, [key]: value, updatedAt: Date.now() })));
  };
  // growTextItemToFitContent after every field change (not just text/fontSize) - harmless for a
  // field that doesn't affect wrapping (its own grow-only check just finds nothing to grow), and
  // means every path that could make wrapped content taller - font size, font family/weight/style,
  // padding - grows the box automatically without needing its own separate special-cased setter.
  const setTextField = <K extends keyof BoardText>(key: K, value: BoardText[K]): void => {
    const growWidth =
      key === "text" ||
      key === "fontSize" ||
      key === "fontFamily" ||
      key === "fontWeight" ||
      key === "letterSpacing" ||
      key === "textTransform";
    onChange(
      textItems,
      textItems.map((t) =>
        growTextItemToFitContent({ ...t, [key]: value, updatedAt: Date.now() }, { growWidth })
      )
    );
  };
  const setBlurField = <K extends keyof BoardBlur>(key: K, value: BoardBlur[K]): void => {
    onChange(blurItems, blurItems.map((b) => ({ ...b, [key]: value, updatedAt: Date.now() })));
  };
  const setShapeField = <K extends keyof BoardShape>(key: K, value: BoardShape[K]): void => {
    onChange(shapeItems, shapeItems.map((s) => ({ ...s, [key]: value, updatedAt: Date.now() })));
  };
  const setOpacity = (value: number): void => {
    onChange(items, items.map((item) => ({ ...item, opacity: value, updatedAt: Date.now() })));
  };
  const setBlendMode = (blendMode: BoardBlendMode): void => {
    onChange(items, items.map((item) => ({ ...item, blendMode: blendMode === "source-over" ? undefined : blendMode, updatedAt: Date.now() })));
  };
  const toggleFlip = (axis: "flipH" | "flipV"): void => {
    const nextVal = !primary[axis];
    onChange(items, items.map((item) => ({ ...item, [axis]: nextVal, updatedAt: Date.now() })));
  };
  const setImageAdjustment = <K extends keyof BoardImageAdjustments>(key: K, value: BoardImageAdjustments[K]): void => {
    onChange(
      imageItems,
      imageItems.map((img) => ({
        ...img,
        adjustments: { ...(img.adjustments ?? {}), [key]: value },
        updatedAt: Date.now(),
      }))
    );
  };

  return (
    <div
      className={
        docked
          ? "w-full h-full bg-white dark:bg-neutral-900 flex flex-col overflow-hidden text-neutral-800 dark:text-neutral-200"
          : `absolute top-3 ${offsetRight ? "right-[276px]" : "right-3"} bottom-[calc(var(--docker-height,60px)+10px)] w-72 bg-white dark:bg-neutral-900 ring-1 ring-black/[0.08] dark:ring-white/[0.09] rounded-2xl shadow-[0_12px_40px_-12px_rgba(0,0,0,0.18),0_2px_6px_-2px_rgba(0,0,0,0.06)] flex flex-col overflow-hidden text-neutral-800 dark:text-neutral-200 z-30`
      }
    >
      <div className="shrink-0 p-3.5 border-b border-black/[0.05] dark:border-white/[0.06] flex items-center gap-2.5">
        <div
          className={`flex items-center justify-center w-9 h-9 rounded-xl shrink-0 text-white shadow-sm ${
            allText
              ? "bg-gradient-to-br from-purple-500 to-fuchsia-600"
              : allImages
              ? "bg-gradient-to-br from-blue-500 to-indigo-600"
              : allBlur
              ? "bg-gradient-to-br from-slate-500 to-slate-700"
              : allShapes
              ? "bg-gradient-to-br from-emerald-500 to-teal-600"
              : "bg-gradient-to-br from-neutral-500 to-neutral-700"
          }`}
        >
          {allText ? <IoText size={16} /> : allBlur ? <TbBlur size={17} /> : allShapes ? <IoShapesOutline size={16} /> : <IoImageOutline size={16} />}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-neutral-800 dark:text-neutral-100 truncate">
            {items.length > 1 ? `${items.length} items selected` : allText ? "Text" : allBlur ? "Blur" : allShapes ? "Shape" : "Image"}
          </p>
          <p className="text-[11px] text-neutral-400 dark:text-neutral-500">Style &amp; layout</p>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 pb-6 flex flex-col gap-3.5">
        {allImages && imageItems.length >= 1 && (() => {
          const target = imageItems[imageItems.length - 1];
          const isDeglaringThis = deglareImageId === target.id;
          const isRefiningThis = refineCutoutImageId === target.id;
          const adj = target.adjustments;
          const hasOptical =
            Math.abs(adj?.dehaze ?? 0) > 0 ||
            Math.abs(adj?.highlights ?? 0) > 0 ||
            Math.abs(adj?.shadows ?? 0) > 0 ||
            Math.abs(adj?.clarity ?? 0) > 0 ||
            Math.abs(adj?.sharpen ?? 0) > 0 ||
            Math.abs(adj?.warmth ?? 0) > 0;
          return (
            <div className={CARD}>
              <div className="flex items-center justify-between">
                <SectionHeader icon={<IoSparklesOutline size={12} />} label="Image Tools & Restore" />
                {hasOptical && (
                  <button
                    type="button"
                    onClick={() =>
                      setImageField("adjustments", {
                        ...(adj ?? {}),
                        dehaze: 0,
                        highlights: 0,
                        shadows: 0,
                        clarity: 0,
                        sharpen: 0,
                        warmth: 0,
                      })
                    }
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>

              {/* Full parity with the canvas floating bar: Relight, Restore, Erase Ray, Cutout, Fit, Replace, Front, Duplicate, Delete */}
              <div className="grid grid-cols-2 gap-1.5">
                {onOpenRelight && (
                  <button
                    type="button"
                    title="Open 3D Relight Studio — interactive 3D studio lights on this photo (Shortcut: L)"
                    onClick={() => onOpenRelight(target)}
                    className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 transition-colors shadow-xs"
                  >
                    <IoBulbOutline size={13} className="shrink-0" />
                    <span className="truncate">Relight</span>
                  </button>
                )}
                {onAutoRestoreImage && (
                  <button
                    type="button"
                    title="1-click Crystal Clear auto-restore (dehaze, highlights, shadows & clarity)"
                    onClick={() => onAutoRestoreImage(target)}
                    className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-semibold bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200 transition-colors shadow-xs"
                  >
                    <IoSparklesOutline size={13} className="shrink-0" />
                    <span className="truncate">Restore</span>
                  </button>
                )}
                {onToggleDeglare && (
                  <button
                    type="button"
                    title="Light-Ray / Glare Eraser Brush — paint over light rays or glare streaks (Shortcut: G)"
                    onClick={() => onToggleDeglare(target)}
                    className={`flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-semibold transition-colors border ${
                      isDeglaringThis
                        ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                        : "bg-blue-50/80 dark:bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-500/25 hover:bg-blue-100 dark:hover:bg-blue-500/20"
                    }`}
                  >
                    <IoBrushOutline size={13} className="shrink-0" />
                    <span className="truncate">{isDeglaringThis ? "Done Brush" : "Erase Ray"}</span>
                  </button>
                )}
                {onSunGlarePresetImage && (
                  <button
                    type="button"
                    title="Sun Glare preset for backlit outdoor photos"
                    onClick={() => onSunGlarePresetImage(target)}
                    className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border border-neutral-200/80 dark:border-neutral-700 transition-colors"
                  >
                    <IoSunnyOutline size={13} className="shrink-0" />
                    <span className="truncate">Sun Glare</span>
                  </button>
                )}
                {onRemoveBackground && (
                  <button
                    type="button"
                    onClick={() => (isRemovingBackground ? onCancelRemoveBackground?.() : onRemoveBackground(target))}
                    disabled={!isRemovingBackground && isReplacingImage}
                    title={isRemovingBackground ? "Cancel background removal (Esc)" : "Remove background with AI (Cutout)"}
                    className={`flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium transition-colors border disabled:opacity-50 ${
                      isRemovingBackground
                        ? "bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-400 border-red-200 dark:border-red-500/30 hover:bg-red-100 dark:hover:bg-red-500/25"
                        : "text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border-neutral-200/80 dark:border-neutral-700"
                    }`}
                  >
                    {isRemovingBackground ? (
                      <>
                        <span className="w-3 h-3 border-2 border-red-500 border-t-transparent rounded-full animate-spin shrink-0" />
                        <span className="truncate">Cancel</span>
                      </>
                    ) : (
                      <>
                        <TbScissors size={13} className="shrink-0" />
                        <span className="truncate">Cutout</span>
                      </>
                    )}
                  </button>
                )}
                {onToggleRefineCutout && (
                  <button
                    type="button"
                    onClick={() => onToggleRefineCutout(target)}
                    disabled={isRemovingBackground}
                    title="Refine Cutout Mask — Restore accidentally erased people or Erase leftover background (Shortcut: M)"
                    className={`flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-semibold transition-colors border disabled:opacity-50 ${
                      isRefiningThis
                        ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                        : target.originalAssetFileName
                          ? "bg-emerald-50/80 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-500/25 hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
                          : "text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border-neutral-200/80 dark:border-neutral-700"
                    }`}
                  >
                    <TbEraser size={13} className="shrink-0" />
                    <span className="truncate">{isRefiningThis ? "Done Mask" : "Refine Mask"}</span>
                  </button>
                )}
                {onFitImageToCanvas && (
                  <button
                    type="button"
                    title="Fit image to canvas (Shift+Click to fill edge-to-edge)"
                    onClick={(e) => onFitImageToCanvas(target, e.shiftKey ? "fill" : "fit")}
                    className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border border-neutral-200/80 dark:border-neutral-700 transition-colors"
                  >
                    <IoExpandOutline size={13} className="shrink-0" />
                    <span className="truncate">Fit</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onReplaceImage(target)}
                  disabled={isReplacingImage || isRemovingBackground}
                  title="Replace selected image"
                  className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border border-neutral-200/80 dark:border-neutral-700 transition-colors disabled:opacity-50"
                >
                  <IoSwapHorizontalOutline size={13} className="shrink-0" />
                  <span className="truncate">{isReplacingImage ? "Replacing…" : "Replace"}</span>
                </button>
                {onDownloadImage && (
                  <button
                    type="button"
                    onClick={() => onDownloadImage(target)}
                    disabled={isReplacingImage || isRemovingBackground || isDownloadingImage}
                    title="Download selected image"
                    className="flex items-center justify-center gap-1.5 h-8 px-2 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 border border-neutral-200/80 dark:border-neutral-700 transition-colors disabled:opacity-50"
                  >
                    <IoDownloadOutline size={13} className="shrink-0" />
                    <span className="truncate">Download</span>
                  </button>
                )}
              </div>

              {/* Layer quick row matching the right half of the floating bar: Bring to front, Duplicate, Delete */}
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  title="Bring to front"
                  onClick={() => onBringToFront(ids)}
                  className="flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium text-neutral-600 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors"
                >
                  <TbStackFront size={13} /> Front
                </button>
                <button
                  type="button"
                  title="Duplicate (Ctrl+D)"
                  onClick={() => onDuplicate(ids)}
                  className="flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium text-neutral-600 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors"
                >
                  <IoCopyOutline size={12} /> Copy
                </button>
                <button
                  type="button"
                  title="Delete selected"
                  onClick={() => onDelete(ids)}
                  className="flex items-center justify-center gap-1 h-7 px-2 rounded-lg text-[11px] font-medium text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors"
                >
                  <IoTrashOutline size={12} /> Delete
                </button>
              </div>

              {isDeglaringThis && onDeglareRadiusChange && onDeglareStrengthChange && (
                <div className="flex flex-col gap-2.5 p-2.5 rounded-lg bg-blue-50/70 dark:bg-blue-500/10 border border-blue-500/20">
                  <p className="text-[11px] leading-snug text-neutral-600 dark:text-neutral-300">
                    Paint directly along the sunbeam on the canvas. Press <span className="font-semibold">[</span> / <span className="font-semibold">]</span> to resize, <span className="font-semibold">Esc</span> when done.
                  </p>
                  <SliderField
                    label="Brush size"
                    display={`${deglareRadius}px`}
                    min={24}
                    max={280}
                    step={4}
                    value={deglareRadius}
                    onChange={onDeglareRadiusChange}
                  />
                  <SliderField
                    label="Strength"
                    display={`${Math.round(deglareStrength * 100)}%`}
                    min={25}
                    max={100}
                    step={5}
                    value={Math.round(deglareStrength * 100)}
                    onChange={(v) => onDeglareStrengthChange(v / 100)}
                  />
                </div>
              )}

              {isRefiningThis && onRefineCutoutModeChange && onRefineCutoutRadiusChange && (
                <div className="flex flex-col gap-2.5 p-2.5 rounded-lg bg-neutral-50 dark:bg-neutral-800/70 border border-neutral-200/80 dark:border-white/10">
                  <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-neutral-200/70 dark:bg-neutral-900">
                    <button
                      type="button"
                      onClick={() => onRefineCutoutModeChange("restore")}
                      className={`h-7 rounded-md text-xs font-semibold transition-colors ${
                        refineCutoutMode === "restore"
                          ? "bg-emerald-600 text-white shadow-xs"
                          : "text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
                      }`}
                    >
                      Restore
                    </button>
                    <button
                      type="button"
                      onClick={() => onRefineCutoutModeChange("erase")}
                      className={`h-7 rounded-md text-xs font-semibold transition-colors ${
                        refineCutoutMode === "erase"
                          ? "bg-red-600 text-white shadow-xs"
                          : "text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white"
                      }`}
                    >
                      Erase
                    </button>
                  </div>
                  <p className="text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
                    {refineCutoutMode === "restore"
                      ? "Paint over any missed face, body, or detail to bring it back from the original photo."
                      : "Paint over leftover background spots to erase them cleanly."} Press <span className="font-semibold">X</span> to flip, <span className="font-semibold">[</span> / <span className="font-semibold">]</span> to resize.
                  </p>
                  <SliderField
                    label="Brush size"
                    display={`${refineCutoutRadius}px`}
                    min={12}
                    max={240}
                    step={4}
                    value={refineCutoutRadius}
                    onChange={onRefineCutoutRadiusChange}
                  />
                  {onRefineCutoutEdgeSnapChange && (
                    <label className="flex items-center justify-between gap-2 text-xs font-medium text-neutral-600 dark:text-neutral-300 cursor-pointer select-none">
                      <span>Smart Edge Snap</span>
                      <input
                        type="checkbox"
                        checked={refineCutoutEdgeSnap}
                        onChange={(e) => onRefineCutoutEdgeSnapChange(e.target.checked)}
                        className="accent-emerald-600 w-3.5 h-3.5 rounded"
                      />
                    </label>
                  )}
                </div>
              )}

              {onComparingOriginalChange && (
                <button
                  type="button"
                  title="Press and hold to compare against the untouched original photo"
                  onPointerDown={() => onComparingOriginalChange(true)}
                  onPointerUp={() => onComparingOriginalChange(false)}
                  onPointerLeave={() => onComparingOriginalChange(false)}
                  onPointerCancel={() => onComparingOriginalChange(false)}
                  className={`flex items-center justify-center gap-1.5 h-8 rounded-lg text-xs font-medium border transition-colors ${
                    comparingOriginal
                      ? "bg-neutral-900 text-white border-neutral-900 dark:bg-white dark:text-neutral-900"
                      : "text-neutral-600 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  }`}
                >
                  <IoEyeOutline size={14} />
                  <span>{comparingOriginal ? "Showing Original" : "Hold to Compare"}</span>
                </button>
              )}

              <div className="flex flex-col gap-2.5 pt-1 border-t border-neutral-100 dark:border-neutral-800/80">
                <SliderField
                  label="Dehaze / Anti-Glare"
                  display={`${Math.round(adj?.dehaze ?? 0)}%`}
                  min={0}
                  max={100}
                  value={Math.round(adj?.dehaze ?? 0)}
                  onChange={(v) => setImageAdjustment("dehaze", v)}
                />
                <SliderField
                  label="Highlights"
                  display={`${(adj?.highlights ?? 0) > 0 ? "+" : ""}${Math.round(adj?.highlights ?? 0)}`}
                  min={-100}
                  max={100}
                  value={Math.round(adj?.highlights ?? 0)}
                  onChange={(v) => setImageAdjustment("highlights", v)}
                />
                <SliderField
                  label="Shadows"
                  display={`${(adj?.shadows ?? 0) > 0 ? "+" : ""}${Math.round(adj?.shadows ?? 0)}`}
                  min={-100}
                  max={100}
                  value={Math.round(adj?.shadows ?? 0)}
                  onChange={(v) => setImageAdjustment("shadows", v)}
                />
                <SliderField
                  label="Clarity"
                  display={`${Math.round(adj?.clarity ?? 0)}`}
                  min={0}
                  max={100}
                  value={Math.round(adj?.clarity ?? 0)}
                  onChange={(v) => setImageAdjustment("clarity", v)}
                />
                <SliderField
                  label="Sharpen"
                  display={`${Math.round(adj?.sharpen ?? 0)}`}
                  min={0}
                  max={100}
                  value={Math.round(adj?.sharpen ?? 0)}
                  onChange={(v) => setImageAdjustment("sharpen", v)}
                />
                <SliderField
                  label="White balance"
                  display={`${(adj?.warmth ?? 0) > 0 ? "+" : ""}${Math.round(adj?.warmth ?? 0)}`}
                  min={-100}
                  max={100}
                  value={Math.round(adj?.warmth ?? 0)}
                  onChange={(v) => setImageAdjustment("warmth", v)}
                />
              </div>
            </div>
          );
        })()}

        <div className={CARD}>
          <SectionHeader icon={<TbArrowsMove size={12} />} label="Position" />
        <div className="grid grid-cols-3 grid-rows-3 gap-1 w-28 mx-auto">
          <div />
          <button
            type="button"
            title="Move up (Shift = 10px)"
            onClick={(e) => onNudge(0, -1, e.shiftKey ? 10 : 1)}
            className="flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 active:scale-95 transition-colors"
          >
            <IoChevronUp size={16} />
          </button>
          <div />

          <button
            type="button"
            title="Move left (Shift = 10px)"
            onClick={(e) => onNudge(-1, 0, e.shiftKey ? 10 : 1)}
            className="flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 active:scale-95 transition-colors"
          >
            <IoChevronBack size={16} />
          </button>
          <div className="flex items-center justify-center text-neutral-300 dark:text-neutral-700">
            <TbArrowsMove size={14} />
          </div>
          <button
            type="button"
            title="Move right (Shift = 10px)"
            onClick={(e) => onNudge(1, 0, e.shiftKey ? 10 : 1)}
            className="flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 active:scale-95 transition-colors"
          >
            <IoChevronForward size={16} />
          </button>

          <div />
          <button
            type="button"
            title="Move down (Shift = 10px)"
            onClick={(e) => onNudge(0, 1, e.shiftKey ? 10 : 1)}
            className="flex items-center justify-center w-8 h-8 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 active:scale-95 transition-colors"
          >
            <IoChevronDown size={16} />
          </button>
          <div />
        </div>
        <p className="text-[10px] text-neutral-400 dark:text-neutral-500 text-center -mt-1">Hold Shift for 10px steps</p>
        {allImages && imageItems.length >= 1 && onFitImageToCanvas && (
          <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-neutral-100 dark:border-neutral-800/80">
            <button
              type="button"
              title="Scale whole image to fit the canvas with zero cropping"
              onClick={() => onFitImageToCanvas(imageItems[imageItems.length - 1], "fit")}
              className={GHOST_BUTTON}
            >
              Fit to view
            </button>
            <button
              type="button"
              title="Expand image edge-to-edge to fill the entire canvas"
              onClick={() => onFitImageToCanvas(imageItems[imageItems.length - 1], "fill")}
              className={GHOST_BUTTON}
            >
              Fill canvas
            </button>
          </div>
        )}
      </div>

      {allImages && imageItems.length === 1 && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => onReplaceImage(imageItems[0])}
            disabled={isReplacingImage || isRemovingBackground}
            className="flex items-center justify-center gap-1.5 h-10 py-1.5 rounded-xl text-sm font-semibold tracking-tight text-white bg-gradient-to-b from-blue-500 to-blue-600 shadow-[0_1px_2px_rgba(37,99,235,0.35),0_0_0_1px_rgba(37,99,235,0.15)] hover:from-blue-600 hover:to-blue-700 hover:shadow-[0_2px_6px_rgba(37,99,235,0.4)] transition-all disabled:opacity-50 disabled:shadow-none"
          >
            <IoSwapHorizontalOutline size={15} /> {isReplacingImage ? "Replacing…" : "Replace image"}
          </button>
          {onRemoveBackground && (
            <button
              type="button"
              onClick={() => (isRemovingBackground ? onCancelRemoveBackground?.() : onRemoveBackground(imageItems[0]))}
              disabled={!isRemovingBackground && isReplacingImage}
              title={isRemovingBackground ? "Cancel background removal (Esc)" : "Remove background - cuts people out using AI"}
              className={`flex items-center justify-center gap-1.5 h-10 py-1.5 rounded-xl text-sm font-semibold tracking-tight transition-all border disabled:opacity-50 ${
                isRemovingBackground
                  ? "text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/15 border-red-200 dark:border-red-500/30 hover:bg-red-100 dark:hover:bg-red-500/25"
                  : "text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 hover:bg-blue-100 dark:hover:bg-blue-500/20"
              }`}
            >
              {isRemovingBackground ? (
                <>
                  <span className="w-4 h-4 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
                  Cancel cutout
                </>
              ) : (
                <>
                  <TbScissors size={16} /> Remove background
                </>
              )}
            </button>
          )}
          {onDownloadImage && (
            <button
              type="button"
              onClick={() => onDownloadImage(imageItems[0])}
              disabled={isReplacingImage || isRemovingBackground || isDownloadingImage}
              title="Download selected image"
              className="flex items-center justify-center gap-1.5 h-10 py-1.5 rounded-xl text-sm font-semibold tracking-tight text-neutral-700 dark:text-neutral-200 bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-all disabled:opacity-50"
            >
              <IoDownloadOutline size={16} /> Download image
            </button>
          )}
        </div>
      )}

      {allText && textItems.length === 1 && (
        <div className={CARD}>
          <SectionHeader icon={<IoText size={12} />} label="Content" />
          <textarea
            value={textItems[0].text}
            onChange={(e) => setTextField("text", e.target.value)}
            rows={3}
            placeholder="Type something..."
            className="w-full resize-none rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950/60 px-2.5 py-2 text-sm text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-400 dark:focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 transition-colors"
          />
          <GrammarLintStrip
            text={textItems[0].text}
            onApply={(next) => setTextField("text", next)}
            surface="auto"
          />
        </div>
      )}

      {allText && (
        <div className={CARD}>
          <SectionHeader icon={<IoOptionsOutline size={12} />} label="Typography" />

          <div className="flex flex-wrap gap-1.5">
            {TEXT_STYLE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() =>
                  onChange(
                    textItems,
                    textItems.map((t) =>
                      growTextItemToFitContent({ ...t, ...preset.patch, updatedAt: Date.now() }, { growWidth: true })
                    )
                  )
                }
                className="px-2 py-1 rounded-md text-[11px] font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Font</span>
            <select
              value={textItems[0].fontFamily}
              onChange={(e) => setTextField("fontFamily", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950/60 text-sm text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-400 dark:focus:border-blue-500 transition-colors"
              style={{ fontFamily: textItems[0].fontFamily }}
            >
              {/* A saved fontFamily string with no matching option (an older board, or edited some
                  other way) still shows as a selectable, selected entry - see boardFonts.ts's
                  boardFontLabel for the same fallback reasoning applied to its label. */}
              {!BOARD_FONT_OPTIONS.some((option) => option.value === textItems[0].fontFamily) && (
                <option value={textItems[0].fontFamily}>{textItems[0].fontFamily}</option>
              )}
              {BOARD_FONT_GROUPS.map((group) => (
                <optgroup key={group} label={group}>
                  {BOARD_FONT_OPTIONS.filter((option) => option.group === group).map((option) => (
                    <option key={option.id} value={option.value} style={{ fontFamily: option.value }}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>

          <SliderField label="Font size" display={`${textItems[0].fontSize}px`} min={10} max={140} value={textItems[0].fontSize} onChange={(v) => setTextField("fontSize", v)} />

          <div className="flex items-center gap-2">
            <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
              <button
                type="button"
                title="Bold"
                onClick={() => setTextField("fontWeight", textItems[0].fontWeight === "bold" ? "normal" : "bold")}
                className={`w-9 h-full flex items-center justify-center text-sm font-bold transition-colors ${textItems[0].fontWeight === "bold" ? SEGMENT_ON : SEGMENT_OFF}`}
              >
                B
              </button>
              <button
                type="button"
                title="Italic"
                onClick={() => setTextField("fontStyle", textItems[0].fontStyle === "italic" ? "normal" : "italic")}
                className={`w-9 h-full flex items-center justify-center text-sm italic transition-colors ${textItems[0].fontStyle === "italic" ? SEGMENT_ON : SEGMENT_OFF}`}
              >
                I
              </button>
            </div>

            <div className="inline-flex items-center h-8 flex-1 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
              {(["left", "center", "right"] as const).map((align) => (
                <button
                  key={align}
                  type="button"
                  title={`Align ${align}`}
                  onClick={() => setTextField("textAlign", align)}
                  className={`flex-1 h-full flex items-center justify-center text-[11px] font-medium capitalize transition-colors ${textItems[0].textAlign === align ? SEGMENT_ON : SEGMENT_OFF}`}
                >
                  {align}
                </button>
              ))}
            </div>
          </div>
          <ColorField label="Text color" value={textItems[0].color} onChange={(v) => setTextField("color", v)} />

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Case</span>
            <div className="inline-flex items-center h-7 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
              {([
                { value: "none", label: "Aa" },
                { value: "uppercase", label: "AA" },
                { value: "lowercase", label: "aa" },
              ] as const).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setTextField("textTransform", opt.value)}
                  className={`px-2.5 h-full text-[11px] font-medium transition-colors ${
                    (textItems[0].textTransform ?? "none") === opt.value ? SEGMENT_ON : SEGMENT_OFF
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <SliderField
            label="Letter spacing"
            display={`${textItems[0].letterSpacing ?? 0}px`}
            min={-4}
            max={20}
            step={0.5}
            value={textItems[0].letterSpacing ?? 0}
            onChange={(v) => setTextField("letterSpacing", v)}
          />
          <SliderField
            label="Line height"
            display={`${(textItems[0].lineHeight ?? 1.25).toFixed(2)}×`}
            min={0.9}
            max={2.2}
            step={0.05}
            value={textItems[0].lineHeight ?? 1.25}
            onChange={(v) => setTextField("lineHeight", v)}
          />
        </div>
      )}

      {allText && (
        <div className={CARD}>
          <SectionHeader icon={<IoSparklesOutline size={12} />} label="Outline & Shadow" />

          <SliderField
            label="Outline width"
            display={`${textItems[0].strokeWidth ?? 0}px`}
            min={0}
            max={16}
            value={textItems[0].strokeWidth ?? 0}
            onChange={(v) => setTextField("strokeWidth", v)}
          />
          {(textItems[0].strokeWidth ?? 0) > 0 && (
            <ColorField label="Outline color" value={textItems[0].strokeColor ?? "#000000"} onChange={(v) => setTextField("strokeColor", v)} />
          )}

          <button
            type="button"
            onClick={() => setTextField("shadow", textItems[0].shadow ? undefined : { blur: 16, offsetX: 0, offsetY: 5, color: "rgba(0,0,0,0.55)" })}
            className={GHOST_BUTTON}
          >
            {textItems[0].shadow ? "Remove text shadow" : "Add text shadow / glow"}
          </button>

          {textItems[0].shadow && (
            <>
              <SliderField
                label="Shadow blur"
                display={`${textItems[0].shadow.blur}px`}
                min={0}
                max={60}
                value={textItems[0].shadow.blur}
                onChange={(v) => setTextField("shadow", { ...(textItems[0].shadow ?? DEFAULT_SHADOW), blur: v })}
              />
              <SliderField
                label="Shadow offset Y"
                display={`${textItems[0].shadow.offsetY}px`}
                min={-40}
                max={40}
                value={textItems[0].shadow.offsetY}
                onChange={(v) => setTextField("shadow", { ...(textItems[0].shadow ?? DEFAULT_SHADOW), offsetY: v })}
              />
              <label className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Shadow / glow color</span>
                <ColorInput
                  value={rgbaToHex(textItems[0].shadow.color)}
                  onChange={(e) => setTextField("shadow", { ...(textItems[0].shadow ?? DEFAULT_SHADOW), color: e.target.value })}
                  className={SWATCH}
                />
              </label>
            </>
          )}
        </div>
      )}

      {allText && (
        <div className={CARD}>
          <SectionHeader icon={<IoColorFillOutline size={12} />} label="Background" />

          <div className="flex items-center gap-2">
            {/* Same "native color input can't represent no-fill" pattern the board-background/grid
                controls (BoardEditor.tsx) already use. */}
            <ColorInput
              value={textItems[0].backgroundColor ?? "#ffffff"}
              onChange={(e) => setTextField("backgroundColor", e.target.value)}
              className={`${SWATCH} ${textItems[0].backgroundColor === null ? "opacity-30" : ""}`}
            />
            <button type="button" onClick={() => setTextField("backgroundColor", textItems[0].backgroundColor === null ? "#ffffff" : null)} className={`flex-1 ${GHOST_BUTTON}`}>
              {textItems[0].backgroundColor === null ? "Add background" : "Remove background"}
            </button>
          </div>

          {textItems[0].backgroundColor !== null && (
            <SliderField
              label="Corner radius"
              display={`${textItems[0].cornerRadius}px`}
              min={0}
              max={100}
              value={textItems[0].cornerRadius}
              onChange={(v) => setTextField("cornerRadius", v)}
            />
          )}

          <SliderField label="Padding" display={`${textItems[0].padding}px`} min={0} max={60} value={textItems[0].padding} onChange={(v) => setTextField("padding", v)} />

          {textItems.length === 1 && boardTextCount > 1 && (
            <button type="button" onClick={() => onApplyStyleToAllTexts(textItems[0])} className={GHOST_BUTTON}>
              Apply style to all text
            </button>
          )}
        </div>
      )}

      {allImages && (
        <div className={CARD}>
          <div className="flex items-center justify-between">
            <SectionHeader icon={<IoCropOutline size={12} />} label="Mask & Framing" />
            {((imageItems[0].cropZoom ?? 1) !== 1 || (imageItems[0].cropOffsetX ?? 0) !== 0 || (imageItems[0].cropOffsetY ?? 0) !== 0 || (imageItems[0].maskShape ?? "rect") !== "rect") && (
              <button
                type="button"
                onClick={() =>
                  onChange(
                    imageItems,
                    imageItems.map((img) => ({ ...img, maskShape: "rect", cropZoom: 1, cropOffsetX: 0, cropOffsetY: 0, fitMode: "cover", updatedAt: Date.now() }))
                  )
                }
                className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Reset
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1">
            {IMAGE_MASK_PICKS.map((m) => (
              <button
                key={m.value}
                type="button"
                onClick={() => setImageField("maskShape", m.value)}
                className={`h-7 rounded-md text-[11px] font-medium border transition-colors ${
                  (imageItems[0].maskShape ?? "rect") === m.value
                    ? "border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400"
                    : "border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
            {([
              { value: "cover", label: "Fill frame" },
              { value: "contain", label: "Fit whole" },
            ] as const).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setImageField("fitMode", opt.value)}
                className={`flex-1 h-full flex items-center justify-center text-[11px] font-medium transition-colors ${
                  (imageItems[0].fitMode ?? "cover") === opt.value ? SEGMENT_ON : SEGMENT_OFF
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <SliderField
            label="Photo zoom"
            display={`${Math.round((imageItems[0].cropZoom ?? 1) * 100)}%`}
            min={1}
            max={3}
            step={0.05}
            value={imageItems[0].cropZoom ?? 1}
            onChange={(v) => setImageField("cropZoom", v)}
          />
          <SliderField
            label="Focal pan X"
            display={`${Math.round((imageItems[0].cropOffsetX ?? 0) * 100)}%`}
            min={-1}
            max={1}
            step={0.05}
            value={imageItems[0].cropOffsetX ?? 0}
            onChange={(v) => setImageField("cropOffsetX", v)}
          />
          <SliderField
            label="Focal pan Y"
            display={`${Math.round((imageItems[0].cropOffsetY ?? 0) * 100)}%`}
            min={-1}
            max={1}
            step={0.05}
            value={imageItems[0].cropOffsetY ?? 0}
            onChange={(v) => setImageField("cropOffsetY", v)}
          />
        </div>
      )}

      {allImages && (
        <div className={CARD}>
          <div className="flex items-center justify-between">
            <SectionHeader icon={<IoColorFilterOutline size={12} />} label="Adjust & Filters" />
            {imageItems[0].adjustments && (
              <button
                type="button"
                onClick={() => setImageField("adjustments", undefined)}
                className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
              >
                Reset
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-1">
            {PHOTO_FILTER_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => setImageField("adjustments", preset.adj ? { ...preset.adj } : undefined)}
                className="h-7 rounded-md text-[11px] font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <SliderField
            label="Brightness"
            display={`${imageItems[0].adjustments?.brightness ?? 100}%`}
            min={50}
            max={180}
            value={imageItems[0].adjustments?.brightness ?? 100}
            onChange={(v) => setImageAdjustment("brightness", v)}
          />
          <SliderField
            label="Contrast"
            display={`${imageItems[0].adjustments?.contrast ?? 100}%`}
            min={50}
            max={180}
            value={imageItems[0].adjustments?.contrast ?? 100}
            onChange={(v) => setImageAdjustment("contrast", v)}
          />
          <SliderField
            label="Saturation"
            display={`${imageItems[0].adjustments?.saturation ?? 100}%`}
            min={0}
            max={200}
            value={imageItems[0].adjustments?.saturation ?? 100}
            onChange={(v) => setImageAdjustment("saturation", v)}
          />
          <SliderField
            label="Warmth"
            display={`${imageItems[0].adjustments?.sepia ?? 0}%`}
            min={0}
            max={100}
            value={imageItems[0].adjustments?.sepia ?? 0}
            onChange={(v) => setImageAdjustment("sepia", v)}
          />
          <SliderField
            label="Hue shift"
            display={`${imageItems[0].adjustments?.hue ?? 0}°`}
            min={-180}
            max={180}
            value={imageItems[0].adjustments?.hue ?? 0}
            onChange={(v) => setImageAdjustment("hue", v)}
          />
          <SliderField
            label="Soft blur"
            display={`${imageItems[0].adjustments?.blur ?? 0}px`}
            min={0}
            max={20}
            step={0.5}
            value={imageItems[0].adjustments?.blur ?? 0}
            onChange={(v) => setImageAdjustment("blur", v)}
          />
        </div>
      )}

      {allImages && (
        <div className={CARD}>
          <SectionHeader icon={<IoOptionsOutline size={12} />} label="Frame" />

          <div className="flex flex-wrap gap-1.5">
            {IMAGE_FRAME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                title={preset.title}
                onClick={() =>
                  onChange(
                    imageItems,
                    imageItems.map((img) => ({
                      ...img,
                      ...preset.patch,
                      updatedAt: Date.now(),
                    }))
                  )
                }
                className="px-2 py-1 rounded-md text-[11px] font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-blue-50 dark:hover:bg-blue-500/15 hover:text-blue-600 dark:hover:text-blue-400 transition-colors"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <SliderField label="Padding" display={`${imageItems[0].padding}px`} min={0} max={80} value={imageItems[0].padding} onChange={(v) => setImageField("padding", v)} />
          <SliderField label="Border width" display={`${imageItems[0].borderWidth}px`} min={0} max={40} value={imageItems[0].borderWidth} onChange={(v) => setImageField("borderWidth", v)} />
          <ColorField label="Border color" value={imageItems[0].borderColor} onChange={(v) => setImageField("borderColor", v)} />
          <SliderField
            label="Corner radius"
            display={`${imageItems[0].cornerRadius}px`}
            min={0}
            max={200}
            value={imageItems[0].cornerRadius}
            onChange={(v) => setImageField("cornerRadius", v)}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Frame color</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  setImageField(
                    "backgroundColor",
                    imageItems[0].backgroundColor === "transparent" ? "#ffffff" : "transparent"
                  )
                }
                title="Toggle transparent frame background"
                className={`px-2 py-1 rounded-md text-xs font-medium transition-colors ${
                  imageItems[0].backgroundColor === "transparent"
                    ? "bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-500/30"
                    : "bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                }`}
              >
                Transparent
              </button>
              <ColorInput
                value={imageItems[0].backgroundColor === "transparent" ? "#ffffff" : imageItems[0].backgroundColor}
                onChange={(e) => setImageField("backgroundColor", e.target.value)}
                className={`${SWATCH} ${imageItems[0].backgroundColor === "transparent" ? "opacity-30" : ""}`}
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setImageField("shadow", imageItems[0].shadow ? undefined : DEFAULT_SHADOW)}
              className={`flex-1 ${GHOST_BUTTON}`}
            >
              {imageItems[0].shadow ? "Remove shadow" : "Add shadow"}
            </button>
          </div>

          {imageItems[0].shadow && (
            <>
              <SliderField
                label="Shadow blur"
                display={`${imageItems[0].shadow.blur}px`}
                min={0}
                max={80}
                value={imageItems[0].shadow.blur}
                onChange={(v) => setImageField("shadow", { ...(imageItems[0].shadow ?? DEFAULT_SHADOW), blur: v })}
              />
              <SliderField
                label="Shadow offset X"
                display={`${imageItems[0].shadow.offsetX}px`}
                min={-60}
                max={60}
                value={imageItems[0].shadow.offsetX}
                onChange={(v) => setImageField("shadow", { ...(imageItems[0].shadow ?? DEFAULT_SHADOW), offsetX: v })}
              />
              <SliderField
                label="Shadow offset Y"
                display={`${imageItems[0].shadow.offsetY}px`}
                min={-60}
                max={60}
                value={imageItems[0].shadow.offsetY}
                onChange={(v) => setImageField("shadow", { ...(imageItems[0].shadow ?? DEFAULT_SHADOW), offsetY: v })}
              />
              <label className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Shadow color</span>
                <ColorInput
                  value={rgbaToHex(imageItems[0].shadow.color)}
                  onChange={(e) => setImageField("shadow", { ...(imageItems[0].shadow ?? DEFAULT_SHADOW), color: e.target.value })}
                  className={SWATCH}
                />
              </label>
            </>
          )}

          {imageItems.length === 1 && boardImageCount > 1 && (
            <button type="button" onClick={() => onApplyStyleToAllImages(imageItems[0])} className={GHOST_BUTTON}>
              Apply style to all images
            </button>
          )}
        </div>
      )}

      {allBlur && (
        <div className={CARD}>
          <SectionHeader icon={<TbBlur size={12} />} label="Blur" />

          <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
            {(["blur", "pixelate"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                title={mode === "blur" ? "Soft blur - still somewhat legible underneath" : "Pixelate - hard mosaic blocks, fully obscured"}
                onClick={() => setBlurField("mode", mode)}
                className={`flex-1 h-full flex items-center justify-center text-[11px] font-medium capitalize transition-colors ${
                  (blurItems[0].mode ?? "blur") === mode ? SEGMENT_ON : SEGMENT_OFF
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
            {(["rect", "rounded", "ellipse"] as const).map((shape) => (
              <button
                key={shape}
                type="button"
                title={shape === "rect" ? "Rectangle" : shape === "rounded" ? "Rounded rectangle" : "Ellipse"}
                onClick={() => setBlurField("shape", shape)}
                className={`flex-1 h-full flex items-center justify-center text-[11px] font-medium capitalize transition-colors ${blurItems[0].shape === shape ? SEGMENT_ON : SEGMENT_OFF}`}
              >
                {shape}
              </button>
            ))}
          </div>

          {blurItems[0].shape === "rounded" && (
            <SliderField
              label="Corner radius"
              display={`${blurItems[0].cornerRadius}px`}
              min={0}
              max={200}
              value={blurItems[0].cornerRadius}
              onChange={(v) => setBlurField("cornerRadius", v)}
            />
          )}

          <SliderField
            label={(blurItems[0].mode ?? "blur") === "pixelate" ? "Block size" : "Strength"}
            display={`${blurItems[0].strength}px`}
            min={(blurItems[0].mode ?? "blur") === "pixelate" ? 2 : 0}
            max={(blurItems[0].mode ?? "blur") === "pixelate" ? 80 : 60}
            value={blurItems[0].strength}
            onChange={(v) => setBlurField("strength", v)}
          />

          {blurItems.length === 1 && boardBlurCount > 1 && (
            <button type="button" onClick={() => onApplyStyleToAllBlurs(blurItems[0])} className={GHOST_BUTTON}>
              Apply style to all blur regions
            </button>
          )}
        </div>
      )}

      {allShapes && (
        <div className={CARD}>
          <SectionHeader icon={<IoShapesOutline size={12} />} label="Shape" />

          <div className="grid grid-cols-5 gap-1">
            {SHAPE_TYPE_PICKS.map((pick) => {
              const isActive =
                shapeItems[0].shapeType === pick.shapeType &&
                (pick.sides === undefined || (shapeItems[0].sides ?? 5) === pick.sides) &&
                (pick.points === undefined || (shapeItems[0].points ?? 5) === pick.points);
              return (
                <button
                  key={pick.title}
                  type="button"
                  title={pick.title}
                  onClick={() =>
                    onChange(
                      shapeItems,
                      shapeItems.map((s) => ({
                        ...s,
                        shapeType: pick.shapeType,
                        sides: pick.sides ?? s.sides,
                        points: pick.points ?? s.points,
                        updatedAt: Date.now(),
                      }))
                    )
                  }
                  className={`h-9 flex items-center justify-center rounded-lg border transition-colors ${
                    isActive
                      ? "border-blue-300 dark:border-blue-500/40 bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                      : "border-neutral-200 dark:border-neutral-700 text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  }`}
                >
                  {pick.icon}
                </button>
              );
            })}
          </div>

          {SHAPE_FILL_TYPES.includes(shapeItems[0].shapeType) && (
            <>
              <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
                <button
                  type="button"
                  onClick={() => {
                    onChange(
                      shapeItems,
                      shapeItems.map((s) => ({ ...s, fillGradient: null, fillColor: s.fillColor ?? "#93c5fd", updatedAt: Date.now() }))
                    );
                  }}
                  className={`flex-1 h-full text-[11px] font-medium transition-colors ${
                    !shapeItems[0].fillGradient && shapeItems[0].fillColor !== null ? SEGMENT_ON : SEGMENT_OFF
                  }`}
                >
                  Solid
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(
                      shapeItems,
                      shapeItems.map((s) => ({ ...s, fillGradient: s.fillGradient ?? DEFAULT_SHAPE_GRADIENT, updatedAt: Date.now() }))
                    );
                  }}
                  className={`flex-1 h-full text-[11px] font-medium transition-colors ${shapeItems[0].fillGradient ? SEGMENT_ON : SEGMENT_OFF}`}
                >
                  Gradient
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange(
                      shapeItems,
                      shapeItems.map((s) => ({ ...s, fillGradient: null, fillColor: null, updatedAt: Date.now() }))
                    );
                  }}
                  className={`flex-1 h-full text-[11px] font-medium transition-colors ${
                    !shapeItems[0].fillGradient && shapeItems[0].fillColor === null ? SEGMENT_ON : SEGMENT_OFF
                  }`}
                >
                  None
                </button>
              </div>
              {shapeItems[0].fillGradient ? (
                <>
                  <div className="flex items-center gap-2">
                    <ColorField
                      label="From"
                      value={shapeItems[0].fillGradient.from}
                      onChange={(from) => setShapeField("fillGradient", { ...(shapeItems[0].fillGradient ?? DEFAULT_SHAPE_GRADIENT), from })}
                    />
                    <ColorField
                      label="To"
                      value={shapeItems[0].fillGradient.to}
                      onChange={(to) => setShapeField("fillGradient", { ...(shapeItems[0].fillGradient ?? DEFAULT_SHAPE_GRADIENT), to })}
                    />
                  </div>
                  <SliderField
                    label="Gradient angle"
                    display={`${shapeItems[0].fillGradient.angleDeg}°`}
                    min={0}
                    max={360}
                    value={shapeItems[0].fillGradient.angleDeg}
                    onChange={(angleDeg) => setShapeField("fillGradient", { ...(shapeItems[0].fillGradient ?? DEFAULT_SHAPE_GRADIENT), angleDeg })}
                  />
                </>
              ) : shapeItems[0].fillColor !== null ? (
                <ColorField label="Fill color" value={shapeItems[0].fillColor} onChange={(v) => setShapeField("fillColor", v)} />
              ) : null}
            </>
          )}

          {shapeItems[0].shapeType === "rectangle" && (
            <SliderField
              label="Corner radius"
              display={`${shapeItems[0].cornerRadius}px`}
              min={0}
              max={200}
              value={shapeItems[0].cornerRadius}
              onChange={(v) => setShapeField("cornerRadius", v)}
            />
          )}

          {shapeItems[0].shapeType === "polygon" && (
            <SliderField label="Sides" display={`${shapeItems[0].sides ?? 5}`} min={3} max={12} value={shapeItems[0].sides ?? 5} onChange={(v) => setShapeField("sides", v)} />
          )}

          {shapeItems[0].shapeType === "star" && (
            <>
              <SliderField label="Points" display={`${shapeItems[0].points ?? 5}`} min={3} max={12} value={shapeItems[0].points ?? 5} onChange={(v) => setShapeField("points", v)} />
              <SliderField
                label="Spike sharpness"
                display={`${Math.round((shapeItems[0].innerRadiusRatio ?? 0.45) * 100)}%`}
                min={0.15}
                max={0.85}
                step={0.01}
                value={shapeItems[0].innerRadiusRatio ?? 0.45}
                onChange={(v) => setShapeField("innerRadiusRatio", v)}
              />
            </>
          )}

          <ColorField label="Stroke color" value={shapeItems[0].strokeColor} onChange={(v) => setShapeField("strokeColor", v)} />
          <SliderField
            label="Stroke width"
            display={`${shapeItems[0].strokeWidth}px`}
            min={0}
            max={40}
            value={shapeItems[0].strokeWidth}
            onChange={(v) => setShapeField("strokeWidth", v)}
          />

          <div className="inline-flex items-center h-8 rounded-lg border border-neutral-200 dark:border-neutral-700 overflow-hidden divide-x divide-neutral-200 dark:divide-neutral-700">
            {(["solid", "dashed", "dotted"] as const).map((style) => (
              <button
                key={style}
                type="button"
                onClick={() => setShapeField("strokeStyle", style)}
                className={`flex-1 h-full flex items-center justify-center text-[11px] font-medium capitalize transition-colors ${
                  (shapeItems[0].strokeStyle ?? "solid") === style ? SEGMENT_ON : SEGMENT_OFF
                }`}
              >
                {style}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShapeField("shadow", shapeItems[0].shadow ? undefined : DEFAULT_SHADOW)}
            className={GHOST_BUTTON}
          >
            {shapeItems[0].shadow ? "Remove shadow" : "Add shadow"}
          </button>

          {shapeItems[0].shadow && (
            <>
              <SliderField
                label="Shadow blur"
                display={`${shapeItems[0].shadow.blur}px`}
                min={0}
                max={60}
                value={shapeItems[0].shadow.blur}
                onChange={(v) => setShapeField("shadow", { ...(shapeItems[0].shadow ?? DEFAULT_SHADOW), blur: v })}
              />
              <label className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Shadow color</span>
                <ColorInput
                  value={rgbaToHex(shapeItems[0].shadow.color)}
                  onChange={(e) => setShapeField("shadow", { ...(shapeItems[0].shadow ?? DEFAULT_SHADOW), color: e.target.value })}
                  className={SWATCH}
                />
              </label>
            </>
          )}

          {shapeItems.length === 1 && boardShapeCount > 1 && (
            <button type="button" onClick={() => onApplyStyleToAllShapes(shapeItems[0])} className={GHOST_BUTTON}>
              Apply style to all shapes
            </button>
          )}
        </div>
      )}

      <div className={CARD}>
        <SectionHeader icon={<IoContrastOutline size={12} />} label="Appearance" />
        <SliderField label="Opacity" display={`${Math.round(primary.opacity * 100)}%`} min={0.1} max={1} step={0.05} value={primary.opacity} onChange={setOpacity} />
        <label className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">Blend mode</span>
          <select
            value={primary.blendMode ?? "source-over"}
            onChange={(e) => setBlendMode(e.target.value as BoardBlendMode)}
            className="h-8 px-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-950/60 text-xs text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-400"
          >
            {BOARD_BLEND_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => toggleFlip("flipH")}
            className={`flex-1 flex items-center justify-center gap-1.5 ${GHOST_BUTTON} ${primary.flipH ? "ring-1 ring-blue-400 text-blue-600 dark:text-blue-400" : ""}`}
          >
            <TbFlipHorizontal size={14} /> Flip H
          </button>
          <button
            type="button"
            onClick={() => toggleFlip("flipV")}
            className={`flex-1 flex items-center justify-center gap-1.5 ${GHOST_BUTTON} ${primary.flipV ? "ring-1 ring-blue-400 text-blue-600 dark:text-blue-400" : ""}`}
          >
            <TbFlipVertical size={14} /> Flip V
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onChange(items, items.map((item) => ({ ...item, locked: !allLocked, updatedAt: Date.now() })))}
        className={`flex items-center justify-center gap-1.5 ${GHOST_BUTTON}`}
      >
        {allLocked ? <IoLockClosed size={14} /> : <IoLockOpenOutline size={14} />}
        {allLocked ? `Unlock ${items.length > 1 ? "items" : "item"}` : `Lock ${items.length > 1 ? "items" : "item"}`}
      </button>

      <button type="button" onClick={() => onDuplicate(ids)} className={`flex items-center justify-center gap-1.5 ${GHOST_BUTTON}`}>
        <IoCopyOutline size={14} /> Duplicate {items.length > 1 ? "items" : kindLabel}
      </button>

      <div className="flex gap-2">
        <button type="button" onClick={() => onSendToBack(ids)} className={`flex-1 ${GHOST_BUTTON}`}>
          Send to back
        </button>
        <button type="button" onClick={() => onBringToFront(ids)} className={`flex-1 ${GHOST_BUTTON}`}>
          Bring to front
        </button>
      </div>

      <button
        type="button"
        onClick={() => onDelete(ids)}
        className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold text-red-600 dark:text-red-400 border border-red-200 dark:border-red-500/30 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors"
      >
        <IoTrashOutline size={14} /> Delete {items.length > 1 ? "items" : kindLabel}
      </button>
      </div>
    </div>
  );
};

export default BoardStylePanel;
