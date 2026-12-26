// src/editor/registerStoreCommands.ts
//
// Binds deterministic, store-level editor mutations onto EditorCommandBus.
// Because these handlers operate directly on `UseVideoEditStoreResult` and
// the unified selection/mode state, they work identically whether triggered
// by EditorMenuBar, Right Inspector, Keyboard Shortcuts, or Phase B's MCP / AI Director —
// even if a specific timeline UI popover isn't open.

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { removeBackground } from "../utils/backgroundRemoval";
import { startCaptionJob } from "../utils/captionJobStore";
import {
  generateSubjectCutoutFx,
  getSubjectCutoutPreset,
  resolveSubjectCutoutTarget,
} from "../utils/subjectCutoutFx";
import type { UseVideoEditStoreResult } from "../hooks/useVideoEditStore";
import { clipOutputDuration } from "../utils/clipTiming";
import { classifyProjectAssetKind, isImageClipPath } from "../utils/videoEditTypes";
import { STAGE_HEIGHT, defaultStageProps, type StageElement } from "../utils/stage/stageTypes";
import type { EditorCommandBus } from "./editorCommands";
import type { SelectionAction } from "./editorSelection";
import type { EditorCanvasMode, EditorSelection } from "./editorTypes";

export interface StoreCommandBindingsInput {
  bus: EditorCommandBus;
  getEditStore: () => UseVideoEditStoreResult;
  getSelection: () => EditorSelection;
  dispatchSelection: (action: SelectionAction) => void;
  setCanvasMode: (mode: EditorCanvasMode) => void;
  getOutputTime: () => number;
  getTotalDuration: () => number;
}

export function registerStoreCommands(input: StoreCommandBindingsInput): () => void {
  const {
    bus,
    getEditStore,
    getSelection,
    dispatchSelection,
    setCanvasMode,
    getOutputTime,
    getTotalDuration,
  } = input;

  return bus.registerMany({
    "selection.set": (cmd) => {
      dispatchSelection({ type: "set", selection: cmd.selection });
      return { ok: true };
    },

    "selection.clear": () => {
      dispatchSelection({ type: "clear" });
      return { ok: true };
    },

    "selection.selectAllClips": () => {
      const clips = getEditStore().clips;
      if (clips.length === 0) return { ok: false, error: "No clips to select" };
      dispatchSelection({
        type: "select-clips",
        ids: clips.map((c) => c.id),
      });
      return { ok: true, data: { count: clips.length } };
    },

    "mode.set": (cmd) => {
      setCanvasMode(cmd.mode);
      return { ok: true };
    },

    "edit.undo": () => {
      const store = getEditStore();
      if (!store.canUndo) return { ok: false, error: "Nothing to undo" };
      store.undo();
      return { ok: true };
    },

    "edit.redo": () => {
      const store = getEditStore();
      if (!store.canRedo) return { ok: false, error: "Nothing to redo" };
      store.redo();
      return { ok: true };
    },

    "clip.insertPath": async (cmd) => {
      const store = getEditStore();
      const idx =
        typeof cmd.atIndex === "number"
          ? Math.max(0, Math.min(store.clips.length, Math.round(cmd.atIndex)))
          : store.clips.length;
      const inserted = await store.insertClipAt(cmd.sourcePath, idx);
      return inserted
        ? { ok: true, data: { sourcePath: cmd.sourcePath, atIndex: idx } }
        : { ok: false, error: `Could not insert media clip: ${cmd.sourcePath}` };
    },

    "clip.reorder": (cmd) => {
      const store = getEditStore();
      if (
        cmd.fromIndex < 0 ||
        cmd.toIndex < 0 ||
        cmd.fromIndex >= store.clips.length ||
        cmd.toIndex >= store.clips.length
      ) {
        return { ok: false, error: "Clip index out of range" };
      }
      store.reorderClip(cmd.fromIndex, cmd.toIndex);
      return { ok: true };
    },

    "clip.updateEffects": (cmd) => {
      const store = getEditStore();
      if (cmd.clipIds.length === 0) {
        return { ok: false, error: "No clip IDs supplied" };
      }
      const patch: Record<string, unknown> = {};
      if (cmd.patch.colorFilter !== undefined) patch.colorFilter = cmd.patch.colorFilter;
      if (cmd.patch.grade !== undefined) patch.grade = cmd.patch.grade;
      if (cmd.patch.kenBurns !== undefined) patch.kenBurns = cmd.patch.kenBurns;
      if (cmd.patch.crop !== undefined) patch.crop = cmd.patch.crop;
      if (cmd.patch.transitionIn !== undefined) patch.transitionIn = cmd.patch.transitionIn;
      if (cmd.patch.speed !== undefined) patch.speed = cmd.patch.speed;
      if (cmd.patch.volume !== undefined) patch.volume = cmd.patch.volume;
      if (cmd.patch.muted !== undefined) patch.muted = cmd.patch.muted;
      if (cmd.patch.flipHorizontal !== undefined) patch.flipHorizontal = cmd.patch.flipHorizontal;
      store.updateClipsEffects(
        cmd.clipIds,
        patch as Parameters<UseVideoEditStoreResult["updateClipsEffects"]>[1]
      );
      return { ok: true, data: { updated: cmd.clipIds.length } };
    },

    "clip.setTransition": (cmd) => {
      const store = getEditStore();
      if (!store.clips.some((c) => c.id === cmd.clipId)) {
        return { ok: false, error: `Clip "${cmd.clipId}" not found` };
      }
      store.updateClipsEffects([cmd.clipId], { transitionIn: cmd.transition ?? undefined });
      return { ok: true };
    },

    "clip.duplicate": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const ids =
        cmd.clipIds && cmd.clipIds.length > 0
          ? cmd.clipIds
          : sel?.kind === "clip"
            ? sel.ids
            : store.clips[0]
              ? [store.clips[0].id]
              : [];
      if (ids.length === 0) return { ok: false, error: "No clip selected to duplicate" };
      if (ids.length > 1) store.duplicateClips(ids);
      else store.duplicateClip(ids[0]);
      return { ok: true, data: { duplicated: ids.length } };
    },

    "clip.delete": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const ids =
        cmd.clipIds && cmd.clipIds.length > 0
          ? cmd.clipIds
          : sel?.kind === "clip"
            ? sel.ids
            : [];
      if (ids.length === 0) return { ok: false, error: "No clip selected to delete" };
      store.deleteClips(ids);
      return { ok: true, data: { deleted: ids.length } };
    },

    "clip.flipHorizontal": (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const targetId =
        cmd.clipId ??
        (sel?.kind === "clip" ? sel.primaryId : undefined) ??
        store.clips[0]?.id;
      const clip = store.clips.find((c) => c.id === targetId);
      if (!clip) return { ok: false, error: "No clip to flip" };
      store.updateClipsEffects([clip.id], { flipHorizontal: !clip.flipHorizontal });
      return { ok: true, data: { clipId: clip.id, flipHorizontal: !clip.flipHorizontal } };
    },

    "clip.cutRanges": (cmd) => {
      const store = getEditStore();
      if (cmd.ranges.length === 0) return { ok: false, error: "No ranges provided" };
      // Map output-timeline ranges onto clip-local source ranges.
      const cuts: { clipId: string; start: number; end: number }[] = [];
      let cursor = 0;
      for (const clip of store.clips) {
        const dur = clipOutputDuration(clip);
        const clipStart = cursor;
        const clipEnd = cursor + dur;
        cursor = clipEnd;
        const speed = clip.speed ?? 1;
        for (const r of cmd.ranges) {
          const ovStart = Math.max(clipStart, r.start);
          const ovEnd = Math.min(clipEnd, r.end);
          if (ovEnd - ovStart > 0.02) {
            cuts.push({
              clipId: clip.id,
              start: clip.start + (ovStart - clipStart) * speed,
              end: clip.start + (ovEnd - clipStart) * speed,
            });
          }
        }
      }
      if (cuts.length === 0) return { ok: false, error: "Ranges do not intersect any clips" };
      store.cutClipRanges(cuts);
      return { ok: true, data: { cutCount: cuts.length } };
    },

    "clip.group": (cmd) => {
      const store = getEditStore();
      if (cmd.clipIds.length < 2) {
        return { ok: false, error: "Select at least 2 clips to create a compound group" };
      }
      const groupId = `grp_${crypto.randomUUID().slice(0, 8)}`;
      const groupName = cmd.name?.trim() || "Compound Clip";
      store.updateClipsEffects(cmd.clipIds, { groupId, groupName });
      return { ok: true, data: { groupId, groupName, count: cmd.clipIds.length } };
    },

    "clip.ungroup": (cmd) => {
      const store = getEditStore();
      const targetIds = cmd.groupId
        ? store.clips.filter((c) => c.groupId === cmd.groupId).map((c) => c.id)
        : (cmd.clipIds ?? []);
      if (targetIds.length === 0) return { ok: false, error: "No grouped clips found to ungroup" };
      store.updateClipsEffects(targetIds, { groupId: undefined, groupName: undefined });
      return { ok: true, data: { ungrouped: targetIds.length } };
    },

    "overlay.createCustomScene": async (cmd) => {
      const store = getEditStore();
      const at = Math.max(0, cmd.spec.startTime ?? getOutputTime());
      const created = await store.addScene(at, { width: 1920, height: 1080 });
      if (!created) return { ok: false, error: "Could not create custom StageScene" };

      const idMap = new Map<string, string>();
      const elements: StageElement[] = cmd.spec.elements.map((el, i) => {
        const realId = crypto.randomUUID();
        if (el.id) idMap.set(el.id, realId);
        idMap.set(`el_${i}`, realId);
        return {
          id: realId,
          kind: el.kind,
          name: el.text?.slice(0, 24) || `${el.kind} ${i + 1}`,
          fit: el.kind === "text" ? "hug" : undefined,
          textLook:
            el.kind === "text"
              ? {
                  fontFamily: "inter-bold",
                  fontSize: el.fontSize ?? 48,
                  textAlign: "center",
                  backgroundColor: el.backgroundColor,
                  cornerStyle: el.cornerStyle ?? "rounded",
                  paddingX: el.backgroundColor ? 24 : 0,
                  paddingY: el.backgroundColor ? 12 : 0,
                }
              : undefined,
          shape: el.kind === "shape" ? { radius: 18 } : undefined,
          enter: { dx: 0, dy: 24, scale: 0.94, blur: 6 },
          props: defaultStageProps({
            x: Math.round(el.x * 1920),
            y: Math.round(el.y * STAGE_HEIGHT),
            width: Math.round(el.width * 1920),
            height: Math.round(el.height * STAGE_HEIGHT),
            text: el.text,
            color: el.color ?? "#f8fafc",
            visible: el.visible ?? true,
          }),
        };
      });

      const beats =
        cmd.spec.beats && cmd.spec.beats.length > 0
          ? cmd.spec.beats.map((b) => {
              const changes: Record<string, { visible: boolean }> = {};
              for (const refId of b.revealIds ?? []) {
                const mapped = idMap.get(refId);
                if (mapped) changes[mapped] = { visible: true };
              }
              return { id: crypto.randomUUID(), hold: Math.max(0.4, b.hold), sound: "pop" as const, changes };
            })
          : [{ id: crypto.randomUUID(), hold: 3.0, sound: "whoosh" as const, changes: {} }];

      store.updateScene(created.id, (existing) => ({
        ...existing,
        name: cmd.spec.name || "AI Motion Scene",
        background: cmd.spec.background
          ? {
              kind: "gradient",
              from: cmd.spec.background.from,
              to: cmd.spec.background.to,
              angle: cmd.spec.background.angle ?? 135,
            }
          : { kind: "none" },
        elements,
        beats,
        spring: "snappy",
        stagger: 0.05,
      }));
      dispatchSelection({ type: "select-scene", id: created.id });
      return { ok: true, data: { id: created.id, elementCount: elements.length, beatCount: beats.length } };
    },

    "overlay.addText": (cmd) => {
      const store = getEditStore();
      const total = Math.max(0.5, getTotalDuration());
      const start = Math.max(0, Math.min(total - 0.1, cmd.startTime ?? getOutputTime()));
      const end = Math.max(start + 0.5, Math.min(total, cmd.endTime ?? start + 4));
      const id = store.addTextOverlay(
        cmd.x ?? 0.25,
        cmd.y ?? 0.42,
        0.5,
        cmd.fontSize ?? 0.06,
        start,
        end
      );
      if (!id) return { ok: false, error: "Failed to add text overlay" };
      const patch: Record<string, unknown> = { text: cmd.text };
      if (cmd.color) patch.color = cmd.color;
      store.updateTextOverlayContent(
        id,
        patch as Parameters<UseVideoEditStoreResult["updateTextOverlayContent"]>[1]
      );
      dispatchSelection({ type: "select-text", id });
      return { ok: true, data: { id } };
    },

    "overlay.updateText": (cmd) => {
      const store = getEditStore();
      if (!store.textOverlays.some((o) => o.id === cmd.id)) {
        return { ok: false, error: `Text overlay "${cmd.id}" not found` };
      }
      store.updateTextOverlayContent(
        cmd.id,
        cmd.patch as Parameters<UseVideoEditStoreResult["updateTextOverlayContent"]>[1]
      );
      return { ok: true };
    },

    "overlay.addAdjustment": () => {
      const store = getEditStore();
      const total = Math.max(0.5, getTotalDuration());
      const start = Math.max(0, Math.min(total - 0.1, getOutputTime()));
      const end = Math.max(start + 0.5, Math.min(total, start + 5));
      const id = store.addAdjustmentLayer(start, end);
      if (!id) return { ok: false, error: "Failed to add adjustment layer" };
      dispatchSelection({ type: "select-adjustment", id });
      return { ok: true, data: { id } };
    },

    "overlay.deleteSelected": () => {
      const store = getEditStore();
      const sel = getSelection();
      if (!sel) return { ok: false, error: "Nothing selected" };
      switch (sel.kind) {
        case "text":
          store.deleteTextOverlay(sel.id);
          break;
        case "image":
          store.deleteImageOverlay(sel.id);
          break;
        case "blur":
          store.deleteBlurOverlay(sel.id);
          break;
        case "pip":
          store.deletePipOverlay(sel.id);
          break;
        case "audio":
          store.deleteAudioOverlay(sel.id);
          break;
        case "adjustment":
          store.deleteAdjustmentLayer(sel.id);
          break;
        case "scene":
          store.deleteScene(sel.id);
          break;
        case "clip":
          store.deleteClips(sel.ids);
          break;
        case "edge":
          store.setEdgeTransition(sel.edge, null);
          break;
      }
      dispatchSelection({ type: "clear" });
      return { ok: true };
    },

    "overlay.clearBlurs": () => {
      const store = getEditStore();
      const count = store.clearAllBlurOverlays();
      if (getSelection()?.kind === "blur") {
        dispatchSelection({ type: "clear" });
      }
      return { ok: true, data: { removed: count } };
    },

    "project.setScreenStyle": (cmd) => {
      getEditStore().setScreenStyle(cmd.style);
      return { ok: true };
    },

    "project.setEdgeTransition": (cmd) => {
      getEditStore().setEdgeTransition(cmd.edge, cmd.transition);
      return { ok: true };
    },

    "project.saveSnapshot": (cmd) => {
      const snap = getEditStore().saveSnapshot(cmd.name);
      if (!snap) return { ok: false, error: "Could not save snapshot" };
      return { ok: true, data: { snapshot: snap } };
    },

    "project.restoreSnapshot": (cmd) => {
      const restored = getEditStore().restoreSnapshot(cmd.id);
      if (!restored) return { ok: false, error: `Snapshot "${cmd.id}" not found` };
      return { ok: true };
    },

    "bin.addAssets": (cmd) => {
      const added = getEditStore().addProjectAssets(cmd.paths);
      return { ok: true, data: { added: added.length, assets: added } };
    },

    "bin.removeAsset": (cmd) => {
      getEditStore().removeProjectAsset(cmd.id);
      return { ok: true };
    },

    "bin.addToScene": async (cmd) => {
      const store = getEditStore();
      const sel = getSelection();
      const now = getOutputTime();

      // Measure natural image dimensions cleanly so screenshots/cutouts never distort.
      const measureImage = (filePath: string): Promise<{ w: number; h: number }> =>
        new Promise((resolve) => {
          if (typeof Image === "undefined") {
            resolve({ w: 1280, h: 720 });
            return;
          }
          const img = new Image();
          img.onload = () =>
            resolve({
              w: img.naturalWidth || 1280,
              h: img.naturalHeight || 720,
            });
          img.onerror = () => resolve({ w: 1280, h: 720 });
          img.src = convertFileSrc(filePath);
        });

      const { w: natW, h: natH } = await measureImage(cmd.path);
      const aspect = natW > 0 && natH > 0 ? natW / natH : 16 / 9;

      // Pick target scene: explicit sceneId > selected scene > scene at playhead > create new scene.
      let targetId =
        cmd.sceneId ??
        (sel?.kind === "scene" ? sel.id : undefined) ??
        store.scenes.find((s) => now >= s.startTime && now <= s.startTime + 20)?.id;

      if (!targetId) {
        const canvas = store.canvas;
        const frame = canvas ? { width: canvas.width, height: canvas.height } : { width: 1920, height: 1080 };
        const created = await store.addScene(Math.max(0, now), frame);
        if (!created) return { ok: false, error: "Could not create a Stage Scene for this image" };
        targetId = created.id;
      }

      const stem = (cmd.path.split(/[\\/]/).pop() ?? "Image").replace(/\.[^/.]+$/, "");
      const elementId = crypto.randomUUID();

      store.updateScene(targetId, (scene) => {
        const maxW = scene.width * (cmd.isCutout ? 0.44 : 0.68);
        const maxH = scene.height * (cmd.isCutout ? 0.62 : 0.66);
        let drawW = maxW;
        let drawH = drawW / aspect;
        if (drawH > maxH) {
          drawH = maxH;
          drawW = drawH * aspect;
        }
        drawW = Math.round(drawW);
        drawH = Math.round(drawH);

        // Place cutouts in lower-right foreground (pop-out effect); center regular screenshots.
        const x = cmd.isCutout
          ? Math.round(scene.width - drawW - scene.width * 0.06)
          : Math.round((scene.width - drawW) / 2);
        const y = cmd.isCutout
          ? Math.round(scene.height - drawH - scene.height * 0.04)
          : Math.round((scene.height - drawH) / 2);

        const el: StageElement = {
          id: elementId,
          kind: "image",
          name: stem,
          props: defaultStageProps({
            x,
            y,
            width: drawW,
            height: drawH,
            visible: true,
          }),
          image: { src: cmd.path, fit: "contain" },
          ...(cmd.isCutout
            ? { shape: { shadow: { color: "rgba(0,0,0,0.38)", blur: 28, x: 0, y: 12 } } }
            : {
                shape: {
                  radius: 24,
                  shadow: { color: "rgba(0,0,0,0.34)", blur: 36, x: 0, y: 16 },
                },
              }),
        };

        return {
          ...scene,
          elements: [...scene.elements, el],
        };
      });

      dispatchSelection({ type: "select-scene", id: targetId });
      return { ok: true, data: { sceneId: targetId, elementId } };
    },

    "bin.addAsLayer": async (cmd) => {
      const store = getEditStore();
      const kind = cmd.kind ?? classifyProjectAssetKind(cmd.path);
      if (!kind) return { ok: false, error: "Unsupported asset file type" };

      const total = Math.max(5, getTotalDuration());
      const start = Math.max(0, Math.min(total - 0.1, getOutputTime()));

      if (kind === "image") {
        const measure = (): Promise<{ w: number; h: number }> =>
          new Promise((resolve) => {
            if (typeof Image === "undefined") return resolve({ w: 1280, h: 720 });
            const img = new Image();
            img.onload = () => resolve({ w: img.naturalWidth || 1280, h: img.naturalHeight || 720 });
            img.onerror = () => resolve({ w: 1280, h: 720 });
            img.src = convertFileSrc(cmd.path);
          });
        const { w, h } = await measure();
        const canvas = store.canvas;
        const frameAspect = canvas && canvas.height > 0 ? canvas.width / canvas.height : 16 / 9;
        const imgAspect = h > 0 ? w / h : 16 / 9;
        const widthFrac = 0.42;
        const heightFrac = Math.min(0.75, (widthFrac * frameAspect) / imgAspect);
        const x = (1 - widthFrac) / 2;
        const y = (1 - heightFrac) / 2;
        const end = Math.min(total, start + 4);
        const id = store.addImageOverlay(cmd.path, x, y, widthFrac, heightFrac, start, end);
        if (!id) return { ok: false, error: "Could not add image layer" };
        dispatchSelection({ type: "select-image", id });
        return { ok: true, data: { id, kind: "image" } };
      }

      if (kind === "video") {
        let dur = 5;
        try {
          const info = await invoke<{ duration?: number }>("get_conversion_info", { inputPath: cmd.path });
          if (info?.duration && info.duration > 0.2) dur = info.duration;
        } catch {}
        const end = Math.min(Math.max(total, start + dur), start + Math.min(dur, 15));
        const id = store.addPipOverlay(cmd.path, dur, 0.56, 0.54, 0.38, 0.38, start, end);
        if (!id) return { ok: false, error: "Could not add PiP / B-Roll layer" };
        dispatchSelection({ type: "select-pip", id });
        return { ok: true, data: { id, kind: "video" } };
      }

      // Audio track at playhead
      let dur = 10;
      try {
        const info = await invoke<{ duration?: number }>("get_conversion_info", { inputPath: cmd.path });
        if (info?.duration && info.duration > 0.2) dur = info.duration;
      } catch {}
      const end = start + dur;
      const id = store.addAudioOverlay(cmd.path, dur, start, end);
      if (!id) return { ok: false, error: "Could not add audio track" };
      dispatchSelection({ type: "select-audio", id });
      return { ok: true, data: { id, kind: "audio" } };
    },

    "magic.addPromoScene": async (cmd) => {
      const store = getEditStore();
      const { PROMO_LAUNCH_TEMPLATES, KINETIC_LAUNCH_TEMPLATES, findPromoTemplate } = await import("./magic/promoTemplates");
      const { loadSettings } = await import("../utils/appSettings");
      const { normalizeBrandKit } = await import("../utils/brandKit");
      const { sceneDuration } = await import("../utils/stage/stageEditing");

      const brand = normalizeBrandKit(loadSettings().brandKit);
      const canvas = store.canvas;
      const frame = canvas
        ? { width: canvas.width, height: canvas.height }
        : { width: 1920, height: 1080 };
      const stageWidth = Math.round((frame.width / Math.max(1, frame.height)) * STAGE_HEIGHT);

      // If an unmuted audio track already has BPM, sync the Color-Flip beat hold to 4 beats!
      const musicWithBpm = store.audioOverlays.find((a) => !a.muted && a.bpm && a.bpm > 50);
      const beatHoldSec = musicWithBpm?.bpm
        ? Math.max(0.9, Math.min(2.2, (60 / musicWithBpm.bpm) * 4))
        : 1.4;

      const templates =
        cmd.templateId === "full-launch-pack"
          ? PROMO_LAUNCH_TEMPLATES
          : cmd.templateId === "kinetic-launch-pack"
            ? KINETIC_LAUNCH_TEMPLATES
            : (() => {
                const found = findPromoTemplate(cmd.templateId);
                return found ? [found] : [];
              })();

      if (templates.length === 0) {
        return { ok: false, error: `Unknown promo template: ${cmd.templateId}` };
      }

      if (templates.length > 1) {
        store.saveSnapshot("Before Launch Promo Pack");
      }

      const isPack = cmd.templateId === "full-launch-pack" || cmd.templateId === "kinetic-launch-pack";
      // If building a full promo pack onto a fresh blank project with only the untouched "Your title" placeholder scene,
      // remove that placeholder once the pack is added so the promo starts cleanly at 0:00.
      const defaultPlaceholderSceneId =
        isPack &&
        store.clips.length === 1 &&
        store.scenes.length === 1 &&
        store.clips[0].sceneId === store.scenes[0].id &&
        store.scenes[0].elements.some((el) => el.kind === "text" && el.props.text === "Your title")
          ? store.scenes[0].id
          : null;

      let cursor = isPack ? Math.max(0, getTotalDuration()) : Math.max(0, getOutputTime());
      const createdIds: string[] = [];

      for (const tpl of templates) {
        const freshStore = getEditStore();
        const added = await freshStore.addScene(cursor, frame);
        if (!added) continue;
        const built = tpl.build({
          id: added.id,
          width: stageWidth,
          startTime: added.startTime,
          brand,
          assets: freshStore.projectAssets,
          headline: cmd.headline,
          tagline: cmd.tagline,
          keywords: cmd.keywords,
          beatHoldSec,
        });
        getEditStore().updateScene(added.id, () => built);
        createdIds.push(added.id);
        cursor = Math.max(added.startTime + sceneDuration(built), getTotalDuration());
      }

      if (defaultPlaceholderSceneId && createdIds.length > 0) {
        getEditStore().deleteScene(defaultPlaceholderSceneId);
      }

      if (createdIds.length === 0) {
        return { ok: false, error: "Could not add promo scene(s)" };
      }
      dispatchSelection({ type: "select-scene", id: createdIds[0] });
      const firstScene = getEditStore().scenes.find((s) => s.id === createdIds[0]);
      if (firstScene) {
        void bus.dispatch(
          { type: "transport.seek", outputTime: firstScene.startTime + 0.6 },
          "system"
        );
      }
      return {
        ok: true,
        data: { count: createdIds.length, sceneIds: createdIds },
      };
    },

    "magic.applyCineticFx": async (cmd) => {
      const store = getEditStore();
      if (store.scenes.length === 0) {
        return { ok: false, error: "Add a Motion Scene to the timeline first." };
      }
      const {
        addInlineSentenceToScene,
        addPassingBurstToScene,
        addSplitInvertHeadlineToScene,
      } = await import("../utils/stage/stageEditing");
      const { analyzeTimelinePace, tightenSceneSlowBeats } = await import("../utils/timelinePaceAudit");
      const { snapSceneBeatsToMusic, toggleAudioReactivePulse } = await import("../utils/stage/stageBeatSync");

      const sel = getSelection();
      const targetScene =
        (sel?.kind === "scene" ? store.scenes.find((s) => s.id === sel.id) : undefined) ??
        store.scenes[0];

      const summaryBits: string[] = [];

      if (cmd.tightenPace) {
        let acc = 0;
        const outputStarts: number[] = [];
        const clipDurations: number[] = [];
        for (const c of store.clips) {
          outputStarts.push(acc);
          const d = clipOutputDuration(c);
          clipDurations.push(d);
          acc += d;
        }
        const report = analyzeTimelinePace({
          clips: store.clips,
          outputStarts,
          clipDurations,
          scenes: store.scenes,
          totalDuration: acc,
        });
        let tightenedCount = 0;
        for (const sc of store.scenes) {
          const nextSc = tightenSceneSlowBeats(sc, report.slowZones);
          if (nextSc !== sc) {
            store.updateScene(sc.id, () => nextSc);
            tightenedCount++;
          }
        }
        summaryBits.push(
          tightenedCount > 0 ? `Tightened slow holds in ${tightenedCount} scene(s)` : "Pace already tight"
        );
      }

      const beatTimes = store.audioOverlays.flatMap((a) =>
        a.muted || !a.beats
          ? []
          : a.beats
              .map((t) => a.startTime + (t - a.trimStart))
              .filter((t) => t >= a.startTime && t <= a.endTime)
      );

      store.updateScene(targetScene.id, (sc) => {
        let next = sc;
        if (cmd.motionBlur !== undefined) {
          next = { ...next, motionBlur: cmd.motionBlur <= 0 ? undefined : cmd.motionBlur };
          summaryBits.push(cmd.motionBlur <= 0 ? "Motion blur off" : `Motion blur ${Math.round(cmd.motionBlur * 100)}%`);
        }
        if (cmd.beatTransition !== undefined) {
          next = {
            ...next,
            beats: next.beats.map((b, i) => {
              if (i === 0) return b;
              if (cmd.beatIndex !== undefined && i !== cmd.beatIndex) return b;
              return {
                ...b,
                transition:
                  cmd.beatTransition === "none"
                    ? undefined
                    : { kind: cmd.beatTransition!, duration: b.transition?.duration ?? 0.38, axis: b.transition?.axis ?? "x" },
              };
            }),
          };
          summaryBits.push(`Transition: ${cmd.beatTransition}`);
        }
        if (cmd.lightSpill !== undefined) {
          const hero =
            next.elements.find((e) => e.kind === "device" || e.kind === "image") ??
            next.elements.find((e) => e.kind !== "stack");
          if (hero) {
            next = {
              ...next,
              elements: next.elements.map((e) =>
                e.id === hero.id
                  ? {
                      ...e,
                      fx: cmd.lightSpill
                        ? { ...e.fx, lightSpill: { enabled: true, color: e.props.color ?? "#38bdf8", radius: 160, intensity: 0.65 } }
                        : e.fx
                          ? { ...e.fx, lightSpill: undefined }
                          : undefined,
                    }
                  : e
              ),
            };
            summaryBits.push(cmd.lightSpill ? "Light spill enabled" : "Light spill cleared");
          }
        }
        if (cmd.rackFocus !== undefined) {
          const hero =
            next.elements.find((e) => e.kind === "device" || e.kind === "image") ??
            next.elements.find((e) => e.kind === "text") ??
            next.elements.find((e) => e.kind !== "stack");
          const bIdx = Math.min(next.beats.length - 1, cmd.beatIndex ?? 0);
          next = {
            ...next,
            beats: next.beats.map((b, i) =>
              i === bIdx
                ? { ...b, rackFocus: cmd.rackFocus && hero ? { targetId: hero.id, blur: 10 } : undefined }
                : b
            ),
          };
          summaryBits.push(cmd.rackFocus ? "Rack focus enabled" : "Rack focus cleared");
        }
        if (cmd.snapToMusic && beatTimes.length >= 2) {
          const res = snapSceneBeatsToMusic(next, next.startTime, beatTimes);
          next = res.scene;
          summaryBits.push(`Snapped ${res.snappedCount} beat(s) to music`);
        }
        if (cmd.audioPulse && beatTimes.length >= 2) {
          const res = toggleAudioReactivePulse(next, next.startTime, beatTimes);
          next = res.scene;
          summaryBits.push(res.enabled ? `Audio pulse (${res.beatCount} hits)` : "Audio pulse off");
        }
        if (cmd.addPreset === "inline-sentence") {
          next = addInlineSentenceToScene(next, 0).scene;
          summaryBits.push("Added Inline Sentence");
        } else if (cmd.addPreset === "split-type") {
          next = addSplitInvertHeadlineToScene(next, 0).scene;
          summaryBits.push("Added Split-Color Headline");
        } else if (cmd.addPreset === "passing-burst") {
          const binImgs = store.projectAssets.filter((a) => a.kind === "image").map((a) => a.path);
          next = addPassingBurstToScene(next, 0, { imagePaths: binImgs }).scene;
          summaryBits.push("Added Passing-Images Burst");
        }
        return next;
      });

      dispatchSelection({ type: "select-scene", id: targetScene.id });
      return { ok: true, data: { sceneId: targetScene.id, summary: summaryBits.join(" · ") || "Applied Cinetic FX" } };
    },

    "magic.autoBeatCut": async (cmd) => {
      const store = getEditStore();

      // Optionally seed timeline from Project Media Bin if requested or if timeline has no clips yet.
      if (cmd.fromBin || store.clips.length === 0) {
        const visualAssets = store.projectAssets.filter((a) => a.kind === "image" || a.kind === "video");
        if (visualAssets.length === 0 && store.clips.length === 0) {
          return {
            ok: false,
            error: "Add images/videos to the timeline or Project Bin first.",
          };
        }
        if (visualAssets.length > 0 && (cmd.fromBin || store.clips.length === 0)) {
          let insertAt = store.clips.length;
          for (const asset of visualAssets) {
            const ok = await store.insertClipAt(asset.path, insertAt);
            if (ok) insertAt++;
          }
        }
      }

      // If there's an unmuted audio track without detected beats yet, detect beats now!
      const liveStore = getEditStore();
      const unanalyzedAudio = liveStore.audioOverlays.find(
        (a) => !a.muted && (!a.beats || a.beats.length < 2)
      );
      if (unanalyzedAudio) {
        try {
          const detected = await invoke<{ bpm: number; beats: number[] }>("detect_beats", {
            sourcePath: unanalyzedAudio.src,
          });
          if (detected?.beats?.length >= 2) {
            liveStore.updateAudioOverlayContent(unanalyzedAudio.id, {
              bpm: detected.bpm,
              beats: detected.beats,
            });
          }
        } catch {
          // Falls back cleanly to 120 BPM steady beat grid.
        }
      }

      const finalStore = getEditStore();
      const result = finalStore.applyBeatMontage({
        everyBeats: cmd.everyBeats ?? 2,
        addMotion: cmd.addMotion ?? true,
        transitionStyle: cmd.transitionStyle ?? "whip",
        trimVideos: cmd.trimVideos ?? true,
      });

      if (result.modifiedCount === 0) {
        return { ok: false, error: "No clips needed beat adjustment." };
      }
      return {
        ok: true,
        data: {
          modifiedCount: result.modifiedCount,
          beatSource: result.beatSource,
          summary: `Cut ${result.modifiedCount} clip${result.modifiedCount === 1 ? "" : "s"} to the ${
            result.beatSource === "detected" ? "music beats" : "120 BPM beat grid"
          } (Ctrl+Z to undo).`,
        },
      };
    },

    "fx.subjectCutout": async (cmd) => {
      const store = getEditStore();
      if (store.clips.length === 0) {
        return { ok: false, error: "Add a video clip to the timeline first." };
      }
      const preset = getSubjectCutoutPreset(cmd.presetId ?? "white-silhouette-flash");
      const requestedMode =
        cmd.mode ?? (preset.category === "transition" && store.clips.length >= 2 ? "cut" : "playhead");
      const effectiveMode = requestedMode === "cut" && store.clips.length < 2 ? "playhead" : requestedMode;
      const sel = getSelection();
      const preferredClipId =
        cmd.clipId ??
        (sel?.kind === "clip" && sel.ids.length > 0 ? sel.ids[sel.ids.length - 1] : undefined);
      const target = resolveSubjectCutoutTarget(store.clips, effectiveMode, getOutputTime(), preferredClipId);
      if (!target) {
        return { ok: false, error: "Could not find a target clip or cut for AI Subject Cutout FX." };
      }
      const durationSec =
        cmd.durationSec ??
        (effectiveMode === "cut"
          ? preset.category === "transition"
            ? preset.defaultDurationSec
            : 0.4
          : preset.category === "accent"
            ? preset.defaultDurationSec
            : 1.2);
      const plan = await generateSubjectCutoutFx(target, {
        presetId: preset.id,
        mode: effectiveMode,
        color: cmd.color ?? preset.defaultColor,
        thickness: cmd.thickness ?? preset.defaultThickness,
        glow: cmd.glow ?? preset.defaultGlow,
        durationSec,
        includeFlashTransition: cmd.includeFlashTransition ?? true,
        includeCutSound: cmd.includeCutSound ?? true,
      });
      const addedIds = store.applySubjectCutoutFx(plan);
      const previewSeek = Math.max(
        0,
        target.anchorOutputTime - (effectiveMode === "cut" ? durationSec + 0.45 : 0.35)
      );
      void bus.dispatch({ type: "transport.seek", outputTime: previewSeek }, "system");
      return {
        ok: true,
        data: {
          presetId: preset.id,
          mode: effectiveMode,
          overlayIds: addedIds,
          atTime: target.anchorOutputTime,
          summary: `Applied ${preset.label} (${effectiveMode === "cut" ? "on cut" : "at playhead"}) — Ctrl+Z to undo.`,
        },
      };
    },

    "fx.magicMask": (cmd) => {
      const store = getEditStore();
      const now = getOutputTime();
      let cursor = 0;
      let targetClip = store.clips[0];
      let outStart = 0;
      let outEnd = targetClip ? clipOutputDuration(targetClip) : 0;
      for (const c of store.clips) {
        const dur = clipOutputDuration(c);
        if (now <= cursor + dur + 1e-3 && !c.sceneId && !isImageClipPath(c.sourcePath)) {
          targetClip = c;
          outStart = cursor;
          outEnd = cursor + dur;
          break;
        }
        cursor += dur;
      }
      if (!targetClip || targetClip.sceneId || isImageClipPath(targetClip.sourcePath)) {
        return { ok: false, error: "No video clip found for MagicMask." };
      }
      const clip = targetClip;
      const srcDur = store.getSourceDuration(clip.sourcePath) ?? clip.end;
      const blurBg = cmd.blurBackground ?? true;
      const jobKey = `magicmask_${clip.id}`;

      const applyCutout = (cutoutPath: string) => {
        const live = getEditStore();
        if (blurBg) {
          const bgName = `MagicMask BG · ${clip.id.slice(0, 8)}`;
          if (!live.adjustmentLayers.some((l) => l.name === bgName)) {
            live.addAdjustmentLayer(outStart, outEnd, {
              name: bgName,
              blur: 0.012,
              brightness: 0.85,
              opacity: 1,
            });
          }
        }
        const pipId = live.addPipOverlay(
          clip.sourcePath,
          Math.max(srcDur, clip.end),
          0,
          0,
          1,
          1,
          outStart,
          outEnd
        );
        if (pipId) {
          live.updatePipOverlayContent(pipId, {
            cutout: { path: cutoutPath, sourcePath: clip.sourcePath },
            muted: true,
            volume: 0,
            aboveText: true,
          });
        }
      };

      const existingCutout = store.pipOverlays.find(
        (p) => p.cutout?.sourcePath === clip.sourcePath && p.cutout?.path
      )?.cutout?.path;
      if (existingCutout) {
        applyCutout(existingCutout);
        return { ok: true, data: { reusedCutout: true, summary: "Applied moving-video MagicMask instantly from cached matte." } };
      }

      void removeBackground(jobKey, clip.sourcePath, applyCutout);
      return {
        ok: true,
        data: {
          runningInBackground: true,
          summary: "Started moving-video MagicMask in the background — keep editing while it renders.",
        },
      };
    },

    "fx.textBehindSubject": (cmd) => {
      const store = getEditStore();
      const now = getOutputTime();
      const total = Math.max(0.5, getTotalDuration());
      let cursor = 0;
      let targetClip = store.clips[0];
      let outStart = 0;
      let outEnd = targetClip ? clipOutputDuration(targetClip) : total;
      for (const c of store.clips) {
        const dur = clipOutputDuration(c);
        if (now <= cursor + dur + 1e-3 && !c.sceneId && !isImageClipPath(c.sourcePath)) {
          targetClip = c;
          outStart = cursor;
          outEnd = cursor + dur;
          break;
        }
        cursor += dur;
      }
      if (!targetClip || targetClip.sceneId || isImageClipPath(targetClip.sourcePath)) {
        return { ok: false, error: "No video clip found for Text Behind Subject." };
      }

      const clip = targetClip;
      const textStart = Math.max(outStart, Math.min(now, Math.max(outStart, outEnd - 0.5)));
      const textEnd = Math.min(outEnd, textStart + (cmd.durationSec ?? 4.5));
      const textId = store.addTextOverlay(0.08, 0.22, 0.84, cmd.fontSize ?? 0.14, textStart, textEnd);
      const upperText = (cmd.text || "BEHIND YOU").toUpperCase();
      if (textId) {
        store.updateTextOverlayContent(textId, {
          text: upperText,
          color: cmd.color ?? "#ffffff",
          boldRuns: [{ start: 0, end: upperText.length }],
          textAlign: "center",
          animation: "zoom",
        });
        dispatchSelection({ type: "select-text", id: textId });
      }

      const srcDur = store.getSourceDuration(clip.sourcePath) ?? clip.end;
      const attachForeground = (cutoutPath: string) => {
        const live = getEditStore();
        const existingLayer = live.pipOverlays.find(
          (p) => p.cutout?.sourcePath === clip.sourcePath && p.aboveText
        );
        if (existingLayer) return;
        const pipId = live.addPipOverlay(
          clip.sourcePath,
          Math.max(srcDur, clip.end),
          0,
          0,
          1,
          1,
          outStart,
          outEnd
        );
        if (pipId) {
          live.updatePipOverlayContent(pipId, {
            cutout: { path: cutoutPath, sourcePath: clip.sourcePath },
            muted: true,
            volume: 0,
            aboveText: true,
          });
        }
      };

      const existingCutout = store.pipOverlays.find(
        (p) => p.cutout?.sourcePath === clip.sourcePath && p.cutout?.path
      )?.cutout?.path;
      if (existingCutout) {
        attachForeground(existingCutout);
        return {
          ok: true,
          data: {
            textId,
            reusedCutout: true,
            summary: `Placed "${(cmd.text || "BEHIND YOU").toUpperCase()}" behind moving subject instantly.`,
          },
        };
      }

      void removeBackground(`textbehind_${clip.id}`, clip.sourcePath, attachForeground);
      return {
        ok: true,
        data: {
          textId,
          runningInBackground: true,
          summary: `Added title "${(cmd.text || "BEHIND YOU").toUpperCase()}" and started GPU subject matting in the background so the moving subject sits in front of the text.`,
        },
      };
    },

    "captions.autoGenerateAndStyle": async (cmd) => {
      const store = getEditStore();
      const language = cmd.language ?? store.captions?.language ?? "auto";
      const stylePatch = {
        enabled: true,
        ...(cmd.preset ? { preset: cmd.preset } : {}),
        ...(cmd.position ? { position: cmd.position } : {}),
        ...(cmd.offset !== undefined ? { offset: cmd.offset } : {}),
        ...(cmd.size !== undefined ? { size: cmd.size } : {}),
        ...(cmd.emphasis !== undefined ? { emphasis: cmd.emphasis } : {}),
        ...(cmd.emphasisColor ? { emphasisColor: cmd.emphasisColor } : {}),
        ...(cmd.uppercase !== undefined ? { uppercase: cmd.uppercase } : {}),
        ...(cmd.maxWordsPerLine !== undefined ? { maxWordsPerLine: cmd.maxWordsPerLine } : {}),
      };

      const uniqueSources = Array.from(
        new Set(
          store.clips
            .filter((c) => !c.sceneId && !isImageClipPath(c.sourcePath))
            .map((c) => c.sourcePath)
        )
      );
      if (uniqueSources.length === 0) {
        return { ok: false, error: "No video/audio clips on the timeline to transcribe." };
      }

      const missing = uniqueSources.filter((p) => !(store.captions?.transcripts?.[p]?.length));
      if (missing.length > 0) {
        const presetLabel = cmd.preset ?? "pop";
        const posLabel = cmd.position ?? "bottom";
        // Launch offline Whisper in the background store so the user can keep editing
        // immediately while the top-right progress pill tracks completion and auto-applies.
        void startCaptionJob({
          paths: missing,
          language,
          projectKey: uniqueSources[0] ?? null,
          telemetryEvent: "editor_ai_captions_generated",
          onGenerated: (lang, transcripts) => {
            const liveStore = getEditStore();
            liveStore.setCaptionTranscripts(lang, transcripts, { captionsEnabled: true });
            liveStore.updateCaptionSettings(stylePatch);
          },
          onSummary: (totalWords) =>
            `Applied "${presetLabel}" captions (${totalWords.toLocaleString()} words) at ${posLabel} safe zone.`,
        });
        return {
          ok: true,
          data: {
            runningInBackground: true,
            transcribedFiles: missing.length,
            preset: presetLabel,
            position: posLabel,
            summary: `Started offline Whisper captioning in the background — "${presetLabel}" captions (${posLabel} safe zone) will apply automatically while you keep editing.`,
          },
        };
      }

      store.updateCaptionSettings(stylePatch);
      const totalWords = Object.values(getEditStore().captions?.transcripts ?? {}).reduce(
        (acc, list) => acc + list.length,
        0
      );
      return {
        ok: true,
        data: {
          transcribedFiles: 0,
          totalWords,
          preset: cmd.preset ?? "pop",
          position: cmd.position ?? "bottom",
          summary: `Applied "${cmd.preset ?? "pop"}" captions (${totalWords} words) at ${cmd.position ?? "bottom"} safe zone.`,
        },
      };
    },

    "marker.add": (cmd) => {
      const store = getEditStore();
      const at = typeof cmd.time === "number" && Number.isFinite(cmd.time) ? cmd.time : getOutputTime();
      const created = store.addMarker(at, cmd.label ?? "", cmd.color ?? "sky");
      if (!created) return { ok: false, error: "Could not add marker" };
      return { ok: true, data: created };
    },

    "marker.delete": (cmd) => {
      getEditStore().deleteMarker(cmd.id);
      return { ok: true };
    },
  });
}
