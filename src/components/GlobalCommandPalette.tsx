// components/GlobalCommandPalette.tsx
//
// App-wide Ctrl+K command palette for jumping to any workspace, recording action, or recent
// library file / Doc / Whiteboard / Design. Yields to specialized Ctrl+K palettes when the user
// is inside the Video Editor timeline (ToolSearch), Whiteboard editor, or Docs editor.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  IoDocumentTextOutline,
  IoFolderOutline,
  IoGitNetworkOutline,
  IoImagesOutline,
  IoSearchOutline,
} from "react-icons/io5";
import type { HomeItem } from "../utils/homeLibraryItems";

export const OPEN_COMMAND_PALETTE_EVENT = "briefcast:open-command-palette";

export interface GlobalCommandAction {
  id: string;
  label: string;
  subtitle?: string;
  keywords?: string;
  category: "Create" | "Record" | "Navigate" | "Tools";
  icon: React.ReactNode;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface GlobalCommandPaletteProps {
  enabled: boolean;
  actions: GlobalCommandAction[];
  items: HomeItem[];
  onOpenItem: (item: HomeItem) => void;
}

type PaletteEntry =
  | {
      kind: "action";
      id: string;
      label: string;
      subtitle?: string;
      category: string;
      searchText: string;
      icon: React.ReactNode;
      shortcut?: string;
      disabled?: boolean;
      run: () => void;
    }
  | {
      kind: "item";
      id: string;
      label: string;
      subtitle: string;
      category: string;
      searchText: string;
      icon: React.ReactNode;
      run: () => void;
    };

const isEditable = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable ||
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT");

function itemBadge(kind: HomeItem["kind"]): { label: string; icon: React.ReactNode } {
  switch (kind) {
    case "doc":
      return { label: "Document", icon: <IoDocumentTextOutline size={15} className="text-blue-400" /> };
    case "whiteboard":
    case "mindmap":
      return { label: "Whiteboard", icon: <IoGitNetworkOutline size={15} className="text-violet-400" /> };
    case "board":
      return { label: "Design", icon: <IoImagesOutline size={15} className="text-pink-400" /> };
    default:
      return { label: "Library file", icon: <IoFolderOutline size={15} className="text-neutral-400" /> };
  }
}

export function rankPaletteEntries<T extends { label: string; searchText: string }>(
  entries: T[],
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const words = q.split(/\s+/);
  const scored: [number, T][] = [];
  for (const e of entries) {
    const labelLower = e.label.toLowerCase();
    const hay = e.searchText.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    let score = 3;
    if (labelLower.startsWith(q)) score = 0;
    else if (labelLower.includes(q)) score = 1;
    else if (words.every((w) => labelLower.includes(w))) score = 2;
    scored.push([score, e]);
  }
  return scored.sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

const GlobalCommandPalette: React.FC<GlobalCommandPaletteProps> = ({
  enabled,
  actions,
  items,
  onOpenItem,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const openPalette = useCallback(() => {
    setQuery("");
    setHighlight(0);
    setOpen(true);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!enabled) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "k" &&
        !isEditable(e.target)
      ) {
        e.preventDefault();
        setOpen((prev) => {
          if (!prev) {
            setQuery("");
            setHighlight(0);
          }
          return !prev;
        });
      }
    };
    const onCustomOpen = () => openPalette();
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, onCustomOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, onCustomOpen);
    };
  }, [enabled, openPalette]);

  useEffect(() => {
    if (!enabled && open) setOpen(false);
  }, [enabled, open]);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const allEntries = useMemo<PaletteEntry[]>(() => {
    const actionEntries: PaletteEntry[] = actions.map((a) => ({
      kind: "action",
      id: `action:${a.id}`,
      label: a.label,
      subtitle: a.subtitle,
      category: a.category,
      searchText: `${a.label} ${a.subtitle ?? ""} ${a.keywords ?? ""} ${a.category}`,
      icon: a.icon,
      shortcut: a.shortcut,
      disabled: a.disabled,
      run: a.onSelect,
    }));
    const itemEntries: PaletteEntry[] = items.slice(0, 60).map((item) => {
      const badge = itemBadge(item.kind);
      return {
        kind: "item",
        id: `item:${item.key}`,
        label: item.name,
        subtitle: badge.label,
        category: "Recent & Library",
        searchText: `${item.name} ${badge.label} ${item.kind}`,
        icon: badge.icon,
        run: () => onOpenItem(item),
      };
    });
    return [...actionEntries, ...itemEntries];
  }, [actions, items, onOpenItem]);

  const results = useMemo(() => {
    const ranked = rankPaletteEntries(allEntries, query);
    return query.trim() ? ranked.slice(0, 24) : ranked.slice(0, 18);
  }, [allEntries, query]);

  useEffect(() => {
    setHighlight((h) => (results.length === 0 ? 0 : Math.min(h, results.length - 1)));
  }, [results.length]);

  const runEntry = (entry: PaletteEntry | undefined) => {
    if (!entry || (entry.kind === "action" && entry.disabled)) return;
    setOpen(false);
    requestAnimationFrame(() => entry.run());
  };

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-start justify-center pt-[14vh] bg-black/45 backdrop-blur-[2px]"
      onPointerDown={() => setOpen(false)}
    >
      <div
        role="dialog"
        aria-label="Command palette"
        className="w-[500px] max-w-[calc(100vw-32px)] rounded-xl bg-white dark:bg-neutral-900 ring-1 ring-black/10 dark:ring-white/10 shadow-2xl overflow-hidden"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-3.5 h-12 border-b border-gray-200 dark:border-white/10">
          <IoSearchOutline size={17} className="text-gray-400 dark:text-white/45 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            placeholder="Jump to a workspace, record, or open a recent file…"
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlight((h) => Math.min(Math.max(0, results.length - 1), h + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlight((h) => Math.max(0, h - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runEntry(results[highlight]);
              }
            }}
            className="flex-1 min-w-0 bg-transparent text-[13px] text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-white/35 outline-none"
          />
          <kbd className="text-[10px] text-gray-400 dark:text-white/40 px-1.5 py-0.5 rounded bg-gray-100 dark:bg-white/[0.06] border border-gray-200 dark:border-white/10">
            Esc
          </kbd>
        </div>
        <div className="max-h-[52vh] overflow-y-auto py-1.5">
          {results.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12px] text-gray-400 dark:text-white/45">
              No actions or library items match "{query}".
            </div>
          ) : (
            results.map((entry, idx) => {
              const prevCategory = idx > 0 ? results[idx - 1].category : null;
              const showHeader = entry.category !== prevCategory;
              const active = idx === highlight;
              const disabled = entry.kind === "action" && entry.disabled;
              return (
                <React.Fragment key={entry.id}>
                  {showHeader && (
                    <div className="px-3.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-400 dark:text-white/35">
                      {entry.category}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    onMouseEnter={() => setHighlight(idx)}
                    onClick={() => runEntry(entry)}
                    className={`w-full flex items-center gap-2.5 px-3.5 py-2 text-left transition-colors ${
                      active
                        ? "bg-blue-500/12 dark:bg-blue-500/20 text-gray-900 dark:text-white"
                        : "text-gray-700 dark:text-white/80 hover:bg-gray-100 dark:hover:bg-white/[0.05]"
                    } disabled:opacity-40`}
                  >
                    <span className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md bg-gray-100 dark:bg-white/[0.06]">
                      {entry.icon}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-[12.5px] font-medium truncate">{entry.label}</div>
                      {entry.subtitle && (
                        <div className="text-[11px] text-gray-400 dark:text-white/45 truncate">
                          {entry.subtitle}
                        </div>
                      )}
                    </div>
                    {entry.kind === "action" && entry.shortcut && (
                      <kbd className="shrink-0 text-[10px] text-gray-400 dark:text-white/40 px-1.5 py-0.5 rounded bg-gray-100 dark:bg-white/[0.06]">
                        {entry.shortcut}
                      </kbd>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
        <div className="flex items-center justify-between px-3.5 py-2 border-t border-gray-200 dark:border-white/10 text-[10.5px] text-gray-400 dark:text-white/40 bg-gray-50/70 dark:bg-white/[0.02]">
          <span>↑↓ navigate · Enter open</span>
          <span>Ctrl+K anywhere</span>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default GlobalCommandPalette;
