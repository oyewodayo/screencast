import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { IoRefreshOutline, IoWarningOutline } from "react-icons/io5";
import {
  findShortcutConflict,
  getEffectiveAccelerator,
  keyboardEventToAccelerator,
  REBINDABLE_SHORTCUTS,
  setShortcutsSuspended,
  shortcutLabel,
  type ShortcutAction,
  type ShortcutFailure,
} from "../../services/globalShortcuts";

interface ShortcutsSettingsSectionProps {
  customShortcuts: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}

export const ShortcutsSettingsSection: React.FC<ShortcutsSettingsSectionProps> = ({
  customShortcuts,
  onChange,
}) => {
  const [capturing, setCapturing] = useState<ShortcutAction | null>(null);
  const [hintError, setHintError] = useState<string | null>(null);
  const [failures, setFailures] = useState<Record<string, ShortcutFailure>>({});

  useEffect(() => {
    invoke<ShortcutFailure[]>("shortcut_failures")
      .then((list) => {
        const map: Record<string, ShortcutFailure> = {};
        for (const f of list) map[f.action] = f;
        setFailures(map);
      })
      .catch(() => {});
  }, [customShortcuts]);

  useEffect(() => {
    if (!capturing) return;
    void setShortcutsSuspended(true);
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        setHintError(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        // Reset this single shortcut back to default on Backspace while capturing.
        const next = { ...customShortcuts };
        delete next[capturing];
        onChange(next);
        setCapturing(null);
        setHintError(null);
        return;
      }
      const accel = keyboardEventToAccelerator(e);
      if (!accel) {
        setHintError("Include Ctrl/Cmd or Alt with a letter, number, or F1–F12 key.");
        return;
      }
      const conflict = findShortcutConflict(capturing, accel, customShortcuts);
      if (conflict) {
        setHintError(
          `${shortcutLabel(accel)} is already assigned to "${conflict.label}". Pick another combo.`
        );
        return;
      }
      const meta = REBINDABLE_SHORTCUTS.find((s) => s.action === capturing);
      const next = { ...customShortcuts };
      if (meta && meta.defaultAccelerator === accel) {
        delete next[capturing];
      } else {
        next[capturing] = accel;
      }
      onChange(next);
      setCapturing(null);
      setHintError(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      void setShortcutsSuspended(false);
    };
  }, [capturing, customShortcuts, onChange]);

  const hasCustom = Object.keys(customShortcuts).length > 0;

  return (
    <div className="space-y-2.5">
      <div className="flex items-start justify-between gap-3 -mt-1">
        <p className="text-xs text-neutral-400 dark:text-neutral-500 leading-relaxed">
          Click any shortcut below and press a new key combination to rebind it (Esc to cancel,
          Backspace to reset). Changes apply live when you save Settings.
        </p>
        {hasCustom && (
          <button
            type="button"
            onClick={() => {
              setCapturing(null);
              setHintError(null);
              onChange({});
            }}
            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <IoRefreshOutline className="w-3.5 h-3.5" />
            Reset all
          </button>
        )}
      </div>

      {hintError && (
        <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-800 dark:text-amber-300">
          <IoWarningOutline className="w-3.5 h-3.5 shrink-0" />
          <span>{hintError}</span>
        </div>
      )}

      <div className="divide-y divide-neutral-200/70 dark:divide-neutral-800/80 rounded-lg border border-neutral-200/80 dark:border-neutral-800 overflow-hidden bg-white dark:bg-neutral-900/40">
        {REBINDABLE_SHORTCUTS.map((item) => {
          const isCapturing = capturing === item.action;
          const eff = getEffectiveAccelerator(item.action, customShortcuts);
          const isModified = Boolean(customShortcuts[item.action]);
          const failure = failures[item.action];
          return (
            <div
              key={item.action}
              className={`flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors ${
                isCapturing ? "bg-blue-50/70 dark:bg-blue-950/30" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-neutral-800 dark:text-neutral-100">
                    {item.label}
                  </span>
                  {item.scope && (
                    <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-neutral-800 text-[10px] text-neutral-500 dark:text-neutral-400">
                      {item.scope}
                    </span>
                  )}
                  {isModified && (
                    <span className="px-1.5 py-0.5 rounded bg-blue-100/80 dark:bg-blue-900/40 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                      Custom
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 leading-snug">
                  {item.description}
                </p>
                {failure && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5 flex items-center gap-1">
                    <IoWarningOutline className="w-3 h-3 shrink-0" />
                    Conflict: another app holds {shortcutLabel(failure.accelerator)} — click to rebind.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {isModified && !isCapturing && (
                  <button
                    type="button"
                    title={`Reset to ${shortcutLabel(item.defaultAccelerator)}`}
                    onClick={() => {
                      const next = { ...customShortcuts };
                      delete next[item.action];
                      onChange(next);
                      setHintError(null);
                    }}
                    className="p-1 rounded text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
                  >
                    <IoRefreshOutline className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setHintError(null);
                    setCapturing(isCapturing ? null : item.action);
                  }}
                  className={`min-w-[118px] px-2.5 py-1 rounded-md font-mono text-[11px] text-center border transition-colors ${
                    isCapturing
                      ? "bg-blue-600 text-white border-blue-600 animate-pulse"
                      : failure
                      ? "bg-amber-50 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:border-amber-500"
                      : "bg-neutral-100 dark:bg-neutral-800 border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:border-blue-400 dark:hover:border-blue-500"
                  }`}
                >
                  {isCapturing ? "Press keys…" : shortcutLabel(eff)}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
