// src/editor/studio/StudioRightInspector.tsx
//
// Phase A — Pro 3-Pane Studio Right Contextual Inspector Rail.
// Automatically tracks `useEditor().selection` and renders precision controls
// for whatever is selected (Clip, Text, Image/Element, Blur, PiP/Video Layer,
// Audio Track, Adjustment Layer, Stage Scene, or Project Overview).
//
// Also includes the `AI` right-rail tab previewing the live EditorCommandBus
// audit trail and Project Snapshot JSON that Phase B's AI Director & MCP Server drive.

import React, { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  IoClose,
  IoCopyOutline,
  IoCropOutline,
  IoDownloadOutline,
  IoOptionsOutline,
  IoPlayOutline,
  IoRefreshOutline,
  IoSparklesOutline,
  IoStopOutline,
  IoTrashOutline,
  IoVolumeHighOutline,
  IoVolumeMuteOutline,
} from "react-icons/io5";
import { MdFlip } from "react-icons/md";
import { useEditor } from "../EditorContext";
import { describeSelection } from "../editorSelection";
import { AiDirectorPanel } from "./AiDirectorPanel";
import { KeyframeInspectorSection } from "./KeyframeInspectorSection";
import { ClipKeyframeInspector } from "./ClipKeyframeInspector";
import {
  COLOR_FILTER_PRESETS,
  KEN_BURNS_PRESETS,
  TRANSITION_PRESETS,
} from "../../utils/videoColorFilters";
import { GRADE_LOOKS } from "../../utils/gradeLooks";
import { CLIP_FX, DEFAULT_CLIP_FX_INTENSITY } from "../../utils/clipFx";
import { TITLE_STYLES, lookPatch } from "../../utils/titleStyles";
import { clipOutputDuration } from "../../utils/clipTiming";
import { aspectLabel } from "../../utils/canvasFormats";
import { beatIndexAt, elementInBeat, sceneDuration, setElementProps } from "../../utils/stage/stageEditing";
import { stageColorToHex } from "../../utils/stage/stageColor";
import { getStageSwatches } from "../../components/video/StagePanelParts";
import ColorInput from "../../components/common/ColorInput";
import { getPlayheadOutputTime, subscribePlayheadOutput } from "../../utils/playheadStore";

type ClipInspectorTab = "basic" | "color" | "fx" | "audio";

const SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display?: string;
  onChange: (next: number) => void;
}> = ({ label, value, min, max, step, display, onChange }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between text-[10.5px]">
      <span className="text-neutral-400">{label}</span>
      <span className="font-mono text-neutral-200 tabular-nums">
        {display ?? value.toFixed(2)}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full h-1.5 accent-blue-500 bg-white/10 rounded-lg cursor-pointer"
    />
  </div>
);

export const StudioRightInspector: React.FC = React.memo(() => {
  const editor = useEditor();
  const {
    editStore,
    selection,
    clearSelection,
    commandBus,
    layout,
    setRightTab,
    getSnapshot,
    totalOutputDuration,
  } = editor;

  const activeRightTab = layout.rightTab === "ai" ? "ai" : "inspector";
  const [clipTab, setClipTab] = useState<ClipInspectorTab>("basic");
  const [sceneTab, setSceneTab] = useState<"quick" | "stage">("quick");
  const [loopingSceneId, setLoopingSceneId] = useState<string | null>(null);

  // Resolve selected entity objects cleanly from the single EditorSelection.
  const selectedClips = useMemo(
    () =>
      selection?.kind === "clip"
        ? editStore.clips.filter((c) => selection.ids.includes(c.id))
        : [],
    [selection, editStore.clips]
  );
  const primaryClip = useMemo(() => {
    if (selection?.kind !== "clip") return null;
    return (
      editStore.clips.find((c) => c.id === selection.primaryId) ??
      selectedClips[selectedClips.length - 1] ??
      null
    );
  }, [selection, editStore.clips, selectedClips]);

  const selectedText = useMemo(
    () =>
      selection?.kind === "text"
        ? editStore.textOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.textOverlays]
  );
  const selectedImage = useMemo(
    () =>
      selection?.kind === "image"
        ? editStore.imageOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.imageOverlays]
  );
  const selectedBlur = useMemo(
    () =>
      selection?.kind === "blur"
        ? editStore.blurOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.blurOverlays]
  );
  const selectedPip = useMemo(
    () =>
      selection?.kind === "pip"
        ? editStore.pipOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.pipOverlays]
  );
  const selectedAudio = useMemo(
    () =>
      selection?.kind === "audio"
        ? editStore.audioOverlays.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.audioOverlays]
  );
  const selectedAdjustment = useMemo(
    () =>
      selection?.kind === "adjustment"
        ? editStore.adjustmentLayers.find((o) => o.id === selection.id) ?? null
        : null,
    [selection, editStore.adjustmentLayers]
  );
  const selectedScene = useMemo(() => {
    if (selection?.kind === "scene") {
      return editStore.scenes.find((o) => o.id === selection.id) ?? null;
    }
    if (selectedClips.length === 1 && primaryClip?.sceneId) {
      return editStore.scenes.find((o) => o.id === primaryClip.sceneId) ?? null;
    }
    return null;
  }, [selection, selectedClips.length, primaryClip, editStore.scenes]);

  // Active beat index for the selected scene (only re-renders when the playhead crosses into another beat).
  const activeSceneBeat = useSyncExternalStore(
    subscribePlayheadOutput,
    () =>
      selectedScene
        ? beatIndexAt(selectedScene, Math.max(0, getPlayheadOutputTime() - selectedScene.startTime))
        : 0,
    () => 0
  );

  // Loop Current Scene preview: keeps playback repeating strictly inside the selected scene while active.
  useEffect(() => {
    if (!loopingSceneId) return;
    if (!selectedScene || selectedScene.id !== loopingSceneId) {
      setLoopingSceneId(null);
      return;
    }
    const start = selectedScene.startTime;
    const end = start + Math.max(0.25, sceneDuration(selectedScene));
    let seeking = false;
    const id = window.setInterval(() => {
      if (!editor.isPlaying || seeking) return;
      const t = getPlayheadOutputTime();
      if (t >= end - 0.06 || t < start - 0.15) {
        seeking = true;
        void commandBus
          .dispatch({ type: "transport.seek", outputTime: start }, "inspector")
          .finally(() => {
            window.setTimeout(() => {
              seeking = false;
            }, 90);
          });
      }
    }, 50);
    return () => window.clearInterval(id);
  }, [loopingSceneId, selectedScene, editor.isPlaying, commandBus]);

  const isFirstClip =
    primaryClip !== null && editStore.clips[0]?.id === primaryClip.id && selectedClips.length === 1;

  const primaryClipOutputStart = useMemo(() => {
    if (!primaryClip) return 0;
    let start = 0;
    for (const c of editStore.clips) {
      if (c.id === primaryClip.id) return start;
      start += clipOutputDuration(c);
    }
    return 0;
  }, [primaryClip, editStore.clips]);

  const updateSelectedClipPatch = (
    patch: Parameters<typeof editStore.updateClipsEffects>[1]
  ) => {
    if (selectedClips.length === 0) return;
    editStore.updateClipsEffects(
      selectedClips.map((c) => c.id),
      patch
    );
  };

  const snapshot = useMemo(
    () => (activeRightTab === "ai" || !selection ? getSnapshot() : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      activeRightTab,
      selection,
      editStore.editState,
      editStore.canUndo,
      editStore.canRedo,
      totalOutputDuration,
    ]
  );

  return (
    <div
      data-studio-dark="true"
      className="flex-1 min-h-0 flex flex-col bg-[#111114] text-neutral-200 select-none overflow-hidden"
    >
      {/* Top Tab Bar: Inspector | AI */}
      <div className="px-2.5 pt-2 pb-1.5 border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0 bg-[#0d0d10]">
        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
          <button
            type="button"
            onClick={() => setRightTab("inspector")}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              activeRightTab === "inspector"
                ? "bg-white/12 text-white shadow-sm"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            <IoOptionsOutline size={13} />
            Inspector
          </button>
          <button
            type="button"
            onClick={() => setRightTab("ai")}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors ${
              activeRightTab === "ai"
                ? "bg-purple-600/35 text-purple-100 ring-1 ring-purple-400/40"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
          >
            <IoSparklesOutline size={13} />
            AI & Bus
          </button>
        </div>

        {selection && activeRightTab === "inspector" && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Duplicate selected"
              onClick={() => {
                if (selection.kind === "clip") {
                  void commandBus.dispatch({ type: "clip.duplicate" }, "inspector");
                } else if (selection.kind === "text") {
                  editor.setSelectedOverlayId(editStore.duplicateTextOverlay(selection.id));
                } else if (selection.kind === "image") {
                  editor.setSelectedImageOverlayId(editStore.duplicateImageOverlay(selection.id));
                } else if (selection.kind === "blur") {
                  editor.setSelectedBlurOverlayId(editStore.duplicateBlurOverlay(selection.id));
                } else if (selection.kind === "pip") {
                  editor.setSelectedPipOverlayId(editStore.duplicatePipOverlay(selection.id));
                } else if (selection.kind === "audio") {
                  editor.setSelectedAudioId(editStore.duplicateAudioOverlay(selection.id));
                } else if (selection.kind === "adjustment") {
                  editor.setSelectedAdjustmentId(editStore.duplicateAdjustmentLayer(selection.id));
                } else if (selection.kind === "scene") {
                  const id = editStore.duplicateScene(selection.id);
                  if (id) editor.setSelectedSceneId(id);
                }
              }}
              className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
            >
              <IoCopyOutline size={13} />
            </button>
            <button
              type="button"
              title="Delete selected"
              onClick={() => void commandBus.dispatch({ type: "overlay.deleteSelected" }, "inspector")}
              className="p-1 rounded hover:bg-red-500/20 text-neutral-400 hover:text-red-300"
            >
              <IoTrashOutline size={13} />
            </button>
            <button
              type="button"
              title="Deselect"
              onClick={clearSelection}
              className="p-1 rounded hover:bg-white/10 text-neutral-400 hover:text-white"
            >
              <IoClose size={14} />
            </button>
          </div>
        )}
      </div>

      {/* ---------------- INSPECTOR TAB ---------------- */}
      {activeRightTab === "inspector" && (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-3 overscroll-contain">
          {/* Context Badge */}
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-neutral-100">
              {selectedScene ? `Scene · ${selectedScene.name || "Motion Scene"}` : describeSelection(selection)}
            </span>
            {primaryClip && !selectedScene && (
              <span className="text-[10px] font-mono text-neutral-400 tabular-nums">
                {clipOutputDuration(primaryClip).toFixed(2)}s
              </span>
            )}
          </div>

          {/* ===== CLIP INSPECTOR ===== */}
          {primaryClip && !selectedScene && (
            <>
              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                {(["basic", "color", "fx", "audio"] as ClipInspectorTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setClipTab(tab)}
                    className={`py-1 rounded text-[10.5px] font-medium capitalize transition-colors ${
                      clipTab === tab
                        ? "bg-blue-600/30 text-blue-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>

              {clipTab === "basic" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <SliderRow
                      label="Playback Speed"
                      value={primaryClip.speed ?? 1}
                      min={0.25}
                      max={4}
                      step={0.05}
                      display={`${(primaryClip.speed ?? 1).toFixed(2)}×`}
                      onChange={(speed) => updateSelectedClipPatch({ speed })}
                    />
                    <div className="flex items-center gap-1">
                      {SPEED_PRESETS.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => updateSelectedClipPatch({ speed: sp })}
                          className={`flex-1 py-0.5 rounded text-[10px] font-mono transition-colors ${
                            Math.abs((primaryClip.speed ?? 1) - sp) < 0.01
                              ? "bg-blue-600 text-white"
                              : "bg-white/[0.05] text-neutral-400 hover:text-white"
                          }`}
                        >
                          {sp}×
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateSelectedClipPatch({ flipHorizontal: !primaryClip.flipHorizontal })
                      }
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                        primaryClip.flipHorizontal
                          ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                          : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                      }`}
                    >
                      <MdFlip size={14} /> Flip H
                    </button>
                    <button
                      type="button"
                      onClick={() => editor.toggleCanvasMode("crop-clip")}
                      className={`flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                        editor.isCroppingClip
                          ? "bg-amber-500/25 border-amber-400/60 text-amber-100"
                          : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-200"
                      }`}
                    >
                      <IoCropOutline size={14} /> Crop
                    </button>
                  </div>

                  {/* Compound Clip Grouping */}
                  {(selectedClips.length >= 2 || primaryClip.groupId) && (
                    <div className="p-2 rounded-lg bg-indigo-500/10 border border-indigo-400/25 flex items-center justify-between gap-2">
                      <span className="text-[10.5px] text-indigo-200 truncate">
                        {primaryClip.groupId
                          ? `Group: ${primaryClip.groupName || "Compound Clip"}`
                          : `${selectedClips.length} clips selected`}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {primaryClip.groupId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                const members = editStore.clips
                                  .filter((c) => c.groupId === primaryClip.groupId)
                                  .map((c) => c.id);
                                editor.setSelectedClipIds(members, primaryClip.id);
                              }}
                              className="px-1.5 py-0.5 rounded bg-indigo-500/25 hover:bg-indigo-500/40 text-[10px] text-indigo-100"
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void commandBus.dispatch(
                                  { type: "clip.ungroup", groupId: primaryClip.groupId },
                                  "inspector"
                                )
                              }
                              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-neutral-200"
                            >
                              Ungroup
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              void commandBus.dispatch(
                                {
                                  type: "clip.group",
                                  clipIds: selectedClips.map((c) => c.id),
                                  name: "Compound Clip",
                                },
                                "inspector"
                              )
                            }
                            className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-[10px] font-medium text-white"
                          >
                            Group Compound
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Per-Clip Bezier Zoom & Pan Keyframes */}
                  <ClipKeyframeInspector
                    clipOutputStart={primaryClipOutputStart}
                    clipOutputDuration={clipOutputDuration(primaryClip)}
                    keyframes={primaryClip.keyframes}
                    onChange={(keyframes) => updateSelectedClipPatch({ keyframes })}
                  />

                  <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                    <label className="block text-[10.5px] text-neutral-400">Camera Motion</label>
                    <select
                      value={primaryClip.kenBurns?.preset ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateSelectedClipPatch({
                          kenBurns: val
                            ? {
                                preset: val as (typeof KEN_BURNS_PRESETS)[number]["value"],
                                intensity: primaryClip.kenBurns?.intensity ?? 0.5,
                              }
                            : undefined,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100 focus:outline-none focus:border-blue-500"
                    >
                      <option value="">None</option>
                      {KEN_BURNS_PRESETS.map((kb) => (
                        <option key={kb.value} value={kb.value}>
                          {kb.label}
                        </option>
                      ))}
                    </select>
                    {primaryClip.kenBurns && (
                      <SliderRow
                        label="Motion Intensity"
                        value={primaryClip.kenBurns.intensity ?? 0.5}
                        min={0.1}
                        max={1}
                        step={0.05}
                        display={`${Math.round((primaryClip.kenBurns.intensity ?? 0.5) * 100)}%`}
                        onChange={(intensity) =>
                          updateSelectedClipPatch({
                            kenBurns: { ...primaryClip.kenBurns!, intensity },
                          })
                        }
                      />
                    )}
                  </div>

                  {!isFirstClip && (
                    <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                      <label className="block text-[10.5px] text-neutral-400">
                        Transition Into Clip
                      </label>
                      <select
                        value={primaryClip.transitionIn?.type ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          updateSelectedClipPatch({
                            transitionIn: val
                              ? {
                                  type: val as (typeof TRANSITION_PRESETS)[number]["value"],
                                  duration: primaryClip.transitionIn?.duration ?? 0.5,
                                }
                              : undefined,
                          });
                        }}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100 focus:outline-none focus:border-blue-500"
                      >
                        <option value="">Hard Cut (None)</option>
                        {TRANSITION_PRESETS.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      {primaryClip.transitionIn && (
                        <SliderRow
                          label="Transition Duration"
                          value={primaryClip.transitionIn.duration}
                          min={0.15}
                          max={2}
                          step={0.05}
                          display={`${primaryClip.transitionIn.duration.toFixed(2)}s`}
                          onChange={(duration) =>
                            updateSelectedClipPatch({
                              transitionIn: { ...primaryClip.transitionIn!, duration },
                            })
                          }
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {clipTab === "color" && (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] text-neutral-400">Color Preset</span>
                      {(primaryClip.grade || primaryClip.colorFilter) && (
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedClipPatch({ colorFilter: undefined, grade: undefined })
                          }
                          className="text-[10px] text-blue-400 hover:text-blue-300 flex items-center gap-0.5"
                        >
                          <IoRefreshOutline size={11} /> Reset
                        </button>
                      )}
                    </div>
                    <select
                      value={primaryClip.colorFilter?.preset ?? "none"}
                      onChange={(e) => {
                        const preset = e.target.value as (typeof COLOR_FILTER_PRESETS)[number]["value"];
                        updateSelectedClipPatch({
                          colorFilter:
                            preset === "none"
                              ? undefined
                              : { preset, intensity: primaryClip.colorFilter?.intensity ?? 0.75 },
                        });
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      {COLOR_FILTER_PRESETS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[10.5px] text-neutral-400">3D LUT Look</label>
                    <select
                      value={primaryClip.grade?.look?.name ?? ""}
                      onChange={(e) => {
                        const name = e.target.value;
                        updateSelectedClipPatch((c) => ({
                          grade: {
                            ...(c.grade ?? {}),
                            look: name
                              ? {
                                  name: name as (typeof GRADE_LOOKS)[number]["value"],
                                  intensity: c.grade?.look?.intensity ?? 0.75,
                                }
                              : undefined,
                          },
                        }));
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#1a1a20] border border-white/10 text-[11px] text-neutral-100"
                    >
                      <option value="">None</option>
                      {GRADE_LOOKS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2.5 pt-2 border-t border-white/[0.07]">
                    <SliderRow
                      label="Exposure"
                      value={primaryClip.grade?.exposure ?? 0}
                      min={-2}
                      max={2}
                      step={0.05}
                      onChange={(exposure) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), exposure },
                        }))
                      }
                    />
                    <SliderRow
                      label="Contrast"
                      value={primaryClip.grade?.contrast ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(contrast) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), contrast },
                        }))
                      }
                    />
                    <SliderRow
                      label="Saturation"
                      value={primaryClip.grade?.saturation ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(saturation) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), saturation },
                        }))
                      }
                    />
                    <SliderRow
                      label="Temperature"
                      value={primaryClip.grade?.temperature ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(temperature) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), temperature },
                        }))
                      }
                    />
                    <SliderRow
                      label="Highlights"
                      value={primaryClip.grade?.highlights ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(highlights) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), highlights },
                        }))
                      }
                    />
                    <SliderRow
                      label="Shadows"
                      value={primaryClip.grade?.shadows ?? 0}
                      min={-1}
                      max={1}
                      step={0.05}
                      onChange={(shadows) =>
                        updateSelectedClipPatch((c) => ({
                          grade: { ...(c.grade ?? {}), shadows },
                        }))
                      }
                    />
                  </div>
                </div>
              )}

              {clipTab === "fx" && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-1.5">
                    {CLIP_FX.map((fx) => {
                      const active = primaryClip.fx?.kind === fx.value;
                      return (
                        <button
                          key={fx.value}
                          type="button"
                          onClick={() =>
                            updateSelectedClipPatch({
                              fx: active
                                ? undefined
                                : { kind: fx.value, intensity: DEFAULT_CLIP_FX_INTENSITY },
                            })
                          }
                          className={`px-2 py-2 rounded-lg text-[11px] font-medium border text-left transition-colors ${
                            active
                              ? "bg-purple-600/25 border-purple-400/70 text-purple-100"
                              : "bg-white/[0.04] hover:bg-white/[0.08] border-white/10 text-neutral-300"
                          }`}
                        >
                          {fx.label}
                        </button>
                      );
                    })}
                  </div>
                  {primaryClip.fx && (
                    <SliderRow
                      label="Effect Intensity"
                      value={primaryClip.fx.intensity}
                      min={0.1}
                      max={1}
                      step={0.05}
                      display={`${Math.round(primaryClip.fx.intensity * 100)}%`}
                      onChange={(intensity) =>
                        updateSelectedClipPatch({
                          fx: { ...primaryClip.fx!, intensity },
                        })
                      }
                    />
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void commandBus.dispatch({ type: "panel.open", panel: "effects" }, "inspector")
                    }
                    className="w-full py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px] text-neutral-200"
                  >
                    Open Full Effects & LUT Panel…
                  </button>
                </div>
              )}

              {clipTab === "audio" && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => updateSelectedClipPatch({ muted: !primaryClip.muted })}
                    className={`w-full py-2 px-3 rounded-lg flex items-center justify-between text-[11px] font-medium border ${
                      primaryClip.muted
                        ? "bg-red-500/15 border-red-400/40 text-red-200"
                        : "bg-white/[0.04] border-white/10 text-neutral-200"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      {primaryClip.muted ? (
                        <IoVolumeMuteOutline size={15} />
                      ) : (
                        <IoVolumeHighOutline size={15} />
                      )}
                      {primaryClip.muted ? "Clip Audio Muted" : "Clip Audio Active"}
                    </span>
                    <span className="text-[10px] opacity-75">Toggle</span>
                  </button>

                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch({ type: "panel.open", panel: "noise" }, "inspector")
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Denoise
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "extract-audio" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Extract Audio
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "silence" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Trim Silence
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void commandBus.dispatch(
                          { type: "panel.open", panel: "auto-zoom" },
                          "inspector"
                        )
                      }
                      className="py-1.5 px-2 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px]"
                    >
                      Auto Zoom
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ===== TEXT OVERLAY INSPECTOR ===== */}
          {selectedText && (
            <div className="space-y-3">
              <textarea
                rows={3}
                value={selectedText.text}
                onChange={(e) =>
                  editStore.updateTextOverlayContent(selectedText.id, { text: e.target.value })
                }
                className="w-full p-2 rounded-lg bg-white/[0.05] border border-white/10 text-xs text-white focus:outline-none focus:border-blue-500 resize-none"
                placeholder="Type overlay text…"
              />

              <SliderRow
                label="Font Size"
                value={selectedText.fontSize}
                min={0.02}
                max={0.22}
                step={0.005}
                display={`${Math.round(selectedText.fontSize * 1080)}px`}
                onChange={(fontSize) =>
                  editStore.updateTextOverlayContent(selectedText.id, { fontSize })
                }
              />

              <SliderRow
                label="Rotation"
                value={selectedText.rotation ?? 0}
                min={-180}
                max={180}
                step={1}
                display={`${Math.round(selectedText.rotation ?? 0)}°`}
                onChange={(rotation) =>
                  editStore.updateTextOverlayContent(selectedText.id, { rotation })
                }
              />

              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-[10.5px]">
                  <span className="text-neutral-400">Text</span>
                  <input
                    type="color"
                    value={selectedText.color.startsWith("#") ? selectedText.color : "#ffffff"}
                    onChange={(e) =>
                      editStore.updateTextOverlayContent(selectedText.id, { color: e.target.value })
                    }
                    className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-[10.5px]">
                  <span className="text-neutral-400">Backdrop</span>
                  <input
                    type="color"
                    value={
                      (selectedText.backgroundColor ?? "").startsWith("#")
                        ? selectedText.backgroundColor!
                        : "#000000"
                    }
                    onChange={(e) =>
                      editStore.updateTextOverlayContent(selectedText.id, {
                        backgroundColor: e.target.value,
                      })
                    }
                    className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                  />
                </label>
              </div>

              <div className="space-y-1.5 pt-2 border-t border-white/[0.07]">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Quick Title Styles
                </span>
                <div className="grid grid-cols-3 gap-1">
                  {TITLE_STYLES.slice(0, 9).map((style) => (
                    <button
                      key={style.id}
                      type="button"
                      onClick={() =>
                        editStore.updateTextOverlayContent(selectedText.id, lookPatch(style.look))
                      }
                      className="px-1.5 py-1 rounded bg-white/[0.04] hover:bg-white/[0.1] border border-white/10 text-[10px] text-neutral-200 truncate"
                    >
                      {style.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => editStore.bringTextOverlayToFront(selectedText.id)}
                  className="py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px]"
                >
                  Bring Front
                </button>
                <button
                  type="button"
                  onClick={() => editStore.sendTextOverlayToBack(selectedText.id)}
                  className="py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[10.5px]"
                >
                  Send Back
                </button>
              </div>

              <KeyframeInspectorSection
                startTime={selectedText.startTime}
                endTime={selectedText.endTime}
                baseX={selectedText.x}
                baseY={selectedText.y}
                keyframes={selectedText.keyframes}
                onChangeKeyframes={(keyframes) =>
                  editStore.updateTextOverlayContent(selectedText.id, { keyframes })
                }
              />
            </div>
          )}

          {/* ===== IMAGE / ELEMENT INSPECTOR ===== */}
          {selectedImage && (
            <div className="space-y-3">
              <SliderRow
                label="Opacity"
                value={selectedImage.opacity ?? 1}
                min={0}
                max={1}
                step={0.02}
                display={`${Math.round((selectedImage.opacity ?? 1) * 100)}%`}
                onChange={(opacity) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { opacity })
                }
              />
              <SliderRow
                label="Corner Radius"
                value={selectedImage.cornerRadius ?? 0}
                min={0}
                max={0.5}
                step={0.01}
                display={`${Math.round((selectedImage.cornerRadius ?? 0) * 100)}%`}
                onChange={(cornerRadius) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { cornerRadius })
                }
              />
              <SliderRow
                label="Rotation"
                value={selectedImage.rotation ?? 0}
                min={-180}
                max={180}
                step={1}
                display={`${Math.round(selectedImage.rotation ?? 0)}°`}
                onChange={(rotation) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { rotation })
                }
              />
              <KeyframeInspectorSection
                startTime={selectedImage.startTime}
                endTime={selectedImage.endTime}
                baseX={selectedImage.x}
                baseY={selectedImage.y}
                keyframes={selectedImage.keyframes}
                onChangeKeyframes={(keyframes) =>
                  editStore.updateImageOverlayContent(selectedImage.id, { keyframes })
                }
              />
            </div>
          )}

          {/* ===== BLUR INSPECTOR ===== */}
          {selectedBlur && (
            <div className="space-y-3">
              <SliderRow
                label="Blur Strength"
                value={selectedBlur.intensity}
                min={0.1}
                max={1}
                step={0.05}
                display={`${Math.round(selectedBlur.intensity * 100)}%`}
                onChange={(intensity) =>
                  editStore.updateBlurOverlayContent(selectedBlur.id, { intensity })
                }
              />
              <div className="grid grid-cols-2 gap-1.5">
                {(["rectangle", "ellipse"] as const).map((shape) => (
                  <button
                    key={shape}
                    type="button"
                    onClick={() => editStore.updateBlurOverlayContent(selectedBlur.id, { shape })}
                    className={`py-1.5 rounded-lg text-[11px] capitalize border ${
                      (selectedBlur.shape ?? "rectangle") === shape
                        ? "bg-blue-600/25 border-blue-400/60 text-blue-100"
                        : "bg-white/[0.04] border-white/10 text-neutral-300"
                    }`}
                  >
                    {shape}
                  </button>
                ))}
              </div>
              <KeyframeInspectorSection
                startTime={selectedBlur.startTime}
                endTime={selectedBlur.endTime}
                baseX={selectedBlur.x}
                baseY={selectedBlur.y}
                keyframes={selectedBlur.keyframes}
                supportsScaleOpacity={false}
                onChangeKeyframes={(keyframes) =>
                  editStore.updateBlurOverlayContent(selectedBlur.id, { keyframes })
                }
              />
            </div>
          )}

          {/* ===== PIP / VIDEO LAYER INSPECTOR ===== */}
          {selectedPip && (
            <div className="space-y-3">
              <SliderRow
                label="Opacity"
                value={selectedPip.opacity ?? 1}
                min={0}
                max={1}
                step={0.02}
                display={`${Math.round((selectedPip.opacity ?? 1) * 100)}%`}
                onChange={(opacity) =>
                  editStore.updatePipOverlayContent(selectedPip.id, { opacity })
                }
              />
              <SliderRow
                label="Layer Volume"
                value={selectedPip.volume ?? 1}
                min={0}
                max={2}
                step={0.05}
                display={`${Math.round((selectedPip.volume ?? 1) * 100)}%`}
                onChange={(volume) =>
                  editStore.updatePipOverlayContent(selectedPip.id, { volume })
                }
              />
              <button
                type="button"
                onClick={() =>
                  editStore.updatePipOverlayContent(selectedPip.id, { muted: !selectedPip.muted })
                }
                className="w-full py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-[11px]"
              >
                {selectedPip.muted ? "Unmute Layer Audio" : "Mute Layer Audio"}
              </button>
            </div>
          )}

          {/* ===== AUDIO OVERLAY INSPECTOR ===== */}
          {selectedAudio && (
            <div className="space-y-3">
              <div className="text-[11px] text-neutral-300 truncate">
                {selectedAudio.label || selectedAudio.src.split(/[\\/]/).pop()}
              </div>
              <SliderRow
                label="Volume"
                value={selectedAudio.volume}
                min={0}
                max={2}
                step={0.05}
                display={`${Math.round(selectedAudio.volume * 100)}%`}
                onChange={(volume) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { volume })
                }
              />
              <SliderRow
                label="Fade In"
                value={selectedAudio.fadeInSec ?? 0}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudio.fadeInSec ?? 0).toFixed(1)}s`}
                onChange={(fadeInSec) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { fadeInSec })
                }
              />
              <SliderRow
                label="Fade Out"
                value={selectedAudio.fadeOutSec ?? 0}
                min={0}
                max={5}
                step={0.1}
                display={`${(selectedAudio.fadeOutSec ?? 0).toFixed(1)}s`}
                onChange={(fadeOutSec) =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, { fadeOutSec })
                }
              />
              <button
                type="button"
                onClick={() =>
                  editStore.updateAudioOverlayContent(selectedAudio.id, {
                    duckUnderSpeech: !selectedAudio.duckUnderSpeech,
                  })
                }
                className={`w-full py-1.5 rounded-lg border text-[11px] font-medium ${
                  selectedAudio.duckUnderSpeech
                    ? "bg-emerald-600/25 border-emerald-400/60 text-emerald-100"
                    : "bg-white/[0.04] border-white/10 text-neutral-300"
                }`}
              >
                {selectedAudio.duckUnderSpeech
                  ? "Auto-Duck Under Speech: ON"
                  : "Auto-Duck Under Speech: OFF"}
              </button>
            </div>
          )}

          {/* ===== ADJUSTMENT LAYER INSPECTOR ===== */}
          {selectedAdjustment && (
            <div className="space-y-2.5">
              <div className="text-[11px] text-neutral-300">
                {selectedAdjustment.name || "Adjustment Layer"}
              </div>
              <p className="text-[10.5px] text-neutral-400 leading-relaxed">
                Grades and blurs all tracks beneath it from{" "}
                <span className="font-mono text-neutral-200">
                  {selectedAdjustment.startTime.toFixed(1)}s
                </span>{" "}
                to{" "}
                <span className="font-mono text-neutral-200">
                  {selectedAdjustment.endTime.toFixed(1)}s
                </span>
                .
              </p>
            </div>
          )}

          {/* ===== STAGE SCENE INSPECTOR (LIVE EDITABLE) ===== */}
          {selectedScene && (
            <div className="space-y-3">
              {/* Switch between Quick Edit and Full Stage Studio + Loop Current Scene button */}
              <div className="flex items-center gap-1.5">
                <div className="flex-1 grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => setSceneTab("quick")}
                    className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                      sceneTab === "quick"
                        ? "bg-teal-600/30 text-teal-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    Quick Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => setSceneTab("stage")}
                    className={`py-1 rounded text-[10.5px] font-medium transition-colors ${
                      sceneTab === "stage"
                        ? "bg-teal-600/30 text-teal-100"
                        : "text-neutral-400 hover:text-neutral-200"
                    }`}
                  >
                    Stage Studio
                  </button>
                </div>
                <button
                  type="button"
                  title={
                    loopingSceneId === selectedScene.id
                      ? "Stop looping this scene"
                      : "Play & loop just this scene on repeat"
                  }
                  onClick={async () => {
                    if (loopingSceneId === selectedScene.id) {
                      setLoopingSceneId(null);
                      await commandBus.dispatch({ type: "transport.pause" }, "inspector");
                      return;
                    }
                    setLoopingSceneId(selectedScene.id);
                    await commandBus.dispatch(
                      { type: "transport.seek", outputTime: selectedScene.startTime },
                      "inspector"
                    );
                    await commandBus.dispatch({ type: "transport.play" }, "inspector");
                  }}
                  className={`shrink-0 px-2 py-1.5 rounded-lg text-[10.5px] font-medium flex items-center gap-1 border transition-colors ${
                    loopingSceneId === selectedScene.id
                      ? "bg-teal-600 border-teal-400 text-white"
                      : "bg-white/[0.05] hover:bg-white/[0.1] border-white/10 text-neutral-200"
                  }`}
                >
                  {loopingSceneId === selectedScene.id ? (
                    <>
                      <IoStopOutline size={12} /> Stop
                    </>
                  ) : (
                    <>
                      <IoPlayOutline size={12} /> Loop
                    </>
                  )}
                </button>
              </div>

              {/* Portal mount for StageDockedPanel (kept mounted while scene is selected so StageLayer never falls back to floating over the video) */}
              <div
                ref={editor.setScenePanelHost}
                className={sceneTab === "stage" ? "space-y-3" : "hidden"}
              />

              {sceneTab === "quick" && (
                <>
              {/* Scene Name & Backdrop Color */}
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                <label className="block space-y-1">
                  <span className="text-[10px] uppercase tracking-wider text-neutral-400">
                    Scene Name
                  </span>
                  <input
                    type="text"
                    value={selectedScene.name ?? ""}
                    onChange={(e) =>
                      editStore.updateScene(selectedScene.id, (sc) => ({
                        ...sc,
                        name: e.target.value,
                      }))
                    }
                    placeholder="Motion Scene"
                    className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/15 text-[11px] text-white focus:outline-none focus:border-teal-400"
                  />
                </label>

                {(() => {
                  const bg = selectedScene.background;
                  const isTransparent = bg.kind === "none";
                  const activeBgHex =
                    bg.kind === "color"
                      ? stageColorToHex(bg.color)
                      : bg.kind === "gradient"
                        ? stageColorToHex(bg.from)
                        : null;
                  const palette = getStageSwatches().slice(0, 5);
                  const isCustomBg =
                    !isTransparent &&
                    !!activeBgHex &&
                    !palette.some((p) => p.toLowerCase() === activeBgHex.toLowerCase());
                  const ringCls = (active: boolean) =>
                    active
                      ? "ring-2 ring-teal-400 ring-offset-2 ring-offset-neutral-900 scale-105"
                      : "ring-1 ring-white/25 hover:scale-110";
                  return (
                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-neutral-400">
                        Backdrop{" "}
                        <span className="text-[9px] text-neutral-500">
                          ({isTransparent ? "None" : bg.kind === "gradient" ? "Gradient" : "Solid"})
                        </span>
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                        <button
                          type="button"
                          title="Transparent (no backdrop — overlays over video)"
                          onClick={() =>
                            editStore.updateScene(selectedScene.id, (sc) => ({
                              ...sc,
                              background: { kind: "none" },
                            }))
                          }
                          className={`relative w-4 h-4 rounded-full transition-transform ${ringCls(isTransparent)}`}
                          style={{
                            background:
                              "linear-gradient(135deg, transparent 44%, #f87171 44%, #f87171 56%, transparent 56%), rgba(255,255,255,0.06)",
                          }}
                        />
                        {palette.map((hex) => {
                          const isActive =
                            !isTransparent &&
                            !!activeBgHex &&
                            hex.toLowerCase() === activeBgHex.toLowerCase();
                          return (
                            <button
                              key={hex}
                              type="button"
                              title={`Set scene backdrop to ${hex}`}
                              onClick={() =>
                                editStore.updateScene(selectedScene.id, (sc) => ({
                                  ...sc,
                                  background:
                                    sc.background.kind === "gradient"
                                      ? { ...sc.background, from: hex }
                                      : { kind: "color", color: hex },
                                }))
                              }
                              className={`w-4 h-4 rounded-full transition-transform ${ringCls(isActive)}`}
                              style={{ backgroundColor: hex }}
                            />
                          );
                        })}
                        <ColorInput
                          title={
                            isCustomBg && activeBgHex
                              ? `Custom backdrop (${activeBgHex})`
                              : "Pick any custom backdrop color"
                          }
                          value={activeBgHex ?? "#0f172a"}
                          onChange={(e) => {
                            const hex = e.target.value;
                            editStore.updateScene(selectedScene.id, (sc) => ({
                              ...sc,
                              background:
                                sc.background.kind === "gradient"
                                  ? { ...sc.background, from: hex }
                                  : { kind: "color", color: hex },
                            }));
                          }}
                          style={
                            isCustomBg
                              ? undefined
                              : {
                                  background:
                                    "conic-gradient(#ef4444, #facc15, #22c55e, #22d3ee, #3b82f6, #a855f7, #ec4899, #ef4444)",
                                }
                          }
                          className={`w-4 h-4 rounded-full cursor-pointer shrink-0 transition-transform ${ringCls(isCustomBg)}`}
                        />
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Jump Between Beats (click any beat to seek straight to it!) */}
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                    Beats ({selectedScene.beats.length}) · Click to preview
                  </span>
                  <select
                    value={selectedScene.spring}
                    onChange={(e) =>
                      editStore.updateScene(selectedScene.id, (sc) => ({
                        ...sc,
                        spring: e.target.value as typeof sc.spring,
                      }))
                    }
                    className="px-1.5 py-0.5 rounded bg-black/50 border border-white/15 text-[10px] text-neutral-200"
                    title="Animation feel"
                  >
                    <option value="smooth">Smooth</option>
                    <option value="snappy">Snappy</option>
                    <option value="bouncy">Bouncy</option>
                    <option value="gentle">Gentle</option>
                  </select>
                </div>
                <div className="flex flex-wrap gap-1">
                  {selectedScene.beats.map((b, idx) => {
                    const offset = selectedScene.beats
                      .slice(0, idx)
                      .reduce((sum, prev) => sum + prev.hold, 0);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() =>
                          void commandBus.dispatch(
                            {
                              type: "transport.seek",
                              outputTime: selectedScene.startTime + offset + Math.min(0.45, b.hold * 0.5),
                            },
                            "inspector"
                          )
                        }
                        className={`px-2 py-1 rounded-md border text-[10px] tabular-nums transition-colors ${
                          idx === activeSceneBeat
                            ? "bg-teal-500/30 border-teal-400/70 text-teal-100 font-semibold"
                            : "bg-white/[0.06] hover:bg-teal-500/20 border-white/10 text-neutral-200"
                        }`}
                      >
                        Beat {idx + 1} · {b.hold.toFixed(1)}s
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Live Editable Text Elements */}
              {selectedScene.elements.some((el) => el.kind === "text") && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                    Text Elements (Live Edit)
                  </span>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                    {selectedScene.elements
                      .filter((el) => el.kind === "text")
                      .map((el) => {
                        const isElSelected = editor.selectedSceneElementIds.includes(el.id);
                        const liveProps = elementInBeat(selectedScene, activeSceneBeat, el.id) ?? el.props;
                        const focusElementOnCanvas = () => {
                          if (selection?.kind !== "scene" || selection.id !== selectedScene.id) {
                            editor.setSelectedSceneId(selectedScene.id);
                          }
                          editor.setSelectedSceneElementId(el.id);
                          // If this text is hidden at the current beat (e.g. reveals in a later beat), seek to the first beat where it's visible so its selection box is live on screen.
                          const firstVisibleBeat = selectedScene.beats.findIndex((_, bIdx) => {
                            const props = elementInBeat(selectedScene, bIdx, el.id);
                            return !!props && (props.opacity ?? 1) > 0.05;
                          });
                          if (firstVisibleBeat >= 0) {
                            const playhead = getSnapshot().playheadTime;
                            const localT = playhead - selectedScene.startTime;
                            const totalDur = sceneDuration(selectedScene);
                            let curBeat = 0;
                            let acc = 0;
                            for (let bi = 0; bi < selectedScene.beats.length; bi++) {
                              acc += selectedScene.beats[bi].hold;
                              if (localT < acc) {
                                curBeat = bi;
                                break;
                              }
                              curBeat = bi;
                            }
                            const curProps = elementInBeat(selectedScene, curBeat, el.id);
                            const visibleNow =
                              localT >= 0 &&
                              localT <= totalDur &&
                              !!curProps &&
                              (curProps.opacity ?? 1) > 0.05;
                            if (!visibleNow) {
                              const offset = selectedScene.beats
                                .slice(0, firstVisibleBeat)
                                .reduce((sum, prev) => sum + prev.hold, 0);
                              const hold = selectedScene.beats[firstVisibleBeat]?.hold ?? 1;
                              void commandBus.dispatch(
                                {
                                  type: "transport.seek",
                                  outputTime:
                                    selectedScene.startTime + offset + Math.min(0.55, hold * 0.6),
                                },
                                "inspector"
                              );
                            }
                          }
                        };
                        return (
                        <div
                          key={el.id}
                          onClick={(e) => {
                            if (e.ctrlKey || e.metaKey || e.shiftKey) {
                              editor.toggleSceneElementId(el.id);
                              return;
                            }
                            focusElementOnCanvas();
                          }}
                          className={`space-y-0.5 rounded-lg p-1 -mx-1 transition-colors ${
                            isElSelected ? "bg-sky-500/15 ring-1 ring-sky-400/50" : ""
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 text-[9.5px] text-neutral-400">
                            <span className={`truncate ${isElSelected ? "text-sky-200 font-medium" : ""}`}>
                              {el.name || "Text"}
                            </span>
                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-0.5" title={`Text color (Beat ${activeSceneBeat + 1})`}>
                                <span className="text-[8.5px] text-neutral-500">A</span>
                                <ColorInput
                                  value={stageColorToHex(liveProps.color) ?? "#ffffff"}
                                  onClick={focusElementOnCanvas}
                                  onChange={(e) => {
                                    const color = e.target.value;
                                    editStore.updateScene(selectedScene.id, (sc) => {
                                      // Update element base & clear conflicting beat overrides so Quick Edit applies cleanly across the scene.
                                      const cleared = {
                                        ...sc,
                                        beats: sc.beats.map((bt) => {
                                          const ch = bt.changes[el.id];
                                          if (!ch || !("color" in ch)) return bt;
                                          const { color: _drop, ...rest } = ch;
                                          const nextChanges = { ...bt.changes };
                                          if (Object.keys(rest).length > 0) nextChanges[el.id] = rest;
                                          else delete nextChanges[el.id];
                                          return { ...bt, changes: nextChanges };
                                        }),
                                      };
                                      return setElementProps(cleared, 0, el.id, { color });
                                    });
                                  }}
                                  className="w-3.5 h-3.5 rounded-sm ring-1 ring-white/30 cursor-pointer"
                                />
                              </div>
                              <div
                                className="flex items-center gap-0.5"
                                title={
                                  el.textLook?.backgroundColor
                                    ? `Button / pill fill (${el.textLook.backgroundColor})`
                                    : "No background — click to add button / pill fill"
                                }
                              >
                                <span className="text-[8.5px] text-neutral-500">Bg</span>
                                {(() => {
                                  const bgHex = stageColorToHex(el.textLook?.backgroundColor);
                                  return (
                                    <ColorInput
                                      value={bgHex ?? "#0f172a"}
                                      onClick={focusElementOnCanvas}
                                      onChange={(e) => {
                                        const bg = e.target.value;
                                        editStore.updateScene(selectedScene.id, (sc) => ({
                                          ...sc,
                                          elements: sc.elements.map((item) =>
                                            item.id === el.id
                                              ? {
                                                  ...item,
                                                  textLook: {
                                                    ...(item.textLook ?? { fontSize: 44 }),
                                                    backgroundColor: bg,
                                                    cornerStyle: item.textLook?.cornerStyle ?? "pill",
                                                    paddingX: item.textLook?.paddingX ?? 24,
                                                    paddingY: item.textLook?.paddingY ?? 12,
                                                  },
                                                }
                                              : item
                                          ),
                                        }));
                                      }}
                                      style={
                                        bgHex
                                          ? undefined
                                          : {
                                              background:
                                                "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.05)",
                                            }
                                      }
                                      className={`w-3.5 h-3.5 rounded-sm cursor-pointer ${
                                        bgHex ? "ring-1 ring-teal-400/70" : "ring-1 ring-white/25"
                                      }`}
                                    />
                                  );
                                })()}
                              </div>
                              {el.textLook?.backgroundColor && (
                                <button
                                  type="button"
                                  title="Clear button background"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    editStore.updateScene(selectedScene.id, (sc) => ({
                                      ...sc,
                                      elements: sc.elements.map((item) =>
                                        item.id === el.id && item.textLook
                                          ? {
                                              ...item,
                                              textLook: {
                                                ...item.textLook,
                                                backgroundColor: undefined,
                                                boxGradient: undefined,
                                                boxStroke: undefined,
                                                boxShadow: undefined,
                                              },
                                            }
                                          : item
                                      ),
                                    }));
                                  }}
                                  className="text-[9px] text-neutral-500 hover:text-white px-0.5"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          </div>
                          <input
                            type="text"
                            value={liveProps.text ?? ""}
                            onFocus={focusElementOnCanvas}
                            onChange={(e) => {
                              const text = e.target.value;
                              editStore.updateScene(selectedScene.id, (sc) =>
                                setElementProps(sc, activeSceneBeat, el.id, { text })
                              );
                            }}
                            className={`w-full px-2 py-1 rounded-md bg-black/45 border text-[11px] text-white focus:outline-none ${
                              isElSelected
                                ? "border-sky-400"
                                : "border-white/15 focus:border-teal-400"
                            }`}
                          />
                        </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Quick Shapes & Cards Fill (recolor cards / buttons without leaving Quick Edit) */}
              {selectedScene.elements.some((el) => el.kind === "shape") && (
                <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                    Shapes &amp; Cards (Fill)
                  </span>
                  <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
                    {selectedScene.elements
                      .filter((el) => el.kind === "shape")
                      .map((el) => {
                        const isElSelected = editor.selectedSceneElementIds.includes(el.id);
                        const liveShape = elementInBeat(selectedScene, activeSceneBeat, el.id) ?? el.props;
                        const fillHex = stageColorToHex(liveShape.color);
                        return (
                          <div
                            key={el.id}
                            onClick={(e) => {
                              if (e.ctrlKey || e.metaKey || e.shiftKey) {
                                editor.toggleSceneElementId(el.id);
                                return;
                              }
                              editor.setSelectedSceneElementId(el.id);
                            }}
                            className={`flex items-center justify-between gap-2 px-1.5 py-1 rounded-md cursor-pointer transition-colors ${
                              isElSelected
                                ? "bg-sky-500/15 ring-1 ring-sky-400/50 text-sky-100"
                                : "hover:bg-white/[0.05] text-neutral-300"
                            }`}
                          >
                            <span className="text-[10.5px] truncate">{el.name || "Shape"}</span>
                            <div onClick={(e) => e.stopPropagation()} className="shrink-0">
                              <ColorInput
                                title={fillHex ? `Shape / card fill (${fillHex})` : "No fill — click to pick fill color"}
                                value={fillHex ?? "#0f172a"}
                                onClick={() => editor.setSelectedSceneElementId(el.id)}
                                onChange={(e) => {
                                  const color = e.target.value;
                                  editStore.updateScene(selectedScene.id, (sc) => {
                                    const cleared = {
                                      ...sc,
                                      beats: sc.beats.map((bt) => {
                                        const ch = bt.changes[el.id];
                                        if (!ch || !("color" in ch)) return bt;
                                        const { color: _drop, ...rest } = ch;
                                        const nextChanges = { ...bt.changes };
                                        if (Object.keys(rest).length > 0) nextChanges[el.id] = rest;
                                        else delete nextChanges[el.id];
                                        return { ...bt, changes: nextChanges };
                                      }),
                                    };
                                    return setElementProps(cleared, 0, el.id, { color });
                                  });
                                }}
                                style={
                                  fillHex
                                    ? undefined
                                    : {
                                        background:
                                          "linear-gradient(135deg, transparent 43%, #f87171 43%, #f87171 57%, transparent 57%), rgba(255,255,255,0.05)",
                                      }
                                }
                                className="w-4 h-4 rounded-sm ring-1 ring-white/30 cursor-pointer shrink-0"
                              />
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}

              {/* Quick Image Swap from Project Bin */}
              {selectedScene.elements.some((el) => el.kind === "image") &&
                editStore.projectAssets.some((a) => a.kind === "image") && (
                  <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 block">
                      Swap Images from Project Bin
                    </span>
                    <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                      {selectedScene.elements
                        .filter((el) => el.kind === "image")
                        .map((el) => {
                          const isElSelected = editor.selectedSceneElementId === el.id;
                          return (
                          <label
                            key={el.id}
                            onClick={() => editor.setSelectedSceneElementId(el.id)}
                            className={`block space-y-0.5 rounded-lg p-1 -mx-1 ${
                              isElSelected ? "bg-sky-500/15 ring-1 ring-sky-400/50" : ""
                            }`}
                          >
                            <span className={`text-[9.5px] truncate block ${isElSelected ? "text-sky-200 font-medium" : "text-neutral-400"}`}>
                              {el.name || "Image"}
                            </span>
                            <select
                              value={el.image?.src ?? ""}
                              onFocus={() => editor.setSelectedSceneElementId(el.id)}
                              onChange={(e) => {
                                const src = e.target.value;
                                if (!src) return;
                                editStore.updateScene(selectedScene.id, (sc) => ({
                                  ...sc,
                                  elements: sc.elements.map((item) =>
                                    item.id === el.id
                                      ? { ...item, image: { ...(item.image ?? { fit: "cover" }), src } }
                                      : item
                                  ),
                                }));
                              }}
                              className="w-full px-2 py-1 rounded-md bg-black/45 border border-white/15 text-[10.5px] text-neutral-200"
                            >
                              {!editStore.projectAssets.some((a) => a.path === el.image?.src) &&
                                el.image?.src && (
                                  <option value={el.image.src}>
                                    {el.image.src.split(/[\\/]/).pop()}
                                  </option>
                                )}
                              {editStore.projectAssets
                                .filter((a) => a.kind === "image")
                                .map((asset) => (
                                  <option key={asset.id} value={asset.path}>
                                    {asset.name}
                                  </option>
                                ))}
                            </select>
                          </label>
                          );
                        })}
                    </div>
                  </div>
                )}

              <p className="text-[10px] text-neutral-500 leading-snug">
                Tip: Double-click any text directly on the video canvas to edit inline, or switch to{" "}
                <span className="text-teal-300">Stage Studio</span> above for camera, beats &amp; shapes.
              </p>
                </>
              )}
            </div>
          )}

          {/* ===== PROJECT OVERVIEW (NOTHING SELECTED) ===== */}
          {!selection && snapshot && (
            <div className="space-y-3">
              <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-neutral-400">Format</span>
                  <button
                    type="button"
                    onClick={() =>
                      void commandBus.dispatch({ type: "panel.open", panel: "canvas" }, "inspector")
                    }
                    className="px-2 py-0.5 rounded bg-white/[0.07] hover:bg-white/[0.12] text-neutral-100 font-mono text-[10.5px]"
                  >
                    {editStore.canvas
                      ? aspectLabel(editStore.canvas.width, editStore.canvas.height)
                      : "Original"}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-1 text-center">
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.clips.length}
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Clips</div>
                  </div>
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.overlays.length}
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Layers</div>
                  </div>
                  <div className="py-1.5 rounded-lg bg-black/30">
                    <div className="text-xs font-semibold font-mono text-white">
                      {snapshot.totalDuration.toFixed(1)}s
                    </div>
                    <div className="text-[9.5px] text-neutral-500">Length</div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                  Quick Studio Actions
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "panel.open", panel: "studio-polish" },
                      "inspector"
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-amber-100 text-[11px] font-medium text-left flex items-center justify-between"
                >
                  <span>1-Click Studio Polish</span>
                  <IoSparklesOutline size={14} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "panel.open", panel: "screen-style" },
                      "inspector"
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-neutral-200 text-[11px] font-medium text-left flex items-center justify-between"
                >
                  <span>Screen Style & Pointer</span>
                  <span className="text-[10px] text-neutral-400">
                    {editStore.screenStyle ? "Active" : "Off"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "panel.open", panel: "shorts" }, "inspector")
                  }
                  className="w-full py-2 px-3 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 border border-purple-400/35 text-purple-100 text-[11px] font-medium text-left"
                >
                  Make It a Short (9:16)
                </button>
              </div>

              <div className="pt-2 border-t border-white/[0.07] space-y-1.5">
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "project.export" }, "inspector")
                  }
                  className="w-full py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <IoDownloadOutline size={15} />
                  Export Video
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch(
                      { type: "panel.open", panel: "export-options" },
                      "inspector"
                    )
                  }
                  className="w-full py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-[11px] text-neutral-300"
                >
                  Export Settings & Presets…
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------------- AI DIRECTOR & LOCAL MCP BRIDGE TAB ---------------- */}
      {activeRightTab === "ai" && <AiDirectorPanel />}
    </div>
  );
});

export default StudioRightInspector;
