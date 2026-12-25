import { describe, expect, it } from "vitest";
import { coversFor, type Appearance } from "./objectFind";

describe("coversFor blur precision", () => {
  it("keeps blur centered and bakes dynamic scale keyframes as face size changes", () => {
    const appearance: Appearance = {
      frames: [
        { t: 0.0, cx: 0.2, cy: 0.3, w: 0.05, h: 0.07 },
        { t: 0.1, cx: 0.25, cy: 0.3, w: 0.055, h: 0.077 },
        { t: 0.2, cx: 0.3, cy: 0.3, w: 0.06, h: 0.084 },
      ],
    };
    const { blurs } = coversFor([appearance], { kind: "blur", strength: 0.8 }, "ellipse", 0.08, 1920, 1080);
    expect(blurs).toHaveLength(1);
    const b = blurs[0];
    expect(b.keyframes && b.keyframes.length >= 2).toBe(true);
    // First keyframe center matches frame 0 center exactly.
    const k0 = b.keyframes![0];
    expect(k0.x + b.width / 2).toBeCloseTo(0.2, 4);
    expect(k0.y + b.height / 2).toBeCloseTo(0.3, 4);
    // Scale increases across keyframes rather than staying hardcoded at 1.
    const kLast = b.keyframes![b.keyframes!.length - 1];
    expect(kLast.scale).toBeGreaterThan(k0.scale);
  });

  it("splits seamlessly without overlap when a person walks from far background to foreground", () => {
    const appearance: Appearance = {
      frames: [
        { t: 0.0, cx: 0.4, cy: 0.4, w: 0.03, h: 0.04 },
        { t: 0.1, cx: 0.42, cy: 0.4, w: 0.032, h: 0.043 },
        { t: 0.2, cx: 0.45, cy: 0.4, w: 0.07, h: 0.095 },
        { t: 0.3, cx: 0.48, cy: 0.4, w: 0.075, h: 0.102 },
      ],
    };
    const { blurs } = coversFor([appearance], { kind: "blur", strength: 0.8 }, "ellipse", 0.08, 1920, 1080);
    expect(blurs.length).toBe(2);
    // Zero gap and zero overlap between contiguous scale-band segments.
    expect(blurs[0].endTime).toBeCloseTo(blurs[1].startTime, 6);
    // Background segment stays small rather than bloating to foreground size.
    expect(blurs[0].width).toBeLessThan(blurs[1].width * 0.7);
  });
});
