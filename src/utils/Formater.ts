// Strips internal Briefcast project extensions (.briefvideo) for clean UI display.
export function stripProjectExtension(name: string): string {
  return name.replace(/\.briefvideo$/i, "");
}

export function formatFileName(name: string, maxLength: number = 22): string {
  const icon: string = getFileIcon(name);
  return `${icon} ${truncateFileName(stripProjectExtension(name), maxLength)}`;
}

// Same truncation as formatFileName, minus the emoji - for anywhere a real icon or thumbnail
// element already sits next to the name (the sidebar file row, the image gallery's caption, the
// "Now open" banner), where formatFileName's emoji would just be a second, redundant icon.
export function truncateFileName(name: string, maxLength: number = 22): string {
  const clean = stripProjectExtension(name);
  if (clean.length <= maxLength) return clean;

  const parts: string[] = clean.split('.');
  const hasExtension: boolean = parts.length > 1;
  const extension: string = hasExtension ? `.${parts.pop()}` : '';
  const baseName: string = parts.join('.');
  const budget = Math.max(3, maxLength - extension.length - 3);
  const truncatedBase: string = baseName.substring(0, budget) + '..';

  return `${truncatedBase}${extension}`;
}



// Human-readable file size for a gallery tile's size label (e.g. "4.2 MB") - binary (1024-based)
// units to match what Windows/macOS file managers already show for the same file.
export function formatFileSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exponent);
  return `${exponent === 0 ? value : value.toFixed(1)} ${units[exponent]}`;
}

export const getFileIcon = (filename: string) => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff", "webp", "heic", "heif"].includes(ext)) return "🖼️";
  if (["mp3", "wav", "aac", "flac", "ogg", "m4a"].includes(ext)) return "🎵";
  if (["mp4", "mov", "avi", "mkv", "webm", "wmv", "briefvideo"].includes(ext)) return "🎬";
  return "📄";
};


// Compact media length for list rows: "45s", "2m 05s", "1h 02m".
export function formatMediaDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(secs / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const seconds = secs % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}
