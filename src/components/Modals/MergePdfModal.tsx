// src/components/Modals/MergePdfModal.tsx
//
// Interactive PDF Merger modal:
// - Pre-populated with selected library PDFs (supports adding external PDFs from disk,
//   picking more PDFs from the Briefcast library, or dragging PDF files directly onto the modal).
// - Smooth drag-and-drop reordering, keyboard/button up/down nudging, quick A-Z / Reverse sort,
//   live cover thumbnails & page counts, optional per-document page ranges (e.g. "1-3, 5"),
//   per-document 90-degree rotation, and zero-overhead raw binary saving via `save_merged_pdf_raw`.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openFileDialog, save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import { getDocument } from "pdfjs-dist";
import {
  IoAddOutline,
  IoArrowDownOutline,
  IoArrowUpOutline,
  IoCheckmarkCircle,
  IoClose,
  IoCopyOutline,
  IoDocumentTextOutline,
  IoFolderOpenOutline,
  IoLayersOutline,
  IoLibraryOutline,
  IoRefreshOutline,
  IoReorderThreeOutline,
  IoSearchOutline,
  IoSwapVerticalOutline,
  IoTrashOutline,
} from "react-icons/io5";
import {
  mergePdfSources,
  parsePageRange,
  reorderMergeItems,
  suggestMergedPdfName,
  type PdfMergeLayoutMode,
  type PdfMergeProgress,
  type PdfPageRotation,
} from "../../handlers/pdfMergeHandlers";
import { ensureWorkerConfigured } from "../../hooks/usePdfDocument";
import { thumbnailLimiter } from "../../utils/concurrencyLimiter";
import { formatFileSize } from "../../utils/Formater";
import { getCachedPdfThumbnail, setCachedPdfThumbnail } from "../../utils/pdfThumbnailCache";

export interface MergePdfInputFile {
  name: string;
  path: string;
  size?: number;
  external?: boolean;
}

interface MergePdfItem {
  uid: string;
  name: string;
  path: string;
  size?: number;
  external: boolean;
  pageRange: string;
  rotation: PdfPageRotation;
  pageCount: number | null;
  thumbnail: string | null;
  metaError?: string;
}

export interface MergePdfModalProps {
  initialFiles: MergePdfInputFile[];
  /** All PDFs currently in the Briefcast library (for "+ Add from Library"). */
  libraryPdfs: MergePdfInputFile[];
  /** Default directory where the merged PDF is saved (usually the active PDF folder). */
  defaultTargetDir: string;
  /** Called after the merged PDF has been written to disk. */
  onMerged: (outputPath: string, outputName: string, openImmediately: boolean) => void;
  onClose: () => void;
}

const THUMB_WIDTH = 128;

const MERGE_LAYOUT_OPTIONS: Array<{
  id: PdfMergeLayoutMode;
  label: string;
  hint: string;
}> = [
  {
    id: "separate",
    label: "Separate Pages",
    hint: "Standard multi-page PDF keeping each page's original size",
  },
  {
    id: "uniform-portrait",
    label: "Uniform Portrait",
    hint: "Fits mixed portrait & landscape pages cleanly onto matching A4 portrait pages",
  },
  {
    id: "stitch-vertical",
    label: "Vertical Sheet",
    hint: "Stacks all pages top-to-bottom onto one continuous vertical sheet",
  },
  {
    id: "stitch-horizontal",
    label: "Side-by-Side",
    hint: "Places all pages left-to-right onto one continuous horizontal sheet",
  },
];

function leafName(filePath: string): string {
  return filePath.split(/[\\/]/).pop()?.trim() || "document.pdf";
}

function parentDirectory(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : "";
}

async function readPdfBytesFromDisk(filePath: string): Promise<Uint8Array> {
  const buf = await invoke<ArrayBuffer>("read_file_bytes", { path: filePath });
  return new Uint8Array(buf);
}

async function inspectPdfMetaAndThumb(
  filePath: string
): Promise<{ pageCount: number; thumbnail: string | null; byteLength: number }> {
  ensureWorkerConfigured();
  const bytes = await readPdfBytesFromDisk(filePath);
  const byteLength = bytes.byteLength;
  const cachedThumb = getCachedPdfThumbnail(filePath);
  // Copy bytes for pdf.js since the worker transfers the underlying ArrayBuffer.
  const loadingTask = getDocument({ data: bytes.slice() });
  try {
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    if (cachedThumb) {
      return { pageCount, thumbnail: cachedThumb, byteLength };
    }
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = THUMB_WIDTH / Math.max(1, base.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
        setCachedPdfThumbnail(filePath, dataUrl);
        return { pageCount, thumbnail: dataUrl, byteLength };
      }
    } catch {
      // Page count still succeeded even if thumbnail rendering failed.
    }
    return { pageCount, thumbnail: null, byteLength };
  } finally {
    await loadingTask.destroy();
  }
}

function makeUid(): string {
  return `mpdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toMergeItem(file: MergePdfInputFile, externalDefault = false): MergePdfItem {
  return {
    uid: makeUid(),
    name: file.name || leafName(file.path),
    path: file.path,
    size: file.size,
    external: file.external ?? externalDefault,
    pageRange: "",
    rotation: 0,
    pageCount: null,
    thumbnail: getCachedPdfThumbnail(file.path) ?? null,
  };
}

export const MergePdfModal: React.FC<MergePdfModalProps> = ({
  initialFiles,
  libraryPdfs,
  defaultTargetDir,
  onMerged,
  onClose,
}) => {
  const [items, setItems] = useState<MergePdfItem[]>(() =>
    initialFiles.map((f) => toMergeItem(f, Boolean(f.external)))
  );
  const [outputName, setOutputName] = useState<string>(() =>
    suggestMergedPdfName(initialFiles.map((f) => f.name))
  );
  const [nameEditedManually, setNameEditedManually] = useState(false);
  const [customOutputPath, setCustomOutputPath] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<PdfMergeLayoutMode>("separate");
  const [openAfterMerge, setOpenAfterMerge] = useState(true);
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [externalDropHover, setExternalDropHover] = useState(false);
  const [isMerging, setIsMerging] = useState(false);
  const [progress, setProgress] = useState<PdfMergeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneBanner, setDoneBanner] = useState<{ path: string; name: string; pages: number } | null>(
    null
  );

  const inspectedPathsRef = useRef<Set<string>>(new Set());
  const libraryPickerRef = useRef<HTMLDivElement | null>(null);

  // Auto-update suggested filename as user adds/reorders PDFs until they manually type one.
  useEffect(() => {
    if (nameEditedManually) return;
    setOutputName(suggestMergedPdfName(items.map((it) => it.name)));
  }, [items, nameEditedManually]);

  // Close on Escape (when not actively merging).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isMerging) {
        if (showLibraryPicker) setShowLibraryPicker(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isMerging, showLibraryPicker, onClose]);

  // Close library picker on outside click.
  useEffect(() => {
    if (!showLibraryPicker) return;
    const onDown = (e: MouseEvent) => {
      if (libraryPickerRef.current && !libraryPickerRef.current.contains(e.target as Node)) {
        setShowLibraryPicker(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showLibraryPicker]);

  // Lazily inspect page count + cover thumbnail for every added PDF through `thumbnailLimiter`.
  useEffect(() => {
    let alive = true;
    for (const item of items) {
      if (item.pageCount !== null || item.metaError) continue;
      if (inspectedPathsRef.current.has(item.path)) continue;
      inspectedPathsRef.current.add(item.path);
      const targetPath = item.path;
      void thumbnailLimiter(() => inspectPdfMetaAndThumb(targetPath))
        .then((meta) => {
          if (!alive) return;
          setItems((prev) =>
            prev.map((p) =>
              p.path === targetPath
                ? {
                    ...p,
                    pageCount: meta.pageCount,
                    thumbnail: meta.thumbnail ?? p.thumbnail,
                    size: p.size ?? meta.byteLength,
                    metaError: undefined,
                  }
                : p
            )
          );
        })
        .catch((err) => {
          if (!alive) return;
          const msg = err instanceof Error ? err.message : "Could not read PDF";
          setItems((prev) =>
            prev.map((p) => (p.path === targetPath ? { ...p, metaError: msg } : p))
          );
        });
    }
    return () => {
      alive = false;
    };
  }, [items]);

  const appendPaths = useCallback((paths: string[], external: boolean) => {
    const pdfPaths = paths.filter((p) => /\.pdf$/i.test(p.trim()));
    if (pdfPaths.length === 0) return;
    setError(null);
    setDoneBanner(null);
    setItems((prev) => [
      ...prev,
      ...pdfPaths.map((p) => toMergeItem({ name: leafName(p), path: p, external }, external)),
    ]);
  }, []);

  // Support dropping external PDF files from Explorer/Finder straight onto the modal.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          if (event.payload.type === "enter") {
            const hasPdf = event.payload.paths.some((p: string) => /\.pdf$/i.test(p));
            setExternalDropHover(hasPdf);
          } else if (event.payload.type === "over") {
            // Keep current hover state while dragging over the modal.
          } else if (event.payload.type === "drop") {
            setExternalDropHover(false);
            appendPaths(event.payload.paths, true);
          } else {
            setExternalDropHover(false);
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, [appendPaths]);

  const handleAddExternalFiles = async () => {
    try {
      const selected = await openFileDialog({
        title: "Add PDF files to merge",
        multiple: true,
        filters: [{ name: "PDF Documents", extensions: ["pdf"] }],
      });
      if (!selected) return;
      const list = Array.isArray(selected) ? selected : [selected];
      appendPaths(list, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddFromLibrary = (file: MergePdfInputFile) => {
    setError(null);
    setDoneBanner(null);
    setItems((prev) => [...prev, toMergeItem(file, false)]);
  };

  const handleChooseCustomLocation = async () => {
    try {
      const defaultName = outputName.trim().toLowerCase().endsWith(".pdf")
        ? outputName.trim()
        : `${outputName.trim() || "Merged PDF"}.pdf`;
      const chosen = await saveFileDialog({
        title: "Choose destination for merged PDF",
        defaultPath: defaultTargetDir ? `${defaultTargetDir}/${defaultName}` : defaultName,
        filters: [{ name: "PDF Document", extensions: ["pdf"] }],
      });
      if (chosen && typeof chosen === "string") {
        setCustomOutputPath(chosen);
        setOutputName(leafName(chosen));
        setNameEditedManually(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMoveItem = (fromIndex: number, toIndex: number) => {
    setItems((prev) => reorderMergeItems(prev, fromIndex, toIndex));
  };

  const handleRotateItem = (uid: string) => {
    setItems((prev) =>
      prev.map((it) =>
        it.uid === uid
          ? { ...it, rotation: (((it.rotation + 90) % 360) as PdfPageRotation) }
          : it
      )
    );
  };

  const handleDuplicateItem = (index: number) => {
    setItems((prev) => {
      const src = prev[index];
      if (!src) return prev;
      const copy: MergePdfItem = { ...src, uid: makeUid() };
      const next = [...prev];
      next.splice(index + 1, 0, copy);
      return next;
    });
  };

  const handleRemoveItem = (uid: string) => {
    setItems((prev) => prev.filter((it) => it.uid !== uid));
  };

  const handleSortByName = (dir: "asc" | "desc") => {
    setItems((prev) =>
      [...prev].sort((a, b) =>
        dir === "asc"
          ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
          : b.name.localeCompare(a.name, undefined, { numeric: true, sensitivity: "base" })
      )
    );
  };

  const handleReverseOrder = () => {
    setItems((prev) => [...prev].reverse());
  };

  // Live validation + included-page summary per row.
  const rowValidation = useMemo(() => {
    let totalSelectedPages = 0;
    let allKnown = true;
    let hasError = false;
    const byUid = new Map<string, { selectedCount: number | null; error: string | null }>();

    for (const item of items) {
      if (item.metaError) {
        hasError = true;
        allKnown = false;
        byUid.set(item.uid, { selectedCount: null, error: item.metaError });
        continue;
      }
      if (item.pageCount === null) {
        allKnown = false;
        byUid.set(item.uid, { selectedCount: null, error: null });
        continue;
      }
      const parsed = parsePageRange(item.pageRange, item.pageCount);
      if (parsed.error) {
        hasError = true;
        byUid.set(item.uid, { selectedCount: 0, error: parsed.error });
      } else {
        totalSelectedPages += parsed.indices.length;
        byUid.set(item.uid, { selectedCount: parsed.indices.length, error: null });
      }
    }
    return { byUid, totalSelectedPages, allKnown, hasError };
  }, [items]);

  const hasSingleDocTransform =
    items.length === 1 &&
    (items[0].pageRange.trim() !== "" || items[0].rotation !== 0 || layoutMode !== "separate");
  const canMerge =
    !isMerging &&
    !rowValidation.hasError &&
    (items.length >= 2 || hasSingleDocTransform);

  const filteredLibraryPdfs = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return libraryPdfs.filter((f) => !q || f.name.toLowerCase().includes(q));
  }, [libraryPdfs, libraryQuery]);

  const resolveSaveDir = (): string => {
    if (defaultTargetDir) return defaultTargetDir;
    const firstLibrary = items.find((it) => !it.external) ?? items[0];
    return firstLibrary ? parentDirectory(firstLibrary.path) : "";
  };

  const handleMerge = async () => {
    if (!canMerge) return;
    setIsMerging(true);
    setError(null);
    setDoneBanner(null);
    setProgress({
      completedDocs: 0,
      totalDocs: items.length,
      currentDocName: items[0]?.name ?? "",
      totalPagesAdded: 0,
    });

    try {
      const merged = await mergePdfSources(
        items.map((it) => ({
          name: it.name,
          loadBytes: () => readPdfBytesFromDisk(it.path),
          pageRange: it.pageRange,
          rotation: it.rotation,
        })),
        {
          title: outputName,
          layout: layoutMode,
          onProgress: (p) => setProgress(p),
        }
      );

      const headers: Record<string, string> = {};
      if (customOutputPath) {
        headers["x-output-path"] = encodeURIComponent(customOutputPath);
      } else {
        const dir = resolveSaveDir();
        if (!dir) {
          throw new Error("Could not determine destination folder. Click 'Save As…' to pick one.");
        }
        headers["x-target-dir"] = encodeURIComponent(dir);
        headers["x-file-name"] = encodeURIComponent(outputName.trim() || "Merged PDF.pdf");
      }

      const savedPath = await invoke<string>("save_merged_pdf_raw", merged.bytes, { headers });
      const savedName = leafName(savedPath);
      setDoneBanner({ path: savedPath, name: savedName, pages: merged.totalPages });
      onMerged(savedPath, savedName, openAfterMerge);
      if (openAfterMerge) {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsMerging(false);
      setProgress(null);
    }
  };

  const modalContent = (
    <div
      data-modal-overlay="true"
      className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isMerging) onClose();
      }}
    >
      <div
        className={`relative w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 shadow-2xl ring-1 transition-all ${
          externalDropHover
            ? "ring-2 ring-blue-500 scale-[1.005]"
            : "ring-black/10 dark:ring-white/10"
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-gray-200 dark:border-neutral-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <IoLayersOutline size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold leading-tight">Merge PDFs</h2>
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 truncate">
                Lossless vector merge — drag cards to arrange order, add external PDFs, or pick page ranges
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 tabular-nums">
              {items.length} {items.length === 1 ? "file" : "files"}
              {rowValidation.allKnown && items.length > 0
                ? ` · ${rowValidation.totalSelectedPages} ${
                    rowValidation.totalSelectedPages === 1 ? "page" : "pages"
                  }`
                : ""}
            </span>
            <button
              type="button"
              disabled={isMerging}
              onClick={onClose}
              title="Close (Esc)"
              className="p-1.5 rounded-full text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors"
            >
              <IoClose size={18} />
            </button>
          </div>
        </div>

        {/* Add & Arrange Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 bg-neutral-50/80 dark:bg-neutral-950/60 border-b border-gray-200 dark:border-neutral-800 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isMerging}
              onClick={() => void handleAddExternalFiles()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium shadow-sm transition-colors"
            >
              <IoAddOutline size={15} />
              Add from Computer…
            </button>

            <div ref={libraryPickerRef} className="relative">
              <button
                type="button"
                disabled={isMerging || libraryPdfs.length === 0}
                onClick={() => setShowLibraryPicker((v) => !v)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 border border-gray-200 dark:border-neutral-700 disabled:opacity-40 text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-colors"
              >
                <IoLibraryOutline size={14} />
                Add from Library
              </button>

              {showLibraryPicker && (
                <div className="absolute left-0 top-full mt-1.5 z-50 w-72 rounded-xl bg-white dark:bg-neutral-900 border border-gray-200 dark:border-neutral-700 shadow-xl overflow-hidden flex flex-col">
                  <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-gray-100 dark:border-neutral-800">
                    <IoSearchOutline size={13} className="text-neutral-400 shrink-0" />
                    <input
                      type="text"
                      autoFocus
                      value={libraryQuery}
                      onChange={(e) => setLibraryQuery(e.target.value)}
                      placeholder="Search Briefcast PDFs…"
                      className="flex-1 min-w-0 bg-transparent text-xs outline-none text-neutral-800 dark:text-neutral-100 placeholder:text-neutral-400"
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto p-1">
                    {filteredLibraryPdfs.length === 0 ? (
                      <div className="px-3 py-4 text-center text-xs text-neutral-400">
                        No matching PDFs in library
                      </div>
                    ) : (
                      filteredLibraryPdfs.map((pdf) => {
                        const alreadyCount = items.filter((i) => i.path === pdf.path).length;
                        return (
                          <button
                            key={pdf.path}
                            type="button"
                            onClick={() => handleAddFromLibrary(pdf)}
                            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-blue-50 dark:hover:bg-blue-500/15 transition-colors"
                          >
                            <IoDocumentTextOutline
                              size={14}
                              className="text-red-500 dark:text-red-400 shrink-0"
                            />
                            <span className="flex-1 min-w-0 text-xs truncate text-neutral-800 dark:text-neutral-200">
                              {pdf.name}
                            </span>
                            {alreadyCount > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-600 dark:text-blue-300 text-[10px] font-medium shrink-0">
                                ×{alreadyCount}
                              </span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isMerging || items.length < 2}
              onClick={() => handleSortByName("asc")}
              title="Sort A → Z"
              className="px-2 py-1 rounded-md text-[11px] font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors"
            >
              A→Z
            </button>
            <button
              type="button"
              disabled={isMerging || items.length < 2}
              onClick={() => handleSortByName("desc")}
              title="Sort Z → A"
              className="px-2 py-1 rounded-md text-[11px] font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors"
            >
              Z→A
            </button>
            <button
              type="button"
              disabled={isMerging || items.length < 2}
              onClick={handleReverseOrder}
              title="Reverse order"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 disabled:opacity-40 transition-colors"
            >
              <IoSwapVerticalOutline size={12} />
              Reverse
            </button>
          </div>
        </div>

        {/* Ordered PDF Stack List */}
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-2">
          {externalDropHover && (
            <div className="rounded-xl border-2 border-dashed border-blue-500 bg-blue-500/10 py-3 text-center text-xs font-medium text-blue-600 dark:text-blue-300">
              Drop PDF files here to append them to the merge queue
            </div>
          )}

          {items.length === 0 ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-center border-2 border-dashed border-gray-200 dark:border-neutral-800 rounded-xl">
              <IoLayersOutline size={28} className="text-neutral-400" />
              <p className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                No PDFs in the merge queue yet
              </p>
              <p className="text-[11px] text-neutral-400">
                Click &ldquo;Add from Computer…&rdquo;, pick from Library, or drag &amp; drop PDF files here
              </p>
            </div>
          ) : (
            items.map((item, index) => {
              const info = rowValidation.byUid.get(item.uid);
              const isDragging = dragIndex === index;
              const isDropTarget = dragOverIndex === index && dragIndex !== null && dragIndex !== index;

              return (
                <div
                  key={item.uid}
                  draggable={!isMerging}
                  onDragStart={(e) => {
                    setDragIndex(index);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(index));
                  }}
                  onDragOver={(e) => {
                    if (dragIndex === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverIndex !== index) setDragOverIndex(index);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragIndex !== null && dragIndex !== index) {
                      handleMoveItem(dragIndex, index);
                    }
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  className={`group flex items-center gap-3 p-2.5 rounded-xl border transition-all ${
                    isDragging
                      ? "opacity-45 border-blue-400 bg-blue-50/40 dark:bg-blue-500/10"
                      : isDropTarget
                      ? "border-blue-500 bg-blue-50/70 dark:bg-blue-500/15 ring-2 ring-blue-500/30"
                      : info?.error
                      ? "border-red-300 dark:border-red-500/50 bg-red-50/40 dark:bg-red-500/5"
                      : "border-gray-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:border-gray-300 dark:hover:border-neutral-700"
                  }`}
                >
                  {/* Drag Handle + Position Number */}
                  <div className="flex items-center gap-1.5 shrink-0 cursor-grab active:cursor-grabbing text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200">
                    <IoReorderThreeOutline size={18} />
                    <span className="w-5 h-5 rounded-full bg-neutral-100 dark:bg-neutral-800 text-[11px] font-semibold text-neutral-600 dark:text-neutral-300 flex items-center justify-center tabular-nums">
                      {index + 1}
                    </span>
                  </div>

                  {/* Cover Thumbnail */}
                  <div className="w-10 h-13 rounded-md overflow-hidden bg-neutral-100 dark:bg-neutral-800 border border-gray-200 dark:border-neutral-700 flex items-center justify-center shrink-0">
                    {item.thumbnail ? (
                      <img
                        src={item.thumbnail}
                        alt=""
                        draggable={false}
                        style={
                          item.rotation !== 0
                            ? { transform: `rotate(${item.rotation}deg)` }
                            : undefined
                        }
                        className="w-full h-full object-contain transition-transform"
                      />
                    ) : (
                      <IoDocumentTextOutline size={18} className="text-red-500/70" />
                    )}
                  </div>

                  {/* File Metadata & Inline Page Range */}
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-xs font-semibold truncate text-neutral-800 dark:text-neutral-100"
                        title={item.path}
                      >
                        {item.name}
                      </span>
                      {item.external && (
                        <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wide bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                          External
                        </span>
                      )}
                      {item.rotation !== 0 && (
                        <span className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0 tabular-nums">
                          {item.rotation}°
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                      <span className="tabular-nums">
                        {item.pageCount !== null
                          ? `${item.pageCount} ${item.pageCount === 1 ? "pg" : "pgs"}`
                          : item.metaError
                          ? "Unreadable"
                          : "Reading…"}
                      </span>
                      {item.size !== undefined && item.size > 0 && (
                        <span className="tabular-nums">{formatFileSize(item.size)}</span>
                      )}
                      <label className="inline-flex items-center gap-1 text-[10.5px]">
                        <span className="text-neutral-400">Pages:</span>
                        <input
                          type="text"
                          disabled={isMerging}
                          value={item.pageRange}
                          onChange={(e) => {
                            const val = e.target.value;
                            setItems((prev) =>
                              prev.map((p) => (p.uid === item.uid ? { ...p, pageRange: val } : p))
                            );
                          }}
                          placeholder="All (e.g. 1-3, 5)"
                          className={`w-28 px-1.5 py-0.5 rounded border text-[11px] bg-neutral-50 dark:bg-neutral-950 outline-none transition-colors ${
                            info?.error
                              ? "border-red-400 text-red-600 dark:text-red-300"
                              : "border-gray-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-100 focus:border-blue-500"
                          }`}
                        />
                        {item.pageRange.trim() && info && !info.error && info.selectedCount !== null && (
                          <span className="text-[10px] text-blue-600 dark:text-blue-400 font-medium tabular-nums">
                            ({info.selectedCount})
                          </span>
                        )}
                      </label>
                    </div>

                    {info?.error && (
                      <p className="text-[10.5px] text-red-600 dark:text-red-400">{info.error}</p>
                    )}
                  </div>

                  {/* Row Actions */}
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={isMerging || index === 0}
                      onClick={() => handleMoveItem(index, index - 1)}
                      title="Move up"
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-25 transition-colors"
                    >
                      <IoArrowUpOutline size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={isMerging || index === items.length - 1}
                      onClick={() => handleMoveItem(index, index + 1)}
                      title="Move down"
                      className="p-1.5 rounded-md text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-25 transition-colors"
                    >
                      <IoArrowDownOutline size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={isMerging}
                      onClick={() => handleRotateItem(item.uid)}
                      title="Rotate pages 90° clockwise"
                      className="p-1.5 rounded-md text-neutral-400 hover:text-amber-600 dark:hover:text-amber-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-30 transition-colors"
                    >
                      <IoRefreshOutline size={14} />
                    </button>
                    <button
                      type="button"
                      disabled={isMerging}
                      onClick={() => handleDuplicateItem(index)}
                      title="Duplicate entry in merge order"
                      className="p-1.5 rounded-md text-neutral-400 hover:text-blue-600 dark:hover:text-blue-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 disabled:opacity-30 transition-colors"
                    >
                      <IoCopyOutline size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={isMerging}
                      onClick={() => handleRemoveItem(item.uid)}
                      title="Remove from merge"
                      className="p-1.5 rounded-md text-neutral-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 disabled:opacity-30 transition-colors"
                    >
                      <IoTrashOutline size={14} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Status / Error / Progress */}
        {(error || doneBanner || progress) && (
          <div className="px-5 py-2 border-t border-gray-200 dark:border-neutral-800 shrink-0">
            {error && (
              <div className="text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/30 rounded-lg px-3 py-2">
                {error}
              </div>
            )}
            {doneBanner && !error && (
              <div className="flex items-center justify-between gap-2 text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 rounded-lg px-3 py-2">
                <span className="flex items-center gap-1.5 truncate">
                  <IoCheckmarkCircle size={15} className="shrink-0" />
                  Saved &ldquo;{doneBanner.name}&rdquo; ({doneBanner.pages} pages)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onMerged(doneBanner.path, doneBanner.name, true);
                    onClose();
                  }}
                  className="shrink-0 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium"
                >
                  Open PDF
                </button>
              </div>
            )}
            {progress && (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                  <span className="truncate">
                    Merging ({progress.completedDocs}/{progress.totalDocs}): {progress.currentDocName}
                  </span>
                  <span className="tabular-nums shrink-0">{progress.totalPagesAdded} pgs</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{
                      width: `${Math.round(
                        ((progress.completedDocs + 0.25) / Math.max(1, progress.totalDocs)) * 100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Output Name, Layout Mode, Destination & Primary Merge Action */}
        <div className="px-5 py-3.5 border-t border-gray-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/60 rounded-b-2xl flex flex-col gap-2.5 shrink-0">
          {/* Smart Page Layout Selector */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                Page Layout
              </span>
              <span className="text-[10.5px] text-neutral-400 truncate">
                {MERGE_LAYOUT_OPTIONS.find((o) => o.id === layoutMode)?.hint}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {MERGE_LAYOUT_OPTIONS.map((opt) => {
                const active = layoutMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isMerging}
                    title={opt.hint}
                    onClick={() => setLayoutMode(opt.id)}
                    className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                      active
                        ? "bg-blue-500/15 border-blue-500/60 text-blue-700 dark:text-blue-300"
                        : "bg-white dark:bg-neutral-900 border-gray-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800"
                    }`}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 16 16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="shrink-0 opacity-85"
                    >
                      {opt.id === "separate" && (
                        <>
                          <rect x="3" y="1.8" width="10" height="5.2" rx="1" />
                          <rect x="3" y="9" width="10" height="5.2" rx="1" />
                        </>
                      )}
                      {opt.id === "uniform-portrait" && (
                        <>
                          <rect x="4" y="1.5" width="8" height="13" rx="1" />
                          <line x1="6" y1="5" x2="10" y2="5" />
                          <line x1="6" y1="8" x2="10" y2="8" />
                          <line x1="6" y1="11" x2="8.5" y2="11" />
                        </>
                      )}
                      {opt.id === "stitch-vertical" && (
                        <>
                          <rect x="4" y="1.5" width="8" height="13" rx="1" />
                          <line x1="4" y1="8" x2="12" y2="8" strokeDasharray="1.8 1.5" />
                        </>
                      )}
                      {opt.id === "stitch-horizontal" && (
                        <>
                          <rect x="1.5" y="4" width="13" height="8" rx="1" />
                          <line x1="8" y1="4" x2="8" y2="12" strokeDasharray="1.8 1.5" />
                        </>
                      )}
                    </svg>
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex-1 min-w-[200px] flex items-center gap-2">
              <span className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400 shrink-0">
                Output
              </span>
              <input
                type="text"
                disabled={isMerging}
                value={outputName}
                onChange={(e) => {
                  setOutputName(e.target.value);
                  setNameEditedManually(true);
                  setCustomOutputPath(null);
                }}
                placeholder="Merged PDF.pdf"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-xs text-neutral-800 dark:text-neutral-100 outline-none focus:border-blue-500"
              />
            </label>
            <button
              type="button"
              disabled={isMerging}
              onClick={() => void handleChooseCustomLocation()}
              title={
                customOutputPath
                  ? `Saving to: ${customOutputPath}`
                  : "Choose a custom folder / Save As path"
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 hover:bg-neutral-100 dark:hover:bg-neutral-700 text-xs font-medium text-neutral-700 dark:text-neutral-200 transition-colors"
            >
              <IoFolderOpenOutline size={14} />
              {customOutputPath ? "Custom Folder" : "Save As…"}
            </button>
          </div>

          <div className="flex items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-neutral-600 dark:text-neutral-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={openAfterMerge}
                onChange={(e) => setOpenAfterMerge(e.target.checked)}
                className="rounded accent-blue-600"
              />
              Open merged PDF when done
            </label>

            <div className="flex items-center gap-2">
              {items.length === 1 && !hasSingleDocTransform && (
                <span className="text-[11px] text-neutral-400">Add 1 more PDF to merge</span>
              )}
              <button
                type="button"
                disabled={isMerging}
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200/70 dark:hover:bg-neutral-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canMerge}
                onClick={() => void handleMerge()}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-xs font-semibold shadow-sm transition-colors"
              >
                <IoLayersOutline size={15} />
                {isMerging
                  ? "Merging…"
                  : items.length === 1 && hasSingleDocTransform
                  ? "Export Modified PDF"
                  : `Merge ${items.length} PDFs`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};

export default MergePdfModal;
