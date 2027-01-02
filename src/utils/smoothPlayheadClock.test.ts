import { describe, expect, it, vi } from "vitest";
import { SmoothPlayheadClock } from "./smoothPlayheadClock";

describe("SmoothPlayheadClock", () => {
  it("never jumps backward on stale clip-swap frames during forward playback", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(1.0, 20, 1000);

    // Normal 60fps progression across clip 1
    let t = clock.step({ rawTime: 1.016, playing: true, duration: 20, nowMs: 1016 });
    expect(t).toBeGreaterThanOrEqual(1.0);
    t = clock.step({ rawTime: 1.033, playing: true, duration: 20, nowMs: 1033 });
    const beforeCut = t;

    // Stale clip-swap reports 0.90s (previous clip start!) followed by null
    const afterStale = clock.step({ rawTime: 0.9, playing: true, duration: 20, nowMs: 1050 });
    expect(afterStale).toBeGreaterThanOrEqual(beforeCut);

    const duringNull = clock.step({ rawTime: null, playing: true, duration: 20, nowMs: 1066 });
    expect(duringNull).toBeGreaterThanOrEqual(afterStale);

    // New clip lands cleanly at 1.083s
    const afterLand = clock.step({ rawTime: 1.083, playing: true, duration: 20, nowMs: 1083 });
    expect(afterLand).toBeGreaterThanOrEqual(duringNull);
    expect(afterLand).toBeCloseTo(1.083, 1);
  });

  it("holds completely steady without oscillating when the media clock stalls", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(5.0, 20, 1000);

    // Advance normally for 100ms
    let prev = clock.step({ rawTime: 5.05, playing: true, duration: 20, nowMs: 1050 });
    prev = clock.step({ rawTime: 5.1, playing: true, duration: 20, nowMs: 1100 });

    // Now underlying rawTime freezes at 5.10 for 2 full seconds
    const samples: number[] = [];
    for (let ms = 1150; ms <= 3000; ms += 50) {
      const cur = clock.step({ rawTime: 5.1, playing: true, duration: 20, nowMs: ms });
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-6);
      samples.push(cur);
      prev = cur;
    }
    // After the 220ms stationary window, the clock must remain flat (zero oscillation)
    const lateSamples = samples.slice(10);
    const minLate = Math.min(...lateSamples);
    const maxLate = Math.max(...lateSamples);
    expect(maxLate - minLate).toBeLessThan(1e-6);
  });

  it("snaps immediately forward and backward when paused or scrubbed and notifies listeners", () => {
    const clock = new SmoothPlayheadClock();
    const seen: number[] = [];
    const unsub = clock.subscribe((t) => seen.push(t));

    clock.snap(12.4, 20, 100);
    clock.snap(3.2, 20, 116);
    clock.snap(18.9, 20, 132);
    unsub();

    expect(seen).toEqual([12.4, 3.2, 18.9]);
    expect(clock.getTime()).toBe(18.9);

    // Paused step follows raw immediately with zero lag
    const paused = clock.step({ rawTime: 7.5, playing: false, duration: 20, nowMs: 150 });
    expect(paused).toBe(7.5);
  });

  it("coalesces multiple consumers reading within the same animation frame", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(2.0, 20, 1000);
    const scrubVal = clock.step({ rawTime: 2.016, playing: true, duration: 20, nowMs: 1016 });
    const playheadVal = clock.step({ rawTime: 2.016, playing: true, duration: 20, nowMs: 1017 });
    expect(playheadVal).toBe(scrubVal);
  });

  it("snaps cleanly on loop-back to 0:00 while playing", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(19.95, 20, 1000);
    const looped = clock.step({ rawTime: 0.02, playing: true, duration: 20, nowMs: 1030 });
    expect(looped).toBeCloseTo(0.02, 4);
  });

  it("resets wall-clock delta cleanly on play resume after a long pause", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(4.0, 20, 1000);
    clock.onPause(4.0, 20, 1000);
    // 10 seconds pass while paused
    clock.onPlayResume(11000);
    const first = clock.step({ rawTime: 4.016, playing: true, duration: 20, nowMs: 11016 });
    expect(first).toBeGreaterThanOrEqual(4.0);
    expect(first).toBeLessThan(4.05);
    expect(vi.isFakeTimers()).toBe(false);
  });

  it("produces zero backward sawtooth jerks under delayed 30 Hz IPC events with variable latency", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(0, 20, 0);

    let prev = 0;
    let lastReportedRaw = 0;
    // Simulate 10 seconds of 60 fps playback where Rust IPC updates arrive irregularly every
    // 32–96 ms AND carry 20–75 ms of render/IPC lag behind wall time.
    for (let frame = 1; frame <= 600; frame++) {
      const nowMs = frame * 16.67;
      if (frame % 3 === 0) {
        const lagMs = 20 + ((frame * 17) % 55);
        lastReportedRaw = Math.max(0, (nowMs - lagMs) / 1000);
      }
      const cur = clock.step({
        rawTime: lastReportedRaw,
        playing: true,
        duration: 20,
        nowMs,
        speed: 1,
      });
      // Strictly monotonic: NEVER jerks backward by even 1 microsecond!
      expect(cur).toBeGreaterThanOrEqual(prev);
      // Smooth braking prevents runaway drift far ahead of the real media clock.
      expect(cur - lastReportedRaw).toBeLessThan(0.2);
      prev = cur;
    }
    expect(prev).toBeGreaterThan(9.5);
  });

  it("never snaps backward on a mid-playback stale 0.00s frame or after a long decode stall", () => {
    const clock = new SmoothPlayheadClock();
    clock.snap(6.0, 20, 1000);

    let prev = 6.0;
    // Normal progress to ~6.2s
    for (let ms = 1016; ms <= 1200; ms += 16) {
      prev = clock.step({ rawTime: 6.0 + (ms - 1000) / 1000, playing: true, duration: 20, nowMs: ms });
    }
    const atSixTwo = prev;

    // A clip swap momentarily emits a stale 0.00s timestamp (delta > 6s!) — must NOT jerk back!
    const afterStaleZero = clock.step({ rawTime: 0.0, playing: true, duration: 20, nowMs: 1216 });
    expect(afterStaleZero).toBeGreaterThanOrEqual(atSixTwo);

    // Media then stalls at 6.10s for 1.5 full seconds — must brake smoothly and never jerk back!
    prev = afterStaleZero;
    for (let ms = 1232; ms <= 2700; ms += 16) {
      const cur = clock.step({ rawTime: 6.1, playing: true, duration: 20, nowMs: ms });
      expect(cur).toBeGreaterThanOrEqual(prev);
      prev = cur;
    }
    // Must stay bounded close to 6.2s rather than drifting seconds ahead.
    expect(prev - atSixTwo).toBeLessThan(0.16);
  });
});
