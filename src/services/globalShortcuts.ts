// services/globalShortcuts.ts
//
// System-wide shortcuts are registered by Rust (src-tauri/src/services/shortcuts.rs), not here:
// a registration made from a page died with the page, and after a reload it pointed at the dead
// page's callback. Pages only *listen*: every press arrives as a `global-shortcut` event naming
// its action, and each page acts on the actions it owns. Subscribing and unsubscribing can never
// drop a registration, so React effects here need none of the old ordering care.
//
// The groups that follow app state (a recording, the live display) are switched from here; the
// always-on and annotation groups are managed by Rust itself (the latter follows the settings file).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { loadSettings } from "../utils/appSettings";

export type ShortcutAction =
  | "record-toggle"
  | "record-pause-toggle"
  | "record-mic-mute"
  | "record-marker"
  | "panel-buttons-toggle"
  | "snip"
  | "copy-text"
  | "annotation-toggle"
  | "blur-window"
  | "overlay-toggle"
  | "view-switch"
  | `presentation-cut-${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`
  | "presentation-all"
  | "presentation-layout";

/** Groups a page may switch. "always" and "annotation" are owned by Rust. */
export type SwitchableShortcutGroup = "recording" | "view-switch" | "presentation";

export interface ShortcutFailure {
  action: ShortcutAction;
  accelerator: string;
  reason: string;
}

export interface RebindableShortcutMeta {
  action: ShortcutAction;
  defaultAccelerator: string;
  label: string;
  description: string;
  scope?: string;
}

/** Built-in defaults mirroring src-tauri/src/services/shortcuts.rs. */
export const REBINDABLE_SHORTCUTS: RebindableShortcutMeta[] = [
  {
    action: "record-toggle",
    defaultAccelerator: "CommandOrControl+Shift+R",
    label: "Start / Stop recording",
    description: "Start or stop recording using your current setup",
  },
  {
    action: "record-pause-toggle",
    defaultAccelerator: "Alt+Shift+P",
    label: "Pause / Resume recording",
    description: "Pause or resume the active recording",
    scope: "While recording",
  },
  {
    action: "record-mic-mute",
    defaultAccelerator: "Alt+Shift+U",
    label: "Mute / Unmute microphone",
    description: "Mute or unmute your microphone live while recording",
    scope: "While recording",
  },
  {
    action: "record-marker",
    defaultAccelerator: "Alt+Shift+M",
    label: "Add chapter / flub marker",
    description: "Drop a timestamped marker on the timeline while recording",
    scope: "While recording",
  },
  {
    action: "overlay-toggle",
    defaultAccelerator: "CommandOrControl+Shift+H",
    label: "Toggle recording overlay",
    description: "Show or hide the floating recording controls",
    scope: "While recording",
  },
  {
    action: "view-switch",
    defaultAccelerator: "Alt+Shift+V",
    label: "Switch screen / camera view",
    description: "Cut between screen and webcam when recorded separately",
    scope: "While recording",
  },
  {
    action: "snip",
    defaultAccelerator: "Alt+Shift+S",
    label: "Capture screenshot",
    description: "Open the region / window / full-screen snipping overlay",
  },
  {
    action: "copy-text",
    defaultAccelerator: "Alt+Shift+T",
    label: "Copy text from screen",
    description: "Select any area on screen to extract and copy its text (OCR)",
  },
  {
    action: "panel-buttons-toggle",
    defaultAccelerator: "CommandOrControl+Shift+B",
    label: "Toggle panel buttons",
    description: "Show or hide the recording panel buttons before presenting",
  },
  {
    action: "annotation-toggle",
    defaultAccelerator: "CommandOrControl+Shift+D",
    label: "Toggle screen annotation",
    description: "Enter or exit screen drawing mode (requires Annotation enabled)",
  },
  {
    action: "blur-window",
    defaultAccelerator: "CommandOrControl+Alt+B",
    label: "Blur active window",
    description: "Instantly blur or unblur the focused window for privacy",
  },
  {
    action: "presentation-layout",
    defaultAccelerator: "Alt+Shift+L",
    label: "Next presentation layout",
    description: "Cycle live display camera layouts",
    scope: "Live display",
  },
  {
    action: "presentation-all",
    defaultAccelerator: "Alt+Shift+0",
    label: "Show all cameras",
    description: "Show every camera on the live display",
    scope: "Live display",
  },
];

export const DEFAULT_SHORTCUT_MAP: Record<string, string> = Object.fromEntries([
  ...REBINDABLE_SHORTCUTS.map((s) => [s.action, s.defaultAccelerator]),
  ...([1, 2, 3, 4, 5, 6, 7, 8, 9] as const).map((n) => [`presentation-cut-${n}`, `Alt+Shift+${n}`]),
]);

/** Effective accelerator for an action, merging user customShortcuts over built-in defaults. */
export function getEffectiveAccelerator(
  action: ShortcutAction,
  customShortcuts?: Record<string, string>,
): string {
  const map = customShortcuts ?? loadSettings().customShortcuts ?? {};
  const override = map[action]?.trim();
  return override || DEFAULT_SHORTCUT_MAP[action] || "";
}

/** Human-readable effective shortcut label for tooltips and UI hints (e.g. "Ctrl+Shift+R"). */
export function getShortcutDisplay(
  action: ShortcutAction,
  customShortcuts?: Record<string, string>,
): string {
  return shortcutLabel(getEffectiveAccelerator(action, customShortcuts));
}

/** Checks if `accelerator` is already bound to another Briefcast global action. */
export function findShortcutConflict(
  action: ShortcutAction,
  accelerator: string,
  customShortcuts: Record<string, string>,
): RebindableShortcutMeta | null {
  const norm = accelerator.trim().toLowerCase();
  if (!norm) return null;
  for (const item of REBINDABLE_SHORTCUTS) {
    if (item.action === action) continue;
    const eff = getEffectiveAccelerator(item.action, customShortcuts).toLowerCase();
    if (eff === norm) return item;
  }
  return null;
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph"]);

const CODE_TO_KEY: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Minus: "Minus",
  Equal: "Equal",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Backquote: "Backquote",
};

/**
 * Converts a browser KeyboardEvent into a Tauri global-shortcut accelerator string
 * (e.g. "CommandOrControl+Shift+R"). Returns null if the event is only a modifier key or lacks
 * a safe global modifier (Ctrl/Cmd/Alt, unless it is an F1-F12 function key).
 */
export function keyboardEventToAccelerator(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): string | null {
  if (MODIFIER_KEYS.has(e.key) || e.key === "Escape") return null;

  let keyPart: string | null = null;
  if (/^Key([A-Z])$/.test(e.code)) {
    keyPart = e.code.slice(3);
  } else if (/^Digit([0-9])$/.test(e.code)) {
    keyPart = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    keyPart = e.code;
  } else if (CODE_TO_KEY[e.code]) {
    keyPart = CODE_TO_KEY[e.code];
  } else if (e.key.length === 1 && /^[a-zA-Z0-9]$/.test(e.key)) {
    keyPart = e.key.toUpperCase();
  }
  if (!keyPart) return null;

  const isFnKey = /^F([1-9]|1[0-2])$/.test(keyPart);
  const hasPrimaryMod = e.ctrlKey || e.metaKey || e.altKey;
  if (!hasPrimaryMod && !isFnKey) {
    // Prevent hijacking plain typing keys or Shift+letter globally across the OS.
    return null;
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("CommandOrControl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(keyPart);
  return parts.join("+");
}

/**
 * Temporarily unregisters all global shortcuts while the user records a new hotkey in Settings,
 * so pressing the existing binding doesn't fire the action.
 */
export async function setShortcutsSuspended(suspended: boolean): Promise<void> {
  try {
    await invoke("set_shortcuts_suspended", { suspended });
  } catch (err) {
    console.error("Couldn't suspend/resume global shortcuts:", err);
  }
}

/**
 * Calls `handler` for every shortcut press. Returns an unsubscribe function usable directly as a
 * React effect cleanup - it also covers the case where the effect is torn down before `listen`
 * has resolved (StrictMode's mount -> unmount -> mount).
 */
export function onGlobalShortcut(handler: (action: ShortcutAction) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<{ action: ShortcutAction }>("global-shortcut", (event) => handler(event.payload.action)).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** Switches a state-driven group on or off. Idempotent on the Rust side. */
export async function setShortcutGroup(group: SwitchableShortcutGroup, active: boolean): Promise<void> {
  try {
    await invoke("set_shortcut_group", { group, active });
  } catch (err) {
    console.error(`Couldn't switch the ${group} shortcuts ${active ? "on" : "off"}:`, err);
  }
}

/** "CommandOrControl+Shift+R" -> "Ctrl+Shift+R" (Cmd on macOS). */
export function shortcutLabel(accelerator: string): string {
  const mac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  return accelerator.replace("CommandOrControl", mac ? "Cmd" : "Ctrl");
}

/**
 * Tells the user about shortcuts another app holds - both those that already failed before this
 * page loaded and any that fail later (e.g. turning the annotation tool on in Settings).
 */
export function onShortcutFailures(report: (failures: ShortcutFailure[]) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void invoke<ShortcutFailure[]>("shortcut_failures")
    .then((existing) => {
      if (!disposed && existing.length > 0) report(existing);
    })
    .catch((err) => console.error("Couldn't read shortcut failures:", err));
  void listen<ShortcutFailure>("global-shortcut-failed", (event) => report([event.payload])).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  });
  return () => {
    disposed = true;
    unlisten?.();
  };
}

/** One sentence for the error banner. */
export function describeShortcutFailures(failures: ShortcutFailure[]): string {
  const keys = failures.map((f) => shortcutLabel(f.accelerator)).join(", ");
  return failures.length === 1
    ? `Couldn't register the shortcut ${keys} - another app may already be using it.`
    : `Couldn't register the shortcuts ${keys} - other apps may already be using them.`;
}
