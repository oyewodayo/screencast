// components/board/BoardCanvasInspector.tsx
//
// Docked Right Inspector shown in Design Studio when no canvas element is selected.
// Surfaces Backdrop modes & studio presets, Quick Social Resize, Frame Padding, and Global Brand Kit.
import React, { ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { IoColorPaletteOutline } from "react-icons/io5";
import {
  BoardBackgroundMode,
  BoardDocument,
  BoardGradientBackground,
  BoardGridBackground,
} from "../../utils/boardTypes";
import { BOARD_TEMPLATES, BoardTemplate } from "../../utils/boardTemplates";
import { boardAssetPath } from "../../utils/boardImageCache";
import { useBrandKit } from "../../hooks/useBrandKit";
import ColorInput from "../common/ColorInput";
import { templatePreviewStyle } from "./BoardHome";

interface BoardCanvasInspectorProps {
  doc: BoardDocument;
  boardId: string;
  briefcastDir: string | null;
  backgroundMode: BoardBackgroundMode;
  backgroundModeMeta: Record<BoardBackgroundMode, { label: string; icon: ReactNode }>;
  currentGrid: BoardGridBackground;
  currentGradient: BoardGradientBackground;
  isImportingBackground: boolean;
  onSetBackgroundMode: (mode: BoardBackgroundMode) => void;
  onSetBackgroundColor: (color: string | null) => void;
  onSetBackgroundGrid: (grid: BoardGridBackground) => void;
  onSetBackgroundGradient: (grad: BoardGradientBackground) => void;
  onChooseBackgroundImage: () => void;
  onRemoveBackgroundImage: () => void;
  onApplyBackdropPreset: (tpl: BoardTemplate) => void;
  onApplyCanvasSize: (w: number, h: number) => void;
  onSetPadding: (padding: number) => void;
  onApplyBrandKit: (kit: ReturnType<typeof useBrandKit>["brandKit"]) => void;
  onInsertLogo: (logoPath: string) => void;
}

const QUICK_RESIZE_PRESETS = [
  { label: "YouTube 16:9", w: 1280, h: 720 },
  { label: "Square 1:1", w: 1080, h: 1080 },
  { label: "Portrait 4:5", w: 1080, h: 1350 },
  { label: "Story 9:16", w: 1080, h: 1920 },
  { label: "X / Launch", w: 1600, h: 900 },
  { label: "LinkedIn", w: 1200, h: 627 },
];

const BoardCanvasInspector: React.FC<BoardCanvasInspectorProps> = ({
  doc,
  boardId,
  briefcastDir,
  backgroundMode,
  backgroundModeMeta,
  currentGrid,
  currentGradient,
  isImportingBackground,
  onSetBackgroundMode,
  onSetBackgroundColor,
  onSetBackgroundGrid,
  onSetBackgroundGradient,
  onChooseBackgroundImage,
  onRemoveBackgroundImage,
  onApplyBackdropPreset,
  onApplyCanvasSize,
  onSetPadding,
  onApplyBrandKit,
  onInsertLogo,
}) => {
  const { brandKit } = useBrandKit();

  return (
    <div className="w-full h-full flex flex-col overflow-hidden text-neutral-800 dark:text-neutral-200">
      <div className="shrink-0 p-3.5 border-b border-black/[0.05] dark:border-white/[0.06] flex items-center gap-2.5">
        <div className="w-9 h-9 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 flex items-center justify-center shadow-xs">
          <IoColorPaletteOutline size={17} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-neutral-900 dark:text-white truncate">Canvas Properties</p>
          <p className="text-[11px] text-neutral-400">Backdrop, size &amp; frame</p>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 flex flex-col gap-4">
        {/* Background Mode */}
        <div className="flex flex-col gap-2.5">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-400">Backdrop</span>
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-neutral-100 dark:bg-neutral-800">
            {(Object.keys(backgroundModeMeta) as BoardBackgroundMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onSetBackgroundMode(mode)}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-lg text-[10px] font-medium transition-colors ${
                  backgroundMode === mode
                    ? "bg-white dark:bg-neutral-700 text-blue-600 dark:text-blue-400 shadow-xs"
                    : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
                }`}
              >
                {backgroundModeMeta[mode].icon}
                <span>{backgroundModeMeta[mode].label}</span>
              </button>
            ))}
          </div>

          {backgroundMode === "color" && (
            <div className="flex items-center gap-2">
              <ColorInput
                value={doc.backgroundColor ?? "#f5f5f5"}
                onChange={(e) => onSetBackgroundColor(e.target.value)}
                className={`w-9 h-9 shrink-0 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer ${
                  doc.backgroundColor === null ? "opacity-30" : ""
                }`}
              />
              <button
                type="button"
                onClick={() => onSetBackgroundColor(doc.backgroundColor === null ? "#f5f5f5" : null)}
                className="flex-1 h-9 px-2.5 rounded-lg text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition-colors"
              >
                {doc.backgroundColor === null ? "Restore color" : "Transparent"}
              </button>
            </div>
          )}

          {backgroundMode === "gradient" && (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <label className="flex-1 flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                  From
                  <ColorInput
                    value={currentGradient.from}
                    onChange={(e) => onSetBackgroundGradient({ ...currentGradient, from: e.target.value })}
                    className="w-8 h-8 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer"
                  />
                </label>
                <label className="flex-1 flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                  To
                  <ColorInput
                    value={currentGradient.to}
                    onChange={(e) => onSetBackgroundGradient({ ...currentGradient, to: e.target.value })}
                    className="w-8 h-8 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer"
                  />
                </label>
              </div>
              <label className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                <span className="flex justify-between">
                  <span>Angle</span>
                  <span className="font-mono text-[11px]">{currentGradient.angleDeg}°</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={359}
                  value={currentGradient.angleDeg}
                  onChange={(e) => onSetBackgroundGradient({ ...currentGradient, angleDeg: Number(e.target.value) })}
                  className="w-full accent-blue-600"
                />
              </label>
            </div>
          )}

          {backgroundMode === "grid" && (
            <div className="flex flex-col gap-2.5">
              <label className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                Grid line
                <ColorInput
                  value={currentGrid.lineColor}
                  onChange={(e) => onSetBackgroundGrid({ ...currentGrid, lineColor: e.target.value })}
                  className="w-8 h-8 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                <span className="flex justify-between">
                  <span>Spacing</span>
                  <span className="font-mono text-[11px]">{currentGrid.spacing}px</span>
                </span>
                <input
                  type="range"
                  min={10}
                  max={160}
                  value={currentGrid.spacing}
                  onChange={(e) => onSetBackgroundGrid({ ...currentGrid, spacing: Number(e.target.value) })}
                  className="w-full accent-blue-600"
                />
              </label>
            </div>
          )}

          {backgroundMode === "image" && (
            <div className="flex flex-col gap-2">
              {doc.backgroundImage && briefcastDir && (
                <img
                  src={convertFileSrc(boardAssetPath(briefcastDir, boardId, doc.backgroundImage))}
                  alt=""
                  className="w-full h-24 object-cover rounded-xl border border-neutral-200 dark:border-neutral-700"
                />
              )}
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={onChooseBackgroundImage}
                  disabled={isImportingBackground}
                  className="flex-1 h-8 rounded-lg text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {isImportingBackground ? "Importing…" : doc.backgroundImage ? "Change image" : "Choose image"}
                </button>
                {doc.backgroundImage && (
                  <button
                    type="button"
                    onClick={onRemoveBackgroundImage}
                    className="px-2.5 h-8 rounded-lg text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Quick Studio Swatches */}
          <div className="grid grid-cols-6 gap-1.5 pt-1">
            {BOARD_TEMPLATES.slice(0, 12).map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                title={tpl.name}
                onClick={() => onApplyBackdropPreset(tpl)}
                style={templatePreviewStyle(tpl)}
                className="aspect-square rounded-lg border border-black/10 dark:border-white/15 hover:scale-105 hover:ring-2 hover:ring-blue-500 transition-all"
              />
            ))}
          </div>
        </div>

        {/* Frame Mat / Padding */}
        <div className="pt-3 border-t border-neutral-100 dark:border-white/[0.06] flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-400">Frame Padding</span>
            <span className="font-mono text-[11px]">{doc.padding ?? 0}px</span>
          </div>
          <input
            type="range"
            min={0}
            max={160}
            step={4}
            value={Math.min(160, doc.padding ?? 0)}
            onChange={(e) => onSetPadding(Number(e.target.value))}
            className="w-full accent-blue-600"
          />
        </div>

        {/* Quick Social Canvas Sizes */}
        <div className="pt-3 border-t border-neutral-100 dark:border-white/[0.06] flex flex-col gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-400">Quick Resize</span>
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK_RESIZE_PRESETS.map((p) => {
              const active = doc.canvasWidth === p.w && doc.canvasHeight === p.h;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => onApplyCanvasSize(p.w, p.h)}
                  className={`px-2 py-1.5 rounded-lg border text-left transition-colors ${
                    active
                      ? "border-blue-500 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300"
                      : "border-neutral-200 dark:border-white/10 hover:border-blue-400 text-neutral-700 dark:text-neutral-200"
                  }`}
                >
                  <span className="block text-[11px] font-medium">{p.label}</span>
                  <span className="block text-[9.5px] font-mono text-neutral-400">
                    {p.w}×{p.h}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Brand Kit */}
        <div className="pt-3 border-t border-neutral-100 dark:border-white/[0.06] flex flex-col gap-2">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-400">Global Brand Kit</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onApplyBrandKit(brandKit)}
              className="flex-1 flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-white/10 text-neutral-800 dark:text-neutral-100 hover:border-blue-400 transition-colors"
            >
              <span
                className="w-3 h-3 rounded-full shrink-0 border border-black/15"
                style={{ background: `linear-gradient(135deg, ${brandKit.primaryColor}, ${brandKit.accentColor})` }}
              />
              Apply Brand Kit
            </button>
            {brandKit.logoPath && (
              <button
                type="button"
                onClick={() => onInsertLogo(brandKit.logoPath!)}
                className="h-8 px-2.5 rounded-lg text-xs font-medium bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors shrink-0"
              >
                + Logo
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BoardCanvasInspector;
