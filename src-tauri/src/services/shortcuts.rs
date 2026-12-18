// services/shortcuts.rs
//
// Every system-wide shortcut, owned by Rust. Before this, each was registered from the main
// window's JavaScript, which had three costs:
//   - a shortcut only worked while that page was alive, so the WebView could never be released
//     while Briefcast sat in the tray;
//   - after a page reload the plugin still held the shortcut bound to the dead page's callback, so
//     every registration had to unregister-then-register defensively (the old `bindShortcut`);
//   - unregistering is asynchronous, so StrictMode's mount/unmount/mount could land a late
//     unregister after the new register and silently remove it.
// Here a shortcut is registered once, by a process that outlives every page, and a press is
// broadcast as a `global-shortcut` event that any window may act on. Pages subscribe and
// unsubscribe freely; nothing they do can drop a registration.
//
// Shortcuts come in groups that are switched on and off together:
//   always       - for as long as the app runs
//   annotation   - while Settings > "annotation tool" is on (follows the settings file itself)
//   recording    - while a recording runs (overlay toggle)
//   view-switch  - while a recording that can cut between screen and camera runs
//   presentation - while the live display is up
//
// Desktop only: the global-shortcut plugin does not exist on Android/iOS (see Cargo.toml). The
// commands below exist everywhere so the frontend can call them unconditionally.

use serde::Serialize;
use std::collections::HashMap;
use tauri::AppHandle;

/// One shortcut: what it does (sent to the frontend) and its default key combination.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutDef {
    pub action: &'static str,
    pub accelerator: &'static str,
}

/// Resolved shortcut entry returned by `list_shortcuts`, combining the built-in default with any
/// user override stored in `settings.json` (`customShortcuts`).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedShortcutDef {
    pub action: &'static str,
    pub accelerator: String,
    pub default_accelerator: &'static str,
}

const fn def(action: &'static str, accelerator: &'static str) -> ShortcutDef {
    ShortcutDef { action, accelerator }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Group {
    Always,
    Annotation,
    Recording,
    ViewSwitch,
    Presentation,
}

const ALWAYS: &[ShortcutDef] = &[
    def("record-toggle", "CommandOrControl+Shift+R"),
    def("panel-buttons-toggle", "CommandOrControl+Shift+B"),
    def("snip", "Alt+Shift+S"),
    def("copy-text", "Alt+Shift+T"),
];
const ANNOTATION: &[ShortcutDef] = &[
    def("annotation-toggle", "CommandOrControl+Shift+D"),
    def("blur-window", "CommandOrControl+Alt+B"),
];
const RECORDING: &[ShortcutDef] = &[
    def("overlay-toggle", "CommandOrControl+Shift+H"),
    def("record-pause-toggle", "Alt+Shift+P"),
    def("record-mic-mute", "Alt+Shift+U"),
    def("record-marker", "Alt+Shift+M"),
];
// Alt+Shift rather than Ctrl+Alt (AltGr on many keyboards); not Ctrl+Shift+V, which is "paste as
// plain text" in exactly the apps people demo.
const VIEW_SWITCH: &[ShortcutDef] = &[def("view-switch", "Alt+Shift+V")];
// Cut cameras on the live display from another app: 1-9 one camera, 0 all, L next layout.
const PRESENTATION: &[ShortcutDef] = &[
    def("presentation-cut-1", "Alt+Shift+1"),
    def("presentation-cut-2", "Alt+Shift+2"),
    def("presentation-cut-3", "Alt+Shift+3"),
    def("presentation-cut-4", "Alt+Shift+4"),
    def("presentation-cut-5", "Alt+Shift+5"),
    def("presentation-cut-6", "Alt+Shift+6"),
    def("presentation-cut-7", "Alt+Shift+7"),
    def("presentation-cut-8", "Alt+Shift+8"),
    def("presentation-cut-9", "Alt+Shift+9"),
    def("presentation-all", "Alt+Shift+0"),
    def("presentation-layout", "Alt+Shift+L"),
];

impl Group {
    pub fn shortcuts(self) -> &'static [ShortcutDef] {
        match self {
            Group::Always => ALWAYS,
            Group::Annotation => ANNOTATION,
            Group::Recording => RECORDING,
            Group::ViewSwitch => VIEW_SWITCH,
            Group::Presentation => PRESENTATION,
        }
    }

    pub const ALL: [Group; 5] = [Group::Always, Group::Annotation, Group::Recording, Group::ViewSwitch, Group::Presentation];
}

/// Payload of the `global-shortcut` event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutPressed {
    pub action: &'static str,
}

/// A shortcut another app already holds. Kept so a page that loads later can still tell the user
/// (an event fired before its listener existed would be lost).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutFailure {
    pub action: &'static str,
    pub accelerator: String,
    pub reason: String,
}

pub const PRESSED_EVENT: &str = "global-shortcut";
pub const FAILED_EVENT: &str = "global-shortcut-failed";

fn read_custom_shortcuts(settings: &serde_json::Map<String, serde_json::Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(obj) = settings.get("customShortcuts").and_then(|v| v.as_object()) else {
        return map;
    };
    for (k, v) in obj {
        if let Some(accel) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            #[cfg(desktop)]
            {
                if accel.parse::<tauri_plugin_global_shortcut::Shortcut>().is_err() {
                    log::warn!("Ignoring invalid custom shortcut for '{}': '{}'", k, accel);
                    continue;
                }
            }
            map.insert(k.clone(), accel.to_string());
        }
    }
    map
}

fn effective_accelerator(sc: &ShortcutDef, custom: &HashMap<String, String>) -> String {
    custom
        .get(sc.action)
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| sc.accelerator.to_string())
}

#[cfg(desktop)]
mod imp {
    use super::*;
    use std::collections::{HashMap, HashSet};
    use std::sync::Mutex;
    use tauri::{Emitter, Manager};
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

    #[derive(Default)]
    pub struct ShortcutsState {
        inner: Mutex<Inner>,
    }

    #[derive(Default)]
    struct Inner {
        active: HashSet<Group>,
        // Currently registered OS accelerator per action, so rebinding cleanly unregisters the
        // old combo before registering the new one.
        registered: HashMap<&'static str, String>,
        custom: HashMap<String, String>,
        // Temporarily true while the user is pressing keys in Settings -> Shortcuts to rebind.
        suspended: bool,
        // Keyed by action so re-enabling a group that failed before replaces the stale entry.
        failures: HashMap<&'static str, ShortcutFailure>,
    }

    fn on_press(app: &AppHandle, action: &'static str) {
        log::debug!("shortcut: {}", action);
        // With no main window (released to the tray, or a `--tray` launch), the recording shortcuts
        // are handled in Rust; the rest act on UI that doesn't exist without it.
        if !crate::services::main_window::exists(app) {
            use crate::services::recording_session::{handle, Request};
            match action {
                "record-toggle" => handle(app, Request::Toggle(None)),
                "record-pause-toggle" => handle(app, Request::PauseToggle),
                "record-mic-mute" => handle(app, Request::MicMuteToggle),
                "record-marker" => handle(app, Request::AddMarker),
                "overlay-toggle" => handle(app, Request::OverlayToggle),
                "view-switch" => handle(app, Request::ViewToggle),
                "snip" => handle(app, Request::Screenshot),
                _ => log::debug!("shortcut {} needs the main window; ignored while it is closed", action),
            }
            return;
        }
        // Broadcast: the record toggle is handled by the main window, presentation cuts by the
        // presentation service, and so on - each listener picks its own actions.
        let _ = app.emit(PRESSED_EVENT, ShortcutPressed { action });
    }

    /// Reconciles OS global shortcut registrations against `inner.active`, `inner.custom`, and
    /// `inner.suspended`. Always called with `inner` locked so concurrent toggles/rebinds never
    /// interleave.
    fn reconcile(app: &AppHandle, inner: &mut Inner) -> Vec<ShortcutFailure> {
        let gs = app.global_shortcut();
        let mut desired: Vec<(&'static str, String)> = Vec::new();
        if !inner.suspended {
            for group in Group::ALL {
                if inner.active.contains(&group) {
                    for sc in group.shortcuts() {
                        desired.push((sc.action, effective_accelerator(sc, &inner.custom)));
                    }
                }
            }
        }
        let desired_map: HashMap<&'static str, &str> = desired
            .iter()
            .map(|(a, acc)| (*a, acc.as_str()))
            .collect();

        // 1. Unregister anything no longer desired or whose accelerator changed.
        let to_remove: Vec<(&'static str, String)> = inner
            .registered
            .iter()
            .filter(|(action, accel)| desired_map.get(*action).copied() != Some(accel.as_str()))
            .map(|(action, accel)| (*action, accel.clone()))
            .collect();
        for (action, old_accel) in to_remove {
            let _ = gs.unregister(old_accel.as_str());
            inner.registered.remove(action);
            inner.failures.remove(action);
        }
        // Clear failures for actions that are no longer desired at all.
        inner.failures.retain(|action, _| desired_map.contains_key(action));

        // 2. Register desired shortcuts that are not yet registered.
        let mut new_failures = Vec::new();
        for (action, accel) in desired {
            if inner.registered.get(action).map(String::as_str) == Some(accel.as_str()) {
                continue;
            }
            if gs.is_registered(accel.as_str()) {
                let _ = gs.unregister(accel.as_str());
            }
            let result = gs.on_shortcut(accel.as_str(), move |app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    on_press(app, action);
                }
            });
            match result {
                Ok(()) => {
                    inner.registered.insert(action, accel);
                    inner.failures.remove(action);
                }
                Err(e) => {
                    log::warn!("shortcut {} ({}) could not be registered: {}", action, accel, e);
                    let failure = ShortcutFailure {
                        action,
                        accelerator: accel,
                        reason: e.to_string(),
                    };
                    inner.failures.insert(action, failure.clone());
                    new_failures.push(failure);
                }
            }
        }
        new_failures
    }

    /// Switches a group on or off. Idempotent, and the lock is held for the whole change, so two
    /// callers racing (a recording starting while settings change) cannot interleave half-applied.
    pub fn set_group(app: &AppHandle, group: Group, on: bool) {
        let state = app.state::<ShortcutsState>();
        let new_failures = {
            let mut inner = state.inner.lock().unwrap_or_else(|p| p.into_inner());
            if inner.active.contains(&group) == on {
                return;
            }
            if on {
                inner.active.insert(group);
            } else {
                inner.active.remove(&group);
            }
            reconcile(app, &mut inner)
        };
        for failure in new_failures {
            let _ = app.emit(FAILED_EVENT, failure);
        }
    }

    pub fn apply_settings(app: &AppHandle, annotation: bool, custom: HashMap<String, String>) {
        let state = app.state::<ShortcutsState>();
        let new_failures = {
            let mut inner = state.inner.lock().unwrap_or_else(|p| p.into_inner());
            if annotation {
                inner.active.insert(Group::Annotation);
            } else {
                inner.active.remove(&Group::Annotation);
            }
            inner.custom = custom;
            reconcile(app, &mut inner)
        };
        for failure in new_failures {
            let _ = app.emit(FAILED_EVENT, failure);
        }
    }

    pub fn set_suspended(app: &AppHandle, suspended: bool) {
        let state = app.state::<ShortcutsState>();
        let new_failures = {
            let mut inner = state.inner.lock().unwrap_or_else(|p| p.into_inner());
            if inner.suspended == suspended {
                return;
            }
            inner.suspended = suspended;
            reconcile(app, &mut inner)
        };
        for failure in new_failures {
            let _ = app.emit(FAILED_EVENT, failure);
        }
    }

    pub fn failures(app: &AppHandle) -> Vec<ShortcutFailure> {
        let state = app.state::<ShortcutsState>();
        let inner = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut list: Vec<_> = inner.failures.values().cloned().collect();
        list.sort_by_key(|f| f.action);
        list
    }
}

#[cfg(mobile)]
mod imp {
    use super::*;

    #[derive(Default)]
    pub struct ShortcutsState;

    pub fn set_group(_app: &AppHandle, _group: Group, _on: bool) {}

    pub fn apply_settings(_app: &AppHandle, _annotation: bool, _custom: HashMap<String, String>) {}

    pub fn set_suspended(_app: &AppHandle, _suspended: bool) {}

    pub fn failures(_app: &AppHandle) -> Vec<ShortcutFailure> {
        Vec::new()
    }
}

pub use imp::{apply_settings, failures, set_group, set_suspended, ShortcutsState};

/// Startup: load custom bindings first, then activate the always-on group plus annotation if enabled.
pub fn install(app: &AppHandle) {
    sync_with_settings(app);
    set_group(app, Group::Always, true);
}

/// Groups and custom keybindings that follow settings.json. Called at startup and after every
/// settings write, so a toggle or hotkey rebind in Settings takes effect immediately.
pub fn sync_with_settings(app: &AppHandle) {
    let settings = crate::services::settings_store::current(app);
    let annotation = crate::services::settings_store::get_bool(&settings, "enableAnnotationTool", true);
    let custom = read_custom_shortcuts(&settings);
    apply_settings(app, annotation, custom);
}

/// For the groups that follow app state rather than a setting: recording, view-switch and
/// presentation.
#[tauri::command]
pub async fn set_shortcut_group(app: AppHandle, group: Group, active: bool) -> Result<(), String> {
    if matches!(group, Group::Always | Group::Annotation) {
        return Err(format!("The {:?} shortcuts are managed by the app, not switched by hand.", group));
    }
    crate::services::responsiveness::blocking(move || set_group(&app, group, active)).await
}

/// Temporarily suspends all global shortcuts while the user records a new hotkey combination in
/// Settings -> Shortcuts, so pressing the old binding doesn't trigger recording or screenshots.
#[tauri::command]
pub async fn set_shortcuts_suspended(app: AppHandle, suspended: bool) -> Result<(), String> {
    crate::services::responsiveness::blocking(move || set_suspended(&app, suspended)).await
}

/// Every shortcut and its effective accelerator (default merged with user overrides).
#[tauri::command]
pub async fn list_shortcuts(app: AppHandle) -> Vec<(Group, Vec<ResolvedShortcutDef>)> {
    let settings = crate::services::settings_store::current(&app);
    let custom = read_custom_shortcuts(&settings);
    Group::ALL
        .iter()
        .map(|g| {
            let defs = g
                .shortcuts()
                .iter()
                .map(|sc| ResolvedShortcutDef {
                    action: sc.action,
                    accelerator: effective_accelerator(sc, &custom),
                    default_accelerator: sc.accelerator,
                })
                .collect();
            (*g, defs)
        })
        .collect()
}

/// Shortcuts another app holds, for a page that loaded after the failure was announced.
///
/// Async, never on the UI thread: set_group holds the same lock while it waits for the UI thread
/// to register a key, so reading it from the UI thread could deadlock the app.
#[tauri::command]
pub async fn shortcut_failures(app: AppHandle) -> Vec<ShortcutFailure> {
    failures(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn no_accelerator_or_action_is_claimed_twice() {
        let all: Vec<_> = Group::ALL.iter().flat_map(|g| g.shortcuts()).collect();
        let accels: HashSet<_> = all.iter().map(|s| s.accelerator).collect();
        let actions: HashSet<_> = all.iter().map(|s| s.action).collect();
        assert_eq!(accels.len(), all.len(), "an accelerator is in two groups");
        assert_eq!(actions.len(), all.len(), "an action name is used twice");
    }

    #[test]
    fn every_accelerator_parses() {
        // Catches a typo at test time instead of as a registration failure on a user's machine.
        for s in Group::ALL.iter().flat_map(|g| g.shortcuts()) {
            #[cfg(desktop)]
            s.accelerator
                .parse::<tauri_plugin_global_shortcut::Shortcut>()
                .unwrap_or_else(|e| panic!("{} does not parse: {}", s.accelerator, e));
            #[cfg(mobile)]
            let _ = s;
        }
    }

    #[test]
    fn groups_serialize_as_the_frontend_spells_them() {
        assert_eq!(serde_json::to_string(&Group::ViewSwitch).unwrap(), "\"view-switch\"");
        assert_eq!(serde_json::from_str::<Group>("\"presentation\"").unwrap(), Group::Presentation);
    }

    #[test]
    fn custom_shortcuts_override_valid_and_ignore_invalid() {
        let mut settings = serde_json::Map::new();
        settings.insert(
            "customShortcuts".to_string(),
            serde_json::json!({
                "record-toggle": "CommandOrControl+Alt+R",
                "record-pause-toggle": "not-a-valid-key-combo",
                "snip": "   ",
            }),
        );
        let custom = read_custom_shortcuts(&settings);
        assert_eq!(custom.get("record-toggle").map(String::as_str), Some("CommandOrControl+Alt+R"));
        assert!(!custom.contains_key("snip"));
        #[cfg(desktop)]
        assert!(!custom.contains_key("record-pause-toggle"));

        let record_def = ALWAYS.iter().find(|s| s.action == "record-toggle").unwrap();
        let pause_def = RECORDING.iter().find(|s| s.action == "record-pause-toggle").unwrap();
        assert_eq!(effective_accelerator(record_def, &custom), "CommandOrControl+Alt+R");
        #[cfg(desktop)]
        assert_eq!(effective_accelerator(pause_def, &custom), "Alt+Shift+P");
    }
}
