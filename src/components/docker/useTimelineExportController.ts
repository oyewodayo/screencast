// src/components/docker/useTimelineExportController.ts
//
// Extracted domain hook owning export preparation, Publish Pack batch export,
// export destination picker, clip audio extraction, audio-overlay "Save as", and
// multi-stream / Demucs voice-music audio detachment for VideoTimelineDocker.

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { listen } from "@tauri-apps/api/event";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import type { ExportQuality, UseVideoEditStoreResult } from "../../hooks/useVideoEditStore";
import { analyzeReframe } from "../../utils/reframeAnalysis";
type ReframeKnot = { t: number; x: number; y: number };
import { enqueue as enqueueExport } from "../../utils/exportQueue";
import { clipOutputDuration } from "../../utils/clipTiming";
import { fileStem, fxForExport } from "../../utils/audioFx";
import { describeProgress, etaTracker, listenJobProgress } from "../../utils/jobProgress";
import { isImageClipPath, type AudioOverlay, type Clip } from "../../utils/videoEditTypes";
import type { AudioSaveFormat } from "./AudioChipContextMenu";
import { EXPORT_FORMATS, type ExportFormat, type ExportFraming } from "./ExportOptionsPopover";
import type { DetachMode, SeparationEngineStatus } from "./ExtractAudioPopover";
import { formatTimestamp, MIN_OVERLAY_DURATION } from "./timelineHelpers";

export interface UseTimelineExportControllerInput {
  file: { path: string; name: string };
  isProject: boolean;
  editStore: UseVideoEditStoreResult;
  videoPixelSize: { width: number; height: number } | null;
  totalOutputDuration: number;
  selectedClip: Clip | null;
  exportQuality: ExportQuality;
  exportFormat: ExportFormat;
  exportFraming: ExportFraming;
  exportFollowSubject: boolean;
  exportAnchor: { x: number; y: number };
  exportSize: { width: number; height: number } | null;
  exportLoudness: number | null;
  following: boolean;
  customOutputPath: string | null;
  setCustomOutputPath: Dispatch<SetStateAction<string | null>>;
  setExportOptionsAnchor: (anchor: null) => void;
  extractAudioAnchor: { left: number; top: number; triggerTop?: number } | null;
  setExtractAudioAnchor: (anchor: null) => void;
  setIsExtractingAudio: (val: boolean) => void;
  setReframeStatus: (msg: string | null) => void;
  setBusyMessage: Dispatch<SetStateAction<{ text: string; error?: boolean } | null>>;
  runReframe: () => Promise<ReframeKnot[]>;
  getPieceFades: () => Map<string, { fadeIn: number; fadeOut: number }>;
}

export function useTimelineExportController(input: UseTimelineExportControllerInput) {
  const {
    file,
    isProject,
    editStore,
    videoPixelSize,
    totalOutputDuration,
    selectedClip,
    exportQuality,
    exportFormat,
    exportFraming,
    exportFollowSubject,
    exportAnchor,
    exportSize,
    exportLoudness,
    following,
    customOutputPath,
    setCustomOutputPath,
    setExportOptionsAnchor,
    extractAudioAnchor,
    setExtractAudioAnchor,
    setIsExtractingAudio,
    setReframeStatus,
    setBusyMessage,
    runReframe,
    getPieceFades,
  } = input;

  const [preparingExport, setPreparingExport] = useState(false);
  const [prepExportStatus, setPrepExportStatus] = useState<string | null>(null);
  const [audioMenu, setAudioMenu] = useState<{ id: string; anchor: { left: number; top: number } } | null>(null);
  const [audioNoiseFocus, setAudioNoiseFocus] = useState<string | null>(null);
  const [detachStreamCount, setDetachStreamCount] = useState<number | null>(null);
  const [separationEngine, setSeparationEngine] = useState<SeparationEngineStatus | undefined>(undefined);
  const [detachStatus, setDetachStatus] = useState<string | null>(null);
  const [activeCancelCommand, setActiveCancelCommand] = useState<
    "cancel_separation_engine_download" | "cancel_voice_music_separation" | null
  >(null);

  const menuAudio = audioMenu
    ? editStore.audioOverlays.find((o) => o.id === audioMenu.id) ?? null
    : null;

  const handleSave = async () => {
    let track: [number, number, number][] | undefined;
    if (following) {
      try {
        track = (await runReframe()).map((k) => [k.t, k.x, k.y]);
      } catch (err) {
        setReframeStatus(
          `Couldn't follow the subject: ${err instanceof Error ? err.message : String(err)}`
        );
        return;
      }
    }
    setPreparingExport(true);
    setPrepExportStatus("Preparing…");
    try {
      const payload = await editStore.prepareExport(videoPixelSize, {
        quality: exportQuality,
        outputPath: customOutputPath ?? undefined,
        outputFrame: exportSize
          ? { ...exportSize, mode: exportFraming, anchorX: exportAnchor.x, anchorY: exportAnchor.y, track }
          : null,
        loudnessLufs: exportLoudness,
        onPrepProgress: (status) => setPrepExportStatus(status),
      });
      if (!payload) return;
      const format = EXPORT_FORMATS.find((f) => f.value === exportFormat);
      const detail = [
        format && format.size ? format.label : null,
        exportQuality === "high"
          ? "High quality"
          : exportQuality === "small"
            ? "Small file"
            : exportQuality === "youtube"
              ? "YouTube"
              : exportQuality === "social"
                ? "WhatsApp / X / Instagram"
                : "Standard",
        formatTimestamp(totalOutputDuration),
      ]
        .filter(Boolean)
        .join(" · ");
      enqueueExport(payload, file.name.replace(/\.[^.]+$/, ""), detail);
    } finally {
      setPreparingExport(false);
      setPrepExportStatus(null);
    }
  };

  const handleBatchExport = async (formats: Exclude<ExportFormat, "original">[]) => {
    if (formats.length === 0 || preparingExport) return;
    setPreparingExport(true);
    const qualityLabel =
      exportQuality === "high"
        ? "High quality"
        : exportQuality === "small"
          ? "Small file"
          : exportQuality === "youtube"
            ? "YouTube"
            : exportQuality === "social"
              ? "WhatsApp / X / Instagram"
              : "Standard";
    const baseTitle = file.name.replace(/\.[^.]+$/, "");
    const withFormatSuffix = (fullPath: string, fmt: string) => {
      const tag = fmt.replace(":", "x");
      const dot = fullPath.lastIndexOf(".");
      const sep = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"));
      return dot > sep ? `${fullPath.slice(0, dot)} - ${tag}${fullPath.slice(dot)}` : `${fullPath} - ${tag}`;
    };
    try {
      for (let i = 0; i < formats.length; i++) {
        const fmt = formats[i];
        const spec = EXPORT_FORMATS.find((f) => f.value === fmt);
        if (!spec?.size) continue;
        setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt})…`);
        let track: [number, number, number][] | undefined;
        if (exportFraming === "fill" && exportFollowSubject && videoPixelSize) {
          try {
            const knots = await analyzeReframe(editStore.clips, videoPixelSize, spec.size, (done, total) =>
              setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt}) · framing ${done + 1}/${total}`)
            );
            track = knots.map((k) => [k.t, k.x, k.y]);
          } catch {
            // Fall back to fixed anchor if subject tracking isn't available for this ratio.
          }
        }
        const payload = await editStore.prepareExport(videoPixelSize, {
          quality: exportQuality,
          outputPath: customOutputPath ? withFormatSuffix(customOutputPath, fmt) : undefined,
          outputFrame: {
            ...spec.size,
            mode: exportFraming,
            anchorX: exportAnchor.x,
            anchorY: exportAnchor.y,
            track,
          },
          loudnessLufs: exportLoudness,
          onPrepProgress: (status) =>
            setPrepExportStatus(`Pack ${i + 1}/${formats.length} (${fmt}) · ${status}`),
        });
        if (!payload) continue;
        const detail = ["Publish Pack", fmt, qualityLabel, formatTimestamp(totalOutputDuration)].join(" · ");
        enqueueExport(payload, `${baseTitle} (${fmt.replace(":", "x")})`, detail);
      }
      setExportOptionsAnchor(null);
    } finally {
      setPreparingExport(false);
      setPrepExportStatus(null);
    }
  };

  const handleChooseExportLocation = async () => {
    const stem = file.path.replace(/\.[^./\\]+$/, "").split(/[\\/]/).pop() ?? file.name;
    const ext = isProject ? "mp4" : file.path.split(".").pop() ?? "mp4";
    const base = stem.replace(/(\s\((edited|share-ready)\)(\s\(\d+\))?|\s-\sv\d+)+$/i, "");
    const chosen = await saveFileDialog({
      defaultPath: `${base} - v1.${isProject ? "mp4" : ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (chosen) setCustomOutputPath(chosen);
  };

  const handleExtractAudio = async (format: "mp3" | "wav" | "aac") => {
    if (!selectedClip) return;
    const stem = selectedClip.sourcePath.replace(/\.[^./\\]+$/, "").split(/[\\/]/).pop() ?? "audio";
    const chosen = await saveFileDialog({
      defaultPath: `${stem} - audio.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (!chosen) return;
    setIsExtractingAudio(true);
    try {
      await invoke("extract_clip_audio", {
        sourcePath: selectedClip.sourcePath,
        start: selectedClip.start,
        end: selectedClip.end,
        speed: selectedClip.speed ?? 1,
        noiseReduction: selectedClip.noiseReduction ?? null,
        audioCleanup: selectedClip.audioCleanup ?? null,
        volume: editStore.videoAudioMuted ? 0 : editStore.videoAudioVolume,
        outputFormat: format,
        outputPath: chosen,
      });
      setExtractAudioAnchor(null);
    } catch (err) {
      window.alert(`Failed to extract audio: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsExtractingAudio(false);
    }
  };

  const handleSaveAudioAs = async (overlay: AudioOverlay, format: AudioSaveFormat) => {
    const stem = (overlay.label ?? overlay.library?.title ?? fileStem(overlay.src)).replace(
      /[\\/:*?"<>|]/g,
      "-"
    );
    const chosen = await saveFileDialog({
      defaultPath: `${stem}.${format}`,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    });
    if (!chosen) return;
    const name = chosen.split(/[\\/]/).pop() ?? chosen;
    setBusyMessage({ text: `Saving ${name}…` });
    try {
      await invoke("extract_clip_audio", {
        sourcePath: overlay.src,
        start: overlay.trimStart,
        end: overlay.trimStart + (overlay.endTime - overlay.startTime),
        speed: 1,
        noiseReduction: overlay.noiseReduction ?? null,
        audioCleanup: overlay.audioCleanup ?? null,
        volume: overlay.muted ? 0 : overlay.volume,
        outputFormat: format,
        outputPath: chosen,
        fadeIn: getPieceFades().get(overlay.id)?.fadeIn || null,
        fadeOut: getPieceFades().get(overlay.id)?.fadeOut || null,
        fx: fxForExport(overlay.fx),
      });
      const done = `Saved ${name}`;
      setBusyMessage({ text: done });
      window.setTimeout(() => setBusyMessage((m) => (m?.text === done ? null : m)), 3500);
    } catch (err) {
      console.error("Failed to save audio:", err);
      setBusyMessage({
        text: `Couldn't save ${name}: ${err instanceof Error ? err.message : String(err)}`,
        error: true,
      });
      window.setTimeout(() => setBusyMessage(null), 6000);
    }
  };

  useEffect(() => {
    if (!extractAudioAnchor || !selectedClip) return;
    let cancelled = false;
    setDetachStreamCount(null);
    setSeparationEngine(undefined);
    invoke<unknown[]>("probe_audio_streams", { sourcePath: selectedClip.sourcePath })
      .then((streams) => !cancelled && setDetachStreamCount(streams.length))
      .catch(() => !cancelled && setDetachStreamCount(1));
    invoke<SeparationEngineStatus>("get_separation_engine")
      .then((status) => !cancelled && setSeparationEngine(status))
      .catch(() => !cancelled && setSeparationEngine({ installed: null, downloadBytes: null }));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extractAudioAnchor !== null, selectedClip?.sourcePath]);

  const handleDetachAudio = async (mode: DetachMode) => {
    const clips = editStore.clips;
    if (clips.length === 0) return;
    setIsExtractingAudio(true);
    try {
      if (mode === "voice-music" && !separationEngine?.installed) {
        setActiveCancelCommand("cancel_separation_engine_download");
        setDetachStatus("Downloading AI audio engine…");
        const unlisten = await listen<{ downloaded: number; total: number }>(
          "separation-engine-download",
          (e) => {
            const { downloaded, total } = e.payload;
            const pct = total > 0 ? Math.floor((downloaded / total) * 100) : 0;
            setDetachStatus(
              `Downloading AI audio engine… ${pct}% (${Math.round(downloaded / 1_000_000)} of ${Math.round(total / 1_000_000)} MB)`
            );
          }
        );
        try {
          const installed = await invoke<string>("download_separation_engine");
          setSeparationEngine((prev) => ({ installed, downloadBytes: prev?.downloadBytes ?? null }));
        } finally {
          unlisten();
          setActiveCancelCommand(null);
        }
      }
      const dir = await join(await appCacheDir(), "detached-audio");
      const tracks: {
        src: string;
        sourceDuration: number;
        startTime: number;
        endTime: number;
        label?: string;
      }[] = [];
      const streamsBySource = new Map<
        string,
        { index: number; language?: string | null; title?: string | null }[]
      >();
      let outputStart = 0;
      for (let ci = 0; ci < clips.length; ci++) {
        const clip = clips[ci];
        const clipDuration = clipOutputDuration(clip);
        const startTime = outputStart;
        outputStart += clipDuration;
        if (clipDuration < MIN_OVERLAY_DURATION || isImageClipPath(clip.sourcePath)) continue;
        const clipOf = clips.length > 1 ? ` (clip ${ci + 1} of ${clips.length})` : "";

        let streams = streamsBySource.get(clip.sourcePath);
        if (!streams) {
          streams = await invoke<{ index: number; language?: string | null; title?: string | null }[]>(
            "probe_audio_streams",
            { sourcePath: clip.sourcePath }
          ).catch(() => [{ index: 0 }]);
          streamsBySource.set(clip.sourcePath, streams);
        }
        if (streams.length === 0) continue;

        const extract = async (streamIndex: number | null, label: string) => {
          const outputPath = await join(dir, `${crypto.randomUUID()}.wav`);
          setDetachStatus(`${label}…`);
          const stopProgress = await listenJobProgress({ conversionOf: clip.sourcePath }, (p) =>
            setDetachStatus(`${label}… ${describeProgress(p)}`)
          );
          await invoke("extract_clip_audio", {
            sourcePath: clip.sourcePath,
            start: clip.start,
            end: clip.end,
            speed: clip.speed ?? 1,
            noiseReduction: clip.noiseReduction ?? null,
            audioCleanup: clip.audioCleanup ?? null,
            volume: editStore.videoAudioVolume,
            outputFormat: "wav",
            outputPath,
            streamIndex,
          }).finally(stopProgress);
          return outputPath;
        };
        const place = (src: string, label?: string) =>
          tracks.push({
            src,
            sourceDuration: clipDuration,
            startTime,
            endTime: startTime + clipDuration,
            label,
          });

        if (mode === "streams") {
          for (const stream of streams) {
            const src = await extract(
              streams.length > 1 ? stream.index : null,
              `Extracting track ${stream.index + 1} of ${streams.length}${clipOf}`
            );
            const name =
              stream.title ||
              (stream.language
                ? `Track ${stream.index + 1} · ${stream.language}`
                : `Track ${stream.index + 1}`);
            place(src, streams.length > 1 ? name : undefined);
          }
        } else {
          const mixed = await extract(null, `Extracting audio${clipOf}`);
          const separatingLabel = `Separating voice and music${clipOf}`;
          setDetachStatus(`${separatingLabel}… starting`);
          setActiveCancelCommand("cancel_voice_music_separation");
          const eta = etaTracker();
          const unlisten = await listen<{ percent: number }>("separation-progress", (e) => {
            const fraction = e.payload.percent / 100;
            setDetachStatus(
              `${separatingLabel}… ${describeProgress({ fraction, secondsLeft: eta(fraction) })}`
            );
          });
          let stems: { voicePath: string; musicPath: string };
          try {
            stems = await invoke<{ voicePath: string; musicPath: string }>("separate_voice_music", {
              inputPath: mixed,
              outputDir: dir,
            });
          } finally {
            unlisten();
            setActiveCancelCommand(null);
          }
          place(stems.voicePath, "Voice");
          place(stems.musicPath, "Music");
        }
      }
      if (tracks.length === 0) {
        window.alert("This video has no audio to detach.");
        return;
      }
      editStore.detachVideoAudio(tracks);
      setExtractAudioAnchor(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "SEPARATION_DOWNLOAD_CANCELLED" || message === "SEPARATION_CANCELLED") return;
      window.alert(
        message === "SEPARATION_ENGINE_MISSING"
          ? 'Voice/music separation needs Demucs, which isn\'t installed. Install it with "pip install demucs" and try again.'
          : `Failed to detach audio: ${message}`
      );
    } finally {
      setIsExtractingAudio(false);
      setDetachStatus(null);
    }
  };

  return {
    preparingExport,
    prepExportStatus,
    audioMenu,
    setAudioMenu,
    audioNoiseFocus,
    setAudioNoiseFocus,
    menuAudio,
    detachStreamCount,
    separationEngine,
    detachStatus,
    activeCancelCommand,
    handleSave,
    handleBatchExport,
    handleChooseExportLocation,
    handleExtractAudio,
    handleSaveAudioAs,
    handleDetachAudio,
  };
}
