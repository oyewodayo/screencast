import { describe, expect, it } from "vitest";
import { AUDIO_BEAT_CHANNEL_ID, snapSceneBeatsToMusic, toggleAudioReactivePulse } from "./stageBeatSync";
import { addBeat, addElement, beatStarts, makeShapeElement, makeStageScene } from "./stageEditing";
import { compileStage, sampleStage } from "./stageEngine";

describe("stageBeatSync (Music Beat-Snap & Audio-Reactive Pulse)", () => {
  it("snaps internal scene beat boundaries cleanly to nearby detected music beats", () => {
    let sc = makeStageScene({ startTime: 2.0, frameWidth: 1920, frameHeight: 1080 });
    sc.beats[0].hold = 1.4; // boundary 1 at 3.4s
    sc = addBeat(sc, 0, 1.5).scene; // boundary 2 at 4.9s
    sc = addBeat(sc, 1, 1.6).scene; // end at 6.5s

    const musicBeats = [2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5];
    const res = snapSceneBeatsToMusic(sc, 2.0, musicBeats);
    expect(res.snappedCount).toBe(2);
    const starts = beatStarts(res.scene);
    expect(2.0 + starts[1]).toBeCloseTo(3.5, 2);
    expect(2.0 + starts[2]).toBeCloseTo(5.0, 2);
  });

  it("toggles an Audio-Reactive Pulse channel that drives live scale pulses at exact music downbeats", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const card = makeShapeElement({ x: 400, y: 300, width: 400, height: 240, color: "#2563eb" });
    sc = addElement(sc, 0, card);

    const musicBeats = [0.5, 1.0, 1.5, 2.0, 2.5];
    const on = toggleAudioReactivePulse(sc, 0, musicBeats, { pulseAmount: 0.06 });
    expect(on.enabled).toBe(true);
    expect(on.beatCount).toBe(5);
    expect(on.scene.channels?.some((c) => c.id === AUDIO_BEAT_CHANNEL_ID)).toBe(true);

    const compiled = compileStage(on.scene);
    const resting = sampleStage(compiled, 0.85).find((e) => e.id === card.id)!;
    const onHit = sampleStage(compiled, 1.03).find((e) => e.id === card.id)!;
    expect(onHit.scale).toBeGreaterThan(resting.scale + 0.03);

    const off = toggleAudioReactivePulse(on.scene, 0, musicBeats);
    expect(off.enabled).toBe(false);
    expect(off.scene.channels).toBeUndefined();
    expect(off.scene.elements.find((e) => e.id === card.id)?.bind?.scale).toBeUndefined();
  });
});
