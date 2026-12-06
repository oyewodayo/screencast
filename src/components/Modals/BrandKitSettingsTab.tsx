import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  IoCloudUploadOutline,
  IoColorPaletteOutline,
  IoRefreshOutline,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import ColorInput from "../common/ColorInput";
import type { AppSettings } from "../../utils/appSettings";
import {
  BRAND_FONT_CHOICES,
  BRAND_KIT_PRESETS,
  brandFontToWhiteboardStack,
  contrastTextForHex,
  DEFAULT_BRAND_KIT,
  normalizeBrandKit,
  type BrandKit,
  type WatermarkPosition,
} from "../../utils/brandKit";
import { CAPTION_PRESET_ORDER, CAPTION_PRESETS } from "../../utils/captions";
import type { BrandLogoInfo } from "../../hooks/useBrandKit";

interface BrandKitSettingsTabProps {
  settings: AppSettings;
  update: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}

const POSITIONS: { value: WatermarkPosition; label: string }[] = [
  { value: "top-left", label: "Top Left" },
  { value: "top-right", label: "Top Right" },
  { value: "bottom-left", label: "Bottom Left" },
  { value: "bottom-right", label: "Bottom Right" },
];

const BrandKitSettingsTab: React.FC<BrandKitSettingsTabProps> = ({ settings, update }) => {
  const kit = normalizeBrandKit(settings.brandKit);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!kit.logoPath) {
      setLogoPreviewUrl(null);
      return;
    }
    let active = true;
    invoke<string | null>("read_brand_logo_data_url")
      .then((url) => {
        if (active) setLogoPreviewUrl(url);
      })
      .catch(() => {
        if (active) setLogoPreviewUrl(null);
      });
    return () => {
      active = false;
    };
  }, [kit.logoPath]);

  const patchBrand = (patch: Partial<BrandKit>) => {
    update("brandKit", normalizeBrandKit({ ...kit, ...patch }));
  };

  const handlePickLogo = async () => {
    setLogoError(null);
    try {
      const selected = await openFileDialog({
        multiple: false,
        title: "Choose Brand Logo or Watermark",
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
      });
      if (typeof selected !== "string" || !selected) return;
      setUploading(true);
      const info = await invoke<BrandLogoInfo>("save_brand_logo", { sourcePath: selected });
      setLogoPreviewUrl(info.dataUrl);
      patchBrand({ logoPath: info.path, logoAspect: info.aspect });
    } catch (err) {
      setLogoError(String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleClearLogo = async () => {
    setLogoError(null);
    try {
      await invoke("clear_brand_logo");
    } catch {
      // Ignore missing file on disk.
    }
    setLogoPreviewUrl(null);
    patchBrand({ logoPath: null, logoAspect: 1 });
  };

  const headingStack = brandFontToWhiteboardStack(kit.headingFont);
  const bodyStack = brandFontToWhiteboardStack(kit.bodyFont);
  const primaryContrast = contrastTextForHex(kit.primaryColor);
  const accentContrast = contrastTextForHex(kit.accentColor);

  return (
    <div className="space-y-6">
      {/* Live cross-suite preview card */}
      <div className="rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-800 shadow-sm">
        <div
          className="relative px-5 py-4 flex items-center justify-between gap-4"
          style={{
            background: `linear-gradient(135deg, ${kit.primaryColor}, ${kit.secondaryColor})`,
            color: primaryContrast,
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              {logoPreviewUrl && (
                <img
                  src={logoPreviewUrl}
                  alt="Brand logo"
                  className="h-8 max-w-[96px] object-contain rounded bg-white/10 p-0.5"
                />
              )}
              <div className="min-w-0">
                <div
                  className="text-base font-bold leading-tight truncate"
                  style={{ fontFamily: headingStack }}
                >
                  {kit.name.trim() || "Your Brand Name"}
                </div>
                <div
                  className="text-xs opacity-85 truncate"
                  style={{ fontFamily: bodyStack }}
                >
                  {kit.tagline.trim() || "One setup -> Video Editor, Whiteboard, Design Studio & Docs"}
                </div>
              </div>
            </div>
          </div>
          <span
            className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold shadow-sm"
            style={{
              backgroundColor: kit.accentColor,
              color: accentContrast,
              fontFamily: bodyStack,
              textTransform: kit.captionUppercase ? "uppercase" : "none",
            }}
          >
            {CAPTION_PRESETS[kit.captionPreset]?.label ?? "Caption"}
          </span>
        </div>
        <div
          className="px-5 py-3 flex items-center justify-between gap-3 border-t border-black/5 dark:border-white/10"
          style={{ backgroundColor: kit.backgroundColor, color: kit.textColor }}
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate" style={{ fontFamily: headingStack }}>
              Heading in {kit.headingFont}
            </div>
            <div className="text-[11px] opacity-80 truncate" style={{ fontFamily: bodyStack }}>
              Body copy in {kit.bodyFont} · {kit.website.trim() || "yourbrand.com"}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {[kit.primaryColor, kit.secondaryColor, kit.accentColor, kit.backgroundColor, kit.textColor].map(
              (c, i) => (
                <span
                  key={`${c}-${i}`}
                  title={c}
                  className="w-5 h-5 rounded-full border border-black/15 shadow-xs"
                  style={{ backgroundColor: c }}
                />
              )
            )}
          </div>
        </div>
      </div>

      {/* 1-click starter palettes */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 flex items-center gap-1.5">
            <IoSparklesOutline className="w-3.5 h-3.5" />
            Starter Kits
          </span>
          <button
            type="button"
            onClick={() => update("brandKit", { ...DEFAULT_BRAND_KIT, logoPath: kit.logoPath, logoAspect: kit.logoAspect })}
            className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
          >
            <IoRefreshOutline className="w-3.5 h-3.5" />
            Reset colors & fonts
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {BRAND_KIT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => patchBrand(preset.patch)}
              className="flex items-center gap-2 px-2.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 hover:border-blue-400 dark:hover:border-blue-500 bg-white dark:bg-neutral-900/50 text-left transition-colors"
            >
              <span
                className="w-6 h-6 rounded-md shrink-0 border border-black/10"
                style={{
                  background: `linear-gradient(135deg, ${preset.patch.primaryColor}, ${preset.patch.secondaryColor})`,
                }}
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-neutral-800 dark:text-neutral-100 truncate">
                  {preset.label}
                </span>
                <span className="block text-[10px] text-neutral-400 truncate">
                  {preset.patch.headingFont}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Identity */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          Brand Identity
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Brand / Studio name</span>
            <input
              type="text"
              value={kit.name}
              onChange={(e) => patchBrand({ name: e.target.value })}
              placeholder="Acme Studio"
              className="w-full px-2.5 py-1.5 rounded-lg text-sm bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Website / handle</span>
            <input
              type="text"
              value={kit.website}
              onChange={(e) => patchBrand({ website: e.target.value })}
              placeholder="acmestudio.com"
              className="w-full px-2.5 py-1.5 rounded-lg text-sm bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
            />
          </label>
        </div>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Tagline (letterheads & title cards)</span>
          <input
            type="text"
            value={kit.tagline}
            onChange={(e) => patchBrand({ tagline: e.target.value })}
            placeholder="Design & engineering briefings"
            className="w-full px-2.5 py-1.5 rounded-lg text-sm bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100 focus:outline-none focus:ring-2 focus:ring-blue-500/40"
          />
        </label>
      </div>

      {/* Logo & Watermark */}
      <div className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          Logo & Video Watermark
        </h3>
        <div className="flex items-center gap-3 p-3 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-900/40">
          <div className="w-16 h-16 rounded-lg border border-dashed border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-950 flex items-center justify-center overflow-hidden shrink-0">
            {logoPreviewUrl ? (
              <img src={logoPreviewUrl} alt="Brand logo" className="max-w-full max-h-full object-contain p-1" />
            ) : (
              <IoColorPaletteOutline className="w-6 h-6 text-neutral-300 dark:text-neutral-600" />
            )}
          </div>
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="text-xs text-neutral-600 dark:text-neutral-300">
              {kit.logoPath
                ? "Logo saved locally — ready for Video overlays, Scenes Pro, Whiteboard, Design Studio, and Docs letterheads."
                : "Upload a PNG/JPG/WebP logo (transparent PNG works best for watermarks)."}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={uploading}
                onClick={() => void handlePickLogo()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 hover:opacity-90 disabled:opacity-50 transition-opacity"
              >
                <IoCloudUploadOutline className="w-3.5 h-3.5" />
                {uploading ? "Saving…" : kit.logoPath ? "Replace Logo" : "Upload Logo"}
              </button>
              {kit.logoPath && (
                <button
                  type="button"
                  onClick={() => void handleClearLogo()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-colors"
                >
                  <IoTrashOutline className="w-3.5 h-3.5" />
                  Remove
                </button>
              )}
            </div>
            {logoError && <p className="text-[11px] text-red-500">{logoError}</p>}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Watermark corner</span>
            <select
              value={kit.watermarkPosition}
              onChange={(e) => patchBrand({ watermarkPosition: e.target.value as WatermarkPosition })}
              className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100"
            >
              {POSITIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-neutral-700 dark:text-neutral-300">Opacity</span>
              <span className="text-neutral-400 tabular-nums">{Math.round(kit.watermarkOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.15}
              max={1}
              step={0.05}
              value={kit.watermarkOpacity}
              onChange={(e) => patchBrand({ watermarkOpacity: Number(e.target.value) })}
              className="w-full accent-blue-500"
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-neutral-700 dark:text-neutral-300">Logo width</span>
              <span className="text-neutral-400 tabular-nums">{Math.round(kit.watermarkSize * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.05}
              max={0.22}
              step={0.01}
              value={kit.watermarkSize}
              onChange={(e) => patchBrand({ watermarkSize: Number(e.target.value) })}
              className="w-full accent-blue-500"
            />
          </div>
        </div>
      </div>

      {/* Brand Palette */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          Color Palette
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {(
            [
              { key: "primaryColor", label: "Primary" },
              { key: "secondaryColor", label: "Secondary" },
              { key: "accentColor", label: "Accent" },
              { key: "backgroundColor", label: "Surface" },
              { key: "textColor", label: "Text" },
            ] as const
          ).map(({ key, label }) => (
            <div
              key={key}
              className="flex flex-col items-center gap-1.5 p-2 rounded-lg border border-neutral-200/80 dark:border-neutral-800 bg-white dark:bg-neutral-900/40"
            >
              <ColorInput
                value={kit[key]}
                onChange={(color) => patchBrand({ [key]: color })}
                className="w-8 h-8 rounded-md cursor-pointer border border-black/15"
              />
              <span className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300">{label}</span>
              <span className="text-[10px] font-mono text-neutral-400 uppercase">{kit[key]}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Typography */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          Typography (Bundled Offline Fonts)
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Heading font</span>
            <select
              value={kit.headingFont}
              onChange={(e) => patchBrand({ headingFont: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg text-sm bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100"
            >
              {BRAND_FONT_CHOICES.map((f) => (
                <option key={f.family} value={f.family}>
                  {f.label} ({f.category})
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Body font</span>
            <select
              value={kit.bodyFont}
              onChange={(e) => patchBrand({ bodyFont: e.target.value })}
              className="w-full px-2.5 py-1.5 rounded-lg text-sm bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100"
            >
              {BRAND_FONT_CHOICES.map((f) => (
                <option key={f.family} value={f.family}>
                  {f.label} ({f.category})
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {/* Default Caption Look */}
      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400 dark:text-neutral-500">
          Default Video Caption Look
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Caption style</span>
            <select
              value={kit.captionPreset}
              onChange={(e) => patchBrand({ captionPreset: e.target.value as BrandKit["captionPreset"] })}
              className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100"
            >
              {CAPTION_PRESET_ORDER.map((id) => (
                <option key={id} value={id}>
                  {CAPTION_PRESETS[id]?.label ?? id}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">Position</span>
            <select
              value={kit.captionPosition}
              onChange={(e) =>
                patchBrand({ captionPosition: e.target.value as BrandKit["captionPosition"] })
              }
              className="w-full px-2.5 py-1.5 rounded-lg text-xs bg-neutral-100 dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 text-neutral-900 dark:text-neutral-100"
            >
              <option value="bottom">Bottom</option>
              <option value="middle">Middle</option>
              <option value="top">Top</option>
            </select>
          </label>
          <label className="flex items-center gap-2 py-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={kit.captionUppercase}
              onChange={(e) => patchBrand({ captionUppercase: e.target.checked })}
              className="rounded accent-blue-600"
            />
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              UPPERCASE captions
            </span>
          </label>
        </div>
      </div>
    </div>
  );
};

export default BrandKitSettingsTab;
