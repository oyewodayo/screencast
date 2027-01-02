import { describe, expect, it } from "vitest";
import {
  findShortcutConflict,
  getEffectiveAccelerator,
  keyboardEventToAccelerator,
} from "./globalShortcuts";

describe("globalShortcuts rebinding helpers", () => {
  it("converts valid modifier+key events to Tauri accelerator strings", () => {
    expect(
      keyboardEventToAccelerator({
        key: "r",
        code: "KeyR",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      })
    ).toBe("CommandOrControl+Shift+R");

    expect(
      keyboardEventToAccelerator({
        key: "p",
        code: "KeyP",
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
      })
    ).toBe("Alt+Shift+P");

    expect(
      keyboardEventToAccelerator({
        key: "F9",
        code: "F9",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      })
    ).toBe("F9");
  });

  it("rejects bare keys, Shift+letter, and lone modifier presses", () => {
    expect(
      keyboardEventToAccelerator({
        key: "a",
        code: "KeyA",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      })
    ).toBeNull();

    expect(
      keyboardEventToAccelerator({
        key: "A",
        code: "KeyA",
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      })
    ).toBeNull();

    expect(
      keyboardEventToAccelerator({
        key: "Control",
        code: "ControlLeft",
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      })
    ).toBeNull();
  });

  it("detects conflicts against default and custom shortcuts", () => {
    expect(findShortcutConflict("record-toggle", "Alt+Shift+P", {})?.action).toBe(
      "record-pause-toggle"
    );
    expect(
      findShortcutConflict("record-toggle", "CommandOrControl+Alt+9", {})
    ).toBeNull();
    expect(
      findShortcutConflict("record-toggle", "CommandOrControl+Alt+9", {
        snip: "CommandOrControl+Alt+9",
      })?.action
    ).toBe("snip");
  });

  it("merges custom overrides over defaults", () => {
    expect(getEffectiveAccelerator("record-toggle", {})).toBe("CommandOrControl+Shift+R");
    expect(
      getEffectiveAccelerator("record-toggle", { "record-toggle": "Alt+Shift+R" })
    ).toBe("Alt+Shift+R");
  });
});
