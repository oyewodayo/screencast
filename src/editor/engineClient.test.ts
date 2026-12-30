import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_PRIMARY_GRADE,
  ENGINE_FPS,
  TICKS_PER_SECOND,
  editorCommandToEngineCommand,
  engineAudioLoadClip,
  engineAudioScrub,
  engineAudioSetBuses,
  engineAudioStatus,
  engineAudioTransport,
  engineGpuComputeScopes,
  engineGpuExportClip,
  engineGpuExportTimeline,
  engineGpuRenderPreviewWithScopes,
  engineGpuVerifyParity,
  formatSmpteTicks,
  framesToTicks,
  quantizeTicksToFrame,
  secondsToTicks,
  ticksPerFrame,
  ticksToSeconds,
} from "./engineClient";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

describe("engineClient rational timebase & SMPTE", () => {
  it("divides standard frame rates without remainder", () => {
    for (const fps of Object.values(ENGINE_FPS)) {
      const tpf = ticksPerFrame(fps);
      expect(tpf).toBeGreaterThan(0);
      expect((TICKS_PER_SECOND * fps.den) % fps.num).toBe(0);
    }
  });

  it("round-trips seconds and quantizes to exact frames", () => {
    const t = secondsToTicks(2.5);
    expect(ticksToSeconds(t)).toBeCloseTo(2.5, 9);

    const f15 = framesToTicks(15, ENGINE_FPS.FPS_30);
    expect(quantizeTicksToFrame(f15 + 100, ENGINE_FPS.FPS_30)).toBe(f15);
  });

  it("formats non-drop-frame and NTSC 29.97 drop-frame SMPTE identically to Rust", () => {
    expect(formatSmpteTicks(framesToTicks(30 * 60 + 15, ENGINE_FPS.FPS_30), ENGINE_FPS.FPS_30, false)).toBe(
      "00:01:00:15"
    );
    expect(formatSmpteTicks(framesToTicks(1799, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:00:59;29"
    );
    expect(formatSmpteTicks(framesToTicks(1800, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:01:00;02"
    );
    expect(formatSmpteTicks(framesToTicks(17_982, ENGINE_FPS.FPS_29_97), ENGINE_FPS.FPS_29_97, true)).toBe(
      "00:10:00;00"
    );
  });
});

describe("editorCommandToEngineCommand bridge", () => {
  it("maps core editorial commands cleanly", () => {
    expect(editorCommandToEngineCommand({ type: "edit.undo" }, { playheadSeconds: 0 })).toEqual({
      type: "undo",
    });

    expect(
      editorCommandToEngineCommand(
        { type: "clip.split" },
        { playheadSeconds: 3.5, selectedClipIds: ["c1"] }
      )
    ).toEqual({
      type: "itemSplit",
      outputTicks: secondsToTicks(3.5),
      itemIds: ["c1"],
    });

    expect(
      editorCommandToEngineCommand(
        { type: "clip.delete", clipIds: ["c2"] },
        { playheadSeconds: 0 }
      )
    ).toEqual({
      type: "itemDelete",
      itemIds: ["c2"],
      ripple: true,
    });

    expect(
      editorCommandToEngineCommand(
        { type: "marker.add", label: "Beat", color: "amber" },
        { playheadSeconds: 1.25 }
      )
    ).toEqual({
      type: "markerAdd",
      timeTicks: secondsToTicks(1.25),
      label: "Beat",
      color: "amber",
    });
  });

  it("returns null for UI-only commands", () => {
    expect(
      editorCommandToEngineCommand({ type: "panel.open", panel: "mixer" }, { playheadSeconds: 0 })
    ).toBeNull();
  });
});

describe("Stage 3 GPU scopes, preview, parity, and export IPC bindings", () => {
  it("invokes engine_gpu_compute_scopes, preview-with-scopes, parity, and export with exact payloads", async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockReset();

    mockInvoke.mockResolvedValueOnce({
      width: 320,
      height: 180,
      scopeSize: 128,
      paradeWidth: 64,
      histBins: 64,
      waveform: [],
      vectorscope: [],
      paradeR: [],
      paradeG: [],
      paradeB: [],
      histR: [],
      histG: [],
      histB: [],
      gpuTimeMs: 0.9,
      backend: "dx12",
    });

    await engineGpuComputeScopes({
      sourcePath: "clip.mp4",
      timeSeconds: 1.5,
      resolution: "quarter",
      grade: DEFAULT_PRIMARY_GRADE,
    });
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "engine_gpu_compute_scopes",
      expect.objectContaining({
        sourcePath: "clip.mp4",
        timeSeconds: 1.5,
        resolution: "quarter",
        grade: DEFAULT_PRIMARY_GRADE,
      })
    );

    mockInvoke.mockResolvedValueOnce({
      dataUrl: "data:image/jpeg;base64,AAA",
      width: 640,
      height: 360,
      backend: "dx12",
      gpuTimeMs: 1.2,
      usedHardwareGpu: true,
      fromCache: true,
      isProxy: false,
      scopes: {
        width: 640,
        height: 360,
        scopeSize: 128,
        paradeWidth: 64,
        histBins: 64,
        waveform: [],
        vectorscope: [],
        paradeR: [],
        paradeG: [],
        paradeB: [],
        histR: [],
        histG: [],
        histB: [],
        gpuTimeMs: 1.2,
        backend: "dx12",
      },
    });
    const preview = await engineGpuRenderPreviewWithScopes({
      sourcePath: "clip.mp4",
      timeSeconds: 2.0,
      resolution: "half",
    });
    expect(preview.usedHardwareGpu).toBe(true);
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "engine_gpu_render_preview_with_scopes",
      expect.objectContaining({ sourcePath: "clip.mp4", timeSeconds: 2.0, resolution: "half" })
    );

    mockInvoke.mockResolvedValueOnce({
      psnrDb: 999,
      bitExact: true,
      backend: "dx12",
      width: 640,
      height: 360,
      previewMs: 1.1,
      exportMs: 1.0,
    });
    const parity = await engineGpuVerifyParity({ sourcePath: "clip.mp4", timeSeconds: 2.0 });
    expect(parity.bitExact).toBe(true);
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "engine_gpu_verify_parity",
      expect.objectContaining({ sourcePath: "clip.mp4", timeSeconds: 2.0 })
    );

    mockInvoke.mockResolvedValueOnce({
      outputPath: "clip_gpu.mp4",
      framesRendered: 90,
      width: 1280,
      height: 720,
      fps: 30,
      backend: "dx12",
      usedHardwareGpu: true,
      totalMs: 420,
      avgGpuFrameMs: 1.3,
    });
    const exp = await engineGpuExportClip({
      sourcePath: "clip.mp4",
      outputPath: "clip_gpu.mp4",
      startSeconds: 0,
      endSeconds: 3,
      codec: "h264",
    });
    expect(exp.framesRendered).toBe(90);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_gpu_export_clip", {
      request: expect.objectContaining({
        sourcePath: "clip.mp4",
        outputPath: "clip_gpu.mp4",
        codec: "h264",
      }),
    });

    mockInvoke.mockResolvedValueOnce({
      outputPath: "timeline_gpu.mp4",
      framesRendered: 240,
      width: 1920,
      height: 1080,
      fps: 30,
      backend: "dx12",
      usedHardwareGpu: true,
      totalMs: 1120,
      avgGpuFrameMs: 1.8,
    });
    const tlExp = await engineGpuExportTimeline({
      clips: [
        { sourcePath: "a.mp4", start: 0, end: 4 },
        { sourcePath: "b.mp4", start: 0, end: 4, transitionInDuration: 0.5 },
      ],
      overlays: [
        {
          sourcePath: "pip.mp4",
          startTime: 1,
          endTime: 3,
          x: 0.7,
          y: 0.7,
          width: 0.25,
          height: 0.25,
          opacity: 0.9,
          blendMode: "screen",
        },
      ],
      outputPath: "timeline_gpu.mp4",
      codec: "h264",
    });
    expect(tlExp.framesRendered).toBe(240);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_gpu_export_timeline", {
      request: expect.objectContaining({ outputPath: "timeline_gpu.mp4" }),
    });
  });

  it("invokes Stage 4 cpal native audio IPC bindings with exact payloads", async () => {
    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockReset();

    const sampleStatus = {
      available: true,
      backend: "wasapi",
      deviceName: "Speakers",
      sampleRate: 48000,
      channels: 2,
      playing: false,
      speed: 1,
      playheadSeconds: 0,
      activeSource: "clip.mp4",
      cachedClips: 1,
      cachedBytes: 384000,
      busCount: 2,
      bufferFillPct: 0,
      meters: { peakLDb: -12, peakRDb: -12, rmsLDb: -18, rmsRDb: -18, momentaryLufs: -18 },
    };

    mockInvoke.mockResolvedValueOnce(sampleStatus);
    const st = await engineAudioStatus();
    expect(st.backend).toBe("wasapi");
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_audio_status");

    mockInvoke.mockResolvedValueOnce({
      sourcePath: "clip.mp4",
      sampleRate: 48000,
      channels: 2,
      durationSeconds: 4.0,
      byteSize: 1536000,
      cachedClips: 1,
    });
    const loaded = await engineAudioLoadClip("clip.mp4", 48000);
    expect(loaded.cachedClips).toBe(1);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_audio_load_clip", {
      sourcePath: "clip.mp4",
      sampleRate: 48000,
    });

    mockInvoke.mockResolvedValueOnce(sampleStatus);
    await engineAudioScrub("clip.mp4", 1.25, 32);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_audio_scrub", {
      sourcePath: "clip.mp4",
      timeSeconds: 1.25,
      windowMs: 32,
    });

    mockInvoke.mockResolvedValueOnce({ ...sampleStatus, playing: true, speed: -2 });
    const shuttle = await engineAudioTransport({ action: "shuttle", speed: -2 });
    expect(shuttle.speed).toBe(-2);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_audio_transport", {
      command: { action: "shuttle", speed: -2 },
    });

    mockInvoke.mockResolvedValueOnce(["dialogue", "master"]);
    const order = await engineAudioSetBuses([
      {
        id: "dialogue",
        name: "A1 Dialogue",
        layout: "stereo",
        outputBusId: "master",
        gainDb: 0,
        muted: false,
        solo: false,
        sends: [],
        inserts: [],
      },
      {
        id: "master",
        name: "Master",
        layout: "stereo",
        outputBusId: null,
        gainDb: 0,
        muted: false,
        solo: false,
        sends: [],
        inserts: [],
      },
    ]);
    expect(order).toEqual(["dialogue", "master"]);
  });
});
