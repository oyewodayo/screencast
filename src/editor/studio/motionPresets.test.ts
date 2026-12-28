import { describe, expect, it } from "vitest";
import { makeStageScene } from "../../utils/stage/stageEditing";
import { CREATOR_MOTION_PRESETS } from "./motionPresets";

describe("CREATOR_MOTION_PRESETS", () => {
  it("builds valid editable StageScenes with elements and beats for every preset", () => {
    const base = makeStageScene({ startTime: 1.5, frameWidth: 1920, frameHeight: 1080 });
    expect(CREATOR_MOTION_PRESETS.length).toBeGreaterThanOrEqual(6);

    for (const preset of CREATOR_MOTION_PRESETS) {
      const built = preset.build(base);
      expect(built.id).toBe(base.id);
      expect(built.startTime).toBe(1.5);
      expect(built.elements.length).toBeGreaterThanOrEqual(3);
      expect(built.beats.length).toBeGreaterThanOrEqual(2);
      if (preset.transparent) {
        expect(built.background).toEqual({ kind: "none" });
      }
    }
  });
});
