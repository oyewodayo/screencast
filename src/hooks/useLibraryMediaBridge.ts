// src/hooks/useLibraryMediaBridge.ts
//
// Extracted domain hook from Dashboard.tsx owning media ingestion into the open video timeline:
//   - Adding library files from the sidebar ("insert", "end", "overlay")
//   - Phone-to-timeline file placement & voiceover retakes (via phoneTransfer)
//   - Document-level Ctrl+V paste (timeline clipboard, Explorer files, and pasted screenshots)

import { useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { UseVideoEditStoreResult } from "./useVideoEditStore";
import { clipOutputDuration } from "../utils/clipTiming";
import { getFileCategory } from "../utils/fileCategory";
import {
  onPhoneTimelineFile,
  reportPhonePlacement,
  setPhoneTimeline,
  type IncomingStatus,
} from "../services/phoneTransfer";
import { getPlayheadOutputTime } from "../utils/playheadStore";
import { heldItemsFor, isTimelineMarker } from "../utils/timelineClipboard";

export interface UseLibraryMediaBridgeInput {
  selectedFile: { name: string; sourcePath: string } | null;
  dockerMode: string;
  editStore: UseVideoEditStoreResult;
  totalOutputDuration: number;
  setSelectedImageOverlayId: (id: string | null) => void;
  setSelectedPipOverlayId: (id: string | null) => void;
  setMessage: (msg: string) => void;
  setError: (msg: string) => void;
  handleDirectoryFiles: () => Promise<void> | void;
}

export function useLibraryMediaBridge(input: UseLibraryMediaBridgeInput) {
  const {
    selectedFile,
    dockerMode,
    editStore,
    totalOutputDuration,
    setSelectedImageOverlayId,
    setSelectedPipOverlayId,
    setMessage,
    setError,
    handleDirectoryFiles,
  } = input;

  const [addMenuFor, setAddMenuFor] = useState<string | null>(null);
  const editingVideoRef = useRef(false);
  editingVideoRef.current =
    !!selectedFile && getFileCategory(selectedFile.name) === "video" && dockerMode === "file-tools";

  const addMediaToVideo = async (
    path: string,
    how: "insert" | "end" | "overlay",
    at?: { x: number; y: number; frameAspect: number }
  ) => {
    const category = getFileCategory(path.split(/[\\/]/).pop() ?? path);
    const total = totalOutputDuration;
    const t = Math.max(0, Math.min(getPlayheadOutputTime(), total));
    const fileDuration = async () => {
      const info = await invoke<Record<string, string>>("get_conversion_info", { inputPath: path });
      const d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
      if (!Number.isFinite(d) || d <= 0) throw new Error("Couldn't read how long it is");
      return d;
    };
    try {
      if (category === "audio") {
        const d = await fileDuration();
        editStore.addAudioOverlay(path, d, t, Math.min(total, t + d));
        setMessage("Added on its own audio track at the playhead");
        return;
      }
      if (how !== "overlay") {
        let index = editStore.clips.length;
        if (how === "insert") {
          let end = 0;
          index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
          if (index <= 0) index = editStore.clips.length;
        }
        await editStore.insertClipAt(path, index);
        return;
      }
      const frameAspect = at?.frameAspect ?? 16 / 9;
      const place = (aspect: number) => {
        const width = 0.33;
        const height = Math.min(1, (width * frameAspect) / aspect);
        const cx = at?.x ?? 0.5;
        const cy = at?.y ?? 0.5;
        return {
          x: Math.max(0, Math.min(1 - width, cx - width / 2)),
          y: Math.max(0, Math.min(1 - height, cy - height / 2)),
          width,
          height,
        };
      };
      const start = total > 0 ? Math.max(0, Math.min(t, total - Math.min(5, total))) : 0;
      if (category === "image") {
        const size = await new Promise<{ w: number; h: number }>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
          img.onerror = () => reject(new Error("Couldn't open the picture"));
          img.src = convertFileSrc(path);
        });
        const box = place(size.w / Math.max(1, size.h));
        setSelectedImageOverlayId(
          editStore.addImageOverlay(path, box.x, box.y, box.width, box.height, start, Math.min(total, start + 5))
        );
        return;
      }
      const [w, h] = await invoke<[number, number]>("video_frame_size", { sourcePath: path });
      const d = await fileDuration();
      const box = place(w / Math.max(1, h));
      setSelectedPipOverlayId(
        editStore.addPipOverlay(path, d, box.x, box.y, box.width, box.height, t, Math.min(total, t + d))
      );
    } catch (err) {
      setError(`Couldn't add ${path.split(/[\\/]/).pop()}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Notify connected phones whenever a video is open for editing.
  const phoneTimelineName =
    selectedFile && getFileCategory(selectedFile.name) === "video" && dockerMode === "file-tools"
      ? selectedFile.name
      : null;
  useEffect(() => {
    void setPhoneTimeline(phoneTimelineName);
  }, [phoneTimelineName]);

  const phoneBatchRef = useRef<{ batch: string; index: number; audioAt: number; added: number } | null>(null);
  const voiceTakesRef = useRef(new Map<string, string>());
  const placeFromPhoneRef = useRef<(file: IncomingStatus) => Promise<void>>(async () => {});
  placeFromPhoneRef.current = async (file) => {
    const keep = (why: string) => void reportPhonePlacement(file, false, why);
    if (!editingVideoRef.current || !file.path)
      return keep("No video is open in Briefcast — saved to your library");
    if (file.target === "voiceover") {
      let d = file.duration ?? NaN;
      if (!Number.isFinite(d) || d <= 0) {
        const info = await invoke<Record<string, string>>("get_conversion_info", {
          inputPath: file.path,
        }).catch(() => ({} as Record<string, string>));
        d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
      }
      if (!Number.isFinite(d) || d <= 0)
        return keep("Briefcast couldn't read this take — saved to your library");
      const at = Math.max(0, Math.min(file.at ?? getPlayheadOutputTime(), totalOutputDuration));
      const replaced = file.replaces ? voiceTakesRef.current.get(file.replaces) : undefined;
      if (replaced) {
        editStore.deleteAudioOverlay(replaced);
        voiceTakesRef.current.delete(file.replaces!);
      }
      const end = Math.max(at + 0.1, Math.min(totalOutputDuration, at + d));
      voiceTakesRef.current.set(file.id, editStore.addAudioOverlay(file.path, d, at, end));
      setMessage(`${replaced ? "Retake" : "Voice-over"} from ${file.device_name} placed on its own track`);
      void reportPhonePlacement(file, true);
      return;
    }
    const category = getFileCategory(file.name);
    if (category !== "video" && category !== "image" && category !== "audio") {
      return keep("Not a picture, video or sound — saved to your library");
    }
    const batch = file.batch ?? file.id;
    let cursor = phoneBatchRef.current;
    if (!cursor || cursor.batch !== batch) {
      const t = Math.max(0, Math.min(getPlayheadOutputTime(), totalOutputDuration));
      let end = 0;
      let index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
      if (index <= 0) index = editStore.clips.length;
      cursor = phoneBatchRef.current = { batch, index, audioAt: t, added: 0 };
    }
    try {
      if (category === "audio") {
        const info = await invoke<Record<string, string>>("get_conversion_info", {
          inputPath: file.path,
        });
        const d = parseFloat(info.duration?.match(/[\d.]+/)?.[0] ?? "");
        if (!Number.isFinite(d) || d <= 0)
          return keep("Briefcast couldn't read this sound — saved to your library");
        const total = Math.max(totalOutputDuration, cursor.audioAt + d);
        editStore.addAudioOverlay(file.path, d, cursor.audioAt, Math.min(total, cursor.audioAt + d));
        cursor.audioAt += d;
      } else {
        if (!(await editStore.insertClipAt(file.path, cursor.index))) {
          return keep("Briefcast couldn't open this file — saved to your library");
        }
        cursor.index += 1;
      }
      cursor.added += 1;
      setMessage(
        cursor.added === 1
          ? `Added ${file.name} from ${file.device_name}`
          : `Added ${cursor.added} files from ${file.device_name} to the timeline`
      );
      void reportPhonePlacement(file, true);
    } catch (err) {
      keep(
        `Couldn't add it (${err instanceof Error ? err.message : String(err)}) — saved to your library`
      );
    }
  };

  useEffect(() => {
    let chain = Promise.resolve();
    const stop = onPhoneTimelineFile((file) => {
      chain = chain.then(() => placeFromPhoneRef.current(file)).catch(() => {});
    });
    return () => {
      stop();
      void setPhoneTimeline(null);
    };
  }, []);

  // Document-level Ctrl+V paste into open video timeline.
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  pasteRef.current = (e: ClipboardEvent) => {
    if (!editingVideoRef.current) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    )
      return;
    const data = e.clipboardData;
    const text = data ? data.getData("text/plain") : null;
    const held = heldItemsFor(text);
    const t = Math.max(0, Math.min(getPlayheadOutputTime(), totalOutputDuration));
    if (held) {
      e.preventDefault();
      let end = 0;
      let index = editStore.clips.findIndex((c) => (end += clipOutputDuration(c)) > t + 1e-3) + 1;
      if (index <= 0) index = editStore.clips.length;
      editStore.pasteItems(held, index, t);
      return;
    }
    if (text && isTimelineMarker(text)) return;
    const hasFiles = !!data && (data.files.length > 0 || Array.from(data.types).includes("Files"));
    if (!hasFiles) return;
    e.preventDefault();
    const picture = data
      ? Array.from(data.files).find((f) => f.type.startsWith("image/"))
      : undefined;
    void (async () => {
      const paths = await invoke<string[]>("clipboard_file_paths").catch(() => [] as string[]);
      const usable = paths.filter((p) =>
        ["video", "image", "audio"].includes(getFileCategory(p.split(/[\\/]/).pop() ?? p) ?? "")
      );
      if (usable.length > 0) {
        for (const path of usable) {
          // eslint-disable-next-line no-await-in-loop
          await addMediaToVideo(
            path,
            getFileCategory(path.split(/[\\/]/).pop() ?? path) === "image" ? "overlay" : "insert"
          );
        }
        setMessage(
          usable.length === 1
            ? "Pasted into the video"
            : `Pasted ${usable.length} files into the video`
        );
        return;
      }
      if (picture) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(picture);
        });
        const saved = await invoke<string>("save_pasted_image", {
          dataBase64: dataUrl,
          extension: picture.type.split("/")[1] ?? "png",
        });
        await addMediaToVideo(saved, "overlay");
        void handleDirectoryFiles();
        setMessage("Pasted the picture onto the video (saved in Pasted)");
        return;
      }
      if (paths.length > 0)
        setMessage("Only videos, pictures and sound can be pasted into a video");
    })().catch((err) =>
      setError(`Couldn't paste: ${err instanceof Error ? err.message : String(err)}`)
    );
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  return {
    addMediaToVideo,
    addMenuFor,
    setAddMenuFor,
    editingVideoRef,
    phoneTimelineName,
  };
}
