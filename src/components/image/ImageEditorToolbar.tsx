// components/image/ImageEditorToolbar.tsx
//
// The image editor's tools panel - a collapsible right-side panel (mounted only while
// ImageEditor's isToolsPanelOpen is true; see ImageEditor.tsx and the sidebar's tools button in
// Dashboard.tsx that toggles it) holding every control that actually edits the image: the
// pen/shapes/blur tool set, crop/rotate/flip, insert image, color/width/font for whatever's armed
// or selected, brightness/contrast/saturation, and undo/redo/delete. Zoom and "Save a copy" live
// in ImageEditor's own persistent header instead - viewing and saving shouldn't depend on this
// panel being open.
import React, { useEffect, useRef, useState } from "react";
import {
  IoArrowUndo,
  IoArrowRedo,
  IoCheckmarkCircle,
  IoCloudUploadOutline,
  IoAlertCircleOutline,
  IoAdd,
  IoRemove,
  IoPencil,
  IoText,
  IoSquareOutline,
  IoEllipseOutline,
  IoCropOutline,
  IoTrashOutline,
  IoCopyOutline,
  IoCheckmark,
  IoCloseOutline,
  IoImageOutline,
  IoClose,
  IoLockClosed,
  IoLockOpenOutline,
  IoSparklesOutline,
  IoSunnyOutline,
  IoEyeOutline,
  IoBrushOutline,
} from "react-icons/io5";
import { AiOutlineSmallDash } from "react-icons/ai";
import { BsHighlighter, BsCursor, BsArrowUpRight, BsShadows } from "react-icons/bs";
import {
  TbArrowLeftRight,
  TbBorderRadius,
  TbChevronDown,
  TbChevronsDown,
  TbChevronsUp,
  TbChevronUp,
  TbFlipHorizontal,
  TbFlipVertical,
  TbRotate,
  TbRotateClockwise,
  TbScissors,
} from "react-icons/tb";
import { MdBlurOn, MdFormatBold, MdFormatColorFill, MdLooksOne } from "react-icons/md";
import { ImageAdjustments, ImageEditTool, NEUTRAL_ADJUSTMENTS } from "../../utils/imageEditTypes";
import ColorSwatchPicker from "../pdf/ColorSwatchPicker";

export const IconButton: React.FC<{
  title: string;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
  children: React.ReactNode;
}> = ({ title, onClick, disabled, active, children }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    disabled={disabled}
    className={`flex items-center justify-center w-8 h-8 rounded-full transition-colors duration-150 ${
      active
        ? "bg-white dark:bg-neutral-700 text-blue-600 dark:text-blue-400 shadow-sm"
        : "text-neutral-500 dark:text-neutral-400 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] hover:text-neutral-800 dark:hover:text-neutral-100"
    } disabled:opacity-30 disabled:hover:bg-transparent disabled:pointer-events-none`}
  >
    {children}
  </button>
);

export const SaveStatus: React.FC<{ isSaving: boolean; saveError: string | null }> = ({ isSaving, saveError }) => {
  if (saveError) {
    return (
      <div className="flex items-center gap-1.5 text-red-500 text-xs font-medium" title={saveError}>
        <IoAlertCircleOutline size={15} />
        <span className="hidden sm:inline">Save failed</span>
      </div>
    );
  }
  if (isSaving) {
    return (
      <div className="flex items-center gap-1.5 text-neutral-400 dark:text-neutral-500 text-xs font-medium">
        <IoCloudUploadOutline size={15} className="animate-pulse" />
        <span className="hidden sm:inline">Saving…</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5 text-emerald-500/80 text-xs font-medium">
      <IoCheckmarkCircle size={15} />
      <span className="hidden sm:inline">Saved</span>
    </div>
  );
};

// The percentage readout doubles as a text field - click/tap it to type an exact value instead of
// nudging with +/-. Edits are staged in local text state (not committed straight to `zoom`) so
// mid-edit strings ("", "1", "15") aren't immediately clamped/reformatted out from under the
// user's cursor; the real zoom only updates on blur/Enter. isEditingRef (not React state) tracks
// whether an edit is in progress, so the sync-from-prop effect below can tell "zoom changed
// elsewhere, update the field" apart from "zoom changed because *this* field's own edit just
// committed" without the state update itself retriggering the effect.
const ZoomPercentInput: React.FC<{
  zoom: number;
  onZoomChange: (zoom: number) => void;
  minZoom: number;
  maxZoom: number;
}> = ({ zoom, onZoomChange, minZoom, maxZoom }) => {
  const [text, setText] = useState<string>(String(Math.round(zoom * 100)));
  const isEditingRef = useRef(false);

  useEffect(() => {
    if (!isEditingRef.current) setText(String(Math.round(zoom * 100)));
  }, [zoom]);

  const commit = (): void => {
    isEditingRef.current = false;
    const parsed = parseInt(text, 10);
    const clampedPercent = Number.isNaN(parsed) ? Math.round(zoom * 100) : Math.max(Math.round(minZoom * 100), Math.min(Math.round(maxZoom * 100), parsed));
    setText(String(clampedPercent));
    if (clampedPercent !== Math.round(zoom * 100)) onZoomChange(clampedPercent / 100);
  };

  return (
    <span className="flex items-center gap-px w-11 justify-center">
      <input
        type="text"
        inputMode="numeric"
        title="Zoom - type a value"
        value={text}
        onFocus={(e) => {
          isEditingRef.current = true;
          e.currentTarget.select();
        }}
        onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === "Escape") {
            isEditingRef.current = false;
            setText(String(Math.round(zoom * 100)));
            e.currentTarget.blur();
          }
        }}
        className="w-7 bg-transparent text-xs font-medium text-neutral-600 dark:text-neutral-300 tabular-nums text-right focus:outline-none"
      />
      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300">%</span>
    </span>
  );
};

export const ZoomControl: React.FC<{
  zoom: number;
  onZoomChange: (zoom: number) => void;
  minZoom: number;
  maxZoom: number;
}> = ({ zoom, onZoomChange, minZoom, maxZoom }) => (
  <div className="flex items-center gap-1 rounded-full bg-black/[0.045] dark:bg-white/[0.06] pl-1 pr-2 py-0.5">
    <IconButton title="Zoom out (Ctrl+-)" disabled={zoom <= minZoom} onClick={() => onZoomChange(Math.max(minZoom, Math.round((zoom - 0.25) * 100) / 100))}>
      <IoRemove size={16} />
    </IconButton>
    <ZoomPercentInput zoom={zoom} onZoomChange={onZoomChange} minZoom={minZoom} maxZoom={maxZoom} />
    <IconButton title="Zoom in (Ctrl+=)" disabled={zoom >= maxZoom} onClick={() => onZoomChange(Math.min(maxZoom, Math.round((zoom + 0.25) * 100) / 100))}>
      <IoAdd size={16} />
    </IconButton>
  </div>
);

// A labeled group within the panel - just a consistent heading + spacing wrapper, not a visual
// box, so sections read as one continuous scroll rather than a stack of separate cards.
const Section: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-col gap-1.5">
    <div className="px-0.5 text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">{label}</div>
    {children}
  </div>
);

const OPTICAL_ADJUSTMENT_FIELDS: {
  key: "dehaze" | "highlights" | "shadows" | "clarity" | "sharpen" | "warmth";
  label: string;
  min: number;
  max: number;
  unit?: string;
}[] = [
  { key: "dehaze", label: "Dehaze", min: 0, max: 100, unit: "%" },
  { key: "highlights", label: "Highlights", min: -100, max: 100 },
  { key: "shadows", label: "Shadows", min: -100, max: 100 },
  { key: "clarity", label: "Clarity", min: 0, max: 100 },
  { key: "sharpen", label: "Sharpen", min: 0, max: 100 },
  { key: "warmth", label: "Warmth", min: -100, max: 100 },
];

const ADJUSTMENT_FIELDS: { key: "brightness" | "contrast" | "saturation"; label: string }[] = [
  { key: "brightness", label: "Brightness" },
  { key: "contrast", label: "Contrast" },
  { key: "saturation", label: "Saturation" },
];

const TOOL_BUTTONS: { tool: ImageEditTool; label: string; shortcut: string; icon: React.ReactNode }[] = [
  { tool: "select", label: "Select / move", shortcut: "V", icon: <BsCursor size={15} /> },
  { tool: "pen", label: "Pen", shortcut: "P", icon: <IoPencil size={16} /> },
  { tool: "highlighter", label: "Highlighter", shortcut: "H", icon: <BsHighlighter size={15} /> },
  { tool: "arrow", label: "Arrow", shortcut: "A", icon: <BsArrowUpRight size={15} /> },
  { tool: "rect", label: "Rectangle", shortcut: "R", icon: <IoSquareOutline size={16} /> },
  { tool: "ellipse", label: "Ellipse", shortcut: "O", icon: <IoEllipseOutline size={16} /> },
  { tool: "text", label: "Text", shortcut: "T", icon: <IoText size={17} /> },
  { tool: "blur", label: "Blur (privacy)", shortcut: "B", icon: <MdBlurOn size={17} /> },
  { tool: "step", label: "Numbered step", shortcut: "N", icon: <MdLooksOne size={17} /> },
];

// A full-width row (icon + label + shortcut) rather than an icon-only square - the panel has the
// horizontal room a floating pill toolbar didn't, and spelling out what each tool does makes the
// set discoverable without hovering every icon first.
const ToolRow: React.FC<{ active: boolean; onClick: () => void; icon: React.ReactNode; label: string; shortcut: string }> = ({
  active,
  onClick,
  icon,
  label,
  shortcut,
}) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex items-center gap-2.5 w-full px-2 py-1.5 rounded-lg text-sm text-left transition-colors duration-150 ${
      active
        ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
        : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
    }`}
  >
    <span className="shrink-0 w-4 flex items-center justify-center">{icon}</span>
    <span className="flex-1 min-w-0 truncate">{label}</span>
    <span className="shrink-0 text-[10px] font-medium text-neutral-400 dark:text-neutral-500">{shortcut}</span>
  </button>
);

interface ImageEditorToolbarProps {
  tool: ImageEditTool;
  onToolChange: (tool: ImageEditTool) => void;
  color: string;
  onColorChange: (color: string) => void;
  showColor: boolean;
  strokeWidth: number;
  onStrokeWidthChange: (width: number) => void;
  showWidth: boolean;
  // The Width slider's own range - the caller (ImageEditor.tsx) swaps in a much wider one for the
  // highlighter than for pen/arrow/rect/ellipse, since a highlighter is a broad marker swipe, not
  // a fine annotation line. See its own HIGHLIGHT_MIN_WIDTH/HIGHLIGHT_MAX_WIDTH.
  widthMin: number;
  widthMax: number;
  fontSize: number;
  onFontSizeChange: (size: number) => void;
  showFontSize: boolean;
  textBold: boolean;
  onTextBoldChange: (bold: boolean) => void;
  textBackground: boolean;
  onTextBackgroundChange: (background: boolean) => void;
  textBackgroundColor: string;
  onTextBackgroundColorChange: (color: string) => void;
  shapeFilled: boolean;
  onShapeFilledChange: (filled: boolean) => void;
  showFill: boolean;
  arrowDashed: boolean;
  onArrowDashedChange: (dashed: boolean) => void;
  arrowDoubleHeaded: boolean;
  onArrowDoubleHeadedChange: (doubleHeaded: boolean) => void;
  showArrowStyle: boolean;
  blurMode: "blur" | "redact";
  onBlurModeChange: (mode: "blur" | "redact") => void;
  showBlurMode: boolean;
  blurRadius: number;
  onBlurRadiusChange: (radius: number) => void;
  imageCornerRadius: number;
  onImageCornerRadiusChange: (radius: number) => void;
  imageBorderWidth: number;
  onImageBorderWidthChange: (width: number) => void;
  imageBorderColor: string;
  onImageBorderColorChange: (color: string) => void;
  imageShadow: boolean;
  onImageShadowChange: (shadow: boolean) => void;
  // Natural (unzoomed) px - a numeric fallback for when the drag handles aren't precise enough
  // (or, at a small on-screen zoom, aren't practical to grab at all) - see onImageWidthChange's
  // own doc comment (ImageEditor.tsx) for the resize math these drive.
  imageWidth: number;
  onImageWidthChange: (width: number) => void;
  imageHeight: number;
  onImageHeightChange: (height: number) => void;
  imageAspectLocked: boolean;
  onImageAspectLockedChange: (locked: boolean) => void;
  onCropImageClick: () => void;
  showImageStyle: boolean;
  onRotateCCW: () => void;
  onRotateCW: () => void;
  onFlipH: () => void;
  onFlipV: () => void;
  onCropApply: () => void;
  onCropCancel: () => void;
  onInsertImageClick: () => void;
  adjustments: ImageAdjustments;
  onAdjustmentsChange: (adjustments: ImageAdjustments) => void;
  onAdjustmentsCommit: (adjustments: ImageAdjustments) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  hasSelection: boolean;
  onDeleteSelected: () => void;
  onDuplicateSelected: () => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
  onBringForward: () => void;
  onSendBackward: () => void;
  onClose: () => void;
  onRemoveBackground?: () => void;
  isRemovingBackground?: boolean;
  onRemovePlacedImageBackground?: () => void;
  deglareRadius: number;
  onDeglareRadiusChange: (radius: number) => void;
  deglareStrength: number;
  onDeglareStrengthChange: (strength: number) => void;
  comparingOriginal: boolean;
  onComparingOriginalChange: (comparing: boolean) => void;
  onAutoRestore: () => void;
  onSunGlarePreset: () => void;
}

// overscroll-contain keeps scroll momentum from chaining into the canvas pane (or the window
// itself) once this panel's own content is scrolled to its edge - see ImageEditor.tsx's own
// canvas-pane container and Dashboard.tsx's sidebar file list for the other two panels that need
// the same containment so all three scroll independently based on where the cursor actually is.
// pb-[var(--docker-height,...)] tracks BottomDocker's own real height (published via a
// ResizeObserver - see player.css's own comment on the same variable, and Dashboard.tsx's sidebar
// file list for the other panel that already needed this) so this panel's own last section (Edit:
// Undo/Redo/Duplicate/Delete) can always scroll clear of that fixed bottom-0 overlay instead of
// rendering underneath it, unclickable - which is exactly what was happening before this padding
// existed, since nothing here previously reserved room for a bar that isn't part of this layout's
// own flex flow at all.
const PANEL_CLASSES =
  "shrink-0 w-64 h-full flex flex-col bg-white/75 dark:bg-neutral-900/80 backdrop-blur-xl border-l border-black/[0.06] dark:border-white/[0.1] overflow-y-auto overscroll-contain pb-[var(--docker-height,64px)]";

const ImageEditorToolbar: React.FC<ImageEditorToolbarProps> = ({
  tool,
  onToolChange,
  color,
  onColorChange,
  showColor,
  strokeWidth,
  onStrokeWidthChange,
  showWidth,
  widthMin,
  widthMax,
  fontSize,
  onFontSizeChange,
  showFontSize,
  textBold,
  onTextBoldChange,
  textBackground,
  onTextBackgroundChange,
  textBackgroundColor,
  onTextBackgroundColorChange,
  shapeFilled,
  onShapeFilledChange,
  showFill,
  arrowDashed,
  onArrowDashedChange,
  arrowDoubleHeaded,
  onArrowDoubleHeadedChange,
  showArrowStyle,
  blurMode,
  onBlurModeChange,
  showBlurMode,
  blurRadius,
  onBlurRadiusChange,
  imageCornerRadius,
  onImageCornerRadiusChange,
  imageBorderWidth,
  onImageBorderWidthChange,
  imageBorderColor,
  onImageBorderColorChange,
  imageShadow,
  onImageShadowChange,
  imageWidth,
  onImageWidthChange,
  imageHeight,
  onImageHeightChange,
  imageAspectLocked,
  onImageAspectLockedChange,
  onCropImageClick,
  showImageStyle,
  onRotateCCW,
  onRotateCW,
  onFlipH,
  onFlipV,
  onCropApply,
  onCropCancel,
  onInsertImageClick,
  adjustments,
  onAdjustmentsChange,
  onAdjustmentsCommit,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hasSelection,
  onDeleteSelected,
  onDuplicateSelected,
  onBringToFront,
  onSendToBack,
  onBringForward,
  onSendBackward,
  onClose,
  onRemoveBackground,
  isRemovingBackground,
  onRemovePlacedImageBackground,
  deglareRadius,
  onDeglareRadiusChange,
  deglareStrength,
  onDeglareStrengthChange,
  comparingOriginal,
  onComparingOriginalChange,
  onAutoRestore,
  onSunGlarePreset,
}) => {
  if (tool === "crop") {
    // A focused, minimal panel while cropping - the full tool palette (shapes/adjustments/etc.)
    // isn't relevant mid-crop, and showing it alongside an Apply/Cancel decision just invites
    // clicking something else without realizing the crop is still pending.
    return (
      <div className={PANEL_CLASSES}>
        <div className="flex items-center justify-between px-3 py-2.5 border-b border-black/[0.06] dark:border-white/[0.1]">
          <span className="text-sm font-medium text-neutral-700 dark:text-neutral-200">Drag to crop</span>
          <IconButton title="Close panel" onClick={onClose}>
            <IoClose size={16} />
          </IconButton>
        </div>
        <div className="flex flex-col gap-2 p-3">
          <button
            type="button"
            onClick={onCropApply}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium bg-blue-600 text-white hover:bg-blue-700"
          >
            <IoCheckmark size={16} /> Apply crop
          </button>
          <button
            type="button"
            onClick={onCropCancel}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
          >
            <IoCloseOutline size={16} /> Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={PANEL_CLASSES}>
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-black/[0.06] dark:border-white/[0.1]">
        <span className="text-sm font-medium text-neutral-700 dark:text-neutral-200">Tools</span>
        <IconButton title="Close panel" onClick={onClose}>
          <IoClose size={16} />
        </IconButton>
      </div>

      <div className="flex flex-col gap-4 p-3">
        <Section label="Photo Restore">
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                title="Auto-analyze haze, exposure, and contrast for a crystal-clear photo"
                onClick={onAutoRestore}
                className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200 transition-colors shadow-xs"
              >
                <IoSparklesOutline size={14} />
                <span>Crystal Clear</span>
              </button>
              <button
                type="button"
                title="Apply strong optical anti-glare, highlight recovery, and clarity for backlit/sun-flare photos"
                onClick={onSunGlarePreset}
                className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium text-neutral-700 dark:text-neutral-200 bg-black/[0.04] dark:bg-white/[0.06] hover:bg-black/[0.08] dark:hover:bg-white/[0.1] border border-black/[0.08] dark:border-white/[0.1] transition-colors"
              >
                <IoSunnyOutline size={14} />
                <span>Sun Glare</span>
              </button>
            </div>

            <button
              type="button"
              title="Brush directly over light rays, lens flare, or glare streaks to remove them (Shortcut: G)"
              onClick={() => onToolChange(tool === "deglare" ? "select" : "deglare")}
              className={`flex items-center gap-2 w-full px-2.5 py-2 rounded-lg text-xs font-medium text-left transition-colors duration-150 border ${
                tool === "deglare"
                  ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                  : "bg-black/[0.03] dark:bg-white/[0.05] text-neutral-700 dark:text-neutral-200 border-black/[0.07] dark:border-white/[0.09] hover:bg-black/[0.06] dark:hover:bg-white/[0.09]"
              }`}
            >
              <IoBrushOutline size={15} className="shrink-0" />
              <span className="flex-1 min-w-0 truncate">Remove Light Ray</span>
              <span
                className={`shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                  tool === "deglare" ? "bg-white/20 text-white" : "bg-black/[0.05] dark:bg-white/[0.08] text-neutral-500 dark:text-neutral-400"
                }`}
              >
                G
              </span>
            </button>

            {tool === "deglare" && (
              <div className="flex flex-col gap-2 p-2.5 rounded-lg bg-blue-50/70 dark:bg-blue-500/10 border border-blue-500/20">
                <p className="text-[11px] leading-snug text-neutral-600 dark:text-neutral-300">
                  Paint directly along the ray of light or flare streak. Repeat lightly over bright cores if needed.
                </p>
                <label className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                  <span className="w-14 shrink-0">Brush</span>
                  <input
                    type="range"
                    min={24}
                    max={280}
                    step={4}
                    value={deglareRadius}
                    onChange={(e) => onDeglareRadiusChange(Number(e.target.value))}
                    title="Light-ray eraser brush radius"
                    className="flex-1 accent-blue-600"
                  />
                  <span className="w-9 shrink-0 text-right tabular-nums">{deglareRadius}px</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300">
                  <span className="w-14 shrink-0">Strength</span>
                  <input
                    type="range"
                    min={25}
                    max={100}
                    step={5}
                    value={Math.round(deglareStrength * 100)}
                    onChange={(e) => onDeglareStrengthChange(Number(e.target.value) / 100)}
                    title="Glare removal strength"
                    className="flex-1 accent-blue-600"
                  />
                  <span className="w-9 shrink-0 text-right tabular-nums">{Math.round(deglareStrength * 100)}%</span>
                </label>
              </div>
            )}

            <button
              type="button"
              title="Press and hold to compare with the original untouched photo"
              onPointerDown={() => onComparingOriginalChange(true)}
              onPointerUp={() => onComparingOriginalChange(false)}
              onPointerLeave={() => onComparingOriginalChange(false)}
              onPointerCancel={() => onComparingOriginalChange(false)}
              className={`flex items-center justify-center gap-1.5 w-full px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                comparingOriginal
                  ? "bg-neutral-900 text-white border-neutral-900 dark:bg-white dark:text-neutral-900"
                  : "text-neutral-600 dark:text-neutral-300 border-black/[0.07] dark:border-white/[0.09] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
              }`}
            >
              <IoEyeOutline size={14} />
              <span>{comparingOriginal ? "Showing Original" : "Hold to Compare"}</span>
            </button>
          </div>
        </Section>

        <Section label="Tools">
          <div className="flex flex-col gap-0.5">
            {TOOL_BUTTONS.map(({ tool: t, label, shortcut, icon }) => (
              <ToolRow key={t} active={tool === t} onClick={() => onToolChange(t)} icon={icon} label={label} shortcut={shortcut} />
            ))}
          </div>
        </Section>

        {/* Geometry ops - each one flattens everything drawn so far into the new base bitmap (see
            imageEditTypes.ts's GeometrySnapshot doc comment), so these live outside the
            annotation-tool list above rather than alongside pen/arrow/etc. */}
        <Section label="Transform">
          <div className="flex items-center gap-1">
            <IconButton title="Crop" onClick={() => onToolChange("crop")}>
              <IoCropOutline size={16} />
            </IconButton>
            <IconButton title="Rotate left 90°" onClick={onRotateCCW}>
              <TbRotate size={17} />
            </IconButton>
            <IconButton title="Rotate right 90°" onClick={onRotateCW}>
              <TbRotateClockwise size={17} />
            </IconButton>
            <IconButton title="Flip horizontal" onClick={onFlipH}>
              <TbFlipHorizontal size={17} />
            </IconButton>
            <IconButton title="Flip vertical" onClick={onFlipV}>
              <TbFlipVertical size={17} />
            </IconButton>
          </div>
          {onRemoveBackground && (
            <button
              type="button"
              title="Remove background - cuts people out of the photo using AI"
              disabled={isRemovingBackground}
              onClick={onRemoveBackground}
              className="mt-1 self-start flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 hover:bg-blue-100 dark:hover:bg-blue-500/20 disabled:opacity-50 disabled:pointer-events-none transition-colors duration-150"
            >
              {isRemovingBackground ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                  Removing background...
                </>
              ) : (
                <>
                  <TbScissors size={15} /> Remove background
                </>
              )}
            </button>
          )}
        </Section>

        {/* Inserting an image isn't a persistent tool the way pen/arrow/etc. are - it's a one-shot
            action (pick a file, it appears selected and ready to drag/resize/rotate), same
            reasoning and placement as AnnotationToolbar.tsx's own "Insert image" button. */}
        <Section label="Insert">
          <ToolRow active={false} onClick={onInsertImageClick} icon={<IoImageOutline size={16} />} label="Insert image" shortcut="" />
        </Section>

        {/* Shown either while a color/width-bearing tool is armed (to set what gets drawn next)
            or while an existing color/width-bearing object is selected (to edit it directly) -
            showColor/showWidth are computed by the parent, which is the one that knows about both
            the active tool and the current selection. */}
        {(showColor || showWidth || showFontSize || showFill || showArrowStyle || showBlurMode) && (
          <Section label="Style">
            <div className="flex flex-col gap-2.5">
              {showColor && <ColorSwatchPicker color={color} onChange={onColorChange} />}
              {showFill && (
                <button
                  type="button"
                  title="Filled - solid fill instead of just an outline"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onShapeFilledChange(!shapeFilled)}
                  className={`self-start flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                    shapeFilled
                      ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                      : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <MdFormatColorFill size={15} /> Filled
                </button>
              )}
              {showArrowStyle && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    title="Dashed line"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onArrowDashedChange(!arrowDashed)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                      arrowDashed
                        ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                        : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <AiOutlineSmallDash size={15} /> Dashed
                  </button>
                  <button
                    type="button"
                    title="Double-headed - an arrowhead at both ends"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onArrowDoubleHeadedChange(!arrowDoubleHeaded)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                      arrowDoubleHeaded
                        ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                        : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <TbArrowLeftRight size={15} /> Both ends
                  </button>
                </div>
              )}
              {showBlurMode && (
                <div className="flex items-center gap-1 p-0.5 self-start rounded-lg bg-black/[0.04] dark:bg-white/[0.06]">
                  <button
                    type="button"
                    title="Blur - de-emphasizes the region, not guaranteed irreversible"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onBlurModeChange("blur")}
                    className={`px-2.5 py-1 rounded-md text-xs transition-colors duration-150 ${
                      blurMode === "blur"
                        ? "bg-white dark:bg-neutral-700 text-blue-600 dark:text-blue-400 shadow-sm"
                        : "text-neutral-500 dark:text-neutral-400"
                    }`}
                  >
                    Blur
                  </button>
                  <button
                    type="button"
                    title="Redact - covers the region with an opaque box, guaranteed irreversible"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onBlurModeChange("redact")}
                    className={`px-2.5 py-1 rounded-md text-xs transition-colors duration-150 ${
                      blurMode === "redact"
                        ? "bg-white dark:bg-neutral-700 text-blue-600 dark:text-blue-400 shadow-sm"
                        : "text-neutral-500 dark:text-neutral-400"
                    }`}
                  >
                    Redact
                  </button>
                </div>
              )}
              {showBlurMode && blurMode === "blur" && (
                <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="w-12 shrink-0">Strength</span>
                  <input
                    type="range"
                    min={2}
                    max={40}
                    step={1}
                    value={blurRadius}
                    onChange={(e) => onBlurRadiusChange(Number(e.target.value))}
                    title="Blur strength"
                    className="flex-1 accent-blue-500"
                  />
                  <span className="w-7 shrink-0 text-right tabular-nums">{blurRadius}</span>
                </label>
              )}
              {showWidth && (
                <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="w-12 shrink-0">Width</span>
                  <input
                    type="range"
                    min={widthMin}
                    max={widthMax}
                    step={1}
                    value={strokeWidth}
                    onChange={(e) => onStrokeWidthChange(Number(e.target.value))}
                    title="Stroke width"
                    className="flex-1 accent-blue-500"
                  />
                  <span className="w-7 shrink-0 text-right tabular-nums">{strokeWidth}</span>
                </label>
              )}
              {showFontSize && (
                <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="w-12 shrink-0">Size</span>
                  <input
                    type="range"
                    min={12}
                    max={240}
                    step={2}
                    value={fontSize}
                    onChange={(e) => onFontSizeChange(Number(e.target.value))}
                    title="Font size"
                    className="flex-1 accent-blue-500"
                  />
                  <span className="w-8 shrink-0 text-right tabular-nums">{fontSize}</span>
                </label>
              )}
              {showFontSize && (
                <button
                  type="button"
                  title="Bold"
                  // A plain click's default action would shift focus onto this button - fine most
                  // of the time, but while the Text tool's inline editing input is open (a live
                  // text label being typed), that focus-shift blurs it, which commits/discards
                  // whatever's been typed so far and, if nothing had been typed yet, leaves the
                  // *next* keystrokes with nothing focused to receive them - they fall through to
                  // this editor's own global tool shortcuts instead (same class of bug
                  // ColorSwatchPicker.tsx already guards its own swatches against).
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onTextBoldChange(!textBold)}
                  className={`self-start flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                    textBold
                      ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                      : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                  }`}
                >
                  <MdFormatBold size={15} /> Bold
                </button>
              )}
              {/* The color swatch is always shown (not just once Background is toggled on) - it
                  was hidden behind that toggle before, and "click Background to reveal the color
                  picker" turned out not to be discoverable at all. Picking a color here works
                  regardless of the toggle state; it just has no visible effect until Background
                  is actually on. */}
              {showFontSize && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    title="Background - adds a translucent backdrop behind the text for legibility over busy photos"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onTextBackgroundChange(!textBackground)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                      textBackground
                        ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                        : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    }`}
                  >
                    <MdFormatColorFill size={15} /> Background
                  </button>
                  <span className="text-xs text-neutral-400 dark:text-neutral-500">Color</span>
                  <ColorSwatchPicker color={textBackgroundColor} onChange={onTextBackgroundColorChange} size="sm" />
                </div>
              )}
            </div>
          </Section>
        )}

        {/* Frame styling for a placed (inserted) image - only meaningful once one is actually
            selected (there's no "armed tool" state for placed-image the way there is for
            pen/text/etc., since inserting one is a one-shot action - see onInsertImageClick's own
            doc comment), but the same values also seed the *next* inserted image (ImageEditor.tsx's
            insertImageFile), so setting a border/shadow once and inserting several images in a row
            doesn't mean re-applying it each time. */}
        {showImageStyle && (
          <Section label="Image">
            <div className="flex flex-col gap-2.5">
              {/* Numeric fallback for the drag handles - useful both for an exact size and for
                  when the handles are hard to grab precisely at a small on-screen zoom. Locked to
                  the image's own aspect ratio by default, matching what dragging a corner handle
                  already does (see ImageAnnotationEditor's own doc comment on why its resize is
                  center-anchored/aspect-locked) - the lock can be turned off here for a
                  deliberate stretch, which the drag handles themselves don't support at all. */}
              <div className="flex items-center gap-1.5">
                <label className="flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                  <span>W</span>
                  <input
                    type="number"
                    min={1}
                    value={Math.round(imageWidth)}
                    onChange={(e) => onImageWidthChange(Number(e.target.value))}
                    className="w-16 px-1.5 py-1 rounded-md border border-black/10 dark:border-white/10 bg-transparent text-right tabular-nums"
                  />
                </label>
                <button
                  type="button"
                  title={imageAspectLocked ? "Aspect ratio locked - click to resize freely" : "Aspect ratio unlocked - click to lock"}
                  onClick={() => onImageAspectLockedChange(!imageAspectLocked)}
                  className={`shrink-0 flex items-center justify-center w-6 h-6 rounded-md transition-colors duration-150 ${
                    imageAspectLocked
                      ? "text-blue-600 dark:text-blue-400"
                      : "text-neutral-400 dark:text-neutral-500 hover:text-neutral-600 dark:hover:text-neutral-300"
                  }`}
                >
                  {imageAspectLocked ? <IoLockClosed size={13} /> : <IoLockOpenOutline size={13} />}
                </button>
                <label className="flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                  <span>H</span>
                  <input
                    type="number"
                    min={1}
                    value={Math.round(imageHeight)}
                    onChange={(e) => onImageHeightChange(Number(e.target.value))}
                    className="w-16 px-1.5 py-1 rounded-md border border-black/10 dark:border-white/10 bg-transparent text-right tabular-nums"
                  />
                </label>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  title="Crop this image - cuts it down to a chosen region, independent of the main board's own Crop tool"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onCropImageClick}
                  className="self-start flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors duration-150"
                >
                  <IoCropOutline size={14} /> Crop image
                </button>
                {onRemovePlacedImageBackground && (
                  <button
                    type="button"
                    title="Remove background - cuts people out of this placed image"
                    disabled={isRemovingBackground}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onRemovePlacedImageBackground}
                    className="self-start flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] disabled:opacity-50 disabled:pointer-events-none transition-colors duration-150"
                  >
                    {isRemovingBackground ? (
                      <>
                        <span className="w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        Cutting...
                      </>
                    ) : (
                      <>
                        <TbScissors size={14} /> Remove bg
                      </>
                    )}
                  </button>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <span className="w-12 shrink-0 flex items-center gap-1">
                  <TbBorderRadius size={14} /> Corners
                </span>
                <input
                  type="range"
                  min={0}
                  // Stops exactly where the image becomes a full pill/circle - the same clamp
                  // renderPlacedImage/roundedRectPath (imageEditHandlers.ts) apply at render time
                  // (min(radius, width/2, height/2)), just surfaced as the slider's own ceiling so
                  // dragging to the end always lands on "fully rounded" instead of a long dead zone
                  // past it that looks identical.
                  max={Math.max(1, Math.floor(Math.min(imageWidth, imageHeight) / 2))}
                  step={2}
                  value={imageCornerRadius}
                  onChange={(e) => onImageCornerRadiusChange(Number(e.target.value))}
                  title="Corner radius"
                  className="flex-1 accent-blue-500"
                />
                <span className="w-9 shrink-0 text-right tabular-nums">{imageCornerRadius}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <span className="w-12 shrink-0">Border</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={imageBorderWidth}
                  onChange={(e) => onImageBorderWidthChange(Number(e.target.value))}
                  title="Border width"
                  className="flex-1 accent-blue-500"
                />
                <span className="w-9 shrink-0 text-right tabular-nums">{imageBorderWidth}</span>
              </label>
              <div className="flex items-center gap-2">
                <span className="text-xs text-neutral-400 dark:text-neutral-500">Border color</span>
                <ColorSwatchPicker color={imageBorderColor} onChange={onImageBorderColorChange} size="sm" />
              </div>
              <button
                type="button"
                title="Shadow - a soft drop shadow behind the image"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onImageShadowChange(!imageShadow)}
                className={`self-start flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-150 ${
                  imageShadow
                    ? "bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400"
                    : "text-neutral-600 dark:text-neutral-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                }`}
              >
                <BsShadows size={14} /> Shadow
              </button>
            </div>
          </Section>
        )}

        {/* Live-adjusted while dragging (onAdjustmentsChange), one undo entry committed on release
            (onAdjustmentsCommit) - see useImageEditStore's commitAdjustments. */}
        <Section label="Optical Correction">
          <div className="flex flex-col gap-2">
            {OPTICAL_ADJUSTMENT_FIELDS.map(({ key, label, min, max, unit }) => {
              const val = Math.round(adjustments[key] ?? 0);
              const display = val > 0 && min < 0 ? `+${val}` : `${val}${unit ?? ""}`;
              return (
                <label key={key} className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                  <span className="w-16 shrink-0">{label}</span>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={1}
                    value={val}
                    title={`${label} (${display})`}
                    onChange={(e) => onAdjustmentsChange({ ...adjustments, [key]: Number(e.target.value) })}
                    onPointerUp={(e) => onAdjustmentsCommit({ ...adjustments, [key]: Number(e.currentTarget.value) })}
                    onKeyUp={(e) => onAdjustmentsCommit({ ...adjustments, [key]: Number(e.currentTarget.value) })}
                    className="flex-1 accent-blue-600"
                  />
                  <span className="w-9 shrink-0 text-right tabular-nums">{display}</span>
                </label>
              );
            })}
          </div>
        </Section>

        <Section label="Tone & Color">
          <div className="flex flex-col gap-2">
            {ADJUSTMENT_FIELDS.map(({ key, label }) => (
              <label key={key} className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <span className="w-16 shrink-0">{label}</span>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.01}
                  value={adjustments[key]}
                  title={`${label} (${Math.round(adjustments[key] * 100)}%)`}
                  onChange={(e) => onAdjustmentsChange({ ...adjustments, [key]: Number(e.target.value) })}
                  onPointerUp={(e) => onAdjustmentsCommit({ ...adjustments, [key]: Number(e.currentTarget.value) })}
                  onKeyUp={(e) => onAdjustmentsCommit({ ...adjustments, [key]: Number(e.currentTarget.value) })}
                  className="flex-1 accent-blue-600"
                />
                <span className="w-9 shrink-0 text-right tabular-nums">{Math.round(adjustments[key] * 100)}%</span>
              </label>
            ))}
            <button
              type="button"
              title="Reset all optical & color adjustments"
              onClick={() => onAdjustmentsCommit({ ...NEUTRAL_ADJUSTMENTS })}
              className="self-start text-xs text-neutral-400 dark:text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors"
            >
              Reset all
            </button>
          </div>
        </Section>

        {/* Layer order - up = toward the viewer/front, down = toward the back, same convention
            the chevron direction already implies elsewhere in this panel. Single chevron moves
            one step past the next object in that direction; double chevron jumps straight to the
            front/back of the whole stack. */}
        <Section label="Arrange">
          <div className="flex items-center gap-1">
            <IconButton title="Bring to front" disabled={!hasSelection} onClick={onBringToFront}>
              <TbChevronsUp size={16} />
            </IconButton>
            <IconButton title="Bring forward" disabled={!hasSelection} onClick={onBringForward}>
              <TbChevronUp size={16} />
            </IconButton>
            <IconButton title="Send backward" disabled={!hasSelection} onClick={onSendBackward}>
              <TbChevronDown size={16} />
            </IconButton>
            <IconButton title="Send to back" disabled={!hasSelection} onClick={onSendToBack}>
              <TbChevronsDown size={16} />
            </IconButton>
          </div>
        </Section>

        <Section label="Edit">
          <div className="flex items-center gap-1">
            <IconButton title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
              <IoArrowUndo size={16} />
            </IconButton>
            <IconButton title="Redo (Ctrl+Shift+Z)" disabled={!canRedo} onClick={onRedo}>
              <IoArrowRedo size={16} />
            </IconButton>
            <IconButton title="Duplicate (Ctrl+D)" disabled={!hasSelection} onClick={onDuplicateSelected}>
              <IoCopyOutline size={16} />
            </IconButton>
            <IconButton title="Delete selected (Del)" disabled={!hasSelection} onClick={onDeleteSelected}>
              <IoTrashOutline size={16} />
            </IconButton>
          </div>
        </Section>
      </div>
    </div>
  );
};

export default ImageEditorToolbar;
