// components/common/GrammarHighlightedField.tsx
//
// Grammarly-style interactive proofread editor for Screen OCR and Image Editor OCR:
//   - Displays color-coded wavy underlines (red = spelling, blue = grammar/punctuation,
//     amber = style) right over the extracted text;
//   - Clicking any underlined word opens a sleek floating suggestion card (Fix spelling / grammar,
//     clickable replacements, Dismiss, Add to dictionary);
//   - Clicking "Edit" (or double-clicking) switches into direct textarea editing;
//   - Provides a one-click "Fix all (N)" action that updates the text and notifies the caller.
import React, { useMemo, useState } from "react";
import { IoBookOutline, IoCheckmarkCircle, IoClose, IoCreateOutline, IoSparkles, IoTrashOutline } from "react-icons/io5";
import {
  applyAllLintsLocally,
  applyGrammarSuggestion,
  categoryMeta,
  useGrammarCheck,
  type GrammarDialect,
  type GrammarLint,
  type GrammarSuggestion,
} from "../../utils/grammarCheck";
import { trackEvent } from "../../utils/telemetry";

interface GrammarHighlightedFieldProps {
  value: string;
  onChange: (next: string, appliedFix?: boolean) => void;
  /** Visual surface theme: "dark" for the floating annotation overlay, "auto" for app panels. */
  surface?: "dark" | "auto";
  rows?: number;
  dialect?: GrammarDialect;
}

interface Segment {
  text: string;
  lint?: GrammarLint;
}

function buildSegments(text: string, lints: GrammarLint[]): Segment[] {
  if (!lints.length) return [{ text }];
  const sorted = [...lints]
    .filter((l) => l.start >= 0 && l.end > l.start && l.end <= text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const segments: Segment[] = [];
  let cursor = 0;
  for (const lint of sorted) {
    if (lint.start < cursor) continue;
    if (lint.start > cursor) {
      segments.push({ text: text.slice(cursor, lint.start) });
    }
    segments.push({ text: text.slice(lint.start, lint.end), lint });
    cursor = lint.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }
  return segments;
}

const GrammarHighlightedField: React.FC<GrammarHighlightedFieldProps> = ({
  value,
  onChange,
  surface = "auto",
  rows = 4,
  dialect,
}) => {
  const { lints, checking, dismissLint, addToDictionary } = useGrammarCheck(value, { debounceMs: 180, dialect });
  const [editingRaw, setEditingRaw] = useState(false);
  const [activeLintId, setActiveLintId] = useState<string | null>(null);

  const segments = useMemo(() => buildSegments(value, lints), [value, lints]);
  const activeLint = useMemo(
    () => (activeLintId ? lints.find((l) => l.id === activeLintId) ?? null : null),
    [activeLintId, lints]
  );
  const actionableCount = useMemo(() => lints.filter((l) => l.suggestions.length > 0).length, [lints]);

  const handleApplyOne = (lint: GrammarLint, suggestion: GrammarSuggestion) => {
    const next = applyGrammarSuggestion(value, lint, suggestion);
    setActiveLintId(null);
    onChange(next, true);
    trackEvent("grammar_fix_applied", { surface: "ocr", bulk: false, category: lint.category });
  };

  const handleFixAll = () => {
    if (actionableCount === 0) return;
    const next = applyAllLintsLocally(value, lints);
    setActiveLintId(null);
    if (next !== value) {
      onChange(next, true);
      trackEvent("grammar_fix_applied", { surface: "ocr", bulk: true, count: actionableCount });
    }
  };

  const isDark = surface === "dark";
  const boxCls = isDark
    ? "bg-black/45 text-white/95 ring-1 ring-white/10"
    : "bg-neutral-100/80 dark:bg-black/40 text-neutral-800 dark:text-neutral-100 border border-black/[0.06] dark:border-white/[0.1]";

  return (
    <div className="space-y-2">
      <div className="relative">
        {editingRaw ? (
          <textarea
            value={value}
            onChange={(e) => onChange(e.target.value, false)}
            onBlur={() => setEditingRaw(false)}
            autoFocus
            rows={rows}
            spellCheck={true}
            className={`w-full rounded-xl font-mono text-[11.5px] leading-relaxed p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-400/60 resize-y ${boxCls}`}
          />
        ) : (
          <div
            onDoubleClick={() => setEditingRaw(true)}
            style={{ minHeight: `${Math.max(2, rows) * 1.55 + 1.1}em`, maxHeight: "180px" }}
            className={`w-full overflow-y-auto rounded-xl font-mono text-[11.5px] leading-relaxed p-2.5 whitespace-pre-wrap break-words ${boxCls}`}
          >
            {segments.map((seg, i) => {
              if (!seg.lint) return <React.Fragment key={i}>{seg.text}</React.Fragment>;
              const meta = categoryMeta(seg.lint.category);
              const selected = activeLint?.id === seg.lint.id;
              return (
                <button
                  key={`${seg.lint.id}-${i}`}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveLintId((prev) => (prev === seg.lint!.id ? null : seg.lint!.id));
                  }}
                  title={seg.lint.message}
                  className={`inline font-mono text-left rounded-[3px] px-0.5 -mx-0.5 transition-colors cursor-pointer ${
                    selected
                      ? isDark
                        ? "bg-white/20"
                        : "bg-blue-500/20"
                      : isDark
                      ? "hover:bg-white/12"
                      : "hover:bg-black/5 dark:hover:bg-white/10"
                  }`}
                  style={{
                    textDecorationLine: "underline",
                    textDecorationStyle: "wavy",
                    textDecorationColor: meta.underlineColor,
                    textDecorationThickness: "1.5px",
                    textUnderlineOffset: "2.5px",
                  }}
                >
                  {seg.text}
                </button>
              );
            })}
          </div>
        )}

        {/* Grammarly-style suggestion card for the clicked underline */}
        {activeLint && !editingRaw && (
          <div
            className={`mt-1.5 rounded-xl p-2.5 shadow-xl space-y-2 ${
              isDark
                ? "bg-neutral-800/98 text-white ring-1 ring-white/15"
                : "bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white border border-black/10 dark:border-white/10"
            }`}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${categoryMeta(activeLint.category).badgeClass}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${categoryMeta(activeLint.category).dotClass}`} />
                  {categoryMeta(activeLint.category).actionTitle}
                </span>
                <p className={`text-[11px] leading-snug ${isDark ? "text-white/75" : "text-neutral-600 dark:text-neutral-300"}`}>
                  {activeLint.message}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close suggestion"
                onClick={() => setActiveLintId(null)}
                className={`p-1 rounded-md ${isDark ? "text-white/50 hover:text-white hover:bg-white/10" : "text-neutral-400 hover:text-neutral-700 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10"}`}
              >
                <IoClose size={13} />
              </button>
            </div>

            {activeLint.suggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {activeLint.suggestions.slice(0, 4).map((s, idx) => (
                  <button
                    key={`${s.kind}-${s.text}-${idx}`}
                    type="button"
                    onClick={() => handleApplyOne(activeLint, s)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      idx === 0
                        ? "bg-blue-600 hover:bg-blue-500 text-white shadow-sm"
                        : isDark
                        ? "bg-white/10 hover:bg-white/18 text-white"
                        : "bg-neutral-100 hover:bg-neutral-200 dark:bg-white/10 dark:hover:bg-white/15 text-neutral-800 dark:text-white"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}

            <div className={`flex items-center gap-3 pt-1 border-t text-[11px] ${isDark ? "border-white/10 text-white/60" : "border-black/5 dark:border-white/10 text-neutral-500 dark:text-neutral-400"}`}>
              <button
                type="button"
                onClick={() => {
                  dismissLint(activeLint.id);
                  setActiveLintId(null);
                }}
                className="inline-flex items-center gap-1 hover:text-current opacity-85 hover:opacity-100"
              >
                <IoTrashOutline size={12} />
                Dismiss
              </button>
              {activeLint.category === "spelling" && activeLint.original.trim() && !/\s/.test(activeLint.original.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    void addToDictionary(activeLint.original.trim());
                    setActiveLintId(null);
                  }}
                  className="inline-flex items-center gap-1 hover:text-current opacity-85 hover:opacity-100"
                >
                  <IoBookOutline size={12} />
                  Add to dictionary
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Compact Grammar status & action bar */}
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          {checking ? (
            <span className={isDark ? "text-white/45" : "text-neutral-400"}>Checking grammar…</span>
          ) : lints.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                setEditingRaw(false);
                setActiveLintId(lints[0].id);
              }}
              className={`inline-flex items-center gap-1.5 font-medium truncate ${
                isDark ? "text-amber-300 hover:text-amber-200" : "text-amber-600 dark:text-amber-400 hover:underline"
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${categoryMeta(lints[0].category).dotClass}`} />
              <span>
                {lints.length} {lints.length === 1 ? "suggestion" : "suggestions"} — click highlight
              </span>
            </button>
          ) : value.trim() ? (
            <span className={`inline-flex items-center gap-1 ${isDark ? "text-emerald-300/80" : "text-emerald-600 dark:text-emerald-400"}`}>
              <IoCheckmarkCircle size={13} />
              No grammar issues
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {actionableCount > 0 && (
            <button
              type="button"
              onClick={handleFixAll}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors"
            >
              <IoSparkles size={11} />
              Fix all ({actionableCount})
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setActiveLintId(null);
              setEditingRaw((e) => !e);
            }}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium transition-colors ${
              isDark
                ? "bg-white/10 hover:bg-white/15 text-white/80"
                : "bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] text-neutral-700 dark:text-neutral-200"
            }`}
          >
            <IoCreateOutline size={12} />
            {editingRaw ? "Done" : "Edit"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default GrammarHighlightedField;
