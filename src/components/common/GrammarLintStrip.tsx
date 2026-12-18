// components/common/GrammarLintStrip.tsx
//
// Ultra-compact Grammarly-style suggestion strip that attaches cleanly under any plain text
// input/textarea (Design Board text panel, Whiteboard text node, Video Captions) with zero visual
// clutter when the text is clean.
import React, { useState } from "react";
import { IoBookOutline, IoClose, IoSparkles } from "react-icons/io5";
import {
  applyAllLintsLocally,
  applyGrammarSuggestion,
  categoryMeta,
  useGrammarCheck,
  type GrammarLint,
} from "../../utils/grammarCheck";

interface GrammarLintStripProps {
  text: string;
  onApply: (nextText: string) => void;
  /** "dark" for dark-only side panels (Video Captions), "auto" for themed panels (Board, Whiteboard). */
  surface?: "dark" | "auto";
  /** Compact single-row mode for tight caption rows. */
  compact?: boolean;
  debounceMs?: number;
}

const GrammarLintStrip: React.FC<GrammarLintStripProps> = ({
  text,
  onApply,
  surface = "auto",
  compact = false,
  debounceMs = 320,
}) => {
  const { lints, dismissLint, addToDictionary } = useGrammarCheck(text, { debounceMs });
  const [selectedId, setSelectedId] = useState<string | null>(null);

  if (lints.length === 0) return null;

  const isDark = surface === "dark";
  const actionable = lints.filter((l) => l.suggestions.length > 0);
  const selected: GrammarLint | null = selectedId ? lints.find((l) => l.id === selectedId) ?? null : null;

  return (
    <div
      className={`rounded-lg px-2 py-1.5 space-y-1.5 ${
        isDark
          ? "bg-white/[0.06] ring-1 ring-white/10 text-white"
          : "bg-neutral-100/90 dark:bg-neutral-800/80 border border-black/[0.06] dark:border-white/[0.08] text-neutral-800 dark:text-neutral-100"
      }`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-1.5 flex-wrap">
        <div className="flex items-center gap-1 flex-wrap min-w-0">
          {lints.slice(0, compact ? 2 : 4).map((lint) => {
            const meta = categoryMeta(lint.category);
            const first = lint.suggestions[0];
            return (
              <button
                key={lint.id}
                type="button"
                title={lint.message}
                onClick={() => {
                  if (compact && first) {
                    onApply(applyGrammarSuggestion(text, lint, first));
                  } else {
                    setSelectedId((prev) => (prev === lint.id ? null : lint.id));
                  }
                }}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10.5px] font-medium transition-colors max-w-full ${
                  selected?.id === lint.id
                    ? "bg-blue-600 text-white"
                    : isDark
                    ? "bg-white/10 hover:bg-white/18 text-white/90"
                    : "bg-white dark:bg-neutral-900 hover:bg-blue-50 dark:hover:bg-blue-500/15 border border-black/[0.06] dark:border-white/10"
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${meta.dotClass}`} />
                <span className="line-through opacity-60 truncate max-w-[80px]">{lint.original}</span>
                {first && (
                  <>
                    <span className="opacity-50">→</span>
                    <span className="font-semibold truncate max-w-[90px]">{first.label}</span>
                  </>
                )}
              </button>
            );
          })}
          {lints.length > (compact ? 2 : 4) && (
            <span className="text-[10px] opacity-55">+{lints.length - (compact ? 2 : 4)}</span>
          )}
        </div>

        {actionable.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setSelectedId(null);
              onApply(applyAllLintsLocally(text, lints));
            }}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10.5px] font-semibold shrink-0 transition-colors"
          >
            <IoSparkles size={10} />
            Fix{actionable.length > 1 ? ` all (${actionable.length})` : ""}
          </button>
        )}
      </div>

      {selected && (
        <div className={`pt-1.5 border-t space-y-1.5 text-[11px] ${isDark ? "border-white/10" : "border-black/[0.06] dark:border-white/10"}`}>
          <div className="flex items-start justify-between gap-2">
            <span className="opacity-80 leading-snug">{selected.message}</span>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="p-0.5 rounded opacity-60 hover:opacity-100"
            >
              <IoClose size={12} />
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {selected.suggestions.slice(0, 3).map((s, idx) => (
              <button
                key={`${s.kind}-${s.text}-${idx}`}
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  onApply(applyGrammarSuggestion(text, selected, s));
                }}
                className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                  idx === 0
                    ? "bg-blue-600 hover:bg-blue-500 text-white"
                    : isDark
                    ? "bg-white/10 hover:bg-white/20 text-white"
                    : "bg-black/[0.06] dark:bg-white/10 hover:bg-black/10"
                }`}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                dismissLint(selected.id);
                setSelectedId(null);
              }}
              className="ml-auto text-[10.5px] opacity-65 hover:opacity-100"
            >
              Ignore
            </button>
            {selected.category === "spelling" && !/\s/.test(selected.original.trim()) && (
              <button
                type="button"
                onClick={() => {
                  void addToDictionary(selected.original.trim());
                  setSelectedId(null);
                }}
                className="inline-flex items-center gap-0.5 text-[10.5px] opacity-65 hover:opacity-100"
              >
                <IoBookOutline size={11} />
                Dict
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default GrammarLintStrip;
