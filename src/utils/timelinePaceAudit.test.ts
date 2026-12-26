import { describe, expect, it } from "vitest";
import { analyzeTimelinePace, tightenSceneSlowBeats } from "./timelinePaceAudit";
import { addBeat, addElement, makeShapeElement, makeStageScene, setBeatHold, setElementProps } from "./stage/stageEditing";
import type { Clip } from "./videoEditTypes";

describe("timelinePaceAudit (Phase 4 Pace Heatmap)", () => {
  it("detects long static Motion Scene holds as slowZones and tightens them cleanly", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    sc = setBeatHold(sc, 0, 5.0); // long 5s mostly static beat
    const card = makeShapeElement({ x: 200, y: 300, width: 320, height: 180, color: "#2563eb" });
    sc = addElement(sc, 0, card);
    sc = addBeat(sc, 0, 1.4).scene;
    sc = setElementProps(sc, 1, card.id, { x: 1100, y: 300 });
    sc.beats[1] = { ...sc.beats[1], transition: { kind: "seam", duration: 0.4, axis: "x" } };

    const clips: Clip[] = [{ id: "c1", sourcePath: "blank.mp4", start: 0, end: 6.4, sceneId: sc.id }];
    const report = analyzeTimelinePace({
      clips,
      outputStarts: [0],
      clipDurations: [6.4],
      scenes: [sc],
      totalDuration: 6.4,
    });

    expect(report.bins.length).toBeGreaterThan(15);
    // Beat 0 (5s hold) settles after ~1s, creating a clear slowZone > 1.6s
    expect(report.slowZones.length).toBeGreaterThanOrEqual(1);
    const firstSlow = report.slowZones[0];
    expect(firstSlow.sceneId).toBe(sc.id);
    expect(firstSlow.beatIndex).toBe(0);
    expect(firstSlow.duration).toBeGreaterThanOrEqual(1.6);

    // Beat 1 transition + fast card motion makes the busiest window occur around beat 1 (~5.0s)
    expect(report.busiestSec).toBeGreaterThanOrEqual(4.0);

    // 1-click tighten trims the 5.0s slow beat cleanly without touching beat 1
    const tightened = tightenSceneSlowBeats(sc, report.slowZones);
    expect(tightened.beats[0].hold).toBeLessThan(5.0);
    expect(tightened.beats[0].hold).toBeGreaterThanOrEqual(0.95);
    expect(tightened.beats[1].hold).toBe(1.4);
  });

  it("scores lively multi-clip edits higher than long static holds", () => {
    const livelyScene = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    livelyScene.beats[0].hold = 1.0;
    const b2 = addBeat(livelyScene, 0, 1.0).scene;
    const b3 = addBeat(b2, 1, 1.0).scene;
    const c1: Clip[] = [{ id: "c1", sourcePath: "blank.mp4", start: 0, end: 3.0, sceneId: b3.id }];

    const livelyReport = analyzeTimelinePace({
      clips: c1,
      outputStarts: [0],
      clipDurations: [3.0],
      scenes: [b3],
      totalDuration: 3.0,
    });

    const slowScene = setBeatHold(makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 }), 0, 8.0);
    const slowReport = analyzeTimelinePace({
      clips: [{ id: "c2", sourcePath: "blank.mp4", start: 0, end: 8.0, sceneId: slowScene.id }],
      outputStarts: [0],
      clipDurations: [8.0],
      scenes: [slowScene],
      totalDuration: 8.0,
    });

    expect(livelyReport.paceScore).toBeGreaterThan(slowReport.paceScore);
    expect(livelyReport.slowZones.length).toBe(0);
    expect(slowReport.slowZones.length).toBeGreaterThanOrEqual(1);
  });
});
