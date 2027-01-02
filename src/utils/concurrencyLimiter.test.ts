import { describe, expect, it } from "vitest";
import {
  createLimiter,
  INTERACTIVE_THUMBNAIL_CONCURRENCY,
  NORMAL_THUMBNAIL_CONCURRENCY,
  syncInteractiveResourceBudget,
  thumbnailLimiter,
} from "./concurrencyLimiter";

describe("concurrencyLimiter", () => {
  it("respects dynamic concurrency changes and drains queued tasks when raised", async () => {
    const limit = createLimiter(1, 5000);
    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];

    const makeTask = () =>
      limit(
        () =>
          new Promise<void>((resolve) => {
            active++;
            maxActive = Math.max(maxActive, active);
            resolvers.push(() => {
              active--;
              resolve();
            });
          })
      );

    const p1 = makeTask();
    const p2 = makeTask();
    const p3 = makeTask();
    await Promise.resolve();
    expect(active).toBe(1);
    expect(maxActive).toBe(1);

    // Raising concurrency immediately drains waiting tasks up to the new cap.
    limit.setConcurrency(3);
    await Promise.resolve();
    expect(active).toBe(3);
    expect(maxActive).toBe(3);

    while (resolvers.length > 0) resolvers.shift()!();
    await Promise.all([p1, p2, p3]);
  });

  it("scales thumbnailLimiter down during recording or annotation and restores when idle", () => {
    syncInteractiveResourceBudget({ isRecording: false, isAnnotating: false });
    expect(thumbnailLimiter.getConcurrency()).toBe(NORMAL_THUMBNAIL_CONCURRENCY);

    syncInteractiveResourceBudget({ isRecording: true, isAnnotating: false });
    expect(thumbnailLimiter.getConcurrency()).toBe(INTERACTIVE_THUMBNAIL_CONCURRENCY);

    syncInteractiveResourceBudget({ isRecording: false, isAnnotating: true });
    expect(thumbnailLimiter.getConcurrency()).toBe(INTERACTIVE_THUMBNAIL_CONCURRENCY);

    syncInteractiveResourceBudget({ isRecording: false, isAnnotating: false });
    expect(thumbnailLimiter.getConcurrency()).toBe(NORMAL_THUMBNAIL_CONCURRENCY);
  });
});
