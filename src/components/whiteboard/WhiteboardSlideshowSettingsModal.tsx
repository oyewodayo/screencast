// components/whiteboard/WhiteboardSlideshowSettingsModal.tsx
//
// Slideshow configuration modal opened from the dropdown beside "Present" in WhiteboardEditor
// (and from the presentation bar during a live talk). Persists cleanly in localStorage.
import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { IoClose, IoPlayOutline, IoSettingsOutline } from "react-icons/io5";

export type SlideTransitionEffect = "none" | "fade" | "slide" | "zoom" | "blur" | "flip";

export interface SlideshowSettings {
  autoAdvance: boolean;
  intervalSeconds: number;
  loop: boolean;
  startFrom: "current" | "first";
  tapToAdvance: boolean;
  autoFullscreen: boolean;
  showAutoProgress: boolean;
  transition: SlideTransitionEffect;
  transitionDurationMs: number;
}

export const DEFAULT_SLIDESHOW_SETTINGS: SlideshowSettings = {
  autoAdvance: false,
  intervalSeconds: 5,
  loop: false,
  startFrom: "current",
  tapToAdvance: true,
  autoFullscreen: true,
  showAutoProgress: true,
  transition: "fade",
  transitionDurationMs: 450,
};

const VALID_TRANSITIONS: SlideTransitionEffect[] = ["none", "fade", "slide", "zoom", "blur", "flip"];

const STORAGE_KEY = "briefcast.whiteboard.slideshowSettings";

export function loadSlideshowSettings(): SlideshowSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SLIDESHOW_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<SlideshowSettings>;
    const transition = VALID_TRANSITIONS.includes(parsed.transition as SlideTransitionEffect)
      ? (parsed.transition as SlideTransitionEffect)
      : DEFAULT_SLIDESHOW_SETTINGS.transition;
    const transitionDurationMs = Math.max(
      150,
      Math.min(1200, Math.round(Number(parsed.transitionDurationMs) || DEFAULT_SLIDESHOW_SETTINGS.transitionDurationMs))
    );
    return {
      autoAdvance: Boolean(parsed.autoAdvance ?? DEFAULT_SLIDESHOW_SETTINGS.autoAdvance),
      intervalSeconds: Math.max(
        1,
        Math.min(300, Math.round(Number(parsed.intervalSeconds) || DEFAULT_SLIDESHOW_SETTINGS.intervalSeconds))
      ),
      loop: Boolean(parsed.loop ?? DEFAULT_SLIDESHOW_SETTINGS.loop),
      startFrom: parsed.startFrom === "first" ? "first" : "current",
      tapToAdvance: parsed.tapToAdvance !== undefined ? Boolean(parsed.tapToAdvance) : DEFAULT_SLIDESHOW_SETTINGS.tapToAdvance,
      autoFullscreen: parsed.autoFullscreen !== undefined ? Boolean(parsed.autoFullscreen) : DEFAULT_SLIDESHOW_SETTINGS.autoFullscreen,
      showAutoProgress: parsed.showAutoProgress !== undefined ? Boolean(parsed.showAutoProgress) : DEFAULT_SLIDESHOW_SETTINGS.showAutoProgress,
      transition,
      transitionDurationMs,
    };
  } catch {
    return { ...DEFAULT_SLIDESHOW_SETTINGS };
  }
}

export function saveSlideshowSettings(settings: SlideshowSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

const INTERVAL_PRESETS = [3, 5, 10, 15, 30, 60];

const TRANSITION_OPTIONS: { id: SlideTransitionEffect; label: string }[] = [
  { id: "none", label: "None" },
  { id: "fade", label: "Fade" },
  { id: "slide", label: "Slide" },
  { id: "zoom", label: "Zoom" },
  { id: "blur", label: "Blur" },
  { id: "flip", label: "Flip" },
];

const TRANSITION_SPEEDS: { ms: number; label: string }[] = [
  { ms: 250, label: "Fast" },
  { ms: 450, label: "Smooth" },
  { ms: 700, label: "Dramatic" },
];

interface WhiteboardSlideshowSettingsModalProps {
  settings: SlideshowSettings;
  slideCount: number;
  onSave: (next: SlideshowSettings, startImmediately: boolean) => void;
  onClose: () => void;
}

const ToggleRow: React.FC<{
  title: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}> = ({ title, description, checked, onChange }) => (
  <label className="flex items-start justify-between gap-3 py-2 cursor-pointer select-none">
    <div className="min-w-0">
      <div className="text-xs font-medium text-neutral-800 dark:text-neutral-100">{title}</div>
      <div className="text-[11px] text-neutral-500 dark:text-neutral-400 leading-snug mt-0.5">{description}</div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={(e) => {
        e.preventDefault();
        onChange(!checked);
      }}
      className={`relative shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors ${
        checked ? "bg-indigo-600" : "bg-neutral-300 dark:bg-neutral-700"
      }`}
    >
      <span
        className={`block w-3.5 h-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[3px]"
        }`}
      />
    </button>
  </label>
);

const WhiteboardSlideshowSettingsModal: React.FC<WhiteboardSlideshowSettingsModalProps> = ({
  settings,
  slideCount,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState<SlideshowSettings>(settings);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const setIntervalSeconds = (val: number) => {
    const clamped = Math.max(1, Math.min(300, Math.round(val) || 1));
    setDraft((prev) => ({ ...prev, intervalSeconds: clamped }));
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-sm flex items-center justify-center p-4"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden text-neutral-900 dark:text-neutral-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-neutral-200 dark:border-neutral-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <IoSettingsOutline size={17} />
            </div>
            <div>
              <h3 className="text-sm font-semibold leading-tight">Slideshow Settings</h3>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                {slideCount > 1 ? `${slideCount} slides in this deck` : "Presentation timing and controls"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
          >
            <IoClose size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-3 divide-y divide-neutral-100 dark:divide-neutral-800/80 max-h-[70vh] overflow-y-auto">
          {/* Auto slideshow */}
          <div className="py-1">
            <ToggleRow
              title="Auto slideshow"
              description="Automatically advance to the next slide on a timer during presentation."
              checked={draft.autoAdvance}
              onChange={(autoAdvance) => setDraft((prev) => ({ ...prev, autoAdvance }))}
            />
            {draft.autoAdvance && (
              <div className="mt-2 mb-2 p-3 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/80 dark:border-neutral-700/70 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-neutral-700 dark:text-neutral-200">
                    Display time per slide
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={300}
                      value={draft.intervalSeconds}
                      onChange={(e) => setIntervalSeconds(Number(e.target.value))}
                      className="w-16 px-2 py-1 text-xs text-right tabular-nums rounded-md border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    <span className="text-[11px] text-neutral-500 dark:text-neutral-400">sec</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {INTERVAL_PRESETS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setIntervalSeconds(sec)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium tabular-nums transition-colors ${
                        draft.intervalSeconds === sec
                          ? "bg-indigo-600 text-white"
                          : "bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:border-indigo-400"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 pt-1 text-[11px] text-neutral-600 dark:text-neutral-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={draft.showAutoProgress}
                    onChange={(e) => setDraft((prev) => ({ ...prev, showAutoProgress: e.target.checked }))}
                    className="accent-indigo-600"
                  />
                  <span>Show subtle timer progress bar at the bottom</span>
                </label>
              </div>
            )}
          </div>

          {/* Slide transition */}
          <div className="py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-neutral-800 dark:text-neutral-100">Slide transition</div>
                <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                  Animation played when switching between slides in presentation mode.
                </div>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {TRANSITION_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, transition: opt.id }))}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    draft.transition === opt.id
                      ? "bg-indigo-600 text-white shadow-sm"
                      : "bg-neutral-50 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:border-indigo-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {draft.transition !== "none" && (
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-neutral-500 dark:text-neutral-400">Transition speed</span>
                <div className="flex p-0.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-[11px]">
                  {TRANSITION_SPEEDS.map((sp) => (
                    <button
                      key={sp.ms}
                      type="button"
                      onClick={() => setDraft((prev) => ({ ...prev, transitionDurationMs: sp.ms }))}
                      className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                        draft.transitionDurationMs === sp.ms
                          ? "bg-white dark:bg-neutral-700 text-indigo-600 dark:text-indigo-300 shadow-sm"
                          : "text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200"
                      }`}
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <ToggleRow
            title="Loop continuously"
            description="Return to Slide 1 after the final slide instead of stopping."
            checked={draft.loop}
            onChange={(loop) => setDraft((prev) => ({ ...prev, loop }))}
          />

          {/* Start from */}
          <div className="py-2.5 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-medium text-neutral-800 dark:text-neutral-100">Start presentation from</div>
              <div className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                Which slide opens when you click Present.
              </div>
            </div>
            <div className="flex p-0.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-[11px] shrink-0">
              {(
                [
                  { id: "current", label: "Current" },
                  { id: "first", label: "Slide 1" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, startFrom: opt.id }))}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                    draft.startFrom === opt.id
                      ? "bg-white dark:bg-neutral-700 text-indigo-600 dark:text-indigo-300 shadow-sm"
                      : "text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-200"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <ToggleRow
            title="Tap / click slide to advance"
            description="Tap your touchpad or click the slide to move to the next slide (disabled while drawing)."
            checked={draft.tapToAdvance}
            onChange={(tapToAdvance) => setDraft((prev) => ({ ...prev, tapToAdvance }))}
          />

          <ToggleRow
            title="Enter fullscreen automatically"
            description="Auto-close the sidebar and expand to fullscreen when presenting, like the video player."
            checked={draft.autoFullscreen}
            onChange={(autoFullscreen) => setDraft((prev) => ({ ...prev, autoFullscreen }))}
          />
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3 bg-neutral-50 dark:bg-neutral-900/80 border-t border-neutral-200 dark:border-neutral-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSave(draft, false)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => onSave(draft, true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm transition-colors"
          >
            <IoPlayOutline size={13} />
            <span>Save &amp; Present</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default WhiteboardSlideshowSettingsModal;
