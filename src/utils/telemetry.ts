// utils/telemetry.ts
//
// Frontend side of src-tauri/src/services/telemetry.rs (first-party Briefs Backoffice telemetry).
// Fire-and-forget and completely no-op when telemetry is off or built without
// BRIEFCAST_TELEMETRY_KEY, so callers never need to guard.
//
// Event props MUST stay strictly non-identifying: enums, counts, durations — never file names,
// paths, URLs, or text the user typed.

import { invoke } from "@tauri-apps/api/core";

export type TelemetryProps = Record<string, string | number | boolean>;

const seenSessionKeys = new Set<string>();

export function trackEvent(name: string, props?: TelemetryProps): void {
  invoke("track_event", { name, props: props ?? null }).catch(() => {});
}

/**
 * Fires an event at most once per app launch for a given key (e.g., workspace_opened:docs),
 * so feature-adoption metrics measure real sessions rather than tab-switching noise.
 */
export function trackOncePerSession(key: string, name: string, props?: TelemetryProps): void {
  if (seenSessionKeys.has(key)) return;
  seenSessionKeys.add(key);
  trackEvent(name, props);
}

export function trackWorkspaceOpened(
  workspace: "video_editor" | "docs" | "whiteboard" | "design_studio" | "pdf_annotator" | "image_editor" | "phones_hub"
): void {
  trackOncePerSession(`ws:${workspace}`, "workspace_opened", { workspace, category: "lifecycle" });
}

export function reportError(error: unknown): void {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const stack = error instanceof Error ? error.stack ?? null : null;
  invoke("report_frontend_error", { message, stack }).catch(() => {});
}

// Uncaught errors and unhandled promise rejections anywhere in the webview.
export function installGlobalErrorReporting(): void {
  window.addEventListener("error", (event) => reportError(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => reportError(event.reason));
}
