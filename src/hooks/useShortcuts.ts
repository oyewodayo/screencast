// hooks/useShortcuts.ts
//
// Reactive accessor for Briefcast's effective global shortcut display labels (merging any custom
// bindings from Settings -> Shortcuts over built-in defaults) that updates live whenever settings
// change.
import { useCallback, useEffect, useState } from "react";
import { loadSettings, SETTINGS_CHANGED_DOM_EVENT, type AppSettings } from "../utils/appSettings";
import { getShortcutDisplay, type ShortcutAction } from "../services/globalShortcuts";

export function useShortcutDisplay(): (action: ShortcutAction) => string {
  const [customShortcuts, setCustomShortcuts] = useState<Record<string, string>>(
    () => loadSettings().customShortcuts ?? {}
  );

  useEffect(() => {
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent<AppSettings>).detail ?? loadSettings();
      setCustomShortcuts(detail.customShortcuts ?? {});
    };
    window.addEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_CHANGED_DOM_EVENT, onSettings);
  }, []);

  return useCallback(
    (action: ShortcutAction) => getShortcutDisplay(action, customShortcuts),
    [customShortcuts]
  );
}
