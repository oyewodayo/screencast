// components/board/BoardHome.tsx
//
// Modern Canva/Figma-inspired Design Studio landing hub:
//  - Sleek hero with + New Design (blank or backdrop + custom size) and 1-click social canvas sizes
//  - Categorized 12-template studio gallery with rich miniature graphic layout previews
//  - Elevated "Your Designs" grid with live search, quick actions, duplication, info, and safe delete
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  IoAdd,
  IoChevronDown,
  IoCopyOutline,
  IoEllipsisVertical,
  IoImagesOutline,
  IoInformationCircleOutline,
  IoSearchOutline,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { BoardSummary, createEmptyBoardDocument, DEFAULT_BOARD_HEIGHT, DEFAULT_BOARD_WIDTH } from "../../utils/boardTypes";
import {
  applyBoardTemplate,
  BOARD_STARTER_TEMPLATES,
  BOARD_TEMPLATES,
  BoardTemplate,
  BoardTemplateCategory,
} from "../../utils/boardTemplates";
import { BOARD_SIZE_PRESET_GROUPS, BOARD_SIZE_PRESETS, BoardSizePreset } from "../../utils/boardCanvasSizes";
import FileInfoModal from "../Modals/FileInfoModal";

export function templatePreviewStyle(template: BoardTemplate): React.CSSProperties {
  if (template.backgroundMode === "gradient" && template.backgroundGradient) {
    const { from, to, angleDeg } = template.backgroundGradient;
    return { backgroundImage: `linear-gradient(${angleDeg}deg, ${from}, ${to})` };
  }
  if (template.backgroundMode === "grid" && template.backgroundGrid) {
    const { spacing, lineColor, baseColor } = template.backgroundGrid;
    const previewSpacing = Math.max(8, Math.round(spacing / 3));
    return {
      backgroundColor: baseColor ?? "transparent",
      backgroundImage: `linear-gradient(${lineColor} 1px, transparent 1px), linear-gradient(90deg, ${lineColor} 1px, transparent 1px)`,
      backgroundSize: `${previewSpacing}px ${previewSpacing}px`,
    };
  }
  return { backgroundColor: template.backgroundColor ?? "transparent" };
}

/** Rich visual miniature card preview for a BoardTemplate (used in BoardHome and the Left Studio Sidebar). */
export const TemplateGraphicPreview: React.FC<{ template: BoardTemplate; compact?: boolean }> = ({ template, compact }) => {
  const p = template.preview;
  const isDark = p?.dark ?? true;
  const ink = isDark ? "text-white" : "text-neutral-900";
  const subInk = isDark ? "bg-white/25" : "bg-neutral-900/15";
  const cardBg = isDark ? "bg-white/10 border-white/15" : "bg-white/80 border-black/10";
  const layout = p?.layout ?? "center";

  return (
    <div
      style={templatePreviewStyle(template)}
      className={`relative w-full ${compact ? "aspect-[16/10] p-2" : "aspect-[16/10] p-3"} overflow-hidden flex flex-col justify-between select-none`}
    >
      {/* Subtle ambient depth */}
      <div className="pointer-events-none absolute -right-6 -top-6 w-24 h-24 rounded-full blur-2xl opacity-30" style={{ backgroundColor: p?.accent ?? "#3b82f6" }} />

      {layout === "split" ? (
        <div className="relative z-10 grid grid-cols-[1.2fr_0.85fr] gap-2 h-full items-center">
          <div className="flex flex-col gap-1 min-w-0 text-left">
            {p?.badge && (
              <span
                className="self-start px-1.5 py-0.5 rounded-full text-[7px] font-bold tracking-wider uppercase truncate max-w-full"
                style={{ backgroundColor: p.accent, color: isDark ? "#0f172a" : "#ffffff" }}
              >
                {p.badge}
              </span>
            )}
            <span className={`${compact ? "text-[10px]" : "text-[12px]"} font-extrabold leading-[1.08] tracking-tight ${ink} line-clamp-2`}>
              {p?.headline ?? template.name}
            </span>
            <span className={`w-3/4 h-1 rounded-full ${subInk}`} />
          </div>
          <div className={`h-full rounded-lg border border-dashed ${cardBg} flex items-center justify-center`}>
            <IoImagesOutline size={compact ? 12 : 16} className={isDark ? "text-white/55" : "text-neutral-500"} />
          </div>
        </div>
      ) : layout === "bento" ? (
        <div className="relative z-10 flex flex-col gap-1.5 h-full text-left">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p?.accent ?? "#2563eb" }} />
            <span className={`${compact ? "text-[9.5px]" : "text-[11px]"} font-bold ${ink} truncate`}>
              {p?.headline ?? template.name}
            </span>
          </div>
          <div className="flex-1 grid grid-cols-2 gap-1.5 min-h-0">
            <div className="rounded-md bg-slate-900 p-1.5 flex flex-col justify-between">
              <span className="w-2/3 h-1.5 rounded-full bg-white/80" />
              <span className="w-1/2 h-1 rounded-full bg-white/35" />
            </div>
            <div className="grid grid-rows-2 gap-1.5">
              <div className="rounded-md bg-white/95 border border-black/10 p-1 flex items-center">
                <span className="w-3/4 h-1.5 rounded-full bg-slate-800/70" />
              </div>
              <div className="rounded-md p-1 flex items-center" style={{ backgroundColor: p?.accent ?? "#2563eb" }}>
                <span className="w-2/3 h-1.5 rounded-full bg-white/90" />
              </div>
            </div>
          </div>
        </div>
      ) : layout === "compare" ? (
        <div className="relative z-10 flex flex-col gap-1.5 h-full">
          <div className="flex items-center justify-between text-[7px] font-bold tracking-wider">
            <span className="px-1.5 py-0.5 rounded bg-white/15 text-white/85">BEFORE</span>
            <span className="px-1.5 py-0.5 rounded text-slate-950" style={{ backgroundColor: p?.accent ?? "#34d399" }}>
              AFTER
            </span>
          </div>
          <div className="flex-1 grid grid-cols-2 gap-1.5 min-h-0">
            <div className="rounded-md bg-white/10 border border-white/15" />
            <div className="rounded-md bg-white/10 border" style={{ borderColor: p?.accent ?? "#34d399" }} />
          </div>
        </div>
      ) : layout === "story" ? (
        <div className="relative z-10 flex items-center justify-center h-full">
          <div className="h-full aspect-[9/16] rounded-md border border-white/25 bg-black/20 px-1.5 py-1.5 flex flex-col items-center justify-between text-center shadow-md">
            <span className="w-2/3 h-1 rounded-full bg-white/75" />
            <div className="w-full flex-1 my-1 rounded border border-dashed border-white/30 bg-white/5" />
            <span className="w-3/4 h-1.5 rounded-full" style={{ backgroundColor: p?.accent ?? "#ffffff" }} />
          </div>
        </div>
      ) : layout === "quote" ? (
        <div className="relative z-10 flex flex-col justify-between h-full text-left">
          <span className="text-lg leading-none font-serif font-bold" style={{ color: p?.accent ?? "#c2410c" }}>
            “
          </span>
          <span className={`${compact ? "text-[10px]" : "text-[12px]"} font-serif font-bold leading-snug ${ink} line-clamp-2`}>
            {p?.headline ?? template.name}
          </span>
          <div className="flex items-center gap-1.5">
            <span className="w-5 h-0.5 rounded-full" style={{ backgroundColor: p?.accent ?? "#c2410c" }} />
            <span className={`w-1/3 h-1 rounded-full ${subInk}`} />
          </div>
        </div>
      ) : (
        <div className={`relative z-10 h-full rounded-lg border ${cardBg} p-2 flex flex-col justify-between text-left backdrop-blur-[2px]`}>
          {p?.badge && (
            <span
              className="self-start px-1.5 py-0.5 rounded-full text-[7px] font-bold tracking-wider uppercase truncate max-w-full"
              style={{ backgroundColor: `${p.accent}28`, color: p.accent }}
            >
              {p.badge}
            </span>
          )}
          <span className={`${compact ? "text-[10px]" : "text-[12px]"} font-bold leading-tight ${ink} line-clamp-2`}>
            {p?.headline ?? template.name}
          </span>
          <div className="flex items-center gap-1">
            <span className="w-8 h-1.5 rounded-full" style={{ backgroundColor: p?.accent ?? "#38bdf8" }} />
            <span className={`w-1/3 h-1 rounded-full ${subInk}`} />
          </div>
        </div>
      )}
    </div>
  );
};

interface BoardHomeProps {
  onOpenBoard: (id: string) => void;
}

const TEMPLATE_CATEGORIES: { id: "all" | BoardTemplateCategory; label: string }[] = [
  { id: "all", label: "All Templates" },
  { id: "youtube", label: "YouTube & Video" },
  { id: "product", label: "Product & SaaS" },
  { id: "social", label: "Social Posts" },
  { id: "story", label: "Stories & Reels" },
];

const QUICK_SIZES: { id: string; label: string; ratio: string; width: number; height: number }[] = [
  { id: "youtube-thumb", label: "YouTube", ratio: "16:9", width: 1280, height: 720 },
  { id: "ig-post", label: "Square", ratio: "1:1", width: 1080, height: 1080 },
  { id: "ig-portrait", label: "Portrait", ratio: "4:5", width: 1080, height: 1350 },
  { id: "ig-story", label: "Story / Reel", ratio: "9:16", width: 1080, height: 1920 },
  { id: "twitter-post", label: "X / Launch", ratio: "16:9", width: 1600, height: 900 },
  { id: "linkedin-post", label: "LinkedIn", ratio: "1.9:1", width: 1200, height: 627 },
];

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

const BoardHome: React.FC<BoardHomeProps> = ({ onOpenBoard }) => {
  const [boards, setBoards] = useState<BoardSummary[] | null>(null);
  const [infoItem, setInfoItem] = useState<{ id: string; name: string } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<"all" | BoardTemplateCategory>("all");
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [selectedSize, setSelectedSize] = useState<BoardSizePreset | null>(null);

  const refresh = useCallback(() => {
    invoke<BoardSummary[]>("list_boards")
      .then(setBoards)
      .catch((err) => {
        console.error("Failed to list boards:", err);
        setError(err instanceof Error ? err.message : String(err));
        setBoards([]);
      });
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!openMenuId) return;
    const handleClickOutside = (): void => {
      setOpenMenuId(null);
      setConfirmDeleteId(null);
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [openMenuId]);

  useEffect(() => {
    if (!showTemplates) return;
    const close = () => setShowTemplates(false);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [showTemplates]);

  const handleDeleteBoard = useCallback(async (id: string): Promise<void> => {
    try {
      await invoke("delete_board", { id });
      setOpenMenuId(null);
      setConfirmDeleteId(null);
      setBoards((prev) => prev?.filter((b) => b.id !== id) ?? prev);
    } catch (err) {
      console.error("Failed to delete board:", err);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleDuplicateBoard = useCallback(
    async (board: BoardSummary): Promise<void> => {
      setDuplicatingId(board.id);
      setOpenMenuId(null);
      setConfirmDeleteId(null);
      try {
        const newId = crypto.randomUUID();
        await invoke("duplicate_board", { sourceId: board.id, newId });
        const json = await invoke<string>("load_board", { id: newId });
        const doc = JSON.parse(json);
        doc.id = newId;
        doc.name = `${board.name || "Untitled design"} copy`;
        const now = new Date().toISOString();
        doc.createdAt = now;
        doc.updatedAt = now;
        await invoke("save_board", { id: newId, json: JSON.stringify(doc) });
        refresh();
      } catch (err) {
        console.error("Failed to duplicate board:", err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setDuplicatingId(null);
      }
    },
    [refresh]
  );

  const handleCreate = useCallback(
    async (template: BoardTemplate, sizeOverride?: { width: number; height: number; namePrefix?: string }) => {
      setIsCreating(true);
      setShowTemplates(false);
      setError(null);
      try {
        const id = crypto.randomUUID();
        const existingCount = boards?.length ?? 0;
        const name = sizeOverride?.namePrefix ? `${sizeOverride.namePrefix} ${existingCount + 1}` : `Design ${existingCount + 1}`;
        let doc = applyBoardTemplate(createEmptyBoardDocument(id, name), template);
        const targetSize = sizeOverride ?? selectedSize;
        if (targetSize) doc = { ...doc, canvasWidth: targetSize.width, canvasHeight: targetSize.height };
        await invoke("create_board", { id, name: doc.name, json: JSON.stringify(doc) });
        onOpenBoard(id);
      } catch (err) {
        console.error("Failed to create design:", err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsCreating(false);
      }
    },
    [boards, onOpenBoard, selectedSize]
  );

  const visibleStarters = useMemo(
    () =>
      activeCategory === "all"
        ? BOARD_STARTER_TEMPLATES
        : BOARD_STARTER_TEMPLATES.filter((t) => t.category === activeCategory),
    [activeCategory]
  );

  const filteredBoards = useMemo(() => {
    if (!boards) return [];
    const query = searchQuery.trim().toLowerCase();
    return query ? boards.filter((b) => (b.name || "Untitled design").toLowerCase().includes(query)) : boards;
  }, [boards, searchQuery]);

  return (
    <div className="relative flex flex-col items-center h-full w-full overflow-y-auto bg-[#f8f9fb] dark:bg-[#0b0c0f] px-6 md:px-10 py-7">
      <div className="w-full max-w-6xl flex flex-col gap-8 pb-10">
        {/* Clean Monochrome Editorial Hero */}
        <section className="relative rounded-2xl border border-neutral-200/90 dark:border-white/[0.08] bg-white dark:bg-[#121318] p-6 md:p-7 shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_-18px_rgba(0,0,0,0.65)]">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="flex items-start gap-4">
              <div className="shrink-0 w-11 h-11 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 flex items-center justify-center shadow-xs">
                <IoSparklesOutline size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-white">Design Studio</h1>
                  <span className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-neutral-100 dark:bg-white/[0.07] text-neutral-600 dark:text-neutral-300 border border-neutral-200/70 dark:border-white/[0.06]">
                    Offline · Retina 3×
                  </span>
                </div>
                <p className="text-[13px] text-neutral-500 dark:text-neutral-400 mt-1 max-w-xl leading-relaxed">
                  Design YouTube thumbnails, product launch cards, social posts, and collages with AI cutouts, shapes, and crisp typography.
                </p>
              </div>
            </div>

            <div className="relative flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreate(BOARD_TEMPLATES[0])}
                className="flex items-center gap-1.5 h-9 px-4 rounded-xl bg-neutral-900 hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-neutral-950 text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
              >
                <IoAdd size={16} /> New blank design
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowTemplates((prev) => !prev);
                }}
                disabled={isCreating}
                title="Choose custom size & backdrop"
                className="flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-neutral-200 dark:border-white/12 bg-white dark:bg-white/[0.04] hover:bg-neutral-50 dark:hover:bg-white/[0.08] text-neutral-800 dark:text-neutral-200 text-xs font-medium transition-colors disabled:opacity-50"
              >
                Custom
                <IoChevronDown size={13} className={`transition-transform ${showTemplates ? "rotate-180" : ""}`} />
              </button>

              {showTemplates && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 top-full mt-2 w-80 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700 shadow-2xl p-3.5 z-30"
                >
                  <label className="flex items-center justify-between gap-2 mb-3 px-0.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500">Canvas Size</span>
                    <select
                      value={selectedSize?.id ?? "default"}
                      onChange={(e) => setSelectedSize(BOARD_SIZE_PRESETS.find((p) => p.id === e.target.value) ?? null)}
                      className="flex-1 max-w-[195px] h-8 px-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 text-xs outline-none focus:border-blue-500"
                    >
                      <option value="default">
                        Default ({DEFAULT_BOARD_WIDTH}×{DEFAULT_BOARD_HEIGHT})
                      </option>
                      {BOARD_SIZE_PRESET_GROUPS.map((group) => (
                        <optgroup key={group} label={group}>
                          {BOARD_SIZE_PRESETS.filter((preset) => preset.group === group).map((preset) => (
                            <option key={preset.id} value={preset.id}>
                              {preset.label} ({preset.width}×{preset.height})
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </label>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-400 dark:text-neutral-500 mb-2 px-0.5">
                    Start with a backdrop
                  </p>
                  <div className="grid grid-cols-4 gap-2">
                    {BOARD_TEMPLATES.map((template) => (
                      <button
                        key={template.id}
                        type="button"
                        onClick={() => void handleCreate(template)}
                        disabled={isCreating}
                        className="group flex flex-col gap-1 rounded-lg text-left disabled:opacity-50"
                      >
                        <div
                          style={templatePreviewStyle(template)}
                          className="aspect-square rounded-lg border border-black/10 dark:border-white/10 group-hover:ring-2 group-hover:ring-blue-500 transition-all"
                        />
                        <span className="text-[10.5px] text-neutral-600 dark:text-neutral-300 truncate px-0.5">{template.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 1-Click Quick Canvas Dimensions Strip */}
          <div className="mt-5 pt-4 border-t border-neutral-100 dark:border-white/[0.06] flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500 mr-1.5">
              Quick canvas
            </span>
            {QUICK_SIZES.map((sz) => (
              <button
                key={sz.id}
                type="button"
                disabled={isCreating}
                onClick={() =>
                  void handleCreate(BOARD_TEMPLATES[0], {
                    width: sz.width,
                    height: sz.height,
                    namePrefix: sz.label,
                  })
                }
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-white/[0.04] hover:bg-neutral-100 dark:hover:bg-white/[0.09] border border-neutral-200/80 dark:border-white/[0.08] hover:border-neutral-300 dark:hover:border-white/20 text-xs transition-colors disabled:opacity-50"
              >
                <span className="font-medium text-neutral-800 dark:text-neutral-100">{sz.label}</span>
                <span className="text-[10px] font-mono text-neutral-400 dark:text-neutral-500">{sz.ratio}</span>
              </button>
            ))}
          </div>
          {error && <p className="mt-3 text-red-500 dark:text-red-400 text-xs">{error}</p>}
        </section>

        {/* Categorized Modern Starter Templates */}
        <section className="flex flex-col gap-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-white tracking-tight">Start from a studio template</h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">100% editable layers, fonts, cards, and colors</p>
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              {TEMPLATE_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setActiveCategory(cat.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                    activeCategory === cat.id
                      ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-950"
                      : "bg-white dark:bg-[#121318] text-neutral-600 dark:text-neutral-400 border border-neutral-200/80 dark:border-white/[0.08] hover:text-neutral-950 dark:hover:text-white"
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
            {visibleStarters.map((starter) => (
              <button
                key={starter.id}
                type="button"
                disabled={isCreating}
                title={starter.subtitle}
                onClick={() =>
                  void handleCreate(starter, {
                    width: starter.width ?? DEFAULT_BOARD_WIDTH,
                    height: starter.height ?? DEFAULT_BOARD_HEIGHT,
                    namePrefix: starter.name,
                  })
                }
                className="group relative flex flex-col rounded-2xl overflow-hidden bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 hover:border-blue-500/70 dark:hover:border-blue-500/70 shadow-xs hover:shadow-lg hover:-translate-y-0.5 text-left transition-all disabled:opacity-50"
              >
                <div className="relative overflow-hidden">
                  <TemplateGraphicPreview template={starter} />
                  <div className="absolute inset-0 bg-neutral-950/0 group-hover:bg-neutral-950/25 transition-colors flex items-center justify-center">
                    <span className="opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-all px-3 py-1 rounded-full bg-white text-neutral-900 text-[11px] font-semibold shadow-md">
                      Use template →
                    </span>
                  </div>
                </div>
                <div className="px-3 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-neutral-900">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-100 truncate">{starter.name}</p>
                    <p className="text-[10.5px] text-neutral-400 dark:text-neutral-500 truncate">{starter.subtitle?.split("·")[1]?.trim() ?? "Editable layout"}</p>
                  </div>
                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-[10px] font-mono tabular-nums text-neutral-500 dark:text-neutral-400">
                    {starter.width}×{starter.height}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Your Designs Grid */}
        {boards && boards.length > 0 && (
          <section className="flex flex-col gap-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-neutral-900 dark:text-white tracking-tight">Your designs</h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-neutral-200/70 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400">
                  {boards.length}
                </span>
              </div>
              {boards.length > 3 && (
                <div className="relative w-full sm:w-64">
                  <IoSearchOutline size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search designs…"
                    className="w-full h-8.5 pl-8.5 pr-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-xs text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-500 transition-colors"
                  />
                </div>
              )}
            </div>

            {filteredBoards.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 py-10 text-center text-sm text-neutral-400 dark:text-neutral-500">
                No designs match "{searchQuery.trim()}"
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {filteredBoards.map((board) => (
                  <div
                    key={board.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenBoard(board.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenBoard(board.id);
                      }
                    }}
                    className="group relative flex flex-col rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200/80 dark:border-neutral-800 hover:border-blue-500/70 dark:hover:border-blue-500/70 shadow-xs hover:shadow-lg hover:-translate-y-0.5 text-left transition-all cursor-pointer"
                  >
                    <div className="absolute top-2 right-2 z-10">
                      <button
                        type="button"
                        title="Design options"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                          setOpenMenuId((prev) => (prev === board.id ? null : board.id));
                        }}
                        className={`p-1.5 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-sm text-white transition-opacity ${
                          openMenuId === board.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      >
                        <IoEllipsisVertical size={13} />
                      </button>

                      {openMenuId === board.id && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-0 top-full mt-1.5 w-44 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-xl shadow-xl overflow-hidden py-1"
                        >
                          <button
                            type="button"
                            onClick={() => void handleDuplicateBoard(board)}
                            disabled={duplicatingId === board.id}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-50"
                          >
                            <IoCopyOutline size={14} />
                            {duplicatingId === board.id ? "Duplicating…" : "Duplicate design"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setInfoItem({ id: board.id, name: board.name || "Untitled design" });
                              setOpenMenuId(null);
                            }}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                          >
                            <IoInformationCircleOutline size={14} />
                            Design info
                          </button>
                          <div className="my-1 border-t border-neutral-100 dark:border-neutral-700/70" />
                          <button
                            type="button"
                            onClick={() => (confirmDeleteId === board.id ? void handleDeleteBoard(board.id) : setConfirmDeleteId(board.id))}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
                          >
                            <IoTrashOutline size={14} />
                            {confirmDeleteId === board.id ? "Confirm delete?" : "Delete design"}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="aspect-video rounded-t-2xl overflow-hidden bg-neutral-100 dark:bg-neutral-800/80 flex items-center justify-center border-b border-neutral-100 dark:border-neutral-800">
                      {board.thumbnail_path ? (
                        <img
                          src={convertFileSrc(board.thumbnail_path)}
                          alt=""
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-neutral-300 dark:text-neutral-600">
                          <IoImagesOutline size={24} />
                          <span className="text-[10px]">Blank canvas</span>
                        </div>
                      )}
                    </div>
                    <div className="px-3 py-2.5">
                      <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-100 truncate">{board.name || "Untitled design"}</p>
                      <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">{formatUpdatedAt(board.updated_at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {infoItem && (
        <FileInfoModal item={{ kind: "board", id: infoItem.id }} fileName={infoItem.name} onClose={() => setInfoItem(null)} />
      )}
    </div>
  );
};

export default BoardHome;
