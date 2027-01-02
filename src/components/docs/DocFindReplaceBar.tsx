// components/docs/DocFindReplaceBar.tsx
//
// The Ctrl+F overlay bar - reads docFindReplace.ts's plugin state directly off `editor.state`
// rather than mirroring it into its own React state, since DocsEditor.tsx's useEditor already
// re-renders this component's parent on every transaction (see that extension's own header
// comment). Docked under the toolbar, not a floating popover, so it reads as "a mode the whole
// editor is in" the way a browser's own find bar does.
import React, { useEffect, useRef } from "react";
import type { Editor } from "@tiptap/core";
import { IoChevronDown, IoChevronUp, IoClose } from "react-icons/io5";
import { DocFindReplacePluginKey } from "../../utils/docFindReplace";

interface DocFindReplaceBarProps {
  editor: Editor;
  scrollerRef?: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
}

const DocFindReplaceBar: React.FC<DocFindReplaceBarProps> = ({ editor, scrollerRef, onClose }) => {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pluginState = DocFindReplacePluginKey.getState(editor.state);
  const [replaceValue, setReplaceValue] = React.useState("");
  const [showReplace, setShowReplace] = React.useState(false);
  // Incremented on explicit Next/Prev/Enter clicks so even a single-match query (where
  // activeIndex stays 0) scrolls back to the match if the user scrolled away.
  const [navSeq, setNavSeq] = React.useState(0);

  useEffect(() => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, []);

  const query = pluginState?.query ?? "";
  const matches = pluginState?.matches ?? [];
  const matchCount = matches.length;
  const activeIndex = pluginState?.activeIndex ?? -1;
  const activeMatch = activeIndex >= 0 ? matches[activeIndex] : undefined;

  useEffect(() => {
    if (!query || !activeMatch) return;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      // Wait one frame for ProseMirror to paint the updated `.doc-search-match-active` span.
      raf2 = requestAnimationFrame(() => {
        const activeEl = editor.view.dom.querySelector<HTMLElement>(".doc-search-match-active");
        let matchTop: number | null = null;
        let matchBottom: number | null = null;

        if (activeEl) {
          const rect = activeEl.getBoundingClientRect();
          if (rect.height > 0 || rect.width > 0) {
            matchTop = rect.top;
            matchBottom = rect.bottom;
          }
        }
        if (matchTop === null || matchBottom === null) {
          try {
            const coords = editor.view.coordsAtPos(activeMatch.from);
            matchTop = coords.top;
            matchBottom = coords.bottom;
          } catch {
            return;
          }
        }

        const scroller = scrollerRef?.current;
        if (scroller) {
          const box = scroller.getBoundingClientRect();
          // Leave headroom for the sticky horizontal ruler at the top and comfortable padding below.
          const topMargin = 72;
          const bottomMargin = 56;
          const alreadyInView =
            matchTop >= box.top + topMargin && matchBottom <= box.bottom - bottomMargin;
          if (!alreadyInView) {
            const matchMid = (matchTop + matchBottom) / 2;
            const targetTop = Math.max(
              0,
              scroller.scrollTop + (matchMid - box.top) - box.height / 2
            );
            scroller.scrollTo({ top: targetTop, behavior: "smooth" });
          }
        } else if (activeEl) {
          const rect = activeEl.getBoundingClientRect();
          const alreadyInView = rect.top >= 72 && rect.bottom <= window.innerHeight - 56;
          if (!alreadyInView) {
            activeEl.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
          }
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [editor, scrollerRef, query, activeIndex, activeMatch?.from, activeMatch?.to, navSeq]);

  const handleFindNext = () => {
    editor.commands.findNext();
    setNavSeq((n) => n + 1);
  };

  const handleFindPrevious = () => {
    editor.commands.findPrevious();
    setNavSeq((n) => n + 1);
  };

  const handleClose = () => {
    editor.commands.clearSearch();
    onClose();
  };

  return (
    <div
      className="shrink-0 flex flex-col gap-1.5 px-3 py-2 border-b border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 print:hidden"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          handleClose();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <input
          ref={searchInputRef}
          value={query}
          onChange={(e) => editor.commands.setSearchQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.shiftKey) handleFindPrevious();
              else handleFindNext();
            }
          }}
          placeholder="Find in document"
          className="w-56 px-2 py-1 text-sm rounded border border-neutral-200 dark:border-neutral-700 bg-transparent outline-none text-neutral-800 dark:text-neutral-100"
        />
        <span className="text-xs text-neutral-400 dark:text-neutral-500 w-16 shrink-0 tabular-nums">
          {query.length === 0 ? "" : matchCount === 0 ? "0 of 0" : `${activeIndex + 1} of ${matchCount}`}
        </span>
        <button
          type="button"
          data-tip="Previous match"
          disabled={matchCount === 0}
          onClick={handleFindPrevious}
          className="p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
        >
          <IoChevronUp size={14} />
        </button>
        <button
          type="button"
          data-tip="Next match"
          disabled={matchCount === 0}
          onClick={handleFindNext}
          className="p-1.5 rounded-md text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
        >
          <IoChevronDown size={14} />
        </button>
        <button
          type="button"
          onClick={() => setShowReplace((v) => !v)}
          className="text-xs text-neutral-500 dark:text-neutral-400 hover:underline"
        >
          {showReplace ? "Hide replace" : "Replace"}
        </button>
        <button
          type="button"
          data-tip="Close" data-tip-kbd="Esc"
          onClick={handleClose}
          className="ml-auto p-1.5 rounded-md text-neutral-500 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800"
        >
          <IoClose size={16} />
        </button>
      </div>

      {showReplace && (
        <div className="flex items-center gap-2">
          <input
            value={replaceValue}
            onChange={(e) => setReplaceValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                editor.commands.replaceActive(replaceValue);
              }
            }}
            placeholder="Replace with"
            className="w-56 px-2 py-1 text-sm rounded border border-neutral-200 dark:border-neutral-700 bg-transparent outline-none text-neutral-800 dark:text-neutral-100"
          />
          <button
            type="button"
            disabled={activeIndex < 0}
            onClick={() => editor.commands.replaceActive(replaceValue)}
            className="px-2.5 py-1 text-xs rounded-md border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
          >
            Replace
          </button>
          <button
            type="button"
            disabled={matchCount === 0}
            onClick={() => editor.commands.replaceAll(replaceValue)}
            className="px-2.5 py-1 text-xs rounded-md border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40"
          >
            Replace all
          </button>
        </div>
      )}
    </div>
  );
};

export default DocFindReplaceBar;
