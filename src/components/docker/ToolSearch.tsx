// components/docker/ToolSearch.tsx
//
// "Find a tool": Ctrl+K (or the toolbar's search button) opens a box that searches every tool on
// the editor toolbar — both visible toolbar buttons (read off their titles) and grouped/sub-tab
// tools passed via `extraTools` (such as AI Voice, Record Voiceover, Clip tools, Overlays, and
// Snapshots) — and runs the one picked via Enter or click.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IoSearchOutline } from "react-icons/io5";

export interface ExtraToolEntry {
  id: string;
  title: string;
  keywords?: string;
  category?: string;
  disabled?: boolean;
  onSelect: () => void;
}

interface ToolEntry {
  key: string;
  title: string;
  searchText: string;
  category?: string;
  disabled: boolean;
  run: () => void;
}

const isEditable = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");

// Every word of the query found somewhere in the title/keywords (any order), best matches first:
// a title starting with the query, then one with a word starting with it, then title match, then keyword match.
function rank(entries: ToolEntry[], query: string): ToolEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  const words = q.split(/\s+/);
  const scored: [number, ToolEntry][] = [];
  const wordRegex = new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
  for (const e of entries) {
    const t = e.title.toLowerCase();
    const hay = e.searchText.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const score = t.startsWith(q) ? 0 : wordRegex.test(t) ? 1 : t.includes(q) ? 2 : 3;
    scored.push([score, e]);
  }
  return scored.sort((a, b) => a[0] - b[0]).map(([, e]) => e);
}

const ToolSearch: React.FC<{
  toolbarRef: React.RefObject<HTMLElement | null>;
  extraTools?: ExtraToolEntry[];
}> = ({ toolbarRef, extraTools }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [entries, setEntries] = useState<ToolEntry[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const extraToolsRef = useRef(extraTools);
  extraToolsRef.current = extraTools;

  const show = () => {
    const toolbar = toolbarRef.current;
    const seen = new Set<string>();
    const found: ToolEntry[] = [];

    // Explicit extraTools come first so grouped dropdown items and sub-tabs (AI Voice, Voiceover,
    // Crop, Effects, Blur, etc.) carry rich keywords & category tags.
    for (const extra of extraToolsRef.current ?? []) {
      const title = extra.title.trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        key: `extra:${extra.id}`,
        title,
        searchText: `${title} ${extra.keywords ?? ""} ${extra.category ?? ""}`,
        category: extra.category,
        disabled: Boolean(extra.disabled),
        run: extra.onSelect,
      });
    }

    if (toolbar) {
      toolbar.querySelectorAll<HTMLButtonElement>("button[title]").forEach((button) => {
        const title = button.title.trim();
        if (!title || button.dataset.toolSearch !== undefined || button.dataset.toolGroup !== undefined) return;
        const key = title.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        found.push({
          key: `btn:${title}`,
          title,
          searchText: title,
          disabled: button.disabled,
          run: () => button.click(),
        });
      });
    }

    setEntries(found);
    setQuery("");
    setHighlight(0);
    setOpen(true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k" && !isEditable(e.target)) {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const results = useMemo(() => rank(entries, query), [entries, query]);
  const run = (entry: ToolEntry | undefined) => {
    if (!entry || entry.disabled) return;
    setOpen(false);
    // After the box closes, so a tool that opens a popover anchors cleanly.
    requestAnimationFrame(() => entry.run());
  };

  return (
    <>
      <button
        type="button"
        data-tool-search
        title="Find a tool (Ctrl+K)"
        onClick={show}
        className="shrink-0 flex items-center justify-center w-7 h-7 rounded text-neutral-300 hover:bg-neutral-700"
      >
        <IoSearchOutline size={15} />
      </button>
      {open &&
        createPortal(
          <div className="fixed inset-0 z-[10000] flex items-start justify-center pt-[15vh] bg-black/40" onPointerDown={() => setOpen(false)}>
            <div
              className="w-[460px] max-w-[calc(100vw-32px)] rounded-xl bg-neutral-900 ring-1 ring-white/10 shadow-2xl overflow-hidden"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-2 px-3 h-11 border-b border-white/10">
                <IoSearchOutline size={16} className="text-white/50 shrink-0" />
                <input
                  ref={inputRef}
                  value={query}
                  placeholder="Find a tool — AI voice, captions, crop, blur, snapshots…"
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlight(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setOpen(false);
                    else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setHighlight((h) => Math.min(Math.max(0, results.length - 1), h + 1));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setHighlight((h) => Math.max(0, h - 1));
                    } else if (e.key === "Enter") run(results[highlight]);
                  }}
                  className="flex-1 min-w-0 bg-transparent text-[13px] text-white placeholder:text-white/35 outline-none"
                />
                <kbd className="text-[10px] text-white/40 px-1.5 py-0.5 rounded bg-white/[0.06]">Esc</kbd>
              </div>
              <div className="max-h-[50vh] overflow-y-auto py-1">
                {results.length === 0 && (
                  <div className="px-4 py-3 text-[12px] text-white/45">No tool matches "{query}".</div>
                )}
                {results.map((entry, i) => (
                  <button
                    key={entry.key}
                    type="button"
                    disabled={entry.disabled}
                    onMouseEnter={() => setHighlight(i)}
                    onClick={() => run(entry)}
                    className={`w-full flex items-center justify-between gap-2 text-left px-4 py-1.5 text-[12px] ${
                      i === highlight ? "bg-blue-500/20 text-white" : "text-white/80"
                    } disabled:text-white/30`}
                  >
                    <span className="truncate">
                      {entry.title}
                      {entry.disabled && <span className="ml-2 text-[10px] text-white/30">not available right now</span>}
                    </span>
                    {entry.category && (
                      <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-white/45">
                        {entry.category}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};

export default ToolSearch;
