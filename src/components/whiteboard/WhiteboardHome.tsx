// components/whiteboard/WhiteboardHome.tsx
//
// Refined, monochrome-first Whiteboard & Mind Maps hub (Figma / Linear / Notion editorial palette):
// crisp white & charcoal surfaces, disciplined obsidian primary actions, subtle cobalt focus states,
// and clean architectural diagram previews with zero clashing rainbow/teal washes.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  IoAdd,
  IoCopyOutline,
  IoEllipsisVertical,
  IoGitNetworkOutline,
  IoInformationCircleOutline,
  IoMapOutline,
  IoSearchOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { WhiteboardSummary } from "../../utils/whiteboardTypes";
import type { MindmapSummary } from "../../utils/mindmapTypes";
import {
  createWhiteboardFromTemplate,
  WHITEBOARD_TEMPLATES,
  WhiteboardTemplateId,
  WhiteboardTemplateMeta,
} from "../../utils/whiteboardTemplates";
import { migratedWhiteboardIdForMindmap, openOrMigrateLegacyMindmap } from "../../utils/mindmapMigration";
import FileInfoModal from "../Modals/FileInfoModal";

interface WhiteboardHomeProps {
  onOpenWhiteboard: (id: string) => void;
}

type WhiteboardTemplateCategory = "all" | "diagrams" | "mindmaps" | "slides";

const TEMPLATE_CATEGORY_MAP: Record<WhiteboardTemplateId, Exclude<WhiteboardTemplateCategory, "all">> = {
  blank: "diagrams",
  architecture: "diagrams",
  flowchart: "diagrams",
  mindmap: "mindmaps",
  roadmap: "mindmaps",
  slides: "slides",
  kanban: "slides",
  swot: "slides",
};

const TEMPLATE_CATEGORIES: { id: WhiteboardTemplateCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "diagrams", label: "Diagrams & Flow" },
  { id: "mindmaps", label: "Mind Maps & Study" },
  { id: "slides", label: "Slides & Planning" },
];

function formatUpdatedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Crisp architectural slate + single-accent SVG miniature previews (clean Figma/Linear style). */
const WhiteboardTemplatePreview: React.FC<{ tpl: WhiteboardTemplateMeta }> = ({ tpl }) => {
  return (
    <div
      style={{
        backgroundImage: "radial-gradient(rgba(100,116,139,0.22) 1px, transparent 1px)",
        backgroundSize: "12px 12px",
      }}
      className="relative w-full aspect-[16/10] p-3.5 bg-neutral-50/90 dark:bg-neutral-950 overflow-hidden flex items-center justify-center select-none"
    >
      {tpl.id === "mindmap" && (
        <svg viewBox="0 0 180 100" className="w-full h-full">
          <path d="M90 50 C68 50 60 27 42 27" fill="none" stroke="#94a3b8" strokeWidth="1.6" />
          <path d="M90 50 C68 50 60 73 42 73" fill="none" stroke="#94a3b8" strokeWidth="1.6" />
          <path d="M90 50 C112 50 120 27 138 27" fill="none" stroke="#2563eb" strokeWidth="1.8" />
          <path d="M90 50 C112 50 120 73 138 73" fill="none" stroke="#94a3b8" strokeWidth="1.6" />
          <rect x="64" y="38" width="52" height="24" rx="12" fill="#0f172a" />
          <rect x="75" y="48" width="30" height="4" rx="2" fill="#ffffff" />
          <rect x="8" y="18" width="36" height="18" rx="7" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.3" />
          <rect x="16" y="25.5" width="20" height="3" rx="1.5" fill="#64748b" />
          <rect x="8" y="64" width="36" height="18" rx="7" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.3" />
          <rect x="16" y="71.5" width="20" height="3" rx="1.5" fill="#64748b" />
          <rect x="136" y="18" width="36" height="18" rx="7" fill="#eff6ff" stroke="#2563eb" strokeWidth="1.4" />
          <rect x="144" y="25.5" width="20" height="3" rx="1.5" fill="#2563eb" />
          <rect x="136" y="64" width="36" height="18" rx="7" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.3" />
          <rect x="144" y="71.5" width="20" height="3" rx="1.5" fill="#64748b" />
        </svg>
      )}
      {tpl.id === "roadmap" && (
        <svg viewBox="0 0 180 100" className="w-full h-full">
          <line x1="28" y1="50" x2="152" y2="50" stroke="#cbd5e1" strokeWidth="2" strokeDasharray="4 3" />
          <rect x="10" y="34" width="46" height="32" rx="8" fill="#0f172a" />
          <circle cx="20" cy="45" r="2.8" fill="#3b82f6" />
          <rect x="27" y="43.5" width="20" height="3.2" rx="1.6" fill="#ffffff" />
          <rect x="18" y="54" width="28" height="2.8" rx="1.4" fill="#64748b" />
          <rect x="67" y="34" width="46" height="32" rx="8" fill="#ffffff" stroke="#2563eb" strokeWidth="1.5" />
          <circle cx="77" cy="45" r="2.8" fill="#2563eb" />
          <rect x="84" y="43.5" width="20" height="3.2" rx="1.6" fill="#0f172a" />
          <rect x="75" y="54" width="28" height="2.8" rx="1.4" fill="#cbd5e1" />
          <rect x="124" y="34" width="46" height="32" rx="8" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.3" />
          <rect x="132" y="43.5" width="24" height="3.2" rx="1.6" fill="#64748b" />
          <rect x="132" y="54" width="20" height="2.8" rx="1.4" fill="#e2e8f0" />
        </svg>
      )}
      {tpl.id === "slides" && (
        <div className="w-full h-full grid grid-cols-3 gap-2 items-center px-0.5">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className={`aspect-[16/10] rounded-lg p-1.5 flex flex-col justify-between shadow-xs border ${
                idx === 0
                  ? "bg-neutral-900 border-neutral-800"
                  : "bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800"
              }`}
            >
              <span className={`w-2/3 h-1.5 rounded-full ${idx === 0 ? "bg-white/90" : "bg-neutral-800 dark:bg-neutral-200"}`} />
              <div className="space-y-1">
                <span className={`block w-full h-1 rounded-full ${idx === 0 ? "bg-white/25" : "bg-neutral-200 dark:bg-neutral-700"}`} />
                <span className={`block w-3/4 h-1 rounded-full ${idx === 0 ? "bg-white/25" : "bg-neutral-200 dark:bg-neutral-700"}`} />
              </div>
              <span className={`self-end text-[7px] font-mono ${idx === 0 ? "text-blue-400" : "text-neutral-400"}`}>0{idx + 1}</span>
            </div>
          ))}
        </div>
      )}
      {tpl.id === "architecture" && (
        <svg viewBox="0 0 180 100" className="w-full h-full">
          <line x1="90" y1="30" x2="90" y2="42" stroke="#94a3b8" strokeWidth="1.6" />
          <line x1="90" y1="64" x2="54" y2="74" stroke="#94a3b8" strokeWidth="1.6" />
          <line x1="90" y1="64" x2="126" y2="74" stroke="#94a3b8" strokeWidth="1.6" />
          <rect x="52" y="10" width="76" height="20" rx="6" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.4" />
          <rect x="70" y="18.5" width="40" height="3.2" rx="1.6" fill="#475569" />
          <rect x="44" y="42" width="92" height="22" rx="6" fill="#0f172a" />
          <rect x="64" y="51" width="52" height="4" rx="2" fill="#3b82f6" />
          <rect x="24" y="74" width="56" height="18" rx="6" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.4" />
          <rect x="38" y="81.5" width="28" height="3" rx="1.5" fill="#64748b" />
          <rect x="100" y="74" width="56" height="18" rx="6" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.4" />
          <rect x="114" y="81.5" width="28" height="3" rx="1.5" fill="#64748b" />
        </svg>
      )}
      {tpl.id === "flowchart" && (
        <svg viewBox="0 0 180 100" className="w-full h-full">
          <line x1="48" y1="50" x2="72" y2="50" stroke="#94a3b8" strokeWidth="1.7" />
          <line x1="108" y1="50" x2="132" y2="30" stroke="#2563eb" strokeWidth="1.7" />
          <line x1="108" y1="50" x2="132" y2="70" stroke="#94a3b8" strokeWidth="1.7" />
          <rect x="10" y="38" width="38" height="24" rx="12" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.4" />
          <rect x="19" y="48.5" width="20" height="3" rx="1.5" fill="#475569" />
          <polygon points="90,30 110,50 90,70 70,50" fill="#0f172a" />
          <rect x="83" y="48.5" width="14" height="3" rx="1.5" fill="#ffffff" />
          <rect x="132" y="19" width="38" height="22" rx="6" fill="#eff6ff" stroke="#2563eb" strokeWidth="1.4" />
          <rect x="141" y="28.5" width="20" height="3" rx="1.5" fill="#2563eb" />
          <rect x="132" y="59" width="38" height="22" rx="6" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.4" />
          <rect x="141" y="68.5" width="20" height="3" rx="1.5" fill="#64748b" />
        </svg>
      )}
      {tpl.id === "kanban" && (
        <div className="w-full h-full grid grid-cols-3 gap-1.5 px-1">
          {[0, 1, 2].map((idx) => (
            <div
              key={idx}
              className="rounded-lg bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 p-1.5 flex flex-col gap-1.5"
            >
              <span className={`w-2/3 h-1.5 rounded-full ${idx === 1 ? "bg-blue-600" : "bg-neutral-300 dark:bg-neutral-700"}`} />
              <div className="h-4 rounded bg-neutral-100 dark:bg-neutral-800 border border-neutral-200/70 dark:border-neutral-700" />
              <div className="h-4 rounded bg-neutral-100/70 dark:bg-neutral-800/70 border border-neutral-200/50 dark:border-neutral-700/60" />
            </div>
          ))}
        </div>
      )}
      {tpl.id === "swot" && (
        <div className="w-full h-full grid grid-cols-2 grid-rows-2 gap-1.5 px-2">
          {[
            { letter: "S", active: true },
            { letter: "W", active: false },
            { letter: "O", active: false },
            { letter: "T", active: false },
          ].map((q) => (
            <div
              key={q.letter}
              className={`rounded-lg border p-1.5 flex flex-col justify-between ${
                q.active
                  ? "bg-neutral-900 border-neutral-800 text-white"
                  : "bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300"
              }`}
            >
              <span className="text-[8px] font-bold tracking-wider">{q.letter}</span>
              <span className={`w-3/4 h-1 rounded-full ${q.active ? "bg-blue-400" : "bg-neutral-200 dark:bg-neutral-700"}`} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const WhiteboardHome: React.FC<WhiteboardHomeProps> = ({ onOpenWhiteboard }) => {
  const [whiteboards, setWhiteboards] = useState<WhiteboardSummary[] | null>(null);
  const [legacyMindmaps, setLegacyMindmaps] = useState<MindmapSummary[]>([]);
  const [migratingMindmapId, setMigratingMindmapId] = useState<string | null>(null);
  const [infoItem, setInfoItem] = useState<{ id: string; name: string } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<WhiteboardTemplateCategory>("all");

  const refresh = useCallback(() => {
    invoke<WhiteboardSummary[]>("list_whiteboards")
      .then((list) => {
        setWhiteboards(list);
        const migratedIds = new Set(list.map((w) => w.id));
        invoke<MindmapSummary[]>("list_mindmaps")
          .then((mms) => setLegacyMindmaps(mms.filter((m) => !migratedIds.has(migratedWhiteboardIdForMindmap(m.id)))))
          .catch(() => setLegacyMindmaps([]));
      })
      .catch((err) => {
        console.error("Failed to list whiteboards:", err);
        setError(err instanceof Error ? err.message : String(err));
        setWhiteboards([]);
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

  const handleCreate = useCallback(
    async (template: WhiteboardTemplateId = "blank") => {
      setIsCreating(true);
      setError(null);
      try {
        const id = crypto.randomUUID();
        const existingCount = whiteboards?.length ?? 0;
        const meta = WHITEBOARD_TEMPLATES.find((t) => t.id === template);
        const title = template === "blank" ? `Whiteboard ${existingCount + 1}` : `${meta?.name ?? "Whiteboard"} ${existingCount + 1}`;
        const doc = createWhiteboardFromTemplate(id, title, template);
        await invoke("create_whiteboard", { id, name: doc.name, json: JSON.stringify(doc) });
        onOpenWhiteboard(id);
      } catch (err) {
        console.error("Failed to create whiteboard:", err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsCreating(false);
      }
    },
    [whiteboards, onOpenWhiteboard]
  );

  const handleOpenLegacyMindmap = useCallback(
    async (mindmap: MindmapSummary) => {
      setMigratingMindmapId(mindmap.id);
      setError(null);
      try {
        const wbId = await openOrMigrateLegacyMindmap(mindmap.id);
        onOpenWhiteboard(wbId);
      } catch (err) {
        console.error("Failed to import legacy mindmap:", err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setMigratingMindmapId(null);
      }
    },
    [onOpenWhiteboard]
  );

  const handleDeleteWhiteboard = useCallback(async (id: string): Promise<void> => {
    try {
      await invoke("delete_whiteboard", { id });
      setOpenMenuId(null);
      setConfirmDeleteId(null);
      setWhiteboards((prev) => prev?.filter((b) => b.id !== id) ?? prev);
    } catch (err) {
      console.error("Failed to delete whiteboard:", err);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleDuplicateWhiteboard = useCallback(
    async (whiteboard: WhiteboardSummary): Promise<void> => {
      setDuplicatingId(whiteboard.id);
      setOpenMenuId(null);
      setConfirmDeleteId(null);
      try {
        const newId = crypto.randomUUID();
        await invoke("duplicate_whiteboard", { sourceId: whiteboard.id, newId });
        const json = await invoke<string>("load_whiteboard", { id: newId });
        const doc = JSON.parse(json);
        doc.id = newId;
        doc.name = `${whiteboard.name || "Untitled whiteboard"} copy`;
        const now = new Date().toISOString();
        doc.createdAt = now;
        doc.updatedAt = now;
        await invoke("save_whiteboard", { id: newId, json: JSON.stringify(doc) });
        refresh();
      } catch (err) {
        console.error("Failed to duplicate whiteboard:", err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setDuplicatingId(null);
      }
    },
    [refresh]
  );

  const starterTemplates = useMemo(
    () =>
      WHITEBOARD_TEMPLATES.filter((t) => t.id !== "blank").filter(
        (t) => activeCategory === "all" || TEMPLATE_CATEGORY_MAP[t.id] === activeCategory
      ),
    [activeCategory]
  );

  const filteredBoards = useMemo(() => {
    if (!whiteboards) return [];
    const query = searchQuery.trim().toLowerCase();
    return query ? whiteboards.filter((w) => (w.name || "Untitled whiteboard").toLowerCase().includes(query)) : whiteboards;
  }, [whiteboards, searchQuery]);

  return (
    <div className="relative flex flex-col items-center h-full w-full overflow-y-auto bg-[#f8f9fb] dark:bg-[#0b0c0f] px-6 md:px-10 py-7">
      <div className="w-full max-w-6xl flex flex-col gap-8 pb-10">
        {/* Clean Monochrome Editorial Hero */}
        <section className="relative rounded-2xl border border-neutral-200/90 dark:border-white/[0.08] bg-white dark:bg-[#121318] p-6 md:p-7 shadow-[0_1px_3px_rgba(0,0,0,0.04)] dark:shadow-[0_12px_36px_-18px_rgba(0,0,0,0.65)]">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
            <div className="flex items-start gap-4">
              <div className="shrink-0 w-11 h-11 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-950 flex items-center justify-center shadow-xs">
                <IoGitNetworkOutline size={21} />
              </div>
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-lg font-semibold tracking-tight text-neutral-950 dark:text-white">Whiteboard &amp; Mind Maps</h1>
                  <span className="px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-neutral-100 dark:bg-white/[0.07] text-neutral-600 dark:text-neutral-300 border border-neutral-200/70 dark:border-white/[0.06]">
                    Infinite Canvas · Slides · STEM
                  </span>
                </div>
                <p className="text-[13px] text-neutral-500 dark:text-neutral-400 mt-1 max-w-xl leading-relaxed">
                  Sketch system diagrams, flowcharts, mind maps, equations, charts, and slide decks — then send straight to Design or Video Studio.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreate("blank")}
                className="flex items-center gap-1.5 h-9 px-4 rounded-xl bg-neutral-900 hover:bg-neutral-800 dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-neutral-950 text-xs font-semibold shadow-xs transition-colors disabled:opacity-50"
              >
                <IoAdd size={16} /> {isCreating ? "Creating…" : "New whiteboard"}
              </button>
              <button
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreate("mindmap")}
                className="flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-neutral-200 dark:border-white/12 bg-white dark:bg-white/[0.04] hover:bg-neutral-50 dark:hover:bg-white/[0.08] text-neutral-800 dark:text-neutral-200 text-xs font-medium transition-colors disabled:opacity-50"
              >
                <IoMapOutline size={14} className="text-neutral-500 dark:text-neutral-400" />
                Mind Map
              </button>
            </div>
          </div>

          {/* Restrained Monochrome Quick Start Strip */}
          <div className="mt-5 pt-4 border-t border-neutral-100 dark:border-white/[0.06] flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-medium text-neutral-400 dark:text-neutral-500 mr-1.5">
              Quick start
            </span>
            {WHITEBOARD_TEMPLATES.filter((t) => t.id !== "blank").map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreate(tpl.id)}
                className="px-2.5 py-1 rounded-lg bg-neutral-50 dark:bg-white/[0.04] hover:bg-neutral-100 dark:hover:bg-white/[0.09] border border-neutral-200/80 dark:border-white/[0.08] hover:border-neutral-300 dark:hover:border-white/20 text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-colors disabled:opacity-50"
              >
                {tpl.name}
              </button>
            ))}
          </div>
          {error && <p className="mt-3 text-red-500 dark:text-red-400 text-xs">{error}</p>}
        </section>

        {/* Categorized Starter Templates */}
        <section className="flex flex-col gap-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-white tracking-tight">Start from a template</h2>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">Interactive nodes, auto-routed connectors, and slide frames</p>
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

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {starterTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                disabled={isCreating}
                onClick={() => void handleCreate(tpl.id)}
                className="group relative flex flex-col rounded-xl overflow-hidden bg-white dark:bg-[#121318] border border-neutral-200/90 dark:border-white/[0.08] hover:border-blue-500/70 dark:hover:border-blue-500/70 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-md hover:-translate-y-0.5 text-left transition-all disabled:opacity-50"
              >
                <div className="relative overflow-hidden border-b border-neutral-100 dark:border-white/[0.06]">
                  <WhiteboardTemplatePreview tpl={tpl} />
                  <div className="absolute inset-0 bg-neutral-950/0 group-hover:bg-neutral-950/12 transition-colors flex items-center justify-center">
                    <span className="opacity-0 group-hover:opacity-100 translate-y-1 group-hover:translate-y-0 transition-all px-3 py-1 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-950 text-[11px] font-semibold shadow-md">
                      Use template →
                    </span>
                  </div>
                </div>
                <div className="px-3.5 py-2.5 flex flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100 truncate">{tpl.name}</span>
                    {tpl.badge && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-white/[0.07] text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                        {tpl.badge}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-neutral-400 dark:text-neutral-500 line-clamp-1">{tpl.tagline}</span>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Legacy Mind Maps Migration Strip */}
        {legacyMindmaps.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
              Previous mind maps (click to open in Whiteboard)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {legacyMindmaps.map((mm) => (
                <button
                  key={mm.id}
                  type="button"
                  disabled={migratingMindmapId === mm.id}
                  onClick={() => void handleOpenLegacyMindmap(mm)}
                  className="flex items-center gap-2.5 px-3.5 py-3 rounded-xl bg-white dark:bg-[#121318] border border-dashed border-neutral-300 dark:border-white/15 hover:border-blue-500 hover:shadow-xs text-left transition-all disabled:opacity-50"
                >
                  <IoMapOutline size={17} className="text-blue-600 dark:text-blue-400 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-neutral-800 dark:text-neutral-100 truncate">
                      {migratingMindmapId === mm.id ? "Importing…" : mm.name || "Untitled mind map"}
                    </p>
                    <p className="text-[11px] text-neutral-400 dark:text-neutral-500">{formatUpdatedAt(mm.updated_at)}</p>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Your Whiteboards Grid */}
        {whiteboards && whiteboards.length > 0 && (
          <section className="flex flex-col gap-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-neutral-900 dark:text-white tracking-tight">Your whiteboards</h2>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-neutral-200/70 dark:bg-white/[0.07] text-neutral-600 dark:text-neutral-400">
                  {whiteboards.length}
                </span>
              </div>
              {whiteboards.length > 3 && (
                <div className="relative w-full sm:w-64">
                  <IoSearchOutline size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search whiteboards…"
                    className="w-full h-8.5 pl-8.5 pr-3 rounded-xl border border-neutral-200 dark:border-white/10 bg-white dark:bg-[#121318] text-xs text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-500 transition-colors"
                  />
                </div>
              )}
            </div>

            {filteredBoards.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-200 dark:border-white/10 py-10 text-center text-sm text-neutral-400 dark:text-neutral-500">
                No whiteboards match "{searchQuery.trim()}"
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {filteredBoards.map((whiteboard) => (
                  <div
                    key={whiteboard.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onOpenWhiteboard(whiteboard.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenWhiteboard(whiteboard.id);
                      }
                    }}
                    className="group relative flex flex-col rounded-xl bg-white dark:bg-[#121318] border border-neutral-200/90 dark:border-white/[0.08] hover:border-blue-500/70 dark:hover:border-blue-500/70 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-md hover:-translate-y-0.5 text-left transition-all cursor-pointer"
                  >
                    <div className="absolute top-2 right-2 z-10">
                      <button
                        type="button"
                        title="Whiteboard options"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                          setOpenMenuId((prev) => (prev === whiteboard.id ? null : whiteboard.id));
                        }}
                        className={`p-1.5 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-sm text-white transition-opacity ${
                          openMenuId === whiteboard.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                        }`}
                      >
                        <IoEllipsisVertical size={13} />
                      </button>

                      {openMenuId === whiteboard.id && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute right-0 top-full mt-1.5 w-44 bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded-xl shadow-xl overflow-hidden py-1"
                        >
                          <button
                            type="button"
                            onClick={() => void handleDuplicateWhiteboard(whiteboard)}
                            disabled={duplicatingId === whiteboard.id}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-50"
                          >
                            <IoCopyOutline size={14} />
                            {duplicatingId === whiteboard.id ? "Duplicating…" : "Duplicate whiteboard"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setInfoItem({ id: whiteboard.id, name: whiteboard.name || "Untitled whiteboard" });
                              setOpenMenuId(null);
                            }}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                          >
                            <IoInformationCircleOutline size={14} />
                            Whiteboard info
                          </button>
                          <div className="my-1 border-t border-neutral-100 dark:border-neutral-700/70" />
                          <button
                            type="button"
                            onClick={() => (confirmDeleteId === whiteboard.id ? void handleDeleteWhiteboard(whiteboard.id) : setConfirmDeleteId(whiteboard.id))}
                            className="w-full flex items-center gap-2 text-left px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
                          >
                            <IoTrashOutline size={14} />
                            {confirmDeleteId === whiteboard.id ? "Confirm delete?" : "Delete whiteboard"}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="aspect-video rounded-t-xl overflow-hidden bg-neutral-100 dark:bg-neutral-900 flex items-center justify-center border-b border-neutral-100 dark:border-white/[0.06]">
                      {whiteboard.thumbnail_path ? (
                        <img
                          src={convertFileSrc(whiteboard.thumbnail_path)}
                          alt=""
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-neutral-300 dark:text-neutral-600">
                          <IoGitNetworkOutline size={22} />
                          <span className="text-[10px]">Blank canvas</span>
                        </div>
                      )}
                    </div>
                    <div className="px-3.5 py-2.5">
                      <p className="text-xs font-semibold text-neutral-900 dark:text-neutral-100 truncate">{whiteboard.name || "Untitled whiteboard"}</p>
                      <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">{formatUpdatedAt(whiteboard.updated_at)}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {infoItem && (
        <FileInfoModal item={{ kind: "whiteboard", id: infoItem.id }} fileName={infoItem.name} onClose={() => setInfoItem(null)} />
      )}
    </div>
  );
};

export default WhiteboardHome;
