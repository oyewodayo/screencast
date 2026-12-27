// components/board/BoardStudioSidebar.tsx
//
// Modern Canva / Figma-style Left Creative Studio Rail + Collapsible Drawer for Design Studio.
// Gives instant 1-click access to Starter Templates, Styled Text Presets, Shapes/Frames/Blur,
// Media Uploads & Auto-Collages, Studio Backdrops & Brand Kit, and the interactive Layers tree.
import React, { ReactNode, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  IoAdd,
  IoChevronBack,
  IoColorFilterOutline,
  IoColorPaletteOutline,
  IoGridOutline,
  IoImageOutline,
  IoLayersOutline,
  IoShapesOutline,
  IoSparklesOutline,
  IoText,
} from "react-icons/io5";
import { TbBlur, TbGridDots } from "react-icons/tb";
import {
  BoardBackgroundMode,
  BoardDocument,
  BoardGradientBackground,
  BoardGridBackground,
  BoardShape,
} from "../../utils/boardTypes";
import {
  BOARD_QUICK_FRAMES,
  BOARD_STARTER_TEMPLATES,
  BOARD_TEMPLATES,
  BOARD_TEXT_PRESETS,
  BoardQuickFramePreset,
  BoardTemplate,
  BoardTemplateCategory,
  BoardTextPresetItem,
} from "../../utils/boardTemplates";
import { boardAssetPath } from "../../utils/boardImageCache";
import { useBrandKit } from "../../hooks/useBrandKit";
import ColorInput from "../common/ColorInput";
import BoardLayerPanel from "./BoardLayerPanel";
import { TemplateGraphicPreview, templatePreviewStyle } from "./BoardHome";

export type StudioSidebarTab = "templates" | "text" | "elements" | "media" | "backdrop" | "layers";

export interface StudioShapeAddItem {
  id: string;
  label: string;
  icon: ReactNode;
  shapeType: BoardShape["shapeType"];
  sides?: number;
  points?: number;
  group: "Basic" | "Polygons" | "Stars" | "Lines";
}

export interface StudioArrangeItem {
  key: string;
  label: string;
  description: string;
  icon: ReactNode;
}

interface BoardStudioSidebarProps {
  doc: BoardDocument | null;
  boardId: string;
  briefcastDir: string | null;
  activeTab: StudioSidebarTab | null;
  onSelectTab: (tab: StudioSidebarTab | null) => void;
  // Templates & Text & Elements
  onApplyStarterTemplate: (tpl: BoardTemplate) => void;
  onAddText: () => void;
  onAddTextPreset: (preset: BoardTextPresetItem) => void;
  shapePresets: StudioShapeAddItem[];
  shapeGroups: StudioShapeAddItem["group"][];
  onAddShape: (preset: StudioShapeAddItem) => void;
  onAddQuickFrame: (preset: BoardQuickFramePreset) => void;
  onAddBlur: (mode?: "blur" | "pixelate") => void;
  // Media & Collages
  onAddImages: () => void;
  isImporting: boolean;
  arrangeStyles: StudioArrangeItem[];
  activeArrangeStyle: string;
  arrangeableImageCount: number;
  onArrange: (key: string) => void;
  // Background & Brand Kit
  backgroundMode: BoardBackgroundMode;
  currentGrid: BoardGridBackground;
  currentGradient: BoardGradientBackground;
  isImportingBackground: boolean;
  onApplyBackdropPreset: (tpl: BoardTemplate) => void;
  onSetBackgroundMode: (mode: BoardBackgroundMode) => void;
  onSetBackgroundColor: (color: string | null) => void;
  onSetBackgroundGrid: (grid: BoardGridBackground) => void;
  onSetBackgroundGradient: (grad: BoardGradientBackground) => void;
  onChooseBackgroundImage: () => void;
  onRemoveBackgroundImage: () => void;
  onApplyBrandKit: (kit: ReturnType<typeof useBrandKit>["brandKit"]) => void;
  onInsertBrandLogo: (logoPath: string) => void;
  // Layers
  selectedIds: Set<string>;
  onSelectLayers: (ids: Set<string>) => void;
  onStepReorder: (id: string, dir: "forward" | "backward") => void;
  onReorderLayer: (draggedId: string, targetId: string) => void;
  onToggleLock: (id: string) => void;
  onToggleHidden: (id: string) => void;
}

const RAIL_TABS: { id: StudioSidebarTab; label: string; icon: ReactNode }[] = [
  { id: "templates", label: "Templates", icon: <IoSparklesOutline size={18} /> },
  { id: "elements", label: "Elements", icon: <IoShapesOutline size={18} /> },
  { id: "text", label: "Text", icon: <IoText size={18} /> },
  { id: "media", label: "Media", icon: <IoImageOutline size={18} /> },
  { id: "backdrop", label: "Backdrop", icon: <IoColorPaletteOutline size={18} /> },
  { id: "layers", label: "Layers", icon: <IoLayersOutline size={18} /> },
];

const TEMPLATE_FILTER_TABS: { id: "all" | BoardTemplateCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "youtube", label: "Video" },
  { id: "product", label: "SaaS" },
  { id: "social", label: "Social" },
  { id: "story", label: "Story" },
];

const BoardStudioSidebar: React.FC<BoardStudioSidebarProps> = ({
  doc,
  boardId,
  briefcastDir,
  activeTab,
  onSelectTab,
  onApplyStarterTemplate,
  onAddText,
  onAddTextPreset,
  shapePresets,
  shapeGroups,
  onAddShape,
  onAddQuickFrame,
  onAddBlur,
  onAddImages,
  isImporting,
  arrangeStyles,
  activeArrangeStyle,
  arrangeableImageCount,
  onArrange,
  backgroundMode,
  currentGrid,
  currentGradient,
  isImportingBackground,
  onApplyBackdropPreset,
  onSetBackgroundMode,
  onSetBackgroundColor,
  onSetBackgroundGrid,
  onSetBackgroundGradient,
  onChooseBackgroundImage,
  onRemoveBackgroundImage,
  onApplyBrandKit,
  onInsertBrandLogo,
  selectedIds,
  onSelectLayers,
  onStepReorder,
  onReorderLayer,
  onToggleLock,
  onToggleHidden,
}) => {
  const [tplCategory, setTplCategory] = useState<"all" | BoardTemplateCategory>("all");
  const { brandKit } = useBrandKit();
  const layerCount = doc?.images.length ?? 0;

  const filteredTemplates =
    tplCategory === "all"
      ? BOARD_STARTER_TEMPLATES
      : BOARD_STARTER_TEMPLATES.filter((t) => t.category === tplCategory);

  return (
    <div className="shrink-0 flex h-full z-20 select-none">
      {/* Slim Vertical Studio Icon Rail */}
      <nav
        aria-label="Design studio tools"
        className="w-[62px] shrink-0 flex flex-col items-center gap-1 py-2.5 px-1.5 bg-white dark:bg-neutral-950 border-r border-neutral-200/80 dark:border-white/[0.08]"
      >
        {RAIL_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(isActive ? null : tab.id)}
              className={`relative w-full py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition-all ${
                isActive
                  ? "bg-blue-600/10 dark:bg-blue-500/15 text-blue-600 dark:text-blue-400"
                  : "text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-white/[0.06] hover:text-neutral-900 dark:hover:text-neutral-100"
              }`}
            >
              {isActive && (
                <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-blue-600 dark:bg-blue-400" />
              )}
              {tab.icon}
              <span className="text-[9.5px] font-medium leading-none">{tab.label}</span>
              {tab.id === "layers" && layerCount > 0 && (
                <span className="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-[8.5px] font-bold flex items-center justify-center">
                  {layerCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Collapsible Creative Drawer */}
      {activeTab && (
        <aside className="w-[264px] shrink-0 h-full flex flex-col bg-white/95 dark:bg-neutral-900/95 border-r border-neutral-200/80 dark:border-white/[0.08] overflow-hidden">
          <div className="shrink-0 h-11 px-3.5 flex items-center justify-between border-b border-neutral-100 dark:border-white/[0.06]">
            <span className="text-xs font-semibold text-neutral-900 dark:text-white tracking-tight">
              {RAIL_TABS.find((t) => t.id === activeTab)?.label}
            </span>
            <button
              type="button"
              title="Collapse sidebar"
              onClick={() => onSelectTab(null)}
              className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors"
            >
              <IoChevronBack size={14} />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-3">
            {/* TEMPLATES */}
            {activeTab === "templates" && (
              <>
                <div className="flex items-center gap-1 flex-wrap">
                  {TEMPLATE_FILTER_TABS.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setTplCategory(cat.id)}
                      className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors ${
                        tplCategory === cat.id
                          ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                          : "bg-neutral-100 dark:bg-white/[0.06] text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white"
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
                <p className="text-[10.5px] text-neutral-400 dark:text-neutral-500 -mt-1">
                  Click any template to apply it to this canvas (Ctrl+Z to undo).
                </p>
                <div className="grid grid-cols-1 gap-2.5">
                  {filteredTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={!doc}
                      onClick={() => onApplyStarterTemplate(tpl)}
                      className="group rounded-xl overflow-hidden border border-neutral-200/80 dark:border-white/[0.08] hover:border-blue-500 text-left bg-white dark:bg-neutral-950 transition-all hover:shadow-md disabled:opacity-40"
                    >
                      <TemplateGraphicPreview template={tpl} compact />
                      <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-neutral-800 dark:text-neutral-100 truncate">{tpl.name}</span>
                        <span className="text-[9.5px] font-mono text-neutral-400 shrink-0">
                          {tpl.width}×{tpl.height}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* TEXT */}
            {activeTab === "text" && (
              <>
                <button
                  type="button"
                  disabled={!doc}
                  onClick={onAddText}
                  className="w-full h-9 rounded-xl bg-gradient-to-b from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm transition-all disabled:opacity-40"
                >
                  <IoAdd size={16} /> Add a text box
                </button>
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                  1-Click Typography Styles
                </span>
                <div className="flex flex-col gap-2">
                  {BOARD_TEXT_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={!doc}
                      onClick={() => onAddTextPreset(preset)}
                      className="w-full px-3 py-2.5 rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-blue-400 dark:hover:border-blue-500/70 hover:bg-blue-50/40 dark:hover:bg-blue-500/10 text-left transition-all disabled:opacity-40"
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-medium text-neutral-400 dark:text-neutral-500">{preset.label}</span>
                      </div>
                      <div
                        className="truncate"
                        style={{
                          fontFamily: preset.patch.fontFamily,
                          fontWeight: preset.patch.fontWeight ?? "bold",
                          fontStyle: preset.patch.fontStyle ?? "normal",
                          fontSize: preset.id === "heading" || preset.id === "yt-title" ? 18 : preset.id === "subheading" ? 14 : 12,
                          letterSpacing: preset.patch.letterSpacing ? `${Math.min(2, preset.patch.letterSpacing)}px` : undefined,
                        }}
                      >
                        {preset.patch.backgroundColor ? (
                          <span
                            className="inline-block px-2 py-0.5 text-[11px]"
                            style={{
                              backgroundColor: preset.patch.backgroundColor,
                              color: preset.patch.color ?? "#ffffff",
                              borderRadius: Math.min(12, preset.patch.cornerRadius ?? 8),
                            }}
                          >
                            {preset.previewText}
                          </span>
                        ) : (
                          <span className="text-neutral-800 dark:text-neutral-100">{preset.previewText}</span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}

            {/* ELEMENTS (SHAPES, QUICK CARDS, BLUR) */}
            {activeTab === "elements" && (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    Quick Cards & Frames
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {BOARD_QUICK_FRAMES.map((frame) => (
                      <button
                        key={frame.id}
                        type="button"
                        disabled={!doc}
                        onClick={() => onAddQuickFrame(frame)}
                        title={frame.description}
                        className="group flex flex-col gap-1.5 p-2 rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-blue-400 dark:hover:border-blue-500/70 text-left transition-all disabled:opacity-40"
                      >
                        <div
                          className="w-full h-9 rounded-lg border"
                          style={{
                            background: frame.patch.fillGradient
                              ? `linear-gradient(${frame.patch.fillGradient.angleDeg}deg, ${frame.patch.fillGradient.from}, ${frame.patch.fillGradient.to})`
                              : frame.patch.fillColor ?? "transparent",
                            borderColor:
                              frame.patch.strokeColor && frame.patch.strokeColor !== "transparent"
                                ? frame.patch.strokeColor
                                : "rgba(148,163,184,0.3)",
                            borderStyle: frame.patch.strokeStyle === "dashed" ? "dashed" : "solid",
                          }}
                        />
                        <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-200 truncate">{frame.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {shapeGroups.map((group) => (
                  <div key={group} className="flex flex-col gap-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                      {group}
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {shapePresets
                        .filter((p) => p.group === group)
                        .map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            disabled={!doc}
                            onClick={() => onAddShape(preset)}
                            className="flex flex-col items-center justify-center gap-1 py-2.5 px-1.5 rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-blue-400 dark:hover:border-blue-500/70 hover:bg-blue-50/50 dark:hover:bg-blue-500/10 text-neutral-700 dark:text-neutral-200 transition-all disabled:opacity-40"
                          >
                            {preset.icon}
                            <span className="text-[10px] font-medium truncate max-w-full">{preset.label}</span>
                          </button>
                        ))}
                    </div>
                  </div>
                ))}

                <div className="flex flex-col gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    Privacy & Redact
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!doc}
                      onClick={() => onAddBlur("blur")}
                      className="flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-blue-400 text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-all disabled:opacity-40"
                    >
                      <TbBlur size={15} className="text-blue-500" /> Soft Blur
                    </button>
                    <button
                      type="button"
                      disabled={!doc}
                      onClick={() => onAddBlur("pixelate")}
                      className="flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-xl border border-neutral-200/80 dark:border-white/[0.08] bg-neutral-50/70 dark:bg-white/[0.03] hover:border-blue-400 text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-all disabled:opacity-40"
                    >
                      <TbGridDots size={15} className="text-indigo-500" /> Pixelate
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* MEDIA & COLLAGES */}
            {activeTab === "media" && (
              <>
                <button
                  type="button"
                  disabled={!doc || isImporting}
                  onClick={onAddImages}
                  className="w-full h-10 rounded-xl bg-gradient-to-b from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-sm transition-all disabled:opacity-40"
                >
                  <IoAdd size={16} />
                  {isImporting ? "Importing images…" : "Upload images"}
                </button>
                <div className="rounded-xl border border-dashed border-neutral-200 dark:border-white/10 bg-neutral-50/70 dark:bg-white/[0.02] p-2.5 text-[11px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                  Tip: Press <kbd className="px-1 py-0.5 rounded bg-neutral-200/70 dark:bg-white/10 text-[10px] font-mono">Ctrl+V</kbd> anywhere to paste screenshots, or drag photos directly from your Briefcast library.
                </div>

                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                      Auto-Arrange Collages
                    </span>
                    <span className="text-[10px] text-neutral-400">
                      {arrangeableImageCount} {arrangeableImageCount === 1 ? "photo" : "photos"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1">
                    {arrangeStyles.map((style) => {
                      const isCurrent = activeArrangeStyle === style.key;
                      return (
                        <button
                          key={style.key}
                          type="button"
                          disabled={!doc || arrangeableImageCount < 2}
                          onClick={() => onArrange(style.key)}
                          className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl border text-left transition-all disabled:opacity-40 disabled:pointer-events-none ${
                            isCurrent
                              ? "border-blue-400/70 bg-blue-50/70 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300"
                              : "border-transparent bg-neutral-50/70 dark:bg-white/[0.03] hover:bg-neutral-100 dark:hover:bg-white/[0.07] text-neutral-700 dark:text-neutral-200"
                          }`}
                        >
                          <span className="shrink-0 opacity-80">{style.icon}</span>
                          <div className="min-w-0">
                            <p className="text-xs font-medium truncate">{style.label}</p>
                            <p className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">{style.description}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  {arrangeableImageCount < 2 && (
                    <p className="text-[10.5px] text-neutral-400 dark:text-neutral-500">
                      Add 2 or more images to arrange them into instant collages.
                    </p>
                  )}
                </div>
              </>
            )}

            {/* BACKDROP & BRAND KIT */}
            {activeTab === "backdrop" && doc && (
              <>
                <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-neutral-100 dark:bg-neutral-800/80">
                  {(
                    [
                      { id: "color", label: "Color", icon: <IoColorPaletteOutline size={13} /> },
                      { id: "gradient", label: "Grad", icon: <IoColorFilterOutline size={13} /> },
                      { id: "grid", label: "Grid", icon: <IoGridOutline size={13} /> },
                      { id: "image", label: "Image", icon: <IoImageOutline size={13} /> },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onSetBackgroundMode(m.id)}
                      className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-lg text-[10px] font-medium transition-colors ${
                        backgroundMode === m.id
                          ? "bg-white dark:bg-neutral-700 text-blue-600 dark:text-blue-400 shadow-xs"
                          : "text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-200"
                      }`}
                    >
                      {m.icon}
                      {m.label}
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
                      {doc.backgroundColor === null ? "Restore fill" : "Transparent"}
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
                        className="w-full accent-blue-500"
                      />
                    </label>
                  </div>
                )}

                {backgroundMode === "grid" && (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                      <span>Grid line</span>
                      <ColorInput
                        value={currentGrid.lineColor}
                        onChange={(e) => onSetBackgroundGrid({ ...currentGrid, lineColor: e.target.value })}
                        className="w-8 h-8 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer"
                      />
                    </div>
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
                        className="w-full accent-blue-500"
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <ColorInput
                        value={currentGrid.baseColor ?? "#ffffff"}
                        onChange={(e) => onSetBackgroundGrid({ ...currentGrid, baseColor: e.target.value })}
                        className={`w-8 h-8 shrink-0 rounded-lg border border-neutral-300 dark:border-neutral-600 cursor-pointer ${
                          currentGrid.baseColor === null ? "opacity-30" : ""
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => onSetBackgroundGrid({ ...currentGrid, baseColor: currentGrid.baseColor === null ? "#ffffff" : null })}
                        className="flex-1 h-8 px-2 rounded-lg text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                      >
                        {currentGrid.baseColor === null ? "Restore base" : "Transparent base"}
                      </button>
                    </div>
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

                <div className="pt-2 border-t border-neutral-100 dark:border-white/[0.06] flex flex-col gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    Studio Presets
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {BOARD_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => onApplyBackdropPreset(tpl)}
                        className="group flex flex-col gap-1 text-left"
                      >
                        <div
                          style={templatePreviewStyle(tpl)}
                          className="aspect-[4/3] rounded-lg border border-black/10 dark:border-white/10 group-hover:ring-2 group-hover:ring-blue-500 transition-all"
                        />
                        <span className="text-[10px] text-neutral-600 dark:text-neutral-300 truncate">{tpl.name}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Brand Kit */}
                <div className="pt-2 border-t border-neutral-100 dark:border-white/[0.06] flex flex-col gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
                    Global Brand Kit
                  </span>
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
                        onClick={() => onInsertBrandLogo(brandKit.logoPath!)}
                        className="h-8 px-2.5 rounded-lg text-xs font-medium bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors shrink-0"
                      >
                        + Logo
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}

            {/* LAYERS */}
            {activeTab === "layers" && doc && (
              <div className="-m-3 flex-1 min-h-0">
                <BoardLayerPanel
                  docked
                  items={doc.images}
                  selectedIds={selectedIds}
                  onSelect={onSelectLayers}
                  onStepReorder={onStepReorder}
                  onReorder={onReorderLayer}
                  onToggleLock={onToggleLock}
                  onToggleHidden={onToggleHidden}
                />
              </div>
            )}
          </div>
        </aside>
      )}
    </div>
  );
};

export default BoardStudioSidebar;
