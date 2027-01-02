// src/editor/studio/ProjectMediaBin.tsx
//
// Pro-NLE "Project Media Bin" inside StudioLeftRail's MEDIA tab.
// Lets creators stage screenshots, logos, cutouts, B-roll clips, and audio tracks in their project
// BEFORE placing them on V1, overlay lanes, or Stage Scenes — with:
//   - Multi-select import + OS Explorer / Briefcast Library drag-and-drop staging
//   - Cached lazy thumbnails (zero redundant Rust IPC on tab switches)
//   - Drag-from-bin directly into Sequence Clips or onto V1 timeline
//   - 1-click "+ V1", "+ Layer", "+ Scene", and local ONNX "Cutout" right inside the bin
//   - Persisted per project (.edits.json / .briefvideo) and exposed in EditorProjectSnapshot / MCP

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  IoAddOutline,
  IoCloseOutline,
  IoCloudUploadOutline,
  IoFilmOutline,
  IoImageOutline,
  IoLayersOutline,
  IoMusicalNotesOutline,
  IoSparklesOutline,
  IoTrashOutline,
} from "react-icons/io5";
import type { ProjectAsset, ProjectAssetKind } from "../../utils/videoEditTypes";
import { useEditor } from "../EditorContext";

// Session-level thumbnail cache so switching Studio Left Rail tabs never re-invokes Rust IPC.
const videoThumbUrlCache = new Map<string, string>();
const videoThumbPending = new Map<string, Promise<string | null>>();

function loadVideoThumbUrl(path: string): Promise<string | null> {
  const cached = videoThumbUrlCache.get(path);
  if (cached) return Promise.resolve(cached);
  const inflight = videoThumbPending.get(path);
  if (inflight) return inflight;

  const p = invoke<string>("get_video_thumbnail", { videoPath: path })
    .then((thumbPath) => {
      if (!thumbPath) return null;
      const url = convertFileSrc(thumbPath);
      videoThumbUrlCache.set(path, url);
      return url;
    })
    .catch(() => null)
    .finally(() => {
      videoThumbPending.delete(path);
    });

  videoThumbPending.set(path, p);
  return p;
}

const AssetThumb: React.FC<{ asset: ProjectAsset }> = React.memo(({ asset }) => {
  const [videoThumb, setVideoThumb] = useState<string | null>(() =>
    asset.kind === "video" ? videoThumbUrlCache.get(asset.path) ?? null : null
  );

  useEffect(() => {
    if (asset.kind !== "video") return;
    if (videoThumbUrlCache.has(asset.path)) {
      setVideoThumb(videoThumbUrlCache.get(asset.path)!);
      return;
    }
    let cancelled = false;
    void loadVideoThumbUrl(asset.path).then((url) => {
      if (!cancelled && url) setVideoThumb(url);
    });
    return () => {
      cancelled = true;
    };
  }, [asset.kind, asset.path]);

  if (asset.kind === "image") {
    const isCutout = Boolean(asset.derivedFrom);
    return (
      <div
        className="w-full h-full flex items-center justify-center overflow-hidden"
        style={
          isCutout
            ? {
                backgroundImage:
                  "linear-gradient(45deg, rgba(255,255,255,0.08) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.08) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(255,255,255,0.08) 75%), linear-gradient(-45deg, transparent 75%, rgba(255,255,255,0.08) 75%)",
                backgroundSize: "12px 12px",
                backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
              }
            : undefined
        }
      >
        <img
          src={convertFileSrc(asset.path)}
          alt={asset.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          className={`w-full h-full pointer-events-none select-none ${
            isCutout ? "object-contain p-1" : "object-cover"
          }`}
        />
      </div>
    );
  }

  if (asset.kind === "video") {
    if (videoThumb) {
      return (
        <img
          src={videoThumb}
          alt={asset.name}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="w-full h-full object-cover pointer-events-none select-none"
        />
      );
    }
    return (
      <div className="w-full h-full flex items-center justify-center bg-neutral-900 text-sky-400/70">
        <IoFilmOutline size={20} />
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-0.5 bg-gradient-to-br from-amber-500/15 to-purple-600/15 text-amber-300">
      <IoMusicalNotesOutline size={18} />
      <span className="text-[8.5px] uppercase tracking-wider text-amber-200/75">Audio</span>
    </div>
  );
});

interface ProjectMediaBinProps {
  searchQuery?: string;
}

export const ProjectMediaBin: React.FC<ProjectMediaBinProps> = React.memo(({ searchQuery = "" }) => {
  const { editStore, commandBus } = useEditor();
  const assets = editStore.projectAssets;

  const [filter, setFilter] = useState<"all" | ProjectAssetKind>("all");
  const [dropActive, setDropActive] = useState(false);
  const [cutoutBusyId, setCutoutBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Pointer drag from Project Bin -> Sequence Clips or V1 timeline.
  const [binDrag, setBinDrag] = useState<{
    asset: ProjectAsset;
    x: number;
    y: number;
  } | null>(null);
  const dragStartRef = useRef<{ asset: ProjectAsset; startX: number; startY: number; active: boolean } | null>(null);

  const flash = (text: string, kind: "ok" | "err" = "ok") => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((cur) => (cur?.text === text ? null : cur));
    }, 3400);
  };

  // Listen for OS Explorer / Briefcast Media Library drops targeting [data-project-bin-drop].
  useEffect(() => {
    const onHover = (e: Event) => {
      const active = Boolean((e as CustomEvent<{ active?: boolean }>).detail?.active);
      setDropActive(active);
    };
    const onDrop = (e: Event) => {
      setDropActive(false);
      const paths = (e as CustomEvent<{ paths?: string[] }>).detail?.paths ?? [];
      if (paths.length === 0) return;
      const added = editStore.addProjectAssets(paths);
      if (added.length > 0) {
        flash(`Staged ${added.length} asset${added.length === 1 ? "" : "s"} in Project Bin.`);
      } else {
        flash("Already in Project Bin (or unsupported file type).", "err");
      }
    };
    window.addEventListener("briefcast:bin-media-hover", onHover);
    window.addEventListener("briefcast:bin-media-drop", onDrop);
    return () => {
      window.removeEventListener("briefcast:bin-media-hover", onHover);
      window.removeEventListener("briefcast:bin-media-drop", onDrop);
    };
  }, [editStore]);

  // Global pointer listeners while dragging an asset card out of the Project Bin.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = dragStartRef.current;
      if (!drag) return;
      if (!drag.active) {
        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 6) return;
        drag.active = true;
      }
      setBinDrag({ asset: drag.asset, x: e.clientX, y: e.clientY });

      const el = document.elementFromPoint(e.clientX, e.clientY);
      const overSeq = Boolean(el?.closest("[data-sequence-clips-drop]"));
      if (overSeq && (drag.asset.kind === "video" || drag.asset.kind === "image")) {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", {
            detail: { clientY: e.clientY, label: drag.asset.name },
          })
        );
      } else {
        window.dispatchEvent(
          new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
        );
      }
    };

    const onUp = (e: PointerEvent) => {
      const drag = dragStartRef.current;
      dragStartRef.current = null;
      if (!drag?.active) return;

      setBinDrag(null);
      window.dispatchEvent(
        new CustomEvent("briefcast:seq-media-hover", { detail: { clientY: null } })
      );

      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (el?.closest("[data-sequence-clips-drop]")) {
        if (drag.asset.kind === "video" || drag.asset.kind === "image") {
          window.dispatchEvent(
            new CustomEvent("briefcast:seq-media-drop", {
              detail: { paths: [drag.asset.path], clientY: e.clientY },
            })
          );
        } else {
          void commandBus.dispatch({ type: "bin.addAsLayer", path: drag.asset.path, kind: "audio" }, "ui");
        }
        return;
      }
      if (el?.closest("[data-timeline-track]")) {
        if (drag.asset.kind === "audio") {
          void commandBus.dispatch({ type: "bin.addAsLayer", path: drag.asset.path, kind: "audio" }, "ui");
        } else {
          void commandBus.dispatch({ type: "clip.insertPath", sourcePath: drag.asset.path }, "ui");
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [commandBus]);

  const handleImportPicker = async () => {
    try {
      const picked = await openFileDialog({
        multiple: true,
        title: "Import project resources (images, videos, audio)",
        filters: [
          {
            name: "Media files",
            extensions: [
              "png",
              "jpg",
              "jpeg",
              "webp",
              "gif",
              "bmp",
              "avif",
              "heic",
              "heif",
              "mp4",
              "mov",
              "webm",
              "mkv",
              "avi",
              "m4v",
              "wmv",
              "flv",
              "mp3",
              "wav",
              "m4a",
              "aac",
              "ogg",
              "flac",
            ],
          },
        ],
      });
      if (!picked) return;
      const list = Array.isArray(picked) ? picked : [picked];
      const added = editStore.addProjectAssets(list);
      if (added.length > 0) {
        flash(`Imported ${added.length} asset${added.length === 1 ? "" : "s"} into Project Bin.`);
      } else {
        flash("Selected files are already in your Project Bin.", "err");
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err), "err");
    }
  };

  const handleCutoutInBin = async (asset: ProjectAsset) => {
    if (cutoutBusyId) return;
    setCutoutBusyId(asset.id);
    try {
      const status = await invoke<{ state: string; downloadMb?: number }>("background_removal_status");
      if (status?.state !== "ready") {
        flash(
          status?.state === "needs-download"
            ? `Enable Background Removal once (~${status.downloadMb ?? 40} MB) from any PiP or Image layer to use 1-click Cutout.`
            : "Local Background Removal isn't supported on this system.",
          "err"
        );
        return;
      }
      const dataUrl = await invoke<string>("remove_image_background", { source: asset.path });
      if (!dataUrl || !dataUrl.startsWith("data:image/png;base64,")) {
        throw new Error("Cutout returned no PNG data");
      }
      const savedPath = await invoke<string>("save_pasted_image", {
        dataBase64: dataUrl,
        extension: "png",
      });
      const stem = asset.name.replace(/\.[^/.]+$/, "");
      editStore.addProjectAssets([
        {
          path: savedPath,
          name: `${stem} (cutout).png`,
          derivedFrom: asset.path,
        },
      ]);
      flash(`Created transparent cutout for "${stem}"!`);
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err), "err");
    } finally {
      setCutoutBusyId(null);
    }
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (filter !== "all" && a.kind !== filter) return false;
      if (normalizedQuery && !a.name.toLowerCase().includes(normalizedQuery)) return false;
      return true;
    });
  }, [assets, filter, normalizedQuery]);

  const counts = useMemo(() => {
    let image = 0;
    let video = 0;
    let audio = 0;
    for (const a of assets) {
      if (a.kind === "image") image++;
      else if (a.kind === "video") video++;
      else audio++;
    }
    return { image, video, audio };
  }, [assets]);

  return (
    <div
      data-project-bin-drop="true"
      className={`rounded-xl border p-2 space-y-2 transition-colors ${
        dropActive
          ? "border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50"
          : "border-white/10 bg-white/[0.025]"
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-300 truncate">
            Project Bin ({assets.length})
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {assets.length > 0 && (
            <button
              type="button"
              title="Clear all staged items from Project Bin (does not delete files on disk)"
              onClick={() => editStore.clearProjectAssets()}
              className="p-1 rounded text-neutral-400 hover:text-red-400 hover:bg-red-500/15 transition-colors"
            >
              <IoTrashOutline size={11} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleImportPicker()}
            className="px-2 py-0.5 rounded-md bg-emerald-600/25 hover:bg-emerald-600/40 border border-emerald-400/35 text-[10px] font-medium text-emerald-100 flex items-center gap-1 transition-colors"
          >
            <IoAddOutline size={12} />
            Import
          </button>
        </div>
      </div>

      {/* Filter pills */}
      {assets.length > 0 && (
        <div className="flex items-center gap-1 text-[9.5px]">
          {(
            [
              ["all", `All (${assets.length})`],
              ["image", `Img (${counts.image})`],
              ["video", `Vid (${counts.video})`],
              ["audio", `Aud (${counts.audio})`],
            ] as const
          )
            .filter(([k]) => k === "all" || counts[k] > 0)
            .map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={`px-1.5 py-0.5 rounded transition-colors ${
                  filter === k
                    ? "bg-white/15 text-white font-medium"
                    : "text-neutral-400 hover:text-neutral-200 hover:bg-white/[0.06]"
                }`}
              >
                {label}
              </button>
            ))}
        </div>
      )}

      {notice && (
        <div
          className={`px-2 py-1 rounded-md text-[10px] leading-snug border ${
            notice.kind === "ok"
              ? "bg-emerald-500/15 border-emerald-400/30 text-emerald-200"
              : "bg-amber-500/15 border-amber-400/30 text-amber-200"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Empty drop prompt or 2-column visual asset grid */}
      {assets.length === 0 ? (
        <button
          type="button"
          onClick={() => void handleImportPicker()}
          className="w-full py-3.5 px-2 rounded-lg border border-dashed border-white/15 hover:border-emerald-400/50 bg-black/20 hover:bg-emerald-500/5 text-center transition-colors flex flex-col items-center gap-1"
        >
          <IoCloudUploadOutline size={18} className="text-neutral-400" />
          <span className="text-[10.5px] font-medium text-neutral-300">
            Drop screenshots, logos, videos or audio
          </span>
          <span className="text-[9.5px] text-neutral-500">
            Stage assets here before placing on V1 or in Scenes
          </span>
        </button>
      ) : filteredAssets.length === 0 ? (
        <div className="py-3 text-center text-[10px] text-neutral-500">
          No staged assets match this filter.
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-0.5">
          {filteredAssets.map((asset) => {
            const isCutout = Boolean(asset.derivedFrom);
            const isBusy = cutoutBusyId === asset.id;
            return (
              <div
                key={asset.id}
                onPointerDown={(e) => {
                  if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
                  dragStartRef.current = {
                    asset,
                    startX: e.clientX,
                    startY: e.clientY,
                    active: false,
                  };
                }}
                title={`${asset.name} — drag to Sequence Clips / Timeline or hover for quick actions`}
                className="group relative rounded-lg overflow-hidden border border-white/10 hover:border-white/30 bg-neutral-950/90 cursor-grab active:cursor-grabbing select-none"
              >
                {/* Thumbnail preview */}
                <div className="aspect-video w-full relative overflow-hidden bg-black/40">
                  <AssetThumb asset={asset} />

                  {/* Kind badge */}
                  <span
                    className={`absolute top-1 left-1 px-1 py-0.2 rounded text-[8px] font-bold uppercase tracking-wider backdrop-blur-sm ${
                      isCutout
                        ? "bg-fuchsia-500/80 text-white"
                        : asset.kind === "image"
                          ? "bg-emerald-500/75 text-neutral-950"
                          : asset.kind === "video"
                            ? "bg-sky-500/80 text-neutral-950"
                            : "bg-amber-500/80 text-neutral-950"
                    }`}
                  >
                    {isCutout ? "Cutout" : asset.kind === "image" ? "IMG" : asset.kind === "video" ? "VID" : "AUD"}
                  </span>

                  {/* Remove from bin */}
                  <button
                    type="button"
                    title="Remove from Project Bin"
                    onClick={(e) => {
                      e.stopPropagation();
                      editStore.removeProjectAsset(asset.id);
                    }}
                    className="absolute top-1 right-1 p-0.5 rounded bg-black/70 hover:bg-red-600 text-white/80 hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                  >
                    <IoCloseOutline size={11} />
                  </button>

                  {/* Hover Quick-Actions overlay */}
                  <div className="absolute inset-x-0 bottom-0 p-1 bg-gradient-to-t from-black/95 via-black/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex flex-wrap gap-1 justify-center">
                    {asset.kind !== "audio" && (
                      <button
                        type="button"
                        title="Insert onto V1 timeline"
                        onClick={(e) => {
                          e.stopPropagation();
                          void commandBus.dispatch(
                            { type: "clip.insertPath", sourcePath: asset.path },
                            "ui"
                          );
                        }}
                        className="px-1.5 py-0.5 rounded bg-blue-600/90 hover:bg-blue-500 text-[9px] font-semibold text-white"
                      >
                        +V1
                      </button>
                    )}
                    <button
                      type="button"
                      title={
                        asset.kind === "image"
                          ? "Add as Image Overlay at playhead"
                          : asset.kind === "video"
                            ? "Add as PiP / B-Roll layer at playhead"
                            : "Add to Audio track at playhead"
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        void commandBus.dispatch(
                          { type: "bin.addAsLayer", path: asset.path, kind: asset.kind },
                          "ui"
                        );
                      }}
                      className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-[9px] font-medium text-white"
                    >
                      +Layer
                    </button>
                    {asset.kind === "image" && (
                      <button
                        type="button"
                        title="Drop straight into selected Stage Scene (or create a new Scene)"
                        onClick={(e) => {
                          e.stopPropagation();
                          void commandBus.dispatch(
                            { type: "bin.addToScene", path: asset.path, isCutout },
                            "ui"
                          );
                        }}
                        className="px-1.5 py-0.5 rounded bg-emerald-500/90 hover:bg-emerald-400 text-[9px] font-semibold text-neutral-950 flex items-center gap-0.5"
                      >
                        <IoLayersOutline size={9} />
                        Scene
                      </button>
                    )}
                    {asset.kind === "image" && !isCutout && (
                      <button
                        type="button"
                        disabled={cutoutBusyId !== null}
                        title="1-click local subject cutout (saves transparent PNG right into Project Bin)"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCutoutInBin(asset);
                        }}
                        className="px-1.5 py-0.5 rounded bg-fuchsia-600/90 hover:bg-fuchsia-500 disabled:opacity-50 text-[9px] font-semibold text-white flex items-center gap-0.5"
                      >
                        <IoSparklesOutline size={9} />
                        {isBusy ? "…" : "Cutout"}
                      </button>
                    )}
                  </div>
                </div>

                {/* Filename footer */}
                <div className="px-1.5 py-1 flex items-center gap-1 bg-neutral-950/95">
                  {asset.kind === "image" ? (
                    <IoImageOutline size={10} className="text-neutral-500 shrink-0" />
                  ) : asset.kind === "video" ? (
                    <IoFilmOutline size={10} className="text-neutral-500 shrink-0" />
                  ) : (
                    <IoMusicalNotesOutline size={10} className="text-neutral-500 shrink-0" />
                  )}
                  <span className="text-[9.5px] text-neutral-300 truncate">{asset.name}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Floating drag ghost when dragging from Project Bin to Sequence Clips / Timeline */}
      {binDrag &&
        createPortal(
          <div
            style={{
              position: "fixed",
              left: binDrag.x + 12,
              top: binDrag.y + 12,
              zIndex: 99999,
              pointerEvents: "none",
            }}
            className="px-2.5 py-1 rounded-lg bg-neutral-900/95 border border-emerald-400/60 shadow-2xl text-[11px] font-medium text-emerald-100 flex items-center gap-1.5 max-w-[200px]"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            <span className="truncate">{binDrag.asset.name}</span>
          </div>,
          document.body
        )}
    </div>
  );
});

export default ProjectMediaBin;
