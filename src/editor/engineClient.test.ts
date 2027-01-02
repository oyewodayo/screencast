import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  DEFAULT_PRIMARY_GRADE,
  ENGINE_FPS,
  TICKS_PER_SECOND,
  buildNativeTimelinePlan,
  editorCommandToEngineCommand,
  engineAudioLoadClip,
  engineAudioScrub,
  engineAudioSetBuses,
  engineAudioStatus,
  engineAudioTransport,
  engineGpuComputeScopes,
  engineGpuExportClip,
  engineGpuExportNativeTimeline,
  engineGpuExportTimeline,
  engineGpuRenderPreviewWithScopes,
  engineGpuUploadOverlayTexture,
  engineGpuVerifyParity,
  engineNativePlaybackControl,
  engineNativePlaybackLoad,
  engineNativePlaybackStatus,
  engineNativeViewportAttach,
  engineNativeViewportDetach,
  engineNativeViewportSetRect,
  engineNativeViewportSetVisible,
  formatSmpteTicks,
  framesToTicks,
  isNativePhotoTimeline,
  isNativeTimelineEligible,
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

  it("detects native photo timelines, builds deterministic plans, and invokes Stage 5A IPC", async () => {
    expect(isNativePhotoTimeline([])).toBe(false);
    expect(
      isNativePhotoTimeline([
        { sourcePath: "C:/photos/a.jpg" },
        { sourcePath: "C:/photos/b.PNG" },
        { sourcePath: "C:/photos/c.heic" },
      ])
    ).toBe(true);
    expect(
      isNativePhotoTimeline([
        { sourcePath: "C:/photos/a.jpg" },
        { sourcePath: "C:/videos/clip.mp4" },
      ])
    ).toBe(false);
    expect(
      isNativeTimelineEligible([
        { sourcePath: "C:/photos/a.jpg" },
        { sourcePath: "C:/videos/clip.mp4" },
      ])
    ).toBe(true);
    expect(
      isNativeTimelineEligible([{ sourcePath: "C:/videos/clip.mp4", sceneId: "scene-1" }])
    ).toBe(false);
    expect(
      isNativePhotoTimeline([{ sourcePath: "C:/photos/a.jpg", sceneId: "scene-1" }])
    ).toBe(false);

    const mixedPlan = buildNativeTimelinePlan(
      [
        {
          id: "v1",
          sourcePath: "C:/videos/clip.mp4",
          start: 2,
          end: 5,
          grade: {
            cinema: {
              filmOptics: {
                halationEnabled: true,
                halationStrength: 0.7,
                vignetteAmount: 0.3,
                grainAmount: 0.025,
                blackLiftRgb: [0.03, 0.03, 0.03],
              },
              splitTone: {
                enabled: true,
                strength: 0.5,
                shadowColor: [0.2, 0.4, 0.7],
                highlightColor: [0.8, 0.6, 0.4],
              },
            },
          },
        },
        { id: "p1", sourcePath: "C:/photos/pic.heic", start: 0, end: 0.5 },
      ],
      {
        pipOverlays: [
          {
            id: "pip1",
            sourcePath: "C:/videos/cam.mp4",
            startTime: 0.5,
            endTime: 3.0,
            trimStart: 1.0,
            x: 0.7,
            y: 0.7,
            width: 0.25,
            height: 0.25,
            shape: "circle",
            opacity: 0.95,
          },
        ],
        imageOverlays: [
          {
            id: "logo1",
            src: "C:/images/logo.png",
            startTime: 0,
            endTime: 3.5,
            x: 0.05,
            y: 0.05,
            width: 0.15,
            height: 0.15,
            rotation: 12,
            flipHorizontal: true,
          },
        ],
        adjustmentLayers: [
          {
            id: "adj1",
            startTime: 0,
            endTime: 3.5,
            placement: "under",
            brightness: 0.9,
            contrast: 1.15,
            blur: 0.02,
            fadeIn: 0.25,
            region: {
              x: 0.2,
              y: 0.2,
              width: 0.6,
              height: 0.6,
              shape: "ellipse",
              feather: 0.15,
              invert: true,
            },
          },
        ],
      }
    );
    expect(mixedPlan.clips[0].isImage).toBe(false);
    expect(mixedPlan.clips[0].cinemaOptics?.halationStrength).toBeCloseTo(0.7, 4);
    expect(mixedPlan.clips[0].cinemaOptics?.splitToneStrength).toBeCloseTo(0.5, 4);
    expect(mixedPlan.clips[1].isImage).toBe(true);
    expect(mixedPlan.overlays).toHaveLength(2);
    expect(mixedPlan.overlays?.[0].isImage).toBe(false);
    expect(mixedPlan.overlays?.[0].cornerRadius).toBeCloseTo(0.5, 4);
    expect(mixedPlan.overlays?.[1].isImage).toBe(true);
    expect(mixedPlan.overlays?.[1].rotationDeg).toBe(12);
    expect(mixedPlan.overlays?.[1].flipHorizontal).toBe(true);
    expect(mixedPlan.adjustmentLayers).toHaveLength(1);
    expect(mixedPlan.adjustmentLayers?.[0].placement).toBe("under");
    expect(mixedPlan.adjustmentLayers?.[0].region?.ellipse).toBe(true);
    expect(mixedPlan.adjustmentLayers?.[0].region?.invert).toBe(true);

    const plan = buildNativeTimelinePlan(
      [
        {
          id: "c1",
          sourcePath: "a.jpg",
          start: 0,
          end: 0.5,
          kenBurns: { preset: "zoom-in", intensity: 0.6 },
          grade: { exposure: 0.25, contrast: 0.1, saturation: 0.2 },
        },
        {
          id: "c2",
          sourcePath: "b.jpg",
          start: 0,
          end: 0.5,
          flipHorizontal: true,
          transitionIn: { type: "fade", duration: 0.2 },
        },
      ],
      { width: 1081, height: 1081, fps: 60 }
    );
    expect(plan.width).toBe(1082);
    expect(plan.height).toBe(1082);
    expect(plan.fps).toBe(60);
    expect(plan.clips).toHaveLength(2);
    expect(plan.clips[0].end - plan.clips[0].start).toBeCloseTo(0.5, 4);
    expect(plan.clips[0].isImage).toBe(true);
    expect(plan.clips[0].kenBurns?.preset).toBe("zoom-in");
    expect(plan.clips[1].flipHorizontal).toBe(true);
    expect(plan.clips[1].transitionIn?.type).toBe("fade");

    const mockInvoke = vi.mocked(invoke);
    mockInvoke.mockReset();

    const vpStatus = {
      supported: true,
      attached: true,
      visible: true,
      physicalWidth: 1080,
      physicalHeight: 1080,
      backend: "vulkan",
    };
    mockInvoke.mockResolvedValueOnce(vpStatus);
    const attached = await engineNativeViewportAttach({
      x: 200,
      y: 80,
      width: 600,
      height: 600,
      scaleFactor: 1.5,
    });
    expect(attached.attached).toBe(true);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_native_viewport_attach", {
      rect: { x: 200, y: 80, width: 600, height: 600, scaleFactor: 1.5 },
    });

    mockInvoke.mockResolvedValueOnce(vpStatus);
    await engineNativeViewportSetRect({
      x: 200,
      y: 80,
      width: 640,
      height: 640,
      scaleFactor: 1.5,
    });
    expect(mockInvoke).toHaveBeenLastCalledWith(
      "engine_native_viewport_set_rect",
      expect.any(Object)
    );

    mockInvoke.mockResolvedValueOnce({ ...vpStatus, visible: false });
    await engineNativeViewportSetVisible(false);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_native_viewport_set_visible", {
      visible: false,
    });

    const pbStatus = {
      loaded: true,
      playing: true,
      speed: 1,
      outputTime: 0.25,
      totalDuration: 1.0,
      activeClipIndex: 0,
      fps: 60,
      lastGpuMs: 0.7,
      clipCount: 2,
      surfaceAttached: true,
    };
    mockInvoke.mockResolvedValueOnce(pbStatus);
    await engineNativePlaybackLoad({ plan, startTime: 0 });
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_native_playback_load", {
      request: { plan, startTime: 0 },
    });

    mockInvoke.mockResolvedValueOnce(pbStatus);
    await engineNativePlaybackControl({ type: "play", speed: 1 });
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_native_playback_control", {
      command: { type: "play", speed: 1 },
    });

    mockInvoke.mockResolvedValueOnce(pbStatus);
    const cur = await engineNativePlaybackStatus();
    expect(cur.fps).toBe(60);

    mockInvoke.mockResolvedValueOnce({
      outputPath: "montage.mp4",
      framesRendered: 60,
      width: 1080,
      height: 1080,
      fps: 60,
      backend: "vulkan",
      usedHardwareGpu: true,
      totalMs: 320,
      avgGpuFrameMs: 0.9,
    });
    const exp = await engineGpuExportNativeTimeline({
      plan,
      outputPath: "montage.mp4",
      codec: "h264",
    });
    expect(exp.framesRendered).toBe(60);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_gpu_export_native_timeline", {
      request: { plan, outputPath: "montage.mp4", codec: "h264" },
    });

    mockInvoke.mockResolvedValueOnce({ ...vpStatus, attached: false, visible: false });
    await engineNativeViewportDetach();
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_native_viewport_detach");

    mockInvoke.mockResolvedValueOnce(3);
    const cached = await engineGpuUploadOverlayTexture("overlay::text::1", "data:image/png;base64,AAAA");
    expect(cached).toBe(3);
    expect(mockInvoke).toHaveBeenLastCalledWith("engine_gpu_upload_overlay_texture", {
      key: "overlay::text::1",
      pngBase64: "data:image/png;base64,AAAA",
    });
  });
});
