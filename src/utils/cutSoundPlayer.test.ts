import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CutSoundPlayer } from "./cutSoundPlayer";
import type { CutCue } from "./cutSounds";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock("./builtinSfx", () => ({
  builtinSfxFile: vi.fn(async (id: string) => `/sfx/${id}.wav`),
}));

class FakeAudioBufferSourceNode {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  disconnected = false;
  connect = vi.fn();
  start = vi.fn(() => {
    this.started = true;
  });
  stop = vi.fn(() => {
    this.stopped = true;
  });
  disconnect = vi.fn(() => {
    this.disconnected = true;
  });
}

class FakeAudioContext {
  state: AudioContextState = "running";
  currentTime = 0;
  destination = {};
  createdSources: FakeAudioBufferSourceNode[] = [];
  suspend = vi.fn(async () => {
    this.state = "suspended";
  });
  resume = vi.fn(async () => {
    this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  createGain = vi.fn(() => ({
    gain: { value: 1, setTargetAtTime: vi.fn() },
    connect: vi.fn(),
  }));
  createBufferSource = vi.fn(() => {
    const node = new FakeAudioBufferSourceNode();
    this.createdSources.push(node);
    return node as unknown as AudioBufferSourceNode;
  });
  decodeAudioData = vi.fn(async () => ({ duration: 0.8 }) as AudioBuffer);
}

describe("CutSoundPlayer pause safety", () => {
  let ctxInstance: FakeAudioContext;
  const origAudioContext = globalThis.AudioContext;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    ctxInstance = new FakeAudioContext();
    globalThis.AudioContext = function () {
      return ctxInstance;
    } as unknown as typeof AudioContext;
    globalThis.fetch = vi.fn(async () => ({
      arrayBuffer: async () => new ArrayBuffer(16),
    })) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.AudioContext = origAudioContext;
    globalThis.fetch = origFetch;
    vi.clearAllMocks();
  });

  const cues: CutCue[] = [
    { key: "cut-1", soundId: "whoosh", start: 74.0, at: 74.2 },
  ];

  it("stops active sources, suspends AudioContext, and refuses to restart on trailing check()", async () => {
    const player = new CutSoundPlayer();
    player.play(cues, 73.9);

    // Wait for async decode + queue to finish.
    await vi.waitFor(() => {
      expect(ctxInstance.createdSources.length).toBe(1);
    });
    expect(ctxInstance.createdSources[0].started).toBe(true);

    // User pauses right at the cut point (e.g. 1:14): stop() runs synchronously.
    player.stop();
    expect(ctxInstance.createdSources[0].stopped).toBe(true);
    expect(ctxInstance.createdSources[0].disconnected).toBe(true);
    expect(ctxInstance.suspend).toHaveBeenCalledTimes(1);

    // A stale 200ms check() tick firing right after pause must NEVER resurrect playback!
    player.check(cues, 74.0);
    player.check(cues, 74.05);
    await Promise.resolve();

    expect(ctxInstance.createdSources.length).toBe(1);
    expect(ctxInstance.resume).not.toHaveBeenCalled();

    player.dispose();
  });

  it("does not queue a sound whose async decode finishes after stop() was called", async () => {
    let resolveDecode!: (buf: AudioBuffer) => void;
    ctxInstance.decodeAudioData = vi.fn(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          resolveDecode = resolve;
        })
    );

    const player = new CutSoundPlayer();
    player.play(cues, 73.95);

    // Pause before the sound finishes decoding.
    await vi.waitFor(() => {
      expect(ctxInstance.decodeAudioData).toHaveBeenCalledTimes(1);
    });
    player.stop();

    // Decode resolves late — must NOT start any source node.
    resolveDecode({ duration: 0.8 } as AudioBuffer);
    await Promise.resolve();
    await Promise.resolve();

    expect(ctxInstance.createdSources.length).toBe(0);
    player.dispose();
  });
});
