// src/components/docker/useTimelineClipAnalysis.ts
//
// Extracted domain hook owning clip-level analysis & smart-cut scanners for VideoTimelineDocker:
// Silence Detection, Smart Cut (Freeze / Scene Cuts), Auto-Zoom on Clicks, and View-Switch PiP detection.

import { useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { buildViewSwitchOverlays, type ViewSwitchEvent } from "../../handlers/videoEditHandlers";
import type { Clip } from "../../utils/videoEditTypes";
import type { PopoverAnchor } from "../../hooks/useClampedPopoverPosition";
import type { SilenceDetectionState } from "./SilenceDetectionPopover";
import type { SmartCutMode, SmartCutState } from "./SmartCutPopover";
import type { AutoZoomState } from "./AutoZoomPopover";
import type { ViewSwitchDetectState } from "./ViewSwitchPopover";

export interface UseTimelineClipAnalysisInput {
  editStore: UseVideoEditStoreResult;
  selectedClip: Clip | null;
  renderClips: readonly Clip[];
  outputStarts: readonly number[];
  clipMenuButtonRef: RefObject<HTMLButtonElement | null>;
  silenceButtonRef: RefObject<HTMLButtonElement | null>;
  autoZoomButtonRef: RefObject<HTMLButtonElement | null>;
  viewSwitchButtonRef: RefObject<HTMLButtonElement | null>;
  silenceState: SilenceDetectionState;
  setSilenceState: Dispatch<SetStateAction<SilenceDetectionState>>;
  setSilenceAnchor: Dispatch<SetStateAction<PopoverAnchor | null>>;
  smartCutState: SmartCutState;
  setSmartCutState: Dispatch<SetStateAction<SmartCutState>>;
  setSmartCutAnchor: Dispatch<SetStateAction<PopoverAnchor | null>>;
  autoZoomState: AutoZoomState;
  setAutoZoomState: Dispatch<SetStateAction<AutoZoomState>>;
  setAutoZoomAnchor: Dispatch<SetStateAction<PopoverAnchor | null>>;
  viewSwitchState: ViewSwitchDetectState;
  setViewSwitchState: Dispatch<SetStateAction<ViewSwitchDetectState>>;
  setViewSwitchAnchor: Dispatch<SetStateAction<PopoverAnchor | null>>;
}

export function useTimelineClipAnalysis(input: UseTimelineClipAnalysisInput) {
  const {
    editStore,
    selectedClip,
    renderClips,
    outputStarts,
    clipMenuButtonRef,
    silenceButtonRef,
    autoZoomButtonRef,
    viewSwitchButtonRef,
    silenceState,
    setSilenceState,
    setSilenceAnchor,
    smartCutState,
    setSmartCutState,
    setSmartCutAnchor,
    autoZoomState,
    setAutoZoomState,
    setAutoZoomAnchor,
    viewSwitchState,
    setViewSwitchState,
    setViewSwitchAnchor,
  } = input;

  const viewSwitchDataRef = useRef<{
    events: ViewSwitchEvent[];
    webcamPath: string;
    clipOutputStart: number;
  } | null>(null);

  const handleDetectSilence = async () => {
    if (!selectedClip) return;
    const rect =
      silenceButtonRef.current?.getBoundingClientRect() ??
      clipMenuButtonRef.current?.getBoundingClientRect();
    setSilenceAnchor(
      rect
        ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }
        : { left: window.innerWidth / 2 - 140, top: 120 }
    );
    setSilenceState({ status: "loading" });
    try {
      const allRanges = await invoke<{ start: number; end: number }[]>("detect_silence", {
        inputPath: selectedClip.sourcePath,
      });
      const withinClip = allRanges.filter(
        (r) => r.end > selectedClip.start && r.start < selectedClip.end
      );
      setSilenceState(
        withinClip.length > 0 ? { status: "results", ranges: withinClip } : { status: "empty" }
      );
    } catch (err) {
      setSilenceState({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleRemoveSilence = () => {
    if (!selectedClip || silenceState.status !== "results") return;
    editStore.trimSilenceForClip(selectedClip.id, silenceState.ranges);
    setSilenceAnchor(null);
  };

  const runSmartCutScan = async (mode: SmartCutMode, param: number) => {
    if (!selectedClip) return;
    const rect = clipMenuButtonRef.current?.getBoundingClientRect();
    setSmartCutAnchor(
      (prev) =>
        prev ??
        (rect
          ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }
          : { left: window.innerWidth / 2 - 140, top: 120 })
    );
    setSmartCutState({ status: "loading", mode, param });
    try {
      if (mode === "freeze") {
        const allRanges = await invoke<{ start: number; end: number }[]>("detect_frozen_segments", {
          inputPath: selectedClip.sourcePath,
          minDuration: param,
        });
        const withinClip = allRanges.filter(
          (r) => r.end > selectedClip.start && r.start < selectedClip.end
        );
        setSmartCutState(
          withinClip.length > 0
            ? { status: "freeze-results", mode: "freeze", param, ranges: withinClip }
            : { status: "empty", mode: "freeze", param }
        );
      } else {
        const allCuts = await invoke<number[]>("detect_scene_cuts", {
          inputPath: selectedClip.sourcePath,
          threshold: param,
        });
        const withinClip = allCuts.filter(
          (t) => t > selectedClip.start + 0.15 && t < selectedClip.end - 0.15
        );
        setSmartCutState(
          withinClip.length > 0
            ? { status: "scene-results", mode: "scenes", param, cuts: withinClip }
            : { status: "empty", mode: "scenes", param }
        );
      }
    } catch (err) {
      setSmartCutState({
        status: "error",
        mode,
        param,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleApplySmartCut = () => {
    if (!selectedClip) return;
    if (smartCutState.status === "freeze-results") {
      editStore.trimSilenceForClip(selectedClip.id, smartCutState.ranges);
      setSmartCutAnchor(null);
    } else if (smartCutState.status === "scene-results") {
      editStore.splitClipAtTimes(selectedClip.id, smartCutState.cuts);
      setSmartCutAnchor(null);
    }
  };

  const handleDetectAutoZoom = async () => {
    if (!selectedClip) return;
    const rect =
      autoZoomButtonRef.current?.getBoundingClientRect() ??
      clipMenuButtonRef.current?.getBoundingClientRect();
    setAutoZoomAnchor(
      rect
        ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }
        : { left: window.innerWidth / 2 - 140, top: 120 }
    );
    setAutoZoomState({ status: "loading" });
    try {
      const json = await invoke<string | null>("load_click_sidecar", {
        videoPath: selectedClip.sourcePath,
      });
      if (!json) {
        setAutoZoomState({ status: "empty", reason: "no-sidecar" });
        return;
      }
      const allClicks: { elapsedSecs: number; xFraction: number; yFraction: number }[] =
        JSON.parse(json);
      const withinClip = allClicks
        .filter((c) => c.elapsedSecs > selectedClip.start && c.elapsedSecs < selectedClip.end)
        .map((c) => ({ time: c.elapsedSecs, x: c.xFraction, y: c.yFraction }));
      setAutoZoomState(
        withinClip.length > 0
          ? { status: "results", clicks: withinClip }
          : { status: "empty", reason: "no-clicks-in-range" }
      );
    } catch (err) {
      setAutoZoomState({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleApplyAutoZoom = () => {
    if (!selectedClip || autoZoomState.status !== "results") return;
    editStore.applyAutoZoomAtClicks(selectedClip.id, autoZoomState.clicks);
    setAutoZoomAnchor(null);
  };

  const handleDetectViewSwitch = async () => {
    if (!selectedClip) return;
    const rect =
      viewSwitchButtonRef.current?.getBoundingClientRect() ??
      clipMenuButtonRef.current?.getBoundingClientRect();
    setViewSwitchAnchor(
      rect
        ? { left: rect.left, top: rect.bottom + 4, triggerTop: rect.top }
        : { left: window.innerWidth / 2 - 140, top: 120 }
    );
    setViewSwitchState({ status: "loading" });
    try {
      const webcamPath = await invoke<string | null>("get_webcam_sidecar_path", {
        videoPath: selectedClip.sourcePath,
      });
      if (!webcamPath) {
        setViewSwitchState({ status: "empty", reason: "no-webcam-file" });
        return;
      }
      const json = await invoke<string | null>("load_view_switch_sidecar", {
        videoPath: selectedClip.sourcePath,
      });
      if (!json) {
        setViewSwitchState({ status: "empty", reason: "no-sidecar" });
        return;
      }
      const events: ViewSwitchEvent[] = JSON.parse(json).map(
        (e: { elapsedSecs: number; mode: string }) => ({
          time: e.elapsedSecs,
          mode: e.mode,
        })
      );
      const clipIndex = renderClips.findIndex((c) => c.id === selectedClip.id);
      const clipOutputStart = clipIndex >= 0 ? outputStarts[clipIndex] : 0;
      const overlays = buildViewSwitchOverlays(
        events,
        selectedClip.start,
        selectedClip.end,
        clipOutputStart,
        selectedClip.speed,
        webcamPath
      );
      if (overlays.length === 0) {
        setViewSwitchState({ status: "empty", reason: "no-switches-in-range" });
        return;
      }
      viewSwitchDataRef.current = { events, webcamPath, clipOutputStart };
      setViewSwitchState({ status: "results", intervalCount: overlays.length });
    } catch (err) {
      setViewSwitchState({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleApplyViewSwitch = () => {
    if (!selectedClip || viewSwitchState.status !== "results" || !viewSwitchDataRef.current) return;
    const { events, webcamPath, clipOutputStart } = viewSwitchDataRef.current;
    editStore.applyViewSwitchOverlays(selectedClip.id, events, webcamPath, clipOutputStart);
    setViewSwitchAnchor(null);
  };

  return {
    handleDetectSilence,
    handleRemoveSilence,
    runSmartCutScan,
    handleApplySmartCut,
    handleDetectAutoZoom,
    handleApplyAutoZoom,
    handleDetectViewSwitch,
    handleApplyViewSwitch,
  };
}
