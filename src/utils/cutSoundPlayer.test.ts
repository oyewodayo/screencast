import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CutSoundPlayer } from "./cutSoundPlayer";
import type { CutCue } from "./cutSounds";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("./builtinSfx", () => ({
  builtinSfxFile: async (id: string) => `/sfx/${id}.wav`,
}));

interface FakeSource {
  startsAt: number;
  stopped: boolean;
  onended: (() => void) | null;
}

describe("CutSoundPlayer windowed horizon & stall-lock", () => {
  let fakeSources: FakeSource[];
  let fakeCtxTime = 0;

  beforeEach(() => {
    fakeSources = [];
    fakeCtxTime = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        arrayBuffer: async () => new ArrayBuffer(16),
      }))
    );

    class FakeAudioContext {
      state: AudioContextState = "running";
      destination = {};
      get currentTime() {
        return fakeCtxTime;
      }
      createGain() {
        return {
          gain: { value: 1, setTargetAtTime: vi.fn() },
          connect: vi.fn(),
        };
      }
      async decodeAudioData() {
        return { duration: 0.2 } as AudioBuffer;
      }
      createBufferSource() {
        const record: FakeSource = { startsAt: 0, stopped: false, onended: null };
        fakeSources.push(record);
        return {
          buffer: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: (when: number) => {
            record.startsAt = when;
          },
          stop: () => {
            record.stopped = true;
          },
          set onended(fn: (() => void) | null) {
            record.onended = fn;
          },
        };
      }
      async resume() {
        this.state = "running";
      }
      async suspend() {
        this.state = "suspended";
      }
      async close() {
        this.state = "closed";
      }
    }

    vi.stubGlobal("AudioContext", FakeAudioContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("schedules only within the tight horizon and halts unstarted cues when playhead stalls", async () => {
    const cues: CutCue[] = [
      { key: "c1", soundId: "whoosh", at: 0.15, start: 0.1 },
      { key: "c2", soundId: "whoosh", at: 0.65, start: 0.6 },
      { key: "c3", soundId: "whoosh", at: 1.15, start: 1.1 },
    ];

    const player = new CutSoundPlayer();
    player.preload(cues);
    await new Promise((r) => setTimeout(r, 0));

    // Start at t = 0: ONLY c1 (0.1s <= 0.22s horizon) should be scheduled; c2 & c3 must wait!
    player.play(cues, 0);
    expect(fakeSources.length).toBe(1);

    // Picture stalls (pictureAdvancing = false) at t = 0 before c1 starts -> c1 is cancelled!
    fakeCtxTime = 0.02;
    player.check(cues, 0, false);
    expect(fakeSources[0].stopped).toBe(true);
    // Even if audio clock marches forward while playhead stays static at 0, c2/c3 NEVER fire!
    fakeCtxTime = 1.0;
    player.check(cues, 0, false);
    expect(fakeSources.length).toBe(1);

    // Once picture resumes advancing toward c2 (t = 0.50), c2 schedules cleanly right on time!
    fakeCtxTime = 1.05;
    player.check(cues, 0.5, true);
    expect(fakeSources.length).toBe(2);
    expect(fakeSources[1].stopped).toBe(false);

    player.dispose();
  });
});
