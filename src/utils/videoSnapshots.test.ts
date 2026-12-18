import { describe, expect, it } from "vitest";
import {
  MAX_VIDEO_EDIT_SNAPSHOTS,
  appendVideoSnapshot,
  cloneEditableFields,
  removeVideoSnapshot,
  type EditableFields,
  type VideoEditSnapshot,
} from "./videoEditTypes";

function makeEditable(clipEnd: number, text = "Hello"): EditableFields {
  return {
    clips: [{ id: "c1", sourcePath: "/video.mp4", start: 0, end: clipEnd }],
    textOverlays: [
      {
        id: "t1",
        text,
        color: "#ffffff",
        x: 0.1,
        y: 0.1,
        width: 0.4,
        height: 0.1,
        fontSize: 0.05,
        startTime: 0,
        endTime: 3,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    imageOverlays: [],
    blurOverlays: [],
    audioOverlays: [],
    pipOverlays: [],
    adjustmentLayers: [],
    chapters: [],
    videoAudioMuted: false,
    videoAudioVolume: 1,
    captions: null,
  };
}

describe("video edit snapshots", () => {
  it("clones EditableFields deeply so live edits never mutate stored snapshots", () => {
    const live = makeEditable(12, "Original");
    const cloned = cloneEditableFields(live);
    live.clips[0].end = 4;
    live.textOverlays[0].text = "Mutated";
    expect(cloned.clips[0].end).toBe(12);
    expect(cloned.textOverlays[0].text).toBe("Original");
  });

  it("prepends snapshots, defaults blank names, and enforces the max cap", () => {
    let list: VideoEditSnapshot[] = [];
    for (let i = 0; i < MAX_VIDEO_EDIT_SNAPSHOTS + 3; i++) {
      const res = appendVideoSnapshot(list, i === 0 ? "   " : `Cut ${i}`, makeEditable(10 + i));
      list = res.snapshots;
    }
    expect(list).toHaveLength(MAX_VIDEO_EDIT_SNAPSHOTS);
    expect(list[0].name).toBe(`Cut ${MAX_VIDEO_EDIT_SNAPSHOTS + 2}`);
    expect(list[0].state.clips[0].end).toBe(10 + MAX_VIDEO_EDIT_SNAPSHOTS + 2);
  });

  it("removes a snapshot by id cleanly", () => {
    const first = appendVideoSnapshot([], "Before polish", makeEditable(20));
    const second = appendVideoSnapshot(first.snapshots, "After polish", makeEditable(15));
    const afterRemove = removeVideoSnapshot(second.snapshots, first.created.id);
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].name).toBe("After polish");
  });
});
