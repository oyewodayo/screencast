import { describe, expect, it } from "vitest";
import {
  ENGINE_FPS,
  TICKS_PER_SECOND,
  editorCommandToEngineCommand,
  formatSmpteTicks,
  framesToTicks,
  quantizeTicksToFrame,
  secondsToTicks,
  ticksPerFrame,
  ticksToSeconds,
} from "./engineClient";

describe("engineClient rational timebase & SMPTE", () => {
  it("divides standard frame rates without remainder", () => {
    for (const fps of Object.values(ENGINE_FPS)) {
      const tpf = ticksPerFrame(fps);
      expect(tpf).toBeGreaterThan(0);
      expect((TICKS_PER_SECOND * fps.den) % fps.num).toBe(0);
    }
  });

  it("round-trips seconds and quantizes to exact frames", () => {
    const t = secondsToTicks(2.5);
    expect(ticksToSeconds(t)).toBeCloseTo(2.5, 9);

    const f15 = framesToTicks(15, ENGINE_FPS.FPS_30);
    expect(quantizeTicksToFrame(f15 + 100, ENGINE_FPS.FPS_30)).toBe(f15);
  });

  it("formats non-drop-frame and NTSC 29.97 drop-frame SMPTE identically to Rust", () => {
    expect(formatSmpteTicks(framesToTicks(30 * 60 + 15, ENGINE_FPS.FPS_30), ENGINE_FPS.FPS_30, false)).toBe(
      "00:01:00:15"
    );
    expect(formatSmpteTicks(framesToTicks(1799, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:00:59;29"
    );
    expect(formatSmpteTicks(framesToTicks(1800, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:01:00;02"
    );
    expect(formatSmpteTicks(framesToTicks(17_982, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:10:00;00"
    );
  });
});

describe("editorCommandToEngineCommand bridge", () => {
  it("maps core editorial commands cleanly", () => {
    expect(editorCommandToEngineCommand({ type: "edit.undo" }, { playheadSeconds: 0 })).toEqual({
      type: "undo",
    });

    expect(
      editorCommandToEngineCommand(
        { type: "clip.split" },
        { playheadSeconds: 3.5, selectedClipIds: ["c1"] }
      )
    ).toEqual({
      type: "itemSplit",
      outputTicks: secondsToTicks(3.5),
      itemIds: ["c1"],
    });

    expect(
      editorCommandToEngineCommand(
        { type: "clip.delete", clipIds: ["c2"] },
        { playheadSeconds: 0 }
      )
    ).toEqual({
      type: "itemDelete",
      itemIds: ["c2"],
      ripple: true,
    });

    expect(
      editorCommandToEngineCommand(
        { type: "marker.add", label: "Beat", color: "amber" },
        { playheadSeconds: 1.25 }
      )
    ).toEqual({
      type: "markerAdd",
      timeTicks: secondsToTicks(1.25),
      label: "Beat",
      color: "amber",
    });
  });

  it("returns null for UI-only commands", () => {
    expect(
      editorCommandToEngineCommand({ type: "panel.open", panel: "mixer" }, { playheadSeconds: 0 })
    ).toBeNull();
  });
});
