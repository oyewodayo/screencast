// components/Modals/SettingsModal.tsx
import React, { useEffect, useState } from "react";
import {
  IoBrushOutline,
  IoCheckmarkCircleOutline,
  IoClose,
  IoColorPaletteOutline,
  IoContrast,
  IoDocumentTextOutline,
  IoFolderOpenOutline,
  IoHelpCircleOutline,
  IoLockClosedOutline,
  IoMoon,
  IoRefresh,
  IoServerOutline,
  IoSettingsOutline,
  IoSparklesOutline,
  IoSunny,
  IoTrashOutline,
  IoVideocamOutline,
  IoVolumeHighOutline,
  IoLayersOutline,
} from "react-icons/io5";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { AppSettings, DEFAULT_SETTINGS, loadSettings, saveSettings } from "../../utils/appSettings";
import { ThemePreference, useTheme } from "../../contexts/ThemeContext";
import { formatFileSize } from "../../utils/Formater";
import { syncVoicePrefsFromDefaults, ttsStatus } from "../../utils/aiVoice";
import AnnotationSettingsTab from "./AnnotationSettingsTab";
import TtsSettingsTab from "./TtsSettingsTab";
import BrandKitSettingsTab from "./BrandKitSettingsTab";
import GrammarSettingsTab from "./GrammarSettingsTab";
import { ShortcutsSettingsSection } from "./ShortcutsSettingsSection";
import ColorInput from "../common/ColorInput";
import { getShortcutDisplay } from "../../services/globalShortcuts";
import {
  SettingsCard,
  SettingsRow,
  SettingsSegmented,
  SettingsSwitch,
  SettingsToggleRow,
  settingsInputClass,
  settingsSelectClass,
} from "./SettingsPrimitives";

export type SettingsSectionKey =
  | "appearance"
  | "brand"
  | "recording"
  | "storage"
  | "cache"
  | "annotation"
  | "files"
  | "pdf"
  | "grammar"
  | "tts"
  | "privacy"
  | "help";
export type SettingsInitialTarget = SettingsSectionKey | "audio" | "shortcuts";

export interface SettingsModalProps {
  onClose: () => void;
  onSave: (settings: AppSettings) => void;
  onStorageChanged: () => void;
  initialSection?: SettingsInitialTarget;
}

const isWindows = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);

const RECORD_TYPE_OPTIONS: { value: string; label: string; category: "video" | "audio" | "image" }[] = [
  { value: "sva", label: "Screen + Camera + Audio", category: "video" },
  { value: "sa", label: "Screen + Audio", category: "video" },
  { value: "va", label: "Camera + Audio", category: "video" },
  { value: "s", label: "Screen only", category: "video" },
  { value: "c", label: "Screenshot", category: "image" },
  { value: "v", label: "Camera only", category: "video" },
  { value: "a", label: "Audio only", category: "audio" },
];

const EXT_OPTIONS: Record<"video" | "audio" | "image", string[]> = {
  video: ["avi", "mkv", "webm", "mov", "mp4"],
  audio: ["mp3", "wav", "aac", "wma"],
  image: ["png", "jpeg", "webp"],
};

const PDF_TOOL_OPTIONS: { value: AppSettings["pdfDefaultTool"]; label: string }[] = [
  { value: "none", label: "None (Select)" },
  { value: "pen", label: "Pen" },
  { value: "highlighter", label: "Highlighter" },
  { value: "eraser", label: "Eraser" },
];

const PDF_PAGE_TURN_OPTIONS: { id: AppSettings["pdfPageTurn"]; label: string }[] = [
  { id: "flip", label: "Book flip" },
  { id: "instant", label: "Instant" },
];

interface TelemetrySettings {
  enabled: boolean;
  available: boolean;
}

const PrivacySection: React.FC = () => {
  const [telemetry, setTelemetry] = useState<TelemetrySettings | null>(null);

  useEffect(() => {
    invoke<TelemetrySettings>("get_telemetry_settings").then(setTelemetry).catch(console.error);
  }, []);

  const toggle = (enabled: boolean) => {
    setTelemetry((prev) => (prev ? { ...prev, enabled } : prev));
    invoke("set_telemetry_enabled", { enabled }).catch(console.error);
  };

  return (
    <div className="flex flex-col gap-4">
      <SettingsCard title="Telemetry & Diagnostics" icon={<IoLockClosedOutline size={14} />}>
        <SettingsToggleRow
          label="Send anonymous usage statistics and crash reports"
          hint='Helps decide what to fix and build next. Sent: feature usage (e.g. "recording finished" with duration & type), crash details with user paths redacted, app version, OS, and a random install ID deleted when turned off. Never sent: file names, contents, recordings, documents, or typed text.'
          checked={telemetry?.enabled ?? false}
          disabled={!telemetry}
          onChange={toggle}
        />
      </SettingsCard>
      {telemetry && !telemetry.available && (
        <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200/70 dark:border-neutral-800 text-xs text-neutral-500 dark:text-neutral-400">
          <IoLockClosedOutline size={14} className="shrink-0 text-neutral-400" />
          <span>This build has no analytics configured, so nothing is sent either way.</span>
        </div>
      )}
    </div>
  );
};

const THEME_OPTIONS: { id: ThemePreference; label: string; icon: React.ReactNode }[] = [
  { id: "light", label: "Light", icon: <IoSunny size={14} /> },
  { id: "dark", label: "Dark", icon: <IoMoon size={14} /> },
  { id: "system", label: "System", icon: <IoContrast size={14} /> },
];

const HOME_BACKGROUND_OPTIONS: { id: AppSettings["homeBackgroundStyle"]; label: string }[] = [
  { id: "graph", label: "Graph-like" },
  { id: "plain", label: "Plain" },
];

type SectionKey = SettingsSectionKey;
const SECTION_NAV: {
  key: SectionKey;
  label: string;
  subtitle: string;
  icon: React.ReactNode;
}[] = [
  {
    key: "appearance",
    label: "Appearance",
    subtitle: "Theme, home backdrop, window behavior, and startup",
    icon: <IoColorPaletteOutline size={16} />,
  },
  {
    key: "brand",
    label: "Brand Kit",
    subtitle: "Global logo, palette, fonts, and caption look across workspaces",
    icon: <IoSparklesOutline size={16} />,
  },
  {
    key: "recording",
    label: "Recording",
    subtitle: "Controls, countdown, default devices, audio tracks, and video quality",
    icon: <IoVideocamOutline size={16} />,
  },
  {
    key: "storage",
    label: "Storage",
    subtitle: "Choose where Briefcast keeps your recordings, docs, and projects",
    icon: <IoFolderOpenOutline size={16} />,
  },
  {
    key: "cache",
    label: "Cache",
    subtitle: "Manage disposable generated thumbnails and playable previews",
    icon: <IoLayersOutline size={16} />,
  },
  {
    key: "annotation",
    label: "Annotate & Shield",
    subtitle: "Screen drawing ink, presenter hand, and live Privacy Blur",
    icon: <IoBrushOutline size={16} />,
  },
  {
    key: "files",
    label: "Files",
    subtitle: "Trash retention and library cleanup behavior",
    icon: <IoTrashOutline size={16} />,
  },
  {
    key: "pdf",
    label: "PDF Annotator",
    subtitle: "Default reading zoom, page turn animation, and markup colors",
    icon: <IoDocumentTextOutline size={16} />,
  },
  {
    key: "grammar",
    label: "Proofreader",
    subtitle: "Offline grammar, spelling, English dialect, and personal dictionary",
    icon: <IoCheckmarkCircleOutline size={16} />,
  },
  {
    key: "tts",
    label: "Text-to-Speech",
    subtitle: "Offline AI voice, speaking pace, and continuous auto-scroll",
    icon: <IoVolumeHighOutline size={16} />,
  },
  {
    key: "privacy",
    label: "Privacy",
    subtitle: "Anonymous usage diagnostics and crash reporting",
    icon: <IoLockClosedOutline size={16} />,
  },
  {
    key: "help",
    label: "Help & Shortcuts",
    subtitle: "Custom global hotkeys and quick workspace guides",
    icon: <IoHelpCircleOutline size={16} />,
  },
];

interface CacheCategoryInfo {
  namespace: string;
  fileCount: number;
  totalBytes: number;
}

const CACHE_CATEGORY_INFO: Record<string, { label: string; description: string }> = {
  thumb_v1: { label: "Image thumbnails (old)", description: "Earlier gallery-grid previews, before photo rotation was honored." },
  thumb_v2: { label: "Image thumbnails", description: "Gallery-grid preview images for photos." },
  image_clip_v1: { label: "Image clip previews", description: "Still-video previews of photos used as clips in the video editor." },
  video_canvas_v3: { label: "Video project canvases", description: "Blank frames video projects preview on." },
  video_thumb_v1: { label: "Video poster frames", description: "Gallery-grid preview frames for videos." },
  scrub_sprite_v1: { label: "Video scrub-bar previews", description: "Hover-preview thumbnails shown while dragging a video's timeline." },
  heic_v2: { label: "HEIC/HEIF photo previews", description: "Decoded previews for iPhone-style photos." },
  video: { label: "Playable-preview conversions", description: "Re-encoded copies of videos the built-in player can't decode natively (e.g. .avi)." },
};

const ShortcutRow: React.FC<{ keys: string; description: string }> = ({ keys, description }) => (
  <div className="px-4 py-2.5 flex items-center justify-between gap-4">
    <span className="text-[13px] text-neutral-700 dark:text-neutral-300">{description}</span>
    <kbd className="shrink-0 px-2 py-0.5 rounded-md text-[11px] font-mono bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 shadow-[0_1px_0_rgba(0,0,0,0.05)]">
      {keys}
    </kbd>
  </div>
);

const BulletList: React.FC<{ items: React.ReactNode[] }> = ({ items }) => (
  <ul className="list-disc pl-4 space-y-1.5 text-[12.5px] leading-relaxed text-neutral-600 dark:text-neutral-300 marker:text-neutral-300 dark:marker:text-neutral-600">
    {items.map((item, i) => (
      <li key={i}>{item}</li>
    ))}
  </ul>
);

const joinDisplayPath = (parent: string, child: string): string =>
  `${parent}${parent.includes("\\") ? "\\" : "/"}${child}`;

const resolveInitialSection = (target?: SettingsInitialTarget): SettingsSectionKey => {
  if (target === "audio") return "recording";
  if (target === "shortcuts") return "help";
  if (target && SECTION_NAV.some((s) => s.key === target)) return target as SettingsSectionKey;
  return "appearance";
};

const SettingsModal: React.FC<SettingsModalProps> = ({
  onClose,
  onSave,
  onStorageChanged,
  initialSection = "appearance",
}) => {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const { theme, setTheme } = useTheme();
  const [activeSection, setActiveSection] = useState<SettingsSectionKey>(() => resolveInitialSection(initialSection));

  useEffect(() => {
    if (initialSection) {
      setActiveSection(resolveInitialSection(initialSection));
      if (initialSection === "audio") {
        const timer = setTimeout(() => {
          document.getElementById("settings-audio-device")?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 150);
        return () => clearTimeout(timer);
      }
    }
  }, [initialSection]);

  const [launchAtLogin, setLaunchAtLogin] = useState<boolean | null>(null);
  const [launchAtLoginSaved, setLaunchAtLoginSaved] = useState<boolean | null>(null);
  useEffect(() => {
    invoke<boolean>("get_launch_at_login")
      .then((enabled) => {
        setLaunchAtLogin(enabled);
        setLaunchAtLoginSaved(enabled);
      })
      .catch((err) => console.error("Couldn't read the sign-in setting:", err));
  }, []);

  const [ttsReady, setTtsReady] = useState(false);
  useEffect(() => {
    ttsStatus()
      .then((s) => setTtsReady(s.state === "ready"))
      .catch(() => setTtsReady(false));
  }, []);

  const visibleSections = SECTION_NAV.filter((s) => s.key !== "tts" || ttsReady || activeSection === "tts");
  const activeMeta = SECTION_NAV.find((s) => s.key === activeSection) ?? SECTION_NAV[0];

  const [currentDir, setCurrentDir] = useState<string | null>(null);
  const [defaultDir, setDefaultDir] = useState<string | null>(null);
  const [pendingParentDir, setPendingParentDir] = useState<string | null>(null);
  const [pendingIsReset, setPendingIsReset] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);

  const [cacheInfo, setCacheInfo] = useState<CacheCategoryInfo[] | null>(null);
  const [cacheBusy, setCacheBusy] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  const [connectedAudioDevices, setConnectedAudioDevices] = useState<string[] | null>(null);
  const [connectedCameraDevices, setConnectedCameraDevices] = useState<string[] | null>(null);

  const loadDevices = (): void => {
    invoke<string[]>("get_connected_audios").then(setConnectedAudioDevices).catch(console.error);
    invoke<string[]>("get_connected_cameras").then(setConnectedCameraDevices).catch(console.error);
  };

  useEffect(() => {
    (async () => {
      try {
        const [cur, def] = await Promise.all([
          invoke<string>("get_briefcast_dir"),
          invoke<string>("get_default_briefcast_dir"),
        ]);
        setCurrentDir(cur);
        setDefaultDir(def);
      } catch (err) {
        console.error("Failed to load the current storage location:", err);
      }
    })();
    loadDevices();
  }, []);

  const toggleDefaultVideoDevice = (device: string): void => {
    setSettings((prev) => ({
      ...prev,
      defaultVideoDevices: prev.defaultVideoDevices.includes(device)
        ? prev.defaultVideoDevices.filter((d) => d !== device)
        : [...prev.defaultVideoDevices, device],
    }));
  };

  const recordCategory = RECORD_TYPE_OPTIONS.find((o) => o.value === settings.defaultRecordType)?.category ?? "video";
  const isScreenDefault =
    settings.defaultRecordType === "sva" ||
    settings.defaultRecordType === "sa" ||
    settings.defaultRecordType === "s";

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]): void => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleThemeChange = (value: ThemePreference): void => {
    setTheme(value);
    update("theme", value);
  };

  const handleRecordTypeChange = (value: string): void => {
    const newCategory = RECORD_TYPE_OPTIONS.find((o) => o.value === value)?.category ?? "video";
    const validExts = EXT_OPTIONS[newCategory];
    setSettings((prev) => ({
      ...prev,
      defaultRecordType: value,
      defaultFileExt: validExts.includes(prev.defaultFileExt) ? prev.defaultFileExt : validExts[0],
    }));
  };

  const handleSave = (): void => {
    if (launchAtLogin !== null && launchAtLogin !== launchAtLoginSaved) {
      invoke("set_launch_at_login", { enabled: launchAtLogin }).catch((err) =>
        console.error("Couldn't change the sign-in setting:", err)
      );
    }
    saveSettings(settings);
    if (ttsReady) {
      syncVoicePrefsFromDefaults({
        voice: settings.ttsDefaultVoice,
        speed: settings.ttsDefaultSpeed,
        pause: settings.ttsDefaultPause,
      });
    }
    onSave(settings);
    onClose();
  };

  const handleResetDefaults = (): void => {
    setSettings({ ...DEFAULT_SETTINGS });
    setTheme(DEFAULT_SETTINGS.theme);
  };

  const handlePickLocation = async (): Promise<void> => {
    setStorageError(null);
    try {
      const selected = await openFileDialog({
        directory: true,
        multiple: false,
        title: "Choose a new location for your Briefcast folder",
      });
      if (!selected || Array.isArray(selected)) return;
      setPendingIsReset(false);
      setPendingParentDir(selected);
    } catch (err) {
      console.error("Failed to open folder picker:", err);
    }
  };

  const handleArmReset = (): void => {
    setStorageError(null);
    setPendingParentDir(null);
    setPendingIsReset(true);
  };

  const handleCancelStorageChange = (): void => {
    setPendingParentDir(null);
    setPendingIsReset(false);
    setStorageError(null);
  };

  const handleConfirmStorageChange = async (): Promise<void> => {
    if (!pendingIsReset && pendingParentDir == null) return;
    setStorageBusy(true);
    setStorageError(null);
    try {
      const newDir = pendingIsReset
        ? await invoke<string>("reset_briefcast_dir")
        : await invoke<string>("set_briefcast_dir", { newParentDir: pendingParentDir });
      setCurrentDir(newDir);
      setPendingParentDir(null);
      setPendingIsReset(false);
      onStorageChanged();
    } catch (err) {
      setStorageError(String(err));
    } finally {
      setStorageBusy(false);
    }
  };

  const hasPendingStorageChange = pendingParentDir != null || pendingIsReset;

  const loadCacheInfo = async (): Promise<void> => {
    try {
      setCacheInfo(await invoke<CacheCategoryInfo[]>("get_cache_info"));
    } catch (err) {
      console.error("Failed to load cache info:", err);
    }
  };

  useEffect(() => {
    void loadCacheInfo();
  }, []);

  const handleClearCache = async (namespace?: string): Promise<void> => {
    setCacheBusy(namespace ?? "*");
    setCacheError(null);
    try {
      await invoke("clear_preview_cache", { namespace: namespace ?? null });
      await loadCacheInfo();
      setConfirmClearAll(false);
    } catch (err) {
      setCacheError(String(err));
    } finally {
      setCacheBusy(null);
    }
  };

  const totalCacheBytes = cacheInfo?.reduce((sum, c) => sum + c.totalBytes, 0) ?? 0;

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4"
      onMouseDown={(e) => {
        if (storageBusy) return;
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[880px] max-w-[94vw] h-[640px] max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-[#141518] shadow-[0_24px_80px_rgba(0,0,0,0.28)] ring-1 ring-black/[0.07] dark:ring-white/[0.08] overflow-hidden">
        {/* Top Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-neutral-200/80 dark:border-neutral-800/90 shrink-0 bg-white dark:bg-[#141518]">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <IoSettingsOutline size={18} />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 leading-tight">
                Settings
              </h2>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                {activeMeta.label} — {activeMeta.subtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            title="Close"
            disabled={storageBusy}
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 transition-colors disabled:opacity-40"
          >
            <IoClose size={18} />
          </button>
        </div>

        {/* Main Body */}
        <div className="flex-1 flex min-h-0">
          {/* Left Navigation Rail */}
          <nav className="w-52 shrink-0 border-r border-neutral-200/80 dark:border-neutral-800/90 bg-neutral-50/80 dark:bg-neutral-950/40 overflow-y-auto py-3 px-2.5 flex flex-col gap-0.5">
            {visibleSections.map((s) => {
              const active = activeSection === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setActiveSection(s.key)}
                  className={`flex items-center gap-2.5 text-left px-3 py-2 rounded-xl text-[13px] font-medium transition-all duration-100 ${
                    active
                      ? "bg-white dark:bg-neutral-800/90 text-blue-600 dark:text-blue-400 shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.04] dark:ring-white/[0.06]"
                      : "text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-200/50 dark:hover:bg-neutral-800/40"
                  }`}
                >
                  <span
                    className={`shrink-0 ${
                      active ? "text-blue-600 dark:text-blue-400" : "text-neutral-400 dark:text-neutral-500"
                    }`}
                  >
                    {s.icon}
                  </span>
                  <span className="truncate">{s.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Content Pane */}
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {activeSection === "appearance" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Theme & Interface" icon={<IoColorPaletteOutline size={14} />}>
                  <SettingsRow label="Color theme" hint="Choose Light, Dark, or follow your OS appearance automatically.">
                    <div className="w-56">
                      <SettingsSegmented
                        value={theme}
                        options={THEME_OPTIONS}
                        onChange={handleThemeChange}
                        fullWidth
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="Home screen background" hint="Switch between the subtle decorative grid and a plain canvas.">
                    <div className="w-56">
                      <SettingsSegmented
                        value={settings.homeBackgroundStyle}
                        options={HOME_BACKGROUND_OPTIONS}
                        onChange={(v) => update("homeBackgroundStyle", v)}
                        fullWidth
                      />
                    </div>
                  </SettingsRow>
                  <SettingsToggleRow
                    label="Show status bar"
                    hint='The bottom-most row displaying date/time, CPU/RAM usage, OS, and the feedback link.'
                    checked={settings.showDockerStatusBar}
                    onChange={(v) => update("showDockerStatusBar", v)}
                  />
                </SettingsCard>

                <SettingsCard title="Window & Startup" icon={<IoSettingsOutline size={14} />}>
                  <SettingsRow
                    label="When clicking the close button"
                    hint={`In the tray, ${getShortcutDisplay("record-toggle", settings.customShortcuts)} still starts a recording. Click the tray icon to reopen Briefcast, or right-click it to record, snip, or quit.`}
                  >
                    <select
                      className={settingsSelectClass}
                      value={settings.closeToTray === null ? "ask" : settings.closeToTray ? "tray" : "quit"}
                      onChange={(e) =>
                        update("closeToTray", e.target.value === "ask" ? null : e.target.value === "tray")
                      }
                    >
                      <option value="tray">Keep Briefcast in the tray</option>
                      <option value="quit">Quit Briefcast</option>
                      <option value="ask">Ask the first time</option>
                    </select>
                  </SettingsRow>
                  <SettingsToggleRow
                    label="Free memory while in the tray"
                    hint="After a minute in the tray, releases the window to reclaim RAM and rebuilds it when reopened. Recording, shortcuts, and phone remote keep working."
                    checked={settings.releaseWindowInTray}
                    disabled={settings.closeToTray === false}
                    onChange={(v) => update("releaseWindowInTray", v)}
                  />
                  <SettingsToggleRow
                    label="Start Briefcast when I sign in"
                    hint={`Launches silently in the tray so ${getShortcutDisplay("record-toggle", settings.customShortcuts)} works right away.`}
                    checked={launchAtLogin ?? false}
                    disabled={launchAtLogin === null}
                    onChange={(v) => setLaunchAtLogin(v)}
                  />
                </SettingsCard>
              </div>
            )}

            {activeSection === "brand" && <BrandKitSettingsTab settings={settings} update={update} />}

            {activeSection === "recording" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Controls & Behavior" icon={<IoVideocamOutline size={14} />}>
                  <SettingsToggleRow
                    label="Show floating recording pill on start"
                    hint={`Displays the compact timer, mute, marker, and stop pill automatically when capture begins. Press ${getShortcutDisplay("overlay-toggle", settings.customShortcuts)} anytime to toggle it.`}
                    checked={settings.showRecordingOverlayOnStart}
                    onChange={(v) => update("showRecordingOverlayOnStart", v)}
                  />
                  <SettingsToggleRow
                    label="Hide floating pill from recordings"
                    hint="Keeps the floating recording pill visible on your screen while excluding it from the recorded video (Windows 10/11 & macOS)."
                    checked={settings.hideRecordingOverlayFromCapture}
                    onChange={(v) => update("hideRecordingOverlayFromCapture", v)}
                  />
                  <SettingsToggleRow
                    label="Auto-hide floating pill while recording"
                    hint={`Automatically hides the floating pill from your screen a few seconds after capture starts (when not hovered). Press ${getShortcutDisplay("overlay-toggle", settings.customShortcuts)} anytime to bring it back.`}
                    checked={settings.autoHideRecordingOverlay}
                    onChange={(v) => update("autoHideRecordingOverlay", v)}
                  />
                  <SettingsToggleRow
                    label="Countdown before recording"
                    hint="Counts down in the center of your screen before capture starts. Click the countdown or press Record again to cancel."
                    checked={settings.recordingCountdownEnabled}
                    onChange={(v) => update("recordingCountdownEnabled", v)}
                    extraControl={
                      <select
                        className="w-20 text-xs rounded-lg border border-neutral-200 dark:border-neutral-700 px-2 py-1 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 disabled:opacity-45 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                        value={settings.recordingCountdownSeconds}
                        disabled={!settings.recordingCountdownEnabled}
                        onChange={(e) => update("recordingCountdownSeconds", Number(e.target.value))}
                      >
                        {[3, 5, 10].map((s) => (
                          <option key={s} value={s}>
                            {s} sec
                          </option>
                        ))}
                      </select>
                    }
                  />
                  {isWindows && (
                    <SettingsToggleRow
                      label="Mute notifications while recording"
                      hint="Pauses Windows toast notifications (WhatsApp, mail, etc.) while recording and restores them automatically when you stop."
                      checked={settings.muteNotificationsWhileRecording}
                      onChange={(v) => update("muteNotificationsWhileRecording", v)}
                    />
                  )}
                  <SettingsRow
                    label="After stopping a recording"
                    hint="Choose what happens once your finished file is saved."
                  >
                    <select
                      className={settingsSelectClass}
                      value={settings.afterRecordingAction}
                      onChange={(e) =>
                        update("afterRecordingAction", e.target.value as AppSettings["afterRecordingAction"])
                      }
                    >
                      <option value="popup">Show completion popup (default)</option>
                      <option value="editor">Open directly in Video Editor</option>
                      <option value="toast">Save quietly with a toast</option>
                    </select>
                  </SettingsRow>
                  <SettingsToggleRow
                    label="Notify when a recording starts"
                    hint="Shows a toast with the destination path and active shortcuts each time you start recording."
                    checked={settings.notifyOnRecordingStart}
                    onChange={(v) => update("notifyOnRecordingStart", v)}
                  />
                  <SettingsToggleRow
                    label="Show recording panel in bottom bar"
                    hint="Expands the full inline recording panel in the bottom dock. When off, defaults below still apply."
                    checked={settings.showRecordingDocker}
                    onChange={(v) => update("showRecordingDocker", v)}
                  />
                  <SettingsToggleRow
                    label="Show recording panel buttons"
                    hint={`Controls the bottom-right screenshot, source, and record buttons. Press ${getShortcutDisplay("panel-buttons-toggle", settings.customShortcuts)} anytime to hide them before presenting.`}
                    checked={settings.showRecordingPanelButtons}
                    onChange={(v) => update("showRecordingPanelButtons", v)}
                  />
                </SettingsCard>

                <SettingsCard title="Capture Defaults & Devices" icon={<IoServerOutline size={14} />}>
                  <SettingsRow label="Recording type">
                    <select
                      className={settingsSelectClass}
                      value={settings.defaultRecordType}
                      onChange={(e) => handleRecordTypeChange(e.target.value)}
                    >
                      {RECORD_TYPE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsRow label="File format">
                    <select
                      className={settingsSelectClass}
                      value={settings.defaultFileExt}
                      onChange={(e) => update("defaultFileExt", e.target.value)}
                    >
                      {EXT_OPTIONS[recordCategory].map((ext) => (
                        <option key={ext} value={ext}>
                          {ext.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsRow label="File name prefix">
                    <input
                      type="text"
                      className={settingsInputClass}
                      value={settings.defaultFileNamePrefix}
                      onChange={(e) => update("defaultFileNamePrefix", e.target.value)}
                      placeholder="Recording"
                    />
                  </SettingsRow>
                  <SettingsRow id="settings-audio-device" label="Audio device">
                    <select
                      className={settingsSelectClass}
                      value={settings.defaultAudioDevice}
                      onChange={(e) => update("defaultAudioDevice", e.target.value)}
                    >
                      <option value="">First detected device</option>
                      {connectedAudioDevices?.map((device) => (
                        <option key={device} value={device}>
                          {device}
                        </option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsRow
                    label="Video device(s)"
                    hint="Toggle which camera(s) are armed by default."
                    alignTop
                  >
                    <div className="flex items-start gap-2 w-56">
                      <div className="flex-1 min-w-0 rounded-xl border border-neutral-200 dark:border-neutral-700/90 bg-white dark:bg-neutral-800/90 divide-y divide-neutral-100 dark:divide-neutral-700/60 max-h-36 overflow-y-auto">
                        {connectedCameraDevices && connectedCameraDevices.length > 0 ? (
                          connectedCameraDevices.map((device) => {
                            const active = settings.defaultVideoDevices.includes(device);
                            return (
                              <div
                                key={device}
                                className="flex items-center justify-between gap-2 px-2.5 py-2"
                              >
                                <span
                                  className="text-xs text-neutral-800 dark:text-neutral-100 truncate"
                                  title={device}
                                >
                                  {device}
                                </span>
                                <SettingsSwitch
                                  checked={active}
                                  onChange={() => toggleDefaultVideoDevice(device)}
                                  ariaLabel={`Toggle camera ${device}`}
                                />
                              </div>
                            );
                          })
                        ) : (
                          <div className="px-3 py-2.5 text-xs text-neutral-400 dark:text-neutral-500">
                            No video cameras detected
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={loadDevices}
                        title="Refresh device list"
                        className="p-2 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors shrink-0"
                      >
                        <IoRefresh size={14} />
                      </button>
                    </div>
                  </SettingsRow>
                </SettingsCard>

                <SettingsCard title="Audio & Video Quality" icon={<IoVolumeHighOutline size={14} />}>
                  <SettingsToggleRow
                    label="Enhance audio automatically"
                    hint="After each recording: removes background noise, levels your voice, ducks system audio while you speak, and targets consistent loudness."
                    checked={settings.autoEnhanceAudio}
                    onChange={(v) => update("autoEnhanceAudio", v)}
                  />
                  {isScreenDefault && (
                    <SettingsToggleRow
                      label="Include system audio"
                      hint="Captures audio playing through your speakers or headphones (per-app isolation available on Windows)."
                      checked={settings.defaultIncludeSystemAudio}
                      onChange={(v) => update("defaultIncludeSystemAudio", v)}
                    />
                  )}
                  {isScreenDefault && isWindows && (
                    <SettingsToggleRow
                      label="Keep separate mic & system audio tracks"
                      hint={
                        <>
                          Also saves aligned <code className="font-mono">_mic.m4a</code> and{" "}
                          <code className="font-mono">_system.m4a</code> stems beside the video for independent mixing
                          in the Video Editor.
                        </>
                      }
                      checked={settings.keepSeparateAudioTracks}
                      onChange={(v) => update("keepSeparateAudioTracks", v)}
                    />
                  )}
                  {isScreenDefault && (
                    <>
                      <SettingsRow label="Resolution">
                        <select
                          className={settingsSelectClass}
                          value={settings.defaultResolutionWidth ?? ""}
                          onChange={(e) =>
                            update("defaultResolutionWidth", e.target.value ? Number(e.target.value) : null)
                          }
                        >
                          <option value="">Auto — display resolution on GPU</option>
                          <option value="1280">720p</option>
                          <option value="1920">1080p</option>
                          <option value="2560">1440p</option>
                          <option value={7680}>Native</option>
                        </select>
                      </SettingsRow>
                      <SettingsRow
                        label="Frame rate"
                        hint="GPU-accelerated capture (Quick Sync / NVENC / AMF) keeps CPU usage low up to 4K 60fps."
                      >
                        <select
                          className={settingsSelectClass}
                          value={settings.defaultFramerate ?? ""}
                          onChange={(e) => update("defaultFramerate", e.target.value ? Number(e.target.value) : null)}
                        >
                          <option value="">Auto — 60fps on supported GPUs</option>
                          <option value="24">24 fps</option>
                          <option value="30">30 fps</option>
                          <option value="60">60 fps</option>
                        </select>
                      </SettingsRow>
                    </>
                  )}
                </SettingsCard>
              </div>
            )}

            {activeSection === "storage" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Library Location" icon={<IoFolderOpenOutline size={14} />} padded>
                  <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-200">
                    Briefcast files are stored at
                  </div>
                  <div
                    className="text-xs font-mono px-3 py-2 rounded-xl bg-white dark:bg-neutral-800/90 border border-neutral-200/80 dark:border-neutral-700/80 text-neutral-600 dark:text-neutral-300 truncate"
                    title={currentDir ?? undefined}
                  >
                    {currentDir ?? "Loading…"}
                  </div>

                  {hasPendingStorageChange ? (
                    <div className="flex flex-col gap-2.5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 ring-1 ring-amber-200 dark:ring-amber-500/20">
                      <p className="text-xs text-neutral-700 dark:text-neutral-200 leading-relaxed">
                        Move all files and folders to{" "}
                        <span className="font-mono break-all font-medium">
                          {pendingIsReset
                            ? defaultDir
                            : pendingParentDir != null
                            ? joinDisplayPath(pendingParentDir, "Briefcast")
                            : ""}
                        </span>
                        ?
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={storageBusy}
                          onClick={() => void handleConfirmStorageChange()}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
                        >
                          {storageBusy ? "Moving…" : "Move library"}
                        </button>
                        <button
                          type="button"
                          disabled={storageBusy}
                          onClick={handleCancelStorageChange}
                          className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 disabled:opacity-50 transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void handlePickLocation()}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-700 shadow-xs transition-colors"
                      >
                        Change Location…
                      </button>
                      {defaultDir != null && currentDir !== null && currentDir !== defaultDir && (
                        <button
                          type="button"
                          onClick={handleArmReset}
                          className="text-xs text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
                        >
                          Reset to default location
                        </button>
                      )}
                    </div>
                  )}

                  {storageError && <p className="text-xs text-red-500">{storageError}</p>}
                  <p className="text-[11.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    Choosing a new location moves every existing file and folder there — nothing is duplicated or left
                    behind.
                  </p>
                </SettingsCard>
              </div>
            )}

            {activeSection === "cache" && (
              <div className="flex flex-col gap-4">
                <SettingsCard
                  title="Generated Preview Cache"
                  icon={<IoLayersOutline size={14} />}
                  aside={
                    <span className="text-[11px] font-medium tabular-nums text-neutral-500 dark:text-neutral-400">
                      Total: {formatFileSize(totalCacheBytes)}
                    </span>
                  }
                >
                  <div className="px-4 py-3 text-[11.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    Thumbnails and previews Briefcast generates from your files so browsing stays instant. Clearing
                    cache is always safe and never touches your original files.
                  </div>

                  {cacheError && <div className="px-4 py-2 text-xs text-red-500">{cacheError}</div>}

                  {cacheInfo === null ? (
                    <div className="px-4 py-4 text-xs text-neutral-400 dark:text-neutral-500">Loading…</div>
                  ) : cacheInfo.length === 0 ? (
                    <div className="px-4 py-4 text-xs text-neutral-400 dark:text-neutral-500">
                      Nothing cached right now.
                    </div>
                  ) : (
                    cacheInfo.map((c) => {
                      const info = CACHE_CATEGORY_INFO[c.namespace];
                      return (
                        <div key={c.namespace} className="px-4 py-3 flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-neutral-800 dark:text-neutral-100">
                              {info?.label ?? c.namespace}
                            </div>
                            <div className="text-[11.5px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                              {info?.description ? `${info.description} ` : ""}
                              <span className="font-medium text-neutral-600 dark:text-neutral-300 tabular-nums">
                                {c.fileCount} file{c.fileCount === 1 ? "" : "s"} · {formatFileSize(c.totalBytes)}
                              </span>
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={cacheBusy !== null}
                            onClick={() => void handleClearCache(c.namespace)}
                            className="shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 disabled:opacity-50 transition-colors"
                          >
                            {cacheBusy === c.namespace ? "Clearing…" : "Clear"}
                          </button>
                        </div>
                      );
                    })
                  )}

                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 bg-neutral-100/40 dark:bg-neutral-900/60">
                    <span className="text-[11.5px] text-neutral-500 dark:text-neutral-400">
                      Reload after clearing so open galleries pick up fresh previews.
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => window.location.reload()}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
                      >
                        Reload app
                      </button>
                      {confirmClearAll ? (
                        <>
                          <button
                            type="button"
                            disabled={cacheBusy !== null}
                            onClick={() => void handleClearCache()}
                            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
                          >
                            {cacheBusy === "*" ? "Clearing…" : "Confirm clear all"}
                          </button>
                          <button
                            type="button"
                            disabled={cacheBusy !== null}
                            onClick={() => setConfirmClearAll(false)}
                            className="px-2.5 py-1.5 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={cacheBusy !== null || !cacheInfo?.length}
                          onClick={() => setConfirmClearAll(true)}
                          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 border border-red-200/80 dark:border-red-500/20 hover:bg-red-100 dark:hover:bg-red-500/20 disabled:opacity-45 transition-colors"
                        >
                          Clear all cache
                        </button>
                      )}
                    </div>
                  </div>
                </SettingsCard>
              </div>
            )}

            {activeSection === "annotation" && <AnnotationSettingsTab settings={settings} update={update} />}

            {activeSection === "files" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Trash & Retention" icon={<IoTrashOutline size={14} />}>
                  <SettingsRow
                    label="Auto-delete trash after"
                    hint="Deleted files stay recoverable in Trash until this period expires. Set to 0 to keep trashed items until you empty Trash manually."
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={0}
                        max={365}
                        className="w-20 text-right text-[13px] tabular-nums rounded-lg border border-neutral-200 dark:border-neutral-700 px-2.5 py-1.5 bg-white dark:bg-neutral-800 text-neutral-800 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                        value={settings.trashRetentionDays}
                        onChange={(e) => update("trashRetentionDays", Math.max(0, Number(e.target.value) || 0))}
                      />
                      <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400 w-10">
                        {settings.trashRetentionDays <= 0 ? "never" : "days"}
                      </span>
                    </div>
                  </SettingsRow>
                </SettingsCard>
              </div>
            )}

            {activeSection === "grammar" && <GrammarSettingsTab settings={settings} update={update} />}

            {activeSection === "tts" && <TtsSettingsTab settings={settings} update={update} />}

            {activeSection === "privacy" && <PrivacySection />}

            {activeSection === "pdf" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Reading & View" icon={<IoDocumentTextOutline size={14} />}>
                  <SettingsRow label="Starting tool" hint="Active tool selected automatically whenever you open a PDF.">
                    <select
                      className={settingsSelectClass}
                      value={settings.pdfDefaultTool}
                      onChange={(e) => update("pdfDefaultTool", e.target.value as AppSettings["pdfDefaultTool"])}
                    >
                      {PDF_TOOL_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsToggleRow
                    label="Fit to screen on open"
                    hint="Automatically fits PDF pages to the viewport width until you zoom manually."
                    checked={settings.pdfFitOnOpen}
                    onChange={(v) => update("pdfFitOnOpen", v)}
                  />
                  <SettingsRow label="Default zoom" hint="Used when Fit to screen on open is turned off.">
                    <div className={`flex items-center gap-2.5 ${settings.pdfFitOnOpen ? "opacity-40" : ""}`}>
                      <input
                        type="range"
                        min={15}
                        max={300}
                        step={5}
                        disabled={settings.pdfFitOnOpen}
                        value={Math.round(settings.pdfDefaultZoom * 100)}
                        onChange={(e) => update("pdfDefaultZoom", Number(e.target.value) / 100)}
                        className="w-36 accent-blue-600"
                      />
                      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300 tabular-nums w-11 text-right">
                        {Math.round(settings.pdfDefaultZoom * 100)}%
                      </span>
                    </div>
                  </SettingsRow>
                  <SettingsRow label="Two-page turn" hint="Choose animated book flip or instant page swaps.">
                    <div className="w-56">
                      <SettingsSegmented
                        value={settings.pdfPageTurn}
                        options={PDF_PAGE_TURN_OPTIONS}
                        onChange={(v) => update("pdfPageTurn", v)}
                        fullWidth
                      />
                    </div>
                  </SettingsRow>
                </SettingsCard>

                <SettingsCard title="Drawing Defaults" icon={<IoBrushOutline size={14} />}>
                  <SettingsRow label="Pen color">
                    <div className="flex items-center gap-2.5">
                      <span className="text-xs font-mono uppercase text-neutral-400">
                        {settings.pdfDefaultPenColor}
                      </span>
                      <ColorInput
                        value={settings.pdfDefaultPenColor}
                        onChange={(e) => update("pdfDefaultPenColor", e.target.value)}
                        className="w-7 h-7 p-0 border border-black/15 dark:border-white/20 rounded-full cursor-pointer bg-transparent"
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="Highlighter color">
                    <div className="flex items-center gap-2.5">
                      <span className="text-xs font-mono uppercase text-neutral-400">
                        {settings.pdfDefaultHighlighterColor}
                      </span>
                      <ColorInput
                        value={settings.pdfDefaultHighlighterColor}
                        onChange={(e) => update("pdfDefaultHighlighterColor", e.target.value)}
                        className="w-7 h-7 p-0 border border-black/15 dark:border-white/20 rounded-full cursor-pointer bg-transparent"
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="Default stroke width">
                    <div className="flex items-center gap-2.5">
                      <input
                        type="range"
                        min={1}
                        max={20}
                        step={1}
                        value={settings.pdfDefaultStrokeWidth}
                        onChange={(e) => update("pdfDefaultStrokeWidth", Number(e.target.value))}
                        className="w-36 accent-blue-600"
                      />
                      <span className="text-xs font-medium text-neutral-600 dark:text-neutral-300 tabular-nums w-9 text-right">
                        {settings.pdfDefaultStrokeWidth}px
                      </span>
                    </div>
                  </SettingsRow>
                </SettingsCard>
              </div>
            )}

            {activeSection === "help" && (
              <div className="flex flex-col gap-4">
                <SettingsCard title="Global Keyboard Shortcuts" icon={<IoHelpCircleOutline size={14} />} padded>
                  <ShortcutsSettingsSection
                    customShortcuts={settings.customShortcuts ?? {}}
                    onChange={(next) => update("customShortcuts", next)}
                  />
                  <div className="rounded-xl border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900/50">
                    <ShortcutRow
                      keys="Ctrl+K"
                      description="Quick command palette (or Find a tool in the Video Editor)"
                    />
                  </div>
                </SettingsCard>

                <SettingsCard title="File Selection">
                  <div className="px-4 py-2.5 text-[11.5px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    Works while Briefcast is focused. Ctrl/Shift-click applies to the image gallery grid; the sidebar
                    selects via its multi-select controls.
                  </div>
                  <ShortcutRow
                    keys="Ctrl/Cmd+Click"
                    description="Add or remove one photo from the current selection in the gallery"
                  />
                  <ShortcutRow
                    keys="Shift+Click"
                    description="Select every photo between your last click and this one"
                  />
                  <ShortcutRow keys="Esc" description="Clear the current file selection — sidebar or gallery" />
                </SettingsCard>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <SettingsCard title="Recording & Screenshots" padded>
                    <BulletList
                      items={[
                        <>Record screen, webcam, and mic in any combination — Full screen, Monitor, Window, or custom Area/Region.</>,
                        <>Pause, mute mic live, drop chapter markers, or Discard/Retake cleanly mid-recording.</>,
                        <>Capture system audio or isolate a single app's audio via Windows WASAPI Process Loopback.</>,
                      ]}
                    />
                  </SettingsCard>
                  <SettingsCard title="File Library" padded>
                    <BulletList
                      items={[
                        <>Drag and drop files into the sidebar to import into Briefcast.</>,
                        <>Deleted files move safely to Trash first and auto-purge per your retention setting.</>,
                        <>Batch convert video (MP4/MOV/MKV/AVI/WebM), audio, and images offline.</>,
                      ]}
                    />
                  </SettingsCard>
                  <SettingsCard title="Video Editor" padded>
                    <BulletList
                      items={[
                        <>Trim, split, reorder, and batch-edit multi-selected clips on a 60 fps native GPU timeline (with Compact View & auto-scroll).</>,
                        <>Add captions, text/image/blur overlays, PiP webcam layers, Cinema Color grading, and 1-Click Studio Polish.</>,
                        <>Export from the unified Deliver workspace with Saved Export Presets, Publish Pack batch formats, and GPU hardware encoding.</>,
                      ]}
                    />
                  </SettingsCard>
                  <SettingsCard title="Docs, Design & PDF" padded>
                    <BulletList
                      items={[
                        <>Rich Docs editor with KaTeX math, Word import/export, offline Read Aloud, and video linking.</>,
                        <>Design Studio & Whiteboard for visual layouts, 3D Relight, mind maps, and presentations.</>,
                        <>PDF Reader, Annotator & Lossless Merger (4 page layouts, page ranges, external files, Ctrl+F search, and offline Read Aloud).</>,
                      ]}
                    />
                  </SettingsCard>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-neutral-200/80 dark:border-neutral-800/90 shrink-0 bg-neutral-50/70 dark:bg-neutral-950/40">
          <button
            type="button"
            disabled={storageBusy}
            onClick={handleResetDefaults}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-neutral-500 dark:text-neutral-400 hover:text-neutral-800 dark:hover:text-neutral-100 hover:bg-neutral-200/60 dark:hover:bg-neutral-800 transition-colors disabled:opacity-40"
          >
            Reset to defaults
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={storageBusy}
              onClick={onClose}
              className="px-4 py-1.5 rounded-xl text-sm font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={storageBusy}
              onClick={handleSave}
              className="px-4 py-1.5 rounded-xl text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 shadow-xs active:scale-[0.98] transition-all disabled:opacity-50"
            >
              Save changes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SettingsModal;
