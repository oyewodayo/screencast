// utils/concurrencyLimiter.ts
//
// A dynamic FIFO semaphore - caps how many async background operations (thumbnail decode/encode,
// media probes) run at once app-wide, and scales down automatically while real-time interactive
// tools (screen recording, live annotation) are active so background work never starves the
// shared WebView2 GPU process or UI thread.
const DEFAULT_TASK_TIMEOUT_MS = 45000;

export interface ConcurrencyLimiter {
  <T>(task: () => Promise<T>): Promise<T>;
  /** Dynamically adjust maximum concurrent slots (clamped >= 1) and drain queued work if raised. */
  setConcurrency: (nextMax: number) => void;
  /** Current effective concurrency limit. */
  getConcurrency: () => number;
}

export function createLimiter(
  initialMaxConcurrent: number,
  taskTimeoutMs: number = DEFAULT_TASK_TIMEOUT_MS
): ConcurrencyLimiter {
  let maxConcurrent = Math.max(1, Math.floor(initialMaxConcurrent));
  let active = 0;
  const queue: Array<() => void> = [];

  const runNext = () => {
    while (active < maxConcurrent && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      active++;
      next();
    }
  };

  const withLimit = function withLimit<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<void>((resolve) => {
      queue.push(resolve);
      runNext();
    }).then(() => {
      const timeout = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error(`Timed out after ${taskTimeoutMs}ms waiting for task`)), taskTimeoutMs);
      });
      return Promise.race([task(), timeout]).finally(() => {
        active--;
        runNext();
      });
    });
  } as ConcurrencyLimiter;

  withLimit.setConcurrency = (nextMax: number) => {
    maxConcurrent = Math.max(1, Math.floor(nextMax));
    runNext();
  };

  withLimit.getConcurrency = () => maxConcurrent;

  return withLimit;
}

export const NORMAL_THUMBNAIL_CONCURRENCY = 4;
export const INTERACTIVE_THUMBNAIL_CONCURRENCY = 1;

// One shared limiter for every thumbnail request in the app (sidebar rows, gallery tiles).
export const thumbnailLimiter = createLimiter(NORMAL_THUMBNAIL_CONCURRENCY);

/**
 * Adjusts background work concurrency based on whether real-time tools (recording or live
 * annotation) are currently active, keeping pointer/drawing latency smooth even when the Video
 * Editor, Recording, and Annotation Overlay are open together.
 */
export function syncInteractiveResourceBudget(opts: {
  isRecording: boolean;
  isAnnotating: boolean;
}): void {
  const highPriorityActive = opts.isRecording || opts.isAnnotating;
  thumbnailLimiter.setConcurrency(
    highPriorityActive ? INTERACTIVE_THUMBNAIL_CONCURRENCY : NORMAL_THUMBNAIL_CONCURRENCY
  );
}
