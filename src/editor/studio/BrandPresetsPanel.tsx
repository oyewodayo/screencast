// src/editor/studio/BrandPresetsPanel.tsx
//
// Phase D — Global Brand Kit & Shareable `.briefpreset` Style Macros panel
// inside StudioLeftRail's "Brand" tab.

import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  IoAddCircleOutline,
  IoCheckmarkCircleOutline,
  IoCloseCircleOutline,
  IoCloudDownloadOutline,
  IoCloudUploadOutline,
  IoColorPaletteOutline,
  IoImageOutline,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import ColorInput from "../../components/common/ColorInput";
import type { BrandLogoInfo } from "../../hooks/useBrandKit";
import { loadSettings, updateSettings } from "../../utils/appSettings";
import {
  BRAND_FONT_CHOICES,
  buildBrandCaptionPatch,
  buildBrandLogoOverlayRect,
  buildBrandStudioScreenStyle,
  normalizeBrandKit,
  type BrandKit,
  type WatermarkPosition,
} from "../../utils/brandKit";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import { useEditor } from "../EditorContext";
import {
  BUILTIN_STYLE_MACROS,
  buildBrandedScene,
  capturePresetFromClip,
  exportBriefPresetPack,
  importBriefPresetPack,
  loadCustomStyleMacros,
  saveCustomStyleMacros,
  type StyleMacroPreset,
} from "../presets/stylePresets";
import { endStudioDrag, startStudioDrag } from "./studioDrag";

export const BrandPresetsPanel: React.FC = () => {
  const editor = useEditor();
  const { editStore, selection, totalOutputDuration } = editor;

  const [kit, setKit] = useState<BrandKit>(() => normalizeBrandKit(loadSettings().brandKit));
  const [customMacros, setCustomMacros] = useState<StyleMacroPreset[]>(() =>
    loadCustomStyleMacros()
  );
  const [newMacroName, setNewMacroName] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [insertingKind, setInsertingKind] = useState<"intro" | "outro" | null>(null);
  const [logoPreviewUrl, setLogoPreviewUrl] = useState<string | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [applyBackdrop, setApplyBackdrop] = useState(true);
  const [applyLogo, setApplyLogo] = useState(true);
  const [applyCaptions, setApplyCaptions] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const binImages = useMemo(
    () => (editStore.projectAssets ?? []).filter((a) => a.kind === "image"),
    [editStore.projectAssets]
  );

  const saveLogoFromPath = async (sourcePath: string) => {
    setUploadingLogo(true);
    try {
      const info = await invoke<BrandLogoInfo>("save_brand_logo", { sourcePath });
      setLogoPreviewUrl(info.dataUrl);
      patchKit({ logoPath: info.path, logoAspect: info.aspect });
      // Also refresh any "Brand Logo" elements already on timeline scenes so the new logo appears immediately.
      for (const sc of editStore.scenes) {
        if (sc.elements.some((el) => el.kind === "image" && el.name === "Brand Logo")) {
          editStore.updateScene(sc.id, (prev) => ({
            ...prev,
            elements: prev.elements.map((el) =>
              el.kind === "image" && el.name === "Brand Logo"
                ? { ...el, image: { ...(el.image ?? { fit: "contain" }), src: info.path } }
                : el
            ),
          }));
        }
      }
      flash("Brand logo updated app-wide.");
    } catch (err) {
      flash(`Could not save logo: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setUploadingLogo(false);
    }
  };

  const handlePickLogo = async () => {
    const selected = await openFileDialog({
      multiple: false,
      title: "Choose Brand Logo or Watermark",
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
    });
    if (typeof selected !== "string" || !selected) return;
    await saveLogoFromPath(selected);
  };

  const handleClearLogo = async () => {
    try {
      await invoke("clear_brand_logo");
    } catch {
      // Ignore if file already removed.
    }
    setLogoPreviewUrl(null);
    patchKit({ logoPath: null, logoAspect: 1 });
    flash("Brand logo removed.");
  };

  const flash = (msg: string) => {
    setFeedback(msg);
    window.setTimeout(() => setFeedback((cur) => (cur === msg ? null : cur)), 2800);
  };

  const patchKit = (patch: Partial<BrandKit>) => {
    setKit((prev) => {
      const next = normalizeBrandKit({ ...prev, ...patch });
      updateSettings({ brandKit: next });
      return next;
    });
  };

  const targetClipIds = useMemo(() => {
    if (selection?.kind === "clip" && selection.ids.length > 0) return selection.ids;
    if (editor.activeClipEffects?.id) return [editor.activeClipEffects.id];
    if (editStore.clips[0]) return [editStore.clips[0].id];
    return [];
  }, [selection, editor.activeClipEffects?.id, editStore.clips]);

  const primaryClip = useMemo(
    () => editStore.clips.find((c) => c.id === targetClipIds[targetClipIds.length - 1]) ?? null,
    [editStore.clips, targetClipIds]
  );

  const getProjectFrameAspect = () => {
    const frame = editStore.canvas ?? editor.activeClipEffects?.frame;
    return frame && frame.height > 0 ? frame.width / frame.height : 16 / 9;
  };

  const isBrandLogoSrc = (p?: string) => {
    if (!p) return false;
    if (kit.logoPath && p === kit.logoPath) return true;
    const norm = p.replace(/\\/g, "/").toLowerCase();
    return norm.endsWith("/brand/logo.png");
  };

  const findBrandWatermarks = () =>
    editStore.imageOverlays.filter(
      (o) => o.brandWatermark === true || isBrandLogoSrc(o.src) || isBrandLogoSrc(o.originalSrc)
    );

  const activeBrandWatermarks = findBrandWatermarks();
  const hasBrandBackdrop = Boolean(editStore.screenStyle);
  const hasAppliedBrand = hasBrandBackdrop || activeBrandWatermarks.length > 0;

  // Stamps or updates the single Brand Logo watermark across the timeline without stacking duplicates.
  const upsertBrandLogoWatermark = (nextKit: BrandKit = kit) => {
    if (!nextKit.logoPath || totalOutputDuration <= 0.2) return false;
    const rect = buildBrandLogoOverlayRect(nextKit, getProjectFrameAspect());
    const existing = findBrandWatermarks();
    if (existing.length > 0) {
      // Keep the first watermark (preserving any transparent cutout already applied) and remove any accidental duplicates.
      const [primary, ...dupes] = existing;
      for (const d of dupes) editStore.deleteImageOverlay(d.id);
      editStore.updateImageOverlayContent(primary.id, {
        ...(primary.originalSrc ? { originalSrc: nextKit.logoPath } : { src: nextKit.logoPath }),
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        opacity: nextKit.watermarkOpacity,
        brandWatermark: true,
      });
      editor.setSelectedImageOverlayId(primary.id);
      return true;
    }
    const id = editStore.addImageOverlay(
      nextKit.logoPath,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      totalOutputDuration
    );
    if (id) {
      editStore.updateImageOverlayContent(id, {
        opacity: nextKit.watermarkOpacity,
        brandWatermark: true,
      });
      editor.setSelectedImageOverlayId(id);
      return true;
    }
    return false;
  };

  // Moves/resizes all stamped Brand Logo watermarks across the timeline immediately when position/size/opacity changes.
  const syncWatermarkAcrossProject = (patch: Partial<BrandKit>) => {
    const nextKit = normalizeBrandKit({ ...kit, ...patch });
    patchKit(patch);
    const existing = findBrandWatermarks();
    if (existing.length === 0) return;
    const rect = buildBrandLogoOverlayRect(nextKit, getProjectFrameAspect());
    for (const o of existing) {
      editStore.updateImageOverlayContent(o.id, {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        opacity: nextKit.watermarkOpacity,
        brandWatermark: true,
      });
    }
  };

  const handleApplyBrandToProject = () => {
    const appliedParts: string[] = [];

    // 1. Apply Brand Screen Style gradient backdrop (optional)
    if (applyBackdrop) {
      editStore.setScreenStyle(buildBrandStudioScreenStyle(kit));
      appliedParts.push("backdrop");
    }

    // 2. Apply Brand Caption look if captions exist (optional)
    if (applyCaptions && editStore.captions) {
      editStore.updateCaptionSettings(buildBrandCaptionPatch(kit));
      appliedParts.push("captions");
    }

    // 3. Stamp or update Brand Logo watermark across timeline (optional, deduplicated)
    if (applyLogo && kit.logoPath && totalOutputDuration > 0.2) {
      if (upsertBrandLogoWatermark(kit)) appliedParts.push("logo");
    }

    if (appliedParts.length === 0) {
      flash("Select at least one brand option (or upload a logo) to apply.");
      return;
    }
    flash(`Applied brand ${appliedParts.join(" + ")} (Ctrl+Z to undo).`);
  };

  const handleApplyLogoOnly = () => {
    if (!kit.logoPath) {
      flash("Upload a brand logo first.");
      return;
    }
    if (totalOutputDuration <= 0.2) {
      flash("Add a clip or scene to the timeline first.");
      return;
    }
    if (upsertBrandLogoWatermark(kit)) {
      flash("Brand logo applied across timeline (no backdrop added).");
    }
  };

  const handleRemoveBrandBackdrop = () => {
    editStore.setScreenStyle(null);
    flash("Extra brand backdrop removed.");
  };

  const handleUnapplyBrand = () => {
    if (editStore.screenStyle) {
      editStore.setScreenStyle(null);
    }
    const watermarks = findBrandWatermarks();
    for (const o of watermarks) {
      editStore.deleteImageOverlay(o.id);
    }
    if (selection?.kind === "image" && watermarks.some((w) => w.id === selection.id)) {
      editor.clearSelection();
    }
    flash("Brand backdrop and logo watermark removed from project.");
  };

  const handleInsertBrandScene = async (kind: "intro" | "outro") => {
    if (insertingKind) return;
    setInsertingKind(kind);
    try {
      const frame = editor.activeClipEffects?.frame ?? { width: 1920, height: 1080 };
      const at =
        kind === "intro"
          ? 0
          : Math.max(0, totalOutputDuration > 3 ? totalOutputDuration - 3 : getPlayheadOutputTime());
      const created = await editStore.addScene(at, frame);
      if (created) {
        editStore.updateScene(created.id, (existing) => buildBrandedScene(existing, kit, kind));
        editor.setSelectedSceneId(created.id);
        flash(`Inserted branded ${kind} scene.`);
      }
    } finally {
      setInsertingKind(null);
    }
  };

  const applyMacroTo = (macro: StyleMacroPreset, clipIds: string[]) => {
    if (clipIds.length === 0) return;
    const firstClipId = editStore.clips[0]?.id;
    editStore.updateClipsEffects(clipIds, (clip) => {
      const next: Parameters<typeof editStore.updateClipsEffects>[1] = {};
      if (macro.patch.colorFilter !== undefined) next.colorFilter = macro.patch.colorFilter;
      if (macro.patch.grade !== undefined) next.grade = macro.patch.grade;
      if (macro.patch.fx !== undefined) next.fx = macro.patch.fx;
      if (macro.patch.kenBurns !== undefined) next.kenBurns = macro.patch.kenBurns;
      if (macro.patch.speed !== undefined) next.speed = macro.patch.speed;
      if (macro.patch.transitionIn !== undefined && clip.id !== firstClipId) {
        next.transitionIn = macro.patch.transitionIn;
      }
      return next;
    });
    flash(`Applied "${macro.name}" to ${clipIds.length} clip(s).`);
  };

  const handleSaveCurrentClipMacro = () => {
    if (!primaryClip) {
      flash("Select a clip first to save its look.");
      return;
    }
    const created = capturePresetFromClip(
      primaryClip,
      newMacroName.trim() || `My Look ${customMacros.length + 1}`
    );
    const next = [created, ...customMacros];
    setCustomMacros(next);
    saveCustomStyleMacros(next);
    setNewMacroName("");
    flash(`Saved "${created.name}" macro.`);
  };

  const handleDeleteCustomMacro = (id: string) => {
    const next = customMacros.filter((m) => m.id !== id);
    setCustomMacros(next);
    saveCustomStyleMacros(next);
  };

  const handleExportPack = () => {
    const toExport = customMacros.length > 0 ? customMacros : BUILTIN_STYLE_MACROS;
    const json = exportBriefPresetPack(toExport);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(kit.name.trim() || "briefcast").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.briefpreset`;
    a.click();
    URL.revokeObjectURL(url);
    flash(`Exported ${toExport.length} preset(s) to .briefpreset`);
  };

  const handleImportPack = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    const { presets, error } = importBriefPresetPack(text);
    if (error) {
      flash(error);
      return;
    }
    const existingIds = new Set(customMacros.map((m) => m.id));
    const merged = [
      ...presets.filter((p) => !existingIds.has(p.id)),
      ...customMacros,
    ];
    setCustomMacros(merged);
    saveCustomStyleMacros(merged);
    flash(`Imported ${presets.length} style preset(s).`);
  };

  const allMacros = [...customMacros, ...BUILTIN_STYLE_MACROS];

  return (
    <div className="space-y-3.5">
      {feedback && (
        <div className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-emerald-200 text-[10.5px] flex items-center gap-1.5">
          <IoCheckmarkCircleOutline size={13} className="shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* ---------------- GLOBAL BRAND KIT ---------------- */}
      <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-neutral-200 flex items-center gap-1.5">
            <IoColorPaletteOutline size={13} className="text-blue-300" />
            Global Brand Kit
          </span>
          <span className="text-[9.5px] text-neutral-500">Synced app-wide</span>
        </div>

        {/* Brand Logo Upload / Preview / Bin Picker */}
        <div className="flex items-center gap-2 p-1.5 rounded-lg bg-black/30 border border-white/[0.07]">
          <div className="w-10 h-10 rounded-md bg-white/[0.06] border border-white/10 flex items-center justify-center overflow-hidden shrink-0">
            {logoPreviewUrl ? (
              <img
                src={logoPreviewUrl}
                alt="Brand logo"
                className="w-full h-full object-contain p-0.5"
              />
            ) : (
              <IoImageOutline size={18} className="text-neutral-500" />
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={uploadingLogo}
                onClick={() => void handlePickLogo()}
                className="flex-1 py-1 px-2 rounded bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-[10.5px] font-medium text-neutral-100 truncate transition-colors"
              >
                {uploadingLogo ? "Saving…" : kit.logoPath ? "Change Logo…" : "Upload Logo…"}
              </button>
              {kit.logoPath && (
                <button
                  type="button"
                  title="Remove brand logo"
                  onClick={() => void handleClearLogo()}
                  className="p-1 rounded bg-white/[0.05] hover:bg-rose-500/20 text-neutral-400 hover:text-rose-300 transition-colors"
                >
                  <IoTrashOutline size={12} />
                </button>
              )}
            </div>
            {binImages.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const p = e.target.value;
                  if (p) void saveLogoFromPath(p);
                }}
                className="w-full px-1.5 py-0.5 rounded bg-[#18181f] border border-white/10 text-[10px] text-neutral-300"
              >
                <option value="">Or pick from Project Bin…</option>
                {binImages.map((a) => (
                  <option key={a.id} value={a.path}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <input
            type="text"
            value={kit.name}
            onChange={(e) => patchKit({ name: e.target.value })}
            placeholder="Brand / Channel Name"
            className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={kit.tagline}
            onChange={(e) => patchKit({ tagline: e.target.value })}
            placeholder="Tagline (used on intros)"
            className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={kit.website}
            onChange={(e) => patchKit({ website: e.target.value })}
            placeholder="Website / @handle (outros)"
            className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-blue-500"
          />
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              ["Primary", "primaryColor"],
              ["Secondary", "secondaryColor"],
              ["Accent", "accentColor"],
            ] as const
          ).map(([label, key]) => (
            <div
              key={key}
              className="flex flex-col items-center gap-1 p-1.5 rounded-lg bg-black/30 border border-white/[0.07]"
            >
              <ColorInput
                value={kit[key]}
                title={`Pick ${label.toLowerCase()} brand color`}
                onChange={(e) => patchKit({ [key]: e.target.value })}
                className="w-6 h-5 rounded-sm ring-1 ring-white/25 cursor-pointer"
              />
              <span className="text-[9.5px] text-neutral-400">{label}</span>
            </div>
          ))}
        </div>

        <select
          value={kit.headingFont}
          onChange={(e) => patchKit({ headingFont: e.target.value })}
          className="w-full px-2 py-1 rounded-md bg-[#18181f] border border-white/10 text-[11px] text-neutral-100"
        >
          {BRAND_FONT_CHOICES.map((f) => (
            <option key={f.family} value={f.family}>
              Heading Font: {f.label}
            </option>
          ))}
        </select>

        {/* Logo Position Across Board + Size / Opacity */}
        {kit.logoPath && (
          <div className="p-2 rounded-lg bg-black/30 border border-white/[0.07] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] uppercase tracking-wider text-neutral-400">
                Logo Position (Across Project)
              </span>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {(
                [
                  ["top-left", "TL", "Top Left"],
                  ["top-right", "TR", "Top Right"],
                  ["center", "Mid", "Center"],
                  ["bottom-left", "BL", "Bottom Left"],
                  ["bottom-right", "BR", "Bottom Right"],
                ] as [WatermarkPosition, string, string][]
              ).map(([pos, shortLbl, fullLbl]) => {
                const active = kit.watermarkPosition === pos;
                return (
                  <button
                    key={pos}
                    type="button"
                    title={`Place brand logo at ${fullLbl}`}
                    onClick={() => syncWatermarkAcrossProject({ watermarkPosition: pos })}
                    className={`py-1 rounded text-[10px] font-medium border transition-colors ${
                      active
                        ? "bg-blue-600/35 border-blue-400/75 text-blue-100"
                        : "bg-white/[0.04] hover:bg-white/[0.1] border-white/10 text-neutral-300"
                    }`}
                  >
                    {shortLbl}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2 text-[9.5px] text-neutral-400">
              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Size</span>
                  <span className="font-mono text-neutral-200">{Math.round(kit.watermarkSize * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.04}
                  max={0.26}
                  step={0.01}
                  value={kit.watermarkSize}
                  onChange={(e) => syncWatermarkAcrossProject({ watermarkSize: parseFloat(e.target.value) })}
                  className="w-full h-1 accent-blue-500 bg-white/10 rounded cursor-pointer"
                />
              </label>
              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Opacity</span>
                  <span className="font-mono text-neutral-200">{Math.round(kit.watermarkOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.02}
                  value={kit.watermarkOpacity}
                  onChange={(e) => syncWatermarkAcrossProject({ watermarkOpacity: parseFloat(e.target.value) })}
                  className="w-full h-1 accent-blue-500 bg-white/10 rounded cursor-pointer"
                />
              </label>
            </div>
          </div>
        )}

        {/* Granular Apply Toggles so extra backdrop is optional */}
        <div className="flex items-center justify-between gap-1 text-[10px] text-neutral-300 px-0.5">
          <label className="flex items-center gap-1 cursor-pointer select-none" title="Apply Brand gradient frame backdrop around the video">
            <input
              type="checkbox"
              checked={applyBackdrop}
              onChange={(e) => setApplyBackdrop(e.target.checked)}
              className="accent-blue-500 rounded"
            />
            Backdrop
          </label>
          <label className="flex items-center gap-1 cursor-pointer select-none" title="Stamp Brand Logo across the whole timeline">
            <input
              type="checkbox"
              checked={applyLogo}
              disabled={!kit.logoPath}
              onChange={(e) => setApplyLogo(e.target.checked)}
              className="accent-blue-500 rounded disabled:opacity-40"
            />
            Logo
          </label>
          <label className="flex items-center gap-1 cursor-pointer select-none" title="Style captions with Brand accent color">
            <input
              type="checkbox"
              checked={applyCaptions}
              onChange={(e) => setApplyCaptions(e.target.checked)}
              className="accent-blue-500 rounded"
            />
            Captions
          </label>
        </div>

        <button
          type="button"
          onClick={handleApplyBrandToProject}
          className="w-full py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
        >
          <IoSparklesOutline size={13} />
          Apply Brand to Project
        </button>

        {/* Quick Logo-Only & Unapply / Remove Backdrop Actions */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={!kit.logoPath}
            title="Stamp or update only the Brand Logo watermark without adding a background frame"
            onClick={handleApplyLogoOnly}
            className="py-1.5 px-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] disabled:opacity-40 border border-white/10 text-[10.5px] font-medium text-neutral-100 transition-colors"
          >
            Logo Only
          </button>
          <button
            type="button"
            disabled={!hasAppliedBrand}
            title="Remove Brand backdrop frame and Brand logo watermark from this project"
            onClick={handleUnapplyBrand}
            className="py-1.5 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-35 border border-rose-400/35 text-[10.5px] font-medium text-rose-200 flex items-center justify-center gap-1 transition-colors"
          >
            <IoCloseCircleOutline size={12} />
            Unapply Brand
          </button>
        </div>

        {hasBrandBackdrop && (
          <button
            type="button"
            onClick={handleRemoveBrandBackdrop}
            className="w-full py-1 px-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-[10px] font-medium text-amber-200 transition-colors"
          >
            Remove Extra Backdrop Only
          </button>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={insertingKind !== null}
            onClick={() => void handleInsertBrandScene("intro")}
            className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200"
          >
            {insertingKind === "intro" ? "Adding…" : "+ Brand Intro"}
          </button>
          <button
            type="button"
            disabled={insertingKind !== null}
            onClick={() => void handleInsertBrandScene("outro")}
            className="py-1.5 px-2 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[10.5px] text-neutral-200"
          >
            {insertingKind === "outro" ? "Adding…" : "+ Brand Outro"}
          </button>
        </div>
      </div>

      {/* ---------------- REUSABLE STYLE MACROS (.briefpreset) ---------------- */}
      <div className="space-y-2 pt-1 border-t border-white/[0.07]">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
            Style Macros (.briefpreset)
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Import .briefpreset pack"
              className="p-1 rounded bg-white/[0.05] hover:bg-white/[0.12] text-neutral-300"
            >
              <IoCloudUploadOutline size={13} />
            </button>
            <button
              type="button"
              onClick={handleExportPack}
              title="Export .briefpreset pack"
              className="p-1 rounded bg-white/[0.05] hover:bg-white/[0.12] text-neutral-300"
            >
              <IoCloudDownloadOutline size={13} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".briefpreset,.json"
              className="hidden"
              onChange={(e) => void handleImportPack(e)}
            />
          </div>
        </div>

        {/* Save current clip's look */}
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={newMacroName}
            onChange={(e) => setNewMacroName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSaveCurrentClipMacro();
            }}
            placeholder="Save clip look as…"
            className="flex-1 min-w-0 px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-blue-500"
          />
          <button
            type="button"
            onClick={handleSaveCurrentClipMacro}
            title="Save selected clip's color, FX, motion & transition as a reusable preset"
            className="px-2 py-1 rounded-md bg-blue-600/25 hover:bg-blue-600/35 border border-blue-400/40 text-blue-100 text-[10.5px] font-medium flex items-center gap-1 shrink-0"
          >
            <IoAddCircleOutline size={13} /> Save
          </button>
        </div>

        {/* Macro Cards */}
        <div className="space-y-1.5">
          {allMacros.map((macro) => (
            <div
              key={macro.id}
              draggable
              onDragStart={(e) =>
                startStudioDrag(e, {
                  kind: "style-macro",
                  patch: macro.patch,
                  label: macro.name,
                })
              }
              onDragEnd={endStudioDrag}
              title="Click Apply or drag directly onto any clip on the timeline"
              className="p-2 rounded-lg bg-white/[0.03] hover:bg-white/[0.06] border border-white/[0.08] space-y-1.5 transition-colors cursor-grab active:cursor-grabbing"
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: macro.accent }}
                  />
                  <span className="text-[11px] font-semibold text-neutral-100 truncate">
                    {macro.name}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[9px] uppercase tracking-wide text-neutral-500">
                    {macro.category}
                  </span>
                  {!macro.builtin && (
                    <button
                      type="button"
                      onClick={() => handleDeleteCustomMacro(macro.id)}
                      title="Delete custom macro"
                      className="p-0.5 rounded hover:bg-red-500/20 text-neutral-500 hover:text-red-300"
                    >
                      <IoTrashOutline size={11} />
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[10px] text-neutral-400 leading-snug">{macro.description}</p>
              <div className="flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  disabled={targetClipIds.length === 0}
                  onClick={() => applyMacroTo(macro, targetClipIds)}
                  className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-blue-600/30 disabled:opacity-35 text-[10px] font-medium text-neutral-200 transition-colors"
                >
                  Apply Clip
                </button>
                <button
                  type="button"
                  disabled={editStore.clips.length === 0}
                  onClick={() =>
                    applyMacroTo(
                      macro,
                      editStore.clips.map((c) => c.id)
                    )
                  }
                  className="flex-1 py-1 rounded bg-white/[0.06] hover:bg-blue-600/30 disabled:opacity-35 text-[10px] font-medium text-neutral-200 transition-colors"
                >
                  Apply All ({editStore.clips.length})
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default BrandPresetsPanel;
