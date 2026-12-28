// components/video/VideoOverlayLayer.tsx
//
// Mounted via VideoPlayer's `overlay` render-prop, sized/positioned to exactly the letterboxed
// picture (frameRect). Two overlay kinds live here, deliberately NOT sharing one editing model:
// text overlays reuse TextNoteEditor (see below) for the part that genuinely overlaps with PDF
// notes - typing, per-character formatting, box position/size - but everything about their video-
// specific *look* (stroke, background shape, fade animation) is owned entirely by this file and
// TextOverlay's own type, never touching TextNoteEditor or TextObject/PDF. Image overlays have no
// PDF equivalent at all and are driven end-to-end by this file's own drag/resize handlers - a
// video caption calls for different creative tools than a static PDF margin note, and trying to
// force both through one shared editor would mean either compromising one or bloating both.
//
// Text session model mirrors PdfPage.tsx's (see its EditingTextState/liveTextRef/
// commitEditingText/cancelEditingText) - nothing is written to the store while typing/dragging,
// only once a session resolves - but is DOM-only (no canvas, no scratch-layer drag preview) since
// there's no page bitmap to composite against here, and one deliberate difference: a freshly-
// placed overlay is created in the store immediately (so TextNoteEditor has a real id to attach to
// right away) rather than staged purely in refs - cancelling/emptying it just deletes that row
// instead of it never having existed.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoChevronDown, IoClose, IoImageOutline, IoShapesOutline, IoText } from "react-icons/io5";
import { MdBlurOn } from "react-icons/md";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { convertFileSrc } from "@tauri-apps/api/core";
import { removeOverlayImageBackground } from "../../utils/imageBackgroundCutout";

const overlaySrcUrl = (src: string): string =>
  src.startsWith("data:") || src.startsWith("blob:") || src.startsWith("http") ? src : convertFileSrc(src);
import AssetCanvas from "./AssetCanvas";
import ResizeHandles from "./ResizeHandles";
import { ResizeHandle, PxBox, isCornerHandle, resizeBoxFromHandle } from "../../utils/boxResize";
import RevealText from "./RevealText";
import ImageRevealWrap from "./ImageRevealWrap";
import RevealMaskBox from "./RevealMaskBox";
import { isTextReveal } from "../../utils/textReveal";
import AssetFloatingControls from "./AssetFloatingControls";
import { OverlayAsset, assetEntry } from "../../utils/videoAssets";
import { stickerAspect, stickerHugs } from "../../utils/stickerAssets";
import { OverlayKeyframe, keyframeStateAt } from "../../utils/keyframes";
import { FrameRect } from "../../utils/videoFrameRect";
import { BLUR_SIGMA_FRACTION } from "../../utils/videoOverlayRender";
import { BlurOverlay, BlurShape, ImageOverlay, OverlayAnimation, TextOverlay } from "../../utils/videoEditTypes";
import { overlayAnimationStyle } from "../../utils/overlayAnimation";
import { cssBlendMode } from "../../utils/blendModes";
import { cachedLayerMaskAlphaUrl, DEFAULT_MASK, type LayerMask } from "../../utils/layerMask";
import MaskEditor from "./MaskEditor";
import { overlayStack, overlaysActiveAt } from "../../handlers/videoEditHandlers";
import { useClampedPopoverPosition } from "../../hooks/useClampedPopoverPosition";
import { renderFormattedSegments } from "../../utils/textFormatting";
import { TEXT_FONT_FAMILY, measureTextBlock } from "../../handlers/pdfAnnotationHandlers";
import CanvasTextOverlay from "./CanvasTextOverlay";
import { caseText, textBoxBackgroundCss, textBoxBorderCss, textCornerRadiusPx, textLineHeight, textPaddingPx, textStrokePx, usesCanvasText } from "../../utils/videoOverlayRender";
import { titleFontCss, titleFontStyle } from "../../utils/titleFonts";
import { lookPatch } from "../../utils/titleStyles";
import { TextAlign, TextColorRun, TextRange } from "../../utils/pdfAnnotationTypes";
import { FILE_CATEGORY_EXTENSIONS } from "../../utils/fileCategory";
import ColorSwatchPicker from "../pdf/ColorSwatchPicker";
import ImageOverlayCropPanel from "./ImageOverlayCropPanel";
import { DOCKED_PANEL_CLASS, useDockSnap, useOpenToolPanel, useToolPanelHost } from "../docker/ToolPanelHost";
import { useOptionalEditor } from "../../editor/EditorContext";
import { BlurDockedPanel, ImageDockedPanel, TextDockedPanel, TextDockedPanelProps } from "./OverlayDockedPanels";
import TextQuickBar from "./TextQuickBar";
import VideoTextEditor, { VideoTextEditorHandle, VideoTextFormat } from "./VideoTextEditor";

export const DEFAULT_OVERLAY_WIDTH_FRACTION = 0.4;
export const DEFAULT_OVERLAY_FONT_FRACTION = 0.06;
export const DEFAULT_OVERLAY_DURATION_SEC = 5;
// Where a new overlay starts: at the playhead - or, near the end, early enough that it still gets
// its full length (placed at the very end it would otherwise last a few milliseconds).
const placementStart = (playhead: number, total: number): number =>
  total > 0 ? Math.max(0, Math.min(playhead, total - Math.min(DEFAULT_OVERLAY_DURATION_SEC, total))) : playhead;
// The padding every text overlay had before `padding` existed as its own field (a plain 2px,
// unaffected by frame size) - expressed as a frameRect.height fraction so newly-opened editing
// sessions (which stage padding as a fraction, same basis as fontSize) start from the exact same
// visual size old overlays already render at, rather than a value that would visibly jump the box
// the moment you touch any other field on the same overlay.
const legacyPaddingFraction = (frameHeightPx: number): number => (frameHeightPx > 0 ? 2 / frameHeightPx : 0);
const FRAME_BOUNDS = { x0: 0, y0: 0, x1: 1, y1: 1 };
const clampTo = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const DEFAULT_IMAGE_WIDTH_FRACTION = 0.25;
const MIN_IMAGE_WIDTH_PX = 24;
const DEFAULT_BLUR_WIDTH_FRACTION = 0.18;
const DEFAULT_BLUR_HEIGHT_FRACTION = 0.18;
// Blur strength is stored as 0..1 (BlurOverlay.intensity), resolved to a CSS blur() radius (a
// Gaussian's standard deviation) as a fraction of frameRect.height - export blurs with the same
// Gaussian at the same fraction of its own frame (BLUR_SIGMA_FRACTION).
const BLUR_PREVIEW_SCALE = BLUR_SIGMA_FRACTION;
const MIN_BLUR_WIDTH_PX = 24;


type TextOverlayContentPatch = Partial<
  Pick<
    TextOverlay,
    | "text"
    | "color"
    | "backgroundColor"
    | "colorRuns"
    | "boldRuns"
    | "italicRuns"
    | "textAlign"
    | "strokeColor"
    | "strokeWidth"
    | "cornerStyle"
    | "animation"
    | "x"
    | "y"
    | "width"
    | "height"
    | "fontSize"
    | "padding"
    | "paddingX"
    | "lineHeight"
    | "textCase"
    | "boxFill"
    | "boxBorder"
    | "keyframes"
    | "reveal"
    | "blendMode"
    | "track"
    | "fontFamily"
    | "letterSpacing"
    | "fill"
    | "glow"
    | "shadow"
    | "rotation"
  >
>;
type ImageOverlayContentPatch = Partial<
  Pick<
    ImageOverlay,
    | "keyframes"
    | "x"
    | "y"
    | "width"
    | "height"
    | "opacity"
    | "cornerRadius"
    | "rotation"
    | "borderColor"
    | "borderWidth"
    | "shadow"
    | "flipHorizontal"
    | "flipVertical"
    | "animation"
    | "src"
    | "originalSrc"
    | "bgTolerance"
    | "brandWatermark"
    | "cropX"
    | "cropY"
    | "cropWidth"
    | "cropHeight"
    | "asset"
    | "reveal"
    | "blendMode"
    | "track"
    | "mask"
  >
>;
// "rounded" is a flat px amount (converted to a frameRect.height fraction at click time) rather
// than scaling with the image's own size - same known simplification as the text overlay's own
// "rounded" corner option (see CORNER_OPTIONS above), simpler than keeping a radius visually
// consistent across a later resize. "round" computes true 50% of the image's current shorter side
// so it reads as a circle/stadium shape - also frozen at click time, so a later resize can throw
// it off proportionally; acceptable for what's meant to be a quick decorative toggle, not a
// tracked corner-shape mode.
const IMAGE_ROUNDED_CORNER_PX = 12;

// Shared by the rotate handle's own position (per-overlay, in the render loop below) and the style
// panel's position (so the panel can reserve enough room above the box to clear the handle instead
// of drawing directly on top of it) - see rotateHandleRise's own inline comment for why the rise
// itself is clamped this way against .video-container's overflow:hidden.
// With no room above the box (it touches the frame's top - a full-frame shape), the grip moves
// just inside the box instead, below the top resize handle, where it can still be reached.
const rotateHandleRiseFor = (roomAbovePx: number): number => (roomAbovePx < 20 ? -30 : Math.min(32, Math.max(10, roomAbovePx - 2)));

// All four crop fields are optional/undefined for the common "never cropped" case (see
// ImageOverlay.cropX's own doc comment) - true only once a real, non-full crop rect has actually
// been applied via ImageOverlayCropPanel.
const hasActiveCrop = (o: ImageOverlay): boolean =>
  o.cropWidth != null && o.cropHeight != null && (o.cropWidth < 1 || o.cropHeight < 1 || (o.cropX ?? 0) > 0 || (o.cropY ?? 0) > 0);

// The standard CSS trick for showing just a sub-rectangle of an image: scale the (fixed-aspect)
// background up by 1/cropWidth x 1/cropHeight so the cropped region alone would fill the element,
// then position it so that region's own top-left lands at the element's own top-left. The
// background-position percentage formula (position% = point / (1 - size%)) is the standard one for
// "align this fraction of an oversized background to the matching edge" - guarded against /0 on
// either axis when that axis isn't actually cropped (cropWidth/cropHeight === 1).
const cropBackgroundStyle = (o: ImageOverlay): React.CSSProperties => {
  const cropX = o.cropX ?? 0;
  const cropY = o.cropY ?? 0;
  const cropWidth = o.cropWidth ?? 1;
  const cropHeight = o.cropHeight ?? 1;
  const posX = cropWidth < 1 ? `${(cropX / (1 - cropWidth)) * 100}%` : "0%";
  const posY = cropHeight < 1 ? `${(cropY / (1 - cropHeight)) * 100}%` : "0%";
  return {
    backgroundSize: `${cropWidth > 0 ? 100 / cropWidth : 100}% ${cropHeight > 0 ? 100 / cropHeight : 100}%`,
    backgroundPosition: `${posX} ${posY}`,
  };
};

// An in-progress eight-handle resize (pictures and blur regions) - everything in frame pixels.
interface BoxResizeDrag {
  id: string;
  startClientX: number;
  startClientY: number;
  start: PxBox;
  rotation: number;
  handle: ResizeHandle;
  // Corners keep proportions when true (Shift inverts it for the drag in progress).
  aspectLocked: boolean;
  live: PxBox;
}

const stepBoxResize = (drag: BoxResizeDrag, pointer: { clientX: number; clientY: number; shiftKey: boolean }, minPx: number): BoxResizeDrag => {
  const keepAspect = isCornerHandle(drag.handle) && drag.aspectLocked !== pointer.shiftKey;
  const live = resizeBoxFromHandle(drag.start, drag.rotation, drag.handle, pointer.clientX - drag.startClientX, pointer.clientY - drag.startClientY, keepAspect, minPx);
  return { ...drag, live };
};


// Local, not-yet-persisted position/size for whichever text overlay is currently open for editing
// - same reasoning as PdfPage's EditingTextState: position/size come from drag/resize handles and
// only need to be reactive (for the live editor's own position), not on every keystroke, so they
// stay separate from the plain-ref-staged text/formatting below.
interface EditingOverlayState {
  id: string;
  isNew: boolean;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  // Fraction of frameRect.height, same basis as fontSize (see TextOverlay.padding's own comment) -
  // staged here rather than patched straight to the store like the other style-panel buttons below,
  // since (unlike a discrete one-click style choice) this is meant to be scrubbed/typed
  // continuously and should land as one undo step alongside the rest of this edit, not one per
  // pixel dragged.
  padding: number;
  // Left/right padding, same basis - undefined follows `padding` (TextOverlay.paddingX).
  paddingX?: number;
}

interface VideoOverlayLayerProps {
  frameRect: FrameRect;
  // The exact output time right now, read from the player every animation frame - keyframed
  // overlays move with it smoothly (currentOutputTime alone only updates a few times a second).
  getOutputTime?: () => number | null;
  overlays: TextOverlay[];
  imageOverlays: ImageOverlay[];
  currentOutputTime: number;
  totalOutputDuration: number;
  selectedOverlayId: string | null;
  onSelectOverlay: (id: string | null) => void;
  selectedImageOverlayId: string | null;
  onSelectImageOverlay: (id: string | null) => void;
  // While playing, a selection keeps its settings panel but not its handles - they'd sit over
  // the moving picture.
  isPlaying?: boolean;
  // Text tool armed from VideoTimelineDocker's toolbar (lifted to Dashboard since that button and
  // this click surface live in separate subtrees) - the next click on the video places a new
  // overlay there and disarms itself via onPlacementConsumed.
  isPlacingText: boolean;
  onPlacementConsumed: () => void;
  onAddTextOverlay: (x: number, y: number, width: number, fontSize: number, startTime: number, endTime: number) => string;
  onUpdateTextOverlayContent: (id: string, patch: TextOverlayContentPatch) => void;
  onDeleteTextOverlay: (id: string) => void;
  onDuplicateTextOverlay: (id: string) => void;
  onBringTextOverlayToFront: (id: string) => void;
  onSendTextOverlayToBack: (id: string) => void;
  // How far a picture's top-left may be dragged, in frame fractions - the picture itself (0..1)
  // unless a Screen Style puts padding around it, which pictures and text may sit on too.
  placeBounds?: { x0: number; y0: number; x1: number; y1: number };
  // Image tool armed the same way, but consumed immediately (opens the file picker as soon as
  // it's armed - no click-on-video step, unlike text, since an image's aspect ratio isn't known
  // until a file's actually picked, so there's nothing useful a pre-pick click position would add).
  isPlacingImage: boolean;
  onPlacementImageConsumed: () => void;
  onAddImageOverlay: (src: string, x: number, y: number, width: number, height: number, startTime: number, endTime: number) => string;
  onUpdateImageOverlayContent: (id: string, patch: ImageOverlayContentPatch) => void;
  // The keyboard shortcut still deletes directly via VideoTimelineDocker's own editStore access -
  // these exist for the right-click menu/Duplicate button this layer now has its own delete/
  // duplicate UI for.
  onDeleteImageOverlay: (id: string) => void;
  onDuplicateImageOverlay: (id: string) => void;
  onBringImageOverlayToFront: (id: string) => void;
  onSendImageOverlayToBack: (id: string) => void;
  // Blur tool armed/consumed the same click-to-place way as text (not image's file-picker-first
  // flow - a blur region has no external content to pick, just a box to drop).
  blurOverlays: BlurOverlay[];
  selectedBlurOverlayId: string | null;
  onSelectBlurOverlay: (id: string | null) => void;
  isPlacingBlur: boolean;
  onPlacementBlurConsumed: () => void;
  onAddBlurOverlay: (x: number, y: number, width: number, height: number, intensity: number, startTime: number, endTime: number) => string;
  onUpdateBlurOverlayContent: (
    id: string,
    patch: Partial<Pick<BlurOverlay, "x" | "y" | "width" | "height" | "intensity" | "shape" | "cornerRadius" | "rotation" | "keyframes" | "track">>
  ) => void;
  onDeleteBlurOverlay: (id: string) => void;
  onClearAllBlurOverlays?: () => void;
  onDuplicateBlurOverlay: (id: string) => void;
  // Sets one edge of an overlay's time range (output seconds) - the docked panels' timing
  // controls. Same store operation as dragging the overlay chip's edge on the timeline.
  onSetOverlayTime?: (kind: "text" | "image" | "blur", id: string, edge: "start" | "end", time: number) => void;
  // Starts motion tracking for an overlay (Dashboard runs the target picker and the track).
  onTrackMotion?: (kind: "text" | "image" | "blur", id: string) => void;
}

const ANIMATION_OPTIONS: { value: OverlayAnimation; label: string }[] = [
  { value: "none", label: "None" },
  { value: "fade", label: "Fade" },
  { value: "pop", label: "Pop" },
  { value: "flip", label: "Flip" },
  { value: "zoom", label: "Zoom" },
  { value: "drop", label: "Drop" },
  { value: "slide-left", label: "Slide ←" },
  { value: "slide-right", label: "Slide →" },
  { value: "slide-up", label: "Slide ↑" },
  { value: "slide-down", label: "Slide ↓" },
];
// Letter-by-letter title reveals - text only (textReveal.ts).
const TEXT_REVEAL_OPTIONS: { value: OverlayAnimation; label: string }[] = [
  { value: "typewriter", label: "Typewriter" },
  { value: "words", label: "Word by word" },
  { value: "rise", label: "Rise" },
  { value: "blur", label: "Blur in" },
  { value: "scatter", label: "Scatter" },
  { value: "drop", label: "Drop" },
  { value: "spread", label: "Spread" },
  { value: "wave", label: "Wave" },
];

// A single button (shared by the text and image style panels) that opens a small menu of
// entry/exit animations - portal-rendered and positioned from the trigger's own
// getBoundingClientRect() rather than a plain CSS-relative dropdown, for the same reason the
// context menu elsewhere in this file already is: both style panels can sit close enough to
// .video-container's own overflow:hidden edge that a dropdown anchored purely by CSS position
// would get clipped right when there's least room for it. onMouseDown={preventDefault} on the
// trigger (not the options - see below) keeps it from stealing focus from TextNoteEditor's
// textarea, the same trap every other button in these panels already avoids.
interface AnimationPickerProps {
  value: OverlayAnimation | undefined;
  onChange: (next: OverlayAnimation) => void;
  // Offer the letter-by-letter title reveals too.
  text?: boolean;
}
const AnimationPicker: React.FC<AnimationPickerProps> = ({ value, onChange, text }) => {
  const options = text ? [...ANIMATION_OPTIONS, ...TEXT_REVEAL_OPTIONS] : ANIMATION_OPTIONS;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  // Measures the menu's own rendered size and nudges it back on-screen if the raw anchor (just
  // below the trigger button) would otherwise push it past the window's edge - the same fix
  // AudioOverlayPopover needed after its own version of this overflowed the bottom of the window
  // near the audio-overlay timeline lane; this trigger sits in a floating panel that can end up
  // just as close to an edge.
  const { ref: menuRef, position: clampedMenuPos } = useClampedPopoverPosition(menuPos ?? { left: 0, top: 0 });
  const current = options.find((o) => o.value === (value ?? "none")) ?? options[0];

  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuPos]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        title="Entry/exit animation"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          const rect = buttonRef.current?.getBoundingClientRect();
          if (rect) setMenuPos({ left: rect.left, top: rect.bottom + 4 });
        }}
        className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
          current.value !== "none" ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
        }`}
      >
        {current.label}
      </button>
      {menuPos &&
        createPortal(
          // Stops the document-level pointerdown-to-close listener from tearing this menu down on
          // the same press that's clicking one of its own options - same reasoning/fix as the
          // right-click context menu's own portal further down this file.
          <div
            ref={menuRef}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ position: "fixed", left: clampedMenuPos.left, top: clampedMenuPos.top, zIndex: 9999 }}
            className="w-28 py-1 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-lg ring-1 ring-white/10"
          >
            {options.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setMenuPos(null);
                }}
                className={`w-full text-left px-2.5 py-1 text-[11px] transition-colors ${
                  opt.value === current.value ? "text-blue-400 bg-blue-500/10" : "text-white/80 hover:bg-white/10"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  );
};

// Settings for the selected text box / image / blur region. In the sidebar's Tools tab when there
// is one (ToolPanelHost.tsx), as `docked` - a layout built for a tall narrow panel
// (OverlayDockedPanels.tsx) - and otherwise as `children`, the original one-row toolbar floating
// above the overlay at `floatingStyle`.
const OverlaySettingsPanel: React.FC<{
  title: string;
  icon: React.ReactNode;
  onClose: () => void;
  docked: React.ReactNode;
  children: React.ReactNode;
  // The floating content places and styles itself (the text quick bar) - no wrapper card.
  bare?: boolean;
  // Bare portal host (e.g. StudioRightInspector's docked Text Studio tab) renders `docked` directly without Classic header chrome.
  studioHost?: HTMLElement | null;
  floatingStyle?: React.CSSProperties;
}> = ({ title, icon, floatingStyle, onClose, docked, children, bare, studioHost }) => {
  const classicHost = useToolPanelHost();
  const host = studioHost ?? classicHost;
  const panelRef = useRef<HTMLDivElement>(null);
  useDockSnap(panelRef, !!host, { compact: true });
  if (studioHost) {
    return createPortal(<div className="flex flex-col gap-4">{docked}</div>, studioHost);
  }
  if (!host && bare) return <>{children}</>;
  if (!host) {
    return (
      <div
        ref={panelRef}
        style={floatingStyle}
        className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-neutral-900/90 backdrop-blur-md shadow-lg ring-1 ring-white/10 whitespace-nowrap touch-none select-none"
      >
        <span
          data-tool-drag-handle
          className="shrink-0 flex flex-col items-center justify-center gap-[2px] px-2 py-2 text-white/40 hover:text-white/75 touch-none select-none"
          aria-hidden
        >
          <span className="flex gap-[2px]"><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /></span>
          <span className="flex gap-[2px]"><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /></span>
          <span className="flex gap-[2px]"><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /><span className="w-[2.5px] h-[2.5px] rounded-full bg-current" /></span>
        </span>
        {children}
      </div>
    );
  }
  return createPortal(
    <div ref={panelRef} className={`${DOCKED_PANEL_CLASS} p-3.5 gap-4`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold flex items-center gap-2">
          {icon}
          {title}
        </span>
        <button
          type="button"
          title="Done"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClose}
          className="shrink-0 p-0.5 rounded hover:bg-white/10 text-white/60 hover:text-white"
        >
          <IoClose size={14} />
        </button>
      </div>
      {docked}
    </div>,
    host
  );
};

// Collapses the tail end of a style panel (the less-reached-for controls) behind a single caret
// button - both the image and text overlay toolbars kept a straight line of buttons that grows
// with every new aesthetic option (border, shadow, rotation, flip, animation, replace, crop,
// duplicate, ...), which was already wide enough to need real design attention. Same
// button+portal+useClampedPopoverPosition shape as AnimationPicker just above, but the popover
// lists its children in a vertical stack (each still its own row, grouped controls kept together
// on one row) instead of a flat option list.
const ToolbarOverflowMenu: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const { ref: menuRef, position: clampedMenuPos } = useClampedPopoverPosition(menuPos ?? { left: 0, top: 0 });

  useEffect(() => {
    if (!menuPos) return;
    const close = () => setMenuPos(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menuPos]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        title="More options"
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          if (menuPos) {
            setMenuPos(null);
            return;
          }
          const rect = buttonRef.current?.getBoundingClientRect();
          if (rect) setMenuPos({ left: rect.left, top: rect.bottom + 4 });
        }}
        className={`w-5 h-5 flex items-center justify-center rounded transition-colors ${
          menuPos ? "bg-blue-500/20 text-blue-400" : "text-white/70 hover:text-white hover:bg-white/10"
        }`}
      >
        <IoChevronDown size={12} />
      </button>
      {menuPos &&
        createPortal(
          <div
            ref={menuRef}
            onPointerDown={(e) => e.stopPropagation()}
            style={{ position: "fixed", left: clampedMenuPos.left, top: clampedMenuPos.top, zIndex: 9999 }}
            className="flex flex-col gap-1.5 p-2 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-lg ring-1 ring-white/10 whitespace-nowrap"
          >
            {children}
          </div>,
          document.body
        )}
    </>
  );
};

// The part of a box (frame fractions; scaled by `scale` about its centre, as CSS `scale` does) that
// lies off the picture, as a clip-path inset in the box's own unscaled pixels - what keeps a blur
// region from blurring past the picture's edge.
const frameCut = (x: number, y: number, width: number, height: number, scale: number, W: number, H: number): string => {
  const s = scale > 0 ? scale : 1;
  const left = x + (width * (1 - s)) / 2;
  const top = y + (height * (1 - s)) / 2;
  const off = (v: number) => Math.max(0, v);
  return `inset(${(off(-top) * H) / s}px ${(off(left + width * s - 1) * W) / s}px ${(off(top + height * s - 1) * H) / s}px ${(off(-left) * W) / s}px)`;
};

const VideoOverlayLayer: React.FC<VideoOverlayLayerProps> = ({
  frameRect,
  getOutputTime,
  overlays,
  imageOverlays,
  currentOutputTime,
  totalOutputDuration,
  selectedOverlayId,
  onSelectOverlay,
  selectedImageOverlayId,
  onSelectImageOverlay,
  isPlaying = false,
  isPlacingText,
  onPlacementConsumed,
  onAddTextOverlay,
  onUpdateTextOverlayContent,
  onDeleteTextOverlay,
  onDuplicateTextOverlay,
  onBringTextOverlayToFront,
  onSendTextOverlayToBack,
  placeBounds = FRAME_BOUNDS,
  onSetOverlayTime,
  isPlacingImage,
  onPlacementImageConsumed,
  onAddImageOverlay,
  onUpdateImageOverlayContent,
  onDeleteImageOverlay,
  onDuplicateImageOverlay,
  onBringImageOverlayToFront,
  onSendImageOverlayToBack,
  blurOverlays,
  selectedBlurOverlayId,
  onSelectBlurOverlay,
  isPlacingBlur,
  onPlacementBlurConsumed,
  onAddBlurOverlay,
  onUpdateBlurOverlayContent,
  onDeleteBlurOverlay,
  onClearAllBlurOverlays,
  onDuplicateBlurOverlay,
  onTrackMotion,
}) => {
  // Text and image overlays are selected/edited independently by id, but their toolbars
  // (including the animation-picker popover each one owns) are two visually separate floating
  // panels - if both selections were allowed to stay non-null at once, clicking a text overlay
  // while an image overlay's toolbar/popover was already open left both toolbars rendered on top
  // of each other. Clicking *directly* on a different overlay never reaches the "click elsewhere
  // deselects both" backdrop below (that overlay's own element eats the click first), so each
  // selection setter needs to clear the *other* kind itself - centralized here once rather than
  // duplicated at every call site below.
  const selectTextOverlayExclusive = useCallback(
    (id: string | null) => {
      onSelectOverlay(id);
      if (id !== null) {
        onSelectImageOverlay(null);
        onSelectBlurOverlay(null);
      }
    },
    [onSelectOverlay, onSelectImageOverlay, onSelectBlurOverlay]
  );
  const selectImageOverlayExclusive = useCallback(
    (id: string | null) => {
      onSelectImageOverlay(id);
      if (id !== null) {
        onSelectOverlay(null);
        onSelectBlurOverlay(null);
      }
    },
    [onSelectOverlay, onSelectImageOverlay, onSelectBlurOverlay]
  );
  const selectBlurOverlayExclusive = useCallback(
    (id: string | null) => {
      onSelectBlurOverlay(id);
      if (id !== null) {
        onSelectOverlay(null);
        onSelectImageOverlay(null);
      }
    },
    [onSelectOverlay, onSelectImageOverlay, onSelectBlurOverlay]
  );

  const [editingOverlay, setEditingOverlay] = useState<EditingOverlayState | null>(null);
  const editingOverlayRef = useRef(editingOverlay);
  // With the sidebar's Tools tab available, text is edited in place by VideoTextEditor (no bar on
  // the box - its colour/style controls are the docked Text panel's), and the panel drives it
  // through textEditorRef. liveTextFormat mirrors the editor's whole-box formatting so the panel
  // can show what's current. Without a sidebar, TextNoteEditor and its own bar are used as before.
  const openToolPanel = useOpenToolPanel();
  const editorCtx = useOptionalEditor();
  const textEditorRef = useRef<VideoTextEditorHandle>(null);
  const [liveTextFormat, setLiveTextFormat] = useState<VideoTextFormat | null>(null);
  useEffect(() => {
    editingOverlayRef.current = editingOverlay;
  }, [editingOverlay]);

  const overlaysRef = useRef(overlays);
  useEffect(() => {
    overlaysRef.current = overlays;
  }, [overlays]);

  // Staged live content, reported up by TextNoteEditor after every keystroke/format change - only
  // read back out at commit time, same "not React state up here" reasoning as PdfPage's own refs.
  // The video-only style fields below (stroke/corner/animation) are NOT staged here - see the
  // style panel further down, which writes them straight to the store on click instead, since
  // they're discrete one-click choices rather than continuous typing.
  const liveTextRef = useRef<string>("");
  const liveColorRef = useRef<string>("#ffffff");
  const liveBackgroundColorRef = useRef<string | undefined>(undefined);
  const liveColorRunsRef = useRef<TextColorRun[]>([]);
  const liveBoldRunsRef = useRef<TextRange[]>([]);
  const liveItalicRunsRef = useRef<TextRange[]>([]);
  const liveTextAlignRef = useRef<TextAlign>("left");

  const commitEditingOverlay = useCallback((): void => {
    const session = editingOverlayRef.current;
    if (!session) return;
    editingOverlayRef.current = null;
    setEditingOverlay(null);
    onSelectOverlay(null);

    const text = liveTextRef.current;
    if (text.trim().length === 0) {
      // Empty on commit deletes it either way - for a brand-new overlay that's "abandoned before
      // typing anything", for an existing one that's "cleared it out", matching PdfPage's own
      // isEmpty handling for both branches.
      onDeleteTextOverlay(session.id);
      return;
    }

    // measureTextBlock needs a single common px space for width and fontSize (see
    // videoEditTypes.ts's TextOverlay doc comment on why x/width and y/fontSize are fractions of
    // different bases) - device px via frameRect is that common space; the resulting height is
    // converted back to a frameRect.height fraction to store alongside the rest.
    // Measured as it's drawn: in its own face and tracking, wrapping inside the box less its side
    // padding - and stored as the whole box, padding included (as templates store it), so the
    // position pad centres the box itself.
    const look = overlaysRef.current.find((o) => o.id === session.id);
    const pad = textPaddingPx({ padding: session.padding, paddingX: session.paddingX }, frameRect.height);
    const fontSizePx = session.fontSize * frameRect.height;
    const wrapPx = Math.max(1, session.width * frameRect.width - pad.x * 2);
    const { height: textHeightPx } = measureTextBlock(caseText(text, look?.textCase), fontSizePx, wrapPx, {
      font: titleFontCss(look?.fontFamily, fontSizePx),
      letterSpacing: (look?.letterSpacing ?? 0) * fontSizePx,
      lineHeight: look ? textLineHeight(look) : undefined,
    });
    const heightPx = textHeightPx + pad.y * 2;

    onUpdateTextOverlayContent(session.id, {
      text,
      color: liveColorRef.current,
      backgroundColor: liveBackgroundColorRef.current,
      colorRuns: liveColorRunsRef.current.length > 0 ? liveColorRunsRef.current : undefined,
      boldRuns: liveBoldRunsRef.current.length > 0 ? liveBoldRunsRef.current : undefined,
      italicRuns: liveItalicRunsRef.current.length > 0 ? liveItalicRunsRef.current : undefined,
      textAlign: liveTextAlignRef.current !== "left" ? liveTextAlignRef.current : undefined,
      x: session.x,
      y: session.y,
      width: session.width,
      fontSize: session.fontSize,
      height: frameRect.height > 0 ? heightPx / frameRect.height : session.fontSize * (look ? textLineHeight(look) : 1.3) + session.padding * 2,
      padding: session.padding,
      paddingX: session.paddingX,
    });
  }, [frameRect, onSelectOverlay, onUpdateTextOverlayContent, onDeleteTextOverlay]);

  const cancelEditingOverlay = useCallback((): void => {
    const session = editingOverlayRef.current;
    editingOverlayRef.current = null;
    setEditingOverlay(null);
    onSelectOverlay(null);
    // A brand-new overlay was already created in the store (see handlePlaceText) purely so
    // TextNoteEditor had a real id to attach to - cancelling before committing anything means it
    // never really existed from the user's point of view, so it's deleted here, not kept empty.
    if (session?.isNew) onDeleteTextOverlay(session.id);
  }, [onSelectOverlay, onDeleteTextOverlay]);

  // Seeds local editing state whenever the lifted selection changes to an overlay this component
  // didn't just create itself (that path - handlePlaceText below - already seeds it directly with
  // isNew:true; skipped here so it isn't immediately overwritten with isNew:false in the same
  // render pass).
  useEffect(() => {
    if (!selectedOverlayId) {
      setEditingOverlay(null);
      return;
    }
    if (editingOverlayRef.current?.id === selectedOverlayId) return;
    const existing = overlaysRef.current.find((o) => o.id === selectedOverlayId);
    if (!existing) {
      setEditingOverlay(null);
      return;
    }
    liveTextRef.current = existing.text;
    liveColorRef.current = existing.color;
    liveBackgroundColorRef.current = existing.backgroundColor;
    liveColorRunsRef.current = existing.colorRuns ?? [];
    liveBoldRunsRef.current = existing.boldRuns ?? [];
    liveItalicRunsRef.current = existing.italicRuns ?? [];
    liveTextAlignRef.current = existing.textAlign ?? "left";
    setEditingOverlay({
      id: existing.id,
      isNew: false,
      x: existing.x,
      y: existing.y,
      width: existing.width,
      fontSize: existing.fontSize,
      padding: existing.padding ?? legacyPaddingFraction(frameRect.height),
      paddingX: existing.paddingX,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedOverlayId]);

  // Keep staged inline editor state in sync whenever StudioRightInspector or StudioLeftRail
  // mutates the selected text overlay directly in the store (styles, colors, fontSize, text, etc.).
  const editingStoreRow = editingOverlay ? overlays.find((o) => o.id === editingOverlay.id) : undefined;
  const prevStoreTextRef = useRef<{
    id: string;
    text: string;
    color: string;
    backgroundColor: string | undefined;
    textAlign: TextAlign | undefined;
    fontSize: number;
    padding?: number;
    paddingX?: number;
    x: number;
    y: number;
    width: number;
  } | null>(null);
  useEffect(() => {
    if (!editingStoreRow) {
      prevStoreTextRef.current = null;
      return;
    }
    const prev = prevStoreTextRef.current;
    if (!prev || prev.id !== editingStoreRow.id) {
      prevStoreTextRef.current = {
        id: editingStoreRow.id,
        text: editingStoreRow.text,
        color: editingStoreRow.color,
        backgroundColor: editingStoreRow.backgroundColor,
        textAlign: editingStoreRow.textAlign,
        fontSize: editingStoreRow.fontSize,
        padding: editingStoreRow.padding,
        paddingX: editingStoreRow.paddingX,
        x: editingStoreRow.x,
        y: editingStoreRow.y,
        width: editingStoreRow.width,
      };
      return;
    }
    if (editingStoreRow.text !== prev.text) {
      liveTextRef.current = editingStoreRow.text;
      textEditorRef.current?.setText(editingStoreRow.text);
    }
    if (editingStoreRow.color !== prev.color) {
      liveColorRef.current = editingStoreRow.color;
      liveColorRunsRef.current = [];
      textEditorRef.current?.applyColor(editingStoreRow.color);
    }
    if (editingStoreRow.backgroundColor !== prev.backgroundColor) {
      liveBackgroundColorRef.current = editingStoreRow.backgroundColor;
      textEditorRef.current?.setBackground(editingStoreRow.backgroundColor);
    }
    if (editingStoreRow.textAlign !== prev.textAlign && editingStoreRow.textAlign) {
      liveTextAlignRef.current = editingStoreRow.textAlign;
      textEditorRef.current?.setAlign(editingStoreRow.textAlign);
    }
    const geomPatch: Partial<EditingOverlayState> = {};
    if (editingStoreRow.fontSize !== prev.fontSize) geomPatch.fontSize = editingStoreRow.fontSize;
    if (editingStoreRow.padding !== prev.padding && editingStoreRow.padding !== undefined) geomPatch.padding = editingStoreRow.padding;
    if (editingStoreRow.paddingX !== prev.paddingX) geomPatch.paddingX = editingStoreRow.paddingX;
    if (editingStoreRow.x !== prev.x) geomPatch.x = editingStoreRow.x;
    if (editingStoreRow.y !== prev.y) geomPatch.y = editingStoreRow.y;
    if (editingStoreRow.width !== prev.width) geomPatch.width = editingStoreRow.width;
    if (Object.keys(geomPatch).length > 0) {
      setEditingOverlay((cur) => (cur && cur.id === editingStoreRow.id ? { ...cur, ...geomPatch } : cur));
    }
    prevStoreTextRef.current = {
      id: editingStoreRow.id,
      text: editingStoreRow.text,
      color: editingStoreRow.color,
      backgroundColor: editingStoreRow.backgroundColor,
      textAlign: editingStoreRow.textAlign,
      fontSize: editingStoreRow.fontSize,
      padding: editingStoreRow.padding,
      paddingX: editingStoreRow.paddingX,
      x: editingStoreRow.x,
      y: editingStoreRow.y,
      width: editingStoreRow.width,
    };
  }, [editingStoreRow]);

  const handleNoteContentChange = useCallback(
    (
      text: string,
      color: string,
      backgroundColor: string | undefined,
      colorRuns: TextColorRun[],
      boldRuns: TextRange[],
      italicRuns: TextRange[],
      textAlign: TextAlign
    ): void => {
      liveTextRef.current = text;
      liveColorRef.current = color;
      liveBackgroundColorRef.current = backgroundColor;
      liveColorRunsRef.current = colorRuns;
      liveBoldRunsRef.current = boldRuns;
      liveItalicRunsRef.current = italicRuns;
      liveTextAlignRef.current = textAlign;
    },
    []
  );

  const handleNoteMoveEnd = useCallback(
    (newLeftDevicePx: number, newTopDevicePx: number): void => {
      if (frameRect.width <= 0 || frameRect.height <= 0) return;
      const nx = newLeftDevicePx / frameRect.width;
      const ny = newTopDevicePx / frameRect.height;
      setEditingOverlay((prev) => (prev ? { ...prev, x: nx, y: ny } : prev));
      const id = editingOverlayRef.current?.id;
      if (id) onUpdateTextOverlayContent(id, { x: nx, y: ny });
    },
    [frameRect, onUpdateTextOverlayContent]
  );
  const handleNoteResizeEnd = useCallback(
    (newFontSizeDevicePx: number): void => {
      if (frameRect.height <= 0) return;
      setEditingOverlay((prev) => (prev ? { ...prev, fontSize: newFontSizeDevicePx / frameRect.height } : prev));
    },
    [frameRect]
  );
  const handleNoteWidthResizeEnd = useCallback(
    (newWidthDevicePx: number): void => {
      if (frameRect.width <= 0) return;
      setEditingOverlay((prev) => (prev ? { ...prev, width: newWidthDevicePx / frameRect.width } : prev));
    },
    [frameRect]
  );

  // Click-to-place: creates the overlay eagerly (so there's a real id/row for TextNoteEditor to
  // attach to and for the timeline lane to show immediately) at sensible defaults centered under
  // the click, then opens it for editing right away - same "isNew" flow PdfPage's text tool uses.
  const handlePlaceText = useCallback(
    (e: React.MouseEvent<HTMLDivElement>): void => {
      const rect = e.currentTarget.getBoundingClientRect();
      const width = DEFAULT_OVERLAY_WIDTH_FRACTION;
      const fontSize = DEFAULT_OVERLAY_FONT_FRACTION;
      const nx = Math.max(0, Math.min((e.clientX - rect.left) / rect.width - width / 2, 1 - width));
      const ny = Math.max(0, Math.min((e.clientY - rect.top) / rect.height, 1 - fontSize * 1.3));
      const startTime = placementStart(currentOutputTime, totalOutputDuration);
      const endTime = Math.min(totalOutputDuration, startTime + DEFAULT_OVERLAY_DURATION_SEC);

      const id = onAddTextOverlay(nx, ny, width, fontSize, startTime, endTime > startTime ? endTime : startTime + DEFAULT_OVERLAY_DURATION_SEC);
      liveTextRef.current = "";
      liveColorRef.current = "#ffffff";
      liveBackgroundColorRef.current = undefined;
      liveColorRunsRef.current = [];
      liveBoldRunsRef.current = [];
      liveItalicRunsRef.current = [];
      liveTextAlignRef.current = "left";
      setEditingOverlay({ id, isNew: true, x: nx, y: ny, width, fontSize, padding: legacyPaddingFraction(frameRect.height) });
      selectTextOverlayExclusive(id);
      onPlacementConsumed();
    },
    [currentOutputTime, totalOutputDuration, onAddTextOverlay, selectTextOverlayExclusive, onPlacementConsumed, frameRect]
  );

  // Click-to-place, same shape as handlePlaceText above (not image's file-picker-first flow - a
  // blur region has no external content to pick, just a box to drop) - places a default-sized box
  // centered under the click, selects it immediately so its intensity slider/resize handle are
  // right there without a second click.
  const handlePlaceBlur = useCallback(
    (e: React.MouseEvent<HTMLDivElement>): void => {
      const rect = e.currentTarget.getBoundingClientRect();
      const width = DEFAULT_BLUR_WIDTH_FRACTION;
      const height = DEFAULT_BLUR_HEIGHT_FRACTION;
      const nx = Math.max(0, Math.min((e.clientX - rect.left) / rect.width - width / 2, 1 - width));
      const ny = Math.max(0, Math.min((e.clientY - rect.top) / rect.height - height / 2, 1 - height));
      const startTime = placementStart(currentOutputTime, totalOutputDuration);
      const endTime = Math.min(totalOutputDuration, startTime + DEFAULT_OVERLAY_DURATION_SEC);

      const id = onAddBlurOverlay(nx, ny, width, height, 0.5, startTime, endTime > startTime ? endTime : startTime + DEFAULT_OVERLAY_DURATION_SEC);
      selectBlurOverlayExclusive(id);
      onPlacementBlurConsumed();
    },
    [currentOutputTime, totalOutputDuration, onAddBlurOverlay, selectBlurOverlayExclusive, onPlacementBlurConsumed]
  );

  // Everything the image-placement effect below needs, refreshed every render but read through a
  // ref rather than the effect's own dependency array - onPlacementImageConsumed in particular is
  // a fresh inline closure from Dashboard on every render (it's a plain `() => setIsPlacingImage
  // (false)`, not useCallback'd), and currentOutputTime changes continuously during playback. Both
  // of those cycling through the dependency array while the file dialog's own promise was still
  // pending was tearing the effect down and immediately re-running it - each re-run called
  // openFileDialog() again, stacking up native OS dialog windows faster than they could be
  // dismissed. Depending on isPlacingImage alone (see below) means the effect only ever runs once
  // per arm, however many times everything else re-renders while the dialog is still open.
  const placeImageContextRef = useRef({
    frameRect,
    currentOutputTime,
    totalOutputDuration,
    onAddImageOverlay,
    onSelectImageOverlay: selectImageOverlayExclusive,
    onPlacementImageConsumed,
  });
  useEffect(() => {
    placeImageContextRef.current = { frameRect, currentOutputTime, totalOutputDuration, onAddImageOverlay, onSelectImageOverlay: selectImageOverlayExclusive, onPlacementImageConsumed };
  });

  // Image placement: unlike text, there's no useful "click the video first" step - an image's
  // aspect ratio isn't known until a file's actually picked, so arming the tool goes straight to
  // the file picker. Runs once per isPlacingImage:false->true transition - see placeImageContextRef
  // above for why this depends on isPlacingImage alone rather than everything it actually uses.
  useEffect(() => {
    if (!isPlacingImage) return;
    // Snapshotted once, synchronously, right as placement is armed - not re-read after the
    // (possibly long) await below, so a video that keeps playing while the dialog is open doesn't
    // change where the image ends up landing out from under the user.
    const { frameRect, currentOutputTime, totalOutputDuration, onAddImageOverlay, onSelectImageOverlay, onPlacementImageConsumed } = placeImageContextRef.current;
    let cancelled = false;
    (async () => {
      try {
        const selected = await openFileDialog({ multiple: false, filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }] });
        if (cancelled || !selected || Array.isArray(selected)) return; // cancelled

        const src = convertFileSrc(selected);
        const naturalSize = await new Promise<{ width: number; height: number } | null>((resolve) => {
          const img = new Image();
          img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
          img.onerror = () => resolve(null);
          img.src = src;
        });
        if (cancelled) return;

        const width = DEFAULT_IMAGE_WIDTH_FRACTION;
        // Preserves the image's real aspect ratio against the frame's actual pixel dimensions
        // (width/height fractions are normalized against *different* bases - frame width vs frame
        // height - so this conversion needs frameRect, not just the image's own pixel ratio).
        const imageAspect = naturalSize && naturalSize.height > 0 ? naturalSize.width / naturalSize.height : 1;
        const height = frameRect.height > 0 ? (width * frameRect.width) / imageAspect / frameRect.height : width;
        const nx = Math.max(0, Math.min(0.5 - width / 2, 1 - width));
        const ny = Math.max(0, Math.min(0.5 - height / 2, 1 - height));
        const startTime = placementStart(currentOutputTime, totalOutputDuration);
        const endTime = Math.min(totalOutputDuration, startTime + DEFAULT_OVERLAY_DURATION_SEC);

        const id = onAddImageOverlay(selected, nx, ny, width, height, startTime, endTime > startTime ? endTime : startTime + DEFAULT_OVERLAY_DURATION_SEC);
        onSelectImageOverlay(id);
      } catch (err) {
        console.error("Failed to add image overlay:", err);
      } finally {
        if (!cancelled) onPlacementImageConsumed();
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlacingImage]);

  // ---- Image overlay drag (move) / resize (aspect-locked, corner handle) / rotate -------------
  //
  // All three follow the same rAF-throttled shape: raw pointermove events can fire far faster
  // than the display can paint (well past 60/sec on some mice/trackpads), and each one used to go
  // straight into setState - flooding React with more re-renders than the frame budget could
  // absorb, which is what read as "lags and freezes" during a drag. Each handler below instead
  // only ever records the *latest* pointer position into a ref (cheap, no re-render) and schedules
  // at most one state update per animation frame via requestAnimationFrame, reading the latest
  // ref value at the point it actually runs - so React never does more work than the screen can
  // actually show. onPointerCancel (alongside onPointerUp) resolves the drag the same way a
  // pointerup would - without it, a cancelled pointer sequence (alt-tab mid-drag, a stray OS
  // gesture, losing window focus) left the drag state permanently "stuck", which is its own way of
  // presenting as a freeze - nothing further would happen until an unrelated click reset it.

  const safeSetPointerCapture = (el: EventTarget & Element, pointerId: number) => {
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // Ignore capture errors on touch/synthetic pointers.
    }
  };

  // ---- Direct text overlay drag (touch + pen + mouse) -----------------------------------------
  // Touching/clicking and dragging any unselected text overlay moves it smoothly in place without
  // forcing the textarea (and touch keyboard) open first; a clean tap/click (< threshold) selects
  // and opens the inline text editor as before.
  const [textDrag, setTextDrag] = useState<null | {
    id: string;
    pointerId: number;
    pointerType: string;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    liveX: number;
    liveY: number;
    moved: boolean;
  }>(null);
  const textDragRef = useRef(textDrag);
  textDragRef.current = textDrag;
  const textDragRafRef = useRef<number | null>(null);
  const textDragLatestRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const [imageDrag, setImageDrag] = useState<null | { id: string; startClientX: number; startClientY: number; startX: number; startY: number; liveX: number; liveY: number }>(
    null
  );
  const imageDragRafRef = useRef<number | null>(null);
  const imageDragLatestRef = useRef<{ clientX: number; clientY: number } | null>(null);

  // Whether the corner handle's drag preserves the image's own aspect ratio - a toggle in the
  // style panel, not a per-overlay stored property, since it's how the *next* resize interaction
  // behaves rather than a lasting trait of the overlay itself. Captured into the drag state at
  // the moment a resize begins (not read live mid-drag) so flipping it while a drag is already in
  // progress can't reinterpret deltas that were already applied under the old mode.
  const [aspectLocked, setAspectLocked] = useState(true);

  // Which image overlay (if any) has the dedicated crop panel open - see ImageOverlayCropPanel.tsx,
  // mounted near the bottom of this component's return. Its own Apply/Cancel own everything about
  // the crop session; this is only "is it open, and for which overlay".
  const [croppingOverlayId, setCroppingOverlayId] = useState<string | null>(null);
  // Editing a picture's mask on the video (MaskEditor) - and whether the next drag draws an outline.
  const [imageMaskEdit, setImageMaskEdit] = useState<{ id: string; drawing: boolean } | null>(null);
  const [imageMaskLive, setImageMaskLive] = useState<LayerMask | null>(null);
  useEffect(() => {
    if (imageMaskEdit && imageMaskEdit.id !== selectedImageOverlayId) setImageMaskEdit(null);
  }, [imageMaskEdit, selectedImageOverlayId]);

  const [imageResizeDrag, setImageResizeDrag] = useState<BoxResizeDrag | null>(null);
  const imageResizeRafRef = useRef<number | null>(null);
  const imageResizeLatestRef = useRef<{ clientX: number; clientY: number; shiftKey: boolean } | null>(null);

  const [imageRotateDrag, setImageRotateDrag] = useState<null | { id: string; centerX: number; centerY: number; startAngle: number; startRotation: number; liveRotation: number }>(
    null
  );
  const imageRotateRafRef = useRef<number | null>(null);
  const imageRotateLatestRef = useRef<{ clientX: number; clientY: number; shiftKey: boolean } | null>(null);

  // Cancels any still-pending animation frame from an interrupted drag on unmount (e.g. switching
  // files mid-drag) - without this a late rAF callback could fire after the component's gone,
  // harmlessly no-op'd by React but worth not scheduling in the first place.
  useEffect(() => {
    return () => {
      if (textDragRafRef.current != null) cancelAnimationFrame(textDragRafRef.current);
      if (imageDragRafRef.current != null) cancelAnimationFrame(imageDragRafRef.current);
      if (imageResizeRafRef.current != null) cancelAnimationFrame(imageResizeRafRef.current);
      if (imageRotateRafRef.current != null) cancelAnimationFrame(imageRotateRafRef.current);
    };
  }, []);

  const beginTextDrag = (overlay: TextOverlay) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    const next = {
      id: overlay.id,
      pointerId: e.pointerId,
      pointerType: e.pointerType || "mouse",
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: overlay.x,
      startY: overlay.y,
      liveX: overlay.x,
      liveY: overlay.y,
      moved: false,
    };
    textDragRef.current = next;
    setTextDrag(next);
  };
  const handleTextDragMove = (e: React.PointerEvent) => {
    const cur = textDragRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    e.stopPropagation();
    if (cur.pointerType !== "mouse") e.preventDefault();
    textDragLatestRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (textDragRafRef.current != null) return;
    textDragRafRef.current = requestAnimationFrame(() => {
      textDragRafRef.current = null;
      const latest = textDragLatestRef.current;
      if (!latest || frameRect.width <= 0 || frameRect.height <= 0) return;
      setTextDrag((prev) => {
        if (!prev) return prev;
        const distPx = Math.hypot(latest.clientX - prev.startClientX, latest.clientY - prev.startClientY);
        const threshold = prev.pointerType === "touch" ? 8 : 4;
        if (!prev.moved && distPx < threshold) return prev;
        const dx = (latest.clientX - prev.startClientX) / frameRect.width;
        const dy = (latest.clientY - prev.startClientY) / frameRect.height;
        const updated = {
          ...prev,
          moved: true,
          liveX: clampTo(prev.startX + dx, placeBounds.x0, placeBounds.x1),
          liveY: clampTo(prev.startY + dy, placeBounds.y0, placeBounds.y1),
        };
        textDragRef.current = updated;
        return updated;
      });
    });
  };
  const endTextDrag = (e: React.PointerEvent) => {
    const cur = textDragRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    e.stopPropagation();
    if (textDragRafRef.current != null) {
      cancelAnimationFrame(textDragRafRef.current);
      textDragRafRef.current = null;
    }
    const latest = textDragLatestRef.current;
    textDragLatestRef.current = null;
    let finalX = cur.liveX;
    let finalY = cur.liveY;
    let moved = cur.moved;
    if (latest && frameRect.width > 0 && frameRect.height > 0) {
      const distPx = Math.hypot(latest.clientX - cur.startClientX, latest.clientY - cur.startClientY);
      const threshold = cur.pointerType === "touch" ? 8 : 4;
      if (moved || distPx >= threshold) {
        moved = true;
        finalX = clampTo(cur.startX + (latest.clientX - cur.startClientX) / frameRect.width, placeBounds.x0, placeBounds.x1);
        finalY = clampTo(cur.startY + (latest.clientY - cur.startClientY) / frameRect.height, placeBounds.y0, placeBounds.y1);
      }
    }
    textDragRef.current = null;
    setTextDrag(null);
    if (moved) {
      onUpdateTextOverlayContent(cur.id, { x: finalX, y: finalY });
    } else if (e.type !== "pointercancel") {
      selectTextOverlayExclusive(cur.id);
    }
  };

  const beginImageDrag = (overlay: ImageOverlay) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectImageOverlayExclusive(overlay.id);
    setImageDrag({ id: overlay.id, startClientX: e.clientX, startClientY: e.clientY, startX: overlay.x, startY: overlay.y, liveX: overlay.x, liveY: overlay.y });
  };
  const handleImageDragMove = (e: React.PointerEvent) => {
    if (!imageDrag) return;
    e.stopPropagation();
    imageDragLatestRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (imageDragRafRef.current != null) return;
    imageDragRafRef.current = requestAnimationFrame(() => {
      imageDragRafRef.current = null;
      const latest = imageDragLatestRef.current;
      if (!latest || frameRect.width <= 0 || frameRect.height <= 0) return;
      setImageDrag((prev) => {
        if (!prev) return prev;
        const dx = (latest.clientX - prev.startClientX) / frameRect.width;
        const dy = (latest.clientY - prev.startClientY) / frameRect.height;
        return { ...prev, liveX: clampTo(prev.startX + dx, placeBounds.x0, placeBounds.x1), liveY: clampTo(prev.startY + dy, placeBounds.y0, placeBounds.y1) };
      });
    });
  };
  const endImageDrag = () => {
    if (!imageDrag) return;
    if (imageDragRafRef.current != null) {
      cancelAnimationFrame(imageDragRafRef.current);
      imageDragRafRef.current = null;
    }
    const { id, liveX, liveY } = imageDrag;
    setImageDrag(null);
    onUpdateImageOverlayContent(id, { x: liveX, y: liveY });
  };

  // Any of the eight handles (boxResize.ts): the opposite side stays put; corners keep the
  // proportions while "Resize: Locked" is on (Shift flips it for one drag), edges stretch freely.
  const beginImageResizeDrag = (overlay: ImageOverlay, handle: ResizeHandle) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectImageOverlayExclusive(overlay.id);
    const start = { x: overlay.x * frameRect.width, y: overlay.y * frameRect.height, width: overlay.width * frameRect.width, height: overlay.height * frameRect.height };
    setImageResizeDrag({ id: overlay.id, startClientX: e.clientX, startClientY: e.clientY, start, rotation: overlay.rotation ?? 0, handle, aspectLocked, live: start });
  };
  const handleImageResizeDragMove = (e: React.PointerEvent) => {
    if (!imageResizeDrag) return;
    e.stopPropagation();
    imageResizeLatestRef.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (imageResizeRafRef.current != null) return;
    imageResizeRafRef.current = requestAnimationFrame(() => {
      imageResizeRafRef.current = null;
      const latest = imageResizeLatestRef.current;
      if (latest) setImageResizeDrag((prev) => (prev ? stepBoxResize(prev, latest, MIN_IMAGE_WIDTH_PX) : prev));
    });
  };
  const endImageResizeDrag = () => {
    if (!imageResizeDrag) return;
    if (imageResizeRafRef.current != null) {
      cancelAnimationFrame(imageResizeRafRef.current);
      imageResizeRafRef.current = null;
    }
    if (frameRect.width > 0 && frameRect.height > 0) {
      const { id, live } = imageResizeDrag;
      onUpdateImageOverlayContent(id, { x: live.x / frameRect.width, y: live.y / frameRect.height, width: live.width / frameRect.width, height: live.height / frameRect.height });
    }
    setImageResizeDrag(null);
  };

  // Angle is measured from the container's screen-space center (captured once, at drag start, via
  // the handle's own parent element - the image container itself - rather than re-measured every
  // move; rotating around a fixed center is both correct, since rotation never moves its own
  // center, and cheaper, since it avoids a layout read on every frame).
  const beginImageRotateDrag = (overlay: ImageOverlay) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectImageOverlayExclusive(overlay.id);
    const containerRect = (e.currentTarget as HTMLElement).parentElement?.getBoundingClientRect();
    const centerX = containerRect ? containerRect.left + containerRect.width / 2 : e.clientX;
    const centerY = containerRect ? containerRect.top + containerRect.height / 2 : e.clientY;
    const startAngle = (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI;
    const startRotation = overlay.rotation ?? 0;
    setImageRotateDrag({ id: overlay.id, centerX, centerY, startAngle, startRotation, liveRotation: startRotation });
  };
  const ROTATE_SNAP_DEGREES = 15;
  const handleImageRotateDragMove = (e: React.PointerEvent) => {
    if (!imageRotateDrag) return;
    e.stopPropagation();
    imageRotateLatestRef.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (imageRotateRafRef.current != null) return;
    imageRotateRafRef.current = requestAnimationFrame(() => {
      imageRotateRafRef.current = null;
      const latest = imageRotateLatestRef.current;
      if (!latest) return;
      setImageRotateDrag((prev) => {
        if (!prev) return prev;
        const angle = (Math.atan2(latest.clientY - prev.centerY, latest.clientX - prev.centerX) * 180) / Math.PI;
        let rotation = (((prev.startRotation + (angle - prev.startAngle)) % 360) + 360) % 360;
        // Shift held snaps to 15deg increments - the common "hold to constrain" convention most
        // design tools use for rotation, handy for landing exactly on 0/45/90/etc. by feel.
        if (latest.shiftKey) rotation = (Math.round(rotation / ROTATE_SNAP_DEGREES) * ROTATE_SNAP_DEGREES) % 360;
        return { ...prev, liveRotation: rotation };
      });
    });
  };
  const endImageRotateDrag = () => {
    if (!imageRotateDrag) return;
    if (imageRotateRafRef.current != null) {
      cancelAnimationFrame(imageRotateRafRef.current);
      imageRotateRafRef.current = null;
    }
    const { id, liveRotation } = imageRotateDrag;
    setImageRotateDrag(null);
    onUpdateImageOverlayContent(id, { rotation: liveRotation });
  };

  // ---- Blur overlay drag (move) / resize (corner handle, free - no aspect lock) / rotate -------
  //
  // Same rAF-throttled shape, and the same nested-child-handle structure, as the image drag/
  // resize/rotate block above - the resize/rotate handles are children of the box div itself (see
  // the render loop below), so they inherit both its pointer-events opt-in and its CSS transform
  // (rotate) for free, the same way image overlay's own handles do.

  const [blurDrag, setBlurDrag] = useState<null | { id: string; startClientX: number; startClientY: number; startX: number; startY: number; liveX: number; liveY: number }>(null);
  const blurDragRafRef = useRef<number | null>(null);
  const blurDragLatestRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const [blurResizeDrag, setBlurResizeDrag] = useState<BoxResizeDrag | null>(null);
  const blurResizeRafRef = useRef<number | null>(null);
  const blurResizeLatestRef = useRef<{ clientX: number; clientY: number; shiftKey: boolean } | null>(null);

  const [blurRotateDrag, setBlurRotateDrag] = useState<null | { id: string; centerX: number; centerY: number; startAngle: number; startRotation: number; liveRotation: number }>(
    null
  );
  const blurRotateRafRef = useRef<number | null>(null);
  const blurRotateLatestRef = useRef<{ clientX: number; clientY: number; shiftKey: boolean } | null>(null);

  useEffect(() => {
    return () => {
      if (blurDragRafRef.current != null) cancelAnimationFrame(blurDragRafRef.current);
      if (blurResizeRafRef.current != null) cancelAnimationFrame(blurResizeRafRef.current);
      if (blurRotateRafRef.current != null) cancelAnimationFrame(blurRotateRafRef.current);
    };
  }, []);

  const beginBlurDrag = (overlay: BlurOverlay) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectBlurOverlayExclusive(overlay.id);
    setBlurDrag({ id: overlay.id, startClientX: e.clientX, startClientY: e.clientY, startX: overlay.x, startY: overlay.y, liveX: overlay.x, liveY: overlay.y });
  };
  const handleBlurDragMove = (e: React.PointerEvent) => {
    if (!blurDrag) return;
    e.stopPropagation();
    blurDragLatestRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (blurDragRafRef.current != null) return;
    blurDragRafRef.current = requestAnimationFrame(() => {
      blurDragRafRef.current = null;
      const latest = blurDragLatestRef.current;
      if (!latest || frameRect.width <= 0 || frameRect.height <= 0) return;
      setBlurDrag((prev) => {
        if (!prev) return prev;
        const dx = (latest.clientX - prev.startClientX) / frameRect.width;
        const dy = (latest.clientY - prev.startClientY) / frameRect.height;
        return { ...prev, liveX: Math.max(0, Math.min(1, prev.startX + dx)), liveY: Math.max(0, Math.min(1, prev.startY + dy)) };
      });
    });
  };
  const endBlurDrag = () => {
    if (!blurDrag) return;
    if (blurDragRafRef.current != null) {
      cancelAnimationFrame(blurDragRafRef.current);
      blurDragRafRef.current = null;
    }
    const { id, liveX, liveY } = blurDrag;
    setBlurDrag(null);
    onUpdateBlurOverlayContent(id, { x: liveX, y: liveY });
  };

  // Same eight handles as a picture; a blur region resizes freely (Shift keeps its proportions).
  const beginBlurResizeDrag = (overlay: BlurOverlay, handle: ResizeHandle) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectBlurOverlayExclusive(overlay.id);
    const start = { x: overlay.x * frameRect.width, y: overlay.y * frameRect.height, width: overlay.width * frameRect.width, height: overlay.height * frameRect.height };
    setBlurResizeDrag({ id: overlay.id, startClientX: e.clientX, startClientY: e.clientY, start, rotation: overlay.rotation ?? 0, handle, aspectLocked: false, live: start });
  };
  const handleBlurResizeDragMove = (e: React.PointerEvent) => {
    if (!blurResizeDrag) return;
    e.stopPropagation();
    blurResizeLatestRef.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (blurResizeRafRef.current != null) return;
    blurResizeRafRef.current = requestAnimationFrame(() => {
      blurResizeRafRef.current = null;
      const latest = blurResizeLatestRef.current;
      if (latest) setBlurResizeDrag((prev) => (prev ? stepBoxResize(prev, latest, MIN_BLUR_WIDTH_PX) : prev));
    });
  };
  const endBlurResizeDrag = () => {
    if (!blurResizeDrag) return;
    if (blurResizeRafRef.current != null) {
      cancelAnimationFrame(blurResizeRafRef.current);
      blurResizeRafRef.current = null;
    }
    if (frameRect.width > 0 && frameRect.height > 0) {
      const { id, live } = blurResizeDrag;
      onUpdateBlurOverlayContent(id, { x: live.x / frameRect.width, y: live.y / frameRect.height, width: live.width / frameRect.width, height: live.height / frameRect.height });
    }
    setBlurResizeDrag(null);
  };

  const beginBlurRotateDrag = (overlay: BlurOverlay) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    if (e.pointerType !== "mouse") e.preventDefault();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    selectBlurOverlayExclusive(overlay.id);
    const containerRect = (e.currentTarget as HTMLElement).parentElement?.getBoundingClientRect();
    const centerX = containerRect ? containerRect.left + containerRect.width / 2 : e.clientX;
    const centerY = containerRect ? containerRect.top + containerRect.height / 2 : e.clientY;
    const startAngle = (Math.atan2(e.clientY - centerY, e.clientX - centerX) * 180) / Math.PI;
    const startRotation = overlay.rotation ?? 0;
    setBlurRotateDrag({ id: overlay.id, centerX, centerY, startAngle, startRotation, liveRotation: startRotation });
  };
  const handleBlurRotateDragMove = (e: React.PointerEvent) => {
    if (!blurRotateDrag) return;
    e.stopPropagation();
    blurRotateLatestRef.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
    if (blurRotateRafRef.current != null) return;
    blurRotateRafRef.current = requestAnimationFrame(() => {
      blurRotateRafRef.current = null;
      const latest = blurRotateLatestRef.current;
      if (!latest) return;
      setBlurRotateDrag((prev) => {
        if (!prev) return prev;
        const angle = (Math.atan2(latest.clientY - prev.centerY, latest.clientX - prev.centerX) * 180) / Math.PI;
        let rotation = (((prev.startRotation + (angle - prev.startAngle)) % 360) + 360) % 360;
        if (latest.shiftKey) rotation = (Math.round(rotation / 15) * 15) % 360;
        return { ...prev, liveRotation: rotation };
      });
    });
  };
  const endBlurRotateDrag = () => {
    if (!blurRotateDrag) return;
    if (blurRotateRafRef.current != null) {
      cancelAnimationFrame(blurRotateRafRef.current);
      blurRotateRafRef.current = null;
    }
    const { id, liveRotation } = blurRotateDrag;
    setBlurRotateDrag(null);
    onUpdateBlurOverlayContent(id, { rotation: liveRotation });
  };

  // Swaps the picture a placed image overlay points at while keeping everything else about it -
  // position, size, rotation, corner radius, border, shadow - exactly as it was, rather than the
  // delete-and-re-add-from-scratch that was previously the only way to change a picked image.
  const handleReplaceImage = useCallback(
    async (id: string) => {
      try {
        const selected = await openFileDialog({ multiple: false, filters: [{ name: "Image", extensions: FILE_CATEGORY_EXTENSIONS.image }] });
        if (!selected || Array.isArray(selected)) return; // cancelled
        onUpdateImageOverlayContent(id, { src: selected, originalSrc: undefined, bgTolerance: undefined });
      } catch (err) {
        console.error("Failed to replace image overlay:", err);
      }
    },
    [onUpdateImageOverlayContent]
  );

  const handleRemoveImageBackground = useCallback(
    async (id: string) => {
      const target = imageOverlays.find((o) => o.id === id);
      if (!target || target.asset) return;
      const baseSrc = target.originalSrc ?? target.src;
      const tolerance = target.bgTolerance ?? 34;
      try {
        const res = await removeOverlayImageBackground(baseSrc, { tolerance });
        onUpdateImageOverlayContent(id, {
          src: res.dataUrl,
          originalSrc: baseSrc,
          bgTolerance: tolerance,
        });
      } catch (err) {
        console.error("Failed to remove image background:", err);
      }
    },
    [imageOverlays, onUpdateImageOverlayContent]
  );

  const handleRestoreImageBackground = useCallback(
    (id: string) => {
      const target = imageOverlays.find((o) => o.id === id);
      if (!target?.originalSrc) return;
      onUpdateImageOverlayContent(id, {
        src: target.originalSrc,
        originalSrc: undefined,
        bgTolerance: undefined,
      });
    },
    [imageOverlays, onUpdateImageOverlayContent]
  );

  // Parked on the timeline's very end, the player still shows the last frame - so whatever runs to
  // the end is on screen there too (end times are otherwise exclusive). Without this, text placed
  // with the playhead at the end (backed up to fit, ending at the end) wasn't "on screen", so its
  // editor never opened and the empty overlay was committed - deleted - the moment it was made.
  const atEnd = totalOutputDuration > 0 && currentOutputTime >= totalOutputDuration - 1e-3;
  const onScreen = <T extends { startTime: number; endTime: number }>(list: T[]): T[] =>
    atEnd ? list.filter((o) => currentOutputTime >= o.startTime && (currentOutputTime < o.endTime || o.endTime >= totalOutputDuration - 1e-3)) : overlaysActiveAt(list, currentOutputTime);
  const activeOverlays = onScreen(overlays).map((o) =>
    textDrag && textDrag.moved && o.id === textDrag.id ? { ...o, x: textDrag.liveX, y: textDrag.liveY } : o
  );
  const editingSession = editingOverlay && activeOverlays.some((o) => o.id === editingOverlay.id) ? editingOverlay : null;
  const editingOverlayData = editingSession ? overlays.find((o) => o.id === editingSession.id) : undefined;

  // Force-commits an in-progress edit the instant the playhead moves outside this overlay's own
  // time range while it's still open (scrubbing away, or just letting playback run past a short
  // caption) - editingSession above already stops rendering TextNoteEditor at that point, which
  // unmounts it, but a plain unmount can't be trusted to reliably fire the textarea's own blur-to-
  // commit first (removing a focused element from the DOM doesn't guarantee a blur event across
  // every removal path). This calls the exact same commitEditingOverlay a deliberate blur/Escape
  // already does, from here instead, so nothing typed is ever lost to the timing of a browser
  // event that was never actually guaranteed. Only fires on the non-null -> null transition
  // (editingOverlay still set but editingSession just became null) - an explicit commit/cancel
  // already sets editingOverlay itself to null, which short-circuits this before it can re-fire.
  useEffect(() => {
    if (editingOverlay && !editingSession) {
      commitEditingOverlay();
    }
  }, [editingOverlay, editingSession, commitEditingOverlay]);

  // Keyframed motion, every animation frame while playing (and immediately on seek/scrub when paused).
  // Uses direct O(1) callback-ref Maps instead of document.querySelectorAll so 50+ Find & Hide
  // blur tracks never scan the DOM at 60fps or stall Spacebar/UI responsiveness.
  const kfNodesRef = useRef<Map<string, Set<HTMLElement>>>(new Map());
  const cutNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const blurNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const kfCallbackCacheRef = useRef<Map<string, (el: HTMLElement | null) => void>>(new Map());
  const cutCallbackCacheRef = useRef<Map<string, (el: HTMLElement | null) => void>>(new Map());
  const blurCallbackCacheRef = useRef<Map<string, (el: HTMLElement | null) => void>>(new Map());

  const bindKfRef = (id: string, enabled: boolean) => {
    if (!enabled) return undefined;
    let fn = kfCallbackCacheRef.current.get(id);
    if (!fn) {
      fn = (el: HTMLElement | null) => {
        const map = kfNodesRef.current;
        if (el) {
          let set = map.get(id);
          if (!set) {
            set = new Set();
            map.set(id, set);
          }
          set.add(el);
        } else {
          // Prune disconnected nodes for this id (an image with blendMode mounts two nodes).
          const set = map.get(id);
          if (set) {
            for (const n of set) {
              if (!n.isConnected) set.delete(n);
            }
            if (set.size === 0) map.delete(id);
          }
        }
      };
      kfCallbackCacheRef.current.set(id, fn);
    }
    return fn;
  };

  const bindCutRef = (id: string, enabled: boolean) => {
    if (!enabled) return undefined;
    let fn = cutCallbackCacheRef.current.get(id);
    if (!fn) {
      fn = (el: HTMLElement | null) => {
        if (el) cutNodesRef.current.set(id, el);
        else cutNodesRef.current.delete(id);
      };
      cutCallbackCacheRef.current.set(id, fn);
    }
    return fn;
  };

  const bindBlurRef = (id: string, hasKf: boolean) => {
    const key = `${id}:${hasKf ? 1 : 0}`;
    let fn = blurCallbackCacheRef.current.get(key);
    if (!fn) {
      const kfBinder = hasKf ? bindKfRef(id, true) : undefined;
      fn = (el: HTMLElement | null) => {
        if (el) blurNodesRef.current.set(id, el);
        else blurNodesRef.current.delete(id);
        kfBinder?.(el);
      };
      blurCallbackCacheRef.current.set(key, fn);
    }
    return fn;
  };

  const keyframedByIdRef = useRef<Map<string, { id: string; x: number; y: number; width: number; height: number; startTime: number; keyframes: OverlayKeyframe[] }>>(new Map());
  const nextKfMap = new Map<string, { id: string; x: number; y: number; width: number; height: number; startTime: number; keyframes: OverlayKeyframe[] }>();
  for (const o of [...overlays, ...imageOverlays, ...blurOverlays]) {
    if (o.keyframes && o.keyframes.length > 0) {
      nextKfMap.set(o.id, {
        id: o.id,
        x: o.x,
        y: o.y,
        width: "width" in o ? o.width : 0,
        height: "height" in o ? o.height : 0,
        startTime: o.startTime,
        keyframes: o.keyframes,
      });
    }
  }
  keyframedByIdRef.current = nextKfMap;
  const blurRangeByIdRef = useRef<Map<string, { startTime: number; endTime: number }>>(new Map());
  const nextBlurRangeMap = new Map<string, { startTime: number; endTime: number }>();
  for (const o of blurOverlays) {
    nextBlurRangeMap.set(o.id, { startTime: o.startTime, endTime: o.endTime });
  }
  blurRangeByIdRef.current = nextBlurRangeMap;
  const totalOutputDurationRef = useRef(totalOutputDuration);
  totalOutputDurationRef.current = totalOutputDuration;
  const frameSizeRef = useRef({ w: frameRect.width, h: frameRect.height });
  frameSizeRef.current = { w: frameRect.width, h: frameRect.height };
  const currentOutputTimeRef = useRef(currentOutputTime);
  currentOutputTimeRef.current = currentOutputTime;
  const hasKeyframed = nextKfMap.size > 0;
  const hasBlurOverlays = blurOverlays.length > 0;

  const applyKeyframedTransforms = (now: number) => {
    const { w, h } = frameSizeRef.current;
    if (w <= 0 || h <= 0) return;

    // 60fps visibility gating for pre-mounted blur overlays: avoids the ~250ms HTML5 <video>
    // `timeupdate` lag when face-blur tracks start/end, and sets `display: none` when inactive
    // so Chromium skips `backdrop-filter` GPU compositing passes completely.
    const totalDur = totalOutputDurationRef.current;
    const isAtEnd = totalDur > 0 && now >= totalDur - 1e-3;
    const blurRanges = blurRangeByIdRef.current;
    blurNodesRef.current.forEach((el, id) => {
      const range = blurRanges.get(id);
      if (!range) return;
      const visible = isAtEnd
        ? now >= range.startTime && (now < range.endTime || range.endTime >= totalDur - 1e-3)
        : now >= range.startTime && now < range.endTime;
      const nextDisplay = visible ? "" : "none";
      if (el.style.display !== nextDisplay) el.style.display = nextDisplay;
    });

    const kfMap = keyframedByIdRef.current;
    kfNodesRef.current.forEach((els, id) => {
      const o = kfMap.get(id);
      if (!o || els.size === 0) return;
      // Skip hidden pre-mounted blur overlays so off-window tracks do zero DOM work.
      const blurEl = blurNodesRef.current.get(id);
      if (blurEl && blurEl.style.display === "none") return;
      const state = keyframeStateAt(o.keyframes, now - o.startTime);
      if (!state) return;
      const nextTranslate = `${(state.x - o.x) * w}px ${(state.y - o.y) * h}px`;
      const nextScale = String(state.scale);
      const nextRotate = state.rotation ? `${state.rotation}deg` : "";
      const nextOpacity = String(state.opacity);
      for (const el of els) {
        if (el.style.translate !== nextTranslate) el.style.translate = nextTranslate;
        if (el.style.scale !== nextScale) el.style.scale = nextScale;
        if (el.style.rotate !== nextRotate) el.style.rotate = nextRotate;
        if (el.style.getPropertyValue("--kf-opacity") !== nextOpacity) {
          el.style.setProperty("--kf-opacity", nextOpacity);
        }
      }
      const cutEl = cutNodesRef.current.get(id);
      if (cutEl) {
        const nextCut = frameCut(state.x, state.y, o.width, o.height, state.scale, w, h) ?? "";
        if (cutEl.style.clipPath !== nextCut) cutEl.style.clipPath = nextCut;
      }
    });
  };
  const applyKeyframedTransformsRef = useRef(applyKeyframedTransforms);
  applyKeyframedTransformsRef.current = applyKeyframedTransforms;

  // Apply immediately whenever scrubbed/paused time or frame size updates (0% idle CPU when paused).
  useEffect(() => {
    if (!hasKeyframed && !hasBlurOverlays) return;
    applyKeyframedTransformsRef.current(getOutputTime?.() ?? currentOutputTime);
  }, [hasKeyframed, hasBlurOverlays, currentOutputTime, frameRect.width, frameRect.height, getOutputTime, overlays, imageOverlays, blurOverlays]);

  // Run the 60fps interpolation + blur visibility loop ONLY while playing.
  useEffect(() => {
    if ((!hasKeyframed && !hasBlurOverlays) || !isPlaying) return;
    let raf = 0;
    let lastNow = Number.NaN;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const now = getOutputTime?.() ?? currentOutputTimeRef.current;
      if (now !== lastNow) {
        lastNow = now;
        applyKeyframedTransformsRef.current(now);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [hasKeyframed, hasBlurOverlays, isPlaying, getOutputTime]);

  // A picture with a reveal (wipe / glare / focus) plays it inside the box - ImageRevealWrap.
  const wrapImageReveal = (o: ImageOverlay, picture: React.ReactNode): React.ReactNode =>
    o.reveal ? (
      <ImageRevealWrap
        settings={o.reveal}
        duration={o.endTime - o.startTime}
        widthPx={o.width * frameRect.width}
        heightPx={o.height * frameRect.height}
        maskSrc={hasActiveCrop(o) ? undefined : overlaySrcUrl(o.src)}
        borderRadius={(o.cornerRadius ?? 0) * frameRect.height}
        getTime={() => (getOutputTime?.() ?? currentOutputTimeRef.current) - o.startTime}
        isPlaying={isPlaying}
        currentTime={currentOutputTime}
      >
        {picture}
      </ImageRevealWrap>
    ) : (
      picture
    );

  const activeImageOverlays = onScreen(imageOverlays).map((o) => {
    if (imageDrag && o.id === imageDrag.id) return { ...o, x: imageDrag.liveX, y: imageDrag.liveY };
    if (imageResizeDrag && o.id === imageResizeDrag.id && frameRect.width > 0 && frameRect.height > 0) {
      const b = imageResizeDrag.live;
      return { ...o, x: b.x / frameRect.width, y: b.y / frameRect.height, width: b.width / frameRect.width, height: b.height / frameRect.height };
    }
    if (imageRotateDrag && o.id === imageRotateDrag.id) return { ...o, rotation: imageRotateDrag.liveRotation };
    return o;
  });
  const selectedImageOverlayData = selectedImageOverlayId ? activeImageOverlays.find((o) => o.id === selectedImageOverlayId) : undefined;
  const stackedActiveOverlays = overlayStack(activeImageOverlays, activeOverlays);

  // An element's settings changed. A sticker sized to its words keeps its box fitted to them - same
  // height and left edge, the width its words now need - so the outline matches what's drawn.
  const assetPatch = (o: ImageOverlay, patch: Partial<OverlayAsset>): ImageOverlayContentPatch => {
    const asset = { ...o.asset!, ...patch };
    const aspect = stickerHugs(asset.kind) ? stickerAspect(asset) : null;
    if (!aspect || frameRect.width <= 0 || frameRect.height <= 0) return { asset };
    const width = Math.min(1.5, (o.height * frameRect.height * aspect) / frameRect.width);
    return Math.abs(width - o.width) > 1e-4 ? { asset, width } : { asset };
  };

  // While playing, pre-mount blur overlays in a tight lookahead window around `currentOutputTime`
  // so the 60fps rAF loop toggles their visibility with 1-frame precision instead of waiting for
  // the browser's ~4Hz `timeupdate` tick. When paused, render only blurs active at the playhead.
  const mountedBlurs = isPlaying
    ? blurOverlays.filter((o) => o.endTime >= currentOutputTime - 0.15 && o.startTime <= currentOutputTime + 0.65)
    : onScreen(blurOverlays);
  const activeBlurOverlays = mountedBlurs.map((o) => {
    if (blurDrag && o.id === blurDrag.id) return { ...o, x: blurDrag.liveX, y: blurDrag.liveY };
    if (blurResizeDrag && o.id === blurResizeDrag.id && frameRect.width > 0 && frameRect.height > 0) {
      const b = blurResizeDrag.live;
      return { ...o, x: b.x / frameRect.width, y: b.y / frameRect.height, width: b.width / frameRect.width, height: b.height / frameRect.height };
    }
    if (blurRotateDrag && o.id === blurRotateDrag.id) return { ...o, rotation: blurRotateDrag.liveRotation };
    return o;
  });
  const selectedBlurOverlayData = selectedBlurOverlayId ? activeBlurOverlays.find((o) => o.id === selectedBlurOverlayId) : undefined;


  const PANEL_HEIGHT_PX = 38;
  // Same .video-container overflow:hidden clipping the rotate handle's own comment explains -
  // a style panel anchored purely above a box (topPx - PANEL_HEIGHT_PX) silently disappears once
  // that box sits close enough to the frame's top edge. Flips to sitting just below the box's own
  // bottom edge instead once there isn't room above, rather than letting it clip. extraClearanceAbove
  // reserves additional room between the panel's bottom edge and the box's top edge - the image
  // panel passes the rotate handle's own rise + its grip radius here, since both the panel and the
  // handle used to anchor to the same spot right above the box and the panel (rendered later in DOM,
  // with an explicit z-index) was painting directly over the handle, making it unreachable/invisible
  // even though it was still there.
  const panelTopPx = (topPx: number, boxHeightPx: number, extraClearanceAbove: number = 0): number => {
    const spaceNeededAbove = PANEL_HEIGHT_PX + extraClearanceAbove;
    return topPx >= spaceNeededAbove ? topPx - PANEL_HEIGHT_PX - extraClearanceAbove : topPx + boxHeightPx + 6;
  };

  const placingAnything = isPlacingText || isPlacingImage || isPlacingBlur;

  // Right-click menu (Duplicate/Delete) for either overlay kind - rendered through a portal to
  // document.body, same reason ColorSwatchPicker's own popover does: .video-container clips with
  // overflow:hidden (see the rotate-handle/style-panel comments above), and a menu is far more
  // likely to land near an edge than either of those already-clipping-prone elements. Positioned
  // directly from the contextmenu event's own clientX/clientY rather than getBoundingClientRect()
  // on some anchor - there isn't a stable anchor element to measure here the way ColorSwatchPicker
  // has its trigger button.
  const [contextMenu, setContextMenu] = useState<{ kind: "text" | "image" | "blur"; id: string; clientX: number; clientY: number } | null>(null);
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [contextMenu]);

  const openContextMenu = (kind: "text" | "image" | "blur", id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (kind === "text") selectTextOverlayExclusive(id);
    else if (kind === "image") selectImageOverlayExclusive(id);
    else selectBlurOverlayExclusive(id);
    setContextMenu({ kind, id, clientX: e.clientX, clientY: e.clientY });
  };

  // Arrow-key nudging for the selected image overlay, 1px per press / 10px with Shift held - the
  // usual precision-positioning convention. Deliberately scoped to *image* overlays only: a
  // selected text overlay always has its own TextNoteEditor open with its textarea auto-focused
  // (selecting one *is* opening it for editing - see the "seed local editing state" effect
  // above), and that textarea already stopPropagation()s every keydown specifically so arrow keys
  // move the caret instead of leaking out to a listener like this one; there's no equivalent
  // focus-trap for images; to nudge, so this is where it's safe to add.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!selectedImageOverlayId) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      if (frameRect.width <= 0 || frameRect.height <= 0) return;
      const overlay = imageOverlays.find((o) => o.id === selectedImageOverlayId);
      if (!overlay) return;

      e.preventDefault();
      const stepPx = e.shiftKey ? 10 : 1;
      let dxPx = 0;
      let dyPx = 0;
      if (e.key === "ArrowLeft") dxPx = -stepPx;
      else if (e.key === "ArrowRight") dxPx = stepPx;
      else if (e.key === "ArrowUp") dyPx = -stepPx;
      else dyPx = stepPx;

      onUpdateImageOverlayContent(overlay.id, {
        x: clampTo(overlay.x + dxPx / frameRect.width, placeBounds.x0, placeBounds.x1),
        y: clampTo(overlay.y + dyPx / frameRect.height, placeBounds.y0, placeBounds.y1),
      });
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectedImageOverlayId, imageOverlays, frameRect, onUpdateImageOverlayContent, placeBounds]);

  // Same arrow-key nudging as the image overlay effect above (1px per press, 10px with Shift),
  // scoped to blur overlays for the same reason - no focus trap here, unlike a selected text
  // overlay's always-open, always-focused TextNoteEditor textarea.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!selectedBlurOverlayId) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
      if (frameRect.width <= 0 || frameRect.height <= 0) return;
      const overlay = blurOverlays.find((o) => o.id === selectedBlurOverlayId);
      if (!overlay) return;

      e.preventDefault();
      const stepPx = e.shiftKey ? 10 : 1;
      let dxPx = 0;
      let dyPx = 0;
      if (e.key === "ArrowLeft") dxPx = -stepPx;
      else if (e.key === "ArrowRight") dxPx = stepPx;
      else if (e.key === "ArrowUp") dyPx = -stepPx;
      else dyPx = stepPx;

      onUpdateBlurOverlayContent(overlay.id, {
        x: Math.max(0, Math.min(1, overlay.x + dxPx / frameRect.width)),
        y: Math.max(0, Math.min(1, overlay.y + dyPx / frameRect.height)),
      });
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectedBlurOverlayId, blurOverlays, frameRect, onUpdateBlurOverlayContent]);

  return (
    <>
      {/* Click-elsewhere-to-deselect: only mounted while something's actually selected (so it
          never intercepts a plain click-to-pause/play on the video otherwise), and rendered first
          so it sits behind every real overlay below in stacking order - a click that actually
          lands on an overlay hits that overlay's own element first, never reaches this one, and
          each overlay's own handler already calls onSelectOverlay/onSelectImageOverlay itself. */}
      {(selectedOverlayId || selectedImageOverlayId || selectedBlurOverlayId) && !placingAnything && (
        <div
          className="absolute inset-0"
          style={{ pointerEvents: "auto" }}
          // Video tracks (PipOverlayLayer) sit beneath this layer - a press over one goes on to it,
          // so it can still be grabbed and selected while a title is selected.
          onPointerDown={(e) => {
            const pip = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLElement && el.dataset.pipInteractive !== undefined);
            if (!pip) return;
            e.stopPropagation();
            pip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY, button: e.button, buttons: e.buttons, pointerId: e.pointerId, pointerType: e.pointerType, shiftKey: e.shiftKey }));
          }}
          onClick={() => {
            onSelectOverlay(null);
            onSelectImageOverlay(null);
            onSelectBlurOverlay(null);
          }}
        />
      )}
      {/* Blur-region boxes render first (bottom of stacking order) so text/image overlays always
          paint on top of them, matching export's own compositing order (crop+boxblur applied to
          the base video, with text/image overlays composited on top of that - see
          export_trimmed_video). backdrop-filter approximates the ffmpeg boxblur's own crop+blur
          for live preview - not pixel-identical (different blur algorithms entirely), just
          comparably strong, same "close enough for a live preview" spirit as every other overlay
          aesthetic here that has a real export-side implementation. */}
      {activeBlurOverlays.map((o) => {
        const isSelected = selectedBlurOverlayId === o.id && !isPlaying;
        const blurPx = Math.max(0, o.intensity) * frameRect.height * BLUR_PREVIEW_SCALE;
        // Same clamped-rise reasoning as the image overlay's own rotate handle just below (see
        // that block's comment) - reused here via the same rotateHandleRiseFor/roomAbovePx shape
        // rather than a second copy of the same logic.
        const roomAbovePx = o.y * frameRect.height;
        const rotateHandleRise = rotateHandleRiseFor(roomAbovePx);
        const showRotateStem = roomAbovePx >= 32;
        const radius = o.shape === "ellipse" ? "50%" : (o.cornerRadius ?? 0) * frameRect.height;
        const liveNow = getOutputTime?.() ?? currentOutputTime;
        const isLiveVisible = atEnd
          ? liveNow >= o.startTime && (liveNow < o.endTime || o.endTime >= totalOutputDuration - 1e-3)
          : liveNow >= o.startTime && liveNow < o.endTime;
        const kfState = o.keyframes?.length ? keyframeStateAt(o.keyframes, liveNow - o.startTime) : null;
        const kfTranslate = kfState
          ? `${(kfState.x - o.x) * frameRect.width}px ${(kfState.y - o.y) * frameRect.height}px`
          : undefined;
        // Only the picture gets blurred - export blurs the frame and nothing past its edge, so the
        // part of a region hanging off it (a find near the edge, padded) mustn't smear the
        // wallpaper or the black around the picture here either. Cut in the region's own box, so
        // an unrotated one only (a rotated region's edge isn't axis-aligned).
        const cut = o.rotation
          ? undefined
          : frameCut(
              kfState ? kfState.x : o.x,
              kfState ? kfState.y : o.y,
              o.width,
              o.height,
              kfState ? kfState.scale : 1,
              frameRect.width,
              frameRect.height
            );
        return (
          <div
            key={o.id}
            ref={bindBlurRef(o.id, Boolean(o.keyframes?.length))}
            onPointerDown={beginBlurDrag(o)}
            onPointerMove={handleBlurDragMove}
            onPointerUp={endBlurDrag}
            onPointerCancel={endBlurDrag}
            onContextMenu={openContextMenu("blur", o.id)}
            data-kf-overlay={o.keyframes?.length ? o.id : undefined}
            title="Drag to move"
            className={`absolute cursor-move touch-none select-none outline outline-2 transition-colors ${
              isSelected ? "outline-dashed outline-white" : "outline-transparent hover:outline-white/40"
            }`}
            style={{
              display: isLiveVisible ? undefined : "none",
              left: o.x * frameRect.width,
              top: o.y * frameRect.height,
              width: o.width * frameRect.width,
              height: o.height * frameRect.height,
              borderRadius: radius,
              translate: kfTranslate,
              scale: kfState ? String(kfState.scale) : undefined,
              willChange: o.keyframes?.length ? "translate, scale" : undefined,
              contain: "layout style",
              transform: o.rotation ? `rotate(${o.rotation}deg)` : undefined,
              pointerEvents: placingAnything ? "none" : "auto",
              touchAction: "none",
            }}
          >
            <div
              ref={bindCutRef(o.id, !o.rotation && Boolean(o.keyframes?.length))}
              className="absolute inset-0 pointer-events-none"
              data-frame-cut={o.rotation ? undefined : o.id}
              style={{ backdropFilter: `blur(${blurPx}px)`, WebkitBackdropFilter: `blur(${blurPx}px)`, borderRadius: radius, clipPath: cut }}
            />
            {isSelected && (
              <>
                <ResizeHandles
                  box={{ x: o.x * frameRect.width, y: o.y * frameRect.height, width: o.width * frameRect.width, height: o.height * frameRect.height }}
                  rotation={o.rotation ?? 0}
                  frameRect={frameRect}
                  color="sky"
                  title="Drag to resize - Shift keeps the proportions"
                  onPointerDown={(handle) => beginBlurResizeDrag(o, handle)}
                  onPointerMove={handleBlurResizeDragMove}
                  onPointerUp={endBlurResizeDrag}
                />
                {showRotateStem && (
                  <div
                    className="absolute left-1/2 -translate-x-1/2 w-px bg-sky-400/80 pointer-events-none"
                    style={{ top: -(rotateHandleRise - 8), height: rotateHandleRise - 8 }}
                  />
                )}
                <div
                  onPointerDown={beginBlurRotateDrag(o)}
                  onPointerMove={handleBlurRotateDragMove}
                  onPointerUp={endBlurRotateDrag}
                  onPointerCancel={endBlurRotateDrag}
                  title="Drag to rotate"
                  className="absolute left-1/2 -translate-x-1/2 w-8 h-8 flex items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none"
                  style={{ top: -rotateHandleRise - 9 }}
                >
                  <div className="w-3.5 h-3.5 rounded-full bg-sky-400 hover:bg-sky-300 ring-2 ring-white/80 pointer-events-none" />
                </div>
              </>
            )}
          </div>
        );
      })}
      {/* Pictures and text in one pile, bottom first (overlayStack) - the order export composites
          them in, so Bring to front / Send to back move a title past a picture and back. The
          title being edited keeps its place in the pile too. */}
      {stackedActiveOverlays.map((s) => {
        if (s.kind === "text") {
          if (s.o.id === editingSession?.id && editingOverlayData) {
            // VideoPlayer's overlay wrapper is `pointer-events: none` by default (so clicks reach the
            // video when there's nothing to interact with), and it's inherited - this opts the
            // editor back in.
            return (
              <div key={`editing-${s.o.id}`} style={{ pointerEvents: "auto" }}>
                <VideoTextEditor
                  ref={textEditorRef}
                  key={editingSession.id}
                  keyframedId={editingOverlayData.keyframes?.length ? editingOverlayData.id : undefined}
                  left={editingSession.x * frameRect.width}
                  top={editingSession.y * frameRect.height}
                  width={editingSession.width * frameRect.width}
                  fontSize={editingSession.fontSize * frameRect.height}
                  paddingPx={editingSession.padding * frameRect.height}
                  paddingXPx={(editingSession.paddingX ?? editingSession.padding) * frameRect.height}
                  strokeColor={editingOverlayData.strokeColor}
                  strokeWidth={editingOverlayData.strokeWidth ? textStrokePx(editingOverlayData.strokeWidth, frameRect.height) : undefined}
                  cornerStyle={editingOverlayData.cornerStyle}
                  fontFamily={editingOverlayData.fontFamily}
                  letterSpacing={editingOverlayData.letterSpacing}
                  look={editingOverlayData}
                  frameWidth={frameRect.width}
                  frameHeight={frameRect.height}
                  initialText={liveTextRef.current}
                  initialColor={liveColorRef.current}
                  initialBackgroundColor={liveBackgroundColorRef.current}
                  initialColorRuns={liveColorRunsRef.current}
                  initialBoldRuns={liveBoldRunsRef.current}
                  initialItalicRuns={liveItalicRunsRef.current}
                  initialTextAlign={liveTextAlignRef.current}
                  onContentChange={handleNoteContentChange}
                  onFormatChange={setLiveTextFormat}
                  onCommit={commitEditingOverlay}
                  onCancel={cancelEditingOverlay}
                  onMoveEnd={handleNoteMoveEnd}
                  onResizeEnd={handleNoteResizeEnd}
                  onResizeWidthEnd={handleNoteWidthResizeEnd}
                  onNudge={(dx, dy) => {
                    // Alt+arrow keys: frame pixels on a 1080-tall frame, as the panel's nudge pad counts them.
                    if (frameRect.height <= 0) return;
                    const aspect = frameRect.width / frameRect.height;
                    setEditingOverlay((prev) => (prev ? { ...prev, x: prev.x + dx / (1080 * aspect), y: prev.y + dy / 1080 } : prev));
                  }}
                />
              </div>
            );
          }
          const o = s.o;
          const { x: paddingXPx, y: paddingPx } = textPaddingPx(o, frameRect.height);
          const heightPx = o.fontSize * frameRect.height * textLineHeight(o) + paddingPx * 2;
          // Shown in capitals (textCase) letter for letter, as the canvas and export draw it.
          const shown = o.textCase ? { ...o, text: caseText(o.text, o.textCase) } : o;
          const onCanvas = usesCanvasText(o);
          const anim = overlayAnimationStyle(o.animation, o.startTime, o.endTime, currentOutputTime, frameRect.width, frameRect.height);
          const isDraggingText = textDrag?.id === o.id && textDrag.moved;
          return (
            <div
              key={o.id}
              ref={bindKfRef(o.id, Boolean(o.keyframes?.length))}
              onPointerDown={beginTextDrag(o)}
              onPointerMove={handleTextDragMove}
              onPointerUp={endTextDrag}
              onPointerCancel={endTextDrag}
              onContextMenu={openContextMenu("text", o.id)}
              data-kf-overlay={o.keyframes?.length ? o.id : undefined}
              title="Drag to move • Tap or click to edit text"
              className={`absolute whitespace-pre-wrap break-words touch-none select-none outline outline-2 transition-colors ${
                isDraggingText
                  ? "cursor-grabbing outline-dashed outline-blue-400"
                  : "cursor-grab outline-transparent hover:outline-white/40"
              }`}
              style={{
                // The app turns font synthesis off (App.css); a title face with no italic or bold
                // file of its own then ignored the Italic/Bold buttons. Export's canvas slants and
                // thickens such a face, and so does this (the canvas inside inherits it).
                fontSynthesis: "style weight",
                mixBlendMode: cssBlendMode(o.blendMode),
                left: o.x * frameRect.width,
                top: o.y * frameRect.height,
                width: o.width * frameRect.width,
                font: `${o.fontSize * frameRect.height}px ${TEXT_FONT_FAMILY}`,
                // Drawn on canvas: the box only holds the place (and the hit area) at the text's size.
                ...(onCanvas
                  ? {
                      ...titleFontStyle(o.fontFamily),
                      fontSize: o.fontSize * frameRect.height,
                      letterSpacing: o.letterSpacing ? `${o.letterSpacing}em` : undefined,
                      color: "transparent",
                    }
                  : {}),
                lineHeight: textLineHeight(o),
                padding: `${paddingPx}px ${paddingXPx}px`,
                textAlign: o.textAlign ?? "left",
                pointerEvents: placingAnything ? "none" : "auto",
                touchAction: "none",
                // --reveal-fade: a title reveal's exit fade, set by RevealText.
                opacity: o.keyframes?.length || isTextReveal(o.animation) ? `calc(${anim.opacity} * var(--kf-opacity, 1) * var(--reveal-fade, 1))` : anim.opacity,
                // Turned about its own centre after any slide/scale, as pictures are; the canvas
                // inside draws it level (CanvasTextOverlay) and this turns both together.
                transform:
                  [
                    anim.translateXPx || anim.translateYPx ? `translate(${anim.translateXPx}px, ${anim.translateYPx}px)` : null,
                    anim.scale !== 1 || (anim.scaleX ?? 1) !== 1 ? `scale(${anim.scale * (anim.scaleX ?? 1)}, ${anim.scale})` : null,
                    o.rotation ? `rotate(${o.rotation}deg)` : null,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined,
                background: onCanvas ? "transparent" : textBoxBackgroundCss(o),
                boxShadow: onCanvas ? undefined : textBoxBorderCss(o, frameRect.height),
                borderRadius: textCornerRadiusPx(o.cornerStyle, heightPx, o.fontSize * frameRect.height),
                // -webkit-text-stroke draws centered on the glyph outline by default, which can eat
                // into thin strokes of the fill color on top of it - paint-order puts the stroke
                // fully behind the fill instead, the standard trick for a clean "outlined caption"
                // look (this is a Chromium/WebView2 app, so both properties are safe to rely on).
                WebkitTextStroke: !onCanvas && o.strokeColor && o.strokeWidth ? `${textStrokePx(o.strokeWidth, frameRect.height)}px ${o.strokeColor}` : undefined,
                paintOrder: !onCanvas && o.strokeColor && o.strokeWidth ? "stroke fill" : undefined,
                // Default text has no backgroundColor and no stroke, so a plain drop-shadow keeps
                // it legible over arbitrary (light or busy) video content instead of only working
                // on dark footage - standard caption/title styling. Skipped once a stroke is set -
                // the two together look muddy, and the stroke alone already solves legibility.
                textShadow: onCanvas || o.backgroundColor || o.boxFill || (o.strokeColor && o.strokeWidth) ? undefined : "0 1px 3px rgba(0,0,0,0.85), 0 0 6px rgba(0,0,0,0.5)",
              }}
            >
              {onCanvas ? (
                <>
                  {shown.text}
                  <CanvasTextOverlay overlay={o} frameWidth={frameRect.width} frameHeight={frameRect.height} getTime={() => (getOutputTime?.() ?? currentOutputTimeRef.current) - o.startTime} isPlaying={isPlaying} currentTime={currentOutputTime} />
                </>
              ) : isTextReveal(o.animation) ? (
                <RevealText overlay={shown} kind={o.animation} paddingPx={paddingPx} paddingXPx={paddingXPx} getTime={() => (getOutputTime?.() ?? currentOutputTimeRef.current) - o.startTime} isPlaying={isPlaying} currentTime={currentOutputTime} />
              ) : (
                renderFormattedSegments(shown.text, o.colorRuns ?? [], o.boldRuns ?? [], o.italicRuns ?? [], o.color)
              )}
            </div>
          );
        }
        const o = s.o;
        const isSelected = selectedImageOverlayId === o.id && !isPlaying;
        const radiusPx = (o.cornerRadius ?? 0) * frameRect.height;
        // .video-container (the ancestor VideoPlayer renders all of this into) clips with
        // overflow:hidden, so a handle positioned purely by a fixed negative offset (e.g. always
        // 32px above the box) silently disappears - invisible, not just visually awkward - once an
        // overlay sits close enough to the top of the frame that the offset pushes it past y=0.
        // Clamping the rise to whatever room is actually available keeps the handle grabbable
        // (even if that means it sits closer to, or slightly over, the image) instead of vanishing.
        const roomAbovePx = o.y * frameRect.height;
        const rotateHandleRise = rotateHandleRiseFor(roomAbovePx);
        const showRotateStem = roomAbovePx >= 32;
        const anim = overlayAnimationStyle(o.animation, o.startTime, o.endTime, currentOutputTime, frameRect.width, frameRect.height);
        // translate (slide animation) is listed before rotate so it applies in screen-space,
        // outside the image's own local rotation - see overlayAnimationStyle's own comment on
        // why "peek and retreat" rather than a conveyor, and CSS's own transform-composition
        // order (each function transforms the *coordinate system* for the ones after it, so
        // rotate here only ever spins the box around its own center, never around some
        // already-translated point).
        const transform =
          [
            anim.translateXPx || anim.translateYPx ? `translate(${anim.translateXPx}px, ${anim.translateYPx}px)` : null,
            anim.scale !== 1 || (anim.scaleX ?? 1) !== 1 ? `scale(${anim.scale * (anim.scaleX ?? 1)}, ${anim.scale})` : null,
            o.rotation ? `rotate(${o.rotation}deg)` : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined;
        // Border and drop shadow combine into one box-shadow rather than a real `border` - a
        // real border adds to the box's layout size unless box-sizing is pinned, and
        // box-shadow already composes multiple layers for free via commas. Both are drawn as
        // OUTER shadows (no `inset`) - box-shadow paints as part of the box's own border step,
        // which happens before its children paint, so an inset ring here would sit entirely
        // behind the <img> child below and never actually be visible (this was the "border
        // doesn't show" bug: it was rendering, just permanently hidden under the picture). An
        // outer ring instead grows 3px past the box's own edge, into space the <img> doesn't
        // reach, so nothing paints over it.
        // A shape draws its own shadow (following its outline, not this box) - see AssetCanvas.
        const boxShadow = o.asset
          ? undefined
          : [o.borderColor ? `0 0 0 ${o.borderWidth ? o.borderWidth * frameRect.height : 3}px ${o.borderColor}` : null, o.shadow ? "0 6px 16px rgba(0,0,0,0.45)" : null].filter(Boolean).join(", ") || undefined;
        const box: React.CSSProperties = { left: o.x * frameRect.width, top: o.y * frameRect.height, width: o.width * frameRect.width, height: o.height * frameRect.height };
        const safeOpacity = typeof o.opacity === "number" && Number.isFinite(o.opacity) ? Math.max(0, Math.min(1, o.opacity)) : 1;
        const opacityCss = o.keyframes?.length
          ? `calc(${safeOpacity * anim.opacity} * var(--kf-opacity, 1))`
          : safeOpacity * anim.opacity;
        const look: React.CSSProperties = {
          // --kf-opacity: keyframed fade, written every frame by the keyframe loop below.
          opacity: opacityCss,
          borderRadius: o.asset ? undefined : radiusPx,
          transform,
          boxShadow,
        };
        const visualLook: React.CSSProperties = {
          opacity: opacityCss,
          borderRadius: o.asset ? undefined : radiusPx,
          boxShadow,
        };
        const picture = (
          <>
            {o.asset ? (
              <AssetCanvas
                asset={o.asset}
                widthPx={o.width * frameRect.width}
                heightPx={o.height * frameRect.height}
                duration={o.endTime - o.startTime}
                getTime={() => (getOutputTime?.() ?? currentOutputTimeRef.current) - o.startTime}
                isPlaying={isPlaying}
                currentTime={currentOutputTime}
                flipHorizontal={o.flipHorizontal}
                flipVertical={o.flipVertical}
                shadow={o.shadow}
              />
            ) : wrapImageReveal(o, hasActiveCrop(o) ? (
              // object-fit can only ever show the *whole* picture (letterboxed or covering) - it
              // has no way to show a sub-rectangle of it, so a crop needs a different technique
              // entirely: an oversized background-image, scaled/positioned so only the cropped
              // region falls within this element, clipped by overflow:hidden on a wrapper. That
              // wrapper is its own inner div rather than the outer container above - the outer one
              // hosts the resize/rotate handles positioned *outside* the box via negative offsets
              // (e.g. -right-1.5 -bottom-1.5), and overflow:hidden there would clip those too.
              <div className="absolute inset-0 pointer-events-none" style={{ borderRadius: radiusPx, overflow: "hidden" }}>
                <div
                  className="absolute inset-0"
                  style={{
                    backgroundImage: `url(${overlaySrcUrl(o.src)})`,
                    backgroundRepeat: "no-repeat",
                    ...cropBackgroundStyle(o),
                    // Flip lives here, not the outer container - same reasoning as the uncropped
                    // <img> case below: the container also positions the handles, which should
                    // stay in their normal spots regardless of whether the picture is mirrored.
                    transform: o.flipHorizontal || o.flipVertical ? `scale(${o.flipHorizontal ? -1 : 1}, ${o.flipVertical ? -1 : 1})` : undefined,
                  }}
                />
              </div>
            ) : (
              <img
                src={overlaySrcUrl(o.src)}
                draggable={false}
                alt=""
                className="w-full h-full object-contain pointer-events-none select-none"
                style={{
                  borderRadius: radiusPx,
                  // Flip lives on the <img> itself, not the container above - the container also
                  // positions the resize/rotate handles, which should stay in their normal spots
                  // (bottom-right, top-center) regardless of whether the picture is mirrored.
                  transform: o.flipHorizontal || o.flipVertical ? `scale(${o.flipHorizontal ? -1 : 1}, ${o.flipVertical ? -1 : 1})` : undefined,
                }}
              />
            ))}
          </>
        );
        // Its mask (with the corner rounding folded in) - the same picture export draws it with
        // (layerMask.ts, drawImageOverlayPng).
        const imageMask = !o.asset ? (imageMaskEdit?.id === o.id ? imageMaskLive : null) ?? o.mask : undefined;
        // An opening mask plays (except while it's being edited - that shows it open).
        const maskedPicture = imageMask?.reveal && imageMaskEdit?.id !== o.id ? (
          <RevealMaskBox
            mask={imageMask}
            widthPx={o.width * frameRect.width}
            heightPx={o.height * frameRect.height}
            span={o.endTime - o.startTime}
            getTime={() => (getOutputTime?.() ?? currentOutputTimeRef.current) - o.startTime}
            isPlaying={isPlaying}
            currentTime={currentOutputTime}
          >
            {picture}
          </RevealMaskBox>
        ) : imageMask ? (
          <div
            className="absolute inset-0 pointer-events-none"
            style={(() => {
              const url = cachedLayerMaskAlphaUrl({ mask: imageMask }, o.width * frameRect.width, o.height * frameRect.height);
              return { maskImage: `url(${url})`, WebkitMaskImage: `url(${url})`, maskSize: "100% 100%", WebkitMaskSize: "100% 100%", maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat" };
            })()}
          >
            {picture}
          </div>
        ) : (
          picture
        );
        const handles = (
          <>
            {isSelected && (
              <>
                <ResizeHandles
                  box={{ x: o.x * frameRect.width, y: o.y * frameRect.height, width: o.width * frameRect.width, height: o.height * frameRect.height }}
                  rotation={o.rotation ?? 0}
                  frameRect={frameRect}
                  color="amber"
                  title={aspectLocked ? "Drag to resize - corners keep the proportions (Shift to stretch)" : "Drag to resize - Shift keeps the proportions"}
                  onPointerDown={(handle) => beginImageResizeDrag(o, handle)}
                  onPointerMove={handleImageResizeDragMove}
                  onPointerUp={endImageResizeDrag}
                />
                {/* Rotate handle - a short stem plus a round grip above top-center, the standard
                    affordance for "drag around the shape's own center" (distinct in both look and
                    cursor from the corner resize handle so the two are never mistaken). Position is
                    computed (rotateHandleRise/showRotateStem above), not a fixed Tailwind offset -
                    see that comment for why. */}
                {showRotateStem && (
                  <div
                    className="absolute left-1/2 -translate-x-1/2 w-px bg-amber-400/80 pointer-events-none"
                    style={{ top: -(rotateHandleRise - 8), height: rotateHandleRise - 8 }}
                  />
                )}
                <div
                  onPointerDown={beginImageRotateDrag(o)}
                  onPointerMove={handleImageRotateDragMove}
                  onPointerUp={endImageRotateDrag}
                  onPointerCancel={endImageRotateDrag}
                  title="Drag to rotate"
                  className="absolute left-1/2 -translate-x-1/2 w-8 h-8 flex items-center justify-center cursor-grab active:cursor-grabbing touch-none select-none"
                  style={{ top: -rotateHandleRise - 9 }}
                >
                  <div className="w-3.5 h-3.5 rounded-full bg-amber-400 hover:bg-amber-300 ring-2 ring-white/80 pointer-events-none" />
                </div>
              </>
            )}
          </>
        );
        const dragProps = {
          onPointerDown: beginImageDrag(o),
          onPointerMove: handleImageDragMove,
          onPointerUp: endImageDrag,
          onPointerCancel: endImageDrag,
          onContextMenu: openContextMenu("image", o.id),
          title: "Drag to move",
          className: `absolute cursor-move touch-none select-none outline outline-2 transition-colors ${isSelected ? "outline-dashed outline-white" : "outline-transparent hover:outline-white/40"}`,
        };
        const blendMode = cssBlendMode(o.blendMode);
        if (blendMode) {
          // A blend mode applies to the whole element it's set on - so the picture blends from
          // its own element, and the outline and handles sit on a plain one over it (blending
          // them too would make them vanish - white under Multiply).
          return (
            <React.Fragment key={o.id}>
              <div ref={bindKfRef(o.id, Boolean(o.keyframes?.length))} data-kf-overlay={o.keyframes?.length ? o.id : undefined} className="absolute pointer-events-none" style={{ ...box, ...look, mixBlendMode: blendMode }}>
                {maskedPicture}
              </div>
              <div {...dragProps} ref={bindKfRef(o.id, Boolean(o.keyframes?.length))} data-kf-overlay={o.keyframes?.length ? o.id : undefined} style={{ ...box, transform, pointerEvents: placingAnything ? "none" : "auto", touchAction: "none" }}>
                {handles}
              </div>
            </React.Fragment>
          );
        }
        return (
          <div key={o.id} {...dragProps} ref={bindKfRef(o.id, Boolean(o.keyframes?.length))} data-kf-overlay={o.keyframes?.length ? o.id : undefined} style={{ ...box, transform, pointerEvents: placingAnything ? "none" : "auto", touchAction: "none" }}>
            <div className="absolute inset-0 pointer-events-none" style={visualLook}>
              {maskedPicture}
            </div>
            {handles}
          </div>
        );
      })}


      {editingSession && editingOverlayData && (
        <>
          {(() => {
            // One set of props: the full panel docked in the sidebar, or the quick bar riding on the
            // box when the sidebar is closed (TextQuickBar).
            const textPanel = (
                <TextDockedPanel
                  frameAspect={frameRect.height > 0 ? frameRect.width / frameRect.height : undefined}
                  look={{ ...editingOverlayData, ...(liveTextFormat ? { color: liveTextFormat.color, backgroundColor: liveTextFormat.backgroundColor } : {}) }}
                  onApplyLook={(style) => {
                    const { color, backgroundColor, padding, ...rest } = lookPatch(style.look);
                    // Colour and box fill are the editor's (it's what gets committed), the rest the store's.
                    if (color) textEditorRef.current?.applyColor(color);
                    textEditorRef.current?.setBackground(backgroundColor);
                    setEditingOverlay((prev) => (prev ? { ...prev, padding: padding ?? legacyPaddingFraction(frameRect.height), paddingX: undefined } : prev));
                    onUpdateTextOverlayContent(editingOverlayData.id, rest);
                  }}
                  onLook={(patch) => onUpdateTextOverlayContent(editingOverlayData.id, patch)}
                  backgroundColor={liveTextFormat ? liveTextFormat.backgroundColor : editingOverlayData.backgroundColor}
                  textColor={liveTextFormat?.color}
                  textAlign={liveTextFormat?.textAlign}
                  onTextColor={(c) => textEditorRef.current?.applyColor(c)}
                  onHighlight={(c) => textEditorRef.current?.setBackground(c)}
                  onBold={() => textEditorRef.current?.toggleBold()}
                  onItalic={() => textEditorRef.current?.toggleItalic()}
                  onAlign={(a) => textEditorRef.current?.setAlign(a)}
                  strokeColor={editingOverlayData.strokeColor}
                  strokeWidth={editingOverlayData.strokeWidth}
                  cornerStyle={editingOverlayData.cornerStyle}
                  animation={editingOverlayData.animation}
                  fontSizePx={Math.round(editingSession.fontSize * frameRect.height)}
                  paddingPx={Math.round(editingSession.padding * frameRect.height)}
                  paddingXPx={Math.round((editingSession.paddingX ?? editingSession.padding) * frameRect.height)}
                  onFontSizePx={(px) => {
                    if (frameRect.height <= 0) return;
                    setEditingOverlay((prev) => (prev ? { ...prev, fontSize: px / frameRect.height } : prev));
                  }}
                  onPaddingPx={(edge, px) => {
                    if (frameRect.height <= 0) return;
                    // Setting top/bottom pins the sides at what they show now, so each moves on its own.
                    setEditingOverlay((prev) =>
                      prev ? (edge === "x" ? { ...prev, paddingX: px / frameRect.height } : { ...prev, padding: px / frameRect.height, paddingX: prev.paddingX ?? prev.padding }) : prev
                    );
                  }}
                  onCornerStyle={(cornerStyle) => onUpdateTextOverlayContent(editingOverlayData.id, { cornerStyle })}
                  onStroke={(patch) => onUpdateTextOverlayContent(editingOverlayData.id, patch)}
                  onAnimation={(animation) => {
                    onUpdateTextOverlayContent(editingOverlayData.id, { animation });
                    textEditorRef.current?.previewAnimation(animation);
                  }}
                  text={editingOverlayData.text}
                  reveal={editingOverlayData.reveal}
                  onReveal={(patch) => {
                    onUpdateTextOverlayContent(editingOverlayData.id, { reveal: { ...editingOverlayData.reveal, ...patch } });
                    textEditorRef.current?.previewAnimation(editingOverlayData.animation);
                  }}
                  x={editingSession.x}
                  y={editingSession.y}
                  width={editingSession.width}
                  height={editingOverlayData.height}
                  startTime={editingOverlayData.startTime}
                  endTime={editingOverlayData.endTime}
                  playhead={currentOutputTime}
                  onPlace={(x, y) => setEditingOverlay((prev) => (prev ? { ...prev, x, y } : prev))}
                  keyframes={editingOverlayData.keyframes}
                  onKeyframes={(keyframes) => onUpdateTextOverlayContent(editingOverlayData.id, { keyframes, ...(keyframes ? {} : { track: undefined }) })}
                  blendMode={editingOverlayData.blendMode}
                  onBlendMode={(blendMode) => onUpdateTextOverlayContent(editingOverlayData.id, { blendMode })}
                  track={editingOverlayData.track}
                  onTrackMotion={onTrackMotion ? () => onTrackMotion("text", editingOverlayData.id) : undefined}
                  onSetTime={onSetOverlayTime ? (edge, time) => onSetOverlayTime("text", editingOverlayData.id, edge, time) : undefined}
                  onDuplicate={() => onDuplicateTextOverlay(editingOverlayData.id)}
                  onFront={() => onBringTextOverlayToFront(editingOverlayData.id)}
                  onBack={() => onSendTextOverlayToBack(editingOverlayData.id)}
                  onDelete={() => {
                    const id = editingOverlayData.id;
                    cancelEditingOverlay();
                    onDeleteTextOverlay(id);
                  }}
                />
            );
            return (
              <OverlaySettingsPanel title="Text" icon={<IoText size={14} />} onClose={commitEditingOverlay} docked={textPanel} studioHost={editorCtx?.textPanelHost} bare>
                <TextQuickBar
                  {...(textPanel.props as TextDockedPanelProps)}
                  boxLeftPx={editingSession.x * frameRect.width}
                  boxTopPx={editingSession.y * frameRect.height}
                  boxWidthPx={editingSession.width * frameRect.width}
                  boxHeightPx={editingOverlayData.height * frameRect.height}
                  frameWidthPx={frameRect.width}
                  frameHeightPx={frameRect.height}
                  onOpenSettings={openToolPanel ?? undefined}
                />
              </OverlaySettingsPanel>
            );
          })()}
        </>
      )}

      {selectedImageOverlayData && imageMaskEdit?.id === selectedImageOverlayData.id && (selectedImageOverlayData.mask || imageMaskEdit.drawing) && (
        <div style={{ pointerEvents: "auto" }}>
          <MaskEditor
            box={{
              left: selectedImageOverlayData.x * frameRect.width,
              top: selectedImageOverlayData.y * frameRect.height,
              width: selectedImageOverlayData.width * frameRect.width,
              height: selectedImageOverlayData.height * frameRect.height,
            }}
            rotation={selectedImageOverlayData.rotation ?? 0}
            mask={selectedImageOverlayData.mask ?? { ...DEFAULT_MASK, x: 0, y: 0, width: 1, height: 1 }}
            drawing={imageMaskEdit.drawing}
            zIndex={22}
            onLive={setImageMaskLive}
            onCommit={(mask) => onUpdateImageOverlayContent(selectedImageOverlayData.id, { mask })}
            onDrawn={() => setImageMaskEdit({ id: selectedImageOverlayData.id, drawing: false })}
          />
        </div>
      )}

      {selectedImageOverlayData && (
        <OverlaySettingsPanel
          title={selectedImageOverlayData.asset ? assetEntry(selectedImageOverlayData.asset.kind).label : "Image"}
          icon={selectedImageOverlayData.asset ? <IoShapesOutline size={14} /> : <IoImageOutline size={14} />}
          onClose={() => onSelectImageOverlay(null)}
          docked={(() => {
            const o = selectedImageOverlayData;
            const radiusFor = (corner: "square" | "rounded" | "round") =>
              corner === "square"
                ? 0
                : corner === "rounded"
                  ? frameRect.height > 0
                    ? IMAGE_ROUNDED_CORNER_PX / frameRect.height
                    : 0
                  : frameRect.height > 0
                    ? Math.min(o.width * frameRect.width, o.height * frameRect.height) / 2 / frameRect.height
                    : 0;
            const corner = (["square", "rounded", "round"] as const).find((c) => Math.abs((o.cornerRadius ?? 0) - radiusFor(c)) < 0.001) ?? null;
            return (
              <ImageDockedPanel
                frameAspect={frameRect.height > 0 ? frameRect.width / frameRect.height : undefined}
                opacity={o.opacity}
                corner={corner}
                borderColor={o.borderColor}
                shadow={!!o.shadow}
                rotation={o.rotation ?? 0}
                flipHorizontal={!!o.flipHorizontal}
                flipVertical={!!o.flipVertical}
                animation={o.animation}
                onOpacity={(opacity) => onUpdateImageOverlayContent(o.id, { opacity })}
                onCorner={(c) => onUpdateImageOverlayContent(o.id, { cornerRadius: radiusFor(c) })}
                onBorderColor={(borderColor) => onUpdateImageOverlayContent(o.id, { borderColor })}
                onShadow={(shadow) => onUpdateImageOverlayContent(o.id, { shadow })}
                onRotation={(deg) => onUpdateImageOverlayContent(o.id, { rotation: ((deg % 360) + 360) % 360 })}
                onScale={(width) => {
                  // Keeps the picture's proportions and its centre where it is.
                  const ratio = o.width > 0 ? o.height / o.width : 1;
                  const height = width * ratio;
                  onUpdateImageOverlayContent(o.id, {
                    width,
                    height,
                    x: Math.max(0, o.x + (o.width - width) / 2),
                    y: Math.max(0, o.y + (o.height - height) / 2),
                  });
                }}
                onFlipHorizontal={() => onUpdateImageOverlayContent(o.id, { flipHorizontal: !o.flipHorizontal })}
                onFlipVertical={() => onUpdateImageOverlayContent(o.id, { flipVertical: !o.flipVertical })}
                onAnimation={(animation) => onUpdateImageOverlayContent(o.id, { animation })}
                onReplace={() => void handleReplaceImage(o.id)}
                onCrop={() => setCroppingOverlayId(o.id)}
                asset={o.asset}
                onAsset={(patch) => onUpdateImageOverlayContent(o.id, assetPatch(o, patch))}
                reveal={o.reveal}
                onReveal={(reveal) => onUpdateImageOverlayContent(o.id, { reveal })}
                mask={o.mask}
                maskEditing={imageMaskEdit?.id === o.id}
                onMaskShape={(shape) => {
                  if (shape === null) {
                    onUpdateImageOverlayContent(o.id, { mask: undefined });
                    setImageMaskEdit(null);
                  } else if (shape === "path") {
                    setImageMaskEdit({ id: o.id, drawing: true });
                  } else {
                    onUpdateImageOverlayContent(o.id, { mask: { ...(o.mask ?? DEFAULT_MASK), shape, points: undefined } });
                    setImageMaskEdit({ id: o.id, drawing: false });
                  }
                }}
                onMask={(mask) => onUpdateImageOverlayContent(o.id, { mask })}
                onToggleMaskEdit={() => setImageMaskEdit((m) => (m?.id === o.id ? null : { id: o.id, drawing: false }))}
                x={o.x}
                y={o.y}
                width={o.width}
                height={o.height}
                startTime={o.startTime}
                endTime={o.endTime}
                playhead={currentOutputTime}
                onPlace={(x, y) => onUpdateImageOverlayContent(o.id, { x, y })}
                keyframes={o.keyframes}
                onKeyframes={(keyframes) => onUpdateImageOverlayContent(o.id, { keyframes, ...(keyframes ? {} : { track: undefined }) })}
                blendMode={o.blendMode}
                onBlendMode={(blendMode) => onUpdateImageOverlayContent(o.id, { blendMode })}
                track={o.track}
                onTrackMotion={onTrackMotion ? () => onTrackMotion("image", o.id) : undefined}
                onSetTime={onSetOverlayTime ? (edge, time) => onSetOverlayTime("image", o.id, edge, time) : undefined}
                onDuplicate={() => onDuplicateImageOverlay(o.id)}
                onFront={() => onBringImageOverlayToFront(o.id)}
                onBack={() => onSendImageOverlayToBack(o.id)}
                onDelete={() => {
                  onDeleteImageOverlay(o.id);
                  onSelectImageOverlay(null);
                }}
              />
            );
          })()}
          floatingStyle={{
            position: "absolute",
            left: selectedImageOverlayData.x * frameRect.width,
            top: panelTopPx(
              selectedImageOverlayData.y * frameRect.height,
              selectedImageOverlayData.height * frameRect.height,
              Math.max(0, rotateHandleRiseFor(selectedImageOverlayData.y * frameRect.height)) + 16
            ),
            pointerEvents: "auto",
            zIndex: 21,
          }}
        >
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={selectedImageOverlayData.opacity}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onUpdateImageOverlayContent(selectedImageOverlayData.id, { opacity: parseFloat(e.target.value) })}
            title="Opacity"
            className="w-16 accent-amber-400"
          />
          <div className="w-px h-4 bg-white/15" />
          {selectedImageOverlayData.asset && (
            <AssetFloatingControls
              asset={selectedImageOverlayData.asset}
              onAsset={(patch) => onUpdateImageOverlayContent(selectedImageOverlayData.id, assetPatch(selectedImageOverlayData, patch))}
            />
          )}
          {!selectedImageOverlayData.asset && (["square", "rounded", "round"] as const).map((corner) => {
            const radiusFraction =
              corner === "square"
                ? 0
                : corner === "rounded"
                ? frameRect.height > 0
                  ? IMAGE_ROUNDED_CORNER_PX / frameRect.height
                  : 0
                : Math.min(selectedImageOverlayData.width * frameRect.width, selectedImageOverlayData.height * frameRect.height) / 2 / frameRect.height;
            const isActive = Math.abs((selectedImageOverlayData.cornerRadius ?? 0) - radiusFraction) < 0.001;
            return (
              <button
                key={corner}
                type="button"
                title={corner === "square" ? "Square corners" : corner === "rounded" ? "Rounded corners" : "Round"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onUpdateImageOverlayContent(selectedImageOverlayData.id, { cornerRadius: radiusFraction })}
                className={`w-5 h-5 flex items-center justify-center rounded transition-colors ${isActive ? "bg-blue-500/20 ring-1 ring-blue-400" : "hover:bg-white/10"}`}
              >
                <span className="block w-2.5 h-2.5 bg-white/80" style={{ borderRadius: corner === "round" ? 999 : corner === "rounded" ? 3 : 0 }} />
              </button>
            );
          })}
          {!selectedImageOverlayData.asset && (
            <>
              <div className="w-px h-4 bg-white/15" />
              <div onMouseDown={(e) => e.preventDefault()} title="Border color">
                <ColorSwatchPicker
                  color={selectedImageOverlayData.borderColor ?? "#ffffff"}
                  onChange={(c) => onUpdateImageOverlayContent(selectedImageOverlayData.id, { borderColor: c })}
                  size="sm"
                />
              </div>
              <button
                type="button"
                title={selectedImageOverlayData.borderColor ? "Remove border" : "Add border"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  onUpdateImageOverlayContent(selectedImageOverlayData.id, { borderColor: selectedImageOverlayData.borderColor ? undefined : "#ffffff" })
                }
                className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
                  selectedImageOverlayData.borderColor ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
                }`}
              >
                Border
              </button>
            </>
          )}
          <div className="w-px h-4 bg-white/15" />
          {/* Everything past this point is reached for less often than opacity/corners/border
              above - tucked behind a caret instead of growing this row every time a new image
              aesthetic ships (shadow, then rotation, then flip, then animation, ...). */}
          <ToolbarOverflowMenu>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50 w-14">Shadow</span>
              <button
                type="button"
                title="Drop shadow"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onUpdateImageOverlayContent(selectedImageOverlayData.id, { shadow: !selectedImageOverlayData.shadow })}
                className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
                  selectedImageOverlayData.shadow ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
                }`}
              >
                {selectedImageOverlayData.shadow ? "On" : "Off"}
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50 w-14">Rotation</span>
              <input
                type="number"
                min={-360}
                max={360}
                title="Rotation (degrees)"
                value={Math.round(selectedImageOverlayData.rotation ?? 0)}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const deg = parseFloat(e.target.value);
                  if (!Number.isFinite(deg)) return;
                  onUpdateImageOverlayContent(selectedImageOverlayData.id, { rotation: ((deg % 360) + 360) % 360 });
                }}
                className="w-11 h-5 px-1 rounded bg-white/10 text-[10px] text-white text-center outline-none focus:ring-1 focus:ring-blue-400"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50 w-14">Resize</span>
              {/* Governs how the corner resize handle behaves on its *next* drag - see
                  aspectLocked's own comment above for why this is a plain toggle rather than a
                  stored overlay field. */}
              <button
                type="button"
                title={aspectLocked ? "Resize freely (currently locked to aspect ratio)" : "Lock to aspect ratio (currently free)"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setAspectLocked((v) => !v)}
                className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
                  aspectLocked ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
                }`}
              >
                {aspectLocked ? "Locked" : "Free"}
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50 w-14">Flip</span>
              <button
                type="button"
                title="Flip horizontal"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onUpdateImageOverlayContent(selectedImageOverlayData.id, { flipHorizontal: !selectedImageOverlayData.flipHorizontal })}
                className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
                  selectedImageOverlayData.flipHorizontal ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
                }`}
              >
                Flip H
              </button>
              <button
                type="button"
                title="Flip vertical"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onUpdateImageOverlayContent(selectedImageOverlayData.id, { flipVertical: !selectedImageOverlayData.flipVertical })}
                className={`px-1.5 h-5 flex items-center rounded text-[10px] transition-colors ${
                  selectedImageOverlayData.flipVertical ? "text-blue-400 bg-blue-500/10" : "text-white/70 hover:text-white hover:bg-white/10"
                }`}
              >
                Flip V
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50 w-14">Animate</span>
              <AnimationPicker
                value={selectedImageOverlayData.animation}
                onChange={(next) => onUpdateImageOverlayContent(selectedImageOverlayData.id, { animation: next })}
              />
            </div>
            {!selectedImageOverlayData.asset && (
              <>
                <button
                  type="button"
                  title="Remove solid/colored background and make it transparent"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleRemoveImageBackground(selectedImageOverlayData.id)}
                  className="w-full text-left px-1.5 h-5 flex items-center rounded text-[10px] text-teal-300 hover:text-teal-200 hover:bg-white/10 transition-colors"
                >
                  Remove Background
                </button>
                {selectedImageOverlayData.originalSrc && (
                  <button
                    type="button"
                    title="Restore the original background"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleRestoreImageBackground(selectedImageOverlayData.id)}
                    className="w-full text-left px-1.5 h-5 flex items-center rounded text-[10px] text-amber-300 hover:text-amber-200 hover:bg-white/10 transition-colors"
                  >
                    Restore Original
                  </button>
                )}
                <button
                  type="button"
                  title="Replace the picture, keeping position/size/style"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleReplaceImage(selectedImageOverlayData.id)}
                  className="w-full text-left px-1.5 h-5 flex items-center rounded text-[10px] text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                >
                  Replace
                </button>
                <button
                  type="button"
                  title="Crop to a sub-region of the picture"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setCroppingOverlayId(selectedImageOverlayData.id)}
                  className="w-full text-left px-1.5 h-5 flex items-center rounded text-[10px] text-white/70 hover:text-white hover:bg-white/10 transition-colors"
                >
                  Crop
                </button>
              </>
            )}
            <button
              type="button"
              title="Duplicate this image overlay"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onDuplicateImageOverlay(selectedImageOverlayData.id)}
              className="w-full text-left px-1.5 h-5 flex items-center rounded text-[10px] text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            >
              Duplicate
            </button>
          </ToolbarOverflowMenu>
        </OverlaySettingsPanel>
      )}

      {selectedBlurOverlayData && (
        <OverlaySettingsPanel
          title="Blur"
          icon={<MdBlurOn size={15} />}
          onClose={() => onSelectBlurOverlay(null)}
          docked={(() => {
            const o = selectedBlurOverlayData;
            const shape = o.shape ?? "rectangle";
            const preset = shape === "ellipse" ? "ellipse" : o.cornerRadius && o.cornerRadius > 0 ? "rounded" : "square";
            const maxRadiusPx = Math.min(o.width * frameRect.width, o.height * frameRect.height) / 2;
            return (
              <BlurDockedPanel
                frameAspect={frameRect.height > 0 ? frameRect.width / frameRect.height : undefined}
                intensity={o.intensity}
                shape={shape}
                preset={preset}
                cornerRadiusPx={(o.cornerRadius ?? 0) * frameRect.height}
                maxCornerRadiusPx={maxRadiusPx}
                rotation={o.rotation ?? 0}
                onIntensity={(intensity) => onUpdateBlurOverlayContent(o.id, { intensity })}
                onPreset={(next) =>
                  onUpdateBlurOverlayContent(
                    o.id,
                    next === "ellipse"
                      ? { shape: "ellipse", cornerRadius: undefined }
                      : next === "rounded"
                        ? { shape: "rectangle", cornerRadius: frameRect.height > 0 ? IMAGE_ROUNDED_CORNER_PX / frameRect.height : 0 }
                        : { shape: "rectangle", cornerRadius: 0 }
                  )
                }
                onCornerRadiusPx={(px) => frameRect.height > 0 && onUpdateBlurOverlayContent(o.id, { cornerRadius: px / frameRect.height })}
                onRotation={(rotation) => onUpdateBlurOverlayContent(o.id, { rotation })}
                onGeometry={(patch) => onUpdateBlurOverlayContent(o.id, patch)}
                x={o.x}
                y={o.y}
                width={o.width}
                height={o.height}
                startTime={o.startTime}
                endTime={o.endTime}
                playhead={currentOutputTime}
                onPlace={(x, y) => onUpdateBlurOverlayContent(o.id, { x, y })}
                keyframes={o.keyframes}
                onKeyframes={(keyframes) => onUpdateBlurOverlayContent(o.id, { keyframes, ...(keyframes ? {} : { track: undefined }) })}
                track={o.track}
                onTrackMotion={onTrackMotion ? () => onTrackMotion("blur", o.id) : undefined}
                onSetTime={onSetOverlayTime ? (edge, time) => onSetOverlayTime("blur", o.id, edge, time) : undefined}
                onDuplicate={() => onDuplicateBlurOverlay(o.id)}
                onDelete={() => {
                  onDeleteBlurOverlay(o.id);
                  onSelectBlurOverlay(null);
                }}
              />
            );
          })()}
          floatingStyle={{
            position: "absolute",
            left: selectedBlurOverlayData.x * frameRect.width,
            // Extra clearance matches the image overlay panel's own call just below - without it,
            // the panel (opaque background, rendered after the rotate handle in DOM with its own
            // z-index) paints directly over the handle whenever the box sits close enough to the
            // frame's top edge that both anchor to roughly the same spot, making the handle
            // invisible/unclickable even though it's still there (same bug that call's own comment
            // already documents for images).
            top: panelTopPx(
              selectedBlurOverlayData.y * frameRect.height,
              selectedBlurOverlayData.height * frameRect.height,
              Math.max(0, rotateHandleRiseFor(selectedBlurOverlayData.y * frameRect.height)) + 16
            ),
            pointerEvents: "auto",
            zIndex: 21,
          }}
        >
          <span className="text-[10px] text-white/50">Blur</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={selectedBlurOverlayData.intensity}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onUpdateBlurOverlayContent(selectedBlurOverlayData.id, { intensity: parseFloat(e.target.value) })}
            title="Blur intensity"
            className="w-16 accent-sky-400"
          />
          <div className="w-px h-4 bg-white/15" />
          {/* Three discrete presets, same square/rounded/round picker convention the image
              overlay panel already uses just below (IMAGE_ROUNDED_CORNER_PX) rather than a
              separate shape toggle plus a continuous radius slider - one less control, and a
              rounded rect vs. a full ellipse read as distinct shapes at a glance the same way
              they do there. */}
          {(["square", "rounded", "ellipse"] as const).map((preset) => {
            const patch: { shape: BlurShape; cornerRadius?: number } =
              preset === "ellipse"
                ? { shape: "ellipse", cornerRadius: undefined }
                : preset === "rounded"
                ? { shape: "rectangle", cornerRadius: frameRect.height > 0 ? IMAGE_ROUNDED_CORNER_PX / frameRect.height : 0 }
                : { shape: "rectangle", cornerRadius: 0 };
            const isActive =
              preset === "ellipse"
                ? selectedBlurOverlayData.shape === "ellipse"
                : (selectedBlurOverlayData.shape ?? "rectangle") === "rectangle" &&
                  (preset === "rounded") === !!(selectedBlurOverlayData.cornerRadius && selectedBlurOverlayData.cornerRadius > 0);
            return (
              <button
                key={preset}
                type="button"
                title={preset === "square" ? "Rectangle" : preset === "rounded" ? "Rounded rectangle" : "Ellipse"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onUpdateBlurOverlayContent(selectedBlurOverlayData.id, patch)}
                className={`w-5 h-5 flex items-center justify-center rounded transition-colors ${
                  isActive ? "bg-blue-500/20 ring-1 ring-blue-400" : "hover:bg-white/10"
                }`}
              >
                <span
                  className="block w-2.5 h-2.5 bg-white/80"
                  style={{ borderRadius: preset === "ellipse" ? "50%" : preset === "rounded" ? 3 : 0 }}
                />
              </button>
            );
          })}
          <div className="w-px h-4 bg-white/15" />
          <button
            type="button"
            title="Duplicate this blur region"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onDuplicateBlurOverlay(selectedBlurOverlayData.id)}
            className="px-1.5 h-5 flex items-center rounded text-[10px] text-white/70 hover:text-white hover:bg-white/10 transition-colors"
          >
            Duplicate
          </button>
          <button
            type="button"
            title="Delete this blur region"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onDeleteBlurOverlay(selectedBlurOverlayData.id);
              onSelectBlurOverlay(null);
            }}
            className="px-1.5 h-5 flex items-center rounded text-[10px] text-red-400 hover:bg-white/10 transition-colors"
          >
            Delete
          </button>
        </OverlaySettingsPanel>
      )}

      {isPlacingText && (
        <div
          className="absolute inset-0 cursor-text pointer-events-auto outline outline-2 outline-dashed outline-blue-400/70 -outline-offset-2 flex items-start justify-center"
          onClick={handlePlaceText}
        >
          <span className="mt-2 px-2 py-0.5 rounded bg-blue-500/90 text-white text-xs pointer-events-none">
            Click anywhere on the video to place text
          </span>
        </div>
      )}

      {isPlacingBlur && (
        <div
          className="absolute inset-0 cursor-crosshair pointer-events-auto outline outline-2 outline-dashed outline-sky-400/70 -outline-offset-2 flex items-start justify-center"
          onClick={handlePlaceBlur}
        >
          <span className="mt-2 px-2 py-0.5 rounded bg-sky-500/90 text-white text-xs pointer-events-none">
            Click anywhere on the video to place a blur region
          </span>
        </div>
      )}

      {contextMenu &&
        createPortal(
          <div
            // Stops the document-level pointerdown listener above from closing the menu on the
            // same press that's opening it, and from closing it via a click on its own items
            // before their onClick has a chance to run (pointerdown fires before click).
            onPointerDown={(e) => e.stopPropagation()}
            style={{ position: "fixed", left: contextMenu.clientX, top: contextMenu.clientY, zIndex: 9999 }}
            className="w-36 py-1 rounded-lg bg-neutral-900/95 backdrop-blur-md shadow-lg ring-1 ring-white/10 text-sm text-white/90"
          >
            <button
              type="button"
              className="w-full text-left px-3 py-1.5 hover:bg-white/10 transition-colors"
              onClick={() => {
                if (contextMenu.kind === "text") onDuplicateTextOverlay(contextMenu.id);
                else if (contextMenu.kind === "image") onDuplicateImageOverlay(contextMenu.id);
                else onDuplicateBlurOverlay(contextMenu.id);
                setContextMenu(null);
              }}
            >
              Duplicate
            </button>
            {contextMenu.kind === "image" && (() => {
              const targetImg = imageOverlays.find((o) => o.id === contextMenu.id);
              return (
                <>
                  {!targetImg?.asset && (
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 hover:bg-teal-500/20 text-teal-200 transition-colors"
                      onClick={() => {
                        const id = contextMenu.id;
                        setContextMenu(null);
                        void handleRemoveImageBackground(id);
                      }}
                    >
                      Remove Background
                    </button>
                  )}
                  {targetImg?.originalSrc && (
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 hover:bg-white/10 text-amber-300 transition-colors"
                      onClick={() => {
                        const id = contextMenu.id;
                        setContextMenu(null);
                        handleRestoreImageBackground(id);
                      }}
                    >
                      Restore Original
                    </button>
                  )}
                  <button
                    type="button"
                    className="w-full text-left px-3 py-1.5 hover:bg-white/10 transition-colors"
                    onClick={() => {
                      const id = contextMenu.id;
                      setContextMenu(null);
                      void handleReplaceImage(id);
                    }}
                  >
                    Replace…
                  </button>
                </>
              );
            })()}
            {/* No z-order for a blur region (see BlurOverlay's own doc comment) - nothing for it
                to stack against except the video itself, which is always behind by construction. */}
            {contextMenu.kind !== "blur" && (
              <>
                <button
                  type="button"
                  className="w-full text-left px-3 py-1.5 hover:bg-white/10 transition-colors"
                  onClick={() => {
                    if (contextMenu.kind === "text") onBringTextOverlayToFront(contextMenu.id);
                    else onBringImageOverlayToFront(contextMenu.id);
                    setContextMenu(null);
                  }}
                >
                  Bring to Front
                </button>
                <button
                  type="button"
                  className="w-full text-left px-3 py-1.5 hover:bg-white/10 transition-colors"
                  onClick={() => {
                    if (contextMenu.kind === "text") onSendTextOverlayToBack(contextMenu.id);
                    else onSendImageOverlayToBack(contextMenu.id);
                    setContextMenu(null);
                  }}
                >
                  Send to Back
                </button>
              </>
            )}
            <button
              type="button"
              className="w-full text-left px-3 py-1.5 hover:bg-white/10 text-red-400 transition-colors"
              onClick={() => {
                if (contextMenu.kind === "text") {
                  onDeleteTextOverlay(contextMenu.id);
                  onSelectOverlay(null);
                } else if (contextMenu.kind === "image") {
                  onDeleteImageOverlay(contextMenu.id);
                  onSelectImageOverlay(null);
                } else {
                  onDeleteBlurOverlay(contextMenu.id);
                  onSelectBlurOverlay(null);
                }
                setContextMenu(null);
              }}
            >
              {contextMenu.kind === "blur" ? "Remove this blur track" : "Delete"}
            </button>
            {contextMenu.kind === "blur" && onClearAllBlurOverlays && blurOverlays.length > 1 && (
              <button
                type="button"
                className="w-full text-left px-3 py-1.5 hover:bg-red-500/20 text-red-400 font-medium transition-colors"
                onClick={() => {
                  onClearAllBlurOverlays();
                  onSelectBlurOverlay(null);
                  setContextMenu(null);
                }}
              >
                Clear all blurs ({blurOverlays.length})
              </button>
            )}
          </div>,
          document.body
        )}

      {croppingOverlayId &&
        (() => {
          const overlay = imageOverlays.find((o) => o.id === croppingOverlayId);
          if (!overlay) return null;
          return (
            <ImageOverlayCropPanel
              overlay={overlay}
              onCancel={() => setCroppingOverlayId(null)}
              onApply={(crop) => {
                onUpdateImageOverlayContent(overlay.id, crop);
                setCroppingOverlayId(null);
              }}
            />
          );
        })()}
    </>
  );
};

export default VideoOverlayLayer;
