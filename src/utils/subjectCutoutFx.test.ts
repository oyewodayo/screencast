import { describe, expect, it } from "vitest";
import {
  SUBJECT_CUTOUT_FX_PRESETS,
  computeAlphaBounds,
  planSubjectCutoutFx,
  resolveSubjectCutoutTarget,
  type RenderedCutoutLayers,
  type SubjectCutoutFxOptions,
} from "./subjectCutoutFx";
import type { Clip } from "./videoEditTypes";

const sampleClips: Clip[] = [
  { id: "c1", sourcePath: "a.mp4", start: 0, end: 4 },
  { id: "c2", sourcePath: "b.mp4", start: 10, end: 18, speed: 2 }, // 4s output duration
  { id: "c3", sourcePath: "c.mp4", start: 2, end: 7 },
];

const fakeLayers: RenderedCutoutLayers = {
  silhouetteDataUrl: "data:image/png;base64,SIL",
  outlinedDataUrl: "data:image/png;base64,OUT",
  echoLeftDataUrl: "data:image/png;base64,LEFT",
  echoRightDataUrl: "data:image/png;base64,RIGHT",
};

const baseOpts = (overrides: Partial<SubjectCutoutFxOptions> = {}): SubjectCutoutFxOptions => ({
  presetId: "white-silhouette-flash",
  mode: "cut",
  color: "#ffffff",
  thickness: "medium",
  glow: "soft",
  durationSec: 0.36,
  includeFlashTransition: true,
  includeCutSound: true,
  ...overrides,
});

describe("subjectCutoutFx", () => {
  it("exposes 8 distinct viral cutout FX presets", () => {
    expect(SUBJECT_CUTOUT_FX_PRESETS.length).toBe(8);
    expect(new Set(SUBJECT_CUTOUT_FX_PRESETS.map((p) => p.id)).size).toBe(8);
  });

  it("resolves cut target to nearest cut or preferred clip and computes safe source sample time", () => {
    const nearFirstCut = resolveSubjectCutoutTarget(sampleClips, "cut", 3.8);
    expect(nearFirstCut).not.toBeNull();
    expect(nearFirstCut!.clip.id).toBe("c2");
    expect(nearFirstCut!.anchorOutputTime).toBeCloseTo(4.0, 4);
    expect(nearFirstCut!.sourceTime).toBeCloseTo(10.04, 4);

    const nearSecondCut = resolveSubjectCutoutTarget(sampleClips, "cut", 7.7);
    expect(nearSecondCut!.clip.id).toBe("c3");
    expect(nearSecondCut!.anchorOutputTime).toBeCloseTo(8.0, 4);

    const singleClipCut = resolveSubjectCutoutTarget([sampleClips[0]], "cut", 1.0);
    expect(singleClipCut).toBeNull();
  });

  it("resolves playhead target accounting for clip speed", () => {
    // 5.5s output time is 1.5s into c2 (which runs at 2x speed from source 10s -> 13s).
    const hit = resolveSubjectCutoutTarget(sampleClips, "playhead", 5.5);
    expect(hit).not.toBeNull();
    expect(hit!.clip.id).toBe("c2");
    expect(hit!.sourceTime).toBeCloseTo(13.0, 4);
  });

  it("computes alpha bounding box and centroid accurately", () => {
    const w = 10;
    const h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Paint a 2x2 opaque block at (4..5, 6..7)
    for (let y = 6; y <= 7; y++) {
      for (let x = 4; x <= 5; x++) {
        rgba[(y * w + x) * 4 + 3] = 255;
      }
    }
    const bounds = computeAlphaBounds(rgba, w, h);
    expect(bounds).not.toBeNull();
    expect(bounds!.minX).toBe(4);
    expect(bounds!.maxX).toBe(5);
    expect(bounds!.minY).toBe(6);
    expect(bounds!.maxY).toBe(7);
    expect(bounds!.centerX).toBeCloseTo(4.5, 4);
    expect(bounds!.centerY).toBeCloseTo(6.5, 4);
    expect(bounds!.coverage).toBeCloseTo(0.04, 4);

    const empty = computeAlphaBounds(new Uint8ClampedArray(w * h * 4), w, h);
    expect(empty).toBeNull();
  });

  it("plans White Silhouette Flash cut transition with silhouette -> outline -> fadewhite + flash SFX", () => {
    const target = resolveSubjectCutoutTarget(sampleClips, "cut", 4.0)!;
    const plan = planSubjectCutoutFx(target, fakeLayers, baseOpts());

    expect(plan.images).toHaveLength(2);
    expect(plan.images[0].src).toBe(fakeLayers.silhouetteDataUrl);
    expect(plan.images[1].src).toBe(fakeLayers.outlinedDataUrl);
    expect(plan.images[0].startTime).toBeCloseTo(4.0 - 0.36, 4);
    expect(plan.images[0].endTime).toBeCloseTo(plan.images[1].startTime, 4);
    expect(plan.images[1].endTime).toBeCloseTo(4.0, 4);
    expect(plan.images[0].width).toBe(1);
    expect(plan.images[0].height).toBe(1);
    expect(plan.transitionClipId).toBe("c2");
    expect(plan.transitionIn?.type).toBe("fadewhite");
    expect(plan.cutSoundClipId).toBe("c2");
    expect(plan.cutSound).toBe("builtin:flash");
    expect(plan.enableCutSounds).toBe(true);
  });

  it("plans Double Strobe Flash with 4 alternating beats and Ghost Echo Split with clone echoes", () => {
    const target = resolveSubjectCutoutTarget(sampleClips, "cut", 4.0)!;

    const strobe = planSubjectCutoutFx(
      target,
      fakeLayers,
      baseOpts({ presetId: "double-strobe-flash", durationSec: 0.48 })
    );
    expect(strobe.images).toHaveLength(4);
    expect(strobe.images[0].src).toBe(fakeLayers.silhouetteDataUrl);
    expect(strobe.images[1].src).toBe(fakeLayers.outlinedDataUrl);
    expect(strobe.images[2].src).toBe(fakeLayers.silhouetteDataUrl);
    expect(strobe.images[3].src).toBe(fakeLayers.outlinedDataUrl);

    const ghost = planSubjectCutoutFx(
      target,
      fakeLayers,
      baseOpts({ presetId: "ghost-echo-split", durationSec: 0.44 })
    );
    expect(ghost.images).toHaveLength(3);
    expect(ghost.images[0].src).toBe(fakeLayers.echoLeftDataUrl);
    expect(ghost.images[1].src).toBe(fakeLayers.echoRightDataUrl);
    expect(ghost.images[2].src).toBe(fakeLayers.outlinedDataUrl);
  });

  it("plans Spotlight Dim + Outline and Radiant Halo Glow at playhead", () => {
    const target = resolveSubjectCutoutTarget(sampleClips, "playhead", 2.0)!;

    const spotlight = planSubjectCutoutFx(
      target,
      fakeLayers,
      baseOpts({ presetId: "spotlight-outline", mode: "playhead", durationSec: 1.2 })
    );
    expect(spotlight.adjustments).toHaveLength(1);
    expect(spotlight.adjustments[0].placement).toBe("under");
    expect(spotlight.adjustments[0].brightness).toBeLessThan(0.7);
    expect(spotlight.images).toHaveLength(2);
    expect(spotlight.transitionIn).toBeUndefined();

    const halo = planSubjectCutoutFx(
      target,
      fakeLayers,
      baseOpts({ presetId: "holy-halo-glow", mode: "playhead", durationSec: 1.35, color: "#fde68a" })
    );
    expect(halo.images).toHaveLength(2);
    expect(halo.images[1].reveal?.style).toBe("glare");
    expect(halo.images[1].reveal?.shineColor).toBe("#fde68a");
  });
});
