// utils/fileCategory.ts
//
// Single source of truth for "what kind of file is this" by extension. Shared by the sidebar's
// per-type tabs/filtering (Dashboard.tsx) and the conversion dialog's format list
// (ConversionDialog.tsx) so the two can never drift out of sync the way they used to — the
// dialog previously only checked "is this an image", and treated literally everything else
// (audio, PDF) as video, offering MP4/MOV/MKV/AVI/WebM output for files that aren't video at all.

export type FileCategory = "video" | "audio" | "image" | "pdf" | "document";

export const FILE_CATEGORY_EXTENSIONS: Record<FileCategory, string[]> = {
  // briefvideo: a Video Editor project built from images (services/video_edits.rs) - opens in the
  // editor like a video, though only Save turns it into real media.
  video: ["mp4", "mov", "avi", "mkv", "webm", "wmv", "briefvideo"],
  audio: ["mp3", "wav", "aac", "flac", "ogg", "m4a"],
  // heic/heif are iPhone's default photo format - Chromium (WebView2) has no built-in decoder for
  // them, so Dashboard.tsx special-cases these two extensions to show a "Convert to view" prompt
  // (via the same ffmpeg-backed convert_image path below) instead of handing them to ImageEditor.
  image: ["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "heic", "heif", "webp"],
  pdf: ["pdf"],
  // What Docs' export feature (DocsEditor.tsx's Export menu) writes into the Briefcast root -
  // docx/md/txt have no inline previewer (unlike pdf/image/video), so Dashboard.tsx falls back to
  // an "open with default app" panel for this category instead of rendering one.
  document: ["docx", "md", "txt"],
};

export const getFileExtension = (fileName: string): string => fileName.split(".").pop()?.toLowerCase() ?? "";

export const getFileCategory = (fileName: string): FileCategory | null => {
  const ext = getFileExtension(fileName);
  const match = (Object.entries(FILE_CATEGORY_EXTENSIONS) as [FileCategory, string[]][]).find(([, exts]) => exts.includes(ext));
  return match ? match[0] : null;
};

// PDFs have no ffmpeg-backed conversion path (there's nothing to transcode them to), so "Convert"
// only ever makes sense for the three media categories. Both Dashboard.tsx (to decide whether to
// show the "Convert" menu item at all) and ConversionDialog.tsx (to pick a format list/profile)
// key off this same check, so a category can't show the option in one place but not the other.
export const CONVERTIBLE_CATEGORIES: readonly FileCategory[] = ["video", "audio", "image"];

export const isConvertibleCategory = (category: FileCategory | null): category is "video" | "audio" | "image" =>
  category !== null && (CONVERTIBLE_CATEGORIES as readonly FileCategory[]).includes(category);

// All file categories in Briefcast can be compressed:
// - Video, Audio, and Image: smart media compression via ffmpeg & image codecs
// - PDF: stream & object structure optimization (kept as a viewable .pdf)
// - Document: efficient ZIP deflation compression
export const COMPRESSIBLE_CATEGORIES: readonly FileCategory[] = ["video", "audio", "image", "pdf", "document"];

export const isCompressibleCategory = (category: FileCategory | null): category is FileCategory =>
  category !== null && (COMPRESSIBLE_CATEGORIES as readonly FileCategory[]).includes(category);

// Video extensions that are real media files - everything in the video category except Video
// Editor projects (.briefvideo), which only the editor itself can open. What a "pick a video to
// use as a clip/PiP source" dialog should offer.
export const MEDIA_VIDEO_EXTENSIONS: readonly string[] = FILE_CATEGORY_EXTENSIONS.video.filter((ext) => ext !== "briefvideo");
