// components/docs/DocGrammarPopover.tsx
//
// Floating Grammarly-style suggestion card anchored right under a clicked wavy underline inside
// Briefcast Docs, plus a compact summary dropdown for the document status bar ("Proofread").
import React, { useEffect, useRef } from "react";
import { IoBookOutline, IoClose, IoTrashOutline } from "react-icons/io5";
import { categoryMeta, type GrammarSuggestion } from "../../utils/grammarCheck";
import type { DocGrammarClickDetail, DocGrammarLint } from "../../utils/docGrammarExtension";

interface DocGrammarPopoverProps {
  detail: DocGrammarClickDetail;
  onApply: (lint: DocGrammarLint, suggestion: GrammarSuggestion) => void;
  onDismiss: (lint: DocGrammarLint) => void;
  onAddToDictionary: (word: string) => void;
  onClose: () => void;
}

const DocGrammarPopover: React.FC<DocGrammarPopoverProps> = ({
  detail,
  onApply,
  onDismiss,
  onAddToDictionary,
  onClose,
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const { lint, anchor } = detail;
  const meta = categoryMeta(lint.category);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const cardW = 300;
  const estH = 175;
  const pad = 12;
  const left = Math.max(pad, Math.min(anchor.left, window.innerWidth - cardW - pad));
  const below = anchor.bottom + 8;
  const top = below + estH <= window.innerHeight - pad ? below : Math.max(pad, anchor.top - estH - 8);

  return (
    <div
      ref={cardRef}
      style={{ position: "fixed", left, top, width: cardW, zIndex: 60 }}
      className="rounded-2xl bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-2xl border border-black/[0.08] dark:border-white/[0.12] p-3 space-y-2.5 animate-in fade-in duration-100"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1 min-w-0">
          <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${meta.badgeClass}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
            {meta.actionTitle}
          </span>
          <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-snug">{lint.message}</p>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="p-1 rounded-lg text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
        >
          <IoClose size={14} />
        </button>
      </div>

      {lint.suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {lint.suggestions.slice(0, 4).map((s, idx) => (
            <button
              key={`${s.kind}-${s.text}-${idx}`}
              type="button"
              onClick={() => onApply(lint, s)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                idx === 0
                  ? "bg-blue-600 hover:bg-blue-500 text-white shadow-sm"
                  : "bg-neutral-100 hover:bg-neutral-200 dark:bg-white/10 dark:hover:bg-white/15 text-neutral-800 dark:text-white"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-3 pt-1.5 border-t border-black/[0.06] dark:border-white/[0.08] text-[11.5px] text-neutral-500 dark:text-neutral-400">
        <button
          type="button"
          onClick={() => onDismiss(lint)}
          className="inline-flex items-center gap-1 hover:text-neutral-800 dark:hover:text-white transition-colors"
        >
          <IoTrashOutline size={12} />
          Dismiss
        </button>
        {lint.category === "spelling" && lint.original.trim() && !/\s/.test(lint.original.trim()) && (
          <button
            type="button"
            onClick={() => onAddToDictionary(lint.original.trim())}
            className="inline-flex items-center gap-1 hover:text-neutral-800 dark:hover:text-white transition-colors"
          >
            <IoBookOutline size={12} />
            Add to dictionary
          </button>
        )}
      </div>
    </div>
  );
};

export default DocGrammarPopover;
