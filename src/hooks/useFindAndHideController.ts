// src/hooks/useFindAndHideController.ts
//
// Extracted domain hook from Dashboard.tsx owning Find & Hide (object/face matching,
// "Everyone Else" face blur, and 8fps local OCR Sensitive Data auto-redaction).

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EditorController } from "../editor";
import type { UseVideoEditStoreResult } from "./useVideoEditStore";
import type { FindHideHistoryHandle, FindStatus } from "../components/video/FindHideTool";
import type { VideoPlayerHandle } from "../components/VideoPlayer";
import {
  cancelFindSensitive,
  coversFor,
  downloadFaceMatching,
  faceMatchingStatus,
  findEverywhere,
  findSensitiveEverywhere,
  outlineKind,
  PII_FIND_STEP,
  type FaceMatchingStatus,
  type HideEffect,
  type HideShape,
  type OutlineKind,
  type RedactProgressEvent,
  type SensitiveFindingSummary,
  type SensitiveScanOptions,
} from "../utils/objectFind";
import { getPlayheadOutputTime } from "../utils/playheadStore";

export interface UseFindAndHideControllerInput {
  isFinding: boolean;
  selectedFile: { sourcePath: string } | null;
  getSelectedFilePath: () => string | null;
  editStore: UseVideoEditStoreResult;
  editor: EditorController;
  getVideoPlayer: () => VideoPlayerHandle | null;
  getExactOutputTime: () => number | null;
  resolveTimelineFrame: (sourcePath: string) => Promise<{ width: number; height: number } | null>;
}

export function useFindAndHideController(input: UseFindAndHideControllerInput) {
  const {
    isFinding,
    selectedFile,
    getSelectedFilePath,
    editStore,
    editor,
    getVideoPlayer,
    getExactOutputTime,
    resolveTimelineFrame,
  } = input;

  const [findStatus, setFindStatus] = useState<FindStatus>({ phase: "idle" });
  const findJobRef = useRef<string | null>(null);
  const findHideHistoryRef = useRef<FindHideHistoryHandle | null>(null);
  const [findHideHistoryState, setFindHideHistoryState] = useState({
    canUndo: false,
    canRedo: false,
  });

  useEffect(() => {
    if (isFinding || findStatus.phase !== "done") return;
    const timer = window.setTimeout(() => {
      setFindStatus((cur) => (cur.phase === "done" ? { phase: "idle" } : cur));
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [isFinding, findStatus.phase]);

  const [faceMatching, setFaceMatching] = useState<FaceMatchingStatus | null>(null);
  useEffect(() => {
    if (!isFinding) return;
    faceMatchingStatus()
      .then((status) => {
        setFaceMatching(status);
        if (status.state === "ready") void invoke("prepare_face_matching").catch(() => {});
      })
      .catch(() => setFaceMatching(null));
  }, [isFinding]);

  const probeOutline = async (
    target: { x: number; y: number; width: number; height: number },
    anchorTime: number
  ): Promise<OutlineKind> => {
    if (!selectedFile || faceMatching?.state !== "ready") return "unknown";
    try {
      return await outlineKind({
        clips: editStore.clips,
        frame: await resolveTimelineFrame(selectedFile.sourcePath),
        target,
        anchorTime,
      });
    } catch {
      return "unknown";
    }
  };

  const runFindAndHide = async (
    target: { x: number; y: number; width: number; height: number },
    effect: HideEffect,
    shape: HideShape,
    sensitivity: number,
    anchorTime: number,
    person: boolean,
    excludePerson = false
  ) => {
    if (!selectedFile) return;
    const jobSourcePath = selectedFile.sourcePath;
    const jobLabel = excludePerson
      ? "Blurring everyone else"
      : person
        ? "Tracking person & blurring"
        : "Finding & hiding";
    editor.setCanvasMode("select");
    const jobId = crypto.randomUUID();
    findJobRef.current = jobId;
    try {
      if (person && faceMatching?.state !== "ready") {
        setFindStatus({ phase: "downloading", progress: 0 });
        await downloadFaceMatching(
          (progress) =>
            findJobRef.current === jobId && setFindStatus({ phase: "downloading", progress })
        );
        if (findJobRef.current !== jobId) return;
        setFaceMatching(await faceMatchingStatus());
      }
      setFindStatus({ phase: "searching", progress: 0, found: 0, label: jobLabel });
      const frame = await resolveTimelineFrame(jobSourcePath);
      const appearances = await findEverywhere({
        clips: editStore.clips,
        frame,
        target,
        anchorTime,
        sensitivity,
        jobId,
        person,
        excludePerson,
        onProgress: (progress, found) =>
          findJobRef.current === jobId &&
          setFindStatus({ phase: "searching", progress, found, label: jobLabel }),
      });
      if (findJobRef.current !== jobId) return;
      if (getSelectedFilePath() !== jobSourcePath) {
        setFindStatus({ phase: "idle" });
        return;
      }
      const W = frame?.width ?? 1920;
      const H = frame?.height ?? 1080;
      const covers = coversFor(appearances, effect, shape, person ? 0.08 : 0.12, W, H);
      editStore.addFoundCovers(covers);
      const appliedCount = covers.blurs.length + covers.images.length;
      setFindStatus({
        phase: "done",
        found: appliedCount,
        summary: excludePerson
          ? `Blurred ${appearances.length} other ${appearances.length === 1 ? "face" : "faces"} while keeping you clear.`
          : undefined,
      });
    } catch (err) {
      if (findJobRef.current !== jobId) return;
      const message = String(err instanceof Error ? err.message : err);
      if (message.includes("cancelled") || message.includes("CANCELLED")) {
        setFindStatus({ phase: "idle" });
      } else if (message.includes("NO_FACE_IN_OUTLINE")) {
        setFindStatus({
          phase: "error",
          message:
            "There's no face inside the outline - draw around the face, or choose This thing.",
        });
      } else {
        setFindStatus({ phase: "error", message });
      }
    } finally {
      if (findJobRef.current === jobId) findJobRef.current = null;
    }
  };

  const runFindSensitive = async (
    options: SensitiveScanOptions,
    effect: HideEffect,
    shape: HideShape
  ): Promise<{
    ok: boolean;
    found: number;
    counts: Record<string, number>;
    scannedFrames: number;
    ocrFrames: number;
    findings: SensitiveFindingSummary[];
    summary: string;
  }> => {
    if (!selectedFile) {
      return {
        ok: false,
        found: 0,
        counts: {},
        scannedFrames: 0,
        ocrFrames: 0,
        findings: [],
        summary: "No video is open in Editor mode.",
      };
    }
    const player = getVideoPlayer();
    if (player?.getPlaybackState()?.paused === false) {
      player.togglePlay();
    }
    const jobId = crypto.randomUUID();
    findJobRef.current = jobId;
    const emitRedact = (detail: RedactProgressEvent) => {
      window.dispatchEvent(
        new CustomEvent<RedactProgressEvent>("briefcast:redact-progress", { detail })
      );
    };
    const onCancelRequest = (ev: Event) => {
      const targetId = (ev as CustomEvent<{ jobId?: string }>).detail?.jobId;
      if (targetId && targetId !== jobId) return;
      if (findJobRef.current === jobId) {
        findJobRef.current = null;
        void cancelFindSensitive(jobId);
        setFindStatus({ phase: "idle" });
        emitRedact({ phase: "cancelled", jobId });
      }
    };
    window.addEventListener("briefcast:redact-cancel", onCancelRequest);
    try {
      const scopeLabel =
        options.scope === "current" ? "Scanning selected clip locally" : "Scanning video locally";
      setFindStatus({ phase: "searching", progress: 0, found: 0, label: scopeLabel });
      emitRedact({ phase: "scanning", jobId, progress: 0, found: 0, label: scopeLabel });
      const frame = await resolveTimelineFrame(selectedFile.sourcePath);
      const res = await findSensitiveEverywhere({
        clips: editStore.clips,
        frame,
        currentTime: getExactOutputTime() ?? getPlayheadOutputTime(),
        options,
        jobId,
        onProgress: (progress, found) => {
          if (findJobRef.current !== jobId) return;
          setFindStatus({ phase: "searching", progress, found, label: scopeLabel });
          emitRedact({ phase: "scanning", jobId, progress, found, label: scopeLabel });
        },
      });
      if (findJobRef.current !== jobId) {
        emitRedact({ phase: "cancelled", jobId });
        return {
          ok: false,
          found: 0,
          counts: {},
          scannedFrames: 0,
          ocrFrames: 0,
          findings: [],
          summary: "Scan cancelled.",
        };
      }
      const W = frame?.width ?? 1920;
      const H = frame?.height ?? 1080;
      if (res.appearances.length > 0) {
        editStore.addFoundCovers(
          coversFor(res.appearances, effect, shape, 0.04, W, H, PII_FIND_STEP)
        );
      }
      const parts: string[] = [];
      const labels: Record<string, [string, string]> = {
        email: ["email", "emails"],
        phone: ["phone number", "phone numbers"],
        secret: ["secret", "secrets"],
        card: ["card/IP", "cards/IPs"],
        custom: ["custom match", "custom matches"],
      };
      for (const [k, count] of Object.entries(res.counts)) {
        if (count > 0) {
          const [sg, pl] = labels[k] ?? [k, `${k}s`];
          parts.push(`${count} ${count === 1 ? sg : pl}`);
        }
      }
      const summary =
        res.appearances.length === 0
          ? `No matching sensitive text found (${res.ocrFrames} changed frame${res.ocrFrames === 1 ? "" : "s"} scanned).`
          : `Hidden ${parts.join(", ")} across the video — press Ctrl+Z to undo all in one step.`;
      setFindStatus({ phase: "done", found: res.appearances.length, summary });
      emitRedact({
        phase: "done",
        jobId,
        found: res.appearances.length,
        counts: res.counts,
        scannedFrames: res.scannedFrames,
        ocrFrames: res.ocrFrames,
        findings: res.findings,
        summary,
      });
      return {
        ok: true,
        found: res.appearances.length,
        counts: res.counts,
        scannedFrames: res.scannedFrames,
        ocrFrames: res.ocrFrames,
        findings: res.findings,
        summary,
      };
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      if (findJobRef.current === jobId) {
        if (message.includes("cancelled") || message.includes("CANCELLED")) {
          setFindStatus({ phase: "idle" });
          emitRedact({ phase: "cancelled", jobId });
        } else {
          setFindStatus({ phase: "error", message });
          emitRedact({ phase: "error", jobId, message });
        }
      }
      return {
        ok: false,
        found: 0,
        counts: {},
        scannedFrames: 0,
        ocrFrames: 0,
        findings: [],
        summary: message,
      };
    } finally {
      window.removeEventListener("briefcast:redact-cancel", onCancelRequest);
      if (findJobRef.current === jobId) findJobRef.current = null;
    }
  };

  const runFindSensitiveRef = useRef(runFindSensitive);
  runFindSensitiveRef.current = runFindSensitive;

  return {
    findStatus,
    setFindStatus,
    findJobRef,
    findHideHistoryRef,
    findHideHistoryState,
    setFindHideHistoryState,
    faceMatching,
    probeOutline,
    runFindAndHide,
    runFindSensitive,
    runFindSensitiveRef,
  };
}
