import { beforeEach, describe, expect, it } from "vitest";
import {
  applySavedExportPreset,
  deleteSavedExportPreset,
  getExportPreferences,
  getSavedExportPresets,
  matchesSavedExportPreset,
  saveCurrentExportPreset,
  suggestExportPresetName,
  updateExportPreferences,
} from "./deliverProfileStore";

describe("deliverProfileStore custom export presets", () => {
  beforeEach(() => {
    for (const p of [...getSavedExportPresets()]) {
      deleteSavedExportPreset(p.id);
    }
    updateExportPreferences({
      deliverProfileId: null,
      quality: "standard",
      format: "original",
      framing: "fit-blur",
      loudness: null,
      customOutputPath: null,
    });
  });

  it("saves, matches, applies, and deletes a custom preset", () => {
    updateExportPreferences({
      format: "9:16",
      framing: "fill",
      quality: "social",
      loudness: -14,
      deliverProfileId: "h265-main10",
    });

    expect(suggestExportPresetName(getExportPreferences())).toBe(
      "9:16 · Social · -14 LUFS"
    );

    const saved = saveCurrentExportPreset("My Reels Master");
    expect(saved.name).toBe("My Reels Master");
    expect(matchesSavedExportPreset(getExportPreferences(), saved)).toBe(true);
    expect(getSavedExportPresets().length).toBe(1);

    // Change preferences away, then re-apply saved preset.
    updateExportPreferences({
      format: "original",
      framing: "fit",
      quality: "small",
      loudness: null,
      deliverProfileId: null,
    });
    expect(matchesSavedExportPreset(getExportPreferences(), saved)).toBe(false);

    applySavedExportPreset(saved);
    expect(matchesSavedExportPreset(getExportPreferences(), saved)).toBe(true);
    expect(getExportPreferences()).toMatchObject({
      format: "9:16",
      framing: "fill",
      quality: "social",
      loudness: -14,
      deliverProfileId: "h265-main10",
    });

    deleteSavedExportPreset(saved.id);
    expect(getSavedExportPresets().length).toBe(0);
  });

  it("updates an existing preset in place when saving with the same name", () => {
    updateExportPreferences({ format: "16:9", quality: "youtube", loudness: -14 });
    const first = saveCurrentExportPreset("YouTube Default");
    updateExportPreferences({ format: "16:9", quality: "high", loudness: -16 });
    const updated = saveCurrentExportPreset("youtube default");

    expect(updated.id).toBe(first.id);
    expect(updated.quality).toBe("high");
    expect(updated.loudness).toBe(-16);
    expect(getSavedExportPresets().length).toBe(1);
  });
});
