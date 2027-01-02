// components/pdf/PdfSearchBar.tsx
//
// Sleek floating Ctrl+F search bar for PdfAnnotator: searches incrementally across every page,
// displays match counts ("3 / 18"), supports Enter / Shift+Enter / Escape navigation, and keeps
// the PDF canvas responsive on 100+ page documents.
import React, { useEffect, useRef } from "react";
import { IoChevronDown, IoChevronUp, IoClose, IoSearch } from "react-icons/io5";

interface PdfSearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  matchCount: number;
  activeMatchIndex: number; // 0-based, or -1 if none
  searching: boolean;
  onNext: () => void;
  onPrev: () => void;
  onClose: () => void;
}

const PdfSearchBar: React.FC<PdfSearchBarProps> = ({
  query,
  onQueryChange,
  matchCount,
  activeMatchIndex,
  searching,
  onNext,
  onPrev,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const hasQuery = query.trim().length > 0;
  const counterLabel = !hasQuery
    ? ""
    : searching && matchCount === 0
    ? "Searching…"
    : matchCount === 0
    ? "No matches"
    : `${activeMatchIndex + 1} / ${matchCount}${searching ? "+" : ""}`;

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className="fixed top-4 left-1/2 -translate-x-1/2 z-[75] flex items-center gap-1.5 pl-3 pr-1.5 py-1.5 rounded-full bg-white/95 dark:bg-neutral-900/95 backdrop-blur-xl shadow-[0_10px_32px_rgba(0,0,0,0.18)] ring-1 ring-black/10 dark:ring-white/15 text-neutral-800 dark:text-neutral-100 print:hidden"
    >
      <IoSearch size={14} className="text-neutral-400 shrink-0" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
        placeholder="Find in PDF…"
        className="w-44 sm:w-56 bg-transparent text-xs text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 focus:outline-none"
      />
      {counterLabel && (
        <span
          className={`text-[11px] tabular-nums whitespace-nowrap px-1.5 ${
            matchCount === 0 && !searching
              ? "text-red-500 dark:text-red-400"
              : "text-neutral-500 dark:text-neutral-400"
          }`}
        >
          {counterLabel}
        </span>
      )}
      <div className="w-px h-4 bg-black/10 dark:bg-white/15" />
      <button
        type="button"
        disabled={matchCount === 0}
        onClick={onPrev}
        title="Previous match (Shift+Enter)"
        aria-label="Previous match"
        className="w-6 h-6 inline-flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 transition-colors"
      >
        <IoChevronUp size={14} />
      </button>
      <button
        type="button"
        disabled={matchCount === 0}
        onClick={onNext}
        title="Next match (Enter)"
        aria-label="Next match"
        className="w-6 h-6 inline-flex items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 transition-colors"
      >
        <IoChevronDown size={14} />
      </button>
      <button
        type="button"
        onClick={onClose}
        title="Close search (Esc)"
        aria-label="Close search"
        className="w-6 h-6 inline-flex items-center justify-center rounded-full text-neutral-500 hover:bg-black/5 dark:hover:bg-white/10 hover:text-neutral-900 dark:hover:text-white transition-colors"
      >
        <IoClose size={14} />
      </button>
    </div>
  );
};

export default PdfSearchBar;
